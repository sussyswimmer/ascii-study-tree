// The Stats screen's counting (spec 2.10 "How P6 counts"): ranges, filters, and every view's numbers from the rows get_stats() gives (types.ts StatsData),
// with the CSV of each chart. Pure: no I/O and no clock. Local time comes in as a LocalTime, by default this machine's zone, so scripts/check-stats.ts can
// pin zones and clock changes. The app and the dev store send the same rows, so they cannot count differently.
//
// Every view is view(data, query, range, local?) with the range resolveRange gives; records take no range (they always look at all time) and gardenStats
// reads the Garden. Each result has `empty`: nothing in its range, so the screen says so and draws no axes. Amounts end in S and are seconds.
//
// Rules decided here where the spec leaves a choice, [DEFAULT]s until the owner changes them:
// - All starts at the first day with counted time, or on the day an earlier counted session started, if that is before it (a first session that began at
//   23:55 is credited after midnight, and All must still hold it). Term and Custom never reach before 1970 or after today, so a year half typed asks for
//   a few thousand days and not for a million; a custom range that starts after today is no range.
// - A subject or section that was deleted is named "(removed)". `sectionId: NO_SECTION` picks the subjects in no section.
// - The 7-day average belongs to a chart of days. A point that is a week is a mean of its days already, so its `average` is null. A week cut by the
//   range is averaged over the days the range holds, and its goal over those days that have one.
// - A run that holds no time (one lone sample) is no run: it is counted in no bin.
// - Blocked attempts by day use the trend's days and weeks (a week's attempts added up). An attempt belongs to the day its session started on.
// - A minute that two presses of the same button both cover (Back to work twice in 5 minutes) is counted once, so no more is reclaimed than was studied.
// - Lost time is laid on every stretch of a session outside its runs: between them, before the first and after the last (a session stopped while idle has
//   its idle time there). A stretch that follows a run ended by sleep is left out. The engine leaves a run of no length where a sleep began with no run
//   open, and where idle or distracted samples came after one (engine-rules.ts), so what is left out is the sleep alone.
// - The streaks go by the days the store gives: every past day since the first counted one is among them with its own goal, so the goals passed to
//   streakOf are never used.
// - Sessions with no idle and no distracted time are left out of Distraction: the rows do not say whether the clock or the samples drove a session, and
//   the clock's have none.
// - Ties: subjects in tree order; rules by name; hours the earliest; records the earliest.

import { treeShape } from "../render/tree.ts";
import { cmpText } from "./classify.ts";
import { isDay } from "./engine-rules.ts";
import { addDays, type Day, dayFromNumber, dayNumber, DEFAULT_GOALS, inTreeOrder, localDateOf, mondayOf, streakOf, weekdayOf } from "./garden-rules.ts";
import { ANIMAL_CATALOG, DECOR_CATALOG, RARITIES, type Rarity, SPECIES_CATALOG } from "./plant-rules.ts";
import type { Garden, StatsData, StatsSession } from "./types.ts";

// ---- local time ----

const HOUR_MS = 3_600_000;

export interface LocalTime {
  /** The local calendar date of a time. */
  day(ms: number): Day;
  /** The local hour of a time, 0 to 23. */
  hour(ms: number): number;
  /** The local hour of the week: 0 is Monday 00:00 to 01:00, 167 Sunday 23:00 to 24:00. One look at the clock, for the hour grids. */
  weekHour(ms: number): number;
  /** When the next local hour starts: always after `ms`, at most an hour on. */
  nextHour(ms: number): number;
}

/** This machine's zone. Clocks change on a local hour, so the offset at `ms` holds until the next one starts. */
export const machineTime: LocalTime = {
  day: localDateOf,
  hour: (ms) => new Date(ms).getHours(),
  weekHour: (ms) => {
    const at = new Date(ms);
    return ((at.getDay() + 6) % 7) * 24 + at.getHours();
  },
  nextHour: (ms) => {
    const local = ms - new Date(ms).getTimezoneOffset() * 60_000;
    return ms + HOUR_MS - (((local % HOUR_MS) + HOUR_MS) % HOUR_MS);
  },
};

const two = (n: number): string => String(n).padStart(2, "0");
/** A time as "HH:MM" on the local clock, 24 hours. */
export function clockText(ms: number, local: LocalTime = machineTime): string {
  const left = Math.ceil((local.nextHour(ms) - ms) / 60_000);
  return `${two(local.hour(ms))}:${two(Math.min(59, Math.max(0, 60 - left)))}`;
}

/** Monday first, as the grids are. */
export const WEEKDAYS: readonly string[] = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
/** "14:00 to 15:00". */
export const hourText = (hour: number): string => `${two(hour)}:00 to ${two(hour + 1)}:00`;

// ---- ranges and filters ----

export interface StatsQuery {
  range: "today" | "7d" | "30d" | "term" | "all" | "custom";
  /** custom only. */
  from?: string;
  to?: string;
  /** Left out or null: every section. NO_SECTION: the subjects in none. */
  sectionId?: string | null;
  subjectId?: string | null;
  source?: "manual" | "auto" | null;
}
/** Whole local days, both ends included. */
export interface StatsRange {
  from: Day;
  to: Day;
}

export const NO_SECTION = "";
const EARLIEST: Day = "1970-01-01";
const later = (a: Day, b: Day): Day => (a > b ? a : b);
const earlier = (a: Day, b: Day): Day => (a < b ? a : b);

/** The first day with counted time, or null when there is none. */
export function firstCountedDay(data: StatsData): Day | null {
  let first: Day | null = null;
  const see = (day: Day): void => {
    if (first === null || day < first) first = day;
  };
  for (const d of data.daily) if (d.focusedS > 0) see(d.date);
  for (const s of data.sessions) for (const [day, secs] of s.days) if (secs > 0) see(day);
  return first;
}

/** The days a query asks for, or null when it cannot say yet: no term date set, or a custom range that is incomplete, reversed or all in the future. */
export function resolveRange(data: StatsData, query: StatsQuery, term: string | null | undefined, local: LocalTime = machineTime): StatsRange | null {
  const today = data.today;
  switch (query.range) {
    case "today":
      return { from: today, to: today };
    case "7d":
      return { from: addDays(today, -6), to: today };
    case "30d":
      return { from: addDays(today, -29), to: today };
    case "term":
      return isDay(term) && term <= today ? { from: later(term, EARLIEST), to: today } : null;
    case "all": {
      let from = earlier(firstCountedDay(data) ?? today, today);
      // Sessions are in order of their start, so the first is the earliest.
      if (data.sessions.length > 0) from = earlier(from, local.day(data.sessions[0].startedAt));
      return { from, to: today };
    }
    case "custom":
      if (!isDay(query.from) || !isDay(query.to) || query.from > query.to || query.from > today || query.to < EARLIEST) return null;
      return { from: later(query.from, EARLIEST), to: earlier(query.to, today) };
  }
}

/** Whether a section, subject or source is picked: the goal line hides then. */
export const isFiltered = (query: StatsQuery): boolean => (query.sectionId ?? null) !== null || (query.subjectId ?? null) !== null || (query.source ?? null) !== null;

type StatsSubject = StatsData["subjects"][number];
const inSection = (subject: StatsSubject | undefined, sectionId: string): boolean => (subject?.sectionId ?? NO_SECTION) === sectionId;

/** The query with another section picked (null: every section). A subject outside it is cleared. */
export function pickSection(data: StatsData, query: StatsQuery, sectionId: string | null): StatsQuery {
  const next: StatsQuery = { ...query, sectionId };
  if (sectionId !== null && query.subjectId && !inSection(data.subjects.find((s) => s.id === query.subjectId), sectionId)) next.subjectId = null;
  return next;
}

const named = (row: { name: string; deleted: boolean }): string => (row.deleted ? `${row.name} (removed)` : row.name);
const UNKNOWN_SUBJECT = "(removed)";

/** What the filters can offer: sections and, within the section picked, subjects, both in tree order, deleted ones last and only when they have time. */
export function filterChoices(data: StatsData, query: StatsQuery): { sections: { id: string; label: string }[]; subjects: { id: string; label: string; color: string }[] } {
  const studied = new Set(data.sessions.map((s) => s.subjectId));
  const offered = orderedSubjects(data).filter((s) => !s.deleted || studied.has(s.id));
  const sections = [...data.sections]
    .sort((a, b) => Number(a.deleted) - Number(b.deleted) || a.sort - b.sort || cmpText(a.id, b.id))
    .filter((c) => !c.deleted || offered.some((s) => s.sectionId === c.id))
    .map((c) => ({ id: c.id, label: named(c) }));
  if (sections.length > 0 && offered.some((s) => s.sectionId === null)) sections.push({ id: NO_SECTION, label: "No section" });
  const section = query.sectionId ?? null;
  return { sections, subjects: offered.filter((s) => section === null || inSection(s, section)).map((s) => ({ id: s.id, label: named(s), color: s.color })) };
}

/** Subjects in the tree's order, deleted ones after the rest. */
function orderedSubjects(data: StatsData): StatsSubject[] {
  const byId = [...data.subjects].sort((a, b) => cmpText(a.id, b.id));
  const sections = [...data.sections].sort((a, b) => cmpText(a.id, b.id));
  return [...inTreeOrder(sections.filter((s) => !s.deleted), byId.filter((s) => !s.deleted)), ...inTreeOrder(sections, byId.filter((s) => s.deleted))];
}

/** The counted sessions of the section, subject and source picked, of any day. */
function chosen(data: StatsData, query: StatsQuery): readonly StatsSession[] {
  if (!isFiltered(query)) return data.sessions;
  const section = query.sectionId ?? null;
  const subject = query.subjectId ?? null;
  const source = query.source ?? null;
  const wanted = section === null ? null : new Set(data.subjects.filter((s) => inSection(s, section)).map((s) => s.id));
  return data.sessions.filter((s) => (wanted === null || wanted.has(s.subjectId)) && (subject === null || s.subjectId === subject) && (source === null || s.source === source));
}

type Started = { session: StatsSession; day: Day };
/** The chosen sessions that started in the range, each with its day. */
function startedIn(data: StatsData, query: StatsQuery, range: StatsRange, local: LocalTime): Started[] {
  const out: Started[] = [];
  for (const session of chosen(data, query)) {
    const day = local.day(session.startedAt);
    if (day >= range.from && day <= range.to) out.push({ session, day });
  }
  return out;
}

/** Focused seconds on each day, from what each session put on it. */
function focusByDay(sessions: readonly StatsSession[]): Map<Day, number> {
  const out = new Map<Day, number>();
  for (const s of sessions) for (const [day, secs] of s.days) out.set(day, (out.get(day) ?? 0) + secs);
  return out;
}

const within = (day: Day, range: StatsRange): boolean => day >= range.from && day <= range.to;
const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);

// ---- overview ----

export interface Overview {
  empty: boolean;
  /** Focused time on the range's days. */
  totalS: number;
  /** Sessions that started in the range, their mean focused time, and focused over focused, idle and distracted time (0 to 1). null: no sessions. */
  sessions: number;
  averageS: number | null;
  ratio: number | null;
  /** Never filtered. */
  today: { focusedS: number; goalS: number; streakDay: boolean };
  streak: { current: number; best: number };
}

export function overview(data: StatsData, query: StatsQuery, range: StatsRange, local: LocalTime = machineTime): Overview {
  let totalS = 0;
  for (const s of chosen(data, query)) for (const [day, secs] of s.days) if (within(day, range)) totalS += secs;
  const started = startedIn(data, query, range, local);
  let focused = 0;
  let lost = 0;
  for (const { session } of started) {
    focused += session.focusedS;
    lost += session.idleS + session.distractedS;
  }
  const row = data.daily.find((d) => d.date === data.today);
  // Every past day has a row by now (the store writes them when it reads the garden), so the goals given here are only a stand-in.
  const { current, best } = streakOf(data.today, data.daily, DEFAULT_GOALS);
  return {
    empty: totalS === 0 && started.length === 0,
    totalS,
    sessions: started.length,
    averageS: started.length > 0 ? focused / started.length : null,
    ratio: focused + lost > 0 ? focused / (focused + lost) : null,
    today: { focusedS: row?.focusedS ?? 0, goalS: row?.goalS ?? 0, streakDay: row?.streakDay ?? false },
    streak: { current, best },
  };
}

// ---- time by subject ----

export interface SubjectTime {
  id: string;
  label: string;
  color: string;
  /** Its section's label, or "No section". */
  section: string;
  deleted: boolean;
  focusedS: number;
  /** Of the total, 0 to 1. */
  share: number;
}
export interface SectionTime {
  /** NO_SECTION for the subjects in none. */
  id: string;
  label: string;
  focusedS: number;
  share: number;
}
export interface BySubject {
  empty: boolean;
  totalS: number;
  /** Most time first; only those with time in the range. */
  subjects: SubjectTime[];
  sections: SectionTime[];
  topSubject: SubjectTime | null;
  topSection: SectionTime | null;
}

export function bySubject(data: StatsData, query: StatsQuery, range: StatsRange): BySubject {
  const time = new Map<string, number>();
  for (const s of chosen(data, query)) for (const [day, secs] of s.days) if (within(day, range)) time.set(s.subjectId, (time.get(s.subjectId) ?? 0) + secs);
  const totalS = sum([...time.values()]);
  const sectionOf = new Map(data.sections.map((s) => [s.id, named(s)]));
  const subjects: SubjectTime[] = [];
  const sections = new Map<string, SectionTime>();
  const add = (id: string, label: string, color: string, sectionId: string | null, deleted: boolean): void => {
    const focusedS = time.get(id) ?? 0;
    if (focusedS <= 0) return;
    const section = (sectionId !== null ? sectionOf.get(sectionId) : undefined) ?? "No section";
    subjects.push({ id, label, color, section, deleted, focusedS, share: focusedS / totalS });
    const key = sectionId !== null && sectionOf.has(sectionId) ? sectionId : NO_SECTION;
    const kept = sections.get(key) ?? { id: key, label: section, focusedS: 0, share: 0 };
    kept.focusedS += focusedS;
    kept.share = kept.focusedS / totalS;
    sections.set(key, kept);
  };
  for (const s of orderedSubjects(data)) add(s.id, named(s), s.color, s.sectionId, s.deleted);
  const known = new Set(data.subjects.map((s) => s.id));
  for (const id of time.keys()) if (!known.has(id)) add(id, UNKNOWN_SUBJECT, "#808080", null, true);
  // Sorting keeps ties in tree order.
  subjects.sort((a, b) => b.focusedS - a.focusedS);
  const list = [...sections.values()].sort((a, b) => b.focusedS - a.focusedS);
  return { empty: totalS === 0, totalS, subjects, sections: list, topSubject: subjects[0] ?? null, topSection: list[0] ?? null };
}

// ---- trend ----

/** Longest range drawn a day at a time; past it, a point is a week. */
export const DAILY_MAX_DAYS = 92;

export interface Bucket {
  from: Day;
  to: Day;
  /** "2026-12-21", or "2026-12-21 to 2026-12-27". */
  label: string;
}

/** The range as points: its days up to 92 of them, else its weeks (Monday to Sunday), the first and last cut to the range. */
export function buckets(range: StatsRange): { unit: "day" | "week"; list: Bucket[] } {
  const from = dayNumber(range.from);
  const to = dayNumber(range.to);
  const unit = to - from + 1 <= DAILY_MAX_DAYS ? "day" : "week";
  const list: Bucket[] = [];
  for (let n = from; n <= to; ) {
    const day = dayFromNumber(n);
    const last = unit === "day" ? n : Math.min(to, n + 7 - weekdayOf(day));
    const end = dayFromNumber(last);
    list.push({ from: day, to: end, label: last === n ? day : `${day} to ${end}` });
    n = last + 1;
  }
  return { unit, list };
}

export interface TrendPoint extends Bucket {
  /** Focused time a day: the day's own, or the week's mean over its days in the range. */
  focusedS: number;
  /** The mean of the day and the 6 before it. null for a week, and for a day before any study. */
  average: number | null;
  /** The day's goal, or the week's mean goal. null when filtered, or for days with none on record. */
  goalS: number | null;
}
export interface Trend {
  empty: boolean;
  unit: "day" | "week";
  points: TrendPoint[];
  /** Every day of the range, for the calendar heatmap. */
  days: { date: Day; focusedS: number }[];
}

export function trend(data: StatsData, query: StatsQuery, range: StatsRange): Trend {
  const time = focusByDay(chosen(data, query));
  const at = (n: number): number => time.get(dayFromNumber(n)) ?? 0;
  const goals = isFiltered(query) ? new Map<Day, number>() : new Map(data.daily.map((d) => [d.date, d.goalS]));
  const firstDay = firstCountedDay(data);
  const first = firstDay === null ? Infinity : dayNumber(firstDay);
  const { unit, list } = buckets(range);
  const days: Trend["days"] = [];
  const points = list.map((b): TrendPoint => {
    let total = 0;
    let count = 0;
    let goal = 0;
    let goalDays = 0;
    const end = dayNumber(b.to);
    for (let n = dayNumber(b.from); n <= end; n++) {
      const date = dayFromNumber(n);
      const focusedS = time.get(date) ?? 0;
      days.push({ date, focusedS });
      total += focusedS;
      count++;
      const goalS = goals.get(date);
      if (goalS !== undefined) {
        goal += goalS;
        goalDays++;
      }
    }
    let average: number | null = null;
    if (unit === "day" && end >= first) {
      const start = Math.max(first, end - 6);
      let mean = 0;
      for (let n = start; n <= end; n++) mean += at(n);
      average = mean / (end - start + 1);
    }
    return { ...b, focusedS: total / count, average, goalS: goalDays > 0 ? goal / goalDays : null };
  });
  return { empty: days.every((d) => d.focusedS === 0), unit, points, days };
}

// ---- lock-in ----

/** Run lengths' bins in minutes: from `min`, up to but not including `max`. */
export const RUN_BINS: readonly { label: string; min: number; max: number }[] = [
  { label: "Under 5", min: 0, max: 5 },
  { label: "5 to 9", min: 5, max: 10 },
  { label: "10 to 14", min: 10, max: 15 },
  { label: "15 to 24", min: 15, max: 25 },
  { label: "25 to 39", min: 25, max: 40 },
  { label: "40 to 59", min: 40, max: 60 },
  { label: "60 to 89", min: 60, max: 90 },
  { label: "90 or more", min: 90, max: Infinity },
];

export interface LockinStats {
  empty: boolean;
  runs: number;
  longest: { seconds: number; startedAt: number; day: Day; subject: string } | null;
  bins: { label: string; count: number }[];
  /** Runs of 25, 60 and 90 minutes or more. */
  over25: number;
  over60: number;
  over90: number;
}

export function lockin(data: StatsData, query: StatsQuery, range: StatsRange, local: LocalTime = machineTime): LockinStats {
  const bins = RUN_BINS.map((b) => ({ label: b.label, count: 0 }));
  let longest: { run: StatsSession["runs"][number]; subjectId: string } | null = null;
  let top = 0;
  for (const { session } of startedIn(data, query, range, local)) {
    for (const run of session.runs) {
      const ms = run[1] - run[0];
      if (ms <= 0) continue;
      let i = 0;
      while (ms >= RUN_BINS[i].max * 60_000) i++;
      bins[i].count++;
      if (ms > top) {
        top = ms;
        longest = { run, subjectId: session.subjectId };
      }
    }
  }
  const from = (min: number): number => sum(bins.filter((_, i) => RUN_BINS[i].min >= min).map((b) => b.count));
  const best = longest as { run: StatsSession["runs"][number]; subjectId: string } | null;
  return {
    empty: from(0) === 0,
    runs: from(0),
    longest: best && { seconds: top / 1000, startedAt: best.run[0], day: local.day(best.run[0]), subject: subjectLabel(data, best.subjectId) },
    bins,
    over25: from(25),
    over60: from(60),
    over90: from(90),
  };
}

/** A subject's name as the stats give it: "(removed)" after a deleted one's. */
export function subjectLabel(data: StatsData, id: string): string {
  const subject = data.subjects.find((s) => s.id === id);
  return subject ? named(subject) : UNKNOWN_SUBJECT;
}

// ---- blocked ----

/** How long after a press "Back to work" and "Allow 5 min" are measured. */
export const PRESS_WINDOW_MS = 300_000;

export interface BlockedRule {
  id: string;
  label: string;
  attempts: number;
  back: number;
  allow5: number;
  ignored: number;
}
export interface Blocked {
  empty: boolean;
  attempts: number;
  back: number;
  allow5: number;
  /** Closed with no button pressed, or still showing. */
  ignored: number;
  /** Most attempts first. */
  byRule: BlockedRule[];
  /** The first 5 of byRule. */
  top: BlockedRule[];
  unit: "day" | "week";
  /** Every day (or week) of the range, those with none too. */
  byDay: (Bucket & { attempts: number })[];
  reclaimedS: number;
  givenAwayS: number;
}

export function blocked(data: StatsData, query: StatsQuery, range: StatsRange, local: LocalTime = machineTime): Blocked {
  const rules = new Map<string, BlockedRule>();
  const labels = new Map(data.rules.map((r) => [r.id, named({ name: r.label, deleted: r.deleted })]));
  const perDay = new Map<Day, number>();
  const all = { attempts: 0, back: 0, allow5: 0, ignored: 0 };
  let reclaimedMs = 0;
  let givenMs = 0;
  for (const { session, day } of startedIn(data, query, range, local)) {
    if (session.blocks.length === 0) continue;
    perDay.set(day, (perDay.get(day) ?? 0) + session.blocks.length);
    const presses: Record<"back" | "allow5", number[]> = { back: [], allow5: [] };
    for (const b of session.blocks) {
      const rule = rules.get(b.ruleId) ?? { id: b.ruleId, label: labels.get(b.ruleId) ?? "(removed)", attempts: 0, back: 0, allow5: 0, ignored: 0 };
      rules.set(b.ruleId, rule);
      const response = b.response ?? "ignored";
      for (const count of [rule, all]) {
        count.attempts++;
        count[response]++;
      }
      if (response !== "ignored") presses[response].push(b.respondedAt ?? b.at);
    }
    const back = afterPresses(presses.back, session);
    const allow = afterPresses(presses.allow5, session);
    reclaimedMs += back.focusedMs;
    givenMs += allow.ms - allow.focusedMs;
  }
  const byRule = [...rules.values()].sort((a, b) => b.attempts - a.attempts || cmpText(a.label, b.label) || cmpText(a.id, b.id));
  const { unit, list } = buckets(range);
  const byDay = list.map((b) => ({ ...b, attempts: 0 }));
  let i = 0;
  for (const [day, attempts] of [...perDay].sort((a, b) => cmpText(a[0], b[0]))) {
    while (byDay[i].to < day) i++;
    byDay[i].attempts += attempts;
  }
  return { empty: all.attempts === 0, ...all, byRule, top: byRule.slice(0, 5), unit, byDay, reclaimedS: reclaimedMs / 1000, givenAwayS: givenMs / 1000 };
}

/** The time within 5 minutes after any of these presses and before the session's end, each moment once, and how much of it is in the session's runs. */
function afterPresses(presses: number[], session: StatsSession): { ms: number; focusedMs: number } {
  let ms = 0;
  let focusedMs = 0;
  let covered = -Infinity;
  for (const press of presses.sort((a, b) => a - b)) {
    const from = Math.max(press, covered);
    const to = Math.min(press + PRESS_WINDOW_MS, session.endedAt);
    if (to <= from) continue;
    covered = to;
    ms += to - from;
    for (const [start, end] of session.runs) focusedMs += Math.max(0, Math.min(to, end) - Math.max(from, start));
  }
  return { ms, focusedMs };
}

// ---- hours: rhythm and distraction ----

/** Calls back with each local hour a span runs through: its place in a Monday-first week (weekday * 24 + hour) and the ms in it. Spans come mostly in time
 * order, so the hour last looked up is kept. */
function hourLayer(local: LocalTime): (from: number, to: number, add: (slot: number, ms: number) => void) => void {
  let start = 0;
  let end = 0;
  let slot = 0;
  return (from, to, add) => {
    for (let at = from; at < to; ) {
      if (at < start || at >= end) {
        start = at;
        end = Math.max(at + 1, local.nextHour(at));
        slot = local.weekHour(at);
      }
      const until = Math.min(to, end);
      add(slot, until - at);
      at = until;
    }
  };
}

/** Rows Monday to Sunday, columns hour 0 to 23, in seconds. */
export type HourGrid = number[][];
/** ms by slot as a grid of seconds, to the ms: shares of a gap add up with a rounding error that would break ties. */
const gridOf = (slots: readonly number[]): HourGrid => WEEKDAYS.map((_, d) => slots.slice(d * 24, d * 24 + 24).map((ms) => Math.round(ms) / 1000));

export interface Rhythm {
  empty: boolean;
  grid: HourGrid;
  /** Focused seconds by hour of the day, all weekdays together. */
  hours: number[];
  /** The 3 hours of the day with the most focused time, most first. */
  best: { hour: number; label: string; focusedS: number }[];
}

export function rhythm(data: StatsData, query: StatsQuery, range: StatsRange, local: LocalTime = machineTime): Rhythm {
  const slots = new Array<number>(168).fill(0);
  const lay = hourLayer(local);
  const add = (slot: number, ms: number): void => {
    slots[slot] += ms;
  };
  for (const { session } of startedIn(data, query, range, local)) for (const run of session.runs) lay(run[0], run[1], add);
  const grid = gridOf(slots);
  const hours = Array.from({ length: 24 }, (_, h) => sum(slots.filter((_, slot) => slot % 24 === h)) / 1000);
  const best = hours
    .map((focusedS, hour) => ({ hour, label: hourText(hour), focusedS }))
    .filter((h) => h.focusedS > 0)
    .sort((a, b) => b.focusedS - a.focusedS || a.hour - b.hour)
    .slice(0, 3);
  return { empty: best.length === 0, grid, hours, best };
}

export interface LostSession {
  id: string;
  subject: string;
  color: string;
  startedAt: number;
  day: Day;
  focusedS: number;
  idleS: number;
  distractedS: number;
}
export interface Distraction {
  empty: boolean;
  /** By start, oldest first. */
  sessions: LostSession[];
  idleS: number;
  distractedS: number;
  /** Idle and distracted time by weekday and hour. */
  grid: HourGrid;
  /** The 3 weekday hours that lose the most, most first. `weekday` is 1 Monday to 7 Sunday. */
  worst: { weekday: number; hour: number; label: string; lostS: number }[];
}

export function distraction(data: StatsData, query: StatsQuery, range: StatsRange, local: LocalTime = machineTime): Distraction {
  const slots = new Array<number>(168).fill(0);
  const lay = hourLayer(local);
  const subjects = new Map(data.subjects.map((s) => [s.id, s]));
  const sessions: LostSession[] = [];
  let idleS = 0;
  let distractedS = 0;
  for (const { session: s, day } of startedIn(data, query, range, local)) {
    const lostMs = (s.idleS + s.distractedS) * 1000;
    if (lostMs <= 0) continue;
    const subject = subjects.get(s.subjectId);
    sessions.push({
      id: s.id,
      subject: subject ? named(subject) : UNKNOWN_SUBJECT,
      color: subject?.color ?? "#808080",
      startedAt: s.startedAt,
      day,
      focusedS: s.focusedS,
      idleS: s.idleS,
      distractedS: s.distractedS,
    });
    idleS += s.idleS;
    distractedS += s.distractedS;
    const gaps = gapsOf(s);
    const total = gaps.reduce((ms, g) => ms + g[1] - g[0], 0);
    for (const [from, to] of gaps) lay(from, to, (slot, ms) => (slots[slot] += (ms * lostMs) / total));
  }
  const grid = gridOf(slots);
  const worst = grid
    .flatMap((row, d) => row.map((lostS, hour) => ({ weekday: d + 1, hour, label: `${WEEKDAYS[d]} ${hourText(hour)}`, lostS })))
    .filter((x) => x.lostS > 0)
    .sort((a, b) => b.lostS - a.lostS || a.weekday - b.weekday || a.hour - b.hour)
    .slice(0, 3);
  return { empty: sessions.length === 0, sessions, idleS, distractedS, grid, worst };
}

/** The stretches of a session outside its runs, those after a run ended by sleep left out. */
function gapsOf(s: StatsSession): [number, number][] {
  const out: [number, number][] = [];
  let at = s.startedAt;
  let slept = false;
  // An auto session ends at its last STUDY sample, and a run of no length may stand after it.
  const until = (to: number): void => {
    const end = Math.min(to, s.endedAt);
    if (!slept && end > at) out.push([at, end]);
  };
  for (const [start, end, endedBy] of s.runs) {
    until(start);
    at = Math.max(at, end);
    slept = endedBy === "sleep";
  }
  until(s.endedAt);
  return out;
}

// ---- records ----

export interface Records {
  empty: boolean;
  longestSession: { id: string; subject: string; startedAt: number; day: Day; focusedS: number } | null;
  bestDay: { date: Day; focusedS: number } | null;
  /** Monday to Sunday. */
  bestWeek: { from: Day; to: Day; focusedS: number } | null;
  /** Never filtered. From its first streak day to its last. */
  longestStreak: { days: number; from: Day; to: Day } | null;
}

/** The records of all time for the section, subject and source picked. The query's range is not looked at. */
export function records(data: StatsData, query: StatsQuery, local: LocalTime = machineTime): Records {
  const sessions = chosen(data, query);
  let longest: StatsSession | null = null;
  for (const s of sessions) if (longest === null || s.focusedS > longest.focusedS) longest = s;
  const days = [...focusByDay(sessions)].filter(([, secs]) => secs > 0).sort((a, b) => cmpText(a[0], b[0]));
  const weeks = new Map<Day, number>();
  let bestDay: Records["bestDay"] = null;
  for (const [date, focusedS] of days) {
    if (bestDay === null || focusedS > bestDay.focusedS) bestDay = { date, focusedS };
    const monday = mondayOf(date);
    weeks.set(monday, (weeks.get(monday) ?? 0) + focusedS);
  }
  let bestWeek: Records["bestWeek"] = null;
  for (const [from, focusedS] of weeks) if (bestWeek === null || focusedS > bestWeek.focusedS) bestWeek = { from, to: addDays(from, 6), focusedS };
  const streak = longestStreak(data);
  return {
    empty: longest === null && streak === null,
    longestSession: longest && { id: longest.id, subject: subjectLabel(data, longest.subjectId), startedAt: longest.startedAt, day: local.day(longest.startedAt), focusedS: longest.focusedS },
    bestDay,
    bestWeek,
    longestStreak: streak,
  };
}

/** The longest streak and when it was, by streakOf's walk (garden-rules.ts), which gives the length alone: check:stats holds the two together. */
function longestStreak(data: StatsData): Records["longestStreak"] {
  const rows = new Map(data.daily.map((d) => [d.date, d]));
  const { freezes } = streakOf(data.today, data.daily, DEFAULT_GOALS);
  const covered = new Set(freezes);
  const first = data.daily.filter((d) => d.focusedS > 0).reduce<Day | null>((a, d) => (a === null || d.date < a ? d.date : a), null);
  if (first === null) return null;
  let best: Records["longestStreak"] = null;
  let run: { days: number; from: Day } | null = null;
  const end = dayNumber(data.today);
  for (let n = dayNumber(first); n <= end; n++) {
    const date = dayFromNumber(n);
    const row = rows.get(date);
    if (row?.streakDay) {
      run = run === null ? { days: 1, from: date } : { days: run.days + 1, from: run.from };
      if (best === null || run.days > best.days) best = { days: run.days, from: run.from, to: date };
    } else if (n < end && !(row && row.goalS <= 0) && !row?.freezeUsed && !covered.has(date)) run = null;
  }
  return best;
}

// ---- the garden ----

export interface GardenStats {
  /** In world units, as the tree is drawn (tree.ts). */
  treeHeight: number;
  points: number;
  /** Live subjects in tree order, archived ones too: the length of all of a subject's limbs together. */
  branches: { id: string; label: string; color: string; length: number; limbs: number }[];
  plants: number;
  /** Common to legendary. */
  species: { rarity: Rarity; found: number; total: number }[];
  /** In the order they unlock. */
  animals: { id: string; name: string; hours: number; unlocked: boolean }[];
  /** Every decoration, in the order they are earned. */
  decorations: { id: string; name: string; hours: number; unlocked: boolean }[];
  /** The decorations by name, in the order the first of each is earned: how many are here, of how many, and the hours the next comes at (null: all here). */
  decorGroups: { name: string; here: number; total: number; nextHours: number | null }[];
}

/** The Garden view's numbers: the garden as it stands now, never filtered. */
export function gardenStats(garden: Garden): GardenStats {
  const subjects = inTreeOrder(garden.sections, garden.subjects);
  // Leaves never change the wood, so their density does not matter here.
  const shape = treeShape({ seed: garden.seed, subjects: subjects.map((s) => ({ key: s.id, points: s.points, leaf: 0 })), total: garden.totalPoints });
  const branches = subjects.map((s) => ({ id: s.id, label: s.name, color: s.color, length: 0, limbs: 0 }));
  for (const limb of shape.limbs) {
    branches[limb.subject].length += limb.len;
    branches[limb.subject].limbs++;
  }
  const has = (kind: "species" | "animal" | "decor", ref: string): boolean => garden.unlocks.some((u) => u.kind === kind && u.ref === ref);
  const decorations = DECOR_CATALOG.decorations.map((d) => ({ id: d.id, name: d.name, hours: d.hours, unlocked: has("decor", d.id) }));
  return {
    treeHeight: shape.height,
    points: garden.totalPoints,
    branches,
    plants: garden.plants.length,
    species: RARITIES.map((rarity) => {
      const all = SPECIES_CATALOG.species.filter((s) => s.rarity === rarity);
      return { rarity, found: all.filter((s) => has("species", s.id)).length, total: all.length };
    }),
    animals: ANIMAL_CATALOG.animals.map((a) => ({ id: a.id, name: a.name, hours: a.hours, unlocked: has("animal", a.id) })),
    decorations,
    decorGroups: [...new Set(decorations.map((d) => d.name))].map((name) => {
      const all = decorations.filter((d) => d.name === name);
      return { name, here: all.filter((d) => d.unlocked).length, total: all.length, nextHours: all.find((d) => !d.unlocked)?.hours ?? null };
    }),
  };
}

// ---- CSV ----

export type CsvCell = string | number | null;

/** A cell as RFC 4180 writes it. Text a spreadsheet would run as a formula gets an apostrophe in front; numbers are written plainly; null is empty. */
export function csvCell(value: CsvCell): string {
  if (value === null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A header and rows as CSV, every line ended by CRLF. The byte order mark is the store's to add (saveCsv). */
export const toCsv = (header: readonly string[], rows: readonly (readonly CsvCell[])[]): string => [header, ...rows].map((row) => `${row.map(csvCell).join(",")}\r\n`).join("");

/** To one decimal at most, as a number (so 90 s is 1.5 and 120 s is 2). */
const tenth = (n: number): number => Math.round(n * 10) / 10;
const min = (seconds: number): number => tenth(seconds / 60);
const percent = (share: number): number => tenth(share * 100);

/** Each chart's name in its file's name. */
export type CsvChart =
  | "overview"
  | "time-by-subject"
  | "time-by-section"
  | "trend"
  | "calendar"
  | "run-lengths"
  | "blocked-by-rule"
  | "blocked-by-day"
  | "after-blocked"
  | "rhythm"
  | "lost-by-session"
  | "lost-by-hour"
  | "branches"
  | "species"
  | "animals"
  | "decorations"
  | "records";

/** A chart's file name, as saveCsv takes it: "tilth-trend-2026-12-16-to-2026-12-22.csv"; without a range, the day it was made on. */
export const csvName = (chart: CsvChart, when: StatsRange | Day): string => `tilth-${chart}-${typeof when === "string" ? when : `${when.from}-to-${when.to}`}.csv`;

export const overviewCsv = (v: Overview): string =>
  toCsv(
    ["Measure", "Value"],
    [
      ["Focused minutes", min(v.totalS)],
      ["Sessions", v.sessions],
      ["Average session minutes", v.averageS === null ? null : min(v.averageS)],
      ["Focus percent", v.ratio === null ? null : percent(v.ratio)],
      ["Minutes today", min(v.today.focusedS)],
      ["Goal minutes today", min(v.today.goalS)],
      ["Current streak days", v.streak.current],
      ["Best streak days", v.streak.best],
    ],
  );

/** The bars and the donut of subjects. */
export const subjectsCsv = (v: BySubject): string => toCsv(["Subject", "Section", "Minutes", "Percent"], v.subjects.map((s) => [s.label, s.section, min(s.focusedS), percent(s.share)]));
export const sectionsCsv = (v: BySubject): string => toCsv(["Section", "Minutes", "Percent"], v.sections.map((s) => [s.label, min(s.focusedS), percent(s.share)]));

export const trendCsv = (v: Trend): string =>
  v.unit === "day"
    ? toCsv(["Date", "Minutes", "7-day average", "Goal minutes"], v.points.map((p) => [p.from, min(p.focusedS), p.average === null ? null : min(p.average), p.goalS === null ? null : min(p.goalS)]))
    : toCsv(["From", "To", "Minutes a day", "Goal minutes a day"], v.points.map((p) => [p.from, p.to, min(p.focusedS), p.goalS === null ? null : min(p.goalS)]));
export const calendarCsv = (v: Trend): string => toCsv(["Date", "Weekday", "Minutes"], v.days.map((d) => [d.date, WEEKDAYS[weekdayOf(d.date) - 1], min(d.focusedS)]));

export const runsCsv = (v: LockinStats): string => toCsv(["Run length in minutes", "Runs"], v.bins.map((b) => [b.label, b.count]));

export const blockedRulesCsv = (v: Blocked): string =>
  toCsv(["Rule", "Attempts", "Back to work", "Allow 5 min", "Ignored"], v.byRule.map((r) => [r.label, r.attempts, r.back, r.allow5, r.ignored]));
export const blockedDaysCsv = (v: Blocked): string =>
  v.unit === "day" ? toCsv(["Date", "Attempts"], v.byDay.map((d) => [d.from, d.attempts])) : toCsv(["From", "To", "Attempts"], v.byDay.map((d) => [d.from, d.to, d.attempts]));
/** Reclaimed against given away. */
export const afterBlockedCsv = (v: Blocked): string =>
  toCsv(
    ["Answer", "Presses", "Measure", "Minutes"],
    [
      ["Back to work", v.back, "Reclaimed", min(v.reclaimedS)],
      ["Allow 5 min", v.allow5, "Given away", min(v.givenAwayS)],
    ],
  );

/** A weekday by hour grid, one row an hour, every hour of the week. */
const gridCsv = (grid: HourGrid, column: string): string => toCsv(["Weekday", "Hour", column], grid.flatMap((row, d) => row.map((secs, hour): CsvCell[] => [WEEKDAYS[d], hour, min(secs)])));
export const rhythmCsv = (v: Rhythm): string => gridCsv(v.grid, "Focused minutes");
export const lostHoursCsv = (v: Distraction): string => gridCsv(v.grid, "Lost minutes");
export const lostSessionsCsv = (v: Distraction, local: LocalTime = machineTime): string =>
  toCsv(
    ["Date", "Started", "Subject", "Focused minutes", "Idle minutes", "Distracted minutes"],
    v.sessions.map((s) => [s.day, clockText(s.startedAt, local), s.subject, min(s.focusedS), min(s.idleS), min(s.distractedS)]),
  );

/** Lengths in the tree's own units, to 2 decimals. */
const units = (n: number): number => Math.round(n * 100) / 100;
export const branchesCsv = (v: GardenStats): string => toCsv(["Subject", "Branch length", "Limbs"], v.branches.map((b) => [b.label, units(b.length), b.limbs]));
export const speciesCsv = (v: GardenStats): string => toCsv(["Rarity", "Found", "Species"], v.species.map((s) => [s.rarity, s.found, s.total]));
export const animalsCsv = (v: GardenStats): string => toCsv(["Animal", "Unlocks at hours", "Unlocked"], v.animals.map((a) => [a.name, a.hours, a.unlocked ? "Yes" : "No"]));
/** One row for each decoration, those that share a name too. */
export const decorationsCsv = (v: GardenStats): string => toCsv(["Decoration", "Unlocks at hours", "Unlocked"], v.decorations.map((d) => [d.name, d.hours, d.unlocked ? "Yes" : "No"]));

export const recordsCsv = (v: Records): string =>
  toCsv(
    ["Record", "Minutes", "Days", "From", "To", "Subject"],
    [
      ["Longest session", v.longestSession ? min(v.longestSession.focusedS) : null, null, v.longestSession?.day ?? null, v.longestSession?.day ?? null, v.longestSession?.subject ?? null],
      ["Best day", v.bestDay ? min(v.bestDay.focusedS) : null, null, v.bestDay?.date ?? null, v.bestDay?.date ?? null, null],
      ["Best week", v.bestWeek ? min(v.bestWeek.focusedS) : null, null, v.bestWeek?.from ?? null, v.bestWeek?.to ?? null, null],
      ["Longest streak", null, v.longestStreak?.days ?? null, v.longestStreak?.from ?? null, v.longestStreak?.to ?? null, null],
    ],
  );
