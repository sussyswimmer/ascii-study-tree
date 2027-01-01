// Whether a Linux desktop asks for less motion (desk.h): "Enable animations", as the desktop portal tells it, and as the desktop's
// settings manager keeps it on the X server where no portal answers.
#define _GNU_SOURCE
#include "desk_linux.h"

#include <stdlib.h>
#include <string.h>
#include <time.h>

#define PORTAL "org.freedesktop.portal.Desktop"
#define PORTAL_PATH "/org/freedesktop/portal/desktop"
#define SETTINGS "org.freedesktop.portal.Settings"
#define SPACE "org.gnome.desktop.interface"
#define KEY "enable-animations"
// How long the first look may wait for the portal, which the bus may have to start.
#define ANSWER_MS 700
// The X server is asked again no sooner than this.
#define AGAIN_MS 2000

static struct {
    bool looked;
    uint32_t serial;
    // Whether the portal has said it, and what.
    bool said, calm;
    bool x_calm;
    int64_t x_at;
} motion;

// Takes a true or false out of the variants around it.
static bool read_bool(BusIn in, bool *v) {
    for (int i = 0; i < 4; i++) {
        const char *type = in_type(&in);
        if (!strcmp(type, "b")) {
            *v = in_u32(&in) != 0u;
            return !in.bad;
        }
        if (strcmp(type, "v") != 0) return false;
    }
    return false;
}

static void take(BusIn in) {
    bool on;
    if (!read_bool(in, &on)) return;
    motion.said = true;
    motion.calm = !on;
}

void motion_meet(void) {
    BusOut rule = { 0 };
    out_text(&rule, "type='signal',sender='" PORTAL "',interface='" SETTINGS "',member='SettingChanged',arg0='" SPACE "'");
    (void)bus_call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "AddMatch", "s", &rule);
    BusOut b = { 0 };
    out_text(&b, SPACE);
    out_text(&b, KEY);
    motion.serial = bus_call(PORTAL, PORTAL_PATH, SETTINGS, "Read", "ss", &b);
}

bool motion_hear(const BusMsg *m) {
    BusIn in = m->body;
    if (m->type == BUS_SIGNAL) {
        if (strcmp(m->iface, SETTINGS) != 0) return false;
        if (!strcmp(m->member, "SettingChanged") && !strcmp(in_text(&in), SPACE) && !strcmp(in_text(&in), KEY)) take(in);
        return true;
    }
    if (motion.serial == 0u || m->reply_to != motion.serial) return false;
    motion.serial = 0u;
    // An error says that there is no portal, or that it does not know the setting.
    if (m->type == BUS_REPLY) take(in);
    return true;
}

static bool answered(void) { return motion.serial == 0u; }

// ---- the settings manager on the X server ----

typedef struct Bytes {
    const uint8_t *p;
    size_t len, at;
    bool big, bad;
} Bytes;

static uint32_t number(Bytes *b, size_t n) {
    if (b->bad || n > b->len - b->at) {
        b->bad = true;
        return 0u;
    }
    uint32_t v = 0u;
    for (size_t i = 0u; i < n; i++) v |= (uint32_t)b->p[b->at + i] << 8u * (b->big ? n - 1u - i : i);
    b->at += n;
    return v;
}

static void pass(Bytes *b, size_t n) {
    size_t whole = (n + 3u) & ~(size_t)3u;
    if (b->bad || whole > b->len - b->at) b->bad = true;
    else b->at += whole;
}

// Finds Gtk/EnableAnimations among the settings, as the XSETTINGS convention lays them out. True when it is there and off.
static bool animations_off(const uint8_t *p, size_t len) {
    static const char NAME[] = "Gtk/EnableAnimations";
    if (len < 12u) return false;
    Bytes b = { .p = p, .len = len, .at = 8u, .big = p[0] == 1u };
    for (uint32_t left = number(&b, 4u); left > 0u && !b.bad; left--) {
        uint32_t kind = number(&b, 1u);
        (void)number(&b, 1u);
        size_t n = number(&b, 2u);
        const uint8_t *name = b.p + b.at;
        pass(&b, n);
        (void)number(&b, 4u);
        bool here = !b.bad && n == sizeof NAME - 1u && !memcmp(name, NAME, n);
        if (kind == 0u) {
            uint32_t v = number(&b, 4u);
            if (here) return !b.bad && v == 0u;
        } else if (kind == 1u) {
            pass(&b, number(&b, 4u));
        } else if (kind == 2u) {
            pass(&b, 8u);
        } else {
            return false;
        }
    }
    return false;
}

static bool x_asks(void) {
    xcb_connection_t *c = desk_x();
    if (!c) return false;
    bool off = false;
    xcb_atom_t owner = desk_atom("_XSETTINGS_S0"), kept = desk_atom("_XSETTINGS_SETTINGS");
    xcb_get_selection_owner_reply_t *o = xcb_get_selection_owner_reply(c, xcb_get_selection_owner(c, owner), NULL);
    if (o && o->owner != XCB_WINDOW_NONE) {
        xcb_get_property_cookie_t asked = xcb_get_property(c, 0, o->owner, kept, kept, 0u, 65536u);
        xcb_get_property_reply_t *r = xcb_get_property_reply(c, asked, NULL);
        if (r && r->format == 8u) off = animations_off(xcb_get_property_value(r), (size_t)xcb_get_property_value_length(r));
        free(r);
    }
    free(o);
    return off;
}

static int64_t now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

int32_t tilth_desk_reduced_motion(void) {
    if (!motion.looked) {
        motion.looked = true;
        if (desk_bus()) bus_wait(answered, ANSWER_MS);
    }
    if (motion.said) return motion.calm ? 1 : 0;
    int64_t now = now_ms();
    if (motion.x_at == 0 || now - motion.x_at >= AGAIN_MS) {
        motion.x_at = now;
        motion.x_calm = x_asks();
    }
    return motion.x_calm ? 1 : 0;
}
