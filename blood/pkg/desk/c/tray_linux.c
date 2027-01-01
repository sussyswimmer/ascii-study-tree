// The tray icon, its menu and notifications on a Linux desktop (desk.h), over the session bus:
// org.kde.StatusNotifierItem, com.canonical.dbusmenu and org.freedesktop.Notifications.
//
// The desktop's tray is a program of its own, the watcher. Without one, or with one that has
// nowhere to show icons, there is no tray, and when it comes later the icon is registered with it.
#define _GNU_SOURCE
#include "bus_linux.h"
#include "desk_linux.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define BUS "org.freedesktop.DBus"
#define BUS_PATH "/org/freedesktop/DBus"
#define PROPERTIES "org.freedesktop.DBus.Properties"
#define WATCHER "org.kde.StatusNotifierWatcher"
#define WATCHER_PATH "/StatusNotifierWatcher"
#define ITEM "org.kde.StatusNotifierItem"
#define ITEM_PATH "/StatusNotifierItem"
#define MENU "com.canonical.dbusmenu"
#define MENU_PATH "/MenuBar"
#define NOTES "org.freedesktop.Notifications"
#define NOTES_PATH "/org/freedesktop/Notifications"

// How long showing the icon or sending a notification may wait for the desktop's answer.
#define ANSWER_MS 700
#define LINES 32
#define NOTES_KEPT 32

typedef struct Line {
    int32_t id;
    uint32_t flags;
    uint8_t *text;
    size_t len;
} Line;

static struct {
    bool wanted, there;
    // The picture as the bus wants it: ARGB, highest byte first.
    uint8_t *argb;
    uint32_t w, h;
    // The last one without the mark of a running session, which notifications carry.
    uint8_t *plain;
    uint32_t plain_w, plain_h;
    uint8_t *tip;
    size_t tip_len;
    Line now[LINES], next[LINES];
    size_t now_n, next_n;
    uint32_t revision;
    char name[64];
    bool named;
    // The calls whose answers are waited for.
    uint32_t owner_serial, host_serial;
} tray;

static struct {
    uint32_t sent, asked;
    bool took, known, markup;
    uint32_t open[NOTES_KEPT];
    size_t at;
} notes;

static uint8_t *copy(const uint8_t *p, size_t n) {
    uint8_t *to = malloc(n ? n : 1u);
    if (to && n) memcpy(to, p, n);
    return to;
}

static void set_there(bool there) {
    if (there == tray.there) return;
    tray.there = there;
    desk_push(TILTH_EVENT_TRAY, there ? 1 : 0);
}

// ---- the menu ----

static void line_properties(BusOut *b, const Line *l) {
    BusArray props = out_array(b, 8u);
#define PROPERTY(key) (out_align(b, 8u), out_text(b, key))
    if (l->flags & TILTH_LINE_SEPARATOR) {
        PROPERTY("type");
        out_v_text(b, "s", "separator");
    } else {
        PROPERTY("label");
        out_v_text_n(b, l->text, l->len);
        PROPERTY("enabled");
        out_v_u32(b, "b", (l->flags & TILTH_LINE_ENABLED) ? 1u : 0u);
        if (l->flags & TILTH_LINE_CHECKABLE) {
            PROPERTY("toggle-type");
            out_v_text(b, "s", "checkmark");
            PROPERTY("toggle-state");
            out_v_u32(b, "i", (l->flags & TILTH_LINE_CHECKED) ? 1u : 0u);
        }
    }
    PROPERTY("visible");
    out_v_u32(b, "b", 1u);
    out_array_end(b, props);
}

static void root_properties(BusOut *b) {
    BusArray props = out_array(b, 8u);
    PROPERTY("children-display");
    out_v_text(b, "s", "submenu");
    out_array_end(b, props);
}

// The bus knows a line by its number: a separator has one too, past every real id.
static int32_t bus_id(const Line *l, size_t i) { return l->id > 0 ? l->id : 1000 + (int32_t)i; }

static const Line *find_line(int32_t id) {
    for (size_t i = 0u; i < tray.now_n; i++)
        if (bus_id(&tray.now[i], i) == id) return &tray.now[i];
    return NULL;
}

// One line as the layout has it: (ia{sv}av).
static void put_line(BusOut *b, size_t i) {
    out_align(b, 8u);
    out_u32(b, (uint32_t)bus_id(&tray.now[i], i));
    line_properties(b, &tray.now[i]);
    out_array_end(b, out_array(b, 1u));
}

static void get_layout(const BusMsg *m) {
    BusIn in = m->body;
    int32_t parent = (int32_t)in_u32(&in), depth = (int32_t)in_u32(&in);
    BusOut b = { 0 };
    out_u32(&b, tray.revision);
    out_align(&b, 8u);
    const Line *one = parent == 0 ? NULL : find_line(parent);
    if (parent != 0 && !one) {
        out_free(&b);
        bus_refuse(m, BUS ".Error.InvalidArgs", "There is no such line.");
        return;
    }
    if (one) {
        put_line(&b, (size_t)(one - tray.now));
    } else {
        out_u32(&b, 0u);
        root_properties(&b);
        BusArray lines = out_array(&b, 1u);
        for (size_t i = 0u; depth != 0 && i < tray.now_n; i++) {
            out_type(&b, "(ia{sv}av)");
            put_line(&b, i);
        }
        out_array_end(&b, lines);
    }
    bus_reply(m, "u(ia{sv}av)", &b);
}

static void get_group(const BusMsg *m) {
    BusIn in = m->body;
    size_t end = in_array(&in, 4u);
    BusOut b = { 0 };
    BusArray all = out_array(&b, 8u);
    bool every = in.at >= end;
    while (!in.bad && in.at < end) {
        int32_t id = (int32_t)in_u32(&in);
        const Line *l = find_line(id);
        if (l) {
            out_align(&b, 8u);
            out_u32(&b, (uint32_t)id);
            line_properties(&b, l);
        } else if (id == 0) {
            out_align(&b, 8u);
            out_u32(&b, 0u);
            root_properties(&b);
        }
    }
    for (size_t i = 0u; every && i < tray.now_n; i++) {
        out_align(&b, 8u);
        out_u32(&b, (uint32_t)bus_id(&tray.now[i], i));
        line_properties(&b, &tray.now[i]);
    }
    out_array_end(&b, all);
    bus_reply(m, "a(ia{sv})", &b);
}

static void get_line_property(const BusMsg *m) {
    BusIn in = m->body;
    const Line *l = find_line((int32_t)in_u32(&in));
    const char *name = in_text(&in);
    BusOut b = { 0 };
    bool line = l && !(l->flags & TILTH_LINE_SEPARATOR);
    if (line && !strcmp(name, "label")) out_v_text_n(&b, l->text, l->len);
    else if (line && !strcmp(name, "enabled")) out_v_u32(&b, "b", (l->flags & TILTH_LINE_ENABLED) ? 1u : 0u);
    else if (line && !strcmp(name, "toggle-state")) out_v_u32(&b, "i", (l->flags & TILTH_LINE_CHECKED) ? 1u : 0u);
    else if (line && !strcmp(name, "toggle-type")) out_v_text(&b, "s", (l->flags & TILTH_LINE_CHECKABLE) ? "checkmark" : "");
    else if (l && !strcmp(name, "type")) out_v_text(&b, "s", line ? "standard" : "separator");
    else if (l && !strcmp(name, "visible")) out_v_u32(&b, "b", 1u);
    else {
        bus_refuse(m, BUS ".Error.InvalidArgs", "There is no such property.");
        return;
    }
    bus_reply(m, "v", &b);
}

static void picked(int32_t id, const char *what) {
    const Line *l = find_line(id);
    if (l && !strcmp(what, "clicked") && (l->flags & TILTH_LINE_ENABLED) && !(l->flags & TILTH_LINE_SEPARATOR))
        desk_push(TILTH_EVENT_MENU, l->id);
}

static bool menu_call(const BusMsg *m) {
    BusIn in = m->body;
    if (!strcmp(m->member, "GetLayout")) get_layout(m);
    else if (!strcmp(m->member, "GetGroupProperties")) get_group(m);
    else if (!strcmp(m->member, "GetProperty")) get_line_property(m);
    else if (!strcmp(m->member, "Event")) {
        int32_t id = (int32_t)in_u32(&in);
        picked(id, in_text(&in));
        bus_reply(m, NULL, NULL);
    } else if (!strcmp(m->member, "EventGroup")) {
        // a(isvu)
        size_t end = in_array(&in, 8u);
        while (!in.bad && in.at < end) {
            in_align(&in, 8u);
            int32_t id = (int32_t)in_u32(&in);
            const char *what = in_text(&in);
            (void)in_skip(&in, "v", 0);
            (void)in_u32(&in);
            if (!in.bad) picked(id, what);
        }
        BusOut b = { 0 };
        out_array_end(&b, out_array(&b, 4u));
        bus_reply(m, "ai", &b);
    } else if (!strcmp(m->member, "AboutToShow")) {
        BusOut b = { 0 };
        out_bool(&b, false);
        bus_reply(m, "b", &b);
    } else if (!strcmp(m->member, "AboutToShowGroup")) {
        BusOut b = { 0 };
        out_array_end(&b, out_array(&b, 4u));
        out_array_end(&b, out_array(&b, 4u));
        bus_reply(m, "aiai", &b);
    } else return false;
    return true;
}

static bool menu_property(BusOut *b, const char *name) {
    if (!strcmp(name, "Version")) out_v_u32(b, "u", 3u);
    else if (!strcmp(name, "TextDirection")) out_v_text(b, "s", "ltr");
    else if (!strcmp(name, "Status")) out_v_text(b, "s", "normal");
    else if (!strcmp(name, "IconThemePath")) {
        out_type(b, "as");
        out_array_end(b, out_array(b, 4u));
    } else return false;
    return true;
}
static const char *const MENU_PROPERTIES[] = { "Version", "TextDirection", "Status", "IconThemePath", NULL };

// ---- the icon ----

static void put_picture(BusOut *b, bool with) {
    BusArray all = out_array(b, 8u);
    if (with && tray.argb) {
        out_align(b, 8u);
        out_u32(b, tray.w);
        out_u32(b, tray.h);
        BusArray bytes = out_array(b, 1u);
        out_bytes(b, tray.argb, (size_t)tray.w * tray.h * 4u);
        out_array_end(b, bytes);
    }
    out_array_end(b, all);
}

static bool item_property(BusOut *b, const char *name) {
    if (!strcmp(name, "Category")) out_v_text(b, "s", "ApplicationStatus");
    else if (!strcmp(name, "Id")) out_v_text(b, "s", "tilth");
    else if (!strcmp(name, "Title")) out_v_text(b, "s", "Tilth");
    else if (!strcmp(name, "Status")) out_v_text(b, "s", "Active");
    else if (!strcmp(name, "WindowId")) out_v_u32(b, "i", 0u);
    else if (!strcmp(name, "ItemIsMenu")) out_v_u32(b, "b", 1u);
    else if (!strcmp(name, "Menu")) out_v_text(b, "o", MENU_PATH);
    else if (!strcmp(name, "IconName") || !strcmp(name, "OverlayIconName") || !strcmp(name, "AttentionIconName") ||
             !strcmp(name, "AttentionMovieName") || !strcmp(name, "IconThemePath"))
        out_v_text(b, "s", "");
    else if (!strcmp(name, "IconPixmap") || !strcmp(name, "OverlayIconPixmap") || !strcmp(name, "AttentionIconPixmap")) {
        out_type(b, "a(iiay)");
        put_picture(b, name[0] == 'I');
    } else if (!strcmp(name, "ToolTip")) {
        out_type(b, "(sa(iiay)ss)");
        out_align(b, 8u);
        out_text(b, "");
        put_picture(b, false);
        out_text_n(b, tray.tip, tray.tip_len);
        out_text(b, "");
    } else return false;
    return true;
}
static const char *const ITEM_PROPERTIES[] = { "Category", "Id", "Title", "Status", "WindowId", "ItemIsMenu", "Menu",
                                               "IconName", "IconPixmap", "OverlayIconName", "OverlayIconPixmap",
                                               "AttentionIconName", "AttentionIconPixmap", "AttentionMovieName",
                                               "IconThemePath", "ToolTip", NULL };

static bool item_call(const BusMsg *m) {
    // A click opens the menu by itself, because the item says it is one. A desktop that asks for the
    // item to be opened all the same (a double click) gets the garden.
    if (!strcmp(m->member, "Activate")) desk_push(TILTH_EVENT_TRAY_CLICK, 0);
    else if (strcmp(m->member, "ContextMenu") && strcmp(m->member, "SecondaryActivate") && strcmp(m->member, "Scroll") &&
             strcmp(m->member, "ProvideXdgActivationToken"))
        return false;
    bus_reply(m, NULL, NULL);
    return true;
}

static void item_signal(const char *name) {
    if (tray.named) bus_signal(ITEM_PATH, ITEM, name, NULL, NULL);
}

// ---- what the bus asks ----

static bool property_call(const BusMsg *m) {
    BusIn in = m->body;
    const char *iface = in_text(&in);
    bool item = !strcmp(m->path, ITEM_PATH) && !strcmp(iface, ITEM);
    bool menu = !strcmp(m->path, MENU_PATH) && !strcmp(iface, MENU);
    if (!item && !menu) return false;
    bool (*property)(BusOut *, const char *) = item ? item_property : menu_property;
    BusOut b = { 0 };
    if (!strcmp(m->member, "Get")) {
        if (!property(&b, in_text(&in))) {
            out_free(&b);
            return false;
        }
        bus_reply(m, "v", &b);
        return true;
    }
    if (strcmp(m->member, "GetAll")) return false;
    BusArray all = out_array(&b, 8u);
    for (const char *const *name = item ? ITEM_PROPERTIES : MENU_PROPERTIES; *name; name++) {
        out_align(&b, 8u);
        out_text(&b, *name);
        (void)property(&b, *name);
    }
    out_array_end(&b, all);
    bus_reply(m, "a{sv}", &b);
    return true;
}

// Some trays look for icons by asking what is where.
static bool introspect(const BusMsg *m) {
    const char *xml = NULL;
    if (!strcmp(m->path, "/"))
        xml = "<node><node name=\"StatusNotifierItem\"/><node name=\"MenuBar\"/></node>";
    if (!strcmp(m->path, ITEM_PATH))
        xml = "<node><interface name=\"" ITEM "\">"
              "<property name=\"Category\" type=\"s\" access=\"read\"/><property name=\"Id\" type=\"s\" access=\"read\"/>"
              "<property name=\"Title\" type=\"s\" access=\"read\"/><property name=\"Status\" type=\"s\" access=\"read\"/>"
              "<property name=\"WindowId\" type=\"i\" access=\"read\"/><property name=\"ItemIsMenu\" type=\"b\" access=\"read\"/>"
              "<property name=\"Menu\" type=\"o\" access=\"read\"/><property name=\"IconName\" type=\"s\" access=\"read\"/>"
              "<property name=\"IconPixmap\" type=\"a(iiay)\" access=\"read\"/><property name=\"ToolTip\" type=\"(sa(iiay)ss)\" access=\"read\"/>"
              "<method name=\"Activate\"><arg type=\"i\" direction=\"in\"/><arg type=\"i\" direction=\"in\"/></method>"
              "<method name=\"SecondaryActivate\"><arg type=\"i\" direction=\"in\"/><arg type=\"i\" direction=\"in\"/></method>"
              "<method name=\"ContextMenu\"><arg type=\"i\" direction=\"in\"/><arg type=\"i\" direction=\"in\"/></method>"
              "<method name=\"Scroll\"><arg type=\"i\" direction=\"in\"/><arg type=\"s\" direction=\"in\"/></method>"
              "<signal name=\"NewIcon\"/><signal name=\"NewToolTip\"/><signal name=\"NewTitle\"/></interface></node>";
    if (!strcmp(m->path, MENU_PATH)) xml = "<node><interface name=\"" MENU "\"/></node>";
    if (!xml) return false;
    BusOut b = { 0 };
    out_text(&b, xml);
    bus_reply(m, "s", &b);
    return true;
}

static void hear_call(const BusMsg *m) {
    bool done = false;
    if (!strcmp(m->iface, "org.freedesktop.DBus.Peer") && !strcmp(m->member, "Ping")) {
        bus_reply(m, NULL, NULL);
        done = true;
    } else if (!strcmp(m->iface, "org.freedesktop.DBus.Introspectable") && !strcmp(m->member, "Introspect")) {
        done = introspect(m);
    } else if (!tray.wanted) {
        done = false;
    } else if (!strcmp(m->iface, PROPERTIES)) {
        done = property_call(m);
    } else if (!strcmp(m->path, MENU_PATH) && (!*m->iface || !strcmp(m->iface, MENU))) {
        done = menu_call(m);
    } else if (!strcmp(m->path, ITEM_PATH) && (!*m->iface || !strcmp(m->iface, ITEM))) {
        done = item_call(m);
    }
    if (!done) bus_refuse(m, BUS ".Error.UnknownMethod", "Tilth does not have that.");
}

// ---- the watcher ----

static uint32_t ask_bus(const char *member, const char *text) {
    BusOut b = { 0 };
    out_text(&b, text);
    return bus_call(BUS, BUS_PATH, BUS, member, "s", &b);
}

// The watcher is there: gives it the icon, and asks whether it has anywhere to show one.
static void meet_watcher(void) {
    BusOut b = { 0 };
    out_text(&b, tray.name);
    (void)bus_call(WATCHER, WATCHER_PATH, WATCHER, "RegisterStatusNotifierItem", "s", &b);
    BusOut q = { 0 };
    out_text(&q, WATCHER);
    out_text(&q, "IsStatusNotifierHostRegistered");
    tray.host_serial = bus_call(WATCHER, WATCHER_PATH, PROPERTIES, "Get", "ss", &q);
}

static void hear_signal(const BusMsg *m) {
    BusIn in = m->body;
    if (!strcmp(m->iface, BUS) && !strcmp(m->member, "NameOwnerChanged") && !strcmp(m->sender, BUS)) {
        const char *name = in_text(&in);
        (void)in_text(&in);
        const char *owner = in_text(&in);
        if (in.bad || strcmp(name, WATCHER) || !tray.wanted) return;
        if (*owner) meet_watcher();
        else {
            tray.host_serial = 0u;
            set_there(false);
        }
    } else if (!strcmp(m->iface, WATCHER) && tray.wanted) {
        if (!strcmp(m->member, "StatusNotifierHostRegistered")) set_there(true);
        // The last host may be gone, or one of several.
        if (!strcmp(m->member, "StatusNotifierHostUnregistered")) meet_watcher();
    } else if (!strcmp(m->iface, NOTES)) {
        uint32_t id = in_u32(&in);
        for (size_t i = 0u; !in.bad && id && i < NOTES_KEPT; i++) {
            if (notes.open[i] != id) continue;
            if (!strcmp(m->member, "ActionInvoked") && !strcmp(in_text(&in), "default"))
                desk_push(TILTH_EVENT_NOTE_CLICK, 0);
            if (!strcmp(m->member, "NotificationClosed")) notes.open[i] = 0u;
        }
    }
}

static void hear_answer(const BusMsg *m) {
    bool ok = m->type == BUS_REPLY;
    BusIn in = m->body;
    if (m->reply_to == tray.owner_serial) {
        tray.owner_serial = 0u;
        if (ok && *in_text(&in)) meet_watcher();
    } else if (m->reply_to == tray.host_serial) {
        tray.host_serial = 0u;
        bool there = false;
        if (ok && !strcmp(in_type(&in), "b")) there = in_u32(&in) != 0u && !in.bad;
        set_there(there);
    } else if (m->reply_to == notes.sent) {
        notes.sent = 0u;
        notes.took = ok;
        uint32_t id = ok ? in_u32(&in) : 0u;
        if (id) notes.open[notes.at++ % NOTES_KEPT] = id;
    } else if (m->reply_to == notes.asked) {
        notes.asked = 0u;
        notes.known = ok;
        size_t end = ok ? in_array(&in, 4u) : 0u;
        while (ok && !in.bad && in.at < end)
            if (!strcmp(in_text(&in), "body-markup")) notes.markup = true;
    }
}

static void hear(const BusMsg *m) {
    if (motion_hear(m)) return;
    if (m->type == BUS_CALL) hear_call(m);
    else if (m->type == BUS_SIGNAL) hear_signal(m);
    else if (m->reply_to) hear_answer(m);
}

static void listen_for(const char *rule) { (void)ask_bus("AddMatch", rule); }

// Connects, and asks for the signals that matter on a new connection.
bool desk_bus(void) {
    if (bus_is_up()) return true;
    tray.named = false;
    tray.owner_serial = tray.host_serial = 0u;
    memset(&notes, 0, sizeof notes);
    if (!bus_up(hear)) return false;
    desk_watch(bus_fd());
    listen_for("type='signal',sender='" BUS "',interface='" BUS "',member='NameOwnerChanged',arg0='" WATCHER "'");
    listen_for("type='signal',interface='" WATCHER "'");
    listen_for("type='signal',interface='" NOTES "'");
    motion_meet();
    return bus_is_up();
}

static bool tray_answered(void) { return tray.owner_serial == 0u && tray.host_serial == 0u; }

int32_t tilth_desk_tray_show(const uint8_t *rgba, size_t len, uint32_t w, uint32_t h, uint32_t flags) {
    if (!rgba || w == 0u || h == 0u || w > 512u || h > 512u || len != (size_t)w * h * 4u) return 0;
    uint8_t *argb = malloc(len);
    if (!argb) return 0;
    for (size_t i = 0u; i < len; i += 4u) {
        argb[i] = rgba[i + 3u];
        argb[i + 1u] = rgba[i];
        argb[i + 2u] = rgba[i + 1u];
        argb[i + 3u] = rgba[i + 2u];
    }
    if (!(flags & TILTH_TRAY_MARKED)) {
        uint8_t *plain = malloc(len);
        if (plain) {
            memcpy(plain, argb, len);
            free(tray.plain);
            tray.plain = plain;
            tray.plain_w = w;
            tray.plain_h = h;
        }
    }
    free(tray.argb);
    tray.argb = argb;
    tray.w = w;
    tray.h = h;
    bool again = tray.wanted;
    tray.wanted = true;
    if (!desk_bus()) return 0;
    if (again && tray.named) {
        item_signal("NewIcon");
        return tray.there ? 1 : 0;
    }
    snprintf(tray.name, sizeof tray.name, ITEM "-%d-1", (int)getpid());
    BusOut b = { 0 };
    out_text(&b, tray.name);
    out_u32(&b, 4u);  // not waiting in line for it: nobody else has this name
    tray.named = bus_call(BUS, BUS_PATH, BUS, "RequestName", "su", &b) != 0u;
    tray.owner_serial = ask_bus("GetNameOwner", WATCHER);
    bus_wait(tray_answered, ANSWER_MS);
    return tray.there ? 1 : 0;
}

void tilth_desk_tray_tip(const uint8_t *text, size_t len) {
    if (tray.tip && len == tray.tip_len && !memcmp(tray.tip, text, len)) return;
    uint8_t *tip = copy(text, len);
    if (!tip) return;
    free(tray.tip);
    tray.tip = tip;
    tray.tip_len = len;
    item_signal("NewToolTip");
}

static void drop(Line *lines, size_t *n) {
    for (size_t i = 0u; i < *n; i++) free(lines[i].text);
    *n = 0u;
}

void tilth_desk_tray_menu_begin(void) { drop(tray.next, &tray.next_n); }

void tilth_desk_tray_menu_line(int32_t id, uint32_t flags, const uint8_t *text, size_t len) {
    if (tray.next_n == LINES) return;
    uint8_t *own = copy(text, len);
    if (own) tray.next[tray.next_n++] = (Line){ .id = id, .flags = flags, .text = own, .len = len };
}

void tilth_desk_tray_menu_end(void) {
    const uint32_t shape = TILTH_LINE_CHECKABLE | TILTH_LINE_SEPARATOR;
    bool same_shape = tray.now_n == tray.next_n;
    bool changed[LINES] = { false }, any = false;
    for (size_t i = 0u; same_shape && i < tray.now_n; i++) {
        const Line *a = &tray.now[i], *b = &tray.next[i];
        if (a->id != b->id || (a->flags & shape) != (b->flags & shape)) same_shape = false;
        changed[i] = a->flags != b->flags || a->len != b->len || memcmp(a->text, b->text, a->len) != 0;
        any = any || changed[i];
    }
    if (same_shape && !any) {
        drop(tray.next, &tray.next_n);
        return;
    }
    drop(tray.now, &tray.now_n);
    memcpy(tray.now, tray.next, sizeof tray.now);
    tray.now_n = tray.next_n;
    tray.next_n = 0u;
    if (!same_shape) tray.revision++;
    if (!tray.named) return;
    BusOut b = { 0 };
    if (!same_shape) {
        out_u32(&b, tray.revision);
        out_u32(&b, 0u);
        bus_signal(MENU_PATH, MENU, "LayoutUpdated", "ui", &b);
        return;
    }
    // Only words, marks and what can be picked: an open menu takes these in without closing.
    BusArray all = out_array(&b, 8u);
    for (size_t i = 0u; i < tray.now_n; i++) {
        if (!changed[i]) continue;
        out_align(&b, 8u);
        out_u32(&b, (uint32_t)bus_id(&tray.now[i], i));
        line_properties(&b, &tray.now[i]);
    }
    out_array_end(&b, all);
    out_array_end(&b, out_array(&b, 8u));
    bus_signal(MENU_PATH, MENU, "ItemsPropertiesUpdated", "a(ia{sv})a(ias)", &b);
}

void tilth_desk_tray_hide(void) {
    if (!tray.wanted) return;
    tray.wanted = false;
    tray.there = false;
    tray.host_serial = tray.owner_serial = 0u;
    // The watcher drops an item whose name goes.
    if (tray.named && bus_is_up()) (void)ask_bus("ReleaseName", tray.name);
    tray.named = false;
}

// ---- notifications ----

static bool note_answered(void) { return notes.sent == 0u; }
static bool note_known(void) { return notes.asked == 0u; }

int32_t tilth_desk_notify(const uint8_t *title, size_t title_len, const uint8_t *body, size_t body_len) {
    if (!desk_bus()) return 0;
    if (!notes.known) {
        notes.asked = bus_call(NOTES, NOTES_PATH, NOTES, "GetCapabilities", NULL, NULL);
        bus_wait(note_known, ANSWER_MS);
        // No such service: the bus says so at once. One that is slow to start gets the note anyway.
        if (notes.asked == 0u && !notes.known) return 0;
    }
    BusOut b = { 0 };
    out_text(&b, "Tilth");
    out_u32(&b, 0u);
    out_text(&b, "");
    out_text_n(&b, title, title_len);
    BusOut words = { 0 };
    for (size_t i = 0u; i < body_len; i++) {
        const char *as = body[i] == '&' ? "&amp;" : body[i] == '<' ? "&lt;" : body[i] == '>' ? "&gt;" : NULL;
        if (notes.markup && as) out_bytes(&words, (const uint8_t *)as, strlen(as));
        else out_byte(&words, body[i]);
    }
    if (words.bad) b.bad = true;
    else out_text_n(&b, words.p, words.len);
    out_free(&words);
    // A click anywhere on it is the action "default". Its words show only where a desktop draws it
    // as a button.
    BusArray actions = out_array(&b, 4u);
    out_text(&b, "default");
    out_text(&b, "Open garden");
    out_array_end(&b, actions);
    BusArray hints = out_array(&b, 8u);
    out_align(&b, 8u);
    out_text(&b, "desktop-entry");
    out_v_text(&b, "s", TILTH_APP_ID);
    if (tray.plain) {
        // Tilth's own mark, as (iiibiiay): width, height, row, alpha, bits, channels, RGBA.
        out_align(&b, 8u);
        out_text(&b, "image-data");
        out_type(&b, "(iiibiiay)");
        out_align(&b, 8u);
        out_u32(&b, tray.plain_w);
        out_u32(&b, tray.plain_h);
        out_u32(&b, tray.plain_w * 4u);
        out_bool(&b, true);
        out_u32(&b, 8u);
        out_u32(&b, 4u);
        BusArray bytes = out_array(&b, 1u);
        for (size_t i = 0u; i < (size_t)tray.plain_w * tray.plain_h * 4u; i += 4u) {
            const uint8_t *p = tray.plain + i;
            const uint8_t rgba[4] = { p[1], p[2], p[3], p[0] };
            out_bytes(&b, rgba, 4u);
        }
        out_array_end(&b, bytes);
    }
    out_array_end(&b, hints);
    out_u32(&b, (uint32_t)-1);
    notes.sent = bus_call(NOTES, NOTES_PATH, NOTES, "Notify", "susssasa{sv}i", &b);
    if (!notes.sent) return 0;
    notes.took = true;  // a desktop that only answers late has it
    bus_wait(note_answered, ANSWER_MS);
    return notes.took ? 1 : 0;
}

// ---- once a turn ----

void tray_hear(void) {
    bool was_up = bus_is_up();
    bus_hear();
    if (was_up && !bus_is_up()) set_there(false);
}
