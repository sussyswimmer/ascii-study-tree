// Software renderer: projects the point cloud into a glyph grid, then blits glyphs into one pixel buffer.
// Each cell keeps its nearest point's material and the summed light of the points just behind it.

import type { GlyphAtlas } from "../render/glyphs";
import { INK } from "../theme";
import { BUSH, type Cloud, SOLID, SPECK } from "./garden";

/** Density ramps, light to heavy. A cell keeps one ramp for good, so the texture varies without boiling. */
const RAMPS = [".,:;-=+*o0#@", ".,:;~=+xoO%&"];
const GLYPHS = RAMPS[0].length;
/** Shades per material. Colour is quantised to this many steps per hue. */
const SHADES = 12;
/** Light above 1 is kept up to this much, for rims and fresh growth. */
const OVER = 1.2;
/** Share of a cell's expected points that fills it. Below this the glyph thins out, as at a petal's edge. */
const COVER = 0.37;
/** Points this close behind the nearest one share its cell. Anything deeper is hidden. */
const NEAR_BAND = 0.22;
/** A cell this much deeper than its upper-left neighbour sits in that neighbour's shadow. */
const SHADOW_GAP = 0.3;
const WIND_STEPS = 64;

export interface Camera {
  /** Radians around the trunk. 0 looks along -z. */
  yaw: number;
  /** Radians above the horizon. */
  pitch: number;
  dist: number;
  target: [number, number, number];
}

export class Raster {
  cols = 0;
  rows = 0;
  /** Cells drawn and points alive in the last frame. */
  filled = 0;
  alive = 0;
  // Per cell, reused every frame.
  private zmin = new Float32Array(0);
  private lum = new Float32Array(0);
  private weight = new Float32Array(0);
  private light = new Float32Array(0);
  private top = new Int32Array(0);
  private variant = new Uint8Array(0);
  // Per point scratch, reused every frame.
  private readonly cell: Int32Array;
  private readonly depth: Float32Array;
  private readonly plum: Float32Array;
  private readonly pw: Float32Array;
  private readonly gust: Uint8Array;
  private readonly wave = new Float32Array(WIND_STEPS);
  /** Packed 0x00BBGGRR per material and shade. */
  private readonly colours: Uint32Array;
  // Glyph alpha masks and the frame's pixels.
  private masks = new Uint8Array(0);
  private image: ImageData | undefined;
  private pixels = new Uint32Array(0);
  private cw = 1;
  private ch = 1;
  /** Weighted points that fill a cell at the current zoom. */
  private full = 1;

  constructor(
    private readonly cloud: Cloud,
    private readonly paper: boolean,
  ) {
    const n = cloud.count;
    this.cell = new Int32Array(n);
    this.depth = new Float32Array(n);
    this.plum = new Float32Array(n);
    this.pw = new Float32Array(n);
    // The wind is one sine table per frame; each point only looks up its own phase.
    this.gust = Uint8Array.from(cloud.phase, (p) => Math.floor((((p / (Math.PI * 2)) % 1) + 1) * WIND_STEPS) % WIND_STEPS);
    this.colours = colourTable(cloud.palette, paper);
  }

  /** Sizes the grid for a canvas of width by height device pixels. The atlas supplies the glyph shapes. */
  resize(width: number, height: number, atlas: GlyphAtlas): void {
    const { cw, ch } = atlas;
    this.cw = cw;
    this.ch = ch;
    this.cols = Math.floor(width / cw);
    this.rows = Math.floor(height / ch);
    const n = this.cols * this.rows;
    this.zmin = new Float32Array(n);
    this.lum = new Float32Array(n);
    this.weight = new Float32Array(n);
    this.light = new Float32Array(n);
    this.top = new Int32Array(n);
    this.variant = Uint8Array.from({ length: n }, (_, i) => (Math.imul(i, 2654435761) >>> 29) % RAMPS.length);
    this.image = new ImageData(width, height);
    this.pixels = new Uint32Array(this.image.data.buffer);

    // Each ramp glyph is drawn once, in white. Its alpha is the mask and colour is applied at blit time,
    // so the atlas holds a couple of dozen glyphs however many colours are on screen.
    const scratch = document.createElement("canvas");
    scratch.width = cw * GLYPHS * RAMPS.length;
    scratch.height = ch;
    const sctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!sctx) throw new Error("2D canvas is not available");
    RAMPS.forEach((ramp, r) => Array.from(ramp).forEach((glyph, g) => atlas.draw(sctx, glyph, "#ffffff", (r * GLYPHS + g) * cw, 0)));
    const rgba = sctx.getImageData(0, 0, scratch.width, ch).data;
    this.masks = new Uint8Array(GLYPHS * RAMPS.length * cw * ch);
    for (let g = 0, o = 0; g < GLYPHS * RAMPS.length; g++) {
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) this.masks[o++] = rgba[(y * scratch.width + g * cw + x) * 4 + 3];
      }
    }
  }

  /**
   * Fills the cell buffers for one frame. grow runs 0 to 1; time is in seconds, or null to hold still.
   * focal is in device pixels.
   */
  render(cam: Camera, grow: number, time: number | null, focal: number): void {
    const { cloud, zmin, lum, weight, top, cell, depth, plum, pw, gust, wave, cols, rows, cw, ch } = this;
    const { pos, from, via, nrm, birth, span, ao, sway, kind, count } = cloud;
    zmin.fill(Infinity);
    lum.fill(0);
    weight.fill(0);
    const still = time === null;
    const t = time ?? 0;
    for (let i = 0; i < WIND_STEPS; i++) wave[i] = Math.sin(t * 1.1 + (i / WIND_STEPS) * Math.PI * 2);

    // Camera basis: b points from the target back to the eye, r is screen right, u is screen up.
    const cp = Math.cos(cam.pitch);
    const sp = Math.sin(cam.pitch);
    const cy = Math.cos(cam.yaw);
    const sy = Math.sin(cam.yaw);
    const bx = sy * cp, by = sp, bz = cy * cp;
    const rx = cy, rz = -sy;
    const ux = -sy * sp, uy = cp, uz = -cy * sp;
    // The key light rides with the camera, high and to the left, like a turntable under a fixed lamp.
    const ll = Math.hypot(0.5, 0.7, 0.55);
    const lx = (-0.5 * cy + 0.55 * sy) / ll, ly = 0.7 / ll, lz = (0.5 * sy + 0.55 * cy) / ll;
    const tx = cam.target[0], ty = cam.target[1], tz = cam.target[2];
    const dist = cam.dist;
    const halfW = (cols * cw) / 2;
    const halfH = (rows * ch) / 2;
    const invCw = 1 / cw, invCh = 1 / ch;
    const fogNear = dist - 5;
    // A cell covers more of the world from far away, so it takes more points to fill.
    const full = (COVER * cloud.density * cw * ch * dist * dist) / (focal * focal);
    this.full = full;
    const solid = SOLID, speck = SPECK, bush = BUSH;
    let alive = 0;

    for (let i = 0; i < count; i++) {
      const b = birth[i];
      if (grow < b) {
        cell[i] = -1;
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
      if (!still) {
        const s = sway[i];
        x += s * wave[g];
        z += s * 0.6 * wave[(g + 16) & 63];
        if (pk === speck) y += s * wave[(g * 3 + 40) & 63];
      }

      const dx = x - tx, dy = y - ty, dz = z - tz;
      const zc = dist - (dx * bx + dy * by + dz * bz);
      if (zc < 1) {
        cell[i] = -1;
        continue;
      }
      const inv = focal / zc;
      const col = Math.floor((halfW + (dx * rx + dz * rz) * inv) * invCw);
      const row = Math.floor((halfH - (dx * ux + dy * uy + dz * uz) * inv) * invCh);
      if (col < 0 || row < 0 || col >= cols || row >= rows) {
        cell[i] = -1;
        continue;
      }

      const nx = nrm[j], ny = nrm[j + 1], nz = nrm[j + 2];
      let ndv = nx * bx + ny * by + nz * bz;
      let ndl = nx * lx + ny * ly + nz * lz;
      let shade: number;
      let w: number;
      if (pk === solid) {
        if (ndv <= 0) {
          cell[i] = -1;
          continue;
        }
        shade = 0.2 + 0.8 * (ndl > 0 ? ndl : 0) + 0.12 * ndv;
        w = ndv < 0.12 ? 0.12 : ndv;
      } else if (pk === bush) {
        // Wrapped light: the clump's shaded side falls off slowly instead of going black.
        const wrap = (ndl + 0.3) / 1.3;
        shade = 0.16 + 0.84 * (wrap > 0 ? wrap : 0);
        w = 0.7;
      } else if (pk === speck) {
        shade = 0.6 + 0.4 * wave[(g * 5 + 9) & 63];
        w = full * 0.3; // a thin mark, never a heavy glyph
      } else {
        if (ndv < 0) {
          ndv = -ndv;
          ndl = -ndl;
        }
        // Light from behind still comes through a petal, only weaker.
        shade = 0.3 + (ndl > 0 ? 0.7 * ndl : -0.4 * ndl) + 0.12 * ndv;
        w = ndv < 0.25 ? 0.25 : ndv;
      }
      const fog = (zc - fogNear) / 16;
      shade *= ao[i] * (1 - 0.5 * (fog < 0 ? 0 : fog > 1 ? 1 : fog));
      shade += young * 0.6; // new growth flashes as it arrives

      const idx = row * cols + col;
      cell[i] = idx;
      depth[i] = zc;
      plum[i] = shade * w;
      pw[i] = w;
      if (zc < zmin[idx]) {
        zmin[idx] = zc;
        top[idx] = i;
      }
      alive++;
    }

    for (let i = 0; i < count; i++) {
      const idx = cell[i];
      if (idx < 0 || depth[i] > zmin[idx] + NEAR_BAND) continue;
      lum[idx] += plum[i];
      weight[idx] += pw[i];
    }
    this.alive = alive;
  }

  /** Blits the cells filled by render() into the canvas. ox and oy centre the grid. */
  paint(ctx: CanvasRenderingContext2D, ox: number, oy: number): void {
    const { lum, weight, light, top, zmin, variant, colours, masks, pixels, image, cols, rows, cw, ch, paper, full } = this;
    if (!image) return;
    const mat = this.cloud.mat;
    const width = image.width;
    const cells = cols * rows;

    for (let idx = 0; idx < cells; idx++) {
      const w = weight[idx];
      if (w === 0) continue;
      let l = lum[idx] / w;
      // Screen-space depth cue. The lamp sits up and to the left, so something nearer on that
      // side shades this cell, and open air on that side leaves a lit rim.
      if (idx > cols) {
        const gap = zmin[idx] - zmin[idx - cols - 1];
        if (gap > SHADOW_GAP && gap < 4) l *= 0.6;
        else if (gap < -SHADOW_GAP) l *= 1.12;
      }
      light[idx] = l;
    }

    pixels.fill(0);
    let filled = 0;
    for (let row = 0, idx = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++, idx++) {
        const w = weight[idx];
        if (w === 0) continue;
        // Average with side neighbours on the same surface: gradients stay smooth, edges stay sharp.
        let l = light[idx] * 2;
        let n = 2;
        const z = zmin[idx];
        if (col > 0 && weight[idx - 1] > 0 && Math.abs(zmin[idx - 1] - z) < 0.4) {
          l += light[idx - 1];
          n++;
        }
        if (col + 1 < cols && weight[idx + 1] > 0 && Math.abs(zmin[idx + 1] - z) < 0.4) {
          l += light[idx + 1];
          n++;
        }
        l = Math.min(1, l / n / OVER) ** 0.85;
        const cover = 0.4 + 0.6 * Math.min(1, w / full);
        // Coverage sets the weight of the glyph and light moves it a few steps.
        // On paper it is the shadows that take the heavy glyphs.
        const ink = cover * (paper ? 1 - 0.5 * l : 0.42 + 0.58 * l);
        const glyph = variant[idx] * GLYPHS + Math.min(GLYPHS - 1, (ink * GLYPHS) | 0);
        const rgb = colours[mat[top[idx]] * SHADES + Math.min(SHADES - 1, (l * SHADES) | 0)];
        let m = glyph * cw * ch;
        let o = (oy + row * ch) * width + ox + col * cw;
        for (let y = 0; y < ch; y++, o += width) {
          for (let x = 0; x < cw; x++) {
            const a = masks[m++];
            if (a !== 0) pixels[o + x] = (a << 24) | rgb;
          }
        }
        filled++;
      }
    }
    ctx.putImageData(image, 0, 0);
    this.filled = filled;
  }
}

/** One packed colour per material and shade. Bytes are laid out for little-endian machines. */
function colourTable(palette: Float32Array, paper: boolean): Uint32Array {
  const ink = [1, 3, 5].map((i) => parseInt(INK.strong.slice(i, i + 2), 16) / 255);
  const table = new Uint32Array((palette.length / 3) * SHADES);
  for (let m = 0; m < palette.length; m += 3) {
    const base = [palette[m], palette[m + 1], palette[m + 2]];
    // Paper pigments are held dark enough that a lone dot still reads on the sheet.
    const luma = 0.2126 * base[0] + 0.7152 * base[1] + 0.0722 * base[2];
    const pigment = Math.min(1, 0.3 / luma);
    for (let level = 0; level < SHADES; level++) {
      const t = level / (SHADES - 1);
      const [r, g, b] = base.map((c, i) => {
        let v: number;
        if (paper) {
          const shadow = 0.5 * (1 - t);
          v = c * pigment * (1 - shadow) + ink[i] * shadow;
        } else {
          // Full light gives the pure hue. Only the over-bright top shades lift toward white.
          const lit = t * OVER;
          const white = Math.max(0, lit - 1) * 1.4;
          v = c * (0.3 + 0.7 * Math.min(1, lit)) * (1 - white) + white;
        }
        return Math.round(Math.min(1, v) * 255);
      });
      table[(m / 3) * SHADES + level] = (b << 16) | (g << 8) | r;
    }
  }
  return table;
}
