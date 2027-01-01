// Writes pkg/scene/vectors/land.json: the island with its specks, and plots of several gardens at the three details, chosen so that every tree, small thing,
// flower, country and landmark is among them. Each mesh is its counts, a weighted sum of every list and a few of its vertices whole.
// Run in blood/: node tools/vectors/land.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

// The module keeps its overhang and its quiet to itself, so this run of it also gives those out.
registerHooks({
  load(url, context, next) {
    const got = next(url, context);
    if (!url.endsWith("/src/render/garden.ts")) return got;
    return { ...got, source: `${String(got.source)}\nexport const inner = { quietAt, over: () => overhang };\n` };
  },
});
// biome-ignore lint/suspicious/noExplicitAny: the parts added above have no types.
const g: any = await import("../../../src/render/garden.ts");
const { hash32, plotAt } = await import("../../../src/world/world.ts");
const { inner, buildMesh, PALETTE, PLOT_DROP } = g;

/** A list's fingerprint: every value weighted by its place, so a swap shows. */
const sum = (list: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < list.length; i++) s += list[i] * ((i % 89) + 1); return s; };
// biome-ignore lint/suspicious/noExplicitAny: a mesh of the untyped module.
const pack = (name: string, m: any, samples: number) => {
  const at: number[][] = [];
  const n = Math.min(samples, m.verts);
  for (let k = 0; k < n; k++) {
    const v = Math.floor((k * (m.verts - 1)) / Math.max(1, n - 1));
    const three = (l: ArrayLike<number>) => [l[v * 3], l[v * 3 + 1], l[v * 3 + 2]];
    at.push([v, ...three(m.pos), ...three(m.from), ...three(m.via), ...three(m.nrm), m.birth[v], m.span[v], m.ao[v], m.sway[v], m.tone[v], m.kind[v], m.gust[v]].map((x) => Number(x.toPrecision(8))));
  }
  return {
    name, verts: m.verts, tris: m.tris, dots: m.dots.length, marks: m.fresh ? sum(m.fresh) : -1,
    index: sum(m.index), ramps: sum(m.ramp), dot: sum(m.dots), dot_ramps: sum(m.dotRamp), gust: sum(m.gust), kind: sum(m.kind),
    sums: [m.pos, m.from, m.via, m.nrm, m.birth, m.span, m.ao, m.sway, m.tone].map((l) => Number(sum(l).toPrecision(13))),
    bounds: [m.top, m.floor, ...m.ball], at,
  };
};

const SEEDS = [7, 424242, 0xfffffff0];
const before = PALETTE.length;

/** What a plot shows that another may not. */
const shows = (seed: number, index: number): string[] => {
  const p = plotAt(seed, index);
  const quiet = inner.quietAt(p.x, p.z);
  const near = quiet === 1 ? "near" : quiet > 0 ? "easing" : "far";
  return [
    `biome ${p.biome} ${Math.sign(Math.round(p.tint * 2))}`,
    `landmark ${p.landmark}`,
    ...p.trees.flatMap((t) => [`${t.kind} ${t.variant % 5}`, `${t.kind} ${t.variant % 2} lean ${t.lean > 0.05}`]),
    ...p.props.map((q) => `${q.kind} ${q.variant % 5}`),
    ...p.flowers.flatMap((f) => [`${f.species} ${near}`, `${f.species} ${f.variant % 3}`]),
  ];
};
// Plots are taken in turn, each time the one that adds most to what has been seen.
const all = SEEDS.flatMap((seed) => Array.from({ length: 1500 }, (_, i) => ({ seed, index: i + 1, has: shows(seed, i + 1) })));
const seen = new Set<string>();
const chosen: { seed: number; index: number }[] = [];
for (;;) {
  let best = 0, pick = all[0];
  for (const p of all) {
    const adds = new Set(p.has.filter((h) => !seen.has(h))).size;
    if (adds > best) [best, pick] = [adds, p];
  }
  if (!best) break;
  for (const h of pick.has) seen.add(h);
  chosen.push({ seed: pick.seed, index: pick.index });
}

const ring = Array.from({ length: 18 }, (_, i) => i + 1);
const build = (seed: number, index: number, detail: number) => buildMesh([{ kind: "plot", plot: plotAt(seed, index), detail, world: seed }], hash32(seed, index));
const isle = [{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }];
const brief = (m: any) => [m.verts, m.tris, sum(m.ramp), Number(sum(m.pos).toPrecision(12))];
/** The first ring before the island's flowers are there to keep clear of, and after. */
const open = SEEDS.flatMap((s) => ring.map((i) => [s, i, ...brief(build(s, i, 0))]));
const meshes = [pack("isle", buildMesh(isle), 24), pack("island", buildMesh(isle.slice(0, 1)), 8), pack("specks", buildMesh(isle.slice(2), 99), 8)];
const over = inner.over();
const clear = SEEDS.flatMap((s) => ring.map((i) => [s, i, ...brief(build(s, i, 0))]));
const plots = chosen.flatMap(({ seed, index }) => [0, 1, 2].map((d) => ({ seed, index, detail: d, mesh: pack(`${seed} plot ${index} at ${d}`, build(seed, index, d), 3) })));
// Several things in one mesh share one stream.
const first = SEEDS[0];
meshes.push(pack("mixed", buildMesh([isle[0], { kind: "plot", plot: plotAt(first, 3), detail: 1, world: first }, isle[1], isle[2], { kind: "plot", plot: plotAt(first, 4), detail: 0, world: first }], 5), 8));

const quiet = [[0, 0], [14, 0], [0, -14.5], [12, 12], [-16, 9], [21, 6], [22, 0], [40, -3]].map(([x, z]) => [x, z, inner.quietAt(x, z)]);
const out = {
  drop: PLOT_DROP, before, seen: seen.size, quiet, meshes, open, clear, plots,
  over: [over.length, sum(over.map((v: number[]) => v[0])), sum(over.map((v: number[]) => v[1])), sum(over.map((v: number[]) => v[2]))],
  palette: [PALETTE.length, sum(PALETTE)],
};
mkdirSync("pkg/scene/vectors", { recursive: true });
const text = JSON.stringify(out);
writeFileSync("pkg/scene/vectors/land.json", `${text}\n`);
console.log(`${chosen.length} plots, ${seen.size} kinds, overhang ${over.length}, ${text.length} bytes, palette ${PALETTE.length}`);
