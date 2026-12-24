// The mini widget's pure rules (spec 2.8 "Widget"): whose growth its picture shows and where in the tree it looks, what it says under the picture, and
// when it may draw. No DOM, no clock of its own, no randomness: checked in Node by `npm run check:shell` (scripts/check-shell.ts).

import { attachShare, type LimbNode, type TreeShape } from "../render/tree.ts";
import type { V3 } from "../render/vec.ts";
import type { Garden, Subject } from "../state/types.ts";
import { barCells, barLegend, clockText, COUNTS_FROM_S, hmText, meterCells, minutesText, startSubject, stateWord } from "../ui/shell-rules.ts";

// ---- whose growth the picture shows ----

/**
 * The subject whose newest growth the picture shows, and whose name stands under it: the one being studied, else the one Start would start (the last one studied). None in a
 * garden nobody has studied in. A session with no subject (an auto session nothing sorted) leaves the picture on the one studied last.
 */
export function watched(garden: Pick<Garden, "subjects" | "openSession" | "startSubjectId">): Subject | undefined {
  const open = garden.openSession;
  const now = open && open.subjectId !== null ? garden.subjects.find((s) => s.id === open.subjectId) : undefined;
  return now ?? startSubject(garden);
}

/**
 * The subject Start starts: the one named over the button, so the widget never starts anything but what it names. At rest that is the
 * garden's own `startSubjectId`, as for the tray, the hotkey and the composer; while the tracker follows a session, that session's subject. None when no subject is named (nothing studied yet, an unsorted tracked
 * session), when the one named is archived and cannot start, or when a session of the user's own is open (the button is Stop): Start then opens the
 * garden on its composer, where a subject is picked.
 */
export function startOf(garden: Pick<Garden, "subjects" | "openSession" | "startSubjectId"> | undefined): Subject | undefined {
  if (!garden) return undefined;
  const open = garden.openSession;
  if (open?.source === "manual") return undefined;
  const named = open ? (open.subjectId === null ? undefined : garden.subjects.find((s) => s.id === open.subjectId)) : startSubject(garden);
  return named && !named.archived ? named : undefined;
}

/**
 * Whether a subject's branch stands back in the picture (drawn at a share of its light), so the watched one reads among the others. Only while the
 * watched subject has a branch of its own to read: with none watched, or one with no points yet (its first ten minutes), every branch keeps its light,
 * or the whole tree would stand back from nothing.
 */
export const standsBack = (subject: number, watchedIndex: number, watchedHasBranch: boolean): boolean => watchedIndex >= 0 && watchedHasBranch && subject !== watchedIndex;

// ---- where the picture looks ----

/** The most of the tree the picture shows from top to bottom, in world units: about a branch's end with its leaves. A tree smaller than this shows whole. */
export const VIEW_MAX = 4.2;
/** The least: closer than this a sprout's few glyphs would only get coarser. */
export const VIEW_MIN = 1.5;
/** Room kept to each side of the wood for the leaves on it: the leaves of a clump reach 1.4 units past its limb at most (measured on built trees). */
export const LEAF_ROOM = 1.5;
/** Room kept over the tree's top (tree.ts counts a clump's ball; its leaves reach a third of a unit higher), and under the trunk's foot. */
export const TOP_ROOM = 0.75;
export const FOOT_ROOM = 0.15;
/** How far back from a branch's tip the picture looks, so the tip's leaves and the wood that carries them share the frame. */
export const TIP_BACK = 0.8;

/** What the picture frames: the place it looks at, and how much of the world it shows from top to bottom. */
export interface Frame {
  at: V3;
  tall: number;
}

/** The place at arc length `s` along a line of nodes (a limb's, or the trunk's), between the two nodes it lies between. */
function along(nodes: readonly LimbNode[], s: number): V3 {
  const first = nodes[0];
  if (s <= first.s) return [first.p[0], first.p[1], first.p[2]];
  for (let k = 1; k < nodes.length; k++) {
    const a = nodes[k - 1], b = nodes[k];
    if (s > b.s) continue;
    const t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
    return [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t];
  }
  const last = nodes[nodes.length - 1];
  return [last.p[0], last.p[1], last.p[2]];
}

/**
 * The newest growth of a subject, as one place in the tree: a little back from the tip of its branch, where the tip's leaves and the wood under them
 * are. A branch grows at its tip along a line that never changes (tree.ts), so this place moves on smoothly with every point and never leaps: no other
 * limb overtaking it can pull the picture across the crown. A subject with no branch yet (no points) gives the place on the trunk its branch will leave
 * from, and no subject at all gives the trunk's tip. `subject` is its place in the tree's order, `count` how many the tree has.
 */
export function focusOf(shape: TreeShape, subject: number | undefined, count: number): V3 {
  const trunk = shape.trunk;
  const tip = trunk[trunk.length - 1];
  if (subject === undefined || subject < 0 || subject >= count) return [tip.p[0], tip.p[1], tip.p[2]];
  const bough = shape.limbs.find((l) => l.subject === subject && l.depth === 0);
  if (bough) return along(bough.nodes, bough.len - Math.min(TIP_BACK, bough.len / 2));
  // The trunk's nodes count their length from its foot, which stands below the ground.
  return along(trunk, shape.height * attachShare(subject, count) - trunk[0].p[1] + trunk[0].s);
}

/** A value kept between two limits, or `mid` when there is no room between them. */
const held = (v: number, lo: number, hi: number, mid: number): number => (lo > hi ? mid : v < lo ? lo : v > hi ? hi : v);

/**
 * The frame for a tree and a place in it, for a picture `aspect` times as wide as it is tall, seen from the garden's first side (x across, y up).
 * A young tree shows whole, in the middle. Once it is bigger than the most the picture shows, the frame follows the place, and stops at the tree's
 * edges so it never looks mostly at empty air. The tree's sides are taken from its wood (every limb's line and the trunk's) with the same room for
 * leaves on each, and its top from its topmost leaf. Wood only ever lengthens and a clump of leaves grows with its limb, so the frame moves smoothly
 * as the tree grows; a new limb starts at no length on its parent, under leaves already there.
 */
export function frameOf(shape: TreeShape, focus: V3, aspect: number): Frame {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = shape.top;
  const take = (nodes: readonly LimbNode[]): void => {
    for (const n of nodes) {
      if (n.p[0] < x0) x0 = n.p[0];
      if (n.p[0] > x1) x1 = n.p[0];
      if (n.p[1] < y0) y0 = n.p[1];
      if (n.p[1] > y1) y1 = n.p[1];
    }
  };
  take(shape.trunk);
  for (const limb of shape.limbs) take(limb.nodes);
  x0 -= LEAF_ROOM;
  x1 += LEAF_ROOM;
  y0 -= FOOT_ROOM;
  y1 += TOP_ROOM;
  const wide = aspect > 0 ? aspect : 1;
  const tall = Math.min(VIEW_MAX, Math.max(VIEW_MIN, y1 - y0, (x1 - x0) / wide));
  const halfW = (tall * wide) / 2;
  return {
    at: [held(focus[0], x0 + halfW, x1 - halfW, (x0 + x1) / 2), held(focus[1], y0 + tall / 2, y1 - tall / 2, (y0 + y1) / 2), focus[2]],
    tall,
  };
}

/** The numbers of a frame that glide: where it looks and how much it shows. */
export type Glide = [x: number, y: number, z: number, tall: number];

/** How fast the frame closes on a new place, per second. A critically damped spring at 6 is within a hundredth of its goal after 1.1 s. */
export const GLIDE_RATE = 6;
/** Closer than this, in world units, the glide is over. */
const GLIDE_REST = 0.004;

/**
 * Moves a gliding frame toward its goal for `ms` of time, changing `at` and `speed` in place. The spring is solved exactly (as camera.ts's glide is), so
 * a frame a tenth of a second long, or a second long, cannot overshoot. Returns whether it has arrived; it then stands exactly on the goal.
 */
export function glideStep(at: Glide, speed: Glide, goal: Readonly<Glide>, ms: number): boolean {
  const t = Math.max(0, ms) / 1000;
  const decay = Math.exp(-GLIDE_RATE * t);
  let rest = true;
  for (let k = 0; k < 4; k++) {
    const off = at[k] - goal[k];
    const pull = (speed[k] + GLIDE_RATE * off) * t;
    at[k] = goal[k] + (off + pull) * decay;
    speed[k] = (speed[k] - GLIDE_RATE * pull) * decay;
    rest &&= Math.abs(at[k] - goal[k]) < GLIDE_REST && Math.abs(speed[k]) < 0.02;
  }
  if (rest) {
    for (let k = 0; k < 4; k++) {
      at[k] = goal[k];
      speed[k] = 0;
    }
  }
  return rest;
}

// ---- when the picture may draw ----

/** The widget draws 10 frames a second at most (spec 2.8). */
export const FRAME_MS = 100;

/**
 * Whether the picture keeps moving, so frames must follow one another: the leaves sway only while study is going on (a session open and not idle or
 * distracted), and never with motion paused. Otherwise the picture is still and is drawn only when something in it changes, so a widget left on the
 * desktop all day asks for no frames at all.
 */
export function swaying(garden: Pick<Garden, "openSession" | "tracker"> | undefined, paused: boolean): boolean {
  const open = garden?.openSession;
  if (paused || !open) return false;
  // Without the tracker the clock drives a session, whatever a last sample said (as the composer reads it).
  const word = garden.tracker.on && garden.tracker.available ? stateWord(open.state) : null;
  return word === null || word === "Focused";
}

/**
 * How long to wait before the next frame, in ms: `last` is when the last frame was drawn, `now` the time. No frame follows another by less than a
 * tenth of a second, so no second ever holds more than 10. A frame that is due, or long overdue, waits for nothing.
 */
export const frameWait = (last: number, now: number): number => Math.min(FRAME_MS, Math.max(0, last + FRAME_MS - now));

// ---- what it says under the picture ----

/** Cells in the bar between the picture and the words. */
export const BAR_CELLS = 36;
/** What a shut garden's widget says (the tray says the same). */
export const SHUT_TEXT = "The garden is not open.";
/** What it says when the garden is open and still cannot be read, time after time. */
export const UNREAD_TEXT = "Cannot read the garden.";
/** What a session's first ten minutes say beside the timer: the composer's own words. */
export const EARLY_TEXT = "Counts from 10:00";
export const EMPTY_TEXT = "No subjects yet";
export const UNSTUDIED_TEXT = "Nothing studied yet";
/** Studied, but in no subject that is still live (all archived or removed): Start opens the garden to pick one. */
export const UNPICKED_TEXT = "Pick a subject";
export const UNSORTED_TEXT = "Unsorted";

/** The bar under the picture, in cells: a session's focused, idle and distracted time, or today's time against its goal. */
export type Bar = { kind: "focus"; cells: [focused: number, idle: number, distracted: number]; label: string } | { kind: "goal"; cells: [on: number, off: number]; label: string };

/** A failed read is tried again after this long, then twice as long each time, up to RETRY_MAX_MS. */
export const RETRY_MS = 2_000;
export const RETRY_MAX_MS = 30_000;
/** This many reads failing one after another is no passing fault: the widget stops showing the garden it last read. */
export const FAILS_TO_SHUT = 3;

/**
 * What a read of the garden that failed means, from the error's words and how many reads have now failed in a row. A shut garden (the main window is
 * offering to recover it) is shown as shut at once, and nothing is tried again: "tilth://changed" tells when it opens. Any other failure may pass (the
 * file is busy), so the garden last read stays on show and the read is tried again soon; only the third in a row takes it down.
 */
export function readFailed(message: string, fails: number): { shut: boolean; retryMs: number | null } {
  if (message === SHUT_TEXT) return { shut: true, retryMs: null };
  const n = Math.max(1, Math.floor(fails));
  return { shut: n >= FAILS_TO_SHUT, retryMs: Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.min(n - 1, 10)) };
}

export interface Face {
  /** A session the user started, one the tracker noticed, no session, or a garden that cannot be read. */
  mode: "session" | "tracking" | "rest" | "shut";
  /** The subject's name, or what stands in its place. */
  name: string;
  /** The subject's colour, for its dot; none when the name is not a subject's. */
  color: string | undefined;
  /** The figure: the session's timer, or today's counted time. Empty for a shut garden. */
  time: string;
  /** The few words after it. */
  aside: string;
  /** Whether those words are the first ten minutes' note, set a size smaller so the composer's own words fit beside the button. */
  small: boolean;
  /** Whether the timer stands still (idle or distracted) and the words after it say so. */
  held: boolean;
  /** The line as a screen reader hears it. */
  spoken: string;
  button: "Start" | "Stop" | "Open garden";
  /** The id of the subject Start starts (startOf): the one named above it. null when the button stops, opens the garden, or has no subject to start. */
  start: string | null;
  /** The button's full name: "Start Physics" where it starts a subject, else its own word. */
  press: string;
  bar: Bar;
  /** The picture's name. */
  picture: string;
}

/**
 * Everything the widget says, from the garden as last read and the open session's seconds as the page counts them on between ticks (`secs`; the
 * composer's own rule). In a session the user started: the subject, the timer and Stop, with "Idle" or "Distracted" while the timer stands still and,
 * until then, that it counts from 10 minutes (the composer's words). In one the tracker noticed: its minutes so far, and Start, which starts a session
 * of the user's own in that subject. Otherwise today's counted time against its goal (as the tray words it) and Start, which starts the subject named
 * (startOf). No garden (it could not be read): only the way to open it, under `shut`'s words.
 * The figure and its words share one line about 22 small letters long, so ten hours against a goal of ten or more drops its "today".
 */
export function faceOf(garden: Garden | undefined, secs: number, cells: number = BAR_CELLS, shut: string = SHUT_TEXT): Face {
  if (!garden) {
    const bar: Bar = { kind: "goal", cells: [0, cells], label: "" };
    return { mode: "shut", name: shut, color: undefined, time: "", aside: "", small: false, held: false, spoken: "", button: "Open garden", start: null, press: "Open garden", bar, picture: "Tilth" };
  }
  const open = garden.openSession;
  const seen = watched(garden);
  // A subject with no points has no branch yet: the picture is the tree, at the place its branch will leave the trunk.
  const picture = seen && seen.points > 0 ? `The tree's newest growth in ${seen.name}` : "The tree";
  const starts = startOf(garden);
  const start = starts?.id ?? null;
  const press = starts ? `Start ${starts.name}` : "Start";
  if (open) {
    const subject = open.subjectId === null ? undefined : garden.subjects.find((s) => s.id === open.subjectId);
    const s = Math.max(0, Math.floor(secs));
    const bar: Bar = { kind: "focus", cells: barCells(s, open.idleS, open.distractedS, cells), label: barLegend(s, open.idleS, open.distractedS) };
    if (open.source === "manual") {
      const word = garden.tracker.on && garden.tracker.available ? stateWord(open.state) : null;
      const still = word === "Idle" || word === "Distracted";
      const early = !still && s < COUNTS_FROM_S;
      const aside = still ? word : early ? EARLY_TEXT : "";
      return {
        mode: "session",
        name: subject?.name ?? "Your subject",
        color: subject?.color,
        time: clockText(s),
        aside,
        small: early,
        held: still,
        spoken: `Time focused, ${Math.floor(s / 60)} min${aside ? `. ${aside}.` : ""}`,
        button: "Stop",
        start: null,
        press: "Stop",
        bar,
        picture,
      };
    }
    const mins = Math.floor(s / 60);
    return {
      mode: "tracking",
      name: subject?.name ?? UNSORTED_TEXT,
      color: subject?.color,
      time: `${mins} min`,
      aside: "tracked",
      small: false,
      held: false,
      spoken: `${mins} min tracked`,
      button: "Start",
      start,
      press,
      bar,
      picture,
    };
  }
  const today = garden.today;
  const done = today.focusedS / 60;
  const goal = today.goalS / 60;
  const on = meterCells(today, cells);
  const rest = today.goalS <= 0;
  const met = !rest && (today.streakDay || today.focusedS >= today.goalS);
  return {
    mode: "rest",
    name: seen?.name ?? (garden.subjects.some((s) => !s.archived) ? (garden.totalPoints > 0 ? UNPICKED_TEXT : UNSTUDIED_TEXT) : EMPTY_TEXT),
    color: seen?.color,
    time: hmText(done),
    aside: rest ? "today" : met ? "Goal met" : hmText(done).length + hmText(goal).length > 9 ? `of ${hmText(goal)}` : `of ${hmText(goal)} today`,
    small: false,
    held: false,
    spoken: rest ? `${minutesText(done)} today. Rest day.` : met ? `${minutesText(done)} today. Goal met.` : `${minutesText(done)} of ${minutesText(goal)} today`,
    button: "Start",
    start,
    press,
    bar: { kind: "goal", cells: [on, cells - on], label: "" },
    picture,
  };
}

/**
 * What the tree is made from, as one string: the picture rebuilds the tree only when this changes, so a read that changed nothing in it (a sample every
 * 5 seconds, a goal, a setting) costs no tree at all. `subjects` are in the tree's order, each with its leaf density.
 */
export function treeKey(seed: number, total: number, subjects: readonly { key: string; points: number; leaf: number; color: string }[]): string {
  return `${seed >>> 0}|${total}|${subjects.map((s) => `${s.key}:${s.points}:${s.leaf}:${s.color}`).join("|")}`;
}
