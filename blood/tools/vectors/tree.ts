// Writes pkg/scene/vectors/tree.json: the study tree's shape for gardens of every sort, as numbers for a few and as a digest of every number for the rest.
// Run in blood/: node tools/vectors/tree.ts
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { attachShare, boughDirection, boughLength, leafDensity, newestGrowth, type SubjectIn, type TreeShape, treeShape, trunkGirth, trunkHeight } from "../../../src/render/tree.ts";

const SEEDS = [0, 1, 12, 12345, 0xdeadbeef, 0xffffffff];
const DEMO = [900, 720, 420, 260];
const nano = (v: number): number => Number(v.toPrecision(13));
const subjectsOf = (points: number[], leaf = 1): SubjectIn[] => points.map((p, i) => ({ key: `s${i}`, points: p, leaf }));
/** The digest that check-tree.ts pins a shape by. */
const digest = (shape: TreeShape): string => createHash("sha256").update(JSON.stringify(shape, (_, v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v))).digest("hex").slice(0, 16);

type Case = { seed: number; total: number; keys: string[]; points: number[]; leaves: number[]; digest: string; whole: number[]; limbs: number[][]; anchors: number[][]; sprout: number[] };
const cases: Case[] = [];
const add = (seed: number, subjects: SubjectIn[], detail: boolean, total = 0): void => {
  const s = treeShape({ seed, subjects, total });
  cases.push({
    seed, total, keys: subjects.map((x) => x.key), points: subjects.map((x) => x.points), leaves: subjects.map((x) => x.leaf), digest: digest(s),
    whole: [s.height, s.girth, s.wood, s.top, s.reach, s.trunk.length, s.limbs.length].map(nano),
    // A limb by its id, place, length, node count, tip and pad.
    limbs: detail
      ? s.limbs.map((l) => {
          const tip = l.nodes[l.nodes.length - 1];
          return [l.id, l.subject, l.depth, l.len, l.nodes.length, ...tip.p, ...tip.t, tip.r, tip.birth, ...l.pad.c, l.pad.r, l.pad.birth, l.pad.density].map(nano);
        })
      : [],
    anchors: detail ? s.anchors.map((a) => [a.subject, ...a.at, a.birth].map(nano)) : [],
    sprout: s.sprout ? [...s.sprout.c, s.sprout.r, s.sprout.birth, s.sprout.density].map(nano) : [],
  });
};

// The three pinned trees, whole, and first.
for (const seed of [12, 12345, 0xdeadbeef]) add(seed, subjectsOf(DEMO, 0.9), true);
const PINNED = ["6822421eb0ecb3c6", "c163e6fd5ae6a8a6", "1d7a2a9f255c06c0"];
PINNED.forEach((want, i) => {
  if (cases[i].digest !== want) throw new Error(`the pinned tree of seed ${cases[i].seed} has changed`);
});
for (const seed of SEEDS) {
  add(seed, [], true);
  add(seed, subjectsOf([30, 0, 5]), true);
  for (const points of [[1], DEMO, [5000, 0, 12, 300, 300, 77777], [60_000, 6000, 600, 60, 6, 1], Array.from({ length: 24 }, () => 6000), Array.from({ length: 30 }, (_, i) => 7 * i * i)]) add(seed, subjectsOf(points, 0.45), false);
  add(seed, [{ key: "x", points: 500, leaf: 1 }, { key: "x", points: 500, leaf: 0.2 }, { key: "", points: 90, leaf: 7 }, { key: "x", points: 44.5, leaf: -1 }, { key: "Mandarin 中文", points: 130, leaf: 0.5 }], false);
  add(seed, subjectsOf([60]), false, 3000);
  add(seed, subjectsOf([60]), false, 10);
  add(seed, subjectsOf([-5, 1e300, 12]), false);
}
// A subject's life, point by point at first and then in strides, through the knee and the trunk's cap.
for (const p of [2, 3, 5, 9, 17, 33, 34, 47, 48, 49, 50, 65, 129, 257, 513, 1025, 1057, 1100, 2049, 3460, 4097, 8193, 20_000, 59_999]) add(12, subjectsOf([900, p, 420]), false);

const grown: { seed: number; before: number[]; after: number[]; ids: number[] }[] = [];
const grow = (seed: number, before: number[], after: number[]): void => {
  const at = (points: number[]): TreeShape => treeShape({ seed, subjects: subjectsOf(points) });
  grown.push({ seed, before, after, ids: [...newestGrowth(at(before), at(after))].sort((a, b) => a - b) });
};
for (const seed of SEEDS) for (const after of [DEMO, [900, 720, 450, 260], [930, 720, 450, 260], [900, 720, 1920, 260]]) grow(seed, DEMO, after);
for (const p of [60, 300, 900, 5000, 20_000, 60_000]) grow(12, [900, 720, p, 260], [900, 720, p + 1, 260]);

const curve = [0, 0.5, 1, 7, 10, 60, 100, 600, 900, 1056, 1057, 2300, 3460, 10_000, 1e6, 1e9, 1e10, 1e12].map((p) => [p, trunkHeight(p), trunkGirth(p), boughLength(p)].map(nano));
const places: number[][] = [];
for (const n of [1, 2, 3, 4, 5, 9, 24, 30]) for (let i = 0; i < n; i++) places.push([i, n, attachShare(i, n), ...boughDirection(i, n)].map(nano));
const weeks = [[], [0, 0, 0, 0, 0, 0, 0], [60, 60], [30, 0, 0, 0, 0, 0, 600], [30, 0, 0, 0, 0, 0, 0, 600], [0, 45, 0, 0, 30], [0, 0, 50, 0, 0, 0, 10], [0, 0, 0, 240], [7, -3, 1.5], [0, 0, 0, 0, 0, 0, 0, 240], [119.5], [0, 200, 200]].map((minutes) => ({ minutes, leaf: nano(leafDensity(minutes)) }));

const text = JSON.stringify({ cases, grown, curve, places, weeks });
mkdirSync(new URL("../../pkg/scene/vectors/", import.meta.url), { recursive: true });
writeFileSync(new URL("../../pkg/scene/vectors/tree.json", import.meta.url), text);
console.log(`tree.json: ${cases.length} trees, ${grown.length} growths, ${Math.round(text.length / 1024)} KB`);
