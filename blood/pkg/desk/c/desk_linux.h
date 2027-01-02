// What the Linux files of desk.h share.
#ifndef TILTH_DESK_LINUX_H
#define TILTH_DESK_LINUX_H

#include "bus_linux.h"
#include "desk.h"

#include <xcb/xcb.h>

#define DESK_LOCAL __attribute__((visibility("hidden")))

// Puts an event in the queue that tilth_desk_next reads.
DESK_LOCAL void desk_push(int32_t kind, int32_t value);
// Watches a descriptor for tilth_desk_wait_fd.
DESK_LOCAL void desk_watch(int fd);
// Hears what the session bus has sent: the tray, its menu and notifications.
DESK_LOCAL void tray_hear(void);
// Connects to the session bus when Tilth is not on it. Returns whether it now is.
DESK_LOCAL bool desk_bus(void);
// On each new connection: asks the desktop whether it wants less motion, and to be told when that changes.
DESK_LOCAL void motion_meet(void);
// Takes a message of the bus that is about that. False when it is not.
DESK_LOCAL bool motion_hear(const BusMsg *m);
// The connection to the X server, or NULL with no server.
DESK_LOCAL xcb_connection_t *desk_x(void);
// The server's number for a name. It needs the connection.
DESK_LOCAL xcb_atom_t desk_atom(const char *name);

#endif
