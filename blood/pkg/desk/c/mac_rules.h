// What desk_mac.m decides from what a Mac told it, without asking the Mac anything. Plain C, so
// that mac_rules_test.c runs on any computer.
#ifndef TILTH_MAC_RULES_H
#define TILTH_MAC_RULES_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

// A window's shorter side under which it is not one the user works in.
#define MAC_SMALL 50.0
// The height under which a browser's front window can be its toolbar in full screen, not a page.
#define MAC_TOOLBAR 200.0
// The level macOS draws screen savers at (kCGScreenSaverWindowLevel).
#define MAC_SAVER_LEVEL 1000

typedef struct MacRect {
    double x, y, w, h;
} MacRect;

// A window on screen, front to back in a list of them. It says only whether it has a title, which
// stays in the system's own list.
typedef struct MacSeen {
    int64_t id, pid, level;
    size_t from;     // its place in the system's list
    bool titled;     // never so without Screen Recording
    char owner[48];  // the name of the program it belongs to, cut when longer
    MacRect at;
} MacSeen;

// What a yes or no says when it may not be said at all.
typedef enum MacSays { MAC_UNSAID = -1, MAC_NO = 0, MAC_YES = 1 } MacSays;

static inline bool mac_small(const MacSeen *w) { return w->at.w < MAC_SMALL || w->at.h < MAC_SMALL; }

static inline bool mac_holds(const MacSeen *w, double x, double y) {
    return x >= w->at.x && x <= w->at.x + w->at.w && y >= w->at.y && y <= w->at.y + w->at.h;
}

// Whether this login session is out of the user's sight, by what the session says of itself:
// locked, or behind another user's (fast user switching). A session that says neither is in sight.
static inline bool mac_session_away(MacSays locked, MacSays on_console) {
    return locked == MAC_YES || on_console == MAC_NO;
}

// Whether a screen saver covers the screen. The app that was in front can stay the front one then.
static inline bool mac_saver_up(const MacSeen *w, size_t n) {
    static const char OLD[] = "legacyScreenSaver";
    for (size_t i = 0u; i < n; i++)
        if (w[i].level >= MAC_SAVER_LEVEL && !mac_small(&w[i]) &&
            (!strcmp(w[i].owner, "ScreenSaverEngine") || !strncmp(w[i].owner, OLD, sizeof OLD - 1u)))
            return true;
    return false;
}

// The window the user is in, of the app in front: where it is, and which window has its title. It
// is the app's first ordinary window. What floats above those (Picture in Picture, menus, tips) has
// a title of its own, or none, and is not what the user works in. In full screen a browser's
// toolbar is a window of its own in front of the page's, without a title, and Chrome keeps it above
// the top of the screen while a video fills that (as far up again as the notch is high, where there
// is one). So the window meant is the page's then. The title is that of the first titled window
// under its middle. False when the app has no ordinary window; `title` is -1 when none has one.
static inline bool mac_working_window(const MacSeen *w, size_t n, int64_t pid, MacRect *place, ptrdiff_t *title) {
    *title = -1;
    const MacRect *first = NULL, *front = NULL;
    for (size_t i = 0u; i < n && !front; i++) {
        if (w[i].pid != pid || w[i].level != 0 || mac_small(&w[i])) continue;
        const MacRect *r = &w[i].at;
        if (!first) first = r;
        double foot = first->y + first->h;
        if (first->h >= MAC_TOOLBAR) front = first;
        else if (r->h >= MAC_TOOLBAR && r->x <= first->x + 1.0 && r->x + r->w >= first->x + first->w - 1.0 &&
                 r->y <= foot + 2.0 * MAC_SMALL && r->y + r->h > foot)
            front = r;
    }
    if (!first) return false;
    if (!front) front = first;
    *place = *front;
    double x = front->x + front->w / 2.0, y = front->y + front->h / 2.0;
    for (size_t i = 0u; i < n && *title < 0; i++)
        if (w[i].pid == pid && w[i].level == 0 && !mac_small(&w[i]) && w[i].titled && mac_holds(&w[i], x, y))
            *title = (ptrdiff_t)i;
    return true;
}

// The windows of an app that can be the one the user is in, in the order their titles are asked
// for. The main one is the document or the page. The one with the keyboard can be a panel or a
// video floating over it, and is asked when the main one has no title.
typedef enum MacWindow { MAC_MAIN_WINDOW, MAC_FOCUSED_WINDOW } MacWindow;

enum {
    MAC_API_DISABLED = -25211,     // macOS does not let Tilth ask this app (kAXErrorAPIDisabled)
    MAC_CANNOT_COMPLETE = -25204,  // the app did not answer in time (kAXErrorCannotComplete)
    MAC_NO_VALUE = -25212,         // it has nothing to say (kAXErrorNoValue)
};

typedef enum MacTitle {
    MAC_UNTITLED,
    MAC_TITLED,
    MAC_REFUSED,  // macOS does not let Tilth ask the app
    MAC_STUCK,    // the app did not answer in time: it is busy, or it never answers anyone
} MacTitle;

// Asks for one window's title. 0 or macOS's error; `some` says whether the title has any words.
typedef int32_t (*MacAsk)(void *to, MacWindow window, bool *some);

// The title of the window the user is in. An app that is stuck is asked once a look, so that a
// look stays short.
static inline MacTitle mac_title_among(MacAsk ask, void *to) {
    for (int window = MAC_MAIN_WINDOW; window <= MAC_FOCUSED_WINDOW; window++) {
        bool some = false;
        int32_t error = ask(to, (MacWindow)window, &some);
        if (error == 0 && some) return MAC_TITLED;
        if (error == MAC_API_DISABLED) return MAC_REFUSED;
        if (error == MAC_CANNOT_COMPLETE) return MAC_STUCK;
    }
    return MAC_UNTITLED;
}

// Whether Tilth may ask apps for their titles: macOS says so (`trusted`), and does not refuse look
// after look all the same (`refused`, in a row), as it does once Tilth was taken off the list. Where
// the user picks the apps (`by_app`, macOS 27.3) a refusal is about that app alone.
static inline bool mac_allowed(bool trusted, uint8_t refused, bool by_app) {
    return trusted && (by_app || refused < 2u);
}

// Whether this macOS (major * 1000 + minor) lets the user give the permission for some apps alone.
static inline bool mac_by_app(int32_t version) { return version >= 27003; }

// Whether macOS's permission prompt came up: a window of prompt size that was not there before,
// from a program that is not this one. The pointer and the menu bar belong to the window server.
static inline bool mac_prompt_showed(const int64_t *before, size_t before_n, const MacSeen *now, size_t n, int64_t own) {
    for (size_t i = 0u; i < n; i++) {
        if (now[i].pid == own || !strcmp(now[i].owner, "Window Server")) continue;
        if (now[i].at.w < 200.0 || now[i].at.h < 100.0) continue;
        bool old = false;
        for (size_t j = 0u; j < before_n && !old; j++) old = before[j] == now[i].id;
        if (!old) return true;
    }
    return false;
}

// Whether a look asks the app in front for its window's title: never Tilth itself, whose main
// thread is the one that asks, and not a look that gives no room for one.
static inline bool mac_asks_title(bool own, size_t title_room) {
    return !own && title_room > 0u;
}

// The system's idle seconds as whole milliseconds; -1 when they are not a time.
static inline int64_t mac_idle_ms(double seconds) {
    return seconds >= 0.0 && seconds < 9.0e15 ? (int64_t)(seconds * 1000.0) : -1;
}

// Whether a UTF-16 unit is a control character or a space.
static inline bool mac_blank(uint16_t c) {
    return c <= 0x20u || (c >= 0x7fu && c <= 0xa0u) || c == 0x1680u || (c >= 0x2000u && c <= 0x200au) ||
           c == 0x2028u || c == 0x2029u || c == 0x202fu || c == 0x205fu || c == 0x3000u;
}

// Takes those off both ends. Returns where the rest begins and sets its length.
static inline const uint16_t *mac_trim(const uint16_t *text, size_t *n) {
    while (*n && mac_blank(text[0])) text++, (*n)--;
    while (*n && mac_blank(text[*n - 1u])) (*n)--;
    return text;
}

// The one character that the text is, or 0.
static inline uint32_t mac_only(const uint16_t *text, size_t n) {
    if (n == 1u) return text[0] >= 0xd800u && text[0] <= 0xdfffu ? 0u : text[0];
    if (n == 2u && text[0] >= 0xd800u && text[0] <= 0xdbffu && text[1] >= 0xdc00u && text[1] <= 0xdfffu)
        return 0x10000u + ((uint32_t)(text[0] - 0xd800u) << 10u) + (uint32_t)(text[1] - 0xdc00u);
    return 0u;
}

#endif
