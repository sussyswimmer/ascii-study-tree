// Writes pkg/rules/vectors/blocking.json: the blocking status for every state of the switches and several rule lists, and the composer's line.
// Run in blood/: node tools/vectors/blocking.ts
import { mkdirSync, writeFileSync } from "node:fs";
import * as b from "../../../src/ui/blocking-rules.ts";

// A rule list as letters: kind, what it matches, and whether it is on (capital) or off.
const lists = [[], ["bt1"], ["ba1"], ["bt1", "ba1"], ["bt0", "ba1"], ["bt1", "ba0"], ["bt0", "ba0"], ["at1", "mt1"], ["at1", "bt0"], ["ba1", "ba1", "bt1"]];
const kinds = { a: "allow", b: "block", m: "map" } as const;
const ruleOf = (c: string) => ({ kind: kinds[c[0] as "a"], matchOn: c[1] === "a" ? "app" : "title", enabled: c[2] === "1" }) as const;
const B = [false, true];
const states: string[] = [];
for (const tracking of B) for (const available of B) for (const lockin of B) for (const titles of ["on", "off", "lost"] as const) {
  for (const picked of B) {
    for (const list of lists) {
      const s = b.blockingStatus({ tracking, available, lockin, titles, picked, rules: list.map(ruleOf) });
      states.push([s.works, s.why ?? "none", s.text, s.toTitles, s.cue, b.cueMayApply({ tracking, available, lockin, titles })].join("|"));
    }
  }
}
const cues = (["on", "off", "lost"] as const).flatMap((t) => [b.cueText(t), b.cueSaid(t), b.blockingAppsFine(t), b.blockingAppsOnly(t), b.blockingNoTitles(t), b.lockinOffAppsOnly(t), b.lockinOffNoTitles(t)]);
const words = [b.BLOCKING_WORKS, b.BLOCKING_PICKED, b.BLOCKING_LOCKIN_OFF_PICKED, b.BLOCKING_LOCKIN_OFF_NO_RULE, b.BLOCKING_TRACKER_OFF, b.BLOCKING_UNAVAILABLE, b.BLOCKING_LOCKIN_OFF, b.BLOCKING_EMPTY, b.BLOCKING_ALL_OFF, b.CUE_FIX, b.CUE_HIDE, b.STATUS_FIX];

mkdirSync("pkg/rules/vectors", { recursive: true });
const json = JSON.stringify({ lists, states, cues, words });
writeFileSync("pkg/rules/vectors/blocking.json", json);
console.log(json.length, states.length);
