#!/bin/bash
# Installs Tilth from the built disk image, looks at what is in it, and uses it as a person would
# (try-mac-app.ts, through mac-hand.swift).
# For GitHub's throwaway Mac only: it removes any Tilth it finds and changes privacy settings, so
# it refuses to run anywhere else.
#   scripts/try-mac.sh <folder for screenshots>
set -euo pipefail
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "$(uname)" != Darwin ]; then
  echo "This removes the Tilth installed on this Mac. It runs on GitHub's Macs only."
  exit 1
fi
cd "$(dirname "$0")/.."
shots=${1:-shots}
mkdir -p "$shots"
app=/Applications/Tilth.app
plist="$app/Contents/Info.plist"
work=$(mktemp -d)
wrong=0

ok() { echo "ok  $*"; }
# Says what is wrong and goes on: the rest is still worth knowing.
bad() { echo "::error::$*"; wrong=$((wrong + 1)); }
# Without this there is nothing to go on with.
stop() {
  screencapture -x "$shots/failed.png" || true
  echo "::error::$*"
  exit 1
}
info() { plutil -extract "$1" raw -o - "$plist" 2>/dev/null || true; }

sw_vers
uname -m
csrutil status || true

# 1. The hands, and the two other apps a student has open: the same program in bundles of their own.
# Apple calls one way of sending input old. When it no longer compiles, the hands do without it.
swiftc -swift-version 5 -suppress-warnings -D DRIVER scripts/mac-hand.swift -o "$work/mac-hand" ||
  swiftc -swift-version 5 -suppress-warnings scripts/mac-hand.swift -o "$work/mac-hand" ||
  stop "mac-hand.swift does not compile."
for name in Essay Discord; do
  bundle="$work/apps/$name.app/Contents"
  mkdir -p "$bundle/MacOS"
  cp "$work/mac-hand" "$bundle/MacOS/$name"
  cat >"$bundle/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>$name</string>
  <key>CFBundleIdentifier</key><string>test.$(echo "$name" | tr '[:upper:]' '[:lower:]')</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
  codesign --force --sign - "$work/apps/$name.app"
done
ok "the hands are built"

# 2. The disk image and what is in it.
pkill -x tilth || true
shopt -s nullglob
images=(src-tauri/target/universal-apple-darwin/release/bundle/dmg/*.dmg)
[ ${#images[@]} -eq 1 ] || stop "Expected one disk image, found ${#images[@]}."
dmg=${images[0]}
volume=$(hdiutil attach -nobrowse -readonly "$dmg" | grep -o '/Volumes/.*' | tail -1) || stop "The disk image does not open."
[ -d "$volume/Tilth.app" ] || stop "No Tilth.app in the disk image."
[ -L "$volume/Applications" ] || bad "The disk image has no Applications folder to drag Tilth to."
rm -rf "$app"
ditto "$volume/Tilth.app" "$app"
hdiutil detach "$volume" >/dev/null || true
ok "installed from $(basename "$dmg"), $(du -m "$dmg" | cut -f1) MB; the app is $(du -sm "$app" | cut -f1) MB"

program="$app/Contents/MacOS/$(info CFBundleExecutable)"
if lipo "$program" -verify_arch arm64 x86_64; then
  ok "one app for Apple silicon and Intel"
else
  bad "Not for both kinds of Mac: $(lipo -archs "$program")"
fi
[ "$(info LSMinimumSystemVersion)" = 13.0 ] || bad "Info.plist asks for macOS $(info LSMinimumSystemVersion), not 13.0."
for arch in arm64 x86_64; do
  least=$(vtool -arch "$arch" -show-build "$program" | awk '$1 == "minos" || $1 == "version" { print $2; exit }')
  case ${least%%.*} in
    10 | 11 | 12 | 13) ok "the $arch half runs on macOS $least and later" ;;
    *) bad "The $arch half needs macOS ${least:-?}." ;;
  esac
done
[ "$(info CFBundleIdentifier)" = com.tilth.app ] || bad "The bundle is called $(info CFBundleIdentifier)."
[ "$(info LSApplicationCategoryType)" = public.app-category.education ] || bad "The category is $(info LSApplicationCategoryType)."
[ -n "$(info NSDownloadsFolderUsageDescription)" ] || echo "::warning::Info.plist does not say why Tilth writes to Downloads."
plutil -p "$plist"

codesign --verify --deep --strict --all-architectures --verbose=2 "$app" || bad "The signature is broken."
signature=$(codesign -dvv "$app" 2>&1)
echo "$signature" | grep -E '^(Signature|Identifier|Authority|TeamIdentifier|CodeDirectory|Runtime)' || true
if [[ $signature == *"Authority=Developer ID Application"* ]]; then
  if xcrun stapler validate "$app" && spctl --assess --type execute --verbose=2 "$app"; then
    ok "signed and notarized: macOS opens it with no warning"
  else
    bad "Signed, but macOS would not open it: it is not notarized."
  fi
elif [[ $signature == *"Signature=adhoc"* ]]; then
  ok "signed ad hoc: macOS blocks the first start until the user allows it"
else
  bad "Signed by nobody Apple knows."
fi

# 3. Use it. GitHub's Macs ask for reduced motion, and Tilth holds still for that.
defaults write com.apple.universalaccess reduceMotion -bool false || true
rm -rf "$HOME/Library/Application Support/com.tilth.app" "$HOME/Library/LaunchAgents/Tilth.plist"
node scripts/try-mac-app.ts "$app" "$work/mac-hand" "$work/apps" "$shots" || bad "Using the installed Tilth went wrong; see above."

if pgrep -x tilth >/dev/null; then
  pkill -x tilth || true
  sleep 3
fi
# A crash leaves a report, whatever the steps above made of it.
reports=("$HOME"/Library/Logs/DiagnosticReports/tilth*.ips)
if [ ${#reports[@]} -gt 0 ]; then
  bad "Tilth crashed ${#reports[@]} times."
  head -c 6000 "${reports[0]}"
  echo
fi
[ "$wrong" -eq 0 ] || { echo "$wrong went wrong"; exit 1; }
ok "all of it"
