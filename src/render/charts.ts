// The Stats screen's charts (spec 2.10): plain numbers in, a grid of glyph cells out, and one painter that draws any grid on a canvas. Laying a chart out
// is pure: the same spec and width always give the same grid, so check:charts runs in Node with no browser. A cell is one glyph in one colour. Where a value
// ends inside a cell, or a ring's rim crosses one, the cell also says which of its 2 px squares its glyph is cut to, so a bar is as long as its number and a
// donut is round, and both keep the glyph texture. Marks that touch differ in shade (light, medium, dark, full) as well as in colour.
//
// The grid text rules follow raster.ts's labels: Latin letters take a cell, CJK letters and emoji two, and a run in a joining or headline script (Arabic,
// Hebrew, Devanagari and the like) is kept whole and fitted to the cells it was given.

// ---- the look ----

/**
 * Every look choice of the charts. Colours are CSS colours on the sheet the Stats panel lays its charts on (tokens.css --paper-raise): ink and
 * pigment on pale paper, as a page of a notebook, where the garden beside it is light on black. The painter leaves the ground clear, so the
 * sheet itself shows under the glyphs; `ground` is what the colours are mixed toward and measured against (check:charts).
 */
export const LOOK = {
  /** One cell in CSS pixels. */
  cell: { w: 8, h: 16 },
  family: "JetBrains Mono",
  ground: "#f8fbf2",
  /** Text: values, names, axis and legend text, and what is barely there. The shell's three inks on paper. */
  ink: "#1c3421",
  ink2: "#38533c",
  ink3: "#456048",
  /** Hairlines at the axis ticks, and the line the marks stand on. */
  grid: "#dde6d3",
  base: "#8aa386",
  /** Marks that belong to no subject: a leaf green, deep enough that a quiet column of it still shows and a lit one stands well off it. */
  accent: "#205d29",
  /** The goal line, and the name beside it: straw, as ink. */
  goal: "#8c6200",
  /** Its dashes and the gaps between them, in 2 px squares. */
  goalDash: [3, 2],
  /** Shades, lightest first, and the order touching marks take them in: heavy and light by turns, so neighbours are told apart without colour. */
  shades: ["░", "▒", "▓", "█"],
  /** How each shade is woven from a cell's 2 px squares, two by two. The font's own dots are finer than a screen pixel at most sizes and turn to stripes. */
  weave: { "░": ["  ", " #"], "▒": ["# ", " #"], "▓": ["##", "# "], "█": ["##", "##"] } as Readonly<Record<string, readonly string[]>>,
  shadeOrder: [3, 0, 2, 1],
  solid: "█",
  /** The histogram's fill: its columns are wide, and a full block that size would shout. */
  bin: "▓",
  /** How bright each of the four heatmap steps is, on top of its shade. */
  heat: [0.75, 0.82, 0.9, 1],
  /** A heatmap cell with nothing in it. */
  none: "#80927b",
  /** How much of their colour a line chart's columns and the ground behind its line keep: quiet, so the line in front leads, and still 3 to 1 on the sheet, as marks must be. */
  quiet: 0.62,
  /** Columns that stand out among the quiet ones (a day that reached its goal): deeper, and still behind the line. */
  lit: 0.95,
  /** The short bins of a histogram with a threshold: fainter, and never under 4 to 1 on the sheet. */
  faint: 0.75,
  /** A row's track from its value to what it is out of. */
  track: 0.34,
  /** A donut's slice of everything too small to name: it stands back behind the named ones. */
  rest: "#7d8f79",
  /** Lines are one square thick. Each series' dashes and gaps, in squares, so lines that cross differ in more than colour. */
  lineDash: [
    [1, 0],
    [2, 1],
    [1, 2],
  ],
  /** A line's last point, in squares. */
  dot: [" ## ", "####", "####", " ## "],
  ellipsis: "…",
  /** Rows of plot in a chart with a height, the fewest when it has to fit a short window, and the most ticks above zero. */
  plotRows: 12,
  plotMin: 5,
  ticks: 4,
  /** The widest column, and the widest legend and bar label, in cells; labels also stay under this share of the chart. */
  colMax: 3,
  labelMax: 40,
  labelShare: 0.36,
  /** Empty rows between horizontal bars, and a bar's thickness in squares: half a row, level with the middle of its name. A bar in parts is thicker, so each part's shade reads as a shade and not as a dotted rule. */
  barGap: 1,
  bar: 4,
  barParts: 6,
  /** Most columns that each carry their value; past this only the tallest does. */
  valued: 12,
  /** The donut: its height in rows, and its hole as a share of its radius. */
  donut: { rows: 12, hole: 0.6 },
  /** Most slices a donut shows; the smallest past this are folded into one. Six, so the key beside the ring always has a row of air between two names. */
  slices: 6,
  /** The narrowest stat tile, in cells, and the widest; and the longest meter under one. */
  tile: { min: 18, max: 30, meter: 20 },
  /** Up to this many days along the bottom are each named by weekday; more, and only the Mondays are, by their number. */
  fewDays: 10,
  /** Around the picked mark. */
  pick: "#1c3421",
  empty: "Nothing in this range yet.",
  /** Stat tile digits, five squares tall; two squares share a cell, one above the other. */
  digits: {
    "0": ["###", "# #", "# #", "# #", "###"],
    "1": ["##", " #", " #", " #", " #"],
    "2": ["###", "  #", "###", "#  ", "###"],
    "3": ["###", "  #", "###", "  #", "###"],
    "4": ["# #", "# #", "###", "  #", "  #"],
    "5": ["###", "#  ", "###", "  #", "###"],
    "6": ["###", "#  ", "###", "# #", "###"],
    "7": ["###", "  #", "  #", "  #", "  #"],
    "8": ["###", "# #", "###", "# #", "###"],
    "9": ["###", "# #", "###", "  #", "###"],
  } as Readonly<Record<string, readonly string[]>>,
} as const;

// ---- the grid ----

export interface ChartCell {
  /** The glyph, or a whole run of a joining script. Empty where the glyph to its left spreads into this cell. */
  ch: string;
  color: string;
  /** The glyph takes the empty cells after it as well. */
  wide?: boolean;
  /** Which of the cell's 2 px squares show, 4 across and 8 down: bit `y * 4 + x`. Left out when all do. */
  mask?: number;
  /** What is drawn behind this glyph in the same cell. */
  under?: ChartCell;
}

/** Cells that pick a mark, and the mark they pick. */
export interface ChartHit {
  col: number;
  row: number;
  w: number;
  h: number;
  index: number;
}

export interface Chart {
  cols: number;
  rows: number;
  /** `cells[row][col]`. */
  cells: ChartCell[][];
  hits: ChartHit[];
  /** One sentence for each index, for the readout. */
  marks: string[];
}

/** What a number means: minutes (1h 05m), a plain count, or a percentage (0 to 100). */
export type Unit = "minutes" | "count" | "percent";

const SX = 4;
const SY = 8;
const FULL = 0xffffffff;
/** The narrowest chart: anything narrower is laid out at this many columns. */
const MIN_COLS = 36;

/** The squares from x0 to x1 and y0 to y1 of a cell, ends left out. */
function squares(x0: number, x1: number, y0: number, y1: number): number {
  let bits = 0;
  for (let y = Math.max(0, y0); y < Math.min(SY, y1); y++) for (let x = Math.max(0, x0); x < Math.min(SX, x1); x++) bits |= 1 << (y * SX + x);
  return bits >>> 0;
}

/** The full block's cuts the font has as glyphs of their own: they need no mask. */
const CUTS = new Map<number, string>([
  ...[..."▁▂▃▄▅▆▇"].map((ch, i): [number, string] => [squares(0, SX, SY - 1 - i, SY), ch]),
  [squares(0, 1, 0, SY), "▎"],
  [squares(0, 2, 0, SY), "▌"],
  [squares(0, 3, 0, SY), "▊"],
  [squares(2, 4, 0, SY), "▐"],
  [squares(0, SX, 0, 4), "▀"],
  [squares(0, SX, 0, 1), "▔"],
]);

/** A glyph cut to these squares, as the font's own glyph where it has one. */
function cut(ch: string, color: string, mask: number): ChartCell {
  if (mask === FULL) return { ch, color };
  const own = ch === LOOK.solid ? CUTS.get(mask) : undefined;
  return own ? { ch: own, color } : { ch, color, mask };
}

const CUT_OF = new Map([...CUTS].map(([mask, ch]) => [ch, mask]));

/** The fill a cell shows, one of the shades, or undefined for any other glyph. */
const inkOf = (c: ChartCell): string | undefined => (CUT_OF.has(c.ch) ? LOOK.solid : (LOOK.shades as readonly string[]).includes(c.ch) ? c.ch : undefined);
/** The squares a filled cell covers; none for a letter, whose ground shows through. */
export const maskOf = (c: ChartCell): number => (inkOf(c) === undefined ? 0 : (c.mask ?? CUT_OF.get(c.ch) ?? FULL));

/** What is left of a cell once these squares are covered. */
function behind(c: ChartCell | undefined, covered: number): ChartCell | undefined {
  if (!c) return undefined;
  const under = behind(c.under, covered);
  const ink = inkOf(c);
  if (ink === undefined) return under ? { ...c, under } : c;
  const left = (maskOf(c) & ~covered) >>> 0;
  if (left === 0) return under;
  const cell = cut(ink, c.color, left);
  return under ? { ...cell, under } : cell;
}

/** A cell laid in front of another. The same fill in the same colour becomes one cut, and a fill hides what it covers. */
function layered(cell: ChartCell, was: ChartCell): ChartCell {
  if (isBlank(was)) return cell;
  const ink = inkOf(cell);
  if (ink !== undefined && ink === inkOf(was) && cell.color === was.color) {
    const both = cut(ink, cell.color, (maskOf(cell) | maskOf(was)) >>> 0);
    const under = behind(was.under, maskOf(cell));
    return under ? { ...both, under } : both;
  }
  const under = behind(was, maskOf(cell));
  return under ? { ...cell, under } : cell;
}

const blank = (): ChartCell => ({ ch: " ", color: LOOK.ink });
const isBlank = (c: ChartCell): boolean => c.ch === " " && !c.under;

class Grid {
  readonly cells: ChartCell[][];
  readonly hits: ChartHit[] = [];
  readonly marks: string[] = [];

  readonly cols: number;
  readonly rows: number;

  constructor(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
    this.cells = Array.from({ length: rows }, () => Array.from({ length: cols }, blank));
  }

  /** Lays a cell in front of what is there. */
  put(col: number, row: number, cell: ChartCell): void {
    const line = this.cells[row];
    if (!line || col < 0 || col >= this.cols) return;
    line[col] = layered(cell, line[col]);
  }

  /** Fills squares x0 to x1, y0 to y1 of the whole grid with one glyph. A sliver one square thin is filled whole: a weave could leave nothing of it. */
  fill(x0: number, x1: number, y0: number, y1: number, shade: string, color: string): void {
    const ch = Math.min(x1 - x0, y1 - y0) < 2 ? LOOK.solid : shade;
    for (let row = Math.floor(y0 / SY); row * SY < y1; row++) {
      for (let col = Math.floor(x0 / SX); col * SX < x1; col++) {
        const mask = squares(x0 - col * SX, x1 - col * SX, y0 - row * SY, y1 - row * SY);
        if (mask) this.put(col, row, cut(ch, color, mask));
      }
    }
  }

  /** Takes the fills off squares x0 to x1, y0 to y1; text stays. The air round a line that crosses a filled mark. */
  clear(x0: number, x1: number, y0: number, y1: number): void {
    for (let row = Math.max(0, Math.floor(y0 / SY)); row < this.rows && row * SY < y1; row++) {
      for (let col = Math.max(0, Math.floor(x0 / SX)); col < this.cols && col * SX < x1; col++) {
        const mask = squares(x0 - col * SX, x1 - col * SX, y0 - row * SY, y1 - row * SY);
        if (mask) this.cells[row][col] = behind(this.cells[row][col], mask) ?? blank();
      }
    }
  }

  /** Writes a text, cut to `max` cells, and gives the cells it took. What lies under text shows only when `over` is set. */
  write(col: number, row: number, text: string, color: string, max = this.cols - col, over = false): number {
    let at = col;
    for (const p of pieces(clip(text, Math.min(max, this.cols - col)))) {
      for (let i = 0; i < p.cells; i++) {
        const cell: ChartCell = i > 0 ? { ch: "", color } : p.cells > 1 ? { ch: p.ch, color, wide: true } : { ch: p.ch, color };
        if (over) this.put(at + i, row, cell);
        else this.cells[row][at + i] = cell;
      }
      at += p.cells;
    }
    return at - col;
  }

  right(end: number, row: number, text: string, color: string, max: number): void {
    const fit = clip(text, max);
    this.write(end - cellsOf(fit), row, fit, color, max);
  }

  hit(col: number, row: number, w: number, h: number, index: number): void {
    const c0 = Math.max(0, col);
    const r0 = Math.max(0, row);
    const c1 = Math.min(this.cols, col + w);
    const r1 = Math.min(this.rows, row + h);
    if (c1 > c0 && r1 > r0) this.hits.push({ col: c0, row: r0, w: c1 - c0, h: r1 - r0, index });
  }

  done(): Chart {
    return { cols: this.cols, rows: this.rows, cells: this.cells, hits: this.hits, marks: this.marks };
  }
}

const wideEnough = (cols: number): number => Math.max(MIN_COLS, Math.floor(Number.isFinite(cols) ? cols : MIN_COLS));

/** A chart with nothing to show: one line that says so, and no axes. */
function nothing(cols: number): Chart {
  const g = new Grid(cols, 1);
  g.write(0, 0, LOOK.empty, LOOK.ink3);
  return g.done();
}

/** The mark under a cell, if any. Where marks share a cell, the one whose middle is nearest. */
export function hitAt(chart: Chart, col: number, row: number): number | undefined {
  let best: ChartHit | undefined;
  let near = Infinity;
  for (const h of chart.hits) {
    if (col < h.col || col >= h.col + h.w || row < h.row || row >= h.row + h.h) continue;
    const off = Math.abs(col + 0.5 - (h.col + h.w / 2));
    if (off < near) {
      near = off;
      best = h;
    }
  }
  return best?.index;
}

// ---- text on the grid ----

/** Scripts whose letters join, stack or run right to left: a run is drawn whole, so the browser can shape it. The same list as raster.ts's labels. */
const WHOLE =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Adlam}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Tibetan}\p{Script=Myanmar}\p{Script=Khmer}]/u;
/** Of those, the scripts whose letters are about as narrow as a cell. The rest get a cell and a half a letter. */
const NARROW = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Adlam}]/u;
/** Letters two cells wide: CJK, its punctuation and full-width forms, and emoji. */
const TWO = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Emoji_Presentation}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]|\ufe0f/u;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const graphemes = (text: string): string[] => [...segmenter.segment(text.normalize("NFC").replace(/\s+/gu, " "))].map((s) => s.segment);

interface Piece {
  ch: string;
  cells: number;
}

/** A text cut into what goes in its cells: single letters, and whole runs of a joining script with the spaces between their words. */
function pieces(text: string): Piece[] {
  const letters = graphemes(text);
  const out: Piece[] = [];
  for (let i = 0; i < letters.length; i++) {
    if (!WHOLE.test(letters[i])) {
      out.push({ ch: letters[i], cells: TWO.test(letters[i]) ? 2 : 1 });
      continue;
    }
    let end = i;
    for (let j = i; j < letters.length && (letters[j] === " " || WHOLE.test(letters[j])); j++) if (letters[j] !== " ") end = j;
    const run = letters.slice(i, end + 1);
    out.push({ ch: run.join(""), cells: Math.ceil(run.reduce((n, l) => n + (l === " " || NARROW.test(l) ? 1 : 1.5), 0)) });
    i = end;
  }
  return out;
}

/** Cells a text takes. */
export const cellsOf = (text: string): number => pieces(text).reduce((n, p) => n + p.cells, 0);

/** Letters written right to left: the blocks Unicode keeps for them, their presentation forms included. */
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
/** Characters that turn or hold the direction of the text around them. */
const TURNS = /[\u200f\u061c\u202a-\u202e\u2066-\u2069]/u;

/**
 * A name set apart from the sentence it is put in (Unicode's first strong isolate), so a right-to-left one leaves the numbers after it where they are. For
 * text on the page only: text drawn on the grid has its place cell by cell, and a CSV keeps names as they are. A name with nothing right to left in it is
 * given back as it is.
 */
export const isolate = (text: string): string => (RTL.test(text) || TURNS.test(text) ? `\u2068${text}\u2069` : text);

/**
 * A text cut to fit this many cells, with an ellipsis where it was cut: at its end, or, when the cut falls inside a run written right to left, before
 * that run, since its end is on its left.
 */
export function clip(text: string, max: number): string {
  if (max <= 0) return "";
  if (cellsOf(text) <= max) return text;
  const letters = graphemes(text);
  const all = letters.slice();
  while (letters.length > 0 && cellsOf(letters.join("").trimEnd()) + 1 > max) letters.pop();
  const kept = letters.join("").trimEnd();
  const parts = pieces(kept);
  const last = parts[parts.length - 1]?.ch ?? "";
  const next = all.slice(letters.length).find((l) => l !== " ") ?? "";
  if (RTL.test(last) && RTL.test(next)) return kept.slice(0, kept.length - last.length) + LOOK.ellipsis + last;
  return kept + LOOK.ellipsis;
}

// ---- numbers ----

/** A number a chart can use: anything negative, missing or endless is 0. */
const clean = (v: number | null | undefined): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** An amount in words: "48m", "1h 05m", "under 1m", "312h", "7", "82%". */
export function amount(value: number, unit: Unit): string {
  const v = clean(value);
  if (unit === "percent") return v > 0 && v < 1 ? "under 1%" : `${Math.round(v)}%`;
  if (unit === "count") return String(v % 1 === 0 ? v : Math.round(v * 10) / 10);
  if (v > 0 && v < 1) return "under 1m";
  const m = Math.floor(v + 1e-6);
  const h = Math.floor(m / 60);
  return m < 60 ? `${m}m` : h >= 100 ? `${h}h` : `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

/** An amount on an axis or in a key, with nothing after a whole hour: "2h", "1h 30m". */
const tickText = (v: number, unit: Unit): string => (unit === "minutes" && v > 0 && v % 60 === 0 ? `${v / 60}h` : v === 0 ? "0" : amount(v, unit));

const MINUTE_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360];
/** A key has no line to count along, so its steps may be finer. */
const HEAT_STEPS = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 360];

/** The smallest round step that covers `max` in at most `n` steps. */
function stepFor(max: number, unit: Unit, n: number, steps: readonly number[] = MINUTE_STEPS): number {
  const need = max / n;
  if (unit === "minutes") {
    const small = steps.find((s) => s >= need - 1e-9);
    if (small !== undefined) return small;
  }
  const scale = unit === "minutes" ? 60 : 1;
  for (let p = 1; ; p *= 10) for (const k of unit === "percent" && p === 10 ? [1, 2, 2.5, 5] : [1, 2, 5]) if (k * p * scale >= need - 1e-9) return k * p * scale;
}

// ---- colour ----

const GROUND_RGB = [1, 3, 5].map((i) => parseInt(LOOK.ground.slice(i, i + 2), 16));

/** A colour let back into the ground it is drawn on: k is how much of it stays. Reads #rrggbb and rgb(); any other colour is left as it is. */
export function dim(color: string, k: number): string {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  const rgb = hex ? hex.slice(1).map((h) => parseInt(h, 16)) : /^rgb\(/.test(color) ? (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number) : [];
  return rgb.length === 3 ? `rgb(${rgb.map((v, i) => Math.round(GROUND_RGB[i] + (v - GROUND_RGB[i]) * k)).join(" ")})` : color;
}

/** The shade of the i-th of n marks that touch in a row, or in a ring, where the last touches the first too: no two neighbours share one or come close. */
export function shadeFor(i: number, n: number, ring = false): string {
  const order = LOOK.shadeOrder;
  const last = ring && n > 1 && i === n - 1;
  // Where a ring would close on the same shade or the next heaviest, its last slice steps aside.
  const at = last && n % 4 === 1 ? 1 : last && n % 4 === 3 ? 3 : i % order.length;
  return LOOK.shades[order[at]];
}

// ---- legend ----

interface Key {
  name: string;
  /** Two cells that look like the mark. */
  look: readonly [ChartCell, ChartCell];
}

/** A key for marks filled with one glyph. */
const swatch = (name: string, ch: string, color: string): Key => ({ name, look: [{ ch, color }, { ch, color }] });

/** A key for a line with these dashes. */
function lineKey(name: string, color: string, [on, off]: readonly number[]): Key {
  const mask = (from: number): number => [0, 1, 2, 3].reduce((bits, x) => ((from + x) % (on + off) < on ? bits | squares(x, x + 1, 4, 5) : bits), 0) >>> 0;
  return { name, look: [cut(LOOK.solid, color, mask(0)), cut(LOOK.solid, color, mask(SX))] };
}

/** Where a legend's entries go: as many to a row as fit. */
function legendRows(keys: readonly Key[], cols: number): Key[][] {
  const rows: Key[][] = [];
  let at = Infinity;
  for (const k of keys) {
    const w = 3 + Math.min(LOOK.labelMax, cellsOf(k.name));
    if (at + 3 + w > cols) {
      rows.push([]);
      at = -3;
    }
    rows[rows.length - 1].push(k);
    at += 3 + w;
  }
  return rows;
}

function writeLegend(g: Grid, rows: readonly Key[][], top: number): void {
  rows.forEach((keys, r) => {
    let at = 0;
    for (const k of keys) {
      k.look.forEach((cell, c) => g.put(at + c, top + r, cell));
      at += 3;
      at += g.write(at, top + r, k.name, LOOK.ink2, Math.min(LOOK.labelMax, g.cols - at)) + 3;
    }
  });
}

// ---- charts with a height ----

/** A place along a chart's bottom: its name in full for the readout, and what the axis says there. */
export interface Point {
  label: string;
  /** Short text under the plot. When some points have one and some do not, only those are marked (the Mondays, say). Left out everywhere: `label` is used. */
  tick?: string;
  /** Which ticks give way first when they do not all fit: those of the highest rank. 0, or left out, stays longest. */
  rank?: number;
  /** A longer stretch that starts here, on a line of its own under the ticks: the month under its days, the year under its months. A hairline up the plot marks where. */
  major?: string;
  /** Points side by side with the same group are named once, by the first one's tick, between two marks on the ground line: a day's sessions. */
  group?: string;
}

interface Axis {
  /** The value at the top of the plot. */
  top: number;
  step: number;
  rows: number;
  /** Cells kept on the left for the tick labels. */
  left: number;
}

function axisFor(max: number, unit: Unit, rows: number): Axis {
  // A short plot has fewer ticks: two rows at least from one to the next.
  const step = stepFor(max, unit, Math.max(1, Math.min(LOOK.ticks, Math.floor(rows / 2))));
  const n = Math.max(1, Math.ceil(max / step - 1e-9));
  const left = Math.max(...Array.from({ length: n + 1 }, (_, i) => cellsOf(tickText(i * step, unit)))) + 1;
  // A whole number of rows to a tick, so a tick's line falls between two rows.
  return { top: n * step, step, rows: n * Math.max(1, Math.round(rows / n)), left };
}

/** How high a value stands, in squares. Anything above zero shows. */
const heightOf = (v: number, axis: Axis): number => (v > 0 ? Math.max(1, Math.round((v / axis.top) * axis.rows * SY)) : 0);

interface Places {
  /** Squares from one place to the next, fractions allowed, so the places always fill the plot. */
  slot: number;
  /** Points averaged into one place, 1 unless there are too many to show. */
  group: number;
  count: number;
}

/** Spreads n points over `cols` cells. A place is never under `least` squares: three for a column, two for the mark and one for the gap. */
function placesFor(n: number, cols: number, least = 3): Places {
  const group = Math.max(1, Math.ceil((n * least) / (cols * SX)));
  const count = Math.ceil(n / group);
  return { slot: (cols * SX) / count, group, count };
}

/** The same places at a step of whole cells (of whole squares when a place is under a cell), so every mark and every gap is the same width at any density. */
function evenPlaces(p: Places): Places {
  return { ...p, slot: p.slot >= SX ? Math.floor(p.slot / SX) * SX : Math.floor(p.slot) };
}

/** A mark's first square and its width, the same for every place. */
function markIn(p: Places, i: number, touching: boolean): [number, number] {
  const most = touching ? Infinity : LOOK.colMax * SX;
  const w = Math.min(most, Math.floor(p.slot) - (touching ? 1 : Math.max(1, Math.round(p.slot * 0.25))));
  return [Math.round(middle(p, i) - w / 2), w];
}

/** The mean of each place's values; null where it has none. */
function gather(values: readonly (number | null | undefined)[], p: Places): (number | null)[] {
  return Array.from({ length: p.count }, (_, i) => {
    const part = values.slice(i * p.group, (i + 1) * p.group).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    return part.length ? part.reduce((a, v) => a + clean(v), 0) / part.length : null;
  });
}

const middle = (p: Places, i: number): number => (i + 0.5) * p.slot;

interface Frame {
  g: Grid;
  axis: Axis;
  places: Places;
  /** First row and column of the plot, and its width in cells. */
  top: number;
  left: number;
  width: number;
}

interface Under {
  /** Rows under the plot. */
  rows: number;
  texts: { row: number; col: number; text: string }[];
  /** Marks down from the ground line where one group of places ends and the next starts, in squares from the plot's left edge. */
  marks: number[];
  /** Hairlines up the plot where a longer stretch starts, in squares from the plot's left edge. */
  lines: number[];
}

/**
 * What stands under the plot. Ticks: one row when they all fit; when they do not, those of the highest rank give way, rank by rank, and then as many as fit
 * at even steps; a few named places with no rank (bins) may take two rows by turns instead. Groups: a mark on the ground line between two, and each
 * group's name between its marks, where it fits.
 * Longer stretches (months, years): a row of their own at the bottom, each name starting where its stretch does.
 */
function under(points: readonly Point[], p: Places, width: number): Under {
  const placeOf = (i: number): number => Math.floor(i / p.group);
  const grouped = points.some((q) => q.group !== undefined);
  const marked = points.some((q) => q.tick !== undefined);
  const ranked = points.some((q) => q.rank !== undefined || q.major !== undefined);
  const marks: number[] = [];
  const all: { text: string; at: number; rank: number }[] = [];
  if (grouped) {
    for (let i = 0, end = 0; i < points.length; i = end) {
      for (end = i + 1; end < points.length && points[end].group === points[i].group; ) end++;
      const x0 = Math.round(placeOf(i) * p.slot);
      const x1 = Math.round((placeOf(end - 1) + 1) * p.slot);
      if (marks[marks.length - 1] !== x0) marks.push(x0);
      marks.push(x1);
      const text = points[i].tick;
      if (text) all.push({ text, at: (x0 + x1) / 2 / SX, rank: points[i].rank ?? 0 });
    }
  } else {
    points.forEach((q, i) => {
      const text = marked ? q.tick : q.label;
      if (text) all.push({ text, at: middle(p, placeOf(i)) / SX, rank: q.rank ?? 0 });
    });
  }
  type Laid = { row: number; col: number; text: string }[];
  const lay = (some: readonly { text: string; at: number }[], rows: number, skip = false): Laid | undefined => {
    const ends = Array.from({ length: rows }, () => -1);
    const out: Laid = [];
    for (let i = 0; i < some.length; i++) {
      const text = clip(some[i].text, width);
      const w = cellsOf(text);
      const col = Math.min(width - w, Math.max(0, Math.round(some[i].at - w / 2)));
      if (col < ends[i % rows]) {
        if (skip) continue;
        return undefined;
      }
      ends[i % rows] = col + w + 1;
      out.push({ row: i % rows, col, text });
    }
    return out;
  };
  let ticks: Laid | undefined;
  if (grouped) ticks = lay(all, 1, true);
  else {
    // Two rows only for a few named places (bins); a long row of dates is thinned instead.
    const few = points.length <= 12 && !ranked ? lay(all, 2) : undefined;
    ticks = lay(all, 1) ?? few;
    for (let rank = Math.max(0, ...all.map((t) => t.rank)) - 1; !ticks && rank >= 0; rank--) ticks = lay(all.filter((t) => t.rank <= rank), 1);
    const first = all.filter((t) => t.rank === 0);
    for (let every = 2; !ticks; every++) ticks = lay(first.filter((_, i) => i % every === 0), 1);
  }
  const texts = ticks ?? [];
  const tickRows = Math.max(1, ...texts.map((t) => t.row + 1));
  const lines: number[] = [];
  const majors: { col: number; text: string; first: boolean }[] = [];
  points.forEach((q, i) => {
    if (!q.major) return;
    const x = Math.round(placeOf(i) * p.slot);
    const text = clip(q.major, width);
    const col = Math.min(width - cellsOf(text), Math.floor(x / SX));
    const last = majors[majors.length - 1];
    if (last && last.col + cellsOf(last.text) + 1 > col) {
      // The stretch the plot opens in the middle of gives way to the first whole one; any other keeps its place and the next goes unnamed.
      if (!last.first) return void (x > 0 && lines.push(x));
      majors.pop();
    }
    majors.push({ col, text, first: x === 0 });
    if (x > 0) lines.push(x);
  });
  for (const m of majors) texts.push({ row: tickRows, col: m.col, text: m.text });
  return { rows: tickRows + (majors.length ? 1 : 0), texts, marks, lines };
}

/** How a frame differs from the plain one. */
interface FrameLook {
  /** Steps the places by whole cells and ends the plot with the last of them, so the few cells left over do not look like one more empty place. */
  even?: boolean;
  /** The least squares a place may have: 3 for columns (the default), 1 where only a line or the ground under it is drawn. */
  least?: number;
  /** The most rows the whole chart may take. The plot gives way, row by row, down to LOOK.plotMin. */
  fit?: number;
}

/** The grid with its ticks and ground line, before any mark: legend on top, a row for the top tick's label, the plot, then the places' names. */
function frame(cols: number, points: readonly Point[], max: number, unit: Unit, height: number, keys: readonly Key[], right: number, look: FrameLook = {}): Frame {
  const legend = legendRows(keys, cols);
  const top = legend.length + (legend.length ? 1 : 0) + 1;
  const lay = (rows: number) => {
    const axis = axisFor(max, unit, rows);
    const room = cols - axis.left - right;
    const spread = placesFor(points.length, room, look.least);
    const places = look.even ? evenPlaces(spread) : spread;
    const width = look.even ? Math.ceil((places.slot * places.count) / SX) : room;
    const below = under(points, places, width);
    const note = places.group > 1 ? 1 : 0;
    return { axis, places, width, below, note, rows: top + axis.rows + below.rows + note };
  };
  let laid = lay(height);
  // A short window: the plot is as tall as leaves the whole chart in sight.
  for (let rows = height - 1; look.fit !== undefined && laid.rows > look.fit && rows >= LOOK.plotMin; rows--) laid = lay(rows);
  const { axis, places, width, below, note } = laid;
  const g = new Grid(cols, laid.rows);
  writeLegend(g, legend, 0);
  const x0 = axis.left * SX;
  const x1 = (axis.left + width) * SX;
  const floor = (top + axis.rows) * SY;
  for (const x of below.lines) g.fill(x0 + x, x0 + x + 1, top * SY, floor, LOOK.solid, LOOK.grid);
  for (let v = 0, i = 0; v <= axis.top + 1e-9; v = ++i * axis.step) {
    // The tick's line runs along the top edge of the row below it; its label stands on the line.
    const row = top + axis.rows - Math.round((v / axis.top) * axis.rows);
    g.fill(x0, x1, row * SY, row * SY + 1, LOOK.solid, i === 0 ? LOOK.base : LOOK.grid);
    g.right(axis.left - 1, row - 1, tickText(v, unit), LOOK.ink3, axis.left - 1);
  }
  // Half a row down from the ground line, between the names.
  for (const x of below.marks) g.fill(x0 + Math.min(x, width * SX - 1), x0 + Math.min(x, width * SX - 1) + 1, floor, floor + SY / 2, LOOK.solid, LOOK.base);
  for (const t of below.texts) g.write(axis.left + t.col, top + axis.rows + t.row, t.text, LOOK.ink3, width - t.col, true);
  if (note) g.write(0, g.rows - 1, `Shown as averages of ${places.group}.`, LOOK.ink3);
  return { g, axis, places, top, left: axis.left, width };
}

/** Every point picks its place from top to bottom, so a small bar is as easy to point at as a tall one. */
function placeHits(f: Frame, points: number): void {
  const { slot, group } = f.places;
  for (let i = 0; i < points; i++) {
    const place = Math.floor(i / group);
    const c0 = Math.floor((place * slot) / SX + 1e-9);
    f.g.hit(f.left + c0, f.top, Math.ceil(((place + 1) * slot) / SX - 1e-9) - c0, f.axis.rows, i);
  }
}

/** Writes each column's value on top of it: all of them when they fit side by side, else only the tallest. */
function columnValues(f: Frame, totals: readonly (number | null)[], unit: Unit, onlyTallest = false): void {
  const texts = totals.map((v) => (clean(v) > 0 ? amount(clean(v), unit) : ""));
  const all = !onlyTallest && texts.length <= LOOK.valued && Math.max(...texts.map(cellsOf)) * SX < f.places.slot;
  const tallest = totals.reduce<number>((best, v, i) => (clean(v) > clean(totals[best]) ? i : best), 0);
  texts.forEach((text, i) => {
    if (!text || (!all && i !== tallest)) return;
    const w = cellsOf(text);
    const col = f.left + Math.min(f.width - w, Math.max(0, Math.round(middle(f.places, i) / SX - w / 2)));
    // On top of a tick's line, never on another mark: where its neighbours stand as tall, the row above them.
    const clear = (row: number): boolean => f.g.cells[row]?.slice(col, col + w).every((c) => isBlank(c) || c.color === LOOK.grid) ?? false;
    for (let row = f.top + f.axis.rows - Math.ceil(heightOf(clean(totals[i]), f.axis) / SY) - 1, tries = 0; row >= f.top - 1 && tries < 3; row--, tries++) {
      if (!clear(row)) continue;
      f.g.write(col, row, text, LOOK.ink, w);
      break;
    }
  });
}

// ---- specs ----

export interface Bar extends Point {
  value: number;
  /** Left out: the chart's own colour. */
  color?: string;
  /** Added to the bar's sentence, as in "Best day". */
  note?: string;
  /** What the value is out of, for a row: the rest of the way there is drawn as a faint track, and the value reads "4 of 5". */
  of?: number;
}

export interface BarSpec {
  cols: number;
  unit: Unit;
  bars: readonly Bar[];
  /** Rows of names with bars to the right (default), or columns along time. */
  direction?: "rows" | "columns";
  color?: string;
  /** Rows of plot, for columns. */
  height?: number;
  /** The most rows the whole chart may take, for a chart with a height: its plot gives way to fit, down to LOOK.plotMin rows. */
  fit?: number;
}

export interface Series {
  name: string;
  color?: string;
  /** One value for each point. Null: nothing is known there, and a line breaks. */
  values: readonly (number | null)[];
}

export interface StackedSpec {
  cols: number;
  unit: Unit;
  points: readonly Point[];
  series: readonly Series[];
  direction?: "rows" | "columns";
  height?: number;
  /** The most rows the whole chart may take, for a chart with a height: its plot gives way to fit, down to LOOK.plotMin rows. */
  fit?: number;
}

export interface LineSeries extends Series {
  /** A line (default), quiet columns behind the lines, or the quiet ground under where a line would run, with no line of its own (many points, where columns would be slivers). */
  as?: "line" | "columns" | "ground";
  /** For columns: the points whose column is drawn at full strength, as the days that reached their goal. */
  lit?: readonly boolean[];
  /** The key's name for those columns. */
  litName?: string;
}

export interface LineSpec {
  cols: number;
  unit: Unit;
  points: readonly Point[];
  series: readonly LineSeries[];
  /** The goal at each point, drawn as steps. Null or 0: none there. */
  goal?: { name: string; values: readonly (number | null)[] };
  height?: number;
  /** The most rows the whole chart may take, for a chart with a height: its plot gives way to fit, down to LOOK.plotMin rows. */
  fit?: number;
}

export interface Slice {
  label: string;
  value: number;
  color: string;
}

export interface DonutSpec {
  cols: number;
  unit: Unit;
  slices: readonly Slice[];
  /** Said under the total in the middle, as in "in all". */
  center?: string;
}

export interface CalendarSpec {
  cols: number;
  unit: Unit;
  /** Local dates, YYYY-MM-DD, in order. `label` is the date in words. */
  days: readonly { date: string; label: string; value: number }[];
  color?: string;
}

export interface HourSpec {
  cols: number;
  unit: Unit;
  /** `values[weekday][hour]`, Monday first. */
  values: readonly (readonly number[])[];
  color?: string;
}

export interface HistogramSpec {
  cols: number;
  unit: Unit;
  /** What one of them is, in a sentence: ["run", "runs"]. */
  noun?: readonly [string, string];
  bins: readonly Bar[];
  color?: string;
  height?: number;
  /** The most rows the whole chart may take, for a chart with a height: its plot gives way to fit, down to LOOK.plotMin rows. */
  fit?: number;
  /** The first bin that counts for more (runs long enough to be lock-in): it and the ones after are solid at full strength, the ones before woven and fainter. */
  from?: number;
}

export interface Tile {
  label: string;
  /** "14h 20m", "82%", "6 days": the digits are drawn large. */
  value: string;
  note?: string;
  /** How far along the value is: a bar under the note, filled to `value` of `of`. */
  meter?: { value: number; of: number; color?: string };
}

// ---- time along the bottom ----

/** A day or a week of a chart along time: local dates, YYYY-MM-DD, ends included. */
export interface Span {
  from: string;
  to: string;
}

/**
 * What stands under a chart along time, for each of its days or weeks. A few days: each by its weekday and number ("Mon 21"). More: the Mondays by their
 * number, with the months on the line below. Weeks: the months, with the years on the line below; when the months do not all fit the quarters stay, then
 * the half years, then each January. The first month or year is named where the chart starts, and with its year when the days cross into another.
 */
export function timeAxis(spans: readonly Span[], unit: "day" | "week"): Pick<Point, "tick" | "rank" | "major">[] {
  const monthOf = (day: string): number => Number(day.slice(5, 7)) - 1;
  const years = spans.length > 0 && spans[0].from.slice(0, 4) !== spans[spans.length - 1].to.slice(0, 4);
  if (unit === "day") {
    const few = spans.length <= LOOK.fewDays;
    return spans.map(({ from }, i) => {
      const weekday = (dayNumber(from) + 3) % 7; // 1 January 1970 was a Thursday
      const number = String(Number(from.slice(8)));
      const month = MONTHS[monthOf(from)];
      const starts = i === 0 || number === "1";
      const named = years && (i === 0 || monthOf(from) === 0) ? `${month} ${from.slice(0, 4)}` : month;
      return { tick: few ? `${WEEKDAYS[weekday]} ${number}` : weekday === 0 ? number : undefined, major: starts ? named : undefined };
    });
  }
  return spans.map(({ from, to }, i) => {
    // The week the first of a month falls in names the month, and the week 1 January falls in the year.
    const starts = from.slice(8) === "01" || from.slice(0, 7) !== to.slice(0, 7);
    const month = monthOf(to);
    const tick = starts ? MONTHS[month] : undefined;
    return { tick, rank: month % 12 === 0 ? 0 : month % 6 === 0 ? 1 : month % 3 === 0 ? 2 : 3, major: starts && month === 0 ? to.slice(0, 4) : i === 0 ? from.slice(0, 4) : undefined };
  });
}

/**
 * For each stretch of days (a week, say), the mean of the values from `window` days back to its last day: a smoothed line through a jagged one. `ends[i]` is
 * the index in `values` of stretch i's last day. Null where fewer than `least` days lie that far back, so the line starts once it means something.
 */
export function trailingMean(values: readonly number[], ends: readonly number[], window: number, least: number): (number | null)[] {
  const sums = [0];
  for (const v of values) sums.push(sums[sums.length - 1] + clean(v));
  return ends.map((end) => {
    const to = Math.min(values.length, end + 1);
    const from = Math.max(0, to - window);
    return to - from >= Math.max(1, least) ? (sums[to] - sums[from]) / (to - from) : null;
  });
}

// ---- bars ----

/** A mark in words, on the page: whatever the caller named it, or notes about it, is set apart from the numbers. */
const sentence = (name: string, text: string, note?: string): string => `${isolate(name)}: ${text}.${note ? ` ${isolate(note)}.` : ""}`;

interface Row {
  label: string;
  total: number;
  parts: readonly { value: number; color: string; shade: string }[];
  /** What the total is out of. */
  of?: number;
}

/** A row's amount: "4 of 5" where it is out of something. */
const rowText = (r: Row, unit: Unit): string => (r.of !== undefined ? `${amount(r.total, unit)} of ${amount(r.of, unit)}` : r.total > 0 ? amount(r.total, unit) : "0");

/** Names on the left, bars from one line, each total at its bar's end. */
function rowsOf(cols: number, rows: readonly Row[], unit: Unit, keys: readonly Key[], thick: number = LOOK.bar): Grid {
  const legend = legendRows(keys, cols);
  const top = legend.length + (legend.length ? 1 : 0);
  const pitch = 1 + LOOK.barGap;
  const g = new Grid(cols, top + rows.length * pitch - LOOK.barGap);
  writeLegend(g, legend, 0);
  const name = Math.min(LOOK.labelMax, Math.floor(cols * LOOK.labelShare), Math.max(...rows.map((r) => cellsOf(r.label))));
  const value = Math.max(...rows.map((r) => cellsOf(rowText(r, unit))));
  const left = name + 2;
  const room = (cols - left - value - 1) * SX;
  const max = Math.max(...rows.map((r) => Math.max(r.total, r.of ?? 0)));
  const [y0, y1] = [(SY - thick) / 2, (SY + thick) / 2];
  rows.forEach((r, i) => {
    const y = top + i * pitch;
    g.write(0, y, r.label, LOOK.ink2, name);
    let sum = 0;
    let at = 0;
    r.parts.forEach((p, k) => {
      if (p.value <= 0) return;
      sum += p.value;
      const end = Math.min(room, Math.max(at + 1, Math.round((sum / max) * room)));
      // Two parts that touch keep a gap of one square.
      const more = r.parts.slice(k + 1).some((q) => q.value > 0);
      g.fill(left * SX + at, left * SX + (more && end - at > 1 ? end - 1 : end), y * SY + y0, y * SY + y1, p.shade, p.color);
      at = end;
    });
    if (r.of !== undefined) {
      // The rest of the way: a faint track, a square clear of the bar.
      const end = Math.min(room, Math.round((r.of / max) * room));
      const from = at > 0 ? at + 1 : 0;
      if (end - from >= 2) g.fill(left * SX + from, left * SX + end, y * SY + y0, y * SY + y1, LOOK.shades[0], dim(r.parts[0]?.color ?? LOOK.accent, LOOK.track));
      at = Math.max(at, end);
    }
    g.write(left + Math.ceil(at / SX) + (at > 0 ? 1 : 0), y, rowText(r, unit), r.total > 0 ? LOOK.ink : LOOK.ink3);
    g.hit(0, y, cols, 1, i);
  });
  return g;
}

export function barChart(spec: BarSpec): Chart {
  const cols = wideEnough(spec.cols);
  const values = spec.bars.map((b) => clean(b.value));
  const max = Math.max(0, ...values);
  // A row that is out of something has a track to show even when nothing of it is there yet.
  if (max === 0 && !(spec.direction !== "columns" && spec.bars.some((b) => clean(b.of) > 0))) return nothing(cols);
  const colorOf = (b: Bar): string => b.color ?? spec.color ?? LOOK.accent;
  let g: Grid;
  if (spec.direction === "columns") {
    const f = frame(cols, spec.bars, max, spec.unit, spec.height ?? LOOK.plotRows, [], 0, { fit: spec.fit });
    columns(f, values, (i) => colorOf(spec.bars[i * f.places.group]), false);
    columnValues(f, gather(values, f.places), spec.unit);
    placeHits(f, values.length);
    g = f.g;
  } else {
    const rows = spec.bars.map((b, i): Row => {
      const row = { label: b.label, total: values[i], parts: [{ value: values[i], color: colorOf(b), shade: LOOK.solid }] };
      return b.of === undefined ? row : { ...row, of: Math.max(values[i], clean(b.of)) };
    });
    g = rowsOf(cols, rows, spec.unit, []);
    g.marks.push(...rows.map((r, i) => sentence(r.label, rowText(r, spec.unit), spec.bars[i].note)));
    return g.done();
  }
  g.marks.push(...spec.bars.map((b, i) => sentence(b.label, amount(values[i], spec.unit), b.note)));
  return g.done();
}

/** One column a place, standing on the ground line. */
function columns(f: Frame, values: readonly (number | null)[], color: (place: number) => string, touching: boolean, ch: (place: number) => string = () => LOOK.solid): void {
  const floor = (f.top + f.axis.rows) * SY;
  gather(values, f.places).forEach((v, i) => {
    const h = heightOf(clean(v), f.axis);
    const [x, w] = markIn(f.places, i, touching);
    if (h > 0) f.g.fill(f.left * SX + x, f.left * SX + x + w, floor - h, floor, ch(i), color(i));
  });
}

export function stackedBarChart(spec: StackedSpec): Chart {
  const cols = wideEnough(spec.cols);
  const { points, series, unit } = spec;
  const at = (s: number, i: number): number => clean(series[s].values[i]);
  const totals = points.map((_, i) => series.reduce((a, _s, s) => a + at(s, i), 0));
  const max = Math.max(0, ...totals);
  if (max === 0) return nothing(cols);
  const colorOf = (s: number): string => series[s].color ?? LOOK.accent;
  const shades = series.map((_, i) => shadeFor(i, series.length));
  const keys = series.map((s, i) => swatch(s.name, shades[i], colorOf(i)));
  let g: Grid;
  if (spec.direction === "columns") {
    const f = frame(cols, points, max, unit, spec.height ?? LOOK.plotRows, keys, 0, { fit: spec.fit });
    const floor = (f.top + f.axis.rows) * SY;
    const parts = series.map((s) => gather(points.map((_, i) => clean(s.values[i])), f.places));
    const sums = Array.from({ length: f.places.count }, (_, i) => parts.reduce((a, p) => a + clean(p[i]), 0));
    sums.forEach((_, i) => {
      const [x, w] = markIn(f.places, i, false);
      let sum = 0;
      let done = 0;
      parts.forEach((p, s) => {
        const v = clean(p[i]);
        if (v === 0) return;
        sum += v;
        const h = Math.min(f.axis.rows * SY, Math.max(done + 1, heightOf(sum, f.axis)));
        const more = parts.slice(s + 1).some((q) => clean(q[i]) > 0);
        f.g.fill(f.left * SX + x, f.left * SX + x + w, floor - (more && h - done > 1 ? h - 1 : h), floor - done, shades[s], colorOf(s));
        done = h;
      });
    });
    columnValues(f, sums, unit);
    placeHits(f, points.length);
    g = f.g;
  } else {
    const rows = points.map((p, i) => ({ label: p.label, total: totals[i], parts: series.map((_, s) => ({ value: at(s, i), color: colorOf(s), shade: shades[s] })) }));
    g = rowsOf(cols, rows, unit, keys, series.length > 1 ? LOOK.barParts : LOOK.bar);
  }
  g.marks.push(
    ...points.map((p, i) => {
      const some = series.flatMap((s, k) => (at(k, i) > 0 ? [`${isolate(s.name)} ${amount(at(k, i), unit)}`] : []));
      return sentence(p.label, amount(totals[i], unit), some.length ? some.join(", ") : undefined);
    }),
  );
  return g.done();
}

export function histogram(spec: HistogramSpec): Chart {
  const cols = wideEnough(spec.cols);
  const values = spec.bins.map((b) => clean(b.value));
  const max = Math.max(0, ...values);
  if (max === 0) return nothing(cols);
  const f = frame(cols, spec.bins, max, spec.unit, spec.height ?? LOOK.plotRows, [], 0, { even: true, fit: spec.fit });
  const from = spec.from ?? 0;
  const colorOf = (i: number): string => spec.bins[i].color ?? spec.color ?? LOOK.accent;
  // Where columns stand for several bins none is told from the next.
  const told = f.places.group === 1;
  // With a threshold, texture and strength both say which side a bin is on: woven and fainter under it, solid from it.
  columns(f, values, (i) => (told && i < from ? dim(colorOf(i), LOOK.faint) : colorOf(i)), true, (i) => (told && from > 0 && i >= from ? LOOK.solid : LOOK.bin));
  columnValues(f, gather(values, f.places), spec.unit);
  placeHits(f, values.length);
  const noun = (v: number): string => (spec.noun ? ` ${spec.noun[v === 1 ? 0 : 1]}` : "");
  f.g.marks.push(...spec.bins.map((b, i) => sentence(b.label, amount(values[i], spec.unit) + noun(values[i]), b.note)));
  return f.g.done();
}

// ---- lines ----

/**
 * Where a series' line runs: the square it is in for every square across the plot, straight from point to point and missing where a value is. The font has
 * no braille and its box glyphs would put a value up to half a row off, so lines are cut from full blocks, as exact as the columns behind them.
 */
function pathOf(f: Frame, values: readonly (number | null)[]): (number | undefined)[] {
  const floor = (f.top + f.axis.rows) * SY;
  return Array.from({ length: f.width * SX }, (_, x) => {
    const at = (x + 0.5) / f.places.slot - 0.5;
    // The square nearest a point shows the point, so a lone value and the last one are drawn.
    const near = Math.round(at);
    const u = Math.abs(at - near) * f.places.slot <= 0.5 ? near : at;
    const i = Math.floor(u);
    const a = values[i] ?? null;
    const b = u === i ? a : (values[i + 1] ?? null);
    if (a === null || b === null) return undefined;
    return floor - 1 - Math.round(((a + (b - a) * (u - i)) / f.axis.top) * f.axis.rows * SY);
  });
}

/** A path drawn a square thick, in dashes. Gives the square it ends in. */
function trace(f: Frame, path: readonly (number | undefined)[], [on, off]: readonly number[], color: string, cased = false): { x: number; y: number } | undefined {
  let end: { x: number; y: number } | undefined;
  /** Each square across: the squares the line takes there, top and bottom. */
  const each = (draw: (x: number, y0: number, y1: number) => void): void => {
    let was: number | undefined;
    path.forEach((y, x) => {
      if (y === undefined) return void (was = undefined);
      // Down or up to the square beside the one before, so a steep line has no holes.
      const from = was === undefined || was === y ? y : was < y ? was + 1 : was - 1;
      if (x % (on + off) < on) draw(f.left * SX + x, Math.min(y, from), Math.max(y, from) + 1);
      was = y;
      end = { x: f.left * SX + x, y };
    });
  };
  // The air first, all along, so it never takes a square of the line itself.
  if (cased) {
    const floor = (f.top + f.axis.rows) * SY;
    each((x, y0, y1) => f.g.clear(x - 1, x + 2, Math.max(f.top * SY, y0 - 1), Math.min(floor, y1 + 1)));
    // And round the dot the line ends in.
    if (end) f.g.clear(end.x - 2, end.x + 4, end.y - 2, Math.min(floor, end.y + 4));
  }
  each((x, y0, y1) => f.g.fill(x, x + 1, y0, y1, LOOK.solid, color));
  return end;
}

export function lineChart(spec: LineSpec): Chart {
  const cols = wideEnough(spec.cols);
  const { points, series, unit } = spec;
  const known = series.map((s) => points.map((_, i) => (typeof s.values[i] === "number" ? clean(s.values[i]) : null)));
  const goals = points.map((_, i) => clean(spec.goal?.values[i]));
  const most = Math.max(0, ...known.flat().map(clean));
  if (most === 0) return nothing(cols);
  const colorOf = (s: LineSeries): string => s.color ?? LOOK.accent;
  const drawn = (s: LineSeries): boolean => s.as !== "columns" && s.as !== "ground";
  const lines = series.filter(drawn);
  const dashOf = (s: LineSeries): readonly number[] => LOOK.lineDash[lines.indexOf(s) % LOOK.lineDash.length];
  const goalName = goals.some((v) => v > 0) ? spec.goal?.name : undefined;
  const keys = series.flatMap((s) => {
    if (drawn(s)) return [lineKey(s.name, colorOf(s), dashOf(s))];
    const quiet = swatch(s.name, "▆", dim(colorOf(s), LOOK.quiet));
    return s.litName && points.some((_, i) => s.lit?.[i]) ? [quiet, swatch(s.litName, "▆", dim(colorOf(s), LOOK.lit))] : [quiet];
  });
  if (goalName) keys.push(lineKey(goalName, LOOK.goal, LOOK.goalDash));
  // What the lines end at is written beside their ends.
  const lastOf = (values: readonly (number | null)[]): number | null => values[points.length - 1] ?? null;
  const ends = series.map((s, k) => (drawn(s) ? lastOf(known[k]) : null));
  const goalEnd = goalName ? goals[points.length - 1] : 0;
  const endTexts = [...ends.map((v) => (v === null ? "" : amount(v, unit))), goalEnd > 0 ? tickText(goalEnd, unit) : ""];
  const right = Math.max(...endTexts.map(cellsOf)) + 1;
  // Columns need room to stand apart; a line needs a square a point.
  const least = series.some((s) => s.as === "columns") ? 3 : 1;
  const f = frame(cols, points, Math.max(most, ...goals), unit, spec.height ?? LOOK.plotRows, keys.length > 1 ? keys : [], right > 1 ? right : 0, { least, fit: spec.fit });
  // A line that crosses a filled mark keeps a square of air round it.
  const cased = series.some((s) => !drawn(s));
  const floor = (f.top + f.axis.rows) * SY;
  const paths = series.map((s, k) => (s.as === "columns" ? [] : pathOf(f, gather(known[k], f.places))));
  series.forEach((s, k) => {
    if (s.as === "columns") {
      // A place that stands for several days is lit only when all of them are.
      const lit = (place: number): boolean => {
        const from = place * f.places.group;
        return s.lit !== undefined && points.slice(from, from + f.places.group).every((_, i) => s.lit?.[from + i] === true);
      };
      columns(f, known[k], (place) => dim(colorOf(s), lit(place) ? LOOK.lit : LOOK.quiet), false);
    } else if (s.as === "ground") {
      // Everything from where the line would run down to the floor.
      paths[k].forEach((y, x) => {
        if (y !== undefined && y + 1 < floor) f.g.fill(f.left * SX + x, f.left * SX + x + 1, y + 1, floor, LOOK.solid, dim(colorOf(s), LOOK.quiet));
      });
    }
  });
  // The goal's steps lie exactly at their height, on top of the columns that reach them.
  const steps = goalName ? gather(goals, f.places).map((v) => heightOf(clean(v), f.axis)) : [];
  for (let i = 0, end = 0; i < steps.length; i = end) {
    for (end = i + 1; end < steps.length && steps[end] === steps[i]; ) end++;
    const [on, off] = LOOK.goalDash;
    const x1 = Math.round(end * f.places.slot);
    // Each step starts with a whole dash, so a weekend's short one still shows.
    if (steps[i] > 0) {
      for (let x = Math.round(i * f.places.slot); x < x1; x += on + off) f.g.fill(f.left * SX + x, f.left * SX + Math.min(x1, x + on), floor - steps[i] - 1, floor - steps[i], LOOK.solid, LOOK.goal);
    }
  }
  const labels: { row: number; text: string; color: string }[] = [];
  series.forEach((s, k) => {
    if (!drawn(s)) return;
    const end = trace(f, paths[k], dashOf(s), colorOf(s), cased);
    if (!end || ends[k] === null) return;
    LOOK.dot.forEach((line, dy) => {
      [...line].forEach((on, dx) => {
        if (on === "#") f.g.fill(end.x + dx - 1, end.x + dx, end.y + dy - 1, end.y + dy, LOOK.solid, colorOf(s));
      });
    });
    labels.push({ row: Math.floor(end.y / SY), text: endTexts[k], color: LOOK.ink });
  });
  // The highest column says what it is: once the lines are drawn, so it never lands on one.
  for (const [k, s] of series.entries()) if (s.as === "columns") columnValues(f, gather(known[k], f.places), unit, true);
  if (goalEnd > 0) labels.push({ row: Math.floor((floor - heightOf(goalEnd, f.axis) - 1) / SY), text: endTexts[series.length], color: LOOK.goal });
  const taken = new Set<number>();
  for (const l of labels) {
    // A label whose row is taken moves to the nearest free one.
    const row = [0, -1, 1, -2, 2, -3, 3].map((d) => l.row + d).find((r) => r >= f.top - 1 && r < f.top + f.axis.rows && !taken.has(r));
    if (row === undefined) continue;
    taken.add(row);
    f.g.write(f.left + f.width + 1, row, l.text, l.color);
  }
  placeHits(f, points.length);
  f.g.marks.push(
    ...points.map((p, i) => {
      const parts = series.flatMap((s, k) => (known[k][i] === null ? [] : [`${isolate(s.name)} ${amount(clean(known[k][i]), unit)}`]));
      if (goals[i] > 0 && spec.goal) parts.push(`${isolate(spec.goal.name)} ${amount(goals[i], unit)}`);
      return `${isolate(p.label)}: ${parts.length ? parts.join(", ") : "nothing yet"}.`;
    }),
  );
  return f.g.done();
}

// ---- donut ----

export function donutChart(spec: DonutSpec): Chart {
  const cols = wideEnough(spec.cols);
  const all = spec.slices.map((s) => ({ ...s, value: clean(s.value), of: "" })).filter((s) => s.value > 0);
  if (all.length === 0) return nothing(cols);
  // The largest keep their place in the caller's order; the rest are one slice at the end.
  const keep = new Set([...all].sort((a, b) => b.value - a.value).slice(0, all.length > LOOK.slices ? LOOK.slices - 1 : LOOK.slices));
  const slices = all.filter((s) => keep.has(s));
  const rest = all.filter((s) => !keep.has(s));
  if (rest.length) {
    slices.push({ label: `${rest.length} others`, value: rest.reduce((a, s) => a + s.value, 0), color: LOOK.rest, of: rest.map((s) => isolate(s.label)).join(", ") });
  }
  const n = slices.length;
  const total = slices.reduce((a, s) => a + s.value, 0);
  // Each share rounded on its own, as a table of the same numbers has it; so they may add up to 99 or 101.
  const parts = slices.map((s) => amount((s.value / total) * 100, "percent"));
  const shade = slices.map((_, i) => shadeFor(i, n, true));
  const size = LOOK.donut.rows;
  const wide = size * 2; // a cell is twice as tall as it is wide
  const beside = cols - wide - 3 >= 24;
  // Beside the ring the key takes every other row while it is no taller than the ring for it.
  const pitch = beside && n * 2 - 1 <= size ? 2 : 1;
  const keyRows = (n - 1) * pitch + 1;
  const g = new Grid(cols, beside ? Math.max(size, keyRows) : size + 1 + keyRows);
  const ringTop = beside ? Math.floor((g.rows - size) / 2) : 0;
  const ringLeft = beside ? 0 : Math.floor((cols - wide) / 2);
  const share = (part: string): string => part.replace("under ", "<");

  const starts = [0];
  for (const s of slices) starts.push(starts[starts.length - 1] + s.value / total);
  const r1 = (size * SY) / 2;
  const r0 = r1 * LOOK.donut.hole;
  /** The slice at a square, or undefined off the ring and in the gap between two slices. */
  const sliceAt = (x: number, y: number): number | undefined => {
    const dx = x + 0.5 - r1;
    const dy = y + 0.5 - r1;
    const r = Math.hypot(dx, dy);
    if (r > r1 || r < r0) return undefined;
    const turn = (Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1; // clockwise from the top
    let i = starts.findIndex((from, k) => k < n && turn >= from && turn < starts[k + 1]);
    if (i < 0) i = n - 1;
    const arc = (from: number): number => Math.abs(turn - from) * 2 * Math.PI * r;
    // A gap of one square where a slice starts, unless the slice is too thin to spare it.
    const thin = arc(starts[i]) + arc(starts[i + 1]) < 4;
    return n > 1 && !thin && arc(starts[i]) < 1 ? undefined : i;
  };
  const cellsOfSlice = slices.map((): [number, number][] => []);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < wide; col++) {
      const masks = new Map<number, number>();
      for (let y = 0; y < SY; y++) {
        for (let x = 0; x < SX; x++) {
          // Four squares across and eight down: a square is as wide as it is tall.
          const i = sliceAt(col * SX + x, row * SY + y);
          if (i !== undefined) masks.set(i, ((masks.get(i) ?? 0) | (1 << (y * SX + x))) >>> 0);
        }
      }
      const count = (m: number): number => m.toString(2).split("1").length - 1;
      // The one with more of the cell goes in front. Three slices in one cell: the least is left out.
      const top = [...masks].sort((a, b) => count(b[1]) - count(a[1]) || a[0] - b[0]).slice(0, 2);
      for (const [i, mask] of top.reverse()) g.put(ringLeft + col, ringTop + row, cut(shade[i], slices[i].color, mask));
      if (top.length) cellsOfSlice[top[top.length - 1][0]].push([col, row]);
    }
  }
  const inside = Math.floor(wide * LOOK.donut.hole) - 2;
  const centre = (row: number, text: string, color: string): void => {
    const fit = clip(text, inside);
    g.write(ringLeft + Math.round((wide - cellsOf(fit)) / 2), ringTop + row, fit, color, inside);
  };
  centre(size / 2 - (spec.center ? 1 : 0), amount(total, spec.unit), LOOK.ink);
  if (spec.center) centre(size / 2, spec.center, LOOK.ink3);

  // The key: shade and colour, the name, its amount and its share.
  const left = beside ? wide + 3 : 0;
  const top = beside ? Math.floor((g.rows - keyRows) / 2) : size + 1;
  const amounts = slices.map((s) => amount(s.value, spec.unit));
  const valueW = Math.max(...amounts.map(cellsOf));
  const shareW = Math.max(...parts.map((p) => cellsOf(share(p))));
  const nameW = Math.min(LOOK.labelMax, Math.max(...slices.map((s) => cellsOf(s.label))), g.cols - left - 3 - 2 - valueW - 2 - shareW);
  slices.forEach((s, i) => {
    const row = top + i * pitch;
    // A square of air above and below, so the swatches of two rows never run together.
    for (let c = 0; c < 2; c++) g.put(left + c, row, cut(shade[i], s.color, squares(0, SX, 1, SY - 1)));
    g.write(left + 3, row, s.label, LOOK.ink2, nameW);
    g.right(left + 3 + nameW + 2 + valueW, row, amounts[i], LOOK.ink, valueW);
    g.right(left + 3 + nameW + 2 + valueW + 2 + shareW, row, share(parts[i]), LOOK.ink3, shareW);
    g.marks.push(sentence(s.label, `${amounts[i]}, ${parts[i]}`, s.of || undefined));
    // Runs of ring cells, row by row, then the key's row.
    for (let k = 0; k < cellsOfSlice[i].length; ) {
      const [col, r] = cellsOfSlice[i][k];
      let w = 1;
      while (cellsOfSlice[i][k + w]?.[1] === r && cellsOfSlice[i][k + w][0] === col + w) w++;
      g.hit(ringLeft + col, ringTop + r, w, 1, i);
      k += w;
    }
    g.hit(left, row, 3 + nameW + 2 + valueW + 2 + shareW, 1, i);
  });
  return g.done();
}

// ---- heatmaps ----

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Heat runs in four steps, each up to a round amount. */
const heatStep = (max: number, unit: Unit): number => stepFor(max, unit, LOOK.shades.length, HEAT_STEPS);
/** The step a value falls in: 0 for nothing, then 1 to 4. */
const heatOf = (v: number, step: number): number => (v <= 0 ? 0 : Math.min(LOOK.shades.length, Math.max(1, Math.ceil(v / step - 1e-9))));

/** A heat cell w by h grid cells, with a gap of one square on its right and below. */
function heatCell(g: Grid, col: number, row: number, w: number, h: number, level: number, color: string): void {
  if (level === 0) {
    // One square in the middle.
    const [x, y] = [col * SX + (w * SX) / 2 - 1, row * SY + (h * SY) / 2 - 1];
    g.fill(x, x + 1, y, y + 1, LOOK.solid, LOOK.none);
  } else g.fill(col * SX, (col + w) * SX - 1, row * SY, (row + h) * SY - 1, LOOK.shades[level - 1], dim(color, LOOK.heat[level - 1]));
}

/** What each shade stands for, on one row: "up to ░ 30m ▒ 1h ▓ 1h 30m █ 2h". In a narrow chart, only the last step's amount. */
function heatKey(g: Grid, left: number, row: number, step: number, unit: Unit, color: string): void {
  const texts = LOOK.shades.map((_, i) => tickText(step * (i + 1), unit));
  const wide = left + 6 + texts.reduce((n, t) => n + 3 + cellsOf(t) + 2, 0) - 2 <= g.cols;
  let at = left + g.write(left, row, wide ? "Up to" : "0", LOOK.ink3) + 1;
  LOOK.shades.forEach((ch, i) => {
    for (let c = 0; c < 2; c++) g.put(at + c, row, { ch, color: dim(color, LOOK.heat[i]) });
    at += 2;
    if (wide || i === LOOK.shades.length - 1) at += 1 + g.write(at + 1, row, texts[i], LOOK.ink3) + 2;
  });
}

/** Whole days since 1970 for a local date, whatever the time zone. */
const dayNumber = (date: string): number => Math.round(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000);

/** A column a week, a row a weekday, Monday on top. When the weeks do not fit side by side they go on in a second band below, and so on. */
export function calendarHeatmap(spec: CalendarSpec): Chart {
  const cols = wideEnough(spec.cols);
  const values = spec.days.map((d) => clean(d.value));
  const max = Math.max(0, ...values);
  if (max === 0) return nothing(cols);
  const color = spec.color ?? LOOK.accent;
  const step = heatStep(max, spec.unit);
  const left = 4;
  // 1 January 1970 was a Thursday.
  const weekdayOf = (n: number): number => (n + 3) % 7;
  const nums = spec.days.map((d) => dayNumber(d.date));
  const first = Math.min(...nums);
  const start = first - weekdayOf(first);
  const last = Math.max(...nums);
  const weeks = Math.floor((last - start) / 7) + 1;
  // A few weeks are drawn at twice the size.
  const big = weeks <= 10 && left + weeks * 4 <= cols ? 2 : 1;
  // Bands of even length, a year at most.
  const bands = Math.ceil(weeks / Math.min(53, Math.floor((cols - left) / (2 * big))));
  const perBand = Math.ceil(weeks / bands);
  const tall = 1 + 7 * big + 1;
  const g = new Grid(cols, bands * tall + 1);
  // Days in more than one year: each band's first month says its year, and January is named by it, as on the trend's axis.
  const years = new Date(first * 86_400_000).getUTCFullYear() !== new Date(last * 86_400_000).getUTCFullYear();
  for (let b = 0; b < bands; b++) {
    for (let d = 0; d < 7; d += big === 2 ? 1 : 2) g.write(0, b * tall + 1 + d * big, WEEKDAYS[d], LOOK.ink3);
    // A month is named over the week its first day falls in, and the first week shown says its own, unless the next name would run into it.
    const names: { at: number; month: number; year: number }[] = [];
    for (let w = 0; w < perBand && b * perBand + w < weeks; w++) {
      const monday = start + (b * perBand + w) * 7;
      const end = Math.min(last, monday + 6);
      const date = new Date(end * 86_400_000);
      const at = left + w * 2 * big;
      if (w > 0 && date.getUTCDate() > end - monday + 1) continue;
      if (names.length && names[names.length - 1].at + 4 > at) names.pop();
      names.push({ at, month: date.getUTCMonth(), year: date.getUTCFullYear() });
    }
    let end = 0;
    names.forEach((m, i) => {
      const next = names[i + 1];
      const month = MONTHS[m.month];
      // Next to January the month alone will do: the year stands beside it. Any other month close by gives way to the first one's year.
      const text = !years ? month : m.month === 0 ? String(m.year) : i === 0 && !(next?.month === 0 && next.at < m.at + 9) ? `${month} ${m.year}` : month;
      if (m.at < end || m.at + text.length > cols) return;
      g.write(m.at, b * tall, text, LOOK.ink3);
      end = m.at + text.length + 1;
    });
  }
  spec.days.forEach((d, i) => {
    const week = Math.floor((nums[i] - start) / 7);
    const col = left + (week % perBand) * 2 * big;
    const row = Math.floor(week / perBand) * tall + 1 + weekdayOf(nums[i]) * big;
    heatCell(g, col, row, 2 * big, big, heatOf(values[i], step), color);
    g.hit(col, row, 2 * big, big, i);
    g.marks.push(sentence(d.label, values[i] > 0 ? amount(values[i], spec.unit) : "nothing"));
  });
  heatKey(g, left, g.rows - 1, step, spec.unit, color);
  return g.done();
}

/** Hours of the day across, weekdays down. Index is `weekday * 24 + hour`. */
export function hourHeatmap(spec: HourSpec): Chart {
  const cols = wideEnough(spec.cols);
  const at = (d: number, h: number): number => clean(spec.values[d]?.[h]);
  const max = Math.max(0, ...WEEKDAYS.flatMap((_, d) => Array.from({ length: 24 }, (_h, h) => at(d, h))));
  if (max === 0) return nothing(cols);
  const color = spec.color ?? LOOK.accent;
  const step = heatStep(max, spec.unit);
  const left = 4;
  const w = Math.min(4, Math.floor((cols - left) / 24));
  const g = new Grid(cols, 1 + 7 + 2);
  const two = (h: number): string => String(h).padStart(2, "0");
  for (let h = 0; h < 24; h += w >= 3 ? 2 : w === 2 ? 3 : 6) g.write(left + h * w, 0, two(h), LOOK.ink3);
  WEEKDAYS.forEach((name, d) => {
    g.write(0, 1 + d, name, LOOK.ink3);
    for (let h = 0; h < 24; h++) {
      heatCell(g, left + h * w, 1 + d, w, 1, heatOf(at(d, h), step), color);
      g.hit(left + h * w, 1 + d, w, 1, d * 24 + h);
      g.marks.push(sentence(`${WEEKDAY_NAMES[d]} ${two(h)}:00 to ${two(h + 1)}:00`, at(d, h) > 0 ? amount(at(d, h), spec.unit) : "nothing"));
    }
  });
  heatKey(g, left, g.rows - 1, step, spec.unit, color);
  return g.done();
}

// ---- stat tiles ----

/** A value's parts: digits to draw large, and the words between them. */
const numerals = (value: string): string[] => (value.match(/\d+|[^\d]+/g) ?? []).map((p, i) => (i > 0 ? p.replace(/^\s+/u, "") : p));
const digitWidth = (d: string): number => LOOK.digits[d][0].length + 1;
const bigWidth = (value: string): number => numerals(value).reduce((n, p) => n + (/\d/.test(p) ? [...p].reduce((a, d) => a + digitWidth(d), 0) : cellsOf(p)), 0);

export function statTiles(spec: { cols: number; tiles: readonly Tile[] }): Chart {
  const cols = wideEnough(spec.cols);
  if (spec.tiles.length === 0) return nothing(cols);
  const need = Math.max(...spec.tiles.map((t) => (/\d/.test(t.value) ? bigWidth(t.value) : 0)), 0) + 2;
  const least = Math.min(cols, Math.max(LOOK.tile.min, Math.min(LOOK.tile.max, need)));
  const across = Math.max(1, Math.min(spec.tiles.length, Math.floor(cols / least)));
  const w = Math.min(LOOK.tile.max, Math.floor(cols / across));
  // A label, three rows of digits, a note, and a meter where any tile has one.
  const tall = 1 + 3 + 1 + (spec.tiles.some((t) => t.meter) ? 1 : 0);
  const lines = Math.ceil(spec.tiles.length / across);
  const g = new Grid(cols, lines * (tall + 1) - 1);
  spec.tiles.forEach((t, i) => {
    const col = (i % across) * w;
    const row = Math.floor(i / across) * (tall + 1);
    const room = w - 2;
    g.write(col, row, t.label, LOOK.ink3, room);
    if (/\d/.test(t.value) && bigWidth(t.value) <= room) {
      let x = col;
      for (const p of numerals(t.value)) {
        if (!/\d/.test(p)) {
          x += g.write(x, row + 3, p, LOOK.ink2, cellsOf(p));
          continue;
        }
        for (const d of p) {
          // The digits stand in the lower five of the three rows' six half rows.
          LOOK.digits[d].forEach((line, y) =>
            [...line].forEach((on, dx) => {
              if (on === "#") g.fill((x + dx) * SX, (x + dx + 1) * SX, (row + 1) * SY + (y + 1) * 4, (row + 1) * SY + (y + 2) * 4, LOOK.solid, LOOK.ink);
            }),
          );
          x += digitWidth(d);
        }
      }
    } else g.write(col, row + 3, t.value, LOOK.ink, room);
    if (t.note) g.write(col, row + 4, t.note, LOOK.ink3, room);
    if (t.meter) {
      // As thick as a bar: filled as far as the value has come, a faint track the rest of the way.
      const of = clean(t.meter.of);
      const long = Math.min(room, LOOK.tile.meter) * SX;
      const done = of > 0 ? Math.min(long, Math.max(clean(t.meter.value) > 0 ? 1 : 0, Math.round((clean(t.meter.value) / of) * long))) : 0;
      const color = t.meter.color ?? LOOK.accent;
      const [y0, y1] = [(row + 5) * SY + (SY - LOOK.bar) / 2, (row + 5) * SY + (SY + LOOK.bar) / 2];
      if (done > 0) g.fill(col * SX, col * SX + done, y0, y1, LOOK.solid, color);
      const from = done > 0 ? done + 1 : 0;
      if (long - from >= 2) g.fill(col * SX + from, col * SX + long, y0, y1, LOOK.shades[0], dim(color, LOOK.track));
    }
    g.hit(col, row, w, tall, i);
    g.marks.push(sentence(t.label, t.value, t.note));
  });
  return g.done();
}

// ---- painting ----

/** The part of a canvas the painter uses. A page's own canvas fits it; naming only this keeps the module free of the DOM's types, so Node can check it. */
export interface ChartCanvas {
  width: number;
  height: number;
  readonly style: { setProperty(name: string, value: string): void };
  getContext(kind: "2d"): ChartContext | null;
}

interface ChartContext {
  fillStyle: unknown;
  font: string;
  textBaseline: string;
  textAlign: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number; actualBoundingBoxAscent: number; actualBoundingBoxDescent: number };
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
}

/** A cell in device pixels: whole, so glyphs stay crisp and full blocks meet without a seam. */
const cellFor = (dpr: number): { w: number; h: number } => ({ w: Math.max(1, Math.round(LOOK.cell.w * dpr)), h: Math.max(1, Math.round(LOOK.cell.h * dpr)) });

/** Columns that fit in a width of CSS pixels. */
export const colsFor = (width: number, dpr: number): number => Math.max(1, Math.floor((width * dpr) / cellFor(dpr).w + 1e-6));

/** The cell under a place on the chart, in CSS pixels from its top left corner. */
export const cellAt = (x: number, y: number, dpr: number): { col: number; row: number } => ({
  col: Math.floor((x * dpr) / cellFor(dpr).w),
  row: Math.floor((y * dpr) / cellFor(dpr).h),
});

/** The bundled font's advance and the height of its capitals, in thousandths of its size. */
const FONT = { advance: 600, capital: 730 };
const PRINTABLE = /^[\x20-\x7e]$/;

/**
 * Draws a chart, sizing the canvas to it, and gives its size in CSS pixels. `selected` outlines that mark. The bundled font must have loaded
 * (`document.fonts.load`), or a fallback's glyphs are drawn.
 */
export function drawChart(canvas: ChartCanvas, chart: Chart, dpr: number, selected?: number): { width: number; height: number } {
  const { w: cw, h: ch } = cellFor(dpr);
  canvas.width = chart.cols * cw;
  canvas.height = chart.rows * ch;
  const size = { width: canvas.width / dpr, height: canvas.height / dpr };
  // Through the CSSOM, which the CSP allows: a canvas a fraction of a pixel off its own size is drawn blurred.
  canvas.style.setProperty("width", `${size.width}px`);
  canvas.style.setProperty("height", `${size.height}px`);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas is not available");
  // Sizing a canvas clears it, and it is left clear: the sheet it lies on is its ground.
  const px = (cw / FONT.advance) * 1000;
  ctx.font = `${px}px "${LOOK.family}", monospace`;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  // Capitals are centred top to bottom.
  const baseline = Math.round((ch + (px * FONT.capital) / 1000) / 2);

  const paint = (cell: ChartCell, x: number, y: number, span: number): void => {
    if (cell.under) paint(cell.under, x, y, 1);
    if (cell.ch === "" || cell.ch === " ") return;
    ctx.fillStyle = cell.color;
    const ink = inkOf(cell);
    if (ink !== undefined) {
      const mask = maskOf(cell);
      if (ink === LOOK.solid && mask === FULL) ctx.fillRect(x, y, cw, ch);
      else {
        // Square by square, on whole pixels: a fill is crisp at any density and meets its neighbour without a seam.
        const weave = LOOK.weave[ink];
        for (let r = 0; r < SY; r++) {
          const y0 = Math.round((r * ch) / SY);
          const h = Math.round(((r + 1) * ch) / SY) - y0;
          for (let c = 0; c < SX; c++) {
            if (!((mask >>> (r * SX + c)) & 1) || weave[r % 2][c % 2] !== "#") continue;
            const x0 = Math.round((c * cw) / SX);
            ctx.fillRect(x + x0, y + y0, Math.round(((c + 1) * cw) / SX) - x0, h);
          }
        }
      }
    } else if (PRINTABLE.test(cell.ch)) ctx.fillText(cell.ch, x, y + baseline);
    else {
      // A letter from any font: squeezed into its cells when wider, and shrunk when taller than a row.
      const room = span * cw;
      const m = ctx.measureText(cell.ch);
      const tall = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
      const k = Math.min(1, ch / Math.max(1, tall));
      const sx = Math.min(k, room / Math.max(1, m.width));
      const fits = m.actualBoundingBoxAscent * k <= baseline && baseline + m.actualBoundingBoxDescent * k <= ch;
      ctx.save();
      ctx.translate(x + (span > 1 && !WHOLE.test(cell.ch) ? (room - m.width * sx) / 2 : 0), y + (fits ? baseline : (ch - tall * k) / 2 + m.actualBoundingBoxAscent * k));
      ctx.scale(sx, k);
      ctx.fillText(cell.ch, 0, 0);
      ctx.restore();
    }
  };
  chart.cells.forEach((line, row) =>
    line.forEach((cell, col) => {
      let span = 1;
      if (cell.wide) while (line[col + span]?.ch === "") span++;
      paint(cell, col * cw, row * ch, span);
    }),
  );
  if (selected !== undefined) {
    // An outline around the mark's cells, where the next cell is not its own.
    const own = new Set<number>();
    for (const h of chart.hits) if (h.index === selected) for (let r = h.row; r < h.row + h.h; r++) for (let c = h.col; c < h.col + h.w; c++) own.add(r * chart.cols + c);
    const has = (c: number, r: number): boolean => c >= 0 && c < chart.cols && own.has(r * chart.cols + c);
    const line = Math.max(1, Math.round(dpr));
    ctx.fillStyle = LOOK.pick;
    for (const at of own) {
      const c = at % chart.cols;
      const r = Math.floor(at / chart.cols);
      const [x, y] = [c * cw, r * ch];
      if (!has(c, r - 1)) ctx.fillRect(x, y, cw, line);
      if (!has(c, r + 1)) ctx.fillRect(x, y + ch - line, cw, line);
      if (!has(c - 1, r)) ctx.fillRect(x, y, line, ch);
      if (!has(c + 1, r)) ctx.fillRect(x + cw - line, y, line, ch);
    }
  }
  return size;
}
