// How much slower this machine is than the one the checks' speed limits were set on. A limit is multiplied by it, so that a slow or busy machine
// still passes and a slower build does not: GitHub's shared Macs take two to five times as long as that machine did, and not the same from one hour
// to the next. Measure it beside the code under test, so that both meet the same load. It never shrinks a limit.
import assert from "node:assert/strict";

/** Milliseconds the yardstick took where the limits were set. */
const YARD = 9;

/** The time a fixed piece of arithmetic takes, which owes nothing to the code under test. */
export function yardstick(): number {
  const t = performance.now();
  const cells = new Float32Array(4096);
  let x = 0;
  for (let i = 0; i < 1_000_000; i++) {
    x += Math.sqrt(i) * Math.sin(i * 0.001);
    cells[i & 4095] = x;
  }
  assert.ok(Number.isFinite(x + cells[7]));
  return performance.now() - t;
}

export const median = (xs: readonly number[]): number => [...xs].sort((a, b) => a - b)[xs.length >> 1];

/** What a limit is multiplied by, from several measurements. */
export const slowness = (yards: readonly number[]): number => Math.max(1, median(yards) / YARD);
