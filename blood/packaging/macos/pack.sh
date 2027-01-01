#!/bin/bash
# Packs built programs, one for each kind of Mac, as one app in a disk image.
#   usage: packaging/macos/pack.sh OUT_FOLDER PROGRAM...     prints the disk image's path
#
# Signed ad hoc, unless APPLE_CERTIFICATE is set. Then it is signed with that certificate and notarized, and every one of
# these has to be there (docs/mac-release.md says how to get them): APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APPLE_ID,
# APPLE_PASSWORD, APPLE_TEAM_ID. APPLE_SIGNING_IDENTITY may be left out.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$1"
shift
version="$(sh "$here/../version.sh")"
name="Tilth (Blood)"
work="$(mktemp -d)"
keychain="$work/signing.keychain-db"
# The user's own keychains, one a line in quotes: signing only looks in the ones on this list.
keychains=()
clean() {
  if [ -f "$keychain" ]; then
    security list-keychains -d user -s "${keychains[@]}"
    security delete-keychain "$keychain"
  fi
  rm -rf "$work"
}
trap clean EXIT

contents="$work/image/$name.app/Contents"
mkdir -p "$out" "$contents/MacOS" "$contents/Resources/fonts"
lipo -create "$@" -output "$contents/MacOS/$name"
chmod 755 "$contents/MacOS/$name"
sed "s/@VERSION@/$version/" "$here/Info.plist" >"$contents/Info.plist"
plutil -lint -s "$contents/Info.plist"
cp "$here"/../../app/fonts/* "$contents/Resources/fonts/"
cp "$here/../../../src-tauri/icons/icon.icns" "$contents/Resources/icon.icns"
ln -s /Applications "$work/image/Applications"

if [ -n "${APPLE_CERTIFICATE:-}" ]; then
  for key in APPLE_CERTIFICATE_PASSWORD APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; do
    [ -n "${!key:-}" ] || { echo "pack: $key is missing (docs/mac-release.md)" >&2; exit 1; }
  done
  while IFS= read -r line; do keychains+=("$(echo "$line" | sed 's/^ *"//; s/"$//')"); done < <(security list-keychains -d user)
  password="$(openssl rand -hex 24)"
  printf %s "$APPLE_CERTIFICATE" | openssl base64 -d -A -out "$work/certificate.p12"
  {
    security create-keychain -p "$password" "$keychain"
    security set-keychain-settings -lut 21600 "$keychain"
    security unlock-keychain -p "$password" "$keychain"
    security import "$work/certificate.p12" -k "$keychain" -f pkcs12 -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
    security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain"
    security list-keychains -d user -s "$keychain" "${keychains[@]}"
  } >/dev/null
  rm "$work/certificate.p12"
  sign=(--sign "${APPLE_SIGNING_IDENTITY:-Developer ID Application}" --keychain "$keychain" --timestamp)
else
  sign=(--sign - --timestamp=none)
fi
# The hardened runtime is what notarizing asks for. Tilth needs no exception from it.
codesign --force --options runtime "${sign[@]}" "$work/image/$name.app" >&2
codesign --verify --strict "$work/image/$name.app"

image="$out/$name $version.dmg"
# On GitHub's Macs something often still looks at the folder, and the image is then refused as busy.
for try in 1 2 3 4 5; do
  if hdiutil create -quiet -ov -volname "$name" -srcfolder "$work/image" -fs HFS+ -format UDZO "$image"; then break; fi
  [ "$try" -lt 5 ] || { echo "pack: the disk image could not be made" >&2; exit 1; }
  sleep 5
done

if [ -n "${APPLE_CERTIFICATE:-}" ]; then
  codesign "${sign[@]}" "$image" >&2
  # Apple answers for the image and the app in it alike, and the answer is stapled to the image.
  xcrun notarytool submit "$image" --wait --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID" >&2
  xcrun stapler staple -q "$image" >&2
fi
echo "$image"
