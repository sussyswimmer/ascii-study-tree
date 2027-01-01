// Checks tilth_desk_spare_keys of desk_linux.c with a window that stands in for Tilth's. No package builds this file.
// To run it, on a screen of its own (Xvfb will do, with no window manager: this plays one):
//   cc -std=c11 -Wall -Wextra -o <somewhere>/spare_test pkg/desk/c/spare_linux_test.c pkg/desk/c/{motion,tray,desk,bus}_linux.c -lxcb -lxcb-screensaver -lxcb-randr
//   dbus-run-session <somewhere>/spare_test
#define _GNU_SOURCE
#include "desk_linux.h"

#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

static int checks, failed;
#define CHECK(that) (checks++, (that) ? (void)0 : (void)(failed++, printf("line %d: %s\n", __LINE__, #that)))

// The window package's own connection and window.
static xcb_connection_t *c;
static xcb_screen_t *s;
static xcb_window_t window;

static xcb_keycode_t key_of(xcb_keysym_t sym) {
    const xcb_setup_t *all = xcb_get_setup(c);
    xcb_get_keyboard_mapping_reply_t *m = xcb_get_keyboard_mapping_reply(
        c, xcb_get_keyboard_mapping(c, all->min_keycode, (uint8_t)(all->max_keycode - all->min_keycode + 1)), NULL);
    xcb_keycode_t found = 0u;
    for (int i = 0; m && !found && i < xcb_get_keyboard_mapping_keysyms_length(m); i += m->keysyms_per_keycode)
        if (xcb_get_keyboard_mapping_keysyms(m)[i] == sym) found = (xcb_keycode_t)(all->min_keycode + i / m->keysyms_per_keycode);
    free(m);
    return found;
}

static void stroke(xcb_keysym_t sym) {
    xcb_key_press_event_t e = { .response_type = XCB_KEY_PRESS, .detail = key_of(sym), .root = s->root, .event = window, .same_screen = 1u };
    CHECK(e.detail != 0u);
    (void)xcb_send_event(c, 0u, window, XCB_EVENT_MASK_KEY_PRESS, (const char *)&e);
    e.response_type = XCB_KEY_RELEASE;
    (void)xcb_send_event(c, 0u, window, XCB_EVENT_MASK_KEY_RELEASE, (const char *)&e);
    free(xcb_get_input_focus_reply(c, xcb_get_input_focus(c), NULL));
}

// A turn of Tilth's loop. The keys reach it a moment after the server has them.
static int32_t turn(int32_t on) {
    usleep(20000);
    TilthEvent e;
    while (tilth_desk_next(&e)) CHECK(e.kind != TILTH_EVENT_HOTKEY);
    return tilth_desk_spare_keys(on);
}

static int own_presses(void) {
    int n = 0;
    for (xcb_generic_event_t *e; (e = xcb_poll_for_event(c)) != NULL; free(e))
        if ((e->response_type & 0x7fu) == XCB_KEY_PRESS) n++;
    return n;
}

int main(void) {
    c = xcb_connect(NULL, NULL);
    if (xcb_connection_has_error(c)) return 1;
    s = xcb_setup_roots_iterator(xcb_get_setup(c)).data;
    // With no window of Tilth's there is nothing to hear.
    CHECK(turn(1) == 0);

    window = xcb_generate_id(c);
    xcb_create_window(c, XCB_COPY_FROM_PARENT, window, s->root, 0, 0, 50u, 50u, 0u, XCB_WINDOW_CLASS_INPUT_OUTPUT, XCB_COPY_FROM_PARENT,
                      XCB_CW_EVENT_MASK, (const uint32_t[]){ XCB_EVENT_MASK_KEY_PRESS });
    uint32_t pid = (uint32_t)getpid();
    CHECK(desk_x() != NULL);
    xcb_change_property(c, XCB_PROP_MODE_REPLACE, window, desk_atom("_NET_WM_PID"), XCB_ATOM_CARDINAL, 32u, 1u, &pid);
    xcb_change_property(c, XCB_PROP_MODE_REPLACE, s->root, desk_atom("_NET_CLIENT_LIST"), XCB_ATOM_WINDOW, 32u, 1u, &window);
    xcb_map_window(c, window);
    stroke(0xff67u);
    CHECK(own_presses() == 1);

    // What came before it listened does not count.
    CHECK(turn(1) == 0);
    CHECK(turn(1) == 0);
    // The menu key, a modifier alone, a lock and Pause.
    static const xcb_keysym_t SPARE[] = { 0xff67u, 0xffe1u, 0xffe3u, 0xffe9u, 0xffebu, 0xffe5u, 0xff7fu, 0xff13u };
    for (size_t i = 0u; i < sizeof SPARE / sizeof *SPARE; i++) {
        stroke(SPARE[i]);
        CHECK(turn(1) == 1);
        CHECK(turn(1) == 0);
    }
    // Keys that the window package tells of: a letter, Enter, Space, Tab, Escape, Backspace, Left, Insert, Delete, F5 and F12.
    static const xcb_keysym_t KNOWN[] = { 'a', 0xff0du, ' ', 0xff09u, 0xff1bu, 0xff08u, 0xff51u, 0xff63u, 0xffffu, 0xffc2u, 0xffc9u };
    for (size_t i = 0u; i < sizeof KNOWN / sizeof *KNOWN; i++) stroke(KNOWN[i]);
    CHECK(turn(1) == 0);
    // The window package has had every one of them as well.
    CHECK(own_presses() == (int)(sizeof SPARE / sizeof *SPARE + sizeof KNOWN / sizeof *KNOWN));

    // No longer listening, it hears nothing, and the next time begins afresh.
    stroke(0xff67u);
    CHECK(turn(0) == 0);
    stroke(0xff67u);
    CHECK(turn(1) == 0);
    stroke(0xff67u);
    stroke(0xff67u);
    CHECK(turn(1) == 2);
    printf("%d checks, %d failed\n", checks, failed);
    return failed != 0;
}
