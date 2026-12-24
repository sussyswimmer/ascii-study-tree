// Decorations (spec 2.5, P7b): where each one stands in a garden, its mesh from its look in decorations.json, and the bed that keeps the meshes of the
// ones in view. Pure: no DOM, no clock of its own (times are passed in), no randomness but seeded streams.
//
// Placement: a decoration's place depends on the garden's seed and its own id, and on nothing else: not the points, the plants, which others are
// earned, or how a camera frames the garden. The island has no room left (plant slots fill it from 1.9 to 4.85 out), so only the pond lies on it,
// flat, before the trunk's foot in the lane. The others stand on the land just past the island's rim, short of the first beds and scenery trees
// (about 7 out), and none of them before the island, where the opening camera looks over that ground at the earned plants. Each has a plain arc,
// by angle from straight ahead: the bench on one flank, just behind the trunk's line, turned to the first camera and a little to the tree; the
// birdbath and the beehive on the other, side by side; the fence in a low run hugging the rim round the back; and the lanterns in a horseshoe of
// 16 just outside it, from behind the flanks round the back, filled from its two ends toward the back, left and right in turn. The bench, the
// birdbath and the beehive are kept apart from each other and from the lanterns by bearing, the direction each is seen in from the front, so
// none stands before another. Small scenery stands on that ground too, a different lot in every garden, so each decoration walks a list of
// seeded places near its own and takes the first that is clear of the rim, every plant slot, the land's trees, small things and flowers, and the
// decorations before it in the catalogue. Some gardens are too thickly grown for that (a drift of flowers or a bank of ferns fills the belt), and
// there it takes the first place where only soft low growth (ferns, tall grass, wild flowers) brushes it, clear of their roots: it never touches a
// tree or anything solid. Where a wood fills one side of the belt, a lantern comes forward along its own side and the fence runs on along the
// flanks, to a little before the trunk's line at most. The whole catalogue is placed in its own order whether or not a thing is earned, so earning
// one never moves another. A plot never depends on the points, so a place is as fixed as the land.

import decorFile from "../../assets/catalog/decorations.json" with { type: "json" };
import { groundAt as landAt, hash32, outlineAt, type Plot, plotsInRect, type PropKind, REACH_MAX } from "../world/world.ts";
import { type Camera, sees, type View } from "./camera.ts";
import { BUSH, buildWith, islandRim, islandTop, type Kit, type LookAt, type Mesh, PLOT_DROP, SHEET, SOLID } from "./garden.ts";
import { BED_SEATS, GROW_IN_MS, ISLAND_CAPACITY, PLANT_REACH, placeFor, plantSeed } from "./plants.ts";
import { add, clamp01, cross, mul, norm, sub, UP, type V3 } from "./vec.ts";

/** One form for each kind of decoration: at a few glyphs across a thing is known by its outline, so no two share one. */
export type DecorForm = "bench" | "lantern" | "fence" | "pond" | "birdbath" | "beehive";

/** How a decoration is drawn: its form (code, here) and its numbers and colours (assets/catalog/decorations.json). */
export interface DecorLook {
  form: DecorForm;
  /** Ground to its top, in world units. */
  tall: number;
  /** Across: a bench's length, a lantern's roof, a bowl, a hive, a pond from side to side, one panel of a fence. */
  wide: number;
  /** A pond from back to front, toward the first camera; the arc a fence runs through, in degrees. */
  long?: number;
  /** Ramps, dark to light. What it is made of: wood, iron, stone, straw, water. */
  body: string[];
  /** Its frame, roof, posts, rim or stand. */
  trim?: string[];
  /** A pond's lily pads, a birdbath's bird, a hive's door. */
  accent?: string[];
  /** A lily's bloom, a beak, the bees. */
  detail?: string[];
  /** A lantern's lamp by day, unlit, and by night. */
  dark?: string[];
  glow?: string[];
  /** Baked light scale. Decorations stay under 1, quieter than the plants a session earns. */
  bright?: number;
}

export interface DecorEntry {
  id: string;
  name: string;
  hours: number;
  look: DecorLook;
}

/** The catalogue in the order its decorations are earned (spec 2.5). */
export const DECOR: readonly DecorEntry[] = (decorFile as unknown as { decorations: DecorEntry[] }).decorations;
const BY_ID = new Map(DECOR.map((d, i) => [d.id, i]));

const TAU = Math.PI * 2;
const RAD = Math.PI / 180;

// ---- placement ----

/** A circle on the ground: x, z and radius. */
export type Circle = readonly [x: number, z: number, r: number];

/** One panel of the fence, post to post. */
export interface Panel {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** Where a decoration stands in one garden. */
export interface DecorPlace {
  id: string;
  form: DecorForm;
  /** Its middle on the ground. */
  x: number;
  z: number;
  /** The way it faces, radians: 0 points to +z (the first camera), pi/2 to +x. */
  yaw: number;
  /** The ground it takes, as circles: all of it stands inside them, and nothing else may stand in them. */
  feet: readonly Circle[];
  /** How far its feet reach from its middle. */
  reach: number;
  tall: number;
  /** A fence's panels. Where scenery stands in its line the fence has a gap. */
  panels?: readonly Panel[];
  /** Whether a place clear of everything it must keep off was found. A garden where none was (none is known) stands it at the first place tried. */
  clear: boolean;
  /** True where the garden left no place clear of its soft low growth too: ferns, tall grass or wild flowers may brush it. */
  brushed: boolean;
}

/** No decoration past the rim comes nearer the island's turf than this. */
export const RIM_GAP = 0.12;
/** No decoration's feet reach further from the trunk than this: they stand in the belt between the rim and the first beds and trees (about 7 out). */
export const OUT_MAX = 7.45;
/** Two decorations' feet are at least this far apart. */
export const DECOR_GAP = 0.12;
/**
 * The pond keeps this far from the trunk's middle. A full-grown trunk's foot is 1.62 wide between its roots, 1.78 on a ridge of its bark (tree.ts,
 * garden.ts), and the trunk is nearly full grown when the pond is earned at 70 hours: nearer than this the foot would stand in the water. Its five
 * roots run on over the turf to 2.59, so a root may lie over the pond's far shore.
 */
export const TRUNK_KEEP = 1.8;
/** How high a thing in the lane before the trunk may stand over the turf and still lie flat (spec 2.5): under half the shortest plant. */
export const FLAT = 0.15;
/** Lanterns in the horseshoe, and how far apart two stand at least. */
export const RING = 16;
export const LANTERN_APART = 0.62;
/** No lantern ever stands in the arc the opening camera looks over: this far to either side of straight ahead stays open, whatever a garden grows. */
export const FRONT_OPEN = 55 * RAD;
/** Where the horseshoe's two ends stand, from straight ahead: behind the flanks, where the bench, the birdbath and the beehive stand to be seen whole. */
export const ARC_FROM = 117 * RAD;
/** From one place of the horseshoe to the next on its side: eight a side, the last pair as far from each other across the back as from their neighbours. */
const ARC_STEP = (Math.PI - ARC_FROM) / (RING / 2 - 0.5);
/** The nearest the front a lantern's seeded tries, or the walk of its own arc in a crowded belt, may take it: far behind the open front. */
const ARC_KEEP = Math.max(FRONT_OPEN, ARC_FROM - 5 * RAD);
/**
 * The furthest forward a lantern comes on its own side, from straight ahead, where a garden leaves it no place behind that: a little before the
 * trunk's line, far outside the open front. The fence's wide run is measured from the same line.
 */
const SIDE_FRONT = 78 * RAD;
/** The flanks, from straight ahead: where the bench, the birdbath and the beehive stand, in sight of the first camera past the island's plants. */
const FLANK: readonly [from: number, to: number] = [93 * RAD, 128 * RAD];
/**
 * How far past the rim each stands when nothing is in its way. The fence hugs the rim, where the least grows, and the lanterns stand just outside
 * it, like lamp posts along it. On the flanks the bench stands out where the horseshoe's end is not before it, and the birdbath and the beehive
 * side by side, the hive the further out.
 */
const OUT = { bench: 1.15, birdbath: 0.6, beehive: 1.45, lantern: 0.85, fence: 0.3 };
/**
 * The lines the fence tries, as distances past the rim, the panels that make a good run (over half of what its arc holds), and how far to either
 * side of its middle it may run where its own arc has no good run: on along the flanks. Its middle lies up to 5 degrees off the back and a panel
 * takes under 10, so its last post still stands outside the open front (FRONT_OPEN). The last two lines lie out among the lanterns, for a garden
 * grown over nearer the rim. With them a fence has 6 panels or more in all but about one garden in 10,000 (7862 has 5), where the back and
 * both flanks are grown over at every line.
 */
const FENCE_OUT: readonly number[] = [OUT.fence, 0.42, 0.22, 0.56, 0.7, 0.85, 1, 1.2, 1.4];
const FENCE_RUN = 9;
const FENCE_WIDE = Math.PI - SIDE_FRONT;
/**
 * Seeded places a decoration tries. The first is its own; the rest spread from it, wider as they go: the first 180 within its nearer turn (a lantern
 * keeps to its own place in the horseshoe while it can), the rest within its further one.
 */
const TRIES = 300;
const NEAR_TRIES = 180;
/** Where none of those is free (a garden whose belt is a bank of reeds), it walks its arc of the belt in these steps, from its own angle outward. */
const SWEEP_TURN = 2 * RAD;
const SWEEP_OUT = 0.1;
/** The nearest the rim a decoration's middle is tried in that walk. */
const BELT_IN = 0.3;
/** Every plot there will ever be near the island: land of this many points reaches 233 units out. */
const ALL_LAND = 100_000;
/** Plant slots a decoration could touch: the island's, and the first beds (the third bed already lies 9 out). */
const SLOTS_NEAR = ISLAND_CAPACITY + 6 * BED_SEATS;
/**
 * The pond's middle, in the lane before the trunk. The island's slots are the same in every garden, so this is too. It lies across the lane from the
 * trunk's foot forward, 0.95 deep: the first camera looks along the turf, and water any shallower is under a row of glyphs deep and can fall
 * between two rows.
 */
const POND_AT: readonly [x: number, z: number] = [0.255, 2.285];
/** The most the pond's shore wanders from its oval, as a share. */
const POND_WANDER = 0.09;

const SLOTS: readonly (readonly [number, number])[] = Array.from({ length: SLOTS_NEAR }, (_, i) => {
  const at = placeFor(i);
  return [at.x, at.z] as const;
});

/** A garden's land near the island, as placement needs it. */
interface Ground {
  seed: number;
  /** The plots whose turf a decoration could stand on. */
  plots: readonly Plot[];
  /** The land's trees and solid things (bushes, reeds, mushrooms, rocks, logs, stumps, standing stones), each with its reach: nothing may touch them. */
  hard: readonly Circle[];
  /** Its soft low growth (ferns, tall grass, wild flowers), each with its reach: a decoration keeps clear of it where it can, and always of its root. */
  soft: readonly Circle[];
}

/** The props that bend: a decoration may stand where their leaves reach, as it may among a plot's grass tufts. */
const SOFT: ReadonlySet<PropKind> = new Set<PropKind>(["fern", "grass"]);
/** The share of a soft thing's reach its root takes, which nothing stands on. */
export const SOFT_ROOT = 0.3;

/** Height of the land's turf at a place, as the plots build it (garden.ts): the lie of the land, dipping toward each plot's rim. Nothing where no plot lies. */
function landTop(plots: readonly Plot[], seed: number, x: number, z: number): number | undefined {
  let top: number | undefined;
  let lie: number | undefined;
  for (const p of plots) {
    if (p.index === 0) continue;
    const dx = x - p.x;
    const dz = z - p.z;
    const d = Math.hypot(dx, dz);
    if (d > p.radius) continue;
    const edge = outlineAt(p, Math.atan2(dx, dz));
    if (d > edge) continue;
    lie ??= landAt(seed, x, z);
    const y = lie - PLOT_DROP * (d / edge) ** 2;
    if (top === undefined || y > top) top = y;
  }
  return top;
}

/** Height of the ground at a place: the island's turf or the land's, whichever lies on top. Nothing where there is no ground. */
function groundTop(plots: readonly Plot[], seed: number, x: number, z: number): number | undefined {
  const isle = islandTop(x, z);
  const land = landTop(plots, seed, x, z);
  return isle === undefined ? land : land === undefined ? isle : Math.max(isle, land);
}

function groundOf(seed: number): Ground {
  const span = OUT_MAX + REACH_MAX;
  const plots = plotsInRect(seed, ALL_LAND, -span, -span, span, span);
  const hard: Circle[] = [];
  const soft: Circle[] = [];
  for (const p of plots) {
    for (const t of p.trees) hard.push([t.x, t.z, t.reach]);
    for (const q of p.props) (SOFT.has(q.kind) ? soft : hard).push([q.x, q.z, q.reach]);
    for (const f of p.flowers) soft.push([f.x, f.z, f.reach]);
  }
  // Only what could touch a decoration, or lie under one, is kept.
  const near = ([x, z, r]: Circle): boolean => Math.hypot(x, z) - r < OUT_MAX;
  // The widest first: in a wood, a place is then found taken by the first few it is held against.
  const widest = (a: Circle, b: Circle): number => b[2] - a[2];
  return { seed, plots: plots.filter((p) => Math.hypot(p.x, p.z) - p.radius < OUT_MAX), hard: hard.filter(near).sort(widest), soft: soft.filter(near).sort(widest) };
}

/** The circles a form stands on, about its middle: along its length (to its right) and its depth (the way it faces), and their radius. */
function feetOf(look: DecorLook, x: number, z: number, yaw: number): Circle[] {
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const at = (a: number, d: number, r: number): Circle => [x + rx * a + fx * d, z + rz * a + fz * d, r];
  const w = look.wide / 2;
  switch (look.form) {
    case "bench":
      return [-1, -0.5, 0, 0.5, 1].map((a) => at(a * (w - 0.3), -0.055, 0.38));
    case "lantern":
      return [at(0, 0, w + 0.02)];
    case "birdbath":
      return [at(0, 0, w + 0.02)];
    case "beehive":
      return [at(0, 0, w + 0.04)];
    case "pond": {
      // An oval, as a row of circles along its longer side: close enough together that the row's edge dips between two by under a hundredth.
      const b = (look.long ?? look.wide) / 2;
      const [short, long] = [Math.min(w, b), Math.max(w, b)];
      const r = short * (1 + POND_WANDER) + 0.012;
      const off = Math.max(0, long * (1 + POND_WANDER) + 0.01 - r);
      const steps = Math.max(1, Math.ceil(off / (0.36 * r)));
      return Array.from({ length: 2 * steps + 1 }, (_, i) => (i - steps) / steps).map((t) => (w > b ? at(t * off, 0, r) : at(0, t * off, r)));
    }
    case "fence":
      return [];
  }
}

/** The circles one panel of the fence stands on. */
function panelFeet(p: Panel): Circle[] {
  const r = Math.hypot(p.x1 - p.x0, p.z1 - p.z0) / 10 + 0.055;
  return [0.1, 0.3, 0.5, 0.7, 0.9].map((t): Circle => [p.x0 + (p.x1 - p.x0) * t, p.z0 + (p.z1 - p.z0) * t, r]);
}

/**
 * Whether circles on the land past the rim are clear: of the island, the far limit, bare air, every plant slot, the land's scenery and the decorations
 * placed so far. `brush` lets soft growth reach them, and keeps them off its roots alone.
 */
function clearOf(g: Ground, placed: readonly DecorPlace[], feet: readonly Circle[], brush = false): boolean {
  const root = brush ? SOFT_ROOT : 1;
  const round = (x: number, z: number, r: number, k: number): [number, number] => [x + r * Math.sin((k / 8) * TAU), z + r * Math.cos((k / 8) * TAU)];
  for (const [x, z, r] of feet) {
    if (Math.hypot(x, z) + r > OUT_MAX) return false;
    for (let k = 0; k < 8; k++) {
      const [px, pz] = round(x, z, r, k);
      if (Math.hypot(px, pz) < islandRim(Math.atan2(px, pz)) + RIM_GAP) return false;
    }
    // Distances are compared as squares here: a crowded garden asks this of tens of thousands of places.
    const within = (ox: number, oz: number, d: number): boolean => (ox - x) * (ox - x) + (oz - z) * (oz - z) < d * d;
    for (const [wx, wz, wr] of g.hard) if (within(wx, wz, wr + r)) return false;
    for (const [sx, sz] of SLOTS) if (within(sx, sz, PLANT_REACH + r)) return false;
    for (const p of placed) for (const [ox, oz, or] of p.feet) if (within(ox, oz, or + r + DECOR_GAP)) return false;
    for (const [wx, wz, wr] of g.soft) if (within(wx, wz, wr * root + r)) return false;
  }
  // Turf under its middle and four ways round it: asked last, since it costs the most. The land as it is laid today leaves no hole in the belt (none in
  // 1,500 gardens), so this decides nothing yet; it holds the rule if the land's layout ever changes.
  for (const [x, z, r] of feet) {
    if (landTop(g.plots, g.seed, x, z) === undefined) return false;
    for (let k = 0; k < 8; k += 2) if (landTop(g.plots, g.seed, ...round(x, z, r, k)) === undefined) return false;
  }
  return true;
}

const reachOf = (x: number, z: number, feet: readonly Circle[]): number => feet.reduce((most, [fx, fz, r]) => Math.max(most, Math.hypot(fx - x, fz - z) + r), 0);

/** The way from a place to the trunk, as a yaw. */
const toTrunk = (x: number, z: number): number => Math.atan2(-x, -z);
/** How far round the island a place lies from straight ahead, either way: 0 before the trunk, toward the first camera, and pi behind it. */
const fromFront = (x: number, z: number): number => Math.abs(Math.atan2(x, z));

// ---- seen from the front ----
//
// A decoration is a reward, so it has to show where the garden opens. The opening camera frames the island with its near edge over the composer
// (camera.ts), so whatever stands on the flanks and round the back shows, under any tree and in any window. What is left to its place is that the
// bench, the birdbath and the beehive are seen whole. No camera is asked about it, so a change to the framing never moves a decoration: they are kept
// apart by bearing, the direction each is seen in from far out before the garden.

/** The forms seen whole from the front: nothing stands before one of them or behind it. Lanterns and fence panels may stand behind each other. */
const SEEN: ReadonlySet<DecorForm> = new Set<DecorForm>(["bench", "birdbath", "beehive"]);
/** How far before the trunk bearings are taken from: about where a middling tree's garden is first looked at from. A fixed place, no camera's. */
const AHEAD = 38;
/** Two such things are seen this far apart at least, in world units across the view. */
const SEEN_GAP = 0.08;

/** The bearings a decoration takes up from there, from its left edge to its right: each as how far across it lies over how far off. */
function bearings(p: DecorPlace): readonly [from: number, to: number] {
  let [from, to] = [Infinity, -Infinity];
  for (const [x, z, r] of p.feet) {
    from = Math.min(from, (x - r) / (AHEAD - z));
    to = Math.max(to, (x + r) / (AHEAD - z));
  }
  return [from, to];
}

/** Whether a decoration is seen clear of those placed so far: where it or the other is one seen whole, their bearings keep apart. The fence runs behind them all. */
function seenClear(placed: readonly DecorPlace[], p: DecorPlace): boolean {
  const mine = bearings(p);
  for (const q of placed) {
    if (q.form === "fence" || !(SEEN.has(p.form) || SEEN.has(q.form))) continue;
    const theirs = bearings(q);
    if (mine[0] < theirs[1] + SEEN_GAP / AHEAD && theirs[0] < mine[1] + SEEN_GAP / AHEAD) return false;
  }
  return true;
}

/** Where a decoration is tried, and how far its tries may go from there. */
interface Bay {
  /** Its own angle round the island, as (sin, cos) in (x, z): 0 lies toward the first camera. */
  angle: number;
  /** How far from the trunk it stands at an angle. */
  out: (a: number) => number;
  /** The way it faces at a place. */
  turned: (x: number, z: number) => number;
  /** How far a try may turn from its own angle: among the first NEAR_TRIES, and after them. */
  turn: readonly [near: number, far: number];
  /** How far a try may stand nearer the trunk than `out` says, and how far past it. */
  wander: readonly [inward: number, outward: number];
  /** The least distance to another of its form. */
  apart: number;
  /**
   * Its arc of the belt. `wide` is the arc it may take where a garden leaves no place in its own (1), and where it leaves none there either (2):
   * never before the island.
   */
  within: (x: number, z: number, wide: number) => boolean;
}

/**
 * Stands a decoration in its bay: the first of its seeded tries that is clear, seen clear of the others (seenClear), and at least `apart` from the
 * others of its form. Where a garden leaves none, the nearest such place in the whole belt.
 */
function stand(g: Ground, placed: readonly DecorPlace[], d: DecorEntry, pick: (n: number) => number, bay: Bay): DecorPlace {
  // The places asked about so far, by angle and distance, and what clearOf said of each (alone, and brushed): the walks below come by the same
  // places again and again, and the ground under a place does not change while one decoration is stood.
  interface Spot {
    place: DecorPlace;
    clear: [alone?: boolean, brushed?: boolean];
  }
  const spots = new Map<number, Map<number, Spot>>();
  const at = (a: number, r: number): Spot => {
    let ring = spots.get(a);
    if (!ring) spots.set(a, (ring = new Map()));
    let spot = ring.get(r);
    if (!spot) {
      const x = r * Math.sin(a);
      const z = r * Math.cos(a);
      const yaw = bay.turned(x, z);
      const feet = feetOf(d.look, x, z, yaw);
      ring.set(r, (spot = { place: { id: d.id, form: d.look.form, x, z, yaw, feet, reach: reachOf(x, z, feet), tall: d.look.tall, clear: true, brushed: false }, clear: [] }));
    }
    return spot;
  };
  const tryAt = (k: number): Spot => {
    // The first try is the place itself. The tries then spread from it.
    const spread = k === 0 ? 0 : Math.min(1, 0.25 + k / 90);
    const a = bay.angle + (pick(8 + 2 * k) - 0.5) * 2 * (k < NEAR_TRIES ? bay.turn[0] : bay.turn[1]) * spread;
    return at(a, bay.out(a) + (pick(9 + 2 * k) * (bay.wander[0] + bay.wander[1]) - bay.wander[0]) * spread);
  };
  const crowded = (p: DecorPlace, by: number): boolean => by > 0 && placed.some((q) => q.form === p.form && Math.hypot(q.x - p.x, q.z - p.z) < by);
  const free = ({ place: p, clear }: Spot, brush: boolean, by: number, seen: boolean, wide = 0): boolean =>
    bay.within(p.x, p.z, wide) && !crowded(p, by) && (!seen || seenClear(placed, p)) && (clear[+brush] ??= clearOf(g, placed, p.feet, brush));
  // Its arc of the belt, walked from its own angle outward both ways, and at each angle from its own distance outward and inward.
  // `fine` walks it in quarter steps, for the garden where the one gap left is narrower than a step.
  const sweep = (brush: boolean, by: number, seen: boolean, wide = 0, fine = false): DecorPlace | undefined => {
    const [turn, step] = fine ? [SWEEP_TURN / 4, SWEEP_OUT / 2] : [SWEEP_TURN, SWEEP_OUT];
    for (let j = 0; j * turn <= TAU; j++) {
      const a = bay.angle + Math.ceil(j / 2) * (j % 2 ? 1 : -1) * turn;
      // An arc is a matter of the angle alone, so an angle outside it is passed over whole.
      if (!bay.within(Math.sin(a), Math.cos(a), wide)) continue;
      const [lo, own] = [islandRim(a) + BELT_IN, bay.out(a)];
      for (let n = 0; ; n++) {
        const r = own + Math.ceil(n / 2) * (n % 2 ? 1 : -1) * step;
        if (r < lo && own + (n / 2 + 1) * step >= OUT_MAX) break;
        if (r < lo || r >= OUT_MAX) continue;
        const spot = at(a, r);
        if (free(spot, brush, by, seen, wide)) return spot.place;
      }
    }
    return undefined;
  };
  // Clear of everything where the garden allows it: one of its seeded tries, else the nearest such place in its arc. Else the same again where only
  // soft growth brushes it.
  for (const brush of [false, true]) {
    for (let k = 0; k < TRIES; k++) {
      const spot = tryAt(k);
      if (free(spot, brush, bay.apart, true)) return { ...spot.place, brushed: brush };
    }
    const place = sweep(brush, bay.apart, true);
    if (place) return { ...place, brushed: brush };
  }
  // Where there is still none, what it would like is given up a step at a time. Its own arc looked through closely. Then its own arc with
  // another seen before it or behind it, looked through closely the second time: a lantern keeps its place in the string before it keeps clear
  // of the bench. Then on along its side (`wide` 1: a lantern comes forward on its flank), seen clear and then not. Then anywhere its kind may
  // stand (`wide` 2: a lantern crosses the garden, a flank's thing goes round the back). And last, nearer its own kind than it would like.
  const steps: readonly (readonly [by: number, wide: number, seen: boolean, fine: boolean])[] = [
    [bay.apart, 0, true, true],
    [bay.apart, 0, false, false], [bay.apart, 0, false, true], [bay.apart, 1, true, false], [bay.apart, 1, false, false], [bay.apart, 1, false, true],
    [bay.apart, 2, false, false],
    [0, 1, false, false], [0, 2, false, false],
  ];
  for (const [by, wide, seen, fine] of steps) {
    const place = sweep(true, by, seen, wide, fine);
    if (place) return { ...place, brushed: true };
  }
  return { ...tryAt(0).place, clear: false };
}

/**
 * The fence: posts a panel apart along a line hugging the rim, inside the lanterns where the garden lets it, through its arc round the back. A
 * panel that would touch anything is left out, and so is one left alone between two gaps.
 */
function fenceOf(g: Ground, placed: readonly DecorPlace[], d: DecorEntry, pick: (n: number) => number): DecorPlace {
  const half = ((d.look.long ?? 120) / 2) * RAD;
  const mid = Math.PI + (pick(1) - 0.5) * 10 * RAD;
  let best: { panels: Panel[]; out: number } | undefined;
  // Along the rim where the garden lets it run; where a bank of reeds or a drift of flowers lies there, a little further out; and where the back
  // of the garden is thickly grown at every distance, on along the flanks. It takes the first line with a good run, else the longest.
  search: for (const reach of [half, Math.max(half, FENCE_WIDE)]) {
    for (const out of FENCE_OUT) {
      const post = (a: number): [number, number] => {
        const r = islandRim(a) + out;
        return [r * Math.sin(a), r * Math.cos(a)];
      };
      const all: Panel[] = [];
      for (let a = mid - reach; a < mid + reach; ) {
        const next = a + d.look.wide / (islandRim(a) + out);
        const [x0, z0] = post(a);
        const [x1, z1] = post(next);
        all.push({ x0, z0, x1, z1 });
        a = next;
      }
      const open = all.map((p) => clearOf(g, placed, panelFeet(p)));
      const panels = all.filter((_, i) => open[i] && (open[i - 1] === true || open[i + 1] === true));
      if (!best || panels.length > best.panels.length) best = { panels, out };
      if (panels.length >= FENCE_RUN) break search;
    }
  }
  const { panels, out } = best as { panels: Panel[]; out: number };
  const feet = panels.flatMap(panelFeet);
  const r = islandRim(mid) + out;
  const [x, z] = [r * Math.sin(mid), r * Math.cos(mid)];
  return { id: d.id, form: "fence", x, z, yaw: toTrunk(x, z), feet, reach: reachOf(x, z, feet), tall: d.look.tall, panels, clear: panels.length > 0, brushed: false };
}

/** The pond, before the trunk's foot in the lane: the one place on the island no plant takes. Clear when it keeps off the trunk and every slot. */
function pondOf(d: DecorEntry): DecorPlace {
  const [x, z] = POND_AT;
  const feet = feetOf(d.look, x, z, 0);
  const clear = feet.every(([fx, fz, r]) => Math.hypot(fx, fz) - r >= TRUNK_KEEP && Math.hypot(fx, fz) + r < islandRim(Math.atan2(fx, fz)) && SLOTS.every(([sx, sz]) => Math.hypot(sx - fx, sz - fz) >= PLANT_REACH + r));
  return { id: d.id, form: "pond", x, z, yaw: 0, feet, reach: reachOf(x, z, feet), tall: d.look.tall, clear, brushed: false };
}

/** A distance from the trunk that follows the rim, this far past it. */
const past = (out: number) => (a: number): number => islandRim(a) + out;

/**
 * The order a side's eight places fill in, from the horseshoe's end (0) round to the back (7): the end first, where the first camera sees it best,
 * then each new one in the middle of the widest gap.
 */
const ARC_ORDER: readonly number[] = [0, 4, 2, 6, 1, 5, 3, 7];

/**
 * The angle of the nth lantern's place. They come to the two sides in turn, the bench's side first, so however many a garden has, its two sides hold
 * the same number or one apart, at the same places.
 */
function arcAngle(n: number, side: number): number {
  const half = RING / 2;
  // Past sixteen (a longer catalogue), a second round stands between the first.
  const place = ARC_ORDER[Math.floor(n / 2) % half] + (Math.floor(n / RING) % 2) * 0.5;
  return (n % 2 ? -side : side) * (ARC_FROM + place * ARC_STEP);
}

interface Layout {
  ground: Ground;
  places: readonly DecorPlace[];
  byId: Map<string, DecorPlace>;
}

/** The last gardens laid out, newest last. An app shows one garden; a check walks hundreds. */
const LAYOUTS = new Map<number, Layout>();
const LAYOUTS_KEPT = 4;

function layoutOf(seed: number): Layout {
  const world = seed >>> 0;
  const known = LAYOUTS.get(world);
  if (known) return known;
  const ground = groundOf(world);
  const placed: DecorPlace[] = [];
  // Which flank the bench takes. The birdbath and the beehive take the other, and the first lantern comes to the bench's side.
  const side = hash32(world, 0xdec0) & 1 ? 1 : -1;
  // An arc of the belt, from straight ahead: on both sides of the garden, or on one (1 where x is above 0). `wide` is how much of what it would
  // like a place gives up (see stand). A flank's thing keeps to the flanks until the last, and then goes on round the back. A lantern keeps to its
  // own side, so the two sides stay even: there it comes forward along its flank, as far as SIDE_FRONT, before it crosses the garden.
  const arc = (from: number, to: number, on = 0) => (x: number, z: number, wide: number): boolean => {
    const a = fromFront(x, z);
    if (on === 0) return a >= from && (wide === 2 || a <= to);
    return wide === 2 ? a >= from : x * on >= 0 && a >= (wide ? SIDE_FRONT : from);
  };
  const seen = new Map<DecorForm, number>();
  for (const d of DECOR) {
    const nth = seen.get(d.look.form) ?? 0;
    seen.set(d.look.form, nth + 1);
    const own = hash32(world, plantSeed(d.id));
    const pick = (n: number): number => hash32(own, n) / 4294967296;
    // A little off square to the trunk, so no two stand quite alike.
    const facing = (x: number, z: number): number => toTrunk(x, z) + (pick(2) - 0.5) * 0.3;
    // Toward the first camera and a little to the tree: that camera then sees a bench's whole length, its seat and its back, and not its end.
    const halfTurned = (x: number, z: number): number => Math.atan2((-x / Math.hypot(x, z)) * 0.36, 1) + (pick(2) - 0.5) * 0.12;
    switch (d.look.form) {
      case "pond":
        placed.push(pondOf(d));
        break;
      case "fence":
        placed.push(fenceOf(ground, placed, d, pick));
        break;
      case "bench":
        placed.push(stand(ground, placed, d, pick, { angle: side * (102 + 6 * (pick(3) - 0.5) + nth * 9) * RAD, out: past(OUT.bench), turned: halfTurned, turn: [6 * RAD, 14 * RAD], wander: [0.25, 0.25], apart: 2, within: arc(...FLANK) }));
        break;
      case "lantern": {
        // A lantern keeps to its own side of the garden whatever grows there, so the two sides stay even as they come.
        const angle = arcAngle(nth, side);
        placed.push(stand(ground, placed, d, pick, { angle, out: past(OUT.lantern), turned: facing, turn: [3.4 * RAD, 7 * RAD], wander: [0.06, 0.6], apart: LANTERN_APART, within: arc(ARC_KEEP, Math.PI, Math.sign(angle)) }));
        break;
      }
      case "birdbath":
        placed.push(stand(ground, placed, d, pick, { angle: -side * (101 + 6 * (pick(3) - 0.5) + nth * 9) * RAD, out: past(OUT.birdbath), turned: () => pick(4) * TAU, turn: [6 * RAD, 14 * RAD], wander: [0.15, 0.3], apart: 2, within: arc(...FLANK) }));
        break;
      case "beehive":
        // Its door looks to the first camera, a little toward the trunk.
        placed.push(stand(ground, placed, d, pick, { angle: -side * (98 + 6 * (pick(3) - 0.5) + nth * 9) * RAD, out: past(OUT.beehive), turned: (x) => Math.atan2(-x * 0.06, 1), turn: [7 * RAD, 16 * RAD], wander: [0.4, 0.3], apart: 2, within: arc(...FLANK) }));
        break;
    }
  }
  const layout = { ground, places: placed, byId: new Map(placed.map((p) => [p.id, p])) };
  LAYOUTS.set(world, layout);
  if (LAYOUTS.size > LAYOUTS_KEPT) LAYOUTS.delete(LAYOUTS.keys().next().value as number);
  return layout;
}

/** Where every decoration of the catalogue stands in the garden grown from `seed`, in catalogue order. Fixed by the seed alone. */
export function placesFor(seed: number): readonly DecorPlace[] {
  return layoutOf(seed).places;
}

/** Where one decoration stands, or nothing for an id the catalogue does not hold. */
export function placeOf(seed: number, id: string): DecorPlace | undefined {
  return layoutOf(seed).byId.get(id);
}

/** Height of the ground under a decoration's place in a garden: the island's turf for the pond, the land's past the rim. Nothing where no plot will ever lie. */
export function groundUnder(seed: number, x: number, z: number): number | undefined {
  return groundTop(layoutOf(seed).ground.plots, seed >>> 0, x, z);
}

/** Whether land of `points` has ground under all of a decoration: a garden with 30 hours always has (its land lies 30 units out); a dev flag's bare island has not. */
export function grounded(seed: number, points: number, place: DecorPlace): boolean {
  if (place.feet.length === 0) return false;
  const lo = [Infinity, Infinity];
  const hi = [-Infinity, -Infinity];
  for (const [x, z] of place.feet) {
    lo[0] = Math.min(lo[0], x);
    lo[1] = Math.min(lo[1], z);
    hi[0] = Math.max(hi[0], x);
    hi[1] = Math.max(hi[1], z);
  }
  const plots = plotsInRect(seed >>> 0, points, lo[0], lo[1], hi[0], hi[1]);
  return place.feet.every(([x, z]) => groundTop(plots, seed >>> 0, x, z) !== undefined);
}

// ---- the forms ----
//
// A decoration is small: from the first camera a bench is seven glyphs long and three high, a lantern one wide and four high. So each is a few plain
// masses with an outline nothing else in the garden has: a pale seat under a back board between dark legs, a thin post under a small lamp, a low dark
// run of pickets, a dome of fat coils on a stump. They are built in the dull colours of what they are made of (oiled wood, iron, weathered boards,
// stone, straw), well under the light of the plants a session earns, so the tree and the garden's flowers stay the first things seen by day and by
// night. Only a lantern's lamp is bright, at night, and it is no bigger than a flower's head.

/** Where a decoration stands and what it is built with. */
interface Ctx {
  look: DecorLook;
  place: DecorPlace;
  /** Its middle on the ground. */
  base: V3;
  /** To its right, and the way it faces: with UP, its own axes. */
  r: V3;
  f: V3;
  /** Grow value at which it starts to rise. */
  start: number;
  pick: (n: number) => number;
  /** Height of the ground at a place near it. */
  top: (x: number, z: number) => number;
  night: boolean;
  /** The plain shape for the distance. */
  far: boolean;
}

/** Grow value at which every decoration starts to rise, and how much later its top does: it comes up from the ground. */
export const DECOR_START = 0.5;
const RISE = 0.3;
const SPAN = 0.1;
/** How far below the turf legs, posts and feet go, so nothing floats where the ground dips. */
const SINK = 0.12;

/** A place in a decoration's own axes: to its right, up from the ground at its middle, and the way it faces. */
const local = (c: Ctx, a: number, y: number, d: number): V3 => [c.base[0] + c.r[0] * a + c.f[0] * d, c.base[1] + y, c.base[2] + c.r[2] * a + c.f[2] * d];
/** When a part at a height starts to rise. */
const riseAt = (c: Ctx, y: number): number => c.start + RISE * clamp01(y / Math.max(0.2, c.look.tall));

/**
 * How a decoration's wood, stone and straw take the light: wrapped, as a leaf clump does, so the side turned from the lamp is dimmer but never black.
 * At a few glyphs across, a face in full shade would be a hole in the thing, not a side of it.
 */
const MASS = BUSH;
/** The baked light of a plain part. Wrapped light is a little flat, so the parts are built a little over full light, and `bright` brings them back under the plants. */
const LIT = 1.12;

interface PartOpt {
  birth: number;
  origin: V3;
  /** Baked light, 1 unless given. */
  ao?: number;
  kind?: number;
  /** Faces left out, by axis and sign: "y-" is the underside, "x+x-" both ends. */
  skip?: string;
}

/**
 * A box about c with half-sizes hx, hy and hz, which must turn the right-handed way (hx x hy points along hz). Each face is flat and lit on its own;
 * the top is a tone lighter and the underside darker, and every face a little off the others, like sawn wood or cut stone.
 */
function box(k: Kit, c: V3, hx: V3, hy: V3, hz: V3, tones: number, tone: number, o: PartOpt): void {
  const faces: [name: string, n: V3, t1: V3, t2: V3, lift: number][] = [
    ["x+", hx, hy, hz, 0], ["x-", mul(hx, -1), hz, hy, 0], ["y+", hy, hz, hx, 0.16], ["y-", mul(hy, -1), hx, hz, -0.2], ["z+", hz, hx, hy, 0.04], ["z-", mul(hz, -1), hy, hx, -0.04],
  ];
  for (const [name, n, t1, t2, lift] of faces) {
    if (o.skip?.includes(name)) continue;
    const at = add(c, n);
    const shade = tone + lift + 0.08 * (k.rand() - 0.5);
    k.sheet((u, v) => add(add(at, t1, 2 * u - 1), t2, v), 1, 1, tones, () => [shade, o.ao ?? LIT], { origin: o.origin, birth: o.birth, span: SPAN, sway: 0, kind: o.kind ?? MASS });
  }
}

/**
 * A surface turned about the axis h through c, from its top (u 0) down to its foot (u 1), so it is lit on its outside. `rho` is where it starts round
 * (a four-sided one has its corners there), and `prof` gives the radius and the distance along h.
 */
function lathe(k: Kit, c: V3, h: V3, rho: V3, prof: (u: number) => [r: number, z: number], nu: number, nv: number, tones: number, look: LookAt, o: PartOpt): void {
  const tau = cross(h, rho);
  k.sheet((u, v) => {
    const a = v * Math.PI;
    const [r, z] = prof(clamp01(u));
    return add(add(add(c, h, z), rho, r * Math.cos(a)), tau, r * Math.sin(a));
  }, nu, nv, tones, look, { origin: o.origin, birth: o.birth, span: SPAN, sway: 0, kind: o.kind ?? MASS, closed: true });
}

/** A profile through points, top to foot: radius and height. With as many rows as points less one, each ring lies on a point. */
const through = (pts: readonly (readonly [r: number, y: number])[]) => (u: number): [number, number] => {
  const x = clamp01(u) * (pts.length - 1);
  const i = Math.min(pts.length - 2, Math.floor(x));
  const t = x - i;
  return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
};

/** A ball, flattened or stretched along h. Its tone runs from `hi` on top to `lo` underneath. */
function ball(k: Kit, c: V3, h: V3, rho: V3, r: number, long: number, tones: number, lo: number, hi: number, o: PartOpt, nu = 3, nv = 6): void {
  lathe(k, c, h, rho, (u) => [r * Math.sin(u * Math.PI), long * r * Math.cos(u * Math.PI)], nu, nv, tones, (u) => [hi + (lo - hi) * u, o.ao ?? LIT], o);
}

/**
 * How a bench is cut, as shares of its height: where its seat is, and where its back board starts. The air between them is the bench's own mark,
 * a dark line right across it, so it is made deep enough to take a whole row of glyphs from close by (a row is up to a fifth of a unit when the
 * tree is tall and the view is zoomed in twice): a seat and a back that all but touch draw as one tan block.
 */
const BENCH_SEAT = 0.4;
const BENCH_BACK = 0.72;

/**
 * A park bench: a seat and a back board with open air between them, held by two dark end frames of a front leg, a leaning back post and an arm.
 * From close by it is legs, a pale seat, a line of air and the back; from the first camera a pale seat under a back, between two dark legs.
 */
function bench(k: Kit, c: Ctx): void {
  const L = c.look;
  const T = L.tall;
  const wood = k.ramp(L.body);
  const frame = k.ramp(L.trim ?? L.body);
  const X = c.r;
  const Z = c.f;
  const W = L.wide / 2;
  const seat = BENCH_SEAT * T;
  // The back board, from its foot to its head.
  const [low, high] = [BENCH_BACK * T, T - 0.02];
  // The seat's front and back edges, the way it faces.
  const [front, back] = [0.17, -0.17];
  const o = (y: number, skip?: string): PartOpt => ({ birth: riseAt(c, y), origin: c.base, skip });
  if (c.far) {
    // The boards' ends are a glyph's sliver from afar, and are left out.
    box(k, local(c, 0, seat, 0), mul(X, W), mul(UP, 0.025), mul(Z, front), wood, 0.8, o(seat, "x+x-"));
    box(k, local(c, 0, (low + high) / 2, back - 0.04), mul(X, W), mul(UP, (high - low) / 2), mul(Z, 0.02), wood, 0.6, o(T, "x+x-y-"));
    for (const s of [-1, 1]) box(k, local(c, s * (W - 0.09), (seat - SINK) / 2, 0), mul(X, 0.045), mul(UP, (seat + SINK) / 2), mul(Z, front), frame, 0.55, o(0, "y-"));
    return;
  }
  // The back leans: its posts and its board follow this line up through the back edge of the seat.
  const lean = 0.12;
  const up = norm(add(UP, Z, -lean));
  const out = cross(X, up);
  const backAt = (a: number, y: number): V3 => local(c, a, y, back - lean * (y - seat));
  const arm = seat + 0.2 * T;
  for (const s of [-1, 1]) {
    const a = s * (W - 0.09);
    // The front leg, up to the arm; the back post, from the ground to the top of the back; and the arm between them.
    box(k, local(c, a, (arm - SINK) / 2, front - 0.05), mul(X, 0.055), mul(UP, (arm + SINK) / 2), mul(Z, 0.05), frame, 0.6, o(0, "y-"));
    const foot = backAt(a, -SINK);
    const head = backAt(a, high);
    box(k, mul(add(foot, head), 0.5), mul(X, 0.045), mul(sub(head, foot), 0.5), mul(out, 0.045), frame, 0.55, o(0, "y-"));
    box(k, local(c, a, arm + 0.025, -0.02), mul(X, 0.055), mul(UP, 0.025), mul(Z, front + 0.02), frame, 0.8, o(arm));
  }
  // The seat: one pale board, the bench's brightest part, since the lamp in the sky is over it.
  box(k, local(c, 0, seat, 0), mul(X, W - 0.02), mul(UP, 0.025), mul(Z, front), wood, 0.86, o(seat, "x+x-"));
  // The back: one board between the posts' heads, a tone under the seat, with the air under it open from end frame to end frame.
  const mid = backAt(0, (low + high) / 2);
  box(k, add(mid, out, 0.035), mul(X, W - 0.02), mul(up, (high - low) / 2), mul(out, 0.012), wood, 0.66, o(low, "x+x-"));
}

/**
 * A garden lamp: a thin iron post on a small foot, with a lamp at its head under a little roof. By day it is a dark stroke that all but melts into
 * the garden, its glass unlit. At night nothing of it is lit but the lamp itself, a warm ball the size of a flower's head, so sixteen of them are a
 * string of lights round the back of the garden and never a row of posts.
 */
function lantern(k: Kit, c: Ctx): void {
  const L = c.look;
  const T = L.tall * (0.96 + 0.06 * c.pick(5));
  const iron = k.ramp(L.body);
  const cap = k.ramp(L.trim ?? L.body);
  const lit = c.night;
  const X = c.r;
  const Z = c.f;
  const h = L.wide / 2;
  // The post's top, the lamp's top under the eave, and the roof's peak.
  const [y1, y2, y3] = [0.67 * T, 0.88 * T, 0.96 * T];
  // Iron is built under full light, by day and by night: the post is a dark stroke, and at night the lamp alone is lit.
  const o = (y: number, skip?: string): PartOpt => ({ birth: riseAt(c, y), origin: c.base, skip, ao: IRON_LIGHT });
  const roof = (rows: number): void =>
    lathe(k, local(c, 0, y2, 0), UP, X, (u) => [h * u ** 0.8, (y3 - y2) * (1 - u ** 1.5)], rows, 5, cap, (u) => [0.8 - 0.4 * u + 0.08 * (k.rand() - 0.5), 0.8 * (1 - 0.15 * u)], o(y2));
  // The lamp. At night its light comes from inside, so every side is as bright as the next, whichever way it turns from the lamp in the sky.
  const lamp = (rows: number, round: number): void => {
    if (lit) {
      const glow = k.ramp(L.glow ?? L.body);
      const mid = local(c, 0, (y1 + y2) / 2, 0);
      lathe(k, mid, UP, X, (u) => [0.72 * h * Math.sin(Math.PI * u), ((y2 - y1) / 2) * Math.cos(Math.PI * u)], rows, round, glow, (u) => [0.45 + 0.5 * Math.sin(Math.PI * u), LAMP_LIGHT * (0.7 + 0.3 * Math.sin(Math.PI * u))], o(y1));
    } else {
      box(k, local(c, 0, (y1 + y2) / 2, 0), mul(X, 0.45 * h), mul(UP, (y2 - y1) / 2), mul(Z, 0.45 * h), k.ramp(L.dark ?? L.trim ?? L.body), 0.6, o(y1, "y+y-"));
    }
  };
  if (c.far) {
    box(k, local(c, 0, (y1 - SINK) / 2, 0), mul(X, 0.032), mul(UP, (y1 + SINK) / 2), mul(Z, 0.032), iron, 0.6, o(0, "y+y-"));
    lamp(2, 5);
    roof(1);
    return;
  }
  box(k, local(c, 0, (0.05 * T - SINK) / 2, 0), mul(X, 0.4 * h), mul(UP, (0.05 * T + SINK) / 2), mul(Z, 0.4 * h), iron, 0.5, o(0, "y-"));
  box(k, local(c, 0, (0.05 * T + y1) / 2, 0), mul(X, 0.028), mul(UP, (y1 - 0.05 * T) / 2), mul(Z, 0.028), iron, 0.62, o(0.05 * T, "y+y-"));
  // The lamp's seat: a small collar on the post.
  box(k, local(c, 0, y1 - 0.012, 0), mul(X, 0.5 * h), mul(UP, 0.012), mul(Z, 0.5 * h), iron, 0.7, o(y1));
  lamp(3, 6);
  roof(2);
  ball(k, local(c, 0, y3 + 0.015 * T, 0), UP, X, 0.022 * T, 1, cap, 0.5, 0.85, o(y3), 2, 4);
}

/** The baked light of a lantern's iron and its unlit glass, before the look's `bright`. */
const IRON_LIGHT = 0.9;
/** A lit lamp's baked light at its middle, before the look's `bright`: over full light, so it glows whatever the lamp in the sky does, but not so far over that its amber washes out to white. */
const LAMP_LIGHT = 1.65;

/**
 * A low post-and-rail fence of weathered wood: stout posts a panel apart, two rails between them and one stake in the middle, with air between the
 * rails and under them, so from close by it is a fence and not a wall. It follows the ground from post to post. Old dark wood, so it is a quiet line
 * behind the garden and never a pale band across it. From afar a panel is a post and one dim rail.
 */
function fence(k: Kit, c: Ctx): void {
  const L = c.look;
  const T = L.tall;
  const boards = k.ramp(L.body);
  const dull = k.ramp(L.trim ?? L.body);
  const panels = c.place.panels ?? [];
  const posts = new Set<string>();
  panels.forEach((p, i) => {
    const y0 = c.top(p.x0, p.z0);
    const y1 = c.top(p.x1, p.z1);
    const len = Math.hypot(p.x1 - p.x0, p.z1 - p.z0);
    const along: V3 = [(p.x1 - p.x0) / len, 0, (p.z1 - p.z0) / len];
    const across = cross(along, UP);
    // The garden's side of the panel: the side the trunk is on.
    const inward = across[0] * p.x0 + across[2] * p.z0 < 0 ? 1 : -1;
    // The run comes up from one end to the other.
    const birth = c.start + (RISE * i) / Math.max(1, panels.length);
    const at = (t: number, y: number, off = 0): V3 => [p.x0 + (p.x1 - p.x0) * t + across[0] * off, y0 + (y1 - y0) * t + y, p.z0 + (p.z1 - p.z0) * t + across[2] * off];
    const part = (t: number, skip?: string): PartOpt => ({ birth: birth + 0.04 * t, origin: at(t, 0), skip });
    const postAt = (t: number): void => {
      const key = `${at(t, 0)[0].toFixed(3)},${at(t, 0)[2].toFixed(3)}`;
      if (posts.has(key)) return;
      posts.add(key);
      box(k, at(t, (T - SINK) / 2), mul(along, 0.045), mul(UP, (T + SINK) / 2), mul(across, 0.045), dull, 0.7, part(t, "y-"));
    };
    postAt(0);
    postAt(1);
    const slope: V3 = [(p.x1 - p.x0) / 2, (y1 - y0) / 2, (p.z1 - p.z0) / 2];
    if (c.far) {
      k.sheet((u, v) => add(add(at(0.5, 0.5 * T), slope, 2 * u - 1), UP, 0.2 * T * v), 1, 1, boards, () => [0.6, 1], { origin: at(0.5, 0), birth, span: SPAN, sway: 0, kind: SHEET });
      return;
    }
    // No two rails quite the same grey: each board weathered on its own.
    for (const y of [0.34, 0.76]) box(k, at(0.5, y * T, 0.02 * inward), slope, mul(UP, 0.042), mul(across, 0.016), boards, 0.62 + 0.3 * (k.rand() - 0.5), part(0.5, "x+x-"));
    const tall = T * (0.8 + 0.08 * k.rand());
    box(k, at(0.5, (tall - SINK) / 2), mul(along, 0.026), mul(UP, (tall + SINK) / 2), mul(across, 0.026), dull, 0.55, part(0.5, "y-"));
  });
}

/** The pond's shore: how far it lies from the pond's middle toward an angle. An oval that wanders a little, its own in every garden. */
function shoreOf(c: Ctx): (a: number) => number {
  const A = c.look.wide / 2;
  const B = (c.look.long ?? c.look.wide) / 2;
  const [p1, p2] = [c.pick(5) * TAU, c.pick(6) * TAU];
  return (a) => (1 / Math.hypot(Math.sin(a) / A, Math.cos(a) / B)) * (1 + POND_WANDER * (0.6 * Math.sin(2 * a + p1) + 0.4 * Math.sin(3 * a + p2)));
}

/**
 * A pond in the lane before the trunk: still water lying on the turf's slope inside a rim of low stones, with three lily pads and one bloom. All of it
 * lies flat (FLAT), so a young tree shows over it from the first camera. That camera sees it at a low angle, a row of glyphs deep, so the stones
 * stand on its far shore, behind the water, and thin out to none on the shore nearest it: what it sees is water.
 */
function pond(k: Kit, c: Ctx): void {
  const L = c.look;
  const water = k.ramp(L.body);
  const rock = k.ramp(L.trim ?? L.body);
  const shore = shoreOf(c);
  const [cx, , cz] = c.base;
  // How far the stones reach in from the shore, and how high they stand: least on the shore nearest the first camera (a is 0 toward it).
  const far = (a: number): number => (1 - Math.cos(a)) / 2;
  const rim = (a: number): number => 0.012 + 0.11 * far(a);
  const on = (a: number, r: number, lift: number): V3 => {
    const x = cx + r * Math.sin(a);
    const z = cz + r * Math.cos(a);
    return [x, c.top(x, z) + lift, z];
  };
  const around = c.far ? 8 : 18;
  // Water: deep in the middle and paler at the shore, with a few bright streaks where it takes the sky.
  k.sheet((u, v) => on(v * Math.PI, (shore(v * Math.PI) - rim(v * Math.PI) * 0.5) * u, 0.035), c.far ? 1 : 3, around, water, (u) => [0.2 + 0.45 * u * u + (k.rand() < 0.16 ? 0.35 : 0), 0.82 + 0.18 * u], { origin: c.base, birth: c.start, span: SPAN, sway: 0, kind: SOLID, closed: true });
  // The rim: stones of uneven height, from the water up over their tops and down to the turf.
  const [q1, q2] = [c.pick(7) * TAU, c.pick(8) * TAU];
  const stone = (a: number): number => (0.045 + 0.03 * Math.sin(7 * a + q1) + 0.02 * Math.sin(11 * a + q2)) * far(a) ** 0.7;
  k.sheet((u, v) => {
    const a = v * Math.PI;
    // On the near shore the ring closes to nothing at the water's edge, so the nearest thing the first camera sees there is water.
    return on(a, shore(a) - rim(a) * (1 - u), u === 0 ? 0.03 : u === 1 ? 0.03 - 0.05 * Math.min(1, far(a) * 5) : 0.03 + 0.7 * stone(a));
  }, 2, around, rock, (u) => [0.3 + (u === 0.5 ? 0.3 : 0) + 0.3 * k.rand(), u === 0.5 ? 1 : 0.8], { origin: c.base, birth: c.start + 0.08, span: SPAN, sway: 0, kind: SOLID, closed: true });
  if (c.far) return;
  const pads = k.ramp(L.accent ?? L.body);
  for (let j = 0; j < 3; j++) {
    const a = c.pick(10 + j) * TAU + j * 2.1;
    const out = (0.2 + 0.36 * c.pick(13 + j)) * (shore(a) - rim(a));
    const size = 0.1 + 0.04 * c.pick(16 + j);
    const at = on(a, out, 0.05);
    // A pad is a disc with a notch, lying on the water.
    k.sheet((u, v) => add(at, [size * u * Math.sin(v * 2.7), 0, size * u * Math.cos(v * 2.7)]), 1, 6, pads, (u) => [0.45 + 0.35 * u + 0.15 * k.rand(), 1], { origin: at, birth: c.start + 0.16 + 0.03 * j, span: SPAN, sway: 0, kind: SOLID });
    if (j > 0) continue;
    // The bloom: a low cup of pale petals on the first pad.
    const bloom = k.ramp(L.detail ?? L.accent ?? L.body);
    lathe(k, add(at, UP, 0.012), UP, [1, 0, 0], (u) => [0.075 * (1 - u) ** 0.6, 0.05 * (1 - u) ** 2], 2, 6, bloom, (u) => [0.95 - 0.6 * u, 1], { birth: c.start + 0.24, origin: at, kind: SHEET });
  }
}

/** A stone birdbath: a foot, a turned stem, a wide shallow bowl of water, and a small blue bird on its rim. */
function birdbath(k: Kit, c: Ctx): void {
  const L = c.look;
  const T = L.tall;
  const stone = k.ramp(L.body);
  const water = k.ramp(L.trim ?? L.body);
  const R = L.wide / 2;
  const lip = 0.8 * T;
  const neck = 0.6 * T;
  const X = c.r;
  const grain: LookAt = (u) => [0.8 - 0.3 * u + 0.12 * (k.rand() - 0.5), LIT * (1 - 0.25 * u)];
  const o = (y: number): PartOpt => ({ birth: riseAt(c, y), origin: c.base });
  if (c.far) {
    lathe(k, c.base, UP, X, through([[0.2 * R, neck], [0.5 * R, -SINK]]), 1, 5, stone, grain, o(0));
    lathe(k, c.base, UP, X, through([[0, lip], [R, lip], [0.2 * R, neck]]), 2, 6, stone, (u) => [0.85 - 0.3 * u, LIT], o(neck));
    return;
  }
  lathe(k, c.base, UP, X, through([[0, 0.1 * T], [0.5 * R, 0.1 * T], [0.58 * R, 0.02 * T], [0.58 * R, -SINK]]), 3, 8, stone, grain, o(0));
  // The stem swells in the middle, like turned stone.
  lathe(k, c.base, UP, X, (u) => [(0.17 + 0.1 * Math.sin(Math.PI * u) ** 2 + 0.05 * u) * R, neck - (neck - 0.1 * T) * u], 4, 7, stone, grain, o(0.1 * T));
  // The bowl from underneath, its rim, and the water in it.
  lathe(k, c.base, UP, X, (u) => [R * (0.2 + 0.8 * (1 - u) ** 0.55), neck + (lip - neck) * (1 - u) ** 1.6], 3, 10, stone, (u) => [0.85 - 0.4 * u + 0.1 * (k.rand() - 0.5), LIT * (1 - 0.3 * u)], o(neck));
  lathe(k, c.base, UP, X, through([[0.86 * R, lip - 0.012], [0.93 * R, lip + 0.012], [R, lip]]), 2, 10, stone, () => [0.88 + 0.1 * k.rand(), LIT], o(lip));
  lathe(k, c.base, UP, X, through([[0, lip - 0.02], [0.88 * R, lip - 0.012]]), 1, 10, water, (u) => [0.4 + 0.5 * u + (k.rand() < 0.2 ? 0.2 : 0), LIT], o(lip));
  // The bird: a round body, a head, a tail cocked up and a beak, facing along the rim.
  const feathers = k.ramp(L.accent ?? L.body);
  const beak = k.ramp(L.detail ?? L.accent ?? L.body);
  const way = c.f;
  const sit = add(local(c, 0.86 * R, lip + 0.012, 0), UP, 0.045);
  const b: PartOpt = { birth: riseAt(c, T), origin: sit };
  ball(k, sit, norm(add(way, UP, 0.35)), X, 0.05, 1.5, feathers, 0.35, 0.8, b, 3, 6);
  const head = add(add(sit, way, 0.06), UP, 0.062);
  ball(k, head, UP, X, 0.036, 1, feathers, 0.5, 0.95, b, 2, 6);
  lathe(k, add(head, way, 0.03), way, UP, (u) => [0.016 * u, 0.04 * (1 - u)], 1, 4, beak, () => [0.8, 1], b);
  const tail = add(add(sit, way, -0.06), UP, 0.02);
  k.sheet((u, v) => add(add(add(tail, way, -0.09 * u), UP, 0.06 * u), X, 0.02 * v * (0.5 + u)), 1, 2, feathers, (u) => [0.3 + 0.3 * u, 1], { origin: sit, birth: b.birth, span: SPAN, sway: 0, kind: SHEET });
}

/**
 * A straw skep on a tree stump: a dome of three fat coils, each a pale swell over a dark groove, so it reads as a beehive at a glance; a knob on top,
 * a dark door at its foot, a round board under it, and three bees about it.
 */
function beehive(k: Kit, c: Ctx): void {
  const L = c.look;
  const T = L.tall;
  const straw = k.ramp(L.body);
  const wood = k.ramp(L.trim ?? L.body);
  const X = c.r;
  const Z = c.f;
  const R = L.wide / 2 - 0.03;
  const table = 0.24 * T;
  const crown = 0.95 * T;
  const o = (y: number, skip?: string): PartOpt => ({ birth: riseAt(c, y), origin: c.base, skip });
  // The dome: straight in the sides and round in the shoulder, pinched deep between its coils. With four rows a coil, a pale band lies on each
  // swell and a dark line in each groove, and the outline steps in at every one.
  const coils = c.far ? 2 : 3;
  const swell = (u: number): number => Math.abs(Math.sin(Math.PI * coils * u));
  const dome = (u: number): [number, number] => [R * (1 - (1 - u) ** 2.2) ** 0.5 * (0.76 + 0.24 * swell(u) ** 0.7), table + (crown - table) * (1 - u ** 1.15)];
  lathe(k, c.base, UP, X, dome, coils * (c.far ? 2 : 4), c.far ? 6 : 9, straw, (u) => [0.08 + 0.85 * swell(u) ** 1.5 + 0.06 * (k.rand() - 0.5), LIT * (0.5 + 0.5 * swell(u))], o(table));
  // The board it stands on, and the stump under that.
  lathe(k, c.base, UP, X, through([[0, table], [R + 0.03, table], [R + 0.03, table - 0.04], [0.5 * R, table - 0.04]]), 3, c.far ? 6 : 9, wood, (u) => [0.7 - 0.3 * u, LIT], o(table - 0.04));
  lathe(k, c.base, UP, X, through([[0.5 * R, table - 0.04], [0.62 * R, -SINK]]), 1, c.far ? 5 : 7, wood, (u) => [0.5 - 0.15 * u + 0.1 * (k.rand() - 0.5), LIT * (1 - 0.2 * u)], o(0));
  if (c.far) return;
  ball(k, local(c, 0, crown + 0.012, 0), UP, X, 0.045 * T, 0.9, straw, 0.5, 0.8, o(crown), 2, 5);
  // The door: a dark arch low on the side it faces.
  const door = k.ramp(L.accent ?? L.trim ?? L.body);
  ball(k, local(c, 0, table + 0.09, R * 0.9), Z, X, 0.085, 0.35, door, 0.2, 0.5, o(table), 2, 6);
  const bees = k.ramp(L.detail ?? L.body);
  for (let j = 0; j < 3; j++) {
    const a = c.pick(20 + j) * TAU;
    const out = R * (0.7 + 0.4 * c.pick(23 + j));
    k.speck(local(c, out * Math.sin(a), table + (0.3 + 0.55 * c.pick(26 + j)) * (crown - table), Math.abs(out * Math.cos(a)) * 0.9 + 0.04), bees, c.start + RISE + 0.05, 0.05, 0.9);
  }
}

const FORMS: Record<DecorForm, (k: Kit, c: Ctx) => void> = { bench, lantern, fence, pond, birdbath, beehive };

/** Levels of detail: 0 is the whole decoration, 1 its plain shape for the distance. */
export type DecorDetail = 0 | 1;

/** The look of a decoration, or nothing for an id the catalogue does not hold (one from a later version): it is not drawn. */
export function lookOf(id: string): DecorLook | undefined {
  const i = BY_ID.get(id);
  return i === undefined ? undefined : DECOR[i].look;
}

/**
 * A decoration's mesh in the garden grown from `seed`: its form at its place, drawn from its own seed. `night` lights a lantern. The same garden, id,
 * detail and hour always give the same mesh. Nothing for an id the catalogue does not hold. A check may pass another look, to see what its rules
 * make of one the catalogue would never hold.
 */
export function buildDecor(seed: number, id: string, detail: DecorDetail = 0, night = false, look: DecorLook | undefined = lookOf(id)): Mesh | undefined {
  const layout = layoutOf(seed);
  const place = layout.byId.get(id);
  if (!place || !look) return undefined;
  const world = seed >>> 0;
  const own = hash32(world, plantSeed(id));
  const { plots } = layout.ground;
  // Where a dev flag stands a decoration on a bare island there is no ground to follow: the lie of the land stands in, and the bed does not draw it.
  const top = (x: number, z: number): number => groundTop(plots, world, x, z) ?? landAt(world, x, z) - PLOT_DROP;
  const c: Ctx = {
    look,
    place,
    base: [place.x, top(place.x, place.z), place.z],
    r: [Math.cos(place.yaw), 0, -Math.sin(place.yaw)],
    f: [Math.sin(place.yaw), 0, Math.cos(place.yaw)],
    start: DECOR_START,
    pick: (n) => hash32(own, n) / 4294967296,
    top,
    night: night && look.form === "lantern",
    far: detail === 1,
  };
  const mesh = buildWith(hash32(own, 0xdec0 + detail), 1, look.bright ?? 0.9, (k) => FORMS[look.form](k, c));
  if (CUT_OUT.has(look.form)) mesh.halo = DECOR_HALO;
  return mesh;
}

/**
 * The bench, the birdbath and the beehive are drawn cut out, as the animals and the legendary plants are: the cells around one are left black, so a
 * thing of a few glyphs stands off the grass behind it. The three share one number. The lanterns, the fence and the pond are not: sixteen posts each
 * in a hole of black would be the heaviest thing in the garden, a long band of it round the back heavier still, and the pond lies in the turf.
 */
export const DECOR_HALO = 21;
export const CUT_OUT: ReadonlySet<DecorForm> = new Set<DecorForm>(["bench", "birdbath", "beehive"]);

// ---- the bed: the decorations a garden has, in view, at a level of detail ----

/** Decorations this close to the camera's target are drawn whole; further ones as their plain shape. The first camera sees them all whole. */
export const DECOR_NEAR = 16;
/** Time a frame may spend building decorations. The first build of a frame is always let through, so each shows within a few frames. */
const BUILD_MS = 3;
/** A new decoration glints for this long from its arrival, starting this much brighter, as a new plant does. */
export const DECOR_GLINT_MS = 2200;
const GLINT_LIGHT = 0.9;

/** A decoration as the animals meet it: a circle they walk round, and how high it stands over the ground there. */
export interface Obstacle {
  x: number;
  z: number;
  r: number;
  tall: number;
}

interface Standing {
  place: DecorPlace;
  /** The ground at its middle. */
  y: number;
  /** Whether the land has grown under it yet. */
  grounded: boolean;
}

export class DecorBed {
  private readonly world: number;
  private standing: Standing[] = [];
  /** Built meshes by id, detail and hour. */
  private readonly meshes = new Map<string, Mesh>();
  /** Decorations growing in, by id, and when they arrived (ms, the caller's clock). */
  private readonly arriving = new Map<string, number>();
  private points = 0;
  /** Whether the garden's decorations have been given once: those of the first list are there on opening, and grow in with the garden. */
  private primed = false;
  /** Vertices held in built meshes. */
  verts = 0;
  /** Decorations shown in the last frame at each detail. */
  readonly shown = [0, 0];
  /** True when the last frame had no time to build some decoration. */
  waiting = false;
  /** Decorations the last frame drew as they were built before (the other detail, the other hour), their own mesh still to come. */
  stoodIn = 0;

  constructor(seed: number) {
    this.world = seed >>> 0;
  }

  /** How many the garden has. */
  get count(): number {
    return this.standing.length;
  }

  /** While a decoration is growing in or glinting, frames are needed even when paused. */
  get busy(): boolean {
    return this.arriving.size > 0;
  }

  /** The garden's decorations, where they stand, and whether each has ground under it. */
  get places(): { id: string; form: DecorForm; x: number; y: number; z: number; tall: number; grounded: boolean }[] {
    return this.standing.map((s) => ({ id: s.place.id, form: s.place.form, x: s.place.x, y: s.y, z: s.place.z, tall: s.place.tall, grounded: s.grounded }));
  }

  /** What the animals keep off: the feet of every decoration that stands on ground. */
  obstacles(): Obstacle[] {
    return this.standing.filter((s) => s.grounded).flatMap((s) => s.place.feet.map(([x, z, r]) => ({ x, z, r, tall: s.place.tall })));
  }

  /**
   * The garden's decorations now, by id (the store's unlocks of kind 'decor'), in any order. An id the catalogue does not hold is passed over. One
   * already there keeps its meshes; one that is gone drops them. With `now` (motion allowed), those not there before grow in and glint as a new plant
   * does; without it they simply appear. Returns how many are new.
   */
  set(ids: readonly string[], now?: number): number {
    const before = new Set(this.standing.map((s) => s.place.id));
    const want = new Set(ids.filter((id) => BY_ID.has(id)));
    // Catalogue order, whatever order they were given in: frames then draw and build them the same way round.
    const next: Standing[] = [];
    if (want.size > 0) {
      for (const place of placesFor(this.world)) {
        if (!want.has(place.id)) continue;
        const old = this.standing.find((s) => s.place.id === place.id);
        next.push(old ?? { place, y: groundUnder(this.world, place.x, place.z) ?? 0, grounded: grounded(this.world, this.points, place) });
      }
    }
    for (const [key, mesh] of this.meshes) {
      if (want.has(key.slice(0, key.indexOf("#")))) continue;
      this.meshes.delete(key);
      this.verts -= mesh.verts;
    }
    for (const id of this.arriving.keys()) if (!want.has(id)) this.arriving.delete(id);
    let added = 0;
    for (const s of next) {
      if (before.has(s.place.id)) continue;
      added++;
      if (now !== undefined && this.primed) this.arriving.set(s.place.id, now);
    }
    this.standing = next;
    this.primed = true;
    return added;
  }

  /** The land has grown to `points`. A decoration with no ground under it yet (a dev flag's young garden) is looked at again. True when one now stands. */
  setLand(points: number): boolean {
    this.points = points;
    let stood = false;
    for (const s of this.standing) {
      if (s.grounded) continue;
      s.grounded = grounded(this.world, points, s.place);
      stood ||= s.grounded;
    }
    return stood;
  }

  /** Ends every grow-in at once: motion was paused. */
  settle(): void {
    for (const id of this.arriving.keys()) this.clearArrival(id);
    this.arriving.clear();
  }

  private clearArrival(id: string): void {
    for (const [key, mesh] of this.meshes) {
      if (key.slice(0, key.indexOf("#")) !== id) continue;
      delete mesh.grow;
      delete mesh.glint;
    }
  }

  /**
   * Adds the meshes of the decorations the camera can see to `out`: whole near the target, plain further off, lanterns lit when `night`. Builds what
   * is missing while the frame's time lasts. Past it, a decoration that was built before in another way (the other detail, the other hour's lamp) is
   * drawn that way until its turn comes, so night falling or the camera coming near never takes one out of a frame; only one never built yet waits
   * unseen. `now` is the caller's clock in ms, for growing new ones in.
   */
  pick(cam: Camera, view: View, out: Mesh[], now: number, night: boolean, budget = BUILD_MS): void {
    this.waiting = false;
    this.stoodIn = 0;
    this.shown.fill(0);
    if (this.standing.length === 0) return;
    const deadline = performance.now() + budget;
    let built = 0;
    const tx = cam.target[0];
    const tz = cam.target[2];
    for (const s of this.standing) {
      const p = s.place;
      // One with no ground under it would hang in the air: it waits for the land.
      if (!s.grounded) continue;
      if (!sees(cam, view, p.x, s.y + p.tall / 2, p.z, p.reach + p.tall / 2 + 0.6)) continue;
      const detail: DecorDetail = Math.hypot(p.x - tx, p.z - tz) < DECOR_NEAR ? 0 : 1;
      const lit = night && p.form === "lantern" ? 1 : 0;
      const key = `${p.id}#${detail}#${lit}`;
      let mesh = this.meshes.get(key);
      if (!mesh && built > 0 && performance.now() >= deadline) {
        this.waiting = true;
        // The same lamp at the other detail first, since a lit lantern among unlit ones shows more than a plain one among whole ones.
        mesh = this.meshes.get(`${p.id}#${1 - detail}#${lit}`) ?? this.meshes.get(`${p.id}#${detail}#${1 - lit}`) ?? this.meshes.get(`${p.id}#${1 - detail}#${1 - lit}`);
        if (!mesh) continue;
        this.stoodIn++;
      } else if (!mesh) {
        mesh = buildDecor(this.world, p.id, detail, night);
        built++;
        if (!mesh) continue;
        this.meshes.set(key, mesh);
        this.verts += mesh.verts;
      }
      this.arrive(p.id, mesh, now);
      this.shown[detail]++;
      out.push(mesh);
    }
  }

  /** Sets a growing decoration's own grow value and glint for this frame, and ends its arrival once it has grown and glinted. */
  private arrive(id: string, mesh: Mesh, now: number): void {
    const at = this.arriving.get(id);
    if (at === undefined) {
      if (mesh.grow !== undefined || mesh.glint !== undefined) {
        delete mesh.grow;
        delete mesh.glint;
      }
      return;
    }
    const age = Math.max(0, now - at);
    if (age >= DECOR_GLINT_MS) {
      this.arriving.delete(id);
      this.clearArrival(id);
      return;
    }
    const t = Math.min(1, age / GROW_IN_MS);
    // From the moment its foot starts to rise to its top in place, eased out.
    mesh.grow = DECOR_START + (1 - DECOR_START) * (1 - (1 - t) * (1 - t));
    mesh.glint = GLINT_LIGHT * (1 - age / DECOR_GLINT_MS) ** 2;
  }
}

/** The ids the ?decor dev flag asks for: "all" is the whole catalogue, else the ids named, the catalogue's own kept. */
export function askedDecor(flag: string): string[] {
  return flag === "all" ? DECOR.map((d) => d.id) : flag.split(",").map((id) => id.trim()).filter((id) => BY_ID.has(id));
}
