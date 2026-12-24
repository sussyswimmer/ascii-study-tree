// check:charts: the Stats screen's charts (spec 2.10, src/render/charts.ts). Laying a chart out is pure, so it runs in Node with no browser.
// No chart is wider than it was given, every row has the same cells, only names use glyphs the bundled font lacks, marks land where their numbers say,
// neighbours differ by shade alone, the readout and the pointer agree with the drawing, and the painter stays on whole pixels.
// It also holds the garden's glyph ramp (src/render/ramp.ts) to Chromium's glyphs in every engine, from measurements recorded in Chromium and WebKit.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  amount,
  barChart,
  type CalendarSpec,
  calendarHeatmap,
  cellAt,
  cellsOf,
  type Chart,
  type ChartCanvas,
  type ChartCell,
  clip,
  colsFor,
  dim,
  donutChart,
  drawChart,
  histogram,
  hitAt,
  hourHeatmap,
  isolate,
  lineChart,
  LOOK,
  maskOf,
  shadeFor,
  stackedBarChart,
  statTiles,
  timeAxis,
  trailingMean,
} from "../src/render/charts.ts";
import { GLYPHS, HOUSE, LEVELS, pickRamp } from "../src/render/ramp.ts";
import { PIGMENTS } from "../src/theme.ts";
import { uiColor } from "../src/ui/shell-rules.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const SX = 4;
const SY = 8;
const RED = "#ff6a55";
const BLUE = "#6895ff";
const LIME = "#d7ff76";
const HUES = [RED, BLUE, "#5cffc9", "#ffac35", "#ff88f2", "#53d9ff", LIME, "#ff639d", "#aabbcc", "#ccbbaa"];

/** The characters the bundled font has, read from its cmap (format 4, the only one it needs for these). */
const inFont = ((): ((code: number) => boolean) => {
  const b = readFileSync(new URL("../assets/fonts/JetBrainsMono-Regular.ttf", import.meta.url));
  let cmap = 0;
  for (let i = 0; i < b.readUInt16BE(4); i++) if (b.toString("latin1", 12 + i * 16, 16 + i * 16) === "cmap") cmap = b.readUInt32BE(12 + i * 16 + 8);
  let at = 0;
  for (let i = 0; i < b.readUInt16BE(cmap + 2); i++) {
    const sub = cmap + b.readUInt32BE(cmap + 4 + i * 8 + 4);
    if (b.readUInt16BE(sub) === 4) at = sub;
  }
  assert.ok(cmap && at, "the font's character map is found");
  const n = b.readUInt16BE(at + 6) / 2;
  const seg = (table: number, i: number): number => b.readUInt16BE(at + 14 + table * n * 2 + (table > 0 ? 2 : 0) + i * 2);
  return (code) => {
    for (let i = 0; i < n; i++) {
      if (code > seg(0, i)) continue;
      const start = seg(1, i);
      if (code < start) return false;
      const range = seg(3, i);
      const glyph = range === 0 ? code : b.readUInt16BE(at + 16 + 3 * n * 2 + i * 2 + range + (code - start) * 2);
      return ((glyph + (range === 0 || glyph !== 0 ? seg(2, i) : 0)) & 0xffff) !== 0;
    }
    return false;
  };
})();
assert.ok(inFont(0x41) && inFont(0x2588) && !inFont(0x2801) && !inFont(0x4e2d), "the character map reads right");

const layers = (cell: ChartCell): ChartCell[] => [cell, ...(cell.under ? layers(cell.under) : [])];
/** Whether a square of the whole chart shows a colour (dimmed colours count as themselves). */
const shows = (c: Chart, x: number, y: number, color: string): boolean => {
  const cell = c.cells[Math.floor(y / SY)]?.[Math.floor(x / SX)];
  return cell !== undefined && layers(cell).some((l) => l.color === color && ((maskOf(l) >>> ((y % SY) * SX + (x % SX))) & 1) === 1);
};
/** Squares of a colour in a rectangle of squares. */
function area(c: Chart, color: string, x0 = 0, x1 = c.cols * SX, y0 = 0, y1 = c.rows * SY): number {
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (shows(c, x, y, color)) n++;
  return n;
}
/** A row as text, one character a cell. */
const line = (c: Chart, row: number): string => c.cells[row].map((l) => l.ch || " ").join("");
const text = (c: Chart): string => c.cells.map((_, r) => line(c, r)).join("\n");

/** Rules every chart keeps, whatever it shows. */
function sound(c: Chart, cols: number, what: string, latin: boolean): void {
  assert.equal(c.cols, Math.max(36, cols), `${what}: as wide as asked`);
  assert.equal(c.cells.length, c.rows, `${what}: as many rows as it says`);
  for (const [r, row] of c.cells.entries()) {
    assert.equal(row.length, c.cols, `${what}: row ${r} has every cell`);
    row.forEach((cell, i) => {
      if (cell.ch === "") {
        let from = i;
        while (from > 0 && row[from].ch === "") from--;
        assert.ok(row[from].wide, `${what}: an empty cell belongs to a wide glyph (${r}, ${i})`);
      }
      if (cell.wide) assert.equal(row[i + 1]?.ch, "", `${what}: a wide glyph has the next cell`);
      for (const l of layers(cell)) {
        assert.ok(l.color !== "", `${what}: every cell has a colour`);
        if (l.mask !== undefined) assert.ok(maskOf(l) === l.mask && l.mask > 0 && l.mask < 0xffffffff, `${what}: only fills are cut, and never to nothing`);
        if (latin && l.ch !== "") assert.ok([...l.ch].length === 1 && inFont(l.ch.codePointAt(0) ?? 0), `${what}: "${l.ch}" is one glyph of the font`);
        if (latin) assert.ok(!l.wide, `${what}: only names in wide scripts take two cells`);
      }
    });
  }
  const seen = new Set<number>();
  for (const h of c.hits) {
    assert.ok(h.w > 0 && h.h > 0 && h.col >= 0 && h.row >= 0 && h.col + h.w <= c.cols && h.row + h.h <= c.rows, `${what}: hits stay on the grid`);
    assert.ok(Number.isInteger(h.index) && h.index >= 0 && h.index < c.marks.length, `${what}: a hit picks a mark`);
    seen.add(h.index);
  }
  assert.equal(seen.size, c.marks.length, `${what}: every mark can be picked`);
  for (const m of c.marks) assert.ok(/^.+: .+\.$/s.test(m) && !/NaN|Infinity|undefined|null|\u2014/.test(m), `${what}: a mark is a sentence ("${m}")`);
  assert.ok(!/NaN|Infinity|undefined|null/.test(text(c)), `${what}: no broken number is drawn`);
}

const iso = (n: number): string => new Date(n * 86_400_000).toISOString().slice(0, 10);
const FIRST = Date.UTC(2026, 0, 1) / 86_400_000;
const LATIN = ["Economics", "Physics", "SAT", "World history and politics of the last century", "Art", "Music", "Latin", "Biology", "Chemistry", "Drama"];
const WIDE = ["中文 B", "Tiếng Việt", "اللغة العربية", "हिन्दी साहित्य", "日本語の授業と文学の長い名前です", "עברית", "한국어", "Ế\u0302", "🌿 plants", "ภาษาไทย"];

/** Every kind of chart over the same numbers. */
const span = (from: number, days: number): { from: string; to: string } => ({ from: iso(from), to: iso(from + days - 1) });
/** n days from 20 December 2025, so they cross a month and a year. */
const dayAxis = (n: number): ReturnType<typeof timeAxis> => timeAxis(Array.from({ length: n }, (_, i) => span(FIRST - 12 + i, 1)), "day");
/** n weeks from Monday 29 December 2025. */
const weekAxis = (n: number): ReturnType<typeof timeAxis> => timeAxis(Array.from({ length: n }, (_, i) => span(FIRST - 3 + i * 7, 7)), "week");

function all(cols: number, values: readonly number[], names: readonly string[]): [string, Chart][] {
  const label = (i: number): string => names[i % names.length];
  const points = values.map((_, i) => ({ label: `${label(i)} ${i}` }));
  const days = values.map((value, i) => ({ date: iso(FIRST + i), label: iso(FIRST + i), value }));
  const bars = values.map((value, i) => ({ label: label(i), value, color: HUES[i % HUES.length] }));
  const series = [0, 1, 2].map((k) => ({ name: label(k), color: HUES[k], values: values.map((v, i) => (i % 5 === k ? 0 : v / (k + 1))) }));
  const goal = { name: "goal", values: values.map((_, i) => (i % 7 > 4 ? 60 : 120)) };
  return [
    ["bars", barChart({ cols, unit: "minutes", bars })],
    ["columns", barChart({ cols, unit: "count", bars, direction: "columns" })],
    ["stacked rows", stackedBarChart({ cols, unit: "minutes", points, series })],
    ["stacked columns", stackedBarChart({ cols, unit: "minutes", points, series, direction: "columns" })],
    ["lines", lineChart({ cols, unit: "minutes", points, series: [{ ...series[0], as: "columns" }, series[1], { ...series[2], values: series[2].values.map((v, i) => (i % 4 ? v : null)) }], goal })],
    ["donut", donutChart({ cols, unit: "minutes", slices: bars, center: "in all" })],
    ["calendar", calendarHeatmap({ cols, unit: "minutes", days })],
    ["hours", hourHeatmap({ cols, unit: "minutes", values: Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_h, h) => values[(d * 24 + h) % Math.max(1, values.length)] ?? 0)) })],
    ["histogram", histogram({ cols, unit: "count", bins: bars, noun: ["run", "runs"] })],
    ["tiles", statTiles({ cols, tiles: values.slice(0, 9).map((v, i) => ({ label: label(i), value: i % 3 === 2 ? label(i) : amount(v, "minutes"), note: label(i + 1) })) })],
    // The same forms as the Stats panel asks for them: along time, grouped by day, out of a whole, with a threshold, with meters.
    ["days", lineChart({ cols, unit: "minutes", points: points.map((p, i) => ({ ...p, ...dayAxis(values.length)[i] })), series: [{ ...series[0], as: "columns", lit: values.map((v, i) => v >= goal.values[i]), litName: "goal met" }, series[1]], goal })],
    ["weeks", lineChart({ cols, unit: "minutes", points: points.map((p, i) => ({ ...p, ...weekAxis(values.length)[i] })), series: [{ ...series[0], as: "ground" }, series[1]], goal })],
    ["weeks, fitted", lineChart({ cols, fit: 6 + (cols % 12), unit: "minutes", points: points.map((p, i) => ({ ...p, ...weekAxis(values.length)[i] })), series: [{ ...series[0], as: "ground" }, series[1]], goal })],
    ["histogram, fitted", histogram({ cols, fit: 6 + (cols % 12), unit: "count", bins: bars, noun: ["run", "runs"] })],
    ["columns along time", barChart({ cols, unit: "count", direction: "columns", bars: bars.map((b, i) => ({ ...b, ...weekAxis(values.length)[i] })) })],
    ["grouped columns", stackedBarChart({ cols, unit: "minutes", direction: "columns", series, points: points.map((p, i) => ({ ...p, group: String(Math.floor(i / 3)), tick: String(Math.floor(i / 3) + 1), major: i % 6 === 0 ? label(i) : undefined })) })],
    ["bars out of", barChart({ cols, unit: "count", bars: bars.map((b, i) => ({ ...b, of: Math.max(0, Math.round(Number.isFinite(b.value) ? b.value : 0)) + (i % 3) })) })],
    ["histogram from", histogram({ cols, unit: "count", bins: bars.map(({ color: _c, ...b }) => b), color: RED, from: 2 })],
    ["tiles with meters", statTiles({ cols, tiles: values.slice(0, 4).map((v, i) => ({ label: label(i), value: amount(v, "minutes"), note: label(i + 1), meter: i % 2 ? undefined : { value: v, of: 120 } })) })],
  ];
}

// 1. Shape: every chart at every width, over ordinary and awkward numbers and names, twice.
{
  const sets: [string, readonly number[], readonly string[]][] = [
    ["ten", [84, 12, 0, 150, 33, 61, 7, 0.4, 240, 95], LATIN],
    ["one", [42], LATIN],
    ["equal", [30, 30, 30, 30], LATIN],
    ["huge", [1e9, 1, 123456789, 5e8], LATIN],
    ["broken", [Number.NaN, -5, Infinity, 12], LATIN],
    ["wide names", [84, 12, 0, 150, 33, 61, 7, 0.4, 240, 95], WIDE],
  ];
  let n = 0;
  for (const [what, values, names] of sets) {
    for (let cols = 36; cols <= 160; cols += what === "ten" ? 1 : 7) {
      const again = all(cols, values, names);
      all(cols, values, names).forEach(([kind, chart], i) => {
        sound(chart, cols, `${kind}, ${what}, ${cols} columns`, names === LATIN);
        assert.deepEqual(chart, again[i][1], `${kind}: the same numbers draw the same chart`);
        n++;
      });
    }
  }
  const many = Array.from({ length: 400 }, (_, i) => (i * 37) % 200);
  for (const cols of [36, 77, 110, 160]) for (const [kind, chart] of all(cols, many, LATIN)) sound(chart, cols, `${kind}, many, ${cols} columns`, true);
  for (const cols of [0, 12, Number.NaN]) for (const [kind, chart] of all(cols, [5, 9], LATIN)) sound(chart, 36, `${kind}, too narrow`, true);
  ok(`shape: ${n} charts from 36 to 160 columns keep to their width, row for row, the same twice over`);
}

// 2. Nothing to show: one line in words, no axes, nothing to pick.
{
  for (const values of [[], [0], [0, 0, 0], [Number.NaN, -1]]) {
    for (const [kind, chart] of all(60, values, LATIN)) {
      // Tiles say their words whatever the number, and a row that is out of something keeps its track ("0 of 3").
      if ((kind === "tiles" || kind === "tiles with meters") && values.length) continue;
      if (kind === "bars out of" && values.length > 1) continue;
      assert.equal(chart.rows, 1, `${kind}: one line`);
      assert.equal(line(chart, 0).trim(), LOOK.empty);
      assert.equal(chart.hits.length + chart.marks.length, 0);
    }
  }
  ok("empty: no numbers, or only zeros, is one line that says so");
}

// 3. Bars: as long as their numbers, to a quarter of a cell, from one line, half a row thick; the value follows the bar.
{
  const thick = LOOK.bar;
  assert.ok(thick > 0 && thick < SY && (SY - thick) % 2 === 0, "a bar is thinner than its row and level with its middle");
  for (const cols of [36, 61, 110, 160]) {
    const values = [240, 120, 60, 30, 1, 0];
    const c = barChart({ cols, unit: "minutes", bars: values.map((value, i) => ({ label: LATIN[i % 3], value, color: HUES[i] })) });
    const long = area(c, HUES[0]) / thick;
    values.forEach((v, i) => {
      const got = area(c, HUES[i]) / thick;
      assert.ok(v === 0 ? got === 0 : Math.abs(got - Math.max(1, (long * v) / 240)) <= 0.5 + 1e-9, `a bar of ${v} is ${got} squares of ${long}`);
      assert.ok(line(c, i * 2).trimEnd().endsWith(v === 0 ? "0" : amount(v, "minutes")), "its value stands at its end");
      const y = i * 2 * SY + (SY - thick) / 2;
      assert.equal(area(c, HUES[i], 0, c.cols * SX, y, y + thick), area(c, HUES[i]), "all of a bar lies in the middle of its row");
      if (v) assert.ok(shows(c, (cellsOf("Economics") + 2) * SX, y, HUES[i]), "every bar starts on the same line, two cells after the longest name");
    });
  }
  // A row that is out of something: its track runs on to the whole, fainter and lighter, and it reads "4 of 5". Nothing found yet still draws the track.
  for (const cols of [36, 60, 110]) {
    const c = barChart({ cols, unit: "count", color: RED, bars: [{ label: "Common", value: 6, of: 6 }, { label: "Rare", value: 4, of: 5 }, { label: "Legendary", value: 0, of: 3 }] });
    const track = dim(RED, LOOK.track);
    const [full, part, none] = [0, 2, 4].map((r) => [area(c, RED, 0, c.cols * SX, r * SY, (r + 1) * SY) / thick, area(c, track, 0, c.cols * SX, r * SY, (r + 1) * SY)]);
    assert.ok(full[1] === 0 && part[1] > 0 && none[0] === 0 && none[1] > 0, "a track only where something is still to come");
    assert.ok(Math.abs(part[0] - (full[0] * 4) / 6) <= 0.5 && part[0] < full[0], "the part found is in proportion");
    assert.deepEqual(c.marks, ["Common: 6 of 6.", "Rare: 4 of 5.", "Legendary: 0 of 3."]);
    for (const [r, said] of [[0, "6 of 6"], [2, "4 of 5"], [4, "0 of 3"]] as const) assert.ok(line(c, r).trimEnd().endsWith(said), `row ${r} says ${said}`);
    // The track is the lightest shade, the bar full: told apart without colour.
    const cells = c.cells[2].filter((cell) => cell.color === track);
    assert.ok(cells.length > 0 && cells.every((cell) => cell.ch === LOOK.shades[0] || cell.ch === LOOK.solid), "the track is woven light");
  }
  ok("bars: lengths in proportion to a quarter of a cell, one base line, half a row thick, values at the ends; a track to what a row is out of");
}

// 4. Stacked bars: each part in proportion, the total whole, and columns the same.
{
  const parts = [[60, 30, 10], [20, 0, 80], [5, 5, 5]];
  const series = [0, 1, 2].map((k) => ({ name: LATIN[k], color: HUES[k], values: parts.map((p) => p[k]) }));
  const points = ["Mon", "Tue", "Wed"].map((label) => ({ label }));
  const rows = stackedBarChart({ cols: 100, unit: "minutes", points, series });
  const cols = stackedBarChart({ cols: 100, unit: "minutes", points, series, direction: "columns" });
  const top = 2; // the key and a blank row
  parts.forEach((p, i) => {
    // Along the bar's middle, away from the key. A part gives one square to the gap before the next.
    const along = p.map((_, k) => area(rows, HUES[k], 0, rows.cols * SX, (top + i * 2) * SY + 4, (top + i * 2) * SY + 5));
    const scale = (100 - (cellsOf("Mon") + 2) - cellsOf("1h 40m") - 1) * SX / 100;
    p.forEach((v, k) => assert.ok(v === 0 ? along[k] === 0 : along[k] <= v * scale + 1 && along[k] >= v * scale - 2, `row ${i}: ${v} is ${along[k]} of ${v * scale}`));
    const hit = cols.hits.find((h) => h.index === i);
    assert.ok(hit);
    const x = (hit.col + hit.w / 2) * SX;
    const up = p.map((_, k) => area(cols, HUES[k], x, x + 1, top * SY));
    p.forEach((v, k) => assert.ok(v === 0 ? up[k] === 0 : Math.abs(up[k] - (v * 12 * SY) / 120) <= 2, `column ${i}: ${v} is ${up[k]} squares`));
  });
  // A bar in parts is thicker than a plain one, so its shades read; still in the middle of its row.
  const thickAt = (c: Chart, color: string, x: number, row: number): number => area(c, color, x, x + 1, row * SY, (row + 1) * SY);
  assert.equal(thickAt(rows, HUES[0], (cellsOf("Mon") + 2) * SX + 1, top), LOOK.barParts, "a bar in parts is LOOK.barParts thick");
  assert.ok(LOOK.barParts > LOOK.bar && LOOK.barParts < SY && (SY - LOOK.barParts) % 2 === 0);
  const lone = stackedBarChart({ cols: 100, unit: "minutes", points, series: series.slice(0, 1) });
  assert.equal(thickAt(lone, HUES[0], (cellsOf("Mon") + 2) * SX + 1, top), LOOK.bar, "one series is a plain bar");
  assert.deepEqual(rows.marks[0], "Mon: 1h 40m. Economics 1h 00m, Physics 30m, SAT 10m.");
  for (const cols of [36, 41, 50, 77]) {
    const c = stackedBarChart({ cols, unit: "minutes", points, series: LATIN.filter((n) => n.length < 24).map((name, k) => ({ name, color: HUES[k], values: [1, 1, 1] })) });
    for (const name of LATIN.filter((n) => n.length < 24)) assert.ok(text(c).includes(` ${name}`), `the key names ${name} in full at ${cols} columns`);
  }
  ok("stacks: every part in proportion, a square's gap between two, thicker than a plain bar, zero draws nothing");
}

// 5. Columns, the goal and the line: each at its height, to a square.
{
  const values = [0, 30, 60, 90, 120, 45, 240];
  const points = values.map((_, i) => ({ label: `Day ${i + 1}`, tick: String(i + 1) }));
  for (const cols of [36, 60, 96, 110]) {
    const c = lineChart({
      cols,
      unit: "minutes",
      points,
      series: [{ name: "each day", as: "columns", color: RED, values }, { name: "average", color: LIME, values: values.map((v) => v / 2) }],
      goal: { name: "goal", values: values.map((_, i) => (i < 4 ? 120 : 60)) },
    });
    const plot = c.hits[0];
    const floor = (plot.row + plot.h) * SY;
    const per = (plot.h * SY) / 240;
    const quiet = dim(RED, LOOK.quiet);
    const wide = c.hits[c.hits.length - 1].col + c.hits[c.hits.length - 1].w - plot.col;
    values.forEach((v, i) => {
      const x = plot.col * SX + Math.floor(((i + 0.5) * wide * SX) / values.length);
      // A column is whole up to its height, but for the line in front of it and the square of air the line keeps on every side.
      const byLine = (y: number): boolean => [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => shows(c, x + dx, y + dy, LIME)));
      const column = (y: number): boolean => shows(c, x, y, quiet) || shows(c, x, y, LOOK.goal) || byLine(y);
      for (let y = 0; y < Math.round(v * per); y++) assert.ok(column(floor - 1 - y), `day ${i + 1} is ${v} minutes high at ${cols} columns`);
      assert.ok(!shows(c, x, floor - 1 - Math.round(v * per), quiet), "and no higher");
      const at = floor - 1 - Math.round((v / 2) * per);
      assert.ok([-1, 0, 1].some((d) => shows(c, x, at + d, LIME)), `the line passes day ${i + 1} at its value`);
      const goalY = floor - 1 - Math.round((i < 4 ? 120 : 60) * per);
      // A dash may skip a square, never three in a row; the line may cross in front.
      assert.ok([-2, -1, 0, 1, 2].some((d) => shows(c, x + d, goalY, LOOK.goal)) || [-1, 0, 1].some((d) => shows(c, x, goalY + d, LIME)), "the goal stands on its own height");
    });
    // Where the line crosses a column no square of the column touches it, above or below.
    for (let y = plot.row * SY; y < floor; y++) {
      for (let x = plot.col * SX; x < (plot.col + wide) * SX; x++) {
        if (shows(c, x, y, LIME)) assert.ok(!shows(c, x, y - 1, quiet) && !shows(c, x, y + 1, quiet), `the line has air above and below it at ${x}, ${y}`);
      }
    }
    // The line has no hole: every square across has it, from the first point to the last.
    for (let x = plot.col * SX + Math.ceil((wide * SX) / 14); x < plot.col * SX + Math.floor((wide * SX * 13) / 14); x++) assert.ok(area(c, LIME, x, x + 1, plot.row * SY - SY) > 0, `the line is whole at ${x}`);
    assert.ok(text(c).includes("2h 00m") || text(c).includes("4h 00m"), "what the line ends at, or the highest day, is written");
  }
  // A steep line stays joined: from one square across to the next it never jumps past a square.
  const steep = lineChart({ cols: 60, unit: "count", points, series: [{ name: "a", color: LIME, values: [0, 100, 0, 100, 10, 90, 0] }] });
  const ys = (x: number): number[] => Array.from({ length: steep.rows * SY }, (_, y) => y).filter((y) => shows(steep, x, y, LIME));
  let before: number[] = [];
  for (let x = 0; x < steep.cols * SX; x++) {
    const now = ys(x);
    if (now.length && before.length) assert.ok(Math.min(...now) <= Math.max(...before) + 1 && Math.min(...before) <= Math.max(...now) + 1, `the line is joined at ${x}`);
    before = now;
  }
  const gap = lineChart({ cols: 60, unit: "count", points: points.slice(0, 5), series: [{ name: "a", color: RED, values: [4, 4, null, 4, 4] }] });
  const mid = (gap.hits[2].col + gap.hits[2].w / 2) * SX;
  assert.equal(area(gap, RED, mid - 4, mid + 4), 0, "a line breaks where nothing is known");
  assert.equal(gap.marks[2], "Day 3: nothing yet.");
  const two = lineChart({ cols: 90, unit: "count", points, series: [0, 1].map((k) => ({ name: LATIN[k], color: HUES[k], values: values.map(() => 5 + k * 5) })) });
  const plot = two.hits[0].row * SY;
  assert.ok(area(two, BLUE, 0, two.cols * SX, plot) < area(two, RED, 0, two.cols * SX, plot) * 0.8, "a second line is dashed, so it is not told by colour alone");
  ok("height: columns, the goal's steps and the lines stand at their values, to a square; a line keeps air where it crosses a column and breaks at a missing day");
}

// 6. The axis: round steps that cover the highest value, never more than a few.
{
  const labels = (max: number, unit: "minutes" | "count" | "percent"): string[] => {
    const c = barChart({ cols: 90, unit, direction: "columns", bars: [{ label: "a", value: max }] });
    return c.cells.map((_, r) => /^ *(0|[1-9][\d hm%]*?)(?= |$)/.exec(line(c, r).slice(0, c.hits[0].col).trimEnd())?.[1] ?? "").filter((s) => s !== "").reverse();
  };
  assert.deepEqual(labels(178, "minutes"), ["0", "1h", "2h", "3h"]);
  assert.deepEqual(labels(1, "count"), ["0", "1"]);
  assert.deepEqual(labels(31, "count"), ["0", "10", "20", "30", "40"]);
  assert.deepEqual(labels(100, "percent"), ["0", "25%", "50%", "75%", "100%"]);
  assert.deepEqual(labels(8, "minutes"), ["0", "2m", "4m", "6m", "8m"]);
  assert.deepEqual(labels(3000, "minutes"), ["0", "20h", "40h", "60h"]);
  for (let max = 1; max < 1e9; max = Math.ceil(max * 1.7)) for (const unit of ["minutes", "count"] as const) assert.ok(labels(max, unit).length <= LOOK.ticks + 1, `few ticks for ${max}`);
  ok("axis: ticks at round amounts, at most four above zero");
}

// 7. The donut: round, every slice its share, in the words any table of the same numbers has.
{
  const values = [40, 25, 20, 10, 5];
  const c = donutChart({ cols: 90, unit: "minutes", slices: values.map((value, i) => ({ label: LATIN[i], value, color: HUES[i] })) });
  const size = LOOK.donut.rows * SY;
  const top = (c.rows - LOOK.donut.rows) / 2 * SY;
  const ring = values.map((_, i) => area(c, HUES[i], 0, size));
  const sum = ring.reduce((a, b) => a + b, 0);
  values.forEach((v, i) => assert.ok(Math.abs((ring[i] / sum) * 100 - v) < 1.2, `${v}% is drawn as ${((ring[i] / sum) * 100).toFixed(1)}%`));
  const whole = (Math.PI * (size / 2) ** 2) * (1 - LOOK.donut.hole ** 2);
  assert.ok(sum > whole * 0.95 && sum <= whole * 1.01, "the ring is whole but for its gaps");
  const on = (x: number, y: number): boolean => HUES.some((h) => shows(c, x, top + y, h));
  for (let deg = 0; deg < 360; deg += 1) {
    const at = (r: number): boolean => on(Math.floor(size / 2 + Math.sin((deg * Math.PI) / 180) * r), Math.floor(size / 2 - Math.cos((deg * Math.PI) / 180) * r));
    assert.ok(!at(size / 2 + 1.5) && !at((size / 2) * LOOK.donut.hole - 1.5), `nothing off the ring at ${deg} degrees`);
    if (!at(size / 2 - 2)) assert.ok([-5, -4, -3, -2, 2, 3, 4, 5].some((d) => on(Math.floor(size / 2 + Math.sin(((deg + d) * Math.PI) / 180) * (size / 2 - 2)), Math.floor(size / 2 - Math.cos(((deg + d) * Math.PI) / 180) * (size / 2 - 2)))), `the rim is there at ${deg} degrees`);
  }
  const one = donutChart({ cols: 40, unit: "count", slices: [{ label: "A", value: 3, color: RED }] });
  assert.deepEqual(one.marks, ["A: 3, 100%."]);
  // Each share is rounded on its own, so the donut, its table and the bars beside it never disagree about a subject.
  for (const v of [[1, 1, 1], [1, 2, 3, 4, 5, 6], [999, 1], [1e9, 1, 1], [0, 5, 0], [335, 335, 330], [45, 45, 10, 1]]) {
    const total = v.reduce((a, b) => a + b, 0);
    const d = donutChart({ cols: 90, unit: "count", slices: v.map((value, i) => ({ label: `S${i}`, value, color: HUES[i] })) });
    const said = d.marks.map((m) => m.replace(/^S\d+: [^,]+, (.*)\.$/, "$1"));
    assert.deepEqual(said, v.filter((x) => x > 0).map((x) => amount((x / total) * 100, "percent")), `shares of ${v.join(", ")}`);
    for (const s of said) assert.ok(text(d).includes(s.replace("under ", "<")), `${s} stands in the key`);
  }
  const many = donutChart({ cols: 90, unit: "count", slices: Array.from({ length: 11 }, (_, i) => ({ label: `S${i}`, value: 11 - i, color: HUES[i % 10] })) });
  assert.equal(LOOK.slices, 6, "five named and the rest: with a row of air between two names the key is no taller than the ring");
  assert.ok(LOOK.slices * 2 - 1 <= LOOK.donut.rows);
  assert.equal(many.marks.length, LOOK.slices);
  assert.ok(many.marks[LOOK.slices - 1].startsWith("6 others: 21, 32%. S5, S6, S7, S8, S9, S10"), `the smallest are one slice (${many.marks[LOOK.slices - 1]})`);
  // That slice stands back: its own grey, none of the named ones' colours.
  assert.ok(area(many, LOOK.rest) > 0 && !HUES.includes(LOOK.rest));
  ok("donut: round to a square, slices within about a point of their share, each share rounded as the tables round it, the smallest folded together");
}

// 8. Shade alone tells neighbours apart: in a stack and around a ring, the heavier of two that touch has at least half as much ink again.
{
  const ink = (ch: string): number => LOOK.weave[ch].join("").split("#").length - 1;
  assert.deepEqual(LOOK.shades.map(ink), [1, 2, 3, 4], "each shade is a step heavier");
  for (let n = 2; n <= 12; n++) {
    for (const ring of [false, true]) {
      for (let i = 0; i < (ring ? n : n - 1); i++) {
        const [a, b] = [ink(shadeFor(i, n, ring)), ink(shadeFor((i + 1) % n, n, ring))];
        assert.ok(Math.max(a, b) / Math.min(a, b) >= 1.5, `${i} and ${(i + 1) % n} of ${n}`);
      }
    }
  }
  ok("shade: marks that touch differ in ink by half or more, so colour is never needed");
}

// 9. Heatmaps: each cell at its hour and weekday, or its date, at the step its value falls in.
{
  const inks = LOOK.shades.map((_, i) => dim(RED, LOOK.heat[i]));
  for (const cols of [36, 56, 90, 120]) {
    const values = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
    values[0][0] = 60;
    values[2][13] = 10;
    values[6][23] = 31;
    const c = hourHeatmap({ cols, unit: "minutes", values, color: RED });
    const w = Math.min(4, Math.floor((cols - 4) / 24));
    const lit = [[0, 0, 3], [2, 13, 0], [6, 23, 2]];
    for (const [day, hour, step] of lit) {
      const x = (4 + hour * w) * SX;
      const y = (1 + day) * SY;
      assert.equal(area(c, inks[step], x, x + w * SX, y, y + SY), (w * SX - 1) * (SY - 1), `${day}, ${hour}:00 is filled at step ${step + 1}`);
      assert.equal(hitAt(c, 4 + hour * w, 1 + day), day * 24 + hour);
    }
    const plot = [0, 1, 2, 3].reduce((n, i) => n + area(c, inks[i], 0, c.cols * SX, SY, 8 * SY), 0);
    assert.equal(plot, 3 * (w * SX - 1) * (SY - 1), "and nothing else is");
    assert.equal(c.marks[2 * 24 + 13], "Wednesday 13:00 to 14:00: 10m.");
    assert.equal(c.marks[1], "Monday 01:00 to 02:00: nothing.");
  }
  const days: CalendarSpec["days"] = Array.from({ length: 365 }, (_, i) => ({ date: iso(FIRST + i), label: iso(FIRST + i), value: iso(FIRST + i) === "2026-12-22" ? 240 : iso(FIRST + i) === "2026-03-01" ? 61 : 0 }));
  for (const cols of [36, 60, 96, 110, 160]) {
    const c = calendarHeatmap({ cols, unit: "minutes", days, color: RED });
    for (const [date, weekday, step] of [["2026-12-22", 1, 3], ["2026-03-01", 6, 1]] as const) {
      const i = days.findIndex((d) => d.date === date);
      const h = c.hits.find((q) => q.index === i);
      assert.ok(h);
      // Bands are nine rows: the months, seven days and a blank.
      assert.equal((h.row - 1) % 9, weekday, `${date} is in its weekday's row`);
      assert.equal(area(c, inks[step], h.col * SX, (h.col + h.w) * SX, h.row * SY, (h.row + h.h) * SY), 49, `${date} is filled`);
    }
    assert.equal(new Set(c.hits.map((h) => `${h.row},${h.col}`)).size, 365, "no two days share a cell");
    const months = [...text(c).matchAll(/Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec/g)].map((m) => m[0]);
    assert.equal(new Set(months).size, 12, `every month is named at ${cols} columns`);
  }
  // Days in several years: every band says which year it is in, and each January is named by its year.
  for (const cols of [36, 40, 60, 77, 96, 110, 160]) {
    for (const [from, count] of [[Date.UTC(2024, 9, 14), 800], [Date.UTC(2025, 11, 1), 60], [Date.UTC(2025, 10, 24), 400], [Date.UTC(2025, 11, 31), 2]]) {
      const many = Array.from({ length: count }, (_, i) => ({ date: iso(from / 86_400_000 + i), label: iso(from / 86_400_000 + i), value: 1 }));
      const c = calendarHeatmap({ cols, unit: "minutes", days: many, color: RED });
      const bands = Math.floor(c.rows / 9);
      for (let b = 0; b < bands; b++) {
        const names = c.cells[b * 9].map((cell) => cell.ch).join("");
        const inBand = c.hits.filter((h) => Math.floor(h.row / 9) === b).map((h) => many[h.index].date.slice(0, 4));
        const years = names.match(/20\d\d/g) ?? [];
        assert.ok(years.length > 0, `${count} days from ${many[0].date} at ${cols}: band ${b} says its year ("${names.trim()}")`);
        for (const y of years) assert.ok(inBand.includes(y), `band ${b}'s ${y} is one of its years`);
        assert.ok(!names.includes("Jan"), "January goes by its year");
        assert.ok(!/[a-z]\d|\d[A-Z]|[a-z][A-Z]/.test(names), `no two names touch ("${names}")`);
      }
    }
  }
  const leap = calendarHeatmap({ cols: 60, unit: "count", days: [{ date: "2028-02-29", label: "29 Feb", value: 1 }, { date: "2028-03-01", label: "1 Mar", value: 1 }] });
  assert.equal(leap.hits[1].row - leap.hits[0].row, leap.hits[0].h, "1 March is the row below 29 February");
  ok("heatmaps: every hour and date in its own cell, on its weekday, at its step; every month named");
}

// 10. The pointer: a mark's own ink lies in its hits, and picks it.
{
  const values = [84, 12, 150, 33, 61, 7];
  const bars = values.map((value, i) => ({ label: LATIN[i], value, color: HUES[i] }));
  for (const cols of [36, 60, 96, 160]) {
    const charts: [string, Chart][] = [
      ["bars", barChart({ cols, unit: "minutes", bars })],
      ["columns", barChart({ cols, unit: "minutes", bars, direction: "columns" })],
      ["histogram", histogram({ cols, unit: "minutes", bins: bars })],
      ["donut", donutChart({ cols, unit: "minutes", slices: bars })],
    ];
    for (const [kind, c] of charts) {
      for (let row = 0; row < c.rows; row++) {
        for (let col = 0; col < c.cols; col++) {
          const own = HUES.findIndex((h) => c.cells[row][col].color === h && maskOf(c.cells[row][col]) !== 0);
          if (own < 0) continue;
          assert.ok(c.hits.some((h) => h.index === own && col >= h.col && col < h.col + h.w && row >= h.row && row < h.row + h.h), `${kind}: mark ${own} is covered at ${row}, ${col}`);
          assert.notEqual(hitAt(c, col, row), undefined);
        }
      }
      assert.equal(hitAt(c, -1, 0), undefined);
      values.forEach((v, i) => assert.ok(c.marks[i].startsWith(`${LATIN[i]}: ${amount(v, "minutes")}`), `${kind}: the readout says ${LATIN[i]}'s value`));
    }
    const mids = charts[1][1];
    for (const h of mids.hits) assert.equal(hitAt(mids, Math.floor(h.col + h.w / 2), h.row), h.index, "a column's middle picks it");
  }
  ok("pointer: hits cover their marks, and the readout says their values");
}

// 11. Words: amounts, cells, cutting, and labels that start and end where they should in any script.
{
  assert.deepEqual([0, 0.5, 1, 59.99, 60, 65, 600, 6000, 1e7].map((v) => amount(v, "minutes")), ["0m", "under 1m", "1m", "59m", "1h 00m", "1h 05m", "10h 00m", "100h", "166666h"]);
  assert.deepEqual([0, 7, 2.25, -3, Number.NaN].map((v) => amount(v, "count")), ["0", "7", "2.3", "0", "0"]);
  assert.deepEqual([0, 0.4, 82.4, 100].map((v) => amount(v, "percent")), ["0%", "under 1%", "82%", "100%"]);
  assert.deepEqual(["", "SAT", "中文 B", "Tiếng Việt", "🌿", "한국어"].map(cellsOf), [0, 3, 6, 10, 2, 6]);
  assert.equal(cellsOf("Tiếng Việt".normalize("NFD")), 10, "an accent typed on its own takes no cell");
  for (const name of [...LATIN, ...WIDE]) {
    for (let max = 0; max < 20; max++) {
      const cut = clip(name, max);
      assert.ok(cellsOf(cut) <= max, `"${name}" cut to ${max}`);
      // Where it was cut: at the end, or before a run written right to left, whose end is on its left.
      const rtl = /[\u0590-\u08ff]/.test(name);
      assert.equal(cut === name || cut === "" || cut.endsWith(LOOK.ellipsis) || (rtl && /\u2026[\u0590-\u08ff ]+$/.test(cut)), true);
    }
  }
  // A cut Arabic or Hebrew name: the mark stands to the left of the run, where its missing end is. A cut in Latin letters after one stays at the end.
  const arabic = "\u0627\u0644\u0644\u063a\u0629 \u0627\u0644\u0639\u0631\u0628\u064a\u0629";
  assert.equal(clip(arabic, 8), `\u2026${arabic.slice(0, 7)}`);
  assert.equal(clip(`IB ${arabic}`, 9), `IB \u2026${arabic.slice(0, 5)}`);
  assert.equal(clip(`${arabic.slice(0, 5)} reading`, 9), `${arabic.slice(0, 5)} re\u2026`);
  assert.equal(clip("\u05de\u05ea\u05de\u05d8\u05d9\u05e7\u05d4", 5), "\u2026\u05de\u05ea\u05de\u05d8");
  // On the page such a name is set apart, so the numbers after it keep their order; a plain one is left as it is.
  assert.equal(isolate("Economics"), "Economics");
  assert.equal(isolate("\u4e2d\u6587 B"), "\u4e2d\u6587 B");
  assert.equal(isolate(arabic), `\u2068${arabic}\u2069`);
  const apart = `\u2068${arabic}\u2069`;
  const one = [{ label: arabic, value: 65, color: RED, note: `40%, ${arabic}` }];
  assert.equal(barChart({ cols: 60, unit: "minutes", bars: one }).marks[0], `${apart}: 1h 05m. \u206840%, ${arabic}\u2069.`);
  assert.equal(donutChart({ cols: 60, unit: "minutes", slices: one }).marks[0], `${apart}: 1h 05m, 100%.`);
  assert.ok(stackedBarChart({ cols: 60, unit: "minutes", points: [{ label: arabic }], series: [{ name: arabic, color: RED, values: [65] }, { name: "Idle", color: BLUE, values: [5] }] }).marks[0].includes(`${apart} 1h 05m`));
  const folded = donutChart({ cols: 90, unit: "count", slices: Array.from({ length: 11 }, (_, i) => ({ label: i === 9 ? arabic : `S${i}`, value: 11 - i, color: RED })) });
  assert.ok(folded.marks[LOOK.slices - 1].includes(`S8, ${apart}, S10`), "names in a list are set apart too");
  for (const chart of [barChart({ cols: 60, unit: "minutes", bars: one }), donutChart({ cols: 60, unit: "minutes", slices: one })]) assert.ok(!/[\u2068\u2069]/.test(text(chart)), "nothing invisible is drawn");
  // The bar starts in the same column whatever script its name is in.
  const c = barChart({ cols: 80, unit: "count", bars: WIDE.map((label, i) => ({ label, value: 10, color: HUES[i] })) });
  const starts = WIDE.map((_, i) => c.cells[i * 2].findIndex((cell) => cell.ch === LOOK.solid));
  assert.equal(new Set(starts).size, 1, "bars line up beside names in any script");
  // A colour is let back into the ground it is drawn on (LOOK.ground), the shell's own and not pure black: half of it is half way there.
  assert.equal(LOOK.ground, "#0e0d0b");
  assert.deepEqual([dim("#ff8000", 0.5), dim("rgb(255 128 0)", 0.5), dim("teal", 0.5)], ["rgb(135 71 6)", "rgb(135 71 6)", "teal"]);
  assert.deepEqual([dim("#ff8000", 1), dim("#ff8000", 0)], ["rgb(255 128 0)", "rgb(14 13 11)"]);
  ok("words: amounts read well, wide letters take two cells, and long names are cut to fit");
}

// 12. Painting, on a canvas that only takes notes: whole pixels, inside the canvas, at any density.
{
  for (const dpr of [1, 1.25, 1.5, 2, 3]) {
    for (const [kind, chart] of all(60, [84, 12, 0, 150, 33], WIDE)) {
      let rects = 0;
      let letters = 0;
      let depth = 0;
      const css: Record<string, string> = {};
      const canvas = { width: 0, height: 0, style: { setProperty: (k: string, v: string) => void (css[k] = v) } } as { width: number; height: number };
      const context = {
        fillStyle: "" as unknown,
        font: "",
        textBaseline: "",
        textAlign: "",
        fillRect: (x: number, y: number, w: number, h: number) => {
          rects++;
          assert.ok([x, y, w, h].every(Number.isInteger) && w > 0 && h > 0, `${kind}: whole pixels at ${dpr}`);
          assert.ok(x >= 0 && y >= 0 && x + w <= canvas.width && y + h <= canvas.height, `${kind}: on the canvas`);
        },
        fillText: () => void letters++,
        measureText: (t: string) => ({ width: t.length * 9 * dpr, actualBoundingBoxAscent: 12 * dpr, actualBoundingBoxDescent: 4 * dpr }),
        save: () => void depth++,
        restore: () => void depth--,
        translate: () => undefined,
        scale: () => undefined,
      };
      const size = drawChart(Object.assign(canvas, { getContext: () => context }) as unknown as ChartCanvas, chart, dpr, 0);
      assert.equal(canvas.width, chart.cols * Math.round(8 * dpr));
      assert.equal(canvas.height, chart.rows * Math.round(16 * dpr));
      assert.deepEqual([css.width, css.height], [`${canvas.width / dpr}px`, `${canvas.height / dpr}px`]);
      assert.equal(size.width * dpr, canvas.width);
      assert.ok(rects > 1 && letters > 0 && depth === 0, `${kind}: something is drawn`);
      assert.equal(colsFor(size.width, dpr), chart.cols, "the width it takes is the width it was laid out for");
    }
    assert.deepEqual(cellAt(0, 0, dpr), { col: 0, row: 0 });
  }
  assert.equal(colsFor(800, 2), 100);
  assert.deepEqual(cellAt(17, 33, 2), { col: 2, row: 2 });
  ok("painting: whole pixels inside the canvas at every density, sized to the grid");
}

// 13. The histogram's columns and the gaps between them, as painted: each the same number of device pixels, whatever the width and the density.
{
  const bins = ["<5", "5-9", "10-14", "15-24", "25-39", "40-59", "60-89", "90+"].map((label) => ({ label, value: 3, color: RED }));
  for (const dpr of [1, 1.1, 1.25, 1.5, 1.75, 2, 3]) {
    for (let cols = 36; cols <= 160; cols++) {
      const c = histogram({ cols, unit: "count", bins });
      const inked = new Set<number>();
      const context = {
        fillStyle: "" as unknown,
        fillRect(x: number, _y: number, w: number) {
          if (this.fillStyle === RED) for (let i = x; i < x + w; i++) inked.add(i);
        },
        fillText: () => undefined,
        measureText: () => ({ width: 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
        save: () => undefined,
        restore: () => undefined,
        translate: () => undefined,
        scale: () => undefined,
      };
      const canvas = { width: 0, height: 0, style: { setProperty: () => undefined }, getContext: () => context };
      drawChart(canvas as unknown as ChartCanvas, c, dpr);
      const xs = [...inked].sort((a, b) => a - b);
      const starts = xs.filter((x) => !inked.has(x - 1));
      const ends = xs.filter((x) => !inked.has(x + 1));
      const what = `${cols} columns at ${dpr}`;
      assert.equal(starts.length, bins.length, `${what}: every column stands apart`);
      assert.equal(new Set(starts.map((x, i) => ends[i] - x)).size, 1, `${what}: columns of one width`);
      assert.equal(new Set(starts.slice(1).map((x, i) => x - ends[i])).size, 1, `${what}: gaps of one width`);
      // The ground line ends with the last column, and what is left over is under a cell a column.
      const end = Math.max(...c.hits.map((h) => h.col + h.w));
      assert.ok(cols - end < bins.length, `${what}: the plot fills its width`);
      assert.ok(!shows(c, end * SX, (c.hits[0].row + c.hits[0].h) * SY, LOOK.base), `${what}: no ground past the last column`);
    }
  }
  ok("histogram: columns and gaps are even at every width and density");
}

// 14. Along time: what stands under the days and weeks, and how it gives way when the chart is narrow.
{
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dayOf = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d) / 86_400_000;
  const days = (from: number, n: number): { from: string; to: string }[] => Array.from({ length: n }, (_, i) => span(from + i, 1));
  // A week: every day by its weekday and number, the month once.
  const week = timeAxis(days(dayOf(2026, 12, 17), 7), "day");
  assert.deepEqual(week.map((p) => p.tick), ["Thu 17", "Fri 18", "Sat 19", "Sun 20", "Mon 21", "Tue 22", "Wed 23"]);
  assert.deepEqual(week.map((p) => p.major), ["Dec", undefined, undefined, undefined, undefined, undefined, undefined]);
  // A month: the Mondays by their number, and each month where it starts.
  const month = timeAxis(days(dayOf(2026, 11, 24), 30), "day");
  assert.deepEqual(month.flatMap((p) => (p.tick ? [p.tick] : [])), ["30", "7", "14", "21"]);
  assert.deepEqual(month.flatMap((p, i) => (p.major ? [`${i} ${p.major}`] : [])), ["0 Nov", "7 Dec"]);
  // Across New Year the first month and each January carry their year.
  const turn = timeAxis(days(dayOf(2026, 12, 20), 30), "day");
  assert.deepEqual(turn.flatMap((p) => (p.major ? [p.major] : [])), ["Dec 2026", "Jan 2027"]);
  // Weeks: the week a month starts in names it, the years stand below, and January gives way last.
  const weeks = timeAxis(Array.from({ length: 129 }, (_, i) => span(dayOf(2024, 7, 8) + i * 7, 7)), "week");
  assert.equal(weeks[0].major, "2024");
  assert.deepEqual(weeks.flatMap((p) => (p.major ? [p.major] : [])), ["2024", "2025", "2026"]);
  assert.deepEqual(weeks.flatMap((p) => (p.tick ? [p.tick] : [])).slice(0, 8), ["Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"]);
  for (const p of weeks) if (p.tick) assert.equal(p.rank, p.tick === "Jan" ? 0 : p.tick === "Jul" ? 1 : ["Apr", "Oct"].includes(p.tick) ? 2 : 3, `${p.tick} gives way in its turn`);
  assert.ok(weeks.every((p) => !p.major || p.tick === "Jan" || p === weeks[0]), "a year is named on the week 1 January falls in");
  assert.deepEqual(timeAxis([], "week"), []);

  const values = weeks.map((_, i) => 60 + ((i * 37) % 90));
  let thinned = 0;
  for (let cols = 36; cols <= 160; cols += 4) {
    const c = lineChart({ cols, unit: "minutes", points: weeks.map((w, i) => ({ label: `Week ${i + 1}`, ...w })), series: [{ name: "week's average", as: "ground", color: RED, values }, { name: "smoothed", color: LIME, values: values.map(() => 100) }] });
    const plot = c.hits[0];
    // The ground line runs along the top of the first of these rows; the words are what is asked about here.
    const under = [plot.row + plot.h, plot.row + plot.h + 1].map((r) => line(c, r).replace(/[^A-Za-z0-9 ]/g, " "));
    // The months on one line, the years on the next; nothing else.
    const named = under[0].trim().split(/\s+/).filter(Boolean);
    assert.ok(named.length > 0 && named.every((m) => MONTHS.includes(m)), `only months stand under the weeks at ${cols} columns (${under[0].trim()})`);
    for (const y of ["2025", "2026"]) assert.ok(under[1].includes(y), `${y} is named at ${cols} columns`);
    assert.ok(/^(\s*\d{4})+\s*$/.test(under[1]), `only years on the line below at ${cols} columns (${under[1].trim()})`);
    // Those that stay are the heavier ones: no quarter month while a January is missing, no other month while a quarter is.
    const count = (m: string): number => named.filter((x) => x === m).length;
    const rankOf = (m: string): number => (m === "Jan" ? 0 : m === "Jul" ? 1 : m === "Apr" || m === "Oct" ? 2 : 3);
    const full = (r: number): boolean => MONTHS.filter((m) => rankOf(m) === r).every((m) => count(m) === weeks.filter((w) => w.tick === m).length);
    const any = (r: number): boolean => MONTHS.some((m) => rankOf(m) === r && count(m) > 0);
    for (let r = 1; r <= 3; r++) if (any(r)) assert.ok(full(r - 1) && full(r), `rank ${r} stands whole, after rank ${r - 1}, at ${cols} columns (${under[0].trim()})`);
    if (!any(3)) thinned++;
    // A year's hairline runs up the plot, behind the marks.
    const places = c.hits.filter((h) => h.row === plot.row);
    const jan = weeks.findIndex((w) => w.major === "2026");
    const hit = places.find((h) => h.index === jan) ?? places.filter((h) => h.index <= jan).pop();
    assert.ok(hit !== undefined && area(c, LOOK.grid, hit.col * SX - SX, (hit.col + hit.w) * SX + SX, plot.row * SY, plot.row * SY + 2 * SY) >= 2 * SY, `2026 has its line at ${cols} columns`);
    // The ground is quiet, reaches the floor and has no line of its own; the line in front of it is whole and keeps its air.
    const floor = (plot.row + plot.h) * SY;
    const ground = dim(RED, LOOK.quiet);
    assert.ok(area(c, ground, 0, c.cols * SX, floor - 1, floor) > (plot.h > 0 ? 8 : 0), "the ground is filled to the floor");
    assert.equal(area(c, RED), 0, "the ground has no line of its own");
    const wide = places[places.length - 1].col + places[places.length - 1].w - plot.col;
    for (let x = plot.col * SX + 4; x < (plot.col + wide) * SX - 4; x++) {
      const ys = Array.from({ length: plot.h * SY }, (_, k) => plot.row * SY + k).filter((y) => shows(c, x, y, LIME));
      assert.ok(ys.length > 0, `the line is whole at ${x}, ${cols} columns`);
      for (const y of ys) assert.ok(!shows(c, x, y - 1, ground) && !shows(c, x, y + 1, ground), `the line has air at ${x}, ${cols} columns`);
    }
  }
  assert.ok(thinned > 0, "a narrow chart drops months");
  // The smoothed line: the mean of the days up to each week's last, as far back as the window, and nothing until it has enough days.
  const daily = Array.from({ length: 35 }, (_, i) => (i < 7 ? 60 : i < 14 ? 0 : 120));
  const ends = [6, 13, 20, 27, 34];
  assert.deepEqual(trailingMean(daily, ends, 14, 14), [null, 30, 60, 120, 120]);
  assert.deepEqual(trailingMean(daily, ends, 91, 28), [null, null, null, (7 * 60 + 14 * 120) / 28, (7 * 60 + 21 * 120) / 35]);
  assert.deepEqual(trailingMean(daily, [-1, 99], 14, 1), [null, 120], "a week with no day is nothing; one past the end stops at the end");
  assert.deepEqual(trailingMean([], [0], 7, 1), [null]);
  ok("time: a week by its days, a month by its Mondays, years by their months; months give way by rank, the years stay, each year has its line; weeks smoothed from their days");
}

// 15. Emphasis: days that met the goal, bins past a threshold, meters, values on columns, groups, and the donut's key.
{
  // Columns lit where the caller says so, quiet elsewhere, both in the key only when both are drawn.
  const values = [30, 150, 60, 200, 120, 10];
  const points = values.map((_, i) => ({ label: `Day ${i + 1}`, tick: String(i + 1) }));
  const lit = values.map((v) => v >= 120);
  const c = lineChart({ cols: 80, unit: "minutes", points, series: [{ name: "focused", as: "columns", color: RED, values, lit, litName: "goal met" }, { name: "average", color: LIME, values: values.map(() => 100) }] });
  const [bright, quiet] = [dim(RED, LOOK.lit), dim(RED, LOOK.quiet)];
  const places = c.hits.filter((h) => h.row === c.hits[0].row);
  values.forEach((_, i) => {
    const [x0, x1] = [places[i].col * SX, (places[i].col + places[i].w) * SX];
    const top = c.hits[0].row * SY;
    assert.ok(area(c, lit[i] ? bright : quiet, x0, x1, top) > 0 && area(c, lit[i] ? quiet : bright, x0, x1, top) === 0, `day ${i + 1} is ${lit[i] ? "lit" : "quiet"}`);
  });
  assert.ok(text(c).includes("goal met") && text(c).includes("focused"));
  const none = lineChart({ cols: 80, unit: "minutes", points, series: [{ name: "focused", as: "columns", color: RED, values, lit: values.map(() => false), litName: "goal met" }, { name: "average", color: LIME, values }] });
  assert.ok(!text(none).includes("goal met"), "no key for what is not drawn");
  assert.ok(LOOK.lit > LOOK.quiet * 1.5 && LOOK.lit < 1, "lit columns are clearly brighter, and still behind the line");

  // A histogram from a threshold: the bins under it woven and fainter, the rest solid and full.
  const h = histogram({ cols: 80, unit: "count", color: RED, from: 2, bins: [5, 9, 7, 3].map((value, i) => ({ label: `B${i}`, value })) });
  const faint = dim(RED, LOOK.faint);
  const bins = h.hits.filter((x) => x.row === h.hits[0].row);
  bins.forEach((b, i) => {
    const [x0, x1] = [b.col * SX, (b.col + b.w) * SX];
    assert.ok(area(h, i < 2 ? faint : RED, x0, x1) > 0 && area(h, i < 2 ? RED : faint, x0, x1) === 0, `bin ${i} is ${i < 2 ? "faint" : "full"}`);
  });
  const fillOf = (color: string): Set<string> => new Set(h.cells.flat().flatMap((cell) => layers(cell)).filter((l) => l.color === color && maskOf(l) === 0xffffffff).map((l) => l.ch));
  assert.deepEqual([...fillOf(faint)], [LOOK.bin], "the bins under the threshold are woven");
  assert.deepEqual([...fillOf(RED)], [LOOK.solid], "the bins from it are solid: texture as well as strength says which side a bin is on");
  const plainBins = histogram({ cols: 80, unit: "count", color: RED, bins: [5, 9, 7, 3].map((value, i) => ({ label: `B${i}`, value })) });
  assert.ok(plainBins.cells.flat().every((cell) => layers(cell).every((l) => l.color !== RED || maskOf(l) !== 0xffffffff || l.ch === LOOK.bin)), "no threshold: every bin is the histogram's own weave");

  // A meter under a tile: as long as its share, never past the whole, a track for the rest.
  const meterOf = (value: number, of: number): [number, number] => {
    const t = statTiles({ cols: 80, tiles: [{ label: "Today", value: "1h 00m", meter: { value, of, color: RED } }, { label: "Streak", value: "5" }] });
    assert.equal(t.rows, 6, "a meter adds one row");
    return [area(t, RED) / LOOK.bar, area(t, dim(RED, LOOK.track))];
  };
  const long = LOOK.tile.meter * SX;
  assert.deepEqual(meterOf(0, 120), [0, meterOf(0, 120)[1]]);
  assert.ok(meterOf(0, 120)[1] > 0, "nothing yet is all track");
  assert.equal(meterOf(60, 120)[0], long / 2);
  assert.equal(meterOf(120, 120)[0], long);
  assert.equal(meterOf(120, 120)[1], 0);
  assert.equal(meterOf(500, 120)[0], long, "past the goal is a full meter");
  assert.equal(meterOf(1, 12000)[0], 1, "any time at all shows");
  assert.equal(meterOf(60, 0)[0], 0, "no goal, no fill");
  assert.equal(statTiles({ cols: 80, tiles: [{ label: "A", value: "5" }] }).rows, 5);

  // Columns say their values while they are few; past that only the tallest does.
  const said = (n: number): number => {
    const b = barChart({ cols: 140, unit: "count", direction: "columns", color: RED, bars: Array.from({ length: n }, (_, i) => ({ label: `D${i}`, value: 11 + i })) });
    const plot = b.hits[0];
    return Array.from({ length: plot.h }, (_, r) => line(b, plot.row + r).slice(plot.col).replace(/[^0-9]/g, " ")).join(" ").split(/\s+/).filter((w) => /^\d+$/.test(w) && Number(w) >= 11 && Number(w) < 11 + n).length;
  };
  assert.equal(said(LOOK.valued), LOOK.valued, "a few columns each say their value");
  assert.equal(said(LOOK.valued + 1), 1, "many columns: the tallest alone");

  // Groups: a mark on the ground line between two days, each day named once.
  const group = [0, 0, 0, 1, 2, 2, 3, 3, 3, 3];
  const g = stackedBarChart({ cols: 100, unit: "minutes", direction: "columns", series: [{ name: "Idle", color: RED, values: group.map(() => 5) }], points: group.map((d, i) => ({ label: `S${i}`, group: `d${d}`, tick: String(d + 10) })) });
  const plain = stackedBarChart({ cols: 100, unit: "minutes", direction: "columns", series: [{ name: "Idle", color: RED, values: group.map(() => 5) }], points: group.map((_, i) => ({ label: `S${i}`, tick: String(i) })) });
  const gp = g.hits[0];
  const below = (ch: Chart, p: { row: number; h: number }): number => area(ch, LOOK.base, 0, ch.cols * SX, (p.row + p.h) * SY + 1, (p.row + p.h) * SY + SY / 2);
  assert.equal(below(g, gp), 5 * (SY / 2 - 1), "four days have five marks");
  assert.equal(below(plain, plain.hits[0]), 0, "no groups, no marks");
  assert.deepEqual(line(g, gp.row + gp.h).replace(/[^0-9 ]/g, " ").trim().split(/\s+/), ["10", "11", "12", "13"]);

  // The donut's key beside the ring: always a row of air between two names; under the ring of a narrow chart, row by row.
  const keyRows = (n: number): number[] => {
    const d = donutChart({ cols: 100, unit: "count", slices: Array.from({ length: n }, (_, i) => ({ label: `S${i}`, value: n - i, color: HUES[i] })) });
    return d.cells.flatMap((_, r) => (/S\d/.test(line(d, r)) ? [r] : []));
  };
  assert.deepEqual(keyRows(5).map((r, _i, a) => r - a[0]), [0, 2, 4, 6, 8]);
  assert.deepEqual(keyRows(6).map((r, _i, a) => r - a[0]), [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(keyRows(12).map((r, _i, a) => r - a[0]), [0, 2, 4, 6, 8], "twelve: five named, the rest one slice");
  const narrow = donutChart({ cols: 40, unit: "count", slices: Array.from({ length: 4 }, (_, i) => ({ label: `S${i}`, value: 4 - i, color: HUES[i] })) });
  assert.deepEqual(narrow.cells.flatMap((_, r) => (/S\d/.test(line(narrow, r)) ? [r] : [])).map((r, _i, a) => r - a[0]), [0, 1, 2, 3]);
  ok("emphasis: goal days lit, bins past a threshold solid, meters to their share, values on few columns, a mark between days, a key with air");
}

// 16. A short window: a chart with a height fits the rows it is given, its plot never under a few rows, and reads the same.
{
  const values = [30, 150, 60, 200, 120, 10, 95, 240, 15, 60, 75, 180];
  const points = values.map((_, i) => ({ label: `Day ${i + 1}`, tick: String(i + 1) }));
  const kinds: [string, (cols: number, fit?: number) => Chart][] = [
    ["lines", (cols, fit) => lineChart({ cols, fit, unit: "minutes", points, series: [{ name: "focused", as: "columns", color: RED, values, lit: values.map((v) => v >= 120), litName: "goal met" }, { name: "average", color: LIME, values: values.map(() => 100) }], goal: { name: "goal", values: values.map(() => 120) } })],
    ["histogram", (cols, fit) => histogram({ cols, fit, unit: "count", color: RED, bins: values.slice(0, 8).map((value, i) => ({ label: `B${i}`, value })) })],
    ["columns", (cols, fit) => barChart({ cols, fit, unit: "count", direction: "columns", height: 8, color: RED, bars: values.map((value, i) => ({ label: `D${i}`, value })) })],
    ["stacked columns", (cols, fit) => stackedBarChart({ cols, fit, unit: "minutes", direction: "columns", height: 10, points, series: [{ name: "Idle", color: RED, values }, { name: "Distracted", color: BLUE, values: values.map((v) => v / 2) }] })],
  ];
  for (const [kind, build] of kinds) {
    for (const cols of [36, 60, 79, 84, 100, 140]) {
      const full = build(cols);
      const around = full.rows - full.hits[0].h;
      assert.deepEqual(build(cols, 99), full, `${kind}: with room to spare nothing changes`);
      assert.deepEqual(build(cols, full.rows), full, `${kind}: a chart that just fits is left alone`);
      for (let fit = 4; fit < full.rows; fit++) {
        const c = build(cols, fit);
        const plot = c.hits[0];
        sound(c, cols, `${kind} fitted to ${fit} rows, ${cols} columns`, true);
        assert.ok(plot.h <= full.hits[0].h, `${kind}: a fitted plot is never taller`);
        // Only the plot gives way; a plot of a few rows is the least, and the axis may round it up by one.
        assert.ok(c.rows <= fit || plot.h <= LOOK.plotMin + 1, `${kind}: ${c.rows} rows for ${fit} at ${cols} columns`);
        assert.ok(plot.h >= Math.min(LOOK.plotMin - 1, full.hits[0].h), `${kind}: the plot keeps ${plot.h} rows`);
        assert.ok(c.rows - plot.h <= around, `${kind}: nothing but the plot changes height`);
        assert.deepEqual(c.marks, full.marks, `${kind}: it reads out the same`);
        // Ticks are never closer than two rows.
        const ticks = Array.from({ length: plot.h + 1 }, (_, r) => plot.row - 1 + r).filter((r) => /\d/.test(line(c, r).slice(0, plot.col)));
        for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i] - ticks[i - 1] >= 2, `${kind}: ticks two rows apart at ${fit} rows`);
      }
    }
  }
  // The values stay exact in a short plot: the tallest column still stands at its value.
  const short = barChart({ cols: 100, fit: 9, unit: "count", direction: "columns", color: RED, bars: [10, 20, 40].map((value, i) => ({ label: `D${i}`, value })) });
  const sp = short.hits[0];
  const heights = short.hits.slice(0, 3).map((hit) => area(short, RED, (hit.col + Math.floor(hit.w / 2)) * SX, (hit.col + Math.floor(hit.w / 2)) * SX + 1, sp.row * SY, (sp.row + sp.h) * SY));
  assert.ok(heights[2] > 0 && Math.abs(heights[0] * 4 - heights[2]) <= 2 && Math.abs(heights[1] * 2 - heights[2]) <= 2, `a short plot keeps its proportions (${heights.join(", ")})`);
  ok("fit: a chart with a height keeps to the rows it has, the plot alone gives way, never under a few rows, and it reads the same");
}

// 17. Contrast: every mark, quiet or not, is at least 3 to 1 on the ground the charts are drawn on, and text 4.5 to 1. The ground is the Stats panel's
// own (tokens.css --ground), and a chart's CSS and its painter must agree on it.
{
  const channel = (v: number): number => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const rgbOf = (color: string): number[] => {
    const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
    return hex ? hex.slice(1).map((v) => parseInt(v, 16)) : (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  };
  const light = (color: string): number => {
    const [r, g, b] = rgbOf(color).map(channel);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const between = (a: string, b: string): number => {
    const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const onSheet = (color: string): number => between(color, LOOK.ground);
  assert.ok(Math.abs(between("#ffffff", "#000000") - 21) < 0.01 && between("#777777", "#777777") === 1);
  const tokens = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");
  assert.equal(/--ground:\s*(#[0-9a-f]{6})/i.exec(tokens)?.[1], LOOK.ground, "the charts' ground is the shell's");
  const css = readFileSync(new URL("../src/ui/shell.css", import.meta.url), "utf8");
  assert.match(/\n\.panel \{[^}]*\}/.exec(css)?.[0] ?? "", /background: var\(--ground\);/, "the Stats panel is made of that ground");
  assert.doesNotMatch(/\n\.stats-body \{[^}]*\}/.exec(css)?.[0] ?? "background", /background/, "and the view lays nothing over it");
  assert.match(/\n\.chart-read\.on \{[^}]*\}/.exec(css)?.[0] ?? "", /background: var\(--ground\);/, "nor does the line that reads a mark out");
  for (const [name, ink] of [["--ink", LOOK.ink], ["--ink-2", LOOK.ink2], ["--ink-3", LOOK.ink3]] as const) {
    assert.equal(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(tokens)?.[1], ink, `${name} is the charts' ink too`);
  }
  const marks: [string, string][] = [
    ["a quiet column", dim(LOOK.accent, LOOK.quiet)],
    ["a lit column", dim(LOOK.accent, LOOK.lit)],
    ["a bin under the threshold", dim(LOOK.accent, LOOK.faint)],
    ["the slice of the rest", LOOK.rest],
    ["an empty heat cell", LOOK.none],
    ["the goal", LOOK.goal],
    ["the ground line", LOOK.base],
    ...LOOK.heat.map((k, i): [string, string] => [`heat step ${i + 1}`, dim(LOOK.accent, k)]),
  ];
  for (const [what, color] of marks) assert.ok(onSheet(color) >= (what === "the ground line" ? 2 : 3), `${what} is ${onSheet(color).toFixed(2)} to 1 on the sheet`);
  assert.ok(onSheet(dim(LOOK.accent, LOOK.faint)) >= 4, "the short bins are no ghost");
  for (const ink of [LOOK.ink, LOOK.ink2, LOOK.ink3]) assert.ok(onSheet(ink) >= 4.5, `text in ${ink} is ${onSheet(ink).toFixed(2)} to 1`);
  // The goal's name beside its line is text.
  assert.ok(onSheet(LOOK.goal) >= 4.5, `the goal's name is ${onSheet(LOOK.goal).toFixed(2)} to 1`);
  // A lit column is told from a quiet one by more than a shade of difference: 2 to 1 between the two.
  assert.ok(between(dim(LOOK.accent, LOOK.lit), dim(LOOK.accent, LOOK.quiet)) >= 2);
  // The outline round a picked mark shows against the sheet and against a quiet mark.
  assert.ok(onSheet(LOOK.pick) >= 4.5 && between(LOOK.pick, dim(LOOK.accent, LOOK.quiet)) >= 3);

  // Subjects: on the ground a subject is the colour its leaves have in the garden (shell-rules uiColor), a mark of 3 to 1 or more whatever the
  // colour, and the eight pigments stand well apart from one another there (CIE L*a*b*, 25 or more between any two) and from the charts' own
  // bone and straw.
  const hexOf = (color: string): string => `#${rgbOf(color).map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  const lab = (color: string): number[] => {
    const [r, g, b] = rgbOf(color).map(channel);
    const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const [x, y, z] = [(0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, 0.2126 * r + 0.7152 * g + 0.0722 * b, (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883].map(f);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const apart = (a: string, b: string): number => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));
  const pigments = PIGMENTS.map((c) => hexOf(uiColor(c)));
  for (const c of pigments) assert.ok(onSheet(c) >= 4.5, `pigment ${c} is ${onSheet(c).toFixed(2)} to 1 on the sheet`);
  for (const odd of ["#ffffff", "#ffe98a", "#000000", "#00007f", "#0e0d0b", "#2b0057"]) {
    assert.ok(onSheet(hexOf(uiColor(odd))) >= 3, `${odd}, an imported colour, still shows as a mark (${onSheet(hexOf(uiColor(odd))).toFixed(2)})`);
  }
  let nearest = Infinity;
  pigments.forEach((a, i) => pigments.slice(i + 1).forEach((b) => void (nearest = Math.min(nearest, apart(a, b)))));
  assert.ok(nearest >= 25, `the two pigments most alike are ${nearest.toFixed(1)} apart`);
  for (const c of pigments) for (const own of [LOOK.accent, LOOK.goal]) assert.ok(apart(c, own) >= 25, `pigment ${c} is ${apart(c, own).toFixed(1)} from the charts' own ${own}`);
  ok("contrast: quiet marks stay 3 to 1 on the ground, text 4.5 to 1, and the pigments are told apart");
}

// 18. The garden's glyph ramp (src/render/ramp.ts) is Chromium's in every engine. The measurements are recorded (fixtures/ramp-measures.json): Chromium
// and WebKitGTK as they weigh the font's glyphs, and stand-ins for a third engine, drawn with the baseline a pixel off or with bolder or thinner strokes.
{
  interface Measure {
    engine: string;
    drawn: string;
    cell: [number, number];
    ramp: string;
    free: string;
    ink: number[];
    even: number[];
  }
  const { measures } = JSON.parse(readFileSync(new URL("./fixtures/ramp-measures.json", import.meta.url), "utf8")) as { measures: Measure[] };
  const text = (picked: number[]): string => picked.map((g) => GLYPHS[g]).join("");
  const rowOf = (height: number): string => HOUSE.find(([h]) => h === height)?.[1] ?? "";
  const inkOf = (m: { ink: number[] }, glyph: string): number => m.ink[GLYPHS.indexOf(glyph)];
  const shared = (a: string, b: string): number => [...a].filter((glyph) => b.includes(glyph)).length;
  const alphabet = HOUSE.map(([, glyphs]) => glyphs).join("");
  const name = (m: Measure): string => `${m.engine}, ${m.drawn}, ${m.cell.join(" x ")}`;
  /**
   * A ramp anyone could draw with: twelve different glyphs, never one lighter than the one before, and none of the same ink but the mirrored pair.
   * Its steps are reasonable: it starts within a level and a half of the lightest glyph the engine has, ends within two and a half of the heaviest,
   * and no step is wider than three levels. Returns the widest step, in levels.
   */
  const sane = (ink: number[], ramp: string, what: string): number => {
    assert.equal(ramp.length, LEVELS, `${what}: ${ramp} has twelve glyphs`);
    assert.equal(new Set(ramp).size, LEVELS, `${what}: ${ramp} has no glyph twice`);
    const usable = ink.filter((weight) => weight > 0);
    const lo = Math.min(...usable);
    const level = (LEVELS - 1) / (Math.max(...usable) - lo);
    const at = [...ramp].map((glyph) => (ink[GLYPHS.indexOf(glyph)] - lo) * level);
    let widest = 0;
    for (let i = 1; i < LEVELS; i++) {
      const twins = "/\\".includes(ramp[i]) && "/\\".includes(ramp[i - 1]);
      assert.ok(at[i] > at[i - 1] || (twins && at[i] === at[i - 1]), `${what}: ${ramp} rises from ${ramp[i - 1]} to ${ramp[i]}`);
      widest = Math.max(widest, at[i] - at[i - 1]);
    }
    assert.ok(ink[GLYPHS.indexOf(ramp[0])] > 0 && at[0] <= 1.5 && at[LEVELS - 1] >= LEVELS - 1 - 2.5, `${what}: ${ramp} runs from light to heavy (levels ${at[0].toFixed(1)} to ${at[LEVELS - 1].toFixed(1)})`);
    assert.ok(widest <= 3, `${what}: ${ramp} has no step wider than three levels (${widest.toFixed(2)})`);
    return widest;
  };

  // The house ramps are whole: a row for each scale Chromium was measured at, twelve glyphs each, in order of height.
  assert.deepEqual(HOUSE.map(([height]) => height), [12, 15, 18, 21, 24, 27, 30, 36]);
  for (const [height, glyphs] of HOUSE) assert.ok(glyphs.length === LEVELS && new Set(glyphs).size === LEVELS && [...glyphs].every((glyph) => GLYPHS.includes(glyph)), `the house ramp for ${height} px`);
  assert.ok(GLYPHS.length === 94 && GLYPHS[0] === "!" && GLYPHS[93] === "~");

  // Chromium is unchanged, byte for byte: at each scale the house ramp is its free choice, which is what the app showed before, and it is what it gets.
  const chromium = measures.filter((m) => m.engine === "chromium" && m.drawn === "as measured");
  assert.deepEqual(chromium.map((m) => m.cell), [[6, 12], [8, 15], [9, 18], [11, 21], [12, 24], [14, 27], [15, 30], [18, 36]], "Chromium is recorded at scales 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5 and 3");
  for (const m of chromium) {
    const row = rowOf(m.cell[1]);
    assert.equal(text(pickRamp(m.ink, m.even, m.cell[1], [])), row, `${name(m)}: the free choice is the house ramp`);
    assert.equal(text(pickRamp(m.ink, m.even, m.cell[1])), row, `${name(m)}: and so is what Chromium gets`);
    sane(m.ink, row, name(m));
  }
  ok("ramp: Chromium keeps its own glyphs at the eight scales recorded, each scale's house ramp being its free choice there");

  // The mirrored pair is why a ramp is not held to rise strictly: Chromium itself weighs / and \ alike at scales 1.5 and 2.5 and has both, side by side.
  const tied = chromium.filter((m) => inkOf(m, "/") === inkOf(m, "\\")).map((m) => m.cell[1]);
  assert.deepEqual(tied, [18, 30]);
  for (const m of chromium.filter((c) => tied.includes(c.cell[1]))) assert.match(rowOf(m.cell[1]), /\\\//);
  // No other two glyphs of one ink ever stand in a ramp: where a measure has such a pair among the row's glyphs, one of them gives way.
  const flat = chromium[0];
  const level = { ...flat, ink: flat.ink.map((weight, g) => (GLYPHS[g] === "S" ? inkOf(flat, "C") : weight)) };
  const stepped = text(pickRamp(level.ink, level.even, 12));
  assert.ok(stepped.includes("C") && !stepped.includes("S") && shared(stepped, rowOf(12)) === 11, `C and S of one ink: ${stepped} keeps one`);
  sane(level.ink, stepped, "C and S of one ink");
  ok("ramp: every level is a step up in ink, but for / and \\, which Chromium itself weighs alike at scales 1.5 and 2.5");

  // WebKit lands on the same twelve glyphs at every scale, whatever its hinting, where its free choice has `?` in the sky and other letters on the ground.
  const webkit = measures.filter((m) => m.engine.startsWith("webkitgtk") && m.drawn === "as measured");
  assert.deepEqual(webkit.filter((m) => m.engine === "webkitgtk").map((m) => m.cell[1]), [12, 15, 18, 21, 24, 30, 36]);
  assert.deepEqual([...new Set(webkit.map((m) => m.engine))], ["webkitgtk", "webkitgtk slight hinting", "webkitgtk no hinting"]);
  for (const m of webkit) {
    const row = rowOf(m.cell[1]);
    const got = text(pickRamp(m.ink, m.even, m.cell[1]));
    assert.equal([...got].sort().join(""), [...row].sort().join(""), `${name(m)}: ${got} is made of the house ramp's glyphs, ${row}`);
    // Only the order of the mirrored pair may differ, and only where its ink is the same or nearly.
    assert.equal(got.replace("\\/", "/\\"), row.replace("\\/", "/\\"), `${name(m)}: ${got} is ${row}, the pair aside`);
    sane(m.ink, got, name(m));
    const free = text(pickRamp(m.ink, m.even, m.cell[1], []));
    assert.ok(free !== got && shared(free, row) < LEVELS, `${name(m)}: left to the free choice it would be ${free}`);
  }
  const plain = webkit.find((m) => m.engine === "webkitgtk" && m.cell[1] === 12);
  assert.ok(plain && plain.free.includes("?") && !plain.ramp.includes("?") && inkOf(plain, "/") === inkOf(plain, "\\"), "WebKit at scale 1 had ? among its specks, and weighs / and \\ alike");
  ok("ramp: WebKit gets Chromium's twelve glyphs at every scale and hinting, where its free choice had ? and letters of its own");

  // A third engine: the baseline a pixel lower or higher, the strokes bolder or thinner. The ramp stays the house's but for a glyph that cannot serve.
  const others = measures.filter((m) => m.drawn !== "as measured");
  assert.ok(others.length >= 10 && ["lower", "higher", "bolder", "thinner"].every((word) => others.some((m) => m.drawn.includes(word))));
  for (const m of others) {
    const row = rowOf(m.cell[1]);
    const got = text(pickRamp(m.ink, m.even, m.cell[1]));
    sane(m.ink, got, name(m));
    assert.ok(shared(got, row) >= 10 && shared(got, alphabet) >= 11 && !got.includes("?"), `${name(m)}: ${got} keeps to ${row}`);
    assert.ok(shared(text(pickRamp(m.ink, m.even, m.cell[1], [])), row) < shared(got, row), `${name(m)}: the free choice strays further`);
    // A glyph of the row is left out only when it cannot serve here: cut to nothing or a sliver, of another's ink, or over two levels from its own.
    const usable = m.ink.filter((weight) => weight > 0);
    const lo = Math.min(...usable);
    const share = (Math.max(...usable) - lo) / (LEVELS - 1);
    [...row].forEach((glyph, at) => {
      if (got.includes(glyph)) return;
      const weight = inkOf(m, glyph);
      const twin = [...got].some((other) => inkOf(m, other) === weight);
      assert.ok(weight === 0 || twin || Math.abs(weight - (lo + share * at)) > 2 * share, `${name(m)}: ${glyph} is left out of ${got} for a reason`);
    });
  }
  const cut = others.find((m) => m.engine === "webkitgtk" && m.drawn === "baseline 1 px higher" && m.cell[1] === 12);
  assert.ok(cut && inkOf(cut, "`") === 0 && shared(cut.ramp, rowOf(12)) === 11, "a baseline a pixel higher cuts the backtick to a sliver, and the other eleven stay");
  ok("ramp: with the baseline a pixel lower or higher, or bolder or thinner strokes, the ramp is still the house's, in steps of three levels at most");

  // What is recorded is what is picked, so a change to the choice has to be meant.
  for (const m of measures) {
    assert.equal(text(pickRamp(m.ink, m.even, m.cell[1])), m.ramp, `${name(m)}: the ramp`);
    assert.equal(text(pickRamp(m.ink, m.even, m.cell[1], [])), m.free, `${name(m)}: the free choice`);
  }

  // More engines than can be drawn here, by bending each real measurement: ink that grows faster or slower with coverage (lighter or bolder
  // antialiasing), every glyph a few percent off on its own, and each glyph of the row lost in turn.
  let seed = 20261224;
  const random = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let bent = 0;
  let kept = 0;
  let widest = 0;
  for (const m of [...chromium, ...webkit]) {
    const row = rowOf(m.cell[1]);
    const top = Math.max(...m.ink);
    const engines: [string, number[]][] = [];
    for (const power of [0.75, 0.85, 1.2, 1.4]) engines.push([`ink to the power ${power}`, m.ink.map((weight) => Math.round(top * (weight / top) ** power))]);
    for (const share of [0.03, 0.06]) for (let i = 0; i < 25; i++) engines.push([`ink ${share * 100} % off`, m.ink.map((weight) => Math.round(weight * (1 + share * (2 * random() - 1))))]);
    for (const glyph of row) engines.push([`no ${glyph}`, m.ink.map((weight, g) => (GLYPHS[g] === glyph ? 0 : weight))]);
    for (const [how, ink] of engines) {
      const got = text(pickRamp(ink, m.even, m.cell[1]));
      const what = `${name(m)}, ${how}`;
      widest = Math.max(widest, sane(ink, got, what));
      assert.ok(shared(got, row) >= 10 && shared(got, alphabet) >= 11 && !got.includes("?"), `${what}: ${got} keeps to ${row}`);
      if (how.startsWith("no ")) assert.equal(shared(got, row), LEVELS - 1, `${what}: ${got} keeps the other eleven`);
      bent++;
      kept += shared(got, row);
    }
  }
  assert.ok(bent === (chromium.length + webkit.length) * 66 && kept / bent > 11.5 && widest <= 3, `${bent} bent engines keep ${(kept / bent).toFixed(2)} of the row's twelve glyphs, steps up to ${widest.toFixed(2)} levels`);
  ok(`ramp: ${bent} bent measurements (lighter and bolder ink, every glyph up to 6 % off, each house glyph lost in turn) keep ${(kept / bent).toFixed(1)} of 12 house glyphs`);

  // A cell height with no row of its own starts from the nearest, the lower of two as near; the measure's own height is not asked for.
  const at2 = chromium.find((m) => m.cell[1] === 24);
  assert.ok(at2);
  assert.equal(text(pickRamp(at2.ink, at2.even, 25)), rowOf(24));
  assert.equal(text(pickRamp(at2.ink, at2.even, 23)), rowOf(24));
  for (const [height, nearest] of [[4, 12], [13, 12], [14, 15], [48, 36]]) {
    const m = chromium.find((c) => c.cell[1] === nearest);
    assert.ok(m);
    assert.equal(text(pickRamp(m.ink, m.even, height)), rowOf(nearest), `a cell ${height} px tall starts from the row for ${nearest}`);
  }
  // Nothing to pick from gives nothing, and a font with five weights gives five, still rising.
  assert.deepEqual(pickRamp(new Array<number>(94).fill(0), new Array<number>(94).fill(0), 12), []);
  const few = flat.ink.map((_, g) => (g < 40 ? [0, 100, 200, 300, 400, 500][g % 6] : 0));
  const five = pickRamp(few, flat.even, 12);
  assert.deepEqual(five.map((g) => few[g]), [100, 200, 300, 400, 500]);
  assert.equal(text(pickRamp(flat.ink.map((weight) => (weight > 0 ? 700 : 0)), flat.even, 12)).length, 1, "one weight, one glyph");
  ok("ramp: any cell height starts from the nearest house ramp, and a font with too few weights gets a shorter ramp, never a flat step");
}

console.log("check:charts OK");
