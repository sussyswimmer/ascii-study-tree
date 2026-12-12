// Glyph atlas. Each glyph + colour pair is rasterised once into an offscreen page,
// then copied with drawImage, so a frame never calls fillText per cell.

const SIDE = 32; // slots per page edge
const PER_PAGE = SIDE * SIDE;

export class GlyphAtlas {
  private readonly pages: CanvasRenderingContext2D[] = [];
  private readonly slots = new Map<string, number>();
  private readonly font: string;
  private readonly baseline: number;

  /** cw and ch are the cell size in device pixels. */
  constructor(
    readonly cw: number,
    readonly ch: number,
    family: string,
  ) {
    const probe = context(1, 1);
    // Size the font so one advance is exactly one cell wide; whole-pixel cells stay crisp at any DPR.
    probe.font = `100px "${family}", monospace`;
    const size = (cw / probe.measureText("M").width) * 100;
    this.font = `${size}px "${family}", monospace`;
    probe.font = this.font;
    const m = probe.measureText("M");
    const lineHeight = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    this.baseline = Math.round((ch - lineHeight) / 2 + m.fontBoundingBoxAscent);
  }

  draw(target: CanvasRenderingContext2D, glyph: string, fg: string, x: number, y: number): void {
    const key = glyph + fg;
    let slot = this.slots.get(key);
    if (slot === undefined) {
      slot = this.slots.size;
      this.slots.set(key, slot);
      this.rasterise(slot, glyph, fg);
    }
    const [page, sx, sy] = this.locate(slot);
    target.drawImage(page.canvas, sx, sy, this.cw, this.ch, x, y, this.cw, this.ch);
  }

  private locate(slot: number): [CanvasRenderingContext2D, number, number] {
    const n = slot % PER_PAGE;
    return [this.pages[Math.floor(slot / PER_PAGE)], (n % SIDE) * this.cw, Math.floor(n / SIDE) * this.ch];
  }

  private rasterise(slot: number, glyph: string, fg: string): void {
    if (slot % PER_PAGE === 0) {
      const page = context(SIDE * this.cw, SIDE * this.ch);
      page.font = this.font;
      page.textBaseline = "alphabetic";
      this.pages.push(page);
    }
    const [page, sx, sy] = this.locate(slot);
    page.save();
    page.beginPath();
    page.rect(sx, sy, this.cw, this.ch); // keep overshoot out of neighbouring slots
    page.clip();
    page.fillStyle = fg;
    page.fillText(glyph, sx, sy + this.baseline);
    page.restore();
  }
}

function context(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas is not available");
  return ctx;
}
