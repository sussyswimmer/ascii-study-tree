// The goal rain (spec 2.9): when the day's goal is hit, a light rain of ' falls over the garden for a while. Pure: drops come from the shower's seed,
// the grid's size and the shower's age, so the same shower falls the same way every time and nothing is stored.
import { hash32 } from "../world/world.ts";

/** How long the shower keeps starting drops, in ms. Drops already falling then finish their fall. */
export const SHOWER_MS = 14_000;
/** The shower builds up over this many ms and dies away over the last FADE_OUT. */
export const FADE_IN = 1_500;
export const FADE_OUT = 4_000;
/** Drops on screen per cell at the shower's height. Light rain: about one cell in 140. */
export const DENSITY = 1 / 140;
/** Rows a drop falls in a second, at least and at most. */
export const SLOW = 24;
export const FAST = 36;
/** The glyph each drop is drawn with. */
export const DROP = "'";

/** One drop in one frame: which drop it is (steady through its fall), and the cell it is in. */
export interface Drop {
  id: number;
  col: number;
  row: number;
}

/** How heavy the shower is at an age in ms, from 0 to 1: it builds up, holds and dies away, eased at both ends. */
export function showerAt(ms: number): number {
  if (!(ms >= 0 && ms < SHOWER_MS)) return 0;
  const k = Math.min(1, ms / FADE_IN, (SHOWER_MS - ms) / FADE_OUT);
  return k * k * (3 - 2 * k);
}

/** When the last drop of a shower on a grid `rows` high has fallen out of sight, in ms after it began. */
export function showerEnd(rows: number): number {
  return SHOWER_MS + ((rows + 2) / SLOW) * 1000;
}

/**
 * The drops of a shower `ms` after it began, on a grid of `cols` by `rows` cells.
 * Every drop falls straight down from just above the grid at its own speed, again and again, each fall in a new column. A fall happens only when a
 * roll made for it is under the shower's weight at the moment the fall began, so drops never appear mid-air: they come in at the top as the shower
 * builds and stop coming as it dies, and the ones already falling finish.
 */
export function rainAt(seed: number, cols: number, rows: number, ms: number): Drop[] {
  const out: Drop[] = [];
  if (!(cols > 0 && rows > 0 && ms >= 0) || ms >= showerEnd(rows)) return out;
  // A fall runs from one row above the grid to one below it.
  const fall = rows + 2;
  // Enough drops that at full weight, with a fall's time off screen counted, DENSITY of the cells hold one.
  const most = Math.ceil(cols * fall * DENSITY);
  const t = ms / 1000;
  for (let id = 0; id < most; id++) {
    const h = hash32(seed, id);
    const speed = SLOW + (FAST - SLOW) * ((h & 0xffff) / 0x10000);
    // Where in a fall the drop would be at the shower's start, so the drops are spread out and not in a line.
    const lead = ((h >>> 16) / 0x10000) * fall;
    const gone = t * speed + lead;
    const lap = Math.floor(gone / fall);
    const began = ((lap * fall - lead) / speed) * 1000;
    const roll = hash32(h, lap) / 0x1_0000_0000;
    if (roll >= showerAt(began)) continue;
    const row = Math.floor(gone - lap * fall) - 1;
    if (row < 0 || row >= rows) continue;
    out.push({ id, col: hash32(h ^ 0x5bd1e995, lap) % cols, row });
  }
  return out;
}
