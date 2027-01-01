// Writes pkg/scene/vectors/world.json and world-plots.json: the original's hashes, growth curve, plots, outlines, ground, land's edge and culling over a spread of seeds.
// Usage: node tools/vectors/world.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { BIOMES, groundAt, hash32, LANDMARKS, outlineAt, type Plot, plotAt, plotCount, plotsInRect, PROP_KINDS, rng, SPECIES, TREE_KINDS, worldRadius, worldReach } from "../../../src/world/world.ts";

const SEEDS = [0, 1, 7, 12345, 0xdeadbeef, 0x7fffffff, 0xffffffff];
const dice = rng(4242);
const between = (a: number, b: number): number => a + (b - a) * dice();

/** Every number of a plot in one fixed order, its kinds as their places in the module's lists. The tests lay a plot out the same way. */
const flat = (p: Plot): number[] => [
  p.index, p.x, p.z, p.radius, ...p.outline, p.height, p.tint, BIOMES.indexOf(p.biome), p.landmark === null ? -1 : LANDMARKS.indexOf(p.landmark), p.tufts, p.reach, p.top,
  p.trees.length, ...p.trees.flatMap((t) => [TREE_KINDS.indexOf(t.kind), t.x, t.y, t.z, t.height, t.crown, t.girth, t.yaw, t.lean, t.hue, t.variant, t.reach]),
  p.props.length, ...p.props.flatMap((q) => [PROP_KINDS.indexOf(q.kind), q.x, q.y, q.z, q.size, q.yaw, q.hue, q.variant, q.reach, q.rise]),
  p.flowers.length, ...p.flowers.flatMap((f) => [SPECIES.indexOf(f.species), f.x, f.y, f.z, f.scale, f.tall, f.yaw, f.lean, f.nod, f.hue, f.variant, f.reach]),
];
/** One number that moves when any number of a plot does: each weighed by its place. */
const weighed = (p: Plot): number => flat(p).reduce((sum, v, i) => sum + v * (1 + (i % 31)), 0);

const hashes = [[0, 0], [1, 2], [0xffffffff, 0xffffffff], [0xdeadbeef, 1], [99, 0x80000000], ...Array.from({ length: 40 }, () => [Math.floor(dice() * 4294967296), Math.floor(dice() * 4294967296)])].map(([a, b]) => [a, b, hash32(a, b)]);
const growth = [0, 0.5, 1, 3.999, 4, 5, 60, 100.25, 600, 1234, 6000, 15000, 100000, 1e6, 7.5e8, 1e9, 1e10, 1e12, -5].map((p) => [p, plotCount(p), worldRadius(p)]);

// The first rings, then places spread to the far end of the longest garden.
const indices = [...Array.from({ length: 200 }, (_, i) => i), ...Array.from({ length: 90 }, (_, i) => Math.floor(200 * 1.17 ** i)).filter((i) => i < 2.5e9), 249_999_999, 2_500_000_000];
const plots = SEEDS.map((seed) => ({ seed, weighed: indices.map((i) => weighed(plotAt(seed, i))), at: indices.map((i) => [plotAt(seed, i).x, plotAt(seed, i).z]) }));
const ground = SEEDS.flatMap((seed) => Array.from({ length: 60 }, (_, n) => {
  const wide = [8, 30, 300, 1e5][n % 4];
  const [x, z] = [between(-wide, wide), between(-wide, wide)];
  return [seed, x, z, groundAt(seed, x, z)];
}));
const reach = SEEDS.flatMap((seed) => Array.from({ length: 40 }, (_, n) => {
  const [points, x, z] = [[0, 61, 600, 15000, 1e9][n % 5], between(-50, 50), between(-50, 50)];
  return [seed, points, x, z, worldReach(seed, points, x, z)];
}));
const rects = SEEDS.flatMap((seed) => Array.from({ length: 16 }, (_, n) => {
  const points = [0, 60, 600, 6000][n % 4];
  const wide = worldRadius(points) * 1.3;
  const [x0, z0] = [between(-wide, wide), between(-wide, wide)];
  const rect = [x0, z0, x0 + between(0, 14), z0 + between(0, 14)] as const;
  return { seed, points, rect, found: plotsInRect(seed, points, ...rect).map((p) => p.index) };
}));
const outlines = SEEDS.flatMap((seed) => [0, 1, 17, 400].flatMap((i) => Array.from({ length: 6 }, () => {
  const a = between(-9, 9);
  return [seed, i, a, outlineAt(plotAt(seed, i), a)];
})));

// Whole plots: every landmark and every species somewhere, then a few plain ones.
const whole: { seed: number; flat: number[] }[] = [];
const seen = new Set<string>();
for (const seed of SEEDS) {
  for (let i = 0; i < 9000; i++) {
    const p = plotAt(seed, i);
    const fresh = [i === 0 ? "island" : "", `biome ${p.biome}`, p.landmark ?? "", ...p.trees.map((t) => t.kind), ...p.props.map((q) => `prop ${q.kind}`), ...p.flowers.map((f) => f.species), p.landmark && seed < 9 ? `${p.landmark} ${seed}` : ""].filter((name) => name !== "" && !seen.has(name));
    if (fresh.length === 0 && i !== 19 && i !== 500) continue;
    for (const name of fresh) seen.add(name);
    whole.push({ seed, flat: flat(p) });
  }
}

const out = new URL("../../pkg/scene/vectors/", import.meta.url);
mkdirSync(out, { recursive: true });
writeFileSync(new URL("world.json", out), JSON.stringify({ hashes, growth, indices, plots, ground, reach, rects, outlines }));
writeFileSync(new URL("world-plots.json", out), JSON.stringify(whole));
console.log(`${indices.length} plots x ${SEEDS.length} seeds, ${whole.length} whole, kinds ${seen.size}`);
