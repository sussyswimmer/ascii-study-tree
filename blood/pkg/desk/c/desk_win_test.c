// Checks desk_win.c on Windows or under Wine, which needs a screen (Xvfb will do). No package builds this file. To run it:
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

int main(void) {
    panels_take_the_keyboard();
    the_session_ends();
    printf("%d checks, %d failed\n", checks, failed);
    return failed != 0;
}
