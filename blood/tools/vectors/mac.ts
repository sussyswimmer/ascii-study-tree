// Writes pkg/rules/vectors/mac.json: every word a Mac's rules say, for every input, in one list.
// Run in blood/: node tools/vectors/mac.ts
import { mkdirSync, writeFileSync } from "node:fs";
import * as m from "../../../src/ui/mac-rules.ts";

const out: string[] = [];
const say = (v: unknown): void => void out.push(String(v));
const B = [false, true];
const titles = ["on", "off", "lost"] as const;
const lists = ["accessibility", "control", "override", undefined] as const;
for (const mac of B) [m.trayWord(mac), m.altWord(mac), m.closeLabel(mac), m.noTrayNote(mac)].forEach(say);
for (const available of B) for (const move of B) for (const tray of B) for (const mac of B) say(m.autostartNote({ available, move }, tray, mac));
for (const tray of B) for (const mac of B) say(m.loginLede(tray, mac));
for (const mac of B) for (const t of titles) say(m.titlesStepWanted(mac, t));
for (const mac of [false, true, undefined]) for (const t of titles) say(m.titlesRowShown(mac, t));
[m.TITLES_TITLE, ...m.TITLES_POINTS, m.TITLES_WITHOUT, m.TITLES_GIVEN, m.TITLES_OPEN, m.TITLES_RESTART, m.TITLES_LATER, m.TITLES_LOST_NOTE, m.AUTOSTART_MOVE].forEach(say);
for (const l of lists) [m.titlesLede(l), m.titlesAsked(l), m.appsPicked(l)].forEach(say);
for (const t of titles) for (const l of lists) [m.titlesNote(t, l), m.titlesRowAsked(t, l)].forEach(say);
for (const open of [null, { source: "manual" as const }, { source: "auto" as const }]) say(m.restartNote(open));
for (const t of titles) for (const told of B) say(m.lostNoteDue(t, told));
for (const [began, scale] of [[12, 1], [12, 2], [12, 0.5], [12, 0], [12, -1], [7, 1.75], [3, 3]]) say(m.pinchDist(began, scale));

mkdirSync("pkg/rules/vectors", { recursive: true });
const json = JSON.stringify(out);
writeFileSync("pkg/rules/vectors/mac.json", json);
console.log(json.length, out.length);
