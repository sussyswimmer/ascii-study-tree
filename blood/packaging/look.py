"""What the try scripts need to look at, with Python's own library alone.

  look.py picture IN.ppm OUT.png   fails unless the garden is in the picture, and saves it as a PNG
  look.py seed tilth.db            prints the garden's seed, which an upgrade must not change
"""
import contextlib, pathlib, sqlite3, struct, sys, zlib


def picture(ppm, png):
    magic, width, height, top, pixels = pathlib.Path(ppm).read_bytes().split(maxsplit=4)
    w, h = int(width), int(height)
    if magic != b"P6" or top != b"255" or len(pixels) != w * h * 3:
        sys.exit("this is no picture")
    # The garden is glyphs on black: some of it lit, never all of it.
    lit = sum(1 for i in range(1, len(pixels), 3) if pixels[i] > 60) / (w * h)
    rows = b"".join(b"\0" + pixels[y * w * 3:(y + 1) * w * 3] for y in range(h))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    pathlib.Path(png).write_bytes(
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
    if not 0.02 < lit < 0.9:
        sys.exit(f"no garden in it: {lit:.1%} of it is lit")
    print(f"{w}x{h}, {lit:.0%} of it lit")


def seed(path):
    uri = pathlib.Path(path).resolve().as_uri() + "?mode=ro"
    with contextlib.closing(sqlite3.connect(uri, uri=True)) as db:
        print(db.execute("SELECT seed FROM tree").fetchone()[0])


{"picture": picture, "seed": seed}[sys.argv[1]](*sys.argv[2:])
