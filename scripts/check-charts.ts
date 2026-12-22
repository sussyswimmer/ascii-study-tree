// check:charts: the Stats screen's charts (spec 2.10, src/render/charts.ts). Laying a chart out is pure, so it runs in Node with no browser.
// No chart is wider than it was given, every row has the same cells, only names use glyphs the bundled font lacks, marks land where their numbers say,
// neighbours differ by shade alone, the readout and the pointer agree with the drawing, and the painter stays on whole pixels.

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
} from "../src/render/charts.ts";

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
      if (kind === "tiles" && values.length) continue;
      assert.equal(chart.rows, 1, `${kind}: one line`);
      assert.equal(line(chart, 0).trim(), LOOK.empty);
      assert.equal(chart.hits.length + chart.marks.length, 0);
    }
  }
  ok("empty: no numbers, or only zeros, is one line that says so");
}

// 3. Bars: as long as their numbers, to a quarter of a cell, from one line; the value follows the bar.
{
  for (const cols of [36, 61, 110, 160]) {
    const values = [240, 120, 60, 30, 1, 0];
    const c = barChart({ cols, unit: "minutes", bars: values.map((value, i) => ({ label: LATIN[i % 3], value, color: HUES[i] })) });
    const long = area(c, HUES[0]) / SY;
    values.forEach((v, i) => {
      const got = area(c, HUES[i]) / SY;
      assert.ok(v === 0 ? got === 0 : Math.abs(got - Math.max(1, (long * v) / 240)) <= 0.5 + 1e-9, `a bar of ${v} is ${got} squares of ${long}`);
      assert.ok(line(c, i * 2).trimEnd().endsWith(v === 0 ? "0" : amount(v, "minutes")), "its value stands at its end");
      if (v) assert.ok(shows(c, (cellsOf("Economics") + 1) * SX, i * 2 * SY, HUES[i]), "every bar starts on the same line");
    });
  }
  const c = barChart({ cols: 60, unit: "count", bars: [{ label: "A", value: 8, color: RED }, { label: "B", value: 3, color: BLUE }] });
  assert.ok(/█▎|█▌|█▊|█ /.test(line(c, 2)), "a bar ends in one of the font's part blocks");
  ok("bars: lengths in proportion to a quarter of a cell, one base line, values at the ends");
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
    const scale = (100 - 4 - cellsOf("1h 40m") - 1) * SX / 100;
    p.forEach((v, k) => assert.ok(v === 0 ? along[k] === 0 : along[k] <= v * scale + 1 && along[k] >= v * scale - 2, `row ${i}: ${v} is ${along[k]} of ${v * scale}`));
    const hit = cols.hits.find((h) => h.index === i);
    assert.ok(hit);
    const x = (hit.col + hit.w / 2) * SX;
    const up = p.map((_, k) => area(cols, HUES[k], x, x + 1, top * SY));
    p.forEach((v, k) => assert.ok(v === 0 ? up[k] === 0 : Math.abs(up[k] - (v * 12 * SY) / 120) <= 2, `column ${i}: ${v} is ${up[k]} squares`));
  });
  assert.deepEqual(rows.marks[0], "Mon: 1h 40m. Economics 1h 00m, Physics 30m, SAT 10m.");
  for (const cols of [36, 41, 50, 77]) {
    const c = stackedBarChart({ cols, unit: "minutes", points, series: LATIN.filter((n) => n.length < 24).map((name, k) => ({ name, color: HUES[k], values: [1, 1, 1] })) });
    for (const name of LATIN.filter((n) => n.length < 24)) assert.ok(text(c).includes(` ${name}`), `the key names ${name} in full at ${cols} columns`);
  }
  ok("stacks: every part in proportion, a square's gap between two, zero draws nothing");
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
      const column = (y: number): boolean => shows(c, x, y, quiet) || shows(c, x, y, LIME) || shows(c, x, y, LOOK.goal);
      for (let y = 0; y < Math.round(v * per); y++) assert.ok(column(floor - 1 - y), `day ${i + 1} is ${v} minutes high at ${cols} columns`);
      assert.ok(!shows(c, x, floor - 1 - Math.round(v * per), quiet), "and no higher");
      const at = floor - 1 - Math.round((v / 2) * per);
      assert.ok([-1, 0, 1].some((d) => shows(c, x, at + d, LIME)), `the line passes day ${i + 1} at its value`);
      const goalY = floor - 1 - Math.round((i < 4 ? 120 : 60) * per);
      // A dash may skip a square, never three in a row; the line may cross in front.
      assert.ok([-2, -1, 0, 1, 2].some((d) => shows(c, x + d, goalY, LOOK.goal)) || [-1, 0, 1].some((d) => shows(c, x, goalY + d, LIME)), "the goal stands on its own height");
    });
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
  ok("height: columns, the goal's steps and the lines stand at their values, to a square; a line breaks at a missing day");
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
  for (const v of [[1, 1, 1], [1, 2, 3, 4, 5, 6, 7], [999, 1], [1e9, 1, 1], [0, 5, 0], [335, 335, 330], [45, 45, 10, 1]]) {
    const total = v.reduce((a, b) => a + b, 0);
    const d = donutChart({ cols: 90, unit: "count", slices: v.map((value, i) => ({ label: `S${i}`, value, color: HUES[i] })) });
    const said = d.marks.map((m) => m.replace(/^S\d+: [^,]+, (.*)\.$/, "$1"));
    assert.deepEqual(said, v.filter((x) => x > 0).map((x) => amount((x / total) * 100, "percent")), `shares of ${v.join(", ")}`);
    for (const s of said) assert.ok(text(d).includes(s.replace("under ", "<")), `${s} stands in the key`);
  }
  const many = donutChart({ cols: 90, unit: "count", slices: Array.from({ length: 11 }, (_, i) => ({ label: `S${i}`, value: 11 - i, color: HUES[i % 10] })) });
  assert.equal(many.marks.length, LOOK.slices);
  assert.ok(many.marks[LOOK.slices - 1].startsWith("4 others: 10, 15%. S7, S8, S9, S10"), `the smallest are one slice (${many.marks[LOOK.slices - 1]})`);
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
  assert.deepEqual([dim("#ff8000", 0.5), dim("rgb(255 128 0)", 0.5), dim("teal", 0.5)], ["rgb(128 64 0)", "rgb(128 64 0)", "teal"]);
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

console.log("check:charts OK");
