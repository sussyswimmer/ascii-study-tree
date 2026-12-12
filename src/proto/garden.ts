// The garden as a cloud of points: tree, flowers, ground and specks.
// Each point knows where it ends up, where it grows from, its normal, its material and its birth time.

import demo from "../../assets/catalog/demo.json";
import { rng } from "../render/scene";
import { subjectColor } from "../theme";

/** Points per square world unit. Several must land in each glyph cell to give surfaces their grain. */
const DENSITY = 230;
/** Share of the grow timeline a branch spends per world unit of length. */
const BRANCH_RATE = 0.05;
/** Petals carry this many times the base density, so they hold up when the camera comes close. */
const PETAL_DENSITY = 1.8;
const RAD = Math.PI / 180;
const TAU = Math.PI * 2;

/**
 * Solid points hide when they face away. Sheets are lit on both faces. Specks glow on their own.
 * Bush points carry the normal of the clump they belong to, so a clump of leaves shades like one round mass.
 */
export const SOLID = 0;
export const SHEET = 1;
export const SPECK = 2;
export const BUSH = 3;

export interface Cloud {
  count: number;
  /** Resting place, xyz per point. */
  pos: Float32Array;
  /** Where the point starts its growth. */
  from: Float32Array;
  /** Bezier control between from and pos. Flowers pass through a bud shape on the way. */
  via: Float32Array;
  nrm: Float32Array;
  /** Grow value (0 to 1) at which the point appears. */
  birth: Float32Array;
  /** Grow it takes to travel from `from` to `pos`. */
  span: Float32Array;
  /** Baked shade from 0 (buried) to 1 (open to the sky). */
  ao: Float32Array;
  /** How far the wind moves the point, in world units. */
  sway: Float32Array;
  phase: Float32Array;
  mat: Uint16Array;
  kind: Uint8Array;
  /** rgb (0 to 1) per material, as it glows on black. */
  palette: Float32Array;
  /** Top of the tree, for framing. */
  height: number;
  /** Points per square world unit on a plain surface, so the renderer knows what a full cell holds. */
  density: number;
}

type V3 = [number, number, number];
type Surf = (u: number, v: number) => V3;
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
  mat: [] as number[],
  kind: [] as number[],
  palette: [] as number[],
});
let out = fresh();
let rand = rng(1);

interface Attr {
  birth: number;
  span: number;
  mat: number;
  ao: number;
  sway: number;
  kind: number;
}

function put(p: V3, from: V3, n: V3, a: Attr, via: V3 = mix3(from, p, 0.5)): void {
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
  out.mat.push(a.mat);
  out.kind.push(a.kind);
}

function hex(c: string): V3 {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function mat(c: V3): number {
  out.palette.push(c[0], c[1], c[2]);
  return out.palette.length / 3 - 1;
}

/** Materials stepping through the colour stops, first to last. */
function ramp(stops: V3[], steps: number): number[] {
  return Array.from({ length: steps }, (_, i) => {
    const x = (i / (steps - 1)) * (stops.length - 1);
    const k = Math.min(stops.length - 2, Math.floor(x));
    return mat(mix3(stops[k], stops[k + 1], x - k));
  });
}
const hexRamp = (stops: string[], steps: number): number[] => ramp(stops.map(hex), steps);

/** The tone at x (0 to 1) along a ramp. */
const pick = (tones: number[], x: number): number => tones[Math.round(clamp01(x) * (tones.length - 1))];

/** Wind reach at a place: more with height and with distance from the trunk. */
const windAt = (p: V3): number => 0.0011 * p[1] * p[1] + 0.008 * Math.hypot(p[0], p[2]);

// ---- primitives ----

interface Node {
  p: V3;
  t: V3;
  n: V3;
  r: number;
  birth: number;
  sway: number;
}

/** A tube along the nodes. Ridges run its length and catch the light like bark. */
function tube(nodes: Node[], tones: number[], ridges: number, amp: number, span: number, roots = 0): void {
  const twist = rand() * TAU;
  for (let i = 0; i + 1 < nodes.length; i++) {
    const a = nodes[i];
    const b = nodes[i + 1];
    const ds = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]);
    const count = Math.floor(Math.PI * (a.r + b.r) * ds * DENSITY + rand());
    const bn = cross(a.t, a.n);
    for (let j = 0; j < count; j++) {
      const f = rand();
      const th = rand() * TAU;
      const c = mix3(a.p, b.p, f);
      const wave = th * ridges + twist + Math.sin(c[1] * 1.7) * 1.4;
      const ridge = Math.sin(wave);
      // Root lobes swell the foot of the trunk.
      const lobe = roots ? 0.55 * Math.exp(-Math.max(0, c[1]) * 2.4) * Math.max(0, Math.cos(th * roots + twist)) : 0;
      const r = (a.r + (b.r - a.r) * f) * (1 + amp * ridge + lobe);
      const radial = add(mul(a.n, Math.cos(th)), bn, Math.sin(th));
      const tangent = add(mul(a.n, -Math.sin(th)), bn, Math.cos(th));
      put(add(c, radial, r), c, norm(add(radial, tangent, -amp * ridges * 0.7 * Math.cos(wave))), {
        birth: a.birth + (b.birth - a.birth) * f,
        span,
        mat: pick(tones, ridge * 0.35 + 0.5 + (rand() - 0.5) * 0.3),
        ao: roots ? 0.55 + 0.45 * clamp01(c[1] / 1.2) : 1,
        sway: a.sway + (b.sway - a.sway) * f,
        kind: SOLID,
      });
    }
  }
}

/**
 * A folded, drooping leaf blade. It unfurls from its base.
 * With a clump centre the leaf is lit as part of that clump: its normals lean away from the centre.
 */
function leaf(base: V3, axis: V3, len: number, wide: number, birth: number, tones: number[], sway: number, tint: number, clump?: V3): void {
  const side = norm(cross(axis, Math.abs(axis[1]) > 0.95 ? [1, 0, 0] : UP));
  const face = cross(side, axis);
  const hw = len * wide;
  const droop = 0.25 + rand() * 0.3;
  const fold = 0.45;
  const n = Math.round(len * 2 * hw * DENSITY);
  const o1 = rand();
  const o2 = rand();
  for (let i = 0; i < n; i++) {
    const u = (o1 + i * 0.7548776662) % 1;
    const v = ((o2 + i * 0.5698402909) % 1) * 2 - 1;
    const shape = Math.sin(Math.PI * u ** 0.7) ** 0.85;
    if (rand() > shape) continue; // keeps the density even where the blade narrows
    const w = hw * shape;
    const rise = fold * Math.abs(v) * w - droop * len * u * u;
    const p = add(add(add(base, axis, len * u), side, v * w), face, rise);
    let nrm = norm(add(add(face, axis, 2 * droop * u), side, -fold * Math.sign(v)));
    if (clump) nrm = norm(add(mul(nrm, 0.3), norm(sub(p, clump)), 0.7));
    // One tone per leaf, brightening to the tip, with a darker midrib: each leaf stays one stroke.
    const tone = (tint + 0.5 * u) * (Math.abs(v) < 0.18 ? 0.6 : 1);
    put(p, base, nrm, { birth, span: 0.08, mat: pick(tones, tone), ao: 0.55 + 0.45 * u, sway: sway + 0.03 * u, kind: clump ? BUSH : SHEET });
  }
}

/**
 * Samples a surface into two-sided points. `weight` thins samples where the surface narrows.
 * With a bud surface the points pass through the bud on their way out from the origin.
 */
function sheet(
  open: Surf,
  bud: Surf | null,
  origin: V3,
  area: number,
  look: (u: number, v: number) => [mat: number, ao: number],
  birth: number,
  span: number,
  sway: number,
  weight?: (u: number) => number,
): void {
  const n = Math.round(area * DENSITY);
  const o1 = rand();
  const o2 = rand();
  for (let i = 0; i < n; i++) {
    const u = (o1 + i * 0.7548776662) % 1;
    const v = ((o2 + i * 0.5698402909) % 1) * 2 - 1;
    if (weight && rand() > weight(u)) continue;
    const p = open(u, v);
    // Step inward near an edge so the difference stays on the surface.
    const du = open(u + (u > 0.9 ? -0.02 : 0.02), v);
    const dv = open(u, v + (v > 0.9 ? -0.02 : 0.02));
    const [m, ao] = look(u, v);
    const via = bud ? add(mul(bud(u, v), 2), mix3(origin, p, 0.5), -1) : undefined;
    put(p, origin, norm(cross(sub(du, p), sub(dv, p))), { birth, span, mat: m, ao, sway, kind: SHEET }, via);
  }
}

interface PetalShape {
  len: number;
  /** Half width at the widest point. */
  hw: number;
  /** Lean away from the flower's axis at the base and at the tip, in degrees. Past 90 curls back. */
  tilt: [number, number];
  /** How late the lean arrives: above 1 keeps the petal straight and curls the rim. */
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

/** A petal that opens from a tight bud. `tone` and `shade` map a place on the petal to colour and occlusion. */
function petal(
  base: V3,
  h: V3,
  rho: V3,
  q: PetalShape,
  budTilt: [number, number],
  tones: number[],
  birth: number,
  sway: number,
  tone: (u: number, v: number) => number,
  shade: (u: number, v: number) => number,
): Surf {
  const phase = rand() * TAU;
  const open = petalSurf(base, h, rho, q, phase);
  const bud = petalSurf(base, h, rho, { ...q, len: q.len * 0.6, hw: q.hw * 0.45, tilt: budTilt }, phase);
  sheet(open, bud, base, q.len * 2 * q.hw * PETAL_DENSITY, (u, v) => [pick(tones, tone(u, v)), shade(u, v)], birth, 0.2, sway, q.outline);
  return open;
}

const lance = (u: number): number => Math.sin(Math.PI * u ** 0.62) ** 0.8;
const oblong = (u: number): number => Math.sqrt(1 - u ** 6) * Math.min(1, 0.3 + 4 * u);
const ovate = (u: number): number => Math.sin(Math.PI * u ** 0.85) ** 0.55;
const round = (u: number): number => Math.sin(Math.PI * u ** 1.1) ** 0.4;

// ---- flower heads: c is the centre, h the way the flower faces, size scales the whole head ----

type Head = (c: V3, h: V3, size: number, birth: number, sway: number, petals: string[], accent: string[]) => void;

/** Six long petals that curl back, a pale throat, dark freckles, six stamens. */
const lily: Head = (c, h, size, birth, sway, petals, accent) => {
  const tones = hexRamp(petals, 7);
  const [spot, filament, anther] = accent.map((a) => mat(hex(a)));
  const rho = perp(h);
  for (let k = 0; k < 6; k++) {
    const inner = k % 2;
    const q: PetalShape = { len: (1.6 - inner * 0.12) * size, hw: (0.25 + inner * 0.05) * size, tilt: [34 + inner * 6, 100], pw: 1.5, cup: 0.6, ruffle: 0.1, outline: lance };
    const surf = petal(c, h, turn(rho, h, k * 60 * RAD), q, [3, 12], tones, birth + k * 0.006, sway,
      (u, v) => (Math.abs(v) < 0.16 && u > 0.12 && u < 0.85 ? 0.3 : u * 0.6 + v * v * 0.4),
      (u) => (0.35 + 0.65 * clamp01(u * 2)) * (1 - inner * 0.14));
    for (let s = 0; s < 16; s++) {
      const p = surf(0.14 + rand() * 0.4, (rand() - 0.5) * 1.1);
      put(add(p, h, 0.03), c, h, { birth: birth + 0.05, span: 0.2, mat: spot, ao: 0.9, sway, kind: SHEET });
    }
  }
  for (let k = 0; k < 6; k++) {
    const away = turn(rho, h, (k * 60 + 30) * RAD);
    const along = (s: number): V3 => add(add(c, h, 1.05 * size * s), away, (0.34 * s * s + 0.06 * s) * size);
    for (let j = 0; j < 36; j++) put(along(j / 35), c, away, { birth: birth + 0.06, span: 0.2, mat: filament, ao: 0.9, sway, kind: SHEET });
    for (let j = 0; j < 20; j++) {
      const off: V3 = [(rand() - 0.5) * 0.2, (rand() - 0.5) * 0.2, (rand() - 0.5) * 0.2];
      put(add(along(1), off), c, norm(off), { birth: birth + 0.08, span: 0.2, mat: anther, ao: 1, sway, kind: SHEET });
    }
  }
};

/** A ring of narrow rays in two layers around a domed disc. */
const daisy: Head = (c, h, size, birth, sway, petals, accent) => {
  const tones = hexRamp(petals, 5);
  const disc = hexRamp(accent, 4);
  const rho = perp(h);
  const tau = cross(h, rho);
  const rays = 13;
  for (let k = 0; k < rays; k++) {
    const back = k % 2;
    const away = turn(rho, h, (k / rays) * TAU);
    const q: PetalShape = { len: (1.05 + back * 0.1) * size, hw: 0.13 * size, tilt: [70 + back * 8, 96 + back * 8], pw: 1, cup: -0.4, ruffle: 0.08, outline: oblong };
    petal(add(c, away, 0.2 * size), h, away, q, [2, 14], tones, birth + back * 0.02, sway,
      (u, v) => u * 0.75 + (1 - Math.abs(v)) * 0.25,
      (u) => (0.45 + 0.55 * clamp01(u * 1.6)) * (1 - back * 0.35));
  }
  const R = 0.36 * size;
  sheet((u, v) => {
    const r = R * Math.sqrt(u);
    return add(add(add(c, h, 0.24 * size * (1 - u)), rho, r * Math.cos(v * Math.PI)), tau, r * Math.sin(v * Math.PI));
  }, null, c, Math.PI * R * R * 3, (u) => [pick(disc, u + (rand() - 0.5) * 0.5), 0.75 + 0.25 * (1 - u)], birth, 0.15, sway);
};

/** Six broad petals in two whorls, closed into a cup. */
const tulip: Head = (c, h, size, birth, sway, petals) => {
  const tones = hexRamp(petals, 7);
  const rho = perp(h);
  for (let k = 0; k < 6; k++) {
    const inner = k % 2;
    const q: PetalShape = { len: (1.85 - inner * 0.12) * size, hw: 0.62 * size, tilt: [74, -15], pw: 0.55, cup: 0.8, ruffle: 0.05, outline: ovate };
    petal(add(c, h, inner * 0.04), h, turn(rho, h, k * 60 * RAD), q, [42, -30], tones, birth + inner * 0.02, sway,
      (u, v) => u ** 1.2 * 0.8 + Math.abs(v) * 0.2,
      (u, v) => (0.45 + 0.55 * u) * (1 - inner * 0.25) * (1 - 0.3 * v * v));
  }
};

/** A golden-angle spiral of cupped petals: tight and upright inside, open with a curled rim outside. */
const rose: Head = (c, h, size, birth, sway, petals) => {
  const tones = hexRamp(petals, 7);
  const rho = perp(h);
  const count = 22;
  for (let k = 0; k < count; k++) {
    const f = k / (count - 1);
    const away = turn(rho, h, k * 2.4);
    const q: PetalShape = { len: (0.7 + 0.8 * f) * size, hw: (0.36 + 0.34 * f) * size, tilt: [4 + 40 * f, 12 + 118 * f], pw: 2.3, cup: 0.95 - 0.35 * f, ruffle: 0.1 + 0.12 * f, outline: round };
    petal(add(c, away, (0.03 + 0.22 * f) * size), h, away, q, [2, 6], tones, birth + f * 0.05, sway,
      (u) => u ** 1.4 * 0.8 + f * 0.2,
      (u) => (0.3 + 0.7 * f) * (0.25 + 0.75 * u ** 1.2) * (1 - (k % 3) * 0.1));
  }
};

/** A hanging bell with a flared, six-lobed lip. */
const bell: Head = (c, h, size, birth, sway, petals) => {
  const tones = hexRamp(petals, 6);
  const rho = perp(h);
  const tau = cross(h, rho);
  const wide = (u: number): number => 0.09 + 0.3 * (1 - (1 - u) ** 3) + 0.2 * u ** 8;
  const surf = (k: number): Surf => (u, v) => {
    const a = v * Math.PI;
    const r = k * wide(u) * (1 + 0.2 * u ** 6 * Math.cos(a * 6));
    return add(add(add(c, h, k * 1.05 * u), rho, r * Math.cos(a)), tau, r * Math.sin(a));
  };
  sheet(surf(size), surf(0.35 * size), c, TAU * 0.6 * 1.05 * size * size, (u) => [pick(tones, u * 0.85 + (rand() - 0.5) * 0.2), 0.55 + 0.45 * u], birth, 0.2, sway, (u) => wide(u) / 0.6);
};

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
}

const FLOWERS: Flower[] = [
  { head: lily, az: -58, dist: 6.0, tall: 3.1, size: 1.5, nod: 58, petals: ["#d9f08a", "#ff2a86", "#ff4f9c", "#ff8cc0", "#ffd3e6"], accent: ["#7a0c3a", "#e8ffc0", "#ff9a2e"] },
  { head: daisy, az: 26, dist: 6.4, tall: 1.8, size: 1.35, nod: 52, petals: ["#a9a2e0", "#efeaff", "#ffffff"], accent: ["#ffe04a", "#ffb300", "#e07400"] },
  { head: tulip, az: 70, dist: 5.4, tall: 2.6, size: 1.25, nod: 12, petals: ["#5a0812", "#e0202c", "#ff4038", "#ff7a48", "#ffc24a"], accent: [] },
  { head: rose, az: -84, dist: 8.6, tall: 2.0, size: 1.45, nod: 56, petals: ["#6a0016", "#c40030", "#f51848", "#ff5674", "#ffa3b0"], accent: [] },
  { head: bell, az: 98, dist: 8.0, tall: 3.6, size: 1.5, nod: 0, hang: true, petals: ["#3346d0", "#5878ff", "#7ea4ff", "#c0d8ff"], accent: [] },
  { head: lily, az: 150, dist: 5.6, tall: 3.8, size: 1.4, nod: 55, petals: ["#fff0a0", "#ff6a0a", "#ff8a1e", "#ffb347", "#ffe2a0"], accent: ["#5a1804", "#fff2c0", "#8a3a10"] },
  { head: daisy, az: -146, dist: 5.4, tall: 3.6, size: 1.3, nod: 50, petals: ["#ff8a00", "#ffc21a", "#ffe86a"], accent: ["#a8642a", "#6a3a12", "#3a1c08"] },
  { head: tulip, az: -22, dist: 6.6, tall: 1.6, size: 1.2, nod: 10, petals: ["#34105e", "#7b3fd1", "#a86bff", "#caa4ff", "#f2e4ff"], accent: [] },
  { head: rose, az: 58, dist: 8.4, tall: 1.7, size: 1.4, nod: 54, petals: ["#b8482e", "#ff8658", "#ffab7a", "#ffd0a8", "#fff2e0"], accent: [] },
];

function flower(f: Flower, order: number, stemTones: number[], leafTones: number[]): void {
  const az = f.az * RAD;
  const away: V3 = [Math.sin(az), 0, Math.cos(az)];
  const base = mul(away, f.dist);
  const start = 0.5 + order * 0.02;
  const RISE = 0.14;
  // Hanging stems climb, then arch over so the bells clear the stem.
  const at = (s: number): V3 =>
    f.hang
      ? add(add(base, UP, f.tall * Math.sin(s * 2.05)), away, f.tall * 0.42 * s * s)
      : add(add(base, UP, f.tall * s), away, f.tall * 0.1 * s * s);
  const tangent = (s: number): V3 => norm(sub(at(s + 0.01), at(s - 0.01)));
  const swayAt = (s: number): number => 0.012 + 0.07 * s * s;

  const nodes: Node[] = [];
  for (let k = 0; k <= 14; k++) {
    const s = k / 14;
    const t = tangent(s);
    nodes.push({ p: at(s), t, n: perp(t), r: 0.09 - 0.035 * s, birth: start + RISE * s, sway: swayAt(s) });
  }
  tube(nodes, stemTones, 0, 0, 0.06);

  for (let k = 0; k < 2; k++) {
    const s = 0.1 + k * 0.2;
    const axis = norm(add(turn(away, UP, 1.3 + k * 2.8), UP, 1.2 - k * 0.2));
    leaf(at(s), axis, 1.5 - k * 0.3 + rand() * 0.4, 0.17, start + RISE * s, leafTones, swayAt(s), rand() * 0.3);
  }

  if (f.hang) {
    for (let k = 0; k < 4; k++) {
      const s = 0.56 + k * 0.14;
      const drop = norm(add([0, -1, 0], turn(away, UP, (k % 2 ? 1 : -1) * 0.9), 0.32));
      const p = at(s);
      const c = add(p, drop, 0.3);
      for (let j = 0; j < 9; j++) put(mix3(p, c, j / 8), p, away, { birth: start + RISE * s, span: 0.05, mat: stemTones[1], ao: 1, sway: swayAt(s), kind: SHEET });
      f.head(c, drop, f.size, start + RISE * s + 0.04 + k * 0.02, swayAt(s) * 1.3, f.petals, f.accent);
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
  wood: number[];
  leaf: number[];
  /** Leaf density from 0 (bare) to 1 (full): how recently the subject was studied. */
  density: number;
}

/** A spray of leaves around a twig tip, lit as one clump. */
function tuft(tip: V3, dir: V3, count: number, birth: number, look: Look): void {
  const side = perp(dir);
  const tint = rand() * 0.3;
  for (let j = 0; j < count; j++) {
    const spread = (15 + 65 * (j / Math.max(1, count - 1))) * RAD;
    const d = norm(add(turn(turn(dir, side, spread), dir, j * 2.4), UP, 0.2));
    leaf(add(tip, dir, -rand() * 0.3), d, 0.9 + rand() * 0.6, 0.36, birth + rand() * 0.03, look.leaf, windAt(tip) * 1.2, tint + rand() * 0.2, add(tip, dir, 0.25));
  }
}

function bough(start: V3, dir: V3, len: number, r0: number, birth0: number, depth: number, look: Look): void {
  const steps = Math.max(4, Math.round(len / 0.14));
  const step = len / steps;
  const nodes: Node[] = [];
  let p = start;
  let t = dir;
  let n = perp(t);
  let fork = len * (depth ? 0.4 : 0.36) + rand() * 0.3;
  let roll = rand() * TAU;
  for (let k = 0; k <= steps; k++) {
    const f = k / steps;
    const r = r0 * (1 - 0.86 * f) + 0.02;
    const birth = birth0 + f * len * BRANCH_RATE;
    nodes.push({ p, t, n, r, birth, sway: windAt(p) });
    if (depth < 2 && k * step >= fork && f < 0.88) {
      fork += (depth ? 0.9 : 1.1) + rand() * 0.5;
      roll += 2.4; // golden angle: forks never stack on one side
      const away = turn(t, turn(n, t, roll), (30 + rand() * 22) * RAD);
      bough(p, norm(add(away, UP, 0.15)), len * (1 - f) * 0.75 + 0.5, r * 0.72, birth, depth + 1, look);
    }
    if (depth > 0 && k % 2 === 1 && f > 0.35 && rand() < look.density ** 1.5) {
      roll += 2.4;
      const away = norm(add(turn(t, turn(n, t, roll), 60 * RAD), UP, 0.3));
      leaf(p, away, 0.7 + rand() * 0.4, 0.36, birth + 0.01, look.leaf, windAt(p) * 1.2, rand() * 0.4, add(p, away, -0.4));
    }
    // Boughs reach for the light, with a little wander.
    t = norm([t[0] + (rand() - 0.5) * 0.08, t[1] + 0.012 + (rand() - 0.5) * 0.06, t[2] + (rand() - 0.5) * 0.08]);
    n = norm(add(n, t, -dot(n, t)));
    p = add(p, t, step);
  }
  tube(nodes, look.wood, 5, 0.05, 0.12);
  const tip = nodes[steps];
  tuft(tip.p, tip.t, Math.round((depth ? 9 : 12) * look.density ** 1.5), tip.birth, look);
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
  const girth = Math.min(0.8, 0.2 + 0.0075 * Math.sqrt(total));
  const top = H * 1.04;
  const a1 = rand() * TAU;
  const a2 = rand() * TAU;
  const axis = (y: number): V3 => [0.32 * Math.sin(y * 0.5 + a1) * (y / H), y, 0.24 * Math.sin(y * 0.42 + a2) * (y / H)];
  const radius = (y: number): number => girth * (1 - 0.8 * (Math.max(0, y) / top) ** 0.8);
  const born = (y: number): number => 0.02 + (0.36 * Math.max(0, y)) / H;

  const bark = hexRamp(["#4a3222", "#8f6844", "#c79a68", "#f2dcb4"], 5);
  const nodes: Node[] = [];
  for (let y = -0.15; y <= top; y += 0.12) {
    const p = axis(y);
    const t = norm(sub(axis(y + 0.05), axis(y - 0.05)));
    const flare = girth * 0.9 * Math.exp(-Math.max(0, y) * 2.2);
    nodes.push({ p, t, n: perp(t), r: radius(y) + flare, birth: born(y), sway: windAt(p) });
  }
  tube(nodes, bark, 9, 0.09, 0.3, 5);

  let reach = top;
  subjects.forEach((s, i) => {
    const lift = i / Math.max(1, subjects.length - 1);
    const y = H * (0.45 + 0.5 * lift);
    // Each bough turns 145 degrees from the last: left, right, back, front. Later subjects sit higher and climb more.
    const az = (285 + i * 145) * RAD;
    const el = (12 + 45 * lift) * RAD;
    const dir: V3 = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
    const c = glow(hex(subjectColor(i)));
    const wood = mix3(c, hex("#b08a62"), 0.4);
    const look: Look = {
      wood: ramp([mul(wood, 0.5), mul(wood, 0.85), mix3(wood, [1, 1, 1], 0.15)], 4),
      leaf: ramp([mul(c, 0.5), c, mix3(c, [1, 1, 1], 0.35)], 5),
      density: s.leaf,
    };
    const len = 0.2 * Math.sqrt(s.points);
    bough(axis(y), dir, len, Math.min(radius(y) * 0.85, 0.1 + 0.2 * Math.sqrt(s.points / most)), born(y), 0, look);
    reach = Math.max(reach, y + len * Math.sin(el) + 2);
  });
  return reach;
}

// ---- ground and air ----

function ground(): void {
  const blades = hexRamp(["#0f4020", "#1f7030", "#3f9a44", "#74c060"], 5);
  const soil = hexRamp(["#26331e", "#4a5a34", "#5e5038"], 3);
  // Grass comes in clumps, each lit as one mass, so the ground reads as tufts and not as static.
  for (let i = 0; i < 90; i++) {
    const r = 0.9 + 8 * rand() ** 0.8;
    const a = rand() * TAU;
    const base: V3 = [r * Math.sin(a), 0, r * Math.cos(a)];
    const tint = rand() * 0.35;
    for (let j = 0; j < 7; j++) {
      const lean = turn([0.5 + rand() * 0.5, 0, 0], UP, rand() * TAU);
      const len = (0.45 + 0.6 * rand()) * (1 - r / 18);
      leaf(add(base, lean, 0.15), norm(add(lean, UP, 1.6)), len, 0.1, 0.01 + 0.025 * r + rand() * 0.03, blades, 0.03, tint + rand() * 0.2, add(base, UP, 0.1));
    }
  }
  for (let i = 0; i < 900; i++) {
    const r = 9.4 * Math.sqrt(rand());
    const a = rand() * TAU;
    const p: V3 = [r * Math.sin(a), 0, r * Math.cos(a)];
    put(p, p, UP, { birth: 0.01 + 0.03 * r, span: 0.01, mat: pick(soil, rand()), ao: 1 - r / 13, sway: 0, kind: SOLID });
  }
}

function specks(): void {
  const tones = hexRamp(["#fff1b8", "#ffd0ea", "#bfe4ff", "#ffffff"], 6);
  for (let i = 0; i < 90; i++) {
    const r = 1.5 + 9.5 * rand();
    const a = rand() * TAU;
    const p: V3 = [r * Math.sin(a), 0.6 + 11 * rand(), r * Math.cos(a)];
    put(p, add(p, UP, -0.8), UP, { birth: 0.05 + 0.85 * rand(), span: 0.1, mat: pick(tones, rand()), ao: 0.45 + 0.55 * rand(), sway: 0.25, kind: SPECK });
    out.phase[out.phase.length - 1] = rand() * TAU; // each speck drifts on its own
  }
}

/** Builds the whole garden. The same seed and the same points always give the same cloud. */
export function buildGarden(): Cloud {
  out = fresh();
  rand = rng(demo.treeSeed);
  ground();
  const height = tree();
  const stems = hexRamp(["#1f5a28", "#3a9a48", "#7ad468"], 4);
  const leaves = hexRamp(["#0f4a22", "#1f7a36", "#3fa64a", "#7ccf68"], 5);
  FLOWERS.forEach((f, i) => flower(f, i, stems, leaves));
  specks();
  return {
    count: out.kind.length,
    pos: new Float32Array(out.pos),
    from: new Float32Array(out.from),
    via: new Float32Array(out.via),
    nrm: new Float32Array(out.nrm),
    birth: new Float32Array(out.birth),
    span: new Float32Array(out.span),
    ao: new Float32Array(out.ao),
    sway: new Float32Array(out.sway),
    phase: new Float32Array(out.phase),
    mat: new Uint16Array(out.mat),
    kind: new Uint8Array(out.kind),
    palette: new Float32Array(out.palette),
    height,
    density: DENSITY,
  };
}
