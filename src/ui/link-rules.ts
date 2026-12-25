// A session locked to a link (spec 2.16): what the composer, the widget and the overlay say of it. Pure: no DOM, no clock. `npm run check:shell`.
//
// Unlocking is the hotkey's alone, so no page offers a button for it: each says the keys. Stop is always there.

import { onLink, readLink } from "../../extension/link.js";
import type { LinkAction, LinkState } from "../state/types.ts";

export { readLink };

/** The mark that stops a session from the widget's and the overlay's corner. */
export const STOP_MARK = "\\|/";
export const STOP_FOCUS = "Stop focus";

/** Whether a session is locked to a link, unlocked for now or not. */
export const isLocked = (link: LinkState | undefined): link is LinkState => link !== undefined && link.phase !== "off";

/** The site of a link as it is named to the user: "docs.google.com". "" when it is no link. */
export function siteOf(text: string): string {
  const link = readLink(text);
  return link === null ? "" : new URL(link).hostname.replace(/^www\./, "");
}

/** Whether "Whole site" changes nothing for this link, because it is a site's front page already. */
export function isFront(text: string): boolean {
  const link = readLink(text);
  return link !== null && onLink(new URL("/", link).href, link, false);
}

// ---- the composer's slip before Start ----

export const LINK_LABEL = "Lock to a link";
export const LINK_FIELD = "Paste a link";
export const WHOLE_LABEL = "Whole site";
export const NOT_A_LINK = "That is not a link.";
/** Beside the set-up steps, while a link waits for a browser: the way to a session with no lock. */
export const REMOVE_LINK = "Remove the link";
/** Over the timer bar, when a hotkey, the tray or the widget started a session while a link waited at the composer. */
export const NOT_LOCKED = "Not locked. Stop, then press Start here to lock it.";

/** The button beside the question, for screen readers and on hover. */
export function linkButton(text: string): string {
  const site = siteOf(text);
  return site === "" ? LINK_LABEL : `Locked to ${site} when you start`;
}

/** Under the field: what Start will do with it. */
export function linkNote(text: string, whole: boolean, keys: string): string {
  if (text.trim() !== "" && readLink(text) === null) return NOT_A_LINK;
  const site = siteOf(text);
  const what = site === "" ? "Leave the page and Tilth brings you back" : whole || isFront(text) ? `Any page of ${site} counts. Leave and Tilth brings you back` : "This page and those under it count. Leave and Tilth brings you back";
  return keys === "" ? `${what}, until you stop the session.` : `${what}, until you press ${keys} or stop the session.`;
}

/** Setting the extension up, once. A browser's own names for what is on its page. */
export const SET_UP = {
  why: "This takes Tilth's small extension in Chrome, Edge or Brave. You add it once.",
  button: "Show the folder",
  steps: [
    "Open the browser's extensions page: type chrome://extensions in its address bar.",
    "Turn on Developer mode, at the top right of that page.",
    'Drag the folder "Tilth link lock" onto the page.',
  ],
  waits: "This changes by itself once the browser answers.",
} as const;

export const readySaid = (browser: string): string => `${browser} is ready.`;

// ---- while a locked session runs ----

export interface LinkLine {
  /** The state, in a few words. */
  text: string;
  /** The same, short enough for the widget. */
  short: string;
  /** What can be done about it, besides the keys and Stop. */
  button: { text: string; short: string; action: LinkAction } | null;
  /** "held": locked; "open": not held now; "wait": something is in the way. */
  tone: "held" | "open" | "wait";
}

const times = (n: number): string => (n === 1 ? "Brought back once." : `Brought back ${n} times.`);

/** How the lock stands, for the slip over the composer and the widget. */
export function linkLine(link: LinkState): LinkLine {
  const unlocks = link.keys === "" ? "" : ` ${link.keys} unlocks.`;
  if (link.phase === "unlocked") {
    return { text: `Unlocked.${link.keys === "" ? "" : ` ${link.keys} locks again.`}`, short: "Unlocked", button: { text: "Lock again", short: "Lock again", action: "relock" }, tone: "open" };
  }
  if (link.lost) return { text: "The browser closed. The lock comes back with it.", short: "Browser closed", button: null, tone: "wait" };
  if (link.phase === "waiting") {
    // The page in front in the browser, whatever it is, can be the link instead.
    const button = { text: "Lock this page", short: "Lock page", action: "here" } as const;
    return link.stuck
      ? { text: "The link leads elsewhere. Sign in, or lock that page.", short: "The link leads elsewhere", button, tone: "wait" }
      : { text: "Waiting for the link.", short: "Waiting for the link", button, tone: "wait" };
  }
  return { text: `Locked to your link.${unlocks}${link.returns > 0 ? ` ${times(link.returns)}` : ""}`, short: link.keys === "" ? "Locked to your link" : `${link.keys} unlocks`, button: null, tone: "held" };
}

/** Read out when the lock changes, and not each time the user is brought back. */
export function linkSaid(link: LinkState): string {
  return isLocked(link) ? linkLine({ ...link, returns: 0 }).text : "";
}

// ---- the overlay ----

export const BACK_TO_LINK = "Back to your link";
export const OVERLAY_RULE = "This session is locked to your link.";
export const overlayKeys = (keys: string): string => (keys === "" ? "" : `${keys} unlocks it.`);
