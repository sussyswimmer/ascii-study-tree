#define _GNU_SOURCE
#include "link.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

// 0 stands for nobody, so a handle is one more than its descriptor.
static int fd_of(int64_t handle) { return (int)(handle - 1); }

static int64_t failed(int fd) {
    int why = errno;
    if (fd >= 0) close(fd);
    return -(int64_t)why;
}

// Not waiting, not handed to the programs Tilth starts, and no signal when the other side has gone.
static int prepare(int fd) {
    int flags = fcntl(fd, F_GETFL);
    if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0 || fcntl(fd, F_SETFD, FD_CLOEXEC) < 0) return -1;
#ifdef SO_NOSIGPIPE
    // A caller's socket has this from the one that listens. It is looked at first, because macOS sets nothing (EINVAL) on one whose other side has hung up.
    int on = 0;
    socklen_t size = sizeof on;
    if (getsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, &size) == 0 && on) return 0;
    on = 1;
    if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on) < 0) return -1;
#endif
    return 0;
}

static int address(struct sockaddr_un *at, const uint8_t *name, size_t len) {
    memset(at, 0, sizeof *at);
    at->sun_family = AF_UNIX;
    if (len == 0 || memchr(name, 0, len)) {
        errno = EINVAL;
        return -1;
    }
    if (len >= sizeof at->sun_path) {
        errno = ENAMETOOLONG;
        return -1;
    }
    memcpy(at->sun_path, name, len);
    return 0;
}

int64_t tilth_link_listen(const uint8_t *name, size_t len) {
    struct sockaddr_un at;
    if (address(&at, name, len) < 0) return failed(-1);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return failed(-1);
    // Linux gives the file what the socket has, so there is no moment when it is open to others; macOS only listens to chmod.
    if (prepare(fd) < 0) return failed(fd);
    (void)fchmod(fd, 0600);
    if (bind(fd, (struct sockaddr *)&at, sizeof at) < 0) return failed(fd);
    if (chmod(at.sun_path, 0600) < 0 || listen(fd, 8) < 0) return failed(fd);
    return (int64_t)fd + 1;
}

int64_t tilth_link_accept(int64_t ear) {
    for (;;) {
        int fd;
        do fd = accept(fd_of(ear), NULL, NULL);
        while (fd < 0 && errno == EINTR);
        if (fd < 0) return errno == EAGAIN || errno == EWOULDBLOCK || errno == ECONNABORTED ? 0 : failed(-1);
        if (prepare(fd) == 0) return (int64_t)fd + 1;
        if (errno != EINVAL) return failed(fd);
        // This one called and has gone. The next may still be there.
        close(fd);
    }
}

void tilth_link_deafen(int64_t ear) { close(fd_of(ear)); }

int64_t tilth_link_connect(const uint8_t *name, size_t len) {
    struct sockaddr_un at;
    if (address(&at, name, len) < 0) return failed(-1);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return failed(-1);
    // A socket of this computer takes a caller at once or says no, so this does not wait either.
    if (connect(fd, (struct sockaddr *)&at, sizeof at) < 0) return failed(fd);
    if (prepare(fd) < 0) return failed(fd);
    return (int64_t)fd + 1;
}

static int64_t take(int fd, uint8_t *into, size_t room) {
    ssize_t n;
    do n = read(fd, into, room);
    while (n < 0 && errno == EINTR);
    if (n > 0) return n;
    return n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) ? 0 : -1;
}

int64_t tilth_link_read(int64_t end, uint8_t *into, size_t room) { return take(fd_of(end), into, room); }

int64_t tilth_link_write(int64_t end, const uint8_t *bytes, size_t len) {
    ssize_t n;
    do n = send(fd_of(end), bytes, len, MSG_NOSIGNAL);
    while (n < 0 && errno == EINTR);
    if (n >= 0) return n;
    return errno == EAGAIN || errno == EWOULDBLOCK ? 0 : -1;
}

void tilth_link_close(int64_t end) { close(fd_of(end)); }

int32_t tilth_link_wait(int64_t end, int32_t writing) {
    struct pollfd on[2] = {
        {.fd = 0, .events = POLLIN},
        {.fd = fd_of(end), .events = (short)(POLLIN | (writing ? POLLOUT : 0))},
    };
    int n;
    do n = poll(on, 2, -1);
    while (n < 0 && errno == EINTR);
    // What cannot be watched is read, and the reading says that it is over.
    if (n < 0) return 3;
    int32_t what = 0;
    if (on[0].revents) what |= 1;
    if (on[1].revents & ~POLLOUT) what |= 2;
    if (on[1].revents & POLLOUT) what |= 4;
    return what;
}

int64_t tilth_link_input(uint8_t *into, size_t room) { return take(0, into, room); }

int64_t tilth_link_parent(void) { return getppid(); }

int64_t tilth_link_register(const uint8_t *key, size_t key_len, const uint8_t *value, size_t value_len) {
    (void)key, (void)key_len, (void)value, (void)value_len;
    return -(int64_t)ENOSYS;
}

int64_t tilth_link_registered(const uint8_t *key, size_t key_len, uint8_t *out, size_t room) {
    (void)key, (void)key_len, (void)out, (void)room;
    return -(int64_t)ENOSYS;
}
