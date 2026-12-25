// check:stats: the Stats screen's counting (spec 2.10 "How P6 counts", src/state/stats-rules.ts). Pure, so it runs in Node with no browser.
// Small cases worked out by hand, each expected number written out: the ranges' ends, the filters together, removed and merged subjects, a session over
// midnight, clock changes in both directions in a pinned zone, weeks past 92 days, the 7-day average where history starts, run bins at each edge, time
// reclaimed and given away at a session's end and under overlapping presses, gaps with sleep in them, ties, empty data, records, the garden's numbers, and
// CSV (quoting, formulas, scripts other than Latin). Then a seeded history through the dev store must agree with its own daily rows and streak, and every
// view must answer in under 50 ms on 5 years of data.
//
// Zones are pinned by setting TZ, which Node reads again on each change, so the machine's own local-time helper (machineTime) is what runs.

import assert from "node:assert/strict";
import { DevStore } from "../src/state/dev-store.ts";
import { addDays, type Day, dayFromNumber, dayNumber, mondayOf, streakOf } from "../src/state/garden-rules.ts";
import {
  afterBlockedCsv,
  animalsCsv,
  blocked,
  blockedDaysCsv,
  blockedRulesCsv,
  branchesCsv,
  buckets,
  bySubject,
  calendarCsv,
  clockText,
  csvCell,
  csvName,
  decorationsCsv,
  distraction,
  filterChoices,
  firstCountedDay,
  gardenStats,
  type HourGrid,
  isFiltered,
  type LocalTime,
  lockin,
  lostHoursCsv,
  lostSessionsCsv,
  machineTime,
  NO_SECTION,
  overview,
  overviewCsv,
  pickSection,
  records,
  recordsCsv,
  resolveRange,
  rhythm,
  rhythmCsv,
  runsCsv,
  sectionsCsv,
  speciesCsv,
  type StatsQuery,
  type StatsRange,
  subjectsCsv,
  toCsv,
  trend,
  trendCsv,
} from "../src/state/stats-rules.ts";
import { DECOR_CATALOG } from "../src/state/plant-rules.ts";
import type { Garden, StatsData, StatsSession } from "../src/state/types.ts";
import { slowness, yardstick } from "./yardstick.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const MIN = 60_000;
const HOUR = 3_600_000;
const pinZone = (zone: string): void => {
  process.env.TZ = zone;
};
pinZone("UTC");

// ---- building rows ----

/** 2026-12-21 is a Monday. */
const TODAY: Day = "2026-12-21";
const ALL: StatsQuery = { range: "all" };
/** "2026-12-21 10:00" as UTC ms. */
const utc = (text: string): number => {
  const ms = Date.parse(`${text.replace(" ", "T")}${text.length === 16 ? ":00" : ""}Z`);
  assert.ok(Number.isFinite(ms), text);
  return ms;
};

type RunIn = [fromMin: number, minutes: number, endedBy?: string | null];
interface SessionIn {
  subject?: string;
  source?: "manual" | "auto";
  open?: boolean;
  /** Minutes after the start; left out, one run of `focus` minutes. */
  runs?: RunIn[];
  /** Focused minutes; left out, the runs' sum. */
  focus?: number;
  idle?: number;
  distracted?: number;
  /** Minutes after the start it ended; left out, its last run's end. */
  end?: number;
  /** Left out: all its focus on the UTC day it started. */
  days?: [Day, number][];
  /** [rule, minutes after the start, answer, minutes after the start it was pressed (null: not kept)]. */
  blocks?: [string, number, "back" | "allow5" | "ignored" | null, number | null][];
}
let made = 0;
function session(start: string | number, x: SessionIn = {}): StatsSession {
  const startedAt = typeof start === "number" ? start : utc(start);
  const runs = x.runs ?? [[0, x.focus ?? 30, "stop"]];
  const focus = x.focus ?? runs.reduce((sum, r) => sum + r[1], 0);
  const last = runs.reduce((top, r) => Math.max(top, r[0] + r[1]), 0);
  return {
    id: `s${String(++made).padStart(4, "0")}`,
    subjectId: x.subject ?? "econ",
    source: x.source ?? "manual",
    open: x.open ?? false,
    startedAt,
    endedAt: startedAt + (x.end ?? last) * MIN,
    focusedS: focus * 60,
    idleS: (x.idle ?? 0) * 60,
    distractedS: (x.distracted ?? 0) * 60,
    days: x.days ? x.days.map(([d, m]) => [d, m * 60]) : [[new Date(startedAt).toISOString().slice(0, 10), focus * 60]],
    runs: runs.map(([from, len, by]) => [startedAt + from * MIN, startedAt + (from + len) * MIN, by === undefined ? "stop" : by]),
    blocks: (x.blocks ?? []).map(([ruleId, at, response, pressed]) => ({ ruleId, at: startedAt + at * MIN, response, respondedAt: pressed === null ? null : startedAt + pressed * MIN })),
  };
}
/** Rows of the daily table from the sessions' days (as the store keeps them), with these goals and marks laid over. */
function dataOf(sessions: StatsSession[], over: Partial<StatsData> = {}, days: Record<Day, { goal?: number; freeze?: boolean; focused?: number }> = {}): StatsData {
  const today = over.today ?? TODAY;
  const focus = new Map<Day, number>([[today, 0]]);
  for (const s of sessions) for (const [d, secs] of s.days) focus.set(d, (focus.get(d) ?? 0) + secs);
  for (const d of Object.keys(days)) focus.set(d, (days[d].focused ?? 0) * 60 || (focus.get(d) ?? 0));
  return {
    now: Date.parse(`${today}T20:00:00Z`),
    today,
    sections: [
      { id: "ib", name: "IB", sort: 0, deleted: false },
      { id: "sat", name: "SAT", sort: 1, deleted: false },
    ],
    subjects: [
      { id: "econ", sectionId: "ib", name: "Econ", color: "#A63A2B", sort: 0, archived: false, deleted: false, points: 0 },
      { id: "math", sectionId: "ib", name: "Math", color: "#2F4A8A", sort: 1, archived: false, deleted: false, points: 0 },
      { id: "read", sectionId: "sat", name: "Reading", color: "#1F6B52", sort: 0, archived: false, deleted: false, points: 0 },
      { id: "hob", sectionId: null, name: "Chess", color: "#855510", sort: 0, archived: false, deleted: false, points: 0 },
    ],
    rules: [
      { id: "yt", label: "YouTube", deleted: false },
      { id: "dc", label: "Discord", deleted: false },
    ],
    sessions: [...sessions].sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1)),
    daily: [...focus]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([date, focusedS]) => {
        const goalS = (days[date]?.goal ?? 120) * 60;
        return { date, focusedS, goalS, streakDay: goalS > 0 && focusedS >= goalS, freezeUsed: days[date]?.freeze ?? false };
      }),
    ...over,
  };
}
const range = (from: Day, to: Day): StatsRange => ({ from, to });
/** The cells above 0 of a grid, as [weekday 1 to 7, hour, minutes]. */
const cells = (grid: HourGrid): [number, number, number][] => grid.flatMap((row, d) => row.flatMap((secs, h): [number, number, number][] => (secs > 0 ? [[d + 1, h, secs / 60]] : [])));
const pick = <T, K extends keyof T>(row: T, ...keys: K[]): Pick<T, K> => Object.fromEntries(keys.map((k) => [k, row[k]])) as Pick<T, K>;

// ---- 1. Ranges: whole local days, ends included ----
{
  const data = dataOf([session("2026-11-03 10:00"), session("2026-12-21 10:00")]);
  const at = (q: StatsQuery, term?: string | null): StatsRange | null => resolveRange(data, q, term);
  assert.deepEqual(at({ range: "today" }), range("2026-12-21", "2026-12-21"));
  assert.deepEqual(at({ range: "7d" }), range("2026-12-15", "2026-12-21"), "today and the 6 days before");
  assert.deepEqual(at({ range: "30d" }), range("2026-11-22", "2026-12-21"), "today and the 29 days before");
  assert.deepEqual(at({ range: "term" }, "2026-09-01"), range("2026-09-01", "2026-12-21"));
  assert.deepEqual(at({ range: "term" }, "2026-12-21"), range("2026-12-21", "2026-12-21"), "a term that starts today");
  for (const unset of ["", undefined, null, "2026-12-22", "2026-02-30", "soon"]) assert.equal(at({ range: "term" }, unset), null, `term ${String(unset)}`);
  assert.deepEqual(at(ALL), range("2026-11-03", "2026-12-21"), "from the first day with counted time");
  assert.deepEqual(at({ range: "custom", from: "2026-11-01", to: "2026-11-30" }), range("2026-11-01", "2026-11-30"));
  assert.deepEqual(at({ range: "custom", from: "2026-11-05", to: "2026-11-05" }), range("2026-11-05", "2026-11-05"), "one day");
  assert.deepEqual(at({ range: "custom", from: "2028-02-29", to: "2028-02-29" }), null, "all in the future");
  assert.deepEqual(at({ range: "custom", from: "2026-12-01", to: "2027-03-01" }), range("2026-12-01", "2026-12-21"), "never past today");
  assert.deepEqual(at({ range: "custom", from: "0202-12-01", to: "2026-12-01" }), range("1970-01-01", "2026-12-01"), "a year half typed");
  for (const [from, to] of [["2026-12-05", "2026-12-04"], ["2026-12-05", undefined], [undefined, "2026-12-05"], ["2026-12-5", "2026-12-06"], ["2026-13-01", "2026-12-06"], ["2025-02-29", "2026-12-06"]])
    assert.equal(at({ range: "custom", from, to }), null, `custom ${from} to ${to}`);
  // The ends count: four sessions around a week's two ends.
  const edge = dataOf([session("2026-12-14 23:59"), session("2026-12-15 00:00"), session("2026-12-21 23:59"), session("2026-12-22 00:00")]);
  assert.equal(overview(edge, { range: "7d" }, range("2026-12-15", "2026-12-21")).sessions, 2);
  assert.equal(firstCountedDay(edge), "2026-12-14");
  assert.equal(firstCountedDay(dataOf([])), null);
  assert.deepEqual(resolveRange(dataOf([]), ALL, ""), range(TODAY, TODAY), "All with nothing studied is today");
  // A daily row with time and no session (an old garden) still starts All.
  assert.deepEqual(resolveRange(dataOf([], {}, { "2026-10-01": { focused: 20 } }), ALL, ""), range("2026-10-01", TODAY));
  ok("ranges: today, 7d, 30d, term, all and custom, both ends included; unset, reversed and future ones");
}

// ---- 2. Filters: joined with "and"; removed and merged subjects; the section a subject is in now ----
{
  const sessions = [
    session("2026-12-21 08:00", { subject: "econ", focus: 30 }),
    session("2026-12-21 09:00", { subject: "econ", focus: 20, source: "auto" }),
    session("2026-12-21 10:00", { subject: "math", focus: 40 }),
    session("2026-12-21 11:00", { subject: "read", focus: 50, source: "auto" }),
    session("2026-12-21 12:00", { subject: "hob", focus: 15 }),
  ];
  const data = dataOf(sessions);
  const day = range(TODAY, TODAY);
  const total = (q: Partial<StatsQuery>): number => overview(data, { range: "today", ...q }, day).totalS / 60;
  assert.equal(total({}), 155);
  assert.equal(total({ sectionId: "ib" }), 90);
  assert.equal(total({ sectionId: "ib", source: "manual" }), 70);
  assert.equal(total({ sectionId: "ib", source: "manual", subjectId: "econ" }), 30);
  assert.equal(total({ source: "auto" }), 70);
  assert.equal(total({ sectionId: "sat", subjectId: "econ" }), 0, "a subject outside the section: nothing is both");
  assert.equal(total({ sectionId: NO_SECTION }), 15, "the subjects in no section");
  assert.equal(total({ sectionId: null, subjectId: null, source: null }), 155, "null is no filter");
  assert.deepEqual([isFiltered({ range: "all" }), isFiltered({ range: "all", sectionId: null }), isFiltered({ range: "all", sectionId: NO_SECTION }), isFiltered({ range: "all", source: "auto" })], [false, false, true, true]);
  // Every view follows the filters.
  const auto: StatsQuery = { range: "today", source: "auto" };
  assert.deepEqual([lockin(data, auto, day).runs, bySubject(data, auto, day).subjects.map((s) => s.id), rhythm(data, auto, day).best.map((b) => b.hour), records(data, auto).longestSession?.subject], [2, ["read", "econ"], [11, 9], "Reading"]);
  assert.equal(trend(data, auto, day).points[0].focusedS, 70 * 60);
  // Changing the section clears a subject outside it, and only then.
  assert.deepEqual(pickSection(data, { range: "7d", subjectId: "econ", source: "auto" }, "sat"), { range: "7d", subjectId: null, source: "auto", sectionId: "sat" });
  assert.deepEqual(pickSection(data, { range: "7d", subjectId: "econ" }, "ib"), { range: "7d", subjectId: "econ", sectionId: "ib" });
  assert.deepEqual(pickSection(data, { range: "7d", subjectId: "econ", sectionId: "ib" }, null), { range: "7d", subjectId: "econ", sectionId: null });
  assert.equal(pickSection(data, { range: "7d", subjectId: "hob" }, NO_SECTION).subjectId, "hob");
  // The section is the one the subject is in now: Math moved to SAT takes its old time along.
  const moved = dataOf(sessions, { subjects: data.subjects.map((s) => (s.id === "math" ? { ...s, sectionId: "sat" } : s)) });
  assert.equal(overview(moved, { range: "today", sectionId: "sat" }, day).totalS / 60, 90);

  // A deleted subject's time still counts, under its name with "(removed)", after the rest on a tie; one merged away has none left and does not show.
  const gone = dataOf([...sessions, session("2026-12-21 14:00", { subject: "old", focus: 50 })], {
    sections: [...data.sections, { id: "was", name: "Term 1", sort: 2, deleted: true }],
    subjects: [
      { id: "merged", sectionId: "ib", name: "Economics", color: "#7A3B73", sort: 0, archived: false, deleted: true, points: 0 },
      { id: "old", sectionId: "was", name: "Latin", color: "#1E6478", sort: 0, archived: false, deleted: true, points: 12 },
      ...data.subjects,
    ],
  });
  const by = bySubject(gone, { range: "today" }, day);
  assert.deepEqual(
    by.subjects.map((s) => [s.label, s.section, s.focusedS / 60, s.deleted]),
    [
      ["Econ", "IB", 50, false],
      ["Reading", "SAT", 50, false],
      ["Latin (removed)", "Term 1 (removed)", 50, true],
      ["Math", "IB", 40, false],
      ["Chess", "No section", 15, false],
    ],
    "most time first, a tie in tree order",
  );
  assert.equal(by.totalS / 60, 205);
  assert.deepEqual(by.sections.map((s) => [s.id, s.label, s.focusedS / 60]), [["ib", "IB", 90], ["sat", "SAT", 50], ["was", "Term 1 (removed)", 50], [NO_SECTION, "No section", 15]]);
  assert.deepEqual([by.topSubject?.label, by.topSection?.label], ["Econ", "IB"]);
  assert.equal(by.subjects.reduce((sum, s) => sum + s.share, 0).toFixed(9), "1.000000000");
  assert.equal(by.subjects[3].share, 40 / 205);
  assert.deepEqual(filterChoices(gone, { range: "all" }), {
    sections: [{ id: "ib", label: "IB" }, { id: "sat", label: "SAT" }, { id: "was", label: "Term 1 (removed)" }, { id: NO_SECTION, label: "No section" }],
    subjects: [
      { id: "econ", label: "Econ", color: "#A63A2B" },
      { id: "math", label: "Math", color: "#2F4A8A" },
      { id: "read", label: "Reading", color: "#1F6B52" },
      { id: "hob", label: "Chess", color: "#855510" },
      { id: "old", label: "Latin (removed)", color: "#1E6478" },
    ],
  });
  assert.deepEqual(filterChoices(gone, { range: "all", sectionId: "sat" }).subjects.map((s) => s.id), ["read"]);
  ok("filters: section, subject and source together; removed subjects keep their time, merged ones do not show; the section a subject is in now");
}

// ---- 3. Overview: totals by the day the time was put on, sessions by the day they started; a session over midnight ----
{
  // 23:40 to 00:40 with 60 focused minutes, 20 before midnight; and a 30-minute one on the 20th with 6 idle and 4 distracted.
  const over = session("2026-12-20 23:40", { focus: 60, days: [["2026-12-20", 20], ["2026-12-21", 40]] });
  const short = session("2026-12-20 10:00", { focus: 30, idle: 6, distracted: 4, end: 40 });
  const data = dataOf([over, short]);
  const today = overview(data, { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual([today.totalS / 60, today.sessions, today.averageS, today.ratio, today.empty], [40, 0, null, null, false], "today holds its 40 minutes and no session");
  const before = overview(data, { range: "custom" }, range("2026-12-20", "2026-12-20"));
  assert.deepEqual([before.totalS / 60, before.sessions, (before.averageS ?? 0) / 60, before.ratio], [50, 2, 45, 0.9], "90 focused of 100 minutes");
  assert.deepEqual(before.today, { focusedS: 2400, goalS: 7200, streakDay: false }, "today against the goal is never filtered by range");
  assert.deepEqual(overview(data, { range: "today", subjectId: "math" }, range(TODAY, TODAY)).today.focusedS, 2400, "nor by subject");
  // Its run crosses midnight too: rhythm lays it on both days' hours, Sunday 23:00 and Monday 0:00.
  assert.deepEqual(cells(rhythm(data, ALL, range("2026-12-20", TODAY)).grid), [[1, 0, 40], [7, 10, 30], [7, 23, 20]]);
  // A first session that began before midnight and was credited after it: All holds it.
  const late = dataOf([session("2026-12-20 23:55", { focus: 30, days: [[TODAY, 30]] })]);
  assert.equal(firstCountedDay(late), TODAY);
  assert.deepEqual(resolveRange(late, ALL, ""), range("2026-12-20", TODAY));
  assert.equal(overview(late, ALL, range("2026-12-20", TODAY)).sessions, 1);
  // Streaks: a goal of 30 minutes; the 17th is missed and a freeze covers it, the 19th is a rest day, and today is not there yet.
  const streaky = dataOf([], {}, {
    "2026-12-14": { goal: 30, focused: 30 },
    "2026-12-15": { goal: 30, focused: 45 },
    "2026-12-16": { goal: 30, focused: 31 },
    "2026-12-17": { goal: 30, focused: 10, freeze: true },
    "2026-12-18": { goal: 30, focused: 30 },
    "2026-12-19": { goal: 0 },
    "2026-12-20": { goal: 30, focused: 60 },
    "2026-12-21": { goal: 30, focused: 5 },
  });
  assert.deepEqual(overview(streaky, { range: "today", source: "auto" }, range(TODAY, TODAY)).streak, { current: 5, best: 5 }, "a freeze and a rest day neither add nor break; not filtered");
  ok("overview: a day's own minutes against the sessions that started on it; over midnight; the ratio; streaks and today never filtered");
}

// ---- 4. Trend: days up to 92, weeks past that, the 7-day average where history starts, the goal line ----
{
  // 10 minutes on the 1st, 20 on the 2nd, on to 100 on the 10th.
  const sessions = Array.from({ length: 10 }, (_, i) => session(`2026-12-${String(i + 1).padStart(2, "0")} 10:00`, { focus: (i + 1) * 10 }));
  const data = dataOf(sessions, { today: "2026-12-10" });
  const t = trend(data, { range: "custom" }, range("2026-11-29", "2026-12-10"));
  assert.equal(t.unit, "day");
  assert.deepEqual(
    t.points.map((p) => [p.label, p.focusedS / 60, p.average === null ? null : p.average / 60, p.goalS === null ? null : p.goalS / 60]),
    [
      ["2026-11-29", 0, null, null],
      ["2026-11-30", 0, null, null],
      ["2026-12-01", 10, 10, 120],
      ["2026-12-02", 20, 15, 120],
      ["2026-12-03", 30, 20, 120],
      ["2026-12-04", 40, 25, 120],
      ["2026-12-05", 50, 30, 120],
      ["2026-12-06", 60, 35, 120],
      ["2026-12-07", 70, 40, 120],
      ["2026-12-08", 80, 50, 120],
      ["2026-12-09", 90, 60, 120],
      ["2026-12-10", 100, 70, 120],
    ],
    "the average holds 7 days once there are 7, and never days before the first",
  );
  assert.deepEqual(trend(data, { range: "custom" }, range("2026-12-09", "2026-12-10")).points.map((p) => (p.average ?? 0) / 60), [60, 70], "it reaches back before the range");
  const one = trend(data, { range: "custom", subjectId: "econ" }, range("2026-12-01", "2026-12-02"));
  assert.deepEqual(one.points.map((p) => p.goalS), [null, null], "no goal line while a subject is picked");
  // Filtered to a subject begun later, the average still counts the days from the garden's first.
  const late = dataOf([session("2026-12-01 10:00", { focus: 70 }), session("2026-12-04 10:00", { subject: "math", focus: 40 })], { today: "2026-12-10" });
  assert.equal((trend(late, { range: "custom", subjectId: "math" }, range("2026-12-04", "2026-12-04")).points[0].average ?? 0) / 60, 10, "40 minutes over 4 days");

  // 92 days are days; 93 are weeks. 2026-09-21 is a Monday and 92 days end on 2026-12-21.
  assert.deepEqual([buckets(range("2026-09-21", TODAY)).unit, buckets(range("2026-09-21", TODAY)).list.length], ["day", 92]);
  const weeks = buckets(range("2026-09-20", TODAY));
  assert.deepEqual([weeks.unit, weeks.list.length], ["week", 15]);
  assert.deepEqual([weeks.list[0], weeks.list[1], weeks.list[14]], [
    { from: "2026-09-20", to: "2026-09-20", label: "2026-09-20" },
    { from: "2026-09-21", to: "2026-09-27", label: "2026-09-21 to 2026-09-27" },
    { from: "2026-12-21", to: "2026-12-21", label: "2026-12-21" },
  ], "weeks run Monday to Sunday, the first and last cut to the range");
  // A week's average minutes a day: 70 + 140 over 7 days is 30; Sunday the 20th alone 45; this Monday so far 25.
  const weekly = dataOf(
    [session("2026-09-20 10:00", { focus: 45 }), session("2026-09-21 10:00", { focus: 70 }), session("2026-09-27 10:00", { focus: 140 }), session("2026-12-21 10:00", { focus: 25 })],
    {},
    { "2026-09-22": { goal: 60 }, "2026-09-27": { goal: 0 } },
  );
  const w = trend(weekly, { range: "custom" }, range("2026-09-20", TODAY));
  assert.deepEqual([0, 1, 2, 14].map((i) => w.points[i].focusedS / 60), [45, 30, 0, 25]);
  assert.deepEqual(w.points.map((p) => p.average), new Array(15).fill(null));
  assert.deepEqual([w.points[1].goalS, w.points[2].goalS], [3600, null], "the mean goal of the days on record: 120, 60 and 0 minutes");
  assert.equal(w.days.length, 93, "the calendar has every day");
  assert.deepEqual([w.days[0], w.days[92]], [{ date: "2026-09-20", focusedS: 2700 }, { date: TODAY, focusedS: 1500 }]);
  assert.equal(trend(dataOf([]), { range: "7d" }, range("2026-12-15", TODAY)).empty, true);
  ok("trend: 92 days as days, 93 as weeks (each its mean minutes a day); the 7-day average at the start of history; the goal line hides when filtered");
}

// ---- 5. Lock-in: bins at each edge ----
{
  const lengths = [4, 5, 9, 10, 14, 15, 24, 25, 39, 40, 59, 60, 89, 90, 200];
  let from = 0;
  const runs = lengths.map((len): RunIn => {
    const run: RunIn = [from, len, "idle"];
    from += len + 1;
    return run;
  });
  const s = session("2026-12-21 00:00", { runs });
  // One ms short of each edge falls in the bin below; a run with no time in it is no run.
  s.runs.push(...[5, 10, 15, 25, 40, 60, 90].map((m): [number, number, string] => [s.startedAt, s.startedAt + m * MIN - 1, "idle"]), [s.startedAt, s.startedAt, "idle"]);
  const v = lockin(dataOf([s]), { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual(v.bins, [
    { label: "Under 5", count: 2 },
    { label: "5 to 9", count: 3 },
    { label: "10 to 14", count: 3 },
    { label: "15 to 24", count: 3 },
    { label: "25 to 39", count: 3 },
    { label: "40 to 59", count: 3 },
    { label: "60 to 89", count: 3 },
    { label: "90 or more", count: 2 },
  ]);
  assert.deepEqual([v.runs, v.over25, v.over60, v.over90], [22, 11, 5, 2]);
  assert.deepEqual(pick(v.longest as NonNullable<typeof v.longest>, "seconds", "subject", "day"), { seconds: 12000, subject: "Econ", day: "2026-12-21" });
  // Two runs as long: the earliest. And the session's day decides, not the run's.
  const tie = dataOf([session("2026-12-20 23:00", { subject: "math", runs: [[0, 10, "idle"], [90, 50, "stop"]] }), session("2026-12-21 09:00", { focus: 50 })]);
  assert.equal(lockin(tie, ALL, range("2026-12-20", TODAY)).longest?.subject, "Math");
  assert.equal(lockin(tie, ALL, range(TODAY, TODAY)).runs, 1, "a run at 00:30 of a session begun the day before is the day before's");
  ok("lock-in: every bin edge, 25+, 60+ and 90+ runs, the longest and its tie");
}

// ---- 6. Blocked: by rule and day, reclaimed and given away ----
{
  // Focus 0 to 20, away 20 to 23, focus 23 to 40, away 40 to 44, focus 44 to 46, end at 50.
  const runs: RunIn[] = [[0, 20, "distract"], [23, 17, "distract"], [44, 2, "distract"]];
  const day = range(TODAY, TODAY);
  const after = (blocks: SessionIn["blocks"], end = 50): [number, number] => {
    const v = blocked(dataOf([session("2026-12-21 10:00", { runs, end, distracted: 7, blocks })]), { range: "today" }, day);
    return [v.reclaimedS / 60, v.givenAwayS / 60];
  };
  assert.deepEqual(after([["yt", 20, "back", 21]]), [3, 0], "pressed at 21, focused from 23: 3 of the 5 minutes to 26");
  assert.deepEqual(after([["yt", 40, "allow5", 41]]), [0, 3], "41 to 46 with focus from 44 to 46: 3 minutes given away");
  assert.deepEqual(after([["yt", 46, "back", 47]]), [0, 0], "nothing studied after it");
  assert.deepEqual(after([["yt", 46, "allow5", 48]]), [0, 2], "the session ends at 50, so 2 minutes and not 5");
  assert.deepEqual(after([["yt", 40, "back", 42]], 45), [1, 0], "ends at 45: focus from 44 on is 1 minute");
  assert.deepEqual(after([["yt", 49, "allow5", 51]]), [0, 0], "a press after the end gives nothing away");
  assert.deepEqual(after([["yt", 22, "back", null]]), [4, 0], "a row from before migration 006 is measured from when the overlay came up: 22 to 27");
  assert.deepEqual(after([["yt", 20, "ignored", null], ["yt", 40, null, null]]), [0, 0]);
  // Overlaps: Back at 21 and at 22 cover 21 to 27, with focus from 23: 4 minutes, not 3 + 4. Allow 5 at 41 and 43 cover 41 to 48: 7 less 2.
  assert.deepEqual(after([["yt", 20, "back", 21], ["dc", 21, "back", 22]]), [4, 0], "a minute two presses cover counts once");
  assert.deepEqual(after([["yt", 40, "allow5", 41], ["dc", 42, "allow5", 43]]), [0, 5]);
  // Back to work at 41 and Allow 5 min at 42: focus 44 to 46 is reclaimed, and what is not focus in 42 to 47 (3 minutes) is given away.
  assert.deepEqual(after([["yt", 40, "back", 41], ["dc", 41, "allow5", 42]]), [2, 3], "the two measures do not take from one another");
  assert.deepEqual(after([["yt", 20, "back", 21], ["yt", 40, "back", 41]]), [5, 0], "apart: 3 and 2");

  const data = dataOf(
    [
      session("2026-12-19 10:00", { runs, blocks: [["yt", 20, "back", 21], ["zz", 40, "ignored", null]] }),
      session("2026-12-20 23:50", { runs, blocks: [["dc", 20, "allow5", 21], ["yt", 40, null, null]] }),
      session("2026-12-21 10:00", { subject: "math", runs, blocks: [["dc", 20, "back", 21], ["cc", 40, "back", 41]] }),
    ],
    { rules: [{ id: "yt", label: "YouTube", deleted: false }, { id: "dc", label: "Discord", deleted: true }, { id: "cc", label: "Chess site", deleted: false }] },
  );
  const v = blocked(data, { range: "7d" }, range("2026-12-18", TODAY));
  assert.deepEqual([v.attempts, v.back, v.allow5, v.ignored], [6, 3, 1, 2], "one still showing counts with the ignored");
  assert.deepEqual(
    v.byRule.map((r) => [r.label, r.attempts, r.back, r.allow5, r.ignored]),
    [
      ["Discord (removed)", 2, 1, 1, 0],
      ["YouTube", 2, 1, 0, 1],
      ["(removed)", 1, 0, 0, 1],
      ["Chess site", 1, 1, 0, 0],
    ],
    "most first, a tie by name; a rule not listed is still counted",
  );
  assert.deepEqual(v.byDay.map((d) => [d.label, d.attempts]), [["2026-12-18", 0], ["2026-12-19", 2], ["2026-12-20", 2], ["2026-12-21", 2]], "an attempt after midnight is the day the session started");
  assert.deepEqual(blocked(data, { range: "7d", subjectId: "math" }, range("2026-12-18", TODAY)).attempts, 2);
  // Seven rules: the top 5. Past 92 days attempts add up by week.
  const many = dataOf([session("2026-12-21 10:00", { blocks: ["g", "f", "e", "d", "c", "b", "a", "a"].map((r) => [r, 1, "ignored", null]) })], { rules: ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id, label: id, deleted: false })) });
  assert.deepEqual(blocked(many, { range: "today" }, day).top.map((r) => r.id), ["a", "b", "c", "d", "e"]);
  const long = blocked(dataOf([session("2026-09-22 10:00", { blocks: [["yt", 1, "ignored", null]] }), session("2026-09-27 10:00", { blocks: [["yt", 1, "ignored", null], ["yt", 2, "ignored", null]] })]), ALL, range("2026-09-20", TODAY));
  assert.deepEqual([long.unit, long.byDay.length, long.byDay[1].attempts], ["week", 15, 3]);
  ok("blocked: by rule, top 5, by day; reclaimed and given away stop at the session's end and count an overlap once");
}

// ---- 7. Rhythm and distraction: hours, gaps, sleep, ties ----
{
  // Monday 09:50 to 11:10.
  const data = dataOf([session("2026-12-21 09:50", { focus: 80 })]);
  const v = rhythm(data, { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual(cells(v.grid), [[1, 9, 10], [1, 10, 60], [1, 11, 10]]);
  assert.deepEqual(v.best, [
    { hour: 10, label: "10:00 to 11:00", focusedS: 3600 },
    { hour: 9, label: "09:00 to 10:00", focusedS: 600 },
    { hour: 11, label: "11:00 to 12:00", focusedS: 600 },
  ], "a tie goes to the earlier hour");
  // Two weekdays' hours add up for the best hours.
  const both = rhythm(dataOf([session("2026-12-20 20:00", { focus: 25 }), session("2026-12-21 20:00", { focus: 25 }), session("2026-12-21 08:00", { focus: 40 })]), ALL, range("2026-12-20", TODAY));
  assert.deepEqual(both.best.map((b) => [b.hour, b.focusedS / 60]), [[20, 50], [8, 40]]);

  // Focus 10:00 to 10:30, a gap to 10:50, focus to 11:20, a gap to 11:30, focus to 11:40. 12 idle and 6 distracted minutes over 30 minutes of gaps: 12 and 6.
  const lost = distraction(dataOf([session("2026-12-21 10:00", { runs: [[0, 30, "idle"], [50, 30, "distract"], [90, 10, "stop"]], idle: 12, distracted: 6 })]), { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual(cells(lost.grid), [[1, 10, 12], [1, 11, 6]]);
  assert.deepEqual([lost.idleS, lost.distractedS, lost.sessions.length], [720, 360, 1]);
  // The first gap follows a run ended by sleep: all 18 minutes go on the other.
  const slept = distraction(dataOf([session("2026-12-21 10:00", { runs: [[0, 30, "sleep"], [50, 30, "distract"], [90, 10, "stop"]], idle: 12, distracted: 6 })]), { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual(cells(slept.grid), [[1, 11, 18]]);
  // Only sleep gaps: the time shows for the session and in no hour.
  const only = distraction(dataOf([session("2026-12-21 10:00", { runs: [[0, 30, "sleep"], [50, 30, "stop"]], idle: 5 })]), { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual([cells(only.grid), only.worst, only.idleS, only.empty], [[], [], 300, false]);
  // Idle, then a sleep, then study; and a sleep, then idle until Stop: the runs of no length around the sleep leave out the sleep alone.
  const before = distraction(dataOf([session("2026-12-20 22:00", { runs: [[0, 30, "idle"], [35, 0, "sleep"], [600, 30, "stop"]], idle: 5 })]), ALL, range("2026-12-20", TODAY));
  assert.deepEqual(cells(before.grid), [[7, 22, 5]], "not the hours asleep");
  const after = distraction(dataOf([session("2026-12-21 10:00", { runs: [[0, 30, "sleep"], [120, 0, "idle"]], end: 140, idle: 20 })]), { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual(cells(after.grid), [[1, 12, 20]], "not left off");
  // An auto session ends at its last STUDY sample; what stands after that is not part of it.
  const early = distraction(dataOf([session("2026-12-21 10:00", { source: "auto", runs: [[0, 30, "idle"], [40, 10, "idle"], [52, 0, "sleep"]], end: 50, idle: 10 })]), { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual(cells(early.grid), [[1, 10, 10]]);
  // Stopped while idle: the stretch after the last run holds it (11:00 to 11:15). A gap over an hour's edge is shared by length.
  const tail = distraction(dataOf([session("2026-12-21 10:00", { focus: 60, runs: [[0, 60, "idle"]], end: 75, idle: 15 })]), { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual(cells(tail.grid), [[1, 11, 15]]);
  const across = distraction(dataOf([session("2026-12-21 10:00", { runs: [[0, 40, "idle"], [100, 10, "stop"]], idle: 30 })]), { range: "today" }, range(TODAY, TODAY));
  assert.deepEqual(cells(across.grid), [[1, 10, 10], [1, 11, 20]], "40 idle-gap minutes to 11:40 hold 30: 20 and 40 of 60 minutes");
  // The worst 3, a tie to the earlier weekday and hour; a session with nothing lost is left out.
  const gap = (start: string, minutes: number): StatsSession => session(start, { runs: [[0, 10, "idle"], [10 + minutes, 10, "stop"]], idle: minutes });
  const worst = distraction(dataOf([gap("2026-12-20 09:00", 7), gap("2026-12-19 15:00", 5), gap("2026-12-18 15:00", 5), gap("2026-12-18 09:00", 5), gap("2026-12-17 09:00", 5), session("2026-12-21 09:00")]), ALL, range("2026-12-15", TODAY));
  assert.deepEqual(worst.worst, [
    { weekday: 7, hour: 9, label: "Sunday 09:00 to 10:00", lostS: 420 },
    { weekday: 4, hour: 9, label: "Thursday 09:00 to 10:00", lostS: 300 },
    { weekday: 5, hour: 9, label: "Friday 09:00 to 10:00", lostS: 300 },
  ]);
  assert.equal(worst.sessions.length, 5, "the one the clock drove has none and is left out");
  assert.deepEqual(worst.sessions.map((s) => s.day), ["2026-12-17", "2026-12-18", "2026-12-18", "2026-12-19", "2026-12-20"]);
  ok("rhythm and distraction: time laid on the hours it ran through; gaps by length, sleep left out; ties and the 3 worst and best");
}

// ---- 8. Clock changes in a pinned zone ----
{
  // New York, 2026-03-08: 02:00 becomes 03:00 (07:00 UTC). A run from 01:30 to 04:15 by the clock is 1 h 45 min long.
  pinZone("America/New_York");
  const spring = Date.UTC(2026, 2, 8, 6, 30);
  assert.deepEqual([machineTime.day(spring), machineTime.hour(spring), clockText(spring)], ["2026-03-08", 1, "01:30"]);
  assert.deepEqual([(machineTime.nextHour(spring) - spring) / MIN, machineTime.hour(machineTime.nextHour(spring))], [30, 3], "the hour after 01 is 03");
  const s = session(spring, { focus: 105, days: [["2026-03-08", 105]] });
  const data = dataOf([s], { today: "2026-03-08" });
  assert.deepEqual(cells(rhythm(data, { range: "today" }, range("2026-03-08", "2026-03-08")).grid), [[7, 1, 30], [7, 3, 60], [7, 4, 15]], "no time falls in the hour that never was");
  // 2026-11-01: 02:00 goes back to 01:00 (06:00 UTC). 00:30 to 02:10 by the clock is 2 h 40 min: hour 01 is lived twice and holds both.
  const autumn = Date.UTC(2026, 10, 1, 4, 30);
  const f = session(autumn, { focus: 160, days: [["2026-11-01", 160]] });
  const back = dataOf([f], { today: "2026-11-01" });
  assert.deepEqual(cells(rhythm(back, { range: "today" }, range("2026-11-01", "2026-11-01")).grid), [[7, 0, 30], [7, 1, 120], [7, 2, 10]]);
  // The days around both changes are still a day each, in days and in ranges: the 23-hour and the 25-hour day's late sessions are their own day's.
  const nights = dataOf([session(Date.UTC(2026, 2, 9, 3, 30), { days: [["2026-03-08", 30]] }), session(Date.UTC(2026, 2, 9, 4, 30), { days: [["2026-03-09", 30]] })], { today: "2026-03-09" });
  assert.equal(overview(nights, { range: "today" }, range("2026-03-09", "2026-03-09")).sessions, 1, "23:30 on the 8th and 00:30 on the 9th");
  assert.deepEqual(resolveRange(dataOf([], { today: "2026-03-10" }), { range: "7d" }, ""), range("2026-03-04", "2026-03-10"));
  assert.deepEqual(resolveRange(dataOf([], { today: "2026-11-03" }), { range: "7d" }, ""), range("2026-10-28", "2026-11-03"));
  assert.equal(trend(nights, { range: "7d" }, range("2026-03-03", "2026-03-09")).points.length, 7);
  // Lord Howe Island changes by half an hour (2026-04-05, 02:00 back to 01:30), Kathmandu stands at 5:45: hours still start on the local hour.
  pinZone("Australia/Lord_Howe");
  const howe = Date.UTC(2026, 3, 4, 14, 30);
  const half = dataOf([session(howe, { focus: 90, days: [["2026-04-05", 90]] })], { today: "2026-04-05" });
  assert.equal(clockText(howe), "01:30");
  assert.deepEqual(cells(rhythm(half, { range: "today" }, range("2026-04-05", "2026-04-05")).grid), [[7, 1, 60], [7, 2, 30]], "01:30 to 02:00 twice, then 02:00 on");
  pinZone("Asia/Kathmandu");
  const nepal = Date.UTC(2026, 11, 21, 4, 0);
  assert.deepEqual([clockText(nepal), (machineTime.nextHour(nepal) - nepal) / MIN], ["09:45", 15]);
  // The injected helper is what is used, not the machine: here a zone fixed 9 hours ahead, on a machine in New York.
  pinZone("America/New_York");
  const ahead: LocalTime = { day: (ms) => dayFromNumber(Math.floor((ms + 9 * HOUR) / (24 * HOUR))), hour: (ms) => Math.floor((ms + 9 * HOUR) / HOUR) % 24, weekHour: (ms) => (Math.floor((ms + 9 * HOUR) / HOUR) + 3 * 24) % 168, nextHour: (ms) => (Math.floor(ms / HOUR) + 1) * HOUR };
  const tokyo = dataOf([session("2026-12-20 16:00", { runs: [[0, 30, "idle"], [40, 10, "stop"]], idle: 10, days: [["2026-12-21", 40]] })]);
  const today = range(TODAY, TODAY);
  assert.deepEqual(cells(rhythm(tokyo, { range: "today" }, today, ahead).grid), [[1, 1, 40]]);
  assert.deepEqual(cells(distraction(tokyo, { range: "today" }, today, ahead).grid), [[1, 1, 10]]);
  assert.deepEqual([overview(tokyo, { range: "today" }, today, ahead).sessions, lockin(tokyo, { range: "today" }, today, ahead).runs, records(tokyo, ALL, ahead).longestSession?.day], [1, 2, TODAY]);
  assert.equal(overview(tokyo, { range: "today" }, today).sessions, 0, "in New York it was still the 20th");
  pinZone("UTC");
  ok("clock changes: New York in spring and autumn, Lord Howe's half hour, Kathmandu; days stay days; the local time given is the one used");
}

// ---- 9. Records: all time, ties to the earliest, the streak's dates ----
{
  const data = dataOf([
    session("2026-11-30 10:00", { focus: 60 }), // Monday
    session("2026-12-06 10:00", { subject: "math", focus: 60 }), // Sunday of the same week
    session("2026-12-07 10:00", { focus: 60 }), // the next Monday
    session("2026-12-09 10:00", { focus: 40, source: "auto" }),
    session("2026-12-09 18:00", { focus: 20, source: "auto" }),
  ]);
  const all = records(data, { range: "today" });
  assert.deepEqual(pick(all.longestSession as NonNullable<typeof all.longestSession>, "day", "focusedS", "subject"), { day: "2026-11-30", focusedS: 3600, subject: "Econ" }, "of three as long, the earliest");
  assert.deepEqual(all.bestDay, { date: "2026-11-30", focusedS: 3600 });
  assert.deepEqual(all.bestWeek, { from: "2026-11-30", to: "2026-12-06", focusedS: 7200 }, "both weeks hold 120 minutes: the first");
  assert.deepEqual(records(data, { range: "today", subjectId: "math" }).bestDay, { date: "2026-12-06", focusedS: 3600 });
  assert.deepEqual(records(data, { range: "today", source: "auto" }).bestWeek, { from: "2026-12-07", to: "2026-12-13", focusedS: 3600 });
  // Two streaks of 3: the first, with its freeze inside; the days are streak days only.
  const streaky = dataOf([], {}, {
    "2026-12-01": { goal: 30, focused: 30 },
    "2026-12-02": { goal: 30, focused: 5, freeze: true },
    "2026-12-03": { goal: 30, focused: 30 },
    "2026-12-04": { goal: 30, focused: 30 },
    "2026-12-05": { goal: 30, focused: 5 },
    "2026-12-06": { goal: 30, focused: 5 },
    "2026-12-19": { goal: 30, focused: 30 },
    "2026-12-20": { goal: 30, focused: 30 },
    "2026-12-21": { goal: 30, focused: 30 },
  });
  assert.deepEqual(records(streaky, { range: "all", source: "auto" }).longestStreak, { days: 3, from: "2026-12-01", to: "2026-12-04" }, "never filtered");
  assert.equal(records(dataOf([session("2026-12-21 10:00")]), ALL).longestStreak, null, "no goal reached, no streak");
  ok("records: longest session, best day and week, longest streak with its dates; the earliest on a tie; filtered by subject and source, never by range");
}

// ---- 10. Empty data ----
{
  const data = dataOf([]);
  const r = range("2026-12-15", TODAY);
  const q: StatsQuery = { range: "7d" };
  assert.deepEqual(overview(data, q, r), { empty: true, totalS: 0, sessions: 0, averageS: null, ratio: null, today: { focusedS: 0, goalS: 7200, streakDay: false }, streak: { current: 0, best: 0 } });
  assert.deepEqual(bySubject(data, q, r), { empty: true, totalS: 0, subjects: [], sections: [], topSubject: null, topSection: null });
  assert.deepEqual(trend(data, q, r).points.map((p) => [p.focusedS, p.average]), new Array(7).fill([0, null]));
  assert.deepEqual(pick(lockin(data, q, r), "empty", "runs", "longest"), { empty: true, runs: 0, longest: null });
  assert.deepEqual(pick(blocked(data, q, r), "empty", "attempts", "byRule", "reclaimedS", "givenAwayS"), { empty: true, attempts: 0, byRule: [], reclaimedS: 0, givenAwayS: 0 });
  assert.deepEqual(pick(rhythm(data, q, r), "empty", "best"), { empty: true, best: [] });
  assert.deepEqual(pick(distraction(data, q, r), "empty", "sessions", "worst"), { empty: true, sessions: [], worst: [] });
  assert.deepEqual(records(data, q), { empty: true, longestSession: null, bestDay: null, bestWeek: null, longestStreak: null });
  assert.equal(recordsCsv(records(data, q)), "Record,Minutes,Days,From,To,Subject\r\nLongest session,,,,,\r\nBest day,,,,,\r\nBest week,,,,,\r\nLongest streak,,,,,\r\n");
  assert.equal(subjectsCsv(bySubject(data, q, r)), "Subject,Section,Minutes,Percent\r\n");
  assert.doesNotMatch(overviewCsv(overview(data, q, r)), /NaN|Infinity|null/);
  // Rows a newer or broken garden could hold: a session of an unknown subject, with no runs.
  const odd = dataOf([session("2026-12-21 10:00", { subject: "nobody", runs: [], focus: 12, idle: 3, end: 15 })]);
  assert.deepEqual([bySubject(odd, q, r).subjects[0].label, lockin(odd, q, r).runs, cells(distraction(odd, q, r).grid)], ["(removed)", 0, [[1, 10, 3]]]);
  ok("empty data: every view says it is empty, and no NaN");
}

// ---- 11. CSV ----
{
  assert.deepEqual(
    ["Econ", "a,b", 'say "hi"', "two\r\nlines", "=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx", '=HYPERLINK("http://x","y")', "a=b", "", 1.5, 0, -3, null, NaN].map(csvCell),
    ["Econ", '"a,b"', '"say ""hi"""', '"two\r\nlines"', "'=1+1", "'+1", "'-1", "'@SUM(A1)", "'\tx", "\"'\rx\"", '"\'=HYPERLINK(""http://x"",""y"")"', "a=b", "", "1.5", "0", "-3", "", ""],
  );
  assert.equal(toCsv(["A", "B"], [["x", 1]]), "A,B\r\nx,1\r\n");
  const names = ["\u7ecf\u6d4e\u5b66", "Ti\u1ebfng Vi\u1ec7t", "\u0627\u0644\u0639\u0631\u0628\u064a\u0629", "=Econ, HL"];
  const data = dataOf(
    names.map((_, i) => session(`2026-12-21 0${i + 1}:00`, { subject: `x${i}`, focus: 40 - i * 10, runs: [[0, 40 - i * 10, "stop"]] })),
    { subjects: names.map((name, i) => ({ id: `x${i}`, sectionId: i === 0 ? "ib" : null, name, color: "#A63A2B", sort: i, archived: false, deleted: i === 1, points: 0 })) },
  );
  const day = range(TODAY, TODAY);
  const by = bySubject(data, ALL, day);
  assert.equal(
    subjectsCsv(by),
    `Subject,Section,Minutes,Percent\r\n${names[0]},IB,40,40\r\n${names[1]} (removed),No section,30,30\r\n${names[2]},No section,20,20\r\n"'=Econ, HL",No section,10,10\r\n`,
  );
  assert.equal(sectionsCsv(by), "Section,Minutes,Percent\r\nNo section,60,60\r\nIB,40,40\r\n");
  // Minutes to one decimal at most, dates as they are, nothing by locale.
  const s = session("2026-12-20 10:05", { runs: [[0, 1500, "distract"]], blocks: [["yt", 1, "back", 1], ["yt", 9, "allow5", 9]] });
  Object.assign(s, { focusedS: 90_100, idleS: 90, distractedS: 100, days: [["2026-12-20", 90_100]] });
  const d = dataOf([s], {}, { "2026-12-20": { goal: 75 } });
  const two = range("2026-12-20", TODAY);
  assert.equal(trendCsv(trend(d, ALL, two)), "Date,Minutes,7-day average,Goal minutes\r\n2026-12-20,1501.7,1501.7,75\r\n2026-12-21,0,750.8,120\r\n");
  assert.equal(calendarCsv(trend(d, ALL, two)), "Date,Weekday,Minutes\r\n2026-12-20,Sunday,1501.7\r\n2026-12-21,Monday,0\r\n");
  assert.equal(trendCsv(trend(d, ALL, range("2026-09-20", TODAY))).split("\r\n").slice(0, 3).join("|"), "From,To,Minutes a day,Goal minutes a day|2026-09-20,2026-09-20,0,|2026-09-21,2026-09-27,0,");
  assert.equal(runsCsv(lockin(d, ALL, two)).split("\r\n")[8], "90 or more,1");
  assert.equal(blockedRulesCsv(blocked(d, ALL, two)), "Rule,Attempts,Back to work,Allow 5 min,Ignored\r\nYouTube,2,1,1,0\r\n");
  assert.equal(blockedDaysCsv(blocked(d, ALL, two)), "Date,Attempts\r\n2026-12-20,2\r\n2026-12-21,0\r\n");
  assert.equal(afterBlockedCsv(blocked(d, ALL, two)), "Answer,Presses,Measure,Minutes\r\nBack to work,1,Reclaimed,5\r\nAllow 5 min,1,Given away,0\r\n");
  const hours = rhythmCsv(rhythm(d, ALL, two)).split("\r\n");
  assert.deepEqual([hours.length, hours[0], hours[1], hours[1 + 6 * 24 + 10]], [170, "Weekday,Hour,Focused minutes", "Monday,0,60", "Sunday,10,55"]);
  assert.equal(lostHoursCsv(distraction(d, ALL, two)).split("\r\n")[0], "Weekday,Hour,Lost minutes");
  assert.equal(lostSessionsCsv(distraction(d, ALL, two)), "Date,Started,Subject,Focused minutes,Idle minutes,Distracted minutes\r\n2026-12-20,10:05,Econ,1501.7,1.5,1.7\r\n");
  assert.equal(
    recordsCsv(records(d, ALL)),
    "Record,Minutes,Days,From,To,Subject\r\nLongest session,1501.7,,2026-12-20,2026-12-20,Econ\r\nBest day,1501.7,,2026-12-20,2026-12-20,\r\nBest week,1501.7,,2026-12-14,2026-12-20,\r\nLongest streak,,1,2026-12-20,2026-12-20,\r\n",
  );
  assert.equal(
    overviewCsv(overview(d, ALL, two)),
    "Measure,Value\r\nFocused minutes,1501.7\r\nSessions,1\r\nAverage session minutes,1501.7\r\nFocus percent,99.8\r\nMinutes today,0\r\nGoal minutes today,120\r\nCurrent streak days,1\r\nBest streak days,1\r\n",
  );
  for (const name of [csvName("trend", two), csvName("records", TODAY)]) assert.match(name, /^tilth-[a-z0-9-]+\.csv$/);
  assert.equal(csvName("trend", two), "tilth-trend-2026-12-20-to-2026-12-21.csv");
  ok("CSV: RFC 4180 quoting, CRLF, formulas held back, Chinese, Vietnamese and Arabic names whole, dates and minutes plain");
}

// ---- 11b. Rows from the store's own samples: sleep beside idle time, and a garden not read for days ----
{
  let now = 0;
  let n = 0;
  const open = (start: string): DevStore => {
    now = utc(start);
    const disk = new Map<string, string>();
    return new DevStore({
      storage: { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => void disk.set(k, v) },
      clock: () => now,
      random: (k) => Uint8Array.from({ length: k }, () => (n++ * 37) & 255),
    });
  };
  const STUDY = { app: "chrome.exe", title: "Notes - Google Docs", idleS: 0 };
  const AWAY = { ...STUDY, idleS: 900 };
  /** Samples every 5 s until `end`, that one included. */
  const until = (store: DevStore, end: string, sample: typeof STUDY): void => {
    for (; now <= utc(end); now += 5_000) store.sample(sample);
    now = utc(end);
  };
  // Study 22:00 to 22:30, idle to 22:35, asleep to 08:00, study to 08:30: the 5 idle minutes were lost at 22:30, not over the night.
  const night = open("2026-12-20 21:00");
  const econ = await night.createSubject("Econ", null);
  now = utc("2026-12-20 22:00");
  await night.startSession(econ.id);
  until(night, "2026-12-20 22:30", STUDY);
  now += 5_000;
  until(night, "2026-12-20 22:35", AWAY);
  now = utc("2026-12-21 08:00");
  until(night, "2026-12-21 08:30", STUDY);
  await night.stopSession();
  // Study 13:00 to 13:30, asleep to 15:00, idle until Stop at 15:20: those 20 minutes were lost from 15:00.
  now = utc("2026-12-21 13:00");
  await night.startSession(econ.id);
  until(night, "2026-12-21 13:30", STUDY);
  now = utc("2026-12-21 15:00");
  until(night, "2026-12-21 15:20", AWAY);
  await night.stopSession();
  const slept = distraction(await night.getStats(), ALL, range("2026-12-20", TODAY));
  assert.deepEqual(slept.sessions.map((s) => [s.focusedS, s.idleS]), [[3600, 300], [1800, 1200]]);
  assert.deepEqual(slept.worst.map((w) => [w.label, Math.round(w.lostS)]), [["Monday 15:00 to 16:00", 1200], ["Sunday 22:00 to 23:00", 300]], "no hour asleep, and none left off");
  assert.equal(lockin(await night.getStats(), ALL, range("2026-12-20", TODAY)).runs, 3, "the marks of a sleep are no runs");

  // Goals of 10 minutes Monday to Wednesday, rest days after. 30 minutes on each of 1 to 3 June 2026, and the garden next read on the 7th.
  const away = open("2026-06-01 09:00");
  const maths = await away.createSubject("Maths", null);
  for (let d = 1; d <= 7; d++) await away.setSetting(`goal.${d}`, d <= 3 ? "10" : "0");
  for (const day of ["2026-06-01", "2026-06-02", "2026-06-03"]) {
    now = utc(`${day} 10:00`);
    await away.startSession(maths.id);
    until(away, `${day} 10:30`, STUDY);
    await away.stopSession();
  }
  now = utc("2026-06-07 12:00");
  const unread = await away.getStats();
  assert.deepEqual(overview(unread, ALL, range("2026-06-01", "2026-06-07")).streak, { current: 3, best: 3 }, "rest days by the user's own goals");
  assert.equal(records(unread, ALL).longestStreak?.days, 3);
  // A week on, Monday was missed and its week's freeze covers it.
  now = utc("2026-06-09 12:00");
  const missed = await away.getStats();
  assert.deepEqual(missed.daily.filter((d) => d.freezeUsed).map((d) => d.date), ["2026-06-08"]);
  assert.deepEqual(overview(missed, ALL, range("2026-06-01", "2026-06-09")).streak, { current: 3, best: 3 });
  const read = await away.getGarden();
  assert.deepEqual([read.streak.current, read.streak.best], [3, 3], "as the garden says once it is read");
  assert.deepEqual((await away.getStats()).daily, missed.daily, "which leaves the same days");
  ok("the store's own rows: idle time before and after a sleep on its own hours; the streak by the user's goals and freezes when the garden was not read for days");
}

// ---- 12. The dev store's rows: a seeded history agrees with its own daily rows and streak; the garden's numbers ----
{
  const text = new Map<string, string>();
  let n = 0;
  const now = utc("2026-12-21 21:00");
  const files: [string, string, string][] = [];
  const newStore = (disk: Map<string, string>): DevStore =>
    new DevStore({
      storage: { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => void disk.set(k, v) },
      clock: () => now,
      random: (k) => Uint8Array.from({ length: k }, () => (n++ * 37) & 255),
      saveFile: (name, body, type) => {
        files.push([name, body, type]);
        return name;
      },
    });
  const store = newStore(text);
  const filled = store.demoStats(200, 7);
  assert.ok(filled.sessions > 200 && filled.focusedMinutes > 5000 && (filled.from ?? "") >= "2026-06-05", JSON.stringify(filled));
  assert.throws(() => store.demoStats(30, 1), /no sessions/, "never over sessions already there");
  const data = await store.getStats();
  const r = resolveRange(data, ALL, "") as StatsRange;
  // With no filter a day adds up to its daily row, and every other sum to the same total.
  const t = trend(data, ALL, r);
  const daily = new Map(data.daily.map((d) => [d.date, d.focusedS]));
  for (const d of t.days) assert.equal(d.focusedS, daily.get(d.date) ?? 0, `${d.date} adds up to its row`);
  const total = data.daily.reduce((sum, d) => sum + d.focusedS, 0);
  const o = overview(data, ALL, r);
  assert.deepEqual([o.totalS, bySubject(data, ALL, r).totalS, o.sessions], [total, total, data.sessions.length]);
  assert.equal(filled.sessions, data.sessions.length);
  // Parts add up to the whole: by source, and by section.
  for (const parts of [[{ source: "manual" }, { source: "auto" }], [...data.sections.map((s) => ({ sectionId: s.id })), { sectionId: NO_SECTION }]] as Partial<StatsQuery>[][])
    assert.equal(parts.reduce((sum, p) => sum + overview(data, { range: "all", ...p }, r).totalS, 0), total);
  // The runs hold the focused time, so the rhythm grid does too; the lost time is laid whole wherever a session has a gap that is not sleep.
  const runMs = data.sessions.reduce((sum, s) => sum + s.runs.reduce((x, run) => x + run[1] - run[0], 0), 0);
  assert.equal(Math.round(rhythm(data, ALL, r).grid.flat().reduce((a, b) => a + b, 0)), Math.round(runMs / 1000));
  assert.equal(lockin(data, ALL, r).runs, data.sessions.reduce((sum, s) => sum + s.runs.length, 0));
  const lost = distraction(data, ALL, r);
  assert.ok(Math.abs(lost.grid.flat().reduce((a, b) => a + b, 0) - lost.idleS - lost.distractedS) < 1, "every lost second is laid once");
  const garden = await store.getGarden();
  assert.deepEqual(o.streak, { current: garden.streak.current, best: garden.streak.best });
  assert.equal(records(data, ALL).longestStreak?.days, garden.streak.best);
  assert.deepEqual(o.today, { focusedS: garden.today.focusedS, goalS: garden.today.goalS, streakDay: garden.today.streakDay });
  assert.equal(garden.inboxCount, 2);
  const b = blocked(data, ALL, r);
  assert.ok(b.attempts > 100 && b.back > b.allow5 && b.reclaimedS > 0 && b.givenAwayS > 0 && b.reclaimedS <= b.back * 300 && b.givenAwayS <= b.allow5 * 300);
  assert.ok(data.subjects.some((s) => s.deleted) && bySubject(data, ALL, r).subjects.some((s) => s.label.endsWith("(removed)")));
  // The same seed and clock give the same history; another seed another.
  n = 0;
  const again = newStore(new Map());
  again.demoStats(200, 7);
  assert.deepEqual((await again.getStats()).sessions.map((s) => s.runs), data.sessions.map((s) => s.runs));
  const other = newStore(new Map());
  other.demoStats(200, 8);
  assert.notDeepEqual((await other.getStats()).sessions.map((s) => s.runs), data.sessions.map((s) => s.runs));

  // Records' own streak walk against streakOf on random goal histories, freezes pending included.
  let x = 0x2545f491;
  const rand = (): number => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 2 ** 32;
  };
  for (let round = 0; round < 300; round++) {
    const rows = Array.from({ length: 1 + Math.floor(rand() * 60) }, (_, i) => ({ date: addDays(TODAY, -i), focusedS: rand() < 0.75 ? 1800 : Math.floor(rand() * 900), goalS: rand() < 0.1 ? 0 : 1800 }))
      .map((d) => ({ ...d, streakDay: d.goalS > 0 && d.focusedS >= d.goalS, freezeUsed: false }))
      .reverse();
    const walk = records({ ...dataOf([]), daily: rows }, ALL).longestStreak;
    const { best } = streakOf(TODAY, rows, [30, 30, 30, 30, 30, 30, 30]);
    assert.equal(walk?.days ?? 0, best);
    if (walk) assert.ok(rows.find((d) => d.date === walk.from)?.streakDay && rows.find((d) => d.date === walk.to)?.streakDay && mondayOf(walk.from) <= mondayOf(walk.to));
  }

  // The Garden view: the tree's height and every limb of each branch.
  const g = gardenStats(garden);
  assert.deepEqual([g.points, g.plants, g.branches.length], [garden.totalPoints, garden.plants.length, garden.subjects.length]);
  assert.deepEqual(g.species.map((s) => [s.rarity, s.total]), [["common", 6], ["uncommon", 6], ["rare", 5], ["epic", 4], ["legendary", 3]]);
  assert.equal(g.species.reduce((sum, s) => sum + s.found, 0), garden.unlocks.filter((u) => u.kind === "species").length);
  assert.deepEqual(g.animals.filter((a) => a.unlocked).map((a) => a.id).sort(), garden.unlocks.filter((u) => u.kind === "animal").map((u) => u.ref).sort());
  assert.ok(g.branches.every((y) => y.length > 0 && y.limbs >= 1 && y.limbs <= 13));
  const bare: Garden = { ...garden, seed: 7, totalPoints: 100, sections: [], plants: [], unlocks: [], subjects: [{ ...garden.subjects[0], id: "a", name: "A", points: 25 }, { ...garden.subjects[0], id: "b", name: "B", points: 0, sort: 9 }] };
  const small = gardenStats(bare);
  // 0.17 * sqrt(100) with the sprout's 0.45 blended in; a branch of 0.2 * sqrt(25) with no fork yet.
  assert.deepEqual([small.treeHeight.toFixed(3), small.branches.map((y) => [y.label, y.length.toFixed(3), y.limbs])], [Math.sqrt(0.45 ** 2 + 1.7 ** 2).toFixed(3), [["A", "1.000", 1], ["B", "0.000", 0]]]);
  assert.equal(branchesCsv(small), "Subject,Branch length,Limbs\r\nA,1,1\r\nB,0,0\r\n");
  assert.equal(speciesCsv(small).split("\r\n")[5], "legendary,0,3");
  assert.equal(animalsCsv(small).split("\r\n")[1], "Snail,1,No");
  // Decorations: a row for each in the CSV, a line for each name in the view.
  assert.deepEqual(small.decorGroups.slice(0, 3), [
    { name: "Bench", here: 0, total: 1, nextHours: 30 },
    { name: "Lantern", here: 0, total: 16, nextHours: 50 },
    { name: "Fence", here: 0, total: 1, nextHours: 60 },
  ]);
  assert.deepEqual(small.decorGroups.map((d) => d.name), ["Bench", "Lantern", "Fence", "Pond", "Birdbath", "Beehive"], "one line a name, in the order they are earned");
  const earned = (n: number): Garden => ({
    ...bare,
    // An animal and a species under a decoration's id are not that decoration.
    unlocks: [...DECOR_CATALOG.decorations.slice(0, n).map((d, i) => ({ kind: "decor" as const, ref: d.id, at: i })), { kind: "animal", ref: "beehive", at: 0 }, { kind: "species", ref: "beehive", at: 0 }],
  });
  const some = gardenStats(earned(8));
  assert.deepEqual(some.decorGroups.map((d) => [d.here, d.nextHours]), [[1, null], [3, 130], [1, null], [1, null], [1, null], [1, null]], "8 earned: three of them lanterns, the next at 130 hours");
  assert.deepEqual(gardenStats(earned(4)).decorGroups.map((d) => [d.here, d.nextHours]), [[1, null], [1, 110], [1, null], [1, null], [0, 80], [0, 90]]);
  assert.ok(gardenStats(earned(DECOR_CATALOG.decorations.length)).decorGroups.every((d) => d.here === d.total && d.nextHours === null));
  const rows = decorationsCsv(some).split("\r\n");
  assert.deepEqual([rows.length, rows[0], rows[1], rows[8], rows[9], rows[21], rows[22]], [23, "Decoration,Unlocks at hours,Unlocked", "Bench,30,Yes", "Lantern,120,Yes", "Lantern,130,No", "Lantern,250,No", ""]);
  assert.deepEqual(some.animals.filter((a) => a.unlocked), [], "decorations do not unlock animals");
  assert.equal(csvName("decorations", TODAY), `tilth-decorations-${TODAY}.csv`);
  ok(`a seeded history of ${filled.sessions} sessions through the dev store: days add up to their rows, parts to the whole, streaks agree; the garden's numbers`);
}

// ---- 13. Speed: 5 years, 8,000 sessions, 40,000 runs ----
{
  pinZone("America/New_York");
  const first = dayNumber(TODAY) - 5 * 365;
  const subjects = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, sectionId: i % 3 === 0 ? null : `c${i % 3}`, name: `Subject ${i}`, color: "#A63A2B", sort: i, archived: false, deleted: i === 11, points: 0 }));
  const sessions = Array.from({ length: 8000 }, (_, i) => {
    const day = first + Math.floor((i * (5 * 365)) / 8000);
    const start = day * 24 * HOUR + (13 + (i % 9)) * HOUR + (i % 60) * MIN;
    return session(start, {
      subject: `s${(i * 7) % 12}`,
      source: i % 3 ? "manual" : "auto",
      runs: Array.from({ length: 5 }, (_, r): RunIn => [r * 26, 5 + ((i + r) % 20), ["idle", "distract", "sleep", "idle", "stop"][r]]),
      idle: 6,
      distracted: 4,
      blocks: [["yt", 27, "back", 28], ["dc", 50, "allow5", 51]],
    });
  });
  const data = dataOf(sessions, { subjects, sections: ["c1", "c2"].map((id, i) => ({ id, name: id, sort: i, deleted: false })) });
  assert.equal(sessions.reduce((sum, s) => sum + s.runs.length, 0), 40_000);
  const filtered: StatsQuery = { range: "all", sectionId: "c1", source: "manual" };
  const r = resolveRange(data, ALL, "") as StatsRange;
  const views: [string, (q: StatsQuery) => unknown][] = [
    ["range", (q) => resolveRange(data, q, "")],
    ["choices", (q) => filterChoices(data, q)],
    ["overview", (q) => overview(data, q, r)],
    ["bySubject", (q) => bySubject(data, q, r)],
    ["trend", (q) => trend(data, q, r)],
    ["lockin", (q) => lockin(data, q, r)],
    ["blocked", (q) => blocked(data, q, r)],
    ["rhythm", (q) => rhythm(data, q, r)],
    ["distraction", (q) => distraction(data, q, r)],
    ["records", (q) => records(data, q)],
  ];
  const report: string[] = [];
  for (const [name, view] of views) {
    let worst = 0;
    const yards = Array.from({ length: 5 }, yardstick);
    for (const q of [ALL, filtered]) {
      const times = Array.from({ length: 7 }, () => {
        const from = performance.now();
        view(q);
        return performance.now() - from;
      }).sort((a, b) => a - b);
      worst = Math.max(worst, times[3]);
    }
    assert.ok(worst < 50 * slowness(yards), `${name} takes ${worst.toFixed(1)} ms on 5 years of data`);
    report.push(`${name} ${worst.toFixed(1)}`);
  }
  pinZone("UTC");
  ok(`speed on 5 years (8,000 sessions, 40,000 runs), median ms: ${report.join(", ")}`);
}

console.log("check:stats passed");
