// The P4 rules that the frontend shares with the Rust half (src-tauri): which plant a planted session plants, the epic cap, the legendaries milestones
// owe, slots, and which animals and decorations the total hours unlock (spec 2.3 "How P4 plants", 2.4 "How P4 unlocks animals", 2.5 "How P7b builds
// decorations"). Pure: no I/O, no clock, no randomness of its own. The tables are the committed catalogues (assets/catalog/species.json, animals.json and
// decorations.json), read here and by the Rust half; neither hard-codes them. Checked by `npm run check:store` (scripts/check-store.ts), against vectors shared with the Rust half (scripts/fixtures/p4-vectors.json).
//
// The roll, in exact integer arithmetic so both halves agree to the bit:
// - h = FNV-1a 32 over the session id's UTF-8 bytes; u1 = hash32(h, 1), u2 = hash32(h, 2), with world.ts's hash32.
// - The odds row is the last whose minRunS is at most the session's longest unbroken run in seconds.
// - The rarity is the first of common, uncommon, rare, epic whose cumulative percent c has u1 * 100 < c * 2^32.
// - An epic with 2 live epics already planted in its local week (Monday to Sunday, by the local date of planted_at) becomes a rare.
// - The species is the first of that rarity's, in catalogue order, whose cumulative weight c has u2 * W < c * 2^32 (W the rarity's total weight).
// - A legendary owed (a milestone reached whose species has never been planted) takes the place of the roll, the first owed in milestone order.
// - Luck L (spec 2.15, 1 with no visitor here) multiplies the rare and epic percents, and the weight of a species not found yet. A cut is then a share of
//   the new total instead of 100. L = 1 gives the plain roll to the bit, and more luck never gives a lower rarity.

import speciesFile from "../../assets/catalog/species.json" with { type: "json" };
import animalsFile from "../../assets/catalog/animals.json" with { type: "json" };
import decorationsFile from "../../assets/catalog/decorations.json" with { type: "json" };
import { hash32 } from "../world/world.ts";
import { type Day, mondayOf } from "./garden-rules.ts";

export type Rarity = "common" | "uncommon" | "rare" | "epic" | "legendary";
/** The rarities a roll can give, in the order the odds lay them out. Legendaries come only from milestones. */
export type RolledRarity = Exclude<Rarity, "legendary">;
export const RARITIES: readonly Rarity[] = ["common", "uncommon", "rare", "epic", "legendary"];

export interface SpeciesEntry {
  id: string;
  name: string;
  rarity: Rarity;
  /** Its weight among its rarity's species: a whole number above 0. */
  weight: number;
}
export interface OddsRow {
  /** The row holds from this longest run, in seconds. */
  minRunS: number;
  /** Percent for common, uncommon, rare, epic (oddsOrder): whole numbers adding to 100. */
  percent: number[];
}
export interface Milestone {
  kind: "streak" | "hours";
  /** Days of best streak, or total hours. */
  at: number;
  species: string;
}
export interface SpeciesCatalog {
  version: number;
  species: SpeciesEntry[];
  odds: OddsRow[];
  oddsOrder: RolledRarity[];
  epicPerWeek: number;
  milestones: Milestone[];
}
export interface AnimalEntry {
  id: string;
  name: string;
  hours: number;
  night?: boolean;
  perches?: boolean;
}
export interface AnimalCatalog {
  version: number;
  maxDefault: number;
  maxLimit: number;
  animals: AnimalEntry[];
}
/** A decoration (spec 2.5): what stands in the garden once the total hours reach its mark. Several may share a name (the lanterns). */
export interface DecorEntry {
  id: string;
  name: string;
  hours: number;
}
export interface DecorCatalog {
  version: number;
  /** In the order they are earned. */
  decorations: DecorEntry[];
}

/** The committed catalogues, as the app and the Rust half read them. */
export const SPECIES_CATALOG = speciesFile as SpeciesCatalog;
export const ANIMAL_CATALOG = animalsFile as AnimalCatalog;
export const DECOR_CATALOG = decorationsFile as DecorCatalog;

// ---- the hash ----

/** FNV-1a 32 over the UTF-8 bytes of `text` (offset 0x811c9dc5, prime 0x01000193), as a uint32. */
export function fnv1a32(text: string): number {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** A session's two draws: u1 for the rarity, u2 for the species, each a uint32. */
export interface Draws {
  h: number;
  u1: number;
  u2: number;
}

/** The draws seeded by a session id. */
export function drawsFor(sessionId: string): Draws {
  const h = fnv1a32(sessionId);
  return { h, u1: hash32(h, 1), u2: hash32(h, 2) };
}

const TWO_32 = 2 ** 32;

// ---- the roll ----

/** The odds row for a longest run: the last whose minRunS is at most `longestRunS` (the first row when none is, which the catalogue rules out). */
export function oddsRowFor(longestRunS: number, catalog: SpeciesCatalog = SPECIES_CATALOG): OddsRow {
  let row = catalog.odds[0];
  for (const r of catalog.odds) if (r.minRunS <= longestRunS) row = r;
  return row;
}

/** A row's percents as weights under `luck`: rare and epic count that many times. */
export const luckyWeights = (row: OddsRow, luck: number, catalog: SpeciesCatalog = SPECIES_CATALOG): number[] =>
  catalog.oddsOrder.map((rarity, i) => (row.percent[i] ?? 0) * (rarity === "rare" || rarity === "epic" ? luck : 1));

/**
 * The rarity u1 lands on in a row of percents: the first whose cumulative weight c has u1 * W < c * 2^32, W their total (100 with no luck). All products
 * are exact in a double.
 */
export function rarityOf(u1: number, row: OddsRow, catalog: SpeciesCatalog = SPECIES_CATALOG, luck = 1): RolledRarity {
  const weights = luckyWeights(row, luck, catalog);
  const total = weights.reduce((sum, w) => sum + w, 0);
  let c = 0;
  for (let i = 0; i < catalog.oddsOrder.length; i++) {
    c += weights[i];
    if (u1 * total < c * TWO_32) return catalog.oddsOrder[i];
  }
  // Unreachable while the percents add to 100 (check:store asserts it): the last rarity with any chance.
  for (let i = catalog.oddsOrder.length - 1; i >= 0; i--) if ((row.percent[i] ?? 0) > 0) return catalog.oddsOrder[i];
  return catalog.oddsOrder[0];
}

/** An epic becomes a rare once `epicsThisWeek` live epics are already planted in its week and that reaches the cap (2). Other rarities stay. */
export function capEpic(rarity: RolledRarity, epicsThisWeek: number, catalog: SpeciesCatalog = SPECIES_CATALOG): RolledRarity {
  return rarity === "epic" && epicsThisWeek >= catalog.epicPerWeek ? "rare" : rarity;
}

const NONE_FOUND: ReadonlySet<string> = new Set();

/**
 * The species u2 lands on among a rarity's species in catalogue order: the first whose cumulative weight c has u2 * W < c * 2^32, W their total weight.
 * Under `luck` a species not in `found` weighs that many times as much.
 */
export function speciesOf(rarity: Rarity, u2: number, catalog: SpeciesCatalog = SPECIES_CATALOG, luck = 1, found: ReadonlySet<string> = NONE_FOUND): string {
  const pool = catalog.species.filter((s) => s.rarity === rarity);
  if (pool.length === 0) throw new Error(`No species of rarity ${rarity}`);
  const weigh = (s: SpeciesEntry): number => s.weight * (found.has(s.id) ? 1 : luck);
  const total = pool.reduce((sum, s) => sum + weigh(s), 0);
  let c = 0;
  for (const s of pool) {
    c += weigh(s);
    if (u2 * total < c * TWO_32) return s.id;
  }
  return pool[pool.length - 1].id;
}

/** A plant already in the garden, as the rules read it. */
export interface PlantLike {
  species: string;
  rarity: Rarity;
  plantedAt: number;
  /** null or left out: live. */
  deletedAt?: number | null;
}

/** Live epic plants already planted in the local week (Monday to Sunday) of `plantedAt`, by the local date of each one's planted_at. */
export function epicsInWeek(plants: readonly PlantLike[], plantedAt: number, localDate: (ms: number) => Day): number {
  const week = mondayOf(localDate(plantedAt));
  return plants.filter((p) => (p.deletedAt ?? null) === null && p.rarity === "epic" && mondayOf(localDate(p.plantedAt)) === week).length;
}

/**
 * The legendaries owed, in milestone order: each milestone reached (a streak one by the best streak, an hours one by the total counted seconds, compared
 * exactly as totalS >= at * 3600) whose species has never been planted (any plant of it, deleted or not, in `plantedSpecies`).
 */
export function owedLegendaries(bestStreak: number, totalS: number, plantedSpecies: ReadonlySet<string>, catalog: SpeciesCatalog = SPECIES_CATALOG): string[] {
  return catalog.milestones
    .filter((m) => (m.kind === "streak" ? bestStreak >= m.at : totalS >= m.at * 3600))
    .filter((m) => !plantedSpecies.has(m.species))
    .map((m) => m.species);
}

/**
 * A session's roll with the epic cap, no legendaries: what the pre-P4 backfill plants, and what any planting plants when nothing is owed. `luck` is the
 * visitor's (1 with none here), and `found` the species planted before.
 */
export function rollPlant(
  sessionId: string,
  longestRunS: number,
  epicsThisWeek: number,
  catalog: SpeciesCatalog = SPECIES_CATALOG,
  luck = 1,
  found: ReadonlySet<string> = NONE_FOUND,
): { species: string; rarity: Rarity } {
  const { u1, u2 } = drawsFor(sessionId);
  const rarity = capEpic(rarityOf(u1, oddsRowFor(longestRunS, catalog), catalog, luck), epicsThisWeek, catalog);
  return { species: speciesOf(rarity, u2, catalog, luck, found), rarity };
}

/** What planting a session needs to know about it and the garden. */
export interface PlantInput {
  sessionId: string;
  /** Its longest unbroken run in seconds (until P5, a manual session's credited focused time). */
  longestRunS: number;
  /** Its ended_at. */
  plantedAt: number;
  /** Every plant the garden has ever had, deleted ones included. */
  plants: readonly PlantLike[];
  /** Whether milestones can owe a legendary: false for the pre-P4 backfill. */
  legendaries: boolean;
  /** The best streak (as P3 works it out) and the total counted seconds (the sum of daily.focused_s), for the milestones. */
  bestStreak: number;
  totalS: number;
  localDate: (ms: number) => Day;
  /** The luck of the visitor here (spec 2.15); left out, none is. */
  luck?: number;
}

/**
 * The plant a planted session plants (spec 2.3): the first legendary owed, else its roll with the epic cap and the luck there is. Its slot is the plants
 * ever had.
 */
export function choosePlant(input: PlantInput, catalog: SpeciesCatalog = SPECIES_CATALOG): { species: string; rarity: Rarity; slot: number } {
  const slot = input.plants.length;
  const found = new Set(input.plants.map((p) => p.species));
  if (input.legendaries) {
    const owed = owedLegendaries(input.bestStreak, input.totalS, found, catalog);
    if (owed.length > 0) return { species: owed[0], rarity: "legendary", slot };
  }
  return { ...rollPlant(input.sessionId, input.longestRunS, epicsInWeek(input.plants, input.plantedAt, input.localDate), catalog, input.luck ?? 1, found), slot };
}

/** A session awaiting its plant in the backfill. */
export interface BackfillSession {
  id: string;
  endedAt: number;
}

/** The order the pre-P4 backfill plants sessions in: by ended_at, ties by id (compared as strings, code unit by code unit; ids are ASCII). */
export function backfillOrder<T extends BackfillSession>(sessions: readonly T[]): T[] {
  return [...sessions].sort((a, b) => a.endedAt - b.endedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// ---- animals and decorations ----

/** The animals whose mark the total counted seconds reach (totalS >= hours * 3600) and that have no unlock yet, in catalogue order. */
export function animalsReached(totalS: number, unlocked: ReadonlySet<string>, catalog: AnimalCatalog = ANIMAL_CATALOG): string[] {
  return catalog.animals.filter((a) => totalS >= a.hours * 3600 && !unlocked.has(a.id)).map((a) => a.id);
}

/** The decorations whose mark the total counted seconds reach and that have no unlock yet, in the order they are earned. */
export function decorReached(totalS: number, unlocked: ReadonlySet<string>, catalog: DecorCatalog = DECOR_CATALOG): string[] {
  return catalog.decorations.filter((d) => totalS >= d.hours * 3600 && !unlocked.has(d.id)).map((d) => d.id);
}

/** Where a decoration stands in the order they are earned; one not in the catalogue is last. */
export function decorRank(id: string, catalog: Pick<DecorCatalog, "decorations"> = DECOR_CATALOG): number {
  const at = catalog.decorations.findIndex((d) => d.id === id);
  return at < 0 ? catalog.decorations.length : at;
}

/** The setting that holds how many animals may be on screen at once. */
export const ANIMALS_MAX_KEY = "animals.max";
/** The one message for an animals.max value that is not a whole number from 0 to 5. */
export const ANIMALS_MAX_ERROR = "The animal limit is 0 to 5.";

/**
 * An animals.max value: ASCII digits only (no sign, no space; leading zeros allowed, as a goal's), whose value is 0 to maxLimit (5). Stored as plain
 * digits ("05" as "5"). Throws ANIMALS_MAX_ERROR otherwise.
 */
export function checkAnimalsMax(value: unknown, catalog: AnimalCatalog = ANIMAL_CATALOG): number {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) throw new Error(ANIMALS_MAX_ERROR);
  const n = Number(value);
  if (!(n <= catalog.maxLimit)) throw new Error(ANIMALS_MAX_ERROR);
  return n;
}

/** The animal cap the settings hold: animals.max when it is valid, else the default (3). */
export function animalsMaxFrom(settings: Readonly<Record<string, string>>, catalog: AnimalCatalog = ANIMAL_CATALOG): number {
  const kept = Object.prototype.hasOwnProperty.call(settings, ANIMALS_MAX_KEY) ? settings[ANIMALS_MAX_KEY] : undefined;
  if (kept === undefined) return catalog.maxDefault;
  try {
    return checkAnimalsMax(kept, catalog);
  } catch {
    return catalog.maxDefault;
  }
}

/** Unlock rows in the order get_garden lists them: by `at`, then `ref` (then kind, which never decides between the catalogues' distinct ids). */
export function unlockOrder<T extends { kind: string; ref: string; at: number }>(rows: readonly T[]): T[] {
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return [...rows].sort((a, b) => a.at - b.at || cmp(a.ref, b.ref) || cmp(a.kind, b.kind));
}
