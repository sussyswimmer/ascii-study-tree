// check:rain: the goal rain's contract (spec 2.9, src/render/rain.ts). Pure, so it runs in Node with no browser.
// A shower is the same every time from its seed; it builds up, holds and dies away; drops only ever come in at the top and fall straight down,
// never more than a fall's worth in a frame; the rain stays light; it covers the whole width; and it is over a fall's time after it stops.

import assert from "node:assert/strict";
import { DENSITY, type Drop, FADE_IN, FADE_OUT, FAST, rainAt, showerAt, showerEnd, SHOWER_MS, SLOW } from "../src/render/rain.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const FRAME = 1000 / 30;
const GRIDS: [cols: number, rows: number][] = [
  [183, 60],
  [200, 66],
  [80, 24],
  [400, 140],
  [1, 1],
];

// 1. Weight: none before or after, eased in and out, full between, never above 1.
{
  assert.equal(showerAt(-1), 0, "no rain before the shower");
  assert.equal(showerAt(0), 0, "the shower starts from nothing");
  assert.equal(showerAt(SHOWER_MS), 0, "no new drops once the shower is over");
  assert.equal(showerAt(Number.NaN), 0, "a broken age makes no rain");
  assert.equal(showerAt(FADE_IN), 1, "full weight once built up");
  assert.equal(showerAt(SHOWER_MS - FADE_OUT), 1, "full weight until it dies away");
  let last = 0;
  for (let ms = 0; ms <= FADE_IN; ms += 10) {
    const w = showerAt(ms);
    assert.ok(w >= last && w <= 1, `the shower builds up steadily (${ms} ms)`);
    last = w;
  }
  for (let ms = SHOWER_MS - FADE_OUT; ms < SHOWER_MS; ms += 10) {
    const w = showerAt(ms);
    assert.ok(w <= last && w >= 0, `the shower dies away steadily (${ms} ms)`);
    last = w;
  }
  ok(`weight: none before, built up over ${FADE_IN} ms, full, dying away over the last ${FADE_OUT} ms of ${SHOWER_MS}, none after`);
}

// 2. A shower frame by frame on several grids.
{
  let frames = 0;
  let worstLight = 0;
  for (const [cols, rows] of GRIDS) {
    const seed = cols * 31 + rows;
    let before = new Map<number, Drop>();
    /** Where and when each drop was first seen on its current fall. */
    const fallFrom = new Map<number, { row: number; ms: number }>();
    let fullSum = 0;
    let fullFrames = 0;
    let lastSeen = 0;
    for (let ms = 0; ms < showerEnd(rows) + 500; ms += FRAME) {
      frames++;
      const drops = rainAt(seed, cols, rows, ms);
      assert.deepEqual(rainAt(seed, cols, rows, ms), drops, "the same shower falls the same way");
      const now = new Map<number, Drop>();
      for (const d of drops) {
        assert.ok(Number.isInteger(d.col) && Number.isInteger(d.row) && d.col >= 0 && d.col < cols && d.row >= 0 && d.row < rows, `drops stay on the grid (${cols}x${rows})`);
        assert.ok(!now.has(d.id), "a drop is in one place at a time");
        now.set(d.id, d);
        const was = before.get(d.id);
        if (was && d.row >= was.row) {
          // Still on the same fall: straight down, no faster than the fastest drop.
          assert.equal(d.col, was.col, "a drop falls straight down");
          assert.ok(d.row - was.row <= Math.ceil((FAST * FRAME) / 1000), `a drop falls at most ${FAST} rows a second`);
          // Over its whole fall a drop keeps between SLOW and FAST rows a second, give or take the cell it was rounded into at each end.
          const from = fallFrom.get(d.id);
          assert.ok(from, "a falling drop was seen coming in");
          const sec = (ms - from.ms) / 1000;
          assert.ok(d.row - from.row <= FAST * sec + 1 && d.row - from.row >= SLOW * sec - 1, `a drop falls ${SLOW} to ${FAST} rows a second (${d.row - from.row} rows in ${sec.toFixed(2)} s)`);
        } else {
          fallFrom.set(d.id, { row: d.row, ms });
          // A new fall comes in at the top. With fewer than a frame's rows of grid, a fall can begin and end between two frames.
          assert.ok(d.row <= Math.ceil((FAST * FRAME) / 1000), `a drop comes in at the top, not mid-air (row ${d.row} at ${ms.toFixed(0)} ms on ${cols}x${rows})`);
        }
      }
      if (drops.length > 0) lastSeen = ms;
      if (ms > SHOWER_MS) assert.ok(drops.every((d) => before.has(d.id)), "no drop begins after the shower is over");
      if (cols * rows >= 1000) worstLight = Math.max(worstLight, drops.length / (cols * rows));
      // Full weight on screen: every drop in view began its fall after the shower was built up.
      if (ms > FADE_IN + ((rows + 2) / SLOW) * 1000 && ms < SHOWER_MS - FADE_OUT) {
        fullSum += drops.length;
        fullFrames++;
      }
      before = now;
    }
    assert.equal(rainAt(seed, cols, rows, showerEnd(rows)).length, 0, "the rain is over by showerEnd");
    assert.ok(lastSeen > SHOWER_MS - FADE_OUT, "drops fall until the shower dies away");
    if (cols * rows >= 1000) {
      assert.ok(fullFrames >= 30, `the shower holds full weight for a second or more on ${cols}x${rows} (${fullFrames} frames)`);
      const mean = fullSum / fullFrames / (cols * rows);
      assert.ok(mean > DENSITY * 0.8 && mean < DENSITY * 1.2, `at full weight about ${DENSITY.toFixed(4)} of the cells hold a drop (${mean.toFixed(4)} on ${cols}x${rows})`);
    }
  }
  assert.ok(worstLight < DENSITY * 2.5, `the rain stays light (at most ${worstLight.toFixed(4)} of the cells in a frame)`);
  // Over many showers every column gets its share: no column is left dry or drenched. One light shower leaves some dry, as rain does.
  const cols = 183;
  const falls = new Uint32Array(cols);
  for (let seed = 0; seed < 40; seed++) {
    for (let ms = 0; ms < showerEnd(60); ms += 250) for (const d of rainAt(seed, cols, 60, ms)) falls[d.col]++;
  }
  const mean = falls.reduce((a, b) => a + b, 0) / cols;
  const [least, most] = [Math.min(...falls), Math.max(...falls)];
  assert.ok(least > mean * 0.6 && most < mean * 1.5, `over 40 showers every column gets its share (${least} to ${most}, mean ${mean.toFixed(0)})`);
  assert.equal(rainAt(1, 0, 60, 5000).length, 0, "no grid, no rain");
  assert.equal(rainAt(1, 100, 60, Number.NaN).length, 0, "a broken age makes no rain");
  assert.notDeepEqual(rainAt(1, 183, 60, 6000), rainAt(2, 183, 60, 6000), "each shower falls its own way");
  ok(
    `drops over ${frames} frames on ${GRIDS.length} grids: the same every time, on the grid, straight down at up to ${FAST} rows a second, in at the top and never mid-air, ` +
      `about ${DENSITY.toFixed(4)} of the cells at full weight and at most ${worstLight.toFixed(4)}, every column its share over 40 showers, none begun after ${SHOWER_MS} ms and all gone by showerEnd`,
  );
}

// 3. Speed: the drops of a frame on a big grid cost next to nothing.
{
  const t = performance.now();
  for (let i = 0; i < 200; i++) rainAt(i, 400, 140, 6000);
  const each = (performance.now() - t) / 200;
  assert.ok(each < 1, `a frame's drops on a 400x140 grid take ${each.toFixed(3)} ms, over 1`);
  ok(`speed: a frame's drops on a 400x140 grid in ${each.toFixed(3)} ms`);
}

console.log("check:rain OK");
