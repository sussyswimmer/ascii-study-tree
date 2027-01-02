"""Draws the garden's font with FreeType, unhinted, for the tests of pkg/scene/font.blood.

Run from blood/: python3 tools/vectors/font.py
It loads the FreeType library of this computer and writes pkg/scene/vectors/font.json: for each cell, every glyph's 8-bit coverage, row by row, one glyph
after another, deflated and in base64. It also builds a small font of the odd things a TrueType font may do, and draws that too.
"""
import base64
import ctypes as C
import ctypes.util
import io
import json
import os
import unicodedata
import zlib

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._g_l_y_f import GlyphComponent

FONT = "app/fonts/JetBrainsMono-Regular.ttf"
OUT = "pkg/scene/vectors/font.json"
NO_HINTING, NO_BITMAP = 1 << 1, 1 << 3
GRAY = 2
FINE = 8


class Outline(C.Structure):
    _fields_ = [("n_contours", C.c_short), ("n_points", C.c_short), ("points", C.c_void_p), ("tags", C.c_void_p), ("contours", C.c_void_p), ("flags", C.c_int)]


class Bitmap(C.Structure):
    _fields_ = [("rows", C.c_uint), ("width", C.c_uint), ("pitch", C.c_int), ("buffer", C.c_void_p), ("num_grays", C.c_ushort), ("pixel_mode", C.c_ubyte),
                ("palette_mode", C.c_ubyte), ("palette", C.c_void_p)]


class Generic(C.Structure):
    _fields_ = [("data", C.c_void_p), ("finalizer", C.c_void_p)]


class Box(C.Structure):
    _fields_ = [(n, C.c_long) for n in ("x_min", "y_min", "x_max", "y_max")]


class Metrics(C.Structure):
    _fields_ = [(n, C.c_long) for n in ("width", "height", "bx", "by", "advance", "vbx", "vby", "vadvance")]


class Slot(C.Structure):
    _fields_ = [("library", C.c_void_p), ("face", C.c_void_p), ("next", C.c_void_p), ("glyph_index", C.c_uint), ("generic", Generic), ("metrics", Metrics),
                ("linear_h", C.c_long), ("linear_v", C.c_long), ("adv_x", C.c_long), ("adv_y", C.c_long), ("format", C.c_int), ("bitmap", Bitmap),
                ("left", C.c_int), ("top", C.c_int), ("outline", Outline)]


class Face(C.Structure):
    _fields_ = [("num_faces", C.c_long), ("face_index", C.c_long), ("face_flags", C.c_long), ("style_flags", C.c_long), ("num_glyphs", C.c_long),
                ("family", C.c_char_p), ("style", C.c_char_p), ("num_fixed", C.c_int), ("fixed", C.c_void_p), ("num_charmaps", C.c_int), ("charmaps", C.c_void_p),
                ("generic", Generic), ("bbox", Box), ("units", C.c_ushort), ("ascender", C.c_short), ("descender", C.c_short), ("height", C.c_short),
                ("max_w", C.c_short), ("max_h", C.c_short), ("ul_pos", C.c_short), ("ul_thick", C.c_short), ("glyph", C.POINTER(Slot))]


class Matrix(C.Structure):
    _fields_ = [(n, C.c_long) for n in ("xx", "xy", "yx", "yy")]


ft = C.CDLL(ctypes.util.find_library("freetype"))
for name in ("FT_Outline_Translate", "FT_Outline_Transform"):
    getattr(ft, name).restype = None
ft.FT_Outline_Translate.argtypes = [C.c_void_p, C.c_long, C.c_long]
ft.FT_Outline_Transform.argtypes = [C.c_void_p, C.c_void_p]
ft.FT_Load_Char.argtypes = [C.c_void_p, C.c_ulong, C.c_int]
ft.FT_Set_Char_Size.argtypes = [C.c_void_p, C.c_long, C.c_long, C.c_uint, C.c_uint]
ft.FT_Outline_Get_Bitmap.argtypes = [C.c_void_p, C.c_void_p, C.c_void_p]
ft.FT_Get_Char_Index.argtypes = [C.c_void_p, C.c_ulong]
ft.FT_New_Memory_Face.argtypes = [C.c_void_p, C.c_char_p, C.c_long, C.c_long, C.c_void_p]


def ok(error):
    if error:
        raise SystemExit(f"FreeType error {error}")


library = C.c_void_p()
ok(ft.FT_Init_FreeType(C.byref(library)))


def open_face(data):
    """A face over a font's bytes, which the caller keeps for as long as it draws."""
    face = C.POINTER(Face)()
    ok(ft.FT_New_Memory_Face(library, data, len(data), 0, C.byref(face)))
    return face


def mask(face, cp, px, stretch, cell_w, cell_h, x, baseline):
    """A glyph's coverage in a cell. Drawn FINE times larger each way and averaged, so FreeType's own 1/64 pixel grid for points hardly shows."""
    units = face.contents.units
    ok(ft.FT_Set_Char_Size(face, units * 64, units * 64, 72, 72))
    ok(ft.FT_Load_Char(face, cp, NO_HINTING | NO_BITMAP))
    outline = C.byref(face.contents.glyph.contents.outline)
    k, w, h = FINE, cell_w * FINE, cell_h * FINE
    m = Matrix(round(k * px * stretch / units * 65536), 0, 0, round(k * px / units * 65536))
    ft.FT_Outline_Transform(outline, C.byref(m))
    ft.FT_Outline_Translate(outline, round(k * x * 64), round(k * (cell_h - baseline) * 64))
    fine = (C.c_ubyte * (w * h))()
    bitmap = Bitmap(h, w, w, C.cast(fine, C.c_void_p), 256, GRAY, 0, None)
    ok(ft.FT_Outline_Get_Bitmap(library, outline, C.byref(bitmap)))
    raw = bytes(fine)
    out = bytearray()
    for row in range(cell_h):
        lines = [raw[(row * k + i) * w:(row * k + i + 1) * w] for i in range(k)]
        out += bytes(round(sum(sum(line[col * k:col * k + k]) for line in lines) / (k * k)) for col in range(cell_w))
    return bytes(out)


def letters():
    """Every Vietnamese letter: the vowels with each of the five tones, in both cases, and the crossed d."""
    out = []
    for base in "aăâeêioôơuưy":
        for tone in ("", "\u0300", "\u0301", "\u0303", "\u0309", "\u0323"):
            low = unicodedata.normalize("NFC", base + tone)
            out += [low, low.upper()]
    return sorted({ord(c) for c in out + ["đ", "Đ"]} - set(range(128)))


# Printable ASCII, the box-drawing and block characters, and the Vietnamese letters.
GROUPS = [range(32, 127), range(0x2500, 0x25A0), letters()]
# The garden draws at 1.25 times the cell's height, with the advance squeezed to the cell's width, and capitals in the middle.
CELLS = [(7, 10), (8, 16), (14, 20), (16, 32)]


def odd_font():
    """A font of 2048 units with only the short character map, short offsets, no OS/2, and a glyph for each way an outline may be written."""

    def draw(*contours):
        pen = TTGlyphPen(None)
        for contour in contours:
            if contour[0] == "off":
                pen.qCurveTo(*contour[1:], None)
            else:
                pen.moveTo(contour[0])
                for p in contour[1:]:
                    pen.qCurveTo(*p) if isinstance(p[0], tuple) else pen.lineTo(p)
            pen.closePath()
        return pen.glyph()

    def made(*parts):
        glyph = draw()
        glyph.numberOfContours = -1
        glyph.components = []
        for name, flags, place, matrix in parts:
            c = GlyphComponent()
            c.glyphName, c.flags = name, flags
            if len(place) == 2:
                c.x, c.y = place
            else:
                c.firstPt, c.secondPt = place[:2]
            if matrix:
                c.transform = matrix
            glyph.components.append(c)
        return glyph

    flag = draw([(100, 0), (100, 1400), (900, 1100), (400, 800), (400, 0)])
    glyphs = {
        ".notdef": draw([(0, 0), (0, 2000), (1000, 2000), (1000, 0)]),
        "A": flag,
        # No point of a round lies on its line.
        "B": draw(("off", (600, 1400), (1100, 1400), (1100, 200), (600, 200), (100, 200), (100, 1400))),
        # Two boxes that lie over one another, and a hole.
        "C": draw([(100, 0), (100, 900), (700, 900), (700, 0)], [(400, 500), (400, 1400), (1100, 1400), (1100, 500)], [(200, 100), (400, 100), (400, 300), (200, 300)]),
        # Round the other way, far above and below the line.
        "D": draw([(100, -500), (1100, -500), ((1100, 1900), (600, 1900)), ((100, 1900), (100, 700))]),
        "E": made(("A", 0, (300, -200), None), ("B", 0, (-150, 400), ((0.5, 0), (0, 0.5)))),
        "F": made(("A", 0, (100, 1200), ((1.25, 0), (0, -0.75)))),
        "G": made(("A", 0, (900, 100), ((0.6, 0.6), (-0.6, 0.6)))),
        # The part's moves are scaled with it.
        "H": made(("A", 0x800, (400, 600), ((0.5, 0), (0, 0.75)))),
        # Point 2 of the part lands on point 1 of the first.
        "I": made(("A", 0, (0, 0), None), ("A", 0, (1, 2, None), ((-0.5, 0), (0, 0.5)))),
        "J": made(("E", 0, (20, 30), None), ("G", 0, (-60, 10), None)),
        "K": draw(),
    }
    order = list(glyphs)
    fb = FontBuilder(2048, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap({ord(n): n for n in order[1:]} | {0xE9: "A", 0xEA: "C", 0x2500: "B"})
    fb.setupGlyf(glyphs)
    table = fb.font["glyf"]
    fb.setupHorizontalMetrics({n: (1200 + 10 * i, getattr(table[n], "xMin", 0)) for i, n in enumerate(order)})
    fb.setupHorizontalHeader(ascent=1900, descent=-500, lineGap=100)
    fb.setupMaxp()
    fb.setupPost(keepGlyphNames=False)
    fb.font["maxp"].maxComponentDepth = 3
    out = io.BytesIO()
    fb.save(out)
    data = out.getvalue()
    f = TTFont(io.BytesIO(data))
    assert f["head"].indexToLocFormat == 0 and {t.format for t in f["cmap"].tables} == {4}
    return data


def drawn(face, cps, cells):
    for cell in cells:
        masks = [mask(face, cp, cell["px"], cell["stretch"], cell["w"], cell["h"], cell["x"], cell["baseline"]) for cp in cps]
        yield cell | {"masks": base64.b64encode(zlib.compress(b"".join(masks), 9)).decode()}


def main():
    with open(FONT, "rb") as f:
        data = f.read()
    face = open_face(data)
    cps = [cp for group in GROUPS for cp in group]
    missing = [cp for cp in cps if not ft.FT_Get_Char_Index(face, cp)]
    cells = []
    for w, h in CELLS:
        px = h * 1.25
        cells.append({"w": w, "h": h, "px": px, "stretch": w / (0.6 * px), "x": 0.0, "baseline": (h + 0.73 * px) / 2})
    # Off the grid, small and cut by every side of the cell.
    cells.append({"w": 9, "h": 11, "px": 19.3, "stretch": 1.0, "x": -1.6, "baseline": 10.4})
    f = face.contents
    out = {"units": f.units, "ascent": f.ascender, "descent": f.descender, "missing": missing, "cps": cps, "cells": list(drawn(face, cps, cells))}
    odd = odd_font()
    odd_face = open_face(odd)
    odd_cps = [ord(c) for c in "ABCDEFGHIJK\u00e9\u00ea\u2500"]
    places = [{"w": 20, "h": 30, "px": 24.0, "stretch": 1.0, "x": 2.0, "baseline": 21.0}, {"w": 9, "h": 12, "px": 17.5, "stretch": 0.8, "x": -1.25, "baseline": 8.5}]
    out["odd"] = {"font": base64.b64encode(odd).decode(), "cps": odd_cps, "cells": list(drawn(odd_face, odd_cps, places))}
    with open(OUT, "w") as file:
        json.dump(out, file, separators=(",", ":"))
    print(len(cps), "glyphs,", len(missing), "missing,", len(odd), "bytes of odd font,", os.path.getsize(OUT), "bytes")


main()
