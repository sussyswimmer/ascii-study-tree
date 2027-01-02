// Writes pkg/scene/vectors/picture-places.json: where the catalogue stands in many gardens, so that the rarer ways a crowded garden places things are held too.
// Usage: node tools/vectors/picture_places.ts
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
const { placesFor, buildDecor }: any = await import("../../../src/render/decorations.ts");

const SEEDS = 4000;
const sums: [number, number, number, number, number][] = [];
const odd: number[] = [];
for (let seed = 0; seed < SEEDS; seed++) {
  let [at, turn, shape, flags] = [0, 0, 0, 0];
  let rare = false;
  placesFor(seed).forEach((p: any, i: number) => {
    at += (i + 1) * (p.x * 3 + p.z * 5);
    turn += (i + 1) * p.yaw;
    shape += p.feet.length + p.reach * 10 + (p.panels?.length ?? 0) * 100;
    flags += (p.clear ? 0 : 1) * 1000 + (p.brushed ? 1 : 0);
    if (!p.clear || p.brushed || (p.panels && p.panels.length < 12)) rare = true;
  });
  if (rare) odd.push(seed);
  sums.push([seed, Math.round(at * 1e6), Math.round(turn * 1e6), Math.round(shape * 1e6), flags]);
}
// A run of ordinary gardens, and of those where something was brushed, left no clear place or lost panels.
const keep = [...new Set([...sums.slice(0, 60).map((s) => s[0]), ...odd.slice(0, 140)])];
// Every decoration of those gardens as a mesh too, at both details and both hours, summed over a garden: vertices, triangles, places, tones and normals.
const built = (seed: number): number[] => {
  const sum = [0, 0, 0, 0, 0];
  for (const p of placesFor(seed)) {
    for (const [detail, night] of [[0, false], [1, false], [0, true], [1, true]] as const) {
      const m = buildDecor(seed, p.id, detail, night);
      if (!m) continue;
      sum[0] += m.verts;
      sum[1] += m.tris;
      for (let k = 0; k < m.pos.length; k++) sum[2] += m.pos[k] * ((k % 3) + 1);
      for (let v = 0; v < m.verts; v++) sum[3] += m.tone[v] + 3 * m.birth[v] + 5 * m.span[v] + 7 * m.ao[v] + 11 * m.sway[v] + 13 * m.kind[v];
      for (let k = 0; k < m.nrm.length; k++) sum[4] += m.nrm[k] * ((k % 3) + 1);
    }
  }
  return sum.map((v) => Math.round(v * 100) / 100);
};
writeFileSync("pkg/scene/vectors/picture-places.json", `${JSON.stringify(keep.map((seed) => [...sums[seed], ...built(seed)]))}\n`);
console.log(SEEDS, "seeds,", odd.length, "odd,", keep.length, "kept, flags seen", keep.filter((s) => sums[s][4] > 0).length);
