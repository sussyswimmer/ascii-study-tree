// What the dev store needs to stand in for the desktop (spec 2.8 "How P7 puts Tilth on the desktop"): the hotkeys' text and conflicts, quiet hours, and
// the settings behind them, by the same rules and words as the Rust half (src-tauri hotkeys.rs, notify.rs, desktop.rs). Pure.
//
// No browser can hold a global hotkey, so another app's are made up here: the ones in OTHER_APPS are always "in use", so that a refusal can be seen.

import type { Desktop, Hotkey, HotkeyAction } from "./types.ts";

export const CLOSE_KEY = "close.tray";
export const WIDGET_KEY = "widget.on";
export const QUIET_KEY = "notify.quiet";
export const QUIET_DEFAULT = "22:00-08:00";
/** The settings that are "1" or "0", on until turned off. */
export const DESKTOP_SWITCHES: readonly string[] = [CLOSE_KEY, "notify.plant", "notify.goal", "notify.streak"];
/** "1" once the tour was finished or skipped. */
export const TOUR_KEY = "tour.done";

export const TAKEN = "Another app is using it.";
export const BAD_ACTION = "That is not a hotkey Tilth has.";
export const BAD_QUIET = "Quiet hours are two different times, such as 22:00-08:00.";
export const NO_AUTOSTART = "Launch at login is only for an installed Tilth.";
export const badKeys = (mac: boolean): string => `Use a letter, digit, function key or named key with ${mac ? "Cmd, Ctrl or Opt" : "Ctrl, Alt or Win"}.`;

export const HOTKEY_ACTIONS: readonly HotkeyAction[] = ["toggle", "open", "widget"];
const NAMES: Record<HotkeyAction, string> = { toggle: "Start/Stop focus", open: "Open garden", widget: "Toggle widget" };
export const hotkeyKey = (action: HotkeyAction): string => `hotkey.${action}`;
const alreadyUses = (action: HotkeyAction): string => `${NAMES[action]} already uses it.`;

/** Settings that setSetting refuses, by their lowercase key. close.told and notify.streak.day are the Rust half's own notes. */
export const isOwnSetting = (lower: string): boolean => lower.startsWith("hotkey.") || [WIDGET_KEY, "close.told", "notify.streak.day"].includes(lower);

/** Hotkeys some other app is taken to hold, as written on Windows and on a Mac. */
export const OTHER_APPS: readonly string[] = ["Ctrl+Alt+Delete", "Alt+Tab", "Alt+F4", "Win+L", "Ctrl+Alt+P", "Cmd+Space", "Cmd+Tab", "Cmd+Q", "Cmd+Ctrl+Opt+P"];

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

/** The three rows as a launch leaves them: the saved keys, or the defaults, each with what keeps it from working. The first of two alike has the keys. */
export function hotkeyRows(settings: Settings, mac: boolean): Hotkey[] {
  const rows: Hotkey[] = [];
  for (const action of HOTKEY_ACTIONS) {
    const keys = get(settings, hotkeyKey(action)) ?? (action === "toggle" ? (mac ? "Cmd+Opt+G" : "Ctrl+Alt+G") : "");
    const text = keys === "" ? "" : hotkeyText(keys, mac);
    const other = rows.find((r) => text && hotkeyText(r.keys, mac) === text);
    const problem = text === "" ? null : text === null ? badKeys(mac) : other ? alreadyUses(other.action) : OTHER_APPS.includes(text) ? TAKEN : null;
    rows.push({ action, keys, problem });
  }
  return rows;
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
  if (OTHER_APPS.includes(text)) throw new Error(TAKEN);
  return text;
}

/** A notify.quiet value: "" for none, or two different times. Throws BAD_QUIET otherwise. */
export function checkQuiet(value: string): string {
  const m = /^((?:[01][0-9]|2[0-3]):[0-5][0-9])-((?:[01][0-9]|2[0-3]):[0-5][0-9])$/.exec(value);
  if (value === "" || (m !== null && m[1] !== m[2])) return value;
  throw new Error(BAD_QUIET);
}

/** The desktop as the settings have it, on a system with (or without) a tray and a login entry of its own. */
export function desktopFrom(settings: Settings, system: { tray: boolean; installed: boolean; atLogin: boolean; mac: boolean }): Desktop {
  const on = (key: string, or: boolean): boolean => {
    const value = get(settings, key);
    return value === undefined ? or : value === "1";
  };
  return {
    tray: system.tray,
    autostart: { on: system.installed && system.atLogin, available: system.installed },
    hotkeys: hotkeyRows(settings, system.mac),
    widgetOn: on(WIDGET_KEY, false),
    closeToTray: on(CLOSE_KEY, true),
    notify: { plant: on("notify.plant", true), goal: on("notify.goal", true), streak: on("notify.streak", true), quiet: get(settings, QUIET_KEY) ?? QUIET_DEFAULT },
  };
}
