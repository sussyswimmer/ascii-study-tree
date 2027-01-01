// Writes pkg/rules/vectors/streak.json: the TypeScript rules for goals, day rows, the streak walk, weights and a session's days, over seeded histories.
// Run in blood/: node tools/vectors/streak.ts
import { mkdirSync, writeFileSync } from "node:fs";
import {
  addDays,
  addToDay,
  checkGoal,
  type Day,
  type DayRow,
  dayFromNumber,
  dayNumber,
  goalsFrom,
  regoal,
  splitByDay,
  streakOf,
  unrowedDays,
  weekOf,
  weigh,
} from "../../../src/state/garden-rules.ts";

let seed = 0x2545f491;
const rand = (): number => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32;
};
const int = (n: number): number => Math.floor(rand() * n);
const pick = <T>(list: readonly T[]): T => list[int(list.length)];

const walks = Array.from({ length: 100 }, (_, w) => {
  const start = dayNumber("2026-11-16") + int(40);
  const span = 2 + int(w % 5 === 0 ? 50 : 20);
  const goals = Array.from({ length: 7 }, () => pick([0, 60, 60, 120]));
  const rows: DayRow[] = [];
  for (let i = 0; i < span + 3; i++) {
    if (rand() < 0.2) continue;
    const goalS = pick([0, 3600, 3600, 3600]);
    const focusedS = pick([0, 600, 3600, 3600, 5000]);
    rows.push({ date: dayFromNumber(start + i), focusedS, goalS, streakDay: goalS > 0 && focusedS >= goalS, freezeUsed: focusedS < goalS && rand() < 0.15 });
  }
  // Rows come in any order.
  for (let i = rows.length - 1; i > 0; i--) {
    const j = int(i + 1);
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  const today = dayFromNumber(start + span);
  const got = streakOf(today, rows, goals);
  return {
    today,
    goals,
    rows: rows.map((r) => ({ date: r.date, focused_s: r.focusedS, goal_s: r.goalS, streak_day: r.streakDay, freeze_used: r.freezeUsed })),
    streak: [got.current, got.best, got.freezeLeft],
    freezes: got.freezes,
    unrowed: unrowedDays(today, rows),
  };
});

const goalValues = ["0", "1", "60", "1440", "0120", "0000", "00001440", "", "-1", "+5", " 60", "60 ", "1441", "1.5", "1e3", "abc", "١٢", "９", "99999999999999999999"];
const goalTexts = goalValues.map((value) => {
  try {
    return { value, minutes: checkGoal(value) };
  } catch {
    return { value, minutes: -1 };
  }
});
const settings = Array.from({ length: 40 }, () => {
  const map: Record<string, string> = {};
  for (let d = 0; d <= 8; d++) if (rand() < 0.35) map[`goal.${d}`] = pick(goalValues);
  return { map, goals: goalsFrom(map) };
});

const weighs = Array.from({ length: 200 }, () => {
  const prev = int(100) * 60 + int(2) * int(60);
  const next = Math.max(0, prev + int(7) * 60 - 60 + int(2) * int(60));
  const milli = int(100_000);
  const otherS = pick([0, int(9000), 3600, 7200]);
  const minutes = int(100);
  const goalS = pick([0, 3600, 7200, int(9000)]);
  const got = weigh(prev, next, milli, { otherS, minutes }, goalS);
  return [prev, next, milli, otherS, minutes, goalS, got.milli, got.share.minutes, got.dayAddS];
});

const days = Array.from({ length: 120 }, (_, i) => {
  const date = addDays("2026-12-21", i % 9);
  const goalS = pick([0, 600, 3600]);
  const focusedS = pick([0, 100, 600, 3599, 3600, 4000]);
  const row: DayRow | undefined = rand() < 0.3 ? undefined : { date, focusedS, goalS, streakDay: goalS > 0 && focusedS >= goalS, freezeUsed: rand() < 0.4 };
  const add = pick([-5, 0, 1, 600, 3600]);
  const now = pick([0, 600, 3600]);
  const got = addToDay(row, date, add, now);
  const again = pick([0, 600, 3600, 5000]);
  const re = regoal(got.row, again);
  const pack = (r: DayRow) => [r.focusedS, r.goalS, r.streakDay ? 1 : 0, r.freezeUsed ? 1 : 0];
  return { date, row: row ? pack(row) : null, add, goal: now, want: pack(got.row), reached: got.reached, again, regoal: pack(re) };
});

// Zones as clock changes, [from ms, offset s]: fixed ones, and ones whose clocks jump, once over midnight.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T = Date.UTC(2026, 11, 20);
const zones: [number, number][][] = [
  [[0, 0]],
  [[0, -18000]],
  [[0, 19800]],
  [[0, 34200]],
  [[0, 3600], [T + 2 * DAY - HOUR, 7200], [T + 5 * DAY, 3600]],
  [[0, -10800], [T + DAY + 3 * HOUR, -7200], [T + 3 * DAY + 2 * HOUR, -10800]],
];
const localIn = (spans: [number, number][]) => (ms: number): Day => {
  let offset = spans[0][1];
  for (const [from, o] of spans) if (from <= ms) offset = o;
  return dayFromNumber(Math.floor((ms + offset * 1000) / DAY));
};
const splits = Array.from({ length: 80 }, (_, i) => {
  const zone = i % zones.length;
  const from = T + int(6 * 24) * (HOUR / 2) + pick([0, 500, int(HOUR)]);
  const to = from + pick([0, 1, 120_000, int(3 * HOUR), int(60 * HOUR)]);
  return { zone, from, to, pieces: splitByDay(from, to, localIn(zones[zone])).map(([date, ms]) => ({ date, ms })) };
});

const weeks = Array.from({ length: 40 }, () => {
  const today = addDays("2027-01-03", int(6));
  const ms: [Day, number][] = [];
  for (let i = -2; i < 10; i++) if (rand() < 0.6) ms.push([addDays(today, -i), pick([0, 59_999, 60_000, 119_999, int(9_000_000)])]);
  return { today, ms: ms.map(([date, n]) => ({ date, ms: n })), week: weekOf(new Map(ms), today) };
});

mkdirSync("pkg/rules/vectors", { recursive: true });
writeFileSync("pkg/rules/vectors/streak.json", `${JSON.stringify({ walks, goalTexts, settings, weighs, days, zones, splits, weeks })}\n`);
