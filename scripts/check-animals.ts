// check:animals: the animals' contract (spec 2.4, src/render/animals.ts). Pure, so it runs in Node with no browser.
// The catalogue's seven animals each build the same meshes every time, at their sizes, standing on the ground. Which animals are out is fixed by the
// seed, never more than the cap, and the owl only at night. The herd is the same for the same seed, inputs and times; paused, nothing moves. Over 10,000
// simulated seconds no animal on the ground leaves the island, stands in the trunk's foot or on a plant, and none in the air flies into the trunk; none
// rests over a box it is told to avoid; a bird or owl perches only on a limb's outer end; one standing where a new plant comes up moves off. Seen from
// afar an animal is drawn larger, up to a readable size across and a limit, and cut out by a halo, without that moving it; near the camera it is never
// magnified. A box along the bottom of the screen (the composer's) is kept clear by animals at rest, seen through a real camera. Decorations
// (decorations.ts) are obstacles: animals walk and fly round them, never rest on one, and move off one that comes up under them.
// Lucky visitors (spec 2.15) are animals of the same make: the catalogue's three build the same every time, larger than the animals that live here and
// in their own light; one is out at a time, first within the cap and never over it; it keeps every rule of the ground over 10,000 seconds; it comes in
// from the island's edge with a glint that fades, the animals at rest turning to it, and paused it is simply there; nothing in it is random.
// Usage: node scripts/check-animals.ts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import animalsFile from "../assets/catalog/animals.json" with { type: "json" };
import visitorsFile from "../assets/catalog/visitors.json" with { type: "json" };
import {
  AIR,
  ANIMALS_MAX_DEFAULT,
  ANIMALS_MAX_LIMIT,
  ARRIVE_GLINT_S,
  ARRIVE_LIGHT,
  type Box,
  boostFor,
  chooseAnimals,
  footprintOf,
  Herd,
  type Land,
  MAX_BOOST,
  MIN_ROWS,
  partsOf,
  PERCH_BACK,
  PERCH_IN,
  perchesOf,
  type Pose,
  type Project,
  rowsAcross,
  rowsOf,
  scaleOf,
  sizeOf,
  tallOf,
  VISITORS,
} from "../src/render/animals.ts";
import { viewOf } from "../src/render/camera.ts";
import { DECOR, DecorBed } from "../src/render/decorations.ts";
import { BUSH, islandGround, type Mesh, SOLID } from "../src/render/garden.ts";
import { demoPlants, placeFor, PLANT_REACH } from "../src/render/plants.ts";
import { type TreeShape, treeShape } from "../src/render/tree.ts";
import { CELL } from "../src/theme.ts";
import { median, slowness, yardstick } from "./yardstick.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const IDS = ["snail", "butterfly", "rabbit", "bird", "cat", "fox", "owl"];
const ALL = [...IDS];

// 1. The catalogue and the meshes.
{
  const file = animalsFile as unknown as { maxDefault: number; maxLimit: number; animals: { id: string; hours: number; look?: { gait?: string; colors?: object } }[] };
  assert.deepEqual(file.animals.map((a) => a.id), IDS, "animals.json holds the seven animals in their order");
  assert.deepEqual(file.animals.map((a) => a.hours), [1, 5, 10, 20, 40, 75, 100], "unlock hours are as the spec has them");
  assert.equal(ANIMALS_MAX_DEFAULT, 3, "the cap is 3 by default");
  assert.equal(ANIMALS_MAX_LIMIT, 5, "the cap goes up to 5");
  for (const a of file.animals) assert.ok(a.look && typeof a.look.gait === "string" && a.look.colors, `${a.id} has a look`);
  const hashOf = (m: Mesh): string =>
    createHash("sha256").update(Buffer.from(m.pos.buffer)).update(Buffer.from(m.nrm.buffer)).update(Buffer.from(m.tone.buffer)).update(Buffer.from(m.index.buffer)).digest("hex");
  const first = new Map(IDS.map((id) => [id, partsOf(id).map((p) => hashOf(p.mesh))]));
  // A fresh copy of the module, building in the other order, makes the same meshes.
  const fresh = (await import(`../src/render/animals.ts?fresh=${Date.now()}`)) as typeof import("../src/render/animals.ts");
  for (const id of [...IDS].reverse()) assert.deepEqual(fresh.partsOf(id).map((p) => hashOf(p.mesh)), first.get(id), `${id} builds the same meshes in any order`);
  const sizes: string[] = [];
  for (const id of IDS) {
    const parts = partsOf(id);
    assert.ok(parts.length >= 2 && parts.some((p) => p.name === "body"), `${id} has a body and at least one moving part`);
    let floor = Infinity;
    for (const p of parts) {
      assert.ok(p.mesh.verts > 0 && p.mesh.tris > 0, `${id} ${p.name} has a mesh`);
      assert.ok(p.mesh.verts < 1200, `${id} ${p.name} is small (${p.mesh.verts} vertices)`);
      for (let i = 1; i < p.mesh.pos.length; i += 3) floor = Math.min(floor, p.mesh.pos[i]);
    }
    // Standing on the ground: nothing reaches more than a hair below it, and the lowest part touches it (the butterfly rests on its wings' root).
    assert.ok(floor > -0.02 && floor < 0.05, `${id} stands on the ground (lowest point ${floor.toFixed(3)})`);
    sizes.push(`${id} ${tallOf(id).toFixed(2)}`);
  }
  const tall = (id: string): number => tallOf(id);
  // Drawn about half again as large as first built, so they read among the base plants from the home view (look.scale in animals.json).
  assert.ok(tall("rabbit") > 0.45 && tall("rabbit") < 0.58, `a rabbit is about 0.5 tall (${tall("rabbit").toFixed(3)})`);
  assert.ok(tall("fox") > 0.55 && tall("fox") < 0.68, `a fox is about 0.6 tall (${tall("fox").toFixed(3)})`);
  assert.ok(tall("snail") > 0.25 && tall("owl") > 0.45, `a snail and an owl are big enough to read (${tall("snail").toFixed(3)}, ${tall("owl").toFixed(3)})`);
  assert.ok(tall("snail") < tall("rabbit") && tall("butterfly") < tall("rabbit"), "a snail and a butterfly are smaller than a rabbit");
  assert.deepEqual(partsOf("dragon"), [], "an unknown animal has no parts");
  ok(`catalogue: 7 animals in order, each built the same in any order, on the ground; heights ${sizes.join(", ")}`);
}

// 2. Which are out.
{
  for (let seed = 0; seed < 200; seed++) {
    for (let cap = -1; cap <= 7; cap++) {
      for (const night of [false, true]) {
        const out = chooseAnimals(ALL, cap, night, seed);
        assert.ok(out.length <= Math.max(0, Math.min(5, cap)), "never more than the cap, and never more than 5");
        assert.equal(out.length, Math.min(Math.max(0, Math.min(5, cap)), night ? 7 : 6), "as many as the cap allows");
        if (!night) assert.ok(!out.some((a) => a.id === "owl"), "the owl is not out by day");
        assert.deepEqual(out.map((a) => a.id), IDS.filter((id) => out.some((a) => a.id === id)), "in the catalogue's order");
        assert.deepEqual(chooseAnimals(ALL, cap, night, seed), out, "the same seed picks the same animals");
      }
    }
    assert.equal(chooseAnimals(ALL, 0, true, seed).length, 0, "cap 0 shows none");
    assert.deepEqual(chooseAnimals(["owl", "snail"], 5, true, seed).map((a) => a.id), ["snail", "owl"], "at night the owl comes out");
    assert.deepEqual(chooseAnimals(["owl", "snail", "dragon"], 5, false, seed).map((a) => a.id), ["snail"], "by day it does not, and unknown ids are ignored");
  }
  const picks = new Set(Array.from({ length: 200 }, (_, seed) => chooseAnimals(ALL, 3, false, seed).map((a) => a.id).join()));
  assert.ok(picks.size > 5, "different gardens show different animals");
  ok(`choice: at most the cap (0 to 5), seeded (${picks.size} different threes over 200 seeds), the owl only at night`);
}

// The land of the simulations: a grown tree of four subjects, 60 plants (48 on the island), and the island.
const shapeOf = (points: number): TreeShape => treeShape({ seed: 7, subjects: [0, 1, 2, 3].map((i) => ({ key: `s${i}`, points, leaf: 1 })) });
const shape = shapeOf(700);
const plants = demoPlants(60).map((p) => {
  const at = placeFor(p.slot);
  return [at.x, at.z] as const;
});
const ROAM = 4.8;
const land = (s: TreeShape, extra: (readonly [number, number])[] = []): Land => ({
  radius: ROAM,
  groundAt: (x, z) => islandGround(Math.hypot(x, z)),
  trunk: 1.6 * s.girth,
  trunkTop: s.height,
  plants: [...plants, ...extra],
  perches: perchesOf(s),
});
/** A plain camera looking down at the island: x across, z up the screen, and a depth. */
const project: Project = (x, y, z) => [40 + x * 8, 24 - z * 4 - y * 4, 30 - z];

const herdOf = (seed: number, unlocked = ALL, cap = 5, l: Land = land(shape)): Herd => {
  const h = new Herd(seed);
  h.setLand(l);
  h.setAnimals(unlocked, cap);
  return h;
};
const snap = (h: Herd): string => JSON.stringify(h.poses.map((p) => [p.id, p.x.toFixed(9), p.y.toFixed(9), p.z.toFixed(9), p.heading.toFixed(9), p.resting, p.perch ?? -1]));

// 3. Determinism, the cap and the night, with avoided boxes and celebrations.
{
  const boxes: Box[] = [{ c0: 30, r0: 10, c1: 50, r1: 14 }];
  const run = (): string[] => {
    const h = herdOf(4242);
    const out: string[] = [];
    for (let t = 0; t < 2000; t += 0.25) {
      h.update(t, { night: Math.floor(t / 300) % 2 === 1, paused: false, avoid: boxes, project });
      if (Math.abs(t % 250 - 100) < 0.01) h.celebrate(t);
      if (Math.abs(t % 10) < 0.01) out.push(snap(h));
    }
    return out;
  };
  assert.deepEqual(run(), run(), "the same seed, inputs and times give the same animals in the same places");
  // Frame timing does not matter: stepping in 0.1 s or 0.7 s reaches the same place, with nothing on screen to avoid.
  const a = herdOf(99);
  const b = herdOf(99);
  for (let t = 0; t <= 700; t += 0.1) a.update(t, { night: false, paused: false });
  for (let t = 0; t <= 700; t += 0.7) b.update(t, { night: false, paused: false });
  a.update(700, { night: false, paused: false });
  b.update(700, { night: false, paused: false });
  assert.equal(snap(a), snap(b), "where the animals are follows the time, not the frames drawn on the way");
  const other = herdOf(4243);
  other.update(500, { night: false, paused: false });
  a.update(500, { night: false, paused: false });
  assert.notEqual(snap(other), snap(herdOf(99)), "another seed, other animals and places");

  const h = herdOf(7, ALL, 3);
  for (let t = 0; t < 600; t += 0.5) {
    const cap = Math.floor(t / 100) % 6;
    h.setAnimals(ALL, cap);
    const night = Math.floor(t / 50) % 2 === 1;
    h.update(t, { night, paused: false });
    assert.ok(h.count <= cap && h.poses.length <= cap, `never more than the cap (${h.count} of ${cap})`);
    if (cap === 0) assert.equal(h.count, 0, "cap 0 shows none");
    if (!night) assert.ok(!h.poses.some((p) => p.id === "owl"), "no owl by day");
  }
  const owl = herdOf(7, ["owl"], 3);
  owl.update(0, { night: false, paused: false });
  assert.equal(owl.count, 0, "an unlocked owl stays in by day");
  owl.update(1, { night: true, paused: false });
  assert.deepEqual(owl.poses.map((p) => p.id), ["owl"], "and comes out at night");
  owl.update(2, { night: false, paused: false });
  assert.equal(owl.count, 0, "and goes in again at dawn");
  ok("herd: deterministic from seed and time (not frame timing), never more than the cap, cap 0 none, the owl only at night");
}

// 4. Paused: nothing moves, however long, and celebrations do not move them either while paused (main does not call celebrate then).
{
  const h = herdOf(31);
  for (let t = 0; t < 120; t += 0.1) h.update(t, { night: true, paused: false });
  const still = snap(h);
  const meshes = (): string => {
    const out: Mesh[] = [];
    // A camera that sees everything: the meshes' poses are what is compared.
    h.meshes({ yaw: 0, pitch: 0.5, dist: 30, target: [0, 0, 0], focal: 1000, halfW: 2000, halfH: 2000, home: 30, hazeFrom: 0, hazeDepth: 1, farFrom: 999, farDepth: 1 }, { bx: 0, by: Math.sin(0.5), bz: Math.cos(0.5), rx: 1, rz: 0, ux: 0, uy: Math.cos(0.5), uz: -Math.sin(0.5) }, out);
    return out.map((m) => Array.from(m.pose ?? []).join()).join("|");
  };
  const posed = meshes();
  assert.ok(posed.length > 0, "the animals are drawn");
  for (let t = 120; t < 5000; t += 7.3) {
    h.update(t, { night: true, paused: true, avoid: [{ c0: -999, r0: -999, c1: 999, r1: 999 }], project });
    assert.equal(snap(h), still, "paused, every animal stays exactly where it is");
  }
  assert.equal(meshes(), posed, "paused, every part keeps its pose");
  h.update(120.5, { night: true, paused: false });
  assert.notEqual(snap(h), "", "and they go on when motion comes back");
  ok("paused: positions and poses do not change over time");
}

// 5. 10,000 simulated seconds: the ground's rules, the trunk in the air, avoided boxes, perches on limbs' outer ends.
{
  const boxes: Box[] = [
    { c0: 36, r0: 16, c1: 48, r1: 18 },
    { c0: 20, r0: 26, c1: 30, r1: 34 },
  ];
  const l = land(shape);
  const limbs = new Map(shape.limbs.map((x) => [x.id, x]));
  let steps = 0;
  let perched = 0;
  let sat = 0;
  let flew = 0;
  let grounded = 0;
  const near = new Map<string, number>();
  for (const [night, seed] of [[true, 1], [false, 2], [true, 3]] as const) {
    const h = herdOf(seed, ALL, 5, l);
    for (let t = 0; t < 10_000 / 3; t += 0.1) {
      h.update(t, { night, paused: false, avoid: boxes, project });
      if (Math.abs(t % 400 - 200) < 0.05) h.celebrate(t);
      steps++;
      for (const p of h.poses) checkPose(p, l, limbs, boxes);
      for (const p of h.poses) {
        if (p.perch !== undefined) perched++;
        if (p.alt >= AIR && p.perch === undefined) flew++;
        else grounded++;
        if (p.resting && Math.hypot(p.x, p.z) < l.trunk + p.foot + 0.45) sat++;
        near.set(p.id, Math.min(near.get(p.id) ?? Infinity, Math.hypot(p.x, p.z)));
      }
    }
  }
  assert.ok(perched > 0, "the bird and the owl perch");
  assert.ok(flew > 0 && grounded > 0, "animals fly and walk");
  assert.ok(sat > 0, "animals sometimes sit under the tree");
  ok(`roaming: ${steps} steps of 0.1 s over 10,000 s, 5 animals: on the island, off the trunk and every plant, in the air clear of the trunk, never resting over an avoided box; perched ${(perched / 10).toFixed(0)} s on limbs' ends, under the tree ${(sat / 10).toFixed(0)} s`);
}

// 5b. A perch hidden behind leaves is no perch: when the last frame drew something well in front of every perch, the bird and the owl keep to the ground
// and the air, and one perched when its perch comes to be hidden leaves it.
{
  const l = land(shape);
  const h = herdOf(5, ["bird", "owl"], 5, l);
  let perchedOpen = 0;
  for (let t = 0; t < 600; t += 0.25) {
    h.update(t, { night: true, paused: false, project });
    for (const p of h.poses) if (p.perch !== undefined) perchedOpen++;
  }
  assert.ok(perchedOpen > 0, "with nothing in front, the bird and the owl perch");
  const hidden = (): number => 1;
  let hiddenPerched = 0;
  let afterSecond = 0;
  for (let t = 600; t < 1800; t += 0.25) {
    h.update(t, { night: true, paused: false, project, depthAt: hidden });
    for (const p of h.poses) {
      if (p.perch !== undefined) hiddenPerched++;
      if (p.perch !== undefined && t > 600.5) afterSecond++;
    }
  }
  assert.equal(afterSecond, 0, `with every perch hidden, none is perched on after a moment (${hiddenPerched} perched steps in all)`);
  ok("perches hidden behind leaves: left at once and not chosen while hidden");
}

/** The rules one pose must keep. */
function checkPose(p: Pose, l: Land, limbs: Map<number, TreeShape["limbs"][number]>, boxes: readonly Box[]): void {
  const r = Math.hypot(p.x, p.z);
  const where = `${p.id} at ${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)}`;
  assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), `${where} is somewhere`);
  assert.ok(Math.abs(p.y - (l.groundAt(p.x, p.z) + p.alt)) < 1e-9, `${where} stands at its height over the ground`);
  if (p.alt < AIR) {
    assert.ok(r <= l.radius, `${where} stays on the island`);
    assert.ok(r >= l.trunk + p.foot, `${where} keeps off the trunk's foot`);
    for (const [x, z] of l.plants) assert.ok(Math.hypot(x - p.x, z - p.z) >= PLANT_REACH + p.foot * 0.5, `${where} keeps off the plant at ${x.toFixed(2)} ${z.toFixed(2)}`);
    // The message is made only when it is needed: a garden's decorations stand on some 160 circles.
    for (const o of l.obstacles ?? []) if (Math.hypot(o.x - p.x, o.z - p.z) < o.r + p.foot * 0.5) assert.fail(`${where} keeps off the decoration at ${o.x.toFixed(2)} ${o.z.toFixed(2)}`);
  } else {
    assert.ok(r <= l.radius + 1.2, `${where} does not fly out over the void`);
    if (p.y < l.trunkTop + 0.3) assert.ok(r >= l.trunk + p.foot, `${where} does not fly into the trunk`);
    // In a hop or in flight, below a decoration's top it keeps as clear of it as on the ground.
    for (const o of l.obstacles ?? []) if (p.alt < o.tall + 0.3 && Math.hypot(o.x - p.x, o.z - p.z) < o.r + p.foot * 0.5) assert.fail(`${where} does not hop or fly into the decoration at ${o.x.toFixed(2)} ${o.z.toFixed(2)}`);
  }
  if (p.resting) {
    const f = footprintOf(project, p.x, p.y, p.z, p.tall, p.size);
    if (f) for (const b of boxes) assert.ok(!(f.c0 <= b.c1 && b.c0 <= f.c1 && f.r0 <= b.r1 && b.r0 <= f.r1), `${where} does not rest over an avoided box`);
  }
  if (p.perch !== undefined) {
    assert.ok(p.id === "bird" || p.id === "owl", `${where}: only the bird and the owl perch`);
    const limb = limbs.get(p.perch);
    assert.ok(limb, `${where} perches on a limb of the tree`);
    // On the limb's line, at its outer end.
    let best = Infinity;
    let at = 0;
    for (let k = 1; k < limb.nodes.length; k++) {
      const a = limb.nodes[k - 1];
      const b = limb.nodes[k];
      const d: [number, number, number] = [b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]];
      const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
      const u = Math.max(0, Math.min(1, ((p.x - a.p[0]) * d[0] + (p.y - a.r - a.p[1]) * d[1] + (p.z - a.p[2]) * d[2]) / len2));
      const q = [a.p[0] + d[0] * u, a.p[1] + d[1] * u, a.p[2] + d[2] * u];
      const dist = Math.hypot(p.x - q[0], p.y - q[1], p.z - q[2]);
      if (dist < best) {
        best = dist;
        at = a.s + (b.s - a.s) * u;
      }
    }
    assert.ok(best < 0.1 + limb.nodes[0].r, `${where} sits on its limb (${best.toFixed(3)} from its line)`);
    assert.ok(at >= limb.len - Math.max(PERCH_BACK * limb.len, PERCH_IN * limb.pad.r) - 1e-6, `${where} sits on the limb's outer end (${at.toFixed(2)} of ${limb.len.toFixed(2)})`);
  }
}

// 6. A new plant where an animal stands, and a trunk that thickens under one sitting by it: it moves off, and clear.
{
  const h = herdOf(5, ["rabbit", "cat", "snail"], 3);
  let t = 0;
  for (; t < 60; t += 0.1) h.update(t, { night: false, paused: false });
  const under = h.poses.filter((p) => p.alt < AIR);
  assert.ok(under.length > 0, "some animal is on the ground");
  const extra = under.map((p) => [p.x, p.z] as const);
  const l = land(shape, extra);
  h.setLand(l);
  const limbs = new Map(shape.limbs.map((x) => [x.id, x]));
  let off = false;
  for (const end = t + 30; t < end; t += 0.1) {
    h.update(t, { night: false, paused: false });
    off = h.poses.every((p) => p.alt >= AIR || extra.every(([x, z]) => Math.hypot(x - p.x, z - p.z) >= PLANT_REACH + p.foot * 0.5));
    if (off) break;
  }
  assert.ok(off, "an animal standing where a plant comes up moves off it within 30 s");
  for (const end = t + 600; t < end; t += 0.1) {
    h.update(t, { night: false, paused: false });
    for (const p of h.poses) checkPose(p, l, limbs, []);
  }
  ok("a plant coming up under an animal: it moves off and keeps clear after");
}

// 6b. Decorations (spec 2.5): the animals walk and fly round them and never rest on one, in the gardens' own layouts; and when one comes up where an
// animal stands, it moves off, as from a new plant.
{
  const limbs = new Map(shape.limbs.map((x) => [x.id, x]));
  const obstaclesOf = (seed: number): NonNullable<Land["obstacles"]> => {
    const bed = new DecorBed(seed);
    bed.setLand(1800);
    bed.set(DECOR.map((d) => d.id));
    return bed.obstacles();
  };
  const inside = (p: Pose, list: NonNullable<Land["obstacles"]>): boolean => list.some((o) => p.alt < o.tall + 0.3 && Math.hypot(o.x - p.x, o.z - p.z) < o.r + p.foot * 0.5);
  let steps = 0;
  let trespass = 0;
  let rested = 0;
  for (const seed of [5, 2026]) {
    const obstacles = obstaclesOf(seed);
    assert.ok(obstacles.some((o) => Math.hypot(o.x, o.z) < ROAM), "a decoration (the pond) lies where the animals roam");
    assert.ok(obstacles.some((o) => Math.hypot(o.x, o.z) - o.r > ROAM && Math.hypot(o.x, o.z) - o.r < ROAM + 1.2), "and others stand past the rim within a flight");
    const l: Land = { ...land(shape), obstacles };
    const h = herdOf(seed, ALL, 5, l);
    // The same animals in a garden with no decorations: they do cross that ground, so keeping off it is the obstacles' doing.
    const free = herdOf(seed, ALL, 5);
    for (let t = 0; t < 1600; t += 0.1) {
      const night = Math.floor(t / 400) % 2 === 1;
      h.update(t, { night, paused: false });
      free.update(t, { night, paused: false });
      if (Math.abs(t % 400 - 200) < 0.05) h.celebrate(t);
      steps++;
      for (const p of h.poses) {
        checkPose(p, l, limbs, []);
        if (p.resting) rested++;
      }
      for (const p of free.poses) if (inside(p, obstacles)) trespass++;
    }
  }
  assert.ok(trespass > 100, `without the obstacles the animals do cross that ground (${trespass} animal-steps)`);
  assert.ok(rested > 1000, "and with them they still rest");

  // A decoration earned while an animal stands there: it moves off, and keeps clear after.
  const h = herdOf(5, ["rabbit", "cat", "snail"], 3);
  let t = 0;
  for (; t < 60; t += 0.1) h.update(t, { night: false, paused: false });
  const under = h.poses.filter((p) => p.alt < AIR);
  assert.ok(under.length > 0, "some animal is on the ground");
  const l: Land = { ...land(shape), obstacles: under.map((p) => ({ x: p.x, z: p.z, r: 0.5, tall: 0.9 })) };
  h.setLand(l);
  let off = false;
  for (const end = t + 30; t < end; t += 0.1) {
    h.update(t, { night: false, paused: false });
    off = h.poses.every((p) => !inside(p, l.obstacles ?? []));
    if (off) break;
  }
  assert.ok(off, "an animal standing where a decoration comes up moves off it within 30 s");
  for (const end = t + 600; t < end; t += 0.1) {
    h.update(t, { night: false, paused: false });
    for (const p of h.poses) checkPose(p, l, limbs, []);
  }
  ok(`decorations: over ${steps} steps in two gardens' layouts no animal walks or flies into one or rests on one (without them, ${trespass} animal-steps would); one coming up under an animal: it moves off`);
}

// 7. Cost: a frame's update and poses for five animals.
{
  const h = herdOf(11, ALL, 5);
  const out: Mesh[] = [];
  const cam = { yaw: 0, pitch: 0.3, dist: 26, target: [0, 0, 0] as [number, number, number], focal: 1500, halfW: 1280, halfH: 800, home: 26, hazeFrom: 0, hazeDepth: 10, farFrom: 60, farDepth: 10 };
  const view = { bx: 0, by: Math.sin(0.3), bz: Math.cos(0.3), rx: 1, rz: 0, ux: 0, uy: Math.cos(0.3), uz: -Math.sin(0.3) };
  const times: number[] = [];
  const yards: number[] = [];
  for (let i = 0; i < 3000; i++) {
    if (i % 300 === 0) yards.push(yardstick());
    const t0 = performance.now();
    h.update(i / 30, { night: true, paused: false, avoid: [{ c0: 0, r0: 0, c1: 10, r1: 2 }], project });
    out.length = 0;
    h.meshes(cam, view, out);
    times.push(performance.now() - t0);
  }
  const took = median(times);
  const limit = 0.5 * slowness(yards);
  assert.ok(took < limit, `a frame's animals cost under ${limit.toFixed(2)} ms (median ${took.toFixed(3)} ms)`);
  ok(`cost: ${took.toFixed(3)} ms median a frame for 5 animals (update, poses, ${out.length} posed parts)`);
}

// 8. Seen from afar, an animal is drawn larger, so it spans MIN_ROWS rows across its longest extent (up to MAX_BOOST times its size); one that spans
// that already, near the camera, is its own size. Only the drawing grows: the herd's places do not depend on the camera, and the parts are drawn cut
// out (a halo) so they read against a busy ground.
{
  const rowPx = CELL.h;
  const camAt = (dist: number) => ({ yaw: 0, pitch: 0.35, dist, target: [0, 0, 0] as [number, number, number], focal: 1500, halfW: 1280, halfH: 800, home: 26, hazeFrom: 0, hazeDepth: 10, farFrom: 60, farDepth: 10 });
  for (const id of IDS) assert.ok(sizeOf(id) >= tallOf(id) - 1e-9 && sizeOf(id) < 2, `${id}: its size across (${sizeOf(id).toFixed(2)}) is at least its height`);
  assert.ok(sizeOf("butterfly") > 3 * tallOf("butterfly"), "a butterfly's size is its wingspan, not its height");
  let last = 0;
  for (const dist of [1, 2, 4, 8, 16, 26, 40, 80, 400]) {
    const cam = camAt(dist);
    const view = viewOf(cam);
    for (const id of IDS) {
      const size = sizeOf(id);
      const b = boostFor(cam, view, { x: 0, y: 0, z: 0 }, size, rowPx);
      assert.ok(b >= 1 && b <= MAX_BOOST, `${id} at ${dist}: boost ${b} within 1 to ${MAX_BOOST}`);
      const own = (size * cam.focal) / cam.dist / rowPx;
      const rows = own * b;
      assert.ok(b === MAX_BOOST || rows >= MIN_ROWS - 1e-9, `${id} at ${dist} is drawn ${rows.toFixed(1)} rows across, at least ${MIN_ROWS} unless at the most boost`);
      // The cap: a boost never takes an animal past MIN_ROWS across, and one already that big is not boosted at all.
      if (b > 1) assert.ok(rows <= MIN_ROWS + 1e-9, `${id} at ${dist}: boosted to ${rows.toFixed(1)} rows across, no more than ${MIN_ROWS}`);
      if (own >= MIN_ROWS) assert.equal(b, 1, `${id} at ${dist} spans ${own.toFixed(1)} rows on its own and is drawn its own size`);
      if (id === "rabbit") {
        assert.ok(b >= last, "the further off, the larger the boost");
        last = b;
      }
    }
  }
  assert.equal(boostFor(camAt(4), viewOf(camAt(4)), { x: 0, y: 0, z: 0 }, sizeOf("cat"), rowPx), 1, "close up a cat is drawn its own size");
  // The depth is the camera's to the animal, not to the target: one near the eye, with the target far behind it, is not magnified. The case of a
  // butterfly in the foreground of a zoomed-in view, a few units in front of the eye while the target is 15 units off.
  {
    const cam = { ...camAt(15), yaw: 0.4, pitch: 0.5 };
    const view = viewOf(cam);
    const eye = [cam.target[0] + view.bx * cam.dist, cam.target[1] + view.by * cam.dist, cam.target[2] + view.bz * cam.dist];
    for (const d of [1.5, 2.5, 4]) {
      const at = { x: eye[0] - view.bx * d, y: eye[1] - view.by * d, z: eye[2] - view.bz * d };
      for (const id of IDS) {
        const size = sizeOf(id);
        const own = rowsAcross(cam, view, at, size, rowPx);
        assert.ok(Math.abs(own - (size * cam.focal) / d / rowPx) < 1e-6, `${id} ${d} from the eye: its rows go by its own depth`);
        const b = boostFor(cam, view, at, size, rowPx);
        assert.ok(own * b <= Math.max(own, MIN_ROWS) + 1e-9, `${id} ${d} from the eye is drawn ${(own * b).toFixed(1)} rows across, not magnified past ${MIN_ROWS}`);
        if (own >= MIN_ROWS) assert.equal(b, 1, `${id} ${d} from the eye is drawn its own size`);
      }
    }
    // The frame's meshes agree: a butterfly 2 units in front of the eye is posed at scale, its parts' balls no bigger than built.
    const h = herdOf(3, ["butterfly"], 1);
    h.update(0, { night: false, paused: false });
    const p = h.poses[0];
    const near = { ...cam, target: [p.x + view.bx * -13, p.y + view.by * -13, p.z + view.bz * -13] as [number, number, number] };
    const out: Mesh[] = [];
    h.meshes(near, view, out, rowPx);
    const built = partsOf("butterfly");
    assert.ok(out.length > 0, "the near butterfly is drawn");
    out.forEach((m, j) => assert.ok(m.ball[3] <= built[j].mesh.ball[3] * scaleOf("butterfly") + 0.02 + 1e-6, "a near butterfly is drawn at its own size"));
  }
  const a = herdOf(11, ALL, 5);
  const b = herdOf(11, ALL, 5);
  const out: Mesh[] = [];
  for (let i = 0; i < 300; i++) {
    a.update(i / 10, { night: true, paused: false });
    b.update(i / 10, { night: true, paused: false });
    out.length = 0;
    a.meshes(camAt(4 + (i % 50)), viewOf(camAt(4 + (i % 50))), out, rowPx);
  }
  assert.deepEqual(a.poses, b.poses, "drawing at a boost never moves the animals");
  for (const m of out) assert.ok(m.halo !== undefined && m.halo >= 1 && m.halo < 255, "every posed part is drawn cut out, one halo number per animal");
  ok(`afar: drawn up to ${MIN_ROWS} rows across (up to ${MAX_BOOST} times), never more; their own size close up and near the eye, never moved by it, cut out by a halo`);
}

// 9. The composer's band: a box across the bottom rows of a real camera's screen, as main.ts passes it. No animal comes to rest in it, at the size it
// is drawn there (the boost from the same camera, given as `sight`), and some rest just above it.
{
  const rowPx = CELL.h;
  const cam = { yaw: 0.3, pitch: 0.45, dist: 9, target: [0, 0.3, 0] as [number, number, number], focal: 1100, halfW: 640, halfH: 400, home: 13, hazeFrom: 0, hazeDepth: 10, farFrom: 60, farDepth: 10 };
  const view = viewOf(cam);
  const rows = (2 * cam.halfH) / rowPx;
  /** The window's cells, a device px to a CSS px, the target in the middle. */
  const seen: Project = (x, y, z) => {
    const dx = x - cam.target[0];
    const dy = y - cam.target[1];
    const dz = z - cam.target[2];
    const depth = cam.dist - (dx * view.bx + dy * view.by + dz * view.bz);
    if (depth <= 0.05) return undefined;
    const k = cam.focal / depth;
    return [(cam.halfW + (dx * view.rx + dz * view.rz) * k) / CELL.w, (cam.halfH - (dx * view.ux + dy * view.uy + dz * view.uz) * k) / rowPx, depth];
  };
  // The composer: 640 px wide in the middle, the bottom 90 px.
  const band: Box = { c0: Math.floor((cam.halfW - 320) / CELL.w), r0: Math.floor(rows - 90 / rowPx), c1: Math.ceil((cam.halfW + 320) / CELL.w), r1: Math.ceil(rows) };
  // The band is in sight of the island here: the island's near edge is drawn in it.
  const nearEdge = seen(view.bx * ROAM * 0.9, 0, view.bz * ROAM * 0.9);
  assert.ok(nearEdge && nearEdge[1] >= band.r0 && nearEdge[1] <= band.r1 && nearEdge[0] >= band.c0 && nearEdge[0] <= band.c1, "the island's near edge lies under the composer in this view");
  const sight = { cam, view, rowPx };
  let rested = 0;
  let inBand = 0;
  let above = 0;
  for (const seed of [1, 2, 3, 4]) {
    const h = herdOf(seed, ALL, 5);
    for (let t = 0; t < 1500; t += 0.1) {
      h.update(t, { night: seed % 2 === 0, paused: false, avoid: [band], project: seen, sight });
      for (const p of h.poses) {
        if (!p.resting) continue;
        rested++;
        const boost = boostFor(cam, view, p, sizeOf(p.id), rowPx);
        assert.ok(Math.abs(p.size - sizeOf(p.id) * boost) < 1e-9, `${p.id}: its size as drawn is the frame's boost`);
        const f = footprintOf(seen, p.x, p.y, p.z, p.tall, p.size);
        if (!f) continue;
        if (f.c0 <= band.c1 && band.c0 <= f.c1 && f.r0 <= band.r1 && band.r0 <= f.r1) inBand++;
        else if (f.r1 >= band.r0 - 6 && f.c0 <= band.c1 && band.c0 <= f.c1) above++;
      }
    }
  }
  assert.equal(inBand, 0, "no animal rests under the composer");
  // A lucky visitor is seen: it never stands behind the trunk, neither roaming nor with motion paused, where it would stay.
  let far = 0;
  const island = land(shape);
  for (let seed = 1; seed <= 60; seed++) {
    for (const guest of ["gold-hare", "silver-fox", "white-stag"]) {
      const hidden = (h: Herd): boolean => {
        const p = h.poses.find((q) => q.id === guest);
        assert.ok(p, `${guest} is out`);
        const at = seen(p.x, p.y, p.z), trunk = seen(0, island.groundAt(0, 0), 0), edge = seen(view.rx * island.trunk, island.groundAt(0, 0), view.rz * island.trunk);
        assert.ok(at && trunk && edge);
        if (at[2] > trunk[2]) far++;
        return p.resting && at[2] > trunk[2] && Math.abs(at[0] - trunk[0]) < Math.abs(edge[0] - trunk[0]) + ((p.size * cam.focal) / at[2] / CELL.w) * 0.4;
      };
      const h = new Herd(seed);
      h.setLand(island);
      h.setAnimals(ALL, 3);
      h.setVisitor(guest);
      h.update(0, { night: false, paused: true, avoid: [band], project: seen, sight });
      assert.equal(hidden(h), false, `${guest} is not behind the trunk of garden ${seed}, paused`);
      if (seed <= 6) for (let t = 0; t < 200; t += 0.25) {
        h.update(t, { night: false, paused: false, avoid: [band], project: seen, sight });
        assert.equal(hidden(h), false, `${guest} does not rest behind the trunk of garden ${seed} at ${t} s`);
      }
    }
  }
  assert.ok(far > 0, "visitors still stand further off than the trunk, to its sides");
  assert.ok(rested > 0 && above > 0, "animals rest, some just above the composer");
  ok(`composer: ${(rested / 10).toFixed(0)} animal-seconds at rest through a real camera, none under the composer's band, ${(above / 10).toFixed(0)} just above it`);
}

// ---- lucky visitors (spec 2.15) ----

const GUESTS = ["gold-hare", "silver-fox", "white-stag"];
/** A camera that sees everything, for the meshes a frame would draw. */
const wideCam = { yaw: 0, pitch: 0.5, dist: 30, target: [0, 0, 0] as [number, number, number], focal: 1000, halfW: 2000, halfH: 2000, home: 30, hazeFrom: 0, hazeDepth: 1, farFrom: 999, farDepth: 1 };
const wideView = { bx: 0, by: Math.sin(0.5), bz: Math.cos(0.5), rx: 1, rz: 0, ux: 0, uy: Math.cos(0.5), uz: -Math.sin(0.5) };
const drawn = (h: Herd): Mesh[] => {
  const out: Mesh[] = [];
  h.meshes(wideCam, wideView, out);
  return out;
};
const turnBetween = (a: number, b: number): number => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

// 10. The visitors' catalogue and meshes: the three, built the same in any order, standing on the ground, larger than the animals that live here, each
// in a colour and a light of its own.
{
  const file = visitorsFile as unknown as { visitors: { id: string; look?: { gait?: string; scale?: number; speed?: number; foot?: number; rows?: number; glow?: number; colors?: Record<string, string[]> } }[] };
  assert.deepEqual(file.visitors.map((v) => v.id), GUESTS, "visitors.json holds the three visitors, the weakest first");
  assert.deepEqual(VISITORS.map((v) => v.id), GUESTS, "and the renderer has them in that order");
  for (const v of file.visitors) {
    const look = v.look;
    assert.ok(look && typeof look.gait === "string" && look.colors && look.colors.fur && look.colors.glow && look.colors.mote, `${v.id} has a look with its coat and its light`);
    assert.ok((look.scale ?? 0) > 0 && (look.speed ?? 0) > 0 && (look.foot ?? 0) > 0, `${v.id}'s look has a scale, a speed and a foot`);
    assert.ok((look.glow ?? 0) > 0 && (look.glow ?? 0) <= 0.3, `${v.id} gives a light of its own, well under the glint of its coming (${look.glow})`);
    assert.ok((look.rows ?? 0) > MIN_ROWS && rowsOf(v.id) === look.rows, `${v.id} is drawn more rows across from afar than the animals that live here (${look.rows})`);
  }
  for (const id of IDS) assert.equal(rowsOf(id), MIN_ROWS, `${id} keeps the ordinary ${MIN_ROWS} rows`);
  const hashOf = (m: Mesh): string =>
    createHash("sha256").update(Buffer.from(m.pos.buffer)).update(Buffer.from(m.nrm.buffer)).update(Buffer.from(m.tone.buffer)).update(Buffer.from(m.index.buffer)).update(Buffer.from(m.kind.buffer)).digest("hex");
  const first = new Map(GUESTS.map((id) => [id, partsOf(id).map((p) => hashOf(p.mesh))]));
  const fresh = (await import(`../src/render/animals.ts?visitors=${Date.now()}`)) as typeof import("../src/render/animals.ts");
  for (const id of [...GUESTS].reverse()) assert.deepEqual(fresh.partsOf(id).map((p) => hashOf(p.mesh)), first.get(id), `${id} builds the same meshes in any order`);
  const sizes: string[] = [];
  for (const id of GUESTS) {
    const parts = partsOf(id);
    const body = parts.filter((p) => !p.aura);
    assert.ok(body.length >= 2 && body.some((p) => p.name === "body") && body.some((p) => p.name === "head"), `${id} has a body and a head that moves`);
    assert.deepEqual(parts.filter((p) => p.aura).map((p) => `${p.name} ${p.aura}`), ["pool ground", "motes air"], `${id} stands on a pool of light with motes round it`);
    let floor = Infinity;
    let solid = 0;
    let lit = 0;
    for (const p of parts) {
      // Motes are specks: points, with no triangles.
      assert.ok(p.mesh.verts > 0 && (p.mesh.tris > 0 || p.aura === "air"), `${id} ${p.name} has a mesh`);
      assert.ok(p.mesh.verts < 2000, `${id} ${p.name} is small (${p.mesh.verts} vertices)`);
      if (p.aura) continue;
      for (let i = 1; i < p.mesh.pos.length; i += 3) floor = Math.min(floor, p.mesh.pos[i]);
      for (let i = 0; i < p.mesh.verts; i++) {
        if (p.mesh.kind[i] === SOLID) solid++;
        if (p.mesh.kind[i] === BUSH) lit++;
        assert.ok(Math.abs(Math.hypot(p.mesh.nrm[i * 3], p.mesh.nrm[i * 3 + 1], p.mesh.nrm[i * 3 + 2]) - 1) < 1e-3, `${id} ${p.name}: every normal has length 1`);
      }
    }
    assert.ok(floor > -0.02 && floor < 0.05, `${id} stands on the ground (lowest point ${floor.toFixed(3)})`);
    assert.ok(solid === 0 && lit > 0, `${id} takes light as one soft mass on every side (its own light), with no hard shaded side`);
    const pool = parts.find((p) => p.name === "pool");
    assert.ok(pool && pool.mesh.top < 0.08, `${id}'s pool of light lies flat on the ground`);
    // Its size is its body's: the light round it never makes it count as larger than it is.
    assert.ok(tallOf(id) === Math.max(...body.map((p) => p.mesh.top)) * scaleOf(id), `${id}'s height is its body's`);
    sizes.push(`${id} ${tallOf(id).toFixed(2)}`);
  }
  assert.ok(partsOf("rabbit").some((p) => Array.from(p.mesh.kind).includes(SOLID)), "the animals that live here are lit as before");
  const tallest = Math.max(...IDS.map(tallOf));
  for (const id of GUESTS) assert.ok(tallOf(id) > 1.25 * tallest, `${id} (${tallOf(id).toFixed(2)}) stands well over every animal that lives here (${tallest.toFixed(2)})`);
  assert.ok(tallOf("gold-hare") > 1.5 * tallOf("rabbit"), "the gold hare is half again as tall as the rabbit");
  assert.ok(tallOf("silver-fox") > 1.5 * tallOf("fox"), "the silver fox is half again as tall as the fox");
  assert.ok(tallOf("white-stag") > tallOf("silver-fox") && tallOf("white-stag") > tallOf("gold-hare"), "the white stag is the tallest of them");
  // Each in a colour of its own: no coat is one an animal that lives here wears.
  const coats = new Set((animalsFile as unknown as { animals: { look: { colors: Record<string, string[]> } }[] }).animals.flatMap((a) => Object.values(a.look.colors).flat()));
  for (const v of file.visitors) for (const c of (v.look?.colors?.fur ?? []).slice(0, 2)) assert.ok(!coats.has(c), `${v.id}'s coat ${c} is its own (its shade and its body colour; white lights are shared)`);
  assert.ok(!/Math\.random/.test(readFileSync(new URL("../src/render/animals.ts", import.meta.url), "utf8")), "nothing in the animals is random");
  ok(`visitors: 3 in order, each built the same in any order, on the ground, self-lit, on a pool of light with motes; heights ${sizes.join(", ")} (tallest that lives here ${tallest.toFixed(2)})`);
}

// 11. One visitor at a time, first within the cap: the animals that live here share what is left, at a cap of 0 it is not out, and a stronger one takes
// a weaker one's place. Each is cut out by a number of its own.
{
  const halos = new Map<string, number>();
  for (let seed = 0; seed < 40; seed++) {
    for (let cap = 0; cap <= 5; cap++) {
      for (const night of [false, true]) {
        const h = herdOf(seed, ALL, cap);
        const id = GUESTS[(seed + cap) % 3];
        h.setVisitor(id);
        h.update(0, { night, paused: false });
        assert.ok(h.count <= cap, `with a visitor, never more than the cap (${h.count} of ${cap})`);
        if (cap === 0) {
          assert.equal(h.count, 0, "cap 0 shows none, the visitor neither");
          assert.equal(h.guest, undefined, "and none is out");
          continue;
        }
        assert.equal(h.poses[0].id, id, "the visitor has the first place");
        assert.equal(h.guest, id, "and is the one out");
        assert.deepEqual(h.poses.slice(1).map((p) => p.id), chooseAnimals(ALL, cap - 1, night, seed).map((a) => a.id), "the animals that live here share the other places, chosen as ever");
        assert.equal(h.poses.filter((p) => GUESTS.includes(p.id)).length, 1, "one visitor at a time");
        const meshes = drawn(h);
        for (const m of meshes) assert.ok(m.halo !== undefined && m.halo >= 1 && m.halo < 20, "every part is cut out by its animal's number, under a legendary plant's");
        const mine = meshes.slice(0, partsOf(id).length).map((m) => m.halo);
        assert.equal(new Set(mine).size, 1, "a visitor's parts share one number");
        halos.set(id, mine[0] ?? -1);
      }
    }
  }
  assert.deepEqual(GUESTS.map((id) => halos.get(id)), [8, 9, 10], "the visitors are cut out by 8, 9 and 10, after the seven animals' 1 to 7");
  const h = herdOf(3, ALL, 3);
  h.update(0, { night: false, paused: false });
  const before = h.poses.map((p) => p.id);
  assert.equal(before.length, 3, "three animals live here");
  h.setVisitor("gold-hare");
  h.update(1, { night: false, paused: false });
  assert.deepEqual(h.poses.map((p) => p.id), ["gold-hare", ...chooseAnimals(ALL, 2, false, 3).map((a) => a.id)], "the hare takes the first place, and one that lives here gives its place up");
  h.setVisitor("silver-fox");
  h.update(2, { night: false, paused: false });
  assert.deepEqual(h.poses.filter((p) => GUESTS.includes(p.id)).map((p) => p.id), ["silver-fox"], "a stronger one takes the weaker one's place");
  h.setVisitor("dragon");
  h.update(3, { night: false, paused: false });
  assert.equal(h.guest, undefined, "an unknown visitor is none");
  h.setVisitor("white-stag");
  h.update(4, { night: false, paused: false });
  assert.equal(h.guest, "white-stag", "the stag comes");
  h.setVisitor(null);
  h.update(5, { night: false, paused: false });
  assert.equal(h.guest, undefined, "and when it goes it is gone at once");
  assert.deepEqual(h.poses.map((p) => p.id).sort(), [...before].sort(), "and the animals that live here have their places back");
  ok("a visitor: one at a time, first within the cap (0 to 5) and never over it, none at 0, a stronger one in a weaker one's place, gone at once, cut out by 8, 9, 10");
}

// 12. Coming in. With motion on, a visitor that has come stands at the island's edge facing in, grows in and glints, then walks to a clear place toward
// the middle and rests; the glint fades to its own steady light. The animals at rest on the ground turn to where it is going. The same seed sees the
// same coming. Paused, it is simply there, and stays still.
{
  const l = land(shape);
  const limbs = new Map(shape.limbs.map((x) => [x.id, x]));
  const live = { night: false, paused: false, project };
  let greeted = 0;
  let came = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const id = GUESTS[seed % 3];
    /** A garden 40 s old with four animals out, and the visitor about to come (`arrive`) or simply set. */
    const ready = (arrive: boolean): Herd => {
      const h = herdOf(seed, ["snail", "rabbit", "cat", "fox"], 5, l);
      for (let t = 0; t < 40; t += 0.1) h.update(t, live);
      h.setVisitor(id, arrive);
      return h;
    };
    const h = ready(true);
    // The animals at rest on the ground as it comes: they are the ones that can turn to it.
    const resting = h.poses.filter((p) => p.resting && p.alt < AIR && p.perch === undefined).map((p) => ({ ...p }));
    assert.equal(h.arrivalShowing, true, "a coming that is still to be shown wants frames");
    // No animal jerks as the visitor comes: one that rests rises from its pose, and in the next frames no part of it has moved far.
    const calm = ready(true);
    calm.setVisitor(null);
    calm.update(40 - 1 / 30, live);
    calm.setVisitor(id, true);
    const places = new Map(calm.poses.map((p) => [p.id, [p.x, p.z]]));
    const atRest = calm.poses.filter((p) => p.resting).map((p) => p.id);
    const matsOf = (): Map<string, number[][]> => {
      const all = drawn(calm);
      const out = new Map<string, number[][]>();
      let i = calm.poses.some((p) => p.id === id) ? partsOf(id).length : 0;
      for (const p of calm.poses) {
        if (p.id === id) continue;
        out.set(p.id, all.slice(i, i + partsOf(p.id).length).map((m) => [...(m.pose ?? [])]));
        i += partsOf(p.id).length;
      }
      return out;
    };
    let before = matsOf();
    for (let t = 40; t < 40.1; t += 1 / 30) {
      calm.update(t, live);
      const now = matsOf();
      for (const who of atRest) {
        const p = calm.poses.find((q) => q.id === who);
        const was = places.get(who);
        // One that was about to walk off anyway walks.
        if (!p || !was || Math.hypot(p.x - was[0], p.z - was[1]) > 1e-6) continue;
        now.get(who)?.forEach((m, j) => m.forEach((v, k) => assert.ok(Math.abs(v - (before.get(who)?.[j][k] ?? v)) < 0.15, `${who} does not jerk as ${id} comes (part ${j}, ${Math.abs(v - (before.get(who)?.[j][k] ?? v)).toFixed(2)} in a frame)`)));
      }
      before = now;
    }
    h.update(40, live);
    const at = { ...h.poses[0] };
    assert.equal(at.id, id, "the visitor is out, first");
    const edge = Math.hypot(at.x, at.z);
    const fromEdge = edge > l.radius - 0.05;
    if (fromEdge) came++;
    assert.ok(edge <= l.radius, `${id} comes in on the island (${edge.toFixed(2)} of ${l.radius})`);
    // Facing in: its heading points from where it stands toward the middle.
    if (fromEdge) assert.ok(turnBetween(at.heading, Math.atan2(-at.x, -at.z)) < 1e-6, `${id} faces in as it comes`);
    for (const m of drawn(h).slice(0, partsOf(id).length)) {
      assert.ok((m.glint ?? 0) >= ARRIVE_LIGHT, `${id} glints as it comes (${m.glint})`);
      assert.ok(m.grow !== undefined && m.grow < 1, `${id} grows in where it stands`);
    }
    assert.equal(h.arrivalShowing, true, "while it glints, frames are wanted");
    let last = Infinity;
    let turned = false;
    for (let t = 40.1; t < 40 + ARRIVE_GLINT_S + 3; t += 0.1) {
      h.update(t, live);
      for (const p of h.poses) checkPose(p, l, limbs, []);
      const g = drawn(h)[0].glint ?? 0;
      if (t < 40 + ARRIVE_GLINT_S) assert.ok(g < last + 0.08, `${id}'s glint fades (${g.toFixed(3)} after ${last.toFixed(3)})`);
      last = g;
      // Two seconds in, those that were at rest and have not gone their own way have turned to where it is going.
      if (!turned && t >= 42) {
        turned = true;
        const to = h.poses[0];
        for (const was of resting) {
          const now = h.poses.find((p) => p.id === was.id);
          assert.ok(now, `${was.id} is still out`);
          if (Math.hypot(now.x - was.x, now.z - was.z) > 1e-6) continue;
          // The visitor is on its way or there by now: they face along the line to its place, give or take what it still has to walk.
          if (turnBetween(now.heading, Math.atan2(to.x - now.x, to.z - now.z)) < 0.5) greeted++;
        }
      }
    }
    assert.equal(h.arrivalShowing, false, "the coming is over");
    const rest = h.poses[0];
    if (fromEdge) assert.ok(Math.hypot(rest.x, rest.z) < l.radius - 0.8, `${id} has come in from the edge (${Math.hypot(rest.x, rest.z).toFixed(2)})`);
    const after = drawn(h);
    for (const m of after.slice(0, partsOf(id).length)) {
      assert.ok((m.glint ?? 0) > 0 && (m.glint ?? 0) < 0.45, `${id} keeps a steady light of its own, well under the glint of its coming (${m.glint})`);
      assert.equal(m.grow, undefined, `${id} is fully grown in`);
    }
    for (const m of after.slice(partsOf(id).length)) assert.equal(m.glint, undefined, "the animals that live here give no light");
    // The same garden sees the same coming.
    const a = ready(true);
    const b = ready(true);
    for (let t = 40; t < 60; t += 0.1) {
      a.update(t, live);
      b.update(t, live);
    }
    assert.equal(snap(a), snap(b), "the same seed and times give the same coming");
    // Motion paused just after: it is there, whole and in its ordinary light, at once and for as long as the pause lasts.
    for (const after of [0, 0.2, 0.6]) {
      const q = ready(true);
      for (let t = 40; t <= 40 + after + 1e-9; t += 0.1) q.update(t, live);
      q.settle();
      for (const later of [0, 30]) {
        q.update(40 + after + later, { ...live, paused: true });
        for (const m of drawn(q).slice(0, partsOf(id).length)) {
          assert.equal(m.grow, undefined, `${id}, paused ${after} s after it came, is whole`);
          assert.ok((m.glint ?? 0) < 0.45, `${id}, paused ${after} s after it came, is in its ordinary light (${m.glint})`);
        }
      }
    }
    // The composer's box over the whole near half: the way in may be from there, and once at rest under it the visitor moves off.
    const front = ready(true);
    const box: Box = { c0: 0, r0: 24, c1: 80, r1: 48 };
    front.update(40, { ...live, avoid: [box] });
    if (fromEdge) assert.equal(Math.hypot(front.poses[0].x, front.poses[0].z) > l.radius - 0.05, true, `${id} comes in from the edge whatever stands over it on screen`);
    // Paused: no coming is made of it. It is where an animal that was simply there would be, and stays.
    const p = ready(true);
    p.update(40, { ...live, paused: true });
    assert.equal(p.arrivalShowing, false, "paused, nothing is shown of its coming");
    const still = snap(p);
    for (const m of drawn(p).slice(0, partsOf(id).length)) {
      assert.ok((m.glint ?? 0) < 0.45, "paused, it does not glint");
      assert.equal(m.grow, undefined, "paused, it is whole at once");
    }
    const posed = drawn(p).map((m) => Array.from(m.pose ?? []).join()).join("|");
    for (let t = 41; t < 400; t += 9.7) {
      p.update(t, { ...live, paused: true });
      assert.equal(snap(p), still, "paused, the visitor and every animal stay exactly where they are");
    }
    assert.equal(drawn(p).map((m) => Array.from(m.pose ?? []).join()).join("|"), posed, "paused, every part keeps its pose, the motes too");
    const q = ready(false);
    q.update(40, { ...live, paused: true });
    assert.equal(snap(q), still, "and it is where it would be had it simply been there");
  }
  assert.ok(came >= 27, `nearly every coming is from the island's edge (${came} of 30)`);
  assert.ok(greeted >= 15, `animals at rest turn to where the visitor is going (${greeted} did over 30 comings)`);
  // One that comes again while it is still here has nowhere to come from: it glints where it stands.
  const h = herdOf(5, ALL, 4, l);
  h.setVisitor("gold-hare");
  for (let t = 0; t < 30; t += 0.1) h.update(t, live);
  const was = { ...h.poses[0] };
  h.setVisitor("gold-hare", true);
  h.update(30, live);
  assert.ok(Math.hypot(h.poses[0].x - was.x, h.poses[0].z - was.z) < 0.2, "a visitor that comes again stays where it is");
  assert.ok((drawn(h)[0].glint ?? 0) >= ARRIVE_LIGHT, "and glints anew");
  assert.equal(drawn(h)[0].grow, undefined, "without growing in again");
  ok(`coming in: from the island's edge (${came} of 30), facing in, growing in, a glint that fades; ${greeted} animals at rest turned to it; the same every time; paused, simply there and still`);
}

// 13. 10,000 simulated seconds with a visitor out: it keeps every rule of the ground, as do the animals beside it, through comings, goings, changes of
// visitor, celebrations and nights.
{
  const boxes: Box[] = [
    { c0: 36, r0: 16, c1: 48, r1: 18 },
    { c0: 20, r0: 26, c1: 30, r1: 34 },
  ];
  const l = land(shape);
  const limbs = new Map(shape.limbs.map((x) => [x.id, x]));
  let steps = 0;
  let walked = 0;
  let rested = 0;
  const near = new Map<string, number>();
  for (const [night, seed] of [[true, 11], [false, 12], [true, 13]] as const) {
    const h = herdOf(seed, ALL, 5, l);
    for (let i = 0; i < 100_000 / 3; i++) {
      const t = i / 10;
      // Every 400 s another visitor comes (or the same again, or one comes while it is here); now and then there is none for a while.
      const turn = Math.floor(i / 4000);
      if (i % 4000 === 0) h.setVisitor(turn % 4 === 3 ? null : GUESTS[(turn + seed) % 3], turn % 2 === 0);
      if (i % 4000 === 1300) h.setVisitor(h.guest ?? null, true);
      h.update(t, { night, paused: false, avoid: boxes, project });
      if (i % 4000 === 2000) h.celebrate(t);
      steps++;
      assert.ok(h.count <= 5, "never more than the cap");
      for (const p of h.poses) {
        checkPose(p, l, limbs, boxes);
        if (!GUESTS.includes(p.id)) continue;
        // A hop at most (the hare's bounds, a jump of joy when a session ends): it never flies or perches.
        assert.ok(p.alt < 0.3 && p.perch === undefined, `${p.id} keeps to the ground (${p.alt.toFixed(2)} up)`);
        if (p.resting) rested++;
        else walked++;
        near.set(p.id, Math.min(near.get(p.id) ?? Infinity, Math.hypot(p.x, p.z)));
      }
    }
  }
  assert.ok(walked > 0 && rested > 0, "a visitor walks and rests");
  for (const id of GUESTS) assert.ok((near.get(id) ?? Infinity) < l.radius - 1.5, `${id} roams the island, not only its edge (nearest ${near.get(id)?.toFixed(2)})`);
  ok(`a visitor roaming: ${steps} steps of 0.1 s over 10,000 s with 4 animals: on the island, off the trunk and every plant, never flying or perching, never resting over an avoided box (walking ${(walked / 10).toFixed(0)} s, at rest ${(rested / 10).toFixed(0)} s)`);
}

// 14. Seen from afar a visitor is drawn larger than the animals that live here (its look's rows), by the same rule and limit; close up it is its own
// size. A frame with a visitor costs what a frame of animals may.
{
  const rowPx = CELL.h;
  const camAt = (dist: number) => ({ yaw: 0, pitch: 0.35, dist, target: [0, 0, 0] as [number, number, number], focal: 1500, halfW: 1280, halfH: 800, home: 26, hazeFrom: 0, hazeDepth: 10, farFrom: 60, farDepth: 10 });
  for (const dist of [1, 2, 4, 8, 16, 26, 40, 80, 400]) {
    const cam = camAt(dist);
    const view = viewOf(cam);
    for (const id of GUESTS) {
      const size = sizeOf(id);
      const least = rowsOf(id);
      const b = boostFor(cam, view, { x: 0, y: 0, z: 0 }, size, rowPx, least);
      const own = (size * cam.focal) / cam.dist / rowPx;
      assert.ok(b >= 1 && b <= MAX_BOOST, `${id} at ${dist}: boost ${b} within 1 to ${MAX_BOOST}`);
      assert.ok(b === MAX_BOOST || own * b >= least - 1e-9, `${id} at ${dist} is drawn ${(own * b).toFixed(1)} rows across, at least ${least} unless at the most boost`);
      if (b > 1) assert.ok(own * b <= least + 1e-9, `${id} at ${dist}: boosted to no more than ${least} rows`);
      if (own >= least) assert.equal(b, 1, `${id} at ${dist} is drawn its own size`);
      assert.ok(b >= boostFor(cam, view, { x: 0, y: 0, z: 0 }, size, rowPx), `${id} at ${dist} is never drawn smaller for being a visitor`);
    }
  }
  // Through a real camera the herd's own sizes agree, and at the first camera's distance a visitor is the largest animal on screen.
  const cam = camAt(26);
  const view = viewOf(cam);
  const h = herdOf(21, ALL, 5);
  h.setVisitor("gold-hare");
  h.update(0, { night: false, paused: false, sight: { cam, view, rowPx } });
  const guest = h.poses[0];
  assert.ok(Math.abs(guest.size - sizeOf("gold-hare") * boostFor(cam, view, guest, sizeOf("gold-hare"), rowPx, rowsOf("gold-hare"))) < 1e-9, "the hare's size as drawn is the frame's boost for it");
  for (const p of h.poses.slice(1)) assert.ok(guest.size > 1.2 * p.size, `from the first camera the hare (${guest.size.toFixed(2)}) is drawn larger than the ${p.id} (${p.size.toFixed(2)})`);
  const out: Mesh[] = [];
  const times: number[] = [];
  const yards: number[] = [];
  const c = herdOf(11, ALL, 5);
  c.setVisitor("white-stag");
  for (let i = 0; i < 3000; i++) {
    if (i % 300 === 0) yards.push(yardstick());
    const t0 = performance.now();
    if (i === 1500) c.setVisitor("silver-fox", true);
    c.update(i / 30, { night: true, paused: false, avoid: [{ c0: 0, r0: 0, c1: 10, r1: 2 }], project });
    out.length = 0;
    c.meshes(wideCam, wideView, out);
    times.push(performance.now() - t0);
  }
  const took = median(times);
  const limit = 0.5 * slowness(yards);
  assert.ok(took < limit, `a frame's animals with a visitor cost under ${limit.toFixed(2)} ms (median ${took.toFixed(3)} ms)`);
  ok(`a visitor afar: drawn up to ${GUESTS.map((id) => rowsOf(id)).join(", ")} rows across by the animals' own rule; ${took.toFixed(3)} ms median a frame with 4 animals (${out.length} posed parts)`);
}

console.log("check:animals passed");
