#!/usr/bin/env python3
"""Draws the tray icons: tray.png (the tree) and tray-running.png (the tree with a mark, while a
manual session runs). 32 x 32, clear on a light and on a dark taskbar. Needs Pillow; run it only
to change them: python3 src-tauri/icons/tray.py"""
from pathlib import Path

from PIL import Image, ImageDraw

SIZE, UP = 32, 16
LEAF, LEAF_LIT, WOOD, MARK = (63, 158, 92), (112, 204, 126), (166, 112, 66), (255, 176, 46)


def draw(running: bool) -> Image.Image:
    img = Image.new("RGBA", (SIZE * UP, SIZE * UP), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    s = lambda *v: [x * UP for x in v]
    d.polygon(s(14, 31, 14.6, 17, 17.4, 17, 18, 31), fill=WOOD)
    d.line(s(16, 24, 9.5, 17), fill=WOOD, width=2 * UP)
    d.line(s(16, 22, 22.5, 15.5), fill=WOOD, width=2 * UP)
    for x, y, r, c in ((8, 13.5, 6.5, LEAF), (24, 12.5, 6.5, LEAF), (16, 8.5, 8, LEAF), (14, 6.5, 4.5, LEAF_LIT), (7, 12, 2.8, LEAF_LIT)):
        d.ellipse(s(x - r, y - r, x + r, y + r), fill=c)
    if running:
        # A dot with a clear ring round it, so it reads at 16 px.
        d.ellipse(s(15.5, 15.5, 32.5, 32.5), fill=(0, 0, 0, 0))
        d.ellipse(s(18, 18, 31.5, 31.5), fill=MARK)
    return img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


here = Path(__file__).parent
draw(False).save(here / "tray.png", optimize=True)
draw(True).save(here / "tray-running.png", optimize=True)
