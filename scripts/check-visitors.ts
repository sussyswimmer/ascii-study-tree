// check:visitors: lucky visitors (spec 2.15). The rules (src/state/visitor-rules.ts, and the lucky roll in plant-rules.ts) against the vectors shared with
// the Rust half (scripts/fixtures/visitor-vectors.json, worked out by a separate program), what luck may and may not do, and the dev store: a visitor comes
// during a session, stays over a Stop, a pause and a new Start, brings luck to three plants and goes. Pure, so it runs in Node with no browser.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DB_KEY, DevStore } from "../src/state/dev-store.ts";
import type { RunEnd } from "../src/state/engine-rules.ts";
import { type Day, dayFromNumber } from "../src/state/garden-rules.ts";
import { choosePlant, drawsFor, luckyWeights, RARITIES, type Rarity, rarityOf, rollPlant, SPECIES_CATALOG } from "../src/state/plant-rules.ts";
import type { Garden, Planted } from "../src/state/types.ts";
import { type StretchRun, VISITOR_CATALOG, lookBackMs, nextVisitor, stretchMs, visitAt, walkRuns } from "../src/state/visitor-rules.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

type RawRun = [start: number, end: number, by: RunEnd | null];
interface Vectors {
  walks: { name: string; runs: RawRun[]; arrivals: [string, number][]; stretch: [at: number, minutes: number][] }[];
  visits: { name: string; runs: RawRun[]; plants: [Rarity, number][]; at: number; visit: [string, number, number, number, number] | null }[];
  rolls: { sessionId: string; longestRunS: number; epicsThisWeek: number; luck: number; found: string[]; rarity: Rarity; species: string }[];
}
const vectors = JSON.parse(readFileSync(new URL("./fixtures/visitor-vectors.json", import.meta.url), "utf8")) as Vectors;
const runsOf = (raw: readonly RawRun[]): StretchRun[] => raw.map(([a, b, endedBy]) => ({ startedAt: a * MIN, endedAt: b * MIN, endedBy }));

// ---- 1. The catalogue ----
{
  const c = VISITOR_CATALOG;
  assert.deepEqual(c.visitors.map((v) => [v.id, v.afterMinutes, v.luck, v.plants, v.hours]), [
    ["gold-hare", 120, 2, 3, 24],
    ["silver-fox", 180, 3, 3, 24],
    ["white-stag", 240, 4, 3, 24],
  ]);
  assert.deepEqual([c.breakMinutes, c.slipMinutes], [10, 1]);
  for (const [i, v] of c.visitors.entries()) {
    for (const n of [v.afterMinutes, v.luck, v.plants, v.hours]) assert.ok(Number.isInteger(n) && n > 0, `${v.id} holds whole numbers`);
    assert.ok(v.luck > 1 && (i === 0 || (v.afterMinutes > c.visitors[i - 1].afterMinutes && v.luck > c.visitors[i - 1].luck)), "each needs longer and brings more");
  }
  assert.equal(lookBackMs(), 48 * HOUR);
  assert.deepEqual([0, 7199, 7200, 10799, 10800, 14399, 14400].map((s) => nextVisitor(s)?.id ?? null), ["gold-hare", "gold-hare", "silver-fox", "silver-fox", "white-stag", "white-stag", null]);
  ok("catalogue: three visitors, each from a longer stretch and with more luck; what comes next");
}

// ---- 2. The shared vectors ----
{
  for (const w of vectors.walks) {
    const walked = walkRuns(runsOf(w.runs));
    assert.deepEqual(walked.arrivals.map((a) => [a.visitor.id, a.at / MIN]), w.arrivals, w.name);
    for (const [at, minutes] of w.stretch) assert.equal(stretchMs(walked, at * MIN) / MIN, minutes, `${w.name}: the stretch at ${at}`);
  }
  for (const v of vectors.visits) {
    const plants = v.plants.map(([rarity, at]) => ({ rarity, plantedAt: at * MIN }));
    const got = visitAt(walkRuns(runsOf(v.runs)).arrivals, plants, v.at * MIN);
    assert.deepEqual(got && [got.visitor, got.arrivedAt / MIN, got.leavesAt / MIN, got.plantsLeft, got.luck], v.visit, v.name);
  }
  for (const r of vectors.rolls) {
    const got = rollPlant(r.sessionId, r.longestRunS, r.epicsThisWeek, SPECIES_CATALOG, r.luck, new Set(r.found));
    assert.deepEqual(got, { rarity: r.rarity, species: r.species }, `${r.sessionId} at ${r.longestRunS} s with luck ${r.luck}`);
  }
  ok(`shared vectors: ${vectors.walks.length} stretches, ${vectors.visits.length} visits, ${vectors.rolls.length} lucky rolls`);
}

// ---- 3. What luck may do ----
{
  const N = 20_000;
  const some = new Set(SPECIES_CATALOG.species.filter((_, i) => i % 2 === 0).map((s) => s.id));
  for (const row of SPECIES_CATALOG.odds) {
    for (let i = 0; i < N; i++) {
      const { u1 } = drawsFor(`luck-${i}`);
      let last = -1;
      for (const luck of [1, 2, 3, 4]) {
        const rank = RARITIES.indexOf(rarityOf(u1, row, SPECIES_CATALOG, luck));
        assert.ok(rank >= last, "more luck never gives a lower rarity");
        last = rank;
      }
    }
  }
  // Luck 1 is the plain roll, whatever has been found.
  for (let i = 0; i < 3000; i++) assert.deepEqual(rollPlant(`plain-${i}`, i % 6000, i % 3, SPECIES_CATALOG, 1, some), rollPlant(`plain-${i}`, i % 6000, i % 3));
  // The chance of a rare or better from 90 unbroken minutes: 30, 46, 56 and 63 in 100.
  const best = SPECIES_CATALOG.odds[SPECIES_CATALOG.odds.length - 1];
  const share = (luck: number): number => {
    const w = luckyWeights(best, luck);
    return Math.round((100 * (w[2] + w[3])) / (w[0] + w[1] + w[2] + w[3]));
  };
  assert.deepEqual([1, 2, 3, 4].map(share), [30, 46, 56, 63]);
  // A legendary owed is planted whatever the luck, and the weekly epics keep their cap.
  const plain = { sessionId: "x", longestRunS: 7200, plantedAt: 0, plants: [], legendaries: true, bestStreak: 30, totalS: 0, localDate: (): Day => "2026-12-21" as Day };
  assert.deepEqual(choosePlant({ ...plain, luck: 4 }), choosePlant(plain));
  const epics = [0, 1].map(() => ({ species: "starbloom", rarity: "epic" as const, plantedAt: 0 }));
  for (let i = 0; i < 3000; i++) {
    const got = choosePlant({ ...plain, sessionId: `cap-${i}`, plants: epics, bestStreak: 0, luck: 4 });
    assert.ok(got.rarity !== "epic" && got.rarity !== "legendary", "luck lifts neither the weekly cap nor a legendary's milestone");
  }
  // A species not found yet comes more often.
  const news = (luck: number): number => Array.from({ length: 4000 }, (_, i) => rollPlant(`new-${i}`, 0, 0, SPECIES_CATALOG, luck, some)).filter((p) => !some.has(p.species)).length;
  assert.ok(news(1) < news(2) && news(2) < news(4), "luck favours species not found yet");
  ok("luck: never a lower rarity, the plain roll at 1, 30 to 63 in 100 for a rare or better, the caps kept, new species favoured");
}

// ---- 4. The dev store ----

let t = Date.UTC(2026, 11, 21, 8);
let counter = 0;
const utcDate = (ms: number): Day => dayFromNumber(Math.floor(ms / DAY));
class Fake {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}
const open = (storage: Fake): DevStore =>
  new DevStore({ storage, localDate: utcDate, clock: () => t, random: (n) => Uint8Array.from({ length: n }, (_, i) => (counter++ * 31 + i * 7) & 255) });
/** Studies by the clock, ticking each minute as the app does. */
function study(store: DevStore, minutes: number): void {
  for (let i = 0; i < minutes; i++) {
    t += MIN;
    store.tick();
  }
}
/** Samples every 5 s for `minutes`, ticking each minute. */
function sampled(store: DevStore, minutes: number, title: string, idleS = 0): void {
  for (let i = 0; i < minutes * 12; i++) {
    t += 5000;
    store.sample({ app: "chrome", title, idleS });
    if (i % 12 === 11) store.tick();
  }
}
const visitOf = (g: Garden): [string, number, number] | null => (g.visit ? [g.visit.visitor, g.visit.plantsLeft, g.visit.luck] : null);

{
  const disk = new Fake();
  let store = open(disk);
  const econ = await store.createSubject("Economics", null);
  const math = await store.createSubject("Maths", null);
  const heard: Planted[] = [];
  await store.onPlanted((p) => heard.push(p));
  let g = await store.getGarden();
  assert.deepEqual([g.visit, g.stretchS], [null, 0], "a new garden has no visitor");

  // Across two subjects: 70 minutes of one, then after a 5 minute pause 50 of the other bring the hare.
  await store.startSession(econ.id);
  study(store, 70);
  t += 20_000;
  g = await store.getGarden();
  assert.equal(g.stretchS, 70 * 60 + 20, "the stretch has the clock's seconds since the last tick, as the session does");
  assert.equal(g.openSession?.focusedS, g.stretchS);
  t -= 20_000;
  assert.equal((await store.stopSession()).planted?.luck, 1, "no visitor, no luck");
  t += 5 * MIN;
  assert.equal((await store.getGarden()).stretchS, 70 * 60, "the stretch waits through a pause");
  await store.startSession(math.id);
  assert.equal((await store.getGarden()).stretchS, 70 * 60);
  study(store, 49);
  g = await store.getGarden();
  assert.deepEqual([g.visit, g.stretchS], [null, 119 * 60]);
  study(store, 1);
  g = await store.getGarden();
  assert.deepEqual(visitOf(g), ["gold-hare", 3, 2], "two hours in a row bring the hare");
  assert.deepEqual([g.visit?.arrivedAt, g.visit?.leavesAt], [t, t + 24 * HOUR]);

  // The session that brought it has its luck, and the roll is the lucky one.
  const before = g.plants.map((p) => p.species);
  study(store, 20);
  const stopped = await store.stopSession();
  assert.ok(stopped.planted);
  assert.equal(stopped.planted.luck, 2);
  assert.deepEqual([stopped.planted.rarity, stopped.planted.species], Object.values(rollLucky(stopped.planted.sessionId, 70 * 60, 2, before)));
  assert.deepEqual(heard[heard.length - 1], stopped.planted, "the event says it too");
  assert.deepEqual(visitOf(await store.getGarden()), ["gold-hare", 2, 2]);

  // It stays over a restart of the app: nothing of it is kept, it is worked out again.
  assert.ok(!(disk.getItem(DB_KEY) ?? "").includes("hare"), "no row names a visitor");
  store = open(disk);
  assert.deepEqual(visitOf(await store.getGarden()), ["gold-hare", 2, 2]);

  // Two more plants use it up, the last of them still with luck. The hour's pause between has ended the stretch.
  for (const left of [1, 0]) {
    t += HOUR;
    await store.startSession(econ.id);
    study(store, 12);
    assert.equal((await store.stopSession()).planted?.luck, 2);
    assert.deepEqual(visitOf(await store.getGarden()), left ? ["gold-hare", 1, 2] : null);
  }
  t += 11 * MIN;
  assert.equal((await store.getGarden()).stretchS, 0);
  await store.startSession(econ.id);
  study(store, 12);
  assert.equal((await store.stopSession()).planted?.luck, 1, "its luck went with it");
  ok("dev store: the hare comes after two hours across two subjects, brings luck to three plants and goes; nothing of it is stored");
}

{
  // Three and four hours in one go: the stronger takes the weaker one's place. An unused visitor goes after a day.
  const store = open(new Fake());
  const econ = await store.createSubject("Economics", null);
  await store.startSession(econ.id);
  study(store, 179);
  assert.equal(visitOf(await store.getGarden())?.[0], "gold-hare");
  study(store, 1);
  assert.deepEqual(visitOf(await store.getGarden()), ["silver-fox", 3, 3]);
  study(store, 60);
  const at = t;
  assert.deepEqual(visitOf(await store.getGarden()), ["white-stag", 3, 4]);
  study(store, 5);
  assert.equal((await store.stopSession()).planted?.luck, 4);
  t = at + DAY - 1;
  assert.deepEqual(visitOf(await store.getGarden()), ["white-stag", 2, 4]);
  t = at + DAY;
  assert.equal((await store.getGarden()).visit, null, "a day after it came");
  ok("dev store: fox at three hours, stag at four, gone after a day");
}

{
  // A session counts from its 10th minute. One stopped before that brings nothing, and so takes nothing back.
  const store = open(new Fake());
  const econ = await store.createSubject("Economics", null);
  await store.startSession(econ.id);
  study(store, 115);
  await store.stopSession();
  t += MIN;
  await store.startSession(econ.id);
  study(store, 9);
  let g = await store.getGarden();
  assert.deepEqual([g.visit, g.stretchS], [null, 124 * 60], "the stretch is long enough, and the session does not count yet");
  await store.stopSession();
  assert.equal((await store.getGarden()).visit, null);
  // The stretch goes on from the session that counted: its last run ended 10 minutes ago.
  await store.startSession(econ.id);
  study(store, 10);
  g = await store.getGarden();
  assert.equal(visitOf(g)?.[0], "gold-hare", "from the 10th minute");
  ok("dev store: a session brings a visitor from its 10th minute");
}

{
  // A session stopped under 10 minutes adds nothing, and its minutes are no pause: 115, 9 of another subject, 10 more.
  const store = open(new Fake());
  const econ = await store.createSubject("Economics", null);
  await store.startSession(econ.id);
  study(store, 115);
  await store.stopSession();
  t += 2 * MIN;
  await store.startSession(econ.id);
  study(store, 9);
  await store.stopSession();
  t += MIN;
  assert.equal((await store.getGarden()).stretchS, 115 * 60, "12 minutes after the last run that counted, and still going");
  await store.startSession(econ.id);
  study(store, 10);
  const g = await store.getGarden();
  assert.deepEqual([visitOf(g)?.[0], g.stretchS], ["gold-hare", 125 * 60]);

  // Between Start and the clock's first tick the stretch stands, however long the pause before Start was.
  await store.stopSession();
  t += 9.5 * MIN;
  await store.startSession(econ.id);
  for (const s of [0, 29, 45, 59]) {
    t += s * 1000;
    assert.equal((await store.getGarden()).stretchS, 125 * 60 + s, `${s} s after Start`);
    t -= s * 1000;
  }
  study(store, 1);
  assert.equal((await store.getGarden()).stretchS, 126 * 60);
  ok("dev store: a session under 10 minutes is no pause, and the stretch never dips at Start");
}

{
  // The clock drives a session (no tracker) and the computer sleeps: the stretch ends there, as with the tracker.
  const store = open(new Fake());
  const econ = await store.createSubject("Economics", null);
  await store.startSession(econ.id);
  study(store, 70);
  t += 8 * HOUR;
  store.tick();
  assert.equal((await store.getGarden()).stretchS, 0, "asleep far longer than a break");
  study(store, 119);
  let g = await store.getGarden();
  assert.deepEqual([g.visit, g.stretchS], [null, 119 * 60], "it starts from 0 after the sleep");
  study(store, 1);
  g = await store.getGarden();
  assert.deepEqual([visitOf(g)?.[0], g.visit?.arrivedAt], ["gold-hare", t], "and the hare comes when it really comes");
  assert.equal((await store.stopSession()).planted?.luck, 2);
  // A nap no longer than a break keeps it.
  t += HOUR;
  await store.startSession(econ.id);
  study(store, 60);
  t += 8 * MIN;
  store.tick();
  study(store, 5);
  assert.equal((await store.getGarden()).stretchS, 67 * 60, "8 minutes asleep, 2 of them counted");
  ok("dev store: a sleep ends a stretch the clock drives, and a short one does not");
}

{
  // By samples: ten idle minutes keep the stretch, a blocked app for more than one does not. A tracked session brings nobody.
  const store = open(new Fake());
  const econ = await store.createSubject("Economics", null);
  const docs = "Essay - Google Docs";
  sampled(store, 1, docs);
  await store.startSession(econ.id);
  sampled(store, 60, docs);
  sampled(store, 9, docs, 600);
  assert.equal(Math.round((await store.getGarden()).stretchS / 60), 60, "an idle pause keeps it");
  sampled(store, 30, docs);
  sampled(store, 1, "Cats - YouTube");
  assert.equal(Math.round((await store.getGarden()).stretchS / 60), 90, "a minute on a blocked site too");
  sampled(store, 31, docs);
  assert.equal(visitOf(await store.getGarden())?.[0], "gold-hare");
  sampled(store, 2, "Cats - YouTube");
  assert.equal((await store.getGarden()).stretchS, 0, "two minutes end it");
  assert.equal(visitOf(await store.getGarden())?.[0], "gold-hare", "and the visitor stays");
  await store.stopSession();

  const other = open(new Fake());
  await other.createSubject("Economics", null);
  sampled(other, 150, docs);
  const g = await other.getGarden();
  assert.deepEqual([g.openSession?.source, g.visit, g.stretchS], ["auto", null, 0], "a session Tilth noticed brings no visitor");
  ok("dev store, tracked: idle and blocked pauses, and no visitor from a detected session");
}

function rollLucky(sessionId: string, longestRunS: number, luck: number, found: readonly string[]): { rarity: Rarity; species: string } {
  const { rarity, species } = rollPlant(sessionId, longestRunS, 0, SPECIES_CATALOG, luck, new Set(found));
  return { rarity, species };
}

console.log("check:visitors passed");
