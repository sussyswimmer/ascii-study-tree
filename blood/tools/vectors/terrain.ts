// Writes pkg/scene/vectors/terrain.json: the pieces of the grown world several cameras see, in the order they are drawn, for several gardens and sizes of world,
// with all the time in the world, on a clock that moves by itself each time it is read, and on a long walk that fills the cache.
// Run in blood/: node tools/vectors/terrain.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import type { Camera } from "../../../src/render/camera.ts";

// The module names its neighbours without an ending, as the bundler allows.
registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith(".") && !name.endsWith(".ts") && !name.endsWith(".json") ? `${name}.ts` : name, context);
  },
});
const { buildMesh } = await import("../../../src/render/garden.ts");
const { Rig, viewOf } = await import("../../../src/render/camera.ts");
const { Terrain } = await import("../../../src/render/terrain.ts");

let time = 0;
let step = 0;
performance.now = () => { const t = time; time += step; return t; };

const isle = buildMesh([{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }]);
const cam = (w: number, h: number, zoom: number, yaw: number, tilt: number, x: number, z: number): Camera => {
  const rig = new Rig({ top: isle.top, floor: isle.floor });
  rig.limit = () => 1e6;
  rig.fit(w, h, 78);
  rig.zoomTo(rig.cam.home * zoom);
  rig.turn(yaw, tilt);
  rig.aim(0);
  rig.travel(x, z, false);
  return rig.cam;
};
const told = (c: Camera): number[] => [c.yaw, c.pitch, c.dist, ...c.target, c.focal, c.halfW, c.halfH, c.home, c.hazeFrom, c.hazeDepth, c.farFrom, c.farDepth, c.near ?? 1];

interface Pick { cam: number[]; points: number; budget: number; step: number; keys: number[]; shown: number[]; verts: number; pieces: number; tiles: number; waiting: boolean; cost: number[] }
/** One frame, as the next things built and drawn say it went. */
const frame = (t: InstanceType<typeof Terrain>, c: Camera, budget: number, by: number, points: number): Pick => {
  step = by;
  const out: ReturnType<typeof buildMesh>[] = [];
  t.pick(c, viewOf(c), out, budget);
  step = 0;
  // biome-ignore lint/suspicious/noExplicitAny: the cache and the costs are the class's own.
  const inner = t as any;
  const names = new Map([...inner.meshes].map(([k, m]: [number, unknown]) => [m, k]));
  return { cam: told(c), points, budget, step: by, keys: out.map((m) => names.get(m) as number), shown: [...t.shown], verts: t.verts, pieces: t.pieces, tiles: t.tilesHeld, waiting: t.waiting, cost: [...inner.cost] };
};
const ALL = 1e9;

const runs: { name: string; seed: number; frames: Pick[] }[] = [];
// A still clock: every plot in sight at the detail it asks for, while the world grows and the camera moves.
for (const [seed, sizes] of [[7, [0, 4, 60, 600, 603, 6000]], [424242, [3, 75, 2400]], [0xfffffff0, [100000]]] as [number, number[]][]) {
  const t = new Terrain(seed, sizes[0]);
  const frames: Pick[] = [];
  for (const n of sizes) {
    t.grow(n);
    frames.push(frame(t, cam(1280, 800, 1, 0, 0, 0, 0), ALL, 0, n));
    if (n >= 60) frames.push(frame(t, cam(1600, 700, 1.4, 300, -200, 9, 5), ALL, 0, n), frame(t, cam(500, 900, 0.4, -900, 150, -14, 12), ALL, 0, n));
  }
  runs.push({ name: `still ${seed}`, seed, frames });
}
// A clock that moves each time it is read: refused builds, stand-ins, land that has to wait, and what the builds are learned to cost.
for (const [seed, budget, by] of [[7, 4, 0.11], [7, 4, 0.45], [424242, 4, 1.3], [424242, 50, 0.3], [7, 16, 2.5]]) {
  const t = new Terrain(seed, 6000);
  const frames: Pick[] = [];
  for (let i = 0; i < 12; i++) frames.push(frame(t, cam(900, 700, 0.5, i * 40, 0, Math.floor(i / 4) * 9, 6), budget, by, 6000));
  runs.push({ name: `clock ${seed} ${budget} ${by}`, seed, frames });
}
// A walk across a big world, out and back, which fills the cache past its caps.
{
  const t = new Terrain(99, 100000);
  const frames: Pick[] = [];
  for (let i = 0; i < 26; i++) {
    const k = i < 20 ? i : 38 - i * 1;
    const p = frame(t, cam(700, 600, 0.45, i * 60, 0, k * 12, k * 5 - 40), ALL, 0, 100000);
    frames.push(p);
  }
  runs.push({ name: "walk", seed: 99, frames });
}
const sum = (l: number[]): number => l.reduce((s, v, i) => s + v * ((i % 89) + 1), 0);
// Long lists are told by their length and a weighted sum, short ones and each run's first whole.
const out = { top: isle.top, floor: isle.floor, runs: runs.map((r) => ({ ...r, frames: r.frames.map((f) => ({ ...f, count: f.keys.length, sum: sum(f.keys), keys: f.keys.slice(0, 60) })) })) };
mkdirSync("pkg/scene/vectors", { recursive: true });
const text = JSON.stringify(out);
writeFileSync("pkg/scene/vectors/terrain.json", `${text}\n`);
for (const r of runs) console.log(r.name, r.frames.map((f) => `${f.keys.length}${f.waiting ? "w" : ""}`).join(" "), "verts", Math.max(...r.frames.map((f) => f.verts)), "tiles", Math.max(...r.frames.map((f) => f.tiles)), "pieces", r.frames.map((f) => f.pieces).slice(-8).join(" "));
console.log(`${text.length} bytes`);
