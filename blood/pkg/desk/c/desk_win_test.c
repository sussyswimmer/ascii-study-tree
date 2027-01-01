// Checks desk_win.c on Windows or under Wine, which needs a screen and a window manager (Xvfb and openbox will do). No package builds this file: blood.yml does, on GitHub's Windows machine. To run it here:
//   x86_64-w64-mingw32-gcc -std=c2x -DUNICODE -D_UNICODE -DCOBJMACROS -Wall -Wextra -o <somewhere>/desk_win_test.exe
//     pkg/desk/c/desk_win_test.c pkg/desk/c/desk_win.c -luser32 -lshell32 -lole32 -ladvapi32 -lgdi32 -ldwmapi -lversion -lshcore
//   wine <somewhere>/desk_win_test.exe
#include "desk.h"

#include <stdio.h>
#include <windows.h>

static int checks, failed;
#define CHECK(that) (checks++, (that) ? (void)0 : (void)(failed++, printf("line %d: %s\n", __LINE__, #that)))

// Reads the queue until `kind` is in it, for a second.
static bool told(int32_t kind) {
    TilthEvent e;
    for (int i = 0; i < 500; i++, Sleep(2))
        while (tilth_desk_next(&e))
            if (e.kind == kind) return true;
    return false;
}

static DWORD WINAPI end_session(void *w) {
    DWORD_PTR done = 0;
    return SendMessageTimeoutW((HWND)w, WM_ENDSESSION, TRUE, 0, SMTO_NORMAL, 20000, &done) != 0;
}

// Windows ends a program once its windows have answered that the session is over, so the answer waits until Tilth has saved: desktop.rs saves inside its own
// answer. This is the last check, because the desk thread is held from then on.
static void the_session_ends(void) {
    CHECK(tilth_desk_hotkey_hold(1, TILTH_CTRL | TILTH_ALT | TILTH_SHIFT, TILTH_KEY_F + 11u, -1) == TILTH_HELD);
    HWND w = FindWindowW(L"TilthDesk", NULL);
    CHECK(w != NULL);

    // Called off by another program: nothing is said.
    (void)SendMessageW(w, WM_ENDSESSION, FALSE, 0);
    TilthEvent e;
    CHECK(tilth_desk_next(&e) == 0);

    HANDLE asking = CreateThread(NULL, 0, end_session, w, 0, NULL);
    CHECK(told(TILTH_EVENT_QUIT));
    CHECK(WaitForSingleObject(asking, 300) == WAIT_TIMEOUT);
    // The desk thread still does what the app asks of it on its way out.
    DWORD from = GetTickCount();
    tilth_desk_hotkey_release(TILTH_CTRL | TILTH_ALT | TILTH_SHIFT, TILTH_KEY_F + 11u, -1);
    CHECK(tilth_desk_hotkey_hold(2, TILTH_CTRL | TILTH_ALT | TILTH_SHIFT, TILTH_KEY_F + 10u, -1) == TILTH_HELD);
    tilth_desk_tray_hide();
    CHECK(GetTickCount() - from < 900u);
    CHECK(WaitForSingleObject(asking, 0) == WAIT_TIMEOUT);
}

static LRESULT CALLBACK never_active(HWND w, UINT m, WPARAM wp, LPARAM lp) { return m == WM_MOUSEACTIVATE ? MA_NOACTIVATE : DefWindowProcW(w, m, wp, lp); }

// The widget and the overlay come up without the keyboard, and take it at a click: widget.rs and lockin.rs make them so with `focusable` off a Mac.
static void panels_take_the_keyboard(void) {
    WNDCLASSW c = { .lpfnWndProc = never_active, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"ThePackages" };
    (void)RegisterClassW(&c);
    HWND garden = CreateWindowExW(0, c.lpszClassName, L"Garden", WS_OVERLAPPEDWINDOW, 0, 0, 200, 200, NULL, NULL, c.hInstance, NULL);
    (void)ShowWindow(garden, SW_SHOW);
    // As the window package makes them.
    HWND panel = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, c.lpszClassName, L"Panel", WS_POPUP, 10, 10, 80, 80, NULL, NULL, c.hInstance, NULL);
    (void)ShowWindow(panel, SW_SHOWNOACTIVATE);
    (void)SetActiveWindow(garden);
    CHECK(SendMessageW(panel, WM_MOUSEACTIVATE, (WPARAM)panel, MAKELPARAM(HTCLIENT, WM_LBUTTONDOWN)) == MA_NOACTIVATE);

    // Twice is as once.
    tilth_desk_open_panels();
    tilth_desk_open_panels();
    CHECK(SendMessageW(panel, WM_MOUSEACTIVATE, (WPARAM)panel, MAKELPARAM(HTCLIENT, WM_LBUTTONDOWN)) == MA_ACTIVATE);
    LONG_PTR kind = GetWindowLongPtrW(panel, GWL_EXSTYLE);
    CHECK(!(kind & (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)) && (kind & WS_EX_TOPMOST));
    CHECK(IsWindowVisible(panel) && GetActiveWindow() == garden);
    // The garden is not one, and is still the window that Tilth looks at as its own.
    CHECK(SendMessageW(garden, WM_MOUSEACTIVATE, (WPARAM)garden, MAKELPARAM(HTCLIENT, WM_LBUTTONDOWN)) == MA_NOACTIVATE);
    CHECK(tilth_desk_own() == TILTH_OWN_THERE);
    (void)ShowWindow(garden, SW_HIDE);
    CHECK(tilth_desk_own() == 0);
    (void)DestroyWindow(panel);
    (void)DestroyWindow(garden);
}

static BOOL CALLBACK is_file_dialog(HWND w, LPARAM found) {
    WCHAR kind[8] = { 0 };
    DWORD process = 0;
    (void)GetWindowThreadProcessId(w, &process);
    if (process == GetCurrentProcessId() && IsWindowVisible(w) && GetClassNameW(w, kind, 8) && !wcscmp(kind, L"#32770")) ++*(int *)found;
    return TRUE;
}

static int file_dialogs(void) {
    int n = 0;
    (void)EnumWindows(is_file_dialog, (LPARAM)&n);
    return n;
}

// Turns the app's messages, as its loop goes on doing, until there are so many dialogs, for so long at most.
static bool until_dialogs(int n, DWORD ms) {
    for (DWORD from = GetTickCount(); file_dialogs() != n && GetTickCount() - from < ms;) {
        MSG m;
        while (PeekMessageW(&m, NULL, 0u, 0u, PM_REMOVE)) (void)DispatchMessageW(&m);
        Sleep(25);
    }
    return file_dialogs() == n;
}

// The file dialog has a thread of its own, so the app goes on while it is open.
static void the_file_dialog_waits_alone(void) {
    WNDCLASSW c = { .lpfnWndProc = DefWindowProcW, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"TheGarden" };
    (void)RegisterClassW(&c);
    HWND garden = CreateWindowExW(0, c.lpszClassName, L"Garden", WS_OVERLAPPEDWINDOW, 0, 0, 600, 400, NULL, NULL, c.hInstance, NULL);
    (void)ShowWindow(garden, SW_SHOW);
    const uint8_t title[] = "Import a garden";

    DWORD from = GetTickCount();
    CHECK(tilth_desk_dialog_open(title, sizeof title - 1u) == 1);
    CHECK(GetTickCount() - from < 1000u);
    CHECK(until_dialogs(1, 20000));
    CHECK(!IsWindowEnabled(garden));
    // A second press opens no second one, and nothing was picked yet.
    CHECK(tilth_desk_dialog_open(title, sizeof title - 1u) == 1);
    CHECK(!until_dialogs(2, 1500));
    CHECK(file_dialogs() == 1);
    CHECK(!told(TILTH_EVENT_PICKED));

    // Tilth ends with it open.
    from = GetTickCount();
    tilth_desk_dialog_drop();
    CHECK(GetTickCount() - from < 900u);
    CHECK(file_dialogs() == 0);
    CHECK(told(TILTH_EVENT_PICKED));
    CHECK(tilth_desk_dialog_picked(NULL, 0u) == 0);
    CHECK(IsWindowEnabled(garden));

    // And it can be opened again.
    CHECK(tilth_desk_dialog_open(title, sizeof title - 1u) == 1);
    CHECK(until_dialogs(1, 20000));
    tilth_desk_dialog_drop();
    CHECK(told(TILTH_EVENT_PICKED));
    (void)DestroyWindow(garden);
}

// "Animation effects" in Settings, off and on again. It is left as it was.
static void motion_follows_the_system(void) {
    BOOL before = TRUE;
    CHECK(SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0u, &before, 0u));
    for (intptr_t moves = 0; moves < 2; moves++) {
        CHECK(SystemParametersInfoW(SPI_SETCLIENTAREAANIMATION, 0u, (void *)moves, 0u));
        CHECK(tilth_desk_reduced_motion() == (moves ? 0 : 1));
    }
    (void)SystemParametersInfoW(SPI_SETCLIENTAREAANIMATION, 0u, (void *)(intptr_t)before, 0u);
}

static void stroke(WORD key) {
    INPUT i[2] = { { .type = INPUT_KEYBOARD, .ki = { .wVk = key } }, { .type = INPUT_KEYBOARD, .ki = { .wVk = key, .dwFlags = KEYEVENTF_KEYUP } } };
    CHECK(SendInput(2u, i, sizeof *i) == 2u);
}

// Takes what came for the window for a moment, as the app's loop does, and then asks. `*presses` counts the keys that the window was told of.
static int32_t spare_after(int32_t on, int *presses) {
    MSG m;
    for (int i = 0; i < 20; i++, Sleep(10))
        while (PeekMessageW(&m, NULL, 0u, 0u, PM_REMOVE)) {
            *presses += m.message == WM_KEYDOWN || m.message == WM_SYSKEYDOWN;
            (void)DispatchMessageW(&m);
        }
    return tilth_desk_spare_keys(on);
}

// Keys that the window package drops are heard beside it, while they are listened for.
static void spare_keys_are_heard(void) {
    WNDCLASSW c = { .lpfnWndProc = DefWindowProcW, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"TheKeys" };
    (void)RegisterClassW(&c);
    HWND garden = CreateWindowExW(0, c.lpszClassName, L"Garden", WS_OVERLAPPEDWINDOW, 0, 0, 200, 200, NULL, NULL, c.hInstance, NULL);
    (void)ShowWindow(garden, SW_SHOW);
    // Windows lets the program that the last input came from take the front.
    stroke(VK_SHIFT);
    (void)SetForegroundWindow(garden);
    int presses = 0;
    for (int i = 0; i < 20 && GetForegroundWindow() != garden; i++) (void)spare_after(0, &presses);
    CHECK(GetForegroundWindow() == garden && GetFocus() == garden);

    // What came before it listened does not count.
    stroke(VK_APPS);
    CHECK(spare_after(1, &presses) == 0);
    presses = 0;
    stroke(VK_APPS);
    CHECK(spare_after(1, &presses) == 1);
    stroke(VK_SHIFT);
    stroke(VK_CONTROL);
    CHECK(spare_after(1, &presses) == 2);
    stroke(VK_F13);
    CHECK(spare_after(1, &presses) == 1);
    CHECK(spare_after(1, &presses) == 0);
    static const WORD KNOWN[] = { 'A', VK_RETURN, VK_SPACE, VK_TAB, VK_ESCAPE, VK_LEFT, VK_DELETE, VK_F5 };
    for (size_t i = 0u; i < sizeof KNOWN / sizeof *KNOWN; i++) stroke(KNOWN[i]);
    CHECK(spare_after(1, &presses) == 0);
    // The window had them all as well.
    CHECK(presses == 4 + (int)(sizeof KNOWN / sizeof *KNOWN));

    CHECK(spare_after(0, &presses) == 0);
    stroke(VK_APPS);
    CHECK(spare_after(1, &presses) == 0);
    (void)tilth_desk_spare_keys(0);
    (void)DestroyWindow(garden);
}

int main(void) {
    motion_follows_the_system();
    panels_take_the_keyboard();
    the_file_dialog_waits_alone();
    spare_keys_are_heard();
    the_session_ends();
    printf("%d checks, %d failed\n", checks, failed);
    return failed != 0;
}
