// The P2 and P3 data rules that the frontend shares with the Rust half (src-tauri growth.rs and db.rs): crediting, names, ids, how stored subjects become the
// tree's, and P3's days, goals, multipliers and streaks. Pure: no I/O, no clock, no randomness of its own. Checked by `npm run check:store` (scripts/check-store.ts).
//
// Rules decided for P2, [DEFAULT]s until the owner changes them:
// - Manual sessions only (auto detection is P5). While a session is open, wall-clock time counts as focused: idle detection comes with the tracker in P5.
// - 1 growth point per focused minute (spec 2.5), weighed by P3's multipliers (below: minuteWeight, weigh).
// - A session counts only from 10 focused minutes (decision 4). Nothing is credited before minute 10; at minute 10 the first 10 minutes are credited at
//   once, then 1 a minute. So points are never taken back. pointsFor and creditFor are those minutes before the multipliers.
// - tree.total_points only ever grows: deleting, archiving or merging a subject never lowers it.

import { PIGMENTS } from "../theme.ts";

/** Focused seconds before a session counts (decision 4). */
export const COUNT_FROM_S = 600;
/** Focused seconds per growth point (spec 2.5). */
export const S_PER_POINT = 60;
/** The background timer's period while a session is open. Each tick measures the time that really passed; it never assumes this much. */
export const TICK_MS = 60_000;
/** Longest section or subject name, in Unicode scalar values (as Rust's chars() counts them). [DEFAULT] */
export const NAME_MAX = 40;
const DAY_MS = 86_400_000;

/** Points a session has earned at this many focused seconds: none before minute 10, then one a whole minute. Never falls as the seconds rise. */
export function pointsFor(focusedS: number): number {
  if (!(focusedS >= COUNT_FROM_S)) return 0;
  return Math.floor(focusedS / S_PER_POINT);
}

/** Points to credit when a session's focused seconds go from `before` to `after`. Never negative. */
export function creditFor(before: number, after: number): number {
  return Math.max(0, pointsFor(after) - pointsFor(before));
}

/** Whether a session with this many focused seconds counts: it is planted, not discarded, when it ends. */
export const counts = (focusedS: number): boolean => focusedS >= COUNT_FROM_S;

/** Invisible format characters: a name made only of these (and spaces) looks empty, so it counts as none. The Rust half (db.rs) keeps the same list. */
const INVISIBLE = /^[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]$/u;
const SPACE = /^\p{White_Space}$/u;
/** Unicode White_Space at either end, as Rust's str::trim takes it. String.prototype.trim differs: it strips U+FEFF and keeps U+0085. */
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;
const CONTROL = /\p{Cc}/u;
/** A lone UTF-16 surrogate: not a Unicode scalar value, so not text Rust can hold (serde_json refuses it before db.rs ever sees it). */
const LONE_SURROGATE = /\p{Cs}/u;
/** A colour as stored: `#RRGGBB`. */
const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * A name as stored, by the same rule as the Rust half's clean_name (db.rs): trimmed of Unicode White_Space at both ends; no control character anywhere;
 * at least one character that is neither a space nor an invisible format character; 1 to 40 characters counted as Unicode scalar values, any script.
 * Throws a short plain message otherwise. A string with a lone surrogate is not text at all (Rust never receives one: the IPC layer refuses it), so it is
 * refused here as no name, the same as a value that is not a string.
 */
export function cleanName(raw: unknown): string {
  if (typeof raw !== "string" || LONE_SURROGATE.test(raw)) throw new Error("A name is needed.");
  const name = raw.replace(EDGE_SPACE, "");
  if (CONTROL.test(name)) throw new Error("Names can't hold control characters.");
  const chars = [...name];
  if (!chars.some((c) => !SPACE.test(c) && !INVISIBLE.test(c))) throw new Error("A name is needed.");
  // [DEFAULT] 40 scalar values: room for a long subject name in any script; the label on the tree is cut shorter anyway.
  if (chars.length > NAME_MAX) throw new Error(`Names need 1 to ${NAME_MAX} characters.`);
  return name;
}

/** A colour as stored, by the same rule as the Rust half's clean_color (db.rs): trimmed as names are, then `#RRGGBB`. Throws a short plain message otherwise. */
export function cleanColor(raw: unknown): string {
  const color = typeof raw === "string" ? raw.replace(EDGE_SPACE, "") : "";
  if (!HEX.test(color)) throw new Error("Colours look like #A63A2B.");
  return color;
}

/**
 * The colour for a new subject when none is given, by the same rule as the Rust half: the palette's colour used by the fewest live subjects (archived ones
 * count, deleted ones do not), compared without case; a tie goes to the earliest in the palette. Returned as the palette writes it.
 */
export function pickColor(used: readonly string[], palette: readonly string[] = PIGMENTS): string {
  const counts = palette.map((p) => used.filter((c) => c.toLowerCase() === p.toLowerCase()).length);
  let best = 0;
  for (let i = 1; i < palette.length; i++) if (counts[i] < counts[best]) best = i;
  return palette[best];
}

/**
 * A UUIDv7 (RFC 9562): 48 bits of Unix ms, the version, 12 random bits, the variant, 62 random bits. `random` gives the 10 random bytes; only their low
 * bits are used where the version and variant take the rest. Sorting the ids sorts them by time to the millisecond.
 */
export function uuidv7(ms: number, random: Uint8Array): string {
  if (random.length < 10) throw new Error("uuidv7 needs 10 random bytes");
  const b = new Uint8Array(16);
  const t = Math.max(0, Math.floor(ms));
  // 48 bits do not fit a 32-bit shift, so the high 16 come by division.
  const high = Math.floor(t / 2 ** 32);
  const low = t >>> 0;
  b[0] = (high >>> 8) & 255;
  b[1] = high & 255;
  b[2] = (low >>> 24) & 255;
  b[3] = (low >>> 16) & 255;
  b[4] = (low >>> 8) & 255;
  b[5] = low & 255;
  b[6] = 0x70 | (random[0] & 0x0f);
  b[7] = random[1];
  b[8] = 0x80 | (random[2] & 0x3f);
  for (let i = 9; i < 16; i++) b[i] = random[i - 6];
  const hex = Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The Unix ms a UUIDv7 was made at. */
export function uuidv7Time(id: string): number {
  return parseInt(id.replace(/-/g, "").slice(0, 12), 16);
}

/** A garden seed from random bytes: the low 32 bits of four of them, as the Rust half takes a u32 from a UUIDv4's random bits. */
export function seedFrom(random: Uint8Array): number {
  return ((random[0] << 24) | (random[1] << 16) | (random[2] << 8) | random[3]) >>> 0;
}

// ---- stored subjects as the tree's ----

export interface SectionLike {
  id: string;
  sort: number;
}
export interface SubjectLike {
  id: string;
  sectionId: string | null;
  sort: number;
}

/**
 * Subjects in the tree's order (spec 2.6): each section in its order with its subjects in theirs, then the subjects in no section. A subject whose
 * section is not listed (deleted) counts as in no section. Ties keep the order given.
 */
export function inTreeOrder<T extends SubjectLike>(sections: readonly SectionLike[], subjects: readonly T[]): T[] {
  const bySort = <U extends { sort: number }>(list: readonly U[]): U[] => list.map((v, i) => ({ v, i })).sort((a, b) => a.v.sort - b.v.sort || a.i - b.i).map((e) => e.v);
  const known = new Set(sections.map((s) => s.id));
  const out: T[] = [];
  for (const section of bySort(sections)) out.push(...bySort(subjects.filter((s) => s.sectionId === section.id)));
  out.push(...bySort(subjects.filter((s) => s.sectionId === null || !known.has(s.sectionId))));
  return out;
}

/** Local calendar days from `then` to `now`: 0 the same day, 1 yesterday. Never negative. */
export function daysBetween(then: number, now: number): number {
  const a = new Date(then);
  const b = new Date(now);
  const dayA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const dayB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.max(0, Math.round((dayB - dayA) / DAY_MS));
}

// ---- P3: days, goals, multipliers and streaks (spec 2.5, "How P3 adds multipliers, goals and streaks") ----
//
// Every rule here takes its dates as arguments and reads no clock, so the checks pin days and cross midnights. The Rust half (growth.rs, db.rs) keeps
// the same rules, word for word where they fail.

/** A local calendar date, "YYYY-MM-DD". */
export type Day = string;

const DAY_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (n: number, width: number): string => String(n).padStart(width, "0");

/** The local calendar date of a Unix ms time, by this machine's time zone. The dev store's default; the checks pass their own zone instead. */
export function localDateOf(ms: number): Day {
  const d = new Date(ms);
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
}

/** Days from 1970-01-01 to a date: calendar arithmetic only, no time zone. Throws on a value that is not "YYYY-MM-DD". */
export function dayNumber(day: Day): number {
  const m = DAY_TEXT.exec(day);
  if (!m) throw new Error(`Not a date: ${day}`);
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

/** The date `n` days from 1970-01-01. */
export function dayFromNumber(n: number): Day {
  const d = new Date(n * DAY_MS);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}

/** The date `n` days after `day` (before it when `n` is negative). */
export const addDays = (day: Day, n: number): Day => dayFromNumber(dayNumber(day) + n);

/** ISO weekday: 1 Monday to 7 Sunday. */
export function weekdayOf(day: Day): number {
  const w = new Date(dayNumber(day) * DAY_MS).getUTCDay();
  return w === 0 ? 7 : w;
}

/** The Monday that starts `day`'s week (weeks run Monday to Sunday). */
export const mondayOf = (day: Day): Day => addDays(day, 1 - weekdayOf(day));

// ---- goals ----

/** Most minutes a day's goal can be. */
export const GOAL_MAX = 1440;
/** Goals in minutes, Monday first, when none is set: 2 h Monday to Friday, 1 h on the weekend (spec 2.5). */
export const DEFAULT_GOALS: readonly number[] = [120, 120, 120, 120, 120, 60, 60];
/** The one message for a goal setting that is not a whole number of minutes from 0 to 1440. */
export const GOAL_ERROR = "A goal is 0 to 1440 minutes.";
const GOAL_KEY = /^goal\.([1-7])$/;

/** The settings key of a weekday's goal: goal.1 (Monday) to goal.7 (Sunday). */
export const goalKey = (weekday: number): string => `goal.${weekday}`;

/** The weekday a settings key sets the goal of (1 to 7), or null when it is not a goal key. Keys are matched exactly, after the trim set_setting does. */
export function goalWeekday(key: string): number | null {
  const m = GOAL_KEY.exec(key);
  return m ? Number(m[1]) : null;
}

/**
 * A goal setting's minutes. Valid: ASCII digits only (no sign, no space; leading zeros allowed) whose value is 0 to 1440. It is stored as plain digits
 * ("060" as "60"), as the Rust half's streak::parse_goal keeps it. Throws GOAL_ERROR otherwise.
 */
export function checkGoal(value: unknown): number {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) throw new Error(GOAL_ERROR);
  const minutes = Number(value);
  if (!(minutes <= GOAL_MAX)) throw new Error(GOAL_ERROR);
  return minutes;
}

/** Each weekday's goal in minutes, Monday first, as the settings have them; a weekday with no valid setting has its default. */
export function goalsFrom(settings: Readonly<Record<string, string>>): number[] {
  return DEFAULT_GOALS.map((fallback, i) => {
    const kept = Object.prototype.hasOwnProperty.call(settings, goalKey(i + 1)) ? settings[goalKey(i + 1)] : undefined;
    try {
      return kept === undefined ? fallback : checkGoal(kept);
    } catch {
      return fallback;
    }
  });
}

/** A date's goal in seconds by the goals as set now (minutes, Monday first). */
export const goalSecondsOn = (day: Day, goals: readonly number[]): number => goals[weekdayOf(day) - 1] * 60;

// ---- multipliers ----

/** The credited minute from which a run earns x1.25 (spec 2.5: from the 26th minute of an unbroken run; in P3 a manual session is one run). */
export const RUN_BONUS_MINUTE = 26;
/** Most a minute can weigh, in thousandths of a point (x1.5). */
export const WEIGHT_CAP = 1500;

/** What credited minute `minute` (1, 2, ...) of a session weighs, in thousandths of a point: 1000, 1250 from minute 26, x1.1 with the goal already met; never above 1500. */
export function minuteWeight(minute: number, goalMet: boolean): number {
  const run = minute >= RUN_BONUS_MINUTE ? 1250 : 1000;
  return Math.min(WEIGHT_CAP, goalMet ? (run * 11) / 10 : run);
}

/** A session's counted seconds: all of them from minute 10, none before. What its days' focused time holds of it. */
export const countedSeconds = (focusedS: number): number => (focusedS >= COUNT_FROM_S ? focusedS : 0);
/** A session's credited minutes: none before minute 10, then every whole minute. */
export const countedMinutes = (focusedS: number): number => (focusedS >= COUNT_FROM_S ? Math.floor(focusedS / S_PER_POINT) : 0);

/** The whole points of a running sum of thousandths: nothing rounds twice. */
export const pointsOf = (milli: number): number => Math.floor(Math.max(0, milli) / 1000);

/** What the open session has put on one local day (the Rust half's growth::DayShare). */
export interface DayShare {
  /** The day's counted seconds from other sessions: the day's focused_s just before this session first added to it. */
  otherS: number;
  /** This session's minutes credited on the day so far. */
  minutes: number;
}

/** One weighed tick (growth::Weighed). */
export interface Weighed {
  /** The session's running sum after the tick, in thousandths. Its points are pointsOf(milli); the tick credits those less the points it had. */
  milli: number;
  /** The session's share of the tick's day after the tick. Kept only once the session counts (from minute 10), as the Rust half keeps it. */
  share: DayShare;
  /** Counted seconds the tick adds to its day: nothing before the session counts, all its focused seconds at the tick that makes it count, then each
   * tick's own seconds. */
  dayAddS: number;
}

/**
 * Weighs one tick of a session going from `prevS` to `nextS` focused seconds, on a day whose goal is `goalS` (its daily row's, or the goal set now for
 * its weekday when it has no row). The minutes it newly credits (all 10 at once at minute 10, then one a minute) are weighed one by one, in order, and
 * minute m gets the goal bonus when the day's counted seconds before it, `share.otherS + 60 * share.minutes` (other sessions, and this session's minutes
 * already credited on the day, this tick's minutes before m included), reach the goal. A session's seconds past its last whole minute do not count
 * toward the bonus. Every minute of a tick belongs to the tick's day. The same rule as growth::weigh.
 */
export function weigh(prevS: number, nextS: number, milli: number, share: DayShare, goalS: number): Weighed {
  let sum = milli;
  let minutes = share.minutes;
  for (let m = countedMinutes(prevS) + 1; m <= countedMinutes(nextS); m++) {
    sum += minuteWeight(m, goalS > 0 && share.otherS + 60 * minutes >= goalS);
    minutes++;
  }
  return { milli: sum, share: { otherS: share.otherS, minutes }, dayAddS: Math.max(0, countedSeconds(nextS) - countedSeconds(prevS)) };
}

// ---- days and streaks ----

/** A row of the daily table as the rules read it. */
export interface DayRow {
  date: Day;
  focusedS: number;
  goalS: number;
  streakDay: boolean;
  freezeUsed: boolean;
}

/** A streak day: a goal above 0, reached. */
export const isStreakDay = (focusedS: number, goalS: number): boolean => goalS > 0 && focusedS >= goalS;

/**
 * A day's row once a tick adds `addS` counted seconds to it. A new row takes `goalS` (the goal set now for its weekday); a kept row keeps its own.
 * `reached` is whether this turned the day into a streak day: the one moment tilth://goal is sent. A streak day keeps no freeze (db.rs add_to_day).
 */
export function addToDay(row: DayRow | undefined, date: Day, addS: number, goalS: number): { row: DayRow; reached: boolean } {
  const base: DayRow = row ?? { date, focusedS: 0, goalS, streakDay: false, freezeUsed: false };
  const focusedS = base.focusedS + Math.max(0, addS);
  const streakDay = isStreakDay(focusedS, base.goalS);
  // A day a freeze covered that is now a streak day (an inbox session planted later) gives the freeze back, so the week's freeze can cover another day.
  const freezeUsed = streakDay ? false : base.freezeUsed;
  return { row: { ...base, focusedS, streakDay, freezeUsed }, reached: streakDay && !base.streakDay };
}

/**
 * Today's row when the goal of its weekday changes to `goalS`: it takes the new goal and is a streak day or not by it. Past rows never change. Never
 * sends tilth://goal, even when a lowered goal makes today a streak day.
 */
export const regoal = (row: DayRow, goalS: number): DayRow => ({ ...row, goalS, streakDay: isStreakDay(row.focusedS, goalS) });

export interface Streak {
  /** Streak days back from today, today counting once it is one. */
  current: number;
  /** The longest streak in the whole history, by the same rules. */
  best: number;
  /** 1 while this week (Monday to Sunday) has no freeze used, else 0. */
  freezeLeft: number;
}

/**
 * The streak on `today`, from the daily rows and the goals set now (minutes, Monday first) for the days with no row. Also the past days a freeze covers
 * from now on (`freezes`, oldest first): the caller marks each one's row freeze_used, making a row with 0 seconds and the goal set now for its weekday
 * when it has none. Once written a freeze is undone only when its day becomes a streak day after all (addToDay: an inbox session planted later), which
 * hands the week's freeze back; otherwise applying them is lazy and the result is the same whenever it is worked out.
 *
 * Walking forward from the first day that ever had counted time (days before it never count and never break):
 * - a streak day adds 1; a rest day (goal 0: its row's, or the one set now for a day with no row) neither adds nor breaks;
 * - a missed past day is kept without adding if a freeze covers it, or if the run so far holds at least one streak day and no day of its week has a
 *   freeze yet (then it takes the week's freeze); otherwise the run starts again from 0;
 * - today adds 1 once it is a streak day, and until then it neither adds nor breaks.
 */
export function streakOf(today: Day, rows: readonly DayRow[], goals: readonly number[]): Streak & { freezes: Day[] } {
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const frozen = new Set(rows.filter((r) => r.freezeUsed).map((r) => mondayOf(r.date)));
  const end = dayNumber(today);
  let first = Infinity;
  for (const r of rows) if (r.focusedS > 0) first = Math.min(first, dayNumber(r.date));
  const freezes: Day[] = [];
  let run = 0;
  let best = 0;
  for (let n = first; n < end; n++) {
    const day = dayFromNumber(n);
    const row = byDate.get(day);
    if (row?.streakDay) run++;
    else if ((row ? row.goalS : goalSecondsOn(day, goals)) <= 0 || row?.freezeUsed) {
      // A rest day, or a missed day a freeze already covers: kept, adding nothing.
    } else if (run >= 1 && !frozen.has(mondayOf(day))) {
      freezes.push(day);
      frozen.add(mondayOf(day));
    } else run = 0;
    best = Math.max(best, run);
  }
  if (first <= end && byDate.get(today)?.streakDay) run++;
  return { current: run, best: Math.max(best, run), freezeLeft: frozen.has(mondayOf(today)) ? 0 : 1, freezes };
}

/**
 * The past days (before `today`) from the first day that ever had counted time that have no row yet, oldest first (streak::unrowed). Each gets a row with
 * the goal its weekday has now, as soon as the streak is worked out and before a goal changes, so a later change of goal never rewrites a day that has
 * passed (spec 2.5). Only today, and days before the first counted day (which never count), go by the goal set now.
 */
export function unrowedDays(today: Day, rows: readonly DayRow[]): Day[] {
  const end = dayNumber(today);
  let first = Infinity;
  for (const r of rows) if (r.focusedS > 0 && dayNumber(r.date) <= end) first = Math.min(first, dayNumber(r.date));
  const have = new Set(rows.map((r) => r.date));
  const out: Day[] = [];
  for (let n = first; n < end; n++) {
    const day = dayFromNumber(n);
    if (!have.has(day)) out.push(day);
  }
  return out;
}

// ---- a subject's week ----

/**
 * The span [from, to) of Unix ms cut where `localDate` turns over: each local day it touches with the ms it holds there, in order, adding up to
 * to - from (streak::split_by_day). A subject's week lays each session out as [startedAt, startedAt + focusedS s).
 */
export function splitByDay(from: number, to: number, localDate: (ms: number) => Day): [Day, number][] {
  const pieces: [Day, number][] = [];
  let start = from;
  while (start < to) {
    const day = localDate(start);
    let end = to;
    if (localDate(to - 1) !== day) {
      // The first ms of a later day: localDate(lo) is still `day`, localDate(hi) is not.
      let lo = start;
      let hi = to - 1;
      while (hi - lo > 1) {
        const mid = lo + Math.floor((hi - lo) / 2);
        if (localDate(mid) === day) lo = mid;
        else hi = mid;
      }
      end = hi;
    }
    pieces.push([day, end - start]);
    start = end;
  }
  return pieces;
}

/** A subject's week from its ms per day: whole minutes on each of the last 7 local days, today first (floor of each day's ms / 60000). */
export function weekOf(msPerDay: ReadonlyMap<Day, number>, today: Day): number[] {
  return Array.from({ length: 7 }, (_, i) => Math.floor((msPerDay.get(addDays(today, -i)) ?? 0) / 60_000));
}
