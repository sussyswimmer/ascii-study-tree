// Animals (spec 2.4, decision 41): small 3D creatures built as meshes in parts, and the herd that roams them around the tree.
// Pure: no DOM, no clock of its own (times come in as seconds of motion), no randomness but seeded streams. The same seed, inputs and times always give
// the same animals in the same places.
//
// A creature is a few rigid parts (a body, a head, wings, legs, a tail), each built once from its look in assets/catalog/animals.json. Each frame every
// part gets a pose (a turn and a move) that the rasteriser applies, so motion costs a handful of small transforms, never a rebuild.
//
// An animal's day is a run of legs: turn, move to a spot, rest there (standing, sitting, perched or hovering), then the next. Each leg is drawn from the
// animal's own stream (the garden's seed, its id and the leg's number), and a leg is taken only if every point of its path keeps the rules: on the
// ground it stays on the island, off the trunk's foot and off every plant; in the air it keeps out of the trunk. Where an animal comes to rest is also
// kept clear of the boxes it is told to avoid on screen (branch labels, the newest growth). If one comes to cover it while it rests, it moves off.
//
// Lucky visitors (spec 2.15: the gold hare, the silver fox, the white stag) are animals of the same make, from the looks in
// assets/catalog/visitors.json. One is out at a time (Herd.setVisitor) and takes the first place within the cap. It is larger than the animals that
// live here, gives its own light, stands on a pool of it with motes drifting round, and can come in from the island's edge with a glint.

import animalsFile from "../../assets/catalog/animals.json" with { type: "json" };
import visitorsFile from "../../assets/catalog/visitors.json" with { type: "json" };
import { hash32, rng } from "../world/world.ts";
import { type Camera, sees, type View } from "./camera.ts";
import { BUSH, buildWith, type Kit, type Mesh, SHEET, SOLID } from "./garden.ts";
import { PLANT_REACH } from "./plants.ts";
import { keyOf, type TreeShape } from "./tree.ts";
import { CELL } from "../theme.ts";
import { add, type V3 } from "./vec.ts";

// ---- the catalogue ----

/** How an animal gets about: a snail crawls, a butterfly flutters, a rabbit hops, a bird flies to perches, a cat or fox walks, an owl keeps to perches. */
export type Gait = "crawl" | "flutter" | "hop" | "fly" | "walk" | "perch";

/** How an animal is drawn and moves (animals.json "look"): its gait, its speed in world units a second, the radius it keeps clear on the ground, its colours. */
export interface AnimalLook {
  gait: Gait;
  /**
   * How much larger it is drawn than its parts are built (1 when left out). Its foot, height and ball scale with it. The parts and the rig stay in
   * their built units, so a look can be resized without touching either.
   */
  scale?: number;
  speed: number;
  foot: number;
  colors: Record<string, string[]>;
  /** The rows it spans at least when seen from afar (MIN_ROWS when left out): a lucky visitor is drawn larger than the animals that live here. */
  rows?: number;
  /** Its baked light against the other animals' (1 when left out). */
  bright?: number;
  /**
   * Its own light (0 when left out; a lucky visitor's): this much light on all of it whichever way the lamp stands, its shaded side falling off
   * slowly instead of going dark.
   */
  glow?: number;
  /** The share of its rests on the ground at which it turns side-on or three-quarters to the first camera, so its outline shows (a lucky visitor). */
  side?: number;
}

export interface AnimalEntry {
  id: string;
  name: string;
  hours: number;
  perches?: boolean;
  night?: boolean;
  look: AnimalLook;
}

const FILE = animalsFile as unknown as { maxDefault: number; maxLimit: number; animals: AnimalEntry[] };
/** The catalogue in its own order: snail, butterfly, rabbit, bird, cat, fox, owl. */
export const ANIMALS: readonly AnimalEntry[] = FILE.animals;
/** The on-screen cap: 3 unless the user sets it, from 0 to 5 (spec 2.4). */
export const ANIMALS_MAX_DEFAULT = FILE.maxDefault;
export const ANIMALS_MAX_LIMIT = FILE.maxLimit;

/** A lucky visitor as it is drawn (assets/catalog/visitors.json): what it is to the store is state/visitor-rules.ts. */
export interface VisitorAnimal {
  id: string;
  name: string;
  look: AnimalLook;
}
/** The lucky visitors in the catalogue's order, the strongest last: gold hare, silver fox, white stag. */
export const VISITORS: readonly VisitorAnimal[] = (visitorsFile as unknown as { visitors: VisitorAnimal[] }).visitors;
const VISITOR_BY_ID = new Map(VISITORS.map((v) => [v.id, v]));

/** Anything the herd can show: an animal that lives here, or a visitor. */
type Creature = Pick<AnimalEntry, "id" | "look">;
const BY_ID = new Map<string, Creature>([...ANIMALS, ...VISITORS].map((a) => [a.id, a]));
/** The number an animal is cut out by (Mesh.halo), one each: the seven animals 1 to 7, the visitors 8 to 10. */
const HALO = new Map([...ANIMALS, ...VISITORS].map((a, i) => [a.id, i + 1]));

/**
 * Which animals are out: of the unlocked ones (unknown ids ignored, the owl only at night), at most `cap`, chosen by a hash of the garden's seed and the
 * animal's id, so the same garden always shows the same ones. Returned in the catalogue's order.
 */
export function chooseAnimals(unlocked: readonly string[], cap: number, night: boolean, seed: number): AnimalEntry[] {
  const n = Math.max(0, Math.min(ANIMALS_MAX_LIMIT, Math.floor(cap)));
  const want = new Set(unlocked);
  const open = ANIMALS.filter((a) => want.has(a.id) && (night || !a.night));
  const rank = (a: AnimalEntry): number => hash32(seed >>> 0, keyOf(a.id));
  const kept = new Set([...open].sort((a, b) => rank(a) - rank(b)).slice(0, n));
  return open.filter((a) => kept.has(a));
}

// ---- small affine maps: a turn (3 x 3, rows) and a move, 12 numbers as the rasteriser reads them ----

export type Mat = Float64Array;
const ident = (): Mat => Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0);
const rotX = (a: number): Mat => { const c = Math.cos(a), s = Math.sin(a); return Float64Array.of(1, 0, 0, 0, c, -s, 0, s, c, 0, 0, 0); };
const rotY = (a: number): Mat => { const c = Math.cos(a), s = Math.sin(a); return Float64Array.of(c, 0, s, 0, 1, 0, -s, 0, c, 0, 0, 0); };
const rotZ = (a: number): Mat => { const c = Math.cos(a), s = Math.sin(a); return Float64Array.of(c, -s, 0, s, c, 0, 0, 0, 1, 0, 0, 0); };
/** a after b: b is applied first. */
function mul(a: Mat, b: Mat): Mat {
  const o = new Float64Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    o[9 + r] = a[r * 3] * b[9] + a[r * 3 + 1] * b[10] + a[r * 3 + 2] * b[11] + a[9 + r];
  }
  return o;
}
const chain = (...ms: Mat[]): Mat => ms.reduce((acc, m) => mul(acc, m), ident());
const moveBy = (x: number, y: number, z: number): Mat => Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z);
const scaleBy = (s: number): Mat => Float64Array.of(s, 0, 0, 0, s, 0, 0, 0, s, 0, 0, 0);
/** A turn about a pivot. */
const about = (p: V3, r: Mat): Mat => chain(moveBy(p[0], p[1], p[2]), r, moveBy(-p[0], -p[1], -p[2]));
const apply = (m: Mat, v: V3): V3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + m[9], m[3] * v[0] + m[4] * v[1] + m[5] * v[2] + m[10], m[6] * v[0] + m[7] * v[1] + m[8] * v[2] + m[11]];

// ---- the creatures, in parts. Local frame: +z is forward, +y up, the ground under the animal at y = 0 ----

/** Parts grow in with the garden's opening, late, once the ground is there. */
const BIRTH = 0.8;
const SPAN = 0.14;

/** What a part's builder is handed: the kit, the animal's colour ramps by name, and its seeded stream. */
interface Paint {
  k: Kit;
  ramp: (name: string) => number;
}

/** An ellipsoid with radii r, turned by `turn`, lit from above: its tone rises toward the top. `look` may restyle it. */
function blob(p: Paint, c: V3, r: V3, tones: number, turn: Mat = ident(), look?: (x: number, y: number, z: number) => [number, number], nu = 5, nv = 10, kind = SOLID): void {
  const ex = apply(turn, [1, 0, 0]);
  const ey = apply(turn, [0, 1, 0]);
  const ez = apply(turn, [0, 0, 1]);
  const unit = (u: number, v: number): V3 => {
    const th = u * Math.PI;
    const ph = v * Math.PI;
    return [Math.sin(th) * Math.sin(ph), Math.cos(th), Math.sin(th) * Math.cos(ph)];
  };
  p.k.sheet(
    (u, v) => {
      const q = unit(u, v);
      return add(add(add(c, ex, r[0] * q[0]), ey, r[1] * q[1]), ez, r[2] * q[2]);
    },
    nu,
    nv,
    tones,
    (u, v) => {
      const q = unit(u, v);
      return look ? look(q[0], q[1], q[2]) : [0.3 + 0.55 * (0.5 + 0.5 * q[1]), 0.75 + 0.3 * (0.5 + 0.5 * q[1])];
    },
    { origin: c, birth: BIRTH, span: SPAN, sway: 0, kind, closed: true },
  );
}

/** A cone from its tip down its axis to a round base: an ear, a beak, a snout. */
function cone(p: Paint, tip: V3, axis: V3, h: number, r: number, tones: number, side: V3 = [1, 0, 0]): void {
  // axis points from the base to the tip. side and axis and their cross make a right-handed frame, so the faces look outward.
  const ey = axis;
  const ez: V3 = [side[1] * ey[2] - side[2] * ey[1], side[2] * ey[0] - side[0] * ey[2], side[0] * ey[1] - side[1] * ey[0]];
  p.k.sheet(
    (u, v) => {
      const ph = v * Math.PI;
      return add(add(add(tip, ey, -h * u), side, r * u * Math.sin(ph)), ez, r * u * Math.cos(ph));
    },
    3,
    8,
    tones,
    (u) => [0.75 - 0.4 * u, 1.0 - 0.15 * u],
    { origin: tip, birth: BIRTH, span: SPAN, sway: 0, kind: SOLID, closed: true },
  );
}

/** A tube along points: a leg, a tail, a stalk. */
function limb(p: Paint, pts: V3[], r0: number, r1: number, tones: number): void {
  const nodes = pts.map((q, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(d[0], d[1], d[2]) || 1;
    return { p: q, t: [d[0] / l, d[1] / l, d[2] / l] as V3, r: r0 + ((r1 - r0) * i) / Math.max(1, pts.length - 1), birth: BIRTH, sway: 0 };
  });
  p.k.tube(nodes, tones, { span: SPAN, sides: 5, origin: pts[0] });
}

/**
 * A flat wing from its root: `along` runs to its tip, `across` its breadth, the outline rounded. Lit on both faces. `rootWide` is the share of its
 * breadth it keeps where it meets the body (a bird's wing comes to a point there; a butterfly's does not, or it would hang loose of its body).
 */
function wing(p: Paint, root: V3, along: V3, across: V3, len: number, wide: number, tones: number, look: (u: number, v: number) => [number, number], round = 0.7, rootWide = 0): void {
  p.k.sheet(
    (u, v) => {
      const w = len * wide * Math.max(rootWide * (1 - u), Math.sin(Math.PI * Math.min(1, u) ** round) ** 0.8);
      return add(add(root, along, len * u), across, w * v);
    },
    4,
    4,
    tones,
    look,
    { origin: root, birth: BIRTH, span: SPAN, sway: 0, kind: SHEET },
  );
}

/** An eye or a nose: a small bead. */
const bead = (p: Paint, c: V3, r: number, tones: number): void => p.k.bead(c, r, tones, c, BIRTH + 0.05, 0);

interface PartSpec {
  name: string;
  pivot: V3;
  build: (p: Paint) => void;
  /**
   * Not of its body but round it (a lucky visitor's): light pooled on the ground under it, or motes in the air about it. It follows where the animal
   * stands and how it is turned, never its hops, its sitting or its size as measured (tallOf, sizeOf).
   */
  aura?: "ground" | "air";
}

// An animal is small on screen: close up a rabbit is about ten glyphs long, and from the first camera half that. So each is built like a toy, not a
// study: a big head, a round body wide enough to show from the front and the back, thick legs, and the two or three marks that name it (a rabbit's
// ears and scut, a fox's brush and white bib, a robin's breast, an owl's face) made large and in a colour of their own.

const SNAIL: PartSpec[] = [
  {
    name: "body",
    pivot: [0, 0, 0],
    build: (p) => {
      const body = p.ramp("body");
      // A long low foot, rising at the front into the head.
      blob(p, [0, 0.03, -0.005], [0.046, 0.03, 0.13], body);
      blob(p, [0, 0.068, 0.1], [0.036, 0.046, 0.042], body, rotX(0.5));
      // The shell: a ball on its side, wider than the foot, with a spiral band wound into its tones.
      blob(p, [0, 0.122, -0.035], [0.068, 0.098, 0.1], p.ramp("shell"), ident(), (_x, y, z) => {
        const a = Math.atan2(y, z) / (Math.PI * 2);
        const rho = Math.hypot(y, z);
        const band = ((a + 2.3 * rho) % 1 + 1) % 1;
        // The band is a hard stripe, dark on gold, so the coil shows from the far view.
        return [band < 0.38 ? 0.08 : 0.55 + 0.4 * band, 0.8 + 0.35 * (0.5 + 0.5 * y)];
      }, 6, 12);
    },
  },
  {
    name: "stalks",
    pivot: [0, 0.09, 0.11],
    build: (p) => {
      const body = p.ramp("body");
      const eye = p.ramp("eye");
      for (const s of [1, -1]) {
        limb(p, [[0.014 * s, 0.09, 0.11], [0.03 * s, 0.17, 0.145]], 0.012, 0.01, body);
        bead(p, [0.03 * s, 0.176, 0.147], 0.017, eye);
      }
    },
  },
];

/** Butterfly wing tones: a bright field, a pale spot near the tip, and a thin dark edge. */
const butterflyLook = (u: number, v: number): [number, number] => {
  const edge = u > 0.88 || Math.abs(v) > 0.9;
  const spot = u > 0.5 && u < 0.74 && Math.abs(v) < 0.45;
  return [edge ? 0.05 : spot ? 1 : 0.4 + 0.45 * u, edge ? 0.75 : 1.3];
};
const BUTTERFLY_Y = 0.05;
const butterflyWing = (s: number) => (p: Paint): void => {
  const field = p.ramp("wing");
  const y = BUTTERFLY_Y;
  const n = (x: number, z: number): V3 => { const l = Math.hypot(x, z); return [(x / l) * s, 0, z / l]; };
  // A long fore wing swept forward and a round hind wing swept back, with a notch between them: the bow a butterfly makes, not a block. Both are
  // broad where they meet the body, so with the wings held up it is one creature from the front, not two loose tips.
  wing(p, [0.008 * s, y, 0.02], n(1, 0.8), n(-0.8, 1), 0.15, 0.46, field, butterflyLook, 0.55, 0.45);
  wing(p, [0.008 * s, y, -0.016], n(1, -1), n(1, 1), 0.105, 0.56, field, butterflyLook, 0.8, 0.5);
};
const BUTTERFLY: PartSpec[] = [
  { name: "body", pivot: [0, BUTTERFLY_Y, 0], build: (p) => blob(p, [0, BUTTERFLY_Y, 0], [0.021, 0.021, 0.078], p.ramp("body"), ident(), (_x, y) => [0.6 + 0.4 * y, 1.2], 4, 6) },
  { name: "wingR", pivot: [0, BUTTERFLY_Y, 0], build: butterflyWing(1) },
  { name: "wingL", pivot: [0, BUTTERFLY_Y, 0], build: butterflyWing(-1) },
];

const RABBIT: PartSpec[] = [
  {
    name: "body",
    pivot: [0, 0, 0],
    build: (p) => {
      const fur = p.ramp("fur");
      const belly = p.ramp("belly");
      // A round haunch behind and a smaller chest in front: the loaf a rabbit sits in.
      blob(p, [0, 0.105, -0.055], [0.092, 0.095, 0.1], fur);
      blob(p, [0, 0.115, 0.03], [0.078, 0.082, 0.085], fur, rotX(-0.3));
      blob(p, [0, 0.085, 0.075], [0.056, 0.06, 0.045], belly);
      // Long hind feet, small front paws, and a white scut big enough to show from behind.
      for (const s of [1, -1]) {
        blob(p, [0.062 * s, 0.022, -0.03], [0.028, 0.022, 0.075], fur, ident(), undefined, 4, 6);
        blob(p, [0.036 * s, 0.03, 0.1], [0.02, 0.035, 0.024], belly, ident(), undefined, 4, 6);
      }
      blob(p, [0, 0.12, -0.16], [0.05, 0.05, 0.04], belly, ident(), (_x, y) => [0.75 + 0.25 * y, 1.15], 4, 6);
    },
  },
  {
    name: "head",
    pivot: [0, 0.17, 0.08],
    build: (p) => {
      const fur = p.ramp("fur");
      const ear = p.ramp("ear");
      blob(p, [0, 0.21, 0.12], [0.066, 0.064, 0.074], fur, rotX(0.25));
      blob(p, [0, 0.19, 0.17], [0.04, 0.032, 0.03], p.ramp("belly"), ident(), undefined, 4, 6);
      for (const s of [1, -1]) {
        // Tall ears, set apart and turned a little outward, pink inside.
        const turn = chain(rotZ(-0.24 * s), rotX(-0.2));
        blob(p, [0.036 * s, 0.315, 0.09], [0.026, 0.09, 0.034], fur, turn, undefined, 5, 8);
        blob(p, [0.037 * s, 0.315, 0.108], [0.016, 0.07, 0.018], ear, turn, undefined, 4, 6);
        bead(p, [0.054 * s, 0.228, 0.155], 0.014, p.ramp("eye"));
      }
      bead(p, [0, 0.2, 0.2], 0.012, ear);
    },
  },
];

/** Bird and owl wings: barred feathers, darker at the tips. */
const featherLook = (u: number, v: number): [number, number] => [0.15 + 0.6 * (1 - u) + (Math.abs(Math.sin(u * 9)) > 0.8 ? 0.15 : 0) + 0.05 * v, 0.8 + 0.25 * (1 - u)];
const birdWing = (s: number, root: V3, len: number, name: string) => (p: Paint): void =>
  wing(p, [root[0] * s, root[1], root[2]], [s, 0, 0], [0, 0, 1], len, 0.38, p.ramp(name), featherLook, 0.5);

const BIRD: PartSpec[] = [
  {
    name: "body",
    pivot: [0, 0, 0],
    build: (p) => {
      const back = p.ramp("back");
      // A round red bird: a dark red back, and a breast that takes the whole front, bright above and pale under the tail.
      blob(p, [0, 0.075, -0.005], [0.054, 0.052, 0.072], back, rotX(-0.3));
      blob(p, [0, 0.066, 0.028], [0.05, 0.05, 0.046], p.ramp("breast"), ident(), (_x, y, z) => [0.35 + 0.45 * (0.5 + 0.5 * y) + 0.2 * z, 0.9 + 0.25 * (0.5 + 0.5 * y)]);
      blob(p, [0, 0.045, -0.03], [0.036, 0.03, 0.04], p.ramp("vent"), ident(), undefined, 4, 6);
      // A long tail, cocked up behind.
      wing(p, [0, 0.08, -0.055], [0, 0.42, -0.91], [1, 0, 0], 0.1, 0.3, back, featherLook, 0.9);
      // Little legs.
      for (const s of [1, -1]) limb(p, [[0.018 * s, 0.035, 0.0], [0.018 * s, 0.0, 0.01]], 0.007, 0.006, p.ramp("beak"));
    },
  },
  {
    name: "head",
    pivot: [0, 0.105, 0.035],
    build: (p) => {
      blob(p, [0, 0.128, 0.05], [0.042, 0.04, 0.042], p.ramp("back"));
      // A pointed crest swept back, and a black mask round the beak: red all over, it is named by those two.
      cone(p, [0, 0.15, 0.03], [0, 0.78, -0.62], 0.085, 0.03, p.ramp("breast"));
      blob(p, [0, 0.118, 0.074], [0.034, 0.024, 0.024], p.ramp("mask"));
      cone(p, [0, 0.122, 0.128], [0, 0, 1], 0.042, 0.015, p.ramp("beak"));
      for (const s of [1, -1]) bead(p, [0.032 * s, 0.138, 0.07], 0.01, p.ramp("eye"));
    },
  },
  { name: "wingR", pivot: [0.042, 0.09, 0.02], build: birdWing(1, [0.042, 0.09, 0.02], 0.12, "back") },
  { name: "wingL", pivot: [-0.042, 0.09, 0.02], build: birdWing(-1, [0.042, 0.09, 0.02], 0.12, "back") },
];

/** A four-footed walker's legs, each a part that swings from its top: the leg in one ramp and, when named, the foot and shin in another (a sock). */
function legs(hipY: number, x: number, front: number, back: number, r: number, name: string, sock = name, hoof = sock): PartSpec[] {
  const at: [string, number, number][] = [["legFR", x, front], ["legFL", -x, front], ["legBR", x, back], ["legBL", -x, back]];
  return at.map(([n, lx, lz]) => ({
    name: n,
    pivot: [lx, hipY, lz] as V3,
    build: (p: Paint) => {
      limb(p, [[lx, hipY, lz], [lx, hipY * 0.5, lz + 0.005]], r * 1.15, r, p.ramp(name));
      limb(p, [[lx, hipY * 0.5, lz + 0.005], [lx, 0.012, lz + 0.01]], r, r * 0.9, p.ramp(sock));
      blob(p, [lx, 0.014, lz + 0.022], [r * 1.15, r * 0.7, r * 1.6], p.ramp(hoof), ident(), undefined, 3, 6);
    },
  }));
}

const CAT: PartSpec[] = [
  {
    name: "body",
    pivot: [0, 0, 0],
    build: (p) => {
      const fur = p.ramp("fur");
      // Tabby stripes run round the body.
      blob(p, [0, 0.19, 0], [0.086, 0.08, 0.165], fur, ident(), (_x, y, z) => [0.35 + 0.45 * (0.5 + 0.5 * y) + (Math.sin(z * 12) > 0.5 ? -0.3 : 0), 0.8 + 0.3 * (0.5 + 0.5 * y)], 6, 12);
      // A white bib down the chest.
      blob(p, [0, 0.17, 0.11], [0.066, 0.07, 0.055], p.ramp("belly"), ident(), (_x, y) => [0.6 + 0.4 * (0.5 + 0.5 * y), 1.1]);
    },
  },
  {
    name: "head",
    pivot: [0, 0.25, 0.14],
    build: (p) => {
      const fur = p.ramp("fur");
      // A wide round head, white round the muzzle, with large pointed ears set well apart.
      blob(p, [0, 0.295, 0.2], [0.082, 0.068, 0.066], fur);
      blob(p, [0, 0.272, 0.25], [0.044, 0.03, 0.024], p.ramp("belly"), ident(), (_x, y) => [0.7 + 0.3 * y, 1.15]);
      bead(p, [0, 0.283, 0.274], 0.009, p.ramp("ear"));
      for (const s of [1, -1]) {
        cone(p, [0.066 * s, 0.415, 0.19], [0.32 * s, 0.947, 0], 0.095, 0.04, fur);
        cone(p, [0.064 * s, 0.4, 0.2], [0.32 * s, 0.947, 0], 0.06, 0.022, p.ramp("ear"));
        bead(p, [0.036 * s, 0.306, 0.256], 0.015, p.ramp("eye"));
      }
    },
  },
  {
    name: "tail",
    pivot: [0, 0.21, -0.155],
    // Held straight up with a hook at its tip, as a cat walking toward you carries it.
    build: (p) => limb(p, [[0, 0.21, -0.155], [0, 0.26, -0.235], [0, 0.35, -0.27], [0, 0.43, -0.265], [0.015, 0.47, -0.235]], 0.026, 0.02, p.ramp("fur")),
  },
  ...legs(0.17, 0.048, 0.11, -0.11, 0.024, "fur", "belly"),
];

const FOX: PartSpec[] = [
  {
    name: "body",
    pivot: [0, 0, 0],
    build: (p) => {
      blob(p, [0, 0.235, 0], [0.09, 0.085, 0.195], p.ramp("fur"), ident(), undefined, 6, 12);
      // The white runs from the throat down the chest and under the belly.
      blob(p, [0, 0.2, 0.13], [0.072, 0.078, 0.075], p.ramp("belly"), ident(), (_x, y) => [0.6 + 0.4 * (0.5 + 0.5 * y), 1.1]);
      blob(p, [0, 0.175, 0], [0.06, 0.04, 0.15], p.ramp("belly"), ident(), undefined, 4, 8);
    },
  },
  {
    name: "head",
    pivot: [0, 0.3, 0.17],
    build: (p) => {
      const fur = p.ramp("fur");
      const belly = p.ramp("belly");
      // A wide wedge of a head: white cheeks, a long snout with a black nose, and tall ears tipped black.
      blob(p, [0, 0.34, 0.235], [0.082, 0.066, 0.07], fur);
      blob(p, [0, 0.312, 0.262], [0.075, 0.038, 0.05], belly, ident(), (_x, y) => [0.65 + 0.35 * y, 1.1]);
      cone(p, [0, 0.31, 0.39], [0, -0.1, 0.995], 0.12, 0.04, fur);
      cone(p, [0, 0.298, 0.385], [0, -0.1, 0.995], 0.11, 0.03, belly);
      bead(p, [0, 0.314, 0.394], 0.016, p.ramp("sock"));
      for (const s of [1, -1]) {
        cone(p, [0.066 * s, 0.5, 0.215], [0.28 * s, 0.96, 0], 0.115, 0.044, fur);
        cone(p, [0.066 * s, 0.5, 0.217], [0.28 * s, 0.96, 0], 0.045, 0.019, p.ramp("sock"));
        bead(p, [0.04 * s, 0.356, 0.293], 0.013, p.ramp("eye"));
      }
    },
  },
  {
    name: "tail",
    pivot: [0, 0.24, -0.185],
    build: (p) => {
      // The brush: as thick as the body, with a white tip a third of its length.
      // Carried up behind, not trailing: the fox is shorter for it, so from afar it is drawn larger, and the white tip stands clear of the grass.
      blob(p, [0, 0.3, -0.33], [0.078, 0.075, 0.16], p.ramp("fur"), rotX(0.55), undefined, 5, 10);
      blob(p, [0, 0.385, -0.455], [0.066, 0.064, 0.08], p.ramp("belly"), rotX(0.55), (_x, y) => [0.7 + 0.3 * y, 1.2], 4, 8);
    },
  },
  ...legs(0.2, 0.052, 0.13, -0.13, 0.024, "fur", "sock"),
];

const OWL: PartSpec[] = [
  {
    name: "body",
    pivot: [0, 0, 0],
    build: (p) => {
      blob(p, [0, 0.13, 0], [0.1, 0.125, 0.09], p.ramp("plumage"));
      // A pale breast, barred.
      blob(p, [0, 0.115, 0.03], [0.078, 0.095, 0.07], p.ramp("face"), ident(), (_x, y) => [0.35 + 0.4 * (0.5 + 0.5 * y) + (Math.sin(y * 16) > 0.3 ? -0.22 : 0), 0.9], 6, 10);
      for (const s of [1, -1]) cone(p, [0.03 * s, 0.0, 0.06], [0, -1, 0.3], 0.022, 0.018, p.ramp("beak"));
    },
  },
  {
    name: "head",
    pivot: [0, 0.22, 0],
    build: (p) => {
      const plumage = p.ramp("plumage");
      // A head as wide as the body, a pale face disc across the whole front of it, two great eyes and ear tufts.
      blob(p, [0, 0.28, 0], [0.098, 0.08, 0.08], plumage);
      blob(p, [0, 0.275, 0.05], [0.086, 0.066, 0.034], p.ramp("face"), ident(), (_x, y) => [0.6 + 0.4 * (0.5 + 0.5 * y), 1.1]);
      for (const s of [1, -1]) {
        bead(p, [0.038 * s, 0.288, 0.078], 0.027, p.ramp("eye"));
        bead(p, [0.038 * s, 0.288, 0.1], 0.011, p.ramp("pupil"));
        cone(p, [0.075 * s, 0.4, 0.0], [0.4 * s, 0.917, 0], 0.075, 0.03, plumage);
      }
      cone(p, [0, 0.248, 0.105], [0, -0.5, 0.87], 0.034, 0.014, p.ramp("beak"));
    },
  },
  { name: "wingR", pivot: [0.085, 0.2, -0.005], build: birdWing(1, [0.085, 0.2, -0.005], 0.21, "plumage") },
  { name: "wingL", pivot: [-0.085, 0.2, -0.005], build: birdWing(-1, [0.085, 0.2, -0.005], 0.21, "plumage") },
];

// ---- lucky visitors (spec 2.15) ----
//
// Each has to be known at a glance from the first camera, told from the rabbit and the fox that live here, and seen to be no ordinary animal. So each
// is larger, in one colour nothing else in the garden wears (gold, ice silver, white under gold antlers), with its mark made larger still (the hare's
// ears, as long as the rest of it; the fox's brush, held high; the stag's crown), and each brings its own light: a pool of it on the turf under its
// feet and a few motes that drift round it.

/** Light pooled on the turf under a visitor: a low disc, bright in the middle and dim at its rim. Lit from both sides, so it never falls dark. */
const pool = (R: number): PartSpec => ({
  name: "pool",
  pivot: [0, 0, 0],
  aura: "ground",
  build: (p) =>
    p.k.sheet((u, v) => [R * u * Math.sin(v * Math.PI), 0.012 + 0.03 * (1 - u * u), R * u * Math.cos(v * Math.PI)], 2, 10, p.ramp("glow"), (u) => [0.8 - 0.55 * u, 0.7 - 0.38 * u], {
      origin: [0, 0.012, 0],
      birth: BIRTH,
      span: SPAN,
      sway: 0,
      kind: SHEET,
      closed: true,
    }),
});

/** Motes that drift round a visitor: `n` of them in a ring `r` wide about its middle, from its knees to over its head (`top`). */
const motes = (n: number, r: number, top: number): PartSpec => ({
  name: "motes",
  pivot: [0, 0, 0],
  aura: "air",
  build: (p) => {
    const tones = p.ramp("mote");
    for (let i = 0; i < n; i++) {
      // Evenly round, so from any side some stand clear of the body, at heights and distances of their own.
      const a = ((i + 0.6 * p.k.rand()) / n) * TAU;
      const d = r * (0.75 + 0.45 * p.k.rand());
      p.k.speck([Math.sin(a) * d, top * (0.2 + 0.95 * p.k.rand()), Math.cos(a) * d], tones, BIRTH + 0.02 + 0.08 * p.k.rand(), 0.05 + 0.04 * p.k.rand(), 0.9 + 0.4 * p.k.rand());
    }
  },
});

/** A hare's ear from its root: a long blade, with a pale tip a quarter of its length (a dark one is lost against the garden) and a warm inside. */
function hareEar(p: Paint, root: V3, turn: Mat, len: number): void {
  const up = apply(turn, [0, 1, 0]);
  const fore = apply(turn, [0, 0, 1]);
  const mid = add(root, up, len / 2);
  // A blade broad from the front and slim from the side, so side-on the two ears stand clear of the round of the head.
  blob(p, mid, [0.04, len / 2, 0.027], p.ramp("fur"), turn, undefined, 5, 8);
  blob(p, add(mid, fore, 0.018), [0.021, len * 0.36, 0.016], p.ramp("ear"), turn, undefined, 4, 6);
  blob(p, add(root, up, len * 0.87), [0.034, len * 0.16, 0.024], p.ramp("tip"), turn, undefined, 4, 6);
}

// Sitting up tall, as a hare watches: a great round haunch with a white scut, an upright chest on long forelegs, a round head on a narrow neck, and
// long ears laid back together. The rabbit is a cream loaf with short pink ears; this is gold and stands.
const GOLD_HARE: PartSpec[] = [
  {
    name: "body",
    pivot: [0, 0, 0],
    build: (p) => {
      const fur = p.ramp("fur");
      const belly = p.ramp("belly");
      // The haunch: one great round, behind the chest and lower than it, with a thigh standing out to each side.
      blob(p, [0, 0.14, -0.1], [0.115, 0.14, 0.155], fur, ident(), undefined, 6, 10);
      // The chest stands up before it, narrower, and a neck narrower still carries the head.
      blob(p, [0, 0.24, 0.05], [0.072, 0.125, 0.074], fur, rotX(0.25));
      blob(p, [0, 0.205, 0.105], [0.046, 0.09, 0.034], belly, rotX(0.25), (_x, y) => [0.6 + 0.4 * (0.5 + 0.5 * y), 1.1]);
      limb(p, [[0, 0.32, 0.062], [0, 0.4, 0.085]], 0.05, 0.044, fur);
      for (const s of [1, -1]) {
        blob(p, [0.086 * s, 0.115, -0.08], [0.05, 0.1, 0.105], fur, ident(), undefined, 4, 8);
        // A long hind foot, and the forelegs straight down under the chest.
        blob(p, [0.076 * s, 0.024, -0.005], [0.03, 0.024, 0.115], fur, ident(), undefined, 4, 6);
        limb(p, [[0.04 * s, 0.2, 0.092], [0.042 * s, 0.09, 0.115], [0.042 * s, 0.014, 0.12]], 0.026, 0.019, fur);
        blob(p, [0.042 * s, 0.014, 0.135], [0.022, 0.014, 0.03], belly, ident(), undefined, 3, 6);
      }
      // The scut: a white tuft high on the back of the haunch.
      blob(p, [0, 0.13, -0.265], [0.06, 0.06, 0.052], p.ramp("scut"), ident(), (_x, y) => [0.75 + 0.25 * y, 1.2], 4, 6);
    },
  },
  {
    name: "head",
    pivot: [0, 0.37, 0.075],
    build: (p) => {
      // A round head, clearly wider than the neck under it.
      blob(p, [0, 0.46, 0.11], [0.094, 0.092, 0.115], p.ramp("fur"), rotX(0.15));
      for (const s of [1, -1]) blob(p, [0.054 * s, 0.435, 0.15], [0.044, 0.04, 0.044], p.ramp("belly"), ident(), undefined, 4, 6);
      blob(p, [0, 0.435, 0.21], [0.044, 0.036, 0.038], p.ramp("belly"), ident(), undefined, 4, 6);
      bead(p, [0, 0.445, 0.246], 0.012, p.ramp("eye"));
      for (const s of [1, -1]) bead(p, [0.07 * s, 0.482, 0.15], 0.018, p.ramp("eye"));
      // The ears together, rising from the back of the head and leaning back, one a little further than the other.
      hareEar(p, [0.032, 0.525, 0.04], chain(rotZ(-0.08), rotX(-0.3)), 0.28);
      hareEar(p, [-0.032, 0.525, 0.04], chain(rotZ(0.08), rotX(-0.52)), 0.28);
    },
  },
  pool(0.27),
  motes(7, 0.3, 0.7),
];

// A fox on long black legs, the colour of ice, with a brush as big as its body carried high and tipped white. The fox that lives here is orange, low,
// and half its size.
const SILVER_FOX: PartSpec[] = [
  {
    name: "body",
    pivot: [0, 0, 0],
    build: (p) => {
      blob(p, [0, 0.31, 0], [0.1, 0.096, 0.225], p.ramp("fur"), ident(), undefined, 6, 12);
      // A deep white chest, and a pale saddle of frost along the back.
      blob(p, [0, 0.27, 0.15], [0.082, 0.092, 0.088], p.ramp("belly"), ident(), (_x, y) => [0.6 + 0.4 * (0.5 + 0.5 * y), 1.1]);
      blob(p, [0, 0.365, -0.02], [0.07, 0.05, 0.17], p.ramp("belly"), ident(), (_x, y) => [0.45 + 0.5 * (0.5 + 0.5 * y), 1.05], 4, 8);
    },
  },
  {
    name: "head",
    pivot: [0, 0.39, 0.2],
    build: (p) => {
      const fur = p.ramp("fur");
      const belly = p.ramp("belly");
      blob(p, [0, 0.45, 0.275], [0.105, 0.084, 0.09], fur);
      // White cheeks that flare to each side, the mark of a fox's face from the front.
      for (const s of [1, -1]) blob(p, [0.07 * s, 0.42, 0.3], [0.06, 0.04, 0.05], belly, rotZ(-0.3 * s), (_x, y) => [0.65 + 0.35 * y, 1.1], 4, 6);
      cone(p, [0, 0.4, 0.475], [0, -0.1, 0.995], 0.15, 0.05, fur);
      cone(p, [0, 0.386, 0.47], [0, -0.1, 0.995], 0.14, 0.037, belly);
      bead(p, [0, 0.404, 0.478], 0.02, p.ramp("sock"));
      for (const s of [1, -1]) {
        // Great pointed ears, dark at the tips.
        cone(p, [0.1 * s, 0.73, 0.25], [0.3 * s, 0.954, 0], 0.23, 0.07, fur);
        cone(p, [0.1 * s, 0.732, 0.25], [0.3 * s, 0.954, 0], 0.075, 0.026, p.ramp("sock"));
        bead(p, [0.052 * s, 0.475, 0.345], 0.017, p.ramp("eye"));
      }
    },
  },
  {
    name: "tail",
    pivot: [0, 0.32, -0.2],
    build: (p) => {
      // The brush rises behind it in a curve, thicker than its body, the last third white.
      blob(p, [0, 0.37, -0.36], [0.085, 0.082, 0.18], p.ramp("fur"), rotX(0.35), undefined, 5, 10);
      blob(p, [0, 0.48, -0.56], [0.105, 0.1, 0.17], p.ramp("fur"), rotX(0.7), undefined, 5, 10);
      blob(p, [0, 0.61, -0.68], [0.086, 0.082, 0.12], p.ramp("belly"), rotX(0.95), (_x, y) => [0.7 + 0.3 * y, 1.2], 4, 8);
    },
  },
  ...legs(0.28, 0.06, 0.15, -0.15, 0.028, "sock", "sock"),
  pool(0.36),
  motes(8, 0.42, 0.78),
];

/** One antler: a beam that sweeps up, out and back, then forward at its top, with three tines standing from it. Thick enough to hold a cell from afar. */
function antler(p: Paint, s: number): void {
  const horn = p.ramp("antler");
  limb(p, [[0.03 * s, 0.93, 0.3], [0.1 * s, 1.03, 0.25], [0.19 * s, 1.15, 0.22], [0.25 * s, 1.27, 0.25], [0.26 * s, 1.36, 0.32]], 0.024, 0.014, horn);
  limb(p, [[0.05 * s, 0.96, 0.29], [0.085 * s, 1.01, 0.38], [0.1 * s, 1.09, 0.43]], 0.019, 0.011, horn);
  limb(p, [[0.19 * s, 1.15, 0.22], [0.28 * s, 1.21, 0.15], [0.34 * s, 1.31, 0.12]], 0.018, 0.01, horn);
  limb(p, [[0.25 * s, 1.27, 0.25], [0.2 * s, 1.35, 0.19], [0.16 * s, 1.43, 0.17]], 0.017, 0.01, horn);
}

// A white stag, head high on a long neck: tall legs, a deep chest, and a crown of gold antlers as wide as it is long. Nothing else in the garden is
// white, or stands a third as tall.
const WHITE_STAG: PartSpec[] = [
  {
    name: "body",
    pivot: [0, 0, 0],
    build: (p) => {
      const fur = p.ramp("fur");
      blob(p, [0, 0.51, 0], [0.1, 0.105, 0.24], fur, ident(), undefined, 6, 12);
      blob(p, [0, 0.5, 0.15], [0.096, 0.125, 0.1], fur);
      blob(p, [0, 0.53, -0.16], [0.1, 0.105, 0.1], fur);
      blob(p, [0, 0.56, -0.265], [0.032, 0.05, 0.03], p.ramp("antler"), ident(), undefined, 3, 6);
    },
  },
  {
    name: "head",
    pivot: [0, 0.56, 0.19],
    build: (p) => {
      const fur = p.ramp("fur");
      limb(p, [[0, 0.54, 0.18], [0, 0.69, 0.255], [0, 0.84, 0.3]], 0.078, 0.05, fur);
      // A ruff down the front of the neck.
      blob(p, [0, 0.62, 0.25], [0.066, 0.11, 0.05], fur, rotX(0.4), (_x, y) => [0.7 + 0.3 * y, 1.15], 4, 8);
      blob(p, [0, 0.88, 0.335], [0.054, 0.054, 0.086], fur, rotX(0.3));
      cone(p, [0, 0.83, 0.475], [0, -0.3, 0.954], 0.11, 0.038, fur);
      bead(p, [0, 0.832, 0.476], 0.016, p.ramp("hoof"));
      for (const s of [1, -1]) {
        blob(p, [0.09 * s, 0.905, 0.295], [0.05, 0.02, 0.024], fur, rotZ(0.45 * s), undefined, 3, 6);
        bead(p, [0.047 * s, 0.9, 0.375], 0.013, p.ramp("hoof"));
        antler(p, s);
      }
    },
  },
  ...legs(0.42, 0.056, 0.17, -0.17, 0.025, "fur", "fur", "hoof"),
  pool(0.34),
  motes(9, 0.4, 1.3),
];

const SPECS: Record<string, PartSpec[]> = { snail: SNAIL, butterfly: BUTTERFLY, rabbit: RABBIT, bird: BIRD, cat: CAT, fox: FOX, owl: OWL, "gold-hare": GOLD_HARE, "silver-fox": SILVER_FOX, "white-stag": WHITE_STAG };

export interface Part {
  name: string;
  pivot: V3;
  mesh: Mesh;
  /** A lucky visitor's light on the ground or motes in the air: round its body, not of it. */
  aura?: "ground" | "air";
}

/** Baked light on animals: a little over the garden's, so a small creature's top shades lift toward white and it stands out from the grass. */
const LIFT = 1.2;
/** How far the normals of an animal that gives its own light lean to the sky, where the lamp always is: no side of it then falls into shade. */
const GLOW_LEAN = 0.3;

const built = new Map<string, Part[]>();

/** An animal's parts, built once from its look: the same id always gives the same meshes. An unknown id has none. */
export function partsOf(id: string): Part[] {
  const known = built.get(id);
  if (known) return known;
  const entry = BY_ID.get(id);
  const specs = SPECS[id];
  if (!entry || !specs) return [];
  const parts = specs.map((s, i): Part => {
    const mesh = buildWith(hash32(keyOf(id), i), 1, LIFT * (entry.look.bright ?? 1), (k) => {
      const grey = ["#202020", "#808080", "#e0e0e0"];
      s.build({ k, ramp: (name) => k.ramp(entry.look.colors[name] ?? grey) });
    });
    if (entry.look.glow) selfLit(mesh);
    return s.aura ? { name: s.name, pivot: s.pivot, mesh, aura: s.aura } : { name: s.name, pivot: s.pivot, mesh };
  });
  built.set(id, parts);
  return parts;
}

/** Makes a mesh's solid parts take light as one soft mass (wrapped, as a leaf clump does), with its normals leaning to the sky. */
function selfLit(mesh: Mesh): void {
  for (let i = 0; i < mesh.verts; i++) {
    if (mesh.kind[i] !== SOLID) continue;
    mesh.kind[i] = BUSH;
    const x = mesh.nrm[i * 3] * (1 - GLOW_LEAN);
    const y = mesh.nrm[i * 3 + 1] * (1 - GLOW_LEAN) + GLOW_LEAN;
    const z = mesh.nrm[i * 3 + 2] * (1 - GLOW_LEAN);
    const l = Math.hypot(x, y, z) || 1;
    mesh.nrm[i * 3] = x / l;
    mesh.nrm[i * 3 + 1] = y / l;
    mesh.nrm[i * 3 + 2] = z / l;
  }
}

/** How much larger an animal is drawn than built. */
export function scaleOf(id: string): number {
  return BY_ID.get(id)?.look.scale ?? 1;
}

/** An animal's own parts: its body, not the light and motes round a visitor. */
const bodyOf = (id: string): Part[] => partsOf(id).filter((p) => !p.aura);

/** Height of an animal standing, ground to its highest point, from its meshes, as drawn. */
export function tallOf(id: string): number {
  return Math.max(0, ...bodyOf(id).map((p) => p.mesh.top)) * scaleOf(id);
}

/** The rows an animal spans at least when it is seen from afar: MIN_ROWS, or more for a lucky visitor (its look's `rows`). */
export function rowsOf(id: string): number {
  return Math.max(MIN_ROWS, BY_ID.get(id)?.look.rows ?? MIN_ROWS);
}

const sizes = new Map<string, number>();

/**
 * How big an animal is, as drawn: the longest of its extents across, up (from the ground) and along, from its built parts. A butterfly is its
 * wingspan, a fox its length with the tail, never only its height: what its boost (boostFor) and its box on screen (footprintOf) go by.
 */
export function sizeOf(id: string): number {
  const known = sizes.get(id);
  if (known !== undefined) return known;
  let x0 = Infinity, x1 = -Infinity, y1 = 0, z0 = Infinity, z1 = -Infinity;
  for (const p of bodyOf(id)) {
    const q = p.mesh.pos;
    for (let i = 0; i < q.length; i += 3) {
      if (q[i] < x0) x0 = q[i];
      if (q[i] > x1) x1 = q[i];
      if (q[i + 1] > y1) y1 = q[i + 1];
      if (q[i + 2] < z0) z0 = q[i + 2];
      if (q[i + 2] > z1) z1 = q[i + 2];
    }
  }
  const size = x0 <= x1 ? Math.max(x1 - x0, y1, z1 - z0) * scaleOf(id) : 0;
  sizes.set(id, size);
  return size;
}

// ---- the rig: each part's pose for a moment of motion ----

interface Motion {
  /** Seconds of motion. */
  t: number;
  /** How much it is walking or flying now, 0 to 1. */
  move: number;
  /** Strides, hops or wingbeats so far on this leg. */
  phase: number;
  /** How far into a sit (or a perch, or a landing with wings closed), 0 to 1. */
  sit: number;
  /** In flight, 0 to 1. */
  fly: number;
  /** Head turn and nod, radians. */
  look: number;
  nod: number;
}

type Rig = (m: Motion) => { body: Mat; part: (name: string) => Mat };

const TAU = Math.PI * 2;
const still = (): Mat => ident();

const birdRig = (fold: number, flapHz: number) => (m: Motion) => ({
  body: rotX(-0.25 * m.fly),
  part: (name: string): Mat => {
    const s = name === "wingR" ? 1 : -1;
    const f = 1 - m.fly;
    const flap = m.fly * 0.95 * Math.sin(TAU * flapHz * m.t);
    if (name === "head") return chain(rotY(m.look), rotX(m.nod));
    if (name === "wingR" || name === "wingL") return chain(rotY(s * fold * f), rotZ(s * (flap - 0.2 * f)));
    return still();
  },
});

/** `size`: how much taller than a cat or the fox it stands, for how far it sinks and where it folds when it sits. */
const walkerRig = (tailSway: number, curl: number, size = 1): Rig => (m) => {
  const swing = 0.55 * Math.sin(TAU * m.phase) * m.move;
  // Sitting, the front rises about the hips, the hind legs fold forward and the front legs stay upright.
  const body = chain(moveBy(0, -0.04 * size * m.sit, 0), about([0, 0.14 * size, -0.12 * size], rotX(-0.5 * m.sit)));
  return {
    body,
    part: (name) => {
      if (name === "head") return chain(rotY(m.look), rotX(m.nod + 0.4 * m.sit));
      if (name === "tail") return chain(rotY(tailSway * Math.sin(1.1 * m.t) + curl * m.sit), rotX(0.15 * Math.sin(0.7 * m.t)));
      if (name === "legFR" || name === "legBL") return rotX(swing + (name === "legFR" ? 0.5 * m.sit : -1.1 * m.sit));
      if (name === "legFL" || name === "legBR") return rotX(-swing + (name === "legFL" ? 0.5 * m.sit : -1.1 * m.sit));
      return still();
    },
  };
};

const RIGS: Record<string, Rig> = {
  snail: (m) => ({
    body: still(),
    // Eye stalks wave, and fold back while it rests withdrawn.
    part: () => chain(rotY(0.3 * Math.sin(0.7 * m.t)), rotX(-0.9 * m.sit + 0.15 * Math.sin(1.3 * m.t))),
  }),
  butterfly: (m) => {
    // In flight the wings beat; landed they stand in a V over the back, so their colour shows from every side, now and then opening wider.
    const beat = 0.55 + 0.75 * (0.5 + 0.5 * Math.sin(TAU * 2.4 * m.t));
    const rest = 1.15 - 0.35 * Math.max(0, Math.sin(TAU * 0.25 * m.t)) ** 4;
    const a = m.fly * beat + (1 - m.fly) * rest;
    return { body: rotX(-0.2 * m.fly), part: (name) => (name === "wingR" ? rotZ(a) : name === "wingL" ? rotZ(-a) : still()) };
  },
  rabbit: (m) => {
    const hop = m.phase % 1;
    // Each hop pitches the body nose down on the way up and back on landing. Sitting up, it rises a little on its haunches.
    const pitch = 0.35 * Math.sin(TAU * hop) * m.move;
    return { body: chain(about([0, 0, -0.08], rotX(pitch - 0.22 * m.sit))), part: (name) => (name === "head" ? chain(rotY(m.look), rotX(m.nod)) : still()) };
  },
  bird: birdRig(1.45, 3.2),
  cat: walkerRig(0.45, 1.1),
  fox: walkerRig(0.3, 1.3),
  owl: (m) => {
    const r = birdRig(1.5, 2.2)(m);
    return { body: r.body, part: (name) => (name === "head" ? rotY(2.2 * m.look) : r.part(name)) };
  },
  // The hare bounds as the rabbit hops. At rest it is already sitting up, so a sit only lifts it a little further to look round.
  "gold-hare": (m) => {
    const pitch = 0.32 * Math.sin(TAU * (m.phase % 1)) * m.move;
    return { body: about([0, 0, -0.1], rotX(pitch - 0.12 * m.sit)), part: (name) => (name === "head" ? chain(rotY(1.2 * m.look), rotX(m.nod - 0.1 * m.sit)) : name === "motes" ? rotY(0.35 * m.t) : still()) };
  },
  "silver-fox": (m) => {
    const r = walkerRig(0.35, 1.0, 1.4)(m);
    return { body: r.body, part: (name) => (name === "motes" ? rotY(0.3 * m.t) : r.part(name)) };
  },
  // The stag never sits: where another would, it lowers its head to the grass.
  "white-stag": (m) => {
    const swing = 0.42 * Math.sin(TAU * m.phase) * m.move;
    return {
      body: still(),
      part: (name) => {
        if (name === "head") return chain(rotY(0.8 * m.look * (1 - m.sit)), rotX(1.15 * m.sit + 0.05 * Math.sin(0.6 * m.t)));
        if (name === "legFR" || name === "legBL") return rotX(swing);
        if (name === "legFL" || name === "legBR") return rotX(-swing);
        if (name === "motes") return rotY(0.25 * m.t);
        return still();
      },
    };
  },
};

// ---- the land they roam ----

/** A place a bird or owl may perch: over a limb's tip, on top of its leaves. `limb` is the limb's id, kept for life. */
export interface Perch {
  limb: number;
  x: number;
  y: number;
  z: number;
}

/** What the animals know of the garden. */
export interface Land {
  /** How far from the trunk's middle the ground reaches for them (the island, inside its rim). */
  radius: number;
  groundAt: (x: number, z: number) => number;
  /** Radius about the trunk's middle kept clear: its foot with the root flare. */
  trunk: number;
  trunkTop: number;
  /** Centres of the base plants (plants.ts placeFor). Each keeps PLANT_REACH clear. */
  plants: readonly (readonly [number, number])[];
  /** Decorations (decorations.ts), as circles on the ground: where each is, its radius, and how high it stands. Animals walk and fly round them. */
  obstacles?: readonly { x: number; z: number; r: number; tall: number }[];
  perches: readonly Perch[];
}

/** A box of cells on screen an animal must not come to rest over: a branch label's plate, the newest growth. Inclusive. */
export interface Box {
  c0: number;
  r0: number;
  c1: number;
  r1: number;
}

/** The camera a frame is drawn with, and a cell's height in device pixels: what an animal's boost goes by (boostFor). */
export interface Sight {
  cam: Camera;
  view: View;
  rowPx: number;
}

/** Where a place in the world is drawn, in cells, or nothing when it is behind the eye. */
export type Project = (x: number, y: number, z: number) => readonly [col: number, row: number, ...rest: number[]] | undefined;

/**
 * The readable size on screen, in rows: a boost brings an animal seen small up to this many rows across (its sizeOf), never past it, and at most
 * MAX_BOOST times its size (Herd.meshes). One already this big or bigger is drawn its own size: a boost never enlarges a near animal.
 */
export const MIN_ROWS = 7;
export const MAX_BOOST = 3;

/** Rows of `rowPx` device pixels that `size` world units at a place span on screen, at the camera's depth to that place; 0 behind the eye. */
export function rowsAcross(cam: Camera, view: View, at: { x: number; y: number; z: number }, size: number, rowPx: number): number {
  const depth = cam.dist - ((at.x - cam.target[0]) * view.bx + (at.y - cam.target[1]) * view.by + (at.z - cam.target[2]) * view.bz);
  if (!(depth > 0.05) || !(size > 0) || !(rowPx > 0)) return 0;
  return (size * cam.focal) / depth / rowPx;
}

/**
 * The boost for an animal that spans `rows` rows on screen at its own size: up to `least` across (MIN_ROWS; a lucky visitor's rowsOf is more), 1 to
 * MAX_BOOST, 1 when it cannot be told.
 */
export function boostOfRows(rows: number, least = MIN_ROWS): number {
  return rows > 0 ? Math.min(MAX_BOOST, Math.max(1, least / rows)) : 1;
}

/**
 * How much larger an animal `size` across (sizeOf), at a place, is drawn: so it spans MIN_ROWS rows of `rowPx` device pixels, from the camera's own
 * depth to it (not to the target); 1 to MAX_BOOST, and 1 for one that already spans MIN_ROWS or more.
 */
export function boostFor(cam: Camera, view: View, at: { x: number; y: number; z: number }, size: number, rowPx: number, least = MIN_ROWS): number {
  return boostOfRows(rowsAcross(cam, view, at, size, rowPx), least);
}

/**
 * The screen box an animal standing at a place covers, `tall` high and `size` across (both as drawn), a cell bigger all round; nothing when it is
 * behind the eye. Its rows go by the larger of the two, its columns are as wide as that is tall and a quarter more, so wings and tails are inside it.
 */
export function footprintOf(project: Project, x: number, y: number, z: number, tall: number, size = tall): Box | undefined {
  const mid = project(x, y + tall / 2, z);
  const top = project(x, y + tall, z);
  if (!mid || !top) return undefined;
  const perUnit = tall > 0 ? Math.abs(mid[1] - top[1]) / (tall / 2) : 0;
  const hh = Math.max(0.5, Math.abs(mid[1] - top[1]), (perUnit * Math.max(size, tall)) / 2);
  const hw = Math.max(1, 1.25 * TALL * hh);
  return { c0: mid[0] - hw - 1, r0: mid[1] - hh - 1, c1: mid[0] + hw + 1, r1: mid[1] + hh + 1 };
}

/** How many times as tall as it is wide a cell is. */
const TALL = CELL.h / CELL.w;

/** Limbs shorter than this carry no perch. */
const PERCH_MIN_LEN = 0.6;
/**
 * A perch sits on the limb's outer end, on the bare wood just short of its pad of leaves: this share of the pad's radius back from the tip, at most
 * PERCH_BACK of the limb. Inside the pad (0.8, as it was) a bird sat among the leaves and could not be seen from any side.
 */
export const PERCH_IN = 1.2;
export const PERCH_BACK = 0.45;
/** A limb steeper than this (its run's upward share) is no perch: nothing sits on a pole. */
const PERCH_STEEP = 0.85;

/**
 * The perches of a tree: one on the outer end of each limb long enough, on its top, just short of its pad of leaves, so a bird there shows under the
 * crown instead of hiding in it. Each lies on its limb's line.
 */
export function perchesOf(shape: TreeShape): Perch[] {
  const out: Perch[] = [];
  for (const l of shape.limbs) {
    if (l.len < PERCH_MIN_LEN || l.nodes.length < 2) continue;
    const s = l.len - Math.min(PERCH_BACK * l.len, PERCH_IN * l.pad.r * Math.max(0.3, l.pad.density));
    let k = 1;
    while (k < l.nodes.length - 1 && l.nodes[k].s < s) k++;
    const a = l.nodes[k - 1];
    const b = l.nodes[k];
    const f = b.s > a.s ? Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s))) : 0;
    const t = f < 0.5 ? a.t : b.t;
    if (Math.abs(t[1]) > PERCH_STEEP) continue;
    const r = a.r + (b.r - a.r) * f;
    out.push({ limb: l.id, x: a.p[0] + (b.p[0] - a.p[0]) * f, y: a.p[1] + (b.p[1] - a.p[1]) * f + r, z: a.p[2] + (b.p[2] - a.p[2]) * f });
  }
  return out;
}

/** Above this height over the ground an animal is in the air: the ground's rules (plants, the island's edge) do not hold for it there. */
export const AIR = 0.12;
/** In the air an animal keeps off the trunk below this much over its top, and within this much past the ground's reach. */
const AIR_OVER = 0.3;
const AIR_OUT = 1.2;

// ---- legs: turn, move, rest ----

interface End {
  x: number;
  z: number;
  /** Height over the ground. */
  alt: number;
  perch?: number;
}

interface Leg {
  /** Starts to turn, starts to move, arrives, leaves. */
  t0: number;
  tm: number;
  t1: number;
  t2: number;
  from: End;
  to: End;
  /** Heading before, while moving, and at rest (radians: 0 faces +z). */
  h0: number;
  h1: number;
  h2: number;
  /** Rise of a flight's arc over the straight line, hop height and count, a butterfly's bob. */
  arc: number;
  hop: number;
  hops: number;
  bob: number;
  /** Flying, hovering at rest, sitting at rest. */
  fly: boolean;
  hover: boolean;
  sit: boolean;
  /** Strides over its length, for the legs' swing. */
  strides: number;
}

/** What an animal is doing at a moment, as the check and the frame see it. */
export interface Pose {
  id: string;
  x: number;
  y: number;
  z: number;
  /** Height over the ground. */
  alt: number;
  heading: number;
  resting: boolean;
  /** The limb it is perched over, when it is at rest on a perch. */
  perch?: number;
  /** Ground radius it keeps clear, and its standing height and size across (sizeOf) as drawn (a small animal is drawn larger from afar, see Herd.meshes). */
  foot: number;
  tall: number;
  size: number;
}

const smooth = (u: number): number => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const clamp01 = (u: number): number => (u < 0 ? 0 : u > 1 ? 1 : u);
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const turnTo = (a: number, b: number, k: number): number => a + wrapAngle(b - a) * smooth(k);

/** A leg's place at a moment: x, z, height over the ground, and the share of its move done. */
function legAt(leg: Leg, t: number): [x: number, z: number, alt: number, s: number] {
  const s = t <= leg.tm ? 0 : t >= leg.t1 ? 1 : smooth((t - leg.tm) / (leg.t1 - leg.tm));
  const x = leg.from.x + (leg.to.x - leg.from.x) * s;
  const z = leg.from.z + (leg.to.z - leg.from.z) * s;
  let alt = leg.from.alt + (leg.to.alt - leg.from.alt) * s + leg.arc * 4 * s * (1 - s);
  if (leg.hops > 0) alt += leg.hop * Math.abs(Math.sin(Math.PI * s * leg.hops));
  if (leg.bob > 0) alt += leg.bob * Math.sin(s * leg.strides * TAU) * 4 * s * (1 - s);
  if (t > leg.t1 && leg.hover) alt += 0.03 * Math.sin(t * 2.1);
  return [x, z, alt, s];
}

/** Each kind's habits: how far it goes, how long it rests, how often it sits under the tree. Seconds and world units. */
interface Habit {
  step: [number, number];
  rest: [number, number];
  sit: number;
  under: number;
  underRest: [number, number];
  stride: number;
}
const HABITS: Record<Gait, Habit> = {
  crawl: { step: [0.15, 0.45], rest: [3, 10], sit: 0.4, under: 0.18, underRest: [10, 25], stride: 0.08 },
  flutter: { step: [0.5, 1.6], rest: [0.3, 1.5], sit: 0, under: 0, underRest: [3, 8], stride: 0.6 },
  hop: { step: [0.4, 1.4], rest: [1.5, 6], sit: 0.6, under: 0.2, underRest: [8, 20], stride: 0.22 },
  fly: { step: [0.15, 0.5], rest: [0.8, 3], sit: 0, under: 0.15, underRest: [6, 12], stride: 0.12 },
  walk: { step: [0.5, 2.0], rest: [2, 8], sit: 0.4, under: 0.2, underRest: [10, 25], stride: 0.25 },
  perch: { step: [0.2, 0.5], rest: [10, 25], sit: 0, under: 0.4, underRest: [10, 25], stride: 0.12 },
};
/** Flying speed of fliers, against their walking speed. */
const FLIGHT = 3;
/** A celebration runs this many times as fast. */
const DASH = 3;
const TRIES = 14;
/** How far an animal's own body reaches toward the eye from its middle, as a share of its height: what is drawn nearer than that is in front of it. */
const OWN_FRONT = 0.5;
/** A perch is open when nothing is drawn nearer than this in front of where the animal would sit (its limb and twigs are about this near). */
const PERCH_OPEN = 0.12;
/** An animal that came out before the first frame may be placed again, with sight, within this many updates while paused. */
const BLIND_FRAMES = 30;
/** A leg is planned this much clear of every rule's edge, so the path between the points it was checked at keeps the rules too. */
const SAFE = 0.03;
/** A visitor that comes in stands at the island's edge this long, growing in, then makes for the middle this many times its pace. */
const ARRIVE_WAIT = 0.55;
const ARRIVE_PACE = 1.8;
/** It glints for this long from its coming, starting this much brighter (seconds of motion). */
export const ARRIVE_GLINT_S = 2.6;
export const ARRIVE_LIGHT = 0.9;
/** An animal on the ground that sees it come waits up to this long, turns to it with a hop, and watches for a few seconds. */
const GREET_WAIT = 0.4;
/** Seconds a rest takes to settle into its own pose, and out of it again (poseOf). */
const REST_EASE = 0.6;

class Agent {
  readonly id: string;
  /** Its look, with the foot it keeps clear at the size it is drawn. */
  readonly look: AnimalLook;
  readonly scale: number;
  readonly seed: number;
  readonly tall: number;
  /** Its longest extent (sizeOf), which its boost goes by. */
  readonly size: number;
  readonly parts: Part[];
  /** Posed copies of the parts' meshes: they share the built arrays and carry this animal's pose. */
  readonly posed: Mesh[];
  legs = 0;
  leg!: Leg;
  /** Where to come back to after running off. */
  home: End | undefined;
  /** Updates since it came out before a frame had been drawn, when nothing could say which perches show; 0 once it has been placed with sight. */
  blind = 0;
  /** The rows it spans at least from afar (rowsOf), and its own light (a lucky visitor's; 0 for the animals that live here). */
  readonly rows: number;
  readonly glow: number;
  /** When a visitor came in from the island's edge, seconds of motion: it grows in and glints from then. Undefined when it was simply there. */
  came: number | undefined;
  /** Whether that coming is its first sight here, so it grows in: one that comes again while it is here only glints. */
  fresh = false;
  /** A visitor to turn to once it has risen from the pose it rests in: where that one is going. */
  greet: End | undefined;

  constructor(entry: Creature, seed: number) {
    this.id = entry.id;
    this.scale = scaleOf(entry.id);
    this.look = { ...entry.look, foot: entry.look.foot * this.scale };
    this.seed = hash32(seed >>> 0, keyOf(entry.id));
    this.parts = partsOf(entry.id);
    this.tall = tallOf(entry.id);
    this.size = sizeOf(entry.id);
    this.rows = rowsOf(entry.id);
    this.glow = entry.look.glow ?? 0;
    // Drawn cut out, a black outline around it, so a small animal still reads against a bed of plants or the grass's busy glyphs.
    this.posed = this.parts.map((p) => ({ ...p.mesh, ball: [...p.mesh.ball] as Mesh["ball"], pose: new Float32Array(12), halo: HALO.get(entry.id) ?? 1 }));
  }

  get gait(): Gait {
    return this.look.gait;
  }
}

export class Herd {
  private readonly seed: number;
  private agents: Agent[] = [];
  private unlocked: string[] = [];
  private cap = ANIMALS_MAX_DEFAULT;
  /** The lucky visitor that is here, and whether its coming in is still to be shown. */
  private visitor: VisitorAnimal | undefined;
  private arriving = false;
  private land: Land = { radius: 4.8, groundAt: () => 0, trunk: 0.1, trunkTop: 0.45, plants: [], perches: [] };
  /** The land's obstacles on the ground the animals walk, those past it within a flight, and how near the trunk the nearest of those comes. */
  private obstacles: NonNullable<Land["obstacles"]> = [];
  private outer: NonNullable<Land["obstacles"]> = [];
  private outerFrom = Infinity;
  private perchAt = new Map<number, Perch>();
  /** Time of the last update, seconds of motion. */
  private now = 0;
  private avoid: readonly Box[] = [];
  /** Whether a visitor keeps out from behind the trunk: always, but for the way in when there is no other. */
  private inOpen = true;
  private project: Project | undefined;
  private depthAt: ((col: number, row: number) => number) | undefined;
  private sight: Sight | undefined;
  /** Whether a frame has been drawn that depths can be read from: before the first one, no perch can be told to be in sight. */
  private drawn = false;
  /** Poses as of the last update, in the order the animals are drawn. */
  poses: Pose[] = [];

  constructor(seed: number) {
    this.seed = seed >>> 0;
  }

  /** The unlocked animals (ids) and the cap on how many are out at once (0 to 5). Takes effect at the next update. */
  setAnimals(unlocked: readonly string[], cap: number): void {
    this.unlocked = [...unlocked];
    this.cap = cap;
  }

  /**
   * The lucky visitor that is here (an id of visitors.json), or null for none: an unknown id is none. It takes the first place within the cap, so
   * with one out the animals that live here have one place fewer, and at a cap of 0 it is not out either. With `arrive` it comes in at the next
   * update: from the island's edge, growing in and glinting, and the animals at rest on the ground turn to watch it; if that update is paused it is
   * simply there. One that goes is gone at the next update, with nothing made of it.
   */
  setVisitor(id: string | null, arrive = false): void {
    this.visitor = id === null ? undefined : VISITOR_BY_ID.get(id);
    this.arriving = arrive && this.visitor !== undefined;
  }

  /** The visitor that is out now (its id), if one is. */
  get guest(): string | undefined {
    return this.agents.find((a) => a.id === this.visitor?.id)?.id;
  }

  /** Whether a visitor's coming is still to be shown or is being shown: frames are wanted for it. */
  get arrivalShowing(): boolean {
    return this.arriving || this.agents.some((a) => a.came !== undefined && this.now - a.came < ARRIVE_GLINT_S);
  }

  /** The garden as the animals find it. One standing on a place this takes away (a new plant, a decoration, a thicker trunk) moves off at the next update. */
  setLand(land: Land): void {
    this.land = land;
    this.perchAt = new Map(land.perches.map((p) => [p.limb, p]));
    // The decorations in two lots, since `clear` is asked many times a frame: those that reach onto the ground the animals walk, and those past it
    // that one in the air could still meet (half a unit is more than the widest animal's foot). The rest are further out than any animal flies.
    const inner = (o: { x: number; z: number; r: number }): number => Math.hypot(o.x, o.z) - o.r;
    const all = land.obstacles ?? [];
    this.obstacles = all.filter((o) => inner(o) < land.radius);
    this.outer = all.filter((o) => inner(o) >= land.radius && inner(o) < land.radius + AIR_OUT + 0.5);
    this.outerFrom = this.outer.reduce((least, o) => Math.min(least, inner(o)), Infinity);
  }

  get count(): number {
    return this.agents.length;
  }

  /**
   * Moves the animals on to time t (seconds of motion). `night` lets the owl out. With `paused` nothing moves: every animal stays exactly where it is.
   * `avoid` are boxes of cells an animal must not rest over, `project` says where a place is drawn; without them nothing on screen is avoided.
   * `depthAt` is the depth drawn in a cell by the last frame (0 where nothing is): a bird or owl picks a perch it can be seen on, when there is one.
   * `sight` is the camera the frame is drawn with, so the size an animal is drawn at, and the box it covers, are Herd.meshes' exactly.
   */
  update(t: number, o: { night: boolean; paused: boolean; avoid?: readonly Box[]; project?: Project; depthAt?: (col: number, row: number) => number; sight?: Sight }): void {
    this.avoid = o.avoid ?? [];
    this.project = o.project;
    this.depthAt = o.depthAt;
    this.sight = o.sight;
    if (!this.drawn) this.drawn = this.frameDrawn();
    // The visitor has the first place within the cap; the animals that live here share the rest.
    const guest = this.visitor && Math.floor(this.cap) >= 1 ? this.visitor : undefined;
    const out: Creature[] = guest ? [guest, ...chooseAnimals(this.unlocked, this.cap - 1, o.night, this.seed)] : chooseAnimals(this.unlocked, this.cap, o.night, this.seed);
    const keep = new Set(out.map((a) => a.id));
    this.agents = this.agents.filter((a) => keep.has(a.id));
    const at = o.paused ? this.now : t;
    const arriving = this.arriving && !o.paused;
    this.arriving = false;
    // One that came out before the first frame was placed without knowing what shows. With motion running it finds its way; paused it never moves
    // again, so it is placed once more, now that the frame can say which perches are in sight, in the first frames only.
    for (const a of this.agents) {
      if (a.blind === 0) continue;
      if (this.drawn) {
        if (o.paused) this.spawn(a, at);
        a.blind = 0;
      } else if (++a.blind > BLIND_FRAMES) a.blind = 0;
    }
    for (const entry of out) {
      const here = this.agents.find((a) => a.id === entry.id);
      if (here) {
        // The same visitor come again while it was still here: it has nowhere to come in from, so it glints where it stands.
        if (entry === guest && arriving) {
          here.fresh = false;
          this.hail(here, at);
        }
        continue;
      }
      const agent = new Agent(entry, this.seed);
      if (entry === guest && arriving) {
        if (!this.arrive(agent, at)) this.spawn(agent, at);
        agent.fresh = true;
        this.hail(agent, at);
      } else this.spawn(agent, at);
      if (this.project && this.depthAt && !this.drawn) agent.blind = 1;
      this.agents.push(agent);
    }
    // Keep the catalogue's order, so drawing and the check see the same animals the same way round.
    this.agents.sort((a, b) => out.findIndex((e) => e.id === a.id) - out.findIndex((e) => e.id === b.id));
    if (!o.paused) {
      for (const a of this.agents) {
        if (t < a.leg.t0) a.leg = this.restLeg(a, t, this.endAt(a, t), 0.5);
        let guard = 0;
        while (t >= a.leg.t2 && guard++ < 100_000) a.leg = this.plan(a, a.leg.t2);
        // At rest somewhere it may no longer be: under a label, on a new plant, on a perch that has gone. It moves off now.
        if (t >= a.leg.t1 && !this.restOk(a, t)) {
          a.leg = { ...a.leg, t2: t };
          a.greet = undefined;
          a.leg = this.plan(a, t);
        }
      }
      this.now = t;
    }
    this.poses = this.agents.map((a) => this.poseOf(a, this.now));
  }

  /** Motion has been paused: a visitor that had just come is simply there, whole and in its ordinary light, not held half grown in. */
  settle(): void {
    for (const a of this.agents) a.came = undefined;
  }

  /** A session has ended: every animal runs off a short way, rests a moment, and comes back. Does nothing to an animal already in the air. */
  celebrate(t: number): void {
    for (const a of this.agents) {
      const here = this.endAt(a, t);
      const r = rng(hash32(a.seed, 0xce1e + a.legs++));
      const ground = here.alt < AIR && here.perch === undefined;
      a.home = ground ? here : undefined;
      a.greet = undefined;
      const out = Math.hypot(here.x, here.z) > 1e-6 ? Math.atan2(here.x, here.z) : r() * TAU;
      const far = a.gait === "crawl" ? 0.15 + 0.1 * r() : 0.9 + 0.7 * r();
      const stuck = here.perch === undefined && !this.clear(a, here.x, here.z, here.alt);
      let leg: Leg | undefined;
      for (let i = 0; i < TRIES && !leg; i++) {
        const ang = out + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.45 + (r() - 0.5) * 0.3;
        const flies = a.gait === "fly" || a.gait === "flutter" || a.gait === "perch";
        const to: End = { x: here.x + Math.sin(ang) * far, z: here.z + Math.cos(ang) * far, alt: flies ? 0.6 + 0.5 * r() : 0 };
        leg = this.tryLeg(a, t, here, to, { speed: a.look.speed * DASH * (flies ? FLIGHT : 1), fly: flies, hover: flies, rest: 0.8 + 0.8 * r(), relaxed: stuck, turn: 0.15 });
      }
      a.leg = leg ?? { ...this.restLeg(a, t, here, 0.6), hop: a.gait === "crawl" ? 0 : 0.12, hops: 1, tm: t, t1: t + 0.6, t2: t + 0.6 };
    }
  }

  /**
   * Adds the posed parts of the animals the camera can see to `out`. With `rowPx` (a cell's height in device pixels) an animal the camera sees small is
   * drawn larger, up to MIN_ROWS rows across its longest extent (at most MAX_BOOST times its size): from the home view an animal is a creature, not a
   * smudge of three glyphs. One the camera sees that big or bigger, near it, is drawn its own size. Only the drawing grows: where it goes does not
   * depend on the camera, but for the boxes on screen it keeps clear of.
   */
  meshes(cam: Camera, view: View, out: Mesh[], rowPx?: number): void {
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      const pose = this.poses[i];
      if (!pose) continue;
      const boost = rowPx ? boostFor(cam, view, pose, a.size, rowPx, a.rows) : 1;
      const tall = a.tall * boost;
      if (!sees(cam, view, pose.x, pose.y + tall / 2, pose.z, Math.max(tall, a.size * boost) + 0.3)) continue;
      const mats = this.partMats(a, this.now, boost);
      // A visitor's own light breathes slowly. One that has just come in grows in where it stands and glints, as a new plant does.
      const age = a.came === undefined ? Infinity : this.now - a.came;
      if (age >= ARRIVE_GLINT_S) a.came = undefined;
      const flash = age < ARRIVE_GLINT_S ? ARRIVE_LIGHT * (1 - Math.max(0, age) / ARRIVE_GLINT_S) ** 2 : 0;
      const light = a.glow > 0 ? a.glow * (1 + 0.35 * Math.sin(0.9 * this.now + (a.seed % 7))) + flash : flash;
      const grown = a.fresh && age < ARRIVE_WAIT ? BIRTH + (1 - BIRTH) * Math.max(0, age) / ARRIVE_WAIT : undefined;
      a.parts.forEach((p, j) => {
        const m = mats[j];
        const mesh = a.posed[j];
        const pf = mesh.pose;
        if (!pf) return;
        if (light > 0) mesh.glint = light;
        else delete mesh.glint;
        if (grown !== undefined) mesh.grow = grown;
        else delete mesh.grow;
        for (let k = 0; k < 12; k++) pf[k] = m[k];
        const c = apply(m, [p.mesh.ball[0], p.mesh.ball[1], p.mesh.ball[2]]);
        mesh.ball[0] = c[0];
        mesh.ball[1] = c[1];
        mesh.ball[2] = c[2];
        mesh.ball[3] = p.mesh.ball[3] * a.scale * boost + 0.02;
        out.push(mesh);
      });
    }
  }

  // ---- inside ----

  /**
   * Whether an animal may be at a place: on the ground, on the island, off the trunk, the plants and the decorations; in the air, off the trunk, not
   * far out, and not in or just over a decoration.
   */
  private clear(a: Agent, x: number, z: number, alt: number, margin = 0): boolean {
    const L = this.land;
    const r = Math.hypot(x, z);
    const foot = a.look.foot + margin;
    if (alt < AIR + margin) {
      if (r > L.radius - margin || r < L.trunk + foot) return false;
      const keep = PLANT_REACH + a.look.foot * 0.5 + margin;
      for (const [px, pz] of L.plants) if (Math.abs(px - x) < keep && Math.abs(pz - z) < keep && Math.hypot(px - x, pz - z) < keep) return false;
      for (const o of this.obstacles) if (Math.hypot(o.x - x, o.z - z) < o.r + a.look.foot * 0.5 + margin) return false;
      return true;
    }
    if (r > L.radius + AIR_OUT - margin) return false;
    for (const o of this.obstacles) if (alt < o.tall + AIR_OVER + margin && Math.hypot(o.x - x, o.z - z) < o.r + foot) return false;
    if (r + foot > this.outerFrom) for (const o of this.outer) if (alt < o.tall + AIR_OVER + margin && Math.hypot(o.x - x, o.z - z) < o.r + foot) return false;
    const y = L.groundAt(x, z) + alt;
    return !(y < L.trunkTop + AIR_OVER + margin && r < L.trunk + foot);
  }

  /**
   * How much larger an animal at a place is drawn (Herd.meshes): from the frame's camera when the update was given it, else from the rows its size
   * spans upright where `project` draws it, else 1.
   */
  private drawnBoost(a: Agent, x: number, y: number, z: number): number {
    const s = this.sight;
    if (s) return boostFor(s.cam, s.view, { x, y, z }, a.size, s.rowPx, a.rows);
    if (!this.project) return 1;
    const foot = this.project(x, y, z);
    const top = this.project(x, y + a.size, z);
    return boostOfRows(foot && top ? Math.abs(foot[1] - top[1]) : 0, a.rows);
  }

  /** The screen box an animal at a place covers, at the size it is drawn there. */
  private footprint(a: Agent, x: number, y: number, z: number): Box | undefined {
    if (!this.project) return undefined;
    const b = this.drawnBoost(a, x, y, z);
    return footprintOf(this.project, x, y, z, a.tall * b, a.size * b);
  }

  /** Whether an animal must not rest at a place for what is on screen there: under an avoided box, or, a lucky visitor, behind the trunk. */
  private covered(a: Agent, x: number, y: number, z: number): boolean {
    if (this.inOpen && this.behindTrunk(a, x, y, z)) return true;
    if (this.avoid.length === 0) return false;
    const f = this.footprint(a, x, y, z);
    if (!f) return false;
    return this.avoid.some((b) => f.c0 <= b.c1 && b.c0 <= f.c1 && f.r0 <= b.r1 && b.r0 <= f.r1);
  }

  /**
   * Whether the trunk stands before a lucky visitor at a place, over any part of it: someone studied two hours to see it, and with motion paused it
   * never moves off. The animals that live here go where they like.
   */
  private behindTrunk(a: Agent, x: number, y: number, z: number): boolean {
    if (a.glow <= 0 || !this.project) return false;
    const g = this.land.groundAt(0, 0);
    const at = this.project(x, y, z);
    const foot = this.project(0, g, 0);
    const top = this.project(0, g + 1, 0);
    if (at?.[2] === undefined || foot?.[2] === undefined || !top || at[2] <= foot[2]) return false;
    const half = (a.size * this.drawnBoost(a, x, y, z)) / 2 + this.land.trunk;
    return Math.abs(at[0] - foot[0]) < half * Math.abs(foot[1] - top[1]) * TALL;
  }

  /**
   * Whether the last frame left depths to read: something was drawn where the camera looks, at the trunk's foot or half way up the trunk. Before the
   * first frame nothing is, and a perch cannot be told from a hidden one.
   */
  private frameDrawn(): boolean {
    if (!this.project || !this.depthAt) return false;
    const L = this.land;
    const probes: V3[] = [[0, L.groundAt(0, 0) + 0.05, 0], [0, L.groundAt(0, 0) + L.trunkTop / 2, 0]];
    if (this.sight) probes.push(this.sight.cam.target);
    for (const q of probes) {
      const at = this.project(q[0], q[1], q[2]);
      if (at && this.depthAt(Math.floor(at[0]), Math.floor(at[1])) !== 0) return true;
    }
    return false;
  }

  /**
   * Whether an animal on a perch would be seen from where the camera is, at the size it is drawn there. True when there is no screen to tell by;
   * false while there is one but no frame has been drawn yet.
   *
   * A perch it is not on yet is in sight when the air it would fill is open: at five places over its body (three up its middle, one to each side)
   * the last frame drew nothing nearer than the perch itself, at four or more. A perch it is sitting on is read more loosely, since its own body
   * is what the frame drew there: of the three places up its middle, at two or more nothing is nearer than its own front.
   */
  private inSight(a: Agent, p: Perch, there = false): boolean {
    if (!this.project || !this.depthAt) return true;
    if (!this.drawn) return false;
    const tall = a.tall * this.drawnBoost(a, p.x, p.y, p.z);
    const front = there ? Math.max(0.15, tall * OWN_FRONT) : PERCH_OPEN;
    let seen = 0;
    let mid: readonly number[] | undefined;
    for (const f of [0.25, 0.5, 0.8]) {
      const at = this.project(p.x, p.y + tall * f, p.z);
      if (!at || at[2] === undefined) return false;
      if (f === 0.5) mid = at;
      const d = this.depthAt(Math.floor(at[0]), Math.floor(at[1]));
      if (d === 0 || d >= at[2] - front) seen++;
    }
    if (there || !mid || mid[2] === undefined) return seen >= 2;
    // To each side, a third of its height out, in cells.
    const foot = this.project(p.x, p.y, p.z);
    const out = foot ? Math.max(1, Math.round(Math.abs(foot[1] - mid[1]) * TALL * 0.66)) : 1;
    for (const side of [-out, out]) {
      const d = this.depthAt(Math.floor(mid[0]) + side, Math.floor(mid[1]));
      if (d === 0 || d >= mid[2] - front) seen++;
    }
    return seen >= 4;
  }

  /**
   * The perches to pick from: those in sight. When the frame can tell and none is, there are none: a bird or owl hidden in a crown is no animal to
   * anyone, so it keeps to the ground (under the tree, the open island) until a perch shows.
   */
  private sighted(a: Agent, list: readonly Perch[]): readonly Perch[] {
    return list.filter((p) => this.inSight(a, p));
  }

  /** Whether an animal resting now may stay. */
  private restOk(a: Agent, t: number): boolean {
    const e = a.leg.to;
    if (e.perch !== undefined) {
      const p = this.perchAt.get(e.perch);
      // A perch that has gone, moved, or come to be hidden behind leaves (the crown grew, the view turned) is left.
      if (!p || Math.hypot(p.x - e.x, p.z - e.z) > 0.05 || !this.inSight(a, p, true)) return false;
    } else if (!this.clear(a, e.x, e.z, e.alt)) return false;
    const [x, z, alt] = legAt(a.leg, t);
    return !this.covered(a, x, this.land.groundAt(x, z) + alt, z);
  }

  /** Where an animal is at a moment, as the end of a leg. */
  private endAt(a: Agent, t: number): End {
    const [x, z, alt] = legAt(a.leg, t);
    return t >= a.leg.t1 && a.leg.to.perch !== undefined ? { ...a.leg.to } : { x, z, alt };
  }

  private headingAt(leg: Leg, t: number): number {
    if (t < leg.tm) return turnTo(leg.h0, leg.h1, (t - leg.t0) / Math.max(1e-6, leg.tm - leg.t0));
    if (t < leg.t1) return leg.h1;
    return turnTo(leg.h1, leg.h2, (t - leg.t1) / 0.8);
  }

  /**
   * The way an animal faces once at rest, from the way it came. One whose look has `side` turns that share of its rests side-on or three-quarters
   * to the first camera (on +z), to the side it already leans, so its outline shows; the others stay as they came.
   */
  private settled(a: Agent, h: number, fly = false): number {
    const side = a.look.side ?? 0;
    if (fly || side <= 0) return h;
    const r = rng(hash32(a.seed, 0x51de + a.legs));
    if (r() >= side) return h;
    return (Math.sin(h) >= 0 ? 1 : -1) * (0.96 + 0.7 * r());
  }

  private restLeg(a: Agent, t: number, at: End, rest: number): Leg {
    const h = a.leg ? this.headingAt(a.leg, t) : this.settled(a, (hash32(a.seed, 7) / 4294967296) * TAU, at.alt >= AIR);
    return { t0: t, tm: t, t1: t, t2: t + rest, from: at, to: at, h0: h, h1: h, h2: h, arc: 0, hop: 0, hops: 0, bob: 0, fly: false, hover: at.alt >= AIR && at.perch === undefined, sit: false, strides: 0 };
  }

  /**
   * A visitor comes in: it stands a moment at the island's edge, facing in, then makes for a clear place a short way toward the middle and rests
   * there. Drawn from its own stream, so the same garden always sees it come the same way. The boxes on screen do not count on the way in: on a full
   * island the only way may be from the front, behind the composer, and once at rest it moves off as any animal does. False when no way in keeps
   * the rules (the caller then places it as any animal).
   */
  private arrive(a: Agent, t: number): boolean {
    const boxes = this.avoid;
    this.avoid = [];
    let came = this.wayIn(a, t);
    if (!came) {
      this.inOpen = false;
      came = this.wayIn(a, t);
      this.inOpen = true;
    }
    this.avoid = boxes;
    return came;
  }

  private wayIn(a: Agent, t: number): boolean {
    const L = this.land;
    const r = rng(hash32(a.seed, 0xa771));
    const rim = L.radius - 0.01;
    const first = r() * TAU;
    const STEPS = 24;
    for (let i = 0; i < STEPS; i++) {
      const ang = first + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (TAU / STEPS);
      const from: End = { x: Math.sin(ang) * rim, z: Math.cos(ang) * rim, alt: 0 };
      if (!this.clear(a, from.x, from.z, 0)) continue;
      const inward = wrapAngle(ang + Math.PI);
      a.leg = { ...this.restLeg(a, t, from, 0), h0: inward, h1: inward, h2: inward };
      for (let k = 0; k < 6; k++) {
        const far = 1.4 + 1.5 * r();
        const way = inward + (r() - 0.5) * 0.9;
        const to: End = { x: from.x + Math.sin(way) * far, z: from.z + Math.cos(way) * far, alt: 0 };
        const leg = this.tryLeg(a, t, from, to, { speed: a.look.speed * ARRIVE_PACE, fly: false, rest: 2.5 + 1.5 * r(), turn: ARRIVE_WAIT });
        if (!leg) continue;
        a.leg = leg;
        return true;
      }
    }
    return false;
  }

  /**
   * A visitor has come (at t): it glints from now, and each animal at rest on the ground, after a moment of its own, turns to where it is going
   * with a hop and watches a while. One walking, in the air or on a perch goes on as it was.
   */
  private hail(guest: Agent, t: number): void {
    guest.came = t;
    const to = guest.leg.to;
    for (const b of this.agents) {
      if (b === guest || t < b.leg.t1 || b.leg.to.alt >= AIR || b.leg.to.perch !== undefined) continue;
      const here = b.leg.to;
      if (Math.hypot(to.x - here.x, to.z - here.z) < 1e-3) continue;
      // It rises from the pose it rests in first, as at the end of any rest, and turns then (plan).
      b.greet = to;
      b.leg = { ...b.leg, t2: Math.min(b.leg.t2, t + REST_EASE) };
    }
  }

  /** The turn of an animal at rest toward a visitor, from time t: a moment of its own, a hop, and a while of watching. */
  private greeting(b: Agent, t: number, to: End): Leg {
    const r = rng(hash32(b.seed, 0x6e77));
    const here = this.endAt(b, t);
    const turned = t + GREET_WAIT * r() + 0.3;
    const h = Math.atan2(to.x - here.x, to.z - here.z);
    const hop = b.gait === "crawl" ? 0 : 0.1;
    return { ...this.restLeg(b, t, here, 0), tm: turned, t1: turned + (hop > 0 ? 0.45 : 0), t2: turned + 2.5 + 2 * r(), h1: h, h2: h, hop, hops: hop > 0 ? 1 : 0 };
  }

  /** A first place for an animal coming out: a perch for a percher, or somewhere clear on the ground, drawn from its own stream. */
  private spawn(a: Agent, t: number): void {
    const r = rng(hash32(a.seed, 0x5eed));
    const L = this.land;
    const perches = this.sighted(a, L.perches.filter((p) => this.clear(a, p.x, p.z, p.y - L.groundAt(p.x, p.z))));
    if ((a.gait === "perch" || a.gait === "fly") && perches.length > 0 && r() < 0.6) {
      const p = perches[Math.floor(r() * perches.length)];
      a.leg = this.restLeg(a, t, { x: p.x, z: p.z, alt: p.y - L.groundAt(p.x, p.z), perch: p.limb }, 1 + 2 * r());
      return;
    }
    const alt = a.gait === "flutter" ? 0.4 : 0;
    // A clear place it would not rest over an avoided box at, else the first clear place (it moves off at once).
    let fallback: End | undefined;
    for (let i = 0; i < 200; i++) {
      const ang = r() * TAU;
      const d = L.trunk + a.look.foot + 0.1 + (L.radius - L.trunk - a.look.foot - 0.2) * Math.sqrt(r());
      const x = Math.sin(ang) * d;
      const z = Math.cos(ang) * d;
      if (!this.clear(a, x, z, 0)) continue;
      fallback ??= { x, z, alt };
      if (this.covered(a, x, L.groundAt(x, z) + alt, z)) continue;
      a.leg = this.restLeg(a, t, { x, z, alt }, 0.5 + 2 * r());
      return;
    }
    if (fallback) {
      a.leg = this.restLeg(a, t, fallback, 0.5 + 2 * r());
      return;
    }
    a.leg = this.restLeg(a, t, { x: 0, z: L.trunk + 0.5, alt }, 1);
  }

  /**
   * A leg from `from` to `to` starting at t, if its whole path keeps the rules and it does not end over an avoided box. `relaxed` lets the path start
   * somewhere it should not be (an animal stepping off a new plant): it must only get clear and stay clear.
   */
  private tryLeg(a: Agent, t: number, from: End, to: End, o: { speed: number; fly: boolean; hover?: boolean; sit?: boolean; rest: number; relaxed?: boolean; turn?: number; restHeading?: number; arc?: number }): Leg | undefined {
    const L = this.land;
    if (!this.clear(a, to.x, to.z, to.alt, SAFE)) return undefined;
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const flat = Math.hypot(dx, dz);
    const len = Math.hypot(flat, to.alt - from.alt);
    const h0 = this.headingAt(a.leg, t);
    const h1 = flat > 0.02 ? Math.atan2(dx, dz) : h0;
    const turn = o.turn ?? Math.min(0.7, Math.abs(wrapAngle(h1 - h0)) / 3.5);
    const tm = t + turn;
    const t1 = tm + Math.max(0.3, len / o.speed);
    const H = HABITS[a.gait];
    const hopping = !o.fly && (a.gait === "hop" || a.gait === "fly");
    const leg: Leg = {
      t0: t,
      tm,
      t1,
      t2: t1 + o.rest,
      from,
      to,
      h0,
      h1,
      h2: o.restHeading ?? this.settled(a, h1, o.fly),
      arc: o.arc ?? (o.fly && from.perch === undefined && to.perch === undefined ? 0.15 + 0.2 * flat : o.fly ? 0.12 * flat : 0),
      hop: hopping ? (a.gait === "hop" ? 0.09 : 0.03) : 0,
      hops: hopping ? Math.max(1, Math.round(flat / H.stride)) : 0,
      bob: a.gait === "flutter" && o.fly ? 0.06 : 0,
      fly: o.fly,
      hover: o.hover ?? false,
      sit: o.sit ?? false,
      strides: Math.max(1, flat / H.stride),
    };
    // Walk the path: every point keeps the rules (once clear, when relaxed).
    const n = Math.max(12, Math.ceil(len / 0.03));
    // Until the path is well clear it may run along the edge of what is allowed (it starts there), but not past it, unless relaxed.
    let clearYet = false;
    for (let i = 0; i <= n; i++) {
      const [x, z, alt] = legAt(leg, tm + ((t1 - tm) * i) / n);
      if (this.clear(a, x, z, alt, SAFE)) clearYet = true;
      else if (clearYet || (!o.relaxed && !this.clear(a, x, z, alt))) return undefined;
    }
    const y = L.groundAt(to.x, to.z) + to.alt;
    if (this.covered(a, to.x, y, to.z)) return undefined;
    return leg;
  }

  /** The next leg for an animal from where it rests, at time t, drawn from its own stream. */
  private plan(a: Agent, t: number): Leg {
    const greet = a.greet;
    a.greet = undefined;
    if (greet) return this.greeting(a, t, greet);
    const r = rng(hash32(a.seed, a.legs++));
    const L = this.land;
    const H = HABITS[a.gait];
    const from = this.endAt(a, t);
    const relaxed = from.perch === undefined && !this.clear(a, from.x, from.z, from.alt);
    const speed = a.look.speed;
    const span = (lo: number, hi: number): number => lo + (hi - lo) * r();
    const perches = this.sighted(a, L.perches.filter((p) => p.limb !== from.perch && this.clear(a, p.x, p.z, p.y - L.groundAt(p.x, p.z))));
    const perchEnd = (p: Perch): End => ({ x: p.x, z: p.z, alt: p.y - L.groundAt(p.x, p.z), perch: p.limb });
    const flier = a.gait === "fly" || a.gait === "perch";
    const tries: (() => Leg | undefined)[] = [];

    // Back home after running off, if it is still a good place.
    const home = a.home;
    a.home = undefined;
    if (home) tries.push(() => this.tryLeg(a, t, from, home, { speed: speed * 1.5, fly: a.gait === "flutter", rest: span(H.rest[0], H.rest[1]), relaxed }));

    const underTree = (): Leg | undefined => {
      const ang = r() * TAU;
      const d = L.trunk + a.look.foot + 0.05 + 0.3 * r();
      const to: End = { x: Math.sin(ang) * d, z: Math.cos(ang) * d, alt: 0 };
      const air = from.alt >= AIR || from.perch !== undefined;
      return this.tryLeg(a, t, from, to, { speed: air ? speed * FLIGHT : speed, fly: air, sit: true, rest: span(H.underRest[0], H.underRest[1]), relaxed, restHeading: ang });
    };
    const wander = (air: boolean, altLo = 0, altHi = 0): Leg | undefined => {
      const ang = r() * TAU;
      const d = span(H.step[0], H.step[1]);
      // Drawn back toward the middle when near the edge.
      const pull = Math.hypot(from.x, from.z) > L.radius * 0.75 ? 0.5 : 0;
      const x = from.x * (1 - pull * 0.3) + Math.sin(ang) * d;
      const z = from.z * (1 - pull * 0.3) + Math.cos(ang) * d;
      const alt = air ? span(altLo, altHi) : 0;
      return this.tryLeg(a, t, from, { x, z, alt }, { speed: air ? speed : speed, fly: air, hover: air, sit: !air && r() < H.sit, rest: span(H.rest[0], H.rest[1]), relaxed });
    };
    const toPerch = (): Leg | undefined => {
      if (perches.length === 0) return undefined;
      const p = perches[Math.floor(r() * perches.length)];
      return this.tryLeg(a, t, from, perchEnd(p), { speed: speed * FLIGHT, fly: true, rest: a.gait === "perch" ? span(15, 40) : span(5, 15), relaxed });
    };
    const down = (): Leg | undefined => {
      const ang = Math.atan2(from.x, from.z) + (r() - 0.5) * 1.2;
      const d = Math.hypot(from.x, from.z) + (r() - 0.3) * 1.2;
      return this.tryLeg(a, t, from, { x: Math.sin(ang) * d, z: Math.cos(ang) * d, alt: 0 }, { speed: speed * FLIGHT, fly: true, rest: span(H.rest[0], H.rest[1]), relaxed });
    };

    const roll = r();
    for (let i = 0; i < TRIES; i++) {
      if (a.gait === "flutter") {
        if (from.alt < AIR) tries.push(() => wander(true, 0.3, 0.75));
        else if (roll < 0.3) tries.push(() => {
          const ang = r() * TAU;
          const d = span(0.4, 1.2);
          return this.tryLeg(a, t, from, { x: from.x + Math.sin(ang) * d, z: from.z + Math.cos(ang) * d, alt: 0 }, { speed, fly: true, rest: span(3, 8), relaxed });
        });
        else tries.push(() => wander(true, 0.3, 0.75));
      } else if (flier && from.perch !== undefined) {
        tries.push(roll < (a.gait === "perch" ? 0.6 : 0.5) ? toPerch : a.gait === "perch" ? underTree : down);
      } else if (flier && roll < (a.gait === "perch" ? 0.6 : 0.35) && perches.length > 0) {
        tries.push(toPerch);
      } else if (roll < H.under + (flier ? 0.35 : 0) && roll >= (flier ? 0.35 : 0)) {
        tries.push(underTree);
      } else {
        tries.push(() => wander(false));
      }
    }
    // Last, any way out at all, then staying put.
    tries.push(() => wander(false), () => wander(false), ...(flier ? [toPerch] : []), underTree);
    for (const attempt of tries) {
      const leg = attempt();
      if (leg) return leg;
    }
    if (relaxed || this.covered(a, from.x, L.groundAt(from.x, from.z) + from.alt, from.z)) {
      // Stuck where it should not be (on a plant, over a label): the nearest clear place, in widening rings.
      for (let d = 0.2; d <= 2; d += 0.2) {
        for (let k = 0; k < 16; k++) {
          const ang = (k / 16) * TAU;
          const leg = this.tryLeg(a, t, from, { x: from.x + Math.sin(ang) * d, z: from.z + Math.cos(ang) * d, alt: 0 }, { speed, fly: from.alt >= AIR, rest: 1, relaxed: true });
          if (leg) return leg;
        }
      }
    }
    return this.restLeg(a, t, from, 1 + r());
  }

  /** The animal's pose at a moment. */
  private poseOf(a: Agent, t: number): Pose {
    const leg = a.leg;
    const [x, z, alt] = legAt(leg, t);
    const resting = t >= leg.t1;
    return {
      id: a.id,
      x,
      y: this.land.groundAt(x, z) + alt,
      z,
      alt,
      heading: this.headingAt(leg, t),
      resting,
      perch: resting ? leg.to.perch : undefined,
      foot: a.look.foot,
      ...this.drawnAt(a, x, this.land.groundAt(x, z) + alt, z),
    };
  }

  /** Its height and size across as drawn at a place. */
  private drawnAt(a: Agent, x: number, y: number, z: number): { tall: number; size: number } {
    const b = this.drawnBoost(a, x, y, z);
    return { tall: a.tall * b, size: a.size * b };
  }

  /** Each part's map from its built place to the world, at a moment. */
  private partMats(a: Agent, t: number, boost = 1): Mat[] {
    const leg = a.leg;
    const [x, z, alt, s] = legAt(leg, t);
    const y = this.land.groundAt(x, z) + alt;
    const restIn = clamp01((t - leg.t1) / REST_EASE) * clamp01((leg.t2 - t) / REST_EASE);
    const moving = t > leg.tm && t < leg.t1 ? clamp01(Math.min(t - leg.tm, leg.t1 - t) / 0.25) : 0;
    const fly = leg.fly ? clamp01((t - leg.tm + 0.2) / 0.25) * (leg.hover ? 1 : clamp01((leg.t1 + 0.2 - t) / 0.25)) : leg.hover ? 1 : 0;
    const ph = (a.seed % 1000) / 159;
    const m: Motion = {
      t,
      move: moving,
      phase: leg.hops > 0 ? s * leg.hops : s * leg.strides,
      sit: (leg.sit ? 1 : a.gait === "crawl" ? 0.4 : 0) * restIn + (a.gait === "flutter" && leg.to.alt < AIR ? restIn : 0),
      fly,
      look: restIn * (0.55 * Math.sin(0.37 * t + ph) + 0.3 * Math.sin(0.91 * t + 2 * ph)),
      nod: a.gait === "fly" && leg.to.alt < AIR ? restIn * 0.7 * Math.max(0, Math.sin(1.7 * t + ph)) ** 8 : 0,
    };
    const rig = RIGS[a.id] ?? ((): ReturnType<Rig> => ({ body: still(), part: still }));
    const { body, part } = rig(m);
    const stand = (h: number): Mat => chain(moveBy(x, h, z), rotY(this.headingAt(leg, t)), scaleBy(a.scale * boost));
    const place = chain(stand(y), body);
    // What is round it and not of it stays level: the light on the ground under it, the motes at its height.
    return a.parts.map((p) => (p.aura ? chain(stand(p.aura === "ground" ? y - alt : y), part(p.name)) : p.name === "body" ? place : chain(place, about(p.pivot, part(p.name)))));
  }
}
