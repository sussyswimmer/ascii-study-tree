// Asserts the seeded world generator's contract: determinism, append-only growth, a pinned land per seed, seed variety, culling, growth curve, speed, where things may stand, unbroken rolling ground, the land's edge, and the ecosystem (regions, trees, small things, landmarks, few flowers, honest bounds).
// Usage: node scripts/check-world.ts
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  BIOMES,
  FLOOR,
  GROUND_TOP,
  groundAt,
  hash32,
  HEAD_ROOM,
  ISLAND_RADIUS,
  JITTER,
  LANDMARKS,
  MAX_POINTS,
  outlineAt,
  plotAt,
  plotCount,
  plotsInRect,
  PROP_KINDS,
  REACH_MAX,
  rng,
  SPACING,
  SPECIES,
  TOP_MAX,
  TREE_KINDS,
  TREE_MAX,
  TREE_SLOPE,
  worldRadius,
  worldReach,
  type Plot,
} from "../src/world/world.ts";

const SEEDS = [0, 1, 12345, 0xdeadbeef, 0x7fffffff, 0xffffffff];
const ids = (ps: Plot[]): number[] => ps.map((p) => p.index);
// Written apart from the module on purpose, so the culling test does not check the code against itself.
const touches = (p: Plot, x0: number, z0: number, x1: number, z1: number): boolean => {
  const cx = Math.min(Math.max(p.x, x0), x1);
  const cz = Math.min(Math.max(p.z, z0), z1);
  return Math.hypot(p.x - cx, p.z - cz) <= p.radius;
};
const allPlots = (seed: number, points: number): Plot[] => Array.from({ length: plotCount(points) }, (_, i) => plotAt(seed, i));
const ok = (name: string): void => console.log(`  ok  ${name}`);
/** Every number anywhere inside a value, so "nothing is NaN" covers fields added later too. */
const numbers = (value: unknown): number[] => (typeof value === "number" ? [value] : value !== null && typeof value === "object" ? Object.values(value).flatMap(numbers) : []);
/** Whether a plot's ground covers a place. */
const covers = (p: Plot, x: number, z: number): boolean => Math.hypot(x - p.x, z - p.z) <= outlineAt(p, Math.atan2(x - p.x, z - p.z));
/** What stands on a plot, as text: two plots with the same text hold the same things. */
const holds = (p: Plot): string => [p.biome, p.landmark, p.trees.map((t) => t.kind), p.props.map((q) => q.kind), p.flowers.map((f) => f.species)].join("|");

// 1. Determinism.
for (const s of SEEDS) {
  for (let i = 0; i < 300; i++) assert.deepEqual(plotAt(s, i), plotAt(s, i));
  for (const big of [12_345_678, 249_999_999]) assert.deepEqual(plotAt(s, big), plotAt(s, big));
  assert.deepEqual(plotsInRect(s, 6000, -40, -30, 25, 50), plotsInRect(s, 6000, -40, -30, 25, 50));
}
ok("determinism");

// 2. Append-only: growing keeps every existing plot exactly as it was.
for (const s of SEEDS) {
  for (const [p1, p2] of [[0, 60], [60, 600], [600, 6000], [6000, 15000]]) {
    const R = worldRadius(p1) + 10;
    const before = plotsInRect(s, p1, -R, -R, R, R);
    const after = plotsInRect(s, p2, -R, -R, R, R).filter((p) => p.index < plotCount(p1));
    assert.equal(before.length, plotCount(p1), `all ${plotCount(p1)} plots inside radius ${R}`);
    assert.deepEqual(after, before);
  }
}
ok("append-only");

// 2b. The land of a seed is pinned. Once a garden's seed is stored (P2), a change here moves a user's garden, so it has to be meant.
// Flowers are left out while their look is still being worked on.
const PINNED: [seed: number, land: number][] = [
  [0, 0x1691de73],
  [12345, 0xfbb3a544],
  [0xdeadbeef, 0xa82d4ed3],
];
for (const [s, want] of PINNED) {
  let land = s >>> 0;
  /** Folds a number in at four decimal places, so a last-bit difference between machines does not show. */
  const fold = (v: number): void => {
    land = hash32(land, Math.round(v * 1e4) | 0);
  };
  for (const p of allPlots(s, 6000)) {
    for (const v of [p.x, p.z, p.radius, p.height, p.tint, p.tufts, p.reach, BIOMES.indexOf(p.biome), p.landmark === null ? -1 : LANDMARKS.indexOf(p.landmark), ...p.outline]) fold(v);
    for (const t of p.trees) for (const v of [TREE_KINDS.indexOf(t.kind), t.x, t.y, t.z, t.height, t.crown, t.girth, t.yaw, t.lean, t.hue, t.variant, t.reach]) fold(v);
    for (const q of p.props) for (const v of [PROP_KINDS.indexOf(q.kind), q.x, q.y, q.z, q.size, q.yaw, q.hue, q.variant, q.reach, q.rise]) fold(v);
  }
  assert.equal(land, want, `seed ${s}: the land moved (now 0x${land.toString(16)}). Plot places, ground, country, trees or small things differ from the pinned garden. If that is meant, update PINNED and say so in the commit`);
}
ok("the land of a seed is pinned: plot places, ground, country, trees and small things (1501 plots x 3 seeds)");

// 3. Different seeds give different gardens.
for (const [a, b] of [[1, 2], [12345, 54321], [0xdeadbeef, 0xfeedface]]) {
  let differ = 0;
  for (let i = 0; i < 200; i++) {
    const pa = plotAt(a, i);
    const pb = plotAt(b, i);
    const moved = Math.hypot(pa.x - pb.x, pa.z - pb.z) > 1e-6;
    // Most ground holds no flowers now, so a plot differs by its place and by anything it holds or how its ground lies.
    if (moved && (holds(pa) !== holds(pb) || pa.tint !== pb.tint || pa.tufts !== pb.tufts)) differ++;
  }
  assert.ok(differ >= 180, `seeds ${a} and ${b}: only ${differ}/200 plots differ`);
  // The country itself is laid out differently, not just nudged: plot for plot, the regions disagree.
  let other = 0;
  for (let i = 1; i <= 3000; i++) if (plotAt(a, i).biome !== plotAt(b, i).biome) other++;
  assert.ok(other >= 1200, `seeds ${a} and ${b}: only ${other}/3000 plots lie in different country`);
}
ok("different seeds differ (>= 90% of the first 200 plots, and >= 40% of 3000 plots lie in different country)");

// 4. plotsInRect equals a brute-force filter.
const r = rng(99);
for (const points of [60, 600, 6000]) {
  for (const s of SEEDS) {
    const every = allPlots(s, points);
    const W = worldRadius(points) * 1.3;
    for (let n = 0; n < 30; n++) {
      const x0 = (r() * 2 - 1) * W;
      const z0 = (r() * 2 - 1) * W;
      const x1 = x0 + r() * W * 0.8;
      const z1 = z0 + r() * W * 0.8;
      const want = every.filter((p) => touches(p, x0, z0, x1, z1));
      assert.deepEqual(plotsInRect(s, points, x0, z0, x1, z1), want, `rect ${n} at ${points} points`);
    }
  }
}
// Far plots round-trip: a tiny rect on any plot's centre finds that plot.
for (const s of SEEDS) {
  for (let n = 0; n < 200; n++) {
    const i = 1 + Math.floor(r() * (plotCount(1e9) - 1));
    const p = plotAt(s, i);
    assert.ok(ids(plotsInRect(s, 1e9, p.x - 0.01, p.z - 0.01, p.x + 0.01, p.z + 0.01)).includes(i), `index ${i} round-trips`);
  }
}
ok("plotsInRect matches brute force (30 rects x 3 point counts x 6 seeds) and round-trips up to 1e9 points");

// 5. Unbounded and monotonic.
for (let p = 0; p < 5000; p++) {
  assert.ok(worldRadius(p + 1) > worldRadius(p), `worldRadius grows at ${p}`);
  assert.ok(plotCount(p + 4) > plotCount(p), `plotCount grows at ${p}`);
}
for (let p = 5000; p < 1e9; p *= 1.5) {
  assert.ok(worldRadius(p * 1.5) > worldRadius(p));
  assert.ok(plotCount(p * 1.5) > plotCount(p));
}
assert.ok(Number.isFinite(plotCount(1e9)) && plotCount(1e9) === 250_000_001);
assert.ok(Number.isFinite(worldRadius(1e9)));
for (const s of SEEDS) {
  const last = plotAt(s, plotCount(1e9) - 1);
  assert.ok(numbers(last).every(Number.isFinite));
}
ok("worldRadius and plotCount strictly grow, finite at 1e9");

// 6. Speed: a 60 x 40 rect at a million points. As in check:tree, the limit stretches by how much longer this machine takes over a yardstick, a fixed
// piece of arithmetic that owes nothing to the code under test, and it never shrinks: GitHub's shared Macs run the same code at 6.4 ms one hour and
// under 5 the next. The yardstick runs beside each measurement, so both meet the same load.
const S = 0xc0ffee;
/** Milliseconds the yardstick takes where the limit was set (the same one as in check:tree). */
const YARD = 9;
const yardstick = (): number => {
  const t = performance.now();
  const cells = new Float32Array(4096);
  let x = 0;
  for (let i = 0; i < 1_000_000; i++) {
    x += Math.sqrt(i) * Math.sin(i * 0.001);
    cells[i & 4095] = x;
  }
  assert.ok(Number.isFinite(x + cells[7]));
  return performance.now() - t;
};
const runs: number[] = [];
const yards: number[] = [];
const cx = worldRadius(1e6) * 0.5;
for (let n = 0; n < 25; n++) {
  const yard = yardstick();
  const t0 = performance.now();
  const got = plotsInRect(S, 1e6, cx, -20, cx + 60, 20);
  const dt = performance.now() - t0;
  assert.ok(got.length > 100);
  if (n < 5) continue; // the first runs are warm-up for the JIT
  runs.push(dt);
  yards.push(yard);
}
const middle = (xs: number[]): number => [...xs].sort((p, q) => p - q)[xs.length >> 1];
const median = middle(runs);
const limit = 5 * Math.max(1, middle(yards) / YARD);
assert.ok(median < limit, `median ${median.toFixed(2)} ms, over ${limit.toFixed(2)} (yardstick ${middle(yards).toFixed(1)} ms)`);
ok(`plotsInRect 60 x 40 at 1e6 points: median ${median.toFixed(2)} ms over 20 runs; limit ${limit.toFixed(2)} ms (yardstick ${middle(yards).toFixed(1)} ms)`);

// 7. Everything stands on its own plot's ground, off the island, and clear of its neighbours' things.
for (const s of SEEDS) {
  const plots = [...allPlots(s, 2000), ...[1e5, 3e7, 249_999_000].map((i) => plotAt(s, i))];
  for (const p of plots) {
    assert.ok(p.outline.every((o) => o > 0 && o <= p.radius + 1e-9));
    const least = Math.min(...p.outline);
    for (const f of p.flowers) {
      assert.ok(Math.hypot(f.x - p.x, f.z - p.z) + f.reach <= least + 1e-9, `plot ${p.index} flower crosses outline`);
      assert.ok(Math.hypot(f.x, f.z) - f.reach > ISLAND_RADIUS, `plot ${p.index} flower on the island`);
    }
    for (const t of p.trees) {
      assert.ok(Math.hypot(t.x - p.x, t.z - p.z) + t.girth <= least, `plot ${p.index} tree stands off its ground`);
      assert.ok(Math.hypot(t.x, t.z) - t.reach > ISLAND_RADIUS, `plot ${p.index} tree reaches over the island`);
    }
    for (const q of p.props) {
      assert.ok(Math.hypot(q.x - p.x, q.z - p.z) <= least, `plot ${p.index} ${q.kind} lies off its ground`);
      assert.ok(Math.hypot(q.x, q.z) - q.reach > ISLAND_RADIUS, `plot ${p.index} ${q.kind} reaches over the island`);
    }
  }
  const near = plots.slice(0, 501);
  const flowers = near.flatMap((p) => p.flowers.map((f) => ({ f, i: p.index })));
  for (let a = 0; a < flowers.length; a++) {
    for (let b = a + 1; b < flowers.length; b++) {
      const A = flowers[a];
      const B = flowers[b];
      if (A.i !== B.i) assert.ok(Math.hypot(A.f.x - B.f.x, A.f.z - B.f.z) >= A.f.reach + B.f.reach, `plots ${A.i} and ${B.i} flowers overlap`);
    }
  }
  // Trunks never share a spot, on one plot or across two. A trunk's foot spreads to 1.7 of its girth (garden.ts root lobes).
  const trees = near.flatMap((p) => p.trees);
  for (let a = 0; a < trees.length; a++) {
    for (let b = a + 1; b < trees.length; b++) {
      assert.ok(Math.hypot(trees[a].x - trees[b].x, trees[a].z - trees[b].z) >= 1.7 * (trees[a].girth + trees[b].girth), `two trunks overlap near ${trees[a].x.toFixed(1)} ${trees[a].z.toFixed(1)}`);
    }
  }
  // No stem or small thing grows out of a trunk on its own plot.
  for (const p of near) {
    for (const t of p.trees) {
      for (const at of [...p.flowers, ...p.props]) assert.ok(Math.hypot(at.x - t.x, at.z - t.z) >= 1.7 * t.girth, `plot ${p.index}: something grows inside a trunk`);
    }
  }
}
ok("flowers, trees and small things stand on their own ground, off the island, and no two trunks or two plots' flowers overlap");

// 8. Unbroken ground: once its rings are full, no bare spot shows between the island's rim and the land around it, or anywhere further out.
const spots = rng(808);
for (const s of SEEDS) {
  const near = plotsInRect(s, 600, -13, -13, 13, 13).filter((p) => p.index > 0);
  // The island's rim dips to 0.935 of its radius at its lowest (garden.ts island), so the land must reach that far in.
  for (let a = 0; a < 360; a++) {
    for (let d = ISLAND_RADIUS * 0.935; d < 10; d += 0.1) {
      const x = d * Math.sin((a * Math.PI) / 180);
      const z = d * Math.cos((a * Math.PI) / 180);
      assert.ok(near.some((p) => covers(p, x, z)), `seed ${s}: bare ground at angle ${a}, distance ${d.toFixed(1)}`);
    }
  }
  // First-ring plots lie under the rim, so their stretched side never covers the island's turf.
  for (const p of near) if (Math.hypot(p.x, p.z) < 3.2 * SPACING) assert.ok(p.height < -0.5, `plot ${p.index} stands above the island's rim`);
  // Plots are nudged far off the lattice now, so the rest of the land is probed too: any place inside the finished rings has ground under it.
  for (const points of [600, 6000, 15000]) {
    // The finished rings are a hexagon whose sides lie at 0.866 of the radius.
    const inside = worldRadius(points) * 0.866 - 0.01;
    for (let n = 0; n < 3000; n++) {
      const a = spots() * Math.PI * 2;
      const d = ISLAND_RADIUS + (inside - ISLAND_RADIUS) * Math.sqrt(spots());
      const x = d * Math.sin(a);
      const z = d * Math.cos(a);
      assert.ok(plotsInRect(s, points, x, z, x, z).some((p) => covers(p, x, z)), `seed ${s}: bare ground at ${x.toFixed(2)} ${z.toFixed(2)}, ${points} points`);
    }
  }
  // The land is one rolling surface: within its bounds everywhere, flat by the island, and gentle (no step or cliff between close places).
  let low = Infinity;
  let high = -Infinity;
  for (let n = 0; n < 4000; n++) {
    const x = (spots() * 2 - 1) * 200;
    const z = (spots() * 2 - 1) * 200;
    const y = groundAt(s, x, z);
    const a = spots() * Math.PI * 2;
    const step = groundAt(s, x + 0.5 * Math.sin(a), z + 0.5 * Math.cos(a));
    assert.ok(Number.isFinite(y) && y <= GROUND_TOP && y >= FLOOR + 0.9, `seed ${s}: ground at ${y} leaves its bounds`);
    assert.ok(Math.abs(step - y) < 0.15, `seed ${s}: ground steps ${Math.abs(step - y).toFixed(2)} in half a unit at ${x.toFixed(1)} ${z.toFixed(1)}`);
    if (Math.hypot(x, z) < 9) assert.ok(y < -0.5, `seed ${s}: ground by the island rises to ${y}`);
    low = Math.min(low, y);
    high = Math.max(high, y);
  }
  assert.ok(high - low > 0.3 && high - low <= 1.1 + 1e-9, `seed ${s}: hills span ${(high - low).toFixed(2)}`);
}
ok("ground is unbroken from the island's rim outward (probed to 15000 points), the first ring lies under the rim, and the land rolls gently by 0.3 to 1.1 units");

// 9. worldReach follows the land's six-sided edge: there is land at every point of it, and no plot lies further beyond it than the ring being filled.
for (const s of SEEDS) {
  for (const points of [600, 15000]) {
    const every = allPlots(s, points);
    for (const p of every) assert.ok(Math.hypot(p.x, p.z) <= worldReach(s, points, p.x, p.z) + SPACING + JITTER + 0.05, `seed ${s}: plot ${p.index} lies beyond the edge`);
    for (let a = 0; a < 360; a++) {
      const dx = Math.sin((a * Math.PI) / 180);
      const dz = Math.cos((a * Math.PI) / 180);
      const d = worldReach(s, points, dx, dz);
      assert.ok(d <= worldRadius(points) + 1e-9 && d >= worldRadius(points) * 0.866, `seed ${s}: reach ${d} at angle ${a}`);
      // The reach eases through the ring being filled, so the test is a plot nearby, not ground exactly there. Plots are nudged 0.4 further than when 1.2 spacings was set.
      assert.ok(every.some((p) => Math.hypot(p.x - dx * d, p.z - dz * d) < SPACING * 1.2 + JITTER - 0.3), `seed ${s}: no land at the edge, angle ${a}, ${points} points`);
    }
  }
}
ok("worldReach traces the six-sided edge of the land (360 directions x 2 point counts x 6 seeds)");

// 10. Seeded randomness only.
const dir = "src";
for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
  if (/\.(ts|tsx|js|mjs)$/.test(name)) assert.ok(!readFileSync(join(dir, name), "utf8").includes("Math.random"), `${name} calls Math.random`);
}
ok("no Math.random anywhere in src");

// 11. A huge points value stops at MAX_POINTS instead of freezing the page (?points=1e100).
assert.equal(plotCount(1e100), plotCount(MAX_POINTS));
assert.equal(worldRadius(1e100), worldRadius(MAX_POINTS));
assert.ok([NaN, -5, -Infinity].every((p) => plotCount(p) === 1 && worldRadius(p) === worldRadius(0)));
for (const s of SEEDS) {
  const t0 = performance.now();
  const huge = plotsInRect(s, 1e100, -20, -20, 20, 20);
  const dt = performance.now() - t0;
  assert.ok(dt < 1000, `seed ${s}: plotsInRect at 1e100 points took ${dt.toFixed(0)} ms`);
  assert.deepEqual(huge, plotsInRect(s, MAX_POINTS, -20, -20, 20, 20));
  // The cap must leave every plot a valid, distinct index: the last one is still buildable.
  assert.equal(plotAt(s, plotCount(MAX_POINTS) - 1).index, plotCount(MAX_POINTS) - 1);
}
ok("points above MAX_POINTS are capped: plotCount, worldRadius and plotsInRect at 1e100 match the cap, in under 1000 ms, and the last plot builds");

// 12. The ecosystem. Regions, not dice: neighbours mostly agree, every kind of country, tree, small thing and landmark turns up, trees range from saplings to giants, and flowers are few.
const table: string[] = [];
for (const s of SEEDS) {
  const plots = allPlots(s, 15000).slice(1);
  const n = plots.length;
  const share = (count: number): string => `${((count / n) * 100).toFixed(0)}%`;
  const of = <T,>(kinds: readonly T[], count: (kind: T) => number): Map<T, number> => new Map(kinds.map((kind) => [kind, count(kind)]));
  const biomes = of(BIOMES, (b) => plots.filter((p) => p.biome === b).length);
  const trees = plots.flatMap((p) => p.trees);
  const props = plots.flatMap((p) => p.props);
  const flowers = plots.flatMap((p) => p.flowers);
  for (const [b, count] of biomes) assert.ok(count >= n * 0.02, `seed ${s}: only ${count} plots of ${b}`);
  for (const [kind, count] of of(TREE_KINDS, (k) => trees.filter((t) => t.kind === k).length)) assert.ok(count >= 20, `seed ${s}: only ${count} ${kind} trees`);
  for (const [kind, count] of of(PROP_KINDS, (k) => props.filter((q) => q.kind === k).length)) assert.ok(count >= 20, `seed ${s}: only ${count} of ${kind}`);
  for (const [mark, count] of of(LANDMARKS, (m) => plots.filter((p) => p.landmark === m).length)) assert.ok(count >= 3 && count <= n * 0.02, `seed ${s}: ${count} landmarks of ${mark}`);
  for (const sp of SPECIES) assert.ok(flowers.some((f) => f.species === sp), `seed ${s}: no ${sp}`);

  // Nothing is NaN, and every field keeps its range.
  for (const p of plots) {
    assert.ok(numbers(p).every(Number.isFinite), `seed ${s}: plot ${p.index} holds a number that is not finite`);
    assert.ok(BIOMES.includes(p.biome) && (p.landmark === null || LANDMARKS.includes(p.landmark)) && p.tint >= -1 && p.tint <= 1 && p.tufts >= 0);
    assert.ok(Math.abs(p.height - groundAt(s, p.x, p.z)) < 1e-9, `seed ${s}: plot ${p.index} height is not the land's`);
    // Honest bounds for culling: the ground and every thing on the plot lie inside its reach and under its top.
    assert.ok(p.reach >= p.radius && p.reach <= REACH_MAX && p.top >= GROUND_TOP && p.top <= TOP_MAX, `seed ${s}: plot ${p.index} bounds ${p.reach} ${p.top}`);
    for (const t of p.trees) {
      assert.ok(TREE_KINDS.includes(t.kind) && t.height > 0.5 && t.crown > 0 && t.girth > 0 && t.lean >= 0 && t.lean < 0.3 && t.variant >= 0 && t.variant <= 255 && Number.isInteger(t.variant));
      assert.ok(t.reach >= t.crown + t.height * Math.sin(t.lean), `seed ${s}: plot ${p.index} tree reach leaves out its lean`);
      assert.ok(Math.hypot(t.x - p.x, t.z - p.z) + t.reach <= p.reach + 1e-9 && t.y + t.height <= p.top + 1e-9, `seed ${s}: plot ${p.index} tree leaves the plot's bounds`);
      assert.ok(Math.abs(t.y - groundAt(s, t.x, t.z)) < 0.1, `seed ${s}: plot ${p.index} tree floats`);
      // No scenery tree outgrows the study tree: height is capped by distance from it (half a spacing is the room a tree has inside its plot).
      assert.ok(t.height <= TREE_MAX && t.height <= TREE_SLOPE * (Math.hypot(t.x, t.z) + SPACING / 2), `seed ${s}: plot ${p.index} tree of ${t.height.toFixed(1)} too tall for its place`);
      if (t.height > 7.2) assert.equal(p.landmark, "giant");
    }
    for (const q of p.props) {
      assert.ok(PROP_KINDS.includes(q.kind) && q.size > 0 && q.reach > 0 && q.rise > 0 && Number.isInteger(q.variant) && q.variant >= 0 && q.variant <= 255);
      assert.ok(Math.hypot(q.x - p.x, q.z - p.z) + q.reach <= p.reach + 1e-9 && q.y + q.rise <= p.top + 1e-9, `seed ${s}: plot ${p.index} ${q.kind} leaves the plot's bounds`);
      assert.ok(Math.abs(q.y - groundAt(s, q.x, q.z)) < 0.1, `seed ${s}: plot ${p.index} ${q.kind} floats`);
      if (q.kind === "menhir") assert.equal(p.landmark, "stones");
    }
    for (const f of p.flowers) {
      assert.ok(Math.hypot(f.x - p.x, f.z - p.z) + f.reach <= p.reach + 1e-9 && f.y + f.tall + f.scale * HEAD_ROOM <= p.top + 1e-9, `seed ${s}: plot ${p.index} flower leaves the plot's bounds`);
      assert.ok(Math.abs(f.y - groundAt(s, f.x, f.z)) < 0.1, `seed ${s}: plot ${p.index} flower floats`);
      // One species per drift or stand.
      assert.equal(f.species, p.flowers[0].species);
    }
    if (p.landmark === "giant") assert.ok(p.trees.length === 1 && p.trees[0].height > 6.9, `seed ${s}: plot ${p.index} giant is not one`);
    if (p.landmark === "stones") assert.ok(p.props.filter((q) => q.kind === "menhir").length >= 5 && p.trees.length === 0);
    if (p.landmark === "fairy") assert.ok(p.props.filter((q) => q.kind === "mushroom").length >= 7 && p.trees.length === 0);
    if (p.landmark === "log") assert.ok(p.props[0].kind === "log" && p.props[0].size > 1);
  }

  // Trees: plenty of them, in woods rather than sprinkled, from saplings to old giants.
  const heights = trees.map((t) => t.height).sort((a, b) => a - b);
  const perBiome = of(BIOMES, (b) => plots.filter((p) => p.biome === b).reduce((sum, p) => sum + p.trees.length, 0) / Math.max(1, biomes.get(b) ?? 0));
  assert.ok(trees.length >= n * 0.45, `seed ${s}: only ${(trees.length / n).toFixed(2)} trees a plot`);
  assert.ok((perBiome.get("woodland") ?? 0) > 1.4 && (perBiome.get("meadow") ?? 0) < 0.2 && (perBiome.get("clearing") ?? 0) < 0.05, `seed ${s}: trees are not gathered in woods`);
  assert.ok(heights[0] < 1.2 && heights[heights.length >> 1] > 2 && heights[heights.length >> 1] < 4.5 && heights[Math.floor(heights.length * 0.95)] > 5.5 && heights[heights.length - 1] > 7.5, `seed ${s}: tree heights do not range`);
  // The rings by the island stay low and open, so the study tree is the hero of the home view.
  for (const t of trees) assert.ok(Math.hypot(t.x, t.z) > 7.5 && (Math.hypot(t.x, t.z) > 15 || t.height < 3.3), `seed ${s}: a tree of ${t.height.toFixed(1)} crowds the island`);

  // Flowers: about 3.5 a plot before (2 to 5 on every plot), now under a seventh of that, on few plots.
  const flowered = plots.filter((p) => p.flowers.length > 0).length;
  assert.ok(flowers.length / n < 0.5 && flowers.length / n > 0.1, `seed ${s}: ${(flowers.length / n).toFixed(2)} flowers a plot`);
  assert.ok(flowered / n < 0.25, `seed ${s}: flowers on ${share(flowered)} of plots`);

  // Regions: a plot's neighbours share its country far more often than dice would make them.
  let pairs = 0;
  let same = 0;
  for (let i = 0; i < 1500; i++) {
    for (let j = i + 1; j < 1500; j++) {
      if (Math.hypot(plots[i].x - plots[j].x, plots[i].z - plots[j].z) > SPACING * 1.3) continue;
      pairs++;
      if (plots[i].biome === plots[j].biome) same++;
    }
  }
  const dice = [...biomes.values()].reduce((sum, count) => sum + (count / n) ** 2, 0);
  assert.ok(pairs > 3000 && same / pairs > dice + 0.3, `seed ${s}: neighbours agree ${(same / pairs).toFixed(2)}, dice would give ${dice.toFixed(2)}`);
  // The lattice is broken: plots vary in size, and neighbours sit at uneven distances.
  const radii = plots.map((p) => p.radius).sort((a, b) => a - b);
  assert.ok(radii[radii.length - 1] / radii[0] > 1.5, `seed ${s}: plots are all one size`);

  table.push(
    `  ${String(s).padStart(10)}  ${BIOMES.map((b) => `${share(biomes.get(b) ?? 0).padStart(4)} ${(perBiome.get(b) ?? 0).toFixed(2)}`).join("  ")}   ${(trees.length / n).toFixed(2)}   ${(props.length / n).toFixed(2)}   ${(flowers.length / n).toFixed(2)} on ${share(flowered).padStart(3)}   ` +
      `${heights[0].toFixed(1)} ${heights[heights.length >> 1].toFixed(1)} ${heights[heights.length - 1].toFixed(1)}   ${(same / pairs).toFixed(2)} vs ${dice.toFixed(2)}`,
  );
}
ok("ecosystem over 3750 plots x 6 seeds: 6 kinds of country in regions, 5 trees, 11 small things, 4 landmarks, 11 flowers; sizes range; bounds hold; nothing NaN");
console.log(`\n  the country at 15000 points: share of plots and trees a plot, for ${BIOMES.join(", ")}`);
console.log("        seed  " + BIOMES.map((b) => b.padEnd(9)).join("  ") + "  trees  things  flowers a plot   tree heights    neighbours agree vs dice");
for (const row of table) console.log(row);

console.log("\n  points   plotCount  worldRadius");
for (const p of [0, 60, 600, 6000, 15000, 100000]) console.log(`  ${String(p).padStart(6)}  ${String(plotCount(p)).padStart(9)}  ${worldRadius(p).toFixed(2).padStart(11)}`);
console.log("\ncheck:world OK");
