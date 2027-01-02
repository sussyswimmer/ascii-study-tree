// Writes pkg/scene/vectors/charts.json and charts-1.json to charts-5.json: whole charts laid out from a spread of numbers, names and widths, a hash of many
// more, and the words, colours and points they are made with.
// Run in blood/: node tools/vectors/charts.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { amount, barChart, calendarHeatmap, cellAt, cellsOf, clip, colsFor, dim, donutChart, drawChart, histogram, hourHeatmap, isolate, lineChart, shadeFor, stackedBarChart, statTiles, timeAxis, trailingMean } from "../../../src/render/charts.ts";
import { PIGMENTS } from "../../../src/theme.ts";
import { uiColor } from "../../../src/ui/shell-rules.ts";
import type { Chart, ChartCell } from "../../../src/render/charts.ts";

const RED = "#ff6a55";
const LIME = "#d7ff76";
const BLUE = "#6895ff";
const HUES = [RED, BLUE, "#5cffc9", "#ffac35", "#ff88f2", "#53d9ff", LIME, "#ff639d", "#aabbcc", "#ccbbaa"];
const LATIN = ["Economics", "Physics", "SAT", "World history and politics of the last century", "Art", "Music", "Latin", "Biology", "Chemistry", "Drama"];
const WIDE = ["中文 B", "Tiếng Việt", "اللغة العربية", "हिन्दी साहित्य", "日本語の授業と文学の長い名前です", "עברית", "한국어", "Ế\u0302", "🌿 plants", "ภาษาไทย"];

const iso = (n: number): string => new Date(n * 86_400_000).toISOString().slice(0, 10);
const FIRST = Date.UTC(2026, 0, 1) / 86_400_000;
const span = (from: number, days: number): { from: string; to: string } => ({ from: iso(from), to: iso(from + days - 1) });
const dayAxis = (n: number): ReturnType<typeof timeAxis> => timeAxis(Array.from({ length: n }, (_, i) => span(FIRST - 12 + i, 1)), "day");
const weekAxis = (n: number): ReturnType<typeof timeAxis> => timeAxis(Array.from({ length: n }, (_, i) => span(FIRST - 3 + i * 7, 7)), "week");

/** Every kind of chart over the same numbers, in the order the tests build them too. */
function all(cols: number, values: readonly number[], names: readonly string[]): Chart[] {
  const label = (i: number): string => names[i % names.length];
  const points = values.map((_, i) => ({ label: `${label(i)} ${i}` }));
  const days = values.map((value, i) => ({ date: iso(FIRST + i), label: iso(FIRST + i), value }));
  const bars = values.map((value, i) => ({ label: label(i), value, color: HUES[i % HUES.length] }));
  const series = [0, 1, 2].map((k) => ({ name: label(k), color: HUES[k], values: values.map((v, i) => (i % 5 === k ? 0 : v / (k + 1))) }));
  const goal = { name: "goal", values: values.map((_, i) => (i % 7 > 4 ? 60 : 120)) };
  return [
    barChart({ cols, unit: "minutes", bars }),
    barChart({ cols, unit: "count", bars, direction: "columns" }),
    stackedBarChart({ cols, unit: "minutes", points, series }),
    stackedBarChart({ cols, unit: "minutes", points, series, direction: "columns" }),
    lineChart({ cols, unit: "minutes", points, series: [{ ...series[0], as: "columns" }, series[1], { ...series[2], values: series[2].values.map((v, i) => (i % 4 ? v : null)) }], goal }),
    donutChart({ cols, unit: "minutes", slices: bars, center: "in all" }),
    calendarHeatmap({ cols, unit: "minutes", days }),
    hourHeatmap({ cols, unit: "minutes", values: Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_h, h) => values[(d * 24 + h) % Math.max(1, values.length)] ?? 0)) }),
    histogram({ cols, unit: "count", bins: bars, noun: ["run", "runs"] }),
    statTiles({ cols, tiles: values.slice(0, 9).map((v, i) => ({ label: label(i), value: i % 3 === 2 ? label(i) : amount(v, "minutes"), note: label(i + 1) })) }),
    lineChart({ cols, unit: "minutes", points: points.map((p, i) => ({ ...p, ...dayAxis(values.length)[i] })), series: [{ ...series[0], as: "columns", lit: values.map((v, i) => v >= goal.values[i]), litName: "goal met" }, series[1]], goal }),
    lineChart({ cols, unit: "minutes", points: points.map((p, i) => ({ ...p, ...weekAxis(values.length)[i] })), series: [{ ...series[0], as: "ground" }, series[1]], goal }),
    lineChart({ cols, fit: 6 + (cols % 12), unit: "minutes", points: points.map((p, i) => ({ ...p, ...weekAxis(values.length)[i] })), series: [{ ...series[0], as: "ground" }, series[1]], goal }),
    histogram({ cols, fit: 6 + (cols % 12), unit: "count", bins: bars, noun: ["run", "runs"] }),
    barChart({ cols, unit: "count", direction: "columns", bars: bars.map((b, i) => ({ ...b, ...weekAxis(values.length)[i] })) }),
    stackedBarChart({ cols, unit: "minutes", direction: "columns", series, points: points.map((p, i) => ({ ...p, group: String(Math.floor(i / 3)), tick: String(Math.floor(i / 3) + 1), major: i % 6 === 0 ? label(i) : undefined })) }),
    barChart({ cols, unit: "count", bars: bars.map((b, i) => ({ ...b, of: Math.max(0, Math.round(Number.isFinite(b.value) ? b.value : 0)) + (i % 3) })) }),
    histogram({ cols, unit: "count", bins: bars.map(({ color: _c, ...b }) => b), color: RED, from: 2 }),
    statTiles({ cols, tiles: values.slice(0, 4).map((v, i) => ({ label: label(i), value: amount(v, "minutes"), note: label(i + 1), meter: i % 2 ? undefined : { value: v, of: 120 } })) }),
  ];
}

/** A cell as one word: each of its layers, front first, by its letter, colour, whether it is wide, and its squares (0 when it is whole). */
const word = (c: ChartCell): string => `${c.ch}|${c.color}|${c.wide ? 1 : 0}|${c.mask ?? 0};${c.under ? word(c.under) : ""}`;

const utf8 = new TextEncoder();
function hashOf(c: Chart): number {
  let h = 0x811c9dc5;
  const mix = (text: string): void => {
    for (const byte of utf8.encode(text)) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  };
  mix(`${c.cols} ${c.rows}\n`);
  for (const row of c.cells) for (const cell of row) mix(`${word(cell)}\n`);
  for (const q of c.hits) mix(`${q.col} ${q.row} ${q.w} ${q.h} ${q.index}\n`);
  for (const m of c.marks) mix(`${m}\n`);
  return h;
}

/** A whole chart: its cells as runs of [word, how many], row after row. */
function whole(c: Chart): { cols: number; rows: number; words: string[]; runs: number[]; hits: number[]; marks: string[] } {
  const words: string[] = [];
  const place = new Map<string, number>();
  const runs: number[] = [];
  for (const cell of c.cells.flat()) {
    const w = word(cell);
    if (!place.has(w)) {
      place.set(w, words.length);
      words.push(w);
    }
    const at = place.get(w)!;
    if (runs.length && runs[runs.length - 2] === at) runs[runs.length - 1]++;
    else runs.push(at, 1);
  }
  return { cols: c.cols, rows: c.rows, words, runs, hits: c.hits.flatMap((q) => [q.col, q.row, q.w, q.h, q.index]), marks: c.marks };
}

const TEN = [84, 12, 0, 150, 33, 61, 7, 0.4, 240, 95];
const MANY = Array.from({ length: 400 }, (_, i) => (i * 37) % 200);
const FEW_LEFT = Array.from({ length: 53 }, (_, i) => ((i * 7919) % 97) * 1.37);
const SETS: { what: string; values: number[]; wide: boolean; widths: number[] }[] = [
  { what: "ten", values: TEN, wide: false, widths: Array.from({ length: 125 }, (_, i) => 36 + i) },
  { what: "one", values: [42], wide: false, widths: [36, 50, 71, 120, 160] },
  { what: "equal", values: [30, 30, 30, 30], wide: false, widths: [36, 50, 71, 120, 160] },
  { what: "eight alike", values: [5, 5, 5, 5, 5, 5, 5, 5], wide: false, widths: [36, 64, 99] },
  { what: "huge", values: [1e9, 1, 123456789, 5e8], wide: false, widths: [36, 43, 64, 92, 134] },
  { what: "broken", values: [Number.NaN, -5, Infinity, 12], wide: false, widths: [36, 57, 85, 141] },
  { what: "wide names", values: TEN, wide: true, widths: Array.from({ length: 18 }, (_, i) => 36 + i * 7) },
  { what: "many", values: MANY, wide: false, widths: [36, 77, 110, 160] },
  { what: "a year of weeks", values: FEW_LEFT, wide: false, widths: [36, 48, 66, 83, 104, 128, 159] },
  { what: "narrow", values: [5, 9], wide: false, widths: [0, 12, -3] },
  { what: "nothing", values: [], wide: false, widths: [60] },
  { what: "only zeros", values: [0, 0, 0], wide: false, widths: [60] },
];

/** Charts of one kind with a height, fitted to every number of rows from 4 up, as [kind, columns, rows to fit, hash]. */
function fitted(): number[][] {
  const values = [30, 150, 60, 200, 120, 10, 95, 240, 15, 60, 75, 180];
  const points = values.map((_, i) => ({ label: `Day ${i + 1}`, tick: String(i + 1) }));
  const kinds: ((cols: number, fit?: number) => Chart)[] = [
    (cols, fit) => lineChart({ cols, fit, unit: "minutes", points, series: [{ name: "focused", as: "columns", color: RED, values, lit: values.map((v) => v >= 120), litName: "goal met" }, { name: "average", color: LIME, values: values.map(() => 100) }], goal: { name: "goal", values: values.map(() => 120) } }),
    (cols, fit) => histogram({ cols, fit, unit: "count", color: RED, bins: values.slice(0, 8).map((value, i) => ({ label: `B${i}`, value })) }),
    (cols, fit) => barChart({ cols, fit, unit: "count", direction: "columns", height: 8, color: RED, bars: values.map((value, i) => ({ label: `D${i}`, value })) }),
    (cols, fit) => stackedBarChart({ cols, fit, unit: "minutes", direction: "columns", height: 10, points, series: [{ name: "Idle", color: RED, values }, { name: "Distracted", color: BLUE, values: values.map((v) => v / 2) }] }),
  ];
  return kinds.flatMap((build, k) => [36, 79, 140].flatMap((cols) => Array.from({ length: 16 }, (_, i) => [k, cols, i + 4, hashOf(build(cols, i + 4))])));
}

const said = (x: number): string => (Number.isNaN(x) ? "nan" : x === Infinity ? "inf" : String(x));
mkdirSync("pkg/scene/vectors", { recursive: true });
const write = (name: string, what: unknown): void => {
  const text = JSON.stringify(what);
  writeFileSync(`pkg/scene/vectors/${name}.json`, text);
  console.log(`${name}.json: ${Math.round(Buffer.byteLength(text) / 1000)} KB`);
};

const TEXTS = ["", "SAT", ...LATIN, ...WIDE, "Tiếng Việt".normalize("NFD"), "IB اللغة العربية", "اللغة reading", "מתמטיקה", "a\tb", "Ünïcödé ñ", "বাংলা ভাষা", "தமிழ்", "Ελληνικά", "Русский язык", "👩‍🔬 lab", "🇻🇳", "ｆｕｌｌ", "é̂́x"];
const axisOf = (points: ReturnType<typeof timeAxis>): { tick: string | null; rank: number | null; major: string | null }[] => points.map((p) => ({ tick: p.tick ?? null, rank: p.rank ?? null, major: p.major ?? null }));
const AXES: [number, number, "day" | "week"][] = [
  [Date.UTC(2026, 11, 17), 7, "day"],
  [Date.UTC(2026, 10, 24), 30, "day"],
  [Date.UTC(2026, 11, 20), 30, "day"],
  [Date.UTC(2026, 11, 20), 92, "day"],
  [Date.UTC(2024, 6, 8), 129, "week"],
  [Date.UTC(2025, 11, 29), 20, "week"],
];
const daily = Array.from({ length: 35 }, (_, i) => (i < 7 ? 60 : i < 14 ? 0 : 120 + i / 7));
write("charts", {
  latin: LATIN,
  wide: WIDE,
  texts: TEXTS.map((text) => ({ text, cells: cellsOf(text), apart: isolate(text), cut: Array.from({ length: 20 }, (_, max) => clip(text, max)) })),
  amounts: [0, 0.2, 0.5, 1, 2.25, 2.35, 7, 59.99, 60, 65, 82.4, 99.5, 99.6, 100, 600, 5999, 6000, 12345.678, 1e7, 1e9, -3, Number.NaN, Infinity].map((x) => [said(x), amount(x, "minutes"), amount(x, "count"), amount(x, "percent")]),
  dims: ["#ff8000", "rgb(255 128 0)", "teal", ...HUES, "#ABCDEF"].flatMap((c) => [0, 0.34, 0.5, 0.52, 0.68, 0.75, 0.84, 0.95, 1].map((k) => ({ c, k, out: dim(c, k) }))),
  shades: Array.from({ length: 12 }, (_, n) => [false, true].map((ring) => Array.from({ length: n + 1 }, (_x, i) => shadeFor(i, n + 1, ring)).join(""))),
  axes: AXES.map(([from, n, step]) => {
    const spans = Array.from({ length: n }, (_, i) => span(from / 86_400_000 + i * (step === "day" ? 1 : 7), step === "day" ? 1 : 7));
    return { spans: spans.map((s) => [s.from, s.to]), week: step === "week", points: axisOf(timeAxis(spans, step)) };
  }),
  means: [[14, 14], [91, 28], [7, 1], [1, 1], [10, 40]].map(([window, least]) => ({ values: daily, ends: [-1, 0, 6, 13, 20, 27, 34, 99], window, least, out: trailingMean(daily, [-1, 0, 6, 13, 20, 27, 34, 99], window, least) })),
  sizes: [1, 1.1, 1.25, 1.5, 1.75, 2, 3].flatMap((dpr) => [1, 300, 411.5, 800, 840].map((width) => ({ dpr, width, cols: colsFor(width, dpr), at: [cellAt(width, width / 3, dpr).col, cellAt(width, width / 3, dpr).row] }))),
  sets: SETS.map((s) => ({ what: s.what, values: s.values.map(said), wide: s.wide, widths: s.widths, hashes: s.widths.map((cols) => all(cols, s.values, s.wide ? WIDE : LATIN).map(hashOf)) })),
  fitted: fitted(),
});

/** The charts kept whole: which set, how wide. */
const KEPT: [string, number][][] = [
  [["ten", 36], ["ten", 77]],
  [["ten", 110], ["equal", 50]],
  [["wide names", 64], ["broken", 57]],
  [["eight alike", 64], ["huge", 64], ["narrow", 12], ["nothing", 60]],
  [["a year of weeks", 48]],
];
KEPT.forEach((sets, i) =>
  write(
    `charts-${i + 1}`,
    sets.map(([what, cols]) => {
      const s = SETS.find((x) => x.what === what)!;
      return { what, asked: cols, charts: all(cols, s.values, s.wide ? WIDE : LATIN).map(whole) };
    }),
  ),
);

/** A chart painted on a canvas that keeps its pixels and leaves letters out: the picture's size, its hash, and where letters stand. */
function painted(chart: Chart, dpr: number, picked?: number): { dpr: number; w: number; h: number; hash: number; letters: number } {
  let pixels = new Uint32Array(0);
  let letters = 0;
  const canvas = { width: 0, height: 0, style: { setProperty: () => undefined } };
  const context = {
    fillStyle: "",
    font: "",
    textBaseline: "",
    textAlign: "",
    fillRect(x: number, y: number, w: number, h: number) {
      if (pixels.length === 0) pixels = new Uint32Array(canvas.width * canvas.height);
      const c = this.fillStyle;
      const [r, g, b] = c.startsWith("#") ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : (c.match(/\d+/g) ?? []).map(Number);
      const ink = (r | (g << 8) | (b << 16) | (255 << 24)) >>> 0;
      for (let row = y; row < y + h; row++) pixels.fill(ink, row * canvas.width + x, row * canvas.width + x + w);
    },
    fillText: () => void letters++,
    measureText: () => ({ width: 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    save: () => undefined,
    restore: () => undefined,
    translate: () => undefined,
    scale: () => undefined,
  };
  drawChart(Object.assign(canvas, { getContext: () => context }) as unknown as Parameters<typeof drawChart>[0], chart, dpr, picked);
  let h = 0x811c9dc5;
  for (const p of pixels) h = Math.imul(h ^ p, 0x01000193) >>> 0;
  return { dpr, w: canvas.width, h: canvas.height, hash: h, letters };
}

/** How a letter stands in its cell at a density: its size and its baseline. */
function letterAt(dpr: number): { dpr: number; px: number; baseline: number } {
  const at = { dpr, px: 0, baseline: 0 };
  const context = { font: "", fillRect: () => undefined, fillText: (_t: string, _x: number, y: number) => void (at.baseline = y), measureText: () => ({ width: 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }), save: () => undefined, restore: () => undefined, translate: () => undefined, scale: () => undefined };
  const canvas = { width: 0, height: 0, style: { setProperty: () => undefined }, getContext: () => context };
  drawChart(canvas as unknown as Parameters<typeof drawChart>[0], { cols: 1, rows: 1, cells: [[{ ch: "A", color: "#ffffff" }]], hits: [], marks: [] }, dpr);
  at.px = parseFloat(context.font);
  return at;
}

const FEW = [84, 12, 0, 150, 33];
write("charts-paint", {
  values: FEW,
  letters: [1, 1.1, 1.25, 1.5, 1.75, 2, 3].map(letterAt),
  kinds: all(60, FEW, WIDE).map((chart) => [1, 1.25, 1.5, 2, 3].map((dpr) => painted(chart, dpr, dpr === 1.25 ? undefined : 0))),
  tokens: ["--ground", "--ink", "--ink-2", "--ink-3"].map((name) => new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(readFileSync(new URL("../../../src/tokens.css", import.meta.url), "utf8"))?.[1]),
  pigments: PIGMENTS.map(uiColor),
  odd: ["#ffffff", "#ffe98a", "#000000", "#00007f", "#0e0d0b", "#2b0057"].map(uiColor),
});
