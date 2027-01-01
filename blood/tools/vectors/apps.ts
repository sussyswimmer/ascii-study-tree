// Writes pkg/rules/vectors/apps.json: what the app finder, "Try a title" on an app and the words of app rules give.
// Run in blood/: node tools/vectors/apps.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { devApps } from "../../../src/state/dev-apps.ts";
import * as a from "../../../src/ui/app-rules.ts";
import type { App, Rule, Subject, Titles } from "../../../src/state/types.ts";

const more = ["Dia", "Obsidian", "Arc", "Archive Utility", "Xcode", "Code"].map((name) => ({ name, key: name.toLowerCase() }));
const lists: Record<string, App[]> = {
  win: devApps(false),
  mac: devApps(true),
  odd: [...devApps(true), ...more, { name: "Caf\u00e9 Notes", key: "cafe\u0301 notes" }, { name: "\u5fae\u4fe1", key: "wechat" }, { name: "\ud55c\uae00 2022", key: "hwp" }, { name: "\uff26\uff4f\uff58 Reader", key: "fox-reader" }, { name: "WhatsApp", key: "whatsapp.root" }, { name: "\u00c9tude & Co.", key: "etude_co" }],
  none: [],
};
const typed = [
  "", " ", "googl ehcorme", "Google Chrome", "googlechrome", "google-chrome", "chrome", "chorme", "crome", "goolge chr", "GOOGLE C", "discrod", "dsicord", "spotfiy", "whatsap", "visual studo", "studoi code", "zzzz", "wq", "minecraft", "!!",
  "code", "winword", "s", "word", "cafe", "Cafe\u0301", "caf\u00e9 n", "\u5fae", "\ud55c", "fox", "etude", "co.", "dia", "arc", "goo", "goog", " google chrome ", "Chrome.exe", "chrom", "C:\\Apps\\Discord.EXE", "Google Chrome for beginners - YouTube", "Unit 3 notes - Google Docs",
  "obsidain", "micro soft", "edge", "teams", "ms", "a", "ab", "players", "media vlc", "one note", "offce", "zom workplce",
];
const find = Object.entries(lists).map(([list]) => ({
  list,
  cases: typed.map((text) => ({
    text,
    found: a.findApps(lists[list], text).map((x) => x.key),
    exact: a.exactApp(lists[list], text)?.key ?? null,
    meant: a.appMeant(lists[list], text)?.key ?? null,
  })),
}));
const words = ["", "a", "ab", "abc", "acb", "abcx", "xbc", "chrome", "chorme", "googlechrome", "googlehcorme", "googl", "studio", "visualstudiocode", "\ud83d\ude00ab", "ab\ud83d\ude00"];
const slips = words.flatMap((typed) => words.map((whole) => a.slipsTo(typed, whole)));
const allowed = Array.from({ length: 16 }, (_, n) => a.slipsAllowed(n));

const subject = (id: string, name: string, archived = false): Subject => ({ id, sectionId: null, name, color: "#3A6EA5", sort: 0, archived, points: 0, minutes7d: 0, lastStudiedAt: null, week: [0, 0, 0, 0, 0, 0, 0] });
const subjects = [subject("s1", "Econ"), subject("s2", "Latin", true)];
const rule = (id: string, kind: Rule["kind"], matchOn: Rule["matchOn"], pattern: string, label: string, sort: number, more: Partial<Rule> = {}): Rule => ({ id, kind, matchOn, pattern, label, subjectId: null, enabled: true, flag: null, sort, ...more });
const discord = rule("r4", "block", "app", "discord", "Discord", 3);
const sets: Record<string, Rule[]> = {
  plain: [
    rule("r1", "allow", "title", "- Google Docs", "Google Docs", 0),
    rule("r3", "block", "title", "- YouTube", "YouTube", 2, { flag: "mapped" }),
    discord,
    rule("r5", "map", "title", "Econ|macro", "Econ", 4, { subjectId: "s1" }),
  ],
  off: [{ ...discord, enabled: false }],
  manual: [{ ...discord, kind: "allow", flag: "manual" }],
  order: [rule("b", "allow", "app", "disc", "Second", 1, { flag: "manual" }), rule("a", "block", "app", "cord", "First", 1, { enabled: false }), rule("c", "map", "app", "discord", "Map", 0, { subjectId: "s1" })],
  allow: [rule("n", "allow", "app", "notion", "Notion", 0), rule("o", "map", "app", "obsidian", "Obs", 1, { subjectId: "s1" })],
};
const browsers = ["chrome", "firefox", "google chrome", "msedge", "safari"];
const tried: unknown[] = [];
for (const list of ["win", "mac", "none"]) {
  for (const set of Object.keys(sets)) {
    for (const text of ["", "  ", "googl ehcorme", "zzzz", "Google Chrome", "Notion", "Discord", "discord canary", "googl", "Discord.exe", "obsidian", "firefox"]) {
      for (const manual of [true, false]) {
        const titles: Titles = manual ? "on" : text === "Google Chrome" ? "lost" : "off";
        const t = a.tryApp(text, undefined, lists[list], browsers, sets[set], subjects, manual, titles);
        tried.push({ list, set, text, manual, titles, picked: null, said: t ? [t.state, t.verdict, t.detail, String(t.ruled), t.meant?.key ?? "", t.more ?? ""].join("|") : "" });
      }
    }
  }
}
const picked = { name: "Google Chrome", key: "discord" };
const p = a.tryApp("Google Chrome", picked, lists.win, browsers, sets.plain, subjects, true, "on")!;
tried.push({ list: "win", set: "plain", text: "Google Chrome", manual: true, titles: "on", picked, said: [p.state, p.verdict, p.detail, String(p.ruled), p.meant?.key ?? "", p.more ?? ""].join("|") });

const patterns = ["", "a", "a|b c ", "a|", "disc", "Steam | disc", "Discord|slack|di", `${"x".repeat(75)}|`, `${"x".repeat(72)}|`, "a | discrod|discord", "Google Chrome|Discord", "Google Chrome", "disc|discrod|zzzz", "steam|steamwebhelper", "discrod", "dia", "arc", "code", "Dia", " steam | DIA ", "dia|obsidian", "whatsapp", "obs", "discord", "Visual Studio Code", "dia|arc|code|word", "e", "Word|Word"];
const pattern = patterns.map((text) => ({
  text,
  last: a.lastWord(text),
  put: a.putWord(text, "discord") ?? null,
  swap: a.swapWord(text, "discrod", "discord"),
  lists: ["win", "mac", "odd", "none"].map((list) => {
    const s = a.settleWords(text, lists[list]);
    const had = a.settleWords(text, lists[list], ["Steam", "SteamWebHelper"]);
    const also = a.alsoMatched(text, lists[list]);
    return { list, settled: s.pattern, unknown: s.unknown ? `${s.unknown.word}>${s.unknown.meant?.key ?? ""}` : "", had: `${had.pattern}>${had.unknown?.word ?? ""}`, also: also.map((x) => x.key), said: a.alsoText(also) };
  }),
}));
const many = ["Word", "Pages", "Mail", "Notes", "Books", "Maps"].map((name) => ({ name, key: name.toLowerCase() }));
const named = [0, 1, 2, 3, 4, 5, 6].map((n) => a.alsoText(many.slice(0, n)));

mkdirSync("pkg/rules/vectors", { recursive: true });
const out = JSON.stringify({ lists, typed: find, words, slips, allowed, browserNote: a.BROWSER_NOTE, sets, subjects, browsers, tried, pattern, named, many });
writeFileSync("pkg/rules/vectors/apps.json", out);
console.log(out.length);
