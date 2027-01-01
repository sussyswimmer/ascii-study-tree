// Writes pkg/scene/vectors/mesh.json: the mesh builder's primitives, the eleven flower heads, every flower pattern and the palette, as the garden builds them.
// Each mesh is its counts, a weighted sum of every list and two dozen of its vertices whole.
// Run in blood/: node tools/vectors/mesh.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

// The module keeps its builder to itself, so this run of it also gives out the parts that are checked here.
registerHooks({
  load(url, context, next) {
    const got = next(url, context);
    if (!url.endsWith("/src/render/garden.ts")) return got;
    const more = "\nexport const inner = { FLOWERS, WILD, KIN, SPECIES, HEADS_OF, KIT, FLOWER_STREAM, windAt, gustAt, ramp, hexRamp, flat, flower, tube, vert, set: (v: { hue?: number; mark?: number }) => { hue = v.hue ?? hue; mark = v.mark ?? mark; }, rand: () => rand() };\n";
    return { ...got, source: String(got.source) + more };
  },
});
// biome-ignore lint/suspicious/noExplicitAny: the parts added above have no types.
const g: any = await import("../../../src/render/garden.ts");
const { inner, buildWith, PALETTE, TONES, SHEET, BUSH, ISLAND_EDGE, islandGround, islandRim, islandTop } = g;
type V3 = [number, number, number];
const TAU = Math.PI * 2;
const RAD = Math.PI / 180;
const norm = (v: V3): V3 => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };

/** A list's fingerprint: every value weighted by its place, so a swap shows. */
const sum = (list: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < list.length; i++) s += list[i] * ((i % 89) + 1); return s; };
const pack = (name: string, m: any) => {
  const at: number[][] = [];
  const n = Math.min(24, m.verts);
  for (let k = 0; k < n; k++) {
    const v = Math.floor((k * (m.verts - 1)) / Math.max(1, n - 1));
    const three = (l: ArrayLike<number>) => [l[v * 3], l[v * 3 + 1], l[v * 3 + 2]];
    at.push([v, ...three(m.pos), ...three(m.from), ...three(m.via), ...three(m.nrm), m.birth[v], m.span[v], m.ao[v], m.sway[v], m.tone[v], m.kind[v], m.gust[v]].map((x) => Number(x.toPrecision(9))));
  }
  return {
    name, verts: m.verts, tris: m.tris, dots: m.dots.length, marks: m.fresh ? sum(m.fresh) : -1,
    index: sum(m.index), ramps: sum(m.ramp), dot: sum(m.dots), dot_ramps: sum(m.dotRamp), gust: sum(m.gust), kind: sum(m.kind),
    sums: [m.pos, m.from, m.via, m.nrm, m.birth, m.span, m.ao, m.sway, m.tone].map(sum),
    bounds: [m.top, m.floor, ...m.ball], at,
  };
};

/** One of everything the builder can do. */
const prims = (k: any): void => {
  const bark = k.ramp(["#1c140e", "#4a3626", "#7a5c40", "#b89a74"]);
  const green = k.ramp(["#0c3416", "#58b050"]);
  const line = [0, 1, 2, 3].map((i) => ({ p: [0.1 * i * i, 0.4 * i, -0.05 * i] as V3, t: norm([0.2 * i, 0.4, -0.05]), r: 0.3 - 0.08 * i, birth: 0.1 * i, sway: 0.01 * i, fresh: i > 1 }));
  k.tube(line, bark, { span: 0.1, ridges: 5, amp: 0.12, roots: 4, foot: 0.05 });
  k.tube(line, bark, { span: 0.1, ridges: 3, amp: 0.08, steady: true });
  k.tube(line, bark, { span: 0.2, sides: 5, origin: [0, 1, 0] });
  k.tube(line.map((n) => ({ ...n, r: 0.9 })), bark, { span: 0.2 });
  k.bead([1, 2, 3], 0.2, green, [1, 1.8, 3], 0.4, 0.02);
  const hill = (u: number, v: number): V3 => [u * 2, 0.5 * Math.sin(u * 3) * (1 - v * v), v];
  k.sheet(hill, 5, 4, green, (u: number, v: number) => [u * 0.8 + k.rand() * 0.2, 1 - 0.3 * Math.abs(v)], { origin: [0, 0, 0], birth: 0.3, span: 0.1, sway: 0.03 });
  const ball = (u: number, v: number): V3 => [Math.sin(u * Math.PI) * Math.cos(v * Math.PI) + 3, Math.cos(u * Math.PI), Math.sin(u * Math.PI) * Math.sin(v * Math.PI)];
  k.sheet(ball, 4, 7, green, () => [1.2, 0.9], { origin: [3, 0, 0], birth: 0.3, span: 0.1, sway: 0.03, kind: BUSH, clump: [3, 0.2, 0], closed: true });
  k.sheet(hill, 2, 2, green, (u: number) => [u, 1], { origin: [0, 1, 0], birth: 0.3, span: 0.1, sway: 0, kind: SHEET, bud: (u: number, v: number) => [u, 0.1, v * 0.2] });
  k.leaf([0, 1, 0], norm([1, 1, 0.3]), 0.6 + 0.2 * k.rand(), 0.25, 0.2, green, 0.04, k.rand());
  k.leaf([0, 2, 0], [0, 1, 0], 0.5, 0.4, 0.2, green, 0.04, 0.3, { clump: [0, 1.5, 0.2], ao: 0.7, nu: 3 });
  const up = norm([0.3, 1, 0.2]);
  const out = norm([1, -0.3, 0]);
  const names = ["lance", "oblong", "ovate", "round", "wedge", "fan"] as const;
  names.forEach((name, i) => {
    k.petal([i, 1, 0], up, out, { len: 1 + 0.1 * i, hw: 0.3, tilt: [20, 60 + 10 * i], pw: 0.7 + 0.3 * i, cup: 0.4 - 0.1 * i, ruffle: 0.05 * i, outline: k.outlines[name], notch: i > 3 ? 0.2 : undefined }, [3, 12], green, 0.5, 0.05,
      (u: number, v: number) => [0.3 * u + 0.2 * v * v + 0.1 * k.rand(), 0.5 + 0.5 * u], ...(i % 2 ? [7, 4] : []));
  });
  k.dome([0, 3, 0], up, 0.4, 0.2, bark, 0.6, 0.02);
  for (let i = 0; i < 3; i++) k.speck([i, 2, -i], green, 0.7, 0.1, 1.2);
};
const ORIGIN: V3 = [0, 0, 0];
const meshes = [
  pack("prims", buildWith(7, 1, 1, prims)),
  pack("prims fine", buildWith(0xffffffff, 0.55, 1.3, prims)),
  pack("nothing drawn", buildWith(3, 1, 1, (k: any) => { k.ramp(["#000000", "#ffffff"]); k.speck([1, 2, 3], 0, 0, 0, 1); })),
];
inner.SPECIES.forEach((s: string, i: number) => {
  const f = inner.KIN.get(s)[0];
  // The head alone, then the whole flower in another colour and turned hue.
  meshes.push(pack(`head ${s}`, buildWith(100 + i, i % 2 ? 1 : 0.7, 1, (k: any) => k.heads[s]([0.5, 1, -0.5], norm([0.2, 1, 0.4]), 0.8 + 0.05 * i, 0.3, 0.05, f.petals, f.accent ?? []))));
  meshes.push(pack(`flower ${s}`, buildWith(200 + i, 1, 1, (k: any) => {
    const kin = inner.KIN.get(s);
    inner.set({ hue: 24 - 6 * i });
    k.flower(kin[kin.length - 1], { base: [1, 0.2, -2], away: [0.6, 0, 0.8], face: [0, 0, 1], lean: 0.1 * (i % 3), start: 0.2, girth: 0.5 + 0.1 * i, sides: i % 3 ? undefined : 6 }, k.stems, k.leaves);
  })));
});
/** The island's own thirteen, as they stood around the trunk. */
meshes.push(pack("island flowers", buildWith(inner.FLOWER_STREAM, 1, 1, (k: any) => {
  const stems = k.stems;
  const leaves = k.leaves;
  inner.FLOWERS.forEach((f: any, i: number) => {
    const away: V3 = [Math.sin(f.az * RAD), 0, Math.cos(f.az * RAD)];
    k.flower(f, { base: [away[0] * f.dist, islandGround(f.dist), away[2] * f.dist], away, face: norm([away[0] * 0.5, 0, away[2] * 0.5 + 0.85]), lean: 0, start: 0.46 + i * 0.018, girth: 1 }, stems, leaves);
  });
})));
meshes.push(pack("wild flowers", buildWith(99, 0.4, 0.62, (k: any) => {
  inner.WILD.forEach((f: any, i: number) => {
    const away: V3 = [Math.sin(i), 0, Math.cos(i)];
    k.flower(f, { base: [i, 0, 0], away, face: away, lean: 0.2, start: 0.5, girth: 0.6 }, k.stems, k.leaves);
  });
})));
const flats: number[] = [];
buildWith(1, 1, 1, () => {
  for (const c of ["#102030", "#ffffff", "#102030"]) flats.push(inner.flat(c));
  inner.set({ hue: 40 });
  flats.push(inner.flat("#102030"), inner.hexRamp(["#ff0000", "#00ff00"]), inner.ramp([[1, 0, 0], [0, 1, 0]]));
  inner.set({ hue: 0 });
  // The same colours by another way: shared with the ramp just before.
  flats.push(inner.hexRamp(["#ff0000", "#00ff00"]));
  inner.vert(ORIGIN, ORIGIN, [0, 1, 0], { birth: 0, span: 0, tone: 0, ao: 1, sway: 0, kind: 0 });
});
const ground: number[][] = [];
for (let i = 0; i < 40; i++) {
  const a = (i / 40) * TAU - 3;
  const r = 4.6 + (i % 7) * 0.2;
  const p: V3 = [Math.sin(a) * r, i * 0.3, Math.cos(a) * r];
  ground.push([a, r, islandRim(a), islandGround(r), islandTop(p[0], p[2]) ?? 9, inner.windAt(p), inner.gustAt(p)]);
}
const kin = inner.SPECIES.map((s: string) => inner.KIN.get(s).map((f: any) => [...f.petals, "/", ...(f.accent ?? []), "/", f.tall, f.size, f.nod, f.hang === true, ...Object.values(f.leaves)].join(" ")));
mkdirSync("pkg/scene/vectors", { recursive: true });
writeFileSync("pkg/scene/vectors/mesh.json", `${JSON.stringify({ edge: ISLAND_EDGE, ground, flats, kin, palette: { ramps: PALETTE.length / 3 / TONES, sum: sum(PALETTE), at: PALETTE.filter((_: number, i: number) => i % 53 === 0) }, meshes })}\n`);
