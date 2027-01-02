Tilth (Blood) @VERSION@ for Linux

A garden that grows while you study. This is the Tilth written in Blood. It
keeps a garden of its own and does not touch the other Tilth.

Tilth is made for Windows and macOS. On Linux it is offered as it is.

Try it here:       ./tilth-blood
Install it:        ./install.sh
Take it off:       ./install.sh --remove

Installing puts it in ~/.local/lib/tilth-blood and in your menu, for you
alone. Installing a newer one over it keeps your garden. Taking it off keeps
your garden too: it is in ~/.local/share/com.tilth.app.blood, and deleting
that folder deletes it.

It needs glibc 2.38 or later, a Vulkan driver, and these libraries, which
most desktops have: libfreetype, libharfbuzz, libfontconfig, libxkbcommon,
libxkbcommon-x11, libwayland-client and libxcb with its icccm, keysyms,
randr, screensaver, shm and xkb parts.
