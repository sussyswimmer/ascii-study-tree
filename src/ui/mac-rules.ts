// What the pages say and do differently on a Mac (spec 2.8 "How P8 puts Tilth on a Mac"): "menu bar" for "tray", Option for Alt, launch at login
// from a folder that stays, the window titles' permission (its onboarding step, its row in Rules, its one note a launch), and a pinch on the trackpad. Every choice
// takes `mac` or plain data, so it is checked on any system. No I/O; npm run check:shell. (What a Mac's web view needs from each page is webkit.ts,
// and which web view is one, webkit-rules.ts.)

import type { Session, Titles, TitlesList } from "../state/types.ts";
import { AUTOSTART_NOTE, AUTOSTART_NOTE_NO_TRAY, AUTOSTART_UNAVAILABLE, NO_TRAY_NOTE } from "./settings-rules.ts";

// ---- words ----

/** Where Tilth waits while its window is closed, as this system calls it. */
export const trayWord = (mac: boolean): string => (mac ? "menu bar" : "tray");

/** The key that moves a row with the arrows, by the name on this keyboard. */
export const altWord = (mac: boolean): string => (mac ? "Option" : "Alt");

/** The Desktop section's last row. */
export const closeLabel = (mac: boolean): string => `Close to the ${trayWord(mac)}`;

/** That row's note where there is no icon to close to. */
export const noTrayNote = (mac: boolean): string => (mac ? NO_TRAY_NOTE.replace("tray icon", "menu bar icon") : NO_TRAY_NOTE);

export const AUTOSTART_MOVE = "Move Tilth to Applications first.";

/**
 * Launch at login's note. Where the system cannot register it, why: with `move` (a Mac only), Tilth is not in a folder that stays (it runs from its
 * disk image, or from where macOS puts a fresh download), so it is to be moved first; otherwise it is not installed.
 */
export function autostartNote(login: { available: boolean; move?: boolean }, tray: boolean, mac: boolean): string {
  if (!login.available) return login.move ? AUTOSTART_MOVE : AUTOSTART_UNAVAILABLE;
  if (!tray) return AUTOSTART_NOTE_NO_TRAY;
  return mac ? AUTOSTART_NOTE.replace("tray", "menu bar") : AUTOSTART_NOTE;
}

/** What onboarding's login step says Tilth does at login. */
export function loginLede(tray: boolean, mac: boolean): string {
  return tray
    ? `Tilth can start with your computer and wait in the ${trayWord(mac)}, so study is noticed without opening it first.`
    : "Tilth can start with your computer, so study is noticed without opening it first.";
}

// ---- window titles (macOS's Accessibility permission) ----

/** Whether onboarding asks for window titles: on a Mac where they cannot be read. Nowhere else is there anything to ask for. */
export const titlesStepWanted = (mac: boolean, titles: Titles): boolean => mac && titles !== "on";

/**
 * Whether Rules has its "Window titles" row: on a Mac always (it says On there too), and wherever titles cannot be read, should the desktop not
 * have been read (`mac` undefined). On Windows and Linux titles are always on and the row has nothing to say.
 */
export const titlesRowShown = (mac: boolean | undefined, titles: Titles): boolean => mac === true || titles !== "on";

export const TITLES_TITLE = "Let Tilth read window titles";
/** The list that holds the permission, by the name this macOS gives it. */
const LISTS: Record<TitlesList, string> = {
  accessibility: "Accessibility",
  control: "Device Control and Data Access",
  override: "System & App Protection Override",
};
/** What it is for, and what macOS calls it and says of it: by its one name here, or by its names in turn while this macOS is not known. */
export const titlesLede = (list: TitlesList | undefined): string =>
  `Tilth tells study from the rest, and blocks sites in any browser, by the title of the window in front. On a Mac that takes a permission. macOS calls it ${
    list ? LISTS[list] : `${LISTS.accessibility}, or ${LISTS.override} from macOS 27.3,`
  } and says that it lets an app control this computer.`;
/** What the permission does and does not let Tilth do, one line each. */
export const TITLES_POINTS: readonly string[] = [
  "Tilth reads only the title of the window in front.",
  "No title is kept. Only which rule matched is saved.",
  "It never types, clicks or reads pages.",
];
export const TITLES_WITHOUT = "Without it, rules on app names still work and sessions you start still count. Rules on titles match nothing, so no site is blocked.";
/** Said once System Settings has been asked for: what to do there. macOS 27.3 has a second list called Accessibility, which
 * takes no app by hand, and an app left at Ask First there never lets its title be read. The page notices the permission by itself. */
export function titlesAsked(list: TitlesList | undefined): string {
  const pick = "There you can pick just your browsers: set each one to At Any Time.";
  const what =
    list === "override"
      ? `Add Tilth under ${LISTS.override} with the plus button. ${pick}`
      : `Turn Tilth on under ${LISTS[list ?? "accessibility"]}, or add it there with the plus button.`;
  const names = list ? "" : ` macOS 27 calls that list ${LISTS.control}, and from 27.3 it is ${LISTS.override}. ${pick}`;
  return `${what}${names} It shows here within seconds. If not, restart Tilth.`;
}
/** Said in its place once titles can be read. */
export const TITLES_GIVEN = "Tilth can read window titles now.";
export const TITLES_OPEN = "Open System Settings";
export const TITLES_RESTART = "Restart Tilth";
export const TITLES_LATER = "You can do this any time in Rules.";

/** Whether the user may have picked single apps for Tilth to read (macOS 27.3 and later), going by the list; so too while this macOS is not known. */
export const appsPicked = (list: TitlesList | undefined): boolean => list === undefined || list === "override";

/** The row's note in Rules. */
export function titlesNote(titles: Titles, list: TitlesList | undefined): string {
  if (titles === "on") {
    const works = "Rules on titles work. Tilth reads the title of the window in front and keeps none.";
    return appsPicked(list) ? `${works} If you picked apps for it in System Settings, it reads only theirs.` : works;
  }
  if (titles === "lost") return "Off. macOS took this permission back, as it can after an update. Until it is on again, rules on titles match nothing.";
  return "Off. Rules on titles match nothing, so sites in a browser are not told apart. Rules on app names still work.";
}

/**
 * That line in the row, for the permission as it stands. After an update of a Tilth that macOS knows only by its exact build, System Settings still shows the old
 * one as on and refuses the new one, so a lost permission also says how to clear the old entry.
 */
export const titlesRowAsked = (titles: Titles, list: TitlesList | undefined): string =>
  titles === "lost" ? `${titlesAsked(list)} If Tilth is on there already, take it out with the minus button and add it again.` : titlesAsked(list);

/** What a restart costs while a session is open: it ends there, as it does when Tilth quits. "" with none open. */
export function restartNote(open: Pick<Session, "source"> | null | undefined): string {
  if (!open) return "";
  return open.source === "manual" ? "Your session ends when Tilth restarts." : "The tracked session ends when Tilth restarts.";
}

/** The one note a launch when the permission was there before and is not now. */
export const TITLES_LOST_NOTE = "macOS no longer lets Tilth read window titles. Rules has the way back.";

/** Whether that note is due: the permission is lost, and this launch has not said so yet. */
export const lostNoteDue = (titles: Titles, told: boolean): boolean => titles === "lost" && !told;

// ---- the trackpad ----

/**
 * The camera's distance during a pinch: the distance it began at, over how far the fingers have spread (WebKit's `scale`, 1 as the pinch begins).
 * Fingers apart come closer. A scale that is not a number above 0 changes nothing.
 */
export function pinchDist(began: number, scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? began / scale : began;
}
