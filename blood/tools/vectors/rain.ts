// Writes pkg/scene/vectors/rain.json: the weight of the original's shower over its life, when it is over, and its drops on several grids.
// Run in blood/: node tools/vectors/rain.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { rainAt, showerAt, showerEnd } from "../../../src/render/rain.ts";

const ages = [-1000, -1, 0, 0.5, 1, 750, 1499, 1500, 1501, 7000, 9999, 10000, 10001, 12000, 13999, 14000, 14001, 20000];
for (let ms = 0; ms <= 14_000; ms += 137.7) ages.push(ms);
const weight = { ms: ages, at: ages.map(showerAt) };

const rows = [0, 1, 2, 24, 60, 66, 140, 1000];
const ends = { rows, ms: rows.map(showerEnd) };

const cases = [];
const grids: [number, number][] = [[183, 60], [80, 24], [1, 1], [400, 140], [2, 7], [0, 10], [10, 0]];
const seeds = [0, 1, 7, 5723, 0xdeadbeef, 0xffffffff, 2926543089];
const times = [-5, 0, 100, 900, 1600, 2500.5, 6000, 10500, 13999, 14200, 15000, 16000, 19000, 60000];
for (let g = 0; g < grids.length; g++) {
  const [cols, rowCount] = grids[g];
  for (let k = 0; k < times.length; k++) {
    // The widest grid holds hundreds of drops: a few of its frames are enough.
    if (cols > 200 && k % 3 !== 0) continue;
    const seed = seeds[(g + k) % seeds.length];
    const drops = rainAt(seed, cols, rowCount, times[k]);
    cases.push({ seed, cols, rows: rowCount, ms: times[k], drops: drops.flatMap((d) => [d.id, d.col, d.row]) });
  }
}

const dir = new URL("../../pkg/scene/vectors/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("rain.json", dir), JSON.stringify({ weight, ends, cases }));
