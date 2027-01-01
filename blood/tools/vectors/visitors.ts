// Writes pkg/rules/vectors/visitors.json: who the TypeScript rules bring over seeded histories of runs and plants, and who is here at moments across them.
// Run in blood/: node tools/vectors/visitors.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { stretchMs, type StretchRun, visitAt, walkRuns } from "../../../src/state/visitor-rules.ts";

let seed = 0x7f4a7c15;
const rand = (): number => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32;
};
const int = (n: number): number => Math.floor(rand() * n);
const pick = <T>(list: readonly T[]): T => list[int(list.length)];

const MIN = 60_000;
const histories = Array.from({ length: 100 }, () => {
  let t = int(100) * MIN;
  const runs: StretchRun[] = Array.from({ length: 1 + int(9) }, () => {
    t += pick([0, MIN / 2, MIN, MIN + 1, 2 * MIN, 10 * MIN, 10 * MIN + 1, int(30) * MIN]);
    const startedAt = t;
    t += pick([0, 5 * MIN, 30 * MIN, 59 * MIN, 61 * MIN, 120 * MIN, int(200) * MIN + int(MIN)]);
    return { startedAt, endedAt: t, endedBy: pick(["stop", "stop", "idle", "distract", "sleep", null]), adds: rand() < 0.85 };
  });
  const walked = walkRuns(runs);
  const plants = Array.from({ length: int(6) }, () => ({
    rarity: pick(["common", "uncommon", "rare", "epic", "legendary"] as const),
    plantedAt: walked.arrivals.length ? pick(walked.arrivals).at + pick([-1, 0, 1, int(900) * MIN]) : int(2000) * MIN,
  }));
  const moments = [t, t + MIN, t + MIN + 1, t + 10 * MIN, t + 10 * MIN + 1, int(3000) * MIN];
  for (const a of walked.arrivals) moments.push(a.at - 1, a.at, a.at + 24 * 60 * MIN - 1, a.at + 24 * 60 * MIN);
  return {
    runs: runs.map((r) => ({ started_at: r.startedAt, ended_at: r.endedAt, by: r.endedBy, adds: r.adds })),
    arrivals: walked.arrivals.map((a) => ({ visitor: a.visitor.id, at: a.at })),
    focus: walked.focusMs,
    plants: plants.map((p) => ({ rarity: p.rarity, planted_at: p.plantedAt })),
    moments: moments.map((at) => {
      const v = visitAt(walked.arrivals, plants, at);
      return { at, stretch: stretchMs(walked, at), visit: v ? `${v.visitor} ${v.arrivedAt} ${v.leavesAt} ${v.plantsLeft} ${v.luck}` : "" };
    }),
  };
});

mkdirSync("pkg/rules/vectors", { recursive: true });
writeFileSync("pkg/rules/vectors/visitors.json", `${JSON.stringify({ histories })}\n`);
