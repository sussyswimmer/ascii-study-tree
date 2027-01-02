// Writes pkg/scene/vectors/opening.json: the original opening's frames over gardens of several ages, moments and skips, and the cells of its seed of light.
// Run in blood/: node tools/vectors/opening.ts
import { mkdirSync, writeFileSync } from "node:fs";
import {
  END,
  greetingAt,
  type OpeningFrame,
  type OpeningIn,
  openingAt,
  REPLAY_END,
  seedCells,
  treeSeconds,
  WAKE_END,
  wakeAt,
  wakeReaches,
} from "../../../src/render/opening.ts";

const round = (x: number): number => (Number.isFinite(x) ? Math.round(x * 1e12) / 1e12 : -1);
/** A frame as a row of numbers, -1 where the light has no end. */
const row = (f: OpeningFrame): number[] =>
  [
    f.done ? 1 : 0,
    f.grow,
    f.tree,
    f.wake,
    f.crest,
    f.sky,
    f.seed ? 1 : 0,
    f.seed?.fall ?? 0,
    f.seed?.light ?? 0,
    f.zoom,
    f.yaw,
    f.pitch,
    f.title,
    f.labels,
    f.shell ? 1 : 0,
    f.rail,
    f.top,
    f.composer,
  ].map(round);

const sizes: OpeningIn[] = [
  { height: 0.45, full: 0.12 },
  { height: 0.45, full: 1 },
  { height: 4.4, full: 0.61 },
  { height: 10, full: 0.86 },
  { height: 14, full: 0.9 },
  { height: 0, full: 0 },
];
const moments = [-3, 0, 0.05, 0.1, 0.17, 0.4, 0.79, 0.8, 0.81, 0.86, 1, 1.1, 1.3, 1.7, 2.05, 2.3, 2.5, 2.9, 3.2, 3.31, 3.45, 3.5, 3.63, 3.76, 3.8, 3.9, 4.1, 4.179, 4.18, 4.2, 60];
const frames = [];
for (let s = 0; s < sizes.length; s++) {
  for (const t of moments) frames.push({ size: s, t, skip: -99, replay: false, frame: row(openingAt(t, sizes[s])) });
  for (let t = s * 0.07; t < 4; t += 0.43) frames.push({ size: s, t, skip: -99, replay: true, frame: row(openingAt(t, sizes[s], { replay: true })) });
}
let n = 0;
for (const skip of [-1, 0, 0.05, 0.5, 0.8, 0.9, 1.5, 2.4, 3.4, 3.55, 4, 4.17, 4.5]) {
  for (const after of [-0.3, 0, 0.0001, 0.03, 0.1, 0.17, 0.2, 0.5]) {
    const size = n++ % sizes.length;
    const replay = n % 4 === 0;
    const t = skip + after;
    frames.push({ size, t, skip, replay, frame: row(openingAt(t, sizes[size], { skipAt: skip, replay })) });
  }
}

const seeds = [];
const cells = (fall: number, light: number, footCol: number, footRow: number, cols: number, rows: number): void => {
  const out = seedCells({ fall, light }, footCol, footRow, cols, rows);
  seeds.push({ fall, light, at: [footCol, footRow, cols, rows], cells: out.flatMap((c) => [c.col, c.row, c.glyph.charCodeAt(0), round(c.light)]) });
};
for (const fall of [0, 0.01, 0.1, 0.3, 0.5, 0.7, 0.9, 0.99, 1, 1.5]) cells(fall, 1, 91.4, 47.8, 183, 60);
for (const light of [0, 0.01, 0.02, 0.03, 0.2, 0.6, 1, 1.4]) {
  cells(0.8, light, 91.5, 47.5, 183, 60);
  cells(1, light, 40.2, 20, 80, 24);
}
cells(1, 1, 400, 90, 183, 60);
cells(0.6, 1, -5, 30, 183, 60);
cells(0.6, 1, 0, 59, 183, 60);
cells(1, 1, 0, 0, 183, 60);
cells(1, 1, 182.4, 59.4, 183, 60);
cells(0.6, 1, 1e9, 1e9, 183, 60);

const values = [-1, 0, 0.5, 0.8, 0.8001, 1, 1.35, 2, 3, 3.3, 3.37, 3.4, 5];
const distances = [-2, 0, 1, 2, 5, 5.3, 40, 160, 260];
const heights = [-1, 0, 0.45, 1.6, 4.4, 7.3, 10, 14];
const hours = [-26, -2, 0, 4.99, 5, 11.99, 12, 17.99, 18, 23.99, 24, 31, 100.5];
const curves = {
  times: values,
  wake: values.map((t) => round(wakeAt(t))),
  distances,
  reaches: distances.map(wakeReaches),
  heights,
  seconds: heights.map(treeSeconds),
  hours,
  greetings: hours.map(greetingAt),
  ends: [END, REPLAY_END, WAKE_END],
};

const dir = new URL("../../pkg/scene/vectors/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("opening.json", dir), JSON.stringify({ sizes, frames, seeds, curves }));
