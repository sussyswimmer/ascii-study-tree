#!/bin/sh
# Installs Tilth (Blood) for this user, or takes it off again with --remove. The garden stays either way.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
config="${XDG_CONFIG_HOME:-$HOME/.config}"
to="$HOME/.local/lib/tilth-blood"
entry="$data/applications/tilth-blood.desktop"
id="com.tilth.app.blood"

# Ends the installed copy and no other. Asked like this, it saves the session first.
end_it() {
  for p in /proc/[0-9]*; do
    [ "$(readlink "$p/exe" 2>/dev/null || true)" = "$to/tilth-blood" ] || continue
    kill -TERM "${p#/proc/}" 2>/dev/null || continue
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [ -d "$p" ] || continue 2
      sleep 1
    done
    echo "Tilth (Blood) is still running. Close it and try again." >&2
    exit 1
  done
}

if [ "${1:-}" = --remove ]; then
  end_it
  for f in tilth-blood install.sh README.txt tilth-blood.png tilth-blood.desktop; do rm -f "$to/$f"; done
  rm -rf "${to:?}/fonts" "${to:?}/lib"
  [ ! -d "$to" ] || rmdir "$to"
  # Its place in the menu, launch at login, and what told the browsers about the link lock.
  rm -f "$entry" "$config/autostart/Tilth Blood.desktop"
  for b in google-chrome microsoft-edge BraveSoftware/Brave-Browser chromium; do
    rm -f "$config/$b/NativeMessagingHosts/$id.json"
  done
  echo "Tilth (Blood) is gone. Your garden is still in $data/$id"
  exit 0
fi

[ "$here" != "$to" ] || { echo "It is installed already." >&2; exit 1; }
end_it
mkdir -p "$to/lib" "$to/fonts" "$data/applications"
cp "$here"/lib/* "$to/lib/"
cp "$here"/fonts/* "$to/fonts/"
for f in tilth-blood install.sh README.txt tilth-blood.png; do cp "$here/$f" "$to/$f"; done
sed "s|@FOLDER@|$to|" "$here/tilth-blood.desktop" > "$entry"
echo "Tilth (Blood) is installed. Find it in your menu, or run $to/tilth-blood"
