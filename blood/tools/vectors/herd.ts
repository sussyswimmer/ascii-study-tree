// Writes pkg/scene/vectors/herd.json: where the animals of a garden are over many minutes, in gardens told of in the file itself (who is out, when one
// comes, what is on screen, when they run off), how their parts are posed in some frames, a tree's perches, and the circles two gardens' decorations cover.
// A run's poses are kept whole now and then, and as one weighted sum over every step. Trigonometry's last bits are not the same everywhere.
// Run in blood/: node tools/vectors/herd.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { boostFor, footprintOf, Herd, type Land, perchesOf, type Project, rowsAcross } from "../../../src/render/animals.ts";
import { viewOf } from "../../../src/render/camera.ts";
import { DECOR, DecorBed } from "../../../src/render/decorations.ts";
import { islandGround, type Mesh } from "../../../src/render/garden.ts";
import { demoPlants, placeFor } from "../../../src/render/plants.ts";
import { treeShape } from "../../../src/render/tree.ts";

const IDS = ["snail", "butterfly", "rabbit", "bird", "cat", "fox", "owl"];
const ALL = [...IDS, "gold-hare", "silver-fox", "white-stag"];
const round = (x: number): number => Number(x.toPrecision(11));

const shape = treeShape({ seed: 7, subjects: [0, 1, 2, 3].map((i) => ({ key: `s${i}`, points: 700, leaf: 1 })) });
const plants = demoPlants(60).map((p) => { const at = placeFor(p.slot); return [at.x, at.z] as const; });
const obstaclesOf = (seed: number) => { const bed = new DecorBed(seed); bed.setLand(1800); bed.set(DECOR.map((d) => d.id)); return bed.obstacles(); };
const land = (obstacles: ReturnType<typeof obstaclesOf>): Land => ({
  radius: 4.8, groundAt: (x, z) => islandGround(Math.hypot(x, z)), trunk: 1.6 * shape.girth, trunkTop: shape.height, plants, perches: perchesOf(shape), obstacles,
});

const cam = { yaw: 0.3, pitch: 0.45, dist: 14, target: [0, 1.2, 0] as [number, number, number], focal: 1100, halfW: 640, halfH: 400, home: 14, hazeFrom: 0, hazeDepth: 10, farFrom: 60, farDepth: 10 };
const view = viewOf(cam);
const plain: Project = (x, y, z) => [40 + x * 8, 24 - z * 4 - y * 4, 30 - z];
const pin: Project = (x, y, z) => {
  const dx = x - cam.target[0], dy = y - cam.target[1], dz = z - cam.target[2];
  const depth = cam.dist - (dx * view.bx + dy * view.by + dz * view.bz);
  if (depth <= 0.05) return undefined;
  const k = cam.focal / depth;
  return [(cam.halfW + (dx * view.rx + dz * view.rz) * k) / 7, (cam.halfH - (dx * view.ux + dy * view.uy + dz * view.uz) * k) / 10, depth];
};
/** What a frame drew: something near in two cells of five, far things in the rest. */
const patch = (col: number, row: number): number => ((((col * 7 + row * 13) % 5) + 5) % 5 < 2 ? 1 : 1000);

interface Run {
  name: string; seed: number; ids: string[]; cap: number; dt: number; steps: number;
  /** Steps of a day and of a night in turn, day first. 0 is always day, -1 always night. */
  night: number;
  screen: "none" | "plain" | "pin"; /** The step from which a frame has been drawn, or -1 when depths cannot be told. */ depths: number;
  avoid: number[][]; celebrate: number[]; /** First and last step of each pause. */ pauses: number[][];
  visitors: { step: number; id: string; arrive: boolean }[]; decor: number; every: number; /** Steps whose parts are kept. */ parts: number[];
}
const base: Run = { name: "", seed: 1, ids: IDS, cap: 5, dt: 0.1, steps: 6000, night: 0, screen: "none", depths: -1, avoid: [], celebrate: [], pauses: [], visitors: [], decor: 0, every: 300, parts: [] };
const boxes = [[36, 16, 48, 18], [20, 26, 30, 34]];
const runs: Run[] = [
  { ...base, name: "day", seed: 99, parts: [1, 777, 2222, 4444] },
  { ...base, name: "night", seed: 4242, night: -1, screen: "plain", avoid: boxes, celebrate: [1000, 3000, 5000], parts: [1005, 2500, 3010] },
  { ...base, name: "turns", seed: 7, night: 900, cap: 3, dt: 0.25, steps: 4000, screen: "plain", avoid: [[30, 10, 50, 14]], celebrate: [400, 1400, 2400], every: 200 },
  { ...base, name: "hidden", seed: 5, ids: ["bird", "owl", "butterfly"], night: -1, screen: "plain", depths: 4, parts: [50, 3000] },
  { ...base, name: "composer", seed: 3, night: -1, screen: "pin", depths: 2, avoid: [[45, 68, 138, 80]], celebrate: [2000], pauses: [[700, 900], [3000, 3100]], parts: [600, 800, 4000] },
  { ...base, name: "opened still", seed: 12, night: -1, screen: "pin", depths: 3, avoid: [[45, 68, 138, 80]], pauses: [[0, 400]], steps: 2400, every: 100, parts: [0, 200] },
  { ...base, name: "decorations", seed: 2026, night: 2000, decor: 2026, celebrate: [1500, 4500] },
  { ...base, name: "small garden", seed: 5, decor: 5, cap: 4, dt: 0.7, steps: 2000, night: 500, every: 100 },
  {
    ...base, name: "visitors", seed: 11, screen: "plain", avoid: boxes, celebrate: [1900, 3500], parts: [401, 404, 412, 430, 2001, 4001, 4700],
    visitors: [{ step: 400, id: "gold-hare", arrive: true }, { step: 1300, id: "gold-hare", arrive: true }, { step: 2000, id: "silver-fox", arrive: true }, { step: 3000, id: "", arrive: false }, { step: 4000, id: "white-stag", arrive: true }, { step: 5000, id: "gold-hare", arrive: false }],
  },
  {
    ...base, name: "a stag through the camera", seed: 21, night: -1, screen: "pin", depths: 1, avoid: [[45, 68, 138, 80]], decor: 5, steps: 4000, every: 200, pauses: [[1002, 1200]], parts: [1001, 1100, 1210, 3000],
    visitors: [{ step: 0, id: "white-stag", arrive: false }, { step: 1000, id: "silver-fox", arrive: true }, { step: 2500, id: "white-stag", arrive: true }],
  },
];

const decorOf = new Map([[0, []], [5, obstaclesOf(5)], [2026, obstaclesOf(2026)]]);
const played = runs.map((run) => {
  const h = new Herd(run.seed);
  h.setLand(land(decorOf.get(run.decor) ?? []));
  h.setAnimals(run.ids, run.cap);
  const at: number[][] = [];
  const parts: { step: number; who: number[]; rows: number[][] }[] = [];
  let sum = 0;
  let n = 0;
  for (let i = 0; i < run.steps; i++) {
    const t = i * run.dt;
    for (const v of run.visitors) if (v.step === i) h.setVisitor(v.id || null, v.arrive);
    const night = run.night < 0 || (run.night > 0 && Math.floor(i / run.night) % 2 === 1);
    const paused = run.pauses.some(([a, b]) => i >= a && i <= b);
    if (run.pauses.some(([a]) => a === i) && i > 0) h.settle();
    h.update(t, {
      night, paused, avoid: run.avoid.map(([c0, r0, c1, r1]) => ({ c0, r0, c1, r1 })),
      project: run.screen === "none" ? undefined : run.screen === "pin" ? pin : plain,
      depthAt: run.depths < 0 ? undefined : i < run.depths ? () => 0 : patch,
      sight: run.screen === "pin" ? { cam, view, rowPx: 10 } : undefined,
    });
    if (run.celebrate.includes(i)) h.celebrate(t);
    for (const p of h.poses) {
      const row = [ALL.indexOf(p.id), p.x, p.y, p.z, p.heading, p.resting ? 1 : 0, p.perch === undefined ? -1 : p.perch % 9973, p.tall, p.size];
      // An animal that runs straight back turns half a circle, and the last bit of an arithmetic library says to which side: so while it is under way its
      // heading is left out of the sum. A heading may also differ by whole turns.
      row.forEach((x, k) => { sum += (k === 4 ? (p.resting ? Math.sin(x) + 2 * Math.cos(x) : 0) : x) * ((n++ % 89) + 1) * 1e-3; });
      if (i % run.every === 0) at.push([i, ...row.map(round)]);
    }
    if (run.parts.includes(i)) {
      const out: Mesh[] = [];
      h.meshes(cam, view, out, 10);
      parts.push({ step: i, who: h.poses.map((p) => ALL.indexOf(p.id)), rows: out.map((m) => [...(m.pose ?? []), ...m.ball, m.glint ?? 0, m.grow ?? -1, m.halo ?? 0].map((x) => Number(x.toPrecision(7)))) });
    } else if (run.visitors.length > 0) h.meshes(cam, view, [], 10);
  }
  return { ...run, sum: round(sum), at, frames: parts };
});

const spots = [[0, 0, 0], [3, 0.2, 2], [-4, 1, -3], [8, 0, 9], [1, 3, 11]].map(([x, y, z]) => {
  const f = footprintOf(pin, x, y, z, 0.5, 0.8);
  return [x, y, z, rowsAcross(cam, view, { x, y, z }, 0.8, 10), boostFor(cam, view, { x, y, z }, 0.3, 10), boostFor(cam, view, { x, y, z }, 0.5, 10, 17), ...(f ? [f.c0, f.r0, f.c1, f.r1] : [0, 0, 0, 0])].map(round);
});
const out = {
  cam: [cam.yaw, cam.pitch, cam.dist, ...cam.target, cam.focal, cam.halfW, cam.halfH], spots,
  perches: perchesOf(shape).map((p) => [p.limb, ...[p.x, p.y, p.z].map(round)]),
  decor: [5, 2026].map((seed) => ({ seed, circles: (decorOf.get(seed) ?? []).map((o) => [o.x, o.z, o.r, o.tall].map((x) => Number(x.toPrecision(17)))) })),
  runs: played,
};
mkdirSync("pkg/scene/vectors", { recursive: true });
const text = JSON.stringify(out);
writeFileSync("pkg/scene/vectors/herd.json", `${text}\n`);
console.log(`herd.json ${(text.length / 1024).toFixed(0)} KB, ${played.length} runs`);
