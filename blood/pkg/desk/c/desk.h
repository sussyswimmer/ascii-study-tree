// What Tilth asks of the computer that Blood's window package does not do. One interface, one
// file per system: desk_linux.c (with bus_linux.c, tray_linux.c and motion_linux.c), desk_win.c and desk_mac.m.
//
// Rules for every function:
// - All of them are called from one thread, the app's main thread, except
//   tilth_desk_installed and tilth_desk_folder, which any thread may call. None calls back into Blood:
//   what the system has to say waits in one queue, read with tilth_desk_next.
// - Text is UTF-8. Text in is (pointer, length) and not terminated. Text out is (buffer, room): at
//   most `room` bytes are written, never terminated, and the length of the whole text is returned
//   (or put in a field), so a caller that sees more than `room` may ask again with more.
// - None waits longer than about a second, and most answer at once.
// - A window's title is the user's own business. It is written to the caller's buffer and is never
//   kept, logged, or put in an error.
// - "Not available" is always an answer. A system that cannot do a thing says so with the value
//   named for it and does nothing else.
// - Places and sizes are in the system's own units, from the top left of the first screen: pixels on
//   Windows and X11, points on a Mac (where a screen's scale is then 1).
#ifndef TILTH_DESK_H
#define TILTH_DESK_H

#include <stddef.h>
#include <stdint.h>

#if defined(__cplusplus)
extern "C" {
#endif

// This Tilth's name among programs, the same as desk.folders.APP_ID.
#define TILTH_APP_ID "com.tilth.app.blood"

// ---- the app in front ----

enum {
    TILTH_FRONT_OWN = 1,         // the window is Tilth's own
    TILTH_FRONT_UNANSWERED = 2,  // the app did not say its title in time, and nothing else gave one (Mac)
    TILTH_FRONT_PLACE = 4,       // x, y, w and h are known, and w and h are above 0
};

typedef struct TilthFront {
    int64_t pid;  // the window's process, -1 when it is not known
    double x, y, w, h;
    uint64_t app_len;
    uint64_t title_len;
    uint32_t flags;
    uint32_t spare;
} TilthFront;

// The window in front. Returns 1 when there is one, 0 when the system says that none is, -1 when
// it cannot be asked here.
// `app` is the whole path of the program's file, or the app's name when the path is not known. On a
// Mac it is the bundle's path ("/Applications/Google Chrome.app"). Blood makes the rule's key of it.
// `title` is the window's title as the system gives it, or empty. On a Mac Blood takes off what Chromium adds for screen readers.
// Windows: GetForegroundWindow. The lock screen (LockApp) is a window like any other here; Blood
//   counts it as none.
// Mac: the app in front even when it has no window; 0 while the screen is locked, the display
//   sleeps, a screen saver runs or another user's session is in front. The title takes the
//   Accessibility permission (else Screen Recording), asked for no longer than 0.8 s.
//   With no room for a title (`title_room` 0) the app is not asked at all.
// Linux: _NET_ACTIVE_WINDOW, _NET_WM_NAME and then WM_NAME. -1 without an X display.
int32_t tilth_desk_front(TilthFront *out, uint8_t *app, size_t app_room, uint8_t *title, size_t title_room);

// Milliseconds since the last key press or pointer move in this user's session, or -1 when that
// cannot be read. Never an error: a clock that went round counts as 0.
int64_t tilth_desk_idle_ms(void);

// Brings the app of that process to the front, as far as the system allows. Returns 1 when it was
// asked, 0 when there is no such app or no way to. On Windows only the program in front may hand
// the front on, so there it only allows the other app to take it, and returns 0.
int32_t tilth_desk_forward(int64_t pid);

// ---- Tilth's own main window ----

enum {
    TILTH_OWN_THERE = 1,      // it is open and not hidden
    TILTH_OWN_MAXIMIZED = 2,  // also while it is minimized and comes back maximized (Windows, X11)
    TILTH_OWN_MINIMIZED = 4,
    TILTH_OWN_FULL = 8,       // in a full screen of its own, until it is all the way out of it; on a Mac alone
};
// How the one window of this program that the taskbar or the Dock shows stands: the flags above, or 0
// when there is none. Panels are not it. A Mac window is never maximized.
int32_t tilth_desk_own(void);

enum {
    TILTH_OWN_RAISE = 1,     // out of the taskbar or the Dock if it is there, and to the front with the keyboard
    TILTH_OWN_MAXIMIZE = 2,  // nothing on a Mac
    TILTH_OWN_LEAVE_FULL = 4, // starts it on its way out of full screen, which takes about a second; on a Mac alone
};
// Does that to it. Returns 1 when the system was asked, 0 when there is no such window.
int32_t tilth_desk_set_own(int32_t how);

// Lets the program's panels, the widget and the overlay, take the keyboard once the user clicks them or goes to them with Alt+Tab. They are shown without it
// and stay off the taskbar. Called after they are shown; one that was let already is left as it is. Windows alone: on a Mac they never take the keyboard, and
// X11 gives none to a window that it does not manage.
void tilth_desk_open_panels(void);

// ---- screens ----

typedef struct TilthScreen {
    double x, y, w, h;                      // the whole screen
    double work_x, work_y, work_w, work_h;  // without the taskbar, the panels or the menu bar
    double scale;                           // units to a CSS pixel: 1 on a Mac
} TilthScreen;

// The screens, the primary one first. Returns how many there are and writes at most `room` of them.
// 0 when they cannot be read.
size_t tilth_desk_screens(TilthScreen *out, size_t room);

// Where the pointer is. Returns 1, or 0 when that is not known.
int32_t tilth_desk_pointer(double *x, double *y);

// ---- hotkeys ----

enum {
    TILTH_CTRL = 1,
    TILTH_ALT = 2,
    TILTH_SHIFT = 4,
    TILTH_CMD = 8,  // Cmd on a Mac, the Windows key, Super
};

// A key is an ASCII capital letter or digit, TILTH_KEY_F + n for F1 to F24, or TILTH_KEY_NAMED + i
// for the i-th of: Space, Tab, Enter, Backspace, Insert, Delete, Home, End, PageUp, PageDown, Up,
// Down, Left, Right.
enum {
    TILTH_KEY_F = 0x100,
    TILTH_KEY_NAMED = 0x200,
};

enum {
    TILTH_HELD = 0,      // pressing it now puts TILTH_EVENT_HOTKEY in the queue
    TILTH_TAKEN = 1,     // another app, or the system itself, has it
    TILTH_REFUSED = 2,   // the system does not allow it, or this keyboard has no such key
    TILTH_NO_KEYS = -1,  // no hotkeys here
};

// Takes the combination from every app. `id` comes back in the event. `place` is the Mac's virtual
// key code where Blood found the letter on the user's layout, or -1; only the Mac uses it.
// One press is one event, however long the keys are held down. Two ids may hold two combinations
// of one action while it changes, so letting go is by the keys.
// Linux: the key is grabbed with and without CapsLock and NumLock, and moves with the layout.
// Mac: also TAKEN when the combination is on under Keyboard in System Settings (CopySymbolicHotKeys).
int32_t tilth_desk_hotkey_hold(int32_t id, uint32_t mods, uint32_t key, int32_t place);
// Lets go of it. Nothing happens when it was not held.
void tilth_desk_hotkey_release(uint32_t mods, uint32_t key, int32_t place);

// What the combination types on this computer, for a letter or digit: on Windows what AltGr (which
// is Ctrl and Alt there) types on the first of the user's layouts that types anything, on a Mac what
// Option types at `place`. Trimmed of spaces and control characters. 0 when it types nothing, which
// is always so on Linux, where AltGr is a modifier of its own.
size_t tilth_desk_key_types(uint32_t mods, uint32_t key, int32_t place, uint8_t *out, size_t room);

// The character that the key at a Mac's virtual key code prints by itself on the user's layout (the
// last Latin one when that layout has no data). 0 when it is not one character, and everywhere else.
uint32_t tilth_desk_key_at(int32_t place);

// ---- what has happened ----

enum {
    TILTH_EVENT_HOTKEY = 1,       // value: the id given to tilth_desk_hotkey_hold
    TILTH_EVENT_MENU = 2,         // value: the id of the tray menu's line
    TILTH_EVENT_TRAY_CLICK = 3,   // the tray icon was clicked where a click does not open its menu
    TILTH_EVENT_NOTE_CLICK = 4,   // a notification was clicked
    TILTH_EVENT_SHOW = 5,         // another copy was started and asks this one to show its window, or Tilth was
                                  // picked in the Dock, Finder or Launchpad while it runs (Mac)
    TILTH_EVENT_TRAY = 6,         // value: 1 when the tray icon can be seen from now on, 0 when it cannot
    TILTH_EVENT_SETTINGS = 7,     // Settings was picked in the app's own menu (Mac)
    TILTH_EVENT_QUIT = 8,         // the user signs out or the computer shuts down: save and end now (Windows)
    TILTH_EVENT_ASKED = 9,        // value: 1 when the question of tilth_desk_ask_titles came up, 0 when nothing did (Mac)
    TILTH_EVENT_PICKED = 10,      // the file dialog is gone: tilth_desk_dialog_picked says with what (Windows, Mac)
};

typedef struct TilthEvent {
    int32_t kind;
    int32_t value;
} TilthEvent;

// Reads what the system sent and takes the oldest event from the queue. Returns 1 with one, 0 when
// there is none. Never waits. To be called until it says 0, several times a second.
int32_t tilth_desk_next(TilthEvent *out);

// A file descriptor that can be read while something waits for tilth_desk_next, or -1 where there
// is none, or nothing is listened for yet (a hotkey, the tray, another copy). It is a hint to wake up
// early: other calls here may also put events in the queue, and it may say so with nothing to tell.
int32_t tilth_desk_wait_fd(void);

// ---- the tray icon, or the menu bar's ----

enum {
    TILTH_TRAY_TEMPLATE = 1,  // the picture is a shape for the system to tint (Mac)
    TILTH_TRAY_CLICKS = 2,    // a left click is an event of its own and does not open the menu (Windows)
    TILTH_TRAY_MARKED = 4,    // the picture has the mark of a running session: notifications keep the last one without it (Linux)
};

enum {
    TILTH_LINE_ENABLED = 1,
    TILTH_LINE_CHECKABLE = 2,
    TILTH_LINE_CHECKED = 4,
    TILTH_LINE_SEPARATOR = 8,
};

// Shows the icon, or changes its picture: w * h pixels of straight RGBA, rows from the top. Returns
// 1 when there is an icon to be seen, 0 when there is no tray here. Where the tray may come later
// (a Linux desktop that starts it after Tilth) the icon is then shown by itself, with
// TILTH_EVENT_TRAY.
int32_t tilth_desk_tray_show(const uint8_t *rgba, size_t len, uint32_t w, uint32_t h, uint32_t flags);
// The text a pointer resting on the icon brings up. Linux shows it where the desktop does.
void tilth_desk_tray_tip(const uint8_t *text, size_t len);
// The menu, line by line: begin, each line, end. `end` puts the whole of it in place; a menu that is
// open stays open and changes its words. The text is ready for the system: a letter it would
// underline is already escaped. Ids are above 0 and each is used once; a separator's is 0.
void tilth_desk_tray_menu_begin(void);
void tilth_desk_tray_menu_line(int32_t id, uint32_t flags, const uint8_t *text, size_t len);
void tilth_desk_tray_menu_end(void);
// Takes the icon away.
void tilth_desk_tray_hide(void);

// ---- notifications ----

// Sends one. Returns 1 when the system took it, 0 when it cannot be sent here. A click on it is
// TILTH_EVENT_NOTE_CLICK. Names of apps, sites and windows are never in them.
int32_t tilth_desk_notify(const uint8_t *title, size_t title_len, const uint8_t *body, size_t body_len);

// ---- launch at login ----

enum {
    TILTH_LOGIN_OFF = 0,
    TILTH_LOGIN_ON = 1,
    TILTH_LOGIN_ASK = 2,   // it was added, and the user has turned it off in the system's settings (Mac)
    TILTH_LOGIN_FILE = -1, // it is a file that Blood reads and writes itself (Linux, Mac)
};

// Whether the system starts this program at login, for this user. `name` is what its entry is called.
// Windows: the Run key of the current user, and its switch in StartupApproved.
// Mac: Blood keeps the launch agent, ~/Library/LaunchAgents/<name>.plist. This says ASK when Login Items turned that file off (SMAppService's
// statusForLegacyURL asks for approval), else FILE.
int32_t tilth_desk_login(const uint8_t *name, size_t name_len);
// Turns it on for the program at `exe`, started with `--hidden`, or off. Returns 1 when that is done. Called on Windows only.
int32_t tilth_desk_set_login(int32_t on, const uint8_t *name, size_t name_len, const uint8_t *exe, size_t exe_len);

// ---- one copy ----

// Takes the lock on `dir`/tilth.lock for as long as this program runs, and listens there for
// another copy. Returns 1 when this is the only copy, 0 when another one has the lock, -1 when it
// could not be told; the garden opens then all the same. The folder must be there.
int32_t tilth_desk_first(const uint8_t *dir, size_t dir_len);
// Asks the copy that has the lock to show its window (TILTH_EVENT_SHOW there). Returns 1 when it was
// told.
int32_t tilth_desk_ask_first(const uint8_t *dir, size_t dir_len);

// ---- apps, folders and this program ----

// The apps with a window, Tilth left out. For each: its name, a 0 byte, the whole path of its
// program (or nothing), a 0 byte. An app may come more than once. Returns the length; 0 when there
// are none or they cannot be read. No titles.
size_t tilth_desk_running(uint8_t *out, size_t room);
// The installed apps in the same form, where the system keeps a list of them (Mac: the bundles in
// the Applications folders, read for 3 s at most). 0 elsewhere: there Blood reads the menus' files.
size_t tilth_desk_installed(uint8_t *out, size_t room);

enum {
    TILTH_FOLDER_HOME = 0,
    TILTH_FOLDER_DATA = 1,       // where apps keep their data, without Tilth's own folder
    TILTH_FOLDER_DOWNLOADS = 2,
    TILTH_FOLDER_APPS = 3,       // Windows: the user's Start menu programs
    TILTH_FOLDER_ALL_APPS = 4,   // Windows: everyone's
};
// A folder's path, or 0 when the system does not say. Linux says only the home folder; the others
// follow from the environment and a file, which Blood reads.
size_t tilth_desk_folder(int32_t which, uint8_t *out, size_t room);
// The path of this program's own file.
size_t tilth_desk_exe(uint8_t *out, size_t room);
// This process's id.
int64_t tilth_desk_pid(void);

// 1 when the user's system asks programs to move as little as they can, 0 when it does not or does not say. Cheap enough for
// every turn of the loop. Windows: "Animation effects" in Settings. Mac: "Reduce motion". Linux: the desktop portal's
// "Enable animations", else the X settings manager's. The first call may wait for the portal.
int32_t tilth_desk_reduced_motion(void);

// How often, since the last call, a key was pressed that the window package does not tell of: a modifier alone, and the menu key and
// others that have neither a character nor a name there. `on` says whether to listen from here on; the first call with it says 0. It is
// for the turns in which any key at all counts, with Tilth's main window in front. On X11 tilth_desk_next is what hears them. Always 0
// on Wayland, which lets no program hear a key twice. A Mac tells of the modifiers alone.
int32_t tilth_desk_spare_keys(int32_t on);

// ---- the file dialog ----

// Opens the system's own dialog for one .json file and returns at once: 1 when it opens, or is open already, 0 when it does not, -1 where the system has none
// of its own. TILTH_EVENT_PICKED comes when it is gone.
int32_t tilth_desk_dialog_open(const uint8_t *title, size_t len);
// Brings the one that is open to the front.
void tilth_desk_dialog_raise(void);
// The path that was picked in the last one, 0 when it was closed with nothing picked, or -1 when it failed.
int64_t tilth_desk_dialog_picked(uint8_t *out, size_t room);
// Puts away the one that is open, as Cancel does.
void tilth_desk_dialog_drop(void);

// ---- words in letters that the app's own typefaces lack ----

// The installed family to draw these letters in, as the system would pick it for the user. 0 where no one
// font holds them all, and on Windows and a Mac, whose own text finds such letters by itself.
uint64_t tilth_desk_family(const uint8_t *letters, size_t letters_len, uint8_t *out, size_t out_cap);
// Whether that family's semibold holds these letters as well: 1, or 0 where it does not (a family may have bold letters for some of its scripts only).
int32_t tilth_desk_heavy(const uint8_t *family, size_t family_len, const uint8_t *letters, size_t letters_len);
// Draws a run as the system would in a plain sans, `em` pixels to the em, its first letter's origin at
// (x, base) of a mask of w * h bytes (at most `cap`) that comes cleared. A byte is how much of its pixel
// is covered. What falls outside is cut, so a mask of no size only measures. `width` is the run's advance
// in pixels, from its left end whichever way it reads. 1, or 0 where no installed font holds it.
int32_t tilth_desk_words(const uint8_t *text, size_t len, uint32_t em, uint32_t x, uint32_t base, uint8_t *mask, size_t cap,
                         uint32_t w, uint32_t h, double *width);

// ---- what only a Mac asks for ----

enum {
    TILTH_TITLES_OFF = 0,
    TILTH_TITLES_ON = 1,
    TILTH_TITLES_ALWAYS = -1,  // no permission is needed here
};
// Whether window titles may be read: the Accessibility permission, or Screen Recording.
int32_t tilth_desk_titles(void);
enum {
    TILTH_ASK_NO = 0,     // it cannot be asked here
    TILTH_ASK_UP = 1,     // there is nothing to ask, or it is being asked already
    TILTH_ASK_LATER = 2,  // it is under way, and TILTH_EVENT_ASKED says how it went
};
// The system's own question, else the pane where it is given. Which of them comes up takes a second or two to tell.
int32_t tilth_desk_ask_titles(void);
// The system's version as major * 1000 + minor. 0 where nobody needs it.
int32_t tilth_desk_os_version(void);
// Asks the system not to slow this program down while it cannot be seen.
void tilth_desk_stay_awake(int32_t on);
// Whether Tilth stands in the Dock. Shown, it also undoes the user's Hide, so it is called each time
// the garden is opened. Nothing elsewhere.
void tilth_desk_dock(int32_t shown);

#if defined(__cplusplus)
}
#endif

#endif
