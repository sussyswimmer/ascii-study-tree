#!/bin/sh
# The port, in a window of its own: sh port.sh DISPLAY_NUMBER BINARY OUT.png SECONDS [app flags ...]
# Env STEPS: an xdotool script run once the window is up, one command a line (mousemove 30 200 / click 1 / type abc / key Escape / sleep 0.5).
# Starts an Xvfb and openbox of its own on that display if none runs, and leaves them running; note their pids and stop them when you are done.
D=$1; B=$2; O=$3; T=$4; shift 4
export DISPLAY=:$D; unset WAYLAND_DISPLAY
if ! xdpyinfo >/dev/null 2>&1; then
  Xvfb :$D -screen 0 1400x900x24 >/dev/null 2>&1 & echo "Xvfb pid $!"; sleep 1
  openbox >/dev/null 2>&1 & echo "openbox pid $!"; sleep 0.5
fi
"$B" "$@" >"$O.log" 2>&1 & P=$!
sleep "$T"
[ -n "$STEPS" ] && { W=$(xdotool search --name '^Tilth' | head -1); [ -n "$W" ] && xdotool windowactivate --sync "$W" 2>/dev/null; printf '%s\n' "$STEPS" | xdotool -; sleep 0.6; }
import -window root "$O"
kill $P 2>/dev/null; wait $P 2>/dev/null
head -c 600 "$O.log"
