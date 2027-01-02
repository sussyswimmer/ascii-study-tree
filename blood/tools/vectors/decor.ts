// Writes pkg/scene/vectors/decor.json: where every decoration stands in six gardens, and the decorations of two of them as meshes, whole and far, a lantern by day and by night.
// Each mesh is its counts, a weighted sum of every list and a few of its vertices whole. Ramps are given as their colours, since their numbers depend on what was built before.
// Run in blood/: node tools/vectors/decor.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { type Mesh, PALETTE, TONES } from "../../../src/render/garden.ts";
import { buildDecor, DECOR, grounded, groundUnder, placesFor } from "../../../src/render/decorations.ts";

/** A list's fingerprint: every value weighted by its place, so a swap shows. */
const sum = (list: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < list.length; i++) s += list[i] * ((i % 89) + 1); return s; };
/** The first and last colour of each ramp. */
const colours = (ramps: ArrayLike<number>): number[] => Array.from(ramps).flatMap((r) => [0, 1, 2].map((k) => PALETTE[(r * TONES + TONES - 1) * 3 + k] + 7 * PALETTE[r * TONES * 3 + k]));
const pack = (name: string, m: Mesh) => {
  const at: number[][] = [];
  const n = 3;
  for (let k = 0; k < n; k++) {
    const v = Math.floor(((k + 0.5) * m.verts) / n);
    const three = (l: ArrayLike<number>) => [l[v * 3], l[v * 3 + 1], l[v * 3 + 2]];
    at.push([v, ...three(m.pos), ...three(m.from), ...three(m.via), ...three(m.nrm), m.birth[v], m.span[v], m.ao[v], m.sway[v], m.tone[v]].map((x) => Number(x.toPrecision(8))));
  }
  return {
    name, verts: m.verts, tris: m.tris, dots: m.dots.length, halo: m.halo ?? 0,
    counts: [sum(m.index), sum(m.dots), sum(m.gust), sum(m.kind)],
    colours: [sum(colours(m.ramp)), sum(colours(m.dotRamp))].map((x) => Number(x.toPrecision(12))),
    sums: [m.pos, m.from, m.via, m.nrm, m.birth, m.span, m.ao, m.sway, m.tone].map((l) => Number(sum(l).toPrecision(12))),
    bounds: [m.top, m.floor, ...m.ball], at,
  };
};
/** What a garden has at each point total: a letter a decoration, 1 when the land has grown under it. */
const POINTS = [0, 60, 300, 600, 900, 1800, 15000];
const gardens = [7, 12345, 1, 920, 7862, 4000000000].map((seed) => ({
  seed,
  places: placesFor(seed).map((p) => ({
    id: p.id, form: p.form, at: [p.x, p.z, p.yaw, p.reach, p.tall, groundUnder(seed, p.x, p.z) ?? -99, p.clear ? 1 : 0, p.brushed ? 1 : 0],
    feet: [p.feet.length, sum(p.feet.flat())], panels: [(p.panels ?? []).length, sum((p.panels ?? []).flatMap((q) => [q.x0, q.z0, q.x1, q.z1]))],
  })),
  grounded: POINTS.map((n) => placesFor(seed).map((p) => (grounded(seed, n, p) ? 1 : 0)).join("")),
}));
const meshes = [7, 12345].flatMap((seed) => DECOR.flatMap((d, i) => {
  // The second garden keeps three of its lanterns.
  if (seed !== 7 && d.look.form === "lantern" && i % 6 !== 0) return [];
  return [false, true].flatMap((night) => night && d.look.form !== "lantern" ? [] : ([0, 1] as const).map((detail) => ({
    seed, id: d.id, detail, night, mesh: pack(`${d.id} ${detail ? "far" : "whole"}${night ? " at night" : ""} in ${seed}`, buildDecor(seed, d.id, detail, night)!),
  })));
}));
mkdirSync("pkg/scene/vectors", { recursive: true });
const text = JSON.stringify({ points: POINTS, gardens, meshes });
writeFileSync("pkg/scene/vectors/decor.json", `${text}\n`);
console.log(`decor.json ${Math.round(text.length / 1024)} KB, ${meshes.length} meshes`);
