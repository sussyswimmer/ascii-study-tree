// Writes pkg/rules/vectors/names.json: names, colours, pigments, ids, seeds and the tree's order as the TypeScript rules give them.
// Run in blood/: node tools/vectors/names.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { cleanColor, cleanName, inTreeOrder, pickColor, seedFrom, uuidv7, uuidv7Time } from "../../../src/state/garden-rules.ts";
import { PIGMENTS } from "../../../src/theme.ts";

let seed = 0x1234abcd;
const rand = (): number => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32;
};
const int = (n: number): number => Math.floor(rand() * n);
const pick = <T>(list: readonly T[]): T => list[int(list.length)];

// Every kind of character the name rules tell apart, and its neighbours.
const edges = [0, 8, 9, 10, 13, 14, 31, 32, 33, 65, 126, 127, 133, 134, 159, 160, 161, 172, 173, 174, 0x34f, 0x350, 0x61c, 0x115f, 0x1160, 0x1161, 0x1680, 0x17b4, 0x17b5, 0x17b6, 0x180a, 0x180b, 0x180f, 0x1810, 0x1fff, 0x2000, 0x200a, 0x200b, 0x200f, 0x2010, 0x2027, 0x2028, 0x2029, 0x202a, 0x202e, 0x202f, 0x2030, 0x205f, 0x2060, 0x206f, 0x2070, 0x3000, 0x3001, 0x3164, 0x4e2d, 0xfdff, 0xfe00, 0xfe0f, 0xfe10, 0xfeff, 0xffa0, 0x1f33f];

const attempt = (f: () => string): { ok: string; error: string } => {
  try {
    return { ok: f(), error: "" };
  } catch (e) {
    return { ok: "", error: (e as Error).message };
  }
};
const texts: string[] = ["", "   ", "  Econ  ", "x".repeat(40), "x".repeat(41), "中".repeat(40), "中".repeat(41), "🌿".repeat(40), "é".repeat(20), "e" + "́".repeat(39), "e" + "́".repeat(40), " " + "a".repeat(40) + " ", "a‍b", "Toán học"];
for (const c of edges) {
  const ch = String.fromCodePoint(c);
  texts.push(ch, `${ch}Econ`, `Econ${ch}`, `a${ch}b`, ` ${ch} `);
}
const names = texts.map((raw) => ({ raw, ...attempt(() => cleanName(raw)) }));

const colors = [" #a63a2b ", "#A63A2B", "#09afAF", "red", "#12345g", "#1234567", "#12345", "A63A2B", "", "　#000000\n", "#-12345", "#ff ff0", "1234567"].map((raw) => ({ raw, ...attempt(() => cleanColor(raw)) }));

const spellings = [...PIGMENTS, ...PIGMENTS.map((p) => p.toLowerCase()), "#123456"];
const picks = Array.from({ length: 80 }, (_, i) => {
  const used = Array.from({ length: i < 2 ? i * 8 : int(20) }, () => pick(spellings));
  return { used, color: pickColor(used) };
});

const times = [0, 1, 255, 256, 2 ** 32 - 1, 2 ** 32, Date.UTC(2026, 11, 21, 9, 30), 2 ** 47 + 12345, -5];
const ids = times.flatMap((ms) =>
  [0, 1, 2].map((k) => {
    const random = Array.from({ length: 10 }, () => (k === 0 ? 0 : k === 1 ? 255 : int(256)));
    const id = uuidv7(ms, new Uint8Array(random));
    return { ms, random, id, time: uuidv7Time(id) };
  }),
);

const seeds = Array.from({ length: 20 }, (_, i) => {
  const random = Array.from({ length: 4 }, () => (i === 0 ? 0 : i === 1 ? 255 : int(256)));
  return { random, seed: seedFrom(new Uint8Array(random)) };
});

const orders = Array.from({ length: 60 }, () => {
  const sections = Array.from({ length: int(5) }, (_, i) => ({ id: `s${i}`, sort: int(3) }));
  const subjects = Array.from({ length: int(10) }, (_, i) => ({ id: `u${i}`, sectionId: rand() < 0.25 ? null : `s${int(6)}`, sort: int(4) }));
  return {
    sections,
    subjects: subjects.map((s) => ({ id: s.id, section_id: s.sectionId, sort: s.sort })),
    order: inTreeOrder(sections, subjects).map((s) => s.id),
  };
});

mkdirSync("pkg/rules/vectors", { recursive: true });
writeFileSync("pkg/rules/vectors/names.json", `${JSON.stringify({ names, colors, picks, ids, seeds, orders })}\n`);
