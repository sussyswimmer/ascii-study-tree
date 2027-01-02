// Writes pkg/scene/vectors/skin.json: the study tree's mesh for a few gardens (the placeholder tree under three seeds, bare, glinting, past the leaf budget, a sprout), as the garden builds them.
// Each mesh is its counts, a weighted sum of every list and two dozen of its vertices whole. They are built in order into one palette, so a ramp's number counts too.
// Run in blood/: node tools/vectors/skin.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { buildTree, FRESH_TIP, LEAF_BUDGET, type Mesh, PALETTE, subjectGlow, TONES } from "../../../src/render/garden.ts";
import { newestGrowth, treeShape } from "../../../src/render/tree.ts";

const COLORS = ["#A63A2B", "#2F4A8A", "#1F6B52", "#855510"];
const DEMO = [900, 720, 420, 260];

/** A list's fingerprint: every value weighted by its place, so a swap shows. */
const sum = (list: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < list.length; i++) s += list[i] * ((i % 89) + 1); return s; };
const pack = (m: Mesh) => {
  const at: number[][] = [];
  const n = Math.min(24, m.verts);
  for (let k = 0; k < n; k++) {
    const v = Math.floor((k * (m.verts - 1)) / Math.max(1, n - 1));
    const three = (l: ArrayLike<number>) => [l[v * 3], l[v * 3 + 1], l[v * 3 + 2]];
    at.push([v, ...three(m.pos), ...three(m.from), ...three(m.via), ...three(m.nrm), m.birth[v], m.span[v], m.ao[v], m.sway[v], m.tone[v], m.kind[v], m.gust[v]].map((x) => Number(x.toPrecision(9))));
  }
  return {
    verts: m.verts, tris: m.tris, dots: m.dots.length, marks: m.fresh ? sum(m.fresh) : -1,
    index: sum(m.index), ramps: sum(m.ramp), gust: sum(m.gust), kind: sum(m.kind),
    sums: [m.pos, m.from, m.via, m.nrm, m.birth, m.span, m.ao, m.sway, m.tone].map(sum),
    bounds: [m.top, m.floor, ...m.ball], at,
  };
};

const cases: object[] = [];
/** `before` are the points of the tree this one grew from, for the glint; none when nothing glints. */
const add = (name: string, seed: number, points: number[], leaf: number, colors: string[], before: number[] = []): void => {
  const shapeOf = (list: number[]) => treeShape({ seed, subjects: list.map((p, i) => ({ key: `s${i}`, points: p, leaf })) });
  const shape = shapeOf(points);
  const grown = before.length ? newestGrowth(shapeOf(before), shape) : undefined;
  cases.push({ name, seed, points, leaf, colors, before, mesh: pack(buildTree(shape, colors, seed, grown)) });
};
add("seed 12", 12, DEMO, 0.9, COLORS);
add("seed 12345", 12345, DEMO, 0.9, COLORS);
add("seed 0xdeadbeef", 0xdeadbeef, DEMO, 0.9, COLORS);
add("bare", 12, DEMO, 0, COLORS);
add("a sprout", 12, [], 1, []);
add("twelve minutes", 7, [12], 1, ["#a63a2b"], [11]);
add("half an hour more", 12, [900, 720, 450, 260], 0.9, COLORS, DEMO);
add("a long session", 12, [900, 720, 1920, 260], 0.9, COLORS, DEMO);
add("more subjects than colours", 12, [150, 150, 150, 150, 150, 150], 1, COLORS);
add("past the leaf budget", 3, Array.from({ length: 20 }, () => 9000), 1, ["#000000", "#ffffff", "#123456"]);

mkdirSync("pkg/scene/vectors", { recursive: true });
writeFileSync("pkg/scene/vectors/skin.json", `${JSON.stringify({
  fresh_tip: FRESH_TIP, leaf_budget: LEAF_BUDGET,
  glows: ["#A63A2B", "#2F4A8A", "#1F6B52", "#855510", "#000000", "#ffffff", "#808080"].map((c) => ({ colour: c, glow: subjectGlow(c) })),
  ramps: PALETTE.length / 3 / TONES, palette: sum(PALETTE), cases,
})}\n`);
