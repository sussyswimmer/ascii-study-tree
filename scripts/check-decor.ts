// check:decor: the decorations' contract (spec 2.5 "How P7b builds decorations", src/render/decorations.ts). Pure, so it runs in Node with no browser.
// Where a decoration stands is fixed by the garden's seed and its own id and by nothing else: not which others are earned, not the land's points, not
// what was asked before. In every garden every decoration finds a place clear of the trunk, every plant slot (the island's and the first beds'), the
// other decorations, the island's turf, and the land's trees and solid scenery; soft low growth may brush one only where the garden leaves no other
// place, and never at its root. What lies in the lane before the trunk lies flat. Nothing past the rim stands in the arc the opening camera looks
// over: the lanterns make a horseshoe round the sides and the back, even on its two sides however many are earned. No place asks a camera
// anything; this check does. Projected through the real opening camera (the garden's own Rig, framed as main.ts frames it), at 1100 x 720, 1366 x 650
// and 1920 x 1080, under a young tree and the tallest, and at both ends of the idle drift, every decoration, the pond with the rest, shows whole
// above the composer. Every mesh is the same every time, finite, inside its feet and its height, and small. In lit colour (tone, ramp, baked light and bright together) every one
// is quieter than the rare, epic and legendary plants, the fence most of all, and the same rule fails a white one. Lanterns are lit at night, the
// lamp alone, and unlit by day. The bed builds only a new decoration, grows it in while motion runs, passes over ids the catalogue does not hold,
// shows nothing that has no ground under it, and never drops one from a frame while its other mesh waits to be built.
// Usage: node scripts/check-decor.ts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import decorFile from "../assets/catalog/decorations.json" with { type: "json" };
import { type Camera, COMPOSER_PX, DRIFT, Rig, type View, viewOf } from "../src/render/camera.ts";
import {
  askedDecor,
  buildDecor,
  type Circle,
  CUT_OUT,
  DECOR,
  DECOR_GAP,
  DECOR_GLINT_MS,
  DECOR_HALO,
  DECOR_NEAR,
  DECOR_START,
  DecorBed,
  type DecorLook,
  type DecorPlace,
  FLAT,
  FRONT_OPEN,
  ARC_FROM,
  LANTERN_APART,
  OUT_MAX,
  placeOf,
  placesFor,
  RIM_GAP,
  RING,
  SOFT_ROOT,
  TRUNK_KEEP,
} from "../src/render/decorations.ts";
import { buildMesh, buildTree, hex, ISLAND_EDGE, islandRim, islandTop, type Mesh, PALETTE, PLOT_DROP, SOLID, SPECK, TONES } from "../src/render/garden.ts";
import { BED_SEATS, buildPlant, CATALOG, HEIGHT_BAND, ISLAND_CAPACITY, LANE, LANE_DEPTH, PLANT_REACH, placeFor } from "../src/render/plants.ts";
import { treeShape } from "../src/render/tree.ts";
import { DECOR_CATALOG } from "../src/state/plant-rules.ts";
import { CELL } from "../src/theme.ts";
import { groundAt, outlineAt, type Plot, plotsInRect, REACH_MAX } from "../src/world/world.ts";
import { slowness, yardstick } from "./yardstick.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const TAU = Math.PI * 2;
const DEG = 360 / TAU;
/**
 * Gardens walked for the placement rules: the first 320, and gardens found hard on the way here. In 3099278209, 920, 1065, 2094, 603 and 2762 a wood
 * fills one side of the belt, and a lantern once fell to the other side; in 24405847, 1950, 3204 and 4816 the back is so grown over that the fence
 * once had 5 panels, 4 or 3.
 */
const HARD_SEEDS = [3099278209, 24405847, 603, 920, 1065, 1950, 2094, 2762, 3204, 4816, 7862];
/**
 * The one garden found in 12,800 whose fence is still short of 6 panels: its back and both flanks are grown over at every line the fence tries. It
 * has 5, and is walked so that it gets no shorter.
 */
const SHORT_FENCE = 7862;
const WALKED = [...Array.from({ length: 320 }, (_, i) => i + 1), ...HARD_SEEDS];
const SEEDS = WALKED.length;
/** The windows the opening is held to: the one Tilth opens with, a small laptop's and a full screen's. */
const WINDOWS: readonly (readonly [w: number, h: number])[] = [[1100, 720], [1366, 650], [1920, 1080]];
/** The tallest tree the opening is held to. The tallest that grows stands a little under it. */
const TREE_MOST = 21;
/** The points of a garden that has just earned its first decoration: 30 hours. */
const FIRST_LAND = 30 * 60;
/** Nothing but a lantern stands taller than the tallest plant; a lantern may reach this. */
const TALLEST = HEIGHT_BAND.legendary[1];
const LANTERN_TALLEST = 1.4;
/** Slots a decoration could come near: the island's and the beds out to 12 units. The check looks further than the placement does. */
const SLOTS = Array.from({ length: ISLAND_CAPACITY + 40 * BED_SEATS }, (_, i) => placeFor(i)).filter((p) => Math.hypot(p.x, p.z) < OUT_MAX + 1);

// 1. The catalogue: 21 decorations, ids, hours and order as they were, each with a look the renderer knows.
const WANT: [id: string, hours: number][] = [
  ["bench", 30], ["lantern", 50], ["fence", 60], ["pond", 70], ["birdbath", 80], ["beehive", 90],
  ...Array.from({ length: 15 }, (_, i): [string, number] => [`lantern-${i + 2}`, 110 + 10 * i]),
];
const IDS = WANT.map(([id]) => id);
{
  const file = (decorFile as unknown as { decorations: { id: string; hours: number; look?: Record<string, unknown> }[] }).decorations;
  assert.deepEqual(file.map((d) => [d.id, d.hours]), WANT, "decorations.json holds its 21 decorations, in order, with their hours");
  assert.deepEqual(DECOR.map((d) => d.id), IDS, "the renderer reads the same catalogue");
  assert.deepEqual(DECOR_CATALOG.decorations.map((d) => d.id), IDS, "and so does the store");
  const forms = new Set(["bench", "lantern", "fence", "pond", "birdbath", "beehive"]);
  for (const d of DECOR) {
    const look = d.look as unknown as Record<string, unknown>;
    assert.ok(look && forms.has(String(look.form)), `${d.id} has a look with a form the renderer knows`);
    assert.equal(look.form, d.id.replace(/-\d+$/, ""), `${d.id} is drawn as what it is called`);
    for (const key of ["body", "trim", "accent", "detail", "dark", "glow"]) {
      const stops = look[key];
      if (stops === undefined) continue;
      assert.ok(Array.isArray(stops) && stops.length >= 2 && stops.every((c) => typeof c === "string" && /^#[0-9a-f]{6}$/.test(c)), `${d.id} ${key} is a ramp of colours`);
    }
    // Quieter than a rare plant: its baked light never passes a common plant's.
    assert.ok(typeof look.bright === "number" && look.bright > 0.5 && look.bright <= 1, `${d.id} is built no brighter than a common plant (${String(look.bright)})`);
    const cap = look.form === "lantern" ? LANTERN_TALLEST : TALLEST;
    assert.ok(typeof look.tall === "number" && look.tall > 0 && look.tall <= cap, `${d.id} is ${String(look.tall)} tall, ${cap} at most`);
    // A lantern lights its lamp and nothing else: no look asks for a pool of light on the ground.
    assert.equal(look.pool, undefined, `${d.id} throws no pool of light`);
  }
  assert.equal(DECOR.filter((d) => d.look.form === "lantern").length, RING, `${RING} lanterns make the horseshoe`);
  ok(`catalogue: ${file.length} decorations in their order with their hours, each with a look; none brighter than a common plant`);
}

// ---- the garden as the check sees it, worked out here and not asked of decorations.ts ----

interface Scene {
  plots: Plot[];
  /** Trees and solid things, each with its full reach. */
  hard: Circle[];
  /** Ferns, tall grass and wild flowers, each with its full reach. */
  soft: Circle[];
}
const sceneOf = (seed: number, points = 100_000): Scene => {
  const span = OUT_MAX + REACH_MAX + 1;
  const plots = plotsInRect(seed, points, -span, -span, span, span);
  const hard: Circle[] = [];
  const soft: Circle[] = [];
  for (const p of plots) {
    for (const t of p.trees) hard.push([t.x, t.z, t.reach]);
    for (const q of p.props) (q.kind === "fern" || q.kind === "grass" ? soft : hard).push([q.x, q.z, q.reach]);
    for (const f of p.flowers) soft.push([f.x, f.z, f.reach]);
  }
  // Scenery is gathered from far around, since a tree reaches far from its plot; what could not touch the belt is then set aside.
  const near = ([x, z, r]: Circle): boolean => Math.hypot(x, z) - r < OUT_MAX + 0.5;
  return { plots: plots.filter((p) => Math.hypot(p.x, p.z) - p.radius < OUT_MAX + 0.5), hard: hard.filter(near), soft: soft.filter(near) };
};
/** The land's turf at a place as garden.ts builds it, or nothing where no plot lies. */
const landTop = (seed: number, plots: readonly Plot[], x: number, z: number): number | undefined => {
  let top: number | undefined;
  for (const p of plots) {
    if (p.index === 0) continue;
    const d = Math.hypot(x - p.x, z - p.z);
    const edge = outlineAt(p, Math.atan2(x - p.x, z - p.z));
    if (d > edge) continue;
    const y = groundAt(seed, x, z) - PLOT_DROP * (d / edge) ** 2;
    if (top === undefined || y > top) top = y;
  }
  return top;
};
const groundTop = (seed: number, plots: readonly Plot[], x: number, z: number): number | undefined => {
  const isle = islandTop(x, z);
  const land = landTop(seed, plots, x, z);
  return isle === undefined ? land : land === undefined ? isle : Math.max(isle, land);
};
const gap = (a: Circle, b: Circle): number => Math.hypot(a[0] - b[0], a[1] - b[1]) - a[2] - b[2];
/** Nine places on a circle: its middle and eight round its edge. */
const around = ([x, z, r]: Circle): [number, number][] => [[x, z], ...Array.from({ length: 8 }, (_, k): [number, number] => [x + r * Math.sin((k / 8) * TAU), z + r * Math.cos((k / 8) * TAU)])];
const placeKey = (p: DecorPlace): string => `${p.id} ${p.x} ${p.z} ${p.yaw} ${p.clear} ${p.brushed} ${p.feet.join(";")} ${(p.panels ?? []).map((q) => `${q.x0},${q.z0},${q.x1},${q.z1}`).join(";")}`;
const layoutKey = (seed: number): string => placesFor(seed).map(placeKey).join("\n");

// 2. A place is fixed by the seed and the id, and by nothing else.
{
  const first = [1, 7, 2026, 99, 4_000_000_000].map(layoutKey);
  // Asked again after other gardens, in another order.
  for (let seed = 300; seed < 310; seed++) placesFor(seed);
  const again = [4_000_000_000, 99, 2026, 7, 1].map(layoutKey).reverse();
  assert.deepEqual(again, first, "the same garden lays its decorations out the same way, whatever was asked before");
  // A fresh copy of the module that has laid out nothing else, asked in another order.
  const other = (await import(`../src/render/decorations.ts?fresh=${Date.now()}`)) as typeof import("../src/render/decorations.ts");
  const fresh = [2026, 1, 99].map((seed) => other.placesFor(seed).map(placeKey).join("\n"));
  assert.deepEqual(fresh, [first[2], first[0], first[3]], "a fresh start gives the same places");
  for (const id of IDS) assert.equal(placeKey(placeOf(7, id) as DecorPlace), placeKey(placesFor(7)[IDS.indexOf(id)]), `${id} is asked for alone and stands in the same place`);
  assert.equal(placeOf(7, "gazebo"), undefined, "an id the catalogue does not hold has no place");
  assert.notEqual(first[0], first[1], "another garden lays them out its own way");

  // Earning: a garden with only some of them, in any order, on land of any size, with plants or without, stands each where the whole catalogue would.
  const whole = new DecorBed(7);
  whole.setLand(FIRST_LAND);
  whole.set(IDS);
  const at = new Map(whole.places.map((p) => [p.id, `${p.x} ${p.y} ${p.z}`]));
  let subsets = 0;
  for (const [ids, points] of [[["lantern-9"], FIRST_LAND], [["beehive", "bench"], 6000], [["lantern-16", "pond", "fence", "lantern"], 100_000], [[...IDS].reverse(), 250 * 60]] as const) {
    const some = new DecorBed(7);
    some.setLand(points);
    some.set(ids);
    for (const p of some.places) assert.equal(`${p.x} ${p.y} ${p.z}`, at.get(p.id), `${p.id} stands in the same place when ${ids.length} are earned on land of ${points} points`);
    assert.equal(some.places.length, ids.length);
    subsets++;
  }
  // One by one, as they are earned: none ever moves.
  const growing = new DecorBed(7);
  growing.setLand(FIRST_LAND);
  for (let n = 1; n <= IDS.length; n++) {
    growing.set(IDS.slice(0, n), n * 1000);
    growing.setLand(FIRST_LAND + n * 600);
    for (const p of growing.places) assert.equal(`${p.x} ${p.y} ${p.z}`, at.get(p.id), `${p.id} has not moved now that ${n} are earned`);
  }
  // Pinned for three gardens, so a change to where things stand has to be meant: it would move the decorations of every garden already grown.
  const pin = (seed: number): string => createHash("sha256").update(placesFor(seed).map((p) => `${p.id} ${p.x.toFixed(4)} ${p.z.toFixed(4)} ${p.yaw.toFixed(4)} ${p.panels?.length ?? 0}`).join("\n")).digest("hex").slice(0, 16);
  const PINS: [seed: number, pin: string][] = [[1, "a1cfe62b30d6797a"], [7, "154f076a859b374c"], [2026, "b5be850884071fcb"]];
  for (const [seed, pinned] of PINS) assert.equal(pin(seed), pinned, `the places of garden ${seed} are as pinned`);
  ok(`places: fixed by seed and id (asked in any order, from a fresh start, alone, ${subsets} subsets on four sizes of land, earned one by one), pinned for three gardens`);
}

// The opening camera, as the garden itself frames it (main.ts: a Rig over the island's mesh and the tree's, fitted over the composer). A decoration
// is a reward, so it has to show where the garden opens: above the composer, in the three windows, under a young tree and the tallest, and all
// the while the view drifts from side to side.
interface Sight {
  w: number;
  h: number;
  top: number;
  /** Where the idle drift has the view: 0, or one of its two ends. */
  yaw: number;
  cam: Camera;
  view: View;
}
/** Where a place is drawn, in CSS px from the window's top left: raster.ts's projection. */
const project = ({ cam, view: v }: Sight, x: number, y: number, z: number): [sx: number, sy: number] => {
  const [dx, dy, dz] = [x - cam.target[0], y - cam.target[1], z - cam.target[2]];
  const k = cam.focal / (cam.dist - (dx * v.bx + dy * v.by + dz * v.bz));
  return [cam.halfW + (dx * v.rx + dz * v.rz) * k, cam.halfH - (dx * v.ux + dy * v.uy + dz * v.uz) * k];
};
/** How far a place is drawn under the composer's top edge, or past a side of the window, in CSS px: below 0 it shows. */
const hidden = (s: Sight, x: number, y: number, z: number): number => {
  const [sx, sy] = project(s, x, y, z);
  return Math.max(sy - (s.h - COMPOSER_PX), -sx, sx - s.w, -sy);
};
const SIGHTS: Sight[] = [];
/** The tallest tree found here, to show the trees the places are held to are the trees there are. */
let tallestTree = 0;
/** A full-grown trunk's foot, measured on its mesh: the widest it stands between two roots, and the furthest a root runs. */
const foot = { between: 0, roots: 0 };
{
  // The composer: its box and the gap under it, from the stylesheet itself.
  const css = readFileSync(new URL("../src/ui/shell.css", import.meta.url), "utf8");
  const px = (selector: string, prop: string): number => {
    const found = new RegExp(`\\n${selector.replace(/[.-]/g, "\\$&")} \\{[^}]*?\\n\\s*${prop}:\\s*(\\d+)px;`).exec(css);
    assert.ok(found, `shell.css gives ${selector} a ${prop} in px`);
    return Number(found[1]);
  };
  assert.equal(px(".composer", "bottom") + px(".composer-box", "height"), COMPOSER_PX, `the composer's top edge is ${COMPOSER_PX} px over the window's foot`);
  // What the opening camera frames: the island's mesh as main.ts builds it, its near edge, the composer over the window's foot, and the tree.
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  assert.ok(main.includes('const GARDEN: Thing[] = [{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }];') && main.includes("floor: isle.floor, head, edge: ISLAND_EDGE"), "main.ts frames the island this check builds, with its edge");
  assert.ok(main.includes("covered = (COMPOSER_PX + cellCss.h) * dpr;") && main.includes("rig.fit(width, height, covered)"), "and fits it over the composer and a row of glyphs");
  const isle = buildMesh([{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }]);
  // The tallest tree: one subject with all the study there could be, its bough standing as the crown.
  for (let seed = 1; seed <= 12; seed++) {
    const subjects = [{ key: `crown-${seed}`, points: 1e6, leaf: 1 }];
    const tree = buildTree(treeShape({ seed, subjects, total: 1e7 }), ["#88cc88"], seed);
    tallestTree = Math.max(tallestTree, tree.top);
    // Its foot: how far the wood standing over the turf reaches from the trunk's middle, by direction, 24 degrees at a time (its skin has a
    // vertex every 18).
    const reach = new Array<number>(15).fill(0);
    for (let v = 0; v < tree.verts; v++) {
      const [x, y, z] = [tree.pos[v * 3], tree.pos[v * 3 + 1], tree.pos[v * 3 + 2]];
      const r = Math.hypot(x, z);
      const up = y - (islandTop(x, z) ?? 0);
      if (r > 3.2 || up < 0.02 || up > 0.8) continue;
      const at = Math.floor(((Math.atan2(x, z) * DEG + 360) % 360) / 24);
      reach[at] = Math.max(reach[at], r);
    }
    const found = reach.filter((r) => r > 0);
    assert.ok(found.length >= 12, `the trunk of garden ${seed} is measured all round (${found.length} of 15 directions)`);
    foot.between = Math.max(foot.between, Math.min(...found));
    foot.roots = Math.max(foot.roots, ...reach);
  }
  // The pond keeps off the trunk itself; the roots run on over the turf, and one may lie over its far shore.
  assert.ok(foot.between > 1.2 && foot.between < TRUNK_KEEP, `a full-grown trunk stands within the pond's keep between its roots (${foot.between.toFixed(2)}, ${TRUNK_KEEP})`);
  assert.ok(foot.roots > TRUNK_KEEP && foot.roots < 2.75, `and its roots run on over the turf past it (${foot.roots.toFixed(2)})`);
  assert.ok(tallestTree <= TREE_MOST && tallestTree > TREE_MOST - 3, `the tallest tree (${tallestTree.toFixed(2)}) stands under the tallest the opening is held to (${TREE_MOST})`);
  // The placement never asks a camera: decorations.ts takes nothing from camera.ts but the bed's test of what a frame shows.
  const source = readFileSync(new URL("../src/render/decorations.ts", import.meta.url), "utf8");
  assert.ok(!/\b(Rig|viewOf|COMPOSER_PX|DRIFT|FOV)\b/.test(source), "decorations.ts frames nothing: no Rig, no view of its own, no composer");
  assert.match(source, /import \{ type Camera, sees, type View \} from "\.\/camera\.ts";/, "what it takes from camera.ts is the bed's test of what a frame shows, and types");
  for (const [w, h] of WINDOWS) {
    // A sprout, a young tree and one as high as the island's specks, then the taller ones: under the first three the camera looks lower.
    for (const head of [0.6, 6, isle.top, 12, 13.5, 15.5, 17, 18.5, 20, TREE_MOST]) {
      const top = Math.max(isle.top, head);
      for (const yaw of [0, -DRIFT, DRIFT]) {
        const rig = new Rig({ top, floor: isle.floor, head, edge: ISLAND_EDGE });
        rig.fit(w, h, COMPOSER_PX + CELL.h);
        rig.cam.yaw = yaw;
        SIGHTS.push({ w, h, top: head, yaw, cam: rig.cam, view: viewOf(rig.cam) });
      }
    }
  }
  ok(`opening camera: the composer ${COMPOSER_PX} px from shell.css, the island's floor ${isle.floor.toFixed(2)} and top ${isle.top.toFixed(2)} from its mesh, the tallest of 12 full-grown trees ${tallestTree.toFixed(2)} (held to ${TREE_MOST}), their trunks' feet ${foot.between.toFixed(2)} wide between roots that run to ${foot.roots.toFixed(2)}; ${SIGHTS.length} cameras in ${WINDOWS.map(([w, h]) => `${w} x ${h}`).join(", ")}, each at rest and at both ends of the drift`);
}
/** The ground a decoration takes and the air over it, as points: each foot's middle and rim on the turf, and the same at its full height. */
const standsOn = (seed: number, plots: readonly Plot[], p: DecorPlace): [number, number, number][] => {
  const out: [number, number, number][] = [];
  for (const foot of p.feet) {
    for (const [x, z] of around(foot)) {
      const y = groundTop(seed, plots, x, z) ?? groundTop(seed, plots, foot[0], foot[1]) ?? 0;
      out.push([x, y, z], [x, y + p.tall, z]);
    }
  }
  return out;
};
/**
 * The forms the first camera sees whole and alone: nothing stands before one of them or behind it on the screen. Placement keeps their bearings
 * apart from straight ahead and from about where the camera of a middling tree stands, so it is counted there: under a tree of 15.5, with the view
 * at rest. As the idle drift turns the view, a lantern of the back passes behind one of them in most gardens, and under the tallest tree in about
 * one garden in five.
 */
const SEEN_ALONE = new Set(["bench", "birdbath", "beehive"]);

// 3. Clear of everything, in every garden: the trunk, every plant slot, each other, the island's turf, the land's trees and solid scenery.
{
  const began = performance.now();
  let brushed = 0;
  let panels = 0;
  let fewest = Infinity;
  let slotGap = Infinity;
  let hardGap = Infinity;
  let ownGap = Infinity;
  let rimGap = Infinity;
  let trunkGap = Infinity;
  let furthest = 0;
  let widest = 0;
  let widestSum = 0;
  let closest = Infinity;
  let slowest = 0;
  let frontmost = Infinity;
  let frontLantern = Infinity;
  let mostPanels = 0;
  let roundBack = 0;
  let sameSide = 0;
  let widestHard = 0;
  let forward = 0;
  /** The least any decoration past the rim shows above the composer, in px, by form; and gardens where one the camera must see alone has another before it. */
  const shows = new Map<string, number>();
  let overlapped = 0;
  const yards: number[] = [];
  for (const seed of WALKED) {
    if (seed % 6 === 1) yards.push(yardstick());
    const t0 = performance.now();
    const places = placesFor(seed);
    slowest = Math.max(slowest, performance.now() - t0);
    const scene = sceneOf(seed);
    const young = sceneOf(seed, FIRST_LAND).plots;
    assert.deepEqual(places.map((p) => p.id), IDS, `garden ${seed} places the whole catalogue, in its order`);
    for (const p of places) {
      const who = `garden ${seed}: ${p.id}`;
      assert.ok(p.clear, `${who} finds a clear place`);
      assert.ok(p.feet.length > 0 && Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.yaw), `${who} has a place and feet`);
      assert.ok(p.feet.every(([x, z, r]) => Math.hypot(x - p.x, z - p.z) + r <= p.reach + 1e-9), `${who} reaches as far as it says`);
      if (p.brushed) brushed++;
      assert.ok(!(p.brushed && (p.form === "fence" || p.form === "pond")), `${who} is never among soft growth: the fence leaves a gap there and the pond is on the island`);
      for (const foot of p.feet) {
        const [x, z, r] = foot;
        const out = Math.hypot(x, z);
        trunkGap = Math.min(trunkGap, out - r);
        furthest = Math.max(furthest, out + r);
        assert.ok(out - r >= TRUNK_KEEP - 1e-9, `${who} keeps off the trunk (${(out - r).toFixed(3)})`);
        assert.ok(out + r <= OUT_MAX + 1e-9, `${who} keeps inside the belt (${(out + r).toFixed(3)} of ${OUT_MAX})`);
        for (const s of SLOTS) {
          const d = Math.hypot(s.x - x, s.z - z) - PLANT_REACH - r;
          slotGap = Math.min(slotGap, d);
          assert.ok(d >= -1e-9, `${who} keeps off the plant slot at ${s.x.toFixed(2)}, ${s.z.toFixed(2)}`);
        }
        for (const h of scene.hard) {
          hardGap = Math.min(hardGap, gap(foot, h));
          assert.ok(gap(foot, h) >= -1e-9, `${who} keeps off the tree or solid thing at ${h[0].toFixed(2)}, ${h[1].toFixed(2)}`);
        }
        for (const s of scene.soft) {
          const root: Circle = [s[0], s[1], s[2] * (p.brushed ? SOFT_ROOT : 1)];
          assert.ok(gap(foot, root) >= -1e-9, `${who} keeps off ${p.brushed ? "the root of " : ""}the soft growth at ${s[0].toFixed(2)}, ${s[1].toFixed(2)}`);
        }
        if (p.form === "pond") {
          // On the island: inside its rim, on its turf.
          for (const [px, pz] of around(foot)) assert.ok(islandTop(px, pz) !== undefined, `${who} lies on the island`);
        } else {
          // Past the rim, clear of the island's turf, and on ground from the day it is earned (the first at 30 hours).
          for (let k = 0; k < 32; k++) {
            const a = (k / 32) * TAU;
            const [px, pz] = [x + r * Math.sin(a), z + r * Math.cos(a)];
            rimGap = Math.min(rimGap, Math.hypot(px, pz) - islandRim(Math.atan2(px, pz)));
          }
          for (const [px, pz] of around(foot)) assert.ok(landTop(seed, young, px, pz) !== undefined, `${who} has ground under it at 30 hours (${px.toFixed(2)}, ${pz.toFixed(2)})`);
        }
      }
    }
    assert.ok(rimGap >= RIM_GAP * 0.7, `garden ${seed}: what stands past the rim keeps off the island's turf (${rimGap.toFixed(3)})`);
    // Each other.
    for (let i = 0; i < places.length; i++) {
      for (let j = i + 1; j < places.length; j++) {
        for (const a of places[i].feet) {
          for (const b of places[j].feet) {
            ownGap = Math.min(ownGap, gap(a, b));
            assert.ok(gap(a, b) >= DECOR_GAP - 1e-9, `garden ${seed}: ${places[i].id} and ${places[j].id} keep apart (${gap(a, b).toFixed(3)})`);
          }
        }
      }
    }
    // The fence: a run of panels, none alone, each post to post along the rim.
    const fence = places.find((p) => p.form === "fence") as DecorPlace;
    const run = fence.panels ?? [];
    fewest = Math.min(fewest, run.length);
    panels += run.length;
    assert.ok(run.length >= (seed === SHORT_FENCE ? 5 : 6), `garden ${seed}: the fence has a run to show (${run.length} panels)`);
    for (const q of run) {
      const len = Math.hypot(q.x1 - q.x0, q.z1 - q.z0);
      assert.ok(len > 0.5 && len < 1.2, `garden ${seed}: a panel runs post to post (${len.toFixed(2)})`);
      const joined = run.some((o) => o !== q && (Math.hypot(o.x1 - q.x0, o.z1 - q.z0) < 1e-6 || Math.hypot(o.x0 - q.x1, o.z0 - q.z1) < 1e-6));
      assert.ok(joined, `garden ${seed}: no panel of the fence stands alone`);
    }
    // Through the opening camera: every decoration, the pond as the rest, shows whole above the composer and inside the window, in the three
    // windows, under every tree, wherever the drift has the view.
    const points = new Map<DecorPlace, [number, number, number][]>();
    for (const p of places) {
      const at = standsOn(seed, scene.plots, p);
      points.set(p, at);
      for (const s of SIGHTS) {
        for (const [x, y, z] of at) {
          const under = hidden(s, x, y, z);
          shows.set(p.form, Math.max(shows.get(p.form) ?? -Infinity, under));
          assert.ok(under < 0, `garden ${seed}: ${p.id} shows whole above the composer at ${s.w} x ${s.h} under a tree of ${s.top.toFixed(1)}, the view turned ${(s.yaw * DEG).toFixed(0)} degrees (${under.toFixed(1)} px under its edge)`);
        }
      }
    }
    // And the bench, the birdbath and the beehive stand alone on the screen with the view at rest under a middling tree, but in the few gardens
    // whose belt leaves no such place.
    const middling = SIGHTS.find((s) => s.w === 1100 && s.top === 15.5 && s.yaw === 0) as Sight;
    const box = (p: DecorPlace): number[] => {
      const at = (points.get(p) ?? []).map(([x, y, z]) => project(middling, x, y, z));
      return [Math.min(...at.map((q) => q[0])), Math.min(...at.map((q) => q[1])), Math.max(...at.map((q) => q[0])), Math.max(...at.map((q) => q[1]))];
    };
    const alone = places.filter((p) => SEEN_ALONE.has(p.form));
    if (alone.some((p) => places.some((q) => q !== p && q.form !== "fence" && q.form !== "pond" && ((a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3])(box(p), box(q))))) overlapped++;
    // The front stays open. Nothing past the rim stands in the arc the opening camera looks over, this far to either side of straight ahead:
    // there it sees the earned plants and the young tree. A lantern brought forward on its side and a fence run on along the flanks stop short of it.
    const fromFront = (x: number, z: number): number => Math.abs(Math.atan2(x, z));
    for (const p of places) {
      if (p.form === "pond") continue;
      for (const [x, z, r] of p.feet) {
        const near = fromFront(x, z) - Math.asin(Math.min(1, r / Math.hypot(x, z)));
        frontmost = Math.min(frontmost, near);
        if (p.form === "lantern") frontLantern = Math.min(frontLantern, near);
        assert.ok(near >= FRONT_OPEN, `garden ${seed}: ${p.id} keeps out of the front arc (${(near * DEG).toFixed(1)} degrees from straight ahead, ${(FRONT_OPEN * DEG).toFixed(0)} at least)`);
      }
    }
    // The bench on one flank, the birdbath and the beehive on the other, behind the trunk's line; a crowded belt may send one round the back.
    const flank = ["bench", "birdbath", "beehive"].map((id) => places.find((p) => p.id === id) as DecorPlace);
    for (const p of flank) {
      assert.ok(fromFront(p.x, p.z) >= TAU / 4, `garden ${seed}: ${p.id} stands on a flank, behind the trunk's line (${(fromFront(p.x, p.z) * DEG).toFixed(1)} degrees)`);
      if (fromFront(p.x, p.z) > 130 / DEG) roundBack++;
    }
    if (Math.sign(flank[0].x) === Math.sign(flank[1].x) || Math.sign(flank[0].x) === Math.sign(flank[2].x)) sameSide++;
    // The lanterns: a horseshoe round the sides and the back. They come to the two sides in turn, so however many a garden has, its sides hold
    // the same number or one apart; each new one stands in the widest gap of its side, so the widest gap between neighbours shrinks as they come.
    const lanterns = places.filter((p) => p.form === "lantern");
    assert.equal(lanterns.length, RING, `garden ${seed} has ${RING} lanterns`);
    for (let n = 1; n <= lanterns.length; n++) {
      const right = lanterns.slice(0, n).filter((p) => p.x > 0).length;
      assert.ok(Math.abs(2 * right - n) <= 1, `garden ${seed}: with ${n} lanterns the two sides are even (${right} right, ${n - right} left)`);
      assert.notEqual(Math.sign(lanterns[n - 1].x), n > 1 ? Math.sign(lanterns[n - 2].x) : 0, `garden ${seed}: lantern ${n} comes to the other side from the one before`);
    }
    /** The widest gap between neighbours along the horseshoe, measured round the back, in degrees. The open front is not a gap of it. */
    const widestGap = (n: number): number => {
      const turns = lanterns.slice(0, n).map((p) => Math.atan2(-p.x, -p.z)).sort((a, b) => a - b);
      return Math.max(...turns.slice(1).map((a, i) => a - turns[i])) * DEG;
    };
    assert.ok(widestGap(2) <= 2 * (180 - FRONT_OPEN * DEG), `garden ${seed}: the first two lanterns stand either side of the garden (${widestGap(2).toFixed(0)} degrees apart round the back)`);
    // In a hard garden a wood fills part of one side, and the string has a gap as wide as the wood: there it is held to no gap twice as wide.
    const hard = HARD_SEEDS.includes(seed) ? 2 : 1;
    assert.ok(widestGap(4) <= 84 * hard && widestGap(8) <= 56 * hard && widestGap(16) <= 34 * hard, `garden ${seed}: the lanterns make a string round the back (widest gaps ${[4, 8, 16].map((n) => widestGap(n).toFixed(0)).join(", ")} degrees)`);
    if (hard === 1) {
      widest = Math.max(widest, widestGap(16));
      widestSum += widestGap(16);
    } else {
      widestHard = Math.max(widestHard, widestGap(16));
    }
    // A lantern with no place left in its own arc comes forward along its side: few do, and never into the open front (held below).
    if (lanterns.some((p) => fromFront(p.x, p.z) < ARC_FROM - 6 / DEG)) forward++;
    mostPanels = Math.max(mostPanels, run.length);
    for (let i = 0; i < lanterns.length; i++) for (let j = i + 1; j < lanterns.length; j++) closest = Math.min(closest, Math.hypot(lanterns[i].x - lanterns[j].x, lanterns[i].z - lanterns[j].z));
  }
  assert.ok(forward <= HARD_SEEDS.length + 0.02 * SEEDS, `few gardens bring a lantern forward of the horseshoe (${forward} of ${SEEDS}, ${HARD_SEEDS.length} of them picked for it)`);
  assert.ok(closest >= LANTERN_APART - 1e-9, `no two lanterns stand nearer than ${LANTERN_APART} (${closest.toFixed(3)})`);
  const share = brushed / (SEEDS * IDS.length);
  assert.ok(share < 0.05, `few decorations stand among soft growth (${brushed} of ${SEEDS * IDS.length})`);
  const limit = 400 * slowness(yards);
  assert.ok(slowest < limit, `a garden is laid out in ${slowest.toFixed(0)} ms at worst, over ${limit.toFixed(0)}`);
  ok(
    `clear in ${SEEDS} gardens, all ${IDS.length} placed in each: trunk ${trunkGap.toFixed(2)} (${TRUNK_KEEP}), plant slots ${slotGap.toFixed(3)}, trees and solid scenery ${hardGap.toFixed(3)}, ` +
      `each other ${ownGap.toFixed(3)} (${DECOR_GAP}), the island's turf ${rimGap.toFixed(3)}, none past ${furthest.toFixed(2)} (${OUT_MAX}); ${brushed} of ${SEEDS * IDS.length} among soft growth, off its roots`,
  );
  // A crowded belt may send a flank's thing to the other flank, beside the others, and in few gardens round the back.
  assert.ok(roundBack <= SEEDS * 0.02 && sameSide <= SEEDS * 0.2, `the bench, the birdbath and the beehive keep to the flanks (${roundBack} round the back, ${sameSide} gardens with the bench on the others' side, of ${SEEDS})`);
  assert.ok(overlapped <= SEEDS * 0.05, `the bench, the birdbath and the beehive stand alone on the opening screen in all but a few gardens (${overlapped} of ${SEEDS} have another before one)`);
  ok(`opening camera, ${SEEDS} gardens: every decoration shows whole above the composer in the three windows, under every tree, at rest and at both ends of the drift (px to spare: ${[...shows].map(([form, under]) => `${form} ${(-under).toFixed(1)}`).join(", ")}); bench, birdbath and beehive alone on the screen in ${SEEDS - overlapped}, at rest under a tree of 15.5`);
  ok(`front: nothing past the rim within ${(FRONT_OPEN * DEG).toFixed(0)} degrees of straight ahead (the nearest ${(frontmost * DEG).toFixed(0)}, the nearest lantern ${(frontLantern * DEG).toFixed(0)}); bench, birdbath and beehive on the flanks, the bench across from the others in ${SEEDS - sameSide} gardens of ${SEEDS} (${roundBack} stand round the back)`);
  ok(`fence: ${fewest} to ${mostPanels} panels (mean ${(panels / SEEDS).toFixed(1)}), none alone; lanterns: a horseshoe, even left and right as each comes, widest gap of the 16 ${(widestSum / (SEEDS - HARD_SEEDS.length)).toFixed(0)} degrees on average and ${widest.toFixed(0)} at worst (${widestHard.toFixed(0)} in the ${HARD_SEEDS.length} hard gardens), no two nearer than ${closest.toFixed(2)}; in ${forward} gardens one has come forward along its side`);
  console.log(`      ${(performance.now() - began).toFixed(0)} ms, slowest layout ${slowest.toFixed(0)} ms`);
}

// 4 and 5. Every mesh: the same every time and in any order, finite, on its ground, inside its feet and its height, small; what lies in the lane lies flat.
const geometry = (m: Mesh): string => {
  const h = createHash("sha256");
  for (const part of [m.pos, m.from, m.via, m.nrm, m.birth, m.span, m.ao, m.sway, m.gust, m.tone, m.kind, m.index, m.dots]) h.update(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
  // Ramp numbers are places in the shared palette, so they depend on what was built first; the colours they stand for do not.
  const colours = (ramps: Uint16Array): Float64Array => {
    const c = new Float64Array(ramps.length * 3);
    for (let i = 0; i < ramps.length; i++) for (let k = 0; k < 3; k++) c[i * 3 + k] = PALETTE[(ramps[i] * TONES + TONES - 1) * 3 + k] + 7 * PALETTE[ramps[i] * TONES * 3 + k];
    return c;
  };
  for (const part of [colours(m.ramp), colours(m.dotRamp)]) h.update(new Uint8Array(part.buffer));
  return h.digest("hex");
};
/** Whether a mesh has a triangle in a ramp that ends in this colour. */
const wears = (m: Mesh, top: string): boolean => {
  const want = hex(top);
  return [...m.ramp].some((r) => want.every((c, k) => Math.abs(PALETTE[(r * TONES + TONES - 1) * 3 + k] - c) < 1e-6));
};
const must = (m: Mesh | undefined, what: string): Mesh => {
  assert.ok(m, `${what} builds`);
  return m;
};
/** The most vertices a decoration may have, whole and plain. The fence is one mesh of up to 20 panels. */
const BUDGET = { whole: 420, plain: 100, fenceWhole: 3200, fencePlain: 700 };
const MESH_SEEDS = [1, 2, 3, 7, 11, 12345, 2026, 99, 31337, 4_000_000_000, 55, 808];
{
  let built = 0;
  let most = 0;
  const tops = new Map<string, number>();
  /** Every vertex through the opening cameras: the least a form shows above the composer, in px. */
  const meshShows = new Map<string, number>();
  for (const seed of MESH_SEEDS) {
    const scene = sceneOf(seed);
    const forward = IDS.map((id) => [must(buildDecor(seed, id, 0), id), must(buildDecor(seed, id, 1), id)] as const);
    const backward = [...IDS].reverse().map((id) => [must(buildDecor(seed, id, 1), id), must(buildDecor(seed, id, 0), id)] as const).reverse();
    IDS.forEach((id, i) => {
      const look = DECOR[i].look;
      const place = placeOf(seed, id) as DecorPlace;
      const who = `garden ${seed}: ${id}`;
      const [whole, plain] = forward[i];
      assert.equal(geometry(backward[i][1]), geometry(whole), `${who} builds the same mesh in any order`);
      assert.equal(geometry(backward[i][0]), geometry(plain), `${who} builds the same plain shape in any order`);
      const lit = look.form === "lantern" ? [must(buildDecor(seed, id, 0, true), id), must(buildDecor(seed, id, 1, true), id)] : [];
      for (const [m, detail] of [[whole, 0], [plain, 1], ...lit.map((m, d): [Mesh, number] => [m, d])] as [Mesh, number][]) {
        built++;
        assert.ok(m.verts > 0 && m.tris > 0, `${who} builds a mesh`);
        const cap = look.form === "fence" ? (detail ? BUDGET.fencePlain : BUDGET.fenceWhole) : detail ? BUDGET.plain : BUDGET.whole;
        assert.ok(m.verts <= cap, `${who} has ${m.verts} vertices at detail ${detail}, ${cap} at most`);
        if (look.form !== "fence") most = Math.max(most, m.verts);
        for (const part of [m.pos, m.nrm, m.ao, m.tone, m.birth]) for (let v = 0; v < part.length; v++) assert.ok(Number.isFinite(part[v]), `${who} is finite`);
        for (const r of [...m.ramp, ...m.dotRamp]) assert.ok(Number.isInteger(r) && (r + 1) * TONES * 3 <= PALETTE.length, `${who} is coloured from ramps the palette holds`);
        for (let v = 0; v < m.verts; v++) assert.ok(m.birth[v] >= DECOR_START - 1e-6 && m.birth[v] <= 1, `${who} grows in from ${DECOR_START}`);
        let top = -Infinity;
        let low = Infinity;
        for (let v = 0; v < m.verts; v++) {
          const [x, y, z] = [m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]];
          // Inside its feet: the ground it keeps is the ground it takes. Bees drift a little, and are not wood.
          if (m.kind[v] !== SPECK) assert.ok(place.feet.some(([fx, fz, r]) => Math.hypot(fx - x, fz - z) <= r + 1e-4), `${who} keeps inside its feet (${x.toFixed(2)}, ${z.toFixed(2)})`);
          const ground = groundTop(seed, scene.plots, x, z);
          assert.ok(ground !== undefined, `${who} has ground under all of it`);
          top = Math.max(top, y - ground);
          low = Math.min(low, y - ground);
        }
        const most_ = look.form === "lantern" ? LANTERN_TALLEST : TALLEST;
        assert.ok(top <= Math.min(most_, look.tall * 1.06 + 0.02), `${who} stands ${top.toFixed(3)} over its ground at detail ${detail}, within ${look.tall} and ${most_}`);
        // Nothing floats: it goes into the ground, and not deep.
        assert.ok(low <= 0.001 && low > -0.3, `${who} stands on its ground (its foot ${low.toFixed(3)} from the turf)`);
        if (detail === 0) assert.ok(top >= look.tall * 0.8, `${who} is as tall as its look says (${top.toFixed(3)} of ${look.tall})`);
        // The lane before the trunk, where the first camera looks for a young tree: whatever comes into it lies flat.
        const inLane = place.feet.some(([fx, fz, r]) => Math.abs(fx) < LANE + r && fz + r > 0 && fz - r < LANE_DEPTH);
        assert.equal(inLane, look.form === "pond", `${who} ${look.form === "pond" ? "lies in" : "keeps out of"} the lane`);
        if (inLane) assert.ok(top <= FLAT, `${who} lies in the lane, so it lies flat (${top.toFixed(3)}, ${FLAT} at most)`);
        if (detail === 0 && seed === MESH_SEEDS[3]) tops.set(look.form, top);
      }
      // The bench's line of air: what crosses its middle, by height, is the seat, then nothing for a quarter of its height, then the back board.
      if (look.form === "bench") {
        const across = (v: number): number => (whole.pos[v * 3] - place.x) * Math.cos(place.yaw) - (whole.pos[v * 3 + 2] - place.z) * Math.sin(place.yaw);
        const spans: [number, number][] = [];
        for (let t = 0; t < whole.tris; t++) {
          const at = [0, 1, 2].map((k) => whole.index[t * 3 + k]);
          const [as, ys] = [at.map(across), at.map((v) => whole.pos[v * 3 + 1])];
          if (Math.min(...as) < 0 && Math.max(...as) > 0) spans.push([Math.min(...ys), Math.max(...ys)]);
        }
        spans.sort((a, b) => a[0] - b[0]);
        let [upTo, air] = [spans[0][1], 0];
        for (const [from, to] of spans) {
          air = Math.max(air, from - upTo);
          upTo = Math.max(upTo, to);
        }
        assert.ok(air >= look.tall / 4, `${who} shows air between its seat and its back (${air.toFixed(3)} of ${look.tall})`);
      }
      assert.ok(plain.verts <= whole.verts / 2, `${who} has a plain shape half its size or less (${plain.verts} of ${whole.verts})`);
      // The cut-out: the bench, the birdbath and the beehive are outlined, all with one number. The lanterns, the fence and the pond are not:
      // sixteen posts each in a hole of black read as a row of tombstones.
      assert.equal(whole.halo, CUT_OUT.has(look.form) ? DECOR_HALO : undefined, `${who} is outlined as its form is`);
      assert.equal(plain.halo, whole.halo, `${who} is outlined alike from afar`);

      // The mesh itself through the opening cameras, vertex by vertex: one rule for every decoration, the pond in the lane before the trunk as
      // the lanterns round the back. Bees are specks in the air and are not the thing.
      for (const s of SIGHTS) {
        let under = -Infinity;
        for (let v = 0; v < whole.verts; v++) if (whole.kind[v] !== SPECK) under = Math.max(under, hidden(s, whole.pos[v * 3], whole.pos[v * 3 + 1], whole.pos[v * 3 + 2]));
        assert.ok(under < 0, `${who} is drawn whole above the composer at ${s.w} x ${s.h} under a tree of ${s.top.toFixed(1)}, the view turned ${(s.yaw * DEG).toFixed(0)} degrees (${under.toFixed(1)} px under its edge)`);
        meshShows.set(look.form, Math.max(meshShows.get(look.form) ?? -Infinity, under));
      }

      // Day and night. A lantern's lamp is lit at night and unlit paper by day; nothing else knows the hour.
      const night = buildDecor(seed, id, 0, true) as Mesh;
      if (look.form === "lantern") {
        const peak = (m: Mesh): number => m.ao.reduce((a, b) => Math.max(a, b), 0);
        assert.notEqual(geometry(night), geometry(whole), `${who} is another mesh at night`);
        assert.ok(wears(night, (look.glow as string[]).at(-1) as string) && !wears(whole, (look.glow as string[]).at(-1) as string), `${who} wears its glow at night and not by day`);
        assert.ok(wears(whole, (look.dark as string[]).at(-1) as string) && !wears(night, (look.dark as string[]).at(-1) as string), `${who} wears unlit panes by day and not at night`);
        assert.ok(peak(night) >= 1.5 * peak(whole), `${who} is lit at night (${peak(night).toFixed(2)} against ${peak(whole).toFixed(2)} by day)`);
        assert.ok(peak(whole) <= 1.05 * 1.12, `${who} is quiet by day (${peak(whole).toFixed(2)})`);
        assert.ok(wears(lit[1], (look.glow as string[]).at(-1) as string), `${who} is lit from afar too`);
      } else {
        assert.equal(geometry(night), geometry(whole), `${who} is the same by night`);
        assert.ok(whole.ao.every((a) => a <= 1.05 * 1.25), `${who} is quiet: nothing in it is built far over full light`);
      }
    });
  }
  // A fresh copy of the module builds the very same meshes.
  const other = (await import(`../src/render/decorations.ts?fresh=${Date.now() + 1}`)) as typeof import("../src/render/decorations.ts");
  for (const id of ["lantern-7", "bench", "fence", "pond", "birdbath", "beehive"]) {
    assert.equal(geometry(must(other.buildDecor(2026, id, 0, true), id)), geometry(must(buildDecor(2026, id, 0, true), id)), `${id} is the same mesh from a fresh start`);
  }
  assert.equal(buildDecor(7, "gazebo", 0), undefined, "an id the catalogue does not hold builds nothing");
  assert.notEqual(geometry(must(buildDecor(7, "lantern", 0), "lantern")), geometry(must(buildDecor(8, "lantern", 0), "lantern")), "another garden's lantern is its own");
  ok(`meshes: ${built} built in ${MESH_SEEDS.length} gardens, the same in any order and from a fresh start, finite, on their ground, inside their feet, at most ${most} vertices (the fence ${BUDGET.fenceWhole})`);
  ok(`heights: ${[...tops].map(([form, top]) => `${form} ${top.toFixed(2)}`).join(", ")}; none over ${TALLEST} but the lantern (${LANTERN_TALLEST}); the pond alone lies in the lane, flat (${FLAT})`);
  ok("lanterns: lit at night (glow ramp, baked light 1.5 times the day's or more) and unlit by day; nothing else changes with the hour");
  assert.deepEqual([...CUT_OUT].sort(), ["beehive", "bench", "birdbath"], "the bench, the birdbath and the beehive are cut out, and nothing else");
  ok(`meshes through the opening cameras, vertex by vertex: every one whole above the composer in ${WINDOWS.length} windows, under trees up to ${TREE_MOST}, at rest and at both ends of the drift (px to spare: ${[...meshShows].map(([form, under]) => `${form} ${(-under).toFixed(1)}`).join(", ")})`);
}

// 5b. Quiet, in lit colour: what the raster makes of a face in full light, from its tone, its ramp, its baked light and the look's `bright` together.
// Each decoration is held against the rare, epic and legendary plants as buildPlant builds them, and the same rule is seen to fail a white one.
interface Lit {
  /** Lit surface, in square units, and of it the part brighter than BRIGHT. */
  area: number;
  bright: number;
  /** Luma (0 to 255) by area: the median, and the mean of the brightest tenth. */
  median: number;
  top: number;
}
/** A lit face this bright stands out of the garden: the turf is under 60, a rare plant's petals are around 180. */
const BRIGHT = 150;
/** raster.ts: baked light times 1.1 for a solid face square to the lamp, capped at 1.25; over 1 it washes toward white. */
const litOf = (m: Mesh): Lit => {
  const faces: [luma: number, area: number][] = [];
  for (let t = 0; t < m.tris; t++) {
    const [a, b, c] = [m.index[t * 3], m.index[t * 3 + 1], m.index[t * 3 + 2]];
    const u = [0, 1, 2].map((k) => m.pos[b * 3 + k] - m.pos[a * 3 + k]);
    const v = [0, 1, 2].map((k) => m.pos[c * 3 + k] - m.pos[a * 3 + k]);
    const area = 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    if (m.kind[a] === SPECK) continue;
    const tone = Math.min(TONES - 1, Math.round((m.tone[a] + m.tone[b] + m.tone[c]) / 3));
    const l = Math.min(1.25, ((m.ao[a] + m.ao[b] + m.ao[c]) / 3) * (m.kind[a] === SOLID ? 1.1 : 1));
    const white = Math.max(0, l - 1) * 1.6;
    const keep = 0.22 + 0.78 * Math.min(1, l);
    const rgb = [0, 1, 2].map((k) => Math.min(1, PALETTE[(m.ramp[t] * TONES + tone) * 3 + k] * keep * (1 - white) + white) * 255);
    faces.push([0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2], area]);
  }
  faces.sort((x, y) => x[0] - y[0]);
  const area = faces.reduce((sum, f) => sum + f[1], 0);
  let [run, median, topSum, topArea, bright] = [0, 0, 0, 0, 0];
  for (const [luma, a] of faces) {
    if (run < area / 2 && run + a >= area / 2) median = luma;
    run += a;
    if (run > area * 0.9) [topSum, topArea] = [topSum + luma * a, topArea + a];
    if (luma > BRIGHT) bright += a;
  }
  return { area, bright, median, top: topArea ? topSum / topArea : 0 };
};
{
  const middle = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  // The plants a decoration must not outshine, as they are planted: on the island, whole.
  const rare = CATALOG.filter((sp) => sp.rarity === "rare" || sp.rarity === "epic" || sp.rarity === "legendary");
  assert.ok(rare.length >= 12, "the rare, epic and legendary plants are there to measure against");
  const plants = rare.map((sp) => litOf(buildPlant({ id: `quiet-${sp.id}`, species: sp.id, slot: 5 }, 7, 0)));
  const plantMedian = middle(plants.map((l) => l.median));
  const plantBright = middle(plants.map((l) => l.bright));
  /**
   * The rule, by form. Every decoration is duller by area than the plants; the fence, the longest thing in the garden, far duller and with nothing
   * bright in it; a lantern by day a dark post; and by night lit in its lamp alone, a patch smaller than half a rare plant's bright petals.
   * Gives what is wrong, or nothing.
   */
  const loud = (form: string, l: Lit, night: boolean): string | undefined => {
    const f = (n: number): string => n.toFixed(0);
    if (l.median >= 0.9 * plantMedian) return `its median luma ${f(l.median)} is not under 0.9 of the plants' ${f(plantMedian)}`;
    if (form === "fence") {
      if (l.median >= 0.55 * plantMedian) return `its median luma ${f(l.median)} is not under 0.55 of the plants' ${f(plantMedian)}`;
      if (l.top >= 0.75 * plantMedian) return `its brightest tenth (${f(l.top)}) is not under 0.75 of the plants' median ${f(plantMedian)}`;
      if (l.bright > 0.01 * l.area) return `${((100 * l.bright) / l.area).toFixed(1)} % of it is brighter than ${BRIGHT}`;
    }
    if (form === "lantern") {
      if (l.median >= 0.4 * plantMedian) return `its post (median luma ${f(l.median)}) is not under 0.4 of the plants' ${f(plantMedian)}`;
      if (!night && l.top >= 0.5 * plantMedian) return `by day its brightest tenth (${f(l.top)}) is not under half the plants' median ${f(plantMedian)}`;
      if (night && l.bright > 0.5 * plantBright) return `its lit lamp (${l.bright.toFixed(2)}) is larger than half a rare plant's bright petals (${plantBright.toFixed(2)})`;
      if (night && l.bright > 0.35 * l.area) return `more than its lamp is lit (${((100 * l.bright) / l.area).toFixed(0)} % of it)`;
    }
    return undefined;
  };
  const white = ["#ffffff", "#ffffff", "#ffffff", "#ffffff"];
  const report: string[] = [];
  for (const seed of MESH_SEEDS.slice(0, 4)) {
    for (const d of DECOR) {
      const form = d.look.form;
      if (/-\d+$/.test(d.id) && seed !== MESH_SEEDS[0]) continue;
      for (const night of form === "lantern" ? [false, true] : [false]) {
        const l = litOf(must(buildDecor(seed, d.id, 0, night), d.id));
        assert.equal(loud(form, l, night), undefined, `garden ${seed}: ${d.id}${night ? " by night" : ""} is quiet`);
        if (seed === MESH_SEEDS[3] && !/-\d+$/.test(d.id)) report.push(`${d.id}${night ? " lit" : ""} ${l.median.toFixed(0)}/${l.top.toFixed(0)}`);
        // The same rule, the same mesh, painted white: it must not pass. A check that a white fence passes checks nothing.
        const blank: DecorLook = { ...d.look, body: white, trim: white, accent: white, detail: white, dark: white, glow: white };
        assert.notEqual(loud(form, litOf(must(buildDecor(seed, d.id, 0, night, blank), d.id)), night), undefined, `garden ${seed}: a white ${d.id}${night ? " by night" : ""} is caught as loud`);
      }
    }
    // A fence in the pale wood it first had (it outshone the plants) is caught too, and so is one merely built in full light.
    const fence = DECOR.find((d) => d.look.form === "fence") as (typeof DECOR)[number];
    const pale: DecorLook = { ...fence.look, body: ["#6a5c4c", "#b8a88c", "#e4dac0", "#f6f1e2"], trim: ["#5a4c3c", "#a08e72", "#c8b896", "#e0d4b8"] };
    assert.notEqual(loud("fence", litOf(must(buildDecor(seed, "fence", 0, false, pale), "fence")), false), undefined, `garden ${seed}: a pale fence is caught as loud`);
    const lamp = DECOR.find((d) => d.look.form === "lantern") as (typeof DECOR)[number];
    assert.notEqual(loud("lantern", litOf(must(buildDecor(seed, lamp.id, 0, false, { ...lamp.look, body: lamp.look.glow as string[], trim: lamp.look.glow as string[] }), lamp.id)), true), undefined, `garden ${seed}: a lantern whose post glows is caught`);
  }
  ok(`quiet, in lit colour (median luma / brightest tenth; the ${rare.length} rare, epic and legendary plants' median ${plantMedian.toFixed(0)}): ${report.join(", ")}; a white one of each, a pale fence and a glowing post are caught`);
}

// 6. The bed: a new decoration builds only itself and grows in while motion runs; unknown ids are passed over; nothing shows without ground under it.
{
  const rig = new Rig({ top: 4, floor: -3 });
  rig.fit(1280 * 2, 800 * 2);
  const frame = (bed: DecorBed, now: number, night = false, budget = 1e9): Mesh[] => {
    const out: Mesh[] = [];
    bed.pick(rig.cam, viewOf(rig.cam), out, now, night, budget);
    return out;
  };
  const few = ["bench", "lantern", "fence", "pond"];

  const bed = new DecorBed(7);
  bed.setLand(FIRST_LAND);
  assert.equal(bed.set(few, 0), 4, "four are new to an empty garden");
  const first = frame(bed, 0);
  assert.equal(first.length, 4, "every decoration of the first list shows from the home view");
  for (const m of first) assert.ok(m.grow === undefined && m.glint === undefined, "the first list's decorations are simply there");
  assert.ok(!bed.busy, "and ask for no frames");
  const vertsBefore = bed.verts;
  assert.equal(bed.set([...few, "birdbath"], 1000), 1, "one decoration is new");
  const second = frame(bed, 1000);
  assert.equal(second.filter((m) => first.includes(m)).length, 4, "the decorations already there keep their meshes");
  const fresh = second.filter((m) => !first.includes(m));
  assert.equal(fresh.length, 1, "only the new decoration is built");
  assert.equal(bed.verts - vertsBefore, fresh[0].verts, "the bed grew by the new decoration's mesh alone");
  assert.equal(geometry(fresh[0]), geometry(must(buildDecor(7, "birdbath", 0), "birdbath")), "and it is the birdbath");
  assert.ok(fresh[0].grow !== undefined && fresh[0].grow >= DECOR_START && fresh[0].grow < 1 && (fresh[0].glint ?? 0) > 0, "a new decoration starts in the ground and glinting");
  assert.ok(bed.busy, "a growing decoration asks for frames");
  frame(bed, 1400);
  const part = fresh[0].grow ?? 1;
  frame(bed, 2200);
  assert.ok((fresh[0].grow ?? 1) > part, "it grows");
  frame(bed, 1000 + DECOR_GLINT_MS + 1);
  assert.ok(fresh[0].grow === undefined && fresh[0].glint === undefined && !bed.busy, "then it is done");
  // The same list again changes nothing.
  assert.equal(bed.set([...few, "birdbath"], 9000), 0, "the same list again brings nothing new");
  assert.ok(!bed.busy && frame(bed, 9000).every((m, i) => m === second[i]), "and every mesh is kept");

  // Motion paused: a new one simply appears; paused mid grow-in, it settles at once.
  const still = new DecorBed(7);
  still.setLand(FIRST_LAND);
  still.set(few);
  frame(still, 0);
  still.set([...few, "beehive"]);
  for (const m of frame(still, 0)) assert.ok(m.grow === undefined && m.glint === undefined, "with motion paused a new decoration simply appears");
  assert.ok(!still.busy, "and asks for no frames");
  still.set([...few, "beehive", "birdbath"], 5000);
  assert.equal(frame(still, 5000).filter((m) => m.grow !== undefined).length, 1, "a new one is growing in");
  still.settle();
  assert.ok(!still.busy, "paused, it asks for no more frames");
  for (const m of frame(still, 5100)) assert.ok(m.grow === undefined && m.glint === undefined, "paused mid grow-in, every decoration shows whole at once");

  // Ids the catalogue does not hold (a later version's, a damaged import's) are passed over, here and in the dev flag.
  const odd = new DecorBed(7);
  odd.setLand(FIRST_LAND);
  assert.equal(odd.set(["gazebo", "pond", "", "lantern-17", "bench", "pond", "__proto__", "constructor"], 0), 2, "only ids of the catalogue count, each once");
  assert.deepEqual(odd.places.map((p) => p.id), ["bench", "pond"], "and stand in catalogue order");
  assert.equal(frame(odd, 0).length, 2, "and are drawn");
  assert.deepEqual(askedDecor("all"), IDS, "?decor=all is the whole catalogue");
  assert.deepEqual(askedDecor("pond, gazebo,bench"), ["pond", "bench"], "?decor names ids, the catalogue's own kept");
  odd.set([]);
  assert.ok(odd.count === 0 && odd.verts === 0 && frame(odd, 0).length === 0, "decorations that are gone are dropped with their meshes");

  // Night: lanterns swap to their lit meshes, nothing else changes, and the day's meshes are kept for the morning.
  const all = new DecorBed(7);
  all.setLand(FIRST_LAND);
  all.set(IDS);
  const day = frame(all, 0);
  assert.equal(day.length, IDS.length, "all 21 show from the home view");
  assert.deepEqual(all.shown, [IDS.length, 0], "whole, since the first camera is near them all");
  const night = frame(all, 0, true);
  const lanternAt = all.places.map((p) => p.form === "lantern");
  night.forEach((m, i) => assert.equal(m !== day[i], lanternAt[i], `${IDS[i]} ${lanternAt[i] ? "is lit at night" : "is the same mesh at night"}`));
  assert.ok(frame(all, 0).every((m, i) => m === day[i]), "by day again the same meshes show");

  // The frame's budget: with no time left, a frame still builds one mesh and says it is waiting, so everything shows within a few frames.
  const slow = new DecorBed(7);
  slow.setLand(FIRST_LAND);
  slow.set(IDS);
  const one = frame(slow, 0, false, 0);
  assert.ok(one.length === 1 && slow.waiting, "a frame with no time builds one decoration and waits");
  let frames = 1;
  while (slow.waiting && frames < 100) {
    frame(slow, 0, false, 0);
    frames++;
  }
  assert.equal(frames, IDS.length, "each later frame builds one more");
  assert.equal(frame(slow, 0, false, 0).length, IDS.length, "and then all show, with nothing left to build");

  // Never out of a frame: when night falls and the frame has no time, one lantern's lit mesh is built and the others stand as they stood by day
  // until their turn, so all 21 are drawn in every frame and all are lit within 16.
  const dusk = new DecorBed(7);
  dusk.setLand(FIRST_LAND);
  dusk.set(IDS);
  const noon = frame(dusk, 0);
  assert.ok(noon.length === IDS.length && !dusk.waiting && dusk.stoodIn === 0, "by day all 21 are built and drawn");
  const lanterns = dusk.places.filter((p) => p.form === "lantern").length;
  let lit = 0;
  for (let n = 1; n <= lanterns; n++) {
    const drawn = frame(dusk, 0, true, 0);
    assert.equal(drawn.length, IDS.length, `frame ${n} after nightfall, with no time to build, still draws all 21`);
    lit = drawn.filter((m, i) => m !== noon[i]).length;
    assert.equal(lit, n, `and one more lantern is lit (${lit} of ${n})`);
    assert.equal(dusk.stoodIn, lanterns - n, `the other ${lanterns - n} stand as they stood by day`);
    assert.equal(dusk.waiting, n < lanterns, "and the bed asks for another frame until all are lit");
    drawn.forEach((m, i) => assert.ok(m === noon[i] || dusk.places[i].form === "lantern", "nothing but a lantern changes"));
  }
  assert.ok(lit === lanterns && dusk.stoodIn === 0, "then every lantern is lit, in its own mesh");
  // The same when the camera goes far off and the plain shapes are not built yet: the whole ones are drawn until they are.
  const away = new Rig({ top: 4, floor: -3 });
  away.fit(1280 * 2, 800 * 2);
  away.limit = () => 60;
  away.travel(0, DECOR_NEAR + 8, false);
  const roam = new DecorBed(7);
  roam.setLand(FIRST_LAND);
  roam.set(IDS);
  const near = frame(roam, 0);
  const from = (budget: number): Mesh[] => {
    const out: Mesh[] = [];
    roam.pick(away.cam, viewOf(away.cam), out, 0, false, budget);
    return out;
  };
  const afar = from(0);
  assert.ok(afar.length > 1, `from ${DECOR_NEAR + 8} units off the decorations are still in view (${afar.length})`);
  assert.ok(roam.shown[1] === afar.length && roam.shown[0] === 0, "and all are due their plain shapes");
  assert.ok(roam.stoodIn === afar.length - 1 && roam.waiting, "with no time, one plain shape is built and the rest are drawn whole meanwhile");
  assert.equal(afar.filter((m) => near.includes(m)).length, afar.length - 1, "in the meshes they had");
  let turns = 1;
  while (roam.waiting && turns < 100) {
    assert.equal(from(0).length, afar.length, "none drops out of a frame on the way");
    turns++;
  }
  assert.ok(turns === afar.length && roam.stoodIn === 0, `after ${afar.length} frames each is its plain shape (${turns})`);

  // A bare island (a dev flag, a garden younger than its unlocks): what would stand in the air is not drawn, and stands once the land reaches it.
  const bare = new DecorBed(7);
  bare.setLand(0);
  bare.set(IDS);
  assert.deepEqual(bare.places.filter((p) => p.grounded).map((p) => p.id), ["pond"], "on a bare island only the pond has ground under it");
  assert.equal(frame(bare, 0).length, 1, "and only the pond is drawn");
  assert.ok(bare.obstacles().length > 0 && bare.obstacles().every((o) => Math.hypot(o.x, o.z) < 4), "and the animals keep off the pond alone");
  assert.equal(bare.setLand(0), false, "no land, no change");
  assert.equal(bare.setLand(FIRST_LAND), true, "the land reaches them");
  assert.ok(bare.places.every((p) => p.grounded) && frame(bare, 0).length === IDS.length, "and then all stand");

  // What the animals are told: the feet of everything that stands, with its height.
  const feet = all.obstacles();
  assert.equal(feet.length, placesFor(7).reduce((n, p) => n + p.feet.length, 0), "every foot of every decoration is an obstacle");
  assert.ok(feet.every((o) => o.r > 0 && o.tall > 0 && Number.isFinite(o.x + o.z)), "each with a radius and a height");

  // Cost: with all 21 built, picking them for a frame is a few thousandths of a millisecond, far under the 1 ms a frame may add.
  const runs = 2000;
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) frame(all, 0, i % 2 === 0);
  const each = (performance.now() - t0) / runs;
  assert.ok(each < 0.1, `picking all 21 takes ${each.toFixed(4)} ms a frame`);
  ok(`bed: a new decoration builds only its own mesh, grows in and glints for ${DECOR_GLINT_MS} ms, paused it simply appears; unknown ids passed over; lanterns swap at night`);
  ok(`bed: night falling or the camera going far, with no time to build: all still drawn in every frame, in the meshes they had, one new mesh a frame (${lanterns} lanterns lit in ${lanterns} frames, ${afar.length} plain shapes in ${turns})`);
  ok(`bed: one build a frame at least, all ${IDS.length} within ${frames} frames; on a bare island only the pond stands; picking all 21 costs ${each.toFixed(4)} ms a frame (${all.verts} vertices kept)`);
}

console.log("\ncheck:decor OK");
