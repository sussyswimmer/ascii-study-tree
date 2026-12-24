// Lucky visitors (spec 2.15): a long stretch of study brings one to the garden, and while it stays the plants planted roll with luck. The TypeScript twin
// of src-tauri visitors.rs; both read assets/catalog/visitors.json and are checked against scripts/fixtures/visitor-vectors.json (`npm run check:visitors`
// and cargo test). Pure: no I/O, no clock, no randomness.
//
// - A stretch is the focused time of the sessions the user started, run after run, across a Stop and a new Start. A pause keeps it while it is no longer
//   than `breakMinutes`, or `slipMinutes` when the run before it ended on a blocked app; a pause adds nothing. A longer one ends it.
// - A visitor comes at the moment the stretch reaches its `afterMinutes`. A session counts toward one from its 10th focused minute, as it does for points,
//   so a visitor that has come is never taken back.
// - It stays for `hours`, or until `plants` plants have been planted since it came. A legendary is never rolled, so it uses up none.
// - The luck is that of the strongest visitor here; between two alike, the one that came last.
// - Nothing is stored: a visit is worked out from the runs and the plants, so an export, a backup and an import carry it as they are.

import visitorsFile from "../../assets/catalog/visitors.json" with { type: "json" };
import type { RunEnd } from "./engine-rules.ts";
import type { Rarity } from "./plant-rules.ts";

export interface VisitorEntry {
  id: string;
  name: string;
  /** How long a stretch brings it. */
  afterMinutes: number;
  /** What the chances of rare plants, epic plants and species not found yet are multiplied by while it is here: a whole number above 1. */
  luck: number;
  /** How many plants it brings luck to, and how long it stays at most. */
  plants: number;
  hours: number;
}
export interface VisitorCatalog {
  version: number;
  breakMinutes: number;
  slipMinutes: number;
  /** The strongest last: each needs a longer stretch and brings more luck than the one before. */
  visitors: VisitorEntry[];
}

/** The committed catalogue, as the app and the Rust half read it. */
export const VISITOR_CATALOG = visitorsFile as VisitorCatalog;

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** A run as the stretch reads it: null while it goes on. */
export interface StretchRun {
  startedAt: number;
  endedAt: number;
  endedBy: RunEnd | null;
  /** False for a run of a session that was discarded (under 10 minutes): it adds nothing to the stretch, and is no pause either. */
  adds?: boolean;
}

/** A visitor's coming. */
export interface Arrival {
  visitor: VisitorEntry;
  at: number;
}

/** The runs walked to the end: who came on the way, the focused ms of the last stretch, and the last run's end. */
export interface Walked {
  arrivals: Arrival[];
  focusMs: number;
  endedAt: number | null;
  endedBy: RunEnd | null;
}

/** The longest pause that keeps a stretch after a run that ended so. */
const pauseMs = (by: RunEnd | null, catalog: VisitorCatalog): number => (by === "distract" ? catalog.slipMinutes : catalog.breakMinutes) * MINUTE_MS;

/** Walks runs in time order (engine-rules.ts runOrder). A run of no length only marks a sleep, so it is passed over. */
export function walkRuns(runs: readonly StretchRun[], catalog: VisitorCatalog = VISITOR_CATALOG): Walked {
  const out: Walked = { arrivals: [], focusMs: 0, endedAt: null, endedBy: null };
  for (const run of runs) {
    const len = run.endedAt - run.startedAt;
    if (len <= 0) continue;
    if (out.endedAt !== null && run.startedAt - out.endedAt > pauseMs(out.endedBy, catalog)) out.focusMs = 0;
    out.endedAt = run.endedAt;
    out.endedBy = run.endedBy;
    if (run.adds === false) continue;
    for (const visitor of catalog.visitors) {
      const need = visitor.afterMinutes * MINUTE_MS;
      if (out.focusMs < need && out.focusMs + len >= need) out.arrivals.push({ visitor, at: run.startedAt + (need - out.focusMs) });
    }
    out.focusMs += len;
  }
  return out;
}

/** The focused ms of the stretch still going at `at`: 0 once the pause since its last run is too long. A run that goes on has no pause after it. */
export function stretchMs(walked: Walked, at: number, catalog: VisitorCatalog = VISITOR_CATALOG): number {
  if (walked.endedAt === null) return 0;
  if (walked.endedBy !== null && at - walked.endedAt > pauseMs(walked.endedBy, catalog)) return 0;
  return walked.focusMs;
}

/** A visitor that is here (Garden.visit). */
export interface Visit {
  /** Its id in assets/catalog/visitors.json. */
  visitor: string;
  arrivedAt: number;
  /** When it goes if its plants are not planted first. */
  leavesAt: number;
  /** How many more plants it brings luck to: 1 or more. */
  plantsLeft: number;
  /** What it multiplies the chances by. */
  luck: number;
}

/** The visitor here at `at`, or null. `plants` are all the garden's plants, deleted ones too. */
export function visitAt(arrivals: readonly Arrival[], plants: readonly { rarity: Rarity; plantedAt: number }[], at: number): Visit | null {
  let here: Visit | null = null;
  for (const { visitor, at: arrivedAt } of arrivals) {
    const leavesAt = arrivedAt + visitor.hours * HOUR_MS;
    if (at < arrivedAt || at >= leavesAt) continue;
    const used = plants.reduce((n, p) => (p.rarity !== "legendary" && p.plantedAt >= arrivedAt ? n + 1 : n), 0);
    if (used >= visitor.plants) continue;
    if (here && (visitor.luck < here.luck || (visitor.luck === here.luck && arrivedAt < here.arrivedAt))) continue;
    here = { visitor: visitor.id, arrivedAt, leavesAt, plantsLeft: visitor.plants - used, luck: visitor.luck };
  }
  return here;
}

/** How far back a session can have ended and still matter to a visit: the longest stay, and a day before it for the stretch that led to it. */
export const lookBackMs = (catalog: VisitorCatalog = VISITOR_CATALOG): number => (Math.max(...catalog.visitors.map((v) => v.hours)) + 24) * HOUR_MS;

/** The next visitor a stretch of `s` focused seconds would bring, or null past the last. */
export const nextVisitor = (s: number, catalog: VisitorCatalog = VISITOR_CATALOG): VisitorEntry | null => catalog.visitors.find((v) => s < v.afterMinutes * 60) ?? null;
