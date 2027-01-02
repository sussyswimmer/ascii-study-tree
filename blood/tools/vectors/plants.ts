// Writes pkg/scene/vectors/plants.json: all 24 base plants, whole and far, for the two gardens of scripts/check-plants.ts, as the garden builds them.
// Each mesh is its counts, a weighted sum of every list and a few of its vertices whole. Ramps are given as their colours, since their numbers depend on
// what was built before.
// Run in blood/: node tools/vectors/plants.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { type Mesh, PALETTE, TONES } from "../../../src/render/garden.ts";
import { buildPlant, CATALOG, demoPlants, groundFor, placeFor, plantSeed, plantStart } from "../../../src/render/plants.ts";

/** A list's fingerprint: every value weighted by its place, so a swap shows. */
const sum = (list: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < list.length; i++) s += list[i] * ((i % 89) + 1); return s; };
/** The first and last colour of each ramp. */
const colours = (ramps: ArrayLike<number>): number[] => Array.from(ramps).flatMap((r) => [0, 1, 2].map((k) => PALETTE[(r * TONES + TONES - 1) * 3 + k] + 7 * PALETTE[r * TONES * 3 + k]));
const pack = (name: string, m: Mesh) => {
  const at: number[][] = [];
  const n = 4;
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
const gardens = [
  { world: 7, plants: demoPlants(24) },
  { world: 12345, plants: demoPlants(24).map((p) => ({ id: `second-${p.slot}`, species: p.species, slot: p.slot + 100 })) },
].map(({ world, plants }) => ({
  world,
  plants: plants.map((p) => {
    const at = placeFor(p.slot);
    return { ...p, seed: plantSeed(p.id), start: plantStart(p), foot: [at.x, groundFor(at.x, at.z, world), at.z], whole: pack(`${p.species} whole in ${world}`, buildPlant(p, world, 0)), far: pack(`${p.species} far in ${world}`, buildPlant(p, world, 1)) };
  }),
}));
// A species of a later version stands as the first one.
const unknown = pack("unknown", buildPlant({ id: "later", species: "not-yet-known", slot: 3 }, 7, 0));
mkdirSync("pkg/scene/vectors", { recursive: true });
const text = JSON.stringify({ species: CATALOG.map((s) => [s.id, s.name, s.rarity, s.look.form]), gardens, unknown });
writeFileSync("pkg/scene/vectors/plants.json", `${text}\n`);
console.log(`plants.json ${Math.round(text.length / 1024)} KB`);
