// The pure rules of P7's Settings, onboarding's last step and the composer's hotkey (spec 2.8 "How P7 puts Tilth on the desktop", 2.11 "How P7 fills
// Settings"): the sections and their order, which section the index marks, a hotkey being recorded, a hotkey's text for the composer and for screen
// readers, quiet hours as two typed times, what an export holds in words, when an import may start, and onboarding's steps. No I/O; npm run check:shell.

import { hotkeyText } from "../state/desktop-rules.ts";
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

export const HOTKEY_NAMES: Readonly<Record<HotkeyAction, string>> = { toggle: "Start/Stop focus", open: "Open garden", widget: "Toggle widget", link: "Unlock the link" };
export const HOTKEY_NOTES: Readonly<Record<HotkeyAction, string>> = {
  toggle: "Starts the subject you studied last, or stops the session.",
  open: "Brings this window forward.",
  widget: "Shows or hides the small window.",
  link: "In a session locked to a link: lets it go, or locks it again.",
};
export const HOTKEY_UNSET = "Not set";
export const RECORD_HINT = "Press the keys. Escape cancels.";
/**
 * Why nothing may come of the keys: a combination another program holds never reaches Tilth. On Windows only its modifiers do (they come and go with no
 * key between them), so the hint says it while the recording goes on; on Linux the window loses the keyboard, which ends it.
 */
export const RECORD_MISSED = "Only part of that arrived. If you pressed more, another app is using those keys. Escape cancels.";
export const RECORD_LOST = "Recording stopped: another window took the keyboard. If you pressed the keys, another app is using them.";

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
  /** Modifiers came and went with no key between them. */
  missed?: boolean;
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

/** A modifier key by the name it has in a hotkey's text, or null for any other key. AltGr is Ctrl and Alt at once on Windows, and counts as Alt here. */
function modifierName(key: string, mac: boolean): string | null {
  if (key === "Control") return "Ctrl";
  if (key === "Alt" || key === "AltGraph") return mac ? "Opt" : "Alt";
  if (key === "Shift") return "Shift";
  if (key === "Meta" || key === "OS" || key === "Super") return mac ? "Cmd" : "Win";
  return null;
}

/** The keys as the row shows them while they are held: as the store will write them ("Cmd+Opt+G", not "Cmd+Opt+KeyG") when it can read them. */
const shownKeys = (keys: string, mac: boolean): string => hotkeyText(keys, mac) ?? keys;

/**
 * One key event while a hotkey is recorded. The keys are read when the main key goes down and saved once the combination is let go, never on the way
 * down: saved while still held, key repeat would fire the new hotkey at once. It is let go when the main key comes up, or when one of the modifiers
 * held with it does. The second matters on a Mac, where a key let go while Cmd is down sends no keyup at all, so Cmd+Opt+G would never be saved; and
 * with a modifier gone the keys still down are no longer the hotkey, so repeat cannot fire it. A key that was already down when the recording began
 * (the Enter that pressed the button) is not part of it.
 */
export function recordStep(state: Recording, type: "keydown" | "keyup", e: KeyPress, mac: boolean): RecordStep {
  if (type === "keydown") {
    if (e.repeat) return { do: "wait", state };
    if (e.key === "Escape") return { do: "cancel" };
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) return { do: "leave" };
    const keys = pressText(e, mac);
    if (keys === null) return { do: "wait", state: { ...state, shown: state.keys === null ? heldText(e, mac) : state.shown } };
    return { do: "wait", state: { main: e.code !== "" ? e.code : e.key, keys, shown: shownKeys(keys, mac) } };
  }
  if (state.main === null || state.keys === null) {
    const shown = heldText(e, mac);
    // Two modifiers or more were a combination, let go with no key read: it says so. One tapped alone is nothing to explain.
    return { do: "wait", state: { ...state, shown, missed: state.missed || state.shown.split("+").length > 2 } };
  }
  const code = e.code !== "" ? e.code : e.key;
  const released = modifierName(e.key, mac);
  if (code === state.main || (released !== null && state.keys.split("+").slice(0, -1).includes(released))) return { do: "save", keys: state.keys };
  return { do: "wait", state };
}

/**
 * What a hotkey's row says under its note. `error` is what the store said to the last change tried here (new keys refused, or the same keys tried
 * again), and `problem` is why the saved keys do not work (spec 2.8: one refused at launch stays saved, and its row says so). While the saved keys do
 * not work the row keeps the way to try them again, whatever was said last, so a retry that is refused can be made again and never takes its own
 * button away. The store's answer to a retry is the problem's own words, and then they are said once. Nothing shows while the row records.
 */
export function hotkeyTrouble(recording: boolean, error: string, problem: string | null): { error: string; problem: string; retry: boolean } {
  if (recording) return { error: "", problem: "", retry: false };
  const still = problem ?? "";
  return { error: error === still ? "" : error, problem: still, retry: problem !== null };
}

/** Said when keys that did not work are tried again and still do not. */
export const retrySaid = (action: HotkeyAction, keys: string, message: string): string => `${keys} still does not work for ${HOTKEY_NAMES[action]}. ${message}`;

/** The Start/Stop hotkey as the composer shows it: its keys when they are set and work, else "" (nothing shows). */
export function composerHotkey(hotkeys: readonly Hotkey[] | undefined): string {
  const row = hotkeys?.find((h) => h.action === "toggle");
  return row && row.keys !== "" && row.problem === null ? row.keys : "";
}

/**
 * Whether the Start/Stop hotkey has room before Stop while a session runs. `open` is the bar's room without it, `key` its width with the gap beside
 * it, and `need` what the bar takes at its fullest (every cell, and its figures under it). It shows only where the bar gives up nothing for it, and
 * not before all three are measured.
 */
export function runKeyFits(open: number, key: number, need: number): boolean {
  if (!(open > 0) || !(key > 0) || !(need > 0)) return false;
  return open - key >= need;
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
/** The streak notice is sent only to save a streak there is (spec 2.8: the streak is at least 1, today has a goal and it is not met). */
export const STREAK_NOTE = "Once a day from 20:00, while your streak still needs today's goal.";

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

/** The setting for two typed times, or the words that say why not and which field they are about. `edited` is the one typed in, when only one was. */
export function quietValue(from: string, to: string, edited: "from" | "to" = "to"): { value: string } | { error: string; field: "from" | "to" } {
  const a = parseTime(from);
  if (a === null) return { error: QUIET_TYPED_ERROR, field: "from" };
  const b = parseTime(to);
  if (b === null) return { error: QUIET_TYPED_ERROR, field: "to" };
  if (a === b) return { error: QUIET_SAME_ERROR, field: edited };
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

/**
 * Where an import stands: nothing chosen (with what the last one came to), a file being read, the question asked of it, and the garden being replaced.
 * It is kept outside the card, so an import that is under way when Settings closes still has somewhere to say how it ended.
 */
export type ImportStage =
  | { at: "idle"; error?: string; done?: boolean }
  | { at: "reading"; name: string }
  | { at: "asking"; name: string; text: string; summary: ImportSummary; error?: string }
  | { at: "importing"; name: string; text: string; summary: ImportSummary };

export const IMPORT_IDLE: ImportStage = { at: "idle" };

/**
 * What is left of an import when Settings closes. One that is replacing the garden goes on, and what it comes to is kept for the next time Settings is
 * opened: Tilth cannot stop it, and a failure must not go unsaid. Anything else is dropped: a question nobody answered is not asked again later, and
 * words already read are not said twice.
 */
export const importKept = (stage: ImportStage): ImportStage => (stage.at === "importing" ? stage : IMPORT_IDLE);

/**
 * Escape on the question an import asks: it takes the question back and leaves Settings open, as Escape in a field drops the edit and no more. While
 * the garden is being replaced there is nothing to take back, and Settings stays so that the result is seen.
 */
export const importEscape = (stage: ImportStage): "cancel" | "hold" | "pass" => (stage.at === "asking" ? "cancel" : stage.at === "importing" ? "hold" : "pass");

/** Why an import cannot start now, in the store's own words; "" when it can. A session must not be open (spec 2.11 "Import"). */
export function importBlocked(open: Pick<Session, "source"> | null | undefined): string {
  if (!open) return "";
  return open.source === "manual" ? "Stop the session first." : "Wait for the tracked session to end.";
}

// ---- onboarding's steps ----

export type OnboardStep = "subjects" | "apps" | "login" | "titles";

/**
 * Onboarding's steps on this computer: the subjects, the apps when there are seeded rules to choose from, launch at login where the system can
 * register it (never in a debug build, spec 2.8), and on a Mac that does not let Tilth read window titles, the step that asks for it (P8).
 * That one is last, though it follows from the apps: it may end in a restart, by Tilth's own button or by macOS's "Quit & Reopen", and onboarding
 * does not come back after one (the garden is marked onboarded as the first step is left). Last, a restart there skips nothing.
 */
export function onboardSteps(has: { apps: boolean; login: boolean; titles?: boolean }): OnboardStep[] {
  const steps: OnboardStep[] = ["subjects"];
  if (has.apps) steps.push("apps");
  if (has.login) steps.push("login");
  if (has.titles) steps.push("titles");
  return steps;
}

/** The step after `step`, or null when it is the last and onboarding ends. */
export function nextStep(steps: readonly OnboardStep[], step: OnboardStep): OnboardStep | null {
  const at = steps.indexOf(step);
  return at >= 0 && at + 1 < steps.length ? steps[at + 1] : null;
}

/** The button that carries a step forward: Done on the last one. */
export const forwardWord = (steps: readonly OnboardStep[], step: OnboardStep): "Next" | "Done" => (nextStep(steps, step) === null ? "Done" : "Next");
