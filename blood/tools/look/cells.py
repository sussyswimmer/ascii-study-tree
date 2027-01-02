"""Compares two pictures of the garden cell by cell: python3 tools/look/cells.py A.png B.png [cell width, height in pixels] [--diff OUT.png]

Says which share of the inked cells differ in their glyph, and which in colour alone. Two engines draw the same letter a little
differently, so glyphs are matched by how alike their shapes are, and a / and its mirror \\ count as one: their ink is so nearly the
same that the ramp may choose either. --diff writes A over B, darkened, with the cells that differ in red. Needs numpy and Pillow."""
import argparse

import numpy as np
from PIL import Image

INK = 14  # a cell no brighter than this is empty
ALIKE = 0.72  # two glyphs whose shapes agree less than this are two glyphs


def agree(u, v):
    u, v = u - u.mean(), v - v.mean()
    return (u * v).sum() / max(1e-9, np.sqrt((u * u).sum() * (v * v).sum()))


def main():
    ask = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ask.add_argument("a")
    ask.add_argument("b")
    ask.add_argument("cell", nargs="*", type=int, default=[7, 10])
    ask.add_argument("--diff")
    said = ask.parse_args()
    cw, ch = said.cell or [7, 10]
    a, b = (np.array(Image.open(f).convert("RGB")).astype(float) for f in (said.a, said.b))
    if a.shape != b.shape:
        raise SystemExit(f"the pictures are not one size: {a.shape[1]}x{a.shape[0]} and {b.shape[1]}x{b.shape[0]}")
    high, wide, _ = a.shape
    cols, rows = wide // cw, high // ch
    left, top = (wide - cols * cw) // 2, (high - rows * ch) // 2
    bad = np.zeros((rows, cols))
    inked = glyph = colour = 0
    for r in range(rows):
        for c in range(cols):
            y, x = top + r * ch, left + c * cw
            p, q = a[y : y + ch, x : x + cw], b[y : y + ch, x : x + cw]
            pm, qm = p.max(2), q.max(2)
            if max(pm.max(), qm.max()) < INK:
                continue
            inked += 1
            if min(pm.max(), qm.max()) < INK * 0.6:
                same = False
            else:
                mirrored = [np.roll(qm[:, ::-1], d, 1) for d in (-1, 0, 1)]
                same = max(agree(pm, m) for m in [qm, *mirrored]) >= ALIKE
            if not same:
                glyph += 1
                bad[r, c] = 1
                continue
            pc, qc = p.reshape(-1, 3)[pm.argmax()], q.reshape(-1, 3)[qm.argmax()]
            if abs(pc - qc).max() > max(INK, 0.12 * max(pm.max(), qm.max())):
                colour += 1
                bad[r, c] = 1
    n = max(1, inked)
    print(f"{cols * rows} cells, {inked} inked: glyph differs in {100 * glyph / n:.2f} %, colour alone in {100 * colour / n:.2f} %")
    if said.diff:
        red = np.zeros((high, wide))
        red[top : top + rows * ch, left : left + cols * cw] = np.kron(bad, np.ones((ch, cw)))
        both = red[..., None] * np.array([255, 40, 40]) + (1 - red[..., None]) * a * 0.5
        Image.fromarray(both.clip(0, 255).astype(np.uint8)).save(said.diff)


main()
