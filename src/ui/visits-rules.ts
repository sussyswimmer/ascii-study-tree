// The pure rules of the first and returning visits (spec 2.8 "Closing and quitting", 2.11 "How P7 fills Settings and the first and returning visits"):
// when the garden counts as seen, what the what's-new card lists, where a card may stand so it never covers the tree, the tour's steps, the shape of
// its scrim, and what the recovery page says and offers. No DOM and no store: npm run check:shell asserts all of it.

import { boughLength } from "../render/tree.ts";
import { daysBetween } from "../state/garden-rules.ts";
import type { Recover, Recovery, WhatsNew } from "../state/types.ts";
import { animalsNote, countText, dayText, decorNote, minutesText, plantNote, timeText } from "./shell-rules.ts";

// ---- another garden in this one's place ----

/**
 * Whether the garden just read is another garden than the one shown (an import, a restored backup, a new garden after a recovery), so that nothing of
 * the old one may linger. A garden keeps its seed for life and its total never drops (spec 2.5), so either of those changing says so. They cannot say
 * it every time: a newer export of this same garden has its seed and more points, just as a garden that only grew has. So an import is also watched as
 * it is made (store.ts imports), and `swapped` says one has ended since the garden shown was read. Nothing before is a first read, not a
 * change.
 */
export function replaced(before: { seed: number; totalPoints: number } | undefined, next: { seed: number; totalPoints: number }, swapped = false): boolean {
  return before !== undefined && (swapped || before.seed !== next.seed || next.totalPoints < before.totalPoints);
}

/** The shell's panels that outlive a garden replaced under them: Settings alone, where the import was asked for and where it says how it ended. */
export const outlives = (panel: string | undefined): boolean => panel === "settings";

// ---- whether the window is up as the page loads ----

/**
 * Whether the main window is up once the page has loaded. `asked` is the window's own answer (after a start at login it is hidden and no event says
 * so). `said` is what "tilth://shown" has said since the page began to listen, which it does before it asks: an event is newer than the answer, so
 * it wins, and a window opened from the tray while the page was still loading is not left undrawn.
 */
export const shownAtLoad = (asked: boolean, said: boolean | undefined): boolean => said ?? asked;

// ---- when the garden counts as seen ----

/** "ask" is getWhatsNew, "mark" is markSeen. */
export type SeenStep = "ask" | "mark";

/** While the garden stays in sight it is marked seen this often, so a crash loses little. */
export const SEEN_EVERY_MS = 5 * 60_000;

/**
 * What to ask of the store as the garden comes into sight or goes out of it (`was`, then `now`): coming into sight asks what is new and only then
 * marks it seen, since marking resets what is counted from; going out of sight marks it once more. `quiet`: it came into sight by being opened on the
 * recovery page, which is no return from time away, so nothing is asked.
 */
export function seenSteps(was: boolean, now: boolean, quiet = false): SeenStep[] {
  if (was === now) return [];
  if (!now) return ["mark"];
  return quiet ? ["mark"] : ["ask", "mark"];
}

// ---- the what's-new card ----

/** The most lines the card lists before "and N more". */
export const NEWS_LINES = 6;

export type NewsLine =
  | { kind: "plant"; text: string; fresh: boolean }
  | { kind: "branch"; text: string; color: string }
  | { kind: "animals" | "decor" | "freeze" | "streak"; text: string };

export interface News {
  /** "Since yesterday 21:40". */
  since: string;
  lines: NewsLine[];
  /** How many lines were left out: "and 3 more". */
  more: number;
  /** "3 sessions to review", which opens the inbox; "" when nothing waits there. */
  inbox: string;
}

/**
 * Whole glyph cells a branch grew, by its drawn length at the opening camera: `cellUnits` is how many world units one cell spans there (main.ts works
 * it out from the camera's home distance and the cell's size).
 */
export function cellsGrown(from: number, to: number, cellUnits: number): number {
  if (!(cellUnits > 0)) return 0;
  return Math.max(0, Math.floor((boughLength(to) - boughLength(from)) / cellUnits + 1e-9));
}

/**
 * The focused minutes behind a branch's growth, for a branch that grew less than a cell. The store counts growth in points, which are minutes weighed
 * by the multipliers (spec 2.5), so `points` alone says up to half as much again as was studied. `week` is the subject's real minutes on each of the
 * last 7 local days, today first, and `days` how many days ago the garden was last seen: no more was studied since then than on those days together.
 * The smaller of the two is said. It is exact when nothing else was studied on the day the garden was last seen, and never more than the points.
 */
export function minutesGrown(points: number, week: readonly number[] | undefined, days: number): number {
  const grown = Math.max(1, Math.floor(points));
  if (!week || !(days >= 0) || days >= week.length) return grown;
  let studied = 0;
  for (let d = 0; d <= days; d++) studied += Math.max(0, week[d] ?? 0);
  return Math.max(1, Math.min(grown, Math.floor(studied)));
}

/**
 * "Economics branch grew 4 cells.", or by its minutes when that is under one cell: "Economics branch grew for 12m.". `minutes` are minutesGrown's;
 * left out, its points stand for them, as on a branch's label.
 */
export function branchText(name: string, from: number, to: number, cellUnits: number, minutes: number = Math.max(1, to - from)): string {
  const cells = cellsGrown(from, to, cellUnits);
  if (cells >= 1) return `${name} branch grew ${countText(cells, "cell")}.`;
  return `${name} branch grew for ${minutesText(minutes)}.`;
}

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** When the garden was last seen: "Since 09:12" earlier today, "Since yesterday 21:40", "Since Mon 14 Dec". */
export function sinceText(since: number, now: number): string {
  const days = daysBetween(since, now);
  if (days <= 0) return `Since ${timeText(since)}`;
  if (days === 1) return `Since yesterday ${timeText(since)}`;
  const d = new Date(since);
  return `Since ${SHORT_DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/**
 * What the card lists (spec 2.11), in this order: each new plant (the store gives new species first), each branch that grew (most grown first), the
 * animals that came (one line for them all), the decorations earned (one line too), a freeze that was used, a streak that ended. At most `cap` lines (NEWS_LINES, or fewer where the window
 * leaves the card less room), then how many more there are. The line that opens the inbox stands apart, after them, and counts as one of the lines,
 * so a long list never hides the one line that can be acted on. `weeks`: each subject's real minutes a day (Subject.week), for a branch that grew
 * less than a cell.
 */
export function newsOf(news: WhatsNew, cellUnits: number, now: number, cap: number = NEWS_LINES, weeks: Readonly<Record<string, readonly number[]>> = {}): News {
  const all: NewsLine[] = [];
  const days = daysBetween(news.since, now);
  for (const p of news.plants) all.push({ kind: "plant", text: plantNote(p), fresh: p.isNew });
  for (const b of news.branches) {
    all.push({ kind: "branch", text: branchText(b.name, b.from, b.to, cellUnits, minutesGrown(b.to - b.from, weeks[b.subjectId], days)), color: b.color });
  }
  if (news.animals.length > 0) all.push({ kind: "animals", text: animalsNote(news.animals) });
  if (news.decor.length > 0) all.push({ kind: "decor", text: decorNote(news.decor) });
  if (news.freezesUsed === 1) all.push({ kind: "freeze", text: "A streak freeze covered a missed day." });
  else if (news.freezesUsed > 1) all.push({ kind: "freeze", text: `${news.freezesUsed} streak freezes covered missed days.` });
  if (news.streakEnded !== null && news.streakEnded > 0) all.push({ kind: "streak", text: `Your ${news.streakEnded}-day streak ended.` });
  const inbox = news.inbox > 0 ? `${countText(Math.floor(news.inbox), "session")} to review` : "";
  const room = Math.max(1, Math.min(NEWS_LINES, Math.floor(cap)) - (inbox ? 1 : 0));
  const lines = all.length > room ? all.slice(0, room) : all;
  return { since: sinceText(news.since, now), lines, more: all.length - lines.length, inbox };
}

/**
 * The shapes the card may take, tried in this order until one stands clear of the tree: its widest with every line first, then narrower (a narrow
 * window leaves only a strip beside the tree), then with fewer lines. `size` picks the width (visits.css).
 */
export const NEWS_SHAPES: readonly { size: 0 | 1 | 2 | 3; cap: number }[] = [
  { size: 0, cap: 6 },
  { size: 1, cap: 6 },
  { size: 2, cap: 6 },
  { size: 3, cap: 6 },
  { size: 0, cap: 4 },
  { size: 3, cap: 4 },
  { size: 0, cap: 3 },
  { size: 3, cap: 3 },
];

/** "and 3 more". */
export const moreText = (n: number): string => `and ${n} more`;

const newsCount = (view: News): number => view.lines.length + view.more + (view.inbox ? 1 : 0);

/** What a screen reader hears when the card shows without taking focus. */
export const newsSaid = (view: News): string => `What's new: ${countText(newsCount(view), "thing")}. Escape closes it.`;

/** What is said, and shown under the top line, when there is news and no room for its card yet (a panel in the way, a small window). */
export function newsWaiting(view: News): string {
  const n = newsCount(view);
  return `What's new: ${countText(n, "thing")}. ${n === 1 ? "It shows" : "They show"} when there is room.`;
}

/**
 * How the card makes itself known (spec 2.11). It takes focus only when it can show the moment the news comes and nobody is typing: then it is read
 * out, and Escape and Tab start from it. Someone typing keeps their place and is told. News that must wait for room is told at once, and its card,
 * when it shows later, is told again and never takes focus: by then the user is in the middle of something else.
 */
export function newsEntrance(arrivedClear: boolean, later: boolean, typing: boolean): "focus" | "say" | "wait" {
  if (later) return "say";
  if (!arrivedClear) return "wait";
  return typing ? "say" : "focus";
}

// ---- where a card may stand ----

/** A box in the window, in CSS px. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Whether two boxes come within `gap` px of each other. */
export const near = (a: Box, b: Box, gap = 0): boolean => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** The area two boxes share. */
function shared(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** The smallest box around some boxes, or nothing for none. */
export function around(boxes: readonly Box[]): Box | undefined {
  if (boxes.length === 0) return undefined;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** A box grown by `by` px on every side, then cut to the part inside `within`. Nothing when none of it is inside. */
export function fitted(box: Box, by: number, within: Box): Box | undefined {
  const x0 = Math.max(within.x, box.x - by);
  const y0 = Math.max(within.y, box.y - by);
  const x1 = Math.min(within.x + within.w, box.x + box.w + by);
  const y1 = Math.min(within.y + within.h, box.y + box.h + by);
  return x1 - x0 >= 1 && y1 - y0 >= 1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : undefined;
}

export interface Placed {
  x: number;
  y: number;
  /** Whether it stands clear of everything it was to keep off. */
  clear: boolean;
}

/**
 * Where a card of `size` stands: the first of `places` (top left corners, in order of preference) at which it comes within `gap` px of none of the
 * boxes in `keep`. When none is clear, the place that covers the least of them, marked not clear. `held` is where it stands now: it stays there while
 * that is still clear, so a card never hops about as the view drifts.
 */
export function placeCard(size: { w: number; h: number }, places: readonly { x: number; y: number }[], keep: readonly Box[], gap: number, held?: { x: number; y: number }): Placed | undefined {
  const order = held && places.some((p) => p.x === held.x && p.y === held.y) ? [held, ...places] : places;
  let least: { x: number; y: number; area: number } | undefined;
  for (const p of order) {
    const card = { x: p.x, y: p.y, w: size.w, h: size.h };
    let area = 0;
    let touched = false;
    for (const k of keep) {
      if (!near(card, k, gap)) continue;
      touched = true;
      area += shared(card, k) + 1;
    }
    if (!touched) return { x: p.x, y: p.y, clear: true };
    if (!least || area < least.area) least = { x: p.x, y: p.y, area };
  }
  return least && { x: least.x, y: least.y, clear: false };
}

/**
 * The four corners of the room the garden leaves free (inside the rail, under the top line, above the composer), as places for a card: the lower
 * corners first, since a tree is widest at its crown, then the upper ones. A card too big for the room gets no place.
 */
export function cornerPlaces(room: Box, size: { w: number; h: number }): { x: number; y: number }[] {
  if (size.w > room.w || size.h > room.h) return [];
  const left = Math.round(room.x);
  const right = Math.round(room.x + room.w - size.w);
  const top = Math.round(room.y);
  const bottom = Math.round(room.y + room.h - size.h);
  return [
    { x: right, y: bottom },
    { x: left, y: bottom },
    { x: right, y: top },
    { x: left, y: top },
  ];
}

/**
 * Places for a card that points at `target`, in order: to its right, to its left, above it and below it, each `gap` px off and kept inside `room`
 * (where a side has no room for the card, that place is left out). Beside the target the card lines up with its top; above and below, with its middle.
 */
export function besidePlaces(room: Box, size: { w: number; h: number }, target: Box, gap: number): { x: number; y: number }[] {
  const clampX = (x: number): number => Math.round(Math.min(room.x + room.w - size.w, Math.max(room.x, x)));
  const clampY = (y: number): number => Math.round(Math.min(room.y + room.h - size.h, Math.max(room.y, y)));
  const out: { x: number; y: number }[] = [];
  if (size.w > room.w || size.h > room.h) return out;
  const midX = target.x + target.w / 2 - size.w / 2;
  if (target.x + target.w + gap + size.w <= room.x + room.w) out.push({ x: Math.round(target.x + target.w + gap), y: clampY(target.y) });
  if (target.x - gap - size.w >= room.x) out.push({ x: Math.round(target.x - gap - size.w), y: clampY(target.y) });
  if (target.y - gap - size.h >= room.y) out.push({ x: clampX(midX), y: Math.round(target.y - gap - size.h) });
  if (target.y + target.h + gap + size.h <= room.y + room.h) out.push({ x: clampX(midX), y: Math.round(target.y + target.h + gap) });
  return out;
}

// ---- the tour ----

export type TourTarget = "tree" | "composer" | "rail" | "plants";

export interface TourStep {
  target: TourTarget;
  title: string;
  text: string;
}

/** The tour's 4 steps (spec 2.11): the tree and its branches, the composer, the rail and the sidebar, plants and the Review inbox. */
export const TOUR: readonly TourStep[] = [
  { target: "tree", title: "Your tree", text: "One tree, with a branch for each subject in its own colour. It grows while you study, a little every few minutes." },
  { target: "composer", title: "Start here", text: "Type a subject and press Start. The timer runs until you press Stop. A session counts from 10 minutes." },
  { target: "rail", title: "Everything else", text: "The rail holds the Inbox, Stats, your Collection, Rules and Settings, and a badge for each subject. Rest the pointer on it and the full list slides out." },
  { target: "plants", title: "Plants and the Inbox", text: "Every session that counts plants one plant by the tree. Study that Tilth notices on its own waits in the Inbox until you plant it." },
];

/** The second step while a session the user started runs: the composer is then the timer bar, with no box to type in and no Start. */
const TOUR_RUNNING: TourStep = { target: "composer", title: "Your session", text: "A session is running. The bar shows its time, and it runs until you press Stop. A session counts from 10 minutes." };

/** The third step with the sidebar pinned: it is already out, so there is no rail to rest the pointer on. */
const TOUR_PINNED: TourStep = { target: "rail", title: "Everything else", text: "The sidebar holds the Inbox, Stats, your Collection, Rules and Settings, then your sections and their subjects. Take the pin out and it folds to a rail." };

/** The tour's steps as they are said now: with a session of the user's own running, the second is about the timer on screen; with the sidebar pinned, the third is about it. */
export const tourSteps = (running: boolean, pinned = false): readonly TourStep[] =>
  running || pinned ? TOUR.map((step) => (running && step.target === "composer" ? TOUR_RUNNING : pinned && step.target === "rail" ? TOUR_PINNED : step)) : TOUR;

/** The setting that says whether the tour is still owed: "0" owed (onboarding writes it as it ends), "1" finished or skipped, unset in a garden from before P7. */
export const TOUR_DONE = "tour.done";

/** Whether the tour shows: Settings asked for it, or the garden still owes it. A garden from before P7 has no value and is not shown it unasked. */
export const tourWanted = (setting: string | undefined, asked: boolean): boolean => asked || setting === "0";

/** The step after Next or Back, or "done" after the last step's Next. Back on the first step stays there. */
export function tourMove(at: number, move: "next" | "back", steps: number = TOUR.length): number | "done" {
  if (move === "back") return Math.max(0, at - 1);
  return at + 1 >= steps ? "done" : at + 1;
}

/** What a screen reader hears at each step. */
export const tourSaid = (at: number, steps: readonly TourStep[] = TOUR): string => {
  const step = steps[at];
  return step ? `Step ${at + 1} of ${steps.length}. ${step.title}. ${step.text}` : "";
};

const px = (n: number): string => `${Math.round(n)}px`;

/**
 * The tour's scrim as a CSS shape for clip-path: the whole window, with a hole for each thing pointed at. One polygon filled by the even-odd rule:
 * round the window, then out to each hole, round it and back, so the holes are cut out and the rest dims.
 */
export function scrimShape(w: number, h: number, holes: readonly Box[]): string {
  const at = (x: number, y: number): string => `${px(x)} ${px(y)}`;
  const points = [at(0, 0), at(w, 0), at(w, h), at(0, h), at(0, 0)];
  for (const b of holes) points.push(at(b.x, b.y), at(b.x, b.y + b.h), at(b.x + b.w, b.y + b.h), at(b.x + b.w, b.y), at(b.x, b.y), at(0, 0));
  return `polygon(evenodd, ${points.join(", ")})`;
}

// ---- the recovery page ----

export interface RecoveryChoice {
  /** What recover is asked to do, or "quit". */
  action: Recover | "quit";
  label: string;
  /** The one way on that the page leads with. */
  primary: boolean;
  /** Asked before it is done. */
  confirm?: { title: string; text: string; yes: string; no: string };
}

export interface RecoveryView {
  title: string;
  /** The store's own sentence for why. */
  reason: string;
  /** What happens next, and to the file that would not open: short paragraphs. */
  notes: string[];
  /** The quiet way out first, the way on last. */
  choices: RecoveryChoice[];
}

/**
 * What the recovery page says and offers (spec 2.11 "Recovery"). A damaged garden: Restore the backup from <date> when there is one, Start a new
 * garden (asked first), and Quit. A file that is only busy: Try again and Quit. A garden from a newer Tilth: Quit alone.
 */
export function recoveryView(r: Recovery): RecoveryView {
  const quit: RecoveryChoice = { action: "quit", label: "Quit", primary: false };
  if (r.kind === "newer") {
    return { title: "This garden needs a newer Tilth", reason: r.reason, notes: ["Your garden is left exactly as it is. Nothing was changed or moved."], choices: [quit] };
  }
  if (r.kind === "busy") {
    return {
      title: "Tilth could not open your garden",
      reason: r.reason,
      notes: ["The garden itself is not at fault, and nothing was changed or moved. Once that is put right, try again."],
      choices: [quit, { action: "again", label: "Try again", primary: true }],
    };
  }
  const day = r.backup ? dayText(r.backup.date) : "";
  const fresh: RecoveryChoice = {
    action: "new",
    label: "Start a new garden",
    primary: r.backup === null,
    confirm: {
      title: "Start a new garden?",
      text: `It starts empty, with a new tree. The file that would not open is kept under a new name${r.backup ? ", and so is the backup" : ""}.`,
      yes: "Start a new garden",
      no: "Go back",
    },
  };
  return {
    title: "Tilth could not open your garden",
    reason: r.reason,
    notes: [
      r.backup ? `A backup from ${day} opens. It holds your garden as it was then, without anything studied since.` : "There is no backup that opens.",
      "The file that would not open is kept under a new name. It is never deleted.",
    ],
    choices: r.backup ? [quit, fresh, { action: "restore", label: `Restore the backup from ${day}`, primary: true }] : [quit, fresh],
  };
}

/**
 * What is said once the page has opened the garden, since the page goes and the garden stands in its place with no word: which backup it is, or that
 * the garden is open. A new garden says nothing here: its first question (onboarding) is read out as it shows.
 */
export function openedText(action: Recover, recovery: Recovery): string {
  if (action === "new") return "";
  if (action === "restore" && recovery.backup) return `The backup from ${dayText(recovery.backup.date)} is open.`;
  return "Your garden is open.";
}

/** What the page says while the store works, which can take 10 seconds or more. */
export function workingText(action: Recover): string {
  const what = action === "restore" ? "Restoring the backup." : action === "new" ? "Starting a new garden." : "Trying again.";
  return `${what} This can take a few seconds.`;
}

/**
 * What the page says when a try fails: the store's own words. When they only repeat the reason the page already gives (the file is still in use,
 * still damaged), it says that the try changed nothing instead of saying the same line twice.
 */
export function failureText(message: string, reason: string): string {
  const said = message.trim();
  if (said === "" || said === reason.trim()) return "Tilth tried, and the garden still would not open.";
  return said;
}

/** The cells of the bar that moves while the store works: a short lit run going round. `tick` counts up. */
export function workingCells(tick: number, cells: number, run: number): boolean[] {
  const at = ((Math.floor(tick) % cells) + cells) % cells;
  return Array.from({ length: cells }, (_, i) => (i - at + cells) % cells < run);
}
