#!/bin/sh
# Packs a built Tilth for Linux: the program, wgpu-native, the typefaces, the icon and an installer script.
#   usage: packaging/linux/pack.sh PROGRAM OUT_FOLDER     prints the package's path
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
program="$1"
out="$2"
version="$(sh "$here/../version.sh")"
name="tilth-blood-$version-linux-$(uname -m)"
# The one library that no distribution has. The program looks for it in `lib` beside itself (tools/linux-wgpu.sh).
wgpu="$(ldd "$program" | awk '/libwgpu_native\.so/ { print $3 }')"
[ -f "$wgpu" ] || { echo "pack: wgpu-native is not where the program looks for it" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$out" "$work/$name/lib" "$work/$name/fonts"
cd "$work/$name"
install -m 755 "$program" tilth-blood
install -m 755 "$here/install.sh" install.sh
install -m 755 "$wgpu" lib/libwgpu_native.so
install -m 644 "$here/wgpu-native-LICENSE.txt" lib/
install -m 644 "$here"/../../app/fonts/* fonts/
install -m 644 "$here/../../../src-tauri/icons/icon.png" tilth-blood.png
install -m 644 "$here/tilth-blood.desktop" .
sed "s/@VERSION@/$version/" "$here/README.txt" > README.txt
tar -C "$work" --owner=0 --group=0 --numeric-owner -czf "$out/$name.tar.gz" "$name"
echo "$out/$name.tar.gz"
