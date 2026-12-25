// P5: the tracker engine's pure rules (spec 2.7 "How P5 detects", decisions 43 and 44), the TypeScript twin of src-tauri engine.rs. What one classed
// sample does to the open session (time, runs, the auto session's subject), when an auto session closes, how a tracked manual session's minutes are
// weighed, how an inbox session is credited when it is planted and cut when it is split, lock-in appearances, rule validation and the P5 settings. No I/O,
// no clock, no randomness of its own: ids come from the caller. The dev store (dev-store.ts) runs it; check:store checks it.
//
// Rules decided here and in engine.rs alike, [DEFAULT]s until the owner changes them (each where the spec leaves a choice). Times are Unix ms; the engine
// keeps amounts in ms, and the rows keep whole seconds (floor of ms / 1000):
// - Time: a sample covers d = at - the previous sample's at, clamped to 0..10 000 ms (the first sample of a session covers 0; a clock set back covers 0).
//   A gap over 30 000 ms covers 0 and ends the run ('sleep'). The sample then becomes the previous one, whatever it covered.
// - The runs say when a sleep was, for the stats (spec 2.10 "Distraction"). With no run open when it began, a run of no length, ended 'sleep', stands at
//   the sample before it. When the sample after it is not focused, one more of no length stands at that sample, ended by its class, so what follows is
//   not taken for sleep. A run of no length holds no focus, so it changes no credit, bonus or longest run.
// - Runs lie on the session's focus axis: a run starts at axisMs (the session's focus before it) and holds focusMs. On the wall clock it starts at
//   `at - d` of the sample that started it and ends at startedAt + focusMs, so its length is its focus even where a sample was capped, and runs never
//   overlap.
// - Manual: STUDY and NEUTRAL time is focused; IDLE time idle (ends the run, 'idle'); DISTRACT time distracted (ends it, 'distract'). Auto: STUDY time is
//   focused and moves the last study time to the sample's; IDLE and DISTRACT as manual; NEUTRAL counts nowhere and ends the run ('neutral'). An auto
//   session keeps its idle and distracted time as they stood at its last STUDY sample, since it ends there.
// - The run bonus of credited minute m: its last focused ms, 60000 m, lies in a run more than 1 500 000 ms into it. One run from the session's start
//   gives it from minute 26, as in P3.
// - Auto: the subject is the mapped subject with the most STUDY ms; one seen in a STUDY sample counts even at 0 ms; a tie goes to the one seen first;
//   none: null. It is due to close once 300 000 ms have passed since its last STUDY sample, and ends there.
// - Lock-in shows only in a tracked manual session with lockin.on. Once an appearance shows, nothing new starts until it is hidden. A STUDY or NEUTRAL
//   sample, or lockin.on turned off, or the session ending, hides it as 'ignored'. An IDLE sample stands for the last DISTRACT one if only IDLE ones came
//   between (the blocked app is still in front, and nobody touches the keyboard): it leaves the overlay up, and brings it back once the rule is no longer
//   quiet. A rule answered 'back' cannot start one before 10 s have passed (at < answered + 10 000 ms), 'allow5' before 300 s, or before the next Start.

import { cmpText, patternMatches, titleMatches, type RuleFlag, type RuleKind, type MatchOn, type Classed, type SampleState } from "./classify.ts";
import type { RuleInput, Titles } from "./types.ts";
import { COUNT_FROM_S, countedMinutes, countedSeconds, type Day, dayNumber, type DayShare, splitByDay, WEIGHT_CAP } from "./garden-rules.ts";

// ---- constants ----

/** The tracker's sampling period. */
export const SAMPLE_MS = 5_000;
/** Most seconds one sample can stand for. */
export const SAMPLE_CAP_S = 10;
/** A gap between samples longer than this (sleep, a locked screen) counts nothing and ends the run. */
export const SLEEP_GAP_MS = 30_000;
/** The most one clock gap between ticks counts (growth.rs MAX_GAP_S, P2): a longer one means the machine slept or the clock jumped. */
export const MAX_GAP_S = 120;
/** An auto session closes once this long has passed since its last STUDY sample. */
export const AUTO_CLOSE_MS = 300_000;
/** A credited minute earns the run bonus when its run has more focused seconds than this at the minute's end (25 minutes). */
export const RUN_BONUS_S = 1500;
/** After "Back to work", the same rule cannot bring the overlay back for this long. */
export const BACK_QUIET_MS = 10_000;
/** After "Allow 5 min", the same rule cannot bring the overlay back for this long. */
export const ALLOW_QUIET_MS = 300_000;

// ---- settings ----

export const TRACKER_KEY = "tracker.on";
/** P8: "1" once macOS has let Tilth read window titles, written by Tilth alone. */
export const TITLES_KEY = "titles.had";
export const LOCKIN_KEY = "lockin.on";
export const IDLE_KEY = "idle.s";
/** The setting that marks the seed rules as inserted, once: "2", or "1" in a garden seeded before secondSeeding's two were in the file. */
export const SEEDED_KEY = "rules.seeded";
export const IDLE_DEFAULT_S = 120;
export const IDLE_MIN_S = 30;
export const IDLE_MAX_S = 1800;
export const SWITCH_ERROR = "Use 1 or 0.";
export const IDLE_ERROR = "The idle limit is 30 to 1800 seconds.";

/** P8: Garden.tracker.titles from what macOS says now (null: a system that asks nobody) and whether it ever said yes here (db_p5.rs Titles::of). */
export function titlesOf(readable: boolean | null, had: boolean): Titles {
  if (readable !== false) return "on";
  return had ? "lost" : "off";
}

/** A tracker.on or lockin.on value: exactly "1" or "0". Throws SWITCH_ERROR otherwise. */
export function checkSwitch(value: unknown): "1" | "0" {
  if (value === "1" || value === "0") return value;
  throw new Error(SWITCH_ERROR);
}

/** An idle.s value: ASCII digits only (leading zeros allowed, as a goal's), 30 to 1800. Kept as plain digits ("0120" as "120"). Throws IDLE_ERROR otherwise. */
export function checkIdle(value: unknown): number {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) throw new Error(IDLE_ERROR);
  const n = Number(value);
  if (!(n >= IDLE_MIN_S && n <= IDLE_MAX_S)) throw new Error(IDLE_ERROR);
  return n;
}

/** P6: the first day of the term, the Stats screen's Term range (spec 2.10). "" or missing: not set. */
export const TERM_KEY = "stats.term";
export const TERM_ERROR = "Pick a date up to today.";

/** Whether a value is a real calendar date written "YYYY-MM-DD" (stats.rs parse_term takes the same). */
export function isDay(value: unknown): value is Day {
  const m = typeof value === "string" ? /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(value) : null;
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const length = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return length !== undefined && day >= 1 && day <= length;
}

/** A stats.term value: "" to clear it, or a real date not after `today`. Throws TERM_ERROR otherwise. */
export function checkTerm(value: unknown, today: Day): string {
  if (value === "" || (isDay(value) && value <= today)) return value;
  throw new Error(TERM_ERROR);
}

/** Whether a switch setting is on: on unless it holds a valid "0" (a missing or broken value is the default, on). */
export function switchOn(settings: Readonly<Record<string, string>>, key: string): boolean {
  return !(Object.prototype.hasOwnProperty.call(settings, key) && settings[key] === "0");
}

/** The idle limit the settings hold: idle.s when valid, else 120. */
export function idleLimitFrom(settings: Readonly<Record<string, string>>): number {
  if (!Object.prototype.hasOwnProperty.call(settings, IDLE_KEY)) return IDLE_DEFAULT_S;
  try {
    return checkIdle(settings[IDLE_KEY]);
  } catch {
    return IDLE_DEFAULT_S;
  }
}

// ---- rules ----

export const RULE_TEXT_MAX = 80;
export const RULE_TEXT_ERROR = "A rule needs a label and a pattern.";
export const RULE_ERROR = "Not a valid rule.";
export const RULE_SUBJECT_ERROR = "Pick a subject for this rule.";

export interface CleanRule {
  kind: RuleKind;
  matchOn: MatchOn;
  pattern: string;
  label: string;
  subjectId: string | null;
  enabled: boolean;
  flag: RuleFlag | null;
}

const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;
const CONTROL = /\p{Cc}/u;
const LONE_SURROGATE = /\p{Cs}/u;

/** A rule's label or pattern: trimmed, 1 to 80 characters (Unicode scalar values), no control character. Throws RULE_TEXT_ERROR otherwise. */
export function cleanRuleText(raw: unknown): string {
  if (typeof raw !== "string" || LONE_SURROGATE.test(raw)) throw new Error(RULE_TEXT_ERROR);
  const text = raw.replace(EDGE_SPACE, "");
  const n = [...text].length;
  if (n < 1 || n > RULE_TEXT_MAX || CONTROL.test(text)) throw new Error(RULE_TEXT_ERROR);
  return text;
}

/**
 * A rule as stored, checked in this order (db_p5.rs clean_rule, then rule_subject): the kind, what it matches, the flag and enabled (RULE_ERROR); a
 * flag on the kind it belongs to, `manual` on allow and `mapped` on block (RULE_ERROR); the pattern, then the label (RULE_TEXT_ERROR); a map rule's
 * subject among `liveSubjects` (not deleted; RULE_SUBJECT_ERROR). Allow and block rules keep no subject.
 */
export function cleanRule(input: RuleInput, liveSubjects: ReadonlySet<string>): CleanRule {
  const raw = (input ?? {}) as Partial<RuleInput>;
  const kind = raw.kind;
  const matchOn = raw.matchOn;
  const flag = raw.flag ?? null;
  const enabled = raw.enabled ?? true;
  if (kind !== "allow" && kind !== "block" && kind !== "map") throw new Error(RULE_ERROR);
  if (matchOn !== "app" && matchOn !== "title") throw new Error(RULE_ERROR);
  if (flag !== null && flag !== "manual" && flag !== "mapped") throw new Error(RULE_ERROR);
  if (typeof enabled !== "boolean") throw new Error(RULE_ERROR);
  if ((flag === "manual" && kind !== "allow") || (flag === "mapped" && kind !== "block")) throw new Error(RULE_ERROR);
  const pattern = cleanRuleText(raw.pattern);
  const label = cleanRuleText(raw.label);
  let subjectId: string | null = null;
  if (kind === "map") {
    const id = raw.subjectId ?? null;
    if (typeof id !== "string" || !liveSubjects.has(id)) throw new Error(RULE_SUBJECT_ERROR);
    subjectId = id;
  }
  return { kind, matchOn, pattern, label, subjectId, enabled, flag };
}

/** One entry of assets/seeds.json's allowlist or blocklist. */
export interface SeedEntry {
  label: string;
  match: MatchOn;
  pattern: string;
  flag?: RuleFlag;
}

/** The seed rules in file order: the allowlist, then the blocklist, sort 0..n-1, enabled, no subject. */
export function seedRules(seeds: { allowlist: readonly SeedEntry[]; blocklist: readonly SeedEntry[] }): (CleanRule & { sort: number })[] {
  const out: (CleanRule & { sort: number })[] = [];
  const add = (kind: RuleKind, e: SeedEntry): void => {
    out.push({ kind, matchOn: e.match, pattern: e.pattern, label: e.label, subjectId: null, enabled: true, flag: e.flag ?? null, sort: out.length });
  };
  for (const e of seeds.allowlist) add("allow", e);
  for (const e of seeds.blocklist) add("block", e);
  return out;
}

/**
 * The seeds of a garden whose rules.seeded is "1": what came into the file after it was made (db_p5.rs second_seeding, the same rule).
 * - `patterns`: a Reddit rule that is on and still exactly as it was seeded gets the seed's pattern now.
 * - `add`: the web's Discord, if a rule that is on blocks the Discord app and no block rule on titles, deleted and disabled ones too, blocks its page already.
 */
export function secondSeeding<R extends CleanRule & { deletedAt: number | null }>(
  rules: readonly R[],
  seeds: { blocklist: readonly SeedEntry[] },
): { patterns: { rule: R; pattern: string }[]; add: CleanRule | null } {
  const seed = (label: string): SeedEntry | undefined => seeds.blocklist.find((e) => e.label === label);
  const blocks = rules.filter((r) => r.kind === "block");
  const on = blocks.filter((r) => r.enabled && r.deletedAt === null);
  const reddit = seed("Reddit");
  const old = on.filter((r) => r.matchOn === "title" && r.label === "Reddit" && r.pattern === "reddit" && r.flag === null);
  const web = seed("Discord website");
  const app = on.some((r) => r.matchOn === "app" && patternMatches(r.pattern, "discord"));
  const page = blocks.some((r) => r.matchOn === "title" && titleMatches(r.pattern, "discord | friends"));
  return {
    patterns: reddit ? old.map((rule) => ({ rule, pattern: reddit.pattern })) : [],
    add: web && app && !page ? { kind: "block", matchOn: web.match, pattern: web.pattern, label: web.label, subjectId: null, enabled: true, flag: null } : null,
  };
}

// ---- the open session's engine ----

export type RunEnd = "idle" | "distract" | "neutral" | "sleep" | "stop" | "restart" | "close" | "manual" | "split";

/** One unbroken run of focus (engine.rs Run). On the wall clock it spans [startedAt, startedAt + focusMs]: its length is its focus. */
export interface Run {
  id: string;
  startedAt: number;
  /** The session's focused ms before this run: where it starts on the session's focus axis. */
  axisMs: number;
  focusMs: number;
  /** null while the run goes on. */
  endedBy: RunEnd | null;
}

export const runEndedAt = (r: Run): number => r.startedAt + r.focusMs;

/** The open session's tracker state, beside its row (engine.rs Live). All times in Unix ms, all amounts in ms. */
export interface Engine {
  source: "manual" | "auto";
  startedAt: number;
  /** The previous sample's time; null before the first. */
  lastAt: number | null;
  focusMs: number;
  idleMs: number;
  distractMs: number;
  /** Every run of the session, in order; only the last can still be going. */
  runs: Run[];
  /** The last sample's class, or null before the first. */
  state: SampleState | null;
  /** Auto: the last STUDY sample's time, and the idle and distracted ms as they stood then (the session ends there, so that is what it keeps). */
  lastStudyAt: number | null;
  idleAtStudy: number;
  distractAtStudy: number;
  /** Auto: STUDY ms per mapped subject, in the order first seen. */
  study: { subjectId: string; ms: number }[];
}

export function newEngine(source: "manual" | "auto", startedAt: number): Engine {
  return { source, startedAt, lastAt: null, focusMs: 0, idleMs: 0, distractMs: 0, runs: [], state: null, lastStudyAt: null, idleAtStudy: 0, distractAtStudy: 0, study: [] };
}

/** What a sample did to the runs, by index into engine.runs, in the order it happened: for the caller to write. */
export type Change = { started: number } | { ended: number };

/** The run still going: always the last, if any. */
export function openRun(e: Engine): number | null {
  const last = e.runs.length - 1;
  return last >= 0 && e.runs[last].endedBy === null ? last : null;
}

/** Ends the run still going, if any. */
export function endRun(e: Engine, by: RunEnd): Change | null {
  const i = openRun(e);
  if (i === null) return null;
  e.runs[i].endedBy = by;
  return { ended: i };
}

/** Adds `d` focused ms ending at `at`: to the run still going, or to a new one from `at - d`. */
function focus(e: Engine, d: number, at: number, newRunId: () => string, changes: Change[]): void {
  const i = openRun(e);
  if (i !== null) e.runs[i].focusMs += d;
  else {
    e.runs.push({ id: newRunId(), startedAt: at - d, axisMs: e.focusMs, focusMs: d, endedBy: null });
    changes.push({ started: e.runs.length - 1 });
  }
  e.focusMs += d;
}

/** The ms a sample at `at` covers, and whether the gap before it was a sleep (spec 2.7 "Time"). Moves the previous sample to `at`. */
export function cover(e: Engine, at: number): { d: number; slept: boolean } {
  const gap = e.lastAt === null ? 0 : at - e.lastAt;
  e.lastAt = at;
  if (gap > SLEEP_GAP_MS) return { d: 0, slept: true };
  return { d: Math.min(Math.max(gap, 0), SAMPLE_CAP_S * 1000), slept: false };
}

/** A run of no length at `at`, already ended (see the notes on sleep at the top). */
function mark(e: Engine, at: number, by: RunEnd, newRunId: () => string): Change {
  e.runs.push({ id: newRunId(), startedAt: at, axisMs: e.focusMs, focusMs: 0, endedBy: by });
  return { started: e.runs.length - 1 };
}

/**
 * A sleep began at `from`, the sample before it: ends the open run there, or leaves a mark. A mark already standing at `from` is told to say 'sleep'
 * instead, so no two runs start at the same time and their order never rests on their ids.
 */
function sleep(e: Engine, from: number, newRunId: () => string): Change {
  const ended = endRun(e, "sleep");
  if (ended) return ended;
  const last = e.runs.length - 1;
  if (last >= 0 && e.runs[last].startedAt === from) {
    e.runs[last].endedBy = "sleep";
    return { ended: last };
  }
  return mark(e, from, "sleep", newRunId);
}

/** Whether a class counts as focused time in a session of this source. */
export const isFocused = (source: "manual" | "auto", state: SampleState): boolean => state === "study" || (source === "manual" && state === "neutral");

/** Applies one classed sample at `at` to the engine, in place (engine.rs Live::apply). `newRunId` names a run when one starts. */
export function applySample(e: Engine, c: Classed, at: number, newRunId: () => string): Change[] {
  const changes: Change[] = [];
  const before = e.lastAt ?? at;
  const { d, slept } = cover(e, at);
  const end = (by: RunEnd): void => {
    const ch = endRun(e, by);
    if (ch) changes.push(ch);
  };
  if (slept) {
    changes.push(sleep(e, before, newRunId));
    if (!isFocused(e.source, c.state)) changes.push(mark(e, at, c.state === "idle" ? "idle" : c.state === "distract" ? "distract" : "neutral", newRunId));
  }
  e.state = c.state;
  if (isFocused(e.source, c.state)) focus(e, d, at, newRunId, changes);
  else if (c.state === "idle") {
    e.idleMs += d;
    end("idle");
  } else if (c.state === "distract") {
    e.distractMs += d;
    end("distract");
  } else end("neutral");
  if (e.source === "auto" && c.state === "study") {
    e.lastStudyAt = at;
    e.idleAtStudy = e.idleMs;
    e.distractAtStudy = e.distractMs;
    if (c.subjectId !== null) {
      const seen = e.study.find((x) => x.subjectId === c.subjectId);
      if (seen) seen.ms += d;
      else e.study.push({ subjectId: c.subjectId, ms: d });
    }
  }
  return changes;
}

/**
 * Adds `ms` of wall-clock focus at `at` (a manual session without the tracker, P2): the session's first run starts at its start, as P3 wrote it. Where
 * the clock has gone on more than MAX_GAP_S past the time that counted, the machine slept: the run ends there, and the next one starts after it.
 */
export function addClock(e: Engine, ms: number, at: number, newRunId: () => string): Change[] {
  const changes: Change[] = [];
  const add = Math.max(0, ms);
  if (add === 0 && openRun(e) === null) return changes;
  if (e.runs.length === 0) {
    e.runs.push({ id: newRunId(), startedAt: e.startedAt, axisMs: e.focusMs, focusMs: add, endedBy: null });
    e.focusMs += add;
    changes.push({ started: 0 });
  } else focus(e, add, at, newRunId, changes);
  const i = openRun(e);
  if (i !== null && at - runEndedAt(e.runs[i]) > MAX_GAP_S * 1000) {
    const ended = endRun(e, "sleep");
    if (ended) changes.push(ended);
  }
  return changes;
}

/** Whole focused seconds. */
export const focusS = (e: Engine): number => Math.floor(e.focusMs / 1000);
/** Idle ms as the session keeps them: an auto session's as they stood at its last STUDY sample, a manual session's all. */
export const keptIdleMs = (e: Engine): number => (e.source === "manual" ? e.idleMs : e.idleAtStudy);
export const keptDistractMs = (e: Engine): number => (e.source === "manual" ? e.distractMs : e.distractAtStudy);
/** The longest run's focus, in ms. */
export const longestRunMs = (e: Engine): number => e.runs.reduce((top, r) => Math.max(top, r.focusMs), 0);

/** Whether the focused ms `point` lies in a run (axisMs < point <= axisMs + focusMs) with more than 25 minutes of focus at that point. */
export function runBonusAt(runs: readonly { axisMs: number; focusMs: number }[], point: number): boolean {
  for (const r of runs) if (r.axisMs < point && point <= r.axisMs + r.focusMs) return point - r.axisMs > RUN_BONUS_S * 1000;
  return false;
}

/** Whether credited minute `m` (1-based) earns the run bonus: its last focused ms, 60000 m, lies more than 25 minutes into its run. */
export const runBonus = (e: Engine, m: number): boolean => runBonusAt(e.runs, m * 60_000);

/** The auto session's subject: the mapped subject with the most STUDY time, the first seen on a tie; null when no STUDY sample was mapped. */
export function autoSubject(study: readonly { subjectId: string; ms: number }[]): string | null {
  let best: { subjectId: string; ms: number } | null = null;
  for (const x of study) if (best === null || x.ms > best.ms) best = x;
  return best ? best.subjectId : null;
}

/** Whether an auto session is due to close at `at`: 300 s or more since its last STUDY sample. */
export const dueToClose = (e: Engine, at: number): boolean => e.source === "auto" && e.lastStudyAt !== null && at - e.lastStudyAt >= AUTO_CLOSE_MS;

/** An auto session's status when it closes: the inbox from 10 focused minutes, else discarded. */
export const autoStatus = (focusedS: number): "inbox" | "discarded" => (focusedS >= COUNT_FROM_S ? "inbox" : "discarded");

// ---- weighing ----

/**
 * growth::weigh with the run bonus taken from the runs: the minutes a tick newly credits (all 10 at once at minute 10, then one a minute) weighed one by
 * one, minute m x1.25 when bonus(m) (runBonus), x1.1 once the day's counted seconds before it reach a goal above 0, at most x1.5. With one run from the
 * session's start it gives exactly what garden-rules.ts weigh gives.
 */
export function weighRuns(prevS: number, nextS: number, milli: number, share: DayShare, goalS: number, bonus: (m: number) => boolean): { milli: number; share: DayShare; dayAddS: number } {
  let sum = milli;
  let minutes = share.minutes;
  for (let m = countedMinutes(prevS) + 1; m <= countedMinutes(nextS); m++) {
    sum += minuteWeightOf(bonus(m), goalS > 0 && share.otherS + 60 * minutes >= goalS);
    minutes++;
  }
  return { milli: sum, share: { otherS: share.otherS, minutes }, dayAddS: Math.max(0, countedSeconds(nextS) - countedSeconds(prevS)) };
}

/** A minute's weight in thousandths: 1000, 1250 with the run bonus, x1.1 with the goal met, never above 1500. */
export function minuteWeightOf(run: boolean, goalMet: boolean): number {
  const base = run ? 1250 : 1000;
  return Math.min(WEIGHT_CAP, goalMet ? (base * 11) / 10 : base);
}

// ---- the inbox: plant ----

/** A run as stored: its wall-clock span, whose length is its focus. */
export interface RunSpan {
  id: string;
  startedAt: number;
  endedAt: number;
}

/** Runs in time order: by started_at, then id (by code point). */
export function runOrder<T extends RunSpan>(runs: readonly T[]): T[] {
  return [...runs].sort((a, b) => a.startedAt - b.startedAt || cmpText(a.id, b.id));
}

const spanLen = (r: { startedAt: number; endedAt: number }): number => Math.max(0, r.endedAt - r.startedAt);

/**
 * The credited minutes of a session planted from the inbox (engine.rs minutes_along): floor(focusedS / 60) minutes laid along its runs (in the order
 * given: runOrder). Minute k ends at the 60000k-th focused ms along the runs; its moment is that ms on the wall clock (the run's start plus what is left)
 * and its run bonus that of its run (past 1,500,000 ms into it). Minutes past the runs (they never should be) fall at the last run's end, or `fallback`,
 * with no bonus.
 */
export function minutesAlong(runs: readonly { startedAt: number; endedAt: number }[], focusedS: number, fallback: number): { at: number; runBonus: boolean }[] {
  const count = Math.floor((Math.max(0, focusedS) * 1000) / 60_000);
  const end = runs.length > 0 ? runs[runs.length - 1].endedAt : fallback;
  const out: { at: number; runBonus: boolean }[] = [];
  let i = 0;
  let axis = 0;
  for (let k = 1; k <= count; k++) {
    const point = k * 60_000;
    while (i < runs.length && axis + spanLen(runs[i]) < point) {
      axis += spanLen(runs[i]);
      i++;
    }
    if (i < runs.length) out.push({ at: runs[i].startedAt + (point - axis), runBonus: point - axis > RUN_BONUS_S * 1000 });
    else out.push({ at: end, runBonus: false });
  }
  return out;
}

/**
 * A planted inbox session's focused seconds on each local day, in date order (engine.rs seconds_by_day): its first focusedS seconds of focus along its
 * runs, each run split at local midnights (splitByDay), each piece giving its day the whole seconds its stretch of the focus axis spans, so the days add
 * up to focusedS exactly. Seconds past the runs go to the day of the last run's end less 1 ms, or of `fallback` less 1 ms.
 */
export function secondsByDay(runs: readonly { startedAt: number; endedAt: number }[], focusedS: number, fallback: number, localDate: (ms: number) => Day): [Day, number][] {
  const limit = Math.max(0, focusedS) * 1000;
  const out = new Map<Day, number>();
  const add = (day: Day, s: number): void => {
    if (s !== 0) out.set(day, (out.get(day) ?? 0) + s);
  };
  let axis = 0;
  outer: for (const r of runs) {
    for (const [day, len] of splitByDay(r.startedAt, r.endedAt, localDate)) {
      const take = Math.min(len, limit - axis);
      if (take <= 0) break outer;
      add(day, Math.floor((axis + take) / 1000) - Math.floor(axis / 1000));
      axis += take;
    }
  }
  const rest = Math.max(0, focusedS) - Math.floor(axis / 1000);
  if (rest > 0) add(localDate((runs.length > 0 ? runs[runs.length - 1].endedAt : fallback) - 1), rest);
  return [...out].sort((a, b) => dayNumber(a[0]) - dayNumber(b[0]));
}

/**
 * Weighs an inbox session's minutes as they are planted: minute by minute in time order, x1.25 by its run, x1.1 when its day's counted seconds before it
 * reach that day's goal (above 0): the day's daily focused_s as it stands (`dayBase`) plus 60 for each of this session's earlier minutes on that day.
 * Returns the sum in thousandths; the points are its whole part.
 */
export function weighInbox(minutes: readonly { day: Day; runBonus: boolean }[], dayBase: (day: Day) => { focusedS: number; goalS: number }): number {
  const done = new Map<Day, number>();
  let milli = 0;
  for (const m of minutes) {
    const base = dayBase(m.day);
    const earlier = done.get(m.day) ?? 0;
    milli += minuteWeightOf(m.runBonus, base.goalS > 0 && base.focusedS + 60 * earlier >= base.goalS);
    done.set(m.day, earlier + 1);
  }
  return milli;
}

/** Shares `total` between two parts in proportion part / whole: the first part gets the floor, the second the rest; a whole of 0 gives the first nothing. */
export function share(total: number, part: number, whole: number): [number, number] {
  if (whole <= 0) return [0, total];
  const p = Math.min(Math.max(part, 0), whole);
  const first = Number((BigInt(total) * BigInt(p)) / BigInt(whole));
  return [first, total - first];
}

// ---- the inbox: split ----

export const SPLIT_ERROR = "Pick a time inside the session.";

export interface SplitInput {
  startedAt: number;
  endedAt: number;
  focusedS: number;
  idleS: number;
  distractedS: number;
}

export interface SplitPart {
  startedAt: number;
  endedAt: number;
  focusedS: number;
  idleS: number;
  distractedS: number;
  longestRunS: number;
  status: "inbox" | "discarded";
}

export interface SplitResult<R extends RunSpan> {
  first: SplitPart;
  second: SplitPart;
  /** The first part's runs: those ending at or before splitAt, and the cut run's first half (cut: true; it ends 'split'). */
  firstRuns: (R & { cut: boolean })[];
  /** The second part's runs: those starting at or after splitAt, and the cut run's second half (made by `newRun`, keeping the run's ended_by). */
  secondRuns: (R & { cut: boolean })[];
}

/**
 * Splits an inbox session at `splitAt`, a whole ms strictly inside (started_at, ended_at), else SPLIT_ERROR. A run across splitAt is cut there: the
 * original keeps [started_at, splitAt] and ends 'split', and `newRun` makes [splitAt, ended_at]. The first part runs from started_at to splitAt, the second
 * from splitAt to ended_at. Focused seconds: the first part's runs' ms, floor / 1000 (at most the session's), the second the rest. Idle and distracted
 * seconds are shared by wall time (share). A part's longest run is the floor of its longest run's ms / 1000. A part under 10 focused minutes is discarded.
 */
export function splitSession<R extends RunSpan>(s: SplitInput, runs: readonly R[], splitAt: number, newRun: (from: R, startedAt: number) => R): SplitResult<R> {
  if (!(Number.isInteger(splitAt) && splitAt > s.startedAt && splitAt < s.endedAt)) throw new Error(SPLIT_ERROR);
  const firstRuns: (R & { cut: boolean })[] = [];
  const secondRuns: (R & { cut: boolean })[] = [];
  for (const r of runOrder(runs)) {
    if (r.endedAt <= splitAt) firstRuns.push({ ...r, cut: false });
    else if (r.startedAt >= splitAt) secondRuns.push({ ...r, cut: false });
    else {
      firstRuns.push({ ...r, endedAt: splitAt, cut: true });
      secondRuns.push({ ...newRun(r, splitAt), cut: false });
    }
  }
  const ms = firstRuns.reduce((sum, r) => sum + spanLen(r), 0);
  const longest = (list: readonly RunSpan[]): number => list.reduce((top, r) => Math.max(top, Math.floor(spanLen(r) / 1000)), 0);
  const focused1 = Math.min(s.focusedS, Math.floor(ms / 1000));
  const [idle1, idle2] = share(s.idleS, splitAt - s.startedAt, s.endedAt - s.startedAt);
  const [distracted1, distracted2] = share(s.distractedS, splitAt - s.startedAt, s.endedAt - s.startedAt);
  const part = (startedAt: number, endedAt: number, focusedS: number, idleS: number, distractedS: number, list: readonly RunSpan[]): SplitPart => ({
    startedAt,
    endedAt,
    focusedS,
    idleS,
    distractedS,
    longestRunS: longest(list),
    status: autoStatus(focusedS),
  });
  return {
    first: part(s.startedAt, splitAt, focused1, idle1, distracted1, firstRuns),
    second: part(splitAt, s.endedAt, s.focusedS - focused1, idle2, distracted2, secondRuns),
    firstRuns,
    secondRuns,
  };
}

// ---- lock-in ----

/** The overlay as the engine keeps it: the appearance showing, if any, and when each rule may next start one. */
export interface Lockin {
  showing: { blockId: string; ruleId: string } | null;
  /** ruleId -> the first sample time it may start an appearance again. */
  quietUntil: Map<string, number>;
  /** The rule of the last DISTRACT sample, while only IDLE ones came after it: the app the user went idle in front of. */
  front: string | null;
}

/** For a manual session at its Start: "Allow 5 min" was for the session it was pressed in. */
export const newLockin = (): Lockin => ({ showing: null, quietUntil: new Map(), front: null });
/** Nothing showing and nothing in front, with the session or the tracker let go: the quiet times stand until the next Start (Rust's Db.quiet). */
export const freshLockin = (l: Lockin): Lockin => ({ showing: null, quietUntil: l.quietUntil, front: null });

/** What lock-in does on a sample: start an appearance (the caller writes its blocks row and sends show), hide the one showing as 'ignored', or nothing. */
export type LockinStep = { show: { ruleId: string } } | { hide: { blockId: string; ruleId: string } } | null;

/**
 * Lock-in on one classed sample at `at` (spec 2.7 "Lock-in"). `active`: a tracked manual session is open and lockin.on. A DISTRACT sample by a rule that
 * is not quiet starts an appearance when none shows (the caller names it with `blockId` and records it here with `shown`); while one shows nothing new
 * starts; a STUDY or NEUTRAL sample, or lock-in no longer active, hides the one showing as 'ignored'. An IDLE sample does not say what is in front, so the
 * rule of the DISTRACT sample before it stands.
 */
export function lockinOnSample(l: Lockin, c: Classed, at: number, active: boolean): LockinStep {
  if (c.state !== "idle") l.front = c.state === "distract" ? c.ruleId : null;
  if (l.showing) {
    if (active && l.front !== null) return null;
    const hide = l.showing;
    l.showing = null;
    return { hide };
  }
  if (!active || l.front === null) return null;
  const quiet = l.quietUntil.get(l.front);
  if (quiet !== undefined && at < quiet) return null;
  return { show: { ruleId: l.front } };
}

/** Records the appearance just started. */
export function shown(l: Lockin, blockId: string, ruleId: string): void {
  l.showing = { blockId, ruleId };
}

export type LockinAnswer = "back" | "allow5";
export const ANSWER_ERROR = "Unknown action.";
/** lockin_respond with no appearance showing. */
export const NOT_SHOWING = "The overlay is not showing.";

/** "Back to work" or "Allow 5 min" at `at`: hides the appearance showing (returned, for its response and the hide event) and quiets its rule. Null when none shows. */
export function lockinRespond(l: Lockin, answer: LockinAnswer, at: number): { blockId: string; ruleId: string } | null {
  if (answer !== "back" && answer !== "allow5") throw new Error(ANSWER_ERROR);
  const showing = l.showing;
  if (!showing) return null;
  l.showing = null;
  l.quietUntil.set(showing.ruleId, at + (answer === "back" ? BACK_QUIET_MS : ALLOW_QUIET_MS));
  return showing;
}

/** What is left of today's goal: its goal less its counted focused time, never below 0. */
export const goalLeftS = (goalS: number, focusedS: number): number => Math.max(0, goalS - focusedS);
