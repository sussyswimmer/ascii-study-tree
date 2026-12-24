// The glyph ramp: which twelve glyphs of the font stand for light, lightest ink first. Pure: what an engine measured of each glyph goes in and the
// glyphs come out, so the choice is checked against measurements recorded from Chromium and WebKit (npm run check:charts).

/** The glyphs a ramp is picked from: printable ASCII without the space. */
export const GLYPHS: readonly string[] = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i));
/** Steps in the glyph ramp, lightest ink to heaviest. */
export const LEVELS = 12;
/** How much the ramp prefers a glyph whose ink is spread over the whole cell, against one a little closer in weight. */
const EVEN_PULL = 0.2;
/** How far from a level's share of ink a house glyph may weigh and still serve that level, in levels. */
const HOUSE_REACH = 2;
/**
 * The one pair that may stand in a ramp at exactly the same ink. They are mirror images, so an engine that draws them alike weighs them alike:
 * Chromium does at scales 1.5 and 2.5, and its ramp has both there, side by side.
 */
const TWINS = "/\\";

/**
 * The house ramps, by a cell's height in device pixels: what the free choice picks in Chromium at scales 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5 and 3, which is the
 * look the owner picked. The free choice turns on small differences in ink, and engines weigh glyphs differently (antialiasing, hinting, a baseline
 * half a pixel off): left to it, WebKit scatters `?` over the sky and builds the ground of X, Y and Z. So every engine starts from these glyphs and
 * keeps each one that still serves its level there.
 */
export const HOUSE: readonly (readonly [height: number, glyphs: string])[] = [
  [12, "`'~/\\vCSQ%MW"],
  [15, "`'~/\\v49K%NW"],
  [18, "`'~\\/v4XO%NW"],
  [21, "`'~\\/v7XK%NW"],
  [24, "`'~>\\y4XK%NW"],
  [27, "`'^\\/v4XG%NW"],
  [30, "`'^\\/y46K%NW"],
  [36, "`'^\\/v4XK%NW"],
];

/**
 * The ramp for one engine's measurement of the glyphs: twelve of them (as places in GLYPHS), each with more ink than the one before (the twins may tie).
 * `ink` is a glyph's weight in a cell, 0 for one that cannot serve (nothing drawn, or a sliver); `even` is how evenly its ink is spread, 0 to 1.
 * The levels share the span from the lightest glyph's ink to the heaviest's evenly, and each is filled by the first of these that serves:
 * 1. the house glyph of the nearest cell height (the lower on a tie), while its ink here lies within HOUSE_REACH levels of the level's share;
 * 2. the best of the other heights' house glyphs within that reach, weighed as the free choice weighs them;
 * 3. the free choice: the glyph nearest the level's share, pulled toward one that is spread evenly.
 * A glyph serves one level only, or the evenness pull would fold neighbouring levels into one mark, and none but a twin serves beside a glyph of
 * exactly its ink, so once the picks are put in order of ink every level is a step up. A font with fewer than twelve weights to give gets a shorter
 * ramp. With no house ramps it is the free choice alone.
 */
export function pickRamp(ink: readonly number[], even: readonly number[], cellHeight: number, house: typeof HOUSE = HOUSE): number[] {
  const usable = ink.filter((weight) => weight > 0);
  if (usable.length === 0) return [];
  const lo = Math.min(...usable);
  const span = Math.max(...usable) - lo || 1;
  const picked = new Array<number>(LEVELS).fill(-1);
  const twins = (a: number, b: number): boolean => TWINS.includes(GLYPHS[a]) && TWINS.includes(GLYPHS[b]);
  const free = (g: number): boolean => ink[g] > 0 && !picked.some((p) => p === g || (p >= 0 && ink[p] === ink[g] && !twins(p, g)));
  const off = (g: number, level: number): number => Math.abs(ink[g] - (lo + (span * level) / (LEVELS - 1))) / span;
  const cost = (g: number, level: number): number => off(g, level) - EVEN_PULL * even[g];
  const near = (g: number, level: number): boolean => off(g, level) * (LEVELS - 1) <= HOUSE_REACH;
  const rows = [...house].sort((a, b) => Math.abs(a[0] - cellHeight) - Math.abs(b[0] - cellHeight)).map(([, glyphs]) => Array.from(glyphs, (glyph) => GLYPHS.indexOf(glyph)));
  (rows[0] ?? []).slice(0, LEVELS).forEach((g, level) => {
    if (g >= 0 && free(g) && near(g, level)) picked[level] = g;
  });
  const passes: [glyphs: number[], housed: boolean][] = [
    [rows.slice(1).flat(), true],
    [ink.map((_, g) => g), false],
  ];
  for (const [glyphs, housed] of passes) {
    for (let level = 0; level < LEVELS; level++) {
      if (picked[level] >= 0) continue;
      let best = -1;
      for (const g of glyphs) {
        if (g >= 0 && free(g) && (!housed || near(g, level)) && (best < 0 || cost(g, level) < cost(best, level))) best = g;
      }
      picked[level] = best;
    }
  }
  return picked.filter((g) => g >= 0).sort((a, b) => ink[a] - ink[b]);
}
