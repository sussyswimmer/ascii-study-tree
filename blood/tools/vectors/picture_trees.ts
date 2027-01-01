// Writes pkg/scene/vectors/picture-trees.json: one study tree kept through many changes (study, new subjects, reorders, new colours, leaves thinning, another
// seed), with the shape of each step and sums over each of its parts, so the mesh and what is rebuilt are held far past the three pinned gardens.
// Usage: node tools/vectors/picture_trees.ts
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(name, context, next) {
    try {
      return next(name, context);
    } catch (e) {
      if (name.startsWith(".")) return next(`${name}.ts`, context);
      throw e;
    }
  },
});
// biome-ignore lint/suspicious/noExplicitAny: read for its numbers alone.
type Any = any;
const { TreeMeshes, PALETTE, TONES }: Any = await import("../../../src/render/garden.ts");
const { treeShape, newestGrowth }: Any = await import("../../../src/render/tree.ts");
const { rng }: Any = await import("../../../src/world/world.ts");

const r = rng(20260101);
const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)];
const COLOURS = ["#a63a2b", "#2F4A8A", "#1f6b52", "#855510", "#808080", "#000000", "#ffffff"];
const POINTS = [0, 1, 7, 10, 40, 49, 50, 130, 600, 2000, 3480, 6000, 40000, 10_000_000];
const LEAF = [0, 0.05, 0.35, 0.7, 1];

const meshes = new TreeMeshes();
const steps: Any[] = [];
let subjects: [string, number, number, string][] = [];
let seed = 3;
let extra = 0;
let named = 0;
let before: Any;
const add = (): void => { subjects.push([`k${named++}`, pick(POINTS.slice(0, 11)), pick(LEAF), pick(COLOURS)]); };
for (let k = 0; k < 160; k++) {
  const what = k % 40 === 0 ? 9 : Math.floor(r() * 10);
  if (what === 9) {
    seed = pick([0, 3, 99, 0xffffffff, 123456]);
    subjects = [];
    extra = 0;
    const count = pick([0, 1, 2, 5, 13, 30]);
    for (let i = 0; i < count; i++) add();
  } else if (what === 0) add();
  else if (subjects.length === 0) add();
  else if (what === 1) subjects.splice(Math.floor(r() * subjects.length), 1);
  else if (what === 2) subjects.reverse();
  else if (what === 3) subjects[Math.floor(r() * subjects.length)][3] = pick(COLOURS);
  else if (what === 4) subjects[Math.floor(r() * subjects.length)][2] = pick(LEAF);
  else if (what === 5) subjects[Math.floor(r() * subjects.length)][1] = pick(POINTS);
  else if (what === 6) extra += pick([1, 100, 5000]);
  else subjects[Math.floor(r() * subjects.length)][1] += pick([1, 4, 25, 300]);
  const total = subjects.reduce((a, s) => a + s[1], extra);
  const shape = treeShape({ seed, subjects: subjects.map(([key, points, leaf]) => ({ key, points, leaf })), total });
  const grown: Set<number> = newestGrowth(before, shape);
  before = shape;
  const parts: Any[] = meshes.build(shape, subjects.map((s) => s[3]), seed, grown);
  const sums = parts.map((m: Any) => {
    const sum = [m.verts, m.tris, 0, 0, 0, 0];
    for (let i = 0; i < m.pos.length; i++) sum[2] += m.pos[i] * ((i % 3) + 1);
    for (let v = 0; v < m.verts; v++) sum[3] += m.tone[v] + 3 * m.birth[v] + 5 * m.span[v] + 7 * m.ao[v] + 11 * m.sway[v] + 13 * m.kind[v] + m.gust[v] / 64;
    for (let i = 0; i < m.nrm.length; i++) sum[4] += m.nrm[i] * ((i % 3) + 1);
    for (let t = 0; t < m.tris; t++) { const at = m.ramp[t] * TONES * 3; sum[5] += PALETTE[at] + 2 * PALETTE[at + 1] + 3 * PALETTE[at + (TONES - 1) * 3 + 2]; }
    return sum.map((v) => Math.round(v * 100) / 100);
  });
  // The boughs of a tree with many subjects are summed together, to keep the file small.
  const all = sums.reduce((a: number[], s: number[]) => a.map((v, i) => v + s[i]), [0, 0, 0, 0, 0, 0]);
  steps.push({ seed, total, subjects: subjects.map(([key, points, leaf, colour]) => ({ key, points, leaf, colour })), grown: [...grown].length, rebuilt: meshes.rebuilt, parts: parts.length, sums: [sums[0], sums[sums.length - 1], all.map((v: number) => Math.round(v * 100) / 100)] });
  steps[steps.length - 1] = JSON.parse(JSON.stringify(steps[steps.length - 1]));
}
const text = JSON.stringify(steps);
writeFileSync("pkg/scene/vectors/picture-trees.json", `${text}\n`);
console.log(steps.length, "steps,", text.length, "bytes, vertices", steps.reduce((n, s) => n + s.sums[2][0], 0), "kept boughs", steps.reduce((n, s) => n + Math.max(0, s.parts - 1 - s.rebuilt), 0), "grown", steps.filter((s) => s.grown > 0).length);
