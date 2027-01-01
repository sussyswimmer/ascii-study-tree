// desk.h on Windows 10 and 11.
//
// The notification area icon, its menu, the hotkeys and the message of another copy all need a
// window with a message loop, and an open menu runs a loop of its own. So they live on a thread of
// their own, the desk thread, with one window that is never shown. The app's own windows and their
// loop know nothing of it.
//
// How the two threads speak:
// - The app's thread writes what it wants into `desk`, under its lock, and sends or posts the
//   desk window a message that says what to look at. No pointer travels in a message, so an answer
//   that comes too late harms nothing.
// - What happened goes into the queue, under the same lock. The desk thread then posts an empty
//   message to the app's thread: it does nothing there but end a wait for messages, and the app
//   reads the queue with tilth_desk_next on its next turn.
#include <initguid.h>
#include <windows.h>
#include <dwmapi.h>
#include <knownfolders.h>
#include <limits.h>
#include <shellapi.h>
#include <shellscalingapi.h>
#include <shlobj.h>
#include <stdlib.h>
#include <string.h>
#include <tlhelp32.h>
#include <wchar.h>

#include "desk.h"

enum {
    PATH_ROOM = 32768,  // the longest path there is
    TITLE_ROOM = 16384,
    QUEUE = 64,
    HOLDS = 16,
    TIP_ROOM = 128,     // what the shell takes, with the 0 at the end
    WAIT_MS = 1000,     // the longest the app's thread waits for the desk thread
    LAST_MS = 5000,     // the longest Windows is held up at a sign-out while the app saves
};

// ---- text ----

// Writes UTF-16 as UTF-8 and returns the whole length. Half a pair becomes the replacement character.
static size_t give(uint8_t *out, size_t room, const WCHAR *text, size_t len) {
    size_t at = 0u;
    for (size_t i = 0u; i < len; i++) {
        uint32_t c = text[i];
        if (c >= 0xd800u && c < 0xdc00u && i + 1u < len && text[i + 1u] >= 0xdc00u && text[i + 1u] < 0xe000u)
            c = 0x10000u + ((c - 0xd800u) << 10) + (text[++i] - 0xdc00u);
        else if (c >= 0xd800u && c < 0xe000u) c = 0xfffdu;
        uint8_t b[4];
        size_t n;
        if (c < 0x80u) {
            b[0] = (uint8_t)c;
            n = 1u;
        } else if (c < 0x800u) {
            b[0] = (uint8_t)(0xc0u | c >> 6);
            n = 2u;
        } else if (c < 0x10000u) {
            b[0] = (uint8_t)(0xe0u | c >> 12);
            n = 3u;
        } else {
            b[0] = (uint8_t)(0xf0u | c >> 18);
            n = 4u;
        }
        for (size_t k = 1u; k < n; k++) b[k] = (uint8_t)(0x80u | ((c >> (6u * (uint32_t)(n - 1u - k))) & 0x3fu));
        for (size_t k = 0u; k < n; k++, at++)
            if (out && at < room) out[at] = b[k];
    }
    return at;
}

// A copy as UTF-16 with a 0 at its end, to be freed, or NULL.
static WCHAR *wide(const uint8_t *text, size_t len) {
    if (len > INT_MAX / 4) return NULL;
    int n = len ? MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)len, NULL, 0) : 0;
    WCHAR *w = calloc((size_t)n + 1u, sizeof *w);
    if (w && n) (void)MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)len, w, n);
    return w;
}

// The text in a field of `room`, cut where it is too long, but never inside a pair.
static void fit(WCHAR *field, size_t room, const WCHAR *text) {
    size_t n = 0u;
    for (; text[n] && n + 1u < room; n++) field[n] = text[n];
    if (text[n] && n && field[n - 1u] >= 0xd800u && field[n - 1u] < 0xdc00u) n--;
    field[n] = 0;
}

static void fit_utf8(WCHAR *field, size_t room, const uint8_t *text, size_t len) {
    WCHAR *w = wide(text, len);
    fit(field, room, w ? w : L"");
    free(w);
}

// ---- what the two threads share ----

enum {
    SAY_TRAY = WM_APP + 1,  // the icon, its picture, its text or its menu is to be looked at
    SAY_KEYS,               // a hotkey is to be taken or let go
    SAY_NOTE,               // a notification waits
    SAY_ICON,               // from the shell: something happened at the icon
};

typedef enum KeyState {
    KEY_FREE,
    KEY_ASKED,
    KEY_HELD,
    KEY_TAKEN,
    KEY_REFUSED,
    KEY_DROPPED,
} KeyState;

typedef struct Key {
    int32_t id;
    uint32_t mods, key;
    KeyState state;
} Key;

typedef struct Line {
    int32_t id;
    uint32_t flags;
    WCHAR *text;
} Line;

typedef struct Lines {
    Line *at;
    size_t n, room;
} Lines;

static struct {
    SRWLOCK lock;  // for all that follows but `started` and `building`, which are the app's thread's own
    bool started;
    Lines building;

    DWORD app_thread;
    HWND window;

    TilthEvent queue[QUEUE];
    size_t from, n;

    Key keys[HOLDS];

    bool tray_wanted;
    bool tray_seen;    // the shell has the icon
    bool tray_asking;  // the app's thread waits to hear that, so no event tells it
    uint32_t tray_flags;
    HICON picture;     // a new picture the desk thread has not taken yet
    WCHAR tip[TIP_ROOM];
    Lines menu;
    bool menu_new;

    WCHAR note_title[64], note_body[256];
    bool note_waits, note_taken;
} desk = { .lock = SRWLOCK_INIT };

static void lock(void) { AcquireSRWLockExclusive(&desk.lock); }
static void unlock(void) { ReleaseSRWLockExclusive(&desk.lock); }

// Called with the lock held.
static void push(int32_t kind, int32_t value) {
    // A full queue means that nobody reads it: the oldest go.
    if (desk.n == QUEUE) {
        desk.from = (desk.from + 1u) % QUEUE;
        desk.n--;
    }
    desk.queue[(desk.from + desk.n++) % QUEUE] = (TilthEvent){ .kind = kind, .value = value };
    (void)PostThreadMessageW(desk.app_thread, WM_NULL, 0, 0);
}

static void tell(int32_t kind, int32_t value) {
    lock();
    push(kind, value);
    unlock();
}

static void empty(Lines *l) {
    for (size_t i = 0u; i < l->n; i++) free(l->at[i].text);
    free(l->at);
    *l = (Lines){ 0 };
}

// ---- the desk thread: the icon and its menu ----

static const WCHAR window_class[] = L"TilthDesk";
// Sent by another copy that was started: show yourself.
static UINT say_show;
// Sent by the shell to every window when its taskbar is new, and the icons with it.
static UINT say_taskbar;

enum { TIMER_TRAY = 1 };

// The desk thread's own.
static struct {
    HICON icon;
    HMENU open;  // the menu while it is on screen
    DWORD entered;
} tray;

static NOTIFYICONDATAW icon_data(HWND w) {
    return (NOTIFYICONDATAW){ .cbSize = sizeof(NOTIFYICONDATAW), .hWnd = w, .uID = 1u };
}

static void set_seen(bool seen) {
    lock();
    // Taken away in the meantime: nobody waits to hear of it.
    if (desk.tray_wanted && seen != desk.tray_seen) {
        desk.tray_seen = seen;
        if (!desk.tray_asking) push(TILTH_EVENT_TRAY, seen ? 1 : 0);
    }
    unlock();
}

// Puts the icon up, or its new picture and text on it. When the taskbar is not there yet it is tried again every second.
static void tray_apply(HWND w, bool anew) {
    NOTIFYICONDATAW d = icon_data(w);
    lock();
    bool wanted = desk.tray_wanted, seen = desk.tray_seen && !anew;
    HICON old = NULL;
    if (desk.picture) {
        old = tray.icon;
        tray.icon = desk.picture;
        desk.picture = NULL;
    }
    WCHAR tip[TIP_ROOM];
    memcpy(tip, desk.tip, sizeof tip);
    unlock();

    if (!wanted) {
        (void)KillTimer(w, TIMER_TRAY);
        (void)Shell_NotifyIconW(NIM_DELETE, &d);
        if (tray.icon) (void)DestroyIcon(tray.icon);
        tray.icon = NULL;
    } else {
        d.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
        d.uCallbackMessage = SAY_ICON;
        d.hIcon = tray.icon;
        if (!seen) {
            // Windows 11 has screen readers say an icon's first text before the one it has now, so the first is the name alone.
            fit(d.szTip, TIP_ROOM, L"Tilth");
            // The shell may have taken the icon and said so too late to be heard: then it can be changed.
            seen = Shell_NotifyIconW(NIM_ADD, &d) || Shell_NotifyIconW(NIM_MODIFY, &d);
            if (seen) {
                NOTIFYICONDATAW v = icon_data(w);
                v.uVersion = NOTIFYICON_VERSION_4;
                (void)Shell_NotifyIconW(NIM_SETVERSION, &v);
            }
        }
        // An icon that cannot be changed may be gone with its taskbar. The next second puts it up again.
        if (seen) {
            if (tip[0]) fit(d.szTip, TIP_ROOM, tip);
            seen = Shell_NotifyIconW(NIM_MODIFY, &d);
        }
        if (seen) (void)KillTimer(w, TIMER_TRAY);
        else (void)SetTimer(w, TIMER_TRAY, 1000u, NULL);
        set_seen(seen);
    }
    if (old) (void)DestroyIcon(old);
}

static void put_line(HMENU menu, UINT at, bool there, const Line *l) {
    MENUITEMINFOW i = { .cbSize = sizeof i, .fMask = MIIM_FTYPE | MIIM_STATE | MIIM_ID | MIIM_STRING };
    i.fType = l->flags & TILTH_LINE_SEPARATOR ? MFT_SEPARATOR : MFT_STRING;
    i.fState = (l->flags & TILTH_LINE_ENABLED ? MFS_ENABLED : MFS_GRAYED) | (l->flags & TILTH_LINE_CHECKED ? MFS_CHECKED : 0u);
    i.wID = (UINT)l->id;
    i.dwTypeData = l->text;
    if (there) (void)SetMenuItemInfoW(menu, at, TRUE, &i);
    else (void)InsertMenuItemW(menu, at, TRUE, &i);
}

static BOOL CALLBACK draw_menu(HWND w, LPARAM none) {
    (void)none;
    WCHAR name[16];
    if (GetClassNameW(w, name, 16) && !wcscmp(name, L"#32768")) (void)RedrawWindow(w, NULL, NULL, RDW_INVALIDATE | RDW_ERASE | RDW_FRAME);
    return TRUE;
}

// The lines the app gave last, in the menu. An open one keeps its place and changes its words.
static void fill_menu(HMENU menu) {
    lock();
    int had = GetMenuItemCount(menu);
    for (size_t i = 0u; i < desk.menu.n; i++) put_line(menu, (UINT)i, (int)i < had, &desk.menu.at[i]);
    for (int i = had; i > (int)desk.menu.n; i--) (void)DeleteMenu(menu, (UINT)(i - 1), MF_BYPOSITION);
    desk.menu_new = false;
    unlock();
}

static void open_menu(HWND w, int x, int y) {
    if (tray.open) return;
    HMENU menu = CreatePopupMenu();
    if (!menu) return;
    fill_menu(menu);
    int32_t picked = 0;
    if (GetMenuItemCount(menu) > 0) {
        tray.open = menu;
        // A menu closes at a click elsewhere only while its window is the one in front.
        (void)SetForegroundWindow(w);
        UINT side = GetSystemMetrics(SM_MENUDROPALIGNMENT) ? TPM_RIGHTALIGN : TPM_LEFTALIGN;
        picked = TrackPopupMenuEx(menu, side | TPM_BOTTOMALIGN | TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY, x, y, w, NULL);
        tray.open = NULL;
        (void)PostMessageW(w, WM_NULL, 0, 0);
        // Closed with Escape: the keyboard goes back to the icon.
        if (!picked && GetForegroundWindow() == w) {
            NOTIFYICONDATAW d = icon_data(w);
            (void)Shell_NotifyIconW(NIM_SETFOCUS, &d);
        }
    }
    (void)DestroyMenu(menu);
    if (picked) tell(TILTH_EVENT_MENU, picked);
}

static void icon_said(HWND w, UINT what, int x, int y) {
    lock();
    bool clicks = desk.tray_flags & TILTH_TRAY_CLICKS;
    unlock();
    switch (what) {
        case NIN_KEYSELECT: {
            // Enter on the icon is told twice.
            DWORD now = GetTickCount();
            bool again = tray.entered && now - tray.entered < 300u;
            tray.entered = now ? now : 1u;
            if (again) return;
        }
            [[fallthrough]];
        case NIN_SELECT:
            if (clicks) tell(TILTH_EVENT_TRAY_CLICK, 0);
            else open_menu(w, x, y);
            return;
        case WM_CONTEXTMENU: open_menu(w, x, y); return;
        case NIN_BALLOONUSERCLICK: tell(TILTH_EVENT_NOTE_CLICK, 0); return;
        default: return;
    }
}

// A notification hangs on the icon. Windows shows it as it shows every app's.
static void send_note(HWND w) {
    NOTIFYICONDATAW d = icon_data(w);
    d.uFlags = NIF_INFO;
    d.dwInfoFlags = NIIF_NONE | NIIF_NOSOUND;
    lock();
    bool waits = desk.note_waits && desk.tray_seen;
    desk.note_waits = false;
    memcpy(d.szInfoTitle, desk.note_title, sizeof d.szInfoTitle);
    memcpy(d.szInfo, desk.note_body, sizeof d.szInfo);
    unlock();
    bool taken = waits && Shell_NotifyIconW(NIM_MODIFY, &d);
    lock();
    desk.note_taken = taken;
    unlock();
}

// ---- the desk thread: hotkeys ----

static UINT vk_of(uint32_t key) {
    static const uint8_t named[] = {
        VK_SPACE, VK_TAB, VK_RETURN, VK_BACK, VK_INSERT, VK_DELETE, VK_HOME, VK_END, VK_PRIOR, VK_NEXT, VK_UP, VK_DOWN, VK_LEFT, VK_RIGHT,
    };
    if ((key >= 'A' && key <= 'Z') || (key >= '0' && key <= '9')) return key;
    if (key > TILTH_KEY_F && key <= TILTH_KEY_F + 24u) return VK_F1 + (key - TILTH_KEY_F - 1u);
    if (key >= TILTH_KEY_NAMED && key < TILTH_KEY_NAMED + sizeof named) return named[key - TILTH_KEY_NAMED];
    return 0u;
}

// Lets go first, so that a combination let go and asked for again is free.
static void keys_apply(HWND w) {
    lock();
    for (int i = 0; i < HOLDS; i++) {
        if (desk.keys[i].state != KEY_DROPPED) continue;
        (void)UnregisterHotKey(w, i + 1);
        desk.keys[i].state = KEY_FREE;
    }
    for (int i = 0; i < HOLDS; i++) {
        Key *k = &desk.keys[i];
        if (k->state != KEY_ASKED) continue;
        UINT mods = MOD_NOREPEAT | (k->mods & TILTH_CTRL ? MOD_CONTROL : 0u) | (k->mods & TILTH_ALT ? MOD_ALT : 0u)
            | (k->mods & TILTH_SHIFT ? MOD_SHIFT : 0u) | (k->mods & TILTH_CMD ? MOD_WIN : 0u);
        if (RegisterHotKey(w, i + 1, mods, vk_of(k->key))) k->state = KEY_HELD;
        else k->state = GetLastError() == ERROR_HOTKEY_ALREADY_REGISTERED ? KEY_TAKEN : KEY_REFUSED;
    }
    unlock();
}

static void key_pressed(WPARAM slot) {
    lock();
    if (slot >= 1u && slot <= HOLDS && desk.keys[slot - 1u].state == KEY_HELD) push(TILTH_EVENT_HOTKEY, desk.keys[slot - 1u].id);
    unlock();
}

// ---- the desk thread itself ----

// The session ends. Windows may end Tilth as soon as every window has answered this, so the answer waits while the app saves and ends by itself. What the app
// still sends this thread is answered meanwhile.
static void hold_the_end(void) {
    tell(TILTH_EVENT_QUIT, 0);
    DWORD from = GetTickCount();
    for (DWORD gone = 0; gone < LAST_MS; gone = GetTickCount() - from) {
        (void)MsgWaitForMultipleObjectsEx(0, NULL, LAST_MS - gone, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        MSG m;
        while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) (void)DispatchMessageW(&m);
    }
}

static LRESULT CALLBACK desk_proc(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    switch (m) {
        case SAY_TRAY: {
            lock();
            bool words = desk.menu_new;
            unlock();
            if (words && tray.open) {
                fill_menu(tray.open);
                (void)EnumThreadWindows(GetCurrentThreadId(), draw_menu, 0);
            }
            tray_apply(w, false);
            return 1;
        }
        case SAY_KEYS: keys_apply(w); return 1;
        case SAY_NOTE: send_note(w); return 1;
        case SAY_ICON: icon_said(w, LOWORD(lp), (short)LOWORD(wp), (short)HIWORD(wp)); return 0;
        case WM_HOTKEY: key_pressed(wp); return 0;
        case WM_TIMER:
            if (wp == TIMER_TRAY) tray_apply(w, false);
            return 0;
        // The window has no close button, and nothing else may end it.
        case WM_CLOSE: return 0;
        case WM_ENDSESSION:
            if (wp) hold_the_end();
            return 0;
        default: break;
    }
    if (m && m == say_show) {
        tell(TILTH_EVENT_SHOW, 0);
        return 1;
    }
    if (m && m == say_taskbar) {
        lock();
        bool wanted = desk.tray_wanted;
        unlock();
        if (wanted) tray_apply(w, true);
        return 0;
    }
    return DefWindowProcW(w, m, wp, lp);
}

static DWORD WINAPI desk_thread(void *ready) {
    // The menu and the places the shell gives are then in real pixels.
    (void)SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    HINSTANCE self = GetModuleHandleW(NULL);
    WNDCLASSEXW c = { .cbSize = sizeof c, .lpfnWndProc = desk_proc, .hInstance = self, .lpszClassName = window_class };
    say_show = RegisterWindowMessageW(L"Tilth.Show");
    say_taskbar = RegisterWindowMessageW(L"TaskbarCreated");
    (void)RegisterClassExW(&c);
    // Not a message-only window: those do not hear the shell say that its taskbar is new.
    HWND w = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, window_class, L"", WS_POPUP, 0, 0, 0, 0, NULL, NULL, self, NULL);
    if (w) {
        // Run as administrator, Tilth would not hear these two from ordinary programs.
        (void)ChangeWindowMessageFilterEx(w, say_show, MSGFLT_ALLOW, NULL);
        (void)ChangeWindowMessageFilterEx(w, say_taskbar, MSGFLT_ALLOW, NULL);
    }
    lock();
    desk.window = w;
    unlock();
    (void)SetEvent((HANDLE)ready);
    if (!w) return 0;
    MSG m;
    while (GetMessageW(&m, NULL, 0, 0) > 0) (void)DispatchMessageW(&m);
    return 0;
}

// ---- the app's thread: speaking to the desk thread ----

static HWND desk_window(void) {
    lock();
    HWND w = desk.window;
    unlock();
    return w;
}

// An icon whose program is gone stays in the taskbar until the pointer passes over it.
static void take_icon_away(void) {
    HWND w = desk_window();
    NOTIFYICONDATAW d = icon_data(w);
    if (w && desk.tray_seen) (void)Shell_NotifyIconW(NIM_DELETE, &d);
}

// The desk window, started at the first call that needs it. NULL when there is none.
static HWND desk_up(void) {
    if (desk.started) return desk_window();
    HANDLE ready = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!ready) return NULL;
    lock();
    desk.app_thread = GetCurrentThreadId();
    unlock();
    HANDLE thread = CreateThread(NULL, 0, desk_thread, ready, 0, NULL);
    if (!thread) {
        (void)CloseHandle(ready);
        return NULL;
    }
    (void)CloseHandle(thread);
    desk.started = true;
    (void)atexit(take_icon_away);
    // Kept open when it took too long: the thread still sets it.
    if (WaitForSingleObject(ready, WAIT_MS) == WAIT_OBJECT_0) (void)CloseHandle(ready);
    return desk_window();
}

// Has the desk thread look at something and waits until it has. False when it took too long; it still looks then.
static bool have_it_look(UINT what) {
    HWND w = desk_up();
    DWORD_PTR done = 0;
    return w && SendMessageTimeoutW(w, what, 0, 0, SMTO_BLOCK | SMTO_ABORTIFHUNG, WAIT_MS, &done) && done;
}

static void let_it_look(UINT what) {
    HWND w = desk_window();
    if (w) (void)PostMessageW(w, what, 0, 0);
}

int32_t tilth_desk_next(TilthEvent *out) {
    lock();
    bool some = desk.n > 0u;
    if (some) {
        *out = desk.queue[desk.from];
        desk.from = (desk.from + 1u) % QUEUE;
        desk.n--;
    }
    unlock();
    return some ? 1 : 0;
}

int32_t tilth_desk_wait_fd(void) { return -1; }

// ---- which app a window belongs to ----

// A program's own path. Limited rights are enough for one that runs as administrator. 0 when it is not told.
static size_t path_of(DWORD pid, WCHAR *out) {
    HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!p) return 0u;
    DWORD n = PATH_ROOM;
    BOOL ok = QueryFullProcessImageNameW(p, 0, out, &n);
    (void)CloseHandle(p);
    return ok ? n : 0u;
}

// The name of its file, which the list of processes gives for every one of them.
static size_t name_of(DWORD pid, WCHAR *out) {
    HANDLE all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (all == INVALID_HANDLE_VALUE) return 0u;
    PROCESSENTRY32W e = { .dwSize = sizeof e };
    size_t n = 0u;
    for (BOOL more = Process32FirstW(all, &e); more && !n; more = Process32NextW(all, &e)) {
        if (e.th32ProcessID != pid) continue;
        n = wcslen(e.szExeFile);
        memcpy(out, e.szExeFile, n * sizeof *out);
    }
    (void)CloseHandle(all);
    return n;
}

typedef struct Inner {
    DWORD host, pid;
} Inner;

static BOOL CALLBACK look_inside(HWND w, LPARAM to) {
    Inner *in = (Inner *)to;
    DWORD pid = 0;
    (void)GetWindowThreadProcessId(w, &pid);
    if (!pid || pid == in->host) return TRUE;
    in->pid = pid;
    return FALSE;
}

// Apps from the Store stand in a frame that ApplicationFrameHost owns. The app itself is the window inside it. 0 when there is none, as in a frame
// whose app is asleep.
static DWORD inside_frame(HWND w, DWORD host) {
    HWND core = FindWindowExW(w, NULL, L"Windows.UI.Core.CoreWindow", NULL);
    DWORD pid = 0;
    if (core) (void)GetWindowThreadProcessId(core, &pid);
    if (pid && pid != host) return pid;
    Inner in = { .host = host };
    (void)EnumChildWindows(w, look_inside, (LPARAM)&in);
    return in.pid;
}

static bool is_frame(const WCHAR *path, size_t len) {
    static const WCHAR host[] = L"applicationframehost.exe";
    const size_t n = ARRAYSIZE(host) - 1u;
    return len >= n && CompareStringOrdinal(path + len - n, (int)n, host, (int)n, TRUE) == CSTR_EQUAL
        && (len == n || path[len - n - 1u] == L'\\');
}

// ---- the app in front ----

// Places are real pixels on every screen, whatever the calling thread is set to.
static DPI_AWARENESS_CONTEXT in_pixels(void) { return SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); }
static void as_before(DPI_AWARENESS_CONTEXT was) {
    if (was) (void)SetThreadDpiAwarenessContext(was);
}

int32_t tilth_desk_front(TilthFront *out, uint8_t *app, size_t app_room, uint8_t *title, size_t title_room) {
    *out = (TilthFront){ .pid = -1 };
    // None while the computer is locked with the sign-in page up, or while one window hands over to the next.
    HWND w = GetForegroundWindow();
    if (!w) return 0;
    DWORD pid = 0;
    (void)GetWindowThreadProcessId(w, &pid);
    WCHAR *path = malloc(PATH_ROOM * sizeof *path);
    if (pid && path) {
        size_t n = path_of(pid, path);
        DWORD in = is_frame(path, n) ? inside_frame(w, pid) : 0;
        if (in) {
            pid = in;
            n = path_of(pid, path);
        }
        if (!n) n = name_of(pid, path);
        out->app_len = give(app, app_room, path, n);
    }
    free(path);
    if (pid) out->pid = pid;
    if (pid == GetCurrentProcessId()) out->flags |= TILTH_FRONT_OWN;

    // For another program's window Windows gives the title it keeps, and does not ask the program, so one that hangs holds nothing up.
    WCHAR *text = malloc(TITLE_ROOM * sizeof *text);
    if (text) {
        int n = GetWindowTextW(w, text, TITLE_ROOM);
        out->title_len = give(title, title_room, text, n > 0 ? (size_t)n : 0u);
        SecureZeroMemory(text, TITLE_ROOM * sizeof *text);
        free(text);
    }

    DPI_AWARENESS_CONTEXT was = in_pixels();
    RECT r;
    if (!IsIconic(w) && GetWindowRect(w, &r) && r.right > r.left && r.bottom > r.top) {
        out->x = r.left;
        out->y = r.top;
        out->w = r.right - r.left;
        out->h = r.bottom - r.top;
        out->flags |= TILTH_FRONT_PLACE;
    }
    as_before(was);
    return 1;
}

int64_t tilth_desk_idle_ms(void) {
    LASTINPUTINFO i = { .cbSize = sizeof i };
    if (!GetLastInputInfo(&i)) return -1;
    DWORD ms = GetTickCount() - i.dwTime;
    // Input newer than the clock just read looks like 49 days of none.
    return ms > MAXDWORD - 60000u ? 0 : (int64_t)ms;
}

int32_t tilth_desk_forward(int64_t pid) {
    (void)pid;
    // The browser that comes forward may do it from another of its processes, so any may.
    (void)AllowSetForegroundWindow(ASFW_ANY);
    return 0;
}

// ---- Tilth's own main window ----

// The widget's and the overlay's own procedure, which the one below stands before. The window package gives all its windows the same.
static WNDPROC panel_was;

// The taskbar makes a button for every window that Alt+Tab lists. These have none.
static void off_the_taskbar(HWND w) {
    HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    ITaskbarList *bar = NULL;
    if (SUCCEEDED(CoCreateInstance(&CLSID_TaskbarList, NULL, CLSCTX_INPROC_SERVER, &IID_ITaskbarList, (void **)&bar))) {
        if (SUCCEEDED(ITaskbarList_HrInit(bar))) (void)ITaskbarList_DeleteTab(bar, w);
        (void)ITaskbarList_Release(bar);
    }
    if (SUCCEEDED(com)) CoUninitialize();
}

static LRESULT CALLBACK panel_proc(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    // A click gives it the keyboard, and is a click on what it met as well.
    if (m == WM_MOUSEACTIVATE) return MA_ACTIVATE;
    LRESULT said = CallWindowProcW(panel_was, w, m, wp, lp);
    if (m && m == say_taskbar) off_the_taskbar(w);
    return said;
}

static bool is_panel(HWND w) { return (WNDPROC)GetWindowLongPtrW(w, GWLP_WNDPROC) == panel_proc; }

static BOOL CALLBACK open_panel(HWND w, LPARAM none) {
    (void)none;
    const LONG_PTR closed = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
    LONG_PTR kind = GetWindowLongPtrW(w, GWL_EXSTYLE);
    if (!IsWindowVisible(w) || GetWindow(w, GW_OWNER) || (kind & closed) != closed || is_panel(w)) return TRUE;
    // The shell takes note of these two only of a window that is hidden and shown again. Cloaked meanwhile, it does not flicker. One that the window package
    // cloaked until its first picture stays so.
    DWORD before = 0;
    (void)DwmGetWindowAttribute(w, DWMWA_CLOAKED, &before, sizeof before);
    BOOL cloak = TRUE;
    (void)DwmSetWindowAttribute(w, DWMWA_CLOAK, &cloak, sizeof cloak);
    (void)ShowWindow(w, SW_HIDE);
    (void)SetWindowLongPtrW(w, GWL_EXSTYLE, kind & ~(LONG_PTR)(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE));
    panel_was = (WNDPROC)SetWindowLongPtrW(w, GWLP_WNDPROC, (LONG_PTR)panel_proc);
    (void)ShowWindow(w, SW_SHOWNA);
    off_the_taskbar(w);
    cloak = (before & DWM_CLOAKED_APP) != 0;
    (void)DwmSetWindowAttribute(w, DWMWA_CLOAK, &cloak, sizeof cloak);
    return TRUE;
}

void tilth_desk_open_panels(void) { (void)EnumThreadWindows(GetCurrentThreadId(), open_panel, 0); }

// One of the app's own windows that the taskbar shows: not a panel, not owned, and not hidden.
static BOOL CALLBACK is_main(HWND w, LPARAM out) {
    LONG_PTR kind = GetWindowLongPtrW(w, GWL_EXSTYLE);
    if (!IsWindowVisible(w) || GetWindow(w, GW_OWNER) || (kind & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)) || is_panel(w)) return TRUE;
    *(HWND *)out = w;
    return FALSE;
}

static HWND main_window(void) {
    HWND w = NULL;
    (void)EnumThreadWindows(GetCurrentThreadId(), is_main, (LPARAM)&w);
    return w;
}

int32_t tilth_desk_own(void) {
    HWND w = main_window();
    WINDOWPLACEMENT p = { .length = sizeof p };
    if (!w || !GetWindowPlacement(w, &p)) return 0;
    if (IsZoomed(w)) return TILTH_OWN_THERE | TILTH_OWN_MAXIMIZED;
    if (!IsIconic(w)) return TILTH_OWN_THERE;
    return TILTH_OWN_THERE | TILTH_OWN_MINIMIZED | (p.flags & WPF_RESTORETOMAXIMIZED ? TILTH_OWN_MAXIMIZED : 0);
}

int32_t tilth_desk_set_own(int32_t how) {
    HWND w = main_window();
    if (!w) return 0;
    if (how & TILTH_OWN_MAXIMIZE) (void)ShowWindow(w, SW_SHOWMAXIMIZED);
    if (how & TILTH_OWN_RAISE) {
        if (IsIconic(w)) (void)ShowWindow(w, SW_RESTORE);
        (void)SetForegroundWindow(w);
    }
    return 1;
}

// ---- screens ----

typedef struct Screens {
    TilthScreen *out;
    size_t room, n;
    bool primary;  // which ones this round is for
} Screens;

static BOOL CALLBACK add_screen(HMONITOR m, HDC dc, RECT *r, LPARAM to) {
    (void)dc;
    (void)r;
    Screens *s = (Screens *)to;
    MONITORINFO i = { .cbSize = sizeof i };
    if (!GetMonitorInfoW(m, &i) || !!(i.dwFlags & MONITORINFOF_PRIMARY) != s->primary) return TRUE;
    UINT dpi = 0u, dpi_y = 0u;
    if (FAILED(GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &dpi, &dpi_y)) || !dpi) dpi = USER_DEFAULT_SCREEN_DPI;
    if (s->n < s->room) {
        s->out[s->n] = (TilthScreen){
            .x = i.rcMonitor.left,
            .y = i.rcMonitor.top,
            .w = i.rcMonitor.right - i.rcMonitor.left,
            .h = i.rcMonitor.bottom - i.rcMonitor.top,
            .work_x = i.rcWork.left,
            .work_y = i.rcWork.top,
            .work_w = i.rcWork.right - i.rcWork.left,
            .work_h = i.rcWork.bottom - i.rcWork.top,
            .scale = (double)dpi / USER_DEFAULT_SCREEN_DPI,
        };
    }
    s->n++;
    return TRUE;
}

size_t tilth_desk_screens(TilthScreen *out, size_t room) {
    DPI_AWARENESS_CONTEXT was = in_pixels();
    Screens s = { .out = out, .room = out ? room : 0u, .primary = true };
    (void)EnumDisplayMonitors(NULL, NULL, add_screen, (LPARAM)&s);
    s.primary = false;
    (void)EnumDisplayMonitors(NULL, NULL, add_screen, (LPARAM)&s);
    as_before(was);
    return s.n;
}

int32_t tilth_desk_pointer(double *x, double *y) {
    DPI_AWARENESS_CONTEXT was = in_pixels();
    POINT p = { 0 };
    BOOL ok = GetCursorPos(&p);
    as_before(was);
    *x = ok ? p.x : 0;
    *y = ok ? p.y : 0;
    return ok ? 1 : 0;
}

// ---- hotkeys ----

// With the lock held. Only those that are held, or are asked for now.
static Key *key_with(uint32_t mods, uint32_t key) {
    for (size_t i = 0u; i < HOLDS; i++) {
        Key *k = &desk.keys[i];
        if ((k->state == KEY_HELD || k->state == KEY_ASKED) && k->mods == mods && k->key == key) return k;
    }
    return NULL;
}

int32_t tilth_desk_hotkey_hold(int32_t id, uint32_t mods, uint32_t key, int32_t place) {
    (void)place;
    if (!vk_of(key)) return TILTH_REFUSED;
    if (!desk_up()) return TILTH_NO_KEYS;
    lock();
    Key *k = key_with(mods, key);
    if (k) {
        k->id = id;
        unlock();
        return TILTH_HELD;
    }
    for (size_t i = 0u; i < HOLDS && !k; i++)
        if (desk.keys[i].state == KEY_FREE) k = &desk.keys[i];
    if (k) *k = (Key){ .id = id, .mods = mods, .key = key, .state = KEY_ASKED };
    unlock();
    if (!k) return TILTH_REFUSED;
    (void)have_it_look(SAY_KEYS);
    lock();
    KeyState said = k->state;
    // One that got no answer in time is let go, so it is not held behind the app's back.
    if (said != KEY_HELD) k->state = said == KEY_ASKED ? KEY_DROPPED : KEY_FREE;
    unlock();
    return said == KEY_HELD ? TILTH_HELD : said == KEY_TAKEN ? TILTH_TAKEN : TILTH_REFUSED;
}

void tilth_desk_hotkey_release(uint32_t mods, uint32_t key, int32_t place) {
    (void)place;
    lock();
    Key *k = key_with(mods, key);
    if (k) k->state = KEY_DROPPED;
    unlock();
    if (k) (void)have_it_look(SAY_KEYS);
}

static bool is_blank(WCHAR c) {
    return c <= 0x20u || (c >= 0x7fu && c <= 0xa0u) || c == 0x1680u || (c >= 0x2000u && c <= 0x200au) || c == 0x2028u || c == 0x2029u
        || c == 0x202fu || c == 0x205fu || c == 0x3000u;
}

size_t tilth_desk_key_types(uint32_t mods, uint32_t key, int32_t place, uint8_t *out, size_t room) {
    (void)place;
    const uint32_t alt_gr = TILTH_CTRL | TILTH_ALT;
    if ((mods & alt_gr) != alt_gr || mods & TILTH_CMD || key >= TILTH_KEY_F || !vk_of(key)) return 0u;
    BYTE state[256] = { 0 };
    state[VK_CONTROL] = state[VK_MENU] = 0x80u;
    if (mods & TILTH_SHIFT) state[VK_SHIFT] = 0x80u;
    HKL layouts[32];
    int many = GetKeyboardLayoutList(ARRAYSIZE(layouts), layouts);
    for (int i = 0; i < many; i++) {
        WCHAR text[8];
        // 4: the keyboard's own state stays as it is, so a dead key asked about here does not change the next letter the user types.
        int n = ToUnicodeEx(vk_of(key), 0u, state, text, ARRAYSIZE(text), 4u, layouts[i]);
        // Below 0 is a dead key, an accent that waits for its letter. It types too.
        size_t to = n < 0 ? 1u : (size_t)n, from = 0u;
        if (to > ARRAYSIZE(text)) to = ARRAYSIZE(text);
        while (from < to && is_blank(text[from])) from++;
        while (to > from && is_blank(text[to - 1u])) to--;
        if (to > from) return give(out, room, text + from, to - from);
    }
    return 0u;
}

uint32_t tilth_desk_key_at(int32_t place) {
    (void)place;
    return 0u;
}

// ---- the icon ----

static HICON icon_of(const uint8_t *rgba, uint32_t w, uint32_t h) {
    BITMAPV5HEADER head = {
        .bV5Size = sizeof head,
        .bV5Width = (LONG)w,
        .bV5Height = -(LONG)h,
        .bV5Planes = 1,
        .bV5BitCount = 32,
        .bV5Compression = BI_BITFIELDS,
        .bV5RedMask = 0x00ff0000u,
        .bV5GreenMask = 0x0000ff00u,
        .bV5BlueMask = 0x000000ffu,
        .bV5AlphaMask = 0xff000000u,
    };
    void *to = NULL;
    HBITMAP color = CreateDIBSection(NULL, (const BITMAPINFO *)&head, DIB_RGB_COLORS, &to, NULL, 0);
    // The picture's own alpha decides, but an icon must have a mask as well. Its rows are whole words.
    uint8_t *none = calloc((size_t)((w + 15u) / 16u * 2u), h);
    HBITMAP mask = none ? CreateBitmap((int)w, (int)h, 1, 1, none) : NULL;
    free(none);
    HICON icon = NULL;
    if (color && to && mask) {
        uint8_t *bgra = to;
        for (size_t i = 0u; i < (size_t)w * h * 4u; i += 4u) {
            bgra[i] = rgba[i + 2u];
            bgra[i + 1u] = rgba[i + 1u];
            bgra[i + 2u] = rgba[i];
            bgra[i + 3u] = rgba[i + 3u];
        }
        ICONINFO i = { .fIcon = TRUE, .hbmMask = mask, .hbmColor = color };
        icon = CreateIconIndirect(&i);
    }
    if (color) (void)DeleteObject(color);
    if (mask) (void)DeleteObject(mask);
    return icon;
}

int32_t tilth_desk_tray_show(const uint8_t *rgba, size_t len, uint32_t w, uint32_t h, uint32_t flags) {
    if (!rgba || !w || !h || w > 1024u || h > 1024u || len != (size_t)w * h * 4u || !desk_up()) return 0;
    HICON icon = icon_of(rgba, w, h);
    if (!icon) return 0;
    lock();
    HICON passed = desk.picture;
    desk.picture = icon;
    desk.tray_flags = flags;
    desk.tray_wanted = true;
    desk.tray_asking = true;
    unlock();
    if (passed) (void)DestroyIcon(passed);
    (void)have_it_look(SAY_TRAY);
    lock();
    desk.tray_asking = false;
    bool seen = desk.tray_seen;
    unlock();
    return seen ? 1 : 0;
}

void tilth_desk_tray_tip(const uint8_t *text, size_t len) {
    WCHAR tip[TIP_ROOM] = { 0 };
    fit_utf8(tip, TIP_ROOM, text, len);
    lock();
    bool other = wcscmp(tip, desk.tip) != 0;
    memcpy(desk.tip, tip, sizeof tip);
    bool wanted = desk.tray_wanted;
    unlock();
    if (other && wanted) let_it_look(SAY_TRAY);
}

void tilth_desk_tray_menu_begin(void) { empty(&desk.building); }

void tilth_desk_tray_menu_line(int32_t id, uint32_t flags, const uint8_t *text, size_t len) {
    Lines *l = &desk.building;
    if (l->n == l->room) {
        size_t room = l->room ? l->room * 2u : 8u;
        Line *more = realloc(l->at, room * sizeof *more);
        if (!more) return;
        l->at = more;
        l->room = room;
    }
    WCHAR *words = wide(text, len);
    if (words) l->at[l->n++] = (Line){ .id = id, .flags = flags, .text = words };
}

void tilth_desk_tray_menu_end(void) {
    lock();
    Lines old = desk.menu;
    desk.menu = desk.building;
    desk.menu_new = true;
    bool wanted = desk.tray_wanted;
    unlock();
    desk.building = (Lines){ 0 };
    empty(&old);
    if (wanted) let_it_look(SAY_TRAY);
}

void tilth_desk_tray_hide(void) {
    lock();
    bool was = desk.tray_wanted;
    desk.tray_wanted = desk.tray_seen = false;
    HICON passed = desk.picture;
    desk.picture = NULL;
    unlock();
    if (passed) (void)DestroyIcon(passed);
    if (was) (void)have_it_look(SAY_TRAY);
}

// ---- notifications ----

int32_t tilth_desk_notify(const uint8_t *title, size_t title_len, const uint8_t *body, size_t body_len) {
    WCHAR head[ARRAYSIZE(desk.note_title)] = { 0 }, words[ARRAYSIZE(desk.note_body)] = { 0 };
    fit_utf8(head, ARRAYSIZE(head), title, title_len);
    fit_utf8(words, ARRAYSIZE(words), body, body_len);
    // Without words of its own Windows shows none at all.
    if (!words[0]) fit(words, ARRAYSIZE(words), head);
    if (!words[0]) return 0;
    lock();
    // Only an icon that is up can carry one.
    bool can = desk.tray_seen;
    if (can) {
        memcpy(desk.note_title, head, sizeof head);
        memcpy(desk.note_body, words, sizeof words);
        desk.note_waits = true;
        desk.note_taken = false;
    }
    unlock();
    if (!can) return 0;
    // One that is not done in time is still on its way.
    if (!have_it_look(SAY_NOTE)) return 1;
    lock();
    bool taken = desk.note_taken;
    unlock();
    return taken ? 1 : 0;
}

// ---- launch at login ----

// The current user's own, never the computer's, so it asks for no administrator. The installer knows these names too.
static const WCHAR run_key[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
static const WCHAR approved_key[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
enum { LOGIN_ROOM = 64 };

// The entry's name as Windows writes names. False when it is none that fits.
static bool login_name_of(const uint8_t *name, size_t len, WCHAR out[LOGIN_ROOM]) {
    int n = len && len < LOGIN_ROOM ? MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)name, (int)len, out, LOGIN_ROOM - 1) : 0;
    out[n > 0 ? n : 0] = 0;
    return n > 0;
}

int32_t tilth_desk_login(const uint8_t *name, size_t name_len) {
    WCHAR login_name[LOGIN_ROOM];
    if (!login_name_of(name, name_len, login_name)) return TILTH_LOGIN_OFF;
    if (RegGetValueW(HKEY_CURRENT_USER, run_key, login_name, RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND, NULL, NULL, NULL)) return TILTH_LOGIN_OFF;
    // The switch in Task Manager and in Settings: 12 bytes, the first one odd when the user turned it off. Without any it is on.
    BYTE mark[32] = { 0 };
    DWORD n = sizeof mark;
    LSTATUS said = RegGetValueW(HKEY_CURRENT_USER, approved_key, login_name, RRF_RT_REG_BINARY, NULL, mark, &n);
    return !said && n > 0u && mark[0] & 1u ? TILTH_LOGIN_OFF : TILTH_LOGIN_ON;
}

int32_t tilth_desk_set_login(int32_t on, const uint8_t *name, size_t name_len, const uint8_t *exe, size_t exe_len) {
    WCHAR login_name[LOGIN_ROOM];
    if (!login_name_of(name, name_len, login_name)) return 0;
    if (!on) {
        LSTATUS said = RegDeleteKeyValueW(HKEY_CURRENT_USER, run_key, login_name);
        return !said || said == ERROR_FILE_NOT_FOUND ? 1 : 0;
    }
    if (!exe_len) return 0;
    WCHAR *path = wide(exe, exe_len);
    if (!path) return 0;
    static const WCHAR rest[] = L"\" --hidden";
    size_t n = wcslen(path);
    WCHAR *command = calloc(1u + n + ARRAYSIZE(rest), sizeof *command);
    bool done = false;
    if (command) {
        // In quotes, because a path may have spaces in it.
        command[0] = L'"';
        memcpy(command + 1, path, n * sizeof *path);
        memcpy(command + 1u + n, rest, sizeof rest);
        DWORD size = (DWORD)((wcslen(command) + 1u) * sizeof *command);
        done = !RegSetKeyValueW(HKEY_CURRENT_USER, run_key, login_name, REG_SZ, command, size);
    }
    free(command);
    free(path);
    // Turned on here, it is on, even if it was turned off in Task Manager before.
    static const BYTE mark[12] = { 2 };
    return done && !RegSetKeyValueW(HKEY_CURRENT_USER, approved_key, login_name, REG_BINARY, mark, sizeof mark) ? 1 : 0;
}

// ---- one copy ----

static HANDLE lock_file = INVALID_HANDLE_VALUE;

static HANDLE open_lock(const uint8_t *dir, size_t len) {
    static const WCHAR name[] = L"\\tilth.lock";
    WCHAR *folder = wide(dir, len);
    WCHAR *path = folder ? calloc(wcslen(folder) + ARRAYSIZE(name), sizeof *path) : NULL;
    HANDLE f = INVALID_HANDLE_VALUE;
    if (path && folder[0]) {
        memcpy(path, folder, wcslen(folder) * sizeof *path);
        memcpy(path + wcslen(folder), name, sizeof name);
        f = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_ALWAYS,
            FILE_ATTRIBUTE_NORMAL, NULL);
    }
    free(path);
    free(folder);
    return f;
}

enum { NAME_ROOM = 40 };

// The desk window of the copy that has this lock is called by the file itself, not by its path, which can be written in many ways.
static void name_for(HANDLE f, WCHAR out[NAME_ROOM]) {
    BY_HANDLE_FILE_INFORMATION i = { 0 };
    if (!GetFileInformationByHandle(f, &i)) i = (BY_HANDLE_FILE_INFORMATION){ 0 };
    DWORD parts[] = { i.dwVolumeSerialNumber, i.nFileIndexHigh, i.nFileIndexLow };
    fit(out, NAME_ROOM, L"Tilth ");
    for (size_t k = 0u, at = 6u; k < ARRAYSIZE(parts); k++)
        for (int shift = 28; shift >= 0; shift -= 4, at++) {
            out[at] = L"0123456789abcdef"[(parts[k] >> shift) & 15u];
            out[at + 1u] = 0;
        }
}

int32_t tilth_desk_first(const uint8_t *dir, size_t dir_len) {
    if (lock_file != INVALID_HANDLE_VALUE) return 1;
    HANDLE f = open_lock(dir, dir_len);
    if (f == INVALID_HANDLE_VALUE) return -1;
    // The whole of the file, as Tilth has always locked it, so an older copy is seen too. Windows lets go when the program ends, however it ends.
    OVERLAPPED at = { 0 };
    if (!LockFileEx(f, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, MAXDWORD, MAXDWORD, &at)) {
        DWORD why = GetLastError();
        (void)CloseHandle(f);
        return why == ERROR_LOCK_VIOLATION || why == ERROR_IO_PENDING ? 0 : -1;
    }
    lock_file = f;
    static WCHAR name[NAME_ROOM];
    name_for(f, name);
    HWND w = desk_up();
    DWORD_PTR done = 0;
    if (w) (void)SendMessageTimeoutW(w, WM_SETTEXT, 0, (LPARAM)name, SMTO_BLOCK | SMTO_ABORTIFHUNG, WAIT_MS, &done);
    return 1;
}

int32_t tilth_desk_ask_first(const uint8_t *dir, size_t dir_len) {
    HANDLE f = open_lock(dir, dir_len);
    if (f == INVALID_HANDLE_VALUE) return 0;
    WCHAR name[NAME_ROOM];
    name_for(f, name);
    (void)CloseHandle(f);
    // A copy that is only just starting has the lock a moment before it has its window.
    HWND w = NULL;
    for (int i = 0; i < 10 && !(w = FindWindowExW(NULL, NULL, window_class, name)); i++) Sleep(50);
    if (!w) return 0;
    // The user started this copy, so this one may come to the front, and hands that on.
    DWORD pid = 0;
    (void)GetWindowThreadProcessId(w, &pid);
    (void)AllowSetForegroundWindow(pid ? pid : ASFW_ANY);
    DWORD_PTR heard = 0;
    return SendMessageTimeoutW(w, RegisterWindowMessageW(L"Tilth.Show"), 0, 0, SMTO_BLOCK | SMTO_ABORTIFHUNG, 500u, &heard) && heard ? 1 : 0;
}

// ---- apps, folders and this program ----

// Whether the window has a button in the taskbar, which is what makes it an app to the user.
static bool on_taskbar(HWND w) {
    if (!IsWindowVisible(w)) return false;
    // A window on another desktop, or an app that is asleep, is there but cloaked.
    DWORD cloaked = 0;
    if (SUCCEEDED(DwmGetWindowAttribute(w, DWMWA_CLOAKED, &cloaked, sizeof cloaked)) && cloaked) return false;
    LONG_PTR style = GetWindowLongPtrW(w, GWL_EXSTYLE);
    if (style & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)) return false;
    return style & WS_EX_APPWINDOW || !GetWindow(w, GW_OWNER);
}

typedef struct Running {
    uint8_t *out;
    size_t room, len;
    DWORD *seen;
    size_t n, seen_room;
    WCHAR *path;
} Running;

static void add_text(Running *r, const WCHAR *text, size_t n) {
    bool some = r->len < r->room;
    size_t room = some ? r->room - r->len : 0u;
    size_t len = give(some ? r->out + r->len : NULL, room, text, n);
    if (len < room) r->out[r->len + len] = 0u;
    r->len += len + 1u;
}

// What the program calls itself ("Google Chrome"), else its file's name without the ending.
static void add_name(Running *r, const WCHAR *path, size_t n) {
    DWORD size = GetFileVersionInfoSizeW(path, NULL);
    void *info = size ? malloc(size) : NULL;
    bool done = false;
    if (info && GetFileVersionInfoW(path, 0, size, info)) {
        struct {
            WORD language, page;
        } *tongue = NULL;
        UINT len = 0u;
        if (VerQueryValueW(info, L"\\VarFileInfo\\Translation", (void **)&tongue, &len) && tongue && len >= sizeof *tongue) {
            WCHAR at[64], *name = NULL;
            (void)wsprintfW(at, L"\\StringFileInfo\\%04x%04x\\FileDescription", tongue->language, tongue->page);
            if (VerQueryValueW(info, at, (void **)&name, &len) && name) {
                size_t from = 0u, to = wcsnlen(name, len);
                while (from < to && is_blank(name[from])) from++;
                while (to > from && is_blank(name[to - 1u])) to--;
                if (to > from) {
                    add_text(r, name + from, to - from);
                    done = true;
                }
            }
        }
    }
    free(info);
    if (done) return;
    size_t from = n, to = n;
    while (from > 0u && path[from - 1u] != L'\\') from--;
    for (size_t i = n; i > from + 1u; i--)
        if (path[i - 1u] == L'.') {
            to = i - 1u;
            break;
        }
    add_text(r, path + from, to - from);
}

static BOOL CALLBACK add_running(HWND w, LPARAM to) {
    Running *r = (Running *)to;
    if (!on_taskbar(w)) return TRUE;
    DWORD pid = 0;
    (void)GetWindowThreadProcessId(w, &pid);
    if (!pid || pid == GetCurrentProcessId()) return TRUE;
    size_t n = path_of(pid, r->path);
    if (is_frame(r->path, n)) {
        // A frame with no app in it is no app.
        pid = inside_frame(w, pid);
        if (!pid) return TRUE;
        n = path_of(pid, r->path);
    }
    for (size_t i = 0u; i < r->n; i++)
        if (r->seen[i] == pid) return TRUE;
    if (r->n == r->seen_room) {
        size_t room = r->seen_room ? r->seen_room * 2u : 32u;
        DWORD *more = realloc(r->seen, room * sizeof *more);
        if (!more) return FALSE;
        r->seen = more;
        r->seen_room = room;
    }
    r->seen[r->n++] = pid;
    if (!n) return TRUE;
    r->path[n] = 0;
    add_name(r, r->path, n);
    add_text(r, r->path, n);
    return TRUE;
}

size_t tilth_desk_running(uint8_t *out, size_t room) {
    Running r = { .out = out, .room = out ? room : 0u, .path = malloc((PATH_ROOM + 1u) * sizeof(WCHAR)) };
    if (r.path) (void)EnumWindows(add_running, (LPARAM)&r);
    free(r.seen);
    free(r.path);
    return r.len;
}

// Blood reads the shortcuts in the two Start menus.
size_t tilth_desk_installed(uint8_t *out, size_t room) {
    (void)out;
    (void)room;
    return 0u;
}

size_t tilth_desk_folder(int32_t which, uint8_t *out, size_t room) {
    const GUID *id;
    switch (which) {
        case TILTH_FOLDER_HOME: id = &FOLDERID_Profile; break;
        case TILTH_FOLDER_DATA: id = &FOLDERID_RoamingAppData; break;
        case TILTH_FOLDER_DOWNLOADS: id = &FOLDERID_Downloads; break;
        case TILTH_FOLDER_APPS: id = &FOLDERID_Programs; break;
        case TILTH_FOLDER_ALL_APPS: id = &FOLDERID_CommonPrograms; break;
        default: return 0u;
    }
    WCHAR *path = NULL;
    size_t n = 0u;
    if (SUCCEEDED(SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, NULL, &path)) && path) n = give(out, room, path, wcslen(path));
    CoTaskMemFree(path);
    return n;
}

size_t tilth_desk_exe(uint8_t *out, size_t room) {
    WCHAR *path = malloc(PATH_ROOM * sizeof *path);
    if (!path) return 0u;
    DWORD n = GetModuleFileNameW(NULL, path, PATH_ROOM);
    size_t len = n < PATH_ROOM ? give(out, room, path, n) : 0u;
    free(path);
    return len;
}

int64_t tilth_desk_pid(void) { return (int64_t)GetCurrentProcessId(); }

// ---- the file dialog ----

// It runs its own loop of messages until it is closed, so it has a thread of its own: on the app's, nothing else would go on meanwhile.
static struct {
    HANDLE thread;
    DWORD id;
    HWND owner;
    WCHAR *title;
    // With `desk.lock`.
    bool open;
    bool failed;
    WCHAR *path;  // from the shell, or NULL when nothing was picked
} dialog;

// Shows it until it is closed. False when it did not come up.
static bool show_dialog(WCHAR **path) {
    const COMDLG_FILTERSPEC json = { L"*.json", L"*.json" };
    IFileOpenDialog *d = NULL;
    IShellItem *item = NULL;
    DWORD how = 0;
    bool ok = SUCCEEDED(CoCreateInstance(&CLSID_FileOpenDialog, NULL, CLSCTX_INPROC_SERVER, &IID_IFileOpenDialog, (void **)&d)) && SUCCEEDED(IFileOpenDialog_GetOptions(d, &how)) &&
        SUCCEEDED(IFileOpenDialog_SetOptions(d, how | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR | FOS_PATHMUSTEXIST | FOS_FILEMUSTEXIST)) &&
        SUCCEEDED(IFileOpenDialog_SetFileTypes(d, 1u, &json));
    if (ok) {
        if (dialog.title) (void)IFileOpenDialog_SetTitle(d, dialog.title);
        HRESULT end = IFileOpenDialog_Show(d, dialog.owner);
        ok = end == HRESULT_FROM_WIN32(ERROR_CANCELLED) ||
            (SUCCEEDED(end) && SUCCEEDED(IFileOpenDialog_GetResult(d, &item)) && SUCCEEDED(IShellItem_GetDisplayName(item, SIGDN_FILESYSPATH, path)));
    }
    if (item) (void)IShellItem_Release(item);
    if (d) (void)IFileOpenDialog_Release(d);
    return ok;
}

static DWORD WINAPI dialog_thread(void *none) {
    (void)none;
    HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    WCHAR *path = NULL;
    bool ok = SUCCEEDED(com) && show_dialog(&path);
    if (SUCCEEDED(com)) CoUninitialize();
    lock();
    dialog.open = false;
    dialog.failed = !ok;
    dialog.path = path;
    push(TILTH_EVENT_PICKED, 0);
    unlock();
    return 0;
}

static bool dialog_open(void) {
    lock();
    bool open = dialog.open;
    unlock();
    return open;
}

int32_t tilth_desk_dialog_open(const uint8_t *title, size_t len) {
    if (dialog_open()) {
        tilth_desk_dialog_raise();
        return 1;
    }
    // The last one's thread has said all it had to say.
    if (dialog.thread) (void)CloseHandle(dialog.thread);
    CoTaskMemFree(dialog.path);
    free(dialog.title);
    dialog.path = NULL;
    dialog.title = wide(title, len);
    // The garden waits behind it, and it stays over the garden.
    dialog.owner = main_window();
    lock();
    desk.app_thread = GetCurrentThreadId();
    dialog.open = true;
    unlock();
    dialog.thread = CreateThread(NULL, 0, dialog_thread, NULL, 0, &dialog.id);
    if (dialog.thread) return 1;
    lock();
    dialog.open = false;
    unlock();
    return 0;
}

static bool is_dialog(HWND w) {
    WCHAR kind[8] = { 0 };
    return GetClassNameW(w, kind, 8) && !wcscmp(kind, L"#32770") && IsWindowVisible(w);
}

// The topmost comes first: a word of the dialog's own, such as that there is no such file, stands over it.
static BOOL CALLBACK raise_dialog(HWND w, LPARAM none) {
    (void)none;
    if (!is_dialog(w)) return TRUE;
    (void)SetForegroundWindow(w);
    return FALSE;
}

static BOOL CALLBACK cancel_dialog(HWND w, LPARAM none) {
    (void)none;
    if (is_dialog(w)) (void)PostMessageW(w, WM_COMMAND, IDCANCEL, 0);
    return TRUE;
}

void tilth_desk_dialog_raise(void) {
    if (dialog_open()) (void)EnumThreadWindows(dialog.id, raise_dialog, 0);
}

int64_t tilth_desk_dialog_picked(uint8_t *out, size_t room) {
    lock();
    int64_t n = dialog.failed ? -1 : dialog.path ? (int64_t)give(out, room, dialog.path, wcslen(dialog.path)) : 0;
    unlock();
    return n;
}

void tilth_desk_dialog_drop(void) {
    // It tells its owner, a window of this thread, that it goes, so what is sent here is answered meanwhile. One that is still coming up hears it later.
    for (DWORD from = GetTickCount(); dialog_open() && GetTickCount() - from < WAIT_MS;) {
        (void)EnumThreadWindows(dialog.id, cancel_dialog, 0);
        (void)MsgWaitForMultipleObjects(1u, &dialog.thread, FALSE, 50u, QS_SENDMESSAGE);
        MSG m;
        (void)PeekMessageW(&m, NULL, 0u, 0u, PM_NOREMOVE | PM_QS_SENDMESSAGE);
    }
}

// ---- less motion ----

int32_t tilth_desk_reduced_motion(void) {
    BOOL moves = TRUE;
    return SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0u, &moves, 0u) && !moves ? 1 : 0;
}

// ---- keys the window package does not tell of ----

static HHOOK spare_hook;
static int32_t spares;

static bool is_spare(WPARAM key) {
    return (key >= VK_SHIFT && key <= VK_CAPITAL) || (key >= VK_LWIN && key <= VK_APPS) || (key >= VK_F13 && key <= VK_F24) ||
           key == VK_NUMLOCK || key == VK_SCROLL || (key >= VK_LSHIFT && key <= VK_LAUNCH_APP2);
}

static LRESULT CALLBACK hear_spare(int code, WPARAM key, LPARAM how) {
    // Bit 31: it was let go. Bit 30: it was down already.
    if (code == HC_ACTION && !(how & 0xC0000000) && is_spare(key)) spares++;
    return CallNextHookEx(NULL, code, key, how);
}

// The hook is for this thread's own windows alone, and is called as the app's loop takes a key from its queue.
int32_t tilth_desk_spare_keys(int32_t on) {
    int32_t n = spares;
    spares = 0;
    if (on && !spare_hook) spare_hook = SetWindowsHookExW(WH_KEYBOARD, hear_spare, NULL, GetCurrentThreadId());
    if (!on && spare_hook) {
        (void)UnhookWindowsHookEx(spare_hook);
        spare_hook = NULL;
    }
    return on ? n : 0;
}

// ---- what only a Mac asks for ----

int32_t tilth_desk_titles(void) { return TILTH_TITLES_ALWAYS; }
int32_t tilth_desk_ask_titles(void) { return TILTH_ASK_NO; }
int32_t tilth_desk_os_version(void) { return 0; }
void tilth_desk_stay_awake(int32_t on) { (void)on; }
void tilth_desk_dock(int32_t shown) { (void)shown; }
