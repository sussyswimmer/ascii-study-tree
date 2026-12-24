// Builds a mesh from a list of things to draw (island, flowers, specks, and the grown world's plots with their scenery), and the study tree's mesh from its shape. Vertices carry their own growth, tone and light.

import { type Biome, type FlowerSpec, groundAt as landAt, hash32, HEAD_ROOM, outlineAt, type Plot, type PropSpec, type Species, SPECIES, type TreeSpec } from "../world/world.ts";
import type { Limb, LimbNode, Pad, TreeShape } from "./tree.ts";
import { add, clamp01, cross, dot, mix3, mul, norm, perp, sub, turn, UP, type V3 } from "./vec.ts";

export type { V3 } from "./vec.ts";

/** Colours per ramp. A vertex picks its colour by a place along its ramp, so a petal can fade from base to tip. */
export const TONES = 12;
/** Thinnest tube that still lands on the sample grid at the home zoom. */
const MIN_R = 0.032;
/** Radius of the island the garden stands on, and how far its rim sits below its middle. */
const ISLAND = 5.3;
const RIM_DROP = 0.5;
const RAD = Math.PI / 180;
const TAU = Math.PI * 2;

/** Vertex kinds: solid is lit on its outer face, a sheet on both, a speck glows, a bush shades with its whole clump. */
export const SOLID = 0;
export const SHEET = 1;
export const SPECK = 2;
export const BUSH = 3;

export interface Mesh {
  verts: number;
  /** Resting place, xyz per vertex. */
  pos: Float32Array;
  /** Where the vertex starts its growth. */
  from: Float32Array;
  /** Bezier control between from and pos. Flowers pass through a bud shape on the way. */
  via: Float32Array;
  nrm: Float32Array;
  /** Grow value (0 to 1) at which the vertex appears. */
  birth: Float32Array;
  /** Grow it takes to travel from `from` to `pos`. */
  span: Float32Array;
  /** Baked light from 0 (buried) to 1 (open to the sky). Rims go a little over 1. */
  ao: Float32Array;
  /** How far the wind moves the vertex, in world units. */
  sway: Float32Array;
  /** Step of the frame's wind table the vertex follows. */
  gust: Uint8Array;
  /** Place along the ramp, scaled to 0..TONES-1. */
  tone: Float32Array;
  kind: Uint8Array;
  tris: number;
  index: Uint32Array;
  /** Ramp of each triangle. */
  ramp: Uint16Array;
  /** Vertices drawn as single dots, and the ramp of each. */
  dots: Uint32Array;
  dotRamp: Uint16Array;
  /** Highest and lowest points, for framing. Measured, since boughs wander on their way up. */
  top: number;
  floor: number;
  /** A ball that holds every vertex, sway included, so a mesh out of view is skipped whole. */
  ball: [x: number, y: number, z: number, radius: number];
  /** 1 on the vertices of the newest growth, which glint once when it arrives. Only a tree that has just grown carries it. */
  fresh?: Uint8Array;
  /** This mesh's own grow value, for a part that grows in on its own while the garden is open (a new base plant). Without it the frame's. */
  grow?: number;
  /** Extra light on the whole mesh, for a part that has just arrived (a new base plant). The frame's glint lights only `fresh` vertices. */
  glint?: number;
  /**
   * Where a moving part stands this frame (an animal's body, head or wing): a rotation and a move, 12 numbers, the rows of the rotation then the move.
   * Its vertices and normals are turned and moved by it after growth and sway. The 3 x 3 part is a turn times one uniform scale; normals are brought back
   * to unit length after it. Its ball is then
   * the caller's to keep in world space. Without it the mesh stands where it was built.
   */
  pose?: Float32Array;
  /**
   * Drawn cut out (1 to 254, one number per thing): the cells just around what this mesh shows, where something further back shows, are left black, a
   * one-cell outline that lifts a small thing (an animal) off a busy ground. Meshes with the same number share one outline; two things with different
   * numbers are outlined against each other too.
   */
  halo?: number;
  /**
   * The share of its light this mesh is drawn with (under 1: it stands back). Without it, all of it. The widget's picture draws the branches it is not
   * looking at this way; the garden never sets it.
   */
  dim?: number;
}

/** Steps in the wind's sine table. A vertex only looks up its own. */
export const WIND_STEPS = 64;
/** Every colour ramp made so far: rgb (0 to 1), TONES colours per ramp, as they glow on black. All meshes share it, so a cached plot keeps its colours. */
export const PALETTE: number[] = [];
const rampOf = new Map<string, number>();

type Surf = (u: number, v: number) => V3;
/** Maps a place on a surface to its tone along the ramp and its baked light. */
type LookAt = (u: number, v: number) => [tone: number, ao: number];

/** Small seeded generator (mulberry32): the same seed always gives the same numbers. */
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

// ---- builder state: plain arrays while building, typed arrays once done ----

const fresh = () => ({
  pos: [] as number[],
  from: [] as number[],
  via: [] as number[],
  nrm: [] as number[],
  birth: [] as number[],
  span: [] as number[],
  ao: [] as number[],
  sway: [] as number[],
  phase: [] as number[],
  tone: [] as number[],
  kind: [] as number[],
  fresh: [] as number[],
  index: [] as number[],
  ramp: [] as number[],
  dots: [] as number[],
  dotRamp: [] as number[],
});
let out = fresh();
let rand = rng(1);
/** Share of the island's mesh density that flowers are built with. A plot's small flowers need fewer triangles to look the same. */
let fine = 1;
/** Degrees the next flower head's colours are turned by. */
let hue = 0;
/** 1 while the newest growth is being built: its vertices are marked to glint. */
let mark = 0;
/** Baked light is scaled by this while a base plant is built: rarer plants are built brighter, so their top shades lift toward white. 1 for everything else. */
let bright = 1;
/** Mesh rows or columns after `fine`. Counts across a sheet stay even, so its middle line survives. */
const cut = (n: number, even = false): number => (fine === 1 ? n : even ? Math.max(2, Math.round((n * fine) / 2) * 2) : Math.max(2, Math.round(n * fine)));

interface Attr {
  birth: number;
  span: number;
  tone: number;
  ao: number;
  sway: number;
  kind: number;
}

/** Wind phase of a place. It follows position, so neighbours move together like one gust. */
const gustAt = (p: V3): number => p[0] * 0.45 + p[2] * 0.35 + p[1] * 0.2;

/** Adds a vertex and returns its index. */
function vert(p: V3, from: V3, n: V3, a: Attr, via: V3 = mix3(from, p, 0.5)): number {
  out.pos.push(p[0], p[1], p[2]);
  out.from.push(from[0], from[1], from[2]);
  out.via.push(via[0], via[1], via[2]);
  out.nrm.push(n[0], n[1], n[2]);
  out.birth.push(a.birth);
  out.span.push(a.span);
  out.ao.push(a.ao * bright);
  out.sway.push(a.sway);
  out.phase.push(gustAt(p));
  out.tone.push(clamp01(a.tone) * (TONES - 1));
  out.kind.push(a.kind);
  out.fresh.push(mark);
  return out.kind.length - 1;
}

/** Joins rows of vertices, laid out one row after another from `first`, into triangles. */
function stitch(first: number, rows: number, perRow: number, ramp: number, closed: boolean): void {
  const across = closed ? perRow : perRow - 1;
  for (let i = 0; i + 1 < rows; i++) {
    for (let j = 0; j < across; j++) {
      const a = first + i * perRow + j;
      const b = first + i * perRow + ((j + 1) % perRow);
      out.index.push(a, b, a + perRow, b, b + perRow, a + perRow);
      out.ramp.push(ramp, ramp);
    }
  }
}

export function hex(c: string): V3 {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** A ramp of TONES colours stepping through the stops, first to last. Returns the ramp's number. The same stops always give the same ramp, so the palette stops growing. */
function ramp(stops: V3[]): number {
  const key = stops.join();
  const known = rampOf.get(key);
  if (known !== undefined) return known;
  for (let i = 0; i < TONES; i++) {
    const x = (i / (TONES - 1)) * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(x));
    PALETTE.push(...mix3(stops[k], stops[k + 1], x - k));
  }
  rampOf.set(key, PALETTE.length / 3 / TONES - 1);
  return PALETTE.length / 3 / TONES - 1;
}
const GREY = norm([1, 1, 1]);
/** A ramp from hex stops, turned around the grey axis by the hue in force. */
const hexRamp = (stops: string[]): number => ramp(stops.map(hex).map((c) => (hue ? (turn(c, GREY, hue * RAD).map(clamp01) as V3) : c)));
const flat = (c: string): number => hexRamp([c, c]);

/** Wind reach at a place: more with height and with distance from the trunk. */
const windAt = (p: V3): number => 0.0011 * p[1] * p[1] + 0.008 * Math.hypot(p[0], p[2]);

/** Height of the island's top at a distance from its middle. */
const groundAt = (r: number): number => -RIM_DROP * (r / ISLAND) ** 2;
/** Height of the island's top at a distance from its middle, for things that stand on it (base plants). */
export const islandGround = groundAt;
/** How far the island's rim lies from its middle toward an angle (0 points to +z, pi/2 to +x): it wanders a little, so the island is not a perfect disc. */
export const islandRim = (a: number): number => ISLAND * (1 + 0.04 * Math.sin(a * 3 + 1) + 0.025 * Math.sin(a * 7));
/** The island's rim where it lies furthest out, and the turf's height at the rim: the edge of the ground the opening camera keeps in sight (camera.ts, Bounds.edge). */
export const ISLAND_EDGE: readonly [reach: number, height: number] = [Math.max(...Array.from({ length: 720 }, (_, i) => islandRim((i / 720) * Math.PI * 2))), -RIM_DROP];
/**
 * Height of the island's turf at a place, as it is built: the dome is stretched out to the wandering rim, so toward a far stretch of rim it lies a little
 * higher than islandGround says. For what must lie on the turf to the centimetre (a decoration's water). Nothing past the rim.
 */
export function islandTop(x: number, z: number): number | undefined {
  const r = Math.hypot(x, z);
  const rim = islandRim(Math.atan2(x, z));
  return r <= rim ? groundAt((ISLAND * r) / rim) : undefined;
}

// ---- primitives ----

interface Node {
  p: V3;
  t: V3;
  r: number;
  birth: number;
  sway: number;
  /** Part of the newest growth. */
  fresh?: boolean;
}

interface TubeOpt {
  span: number;
  /** Ridges running the length, and how deep they cut. */
  ridges?: number;
  amp?: number;
  /** Root lobes that swell the foot. */
  roots?: number;
  /** Where the tube grows out from. Without it each ring swells from its own centre. */
  origin?: V3;
  /** Sides around the tube. Without it they follow the tube's width. */
  sides?: number;
  /** Ground level at the tube's foot, for the root lobes. The island's is 0. */
  foot?: number;
  /** Keeps the bark's tones in place while the tube thickens and gains sides: the study tree is rebuilt as it grows, and must not shimmer. */
  steady?: boolean;
}

/** Most sides a tube has. A steady tube draws its tones for this many, whatever it uses. */
const MAX_SIDES = 20;

/** A tube along the nodes. Each side keeps one tone for its whole length, which reads as the grain of bark. */
function tube(nodes: Node[], tones: number, o: TubeOpt): void {
  const widest = Math.max(...nodes.map((n) => n.r));
  const sides = o.sides ?? Math.max(4, Math.min(MAX_SIDES, Math.round(4 + widest * 28)));
  const lanes = o.steady ? MAX_SIDES : sides;
  const lane = (side: number): number => (o.steady ? Math.floor((side * MAX_SIDES) / sides) : side);
  const grain = Array.from({ length: lanes }, () => rand());
  const twist = rand() * TAU;
  const amp = o.amp ?? 0;
  const first = out.kind.length;
  let n = perp(nodes[0].t);
  for (const a of nodes) {
    // Carry the frame along the tube so the rings never twist against each other.
    n = norm(add(n, a.t, -dot(n, a.t)));
    const bn = cross(a.t, n);
    const fleck = o.steady ? Array.from({ length: MAX_SIDES }, () => rand()) : undefined;
    mark = a.fresh ? 1 : 0;
    for (let s = 0; s < sides; s++) {
      const th = (s / sides) * TAU;
      const wave = th * (o.ridges ?? 0) + twist + Math.sin(a.p[1] * 1.3) * 0.5;
      const ridge = o.ridges ? Math.sin(wave) : 0;
      const lobe = o.roots ? 0.6 * Math.exp(-Math.max(0, a.p[1] - (o.foot ?? 0)) * 2.2) * Math.max(0, Math.cos(th * o.roots + twist)) : 0;
      const r = Math.max(MIN_R, a.r) * (1 + amp * ridge + lobe);
      const radial = add(mul(n, Math.cos(th)), bn, Math.sin(th));
      const tangent = add(mul(n, -Math.sin(th)), bn, Math.cos(th));
      vert(add(a.p, radial, r), o.origin ?? a.p, norm(add(radial, tangent, -amp * (o.ridges ?? 0) * 0.7 * Math.cos(wave))), {
        birth: a.birth,
        span: o.span,
        tone: 0.5 + 0.28 * ridge + (grain[lane(s)] - 0.5) * 0.5 + ((fleck ? fleck[lane(s)] : rand()) - 0.5) * 0.14,
        ao: o.roots ? 0.6 + 0.4 * clamp01((a.p[1] - (o.foot ?? 0)) / 1.2) : 1,
        sway: a.sway,
        kind: SOLID,
      });
    }
  }
  mark = 0;
  stitch(first, nodes.length, sides, tones, true);
}

/** A small eight-faced bead: anthers, buds. */
function bead(c: V3, r: number, tones: number, origin: V3, birth: number, sway: number): void {
  const first = out.kind.length;
  const dirs: V3[] = [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
  for (const d of dirs) vert(add(c, d, r), origin, d, { birth, span: 0.12, tone: 0.5 + 0.4 * d[1], ao: 1, sway, kind: SOLID });
  for (let k = 0; k < 4; k++) {
    out.index.push(first + k, first + ((k + 1) % 4), first + 4, first + k, first + ((k + 1) % 4), first + 5);
    out.ramp.push(tones, tones);
  }
}

interface SheetOpt {
  origin: V3;
  birth: number;
  span: number;
  sway: number;
  kind?: number;
  /** The shape the sheet passes through on its way out from the origin. */
  bud?: Surf;
  /** Centre of the clump the sheet belongs to. Its normals lean away from it. */
  clump?: V3;
  /** The sheet closes on itself across v, like a bell. */
  closed?: boolean;
}

/** A surface as a grid of nu by nv quads. u runs 0 to 1 along it, v runs -1 to 1 across it. */
function sheet(open: Surf, nu: number, nv: number, tones: number, look: LookAt, o: SheetOpt): void {
  const first = out.kind.length;
  const perRow = o.closed ? nv : nv + 1;
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j < perRow; j++) {
      const u = i / nu;
      const v = (j / nv) * 2 - 1;
      const p = open(u, v);
      // Take the normal a little inside the edge, where the surface is not pinched to a point.
      const un = Math.min(0.95, Math.max(0.04, u));
      const vn = o.closed ? v : Math.min(0.95, Math.max(-0.95, v));
      const q = open(un, vn);
      let n = norm(cross(sub(open(un + 0.02, vn), q), sub(open(un, vn + 0.02), q)));
      if (o.clump) n = norm(add(mul(n, 0.3), norm(sub(p, o.clump)), 0.7));
      const [tone, ao] = look(u, v);
      const via = o.bud ? add(mul(o.bud(u, v), 2), mix3(o.origin, p, 0.5), -1) : undefined;
      vert(p, o.origin, n, { birth: o.birth, span: o.span, tone, ao, sway: o.sway, kind: o.kind ?? SHEET }, via);
    }
  }
  stitch(first, nu + 1, perRow, tones, o.closed ?? false);
}

interface LeafOpt {
  clump?: V3;
  ao?: number;
  /** Quads along the blade. */
  nu?: number;
}

/** A drooping leaf blade that unfurls from its base. Its fold is a mesh edge, so the two halves light apart and the midrib shows. */
function leaf(base: V3, axis: V3, len: number, wide: number, birth: number, tones: number, sway: number, tint: number, o: LeafOpt = {}): void {
  const side = norm(cross(axis, Math.abs(axis[1]) > 0.95 ? [1, 0, 0] : UP));
  const face = cross(side, axis);
  const hw = len * wide;
  const droop = 0.2 + rand() * 0.3;
  const fold = 0.5;
  const surf: Surf = (u, v) => {
    const w = hw * Math.sin(Math.PI * clamp01(u) ** 0.7) ** 0.85;
    return add(add(add(base, axis, len * u), side, v * w), face, fold * Math.abs(v) * w - droop * len * u * u);
  };
  const lit = o.ao ?? 1;
  // One tone per leaf, brightening to the tip, with a darker midrib: each leaf stays one stroke.
  sheet(surf, o.nu ?? 4, 2, tones, (u, v) => [tint + 0.45 * u - (v === 0 ? 0.16 : 0), lit * (0.62 + 0.38 * u)], {
    origin: base,
    birth,
    span: 0.08,
    sway,
    kind: o.clump ? BUSH : SHEET,
    clump: o.clump,
  });
}

interface PetalShape {
  len: number;
  /** Half width at the widest point. */
  hw: number;
  /** Lean away from the flower's axis at the base and at the tip, in degrees. Past 90 curls back. */
  tilt: [number, number];
  /** How late the lean arrives: above 1 keeps the petal straight and curls the tip. */
  pw: number;
  /** Cross curve. Positive lifts the edges toward the upper face. */
  cup: number;
  ruffle: number;
  outline: (u: number) => number;
  /** How far the tip is cut back between its three teeth, as a share of the length. */
  notch?: number;
}

/** One petal as a surface: a lean profile along its length, a cupped cross section, a ruffled edge. */
function petalSurf(base: V3, h: V3, rho: V3, q: PetalShape, phase: number): Surf {
  const tau = cross(h, rho);
  const STEPS = 16;
  const t0 = q.tilt[0] * RAD;
  const t1 = q.tilt[1] * RAD;
  const R = [0];
  const Z = [0];
  for (let k = 1; k <= STEPS + 2; k++) {
    const th = t0 + (t1 - t0) * Math.min(1, (k - 0.5) / STEPS) ** q.pw;
    R.push(R[k - 1] + (Math.sin(th) * q.len) / STEPS);
    Z.push(Z[k - 1] + (Math.cos(th) * q.len) / STEPS);
  }
  return (u0, v) => {
    // A toothed tip: the petal stops short between its teeth.
    const u = clamp01(u0) * (q.notch ? 1 - q.notch * (1 - Math.abs(Math.cos(v * Math.PI * 1.5))) : 1);
    const x = u * STEPS;
    const k = Math.floor(x);
    const f = x - k;
    const th = t0 + (t1 - t0) * u ** q.pw;
    const w = q.hw * q.outline(u);
    const lift = q.cup * w * v * v + q.ruffle * w * Math.abs(v) * Math.sin(u * 9 + phase + v * 2);
    const r = R[k] + (R[k + 1] - R[k]) * f - Math.cos(th) * lift;
    const z = Z[k] + (Z[k + 1] - Z[k]) * f + Math.sin(th) * lift;
    return add(add(add(base, rho, r), h, z), tau, v * w);
  };
}

/** A petal that opens from a tight bud. Its margin and tip get a pale, bright rim on top of `look`. */
function petal(base: V3, h: V3, rho: V3, q: PetalShape, budTilt: [number, number], tones: number, birth: number, sway: number, look: LookAt, nu = 10, nv = 6): void {
  const phase = rand() * TAU;
  const open = petalSurf(base, h, rho, q, phase);
  const bud = petalSurf(base, h, rho, { ...q, len: q.len * 0.6, hw: q.hw * 0.45, tilt: budTilt }, phase);
  const rimmed: LookAt = (u, v) => {
    const [tone, ao] = look(u, v);
    const edge = Math.max(clamp01((Math.abs(v) - 0.5) / 0.5), clamp01((u - 0.82) / 0.18)) ** 2;
    return [tone + 0.16 * edge, ao * (1 + 0.3 * edge)];
  };
  sheet(open, cut(nu), cut(nv, true), tones, rimmed, { origin: base, birth, span: 0.17, sway, bud });
}

const lance = (u: number): number => Math.sin(Math.PI * u ** 0.75) ** 0.9;
const oblong = (u: number): number => Math.sqrt(1 - u ** 6) * Math.min(1, 0.35 + 4 * u);
const ovate = (u: number): number => Math.sin(Math.PI * u ** 0.85) ** 0.55;
const round = (u: number): number => Math.sin(Math.PI * u ** 1.1) ** 0.4;
/** Widens from a narrow foot and ends square, for petals with a cut or toothed tip. */
const wedge = (u: number): number => Math.min(1, 0.2 + 1.3 * u);
const fan = (u: number): number => 0.14 + 0.86 * u ** 1.5;

// ---- flower heads: c is the centre, h the way the flower faces, size scales the whole head ----

type Head = (c: V3, h: V3, size: number, birth: number, sway: number, petals: string[], accent: string[]) => void;

/** Six long pointed petals that curl back, a dark throat, a deep stripe down each, six stamens and a pistil. */
const lily: Head = (c, h, size, birth, sway, petals, accent) => {
  const tones = hexRamp(petals);
  const filament = flat(accent[0]);
  const anther = flat(accent[1]);
  const rho = perp(h);
  for (let k = 0; k < 6; k++) {
    const inner = k % 2;
    const q: PetalShape = { len: (1.55 - inner * 0.1) * size, hw: (0.25 + inner * 0.05) * size, tilt: [30 + inner * 5, 110], pw: 1.7, cup: 0.5, ruffle: 0.07, outline: lance };
    petal(c, h, turn(rho, h, k * 60 * RAD), q, [3, 12], tones, birth + k * 0.005, sway,
      (u, v) => [u < 0.07 ? 0 : 0.22 + 0.3 * u + 0.3 * v * v - (v === 0 ? 0.1 : 0), (0.35 + 0.65 * clamp01(u * 2.4)) * (1 - inner * 0.1)], 14, 6);
  }
  for (let k = 0; k < 7; k++) {
    // The seventh is the pistil: straight up the middle and a little longer.
    const away = k < 6 ? turn(rho, h, (k * 60 + 30) * RAD) : h;
    const reach = k < 6 ? 0.92 : 1.12;
    const along = (s: number): V3 => add(add(c, h, reach * size * s), away, k < 6 ? (0.3 * s * s + 0.05 * s) * size : 0);
    const nodes = [0, 0.34, 0.67, 1].map((s): Node => ({ p: along(s), t: norm(sub(along(s + 0.05), along(s - 0.05))), r: 0.02 * size, birth: birth + 0.05, sway }));
    tube(nodes, filament, { span: 0.14, origin: c });
    bead(along(1.03), (k < 6 ? 0.085 : 0.06) * size, k < 6 ? anther : filament, c, birth + 0.06, sway);
  }
};

/** A flat ring of narrow white rays in two layers around a domed golden disc. */
const daisy: Head = (c, h, size, birth, sway, petals, accent) => {
  const tones = hexRamp(petals);
  const disc = hexRamp(accent);
  const rho = perp(h);
  const tau = cross(h, rho);
  const rays = 17;
  for (let k = 0; k < rays; k++) {
    const back = k % 2;
    const away = turn(rho, h, (k / rays) * TAU);
    const q: PetalShape = { len: (1.0 + back * 0.08) * size, hw: 0.125 * size, tilt: [74 + back * 8, 90 + back * 8], pw: 1, cup: 0.3, ruffle: 0.05, outline: oblong };
    petal(add(c, away, 0.26 * size), h, away, q, [2, 14], tones, birth + back * 0.02, sway,
      (u) => [0.3 + 0.7 * u ** 0.5, (0.5 + 0.5 * clamp01(u * 2)) * (1 - back * 0.3)], 6, 2);
  }
  const R = 0.36 * size;
  sheet((u, v) => {
    const r = R * Math.sin((u * Math.PI) / 2);
    return add(add(add(c, h, 0.2 * size * Math.cos((u * Math.PI) / 2) + 0.02), rho, r * Math.cos(v * Math.PI)), tau, r * Math.sin(v * Math.PI));
  }, cut(5), cut(14, true), disc, (u) => [u * 0.8 + rand() * 0.25, 1.05 - 0.25 * u], { origin: c, birth, span: 0.14, sway, closed: true });
};

/** Six broad petals in two whorls, closed into an egg-shaped cup with pointed tips. */
const tulip: Head = (c, h, size, birth, sway, petals) => {
  const tones = hexRamp(petals);
  const rho = perp(h);
  for (let k = 0; k < 6; k++) {
    const inner = k % 2;
    const q: PetalShape = { len: (1.8 - inner * 0.12) * size, hw: 0.6 * size, tilt: [74, -14], pw: 0.55, cup: 0.8, ruffle: 0.04, outline: ovate };
    petal(add(c, h, inner * 0.04), h, turn(rho, h, k * 60 * RAD), q, [42, -30], tones, birth + inner * 0.02, sway,
      (u, v) => [0.08 + 0.72 * u ** 1.3 + 0.1 * Math.abs(v), (0.5 + 0.5 * u) * (1 - inner * 0.22)], 10, 6);
  }
};

/** A rolled spiral of petal with a bright upper edge, held in a cup of broad outer petals. */
const rose: Head = (c, h, size, birth, sway, petals) => {
  const tones = hexRamp(petals);
  const rho = perp(h);
  const tau = cross(h, rho);
  const turns = 3.1;
  // u winds outward along the spiral, v climbs the wall from its foot to its edge.
  const coil = (k: number): Surf => (u, v) => {
    const a = u * turns * TAU;
    const s = (v + 1) / 2;
    const scallop = 1 + 0.07 * Math.sin(a * 2.6);
    const r = k * (0.05 + 0.5 * u ** 0.85) * (0.4 + 0.6 * s ** 1.6) * scallop;
    const z = k * (0.2 + (0.78 - 0.22 * u) * s) * scallop;
    return add(add(add(c, h, z), rho, r * Math.cos(a)), tau, r * Math.sin(a));
  };
  sheet(coil(size), cut(84), cut(4, true), tones, (u, v) => {
    const s = (v + 1) / 2;
    return [0.1 + 0.35 * u + 0.5 * s ** 3, (0.22 + 0.78 * s ** 2) * (0.7 + 0.3 * u) * (v === 1 ? 1.35 : 1)];
  }, { origin: c, birth: birth + 0.02, span: 0.17, sway, bud: coil(size * 0.4) });
  const outer = 7;
  for (let k = 0; k < outer; k++) {
    const f = k / (outer - 1);
    const away = turn(rho, h, k * 2.4);
    const q: PetalShape = { len: (0.82 + 0.3 * f) * size, hw: (0.5 + 0.16 * f) * size, tilt: [38 + 22 * f, 52 + 66 * f], pw: 2.2, cup: 0.9 - 0.3 * f, ruffle: 0.1, outline: round };
    petal(add(c, away, (0.3 + 0.1 * f) * size), h, away, q, [2, 6], tones, birth + f * 0.03, sway,
      (u) => [0.25 + 0.5 * u ** 1.4 + 0.08 * f, 0.4 + 0.6 * u], 8, 6);
  }
};

/** A hanging bell with a flared, six-lobed lip. */
const bell: Head = (c, h, size, birth, sway, petals) => {
  const tones = hexRamp(petals);
  const rho = perp(h);
  const tau = cross(h, rho);
  const wide = (u: number): number => 0.07 + 0.2 * (1 - (1 - u) ** 3) + 0.2 * u ** 8;
  const surf = (k: number): Surf => (u, v) => {
    const a = v * Math.PI;
    const r = k * wide(u) * (1 + 0.22 * u ** 6 * Math.cos(a * 6));
    return add(add(add(c, h, k * 1.25 * u), rho, r * Math.cos(a)), tau, r * Math.sin(a));
  };
  sheet(surf(size), cut(8), cut(18, true), tones, (u) => [0.15 + 0.6 * u + (u > 0.9 ? 0.25 : 0), (0.8 + 0.2 * u) * (u > 0.9 ? 1.3 : 1)], { origin: c, birth, span: 0.17, sway, bud: surf(0.35 * size), closed: true });
};

/** A small dome on a flower's middle: an eye or a seed pod, pale on top. */
function dome(c: V3, h: V3, R: number, rise: number, tones: number, birth: number, sway: number): void {
  const rho = perp(h);
  const tau = cross(h, rho);
  sheet((u, v) => {
    const r = R * Math.sin((u * Math.PI) / 2);
    return add(add(add(c, h, rise * Math.cos((u * Math.PI) / 2)), rho, r * Math.cos(v * Math.PI)), tau, r * Math.sin(v * Math.PI));
  }, cut(3), cut(8, true), tones, (u) => [0.85 - 0.6 * u + rand() * 0.15, 1.05 - 0.25 * u], { origin: c, birth, span: 0.14, sway, closed: true });
}

/** Six broad crinkled petals in a shallow bowl, black at the foot, around a pale green seed pod. */
const poppy: Head = (c, h, size, birth, sway, petals, accent) => {
  const tones = hexRamp(petals);
  const rho = perp(h);
  for (let k = 0; k < 6; k++) {
    const inner = k % 2;
    const q: PetalShape = { len: (1.1 - inner * 0.12) * size, hw: 0.7 * size, tilt: [52 - inner * 10, 76 - inner * 12], pw: 1, cup: 0.4, ruffle: 0.2, outline: round };
    petal(c, h, turn(rho, h, k * 60 * RAD), q, [10, -8], tones, birth + inner * 0.02, sway,
      (u, v) => [u < 0.3 ? 0 : 0.3 + 0.58 * u + 0.1 * v * v, (0.5 + 0.5 * clamp01(u * 2)) * (1 - inner * 0.15)], 8, 6);
  }
  dome(add(c, h, 0.04 * size), h, 0.2 * size, 0.26 * size, hexRamp(accent), birth + 0.03, sway);
};

/** Eight broad flat petals with squared, toothed tips in one ring around a small golden eye. */
const cosmos: Head = (c, h, size, birth, sway, petals, accent) => {
  const tones = hexRamp(petals);
  const rho = perp(h);
  for (let k = 0; k < 8; k++) {
    const back = k % 2;
    const away = turn(rho, h, (k / 8) * TAU);
    const q: PetalShape = { len: 1.02 * size, hw: 0.33 * size, tilt: [76 + back * 6, 84 + back * 8], pw: 1, cup: 0.25, ruffle: 0.06, outline: wedge, notch: 0.14 };
    // Each petal is pleated along its length, deep in colour at the foot and pale at the teeth.
    petal(add(c, away, 0.15 * size), h, away, q, [4, 16], tones, birth + back * 0.015, sway,
      (u, v) => [0.1 + 0.8 * u ** 0.8 - 0.1 * Math.abs(Math.sin(v * Math.PI * 1.5)), (0.55 + 0.45 * clamp01(u * 2)) * (1 - back * 0.2)], 6, 6);
  }
  dome(c, h, 0.21 * size, 0.14 * size, hexRamp(accent), birth, sway);
};

/** Three broad falls that arch out and hang, each with a golden beard, under three pale standards closed into a flame. */
const iris: Head = (c, h, size, birth, sway, petals) => {
  const tones = hexRamp(petals);
  const rho = perp(h);
  for (let k = 0; k < 3; k++) {
    const fall: PetalShape = { len: 1.2 * size, hw: 0.44 * size, tilt: [45, 172], pw: 1.2, cup: -0.25, ruffle: 0.12, outline: ovate };
    petal(c, h, turn(rho, h, k * 120 * RAD), fall, [6, 14], tones, birth, sway,
      (u, v) => [u < 0.5 && Math.abs(v) < 0.4 ? 0 : 0.2 + 0.28 * u + 0.12 * v * v, 0.55 + 0.45 * clamp01(u * 2.5)], 10, 6);
    const standard: PetalShape = { len: 1.15 * size, hw: 0.46 * size, tilt: [38, -18], pw: 0.7, cup: 0.7, ruffle: 0.1, outline: ovate };
    petal(add(c, h, 0.05 * size), h, turn(rho, h, (k * 120 + 60) * RAD), standard, [10, -12], tones, birth + 0.02, sway,
      (u) => [0.55 + 0.4 * u, 0.65 + 0.35 * u], 8, 6);
  }
};

/** A frilly wheel of flared, deep-toothed florets around a dark tufted heart. */
const cornflower: Head = (c, h, size, birth, sway, petals, accent) => {
  const tones = hexRamp(petals);
  const heart = hexRamp(accent);
  const rho = perp(h);
  const florets = 10;
  for (let k = 0; k < florets; k++) {
    const up = k % 2;
    const away = turn(rho, h, (k / florets) * TAU);
    const q: PetalShape = { len: (0.92 + 0.14 * up) * size, hw: 0.31 * size, tilt: [52 + up * 10, 70 + up * 12], pw: 1, cup: 0.5, ruffle: 0.14, outline: fan, notch: 0.3 };
    petal(add(c, away, 0.12 * size), h, away, q, [5, 10], tones, birth + up * 0.02, sway, (u) => [0.08 + 0.82 * u, 0.5 + 0.5 * u], 5, 6);
  }
  for (let k = 0; k < 7; k++) {
    const q: PetalShape = { len: (0.56 - 0.02 * k) * size, hw: 0.11 * size, tilt: [6 + 4 * k, 16 + 6 * k], pw: 1, cup: 0.3, ruffle: 0, outline: lance };
    petal(c, h, turn(rho, h, k * 2.4), q, [2, 6], heart, birth + 0.03, sway, (u) => [0.25 + 0.7 * u, 0.8 + 0.2 * u], 3, 2);
  }
};

/** A spire of drooping bells with pale lips, largest at the foot and tapering to green buds. */
const foxglove: Head = (c, h, size, birth, sway, petals, accent) => {
  const tones = hexRamp(petals);
  const green = hexRamp(accent);
  const rho = perp(h);
  const at = (s: number): V3 => add(c, h, 1.7 * size * s);
  tube([0, 0.5, 1].map((s): Node => ({ p: at(s), t: h, r: (0.04 - 0.02 * s) * size, birth: birth + 0.04 * s, sway })), green, { span: 0.1, sides: 4, origin: c });
  const bells = 10;
  for (let k = 0; k < bells; k++) {
    const s = k / bells;
    // The golden angle carries the bells round the spire, so none hangs straight over another.
    const dir = norm(add(mul(turn(rho, h, k * 2.4), 0.9), h, -0.5));
    const a = perp(dir);
    const b = cross(dir, a);
    const foot = at(0.06 + 0.8 * s);
    const surf = (m: number): Surf => (u, v) => {
      const r = m * (0.14 + 0.3 * (1 - (1 - u) ** 2) + 0.14 * u ** 6);
      return add(add(add(foot, dir, m * 0.95 * u), a, r * Math.cos(v * Math.PI)), b, r * Math.sin(v * Math.PI));
    };
    const big = size * (0.64 - 0.34 * s);
    sheet(surf(big), cut(4), cut(8, true), tones, (u) => [0.18 + 0.45 * u + (u > 0.8 ? 0.3 : 0), (0.75 + 0.25 * u) * (u > 0.8 ? 1.25 : 1)],
      { origin: foot, birth: birth + 0.02 + 0.05 * s, span: 0.15, sway, bud: surf(big * 0.35), closed: true });
  }
  for (let k = 0; k < 3; k++) bead(at(0.88 + 0.06 * k), (0.09 - 0.02 * k) * size, green, c, birth + 0.08, sway);
};

/** A round ball of small pointed florets on a bare stem. */
const allium: Head = (c, h, size, birth, sway, petals) => {
  const tones = hexRamp(petals);
  const rho = perp(h);
  const tau = cross(h, rho);
  const R = 0.62 * size;
  const heart = add(c, h, R);
  const at = (d: V3, r: number): V3 => add(add(add(heart, rho, d[0] * r), h, d[1] * r), tau, d[2] * r);
  // A dark core keeps the ball from being seen through.
  sheet((u, v) => at([Math.sin(u * Math.PI) * Math.cos(v * Math.PI), Math.cos(u * Math.PI), Math.sin(u * Math.PI) * Math.sin(v * Math.PI)], 0.6 * R),
    cut(4), cut(8, true), tones, () => [0.15, 0.75], { origin: c, birth, span: 0.12, sway, kind: SOLID, closed: true });
  const florets = cut(56);
  for (let j = 0; j < florets; j++) {
    const y = 1 - ((j + 0.5) / florets) * 2;
    const ring = Math.sqrt(1 - y * y);
    const d: V3 = [ring * Math.cos(j * 2.4), y, ring * Math.sin(j * 2.4)];
    const base = at(d, 0.5 * R);
    leaf(base, norm(sub(at(d, R), base)), 0.5 * R, 0.5, birth + 0.02 + 0.04 * rand(), tones, sway, 0.3 + rand() * 0.5, { ao: 0.85 + 0.3 * clamp01((y + 0.7) / 1.4), nu: 2 });
  }
};

interface Foliage {
  count: number;
  len: number;
  /** Half width as a share of the length. */
  wide: number;
  /** Stretch of the stem the leaves sit on, 0 at the ground and 1 at the head. */
  lo: number;
  hi: number;
  /** How steeply the leaves rise. */
  lift: number;
}

/** Where a flower stands and how it is built there. */
interface Stand {
  base: V3;
  /** The way the stem curves, flat on the ground. */
  away: V3;
  /** The way the head tips to show its face, flat on the ground. */
  face: V3;
  /** Stem tilt from upright, in radians. */
  lean: number;
  /** Grow value at which the stem starts to rise. */
  start: number;
  /** Stem, leaf and sway size against the island's flowers, which are 1. */
  girth: number;
  /** Sides of the stem, when not the ones its girth gives: a quiet wild flower keeps its full-size stem's count, so its random stream stays as it was. */
  sides?: number;
}

interface Flower {
  head: Head;
  /** Degrees around the trunk. 0 faces the first camera, 90 is to its right. */
  az: number;
  dist: number;
  tall: number;
  size: number;
  /** How far the head leans over to show its face, in degrees. */
  nod: number;
  /** Hanging species carry several heads along an arching stem. */
  hang?: boolean;
  petals: string[];
  accent: string[];
  leaves: Foliage;
}

const LILY_LEAVES: Foliage = { count: 7, len: 0.95, wide: 0.13, lo: 0.12, hi: 0.8, lift: 0.7 };
const DAISY_LEAVES: Foliage = { count: 5, len: 0.7, wide: 0.3, lo: 0.02, hi: 0.1, lift: 0.5 };
const TULIP_LEAVES: Foliage = { count: 2, len: 2.1, wide: 0.15, lo: 0.03, hi: 0.08, lift: 2.4 };
const ROSE_LEAVES: Foliage = { count: 5, len: 0.6, wide: 0.42, lo: 0.2, hi: 0.8, lift: 0.5 };
const BELL_LEAVES: Foliage = { count: 4, len: 1.7, wide: 0.07, lo: 0.02, hi: 0.06, lift: 2.6 };
const POPPY_LEAVES: Foliage = { count: 5, len: 0.8, wide: 0.28, lo: 0.02, hi: 0.2, lift: 0.6 };
const COSMOS_LEAVES: Foliage = { count: 7, len: 0.7, wide: 0.08, lo: 0.1, hi: 0.75, lift: 0.9 };
const IRIS_LEAVES: Foliage = { count: 4, len: 2.0, wide: 0.09, lo: 0.02, hi: 0.06, lift: 3.2 };
const CORNFLOWER_LEAVES: Foliage = { count: 6, len: 0.6, wide: 0.1, lo: 0.1, hi: 0.7, lift: 1.0 };
const FOXGLOVE_LEAVES: Foliage = { count: 6, len: 0.9, wide: 0.34, lo: 0.02, hi: 0.12, lift: 0.45 };
const ALLIUM_LEAVES: Foliage = { count: 3, len: 1.3, wide: 0.1, lo: 0.02, hi: 0.05, lift: 1.4 };
const EYE = ["#fff06a", "#ffc21a", "#e07a00"];
const POD = ["#2c3c14", "#7c9438", "#dcdc7a"];
const TUFT = ["#2a0a3a", "#6a1a8a", "#b04ad0"];
const SPIRE = ["#174a20", "#2f8a3c", "#9ad06a"];

// Tall ones stand behind, short ones in front, and the arc straight ahead of the camera stays clear of the trunk.
// Heads are sized by what the first camera sees: a kind with a wide face gets a smaller size, and a flower in front a smaller one than its like at the back, so no head outweighs the rest.
const FLOWERS: Flower[] = [
  { head: rose, az: -80, dist: 4.7, tall: 1.0, size: 0.74, nod: 50, leaves: ROSE_LEAVES, petals: ["#3a0010", "#8e0024", "#e00a3c", "#ff4a70", "#ffb0c0"], accent: [] },
  { head: cosmos, az: -41, dist: 4.6, tall: 1.4, size: 0.78, nod: 52, leaves: COSMOS_LEAVES, petals: ["#7a0a50", "#d82a8a", "#ff62b4", "#ff9ed2", "#ffe0f2"], accent: EYE },
  { head: poppy, az: -17, dist: 4.6, tall: 1.2, size: 0.9, nod: 48, leaves: POPPY_LEAVES, petals: ["#0c0406", "#a80a10", "#f02414", "#ff5a2c", "#ffa66a"], accent: POD },
  { head: daisy, az: 19, dist: 4.6, tall: 1.3, size: 0.72, nod: 54, leaves: DAISY_LEAVES, petals: ["#8f88c8", "#e4e0f8", "#ffffff"], accent: EYE },
  { head: cornflower, az: 42, dist: 4.55, tall: 1.4, size: 0.83, nod: 46, leaves: CORNFLOWER_LEAVES, petals: ["#101a70", "#2038d0", "#3c68ff", "#78a4ff", "#cfe0ff"], accent: TUFT },
  { head: tulip, az: 80, dist: 4.7, tall: 1.1, size: 1.05, nod: 8, leaves: TULIP_LEAVES, petals: ["#7a5a00", "#d8a800", "#ffd420", "#fff06a", "#fffbd0"], accent: [] },
  { head: lily, az: -55, dist: 2.95, tall: 2.4, size: 0.9, nod: 55, leaves: LILY_LEAVES, petals: ["#f6e27a", "#d03a00", "#ff7a10", "#ffb04a", "#fff0c0"], accent: ["#fff2c0", "#6a2a08"] },
  { head: lily, az: 55, dist: 2.95, tall: 2.5, size: 0.9, nod: 60, leaves: LILY_LEAVES, petals: ["#c8e070", "#c0085a", "#ff2a86", "#ff86be", "#fff0f6"], accent: ["#dff5b0", "#c2560e"] },
  { head: allium, az: -103, dist: 4.3, tall: 1.9, size: 1.75, nod: 0, leaves: ALLIUM_LEAVES, petals: ["#3a1272", "#7a3ac8", "#b070ff", "#dcb4ff", "#f8ecff"], accent: [] },
  { head: foxglove, az: -160, dist: 3.8, tall: 1.5, size: 1.3, nod: 5, leaves: FOXGLOVE_LEAVES, petals: ["#4a0a44", "#b0248a", "#e85ab4", "#ffa2da", "#fff0fa"], accent: SPIRE },
  { head: iris, az: 155, dist: 3.9, tall: 3.2, size: 1.25, nod: 12, leaves: IRIS_LEAVES, petals: ["#ffd040", "#2a1470", "#5632cc", "#9478ff", "#e4dcff"], accent: [] },
  { head: tulip, az: 123, dist: 4.2, tall: 3.3, size: 1.2, nod: 10, leaves: TULIP_LEAVES, petals: ["#5a0610", "#d0141e", "#ff3a2c", "#ff7a3a", "#ffd24a"], accent: [] },
  { head: bell, az: 88, dist: 4.7, tall: 3.9, size: 0.85, nod: 0, hang: true, leaves: BELL_LEAVES, petals: ["#3a4ce0", "#5a7cff", "#8fb0ff", "#dce8ff"], accent: [] },
];

/** A species' colours, leaves and the head size its stem and leaves are drawn for. A plot's flower takes all of these from one pattern. */
type Pattern = Omit<Flower, "az" | "dist">;
/** The island's flower of a kind in other colours. Nothing if the island has none of that kind. */
const wild = (head: Head, petals: string[], accent: string[]): Pattern[] => FLOWERS.filter((f) => f.head === head).slice(0, 1).map((f) => ({ ...f, petals, accent }));
/** Colourways that grow only out in the world. With the island's own flowers they are the patterns a plot's flower is built from. */
const WILD: Pattern[] = [
  ...wild(daisy, ["#e08a00", "#ffc81a", "#fff08a"], ["#b8742a", "#7a4212", "#3a1c08"]),
  ...wild(rose, ["#6a2410", "#d0603a", "#ff9a6a", "#ffc8a0", "#fff4e4"], []),
  ...wild(tulip, ["#2a0a52", "#6a2fc4", "#a468ff", "#cfa8ff", "#f6eaff"], []),
  ...wild(poppy, ["#1a0a04", "#d04a00", "#ff8a10", "#ffb83a", "#ffe890"], POD),
  ...wild(poppy, ["#2a0a1a", "#d0507a", "#ff8aa8", "#ffc4d0", "#fff4f4"], POD),
  ...wild(cosmos, ["#a0105a", "#f060a8", "#ffc0e0", "#fff0f8", "#ffffff"], EYE),
  ...wild(cosmos, ["#3a0018", "#8a0a3a", "#c8145a", "#f04a8a", "#ff9ac0"], EYE),
  ...wild(iris, ["#b05a00", "#c89a00", "#f0c81a", "#ffe45a", "#fff8c0"], []),
  ...wild(iris, ["#ffc830", "#3a5ac0", "#8aa8f0", "#d0e0ff", "#ffffff"], []),
  ...wild(cornflower, ["#5a0a40", "#b02a80", "#e860b0", "#ffa0d4", "#ffe0f2"], TUFT),
  ...wild(foxglove, ["#8a7a50", "#e0d8b0", "#fff8e0", "#ffffff"], SPIRE),
  ...wild(allium, ["#5a6a5a", "#b8c8b8", "#f0f8f0", "#ffffff"], []),
];

function flower(f: Omit<Flower, "az" | "dist">, stand: Stand, stemTones: number, leafTones: number): void {
  const { base, away, start, girth } = stand;
  const rise = f.tall * Math.cos(stand.lean);
  const tilt = f.tall * Math.sin(stand.lean);
  const RISE = 0.13;
  // Hanging stems climb, then arch over so the bells clear the stem.
  const at = (s: number): V3 =>
    f.hang
      ? add(add(add(base, UP, f.tall * Math.sin(s * 2.4)), away, f.tall * 0.6 * s * s), away, tilt * s)
      : add(add(add(base, UP, rise * s), away, f.tall * 0.1 * s * s), away, tilt * s);
  const tangent = (s: number): V3 => norm(sub(at(s + 0.01), at(s - 0.01)));
  const swayAt = (s: number): number => (0.012 + 0.07 * s * s) * girth;

  const nodes: Node[] = [];
  const segs = cut(12);
  for (let k = 0; k <= segs; k++) {
    const s = k / segs;
    nodes.push({ p: at(s), t: tangent(s), r: (0.075 - 0.03 * s) * girth, birth: start + RISE * s, sway: swayAt(s) });
  }
  tube(nodes, stemTones, { span: 0.06, sides: stand.sides });

  const spin = rand() * TAU;
  for (let k = 0; k < f.leaves.count; k++) {
    const s = f.leaves.lo + ((f.leaves.hi - f.leaves.lo) * k) / Math.max(1, f.leaves.count - 1);
    const axis = norm(add(turn(away, UP, spin + k * 2.4), UP, f.leaves.lift));
    leaf(at(s), axis, f.leaves.len * girth * (0.85 + rand() * 0.3), f.leaves.wide, start + RISE * s, leafTones, swayAt(s), rand() * 0.3, { nu: cut(6) });
  }

  if (f.hang) {
    // Bells hang in a row under the arch, each a little to one side so none hides the next.
    for (let k = 0; k < 4; k++) {
      const s = 0.5 + k * 0.155;
      const drop = norm(add([0, -1, 0], turn(away, UP, (k % 2 ? 1 : -1) * 1.2), 0.22));
      const p = at(s);
      const c = add(p, drop, (0.25 + (k % 2) * 0.3) * girth);
      const stalk: Node[] = [p, c].map((q) => ({ p: q, t: drop, r: 0.02, birth: start + RISE * s, sway: swayAt(s) }));
      tube(stalk, stemTones, { span: 0.05, origin: p });
      f.head(c, drop, f.size * (1 - k * 0.08), start + RISE * s + 0.04 + k * 0.015, swayAt(s) * 1.3, f.petals, f.accent);
    }
    return;
  }
  const h = norm(add(mul(UP, Math.cos(f.nod * RAD)), stand.face, Math.sin(f.nod * RAD)));
  f.head(at(1), h, f.size, start + RISE, swayAt(1), f.petals, f.accent);
}

// ---- tree ----

interface Look {
  wood: number;
  leaf: number;
}

/** Leaves a pad of this size and density carries. */
const leavesOf = (q: Pad): number => 64 * q.r * q.r * q.density ** 1.5;

/**
 * A pad of leaves on a twig tip: a dome of blades over a dark core, lit as one mass so the crown reads as separate clusters. Its leaf density runs from 0 (bare twigs) to 1 (full).
 * `thin` is the share of its leaves to draw, for a tree with more leaves than a frame can afford.
 */
function pad(q: Pad, look: Look, thin = 1): void {
  const { c, r, birth } = q;
  const full = q.density ** 1.5;
  const tint = rand() * 0.2;
  const spin = rand() * TAU;
  const sway = windAt(c) * 1.2;
  const heart = add(c, UP, -0.25 * r);
  // Bare twigs fan out under the leaves. They show when a subject has been left alone.
  for (let k = 0; k < 5; k++) {
    const a = spin + k * 2.4;
    const d = norm([Math.cos(a), 0.5 + 0.3 * rand(), Math.sin(a)]);
    const twig: Node[] = [c, add(c, d, 0.55 * r)].map((p, i) => ({ p, t: d, r: 0.03 - 0.01 * i, birth, sway, fresh: mark === 1 }));
    const held = mark;
    tube(twig, look.wood, { span: 0.05, origin: c, sides: 5 });
    mark = held;
  }
  // The core keeps the pad from being seen through.
  const core = 0.5 * r * full;
  if (core > 0.12) {
    sheet((u, v) => {
      const ring = Math.sin(u * Math.PI);
      return add(c, [core * ring * Math.cos(v * Math.PI), core * 0.8 * Math.cos(u * Math.PI) + 0.05, core * ring * Math.sin(v * Math.PI)], 1);
    }, 5, 8, look.leaf, () => [0.2 + tint * 0.5, 0.6], { origin: c, birth: birth + 0.01, span: 0.06, sway, kind: BUSH, clump: heart, closed: true });
  }
  const count = Math.round(leavesOf(q) * thin);
  for (let j = 0; j < count; j++) {
    // Leaves run from the top of the dome down to just under its waist.
    const y = 1 - ((j + 0.5) / count) * 1.6;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const a = spin + j * 2.4;
    const dir: V3 = [ring * Math.cos(a), y, ring * Math.sin(a)];
    const base = add(c, [dir[0] * r * 0.5, dir[1] * r * 0.42, dir[2] * r * 0.5], 1);
    // Leaves lie half along the dome, tips up, like shingles: seen from outside they show their faces, not their edges.
    const along = norm(sub(UP, mul(dir, dir[1])));
    const axis = norm(add(add(mul(dir, 0.6), along, 0.6), [rand() - 0.5, rand() - 0.5, rand() - 0.5], 0.5));
    leaf(base, axis, (0.5 + rand() * 0.3) * Math.sqrt(r / 0.7), 0.45, birth + 0.01 + rand() * 0.04, look.leaf, sway, 0.12 + tint + rand() * 0.22, { clump: heart, ao: 0.58 + 0.42 * clamp01((y + 0.6) / 1.3) });
  }
}

/** Subject pigments are mixed for paper. On black they are pushed up to full strength so they glow. */
function glow(c: V3): V3 {
  return mix3(mul(c, 1 / Math.max(c[0], c[1], c[2], 1e-6)), [1, 1, 1], 0.1);
}

/** A subject's colour (hex) as its leaves and its label glow on black: rgb, 0 to 1. */
export const subjectGlow = (color: string): V3 => glow(hex(color));

const BARK = ["#2e1c10", "#6e4a2c", "#b08052", "#f0d8ac"];
/** Length at a grown limb's tip that glints with its leaves. */
export const FRESH_TIP = 0.6;
/**
 * The most leaves the whole tree draws. A frame's cost follows the vertices it projects, and leaves are most of the tree's, so past this
 * (about 16 subjects of 100 hours each) each crown keeps at most an even share of it (leafShares). The crowns stay full to the eye: their cores still fill them.
 */
export const LEAF_BUDGET = 7000;

const skin = (nodes: LimbNode[], freshFrom = Infinity): Node[] => nodes.map((n) => ({ p: n.p, t: n.t, r: n.r, birth: n.birth, sway: windAt(n.p), fresh: n.s >= freshFrom }));

/** The colours one subject's limbs are drawn in: its wood, and its leaves. */
function lookOf(color: string | undefined): Look {
  const c = glow(hex(color ?? "#808080"));
  const wood = mix3(c, hex("#c09a70"), 0.4);
  return {
    wood: ramp([mul(wood, 0.4), mul(wood, 0.8), mix3(wood, [1, 1, 1], 0.25)]),
    leaf: ramp([mul(c, 0.3), mul(c, 0.7), c, mix3(c, [1, 1, 1], 0.45)]),
  };
}

/**
 * The share of its leaves each subject's crown draws. A frame's cost follows the vertices it projects, and leaves are most of the tree's, so the tree draws at most
 * LEAF_BUDGET leaves. While the crowns ask for no more than that in all, every crown is full. Past it, each subject with a bough may have an even part of the
 * budget, and a crown that asks for more draws the same part of every one of its pads. Then a share depends only on the subject's own pads and on how many
 * subjects have a bough, so a minute of study thins no other crown and leaves the other subjects' meshes as they were. A new subject's first bough does take
 * its part from the others, and crossing the budget changes every share once.
 */
function leafShares(shape: TreeShape): Map<number, number> {
  const asked = new Map<number, number>();
  for (const limb of shape.limbs) asked.set(limb.subject, (asked.get(limb.subject) ?? 0) + Math.round(leavesOf(limb.pad)));
  let total = 0;
  for (const n of asked.values()) total += n;
  const each = LEAF_BUDGET / Math.max(1, asked.size);
  const shares = new Map<number, number>();
  for (const [subject, n] of asked) shares.set(subject, total <= LEAF_BUDGET ? 1 : Math.min(1, each / Math.max(1, n)));
  return shares;
}

/** Starts a mesh of the tree. Every part starts the same, so parts built alone are the same as the whole built at once. */
function begin(): void {
  out = fresh();
  hue = 0;
  fine = 1;
  mark = 0;
}

function trunkOf(shape: TreeShape, seed: number): void {
  rand = rng(hash32(seed >>> 0, 0x7a11));
  tube(skin(shape.trunk), hexRamp(BARK), { span: 0.3, ridges: 5, amp: 0.1, roots: 5, steady: true });
}

/** Limbs, each from its own streams, keyed by its id: the same limb gives the same vertices whatever else is built with it. */
function limbsOf(limbs: readonly Limb[], look: Look, share: number, grown?: ReadonlySet<number>): void {
  for (const limb of limbs) {
    const isNew = grown?.has(limb.id) ?? false;
    rand = rng(limb.id);
    tube(skin(limb.nodes, isNew ? limb.len - FRESH_TIP : Infinity), look.wood, { span: 0.12, ridges: 0, amp: 0, steady: true });
    rand = rng(hash32(limb.id, 0x1eaf));
    mark = isNew ? 1 : 0;
    pad(limb.pad, look, share);
    mark = 0;
  }
}

function sproutOf(shape: TreeShape, seed: number): void {
  if (!shape.sprout) return;
  rand = rng(hash32(seed >>> 0, 0x5eed));
  pad(shape.sprout, { wood: hexRamp(BARK), leaf: hexRamp(LEAVES) });
}

/** A subject's limbs in a shape. treeShape lays each subject's limbs out together, in the subjects' order. */
function bySubject(shape: TreeShape): Map<number, Limb[]> {
  const groups = new Map<number, Limb[]>();
  for (const limb of shape.limbs) {
    const group = groups.get(limb.subject);
    if (group) group.push(limb);
    else groups.set(limb.subject, [limb]);
  }
  return groups;
}

/**
 * The study tree's mesh from its shape (tree.ts): a ridged trunk, one bough per subject in that subject's colour, a pad of leaves on every tip.
 * Each part draws from its own stream, keyed by the limb's id, so the tree can be rebuilt as it grows without one part's look disturbing another's.
 * `colors` holds one hex colour per subject, in the shape's order. Limbs named in `grown` are marked as the newest growth.
 */
export function buildTree(shape: TreeShape, colors: readonly string[], seed: number, grown?: ReadonlySet<number>): Mesh {
  begin();
  trunkOf(shape, seed);
  const shares = leafShares(shape);
  for (const [subject, limbs] of bySubject(shape)) limbsOf(limbs, lookOf(colors[subject]), shares.get(subject) ?? 1, grown);
  sproutOf(shape, seed);
  return finish();
}

/** Everything a subject's mesh is made from, as numbers, so a rebuild can tell whether anything changed. */
function signature(limbs: readonly Limb[], share: number, grown?: ReadonlySet<number>): Float64Array {
  const nums: number[] = [share];
  for (const l of limbs) {
    nums.push(l.id, l.depth, l.len, grown?.has(l.id) ? 1 : 0, l.pad.c[0], l.pad.c[1], l.pad.c[2], l.pad.r, l.pad.birth, l.pad.density, l.nodes.length);
    for (const n of l.nodes) nums.push(n.p[0], n.p[1], n.p[2], n.t[0], n.t[1], n.t[2], n.r, n.s, n.birth);
  }
  return Float64Array.from(nums);
}

const same = (a: Float64Array, b: Float64Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * The study tree as separate meshes, rebuilt part by part as it grows: the trunk, one mesh for each subject's limbs, and the sprout's tuft.
 * A subject whose limbs, colour, leaf share and glint are as they were keeps its mesh. Once the trunk is full grown (about 73 hours in all) nothing moves the
 * other subjects' boughs, so a minute of study rebuilds the trunk and the studied subject alone, however many subjects there are.
 * The parts, laid end to end, are the same vertices as buildTree's one mesh.
 */
export class TreeMeshes {
  private kept = new Map<number, { color: string; sig: Float64Array; mesh: Mesh }>();
  /** Subjects whose mesh was built afresh by the last call, for the frame readout and the gate. */
  rebuilt = 0;

  build(shape: TreeShape, colors: readonly string[], seed: number, grown?: ReadonlySet<number>): Mesh[] {
    // Another seed needs no clearing: it names every limb afresh, so no kept signature can match.
    this.rebuilt = 0;
    begin();
    trunkOf(shape, seed);
    const parts = [finish()];
    const shares = leafShares(shape);
    const next = new Map<number, { color: string; sig: Float64Array; mesh: Mesh }>();
    for (const [subject, limbs] of bySubject(shape)) {
      const color = colors[subject] ?? "#808080";
      const share = shares.get(subject) ?? 1;
      const sig = signature(limbs, share, grown);
      // Kept by the subject's place in the shape: a subject's place only changes with a reorder, and then its boughs move anyway.
      let kept = this.kept.get(subject);
      if (!kept || kept.color !== color || !same(kept.sig, sig)) {
        begin();
        limbsOf(limbs, lookOf(color), share, grown);
        kept = { color, sig, mesh: finish() };
        this.rebuilt++;
      }
      next.set(subject, kept);
      parts.push(kept.mesh);
    }
    this.kept = next;
    if (shape.sprout) {
      begin();
      sproutOf(shape, seed);
      parts.push(finish());
    }
    return parts;
  }

  /** The mesh the last build gave the subject at this place in the shape, if it has a branch. */
  meshOf(subject: number): Mesh | undefined {
    return this.kept.get(subject)?.mesh;
  }
}

// ---- base and air ----

/** A small island: a low grassy dome over a bowl of earth. Kept dark, so it carries the garden without competing. */
const TURF = ["#06200e", "#0e3a18", "#18592a", "#2e7a36"];
const BLADES = ["#0c3416", "#17602a", "#2c8a3a", "#58b050"];
const SOIL = ["#140c08", "#2e1e12", "#4a3420", "#6a4e30"];

function island(): void {
  const turf = hexRamp(TURF);
  const blades = hexRamp(BLADES);
  const soil = hexRamp(SOIL);
  const depth = 1.15;
  const rim = islandRim;
  const under: V3 = [0, -0.6, 0];
  sheet((u, v) => {
    const a = v * Math.PI;
    const r = rim(a) * u;
    return [r * Math.sin(a), groundAt(ISLAND * u), r * Math.cos(a)];
  }, 8, 48, turf, (u) => [0.15 + 0.5 * rand() + 0.2 * u, 0.7 + 0.3 * u], { origin: under, birth: 0, span: 0.07, sway: 0, closed: true });
  sheet((u, v) => {
    const a = v * Math.PI;
    const r = rim(a) * (1 - u) ** 0.5 * (1 + 0.05 * Math.sin(a * 5 + u * 5));
    return [r * Math.sin(a), -RIM_DROP - depth * u ** 0.85, r * Math.cos(a)];
  }, 7, 48, soil, (u, v) => [0.25 + 0.5 * (0.5 + 0.5 * Math.sin(u * 16 + Math.sin(v * 9) * 1.5)) + 0.15 * rand(), 0.9 - 0.55 * u], { origin: under, birth: 0, span: 0.07, sway: 0, closed: true });
  // Short grass, thickest at the rim where it softens the edge. Where base plants stand (plants.ts: 1.9 to 4.45 out) it is kept lower still, so a
  // common plant's head stands clear of it; at the rim it keeps its old length. The stream draws the same numbers either way.
  for (let i = 0; i < 260; i++) {
    const r = ISLAND * (i % 3 ? 0.25 + 0.75 * Math.sqrt(rand()) : 0.9 + 0.1 * rand());
    const a = rand() * TAU;
    const base: V3 = [r * Math.sin(a) * 0.98, groundAt(r), r * Math.cos(a) * 0.98];
    const lean = turn([0.5 + rand() * 0.5, 0, 0], UP, rand() * TAU);
    const low = r < 4.7 ? 0.5 : 1;
    leaf(base, norm(add(lean, UP, 2.2)), (0.25 + 0.35 * rand()) * low, 0.13, 0.02 + 0.012 * r + rand() * 0.03, blades, 0.02, rand() * 0.4, { nu: 3, ao: 0.85 });
  }
}

function specks(): void {
  const tones = hexRamp(["#fff1b8", "#ffd0ea", "#bfe4ff", "#ffffff"]);
  for (let i = 0; i < 70; i++) {
    const r = 2 + 8 * rand();
    const a = rand() * TAU;
    const p: V3 = [r * Math.sin(a), 0.6 + 10 * rand(), r * Math.cos(a)];
    out.dots.push(vert(p, add(p, UP, -0.8), UP, { birth: 0.05 + 0.85 * rand(), span: 0.1, tone: rand(), ao: 0.45 + 0.55 * rand(), sway: 0.25, kind: SPECK }));
    out.dotRamp.push(tones);
    out.phase[out.phase.length - 1] = rand() * TAU; // each speck drifts on its own
  }
}

const STEMS = ["#174a20", "#2f8a3c", "#6cc85a"];
const LEAVES = ["#0c3a1a", "#1a6a2e", "#36983e", "#78c860"];

/** Vertices of the island's flowers that hang out past its rim. A plot's flower that would stand in them is left out. Empty until the island's flowers are built. */
let overhang: V3[] = [];

/**
 * The island's placeholder flowers are no longer drawn (decision 42): every flower on the island is a base plant someone earned (plants.ts).
 * They are still built, aside, so that what came after them is as it was: their colour ramps keep their places in the palette, the island's stream
 * moves on past them to the specks, and their overhang still keeps the first ring's flowers and small things where they always stood.
 */
function flowers(): void {
  const kept = out;
  out = fresh();
  const stems = hexRamp(STEMS);
  const leaves = hexRamp(LEAVES);
  FLOWERS.forEach((f, i) => {
    const az = f.az * RAD;
    const away: V3 = [Math.sin(az), 0, Math.cos(az)];
    // Heads lean out from the trunk and toward the first camera, so their faces show.
    const face = norm([away[0] * 0.5, 0, away[2] * 0.5 + 0.85]);
    flower(f, { base: add(mul(away, f.dist), UP, groundAt(f.dist)), away, face, lean: 0, start: 0.46 + i * 0.018, girth: 1 }, stems, leaves);
  });
  overhang = [];
  for (let i = 0; i < out.pos.length; i += 3) {
    if (Math.hypot(out.pos[i], out.pos[i + 2]) > ISLAND) overhang.push([out.pos[i], out.pos[i + 1], out.pos[i + 2]]);
  }
  out = kept;
}

// ---- scenery: the trees and small things of the grown world. None of it changes with study. ----

/** How much of a plot is built: everything, a light version for the middle distance, or bare ground with its trees as plain shapes. */
export type Detail = 0 | 1 | 2;

/** Wind reach for scenery, like windAt but measured from the thing's own foot: h above it, r out from its line. */
const breeze = (h: number, r: number): number => 0.0011 * h * h + 0.008 * r;
/** Scenery hues are rounded to this many degrees, so the palette stays small. */
const SCENE_HUE = 12;

/** A leaf ramp from one colour: deep shade, the colour itself, a pale lit edge. Turned by the hue in force. */
function leafy(c: string): number {
  const k = hue ? (turn(hex(c), GREY, hue * RAD).map(clamp01) as V3) : hex(c);
  return ramp([mul(k, 0.22), mul(k, 0.58), k, mix3(k, [1, 1, 1], 0.36)]);
}

interface LumpOpt {
  origin: V3;
  birth: number;
  sway: number;
  kind: number;
  /** Centre the normals lean away from, for leafy masses. */
  clump?: V3;
  /** How deep the dents go, as a share of the radius. */
  rough?: number;
  /** Turn around the upright, radians. */
  yaw?: number;
}

/** A dented closed ball with its own radii: crowns, bushes, boulders. It never swells past its radii. `look` gets u from the top (0) to the underside (1). */
function lump(c: V3, r: V3, nu: number, nv: number, tones: number, look: LookAt, o: LumpOpt): void {
  const rough = o.rough ?? 0.2;
  const [p1, p2, p3] = [rand() * TAU, rand() * TAU, rand() * TAU];
  const cs = Math.cos(o.yaw ?? 0);
  const sn = Math.sin(o.yaw ?? 0);
  sheet((u, v) => {
    const a = v * Math.PI;
    const ring = Math.sin(u * Math.PI);
    const y = Math.cos(u * Math.PI);
    const dent = 1 - rough * ring * (0.5 + 0.25 * Math.sin(3 * a + p1 + 2.5 * y) + 0.15 * Math.sin(2 * a + p2 - 3 * y) + 0.1 * Math.sin(5 * a + p3));
    const x = r[0] * ring * Math.sin(a) * dent;
    const z = r[2] * ring * Math.cos(a) * dent;
    return [c[0] + x * cs + z * sn, c[1] + r[1] * y, c[2] - x * sn + z * cs];
  }, nu, nv, tones, look, { origin: o.origin, birth: o.birth, span: 0.1, sway: o.sway, kind: o.kind, clump: o.clump, closed: true });
}

/** Where a tree or small thing stands and how much of it to build. */
interface Frame {
  /** The point h above the foot, carried sideways by the lean. For small things it is straight up. */
  axis: (h: number) => V3;
  /** Grow value at which it starts to rise. */
  start: number;
  detail: Detail;
}

/**
 * A mass of leaves inside the ball (c, r): a dark dented core with blades shingled over it, lit as one clump.
 * `leaves` is how many blades the full version carries; lighter versions are the core alone, filling the ball.
 */
function clump(c: V3, r: V3, tones: number, f: Frame, sway: number, origin: V3, birth: number, leaves: number, core = 0.8): void {
  const heart = add(c, UP, -0.3 * r[1]);
  const tint = rand() * 0.16;
  const spin = rand() * TAU;
  const fill = f.detail === 0 ? core : 1;
  const [nu, nv] = f.detail === 0 ? [6, 12] : f.detail === 1 ? [4, 9] : [3, 6];
  // The ball is quilted into tufts: each swells out pale and lit, with dark creases between, so even a far crown reads as bunches of leaves and never as a smooth ball.
  const [across, down] = f.detail === 2 ? [2, 1.5] : [3 + Math.floor(rand() * 2), 2 + rand()];
  const [p1, p2, twist] = [rand() * TAU, rand() * TAU, 2 + 2 * rand()];
  const tuft = (u: number, a: number): number => 0.5 + 0.5 * Math.sin(across * a + p1 + twist * Math.cos(u * Math.PI)) * Math.sin(down * Math.PI * u + p2);
  sheet((u, v) => {
    const a = v * Math.PI;
    const ring = Math.sin(u * Math.PI);
    const k = fill * (1 - 0.3 * ring * (1 - tuft(u, a)));
    return [c[0] + r[0] * ring * Math.sin(a) * k, c[1] + r[1] * Math.cos(u * Math.PI) * (1 - 0.12 * (1 - tuft(u, a))) * fill, c[2] + r[2] * ring * Math.cos(a) * k];
  }, nu, nv, tones, (u, v) => {
    const t = tuft(u, v * Math.PI);
    return [tint + 0.12 + 0.5 * t + 0.14 * (1 - u) + (rand() - 0.5) * 0.14, (0.42 + 0.62 * t) * (0.72 + 0.34 * (1 - u))];
  }, { origin, birth, span: 0.1, sway, kind: BUSH, clump: heart, closed: true });
  if (f.detail > 0) return;
  const slim = Math.min(r[0], r[1], r[2]);
  for (let j = 0; j < leaves; j++) {
    // Blades run from the top of the ball down to under its waist.
    const y = 1 - ((j + 0.5) / leaves) * 1.7;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const a = spin + j * 2.4;
    const dir: V3 = [ring * Math.cos(a), y, ring * Math.sin(a)];
    const len = Math.min(0.36 + 0.24 * rand(), 0.7 * slim);
    // A blade reaches at most 1.12 of its length from its base, so a base this far inside keeps the tip in the ball.
    const inset = 1 - (1.12 * len) / slim;
    const base = add(c, [dir[0] * r[0] * inset, dir[1] * r[1] * inset, dir[2] * r[2] * inset], 1);
    const along = norm(sub(UP, mul(dir, dir[1])));
    const axis = norm(add(add(mul(dir, 0.6), along, 0.6), [rand() - 0.5, rand() - 0.5, rand() - 0.5], 0.5));
    leaf(base, axis, len, 0.45, birth + 0.01 + rand() * 0.04, tones, sway, 0.14 + tint + rand() * 0.24, { clump: heart, ao: 0.6 + 0.42 * clamp01((y + 0.6) / 1.3), nu: 2 });
  }
}

/** The trunk from under the ground to `top` along the tree's line, tapering from its girth to `tip`. Far versions keep fewer rings and sides. */
function trunk(t: TreeSpec, f: Frame, top: number, tip: number, bark: number, ridges: number): void {
  const steps = f.detail === 0 ? Math.max(3, Math.round(top / 0.5)) : f.detail === 1 ? 2 : 1;
  const nodes: Node[] = [];
  for (let k = 0; k <= steps; k++) {
    const s = k / steps;
    const h = -0.12 + (top + 0.12) * s;
    nodes.push({ p: f.axis(h), t: norm(sub(f.axis(h + 0.05), f.axis(h - 0.05))), r: t.girth + (tip - t.girth) * s ** 0.8, birth: f.start + 0.2 * s, sway: breeze(Math.max(0, h), 0) });
  }
  const near = f.detail === 0;
  tube(nodes, bark, { span: 0.12, ridges: near ? ridges : 0, amp: 0.1, roots: near ? 4 : 0, foot: t.y, sides: near ? undefined : f.detail === 1 ? 5 : 4 });
}

/** A bare limb from one place to another, sagging a little, thinning to a point. */
function limb(from: V3, to: V3, r: number, bark: number, birth: number, sway: number, sag = 0.08): void {
  const mid = add(mix3(from, to, 0.55), UP, -sag * Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]));
  const pts = [from, mid, to];
  const nodes = pts.map((p, i): Node => ({ p, t: norm(sub(pts[Math.min(2, i + 1)], pts[Math.max(0, i - 1)])), r: i === 0 ? r : i === 1 ? r * 0.6 : MIN_R, birth: birth + 0.03 * i, sway: sway * (0.4 + 0.3 * i) }));
  tube(nodes, bark, { span: 0.1, sides: 4, origin: from });
}

const OAK_BARK = ["#1c140e", "#4a3626", "#7a5c40", "#b89a74"];
const PINE_BARK = ["#20100a", "#57301c", "#8a5230", "#c08a5a"];
const BIRCH_BARK = ["#2a2a28", "#d0d0c4", "#f0f0e6", "#ffffff"];
const WILLOW_BARK = ["#1e1a10", "#4c4428", "#7c7248", "#b4aa78"];
const SNAG_BARK = ["#2a2826", "#6a6660", "#a8a49a", "#e0dcd0"];
// Mostly greens of different temper; the last two (copper, blossom) are the rare ones.
const OAK_LEAVES = ["#2f8f3a", "#3a9a44", "#267a3e", "#2f8f3a", "#5f8f2a", "#6f8a2e", "#86b83a", "#2a8a66", "#4a9a30", "#3a9a44", "#b0702a", "#f0a6c4"];
const PINE_LEAVES = ["#1f6b4a", "#1a5f3a", "#2a7a4a", "#2f7f6f", "#3a7a3a"];
const BIRCH_LEAVES = ["#9fcf4a", "#86c040", "#b4d85a", "#9fcf4a", "#86c040", "#c8c83a", "#b4d85a", "#e0b030"];
const WILLOW_LEAVES = ["#8fb85a", "#a8c070", "#7aa860", "#9ab890"];
const BUSH_LEAVES = ["#2f8f3a", "#3f7f2a", "#5a8a2a", "#2a7a5a", "#7a9a3a", "#3a9a44", "#8a4a5a"];
const BERRIES = ["#e0283c", "#3a5ae0", "#7a2fc4", "#ff9a2a", "#f4f0e0"];
const FERNS = ["#3fa04a", "#2f8a4a", "#5aa83a", "#3fa04a", "#a07a3a"];
const GRASSES = ["#7ab84a", "#a8b84a", "#d0c060", "#5a9a5a", "#c89a4a"];
const REEDS = ["#8a9a4a", "#6a8a3a", "#a8a860"];
const ROCKS = [
  ["#1e2020", "#4a4e4c", "#7c817c", "#b4bab2"],
  ["#221c16", "#55483a", "#8a7860", "#c4b698"],
  ["#14161a", "#34383f", "#585e68", "#8a929c"],
  // Moss on top: the ramp runs from stone at the foot to green at the crown.
  ["#20241e", "#4c5448", "#5c7a4c", "#6fae4c"],
];
const CAPS = [
  ["#5a0a08", "#c0201a", "#f04a30", "#ffd0b0"],
  ["#4a2e14", "#9a6a36", "#d0a060", "#f4e0b8"],
  ["#6a6048", "#c8c0a0", "#f0ead0", "#ffffff"],
  ["#2a1048", "#6a3ab0", "#a070e8", "#e4d0ff"],
  ["#6a2a04", "#e07a10", "#ffb040", "#fff0c0"],
];
const STALK = ["#8a8068", "#d8d0b8", "#fff8e8"];
const HEARTWOOD = ["#5a4028", "#a8845a", "#e0c498", "#f4e4c4"];
const MOSS = ["#0c3a1a", "#1c6a2a", "#3a9a3a", "#8ad05a"];

/** One ball of a crown, laid out before anything is built so every detail draws the same tree. */
interface Lobe {
  /** Height above the foot, way round the trunk, and distance out from it. */
  h: number;
  a: number;
  out: number;
  /** Radius across and up. */
  r: number;
  ry: number;
}

/** Builds a crown's lobes. Light versions keep `keep` of them, each swollen by `swell` and pulled in so it still ends at the crown's edge. */
function crown(t: TreeSpec, f: Frame, lobes: Lobe[], keep: number[], swell: number, tones: number, wide: number, top: number, core: number, density: number, bark?: number): void {
  const picked = f.detail === 0 ? lobes : [...new Set(keep.map((k) => Math.min(k, lobes.length - 1)))].map((k) => lobes[k]);
  picked.forEach((l, k) => {
    const r = Math.min(wide, l.r * (f.detail === 0 ? 1 : swell));
    const ry = Math.min(l.ry * (f.detail === 0 ? 1 : swell), top - l.h);
    const out = Math.min(l.out, wide - r);
    const c = add(f.axis(l.h), [Math.sin(l.a) * out, 0, Math.cos(l.a) * out], 1);
    const sway = breeze(l.h, out + r);
    const birth = f.start + 0.2 + 0.015 * k;
    if (bark !== undefined && f.detail === 0 && out > 0.2) limb(f.axis(Math.max(0.2, l.h - ry - 0.3 * out)), c, Math.max(MIN_R, t.girth * 0.42), bark, birth - 0.05, sway);
    clump(c, [r, ry, r], tones, f, sway, f.axis(l.h), birth, Math.max(6, Math.min(34, Math.round(density * r * ry))), core);
  });
}

/** Broad and round-crowned: a short bole under a dome of overlapping leaf masses. Variants stand tall, spread flat, or turn copper or pink. */
function oak(t: TreeSpec, f: Frame): void {
  const shape = t.variant % 3;
  const H = t.height;
  const R = t.crown * (shape === 1 ? 0.82 : 1);
  const low = H * (shape === 2 ? 0.5 : shape === 1 ? 0.34 : 0.4);
  const ry = (H - low) / 2;
  const leaves = leafy(OAK_LEAVES[(t.variant >> 2) % OAK_LEAVES.length]);
  const bark = hexRamp(OAK_BARK);
  const count = Math.min(8, 4 + Math.round(R * 1.3));
  const spin = rand() * TAU;
  const lobes: Lobe[] = [];
  for (let k = 0; k < count; k++) {
    const r = R * (0.48 + 0.14 * rand());
    const lobeRy = Math.min(ry, r * (shape === 2 ? 0.6 : 0.88)) * (0.85 + 0.15 * rand());
    // The first lobe crowns the top; the rest ring it lower down, touching the crown's edge.
    lobes.push({
      h: k === 0 ? H - lobeRy : low + lobeRy + (H - low - 2 * lobeRy) * 0.75 * rand(),
      a: spin + (k * TAU) / (count - 1) + (rand() - 0.5) * 0.5,
      out: k === 0 ? (R - r) * 0.3 * rand() : R - r,
      r,
      ry: lobeRy,
    });
  }
  trunk(t, f, low + ry, Math.max(MIN_R, t.girth * 0.3), bark, 5);
  if (f.detail === 2) {
    clump(f.axis(low + ry), [R * 0.94, ry, R * 0.94], leaves, f, breeze(low + ry, R), f.axis(low), f.start + 0.2, 0);
    return;
  }
  const third = Math.floor((count - 1) / 3);
  crown(t, f, lobes, [0, 1, 1 + third, 1 + 2 * third], 1.18, leaves, R, H, 0.8, 17, bark);
}

/** One skirt of a conifer: a cone hanging from the trunk with a ragged hem, and needles fringing it up close. */
function tier(f: Frame, y0: number, y1: number, wide: number, tones: number, birth: number): void {
  const ph = rand() * TAU;
  const boughs = 5 + Math.floor(rand() * 3);
  const tint = rand() * 0.15;
  const fringe = Math.min(0.4, 0.3 * wide);
  const edge = wide - 1.12 * fringe;
  const heart = f.axis(y0 + (y1 - y0) * 0.4);
  const sway = breeze(y0, wide * 0.7);
  const surf: Surf = (u, v) => {
    const a = v * Math.PI;
    // The hem dips between boughs, so the tier is ragged and not a lampshade.
    const r = edge * u ** 0.8 * (1 - 0.24 * u * (0.5 + 0.5 * Math.sin(a * boughs + ph)));
    const c = f.axis(y1 - (y1 - y0) * u ** 1.3);
    return [c[0] + r * Math.sin(a), c[1], c[2] + r * Math.cos(a)];
  };
  const [nu, nv] = f.detail === 0 ? [4, 14] : f.detail === 1 ? [3, 10] : [3, 6];
  // Each tier shades the top of the one below and its hem catches the light. Boughs stand out pale with shade between them.
  sheet(surf, nu, nv, tones, (u, v) => {
    const bough = 0.5 - 0.5 * Math.sin(v * Math.PI * boughs + ph);
    return [tint + 0.1 + 0.3 * u + 0.3 * bough * u + (rand() - 0.5) * 0.2, (0.45 + 0.4 * u) * (0.7 + 0.5 * bough)];
  }, { origin: heart, birth, span: 0.1, sway, kind: BUSH, clump: heart, closed: true });
  if (f.detail > 0) return;
  const count = Math.round(6 + wide * 7);
  for (let j = 0; j < count; j++) {
    const v = ((j + rand()) / count) * 2 - 1;
    const base = surf(0.7 + 0.3 * rand(), v);
    const a = v * Math.PI;
    const axis = norm([Math.sin(a) + (rand() - 0.5) * 0.5, -0.3 + (rand() - 0.5) * 0.4, Math.cos(a) + (rand() - 0.5) * 0.5]);
    leaf(base, axis, fringe * (0.7 + 0.3 * rand()), 0.3, birth + 0.02 + rand() * 0.03, tones, sway, tint + 0.2 + rand() * 0.3, { clump: heart, ao: 0.95, nu: 2 });
  }
}

/** A conifer: a straight stem under stacked skirts. Variants are a narrow spruce, a broad fir, and a pine with a bare stem and its crown held high. */
function pine(t: TreeSpec, f: Frame): void {
  const shape = t.variant % 3;
  const H = t.height;
  const R = t.crown * (shape === 0 ? 0.8 : 1);
  const needles = leafy(PINE_LEAVES[(t.variant >> 2) % PINE_LEAVES.length]);
  const low = H * (shape === 2 ? 0.5 : 0.12 + 0.12 * rand());
  trunk(t, f, H * 0.94, MIN_R, hexRamp(PINE_BARK), 4);
  const tiers = f.detail === 2 ? 1 : f.detail === 1 ? 3 : Math.max(3, Math.min(7, Math.round((H - low) * 1.3)));
  for (let k = 0; k < tiers; k++) {
    const y0 = low + ((H - low) * k) / tiers;
    // Each skirt starts well inside the one above, so no stem shows between them.
    const y1 = Math.min(H, y0 + ((H - low) / tiers) * 1.9);
    tier(f, y0, y1, R * (1 - 0.8 * (k / tiers)) * (0.88 + 0.12 * rand()), needles, f.start + 0.12 + (0.14 * k) / tiers);
  }
}

/** Slender and pale-stemmed, with small airy leaf masses strung up the top half. One in eight has turned gold. */
function birch(t: TreeSpec, f: Frame): void {
  const H = t.height;
  const R = t.crown;
  const leaves = leafy(BIRCH_LEAVES[(t.variant >> 2) % BIRCH_LEAVES.length]);
  const low = H * (0.32 + 0.1 * rand());
  const count = Math.min(6, 3 + Math.round(H * 0.5));
  const spin = rand() * TAU;
  const step = (H - low) / count;
  const lobes: Lobe[] = [];
  for (let k = 0; k < count; k++) {
    // Lobes shrink toward the top, so the crown tapers like a flame.
    const r = R * (0.52 + 0.16 * rand()) * (1 - (0.35 * k) / count);
    const lobeRy = Math.min(r * 1.3, step * 1.1);
    lobes.push({ h: Math.min(H - lobeRy, low + step * (k + 0.5)), a: spin + k * 2.4, out: (R - r) * (0.4 + 0.6 * rand()), r, ry: lobeRy });
  }
  trunk(t, f, H * 0.9, MIN_R, hexRamp(BIRCH_BARK), 0);
  if (f.detail === 2) {
    clump(f.axis((low + H) / 2), [R * 0.85, (H - low) / 2, R * 0.85], leaves, f, breeze(H * 0.7, R), f.axis(low), f.start + 0.2, 0);
    return;
  }
  crown(t, f, lobes, [0, 2, 4], 1.3, leaves, R, H, 0.68, 26);
}

/** A stout stem under a low dome, with long strands hanging from it almost to the ground. */
function willow(t: TreeSpec, f: Frame): void {
  const H = t.height;
  const R = t.crown;
  const leaves = leafy(WILLOW_LEAVES[(t.variant >> 2) % WILLOW_LEAVES.length]);
  const top = H * 0.8;
  const dome: V3 = [R * 0.62, H * 0.2, R * 0.62];
  const spin = rand() * TAU;
  trunk(t, f, top, Math.max(MIN_R, t.girth * 0.4), hexRamp(WILLOW_BARK), 5);
  if (f.detail === 2) {
    clump(f.axis(H * 0.56), [R * 0.86, H * 0.42, R * 0.86], leaves, f, breeze(H * 0.6, R), f.axis(top), f.start + 0.2, 0);
    return;
  }
  clump(f.axis(top), dome, leaves, f, breeze(top, dome[0]), f.axis(top), f.start + 0.2, 16);
  const strands = f.detail === 0 ? Math.min(40, Math.round(12 + R * 11)) : 10;
  for (let j = 0; j < strands; j++) {
    const a = spin + j * 2.4;
    const from = R * (0.3 + 0.3 * rand());
    // Strands leave the dome's skin, swing out to near the crown's edge and fall. The wind moves their far ends most, so they stop short of the edge.
    const to = Math.max(from, R * (0.74 + 0.2 * rand()) - 0.16);
    const y0 = top + dome[1] * 0.8 * Math.sqrt(1 - (from / dome[0]) ** 2);
    const y1 = H * (0.08 + 0.2 * rand()) + 0.1;
    const wide = f.detail === 0 ? 0.05 + 0.04 * rand() : 0.16 + 0.08 * rand();
    const tint = rand() * 0.2;
    const radial: V3 = [Math.sin(a), 0, Math.cos(a)];
    const across: V3 = [Math.cos(a), 0, -Math.sin(a)];
    const surf: Surf = (u, v) => add(add(f.axis(y0 - (y0 - y1) * u ** 1.6), radial, from + (to - from) * (1 - (1 - u) ** 2.2)), across, v * wide * (1 - 0.6 * u));
    sheet(surf, f.detail === 0 ? 5 : 3, 1, leaves, (u) => [tint + 0.25 + 0.5 * u, 0.65 + 0.4 * u], { origin: f.axis(top), birth: f.start + 0.24 + rand() * 0.05, span: 0.12, sway: breeze(y1, to) + 0.05 });
  }
}

/** A dead tree: a bleached, pointed stem with a few bare limbs. */
function snag(t: TreeSpec, f: Frame): void {
  const H = t.height;
  const R = t.crown;
  const bark = hexRamp(SNAG_BARK);
  const spin = rand() * TAU;
  trunk(t, f, H * 0.97, Math.max(MIN_R, t.girth * 0.22), bark, 6);
  if (f.detail === 2) return;
  const limbs = f.detail === 0 ? 3 + (t.variant % 3) : 2;
  for (let k = 0; k < limbs; k++) {
    const h = H * (0.38 + (0.5 * (k + rand())) / limbs);
    const a = spin + k * 2.4;
    const el = 0.35 + 0.6 * rand();
    // As long as it can be without leaving the crown's radius or topping the tree.
    const len = Math.min((R * 0.95) / Math.cos(el), (H * 0.98 - h) / Math.sin(el)) * (0.6 + 0.4 * rand());
    const dir: V3 = [Math.sin(a) * Math.cos(el), Math.sin(el), Math.cos(a) * Math.cos(el)];
    const from = f.axis(h);
    const to = add(from, dir, len);
    const sway = breeze(h, len);
    limb(from, to, Math.max(MIN_R, t.girth * 0.38 * (1 - h / H) + 0.02), bark, f.start + 0.2 + 0.02 * k, sway);
    if (f.detail > 0) continue;
    const mid = mix3(from, to, 0.55);
    const twig = norm(add(add(mul(dir, 0.5), UP, 0.6), [Math.cos(a), 0, -Math.sin(a)], 0.4 * (k % 2 ? 1 : -1)));
    limb(mid, add(mid, twig, Math.min(0.35 * len, (H - (mid[1] - t.y)) * 0.9)), MIN_R, bark, f.start + 0.24 + 0.02 * k, sway, 0);
  }
}

const TREE_BUILDERS: Record<TreeSpec["kind"], (t: TreeSpec, f: Frame) => void> = { oak, pine, birch, willow, snag };

function sceneryTree(t: TreeSpec, detail: Detail, born: number): void {
  hue = Math.round(t.hue / SCENE_HUE) * SCENE_HUE;
  const away: V3 = [Math.sin(t.yaw), 0, Math.cos(t.yaw)];
  const drift = t.height * Math.sin(t.lean);
  // The lean gathers toward the top, like a tree that grew out from under its neighbours.
  const axis = (h: number): V3 => [t.x + away[0] * drift * (Math.max(0, h) / t.height) ** 1.4, t.y + h, t.z + away[2] * drift * (Math.max(0, h) / t.height) ** 1.4];
  TREE_BUILDERS[t.kind](t, { axis, start: 0.28 + born * 0.6, detail });
  hue = 0;
}

// ---- small things ----

/** A leafy shrub of a few low masses. Berry bushes carry bright beads; one plain bush in five is in pale bloom. */
function bush(q: PropSpec, f: Frame): void {
  const s = q.size;
  const berry = q.kind === "berry";
  const leaves = leafy(BUSH_LEAVES[(q.variant >> 2) % BUSH_LEAVES.length]);
  const dots = berry ? flat(BERRIES[q.variant % BERRIES.length]) : q.variant % 5 === 0 ? flat("#fff4e0") : -1;
  const count = f.detail === 0 ? 3 + (q.variant % 3) : 2;
  const spin = rand() * TAU;
  for (let k = 0; k < count; k++) {
    const r = s * (0.5 + 0.12 * rand());
    const ry = r * (0.8 + 0.2 * rand());
    const out = k === 0 ? 0 : (s * 1.1 - r) * (0.6 + 0.4 * rand());
    const a = spin + k * 2.4;
    const c = add(f.axis(ry * 0.75), [Math.sin(a) * out, 0, Math.cos(a) * out], 1);
    const sway = breeze(ry, out) + 0.01;
    clump(c, [r, ry, r], leaves, f, sway, f.axis(0), f.start + 0.03 * k, Math.max(6, Math.round(20 * r * ry)));
    if (dots < 0) continue;
    const beads = f.detail === 0 ? 5 : 2;
    for (let j = 0; j < beads; j++) {
      const y = 0.9 - 1.1 * rand();
      const ring = Math.sqrt(1 - y * y);
      const b = rand() * TAU;
      // Just under the leaves' tips, so the beads show without leaving the bush.
      bead(add(c, [ring * Math.sin(b) * r * 0.9, y * ry * 0.9, ring * Math.cos(b) * r * 0.9], 1), Math.max(0.04, 0.07 * s), dots, c, f.start + 0.1, sway);
    }
  }
}

/** A rosette of arching fronds. One in five is bronze, like bracken late in the year. */
function fern(q: PropSpec, f: Frame): void {
  const tones = leafy(FERNS[q.variant % FERNS.length]);
  const fronds = f.detail === 0 ? 6 + (q.variant % 4) : 4;
  const spin = rand() * TAU;
  for (let k = 0; k < fronds; k++) {
    const a = spin + k * 2.4;
    const axis = norm([Math.sin(a), 0.45 + 0.6 * rand(), Math.cos(a)]);
    leaf(f.axis(0.03), axis, q.size * (0.7 + 0.25 * rand()), 0.2, f.start + 0.01 * k, tones, 0.02 + 0.03 * q.size, rand() * 0.35, { nu: f.detail === 0 ? 4 : 2 });
  }
}

/** A clump of tall blades, green to straw to rust. */
function grass(q: PropSpec, f: Frame): void {
  const tones = leafy(GRASSES[q.variant % GRASSES.length]);
  const blades = f.detail === 0 ? 9 + (q.variant % 6) : 4;
  for (let k = 0; k < blades; k++) {
    const a = rand() * TAU;
    const out = 0.12 * q.size * rand();
    const axis = norm([Math.sin(a) * (0.12 + 0.3 * rand()), 1, Math.cos(a) * (0.12 + 0.3 * rand())]);
    leaf(add(f.axis(0.02), [Math.sin(a) * out, 0, Math.cos(a) * out], 1), axis, q.size * (0.55 + 0.4 * rand()), 0.07, f.start + 0.01 * k, tones, 0.03 + 0.05 * q.size, rand() * 0.4, { nu: f.detail === 0 ? 3 : 2 });
  }
}

/** Thin upright stems with brown seed heads, and a few narrow blades. */
function reed(q: PropSpec, f: Frame): void {
  const s = q.size;
  const stems = hexRamp(REEDS);
  const blades = leafy(REEDS[q.variant % REEDS.length]);
  const heads = flat("#6a3a1c");
  const count = f.detail === 0 ? 4 + (q.variant % 4) : 2;
  for (let k = 0; k < count; k++) {
    const a = rand() * TAU;
    const out = 0.14 * s * rand();
    const tall = s * (0.7 + 0.28 * rand());
    const foot = add(f.axis(0), [Math.sin(a) * out, 0, Math.cos(a) * out], 1);
    const at = (h: number): V3 => add(add(foot, UP, h), [Math.sin(a), 0, Math.cos(a)], 0.1 * s * (h / tall) ** 2);
    const sway = 0.03 + 0.04 * s;
    const stem = [0, 0.5, 1].map((u): Node => ({ p: at(tall * u), t: UP, r: MIN_R, birth: f.start + 0.1 * u, sway: sway * u }));
    tube(stem, stems, { span: 0.06, sides: 4 });
    const head = [0.8, 0.97].map((u): Node => ({ p: at(tall * u), t: UP, r: 0.06, birth: f.start + 0.1, sway: sway * u }));
    tube(head, heads, { span: 0.06, sides: 5, origin: at(tall * 0.8) });
    if (f.detail === 0) leaf(foot, norm([Math.sin(a + 2) * 0.25, 1, Math.cos(a + 2) * 0.25]), tall * 0.6, 0.05, f.start, blades, sway, rand() * 0.3, { nu: 3 });
  }
}

/** A few capped mushrooms. A ring of them shares one colour. */
function mushroom(q: PropSpec, f: Frame): void {
  const s = q.size;
  const cap = hexRamp(CAPS[q.variant % CAPS.length]);
  const stalk = hexRamp(STALK);
  const count = f.detail === 0 ? 2 + (q.variant % 4) : 1;
  for (let k = 0; k < count; k++) {
    const a = rand() * TAU;
    const out = k === 0 ? 0 : s * 0.7 * Math.sqrt(rand());
    const wide = s * (k === 0 ? 0.6 : 0.3 + 0.3 * rand());
    const tall = wide * (1 + rand());
    const foot = add(f.axis(0), [Math.sin(a) * out, 0, Math.cos(a) * out], 1);
    const top = add(foot, UP, tall);
    if (f.detail === 0) tube([foot, top].map((p, i): Node => ({ p, t: UP, r: Math.max(MIN_R, wide * 0.24), birth: f.start + 0.03 * i, sway: 0 })), stalk, { span: 0.05, sides: 5 });
    // A dome that curls under at its rim, pale there and deep in colour on top.
    sheet((u, v) => {
      const bend = u * 1.9;
      const r = wide * Math.sin(bend);
      return [top[0] + r * Math.sin(v * Math.PI), top[1] + wide * 0.6 * (Math.cos(bend) - 0.2), top[2] + r * Math.cos(v * Math.PI)];
    }, f.detail === 0 ? 4 : 2, f.detail === 0 ? 8 : 6, cap, (u) => [0.3 + 0.35 * (1 - u) + (u > 0.8 ? 0.4 : 0) + rand() * 0.1, 0.75 + 0.3 * (1 - u)], { origin: foot, birth: f.start + 0.04, span: 0.08, sway: 0, kind: SOLID, closed: true });
  }
}

/** The look of stone: lighter and, on mossy rock, greener toward the top, with a little grain. */
const stony: LookAt = (u) => [0.3 + 0.5 * (1 - u) + (rand() - 0.5) * 0.25, 0.7 + 0.35 * (1 - u)];

/** A half-buried boulder. One in four is capped with moss. */
function boulder(q: PropSpec, f: Frame): void {
  const s = q.size;
  const ry = s * (0.55 + 0.25 * rand());
  const [nu, nv] = f.detail === 0 ? [5, 9] : [3, 6];
  lump(f.axis(ry * 0.55), [s, ry, s * (0.7 + 0.3 * rand())], nu, nv, hexRamp(ROCKS[q.variant % ROCKS.length]), stony, { origin: f.axis(0), birth: f.start, sway: 0, kind: SOLID, rough: 0.3, yaw: q.yaw });
}

/** A scatter of small stones. */
function stones(q: PropSpec, f: Frame): void {
  const s = q.size;
  const rock = hexRamp(ROCKS[q.variant % ROCKS.length]);
  const count = f.detail === 0 ? 3 + (q.variant % 4) : 2;
  for (let k = 0; k < count; k++) {
    const a = rand() * TAU;
    const out = s * 0.85 * Math.sqrt(rand());
    const r = s * (0.15 + 0.2 * rand());
    const ry = r * (0.5 + 0.3 * rand());
    lump(add(f.axis(ry * 0.55), [Math.sin(a) * out, 0, Math.cos(a) * out], 1), [r, ry, r * (0.7 + 0.3 * rand())], 3, f.detail === 0 ? 6 : 5, rock, stony, { origin: f.axis(0), birth: f.start + 0.01 * k, sway: 0, kind: SOLID, rough: 0.3, yaw: rand() * TAU });
  }
}

/** A standing stone: tall, flat, facing the middle of its ring. */
function menhir(q: PropSpec, f: Frame): void {
  const s = q.size;
  const [nu, nv] = f.detail === 0 ? [6, 8] : [3, 6];
  lump(f.axis(s * 0.48), [s * (0.2 + 0.06 * rand()), s * 0.52, s * (0.11 + 0.04 * rand())], nu, nv, hexRamp(ROCKS[q.variant % ROCKS.length]), stony, { origin: f.axis(0), birth: f.start, sway: 0, kind: SOLID, rough: 0.28, yaw: q.yaw });
}

/** A disc of pale heartwood closing a cut end, with a ring or two of grain. */
function cutEnd(c: V3, n: V3, r: number, birth: number): void {
  const side = perp(n);
  const up = cross(n, side);
  sheet((u, v) => add(add(c, side, r * u * Math.cos(v * Math.PI)), up, r * u * Math.sin(v * Math.PI)), 2, 8, hexRamp(HEARTWOOD), (u) => [u === 0.5 ? 0.35 : 0.75, 1], { origin: c, birth, span: 0.05, sway: 0, kind: SOLID, clump: sub(c, n), closed: true });
}

/** A fallen log. Odd variants are old and mossy along the top. */
function log(q: PropSpec, f: Frame): void {
  const s = q.size;
  const r = Math.min(0.2, s * (0.13 + 0.04 * rand()));
  const dir: V3 = [Math.sin(q.yaw), 0, Math.cos(q.yaw)];
  const c = f.axis(r * 0.8);
  const steps = f.detail === 0 ? 4 : 1;
  const nodes: Node[] = [];
  for (let k = 0; k <= steps; k++) nodes.push({ p: add(c, dir, s * ((k / steps) * 2 - 1)), t: dir, r: r * (1 - 0.15 * (k / steps)), birth: f.start, sway: 0 });
  tube(nodes, hexRamp(OAK_BARK), { span: 0.08, ridges: f.detail === 0 ? 6 : 0, amp: 0.12, sides: f.detail === 0 ? undefined : 5 });
  if (f.detail > 0) return;
  cutEnd(nodes[0].p, mul(dir, -1), r, f.start + 0.02);
  cutEnd(nodes[steps].p, dir, r * 0.85, f.start + 0.02);
  if (q.variant % 2 === 0) return;
  const moss = hexRamp(MOSS);
  for (let k = 0; k < 4; k++) {
    const along = s * (rand() * 1.5 - 0.75);
    lump(add(add(c, dir, along), UP, r * 0.6), [s * 0.2, r * 0.6, r * 1.05], 3, 6, moss, (u) => [0.3 + 0.5 * (1 - u) + rand() * 0.2, 0.7 + 0.4 * (1 - u)], { origin: c, birth: f.start + 0.05, sway: 0, kind: BUSH, clump: add(c, dir, along), rough: 0.3, yaw: q.yaw + Math.PI / 2 });
  }
}

/** What is left of a felled tree: a squat stem on spread roots with a pale cut top. */
function stump(q: PropSpec, f: Frame): void {
  const s = q.size;
  const tall = s * (0.8 + 0.5 * rand());
  const pts = f.detail === 0 ? [-0.1, tall * 0.5, tall] : [-0.1, tall];
  const nodes = pts.map((h): Node => ({ p: f.axis(h), t: UP, r: s * (1 - 0.15 * Math.max(0, h / tall)), birth: f.start, sway: 0 }));
  tube(nodes, hexRamp(OAK_BARK), { span: 0.08, ridges: f.detail === 0 ? 5 : 0, amp: 0.1, roots: f.detail === 0 ? 4 : 0, foot: q.y, sides: f.detail === 0 ? undefined : 5 });
  cutEnd(f.axis(tall), UP, s * 0.85, f.start + 0.02);
}

const PROP_BUILDERS: Record<PropSpec["kind"], (q: PropSpec, f: Frame) => void> = { bush, berry: bush, fern, grass, reed, mushroom, boulder, stones, log, stump, menhir };

function prop(q: PropSpec, detail: Detail, born: number): void {
  hue = Math.round(q.hue / SCENE_HUE) * SCENE_HUE;
  PROP_BUILDERS[q.kind](q, { axis: (h) => [q.x, q.y + h, q.z], start: 0.36 + born * 0.5, detail });
  hue = 0;
}

// ---- the world's ground plots ----

/** Per detail: corners around the ground and rings from its middle to its rim. */
const AROUND = [32, 16, 8];
const RINGS = [3, 2, 1];
/** A plot's flowers are about a third the size of the island's, so half the mesh density still puts more triangles under each cell. */
const PLOT_FINE = 0.5;
/** A head's outline for the light version, per unit of size: radius and height from its foot (u 0) to its rim or tip (u 1). */
type Profile = (u: number) => [r: number, z: number];
/** A cup this wide at the rim, whose rim lifts by `cup` of that width. */
const cupOf = (spread: number, cup: number): Profile => (u) => [spread * u, spread * cup * u * u];
const PUFFS: Record<Species, Profile> = {
  lily: cupOf(1.2, 0.35),
  daisy: cupOf(1.05, 0.1),
  tulip: cupOf(0.55, 1.6),
  bell: cupOf(0.5, 1.4),
  rose: cupOf(0.85, 0.6),
  poppy: cupOf(0.9, 0.45),
  cosmos: cupOf(1.05, 0.08),
  iris: cupOf(0.75, 0.9),
  cornflower: cupOf(0.9, 0.35),
  // A spire narrows to its tip, and a ball closes over its top.
  foxglove: (u) => [0.5 * (1 - 0.85 * u), 1.75 * u],
  allium: (u) => [0.64 * Math.sin(Math.PI * u), 0.64 * (1 - Math.cos(Math.PI * u))],
};
/** How far a plot's rim sits below the lie of the land, and how far its earth shows below the rim. Neighbours overlap, so the dip only shows at the world's edge. */
export const PLOT_DROP = 0.18;
const SKIRT = 0.7;
/** How far wind can carry two flowers toward each other. */
const SWAY_ROOM = 0.15;
/** Flower hues are rounded to this many degrees, so the palette stays small. */
const HUE_STEP = 8;
/**
 * Near home the wild flowers sit back, so the base plants someone earned read as the garden's flowers (decision 45). Out to QUIET_NEAR from the trunk a drift is
 * built at most QUIET_SHORT of its size, and no taller than QUIET_TOP (the tallest base plant, plants.ts) to the top of its head, with its light scaled by QUIET_DIM.
 * From there to QUIET_FAR it eases back to its full look, so no ring-shaped edge shows. It is keyed on the plot's centre alone, so every plot keeps one look.
 */
const QUIET_NEAR = 14;
const QUIET_FAR = 22;
const QUIET_SHORT = 0.7;
const QUIET_TOP = 1.15;
const QUIET_DIM = 0.62;
/** How quiet a plot's flowers are, from 1 near home to 0 from QUIET_FAR out. */
function quietAt(x: number, z: number): number {
  const u = clamp01((QUIET_FAR - Math.hypot(x, z)) / (QUIET_FAR - QUIET_NEAR));
  return u * u * (3 - 2 * u);
}
const HEADS_OF: Record<Species, Head> = { lily, daisy, tulip, bell, rose, poppy, cosmos, iris, cornflower, foxglove, allium };
/** The patterns of each species: the island's flowers first, then the wild colourways. */
const KIN = new Map<Species, Pattern[]>(SPECIES.map((s) => [s, [...FLOWERS, ...WILD].filter((k) => k.head === HEADS_OF[s])]));

/** Ground and grass of each kind of country, dark to light, and how long its grass grows against a meadow's. All kept dark, so the ground carries the garden without competing. */
const LAND: Record<Biome, { turf: string[]; blades: string[]; blade: number }> = {
  meadow: { turf: TURF, blades: BLADES, blade: 1.2 },
  clearing: { turf: ["#0a1e0c", "#1a4016", "#2e6422", "#52862e"], blades: ["#1c3e14", "#387020", "#5c9a2e", "#9ac84e"], blade: 0.7 },
  woodland: { turf: ["#061408", "#0c2a12", "#173f1a", "#2f5626"], blades: ["#0a2a12", "#14491f", "#256b2c", "#4c8f3c"], blade: 0.9 },
  glade: { turf: ["#04221a", "#0a4028", "#126338", "#2a8a4a"], blades: ["#0a3a22", "#13703c", "#2a9a4a", "#6ad070"], blade: 0.6 },
  scrub: { turf: ["#0e1808", "#253a12", "#405a1c", "#667f2c"], blades: ["#22300e", "#4a6222", "#7a9436", "#b4c860"], blade: 1.1 },
  rocky: { turf: ["#0e1410", "#243028", "#405046", "#647768"], blades: ["#1c241a", "#3a4a30", "#5e7248", "#93a570"], blade: 0.6 },
};

/** Hex stops shifted warm and dry (tint 1) or cool and dark (tint -1). */
function tinted(stops: string[], tint: number): number {
  return ramp(
    stops.map(hex).map((c) => mix3(c, tint > 0 ? [c[1] * 1.1, c[1] * 0.95, c[2] * 0.5] : [c[0] * 0.5, c[1] * 0.75, c[1] * 0.7], Math.abs(tint) * 0.4)),
  );
}

/** A flower for the middle distance: one thin stem and a six-sided cup in the species' colours. At a few cells across nothing more would show. */
function puff(f: FlowerSpec, petals: string[], base: V3, start: number, stems: number): void {
  const away: V3 = [Math.sin(f.yaw), 0, Math.cos(f.yaw)];
  const hang = f.species === "bell";
  // A bell's stem arches over and its cup hangs from the end, mouth down.
  const top = add(add(base, UP, f.tall * (hang ? 0.85 : Math.cos(f.lean))), away, f.tall * (Math.sin(f.lean) + (hang ? 0.4 : 0.1)));
  const sway = 0.08 * f.scale;
  const nodes = [base, top].map((p, i): Node => ({ p, t: norm(sub(top, base)), r: MIN_R, birth: start + 0.13 * i, sway: sway * i }));
  tube(nodes, stems, { span: 0.06 });
  const h: V3 = hang ? [0, -1, 0] : norm(add(mul(UP, Math.cos(f.nod * RAD)), away, Math.sin(f.nod * RAD)));
  const rho = perp(h);
  const tau = cross(h, rho);
  const profile = PUFFS[f.species];
  const shape = (k: number): Surf => (u, v) => {
    const [r, z] = profile(u);
    return add(add(add(top, rho, k * r * Math.cos(v * Math.PI)), tau, k * r * Math.sin(v * Math.PI)), h, k * z);
  };
  sheet(shape(f.scale), 2, 6, hexRamp(petals), (u) => [0.15 + 0.7 * u, 0.55 + 0.5 * u], { origin: top, birth: start + 0.13, span: 0.17, sway, bud: shape(f.scale * 0.35), closed: true });
}

/** One plot of the grown world: its patch of the rolling ground, grass, trees, small things and flowers. `world` is the garden's seed, which gives the lie of the land. */
function plot(p: Plot, detail: Detail, seed: number, world: number): void {
  const tint = Math.round(p.tint * 2) / 2;
  const land = LAND[p.biome];
  const turf = tinted(land.turf, tint);
  const soil = hexRamp(SOIL);
  const around = AROUND[detail];
  // The world swells outward from the tree in the intro, so a far plot arrives a little later.
  const born = Math.min(0.3, 0.012 * Math.hypot(p.x, p.z));
  const under: V3 = [p.x, p.height - 0.6, p.z];
  const ground = { origin: under, birth: born, span: 0.07, sway: 0, closed: true };
  // Every plot follows the same land, so neighbours' turf joins without a step.
  const edge = (u: number, a: number, drop: number): V3 => {
    const r = outlineAt(p, a) * u;
    const x = p.x + r * Math.sin(a);
    const z = p.z + r * Math.cos(a);
    return [x, landAt(world, x, z) - drop, z];
  };
  sheet((u, v) => edge(u, v * Math.PI, PLOT_DROP * u * u), RINGS[detail], around, turf, (u) => [0.15 + 0.5 * rand() + 0.2 * u, 0.7 + 0.3 * u], ground);
  sheet((u, v) => edge(1 - 0.12 * u, v * Math.PI, PLOT_DROP + SKIRT * u), 1, around, soil, (u) => [0.3 + 0.4 * rand(), 0.85 - 0.5 * u], ground);

  // Everything draws from its own stream, so the light version of a thing is its full version seen from afar.
  p.trees.forEach((t, i) => {
    rand = rng(seed + 16 + i);
    sceneryTree(t, detail, born);
  });
  if (detail === 2) return;

  rand = rng(seed + 1);
  const blades = tinted(land.blades, tint);
  const tufts = detail === 0 ? p.tufts : Math.round(p.tufts / 4);
  for (let i = 0; i < tufts; i++) {
    const a = rand() * TAU;
    const u = (i % 3 ? 0.25 + 0.75 * Math.sqrt(rand()) : 0.9 + 0.1 * rand()) * 0.98;
    const lean = turn([0.5 + rand() * 0.5, 0, 0], UP, rand() * TAU);
    // Half the rim's dip: a tuft neither floats at the world's edge nor drowns where a neighbour's turf lies over it.
    leaf(edge(u, a, PLOT_DROP * u * u * 0.5), norm(add(lean, UP, 2.2)), (0.25 + 0.35 * rand()) * land.blade, 0.13, born + 0.02 + rand() * 0.03, blades, 0.02, rand() * 0.4, { nu: 3, ao: 0.85 });
  }

  /** Whether something this wide and tall would grow into the island's flowers, which lean out over the first ring. */
  const crowded = (x: number, z: number, reach: number, top: number): boolean => overhang.some(([ox, oy, oz]) => oy < top && Math.hypot(ox - x, oz - z) < reach + SWAY_ROOM);
  p.props.forEach((q, i) => {
    rand = rng(seed + 64 + i);
    if (!crowded(q.x, q.z, q.reach, q.y + q.rise)) prop(q, detail, born);
  });

  rand = rng(seed + 2);
  const stems = hexRamp(STEMS);
  const leaves = hexRamp(LEAVES);
  fine = PLOT_FINE;
  const quiet = quietAt(p.x, p.z);
  bright = 1 - quiet * (1 - QUIET_DIM);
  p.flowers.forEach((f, i) => {
    // The island's flowers of the same species are the patterns, with the wild colourways: one of them lends its colours and leaves.
    const kin = KIN.get(f.species) ?? FLOWERS;
    const like = kin[f.variant % kin.length];
    const away: V3 = [Math.sin(f.yaw), 0, Math.cos(f.yaw)];
    const base: V3 = [f.x, f.y, f.z];
    // Which flowers stand is settled at their full size, so a quiet drift holds the same flowers in the same places.
    if (crowded(f.x, f.z, f.reach, f.y + f.tall + f.scale * HEAD_ROOM)) return;
    const k = 1 - quiet * (1 - Math.min(QUIET_SHORT, QUIET_TOP / (f.tall + f.scale * HEAD_ROOM)));
    const g = k === 1 ? f : { ...f, scale: f.scale * k, tall: f.tall * k };
    const start = 0.46 + born * 0.2 + i * 0.008;
    hue = Math.round(f.hue / HUE_STEP) * HUE_STEP;
    if (detail === 1) puff(g, like.petals, base, start, stems);
    else {
      // The stem keeps the sides its full size would have (tube's own rule), so the mesh and the stream after it are as they were, only smaller.
      const sides = Math.max(4, Math.min(MAX_SIDES, Math.round(4 + 0.075 * (f.scale / like.size) * 28)));
      flower({ ...like, size: g.scale, tall: g.tall, nod: g.nod }, { base, away, face: away, lean: g.lean, start, girth: g.scale / like.size, sides }, stems, leaves);
    }
  });
  hue = 0;
  fine = 1;
  bright = 1;
}

/** One thing to draw. The island and what stands on it are built at the middle; a plot knows its own place, and `world` is the seed of the garden it lies in. The study tree is its own mesh (buildTree). */
export type Thing = { kind: "island" | "flowers" | "specks" } | { kind: "plot"; plot: Plot; detail: Detail; world: number };

const BUILDERS = { island, flowers, specks };
/** The island is the same in every garden, so it has one seed of its own. */
const ISLAND_SEED = 12;
/**
 * Where in the island's stream its flowers and specks begin. They were first drawn after the placeholder tree, from the same stream;
 * the tree now has streams of its own, and this keeps every flower where it was.
 */
const FLOWER_STREAM = 3663976969;

/** Builds one mesh from the things, in order. The same list and seed always give the same mesh. */
export function buildMesh(things: Thing[], seed: number = ISLAND_SEED): Mesh {
  out = fresh();
  rand = rng(seed);
  mark = 0;
  bright = 1;
  for (const thing of things) {
    if (thing.kind === "plot") plot(thing.plot, thing.detail, seed, thing.world);
    else {
      if (thing.kind === "flowers") rand = rng(FLOWER_STREAM);
      BUILDERS[thing.kind]();
    }
  }
  return finish();
}

/** Packs what has been built into a mesh, with its bounds. */
function finish(): Mesh {
  const n = out.kind.length;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < out.pos.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], out.pos[i]);
    hi[i % 3] = Math.max(hi[i % 3], out.pos[i]);
  }
  const mid = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
  let reach = 0;
  for (let i = 0; i < n; i++) {
    // Wind moves a vertex at most 1.2 times its sway, so that much is added to the ball.
    reach = Math.max(reach, Math.hypot(out.pos[i * 3] - mid[0], out.pos[i * 3 + 1] - mid[1], out.pos[i * 3 + 2] - mid[2]) + out.sway[i] * 1.2);
  }
  return {
    verts: n,
    pos: new Float32Array(out.pos),
    from: new Float32Array(out.from),
    via: new Float32Array(out.via),
    nrm: new Float32Array(out.nrm),
    birth: new Float32Array(out.birth),
    span: new Float32Array(out.span),
    ao: new Float32Array(out.ao),
    sway: new Float32Array(out.sway),
    // The wind is one sine table per frame, so each vertex's phase is stored as a step of it.
    gust: Uint8Array.from(out.phase, (p) => Math.floor((((Math.fround(p) / TAU) % 1) + 1) * WIND_STEPS) % WIND_STEPS),
    tone: new Float32Array(out.tone),
    kind: new Uint8Array(out.kind),
    tris: out.ramp.length,
    index: new Uint32Array(out.index),
    ramp: new Uint16Array(out.ramp),
    dots: new Uint32Array(out.dots),
    dotRamp: new Uint16Array(out.dotRamp),
    top: hi[1],
    floor: lo[1],
    ball: [mid[0], mid[1], mid[2], reach],
    fresh: out.fresh.includes(1) ? new Uint8Array(out.fresh) : undefined,
  };
}

// ---- base plants (plants.ts builds them from these) ----

/** The flower heads by name, as base plants and the land's flowers use them. */
export type HeadName = Species;
/** One ring of a tube: where it is, the way it runs, its radius, when it appears and how far it sways. */
export type TubeNode = Node;
export type { Foliage, Head, LookAt, PetalShape, Stand, Surf };

/** What plants.ts builds a base plant from: the garden's own primitives and flower heads, drawing from the plant's seeded stream. */
export interface Kit {
  /** The plant's stream: the same seed always gives the same numbers. */
  rand: () => number;
  /** A colour ramp from hex stops, dark to light. */
  ramp: (stops: string[]) => number;
  tube: (nodes: TubeNode[], tones: number, o: TubeOpt) => void;
  bead: (c: V3, r: number, tones: number, origin: V3, birth: number, sway: number) => void;
  sheet: (open: Surf, nu: number, nv: number, tones: number, look: LookAt, o: SheetOpt) => void;
  leaf: (base: V3, axis: V3, len: number, wide: number, birth: number, tones: number, sway: number, tint: number, o?: LeafOpt) => void;
  petal: (base: V3, h: V3, rho: V3, q: PetalShape, budTilt: [number, number], tones: number, birth: number, sway: number, look: LookAt, nu?: number, nv?: number) => void;
  dome: (c: V3, h: V3, R: number, rise: number, tones: number, birth: number, sway: number) => void;
  /** A stem with leaves and a head, as the island's flowers were built. `girth` scales the stem, leaves and sway against those flowers. */
  flower: (f: Pattern, stand: Stand, stemTones: number, leafTones: number) => void;
  /** A glowing dot that drifts on its own: a spark, a spore, an ember. */
  speck: (p: V3, tones: number, birth: number, sway: number, ao: number) => void;
  heads: Record<HeadName, Head>;
  foliage: Record<HeadName, Foliage>;
  outlines: { lance: (u: number) => number; oblong: (u: number) => number; ovate: (u: number) => number; round: (u: number) => number; wedge: (u: number) => number; fan: (u: number) => number };
  /** Stem and leaf ramps the garden's flowers share. */
  stems: number;
  leaves: number;
}

export type { Pattern };

const KIT: Kit = {
  rand: () => rand(),
  ramp: (stops) => hexRamp(stops),
  tube,
  bead,
  sheet,
  leaf,
  petal,
  dome,
  flower,
  speck: (p, tones, birth, sway, ao) => {
    out.dots.push(vert(p, add(p, UP, -0.3), UP, { birth, span: 0.1, tone: 0.6 + 0.4 * rand(), ao, sway, kind: SPECK }));
    out.dotRamp.push(tones);
    out.phase[out.phase.length - 1] = rand() * TAU;
  },
  heads: HEADS_OF,
  foliage: { lily: LILY_LEAVES, daisy: DAISY_LEAVES, tulip: TULIP_LEAVES, bell: BELL_LEAVES, rose: ROSE_LEAVES, poppy: POPPY_LEAVES, cosmos: COSMOS_LEAVES, iris: IRIS_LEAVES, cornflower: CORNFLOWER_LEAVES, foxglove: FOXGLOVE_LEAVES, allium: ALLIUM_LEAVES },
  outlines: { lance, oblong, ovate, round, wedge, fan },
  get stems() {
    return hexRamp(STEMS);
  },
  get leaves() {
    return hexRamp(LEAVES);
  },
};

/**
 * Builds one mesh with the kit: a base plant (plants.ts). `seed` starts its stream, `fineness` is its share of the island's mesh density and `brightness`
 * scales its baked light, so a rare plant's top shades lift toward white. The same seed and build always give the same mesh.
 */
export function buildWith(seed: number, fineness: number, brightness: number, build: (k: Kit) => void): Mesh {
  out = fresh();
  rand = rng(seed);
  hue = 0;
  mark = 0;
  fine = fineness;
  bright = brightness;
  try {
    build(KIT);
  } finally {
    fine = 1;
    bright = 1;
  }
  return finish();
}
