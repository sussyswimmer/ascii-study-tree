// The sky behind the garden: a sun by day, a moon and stars by night, laid out as cells for the rasteriser's backdrop.

import { SKY } from "../theme";
import { hex, rng, type V3 } from "./garden";
import { type Backdrop, levelFor, pack } from "./raster";

/** The sun is up between these hours. */
const DAWN = 6;
const DUSK = 18;
const STAR_SEED = 7;
const CELLS_PER_STAR = 260;
/** The moon's lamp: upper left and a little toward the viewer, like the garden's. Screen y points down. */
const MOON_LAMP: V3 = [-0.72, -0.4, 0.57];

export const isNight = (hour: number): boolean => hour < DAWN || hour >= DUSK;

/** Scatters a cell's place into 0 to 1, so the halo thins out the same way on every frame. */
const grain = (col: number, row: number): number => ((((col * 73856093) ^ (row * 19349663)) >>> 0) % 101) / 101;

/** Builds the sky for an hour of the day (0 to 24) on a grid of cols by rows cells, each cw by ch device pixels. size is what the scene was fitted to. */
export function buildSky(hour: number, cols: number, rows: number, cw: number, ch: number, size: number): Backdrop {
  const sky: Backdrop = { level: new Uint8Array(cols * rows), rgb: new Uint32Array(cols * rows) };
  const night = isNight(hour);
  const put = (col: number, row: number, lit: number, cover: number, colour: V3): void => {
    sky.level[row * cols + col] = levelFor(lit, cover, col, row) + 1;
    sky.rgb[row * cols + col] = pack(colour, lit);
  };

  if (night) {
    // Stars come from one seed and sit at shares of the window, so they keep their places from one refresh to the next.
    const rand = rng(STAR_SEED);
    const star = hex(SKY.star);
    for (let n = Math.round((cols * rows) / CELLS_PER_STAR); n > 0; n--) {
      put(Math.floor(rand() * cols), Math.floor(rand() * rows), 0.2 + 0.8 * rand() ** 2, 0.4 * rand(), star);
    }
  }

  // The disc climbs the left of the sky, where the garden leaves room, and stands highest at midday or midnight.
  // The second wrap keeps t in [0, 2) for any ?hour, since % keeps the sign of its left side.
  const t = ((((hour - (night ? DUSK : DAWN) + 24) % 24) + 24) % 24) / 12;
  const cx = cols * cw * (0.07 + 0.14 * t);
  const cy = rows * ch * (0.5 - 0.38 * Math.sin(Math.PI * t));
  const r = size * (night ? 0.042 : 0.05);
  const reach = r * (night ? 1.7 : 2.3);
  const [rim, middle] = (night ? SKY.moon : SKY.sun).map(hex);
  const mixed = (k: number): V3 => [0, 1, 2].map((i) => rim[i] + (middle[i] - rim[i]) * k) as V3;
  const last = (centre: number, cell: number, count: number): number => Math.min(count - 1, Math.floor((centre + reach) / cell));
  for (let row = Math.max(0, Math.floor((cy - reach) / ch)); row <= last(cy, ch, rows); row++) {
    for (let col = Math.max(0, Math.floor((cx - reach) / cw)); col <= last(cx, cw, cols); col++) {
      const dx = (col + 0.5) * cw - cx;
      const dy = (row + 0.5) * ch - cy;
      const d = Math.hypot(dx, dy);
      if (d < r) {
        // The disc is shaded as a ball. The sun is its own lamp and only dims toward its rim.
        const nz = Math.sqrt(1 - (d / r) ** 2);
        const lit = night ? Math.max(0.06, (dx * MOON_LAMP[0] + dy * MOON_LAMP[1]) / r + nz * MOON_LAMP[2]) : 0.3 + 0.7 * nz * nz;
        put(col, row, lit, Math.min(1, (r - d) / cw + 0.5), mixed(night ? lit : nz));
      } else if (d < reach) {
        // A halo of small marks that thins out with distance.
        const fade = (1 - (d - r) / (reach - r)) ** 2;
        if (grain(col, row) < fade) put(col, row, 0.55 * fade, 0.2 * fade, rim);
      }
    }
  }
  return sky;
}
