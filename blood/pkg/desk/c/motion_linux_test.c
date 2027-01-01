// Checks motion_linux.c against a desktop that it plays itself: a portal on the session bus, and a settings manager on the X server. No package builds this file.
// To run it, on a screen of its own (Xvfb will do):
//   cc -std=c11 -Wall -Wextra -o <somewhere>/motion_test pkg/desk/c/motion_linux_test.c pkg/desk/c/{motion,tray,desk,bus}_linux.c -lxcb -lxcb-screensaver -lxcb-randr
//   dbus-run-session <somewhere>/motion_test
// "motion_test portal" and "motion_test manager" play one of the two for a Tilth that runs: each line "0" or "1" on standard input is what animations are set to.
#define _GNU_SOURCE
#include "desk_linux.h"

#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#define SETTINGS "org.freedesktop.portal.Settings"
#define SPACE "org.gnome.desktop.interface"

static int checks, failed;
#define CHECK(that) (checks++, (that) ? (void)0 : (void)(failed++, printf("line %d: %s\n", __LINE__, #that)))

static bool on = true;

static void value(BusOut *b) {
    out_type(b, "v");
    out_v_u32(b, "b", on ? 1u : 0u);
}

static void asked(const BusMsg *m) {
    if (m->type != BUS_CALL) return;
    BusIn in = m->body;
    bool known = !strcmp(m->member, "Read") && !strcmp(in_text(&in), SPACE) && !strcmp(in_text(&in), "enable-animations");
    if (!known) {
        bus_refuse(m, "org.freedesktop.portal.Error.NotFound", "Requested setting not found");
        return;
    }
    BusOut b = { 0 };
    value(&b);
    bus_reply(m, "v", &b);
}

static void tell_portal(void) {
    BusOut b = { 0 };
    out_text(&b, SPACE);
    out_text(&b, "enable-animations");
    out_v_u32(&b, "b", on ? 1u : 0u);
    bus_signal("/org/freedesktop/portal/desktop", SETTINGS, "SettingChanged", "ssv", &b);
}

static xcb_window_t manager;

// Two settings of other kinds stand before the one that is looked for. The byte order is this computer's.
static void tell_manager(void) {
    xcb_connection_t *c = desk_x();
    uint8_t p[256] = { 0 };
    size_t n = 8u;
#define PUT(v, t) (*(t *)(void *)(p + n) = (t)(v), n += sizeof(t))
#define NAME(s) (memcpy(p + n, s, strlen(s)), n += (strlen(s) + 3u) & ~(size_t)3u)
#define HEAD(kind, s) (PUT(kind, uint8_t), PUT(0, uint8_t), PUT(strlen(s), uint16_t), NAME(s), PUT(1, uint32_t))
    PUT(3, uint32_t);
    HEAD(1, "Net/ThemeName");
    PUT(7, uint32_t);
    NAME("Adwaita");
    HEAD(2, "Gtk/Ink");
    n += 8u;
    HEAD(0, "Gtk/EnableAnimations");
    PUT(on ? 1 : 0, uint32_t);
    xcb_atom_t kept = desk_atom("_XSETTINGS_SETTINGS");
    xcb_change_property(c, XCB_PROP_MODE_REPLACE, manager, kept, kept, 8u, (uint32_t)n, p);
    xcb_flush(c);
}

static void play(bool portal, FILE *in) {
    if (portal) {
        if (!bus_up(asked)) exit(1);
        BusOut b = { 0 };
        out_text(&b, "org.freedesktop.portal.Desktop");
        out_u32(&b, 0u);
        (void)bus_call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName", "su", &b);
    } else {
        xcb_connection_t *c = desk_x();
        if (!c) exit(1);
        manager = xcb_generate_id(c);
        xcb_screen_t *s = xcb_setup_roots_iterator(xcb_get_setup(c)).data;
        xcb_create_window(c, 0u, manager, s->root, 0, 0, 1u, 1u, 0u, XCB_WINDOW_CLASS_INPUT_ONLY, XCB_COPY_FROM_PARENT, 0u, NULL);
        xcb_set_selection_owner(c, manager, desk_atom("_XSETTINGS_S0"), XCB_CURRENT_TIME);
        tell_manager();
    }
    int fd = fileno(in);
    for (;;) {
        fd_set can;
        FD_ZERO(&can);
        FD_SET(fd, &can);
        if (portal) FD_SET(bus_fd(), &can);
        if (select((fd > bus_fd() ? fd : bus_fd()) + 1, &can, NULL, NULL, NULL) < 0) exit(1);
        if (portal) bus_hear();
        char c;
        if (!FD_ISSET(fd, &can)) continue;
        if (read(fd, &c, 1u) != 1) exit(0);
        if (c != '0' && c != '1') continue;
        on = c == '1';
        if (portal) tell_portal();
        else tell_manager();
    }
}

// Starts one in a process of its own. What is written to `*to` is what it hears.
static pid_t start(bool portal, int *to) {
    int pipe_of[2];
    if (pipe(pipe_of) != 0) exit(1);
    pid_t pid = fork();
    if (pid == 0) {
        close(pipe_of[1]);
        play(portal, fdopen(pipe_of[0], "r"));
    }
    close(pipe_of[0]);
    *to = pipe_of[1];
    usleep(300000);
    return pid;
}

static void stop(pid_t pid) {
    (void)kill(pid, SIGTERM);
    (void)waitpid(pid, NULL, 0);
}

static bool becomes(int32_t want) {
    for (int i = 0; i < 300; i++, usleep(10000)) {
        TilthEvent e;
        while (tilth_desk_next(&e)) {}
        if (tilth_desk_reduced_motion() == want) return true;
    }
    return false;
}

// Each part runs in a process of its own, because Tilth asks the portal once.
static void apart(void (*part)(void)) {
    fflush(stdout);
    pid_t pid = fork();
    if (pid == 0) {
        checks = failed = 0;
        part();
        printf("%d checks, %d failed\n", checks, failed);
        fflush(stdout);
        _exit(failed != 0);
    }
    int how = 0;
    (void)waitpid(pid, &how, 0);
    CHECK(WIFEXITED(how) && WEXITSTATUS(how) == 0);
}

static void with_nobody(void) { CHECK(tilth_desk_reduced_motion() == 0); }

static void with_a_manager(void) {
    int to;
    pid_t pid = start(false, &to);
    CHECK(tilth_desk_reduced_motion() == 0);
    CHECK(write(to, "0", 1u) == 1 && becomes(1));
    CHECK(write(to, "1", 1u) == 1 && becomes(0));
    CHECK(write(to, "0", 1u) == 1 && becomes(1));
    // A manager that is gone wants nothing.
    stop(pid);
    CHECK(becomes(0));
}

static void with_a_portal(void) {
    int to, other;
    pid_t manager_pid = start(false, &other), pid = start(true, &to);
    CHECK(write(to, "0", 1u) == 1);
    usleep(200000);
    // The first answer is right: an opening is over before a later one would come.
    CHECK(tilth_desk_reduced_motion() == 1);
    CHECK(write(to, "1", 1u) == 1 && becomes(0));
    // The portal's word goes before the manager's.
    CHECK(write(other, "0", 1u) == 1);
    usleep(2300000);
    CHECK(tilth_desk_reduced_motion() == 0);
    CHECK(write(to, "0", 1u) == 1 && becomes(1));
    stop(pid);
    stop(manager_pid);
}

int main(int argc, char **argv) {
    if (argc > 1) play(!strcmp(argv[1], "portal"), stdin);
    apart(with_nobody);
    apart(with_a_manager);
    apart(with_a_portal);
    printf("%s\n", failed ? "failed" : "all is well");
    return failed != 0;
}
