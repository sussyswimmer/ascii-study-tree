// Writes pkg/scene/vectors/animals.json: every part of the seven animals and the three visitors, their sizes, how their parts stand for a few moments of
// motion, and which animals a garden chooses.
// Each mesh is its counts, a weighted sum of every list and of its triangles' colours, and eight of its vertices whole.
// Run in blood/: node tools/vectors/animals.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

// The module keeps its rigs to itself, so this run of it also gives them out.
registerHooks({
  load(url, context, next) {
    const got = next(url, context);
    return url.endsWith("/src/render/animals.ts") ? { ...got, source: `${String(got.source)}\nexport const inner = { RIGS, HALO };\n` } : got;
  },
});
// biome-ignore lint/suspicious/noExplicitAny: the parts added above have no types.
const a: any = await import("../../../src/render/animals.ts");
const { PALETTE, TONES } = await import("../../../src/render/garden.ts");

/** A list's fingerprint: every value weighted by its place, so a swap shows. */
const sum = (list: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < list.length; i++) s += list[i] * ((i % 89) + 1); return s; };
/** The colours of some ramps, a third of the way along and at their top. */
const colours = (ramps: ArrayLike<number>): number => {
  const out: number[] = [];
  for (let i = 0; i < ramps.length; i++) for (const tone of [5, TONES - 1]) for (let c = 0; c < 3; c++) out.push(PALETTE[(ramps[i] * TONES + tone) * 3 + c]);
  return sum(out);
};
// biome-ignore lint/suspicious/noExplicitAny: a mesh.
const pack = (name: string, m: any) => {
  const at: number[][] = [];
  for (let k = 0; k < 8; k++) {
    const v = Math.floor((k * (m.verts - 1)) / 7);
    const three = (l: ArrayLike<number>) => [l[v * 3], l[v * 3 + 1], l[v * 3 + 2]];
    at.push([v, ...three(m.pos), ...three(m.from), ...three(m.nrm), m.birth[v], m.span[v], m.ao[v], m.sway[v], m.tone[v], m.kind[v], m.gust[v]].map((x) => Number(x.toPrecision(8))));
  }
  return {
    name, verts: m.verts, tris: m.tris, dots: m.dots.length, index: sum(m.index), colours: colours(m.ramp), dot: sum(m.dots), dot_colours: colours(m.dotRamp), gust: sum(m.gust), kind: sum(m.kind),
    sums: [m.pos, m.from, m.via, m.nrm, m.birth, m.span, m.ao, m.sway, m.tone].map(sum), bounds: [m.top, m.floor, ...m.ball], at,
  };
};

const moments = [
  { t: 0, move: 0, phase: 0, sit: 0, fly: 0, look: 0, nod: 0 },
  { t: 3.7, move: 1, phase: 2.3, sit: 0, fly: 1, look: 0.2, nod: -0.05 },
  { t: 211.4, move: 0.6, phase: 7.9, sit: 0.35, fly: 0.4, look: -0.45, nod: 0.1 },
  { t: 1000.25, move: 0, phase: 4.05, sit: 1, fly: 0, look: 0.5, nod: 0.02 },
];
const creatures = [...a.ANIMALS, ...a.VISITORS].map((e) => {
  const parts = a.partsOf(e.id);
  return {
    id: e.id, name: e.name, halo: a.inner.HALO.get(e.id), tall: a.tallOf(e.id), size: a.sizeOf(e.id), scale: a.scaleOf(e.id), rows: a.rowsOf(e.id),
    pivots: parts.map((p: { pivot: number[] }) => p.pivot),
    parts: parts.map((p: { name: string; mesh: unknown }) => pack(p.name[0].toUpperCase() + p.name.slice(1), p.mesh)),
    rig: moments.map((m) => {
      const r = a.inner.RIGS[e.id](m);
      return [sum(r.body), ...parts.filter((p: { name: string }) => p.name !== "body").map((p: { name: string }) => sum(r.part(p.name)))];
    }),
  };
});
const all = a.ANIMALS.map((x: { id: string }) => x.id);
const choices = [];
for (let seed = 1; seed <= 40; seed++) for (const cap of [1, 2, 3, 5]) for (const night of [false, true]) {
  const unlocked = seed % 3 ? all : all.filter((_: string, i: number) => (seed >> i) & 1);
  choices.push({ seed: Math.imul(seed, 0x9e3779b1) >>> 0, cap, night, unlocked, want: a.chooseAnimals(unlocked, cap, night, Math.imul(seed, 0x9e3779b1) >>> 0).map((x: { id: string }) => all.indexOf(x.id)) });
}
mkdirSync("pkg/scene/vectors", { recursive: true });
writeFileSync("pkg/scene/vectors/animals.json", `${JSON.stringify({ moments: moments.map((m) => [m.t, m.move, m.phase, m.sit, m.fly, m.look, m.nod]), creatures, choices })}\n`);
