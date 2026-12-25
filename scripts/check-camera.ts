// Asserts the camera rig's travel contract: opposite pans cancel at the rim, a glide finishes on its goal, travel without a glide is immediate, and no goal passes the limit.
// And its framing: with nothing covered at the window's foot the scene is framed as it always was; with the garden's composer there, the island's
// near edge, the pond and all 48 island plants stand a row of glyphs over it at the opening camera, wherever the idle drift has the view, in three
// windows and from a new garden to the tallest tree, the tree's head stays in sight, no size is given up while there is sky to spare over it and
// no more than it takes after that, and a click still lands on what is under the pointer.
// Usage: node scripts/check-camera.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type Bounds, type Camera, COMPOSER_PX, DRIFT, FOV, GROUND, pointUnder, Rig, viewOf } from "../src/render/camera.ts";
import { placeOf } from "../src/render/decorations.ts";
import { buildMesh, ISLAND_EDGE, islandRim, islandTop } from "../src/render/garden.ts";
import { ISLAND_CAPACITY, PLANT_REACH, placeFor } from "../src/render/plants.ts";
import { CELL } from "../src/theme.ts";

const LIMIT = 10;
const ok = (name: string): void => console.log(`  ok  ${name}`);
/** What the garden's rig is fitted over (main.ts): the composer, and a row of glyphs over it so the island's edge is drawn whole. */
const BAND = COMPOSER_PX + CELL.h;
/** The rig of the first four rules, twice over: with nothing covered, and fitted to a window over the composer as the garden's is. */
let band = false;
const made = (): Rig => {
  const rig = new Rig({ top: 12, floor: -3 });
  if (band) rig.fit(1100, 720, BAND);
  rig.limit = () => LIMIT;
  return rig;
};
const travelRules = (): void => {
  // 1. A key and its opposite cancel out, at the rim and with the view turned.
  for (const heading of [0, 0.7, -2.1]) {
    for (const [x, z] of [[9, 0], [0, -9.5], [6.5, 6.5]]) {
      const rig = made();
      rig.heading = heading;
      rig.aim(0);
      rig.travel(x, z, false);
      const [x0, z0] = [rig.cam.target[0], rig.cam.target[2]];
      for (let round = 0; round < 3; round++) {
        rig.pan(2.4, 0, false);
        rig.pan(-2.4, 0, false);
        assert.ok(Math.abs(rig.cam.target[0] - x0) < 1e-9, `x back at heading ${heading} from ${x},${z}`);
        assert.ok(Math.abs(rig.cam.target[2] - z0) < 1e-9, `z back at heading ${heading} from ${x},${z}`);
      }
    }
  }
  ok("pan and its opposite return to the start");

  // 2. A glide ends, and ends exactly on its goal.
  {
    const rig = made();
    const reference = made();
    reference.travel(7, 3, false);
    rig.travel(7, 3, true);
    assert.equal(rig.gliding, true);
    let calls = 0;
    while (rig.gliding && calls < 60) {
      rig.step(33);
      calls++;
    }
    assert.equal(rig.gliding, false, `finished within 60 steps (took ${calls})`);
    assert.equal(rig.cam.target[0], reference.cam.target[0]);
    assert.equal(rig.cam.target[2], reference.cam.target[2]);
  }
  ok("a glide finishes on its goal");

  // 3. Without a glide the target is on the goal at once.
  {
    const rig = made();
    rig.travel(4, -2, false);
    assert.equal(rig.gliding, false);
    assert.deepEqual([rig.cam.target[0], rig.cam.target[2]], [4, -2]);
  }
  ok("travel without a glide is immediate");

  // 4. No goal ends beyond the limit, however far it asks or however long a key is held.
  {
    const rig = made();
    for (const [x, z] of [[10, 0], [50, 50], [-1e6, 3], [0, -11]]) {
      rig.travel(x, z, false);
      assert.ok(Math.hypot(rig.cam.target[0], rig.cam.target[2]) <= LIMIT, `limit held for ${x},${z}`);
    }
    for (let held = 0; held < 500; held++) rig.pan(3, 0, false);
    assert.ok(Math.hypot(rig.cam.target[0], rig.cam.target[2]) <= LIMIT, "limit held under a held key");
    for (let held = 0; held < 5; held++) rig.pan(-3, 0, false);
    assert.ok(rig.cam.target[0] < 0, "a held key does not leave the view wound up at the far side");
  }
  ok("the limit holds");
};
travelRules();
band = true;
console.log("  the same with the composer's band covered:");
travelRules();

// ---- framing ----

/** Where a place is drawn, in pixels from the window's top left: raster.ts's projection. */
const project = (cam: Camera, x: number, y: number, z: number): [sx: number, sy: number] => {
  const v = viewOf(cam);
  const [dx, dy, dz] = [x - cam.target[0], y - cam.target[1], z - cam.target[2]];
  const k = cam.focal / (cam.dist - (dx * v.bx + dy * v.by + dz * v.bz));
  return [cam.halfW + (dx * v.rx + dz * v.rz) * k, cam.halfH - (dx * v.ux + dy * v.uy + dz * v.uz) * k];
};
/** The island as the garden frames it (main.ts): its mesh's floor, a young garden's top, and its turf's edge. */
const isle = buildMesh([{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }]);
const boundsOf = (tree: number): Bounds => ({ top: Math.max(isle.top, tree), floor: isle.floor, head: tree, edge: ISLAND_EDGE });
/** The windows held to: the one Tilth opens with, a small laptop's and a full screen's. Trees: a sprout to the tallest (21); under a small one the island's specks are the scene's top. */
const WINDOWS: readonly (readonly [w: number, h: number])[] = [[1100, 720], [1366, 650], [1920, 1080]];
const TREES = [0.6, 2, 4, 6, 8, 9.5, isle.top, 11, 12, 13.5, 15, 16.5, 18, 19.5, 21];
const TOPS = TREES.filter((tree) => tree >= isle.top);
const TAU = Math.PI * 2;

// 5. Nothing covered: the framing is what it always was, whatever the window, and a band of 0 is no band.
{
  for (const top of TOPS) {
    for (const [w, h] of [...WINDOWS, [700, 900], [240, 200]] as const) {
      const [plain, zero] = [new Rig({ top, floor: isle.floor }), new Rig(boundsOf(top))];
      plain.fit(w, h);
      zero.fit(w, h, 0);
      const home = (top - isle.floor + 1.8) / (2 * Math.tan(FOV / 2));
      assert.equal(plain.cam.home, home, `with nothing covered the home distance is the scene's height alone (${w} x ${h}, top ${top})`);
      assert.equal(plain.cam.dist, home, "and the view opens there");
      assert.ok(Math.abs(plain.cam.target[1] - ((top + isle.floor) / 2 - 0.25)) < 1e-12, "looking a little under the scene's middle");
      assert.equal(plain.cam.focal, Math.min(h, w * 0.65) / (2 * Math.tan(FOV / 2)), "fitted to the height, or to the width of a narrow window");
      // A band of 0, and an edge with no band to show over, change no number of the camera.
      assert.deepEqual(zero.cam, plain.cam, `a band of 0 gives the very same camera (${w} x ${h}, top ${top})`);
    }
  }
  // A band taken away again leaves no trace.
  const rig = new Rig(boundsOf(15));
  rig.fit(1366, 650, BAND);
  const covered = rig.cam.home;
  rig.fit(1366, 650);
  assert.equal(rig.cam.home, (15 - isle.floor + 1.8) / (2 * Math.tan(FOV / 2)), "a band taken away again leaves the plain framing");
  assert.ok(covered > rig.cam.home, "which the band had drawn back from");
  ok("nothing covered: framed by the scene's height alone, in any window; a band of 0 is no band, and one taken away leaves no trace");
}

// 6. The composer's band: the island's near edge, the pond and every island plant stand over it at the opening camera.
{
  // The one constant: the composer's box and the gap under it, from the stylesheet, and the garden hands the rig that and the island's edge.
  const css = readFileSync(new URL("../src/ui/shell.css", import.meta.url), "utf8");
  const px = (selector: string, prop: string): number => {
    const found = new RegExp(`\\n${selector.replace(/[.-]/g, "\\$&")} \\{[^}]*?\\n\\s*${prop}:\\s*(\\d+)px;`).exec(css);
    assert.ok(found, `shell.css gives ${selector} a ${prop} in px`);
    return Number(found[1]);
  };
  assert.equal(px(".composer", "bottom") + px(".composer-box", "height"), COMPOSER_PX, `the composer's top edge is ${COMPOSER_PX} px over the window's foot`);
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  assert.ok(main.includes("covered = (COMPOSER_PX + cellCss.h) * dpr;") && main.includes("head, edge: ISLAND_EDGE"), "main.ts fits the rig over the composer and a row of glyphs, with the tree's head and the island's edge");
  // Every time: a new window, and another garden taking this one's place (an import, a recovery).
  const fits = main.match(/\brig\.fit\([^)]*\)/g) ?? [];
  assert.ok(fits.length >= 2 && fits.every((f) => f.endsWith(", covered)")), `every fit of the garden's rig is over the composer (${fits.join(", ")})`);
  // The edge the rig is given is the island's own: its turf's furthest reach, at the height the turf has there.
  let reach = 0;
  for (let k = 0; k < 3600; k++) reach = Math.max(reach, islandRim((k / 3600) * TAU));
  assert.ok(Math.abs(reach - ISLAND_EDGE[0]) < 1e-3, `the island's edge reaches as far as its rim (${ISLAND_EDGE[0].toFixed(3)}, ${reach.toFixed(3)})`);
  /** The turf's rim all round, just inside it where the turf still is, the pond's shore, and each island plant's foot. */
  const ground: [x: number, y: number, z: number][] = [];
  for (let k = 0; k < 720; k++) {
    const a = (k / 720) * TAU;
    const r = islandRim(a) - 1e-3;
    const y = islandTop(r * Math.sin(a), r * Math.cos(a));
    assert.ok(y !== undefined && y >= ISLAND_EDGE[1] - 0.02, `the turf at the rim is no lower than the edge the rig is given (${String(y)})`);
    ground.push([islandRim(a) * Math.sin(a), ISLAND_EDGE[1], islandRim(a) * Math.cos(a)]);
  }
  const rim = ground.length;
  const pond = placeOf(7, "pond");
  assert.ok(pond && pond.form === "pond", "the pond has its place");
  for (const [x, z, r] of pond.feet) for (let k = 0; k < 16; k++) ground.push([x + r * Math.sin((k / 16) * TAU), (islandTop(x, z) ?? 0) - 0.05, z + r * Math.cos((k / 16) * TAU)]);
  const shore = ground.length;
  for (let slot = 0; slot < ISLAND_CAPACITY; slot++) {
    const p = placeFor(slot);
    for (let k = 0; k < 8; k++) ground.push([p.x + PLANT_REACH * Math.sin((k / 8) * TAU), (islandTop(p.x, p.z) ?? 0) - 0.05, p.z + PLANT_REACH * Math.cos((k / 8) * TAU)]);
  }
  assert.equal(ISLAND_CAPACITY, 48, "the island holds 48 plants");
  /** The least each stands over the composer's top edge, in px, and the most the nearest edge does: no more room is given than the band asks. */
  const least = { rim: Infinity, pond: Infinity, plants: Infinity };
  let [most, lost, kept, highest, whole] = [0, 0, 0, Infinity, 0];
  for (const [w, h] of WINDOWS) {
    for (const tree of TREES) {
      const top = Math.max(isle.top, tree);
      const [plain, rig] = [new Rig({ top, floor: isle.floor }), new Rig(boundsOf(tree))];
      plain.fit(w, h);
      rig.fit(w, h, BAND);
      const line = h - COMPOSER_PX;
      let nearest = Infinity;
      // At rest, at both ends of the idle drift and between them; and after Back to the tree, which is the same camera by another road.
      for (const yaw of [0, -DRIFT, DRIFT, -DRIFT / 2, DRIFT / 2, "home"] as const) {
        if (yaw === "home") {
          rig.limit = () => 60;
          rig.zoomTo(rig.cam.home * 0.4);
          rig.travel(9, -4, false);
          rig.zoomTo(rig.cam.home);
          rig.travel(0, 0, false);
          rig.cam.yaw = 0;
        } else {
          rig.cam.yaw = yaw;
        }
        ground.forEach(([x, y, z], i) => {
          const [sx, sy] = project(rig.cam, x, y, z);
          const over = line - sy;
          const what = i < rim ? "rim" : i < shore ? "pond" : "plants";
          least[what] = Math.min(least[what], over);
          if (what === "rim") nearest = Math.min(nearest, over);
          // A glyph is drawn whole or cut, so each stands a row of glyphs over the composer's edge: wherever the grid falls, its own glyph is whole.
          assert.ok(over >= CELL.h - 1e-6, `${w} x ${h}, a tree of ${top.toFixed(1)}, the view turned ${yaw}: the island's ${what} stands a row of glyphs over the composer (${over.toFixed(1)} px)`);
          if (what !== "rim") assert.ok(sx > 0 && sx < w, `and inside the window (${sx.toFixed(0)})`);
        });
      }
      rig.cam.yaw = plain.cam.yaw = 0;
      // The tree's head is drawn no higher than the scene's top was, so it and the labels over it fit as they did.
      const [was, now] = [project(plain.cam, 0, top, 0)[1], project(rig.cam, 0, tree, 0)[1]];
      highest = Math.min(highest, now);
      assert.ok(now > was - 0.01 && was > 0, `${w} x ${h}, a tree of ${tree.toFixed(1)}: its head is drawn no higher than the scene's top was (${was.toFixed(2)}, ${now.toFixed(2)} px from the window's top)`);
      // No more of the tree's size is given up than that asks: the nearest of the edge stands on the row over the composer, and no higher.
      most = Math.max(most, nearest);
      assert.ok(nearest < CELL.h + 0.5, `${w} x ${h}, a tree of ${top.toFixed(1)}: the edge stands one row of glyphs over the composer, no higher (${nearest.toFixed(2)} px)`);
      const size = plain.cam.home / rig.cam.home;
      lost = Math.max(lost, 1 - size);
      kept = Math.max(kept, size);
      // Size is given up only when the head has come up to that line: with sky to spare over it, the camera only looks lower.
      if (now > was + 0.01) {
        assert.equal(rig.cam.home, plain.cam.home, `${w} x ${h}, a tree of ${tree.toFixed(1)}: with sky to spare over it, it keeps its size`);
        whole = Math.max(whole, tree);
      }
      assert.ok(size > 0.88 && size <= 1, `${w} x ${h}, a tree of ${top.toFixed(1)}: the scene keeps ${(size * 100).toFixed(1)} % of its size`);
      // Simple framing in what is left over the band would lose the band's share of the height: the rig loses no more.
      assert.ok(1 - size <= BAND / (2 * rig.cam.halfH) + 0.002, `${w} x ${h}, a tree of ${top.toFixed(1)}: no more is lost than the band's share of the window (${((1 - size) * 100).toFixed(1)} %)`);
    }
  }
  ok(`over the composer (${COMPOSER_PX} px) in ${WINDOWS.map(([w, h]) => `${w} x ${h}`).join(", ")}, trees ${TREES[0]} to ${TREES.at(-1)}, at rest, across the drift and after Back to the tree: the island's edge ${least.rim.toFixed(1)} to ${most.toFixed(1)} px over it, the pond ${least.pond.toFixed(1)}, the ${ISLAND_CAPACITY} plants ${least.plants.toFixed(1)}`);
  assert.ok(whole >= 6 && kept === 1, `a young tree keeps all its size (up to ${whole.toFixed(1)})`);
  ok(`the tree's head stays in sight (${highest.toFixed(1)} px from the window's top at the least); the size given up is none up to a tree of ${whole.toFixed(1)}, and ${(lost * 100).toFixed(1)} % at most after it`);

  // As a tree grows a little at a time the view never jumps, where looking lower gives way to standing back included.
  let step = 0;
  for (const [w, h] of WINDOWS) {
    const rig = new Rig(boundsOf(0.45));
    rig.fit(w, h, BAND);
    for (let tree = 0.46; tree <= 21; tree += 0.01) {
      const [home, gaze] = [rig.cam.home, rig.cam.target[1]];
      rig.frame(boundsOf(tree));
      step = Math.max(step, Math.abs(rig.cam.home - home), Math.abs(rig.cam.target[1] - gaze));
    }
  }
  assert.ok(step < 0.04, `the view never jumps as a tree grows (${step.toFixed(4)} units at most for 0.01 of height)`);
  // The band is framed for the tilt a garden opens with, so a view turned up or down is not framed anew by a new window or a grown tree.
  for (const tilt of [-30, 90, 200]) {
    const [level, tilted] = [new Rig(boundsOf(12)), new Rig(boundsOf(12))];
    tilted.turn(0, tilt);
    for (const rig of [level, tilted]) {
      rig.fit(1366, 650, BAND);
      rig.frame(boundsOf(15));
    }
    assert.notEqual(tilted.cam.pitch, level.cam.pitch, "the view is tilted");
    assert.equal(tilted.cam.home, level.cam.home, `a view tilted by ${tilt} stands as far off as a level one`);
    assert.equal(tilted.cam.target[1], level.cam.target[1], "and looks at the same height");
  }
  ok(`the view never jumps as a tree grows (${step.toFixed(4)} units for 0.01 of height), and its tilt does not change the framing`);

  // A window the scene does not fill to its foot (a narrow one, fitted to its width) is framed as before; and a band is never counted past a
  // quarter of the window.
  for (const top of TOPS) {
    const [plain, rig] = [new Rig({ top, floor: isle.floor }), new Rig(boundsOf(top))];
    plain.fit(700, 1200);
    rig.fit(700, 1200, BAND);
    assert.equal(rig.cam.home, plain.cam.home, `a tall narrow window is framed as before under a tree of ${top.toFixed(1)}`);
    assert.equal(rig.cam.target[1], plain.cam.target[1]);
  }
  const [half, all] = [new Rig(boundsOf(15)), new Rig(boundsOf(15))];
  half.fit(1100, 720, 180);
  all.fit(1100, 720, 5000);
  assert.equal(all.cam.home, half.cam.home, "a band is counted to a quarter of the window's height and no further");
  ok("a window the scene does not fill is framed as before; a band counts to a quarter of the window at most");
}

// 7. Over the band, zoom, growth and a click work as they did.
{
  const rig = new Rig(boundsOf(13));
  rig.limit = () => 40;
  rig.fit(1100, 720, BAND);
  // The zoom is kept as a share of the home distance when the tree grows and when the window changes.
  rig.zoomTo(rig.cam.home * 0.5);
  for (const step of [() => rig.frame(boundsOf(17)), () => rig.fit(1366, 650, BAND), () => rig.fit(1920, 1080, BAND * 2), () => rig.frame(boundsOf(11))]) {
    step();
    assert.ok(Math.abs(rig.cam.dist / rig.cam.home - 0.5) < 1e-12, `the zoom keeps its share of the home distance (${(rig.cam.dist / rig.cam.home).toFixed(4)})`);
  }
  // The zoom's ends are the home distance's shares they were.
  rig.zoomTo(0);
  assert.ok(Math.abs(rig.cam.dist - rig.cam.home * 0.3) < 1e-9, "the nearest zoom is 0.3 of the home distance");
  rig.zoomTo(1e9);
  assert.ok(Math.abs(rig.cam.dist - rig.cam.home * 1.4) < 1e-9, "and the widest 1.4");
  // A click lands on what is under the pointer: a place on the ground, and a surface at its depth, come back from where they are drawn.
  let worst = 0;
  for (const [zoom, heading, tilt] of [[1, 0, 0], [0.3, 0, 0], [0.5, 0.9, 40], [1.4, -2.2, -10], [0.7, 0.3, 120]]) {
    rig.zoomTo(rig.cam.home * zoom);
    rig.heading = heading;
    rig.turn(0, tilt);
    rig.aim(0);
    rig.travel(6 * zoom, -3, false);
    const v = viewOf(rig.cam);
    for (const [x, y, z] of [[1.5, GROUND, 2], [-4, GROUND, -3], [6, GROUND, 5.5], [0.3, 2.4, -1], [-2, 7, 0.5]]) {
      const [sx, sy] = project(rig.cam, x, y, z);
      const depth = rig.cam.dist - ((x - rig.cam.target[0]) * v.bx + (y - rig.cam.target[1]) * v.by + (z - rig.cam.target[2]) * v.bz);
      // The ground plane where nothing is drawn, and the surface's own depth where something is.
      const found = [y === GROUND ? pointUnder(rig.cam, v, sx - rig.cam.halfW, rig.cam.halfH - sy) : undefined, pointUnder(rig.cam, v, sx - rig.cam.halfW, rig.cam.halfH - sy, depth)];
      for (const at of found) {
        if (y === GROUND || at) assert.ok(at, `the place under the pointer is found (${x}, ${y}, ${z})`);
        if (at) worst = Math.max(worst, Math.hypot(at[0] - x, at[1] - y, at[2] - z));
      }
    }
    rig.turn(0, -tilt);
  }
  assert.ok(worst < 1e-6, `a click lands on what is under the pointer (${worst.toExponential(1)} units off at worst)`);
  ok(`over the band: the zoom keeps its share of the home distance as the tree grows and the window changes, its ends are 0.3 and 1.4, and a click lands on what is drawn under the pointer (${worst.toExponential(1)} units off at worst)`);
}

console.log("check:camera OK");
