#!/bin/bash
# Installs Tilth from the built disk image and starts it, checking each step.
# For GitHub's throwaway Mac only: it removes any Tilth it finds, so it refuses to run anywhere else.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "This removes the Tilth installed on this Mac. It runs on GitHub Actions only."; exit 1; }
shots=${1:-shots}
mkdir -p "$shots"
data="$HOME/Library/Application Support/com.tilth.app"
app=/Applications/Tilth.app

ok() { echo "ok  $*"; }
shot() { screencapture -x "$shots/$1.png" || echo "No screenshot ($1)"; }
fail() { shot failed; echo "::error::$*"; exit 1; }
until_ok() { # what, seconds, command...
  local what=$1 end=$((SECONDS + $2)); shift 2
  while ((SECONDS < end)); do "$@" >/dev/null 2>&1 && { ok "$what"; return; }; sleep 0.5; done
  fail "Not in time: $what"
}

sw_vers; uname -m; csrutil status || true
swiftc -O scripts/mac-hand.swift -o /tmp/mac-hand
/tmp/mac-hand allowed

# 1. The disk image and what is in it.
dmg=$(ls src-tauri/target/universal-apple-darwin/release/bundle/dmg/*.dmg)
ok "$(basename "$dmg"), $(du -m "$dmg" | cut -f1) MB"
mount=$(hdiutil attach -nobrowse -readonly "$dmg" | grep -o '/Volumes/.*')
rm -rf "$app"
ditto "$mount/Tilth.app" "$app"
hdiutil detach "$mount" >/dev/null
lipo "$app/Contents/MacOS/tilth" -verify_arch arm64 x86_64 || fail "Not for both kinds of Mac."
codesign --verify --deep --strict "$app" || fail "The signature is broken."
codesign -dv "$app" 2>&1 | grep -E 'Signature|Identifier|flags'
plutil -p "$app/Contents/Info.plist"

# 2. The first start: a window, and a garden on disk.
open "$app"
until_ok "Tilth runs" 30 pgrep -x tilth
until_ok "the garden is on disk" 30 test -f "$data/tilth.db"
sleep 12
pgrep -x tilth >/dev/null || fail "Tilth closed within 12 s of starting."
/tmp/mac-hand windows
shot first-start
