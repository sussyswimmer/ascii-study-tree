// Writes pkg/rules/vectors/classify.json: lowercased text, pattern pieces, app names and samples' classes as src/state/classify.ts gives them.
// Run in blood/: node tools/vectors/classify.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { alternatives, appKey, classify, cmpText, patternMatches, titleMatches, type RuleLike } from "../../../src/state/classify.ts";

const lowered = [
  "ΟΔΟΣ", "ΟΔΟΣ ΑΒΓ", "Σ", "ΑΣ.", "ΑΣ.Β", "Α'Σ'", "Α\u0301Σ", "ΣΑ", "1Σ", "ΑΣΣ", "aΣ\u00adb", "aΣ\u00ad", "ΣΙΣΥΦΟΣ: ΣΟΦΟΣ", "İstanbul", "I\u0307", "STRASSE", "Straße ẞ", "ǅ Ⓐ 𐐀",
  "Б\u0301Ъ", "HSK 四级", "", "ʰΣ", "AʰΣ", "A\u{1F130}Σ", "ᾼΣ·", "ᾼΣ·α",
].map((text) => [text, text.toLowerCase()]);

const seeds: [string, string, string, string | null][] = [
  ["allow", "title", "- Google Docs", null], ["allow", "title", "- RevisionDojo", null], ["allow", "title", "- Google Search", "manual"], ["allow", "app", "notes|anki", null],
  ["block", "title", "- YouTube", "mapped"], ["block", "title", "- Discord|Discord | Friends", null], ["block", "title", "/ X|/ Twitter", null], ["block", "title", "- Reddit|: r/", null], ["block", "app", "discord|steam", null],
  ["map", "title", "HSK|mandarin", null], ["map", "title", "ΣΟΦΟΣ| macro ", null],
];
const rules: RuleLike[] = seeds.map(([kind, matchOn, pattern, flag], i) => ({
  id: `r${i}`, kind: kind as RuleLike["kind"], matchOn: matchOn as RuleLike["matchOn"], pattern, enabled: true, flag: flag as RuleLike["flag"], subjectId: kind === "map" ? `s${i}` : null, sort: i % 4,
}));
// Titles put together from parts a browser puts together, so that every branch of the title rules is walked many times.
const heads = ["", "(3) ", "(99+) ", "() ", "(3", "Personal \u2014 ", "Personal \u2014 (3) ", "economics \u2014 (12+)", "\u00a0 "];
const pages2 = ["YouTube", "YouTube essay plan", "Home / X", "1 / x", "HSK 4", "Discord | Friends", "Reddit", "Discord", "Notes and 3 more pages", "YouTube and 2 more pages", "macro / X and 1 more page", "ο ΣΟΦΟΣ", ""];
const tails = [
  "", " - YouTube", " \u2013 YouTube", " \u2014 YouTube", " - Google Search", " - Google Docs", " - Google Chrome", " - Google Chrome - Work", " \u2014 Mozilla Firefox", " \u2014 Work \u2014 Mozilla Firefox", " - Search - Microsoft\u200b Edge",
  " and 3 more pages - Personal - Microsoft\u200b Edge", " und 3 weitere Seiten \u2013 Privat \u2013 Microsoft\u200b Edge", " y 2 más: Microsoft\u200b Edge", " - Brave Search - Brave", " - Audio playing - Google Chrome", " - High memory usage - 900 MB - Google Chrome - Me - You",
  " - Wikipedia", " - Discord", " - Part of group Economics - Google Chrome (Incognito)", "  ",
];
const samples: unknown[] = [];
let n = 0;
for (const head of heads)
  for (const page of pages2)
    for (const tail of tails) {
      n++;
      const title = head + page + tail;
      const manual = n % 2 === 0;
      const c = classify({ app: "chrome.exe", title, idleS: n % 7 }, rules, 120, manual);
      samples.push([title, manual ? "1" : "", c.state, c.subjectId ?? "", c.ruleId ?? ""]);
    }
const odd = [" a |  | B\u00a0|\u2003c d |", "||", "", "|", "\ufeffx\ufeff", "\u0085x\u180e|\u3000", "A|a", "ΟΔΟΣ|Σ"];
const apps = ["Discord.exe", "C:\\A\\B.EXE", "/Applications/Safari.app", "a/b\\c.app.exe", ".exe", "x.exe ", "", "İ.EXE", "dir/", "Σ.app", "ΑΣ.APP"];
const order = ["Z", "z", "f", "é", "\uffff", "\u{1F600}", "", "a", "aa", "ab"];
const out = {
  lowered,
  alternatives: odd.map((p) => [p, ...alternatives(p)]),
  apps: apps.map((a) => [a, appKey(a)]),
  order: [...order].sort(cmpText),
  plain: [["a.b*", "xa.b*y"], ["a.b*", "axb"], ["||", ""], ["docs", "google docs"]].map(([p, t]) => [p, t, patternMatches(p, t) ? "1" : ""]),
  titles: [["/ x", "home / x  "], ["/ x", "/ x / x"], ["- a", "a"], ["-  a", "a"], ["- ", "- "], ["/ ", "a / "], ["\u2014 a", "x - a"], ["\u2013 a", "(1) a | b"], ["- a", "x \u2014 (1) a - wikipedia"]].map(([p, t]) => [p, t, titleMatches(p, t) ? "1" : ""]),
  rules: rules.map((r) => [r.id, r.kind, r.matchOn, r.pattern, r.subjectId ?? "", r.flag ?? "", String(r.sort)]),
  samples,
};
mkdirSync("pkg/rules/vectors", { recursive: true });
const text = JSON.stringify(out).replaceAll("],[", "],\n[");
writeFileSync("pkg/rules/vectors/classify.json", `${text}\n`);
console.log(`classify.json: ${samples.length} samples, ${Math.round(text.length / 1024)} KB`);
