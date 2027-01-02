// Writes pkg/rules/vectors/plants.json: what the TypeScript planting rules give over seeded gardens, in zones whose weeks turn at different moments.
// Run in blood/: node tools/vectors/rules_plants.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { type Day, dayFromNumber } from "../../../src/state/garden-rules.ts";
import { backfillOrder, choosePlant, type PlantLike, SPECIES_CATALOG, unlockOrder } from "../../../src/state/plant-rules.ts";

let seed = 0x6c078965;
const rand = (): number => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32;
};
const int = (n: number): number => Math.floor(rand() * n);
const pick = <T>(list: readonly T[]): T => list[int(list.length)];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T = Date.UTC(2027, 2, 1);
const offsets = [0, -18000, 34200, 49500];
const local = (offset: number) => (ms: number): Day => dayFromNumber(Math.floor((ms + offset * 1000) / DAY));

const gardens = Array.from({ length: 260 }, (_, g) => {
  const offset = pick(offsets);
  const plantedAt = T + int(21 * 48) * (HOUR / 2);
  const plants: PlantLike[] = Array.from({ length: int(9) }, () => {
    const s = rand() < 0.6 ? pick(SPECIES_CATALOG.species.filter((x) => x.rarity === "epic")) : pick(SPECIES_CATALOG.species);
    return { species: s.id, rarity: s.rarity, plantedAt: plantedAt + int(20 * 48) * (HOUR / 2) - 10 * DAY, deletedAt: rand() < 0.15 ? 5 : null };
  });
  const input = {
    sessionId: `plant-${g}`,
    longestRunS: pick([600, 1499, 1500, 3599, 3600, 5399, 5400, 7200]),
    plantedAt,
    plants,
    legendaries: rand() < 0.8,
    bestStreak: pick([0, 0, 29, 30, 45]),
    totalS: pick([0, 0, 359_999, 360_000, 900_000]),
    luck: pick([1, 1, 2, 3, 4]),
  };
  const got = choosePlant({ ...input, localDate: local(offset) });
  return {
    offset,
    ...input,
    plants: plants.map((p) => ({ species: p.species, rarity: p.rarity, planted_at: p.plantedAt, deleted_at: p.deletedAt })),
    species: got.species,
    rarity: got.rarity,
    slot: got.slot,
  };
});

const names = ["bench", "cat", "daisy", "lantern-2", "lantern-10", "snail", "a", "b"];
const unlocks = Array.from({ length: 12 }, () => {
  const rows = Array.from({ length: int(8) }, () => ({ kind: pick(["species", "animal", "decor"]), ref: pick(names), at: int(3) }));
  return { rows, sorted: unlockOrder(rows) };
});
const backfills = Array.from({ length: 12 }, () => {
  const rows = Array.from({ length: int(8) }, (_, i) => ({ id: `${pick(["a", "b", "ab", "B"])}${i}`, endedAt: int(3) }));
  return { rows: rows.map((r) => ({ id: r.id, ended_at: r.endedAt })), sorted: backfillOrder(rows).map((r) => r.id) };
});

mkdirSync("pkg/rules/vectors", { recursive: true });
writeFileSync("pkg/rules/vectors/plants.json", `${JSON.stringify({ gardens, unlocks, backfills })}\n`);
