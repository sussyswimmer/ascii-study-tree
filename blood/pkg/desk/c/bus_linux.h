// A small D-Bus client for the session bus, over its unix socket: enough to own a tray icon, its
// menu and notifications, so Tilth needs no D-Bus library to build or to run.
#ifndef TILTH_BUS_LINUX_H
#define TILTH_BUS_LINUX_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define BUS_LOCAL __attribute__((visibility("hidden")))

// What is written, in the bus's own layout. A failed allocation marks it bad and it is not sent.
typedef struct BusOut {
    uint8_t *p;
    size_t len, room;
    bool bad;
} BusOut;

typedef struct BusArray {
    size_t count_at, from;
} BusArray;

BUS_LOCAL void out_free(BusOut *b);
BUS_LOCAL void out_align(BusOut *b, size_t n);
BUS_LOCAL void out_byte(BusOut *b, uint8_t v);
BUS_LOCAL void out_u32(BusOut *b, uint32_t v);
BUS_LOCAL void out_bool(BusOut *b, bool v);
BUS_LOCAL void out_text(BusOut *b, const char *s);  // a string or an object path
BUS_LOCAL void out_text_n(BusOut *b, const uint8_t *s, size_t n);
BUS_LOCAL void out_type(BusOut *b, const char *s);  // a signature
BUS_LOCAL void out_bytes(BusOut *b, const uint8_t *p, size_t n);
BUS_LOCAL BusArray out_array(BusOut *b, size_t align);
BUS_LOCAL void out_array_end(BusOut *b, BusArray a);
// A variant of one plain value.
BUS_LOCAL void out_v_text(BusOut *b, const char *type, const char *s);
BUS_LOCAL void out_v_text_n(BusOut *b, const uint8_t *s, size_t n);
BUS_LOCAL void out_v_u32(BusOut *b, const char *type, uint32_t v);

// What is read, checked against its end at every step. Past a fault every read gives 0 or "".
typedef struct BusIn {
    const uint8_t *p;
    size_t len, at;
    bool swap, bad;
} BusIn;

BUS_LOCAL void in_align(BusIn *r, size_t n);
BUS_LOCAL uint8_t in_byte(BusIn *r);
BUS_LOCAL uint32_t in_u32(BusIn *r);
BUS_LOCAL const char *in_text(BusIn *r);
BUS_LOCAL const char *in_type(BusIn *r);
// The end of an array whose parts are aligned to `align`, with the reading at its first part.
BUS_LOCAL size_t in_array(BusIn *r, size_t align);
// Passes over one value of the first type in `type`. Returns what is left of the type.
BUS_LOCAL const char *in_skip(BusIn *r, const char *type, int depth);

enum { BUS_CALL = 1, BUS_REPLY = 2, BUS_ERROR = 3, BUS_SIGNAL = 4 };

typedef struct BusMsg {
    uint8_t type;
    bool wants_reply;
    uint32_t serial, reply_to;
    // "" where the message has none.
    const char *path, *iface, *member, *error, *sender, *body_type;
    BusIn body;
} BusMsg;

// Every message that is no answer to a waiting call comes here.
typedef void (*BusHear)(const BusMsg *m);

// Connects when it is not connected. Returns whether it now is.
BUS_LOCAL bool bus_up(BusHear hear);
BUS_LOCAL bool bus_is_up(void);
BUS_LOCAL int bus_fd(void);
// This connection's own name on the bus.
BUS_LOCAL const char *bus_name(void);
BUS_LOCAL void bus_close(void);

// Sends a call and lets go of `body`. Returns its serial, or 0 when it could not be sent.
BUS_LOCAL uint32_t bus_call(const char *to, const char *path, const char *iface, const char *member,
                            const char *type, BusOut *body);
BUS_LOCAL void bus_reply(const BusMsg *to, const char *type, BusOut *body);
BUS_LOCAL void bus_refuse(const BusMsg *to, const char *error, const char *text);
BUS_LOCAL void bus_signal(const char *path, const char *iface, const char *member, const char *type,
                          BusOut *body);
// Hears everything that has come in. Never waits.
BUS_LOCAL void bus_hear(void);
// Hears messages until `done()` or until `ms` have passed.
BUS_LOCAL void bus_wait(bool (*done)(void), int ms);

#endif
