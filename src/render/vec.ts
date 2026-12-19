// Small vector helpers shared by the tree's maths and the mesh builder.

export type V3 = [number, number, number];

export const UP: V3 = [0, 1, 0];

export const add = (a: V3, b: V3, s = 1): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const sub = (a: V3, b: V3): V3 => add(a, b, -1);
export const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const mix3 = (a: V3, b: V3, t: number): V3 => add(mul(a, 1 - t), b, t);
export const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

export function norm(a: V3): V3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l < 1e-9 ? [0, 1, 0] : mul(a, 1 / l);
}

/** A unit vector at right angles to t. */
export const perp = (t: V3): V3 => norm(cross(Math.abs(t[1]) < 0.9 ? UP : [1, 0, 0], t));

/** v turned by an angle around a unit axis (Rodrigues). */
export function turn(v: V3, axis: V3, angle: number): V3 {
  const c = Math.cos(angle);
  return add(add(mul(v, c), cross(axis, v), Math.sin(angle)), axis, dot(axis, v) * (1 - c));
}
