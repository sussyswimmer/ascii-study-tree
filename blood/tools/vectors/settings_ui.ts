// Writes pkg/rules/vectors/settings_ui.json: the index's mark, typed times, quiet hours, hotkey recordings and the words Settings says.
// Run in blood/: node tools/vectors/settings_ui.ts
import { mkdirSync, writeFileSync } from "node:fs";
import * as s from "../../../src/ui/settings-rules.ts";

const tops = [110, 400, 620, 900, 1100, 1400, 1600, 1680];
const views: [number, number, number][] = [[1250, 510, 105], [0, 1760, 105], [300, 1460, 105], [700, 1060, 105], [1474, 286, 105], [1600, 510, 105], [2000, 510, 105], [1250.5, 509.25, 104.75]];
const marks = views.map(([max, height, head]) => {
  const at: number[] = [];
  for (let y = -20; y <= max + 20; y += 5) at.push(s.sectionAt(tops, { scrollTop: y, max, height, head }));
  return { max, height, head, at };
});
const short = [[], [0], [0, 900], [200, 210, 220]].map((t) => ({ tops: t, at: [0, 5, 50, 100, 150, 300].map((y) => s.sectionAt(t, { scrollTop: y, max: 150, height: 100, head: 40 })) }));

const typed: string[] = ["", " ", "22:00", "22", "8", "8:30", "08.30", "0830", "830", " 7:05 ", "0", "23:59", "10pm", "10 PM", "7:15 am", "12am", "12pm", "12:30a", "24:00", "25", "7:60", "13pm", "0am", "late", "22:0", "-1", "22:00-08:00",
  "123", "1234", "12345", "1:234", "123:45", "8:3", "8.", "8:", ":30", "1 2", "7  p", "7\u00a0pm", "\t9\n", "9P", "9 A", "9 x", "9 amm", "9m", "12 : 00", "2400", "2359", "960", "00:00", "0000", "1a", "11:59p", "\uff19", "9pm ", "130pm", "1330pm"];
const times = typed.map((text) => ({ text, read: s.parseTime(text) }));
const pairs: [string, string][] = [["22", "8"], ["9pm", "730"], ["late", "8"], ["22", "soon"], ["22:00", "10pm"], ["8", "08:00"], ["0", "23:59"], ["13", "14:30"], ["12am", "12pm"], ["", ""]];
const quiet = pairs.flatMap(([from, to]) => (["from", "to"] as const).map((edited) => {
  const made = s.quietValue(from, to, edited);
  return { from, to, edited, said: "value" in made ? `value ${made.value}` : `${made.field} ${made.error}` };
}));
const parts = ["22:00-08:00", "", "22:00", "24:00-08:00", "00:00-23:59", "2:00-08:00", "22:60-08:00", "19:05-20:07", "22:00-08:000", "some words!"].map((value) => {
  const p = s.quietParts(value);
  return { value, parts: p ? `${p.from}|${p.to}` : null };
});
const clocks = ["00:00", "00:01", "07:30", "08:00", "13:00", "13:45", "14:30", "21:00", "22:00", "23:59"];
const asides = clocks.flatMap((from) => clocks.map((to) => s.quietAside(from, to)));

const press = (key: string, code: string, held: Partial<s.KeyPress> = {}): s.KeyPress => ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, ...held });
const keys: [string, string][] = [["Control", "ControlLeft"], ["Alt", "AltLeft"], ["AltGraph", "AltRight"], ["Shift", "ShiftLeft"], ["Meta", "MetaLeft"], ["OS", "MetaLeft"], ["g", "KeyG"], ["G", "KeyG"], ["q", "KeyA"], ["\u044f", "KeyZ"], ["\u00a9", "KeyG"], ["h", "KeyH"], ["1", "Digit1"], ["!", "Digit1"], ["ArrowUp", "ArrowUp"], ["F8", "F8"], [",", "Comma"], [" ", "Space"], ["Enter", "Enter"], ["Escape", "Escape"], ["Tab", "Tab"], ["CapsLock", "CapsLock"], ["Dead", ""], ["k", ""]];
const helds: Partial<s.KeyPress>[] = [{}, { ctrlKey: true }, { ctrlKey: true, altKey: true }, { metaKey: true }, { metaKey: true, altKey: true }, { shiftKey: true }, { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true }, { ctrlKey: true, repeat: true }];
const presses = keys.flatMap(([key, code]) => helds.map((held) => {
  const e = press(key, code, held);
  return { e, win: s.pressText(e, false), mac: s.pressText(e, true), held: s.heldText(e, false), heldMac: s.heldText(e, true) };
}));

// Recordings: seeded runs of key events, each step's answer written as text.
let seed = 7;
const rand = (n: number): number => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const pool: [string, s.KeyPress][] = [];
for (const [key, code] of keys.filter(([k]) => k !== "Escape" && k !== "Tab")) for (const held of [helds[0], helds[1], helds[2], helds[4], helds[7]]) for (const type of ["keydown", "keyup"]) pool.push([type, press(key, code, held)]);
const said = (st: s.Recording): string => `${st.main ?? "-"}|${st.keys ?? "-"}|${st.shown}|${st.missed === true}`;
const runs = Array.from({ length: 90 }, (_, n) => {
  const mac = n % 2 === 0;
  let state = s.RECORDING;
  const events: { down: boolean; e: s.KeyPress; said: string }[] = [];
  for (let i = 0; i < 9; i++) {
    let [type, e] = pool[rand(pool.length)];
    if (i < 2) [type, e] = ["keydown", press(...keys[rand(6)], helds[rand(5)])];
    if (n % 40 === 39 && i === 5) [type, e] = ["keydown", press("Escape", "Escape")];
    if (n % 40 === 19 && i === 5) [type, e] = ["keydown", press("Tab", "Tab", { shiftKey: true })];
    const step = s.recordStep(state, type as "keydown" | "keyup", e, mac);
    events.push({ down: type === "keydown", e, said: step.do === "wait" ? `wait ${said(step.state)}` : step.do === "save" ? `save ${step.keys}` : step.do });
    if (step.do !== "wait") break;
    state = step.state;
  }
  return { mac, events };
});

const shortcuts = ["Ctrl+Alt+G", "Cmd+Opt+Shift+G", "Ctrl+Win+Up", "F8", "", "Down", "left+RIGHT", "Alt++"].map((k) => ({ keys: k, aria: s.ariaShortcut(k) ?? null }));
const imports = [[ "2026-12-22", 9, 214, 131 * 3600 + 1799], ["2026-01-05", 1, 1, 42 * 60 + 59], ["2026-01-05", 0, 0, 0], ["2026-01-05", 2, 3, 3600], ["soon", 1, 2, -5], ["2026-13-40", 3, 1, 3599]].map(([exportedOn, subjects, sessions, focusedS]) => ({
  exportedOn, subjects, sessions, focusedS, text: s.importText({ exportedOn: exportedOn as string, subjects: subjects as number, sessions: sessions as number, focusedS: focusedS as number }),
}));
const actions = ["toggle", "open", "widget", "link"] as const;
const words = actions.map((a) => [a, s.HOTKEY_NOTES[a], s.recorderLabel(a, "Ctrl+Alt+G", false), s.recorderLabel(a, "", false), s.recorderLabel(a, "", true), s.hotkeySaid(a, "F5"), s.hotkeySaid(a, ""), s.retrySaid(a, "F5", "Another app is using it.")]);
const constants = [s.HOTKEY_UNSET, s.RECORD_HINT, s.RECORD_MISSED, s.RECORD_LOST, s.AUTOSTART_NOTE, s.AUTOSTART_NOTE_NO_TRAY, s.AUTOSTART_UNAVAILABLE, s.WIDGET_NOTE, s.WIDGET_FAILED, s.NO_TRAY_NOTE, s.closeNote(true), s.closeNote(false), s.QUIET_TYPED_ERROR, s.QUIET_SAME_ERROR, s.QUIET_NOTE, s.STREAK_NOTE, s.IMPORT_ASK, s.IMPORT_DONE, s.IMPORT_NOTE, s.IMPORT_UNREADABLE, String(s.WIDGET_OPENS_MS)];
const sections = s.SETTINGS_SECTIONS.map((x) => `${x.id}|${x.title}|${x.short}|${s.headingId(x.id)}`);

mkdirSync("pkg/rules/vectors", { recursive: true });
const out = JSON.stringify({ tops, marks, short, times, quiet, parts, clocks, asides, presses, runs, shortcuts, imports, words, constants, sections });
writeFileSync("pkg/rules/vectors/settings_ui.json", out);
console.log(out.length);
