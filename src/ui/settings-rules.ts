// The pure rules of P7's Settings, onboarding's last step and the composer's hotkey (spec 2.8 "How P7 puts Tilth on the desktop", 2.11 "How P7 fills
// Settings"): the sections and their order, which section the index marks, a hotkey being recorded, a hotkey's text for the composer and for screen
// readers, quiet hours as two typed times, what an export holds in words, when an import may start, and onboarding's steps. No I/O; npm run check:shell.

import type { Hotkey, HotkeyAction, ImportSummary, Session } from "../state/types.ts";
import { dayText } from "./shell-rules.ts";

// ---- the sections, in the spec's order ----

export type SectionId = "goal" | "garden" | "hotkeys" | "desktop" | "notify" | "data" | "tour" | "trash";

export interface SettingsSection {
  id: SectionId;
  /** Its heading in the panel. */
  title: string;
  /** Its word in the index over the panel, where there is room for one. */
  short: string;
}

/** Settings from top to bottom: what it had, then what P7 adds, and Recently removed last. */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "goal", title: "Daily goal", short: "Goal" },
  { id: "garden", title: "Garden", short: "Garden" },
  { id: "hotkeys", title: "Hotkeys", short: "Hotkeys" },
  { id: "desktop", title: "Desktop", short: "Desktop" },
  { id: "notify", title: "Notifications", short: "Notifications" },
  { id: "data", title: "Your data", short: "Data" },
  { id: "tour", title: "Tour", short: "Tour" },
  { id: "trash", title: "Recently removed", short: "Removed" },
];

/** The id of a section's heading in the page. */
export const headingId = (id: SectionId): string => `set-${id}`;

/** The least scroll, in px, each section that cannot reach the index's line gets a share of. */
const TAIL_SHARE = 24;

/**
 * Which section the index marks, from where each section starts in the card (`tops`), how far the card is scrolled and can be (`max`), the card's
 * height, and the height of its head and index together. It is the last section whose top has reached the line under the index. The last sections
 * are short and can never come up to that line. So from where the last one that can reaches it (or a little sooner, when that leaves too little
 * scroll to share), the line runs on ahead of the scroll, down to the card's end: each of them is marked in turn, for a share of that stretch as
 * long as the section is tall, and the end marks the last. -1 with no sections.
 */
export function sectionAt(tops: readonly number[], view: { scrollTop: number; max: number; height: number; head: number }): number {
  const n = tops.length;
  if (n === 0) return -1;
  const lastAt = (line: number): number => {
    let at = 0;
    for (let i = 0; i < n; i++) if (tops[i] <= line) at = i;
    return at;
  };
  const max = Math.max(0, view.max);
  const scrollTop = Math.max(0, Math.min(view.scrollTop, max));
  // A pixel early, since a jump may land a pixel short.
  const line = scrollTop + view.head + 1;
  const reach = lastAt(max + view.head + 1);
  const start = Math.max(0, Math.min(tops[reach] - view.head - 1, max - TAIL_SHARE * (n - 1 - reach)));
  if (reach === n - 1 || scrollTop <= start) return lastAt(line);
  const line0 = start + view.head + 1;
  const end = Math.max(max + view.height, tops[n - 1]);
  return lastAt(line0 + ((scrollTop - start) / (max - start)) * (end - line0));
}

// ---- hotkeys ----

export const HOTKEY_NAMES: Readonly<Record<HotkeyAction, string>> = { toggle: "Start/Stop focus", open: "Open garden", widget: "Toggle widget" };
export const HOTKEY_NOTES: Readonly<Record<HotkeyAction, string>> = {
  toggle: "Starts the subject you studied last, or stops the session.",
  open: "Brings this window forward.",
  widget: "Shows or hides the small window.",
};
export const HOTKEY_UNSET = "Not set";
export const RECORD_HINT = "Press the keys. Escape cancels.";

/** The part of a keyboard event a recording reads. */
export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat?: boolean;
}

const MODIFIER_KEYS: readonly string[] = ["Control", "Alt", "AltGraph", "Shift", "Meta", "OS", "Super", "Hyper", "Fn", "FnLock", "CapsLock", "NumLock", "ScrollLock", "Symbol", "SymbolLock"];

/** The keys held with it, as the store reads them. On a Mac they are shown by the names its keyboard has. */
function heldNames(e: KeyPress, mac: boolean): string[] {
  const names: string[] = [];
  if (mac) {
    if (e.metaKey) names.push("Cmd");
    if (e.ctrlKey) names.push("Ctrl");
    if (e.altKey) names.push("Opt");
    if (e.shiftKey) names.push("Shift");
  } else {
    if (e.ctrlKey) names.push("Ctrl");
    if (e.altKey) names.push("Alt");
    if (e.shiftKey) names.push("Shift");
    if (e.metaKey) names.push("Win");
  }
  return names;
}

/**
 * A key press as text for setHotkey: the modifiers held, then the key. A letter is taken from `key` when it is A to Z (so a keyboard laid out another
 * way gives the letter printed on it), anything else from `code` ("Digit1", "ArrowUp", "F5"), which the store reads. null for a modifier on its own.
 */
export function pressText(e: KeyPress, mac: boolean): string | null {
  if (MODIFIER_KEYS.includes(e.key)) return null;
  const main = /^[a-zA-Z]$/.test(e.key) ? e.key.toUpperCase() : e.code !== "" ? e.code : e.key;
  return [...heldNames(e, mac), main].join("+");
}

/** What shows while only modifiers are held: "Ctrl+Alt+", or "" with none. */
export function heldText(e: KeyPress, mac: boolean): string {
  const names = heldNames(e, mac);
  return names.length === 0 ? "" : `${names.join("+")}+`;
}

/** A recording under way: the key that will be saved when it is let go (its `code`, and the text to send), and what the row shows meanwhile. */
export interface Recording {
  main: string | null;
  keys: string | null;
  shown: string;
}

export const RECORDING: Recording = { main: null, keys: null, shown: "" };

export type RecordStep =
  /** Go on recording. */
  | { do: "wait"; state: Recording }
  /** Escape: stop, and keep the hotkey as it was. */
  | { do: "cancel" }
  /** A plain Tab: stop, and let the key move focus on, so the keyboard is never held in the row. */
  | { do: "leave" }
  /** The main key was let go: save these keys. */
  | { do: "save"; keys: string };

/**
 * One key event while a hotkey is recorded. The keys are read when the main key goes down and saved when that same key comes up, never on the way down:
 * saved while still held, key repeat would fire the new hotkey at once. A key that was already down when the recording began (the Enter that pressed
 * the button) is not part of it.
 */
export function recordStep(state: Recording, type: "keydown" | "keyup", e: KeyPress, mac: boolean): RecordStep {
  if (type === "keydown") {
    if (e.repeat) return { do: "wait", state };
    if (e.key === "Escape") return { do: "cancel" };
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) return { do: "leave" };
    const keys = pressText(e, mac);
    if (keys === null) return { do: "wait", state: { ...state, shown: state.keys ?? heldText(e, mac) } };
    return { do: "wait", state: { main: e.code !== "" ? e.code : e.key, keys, shown: keys } };
  }
  const code = e.code !== "" ? e.code : e.key;
  if (state.main !== null && state.keys !== null && code === state.main) return { do: "save", keys: state.keys };
  return { do: "wait", state: state.keys === null ? { ...state, shown: heldText(e, mac) } : state };
}

/** The Start/Stop hotkey as the composer shows it: its keys when they are set and work, else "" (nothing shows). */
export function composerHotkey(hotkeys: readonly Hotkey[] | undefined): string {
  const row = hotkeys?.find((h) => h.action === "toggle");
  return row && row.keys !== "" && row.problem === null ? row.keys : "";
}

const ARIA_KEYS: Readonly<Record<string, string>> = { ctrl: "Control", alt: "Alt", opt: "Alt", shift: "Shift", cmd: "Meta", win: "Meta", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight" };

/** A hotkey as aria-keyshortcuts wants it: "Ctrl+Alt+G" is "Control+Alt+G". undefined for none, so the attribute is left out. */
export function ariaShortcut(keys: string): string | undefined {
  if (keys === "") return undefined;
  return keys
    .split("+")
    .map((part) => ARIA_KEYS[part.toLowerCase()] ?? part)
    .join("+");
}

/** What a hotkey's button is called: its action, its keys, and what pressing it does. */
export function recorderLabel(action: HotkeyAction, keys: string, recording: boolean): string {
  const name = HOTKEY_NAMES[action];
  if (recording) return `Recording the hotkey for ${name}. Press the keys, or Escape to cancel.`;
  return keys === "" ? `Hotkey for ${name}: not set. Press to record one.` : `Hotkey for ${name}: ${keys}. Press to change it.`;
}

/** Said once a hotkey is saved or cleared. */
export const hotkeySaid = (action: HotkeyAction, keys: string): string => (keys === "" ? `${HOTKEY_NAMES[action]} has no hotkey now.` : `${HOTKEY_NAMES[action]} is now ${keys}.`);

// ---- the desktop's notes ----

export const AUTOSTART_NOTE = "Tilth starts with your computer, hidden in the tray.";
export const AUTOSTART_NOTE_NO_TRAY = "Tilth starts with your computer.";
export const AUTOSTART_UNAVAILABLE = "Only an installed Tilth can do this.";
export const WIDGET_NOTE = "A small window with the tree and the timer, always on top.";
export const WIDGET_FAILED = "The widget could not open.";
export const NO_TRAY_NOTE = "There is no tray icon on this computer, so closing the window quits Tilth.";

/** What closing the window does, as the row says it. */
export const closeNote = (on: boolean): string => (on ? "Closing the window keeps Tilth running: tracking, the timer and hotkeys go on." : "Closing the window quits Tilth.");

/** How long after it was turned on a widget that is off again is taken to have failed to open, not to have been closed by its own button. */
export const WIDGET_OPENS_MS = 3000;

/** The widget was turned on at `askedAt` and the desktop now says it is off: it could not open, if that is soon enough after. */
export const widgetFailed = (askedAt: number | null, now: number, widgetOn: boolean): boolean => askedAt !== null && !widgetOn && now - askedAt >= 0 && now - askedAt <= WIDGET_OPENS_MS;

// ---- quiet hours ----

export const QUIET_TYPED_ERROR = "Type a time, like 22:00.";
export const QUIET_SAME_ERROR = "Pick two different times.";
export const QUIET_NOTE = "Nothing is sent in these hours, and nothing is saved up for later.";

/** Quiet hours as the setting has them ("22:00-08:00", or "" for none), in parts. null for text that is neither. */
export function quietParts(value: string): { from: string; to: string } | null {
  const m = /^((?:[01][0-9]|2[0-3]):[0-5][0-9])-((?:[01][0-9]|2[0-3]):[0-5][0-9])$/.exec(value);
  return m ? { from: m[1], to: m[2] } : null;
}

/**
 * A time typed in Settings, as "HH:MM" on the 24-hour clock: "22:00", "22", "8:30", "0830", "8.30", or with am and pm, "10pm", "7:15 am", "12am".
 * Spaces around it are ignored. null for anything else.
 */
export function parseTime(typed: string): string | null {
  const text = typed.trim().toLowerCase();
  const m = /^(\d{1,2})(?:[:.]?(\d{2}))?\s*(am|pm|a|p)?$/.exec(text);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] === undefined ? 0 : Number(m[2]);
  const half = m[3]?.[0];
  if (half !== undefined) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** The setting for two typed times, or the words that say why not. */
export function quietValue(from: string, to: string): { value: string } | { error: string; field: "from" | "to" } {
  const a = parseTime(from);
  if (a === null) return { error: QUIET_TYPED_ERROR, field: "from" };
  const b = parseTime(to);
  if (b === null) return { error: QUIET_TYPED_ERROR, field: "to" };
  if (a === b) return { error: QUIET_SAME_ERROR, field: "to" };
  return { value: `${a}-${b}` };
}

/** A few words under the two times: how long they are quiet for, and that hours ending before they start run into the next day. */
export function quietAside(from: string, to: string): string {
  const mins = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const over = mins(to) < mins(from);
  const span = (mins(to) - mins(from) + 1440) % 1440;
  const h = Math.floor(span / 60);
  const m = span % 60;
  const long = m === 0 ? `${h} h` : h === 0 ? `${m} min` : `${h} h ${m} min`;
  return over ? `${long}, until ${to} the next day` : `${long}, the same day`;
}

// ---- your data ----

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What is in an export, as the panel says it before it asks: "Exported 22 Dec 2026. 9 subjects, 214 sessions, 131 h." */
export function importText(summary: ImportSummary): string {
  const mins = Math.floor(Math.max(0, summary.focusedS) / 60);
  const time = mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h`;
  return `Exported ${dayText(summary.exportedOn)}. ${count(summary.subjects, "subject", "subjects")}, ${count(summary.sessions, "session", "sessions")}, ${time}.`;
}

export const IMPORT_ASK = "This replaces the garden that is here. Tilth backs it up first, and hotkeys stay as they are on this computer.";
export const IMPORT_DONE = "Imported. That garden is here now, and the one before it is in the backups.";
export const IMPORT_NOTE = "Replaces this garden with one from an export.";
export const IMPORT_UNREADABLE = "Tilth could not read that file.";

/** Why an import cannot start now, in the store's own words; "" when it can. A session must not be open (spec 2.11 "Import"). */
export function importBlocked(open: Pick<Session, "source"> | null | undefined): string {
  if (!open) return "";
  return open.source === "manual" ? "Stop the session first." : "Wait for the tracked session to end.";
}

// ---- onboarding's steps ----

export type OnboardStep = "subjects" | "apps" | "login";

/**
 * Onboarding's steps on this computer: the subjects, the apps when there are seeded rules to choose from, and launch at login where the system can
 * register it (never in a debug build, spec 2.8).
 */
export function onboardSteps(has: { apps: boolean; login: boolean }): OnboardStep[] {
  const steps: OnboardStep[] = ["subjects"];
  if (has.apps) steps.push("apps");
  if (has.login) steps.push("login");
  return steps;
}

/** The step after `step`, or null when it is the last and onboarding ends. */
export function nextStep(steps: readonly OnboardStep[], step: OnboardStep): OnboardStep | null {
  const at = steps.indexOf(step);
  return at >= 0 && at + 1 < steps.length ? steps[at + 1] : null;
}

/** The button that carries a step forward: Done on the last one. */
export const forwardWord = (steps: readonly OnboardStep[], step: OnboardStep): "Next" | "Done" => (nextStep(steps, step) === null ? "Done" : "Next");
