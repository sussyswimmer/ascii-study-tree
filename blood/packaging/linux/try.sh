#!/bin/bash
# Unpacks the Linux package, installs it, uses it and takes it off again, in a home folder of its own
# and on a screen of its own, so it may run on any Linux. Needs Xvfb, openbox, xwininfo and ImageMagick.
#   usage: packaging/linux/try.sh PACKAGE.tar.gz SHOTS_FOLDER
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
package="$(realpath "$1")"
mkdir -p "$2"
shots="$(realpath "$2")"
work="$(mktemp -d)"
export HOME="$work/home"
mkdir -p "$HOME"
unset XDG_DATA_HOME XDG_CONFIG_HOME WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS BLOOD_CC LD_LIBRARY_PATH
to="$HOME/.local/lib/tilth-blood"
data="$HOME/.local/share/com.tilth.app.blood"
entry="$HOME/.local/share/applications/tilth-blood.desktop"
started=()

ok() { echo "ok  $*"; }
fail() {
  import -window root "$shots/failed.png" 2>/dev/null || true
  echo "::error::$*"
  exit 1
}
until_ok() { # what, seconds, command
  local what="$1" end=$((SECONDS + $2))
  shift 2
  until "$@"; do
    [ "$SECONDS" -lt "$end" ] || fail "Not in time: $what"
    sleep 0.5
  done
  ok "$what"
}
window() { xwininfo -root -tree | grep -c '"Tilth"' >/dev/null; }
no_window() { ! window; }
ended() { ! kill -0 "$tilth" 2>/dev/null; }
start() {
  "$to/tilth-blood" "$@" >>"$work/tilth.log" 2>&1 &
  tilth=$!
  started+=("$tilth")
}
clean() {
  for p in "${started[@]}"; do kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$work"
}
trap clean EXIT

Xvfb -displayfd 3 -screen 0 1280x800x24 3>"$work/display" 2>/dev/null &
started+=("$!")
for _ in {1..50}; do [ ! -s "$work/display" ] || break; sleep 0.2; done
DISPLAY=":$(cat "$work/display")"
export DISPLAY
openbox >/dev/null 2>&1 &
started+=("$!")

tar -xzf "$package" -C "$work"
from="$(echo "$work"/tilth-blood-*)"
"$from/install.sh"
for f in tilth-blood lib/libwgpu_native.so fonts/JetBrainsMono-Regular.ttf README.txt; do [ -s "$to/$f" ] || fail "No $f was installed."; done
ldd "$to/tilth-blood" | grep -qF "$to/lib/libwgpu_native.so" || fail "It does not use the wgpu-native beside it."
! ldd "$to/tilth-blood" | grep "not found" || fail "A library is missing."
desktop-file-validate "$entry" || fail "The menu entry is not right."
ok "installed"

(cd / && "$to/tilth-blood" --shot="$work/garden.ppm" --size=1100x720 --points=600 --seed=7 --hour=14 --still)
python3 -I "$here/../look.py" picture "$work/garden.ppm" "$shots/garden.png" || fail "The installed Tilth draws no garden."

start
until_ok "the window shows" 60 window
until_ok "the garden is on disk" 30 test -s "$data/tilth.db"
sleep 6
! ended || fail "Tilth closed by itself."
import -window root "$shots/first-start.png"
"$to/tilth-blood" >>"$work/tilth.log" 2>&1 || fail "A second start did not end well."
! ended || fail "A second start ended the first."
ok "a second start leaves one copy"

# What launch at login and the link lock leave, and the same of the other Tilth.
mkdir -p "$HOME/.config/autostart" "$HOME/.config/google-chrome/NativeMessagingHosts"
touch "$HOME/.config/autostart/Tilth Blood.desktop" "$HOME/.config/autostart/Tilth.desktop"
touch "$HOME/.config/google-chrome/NativeMessagingHosts/"{com.tilth.app.blood,com.tilth.app}.json

"$from/install.sh"
until_ok "installing over it ends the running one" 5 ended
[ -e "$HOME/.config/autostart/Tilth Blood.desktop" ] || fail "An upgrade lost launch at login."
seed="$(python3 -I "$here/../look.py" seed "$data/tilth.db")"
start --hidden
sleep 6
! ended || fail "Started with --hidden, it ended."
if window; then echo "::notice::With no tray on this screen, --hidden shows the window."; else ok "--hidden stays hidden"; fi
[ "$seed" = "$(python3 -I "$here/../look.py" seed "$data/tilth.db")" ] || fail "An upgrade changed the garden."
ok "the upgrade keeps the garden"

"$to/install.sh" --remove
until_ok "taking it off ends the running one" 5 ended
for f in "$to" "$entry" "$HOME/.config/autostart/Tilth Blood.desktop" "$HOME/.config/google-chrome/NativeMessagingHosts/com.tilth.app.blood.json"; do
  [ ! -e "$f" ] || fail "Left behind: $f"
done
for f in "$data/tilth.db" "$HOME/.config/autostart/Tilth.desktop" "$HOME/.config/google-chrome/NativeMessagingHosts/com.tilth.app.json"; do
  [ -e "$f" ] || fail "Gone, and it must stay: $f"
done
ok "taken off, and the garden is still there"
