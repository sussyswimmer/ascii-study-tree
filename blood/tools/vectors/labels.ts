// Writes pkg/scene/vectors/labels.json: where the original places branch labels over runs of frames, which label lies under a cell, and the hours text.
// Run in blood/: node tools/vectors/labels.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { type Held, hoursText, labelAt, layout, type Want } from "../../../src/render/labels.ts";

/** A small seeded stream, so the file comes out the same every time. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = rng(11);
const grids: [number, number][] = [[183, 60], [60, 20], [24, 8], [12, 3], [40, 2], [4, 10], [90, 33]];
const runs = [];
for (let n = 0; n < 28; n++) {
  const [cols, rows] = grids[n % grids.length];
  const count = 1 + Math.floor(rand() * 12);
  // Some runs crowd their labels into one corner of the grid, so that plates meet.
  const crowd = n % 3 === 0 ? 0.25 : 1;
  const base: Want[] = Array.from({ length: count }, (_, id) => ({
    id,
    col: rand() * (cols + 14) * crowd - 7 * crowd,
    row: rand() * (rows + 14) * crowd - 7 * crowd,
    cells: 2 + Math.floor(rand() * 11),
    weight: Math.floor(rand() * 4) * 10,
  }));
  const held = new Map<number, Held>();
  const frames = [];
  for (let f = 0; f < 10; f++) {
    // Places drift by less and by more than the hold, and now and then a label is not asked for.
    const drift = f % 4 === 3 ? 2.5 : 0.35;
    for (const w of base) {
      w.col += (rand() - 0.5) * drift;
      w.row += (rand() - 0.5) * drift;
    }
    const wants = base.filter(() => rand() > 0.1).map((w) => ({ ...w }));
    const placed = layout(wants, cols, rows, held);
    const queries: number[] = [];
    for (let q = 0; q < 8; q++) {
      const near = placed.length > 0 && q < 6 ? placed[Math.floor(rand() * placed.length)] : undefined;
      const col = near ? near.col + Math.floor(rand() * (near.cells + 6)) - 3 : Math.floor(rand() * cols);
      const row = near ? near.row + Math.floor(rand() * 5) - 2 : Math.floor(rand() * rows);
      queries.push(col, row, labelAt(placed, col, row) ?? -1);
    }
    frames.push({
      wants: wants.flatMap((w) => [w.id, w.col, w.row, w.cells, w.weight]),
      placed: placed.flatMap((p) => [p.id, p.col, p.row, p.cells]),
      held: [...held.keys()].sort((a, b) => a - b),
      queries,
    });
  }
  runs.push({ cols, rows, frames });
}

const minutes = [-5, 0, 0.4, 1, 59, 59.999, 60, 61, 65, 66, 89.9, 90, 119, 120, 599, 599.99, 600, 601, 659, 660, 6000, 123456.7, 1e9];
for (let m = 0; m < 900; m += 7.3) minutes.push(m);
const hours = { minutes, text: minutes.map(hoursText) };

const dir = new URL("../../pkg/scene/vectors/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("labels.json", dir), JSON.stringify({ runs, hours }));
