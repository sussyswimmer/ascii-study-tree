// The app shell's pure rules (decision 40, spec 2.11): finding a subject as you type, where a dragged row lands and the ids sent to store.reorder, the
// sidebar's hover intent, the timer and minutes as text, onboarding's draft rows, the daily goal's text, typed values and steppers (P3), and the
// Collection, the notes for plants, animals and decorations and the animal limit's steppers (P4), and the rules, the Review inbox and the focus bar (P5), and the Stats panel's
// words, tabs, dates and arrow keys (P6). No DOM, no clock of its own, no randomness: checked in Node by `npm run check:shell` (scripts/check-shell.ts).

import { cellsOf, type Chart, LOOK, statTiles, type Tile } from "../render/charts.ts";
import { subjectGlow } from "../render/garden.ts";
import { COUNT_FROM_S, cleanName, daysBetween, GOAL_MAX, inTreeOrder, weekdayOf } from "../state/garden-rules.ts";
import { ANIMAL_CATALOG, type AnimalCatalog, DECOR_CATALOG, type DecorCatalog, decorRank, RARITIES, SPECIES_CATALOG, type SpeciesCatalog } from "../state/plant-rules.ts";
import { classify, inRuleOrder, type MatchOn, type RuleFlag, type RuleKind, rulesInForce, type SampleState } from "../state/classify.ts";
import { IDLE_MAX_S, IDLE_MIN_S, SAMPLE_CAP_S, splitSession } from "../state/engine-rules.ts";
import type { StatsQuery } from "../state/stats-rules.ts";
import type { Garden, InboxSession, Plant, Rarity, Rule, Section, Streak, Subject, Titles, Today, Unlock } from "../state/types.ts";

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

/** What Start starts with nothing picked or typed: the store's `startSubjectId`, the same for the tray, the hotkey and the widget. None when nothing has been studied. */
export function startSubject(garden: Pick<Garden, "subjects" | "startSubjectId">): Subject | undefined {
  return garden.subjects.find((s) => s.id === garden.startSubjectId && !s.archived);
}

// ---- the rail's short names and the day's meter ----

/** A letter with an upper and a lower case: Latin, Greek, Cyrillic and the like. Scripts without case (CJK, Arabic, Devanagari) are told apart by it. */
const cased = (ch: string): boolean => ch.toLowerCase() !== ch.toUpperCase();

/** A text's first grapheme: a letter with its marks, as a reader counts letters. */
function firstGrapheme(text: string): string {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) return part.segment;
  }
  return Array.from(text)[0] ?? "";
}

/**
 * A subject's short name on its disc on the rail, one or two letters: the first letters of its first and last words ("Math AA" gives MA, "Theory of
 * Knowledge" TK), or the first two letters of a single word ("Economics" gives EC), in capitals. A script without case gives its first letter alone,
 * since two letters cut out of a word there may join or read as another word, and a wide letter fills the room of two. Words are runs of letters and
 * digits. A name with none gives its first character. The dot's colour and the full name (the button's name, and beside it on hover) tell two alike apart.
 */
export function shortName(name: string): string {
  const words = name.normalize("NFC").match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
  if (words.length === 0) return firstGrapheme(name.trim());
  const head = words[0] ?? "";
  const first = firstGrapheme(head);
  if (!cased(first) && !/\p{N}/u.test(first)) return first;
  if (words.length === 1) {
    const second = firstGrapheme(head.slice(first.length));
    return (first + (cased(second) || /\p{N}/u.test(second) ? second : "")).toUpperCase();
  }
  const last = firstGrapheme(words[words.length - 1] ?? "");
  return (first + (cased(last) || /\p{N}/u.test(last) ? last : "")).toUpperCase();
}

/**
 * How many of a goal meter's `cells` are lit: today's counted time against its goal. All of them only once the goal is met, at least one once any time
 * is counted, and none on a rest day.
 */
export function meterCells(today: Pick<Today, "focusedS" | "goalS" | "streakDay">, cells: number): number {
  const n = Math.max(0, Math.floor(cells));
  if (n === 0 || today.goalS <= 0) return 0;
  if (today.streakDay || today.focusedS >= today.goalS) return n;
  if (!(today.focusedS > 0)) return 0;
  return Math.max(1, Math.min(n - 1, Math.floor((today.focusedS / today.goalS) * n)));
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
  /** Every live subject in the tree's order: the rail's discs. */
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
  /** Shut at once with the pointer on it: until the pointer moves away from that spot, it does not open again. */
  still?: boolean;
  /** A button went down on the rail and is not up yet: the sidebar waits, or it would slide in between and the click would be lost. */
  pressed?: boolean;
}

export type IntentEvent =
  | { type: "enter" | "move"; t: number; x: number; y: number }
  | { type: "leave"; t: number }
  /** A button went down on the rail, and came up again, wherever that was. */
  | { type: "press" | "lift"; t: number }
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
  // The press is for the rail's button, so nothing opens under it; a pull to the right still does ("open").
  if (s.pressed && (e.type === "enter" || e.type === "move")) return { ...s, inside: true, x: e.x, y: e.y, at: e.t };
  // The rail comes back under a pointer that never moved, and the browser says it entered: the user who pressed Escape has not asked for the sidebar.
  if (s.still && (e.type === "enter" || e.type === "move")) {
    if (Math.hypot(e.x - s.x, e.y - s.y) <= THROUGH_PX) return { ...s, inside: true };
    s = { ...s, still: false };
  }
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
    case "press":
      return s.phase === "closed" || s.phase === "arming" ? { ...s, phase: "closed", since: e.t, pressed: true } : s;
    case "lift":
      // What was pressed has opened: the sidebar stays in until the pointer moves on.
      return s.pressed ? { ...s, pressed: false, still: s.inside } : s;
    case "open":
      return { ...s, phase: "open", since: e.t, still: false, pressed: false };
    case "close":
      return { ...s, phase: "closed", since: e.t, still: s.inside };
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
 * The seconds a clock-driven timer shows: the focused seconds of the last tick, plus the time since they were seen, up to a minute. The session's times do
 * not say when that tick came (a sleep counts nowhere), so the caller keeps when it first saw them: a sleep or a late tick never runs it on by more than
 * a minute, and it never starts ahead of the store.
 */
export function liveSeconds(focusedS: number, seenAt: number, now: number): number {
  return focusedS + Math.min(RUN_ON_S, Math.max(0, Math.floor((now - seenAt) / 1000)));
}

/**
 * When a clock-driven session's last tick came, as near as its first sight at `now` can tell (after a reload, mid-minute): when its focused, idle and
 * distracted time together reached what they hold, if that is within the last minute. Later than that a sleep lies somewhere in between, which counts
 * nowhere, so the tick is taken to come now.
 */
export function lastTickAt(session: { startedAt: number; focusedS: number; idleS: number; distractedS: number }, now: number): number {
  const reached = session.startedAt + (session.focusedS + session.idleS + session.distractedS) * 1000;
  return reached <= now && now - reached <= RUN_ON_S * 1000 ? reached : now;
}

/** A session counts from this many focused seconds (decision 4). */
export const COUNTS_FROM_S = COUNT_FROM_S;

/** What a stopped session says, briefly. */
export function stopText(name: string, stopped: { session: { focusedS: number }; counted: boolean }): string {
  return stopped.counted ? `${name}: ${Math.floor(stopped.session.focusedS / 60)} min. Counted.` : "Under 10 minutes, so this one does not count.";
}

/** The ground the shell is made of (tokens.css --ground), and the least a subject's colour must stand off it to be seen as a shape (WCAG 1.4.11). */
export const GROUND = "#0e0d0b";
const GROUND_LEAST = 3;
/** The grey of a colour that cannot be read. */
const NO_COLOR = [142 / 255, 149 / 255, 140 / 255];

function luminance(rgb: readonly number[]): number {
  const [r, g, b] = rgb.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function hexRgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

/** How far two colours stand apart, 1 to 21 (WCAG). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(hexRgb(a)), luminance(hexRgb(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * A subject's colour in the shell as numbers, 0 to 1 each: lifted to full strength as its leaves and label are in the garden, and then, for the
 * few colours still too dark to be seen as a shape on the shell's ground (a deep blue or a black from an import), paled a tenth at a time until
 * it stands 3:1 off it. Every pigment is far past that as it is, so a pigment is exactly its garden colour.
 */
function uiRgb(hex: string): number[] {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return NO_COLOR;
  let rgb = subjectGlow(hex).map((v) => Math.min(1, Math.max(0, v)));
  const ground = luminance(hexRgb(GROUND));
  // 40 steps reach white to within a sixtieth, which stands 19:1 off the ground.
  // Measured as it will be shown, in whole steps of 255.
  const shown = (c: readonly number[]): number[] => c.map((v) => Math.round(v * 255) / 255);
  for (let i = 0; i < 40 && (luminance(shown(rgb)) + 0.05) / (ground + 0.05) < GROUND_LEAST; i++) rgb = rgb.map((v) => v + (1 - v) * 0.1);
  return shown(rgb);
}

/**
 * A subject's colour as the shell and the charts show it, as CSS: the colour its leaves have in the garden, never under 3:1 off the shell's
 * ground. Grey for a colour that cannot be read.
 */
export function uiColor(hex: string): string {
  const [r, g, b] = uiRgb(hex).map((v) => Math.round(v * 255));
  return `rgb(${r} ${g} ${b})`;
}

/** The inks a word may be written in on a subject's colour (a disc's short name, Start): the shell's own black, white, and black for the few colours between. */
export const BADGE_INKS = ["#0e0d0b", "#ffffff", "#000000"] as const;

/** The least a short name stands off its disc (WCAG 1.4.3, small text). */
export const BADGE_LEAST = 4.5;

/** How far an ink stands off a subject's colour in the shell (`uiColor`), 1 to 21. */
export function badgeContrast(hex: string, ink: string): number {
  const [hi, lo] = [luminance(uiRgb(hex)), luminance(hexRgb(ink))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The ink a word is written in on a subject's colour: the first of the shell's black, white and black that stands 4.5:1 off it. Black or
 * white always does (the worse of the two is never under 4.58:1), so every colour a subject can have gets a name that reads.
 */
export function badgeInk(hex: string): string {
  return BADGE_INKS.find((ink) => badgeContrast(hex, ink) >= BADGE_LEAST) ?? "#000000";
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

// ---- the Collection (P4, spec 2.3) ----

/** A rarity as a title: "Common", "Legendary". */
export const rarityTitle = (rarity: Rarity): string => rarity.charAt(0).toUpperCase() + rarity.slice(1);

/** What an unfound species shows in place of its name. */
export const UNFOUND_TEXT = "???";
/** The accessible name of "???". */
export const UNFOUND_LABEL = "Not found yet";

export interface CollectionRow {
  id: string;
  /** The catalogue's name. Never shown while the species is not found. */
  name: string;
  rarity: Rarity;
  found: boolean;
  /** Live plants of this species around the tree. */
  planted: number;
  /** When it was found: its species unlock's `at`, else its first plant's; null while not found. */
  foundAt: number | null;
  /** For a legendary not yet found: how to earn it, in plain words ("A 30-day streak", "100 hours"). */
  hint?: string;
}

export interface CollectionGroup {
  rarity: Rarity;
  title: string;
  found: number;
  total: number;
  rows: CollectionRow[];
}

export interface Collection {
  found: number;
  total: number;
  /** One group a rarity, common first, legendary last; each in catalogue order. */
  groups: CollectionGroup[];
}

/** How a legendary's milestone is earned, in plain words. */
export function milestoneText(m: { kind: "streak" | "hours"; at: number }): string {
  return m.kind === "streak" ? `A ${m.at}-day streak` : `${m.at} hours`;
}

/**
 * The herbarium: every catalogue species by rarity, found or not. A species is found once it has a species unlock (or, should that row be missing, a
 * plant); it is never un-found. A rarity with no species in the catalogue is left out.
 */
export function collection(
  plants: readonly Pick<Plant, "species" | "plantedAt">[],
  unlocks: readonly Unlock[],
  catalog: Pick<SpeciesCatalog, "species" | "milestones"> = SPECIES_CATALOG,
): Collection {
  const planted = new Map<string, { n: number; first: number }>();
  for (const p of plants) {
    const had = planted.get(p.species);
    planted.set(p.species, { n: (had?.n ?? 0) + 1, first: Math.min(had?.first ?? Infinity, p.plantedAt) });
  }
  const foundAt = new Map<string, number>();
  for (const u of unlocks) {
    if (u.kind !== "species") continue;
    foundAt.set(u.ref, Math.min(foundAt.get(u.ref) ?? Infinity, u.at));
  }
  const groups: CollectionGroup[] = [];
  for (const rarity of RARITIES) {
    const rows: CollectionRow[] = catalog.species
      .filter((s) => s.rarity === rarity)
      .map((s) => {
        const p = planted.get(s.id);
        const at = foundAt.get(s.id) ?? p?.first;
        const found = at !== undefined;
        const row: CollectionRow = { id: s.id, name: s.name, rarity, found, planted: p?.n ?? 0, foundAt: found ? at : null };
        const milestone = catalog.milestones.find((m) => m.species === s.id);
        if (!found && milestone) row.hint = milestoneText(milestone);
        return row;
      });
    if (rows.length === 0) continue;
    groups.push({ rarity, title: rarityTitle(rarity), found: rows.filter((r) => r.found).length, total: rows.length, rows });
  }
  const total = groups.reduce((n, g) => n + g.total, 0);
  return { found: groups.reduce((n, g) => n + g.found, 0), total, groups };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A local date ("YYYY-MM-DD") as the Collection shows it: "21 Dec 2026". The text as it is if it is not a date. */
export function dayText(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${Number(m[3])} ${month} ${m[1]}` : day;
}

/** A found species' count: "1 planted", "3 planted". */
export const plantedText = (n: number): string => `${Math.max(0, Math.floor(n))} planted`;

// ---- notes for plants, animals (P4) and decorations (P7b) ----

/** "a" or "an" before a word, by its first letter. */
export const article = (word: string): string => (/^[aeiou]/i.test(word.trim()) ? "an" : "a");

/** A species' catalogue name, or its id made readable when the catalogue does not have it. */
export function speciesName(id: string, catalog: Pick<SpeciesCatalog, "species"> = SPECIES_CATALOG): string {
  const name = catalog.species.find((s) => s.id === id)?.name ?? id.replace(/[-_]+/g, " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The note when a plant is planted: "Planted a clover.", or for the first of its species "New species: Moonflower. Rare.". */
export function plantNote(p: { species: string; rarity: Rarity; isNew: boolean }, catalog: Pick<SpeciesCatalog, "species"> = SPECIES_CATALOG): string {
  const name = speciesName(p.species, catalog);
  if (p.isNew) return `New species: ${name}. ${rarityTitle(p.rarity)}.`;
  const lower = name.toLowerCase();
  return `Planted ${article(lower)} ${lower}.`;
}

/** The note when an animal is unlocked: "A snail has come to the garden.", "An owl has come to the garden.". */
export function animalNote(id: string, catalog: Pick<AnimalCatalog, "animals"> = ANIMAL_CATALOG): string {
  const name = (catalog.animals.find((a) => a.id === id)?.name ?? id.replace(/[-_]+/g, " ")).toLowerCase();
  const a = article(name);
  return `${a.charAt(0).toUpperCase()}${a.slice(1)} ${name} has come to the garden.`;
}

/**
 * What was unlocked since the last read of the garden: unlocks of `kind` in `next` that `before` did not have, in `next`'s order. `before` undefined is
 * the first read: what was already there is not news, so none.
 */
export function newUnlocks(kind: Unlock["kind"], before: readonly Unlock[] | undefined, next: readonly Unlock[]): string[] {
  if (!before) return [];
  const had = new Set(before.filter((u) => u.kind === kind).map((u) => u.ref));
  const out: string[] = [];
  for (const u of next) {
    if (u.kind !== kind || had.has(u.ref)) continue;
    had.add(u.ref);
    out.push(u.ref);
  }
  return out;
}

/** The animals unlocked since the last read of the garden. */
export const newAnimals = (before: readonly Unlock[] | undefined, next: readonly Unlock[]): string[] => newUnlocks("animal", before, next);
/** The decorations earned since the last read of the garden (P7b). */
export const newDecor = (before: readonly Unlock[] | undefined, next: readonly Unlock[]): string[] => newUnlocks("decor", before, next);

/** The note when animals are unlocked together: one as animalNote says, two by name when that is short, more by count ("3 animals have come to the garden."). */
export function animalsNote(ids: readonly string[], catalog: Pick<AnimalCatalog, "animals"> = ANIMAL_CATALOG): string {
  if (ids.length === 1) return animalNote(ids[0] ?? "", catalog);
  if (ids.length === 2) {
    const [a, b] = ids.map((id) => (catalog.animals.find((x) => x.id === id)?.name ?? id.replace(/[-_]+/g, " ")).toLowerCase());
    const both = `${article(a ?? "").replace(/^a/, "A")} ${a} and ${article(b ?? "")} ${b} have come to the garden.`;
    if (both.length <= NOTE_MAX) return both;
  }
  return `${ids.length} animals have come to the garden.`;
}

/**
 * The note when decorations are earned (P7b): "New in the garden: a bench.", two by name in the order they are earned when that is short ("a bench and a
 * lantern"), several of one name by their count ("3 lanterns"), any others as "4 decorations".
 */
export function decorNote(ids: readonly string[], catalog: Pick<DecorCatalog, "decorations"> = DECOR_CATALOG): string {
  const place = (id: string): number => decorRank(id, catalog);
  const names = [...ids].sort((a, b) => place(a) - place(b)).map((id) => (catalog.decorations[place(id)]?.name ?? id.replace(/[-_]+/g, " ")).toLowerCase());
  const say = (what: string): string => `New in the garden: ${what}.`;
  const [a = "", b = ""] = names;
  if (names.length === 1) return say(`${article(a)} ${a}`);
  if (names.length > 1 && names.every((x) => x === a)) return say(countText(names.length, a));
  if (names.length === 2) {
    const both = say(`${article(a)} ${a} and ${article(b)} ${b}`);
    if (both.length <= NOTE_MAX) return both;
  }
  return say(countText(names.length, "decoration"));
}

/** The longest a note's text may be, so it stays on one short line under the top line. */
export const NOTE_MAX = 48;

export interface Note {
  text: string;
  /** Counts every note ever queued: a key that tells two notes with the same text apart. */
  n: number;
  /** A plant's note: it waits ahead of the animal, decoration and goal notes. */
  first?: true;
  /** An animals note: the animals it names, so animals unlocked while it waits join it. */
  animals?: string[];
  /** A decorations note: the decorations it names, joined in the same way. */
  decor?: string[];
  /** A lucky visitor's note (it has come, it has gone): a later one takes the place of one still waiting. */
  visit?: true;
}

/** The notes that carry what they name. */
type UnlockNote = "animals" | "decor";

/** The most notes that wait behind the one showing, so a burst of news never keeps a note waiting long. */
export const NOTES_WAITING = 3;

/**
 * Notes show one at a time, each for its while; the first in the queue is the one showing and is never moved or cut short. A new note waits behind
 * those queued, except that a plant's note (`first`) goes ahead of every waiting note that is not a plant's. A text already in the queue is not queued
 * again, unless it names something the queued one does not (a second lantern while "a lantern" shows). Past NOTES_WAITING waiting, the oldest goal note
 * goes first, then the oldest animals or decorations note, then the oldest plant note. A lucky visitor's note (`visit`) first drops any visitor's note
 * still waiting, so an old one never shows beside the visitor that took its place; the note showing stays.
 */
export function queueNote(queue: readonly Note[], text: string, n: number, opts: { first?: boolean; animals?: readonly string[]; decor?: readonly string[]; visit?: boolean } = {}): Note[] {
  if (opts.visit) queue = queue.filter((x, i) => i === 0 || !x.visit);
  const adds = (kind: UnlockNote, x: Note): boolean => opts[kind]?.some((id) => !x[kind]?.includes(id)) ?? false;
  if (queue.some((x) => x.text === text && !adds("animals", x) && !adds("decor", x))) return [...queue];
  const note: Note = { text, n };
  if (opts.first) note.first = true;
  if (opts.visit) note.visit = true;
  if (opts.animals) note.animals = [...opts.animals];
  if (opts.decor) note.decor = [...opts.decor];
  const [head, ...waiting] = queue;
  if (!head) return [note];
  if (note.first) {
    const at = waiting.findIndex((x) => !x.first);
    waiting.splice(at < 0 ? waiting.length : at, 0, note);
  } else waiting.push(note);
  const rank = (x: Note): number => (x.first ? 2 : x.animals || x.decor ? 1 : 0);
  while (waiting.length > NOTES_WAITING) {
    const low = Math.min(...waiting.map(rank));
    waiting.splice(waiting.findIndex((x) => rank(x) === low), 1);
  }
  return [head, ...waiting];
}

/**
 * What was unlocked since the last read joins the queue as one note for its kind. If a note of that kind is already waiting (not showing), it joins it,
 * in its place, so a run of unlocks makes one note however many reads it took.
 */
function queueUnlocks(queue: readonly Note[], kind: UnlockNote, ids: readonly string[], n: number, words: (ids: readonly string[]) => string): Note[] {
  if (ids.length === 0) return [...queue];
  const at = queue.findIndex((x, i) => i > 0 && x[kind]);
  const was = at < 0 ? undefined : queue[at];
  const had = was?.[kind];
  if (!was || !had) return queueNote(queue, words(ids), n, { [kind]: ids });
  const all = [...had, ...ids.filter((id) => !had.includes(id))];
  const out = [...queue];
  out[at] = { text: words(all), n: was.n, [kind]: all };
  return out;
}

/** Animals unlocked since the last read join the queue as one note. */
export const queueAnimals = (queue: readonly Note[], ids: readonly string[], n: number, catalog: Pick<AnimalCatalog, "animals"> = ANIMAL_CATALOG): Note[] =>
  queueUnlocks(queue, "animals", ids, n, (all) => animalsNote(all, catalog));
/** Decorations earned since the last read join the queue as one note (P7b). */
export const queueDecor = (queue: readonly Note[], ids: readonly string[], n: number, catalog: Pick<DecorCatalog, "decorations"> = DECOR_CATALOG): Note[] =>
  queueUnlocks(queue, "decor", ids, n, (all) => decorNote(all, catalog));

/** Decorations of one name in Stats: "here" or "at 30h" when there is one, else "3 of 16, next at 130h", "at 50h" before the first, "all 16 here" at the end. */
export function decorGroupText(g: { here: number; total: number; nextHours: number | null }): string {
  if (g.nextHours === null) return g.total === 1 ? "here" : `all ${g.total} here`;
  return g.here === 0 ? `at ${g.nextHours}h` : `${g.here} of ${g.total}, next at ${g.nextHours}h`;
}

// ---- the animal limit (P4, spec 2.4) ----

/** The most animals the limit allows: 5. */
export const ANIMALS_LIMIT = ANIMAL_CATALOG.maxLimit;

/** Whether a stepper can move the animal limit that way: not below 0, not past 5. */
export const canStepAnimals = (n: number, delta: -1 | 1, limit: number = ANIMALS_LIMIT): boolean => (delta < 0 ? n > 0 : n < limit);

/** One press of the animal limit's stepper: the value it sends, or undefined at either end, where the press does nothing. */
export function stepAnimals(n: number, delta: -1 | 1, limit: number = ANIMALS_LIMIT): number | undefined {
  const m = Math.min(limit, Math.max(0, Math.floor(n)));
  return canStepAnimals(m, delta, limit) ? m + delta : undefined;
}

// ---- P5: rules (spec 2.7 "How P5 detects") ----

/** What a rule matches, in a word: the app's name or the window's title. */
export const MATCH_TEXT: Readonly<Record<MatchOn, string>> = { app: "App", title: "Title" };

/** A rule's flag in words. `manual` belongs to allow rules, `mapped` to block rules. */
export const FLAG_TEXT: Readonly<Record<RuleFlag, string>> = {
  manual: "Only in sessions you start",
  mapped: "Study when the title matches a subject",
};

/** The flag a kind of rule may carry, or null (map rules carry none). */
export const flagOf = (kind: RuleKind): RuleFlag | null => (kind === "allow" ? "manual" : kind === "block" ? "mapped" : null);

/** A rule's flag in words, or "" when it has none or one that does not belong to its kind. */
export function flagText(rule: { kind: RuleKind; flag: RuleFlag | null }): string {
  return rule.flag !== null && flagOf(rule.kind) === rule.flag ? FLAG_TEXT[rule.flag] : "";
}

/** A pattern's alternatives as chips: split on `|`, trimmed, empty ones dropped; their case is kept, as the user typed it. */
export function patternWords(pattern: string): string[] {
  return pattern
    .split("|")
    .map((w) => w.trim())
    .filter((w) => w.length > 0);
}

/**
 * Words typed for a subject's keyword rule, as a pattern: split on `|`, commas and new lines, trimmed, empty ones dropped, and a word already there in any
 * case dropped. "" when nothing is left (the store then refuses it).
 */
export function keywordPattern(text: string, known: readonly string[] = []): string {
  // Words the subject's rules already hold (`known`), in any case, are left out too.
  const seen = new Set<string>(known.map((w) => w.trim().toLowerCase()));
  const out: string[] = [];
  for (const raw of text.split(/[|,\r\n]/)) {
    const w = raw.trim();
    const key = w.toLowerCase();
    if (w === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(w);
  }
  return out.join("|");
}

/** Why typed words that a subject's rules already hold add nothing, and, when a rule holding one is turned off, what to do about it. */
export function knownText(text: string, rules: readonly { pattern: string; enabled: boolean }[]): string {
  const typed = patternWords(keywordPattern(text)).map((w) => w.toLowerCase());
  const live = new Set(rules.filter((r) => r.enabled).flatMap((r) => patternWords(r.pattern).map((w) => w.toLowerCase())));
  const one = typed.length === 1;
  const said = one ? "That word is already here." : "Those words are already here.";
  if (typed.every((w) => live.has(w))) return said;
  return `${said} ${one ? "Turn its rule on to use it." : "Turn their rules on to use them all."}`;
}

/**
 * How a row of the trash reads (Settings, "Recently removed"), so two deleted keyword rules of one subject, or a rule and a subject of one name, can be
 * told apart: "Economics rule: macro, micro" (a map rule, with its words), "YouTube rule", "IB section", "Economics". `restore` is the Restore button's
 * accessible name: "Restore Economics rule: macro, micro", "Restore subject Economics".
 */
export function trashText(e: { kind: "sections" | "subjects" | "rules"; name: string; ruleKind?: string; pattern?: string }): { kind: string; words: string; restore: string } {
  if (e.kind === "sections") return { kind: " section", words: "", restore: `Restore section ${e.name}` };
  if (e.kind === "subjects") return { kind: "", words: "", restore: `Restore subject ${e.name}` };
  const words = e.ruleKind === "map" && e.pattern !== undefined ? patternWords(e.pattern).join(", ") : "";
  return { kind: " rule", words: words ? `: ${words}` : "", restore: `Restore ${e.name} rule${words ? `: ${words}` : ""}` };
}

/** A keyword pattern as the user edits it: its words, comma separated. */
export const keywordText = (pattern: string): string => patternWords(pattern).join(", ");

/** One kind's rules in rule order (sort, then id). */
export function rulesOf<T extends { kind: RuleKind; sort: number; id: string }>(rules: readonly T[], kind: RuleKind): T[] {
  return inRuleOrder(rules).filter((r) => r.kind === kind);
}

/**
 * Every rule's id in rule order, with one kind's rules put in the order `ids` gives, in the places that kind already holds. This whole list is what goes to
 * store.reorderRules, so moving an allow rule never moves a block or map rule. Undefined when `ids` is not exactly that kind's rules.
 */
export function withKindOrder(rules: readonly { kind: RuleKind; sort: number; id: string }[], kind: RuleKind, ids: readonly string[]): string[] | undefined {
  const ordered = inRuleOrder(rules);
  const mine = ordered.filter((r) => r.kind === kind).map((r) => r.id);
  if (ids.length !== mine.length || new Set(ids).size !== ids.length || ids.some((id) => !mine.includes(id))) return undefined;
  let k = 0;
  return ordered.map((r) => (r.kind === kind ? ids[k++] : r.id));
}

/** Alt+ArrowUp or Alt+ArrowDown on a rule: one place up or down among its kind. The ids for store.reorderRules, or undefined at either end. */
export function stepRule(rules: readonly { kind: RuleKind; sort: number; id: string }[], id: string, delta: -1 | 1): string[] | undefined {
  const rule = rules.find((r) => r.id === id);
  if (!rule) return undefined;
  const mine = rulesOf(rules, rule.kind).map((r) => r.id);
  const i = mine.indexOf(id);
  if (i + delta < 0 || i + delta >= mine.length) return undefined;
  return withKindOrder(rules, rule.kind, placeAt(mine, id, i + delta));
}

/** A dragged rule let go at `index` among the rest of its kind (dropIndex): the ids for store.reorderRules, or undefined when nothing moves. */
export function dropRule(rules: readonly { kind: RuleKind; sort: number; id: string }[], id: string, index: number): string[] | undefined {
  const rule = rules.find((r) => r.id === id);
  if (!rule) return undefined;
  const mine = rulesOf(rules, rule.kind).map((r) => r.id);
  const next = placeAt(mine, id, index);
  if (next.every((x, i) => x === mine[i])) return undefined;
  return withKindOrder(rules, rule.kind, next);
}

/** What "Try a title" shows: the class, one word for it, and a short line saying why. */
export interface Tried {
  state: SampleState;
  verdict: string;
  detail: string;
  /** Whether a rule stands behind it: a keyword rule may sort a Neutral to a subject. */
  ruled: boolean;
}

/**
 * "Try a title" (Rules panel): classes typed text as a window title, or as an app name, with the rules in force (map rules of archived or deleted
 * subjects left out) and no idle time. Pure: the text is used for this answer only and kept nowhere. Undefined for blank text. `noRule` is what to say when
 * nothing matches (app-rules.ts names the app).
 */
export function tryText(
  text: string,
  as: MatchOn,
  rules: readonly Rule[],
  subjects: readonly Subject[],
  manual: boolean,
  noRule = as === "title" ? "No rule matches this title." : "No rule matches.",
): Tried | undefined {
  if (text.trim() === "") return undefined;
  const live = new Set(subjects.filter((s) => !s.archived).map((s) => s.id));
  const sample = as === "title" ? { app: "", title: text, idleS: 0 } : { app: text, title: "", idleS: 0 };
  const c = classify(sample, rulesInForce(rules, live), Infinity, manual);
  const rule = c.ruleId === null ? undefined : rules.find((r) => r.id === c.ruleId);
  const subject = c.subjectId === null ? undefined : subjects.find((s) => s.id === c.subjectId);
  const forSubject = subject ? ` Sorted to ${subject.name}.` : "";
  if (c.state === "distract") return { state: c.state, verdict: "Distracting", detail: `Blocked by ${rule?.label ?? "a rule"}.${forSubject}`, ruled: true };
  if (c.state === "study") {
    const by = rule ? (rule.kind === "map" ? `the keywords for ${subject?.name ?? "a subject"}` : rule.label) : "a rule";
    return { state: c.state, verdict: "Study", detail: `Counted by ${by}.${forSubject}`, ruled: true };
  }
  return {
    state: c.state,
    verdict: "Neutral",
    detail: `${subject ? `No allow or block rule matches.${forSubject}` : noRule} ${manual ? "In a session you start it counts as focused." : "It starts nothing on its own."}`,
    ruled: c.subjectId !== null,
  };
}

/** Said while window titles cannot be read: what "Try a title" answers is what the rules say, and none of them gets a title to go by. */
export const TITLES_UNREAD = "macOS does not let Tilth read window titles, so rules on titles match nothing for now.";

/** The line under the verdict on a title: TITLES_UNREAD where a rule matched that matches nothing just now, else "". */
export const titleCaveat = (tried: Tried | undefined, titles: Titles): string => (tried?.ruled && titles !== "on" ? TITLES_UNREAD : "");

// ---- P5: the idle limit ----

/** The idle limit's steppers move it this many seconds. */
export const IDLE_STEP_S = 30;

/** Seconds as the idle limit reads: "30 s", "2 min", "2 min 30 s". */
export function idleText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m === 0) return `${r} s`;
  return r === 0 ? `${m} min` : `${m} min ${r} s`;
}

/** The idle limit in its field: m:ss. */
export function idleField(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export const IDLE_TYPED_ERROR = "Type m:ss, from 0:30 to 30:00.";

/** A typed idle limit: "2:30" (m:ss), "2" (minutes), "45s" or "45 s" (seconds), "3 min". 30 s to 30 min, else IDLE_TYPED_ERROR. */
export function parseIdle(typed: string): { seconds: number } | { error: string } {
  const t = typed.trim().toLowerCase();
  let s: number | undefined;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,2}):([0-5]\d)$/.exec(t))) s = Number(m[1]) * 60 + Number(m[2]);
  else if ((m = /^(\d{1,2})\s*(?:m|min|mins|minutes?)?$/.exec(t))) s = Number(m[1]) * 60;
  else if ((m = /^(\d{1,4})\s*(?:s|sec|secs|seconds?)$/.exec(t))) s = Number(m[1]);
  if (s === undefined || s < IDLE_MIN_S || s > IDLE_MAX_S) return { error: IDLE_TYPED_ERROR };
  return { seconds: s };
}

/** A stepper press on the idle limit: to the next multiple of 30 s up or down, kept within 30 s to 30 min. Undefined at either end. */
export function stepIdle(seconds: number, delta: -1 | 1): number | undefined {
  const s = Math.min(IDLE_MAX_S, Math.max(IDLE_MIN_S, Math.round(seconds)));
  const next = delta > 0 ? Math.floor(s / IDLE_STEP_S) * IDLE_STEP_S + IDLE_STEP_S : Math.ceil(s / IDLE_STEP_S) * IDLE_STEP_S - IDLE_STEP_S;
  const clamped = Math.min(IDLE_MAX_S, Math.max(IDLE_MIN_S, next));
  return clamped === s ? undefined : clamped;
}

// ---- P5: the focus bar ----

/** The state a manual session's samples put it in, as one word; null before the first sample (and always on the clock). */
export function stateWord(state: SampleState | null): "Focused" | "Idle" | "Distracted" | null {
  if (state === null) return null;
  return state === "idle" ? "Idle" : state === "distract" ? "Distracted" : "Focused";
}

/**
 * The focused, idle and distracted cells of a bar `cells` long, in proportion to their seconds (largest remainder). Every part above 0 gets a cell when
 * there are cells enough, taken from the largest part. All focused when nothing is known yet.
 */
export function barCells(focusedS: number, idleS: number, distractedS: number, cells: number): [number, number, number] {
  const parts = [focusedS, idleS, distractedS].map((v) => Math.max(0, v));
  const total = parts[0] + parts[1] + parts[2];
  const n = Math.max(0, Math.floor(cells));
  if (total <= 0) return [n, 0, 0];
  const exact = parts.map((v) => (v / total) * n);
  const out = exact.map(Math.floor) as [number, number, number];
  let left = n - out[0] - out[1] - out[2];
  const order = [0, 1, 2].sort((a, b) => exact[b] - out[b] - (exact[a] - out[a]) || a - b);
  for (let i = 0; left > 0; i = (i + 1) % 3, left--) out[order[i]]++;
  for (let i = 0; i < 3; i++) {
    if (parts[i] > 0 && out[i] === 0) {
      const big = [0, 1, 2].reduce((a, b) => (out[b] > out[a] ? b : a));
      if (out[big] > 1) {
        out[big]--;
        out[i]++;
      }
    }
  }
  return out;
}

/**
 * How many cells a bar has in `room` px of width when a cell is `cell` px wide: as many as fit, never under `least` (the bar's room is never made
 * narrower than that) nor over `most`. An unmeasured room or cell gives `most`.
 */
export function fitCells(room: number, cell: number, least: number, most: number): number {
  if (!(room > 0) || !(cell > 0)) return most;
  return Math.max(least, Math.min(most, Math.floor(room / cell + 0.01)));
}

/** The bar's legend: "42 min focused · 3 idle · 1 distracted", whole minutes. */
export function barLegend(focusedS: number, idleS: number, distractedS: number): string {
  const m = (s: number): number => Math.floor(Math.max(0, s) / 60);
  return `${m(focusedS)} min focused \u00b7 ${m(idleS)} idle \u00b7 ${m(distractedS)} distracted`;
}

/** The bar's short legend beside the timer (which shows the focused time): "4m idle · 1m distracted". */
export function barAside(idleS: number, distractedS: number): string {
  const m = (s: number): number => Math.floor(Math.max(0, s) / 60);
  return `${m(idleS)}m idle \u00b7 ${m(distractedS)}m distracted`;
}

/**
 * The seconds a sample-driven timer shows: the focused seconds the store last gave, plus, while focused, the time since they were seen, at most one
 * sample's worth (SAMPLE_CAP_S). Idle or distracted, it stands still.
 */
export function trackedSeconds(focusedS: number, seenAt: number, now: number, focused: boolean): number {
  if (!focused) return focusedS;
  return focusedS + Math.min(SAMPLE_CAP_S, Math.max(0, Math.floor((now - seenAt) / 1000)));
}

/** The composer's quiet line during an auto session: "Tracking Econ  12 min", or "Tracking Unsorted  3 min". */
export function trackingText(name: string | undefined, focusedS: number): string {
  return `Tracking ${name ?? "Unsorted"}  ${Math.floor(Math.max(0, focusedS) / 60)} min`;
}

// ---- P5: the Review inbox ----

/** The rail's count: "" for none, then the number, "9+" past 9. */
export const inboxBadge = (n: number): string => (n <= 0 ? "" : n > 9 ? "9+" : String(Math.floor(n)));

/** A time of day by the local clock, 24 hours: "09:05". */
export function timeText(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** When an inbox session ran: "Today 14:05 to 15:10", "Yesterday 09:00 to 09:40", "Mon 14 Dec 14:05 to 15:10". */
export function inboxWhen(s: { startedAt: number; endedAt: number }, now: number): string {
  const days = daysBetween(s.startedAt, now);
  const d = new Date(s.startedAt);
  const day = days === 0 ? "Today" : days === 1 ? "Yesterday" : `${SHORT_DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return `${day} ${timeText(s.startedAt)} to ${timeText(s.endedAt)}`;
}

/** Whole focused minutes: "42 min". */
export const minText = (seconds: number): string => `${Math.floor(Math.max(0, seconds) / 60)} min`;

/** An inbox session's idle and distracted time, each only when it is a minute or more: "4 min idle", "4 min idle, 2 min distracted", or "" for none. */
export function inboxAside(s: { idleS: number; distractedS: number }): string {
  const parts: string[] = [];
  if (s.idleS >= 60) parts.push(`${minText(s.idleS)} idle`);
  if (s.distractedS >= 60) parts.push(`${minText(s.distractedS)} distracted`);
  return parts.join(", ");
}

/** A session's parts under this many focused minutes are discarded when it is split (spec 2.7). */
export const SPLIT_KEEP_MIN = COUNT_FROM_S / 60;

/** Where Split may cut: whole minutes strictly inside the session. Undefined when the session is too short to hold one. */
export function splitRange(s: { startedAt: number; endedAt: number }): { min: number; max: number; step: number } | undefined {
  const step = 60_000;
  const min = Math.floor(s.startedAt / step) * step + step;
  const max = Math.ceil(s.endedAt / step) * step - step;
  return min <= max ? { min, max, step } : undefined;
}

/** Split's starting place: the whole minute nearest the middle, inside the range. */
export function splitMiddle(s: { startedAt: number; endedAt: number }): number | undefined {
  const r = splitRange(s);
  if (!r) return undefined;
  const mid = Math.round((s.startedAt + s.endedAt) / 2 / r.step) * r.step;
  return Math.min(r.max, Math.max(r.min, mid));
}

/**
 * The cut in force: `at` kept inside what the session can be cut at now. A split gives its first part the session's own id and the cut as its new end, so
 * the time picked before it is no longer inside. Undefined when nothing can be cut.
 */
export function splitCut(s: { startedAt: number; endedAt: number }, at: number): number | undefined {
  const r = splitRange(s);
  return r && Math.min(r.max, Math.max(r.min, at));
}

/**
 * Both parts' focused minutes if the session were split at `at` (strictly inside it): the store's own cut, by its runs (splitSession), so what this says is
 * what Split does. `kept` says whether each part reaches 10 minutes; the other is discarded.
 */
export function splitPreview(s: Pick<InboxSession, "startedAt" | "endedAt" | "focusedS" | "runs">, at: number): { first: number; second: number; kept: [boolean, boolean] } {
  const runs = s.runs.map(([startedAt, endedAt], i) => ({ id: String(i), startedAt, endedAt }));
  const { first, second } = splitSession({ ...s, idleS: 0, distractedS: 0 }, runs, at, (from, startedAt) => ({ ...from, startedAt }));
  return { first: Math.floor(first.focusedS / 60), second: Math.floor(second.focusedS / 60), kept: [first.status === "inbox", second.status === "inbox"] };
}

/** Split's preview in words: "Before: 20 min. After: 8 min, discarded." */
export function splitText(p: { first: number; second: number; kept: [boolean, boolean] }): string {
  const one = (n: number, keep: boolean): string => `${n} min${keep ? "" : ", discarded"}`;
  return `Before: ${one(p.first, p.kept[0])}. After: ${one(p.second, p.kept[1])}.`;
}

// ---- P5: onboarding's apps ----

/** The seeded (and any other) allow and block rules, in rule order, for "Which apps count as study?" and "Which ones pull you away?". */
export function appChoices<T extends { kind: RuleKind; sort: number; id: string }>(rules: readonly T[]): { allow: T[]; block: T[] } {
  return { allow: rulesOf(rules, "allow"), block: rulesOf(rules, "block") };
}

/** The rules whose box differs from how they stand: each with the enabled it should take. A rule left out of `checked` stays as it is. */
export function choiceChanges(rules: readonly { id: string; enabled: boolean }[], checked: ReadonlyMap<string, boolean>): { id: string; enabled: boolean }[] {
  return rules.flatMap((r) => {
    const want = checked.get(r.id);
    return want === undefined || want === r.enabled ? [] : [{ id: r.id, enabled: want }];
  });
}

// ---- P6: the Stats panel ----

/** The ranges, in the order the panel offers them. */
export const STATS_RANGES: readonly { id: StatsQuery["range"]; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "term", label: "Term" },
  { id: "all", label: "All" },
  { id: "custom", label: "Custom" },
];

export type StatsTab = "overview" | "subjects" | "trend" | "lockin" | "blocked" | "rhythm" | "distraction" | "garden" | "records";

/** The nine views, in the order of their tabs. */
export const STATS_TABS: readonly { id: StatsTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "subjects", label: "Subjects" },
  { id: "trend", label: "Trend" },
  { id: "lockin", label: "Lock-in" },
  { id: "blocked", label: "Blocked" },
  { id: "rhythm", label: "Rhythm" },
  { id: "distraction", label: "Distraction" },
  { id: "garden", label: "Garden" },
  { id: "records", label: "Records" },
];

/** The tab a key moves to from tab `i` of `n`: Left and Right go round, Home and End to the ends. Undefined for any other key. */
export function stepTab(i: number, n: number, key: string): number | undefined {
  if (key === "ArrowRight") return (i + 1) % n;
  if (key === "ArrowLeft") return (i - 1 + n) % n;
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  return undefined;
}

/** How a chart's marks lie: in a row, on a calendar (a week a column, Monday on top), or on a weekday by hour grid. */
export type MarkLayout = "row" | "weeks" | "hours";

/**
 * The mark an arrow key picks next in a chart of `n`, from the one picked. Up and Down move in a row as Left and Right do; on a calendar Left and Right
 * move a week; on the hour grid Up and Down move a weekday, and Left and Right stay in it. With nothing picked, a key picks the first mark, or the last
 * one with Left, Up or End. At an edge it stays. Undefined for any other key, or no marks.
 */
export function stepMark(layout: MarkLayout, picked: number | undefined, n: number, key: string): number | undefined {
  const by: Record<MarkLayout, Record<string, number>> = {
    row: { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 },
    weeks: { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 },
    hours: { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -24, ArrowDown: 24 },
  };
  if (n <= 0) return undefined;
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  const step = by[layout][key];
  if (step === undefined) return undefined;
  if (picked === undefined || picked >= n) return step < 0 ? n - 1 : 0;
  const next = picked + step;
  if (next < 0 || next >= n) return picked;
  if (layout === "hours" && Math.abs(step) === 1 && Math.floor(next / 24) !== Math.floor(picked / 24)) return picked;
  return next;
}

/** A local date with its weekday: "Mon 21 Dec 2026". */
export const dayWords = (day: string): string => `${WEEKDAYS[weekdayOf(day) - 1].short} ${dayText(day)}`;

/** Two local dates, ends included, saying each month and year once: "14 to 20 Dec 2026", "30 Nov to 6 Dec 2026", "28 Dec 2026 to 3 Jan 2027". */
export function spanText(from: string, to: string): string {
  if (from === to) return dayText(to);
  const [d, month, year] = dayText(from).split(" ");
  const same = from.slice(0, 7) === to.slice(0, 7) ? d : from.slice(0, 4) === to.slice(0, 4) ? `${d} ${month}` : `${d} ${month} ${year}`;
  return `${same} to ${dayText(to)}`;
}

/** A day's or a week's name in a readout. */
export const bucketText = (b: { from: string; to: string }, unit: "day" | "week"): string => (unit === "day" ? dayWords(b.from) : spanText(b.from, b.to));

/**
 * What stands under a chart along time, one for each point, undefined where nothing does. Up to 10 days: every day, "Mon 21". More days: the Mondays,
 * "14 Dec". Weeks: the ones a month starts in, January by its year; past 60 weeks only a quarter's months, and past 4 years only the years.
 */
export function timeTicks(points: readonly { from: string; to: string }[], unit: "day" | "week"): (string | undefined)[] {
  const short = (day: string): string => dayText(day).split(" ").slice(0, 2).join(" ");
  if (unit === "day") {
    const few = points.length <= 10;
    return points.map((p) => (few ? `${WEEKDAYS[weekdayOf(p.from) - 1].short} ${Number(p.from.slice(8))}` : weekdayOf(p.from) === 1 ? short(p.from) : undefined));
  }
  const every = points.length > 208 ? 12 : points.length > 60 ? 3 : 1;
  return points.map((p) => {
    const starts = p.from.slice(8) === "01" || p.from.slice(0, 7) !== p.to.slice(0, 7);
    const month = Number(p.to.slice(5, 7)) - 1;
    if (!starts || month % every !== 0) return undefined;
    return month === 0 ? p.to.slice(0, 4) : MONTHS[month];
  });
}

/** The earliest date the panel takes: a year still being typed ("0202") is before it, and is not asked for or saved. */
const EARLIEST_TYPED = "1970-01-01";

/** Whether a date field's value is a whole date the user can mean: not empty, not a year half typed, not after today. */
export const typedDay = (value: string, today: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= EARLIEST_TYPED && value <= today;

/** What to do with the term's date: save it (an emptied field clears it), refuse a day after today, or go back to the saved one (half typed, or the same). */
function termStep(value: string, saved: string, today: string, partial: boolean): "save" | "refuse" | "back" {
  if (value === saved || (value === "" && partial)) return "back";
  if (value === "" || typedDay(value, today)) return "save";
  return value > today ? "refuse" : "back";
}

/**
 * An edit of the term's date. A typed date is a date after every key, so it is settled only on Enter or on leaving the field; one from the calendar is
 * settled at once. GTK's calendar gives a date for every month passed on the way, so `before` keeps what stood before the edit, and `sent` what was last saved.
 */
export interface TermEdit {
  typing: boolean;
  before: string;
  sent: string;
}

/** The field was pressed: a new edit of what is saved now. */
export const termOpened = (saved: string): TermEdit => ({ typing: false, before: saved, sent: saved });

/** A key was pressed in the field: from here on it is typed, and what the calendar saved before that stands. */
export const termTyped = (edit: TermEdit): TermEdit => (edit.typing ? edit : { typing: true, before: edit.sent, sent: edit.sent });

/**
 * The date in the field, settled: what to save, if anything (a refused date brings back the one from before the edit when the calendar saved others on the
 * way), and the edit from here on. `partial` is the field saying some of its parts are filled in and some are not.
 */
export function termSettle(edit: TermEdit, value: string, saved: string, today: string, partial: boolean): { step: "save" | "refuse" | "back"; save?: string; edit: TermEdit } {
  const step = termStep(value, saved, today, partial);
  if (step === "save") return { step, save: value, edit: { ...edit, sent: value, before: edit.typing ? value : edit.before } };
  if (step === "refuse" && edit.sent !== edit.before) return { step, save: edit.before, edit: { ...edit, sent: edit.before } };
  return { step, edit };
}

/** Whether a custom range has a year still being typed: no range yet, rather than two thousand years. */
export const halfTyped = (query: StatsQuery): boolean => query.range === "custom" && ((query.from ?? "") < EARLIEST_TYPED || (query.to ?? "") < EARLIEST_TYPED);

/** What the panel asks for while the range is not known yet. */
export function rangeAsk(query: StatsQuery, today: string): string {
  if (query.range === "term") return "Pick the day your term started.";
  const from = query.from ?? "";
  const to = query.to ?? "";
  if (/^\d{4}/.test(from) && from > today) return "That starts after today. Pick an earlier day.";
  return from >= EARLIEST_TYPED && to >= EARLIEST_TYPED && from > to ? "The first day is after the last. Swap them." : "Pick the first and the last day.";
}

/**
 * The query without a section or subject the filters no longer offer (merged away, or deleted with no time), and without a subject that is not in the
 * section picked any more (moved to another since, as pickSection clears one). `offer` gives what the filters offer a query (filterChoices). The same
 * object when nothing changes.
 */
export function keepOffered(query: StatsQuery, offer: (query: StatsQuery) => { sections: readonly { id: string }[]; subjects: readonly { id: string }[] }): StatsQuery {
  const lost = (id: string | null | undefined, list: readonly { id: string }[]): boolean => id !== null && id !== undefined && !list.some((x) => x.id === id);
  const kept = lost(query.sectionId, offer(query).sections) ? { ...query, sectionId: null } : query;
  return lost(kept.subjectId, offer(kept).subjects) ? { ...kept, subjectId: null } : kept;
}

/** Where an export went: a full path, or in a browser only the name it was offered under. */
export const savedText = (where: string): string => (/[\\/]/.test(where) ? `Saved to ${where}` : `Saved as ${where}`);

/** One of something, or several: "1 session", "12 sessions". */
export const countText = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * Stat tiles laid out in even rows (six as 6, 3, 2 or 1 across, never 4 and 2), each wide enough for its note where the width allows: the widest grid no
 * wider than `cols` that does it. Tiles never stand in one column to make room for a note while two fit side by side: the note is cut then, and the
 * readout has it whole.
 */
export function evenTiles(cols: number, tiles: readonly Tile[]): Chart {
  const want = Math.max(0, ...tiles.map((t) => (t.note ? cellsOf(t.note) : 0))) + 2;
  let even: Chart | undefined;
  for (let c = cols; c >= 36; c--) {
    const chart = statTiles({ cols: c, tiles });
    const across = chart.hits.filter((h) => h.row === 0).length;
    if (across === 0 || tiles.length % across !== 0) continue;
    if (even && across === 1) break;
    if (chart.hits[0].w >= Math.min(LOOK.tile.max, want)) return chart;
    even ??= chart;
  }
  return even ?? statTiles({ cols, tiles });
}
