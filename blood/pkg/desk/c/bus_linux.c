// The session bus over its socket (bus_linux.h). Messages are little-endian going out and either way
// coming in. One connection, one thread.
#define _GNU_SOURCE
#include "bus_linux.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

// A message longer than this is not for Tilth, and the connection is given up.
#define LONGEST (4u << 20)
// How long a send may wait for room, and the greeting for its answers.
#define PATIENCE_MS 1000

// ---- writing ----

void out_free(BusOut *b) {
    free(b->p);
    *b = (BusOut){ 0 };
}

static bool out_room(BusOut *b, size_t more) {
    if (b->bad || more > LONGEST || b->len > LONGEST) {
        b->bad = true;
        return false;
    }
    if (b->len + more <= b->room) return true;
    size_t room = b->room ? b->room : 256u;
    while (room < b->len + more) room *= 2u;
    uint8_t *p = realloc(b->p, room);
    if (!p) {
        b->bad = true;
        return false;
    }
    b->p = p;
    b->room = room;
    return true;
}

void out_bytes(BusOut *b, const uint8_t *p, size_t n) {
    if (n == 0u || !out_room(b, n)) return;
    memcpy(b->p + b->len, p, n);
    b->len += n;
}

void out_byte(BusOut *b, uint8_t v) { out_bytes(b, &v, 1u); }

void out_align(BusOut *b, size_t n) {
    while (!b->bad && b->len % n != 0u) out_byte(b, 0u);
}

static void put_u32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}

void out_u32(BusOut *b, uint32_t v) {
    uint8_t four[4];
    put_u32(four, v);
    out_align(b, 4u);
    out_bytes(b, four, 4u);
}

void out_bool(BusOut *b, bool v) { out_u32(b, v ? 1u : 0u); }

void out_text_n(BusOut *b, const uint8_t *s, size_t n) {
    // The bus takes no 0 inside a string.
    const uint8_t *cut = n ? memchr(s, 0, n) : NULL;
    if (cut) n = (size_t)(cut - s);
    out_u32(b, (uint32_t)n);
    out_bytes(b, s, n);
    out_byte(b, 0u);
}

void out_text(BusOut *b, const char *s) { out_text_n(b, (const uint8_t *)s, strlen(s)); }

void out_type(BusOut *b, const char *s) {
    size_t n = strlen(s);
    out_byte(b, (uint8_t)n);
    out_bytes(b, (const uint8_t *)s, n + 1u);
}

BusArray out_array(BusOut *b, size_t align) {
    out_u32(b, 0u);
    BusArray a = { .count_at = b->len - 4u };
    out_align(b, align);
    a.from = b->len;
    return a;
}

void out_array_end(BusOut *b, BusArray a) {
    if (!b->bad) put_u32(b->p + a.count_at, (uint32_t)(b->len - a.from));
}

void out_v_text(BusOut *b, const char *type, const char *s) {
    out_type(b, type);
    out_text(b, s);
}

void out_v_text_n(BusOut *b, const uint8_t *s, size_t n) {
    out_type(b, "s");
    out_text_n(b, s, n);
}

void out_v_u32(BusOut *b, const char *type, uint32_t v) {
    out_type(b, type);
    out_u32(b, v);
}

// ---- reading ----

void in_align(BusIn *r, size_t n) {
    size_t at = (r->at + n - 1u) / n * n;
    if (at > r->len) r->bad = true;
    else r->at = at;
}

static bool in_has(BusIn *r, size_t n) {
    if (r->bad || n > r->len - r->at) {
        r->bad = true;
        return false;
    }
    return true;
}

uint8_t in_byte(BusIn *r) { return in_has(r, 1u) ? r->p[r->at++] : 0u; }

static uint32_t get_u32(const uint8_t *p, bool swap) {
    if (swap) return (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | p[3];
    return (uint32_t)p[3] << 24 | (uint32_t)p[2] << 16 | (uint32_t)p[1] << 8 | p[0];
}

uint32_t in_u32(BusIn *r) {
    in_align(r, 4u);
    if (!in_has(r, 4u)) return 0u;
    uint32_t v = get_u32(r->p + r->at, r->swap);
    r->at += 4u;
    return v;
}

static const char *in_chars(BusIn *r, size_t n) {
    if (n == SIZE_MAX || !in_has(r, n + 1u) || r->p[r->at + n] != 0u || memchr(r->p + r->at, 0, n)) {
        r->bad = true;
        return "";
    }
    const char *s = (const char *)r->p + r->at;
    r->at += n + 1u;
    return s;
}

const char *in_text(BusIn *r) { return in_chars(r, in_u32(r)); }

const char *in_type(BusIn *r) { return in_chars(r, in_byte(r)); }

size_t in_array(BusIn *r, size_t align) {
    size_t n = in_u32(r);
    in_align(r, align);
    if (!in_has(r, n)) return r->at;
    return r->at + n;
}

static size_t align_of(char c) {
    switch (c) {
    case 'y': case 'g': case 'v': return 1u;
    case 'n': case 'q': return 2u;
    case 'x': case 't': case 'd': case '(': case '{': return 8u;
    default: return 4u;
    }
}

// Passes over one whole type in a signature.
static const char *type_end(const char *t, int depth) {
    if (depth > 32 || !*t) return "";
    if (*t == 'a') return type_end(t + 1, depth + 1);
    if (*t == '(' || *t == '{') {
        char close = *t == '(' ? ')' : '}';
        t++;
        while (*t && *t != close) t = type_end(t, depth + 1);
        return *t ? t + 1 : "";
    }
    return t + 1;
}

const char *in_skip(BusIn *r, const char *t, int depth) {
    if (depth > 32 || !*t) {
        r->bad = true;
        return "";
    }
    const char *after = type_end(t, depth);
    switch (*t) {
    case 'y': (void)in_byte(r); break;
    case 'n': case 'q':
        in_align(r, 2u);
        if (in_has(r, 2u)) r->at += 2u;
        break;
    case 'x': case 't': case 'd':
        in_align(r, 8u);
        if (in_has(r, 8u)) r->at += 8u;
        break;
    case 's': case 'o': (void)in_text(r); break;
    case 'g': (void)in_type(r); break;
    case 'v': {
        const char *inner = in_type(r);
        (void)in_skip(r, inner, depth + 1);
        break;
    }
    case 'a': {
        size_t end = in_array(r, align_of(t[1]));
        if (!r->bad) r->at = end;
        break;
    }
    case '(': case '{': {
        in_align(r, 8u);
        const char *part = t + 1;
        while (!r->bad && *part && *part != ')' && *part != '}') part = in_skip(r, part, depth + 1);
        break;
    }
    default: (void)in_u32(r); break;
    }
    return after;
}

// ---- the connection ----

static struct {
    int fd;
    bool up;
    uint32_t serial;
    uint8_t *in;
    size_t in_len, in_room;
    BusHear hear;
    uint32_t hello;
    char name[256];
} bus = { .fd = -1 };

bool bus_is_up(void) { return bus.up; }
int bus_fd(void) { return bus.up ? bus.fd : -1; }
const char *bus_name(void) { return bus.name; }

void bus_close(void) {
    if (bus.fd >= 0) close(bus.fd);
    free(bus.in);
    bus.fd = -1;
    bus.up = false;
    bus.in = NULL;
    bus.in_len = bus.in_room = 0u;
    bus.name[0] = 0;
}

static int64_t now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

// Waits until the socket can be read or written. False when the time is up.
static bool ready(short what, int64_t until) {
    for (;;) {
        int64_t left = until - now_ms();
        if (left < 0) left = 0;
        struct pollfd p = { .fd = bus.fd, .events = what };
        int n = poll(&p, 1, (int)left);
        if (n > 0) return true;
        if (n == 0 || errno != EINTR) return false;
    }
}

static bool send_all(const uint8_t *p, size_t n) {
    int64_t until = now_ms() + PATIENCE_MS;
    while (n > 0u) {
        ssize_t sent = send(bus.fd, p, n, MSG_NOSIGNAL);
        if (sent > 0) {
            p += sent;
            n -= (size_t)sent;
        } else if (sent < 0 && errno == EINTR) {
            continue;
        } else if (sent < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            if (!ready(POLLOUT, until)) return false;
        } else {
            return false;
        }
    }
    return true;
}

static uint32_t send_msg(uint8_t type, bool no_reply, uint32_t reply_to, const char *to, const char *path,
                         const char *iface, const char *member, const char *error, const char *body_type,
                         BusOut *body) {
    BusOut none = { 0 };
    if (!body) body = &none;
    BusOut h = { 0 };
    uint32_t serial = 0u;
    if (bus.fd >= 0 && !body->bad) {
        if (++bus.serial == 0u) bus.serial = 1u;
        out_byte(&h, 'l');
        out_byte(&h, type);
        out_byte(&h, no_reply ? 1u : 0u);
        out_byte(&h, 1u);
        out_u32(&h, (uint32_t)body->len);
        out_u32(&h, bus.serial);
        BusArray fields = out_array(&h, 8u);
        const struct { uint8_t code; const char *type, *text; } parts[] = {
            { 1u, "o", path }, { 2u, "s", iface }, { 3u, "s", member }, { 4u, "s", error }, { 6u, "s", to },
        };
        for (size_t i = 0u; i < sizeof parts / sizeof *parts; i++) {
            if (!parts[i].text) continue;
            out_align(&h, 8u);
            out_byte(&h, parts[i].code);
            out_v_text(&h, parts[i].type, parts[i].text);
        }
        if (reply_to) {
            out_align(&h, 8u);
            out_byte(&h, 5u);
            out_v_u32(&h, "u", reply_to);
        }
        if (body_type && *body_type) {
            out_align(&h, 8u);
            out_byte(&h, 8u);
            out_type(&h, "g");
            out_type(&h, body_type);
        }
        out_array_end(&h, fields);
        out_align(&h, 8u);
        out_bytes(&h, body->p, body->len);
        if (!h.bad) {
            if (send_all(h.p, h.len)) serial = bus.serial;
            else bus_close();
        }
    }
    out_free(&h);
    out_free(body);
    return serial;
}

uint32_t bus_call(const char *to, const char *path, const char *iface, const char *member, const char *type,
                  BusOut *body) {
    return send_msg(BUS_CALL, false, 0u, to, path, iface, member, NULL, type, body);
}

void bus_reply(const BusMsg *to, const char *type, BusOut *body) {
    if (to->wants_reply) (void)send_msg(BUS_REPLY, true, to->serial, to->sender, NULL, NULL, NULL, NULL, type, body);
    else if (body) out_free(body);
}

void bus_refuse(const BusMsg *to, const char *error, const char *text) {
    if (!to->wants_reply) return;
    BusOut b = { 0 };
    out_text(&b, text);
    (void)send_msg(BUS_ERROR, true, to->serial, to->sender, NULL, NULL, NULL, error, "s", &b);
}

void bus_signal(const char *path, const char *iface, const char *member, const char *type, BusOut *body) {
    (void)send_msg(BUS_SIGNAL, true, 0u, NULL, path, iface, member, NULL, type, body);
}

static size_t up8(size_t n) { return (n + 7u) & ~(size_t)7u; }

// The length of the first message that came in, 0 when it is not all here, SIZE_MAX when it is none.
static size_t first_len(void) {
    if (bus.in_len < 16u) return 0u;
    if ((bus.in[0] != 'l' && bus.in[0] != 'B') || bus.in[3] != 1u) return SIZE_MAX;
    bool swap = bus.in[0] == 'B';
    size_t body = get_u32(bus.in + 4, swap), fields = get_u32(bus.in + 12, swap);
    if (body > LONGEST || fields > LONGEST) return SIZE_MAX;
    size_t all = up8(16u + fields) + body;
    return all > bus.in_len ? 0u : all;
}

static bool read_msg(const uint8_t *p, size_t len, BusMsg *m) {
    BusIn r = { .p = p, .len = len, .swap = p[0] == 'B', .at = 4u };
    *m = (BusMsg){ .type = p[1], .wants_reply = p[1] == BUS_CALL && !(p[2] & 1u), .path = "", .iface = "",
                   .member = "", .error = "", .sender = "", .body_type = "" };
    size_t body = in_u32(&r);
    m->serial = in_u32(&r);
    size_t end = in_array(&r, 8u);
    while (!r.bad && r.at < end) {
        in_align(&r, 8u);
        uint8_t code = in_byte(&r);
        const char *t = in_type(&r);
        bool text = !strcmp(t, "s") || !strcmp(t, "o");
        if (code == 5u && !strcmp(t, "u")) m->reply_to = in_u32(&r);
        else if (code == 8u && !strcmp(t, "g")) m->body_type = in_type(&r);
        else if (text && code >= 1u && code <= 7u) {
            const char *s = in_text(&r);
            if (code == 1u) m->path = s;
            if (code == 2u) m->iface = s;
            if (code == 3u) m->member = s;
            if (code == 4u) m->error = s;
            if (code == 7u) m->sender = s;
        } else (void)in_skip(&r, t, 0);
    }
    if (r.bad) return false;
    m->body = (BusIn){ .p = p + (len - body), .len = body, .swap = r.swap };
    return true;
}

// Takes in what the socket has. False when the other side is gone.
static bool take_in(void) {
    for (;;) {
        if (bus.in_room - bus.in_len < 4096u) {
            size_t room = bus.in_room ? bus.in_room * 2u : 16384u;
            uint8_t *p = room > 2u * LONGEST ? NULL : realloc(bus.in, room);
            if (!p) return false;
            bus.in = p;
            bus.in_room = room;
        }
        ssize_t n = recv(bus.fd, bus.in + bus.in_len, bus.in_room - bus.in_len, 0);
        if (n > 0) bus.in_len += (size_t)n;
        else if (n < 0 && errno == EINTR) continue;
        else return n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK);
    }
}

void bus_hear(void) {
    if (bus.fd < 0) return;
    bool alive = take_in();
    for (;;) {
        size_t len = bus.fd < 0 ? 0u : first_len();
        if (len == 0u) break;
        // The message is read from a copy, because hearing it may send, and a failed send closes the bus.
        uint8_t *one = len == SIZE_MAX ? NULL : malloc(len);
        if (!one) {
            alive = false;
            break;
        }
        memcpy(one, bus.in, len);
        bus.in_len -= len;
        memmove(bus.in, bus.in + len, bus.in_len);
        BusMsg m;
        if (read_msg(one, len, &m)) {
            if (bus.hello && m.reply_to == bus.hello) {
                bus.hello = 0u;
                if (m.type == BUS_REPLY) {
                    snprintf(bus.name, sizeof bus.name, "%s", in_text(&m.body));
                    bus.up = true;
                }
            } else if (bus.hear) {
                bus.hear(&m);
            }
        }
        free(one);
    }
    if (!alive) bus_close();
}

void bus_wait(bool (*done)(void), int ms) {
    int64_t until = now_ms() + ms;
    while (bus.fd >= 0 && !done()) {
        if (!ready(POLLIN, until)) return;
        bus_hear();
    }
}

static int dial(const char *name, size_t len, bool abstract) {
    struct sockaddr_un at = { .sun_family = AF_UNIX };
    size_t from = abstract ? 1u : 0u;
    if (len == 0u || len + from >= sizeof at.sun_path) return -1;
    memcpy(at.sun_path + from, name, len);
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    socklen_t size = (socklen_t)(offsetof(struct sockaddr_un, sun_path) + from + len + (abstract ? 0u : 1u));
    if (connect(fd, (struct sockaddr *)&at, size) != 0) {
        close(fd);
        return -1;
    }
    (void)fcntl(fd, F_SETFL, O_NONBLOCK);
    return fd;
}

static int hex(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

// Dials the first of the addresses that answers: "unix:path=/run/user/1000/bus,guid=...;...".
static int dial_any(const char *list) {
    while (*list) {
        size_t n = strcspn(list, ";");
        const char *at = list, *end = list + n;
        list = *end ? end + 1 : end;
        if (strncmp(at, "unix:", 5u) != 0) continue;
        at += 5;
        while (at < end) {
            size_t part = strcspn(at, ",;");
            bool path = !strncmp(at, "path=", 5u), abstract = !strncmp(at, "abstract=", 9u);
            if (path || abstract) {
                char name[128];
                size_t len = 0u;
                for (const char *c = at + (path ? 5 : 9); c < at + part && len < sizeof name; c++) {
                    bool escaped = *c == '%' && c + 2 < at + part && hex(c[1]) >= 0 && hex(c[2]) >= 0;
                    name[len++] = escaped ? (char)(hex(c[1]) * 16 + hex(c[2])) : *c;
                    if (escaped) c += 2;
                }
                int fd = dial(name, len, abstract);
                if (fd >= 0) return fd;
            }
            at += part + 1u;
        }
    }
    return -1;
}

static bool greeted(void) { return bus.up || bus.hello == 0u; }

// Reads one line of the greeting into `line`.
static bool greeting(char *line, size_t room, int64_t until) {
    size_t n = 0u;
    while (n + 1u < room) {
        ssize_t got = recv(bus.fd, line + n, 1u, 0);
        if (got == 1) {
            if (line[n++] == '\n') {
                line[n] = 0;
                return true;
            }
        } else if (got == 0 || (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) {
            return false;
        } else if (!ready(POLLIN, until)) {
            return false;
        }
    }
    return false;
}

bool bus_up(BusHear hear) {
    if (bus.up) return true;
    bus_close();
    bus.hear = hear;
    const char *list = getenv("DBUS_SESSION_BUS_ADDRESS");
    if (list && *list) {
        bus.fd = dial_any(list);
    } else {
        char path[128];
        const char *run = getenv("XDG_RUNTIME_DIR");
        if (run && *run == '/') snprintf(path, sizeof path, "%s/bus", run);
        else snprintf(path, sizeof path, "/run/user/%u/bus", (unsigned)getuid());
        bus.fd = dial(path, strlen(path), false);
    }
    if (bus.fd < 0) return false;
    // The user's id in digits, each digit in hex.
    char id[16], say[64], line[256];
    snprintf(id, sizeof id, "%u", (unsigned)geteuid());
    size_t n = (size_t)snprintf(say, sizeof say, "%cAUTH EXTERNAL ", 0);
    for (const char *c = id; *c; c++) n += (size_t)snprintf(say + n, sizeof say - n, "%02x", (unsigned)*c);
    n += (size_t)snprintf(say + n, sizeof say - n, "\r\n");
    bool ok = send_all((const uint8_t *)say, n) && greeting(line, sizeof line, now_ms() + PATIENCE_MS) &&
              !strncmp(line, "OK ", 3u) && send_all((const uint8_t *)"BEGIN\r\n", 7u);
    if (ok) {
        bus.hello = bus_call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "Hello", NULL,
                             NULL);
        bus_wait(greeted, PATIENCE_MS);
    }
    if (!bus.up) bus_close();
    return bus.up;
}
