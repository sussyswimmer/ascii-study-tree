// Writes pkg/rules/vectors/seen.json: made-up gardens, when they were last seen, and what the card is told.
// Run in blood/: node tools/vectors/seen.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { type DayRow, dayFromNumber, dayNumber, localDateOf } from "../../../src/state/garden-rules.ts";
import { hash32 } from "../../../src/world/world.ts";
import { hadFrom, whatsNew } from "../../../src/state/seen-rules.ts";

process.env.TZ = "Europe/Paris";
const HOUR = 3_600_000;
const T0 = Date.UTC(2027, 2, 20, 9);

let draws = 0;
const unit = (): number => hash32(20270101, draws++) / 2 ** 32;
const below = (n: number): number => Math.floor(unit() * n);
const pick = <T>(list: readonly T[]): T => list[below(list.length)];

/** Each clock change of the zone as [from ms, offset s]. */
function spans(from: number, to: number): { from_ms: number; offset_s: number }[] {
  const offset = (ms: number): number => -new Date(ms).getTimezoneOffset() * 60;
  const out = [{ from_ms: from, offset_s: offset(from) }];
  for (let at = from; at < to; at += HOUR) if (offset(at + HOUR) !== offset(at)) out.push({ from_ms: at + HOUR, offset_s: offset(at + HOUR) });
  return out;
}

const SPECIES = [["clover", "common"], ["fern", "uncommon"], ["moonflower", "rare"], ["starbloom", "epic"], ["odd", "unheard"]] as const;
const DECOR = ["bench", "fence", "pond", "lantern-2", "lantern-10", "lantern", "unknown"];

const cases = [];
for (let i = 0; i < 84; i++) {
  const since = T0 + below(60 * 24) * HOUR;
  const now = since + (i % 10 === 0 ? below(5) * HOUR : (4 + below(20 * 24)) * HOUR);
  const quiet = i % 7 === 0;
  const subjects = ["a", "b", "c", "d"].slice(0, below(5)).map((id) => ({ id, name: `Subject ${id}`, color: "#aabbcc", points: below(60) }));
  const points: [string, number][] = subjects.filter(() => unit() < 0.7).map((s) => [s.id, quiet ? s.points : Math.max(0, s.points - below(30) + 5)]);
  if (quiet) for (const s of subjects) if (!points.some((p) => p[0] === s.id)) points.push([s.id, s.points]);
  points.push(["gone", 12]);
  const plants = Array.from({ length: below(9) }, (_, slot) => {
    const [species, rarity] = pick(SPECIES);
    return { species, rarity, slot, removed: unit() < 0.15 };
  }).sort((a, b) => hash32(i, a.slot) - hash32(i, b.slot));
  const unlocks = Array.from({ length: below(8) }, () => {
    const kind = pick(["animal", "decor", "species"]);
    return { kind, ref_id: kind === "animal" ? pick(["snail", "fox", "owl"]) : pick(DECOR), at: since + (quiet ? -1 : pick([-1, 0, 1, 2])) * HOUR };
  }).filter((u, k, all) => all.findIndex((o) => o.kind === u.kind && o.ref_id === u.ref_id) === k);
  const goals = Array.from({ length: 7 }, () => pick([0, 10, 10, 60]));
  const daily: DayRow[] = [];
  const first = dayNumber(localDateOf(since)) - below(20);
  for (let n = first; n <= dayNumber(localDateOf(now)); n++) {
    if (unit() < 0.2) continue;
    const met = unit() < 0.6;
    const goalS = pick([0, 600, 600, 600]);
    daily.push({ date: dayFromNumber(n), focusedS: met ? 600 : below(500), goalS, streakDay: met && goalS > 0, freezeUsed: !met && unit() < 0.1 });
  }
  const had = { points: Object.fromEntries(points), plants: quiet ? plants.length : below(plants.length + 1), inbox: below(3) };
  const inbox = quiet ? had.inbox : below(4);
  const told = whatsNew({
    since, had, now, localDate: localDateOf, subjects,
    plants: plants.map((p) => ({ species: p.species, rarity: p.rarity, slot: p.slot, deletedAt: p.removed ? 1 : null })),
    unlocks: unlocks.map((u) => ({ kind: u.kind, ref: u.ref_id, at: u.at })),
    daily, goals, inbox,
  });
  const words = told && [
    told.since,
    told.plants.map((p) => `${p.species} ${p.rarity} ${p.isNew}`).join(","),
    told.branches.map((b) => `${b.subjectId} ${b.name} ${b.color} ${b.from} ${b.to}`).join(","),
    told.animals.join(","),
    told.decor.join(","),
    told.freezesUsed,
    told.streakEnded ?? "none",
    told.inbox,
  ].join("|");
  cases.push({
    since, now, payload: JSON.stringify(had), subjects, plants, unlocks,
    daily: daily.map((d) => ({ date: d.date, focused_s: d.focusedS, goal_s: d.goalS, streak_day: d.streakDay, freeze_used: d.freezeUsed })),
    goals, inbox, told: words,
  });
}

const PAYLOADS = [null, "", "null", "7", "[]", "not json", "{}", '{"points":{},"plants":0,"inbox":0}', '{"points":{"a":3},"plants":2,"inbox":1,"more":true}', '{"points":{"a":1.5},"plants":0,"inbox":0}',
  '{"points":{"a":"3"},"plants":0,"inbox":0}', '{"points":[],"plants":0,"inbox":0}', '{"points":null,"plants":0,"inbox":0}', '{"plants":0,"inbox":0}', '{"points":{},"inbox":0}', '{"points":{},"plants":0}', '{"points":{},"plants":"0","inbox":0}'];

mkdirSync("pkg/rules/vectors", { recursive: true });
const text = JSON.stringify({ zone: spans(Date.UTC(2026, 11, 1), Date.UTC(2027, 11, 1)), cases, payloads: PAYLOADS.map((text) => ({ text, good: hadFrom(text) !== null })) });
writeFileSync("pkg/rules/vectors/seen.json", text);
console.log(text.length, cases.filter((c) => c.told !== null).length, cases.filter((c) => c.told && !/\|none\|/.test(c.told)).length);
