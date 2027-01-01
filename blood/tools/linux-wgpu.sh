#!/bin/sh
# Linux only: fetches wgpu-native, which Blood's window package draws with, and makes the clang
# wrapper that BLOOD_CC has to name. Prints the wrapper's path. A program built with it looks for
# wgpu-native in `lib` beside itself first, which is where the package has it (packaging/linux/pack.sh).
#   usage: BLOOD_CC="$(sh tools/linux-wgpu.sh [FOLDER])" blood build app -o tilth
set -eu
prefix="${1:-${XDG_DATA_HOME:-$HOME/.local/share}/wgpu-native-29}"
version="v29.0.0.0"
case "$(uname -m)" in
  x86_64) arch=x86_64; sum=cf614af80f23c6364a13f6569e7ae4ca7367ebf6062e3d3d6e80e205264636b4 ;;
  *) echo "linux-wgpu: no checked download for $(uname -m); see Blood's pkg/ui/README.md" >&2; exit 1 ;;
esac
clang=""
for c in clang clang-21 clang-20 clang-19; do
  if command -v "$c" >/dev/null 2>&1 && [ "$("$c" -dumpversion | cut -d. -f1)" -ge 19 ]; then clang="$c"; break; fi
done
[ -n "$clang" ] || { echo "linux-wgpu: Clang 19 or newer is needed" >&2; exit 1; }
if [ ! -f "$prefix/lib/libwgpu_native.so" ]; then
  mkdir -p "$prefix"
  curl -fsSL --retry 3 -o "$prefix/wgpu.zip" \
    "https://github.com/gfx-rs/wgpu-native/releases/download/$version/wgpu-linux-$arch-release.zip"
  echo "$sum  $prefix/wgpu.zip" | sha256sum -c - >&2
  unzip -q -o "$prefix/wgpu.zip" -d "$prefix"
  rm "$prefix/wgpu.zip"
fi
mkdir -p "$prefix/bin"
cat > "$prefix/bin/wgpu-clang" <<W
#!/bin/sh
exec $clang -DUI_LINUX_HAS_WGPU=1 -I"$prefix/include" -L"$prefix/lib" -Wl,-rpath,'\$ORIGIN/lib' -Wl,-rpath,"$prefix/lib" "\$@"
W
chmod +x "$prefix/bin/wgpu-clang"
echo "$prefix/bin/wgpu-clang"
