#!/usr/bin/env python3
"""Makes the app icon and the tray icons (src-tauri/icons).

The drawing is src-tauri/icons/tray.py's: Tilth's mark, \\|/ in new-growth green on a black tile.
This script draws it once at 1024 px, standing on its row of dashes, and hands that to the Tauri
CLI (`tauri icon`), which makes every size tauri.conf.json lists: 32x32.png, 128x128.png,
128x128@2x.png, icon.icns and icon.ico (16 to 256 px inside), and icon.png beside them. Then it
draws the tray icons, a Mac's menu bar pair among them.

icon.icns is made apart from the rest. Windows and Linux show an icon edge to edge, so their tile
fills its square. A Mac draws every icon in the Dock at one size and expects the art to keep to
Apple's grid: a rounded square 824 px wide in a 1024 px canvas, with 100 px of nothing round it.
An icon that fills the canvas stands a fifth larger than its neighbours there. So the same tile is
drawn at 824 px on an empty 1024 px canvas, and `tauri icon` makes icon.icns from that.

`tauri icon` also writes files nothing here reads, and they are removed again: the Android and
iOS folders (no mobile target), 64x64.png (not in tauri.conf.json's list), and Square*Logo.png and
StoreLogo.png (for an AppX package, which Tauri 2 does not build: no Tauri build crate names them).

Needs Pillow and the project's node_modules, at build time only. Run it only to change the icons:
  python3 scripts/gen-icon.py        (py -3 scripts/gen-icon.py on Windows)"""
import importlib.util
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "src-tauri" / "icons"
# What `tauri icon` writes that nothing uses.
UNUSED_DIRS = ("android", "ios")
UNUSED_FILES = ("64x64.png", "StoreLogo.png", "Square*Logo.png")
# Apple's grid for an app icon: the tile's side, and the canvas it stands in the middle of.
MAC_TILE, MAC_CANVAS = 824, 1024


def main() -> int:
    sys.dont_write_bytecode = True  # no __pycache__ beside the icons
    spec = importlib.util.spec_from_file_location("tray", ICONS / "tray.py")
    if spec is None or spec.loader is None:
        print("src-tauri/icons/tray.py is missing", file=sys.stderr)
        return 1
    tray = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tray)

    npx = shutil.which("npx")
    if npx is None:
        print("npx is not on the path: install Node, then npm install", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "tilth-icon.png"
        tray.draw(1024, soil=True, up=2).save(source)
        done = subprocess.run([npx, "tauri", "icon", str(source), "--output", str(ICONS)], cwd=ROOT)
        if done.returncode != 0:
            return done.returncode
        # The Mac's icon, on Apple's grid. Only icon.icns is kept of what this second run writes.
        padded = Image.new("RGBA", (MAC_CANVAS, MAC_CANVAS), (0, 0, 0, 0))
        padded.paste(tray.draw(MAC_TILE, soil=True, up=2), ((MAC_CANVAS - MAC_TILE) // 2,) * 2)
        mac_source, mac_out = Path(tmp) / "tilth-icon-mac.png", Path(tmp) / "mac"
        padded.save(mac_source)
        done = subprocess.run([npx, "tauri", "icon", str(mac_source), "--output", str(mac_out)], cwd=ROOT)
        if done.returncode != 0:
            return done.returncode
        shutil.copyfile(mac_out / "icon.icns", ICONS / "icon.icns")
    for name in UNUSED_DIRS:
        shutil.rmtree(ICONS / name, ignore_errors=True)
    for pattern in UNUSED_FILES:
        for path in ICONS.glob(pattern):
            path.unlink()

    tray.save_all(ICONS)
    return 0


if __name__ == "__main__":
    sys.exit(main())
