// desk.h on Windows. Every function answers "not available" until this file is filled in.
#include "desk.h"

// The app in front.

int32_t tilth_desk_front(TilthFront *out, uint8_t *app, size_t app_room, uint8_t *title, size_t title_room) {
    (void)app;
    (void)app_room;
    (void)title;
    (void)title_room;
    *out = (TilthFront){ .pid = -1 };
    return -1;
}

int64_t tilth_desk_idle_ms(void) { return -1; }

int32_t tilth_desk_forward(int64_t pid) {
    (void)pid;
    return 0;
}

// Screens.

size_t tilth_desk_screens(TilthScreen *out, size_t room) {
    (void)out;
    (void)room;
    return 0;
}

int32_t tilth_desk_pointer(double *x, double *y) {
    *x = 0;
    *y = 0;
    return 0;
}

// Hotkeys.

int32_t tilth_desk_hotkey_hold(int32_t id, uint32_t mods, uint32_t key, int32_t place) {
    (void)id;
    (void)mods;
    (void)key;
    (void)place;
    return TILTH_NO_KEYS;
}

void tilth_desk_hotkey_release(uint32_t mods, uint32_t key, int32_t place) {
    (void)mods;
    (void)key;
    (void)place;
}

size_t tilth_desk_key_types(uint32_t mods, uint32_t key, int32_t place, uint8_t *out, size_t room) {
    (void)mods;
    (void)key;
    (void)place;
    (void)out;
    (void)room;
    return 0;
}

uint32_t tilth_desk_key_at(int32_t place) {
    (void)place;
    return 0;
}

// What has happened.

int32_t tilth_desk_next(TilthEvent *out) {
    *out = (TilthEvent){ 0 };
    return 0;
}

int32_t tilth_desk_wait_fd(void) { return -1; }

// The tray icon.

int32_t tilth_desk_tray_show(const uint8_t *rgba, size_t len, uint32_t w, uint32_t h, uint32_t flags) {
    (void)rgba;
    (void)len;
    (void)w;
    (void)h;
    (void)flags;
    return 0;
}

void tilth_desk_tray_tip(const uint8_t *text, size_t len) {
    (void)text;
    (void)len;
}

void tilth_desk_tray_menu_begin(void) {}

void tilth_desk_tray_menu_line(int32_t id, uint32_t flags, const uint8_t *text, size_t len) {
    (void)id;
    (void)flags;
    (void)text;
    (void)len;
}

void tilth_desk_tray_menu_end(void) {}

void tilth_desk_tray_hide(void) {}

// Notifications.

int32_t tilth_desk_notify(const uint8_t *title, size_t title_len, const uint8_t *body, size_t body_len) {
    (void)title;
    (void)title_len;
    (void)body;
    (void)body_len;
    return 0;
}

// Launch at login.

int32_t tilth_desk_login(const uint8_t *exe, size_t exe_len) {
    (void)exe;
    (void)exe_len;
    return TILTH_LOGIN_OFF;
}

int32_t tilth_desk_set_login(int32_t on, const uint8_t *exe, size_t exe_len) {
    (void)on;
    (void)exe;
    (void)exe_len;
    return 0;
}

// One copy.

int32_t tilth_desk_first(const uint8_t *dir, size_t dir_len) {
    (void)dir;
    (void)dir_len;
    return -1;
}

int32_t tilth_desk_ask_first(const uint8_t *dir, size_t dir_len) {
    (void)dir;
    (void)dir_len;
    return 0;
}

// Apps, folders and this program.

size_t tilth_desk_running(uint8_t *out, size_t room) {
    (void)out;
    (void)room;
    return 0;
}

size_t tilth_desk_installed(uint8_t *out, size_t room) {
    (void)out;
    (void)room;
    return 0;
}

size_t tilth_desk_folder(int32_t which, uint8_t *out, size_t room) {
    (void)which;
    (void)out;
    (void)room;
    return 0;
}

size_t tilth_desk_exe(uint8_t *out, size_t room) {
    (void)out;
    (void)room;
    return 0;
}

int64_t tilth_desk_pid(void) { return -1; }

// What only a Mac asks for.

int32_t tilth_desk_titles(void) { return TILTH_TITLES_ALWAYS; }

int32_t tilth_desk_ask_titles(void) { return 0; }

int32_t tilth_desk_os_version(void) { return 0; }

void tilth_desk_stay_awake(int32_t on) { (void)on; }

void tilth_desk_dock(int32_t shown) { (void)shown; }
