"""Makes Tilth's slanted typeface: the semibold one leaned over by a quarter of its height, as a browser leans a typeface that has no italic.

Run from blood/: python3 tools/slant.py
It writes app/fonts/TilthSlant-SemiBold.ttf with the Latin letters alone, without hints, since those are for upright stems. The licence (OFL 1.1)
lets a changed typeface be given on under another name, and app/fonts/IBMPlexSans-OFL.txt goes with both.
"""
from fontTools import subset
from fontTools.ttLib import TTFont

SRC = "app/fonts/IBMPlexSans-SemiBold.ttf"
OUT = "app/fonts/TilthSlant-SemiBold.ttf"
LEAN = 0.25
NAMES = {1: "Tilth Slant SemiBold", 2: "Regular", 3: "1.0;Tilth;TilthSlant-SemiBold", 4: "Tilth Slant SemiBold", 6: "TilthSlant-SemiBold", 16: "Tilth Slant", 17: "SemiBold"}

font = TTFont(SRC, recalcTimestamp=False)
opts = subset.Options(hinting=False, name_IDs=[0, 1, 2, 3, 4, 5, 6, 13, 14, 16, 17], layout_features=["kern", "mark", "mkmk", "ccmp"], drop_tables=["DSIG", "FFTM"])
cut = subset.Subsetter(opts)
cut.populate(unicodes=list(range(0x20, 0x7F)) + list(range(0xA0, 0x180)) + [0x2018, 0x2019, 0x201C, 0x201D, 0x2026])
cut.subset(font)

glyf = font["glyf"]
for name in glyf.keys():
    g = glyf[name]
    if g.isComposite():
        # The parts are leaned themselves; one set higher moves along by as much.
        for c in g.components:
            c.x += round(c.y * LEAN)
    elif g.numberOfContours > 0:
        g.coordinates.transform(((1, 0), (LEAN, 1)))
        g.coordinates.toInt()
for name in glyf.keys():
    g = glyf[name]
    g.recalcBounds(glyf)
    font["hmtx"][name] = (font["hmtx"][name][0], getattr(g, "xMin", 0) if g.numberOfContours else 0)
font["post"].italicAngle = -14.036
font["hhea"].caretSlopeRise, font["hhea"].caretSlopeRun = 4, 1
for rec in font["name"].names:
    if rec.nameID in NAMES:
        rec.string = NAMES[rec.nameID]
font.save(OUT)
