#!/usr/bin/env python3
"""Draws Tilth's mark and the tray icons.

The mark is the app's own: \\|/ as the garden's font cuts it (three strokes with level ends, the
outer two leaning 20 degrees), in new-growth green on black, with the soft glow every glyph of the
garden has. It is drawn heavier and closer set than the font's, so it still reads at 16 px. The
strokes are lit from the upper left, as the garden's lamp lights it.

tray.png is the mark and tray-running.png the mark with a dot, while a manual session runs. Both
are 32 x 32 on the black tile, so they are clear on a light and on a dark taskbar. The app icon
(scripts/gen-icon.py) is the same drawing, larger, standing on a row of dashes for the ground.

Needs Pillow; run it only to change the icons: python3 src-tauri/icons/tray.py"""
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

# The tile and what stands on it, in shares of the tile's side.
BLACK, EDGE = (0, 0, 0, 255), (52, 58, 51, 255)
RADIUS, EDGE_WIDTH = 0.22, 0.012
# New-growth green (the app's accent, #b4e2a8) on the middle stroke, lifted toward white on the
# left one and a shade deeper on the right: the garden's lamp stands high and to the left.
LIT, GREEN, DEEP = (218, 245, 208), (180, 226, 168), (140, 204, 132)
GLOW, GLOW_BLUR = 0.35, 0.05
STROKE, FOOT_GAP, LEAN, TALL = 0.108, 0.152, 0.372, 0.53
# The ground it grows from, on the app icon only: a row of the meter's dashes, dim, which large
# sizes show and small ones all but lose. With it the mark stands a little higher.
SOIL, SOIL_AT, SOIL_THICK, SOIL_DASH, SOIL_GAP, SOIL_DASHES, SOIL_LIFT = (74, 118, 70, 255), 0.815, 0.026, 0.085, 0.032, 6, 0.025
# The dot a running session adds, with a clear ring round it so it reads at 16 px.
MARK, DOT, DOT_RING, DOT_AT = (255, 176, 46, 255), 0.2, 0.275, 0.755


def draw(size: int, running: bool = False, soil: bool = False, up: int = 8) -> Image.Image:
    """The tile with the mark, `size` px square, drawn `up` times larger and brought down."""
    n = size * up
    px = lambda v: v * n
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, n - 1, n - 1), radius=px(RADIUS), fill=EDGE)
    e = px(EDGE_WIDTH)
    d.rounded_rectangle((e, e, n - 1 - e, n - 1 - e), radius=px(RADIUS) - e, fill=BLACK)

    strokes = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    s = ImageDraw.Draw(strokes)
    half = STROKE / 2
    top_y = (1 - TALL) / 2 - (SOIL_LIFT if soil else 0)
    foot_y = top_y + TALL
    for side, colour in ((-1, LIT), (0, GREEN), (1, DEEP)):
        foot = 0.5 + side * FOOT_GAP
        top = foot + side * LEAN * TALL
        s.polygon([(px(top - half), px(top_y)), (px(top + half), px(top_y)), (px(foot + half), px(foot_y)), (px(foot - half), px(foot_y))], fill=colour + (255,))
    if soil:
        x = 0.5 - (SOIL_DASHES * SOIL_DASH + (SOIL_DASHES - 1) * SOIL_GAP) / 2
        for _ in range(SOIL_DASHES):
            s.rectangle((px(x), px(SOIL_AT - SOIL_THICK / 2), px(x + SOIL_DASH), px(SOIL_AT + SOIL_THICK / 2)), fill=SOIL)
            x += SOIL_DASH + SOIL_GAP
    # The glow: a soft copy of the strokes under them, kept inside the tile.
    glow = strokes.filter(ImageFilter.GaussianBlur(px(GLOW_BLUR)))
    glow.putalpha(ImageChops.multiply(glow.getchannel("A").point(lambda a: int(a * GLOW)), img.getchannel("A")))
    img.alpha_composite(glow)
    img.alpha_composite(strokes)

    if running:
        d = ImageDraw.Draw(img)
        c = px(DOT_AT)
        d.ellipse((c - px(DOT_RING), c - px(DOT_RING), c + px(DOT_RING), c + px(DOT_RING)), fill=(0, 0, 0, 0))
        d.ellipse((c - px(DOT), c - px(DOT), c + px(DOT), c + px(DOT)), fill=MARK)
    return img.resize((size, size), Image.Resampling.LANCZOS)


if __name__ == "__main__":
    here = Path(__file__).parent
    draw(32).save(here / "tray.png", optimize=True)
    draw(32, running=True).save(here / "tray-running.png", optimize=True)
