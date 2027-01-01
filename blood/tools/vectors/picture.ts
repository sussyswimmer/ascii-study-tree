// Writes pkg/scene/vectors/picture.json: whole frames of a garden put together as src/main.ts puts it together (island, land, study tree, base plants,
// animals, decorations and sky), as the original's raster draws them, cell by cell. Labels are left out: they are their own module's.
// Usage: node tools/vectors/picture.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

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
const { Raster }: Any = await import("../../../src/render/raster.ts");
const { buildMesh, TreeMeshes, ISLAND_EDGE, islandGround }: Any = await import("../../../src/render/garden.ts");
const { Rig, viewOf, COMPOSER_PX }: Any = await import("../../../src/render/camera.ts");
const { Terrain }: Any = await import("../../../src/render/terrain.ts");
const { PlantBed, placeFor, demoPlants }: Any = await import("../../../src/render/plants.ts");
const { Herd, perchesOf, ANIMALS }: Any = await import("../../../src/render/animals.ts");
const { DecorBed }: Any = await import("../../../src/render/decorations.ts");
const { treeShape, newestGrowth }: Any = await import("../../../src/render/tree.ts");
const { buildSky, isNight }: Any = await import("../../../src/render/sky.ts");
const { worldReach, SPACING }: Any = await import("../../../src/world/world.ts");
const { subjectColor }: Any = await import("../../../src/theme.ts");
const { readFileSync } = await import("node:fs");
const decorIds: string[] = JSON.parse(readFileSync(new URL("../../../assets/catalog/decorations.json", import.meta.url), "utf8")).decorations.map((d: Any) => d.id);

const LEVELS = 12;
const [COLS, ROWS, CW, CH] = [100, 60, 7, 10];

interface Scene {
  name: string; seed: number; points: number; land: number; hour: number; subjects: [number, number][]; plants: number; animals: string[]; cap: number;
  visitor: string; decor: string[]; yaw: number; zoom: number; to: number[]; frames: number; step: number;
}
const all: Any[] = ANIMALS.map((a: Any) => a.id);
const SCENES: Scene[] = [
  { name: "young", seed: 7, points: 0, land: 0, hour: 12, subjects: [[0, 1], [0, 1]], plants: 0, animals: [], cap: 3, visitor: "", decor: [], yaw: 0, zoom: 1, to: [], frames: 2, step: 500 },
  { name: "mid", seed: 123456, points: 2400, land: 2400, hour: 10, subjects: [[900, 1], [700, 0.6], [500, 0.3], [250, 0], [50, 1]], plants: 30, animals: ["snail", "butterfly", "rabbit", "bird"], cap: 3, visitor: "", decor: ["bench", "lantern", "fence", "pond"], yaw: 0, zoom: 1, to: [], frames: 80, step: 700 },
  { name: "old", seed: 99, points: 30000, land: 30000, hour: 23, subjects: [[6000, 1], [5000, 1], [4000, 0.8], [3000, 0.5], [3000, 1], [2500, 0.2], [2000, 1], [1500, 0], [1000, 1], [500, 0.4]], plants: 120, animals: all, cap: 5, visitor: "", decor: decorIds, yaw: 40, zoom: 0.75, to: [], frames: 60, step: 900 },
  { name: "far", seed: 3, points: 100000, land: 100000, hour: 16, subjects: [[50000, 1], [20000, 0.7]], plants: 900, animals: ["cat", "fox"], cap: 2, visitor: "", decor: [], yaw: -25, zoom: 1, to: [24, -17], frames: 3, step: 500 },
  { name: "visit", seed: 5, points: 6000, land: 6000, hour: 7, subjects: [[3000, 1], [2000, 1], [1000, 0.5]], plants: 60, animals: ["snail", "bird", "owl"], cap: 4, visitor: "white-stag", decor: ["birdbath", "beehive"], yaw: 15, zoom: 1.6, to: [], frames: 70, step: 600 },
];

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

const frames = SCENES.map((s) => {
  const [width, height] = [COLS * CW, ROWS * CH];
  const raster = grid(width, height, CW, CH);
  const night = isNight(s.hour);
  const subjects = s.subjects.map(([points, leaf], i) => ({ key: `subject-${i}`, points, leaf }));
  const shape = treeShape({ seed: s.seed, subjects, total: s.points });
  const tree = new TreeMeshes().build(shape, subjects.map((_, i) => subjectColor(i)), s.seed);
  const isle = buildMesh([{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }]);
  const head = Math.max(...tree.map((m: Any) => m.top));
  const rig = new Rig({ top: Math.max(isle.top, head), floor: isle.floor, head, edge: ISLAND_EDGE });
  rig.heading = s.yaw * (Math.PI / 180);
  rig.zoomTo(rig.cam.home / s.zoom);
  rig.limit = (x: number, z: number) => worldReach(s.seed, s.land, x, z) + SPACING;
  const fitted = rig.fit(width, height, COMPOSER_PX + CH);
  if (s.to.length) rig.travel(s.to[0], s.to[1], false);
  const terrain = new Terrain(s.seed, s.land);
  const plants = demoPlants(s.plants);
  const bed = new PlantBed(s.seed);
  bed.set(plants);
  const herd = new Herd(s.seed);
  herd.setAnimals(s.animals, s.cap);
  herd.setVisitor(s.visitor || null, false);
  const decor = new DecorBed(s.seed);
  decor.setLand(s.land);
  decor.set(s.decor);
  herd.setLand({
    radius: 4.8,
    groundAt: (x: number, z: number) => islandGround(Math.hypot(x, z)),
    trunk: 1.6 * shape.girth,
    trunkTop: shape.height,
    plants: plants.map((p: Any) => { const at = placeFor(p.slot); return [at.x, at.z]; }),
    obstacles: decor.obstacles(),
    perches: perchesOf(shape),
  });
  const scene: Any[] = [];
  for (let k = 0; k < s.frames; k++) {
    const clock = k * s.step;
    rig.aim(clock);
    const cam = rig.cam;
    const view = viewOf(cam);
    scene.length = 0;
    scene.push(isle, ...tree);
    const sight = { cam, view, rowPx: raster.rowPx };
    herd.update(clock / 1000, { night, paused: false, avoid: [], project: (x: number, y: number, z: number) => raster.cellFrom(cam, view, x, y, z), depthAt: (col: number, row: number) => raster.depthAt(col, row), sight });
    herd.meshes(cam, view, scene, sight.rowPx);
    bed.pick(cam, view, scene, clock, 1e9);
    decor.pick(cam, view, scene, clock, night, 1e9);
    terrain.pick(cam, view, scene, 1e9);
    raster.render(cam, 1, clock / 1000, scene, 0, undefined);
  }
  const sky = buildSky(s.hour, COLS, ROWS, CW, CH, fitted);
  raster.paint(ctx, 0, 0, sky, undefined, undefined, undefined, undefined);
  const level = new Uint8Array(COLS * ROWS), ink = new Uint8Array(COLS * ROWS * 3);
  for (let row = 0, i = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++, i++) {
      const p = raster.pixels[row * CH * COLS * CW + col * CW];
      level[i] = p === 0 ? 0 : ((p >>> 24) - 10) / 20 + 1;
      if (p !== 0) ink.set([p & 255, (p >> 8) & 255, (p >> 16) & 255], i * 3);
    }
  }
  const poses = herd.poses.map((p: Any) => [p.x, p.y, p.z, p.heading].map((v: number) => Math.round(v * 1e6) / 1e6));
  const counts = [scene.length, raster.verts, raster.tris, ...terrain.shown, ...bed.shown, ...decor.shown, herd.count];
  console.log(s.name, { meshes: counts[0], verts: counts[1], tris: counts[2], terrain: terrain.shown, bed: bed.shown, decor: decor.shown, herd: herd.count, lit: level.reduce((n, v) => n + (v ? 1 : 0), 0) });
  return { ...s, colours: subjects.map((_, i) => subjectColor(i)), poses, counts, level: Buffer.from(level).toString("base64"), ink: Buffer.from(ink).toString("base64") };
});


// ---- a garden as things happen to it: growth and its glint, new plants and decorations, a visitor, a session's end, nightfall, travel, pause and the opening ----

/** FNV-1a over a frame's levels and inks. */
function sum(level: Uint8Array, ink: Uint8Array): number {
  let h = 0x811c9dc5;
  for (const list of [level, ink]) for (const b of list) h = Math.imul(h ^ b, 0x01000193);
  return h >>> 0;
}

function story(): Any {
  const [width, height] = [COLS * CW, ROWS * CH];
  const raster = grid(width, height, CW, CH);
  const seed = 42;
  let land = 3000;
  const subjects = [[1500, 1], [1000, 0.7], [500, 0.4]].map(([points, leaf], i) => ({ key: `subject-${i}`, points, leaf }));
  const colours = subjects.map((_, i) => subjectColor(i));
  let shape = treeShape({ seed, subjects, total: land });
  const meshes = new TreeMeshes();
  let tree = meshes.build(shape, colours, seed);
  const isle = buildMesh([{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }]);
  const bounds = (): Any => { const head = Math.max(...tree.map((m: Any) => m.top)); return { top: Math.max(isle.top, head), floor: isle.floor, head, edge: ISLAND_EDGE }; };
  const rig = new Rig(bounds());
  rig.limit = (x: number, z: number) => worldReach(seed, land, x, z) + SPACING;
  const fitted = rig.fit(width, height, COMPOSER_PX + CH);
  const terrain = new Terrain(seed, land);
  let plants = demoPlants(20);
  const bed = new PlantBed(seed);
  bed.set(plants);
  const herd = new Herd(seed);
  herd.setAnimals(["snail", "butterfly", "rabbit", "bird", "cat"], 3);
  const decor = new DecorBed(seed);
  decor.setLand(land);
  decor.set(["bench", "lantern"]);
  const showLand = (): void =>
    herd.setLand({
      radius: 4.8,
      groundAt: (x: number, z: number) => islandGround(Math.hypot(x, z)),
      trunk: 1.6 * shape.girth,
      trunkTop: shape.height,
      plants: plants.map((p: Any) => { const at = placeFor(p.slot); return [at.x, at.z]; }),
      obstacles: decor.obstacles(),
      perches: perchesOf(shape),
    });
  showLand();
  let hour = 17;
  let sky = buildSky(hour, COLS, ROWS, CW, CH, fitted);
  let glinting: Set<number> | undefined;
  const scene: Any[] = [];
  const out: Any[] = [];
  for (let k = 0; k < 70; k++) {
    const clock = k * 400;
    if (k === 6) {
      subjects[0].points += 260;
      land += 260;
      const next = treeShape({ seed, subjects, total: land });
      glinting = newestGrowth(shape, next);
      shape = next;
      tree = meshes.build(shape, colours, seed, glinting);
      rig.frame(bounds());
      terrain.grow(land);
      decor.setLand(land);
      showLand();
    }
    if (k === 10) {
      plants = demoPlants(23);
      bed.set(plants, clock);
      decor.set(["bench", "lantern", "fence", "pond"], clock);
      showLand();
    }
    if (k === 14) herd.setVisitor("silver-fox", true);
    if (k === 24) herd.celebrate(clock / 1000);
    if (k === 30) { hour = 19; sky = buildSky(hour, COLS, ROWS, CW, CH, fitted); }
    if (k === 34) rig.travel(9, 11, true);
    if (k === 46) { herd.settle(); bed.settle(); }
    if (k === 52) herd.setAnimals(["snail", "owl", "fox"], 1);
    if (k === 56) { herd.setVisitor(null, false); rig.travel(0, 0, false); }
    const paused = k >= 42 && k < 48;
    if (!paused) rig.aim(clock);
    if (rig.gliding) rig.step(90);
    const cam = rig.cam;
    const view = viewOf(cam);
    const night = isNight(hour);
    scene.length = 0;
    scene.push(isle, ...tree);
    const sight = { cam, view, rowPx: raster.rowPx };
    const avoid = k % 9 < 4 ? [{ c0: 20, r0: 25, c1: 55, r1: 40 }] : [];
    herd.update((paused ? 41 * 400 : clock) / 1000, { night, paused, avoid, project: (x: number, y: number, z: number) => raster.cellFrom(cam, view, x, y, z), depthAt: (col: number, row: number) => raster.depthAt(col, row), sight });
    herd.meshes(cam, view, scene, sight.rowPx);
    bed.pick(cam, view, scene, clock, 1e9);
    decor.pick(cam, view, scene, clock, night, 1e9);
    terrain.pick(cam, view, scene, 1e9);
    const grow = k < 4 ? 0.3 + 0.2 * k : 1;
    const glint = k >= 6 && k < 10 ? 0.9 * (1 - (k - 6) / 4) ** 2 : 0;
    const wake = k >= 60 && k < 66 ? { x: 0, y: islandGround(0), z: 0, r: 1.5 * (k - 59), crest: 0.8 } : undefined;
    raster.render(cam, grow, clock / 1000, scene, glint, wake);
    const ripple = k >= 36 && k < 40 ? { x: 1, y: 0.2, z: 2, age: (k - 36) / 4 } : undefined;
    const veil = k >= 60 && k < 66 ? { sky: (k - 60) / 6, marks: [] } : undefined;
    raster.paint(ctx, 0, 0, sky, ripple, undefined, undefined, veil);
    const level = new Uint8Array(COLS * ROWS), ink = new Uint8Array(COLS * ROWS * 3);
    for (let row = 0, i = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++, i++) {
        const p = raster.pixels[row * CH * COLS * CW + col * CW];
        level[i] = p === 0 ? 0 : ((p >>> 24) - 10) / 20 + 1;
        if (p !== 0) ink.set([p & 255, (p >> 8) & 255, (p >> 16) & 255], i * 3);
      }
    }
    const places = herd.poses.reduce((a: number, p: Any) => a + p.x * 3 + p.y * 5 + p.z * 7, 0);
    const headings = herd.poses.reduce((a: number, p: Any) => a + p.heading, 0);
    out.push([sum(level, ink), scene.length, raster.tris, herd.count, Math.round(places * 1e5), Math.round(headings * 1e5)]);
  }
  console.log("story", out.at(-1), "arrivals", out.map((f) => f[3]).join(""));
  return { frames: out };
}
const told = story();

mkdirSync("pkg/scene/vectors", { recursive: true });
const text = JSON.stringify({ cols: COLS, rows: ROWS, cw: CW, ch: CH, covered: COMPOSER_PX + CH, scenes: frames, story: told.frames });
writeFileSync("pkg/scene/vectors/picture.json", `${text}\n`);
console.log(`${text.length} bytes`);
