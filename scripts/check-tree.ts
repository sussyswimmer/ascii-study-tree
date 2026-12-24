// Asserts the study tree's contract (spec 2.2): the same seed and points always give the same tree, growth is continuous (a point more never re-rolls or pops),
// the growth curve, the layout by subject order, leaf density, where new growth is, what the mesh builder makes of a shape, that the island under the tree stays as it was,
// where the labels go, what a rebuild costs, and that a new garden's sprout gives way to the first bough without the plant getting smaller.
// Usage: node scripts/check-tree.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { buildMesh, buildTree, BUSH, FRESH_TIP, LEAF_BUDGET, type Mesh, SOLID, TreeMeshes } from "../src/render/garden.ts";
import { hoursText, labelAt, layout, type Held, type Placed } from "../src/render/labels.ts";
import {
  ANCHOR_BAND,
  attachShare,
  BOUGH_KNEE,
  BOUGH_MAX,
  BOUGH_RATE,
  boughDirection,
  boughLength,
  BRANCH_MAX,
  FORK_EVERY,
  GIRTH_MAX,
  GIRTH_RATE,
  H_MAX,
  leafDensity,
  LIMB_SPAN,
  type Limb,
  type LimbNode,
  MAX_DEPTH,
  newestGrowth,
  SPROUT,
  SPROUT_GONE,
  SPROUT_TUFT,
  STEP,
  type SubjectIn,
  type TreeShape,
  treeShape,
  TRUNK_RATE,
  trunkGirth,
  trunkHeight,
  TWIG_MAX,
} from "../src/render/tree.ts";

const SEEDS = [0, 1, 12, 12345, 0xdeadbeef, 0xffffffff];
const ok = (name: string): void => console.log(`  ok  ${name}`);
/** Every number anywhere inside a value, so "nothing is NaN" covers fields added later too. */
const numbers = (value: unknown): number[] => (typeof value === "number" ? [value] : value !== null && typeof value === "object" ? Object.values(value).flatMap(numbers) : []);
/** Distance between two points. Section 4 asks for it millions of times, and this is quicker than Math.hypot. */
const dist = (a: number[], b: number[]): number => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
/** Subjects with these points, full leaves, keyed by their place. */
const subjectsOf = (points: number[], leaf = 1): SubjectIn[] => points.map((p, i) => ({ key: `s${i}`, points: p, leaf }));
/** The placeholder tree's subjects: the tree the look was approved with. */
const DEMO = [900, 720, 420, 260];
const boughs = (shape: TreeShape): Limb[] => shape.limbs.filter((l) => l.depth === 0);
/** An assert for loops that look at every limb at every point: the failure's message is only put together when there is a failure. */
const must = (holds: boolean, say: () => string): void => {
  if (!holds) assert.fail(say());
};
const byId = (shape: TreeShape): Map<number, Limb> => new Map(shape.limbs.map((l) => [l.id, l]));
/** A value of the trunk at a height, read off the line between the two nodes around it. */
const trunkAt = (shape: TreeShape, y: number, pick: (n: LimbNode) => number): number => {
  for (let k = 1; k < shape.trunk.length; k++) {
    const a = shape.trunk[k - 1];
    const b = shape.trunk[k];
    if (y <= b.p[1]) return pick(a) + ((pick(b) - pick(a)) * (y - a.p[1])) / (b.p[1] - a.p[1]);
  }
  return NaN;
};
/** Where a point lies on a limb: the nearest place on the limb's line, as arc length, with the limb's direction and its moment in the intro there, and how far off the line the point is. */
const placeOn = (limb: Limb, p: number[]): { s: number; t: number[]; birth: number; off: number } => {
  let best = { s: 0, t: limb.nodes[0].t, birth: limb.nodes[0].birth, off: Infinity };
  for (let k = 1; k < limb.nodes.length; k++) {
    const a = limb.nodes[k - 1];
    const b = limb.nodes[k];
    const span = b.s - a.s;
    const f = Math.min(1, Math.max(0, ((p[0] - a.p[0]) * a.t[0] + (p[1] - a.p[1]) * a.t[1] + (p[2] - a.p[2]) * a.t[2]) / span));
    const off = dist(p, [a.p[0] + a.t[0] * span * f, a.p[1] + a.t[1] * span * f, a.p[2] + a.t[2] * span * f]);
    if (off < best.off) best = { s: a.s + span * f, t: a.t, birth: a.birth + (b.birth - a.birth) * f, off };
  }
  return best;
};
/** The angle between two directions, in degrees. */
const degreesApart = (a: number[], b: number[]): number => (Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b))))) * 180) / Math.PI;

// 1. Determinism.
for (const seed of SEEDS) {
  for (const points of [[], [0], [1], DEMO, [5000, 0, 12, 300, 300, 77777], Array.from({ length: 24 }, (_, i) => 100 * i)]) {
    assert.deepEqual(treeShape({ seed, subjects: subjectsOf(points) }), treeShape({ seed, subjects: subjectsOf(points) }));
  }
}
ok("determinism");

// 2. The growth curve (spec 2.2): height = min(H_max, a * sqrt(total)) and bough = b * sqrt(points), each with its documented easing.
assert.ok(Math.abs(trunkHeight(0) - SPROUT) < 1e-12, "a new garden has a sprout");
for (const total of [600, 2300, 3000, 10_000, 1e6]) {
  const spec = Math.min(H_MAX, TRUNK_RATE * Math.sqrt(total));
  assert.ok(Math.abs(trunkHeight(total) - spec) / spec < 0.01, `trunk height at ${total} points is the spec's within 1%`);
}
assert.equal(trunkHeight(1e9), H_MAX);
for (const p of [0, 1, 10, 100, 900]) assert.ok(Math.abs(boughLength(p) - BOUGH_RATE * Math.sqrt(p)) < 1e-12, `bough at ${p} points is b * sqrt(points)`);
assert.ok(BOUGH_RATE * Math.sqrt(900) < BOUGH_KNEE, "the placeholder tree's longest bough is under the knee");
assert.ok(boughLength(1e10) <= BOUGH_MAX && boughLength(1e10) > BOUGH_MAX - 0.01, "a bough nears its cap and never passes it");
{
  // Everything grows with every point until it is at its cap, and nothing jumps. Two rules say so, and both are exact, so neither needs a tolerance beyond rounding:
  // no step is longer than the spec's own square root allows (the sprout's blend and the bough's easing only ever slow it), and growth only ever slows,
  // so a pop anywhere shows as a point that gains more than the one before it.
  let prev = 0;
  let last = { h: trunkHeight(0), g: trunkGirth(0), b: boughLength(0) };
  let pace = { h: Infinity, g: Infinity, b: Infinity };
  for (let p = 1; p <= 200_000; p += p < 2000 ? 1 : 97) {
    const now = { h: trunkHeight(p), g: trunkGirth(p), b: boughLength(p) };
    const step = { h: now.h - last.h, g: now.g - last.g, b: now.b - last.b };
    const root = Math.sqrt(p) - Math.sqrt(prev);
    assert.ok(step.b > 0, `the bough grows at ${p} points`);
    assert.ok(step.h > 0 || last.h === H_MAX, `the trunk rises at ${p} points until it is at its cap`);
    assert.ok(step.g > 0 || last.g === GIRTH_MAX, `the trunk thickens at ${p} points until it is at its cap`);
    assert.ok(step.b <= BOUGH_RATE * root + 1e-12, `the bough gains ${step.b.toFixed(4)} at ${p} points, more than b * sqrt(points) does`);
    assert.ok(step.h <= TRUNK_RATE * root + 1e-12, `the trunk gains ${step.h.toFixed(4)} at ${p} points, more than a * sqrt(total) does`);
    assert.ok(step.g <= GIRTH_RATE * TRUNK_RATE * root + 1e-12, `the girth gains ${step.g.toFixed(5)} at ${p} points, more than its share of the height`);
    const gain = { h: step.h / (p - prev), g: step.g / (p - prev), b: step.b / (p - prev) };
    assert.ok(gain.h <= pace.h + 1e-12 && gain.g <= pace.g + 1e-12 && gain.b <= pace.b + 1e-12, `growth only ever slows: a point at ${p} gains more than the one before`);
    assert.ok(now.h <= H_MAX && now.g <= GIRTH_MAX && now.b < BOUGH_MAX);
    prev = p;
    last = now;
    pace = gain;
  }
  assert.ok(trunkGirth(1e6) > GIRTH_RATE * H_MAX, "the trunk keeps thickening after its height has reached the cap");
  assert.equal(trunkGirth(1e9), GIRTH_MAX);
}
ok("growth curve: the spec's square roots, a sprout at 0, caps hold, everything grows with every point until its cap, no step beats the square root, growth only slows");

// 3. Structure of a shape.
const MOST_LIMBS = 1 + 2 * Math.ceil((BOUGH_MAX - 1) / (FORK_EVERY - 0.01));
{
  // Some rules here only bite on forks, or on crowns of one sort. What they had to look at is counted, so none of them passes for want of a case.
  let forks = 0;
  let turns = 0;
  let leastTurn = Infinity;
  let clearCrowns = 0;
  let labelOff = 0;
  let tufts = 0;
  const over = { least: Infinity, most: 0 };
  for (const seed of SEEDS) {
    // A new garden and a young one still wear the sprout's tuft, so what is said below of the top and the reach is said with a tuft in it too.
    for (const points of [[], [30, 0, 5], DEMO, [60_000, 6000, 600, 60, 6, 1], Array.from({ length: 24 }, () => 6000)]) {
      const shape = treeShape({ seed, subjects: subjectsOf(points) });
      if (shape.sprout) tufts++;
      for (const n of numbers(shape)) assert.ok(Number.isFinite(n), "every number of a shape is finite");
      assert.ok(shape.trunk.length >= 2);
      for (const node of [...shape.trunk, ...shape.limbs.flatMap((l) => l.nodes)]) {
        assert.ok(Math.abs(Math.hypot(...node.t) - 1) < 1e-9, "tangents are unit vectors");
        assert.ok(node.r > 0 && node.birth >= 0 && node.birth < 1.2);
      }
      // The trunk thins all the way up and grows in from the ground up. Its two nodes under the ground are as thick as each other and are there from the start.
      for (let k = 1; k < shape.trunk.length; k++) {
        const under = shape.trunk[k - 1];
        const node = shape.trunk[k];
        assert.ok(node.p[1] > 0 ? node.r < under.r && node.birth > under.birth : node.r <= under.r && node.birth >= under.birth, "the trunk thins upward and grows in from the ground up");
      }
      const perSubject = new Map<number, number>();
      for (const limb of shape.limbs) {
        perSubject.set(limb.subject, (perSubject.get(limb.subject) ?? 0) + 1);
        assert.ok(limb.depth >= 0 && limb.depth <= MAX_DEPTH);
        assert.ok(limb.len <= [BOUGH_MAX, BRANCH_MAX, TWIG_MAX][limb.depth] + 1e-9, "no limb passes its cap");
        assert.ok(limb.nodes.length >= 2 && Math.abs(limb.nodes[limb.nodes.length - 1].s - limb.len) < 1e-9, "a limb ends at its length");
        for (let k = 1; k < limb.nodes.length; k++) {
          const gap = dist(limb.nodes[k].p, limb.nodes[k - 1].p);
          // Every node is one step on from the last, except the tip, which may be nearer.
          if (k < limb.nodes.length - 1) assert.ok(Math.abs(gap - STEP) < 1e-9, "nodes are one step apart");
          else assert.ok(gap <= STEP + 1e-9 && gap > 0);
          assert.ok(limb.nodes[k].r < limb.nodes[k - 1].r, "a limb thins toward its tip");
          // It thins on a straight line from its foot to a fifth of that at its tip, its 0.025 of bark aside: a limb as thick at its tip as at its foot, or as thin as a hair, is another tree.
          must(Math.abs(limb.nodes[k].r - 0.025 - (limb.nodes[0].r - 0.025) * (1 - (0.8 * limb.nodes[k].s) / limb.len)) < 1e-9, () => `a limb of subject ${limb.subject} is ${limb.nodes[k].r.toFixed(4)} thick ${limb.nodes[k].s.toFixed(2)} along, off its taper`);
          // A limb grows in from its foot to its tip, LIMB_SPAN of the intro to a unit of its length.
          assert.ok(Math.abs(limb.nodes[k].birth - limb.nodes[k - 1].birth - LIMB_SPAN * (limb.nodes[k].s - limb.nodes[k - 1].s)) < 1e-9, "a limb grows in from its foot to its tip");
        }
        assert.ok(limb.pad.r > 0 && limb.pad.r <= 1 && limb.pad.density >= 0 && limb.pad.density <= 1);
        assert.ok(Math.abs(limb.pad.birth - limb.nodes[limb.nodes.length - 1].birth) < 1e-6, "a pad of leaves comes in with its limb's tip");
        // It sits straight over the tip, raised by 0.12 of its size, which runs from a fifth for a bud to whole: 0.024 to 0.12 above. A pad that rose with its limb's length would leave the tip.
        const tip = limb.nodes[limb.nodes.length - 1].p;
        const rise = limb.pad.c[1] - tip[1];
        must(Math.abs(limb.pad.c[0] - tip[0]) < 1e-9 && Math.abs(limb.pad.c[2] - tip[2]) < 1e-9 && rise >= 0.024 - 1e-9 && rise <= 0.12 + 1e-9, () => `a pad of leaves stands ${rise.toFixed(3)} over its limb's tip`);
        const foot = limb.nodes[0];
        if (limb.depth === 0) {
          // A bough is at most 0.8 as thick as the trunk where it leaves it, its 0.025 of bark aside, and grows in when the trunk has risen to its foot.
          assert.ok(foot.r <= 0.8 * trunkAt(shape, foot.p[1], (n) => n.r) + 0.026, "a bough is thinner than the trunk where it leaves it");
          assert.ok(Math.abs(foot.birth - trunkAt(shape, foot.p[1], (n) => n.birth)) < 1e-9, "a bough grows in when the trunk has reached its foot");
        } else {
          // A fork stands on a limb of its own subject, one fork nearer the trunk, and grows in when that limb has grown out to the fork's foot.
          const parent = shape.limbs
            .filter((l) => l.subject === limb.subject && l.depth === limb.depth - 1)
            .map((l) => placeOn(l, foot.p))
            .sort((x, y) => x.off - y.off)[0];
          assert.ok(parent !== undefined && parent.off < 1e-6, "a fork stands on a limb of its own subject");
          assert.ok(Math.abs(foot.birth - parent.birth) < 1e-9, "a fork grows in when its parent has reached its foot");
          forks++;
        }
      }
      for (const bough of boughs(shape)) {
        // Forks go round their bough and never stack on one side: seen along the bough, each sets out well round from the one before (92.7 degrees at least, measured).
        const outs = shape.limbs
          .filter((l) => l.subject === bough.subject && l.depth === 1)
          .map((l) => ({ t: l.nodes[0].t, at: placeOn(bough, l.nodes[0].p) }))
          .sort((x, y) => x.at.s - y.at.s)
          .map(({ t, at }) => {
            const along = t[0] * at.t[0] + t[1] * at.t[1] + t[2] * at.t[2];
            return [t[0] - along * at.t[0], t[1] - along * at.t[1], t[2] - along * at.t[2]];
          });
        for (let k = 1; k < outs.length; k++) {
          const turn = degreesApart(outs[k], outs[k - 1]);
          leastTurn = Math.min(leastTurn, turn);
          turns++;
          assert.ok(turn >= 60, `two forks next to each other on a bough set out ${turn.toFixed(0)} degrees apart round it`);
        }
      }
      for (const count of perSubject.values()) assert.ok(count <= MOST_LIMBS, `a subject has at most ${MOST_LIMBS} limbs`);
      assert.equal(new Set(shape.limbs.map((l) => l.id)).size, shape.limbs.length, "limb ids differ");
      assert.deepEqual(shape.anchors.map((a) => a.subject), boughs(shape).map((l) => l.subject), "one label anchor per bough, each for its own subject");
      for (const anchor of shape.anchors) {
        // A label belongs to its own crown: over that subject's leaves and nobody else's, just above the highest of them (measured 0.144 to 0.615 above), and it comes in when they do.
        const pads = shape.limbs.filter((l) => l.subject === anchor.subject).map((l) => l.pad);
        for (const axis of [0, 2]) {
          const across = pads.map((q) => q.c[axis]);
          assert.ok(anchor.at[axis] >= Math.min(...across) - 1e-9 && anchor.at[axis] <= Math.max(...across) + 1e-9, "a label stands among its own subject's leaves");
        }
        const tops = pads.map((q) => ({ q, top: q.c[1] + q.r })).sort((x, y) => y.top - x.top);
        const above = anchor.at[1] - tops[0].top;
        over.least = Math.min(over.least, above);
        over.most = Math.max(over.most, above);
        assert.ok(above > 0.1 && above < 0.7, `a label rides just above its crown's highest leaves (${above.toFixed(3)} above)`);
        const births = pads.map((q) => q.birth);
        assert.ok(anchor.birth >= Math.min(...births) - 1e-9 && anchor.birth <= Math.max(...births) + 1e-9, "a label comes in with its own crown's leaves");
        // Where one pad stands clear above the rest of its crown (2.5 bands of ANCHOR_BAND, where the next pad's say has fallen to a twelfth of its own),
        // the label is over that pad, both across and in depth (0.24 off its centre at most, measured).
        if (tops.length > 1 && tops[0].top - tops[1].top >= 2.5 * ANCHOR_BAND) {
          const off = Math.hypot(anchor.at[0] - tops[0].q.c[0], anchor.at[2] - tops[0].q.c[2]);
          labelOff = Math.max(labelOff, off);
          clearCrowns++;
          assert.ok(off < 0.5, `a label stands ${off.toFixed(2)} off the pad that tops its crown`);
        }
      }
      // What a shape says of itself is what its parts come to: the wood is the trunk and every limb, the top and the reach are the furthest leaf's.
      const pads = [...shape.limbs.map((l) => l.pad), ...(shape.sprout ? [shape.sprout] : [])];
      assert.ok(Math.abs(shape.wood - shape.limbs.reduce((sum, l) => sum + l.len, shape.height)) < 1e-9, "the wood is the trunk's height and every limb's length");
      assert.ok(Math.abs(shape.top - Math.max(shape.trunk[shape.trunk.length - 1].p[1], ...pads.map((q) => q.c[1] + q.r))) < 1e-12, "the top is the highest leaf's, or the trunk's tip");
      assert.ok(Math.abs(shape.reach - Math.max(shape.girth, ...pads.map((q) => Math.hypot(q.c[0], q.c[2]) + q.r))) < 1e-12, "the reach is the furthest leaf's from the trunk's foot");
      assert.ok(shape.top >= shape.height);
    }
  }
  assert.ok(forks >= 1000 && turns >= 500 && clearCrowns >= 30 && tufts >= 2 * SEEDS.length, `the shapes hold ${forks} forks, ${turns} pairs of forks next to each other, ${clearCrowns} crowns topped by one clear pad and ${tufts} tufts`);
  ok(
    `structure: finite, unit tangents, nodes one step apart, depth at most ${MAX_DEPTH}, caps hold, at most ${MOST_LIMBS} limbs a subject, ids differ; trunk and limbs thin toward their tips and grow in from their feet, pads sit on their tips, ` +
      `${forks} forks stand on their parents, next to each other at least ${leastTurn.toFixed(0)} degrees apart round a bough; one anchor a bough, ${over.least.toFixed(2)} to ${over.most.toFixed(2)} over its own crown (${labelOff.toFixed(2)} at most off a pad that tops it clear); wood, top and reach add up, with a tuft (${tufts} shapes) and without`,
  );
}

// 4. Continuity: one more point only lengthens what is there. This is what lets the tree grow live, minute by minute.
// The section is a function of its own, called on the spot, and not a bare block like the others: its loop is where the gate's time goes, and as part of the script's top level,
// which is too big for the engine to compile well, it took twice as long.
(() => {
  // Each tree grows one subject a point at a time beside others that stand still. Three trees go through every point of the subject's first 150 hours: every fork and twig a bough
  // will ever have is born by then (the last fork sits under 8.3 along the bough, which its reach passes before 8700 points), the knee is on the way, and so is the trunk reaching its cap.
  // Sampled windows miss births, and a limb that pops in at full size is only seen at its birth. Between them the three study a left-hand bough and two right-hand ones (even and odd places),
  // the lowest bough, the next and the highest, and gardens of 4 subjects and of 6, where boughs start lower on the trunk and the rules for many subjects apply.
  // Three trees are as much as the gate's time allows. Every tree also takes a few points deep in the eased range.
  const SIX = [150, 150, 150, 150, 150, 150];
  const TREES: [seed: number, garden: number[], studied: number, hours: number][] = [[12, DEMO, 0, 150], [0xdeadbeef, DEMO, 1, 150], [12345, SIX, 5, 150]];
  // The worst seen of each measure. The limits below are set against these, and the ok line prints them.
  const worst = { born: 0, shift: 0, wood: 0, pad: 0, label: 0, labelShare: 0, labelBirth: 0, trunk: 0, top: 0, reach: 0 };
  let steps = 0;
  let births = 0;
  let lateBirths = 0;
  let onNode = 0;
  for (const [seed, garden, studied, hours] of TREES) {
    const at = (p: number): TreeShape => treeShape({ seed, subjects: subjectsOf(garden.map((points, i) => (i === studied ? p : points))) });
    const rest = garden.reduce((sum, points, i) => (i === studied ? sum : sum + points), 0);
    for (const [from, to] of [[0, hours * 60], [59_990, 60_010]]) {
      let before = at(from);
      for (let p = from + 1; p <= to; p++) {
        const after = at(p);
        const dH = after.height - before.height;
        const dG = after.girth - before.girth;
        const dReach = BOUGH_RATE * (Math.sqrt(p) - Math.sqrt(p - 1));
        // A fork grows with the square root of what its parent has gained, so a fork's own step is bounded by this and not by dReach.
        const bud = Math.sqrt(dReach);
        // The trunk is as tall and as thick as the growth curve says for all the garden's points, at every point.
        must(Math.abs(after.height - trunkHeight(rest + p)) < 1e-12 && Math.abs(after.girth - trunkGirth(rest + p)) < 1e-12, () => `the trunk is off its growth curve at ${p} points`);
        // The trunk's line never bends: every node both trees have stands where it stood (the old tip aside). And it never swells or shrinks by more than its growth explains:
        // a node thickens with the girth (by 1.8 times the girth's gain at most, at the flared foot) and as the top rises away from it (by 0.053 of the rise at most),
        // so twice the one and a tenth of the other is a bound that follows from the shape, not a measure with room added.
        for (let k = 0; k < before.trunk.length - 1; k++) {
          must(dist(before.trunk[k].p, after.trunk[k].p) < 1e-12, () => `trunk node ${k} stays at ${p}`);
          const swell = Math.abs(after.trunk[k].r - before.trunk[k].r);
          if (swell > worst.trunk * (2 * dG + 0.1 * dH)) worst.trunk = swell / (2 * dG + 0.1 * dH);
          must(swell <= 2 * dG + 0.1 * dH + 1e-12, () => `trunk node ${k} changed its radius by ${swell.toFixed(4)} at ${p} points`);
        }
        // The camera frames the tree by its top and its reach, so neither may step. Worst measured beyond the trunk's rise: for the top 0.22 of the bud step in these trees and 0.23 over 90 trees,
        // for the reach 0.09 in these trees and 0.20 over 40 more (seeds 100 to 139, 9000 points each), so one limit of 0.4 serves both.
        const topStep = Math.abs(after.top - before.top);
        const reachStep = Math.abs(after.reach - before.reach);
        worst.top = Math.max(worst.top, (topStep - 1.1 * dH) / bud);
        worst.reach = Math.max(worst.reach, (reachStep - 1.1 * dH) / bud);
        must(topStep <= 0.4 * bud + 1.1 * dH, () => `the tree's top stepped ${topStep.toFixed(3)} at ${p} points`);
        must(reachStep <= 0.4 * bud + 1.1 * dH, () => `the tree's reach stepped ${reachStep.toFixed(3)} at ${p} points`);
        const was = byId(before);
        for (const limb of after.limbs) {
          // A limb that ends on a node has no node more for its tip, so no two nodes of a limb ever share a place. Lengths that are a whole number of steps are rare, so they are counted.
          if (limb.subject === studied) {
            if (Math.abs(limb.len / STEP - Math.round(limb.len / STEP)) < 1e-9) onNode++;
            must(dist(limb.nodes[limb.nodes.length - 1].p, limb.nodes[limb.nodes.length - 2].p) > 1e-6, () => `a limb's last two nodes share a place at ${p} points`);
          }
          const old = was.get(limb.id);
          if (!old) {
            births++;
            if (boughLength(p) > BOUGH_KNEE) lateBirths++;
            worst.born = Math.max(worst.born, limb.len);
            assert.equal(limb.subject, studied, `a limb is born at ${p} points in a subject that was not studied`);
            must(limb.len <= 1.5 * bud + 0.02, () => `a limb born at ${p} points starts as a bud (${limb.len.toFixed(3)} long)`);
            must(limb.pad.r < 0.3, () => `a new limb's pad is small (${limb.pad.r.toFixed(3)})`);
            continue;
          }
          const gain = limb.len - old.len;
          assert.ok(gain >= -1e-12, "no limb shrinks");
          // How much a limb may gain in a point: a bough what b * sqrt(points) gives it, a fork what a bud may be, a limb of another subject nothing.
          if (limb.subject !== studied) must(gain <= 1e-12, () => `a limb of a subject that was not studied grew at ${p} points`);
          else if (limb.depth === 0) must(gain <= dReach + 1e-12, () => `the bough gained ${gain.toFixed(4)} at ${p} points, more than b * sqrt(points) does`);
          else must(gain <= 1.5 * bud, () => `a fork gained ${gain.toFixed(3)} at ${p} points`);
          // A limb rides up with the trunk and otherwise holds its line: shared nodes move no more than the trunk grew, keep their direction and their moment in the intro,
          // and thicken or thin by a hair (worst measured 0.053 of the bud step, in a bough's first points).
          for (let k = 0; k < old.nodes.length - 1; k++) {
            const a = old.nodes[k];
            const b = limb.nodes[k];
            const shift = dist(a.p, b.p);
            worst.shift = Math.max(worst.shift, shift);
            worst.wood = Math.max(worst.wood, Math.abs(a.r - b.r) / bud);
            must(shift <= 1.1 * dH + 1e-9, () => `limb node moved ${shift} at ${p} points`);
            must(dist(a.t, b.t) < 1e-9 && Math.abs(a.birth - b.birth) < 1e-9, () => `a limb node turned or changed its moment in the intro at ${p} points`);
            must(Math.abs(a.r - b.r) <= 0.15 * bud + 1e-9, () => `a limb's radius changed by ${Math.abs(a.r - b.r).toFixed(4)} at ${p} points`);
            if (limb.subject !== studied) must(b.r >= a.r - 1e-12, () => `study in one subject thinned another's bough at ${p} points`);
          }
          // The tip moves along the limb's own line: as far as the limb lengthened, and no further.
          const tipShift = dist(old.nodes[old.nodes.length - 1].p, limb.nodes[limb.nodes.length - 1].p);
          must(tipShift <= gain + 1.1 * dH + 1e-9, () => `a tip moved ${tipShift.toFixed(4)} at ${p} points while its limb gained ${gain.toFixed(4)}`);
          // The pad of leaves goes with the tip and swells with the limb. Worst measured: its centre 1.14 of the gain, its radius 0.92. Its moment in the intro is the tip's,
          // which comes LIMB_SPAN later for every unit the limb gained.
          const padShift = dist(old.pad.c, limb.pad.c);
          worst.pad = Math.max(worst.pad, gain > 1e-9 ? Math.abs(limb.pad.r - old.pad.r) / gain : 0);
          must(padShift <= 1.25 * gain + 1.1 * dH + 1e-9, () => `a pad moved ${padShift.toFixed(4)} at ${p} points while its limb gained ${gain.toFixed(4)}`);
          must(Math.abs(limb.pad.r - old.pad.r) <= gain + 1e-9, () => `a pad's radius changed by ${Math.abs(limb.pad.r - old.pad.r).toFixed(4)} at ${p} points while its limb gained ${gain.toFixed(4)}`);
          must(Math.abs(limb.pad.birth - old.pad.birth) <= LIMB_SPAN * gain + 1e-9, () => `a pad's moment in the intro changed by ${Math.abs(limb.pad.birth - old.pad.birth).toFixed(4)} at ${p} points`);
          assert.equal(limb.pad.density, old.pad.density);
        }
        // A label glides with its crown and never leaps across it when another limb becomes the highest or a new one is born. Worst measured for the studied subject:
        // 0.34 of the bud step on top of the trunk's rise in these trees (0.43 over 90 trees), and 0.019 of it in its moment in the intro.
        // A label of a subject that was not studied only rides up with the trunk.
        // A newborn limb has no say in where the label is until it has grown, so the step at which a limb is born is held tighter: 0.18 of the bud step at most in these trees, 0.22 over 80 trees,
        // where a newborn limb that counted in full would move it 0.7.
        const born = after.limbs.length > before.limbs.length;
        const labels = new Map(before.anchors.map((a) => [a.subject, a]));
        for (const anchor of after.anchors) {
          const old = labels.get(anchor.subject);
          if (!old) continue;
          const move = dist(old.at, anchor.at);
          if (anchor.subject === studied) {
            worst.label = Math.max(worst.label, move);
            worst.labelShare = Math.max(worst.labelShare, (move - 1.1 * dH) / bud);
            if (born) worst.labelBirth = Math.max(worst.labelBirth, (move - 1.1 * dH) / bud);
          }
          must(move <= (anchor.subject === studied ? (born ? 0.35 : 0.5) * bud : 0) + 1.1 * dH + 1e-9, () => `the label of subject ${anchor.subject} moved ${move.toFixed(3)} at ${p} points`);
          must(Math.abs(anchor.birth - old.birth) <= (anchor.subject === studied ? 0.05 * bud : 0) + 1e-9, () => `the label of subject ${anchor.subject} changed its moment in the intro at ${p} points`);
        }
        assert.ok(after.limbs.length >= before.limbs.length, "limbs are never lost");
        assert.ok(after.anchors.length >= before.anchors.length, "labels are never lost");
        assert.ok(after.wood > before.wood, "every point adds wood");
        before = after;
        steps++;
      }
    }
  }
  // The windows are only worth their time if limbs are born in them, past the knee too, where a fork grows from the bough's reach and not from its eased length.
  assert.ok(births >= 36 && lateBirths >= 10, `the windows hold ${births} births, ${lateBirths} of them past the knee`);
  assert.ok(onNode >= 4, `${onNode} limbs ended on a node`);
  ok(
    `continuity over ${steps} single points and ${births} births (${lateBirths} past the knee): the trunk's line holds and its radius changes at most ${worst.trunk.toFixed(2)} of what its growth explains, limbs only lengthen, new limbs start as buds (longest ${worst.born.toFixed(3)}), ` +
      `shared nodes move at most ${worst.shift.toFixed(4)}, radii change at most ${worst.wood.toFixed(3)} and labels at most ${worst.labelShare.toFixed(2)} of a bud step (${worst.label.toFixed(3)} at most; ${worst.labelBirth.toFixed(2)} where a limb is born), pads swell at most ${worst.pad.toFixed(2)} of their limb's gain, ` +
      `top and reach step at most ${worst.top.toFixed(2)} and ${worst.reach.toFixed(2)} of a bud step, no two nodes share a place (${onNode} limbs ended on a node)`,
  );
})();

// 5. Subjects are independent, and a limb's identity follows the subject's key, not its place or its points.
for (const seed of SEEDS) {
  const base = treeShape({ seed, subjects: subjectsOf(DEMO) });
  const more = treeShape({ seed, subjects: subjectsOf([900, 720 + 300, 420, 260]) });
  const grew = byId(more);
  for (const limb of base.limbs.filter((l) => l.subject !== 1)) {
    const same = grew.get(limb.id);
    assert.ok(same && Math.abs(same.len - limb.len) < 1e-12, "points in one subject leave the other boughs' lengths alone");
  }
  // Once the trunk is full grown nothing of it changes, so study in one subject must leave every other bough exactly as it was: its line, its thickness and its leaves.
  // A bough's thickness comes from its own subject's points, never from the garden's.
  const old = treeShape({ seed, subjects: subjectsOf([100, 5000, 100, 100]) });
  const older = treeShape({ seed, subjects: subjectsOf([100, 9000, 100, 100]) });
  assert.deepEqual(older.trunk, old.trunk);
  assert.deepEqual(older.limbs.filter((l) => l.subject !== 1), old.limbs.filter((l) => l.subject !== 1), "under a full-grown trunk, points in one subject change nothing in another's bough");
  assert.deepEqual(older.anchors.filter((a) => a.subject !== 1), old.anchors.filter((a) => a.subject !== 1));
  // Reordering moves boughs to new places on the trunk and keeps every limb's id and length.
  const subjects = subjectsOf(DEMO);
  const turned = treeShape({ seed, subjects: [subjects[2], subjects[0], subjects[3], subjects[1]] });
  assert.deepEqual(new Map([...byId(turned)].map(([id, l]) => [id, l.len])), new Map([...byId(base)].map(([id, l]) => [id, l.len])));
  // Another seed is another tree.
  const other = treeShape({ seed: seed ^ 0x5555, subjects: subjectsOf(DEMO) });
  assert.notDeepEqual(other.limbs.map((l) => l.id), base.limbs.map((l) => l.id));
  assert.notDeepEqual(other.trunk.map((n) => n.p), base.trunk.map((n) => n.p), "another seed leans its trunk another way");
  // Two subjects that share a key still get limbs of their own.
  const twins = treeShape({ seed, subjects: [{ key: "x", points: 500, leaf: 1 }, { key: "x", points: 500, leaf: 1 }] });
  assert.equal(new Set(twins.limbs.map((l) => l.id)).size, twins.limbs.length);
}
ok("subjects are independent, down to a bough's thickness; reordering keeps every limb's id and length; seeds differ, in the limbs and in the trunk's lean; a repeated key still gets its own limbs");

// 6. Layout by order (spec 2.2): boughs alternate left and right, climb the trunk in order, and no two on one side set out the same way.
// Where the boughs leave the trunk: the last subject's from the top (0.95 of the height), so no bare trunk stands above the crown, and a lone bough is the last. The first subject's leaves from half way up
// in a garden of up to 4, and lower with each subject more, so many boughs keep apart, down to 0.3.
assert.ok(Math.abs(attachShare(0, 1) - 0.95) < 1e-12, "a lone bough leaves the trunk at its top");
assert.ok(Math.abs(attachShare(0, 30) - 0.3) < 1e-12, "the first of very many boughs leaves the trunk at 0.3 of its height");
for (let n = 1; n <= 30; n++) {
  let last = 0;
  if (n > 1) {
    const low = attachShare(0, n);
    assert.ok(Math.abs(attachShare(n - 1, n) - 0.95) < 1e-12, `the last of ${n} boughs leaves the trunk at its top`);
    if (n <= 4) assert.ok(Math.abs(low - 0.5) < 1e-12, `the first of ${n} boughs leaves the trunk half way up`);
    else assert.ok(low < attachShare(0, n - 1) - 1e-12 || Math.abs(low - 0.3) < 1e-12, `the first of ${n} boughs starts lower than the first of ${n - 1}`);
  }
  for (let i = 0; i < n; i++) {
    const share = attachShare(i, n);
    assert.ok(share >= 0.3 - 1e-12 && share <= 0.95 + 1e-12, "boughs leave the trunk between 0.3 and 0.95 of its height");
    if (i > 0) assert.ok(share > last, "a later subject sits higher");
    if (i > 1) assert.ok(Math.abs(share - last - (last - attachShare(i - 2, n))) < 1e-12, `of ${n} boughs, boughs ${i - 2}, ${i - 1} and ${i} are evenly spaced up the trunk`);
    last = share;
    const d = boughDirection(i, n);
    assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-12 && d[1] > 0.2, "boughs set out upward");
    if (i > 0) assert.ok(d[1] > boughDirection(i - 1, n)[1], `of ${n} boughs, bough ${i} climbs more than the one below it`);
    assert.equal(d[0] > 0, i % 2 === 1, "even places go left, odd places right");
    if (i + 2 < n) {
      const next = boughDirection(i + 2, n);
      const apart = Math.abs(Math.atan2(d[0], d[2]) - Math.atan2(next[0], next[2])) * (180 / Math.PI);
      assert.ok(apart >= 20, `neighbours on one side are ${apart.toFixed(0)} degrees apart`);
    }
  }
  // The rules above are about two functions. This is about the tree: each subject's bough leaves the trunk at its own place's height and sets out its own place's way.
  const shape = treeShape({ seed: SEEDS[n % SEEDS.length], subjects: subjectsOf(Array.from({ length: n }, (_, i) => 300 + 40 * i)) });
  const grown = boughs(shape);
  assert.deepEqual(grown.map((l) => l.subject), Array.from({ length: n }, (_, i) => i), "one bough a subject, in the subjects' order");
  for (let i = 0; i < n; i++) {
    const foot = grown[i].nodes[0];
    assert.ok(Math.abs(foot.p[1] - shape.height * attachShare(i, n)) < 1e-9, `of ${n} subjects, bough ${i} leaves the trunk at its place's height`);
    assert.ok(dist(foot.t, boughDirection(i, n)) < 1e-9, `of ${n} subjects, bough ${i} sets out its place's way`);
  }
}
{
  // Each side has 12 ways to set out, so the first 24 boughs each have a way of their own: on one side no two point the same way, not only next neighbours (5.0 degrees apart at least, measured).
  let least = Infinity;
  for (let i = 0; i < 24; i++) {
    for (let j = i + 2; j < 24; j += 2) {
      const a = boughDirection(i, 24);
      const b = boughDirection(j, 24);
      least = Math.min(least, Math.abs(Math.atan2(a[0], a[2]) - Math.atan2(b[0], b[2])) * (180 / Math.PI));
    }
  }
  assert.ok(least >= 4, `of 24 boughs, two on one side set out ${least.toFixed(1)} degrees apart`);
}
ok("layout for 1 to 30 subjects: sides alternate by order, later subjects sit higher, evenly spaced, and climb more, the first leaves from half way up or lower and the last from the top, neighbours on a side are at least 20 degrees apart and no two of 24 point the same way, and the tree's own boughs follow");

// 7. Edge cases: nothing to draw, wild numbers, many subjects.
for (const seed of SEEDS) {
  const empty = treeShape({ seed, subjects: [] });
  assert.ok(empty.sprout && empty.limbs.length === 0 && empty.anchors.length === 0 && Math.abs(empty.height - SPROUT) < 1e-12, "a garden with no subjects is a sprout");
  // The sprout's tuft is in full leaf, sits on the trunk's tip and grows in with it.
  const tip = empty.trunk[empty.trunk.length - 1];
  assert.equal(empty.sprout.density, 1, "a new garden's tuft is in full leaf");
  assert.ok(Math.abs(empty.sprout.birth - tip.birth) < 1e-9, "the tuft grows in with the trunk's tip");
  assert.ok(dist(empty.sprout.c, tip.p) < 0.1, "the tuft sits on the trunk's tip");
  const idle = treeShape({ seed, subjects: subjectsOf([0, 0, 0]) });
  assert.ok(idle.sprout && idle.limbs.length === 0, "subjects with no points have no bough yet");
  const first = treeShape({ seed, subjects: subjectsOf([0, 10, 0]) });
  assert.ok(boughs(first).length === 1 && first.limbs[0].subject === 1, "the first session grows the first bough");
  const wild = treeShape({ seed, subjects: [NaN, -5, Infinity, 1e300, 12].map((p, i) => ({ key: `w${i}`, points: p, leaf: i % 2 ? NaN : 7 })) });
  for (const n of numbers(wild)) assert.ok(Number.isFinite(n), "wild points never give NaN");
  assert.equal(wild.height, H_MAX);
  // A leaf density outside 0 to 1 is brought inside it: more than full is full, and a negative or a NaN is bare.
  const odd = treeShape({ seed, subjects: [7, -0.5, NaN, Infinity, 0.3].map((leaf, i) => ({ key: `l${i}`, points: 400, leaf })) });
  assert.deepEqual(boughs(odd).map((l) => l.pad.density), [1, 0, 0, 1, 0.3], "leaf density is kept to 0 to 1");
  const many = treeShape({ seed, subjects: subjectsOf(Array.from({ length: 48 }, (_, i) => 50 + 40 * i)) });
  assert.equal(boughs(many).length, 48);
  // The garden's total can be more than its subjects' points: a deleted subject's study still stands in the trunk, so deleting one never shrinks the tree.
  const kept = treeShape({ seed, subjects: subjectsOf([60]), total: 3000 });
  assert.ok(Math.abs(kept.height - trunkHeight(3000)) < 1e-12 && Math.abs(kept.girth - trunkGirth(3000)) < 1e-12, "the trunk stands for all the garden's points, a deleted subject's too");
  assert.ok(Math.abs(boughs(kept)[0].len - boughLength(60)) < 1e-12, "the garden's total lengthens no bough");
  for (const total of [10, NaN, -1]) assert.equal(treeShape({ seed, subjects: subjectsOf([60]), total }).height, trunkHeight(60), "a total below the subjects' own points is ignored");
}
ok("edge cases: no subjects and no points give a sprout in full leaf on the trunk's tip, the first points give the first bough, wild numbers stay finite and leaf density within 0 to 1, 48 subjects build, a deleted subject's points stay in the trunk");

// 8. Leaf density (spec 2.2): from the last 7 days; 3 idle days thin a bough to bare twigs; nothing dies; one session brings leaves back.
assert.equal(leafDensity([]), 0);
assert.equal(leafDensity([0, 0, 0, 0, 0, 0, 0]), 0);
assert.equal(leafDensity([60, 60, 0, 0, 0, 0, 0]), 1);
assert.ok(leafDensity([0, 0, 0, 240, 240, 240, 240]) <= 0.1, "3 days away is bare twigs, whatever came before");
assert.ok(leafDensity([0, 0, 0, 240, 0, 0, 0]) > 0, "a studied subject never quite dies");
assert.ok(leafDensity([10, 0, 0, 0, 0, 0, 0]) >= 0.4, "one session brings leaves back");
assert.ok(leafDensity([0, 0, 120, 0, 0, 0, 0]) < leafDensity([0, 120, 0, 0, 0, 0, 0]) && leafDensity([0, 120, 0, 0, 0, 0, 0]) < leafDensity([120, 0, 0, 0, 0, 0, 0]), "each day away thins it");
// The spec's two numbers, each pinned from both sides. Bare twigs come on the third idle day (above), not the second (2 days away is 0.45 today, 3 days 0.08),
// and only the last 7 days count: older study neither keeps a bough alive nor fills its leaves.
assert.ok(leafDensity([0, 0, 120, 0, 0, 0, 0]) > 0.2, "2 days away is thinner, not bare");
// And the curve itself: a full week's leaves are whole on the day of study, three quarters a day later and 0.45 two days later.
assert.deepEqual([leafDensity([120, 0, 0, 0, 0, 0, 0]), leafDensity([0, 120, 0, 0, 0, 0, 0]), leafDensity([0, 0, 120, 0, 0, 0, 0])], [1, 0.75, 0.45], "a full week's leaves after 0, 1 and 2 days away");
assert.equal(leafDensity([0, 0, 0, 0, 0, 0, 0, 240, 240]), 0, "study more than 7 days ago does not count");
assert.ok(leafDensity([0, 0, 0, 0, 0, 0, 240]) > 0, "study 7 days ago still does");
assert.equal(leafDensity([30, 0, 0, 0, 0, 0, 0, 600]), leafDensity([30, 0, 0, 0, 0, 0, 0]), "study more than 7 days ago fills no leaves");
assert.ok(leafDensity([30, 0, 0, 0, 0, 0, 0]) < leafDensity([30, 0, 0, 0, 0, 0, 600]), "study 7 days ago still does");
// More study on any day, on top of any week, never thins.
for (const week of [[0, 0, 0, 0, 0, 0, 0], [0, 45, 0, 0, 30, 0, 0], [0, 0, 0, 0, 0, 60, 0], [20, 0, 0, 90, 0, 0, 0], [0, 0, 50, 0, 0, 0, 10], [200, 200, 200, 200, 200, 200, 200]]) {
  for (let day = 0; day < 7; day++) {
    for (const more of [1, 30, 120, 900]) {
      assert.ok(leafDensity(week.map((m, d) => (d === day ? m + more : m))) >= leafDensity(week), `${more} minutes more on day ${day} of ${week.join(" ")} never thins`);
    }
  }
}
for (let m = 0; m < 400; m += 7) {
  assert.ok(leafDensity([m + 7, 0, 0, 0, 0, 0, 0]) >= leafDensity([m, 0, 0, 0, 0, 0, 0]), "more study never thins");
  const d = leafDensity([m, m / 2, 0, m, NaN, -3, 1e9, 999]);
  assert.ok(d >= 0 && d <= 1);
}
{
  // Leaves are only leaves: density changes no wood.
  const bare = treeShape({ seed: 12, subjects: subjectsOf(DEMO, 0) });
  const full = treeShape({ seed: 12, subjects: subjectsOf(DEMO, 1) });
  assert.deepEqual(bare.limbs.map((l) => l.nodes), full.limbs.map((l) => l.nodes));
  assert.ok(bare.limbs.every((l) => l.pad.density === 0) && full.limbs.every((l) => l.pad.density === 1));
  // Each subject wears its own leaves: where the densities differ from subject to subject, every limb has its own subject's, unchanged, down to the last twig.
  const leaves = [0, 0.25, 0.5, 1];
  const mixed = treeShape({ seed: 12, subjects: DEMO.map((points, i) => ({ key: `s${i}`, points, leaf: leaves[i] })) });
  for (const limb of mixed.limbs) assert.equal(limb.pad.density, leaves[limb.subject], `a limb of subject ${limb.subject} has that subject's leaf density`);
}
ok("leaf density: 0 to 1 from 7 days and no more, 1, 0.75 and 0.45 after 0, 1 and 2 days away, bare twigs after 3 idle days, never dead once studied, back after one session, more study never thins, never changes the wood, each subject's limbs wear its own");

// 9. Newest growth (spec 2.2: the newest growth flashes once): only where the studied subject grew, and only its leading limb and any new ones.
{
  /** What newestGrowth has to name, worked out the long way: every limb that is new, and for each subject the limb that was there before and gained the most. */
  const expected = (before: TreeShape, after: TreeShape): number[] => {
    const was = byId(before);
    const ids = after.limbs.filter((l) => !was.has(l.id)).map((l) => l.id);
    for (const subject of new Set(after.limbs.map((l) => l.subject))) {
      const gains = after.limbs.filter((l) => l.subject === subject && was.has(l.id)).map((l) => ({ id: l.id, gain: l.len - (was.get(l.id)?.len ?? 0) }));
      const lead = gains.filter((g) => g.gain > 1e-9).sort((a, b) => b.gain - a.gain)[0];
      if (lead) ids.push(lead.id);
    }
    return ids.sort((a, b) => a - b);
  };
  const named = (before: TreeShape, after: TreeShape): number[] => [...newestGrowth(before, after)].sort((a, b) => a - b);
  // "The limb that gained the most" is only tested where that is not simply the first limb that grew (the bough itself) or the last (its youngest fork),
  // so the seeds have to hold trees of both sorts.
  let notFirst = 0;
  let notLast = 0;
  for (const seed of SEEDS) {
    const before = treeShape({ seed, subjects: subjectsOf(DEMO) });
    assert.equal(newestGrowth(before, before).size, 0, "no growth, nothing new");
    const after = treeShape({ seed, subjects: subjectsOf([900, 720, 420 + 30, 260]) });
    const newest = newestGrowth(before, after);
    const was = byId(before);
    const fresh = after.limbs.filter((l) => !was.has(l.id));
    assert.ok(newest.size >= 1 && newest.size <= 1 + fresh.length, "one leading limb, and the new ones");
    for (const limb of after.limbs) if (newest.has(limb.id)) assert.equal(limb.subject, 2, "growth is named only in the subject that was studied");
    assert.deepEqual(named(before, after), expected(before, after), "the limb named is the one that gained the most, with every new limb");
    const grew = after.limbs.filter((l) => l.len - (was.get(l.id)?.len ?? l.len) > 1e-9);
    const lead = after.limbs.find((l) => newest.has(l.id) && was.has(l.id));
    if (lead !== grew[0]) notFirst++;
    if (lead !== grew[grew.length - 1]) notLast++;
    // Two subjects studied between glints: each has a leading limb of its own.
    const both = treeShape({ seed, subjects: subjectsOf([900 + 30, 720, 420 + 30, 260]) });
    assert.deepEqual(named(before, both), expected(before, both));
    const leads = both.limbs.filter((l) => newestGrowth(before, both).has(l.id) && was.has(l.id));
    assert.deepEqual(leads.map((l) => l.subject), [0, 2], "each subject that grew has one leading limb");
    // A long session: new limbs, and still one lead a subject.
    const long = treeShape({ seed, subjects: subjectsOf([900, 720, 420 + 1500, 260]) });
    assert.deepEqual(named(before, long), expected(before, long));
    assert.ok(long.limbs.length > before.limbs.length, "a long session grows new limbs");
    assert.equal(newestGrowth(undefined, after).size, after.limbs.length, "with nothing before, everything is new");
  }
  assert.ok(notFirst >= 2 && notLast >= 2, `of ${SEEDS.length} trees the leading limb is not the first that grew in ${notFirst} and not the last in ${notLast}`);
  // A single point is growth too, however old the subject: a tick of a live session always has a limb to glint, though a bough of 1000 hours gains under a millionth of a unit by it.
  for (const p of [60, 300, 900, 5000, 20_000, 60_000]) {
    const at = (x: number): TreeShape => treeShape({ seed: 12, subjects: subjectsOf([900, 720, x, 260]) });
    assert.ok(newestGrowth(at(p), at(p + 1)).size >= 1, `point ${p + 1} of a subject names no limb`);
    assert.deepEqual(named(at(p), at(p + 1)), expected(at(p), at(p + 1)), `point ${p + 1} of a subject names the limb that gained the most`);
  }
  ok(`newest growth: none without points, only in the studied subject, the limb that gained the most (not the first that grew in ${notFirst} of ${SEEDS.length} trees, not the last in ${notLast}) and any new limbs, one lead for each subject that grew, and a limb for a single point at any age`);
}

// 10. The mesh builder: the same shape gives the same mesh, every value is finite, each bough takes its own subject's colour, the newest growth is marked where it grew, and the cost is bounded.
const COLORS = ["#A63A2B", "#2F4A8A", "#1F6B52", "#855510"];
const digest = (m: Mesh): string => {
  const h = createHash("sha256");
  for (const part of [m.pos, m.from, m.via, m.nrm, m.birth, m.span, m.ao, m.sway, m.gust, m.tone, m.kind, m.index, m.dots]) h.update(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
  return h.digest("hex");
};
/** The digest above is the island's pin (section 11) and leaves the colour ramps out, so it must stay as it is. A tree's colours and glint marks are part of what it shows, so the tree has a digest that covers them too. */
const treeDigest = (m: Mesh): string => {
  const h = createHash("sha256").update(digest(m));
  for (const part of [m.ramp, m.dotRamp, m.fresh ?? new Uint8Array(0)]) h.update(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
  return h.digest("hex");
};
/** Whether a count the mesh builder gives is within 5% of what it was where the limit was set. The counts are deterministic, so this is room for a small change of the look,
 *  not for chance; a missing, doubled or thinned part moves a count by far more. */
const near = (count: number, set: number): boolean => Math.abs(count - set) <= 0.05 * set;
const vertexAt = (m: Mesh, i: number): number[] => [m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]];
/** How many of a mesh's vertices are leaves: the blades of every pad and the core behind them, which are lit as one mass. Twigs and limbs are wood. */
const leafVerts = (m: Mesh): number => {
  let n = 0;
  for (let i = 0; i < m.verts; i++) if (m.kind[i] === BUSH) n++;
  return n;
};
/**
 * How many leaf vertices buildTree draws for a shape, worked out the long way. A pad of radius r and density d asks for 64 r * r * d^1.5 leaves. While the pads ask for
 * no more than LEAF_BUDGET in all, every leaf is drawn. Past it the budget is shared evenly among the subjects that have a bough, and a subject whose pads ask for more
 * than its part draws the same share of every one of its pads. A leaf is 15 vertices, and a pad whose core (half its radius, times d^1.5) passes 0.12 has a core of 48 behind its leaves.
 * A sprout's tuft is left out. The count is exact, so a pad that loses a leaf to rounding, or a budget counted on anything but the leaves drawn, shows.
 */
const leafModel = (shape: TreeShape): { asked: number; verts: number } => {
  const ask = (l: Limb, share: number): number => Math.round(64 * l.pad.r * l.pad.r * l.pad.density ** 1.5 * share);
  const asked = shape.limbs.reduce((sum, l) => sum + ask(l, 1), 0);
  const bySubject = new Map<number, number>();
  for (const l of shape.limbs) bySubject.set(l.subject, (bySubject.get(l.subject) ?? 0) + ask(l, 1));
  const each = LEAF_BUDGET / Math.max(1, bySubject.size);
  const share = (l: Limb): number => (asked <= LEAF_BUDGET ? 1 : Math.min(1, each / Math.max(1, bySubject.get(l.subject) ?? 1)));
  return { asked, verts: shape.limbs.reduce((sum, l) => sum + 15 * ask(l, share(l)) + (0.5 * l.pad.r * l.pad.density ** 1.5 > 0.12 ? 48 : 0), 0) };
};
/** The triangles that are another colour in one mesh than in the other. Both are of one shape. */
const repainted = (a: Mesh, b: Mesh): Set<number> => {
  const changed = new Set<number>();
  for (let t = 0; t < a.tris; t++) if (a.ramp[t] !== b.ramp[t]) changed.add(t);
  return changed;
};
/** How many glinting vertices of a mesh lie within a distance of a point. */
const glintNear = (m: Mesh, c: number[], within: number): number => {
  let n = 0;
  for (let i = 0; i < m.verts; i++) if (m.fresh?.[i] && dist(vertexAt(m, i), c) < within) n++;
  return n;
};
/**
 * The mesh of a shape's trunk and those of its limbs that are asked for, in the shape's order: all of them, one subject's crown, or none. A sprout's tuft is left out,
 * so the mesh is the trunk's vertices and then each limb's in turn, and how many vertices a part has can be told by building with it and without.
 */
const meshOf = (shape: TreeShape, keep: (limb: Limb) => boolean, colors: readonly string[] = COLORS): Mesh =>
  buildTree({ ...shape, limbs: shape.limbs.filter(keep), sprout: undefined }, colors, 12);
/**
 * The glinting vertices of a mesh: how many, how many of them are leaves, how far the furthest is past the pad of the nearest of these limbs (measured from that limb's tip),
 * and how far the furthest glinting wood is from the nearest of their tips.
 */
const glintOf = (m: Mesh, limbs: Limb[]): { count: number; leaves: number; past: number; wood: number } => {
  const found = { count: 0, leaves: 0, past: 0, wood: 0 };
  for (let i = 0; i < m.verts; i++) {
    if (!m.fresh?.[i]) continue;
    found.count++;
    const p = vertexAt(m, i);
    found.past = Math.max(found.past, Math.min(...limbs.map((l) => dist(p, l.nodes[l.nodes.length - 1].p) - l.pad.r)));
    if (m.kind[i] !== SOLID) found.leaves++;
    else found.wood = Math.max(found.wood, Math.min(...limbs.map((l) => dist(p, l.nodes[l.nodes.length - 1].p))));
  }
  return found;
};
{
  const shape = treeShape({ seed: 12, subjects: subjectsOf(DEMO, 0.9) });
  const mesh = buildTree(shape, COLORS, 12);
  assert.equal(treeDigest(mesh), treeDigest(buildTree(shape, COLORS, 12)), "the same shape and colours give the same mesh");
  for (const part of [mesh.pos, mesh.from, mesh.via, mesh.nrm, mesh.birth, mesh.span, mesh.ao, mesh.sway, mesh.tone, mesh.ball]) for (const v of part) assert.ok(Number.isFinite(v), "every mesh value is finite");
  assert.ok(near(mesh.verts, 16_884), `the placeholder tree is ${mesh.verts} vertices`);
  assert.equal(mesh.fresh, undefined, "nothing glints on a tree that has not just grown");
  assert.ok(Math.abs(mesh.top - shape.top) < 0.8, `the shape's top is about the mesh's (${(mesh.top - shape.top).toFixed(2)} under it)`);
  assert.notEqual(digest(buildTree(shape, COLORS, 13)), digest(mesh), "the trunk's bark follows the garden's seed");

  // Growing in and swaying (spec 2.9: leaves sway; 3.4: the garden grows in on opening). The trunk's vertices come first in the mesh. Of those after them, none is there before
  // the first bough starts, no leaf before the first pad, and the last arrives just after the last pad (0.049 after, measured: a pad's leaves come out over 0.05 of the intro).
  // And none stands still in the wind.
  const trunk = meshOf(shape, () => false);
  assert.equal(shape.sprout, undefined, "the placeholder tree has outgrown its tuft, so its mesh is its trunk and its limbs");
  {
    const firstLimb = Math.min(...shape.limbs.map((l) => l.nodes[0].birth));
    const firstPad = Math.min(...shape.limbs.map((l) => l.pad.birth));
    const lastPad = Math.max(...shape.limbs.map((l) => l.pad.birth));
    let early = Infinity;
    let earlyLeaf = Infinity;
    let late = 0;
    let still = 0;
    for (let i = trunk.verts; i < mesh.verts; i++) {
      early = Math.min(early, mesh.birth[i]);
      late = Math.max(late, mesh.birth[i]);
      if (mesh.kind[i] !== SOLID) earlyLeaf = Math.min(earlyLeaf, mesh.birth[i]);
      if (mesh.sway[i] === 0) still++;
    }
    assert.ok(early >= firstLimb - 1e-6, `a limb's vertex grows in at ${early.toFixed(3)}, before the first bough starts at ${firstLimb.toFixed(3)}`);
    assert.ok(earlyLeaf >= firstPad - 1e-6, `a leaf grows in at ${earlyLeaf.toFixed(3)}, before the first pad at ${firstPad.toFixed(3)}`);
    assert.ok(late >= lastPad && late <= lastPad + 0.06, `the last vertex grows in at ${late.toFixed(3)}, and the last pad at ${lastPad.toFixed(3)}`);
    assert.equal(still, 0, "every vertex of a limb and its leaves sways");
  }

  // Colour (spec 2.2: a branch has its subject's colour). Changing one subject's colour must repaint that subject's limbs and nothing else:
  // every triangle that changes lies on the subject's own wood or leaves, and between them the subjects account for every triangle but the trunk's.
  let painted = 0;
  let stray = 0;
  for (let s = 0; s < COLORS.length; s++) {
    const other = buildTree(shape, COLORS.map((c, i) => (i === s ? "#7A2F8A" : c)), 12);
    assert.equal(digest(other), digest(mesh), "a colour moves nothing");
    assert.notEqual(treeDigest(other), treeDigest(mesh), `the mesh shows subject ${s}'s colour`);
    const own = shape.limbs.filter((l) => l.subject === s);
    // How far a vertex is outside the subject's own limbs: past the nearest node's radius or the nearest pad's. Worked out once a vertex.
    const outside = new Float32Array(mesh.verts).fill(-1);
    let changed = 0;
    for (let t = 0; t < mesh.tris; t++) {
      if (other.ramp[t] === mesh.ramp[t]) continue;
      changed++;
      for (let corner = 0; corner < 3; corner++) {
        const v = mesh.index[t * 3 + corner];
        if (outside[v] < 0) {
          const p = vertexAt(mesh, v);
          let off = Infinity;
          for (const l of own) {
            off = Math.min(off, dist(p, l.pad.c) - l.pad.r);
            for (const n of l.nodes) off = Math.min(off, dist(p, n.p) - n.r);
          }
          outside[v] = Math.max(0, off);
        }
        stray = Math.max(stray, outside[v]);
      }
    }
    assert.ok(changed > 0, `subject ${s}'s colour is used`);
    // A leaf stands at most 0.53 past its pad's radius in this tree, so 0.9 is a triangle on some other subject's limb.
    assert.ok(stray < 0.9, `subject ${s}'s colour is only on its own limbs (a triangle ${stray.toFixed(2)} away took it)`);
    painted += changed;
  }
  assert.equal(painted + trunk.tris, mesh.tris, "every triangle of a limb takes its own subject's colour, and the trunk takes none");
  // The same holds past the fourth subject and with fewer colours than subjects: a subject's colour is its own place's in the list, and a subject with none is grey, not in another's colour.
  {
    const six = treeShape({ seed: 12, subjects: subjectsOf([150, 150, 150, 150, 150, 150]) });
    const sixColors = [...COLORS, "#7A2F8A", "#208A8A"];
    const white = (colors: string[], s: number): string[] => colors.map((c, i) => (i === s ? "#FFFFFF" : c));
    const all = meshOf(six, () => true, sixColors);
    const first = repainted(all, meshOf(six, () => true, white(sixColors, 0)));
    const fifth = repainted(all, meshOf(six, () => true, white(sixColors, 4)));
    assert.ok(first.size > 0 && fifth.size > 0 && [...fifth].every((t) => !first.has(t)), "the fifth subject's colour and the first's are on different triangles");
    assert.deepEqual(repainted(meshOf(six, () => true), meshOf(six, () => true, white(COLORS, 0))), first, "with four colours for six subjects, the first colour is still on the first subject's limbs alone");
  }

  // The glint (spec 2.2: the newest growth flashes once). A limb named as grown glints at its tip and nowhere else: the last stretch of its wood and its pad of leaves.
  // Worst measured: a glinting leaf 0.60 past the pad's radius from the tip, and glinting wood 0.61 from the tip, where the mesh marks the last FRESH_TIP (0.6) of the limb's wood.
  // The limits (0.9 past a pad, 0.7 of wood) are numbers of their own and not FRESH_TIP and a margin, so a wider glint is a change the gate sees: a glint a quarter longer reaches 0.76.
  const grown = treeShape({ seed: 12, subjects: subjectsOf([900, 720, 420 + 30, 260], 0.9) });
  let reach = 0;
  let woodReach = 0;
  for (const bough of boughs(grown)) {
    const lit = buildTree(grown, COLORS, 12, new Set([bough.id]));
    const glint = glintOf(lit, [bough]);
    reach = Math.max(reach, glint.past);
    assert.ok(glint.count > 0 && glint.past < 0.9, `only the tip of subject ${bough.subject}'s bough glints (a vertex ${glint.past.toFixed(2)} past its pad does)`);
    woodReach = Math.max(woodReach, glint.wood);
    assert.ok(glint.wood < 0.7, `only the last stretch of subject ${bough.subject}'s bough glints (wood ${glint.wood.toFixed(2)} from its tip does)`);
    assert.ok(glint.leaves > 0 && glint.leaves < glint.count, `leaves and wood both glint (${glint.leaves} of ${glint.count} vertices are leaves)`);
    // The wood just under the tip, well clear of the pad's own twigs and inside the last FRESH_TIP of the limb: the ring of the node a step or two back from the tip glints.
    const under = bough.nodes.find((n) => n.s >= bough.len - FRESH_TIP + 0.1 && n.s <= bough.len - 0.25);
    assert.ok(under, "a bough has a node a step or two back from its tip");
    let ring = 0;
    for (let i = 0; i < lit.verts; i++) if (lit.fresh?.[i] && dist(vertexAt(lit, i), under.p) < under.r + 1e-3) ring++;
    assert.ok(ring >= 4, `the wood under the tip of subject ${bough.subject}'s bough glints (${ring} vertices of its ring)`);
  }
  const newest = newestGrowth(shape, grown);
  const marked = buildTree(grown, COLORS, 12, newest);
  const glint = glintOf(marked, grown.limbs.filter((l) => newest.has(l.id)));
  const glints = glint.count;
  assert.ok(glints > 0 && glints < marked.verts * 0.06, `the newest growth is a small part of the tree (${glints} of ${marked.verts} vertices)`);
  woodReach = Math.max(woodReach, glint.wood);
  assert.ok(glint.past < 0.9 && glint.wood < 0.7 && glint.leaves > 0 && glint.leaves < glints, `the glint is at the tips of the limbs that grew (a vertex ${glint.past.toFixed(2)} past their pads glints, and wood ${glint.wood.toFixed(2)} from their tips)`);
  assert.notEqual(treeDigest(marked), treeDigest(buildTree(grown, COLORS, 12)));
  // After a long session several limbs are named at once, new ones among them, and every one of them glints at its own tip.
  {
    const long = treeShape({ seed: 12, subjects: subjectsOf([900, 720, 420 + 1500, 260], 0.9) });
    const named = newestGrowth(shape, long);
    assert.ok(named.size >= 4, `a long session names ${named.size} limbs`);
    const lit = buildTree(long, COLORS, 12, named);
    for (const limb of long.limbs) if (named.has(limb.id)) assert.ok(glintNear(lit, limb.pad.c, limb.pad.r + 0.6) > 0, "a limb named after a long session does not glint");
  }
  // A fork glints as a bough does, and bare twigs as leaves do. On a tree with no leaves, a fork named as grown glints on the ring of wood a step or two under its tip (10 vertices, measured)
  // and on the twigs that fan out from its pad's centre (25).
  {
    const bare = treeShape({ seed: 12, subjects: subjectsOf(DEMO, 0) });
    const fork = bare.limbs.find((l) => l.depth === 1 && l.len > 1.2);
    assert.ok(fork, "the placeholder tree has a fork over 1.2 long");
    const under = fork.nodes.find((n) => n.s >= fork.len - FRESH_TIP + 0.1 && n.s <= fork.len - 0.25);
    assert.ok(under, "a fork has a node a step or two back from its tip");
    const lit = buildTree(bare, COLORS, 12, new Set([fork.id]));
    const ring = glintNear(lit, under.p, under.r + 1e-3);
    const twigs = glintNear(lit, fork.pad.c, 0.04);
    assert.ok(ring >= 4, `the wood under a fork's tip glints (${ring} vertices of its ring)`);
    assert.ok(twigs >= 10, `the twigs of a bare pad glint (${twigs} vertices at the pad's centre)`);
  }
  // A newborn limb's leaves keep to its pad, which is small: as each of a bough's first forks is born, nothing of it glints further from its pad's centre
  // than the pad's radius and 0.5 (0.35 at most, measured, where leaves spread for a full-size pad would stand 0.89 out).
  {
    let newborn = 0;
    let spread = 0;
    let before = treeShape({ seed: 12, subjects: subjectsOf([1]) });
    for (let p = 2; p <= 300; p++) {
      const after = treeShape({ seed: 12, subjects: subjectsOf([p]) });
      const was = byId(before);
      for (const limb of after.limbs) {
        if (was.has(limb.id)) continue;
        newborn++;
        const lit = buildTree(after, COLORS, 12, new Set([limb.id]));
        assert.ok(lit.fresh, "a newborn limb glints");
        for (let i = 0; i < lit.verts; i++) if (lit.fresh[i]) spread = Math.max(spread, dist(vertexAt(lit, i), limb.pad.c) - limb.pad.r);
      }
      before = after;
    }
    assert.ok(newborn >= 4, `${newborn} limbs are born in a bough's first 300 points`);
    assert.ok(spread < 0.5, `a newborn limb's leaves reach ${spread.toFixed(2)} past its pad`);
  }
  // A bare tree keeps its twigs and loses its leaves, every one. A sprout is a short trunk and a tuft in leaf. Where these limits were set: 4,539 vertices bare, 284 for the sprout, 198 of them leaves.
  const bare = buildTree(treeShape({ seed: 12, subjects: subjectsOf(DEMO, 0) }), COLORS, 12);
  assert.ok(near(bare.verts, 4539) && leafVerts(bare) === 0, `a bare tree is twigs and no leaves (${bare.verts} vertices, ${leafVerts(bare)} of them leaves)`);
  const sprout = buildTree(treeShape({ seed: 12, subjects: [] }), [], 12);
  assert.ok(near(sprout.verts, 284) && Number.isFinite(sprout.ball[3]), `a sprout is ${sprout.verts} vertices`);
  assert.ok(near(leafVerts(sprout), 198), `a sprout's tuft is in leaf (${leafVerts(sprout)} leaf vertices)`);

  // The leaf budget (leafModel above). Under the budget nothing is thinned: the placeholder tree in full leaf draws every leaf its pads ask for, 14,250 leaf vertices for 870 leaves,
  // and each subject's crown has as many as it has standing alone.
  const full = treeShape({ seed: 12, subjects: subjectsOf(DEMO) });
  const wanted = leafModel(full);
  const drawn = leafVerts(buildTree(full, COLORS, 12));
  assert.ok(wanted.asked < LEAF_BUDGET, `the placeholder tree's ${wanted.asked} leaves are under the budget of ${LEAF_BUDGET}`);
  assert.equal(drawn, wanted.verts, `the placeholder tree has every leaf its pads ask for, and a core for each pad big enough (${drawn} leaf vertices for ${wanted.asked} leaves)`);
  assert.equal(drawn, DEMO.reduce((sum, _, s) => sum + leafVerts(meshOf(full, (l) => l.subject === s)), 0), "under the budget, a crown has the leaves it has standing alone");
  // Under the budget nothing is thinned however unevenly the study is spread: 12 subjects at 100 hours and 8 at half an hour ask for less than the budget,
  // though each heavy crown asks for more than an even 20th of it, and every crown has what it has standing alone.
  {
    const unevenPoints = [...Array.from({ length: 12 }, () => 6000), ...Array.from({ length: 8 }, () => 30)];
    const uneven = treeShape({ seed: 3, subjects: subjectsOf(unevenPoints) });
    const model = leafModel(uneven);
    const heavy = uneven.limbs.filter((l) => l.subject === 0).reduce((sum, l) => sum + Math.round(64 * l.pad.r * l.pad.r * l.pad.density ** 1.5), 0);
    assert.ok(model.asked < LEAF_BUDGET && heavy > LEAF_BUDGET / 20, `the uneven tree asks for ${model.asked} leaves in all, its heavy crowns ${heavy} each, over an even share`);
    const colors20 = Array.from({ length: 20 }, (_, i) => COLORS[i % COLORS.length]);
    const whole = leafVerts(buildTree(uneven, colors20, 3));
    assert.equal(whole, model.verts, "the uneven tree draws every leaf its pads ask for");
    assert.equal(whole, unevenPoints.reduce((sum, _, s) => sum + leafVerts(meshOf(uneven, (l) => l.subject === s, colors20)), 0), "under the budget, an uneven tree's crowns have the leaves they have standing alone");
  }
  // Past the budget each crown keeps at most an even share, so the whole tree draws the budget at most. 24 subjects at 1000 hours each
  // ask for half as many leaves again as the budget (10,719); where this was set the tree drew 119,841 leaf vertices in 172,747.
  const hugeShape = treeShape({ seed: 12, subjects: subjectsOf(Array.from({ length: 24 }, () => 60_000)) });
  const huge = buildTree(hugeShape, COLORS, 12);
  const hugeModel = leafModel(hugeShape);
  assert.ok(hugeModel.asked > 1.3 * LEAF_BUDGET, `24 subjects at 1000 hours each ask for ${hugeModel.asked} leaves, well over the budget`);
  assert.equal(leafVerts(huge), hugeModel.verts, `a tree past the leaf budget of ${LEAF_BUDGET} thins each crown to its share (${leafVerts(huge)} leaf vertices)`);
  assert.ok(leafVerts(huge) <= 15 * (LEAF_BUDGET + hugeShape.limbs.length) + 48 * hugeShape.limbs.length, `a tree past the budget draws the budget at most, give or take a leaf a pad (${leafVerts(huge)} leaf vertices)`);
  assert.ok(near(huge.verts, 172_747), `24 subjects at 1000 hours each are ${huge.verts} vertices`);
  for (const v of huge.pos) assert.ok(Number.isFinite(v));
  // The budget counts the leaves a pad draws at its density, not the leaves it would carry in full leaf. The same tree at 0.4 leaf asks for 2,712 leaves, under the budget,
  // so none is thinned, though in full leaf it would be over.
  const sparseShape = treeShape({ seed: 12, subjects: subjectsOf(Array.from({ length: 24 }, () => 60_000), 0.4) });
  const sparse = leafModel(sparseShape);
  assert.ok(sparse.asked < LEAF_BUDGET, `24 subjects at 1000 hours each at 0.4 leaf ask for ${sparse.asked} leaves, under the budget`);
  assert.equal(leafVerts(buildTree(sparseShape, COLORS, 12)), sparse.verts, "a tree whose leaves at their density are under the budget is not thinned");

  // The mesh grows as quietly as the shape does. Each limb draws its look from a stream of its own, so new limbs in one subject change nothing in the mesh of the subjects after it:
  // here subject 1 gains 8 limbs under a full-grown trunk, and every vertex of subjects 2 and 3, which come last in the mesh, is where it was, as bright and as early.
  {
    const old = treeShape({ seed: 12, subjects: subjectsOf([100, 300, 100, 100]), total: 20_000 });
    const older = treeShape({ seed: 12, subjects: subjectsOf([100, 9000, 100, 100]), total: 20_000 });
    assert.ok(older.limbs.length >= old.limbs.length + 4, "the subject that was studied gained limbs");
    const tail = meshOf(old, (l) => l.subject >= 2).verts - meshOf(old, () => false).verts;
    assert.ok(tail > 1000, `subjects 2 and 3 are ${tail} vertices`);
    const a = meshOf(old, () => true);
    const b = meshOf(older, () => true);
    assert.deepEqual(b.pos.slice(-3 * tail), a.pos.slice(-3 * tail), "new limbs in one subject move no vertex of the subjects after it");
    assert.deepEqual(b.tone.slice(-tail), a.tone.slice(-tail), "new limbs in one subject change no tone of the subjects after it");
    assert.deepEqual(b.birth.slice(-tail), a.birth.slice(-tail));
    // And a bough's bark keeps its tones while the bough thickens and its tube gains sides, so the tree does not shimmer as it grows. The bough's first ring follows the trunk's vertices.
    const at = (p: number): TreeShape => treeShape({ seed: 12, subjects: subjectsOf([p, 100, 100, 100]), total: 20_000 });
    const slim = at(400);
    const stout = at(900);
    const first = meshOf(slim, () => false).verts;
    /** Sides of a bough's tube: the vertices from the bough's first on that stand on the ring of its foot. */
    const sides = (m: Mesh, shape: TreeShape): number => {
      const foot = boughs(shape)[0].nodes[0];
      let n = 0;
      while (Math.abs(dist(vertexAt(m, first + n), foot.p) - foot.r) < 1e-4) n++;
      return n;
    };
    const slimMesh = meshOf(slim, () => true);
    const stoutMesh = meshOf(stout, () => true);
    assert.ok(sides(slimMesh, slim) >= 4 && sides(stoutMesh, stout) > sides(slimMesh, slim), `a bough that thickens gains sides (${sides(slimMesh, slim)}, then ${sides(stoutMesh, stout)})`);
    assert.equal(stoutMesh.tone[first], slimMesh.tone[first], "a bough's bark keeps its tones as the bough thickens");
  }
  ok(
    `mesh: deterministic, finite, ${mesh.verts} vertices for the placeholder tree, limbs and leaves grow in with their limb and sway, each subject's colour on its own limbs alone (${painted} triangles, none more than ${stray.toFixed(2)} off them), ` +
      `${glints} glint on new growth, wood and leaves, none more than ${Math.max(reach, glint.past).toFixed(2)} past its limb's pad and no wood more than ${woodReach.toFixed(2)} from its tip, ${bare.verts} bare, a sprout ${sprout.verts}, ` +
      `every leaf counted, ${leafVerts(huge)} leaf vertices in ${huge.verts} at 24 subjects of 1000 hours (budget ${LEAF_BUDGET} leaves, counted at the leaves' density), study in one subject leaves the others' mesh alone`,
  );
}

// 11. The island under the tree is the same in every garden, and it is pinned. A change to this hash reshapes it, so it has to be meant.
// Re-pinned in P4 (spec 7.E): the eleven placeholder flowers are still built, so the stream and the specks after them stay where they were, but their geometry is
// thrown away, since base plants take their place. Against the old pin, the island's 3,936 vertices and the 70 specks are identical in every field; only the
// specks' dot indices moved down by the 9,612 flower vertices that went. "flowers" now adds no geometry. Then the island's grass inside 4.7 was halved in
// length, so a common base plant's head stands clear of it (the stream draws the same numbers, so the specks did not move).
const ISLAND = "4ed420390b5746f2b63b62544f6f8b8f5f0f886b0068421fa9c4b54302a06f46";
assert.equal(digest(buildMesh([{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }])), ISLAND, "the island and its specks are as pinned");
assert.equal(buildMesh([{ kind: "flowers" }]).verts, 0, "the placeholder flowers draw nothing");
ok("the island and its specks are pinned, and the placeholder flowers draw nothing");

// 12. The tree of a seed is pinned too. Once a garden's seed is stored (P2), a change here reshapes a user's tree, so it has to be meant.
const shapeDigest = (shape: TreeShape): string => createHash("sha256").update(JSON.stringify(shape, (_, v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v))).digest("hex").slice(0, 16);
const PINNED: [seed: number, shape: string][] = [
  [12, "6822421eb0ecb3c6"],
  [12345, "c163e6fd5ae6a8a6"],
  [0xdeadbeef, "1d7a2a9f255c06c0"],
];
for (const [seed, pinned] of PINNED) assert.equal(shapeDigest(treeShape({ seed, subjects: subjectsOf(DEMO, 0.9) })), pinned, `the tree of seed ${seed} is as pinned`);
ok(`the tree of a seed is pinned (${PINNED.length} seeds)`);

// 13. Labels: laid out on the grid, off each other, steady under a drifting camera, and the one under the pointer is the one whose row it is on.
{
  const held = new Map<number, Held>();
  const wants = [
    { id: 0, col: 40.2, row: 10.4, cells: 6, weight: 900 },
    { id: 1, col: 41, row: 10.1, cells: 9, weight: 720 },
    { id: 2, col: 2, row: 0, cells: 11, weight: 420 },
    { id: 3, col: 300, row: 10, cells: 5, weight: 260 },
  ];
  const placed = layout(wants, 120, 40, held);
  assert.deepEqual(placed.map((p) => p.id), [0, 1, 2], "a label far outside the grid is left out");
  assert.deepEqual(placed[0], { id: 0, col: 37, row: 10, cells: 6 });
  assert.deepEqual(placed[1], { id: 1, col: 37, row: 9, cells: 9 }, "the lighter of two colliding labels steps aside, to the row above first");
  assert.ok(placed[2].col >= 1 && placed[2].row >= 1, "labels keep a cell clear of the edge");
  // The heavier label has first pick whatever its id and wherever it comes in the list, and of two as heavy as each other the lower id has it.
  const one = (id: number, weight: number, row = 10): { id: number; col: number; row: number; cells: number; weight: number } => ({ id, col: 40, row, cells: 6, weight });
  assert.deepEqual(layout([one(0, 1), one(1, 9)], 120, 40, new Map()).map((p) => [p.id, p.row]), [[1, 10], [0, 9]], "the heavier label keeps its row, whatever its id");
  assert.deepEqual(layout([one(1, 5), one(0, 5)], 120, 40, new Map()).map((p) => [p.id, p.row]), [[0, 10], [1, 9]], "of two labels as heavy as each other the lower id keeps its row");
  // A label goes to the row nearest its place, and one whose row is taken steps aside up to 3 rows, the nearest first and above before below. After that it is left out.
  assert.deepEqual([10.4, 10.6].map((row) => layout([one(0, 1, row)], 120, 40, new Map())[0].row), [10, 11], "a label goes to the nearest row");
  assert.deepEqual(layout(Array.from({ length: 9 }, (_, i) => one(i, 9 - i)), 120, 40, new Map()).map((p) => p.row), [10, 9, 11, 8, 12, 7, 13], "nine labels on one spot fill their row and three each side, nearest first, and two are left out");
  // A label needs its text and a cell each side: one that just fits the grid is placed, and one a cell wider is left out.
  assert.deepEqual(layout([{ id: 0, col: 10, row: 5, cells: 18, weight: 1 }], 20, 10, new Map()), [{ id: 0, col: 1, row: 5, cells: 18 }], "a label as wide as the grid less its edges is placed");
  assert.deepEqual(layout([{ id: 0, col: 10, row: 5, cells: 19, weight: 1 }], 20, 10, new Map()), [], "a label wider than the grid is left out");

  // A plate is the text and one cell each side. Two plates on a row may stand side by side and may not share a cell. Both sides of that line are pinned here,
  // first where a label can step aside and then on a grid with one usable row, where the label that does not fit has to be left out.
  const pairs = layout(
    [
      { id: 0, col: 40, row: 10, cells: 6, weight: 5 },
      { id: 1, col: 48, row: 10, cells: 6, weight: 4 },
      { id: 2, col: 40, row: 20, cells: 6, weight: 3 },
      { id: 3, col: 47, row: 20, cells: 6, weight: 2 },
    ],
    120,
    40,
    new Map(),
  );
  assert.deepEqual(pairs.map((p) => [p.id, p.col, p.row]), [[0, 37, 10], [1, 45, 10], [2, 37, 20], [3, 44, 19]], "plates side by side share a row; plates that would share a cell do not");
  const fits = (col: number): number => layout([{ id: 0, col: 10, row: 1, cells: 6, weight: 2 }, { id: 1, col, row: 1, cells: 4, weight: 1 }], 40, 3, new Map()).length;
  assert.deepEqual([3, 4, 16, 17].map(fits), [2, 1, 1, 2], "on a single row a label fits beside another's plate and is left out where their plates would share a cell");
  // A crowd on a small grid: whatever is placed is on the grid, a cell clear of its edges, and no two plates on a row share a cell. The fixtures above make sure this loop has rows to look at.
  const crowd = layout(Array.from({ length: 20 }, (_, i) => ({ id: i, col: (i * 7) % 28, row: 1 + (i % 4), cells: 4 + (i % 3), weight: 100 - i })), 30, 6, new Map());
  let sameRow = 0;
  for (const [list, cols, rows] of [[placed, 120, 40], [pairs, 120, 40], [crowd, 30, 6]] as const) {
    for (const a of list) {
      assert.ok(a.col >= 1 && a.col + a.cells <= cols - 1 && a.row >= 1 && a.row <= rows - 2, "a plate is on the grid, a cell clear of its edges");
      for (const b of list) {
        if (a === b || a.row !== b.row) continue;
        sameRow++;
        assert.ok(a.col + a.cells + 1 < b.col || b.col + b.cells + 1 < a.col, "plates never touch");
      }
    }
  }
  assert.ok(crowd.length >= 8 && crowd.length < 20, `a crowd places what fits and leaves the rest out (${crowd.length} of 20 placed)`);
  assert.deepEqual(crowd.slice(0, 4).map((p) => p.id), [0, 1, 2, 3], "a crowd keeps its heaviest labels");
  assert.ok(sameRow >= 10, `plates that share a row were compared (${sameRow} times)`);

  // A label over 4 cells outside the grid is gone; one nearer is pinned a cell inside the edge.
  const edge = (col: number, row: number): Placed[] => layout([{ id: 0, col, row, cells: 5, weight: 1 }], 120, 40, new Map());
  assert.deepEqual([edge(-4.5, 10), edge(124.5, 10), edge(60, -4.5), edge(60, 44.5)], [[], [], [], []], "a label over 4 cells outside the grid is left out");
  assert.deepEqual(
    [edge(-3.5, 10), edge(123.5, 10), edge(60, -3.5), edge(60, 43.5)].map((list) => list.map((p) => [p.col, p.row])),
    [[[1, 10]], [[114, 10]], [[58, 1]], [[58, 38]]],
    "a label just outside the grid is pinned to its edge",
  );

  // A drift of half a cell moves nothing, across or down; a drift of a whole cell does.
  const nudged = layout(wants.map((w) => ({ ...w, col: w.col + 0.5 })), 120, 40, held);
  assert.deepEqual(nudged, placed);
  const moved = layout(wants.map((w) => ({ ...w, col: w.col + 1.2 })), 120, 40, held);
  assert.equal(moved[0].col, placed[0].col + 1);
  // The hold is three quarters of a cell: a label keeps its cell through a drift of 0.7 and gives it up at 0.8, across and down alike.
  for (const [dCol, dRow] of [[1, 0], [0, 1]]) {
    const hold = new Map<number, Held>();
    const first = layout([wants[0]], 120, 40, hold);
    assert.deepEqual(layout([{ ...wants[0], col: wants[0].col + 0.7 * dCol, row: wants[0].row + 0.7 * dRow }], 120, 40, hold), first, "a drift of 0.7 of a cell moves nothing");
    assert.deepEqual(layout([{ ...wants[0], col: wants[0].col + 0.8 * dCol, row: wants[0].row + 0.8 * dRow }], 120, 40, hold), [{ ...first[0], col: first[0].col + dCol, row: first[0].row + dRow }], "a drift of 0.8 of a cell moves the label a cell");
  }
  const steady = new Map<number, Held>();
  assert.deepEqual(layout(wants, 120, 40, steady), placed);
  assert.deepEqual(layout(wants.map((w) => ({ ...w, row: w.row + 0.5 })), 120, 40, steady), placed, "half a row of drift moves nothing");
  assert.deepEqual(layout(wants.map((w) => ({ ...w, row: w.row + 3 })), 120, 40, steady).map((p) => p.row), [13, 12, 3], "three rows of drift moves every label three rows");
  // Only labels on show are remembered: one that has gone is forgotten, so it settles afresh when it comes back.
  assert.deepEqual([...steady.keys()].sort(), [0, 1, 2], "a label left out of the grid is not held");
  layout([wants[0]], 120, 40, steady);
  assert.deepEqual([...steady.keys()], [0], "a label that is gone is forgotten");
  // A label too wide for the grid is gone too: if the window narrows under it, it settles afresh when it fits again.
  layout([{ ...wants[0], cells: 119 }], 120, 40, steady);
  assert.deepEqual([...steady.keys()], [], "a label too wide for the grid is not held");
  // The hold follows the label: after it moves, the next drift is measured from where it moved to, not from where it first settled.
  const follow = new Map<number, Held>();
  const walk = [40.2, 41.0, 41.5].map((col) => layout([{ id: 0, col, row: 10, cells: 6, weight: 1 }], 120, 40, follow)[0].col);
  assert.deepEqual(walk, [37, 38, 38], "a label that moved holds its new cell");

  // The pointer: a plate and the rows just above and below it count. Labels 0 and 1 are stacked (rows 10 and 9, both from column 37), so each one's own row is in the other's reach,
  // and there the label whose row it is wins.
  assert.equal(labelAt(placed, 38, 11), 0);
  assert.equal(labelAt(placed, 38, 10), 0);
  assert.equal(labelAt(placed, 38, 9), 1, "on a stacked label's own row the pointer opens that label, not its neighbour");
  assert.equal(labelAt(placed, 38, 8), 1);
  assert.deepEqual([labelAt(placed, 38, 12), labelAt(placed, 38, 7)], [undefined, undefined], "two rows off is off the label");
  assert.deepEqual([35, 36, 43, 44, 46, 47].map((col) => labelAt(placed, col, 10)), [undefined, 0, 0, 1, 1, undefined], "a label reaches to the ends of its plate, and past them the pointer is on its neighbour or on nothing");
  assert.equal(labelAt(placed, 80, 30), undefined);
  // On the row between two labels, neither of which is on it, the heavier one opens.
  const apart: Placed[] = [{ id: 0, col: 37, row: 10, cells: 6 }, { id: 1, col: 37, row: 8, cells: 6 }];
  assert.equal(labelAt(apart, 38, 9), 0, "between two labels the heavier one opens");
  assert.deepEqual([0, 59.9, 60, 599, 600, 6000, NaN].map(hoursText), ["0m", "59m", "1.0h", "9.9h", "10h", "100h", "0m"], "minutes under an hour, tenths of an hour under ten, whole hours after");
  // Hours are cut, never rounded up: nobody is shown an hour they have not yet studied. A negative reads as nothing.
  assert.deepEqual([629, 659.9, 5999, -5, -90].map(hoursText), ["10h", "10h", "99h", "0m", "0m"], "hours are cut and never rounded up, and a negative reads 0m");
  ok(`labels: placed on the grid by weight, off each other (${sameRow} same-row pairs) and the edges, aside up to 3 rows, gone over 4 cells out or too wide, steady under a drift up to 0.75 of a cell, forgotten when gone; the pointer picks a stacked label by its own row; hours read 59m, 9.9h, 100h, cut and never rounded up`);
}

// 14. Speed. A growth tick works out the whole shape (regrow in main.ts), once a minute in a session, and rebuilds the mesh parts it changed (14b). Three costs are measured, each as a median so one slow run cannot fail the gate:
// the shape of a big tree (24 subjects at 100 hours each), the mesh of the placeholder tree (4 subjects, its shape included), and the whole mesh of that big tree, which an old garden pays on opening.
// The first two are cheap. The big mesh is not: 250 to 315 ms where its limit was set, several frames' worth, so its limit is a guard against it getting slower still and not a frame budget.
// The first two limits are three times the most the cost was seen to be on the machine where they were set (1.5 ms and 34 ms), and the big mesh's twice (300 ms): it is the dearest
// and the one an old garden feels, so a build half as slow again is caught. Medians of 3 there were 309 to 314 ms over five runs. So that a slower machine still passes, the limits stretch by how much longer
// that machine takes over a yardstick: a fixed piece of arithmetic that owes nothing to the code under test. They never shrink.
{
  /** Milliseconds the yardstick took where the limits were set. */
  const YARD = 9;
  const yardstick = (): number => {
    const t = performance.now();
    const cells = new Float32Array(4096);
    let x = 0;
    for (let i = 0; i < 1_000_000; i++) {
      x += Math.sqrt(i) * Math.sin(i * 0.001);
      cells[i & 4095] = x;
    }
    assert.ok(Number.isFinite(x + cells[7]));
    return performance.now() - t;
  };
  const subjects = subjectsOf(Array.from({ length: 24 }, () => 6000));
  const yards: number[] = [];
  const times: number[] = [];
  const meshTimes: number[] = [];
  const bigTimes: number[] = [];
  let bigVerts = 0;
  for (let run = 0; run < 9; run++) {
    yards.push(yardstick());
    const t0 = performance.now();
    const shape = treeShape({ seed: run, subjects });
    times.push(performance.now() - t0);
    const t1 = performance.now();
    buildTree(treeShape({ seed: run, subjects: subjectsOf(DEMO) }), COLORS, run);
    meshTimes.push(performance.now() - t1);
    assert.ok(shape.limbs.length > 100);
    // A quarter of a second each, so 3 of these and not 9.
    if (run >= 3) continue;
    const t2 = performance.now();
    bigVerts = buildTree(shape, COLORS, run).verts;
    bigTimes.push(performance.now() - t2);
  }
  const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const slow = Math.max(1, median(yards) / YARD);
  assert.ok(median(times) < 4.5 * slow, `shape of 24 subjects at 100 hours each: median ${median(times).toFixed(2)} ms, over ${(4.5 * slow).toFixed(1)}`);
  assert.ok(median(meshTimes) < 100 * slow, `mesh of the placeholder tree: median ${median(meshTimes).toFixed(1)} ms, over ${(100 * slow).toFixed(0)}`);
  assert.ok(median(bigTimes) < 600 * slow, `mesh of 24 subjects at 100 hours each: median ${median(bigTimes).toFixed(0)} ms, over ${(600 * slow).toFixed(0)}`);
  ok(
    `speed: shape of 24 subjects at 100 hours each in ${median(times).toFixed(2)} ms, mesh of the placeholder tree in ${median(meshTimes).toFixed(1)} ms (medians of 9), ` +
      `mesh of the 24 subjects (${bigVerts} vertices) in ${median(bigTimes).toFixed(0)} ms (median of 3); limits 4.5, 100 and 600 ms times ${slow.toFixed(2)} (yardstick ${median(yards).toFixed(1)} ms)`,
  );
}

// 14b. The tree in parts. The app keeps the tree as a trunk, one mesh a subject and the tuft (TreeMeshes), and rebuilds only the parts a tick changed.
// Laid end to end the parts must be buildTree's one mesh, vertex for vertex, after every kind of change a session makes: a point, a glint, a new subject,
// a reordering, a recolouring, a thinned crown, a new seed. A part kept from the last build when building it afresh would differ is caught here.
// Once the trunk is full grown, a point in one subject must rebuild that subject alone, and do it in a small part of the time a whole build takes.
{
  const ARRAYS = ["pos", "from", "via", "nrm", "birth", "span", "ao", "sway", "gust", "tone", "kind", "ramp", "dotRamp"] as const;
  const bytes = (a: ArrayBufferView): Buffer => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  /** Fails unless the parts, joined, are the whole mesh. */
  const sameAsWhole = (parts: Mesh[], whole: Mesh, what: string): void => {
    assert.equal(parts.reduce((n, m) => n + m.verts, 0), whole.verts, `${what}: the parts hold as many vertices as the whole`);
    assert.equal(parts.reduce((n, m) => n + m.tris, 0), whole.tris, `${what}: the parts hold as many triangles as the whole`);
    for (const m of parts) assert.ok(m.verts > 0 && m.ball.every(Number.isFinite), `${what}: every part has vertices and a ball to cull by`);
    for (const key of ARRAYS) {
      const joined = Buffer.concat(parts.map((m) => bytes(m[key])));
      assert.ok(joined.equals(bytes(whole[key])), `${what}: the parts' ${key} is the whole's`);
    }
    let base = 0;
    const index: number[] = [];
    const dots: number[] = [];
    const fresh: number[] = [];
    for (const m of parts) {
      for (const i of m.index) index.push(i + base);
      for (const i of m.dots) dots.push(i + base);
      for (let i = 0; i < m.verts; i++) fresh.push(m.fresh?.[i] ?? 0);
      base += m.verts;
    }
    assert.ok(bytes(Uint32Array.from(index)).equals(bytes(whole.index)), `${what}: the parts' triangles are the whole's`);
    assert.ok(bytes(Uint32Array.from(dots)).equals(bytes(whole.dots)), `${what}: the parts' dots are the whole's`);
    assert.deepEqual(fresh, Array.from(whole.fresh ?? new Uint8Array(whole.verts)), `${what}: the parts glint where the whole does`);
    assert.equal(Math.max(...parts.map((m) => m.top)), whole.top, `${what}: the parts reach as high as the whole`);
  };
  const colorsOf = (n: number, shift = 0): string[] => Array.from({ length: n }, (_, i) => COLORS[(i + shift) % COLORS.length]);

  // A session on the placeholder tree, its trunk still growing: every step is checked against a whole build.
  let steps = 0;
  {
    const cache = new TreeMeshes();
    let seed = 7;
    // Each subject is a key with its points, leaf and colour; a reorder or a deletion moves keys to new places, as the Subjects panel will.
    let subs = DEMO.map((p, i) => ({ key: `s${i}`, points: p, leaf: 1, color: COLORS[i % COLORS.length] }));
    let before = treeShape({ seed, subjects: subs });
    const check = (what: string, grown?: ReadonlySet<number>): void => {
      const shape = treeShape({ seed, subjects: subs.map(({ key, points, leaf }) => ({ key, points, leaf })) });
      const colors = subs.map((s) => s.color);
      const glint = grown ?? newestGrowth(before, shape);
      sameAsWhole(cache.build(shape, colors, seed, glint), buildTree(shape, colors, seed, glint), what);
      before = shape;
      steps++;
    };
    check("the first build");
    for (let i = 1; i <= 6; i++) {
      subs[0].points += 1;
      check(`a point in the first subject (${i})`);
    }
    check("the same shape again, its glint over", new Set());
    subs[2].points += 40;
    check("forty points in the third subject");
    subs[1].leaf = 0.4;
    check("the second crown thinned");
    subs = subs.map((s, i) => ({ ...s, color: COLORS[(i + 1) % COLORS.length] }));
    check("every subject recoloured");
    subs = [subs[1], subs[0], ...subs.slice(2)];
    check("the first two subjects reordered");
    subs = [subs[0], ...subs.slice(2)];
    check("a subject deleted, the ones after it moving up");
    subs = [...subs, { key: "s9", points: 30, leaf: 1, color: COLORS[1] }];
    check("a new subject begun");
    seed = 8;
    check("another garden's seed");
    // A new garden, where the tuft is a part of its own.
    for (const p of [0, 1, 12, 30]) {
      subs = [{ key: "s0", points: p, leaf: 1, color: COLORS[0] }];
      check(`a new garden at ${p} points`);
    }
  }

  // An old garden, past the leaf budget and with its trunk full grown, where a point in one subject leaves every other subject's mesh as it was.
  const OLD = 6000;
  const oldPoints = Array.from({ length: 24 }, () => OLD);
  const colors = colorsOf(24);
  const cache = new TreeMeshes();
  const oldShape = treeShape({ seed: 3, subjects: subjectsOf(oldPoints) });
  assert.equal(oldShape.height, 10, "the old garden's trunk is full grown");
  const first = cache.build(oldShape, colors, 3);
  assert.equal(cache.rebuilt, 24, "the first build makes every subject's mesh");
  sameAsWhole(first, buildTree(oldShape, colors, 3), "the old garden");
  const studied = 5;
  const later = treeShape({ seed: 3, subjects: subjectsOf(oldPoints.map((p, i) => (i === studied ? p + 1 : p))) });
  const grown = newestGrowth(oldShape, later);
  const next = cache.build(later, colors, 3, grown);
  assert.equal(cache.rebuilt, 1, `a point in one subject of an old garden rebuilds that subject alone (rebuilt ${cache.rebuilt})`);
  assert.equal(next.length, first.length, "the old garden keeps its parts");
  for (let i = 1; i < next.length; i++) {
    if (i === studied + 1) assert.notEqual(next[i], first[i], "the studied subject's mesh is new");
    else assert.equal(next[i], first[i], `subject ${i - 1}'s mesh is the one it had`);
  }
  sameAsWhole(next, buildTree(later, colors, 3, grown), "the old garden a point on");
  cache.build(later, colors, 3, grown);
  assert.equal(cache.rebuilt, 0, "building the same shape again rebuilds nothing");
  // A new subject's first minute: its bough takes a share of the leaf budget, so every crown thins a little and every subject is rebuilt, though no other limb moved.
  const withNew = (p: number): SubjectIn[] => [...subjectsOf(oldPoints.map((q, i) => (i === studied ? q + 1 : q))), { key: "new", points: p, leaf: 1 }];
  const colors25 = colorsOf(25);
  // Adding the subject takes a place on the trunk and moves the boughs, so that build is a whole one. Its first point moves no limb but its own.
  cache.build(treeShape({ seed: 3, subjects: withNew(0) }), colors25, 3);
  const sharing = treeShape({ seed: 3, subjects: withNew(1) });
  const shared = cache.build(sharing, colors25, 3);
  assert.equal(cache.rebuilt, 25, `a new subject's first point thins every crown, so every subject is rebuilt (rebuilt ${cache.rebuilt})`);
  sameAsWhole(shared, buildTree(sharing, colors25, 3), "the old garden with a new subject begun");
  // Another seed names every limb afresh, so nothing kept can be mistaken for it.
  const reseeded = treeShape({ seed: 4, subjects: subjectsOf(oldPoints) });
  sameAsWhole(cache.build(reseeded, colors, 4), buildTree(reseeded, colors, 4), "the old garden under another seed");
  assert.equal(cache.rebuilt, 24, "another seed rebuilds everything");

  // The cost of a tick in the old garden, against a whole build measured in the same run, so the comparison holds on any machine.
  const ticks: number[] = [];
  const wholes: number[] = [];
  const warm = new TreeMeshes();
  let shapeNow = oldShape;
  warm.build(shapeNow, colors, 3);
  for (let run = 0; run < 5; run++) {
    const shapeNext = treeShape({ seed: 3, subjects: subjectsOf(oldPoints.map((p, i) => (i === studied ? p + run + 1 : p))) });
    const t0 = performance.now();
    warm.build(shapeNext, colors, 3, newestGrowth(shapeNow, shapeNext));
    ticks.push(performance.now() - t0);
    shapeNow = shapeNext;
    if (run < 2) {
      const t1 = performance.now();
      buildTree(shapeNext, colors, 3);
      wholes.push(performance.now() - t1);
    }
  }
  const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const tick = median(ticks);
  const whole = Math.min(...wholes);
  assert.ok(tick < whole / 4, `a tick in the old garden takes ${tick.toFixed(1)} ms, over a quarter of a whole build (${whole.toFixed(0)} ms)`);
  ok(
    `the tree in parts: joined, the same vertices as one whole mesh over ${steps} steps of a session (points, glints, a thinned crown, recolouring, reordering, a deletion, ` +
      `a new subject, a new seed, a new garden) and in an old garden, where a new subject thins every crown; there a point rebuilds the studied subject alone, in ${tick.toFixed(1)} ms against ${whole.toFixed(0)} ms for the whole`,
  );
}

// 15. The sprout. A new garden is a sprout with a tuft of leaves. The tuft gives way as the first bough gets going and does not vanish at the first point,
// so the first minutes of study never make the plant smaller: neither its top nor its reach falls while a subject gains its first 200 points, whichever subject of however many it is.
// "Never" holds to a hair and not to the last digit, and the hair is stated here, because on about one seed in six the tree does give a little back:
// the reach, when a twig that has reached its cap rides up a leaning trunk and the lean carries its leaves back toward the foot (0.00036 a point at most and 0.0064 in all, over 102 seeds),
// and the top, once, when the tuft shrinks a shade faster than the trunk under it rises (0.0002, seed 94). The three pinned seeds give nothing back, so seeds 88 and 94, the worst found,
// are walked too: a limit that only lucky seeds meet is no limit. No single point may take more than HAIR from the top or the reach, the top may never stand more than HAIR under the most
// it has been, and the reach, whose small dips can follow one another, never more than SAG.
// HAIR is 0.001 of a unit, a few times the worst dip, and that is no loss to the look: the top is only read by the camera's framing and the reach only by the growth table below,
// so a dip of a few ten-thousandths of a unit cannot be seen, while a tuft or a bough that went missing for a point would take tenths. SAG is 0.01, half as much again as the reach's worst.
// The dips are not asked for: a change that took them away would pass. What is asked is that the walk saw the tuft come and go on every seed.
// The five seeds above walk every subject of 1, 2, 4, 12 and 30. Twenty more seeds walk every subject of 1 and of 4, which is cheap and keeps the rule from resting on a few seeds.
// A loop this hot is a function of its own, as section 4's is: left in the script's top level it runs several times slower.
(() => {
  const HAIR = 0.001;
  const SAG = 0.01;
  const FULL = [...PINNED.map(([pinned]) => pinned), 88, 94];
  const MORE = Array.from({ length: 21 }, (_, i) => i).filter((seed) => !FULL.includes(seed));
  const walks: [seed: number, counts: number[]][] = [...FULL.map((seed): [number, number[]] => [seed, [1, 2, 4, 12, 30]]), ...MORE.map((seed): [number, number[]] => [seed, [1, 4]])];
  let shapes = 0;
  let biggestStep = 0;
  let lastTuft = 0;
  let gone = 0;
  const worst = { topStep: 0, reachStep: 0, topSag: 0, reachSag: 0 };
  for (const [seed, counts] of walks) {
    for (const count of counts) {
      for (let studied = 0; studied < count; studied++) {
        const at = (p: number): TreeShape => treeShape({ seed, subjects: subjectsOf(Array.from({ length: count }, (_, i) => (i === studied ? p : 0))) });
        const who = `subject ${studied} of ${count}, seed ${seed}`;
        let before = at(0);
        let highest = before.top;
        let widest = before.reach;
        assert.ok(before.sprout, "a new garden has its tuft");
        for (let p = 1; p <= 200; p++) {
          const after = at(p);
          const was = before.sprout?.r ?? 0;
          const now = after.sprout?.r ?? 0;
          worst.topStep = Math.max(worst.topStep, before.top - after.top);
          worst.reachStep = Math.max(worst.reachStep, before.reach - after.reach);
          worst.topSag = Math.max(worst.topSag, highest - after.top);
          worst.reachSag = Math.max(worst.reachSag, widest - after.reach);
          must(after.top >= before.top - HAIR, () => `the tree's top fell by ${(before.top - after.top).toFixed(4)} at ${p} points (${who})`);
          must(after.reach >= before.reach - HAIR, () => `the tree's reach fell by ${(before.reach - after.reach).toFixed(4)} at ${p} points (${who})`);
          must(after.top >= highest - HAIR, () => `the tree's top is ${(highest - after.top).toFixed(4)} under the most it has been at ${p} points (${who})`);
          must(after.reach >= widest - SAG, () => `the tree's reach is ${(widest - after.reach).toFixed(4)} under the most it has been at ${p} points (${who})`);
          highest = Math.max(highest, after.top);
          widest = Math.max(widest, after.reach);
          // The tuft shrinks with every point until it is gone, and goes when it is small: its biggest step is its last, 0.032 off a radius that starts at SPROUT_TUFT (0.4).
          must(now < was || was === 0, () => `the tuft did not shrink at ${p} points (${who})`);
          must(was - now < 0.08, () => `the tuft lost ${(was - now).toFixed(3)} of its radius at ${p} points (${who})`);
          biggestStep = Math.max(biggestStep, was - now);
          // The first point leaves the tuft all but whole: it loses 0.0004 of its radius.
          if (p === 1) must(now > 0.999 * was, () => `the first point took the tuft from ${was.toFixed(4)} to ${now.toFixed(4)} (${who})`);
          // Still there while the bough is under 1.3 long (the last tuft seen is on a bough 1.37 long), gone by SPROUT_GONE (1.4).
          if (boughLength(p) < 1.3) must(after.sprout !== undefined, () => `the tuft is gone at ${p} points, with the bough only ${boughLength(p).toFixed(2)} long (${who})`);
          if (boughLength(p) >= SPROUT_GONE) must(after.sprout === undefined, () => `the tuft is still there at ${p} points, with the bough ${boughLength(p).toFixed(2)} long (${who})`);
          if (after.sprout) lastTuft = Math.max(lastTuft, boughLength(p));
          else if (before.sprout) gone++;
          before = after;
          shapes++;
        }
      }
    }
    // The tuft follows the longest bough, however many boughs there are and wherever the longest is.
    const whole = treeShape({ seed, subjects: [] }).sprout;
    const alone = treeShape({ seed, subjects: subjectsOf([30]) }).sprout;
    const among = treeShape({ seed, subjects: subjectsOf([10, 30, 5]) }).sprout;
    assert.ok(whole && alone && among && alone.r < 0.75 * whole.r, "half an hour in, the tuft is well on its way out");
    assert.equal(whole.r, SPROUT_TUFT, "a new garden's tuft is full size");
    assert.ok(Math.abs(alone.r - among.r) < 1e-12, "the tuft is as small as the longest bough makes it");
    // However many young boughs there are, and while it lasts it is in full leaf: it gives way by shrinking, never by thinning.
    const crowd = treeShape({ seed, subjects: subjectsOf([30, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]) }).sprout;
    assert.ok(crowd && Math.abs(crowd.r - alone.r) < 1e-12, "a crowd of young boughs takes nothing more off the tuft");
    assert.ok(alone.density === 1 && among.density === 1 && crowd.density === 1, "the tuft keeps full leaf until it goes");
  }
  // The spec says the tuft is gone about 50 minutes into one subject.
  let goneAt = 0;
  while (treeShape({ seed: 12, subjects: subjectsOf([goneAt]) }).sprout) goneAt++;
  assert.ok(goneAt >= 45 && goneAt <= 55, `the tuft is gone ${goneAt} minutes into one subject, about 50 as the spec says`);
  // The walk is wide enough: over 20 seeds, and every subject walked saw its tuft go, so the rules above looked at the tuft's last points and not only its first.
  const walked = walks.reduce((sum, [, counts]) => sum + counts.reduce((a, b) => a + b, 0), 0);
  assert.ok(walks.length >= 20 && gone === walked && lastTuft >= 1.3, `the walk covers ${walks.length} seeds, and ${gone} of ${walked} subjects walked saw their tuft go`);
  ok(
    `the sprout over ${shapes} single points (1, 2, 4, 12 and 30 subjects on ${FULL.length} seeds and 1 and 4 on ${MORE.length} more, each one studied in turn): top and reach never fall by more than a hair ` +
      `(a point takes ${worst.topStep.toFixed(5)} and ${worst.reachStep.toFixed(5)} at most, limit ${HAIR}; they stand ${worst.topSag.toFixed(4)} and ${worst.reachSag.toFixed(4)} at most under their peaks, limits ${HAIR} and ${SAG}), ` +
      `the tuft shrinks every point (${biggestStep.toFixed(3)} at most), is last seen on a bough ${lastTuft.toFixed(2)} long and is gone by ${SPROUT_GONE}`,
  );
})();

// The growth table: one subject at 40% of the study, three sharing the rest.
console.log("\n   hours  height  girth   boughs (40%, 20%, 20%, 20%)   limbs   wood    top  reach");
for (const hours of [0, 1 / 6, 1, 5, 10, 40, 100, 250, 1000]) {
  const total = hours * 60;
  const shape = treeShape({ seed: 12, subjects: subjectsOf([0.4 * total, 0.2 * total, 0.2 * total, 0.2 * total]) });
  const lens = [0, 1, 2, 3].map((i) => (boughs(shape).find((l) => l.subject === i)?.len ?? 0).toFixed(2).padStart(5)).join(" ");
  console.log(`  ${hours.toFixed(2).padStart(7)}  ${shape.height.toFixed(2).padStart(6)}  ${shape.girth.toFixed(3)}   ${lens}        ${String(shape.limbs.length).padStart(5)}  ${shape.wood.toFixed(1).padStart(6)}  ${shape.top.toFixed(1).padStart(5)}  ${shape.reach.toFixed(1).padStart(5)}`);
}
console.log("\ncheck:tree OK");
