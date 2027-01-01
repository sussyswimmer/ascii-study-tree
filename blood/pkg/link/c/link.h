// The bytes between Tilth and the program a browser starts: a Unix socket in Tilth's own folder on Linux and macOS, a named pipe on Windows. Either way it is this
// user's alone and on this computer alone. Nothing here waits but tilth_link_connect, for a second at most, and tilth_link_wait.
//
// Text is UTF-8 with its length, with no zero at its end. An error is minus the system's own number for it. One thread uses all of it.
#ifndef TILTH_LINK_H
#define TILTH_LINK_H

#include <stddef.h>
#include <stdint.h>

// Listens under `name`, or an error. Somebody else who listens there is an error too, and so is a socket's file left behind: the caller removes that first.
int64_t tilth_link_listen(const uint8_t *name, size_t len);
// The next one who connected, 0 when there is none, or an error.
int64_t tilth_link_accept(int64_t ear);
void tilth_link_deafen(int64_t ear);

// Connects to whoever listens under `name`, or an error.
int64_t tilth_link_connect(const uint8_t *name, size_t len);
// How many bytes came, 0 when there is nothing yet, -1 once the other side has gone and everything it sent was read.
int64_t tilth_link_read(int64_t end, uint8_t *into, size_t room);
// How many of the bytes were taken, which may be none for now, or -1 when the other side has gone.
int64_t tilth_link_write(int64_t end, const uint8_t *bytes, size_t len);
// What was written still arrives, if the other side reads.
void tilth_link_close(int64_t end);

// For the program a browser starts. Waits until there is something to do, and says what: 1 for standard input, 2 for `end`, and 4, only with `writing`, when `end`
// takes bytes again.
int32_t tilth_link_wait(int64_t end, int32_t writing);
// Standard input, as tilth_link_read. Only after tilth_link_wait said so.
int64_t tilth_link_input(uint8_t *into, size_t room);
// The process that started this one. 0 on Windows, where a shell stands between.
int64_t tilth_link_parent(void);

// Windows: the text that is the default value of this user's registry key `key`, which is made when it is not there. 0, or an error. Elsewhere always an error.
int64_t tilth_link_register(const uint8_t *key, size_t key_len, const uint8_t *value, size_t value_len);
// Windows: that value, as the bytes it needs. Written to `out` when they fit. An error when there is none.
int64_t tilth_link_registered(const uint8_t *key, size_t key_len, uint8_t *out, size_t room);

#endif
