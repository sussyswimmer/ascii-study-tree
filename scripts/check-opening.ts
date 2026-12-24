// check:opening: the opening's contract (src/render/opening.ts, played by main.ts). Pure, so it runs in Node with no browser.
// It starts dark; it tells its story in order (the seed lands, the light runs out, the tree rises, the camera draws back, the name shows and goes,
// the shell arrives part by part); it ends exactly at the ordinary opening view with everything grown; nothing jumps between two frames; it is over
// on time; a key or a click ends it from any moment within a fifth of a second, with no leap; the greeting follows the hour; and nothing in it is
// left to chance or to the clock.

import assert from "node:assert/strict";
import { Rig } from "../src/render/camera.ts";
import {
  CAM_FROM,
  CAM_PITCH_0,
  CAM_TO,
  CAM_YAW_0,
  CAM_ZOOM_0,
  END,
  GROWN,
  greetingAt,
  LAND,
  LAND_GROW_0,
  type OpeningFrame,
  type OpeningIn,
  openingAt,
  REPLAY_END,
  REST,
  SEED_FROM,
  SEED_GLOW,
  seedCells,
  SHELL_AT,
  SHELL_FADE,
  SHELL_STEP,
  SKIP,
  TITLE_IN,
  TITLE_OUT,
  TREE_FROM,
  treeSeconds,
  WAKE_ALL,
  WAKE_END,
  wakeAt,
  wakeReaches,
} from "../src/render/opening.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const FRAME = 1 / 30;
/** The island's rim, in world units from the trunk (garden.ts). */
const ISLAND = 5.3;

/** Gardens of every age: a sprout, a young tree, a middling one and a full-grown one, and trees whose last bud opens early or late in the grow scale. */
const SIZES: OpeningIn[] = [
  { height: 0.45, full: 0.12 },
  { height: 0.45, full: 1 },
  { height: 1.6, full: 0.42 },
  { height: 4.4, full: 0.61 },
  { height: 7.3, full: 0.78 },
  { height: 10, full: 0.86 },
  { height: 10, full: 1 },
  { height: 14, full: 0.9 },
  { height: 0, full: 0 },
];

/** The numbers of a frame that are drawn, by name. */
const NUMBERS = ["grow", "tree", "sky", "zoom", "yaw", "pitch", "title", "labels", "rail", "top", "composer"] as const;
type Name = (typeof NUMBERS)[number];
/** The most each may change in a thirtieth of a second while the opening plays untouched: no more than the eye follows as motion. */
const STEP: Record<Name, number> = {
  grow: 0.03,
  tree: 0.06,
  sky: 0.04,
  zoom: 0.015,
  yaw: 0.01,
  pitch: 0.003,
  title: 0.12,
  labels: 0.11,
  rail: 0.13,
  top: 0.13,
  composer: 0.13,
};

// 1. It starts dark, whatever the garden: nothing lit, no seed yet, no sky, no words, no shell.
{
  for (const size of SIZES) {
    for (const t of [0, -3, Number.NaN, Number.NEGATIVE_INFINITY, SEED_FROM / 2]) {
      const f = openingAt(t, size);
      assert.equal(f.wake, 0, "no light before the seed lands");
      assert.equal(f.seed, undefined, "no seed in sight at the very start");
      assert.equal(f.sky, 0, "no sky at the start");
      assert.equal(f.title, 0, "no words at the start");
      assert.equal(f.labels, 0, "no labels at the start");
      assert.equal(f.shell, false, "the shell has not arrived at the start");
      assert.equal(f.rail + f.top + f.composer, 0, "no part of the shell shows at the start");
      assert.equal(f.tree, 0, "the tree has not begun to rise");
      assert.equal(f.grow, LAND_GROW_0, "the ground stands ready under the dark, to be lit and not to swell into sight");
      assert.equal(f.done, false, "it is not over before it began");
      assert.equal(f.zoom, CAM_ZOOM_0, "the camera begins close");
      assert.equal(f.yaw, CAM_YAW_0, "the camera begins turned");
      assert.equal(f.pitch, CAM_PITCH_0, "the camera begins low");
    }
    // Dark holds until the landing: frame after frame the wake's radius is 0, so the raster draws nothing of the garden.
    for (let t = 0; t <= LAND; t += FRAME / 4) assert.equal(openingAt(t, size).wake, 0, `nothing is lit before the landing (${t.toFixed(3)} s)`);
  }
  assert.ok(CAM_ZOOM_0 > 0.3 && CAM_ZOOM_0 < 1, "the camera begins closer than the opening view, and no closer than a zoom may come");
  assert.ok(CAM_PITCH_0 < 0, "the camera begins lower than the opening view");
  ok(`dark at the start: nothing lit until the seed lands at ${LAND} s, no sky, no words, no shell, the camera at ${CAM_ZOOM_0} of its distance`);
}

// 2. The story in its order.
{
  const size = SIZES[3];
  assert.ok(SEED_FROM < LAND && LAND < 1.2, "the seed falls first, and has landed within about a second");
  // The seed: in sight from SEED_FROM, falling ever lower, at the foot at the landing, then a glow that dies.
  let fall = -1;
  for (let t = SEED_FROM; t < LAND; t += FRAME / 2) {
    const seed = openingAt(t, size).seed;
    assert.ok(seed, `the seed is in sight while it falls (${t.toFixed(2)} s)`);
    assert.ok(seed.fall >= fall && seed.fall <= 1, "the seed only ever falls");
    assert.ok(seed.fall - Math.max(0, fall) <= 0.05, `the seed never drops more than a twentieth of the way in a sixtieth of a second (${t.toFixed(2)} s)`);
    fall = seed.fall;
  }
  assert.equal(openingAt(LAND, size).seed?.fall, 1, "the seed is at the foot when it lands");
  assert.equal(openingAt(LAND, size).seed?.light, 1, "the seed is at its brightest as it lands");
  assert.equal(openingAt(LAND + SEED_GLOW, size).seed, undefined, "the seed's glow is gone soon after");
  // The light: from the foot, across the island in about half a second, everything within 2 s.
  assert.ok(wakeReaches(ISLAND) - LAND > 0.35 && wakeReaches(ISLAND) - LAND < 0.8, `the light crosses the island in ${(wakeReaches(ISLAND) - LAND).toFixed(2)} s`);
  assert.ok(Math.abs(wakeAt(wakeReaches(ISLAND)) - ISLAND) < 1e-9, "wakeReaches is wakeAt turned round");
  assert.ok(WAKE_END - LAND < 3 && WAKE_END < CAM_TO, "the light has run out over all the land before the camera rests");
  assert.equal(wakeAt(WAKE_END + 1e-9), Infinity, "past its end there is no wake");
  // The tree rises from the landing; the ground wakes from the middle outward, so near things are lit before far ones.
  assert.ok(TREE_FROM >= LAND && TREE_FROM - LAND < 0.2, "the tree starts to rise as the seed lands");
  assert.ok(wakeReaches(2) < wakeReaches(5) && wakeReaches(5) < wakeReaches(40), "the light reaches near ground before far ground");
  // The camera draws back while the tree grows, and rests before the shell comes.
  assert.ok(CAM_FROM <= LAND && CAM_TO <= SHELL_AT, "the camera draws back from the landing and rests before the shell arrives");
  assert.ok(GROWN <= SHELL_AT, "the garden has grown before the shell arrives");
  // The words: once the island is lit and the tree is up, gone as the shell comes.
  assert.ok(TITLE_IN > wakeReaches(ISLAND) + 0.3, "the name waits for the garden to be lit");
  assert.ok(openingAt((TITLE_IN + TITLE_OUT) / 2 + 0.2, size).title === 1, "the name stands whole for a moment");
  assert.ok(TITLE_OUT - TITLE_IN >= 1, "the name stands long enough to be read");
  assert.ok(openingAt(SHELL_AT, size).title < 0.35, "the name is all but gone when the shell arrives");
  assert.equal(openingAt(SHELL_AT + 2 * SHELL_STEP, size).title, 0, "the name is gone before the composer comes");
  // The shell: rail, then top line, then composer.
  const before = openingAt(SHELL_AT - 1e-6, size);
  assert.equal(before.shell, false, "the shell is not there before its time");
  assert.equal(before.rail + before.top + before.composer, 0, "no part of the shell shows before its time");
  const mid = openingAt(SHELL_AT + SHELL_STEP + SHELL_FADE / 2, size);
  assert.ok(mid.shell && mid.rail > mid.top && mid.top > mid.composer && mid.composer > 0, "the rail leads, the top line follows, the composer comes last");
  ok(
    `the story: seed from ${SEED_FROM} s, lands at ${LAND}, light across the island by ${wakeReaches(ISLAND).toFixed(2)} and everywhere by ${WAKE_END.toFixed(2)}, ` +
      `camera back by ${CAM_TO}, name ${TITLE_IN} to ${(TITLE_OUT + 0.45).toFixed(2)}, shell from ${SHELL_AT}, over at ${END.toFixed(2)}`,
  );
}

// 3. It ends exactly at the ordinary view with everything grown, and on time.
{
  assert.ok(END > 3.5 && END <= 4.5, `the opening lasts about 4 s (${END.toFixed(2)})`);
  assert.ok(REPLAY_END <= END, "a replay is no longer than the opening");
  assert.deepEqual(
    REST,
    { done: true, grow: 1, tree: 1, wake: Infinity, crest: 0, sky: 1, seed: undefined, zoom: 1, yaw: 0, pitch: 0, title: 0, labels: 1, shell: true, rail: 1, top: 1, composer: 1 },
    "rest is the finished garden, the ordinary view and the whole shell",
  );
  for (const size of SIZES) {
    for (const t of [END, END + 0.001, 5, 60, Infinity]) assert.equal(openingAt(t, size), REST, `from its end on it is at rest (${t} s)`);
    assert.equal(openingAt(REPLAY_END, size, { replay: true }), REST, "a replay ends at rest too");
    // And it arrives there: the last frame before the end differs from rest by nothing the eye could see.
    const last = openingAt(END - 1e-6, size);
    assert.equal(last.done, false);
    for (const name of NUMBERS) assert.ok(Math.abs(last[name] - REST[name]) < 1e-4, `${name} has arrived by the end (${last[name]})`);
    assert.equal(last.wake, Infinity, "all the land is lit by the end");
    assert.equal(last.seed, undefined, "no seed is left at the end");
    assert.equal(last.shell, true);
    // Growth is finished well before: every vertex of the tree has been born and has grown in by GROWN.
    const grown = openingAt(GROWN, size);
    assert.equal(grown.grow, 1, "the land has grown by GROWN");
    assert.ok(Math.abs(grown.tree - 1) < 1e-9, "the tree has grown by GROWN");
    assert.ok(openingAt(TREE_FROM + treeSeconds(size.height), size).tree >= Math.min(1, Math.max(0.05, size.full)) - 1e-9, "the tree's last bud has opened after its own time");
    const rested = openingAt(CAM_TO, size);
    assert.deepEqual([rested.zoom, rested.yaw, rested.pitch], [1, 0, 0], "the camera is exactly the ordinary view from CAM_TO");
  }
  assert.ok(treeSeconds(0.45) < treeSeconds(10) && TREE_FROM + treeSeconds(14) <= GROWN, "a tall tree takes longer to rise, and none longer than the growth lasts");
  // The ordinary view is the rig's own camera: at rest the opening's camera is that very object, and the rig is never moved by it.
  for (const top of [0.9, 4, 12, 15]) {
    const rig = new Rig({ top, floor: -3 });
    rig.fit(1100, 720, 80);
    const was = JSON.stringify(rig.cam);
    assert.equal(rig.seen(REST.zoom, REST.yaw, REST.pitch), rig.cam, "at rest the opening looks through the rig's own camera");
    const first = openingAt(0, SIZES[0]);
    const cam = rig.seen(first.zoom, first.yaw, first.pitch);
    assert.equal(JSON.stringify(rig.cam), was, "the opening's camera never moves the rig");
    assert.ok(Math.abs(cam.dist - rig.cam.dist * CAM_ZOOM_0) < 1e-9 && cam.yaw < rig.cam.yaw && cam.pitch < rig.cam.pitch, "it begins closer, turned and lower");
    // It looks at the same place on the ground, at the height a zoom to that distance looks at.
    const zoomed = new Rig({ top, floor: -3 });
    zoomed.fit(1100, 720, 80);
    zoomed.zoomTo(cam.dist);
    assert.ok(cam.target[0] === rig.cam.target[0] && cam.target[2] === rig.cam.target[2], "it looks at the same place on the ground");
    assert.ok(Math.abs(cam.target[1] - zoomed.cam.target[1]) < 1e-9, "its gaze is the one a zoom to that distance has");
    // Drawing back is steady: the distance only grows, and no frame moves it by more than a small share.
    let dist = cam.dist;
    let gaze = cam.target[1];
    for (let t = 0; t <= END; t += FRAME) {
      const f = openingAt(t, SIZES[0]);
      const c = rig.seen(f.zoom, f.yaw, f.pitch);
      assert.ok(c.dist >= dist - 1e-9 && c.dist - dist < rig.cam.dist * 0.016, `the camera draws back steadily (${t.toFixed(2)} s)`);
      assert.ok(Math.abs(c.target[1] - gaze) < 0.12, `the gaze rises steadily (${t.toFixed(2)} s)`);
      dist = c.dist;
      gaze = c.target[1];
    }
    // No camera shows land further off than the wake's last radius, so the wake ending is never seen.
    assert.ok(rig.cam.home * 1.4 + rig.cam.farFrom + rig.cam.farDepth + 60 < WAKE_ALL, `the furthest land a frame can show is lit before the wake ends (tree top ${top})`);
  }
  ok(`the end: at rest from ${END.toFixed(2)} s (a replay from ${REPLAY_END.toFixed(2)}), the rig's own camera, grown by ${GROWN} s, a sprout up in ${treeSeconds(0.45).toFixed(2)} s and a full tree in ${treeSeconds(10).toFixed(2)}`);
}

// 4. Nothing jumps between two frames, at 30 and at 60 frames a second and at frames that fall anywhere.
{
  const worst: Record<string, number> = {};
  for (const size of SIZES) {
    for (const replay of [false, true]) {
      for (const [dt, phase] of [
        [FRAME, 0],
        [FRAME, 0.017],
        [FRAME / 2, 0.004],
        [FRAME, 0.029],
      ]) {
        let prev = openingAt(0, size, { replay });
        for (let t = phase + dt; t <= END + 2 * dt; t += dt) {
          const f = openingAt(t, size, { replay });
          for (const name of NUMBERS) {
            // A replay keeps the shell and shows no words: those do not move at all.
            const step = Math.abs(f[name] - prev[name]);
            const limit = (STEP[name] * dt) / FRAME + 1e-9;
            // Its last frame is the one place a replay may close a gap: the labels and the camera are there already, so only what is at rest ends.
            assert.ok(step <= limit, `${name} moves ${step.toFixed(4)} in one frame at ${t.toFixed(3)} s (limit ${limit.toFixed(4)}, tree ${size.height}, replay ${replay})`);
            worst[name] = Math.max(worst[name] ?? 0, (step * FRAME) / dt);
            assert.ok(f[name] >= -1e-9 && f[name] <= 1 + 1e-9 || name === "yaw" || name === "pitch", `${name} stays between 0 and 1`);
          }
          for (const name of ["grow", "tree", "sky", "zoom", "labels", "rail", "top", "composer"] as const) assert.ok(f[name] >= prev[name] - 1e-12, `${name} never goes back (${t.toFixed(3)} s)`);
          assert.ok(f.yaw >= prev.yaw && f.pitch >= prev.pitch && f.yaw <= 0 && f.pitch <= 0, "the camera turns and rises one way only, to the ordinary view");
          // The light spreads without a leap: its radius, measured as the time it stands for, moves on by one frame's time.
          assert.ok(f.wake >= prev.wake, "the light never draws back");
          if (f.wake < Infinity && prev.wake > 0) assert.ok(Math.abs(wakeReaches(f.wake) - wakeReaches(prev.wake) - dt) < 1e-6, "the light spreads steadily");
          // Its bright front is there from the landing and only fades.
          if (prev.wake > 0) assert.ok(f.crest <= prev.crest && f.crest >= 0, "the light's front only fades");
          else assert.ok(prev.crest === 0, "no front before the landing");
          // The seed: no leap in its fall, and it comes and goes softly.
          const [a, b] = [prev.seed, f.seed];
          if (a && b) assert.ok(b.fall >= a.fall && b.fall - a.fall <= (0.09 * dt) / FRAME, `the seed falls smoothly (${t.toFixed(3)} s)`);
          assert.ok(Math.abs((b?.light ?? 0) - (a?.light ?? 0)) <= (0.36 * dt) / FRAME + 1e-9, `the seed's light comes and goes softly (${t.toFixed(3)} s)`);
          assert.ok(!(prev.shell && !f.shell), "the shell never leaves again");
          prev = f;
        }
        assert.equal(prev, REST);
      }
    }
  }
  // Where the wake stops being a number, nothing can be seen of it: its edge is past every camera's far land (checked above), and its front has faded.
  assert.equal(openingAt(WAKE_END, SIZES[5]).crest, 0, "the light's front has faded before the wake ends");
  // A replay leaves the shell and the words alone throughout.
  for (let t = 0; t <= END; t += FRAME) {
    const f = openingAt(t, SIZES[4], { replay: true });
    const g = openingAt(t, SIZES[4]);
    assert.ok(f.shell && f.rail === 1 && f.top === 1 && f.composer === 1 && f.title === 0, "a replay keeps the shell and shows no words");
    if (!f.done) assert.deepEqual([f.grow, f.tree, f.wake, f.zoom, f.yaw, f.pitch, f.sky, f.seed], [g.grow, g.tree, g.wake, g.zoom, g.yaw, g.pitch, g.sky, g.seed], "a replay grows and moves as the opening does");
  }
  ok(`no jumps over ${SIZES.length} gardens at 30 and 60 frames a second: per frame at most ${NUMBERS.map((n) => `${n} ${(worst[n] ?? 0).toFixed(3)}`).join(", ")}`);
}

// 5. A key or a click ends it from any moment: the shell at once, everything at rest within SKIP, no leap on the way.
{
  assert.ok(SKIP <= 0.2, "a skipped opening settles within a fifth of a second");
  /** A settle that eases in and out covers at most this share of its way in one sixth of its time (a frame of a 0.2 s settle at 30 frames a second). */
  const SHARE = 0.25;
  let moments = 0;
  for (const size of SIZES) {
    for (const replay of [false, true]) {
      for (let skipAt = 0; skipAt <= END + 0.1; skipAt += 0.037) {
        moments++;
        const opts = { skipAt, replay };
        const at = openingAt(skipAt, size, opts);
        const plain = openingAt(skipAt, size, { replay });
        assert.deepEqual(at, plain, "up to the moment of the skip nothing differs");
        assert.equal(openingAt(skipAt + SKIP, size, opts), REST, `at rest ${SKIP} s after a skip at ${skipAt.toFixed(2)} s`);
        assert.equal(openingAt(skipAt + SKIP + 3, size, opts), REST);
        // The first instant after it: nothing has leapt, and the shell is there to use.
        const just = openingAt(skipAt + 1e-7, size, opts);
        assert.equal(just.shell, true, "the shell can be used from the moment of the skip");
        for (const name of NUMBERS) assert.ok(Math.abs(just[name] - plain[name]) < 1e-4, `${name} does not leap at a skip at ${skipAt.toFixed(2)} s`);
        if (plain.wake > 0 && plain.wake < Infinity) assert.ok(Math.abs(just.wake - plain.wake) < 1e-3 * (1 + plain.wake), "the light does not leap at a skip");
        // On the way each number goes straight to rest, never past it and never back, and by no more than its share a frame.
        let prev = plain;
        for (let k = 1; k <= 6; k++) {
          const f: OpeningFrame = k === 6 ? REST : openingAt(skipAt + (k * SKIP) / 6, size, opts);
          for (const name of NUMBERS) {
            const [from, to] = [plain[name], REST[name]];
            const way = Math.abs(to - from);
            assert.ok(Math.abs(f[name] - prev[name]) <= way * SHARE + 1e-4, `${name} settles without a leap (skip at ${skipAt.toFixed(2)} s, step ${k}: ${prev[name].toFixed(3)} to ${f[name].toFixed(3)})`);
            assert.ok((f[name] - prev[name]) * (to - from) >= -1e-12, `${name} settles one way`);
            assert.ok(Math.min(from, to) - 1e-9 <= f[name] && f[name] <= Math.max(from, to) + 1e-9, `${name} never passes its rest`);
          }
          assert.ok(f.wake >= prev.wake, "the light runs on out during a skip");
          assert.ok(f.crest <= prev.crest + 1e-12 || prev.wake === 0, "the light's front fades during a skip");
          assert.ok((f.seed?.light ?? 0) <= (prev.seed?.light ?? 0) + 1e-12, "the seed only fades during a skip");
          if (f.seed && prev.seed) assert.equal(f.seed.fall, prev.seed.fall, "the seed stays where it was during a skip");
          assert.equal(f.shell, true);
          prev = f;
        }
      }
    }
  }
  // The camera's settle from its furthest: under 13 % of its distance and 0.08 rad in any one frame, eased at both ends.
  const far = openingAt(SKIP / 2, SIZES[5], { skipAt: 0 });
  assert.ok(Math.abs(far.zoom - (CAM_ZOOM_0 + 1) / 2) < 1e-9 && Math.abs(far.yaw - CAM_YAW_0 / 2) < 1e-9, "halfway through a settle the camera is halfway home");
  assert.ok((1 - CAM_ZOOM_0) * SHARE < 0.13 && Math.abs(CAM_YAW_0) * SHARE < 0.08, "even from the very start the camera's settle is a quick ease, not a cut");
  // A skip after the end, or one with a broken time, changes nothing.
  assert.equal(openingAt(END + 1, SIZES[2], { skipAt: END + 0.5 }), REST);
  assert.equal(openingAt(1, SIZES[2], { skipAt: Number.NaN }).shell, true, "a skip at a broken time is a skip from the start");
  ok(`skip: from ${moments} moments in ${SIZES.length} gardens the shell is there at once, everything is at rest ${SKIP} s later, and no number leaps, turns back or passes its rest on the way`);
}

// 6. The greeting follows the hour.
{
  for (let h = 0; h < 24; h += 0.25) {
    const want = h >= 5 && h < 12 ? "Good morning" : h >= 12 && h < 18 ? "Good afternoon" : "Good evening";
    assert.equal(greetingAt(h), want, `the greeting at ${h}`);
  }
  assert.equal(greetingAt(4.99), "Good evening");
  assert.equal(greetingAt(5), "Good morning");
  assert.equal(greetingAt(11.99), "Good morning");
  assert.equal(greetingAt(12), "Good afternoon");
  assert.equal(greetingAt(17.99), "Good afternoon");
  assert.equal(greetingAt(18), "Good evening");
  assert.equal(greetingAt(24), "Good evening", "midnight written as 24");
  assert.equal(greetingAt(31), "Good morning", "an hour past 24 wraps");
  assert.equal(greetingAt(-2), "Good evening", "an hour before 0 wraps");
  assert.equal(greetingAt(Number.NaN), "Good afternoon", "a broken hour still greets");
  for (const text of ["Good morning", "Good afternoon", "Good evening"]) assert.ok(/^[A-Za-z ]+$/.test(text), "the greeting is plain words");
  ok("greeting: Good morning from 5, Good afternoon from 12, Good evening from 18 and through the night");
}

// 7. The seed on the grid: a core with a cell of light to each side and a tail above it, from the top row to the foot's cell, never off the grid.
{
  const [cols, rows, footCol, footRow] = [183, 60, 91.4, 47.8];
  assert.deepEqual(seedCells(undefined, footCol, footRow, cols, rows), [], "no seed, no cells");
  assert.deepEqual(seedCells({ fall: 0.5, light: 0 }, footCol, footRow, cols, rows), [], "a dark seed has no cells");
  assert.deepEqual(seedCells({ fall: 0.5, light: 1 }, Number.NaN, footRow, cols, rows), [], "a foot out of sight has no seed");
  let row = -2;
  for (let t = SEED_FROM; t < LAND + SEED_GLOW; t += FRAME / 2) {
    const seed = openingAt(t, SIZES[2]).seed;
    const cells = seedCells(seed, footCol, footRow, cols, rows);
    for (const c of cells) {
      assert.ok(Number.isInteger(c.col) && Number.isInteger(c.row) && c.col >= 0 && c.col < cols && c.row >= 0 && c.row < rows, "every cell of the seed is on the grid");
      assert.ok(c.light > 0 && c.light <= 1 && c.glyph.length === 1 && c.glyph.charCodeAt(0) > 32 && c.glyph.charCodeAt(0) < 127, "every cell is one plain glyph with some light");
      assert.ok(Math.abs(c.col - 91) <= 1, "the seed falls straight down the foot's column");
    }
    assert.equal(new Set(cells.map((c) => `${c.col},${c.row}`)).size, cells.length, "no cell is drawn twice");
    if (cells.length === 0) continue;
    const core = cells[0];
    assert.ok(core.row >= row, "the seed's core only moves down");
    assert.ok(core.row - Math.max(0, row) <= 3, `the core moves at most 3 rows in a sixtieth of a second (${t.toFixed(3)} s)`);
    row = core.row;
    assert.ok(core.row <= 48 && core.col === 91, "the core never passes the foot");
    assert.ok(cells.every((c) => c.light <= core.light + 1e-9), "the core is the brightest cell");
    if (t < LAND) {
      // A drop three cells wide: one dimmer cell to each side of the core, level with it, and the tail in its own column above.
      const sides = cells.slice(1).filter((c) => c.row === core.row);
      assert.deepEqual(sides.map((c) => c.col - core.col).sort((a, b) => a - b), [-1, 1], "while it falls, the core has a cell of light to each side");
      assert.ok(sides.every((c) => c.light < core.light), "the sides are dimmer than the core");
      const tail = cells.slice(1).filter((c) => c.row !== core.row);
      assert.ok(tail.every((c) => c.col === core.col && c.row < core.row), "while it falls, the tail is above the core");
      assert.ok(tail.length >= Math.min(2, core.row), "it always has a tail, as far as the grid's top lets it");
    } else {
      assert.ok(core.row === 48, "landed, the core rests in the foot's cell");
      assert.ok(cells.slice(1).every((c) => c.row === core.row || c.row === core.row - 1), "landed, its light opens level with the foot and one row over it");
    }
  }
  assert.equal(seedCells({ fall: 1, light: 1 }, footCol, footRow, cols, rows)[0].row, 48, "it lands in the foot's cell");
  assert.equal(seedCells({ fall: 0, light: 1 }, footCol, footRow, cols, rows).length, 0, "it comes in from above the top row");
  // A foot outside the grid (a camera turned away): what is on the grid is drawn and nothing else.
  for (const c of seedCells({ fall: 1, light: 1 }, 400, 90, cols, rows)) assert.ok(c.col < cols && c.row < rows);
  for (const c of seedCells({ fall: 0.6, light: 1 }, -5, 30, cols, rows)) assert.ok(c.col >= 0);
  // Landed at its brightest, the light is the mark: three strokes of a sprout over the seed.
  const landed = seedCells({ fall: 1, light: 1 }, footCol, footRow, cols, rows);
  assert.equal(landed.filter((c) => c.row === 47).sort((a, b) => a.col - b.col).map((c) => c.glyph).join(""), "\\|/", "landed, the sprout of light is the mark");
  ok("the seed: a bright drop three cells wide with a tail above it, straight down the foot's column from above the top row to the foot's cell, a sprout of light where it lands, always on the grid");
}

// 8. Nothing is left to chance or to the clock: the same question has the same answer, and neither Math.random nor a clock is asked.
{
  const real = { random: Math.random, now: Date.now, perf: performance.now };
  const forbid = (what: string) => (): never => {
    throw new Error(`the opening asked ${what}`);
  };
  Math.random = forbid("Math.random");
  Date.now = forbid("Date.now");
  performance.now = forbid("performance.now");
  let frames = 0;
  try {
    for (const size of SIZES) {
      for (let t = 0; t <= END + 0.2; t += 0.011) {
        for (const opts of [{}, { replay: true }, { skipAt: 1.3 }, { skipAt: 3.6 }]) {
          const a = openingAt(t, size, opts);
          assert.deepEqual(a, openingAt(t, { ...size }, { ...opts }), "the same moment gives the same frame");
          assert.deepEqual(seedCells(a.seed, 91, 47, 183, 60), seedCells(a.seed, 91, 47, 183, 60));
          frames++;
        }
      }
    }
    for (let h = 0; h < 24; h++) assert.equal(greetingAt(h), greetingAt(h));
  } finally {
    Math.random = real.random;
    Date.now = real.now;
    performance.now = real.perf;
  }
  // And the garden's seed is no part of it: the opening is the same story in every garden of one size.
  assert.equal(openingAt.length <= 3, true);
  ok(`no randomness: ${frames} frames asked twice give the same answer, with Math.random, Date.now and performance.now all forbidden`);
}

// 9. Speed: a frame of the opening costs next to nothing to work out.
{
  const t = performance.now();
  let n = 0;
  for (let i = 0; i < 20000; i++) {
    const f = openingAt((i % 130) * FRAME, SIZES[i % SIZES.length], i % 3 === 0 ? { skipAt: 1.1 } : {});
    n += seedCells(f.seed, 91, 47, 183, 60).length;
  }
  const each = (performance.now() - t) / 20000;
  assert.ok(each < 0.05, `a frame of the opening takes ${each.toFixed(4)} ms to work out, over 0.05`);
  assert.ok(n > 0);
  ok(`speed: a frame of the opening worked out in ${each.toFixed(4)} ms`);
}

console.log("check:opening OK");
