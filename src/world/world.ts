// Endless seeded country: plot 0 is the island, the rest fill a seeded hex spiral outward. What a plot holds comes from smooth seeded fields over its place (woods, meadow, scrub, glade, rock, clearing), and plot i depends only on (seed, i), so growth never rewrites old plots.

/** The flower species the renderer can build; a fixed order keeps seeded picks stable across releases, so new ones go at the end. */
export type Species = "lily" | "daisy" | "tulip" | "bell" | "rose" | "poppy" | "cosmos" | "iris" | "cornflower" | "foxglove" | "allium";
/** All species in pick order, so callers can loop them without retyping the union. */
export const SPECIES: readonly Species[] = ["lily", "daisy", "tulip", "bell", "rose", "poppy", "cosmos", "iris", "cornflower", "foxglove", "allium"];
/** Species drawn from the garden's first stream. Later ones draw from their own, so adding a species never moves a garden's hills or woods. */
const FIRST_SPECIES = 5;

/** Growth points per new plot. 1 point is 1 focused minute, so a plot appears every 4 minutes (spec 2.1: "every few minutes"). */
export const POINTS_PER_PLOT = 4;
/** Island radius in the prototype's units (garden.ts ISLAND), so plot 0 lines up with the tree's base. */
export const ISLAND_RADIUS = 5.3;
/** Distance between neighbouring plot centres. 18/7 makes 600 points (150 plots) finish ring 7 at exactly 18 units; 15000 points then lands at 89.8. */
export const SPACING = 18 / 7;
/** Samples per plot outline, evenly spaced in angle. */
export const OUTLINE_POINTS = 32;

/** First lattice ring that holds plots. Ring 3's nearest cells sit at sqrt(7) * SPACING = 6.8, so what grows on them clears the island. */
const FIRST_RING = 3;
/** Largest seeded nudge of a plot's ground off its lattice cell, and the most for a plot of the first ring. */
export const JITTER = 0.7;
const JITTER_FIRST = 0.3;
/** A lattice cell is a hexagon this far from middle to corner. Ground that covers its own cell leaves no gap, whatever its neighbours do. */
const CELL = SPACING / Math.sqrt(3);
/** Things grow inside this disc around the cell's middle. Neighbouring discs never meet, so trunks and stems of two plots never share a spot. */
const CORE = SPACING / 2;
/** Most a ground outline swings in and out around its mean, and the most a plot is scaled up past the least that covers its cell. */
const WOBBLE = 0.185;
const SIZE_MAX = 1.2;
/** Largest ground radius any plot can have, for culling. */
const GROUND_MAX = ((CELL + JITTER + 0.04) / (1 - WOBBLE)) * SIZE_MAX * (1 + WOBBLE);
/** First-ring plots stretch the side that faces the island to this distance from the tree: well inside the rim, so no bare gap shows between island and ring. */
const TUCK = ISLAND_RADIUS * 0.85;
/** Longest stretch: straight at the tree, from the furthest a first-ring centre can sit. */
const TUCK_FROM = FIRST_RING * SPACING + JITTER_FIRST;
const TUCK_MAX = TUCK_FROM - TUCK;
/** Grass tufts on a meadow plot, from the prototype island's density (260 tufts on pi * 5.3^2) over one lattice cell and its overlap. */
const TUFTS = 34;
const TAU = Math.PI * 2;
const ROW = SPACING * (Math.sqrt(3) / 2);

/** Ground level around the island, under its rim (-0.5), and the level the land settles to further out. World y. */
const HOME_Y = -0.68;
const FIELD_Y = -0.38;
/** Most the hills rise or dip from FIELD_Y in any garden. */
const RELIEF = 0.55;
/** Things stand this far into the ground, so nothing floats where a plot's rim dips. */
const SINK = 0.06;
/** How far a plot's earth shows below its turf (garden.ts PLOT_DROP + SKIRT, rounded up). */
const GROUND_DEPTH = 0.9;
/** No ground anywhere is higher than GROUND_TOP or lower than FLOOR. World y. */
export const GROUND_TOP = FIELD_Y + RELIEF;
export const FLOOR = FIELD_Y - RELIEF - GROUND_DEPTH;
/** A scenery tree is never taller than this share of its distance from the study tree (which is 0.229 of the world's radius tall, by the spec's trunk rule), so the study tree stays the tallest thing in its own garden. */
export const TREE_SLOPE = 0.2;
/** Tallest scenery tree, a landmark giant, and the tallest ordinary one. */
export const TREE_MAX = 8.8;
const TREE_TALL = 7.2;
/** Furthest any tree reaches sideways from its foot: crown, lean and wind together. */
const TREE_REACH = 4.6;
/** Furthest anything on a plot reaches from the plot's centre, and the highest anything stands. For culling. */
export const REACH_MAX = Math.max(CORE + JITTER + TREE_REACH, GROUND_MAX + 1, TUCK_MAX + 1);
export const TOP_MAX = GROUND_TOP + TREE_MAX;
/** How far a flower's head can stand above its stem, per unit of size. A foxglove's spire is the most, at 1.85. */
export const HEAD_ROOM = 1.9;
/** Longest grass blade the renderer plants (garden.ts: 0.6 by the longest LAND blade, 1.2), and how far one at the rim can lean out past the ground. */
const BLADE = 0.72;
const BLADE_REACH = BLADE * 1.12 + 0.03;
/** Widest a flower may reach from its stem. */
const FLOWER_REACH = 0.88;

/** What kind of country a plot lies in. Chosen from smooth seeded fields, so neighbours mostly agree. */
export type Biome = "woodland" | "glade" | "scrub" | "meadow" | "clearing" | "rocky";
export const BIOMES: readonly Biome[] = ["woodland", "glade", "scrub", "meadow", "clearing", "rocky"];
/** Scenery trees. They never change with study; only the island's tree does. */
export type TreeKind = "oak" | "pine" | "birch" | "willow" | "snag";
export const TREE_KINDS: readonly TreeKind[] = ["oak", "pine", "birch", "willow", "snag"];
/** Everything else that grows or lies on a plot. A menhir is a standing stone and only comes in stone rings. */
export type PropKind = "bush" | "berry" | "fern" | "grass" | "reed" | "mushroom" | "boulder" | "stones" | "log" | "stump" | "menhir";
export const PROP_KINDS: readonly PropKind[] = ["bush", "berry", "fern", "grass", "reed", "mushroom", "boulder", "stones", "log", "stump", "menhir"];
/** Rare places: a lone giant tree, a ring of standing stones, a fairy ring of mushrooms, a long mossy log. */
export type Landmark = "giant" | "stones" | "fairy" | "log";
export const LANDMARKS: readonly Landmark[] = ["giant", "stones", "fairy", "log"];

/** One flower on a plot. Positions are world units; sizes are in the prototype builder's units. */
export interface FlowerSpec {
  species: Species;
  /** Where the stem meets the ground. */
  x: number;
  y: number;
  z: number;
  /** Head size, the builder's `size` (the prototype island uses 0.85 to 1.25). */
  scale: number;
  /** Stem height, the builder's `tall`. */
  tall: number;
  /** Direction the stem leans and the head faces, radians; 0 points to +z, pi/2 to +x. */
  yaw: number;
  /** Stem tilt from upright, radians. */
  lean: number;
  /** How far the head tips over to show its face, degrees, like the builder's `nod`. */
  nod: number;
  /** Hue shift for the species palette, degrees. */
  hue: number;
  /** Palette pick, 0 to 255; the renderer uses variant % its palette count. */
  variant: number;
  /** Horizontal reach of the whole flower from (x, z), world units. The builder must keep stem and head inside it. */
  reach: number;
}

/** One scenery tree. */
export interface TreeSpec {
  kind: TreeKind;
  /** Where the trunk meets the ground. */
  x: number;
  y: number;
  z: number;
  /** Foot to the highest leaf. The builder keeps the whole tree under it. */
  height: number;
  /** How far the foliage (or a snag's branches) spreads from the trunk's line. */
  crown: number;
  /** Trunk radius at the foot. */
  girth: number;
  /** Direction the trunk leans, radians; 0 points to +z, pi/2 to +x. */
  yaw: number;
  /** Trunk tilt from upright, radians. */
  lean: number;
  /** Hue shift for bark and leaves, degrees. */
  hue: number;
  /** Shape and palette pick, 0 to 255. */
  variant: number;
  /** Horizontal reach of the whole tree from (x, z), wind included. The builder must keep every vertex inside it. */
  reach: number;
}

/** A bush, fern, stone, log or other small thing on a plot. */
export interface PropSpec {
  kind: PropKind;
  x: number;
  y: number;
  z: number;
  /** The kind's own measure: a bush's or boulder's radius, a frond's or blade's length, a reed's or standing stone's height, half a log's length. */
  size: number;
  yaw: number;
  hue: number;
  variant: number;
  /** Horizontal reach from (x, z) and height above y. The builder must keep every vertex inside both. */
  reach: number;
  rise: number;
}

/** One patch of ground and what grows on it. */
export interface Plot {
  index: number;
  /** Centre of the ground, world units. */
  x: number;
  z: number;
  /** Bounding radius of the ground: no point of the outline is further than this from the centre. */
  radius: number;
  /** Ground edge: distance from the centre at angle k * 2pi / OUTLINE_POINTS, measured as (sin a, cos a) in (x, z). */
  outline: number[];
  /** Ground level at the centre, world y. The island's middle is 0 and its rim -0.5. The land rolls, so use groundAt for any other spot. */
  height: number;
  /** Ground colour shift from -1 (cool, dark) to 1 (warm, dry). */
  tint: number;
  biome: Biome;
  landmark: Landmark | null;
  trees: TreeSpec[];
  props: PropSpec[];
  flowers: FlowerSpec[];
  /** Grass tufts to scatter on the ground. */
  tufts: number;
  /** Bounds of the ground and everything on it, wind included: nothing is further than `reach` from the centre sideways, or higher than `top` (world y). The lowest point is FLOOR. For plot 0 they cover the turf only; the study tree is the garden mesh's own. */
  reach: number;
  top: number;
}

// ---- hash and PRNG: the only randomness in src/world besides newSeed ----

function mix(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Integer hash of two uint32s (lowbias32 rounds), so every plot gets its own independent stream. */
export const hash32 = (a: number, b: number): number => mix(mix((a ^ 0x9e3779b9) >>> 0) ^ (b >>> 0));

/** Tiny seeded generator (mulberry32) returning [0, 1), the same one the prototype builder uses. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fresh garden seed, drawn once per garden and stored forever. The only non-deterministic function here. */
export function newSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

// ---- growth curve ----

/** Most points the world counts (about 19,000 years of study): plot indices must fit the 32 bits hash32 and plotAt take, and ringOf cannot spin on a huge value. */
export const MAX_POINTS = 1e10;

/** Raw points as a usable count: NaN and negatives are 0, huge values stop at MAX_POINTS. */
const usable = (points: number): number => (points > 0 ? Math.min(points, MAX_POINTS) : 0);

/** Plots that exist at these points, the island included, so a new garden still has ground under its tree. Capped only at MAX_POINTS. */
export function plotCount(points: number): number {
  return 1 + Math.floor(usable(points) / POINTS_PER_PLOT);
}

/** Rings filled so far as a smooth number: solves 3K(K+1) = plots + 3*F(F-1), so 0 points gives F-1 (the island). */
function ringsAt(points: number): number {
  const n = usable(points) / POINTS_PER_PLOT;
  return (-1 + Math.sqrt(1 + (4 * n) / 3 + 4 * FIRST_RING * (FIRST_RING - 1))) / 2;
}

/** How far the landmass reaches: the corner distance of the last finished ring, smooth in points so the camera eases out. */
export function worldRadius(points: number): number {
  return SPACING * ringsAt(points);
}

// ---- seeded garden traits ----

interface Traits {
  seed: number;
  cos: number;
  sin: number;
  mirror: boolean;
  ringKey: number;
  /** Species weights, summing to 1. */
  weights: number[];
  hue: number;
  size: number;
  /** Width of the country's regions, world units: the cell of the noise that lays out woods and open land. */
  region: number;
  /** How wooded, wet and stony this garden is against the average. */
  bias: [wood: number, wet: number, rock: number];
  /** Width of a hill, and how far hills rise and dip, world units. */
  hill: number;
  relief: number;
  /** The side of the island the nearest woods stand on, radians. */
  grove: number;
  /** The way flower drifts run. */
  driftCos: number;
  driftSin: number;
  /** Which tree leads in each kind of stand. */
  stands: TreeKind[];
  /** Foliage hue lean of the whole garden, degrees. */
  leaf: number;
  /** One key per field, so the fields are independent. */
  keys: number[];
}

/** The last garden asked about. groundAt runs once per ground vertex, so the traits are not drawn again each time. */
let known: Traits | undefined;

/** Garden-wide character from the seed alone: lattice turn, mirror, species mix, colour and size bias, and how its country is laid out. */
function traits(seed: number): Traits {
  if (known?.seed === seed) return known;
  const r = rng(mix((seed ^ 0xa511e9b3) >>> 0));
  const turn = r() * TAU;
  const mirror = r() < 0.5;
  const ringKey = Math.floor(r() * 4294967296);
  // Every species has a fair share, and each garden still leans toward a few.
  // The species added after the first five draw from their own stream, so adding one leaves a garden's land, country, trees and small things as they were. Its flowers are drawn afresh.
  const later = rng(mix((seed ^ 0x5bd1e995) >>> 0));
  const raw = SPECIES.map((_, i) => 0.3 + (i < FIRST_SPECIES ? r() : later()) ** 2);
  const sum = raw.reduce((a, b) => a + b, 0);
  const hue = (r() - 0.5) * 60;
  const size = 0.85 + 0.3 * r();
  const stands: TreeKind[] = ["oak", "pine", "birch"];
  for (let i = 2; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [stands[i], stands[j]] = [stands[j], stands[i]];
  }
  const drift = r() * TAU;
  known = {
    seed,
    cos: Math.cos(turn),
    sin: Math.sin(turn),
    mirror,
    ringKey,
    weights: raw.map((w) => w / sum),
    hue,
    size,
    region: 12 + 9 * r(),
    bias: [(r() - 0.5) * 0.14, (r() - 0.5) * 0.16, (r() - 0.5) * 0.12],
    hill: 14 + 8 * r(),
    relief: 0.3 + (RELIEF - 0.3) * r(),
    grove: r() * TAU,
    driftCos: Math.cos(drift),
    driftSin: Math.sin(drift),
    stands,
    leaf: (r() - 0.5) * 28,
    keys: Array.from({ length: 10 }, () => Math.floor(r() * 4294967296)),
  };
  return known;
}

function pick(weights: number[], u: number): number {
  let acc = 0;
  for (let i = 0; i < weights.length - 1; i++) {
    acc += weights[i];
    if (u < acc) return i;
  }
  return weights.length - 1;
}

// ---- smooth seeded fields: what the country is like at a place ----

/** Eased step from 0 at a to 1 at b. */
function ease(a: number, b: number, x: number): number {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
}

/** Value noise from 0 to 1: hashed grid corners eased between, so close places get close values. */
function noise(key: number, x: number, z: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const u = (x - xi) * (x - xi) * (3 - 2 * (x - xi));
  const v = (z - zi) * (z - zi) * (3 - 2 * (z - zi));
  const west = hash32(key, xi);
  const east = hash32(key, xi + 1);
  const near = hash32(west, zi) + (hash32(east, zi) - hash32(west, zi)) * u;
  const back = hash32(west, zi + 1) + (hash32(east, zi + 1) - hash32(west, zi + 1)) * u;
  return (near + (back - near) * v) / 4294967296;
}

/** Noise with finer copies laid over it, each half as strong. Still 0 to 1. */
function layered(key: number, x: number, z: number, layers: number): number {
  let sum = 0;
  let amp = 1;
  for (let o = 0; o < layers; o++) {
    sum += amp * noise(key + o, x * 2 ** o, z * 2 ** o);
    amp /= 2;
  }
  return sum / (2 - 2 * amp);
}

/** Layered noise bunches around 0.5. This spreads it back over 0 to 1, so a threshold cuts off a steady share of the land. */
const spread = (v: number, gain: number): number => Math.min(1, Math.max(0, 0.5 + (v - 0.5) * gain));

/** Ground level at a place: flat under the island's rim, then low rolling hills and dips. */
function relief(t: Traits, x: number, z: number): number {
  const open = ease(9, 22, Math.hypot(x, z));
  if (open === 0) return HOME_Y;
  return HOME_Y + (FIELD_Y - HOME_Y + t.relief * (2 * layered(t.keys[0], x / t.hill, z / t.hill, 2) - 1)) * open;
}

/** Ground level at any place of the garden grown from `seed`, world y. Smooth, and the same for every plot that covers the place, so the land is one surface. */
export function groundAt(seed: number, x: number, z: number): number {
  return relief(traits(seed), x, z);
}

interface Country {
  /** How wooded, wet and stony the place is, about 0 to 1. */
  wood: number;
  wet: number;
  rock: number;
  /** Old growth near 1, young thicket near 0. */
  age: number;
  /** Which tree leads the stand here. */
  stand: number;
  /** Above DRIFT the place lies in a drift of flowers. */
  bloom: number;
  /** Which flower the drifts around here are. */
  kin: number;
}

function countryAt(t: Traits, x: number, z: number): Country {
  const s = t.region;
  const far = Math.hypot(x, z);
  // A lean toward woods on one side of the island and open land on the other, so even a young garden has both in reach.
  const grove = 0.22 * Math.cos(Math.atan2(x, z) - t.grove) * ease(7, 13, far) * (1 - ease(30, 46, far));
  // Drifts are long one way and narrow the other, and a slow bend keeps them from running straight.
  const du = (x * t.driftCos + z * t.driftSin) / 15;
  const dv = (z * t.driftCos - x * t.driftSin) / 4.2;
  const bend = noise(t.keys[8], du * 0.7, dv * 0.3) - 0.5;
  return {
    wood: spread(layered(t.keys[1], x / s, z / s, 3), 2.4) + t.bias[0] + grove,
    wet: spread(layered(t.keys[2], x / (s * 1.4), z / (s * 1.4), 2), 2.2) + t.bias[1],
    rock: spread(layered(t.keys[3], x / (s * 0.8), z / (s * 0.8), 2), 2.2) + t.bias[2],
    age: noise(t.keys[4], x / (s * 0.5), z / (s * 0.5)),
    stand: noise(t.keys[5], x / (s * 0.9), z / (s * 0.9)),
    bloom: noise(t.keys[6], du + bend * 0.5, dv + bend * 1.8),
    // Kinds change from one drift to the next: the field follows the drifts' own grain, a little wider than a drift.
    kin: spread(noise(t.keys[7], du * 0.8 + 31, dv * 0.5 + 17), 1.25),
  };
}

/** How far the landmass reaches from the tree toward (x, z). The rings are six-sided, so the middle of a side is nearer than a corner: 0.87 of worldRadius. */
export function worldReach(seed: number, points: number, x: number, z: number): number {
  const t = traits(seed);
  const sixth = TAU / 6;
  // Angle away from the nearest corner's direction. One corner lies along the lattice's first axis, which the seed turns.
  const a = Math.atan2(z, x) - Math.atan2(t.sin, t.cos);
  const off = (((a % sixth) + sixth) % sixth) - sixth / 2;
  return (worldRadius(points) * Math.cos(sixth / 2)) / Math.cos(off);
}

// ---- hex spiral: axial (q, r) cells, ring k holds 6k cells ----

const DQ = [1, 1, 0, -1, -1, 0];
const DR = [0, -1, -1, 0, 1, 1];
/** Spiral number of ring k's first cell (the centre cell is 0). */
const ringStart = (k: number): number => 1 + 3 * k * (k - 1);
/** Spiral number of plot 1. */
const BASE = ringStart(FIRST_RING);

function ringOf(j: number): number {
  let k = Math.floor((3 + Math.sqrt(12 * j - 3)) / 6);
  // The float guess can be one off near ring edges; integers stay exact far past 1e9 points.
  while (ringStart(k) > j) k--;
  while (ringStart(k + 1) <= j) k++;
  return k;
}

/** Where ring k starts filling, so each new ring opens at its own seeded place. */
const ringTurn = (t: Traits, k: number): number => hash32(t.ringKey, k) % (6 * k);

function cellOf(t: Traits, index: number): [number, number] {
  const j = BASE + index - 1;
  const k = ringOf(j);
  const p = (j - ringStart(k) + ringTurn(t, k)) % (6 * k);
  const side = Math.floor(p / k);
  const step = p - side * k;
  const q = k * DQ[(side + 4) % 6] + step * DQ[side];
  const r = k * DR[(side + 4) % 6] + step * DR[side];
  return t.mirror ? [q, -q - r] : [q, r];
}

/** Plot index of a lattice cell: 0 inside the island, otherwise the closed-form inverse of cellOf. */
function indexOf(t: Traits, q: number, r0: number): number {
  const r = t.mirror ? -q - r0 : r0;
  const k = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
  if (k < FIRST_RING) return 0;
  let p = -1;
  for (let side = 0; side < 6 && p < 0; side++) {
    const dq = q - k * DQ[(side + 4) % 6];
    const dr = r - k * DR[(side + 4) % 6];
    const step = DQ[side] !== 0 ? dq / DQ[side] : dr / DR[side];
    if (step >= 0 && step < k && dq === step * DQ[side] && dr === step * DR[side]) p = side * k + step;
  }
  const n = 6 * k;
  return ringStart(k) + ((((p - ringTurn(t, k)) % n) + n) % n) - BASE + 1;
}

// ---- plots ----

interface Shape {
  /** How wide the head looks per unit of size: across its face, or its height for a cup or a spire. A plot's flower is sized by this, so every kind looks about as big. */
  span: number;
  /** Head reach per unit of size, from the prototype's petal lengths and tilts. */
  head: number;
  /** Stem height per unit of size, from the prototype's tall / size ratios. */
  tall: number;
  nod: number;
  /** Outward stem curve per unit of height: 0.1 for upright stems, 0.6 for the bell's arch (garden.ts `at`). */
  arch: number;
  /** Reach of the whole built plant per unit of size, leaves and wind included, on top of 0.3 of its height. Measured from built meshes, with a tenth to spare. For culling. */
  wide: number;
}

const SHAPES: Record<Species, Shape> = {
  lily: { span: 2.5, head: 1.4, tall: 3.0, nod: 58, arch: 0.1, wide: 1.5 },
  daisy: { span: 2.6, head: 1.3, tall: 2.4, nod: 53, arch: 0.1, wide: 1.15 },
  tulip: { span: 2.0, head: 0.7, tall: 2.8, nod: 9, arch: 0.1, wide: 1.1 },
  bell: { span: 2.6, head: 0.5, tall: 4.0, nod: 0, arch: 0.6, wide: 2.95 },
  rose: { span: 2.5, head: 1.3, tall: 1.2, nod: 50, arch: 0.1, wide: 1.55 },
  poppy: { span: 2.0, head: 1.0, tall: 1.7, nod: 42, arch: 0.1, wide: 1.35 },
  cosmos: { span: 2.3, head: 1.2, tall: 2.6, nod: 50, arch: 0.1, wide: 1.2 },
  iris: { span: 1.8, head: 0.95, tall: 1.9, nod: 12, arch: 0.1, wide: 1.05 },
  cornflower: { span: 2.2, head: 1.1, tall: 1.6, nod: 40, arch: 0.1, wide: 1.3 },
  foxglove: { span: 2.0, head: 0.75, tall: 1.3, nod: 6, arch: 0.1, wide: 0.8 },
  allium: { span: 1.3, head: 0.7, tall: 2.2, nod: 0, arch: 0.1, wide: 0.85 },
};

interface TreeForm {
  /** Height of a sapling and of an old tree. */
  tall: [number, number];
  /** Crown radius as a share of the height: the least, and how much more a wide one adds. */
  crown: [number, number];
  /** Trunk radius: a fixed part and a part per unit of height. */
  girth: [number, number];
  /** Furthest lean from upright, radians. */
  lean: number;
}

const TREES: Record<TreeKind, TreeForm> = {
  oak: { tall: [0.9, 6.8], crown: [0.34, 0.12], girth: [0.035, 0.034], lean: 0.12 },
  pine: { tall: [1.0, TREE_TALL], crown: [0.17, 0.07], girth: [0.025, 0.028], lean: 0.06 },
  birch: { tall: [1.0, 5.8], crown: [0.17, 0.08], girth: [0.025, 0.016], lean: 0.22 },
  willow: { tall: [1.2, 5.0], crown: [0.42, 0.12], girth: [0.04, 0.042], lean: 0.16 },
  snag: { tall: [1.0, 4.8], crown: [0.16, 0.1], girth: [0.035, 0.032], lean: 0.28 },
};

interface PropForm {
  size: [number, number];
  /** Per unit of size: sideways reach, height, and the room it keeps from its neighbours on the plot. */
  reach: number;
  rise: number;
  foot: number;
}

const PROPS: Record<PropKind, PropForm> = {
  bush: { size: [0.35, 0.95], reach: 1.2, rise: 1.5, foot: 0.5 },
  berry: { size: [0.35, 0.8], reach: 1.2, rise: 1.5, foot: 0.5 },
  fern: { size: [0.35, 0.8], reach: 1.1, rise: 0.9, foot: 0.3 },
  grass: { size: [0.45, 1.2], reach: 1.0, rise: 1.1, foot: 0.25 },
  reed: { size: [1.0, 2.0], reach: 0.7, rise: 1.1, foot: 0.15 },
  mushroom: { size: [0.12, 0.34], reach: 1.4, rise: 1.7, foot: 1 },
  boulder: { size: [0.25, 1.15], reach: 1.25, rise: 1.3, foot: 0.7 },
  stones: { size: [0.3, 0.65], reach: 1.25, rise: 0.6, foot: 0.8 },
  log: { size: [0.6, 1.2], reach: 1.15, rise: 0.6, foot: 0.3 },
  stump: { size: [0.18, 0.4], reach: 1.9, rise: 1.7, foot: 1.2 },
  menhir: { size: [0.55, 1.0], reach: 0.4, rise: 1.05, foot: 0.3 },
};
/** No prop keeps others further off than this, so rocks and bushes can press together as they do outdoors. */
const FOOT_MAX = 0.55;

/** What grows under and between the trees of each kind of country: how many of each to expect on one plot. */
const UNDER: Record<Biome, [PropKind, number][]> = {
  woodland: [["fern", 0.5], ["bush", 0.22], ["mushroom", 0.14], ["berry", 0.07], ["log", 0.06], ["stump", 0.05], ["boulder", 0.05]],
  glade: [["fern", 1.1], ["mushroom", 0.3], ["grass", 0.25], ["stones", 0.16], ["bush", 0.12], ["log", 0.09], ["boulder", 0.06]],
  scrub: [["bush", 0.8], ["grass", 0.45], ["berry", 0.35], ["stones", 0.12], ["fern", 0.1], ["boulder", 0.05], ["stump", 0.04]],
  meadow: [["grass", 0.7], ["bush", 0.07], ["fern", 0.05], ["stones", 0.05], ["boulder", 0.035], ["berry", 0.03]],
  clearing: [["grass", 0.16], ["stones", 0.1], ["boulder", 0.03], ["mushroom", 0.03]],
  rocky: [["boulder", 0.85], ["stones", 0.6], ["grass", 0.25], ["fern", 0.08], ["bush", 0.06], ["stump", 0.03]],
};
/** Grass tufts against a meadow's, the chance of a lone stand of flowers outside any drift, and the rare places each country can hold. */
const TUFT_SHARE: Record<Biome, number> = { woodland: 0.35, glade: 0.6, scrub: 0.7, meadow: 1.15, clearing: 0.55, rocky: 0.3 };
const STANDS: Record<Biome, number> = { woodland: 0.02, glade: 0.05, scrub: 0.05, meadow: 0.09, clearing: 0.04, rocky: 0.03 };
const MARKS: Record<Biome, Landmark[]> = {
  woodland: ["log", "fairy", "giant", "log"],
  glade: ["log", "fairy", "fairy", "stones"],
  scrub: ["giant", "stones", "log", "giant"],
  meadow: ["giant", "stones", "fairy", "giant"],
  clearing: ["stones", "giant", "fairy", "stones"],
  rocky: ["stones", "stones", "giant", "log"],
};
/** One plot in this many holds a landmark, and none stands nearer the tree than MARK_FROM. A giant needs GIANT_FROM to outgrow its neighbours. */
const MARK_ODDS = 46;
const MARK_FROM = 13;
const GIANT_FROM = 38;
/** Bloom above this lies in a drift of flowers. */
const DRIFT = 0.74;

function sampleRing(f: (a: number) => number): number[] {
  return Array.from({ length: OUTLINE_POINTS }, (_, k) => f((k / OUTLINE_POINTS) * TAU));
}
/** Sine and cosine at the outline's sample angles. */
const RING_SIN = sampleRing(Math.sin);
const RING_COS = sampleRing(Math.cos);

/** The prototype island, seed-free so the tree always stands on the same ground. Rim formula copied from garden.ts. */
function island(): Plot {
  const outline = sampleRing((a) => ISLAND_RADIUS * (1 + 0.04 * Math.sin(a * 3 + 1) + 0.025 * Math.sin(a * 7)));
  const radius = Math.max(...outline);
  return { index: 0, x: 0, z: 0, radius, outline, height: 0, tint: 0, biome: "meadow", landmark: null, trees: [], props: [], flowers: [], tufts: 260, reach: radius + BLADE_REACH, top: BLADE };
}

/** The tree that grows at a place of this country, from a roll of 0 to 1. Stands are led by one kind, with others mixed in. */
function treeFor(t: Traits, biome: Biome, c: Country, u: number): TreeKind {
  const lead = t.stands[c.stand < 0.42 ? 0 : c.stand < 0.72 ? 1 : 2];
  const wet = c.wet > 0.55;
  if (biome === "woodland") return u < 0.72 ? lead : u < 0.8 ? (wet ? "willow" : "oak") : u < 0.96 ? t.stands[Math.floor(((u - 0.8) / 0.16) * 3)] : "snag";
  if (biome === "glade") return u < 0.55 ? (wet ? "willow" : "birch") : u < 0.85 ? "birch" : lead;
  if (biome === "scrub") return u < 0.45 ? "birch" : u < 0.72 ? "oak" : u < 0.88 ? "pine" : "snag";
  if (biome === "rocky") return u < 0.55 ? "pine" : u < 0.9 ? "snag" : "birch";
  return u < 0.65 ? "oak" : u < 0.85 ? (wet ? "willow" : "birch") : "pine";
}

/** Plot `index`, or nothing when `wanted` turns its ground down. The ground is drawn first, so a plot nobody wants costs little. */
function build(t: Traits, index: number, wanted?: (x: number, z: number, radius: number) => boolean): Plot | undefined {
  if (index === 0) return island();
  const rand = rng(hash32(t.seed, index));
  const [q, r] = cellOf(t, index);
  const lx = SPACING * (q + r / 2);
  const lz = ROW * r;
  // The cell's own middle. What grows here is placed around it, not around the nudged ground, so two plots' things keep apart.
  const cx = lx * t.cos - lz * t.sin;
  const cz = lx * t.sin + lz * t.cos;
  const first = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) === FIRST_RING;
  const ja = rand() * TAU;
  // The ring by the island keeps close to its cells, so its stretched sides still meet under the rim.
  const jm = (first ? JITTER_FIRST : JITTER) * Math.sqrt(rand());
  const x = cx + jm * Math.sin(ja);
  const z = cz + jm * Math.cos(ja);

  // Three low harmonics give a blob, never a star. Its nearest edge still covers the plot's whole cell, so the land has no holes.
  const [a2, a3, a5] = [0.09 * rand(), 0.06 * rand(), 0.035 * rand()];
  const [p2, p3, p5] = [rand() * TAU, rand() * TAU, rand() * TAU];
  const base = ((CELL + jm + 0.04) / (1 - a2 - a3 - a5)) * (1 + (SIZE_MAX - 1) * rand() ** 2);
  // sin(h * a + p) from the tables of sin and cos at the outline's own angles: this runs for every plot of every tile looked up.
  const [s2, c2, s3, c3, s5, c5] = [a2 * Math.cos(p2), a2 * Math.sin(p2), a3 * Math.cos(p3), a3 * Math.sin(p3), a5 * Math.cos(p5), a5 * Math.sin(p5)];
  const outline = new Array<number>(OUTLINE_POINTS);
  for (let k = 0; k < OUTLINE_POINTS; k++) {
    const k2 = (2 * k) % OUTLINE_POINTS;
    const k3 = (3 * k) % OUTLINE_POINTS;
    const k5 = (5 * k) % OUTLINE_POINTS;
    outline[k] = base * (1 + s2 * RING_SIN[k2] + c2 * RING_COS[k2] + s3 * RING_SIN[k3] + c3 * RING_COS[k3] + s5 * RING_SIN[k5] + c5 * RING_COS[k5]);
  }
  if (first) {
    const from = Math.hypot(x, z);
    outline.forEach((edge, k) => {
      // Samples within 60 degrees of the way to the tree reach as far as the one that points straight at it. That wide an arc meets its neighbours' under the rim.
      const toward = -(x * RING_SIN[k] + z * RING_COS[k]) / from;
      if (toward > 0.5) outline[k] = Math.max(edge, from - TUCK);
    });
  }

  let radius = 0;
  for (let k = 0; k < OUTLINE_POINTS; k++) radius = Math.max(radius, outline[k]);
  if (wanted && !wanted(x, z, radius)) return undefined;

  const far = Math.hypot(cx, cz);
  const c = countryAt(t, cx, cz);
  // A little noise on the borders, so regions fray into each other instead of meeting on a line.
  const fray = (rand() - 0.5) * 0.09;
  const wood = c.wood + fray;
  const biome: Biome = c.rock + fray > 0.87 ? "rocky" : wood > 0.6 ? "woodland" : wood > 0.4 ? (c.wet > 0.52 ? "glade" : "scrub") : wood > 0.2 ? "meadow" : "clearing";
  const tint = Math.max(-1, Math.min(1, (0.5 - c.wet) * 2.4 + (rand() - 0.5) * 0.5));
  const tufts = Math.round(TUFTS * TUFT_SHARE[biome] * (0.6 + 0.8 * rand()));

  const trees: TreeSpec[] = [];
  const props: PropSpec[] = [];
  const flowers: FlowerSpec[] = [];
  /** x, z and foot of everything placed so far. */
  const taken: number[] = [];
  /** A free spot for something with this foot, or nothing after a few tries. It stays `keep` inside the plot's disc, and nothing may reach over the island. */
  const place = (foot: number, reach: number, keep = foot): [number, number] | undefined => {
    for (let tries = 0; tries < 6 && keep < CORE; tries++) {
      const a = rand() * TAU;
      const d = (CORE - keep) * Math.sqrt(rand());
      const px = cx + d * Math.sin(a);
      const pz = cz + d * Math.cos(a);
      if (Math.hypot(px, pz) - reach <= ISLAND_RADIUS + 0.02) continue;
      let free = true;
      for (let k = 0; k < taken.length && free; k += 3) free = Math.hypot(px - taken[k], pz - taken[k + 1]) >= foot + taken[k + 2];
      if (!free) continue;
      taken.push(px, pz, foot);
      return [px, pz];
    }
    return undefined;
  };
  const addTree = (kind: TreeKind, height: number, at?: [number, number]): void => {
    const k = TREES[kind];
    const girth = (k.girth[0] + k.girth[1] * height) * (0.85 + 0.4 * rand());
    // Most trees stand nearly straight; a few lean hard.
    const lean = k.lean * rand() ** 2;
    const drift = height * Math.sin(lean) + 0.0015 * height * height + 0.05;
    const crown = Math.min(height * (k.crown[0] + k.crown[1] * rand()), TREE_REACH - drift);
    const yaw = rand() * TAU;
    const hue = t.leaf + (rand() - 0.5) * 30;
    const variant = Math.floor(rand() * 256);
    const foot = Math.min(CORE - 0.02, girth * 2.2 + 0.08);
    const spot = at ?? place(foot, crown + drift);
    if (!spot) return;
    if (at) taken.push(at[0], at[1], foot);
    trees.push({ kind, x: spot[0], y: relief(t, spot[0], spot[1]) - SINK, z: spot[1], height, crown, girth, yaw, lean, hue, variant, reach: crown + drift });
  };
  const addProp = (kind: PropKind, size: number, at?: [number, number], yaw = rand() * TAU, variant = Math.floor(rand() * 256)): void => {
    const k = PROPS[kind];
    const reach = size * k.reach + 0.06;
    const foot = Math.min(FOOT_MAX, size * k.foot);
    const spot = at ?? place(foot, reach);
    if (!spot) return;
    if (at) taken.push(at[0], at[1], foot);
    props.push({ kind, x: spot[0], y: relief(t, spot[0], spot[1]) - SINK, z: spot[1], size, yaw, hue: t.leaf + (rand() - 0.5) * 30, variant, reach, rise: size * k.rise });
  };

  // A scenery tree is no taller than the study tree was when this ground appeared, so the rings by the island stay low and open.
  const tallest = Math.min(TREE_TALL, TREE_SLOPE * far);
  // Small things stay smaller still beside the island's bouquet.
  const grown = 0.6 + 0.4 * ease(7, 16, far);
  let landmark: Landmark | null = far > MARK_FROM && rand() < 1 / MARK_ODDS ? MARKS[biome][Math.floor(rand() * 4)] : null;
  if (landmark === "giant" && far < GIANT_FROM) landmark = "stones";
  if (landmark === "giant") {
    // One old tree with the ground to itself, in whichever of the two long-lived kinds leads here.
    const kind = t.stands[c.stand < 0.42 ? 0 : c.stand < 0.72 ? 1 : 2] === "pine" ? "pine" : "oak";
    addTree(kind, Math.min(TREE_MAX, TREE_SLOPE * far) * (0.92 + 0.08 * rand()), [cx + (rand() - 0.5) * 0.4, cz + (rand() - 0.5) * 0.4]);
  } else if (landmark === "stones" || landmark === "fairy") {
    const stones = landmark === "stones";
    const count = (stones ? 6 : 7) + Math.floor(rand() * (stones ? 4 : 5));
    const ring = stones ? 0.8 + 0.15 * rand() : 0.75 + 0.3 * rand();
    const turn = rand() * TAU;
    const variant = Math.floor(rand() * 256);
    // One stone is missing from every ring, as if it fell long ago.
    const gap = stones ? Math.floor(rand() * count) : -1;
    for (let k = 0; k < count; k++) {
      const a = turn + (k / count) * TAU + (rand() - 0.5) * 0.25;
      const size = stones ? 0.55 + 0.45 * rand() : 0.12 + 0.1 * rand();
      if (k !== gap) addProp(stones ? "menhir" : "mushroom", size, [cx + ring * Math.sin(a), cz + ring * Math.cos(a)], a, variant);
    }
  } else if (landmark === "log") {
    const yaw = rand() * TAU;
    addProp("log", 1.05 + 0.15 * rand(), [cx, cz], yaw, 1 + 2 * Math.floor(rand() * 128));
    // Mushrooms and ferns crowd the old log's sides.
    for (let k = 0; k < 4; k++) {
      const along = (rand() - 0.5) * 1.6;
      const side = (k % 2 ? 1 : -1) * (0.3 + 0.2 * rand());
      const at: [number, number] = [cx + along * Math.sin(yaw) + side * Math.cos(yaw), cz + along * Math.cos(yaw) - side * Math.sin(yaw)];
      if (k < 2) addProp("mushroom", 0.14 + 0.12 * rand(), at);
      else addProp("fern", 0.4 + 0.3 * rand(), at);
    }
  } else {
    const share = biome === "woodland" ? 1 : biome === "glade" ? 0.7 : biome === "scrub" ? 0.75 : 0;
    const lone = biome === "meadow" ? 0.07 : biome === "rocky" ? 0.28 : biome === "clearing" ? 0.012 : 0;
    const density = (share * 2.2 * ease(0.36, 0.8, wood) + lone) * ease(8, 13, far);
    const count = Math.min(3, Math.floor(density) + (rand() < density % 1 ? 1 : 0));
    for (let i = 0; i < count; i++) {
      const kind = treeFor(t, biome, c, rand());
      const k = TREES[kind];
      // Old stands and young thickets come in patches, with every age mixed in.
      const age = Math.min(1, Math.max(0, rand() * 0.85 + c.age * 0.5 - 0.15));
      const hi = Math.min(k.tall[1], tallest);
      const lo = Math.min(k.tall[0], hi * 0.6);
      addTree(kind, lo + (hi - lo) * age ** 1.4);
    }
    for (const [kind, expect] of UNDER[biome]) {
      const n = Math.floor(expect) + (rand() < expect % 1 ? 1 : 0);
      const [min, max] = PROPS[kind].size;
      for (let i = 0; i < n; i++) addProp(kind, (min + (max - min) * rand() ** 1.6) * grown);
    }
    // Reeds mark the wettest ground, whatever else grows there.
    if (c.wet > 0.78 && biome !== "rocky" && biome !== "woodland" && rand() < (c.wet - 0.78) * 4) {
      const n = 1 + Math.floor(rand() * 2.5);
      for (let i = 0; i < n; i++) addProp("reed", (1 + rand()) * grown);
    }
  }

  // Flowers come in drifts of one species, and now and then a lone stand. Most ground has none.
  let blooms = 0;
  let species: Species = "bell";
  let palette = 0;
  const ring = landmark === "stones" || landmark === "fairy";
  if (c.bloom > DRIFT && biome !== "rocky" && !ring) {
    blooms = 2 + Math.floor(((c.bloom - DRIFT) / (1 - DRIFT)) * 3 + rand());
    if (biome === "woodland") blooms = Math.ceil(blooms / 2);
    // Under trees bluebells lead the drifts, with foxgloves close behind; the rest follow the garden's own mix.
    const shade = biome === "woodland" || biome === "glade";
    species = shade && c.kin < 0.5 ? "bell" : shade && c.kin < 0.57 ? "foxglove" : SPECIES[pick(t.weights, c.kin)];
    palette = Math.floor(c.kin * 24);
  } else if (!ring && rand() < STANDS[biome]) {
    blooms = 1 + Math.floor(rand() ** 2 * 3);
    species = SPECIES[pick(t.weights, rand())];
    palette = Math.floor(rand() * 256);
  }
  for (let i = 0; i < blooms; i++) {
    const s = SHAPES[species];
    // Sized by how big the head looks, so a wide-faced lily and a narrow tulip come out alike.
    let scale = ((0.64 + 0.24 * rand()) * t.size) / s.span;
    let tall = scale * s.tall * (0.8 + 0.4 * rand());
    const lean = 0.25 * rand();
    let reach = scale * s.head + tall * (Math.sin(lean) + s.arch);
    if (reach > FLOWER_REACH) {
      // Shrink the whole flower rather than let it sprawl over its neighbours.
      const k = FLOWER_REACH / reach;
      scale *= k;
      tall *= k;
      reach *= k;
    }
    const yaw = rand() * TAU;
    const nod = s.nod + (rand() - 0.5) * 20;
    const hue = t.hue + (rand() - 0.5) * 24;
    const variant = rand() < 0.85 ? palette : Math.floor(rand() * 256);
    // The whole flower stays in the disc, clear of the next plot's. Within a drift only the stems keep apart, so heads crowd together.
    const spot = place(reach * 0.3, reach, reach);
    if (spot) flowers.push({ species, x: spot[0], y: relief(t, spot[0], spot[1]) - SINK, z: spot[1], scale, tall, yaw, lean, nod, hue, variant, reach });
  }

  // Grass grows to the rim and leans out over it.
  let reach = radius + BLADE_REACH;
  let top = GROUND_TOP + BLADE;
  for (const tree of trees) {
    reach = Math.max(reach, Math.hypot(tree.x - x, tree.z - z) + tree.reach);
    top = Math.max(top, tree.y + tree.height);
  }
  for (const prop of props) {
    reach = Math.max(reach, Math.hypot(prop.x - x, prop.z - z) + prop.reach);
    top = Math.max(top, prop.y + prop.rise);
  }
  for (const f of flowers) {
    // A flower's leaves spread wider than the head its `reach` keeps clear of its neighbours.
    reach = Math.max(reach, Math.hypot(f.x - x, f.z - z) + f.scale * SHAPES[f.species].wide + 0.3 * f.tall + 0.06);
    top = Math.max(top, f.y + f.tall + f.scale * HEAD_ROOM);
  }
  return { index, x, z, radius, outline, height: relief(t, x, z), tint, biome, landmark, trees, props, flowers, tufts, reach, top };
}

/** Plot `index` of the garden grown from `seed`. Pure and O(1); depends on nothing but its two arguments. */
export function plotAt(seed: number, index: number): Plot {
  if (!Number.isInteger(index) || index < 0 || index > 0xfffffffe) throw new RangeError(`plot index out of range: ${index}`);
  // Without a filter build always returns a plot.
  return build(traits(seed), index) as Plot;
}

/** Ground edge distance at any angle (same convention as `outline`), linearly between samples. */
export function outlineAt(plot: Plot, angle: number): number {
  const f = ((((angle / TAU) % 1) + 1) % 1) * OUTLINE_POINTS;
  const k = Math.floor(f) % OUTLINE_POINTS;
  const o = plot.outline;
  return o[k] + (o[(k + 1) % OUTLINE_POINTS] - o[k]) * (f - Math.floor(f));
}

/** Every existing plot whose ground circle (centre and `radius`) touches the rect, by index. A tree on a plot can reach further: grow the rect by REACH_MAX to catch those. Walks only the lattice cells under the rect (clipped to the world). */
export function plotsInRect(seed: number, points: number, minX: number, minZ: number, maxX: number, maxZ: number): Plot[] {
  const t = traits(seed);
  const count = plotCount(points);
  const touches = (x: number, z: number, radius: number): boolean => {
    const dx = Math.max(minX - x, 0, x - maxX);
    const dz = Math.max(minZ - z, 0, z - maxZ);
    return dx * dx + dz * dz <= radius * radius;
  };
  const out: Plot[] = [];
  const home = island();
  if (touches(home.x, home.z, home.radius)) out.push(home);
  if (count < 2) return out;

  // Turn the rect, grown by the furthest a plot can spill past its cell, back into the lattice frame.
  // Only the first ring's stretched plots spill further than plain ground, and only around the island.
  const m = (Math.max(minX, -maxX, minZ, -maxZ) < TUCK_FROM + TUCK_MAX ? Math.max(GROUND_MAX, TUCK_MAX) : GROUND_MAX) + JITTER;
  let lx0 = Infinity, lx1 = -Infinity, lz0 = Infinity, lz1 = -Infinity;
  for (const [x, z] of [[minX - m, minZ - m], [maxX + m, minZ - m], [minX - m, maxZ + m], [maxX + m, maxZ + m]]) {
    const lx = x * t.cos + z * t.sin;
    const lz = -x * t.sin + z * t.cos;
    lx0 = Math.min(lx0, lx);
    lx1 = Math.max(lx1, lx);
    lz0 = Math.min(lz0, lz);
    lz1 = Math.max(lz1, lz);
  }
  // Clip to the outermost ring in use, so a huge rect costs no more than the world itself.
  const edge = (ringOf(BASE + count - 2) + 1) * SPACING;
  const r0 = Math.floor(Math.max(lz0, -edge) / ROW);
  const r1 = Math.ceil(Math.min(lz1, edge) / ROW);
  for (let r = r0; r <= r1; r++) {
    const q0 = Math.floor(Math.max(lx0, -edge) / SPACING - r / 2);
    const q1 = Math.ceil(Math.min(lx1, edge) / SPACING - r / 2);
    for (let q = q0; q <= q1; q++) {
      const i = indexOf(t, q, r);
      if (i < 1 || i >= count) continue;
      // A cell whose middle is further from the rect than any ground reaches is passed over before its plot is drawn at all.
      const mx = SPACING * (q + r / 2);
      const mz = ROW * r;
      if (!touches(mx * t.cos - mz * t.sin, mx * t.sin + mz * t.cos, m)) continue;
      const p = build(t, i, touches);
      if (p) out.push(p);
    }
  }
  return out.sort((a, b) => a.index - b.index);
}
