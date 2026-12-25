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
/** The one pair that may stand in a ramp at exactly the same ink. They are mirror images, so an engine that draws them alike weighs them alike. */
const TWINS = "/\\";

/**
 * The house ramp, at every scale and in every engine. The free choice turns on small differences in ink, and engines weigh glyphs differently
 * (antialiasing, hinting, a baseline half a pixel off), as does one engine at different scales: left to it, WebKit scatters `:` and `;` over the sky and
 * each screen builds the ground of other letters. So every engine starts from these glyphs and keeps each one that still serves its level there.
 */
export const HOUSE = "`'~/\\vCSQ%MW";

/**
 * The ramp for one engine's measurement of the glyphs: twelve of them (as places in GLYPHS), each with more ink than the one before (the twins may tie).
 * `ink` is a glyph's weight in a cell, 0 for one that cannot serve (nothing drawn, or a sliver); `even` is how evenly its ink is spread, 0 to 1.
 * The levels share the span from the lightest glyph's ink to the heaviest's evenly, and each is filled by the first of these that serves:
 * 1. the house glyph of that level, while its ink here lies within HOUSE_REACH levels of the level's share;
 * 2. the free choice: the glyph nearest the level's share, pulled toward one that is spread evenly.
 * A glyph serves one level only, or the evenness pull would fold neighbouring levels into one mark, and none but a twin serves beside a glyph of
 * exactly its ink, so once the picks are put in order of ink every level is a step up. A font with fewer than twelve weights to give gets a shorter
 * ramp. With no house ramp it is the free choice alone.
 */
export function pickRamp(ink: readonly number[], even: readonly number[], house: string = HOUSE): number[] {
  const usable = ink.filter((weight) => weight > 0);
  if (usable.length === 0) return [];
  const lo = Math.min(...usable);
  const span = Math.max(...usable) - lo || 1;
  const picked = new Array<number>(LEVELS).fill(-1);
  const twins = (a: number, b: number): boolean => TWINS.includes(GLYPHS[a]) && TWINS.includes(GLYPHS[b]);
  const free = (g: number): boolean => ink[g] > 0 && !picked.some((p) => p === g || (p >= 0 && ink[p] === ink[g] && !twins(p, g)));
  const off = (g: number, level: number): number => Math.abs(ink[g] - (lo + (span * level) / (LEVELS - 1))) / span;
  const cost = (g: number, level: number): number => off(g, level) - EVEN_PULL * even[g];
  [...house].slice(0, LEVELS).forEach((glyph, level) => {
    const g = GLYPHS.indexOf(glyph);
    if (g >= 0 && free(g) && off(g, level) * (LEVELS - 1) <= HOUSE_REACH) picked[level] = g;
  });
  for (let level = 0; level < LEVELS; level++) {
    if (picked[level] >= 0) continue;
    let best = -1;
    for (let g = 0; g < GLYPHS.length; g++) if (free(g) && (best < 0 || cost(g, level) < cost(best, level))) best = g;
    picked[level] = best;
  }
  return picked.filter((g) => g >= 0).sort((a, b) => ink[a] - ink[b]);
}
