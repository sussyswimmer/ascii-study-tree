// Base plants (spec 2.3, decision 41): where slot i stands around the trunk's foot, each species' mesh from its look in species.json, and the bed that keeps
// the meshes of the plants in view at a level of detail. Pure: no DOM, no clock of its own (times are passed in), no randomness but seeded streams.
//
// Placement: on the island, slot i is the i-th accepted point of a golden-angle (phyllotaxis) spiral of equal area per point, starting TRUNK_CLEAR out
// from the trunk, so no plant ever covers the trunk, its root flare or its widest girth (0.9). A point is skipped where it would stand in the lane
// between the first camera and the trunk (so the young tree shows from the home view). The island holds ISLAND_CAPACITY plants (48).
// Past that, plants go into beds on the land: BED_SEATS (19) slots in turn fill one bed (its middle, then two rings), so the sessions of a few weeks
// stand together, and the beds lie on a second, wider spiral past the island's rim with open turf between them. A big collection then shows as beds,
// not an even scatter. A place depends only on its slot, so adding plant n never moves plants 0 to n-1. A bed can stand among the scenery (a known
// limit: plots are seeded without knowing where plants will go, so a far plant may share its spot with a bush or a tree's foot).

import speciesFile from "../../assets/catalog/species.json" with { type: "json" };
import { groundAt as landAt, hash32, ISLAND_RADIUS } from "../world/world.ts";
import { type Camera, sees, type View } from "./camera.ts";
import { buildWith, BUSH, islandGround, type Kit, type Mesh, type PetalShape, SOLID } from "./garden.ts";
import { add, clamp01, cross, dot, mix3, mul, norm, perp, sub, turn, UP, type V3 } from "./vec.ts";

export type Rarity = "common" | "uncommon" | "rare" | "epic" | "legendary";
/** One form for each species: at this size a plant is known by its outline, so no two share one. */
export type Form =
  | "daisy" | "clover" | "tulip" | "tuft" | "mushroom" | "cup"
  | "bell" | "lavender" | "fern" | "sunflower" | "poppy" | "foxglove"
  | "trumpet" | "lily" | "crystal" | "glowcap" | "iris"
  | "star" | "orchid" | "rose" | "lotus"
  | "phoenix" | "sapling" | "vine";

/** How a species is drawn: its form (code, here) and its numbers and colours (assets/catalog/species.json). */
export interface Look {
  form: Form;
  /** Height of the stem, or of the form's main rise, in world units. */
  tall: number;
  /** Size of the head. Heads are sized so they read about equal within a rarity. */
  size: number;
  /** How far the head leans over to show its face, in degrees. */
  nod?: number;
  /** Ramps, dark to light. The Collection marks a species with the middle stop of its petals. */
  petals: string[];
  accent?: string[];
  /** Leaves, and the stem unless it has its own. Without them a plant takes a fresh green, lighter than the turf. */
  leaves?: string[];
  stem?: string[];
  /** A crown in lobes of different tints (the glasswing sapling): one ramp a lobe, in turn. */
  tints?: string[][];
  /** Spots on a cap. */
  spots?: string;
  /** Baked light scale: rarer plants are brighter, so their top shades lift toward white. */
  bright?: number;
  /** Colours of the specks that rise over rare, epic and legendary plants (and a glow cap's spores). */
  sparks?: string[];
}

export interface SpeciesLook {
  id: string;
  name: string;
  rarity: Rarity;
  look: Look;
}

/** The catalogue in its own order (spec 2.3): 24 species. */
export const CATALOG: readonly SpeciesLook[] = (speciesFile as unknown as { species: SpeciesLook[] }).species;
const BY_ID = new Map(CATALOG.map((s) => [s.id, s]));

/** A plant as the renderer is given it: the store's plant has these and more. */
export interface PlantIn {
  id: string;
  species: string;
  slot: number;
}

/** Heights a plant of each rarity stands to, ground to its top, in world units. The tree's trunk is 0.45 at a sprout, about 1.9 at 2 hours and 10 full grown. */
export const HEIGHT_BAND: Record<Rarity, [lo: number, hi: number]> = {
  common: [0.35, 0.62],
  uncommon: [0.55, 0.82],
  rare: [0.6, 0.92],
  epic: [0.7, 1.0],
  legendary: [0.9, 1.15],
};

// ---- placement ----

/** No plant's centre comes nearer the trunk's middle than this: the widest trunk (0.9) with its root lobes (1.6 times as wide at the foot) and room for a plant. */
export const TRUNK_CLEAR = 1.9;
/** No two plants' centres are nearer than this. A plant reaches at most PLANT_REACH from its centre, so neighbours never overlap. */
export const PLANT_SPACING = 0.8;
export const PLANT_REACH = 0.4;
/** Island plants stand within this distance of the middle, clear of the rim (the island's radius is 5.3; its rim dips to 0.935 of that). */
export const ISLAND_EDGE = 4.45;
/** Past the island the beds skip the rim and the first ring that tucks under it: no bed reaches nearer the middle than this. */
const LAND_FROM = 6.2;
/** Seats in a bed are on a six-sided lattice this far apart. */
const BED_RING = 0.9;
/** A bed's seats, in the order they fill: its middle, the ring of 6 around it, then the 12 of the next ring, each ring going round. Lattice units. */
const SEATS: readonly [x: number, z: number][] = ((): [number, number][] => {
  const out: [number, number, number, number][] = [];
  for (let q = -2; q <= 2; q++) {
    for (let r = -2; r <= 2; r++) {
      if (Math.abs(q + r) > 2) continue;
      const x = q + r / 2;
      const z = (r * Math.sqrt(3)) / 2;
      const ring = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
      const a = Math.atan2(x, z);
      out.push([ring, a < 0 ? a + 2 * Math.PI : a, x, z]);
    }
  }
  out.sort((m, n) => m[0] - n[0] || m[1] - n[1]);
  return out.map(([, , x, z]) => [x, z]);
})();
/** Plants in one bed: 19, a few weeks of sessions. */
export const BED_SEATS = SEATS.length;
/** How far a bed reaches from its middle, its plants' reach included. */
const BED_REACH = 2 * BED_RING + PLANT_REACH;
/** Area of the beds' spiral per bed, and the most a bed's hash nudges it: room for the bed and a stretch of open turf around it. */
const BED_AREA = 34;
const BED_NUDGE = 0.25;
/** A plant's own nudge inside its bed. Seats are BED_RING apart, so with two nudges they stay PLANT_SPACING apart. */
const SEAT_NUDGE = 0.04;
/** The lane kept clear between the first camera (on +z) and the trunk: this wide each side of the line, out to this far. */
export const LANE = 0.95;
export const LANE_DEPTH = 3.8;
/** Area of the spiral per point, and the most a slot's hash nudges it. */
const AREA = 0.96;
const NUDGE = 0.07;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/**
 * The highest slot placed. Slots count the plants a garden has ever had, so a real one stays far below this; a larger, negative or non-whole slot is
 * bad data (a damaged import), and PlantBed.set leaves that plant out rather than place it that far out.
 */
export const MAX_SLOT = 100_000;
/** Whether a slot can be placed. */
export const goodSlot = (slot: number): boolean => Number.isInteger(slot) && slot >= 0 && slot <= MAX_SLOT;

/** The island's places, in slot order: the spiral's points inside ISLAND_EDGE, outside the lane. */
const ISLAND_PLACES = ((): [x: number, z: number][] => {
  const out: [number, number][] = [];
  for (let k = 0; ; k++) {
    const r = Math.sqrt(TRUNK_CLEAR * TRUNK_CLEAR + (k * AREA) / Math.PI);
    if (r > ISLAND_EDGE) return out;
    const a = k * GOLDEN;
    const x = r * Math.sin(a);
    const z = r * Math.cos(a);
    if (z > 0 && z < LANE_DEPTH && Math.abs(x) < LANE) continue;
    out.push([x, z]);
  }
})();

/** How many plants the island holds before they go into beds on the land. */
export const ISLAND_CAPACITY = ISLAND_PLACES.length;

/** A number in [0, 1) for one use of one slot or bed. */
const pickOf = (salt: number, i: number): number => hash32(salt, i) / 4294967296;

/** The middle of bed b on the land: a golden-angle spiral of BED_AREA per bed, nudged a little, clear of the island's rim. */
function bedAt(b: number): [x: number, z: number] {
  const r0 = LAND_FROM + BED_REACH;
  const r = Math.sqrt(r0 * r0 + (b * BED_AREA) / Math.PI) + BED_NUDGE * pickOf(0xbe0d, b);
  const a = b * GOLDEN + 0.3 * (pickOf(0xbe0e, b) - 0.5) / Math.max(1, r);
  return [r * Math.sin(a), r * Math.cos(a)];
}

/** Where slot i stands on the ground, x and z. Stable: it depends on i alone. A slot outside 0 to MAX_SLOT (or not a number) is held to that range. */
export function placeFor(slot: number): { x: number; z: number; island: boolean } {
  const i = Number.isFinite(slot) ? Math.min(MAX_SLOT, Math.max(0, Math.floor(slot))) : 0;
  const h = hash32(0x91a7, i);
  const a = ((h & 0xffff) / 65536) * Math.PI * 2;
  if (i < ISLAND_CAPACITY) {
    const [x, z] = ISLAND_PLACES[i];
    const n = NUDGE * ((h >>> 16) / 65536);
    return { x: x + n * Math.sin(a), z: z + n * Math.cos(a), island: true };
  }
  const j = i - ISLAND_CAPACITY;
  const b = Math.floor(j / BED_SEATS);
  const seat = j % BED_SEATS;
  const [bx, bz] = bedAt(b);
  // The lattice is turned by the bed's own hash, so beds do not all line up.
  const turnBy = pickOf(0xbe0f, b) * Math.PI * 2;
  const c = Math.cos(turnBy);
  const sn = Math.sin(turnBy);
  const [sx, sz] = SEATS[seat];
  const n = SEAT_NUDGE * ((h >>> 16) / 65536);
  return { x: bx + BED_RING * (sx * c + sz * sn) + n * Math.sin(a), z: bz + BED_RING * (sz * c - sx * sn) + n * Math.cos(a), island: false };
}

/** The ground under a place: the island's top on the island, the world's rolling land past it. `world` is the garden's seed. */
export function groundFor(x: number, z: number, world: number): number {
  const r = Math.hypot(x, z);
  return r <= ISLAND_RADIUS ? islandGround(r) : landAt(world, x, z) - 0.04;
}

/** A plant's own seed, from its id (FNV-1a 32 over the UTF-16 units, mixed): its lean, turn, size and petal counts. */
export function plantSeed(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return hash32(h >>> 0, 0x9147);
}

// ---- the forms ----
//
// A base plant is small: its whole spot is 0.8 across, which the nearest camera draws about 22 glyphs wide and the opening one about 7. So each form is
// a few bold masses in two or three clear colours, never fine line work: a stem thick enough to draw as a line of glyphs, leaves in a green lighter
// than the turf, and a head whose outline is its own (a disc, an egg, a spire, a hook of bells, a star). Rarity shows in size, in light and in specks.

/** Where a plant stands and how it is turned, drawn once from its seed. */
interface Ctx {
  look: Look;
  rarity: Rarity;
  base: V3;
  /** Outward from the trunk, turned a little: the way the stem curves. */
  away: V3;
  /** The way faces turn: toward the first camera, a little outward. */
  face: V3;
  /** Across the first camera's view, to one side or the other: the way a plant with a profile (a hook of bells, an arching spray) leans, so it shows. */
  side: V3;
  /** Grow value at which it starts to rise. */
  start: number;
  /** Size against its look, 0.94 to 1.06. */
  s: number;
  spin: number;
}

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;
/** Foliage of a plant that names none: a fresh green, lighter than the turf it stands on, so stems and leaves show. */
const GREEN = ["#17521c", "#3f9a34", "#86d04a", "#d6f58e"];

/** A way on the ground at an angle from +z. */
const flat = (a: number): V3 => [Math.sin(a), 0, Math.cos(a)];
/** Facing: up, tipped by `nod` degrees toward a way. */
const facing = (toward: V3, nod: number): V3 => norm(add(mul(UP, Math.cos(nod * RAD)), toward, Math.sin(nod * RAD)));
/** The ramps a plant's stem and leaves are drawn in. */
const stemOf = (k: Kit, L: Look): number => k.ramp(L.stem ?? L.leaves ?? GREEN);
const leafOf = (k: Kit, L: Look): number => k.ramp(L.leaves ?? GREEN);

/** A stem along points, tapering to `taper` of its width, thick enough to draw. */
function stem(k: Kit, pts: V3[], r: number, tones: number, start: number, sway: number, taper = 0.5, sides = 4): void {
  const last = Math.max(1, pts.length - 1);
  const nodes = pts.map((p, i) => ({
    p,
    t: norm(sub(pts[Math.min(last, i + 1)], pts[Math.max(0, i - 1)])),
    r: r * (1 - ((1 - taper) * i) / last),
    birth: start + (0.12 * i) / last,
    sway: sway * (i / last) ** 2,
  }));
  k.tube(nodes, tones, { span: 0.06, sides, origin: pts[0] });
}

/** A stem that rises `tall` from a foot and bows `out` along a way. Returns where it ends. */
function riser(k: Kit, foot: V3, tall: number, dir: V3, out: number, r: number, tones: number, start: number, sway: number): V3 {
  const at = (u: number): V3 => add(add(foot, UP, tall * u), dir, out * u * u);
  stem(k, [0, 0.34, 0.67, 1].map(at), r, tones, start, sway);
  return at(1);
}

/**
 * A surface turned about the axis h through c: `prof` gives the radius and the distance along h, for u from 0 to 1. `rim` may scallop it round.
 * Drawn as a sheet (lit toward the eye) unless a kind is given.
 */
function lathe(
  k: Kit, c: V3, h: V3, prof: (u: number) => [r: number, z: number], nu: number, nv: number, tones: number, look: (u: number, v: number) => [number, number],
  o: { birth: number; sway: number; kind?: number; origin?: V3; rim?: (a: number, u: number) => number },
): void {
  const rho = perp(h);
  const tau = cross(h, rho);
  k.sheet((u, v) => {
    const a = v * Math.PI;
    const [r0, z] = prof(clamp01(u));
    const r = o.rim ? r0 * o.rim(a, u) : r0;
    return add(add(add(c, h, z), rho, r * Math.cos(a)), tau, r * Math.sin(a));
  }, nu, nv, tones, look, { origin: o.origin ?? c, birth: o.birth, span: 0.15, sway: o.sway, kind: o.kind, closed: true });
}

/** A ball, flattened or stretched along h: a bud, a pompom, a pod, a lobe of a crown. Its tone runs from `lo` underneath to `hi` on top. */
function ball(k: Kit, c: V3, h: V3, r: number, long: number, tones: number, lo: number, hi: number, birth: number, sway: number, nu = 4, nv = 6, kind?: number): void {
  lathe(k, c, h, (u) => [r * Math.sin(u * Math.PI), long * r * Math.cos(u * Math.PI)], nu, nv, tones, (u) => [hi + (lo - hi) * u + 0.08 * (k.rand() - 0.5), 1.05 - 0.3 * u], { birth, sway, kind });
}

/** A bell that hangs along `drop` from c: narrow at its shoulder, flared at its lip, paler there. */
function bell(k: Kit, c: V3, drop: V3, len: number, wide: number, tones: number, birth: number, sway: number, nv = 6): void {
  lathe(k, c, drop, (u) => [wide * (0.3 + 0.5 * (1 - (1 - u) ** 2.5) + 0.2 * u ** 6), len * u], 3, nv, tones,
    (u) => [0.12 + 0.55 * u + (u > 0.8 ? 0.3 : 0), (0.8 + 0.25 * u) * (u > 0.8 ? 1.25 : 1)], { birth, sway, rim: (a, u) => 1 + 0.14 * u ** 5 * Math.cos(a * 5) });
}

/** A ring of petals around h: n of them, with the shape and the look given. */
function whorl(k: Kit, c: V3, h: V3, n: number, q: PetalShape, tones: number, birth: number, sway: number, look: (u: number, v: number) => [number, number], phase = 0, nu = 6, nv = 4, rho = perp(h)): void {
  for (let j = 0; j < n; j++) k.petal(c, h, turn(rho, h, phase + (j / n) * TAU), q, [6, 14], tones, birth + 0.01 * (j % 2), sway, look, nu, nv);
}

/** Leaves lying out low around the foot, like a rosette. */
function rosette(k: Kit, c: Ctx, n: number, len: number, wide: number, tones: number, lift = 0.45, nu = 3): void {
  for (let j = 0; j < n; j++) {
    const a = c.spin + 0.6 + j * 2.4;
    k.leaf(add(c.base, UP, 0.012), norm(add(flat(a), UP, lift * (0.8 + 0.4 * k.rand()))), len * c.s * (0.85 + 0.3 * k.rand()), wide, c.start + 0.01 * j, tones, 0.012, 0.15 + 0.25 * k.rand(), { nu });
  }
}

/** The way on a flower's face that points to `toward` as nearly as it can: petals are counted round from it, so one petal comes to the eye. */
const faceRho = (h: V3, toward: V3): V3 => {
  const r = sub(toward, mul(h, dot(toward, h)));
  return Math.hypot(r[0], r[1], r[2]) < 1e-4 ? perp(h) : norm(r);
};

function speckBall(k: Kit, c: Ctx, tones: number, at: V3, r: number, rise: number, count: number): void {
  for (let i = 0; i < count; i++) {
    const a = k.rand() * TAU;
    const d = r * Math.sqrt(k.rand());
    k.speck(add(at, [Math.sin(a) * d, rise * k.rand(), Math.cos(a) * d]), tones, c.start + 0.3 + 0.1 * k.rand(), 0.04 + 0.03 * k.rand(), 0.8 + 0.4 * k.rand());
  }
}

/**
 * Rarity's mark, the one thing that still shows from the home view, where a plant is a few cells: specks in the plant's own colours rising over its
 * head, more the rarer it is. Coloured, never white, so a rare plant keeps its species' colour instead of turning into a pale blob. They rise in a
 * narrow column over the head, not a cloud around it, so the plant's outline stays its own.
 */
const RARITY_SPARKS: Record<Rarity, number> = { common: 0, uncommon: 0, rare: 4, epic: 8, legendary: 13 };
function rarityMark(k: Kit, c: Ctx): void {
  const n = RARITY_SPARKS[c.rarity];
  if (n === 0) return;
  const L = c.look;
  const tones = k.ramp(L.sparks ?? L.petals.slice(-3));
  const [, hi] = HEIGHT_BAND[c.rarity];
  speckBall(k, c, tones, add(c.base, UP, hi * c.s * 0.72), 0.2, 0.26 + 0.01 * n, n);
}

// ---- common ----

/** Two daisies, one over the other: flat rings of pale rays round a domed golden eye, over a rosette of spoon leaves. */
function daisy(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const stems = stemOf(k, L);
  rosette(k, c, 6, 0.17, 0.4, leafOf(k, L));
  const blooms: [tall: number, size: number, out: number, nod: number, turnBy: number][] = [[L.tall, L.size, 0.05, L.nod ?? 45, 0], [L.tall * 0.62, L.size * 0.7, 0.16, 58, 2.2]];
  blooms.forEach(([tall, size, out, nod, turnBy], j) => {
    const dir = turn(c.away, UP, turnBy);
    const top = riser(k, c.base, tall * S, dir, out * S, 0.02, stems, c.start + 0.03 * j, 0.03);
    k.heads.daisy(top, facing(norm(add(c.face, dir, 0.5 * j)), nod), size * S, c.start + 0.13 + 0.03 * j, 0.03, L.petals, L.accent ?? []);
  });
}

/** A low mat of three-part leaves, each leaflet with a pale chevron, and three round pink heads standing over it. */
function clover(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const leaves = leafOf(k, L);
  const stems = stemOf(k, L);
  const heads = k.ramp(L.petals);
  for (let j = 0; j < 7; j++) {
    const a = c.spin + j * 2.4;
    const dir = flat(a);
    const out = (0.08 + 0.17 * ((j * 0.37) % 1)) * S;
    const top = add(add(c.base, dir, out), UP, (0.1 + 0.08 * k.rand()) * S);
    stem(k, [add(c.base, dir, 0.02), top], 0.011, stems, c.start, 0.01, 0.8, 3);
    const q: PetalShape = { len: 0.125 * S, hw: 0.09 * S, tilt: [70, 96], pw: 1, cup: 0.15, ruffle: 0, outline: k.outlines.round, notch: 0.2 };
    whorl(k, top, UP, 3, q, leaves, c.start + 0.06, 0.012, (u, v) => [0.3 + 0.45 * u + (Math.abs(u - 0.5) < 0.14 && Math.abs(v) < 0.8 ? 0.3 : 0), 0.7 + 0.35 * u], a, 4, 4);
  }
  const R = L.size * S;
  for (let j = 0; j < 3; j++) {
    const dir = flat(c.spin + 1.2 + j * 2.2);
    const tall = L.tall * S * (1 - 0.2 * j);
    const top = riser(k, add(c.base, dir, 0.03), tall, dir, (0.05 + 0.07 * j) * S, 0.014, stems, c.start + 0.03 * j, 0.03);
    const m = R * (1 - 0.1 * j);
    // A pompom: a ball deep pink underneath and pale on top, rough with florets.
    ball(k, add(top, UP, m * 0.7), UP, m, 1, heads, 0.15, 0.8, c.start + 0.14 + 0.03 * j, 0.03, 4, 7);
    for (let f = 0; f < 9; f++) {
      const b = f * 2.4;
      const d = norm([Math.sin(b) * 0.9, 0.25 + 0.7 * ((f * 0.31) % 1), Math.cos(b) * 0.9]);
      k.leaf(add(add(top, UP, m * 0.7), d, m * 0.7), d, m * 0.6, 0.5, c.start + 0.16 + 0.03 * j, heads, 0.03, 0.5 + 0.3 * k.rand(), { nu: 2 });
    }
  }
}

/** One tulip: an egg-shaped cup of six petals on a straight stem, between two broad grey-green leaves that stand up round it. */
function tulip(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const leaves = leafOf(k, L);
  const top = riser(k, c.base, L.tall * S, c.away, 0.03 * S, 0.024, stemOf(k, L), c.start, 0.03);
  for (let j = 0; j < 3; j++) {
    const a = c.spin + j * 2.2;
    k.leaf(add(c.base, UP, 0.01), norm(add(flat(a), UP, 1.9 - 0.5 * j)), (0.34 - 0.05 * j) * S, 0.2, c.start + 0.02 * j, leaves, 0.02, 0.15 + 0.15 * k.rand(), { nu: 4 });
  }
  k.heads.tulip(top, facing(c.face, L.nod ?? 6), L.size * S, c.start + 0.14, 0.035, L.petals, []);
}

/** A tussock: a sheaf of bright blades standing up from one foot and falling outward at their tips, green to gold, with two slim seed heads among them. */
function tuft(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const blades = k.ramp(L.petals);
  const heads = k.ramp(L.accent ?? L.petals);
  const n = 24;
  for (let j = 0; j < n; j++) {
    const a = c.spin + j * 2.4;
    const spread = (j * 0.618) % 1;
    // The inner blades stand, the outer lean; all of them droop outward as they rise, so the outer ones are shorter and the tuft keeps inside its spot.
    const axis = norm(add(flat(a), UP, 3.6 - 2.5 * spread));
    k.leaf(add(c.base, flat(a), 0.04 * spread), axis, L.tall * S * (1 - 0.38 * spread) * (0.88 + 0.12 * k.rand()), 0.12, c.start + 0.01 * (j % 5), blades, 0.02 + 0.03 * spread, 0.35 + 0.3 * k.rand(), { nu: 3, ao: 1.3 });
  }
  for (let j = 0; j < 2; j++) {
    const dir = flat(c.spin + 0.7 + j * 2.9);
    const top = riser(k, c.base, L.tall * S * (0.84 - 0.1 * j), dir, 0.06 * S, 0.012, heads, c.start + 0.05, 0.04);
    // A seed head: a slim spindle the colour of straw.
    const h = norm(add(UP, dir, 0.3));
    lathe(k, top, h, (u) => [0.017 * S * Math.sin(Math.PI * u ** 0.8) ** 0.7, L.size * S * (1 - u)], 3, 4, heads, (u) => [0.3 + 0.6 * (1 - u), 0.85 + 0.15 * (1 - u)], { birth: c.start + 0.14, sway: 0.045, origin: top });
  }
}

/** A cluster of capped mushrooms: round red caps with white spots on thick pale stalks, a dark frill of gills under each rim. */
function mushroom(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const cap = k.ramp(L.petals);
  const stalk = k.ramp(L.accent ?? ["#8a8068", "#d8d0b8", "#fff8e8"]);
  const spots = L.spots ? k.ramp([L.spots, L.spots]) : -1;
  for (let j = 0; j < 3; j++) {
    const a = c.spin + j * 2.4;
    const out = j === 0 ? 0 : (0.15 + 0.04 * k.rand()) * S;
    const wide = L.size * S * (j === 0 ? 1 : 0.58 + 0.12 * k.rand());
    const tall = L.tall * S * (j === 0 ? 1 : 0.5 + 0.18 * k.rand());
    const foot = add(c.base, flat(a), out);
    const top = add(add(foot, UP, tall), c.away, 0.02 * j);
    const start = c.start + 0.03 * j;
    k.tube([foot, mix3(foot, top, 0.5), top].map((p, i) => ({ p, t: UP, r: Math.max(0.02, wide * (0.3 - 0.07 * i)), birth: start + 0.05 * i, sway: 0 })), stalk, { span: 0.06, sides: 6 });
    // A dome that curls under at its rim, pale there and deep in colour on top.
    const y = (bend: number): number => wide * 0.66 * (Math.cos(bend) - 0.2);
    lathe(k, top, UP, (u) => [wide * Math.sin(u * 1.95), y(u * 1.95)], 5, 10, cap, (u) => [0.3 + 0.5 * (1 - u) + (u > 0.82 ? 0.3 : 0) + k.rand() * 0.06, 0.8 + 0.35 * (1 - u)], { birth: start + 0.1, sway: 0, kind: SOLID });
    if (spots < 0) continue;
    for (let m = 0; m < 6; m++) {
      const b = c.spin + m * 2.4 + j;
      const bend = (0.22 + 0.5 * ((m * 0.37) % 1)) * 1.95;
      const r = wide * Math.sin(bend) * 1.03;
      k.bead([top[0] + r * Math.sin(b), top[1] + y(bend) + 0.012, top[2] + r * Math.cos(b)], wide * 0.17, spots, top, start + 0.14, 0);
    }
  }
}

/** Three glossy five-petalled cups at three heights on branching stems, over a low ruff of cut leaves. */
function cup(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const eye = k.ramp(L.accent ?? L.petals);
  const stems = stemOf(k, L);
  rosette(k, c, 6, 0.16, 0.45, leafOf(k, L), 0.4);
  for (let j = 0; j < 3; j++) {
    const dir = flat(c.spin + j * 2.2);
    const tall = L.tall * S * (1 - 0.24 * j);
    const top = riser(k, c.base, tall, dir, (0.06 + 0.09 * j) * S, 0.016, stems, c.start + 0.03 * j, 0.03);
    const h = facing(norm(add(c.face, dir, 0.6)), (L.nod ?? 28) + 8 * j);
    const m = L.size * S * (1 - 0.08 * j);
    const q: PetalShape = { len: m, hw: 0.62 * m, tilt: [30, 60], pw: 1, cup: 0.6, ruffle: 0.03, outline: k.outlines.round };
    whorl(k, top, h, 5, q, tones, c.start + 0.14 + 0.03 * j, 0.03, (u) => [0.3 + 0.6 * u, 0.8 + 0.5 * u], k.rand() * TAU);
    k.dome(top, h, 0.3 * m, 0.2 * m, eye, c.start + 0.16, 0.03);
  }
}

// ---- uncommon ----

/** A stem that rises and hooks over to one side, a row of bells hanging from the hook, over a sheaf of strap leaves. */
function bells(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const stems = stemOf(k, L);
  const leaves = leafOf(k, L);
  const tall = L.tall * S;
  const reach = 0.21 * S;
  const at = (u: number): V3 => add(add(add(c.base, UP, tall * Math.sin(2.05 * u)), c.side, reach * u * u), c.away, 0.02 * u);
  stem(k, [0, 0.2, 0.4, 0.6, 0.8, 1].map(at), 0.02, stems, c.start, 0.05, 0.45);
  for (let j = 0; j < 5; j++) {
    const b = c.spin + j * 2.4;
    k.leaf(add(c.base, UP, 0.01), norm(add(add(flat(b), UP, 2), c.side, -0.35)), tall * (0.4 + 0.1 * k.rand()), 0.12, c.start, leaves, 0.02, 0.15 + 0.15 * k.rand(), { nu: 3 });
  }
  // Few and large, on stalks of two lengths, so each bell hangs clear of the next.
  const n = 4;
  for (let j = 0; j < n; j++) {
    const u = 0.52 + (0.48 * j) / (n - 1);
    const p = at(u);
    const drop = norm(add(add([0, -1, 0], c.side, 0.12), c.face, j % 2 ? 0.35 : -0.05));
    const from = add(p, drop, (0.015 + 0.05 * (j % 2)) * S);
    const big = L.size * S * (1 - 0.06 * j);
    bell(k, from, drop, 1.15 * big, 0.48 * big, tones, c.start + 0.14 + 0.015 * j, 0.05);
  }
}

/** A grey-green mound, and a fan of slim stems each ending in an ear of violet florets. */
function lavender(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const leaves = leafOf(k, L);
  for (let j = 0; j < 11; j++) {
    const a = c.spin + j * 2.4;
    k.leaf(add(c.base, UP, 0.01), norm(add(flat(a), UP, 0.5 + 0.9 * ((j * 0.37) % 1))), (0.2 + 0.05 * k.rand()) * S, 0.14, c.start, leaves, 0.01, 0.25 + 0.3 * k.rand(), { nu: 3 });
  }
  const stems = 7;
  for (let j = 0; j < stems; j++) {
    // The middle stem stands; the rest fan out round it, so each ear stands clear of its neighbours.
    const a = c.spin + 0.4 + j * (TAU / (stems - 1));
    const splay = j === 0 ? 0.03 : 0.3 + 0.12 * k.rand();
    const dir = norm(add(UP, flat(a), splay));
    const tall = L.tall * S * (j === 0 ? 1 : 0.8 + 0.14 * k.rand());
    const top = add(c.base, dir, tall);
    stem(k, [c.base, mix3(c.base, top, 0.5), top], 0.011, leaves, c.start + 0.02 * j, 0.05, 0.8, 3);
    const len = L.size * S * (j === 0 ? 1.1 : 1);
    // The ear: a spindle banded with whorls of florets, paler to its tip.
    lathe(k, top, dir, (u) => [0.2 * len * Math.sin(Math.PI * (1 - u) ** 0.75) ** 0.6, len * (1 - u)], 5, 5, tones,
      (u) => [0.25 + 0.55 * (1 - u) + (Math.sin(u * 14) > 0.2 ? 0.12 : -0.1), 0.85 + 0.3 * (1 - u)], { birth: c.start + 0.13 + 0.01 * j, sway: 0.05, origin: top });
  }
}

/** Arching fronds in a shuttlecock, each a curved rib with paired leaflets that shrink to its tip, round a young frond still curled. */
function fern(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const fronds = 7;
  const span = L.tall * S / 0.56;
  for (let j = 0; j < fronds; j++) {
    const a = c.spin + j * (TAU / fronds) + 0.3 * k.rand();
    const dir = flat(a);
    const len = span * (j === 0 ? 1 : 0.82 + 0.18 * k.rand());
    const P = (t: number): V3 => add(add(c.base, dir, len * 0.3 * t), UP, len * (t - 0.44 * t * t));
    stem(k, [0, 0.25, 0.5, 0.75, 1].map(P), 0.013, tones, c.start + 0.02 * j, 0.04);
    const pairs = 6;
    for (let m = 0; m < pairs; m++) {
      const t = 0.16 + (0.8 * m) / pairs;
      const tangent = norm(sub(P(t + 0.02), P(t - 0.02)));
      const side = norm(cross(tangent, UP));
      for (const sign of [1, -1]) {
        const axis = norm(add(add(mul(side, sign), tangent, 0.45), UP, -0.15));
        k.leaf(P(t), axis, len * 0.21 * (1 - 0.75 * t), 0.36, c.start + 0.08 + 0.12 * t, tones, 0.04 * t, 0.15 + 0.5 * t + 0.1 * k.rand(), { nu: 2, ao: 0.8 + 0.3 * t });
      }
    }
  }
  // The crozier: a young frond rising in the middle, its tip rolled up.
  const R = 0.05 * S;
  const up = span * 0.36;
  const curl: V3[] = [0, 0.5, 1].map((u): V3 => add(c.base, UP, up * u));
  for (let m = 1; m <= 6; m++) {
    const th = (m / 6) * 4.4;
    const r = R * (1 - 0.1 * m);
    curl.push(add(add(add(c.base, UP, up + R), c.side, r * Math.sin(th)), UP, -r * Math.cos(th)));
  }
  stem(k, curl, 0.02, tones, c.start + 0.06, 0.02, 0.7);
}

/** One tall stem with broad leaves and a heavy golden head: a ring of rays around a wide dark disc. */
function sunflower(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const disc = k.ramp(L.accent ?? ["#1a0c04", "#4a2a10", "#7a4a1a"]);
  const leaves = leafOf(k, L);
  const tall = L.tall * S;
  const at = (u: number): V3 => add(add(c.base, UP, tall * u), c.away, 0.05 * tall * u * u);
  k.tube([0, 0.33, 0.66, 1].map((u) => ({ p: at(u), t: UP, r: 0.03 - 0.008 * u, birth: c.start + 0.13 * u, sway: 0.03 * u * u })), stemOf(k, L), { span: 0.06, sides: 5 });
  for (let j = 0; j < 4; j++) {
    const u = 0.14 + 0.2 * j;
    const b = c.spin + j * 2.4;
    k.leaf(at(u), norm(add(flat(b), UP, 0.5)), 0.2 * S * (1 - 0.14 * j), 0.5, c.start + 0.13 * u, leaves, 0.03 * u * u, 0.15 * k.rand());
  }
  const h = facing(c.face, L.nod ?? 35);
  const size = L.size * S;
  const top = at(1);
  for (const [n, len, back] of [[17, 1.0, 0], [17, 0.86, 1]] as const) {
    const q: PetalShape = { len: len * size, hw: 0.17 * size, tilt: [80 + back * 6, 92 + back * 6], pw: 1, cup: 0.3, ruffle: 0.04, outline: k.outlines.oblong };
    const rho = perp(h);
    for (let j = 0; j < n; j++) {
      const way = turn(rho, h, (j + 0.5 * back) * (TAU / n));
      k.petal(add(top, way, 0.5 * size), h, way, q, [4, 12], tones, c.start + 0.15 + 0.01 * back, 0.03, (u) => [0.3 + 0.7 * u ** 0.6, (0.85 + 0.35 * u) * (1 - 0.25 * back)], 5, 2);
    }
  }
  k.dome(top, h, 0.66 * size, 0.16 * size, disc, c.start + 0.15, 0.03);
}

/** A scarlet bowl of crinkled petals, black at its heart, on a thin stem, with a bud nodding on a hooked stem beside it. */
function poppy(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const stems = stemOf(k, L);
  rosette(k, c, 5, 0.2, 0.32, leafOf(k, L), 0.7);
  const top = riser(k, c.base, L.tall * S, c.away, 0.05 * S, 0.017, stems, c.start, 0.04);
  k.heads.poppy(top, facing(c.face, L.nod ?? 30), L.size * S, c.start + 0.14, 0.04, L.petals, L.accent ?? []);
  // The bud: its stem rises and hooks over, and the bud hangs from it.
  const tall = L.tall * S * 0.74;
  const at = (u: number): V3 => add(add(c.base, UP, tall * Math.sin(2.3 * u) / Math.sin(1.57)), c.side, 0.2 * S * u * u);
  stem(k, [0, 0.25, 0.5, 0.75, 1].map(at), 0.013, stems, c.start + 0.03, 0.04, 0.7);
  ball(k, add(at(1), UP, -0.045 * S), UP, 0.04 * S, 1.5, stems, 0.2, 0.8, c.start + 0.15, 0.04);
}

/** A tall spire hung down one side with bells, the largest lowest, tapering to buds, over a rosette of broad leaves. */
function foxglove(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const stems = stemOf(k, L);
  rosette(k, c, 5, 0.24, 0.4, leafOf(k, L), 0.5);
  const tall = L.tall * S;
  const at = (u: number): V3 => add(add(c.base, UP, tall * u), c.away, 0.04 * S * u * u);
  stem(k, [0, 0.33, 0.67, 1].map(at), 0.022, stems, c.start, 0.05, 0.4, 5);
  const n = 10;
  for (let j = 0; j < n; j++) {
    const f = j / (n - 1);
    // The bells keep to the side that faces the eye, swinging left and right of it.
    const round = (j % 3 - 1) * 1.05 + 0.3 * (k.rand() - 0.5);
    const drop = norm(add(turn(c.face, UP, round), UP, -0.55));
    const big = L.size * S * (1 - 0.6 * f);
    bell(k, add(at(0.3 + 0.62 * f), drop, 0.015), drop, 1.1 * big, 0.56 * big, tones, c.start + 0.1 + 0.05 * f, 0.05 * (0.3 + f), 5);
  }
  for (let j = 0; j < 3; j++) k.bead(at(0.95 + 0.025 * j), (0.022 - 0.004 * j) * S, stems, c.base, c.start + 0.16, 0.05);
}

// ---- rare ----

/** A moon of a flower: one wide pale trumpet turned to the eye, a violet star in its throat, on a twining stem with dark heart leaves and a furled bud. */
function trumpet(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const leaves = leafOf(k, L);
  const stems = stemOf(k, L);
  const tall = L.tall * S;
  const at = (u: number): V3 => add(add(add(c.base, UP, tall * u), flat(u * 9 + c.spin), 0.02 * Math.sin(u * Math.PI)), c.away, 0.03 * u);
  stem(k, [0, 0.2, 0.4, 0.6, 0.8, 1].map(at), 0.019, stems, c.start, 0.04);
  for (let j = 0; j < 4; j++) {
    const b = c.spin + j * 2.4;
    k.leaf(at(0.12 + 0.2 * j), norm(add(flat(b), UP, 0.35)), 0.17 * S, 0.6, c.start + 0.04 * j, leaves, 0.02, 0.1 + 0.15 * k.rand(), { nu: 3 });
  }
  const foot = at(1);
  const h = facing(c.face, L.nod ?? 52);
  const R = L.size * S;
  // A narrow tube that flares out flat into a five-pointed limb. The star of ribs runs from the throat out to the points.
  lathe(k, foot, h, (u) => [R * (0.07 + 0.93 * u ** 2.4), R * 0.8 * u ** 0.55], 6, 20, tones,
    (u, v) => {
      const rib = Math.cos(v * Math.PI * 5) > 0.72;
      return [u < 0.3 ? 0.05 : rib ? 0.3 + 0.2 * u : 0.5 + 0.5 * u, (0.6 + 0.6 * u) * (u > 0.88 ? 1.2 : 1)];
    }, { birth: c.start + 0.15, sway: 0.03, rim: (a, u) => 1 + 0.07 * u * Math.cos(a * 5) });
  // The bud: a furled spindle on a side stalk.
  const from = at(0.55);
  const tip = add(add(from, c.side, 0.16 * S), UP, 0.1 * S);
  stem(k, [from, tip], 0.012, stems, c.start + 0.1, 0.03, 0.8, 3);
  const hb = norm(add(UP, c.side, 0.5));
  lathe(k, tip, hb, (u) => [0.04 * S * Math.sin(Math.PI * (1 - u) ** 0.7) ** 0.8, 0.17 * S * (1 - u)], 4, 6, tones, (u, v) => [0.35 + 0.5 * (1 - u) + 0.15 * Math.sin(v * Math.PI * 2 + u * 6), 0.9 + 0.2 * (1 - u)], { birth: c.start + 0.16, sway: 0.03, origin: tip });
}

/** A lily's head: six broad pointed petals that curl back from a pale throat, freckled low down, with long stamens. */
function lilyHead(k: Kit, c: Ctx, at: V3, h: V3, size: number, birth: number, sweep = 0): void {
  const L = c.look;
  const tones = k.ramp(L.petals);
  const anther = k.ramp(L.accent ?? L.petals);
  const rho = faceRho(h, c.face);
  for (let j = 0; j < 6; j++) {
    const inner = j % 2;
    const q: PetalShape = { len: (1.5 - 0.1 * inner) * size, hw: (0.36 + 0.04 * inner) * size, tilt: [32 + 5 * inner, 112 + sweep], pw: 1.6, cup: 0.5, ruffle: 0.06, outline: k.outlines.lance };
    k.petal(at, h, turn(rho, h, j * 60 * RAD + 0.52), q, [3, 12], tones, birth + 0.005 * j, 0.04,
      (u, v) => [u < 0.1 ? 0 : 0.22 + 0.5 * u + 0.25 * v * v - (v === 0 ? 0.1 : 0), (0.45 + 0.6 * clamp01(u * 2.4)) * (1 - 0.1 * inner)], 8, 4);
  }
  for (let j = 0; j < 6; j++) {
    const out = turn(rho, h, j * 60 * RAD);
    const along = (s: number): V3 => add(add(at, h, 0.95 * size * s), out, (0.32 * s * s + 0.05 * s) * size);
    stem(k, [along(0), along(0.5), along(1)], 0.012 * (size / 0.2), anther, birth + 0.05, 0.04, 0.9, 3);
    k.bead(along(1.04), 0.085 * size, anther, at, birth + 0.07, 0.04);
  }
}

/** A lily bud: a closed spindle, green at its foot. */
function lilyBud(k: Kit, from: V3, dir: V3, len: number, tones: number, birth: number): void {
  lathe(k, from, dir, (u) => [0.2 * len * Math.sin(Math.PI * (1 - u) ** 0.8) ** 0.8, len * (1 - u)], 4, 6, tones, (u) => [0.25 + 0.5 * (1 - u), 0.85 + 0.25 * (1 - u)], { birth, sway: 0.03, origin: from });
}

/** A fire lily: one great flame-coloured lily on a leafy stem, a bud standing beside it. */
function lily(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const stems = stemOf(k, L);
  const leaves = leafOf(k, L);
  const tall = L.tall * S;
  const at = (u: number): V3 => add(add(c.base, UP, tall * u), c.away, 0.05 * S * u * u);
  stem(k, [0, 0.33, 0.67, 1].map(at), 0.024, stems, c.start, 0.04, 0.6, 5);
  for (let j = 0; j < 8; j++) {
    const u = 0.1 + 0.1 * j;
    k.leaf(at(u), norm(add(flat(c.spin + j * 2.4), UP, 0.9)), 0.2 * S * (1 - 0.05 * j), 0.14, c.start + 0.1 * u, leaves, 0.03 * u, 0.15 + 0.2 * k.rand(), { nu: 3 });
  }
  lilyHead(k, c, at(1), facing(c.face, L.nod ?? 50), L.size * S, c.start + 0.15);
  const from = at(0.72);
  const dir = norm(add(add(UP, c.side, 0.55), c.face, -0.2));
  const tip = add(from, dir, 0.1 * S);
  stem(k, [from, tip], 0.013, stems, c.start + 0.1, 0.03, 0.8, 3);
  lilyBud(k, tip, dir, 0.18 * S, k.ramp([...(L.stem ?? GREEN).slice(1, 2), ...L.petals.slice(2)]), c.start + 0.16);
}

/** A fern grown as a crystal does: a cluster of thick six-sided spires, pale as ice, standing in a ring of stiff fronds whose leaflets are shards. */
function crystal(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const ice = k.ramp(L.accent ?? L.petals);
  const fronds = 7;
  for (let j = 0; j < fronds; j++) {
    const a = c.spin + j * (TAU / fronds) + 0.25 * k.rand();
    const dir = flat(a);
    const len = 0.5 * S * (0.85 + 0.15 * k.rand());
    // Straighter than a fern's and held higher: each frond a spoke that rises, with a slight bow.
    const P = (t: number): V3 => add(add(c.base, dir, len * 0.5 * t), UP, len * (1.05 * t - 0.25 * t * t));
    stem(k, [0, 0.5, 1].map(P), 0.016, tones, c.start + 0.02 * j, 0.03, 0.5, 3);
    const pairs = 4;
    for (let m = 0; m < pairs; m++) {
      const t = 0.2 + (0.74 * m) / pairs;
      const tangent = norm(sub(P(t + 0.02), P(t - 0.02)));
      const side = norm(cross(tangent, UP));
      for (const sign of [1, -1]) {
        const axis = norm(add(mul(side, sign), tangent, 0.8));
        k.leaf(P(t), axis, len * 0.3 * (1 - 0.55 * t), 0.36, c.start + 0.08 + 0.12 * t, tones, 0.03 * t, 0.35 + 0.5 * t + 0.1 * k.rand(), { nu: 2, ao: 1 + 0.3 * t });
      }
    }
    k.leaf(P(1), norm(sub(P(1), P(0.9))), len * 0.18, 0.34, c.start + 0.2, tones, 0.03, 0.8, { nu: 2, ao: 1.25 });
  }
  // The spires: six-sided prisms with pointed tips, lit a facet at a time, the tallest in the middle and the rest leaning out from it.
  const spires: [tall: number, r: number, lean: number, turnBy: number][] = [[1, 0.075, 0.03, 0], [0.76, 0.062, 0.34, 1.3], [0.68, 0.058, 0.4, 3.5], [0.5, 0.05, 0.6, 5.2], [0.42, 0.046, 0.7, 2.4]];
  for (const [tall, r, lean, turnBy] of spires) {
    const dir = norm(add(UP, flat(c.spin + turnBy), lean));
    const len = L.tall * tall * S;
    lathe(k, c.base, dir, (u) => [r * S * (u < 0.2 ? u / 0.2 : 1 - 0.12 * (u - 0.2)), len * (1 - u)], 4, 6, ice, (u, v) => [0.4 + 0.55 * (1 - u) + 0.14 * Math.sin(v * Math.PI * 3), 0.95 + 0.3 * (1 - u)], { birth: c.start + 0.08, sway: 0, kind: SOLID });
  }
}

/**
 * A glowing mushroom: one wide cap shaped like a bell, drawn up to a point and flared at its rim, lit from under so the rim and the gills shine, with
 * two small ones at its foot. Unlike the red mushroom's round buttons, it is one lantern.
 */
function glowcap(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const cap = k.ramp(L.petals);
  const stalk = k.ramp(L.accent ?? L.petals);
  const troop: [tall: number, wide: number, out: number][] = [[1, 1, 0], [0.5, 0.46, 0.21], [0.36, 0.38, 0.18]];
  troop.forEach(([tall, wide, out], j) => {
    const dir = flat(c.spin + j * 2.6);
    const R = L.size * S * wide;
    const foot = add(c.base, dir, out * S * 0.6);
    const at = (u: number): V3 => add(add(foot, UP, L.tall * S * tall * u), dir, out * S * 0.4 * u * u);
    const start = c.start + 0.03 * j;
    k.tube([0, 0.5, 1].map((u) => ({ p: at(u), t: UP, r: R * (0.2 - 0.06 * u), birth: start + 0.05 * u, sway: 0.02 * u })), stalk, { span: 0.06, sides: 5 });
    const top = at(1);
    const H = 0.95 * R;
    // The cap, from its point down to its rim: steep at the crown, flaring out, the last of it turned up a little. Streaked down its sides.
    lathe(k, add(top, UP, H), UP, (u) => [R * u ** 0.62, -H * (u ** 1.7 - 0.06 * Math.max(0, u - 0.85) / 0.15)], 5, 10, cap,
      (u, v) => [0.3 + 0.45 * u + (u > 0.78 ? 0.25 : 0) + 0.07 * Math.sin(v * Math.PI * 5), (0.85 + 0.25 * u) * (u > 0.78 ? 1.3 : 1)], { birth: start + 0.1, sway: 0.02, origin: top, kind: SOLID, rim: (a, u) => 1 + 0.04 * u * Math.cos(a * 10) });
    // The gills, shining: a pale disc under the cap, and the light it throws down the stalk.
    lathe(k, add(top, UP, 0.03 * R), [0, -1, 0], (u) => [0.94 * R * u, 0.1 * R * (1 - u)], 2, 10, stalk, (u, v) => [0.75 + 0.25 * Math.abs(Math.sin(v * Math.PI * 5)) - 0.2 * u, 1.3], { birth: start + 0.12, sway: 0.02, origin: top });
  });
  if (L.sparks) speckBall(k, c, k.ramp(L.sparks), add(c.base, UP, L.tall * S * 0.35), 0.28, 0.4, 6);
}

/** An iris: three pale standards closed into a flame over three falls that arch out and hang, a golden blaze on each, above a fan of sword leaves. */
function iris(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const falls = k.ramp(L.petals);
  const standards = k.ramp(L.accent ?? L.petals);
  const leaves = leafOf(k, L);
  // The fan: swords in one plane, across the eye's view.
  for (let j = 0; j < 5; j++) {
    const f = j - 2;
    k.leaf(add(add(c.base, c.side, 0.025 * f), UP, 0.01), norm(add(add(UP, c.side, 0.22 * f), c.face, -0.15)), (0.46 - 0.07 * Math.abs(f)) * S, 0.11, c.start + 0.01 * j, leaves, 0.03, 0.1 + 0.2 * k.rand(), { nu: 4 });
  }
  const top = riser(k, c.base, L.tall * S, c.face, 0.05 * S, 0.022, stemOf(k, L), c.start, 0.04);
  const h = facing(c.face, L.nod ?? 10);
  const rho = faceRho(h, c.face);
  const m = L.size * S;
  for (let j = 0; j < 3; j++) {
    const fall: PetalShape = { len: 1.15 * m, hw: 0.5 * m, tilt: [48, 168], pw: 1.2, cup: -0.25, ruffle: 0.1, outline: k.outlines.ovate };
    k.petal(top, h, turn(rho, h, j * 120 * RAD), fall, [6, 14], falls, c.start + 0.14, 0.04,
      (u, v) => [u < 0.5 && Math.abs(v) < 0.45 ? 0 : 0.3 + 0.4 * u + 0.2 * v * v, 0.65 + 0.5 * clamp01(u * 2.5)], 10, 6);
    const standard: PetalShape = { len: 1.2 * m, hw: 0.46 * m, tilt: [34, -16], pw: 0.7, cup: 0.7, ruffle: 0.1, outline: k.outlines.ovate };
    k.petal(add(top, h, 0.05 * m), h, turn(rho, h, (j * 120 + 60) * RAD), standard, [10, -12], standards, c.start + 0.16, 0.04, (u) => [0.35 + 0.6 * u, 0.8 + 0.35 * u], 8, 6);
  }
}

// ---- epic ----

/** A star on a stem: five broad points laid flat and turned to the eye, five short pale ones between them, and a white-hot heart. */
function star(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const pale = k.ramp(L.accent ?? ["#ffffff", "#ffffff"]);
  const stems = stemOf(k, L);
  const top = riser(k, c.base, L.tall * S, c.away, 0.03 * S, 0.022, stems, c.start, 0.035);
  for (let j = 0; j < 4; j++) {
    const u = 0.25 + 0.17 * j;
    const b = j % 2 ? 1 : -1;
    k.leaf(add(c.base, UP, L.tall * S * u), norm(add(add(mul(c.side, b), UP, 0.8), c.face, 0.2)), 0.19 * S, 0.22, c.start + 0.1 * u, leafOf(k, L), 0.02, 0.1 + 0.2 * k.rand(), { nu: 3 });
  }
  const h = facing(c.face, L.nod ?? 58);
  const R = L.size * S;
  // A point: wide where it meets its neighbours, straight-sided to a sharp tip. One points straight up.
  const up = faceRho(h, UP);
  const point = (u: number): number => Math.max(0.02, 1 - u) ** 0.9;
  whorl(k, top, h, 5, { len: R, hw: 0.36 * R, tilt: [84, 90], pw: 1, cup: 0.12, ruffle: 0, outline: point }, tones, c.start + 0.15, 0.03, (u, v) => [0.2 + 0.7 * u + 0.15 * (1 - Math.abs(v)), 0.75 + 0.5 * (1 - Math.abs(v))], 0, 8, 4, up);
  whorl(k, add(top, h, 0.012), h, 5, { len: 0.5 * R, hw: 0.2 * R, tilt: [74, 82], pw: 1, cup: 0.2, ruffle: 0, outline: point }, pale, c.start + 0.17, 0.03, (u) => [0.4 + 0.6 * u, 1 + 0.3 * u], TAU / 10, 4, 2, up);
  k.dome(add(top, h, 0.015), h, 0.2 * R, 0.12 * R, pale, c.start + 0.17, 0.03);
}

/** An arching spray of orchids that changes colour along it, bloom by bloom, like an aurora: each bloom a flat face with a pale lip. */
function orchid(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const lip = k.ramp(L.accent ?? L.petals);
  const leaves = leafOf(k, L);
  const tall = L.tall * S;
  const at = (u: number): V3 => add(add(add(c.base, UP, tall * Math.sin(u * 1.95)), c.side, 0.22 * S * u * u), c.face, 0.03 * u);
  stem(k, [0, 0.2, 0.4, 0.6, 0.8, 1].map(at), 0.018, stemOf(k, L), c.start, 0.05, 0.5);
  for (let j = 0; j < 4; j++) {
    const b = c.spin + j * 1.7;
    k.leaf(add(c.base, UP, 0.01), norm(add(flat(b), UP, 0.5)), 0.26 * S, 0.3, c.start, leaves, 0.015, 0.1 + 0.2 * k.rand(), { nu: 4 });
  }
  const stops = [0.42, 0.6, 0.78, 0.96];
  stops.forEach((u, j) => {
    const p = at(u);
    const m = L.size * S * (1.08 - 0.07 * j);
    const h = norm(add(add(c.face, UP, 0.35), c.side, 0.15));
    const rho = faceRho(h, UP);
    const birth = c.start + 0.14 + 0.03 * j;
    // Its place along the ramp: the lowest bloom takes the ramp's first colours, the tip its last.
    const t0 = (j / (stops.length - 1)) * 0.72;
    const sepal: PetalShape = { len: m, hw: 0.3 * m, tilt: [78, 88], pw: 1, cup: 0.25, ruffle: 0, outline: k.outlines.lance };
    for (const deg of [0, 128, 232]) k.petal(p, h, turn(rho, h, deg * RAD), sepal, [6, 14], tones, birth, 0.05, (q) => [t0 + 0.1 + 0.12 * q, 0.7 + 0.45 * q], 6, 2);
    const wing: PetalShape = { len: 0.95 * m, hw: 0.55 * m, tilt: [76, 86], pw: 1, cup: 0.25, ruffle: 0.06, outline: k.outlines.round };
    for (const deg of [64, 296]) k.petal(p, h, turn(rho, h, deg * RAD), wing, [6, 14], tones, birth + 0.01, 0.05, (q) => [t0 + 0.02 + 0.22 * q, 0.75 + 0.5 * q], 6, 4);
    const lipShape: PetalShape = { len: 0.6 * m, hw: 0.36 * m, tilt: [50, 100], pw: 1.4, cup: 0.9, ruffle: 0.12, outline: k.outlines.round };
    k.petal(add(p, h, 0.01), h, turn(rho, h, Math.PI), lipShape, [6, 14], lip, birth + 0.02, 0.05, (q) => [0.2 + 0.8 * q, 0.9 + 0.4 * q], 6, 4);
  });
}

/** A rose whose petals smoulder: dark at the heart, each rolled edge lit like an ember, on a dark-leaved stem with a bud beside it. */
function rose(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const stems = stemOf(k, L);
  const leaves = leafOf(k, L);
  const tall = L.tall * S;
  const at = (u: number): V3 => add(add(c.base, UP, tall * u), c.away, 0.06 * S * u * u);
  stem(k, [0, 0.33, 0.67, 1].map(at), 0.024, stems, c.start, 0.04, 0.6, 5);
  for (let j = 0; j < 5; j++) {
    const u = 0.18 + 0.15 * j;
    k.leaf(at(u), norm(add(flat(c.spin + j * 2.4), UP, 0.45)), 0.17 * S, 0.42, c.start + 0.1 * u, leaves, 0.03 * u, 0.1 + 0.2 * k.rand(), { nu: 3 });
  }
  k.heads.rose(at(1), facing(c.face, L.nod ?? 40), L.size * S, c.start + 0.14, 0.04, L.petals, []);
  const from = at(0.6);
  const dir = norm(add(add(UP, c.side, 0.7), c.face, 0.1));
  const tip = add(from, dir, 0.16 * S);
  stem(k, [from, tip], 0.014, stems, c.start + 0.1, 0.03, 0.8, 3);
  lilyBud(k, tip, dir, 0.13 * S, k.ramp(L.petals.slice(1)), c.start + 0.16);
  if (L.sparks) speckBall(k, c, k.ramp(L.sparks), add(at(1), UP, 0.12), 0.16, 0.3, 6);
}

/** A lotus held high: two whorls of pointed petals round a golden pod, over round leaves raised on stalks like parasols. */
function lotus(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const tones = k.ramp(L.petals);
  const gold = k.ramp(L.accent ?? ["#e0c040", "#fff0a0"]);
  const pad = leafOf(k, L);
  const stems = stemOf(k, L);
  const pads: [tall: number, r: number, along: number, back: number][] = [[0.52, 0.15, 0.2, -0.06], [0.36, 0.14, -0.2, 0.02], [0.2, 0.11, 0.06, 0.2]];
  pads.forEach(([tall, r, along, back], j) => {
    const way = norm(add(mul(c.side, along), c.face, back));
    const top = riser(k, c.base, tall * L.tall * S, way, Math.hypot(along, back) * S, 0.016, stems, c.start + 0.02 * j, 0.03);
    // A shallow dish with a wavy rim, veined from its middle, tipped a little toward the eye.
    const h = facing(norm(add(c.face, way, 0.6)), 22);
    lathe(k, top, h, (u) => [r * S * u, r * S * 0.22 * u * u], 2, 12, pad, (u, v) => [0.2 + 0.5 * u + 0.18 * Math.abs(Math.sin(v * Math.PI * 4)), 0.75 + 0.35 * u], { birth: c.start + 0.1 + 0.02 * j, sway: 0.03, rim: (a, u) => 1 + 0.08 * u * Math.sin(a * 6 + j) });
  });
  const top = riser(k, c.base, L.tall * S, c.away, 0.03 * S, 0.022, stems, c.start + 0.04, 0.03);
  const h = facing(c.face, L.nod ?? 22);
  const m = L.size * S;
  const look = (u: number): [number, number] => [0.12 + 0.88 * u ** 1.3, 0.7 + 0.55 * u];
  whorl(k, top, h, 8, { len: m, hw: 0.36 * m, tilt: [55, 70], pw: 1, cup: 0.7, ruffle: 0, outline: k.outlines.ovate }, tones, c.start + 0.15, 0.03, look, c.spin, 6, 4);
  whorl(k, add(top, h, 0.01), h, 8, { len: 0.9 * m, hw: 0.32 * m, tilt: [22, 34], pw: 1, cup: 0.8, ruffle: 0, outline: k.outlines.ovate }, tones, c.start + 0.17, 0.03, look, c.spin + TAU / 16, 6, 4);
  k.dome(add(top, h, 0.03), h, 0.24 * m, 0.2 * m, gold, c.start + 0.19, 0.03);
}

// ---- legendary ----
//
// A legendary has to be found from the first camera, where its whole spot is seven glyphs wide and five high. So each fills that spot with one solid
// shape nothing else in the garden has (a fan of flame, a little tree in five colours, a comet with its tail), in colours kept clear of white, and
// stands on a pool of its own light. It is drawn cut out too (LEGEND_HALO).

/** Light pooled on the turf round a legendary's foot: a low disc in its colours, bright in the middle and dim at its rim. */
function pool(k: Kit, c: Ctx, tones: number, r: number): void {
  const R = r * c.s;
  lathe(k, add(c.base, UP, 0.015), UP, (u) => [R * u, 0.035 * (1 - u * u)], 2, 8, tones, (u) => [0.75 - 0.5 * u, 0.62 - 0.3 * u], { birth: c.start, sway: 0 });
}

/** A lily that burns: its petals are plumes of flame spread flat to the eye like a firebird's wings and tail, gold at the heart and red at their tips. */
function phoenix(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const stems = stemOf(k, L);
  const leaves = leafOf(k, L);
  const flame = k.ramp(L.petals);
  const heart = k.ramp(L.accent ?? L.petals.slice(-2));
  pool(k, c, flame, 0.34);
  const tall = L.tall * S;
  const at = (u: number): V3 => add(c.base, UP, tall * u);
  k.tube([0, 0.33, 0.67, 1].map((u) => ({ p: at(u), t: UP, r: (0.036 - 0.012 * u) * S, birth: c.start + 0.13 * u, sway: 0.03 * u * u })), stems, { span: 0.06, sides: 5 });
  // Leaves like flames up the stem, thrown out to both sides across the eye's view.
  for (let j = 0; j < 8; j++) {
    const u = 0.06 + 0.1 * j;
    const axis = norm(add(add(mul(c.side, (j % 2 ? 1 : -1) * (0.95 - 0.05 * j)), UP, 0.9 + 0.1 * j), c.face, 0.35 * ((j % 3) - 1)));
    k.leaf(at(u), axis, (0.3 - 0.016 * j) * S, 0.2, c.start + 0.1 * u, leaves, 0.03 * u, 0.25 + 0.3 * k.rand(), { nu: 3, ao: 1.1 });
  }
  const top = at(1);
  const h = facing(c.face, L.nod ?? 64);
  const up = faceRho(h, UP);
  const m = L.size * S;
  // The plumes, by their angle round from straight up: a crest, two pairs of wings, and a tail of two that hangs.
  const plumes: [deg: number, len: number, hw: number][] = [[0, 1, 0.19], [38, 0.96, 0.2], [-38, 0.96, 0.2], [78, 0.9, 0.2], [-78, 0.9, 0.2], [120, 0.62, 0.2], [-120, 0.62, 0.2], [160, 0.66, 0.15], [-160, 0.66, 0.15]];
  plumes.forEach(([deg, len, hw], j) => {
    const q: PetalShape = { len: len * m, hw: hw * m, tilt: [80, 93], pw: 1, cup: 0.3, ruffle: 0.14, outline: k.outlines.lance };
    k.petal(top, h, turn(up, h, deg * RAD), q, [4, 10], flame, c.start + 0.15 + 0.008 * j, 0.05, (u, v) => [0.9 - 0.85 * u ** 0.8 + 0.08 * (1 - Math.abs(v)), 0.88 + 0.2 * (1 - u)], 8, 4);
  });
  // The heart: short pale flames that stand off the face, round a white-gold coal.
  whorl(k, add(top, h, 0.01), h, 5, { len: 0.4 * m, hw: 0.13 * m, tilt: [30, 55], pw: 1, cup: 0.5, ruffle: 0.1, outline: k.outlines.lance }, heart, c.start + 0.18, 0.05, (u) => [0.4 + 0.6 * u, 1.1 + 0.2 * u], 0.3, 4, 2, up);
  ball(k, add(top, h, 0.035 * S), h, 0.1 * m, 0.8, heart, 0.7, 1, c.start + 0.18, 0.05, 3, 6);
}

/** A little tree with a white stem and a round crown of glassy leaves in lobes, each lobe a different tint, like light through a window. */
function sapling(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const bark = k.ramp(L.accent ?? ["#3a3a40", "#a0a0b0", "#e0e8f0"]);
  const tints = (L.tints ?? [L.petals]).map((t) => k.ramp(t));
  pool(k, c, tints[0], 0.34);
  const tall = L.tall * S;
  const fork = tall * 0.46;
  const at = (y: number): V3 => add(c.base, UP, y);
  k.tube([0, 0.25, 0.5, 0.75, 1].map((u) => ({ p: at(fork * u), t: UP, r: (0.06 - 0.022 * u) * S, birth: c.start + 0.12 * u, sway: 0.02 * u * u })), bark, { span: 0.08, sides: 6, roots: 3, foot: c.base[1], amp: 0 });
  // The lobes of the crown: where each sits against the trunk, its size, and a limb to it. Together they fill the plant's whole spot.
  const lobes: [side: number, up: number, fwd: number, r: number][] = [[0, 0.8, 0, 0.19], [-0.195, 0.63, 0.03, 0.16], [0.195, 0.65, -0.02, 0.16], [-0.06, 0.56, 0.16, 0.14], [0.08, 0.58, -0.15, 0.14]];
  lobes.forEach(([side, up, fwd, r], j) => {
    const centre = add(add(add(c.base, UP, up * tall), c.side, side * S), c.face, fwd * S);
    const from = at(fork * (0.8 + 0.05 * j));
    stem(k, [from, mix3(from, centre, 0.55), centre], 0.022 * S, bark, c.start + 0.1 + 0.01 * j, 0.03, 0.6, 4);
    const tone = tints[j % tints.length];
    const R = r * S;
    // A solid body, so the lobe is one mass of its tint, and panes of leaf standing out of it, bright at their tips.
    ball(k, centre, UP, R * 0.9, 0.92, tone, 0.3, 0.8, c.start + 0.17 + 0.01 * j, 0.03, 4, 7, BUSH);
    const n = 8;
    for (let m = 0; m < n; m++) {
      const y = 1 - ((m + 0.5) / n) * 1.5;
      const ring = Math.sqrt(Math.max(0, 1 - y * y));
      const b = c.spin + m * 2.4 + j;
      const d: V3 = [ring * Math.sin(b), y, ring * Math.cos(b)];
      k.leaf(add(centre, d, R * 0.6), norm(add(d, UP, 0.25)), R * 0.45, 0.6, c.start + 0.2 + 0.01 * m, tone, 0.03 + 0.02 * up, 0.45 + 0.35 * k.rand(), { nu: 2, ao: 1.15 });
    }
  });
}

/** A comet on a vine: a great star at the top, white at its heart, and its tail fanning down behind it in three strands that root in the ground. */
function vine(k: Kit, c: Ctx): void {
  const L = c.look;
  const S = c.s;
  const head = k.ramp(L.petals);
  const tail = k.ramp(L.accent ?? ["#80d0ff", "#ffffff"]);
  const leaves = leafOf(k, L);
  pool(k, c, head, 0.32);
  const tall = L.tall * S;
  const tip = add(add(c.base, UP, tall), c.side, 0.05 * S);
  // Each strand leaves the ground off to one side, climbs steeply and levels into the head: the path of a thing thrown, seen from where it lands.
  const strands: [foot: number, fwd: number, r: number][] = [[-0.26, 0.02, 0.046], [-0.15, -0.08, 0.034], [-0.03, 0.1, 0.03]];
  strands.forEach(([foot, fwd, r], j) => {
    const at = (u: number): V3 => {
      const e = clamp01(u);
      const ground = add(add(c.base, c.side, foot * S), c.face, fwd * S);
      const rise = 1 - (1 - e) ** 2.2;
      return add(mix3(ground, [tip[0], ground[1], tip[2]], e ** 1.3), UP, (tip[1] - ground[1]) * rise);
    };
    const us = [0, 0.14, 0.3, 0.46, 0.62, 0.78, 0.92, 1];
    const last = us.length - 1;
    // A strand thickens and brightens toward the head.
    k.tube(us.map((u, i) => ({ p: at(u), t: norm(sub(at(u + 0.02), at(u - 0.02))), r: (0.012 + (r - 0.012) * u * u) * S, birth: c.start + (0.14 * i) / last, sway: 0.05 * u * u })), tail, { span: 0.06, sides: 4, origin: at(0) });
    for (let m = 0; m < 3; m++) {
      const u = 0.14 + 0.2 * m + 0.05 * j;
      const tangent = norm(sub(at(u + 0.02), at(u - 0.02)));
      const out = norm(cross(tangent, c.face));
      k.leaf(at(u), norm(add(mul(out, (m + j) % 2 ? 1 : -1), tangent, 0.5)), 0.11 * S, 0.45, c.start + 0.12 * u, leaves, 0.04 * u, 0.2 + 0.2 * k.rand(), { nu: 2 });
    }
    // A small star rides each strand, smaller and dimmer the further it trails.
    const r2 = L.size * S * (0.3 - 0.05 * j);
    const hs = facing(c.face, 66);
    whorl(k, add(add(at(0.62 - 0.12 * j), UP, 0.03 * S), c.face, 0.03), hs, 4, { len: r2, hw: 0.32 * r2, tilt: [86, 90], pw: 1, cup: 0.1, ruffle: 0, outline: (u) => Math.max(0.03, 1 - u) ** 0.8 }, tail, c.start + 0.22, 0.05, (q) => [0.95 - 0.5 * q - 0.1 * j, 1.1 - 0.1 * j], TAU / 8, 2, 2, faceRho(hs, UP));
  });
  const h = facing(c.face, 66);
  const m = L.size * S;
  const up = faceRho(h, UP);
  const point = (u: number): number => Math.max(0.03, 1 - u) ** 0.8;
  const look = (u: number, v: number): [number, number] => [0.25 + 0.75 * (1 - u) + 0.1 * (1 - Math.abs(v)), 0.95 + 0.4 * (1 - u)];
  // The head: four long points and four short between them, round a white heart.
  whorl(k, tip, h, 4, { len: m, hw: 0.3 * m, tilt: [86, 90], pw: 1, cup: 0.1, ruffle: 0, outline: point }, head, c.start + 0.2, 0.05, look, 0, 6, 4, up);
  whorl(k, add(tip, h, 0.01), h, 4, { len: 0.64 * m, hw: 0.28 * m, tilt: [80, 86], pw: 1, cup: 0.1, ruffle: 0, outline: point }, head, c.start + 0.21, 0.05, look, TAU / 8, 4, 2, up);
  ball(k, add(tip, h, 0.03), h, 0.3 * m, 0.7, tail, 0.9, 1, c.start + 0.2, 0.05, 3, 6);
  // Dust between the strands, brightest near the head.
  for (let j = 0; j < 10; j++) {
    const f = j / 10;
    const p = add(add(add(c.base, UP, tall * (0.9 - 0.6 * f)), c.side, (0.02 - 0.26 * f + 0.1 * (k.rand() - 0.5)) * S), c.face, 0.08 * (k.rand() - 0.5));
    k.speck(p, tail, c.start + 0.25, 0.04, 1.2 - 0.6 * f);
  }
}

const FORMS: Record<Form, (k: Kit, c: Ctx) => void> = {
  daisy, clover, tulip, tuft, mushroom, cup, bell: bells, lavender, fern, sunflower, poppy, foxglove,
  trumpet, lily, crystal, glowcap, iris, star, orchid, rose, lotus, phoenix, sapling, vine,
};

/** Share of the island's mesh density base plants are built with: they are about a third the size of the old island flowers. */
const PLANT_FINE = 0.5;

/** The look of a species, or the first species' when the id is unknown (a catalogue from a later version): it still shows as a plant. */
export function lookOf(species: string): SpeciesLook {
  return BY_ID.get(species) ?? CATALOG[0];
}

function ctxFor(p: PlantIn, world: number): { c: Ctx; seed: number } {
  const seed = plantSeed(p.id);
  const at = placeFor(p.slot);
  const base: V3 = [at.x, groundFor(at.x, at.z, world), at.z];
  const r = Math.hypot(at.x, at.z);
  const outward: V3 = r > 1e-6 ? [at.x / r, 0, at.z / r] : [0, 0, 1];
  const pick = (n: number): number => hash32(seed, n) / 4294967296;
  const away = turn(outward, UP, (pick(1) - 0.5) * 1.2);
  const face = norm(turn(norm(add(mul(outward, 0.5), [0, 0, 0.85])), UP, (pick(2) - 0.5) * 0.8));
  const side = turn([pick(7) < 0.5 ? -1 : 1, 0, 0], UP, (pick(8) - 0.5) * 0.5);
  return {
    seed,
    c: { look: lookOf(p.species).look, rarity: lookOf(p.species).rarity, base, away, face, side, start: 0.5 + 0.1 * pick(4), s: 0.94 + 0.12 * pick(5), spin: pick(6) * TAU },
  };
}

/** Grow value at which a plant starts to rise, for growing it in on its own. */
export function plantStart(p: PlantIn): number {
  return 0.5 + 0.1 * (hash32(plantSeed(p.id), 4) / 4294967296);
}

/** Levels of detail: 0 is the whole plant, 1 a stem and one shape in its colours for the middle distance. */
export type PlantDetail = 0 | 1;

/** Far shapes: a dish on a stem turned to the eye, a cone of blades from the ground, or a dome on a stalk. And how far each spreads, as its whole plant does. */
const FAR: Record<Form, [shape: "cup" | "cone" | "cap", r: number]> = {
  daisy: ["cup", 0.2], clover: ["cap", 0.16], tulip: ["cup", 0.13], tuft: ["cone", 0.2], mushroom: ["cap", 0.2], cup: ["cup", 0.14],
  bell: ["cup", 0.16], lavender: ["cone", 0.2], fern: ["cone", 0.26], sunflower: ["cup", 0.27], poppy: ["cup", 0.2], foxglove: ["cone", 0.1],
  trumpet: ["cup", 0.26], lily: ["cup", 0.24], crystal: ["cone", 0.22], glowcap: ["cap", 0.24], iris: ["cup", 0.2],
  star: ["cup", 0.28], orchid: ["cone", 0.13], rose: ["cup", 0.2], lotus: ["cup", 0.26],
  phoenix: ["cup", 0.3], sapling: ["cap", 0.3], vine: ["cup", 0.26],
};

/**
 * A species' one colour at a distance: the two stops of its petals just under the lightest (which lifts toward white). Far off, a plant is a knot of its
 * own hue, never a run from dark to near white, so a bed of the same species reads as one colour and a mixed bed as a few clear ones.
 */
function farColours(petals: readonly string[]): string[] {
  const n = petals.length;
  return n <= 2 ? [...petals] : [petals[n - 3], petals[n - 2]];
}

/** The middle-distance plant: like the land's far flowers, a stem and one six-sided shape in the plant's colours. At a few cells across nothing more would show. */
function farPlant(k: Kit, c: Ctx): void {
  const L = c.look;
  const tones = k.ramp(farColours(L.petals));
  const [shape, spread] = FAR[L.form];
  const tall = L.tall * c.s;
  // At a distance a plant is a knot of its colour among the grass, as wide as its whole plant spreads (it is built dimmer too, see buildPlant).
  const R = spread * c.s;
  if (shape === "cone") {
    const top = tall * 1.05;
    k.sheet((u, v) => add(c.base, [R * 0.8 * Math.sin(v * Math.PI) * (1 - u * 0.7), top * u, R * 0.8 * Math.cos(v * Math.PI) * (1 - u * 0.7)]), 2, 6, tones, (u) => [0.2 + 0.7 * u, 0.6 + 0.5 * u], { origin: c.base, birth: c.start, span: 0.2, sway: 0.03, closed: true });
    return;
  }
  const top = add(c.base, UP, shape === "cap" ? tall * 0.9 : tall);
  k.tube([c.base, top].map((p, i) => ({ p, t: UP, r: 0.02, birth: c.start + 0.13 * i, sway: 0.03 * i })), shape === "cap" && L.accent ? k.ramp(L.accent) : stemOf(k, L), { span: 0.06, sides: 3 });
  const h = shape === "cap" ? UP : facing(c.face, Math.max(30, L.nod ?? 30));
  const rho = perp(h);
  const tau = cross(h, rho);
  const lift = shape === "cap" ? 0.6 : 0.5;
  k.sheet((u, v) => add(add(add(top, rho, R * u * Math.cos(v * Math.PI)), tau, R * u * Math.sin(v * Math.PI)), h, (shape === "cap" ? R * lift * (1 - u * u) : R * lift * u * u)), 1, 6, tones, (u) => [0.25 + 0.7 * u, 0.6 + 0.5 * u], { origin: top, birth: c.start + 0.13, span: 0.17, sway: 0.03, closed: true });
  if (RARITY_SPARKS[c.rarity] > 0) speckBall(k, c, k.ramp(L.sparks ?? L.petals.slice(-3)), add(top, UP, 0.05), 0.22, 0.2, 2);
}

/** A base plant's mesh: its species' form at its slot's place, drawn from its own seed. The same plant, world and detail always give the same mesh. */
export function buildPlant(p: PlantIn, world: number, detail: PlantDetail = 0): Mesh {
  const { c, seed } = ctxFor(p, world);
  const bright = c.look.bright ?? 1;
  if (detail === 1) {
    // The middle-distance shape is dimmer, and dimmer still on the land past the island, so a large collection seen from afar is a scatter of quiet
    // colour under the near plants instead of a field of bright blots.
    const dim = placeFor(p.slot).island ? FAR_LIGHT : FAR_LIGHT_LAND;
    return buildWith(hash32(seed, 0x51ab + detail), PLANT_FINE, bright * dim, (k) => farPlant(k, c));
  }
  const mesh = buildWith(hash32(seed, 0x51ab + detail), PLANT_FINE, bright, (k) => {
    FORMS[c.look.form](k, c);
    rarityMark(k, c);
  });
  if (c.rarity === "legendary") mesh.halo = LEGEND_HALO;
  return mesh;
}

/**
 * A legendary is drawn cut out, as the animals are: the cells around it are left black, so from the first camera, where a plant is a few glyphs, it
 * stands on a patch of dark of its own and is found at a glance. All of them share one number (past the animals' 1 to 7), so two side by side are
 * outlined as one.
 */
const LEGEND_HALO = 20;

/** Baked light of the middle-distance shapes, against the whole plant's: on the island, and on the land past it. */
const FAR_LIGHT = 0.8;
const FAR_LIGHT_LAND = 0.62;

// ---- the bed: the plants in view, at a level of detail, in a bounded cache ----

/** Plants this close to the camera's target are drawn whole; further ones as their middle-distance shape. World units. */
export const PLANT_NEAR = 6;
/** Most vertices kept in built plant meshes. Older ones are dropped first; what the current frame shows is never dropped. */
export const PLANT_CAP_VERTS = 300_000;
/** Time a frame may spend building plants, and the little more a middle-distance shape may take so a new plant always shows. */
const BUILD_MS = 3;
const FAR_MS = 1.5;
/** A new plant grows in over this long, and glints for this long from its arrival, starting this much brighter. */
export const GROW_IN_MS = 1500;
const GLINT_MS = 2200;
const GLINT_LIGHT = 0.9;
/** A ball around a plant's foot that holds all of it, sparks and sway included. */
const BALL_R = 1.3;

interface Placed {
  plant: PlantIn;
  key: string;
  x: number;
  y: number;
  z: number;
  start: number;
}

export class PlantBed {
  private placed: Placed[] = [];
  /** Built meshes by plant key and detail, least recently shown first. */
  private readonly meshes = new Map<string, Mesh>();
  /** Plants growing in, by key, and when they arrived (ms, the caller's clock). */
  private readonly arriving = new Map<string, number>();
  /** Vertices held in built meshes. */
  verts = 0;
  /** Plants shown in the last frame at each detail. */
  readonly shown = [0, 0];
  /** True when the last frame had no time to build some plant at the detail it wanted. */
  waiting = false;
  private readonly world: number;
  /** Whether the garden's plants have been given once: the plants of the first list are there on opening, and grow in with the garden. */
  private primed = false;

  constructor(world: number) {
    this.world = world;
  }

  get count(): number {
    return this.placed.length;
  }

  /** While a plant is growing in or glinting, frames are needed even when paused. */
  get busy(): boolean {
    return this.arriving.size > 0;
  }

  /**
   * The garden's plants now. A plant already shown keeps its mesh; a plant that is gone drops its meshes; a new one is built when first in view.
   * With `now` (motion allowed), plants not there before grow in over GROW_IN_MS and glint; without it they simply appear. Returns how many are new.
   */
  set(list: readonly PlantIn[], now?: number): number {
    const before = new Set(this.placed.map((p) => p.key));
    // A plant with a slot that cannot be placed is bad data: it is left out, not drawn somewhere wrong.
    const next: Placed[] = list.filter((plant) => goodSlot(plant.slot)).map((plant) => {
      const at = placeFor(plant.slot);
      return { plant, key: `${plant.id}|${plant.species}|${plant.slot}`, x: at.x, y: groundFor(at.x, at.z, this.world), z: at.z, start: plantStart(plant) };
    });
    const keep = new Set(next.map((p) => p.key));
    for (const [key, mesh] of this.meshes) {
      if (keep.has(key.slice(0, key.lastIndexOf("#")))) continue;
      this.meshes.delete(key);
      this.verts -= mesh.verts;
    }
    for (const key of this.arriving.keys()) if (!keep.has(key)) this.arriving.delete(key);
    let added = 0;
    for (const p of next) {
      if (before.has(p.key)) continue;
      added++;
      if (now !== undefined && this.primed) this.arriving.set(p.key, now);
    }
    this.placed = next;
    this.primed = true;
    return added;
  }

  /** Ends every grow-in at once: motion was paused. */
  settle(): void {
    for (const key of this.arriving.keys()) for (const d of [0, 1]) this.clearArrival(this.meshes.get(`${key}#${d}`));
    this.arriving.clear();
  }

  private clearArrival(mesh: Mesh | undefined): void {
    if (!mesh) return;
    delete mesh.grow;
    delete mesh.glint;
  }

  /**
   * Adds the meshes of the plants the camera can see to `out`, whole near the target and as middle-distance shapes further off. Builds what is missing while
   * the frame's time lasts, nearest first in slot order; past it a plant shows at the other detail if built, else as its cheap far shape, else next frame.
   * `now` is the caller's clock in ms, for growing new plants in.
   */
  pick(cam: Camera, view: View, out: Mesh[], now: number, budget = BUILD_MS): void {
    this.waiting = false;
    this.shown.fill(0);
    if (this.placed.length === 0) return;
    const began = performance.now();
    const deadline = began + budget;
    const first = out.length;
    let built = 0;
    const tx = cam.target[0];
    const tz = cam.target[2];
    for (const p of this.placed) {
      if (!sees(cam, view, p.x, p.y + 0.5, p.z, BALL_R)) continue;
      const want: PlantDetail = Math.hypot(p.x - tx, p.z - tz) < PLANT_NEAR ? 0 : 1;
      let detail: PlantDetail = want;
      let mesh = this.meshes.get(`${p.key}#${want}`);
      if (!mesh && (built === 0 || performance.now() < deadline)) {
        mesh = this.build(p, want);
        built++;
      }
      if (!mesh) {
        this.waiting = true;
        detail = want === 0 ? 1 : 0;
        mesh = this.meshes.get(`${p.key}#${detail}`);
        if (!mesh && detail === 1 && performance.now() < deadline + FAR_MS) mesh = this.build(p, 1);
        if (!mesh) continue;
      }
      const key = `${p.key}#${detail}`;
      this.meshes.delete(key);
      this.meshes.set(key, mesh);
      this.arrive(p, mesh, now);
      this.shown[detail]++;
      out.push(mesh);
    }
    // Drop the oldest until the cap holds. The newest entries are this frame's own, so they stay.
    const used = out.length - first;
    for (const [key, mesh] of this.meshes) {
      if (this.verts <= PLANT_CAP_VERTS || this.meshes.size <= used) break;
      this.meshes.delete(key);
      this.verts -= mesh.verts;
    }
  }

  /** Sets a growing plant's own grow value and glint for this frame, and ends its arrival once it has grown and glinted. */
  private arrive(p: Placed, mesh: Mesh, now: number): void {
    const at = this.arriving.get(p.key);
    if (at === undefined) {
      if (mesh.grow !== undefined || mesh.glint !== undefined) this.clearArrival(mesh);
      return;
    }
    const age = Math.max(0, now - at);
    if (age >= GLINT_MS) {
      this.arriving.delete(p.key);
      for (const d of [0, 1]) this.clearArrival(this.meshes.get(`${p.key}#${d}`));
      return;
    }
    const t = Math.min(1, age / GROW_IN_MS);
    // From the moment the plant's stem starts to rise to the last petal open, eased out.
    mesh.grow = p.start + (1.0 - p.start) * (1 - (1 - t) * (1 - t));
    mesh.glint = GLINT_LIGHT * (1 - age / GLINT_MS) ** 2;
  }

  private build(p: Placed, detail: PlantDetail): Mesh {
    const mesh = buildPlant(p.plant, this.world, detail);
    this.meshes.set(`${p.key}#${detail}`, mesh);
    this.verts += mesh.verts;
    return mesh;
  }
}

/** Demo plants for the ?plants=N dev flag: slot i takes catalogue species i mod 24, so ?plants=24 shows every species once. */
export function demoPlants(n: number): PlantIn[] {
  return Array.from({ length: Math.max(0, Math.floor(n)) }, (_, i) => ({ id: `demo-plant-${i}`, species: CATALOG[i % CATALOG.length].id, slot: i }));
}
