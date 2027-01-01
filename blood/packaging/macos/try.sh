#!/bin/bash
# Installs Tilth (Blood) from its disk image as a person would, uses it, installs over it and takes it off again.
# For GitHub's throwaway Mac only: it stops and removes any Tilth (Blood) it finds, so it refuses to run anywhere else.
#   usage: packaging/macos/try.sh IMAGE.dmg SHOTS_FOLDER
set -euo pipefail
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "$(uname)" != Darwin ]; then
  echo "This removes the Tilth (Blood) installed on this Mac. It runs on GitHub's Macs only." >&2
  exit 1
fi
here="$(cd "$(dirname "$0")" && pwd)"
image="$1"
shots="$2"
mkdir -p "$shots"
work="$(mktemp -d)"
name="Tilth (Blood)"
app="/Applications/$name.app"
exe="$app/Contents/MacOS/$name"
data="$HOME/Library/Application Support/com.tilth.app.blood"
login="$HOME/Library/LaunchAgents/Tilth Blood.plist"
tilth=0

ok() { echo "ok  $*"; }
fail() {
  screencapture -x "$shots/failed.png" || true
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
info() { plutil -extract "$1" raw -o - "$app/Contents/Info.plist"; }
# The installed copies that run, by their full path and no other program's.
pids() { ps -axo pid=,comm= | awk -v exe="$exe" '{ p = $1; sub(/^ *[0-9]+ /, ""); if ($0 == exe) print p }'; }
running() { tilth="$(pids)"; [ -n "$tilth" ]; }
ended() { [ -z "$(pids)" ]; }
window() { "$work/windows" "$(pids | head -1)" 2>/dev/null | grep -Ev "another title" >/dev/null; }
quit() {
  local end=$((SECONDS + 20))
  kill -TERM "$tilth"
  until ended; do
    if [ "$SECONDS" -ge "$end" ]; then
      echo "told $tilth to end, and these run:"
      ps -axo pid=,ppid=,lstart=,stat=,comm= | grep -F "$exe" || true
      for p in $(pids); do sample "$p" 2 -file "$shots/quit-$p.txt" >/dev/null 2>&1 || true; done
      fail "Not in time: it quits"
    fi
    sleep 0.5
  done
  ok "it quits"
}
install() {
  mkdir -p "$work/volume"
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/volume" "$image"
  [ "$(readlink "$work/volume/Applications")" = /Applications ] || fail "The disk image has no Applications to drag to."
  rm -rf "$app"
  ditto "$work/volume/$name.app" "$app"
  hdiutil detach -quiet "$work/volume" || hdiutil detach -force "$work/volume"
}

sw_vers
swiftc -suppress-warnings "$here/windows.swift" -o "$work/windows"

# 1. What is in it.
install
[ "$(info CFBundleIdentifier)" = com.tilth.app.blood ] || fail "The bundle id is wrong."
[ "$(info CFBundleShortVersionString)" = "$(sh "$here/../version.sh")" ] || fail "The version is wrong."
lipo "$exe" -verify_arch arm64 x86_64 || fail "It is not for both kinds of Mac."
# otool takes a path that ends in brackets for a member of an archive, so it gets one without.
cp "$exe" "$work/tilth"
for arch in arm64 x86_64; do
  floor="$(vtool -arch "$arch" -show-build "$exe" | awk '$1 == "minos" { print $2 }')"
  [ "$floor" = "$(info LSMinimumSystemVersion)" ] || fail "The $arch half is for macOS $floor and the app says $(info LSMinimumSystemVersion)."
  needs="$(otool -arch "$arch" -L "$work/tilth" | tail -n +2)"
  [ -n "$needs" ] || fail "What the $arch half needs could not be read."
  if echo "$needs" | grep -Ev '^	(/usr/lib/|/System/Library/)|:$'; then fail "The $arch half needs a library that no Mac has."; fi
done
for f in icon.icns fonts/JetBrainsMono-Regular.ttf; do [ -s "$app/Contents/Resources/$f" ] || fail "No $f in the app."; done
codesign --verify --strict --deep "$app" || fail "The signature does not hold."
if codesign -dv "$app" 2>&1 | grep -q '^Signature=adhoc'; then
  ok "signed ad hoc"
else
  xcrun stapler validate -q "$image" || fail "Signed, and Apple's answer is not stapled to the image."
  spctl --assess --type execute "$app" || fail "Signed, and macOS would still block it."
  ok "signed and notarized"
fi

# 2. Its own pictures of the garden, by each half that runs here.
for arch in arm64 x86_64; do
  if ! arch "-$arch" /usr/bin/true 2>/dev/null; then echo "::notice::This Mac does not run $arch."; continue; fi
  (cd / && arch "-$arch" "$exe" --shot="$work/$arch.ppm" --size=1100x720 --points=600 --seed=7 --hour=14 --still) || fail "The $arch half does not draw."
  python3 -I "$here/../look.py" picture "$work/$arch.ppm" "$shots/garden-$arch.png" || fail "The $arch half draws no garden."
done

# 3. The first start, and a second.
open "$app"
until_ok "it runs" 30 running
until_ok "the window shows" 60 window
"$work/windows" "$tilth"
until_ok "the garden is on disk" 30 test -s "$data/tilth.db"
sleep 8
[ "$(pids)" = "$tilth" ] || fail "Tilth closed by itself."
screencapture -x "$shots/first-start.png" || true
"$exe" >/dev/null 2>&1 || fail "A second start did not end well."
[ "$(pids)" = "$tilth" ] || fail "A second start did not leave the first one running alone."
ok "a second start leaves one copy"
quit
seed="$(python3 -I "$here/../look.py" seed "$data/tilth.db")"

# 4. Started at login, it stays in the menu bar.
open "$app" --args --hidden
until_ok "started hidden, it runs" 30 running
sleep 8
running || fail "Started with --hidden, it ended."
! window || fail "Started with --hidden, it shows its window."
ok "--hidden stays hidden"
open "$app"
until_ok "opening it again shows the window" 20 window
quit

# 5. A newer one over it, and then none.
install
open "$app"
until_ok "installed over, it runs" 30 running
until_ok "the window shows again" 60 window
screencapture -x "$shots/after-upgrade.png" || true
quit
[ "$seed" = "$(python3 -I "$here/../look.py" seed "$data/tilth.db")" ] || fail "An upgrade changed the garden."
ok "the upgrade keeps the garden"
rm -rf "$app"
[ -s "$data/tilth.db" ] || fail "The garden went with the app."
[ ! -e "$login" ] || fail "It starts at login without being asked to."
ok "taken off, and the garden is still there"
rm -rf "$work"
