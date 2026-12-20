// The study tree's shape, worked out from the garden's seed and each subject's points (spec 2.2). Pure maths: nothing is drawn here and nothing is read or stored.
// The shape is continuous in points. Every random number is keyed by what it belongs to (the seed, the subject, the limb, the step along it) and never drawn from a shared stream, so one more point only lengthens what is already there.

import { hash32 } from "../world/world.ts";
import { add, dot, norm, perp, turn, UP, type V3 } from "./vec.ts";

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;

// ---- growth curve: every value here is a [DEFAULT] the owner can change ----

/** Trunk height: min(H_MAX, TRUNK_RATE * sqrt(all points)). 1 point is 1 focused minute, so the cap is reached at about 58 hours. */
export const TRUNK_RATE = 0.17;
export const H_MAX = 10;
/** Height of a new garden's sprout, before any point is earned. It is blended in, so the tree grows from the first point and the spec's curve holds to within a hundredth once the tree is ten hours old. */
export const SPROUT = 0.45;
/** Trunk radius at the foot as a share of its height, and the widest it gets. A short tree is a slender one. */
export const GIRTH_RATE = 0.08;
export const GIRTH_MAX = 0.9;
/** Bough length: BOUGH_RATE * sqrt(subject points), until the knee. */
export const BOUGH_RATE = 0.2;
/** Past the knee a bough still lengthens with every point, ever more slowly, and never reaches BOUGH_MAX. Its forks keep growing meanwhile. */
export const BOUGH_KNEE = 6.5;
export const BOUGH_MAX = 8.5;
/** A bough climbs toward the light for this long, then levels off over the next LEVEL_OVER and arches a little under its own weight. Long boughs grow outward, not up, so an old tree spreads instead of towering. */
const CLIMB_FOR = 3.5;
const LEVEL_OVER = 3;
/** Bough radius where it leaves the trunk: BOUGH_GIRTH + BOUGH_GIRTH_RATE * sqrt(subject points), never more than 0.8 of the trunk's there. */
const BOUGH_GIRTH = 0.1;
const BOUGH_GIRTH_RATE = 0.006;
/** World units between a bough's forks (spec 2.2: "forks every k cells"), and where the first one sits. */
export const FORK_EVERY = 1.35;
const FORK_FIRST = [1.15, 1.0];
/** How far a fork's place may wander along its limb. */
const FORK_JITTER = 0.3;
/** Longest a fork's own limb grows: boughs fork into branches, branches into twigs. */
export const BRANCH_MAX = 2.5;
export const TWIG_MAX = 1.2;
const BRANCH_RATE = 1.45;
const TWIG_RATE = 1.1;
/** Limbs fork twice at most: bough, branch, twig. */
export const MAX_DEPTH = 2;
/** Most points a subject counts, as in the world: a wild value cannot stall the build. */
export const MAX_POINTS = 1e10;

// ---- shape constants ----

/** Arc length between a limb's nodes. A limb's path up to any length never depends on how long the limb is. */
export const STEP = 0.22;
/** A limb shorter than this is not drawn yet. */
const MIN_LIMB = 0.02;
/** Height between the trunk's nodes, and how far its foot goes into the ground. */
const TRUNK_STEP = 0.18;
const TRUNK_FOOT = -0.3;
/** The trunk's tip stands this much above its nominal height. */
const TIP = 1.04;
/** Share of the intro's timeline the trunk takes to rise, and a limb takes per world unit. */
const TRUNK_SPAN = 0.3;
export const LIMB_SPAN = 0.045;
/** Leaf pad radius by limb depth, and the limb length at which a pad is full size. */
const PAD_R = [0.9, 0.78, 0.64];
const PAD_FULL = [2, 1.2, 0.6];
/** A new tree's tuft of leaves: its radius, and the bough length by which it has given way to the boughs' own leaves. */
export const SPROUT_TUFT = 0.4;
export const SPROUT_GONE = 1.4;
/** A label is shared among the pads within about this height of its crown's top, and a new limb counts in full once it is this long. */
export const ANCHOR_BAND = 0.2;
export const ANCHOR_BUD = 0.5;
/** Where boughs leave the trunk, as shares of its height: the first subject lowest. Many subjects start lower so they keep apart. */
const ATTACH_TOP = 0.95;
const ATTACH_LOW = 0.5;
const ATTACH_LOWEST = 0.3;
/**
 * Boughs alternate left and right by the subject's place in the order (spec 2.2). These are degrees toward the first camera, off the pure sideways line, for each side's boughs in turn,
 * so two boughs on one side never point the same way. The first two of each side are the placeholder tree's.
 */
const FAN_LEFT = [10, -30, 45, -60, 25, -45, 60, -15, 35, -70, 5, -50];
const FAN_RIGHT = [3, 29, -40, 55, -20, 42, -62, 12, -33, 68, -8, 48];

// Channels of the keyed random numbers: one per use, so no two uses share a number.
const C_WANDER = 1;
const C_FORK = 4;
const C_ROLL = 5;
const C_SPREAD = 6;
const C_PAD = 7;
const C_TWIG = 8;
const C_LEAN = 9;
const SALT_TRUNK = 0x7a11;
const SALT_BOUGH = 0xb0f5;

export interface SubjectIn {
  /** The subject's own id. Its bough's shape is keyed by it, so a rename or a new order never re-rolls the bough. Ids must differ. */
  key: string;
  /** The subject's growth points (spec 2.5). */
  points: number;
  /** Leaf density from 0 (bare twigs) to 1 (full): how recently the subject was studied. See leafDensity. */
  leaf: number;
}

export interface TreeIn {
  /** The garden's seed (tree.seed). */
  seed: number;
  /** Every subject in the user's order, archived ones included. A subject's place sets where its bough leaves the trunk. */
  subjects: SubjectIn[];
  /** All the garden's points (tree.total_points), when that is more than the subjects' own: a deleted subject's study still stands in the trunk. */
  total?: number;
}

export interface LimbNode {
  p: V3;
  /** Unit direction the limb runs in here. */
  t: V3;
  r: number;
  /** Arc length from the limb's base. */
  s: number;
  /** Place on the intro's 0 to 1 timeline at which this part grows in. */
  birth: number;
}

/** A pad of leaves on a limb's tip. */
export interface Pad {
  c: V3;
  r: number;
  birth: number;
  /** Leaf density, 0 to 1. */
  density: number;
}

export interface Limb {
  /** The same limb keeps its id for life, whatever the points and the order: it comes from the seed, the subject's key and the path of forks. */
  id: number;
  /** Index of the subject in the input. */
  subject: number;
  /** 0 is a subject's bough, 1 a branch off it, 2 a twig. */
  depth: number;
  len: number;
  nodes: LimbNode[];
  pad: Pad;
}

/** Where a subject's label goes, and when on the intro's timeline its bough is there to carry it. */
export interface Anchor {
  subject: number;
  at: V3;
  birth: number;
}

export interface TreeShape {
  height: number;
  /** Trunk radius at the foot, before its flare. */
  girth: number;
  trunk: LimbNode[];
  limbs: Limb[];
  /** The tuft of leaves at the tip of a new tree. It shrinks as the first bough grows and is gone once a bough is 1.4 long, about 50 minutes into one subject. */
  sprout: Pad | undefined;
  anchors: Anchor[];
  /** Length of the trunk and every limb together: the measure of how much tree there is. */
  wood: number;
  /** Highest point, leaves included, for framing. */
  top: number;
  /** Furthest any leaf stands from the trunk's foot, sideways. */
  reach: number;
}

// ---- keyed randomness ----

/** A string as a uint32 (FNV-1a). */
export function keyOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** A number in [0, 1) that belongs to one use (channel) of one step of one limb. */
const unit = (id: number, step: number, channel: number): number => hash32(hash32(id, step), channel) / 4294967296;

/** A bough's reach when its eased length is `len`: boughLength undone. */
function reachFor(len: number): number {
  if (len <= BOUGH_KNEE) return len;
  const room = BOUGH_MAX - BOUGH_KNEE;
  const over = Math.min(len - BOUGH_KNEE, room * (1 - 1e-12));
  return BOUGH_KNEE + (room * over) / (room - over);
}

/** Raw points as a usable number: NaN and negatives are 0, huge values stop at MAX_POINTS. */
const usable = (points: number): number => (points > 0 ? Math.min(points, MAX_POINTS) : 0);

// ---- growth curve ----

/** The trunk's height with no cap: the sprout's height at 0 points, the spec's a * sqrt(total) soon after. */
const rise = (total: number): number => Math.sqrt(SPROUT * SPROUT + TRUNK_RATE * TRUNK_RATE * usable(total));

/** Trunk height for all the garden's points. */
export function trunkHeight(total: number): number {
  return Math.min(H_MAX, rise(total));
}

/** Trunk radius at the foot. It keeps thickening after the height has reached its cap. */
export function trunkGirth(total: number): number {
  return Math.min(GIRTH_MAX, GIRTH_RATE * rise(total));
}

/** Bough length for one subject's points: the spec's b * sqrt(points) up to the knee, then easing toward BOUGH_MAX. Always growing, never jumping. */
export function boughLength(points: number): number {
  const x = BOUGH_RATE * Math.sqrt(usable(points));
  if (x <= BOUGH_KNEE) return x;
  // The same slope on both sides of the knee, and a gain for every point however old the tree.
  const room = BOUGH_MAX - BOUGH_KNEE;
  return BOUGH_KNEE + (room * (x - BOUGH_KNEE)) / (x - BOUGH_KNEE + room);
}

/**
 * Leaf density for a subject, 0 to 1 (spec 2.2): how full its leaves are from the last 7 days of study.
 * minutes holds the focused minutes of each of the last 7 days, today first. Three days or more without study thin the bough to bare twigs; nothing dies, and one session brings leaves back.
 */
export function leafDensity(minutes: readonly number[]): number {
  const days = minutes.slice(0, 7).map((m) => (m > 0 ? m : 0));
  const idle = days.findIndex((m) => m > 0);
  // Not studied all week, or left alone for 3 days or more: bare twigs, with a trace of green if the week saw any study at all.
  if (idle < 0) return 0;
  if (idle >= 3) return 0.08;
  // Two hours over the week fill the bough. Each day away thins it more than the last, so the third day's bare twigs do not come from nowhere.
  const week = days.reduce((sum, m) => sum + m, 0);
  const fill = Math.min(1, week / 120);
  return (0.45 + 0.55 * fill) * [1, 0.75, 0.45][idle];
}

// ---- the shape ----

/** Share of the trunk's height at which the bough of subject `order` of `count` leaves it. */
export function attachShare(order: number, count: number): number {
  // A lone bough is the tree's crown: it leaves from the top, so the trunk does not stand bare above it.
  if (count <= 1) return ATTACH_TOP;
  // Up to 4 subjects use the upper half of the trunk. Each one more starts a little lower.
  const low = Math.max(ATTACH_LOWEST, ATTACH_LOW - 0.02 * Math.max(0, count - 4));
  return low + ((ATTACH_TOP - low) * order) / (count - 1);
}

/** Direction a subject's bough sets out in: left for even places in the order, right for odd, fanned front to back, climbing more the higher it sits. */
export function boughDirection(order: number, count: number): V3 {
  const lift = count <= 1 ? 1 : order / (count - 1);
  const turnOf = order >> 1;
  const right = order % 2 === 1;
  const fan = (right ? FAN_RIGHT : FAN_LEFT)[turnOf % FAN_LEFT.length];
  // 0 degrees faces the first camera. Left is negative.
  const az = (right ? 90 - fan : fan - 90) * RAD;
  const el = (16 + 30 * lift) * RAD;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
}

/** Grows one limb and the limbs that fork from it. `reach` is how long the limb would be with nothing to stop it; a bough's real length eases off past the knee while its forks go on growing from the reach. */
function growLimb(limbs: Limb[], id: number, subject: number, depth: number, start: V3, dir: V3, reach: number, len: number, r0: number, birth0: number, density: number): number {
  if (len < MIN_LIMB) return 0;
  const whole = Math.floor(len / STEP + 1e-9);
  // Segment k runs from node k in direction d[k]. Each direction comes from the one before plus a wander keyed by its step, so the path up to any length is fixed.
  const at: V3[] = [start];
  const d: V3[] = [dir];
  const side: V3[] = [perp(dir)];
  for (let k = 1; k <= whole + 1; k++) {
    at.push(add(at[k - 1], d[k - 1], STEP));
    const prev = d[k - 1];
    // Limbs reach for the light, with a little wander. Far along a bough the reaching gives way to its weight.
    const climb = 0.02 * Math.max(-0.5, Math.min(1, 1 - (k * STEP - CLIMB_FOR) / LEVEL_OVER));
    const next = norm([
      prev[0] + (unit(id, k, C_WANDER) - 0.5) * 0.1,
      prev[1] + climb + (unit(id, k, C_WANDER + 1) - 0.5) * 0.07,
      prev[2] + (unit(id, k, C_WANDER + 2) - 0.5) * 0.1,
    ]);
    d.push(next);
    side.push(norm(add(side[k - 1], next, -dot(side[k - 1], next))));
  }
  const radius = (s: number): number => r0 * (1 - (0.8 * s) / len) + 0.025;
  const placeAt = (s: number): V3 => {
    const k = Math.min(whole, Math.floor(s / STEP + 1e-9));
    return add(at[k], d[k], s - k * STEP);
  };
  const nodes: LimbNode[] = [];
  for (let k = 0; k <= whole; k++) nodes.push({ p: at[k], t: d[k], r: radius(k * STEP), s: k * STEP, birth: birth0 + k * STEP * LIMB_SPAN });
  const tipBirth = birth0 + len * LIMB_SPAN;
  // The tip is its own node unless the limb ends on one.
  if (len - whole * STEP > 1e-6) nodes.push({ p: placeAt(len), t: d[whole], r: radius(len), s: len, birth: tipBirth });
  const tip = nodes[nodes.length - 1];

  const size = Math.min(1, 0.2 + (0.8 * len) / PAD_FULL[depth]);
  const padR = PAD_R[depth] * (0.92 + 0.16 * unit(id, 0, C_PAD)) * size;
  limbs.push({ id, subject, depth, len, nodes, pad: { c: add(tip.p, UP, 0.12 * size), r: padR, birth: tipBirth, density } });
  let wood = len;

  if (depth < MAX_DEPTH) {
    const roll0 = unit(id, 0, C_ROLL) * TAU;
    // A branch forks once. A bough forks all along, every FORK_EVERY.
    const most = depth === 0 ? Infinity : 1;
    for (let j = 0; j < most; j++) {
      const s = FORK_FIRST[depth] + j * FORK_EVERY + FORK_JITTER * unit(id, j, C_FORK);
      if (s >= len) break;
      const k = Math.min(whole, Math.floor(s / STEP + 1e-9));
      // Golden angle around the limb: forks never stack on one side.
      const out = turn(side[k], d[k], roll0 + 2.4 * (j + 1));
      const away = turn(d[k], out, (40 + 18 * unit(id, j, C_SPREAD)) * RAD);
      // A fork starts at nothing and grows with the reach its parent has gained since it appeared, so it never pops in at full size.
      const past = Math.max(0, reach - (depth === 0 ? reachFor(s) : s));
      const child = depth === 0 ? Math.min(BRANCH_MAX, BRANCH_RATE * Math.sqrt(past)) : Math.min(TWIG_MAX - 0.3 * unit(id, j, C_TWIG), TWIG_RATE * Math.sqrt(past));
      wood += growLimb(limbs, hash32(id, j + 1), subject, depth + 1, placeAt(s), norm(add(away, UP, 0.4)), child, child, radius(s) * 0.7, birth0 + s * LIMB_SPAN, density);
    }
  }
  return wood;
}

/** The whole tree for these subjects. The same input always gives the same shape. */
export function treeShape(input: TreeIn): TreeShape {
  const seed = input.seed >>> 0;
  const met = new Map<number, number>();
  const subjects = input.subjects.map((s) => {
    // Two subjects with one key would share their limbs' ids, so a repeat is told apart by how often the key came before.
    const key = keyOf(s.key);
    const repeat = met.get(key) ?? 0;
    met.set(key, repeat + 1);
    return { key: repeat ? hash32(key, repeat) : key, points: usable(s.points), leaf: Math.min(1, Math.max(0, s.leaf > 0 ? s.leaf : 0)) };
  });
  const total = Math.max(usable(input.total ?? 0), subjects.reduce((sum, s) => sum + s.points, 0));
  const height = trunkHeight(total);
  const girth = trunkGirth(total);
  const top = height * TIP;

  const trunkId = hash32(seed, SALT_TRUNK);
  const a1 = unit(trunkId, 0, C_LEAN) * TAU;
  const a2 = unit(trunkId, 1, C_LEAN) * TAU;
  // The trunk leans a little more the higher it goes. Its line at a height never depends on how tall the tree is, so growing never bends what is already there.
  const axis = (y: number): V3 => {
    const lean = 0.0375 * Math.max(0, y);
    return [lean * Math.sin(y * 0.5 + a1), y, lean * 0.73 * Math.sin(y * 0.42 + a2)];
  };
  const radius = (y: number): number => girth * (1 - 0.82 * (Math.max(0, y) / top) ** 0.8);
  const born = (y: number): number => 0.02 + (TRUNK_SPAN * Math.max(0, y)) / height;
  const node = (y: number): LimbNode => ({
    p: axis(y),
    t: norm([axis(y + 0.05)[0] - axis(y - 0.05)[0], 0.1, axis(y + 0.05)[2] - axis(y - 0.05)[2]]),
    // The foot flares into the ground.
    r: radius(y) + girth * 0.8 * Math.exp(-Math.max(0, y) * 2.2),
    s: y - TRUNK_FOOT,
    birth: born(y),
  });
  const trunk: LimbNode[] = [];
  for (let k = 0; TRUNK_FOOT + k * TRUNK_STEP < top - 1e-6; k++) trunk.push(node(TRUNK_FOOT + k * TRUNK_STEP));
  trunk.push(node(top));

  const limbs: Limb[] = [];
  const anchors: Anchor[] = [];
  let wood = height;
  const boughSalt = hash32(seed, SALT_BOUGH);
  subjects.forEach((s, i) => {
    const reach = BOUGH_RATE * Math.sqrt(s.points);
    const len = boughLength(s.points);
    const y = height * attachShare(i, subjects.length);
    // A bough thickens with its own subject's points alone, so study in one subject never thins another's bough.
    const r0 = Math.min(radius(y) * 0.8, BOUGH_GIRTH + BOUGH_GIRTH_RATE * Math.sqrt(s.points));
    const first = limbs.length;
    wood += growLimb(limbs, hash32(boughSalt, s.key), i, 0, axis(y), boughDirection(i, subjects.length), reach, len, r0, born(y), s.leaf);
    if (limbs.length === first) return;
    // The label rides just above the highest leaves of the subject's crown. Picking the one highest pad would make the label leap across the crown
    // the moment another limb overtakes it, so the pads near the top share it by how close to the top they are, and a newborn limb comes in at no weight.
    let crest = -Infinity;
    for (let k = first; k < limbs.length; k++) crest = Math.max(crest, limbs[k].pad.c[1] + limbs[k].pad.r);
    const at: V3 = [0, 0, 0];
    let birth = 0;
    let sum = 0;
    for (let k = first; k < limbs.length; k++) {
      const { pad, len: grown } = limbs[k];
      const w = Math.exp((pad.c[1] + pad.r - crest) / ANCHOR_BAND) * Math.min(1, grown / ANCHOR_BUD);
      at[0] += w * pad.c[0];
      at[1] += w * (pad.c[1] + pad.r * 0.42 + 0.75);
      at[2] += w * pad.c[2];
      birth += w * pad.birth;
      sum += w;
    }
    if (sum > 0) anchors.push({ subject: i, at: [at[0] / sum, at[1] / sum, at[2] / sum], birth: birth / sum });
  });

  // A new tree is a sprout with a tuft of plain leaves at its tip. The tuft gives way as the first bough gets going, instead of vanishing at the first point,
  // so the first minutes of study never make the plant smaller.
  let longest = 0;
  for (const l of limbs) if (l.depth === 0) longest = Math.max(longest, l.len);
  const tuft = SPROUT_TUFT * (1 - Math.min(1, longest / SPROUT_GONE) ** 4);
  const sprout: Pad | undefined = tuft > 0.03 ? { c: add(axis(top), UP, 0.05), r: tuft, birth: born(top), density: 1 } : undefined;
  let crown = top;
  let reach = girth;
  for (const pad of sprout ? [sprout, ...limbs.map((l) => l.pad)] : limbs.map((l) => l.pad)) {
    crown = Math.max(crown, pad.c[1] + pad.r);
    reach = Math.max(reach, Math.hypot(pad.c[0], pad.c[2]) + pad.r);
  }
  return { height, girth, trunk, limbs, sprout, anchors, wood, top: crown, reach };
}

/**
 * Ids of the limbs where the tree has just grown, from `before` to `after`: every limb that is new, and for each subject that grew the one limb that gained the most.
 * A whole crown lengthens a hair with every point; this names the place worth a glint (spec 2.2: the newest growth flashes once).
 */
export function newestGrowth(before: TreeShape | undefined, after: TreeShape): Set<number> {
  const was = new Map<number, number>();
  for (const l of before?.limbs ?? []) was.set(l.id, l.len);
  const newest = new Set<number>();
  const best = new Map<number, { id: number; gain: number }>();
  for (const l of after.limbs) {
    const old = was.get(l.id);
    if (old === undefined) {
      newest.add(l.id);
      continue;
    }
    const gain = l.len - old;
    const lead = best.get(l.subject);
    if (gain > 1e-9 && (!lead || gain > lead.gain)) best.set(l.subject, { id: l.id, gain });
  }
  for (const lead of best.values()) newest.add(lead.id);
  return newest;
}
