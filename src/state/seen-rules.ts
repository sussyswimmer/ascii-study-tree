// What changed while the garden was out of sight (spec 2.11 "What's new card"), worked out from rows by the Rust half's rules (src-tauri seen.rs, whose
// notes say them in full). Pure.

import { type Day, type DayRow, dayFromNumber, dayNumber, goalSecondsOn, streakOf, unrowedDays } from "./garden-rules.ts";
import { decorRank, type Rarity, RARITIES } from "./plant-rules.ts";
import type { WhatsNew } from "./types.ts";

/** The `events` type of the one row that says when the garden was last seen. */
export const SEEN = "seen";
/** How long it must have been out of sight: 4 hours. */
export const AWAY_MS = 4 * 3_600_000;

/** What the garden had when it was last seen: that row's payload. */
export interface Had {
  /** Every subject's points, by id. */
  points: Record<string, number>;
  /** Every plant ever planted. */
  plants: number;
  /** Sessions in the inbox. */
  inbox: number;
}

/** A payload read back, or null when it is not one (then the garden counts as never seen). */
export function hadFrom(payload: string | null): Had | null {
  let had: Partial<Had> | null;
  try {
    had = JSON.parse(payload ?? "") as Partial<Had> | null;
  } catch {
    return null;
  }
  const count = (n: unknown): boolean => typeof n === "number" && Number.isInteger(n);
  if (!had || typeof had !== "object" || !count(had.plants) || !count(had.inbox)) return null;
  const points = had.points;
  if (!points || typeof points !== "object" || Array.isArray(points) || !Object.values(points).every(count)) return null;
  return had as Had;
}

export interface SeenRows {
  since: number;
  had: Had;
  now: number;
  localDate: (ms: number) => Day;
  /** Not deleted, archived ones included. */
  subjects: readonly { id: string; name: string; color: string; points: number }[];
  /** Every plant, removed ones included. */
  plants: readonly { species: string; rarity: string; slot: number; deletedAt: number | null }[];
  unlocks: readonly { kind: string; ref: string; at: number }[];
  daily: readonly DayRow[];
  goals: readonly number[];
  inbox: number;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function whatsNew(rows: SeenRows): WhatsNew | null {
  const { since, had, now, inbox } = rows;
  if (now - since < AWAY_MS) return null;
  const firsts = new Map<string, number>();
  for (const p of rows.plants) firsts.set(p.species, Math.min(p.slot, firsts.get(p.species) ?? Infinity));
  const plants = rows.plants
    .filter((p) => p.deletedAt === null && p.slot >= had.plants && (RARITIES as readonly string[]).includes(p.rarity))
    .map((p) => ({ slot: p.slot, plant: { species: p.species, rarity: p.rarity as Rarity, isNew: firsts.get(p.species) === p.slot } }))
    .sort((a, b) => Number(b.plant.isNew) - Number(a.plant.isNew) || a.slot - b.slot)
    .map((p) => p.plant);
  const branches = [...rows.subjects]
    .sort((a, b) => byText(a.id, b.id))
    .map((s) => ({ subjectId: s.id, name: s.name, color: s.color, from: Object.prototype.hasOwnProperty.call(had.points, s.id) ? had.points[s.id] : 0, to: s.points }))
    .filter((b) => b.to > b.from)
    .sort((a, b) => b.to - b.from - (a.to - a.from));
  const animals = rows.unlocks
    .filter((u) => u.kind === "animal" && u.at > since)
    .sort((a, b) => a.at - b.at || byText(a.ref, b.ref))
    .map((u) => u.ref);
  // Several earned at one time in the order of their hours.
  const decor = rows.unlocks
    .filter((u) => u.kind === "decor" && u.at > since)
    .sort((a, b) => a.at - b.at || decorRank(a.ref) - decorRank(b.ref) || byText(a.ref, b.ref))
    .map((u) => u.ref);
  const { freezesUsed, streakEnded } = streakSince(rows);
  if (plants.length + branches.length + animals.length + decor.length + freezesUsed === 0 && streakEnded === null && inbox <= had.inbox) return null;
  return { since, plants, branches, animals, decor, freezesUsed, streakEnded, inbox };
}

/** The freezes used, and the longest streak that ended, on the local days from `since`'s up to yesterday. */
function streakSince({ since, now, localDate, daily, goals }: SeenRows): { freezesUsed: number; streakEnded: number | null } {
  const [from, today] = [localDate(since), localDate(now)];
  // As reading the garden would leave the days.
  const days = new Map<Day, DayRow>(daily.map((d) => [d.date, d]));
  for (const date of unrowedDays(today, daily)) days.set(date, { date, focusedS: 0, goalS: goalSecondsOn(date, goals), streakDay: false, freezeUsed: false });
  for (const date of streakOf(today, [...days.values()], goals).freezes) {
    const row = days.get(date);
    if (row) days.set(date, { ...row, freezeUsed: true });
  }
  const all = [...days.values()];
  const freezesUsed = all.filter((d) => d.freezeUsed && d.date >= from && d.date < today).length;
  // A streak that stood on one day and not the next, the next day's own study aside, ended on the first of them.
  let ended: number | null = null;
  let stood = streakOf(from, all, goals).current;
  for (let n = dayNumber(from) + 1; n <= dayNumber(today); n++) {
    const day = dayFromNumber(n);
    const then = streakOf(day, all, goals).current;
    if (stood > 0 && then - (days.get(day)?.streakDay ? 1 : 0) === 0) ended = Math.max(ended ?? 0, stood);
    stood = then;
  }
  return { freezesUsed, streakEnded: ended };
}
