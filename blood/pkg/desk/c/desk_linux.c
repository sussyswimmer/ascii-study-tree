// Linux's side of desk.h: the X server for the window in front, idle time, screens and hotkeys, and
// plain files and sockets for the rest. The tray and notifications are in tray_linux.c.
//
// Tilth keeps one connection of its own to the X server, apart from the window package's. Without a
// server every question about windows answers "not available". A server that goes away is asked for
// again the next time.
#define _GNU_SOURCE
#include "desk_linux.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pwd.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
#include <xcb/randr.h>
#include <xcb/screensaver.h>
#include <xcb/xcb.h>

// ---- the queue ----

#define QUEUE 64
static TilthEvent queue[QUEUE];
static size_t queue_from, queue_n;
static int wait_fd = -1;

void desk_push(int32_t kind, int32_t value) {
    // A full queue means that nobody reads it: the oldest go.
    if (queue_n == QUEUE) {
        queue_from = (queue_from + 1u) % QUEUE;
        queue_n--;
    }
    queue[(queue_from + queue_n++) % QUEUE] = (TilthEvent){ .kind = kind, .value = value };
}

void desk_watch(int fd) {
    if (wait_fd < 0) wait_fd = epoll_create1(EPOLL_CLOEXEC);
    struct epoll_event e = { .events = EPOLLIN, .data.fd = fd };
    // A closed descriptor leaves the set by itself.
    if (wait_fd >= 0 && fd >= 0) (void)epoll_ctl(wait_fd, EPOLL_CTL_ADD, fd, &e);
}

int32_t tilth_desk_wait_fd(void) { return wait_fd; }

static size_t give(uint8_t *out, size_t room, const void *text, size_t len) {
    if (out && len) memcpy(out, text, len < room ? len : room);
    return len;
}

// ---- the X server ----

enum {
    A_ACTIVE, A_NAME, A_PID, A_CLIENTS, A_WORKAREA, A_DESKTOP, A_UTF8,
    A_STATE, A_MAX_H, A_MAX_V, A_HIDDEN, ATOMS
};
static const char *const ATOM_NAMES[ATOMS] = {
    "_NET_ACTIVE_WINDOW", "_NET_WM_NAME", "_NET_WM_PID", "_NET_CLIENT_LIST", "_NET_WORKAREA", "_NET_CURRENT_DESKTOP",
    "UTF8_STRING", "_NET_WM_STATE", "_NET_WM_STATE_MAXIMIZED_HORZ", "_NET_WM_STATE_MAXIMIZED_VERT", "_NET_WM_STATE_HIDDEN",
};

typedef struct Hold {
    int32_t id;
    uint32_t mods, key;
    xcb_keycode_t code;
    bool down, grabbed;
    xcb_timestamp_t up_at;
} Hold;

#define HOLDS 16
static struct {
    xcb_connection_t *c;
    xcb_screen_t *s;
    xcb_atom_t atom[ATOMS];
    bool has_saver, has_monitors;
    Hold hold[HOLDS];
    size_t holds;
    uint16_t num_lock;
    // Tilth's window while spare keys are listened for, which keys those are, and how many presses were heard.
    xcb_window_t spare_at;
    uint8_t spare[32];
    int32_t spares;
} x;

static void x_lose(void) {
    if (x.c) xcb_disconnect(x.c);
    x.c = NULL;
    x.spare_at = XCB_WINDOW_NONE;
    for (size_t i = 0u; i < x.holds; i++) x.hold[i].grabbed = false;
}

static void grab_all(void);

static bool x_up(void) {
    if (x.c && xcb_connection_has_error(x.c)) x_lose();
    if (x.c) return true;
    const char *display = getenv("DISPLAY");
    if (!display || !*display) return false;
    int at = 0;
    xcb_connection_t *c = xcb_connect(NULL, &at);
    if (!c || xcb_connection_has_error(c)) {
        if (c) xcb_disconnect(c);
        return false;
    }
    xcb_screen_iterator_t it = xcb_setup_roots_iterator(xcb_get_setup(c));
    while (at-- > 0 && it.rem > 1) xcb_screen_next(&it);
    x.c = c;
    x.s = it.data;
    (void)fcntl(xcb_get_file_descriptor(c), F_SETFD, FD_CLOEXEC);
    xcb_intern_atom_cookie_t asked[ATOMS];
    for (size_t i = 0u; i < ATOMS; i++)
        asked[i] = xcb_intern_atom(c, 0, (uint16_t)strlen(ATOM_NAMES[i]), ATOM_NAMES[i]);
    for (size_t i = 0u; i < ATOMS; i++) {
        xcb_intern_atom_reply_t *r = xcb_intern_atom_reply(c, asked[i], NULL);
        x.atom[i] = r ? r->atom : XCB_ATOM_NONE;
        free(r);
    }
    const xcb_query_extension_reply_t *saver = xcb_get_extension_data(c, &xcb_screensaver_id);
    x.has_saver = saver && saver->present;
    const xcb_query_extension_reply_t *randr = xcb_get_extension_data(c, &xcb_randr_id);
    if (randr && randr->present) {
        xcb_randr_query_version_reply_t *v = xcb_randr_query_version_reply(c, xcb_randr_query_version(c, 1, 5), NULL);
        x.has_monitors = v && (v->major_version > 1u || v->minor_version >= 5u);
        free(v);
    }
    desk_watch(xcb_get_file_descriptor(c));
    grab_all();
    return true;
}

xcb_connection_t *desk_x(void) { return x_up() ? x.c : NULL; }

xcb_atom_t desk_atom(const char *name) {
    xcb_intern_atom_reply_t *r = xcb_intern_atom_reply(x.c, xcb_intern_atom(x.c, 0, (uint16_t)strlen(name), name), NULL);
    xcb_atom_t atom = r ? r->atom : XCB_ATOM_NONE;
    free(r);
    return atom;
}

// A window's property, up to 4096 bytes and more when `longs` says so. Free it after use.
static xcb_get_property_reply_t *property(xcb_window_t w, xcb_atom_t name, xcb_atom_t type, uint32_t longs) {
    if (name == XCB_ATOM_NONE) return NULL;
    xcb_get_property_reply_t *r = xcb_get_property_reply(x.c, xcb_get_property(x.c, 0, w, name, type, 0u, longs), NULL);
    if (r && (r->format == 0u || xcb_get_property_value_length(r) == 0)) {
        free(r);
        return NULL;
    }
    return r;
}

static bool number(xcb_window_t w, xcb_atom_t name, uint32_t *v) {
    xcb_get_property_reply_t *r = property(w, name, XCB_GET_PROPERTY_TYPE_ANY, 1u);
    bool ok = r && r->format == 32u;
    if (ok) *v = *(const uint32_t *)xcb_get_property_value(r);
    free(r);
    return ok;
}

// Latin-1 as UTF-8.
static size_t give_latin(uint8_t *out, size_t room, const uint8_t *p, size_t n) {
    size_t len = 0u;
    for (size_t i = 0u; i < n; i++) {
        uint8_t two[2] = { p[i], 0u };
        size_t w = 1u;
        if (p[i] >= 0x80u) {
            two[0] = (uint8_t)(0xc0u | p[i] >> 6);
            two[1] = (uint8_t)(0x80u | (p[i] & 0x3fu));
            w = 2u;
        }
        if (out && len + w <= room) memcpy(out + len, two, w);
        len += w;
    }
    return len;
}

// _NET_WM_NAME, and WM_NAME when that is empty: xterm and plain X programs set only the old one.
static size_t title_of(xcb_window_t w, uint8_t *out, size_t room) {
    for (int old = 0; old < 2; old++) {
        xcb_get_property_reply_t *r = property(w, old ? XCB_ATOM_WM_NAME : x.atom[A_NAME], XCB_GET_PROPERTY_TYPE_ANY, 1024u);
        if (!r) continue;
        const uint8_t *p = xcb_get_property_value(r);
        size_t n = r->format == 8u ? (size_t)xcb_get_property_value_length(r) : 0u;
        while (n && p[n - 1u] == 0u) n--;
        size_t len = old && r->type == XCB_ATOM_STRING ? give_latin(out, room, p, n) : give(out, room, p, n);
        free(r);
        if (len) return len;
    }
    return 0u;
}

// The last part of WM_CLASS: the app's own name.
static size_t class_of(xcb_window_t w, char *out, size_t room) {
    xcb_get_property_reply_t *r = property(w, XCB_ATOM_WM_CLASS, XCB_GET_PROPERTY_TYPE_ANY, 256u);
    if (!r) return 0u;
    const char *p = xcb_get_property_value(r);
    size_t n = r->format == 8u ? (size_t)xcb_get_property_value_length(r) : 0u;
    while (n && p[n - 1u] == 0) n--;
    size_t from = n;
    while (from && p[from - 1u] != 0) from--;
    n -= from;
    if (n > room) n = 0u;
    memcpy(out, p + from, n);
    free(r);
    return n;
}

static int64_t pid_of(xcb_window_t w) {
    uint32_t pid = 0u;
    return number(w, x.atom[A_PID], &pid) && pid ? (int64_t)pid : -1;
}

// The path of a program's file. An app that was updated while it runs still has its old name.
static size_t program_of(int64_t pid, char *out, size_t room) {
    if (pid <= 0) return 0u;
    char link[64];
    snprintf(link, sizeof link, "/proc/%lld/exe", (long long)pid);
    ssize_t n = readlink(link, out, room);
    if (n <= 0 || (size_t)n >= room) return 0u;
    static const char gone[] = " (deleted)";
    const size_t tail = sizeof gone - 1u;
    if ((size_t)n > tail && !memcmp(out + n - tail, gone, tail)) n -= (ssize_t)tail;
    return (size_t)n;
}

int32_t tilth_desk_front(TilthFront *out, uint8_t *app, size_t app_room, uint8_t *title, size_t title_room) {
    *out = (TilthFront){ .pid = -1 };
    if (!x_up()) return -1;
    xcb_get_property_reply_t *r = property(x.s->root, x.atom[A_ACTIVE], XCB_GET_PROPERTY_TYPE_ANY, 1u);
    // A window manager that has no such property cannot say which window is in front.
    if (!r) return -1;
    xcb_window_t w = r->format == 32u ? *(const xcb_window_t *)xcb_get_property_value(r) : XCB_WINDOW_NONE;
    free(r);
    if (w == XCB_WINDOW_NONE) return 0;
    xcb_get_geometry_cookie_t size = xcb_get_geometry(x.c, w);
    xcb_translate_coordinates_cookie_t place = xcb_translate_coordinates(x.c, w, x.s->root, 0, 0);
    xcb_get_geometry_reply_t *g = xcb_get_geometry_reply(x.c, size, NULL);
    xcb_translate_coordinates_reply_t *t = xcb_translate_coordinates_reply(x.c, place, NULL);
    if (!g) {
        // It closed this moment.
        free(t);
        return 0;
    }
    out->pid = pid_of(w);
    if (out->pid == (int64_t)getpid()) out->flags |= TILTH_FRONT_OWN;
    if (t && g->width > 0u && g->height > 0u) {
        out->x = t->dst_x;
        out->y = t->dst_y;
        out->w = g->width;
        out->h = g->height;
        out->flags |= TILTH_FRONT_PLACE;
    }
    free(g);
    free(t);
    char path[PATH_MAX];
    size_t n = program_of(out->pid, path, sizeof path);
    if (!n) n = class_of(w, path, sizeof path);
    out->app_len = give(app, app_room, path, n);
    out->title_len = title_of(w, title, title_room);
    return 1;
}

int64_t tilth_desk_idle_ms(void) {
    if (!x_up() || !x.has_saver) return -1;
    xcb_screensaver_query_info_reply_t *r =
        xcb_screensaver_query_info_reply(x.c, xcb_screensaver_query_info(x.c, x.s->root), NULL);
    if (!r) return -1;
    int64_t ms = r->ms_since_user_input;
    free(r);
    return ms;
}

// The windows that the window manager keeps, oldest first. Free it after use.
static xcb_get_property_reply_t *clients(const xcb_window_t **w, size_t *n) {
    xcb_get_property_reply_t *r = property(x.s->root, x.atom[A_CLIENTS], XCB_ATOM_WINDOW, 4096u);
    *n = 0u;
    if (!r || r->format != 32u) {
        free(r);
        return NULL;
    }
    *w = xcb_get_property_value(r);
    *n = (size_t)xcb_get_property_value_length(r) / 4u;
    return r;
}

static xcb_window_t window_of(int64_t pid) {
    const xcb_window_t *w = NULL;
    size_t n = 0u;
    xcb_get_property_reply_t *r = clients(&w, &n);
    xcb_window_t found = XCB_WINDOW_NONE;
    while (n-- > 0u && found == XCB_WINDOW_NONE)
        if (pid_of(w[n]) == pid) found = w[n];
    free(r);
    return found;
}

// Asks the window manager to do something to a window.
static void tell_manager(xcb_window_t w, xcb_atom_t what, uint32_t a, uint32_t b, uint32_t c, uint32_t d) {
    xcb_client_message_event_t e = { .response_type = XCB_CLIENT_MESSAGE, .format = 32, .window = w,
                                     .type = what, .data.data32 = { a, b, c, d } };
    xcb_send_event(x.c, 0, x.s->root, XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY | XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT,
                   (const char *)&e);
}

// 2: asked for by the user's own tool, not by an app that wants to push itself forward.
static void bring_forward(xcb_window_t w) { tell_manager(w, x.atom[A_ACTIVE], 2u, XCB_CURRENT_TIME, 0u, 0u); }

int32_t tilth_desk_forward(int64_t pid) {
    if (pid <= 0 || !x_up()) return 0;
    xcb_window_t found = window_of(pid);
    if (found == XCB_WINDOW_NONE) return 0;
    bring_forward(found);
    xcb_flush(x.c);
    return 1;
}

// ---- Tilth's own main window ----

// The panels are not the window manager's, so the one window it lists of this process is the main one.
int32_t tilth_desk_own(void) {
    xcb_window_t w = x_up() ? window_of((int64_t)getpid()) : XCB_WINDOW_NONE;
    if (w == XCB_WINDOW_NONE) return 0;
    int32_t how = TILTH_OWN_THERE;
    bool wide = false, tall = false;
    xcb_get_property_reply_t *r = property(w, x.atom[A_STATE], XCB_ATOM_ATOM, 32u);
    if (r && r->format == 32u) {
        const xcb_atom_t *is = xcb_get_property_value(r);
        for (size_t n = (size_t)xcb_get_property_value_length(r) / 4u; n-- > 0u;) {
            wide = wide || is[n] == x.atom[A_MAX_H];
            tall = tall || is[n] == x.atom[A_MAX_V];
            if (is[n] == x.atom[A_HIDDEN]) how |= TILTH_OWN_MINIMIZED;
        }
    }
    free(r);
    return wide && tall ? how | TILTH_OWN_MAXIMIZED : how;
}

int32_t tilth_desk_set_own(int32_t how) {
    xcb_window_t w = x_up() ? window_of((int64_t)getpid()) : XCB_WINDOW_NONE;
    if (w == XCB_WINDOW_NONE) return 0;
    // 1: add these. The last 1: an app asks, not a pager.
    if (how & TILTH_OWN_MAXIMIZE) tell_manager(w, x.atom[A_STATE], 1u, x.atom[A_MAX_H], x.atom[A_MAX_V], 1u);
    if (how & TILTH_OWN_RAISE) bring_forward(w);
    xcb_flush(x.c);
    return 1;
}

void tilth_desk_open_panels(void) {}

// ---- screens ----

// The desktop's scale, as the window package reads it: Xft.dpi, else the toolkits' own variables.
static double scale_of(const char *text, double whole) {
    char *end = NULL;
    double v = strtod(text, &end);
    if (end == text || !(v > 0.0)) return 0.0;
    v /= whole;
    return v < 1.0 ? 1.0 : v > 4.0 ? 4.0 : v;
}

static double screen_scale(void) {
    double scale = 0.0;
    xcb_get_property_reply_t *r = property(x.s->root, XCB_ATOM_RESOURCE_MANAGER, XCB_ATOM_STRING, 65536u);
    if (r && r->format == 8u) {
        size_t n = (size_t)xcb_get_property_value_length(r);
        char *text = malloc(n + 1u);
        if (text) {
            memcpy(text, xcb_get_property_value(r), n);
            text[n] = 0;
            for (char *line = strtok(text, "\n"); line; line = strtok(NULL, "\n")) {
                line += strspn(line, " \t");
                if (strncmp(line, "Xft.dpi", 7u)) continue;
                line += 7u;
                line += strspn(line, " \t");
                if (*line == ':') scale = scale_of(line + 1, 96.0);
            }
            free(text);
        }
    }
    free(r);
    const char *const names[] = { "GDK_SCALE", "QT_SCALE_FACTOR" };
    for (size_t i = 0u; i < 2u && scale == 0.0; i++) {
        const char *v = getenv(names[i]);
        if (v) scale = scale_of(v, 1.0);
    }
    return scale == 0.0 ? 1.0 : scale;
}

// The part of `screen` that `area` leaves, or the whole of it when they do not meet.
static void cut_work(TilthScreen *s, const int32_t *area) {
    double left = s->x > area[0] ? s->x : area[0], top = s->y > area[1] ? s->y : area[1];
    double right = s->x + s->w, foot = s->y + s->h;
    if (right > (double)area[0] + area[2]) right = (double)area[0] + area[2];
    if (foot > (double)area[1] + area[3]) foot = (double)area[1] + area[3];
    if (right <= left || foot <= top) return;
    s->work_x = left;
    s->work_y = top;
    s->work_w = right - left;
    s->work_h = foot - top;
}

static void set_work(TilthScreen *s) {
    s->work_x = s->x;
    s->work_y = s->y;
    s->work_w = s->w;
    s->work_h = s->h;
    uint32_t desktop = 0u;
    (void)number(x.s->root, x.atom[A_DESKTOP], &desktop);
    // GNOME says the free part of each screen; the older property has one rectangle for all of them.
    char name[40];
    snprintf(name, sizeof name, "_GTK_WORKAREAS_D%u", desktop);
    xcb_intern_atom_reply_t *a = xcb_intern_atom_reply(x.c, xcb_intern_atom(x.c, 1, (uint16_t)strlen(name), name), NULL);
    xcb_get_property_reply_t *r = a ? property(x.s->root, a->atom, XCB_ATOM_CARDINAL, 256u) : NULL;
    free(a);
    if (r && r->format == 32u) {
        const int32_t *v = xcb_get_property_value(r);
        size_t n = (size_t)xcb_get_property_value_length(r) / 16u;
        for (size_t i = 0u; i < n; i++, v += 4) {
            double mid_x = v[0] + v[2] / 2.0, mid_y = v[1] + v[3] / 2.0;
            if (mid_x >= s->x && mid_x < s->x + s->w && mid_y >= s->y && mid_y < s->y + s->h) cut_work(s, v);
        }
        free(r);
        return;
    }
    free(r);
    r = property(x.s->root, x.atom[A_WORKAREA], XCB_ATOM_CARDINAL, 1024u);
    if (r && r->format == 32u) {
        size_t n = (size_t)xcb_get_property_value_length(r) / 16u;
        if (desktop >= n) desktop = 0u;
        if (n) cut_work(s, (const int32_t *)xcb_get_property_value(r) + 4u * desktop);
    }
    free(r);
}

size_t tilth_desk_screens(TilthScreen *out, size_t room) {
    if (!x_up()) return 0u;
    double scale = screen_scale();
    size_t n = 0u;
    xcb_randr_get_monitors_reply_t *r =
        x.has_monitors ? xcb_randr_get_monitors_reply(x.c, xcb_randr_get_monitors(x.c, x.s->root, 1), NULL) : NULL;
    // The primary one first, then the others in their own order.
    for (int pass = 0; r && pass < 2; pass++) {
        for (xcb_randr_monitor_info_iterator_t it = xcb_randr_get_monitors_monitors_iterator(r); it.rem;
             xcb_randr_monitor_info_next(&it)) {
            const xcb_randr_monitor_info_t *m = it.data;
            if ((m->primary != 0u) != (pass == 0) || m->width == 0u || m->height == 0u) continue;
            if (n < room) {
                out[n] = (TilthScreen){ .x = m->x, .y = m->y, .w = m->width, .h = m->height, .scale = scale };
                set_work(&out[n]);
            }
            n++;
        }
    }
    free(r);
    if (n == 0u) {
        // The root's size now: the setup's is the one at connecting.
        xcb_get_geometry_reply_t *g = xcb_get_geometry_reply(x.c, xcb_get_geometry(x.c, x.s->root), NULL);
        if (g && room) {
            out[0] = (TilthScreen){ .w = g->width, .h = g->height, .scale = scale };
            set_work(&out[0]);
        }
        n = g ? 1u : 0u;
        free(g);
    }
    return n;
}

int32_t tilth_desk_pointer(double *px, double *py) {
    *px = *py = 0.0;
    if (!x_up()) return 0;
    xcb_query_pointer_reply_t *r = xcb_query_pointer_reply(x.c, xcb_query_pointer(x.c, x.s->root), NULL);
    if (!r) return 0;
    *px = r->root_x;
    *py = r->root_y;
    int32_t here = r->same_screen ? 1 : 0;
    free(r);
    return here;
}

// ---- hotkeys ----

#define KEY_NUM_LOCK 0xff7fu

// The keysym of a key as desk.h numbers it, 0 for none.
static xcb_keysym_t sym_of(uint32_t key) {
    static const xcb_keysym_t NAMED[] = { 0x0020, 0xff09, 0xff0d, 0xff08, 0xff63, 0xffff, 0xff50,
                                          0xff57, 0xff55, 0xff56, 0xff52, 0xff54, 0xff51, 0xff53 };
    if (key >= 'A' && key <= 'Z') return key + 32u;
    if (key >= '0' && key <= '9') return key;
    if (key > TILTH_KEY_F && key <= TILTH_KEY_F + 24u) return 0xffbdu + (key - TILTH_KEY_F);
    if (key >= TILTH_KEY_NAMED && key < TILTH_KEY_NAMED + sizeof NAMED / sizeof *NAMED) return NAMED[key - TILTH_KEY_NAMED];
    return 0u;
}

static xcb_get_keyboard_mapping_reply_t *mapping(void) {
    const xcb_setup_t *s = xcb_get_setup(x.c);
    return xcb_get_keyboard_mapping_reply(
        x.c, xcb_get_keyboard_mapping(x.c, s->min_keycode, (uint8_t)(s->max_keycode - s->min_keycode + 1)), NULL);
}

// The key that gives the symbol: by itself on the first layout, else with Shift, else on the next.
static xcb_keycode_t code_of(const xcb_get_keyboard_mapping_reply_t *m, xcb_keysym_t sym) {
    if (!m || !sym || !m->keysyms_per_keycode) return 0u;
    const xcb_keysym_t *syms = xcb_get_keyboard_mapping_keysyms(m);
    size_t wide = m->keysyms_per_keycode, keys = (size_t)xcb_get_keyboard_mapping_keysyms_length(m) / wide;
    for (size_t col = 0u; col < wide; col++)
        for (size_t k = 0u; k < keys; k++)
            if (syms[k * wide + col] == sym) return (xcb_keycode_t)(xcb_get_setup(x.c)->min_keycode + k);
    return 0u;
}

// Which modifier NumLock is, 0 when none is.
static uint16_t num_lock_of(const xcb_get_keyboard_mapping_reply_t *m) {
    xcb_keycode_t num = code_of(m, KEY_NUM_LOCK);
    uint16_t found = 0u;
    xcb_get_modifier_mapping_reply_t *r = xcb_get_modifier_mapping_reply(x.c, xcb_get_modifier_mapping(x.c), NULL);
    if (r && num) {
        const xcb_keycode_t *codes = xcb_get_modifier_mapping_keycodes(r);
        for (size_t mod = 0u; mod < 8u; mod++)
            for (size_t i = 0u; i < r->keycodes_per_modifier; i++)
                if (codes[mod * r->keycodes_per_modifier + i] == num) found = (uint16_t)(1u << mod);
    }
    free(r);
    return found;
}

static uint16_t mods_of(uint32_t mods) {
    uint16_t m = 0u;
    if (mods & TILTH_CTRL) m |= XCB_MOD_MASK_CONTROL;
    if (mods & TILTH_ALT) m |= XCB_MOD_MASK_1;
    if (mods & TILTH_SHIFT) m |= XCB_MOD_MASK_SHIFT;
    if (mods & TILTH_CMD) m |= XCB_MOD_MASK_4;
    return m;
}

// The locks that may be on while a hotkey is pressed: none, CapsLock, NumLock, both.
static size_t locks(uint16_t out[4]) {
    out[0] = 0u;
    out[1] = XCB_MOD_MASK_LOCK;
    out[2] = x.num_lock;
    out[3] = (uint16_t)(x.num_lock | XCB_MOD_MASK_LOCK);
    return x.num_lock ? 4u : 2u;
}

static void ungrab(Hold *h) {
    uint16_t lock[4];
    size_t n = locks(lock);
    for (size_t i = 0u; h->grabbed && i < n; i++)
        xcb_ungrab_key(x.c, h->code, x.s->root, (uint16_t)(mods_of(h->mods) | lock[i]));
    h->grabbed = false;
    h->down = false;
}

static int32_t grab(Hold *h) {
    if (!h->code) return TILTH_REFUSED;
    uint16_t lock[4];
    size_t n = locks(lock);
    xcb_void_cookie_t asked[4];
    for (size_t i = 0u; i < n; i++)
        asked[i] = xcb_grab_key_checked(x.c, 0, x.s->root, (uint16_t)(mods_of(h->mods) | lock[i]), h->code,
                                        XCB_GRAB_MODE_ASYNC, XCB_GRAB_MODE_ASYNC);
    int32_t said = TILTH_HELD;
    for (size_t i = 0u; i < n; i++) {
        xcb_generic_error_t *e = xcb_request_check(x.c, asked[i]);
        // BadAccess: another program has the same key.
        if (e && said == TILTH_HELD) said = e->error_code == XCB_ACCESS ? TILTH_TAKEN : TILTH_REFUSED;
        free(e);
    }
    h->grabbed = true;
    if (said != TILTH_HELD) ungrab(h);
    xcb_flush(x.c);
    return said;
}

// Takes every key again: after a new connection, or when the keyboard's layout changed.
static void grab_all(void) {
    if (!x.holds) return;
    xcb_get_keyboard_mapping_reply_t *m = mapping();
    if (!m) return;
    for (size_t i = 0u; i < x.holds; i++) ungrab(&x.hold[i]);
    x.num_lock = num_lock_of(m);
    for (size_t i = 0u; i < x.holds; i++) {
        x.hold[i].code = code_of(m, sym_of(x.hold[i].key));
        (void)grab(&x.hold[i]);
    }
    free(m);
}

static Hold *held(uint32_t mods, uint32_t key) {
    for (size_t i = 0u; i < x.holds; i++)
        if (x.hold[i].mods == mods && x.hold[i].key == key) return &x.hold[i];
    return NULL;
}

int32_t tilth_desk_hotkey_hold(int32_t id, uint32_t mods, uint32_t key, int32_t place) {
    (void)place;
    if (!x_up()) return TILTH_NO_KEYS;
    Hold *h = held(mods, key);
    if (h) {
        h->id = id;
        return TILTH_HELD;
    }
    if (x.holds == HOLDS) return TILTH_REFUSED;
    xcb_get_keyboard_mapping_reply_t *m = mapping();
    if (!m) return TILTH_NO_KEYS;
    if (!x.holds) x.num_lock = num_lock_of(m);
    Hold one = { .id = id, .mods = mods, .key = key, .code = code_of(m, sym_of(key)) };
    free(m);
    int32_t said = grab(&one);
    if (said == TILTH_HELD) x.hold[x.holds++] = one;
    return said;
}

void tilth_desk_hotkey_release(uint32_t mods, uint32_t key, int32_t place) {
    (void)place;
    Hold *h = held(mods, key);
    if (!h) return;
    if (x_up()) {
        ungrab(h);
        xcb_flush(x.c);
    }
    *h = x.hold[--x.holds];
}

static void hear_key(const xcb_key_press_event_t *e, bool press) {
    const uint16_t all = XCB_MOD_MASK_CONTROL | XCB_MOD_MASK_1 | XCB_MOD_MASK_SHIFT | XCB_MOD_MASK_4;
    for (size_t i = 0u; i < x.holds; i++) {
        Hold *h = &x.hold[i];
        if (h->code != e->detail) continue;
        if (!press) {
            // The modifiers may have been let go first.
            if (h->down) h->up_at = e->time;
            h->down = false;
        } else if ((e->state & all) == mods_of(h->mods)) {
            // A key that is held down comes as a release and a press at the same moment.
            bool repeats = h->down || (h->up_at && h->up_at == e->time);
            h->down = true;
            if (!repeats) desk_push(TILTH_EVENT_HOTKEY, h->id);
        }
    }
}

// Keys that the window package drops, because they have no character and no name there. It knows Backspace to Return, Escape, the keys
// that move, the number pad and F1 to F12.
static bool is_spare(xcb_keysym_t sym) {
    if (sym >= 0xfe00u && sym <= 0xfeffu) return sym != 0xfe20u;  // AltGr and the dead keys, and Shift+Tab
    if (sym >> 16 == 0x1008u) return true;                        // the keys for sound, the browser and so on
    if (sym < 0xff00u || sym >= 0xffffu) return false;
    return !((sym >= 0xff08u && sym <= 0xff0du) || sym == 0xff1bu || (sym >= 0xff50u && sym <= 0xff58u) || sym == 0xff63u ||
             (sym >= 0xff80u && sym <= 0xffc9u));
}

static void learn_spare(void) {
    memset(x.spare, 0, sizeof x.spare);
    xcb_get_keyboard_mapping_reply_t *m = mapping();
    if (!m) return;
    size_t wide = m->keysyms_per_keycode, all = (size_t)xcb_get_keyboard_mapping_keysyms_length(m);
    const xcb_keysym_t *syms = xcb_get_keyboard_mapping_keysyms(m);
    for (size_t i = 0u, code = xcb_get_setup(x.c)->min_keycode; wide && i + wide <= all && code < 256u; i += wide, code++)
        if (is_spare(syms[i])) x.spare[code / 8u] |= (uint8_t)(1u << code % 8u);
    free(m);
}

int32_t tilth_desk_spare_keys(int32_t on) {
    if (!on && !x.spare_at) return 0;
    if (!x_up()) return 0;
    int32_t n = x.spares;
    x.spares = 0;
    if (on && x.spare_at) return n;
    // Every client has a mask of its own for a window, so the window package's own keys go on as before.
    xcb_window_t w = on ? window_of((int64_t)getpid()) : x.spare_at;
    if (w == XCB_WINDOW_NONE) return 0;
    if (on) learn_spare();
    xcb_change_window_attributes(x.c, w, XCB_CW_EVENT_MASK, (const uint32_t[]){ on ? XCB_EVENT_MASK_KEY_PRESS : XCB_EVENT_MASK_NO_EVENT });
    xcb_flush(x.c);
    x.spare_at = on ? w : XCB_WINDOW_NONE;
    return 0;
}

static void x_hear(void) {
    if (!x.c) return;
    bool layout = false;
    for (xcb_generic_event_t *e; (e = xcb_poll_for_event(x.c)) != NULL; free(e)) {
        uint8_t kind = e->response_type & 0x7fu;
        const xcb_key_press_event_t *k = (const xcb_key_press_event_t *)e;
        // A hotkey is told of at the root window, and only there.
        if (kind == XCB_KEY_PRESS && k->event != x.s->root) x.spares += x.spare[k->detail / 8u] >> k->detail % 8u & 1;
        else if (kind == XCB_KEY_PRESS) hear_key(k, true);
        if (kind == XCB_KEY_RELEASE) hear_key((const xcb_key_press_event_t *)e, false);
        if (kind == XCB_MAPPING_NOTIFY && ((const xcb_mapping_notify_event_t *)e)->request != XCB_MAPPING_POINTER)
            layout = true;
    }
    if (xcb_connection_has_error(x.c)) x_lose();
    else if (layout) {
        grab_all();
        if (x.spare_at) learn_spare();
    }
}

// AltGr is a modifier of its own on X11, so Ctrl and Alt type nothing.
size_t tilth_desk_key_types(uint32_t mods, uint32_t key, int32_t place, uint8_t *out, size_t room) {
    (void)mods, (void)key, (void)place, (void)out, (void)room;
    return 0u;
}

uint32_t tilth_desk_key_at(int32_t place) {
    (void)place;
    return 0u;
}

// ---- one copy ----

// The lock lives as long as this descriptor, which is never closed.
static int lock_fd = -1, door_fd = -1;

static int open_dir(const uint8_t *dir, size_t len) {
    char path[PATH_MAX];
    if (len == 0u || len >= sizeof path || memchr(dir, 0, len)) return -1;
    memcpy(path, dir, len);
    path[len] = 0;
    return open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
}

// The door is a socket in the folder. It is named through the folder's descriptor, because a
// socket's path has room for 107 characters and a home folder may be longer.
static struct sockaddr_un door(int dir) {
    struct sockaddr_un at = { .sun_family = AF_UNIX };
    snprintf(at.sun_path, sizeof at.sun_path, "/proc/self/fd/%d/tilth.sock", dir);
    return at;
}

int32_t tilth_desk_first(const uint8_t *dir, size_t dir_len) {
    if (lock_fd >= 0) return 1;
    int at = open_dir(dir, dir_len);
    if (at < 0) return -1;
    int fd = openat(at, "tilth.lock", O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    int32_t said = -1;
    if (fd >= 0) {
        int got;
        do got = flock(fd, LOCK_EX | LOCK_NB);
        while (got != 0 && errno == EINTR);
        said = got == 0 ? 1 : errno == EWOULDBLOCK ? 0 : -1;
        if (said == 1) lock_fd = fd;
        else close(fd);
    }
    if (said == 1) {
        // A door that a crash left behind has nobody at it, or this copy would not have the lock.
        (void)unlinkat(at, "tilth.sock", 0);
        struct sockaddr_un name = door(at);
        door_fd = socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
        if (door_fd >= 0 && bind(door_fd, (struct sockaddr *)&name, sizeof name) == 0) {
            (void)fchmodat(at, "tilth.sock", 0600, 0);
            desk_watch(door_fd);
        } else if (door_fd >= 0) {
            close(door_fd);
            door_fd = -1;
        }
    }
    close(at);
    return said;
}

int32_t tilth_desk_ask_first(const uint8_t *dir, size_t dir_len) {
    int at = open_dir(dir, dir_len);
    if (at < 0) return 0;
    struct sockaddr_un name = door(at);
    int fd = socket(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    bool told = fd >= 0 && sendto(fd, "show", 4u, MSG_NOSIGNAL, (struct sockaddr *)&name, sizeof name) == 4;
    if (fd >= 0) close(fd);
    close(at);
    return told ? 1 : 0;
}

static void door_hear(void) {
    char word[16];
    for (ssize_t n; door_fd >= 0 && (n = recv(door_fd, word, sizeof word, 0)) >= 0;)
        if (n == 4 && !memcmp(word, "show", 4u)) desk_push(TILTH_EVENT_SHOW, 0);
}

int32_t tilth_desk_next(TilthEvent *out) {
    if (queue_n == 0u) {
        x_hear();
        tray_hear();
        door_hear();
    }
    *out = (TilthEvent){ 0 };
    if (queue_n == 0u) return 0;
    *out = queue[queue_from];
    queue_from = (queue_from + 1u) % QUEUE;
    queue_n--;
    return 1;
}

// ---- apps, folders and this program ----

size_t tilth_desk_running(uint8_t *out, size_t room) {
    if (!x_up()) return 0u;
    const xcb_window_t *w = NULL;
    size_t n = 0u, len = 0u;
    xcb_get_property_reply_t *r = clients(&w, &n);
    for (size_t i = 0u; i < n; i++) {
        int64_t pid = pid_of(w[i]);
        if (pid == (int64_t)getpid()) continue;
        char name[1024], path[PATH_MAX];
        size_t name_n = class_of(w[i], name, sizeof name), path_n = program_of(pid, path, sizeof path);
        if (!name_n && !path_n) continue;
        // One after the other, each with a 0 behind it.
        const struct { const char *p; size_t n; } parts[] = { { name, name_n }, { "", 1u }, { path, path_n }, { "", 1u } };
        for (size_t k = 0u; k < 4u; k++) {
            if (len < room) (void)give(out + len, room - len, parts[k].p, parts[k].n);
            len += parts[k].n;
        }
    }
    free(r);
    return len;
}

size_t tilth_desk_installed(uint8_t *out, size_t room) {
    (void)out, (void)room;
    return 0u;
}

size_t tilth_desk_folder(int32_t which, uint8_t *out, size_t room) {
    if (which != TILTH_FOLDER_HOME) return 0u;
    const char *home = getenv("HOME");
    if (home && *home == '/') return give(out, room, home, strlen(home));
    struct passwd who, *found = NULL;
    char text[4096];
    if (getpwuid_r(getuid(), &who, text, sizeof text, &found) != 0 || !found || !found->pw_dir) return 0u;
    return give(out, room, found->pw_dir, strlen(found->pw_dir));
}

size_t tilth_desk_exe(uint8_t *out, size_t room) {
    char path[PATH_MAX];
    return give(out, room, path, program_of(getpid(), path, sizeof path));
}

int64_t tilth_desk_pid(void) { return getpid(); }

// Launch at login is a file in the user's autostart folder, which Blood writes.
int32_t tilth_desk_login(const uint8_t *name, size_t name_len) {
    (void)name, (void)name_len;
    return TILTH_LOGIN_FILE;
}
int32_t tilth_desk_set_login(int32_t on, const uint8_t *name, size_t name_len, const uint8_t *exe, size_t exe_len) {
    (void)on, (void)name, (void)name_len, (void)exe, (void)exe_len;
    return 0;
}

// A program of the desktop's shows the file dialog, and Blood runs it.
int32_t tilth_desk_dialog_open(const uint8_t *title, size_t len) {
    (void)title, (void)len;
    return -1;
}
void tilth_desk_dialog_raise(void) {}
int64_t tilth_desk_dialog_picked(uint8_t *out, size_t room) {
    (void)out, (void)room;
    return -1;
}
void tilth_desk_dialog_drop(void) {}

// ---- what only a Mac asks for ----

int32_t tilth_desk_titles(void) { return TILTH_TITLES_ALWAYS; }
int32_t tilth_desk_ask_titles(void) { return 0; }
int32_t tilth_desk_os_version(void) { return 0; }
void tilth_desk_stay_awake(int32_t on) { (void)on; }
void tilth_desk_dock(int32_t shown) { (void)shown; }
