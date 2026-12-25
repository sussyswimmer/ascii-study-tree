// Software renderer: meshes to supersampled depth buffer, depth buffer to glyph cells, glyph masks to one pixel buffer.

import { type Camera, sees, type View, viewOf } from "./camera";
import { BUSH, type Mesh, PALETTE, SOLID, SPECK, TONES, WIND_STEPS } from "./garden";
import { DROP, type Drop } from "./rain";
import { GLYPHS, LEVELS, pickRamp } from "./ramp";

/** Shades per colour. Colour is quantised to this many steps per tone. */
const SHADES = 16;
/** Light above 1 is kept up to this much, for rims and fresh growth. */
const OVER = 1.25;
/** Depth samples per cell, across and down. Coverage of a cell sets how heavy its glyph is, so edges thin out. */
const SSX = 2;
const SSY = 2;
/** Font size as a share of the cell height: capitals come out about nine tenths of a cell tall. */
const FILL = 1.25;
/** Glyph masks are this much bolder than the font draws them. In small cells the strokes are too faint otherwise. */
const GAIN = 1.5;
/** Samples this close behind the nearest one share its cell's light. */
const NEAR_BAND = 0.25;
/** Stands for "nothing here" in the depth buffers. */
const FAR = 1e9;
/** How far behind a halo mesh's cell a neighbour must be to be cut away for its outline, in world units: what stands level with it stays. */
const HALO_GAP = 0.25;
/** The per-cell mark of an outline cell; halo numbers run below it. */
const OUTLINE = 255;
/** Light a vertex sinks to at the far edge of the view, and the light below which a cell counts as fading. Shading alone never goes that low. */
const FADE = 4;
const FADE_FROM = -0.5;
/** The wake's edge: the band inside its radius where cells come out one by one, as a width at the start and a share of the radius, in world units. */
const WAKE_SOFT = 0.5;
const WAKE_SOFT_SHARE = 0.12;
/** Its bright front: how wide it is behind the edge (and how much wider per unit of radius), the light it adds and how many ramp levels heavier its glyphs get. */
const WAKE_FRONT = 0.9;
const WAKE_FRONT_SHARE = 0.1;
const WAKE_LIGHT = 1.0;
const WAKE_LEVELS = 4;
/** The sky comes out cell by cell: each cell takes this share of the whole to reach its full colour. */
const SKY_STEP = 0.3;
/** The ripple's ring: how far it spreads and how wide its crest is, in world units. */
const RIPPLE_REACH = 6;
const RIPPLE_WIDTH = 1;
/** How much light the crest adds, and how many ramp levels heavier its glyphs get. */
const RIPPLE_LIGHT = 1.2;
const RIPPLE_LEVELS = 6;
/** Cell steps toward the lamp that are checked for something casting a shadow, and how dark each makes it. */
const SHADOW_STEPS = [
  [1, 1, 0.42],
  [3, 2, 0.3],
  [4, 3, 0.2],
];

/** A letter wider than this many cells, squeezed as the ramp's glyphs are, takes two cells: CJK letters do, Latin ones never. */
const WIDE = 1.3;

/** The ink a label's text is fitted to the cell by: the brackets reach highest and lowest, with every tail between them. */
const NAME_INK = "[]gjpqy";

/** Where text sits in a cell: capitals centred top to bottom. */
const baselineFor = (ch: number, ascent: number): number => (ch + ascent) / 2;

/**
 * Joining, right-to-left and headline scripts: a label in one is drawn whole, so the browser can order, join and shape its letters, and a word's headline
 * (Devanagari, Bengali) runs unbroken.
 */
const WHOLE =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Adlam}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Tibetan}\p{Script=Myanmar}\p{Script=Khmer}]/u;

const ASCII = /^[\x20-\x7e]+$/;
/** The least a whole-drawn run is squeezed across, as a share of its natural width. */
const WHOLE_SQUEEZE = 0.85;

/**
 * Cuts a label into runs of plain ASCII, runs in a script drawn whole (words of one such script with the spaces between them), and single other letters.
 */
function textPieces(text: string): { kind: "ascii" | "whole" | "letter"; segment: string }[] {
  const out: { kind: "ascii" | "whole" | "letter"; segment: string }[] = [];
  const letters = graphemes(text);
  for (let i = 0; i < letters.length; i++) {
    const g = letters[i];
    const kind = WHOLE.test(g) ? "whole" : ASCII.test(g) ? "ascii" : "letter";
    const prev = out[out.length - 1];
    // A space between two words drawn whole belongs to them, so the browser lays the phrase out as one.
    if (kind === "ascii" && g === " " && prev?.kind === "whole") {
      let j = i;
      while (letters[j] === " ") j++;
      if (j < letters.length && WHOLE.test(letters[j])) {
        prev.segment += letters.slice(i, j).join("");
        i = j - 1;
        continue;
      }
    }
    if (prev && kind !== "letter" && prev.kind === kind) prev.segment += g;
    else out.push({ kind, segment: g });
  }
  return out;
}

/** A text's letters, keeping an accented letter or an emoji sequence whole where the engine can tell. */
const graphemes = (text: string): string[] =>
  typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((s) => s.segment) : [...text];

/** The rain's colour, a pale blue that reads on black by day and by night. */
const RAIN_RGB = pack([0.62, 0.74, 0.92], 1);

/** What shows where the mesh leaves a gap: the sky. One entry per cell, row by row. */
export interface Backdrop {
  /** Ramp level plus one. 0 leaves the cell black. */
  level: Uint8Array;
  /** Colour, packed like the colour table. */
  rgb: Uint32Array;
}

/** A shell spreading from a point in the world, seen as a ring where it crosses the ground. age runs from 0, when it starts, to 1, when it is gone. */
export interface Ripple {
  x: number;
  y: number;
  z: number;
  age: number;
}

/**
 * The opening's wake (opening.ts): a sphere of light spreading from a place in the world. Nothing outside it is drawn; its edge comes out cell by
 * cell, and just inside it runs a bright front.
 */
export interface Wake {
  x: number;
  y: number;
  z: number;
  /** The sphere's radius, in world units. */
  r: number;
  /** How bright the front is, 0 to 1. */
  crest: number;
}

/** One glyph laid over the picture in a cell, in its own colour: a cell of the opening's seed of light. It takes the place of whatever the cell held. */
export interface Mark {
  col: number;
  row: number;
  glyph: string;
  /** Colour, packed like the colour table. */
  rgb: number;
}

/** What only the opening asks of a frame: how much of the sky is out yet (0 to 1; left out, all of it), and the seed's cells. */
export interface Veil {
  sky?: number;
  marks?: readonly Mark[];
}

/** A line of text laid over the picture, starting at a cell. It is drawn on a black plate one cell wider on each side, so it reads over anything. */
export interface Label {
  col: number;
  row: number;
  text: string;
  /** Colour, packed like the colour table. */
  rgb: number;
  /** How far the label has faded, 1 when not at all. Its black plate fades with it, so a dim far label does not hide brighter land behind it. */
  light?: number;
}

/** Scatters a cell's place into 0 to 1, the same on every frame, so far ground thins out cell by cell without flicker. */
const grain = (col: number, row: number): number => ((((col * 73856093) ^ (row * 19349663)) >>> 0) % 101) / 101;

/** Another scatter of the cells, so the sky does not come out in the order the far land thins. */
const grain2 = (col: number, row: number): number => ((((col * 83492791) ^ (row * 2971215073)) >>> 0) % 89) / 89;

/** Ramp level for a cell's light and its coverage, both 0 to 1. The 2 by 2 threshold turns each step between glyphs into an even hatch. */
export function levelFor(lit: number, cover: number, col: number, row: number): number {
  const weight = (0.3 + 0.7 * lit ** 0.9) * (0.3 + 0.7 * cover) * LEVELS + (((col & 1) * 2 + (row & 1) * 3) & 3) * 0.25 - 0.375;
  return weight < 0 ? 0 : weight >= LEVELS ? LEVELS - 1 : weight | 0;
}

/** A colour (rgb, 0 to 1) at a light from 0 to 1, packed 0x00BBGGRR. Unlit colour keeps a little of itself, as on the mesh. */
export function pack(c: ArrayLike<number>, lit: number): number {
  const [r, g, b] = [0, 1, 2].map((i) => Math.round(Math.min(1, c[i] * (0.22 + 0.78 * Math.min(1, lit))) * 255));
  return (b << 16) | (g << 8) | r;
}

export class Raster {
  cols = 0;
  rows = 0;
  /** Cells, triangles and meshes drawn in the last frame, and the triangles and vertices of those meshes. */
  filled = 0;
  drawn = 0;
  shown = 0;
  tris = 0;
  verts = 0;
  /** The glyph ramp picked from the font, lightest first. */
  glyphs = "";
  // Per depth sample, reused every frame.
  private zs = new Float32Array(0);
  private ls = new Float32Array(0);
  private ms = new Uint16Array(0);
  /** The halo number of the mesh that drew each sample (0 for none). */
  private hs = new Uint8Array(0);
  // Per cell, reused every frame.
  private cz = new Float32Array(0);
  private cl = new Float32Array(0);
  private cm = new Uint16Array(0);
  private cc = new Uint8Array(0);
  /** Per cell: the halo number of the nearest mesh (0 for none), or OUTLINE where the cell is part of the outline around one. */
  private ch_ = new Uint8Array(0);
  /** Whether the last render drew any halo mesh, so paint can skip the outline pass. */
  private haloed = false;
  // Per vertex scratch, reused for every mesh: screen place in samples, depth, light. It grows to the largest mesh seen.
  private sx = new Float32Array(0);
  private sy = new Float32Array(0);
  private sz = new Float32Array(0);
  private sl = new Float32Array(0);
  /** Per vertex, while a wake crosses its mesh: 1 when it lies outside the wake. */
  private so = new Uint8Array(0);
  private readonly wave = new Float32Array(WIND_STEPS);
  /** Packed 0x00BBGGRR per colour and shade, for the part of the shared palette made so far. */
  private colours: Uint32Array = new Uint32Array(0);
  /** The camera of the last render, kept so paint can place a cell back in the world. */
  private cam: Camera | undefined;
  private view: View | undefined;
  /** The wake of the last render, if one was still spreading. */
  private wake: Wake | undefined;
  // Glyph alpha masks and the frame's pixels.
  private masks = new Uint8Array(0);
  private image: ImageData | undefined;
  private pixels = new Uint32Array(0);
  private cw = 1;
  private ch = 1;
  /** Shadow steps grow with zoom, so a shadow keeps its size in the world. */
  private reach = 1;
  /** Alpha masks of the label texts drawn so far at this cell size, each a whole number of cells wide. */
  private readonly texts = new Map<string, { cells: number; alpha: Uint8Array }>();
  private family = "monospace";

  /** A cell's height in device pixels. */
  get rowPx(): number {
    return this.ch;
  }

  /** Depth of what was drawn in a cell by the last paint, or 0 where nothing was. */
  depthAt(col: number, row: number): number {
    const z = col >= 0 && row >= 0 && col < this.cols && row < this.rows ? this.cz[row * this.cols + col] : FAR;
    return z < FAR ? z : 0;
  }

  /** Sizes the grid for a canvas of width by height device pixels, with cells of cw by ch device pixels. */
  resize(width: number, height: number, cw: number, ch: number, family: string): void {
    this.cw = cw;
    this.ch = ch;
    this.family = family;
    this.texts.clear();
    this.cols = Math.floor(width / cw);
    this.rows = Math.floor(height / ch);
    const cells = this.cols * this.rows;
    this.zs = new Float32Array(cells * SSX * SSY);
    this.ls = new Float32Array(cells * SSX * SSY);
    this.ms = new Uint16Array(cells * SSX * SSY);
    this.hs = new Uint8Array(cells * SSX * SSY);
    this.cz = new Float32Array(cells);
    this.cl = new Float32Array(cells);
    this.cm = new Uint16Array(cells);
    this.cc = new Uint8Array(cells);
    this.ch_ = new Uint8Array(cells);
    this.image = new ImageData(width, height);
    this.pixels = new Uint32Array(this.image.data.buffer);

    // The ramp is picked from the real font by weighing each glyph's ink, so a step up in light is always a step up in ink.
    const all = GLYPHS;
    const scratch = document.createElement("canvas");
    scratch.width = cw * all.length;
    scratch.height = ch;
    const sctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!sctx) throw new Error("2D canvas is not available");
    // Capitals fill the cell, whose shape is the letter's own (theme.ts CELL), so the advance is hardly squeezed: at its natural size the font leaves a
    // good part of every row empty.
    sctx.font = `${ch * FILL}px "${family}", monospace`;
    sctx.fillStyle = "#ffffff";
    const m = sctx.measureText("H");
    const baseline = baselineFor(ch, m.actualBoundingBoxAscent);
    all.forEach((glyph, g) => {
      sctx.save();
      sctx.beginPath();
      sctx.rect(g * cw, 0, cw, ch); // keep overshoot out of the next glyph
      sctx.clip();
      sctx.translate(g * cw, 0);
      sctx.scale(cw / m.width, 1);
      sctx.fillText(glyph, 0, baseline);
      sctx.restore();
    });
    const rgba = sctx.getImageData(0, 0, scratch.width, ch).data;
    const alpha = (g: number, x: number, y: number): number => rgba[(y * scratch.width + g * cw + x) * 4 + 3];
    const ink: number[] = [];
    // Evenness is 1 when ink is spread over every row and column: glyphs that sit in two rows rule a surface with scanlines.
    const even: number[] = [];
    const spread = (parts: number[], sum: number): number => 1 - parts.reduce((a, b) => a + Math.abs(b / sum - 1 / parts.length), 0) / 2;
    all.forEach((_, g) => {
      const rowInk = new Array<number>(ch).fill(0);
      const colInk = new Array<number>(cw).fill(0);
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          rowInk[y] += alpha(g, x, y);
          colInk[x] += alpha(g, x, y);
        }
      }
      const sum = rowInk.reduce((a, b) => a + b, 0);
      // A glyph whose ink lies in a single row is a lone dash, or was cut down to one by the cell (WebKit draws '_' a pixel lower than Chromium, leaving a
      // sliver of it): as the faintest glyph it would rule the dimmest surfaces with lines, so it is not a glyph of the ramp.
      const sliver = rowInk.filter((v) => v > 0).length === 1;
      ink.push(sliver ? 0 : sum);
      even.push(sum ? spread(rowInk, sum) * spread(colInk, sum) : 0);
    });
    // Which glyphs is ramp.ts's choice: the house's own, wherever this engine's ink lets them serve, so every engine draws the garden in the same glyphs.
    const picked = pickRamp(ink, even);
    this.glyphs = picked.map((g) => all[g]).join("");
    // Only the alpha is kept. Colour is applied at blit time, so a dozen masks serve every colour on screen.
    this.masks = new Uint8Array(LEVELS * cw * ch);
    // A font with fewer than twelve weights to give (never the bundled one) ends on its heaviest glyph.
    for (let level = 0; level < LEVELS && picked.length > 0; level++) {
      const g = picked[Math.min(level, picked.length - 1)];
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) this.masks[(level * ch + y) * cw + x] = Math.min(255, alpha(g, x, y) * GAIN);
      }
    }
  }

  /** Cells a label's text takes. */
  cellsOf(text: string): number {
    return this.textMask(text).cells;
  }

  /**
   * A text as one alpha mask, drawn the way the ramp's glyphs are: capitals fill the cell and the advance is squeezed to the cell's width.
   * A name (more than one letter) is drawn smaller, so its tails and brackets are whole and its letters keep their shape, each in the middle of its cell.
   * The text is cut into pieces, each on whole cells, so a label in any script keeps to the grid:
   * - plain ASCII is drawn a letter a cell;
   * - a run in a joining, right-to-left or headline script is drawn whole, so the browser orders, joins and shapes it, fitted to the cell's height and
   *   given the cells it then needs;
   * - any other letter (a grapheme, so an accented letter or an emoji sequence stays whole) gets a cell, or two when it is wide, as CJK letters are. A wide
   *   letter is centred in its cells and shrunk to fit when taller; a narrow one keeps the name's baseline and, if its ink rises more than a pixel above the
   *   cell (an accented capital), is pressed down onto the baseline until it fits. Letters the bundled font lacks come from the system's fonts.
   */
  private textMask(text: string): { cells: number; alpha: Uint8Array } {
    const known = this.texts.get(text);
    if (known) return known;
    const { cw, ch } = this;
    const scratch = document.createElement("canvas");
    const probe = scratch.getContext("2d", { willReadFrequently: true });
    if (!probe) throw new Error("2D canvas is not available");
    const font = `${ch * FILL}px "${this.family}", monospace`;
    probe.font = font;
    const m = probe.measureText("H");
    const squeeze = cw / m.width;
    // A name is drawn a little shorter than the ramp's glyphs, so the tails of g, j, p, q and y and the feet of its brackets stand in the cell. One measure
    // for every name, so its pieces keep one size and one baseline. A lone glyph (a raindrop, the opening's marks) is drawn as the ramp's are.
    const tall = probe.measureText(NAME_INK);
    const rise = tall.actualBoundingBoxAscent, tail = tall.actualBoundingBoxDescent;
    const name = text.length > 1;
    const short = name ? Math.min(1, ch / (rise + tail + 1)) : 1;
    const baseline = name ? Math.round((ch + (rise - tail) * short) / 2) : baselineFor(ch, m.actualBoundingBoxAscent);
    // Scripts drawn whole come from system fonts whose letters need more room than the bundled font's advance gives.
    const wholeSqueeze = Math.max(squeeze, WHOLE_SQUEEZE);
    const pieces = textPieces(text).map(({ kind, segment }) => {
      const size = probe.measureText(segment);
      const up = size.actualBoundingBoxAscent, down = size.actualBoundingBoxDescent;
      if (kind === "ascii") return { kind, segment, cells: segment.length, sx: squeeze * short, sy: short, y: baseline, width: cw * short };
      // A pixel of margin top to bottom, since measured heights are rounded.
      const fit = Math.min(1, ch / (up + down + 1));
      const centre = (k: number): number => (ch - (up + down) * k) / 2 + up * k;
      if (kind === "whole") {
        const width = size.width * wholeSqueeze * fit;
        return { kind, segment, cells: Math.max(1, Math.ceil(width / cw - 0.01)), sx: wholeSqueeze * fit, sy: fit, y: centre(fit), width };
      }
      const width = size.width * squeeze;
      const cells = width > cw * WIDE ? 2 : 1;
      const room = cells * cw;
      if (cells === 2) {
        const k = Math.min(fit, width > room ? room / width : 1);
        return { kind, segment, cells, sx: squeeze * k, sy: k, y: centre(k), width: width * k };
      }
      const k = width > room ? room / width : 1;
      const press = up * short > baseline + 1 ? baseline / up : short;
      return { kind, segment, cells, sx: squeeze * k * short, sy: press, y: baseline, width: width * k * short };
    });
    const cells = Math.max(1, pieces.reduce((n, piece) => n + piece.cells, 0));
    scratch.width = cells * cw;
    scratch.height = ch;
    // Sizing a canvas resets its state.
    probe.font = font;
    probe.fillStyle = "#ffffff";
    let at = 0;
    const draw = (piece: { sx: number; sy: number; y: number; width: number }, segment: string, cells: number): void => {
      const room = cells * cw;
      probe.save();
      probe.beginPath();
      probe.rect(at * cw, 0, room, ch);
      probe.clip();
      // Centred in its cells when narrower than them.
      probe.translate(at * cw + (room - piece.width) / 2, piece.y);
      probe.scale(piece.sx, piece.sy);
      probe.fillText(segment, 0, 0);
      probe.restore();
      at += cells;
    };
    for (const piece of pieces) {
      if (piece.kind === "ascii") for (const letter of piece.segment) draw(piece, letter, 1);
      else draw(piece, piece.segment, piece.cells);
    }
    const rgba = probe.getImageData(0, 0, scratch.width, ch).data;
    const alpha = new Uint8Array(scratch.width * ch);
    for (let i = 0; i < alpha.length; i++) alpha[i] = Math.min(255, rgba[i * 4 + 3] * GAIN);
    const made = { cells, alpha };
    this.texts.set(text, made);
    return made;
  }

  /** The cell a place in the world is drawn in by the last render, as fractions of a cell from the grid's top left, with its depth. Nothing for a place behind the eye. */
  cellOf(x: number, y: number, z: number): [col: number, row: number, depth: number] | undefined {
    const { cam, view } = this;
    if (!cam || !view) return undefined;
    return this.cellFrom(cam, view, x, y, z);
  }

  /** The cell a place in the world is drawn in on this grid by a camera, before it renders (the animals' frame, from its first): as cellOf. */
  cellFrom(cam: Camera, view: View, x: number, y: number, z: number): [col: number, row: number, depth: number] | undefined {
    const dx = x - cam.target[0], dy = y - cam.target[1], dz = z - cam.target[2];
    const depth = cam.dist - (dx * view.bx + dy * view.by + dz * view.bz);
    if (depth < 1) return undefined;
    const inv = cam.focal / depth;
    return [((this.cols * this.cw) / 2 + (dx * view.rx + dz * view.rz) * inv) / this.cw, ((this.rows * this.ch) / 2 - (dx * view.ux + dy * view.uy + dz * view.uz) * inv) / this.ch, depth];
  }

  /**
   * Fills the depth samples for one frame from the meshes that can be seen. time is in seconds and moves the wind.
   * glint is extra light on the newest growth of a mesh that has some: it rises to its full strength when growth arrives and fades to 0.
   */
  render(cam: Camera, grow: number, time: number, meshes: Mesh[], glint = 0, wake?: Wake): void {
    const { zs, wave } = this;
    zs.fill(FAR);
    this.haloed = false;
    for (let i = 0; i < WIND_STEPS; i++) wave[i] = Math.sin(time * 1.1 + (i / WIND_STEPS) * Math.PI * 2);
    if (this.colours.length < (PALETTE.length / 3) * SHADES) this.colours = colourTable(PALETTE, this.colours);
    const view = viewOf(cam);
    this.cam = cam;
    this.view = view;
    this.reach = Math.max(1, Math.min(3, Math.round(cam.home / cam.dist)));
    this.drawn = this.shown = this.tris = this.verts = 0;
    // A wake that has passed everything the camera can show is no wake: the frame costs what any other does.
    const lit = wake !== undefined && wake.r < Math.hypot(cam.target[0] - wake.x, cam.target[1] - wake.y, cam.target[2] - wake.z) + cam.dist + cam.farFrom + cam.farDepth;
    this.wake = lit ? wake : undefined;
    for (const mesh of meshes) {
      // Before the wake has begun to spread nothing is lit at all.
      if (lit && wake.r <= 0) break;
      if (!sees(cam, view, mesh.ball[0], mesh.ball[1], mesh.ball[2], mesh.ball[3])) continue;
      // What the wake has not reached is not drawn at all; what it is crossing is cut triangle by triangle, and then cell by cell in paint.
      let dark = 0;
      if (lit) {
        const d = Math.hypot(mesh.ball[0] - wake.x, mesh.ball[1] - wake.y, mesh.ball[2] - wake.z);
        if (d - mesh.ball[3] >= wake.r) continue;
        if (d + mesh.ball[3] > wake.r) dark = wake.r * wake.r;
      }
      if (mesh.verts > this.sx.length) {
        this.sx = new Float32Array(mesh.verts);
        this.sy = new Float32Array(mesh.verts);
        this.sz = new Float32Array(mesh.verts);
        this.sl = new Float32Array(mesh.verts);
        this.so = new Uint8Array(mesh.verts);
      }
      this.drawn += this.project(mesh, cam, view, mesh.grow ?? grow, glint, dark);
      this.shown++;
      this.tris += mesh.tris;
      this.verts += mesh.verts;
    }
  }

  /** Projects one mesh into the depth samples. Returns how many of its triangles landed in the window. */
  private project(mesh: Mesh, cam: Camera, view: View, grow: number, glint: number, dark = 0): number {
    const { zs, ls, ms, hs, sx, sy, sz, sl, wave, cols, rows, cw, ch } = this;
    const { pos, from, via, nrm, birth, span, ao, sway, gust, kind, tone, verts, index, ramp, tris } = mesh;
    const { bx, by, bz, rx, rz, ux, uy, uz } = view;
    const cy = rx, sn = -rz;
    // The key light rides with the camera, high and to the left, like a turntable under a fixed lamp.
    const ll = Math.hypot(0.5, 0.7, 0.55);
    const lx = (-0.5 * cy + 0.55 * sn) / ll, ly = 0.7 / ll, lz = (0.5 * sn + 0.55 * cy) / ll;
    const tx = cam.target[0], ty = cam.target[1], tz = cam.target[2];
    const { dist, focal, farFrom, farDepth } = cam;
    const near = cam.near ?? 1;
    const subX = SSX / cw, subY = SSY / ch;
    const SW = cols * SSX, SH = rows * SSY;
    const halfW = (cols * cw) / 2;
    const halfH = (rows * ch) / 2;
    const fogNear = dist - cam.hazeFrom;
    const fogDepth = cam.hazeDepth;
    // A part that has just arrived on its own (a new base plant) glints whole.
    const lift = mesh.glint ?? 0;
    // A moving part (an animal's) is turned and moved into place as a whole.
    const xf = mesh.pose;
    // A halo mesh marks the samples it wins; any other mesh nearer clears them.
    const halo = mesh.halo !== undefined && mesh.halo > 0 && mesh.halo < OUTLINE ? mesh.halo | 0 : 0;
    if (halo) this.haloed = true;
    // A mesh the wake is crossing: its vertices outside the sphere are marked, and a triangle wholly outside is left out.
    const out = this.so;
    const wake0 = this.wake?.x ?? 0, wake1 = this.wake?.y ?? 0, wake2 = this.wake?.z ?? 0;

    for (let i = 0; i < verts; i++) {
      const b = birth[i];
      if (grow < b) {
        sz[i] = 0;
        continue;
      }
      const j = i * 3;
      let x = pos[j], y = pos[j + 1], z = pos[j + 2];
      let young = 0;
      const k = (grow - b) / span[i];
      if (k < 1) {
        // Ease out along a curve from the starting place, through the control, to rest.
        const e = 1 - (1 - k) * (1 - k);
        const a = (1 - e) * (1 - e), m = 2 * e * (1 - e), c = e * e;
        x = a * from[j] + m * via[j] + c * x;
        y = a * from[j + 1] + m * via[j + 1] + c * y;
        z = a * from[j + 2] + m * via[j + 2] + c * z;
        young = 1 - k;
      }
      const pk = kind[i];
      const g = gust[i];
      const s = sway[i];
      x += s * wave[g];
      z += s * 0.6 * wave[(g + 16) & 63];
      if (pk === SPECK) y += s * wave[(g * 3 + 40) & 63];
      if (xf) {
        const px = x, py = y, pz = z;
        x = xf[0] * px + xf[1] * py + xf[2] * pz + xf[9];
        y = xf[3] * px + xf[4] * py + xf[5] * pz + xf[10];
        z = xf[6] * px + xf[7] * py + xf[8] * pz + xf[11];
      }

      const dx = x - tx, dy = y - ty, dz = z - tz;
      const zc = dist - (dx * bx + dy * by + dz * bz);
      if (zc < near) {
        sz[i] = 0;
        continue;
      }
      const inv = focal / zc;
      sx[i] = (halfW + (dx * rx + dz * rz) * inv) * subX;
      sy[i] = (halfH - (dx * ux + dy * uy + dz * uz) * inv) * subY;
      sz[i] = zc;
      if (dark > 0) {
        const wx = x - wake0, wy = y - wake1, wz = z - wake2;
        out[i] = wx * wx + wy * wy + wz * wz > dark ? 1 : 0;
      }

      let nx = nrm[j], ny = nrm[j + 1], nz = nrm[j + 2];
      if (xf) {
        const ax = nx, ay = ny, az = nz;
        nx = xf[0] * ax + xf[1] * ay + xf[2] * az;
        ny = xf[3] * ax + xf[4] * ay + xf[5] * az;
        nz = xf[6] * ax + xf[7] * ay + xf[8] * az;
        // The pose may scale as well as turn (an animal drawn larger than it was built), so the normal is brought back to unit length.
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
      }
      let ndv = nx * bx + ny * by + nz * bz;
      let ndl = nx * lx + ny * ly + nz * lz;
      let shade: number;
      if (pk === SOLID) {
        shade = 0.2 + 0.8 * (ndl > 0 ? ndl : 0) + 0.1 * (ndv > 0 ? ndv : 0);
      } else if (pk === BUSH) {
        // Wrapped light: the clump's shaded side falls off slowly instead of going black.
        const wrap = (ndl + 0.35) / 1.35;
        shade = 0.34 + 0.66 * (wrap > 0 ? wrap : 0);
      } else if (pk === SPECK) {
        shade = 0.7 + 0.5 * wave[(g * 5 + 9) & 63];
      } else {
        if (ndv < 0) {
          ndv = -ndv;
          ndl = -ndl;
        }
        // Light from behind still comes through a petal, only weaker. Faces seen edge-on pick up a rim.
        shade = 0.3 + (ndl > 0 ? 0.7 * ndl : -0.3 * ndl) + 0.22 * (1 - ndv) * (1 - ndv);
      }
      const fog = (zc - fogNear) / fogDepth;
      shade *= ao[i] * (1 - 0.5 * (fog < 0 ? 0 : fog > 1 ? 1 : fog));
      // Past the far edge light runs down to -FADE, which paint reads as a cell to thin out and then drop.
      if (zc > farFrom) {
        const gone = zc >= farFrom + farDepth ? 1 : (zc - farFrom) / farDepth;
        shade -= gone * (shade + FADE);
      }
      sl[i] = shade + young * 0.6 + lift; // new growth flashes as it arrives
    }
    // A mesh that stands back keeps only a share of its light. No garden mesh does (the widget's picture: the branches it is not looking at).
    const dim = mesh.dim;
    if (dim !== undefined && dim !== 1) {
      for (let i = 0; i < verts; i++) if (sl[i] > 0) sl[i] *= dim;
    }
    // The newest growth of a tree that has just grown glints once.
    const fresh = mesh.fresh;
    if (fresh && glint > 0) {
      for (let i = 0; i < verts; i++) if (fresh[i] !== 0) sl[i] += glint;
    }

    let drawn = 0;
    for (let tri = 0; tri < tris; tri++) {
      const ia = index[tri * 3], ib = index[tri * 3 + 1], ic = index[tri * 3 + 2];
      const za = sz[ia], zb = sz[ib], zc = sz[ic];
      if (za === 0 || zb === 0 || zc === 0) continue;
      if (dark > 0 && out[ia] + out[ib] + out[ic] === 3) continue;
      const xa = sx[ia], xb = sx[ib], xc = sx[ic];
      const ya = sy[ia], yb = sy[ib], yc = sy[ic];
      const minY = ya < yb ? (ya < yc ? ya : yc) : yb < yc ? yb : yc;
      const maxY = ya > yb ? (ya > yc ? ya : yc) : yb > yc ? yb : yc;
      if (maxY < 0 || minY >= SH) continue;
      const minX = xa < xb ? (xa < xc ? xa : xc) : xb < xc ? xb : xc;
      const maxX = xa > xb ? (xa > xc ? xa : xc) : xb > xc ? xb : xc;
      if (maxX < 0 || minX >= SW) continue;
      const area = (xb - xa) * (yc - ya) - (xc - xa) * (yb - ya);
      if (area > -1e-4 && area < 1e-4) continue;
      const inv = 1 / area;
      // Depth, light and tone each lie on a plane over the triangle, so they step by a fixed amount per sample.
      const la = sl[ia], ma = tone[ia];
      const dzdx = ((zb - za) * (yc - ya) - (zc - za) * (yb - ya)) * inv;
      const dzdy = ((zc - za) * (xb - xa) - (zb - za) * (xc - xa)) * inv;
      const dldx = ((sl[ib] - la) * (yc - ya) - (sl[ic] - la) * (yb - ya)) * inv;
      const dldy = ((sl[ic] - la) * (xb - xa) - (sl[ib] - la) * (xc - xa)) * inv;
      const dmdx = ((tone[ib] - ma) * (yc - ya) - (tone[ic] - ma) * (yb - ya)) * inv;
      const dmdy = ((tone[ic] - ma) * (xb - xa) - (tone[ib] - ma) * (xc - xa)) * inv;
      const base = ramp[tri] * TONES;
      let y0 = Math.ceil(minY - 0.5);
      if (y0 < 0) y0 = 0;
      let y1 = Math.floor(maxY - 0.5);
      if (y1 >= SH) y1 = SH - 1;
      for (let y = y0; y <= y1; y++) {
        const py = y + 0.5;
        // Where this row of samples crosses the triangle's edges.
        let xl = FAR, xr = -FAR;
        if (ya <= py !== yb <= py) {
          const x = xa + ((py - ya) * (xb - xa)) / (yb - ya);
          if (x < xl) xl = x;
          if (x > xr) xr = x;
        }
        if (yb <= py !== yc <= py) {
          const x = xb + ((py - yb) * (xc - xb)) / (yc - yb);
          if (x < xl) xl = x;
          if (x > xr) xr = x;
        }
        if (yc <= py !== ya <= py) {
          const x = xc + ((py - yc) * (xa - xc)) / (ya - yc);
          if (x < xl) xl = x;
          if (x > xr) xr = x;
        }
        let x0 = Math.ceil(xl - 0.5);
        if (x0 < 0) x0 = 0;
        let x1 = Math.floor(xr - 0.5);
        if (x1 >= SW) x1 = SW - 1;
        if (x0 > x1) continue;
        const fx = x0 + 0.5 - xa, fy = py - ya;
        let z = za + dzdx * fx + dzdy * fy;
        let l = la + dldx * fx + dldy * fy;
        let m = ma + dmdx * fx + dmdy * fy;
        for (let s = y * SW + x0, end = y * SW + x1; s <= end; s++) {
          if (z < zs[s]) {
            zs[s] = z;
            ls[s] = l;
            ms[s] = base + ((m + 0.5) | 0);
            hs[s] = halo;
          }
          z += dzdx;
          l += dldx;
          m += dmdx;
        }
      }
      drawn++;
    }

    // Specks are single samples: a faint mark, never a heavy glyph.
    const { dots, dotRamp } = mesh;
    for (let d = 0; d < dots.length; d++) {
      const i = dots[d];
      const x = sx[i] | 0, y = sy[i] | 0;
      if (sz[i] === 0 || sx[i] < 0 || sy[i] < 0 || x >= SW || y >= SH) continue;
      const s = y * SW + x;
      if (sz[i] < zs[s]) {
        zs[s] = sz[i];
        ls[s] = sl[i];
        ms[s] = dotRamp[d] * TONES + ((tone[i] + 0.5) | 0);
        hs[s] = halo;
      }
    }
    return drawn;
  }

  /** Resolves the samples filled by render() into cells and blits them into the canvas. ox and oy centre the grid. */
  paint(ctx: CanvasRenderingContext2D, ox: number, oy: number, sky?: Backdrop, ripple?: Ripple, labels?: readonly Label[], rain?: readonly Drop[], veil?: Veil): void {
    const { zs, ls, ms, hs, cz, cl, cm, cc, colours, masks, pixels, image, cols, rows, cw, ch, reach, cam, view, wake } = this;
    const halo = this.ch_;
    const haloed = this.haloed;
    if (!image || !cam || !view) return;
    // The ring eases out as it spreads and fades as it goes.
    const ringAt = ripple ? RIPPLE_REACH * (1 - (1 - ripple.age) ** 3) : 0;
    const ringGain = ripple ? 1 - ripple.age ** 2 : 0;
    // The wake's edge and front widen as it spreads, so far land, drawn small, still comes out over a few cells.
    const wakeSoft = wake ? WAKE_SOFT + WAKE_SOFT_SHARE * wake.r : 0;
    const wakeFront = wake ? WAKE_FRONT + WAKE_FRONT_SHARE * wake.r : 0;
    const skyOut = veil?.sky === undefined ? 1 : Math.min(1, Math.max(0, veil.sky));
    const width = image.width;
    const SW = cols * SSX;
    const samples = SSX * SSY;

    for (let row = 0, idx = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++, idx++) {
        const first = row * SSY * SW + col * SSX;
        let near = FAR;
        let at = 0;
        let cover = 0;
        for (let v = 0; v < SSY; v++) {
          for (let u = 0, s = first + v * SW; u < SSX; u++, s++) {
            const z = zs[s];
            if (z === FAR) continue;
            cover++;
            if (z < near) {
              near = z;
              at = s;
            }
          }
        }
        cc[idx] = cover;
        cz[idx] = near;
        if (haloed) halo[idx] = 0;
        if (cover === 0) continue;
        // The nearest surface names the cell's colour. Its light is the mean of the samples on that surface.
        let sum = 0;
        let n = 0;
        for (let v = 0; v < SSY; v++) {
          for (let u = 0, s = first + v * SW; u < SSX; u++, s++) {
            if (zs[s] <= near + NEAR_BAND) {
              sum += ls[s];
              n++;
            }
          }
        }
        cl[idx] = sum / n;
        cm[idx] = ms[at];
        if (haloed) halo[idx] = hs[at];
      }
    }
    if (haloed) this.outline();

    pixels.fill(0);
    let filled = 0;
    for (let row = 0, idx = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++, idx++) {
        const cover = cc[idx];
        let level: number;
        let rgb: number;
        // Light below FADE_FROM marks ground past the far edge: it keeps a shrinking share of its cells, then none.
        const thin = cover !== 0 && cl[idx] < FADE_FROM ? (cl[idx] + FADE) / (FADE + FADE_FROM) : 1;
        // The outline around a halo mesh stays black.
        if (haloed && halo[idx] === OUTLINE) continue;
        // In the opening, how far inside the wake the cell's surface lies: under 0 it is still in the dark.
        let inside = Infinity;
        if (wake && cover !== 0) {
          const z = cz[idx];
          const k = z / cam.focal;
          const right = ((col + 0.5) * cw - (cols * cw) / 2) * k;
          const up = ((rows * ch) / 2 - (row + 0.5) * ch) * k;
          const back = cam.dist - z;
          const wx = cam.target[0] + view.bx * back + view.rx * right + view.ux * up - wake.x;
          const wy = cam.target[1] + view.by * back + view.uy * up - wake.y;
          const wz = cam.target[2] + view.bz * back + view.rz * right + view.uz * up - wake.z;
          inside = wake.r - Math.sqrt(wx * wx + wy * wy + wz * wz);
        }
        if (cover === 0 || (thin < 1 && thin <= grain(col, row)) || inside <= 0 || (inside < wakeSoft && inside <= wakeSoft * grain(col, row))) {
          // Nothing of the garden is here, so the sky shows through.
          if (!sky || sky.level[idx] === 0 || skyOut <= 0) continue;
          level = sky.level[idx] - 1;
          rgb = sky.rgb[idx];
          if (skyOut < 1) {
            // Each cell of the sky has its own moment to come out, and rises from black to its colour.
            const k = (skyOut * (1 + SKY_STEP) - grain2(col, row)) / SKY_STEP;
            if (k <= 0) continue;
            if (k < 1) rgb = (Math.round(((rgb >>> 16) & 255) * k) << 16) | (Math.round(((rgb >>> 8) & 255) * k) << 8) | Math.round((rgb & 255) * k);
          }
        } else {
          const z = cz[idx];
          let l = thin < 1 ? 0 : cl[idx];
          // The lamp is up and to the left: something nearer there shades this cell, open air there leaves a lit rim.
          let dark = 0;
          for (let k = 0; k < SHADOW_STEPS.length; k++) {
            const c = col - SHADOW_STEPS[k][0] * reach;
            const r = row - SHADOW_STEPS[k][1] * reach;
            if (c < 0 || r < 0) {
              if (k === 0) l = l * 1.15 + 0.08;
              continue;
            }
            const gap = z - cz[r * cols + c];
            if (gap > 0.05 + 0.04 * k && gap < 0.9 + 0.6 * k) {
              if (SHADOW_STEPS[k][2] > dark) dark = SHADOW_STEPS[k][2];
            } else if (k === 0 && gap < -0.3) {
              l = l * 1.15 + 0.08;
            }
          }
          l *= 1 - dark;
          let lift = 0;
          if (ripple) {
            // Put the cell back in the world to measure how far it is from the shell. A shell, not a column, so a tall trunk lights only where the ring passes its foot.
            const k = z / cam.focal;
            const right = ((col + 0.5) * cw - (cols * cw) / 2) * k;
            const up = ((rows * ch) / 2 - (row + 0.5) * ch) * k;
            const back = cam.dist - z;
            const wx = cam.target[0] + view.bx * back + view.rx * right + view.ux * up;
            const wy = cam.target[1] + view.by * back + view.uy * up;
            const wz = cam.target[2] + view.bz * back + view.rz * right + view.uz * up;
            const off = Math.abs(Math.hypot(wx - ripple.x, wy - ripple.y, wz - ripple.z) - ringAt);
            if (off < RIPPLE_WIDTH) {
              const crest = (1 - off / RIPPLE_WIDTH) * ringGain;
              l += crest * RIPPLE_LIGHT;
              lift = (crest * RIPPLE_LEVELS + 0.5) | 0;
            }
          }
          if (inside < wakeFront && wake) {
            // The front: brightest at the edge, falling off behind it.
            const crest = (1 - inside / wakeFront) ** 2 * wake.crest;
            l += crest * WAKE_LIGHT;
            lift += (crest * WAKE_LEVELS + 0.5) | 0;
          }
          const lit = l > OVER ? 1 : l < 0 ? 0 : l / OVER;
          level = Math.min(LEVELS - 1, levelFor(lit, (cover / samples) * thin, col, row) + lift);
          rgb = colours[cm[idx] * SHADES + ((lit * (SHADES - 1) + 0.5) | 0)];
          filled++;
        }
        let m = level * cw * ch;
        let o = (oy + row * ch) * width + ox + col * cw;
        for (let y = 0; y < ch; y++, o += width) {
          for (let x = 0; x < cw; x++) {
            const a = masks[m++];
            if (a !== 0) pixels[o + x] = (a << 24) | rgb;
          }
        }
      }
    }
    // Rain falls in front of the garden and behind the labels, so a name is never hidden.
    if (rain) for (const drop of rain) this.drop(drop, ox, oy, width);
    if (veil?.marks) for (const mark of veil.marks) this.mark(mark, ox, oy, width);
    if (labels) for (const label of labels) this.write(label, ox, oy, width);
    ctx.putImageData(image, 0, 0);
    this.filled = filled;
  }

  /**
   * Marks the outline around the halo meshes: each cell next to one (the eight around it) where something further back shows, or nothing does. The
   * cells just left and right of it, where a glyph is narrow against its height, are taken a second cell out, so the outline reads as wide as it is tall.
   */
  private outline(): void {
    const { cz, cc, cols, rows } = this;
    const halo = this.ch_;
    for (let row = 0, idx = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++, idx++) {
        const own = halo[idx];
        if (own === 0 || own === OUTLINE) continue;
        const z = cz[idx] + HALO_GAP;
        for (let dr = -1; dr <= 1; dr++) {
          const r = row + dr;
          if (r < 0 || r >= rows) continue;
          for (let dc = -2; dc <= 2; dc++) {
            if ((dc === -2 || dc === 2) && dr !== 0) continue;
            const c = col + dc;
            if (c < 0 || c >= cols) continue;
            const k = r * cols + c;
            if (halo[k] === own) continue;
            if (cc[k] === 0 || cz[k] > z) halo[k] = OUTLINE;
          }
        }
      }
    }
  }

  /** Draws one raindrop over its cell: whatever the cell held gives way to the drop's glyph, so the drop reads as a drop and not as a heavier glyph. */
  private drop(drop: Drop, ox: number, oy: number, width: number): void {
    const { pixels, cols, rows, cw, ch } = this;
    if (drop.col < 0 || drop.col >= cols || drop.row < 0 || drop.row >= rows) return;
    const { alpha } = this.textMask(DROP);
    let o = (oy + drop.row * ch) * width + ox + drop.col * cw;
    for (let y = 0, m = 0; y < ch; y++, o += width) {
      for (let x = 0; x < cw; x++, m++) pixels[o + x] = alpha[m] === 0 ? 0 : (alpha[m] << 24) | RAIN_RGB;
    }
  }

  /** Draws one mark over its cell, as a raindrop is drawn: its glyph alone, in its colour. */
  private mark(mark: Mark, ox: number, oy: number, width: number): void {
    const { pixels, cols, rows, cw, ch } = this;
    if (mark.col < 0 || mark.col >= cols || mark.row < 0 || mark.row >= rows) return;
    const { alpha } = this.textMask(mark.glyph);
    let o = (oy + mark.row * ch) * width + ox + mark.col * cw;
    for (let y = 0, m = 0; y < ch; y++, o += width) {
      for (let x = 0; x < cw; x++, m++) pixels[o + x] = alpha[m] === 0 ? 0 : (alpha[m] << 24) | mark.rgb;
    }
  }

  /** Lays one label into the pixel buffer: a black plate, as faded as the label, then its text. Cells outside the grid are left out. */
  private write(label: Label, ox: number, oy: number, width: number): void {
    const { pixels, cols, rows, cw, ch } = this;
    const { cells, alpha } = this.textMask(label.text);
    if (label.row < 0 || label.row >= rows) return;
    const r = label.rgb & 255, g = (label.rgb >> 8) & 255, b = (label.rgb >> 16) & 255;
    const top = oy + label.row * ch;
    // Share of what lies under the plate that still shows: none for a label at full light.
    const show = 1 - Math.min(1, Math.max(0, label.light ?? 1));
    for (let c = -1; c <= cells; c++) {
      const col = label.col + c;
      if (col < 0 || col >= cols) continue;
      const inText = c >= 0 && c < cells;
      for (let y = 0; y < ch; y++) {
        const o = (top + y) * width + ox + col * cw;
        for (let x = 0; x < cw; x++) {
          const a = inText ? alpha[y * cells * cw + c * cw + x] : 0;
          // Opaque, so the glow does not show through the plate; the picture shows through only as the label fades.
          const under = show === 0 ? 0 : pixels[o + x];
          // A glyph's pixel keeps its coverage in the alpha byte, and that is how much of its colour shows.
          const k = (show * (255 - a) * (under >>> 24)) / (255 * 255);
          pixels[o + x] =
            0xff000000 |
            (((b * a) / 255 + ((under >>> 16) & 255) * k) << 16) |
            (((g * a) / 255 + ((under >>> 8) & 255) * k) << 8) |
            ((r * a) / 255 + (under & 255) * k);
        }
      }
    }
  }
}

/**
 * One packed colour per palette entry and shade. Entries already in `known` are copied over, so a palette that grows as new plots are built costs only its new entries.
 * Bytes are laid out for little-endian machines.
 */
function colourTable(palette: number[], known: Uint32Array): Uint32Array {
  const table = new Uint32Array((palette.length / 3) * SHADES);
  table.set(known);
  for (let m = (known.length / SHADES) * 3; m < palette.length; m += 3) {
    for (let level = 0; level < SHADES; level++) {
      // Full light gives the pure hue. Only the over-bright top shades lift toward white.
      // Colours are rounded to single precision first, as they were when each mesh carried its own palette, so the picture stays the same to the last bit.
      const lit = (level / (SHADES - 1)) * OVER;
      const white = Math.max(0, lit - 1) * 1.6;
      const keep = 0.22 + 0.78 * Math.min(1, lit);
      const r = Math.round(Math.min(1, Math.fround(palette[m]) * keep * (1 - white) + white) * 255);
      const g = Math.round(Math.min(1, Math.fround(palette[m + 1]) * keep * (1 - white) + white) * 255);
      const b = Math.round(Math.min(1, Math.fround(palette[m + 2]) * keep * (1 - white) + white) * 255);
      table[(m / 3) * SHADES + level] = (b << 16) | (g << 8) | r;
    }
  }
  return table;
}
