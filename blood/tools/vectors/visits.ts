// Writes pkg/rules/vectors/visits.json: the what's-new card, where cards stand, the tour and the recovery page.
// Run in blood/: node tools/vectors/visits.ts
process.env.TZ = "UTC";
import { mkdirSync, writeFileSync } from "node:fs";
import * as v from "../../../src/ui/visits-rules.ts";
import { boughLength } from "../../../src/render/tree.ts";

const now = Date.UTC(2026, 11, 23, 10, 30);
const sinces = [Date.UTC(2026, 11, 23, 6, 5), Date.UTC(2026, 11, 22, 21, 40), Date.UTC(2026, 11, 21, 23, 59), Date.UTC(2026, 11, 14, 9, 0), Date.UTC(2026, 0, 4, 0, 1), Date.UTC(2025, 11, 31, 12, 0), Date.UTC(2026, 11, 24, 1, 0), now];
const since = sinces.map((at) => ({ at, utc: v.sinceText(at, now) }));

const base = { since: sinces[1], plants: [], branches: [], animals: [], decor: [], freezesUsed: 0, streakEnded: null, inbox: 0 };
const plants = [{ species: "moonflower", rarity: "rare", isNew: true }, { species: "clover", rarity: "common", isNew: false }, { species: "no-such_plant", rarity: "epic", isNew: false }];
const branches = [
  { subjectId: "a", name: "Economics", color: "#A63A2B", from: 100, to: 400 },
  { subjectId: "b", name: "Chinese B", color: "#2F4A8A", from: 1000, to: 1050 },
  { subjectId: "c", name: "Math AA", color: "#2F7A4A", from: 60000, to: 60090 },
];
const full = { ...base, plants, branches, animals: ["snail", "rabbit"], decor: ["bench", "lantern"], freezesUsed: 1, streakEnded: 6, inbox: 3 };
const weeks = [{}, { a: [5, 0, 0, 0, 0, 0, 0], b: [30, 15, 60, 0, 0, 0, 0], c: [80, 20, 0, 0, 0, 0, 0] }];
const inputs = [
  base, full, { ...full, inbox: 0 }, { ...full, inbox: 0, streakEnded: null }, { ...base, animals: ["cat"], decor: ["bench", "lantern"], freezesUsed: 1 },
  { ...base, freezesUsed: 2, streakEnded: 12, inbox: 1 }, { ...base, streakEnded: 0 }, { ...base, inbox: 1 }, { ...base, branches }, { ...base, plants: plants.slice(0, 1), since: sinces[3] },
];
const caps = [6, 4, 3, 99, 0, 1];
const news: unknown[] = [];
const lengths = new Map<number, number>();
for (const b of branches) for (const p of [b.from, b.to]) lengths.set(p, boughLength(p));
for (const p of [0, 100, 121, 112, 400]) lengths.set(p, boughLength(p));
inputs.forEach((input, i) => {
  for (const cap of caps) {
    for (const w of [0, 1]) {
      for (const units of [0.1, 0.2]) {
        if (units === 0.2 && (w === 0 || cap !== 6)) continue;
        const view = v.newsOf(input as never, units, now, cap, weeks[w]);
        news.push({
          input: i, cap, week: w, units, since: view.since, more: view.more, inbox: view.inbox,
          lines: view.lines.map((l) => `${l.kind}|${l.text}|${l.kind === "plant" ? l.fresh : false}|${l.kind === "branch" ? l.color : ""}`),
          said: v.newsSaid(view), waiting: v.newsWaiting(view),
        });
      }
    }
  }
});

let seed = 11;
const rand = (n: number): number => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const box = (): v.Box => ({ x: rand(900) - 50 + rand(2) * 0.5, y: rand(600) - 50 + rand(4) * 0.25, w: rand(700) + 1, h: rand(500) + 1 });
const places = Array.from({ length: 150 }, () => {
  const room = box();
  const size = { w: rand(320) + 10, h: rand(240) + 10 };
  const target = box();
  const keep = Array.from({ length: rand(3) }, box);
  const gap = [0, 10, 16, 7.5][rand(4)];
  const corners = v.cornerPlaces(room, size);
  const beside = v.besidePlaces(room, size, target, gap);
  const held = rand(2) === 0 && corners.length ? corners[rand(corners.length)] : rand(3) === 0 ? { x: 5, y: 5 } : undefined;
  const placed = v.placeCard(size, corners, keep, gap, held);
  const fit = v.fitted(target, gap, room);
  const all = v.around(keep);
  const b = (x: v.Box | undefined): number[] => (x ? [x.x, x.y, x.w, x.h] : []);
  return {
    room: b(room), size: [size.w, size.h], target: b(target), keep: keep.map(b), gap, held: held ? [held.x, held.y] : [],
    corners: corners.flatMap((p) => [p.x, p.y]), beside: beside.flatMap((p) => [p.x, p.y]),
    placed: placed ? [placed.x, placed.y, Number(placed.clear)] : [], fit: b(fit), around: b(all), near: v.near(room, target, gap),
    shape: v.scrimShape(room.w, room.h, [target, ...keep]),
  };
});

const steps = ([[false, false], [true, false], [false, true], [true, true]] as const).map(([running, pinned]) => {
  const t = v.tourSteps(running, pinned);
  return { running, pinned, steps: t.map((s) => `${s.target}|${s.title}|${s.text}`), said: [-1, 0, 1, 2, 3, 4].map((i) => v.tourSaid(i, t)) };
});
const moves = [0, 1, 2, 3, 4].flatMap((at) => (["next", "back"] as const).map((m) => String(v.tourMove(at, m))));

const reasons = { damaged: "The garden's file is damaged.", busy: "Another program is using the garden's file.", newer: "This garden was made by a newer Tilth. Update Tilth to open it." };
const recovery = (["damaged", "busy", "newer"] as const).flatMap((kind) => [null, { date: "2026-12-22" }].map((backup) => {
  const r = { kind, reason: reasons[kind], backup };
  const view = v.recoveryView(r);
  return {
    kind, reason: r.reason, backup: backup?.date ?? null, title: view.title, notes: view.notes,
    choices: view.choices.map((c) => [c.action, c.label, String(c.primary), c.confirm ? `${c.confirm.title}|${c.confirm.text}|${c.confirm.yes}|${c.confirm.no}` : ""].join("~")),
    opened: (["restore", "new", "again"] as const).map((a) => v.openedText(a, r)),
  };
}));
const working = (["restore", "new", "again"] as const).map((a) => v.workingText(a));
const cells = [0, 1, 5, 6, 13, 29, -1, 2.5].flatMap((t) => [[6, 2], [14, 4], [1, 1], [3, 0], [0, 2]].map(([n, run]) => ({ t, n, run, lit: v.workingCells(t, n, run).map(Number) })));

mkdirSync("pkg/rules/vectors", { recursive: true });
const out = JSON.stringify({ now, since, lengths: [...lengths].map(([points, len]) => [points, len]), inputs, weeks, news, places, steps, moves, recovery, working, cells });
writeFileSync("pkg/rules/vectors/visits.json", out);
console.log(out.length);
