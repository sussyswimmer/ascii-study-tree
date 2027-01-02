// Writes pkg/rules/vectors/shell.json: what the shell's rules of src/ui/shell-rules.ts give for seeded inputs, which rules.shell*'s tests read back.
// Run from blood/: node tools/vectors/shell.ts

import { mkdirSync, writeFileSync } from "node:fs";
import {
  barCells, clockText, dayWords, dayText, fitCells, hmText, intentStep, CLOSED, keywordPattern, matchRank, meterCells, minutesText, parseGoal, parseIdle,
  patternWords, queueAnimals, queueDecor, queueNote, shortName, spanText, stepGoal, stepIdle, stepMark, timeTicks, uiColor, badgeInk, badgeContrast, contrast,
  idleText, idleField,
} from "../../../src/ui/shell-rules.ts";

let state = 20261221;
const rand = (n: number): number => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return Math.floor((state / 4294967296) * n);
};
const pick = <T>(list: readonly T[]): T => list[rand(list.length)];

const PARTS = [
  "a", "B", "c", "Math", "math", "AA", "of", "The", "  ", " ", " ", "-", "!", "(", ")", "/", ".", "2", "9", "\u00e9", "E\u0301", "e\u0301", "\u00c9", "o\u0308", "A\u030a",
  "\u00df", "\u0130", "\u03a3", "\u039f\u0394\u039f\u03a3", "\u03c2", "\u0414\u043e\u043c", "\u65e5\u672c", "\u8a9e", "\u306e", "\u30ab\u3099", "\u30ac", "\uff76\uff9e",
  "\uff2d\uff41\uff54\uff48", "\uff11", "\ufb01n", "\u00bd", "\u00b2", "\u2163", "\u2460", "\u3000", "\u00a0", "\u0645\u0631\u062d\u0628\u0627", "\u0939\u093f\u0928\u094d\u0926\u0940",
  "\u0e44\u0e17\u0e22", "\u05e9\u05dc\u05d5\u05dd", "\ud55c\uae00", "\u1100\u1161\u11a8", "Ti\u1ebfng Vi\u1ec7t", "e\u0302\u0301", "a\u0323\u0302", "q\u0307\u0323", "_", "'", "&", "+",
];
const name = (): string => Array.from({ length: 1 + rand(5) }, () => pick(PARTS)).join("");

const names: { name: string; short: string }[] = [];
const ranks: { name: string; query: string; rank: number }[] = [];
for (let i = 0; i < 135; i++) {
  const n = name();
  names.push({ name: n, short: shortName(n) });
  const q = rand(2) ? n.slice(rand(n.length + 1)).slice(0, 1 + rand(6)) : name();
  ranks.push({ name: n, query: q, rank: matchRank(n, q) });
}

const times: { s: number; clock: string; minutes: string; hm: string; idle: string }[] = [];
for (const s of [0, 1, 59, 60, 61, 599, 600, 3599, 3600, 3661, 5400, 36000, 86399, 90061, -7, ...Array.from({ length: 30 }, () => rand(200000))]) times.push({ s, clock: clockText(s), minutes: minutesText(s), hm: hmText(s), idle: `${idleText(s)}|${idleField(s)}` });

const TYPED = ["", "0", "1", "9", "12", "30", "45", "60", "75", "90", "1440", "9999", "99999", ":", "h", "m", "s", " ", "  ", "min", "mins", "minutes", "minute", "sec", "secs", "second", "seconds", "rest", "day", "off", "H", "M", "S", "-", ".", "\t", "\u00a0", ":30", ":05", "2:", "x"];
const typed: { text: string; goal: string; idle: string }[] = [];
for (let i = 0; i < 250; i++) {
  const t = Array.from({ length: 1 + rand(4) }, () => pick(TYPED)).join("");
  const g = parseGoal(t);
  const s = parseIdle(t);
  typed.push({ text: t, goal: `${"minutes" in g ? g.minutes : g.error}`, idle: `${"seconds" in s ? s.seconds : s.error}` });
}

const steps: { m: number; up: number; down: number; idleUp: number; idleDown: number }[] = [];
for (let i = 0; i < 200; i++) {
  const m = rand(2200) - 200;
  steps.push({ m, up: stepGoal(m, 1), down: stepGoal(m, -1), idleUp: stepIdle(m, 1) ?? -1, idleDown: stepIdle(m, -1) ?? -1 });
}

const hex = (): string => `#${Array.from({ length: 3 }, () => rand(256).toString(16).padStart(2, "0")).join("")}`;
const colours: { hex: string; ui: string; ink: string; badge: number; ground: number }[] = [];
for (const c of ["#A63A2B", "#2F4A8A", "#1F6B52", "#855510", "#7A3B73", "#1E6478", "#56682A", "#A83660", "#000000", "#ffffff", "#0000FF", "#00007f", "red", "#fff", "#12345g", ...Array.from({ length: 80 }, hex), ...Array.from({ length: 60 }, () => `#0000${rand(256).toString(16).padStart(2, "0")}`)]) {
  colours.push({ hex: c, ui: uiColor(c), ink: badgeInk(c), badge: badgeContrast(c, badgeInk(c)), ground: /^#[0-9a-fA-F]{6}$/.test(c) ? contrast(c, "#0e0d0b") : -1 });
}

const dayAt = (i: number): string => new Date(Date.UTC(2020, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const spans: { from: string; to: string; span: string; words: string; day: string }[] = [];
for (let i = 0; i < 120; i++) {
  const a = rand(4000);
  const b = a + rand(pick([3, 20, 60, 800]));
  spans.push({ from: dayAt(a), to: dayAt(b), span: spanText(dayAt(a), dayAt(b)), words: dayWords(dayAt(a)), day: dayText(dayAt(b)) });
}
const ticks: { unit: "day" | "week"; first: string; n: number; out: string }[] = [];
for (const n of [1, 3, 10, 11, 12, 31, 60, 61, 92, 200, 208, 209, 300]) {
  for (const unit of ["day", "week"] as const) {
    const a = rand(3000);
    const step = unit === "day" ? 1 : 7;
    const points = Array.from({ length: n }, (_, i) => ({ from: dayAt(a + step * i), to: dayAt(a + step * i + step - 1) }));
    ticks.push({ unit, first: dayAt(a), n, out: timeTicks(points, unit).map((t) => t ?? "").join(",") });
  }
}

const WORDS = ["", " ", "a", "A", "Econ", "ECON ", "macro", "Paper 1", "paper 1", "\u00c9", "\u00e9", "\u039f\u0394\u039f\u03a3", "\u03bf\u03b4\u03bf\u03c2", "|", ",", "\n", "\r", "\t", "\u0130", "i\u0307"];
const words: { text: string; known: string; pattern: string; split: string[] }[] = [];
for (let i = 0; i < 200; i++) {
  const text = Array.from({ length: rand(7) }, () => pick(WORDS)).join("");
  const known = Array.from({ length: rand(3) }, () => pick(WORDS));
  words.push({ text, known: known.join("\u0001"), pattern: keywordPattern(text, known), split: patternWords(text) });
}

const bars: { f: number; i: number; d: number; n: number; cells: number[] }[] = [];
for (let i = 0; i < 200; i++) {
  const size = pick([2, 10, 100, 5000]);
  const [f, d, x, n] = [rand(size), rand(3) ? rand(size) : 0, rand(3) ? rand(size) : 0, rand(22)];
  bars.push({ f, i: d, d: x, n, cells: barCells(f, d, x, n) });
}
const fits: { room: number; cell: number; out: number }[] = [];
for (let i = 0; i < 100; i++) {
  const [room, cell] = [rand(4000) / 10 - 10, rand(5) ? pick([6, 6.6, 7.2, 8, 0.1, 13]) : 0];
  fits.push({ room, cell, out: fitCells(room, cell, 8, 20) });
}
const meters: { f: number; g: number; met: boolean; n: number; out: number }[] = [];
for (let i = 0; i < 100; i++) {
  const [f, g, met, n] = [rand(9000) - 100, rand(5) ? rand(7200) : 0, rand(6) ? 0 : 1, rand(12)];
  meters.push({ f, g, met: met === 1, n, out: meterCells({ focusedS: f, goalS: g, streakDay: met === 1 }, n) });
}

const marks: { layout: string; picked: number; n: number; key: string; out: number }[] = [];
for (let i = 0; i < 135; i++) {
  const layout = pick(["row", "weeks", "hours"] as const);
  const n = rand(5) ? 1 + rand(200) : 0;
  const picked = rand(5) ? rand(220) : -1;
  const key = pick(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Tab"]);
  marks.push({ layout, picked, n, key, out: stepMark(layout, picked < 0 ? undefined : picked, n, key) ?? -99 });
}

// Hover intent: each history is its events as [kind, t, x, y or held], and the state after each one.
const intents: { events: number[][]; states: string[] }[] = [];
const phases = ["closed", "arming", "open", "closing"];
for (let h = 0; h < 20; h++) {
  let s = CLOSED;
  let t = 0;
  const events: number[][] = [];
  const states: string[] = [];
  for (let i = 0; i < 30; i++) {
    t += pick([1, 5, 20, 100, 119, 120, 121, 299, 300, 500]);
    const kind = rand(9);
    const x = pick([2, 5, 7, 12, 30, 60]);
    const y = pick([100, 102, 106, 140]);
    const held = rand(2);
    const e = [
      { type: "enter", t, x, y }, { type: "move", t, x, y }, { type: "leave", t }, { type: "press", t }, { type: "lift", t }, { type: "open", t }, { type: "close", t }, { type: "release", t },
      { type: "time", t, held: held === 1 },
    ][kind] as Parameters<typeof intentStep>[1];
    events.push(kind < 2 ? [kind, t, x, y] : [kind, t, held, 0]);
    s = intentStep(s, e);
    states.push(`${phases.indexOf(s.phase)} ${s.since} ${+s.inside} ${s.x} ${s.y} ${s.at} ${+!!s.still} ${+!!s.pressed}`);
  }
  intents.push({ events, states });
}

// Note queues: each history is its additions, and the queue after each one as "n text" lines.
const ANIMALS = ["snail", "butterfly", "rabbit", "bird", "cat", "fox", "owl", "late-1"];
const DECOR = ["bench", "lantern", "lantern-2", "lantern-3", "fence", "pond", "birdbath", "beehive", "not_known"];
const notes: { ops: { kind: number; text: string; ids: string[]; shift: number }[]; states: string[] }[] = [];
for (let h = 0; h < 22; h++) {
  let q: ReturnType<typeof queueNote> = [];
  let n = 0;
  const ops: { kind: number; text: string; ids: string[]; shift: number }[] = [];
  const states: string[] = [];
  for (let i = 0; i < 14; i++) {
    const kind = rand(5);
    const shift = q.length > 0 && rand(5) === 0 ? 1 : 0;
    if (shift) q = q.slice(1);
    n++;
    const text = pick(["Goal met for today.", "Planted a clover.", "Planted a daisy.", "The gold hare has gone.", "A gold hare has come."]);
    const ids = kind === 3 ? Array.from({ length: rand(3) }, () => pick(ANIMALS)) : kind === 4 ? Array.from({ length: rand(3) }, () => pick(DECOR)) : [];
    const once = [...new Set(ids)];
    if (kind === 0) q = queueNote(q, text, n);
    else if (kind === 1) q = queueNote(q, text, n, { first: true });
    else if (kind === 2) q = queueNote(q, text, n, { visit: true });
    else if (kind === 3) q = queueAnimals(q, once, n);
    else q = queueDecor(q, once, n);
    ops.push({ kind, text, ids: once, shift });
    states.push(q.map((x) => `${x.n} ${x.text}`).join("\n"));
  }
  notes.push({ ops, states });
}

mkdirSync("pkg/rules/vectors", { recursive: true });
const out = JSON.stringify({ names, ranks, times, typed, steps, colours, spans, ticks, words, bars, fits, meters, marks, intents, notes });
writeFileSync("pkg/rules/vectors/shell.json", `${out}\n`);
console.log(out.length, "bytes");
