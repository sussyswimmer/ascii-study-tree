// What the Linux files of desk.h share.
#ifndef TILTH_DESK_LINUX_H
#define TILTH_DESK_LINUX_H

#include "desk.h"

#define DESK_LOCAL __attribute__((visibility("hidden")))

// Puts an event in the queue that tilth_desk_next reads.
DESK_LOCAL void desk_push(int32_t kind, int32_t value);
// Watches a descriptor for tilth_desk_wait_fd.
DESK_LOCAL void desk_watch(int fd);
// Hears what the session bus has sent: the tray, its menu and notifications.
DESK_LOCAL void tray_hear(void);

#endif
