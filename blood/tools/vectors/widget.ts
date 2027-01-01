// Writes pkg/rules/vectors/widget.json: whose growth the widget shows, what it says, and where in the tree it looks.
// Run in blood/: node tools/vectors/widget.ts
process.env.TZ = "UTC";
import { mkdirSync, writeFileSync } from "node:fs";
import * as w from "../../../src/widget/widget-rules.ts";
import { attachShare, treeShape } from "../../../src/render/tree.ts";

// Trees as the picture sees them: the trunk, and every limb's line, as flat numbers x y z s.
const flat = (nodes: readonly { p: readonly number[]; s: number }[]): number[] => nodes.flatMap((n) => [n.p[0], n.p[1], n.p[2], n.s]);
const trees = [[7, [0]], [7, [12]], [7, [900, 400, 0]], [7, [30]], [7, [150]], [7, [150, 60, 20]], [7, [2000, 900, 400]], [7, [9000, 6000, 3000, 1200, 40]], [7, [9000, 6000]]].map(([seed, points]) => {
  const p = points as number[];
  const shape = treeShape({ seed: seed as number, subjects: p.map((v, i) => ({ key: `k${i}`, points: v, leaf: 1 })), total: p.reduce((a, b) => a + b, 0) });
  // Rounded before anything reads it, so the numbers written are the numbers the frames come from.
  const r = (v: number): number => Math.round(v * 1e6) / 1e6;
  const round = (nodes: { p: number[]; s: number }[]): void => nodes.forEach((n) => { n.p = [r(n.p[0]), r(n.p[1]), r(n.p[2])]; n.s = r(n.s); });
  round(shape.trunk as never);
  shape.limbs.forEach((l) => { round(l.nodes as never); (l as { len: number }).len = r(l.len); });
  (shape as { height: number }).height = r(shape.height);
  (shape as { top: number }).top = r(shape.top);
  const asks = [undefined, -1, ...p.map((_, i) => i), p.length, 9];
  return {
    points: p,
    count: p.length,
    height: shape.height,
    top: shape.top,
    trunk: flat(shape.trunk),
    // Only each limb's own line matters, and side limbs reach no further than the extremes the frame takes; keep them all, but no more than 40.
    limbs: shape.limbs.map((l) => ({ subject: l.subject, depth: l.depth, len: l.len, nodes: flat(l.nodes) })),
    asks: asks.map((subject) => {
      const focus = w.focusOf(shape, subject, p.length);
      const frames = [240 / 144, 1, 0.5, 0, 4].map((aspect) => {
        const f = w.frameOf(shape, focus, aspect);
        return [aspect, f.at[0], f.at[1], f.at[2], f.tall];
      });
      return { subject: subject ?? null, focus: [...focus], frames };
    }),
  };
});
const shares = [1, 2, 3, 5].flatMap((count) => Array.from({ length: count }, (_, order) => [order, count, attachShare(order, count)]));

// Gardens in a few shapes, each face of the widget for each.
const sub = (id: string, points: number, archived = false) => ({ id, sectionId: null, name: `S ${id}`, color: `#A0${id.length}B2C`, sort: 0, archived, points, minutes7d: 0, lastStudiedAt: null, week: [] });
const subjects = { a: sub("a", 40), b: sub("b", 31), c: sub("c", 0), old: sub("old", 50, true) };
const session = (o: Record<string, unknown> = {}) => ({ id: "x1", subjectId: "a", startedAt: 0, focusedS: 0, points: 0, source: "manual", idleS: 0, distractedS: 0, state: null, ...o });
const garden = (o: Record<string, unknown> = {}) => ({
  subjects: ["a", "b", "c", "old"], totalPoints: 121, start: "b", open: null, on: true, available: true, focusedS: 31 * 60, goalS: 7200, streakDay: false, ...o,
});
const specs: Record<string, unknown>[] = [
  garden(), garden({ subjects: [] }), garden({ subjects: ["old"] }), garden({ subjects: ["c"], totalPoints: 0, start: null }), garden({ subjects: ["c"], totalPoints: 32, start: null }),
  garden({ start: null }), garden({ start: "old" }), garden({ start: "gone" }),
];
for (const [focusedS, goalS] of [[0, 7200], [72 * 60, 7200], [599 * 60, 600 * 60], [600 * 60, 720 * 60], [1439 * 60, 1440 * 60], [1439 * 60, 300], [45 * 60, 0], [7300, 7200], [1, 7200], [7199, 7200]]) {
  specs.push(garden({ focusedS, goalS, streakDay: focusedS >= goalS && goalS > 0 }));
}
specs.push(garden({ focusedS: 100, goalS: 7200, streakDay: true }));
const opens = [
  {}, { state: "study" }, { state: "neutral" }, { state: "idle", idleS: 300 }, { state: "distract", distractedS: 660, idleS: 720 }, { subjectId: "c" }, { subjectId: "gone" },
  { subjectId: null, source: "auto" }, { subjectId: "a", source: "auto", state: "study" }, { subjectId: "old", source: "auto" }, { subjectId: "gone", source: "auto" },
];
for (const o of opens) specs.push(garden({ open: session(o) }));
specs.push(garden({ open: session({ state: "idle" }), on: false }), garden({ open: session({ state: "distract" }), available: false }));

const built = (s: any) => ({
  seed: 7, totalPoints: s.totalPoints, sections: [], subjects: s.subjects.map((k: keyof typeof subjects) => subjects[k]), openSession: s.open, startSubjectId: s.start,
  settings: {}, today: { date: "2026-12-23", focusedS: s.focusedS, goalS: s.goalS, streakDay: s.streakDay }, streak: { current: 0, best: 0, freezeLeft: 1 }, goals: [], plants: [], unlocks: [],
  animalsMax: 3, visit: null, stretchS: 0, inboxCount: 0, tracker: { on: s.on, available: s.available, titles: "on" },
});
const bar = (b: w.Bar) => `${b.kind} ${b.cells.join(",")} ${b.label}`;
const faces = specs.flatMap((s, i) => (s.open ? [0, 59.9, 125, 599, 600, 840, 4200, 35999, -4] : [0]).map((secs) => {
  const g = built(s) as never;
  const f = w.faceOf(g, secs);
  return {
    garden: i, secs, mode: f.mode, name: f.name, color: f.color ?? null, time: f.time, aside: f.aside, small: f.small, held: f.held, spoken: f.spoken, button: f.button,
    start: f.start, press: f.press, bar: bar(f.bar), picture: f.picture, narrow: bar(w.faceOf(g, secs, 10).bar),
    watched: w.watched(g)?.id ?? null, startOf: w.startOf(g)?.id ?? null, swaying: w.swaying(g, false), paused: w.swaying(g, true),
  };
}));

const reads = ["The garden is not open.", "Another program is using the garden's file."].flatMap((m) => [-3, 0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 40].map((n) => {
  const r = w.readFailed(m, n);
  return { message: m, fails: n, shut: r.shut, retry: r.retryMs };
}));
const waits = [[-1e12, 5000], [1000, 1000], [1000, 1040], [1000, 1100], [1000, 9000], [1000, 900]].map(([last, now]) => [last, now, w.frameWait(last, now)]);
const stands = [-1, 0, 1, 2].flatMap((s) => [-1, 0, 1].flatMap((i) => [false, true].map((b) => `${s} ${i} ${b} ${w.standsBack(s, i, b)}`)));

const glides = [16, 100, 250, 1000, 0, -5].map((ms) => {
  const at: w.Glide = [0, 0, 0, 2], speed: w.Glide = [0, 0, 0, 0];
  const goal: w.Glide = [3, -2, 0.5, 4.2];
  const steps: number[][] = [];
  for (let k = 0; k < 12; k++) {
    const rest = w.glideStep(at, speed, goal, ms);
    steps.push([...at, ...speed, Number(rest)]);
  }
  return { ms, goal, steps };
});

const keys = [
  [7, 10, [["a", 10, 1, "#D9604C"], ["b", 0, 0.4, "#4C7BD9"]]], [4294967295, 0, []], [8, 100000, [["x", 3, 0.25, "#000000"]]], [0, 1, [["a", 1, 0, "#123456"]]],
].map(([seed, total, subs]) => ({
  seed, total, subjects: (subs as unknown[][]).map(([key, points, leaf, color]) => ({ key, points, leaf, color })),
  key: w.treeKey(seed as number, total as number, (subs as [string, number, number, string][]).map(([key, points, leaf, color]) => ({ key, points, leaf, color }))),
}));

mkdirSync("pkg/rules/vectors", { recursive: true });
const out = JSON.stringify({ shares, trees, specs: specs.map((s) => s), faces, reads, waits, stands, glides, keys });
writeFileSync("pkg/rules/vectors/widget.json", out);
console.log(out.length, trees.map((t) => t.limbs.length));
