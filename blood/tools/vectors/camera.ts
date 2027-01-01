// Writes pkg/scene/vectors/camera.json: what the original camera answers over a spread of windows, moves and places, and the ground its framing is held to.
// Usage: node tools/vectors/camera.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { type Bounds, type Camera, COMPOSER_PX, groundUnder, pointUnder, Rig, sees, viewOf } from "../../../src/render/camera.ts";
import { placeOf } from "../../../src/render/decorations.ts";
import { buildMesh, ISLAND_EDGE, islandRim, islandTop } from "../../../src/render/garden.ts";
import { ISLAND_CAPACITY, PLANT_REACH, placeFor } from "../../../src/render/plants.ts";
import { CELL } from "../../../src/theme.ts";
import { SPACING, worldReach } from "../../../src/world/world.ts";

const TAU = Math.PI * 2;
const isle = buildMesh([{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }]);
const numbers = (c: Camera): number[] => [c.yaw, c.pitch, c.dist, ...c.target, c.focal, c.halfW, c.halfH, c.home, c.hazeFrom, c.hazeDepth, c.farFrom, c.farDepth];

// ---- the rig, move by move ----

/** One move, its numbers, and the camera after it. `seen` leaves the rig alone, so its camera is the one it gives. */
interface Move {
  op: string;
  a: number[];
  cam: number[];
  gliding: boolean;
}
const runs: { bounds: number[]; moves: Move[] }[] = [];
/** Bounds as numbers: top, floor, then the head and the edge where there are any. */
const boundsFrom = (b: number[]): Bounds => ({ top: b[0], floor: b[1], head: b.length > 2 ? b[2] : undefined, edge: b.length > 3 ? [b[3], b[4]] : undefined });
const young = [isle.top, isle.floor, 2, ...ISLAND_EDGE];
const old = [15, isle.floor, 15, ...ISLAND_EDGE];
const run = (bounds: number[], moves: [op: string, ...a: number[]][]): void => {
  const rig = new Rig(boundsFrom(bounds));
  const done: Move[] = [];
  for (const [op, ...a] of moves) {
    let cam: Camera = rig.cam;
    if (op === "frame") rig.frame(boundsFrom(a));
    else if (op === "zoom") rig.zoomTo(a[0]);
    else if (op === "seen") cam = rig.seen(a[0], a[1], a[2]);
    else if (op === "turn") rig.turn(a[0], a[1]);
    else if (op === "fit") rig.fit(a[0], a[1], a[2]);
    else if (op === "aim") rig.aim(a[0]);
    else if (op === "travel") rig.travel(a[0], a[1], a[2] === 1);
    else if (op === "pan") rig.pan(a[0], a[1], a[2] === 1);
    else if (op === "settle") rig.settle();
    else if (op === "step") rig.step(a[0]);
    else if (op === "heading") rig.heading = a[0];
    else if (op === "round") rig.limit = () => a[0];
    else if (op === "land") rig.limit = (x, z) => worldReach(a[0], a[1], x, z) + SPACING;
    else throw new Error(op);
    done.push({ op, a, cam: numbers(cam), gliding: rig.gliding });
  }
  runs.push({ bounds, moves: done });
};
const glide: [string, ...number[]][] = Array.from({ length: 30 }, () => ["step", 33]);
run([12, -3], [["travel", 3, 4, 0], ["round", 10], ["travel", 4, -2, 0], ["travel", 9, 0, 1], ...glide, ["step", 16], ["travel", -40, 20, 1], ["step", 500], ["step", 7], ["travel", 2, 2, 1], ["step", 100], ["settle"], ["travel", 0, 0, 1], ["step", 2000]]);
run([12, -3], [["fit", 1100, 720, 0], ["round", 10], ["heading", 0.7], ["aim", 0], ["pan", 2.4, 0, 0], ["pan", 0, 3.5, 0], ["pan", 30, -20, 0], ["pan", -2.4, 1, 1], ["step", 40], ["aim", 9000], ["turn", 120, 60], ["turn", -900, 900], ["turn", 0, -5000], ["aim", 31234.5]]);
run([12, -3], [["round", 2], ["travel", 1, 0, 0], ["travel", 30, 30, 0], ["travel", 1e9, -1e9, 0], ["round", 0], ["travel", 5, 5, 0]]);
run(young, [["fit", 1100, 720, 78], ["zoom", 10], ["zoom", 0], ["zoom", 1e9], ["fit", 1366, 650, 78], ["frame", ...old], ["fit", 1920, 1080, 156], ["fit", 700, 1200, 78], ["fit", 240, 200, 0], ["fit", 1100, 720, 5000], ["fit", 1100, 720, -4]]);
run(old, [["fit", 1366, 650, 78], ["seen", 1, 0, 0], ["seen", 0.52, 0.3, -0.07], ["seen", 0.1, -1, 2], ["seen", 3, 0, -1], ["zoom", 12], ["seen", 0.9, 0.1, 0.1], ["frame", 16.5, isle.floor, 15, ...ISLAND_EDGE], ["frame", 16.5, isle.floor, 15], ["frame", 16.5, isle.floor]]);
run(old, [7, 0xdeadbeef].flatMap((seed): [string, ...number[]][] => [["land", seed, 0], ["travel", 50, 0, 0], ["land", seed, 600], ["travel", 50, 1, 0], ["travel", 20, 50, 0], ["travel", -60, 30, 0], ["travel", -9, -60, 0], ["land", seed, 15000], ["travel", 70, -400, 0], ["pan", 300, 0, 1], ["step", 33], ["travel", 0, 0, 0]]));

// ---- the view, what is in sight, and what lies under a place on screen ----

const views: { cam: number[]; view: number[]; balls: { at: number[]; sees: boolean }[]; under: { at: number[]; point: number[]; ground: number[] }[] }[] = [];
for (const [w, h, zoom, heading, tilt, x, z] of [[1100, 720, 1, 0, 0, 0, 0], [1366, 650, 0.4, 0.9, 40, 6, -3], [700, 900, 1.4, -2.2, -42, -12, 9], [1920, 1080, 0.7, 2.6, 200, 1, 30]]) {
  const rig = new Rig(boundsFrom(old));
  rig.limit = () => 60;
  rig.fit(w, h, 78);
  rig.zoomTo(rig.cam.home * zoom);
  rig.heading = heading;
  rig.turn(0, tilt);
  rig.aim(0);
  rig.travel(x, z, false);
  const v = viewOf(rig.cam);
  const balls: { at: number[]; sees: boolean }[] = [];
  for (let i = 0; i < 120; i++) {
    const a = i * 2.399963;
    const far = 1.1 ** (i % 60) * 0.7;
    const at = [x + Math.sin(a) * far, (i % 7) * 2 - 3, z + Math.cos(a) * far, [0, 0.5, 2, 6][i % 4]];
    balls.push({ at, sees: sees(rig.cam, v, at[0], at[1], at[2], at[3]) });
  }
  const under: { at: number[]; point: number[]; ground: number[] }[] = [];
  for (const right of [-w / 2, 0, w / 3]) for (const up of [-h / 2, -40, 90, h / 2]) for (const depth of [0, 25, -1]) under.push({ at: [right, up, depth], point: pointUnder(rig.cam, v, right, up, depth) ?? [], ground: groundUnder(rig.cam, v, right, up, depth) ?? [] });
  views.push({ cam: numbers(rig.cam), view: [v.bx, v.by, v.bz, v.rx, v.rz, v.ux, v.uy, v.uz], balls, under });
}

// ---- the ground that stands over the composer: the turf's rim, the pond's shore and each island plant's foot ----

const nano = (x: number): number => Math.round(x * 1e9) / 1e9;
const rim: number[] = [];
const pond: number[] = [];
const plants: number[] = [];
for (let k = 0; k < 720; k++) {
  const a = (k / 720) * TAU;
  rim.push(islandRim(a) * Math.sin(a), ISLAND_EDGE[1], islandRim(a) * Math.cos(a));
}
const place = placeOf(7, "pond");
if (!place) throw new Error("the pond has its place");
for (const [x, z, r] of place.feet) for (let k = 0; k < 16; k++) pond.push(x + r * Math.sin((k / 16) * TAU), (islandTop(x, z) ?? 0) - 0.05, z + r * Math.cos((k / 16) * TAU));
for (let slot = 0; slot < ISLAND_CAPACITY; slot++) {
  const p = placeFor(slot);
  for (let k = 0; k < 8; k++) plants.push(p.x + PLANT_REACH * Math.sin((k / 8) * TAU), (islandTop(p.x, p.z) ?? 0) - 0.05, p.z + PLANT_REACH * Math.cos((k / 8) * TAU));
}

const out = { runs, views, composer: COMPOSER_PX, row: CELL.h, top: isle.top, floor: isle.floor, edge: [...ISLAND_EDGE], rim: rim.map(nano), pond: pond.map(nano), plants: plants.map(nano) };
mkdirSync(new URL("../../pkg/scene/vectors/", import.meta.url), { recursive: true });
const text = JSON.stringify(out);
writeFileSync(new URL("../../pkg/scene/vectors/camera.json", import.meta.url), text);
console.log(`camera.json: ${runs.length} runs, ${views.length} views, ${Math.round(text.length / 1024)} KB`);
