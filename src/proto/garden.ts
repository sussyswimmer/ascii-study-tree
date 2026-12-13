// The garden as a triangle mesh (tree, flowers, base, specks) whose vertices carry their own growth, tone and light.

import demo from "../../assets/catalog/demo.json";
import { subjectColor } from "../theme";

/** Colours per ramp. A vertex picks its colour by a place along its ramp, so a petal can fade from base to tip. */
export const TONES = 12;
/** Share of the grow timeline a branch spends per world unit of length. */
const BRANCH_RATE = 0.045;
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
  phase: Float32Array;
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
  /** rgb (0 to 1), TONES colours per ramp, as they glow on black. */
  palette: Float32Array;
  /** Highest and lowest points, for framing. */
  top: number;
  floor: number;
}

type V3 = [number, number, number];
type Surf = (u: number, v: number) => V3;
/** Maps a place on a surface to its tone along the ramp and its baked light. */
type LookAt = (u: number, v: number) => [tone: number, ao: number];
const UP: V3 = [0, 1, 0];

const add = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a: V3, b: V3): V3 => add(a, b, -1);
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix3 = (a: V3, b: V3, t: number): V3 => add(mul(a, 1 - t), b, t);
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

function norm(a: V3): V3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l < 1e-9 ? [0, 1, 0] : mul(a, 1 / l);
}

const perp = (t: V3): V3 => norm(cross(Math.abs(t[1]) < 0.9 ? UP : [1, 0, 0], t));

/** v turned by an angle around a unit axis (Rodrigues). */
function turn(v: V3, axis: V3, angle: number): V3 {
  const c = Math.cos(angle);
  return add(add(mul(v, c), cross(axis, v), Math.sin(angle)), axis, dot(axis, v) * (1 - c));
}

/** Small seeded generator (mulberry32). Kept here so the page does not pull in the old sprite scene. */
function rng(seed: number): () => number {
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
  index: [] as number[],
  ramp: [] as number[],
  dots: [] as number[],
  dotRamp: [] as number[],
  palette: [] as number[],
});
let out = fresh();
let rand = rng(1);

interface Attr {
  birth: number;
  span: number;
  tone: number;
  ao: number;
  sway: number;
  kind: number;
}

/** Adds a vertex and returns its index. */
function vert(p: V3, from: V3, n: V3, a: Attr, via: V3 = mix3(from, p, 0.5)): number {
  out.pos.push(p[0], p[1], p[2]);
  out.from.push(from[0], from[1], from[2]);
  out.via.push(via[0], via[1], via[2]);
  out.nrm.push(n[0], n[1], n[2]);
  out.birth.push(a.birth);
  out.span.push(a.span);
  out.ao.push(a.ao);
  out.sway.push(a.sway);
  // Phase follows position, so neighbours move together like one gust.
  out.phase.push(p[0] * 0.45 + p[2] * 0.35 + p[1] * 0.2);
  out.tone.push(clamp01(a.tone) * (TONES - 1));
  out.kind.push(a.kind);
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

function hex(c: string): V3 {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** A ramp of TONES colours stepping through the stops, first to last. Returns the ramp's number. */
function ramp(stops: V3[]): number {
  for (let i = 0; i < TONES; i++) {
    const x = (i / (TONES - 1)) * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(x));
    out.palette.push(...mix3(stops[k], stops[k + 1], x - k));
  }
  return out.palette.length / 3 / TONES - 1;
}
const hexRamp = (stops: string[]): number => ramp(stops.map(hex));
const flat = (c: string): number => hexRamp([c, c]);

/** Wind reach at a place: more with height and with distance from the trunk. */
const windAt = (p: V3): number => 0.0011 * p[1] * p[1] + 0.008 * Math.hypot(p[0], p[2]);

/** Height of the island's top at a distance from its middle. */
const groundAt = (r: number): number => -RIM_DROP * (r / ISLAND) ** 2;

// ---- primitives ----

interface Node {
  p: V3;
  t: V3;
  r: number;
  birth: number;
  sway: number;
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
}

/** A tube along the nodes. Each side keeps one tone for its whole length, which reads as the grain of bark. */
function tube(nodes: Node[], tones: number, o: TubeOpt): void {
  const widest = Math.max(...nodes.map((n) => n.r));
  const sides = Math.max(4, Math.min(20, Math.round(4 + widest * 28)));
  const grain = Array.from({ length: sides }, () => rand());
  const twist = rand() * TAU;
  const amp = o.amp ?? 0;
  const first = out.kind.length;
  let n = perp(nodes[0].t);
  for (const a of nodes) {
    // Carry the frame along the tube so the rings never twist against each other.
    n = norm(add(n, a.t, -dot(n, a.t)));
    const bn = cross(a.t, n);
    for (let s = 0; s < sides; s++) {
      const th = (s / sides) * TAU;
      const wave = th * (o.ridges ?? 0) + twist + Math.sin(a.p[1] * 1.3) * 0.5;
      const ridge = o.ridges ? Math.sin(wave) : 0;
      const lobe = o.roots ? 0.6 * Math.exp(-Math.max(0, a.p[1]) * 2.2) * Math.max(0, Math.cos(th * o.roots + twist)) : 0;
      const r = Math.max(MIN_R, a.r) * (1 + amp * ridge + lobe);
      const radial = add(mul(n, Math.cos(th)), bn, Math.sin(th));
      const tangent = add(mul(n, -Math.sin(th)), bn, Math.cos(th));
      vert(add(a.p, radial, r), o.origin ?? a.p, norm(add(radial, tangent, -amp * (o.ridges ?? 0) * 0.7 * Math.cos(wave))), {
        birth: a.birth,
        span: o.span,
        tone: 0.5 + 0.28 * ridge + (grain[s] - 0.5) * 0.5 + (rand() - 0.5) * 0.14,
        ao: o.roots ? 0.6 + 0.4 * clamp01(a.p[1] / 1.2) : 1,
        sway: a.sway,
        kind: SOLID,
      });
    }
  }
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
    const u = clamp01(u0);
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
  sheet(open, nu, nv, tones, rimmed, { origin: base, birth, span: 0.17, sway, bud });
}

const lance = (u: number): number => Math.sin(Math.PI * u ** 0.75) ** 0.9;
const oblong = (u: number): number => Math.sqrt(1 - u ** 6) * Math.min(1, 0.35 + 4 * u);
const ovate = (u: number): number => Math.sin(Math.PI * u ** 0.85) ** 0.55;
const round = (u: number): number => Math.sin(Math.PI * u ** 1.1) ** 0.4;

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
  }, 5, 14, disc, (u) => [u * 0.8 + rand() * 0.25, 1.05 - 0.25 * u], { origin: c, birth, span: 0.14, sway, closed: true });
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
  sheet(coil(size), 84, 4, tones, (u, v) => {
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
  sheet(surf(size), 8, 18, tones, (u) => [0.15 + 0.6 * u + (u > 0.9 ? 0.25 : 0), (0.8 + 0.2 * u) * (u > 0.9 ? 1.3 : 1)], { origin: c, birth, span: 0.17, sway, bud: surf(0.35 * size), closed: true });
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

// Tall ones stand behind, short ones in front, and the arc straight ahead of the camera stays clear of the trunk.
const FLOWERS: Flower[] = [
  { head: lily, az: -40, dist: 3.7, tall: 3.2, size: 1.25, nod: 60, leaves: LILY_LEAVES, petals: ["#c8e070", "#c0085a", "#ff2a86", "#ff86be", "#fff0f6"], accent: ["#dff5b0", "#c2560e"] },
  { head: daisy, az: 28, dist: 4.0, tall: 1.9, size: 1.2, nod: 56, leaves: DAISY_LEAVES, petals: ["#8f88c8", "#e4e0f8", "#ffffff"], accent: ["#fff06a", "#ffc21a", "#e07a00"] },
  { head: tulip, az: 100, dist: 3.8, tall: 3.6, size: 1.2, nod: 10, leaves: TULIP_LEAVES, petals: ["#5a0610", "#d0141e", "#ff3a2c", "#ff7a3a", "#ffd24a"], accent: [] },
  { head: rose, az: -70, dist: 4.7, tall: 1.3, size: 1.25, nod: 50, leaves: ROSE_LEAVES, petals: ["#3a0010", "#8e0024", "#e00a3c", "#ff4a70", "#ffb0c0"], accent: [] },
  { head: bell, az: 75, dist: 5.0, tall: 4.2, size: 0.85, nod: 0, hang: true, leaves: BELL_LEAVES, petals: ["#3a4ce0", "#5a7cff", "#8fb0ff", "#dce8ff"], accent: [] },
  { head: lily, az: -110, dist: 4.5, tall: 3.9, size: 1.0, nod: 55, leaves: LILY_LEAVES, petals: ["#f6e27a", "#d03a00", "#ff7a10", "#ffb04a", "#fff0c0"], accent: ["#fff2c0", "#6a2a08"] },
  { head: daisy, az: 150, dist: 4.2, tall: 3.6, size: 1.0, nod: 50, leaves: DAISY_LEAVES, petals: ["#e08a00", "#ffc81a", "#fff08a"], accent: ["#b8742a", "#7a4212", "#3a1c08"] },
  { head: tulip, az: -20, dist: 4.6, tall: 1.1, size: 0.85, nod: 8, leaves: TULIP_LEAVES, petals: ["#2a0a52", "#6a2fc4", "#a468ff", "#cfa8ff", "#f6eaff"], accent: [] },
  { head: rose, az: 62, dist: 4.9, tall: 1.0, size: 1.1, nod: 52, leaves: ROSE_LEAVES, petals: ["#6a2410", "#d0603a", "#ff9a6a", "#ffc8a0", "#fff4e4"], accent: [] },
];

function flower(f: Flower, order: number, stemTones: number, leafTones: number): void {
  const az = f.az * RAD;
  const away: V3 = [Math.sin(az), 0, Math.cos(az)];
  const base = add(mul(away, f.dist), UP, groundAt(f.dist));
  const start = 0.46 + order * 0.018;
  const RISE = 0.13;
  // Hanging stems climb, then arch over so the bells clear the stem.
  const at = (s: number): V3 =>
    f.hang
      ? add(add(base, UP, f.tall * Math.sin(s * 2.4)), away, f.tall * 0.6 * s * s)
      : add(add(base, UP, f.tall * s), away, f.tall * 0.1 * s * s);
  const tangent = (s: number): V3 => norm(sub(at(s + 0.01), at(s - 0.01)));
  const swayAt = (s: number): number => 0.012 + 0.07 * s * s;

  const nodes: Node[] = [];
  for (let k = 0; k <= 12; k++) {
    const s = k / 12;
    nodes.push({ p: at(s), t: tangent(s), r: 0.075 - 0.03 * s, birth: start + RISE * s, sway: swayAt(s) });
  }
  tube(nodes, stemTones, { span: 0.06 });

  const spin = rand() * TAU;
  for (let k = 0; k < f.leaves.count; k++) {
    const s = f.leaves.lo + ((f.leaves.hi - f.leaves.lo) * k) / Math.max(1, f.leaves.count - 1);
    const axis = norm(add(turn(away, UP, spin + k * 2.4), UP, f.leaves.lift));
    leaf(at(s), axis, f.leaves.len * (0.85 + rand() * 0.3), f.leaves.wide, start + RISE * s, leafTones, swayAt(s), rand() * 0.3, { nu: 6 });
  }

  if (f.hang) {
    // Bells hang in a row under the arch, each a little to one side so none hides the next.
    for (let k = 0; k < 4; k++) {
      const s = 0.5 + k * 0.155;
      const drop = norm(add([0, -1, 0], turn(away, UP, (k % 2 ? 1 : -1) * 1.2), 0.22));
      const p = at(s);
      const c = add(p, drop, 0.25 + (k % 2) * 0.3);
      const stalk: Node[] = [p, c].map((q) => ({ p: q, t: drop, r: 0.02, birth: start + RISE * s, sway: swayAt(s) }));
      tube(stalk, stemTones, { span: 0.05, origin: p });
      f.head(c, drop, f.size * (1 - k * 0.08), start + RISE * s + 0.04 + k * 0.015, swayAt(s) * 1.3, f.petals, f.accent);
    }
    return;
  }
  // Heads lean out from the trunk and toward the first camera, so their faces show.
  const face = norm([away[0] * 0.5, 0, away[2] * 0.5 + 0.85]);
  const h = norm(add(mul(UP, Math.cos(f.nod * RAD)), face, Math.sin(f.nod * RAD)));
  f.head(at(1), h, f.size, start + RISE, swayAt(1), f.petals, f.accent);
}

// ---- tree ----

interface Look {
  wood: number;
  leaf: number;
  /** Leaf density from 0 (bare) to 1 (full): how recently the subject was studied. */
  density: number;
}

/** A pad of leaves on a twig tip: a dome of blades over a dark core, lit as one mass so the crown reads as separate clusters. */
function pad(c: V3, r: number, birth: number, look: Look): void {
  const full = look.density ** 1.5;
  const tint = rand() * 0.2;
  const spin = rand() * TAU;
  const sway = windAt(c) * 1.2;
  const heart = add(c, UP, -0.25 * r);
  // Bare twigs fan out under the leaves. They show when a subject has been left alone.
  for (let k = 0; k < 5; k++) {
    const a = spin + k * 2.4;
    const d = norm([Math.cos(a), 0.5 + 0.3 * rand(), Math.sin(a)]);
    const twig: Node[] = [c, add(c, d, 0.55 * r)].map((p, i) => ({ p, t: d, r: 0.03 - 0.01 * i, birth, sway }));
    tube(twig, look.wood, { span: 0.05, origin: c });
  }
  // The core keeps the pad from being seen through.
  const core = 0.5 * r * full;
  if (core > 0.12) {
    sheet((u, v) => {
      const ring = Math.sin(u * Math.PI);
      return add(c, [core * ring * Math.cos(v * Math.PI), core * 0.8 * Math.cos(u * Math.PI) + 0.05, core * ring * Math.sin(v * Math.PI)], 1);
    }, 5, 8, look.leaf, () => [0.2 + tint * 0.5, 0.6], { origin: c, birth: birth + 0.01, span: 0.06, sway, kind: BUSH, clump: heart, closed: true });
  }
  const count = Math.round(64 * r * r * full);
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

function bough(start: V3, dir: V3, len: number, r0: number, birth0: number, depth: number, look: Look): void {
  const steps = Math.max(3, Math.round(len / 0.22));
  const step = len / steps;
  const nodes: Node[] = [];
  let p = start;
  let t = dir;
  let n = perp(t);
  let fork = len * (depth ? 0.5 : 0.32) + rand() * 0.2;
  let roll = rand() * TAU;
  for (let k = 0; k <= steps; k++) {
    const f = k / steps;
    const r = r0 * (1 - 0.8 * f) + 0.025;
    const birth = birth0 + f * len * BRANCH_RATE;
    nodes.push({ p, t, r, birth, sway: windAt(p) });
    if (depth < 2 && k * step >= fork && f < 0.9) {
      fork += depth ? 99 : 1.2 + rand() * 0.3;
      roll += 2.4; // golden angle: forks never stack on one side
      const away = turn(t, turn(n, t, roll), (40 + rand() * 18) * RAD);
      const reach = depth ? 0.9 + rand() * 0.3 : Math.min(2.5, len * (1 - f) * 0.5 + 1.1);
      bough(p, norm(add(away, UP, 0.4)), reach, r * 0.7, birth, depth + 1, look);
    }
    // Boughs reach for the light, with a little wander.
    t = norm([t[0] + (rand() - 0.5) * 0.1, t[1] + 0.02 + (rand() - 0.5) * 0.07, t[2] + (rand() - 0.5) * 0.1]);
    n = norm(add(n, t, -dot(n, t)));
    p = add(p, t, step);
  }
  tube(nodes, look.wood, { span: 0.12, ridges: 0, amp: 0 });
  const tip = nodes[steps];
  pad(add(tip.p, UP, 0.12), [0.9, 0.78, 0.64][depth] * (0.92 + rand() * 0.16), tip.birth, look);
}

/** Subject pigments are mixed for paper. On black they are pushed up to full strength so they glow. */
function glow(c: V3): V3 {
  return mix3(mul(c, 1 / Math.max(c[0], c[1], c[2])), [1, 1, 1], 0.1);
}

function tree(): number {
  const subjects = demo.subjects;
  const total = subjects.reduce((sum, s) => sum + s.points, 0);
  const most = Math.max(...subjects.map((s) => s.points));
  // Height and girth follow the square root of all points, as the spec's trunk rule does.
  const H = Math.min(10, 0.17 * Math.sqrt(total));
  const girth = Math.min(0.9, 0.24 + 0.0085 * Math.sqrt(total));
  const top = H * 1.04;
  const a1 = rand() * TAU;
  const a2 = rand() * TAU;
  const axis = (y: number): V3 => [0.3 * Math.sin(y * 0.5 + a1) * (y / H), y, 0.22 * Math.sin(y * 0.42 + a2) * (y / H)];
  const radius = (y: number): number => girth * (1 - 0.82 * (Math.max(0, y) / top) ** 0.8);
  const born = (y: number): number => 0.02 + (0.3 * Math.max(0, y)) / H;

  const bark = hexRamp(["#2e1c10", "#6e4a2c", "#b08052", "#f0d8ac"]);
  const nodes: Node[] = [];
  for (let y = -0.3; y <= top; y += 0.18) {
    const p = axis(y);
    const flare = girth * 0.8 * Math.exp(-Math.max(0, y) * 2.2);
    nodes.push({ p, t: norm(sub(axis(y + 0.05), axis(y - 0.05))), r: radius(y) + flare, birth: born(y), sway: windAt(p) });
  }
  tube(nodes, bark, { span: 0.3, ridges: 5, amp: 0.1, roots: 5 });

  subjects.forEach((s, i) => {
    const lift = i / Math.max(1, subjects.length - 1);
    const y = H * (0.5 + 0.45 * lift);
    // Boughs alternate left and right of the first camera, each a little front or back of the trunk. Later subjects sit higher and climb more.
    const az = (i % 2 ? 100 - i * 13 : -80 - i * 20) * RAD;
    const el = (16 + 30 * lift) * RAD;
    const dir: V3 = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
    const c = glow(hex(subjectColor(i)));
    const wood = mix3(c, hex("#c09a70"), 0.4);
    const look: Look = {
      wood: ramp([mul(wood, 0.4), mul(wood, 0.8), mix3(wood, [1, 1, 1], 0.25)]),
      leaf: ramp([mul(c, 0.3), mul(c, 0.7), c, mix3(c, [1, 1, 1], 0.45)]),
      density: s.leaf,
    };
    const len = 0.2 * Math.sqrt(s.points);
    bough(axis(y), dir, len, Math.min(radius(y) * 0.8, 0.1 + 0.18 * Math.sqrt(s.points / most)), born(y), 0, look);
      });
  return top;
}

// ---- base and air ----

/** A small island: a low grassy dome over a bowl of earth. Kept dark, so it carries the garden without competing. */
function island(): number {
  const turf = hexRamp(["#06200e", "#0e3a18", "#18592a", "#2e7a36"]);
  const blades = hexRamp(["#0c3416", "#17602a", "#2c8a3a", "#58b050"]);
  const soil = hexRamp(["#140c08", "#2e1e12", "#4a3420", "#6a4e30"]);
  const depth = 1.15;
  // The rim wanders a little, so the island is not a perfect disc.
  const rim = (a: number): number => ISLAND * (1 + 0.04 * Math.sin(a * 3 + 1) + 0.025 * Math.sin(a * 7));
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
  // Short grass, thickest at the rim where it softens the edge.
  for (let i = 0; i < 260; i++) {
    const r = ISLAND * (i % 3 ? 0.25 + 0.75 * Math.sqrt(rand()) : 0.9 + 0.1 * rand());
    const a = rand() * TAU;
    const base: V3 = [r * Math.sin(a) * 0.98, groundAt(r), r * Math.cos(a) * 0.98];
    const lean = turn([0.5 + rand() * 0.5, 0, 0], UP, rand() * TAU);
    leaf(base, norm(add(lean, UP, 2.2)), 0.25 + 0.35 * rand(), 0.13, 0.02 + 0.012 * r + rand() * 0.03, blades, 0.02, rand() * 0.4, { nu: 3, ao: 0.85 });
  }
  return -RIM_DROP - depth;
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

/** Builds the whole garden. The same seed and the same points always give the same mesh. */
export function buildGarden(): Mesh {
  out = fresh();
  rand = rng(demo.treeSeed);
  const floor = island();
  const top = tree();
  const stems = hexRamp(["#174a20", "#2f8a3c", "#6cc85a"]);
  const leaves = hexRamp(["#0c3a1a", "#1a6a2e", "#36983e", "#78c860"]);
  FLOWERS.forEach((f, i) => flower(f, i, stems, leaves));
  specks();
  return {
    verts: out.kind.length,
    pos: new Float32Array(out.pos),
    from: new Float32Array(out.from),
    via: new Float32Array(out.via),
    nrm: new Float32Array(out.nrm),
    birth: new Float32Array(out.birth),
    span: new Float32Array(out.span),
    ao: new Float32Array(out.ao),
    sway: new Float32Array(out.sway),
    phase: new Float32Array(out.phase),
    tone: new Float32Array(out.tone),
    kind: new Uint8Array(out.kind),
    tris: out.ramp.length,
    index: new Uint32Array(out.index),
    ramp: new Uint16Array(out.ramp),
    dots: new Uint32Array(out.dots),
    dotRamp: new Uint16Array(out.dotRamp),
    palette: new Float32Array(out.palette),
    // The crown is measured, since boughs wander on their way up.
    top: out.pos.reduce((m, y, i) => (i % 3 === 1 && y > m ? y : m), top),
    floor,
  };
}
