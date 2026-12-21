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
import { buildWith, type Foliage, type HeadName, islandGround, type Kit, type Mesh, type PetalShape, SOLID } from "./garden.ts";
import { add, cross, mix3, mul, norm, perp, sub, turn, UP, type V3 } from "./vec.ts";

export type Rarity = "common" | "uncommon" | "rare" | "epic" | "legendary";
export type Form =
  | "daisy" | "tulip" | "bell" | "poppy" | "foxglove" | "lily" | "iris" | "rose"
  | "clover" | "tuft" | "mushroom" | "cup" | "lavender" | "fern" | "sunflower" | "trumpet" | "star" | "orchid" | "lotus" | "sapling" | "vine";

/** How a species is drawn: its form (code, here) and its numbers and colours (assets/catalog/species.json). */
export interface Look {
  form: Form;
  /** Height of the stem, or of the form's main rise, in world units. */
  tall: number;
  /** Size of the head. Heads are sized so they read about equal within a rarity. */
  size: number;
  /** How far the head leans over to show its face, in degrees. */
  nod?: number;
  /** Flowers on one plant, for forms that carry more than one. */
  heads?: number;
  /** Ramps, dark to light. */
  petals: string[];
  accent?: string[];
  leaves?: string[];
  /** Spots on a cap. */
  spots?: string;
  /** Baked light scale: rarer plants are brighter, so their top shades lift toward white. */
  bright?: number;
  /** Colours of the glowing specks around epic and legendary plants (and a glow cap's spores). */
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

/** Where a plant stands and how it is turned, drawn once from its seed. */
interface Ctx {
  look: Look;
  rarity: Rarity;
  base: V3;
  /** Outward from the trunk, turned a little: the way the stem curves. */
  away: V3;
  /** The way faces turn: toward the first camera, a little outward. */
  face: V3;
  lean: number;
  /** Grow value at which it starts to rise. */
  start: number;
  /** Size against its look, 0.92 to 1.08. */
  s: number;
  spin: number;
}

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;
const NO_LEAVES: Foliage = { count: 0, len: 0, wide: 0, lo: 0, hi: 0, lift: 0 };

/** One of the garden's own flowers (garden.ts), at base plant size. */
function bloom(k: Kit, c: Ctx, head: HeadName, o: { base?: V3; tall?: number; size?: number; leaves?: Foliage; start?: number; away?: V3 } = {}): void {
  const L = c.look;
  const tall = (o.tall ?? L.tall) * c.s;
  const pattern = {
    head: k.heads[head],
    tall,
    size: (o.size ?? L.size) * c.s,
    nod: L.nod ?? 30,
    hang: head === "bell",
    petals: L.petals,
    accent: L.accent ?? [],
    // Leaves are kept short, so a plant stays inside its own spot.
    leaves: o.leaves ?? { ...k.foliage[head], len: k.foliage[head].len * 0.45 },
  };
  const away = o.away ?? c.away;
  const leafTones = L.leaves ? k.ramp(L.leaves) : k.leaves;
  // Stem, leaves and sway scale as the island's flowers did with their height.
  k.flower(pattern, { base: o.base ?? c.base, away, face: c.face, lean: c.lean, start: o.start ?? c.start, girth: Math.max(0.2, L.tall / 1.15) }, k.stems, leafTones);
}

/** A stem that rises and droops over at its tip, hung along one side with bells. */
function bells(k: Kit, c: Ctx): void {
  const L = c.look;
  const tall = L.tall * c.s;
  const at = (u: number): V3 => add(add(c.base, UP, (tall * Math.sin(1.9 * u)) / Math.sin(1.9)), c.away, 0.16 * c.s * u * u);
  stem(k, [0, 0.25, 0.5, 0.75, 1].map(at), 0.014, k.stems, c.start, 0.05);
  for (let j = 0; j < 4; j++) {
    const b = c.spin + j * 2.4;
    k.leaf(add(c.base, UP, 0.01), norm([Math.sin(b) * 0.35, 1, Math.cos(b) * 0.35]), tall * 0.75, 0.07, c.start, k.leaves, 0.02, 0.1 * k.rand(), { nu: 3 });
  }
  const side = norm(cross(c.away, UP));
  for (let j = 0; j < 5; j++) {
    const u = 0.56 + 0.1 * j;
    const p = at(u);
    const drop = norm(add(add([0, -1, 0], side, (j % 2 ? 0.45 : -0.45)), c.face, 0.25));
    const hang = add(p, drop, 0.035 * c.s);
    stem(k, [p, hang], 0.008, k.stems, c.start + 0.1, 0.05);
    k.heads.bell(hang, drop, L.size * c.s * (1 - 0.07 * j), c.start + 0.14 + 0.015 * j, 0.06, L.petals, []);
  }
}

/** Glowing specks in a ball around a place: sparks over an epic, spores over a glow cap, embers over a phoenix. */
function sparks(k: Kit, c: Ctx, at: V3, r: number, rise: number, count: number): void {
  const L = c.look;
  if (!L.sparks) return;
  const tones = k.ramp(L.sparks);
  speckBall(k, c, tones, at, r, rise, count);
}

function speckBall(k: Kit, c: Ctx, tones: number, at: V3, r: number, rise: number, count: number): void {
  for (let i = 0; i < count; i++) {
    const a = k.rand() * TAU;
    const d = r * Math.sqrt(k.rand());
    k.speck(add(at, [Math.sin(a) * d, rise * k.rand(), Math.cos(a) * d]), tones, c.start + 0.3 + 0.1 * k.rand(), 0.04 + 0.03 * k.rand(), 0.8 + 0.4 * k.rand());
  }
}

/**
 * Rarity's mark, the one thing that still shows from the home view, where a plant is a few cells: specks in the plant's own colours hanging around its
 * head, more the rarer it is. Coloured, never white, so a rare plant keeps its species' colour instead of turning into a pale blob.
 */
const RARITY_SPARKS: Record<Rarity, number> = { common: 0, uncommon: 0, rare: 5, epic: 9, legendary: 14 };
function rarityMark(k: Kit, c: Ctx): void {
  const n = RARITY_SPARKS[c.rarity];
  if (n === 0) return;
  const L = c.look;
  const tones = k.ramp(L.sparks ?? L.petals.slice(-3));
  const top = add(c.base, UP, L.tall * c.s * 0.85);
  speckBall(k, c, tones, top, Math.min(PLANT_REACH - 0.05, 0.22 + 0.01 * n), 0.25 + 0.01 * n, n);
}

/** A thin stem along points, tapering. */
function stem(k: Kit, pts: V3[], r: number, tones: number, start: number, sway: number): void {
  const nodes = pts.map((p, i) => ({
    p,
    t: norm(sub(pts[Math.min(pts.length - 1, i + 1)], pts[Math.max(0, i - 1)])),
    r: r * (1 - (0.5 * i) / Math.max(1, pts.length - 1)),
    birth: start + (0.12 * i) / Math.max(1, pts.length - 1),
    sway: sway * (i / Math.max(1, pts.length - 1)) ** 2,
  }));
  k.tube(nodes, tones, { span: 0.06, sides: 4, origin: pts[0] });
}

/** A ring of petals around h: n of them, with the shape and the look given. */
function whorl(k: Kit, c: V3, h: V3, n: number, q: PetalShape, tones: number, birth: number, sway: number, look: (u: number, v: number) => [number, number], phase = 0, nu = 6, nv = 4): void {
  const rho = perp(h);
  for (let j = 0; j < n; j++) k.petal(c, h, turn(rho, h, phase + (j / n) * TAU), q, [6, 14], tones, birth + 0.01 * (j % 2), sway, look, nu, nv);
}

/** Facing: up, tipped by `nod` degrees toward a way. */
const facing = (toward: V3, nod: number): V3 => norm(add(mul(UP, Math.cos(nod * RAD)), toward, Math.sin(nod * RAD)));

/** Low trifoliate leaves on short stalks, with two round pink heads above them. */
function clover(k: Kit, c: Ctx): void {
  const L = c.look;
  const leaves = k.ramp(L.leaves ?? ["#0c3a1a", "#1f6a2a", "#3a9a3a", "#9ad880"]);
  const stalks = 4 + Math.floor(k.rand() * 3);
  for (let j = 0; j < stalks; j++) {
    const a = c.spin + j * 2.4;
    const dir: V3 = [Math.sin(a), 0, Math.cos(a)];
    const foot = add(c.base, dir, 0.03);
    const top = add(add(foot, UP, (0.1 + 0.07 * k.rand()) * c.s), dir, 0.06 * c.s);
    stem(k, [foot, top], 0.012, k.stems, c.start, 0.01);
    const q: PetalShape = { len: 0.11 * c.s, hw: 0.08 * c.s, tilt: [72, 98], pw: 1, cup: 0.15, ruffle: 0, outline: k.outlines.round, notch: 0.22 };
    // Three leaflets, each with a pale chevron across its middle.
    whorl(k, top, UP, 3, q, leaves, c.start + 0.06, 0.012, (u, v) => [0.25 + 0.5 * u + (Math.abs(u - 0.5) < 0.12 && Math.abs(v) < 0.75 ? 0.3 : 0), 0.65 + 0.35 * u], a, 4, 4);
  }
  const heads = 2;
  for (let j = 0; j < heads; j++) {
    const a = c.spin + 1.2 + j * Math.PI;
    const dir: V3 = [Math.sin(a), 0, Math.cos(a)];
    bloom(k, c, "allium", { base: add(c.base, dir, 0.05), tall: L.tall * (1 - 0.18 * j), size: L.size * (1 - 0.1 * j), leaves: NO_LEAVES, away: dir, start: c.start + 0.04 * j });
  }
}

/** A clump of blades, green to straw at the tips, with a few seed stalks standing over it. */
function tuft(k: Kit, c: Ctx): void {
  const L = c.look;
  const blades = k.ramp(L.petals);
  const seeds = k.ramp(L.accent ?? L.petals);
  const n = 15 + Math.floor(k.rand() * 4);
  for (let j = 0; j < n; j++) {
    const a = c.spin + j * 2.4;
    const out = 0.05 * k.rand();
    const axis = norm([Math.sin(a) * (0.15 + 0.35 * k.rand()), 1, Math.cos(a) * (0.15 + 0.35 * k.rand())]);
    k.leaf(add(c.base, [Math.sin(a) * out, 0.01, Math.cos(a) * out]), axis, L.tall * c.s * (0.4 + 0.3 * k.rand()), 0.08, c.start + 0.01 * (j % 5), blades, 0.02 + 0.02 * k.rand(), k.rand() * 0.35, { nu: 3, ao: 0.95 });
  }
  for (let j = 0; j < 4; j++) {
    const a = c.spin + 0.7 + j * 1.6;
    const lean: V3 = [Math.sin(a) * 0.22, 1, Math.cos(a) * 0.22];
    const top = add(c.base, norm(lean), L.tall * c.s * (1.0 + 0.06 * j));
    stem(k, [c.base, mix3(c.base, top, 0.5), top], 0.01, seeds, c.start + 0.05, 0.03);
    // A seed head: a soft straw plume of husks, pale against the turf.
    for (let m = 0; m < 7; m++) k.leaf(add(top, UP, -0.022 * m), norm(add(norm(lean), [Math.sin(a + m * 2.4), 0, Math.cos(a + m * 2.4)], 0.6)), 0.075 * c.s, 0.5, c.start + 0.12, seeds, 0.03, 0.5 + 0.07 * m, { nu: 2 });
  }
}

/** A small cluster of capped mushrooms, spotted or glowing. */
function mushroom(k: Kit, c: Ctx): void {
  const L = c.look;
  const cap = k.ramp(L.petals);
  const stalk = k.ramp(L.accent ?? ["#8a8068", "#d8d0b8", "#fff8e8"]);
  const spots = L.spots ? k.ramp([L.spots, L.spots]) : -1;
  const count = 3;
  for (let j = 0; j < count; j++) {
    const a = c.spin + j * 2.4;
    const out = j === 0 ? 0 : 0.1 + 0.04 * k.rand();
    const wide = L.size * c.s * (j === 0 ? 1 : 0.55 + 0.15 * k.rand());
    const tall = L.tall * c.s * (j === 0 ? 1 : 0.55 + 0.2 * k.rand());
    const foot = add(c.base, [Math.sin(a) * out, 0, Math.cos(a) * out]);
    const top = add(add(foot, UP, tall), c.away, 0.02 * j);
    const start = c.start + 0.03 * j;
    k.tube([foot, mix3(foot, top, 0.5), top].map((p, i) => ({ p, t: UP, r: Math.max(0.018, wide * (0.26 - 0.05 * i)), birth: start + 0.05 * i, sway: 0 })), stalk, { span: 0.06, sides: 6 });
    // A dome that curls under at its rim, pale there and deep in colour on top.
    k.sheet((u, v) => {
      const bend = u * 1.9;
      const r = wide * Math.sin(bend);
      return [top[0] + r * Math.sin(v * Math.PI), top[1] + wide * 0.62 * (Math.cos(bend) - 0.2), top[2] + r * Math.cos(v * Math.PI)];
    }, 5, 12, cap, (u) => [0.35 + 0.45 * (1 - u) + (u > 0.8 ? 0.3 : 0) + k.rand() * 0.08, 0.75 + 0.35 * (1 - u)], { origin: top, birth: start + 0.1, span: 0.1, sway: 0, kind: SOLID, closed: true });
    if (spots < 0) continue;
    for (let m = 0; m < 5; m++) {
      const b = k.rand() * TAU;
      const u = 0.15 + 0.4 * k.rand();
      const bend = u * 1.9;
      const r = wide * Math.sin(bend) * 1.02;
      k.bead([top[0] + r * Math.sin(b), top[1] + wide * 0.62 * (Math.cos(bend) - 0.2) + 0.01, top[2] + r * Math.cos(b)], wide * 0.1, spots, top, start + 0.14, 0);
    }
  }
  sparks(k, c, add(c.base, UP, L.tall * c.s * 0.8), 0.3, 0.35, 7);
}

/** Two or three glossy five-petalled cups on branching stems. */
function cup(k: Kit, c: Ctx): void {
  const L = c.look;
  const tones = k.ramp(L.petals);
  const eye = k.ramp(L.accent ?? L.petals);
  for (let j = 0; j < 3; j++) {
    const a = c.spin + j * 2.4;
    const dir: V3 = [Math.sin(a), 0, Math.cos(a)];
    const tall = L.tall * c.s * (1 - 0.14 * j);
    const top = add(add(c.base, UP, tall), dir, 0.06 + 0.03 * j);
    stem(k, [c.base, add(add(c.base, UP, tall * 0.55), dir, 0.02), top], 0.016, k.stems, c.start + 0.03 * j, 0.03);
    const h = facing(norm(add(c.face, dir, 0.5)), (L.nod ?? 25) + 10 * j);
    const q: PetalShape = { len: L.size * c.s, hw: 0.6 * L.size * c.s, tilt: [34, 62], pw: 1, cup: 0.6, ruffle: 0.03, outline: k.outlines.round };
    whorl(k, top, h, 5, q, tones, c.start + 0.14 + 0.03 * j, 0.03, (u) => [0.3 + 0.6 * u, 0.7 + 0.45 * u], k.rand() * TAU);
    k.dome(top, h, 0.28 * L.size * c.s, 0.18 * L.size * c.s, eye, c.start + 0.16, 0.03);
  }
  for (let j = 0; j < 4; j++) {
    const a = c.spin + 0.5 + j * 1.7;
    k.leaf(add(c.base, UP, 0.01), norm([Math.sin(a), 0.5, Math.cos(a)]), 0.13 * c.s, 0.4, c.start, k.leaves, 0.01, 0.1 + 0.2 * k.rand(), { nu: 3 });
  }
}

/** Slim stems ending in spikes of small purple florets, over a low clump of grey leaves. */
function lavender(k: Kit, c: Ctx): void {
  const L = c.look;
  const tones = k.ramp(L.petals);
  const leaves = k.ramp(L.leaves ?? ["#1a2a1a", "#4a6a4a", "#7a9a7a", "#b0c8b0"]);
  for (let j = 0; j < 8; j++) {
    const a = c.spin + j * 2.4;
    k.leaf(add(c.base, UP, 0.01), norm([Math.sin(a) * 0.6, 1, Math.cos(a) * 0.6]), 0.18 * c.s, 0.12, c.start, leaves, 0.01, 0.2 + 0.2 * k.rand(), { nu: 3 });
  }
  const stems = 7;
  for (let j = 0; j < stems; j++) {
    const a = c.spin + 0.4 + j * 2.4;
    const splay = 0.08 + 0.12 * k.rand();
    const dir = norm([Math.sin(a) * splay, 1, Math.cos(a) * splay]);
    const tall = L.tall * c.s * (0.85 + 0.15 * k.rand());
    const at = (u: number): V3 => add(c.base, dir, tall * u);
    stem(k, [at(0), at(0.5), at(1)], 0.012, k.stems, c.start + 0.02 * j, 0.05);
    // Florets spiral thickly up the last 40 percent, a dense spike that stands well over the grass, smaller toward the tip.
    const florets = 14;
    for (let m = 0; m < florets; m++) {
      const u = 0.6 + (0.4 * m) / florets;
      const b = m * 2.4 + a;
      const out: V3 = norm(add([Math.sin(b), 0, Math.cos(b)], UP, 0.7));
      k.leaf(at(u), out, L.size * c.s * (0.85 - 0.35 * (m / florets)), 0.7, c.start + 0.12 + 0.004 * m, tones, 0.05 * u * u, 0.35 + 0.5 * (m / florets) + 0.15 * k.rand(), { nu: 2 });
    }
  }
}

/** Arching fronds, each a curved rachis with paired leaflets that shrink to its tip. */
function fern(k: Kit, c: Ctx): void {
  const L = c.look;
  const tones = k.ramp(L.petals);
  const fronds = 6;
  const span = L.tall * c.s / 0.56;
  for (let j = 0; j < fronds; j++) {
    const a = c.spin + j * (TAU / fronds) + 0.3 * k.rand();
    const dir: V3 = [Math.sin(a), 0, Math.cos(a)];
    const len = span * (0.82 + 0.18 * k.rand());
    const P = (t: number): V3 => add(add(c.base, dir, len * 0.3 * t), UP, len * (t - 0.44 * t * t));
    const pts = [0, 0.25, 0.5, 0.75, 1].map(P);
    stem(k, pts, 0.012, tones, c.start + 0.02 * j, 0.04);
    const pairs = 7;
    for (let m = 0; m < pairs; m++) {
      const t = 0.16 + (0.8 * m) / pairs;
      const tangent = norm(sub(P(t + 0.02), P(t - 0.02)));
      const side = norm(cross(tangent, UP));
      for (const sign of [1, -1]) {
        const axis = norm(add(add(mul(side, sign), tangent, 0.45), UP, -0.15));
        k.leaf(P(t), axis, len * 0.19 * (1 - 0.75 * t), 0.32, c.start + 0.08 + 0.12 * t, tones, 0.04 * t, 0.15 + 0.5 * t + 0.1 * k.rand(), { nu: 2, ao: 0.8 + 0.3 * t });
      }
    }
  }
  sparks(k, c, add(c.base, UP, L.tall * c.s * 0.7), 0.35, 0.3, 6);
}

/** One tall stem with broad leaves and a heavy golden head: a ring of rays around a wide dark disc. */
function sunflower(k: Kit, c: Ctx): void {
  const L = c.look;
  const tones = k.ramp(L.petals);
  const disc = k.ramp(L.accent ?? ["#1a0c04", "#4a2a10", "#7a4a1a"]);
  const tall = L.tall * c.s;
  const at = (u: number): V3 => add(add(c.base, UP, tall * u), c.away, 0.05 * tall * u * u);
  k.tube([0, 0.33, 0.66, 1].map((u) => ({ p: at(u), t: UP, r: 0.026 - 0.008 * u, birth: c.start + 0.13 * u, sway: 0.03 * u * u })), k.stems, { span: 0.06, sides: 5 });
  for (let j = 0; j < 4; j++) {
    const u = 0.15 + 0.2 * j;
    const b = c.spin + j * 2.4;
    k.leaf(at(u), norm([Math.sin(b), 0.45, Math.cos(b)]), 0.17 * c.s * (1 - 0.15 * j), 0.45, c.start + 0.13 * u, k.leaves, 0.03 * u * u, 0.1 * k.rand());
  }
  const h = facing(c.face, L.nod ?? 35);
  const size = L.size * c.s;
  const top = at(1);
  for (const [n, len, back] of [[17, 1.0, 0], [17, 0.86, 1]] as const) {
    const q: PetalShape = { len: len * size, hw: 0.17 * size, tilt: [80 + back * 6, 92 + back * 6], pw: 1, cup: 0.3, ruffle: 0.04, outline: k.outlines.oblong };
    const rho = perp(h);
    for (let j = 0; j < n; j++) {
      const way = turn(rho, h, (j + 0.5 * back) * (TAU / n));
      k.petal(add(top, way, 0.5 * size), h, way, q, [4, 12], tones, c.start + 0.15 + 0.01 * back, 0.03, (u) => [0.3 + 0.7 * u ** 0.6, (0.6 + 0.4 * u) * (1 - 0.25 * back)], 5, 2);
    }
  }
  k.dome(top, h, 0.55 * size, 0.16 * size, disc, c.start + 0.15, 0.03);
}

/** White trumpets opening up and out from a twining stem, with dark heart-shaped leaves. */
function trumpet(k: Kit, c: Ctx): void {
  const L = c.look;
  const tones = k.ramp(L.petals);
  const throat = k.ramp(L.accent ?? L.petals);
  const leaves = L.leaves ? k.ramp(L.leaves) : k.leaves;
  const tall = L.tall * c.s;
  const at = (u: number): V3 => add(add(add(c.base, UP, tall * u), [Math.sin(u * 9 + c.spin), 0, Math.cos(u * 9 + c.spin)], 0.012 * u), c.away, 0.02 * u);
  stem(k, [0, 0.25, 0.5, 0.75, 1].map(at), 0.016, k.stems, c.start, 0.04);
  for (let j = 0; j < 3; j++) {
    const b = c.spin + j * 2.4;
    k.leaf(at(0.2 + 0.25 * j), norm([Math.sin(b), 0.3, Math.cos(b)]), 0.15 * c.s, 0.55, c.start + 0.05 * j, leaves, 0.02, 0.1 * k.rand(), { nu: 4 });
  }
  const size = L.size * c.s;
  for (let j = 0; j < 2; j++) {
    const foot = j === 0 ? at(1) : at(0.62);
    const toward = j === 0 ? c.face : norm(add(c.face, c.away, 1.2));
    // The top trumpet opens up and toward the eye, straight over its stem; the lower one turns out to the side.
    const h = facing(toward, j === 0 ? 28 : 58);
    const m = size * (1 - 0.2 * j);
    const rho = perp(h);
    const tau = cross(h, rho);
    // A funnel flaring to a five-pointed rim; a pale star of ribs runs out to the points.
    const surf = (q: number) => (u: number, v: number): V3 => {
      const a = v * Math.PI;
      const r = q * (0.1 + 0.62 * u ** 2.4) * (1 + 0.1 * Math.cos(a * 5) * u);
      return add(add(add(foot, h, q * 1.05 * u), rho, r * Math.cos(a)), tau, r * Math.sin(a));
    };
    k.sheet(surf(m), 7, 20, tones, (u, v) => [0.2 + 0.75 * u + (Math.cos(v * Math.PI * 5) > 0.85 ? 0.15 : 0), (0.55 + 0.6 * u) * (u > 0.85 ? 1.2 : 1)], { origin: foot, birth: c.start + 0.15 + 0.05 * j, span: 0.17, sway: 0.03, bud: surf(m * 0.35), closed: true });
    k.dome(add(foot, h, 0.3 * m), h, 0.08 * m, 0.1 * m, throat, c.start + 0.2, 0.03);
  }
}

/** Five long pointed rays laid flat as a star, five short pale ones between them, and a white eye. Sparks hang around it. */
function star(k: Kit, c: Ctx): void {
  const L = c.look;
  const tones = k.ramp(L.petals);
  const pale = k.ramp(L.accent ?? ["#ffffff", "#ffffff"]);
  const size = L.size * c.s;
  const blooms: [tall: number, size: number, toward: V3, nod: number][] = [
    [L.tall, size, c.face, L.nod ?? 62],
    [L.tall * 0.7, size * 0.6, norm(add(c.face, c.away, 1.3)), 66],
  ];
  blooms.forEach(([tall, m, toward, nod], j) => {
    const dir = j === 0 ? c.away : norm(add(c.away, [Math.cos(c.spin), 0, -Math.sin(c.spin)], 1));
    const top = add(add(c.base, UP, tall * c.s), dir, 0.05 + 0.06 * j);
    stem(k, [c.base, add(add(c.base, UP, tall * c.s * 0.5), dir, 0.02), top], 0.016, k.stems, c.start + 0.04 * j, 0.03);
    const h = facing(toward, nod);
    // Five long thin rays laid nearly flat and turned to the eye, so the star's points read even a few cells across.
    const ray: PetalShape = { len: 1.4 * m, hw: 0.14 * m, tilt: [84, 94], pw: 1, cup: 0.1, ruffle: 0, outline: k.outlines.lance };
    whorl(k, top, h, 5, ray, tones, c.start + 0.15, 0.03, (u) => [0.25 + 0.75 * u ** 0.7, 0.7 + 0.5 * u], c.spin, 7, 4);
    const inner: PetalShape = { len: 0.45 * m, hw: 0.14 * m, tilt: [66, 82], pw: 1, cup: 0.3, ruffle: 0, outline: k.outlines.lance };
    whorl(k, add(top, h, 0.01), h, 5, inner, pale, c.start + 0.17, 0.03, (u) => [0.5 + 0.5 * u, 0.9 + 0.3 * u], c.spin + TAU / 10, 4, 2);
    k.dome(top, h, 0.16 * m, 0.1 * m, pale, c.start + 0.17, 0.03);
  });
  for (let j = 0; j < 3; j++) {
    const b = c.spin + 0.9 + j * 2.4;
    k.leaf(add(c.base, UP, 0.01), norm([Math.sin(b), 0.8, Math.cos(b)]), 0.2 * c.s, 0.18, c.start, k.leaves, 0.02, 0.1 * k.rand(), { nu: 3 });
  }
  sparks(k, c, add(c.base, UP, L.tall * c.s), 0.32, 0.25, 8);
}

/** An arching spray of orchids: each bloom three slim sepals, two broad petals and a cupped lip in the accent colours. */
function orchid(k: Kit, c: Ctx): void {
  const L = c.look;
  const tones = k.ramp(L.petals);
  const lip = k.ramp(L.accent ?? L.petals);
  const tall = L.tall * c.s;
  const size = L.size * c.s;
  const at = (u: number): V3 => add(add(c.base, UP, tall * Math.sin(u * 2.0) / Math.sin(1.57)), c.away, tall * 0.42 * u * u);
  stem(k, [0, 0.2, 0.4, 0.6, 0.8, 1].map(at), 0.014, k.stems, c.start, 0.05);
  for (let j = 0; j < 3; j++) {
    const b = c.spin + j * 2.1;
    k.leaf(add(c.base, UP, 0.01), norm([Math.sin(b), 0.35, Math.cos(b)]), 0.24 * c.s, 0.3, c.start, k.leaves, 0.015, 0.1 * k.rand(), { nu: 4 });
  }
  [0.62, 0.8, 0.97].forEach((u, j) => {
    const p = at(u);
    const m = size * (1 - 0.15 * j);
    const h = norm(add(add(c.face, c.away, 0.4), UP, 0.25));
    const c0 = add(p, UP, -0.03);
    const rho = norm(sub(UP, mul(h, h[1])));
    const birth = c.start + 0.16 + 0.03 * j;
    const sepal: PetalShape = { len: 0.95 * m, hw: 0.2 * m, tilt: [72, 88], pw: 1, cup: 0.3, ruffle: 0, outline: k.outlines.lance };
    for (const deg of [0, 125, 235]) k.petal(c0, h, turn(rho, h, deg * RAD), sepal, [6, 14], tones, birth, 0.05, (q) => [0.2 + 0.75 * q, 0.65 + 0.5 * q], 6, 2);
    const wing: PetalShape = { len: 0.85 * m, hw: 0.42 * m, tilt: [70, 86], pw: 1, cup: 0.3, ruffle: 0.08, outline: k.outlines.ovate };
    for (const deg of [62, 298]) k.petal(c0, h, turn(rho, h, deg * RAD), wing, [6, 14], tones, birth + 0.01, 0.05, (q) => [0.35 + 0.65 * q, 0.7 + 0.5 * q], 6, 4);
    const lipShape: PetalShape = { len: 0.72 * m, hw: 0.44 * m, tilt: [55, 110], pw: 1.4, cup: 1.0, ruffle: 0.14, outline: k.outlines.round };
    k.petal(c0, h, turn(rho, h, Math.PI), lipShape, [6, 14], lip, birth + 0.02, 0.05, (q) => [0.15 + 0.85 * q, 0.6 + 0.6 * q], 6, 4);
  });
}

/** A water lily on a round notched pad: two whorls of pointed petals, white at the tips, around a golden seed head. */
function lotus(k: Kit, c: Ctx): void {
  const L = c.look;
  const tones = k.ramp(L.petals);
  const gold = k.ramp(L.accent ?? ["#e0c040", "#fff0a0"]);
  const pad = L.leaves ? k.ramp(L.leaves) : k.leaves;
  const size = L.size * c.s;
  const R = 0.3 * c.s;
  const b0 = add(c.base, UP, 0.015);
  // The pad lies flat with a notch cut to its middle.
  k.sheet((u, v) => {
    const a = c.spin + (v + 1) * Math.PI * 0.95;
    return add(b0, [R * u * Math.sin(a), 0.02 * u * u, R * u * Math.cos(a)]);
  }, 3, 16, pad, (u, v) => [0.3 + 0.4 * u + 0.15 * Math.abs(Math.sin(v * 8)), 0.8 + 0.2 * u], { origin: b0, birth: c.start, span: 0.08, sway: 0 });
  const tall = L.tall * c.s;
  const top = add(c.base, UP, tall);
  stem(k, [b0, add(b0, UP, tall * 0.5), top], 0.018, k.stems, c.start + 0.04, 0.02);
  const h = facing(c.face, 12);
  const look = (u: number): [number, number] => [0.15 + 0.85 * u ** 1.2, 0.6 + 0.55 * u];
  whorl(k, top, h, 8, { len: size, hw: 0.34 * size, tilt: [48, 64], pw: 1, cup: 0.7, ruffle: 0, outline: k.outlines.ovate }, tones, c.start + 0.15, 0.02, look, c.spin, 6, 4);
  whorl(k, add(top, h, 0.01), h, 8, { len: 0.85 * size, hw: 0.3 * size, tilt: [18, 30], pw: 1, cup: 0.8, ruffle: 0, outline: k.outlines.ovate }, tones, c.start + 0.17, 0.02, look, c.spin + TAU / 16, 6, 4);
  k.dome(add(top, h, 0.02), h, 0.2 * size, 0.16 * size, gold, c.start + 0.19, 0.02);
}

/** A young tree: a slim pale stem with a few limbs and clusters of glassy leaves that catch the light. */
function sapling(k: Kit, c: Ctx): void {
  const L = c.look;
  const leaves = k.ramp(L.petals);
  const bark = k.ramp(L.accent ?? ["#3a3a40", "#a0a0b0", "#e0e8f0"]);
  const tall = L.tall * c.s;
  const trunkTop = tall * 0.78;
  const at = (h: number): V3 => add(add(c.base, UP, h), c.away, 0.06 * (h / tall) ** 2);
  k.tube([0, 0.25, 0.5, 0.75, 1].map((u) => ({ p: at(trunkTop * u), t: UP, r: 0.04 * (1 - 0.6 * u), birth: c.start + 0.15 * u, sway: 0.03 * u * u })), bark, { span: 0.08, sides: 6 });
  const tips: V3[] = [at(trunkTop)];
  for (let j = 0; j < 5; j++) {
    const a = c.spin + j * 2.4;
    const h = trunkTop * (0.42 + 0.12 * j);
    const dir = norm([Math.sin(a), 0.75 + 0.25 * k.rand(), Math.cos(a)]);
    const from = at(h);
    const to = add(from, dir, (0.26 - 0.03 * j) * c.s);
    stem(k, [from, mix3(from, to, 0.5), to], 0.014, bark, c.start + 0.08 + 0.02 * j, 0.03);
    tips.push(to);
  }
  // Clusters of thin glassy leaves, lit on both faces, brightest at their tips.
  tips.forEach((t, j) => {
    const n = j === 0 ? 10 : 7;
    for (let m = 0; m < n; m++) {
      const b = c.spin + m * 2.4 + j;
      const axis = norm([Math.sin(b), 0.2 + 0.7 * k.rand(), Math.cos(b)]);
      k.leaf(t, axis, (0.1 + 0.04 * k.rand()) * c.s, 0.5, c.start + 0.2 + 0.01 * m, leaves, 0.03 + 0.02 * (t[1] - c.base[1]), 0.35 + 0.4 * k.rand(), { nu: 3, ao: 1.1 });
    }
  });
  sparks(k, c, add(c.base, UP, tall * 0.75), 0.4, 0.35, 8);
}

/** A vine that climbs and arches over like a thrown line, small leaves along it, ending in a bright head falling forward with a tail of light behind it. */
function vine(k: Kit, c: Ctx): void {
  const L = c.look;
  const head = k.ramp(L.petals);
  const trail = k.ramp(L.accent ?? ["#80d0ff", "#ffffff"]);
  const leaves = L.leaves ? k.ramp(L.leaves) : k.leaves;
  const tall = L.tall * c.s;
  // Up to its crest at 60 percent of the way, then over and down to half height, out to the side it leans.
  const at = (u: number): V3 => add(add(c.base, UP, tall * Math.sin(u * 2.62)), c.away, 0.2 * c.s * u ** 1.5);
  const pts = [0, 0.12, 0.24, 0.36, 0.48, 0.6, 0.72, 0.84, 0.92, 1].map(at);
  stem(k, pts, 0.024, leaves, c.start, 0.05);
  for (let j = 0; j < 8; j++) {
    const u = 0.15 + 0.1 * j;
    const tangent = norm(sub(at(u + 0.02), at(u - 0.02)));
    const side = norm(cross(tangent, UP));
    k.leaf(at(u), norm(add(mul(side, j % 2 ? 1 : -1), UP, 0.3)), 0.11 * c.s, 0.45, c.start + 0.12 * u, leaves, 0.04 * u, 0.1 + 0.2 * k.rand(), { nu: 3 });
  }
  const tip = at(1);
  const h = norm(add(sub(tip, at(0.94)), c.face, 0.8));
  const m = L.size * c.s;
  whorl(k, tip, h, 6, { len: m, hw: 0.2 * m, tilt: [70, 88], pw: 1, cup: 0.2, ruffle: 0, outline: k.outlines.lance }, head, c.start + 0.2, 0.05, (u) => [0.45 + 0.55 * u, 0.9 + 0.5 * u], c.spin, 6, 2);
  k.dome(tip, h, 0.22 * m, 0.16 * m, trail, c.start + 0.2, 0.05);
  // The comet's tail: specks streaming back along the arch behind the head, thinning out.
  for (let j = 0; j < 24; j++) {
    const u = 0.97 - 0.55 * (j / 24);
    const p = add(at(u), [(k.rand() - 0.5) * 0.06, 0.03 + (k.rand() - 0.5) * 0.06, (k.rand() - 0.5) * 0.06]);
    k.speck(p, trail, c.start + 0.25, 0.04, 1.2 - 0.6 * (j / 24));
  }
}

const FORMS: Record<Form, (k: Kit, c: Ctx) => void> = {
  daisy: (k, c) => bloom(k, c, "daisy"),
  tulip: (k, c) => bloom(k, c, "tulip"),
  bell: bells,
  poppy: (k, c) => bloom(k, c, "poppy"),
  foxglove: (k, c) => bloom(k, c, "foxglove"),
  iris: (k, c) => bloom(k, c, "iris"),
  rose: (k, c) => {
    bloom(k, c, "rose");
    sparks(k, c, add(c.base, UP, c.look.tall * c.s + 0.1), 0.3, 0.3, 7);
  },
  lily: (k, c) => {
    const heads = c.look.heads ?? 1;
    for (let j = 0; j < heads; j++) {
      const dir = j === 0 ? c.away : norm(turn(c.away, UP, 2.2));
      bloom(k, c, "lily", { base: add(c.base, dir, 0.02 * j), tall: c.look.tall * (1 - 0.3 * j), size: c.look.size * (1 - 0.15 * j), away: dir, start: c.start + 0.04 * j, leaves: j ? NO_LEAVES : { ...k.foliage.lily, len: k.foliage.lily.len * 0.4 } });
    }
    sparks(k, c, add(c.base, UP, c.look.tall * c.s), 0.35, 0.4, 10);
  },
  clover,
  tuft,
  mushroom,
  cup,
  lavender,
  fern,
  sunflower,
  trumpet,
  star,
  orchid,
  lotus,
  sapling,
  vine,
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
  return {
    seed,
    c: { look: lookOf(p.species).look, rarity: lookOf(p.species).rarity, base, away, face, lean: 0.03 + 0.06 * pick(3), start: 0.5 + 0.1 * pick(4), s: 0.94 + 0.12 * pick(5), spin: pick(6) * TAU },
  };
}

/** Grow value at which a plant starts to rise, for growing it in on its own. */
export function plantStart(p: PlantIn): number {
  return 0.5 + 0.1 * (hash32(plantSeed(p.id), 4) / 4294967296);
}

/** Levels of detail: 0 is the whole plant, 1 a stem and one shape in its colours for the middle distance. */
export type PlantDetail = 0 | 1;

/** Far shapes: a cup or ball on a stem, a cone of blades from the ground, or a cap. */
const FAR_SHAPE: Record<Form, "cup" | "cone" | "cap"> = {
  daisy: "cup", tulip: "cup", bell: "cup", poppy: "cup", foxglove: "cone", iris: "cup", rose: "cup", lily: "cup", clover: "cap", tuft: "cone", mushroom: "cap",
  cup: "cup", lavender: "cone", fern: "cone", sunflower: "cup", trumpet: "cup", star: "cup", orchid: "cup", lotus: "cup", sapling: "cup", vine: "cup",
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
  const shape = FAR_SHAPE[L.form];
  const tall = L.tall * c.s;
  // Smaller than the whole plant's spread: at a distance a plant is a knot of colour among the grass, not a disc (it is built dimmer too, see buildPlant).
  const R = Math.min(0.26, Math.max(0.09, L.size * c.s * 0.9));
  if (shape === "cone") {
    const top = tall * (L.form === "foxglove" ? 2.2 : 1.05);
    k.sheet((u, v) => add(c.base, [R * 0.8 * Math.sin(v * Math.PI) * (1 - u * 0.7), top * u, R * 0.8 * Math.cos(v * Math.PI) * (1 - u * 0.7)]), 2, 6, tones, (u) => [0.2 + 0.7 * u, 0.6 + 0.5 * u], { origin: c.base, birth: c.start, span: 0.2, sway: 0.03, closed: true });
    return;
  }
  const top = add(c.base, UP, shape === "cap" ? tall * 0.9 : tall);
  if (shape === "cup") k.tube([c.base, top].map((p, i) => ({ p, t: UP, r: 0.02, birth: c.start + 0.13 * i, sway: 0.03 * i })), k.stems, { span: 0.06, sides: 3 });
  const h = shape === "cap" ? UP : facing(c.face, L.nod ?? 30);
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
  return buildWith(hash32(seed, 0x51ab + detail), PLANT_FINE, bright, (k) => {
    FORMS[c.look.form](k, c);
    rarityMark(k, c);
  });
}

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
