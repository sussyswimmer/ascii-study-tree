// The app shell's pure rules (decision 40, spec 2.11): finding a subject as you type, where a dragged row lands and the ids sent to store.reorder, the
// sidebar's hover intent, the timer and minutes as text, onboarding's draft rows, and the daily goal's text, typed values and steppers (P3). No DOM, no clock of its own, no randomness: checked in Node by
// `npm run check:shell` (scripts/check-shell.ts).

import { subjectGlow } from "../render/garden.ts";
import { COUNT_FROM_S, cleanName, daysBetween, GOAL_MAX, inTreeOrder } from "../state/garden-rules.ts";
import type { Section, Streak, Subject, Today } from "../state/types.ts";

// ---- finding a subject ----

/** Text as compared when searching: compatibility forms folded, any case. */
const fold = (text: string): string => text.normalize("NFKC").toLowerCase();

/** How well a name matches, lower is better: the whole name, its start, the start of a later word, anywhere in it. -1: no match. */
export function matchRank(name: string, query: string): number {
  const n = fold(name);
  const q = fold(query.trim());
  if (q === "") return 3;
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  const at = n.indexOf(q);
  if (at < 0) return -1;
  // A later word: the match follows a space or a mark that is not a letter or digit.
  for (let i = at; i >= 0; i = n.indexOf(q, i + 1)) {
    if (i > 0 && !/[\p{L}\p{N}]/u.test(n[i - 1])) return 2;
  }
  return 3;
}

/** Newest first; never studied last. */
const byRecent = (a: Subject, b: Subject): number => (b.lastStudiedAt ?? -Infinity) - (a.lastStudiedAt ?? -Infinity);

/**
 * Live subjects (not archived) that match the query anywhere in their name, in any case, best match first: the whole name, then its start, then a later
 * word's start, then anywhere. Ties go to the one studied most recently, then the order given. An empty query lists every live subject, newest first.
 */
export function findSubjects(subjects: readonly Subject[], query: string): Subject[] {
  return subjects
    .map((s, i) => ({ s, i, rank: s.archived ? -1 : matchRank(s.name, query) }))
    .filter((m) => m.rank >= 0)
    .sort((a, b) => a.rank - b.rank || byRecent(a.s, b.s) || a.i - b.i)
    .map((m) => m.s);
}

/** The name to offer as "Add <name>": the query trimmed, when no subject (archived ones included) already has that name in any case. */
export function addable(subjects: readonly Subject[], query: string): string | undefined {
  const name = query.trim();
  if (name === "") return undefined;
  return subjects.some((s) => fold(s.name) === fold(name)) ? undefined : name;
}

/** The live subject whose name is exactly the query, in any case. */
export function exactSubject(subjects: readonly Subject[], query: string): Subject | undefined {
  const q = fold(query.trim());
  return q === "" ? undefined : subjects.find((s) => !s.archived && fold(s.name) === q);
}

/** The archived subject whose name is exactly the query, in any case: typed, it cannot start, and the composer says why. */
export function archivedNamed(subjects: readonly Subject[], query: string): Subject | undefined {
  const q = fold(query.trim());
  return q === "" ? undefined : subjects.find((s) => s.archived && fold(s.name) === q);
}

/** What Start starts with nothing typed: the live subject studied most recently, or none when nothing has been studied. */
export function mostRecent(subjects: readonly Subject[]): Subject | undefined {
  let best: Subject | undefined;
  for (const s of subjects) {
    if (s.archived || s.lastStudiedAt === null) continue;
    if (!best || s.lastStudiedAt > (best.lastStudiedAt ?? -Infinity)) best = s;
  }
  return best;
}

// ---- the sidebar's lists ----

export interface Group {
  /** null: the subjects in no section. */
  section: Section | null;
  subjects: Subject[];
}

export interface Lists {
  /** Each section in order with its live subjects, then the live subjects in no section (always last, even when empty, so a row can be dropped there). */
  groups: Group[];
  archived: Subject[];
  /** Every live subject in the tree's order: the rail's dots. */
  live: Subject[];
}

export function lists(sections: readonly Section[], subjects: readonly Subject[]): Lists {
  const ordered = inTreeOrder(sections, subjects);
  const live = ordered.filter((s) => !s.archived);
  const known = new Set(sections.map((s) => s.id));
  const groups: Group[] = [...sections]
    .sort((a, b) => a.sort - b.sort)
    .map((section) => ({ section, subjects: live.filter((s) => s.sectionId === section.id) }));
  groups.push({ section: null, subjects: live.filter((s) => s.sectionId === null || !known.has(s.sectionId)) });
  return { groups, archived: ordered.filter((s) => s.archived), live };
}

// ---- drag and keyboard sorting ----

/** A row as drawn, top to bottom, in any unit. */
export interface Span {
  id: string;
  top: number;
  bottom: number;
}

/** Where a pointer at `y` drops among rows (the dragged row left out): before the first row whose middle is below it, or after the last. */
export function dropIndex(spans: readonly Span[], y: number): number {
  for (let i = 0; i < spans.length; i++) if (y < (spans[i].top + spans[i].bottom) / 2) return i;
  return spans.length;
}

/** The group a pointer at `y` is over: the one whose span holds it, else the nearest. -1 when there are none. */
export function groupAt(groups: readonly { top: number; bottom: number }[], y: number): number {
  let best = -1;
  let gap = Infinity;
  groups.forEach((g, i) => {
    const d = y < g.top ? g.top - y : y > g.bottom ? y - g.bottom : 0;
    if (d < gap) {
      gap = d;
      best = i;
    }
  });
  return best;
}

/** The list with `id` taken out and put back at `index` of what is left. This whole list is what goes to store.reorder. */
export function placeAt(ids: readonly string[], id: string, index: number): string[] {
  const rest = ids.filter((x) => x !== id);
  const at = Math.min(rest.length, Math.max(0, Math.round(index)));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

export interface Move {
  /** The section the subject ends in (null: none). */
  sectionId: string | null;
  /** That list in its new order, the moved subject included. */
  ids: string[];
}

/**
 * Alt+ArrowUp or Alt+ArrowDown on a subject: one place up or down in its list. From the top or bottom of a list it goes on into the neighbouring list
 * (last in the one above, first in the one below). Undefined at either end of everything.
 */
export function stepSubject(groups: readonly { sectionId: string | null; ids: readonly string[] }[], id: string, delta: -1 | 1): Move | undefined {
  const at = groups.findIndex((g) => g.ids.includes(id));
  if (at < 0) return undefined;
  const group = groups[at];
  const i = group.ids.indexOf(id);
  if (i + delta >= 0 && i + delta < group.ids.length) return { sectionId: group.sectionId, ids: placeAt(group.ids, id, i + delta) };
  const next = groups[at + delta];
  if (!next) return undefined;
  return { sectionId: next.sectionId, ids: delta < 0 ? [...next.ids, id] : [id, ...next.ids] };
}

/** Alt+ArrowUp or Alt+ArrowDown on a section: the sections' new order, or undefined at either end. */
export function stepSection(ids: readonly string[], id: string, delta: -1 | 1): string[] | undefined {
  const i = ids.indexOf(id);
  if (i < 0 || i + delta < 0 || i + delta >= ids.length) return undefined;
  return placeAt(ids, id, i + delta);
}

// ---- the sidebar's hover intent ----

/** The pointer must rest on the rail this long before the sidebar opens, so one that crosses it on the way somewhere leaves it shut. */
export const OPEN_AFTER_MS = 120;
/** Off the sidebar this long, it slides back. */
export const CLOSE_AFTER_MS = 300;
/** A pointer moving faster than this over the rail, in CSS px a ms, is passing through: the wait starts again. */
export const PASSING_SPEED = 0.5;
/** A drag this far right from the window's left edge pulls the sidebar out at once. */
export const PULL_PX = 16;

export type Phase = "closed" | "arming" | "open" | "closing";

export interface Intent {
  phase: Phase;
  /** When the current wait began (arming, closing). */
  since: number;
  /** Whether the pointer is over the rail or the sidebar. */
  inside: boolean;
  /** Where and when the pointer was last seen. */
  x: number;
  y: number;
  at: number;
}

export type IntentEvent =
  | { type: "enter" | "move"; t: number; x: number; y: number }
  | { type: "leave"; t: number }
  /** Opened at once: the keyboard, a pull from the edge. */
  | { type: "open"; t: number }
  /** Shut at once: Escape, the close button. */
  | { type: "close"; t: number }
  /** A menu, an input or a drag inside the sidebar was let go (or the pin taken out): with the pointer away, the grace starts now. */
  | { type: "release"; t: number }
  /** Time passed. `held`: a menu, an input or a drag inside is active, or the pin is in. */
  | { type: "time"; t: number; held: boolean };

export const CLOSED: Intent = { phase: "closed", since: 0, inside: false, x: 0, y: 0, at: 0 };

/** The next state of the sidebar's hover intent. */
export function intentStep(s: Intent, e: IntentEvent): Intent {
  switch (e.type) {
    case "enter":
      if (s.phase === "closed") return { phase: "arming", since: e.t, inside: true, x: e.x, y: e.y, at: e.t };
      if (s.phase === "closing") return { ...s, phase: "open", inside: true, x: e.x, y: e.y, at: e.t };
      return { ...s, inside: true, x: e.x, y: e.y, at: e.t };
    case "move": {
      if (s.phase === "closed") return { phase: "arming", since: e.t, inside: true, x: e.x, y: e.y, at: e.t };
      if (s.phase === "arming") {
        const speed = Math.hypot(e.x - s.x, e.y - s.y) / Math.max(1, e.t - s.at);
        return { ...s, since: speed > PASSING_SPEED ? e.t : s.since, inside: true, x: e.x, y: e.y, at: e.t };
      }
      if (s.phase === "closing") return { ...s, phase: "open", inside: true, x: e.x, y: e.y, at: e.t };
      return { ...s, inside: true, x: e.x, y: e.y, at: e.t };
    }
    case "leave":
      if (s.phase === "arming") return { ...s, phase: "closed", inside: false };
      if (s.phase === "open") return { ...s, phase: "closing", since: e.t, inside: false };
      return { ...s, inside: false };
    case "open":
      return { ...s, phase: "open", since: e.t };
    case "close":
      return { ...s, phase: "closed", since: e.t };
    case "release":
      return s.phase === "open" && !s.inside ? { ...s, phase: "closing", since: e.t } : s;
    case "time":
      if (s.phase === "arming" && e.t - s.since >= OPEN_AFTER_MS) return { ...s, phase: "open", since: e.t };
      if (s.phase === "closing") {
        if (e.held) return { ...s, phase: "open" };
        if (e.t - s.since >= CLOSE_AFTER_MS) return { ...s, phase: "closed", since: e.t };
      }
      return s;
  }
}

/** When the intent next needs a "time" event, or undefined when it is waiting for nothing. */
export function intentDue(s: Intent): number | undefined {
  if (s.phase === "arming") return s.since + OPEN_AFTER_MS;
  if (s.phase === "closing") return s.since + CLOSE_AFTER_MS;
  return undefined;
}

/** Whether the sidebar shows: open, or in its grace before closing. */
export const intentOpen = (s: Intent): boolean => s.phase === "open" || s.phase === "closing";

/** For this long after the sidebar slides out under a resting pointer, a click still means the rail button that was under it. */
export const THROUGH_MS = 500;
/** A pointer that has moved this far, in CSS px, since the sidebar opened is aiming at the sidebar. */
export const THROUGH_PX = 6;

/**
 * Whether a press goes to the rail beneath the sidebar rather than the sidebar: the sidebar opened from hover intent at `opened` (where the pointer rested,
 * and when), and the press comes soon after with the pointer still there. A user who aimed at a rail dot and clicked a moment after the sidebar slid out
 * meant the dot, not the row that slid under the pointer.
 */
export function clickThrough(opened: { x: number; y: number; t: number } | undefined, at: { x: number; y: number; t: number }): boolean {
  if (!opened) return false;
  return at.t - opened.t <= THROUGH_MS && Math.hypot(at.x - opened.x, at.y - opened.y) <= THROUGH_PX;
}

// ---- time and minutes as text ----

/** A timer: m:ss under an hour, then h:mm:ss. */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number): string => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** Minutes as the sidebar shows them: 48m, 1h 05m. */
export function minutesText(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** When something last happened, as words: "Not yet", "Just now", "5m ago", "3h ago", "Yesterday", "4 days ago", "3 weeks ago". */
export function agoText(then: number | null, now: number): string {
  if (then === null) return "Not yet";
  const mins = Math.floor((now - then) / 60_000);
  const days = daysBetween(then, now);
  if (days === 0 || mins < 60) {
    if (mins < 1) return "Just now";
    if (mins < 60) return `${mins}m ago`;
    return `${Math.floor(mins / 60)}h ago`;
  }
  if (days === 1) return "Yesterday";
  if (days < 14) return `${days} days ago`;
  return `${Math.floor(days / 7)} weeks ago`;
}

/** A running session's ticks come once a minute; between them the timer runs on by the clock, up to this many seconds past the last one. */
export const RUN_ON_S = 60;

/**
 * The seconds a running timer shows: the focused seconds of the last tick, plus the time since that tick by the store's clock, up to a minute. A tick is
 * taken to have come when the session's focused time reached it (wall-clock time counts as focused in P2), so a timer read mid-minute, after a reload,
 * shows the right time at once; a sleep or a late tick never runs it on by more than a minute.
 */
export function liveSeconds(session: { startedAt: number; focusedS: number }, now: number): number {
  const since = Math.floor((now - (session.startedAt + session.focusedS * 1000)) / 1000);
  return session.focusedS + Math.min(RUN_ON_S, Math.max(0, since));
}

/** A session counts from this many focused seconds (decision 4). */
export const COUNTS_FROM_S = COUNT_FROM_S;

/** What a stopped session says, briefly. */
export function stopText(name: string, stopped: { session: { focusedS: number }; counted: boolean }): string {
  return stopped.counted ? `${name}: ${Math.floor(stopped.session.focusedS / 60)} min. Counted.` : "Under 10 minutes, so this one does not count.";
}

/** A subject's colour as the UI shows it on black: lifted to full strength as its leaves and label are, as CSS. Grey for a colour that cannot be read. */
export function uiColor(hex: string): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return "rgb(142 149 140)";
  const [r, g, b] = subjectGlow(hex).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
  return `rgb(${r} ${g} ${b})`;
}

// ---- onboarding's draft ----

export interface Template {
  id: string;
  name: string;
  sections: { name: string; subjects: string[] }[];
}

export interface DraftSection {
  key: number;
  name: string;
}

export interface DraftSubject {
  key: number;
  name: string;
  /** The draft section's key, or null for no section. */
  section: number | null;
}

/** Onboarding's rows before Done: nothing is in the store until then. Keys number the rows; `next` is the next key. */
export interface Draft {
  sections: DraftSection[];
  subjects: DraftSubject[];
  next: number;
}

export const EMPTY_DRAFT: Draft = { sections: [], subjects: [], next: 1 };

/** Names typed or pasted, one a line: trimmed, blank lines dropped. */
export function splitRows(text: string): string[] {
  return text
    .split(/\r\n|\r|\n|\u2028|\u2029/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** Adds subjects to a draft section (null: none), skipping any name the draft already has, in any case. */
export function addDraftSubjects(draft: Draft, names: readonly string[], section: number | null): Draft {
  const seen = new Set(draft.subjects.map((s) => fold(s.name.trim())));
  let next = draft.next;
  const added: DraftSubject[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (name === "" || seen.has(fold(name))) continue;
    seen.add(fold(name));
    added.push({ key: next++, name, section });
  }
  return { ...draft, subjects: [...draft.subjects, ...added], next };
}

/** Adds a section to the draft, or finds the one it already has by that name in any case. Returns the draft and the section's key. */
export function addDraftSection(draft: Draft, raw: string): { draft: Draft; key: number } {
  const name = raw.trim();
  const found = draft.sections.find((s) => fold(s.name.trim()) === fold(name));
  if (found) return { draft, key: found.key };
  const key = draft.next;
  return { draft: { ...draft, sections: [...draft.sections, { key, name }], next: key + 1 }, key };
}

/** A starter template's sections and subjects added as draft rows: a section the draft has already is reused, and names it has already are skipped. */
export function applyTemplate(draft: Draft, template: Template): Draft {
  let out = draft;
  for (const section of template.sections) {
    const made = addDraftSection(out, section.name);
    out = addDraftSubjects(made.draft, section.subjects, made.key);
  }
  return out;
}

/** Takes a section out of the draft. Its subjects stay, in no section. */
export function removeDraftSection(draft: Draft, key: number): Draft {
  return {
    ...draft,
    sections: draft.sections.filter((s) => s.key !== key),
    subjects: draft.subjects.map((s) => (s.section === key ? { ...s, section: null } : s)),
  };
}

/** The draft's subjects in the order Done creates them: each section's in section order, then those in no section. */
export function draftOrder(draft: Draft): DraftSubject[] {
  const out: DraftSubject[] = [];
  for (const section of draft.sections) out.push(...draft.subjects.filter((s) => s.section === section.key));
  const known = new Set(draft.sections.map((s) => s.key));
  out.push(...draft.subjects.filter((s) => s.section === null || !known.has(s.section)));
  return out;
}

/** What is wrong with each draft row that the store would refuse, by key: the store's own rule for names, and a name used twice. Empty when Done may go. */
export function draftProblems(draft: Draft): Map<number, string> {
  const problems = new Map<number, string>();
  const check = (rows: readonly { key: number; name: string }[]): void => {
    const seen = new Set<string>();
    for (const row of rows) {
      try {
        const clean = fold(cleanName(row.name));
        if (seen.has(clean)) problems.set(row.key, "This name is already in the list.");
        seen.add(clean);
      } catch (e) {
        problems.set(row.key, e instanceof Error ? e.message : "A name is needed.");
      }
    }
  };
  check(draft.sections);
  check(draft.subjects);
  return problems;
}

// ---- the daily goal (P3, spec 2.5) ----

/** The weekdays as Settings lists them, Monday first: index i is goal.(i + 1). */
export const WEEKDAYS: readonly { short: string; long: string }[] = [
  { short: "Mon", long: "Monday" },
  { short: "Tue", long: "Tuesday" },
  { short: "Wed", long: "Wednesday" },
  { short: "Thu", long: "Thursday" },
  { short: "Fri", long: "Friday" },
  { short: "Sat", long: "Saturday" },
  { short: "Sun", long: "Sunday" },
];

/** A stepper moves a goal by this many minutes. */
export const GOAL_STEP = 15;

/** Whole minutes as h:mm: 0:45, 2:00, 24:00. */
export function hmText(minutes: number): string {
  const m = Math.max(0, Math.floor(Number.isFinite(minutes) ? minutes : 0));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

/** A goal as Settings shows it: h:mm, or "Rest day" for 0. */
export const goalText = (minutes: number): string => (minutes <= 0 ? "Rest day" : hmText(minutes));

/** What a typed goal could not be read as. */
export const GOAL_TYPED_ERROR = "Type minutes or h:mm, like 1:30.";

/**
 * A goal typed in Settings, as whole minutes: "1:30" (h:mm), "90" (minutes), "1h30", "2h", "45m", or "rest" (0). Any case, spaces around ignored. A value
 * past 1440 is still read, so the store's own error says what a goal may be; text it cannot read at all gives GOAL_TYPED_ERROR.
 */
export function parseGoal(typed: string): { minutes: number } | { error: string } {
  const t = typed.trim().toLowerCase().replace(/\s+/g, " ");
  if (t === "rest" || t === "rest day" || t === "off") return { minutes: 0 };
  const read = (h: string, m: string): { minutes: number } | { error: string } => {
    const hours = Number(h || "0");
    const mins = Number(m || "0");
    if (h.length > 4 || m.length > 5 || (h !== "" && mins >= 60)) return { error: GOAL_TYPED_ERROR };
    return { minutes: hours * 60 + mins };
  };
  let found = /^(\d+):([0-5]\d)$/.exec(t);
  if (found) return read(found[1], found[2]);
  found = /^(\d+) ?(?:m|min|mins|minutes)?$/.exec(t);
  if (found) return read("", found[1]);
  found = /^(\d+) ?h(?: ?(\d+) ?m?)?$/.exec(t);
  if (found) return read(found[1], found[2] ?? "");
  return { error: GOAL_TYPED_ERROR };
}

/** One stepper press: to the next whole step up or down (an off-step goal lands on a step), kept from 0 to 1440. */
export function stepGoal(minutes: number, delta: -1 | 1): number {
  const m = Math.min(GOAL_MAX, Math.max(0, Math.floor(minutes)));
  const next = delta > 0 ? Math.floor(m / GOAL_STEP) * GOAL_STEP + GOAL_STEP : Math.ceil(m / GOAL_STEP) * GOAL_STEP - GOAL_STEP;
  return Math.min(GOAL_MAX, Math.max(0, next));
}

/** Whether a stepper can move a goal that way: not below 0, not past 1440. */
export const canStep = (minutes: number, delta: -1 | 1): boolean => (delta < 0 ? minutes > 0 : minutes < GOAL_MAX);

/**
 * What a stepper press does: the goal it sends, or undefined at a limit, where the press does nothing. A stepper at its limit is aria-disabled, never
 * disabled, so the keyboard stays on it and a press there must be a no-op.
 */
export const stepPress = (minutes: number, delta: -1 | 1): number | undefined => (canStep(minutes, delta) ? stepGoal(minutes, delta) : undefined);

/** The quiet top line (spec 2.12): the streak, and today against its goal, "goal met" once it is, or "rest day" when today's goal is 0. */
export function topLine(today: Today, streak: Streak): { streak: string; best: string; day: string } {
  const day = today.goalS <= 0 ? "rest day" : today.streakDay ? "goal met" : `${hmText(today.focusedS / 60)} / ${hmText(today.goalS / 60)}`;
  return { streak: `streak ${streak.current}`, best: `Best streak ${streak.best}`, day };
}

/** The line under the goals in Settings. */
export const freezeText = (left: number): string => `One streak freeze a week. ${Math.max(0, Math.floor(left))} left this week.`;

/** The short note when today's goal is reached. */
export const GOAL_MET_TEXT = "Goal met for today.";

// ---- the day turning over ----

/**
 * A check that calls `turned` once each time the store's local day (`dayNow`) differs from the last one seen, and does nothing otherwise. The garden and
 * the shell both read the store again when the day turns over with the window open (today's time, its goal, the streak, each week), so main.ts runs one
 * check every minute and when the window comes back, and it tells every store.onChange listener.
 */
export function dayWatch(dayNow: () => string, turned: () => void): () => boolean {
  let seen = dayNow();
  return () => {
    const day = dayNow();
    if (day === seen) return false;
    seen = day;
    turned();
    return true;
  };
}
