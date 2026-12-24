// Whether blocking can work as things stand, and if not why, in one short sentence (spec 2.7 "Lock-in"). A blocked app or site brings up lock-in only
// in a session the user started, with Tracking on and able to read a window, Lock-in on, and a blocklist rule that is on and can match. On a Mac that
// does not let Tilth read window titles, rules on titles match nothing, so no site is ever blocked, only apps by name. Each of these leaves the
// feature silently doing nothing, which reads as broken: the Rules panel says which it is at the head of the Blocklist, and the composer says the one
// that nobody chose (the titles) where a session is started. No I/O; npm run check:shell.

import { LOCKIN_KEY, switchOn } from "../state/engine-rules.ts";
import type { Garden, Rule, Titles } from "../state/types.ts";

/** Why nothing, or not everything, is blocked. */
export type BlockingWhy =
  /** Tracking is switched off: nothing is read. */
  | "tracker-off"
  /** Tracking is on and this computer gives it no window to read. */
  | "unavailable"
  /** Lock-in is switched off: a blocked app pauses focus and nothing comes up over it. */
  | "lockin-off"
  /** The blocklist has no rule. */
  | "empty"
  /** It has rules and every one is turned off. */
  | "all-off"
  /** Window titles cannot be read: rules on titles match nothing. */
  | "titles";

export interface Blocking {
  /** Whether anything on the blocklist can bring up lock-in in a session the user starts. */
  works: boolean;
  /** What stops it, or holds part of it back; null when all of it works. */
  why: BlockingWhy | null;
  /** The status line at the head of the Blocklist. */
  text: string;
  /** Whether the "Window titles" row is the way out. */
  toTitles: boolean;
  /** Whether the composer says so too: lock-in and tracking are on, and a rule that is on waits for titles nobody chose to withhold. */
  cue: boolean;
}

/** What the status needs of a rule. */
export type BlockRule = Pick<Rule, "kind" | "matchOn" | "enabled">;

export interface BlockingInput {
  /** Garden.tracker.on: the setting. */
  tracking: boolean;
  /** Garden.tracker.available: whether this system gives the tracker a window and idle time. */
  available: boolean;
  /** The setting lockin.on. */
  lockin: boolean;
  /** Garden.tracker.titles. */
  titles: Titles;
  /** Whether this macOS lets the user pick the apps Tilth reads (mac-rules.ts appsPicked): titles are "on" there with a browser left out. */
  picked?: boolean;
  /** Every live rule; only the blocklist's count. */
  rules: readonly BlockRule[];
}

/** What the garden says of blocking; the rules are read apart from it. */
export function blockingOf(garden: Pick<Garden, "tracker" | "settings">): Omit<BlockingInput, "rules" | "picked"> {
  return { tracking: garden.tracker.on, available: garden.tracker.available, lockin: switchOn(garden.settings, LOCKIN_KEY), titles: garden.tracker.titles };
}

export const BLOCKING_WORKS = "Blocking works in sessions you start.";
/** Titles can be read, of the apps the user picked in System Settings: Tilth is not told which, so it does not promise every browser. */
export const BLOCKING_PICKED = "Blocking works in sessions you start. Sites are blocked only in browsers macOS lets Tilth read.";
export const BLOCKING_TRACKER_OFF = "Nothing is blocked while Tracking is off.";
export const BLOCKING_UNAVAILABLE = "Nothing is blocked: tracking is not available on this computer.";
export const BLOCKING_LOCKIN_OFF = "Lock-in is off, so nothing comes up over these. They still pause focus.";
/** With no rule, or none turned on, nothing pauses focus either. */
export const BLOCKING_LOCKIN_OFF_NO_RULE = "Lock-in is off, and no rule here is turned on.";
/** BLOCKING_LOCKIN_OFF where the user picks the apps. */
export const BLOCKING_LOCKIN_OFF_PICKED = "Lock-in is off. These still pause focus, sites only in browsers macOS lets Tilth read.";
export const BLOCKING_EMPTY = "Nothing is blocked until you add a rule.";
export const BLOCKING_ALL_OFF = "Every rule here is turned off, so nothing is blocked.";

/** How macOS stands on window titles, as the end of a sentence about sites. */
const titlesWhy = (titles: Titles): string =>
  titles === "lost" ? "which macOS no longer allows" : "which macOS has not allowed yet";

/** With titles unreadable: every rule that is on names an app, so all of them block. Only a site added later would not. */
export const blockingAppsFine = (titles: Titles): string => `Apps are blocked in sessions you start. Sites need window titles, ${titlesWhy(titles)}.`;
/** Some rules name apps and still block; the rules on titles do not. */
export const blockingAppsOnly = (titles: Titles): string => `Only apps are blocked. Sites need window titles, ${titlesWhy(titles)}.`;
/** Every rule that is on is a rule on titles: none of them blocks. */
export const blockingNoTitles = (titles: Titles): string => `Nothing here is blocked. Sites need window titles, ${titlesWhy(titles)}.`;
/** Lock-in is off as well. What names an app still pauses focus; a rule on titles does not even that. */
export const lockinOffAppsOnly = (titles: Titles): string => `Lock-in is off. Only apps pause focus: sites need window titles, ${titlesWhy(titles)}.`;
/** The same with rules on titles alone. */
export const lockinOffNoTitles = (titles: Titles): string => `Lock-in is off. These do not pause focus: sites need window titles, ${titlesWhy(titles)}.`;

/**
 * Whether blocking works and what to say of it. One reason at a time, the nearest first: a switch the user turned off themselves (Tracking, then
 * Lock-in) comes before what the list holds, and that before the window titles, which only matter once the rest is in place. Lock-in being off does not
 * hide that, though: its sentence says what still pauses focus, and rules on titles do not while no title can be read.
 */
export function blockingStatus(input: BlockingInput): Blocking {
  const none = (why: BlockingWhy, text: string): Blocking => ({ works: false, why, text, toTitles: false, cue: false });
  if (!input.tracking) return none("tracker-off", BLOCKING_TRACKER_OFF);
  if (!input.available) return none("unavailable", BLOCKING_UNAVAILABLE);
  const block = input.rules.filter((r) => r.kind === "block");
  const on = block.filter((r) => r.enabled);
  const apps = on.filter((r) => r.matchOn === "app").length;
  const waiting = on.length - apps;
  if (!input.lockin) {
    if (on.length === 0) return none("lockin-off", BLOCKING_LOCKIN_OFF_NO_RULE);
    if (waiting === 0) return none("lockin-off", BLOCKING_LOCKIN_OFF);
    if (input.titles === "on") return none("lockin-off", input.picked ? BLOCKING_LOCKIN_OFF_PICKED : BLOCKING_LOCKIN_OFF);
    return { ...none("lockin-off", apps > 0 ? lockinOffAppsOnly(input.titles) : lockinOffNoTitles(input.titles)), toTitles: true };
  }
  if (block.length === 0) return none("empty", BLOCKING_EMPTY);
  if (on.length === 0) return none("all-off", BLOCKING_ALL_OFF);
  if (input.titles === "on") return { works: true, why: null, text: input.picked && waiting > 0 ? BLOCKING_PICKED : BLOCKING_WORKS, toTitles: false, cue: false };
  if (waiting === 0) return { works: true, why: "titles", text: blockingAppsFine(input.titles), toTitles: true, cue: false };
  return { works: apps > 0, why: "titles", text: apps > 0 ? blockingAppsOnly(input.titles) : blockingNoTitles(input.titles), toTitles: true, cue: true };
}

// ---- the composer's line ----

/** The one quiet line at the composer. */
export const cueText = (titles: Titles): string => (titles === "lost" ? "Sites are no longer blocked." : "Sites cannot be blocked yet.");
/**
 * What is read out, once a launch, when the line first shows. A permission that was lost has its own note at each launch ("Rules has the way
 * back."), read out then, so nothing more is said for it: the line's button still carries its words.
 */
export const cueSaid = (titles: Titles): string => (titles === "off" ? `${cueText(titles)} Rules has the way.` : "");
/** Its button: where the way out is. */
export const CUE_FIX = "Fix in Rules";
/** Its other button, for screen readers and as a tooltip. */
export const CUE_HIDE = "Hide until Tilth starts again";
/** The status line's button in Rules, which goes to the row. */
export const STATUS_FIX = "Go to Window titles";

/**
 * Whether the composer shows its line: blocking says so (`cue`), it has not been put away since Tilth started, and nothing else is speaking over
 * the composer just then (the list of subjects, the "Tracking" line of a session the tracker began, how to begin in a new garden, a problem).
 * Before the rules have been read (`status` undefined) nothing shows, so the line never comes and goes at a launch.
 */
export function cueShown(status: Blocking | undefined, hidden: boolean, busy: boolean): boolean {
  return status !== undefined && status.cue && !hidden && !busy;
}

/** Whether the rules are worth reading for the composer at all: only where titles cannot be read and nobody switched blocking off. Elsewhere (every
 * Windows and Linux computer, and a Mac with the permission) the composer reads nothing and says nothing. */
export function cueMayApply(input: Omit<BlockingInput, "rules">): boolean {
  return input.tracking && input.available && input.lockin && input.titles !== "on";
}
