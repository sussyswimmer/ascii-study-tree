// check:plants: the base plants' contract (spec 2.3, src/render/plants.ts). Pure, so it runs in Node with no browser.
// Where a slot stands is fixed by the slot alone and never moves; plants keep their spacing, keep off the trunk and out of the lane to the first camera,
// and fill the island before the land, where they stand in beds with open turf between. Every species builds the same mesh every time, standing within
// its rarity's height and its reach. The bed keeps the mesh of every plant already shown when one is added, grows a new plant in only while motion
// runs, and keeps far plants cheap.
// Usage: node scripts/check-plants.ts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import speciesFile from "../assets/catalog/species.json" with { type: "json" };
import { Rig, viewOf } from "../src/render/camera.ts";
import { type Mesh, PALETTE, SPECK, TONES } from "../src/render/garden.ts";
import {
  buildPlant,
  CATALOG,
  demoPlants,
  GROW_IN_MS,
  groundFor,
  BED_SEATS,
  HEIGHT_BAND,
  ISLAND_CAPACITY,
  ISLAND_EDGE,
  LANE,
  LANE_DEPTH,
  MAX_SLOT,
  type PlantIn,
  PlantBed,
  placeFor,
  PLANT_CAP_VERTS,
  PLANT_NEAR,
  PLANT_REACH,
  PLANT_SPACING,
  TRUNK_CLEAR,
} from "../src/render/plants.ts";
import { ISLAND_RADIUS } from "../src/world/world.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const SLOTS = 1000;
/** The island's rim dips to this share of its radius; a plant and all it reaches stay inside it. */
const RIM = 0.935;

// 1. The catalogue: 24 species, ids and order as they were, each with a look the renderer knows.
const IDS = [
  "daisy", "clover", "tulip", "grass-tuft", "mushroom", "buttercup",
  "bluebell", "lavender", "fern", "sunflower", "poppy", "foxglove",
  "moonflower", "fire-lily", "crystal-fern", "glow-cap", "frost-iris",
  "starbloom", "aurora-orchid", "ember-rose", "tide-lotus",
  "phoenix-lily", "glasswing-sapling", "comet-vine",
];
{
  const file = (speciesFile as unknown as { species: { id: string; rarity: string; look?: unknown }[] }).species;
  assert.equal(file.length, 24, "species.json holds 24 species");
  assert.deepEqual(file.map((s) => s.id), IDS, "species ids and their order are unchanged");
  assert.deepEqual(CATALOG.map((s) => s.id), IDS, "the renderer reads the same catalogue");
  for (const s of file) assert.ok(s.look && typeof s.look === "object", `${s.id} has a look`);
  ok(`catalogue: ${file.length} species in their order, each with a look`);
}

// 2. Placement: the same slot always stands in the same place, whatever was asked before, and adding plants never moves the ones there.
const places = Array.from({ length: SLOTS }, (_, i) => placeFor(i));
{
  for (let i = 0; i < SLOTS; i++) assert.deepEqual(placeFor(i), places[i], `slot ${i} stands in the same place when asked again`);
  // A fresh copy of the module, asked for the last slot first, then the rest backwards: every slot lands where it did.
  const fresh = (await import(`../src/render/plants.ts?fresh=${Date.now()}`)) as typeof import("../src/render/plants.ts");
  for (let i = SLOTS - 1; i >= 0; i--) assert.deepEqual(fresh.placeFor(i), places[i], `slot ${i} does not depend on the slots asked before it`);
  for (const p of places) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.z), "a slot's place is finite");
  const pin = createHash("sha256").update(JSON.stringify(places.slice(0, 600).map((p) => [Math.round(p.x * 1e6), Math.round(p.z * 1e6)]))).digest("hex").slice(0, 16);
  // Pinned: once plants are stored by slot (P4), a change here moves every user's plants, so it has to be meant.
  assert.equal(pin, "f2cede6ff9e5ae31", "the first 600 slots stand where they were pinned");
  ok(`placement: deterministic, independent of what was asked before, the first 600 slots pinned (${pin})`);
}

// 3. Spacing, trunk, lane, island and beds.
/** Nearest two plants of different beds may stand: two plants' reach (0.8) and at least as much open turf again. */
const BED_GAP = 1.6;
{
  let nearest = Infinity;
  for (let i = 0; i < SLOTS; i++) for (let j = 0; j < i; j++) nearest = Math.min(nearest, Math.hypot(places[i].x - places[j].x, places[i].z - places[j].z));
  assert.ok(nearest >= PLANT_SPACING, `no two plants nearer than ${PLANT_SPACING} (nearest ${nearest.toFixed(3)})`);
  assert.ok(PLANT_SPACING >= 2 * PLANT_REACH, "spacing leaves room for two plants' reach");
  let trunk = Infinity;
  for (const p of places) {
    const r = Math.hypot(p.x, p.z);
    trunk = Math.min(trunk, r);
    assert.ok(!(p.z > 0 && p.z < LANE_DEPTH && Math.abs(p.x) < LANE - PLANT_REACH), `no plant stands in the lane to the first camera (${p.x.toFixed(2)}, ${p.z.toFixed(2)})`);
  }
  assert.ok(trunk >= TRUNK_CLEAR, `every plant stands at least ${TRUNK_CLEAR} from the trunk (nearest ${trunk.toFixed(3)})`);
  assert.ok(ISLAND_CAPACITY >= 40, `the island holds at least 40 plants (${ISLAND_CAPACITY})`);
  for (let i = 0; i < ISLAND_CAPACITY; i++) {
    const p = places[i];
    const r = Math.hypot(p.x, p.z);
    assert.ok(p.island && r + PLANT_REACH < ISLAND_RADIUS * RIM, `slot ${i} is on the island, clear of its rim (r ${r.toFixed(2)})`);
  }
  for (let i = ISLAND_CAPACITY; i < SLOTS; i++) {
    assert.ok(!places[i].island && Math.hypot(places[i].x, places[i].z) > ISLAND_RADIUS, `slot ${i}, past the island's capacity, is on the land`);
  }
  assert.ok(ISLAND_EDGE + PLANT_REACH < ISLAND_RADIUS * RIM, "the island's plants stay inside its rim");
  // Past the island, plants stand in beds of BED_SEATS in slot order, with open turf between beds: no plant of one bed nearer one of another than this.
  let between = Infinity;
  const bedOf = (i: number): number => Math.floor((i - ISLAND_CAPACITY) / BED_SEATS);
  for (let i = ISLAND_CAPACITY; i < SLOTS; i++) {
    for (let j = ISLAND_CAPACITY; j < i; j++) {
      if (bedOf(i) !== bedOf(j)) between = Math.min(between, Math.hypot(places[i].x - places[j].x, places[i].z - places[j].z));
    }
  }
  assert.ok(between >= BED_GAP, `beds stand apart, open turf between them (nearest plants of two beds ${between.toFixed(3)}, at least ${BED_GAP})`);
  const far = Math.hypot(places[499].x, places[499].z);
  ok(
    `spacing ${nearest.toFixed(3)} at least (${PLANT_SPACING}), trunk ${trunk.toFixed(3)} at least (${TRUNK_CLEAR}), the lane kept clear, ` +
      `the first ${ISLAND_CAPACITY} on the island and the rest on the land in beds of ${BED_SEATS}, ${between.toFixed(2)} apart (the 500th ${far.toFixed(1)} out)`,
  );
}

// 4. Every species: a mesh, the same every time and in any order, standing within its rarity's band and its reach.
/** Reach is measured to the furthest vertex, leaf tips included. Two leaf tips of the widest plants may just touch at the nearest pair of slots; no more. */
const REACH_SLACK = 0.015;
const measure = (p: PlantIn, world: number, m: Mesh): { top: number; reach: number } => {
  const at = placeFor(p.slot);
  const ground = groundFor(at.x, at.z, world);
  let top = -Infinity;
  let reach = 0;
  for (let v = 0; v < m.verts; v++) {
    if (m.kind[v] === SPECK) continue;
    top = Math.max(top, m.pos[v * 3 + 1] - ground);
    reach = Math.max(reach, Math.hypot(m.pos[v * 3] - at.x, m.pos[v * 3 + 2] - at.z));
  }
  return { top, reach };
};
const geometry = (m: Mesh): string => {
  const h = createHash("sha256");
  for (const part of [m.pos, m.from, m.via, m.nrm, m.birth, m.span, m.ao, m.sway, m.gust, m.tone, m.kind, m.index, m.dots]) h.update(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
  // Ramp numbers are places in the shared palette, so they depend on what was built first; the colours they stand for do not.
  const colours = (ramps: Uint16Array): Float64Array => {
    const c = new Float64Array(ramps.length * 3);
    for (let i = 0; i < ramps.length; i++) for (let k = 0; k < 3; k++) c[i * 3 + k] = PALETTE[(ramps[i] * TONES + TONES - 1) * 3 + k] + 7 * PALETTE[ramps[i] * TONES * 3 + k];
    return c;
  };
  for (const part of [colours(m.ramp), colours(m.dotRamp)]) h.update(new Uint8Array(part.buffer));
  return h.digest("hex");
};
// Two seeds: the demo plants on the island of world 7, and the same species under other ids on the land of world 12345 (an island plant's ground is the
// same in every world; a land plant's is not).
const CASES: { world: number; plants: PlantIn[]; pin: string }[] = [
  { world: 7, plants: demoPlants(24), pin: "54761e354e53393b" },
  { world: 12345, plants: demoPlants(24).map((p) => ({ id: `second-${p.slot}`, species: p.species, slot: p.slot + 100 })), pin: "b1b369833a7aa151" },
];
{
  const lines: string[] = [];
  for (const { world, plants: sample, pin: pinned } of CASES) {
    const all = createHash("sha256");
    const forward = sample.map((p) => [buildPlant(p, world, 0), buildPlant(p, world, 1)] as const);
    const backward = [...sample].reverse().map((p) => [buildPlant(p, world, 1), buildPlant(p, world, 0)] as const).reverse();
    for (let i = 0; i < sample.length; i++) {
      const p = sample[i];
      const look = CATALOG[i];
      const [full, far] = forward[i];
      assert.ok(full.verts > 0 && full.tris > 0, `${p.species} builds a mesh`);
      assert.ok(far.verts > 0 && far.tris > 0 && far.verts < full.verts / 4, `${p.species} has a far shape a quarter its size or less (${far.verts} of ${full.verts})`);
      assert.equal(geometry(backward[i][1]), geometry(full), `${p.species} builds the same mesh in any order`);
      assert.equal(geometry(backward[i][0]), geometry(far), `${p.species} builds the same far shape in any order`);
      for (let v = 0; v < full.pos.length; v++) assert.ok(Number.isFinite(full.pos[v]), `${p.species} is finite`);
      const { top, reach } = measure(p, world, full);
      const [lo, hi] = HEIGHT_BAND[look.rarity];
      assert.ok(top >= lo && top <= hi, `${p.species} (${look.rarity}) stands ${top.toFixed(2)} high, within ${lo} to ${hi}`);
      assert.ok(reach <= PLANT_REACH + REACH_SLACK, `${p.species} reaches ${reach.toFixed(2)} from its centre, within ${PLANT_REACH}`);
      all.update(geometry(full)).update(geometry(far));
      if (world === CASES[0].world) lines.push(`${p.species} ${top.toFixed(2)}`);
    }
    // A plant's id is its seed: another id gives another plant of the same species.
    const other = buildPlant({ ...sample[0], id: "another" }, world, 0);
    assert.notEqual(geometry(other), geometry(forward[0][0]), "another id grows another plant");
    const pin = all.digest("hex").slice(0, 16);
    assert.equal(pin, pinned, `the 24 species are as pinned in world ${world}`);
  }
  // Every id, not just these: 30 more of each species, on the island and on the land.
  for (const look of CATALOG) {
    const [lo, hi] = HEIGHT_BAND[look.rarity];
    for (let k = 0; k < 30; k++) {
      const p: PlantIn = { id: `any-${look.id}-${k}`, species: look.id, slot: k % 2 === 0 ? k : 200 + k };
      const world = 1 + k;
      const { top, reach } = measure(p, world, buildPlant(p, world, 0));
      assert.ok(top >= lo && top <= hi, `${look.id} ${p.id} stands ${top.toFixed(2)} high, within ${lo} to ${hi}`);
      assert.ok(reach <= PLANT_REACH + REACH_SLACK, `${look.id} ${p.id} reaches ${reach.toFixed(3)}, within ${PLANT_REACH}`);
    }
  }
  ok(`species: all 24 build, the same in any order, far shapes small, heights in their bands, reach within ${PLANT_REACH} (30 more ids of each too), pinned for two seeds`);
  console.log(`      ${lines.join(", ")}`);
}

// 5. The bed: a new plant builds only its own mesh, grows in while motion runs, simply appears while paused, and far plants stay cheap.
{
  const rig = new Rig({ top: 4, floor: -3 });
  rig.fit(1280 * 2, 800 * 2);
  const frame = (bed: PlantBed, now: number): Mesh[] => {
    const out: Mesh[] = [];
    bed.pick(rig.cam, viewOf(rig.cam), out, now, 1e9);
    return out;
  };

  const bed = new PlantBed(7);
  bed.set(demoPlants(24), 0);
  const first = frame(bed, 0);
  assert.equal(first.length, 24, "every plant of the first list shows from the home view");
  for (const m of first) assert.ok(m.grow === undefined && m.glint === undefined, "the first list's plants are simply there");
  const vertsBefore = bed.verts;
  const added: PlantIn = { id: "new-plant", species: "starbloom", slot: 24 };
  assert.equal(bed.set([...demoPlants(24), added], 1000), 1, "one plant is new");
  const second = frame(bed, 1000);
  const kept = second.filter((m) => first.includes(m));
  assert.equal(kept.length, 24, "the plants already there keep their meshes");
  const fresh = second.filter((m) => !first.includes(m));
  assert.equal(fresh.length, 1, "only the new plant is built");
  assert.equal(bed.verts - vertsBefore, fresh[0].verts, "the bed grew by the new plant's mesh alone");
  assert.ok(fresh[0].grow !== undefined && fresh[0].grow < 1 && (fresh[0].glint ?? 0) > 0, "a new plant starts small and glinting");
  assert.ok(bed.busy, "a growing plant asks for frames");
  frame(bed, 1000 + GROW_IN_MS / 2);
  const half = fresh[0].grow ?? 1;
  frame(bed, 1000 + GROW_IN_MS);
  assert.ok((fresh[0].grow ?? 1) > half, "it grows");
  frame(bed, 1000 + 10_000);
  assert.ok(fresh[0].grow === undefined && fresh[0].glint === undefined && !bed.busy, "then it is done");

  const still = new PlantBed(7);
  still.set(demoPlants(24));
  frame(still, 0);
  still.set([...demoPlants(24), added]);
  const shown = frame(still, 0);
  for (const m of shown) assert.ok(m.grow === undefined && m.glint === undefined, "with motion paused a new plant simply appears");
  assert.ok(!still.busy, "and asks for no frames");

  // Motion paused while a plant is still growing in: settle() ends its grow-in and glint at once, and the bed asks for no more frames.
  const settling = new PlantBed(7);
  settling.set(demoPlants(24), 0);
  frame(settling, 0);
  settling.set([...demoPlants(24), added], 1000);
  const arriving = frame(settling, 1000).filter((m) => m.grow !== undefined);
  assert.equal(arriving.length, 1, "the new plant is growing in");
  assert.ok(settling.busy, "and asks for frames");
  settling.settle();
  assert.ok(!settling.busy, "paused, it asks for no more frames");
  for (const m of frame(settling, 1100)) assert.ok(m.grow === undefined && m.glint === undefined, "paused mid grow-in, every plant shows whole and unlit at once");

  const big = new PlantBed(7);
  big.set(demoPlants(500));
  frame(big, 0);
  const [near, far] = big.shown;
  const held = big.verts;
  assert.ok(near <= 60, `only plants within ${PLANT_NEAR} of the target are whole (${near})`);
  assert.ok(big.verts <= PLANT_CAP_VERTS, `the bed keeps at most ${PLANT_CAP_VERTS} vertices (${big.verts})`);
  big.set(demoPlants(10));
  assert.equal(big.count, 10, "plants that are gone are dropped");
  // Bad slots (a damaged import) are left out at once, never walked to or thrown on.
  const began = performance.now();
  big.set([...demoPlants(10), ...[Number.NaN, -1, 2.5, MAX_SLOT + 1, 1e12, Number.POSITIVE_INFINITY].map((slot, i) => ({ id: `bad-${i}`, species: "daisy", slot }))]);
  assert.equal(big.count, 10, "plants with a slot that cannot be placed are left out");
  assert.ok(Number.isFinite(placeFor(1e12).x) && Number.isFinite(placeFor(Number.NaN).x), "placeFor holds any number to its range");
  assert.ok(performance.now() - began < 2000, "and none of it walks the spiral past MAX_SLOT");

  // The vertex cap: travelling over 1,500 plants builds far more whole meshes than PLANT_CAP_VERTS holds. The oldest are dropped, never the frame's own.
  const roam = new PlantBed(7);
  roam.set(demoPlants(1500));
  const trip = new Rig({ top: 4, floor: -3 });
  trip.fit(1280 * 2, 800 * 2);
  trip.limit = () => 40;
  let peak = 0;
  let stops = 0;
  for (let x = -20; x <= 20; x += 4) {
    for (let z = -20; z <= 20; z += 4) {
      trip.travel(x, z, false);
      const out: Mesh[] = [];
      roam.pick(trip.cam, viewOf(trip.cam), out, 0, 1e9);
      const own = out.reduce((sum, m) => sum + m.verts, 0);
      assert.ok(roam.verts <= Math.max(PLANT_CAP_VERTS, own), `the bed keeps at most ${PLANT_CAP_VERTS} vertices beyond this frame's own (${roam.verts}, the frame ${own})`);
      // The frame's own meshes were kept: the same view again builds nothing and shows the very same meshes.
      const held = roam.verts;
      const again: Mesh[] = [];
      roam.pick(trip.cam, viewOf(trip.cam), again, 0, 1e9);
      assert.equal(roam.verts, held, "the same view again builds nothing");
      assert.ok(again.length === out.length && again.every((m, i) => m === out[i]), "the current frame's meshes survive the cap");
      peak = Math.max(peak, held);
      stops++;
    }
  }
  assert.ok(peak > PLANT_CAP_VERTS * 0.8, `the trip filled the bed up to its cap (${peak} of ${PLANT_CAP_VERTS})`);
  ok(`cap: over 1,500 plants and ${stops} stops the bed held at most ${peak} vertices (cap ${PLANT_CAP_VERTS}), the frame's own meshes kept; paused mid grow-in, a plant settles at once`);
  ok(`bed: a new plant builds only its own mesh and grows in over ${GROW_IN_MS} ms, paused it simply appears; at 500 plants ${near} whole and ${far} simple, ${held} vertices kept`);
}

console.log("\ncheck:plants OK");
