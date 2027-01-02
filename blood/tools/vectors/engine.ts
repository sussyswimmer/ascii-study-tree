// Writes pkg/rules/vectors/engine.json: sessions driven by made-up samples and clock ticks, inbox minutes, days, weights and splits, shares and lock-in, as
// src/state/engine-rules.ts gives them. Run in blood/: node tools/vectors/engine.ts
import { mkdirSync, writeFileSync } from "node:fs";
import {
  addClock, applySample, autoSubject, dueToClose, endRun, focusS, keptDistractMs, keptIdleMs, lockinOnSample, lockinRespond, longestRunMs, minutesAlong, newEngine, newLockin, runBonus, secondsByDay, share,
  shown, splitSession, weighInbox, type Change, type LockinStep, type RunSpan,
} from "../../../src/state/engine-rules.ts";

let state = 20260512;
const rand = (): number => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const int = (least: number, most: number): number => least + Math.floor(rand() * (most - least + 1));
const pick = <T>(of: readonly T[]): T => of[int(0, of.length - 1)];
const T = 1_800_000_000_000;
const STATES = ["study", "neutral", "idle", "distract"] as const;
const text = (c: Change): string => ("started" in c ? `s${c.started}` : `e${c.ended}`);

// A step is a kind, its time past T, its number, and how many times it comes, 10 s apart for a sample: 0 to 3 a sample of that state with subject s<number> (-1: none), 4 a clock tick of that many ms, 5 a Stop.
const sessions = Array.from({ length: 48 }, (_, k) => {
  const source = k % 3 === 0 ? ("auto" as const) : ("manual" as const);
  const e = newEngine(source, T);
  const steps: [number, number, number, number][] = [];
  const changes: string[] = [];
  const clocked = k % 3 === 2;
  let at = 0;
  let mood = 0;
  const long = k % 5 === 1;
  for (let i = 0; i < (clocked ? 30 : 45); i++) {
    if (rand() < 0.25) mood = int(0, 3);
    if (long && rand() < 0.8) mood = 0;
    if (clocked && rand() < 0.8) {
      const ms = pick([0, 60_000, 60_000, 60_000, 61_234, 119_999, 600_000, -5]);
      at += pick([ms, ms, ms, ms + 1_500, ms + 120_001, ms + 900_000]);
      steps.push([4, at, ms, 1]);
      changes.push(addClock(e, ms, T + at, () => "").map(text).join(" "));
    } else if (rand() < 0.03) {
      steps.push([5, at, 0, 1]);
      const c = endRun(e, "stop");
      changes.push(c ? text(c) : "");
    } else {
      at += pick([5_000, 5_000, 5_000, 5_003, 4_700, 10_000, 12_000, 30_000, 30_001, 70_000, 0, -4_000]);
      const subject = mood === 0 ? int(-1, 2) : -1;
      const times = long && mood === 0 ? int(1, 120) : 1;
      steps.push([mood, at, subject, times]);
      for (let n = 0; n < times; n++) {
        if (n > 0) at += 10_000;
        changes.push(applySample(e, { state: STATES[mood], subjectId: subject < 0 ? null : `s${subject}`, ruleId: null }, T + at, () => "").map(text).join(" "));
      }
    }
  }
  return {
    source, steps, changes: changes.filter((c) => c !== "").join(","),
    runs: e.runs.map((r) => `${r.startedAt - T} ${r.axisMs} ${r.focusMs} ${r.endedBy ?? "-"}`).join(","),
    totals: [focusS(e), e.focusMs, e.idleMs, e.distractMs, keptIdleMs(e), keptDistractMs(e), longestRunMs(e)],
    subject: autoSubject(e.study), bonus: Array.from({ length: 200 }, (_, m) => m + 1).filter((m) => runBonus(e, m)),
    due: [0, 200_000, 299_999, 300_000, 400_000].map((d) => dueToClose(e, T + at + d)),
  };
});

// Zones that never change their clocks, by their minutes ahead of UTC.
const dateOf = (offset: number) => (ms: number): string => new Date(ms + offset * 60_000).toISOString().slice(0, 10);
const inbox = Array.from({ length: 44 }, () => {
  const offset = pick([0, 420, -300, 345]);
  const runs: (RunSpan & { endedBy: string })[] = [];
  let at = int(0, 86_400_000);
  const start = at;
  for (let i = int(0, 6); i > 0; i--) {
    at += pick([0, 1, int(0, 900_000), int(0, 9_000_000)]);
    const len = pick([0, int(0, 60_000), int(0, 3_000_000), int(1_400_000, 9_000_000)]);
    runs.push({ id: `r${int(0, 99)}`, startedAt: T + at, endedAt: T + at + len, endedBy: pick(["idle", "distract", "sleep"]) });
    at += len;
  }
  const end = at + int(1, 400_000);
  const total = Math.floor(runs.reduce((sum, r) => sum + r.endedAt - r.startedAt, 0) / 1000);
  const focused = Math.max(0, total + pick([0, 0, 0, -1, 90, -400]));
  const [idle, lost] = [int(0, 5_000), int(0, 5_000)];
  const minutes = minutesAlong(runs, focused, T + end);
  const days = secondsByDay(runs, focused, T + end, dateOf(offset));
  const bases: [number, number][] = [[int(0, 9_000), pick([0, 3_600, 7_200])], [int(0, 9_000), pick([0, 3_600, 7_200])]];
  const first = dateOf(offset)(T + start);
  const milli = weighInbox(minutes.map((m) => ({ day: dateOf(offset)(m.at), runBonus: m.runBonus })), (day) => {
    const [focusedS, goalS] = bases[day === first ? 0 : 1];
    return { focusedS, goalS };
  });
  const cuts = [int(start + 1, end - 1 > start ? end - 1 : start + 1), runs.length > 0 ? runs[0].endedAt - T : start, start, end].map((cut) => {
    try {
      const s = splitSession({ startedAt: T + start, endedAt: T + end, focusedS: focused, idleS: idle, distractedS: lost }, runs, T + cut, (r, startedAt) => ({ ...r, id: "", startedAt }));
      const half = (p: typeof s.first, list: typeof s.firstRuns): string =>
        `${p.startedAt - T} ${p.endedAt - T} ${p.focusedS} ${p.idleS} ${p.distractedS} ${p.longestRunS} ${p.status}: ${list.map((r) => `${r.id} ${r.startedAt - T} ${r.endedAt - T} ${"cut" in r && r.cut ? "split" : r.endedBy}`).join(", ")}`;
      return { at: cut, halves: `${half(s.first, s.firstRuns)} | ${half(s.second, s.secondRuns)}` };
    } catch (e) {
      return { at: cut, halves: (e as Error).message };
    }
  });
  return {
    offset, start, end, focused, idle, lost, bases, milli, cuts,
    runs: runs.map((r) => ({ id: r.id, from: r.startedAt - T, to: r.endedAt - T, by: r.endedBy })),
    minutes: minutes.map((m) => `${m.at - T}${m.runBonus ? "+" : ""}`).join(" "), days: days.map(([d, s]) => `${d} ${s}`).join(", "),
  };
});

const shares = [...Array.from({ length: 120 }, () => [int(0, 2 ** pick([4, 20, 50])), int(-5, 2 ** pick([4, 30, 50])), int(-1, 2 ** pick([4, 30, 50]))]), [9_007_199_254_740_991, 9_007_199_254_740_990, 9_007_199_254_740_991]].map(([total, part, whole]) => ({
  total, part, whole, first: share(total, part, whole)[0],
}));

// A lock-in step is a kind (0 to 3 a sample of that state, 4 Back to work, 5 Allow 5 min), its time, its rule and whether lock-in is active.
const step = (s: LockinStep): string => (s === null ? "" : "show" in s ? `show ${s.show.ruleId}` : `hide ${s.hide.blockId} ${s.hide.ruleId}`);
const lockin = Array.from({ length: 20 }, () => {
  const l = newLockin();
  let at = 0;
  const steps: [number, number, number, boolean][] = [];
  const said: string[] = [];
  for (let i = 0; i < 40; i++) {
    at += pick([5_000, 5_000, 5_000, 10_000, 120_000]);
    const kind = pick([3, 3, 3, 3, 2, 1, 0, 4, 5]);
    const active = rand() > 0.08;
    const rule = int(0, 2);
    steps.push([kind, at, rule, active]);
    if (kind > 3) {
      const over = lockinRespond(l, kind === 4 ? "back" : "allow5", at);
      said.push(over ? `over ${over.blockId} ${over.ruleId}` : "none");
    } else {
      const s = lockinOnSample(l, { state: STATES[kind], subjectId: null, ruleId: kind === 3 || kind === 0 ? `r${rule}` : null }, at, active);
      if (s && "show" in s) shown(l, `b${i}`, s.show.ruleId);
      said.push(step(s));
    }
  }
  return { steps, said: said.join(",") };
});

const folder = new URL("../../pkg/rules/vectors/", import.meta.url);
mkdirSync(folder, { recursive: true });
const out = JSON.stringify({ sessions, inbox, shares, lockin });
writeFileSync(new URL("engine.json", folder), `${out}\n`);
console.log(`${sessions.length} sessions, ${inbox.length} inbox sessions, ${shares.length} shares, ${lockin.length} lock-ins, ${out.length} bytes`);
