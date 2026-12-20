// Software renderer: meshes to supersampled depth buffer, depth buffer to glyph cells, glyph masks to one pixel buffer.

import { type Camera, sees, type View, viewOf } from "./camera";
import { BUSH, type Mesh, PALETTE, SOLID, SPECK, TONES, WIND_STEPS } from "./garden";
import { DROP, type Drop } from "./rain";

/** How much the ramp prefers a glyph whose ink is spread over the whole cell, against one a little closer in weight. */
const EVEN_PULL = 0.2;
/** Steps in the glyph ramp, lightest ink to heaviest. */
const LEVELS = 12;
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
/** Light a vertex sinks to at the far edge of the view, and the light below which a cell counts as fading. Shading alone never goes that low. */
const FADE = 4;
const FADE_FROM = -0.5;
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

/** A line of text laid over the picture, starting at a cell. It is drawn on a black plate one cell wider on each side, so it reads over anything. */
export interface Label {
  col: number;
  row: number;
  text: string;
  /** Colour, packed like the colour table. */
  rgb: number;
}

/** Scatters a cell's place into 0 to 1, the same on every frame, so far ground thins out cell by cell without flicker. */
const grain = (col: number, row: number): number => ((((col * 73856093) ^ (row * 19349663)) >>> 0) % 101) / 101;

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
  // Per cell, reused every frame.
  private cz = new Float32Array(0);
  private cl = new Float32Array(0);
  private cm = new Uint16Array(0);
  private cc = new Uint8Array(0);
  // Per vertex scratch, reused for every mesh: screen place in samples, depth, light. It grows to the largest mesh seen.
  private sx = new Float32Array(0);
  private sy = new Float32Array(0);
  private sz = new Float32Array(0);
  private sl = new Float32Array(0);
  private readonly wave = new Float32Array(WIND_STEPS);
  /** Packed 0x00BBGGRR per colour and shade, for the part of the shared palette made so far. */
  private colours: Uint32Array = new Uint32Array(0);
  /** The camera of the last render, kept so paint can place a cell back in the world. */
  private cam: Camera | undefined;
  private view: View | undefined;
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
    this.cz = new Float32Array(cells);
    this.cl = new Float32Array(cells);
    this.cm = new Uint16Array(cells);
    this.cc = new Uint8Array(cells);
    this.image = new ImageData(width, height);
    this.pixels = new Uint32Array(this.image.data.buffer);

    // The ramp is picked from the real font by weighing each glyph's ink, so a step up in light is always a step up in ink.
    const all = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i));
    const scratch = document.createElement("canvas");
    scratch.width = cw * all.length;
    scratch.height = ch;
    const sctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!sctx) throw new Error("2D canvas is not available");
    // Capitals fill the cell and the advance is squeezed to fit: at its natural size the font leaves half of every row empty.
    sctx.font = `${ch * FILL}px "${family}", monospace`;
    sctx.fillStyle = "#ffffff";
    const m = sctx.measureText("H");
    const baseline = (ch + m.actualBoundingBoxAscent) / 2;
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
      ink.push(sum);
      even.push(sum ? spread(rowInk, sum) * spread(colInk, sum) : 0);
    });
    const lo = Math.min(...ink.filter((weight) => weight > 0));
    const hi = Math.max(...ink);
    const picked: number[] = [];
    for (let level = 0; level < LEVELS; level++) {
      const want = lo + ((hi - lo) * level) / (LEVELS - 1);
      // A glyph serves one level only, or the evenness pull would fold neighbouring levels into one mark.
      const cost = (g: number): number => (ink[g] && !picked.includes(g) ? Math.abs(ink[g] - want) / (hi - lo) - EVEN_PULL * even[g] : Infinity);
      picked.push(ink.reduce((best, _, g) => (cost(g) < cost(best) ? g : best), 0));
    }
    picked.sort((a, b) => ink[a] - ink[b]);
    this.glyphs = picked.map((g) => all[g]).join("");
    // Only the alpha is kept. Colour is applied at blit time, so a dozen masks serve every colour on screen.
    this.masks = new Uint8Array(LEVELS * cw * ch);
    picked.forEach((g, level) => {
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) this.masks[(level * ch + y) * cw + x] = Math.min(255, alpha(g, x, y) * GAIN);
      }
    });
  }

  /** Cells a label's text takes. */
  cellsOf(text: string): number {
    return this.textMask(text).cells;
  }

  /**
   * A text as one alpha mask, drawn the way the ramp's glyphs are: capitals fill the cell and the advance is squeezed to the cell's width.
   * Letters the bundled font lacks come from the system's fonts at their own width, so a subject can be named in any script.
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
    const cells = Math.max(1, Math.ceil((probe.measureText(text).width * squeeze) / cw - 0.01));
    scratch.width = cells * cw;
    scratch.height = ch;
    // Sizing a canvas resets its state.
    probe.font = font;
    probe.fillStyle = "#ffffff";
    probe.scale(squeeze, 1);
    probe.fillText(text, 0, (ch + m.actualBoundingBoxAscent) / 2);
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
  render(cam: Camera, grow: number, time: number, meshes: Mesh[], glint = 0): void {
    const { zs, wave } = this;
    zs.fill(FAR);
    for (let i = 0; i < WIND_STEPS; i++) wave[i] = Math.sin(time * 1.1 + (i / WIND_STEPS) * Math.PI * 2);
    if (this.colours.length < (PALETTE.length / 3) * SHADES) this.colours = colourTable(PALETTE, this.colours);
    const view = viewOf(cam);
    this.cam = cam;
    this.view = view;
    this.reach = Math.max(1, Math.min(3, Math.round(cam.home / cam.dist)));
    this.drawn = this.shown = this.tris = this.verts = 0;
    for (const mesh of meshes) {
      if (!sees(cam, view, mesh.ball[0], mesh.ball[1], mesh.ball[2], mesh.ball[3])) continue;
      if (mesh.verts > this.sx.length) {
        this.sx = new Float32Array(mesh.verts);
        this.sy = new Float32Array(mesh.verts);
        this.sz = new Float32Array(mesh.verts);
        this.sl = new Float32Array(mesh.verts);
      }
      this.drawn += this.project(mesh, cam, view, grow, glint);
      this.shown++;
      this.tris += mesh.tris;
      this.verts += mesh.verts;
    }
  }

  /** Projects one mesh into the depth samples. Returns how many of its triangles landed in the window. */
  private project(mesh: Mesh, cam: Camera, view: View, grow: number, glint: number): number {
    const { zs, ls, ms, sx, sy, sz, sl, wave, cols, rows, cw, ch } = this;
    const { pos, from, via, nrm, birth, span, ao, sway, gust, kind, tone, verts, index, ramp, tris } = mesh;
    const { bx, by, bz, rx, rz, ux, uy, uz } = view;
    const cy = rx, sn = -rz;
    // The key light rides with the camera, high and to the left, like a turntable under a fixed lamp.
    const ll = Math.hypot(0.5, 0.7, 0.55);
    const lx = (-0.5 * cy + 0.55 * sn) / ll, ly = 0.7 / ll, lz = (0.5 * sn + 0.55 * cy) / ll;
    const tx = cam.target[0], ty = cam.target[1], tz = cam.target[2];
    const { dist, focal, farFrom, farDepth } = cam;
    const subX = SSX / cw, subY = SSY / ch;
    const SW = cols * SSX, SH = rows * SSY;
    const halfW = (cols * cw) / 2;
    const halfH = (rows * ch) / 2;
    const fogNear = dist - cam.hazeFrom;
    const fogDepth = cam.hazeDepth;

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

      const dx = x - tx, dy = y - ty, dz = z - tz;
      const zc = dist - (dx * bx + dy * by + dz * bz);
      if (zc < 1) {
        sz[i] = 0;
        continue;
      }
      const inv = focal / zc;
      sx[i] = (halfW + (dx * rx + dz * rz) * inv) * subX;
      sy[i] = (halfH - (dx * ux + dy * uy + dz * uz) * inv) * subY;
      sz[i] = zc;

      const nx = nrm[j], ny = nrm[j + 1], nz = nrm[j + 2];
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
      sl[i] = shade + young * 0.6; // new growth flashes as it arrives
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
      }
    }
    return drawn;
  }

  /** Resolves the samples filled by render() into cells and blits them into the canvas. ox and oy centre the grid. */
  paint(ctx: CanvasRenderingContext2D, ox: number, oy: number, sky?: Backdrop, ripple?: Ripple, labels?: readonly Label[], rain?: readonly Drop[]): void {
    const { zs, ls, ms, cz, cl, cm, cc, colours, masks, pixels, image, cols, rows, cw, ch, reach, cam, view } = this;
    if (!image || !cam || !view) return;
    // The ring eases out as it spreads and fades as it goes.
    const ringAt = ripple ? RIPPLE_REACH * (1 - (1 - ripple.age) ** 3) : 0;
    const ringGain = ripple ? 1 - ripple.age ** 2 : 0;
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
      }
    }

    pixels.fill(0);
    let filled = 0;
    for (let row = 0, idx = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++, idx++) {
        const cover = cc[idx];
        let level: number;
        let rgb: number;
        // Light below FADE_FROM marks ground past the far edge: it keeps a shrinking share of its cells, then none.
        const thin = cover !== 0 && cl[idx] < FADE_FROM ? (cl[idx] + FADE) / (FADE + FADE_FROM) : 1;
        if (cover === 0 || (thin < 1 && thin <= grain(col, row))) {
          // Nothing of the garden is here, so the sky shows through.
          if (!sky || sky.level[idx] === 0) continue;
          level = sky.level[idx] - 1;
          rgb = sky.rgb[idx];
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
    if (labels) for (const label of labels) this.write(label, ox, oy, width);
    ctx.putImageData(image, 0, 0);
    this.filled = filled;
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

  /** Lays one label into the pixel buffer: a black plate, then its text. Cells outside the grid are left out. */
  private write(label: Label, ox: number, oy: number, width: number): void {
    const { pixels, cols, rows, cw, ch } = this;
    const { cells, alpha } = this.textMask(label.text);
    if (label.row < 0 || label.row >= rows) return;
    const r = label.rgb & 255, g = (label.rgb >> 8) & 255, b = (label.rgb >> 16) & 255;
    const top = oy + label.row * ch;
    for (let c = -1; c <= cells; c++) {
      const col = label.col + c;
      if (col < 0 || col >= cols) continue;
      const inText = c >= 0 && c < cells;
      for (let y = 0; y < ch; y++) {
        const o = (top + y) * width + ox + col * cw;
        for (let x = 0; x < cw; x++) {
          const a = inText ? alpha[y * cells * cw + c * cw + x] : 0;
          // Opaque, so neither the picture nor its glow shows through the plate.
          pixels[o + x] = 0xff000000 | (((b * a) / 255) << 16) | (((g * a) / 255) << 8) | ((r * a) / 255);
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
