// Writes pkg/scene/vectors/raster.json: what the original draws in each cell of small frames, of hand-made meshes, a piece of the island and a plot of land,
// with every light, wake, outline, sky, label and drop it can lay over them. Lists of numbers are little-endian bytes in base64.
// Usage: node tools/vectors/raster.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

// The renderer names its neighbours without their ending, as the bundler lets it.
registerHooks({
  resolve(name, context, next) {
    try {
      return next(name, context);
    } catch (e) {
      if (name.startsWith(".")) return next(`${name}.ts`, context);
      throw e;
    }
  },
});
// biome-ignore lint/suspicious/noExplicitAny: the renderer's own grid is set up by hand, past its private names.
type Any = any;
const { Raster, levelFor, pack }: Any = await import("../../../src/render/raster.ts");
const { buildMesh, PALETTE, TONES }: Any = await import("../../../src/render/garden.ts");
const { Rig }: Any = await import("../../../src/render/camera.ts");
const { plotAt }: Any = await import("../../../src/world/world.ts");
const LEVELS = 12;

// ---- small tools ----

let state = 20261224;
/** A number from 0 to 1, the same ones on every run. */
const rand = (): number => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a: number, b: number): number => a + (b - a) * rand();
const b64 = (list: { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }): string => Buffer.from(list.buffer, list.byteOffset, list.byteLength).toString("base64");
/** Numbers kept to 1/2048, so a mesh fits in 16 bits a number and both sides start from the same one. */
const FINE = 2048;
const short = (list: ArrayLike<number>): string => b64(Int16Array.from(list, (v) => Math.round(v * FINE)));
const trim = (list: Float32Array): void => list.forEach((v, i) => { list[i] = Math.round(v * FINE) / FINE; });

// ---- the meshes ----

const THREE = ["pos", "from", "via", "nrm"];
const ONE = ["birth", "span", "ao", "sway", "tone"];

/** The part of a mesh whose triangles and dots stand where `keep` says, with its vertices numbered afresh. */
function part(m: Any, keep: (x: number, y: number, z: number) => boolean): Any {
  const to = new Map<number, number>();
  const at = (v: number): boolean => keep(m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]);
  const take = (v: number): number => to.get(v) ?? (to.set(v, to.size), to.size - 1);
  const index: number[] = [], ramp: number[] = [], dots: number[] = [], dotRamp: number[] = [];
  for (let t = 0; t < m.tris; t++) {
    const three = [0, 1, 2].map((k) => m.index[t * 3 + k]);
    if (three.every(at)) { index.push(...three.map(take)); ramp.push(m.ramp[t]); }
  }
  for (let d = 0; d < m.dots.length; d++) if (at(m.dots[d])) { dots.push(take(m.dots[d])); dotRamp.push(m.dotRamp[d]); }
  const from = [...to.keys()];
  const out: Any = { verts: from.length, tris: ramp.length, index: Uint32Array.from(index), ramp: Uint16Array.from(ramp), dots: Uint32Array.from(dots), dotRamp: Uint16Array.from(dotRamp) };
  for (const k of THREE) out[k] = Float32Array.from(from.flatMap((v) => [m[k][v * 3], m[k][v * 3 + 1], m[k][v * 3 + 2]]));
  for (const k of ONE) out[k] = Float32Array.from(from, (v) => m[k][v]);
  for (const k of ["gust", "kind"]) out[k] = Uint8Array.from(from, (v) => m[k][v]);
  return out;
}

/** Loose triangles of every kind, half of them with a bud to pass through, and dots among them. */
function bits(ramps: number): Any {
  const n = 72;
  const m: Any = { verts: n, tris: 20, index: new Uint32Array(60), ramp: new Uint16Array(20), dots: new Uint32Array(12), dotRamp: new Uint16Array(12), fresh: new Uint8Array(n) };
  for (const k of THREE) m[k] = new Float32Array(n * 3);
  for (const k of ONE) m[k] = new Float32Array(n);
  for (const k of ["gust", "kind"]) m[k] = new Uint8Array(n);
  for (let v = 0; v < n; v++) {
    const t = Math.floor(v / 3);
    if (v % 3 === 0) m.pos.set([between(-3, 3), between(0.5, 4), between(-3, 3)], v * 3);
    else m.pos.set([0, 1, 2].map((k) => m.pos[(v - (v % 3)) * 3 + k] + between(-1.4, 1.4)), v * 3);
    const turn = between(0, 6.28), up = between(-1, 1), flat = Math.sqrt(1 - up * up);
    m.nrm.set([flat * Math.sin(turn), up, flat * Math.cos(turn)], v * 3);
    m.from.set([m.pos[v * 3] * 0.3, 0.2, m.pos[v * 3 + 2] * 0.3], v * 3);
    m.via.set([0, 1, 2].map((k) => (m.pos[v * 3 + k] + m.from[v * 3 + k]) / 2 + between(-0.4, 0.4)), v * 3);
    m.birth[v] = between(0, 0.7);
    m.span[v] = between(0.05, 0.4);
    m.ao[v] = between(0.2, 1.1);
    m.sway[v] = between(0, 0.3);
    m.tone[v] = between(0, TONES - 1);
    m.gust[v] = Math.floor(rand() * 64);
    m.kind[v] = v < 60 ? [0, 1, 3, 0, 1][t % 5] : 2;
    m.fresh[v] = t % 3 === 0 ? 1 : 0;
  }
  for (let i = 0; i < 60; i++) m.index[i] = i;
  for (let t = 0; t < 20; t++) m.ramp[t] = t % ramps;
  for (let d = 0; d < 12; d++) { m.dots[d] = 60 + d; m.dotRamp[d] = d % ramps; }
  return m;
}

/** Two walls, one before the other, that the grid's samples fall on exactly, so a shared edge is filled by one side alone. */
function walls(): Any {
  const spots = [[-2, 0, 0], [2, 0, 0], [2, 4, 0], [-2, 4, 0], [-1, 1, 1], [1, 1, 1], [1, 3, 1], [-1, 3, 1]];
  const flat = (v: number[]): Float32Array => Float32Array.from(v);
  const pos = flat(spots.flat());
  return {
    verts: 8, tris: 4, pos, from: pos.slice(), via: pos.slice(), nrm: flat(spots.flatMap(() => [0, 0, 1])), birth: new Float32Array(8), span: new Float32Array(8).fill(0.25),
    ao: new Float32Array(8).fill(1), sway: new Float32Array(8), tone: flat([0, 11, 5, 3, 8, 8, 8, 8]), gust: new Uint8Array(8), kind: new Uint8Array(8),
    index: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]), ramp: Uint16Array.from([0, 0, 1, 1]), dots: new Uint32Array(0), dotRamp: new Uint16Array(0),
  };
}

const isle = part(buildMesh([{ kind: "island" }]), (x, y, z) => y > -0.6 && z > 1.5 && Math.abs(x) < 1.6);
const plot = plotAt(7, 11);
const land = part(buildMesh([{ kind: "plot", plot, detail: 0, world: 7 }]), (x, y, z) => Math.hypot(x - plot.x, z - plot.z) < 1.25);
// The palette is cut down to the colours these use, so the file holds only those.
const ramps = new Map<number, number>();
const again = (r: number): number => ramps.get(r) ?? (ramps.set(r, ramps.size), ramps.size - 1);
for (const m of [isle, land]) for (const k of ["ramp", "dotRamp"]) m[k] = m[k].map(again);
const rgb = [...ramps.keys()].flatMap((r) => PALETTE.slice(r * TONES * 3, (r + 1) * TONES * 3)).map((v: number) => Math.round(v * FINE) / FINE);
PALETTE.length = 0;
PALETTE.push(...rgb);
const meshes: Any[] = [isle, land, bits(ramps.size), walls()];
for (const m of meshes) {
  for (const k of [...THREE, ...ONE]) trim(m[k]);
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < m.verts; v++) for (const k of ["pos", "from", "via"]) { const p = [0, 1, 2].map((a) => m[k][v * 3 + a]); lo = lo.map((a, i) => Math.min(a, p[i])); hi = hi.map((a, i) => Math.max(a, p[i])); }
  m.ball = [...lo.map((a, i) => Math.round(((a + hi[i]) / 2) * 100) / 100), Math.ceil(Math.hypot(...lo.map((a, i) => hi[i] - a)) / 2 + 0.4)];
}

// ---- the frames ----

/** The original's grid at a size, with made-up glyphs: a level's mask is one coverage, so a pixel names its level. */
function grid(width: number, height: number, cw: number, ch: number): Any {
  const r: Any = new Raster();
  const cols = Math.floor(width / cw), rows = Math.floor(height / ch), cells = cols * rows;
  Object.assign(r, {
    cw, ch, cols, rows, zs: new Float32Array(cells * 4), ls: new Float32Array(cells * 4), ms: new Uint16Array(cells * 4), hs: new Uint8Array(cells * 4),
    cz: new Float32Array(cells), cl: new Float32Array(cells), cm: new Uint16Array(cells), cc: new Uint8Array(cells), ch_: new Uint8Array(cells),
    image: { width, height }, pixels: new Uint32Array(width * height), masks: new Uint8Array(LEVELS * cw * ch),
  });
  for (let i = 0; i < r.masks.length; i++) r.masks[i] = Math.floor(i / (cw * ch)) * 20 + 10;
  return r;
}
const ctx: Any = { putImageData: () => undefined };
const camera = (rig: Any, w: number, h: number): Any => { rig.fit(w, h, 0); return rig.cam; };
const numbers = (c: Any): number[] => [c.yaw, c.pitch, c.dist, ...c.target, c.focal, c.halfW, c.halfH, c.home, c.hazeFrom, c.hazeDepth, c.farFrom, c.farDepth, c.near ?? 1];

interface Part { mesh: number; grow?: number; glint?: number; dim?: number; pose?: number[]; ball?: number[]; halo?: number }
interface Frame {
  name: string; cells: [cols: number, rows: number, cw: number, ch: number]; cam: Any; grow?: number; time?: number; glint?: number; wake?: number[]; parts: Part[]; sky?: boolean; ripple?: number[]; veil?: number;
}
const frames: Any[] = [];
function frame(f: Frame): void {
  const [cols, rows, cw, ch] = f.cells;
  const r = grid(cols * cw, rows * ch, cw, ch);
  const shown = f.parts.map((p) => {
    const m = { ...meshes[p.mesh] };
    for (const k of ["grow", "glint", "dim", "halo", "ball"] as const) if (p[k] !== undefined) m[k] = p[k];
    if (p.pose) m.pose = Float32Array.from(p.pose);
    return m;
  });
  const wake = f.wake && { x: f.wake[0], y: f.wake[1], z: f.wake[2], r: f.wake[3], crest: f.wake[4] };
  r.render(f.cam, f.grow ?? 1, f.time ?? 0, shown, f.glint ?? 0, wake);
  const sky = f.sky ? { level: Uint8Array.from({ length: cols * rows }, (_, i) => (i * 7) % 13), rgb: Uint32Array.from({ length: cols * rows }, (_, i) => 0x302010 + i) } : undefined;
  const ripple = f.ripple && { x: f.ripple[0], y: f.ripple[1], z: f.ripple[2], age: f.ripple[3] };
  r.paint(ctx, 0, 0, sky, ripple, undefined, undefined, f.veil === undefined ? undefined : { sky: f.veil });
  const level = new Uint8Array(cols * rows), ink = new Uint8Array(cols * rows * 3), depth = new Float32Array(cols * rows);
  for (let row = 0, i = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++, i++) {
      const p = r.pixels[row * ch * cols * cw + col * cw];
      level[i] = p === 0 ? 0 : ((p >>> 24) - 10) / 20 + 1;
      ink.set([p & 255, (p >> 8) & 255, (p >> 16) & 255], i * 3);
      depth[i] = r.depthAt(col, row);
    }
  }
  const spot = r.cellOf(0.5, 1, -0.25) ?? [];
  const skyShown = level.reduce((n, v) => n + (v ? 1 : 0), 0);
  console.log(f.name, { filled: r.filled, drawn: r.drawn, shown: r.shown, lit: skyShown });
  frames.push({
    name: f.name, cells: f.cells, cam: numbers(f.cam), grow: f.grow ?? 1, time: f.time ?? 0, glint: f.glint ?? 0, wake: f.wake ?? [], sky: f.sky ?? false, ripple: f.ripple ?? [], veil: f.veil ?? -1,
    parts: f.parts.map((p) => ({ mesh: p.mesh, grow: p.grow ?? -1, glint: p.glint ?? 0, dim: p.dim ?? 1, pose: p.pose ?? [], ball: p.ball ?? [], halo: p.halo ?? 0 })),
    counts: [r.filled, r.drawn, r.shown, r.tris, r.verts], spot, level: b64(level), ink: b64(ink), depth: b64(depth),
  });
}

/** A camera looking at a place from `away` units off. */
function look(w: number, h: number, yaw: number, pitch: number, away: number, target: number[]): Any {
  const rig = new Rig({ top: 5, floor: -1, head: 2, edge: [5.5, -0.3] });
  const cam = camera(rig, w, h);
  return { ...cam, yaw, pitch, dist: away, target, home: 12 };
}
/** A turn about the upright axis with a scale, and a move. */
const posed = (a: number, s: number, x: number, y: number, z: number): number[] =>
  [Math.cos(a) * s, 0, Math.sin(a) * s, 0, s, 0, -Math.sin(a) * s, 0, Math.cos(a) * s, x, y, z].map((v) => Math.fround(v));

frame({ name: "island", cells: [44, 24, 7, 10], cam: look(308, 240, 0.2, 0.25, 6, [0, 0.4, 2.5]), parts: [{ mesh: 0 }, { mesh: 2 }] });
frame({ name: "land", cells: [40, 24, 7, 10], cam: look(280, 240, -0.9, 0.3, 3.2, [Math.round(plot.x), 0.5, Math.round(plot.z)]), time: 2.3, parts: [{ mesh: 1 }], sky: true });
frame({ name: "growing", cells: [36, 24, 7, 10], cam: look(252, 240, 2.1, 0.1, 9, [0, 2, 0]), grow: 0.55, time: 41.7, glint: 0.8, parts: [{ mesh: 2 }, { mesh: 0, grow: 0.3, glint: 0.4 }, { mesh: 3, grow: 0.1 }] });
frame({
  name: "posed", cells: [36, 22, 9, 13], cam: look(324, 286, -0.4, 0.2, 10, [0, 2, 0]), time: 3.1,
  parts: [{ mesh: 3, dim: 0.5 }, { mesh: 2, pose: posed(1.1, 0.5, 0.4, 0.3, 1.5), ball: [0, 2, 0, 6], halo: 3 }, { mesh: 2, pose: posed(-2, 0.4, -1, 1, 2), ball: [0, 2, 0, 6], halo: 20, glint: 0.3 }, { mesh: 0, halo: 3 }],
});
frame({ name: "wake", cells: [40, 24, 7, 10], cam: look(280, 240, 0, 0.35, 8, [0, 0.5, 2]), wake: [0, 0, 1, 2.6, 0.8], veil: 0.5, parts: [{ mesh: 0 }, { mesh: 2 }, { mesh: 3 }], sky: true });
frame({ name: "dark", cells: [6, 4, 7, 10], cam: look(42, 40, 0, 0.35, 8, [0, 0.5, 2]), wake: [0, 0, 1, 0, 1], veil: 0, parts: [{ mesh: 0 }], sky: true });
frame({ name: "ripple", cells: [40, 20, 14, 20], cam: look(560, 400, 0.3, 0.5, 3.6, [0, 0, 3]), ripple: [0.3, 0, 3.4, 0.25], parts: [{ mesh: 0 }, { mesh: 2, halo: 7 }] });
frame({ name: "far", cells: [44, 18, 7, 10], cam: { ...look(308, 180, 0, 0.2, 9, [0, 1, 0]), hazeFrom: 2, hazeDepth: 6, farFrom: 6.5, farDepth: 4, near: 5 }, parts: [{ mesh: 0 }, { mesh: 2 }, { mesh: 3 }], sky: true });

// ---- labels, drops and marks, pixel by pixel ----

const r = grid(59, 50, 4, 6);
for (let i = 0; i < r.masks.length; i++) r.masks[i] = [0, 90, 255, 30, 0, 200][(i * 7 + Math.floor(i / 24)) % 6];
const cam = look(56, 48, 0.1, 0.2, 8, [0, 1.5, 0]);
r.render(cam, 1, 1, [meshes[3], meshes[2]], 0);
const mask = (cells: number): Uint8Array => Uint8Array.from({ length: cells * 24 }, () => (rand() < 0.4 ? 0 : rand() < 0.3 ? 255 : Math.floor(rand() * 255)));
const texts: [text: string, cells: number, alpha: Uint8Array][] = [["'", 1, mask(1)], ["@", 1, mask(1)], ["[AB]", 4, mask(4)], ["x", 1, mask(1)]];
for (const [text, cells, alpha] of texts) r.texts.set(text, { cells, alpha });
const marks = [[3, 2, "@", 0x80c0ff], [-1, 2, "@", 1], [13, 7, "@", 0x00ff10], [14, 0, "@", 7]] as const;
const labels = [[5, 4, "[AB]", 0x60ff90, 1], [-2, 1, "[AB]", 0xffffff, 0.35], [12, 6, "[AB]", 0x2040f0, 0.8], [2, 8, "x", 5, 1], [2, -1, "x", 5, 1], [9, 0, "x", 0x123456, 0]] as const;
const rain = [[1, 1], [4, 4], [13, 0], [14, 3], [2, 8], [0, 7]];
const before = (r.paint(ctx, 1, 1), new Uint32Array(r.pixels));
r.paint(
  ctx, 1, 1, undefined, undefined, labels.map(([col, row, text, rgb, light]) => ({ col, row, text, rgb, light })), rain.map(([col, row], id) => ({ id, col, row })),
  { sky: 1, marks: marks.map(([col, row, glyph, rgb]) => ({ col, row, glyph, rgb })) },
);
const overlay = {
  size: [59, 50, 4, 6], cam: numbers(cam), masks: b64(r.masks), texts: texts.map(([text, cells, alpha]) => ({ text, cells, alpha: b64(alpha) })),
  marks: marks.map(([col, row, glyph, rgb]) => [col, row, glyph.charCodeAt(0), rgb]), labels: labels.map(([col, row, text, rgb, light]) => ({ col, row, text, rgb, light })), rain, before: b64(before), after: b64(new Uint32Array(r.pixels)),
};

// ---- single numbers ----

const levels: number[][] = [];
for (let i = 0; i < 60; i++) { const a = [Math.round(between(0, 1.3) * 1000) / 1000, [0, 0.25, 0.5, 0.75, 1][i % 5], i % 7, i % 3]; levels.push([...a, levelFor(a[0], a[1], a[2], a[3])]); }
const packs: number[][] = [];
for (let i = 0; i < 20; i++) { const a = [between(0, 1.2), between(0, 1), between(0, 1), between(0, 1.5)].map((v) => Math.round(v * 1000) / 1000); packs.push([...a, pack(a.slice(0, 3), a[3])]); }

mkdirSync("pkg/scene/vectors", { recursive: true });
const out = {
  levels, packs, rgb,
  meshes: meshes.map((m) => ({
    verts: m.verts, tris: m.tris, ball: m.ball, pos: short(m.pos), from: short(m.from), via: short(m.via), nrm: short(m.nrm), birth: short(m.birth), span: short(m.span), ao: short(m.ao), sway: short(m.sway), tone: short(m.tone),
    gust: b64(m.gust), kind: b64(m.kind), index: b64(Uint16Array.from(m.index)), ramp: b64(m.ramp), dots: b64(Uint16Array.from(m.dots)), dot_ramp: b64(m.dotRamp), fresh: b64(m.fresh ?? new Uint8Array(0)),
  })),
  frames, overlay,
};
const text = JSON.stringify(out);
writeFileSync("pkg/scene/vectors/raster.json", `${text}\n`);
console.log(`${text.length} bytes, ${meshes.map((m) => m.verts)} vertices, ${rgb.length / 36} ramps`);
