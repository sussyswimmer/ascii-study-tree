"""Generate ASCII banners with pyfiglet. Dev-time only; output is committed."""
import pathlib
import pyfiglet

OUT = pathlib.Path(__file__).resolve().parent.parent / "assets" / "banners"
# Allowed charset (single width): ASCII, U+00A0, box drawing + blocks U+2500-259F, shapes ● ○ ◆ ◇ ★ ☆.
# Keep in sync with isAllowedChar in src/render/sprite-rules.ts.
SHAPES = (0x25CF, 0x25CB, 0x25C6, 0x25C7, 0x2605, 0x2606)
ALLOWED = lambda c: (
    0x20 <= ord(c) <= 0x7E or ord(c) == 0xA0 or 0x2500 <= ord(c) <= 0x259F or ord(c) in SHAPES
)

def make(text: str, font: str) -> str:
    lines = pyfiglet.figlet_format(text, font=font, width=200).rstrip("\n").split("\n")
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    w = max(len(l) for l in lines)
    lines = [l.rstrip().ljust(w) for l in lines]
    assert w <= 60, f"{text}: {w} columns, max 60"
    assert all(ALLOWED(c) for l in lines for c in l), f"{text}: disallowed character"
    return "\n".join(lines) + "\n"

if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "tilth.txt").write_text(make("TILTH", "standard"), encoding="utf-8", newline="\n")
    print("wrote", OUT / "tilth.txt")
