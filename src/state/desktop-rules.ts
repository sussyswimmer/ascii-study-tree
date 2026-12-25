// What the dev store needs to stand in for the desktop (spec 2.8 "How P7 puts Tilth on the desktop"): the hotkeys' text and conflicts, quiet hours, and
// the settings behind them, by the same rules and words as the Rust half (src-tauri hotkeys.rs, notify.rs, desktop.rs). Pure.
//
// No browser can hold a global hotkey, so another app's are made up here: the ones in OTHER_APPS are always "in use", so that a refusal can be seen.

import type { Desktop, Hotkey, HotkeyAction, TitlesList } from "./types.ts";

export const CLOSE_KEY = "close.tray";
export const WIDGET_KEY = "widget.on";
export const QUIET_KEY = "notify.quiet";
export const QUIET_DEFAULT = "22:00-08:00";
/** The settings that are "1" or "0", on until turned off. */
export const DESKTOP_SWITCHES: readonly string[] = [CLOSE_KEY, "notify.plant", "notify.goal", "notify.streak"];
/** "1" once the tour was finished or skipped. */
export const TOUR_KEY = "tour.done";

export const TAKEN = "Another app is using it.";
/** Said of a combination that types a character on the user's keyboard. */
export const typesOnly = (typed: string): string => `On this keyboard it types ${typed}.`;
export const BAD_ACTION = "That is not a hotkey Tilth has.";
export const BAD_QUIET = "Quiet hours are two different times, such as 22:00-08:00.";
export const NO_AUTOSTART = "Launch at login is only for an installed Tilth.";
/** A Mac, where Tilth runs from its disk image or from where macOS puts a fresh download: it will not be there at the next login. */
export const MOVE_FIRST = "Move Tilth to Applications first.";
export const badKeys = (mac: boolean): string => `Use a letter, digit, function key or named key with ${mac ? "Cmd, Ctrl or Opt" : "Ctrl, Alt or Win"}.`;

export const HOTKEY_ACTIONS: readonly HotkeyAction[] = ["toggle", "open", "widget", "link"];
const NAMES: Record<HotkeyAction, string> = { toggle: "Start/Stop focus", open: "Open garden", widget: "Toggle widget", link: "Unlock the link" };
/** The keys each has until the user sets them. The link's has three modifiers, so that nobody unlocks by accident. */
const DEFAULTS: Record<HotkeyAction, { mac: string; other: string }> = {
  toggle: { mac: "Cmd+Opt+G", other: "Ctrl+Alt+G" },
  open: { mac: "", other: "" },
  widget: { mac: "", other: "" },
  link: { mac: "Cmd+Opt+Shift+U", other: "Ctrl+Alt+Shift+U" },
};
export const hotkeyKey = (action: HotkeyAction): string => `hotkey.${action}`;
const alreadyUses = (action: HotkeyAction): string => `${NAMES[action]} already uses it.`;

/** Settings that setSetting refuses, by their lowercase key. close.told and notify.streak.day are the Rust half's own notes. */
export const isOwnSetting = (lower: string): boolean => lower.startsWith("hotkey.") || [WIDGET_KEY, "close.told", "notify.streak.day"].includes(lower);

/** Hotkeys some other app is taken to hold, as written on Windows and on a Mac. */
export const OTHER_APPS: readonly string[] = ["Ctrl+Alt+Delete", "Alt+Tab", "Alt+F4", "Win+L", "Ctrl+Alt+P", "Cmd+Space", "Cmd+Tab", "Cmd+Q", "Cmd+Ctrl+Opt+P"];

/**
 * What Opt, and Opt with Shift, types with a letter or digit on a US Mac. A Mac types its other characters so, and a hotkey would take them away. The app
 * reads the user's own keyboard; no page can, so here it is always this one. U+F8FF is the Apple logo.
 */
const OPT_KEYS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
const OPT_TYPES = [..."\u00e5\u222b\u00e7\u2202\u00b4\u0192\u00a9\u02d9\u02c6\u2206\u02da\u00ac\u00b5\u02dc\u00f8\u03c0\u0153\u00ae\u00df\u2020\u00a8\u221a\u2211\u2248\u00a5\u03a9\u00a1\u2122\u00a3\u00a2\u221e\u00a7\u00b6\u2022\u00aa\u00ba"];
const OPT_SHIFT_TYPES = [..."\u00c5\u0131\u00c7\u00ce\u00b4\u00cf\u02dd\u00d3\u02c6\u00d4\uf8ff\u00d2\u00c2\u02dc\u00d8\u220f\u0152\u2030\u00cd\u02c7\u00a8\u25ca\u201e\u02db\u00c1\u00b8\u2044\u20ac\u2039\u203a\ufb01\ufb02\u2021\u00b0\u00b7\u201a"];

/** What a Mac types with the keys (as hotkeyText writes them), or null when they type nothing: only Opt, or Opt and Shift, with a letter or digit does. */
export function macTypes(text: string): string | null {
  const m = /^Opt\+(Shift\+)?([A-Z0-9])$/.exec(text);
  return m === null ? null : (m[1] ? OPT_SHIFT_TYPES : OPT_TYPES)[OPT_KEYS.indexOf(m[2])];
}

const NAMED = ["Space", "Tab", "Enter", "Backspace", "Insert", "Delete", "Home", "End", "PageUp", "PageDown", "Up", "Down", "Left", "Right"];
/** Other names a key may come by: the browser's KeyboardEvent.code. */
const ALIASES: Record<string, string> = { return: "enter", arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right" };
const MODIFIERS: Record<string, string> = { ctrl: "Ctrl", control: "Ctrl", alt: "Alt", opt: "Alt", option: "Alt", shift: "Shift", win: "Win", cmd: "Win", command: "Win", super: "Win", meta: "Win" };

function keyName(text: string): string | null {
  const lower = text.toLowerCase();
  const plain = lower.replace(/^(?:key|digit)/, "");
  if ([...plain].length === 1) return /^[a-z0-9]$/.test(plain) ? plain.toUpperCase() : null;
  if (/^f(?:[1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase();
  const name = Object.prototype.hasOwnProperty.call(ALIASES, lower) ? ALIASES[lower] : lower;
  return NAMED.find((n) => n.toLowerCase() === name) ?? null;
}

/**
 * A hotkey's text as it is written and saved ("Ctrl+Alt+Shift+Win+G", or "Cmd+Ctrl+Opt+Shift+G" on a Mac) from any way of typing it, or null when it is not
 * one that may be used: a letter, digit, function key or named key with at least one of Ctrl, Alt and Win (a function key may stand alone), Shift allowed.
 */
export function hotkeyText(text: string, mac: boolean): string | null {
  const parts = text.split("+").map((p) => p.trim());
  const key = keyName(parts.pop() ?? "");
  if (key === null) return null;
  const held = new Set<string>();
  for (const part of parts) {
    const lower = part.toLowerCase();
    const mod = Object.prototype.hasOwnProperty.call(MODIFIERS, lower) ? MODIFIERS[lower] : undefined;
    if (mod === undefined || held.has(mod)) return null;
    held.add(mod);
  }
  if (!/^F\d/.test(key) && !["Ctrl", "Alt", "Win"].some((m) => held.has(m))) return null;
  const order: [string, string][] = mac
    ? [["Win", "Cmd"], ["Ctrl", "Ctrl"], ["Alt", "Opt"], ["Shift", "Shift"]]
    : [["Ctrl", "Ctrl"], ["Alt", "Alt"], ["Shift", "Shift"], ["Win", "Win"]];
  return [...order.filter(([mod]) => held.has(mod)).map(([, name]) => name), key].join("+");
}

type Settings = Readonly<Record<string, string>>;
const get = (settings: Settings, key: string): string | undefined => (Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : undefined);

/** Why keys that no other row has cannot be had, or null when they can. */
function unusable(text: string, mac: boolean): string | null {
  const typed = mac ? macTypes(text) : null;
  return typed !== null ? typesOnly(typed) : OTHER_APPS.includes(text) ? TAKEN : null;
}

/** The rows as a launch leaves them: the saved keys, or the defaults, each with what keeps it from working. The first of two alike has the keys. The
 * link's is held only while a session is locked to one, so whether the system would refuse it is not known here (linkKeys finds out). */
export function hotkeyRows(settings: Settings, mac: boolean): Hotkey[] {
  const rows: Hotkey[] = [];
  for (const action of HOTKEY_ACTIONS) {
    const keys = get(settings, hotkeyKey(action)) ?? DEFAULTS[action][mac ? "mac" : "other"];
    const text = keys === "" ? "" : hotkeyText(keys, mac);
    const other = rows.find((r) => text && hotkeyText(r.keys, mac) === text);
    const problem = text === "" ? null : text === null ? badKeys(mac) : other ? alreadyUses(other.action) : action === "link" ? null : unusable(text, mac);
    rows.push({ action, keys, problem });
  }
  return rows;
}

/** The keys that unlock a link, as a session is about to be locked to one. Throws why there are none that work. */
export function linkKeys(settings: Settings, mac: boolean): string {
  const row = hotkeyRows(settings, mac).find((r) => r.action === "link");
  const text = row ? (hotkeyText(row.keys, mac) ?? "") : "";
  const problem = !row || row.keys === "" ? "It has no keys." : (row.problem ?? unusable(text, mac));
  if (problem !== null) throw new Error(`The hotkey that unlocks the link does not work. ${problem} Set another in Settings.`);
  return text;
}

/** What `keys` would be saved as for `action`. Throws what its row then says when they cannot be had. */
export function checkHotkey(settings: Settings, action: unknown, keys: unknown, mac: boolean): string {
  if (!HOTKEY_ACTIONS.includes(action as HotkeyAction)) throw new Error(BAD_ACTION);
  const typed = typeof keys === "string" ? keys.trim() : "?";
  if (typed === "") return "";
  const text = hotkeyText(typed, mac);
  if (text === null) throw new Error(badKeys(mac));
  const other = hotkeyRows(settings, mac).find((r) => r.action !== action && hotkeyText(r.keys, mac) === text);
  if (other) throw new Error(alreadyUses(other.action));
  const problem = unusable(text, mac);
  if (problem !== null) throw new Error(problem);
  return text;
}

/** A notify.quiet value: "" for none, or two different times. Throws BAD_QUIET otherwise. */
export function checkQuiet(value: string): string {
  const m = /^((?:[01][0-9]|2[0-3]):[0-5][0-9])-((?:[01][0-9]|2[0-3]):[0-5][0-9])$/.exec(value);
  if (value === "" || (m !== null && m[1] !== m[2])) return value;
  throw new Error(BAD_QUIET);
}

/**
 * The desktop as the settings have it, on a system with (or without) a tray and a login entry of its own. `stays` is false for a Mac's copy that has yet to
 * be moved to Applications.
 */
export function desktopFrom(settings: Settings, system: { tray: boolean; installed: boolean; atLogin: boolean; mac: boolean; stays?: boolean; titlesList?: TitlesList }): Desktop {
  const on = (key: string, or: boolean): boolean => {
    const value = get(settings, key);
    return value === undefined ? or : value === "1";
  };
  const move = system.installed && system.stays === false;
  const available = system.installed && !move;
  return {
    mac: system.mac,
    ...(system.mac ? { titlesList: system.titlesList ?? "accessibility" } : {}),
    tray: system.tray,
    autostart: { on: available && system.atLogin, available, ...(move ? { move } : {}) },
    hotkeys: hotkeyRows(settings, system.mac),
    widgetOn: on(WIDGET_KEY, false),
    closeToTray: on(CLOSE_KEY, true),
    notify: { plant: on("notify.plant", true), goal: on("notify.goal", true), streak: on("notify.streak", true), quiet: get(settings, QUIET_KEY) ?? QUIET_DEFAULT },
  };
}
