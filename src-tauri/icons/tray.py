#!/usr/bin/env python3
"""Draws Tilth's mark and the tray icons.

The mark is the app's own: \\|/ as the garden's font cuts it (three strokes with level ends, the
outer two leaning 20 degrees), in new-growth green on black, with the soft glow every glyph of the
garden has. It is drawn heavier and closer set than the font's, so it still reads at 16 px. The
strokes are lit from the upper left, as the garden's lamp lights it.

tray.png is the mark and tray-running.png the mark with a dot, while a manual session runs. Both
are 32 x 32 on the black tile, so they are clear on a light and on a dark taskbar. The app icon
(scripts/gen-icon.py) is the same drawing, larger, standing on a row of dashes for the ground.

tray-mac.png and tray-mac-running.png are for a Mac's menu bar, which takes neither a tile nor a
colour: macOS tints one black shape for a light or a dark bar. They are 44 x 44 px, drawn at 22 pt.
The mark is redrawn for that size: 16 pt tall, the strokes heavy enough to stand beside the
system's own icons and leaning less, so that it fits the square with air between its feet. The
running dot stands beside the mark, not on it.

Needs Pillow; run it only to change the icons: python3 src-tauri/icons/tray.py"""
import math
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


# The menu bar's mark, in px of its 44 px square (2 px are 1 pt): 16 pt tall, the strokes 2.5 pt
# thick, 18.5 pt across the tops.
MAC_SIZE, MAC_TOP, MAC_FOOT = 44, 6, 38
MAC_STROKE, MAC_FEET, MAC_TOPS = 5, 8, 16
# The dot of a running session stands on the mark's own line, in the corner the right stroke leans
# away from, 1 pt clear of it. Under the stroke it would make the stroke an exclamation mark.
MAC_DOT, MAC_DOT_AT = 4, (40, 34)


def draw_mac(running: bool = False, up: int = 8) -> Image.Image:
    """The menu bar icon: the mark in black on nothing, for macOS to tint."""
    n = MAC_SIZE * up
    mask = Image.new("L", (n, n), 0)
    d = ImageDraw.Draw(mask)
    mid = MAC_SIZE / 2
    lean = math.atan2(MAC_TOPS - MAC_FEET, MAC_FOOT - MAC_TOP)
    for side in (-1, 0, 1):
        # A leaning stroke is cut wider across, so it is as thick as the upright one.
        half = MAC_STROKE / 2 / (math.cos(lean) if side else 1)
        foot, top = mid + side * MAC_FEET, mid + side * MAC_TOPS
        # Pillow fills the last row and column it is given too, so those stop one short: the feet end sharp.
        y0, y1 = MAC_TOP * up, MAC_FOOT * up - 1
        d.polygon([((top - half) * up, y0), ((top + half) * up - 1, y0), ((foot + half) * up - 1, y1), ((foot - half) * up, y1)], fill=255)
    if running:
        x, y = MAC_DOT_AT
        d.ellipse(((x - MAC_DOT) * up, (y - MAC_DOT) * up, (x + MAC_DOT) * up - 1, (y + MAC_DOT) * up - 1), fill=255)
    img = Image.new("RGBA", (MAC_SIZE, MAC_SIZE), (0, 0, 0, 0))
    img.putalpha(mask.resize((MAC_SIZE, MAC_SIZE), Image.Resampling.BOX))
    return img


def save_all(here: Path) -> None:
    """Writes the four tray icons."""
    draw(32).save(here / "tray.png", optimize=True)
    draw(32, running=True).save(here / "tray-running.png", optimize=True)
    draw_mac().save(here / "tray-mac.png", optimize=True)
    draw_mac(running=True).save(here / "tray-mac-running.png", optimize=True)


if __name__ == "__main__":
    save_all(Path(__file__).parent)
