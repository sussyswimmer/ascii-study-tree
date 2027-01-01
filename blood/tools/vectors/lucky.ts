// Writes pkg/rules/vectors/lucky.json: the composer's line about visitors, the notes and the Collection's part.
// Run in blood/: node tools/vectors/lucky.ts
process.env.TZ = "UTC";
import { mkdirSync, writeFileSync } from "node:fs";
import * as l from "../../../src/ui/lucky-rules.ts";
import { VISITOR_CATALOG, type Visit } from "../../../src/state/visitor-rules.ts";
import { SPECIES_CATALOG } from "../../../src/state/plant-rules.ts";

const visit = (visitor: string, luck: number, plantsLeft = 3, arrivedAt = 1_000): Visit => ({ visitor, arrivedAt, leavesAt: arrivedAt + 24 * 3_600_000, plantsLeft, luck });
const visits: (Visit | null)[] = [null, visit("gold-hare", 2), visit("silver-fox", 3, 1), visit("white-stag", 4), visit("moon_moth", 5, 2)];
const cat = VISITOR_CATALOG;
const lineSaid = (x: ReturnType<typeof l.luckyLine>): string => (x ? [x.text, x.more, x.here, x.on ?? "-", x.label].join("|") : "-");

// visit, stretch, focused, secs (secs < 0: no session)
const lines: { v: number; stretch: number; focused: number; secs: number; said: string }[] = [];
const add = (v: number, stretchS: number, focusedS: number, secs: number): void => {
  const session = secs < 0 ? null : { focusedS, secs };
  lines.push({ v, stretch: stretchS, focused: focusedS, secs, said: lineSaid(l.luckyLine({ visit: visits[v], stretchS, session }, cat)) });
};
for (const v of [0, 1, 2, 3, 4]) {
  for (const prior of [0, 20, 52, 100, 115, 118, 119, 150, 178, 200, 230, 250]) {
    for (const secs of [0, 60, 300, 599, 600, 601, 689, 690, 900, 4320, 7140, 7200, 7260]) {
      if (v === 4 && prior % 2) continue;
      if ((v === 3 || v === 2) && secs % 60) continue;
      add(v, prior * 60 + secs, secs, secs);
    }
  }
  add(v, 0, 0, -1);
  add(v, 6000, 0, -1);
  add(v, 4320, 4275, 4320);
  add(v, 7170, 7170, 7200);
}
for (let secs = 0; secs < 240 * 60; secs += 433) add(0, secs - (secs % 60), secs - (secs % 60), secs);

const notes: string[] = [];
for (const before of [undefined, ...visits, visit("gold-hare", 2, 3, 9_000_000), visit("gold-hare", 2, 2)]) {
  for (const now of [...visits, visit("gold-hare", 2, 1), visit("gold-hare", 2, 0, 9_000_000)]) notes.push(l.visitNotes(before, now, cat).join("#"));
}
const plantNotes: string[] = [];
for (const s of [...SPECIES_CATALOG.species, { id: "no-such_one", rarity: "epic" }]) {
  for (const isNew of [false, true]) for (const luck of [1, 2]) plantNotes.push(l.luckyPlantNote({ species: s.id, rarity: s.rarity as never, isNew, luck }) ?? "-");
}
const now = Date.UTC(2026, 11, 24, 15, 0);
const times = [Date.UTC(2026, 11, 24, 23, 10), Date.UTC(2026, 11, 25, 0, 0), Date.UTC(2026, 11, 26, 9, 0), Date.UTC(2027, 0, 1, 9, 0), Date.UTC(2026, 11, 24, 10, 0), now];
const goes = times.map((t) => l.goesText(t, now));
const rows = visits.map((v) => l.luckyRows(v && { ...v, leavesAt: times[v.plantsLeft % times.length] }, now, cat).map((r) => [r.id, r.name, r.after, r.luck, r.here].join("|")).join("#"));
const secondsAsked = [-5, 0, 1, 59, 60, 61, 2880, 3541, 3600, 4320, 7200];
const words = {
  inText: secondsAsked.map((s) => l.inText(s)),
  afterText: [0, 45, 59, 60, 61, 120, 150, 180, 240].map((m) => l.afterText(m)),
  left: [-1, 0, 1, 2, 3].map((n) => l.plantsLeftText(n)),
  names: ["gold-hare", "silver-fox", "white-stag", "moon_moth", "a--b_-c", "x-", ""].map((id) => l.visitorName(id)),
  came: ["gold-hare", "owl-fox"].flatMap((id) => [0, 1, 3].map((n) => l.visitorCameNote({ visitor: id, luck: 2, plantsLeft: n }))),
  stretch: [0, 59, 60, 4320, 7800].map((s) => l.stretchText(s)),
  how: [l.luckyHow(), l.luckyHow({ ...cat, breakMinutes: 5, slipMinutes: 2 }), l.luckyHow({ ...cat, visitors: [] })],
};
const due = [null, { ...visits[1]!, leavesAt: 1000 }].flatMap((v) => [0, 6000].flatMap((stretchS) => [null, {}].flatMap((open) => [0, 999, 1000, 5000].map((at) => Number(l.visitDue({ visit: v, stretchS, openSession: open as never }, at))))));

mkdirSync("pkg/rules/vectors", { recursive: true });
const json = JSON.stringify({ visits, lines, notes, plantNotes, now, times, goes, rows, secondsAsked, words, due });
writeFileSync("pkg/rules/vectors/lucky.json", json);
console.log(json.length, lines.length);
