// Writes pkg/rules/vectors/desktop.json: hotkey texts, quiet hours, the rows a launch leaves and the desktop, as the page works them out.
// Run in blood/: node tools/vectors/desktop.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { checkHotkey, checkQuiet, desktopFrom, HOTKEY_ACTIONS, hotkeyRows, hotkeyText, linkKeys, macTypes } from "../../../src/state/desktop-rules.ts";

let seed = 20261223;
const rand = (n: number): number => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 2 ** 32) * n);
};
const pick = <T>(list: readonly T[]): T => list[rand(list.length)];
const said = <T>(f: () => T): { ok?: T; why?: string } => {
  try {
    return { ok: f() };
  } catch (e) {
    return { why: (e as Error).message };
  }
};

const MODS = ["Ctrl", "control", "ALT", "Opt", "option", "Shift", "shift", "Win", "cmd", "Command", "super", "Meta", "Hyper", "", "constructor", " Ctrl ", "\u00a0Alt", "Alt\u3000"];
const KEYS = ["G", "g", "KeyG", "keyq", "Digit4", "digit0", "7", "F1", "f9", "F24", "F25", "F0", "F09", "F+1", "Key", "GG", "Space", "tab", "RETURN", "Enter", "backspace", "Insert", "delete", "home", "End", "PageUp", "pagedown", "Up", "ArrowUp", "arrowdown", "ArrowLeft", "right", "Escape", ";", ",", "", " ", "\u00e9", "\u4e2d", "Numpad1", "\u0130nsert", "\u212a", "Key\u212a", "__proto__", "F1a", "Digit", "KeyKeyG", "DigitF5", "keydigit1"];
const texts = new Set<string>();
for (const key of KEYS) for (const mod of ["", "Ctrl+", "Opt+", "Shift+Opt+"]) texts.add(mod + key);
for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890") for (const mod of ["Opt+", "Opt+Shift+"]) texts.add(mod + c);
while (texts.size < 800) texts.add([...Array.from({ length: rand(5) }, () => pick(MODS)), pick(KEYS)].join("+"));
const keys = [...texts].map((text) => {
  const mac = hotkeyText(text, true);
  return { text, other: hotkeyText(text, false), mac, types: mac === null ? null : macTypes(mac) };
});

const quiet = ["", "22:00-08:00", "23:30-07:15", "00:00-23:59", "24:00-08:00", "22:60-08:00", "9:00-17:00", "22:00-22:00", "22:00 - 08:00", "22-08", "19:59-20:00", "2\u0660:00-08:00", "22:00-08:00\n"].map((value) => ({ value, ...said(() => checkQuiet(value)) }));

// Saved hotkeys as a launch finds them, and a change made then.
const SAVED = ["", "Ctrl+Alt+G", "alt+ctrl+g", "Cmd+Opt+G", "Alt+Tab", "Alt+F4", "Ctrl+J", "ctrl+j", "Opt+G", "Opt+Shift+1", "Cmd+Q", "F9", "G", "nonsense", "Ctrl+Alt+Shift+U", "Cmd+Opt+Shift+U", "Win+L", " ", "Ctrl+Alt+P", "Cmd+Ctrl+Opt+P"];
const launches = Array.from({ length: 200 }, () => {
  const settings: Record<string, string> = {};
  for (const action of HOTKEY_ACTIONS) if (rand(3) > 0) settings[`hotkey.${action}`] = pick(SAVED);
  const mac = rand(2) === 1;
  const action = pick(HOTKEY_ACTIONS);
  const typed = pick(SAVED);
  return { settings, mac, rows: hotkeyRows(settings, mac), action, typed, change: said(() => checkHotkey(settings, action, typed, mac)), link: said(() => linkKeys(settings, mac)) };
});

const SWITCH = ["1", "0", "", "true"];
const desktops = Array.from({ length: 60 }, () => {
  const settings: Record<string, string> = {};
  for (const key of ["widget.on", "close.tray", "notify.plant", "notify.goal", "notify.streak"]) if (rand(2)) settings[key] = pick(SWITCH);
  if (rand(2)) settings["notify.quiet"] = pick(["", "09:00-17:00"]);
  const system = { tray: rand(2) === 1, installed: rand(3) > 0, atLogin: rand(2) === 1, mac: rand(2) === 1, stays: rand(3) > 0, titlesList: pick(["accessibility", "control", "override"] as const) };
  const d = desktopFrom(settings, system);
  return { settings, system, want: { tray: d.tray, on: d.autostart.on, available: d.autostart.available, moved: d.autostart.move ?? false, widget: d.widgetOn, close: d.closeToTray, ...d.notify, mac: d.mac, list: d.titlesList ?? null } };
});

mkdirSync("pkg/rules/vectors", { recursive: true });
writeFileSync("pkg/rules/vectors/desktop.json", JSON.stringify({ keys, quiet, launches, desktops }));
