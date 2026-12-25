// check:store: the P2 data contract as the frontend keeps it (src/state/garden-rules.ts, src/state/dev-store.ts). Pure, so it runs in Node with no browser.
// The crediting rule (nothing before 10 focused minutes, then 10 at once, then 1 a minute, never taken back), names, UUIDv7 ids, the tree's order and leaf
// density, and the dev store against an injected clock and a fake storage: ticks that measure the time that passed, stop, the restart rule, one open
// session, archive, delete, merge, reorder, trash and restore, settings, and the legacy seed. Then P3: dates, goals, the minute weights and one tick's
// credit, day rows, the streak walk with its freezes, a session's days and a subject's week, the same through the dev store (the goal event, rest days,
// goal changes, local midnight, runs rows), and a seeded random history in three zones that must hold together. Then P4: the roll's hashes against the
// vectors shared with the Rust half (scripts/fixtures/p4-vectors.json), the catalogues, the odds rows and cuts, species weights, the epic cap by local
// week, legendaries owed by milestones, planting at Stop and at launch, slots, isNew, the pre-P4 backfill, animal unlocks, animals.max, and a seeded
// random history of plants and unlocks in three zones; and P7b's decorations, unlocked by hours as animals are. Then P5: classify against the vectors shared with classify.rs (scripts/fixtures/p5-classify.json),
// seeds, rules and their checks, the settings, the engine (cover, runs, the run bonus by run, the auto subject and close, minutes and days along runs), a
// tracked manual session, the clock fallback, auto sessions, the inbox (plant across midnight, reassign, split, discard), lock-in, and a privacy test that
// feeds a marker in every app name and title and finds it in no row, key, event or log. Then P6: the rows get_stats gives, when a lock-in answer was
// given, stats.term, and the exports, whose tables are put into a database made by the Rust half's own migrations. Then P7: the made-up desktop (hotkeys and
// their conflicts, switches, quiet hours, its events), what's new since the garden was last seen, imports against the files shared with import.rs
// (scripts/fixtures/p7-import.json) and the migrations, a garden out and back, and backups and recovery.

import assert from "node:assert/strict";
import {
  addDays,
  addToDay,
  checkGoal,
  cleanColor,
  cleanName,
  COUNT_FROM_S,
  creditFor,
  type Day,
  type DayRow,
  dayFromNumber,
  dayNumber,
  daysBetween,
  DEFAULT_GOALS,
  GOAL_ERROR,
  goalsFrom,
  goalWeekday,
  inTreeOrder,
  localDateOf,
  minuteWeight,
  pointsOf,
  mondayOf,
  NAME_MAX,
  pickColor,
  pointsFor,
  regoal,
  seedFrom,
  splitByDay,
  streakOf,
  TICK_MS,
  uuidv7,
  uuidv7Time,
  weekdayOf,
  weekOf,
  weigh,
  unrowedDays,
} from "../src/state/garden-rules.ts";
import { leafDensity } from "../src/render/tree.ts";
import { ASIDE_KEY, BACKUP_MAX, BACKUPS_KEY, BAD_KEY, DB_KEY, DevStore, type DevStoreOptions, type KeyValue, SHUT, SKEW_KEY } from "../src/state/dev-store.ts";
import { BAD_QUIET, badKeys, hotkeyRows, hotkeyText, MOVE_FIRST, NO_AUTOSTART } from "../src/state/desktop-rules.ts";
import * as importRules from "../src/state/import-rules.ts";
import { AWAY_MS } from "../src/state/seen-rules.ts";
import { PIGMENTS } from "../src/theme.ts";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { hash32 } from "../src/world/world.ts";
import {
  ANIMAL_CATALOG,
  ANIMALS_MAX_ERROR,
  animalsMaxFrom,
  animalsReached,
  capEpic,
  checkAnimalsMax,
  choosePlant,
  DECOR_CATALOG,
  decorRank,
  decorReached,
  drawsFor,
  epicsInWeek,
  fnv1a32,
  oddsRowFor,
  owedLegendaries,
  type PlantLike,
  RARITIES,
  type Rarity,
  rarityOf,
  rollPlant,
  SPECIES_CATALOG,
  type SpeciesCatalog,
  speciesOf,
  unlockOrder,
} from "../src/state/plant-rules.ts";
import type { Desktop, Goal, InboxAction, Kind, LinkState, LockinEvent, Planted, Rule, RuleInput, SampleEvent, Session, Store, Tick, WhatsNew } from "../src/state/types.ts";
import { alternatives, appKey, type Classed, classify, cmpText, inRuleOrder, type MatchOn, patternMatches, type RuleKind, type RuleLike, rulesInForce, type Sample } from "../src/state/classify.ts";
import {
  addClock,
  applySample,
  autoSubject,
  checkIdle,
  checkSwitch,
  cover,
  dueToClose,
  type Engine,
  endRun,
  focusS,
  goalLeftS,
  idleLimitFrom,
  keptDistractMs,
  keptIdleMs,
  lockinOnSample,
  lockinRespond,
  longestRunMs,
  minutesAlong,
  minuteWeightOf,
  newEngine,
  newLockin,
  runBonus,
  runEndedAt,
  runOrder,
  type RunSpan,
  secondsByDay,
  share,
  shown,
  splitSession,
  switchOn,
  titlesOf,
  weighRuns,
} from "../src/state/engine-rules.ts";
import { type StretchRun, visitAt, walkRuns } from "../src/state/visitor-rules.ts";
import { splitPreview } from "../src/ui/shell-rules.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const MIN = 60_000;
const DAY = 86_400_000;
const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A promise that must reject with an Error carrying a short plain message matching `pattern`. */
async function rejects(run: Promise<unknown>, pattern: RegExp, what: string): Promise<void> {
  await assert.rejects(run, (e: unknown) => {
    assert.ok(e instanceof Error, `${what}: rejects with an Error`);
    assert.match(e.message, pattern, what);
    assert.ok(e.message.length <= 60 && !e.message.includes("\u2014"), `${what}: the message is short and plain`);
    return true;
  });
}

// ---- 1. The crediting rule ----
{
  for (let s = 0; s < COUNT_FROM_S; s++) assert.equal(pointsFor(s), 0, `nothing before minute 10 (${s} s)`);
  assert.equal(pointsFor(600), 10, "10 points at once at minute 10");
  assert.equal(pointsFor(659), 10);
  assert.equal(pointsFor(660), 11, "then 1 a minute");
  assert.equal(pointsFor(3600), 60);
  assert.equal(pointsFor(Number.NaN), 0);
  assert.equal(pointsFor(-5), 0);
  let last = 0;
  for (let s = 0; s <= 7200; s += 7) {
    const p = pointsFor(s);
    assert.ok(p >= last, "points never fall as focused time rises");
    last = p;
  }
  // Ticks of any length add up to the same points, and none is ever negative.
  for (const step of [1, 13, 59, 60, 61, 97, 600, 601]) {
    let sum = 0;
    for (let s = 0; s < 5000; s += step) {
      const c = creditFor(s, s + step);
      assert.ok(c >= 0);
      sum += c;
    }
    assert.equal(sum, pointsFor(Math.ceil(5000 / step) * step), `ticks of ${step} s add up`);
  }
  assert.equal(creditFor(700, 300), 0, "a smaller value takes nothing back");
  ok("crediting: nothing before 10 focused minutes, 10 at once, then 1 a minute; any ticks add up the same; never negative");
}

// ---- 2. Names, ids, seeds ----
{
  assert.equal(cleanName("  Econ  "), "Econ");
  assert.equal(cleanName("x".repeat(NAME_MAX)), "x".repeat(NAME_MAX));
  assert.equal(cleanName("\u4e2d".repeat(NAME_MAX)), "\u4e2d".repeat(NAME_MAX), "any script, counted by character");
  assert.equal(cleanName("\u{1F33F}".repeat(NAME_MAX)).length, NAME_MAX * 2, "a character outside the BMP counts once");
  assert.throws(() => cleanName("   "), /name is needed/);
  assert.throws(() => cleanName(""), /name is needed/);
  assert.throws(() => cleanName("x".repeat(NAME_MAX + 1)), /Names need 1 to 40 characters/);
  // The shared rule (db.rs clean_name keeps the same): Unicode White_Space trimmed, no control characters, something visible, 1 to 40 scalar values.
  assert.throws(() => cleanName("\u200B"), /name is needed/, "a zero-width space alone is no name");
  assert.throws(() => cleanName("\uFEFF"), /name is needed/, "nor is a byte-order mark");
  assert.throws(() => cleanName(" \u200D\u2060\uFE0F "), /name is needed/, "nor any mix of invisible characters and spaces");
  assert.throws(() => cleanName("a\u0000b"), /control characters/, "a NUL inside");
  assert.throws(() => cleanName("a\nb"), /control characters/, "a line break inside");
  assert.throws(() => cleanName("a\u009Fb"), /control characters/, "a C1 control inside");
  assert.equal(cleanName("\u0085Econ"), "Econ", "U+0085 is White_Space, trimmed as Rust trims");
  assert.equal(cleanName("\u3000Econ\u2003"), "Econ", "wide spaces are trimmed too");
  assert.equal(cleanName("\uFEFFEcon"), "\uFEFFEcon", "U+FEFF is not White_Space, so it is kept, as Rust keeps it");
  assert.equal(cleanName("\u4e2d".repeat(40)), "\u4e2d".repeat(40), "40 CJK characters");
  assert.throws(() => cleanName("\u4e2d".repeat(41)), /1 to 40/, "41 CJK characters");
  assert.equal(cleanName("e" + "\u0301".repeat(39)).length, 40, "e and 39 combining marks: 40 scalar values");
  assert.throws(() => cleanName("e" + "\u0301".repeat(40)), /1 to 40/, "e and 40 combining marks: 41");
  assert.equal(cleanName("a\u200Db"), "a\u200Db", "an invisible character beside visible ones is kept");
  // A lone surrogate is not a Unicode scalar value: not text Rust can receive (the IPC layer refuses it), so no name here either.
  assert.throws(() => cleanName("a\uD800b"), /name is needed/, "a lone high surrogate");
  assert.throws(() => cleanName("\uDC00"), /name is needed/, "a lone low surrogate");
  assert.equal(cleanName("a\uD83C\uDF3Fb"), "a\u{1F33F}b", "a whole surrogate pair is one character and is kept");
  // Colours, as db.rs clean_color: trimmed, then #RRGGBB.
  assert.equal(cleanColor(" #a63a2b "), "#a63a2b", "a colour is trimmed");
  assert.equal(cleanColor("#A63A2B"), "#A63A2B");
  for (const bad of ["red", "#12345g", "#1234567", "A63A2B", "", null]) assert.throws(() => cleanColor(bad), /Colours look like #A63A2B/, `colour ${String(bad)}`);
  // Colours: the least used of the palette among live subjects, without case; a tie goes to the earliest.
  assert.equal(pickColor([]), PIGMENTS[0]);
  assert.equal(pickColor([PIGMENTS[0].toLowerCase(), PIGMENTS[2]]), PIGMENTS[1], "compared without case");
  assert.equal(pickColor([...PIGMENTS]), PIGMENTS[0], "all used once: the first again");
  assert.equal(pickColor([...PIGMENTS, PIGMENTS[0], "#123456"]), PIGMENTS[1], "a colour off the palette counts for none");
  const at = Date.UTC(2026, 11, 21, 9, 30);
  const bytes = (fill: number): Uint8Array => new Uint8Array(10).fill(fill);
  for (const fill of [0, 0x5a, 0xff]) {
    const id = uuidv7(at, bytes(fill));
    assert.match(id, UUID7, "a UUIDv7: version 7, RFC variant");
    assert.equal(uuidv7Time(id), at, "the id carries its time to the millisecond");
  }
  assert.ok(uuidv7(at, bytes(0xff)) < uuidv7(at + 1, bytes(0)), "ids sort by time");
  assert.equal(uuidv7Time(uuidv7(2 ** 47 + 12345, bytes(1))), 2 ** 47 + 12345, "the 48-bit time survives above 32 bits");
  assert.equal(seedFrom(new Uint8Array([0xff, 0xff, 0xff, 0xff])), 0xffffffff);
  assert.equal(seedFrom(new Uint8Array([0, 0, 1, 2])), 258);
  ok("names: White_Space trimmed, no control characters, something visible, 1 to 40 scalar values; colours: the least used; UUIDv7 ids keep their time; seeds are u32");
}

// ---- 3. The tree's order and leaf density ----
{
  const sections = [
    { id: "b", sort: 1 },
    { id: "a", sort: 0 },
  ];
  const subjects = [
    { id: "s1", sectionId: "b", sort: 0 },
    { id: "s2", sectionId: null, sort: 1 },
    { id: "s3", sectionId: "a", sort: 1 },
    { id: "s4", sectionId: "a", sort: 0 },
    { id: "s5", sectionId: null, sort: 0 },
    { id: "s6", sectionId: "gone", sort: 2 },
  ];
  assert.deepEqual(
    inTreeOrder(sections, subjects).map((s) => s.id),
    ["s4", "s3", "s1", "s5", "s2", "s6"],
    "sections in order, their subjects in order, then subjects in no section (or a deleted one)",
  );
  const now = new Date(2026, 11, 21, 15).getTime();
  assert.equal(daysBetween(now - 2 * 3600_000, now), 0);
  assert.equal(daysBetween(new Date(2026, 11, 20, 23, 50).getTime(), now), 1, "calendar days, not 24 h spans");
  assert.equal(daysBetween(now + DAY, now), 0, "never negative");
  ok("tree order: sections, their subjects, then the rest; days between two times by the local calendar");
}

// ---- the dev store against a fake clock and storage ----

class Fake {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}
let t = Date.UTC(2026, 11, 21, 8);
let counter = 0;
/** The checks' calendar: UTC, so they do not depend on the machine's zone. Checks of other zones pass their own. */
const utcDate = (ms: number): Day => dayFromNumber(Math.floor(ms / DAY));
function open(storage: Fake, localDate: (ms: number) => Day = utcDate): DevStore {
  return new DevStore({
    storage,
    localDate,
    clock: () => t,
    random: (n) => Uint8Array.from({ length: n }, (_, i) => (counter++ * 31 + i * 7) & 255),
  });
}
/** Moves the fake clock on and ticks, as the 60 s timer would. */
/**
 * Moves the clock on `ms` and ticks. A wait longer than the gap cap (2 minutes, P2: a longer gap between ticks means the machine slept and counts 120 s)
 * ticks each minute on the way, as the 60 s timer does while the app runs, so the time all counts. Returns the last tick.
 */
function after(store: DevStore, ms: number): Tick | undefined {
  while (ms > 2 * 60_000) {
    t += 60_000;
    ms -= 60_000;
    store.tick();
  }
  t += ms;
  return store.tick();
}
const raw = (storage: Fake): { sections: { deletedAt: number | null }[]; subjects: { id: string; deletedAt: number | null; deviceId: string; updatedAt: number }[]; sessions: { status: string; endedAt: number | null; focusedS: number; points: number; id: string }[] } =>
  JSON.parse(storage.getItem(DB_KEY) ?? "{}");

// ---- 4. The tree row and the device ----
{
  const disk = new Fake();
  const a = open(disk);
  const g = await a.getGarden(1234567);
  assert.equal(g.seed, 1234567, "the first read takes the legacy seed");
  assert.equal(g.totalPoints, 0);
  assert.deepEqual(g.subjects, []);
  assert.equal(g.openSession, null);
  assert.match(g.settings.device_id, UUID7, "a device id is made once");
  const b = open(disk);
  const again = await b.getGarden(99);
  assert.equal(again.seed, 1234567, "the seed never changes after that");
  assert.equal(again.settings.device_id, g.settings.device_id, "the device id is kept");
  const fresh = await open(new Fake()).getGarden();
  assert.ok(Number.isInteger(fresh.seed) && fresh.seed >= 0 && fresh.seed <= 0xffffffff, "with no legacy seed, a random u32");
  const bad = await open(new Fake()).getGarden(-3);
  assert.ok(bad.seed >= 0, "a broken legacy seed is not taken");
  ok("tree: made by the first read with the legacy seed (else a random u32) and never changed; the device id is made once and kept");
}

// ---- 5. Sessions: ticks, the 10-minute rule, stop ----
{
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  const ib = await store.createSection("  IB ");
  assert.equal(ib.name, "IB");
  const econ = await store.createSubject("Econ", ib.id, "#A63A2B");
  const math = await store.createSubject("Math AA", ib.id);
  assert.match(math.color, /^#[0-9A-Fa-f]{6}$/, "a colour is picked when none is given");
  assert.notEqual(math.color, econ.color, "the next subject gets the next colour");
  await rejects(store.createSubject("Lost", "no-such-section"), /That section is gone/, "a subject in a missing section");
  await rejects(store.createSubject(" ", null), /name is needed/, "an empty name");
  await rejects(store.createSection("x".repeat(41)), /1 to 40/, "a long name");

  const ticks: Tick[] = [];
  const stop = await store.onTick((tick) => ticks.push(tick));
  assert.equal(store.tick(), undefined, "no tick with no session open");
  const session = await store.startSession(econ.id);
  assert.equal(session.focusedS, 0);
  assert.equal(session.startedAt, t);
  await rejects(store.startSession(math.id), /already running/, "a second session");

  for (let m = 1; m <= 9; m++) {
    const tick = after(store, TICK_MS);
    assert.equal(tick?.pointsDelta, 0, `nothing credited at minute ${m}`);
    assert.equal(tick?.focusedS, m * 60);
  }
  assert.equal((await store.getGarden()).totalPoints, 0);
  const ten = after(store, TICK_MS);
  assert.deepEqual(ten, { subjectId: econ.id, pointsDelta: 10, totalPoints: 10, focusedS: 600 }, "the first 10 points at once at minute 10");
  assert.equal(after(store, TICK_MS)?.pointsDelta, 1, "then 1 a minute");
  // The timer can run late or early: each tick adds the time that really passed, to the second, and loses no fraction of one.
  after(store, 90_500);
  after(store, 29_500);
  let g = await store.getGarden();
  assert.equal(g.openSession?.focusedS, 13 * 60, "late and early ticks add the time that passed, not 60 s each");
  assert.equal(g.openSession?.points, 13);
  assert.equal(g.totalPoints, 13);
  assert.equal(g.subjects.find((s) => s.id === econ.id)?.points, 13, "the subject and the tree are credited together");
  assert.equal(g.subjects.find((s) => s.id === econ.id)?.minutes7d, 13, "the open session counts in the week");
  assert.equal(ticks.length, 13, "every tick is sent");
  assert.equal(ticks.at(-1)?.totalPoints, 13);

  // A stop adds the time since the last tick first.
  t += 45_000;
  const stopped = await store.stopSession();
  assert.equal(stopped.counted, true);
  assert.equal(stopped.session.focusedS, 13 * 60 + 45);
  assert.equal(stopped.session.points, 13);
  const row = raw(disk).sessions.find((s) => s.id === session.id);
  assert.equal(row?.status, "planted");
  assert.equal(row?.endedAt, session.startedAt + (13 * 60 + 45) * 1000, "closed at started_at + focused_s");
  await rejects(store.stopSession(), /No session is running/, "a stop with nothing running");
  g = await store.getGarden();
  assert.equal(g.openSession, null);
  assert.equal(g.subjects.find((s) => s.id === econ.id)?.lastStudiedAt, row?.endedAt);

  // A short session counts nothing and is discarded.
  await store.startSession(math.id);
  for (let m = 0; m < 8; m++) after(store, MIN);
  t += MIN;
  const short = await store.stopSession();
  assert.equal(short.counted, false);
  assert.equal(short.session.focusedS, 9 * 60);
  assert.equal(short.session.points, 0);
  g = await store.getGarden();
  assert.equal(g.totalPoints, 13, "a short session adds nothing");
  assert.equal(g.subjects.find((s) => s.id === math.id)?.minutes7d, 0, "nor counts in the week once discarded");
  assert.equal(g.subjects.find((s) => s.id === math.id)?.lastStudiedAt, null);
  assert.equal(ticks.length, 13 + 1 + 9, "a stop sends the tick that adds its last bit");
  stop();
  // The clock going back gains nothing.
  await store.startSession(math.id);
  after(store, MIN);
  assert.equal(ticks.length, 13 + 1 + 9, "a listener that stopped hears nothing more");
  t -= 10 * MIN;
  assert.equal(store.tick()?.focusedS, 60, "a clock that went back adds nothing");
  after(store, MIN);
  assert.equal((await store.getGarden()).openSession?.focusedS, 120);
  await store.stopSession();
  ok("sessions: one at a time; ticks add the time that passed and credit subject and tree together; 10 points at minute 10; stop adds the last bit; short ones are discarded");
}

// ---- 6. The restart rule ----
{
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  const s = await store.createSubject("Chinese B", null);
  const first = await store.startSession(s.id);
  for (let m = 0; m < 12; m++) after(store, TICK_MS);
  // The app is quit five minutes after its last tick: those minutes were never saved.
  t += 5 * MIN;
  const reopened = open(disk);
  let g = await reopened.getGarden();
  assert.equal(g.openSession, null, "a session left open is closed on launch");
  assert.equal(g.totalPoints, 12, "with the points it had already earned");
  assert.equal(g.subjects[0].points, 12);
  let row = raw(disk).sessions.find((r) => r.id === first.id);
  assert.equal(row?.status, "planted", "planted, having reached 10 minutes");
  assert.equal(row?.endedAt, first.startedAt + 12 * MIN, "closed at started_at + focused_s");

  const second = await reopened.startSession(s.id);
  for (let m = 0; m < 4; m++) after(reopened, TICK_MS);
  const third = open(disk);
  g = await third.getGarden();
  row = raw(disk).sessions.find((r) => r.id === second.id);
  assert.equal(row?.status, "discarded", "discarded under 10 minutes");
  assert.equal(row?.points, 0);
  assert.equal(g.totalPoints, 12, "and nothing is taken back or added");
  await third.startSession(s.id);
  ok("restart: an open session is closed at started_at + focused_s with what it earned, planted from 10 minutes, else discarded");
}

// ---- 7. Archive, delete, merge: the trunk keeps every point ----
{
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  const a = await store.createSubject("A", null);
  const b = await store.createSubject("B", null);
  const c = await store.createSubject("C", null);
  for (const subject of [a, b, c]) {
    await store.startSession(subject.id);
    for (let m = 0; m < 20; m++) after(store, TICK_MS);
    await store.stopSession();
  }
  assert.equal((await store.getGarden()).totalPoints, 60);

  await store.startSession(a.id);
  await rejects(store.archiveSubject(a.id, true), /Stop the session/, "archiving the running subject");
  await rejects(store.deleteSubject(a.id), /Stop the session/, "deleting the running subject");
  await rejects(store.mergeSubjects(a.id, b.id), /Stop the session/, "merging the running subject");
  await store.stopSession();

  await store.archiveSubject(c.id, true);
  let g = await store.getGarden();
  const archived = g.subjects.find((s) => s.id === c.id);
  assert.equal(archived?.archived, true, "an archived subject stays in the garden, so its branch stays");
  assert.equal(archived?.points, 20);
  await rejects(store.startSession(c.id), /archived/, "an archived subject cannot start a session");
  await store.archiveSubject(c.id, false);
  await store.startSession(c.id);
  await store.stopSession();

  await store.deleteSubject(b.id);
  g = await store.getGarden();
  assert.equal(g.subjects.some((s) => s.id === b.id), false, "a deleted subject leaves the garden");
  assert.equal(g.totalPoints, 60, "and the trunk keeps its points");
  assert.ok(raw(disk).subjects.some((s) => s.id === b.id && s.deletedAt !== null), "soft: the row is kept with deleted_at");
  await rejects(store.startSession(b.id), /That subject is gone/, "a deleted subject cannot start a session");

  const kept = await store.mergeSubjects(c.id, a.id);
  assert.equal(kept.id, a.id);
  assert.equal(kept.points, 40, "merge resolves to the subject kept");
  g = await store.getGarden();
  assert.equal(g.subjects.length, 1);
  assert.equal(g.subjects[0].points, 40, "the points move into the subject kept");
  assert.equal(g.subjects[0].minutes7d, 40, "and so do its sessions");
  assert.equal(g.totalPoints, 60, "the total does not change");
  await rejects(store.mergeSubjects(a.id, a.id), /cannot merge into itself/, "a subject merged into itself");

  const trash = await store.listTrash();
  assert.deepEqual(trash.subjects.map((s) => s.id).sort(), [b.id, c.id].sort());
  assert.ok(trash.subjects.every((s) => typeof s.deletedAt === "number"));
  assert.equal(trash.subjects.find((s) => s.id === c.id)?.points, 0, "a merged subject's points are not counted twice");
  await store.restore("subjects", b.id);
  g = await store.getGarden();
  assert.equal(g.subjects.find((s) => s.id === b.id)?.points, 20, "restored with its points");
  assert.equal(g.totalPoints, 60, "and the total does not grow again");
  await rejects(store.restore("subjects", b.id), /not in the trash/, "restoring what is not deleted");
  ok("archive keeps the branch and blocks sessions; delete and merge are soft and never lower the total; the running subject is protected; trash and restore");
}

// ---- 8. Sections and order ----
{
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  const ib = await store.createSection("IB");
  const sat = await store.createSection("SAT");
  const hob = await store.createSection("Hobbies");
  const econ = await store.createSubject("Econ", ib.id);
  const math = await store.createSubject("Math", ib.id);
  const chem = await store.createSubject("Chem", ib.id);
  const verbal = await store.createSubject("Verbal", sat.id);
  const loose = await store.createSubject("Guitar", null);
  const order = async (): Promise<string[]> => {
    const g = await store.getGarden();
    return inTreeOrder(g.sections, g.subjects).map((s) => s.name);
  };
  assert.deepEqual(await order(), ["Econ", "Math", "Chem", "Verbal", "Guitar"]);

  await store.reorder("sections", [sat.id, hob.id, ib.id]);
  assert.deepEqual(await order(), ["Verbal", "Econ", "Math", "Chem", "Guitar"], "sections sorted");
  await store.reorder("subjects", [chem.id, econ.id, math.id], ib.id);
  assert.deepEqual(await order(), ["Verbal", "Chem", "Econ", "Math", "Guitar"], "subjects sorted in their section");
  await store.reorder("subjects", [math.id, verbal.id], sat.id);
  assert.deepEqual(await order(), ["Math", "Verbal", "Chem", "Econ", "Guitar"], "a subject dragged into another section");
  await store.reorder("subjects", [verbal.id, loose.id], null);
  assert.deepEqual(await order(), ["Math", "Chem", "Econ", "Verbal", "Guitar"], "a subject dragged out of every section");
  await rejects(store.reorder("subjects", [econ.id, econ.id], ib.id), /repeats an item/, "an id listed twice");
  await rejects(store.reorder("subjects", ["nope"], ib.id), /That subject is gone/, "an unknown id");

  const updated = await store.updateSubject(econ.id, { name: " Economics ", color: "#1F6B52", sectionId: hob.id });
  let g = await store.getGarden();
  const moved = g.subjects.find((s) => s.id === econ.id);
  assert.deepEqual(updated, moved, "update resolves to the subject as it now is");
  await store.updateSubject(econ.id, { name: "Economics" });
  assert.equal((await store.getGarden()).subjects.find((s) => s.id === econ.id)?.sectionId, hob.id, "a patch without sectionId leaves it where it is");
  assert.equal(moved?.name, "Economics");
  assert.equal(moved?.color, "#1F6B52");
  assert.equal(moved?.sectionId, hob.id, "update moves it, last in its new section");
  await rejects(store.updateSubject(econ.id, { color: "red" }), /Colours look like/, "a colour that is not hex");
  await rejects(store.updateSubject(econ.id, { name: "" }), /name is needed/, "an emptied name");
  await store.renameSection(hob.id, "Fun");
  await rejects(store.renameSection(hob.id, " "), /name is needed/, "an emptied section name");

  // Deleting a section moves its subjects to no section, after the ones already there, in the order they had.
  await store.reorder("subjects", [loose.id, verbal.id], null);
  await store.deleteSection(ib.id);
  assert.deepEqual(await order(), ["Math", "Economics", "Guitar", "Verbal", "Chem"]);
  g = await store.getGarden();
  assert.equal(g.sections.length, 2);
  assert.equal(raw(disk).sections.length, 3, "the section's row is kept");
  const trash = await store.listTrash();
  assert.deepEqual(trash.sections.map((s) => s.id), [ib.id]);
  await rejects(store.createSubject("x", ib.id), /That section is gone/, "a subject in a deleted section");
  await store.restore("sections", ib.id);
  g = await store.getGarden();
  assert.equal(g.sections.length, 3, "a section comes back from the trash");
  assert.equal(g.subjects.find((s) => s.id === chem.id)?.sectionId, null, "its subjects stay where they went");

  // A subject deleted with its section gone comes back in no section.
  await store.deleteSubject(math.id);
  await store.deleteSection(sat.id);
  await store.restore("subjects", math.id);
  g = await store.getGarden();
  assert.equal(g.subjects.find((s) => s.id === math.id)?.sectionId, null);
  ok("sections: create, rename, sort, drag subjects between them, delete (subjects keep their order in no section), trash and restore");
}

// ---- 9. Rows, settings, the week, the dev clock ----
{
  const disk = new Fake();
  const store = open(disk);
  const g0 = await store.getGarden();
  const s = await store.createSubject("Old", null);
  await store.startSession(s.id);
  for (let m = 0; m < 30; m++) after(store, TICK_MS);
  await store.stopSession();
  t += 8 * DAY;
  let g = await store.getGarden();
  assert.equal(g.subjects[0].minutes7d, 0, "a session more than 7 days old leaves the week");
  // 25 minutes at 1, then x1.25 from minute 26: 25 + 5 x 1.25 = 31.25, so 31.
  assert.equal(g.subjects[0].points, 31, "its points stay");
  for (const row of raw(disk).subjects) {
    assert.match(row.id, UUID7);
    assert.equal(row.deviceId, g0.settings.device_id, "every row carries the device id");
    assert.ok(row.updatedAt > 0);
  }

  await store.setSetting("motion", "paused");
  assert.equal((await store.getSettings()).motion, "paused");
  assert.equal((await open(disk).getGarden()).settings.motion, "paused", "settings survive a restart");
  await rejects(store.setSetting(" ", "x"), /too long or empty/, "a setting with no name");
  await rejects(store.setSetting("device_id", "x"), /cannot be changed/, "the device id");

  // The dev clock: a skip moves time on and ticks at once, and the skew is kept across a reload.
  await store.startSession(s.id);
  const skipped = store.skip(25 * MIN);
  assert.equal(skipped?.focusedS, 25 * 60);
  assert.equal(skipped?.pointsDelta, 25);
  assert.equal(disk.getItem(SKEW_KEY), String(25 * MIN));
  const reopened = open(disk);
  assert.equal(reopened.now(), t + 25 * MIN, "the skew survives a reload");
  g = await reopened.getGarden();
  assert.equal(g.openSession, null);
  assert.equal(g.totalPoints, 56);
  ok("rows: UUIDv7 ids, device id and updated_at on each; the week is 7 days; settings persist; the dev clock skips and keeps its skew");
}

// ---- 10. Reorder: a partial list goes first, the rest follow, and the lists left have no gaps (rule B, shared with db.rs) ----
{
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  const s = await store.createSection("S");
  const t2 = await store.createSection("T");
  const u = await store.createSection("U");
  const a = await store.createSubject("A", s.id);
  const b = await store.createSubject("B", s.id);
  const c = await store.createSubject("C", t2.id);
  const d = await store.createSubject("D", t2.id);
  const e = await store.createSubject("E", t2.id);
  const sorts = async (): Promise<Record<string, [string | null, number]>> => {
    const g = await store.getGarden();
    const names: Record<string, string> = { [s.id]: "S", [t2.id]: "T", [u.id]: "U" };
    return Object.fromEntries([...g.subjects.map((x) => [x.name, [x.sectionId === null ? null : names[x.sectionId], x.sort]]), ...g.sections.map((x) => [x.name, [null, x.sort]])]);
  };
  await store.reorder("subjects", [d.id], s.id);
  let got = await sorts();
  assert.deepEqual([got.D, got.A, got.B], [["S", 0], ["S", 1], ["S", 2]], "the id given first, then the section's others in their order");
  assert.deepEqual([got.C, got.E], [["T", 0], ["T", 1]], "the section it left is numbered again with no gap");
  await store.reorder("subjects", [b.id], null);
  got = await sorts();
  assert.deepEqual([got.D, got.A, got.B], [["S", 0], ["S", 1], [null, 0]], "dragged out of every section; S has no gap");
  await store.reorder("subjects", [a.id, c.id], s.id);
  got = await sorts();
  assert.deepEqual([got.A, got.C, got.D, got.E], [["S", 0], ["S", 1], ["S", 2], ["T", 0]], "two given, from two lists");
  await store.reorder("sections", [u.id]);
  got = await sorts();
  assert.deepEqual([got.U, got.S, got.T], [[null, 0], [null, 1], [null, 2]], "a partial list of sections: the rest follow in order");
  // A bad id anywhere fails the whole call and changes nothing.
  const before = disk.getItem(DB_KEY);
  await rejects(store.reorder("subjects", [e.id, "nope"], s.id), /That subject is gone/, "an unknown id in the list");
  await rejects(store.reorder("subjects", [e.id, e.id], s.id), /repeats an item/, "a repeated id");
  await store.deleteSubject(d.id);
  const afterDelete = disk.getItem(DB_KEY);
  await rejects(store.reorder("subjects", [e.id, d.id], s.id), /That subject is gone/, "a deleted id");
  await rejects(store.reorder("sections", [t2.id, "nope"]), /That section is gone/, "an unknown section");
  assert.equal(disk.getItem(DB_KEY), afterDelete, "nothing written by a failed reorder");
  assert.notEqual(before, afterDelete);
  ok("reorder: the ids given first, the list's others after in their order; the lists left are numbered again; a bad id changes nothing");
}

// ---- 11. The week and the last study count the open session only from 10 minutes (rule C) ----
{
  const store = open(new Fake());
  await store.getGarden();
  const s = await store.createSubject("Econ", null);
  const started = (await store.startSession(s.id)).startedAt;
  after(store, 5 * MIN);
  let got = (await store.getGarden()).subjects[0];
  assert.equal(got.minutes7d, 0, "an open session at 300 s adds nothing to the week");
  assert.equal(got.lastStudiedAt, null, "nor counts as studied");
  after(store, 6 * MIN);
  got = (await store.getGarden()).subjects[0];
  assert.equal(got.minutes7d, 11, "at 660 s it adds 11 minutes");
  assert.equal(got.lastStudiedAt, started + 660_000, "and was studied as far as it reached");
  await store.stopSession();
  assert.deepEqual(got.week, [11, 0, 0, 0, 0, 0, 0], "today first");
  // The week is the last 7 local days, today included: six days on the session is on the last of them, seven days on it has left.
  t += 6 * DAY;
  got = (await store.getGarden()).subjects[0];
  assert.deepEqual(got.week, [0, 0, 0, 0, 0, 0, 11], "six days on: the last day of the week");
  assert.equal(got.minutes7d, 11);
  t += DAY;
  got = (await store.getGarden()).subjects[0];
  assert.equal(got.minutes7d, 0, "seven days on: out of the week");
  ok("week: an open session counts from 10 focused minutes, not before; the week is the last 7 local days, today first");
}

// ---- 12. Colours picked by the store (rule D, shared with db.rs) ----
{
  const store = open(new Fake());
  await store.getGarden();
  const a = await store.createSubject("A", null);
  const b = await store.createSubject("B", null);
  const c = await store.createSubject("C", null);
  assert.deepEqual([a.color, b.color, c.color], [PIGMENTS[0], PIGMENTS[1], PIGMENTS[2]]);
  await store.deleteSubject(b.id);
  const d = await store.createSubject("D", null);
  assert.equal(d.color, PIGMENTS[1], "a deleted subject's colour is free again");
  await store.archiveSubject(a.id, true);
  const e = await store.createSubject("E", null);
  assert.equal(e.color, PIGMENTS[3], "an archived subject's colour stays taken");
  const many = open(new Fake());
  await many.getGarden();
  const colors: string[] = [];
  for (let i = 0; i < 9; i++) colors.push((await many.createSubject(`S${i}`, null)).color);
  assert.deepEqual(colors, [...PIGMENTS, PIGMENTS[0]], "the ninth wraps to the least used, the first");
  const lower = open(new Fake());
  await lower.getGarden();
  await lower.createSubject("x", null, PIGMENTS[0].toLowerCase());
  assert.equal((await lower.createSubject("y", null)).color, PIGMENTS[1], "colours are compared without case");
  ok("colours: the least used of the palette among live subjects (archived ones count), without case; a tie goes to the first");
}

/** Storage that fails as a browser's can: a getter that throws (blocked), or writes that throw (full), from now or for some keys. */
class Broken extends Fake {
  blockReads = false;
  full = false;
  refuse: (key: string) => boolean = () => false;
  override getItem(key: string): string | null {
    if (this.blockReads) throw new Error("SecurityError: The operation is insecure.");
    return super.getItem(key);
  }
  override setItem(key: string, value: string): void {
    if (this.full || this.refuse(key)) throw new Error("QuotaExceededError: The quota has been exceeded.");
    super.setItem(key, value);
  }
}
/** Runs `fn` with console.warn counted and kept quiet. */
async function warnings(fn: () => Promise<void>): Promise<number> {
  const warn = console.warn;
  let n = 0;
  console.warn = () => {
    n++;
  };
  try {
    await fn();
  } finally {
    console.warn = warn;
  }
  return n;
}

// ---- 12b. The same inputs fail the same way as in the Rust half (db.rs): wording, and the order things are checked in ----
{
  const store = open(new Fake());
  await store.getGarden();
  const sec = await store.createSection("S");
  // Colours are trimmed and kept, as Rust keeps them.
  const f = await store.createSubject("f", null, " #a63a2b ");
  assert.equal(f.color, "#a63a2b", "a colour with spaces around it is trimmed");
  assert.equal((await store.updateSubject(f.id, { color: "\t#1F6B52 " })).color, "#1F6B52");
  // Checked as Rust checks: name, colour, then the section or the subject.
  await rejects(store.createSubject("", "nope", "red"), /name is needed/, "create: the name first");
  await rejects(store.createSubject("g", "nope", "red"), /Colours look like #A63A2B/, "create: the colour before the section");
  await rejects(store.createSubject("g", "nope"), /^That section is gone\.$/, "create: then the section");
  await rejects(store.updateSubject("nope", { name: "", color: "red" }), /name is needed/, "update: the name before the subject");
  await rejects(store.updateSubject("nope", { color: "red" }), /Colours look like/, "update: the colour before the subject");
  await rejects(store.updateSubject("nope", { sectionId: "nope" }), /^That subject is gone\.$/, "update: the subject before the section");
  await rejects(store.updateSubject(f.id, { sectionId: "nope" }), /^That section is gone\.$/, "update: a missing section");
  await rejects(store.renameSection("nope", ""), /name is needed/, "rename: the name before the section");
  await rejects(store.renameSection("nope", "T"), /^That section is gone\.$/, "rename: then the section");
  await rejects(store.deleteSection("nope"), /^That section is gone\.$/, "delete: a missing section");
  await rejects(store.archiveSubject("nope", true), /^That subject is gone\.$/, "archive: a missing subject");
  await rejects(store.deleteSubject("nope"), /^That subject is gone\.$/, "delete: a missing subject");
  await rejects(store.mergeSubjects(f.id, f.id), /^A subject cannot merge into itself\.$/, "merge: into itself");
  await rejects(store.mergeSubjects("nope", f.id), /^That subject is gone\.$/, "merge: a missing subject");
  // Reorder: the kind first (as the command parses it), then repeats, then the section, then each id.
  await rejects(store.reorder("plants" as Kind, [f.id, f.id]), /^Unknown kind\.$/, "reorder: an unknown kind before a repeat");
  await rejects(store.reorder("subjects", [f.id, f.id], "nope"), /^The list repeats an item\.$/, "reorder: a repeat before the section");
  await rejects(store.reorder("subjects", ["nope"], "nope"), /^That section is gone\.$/, "reorder: the section before the ids");
  await rejects(store.reorder("sections", ["nope"]), /^That section is gone\.$/, "reorder: an unknown section");
  await rejects(store.restore("plants" as Kind, f.id), /^Unknown kind\.$/, "restore: an unknown kind");
  await store.reorder("section" as Kind, [sec.id]);
  await store.reorder("subject" as Kind, [f.id], sec.id);
  assert.equal((await store.getGarden()).subjects.find((s) => s.id === f.id)?.sectionId, sec.id, "the singular kinds are taken, as Kind::parse takes them");
  // Merge: only the subject merged away must not be running; merging into the running one is allowed, and its session keeps ticking for it.
  const g = await store.createSubject("g", null);
  await store.startSession(f.id);
  await rejects(store.mergeSubjects(f.id, g.id), /^Stop the session first\.$/, "merge: the running subject away");
  for (let m = 0; m < 10; m++) after(store, TICK_MS);
  const kept = await store.mergeSubjects(g.id, f.id);
  assert.equal(kept.id, f.id, "merged into the running subject");
  after(store, TICK_MS);
  await store.stopSession();
  assert.equal((await store.getGarden()).subjects.find((s) => s.id === f.id)?.points, 11, "which kept every tick");
  // Settings: the key trimmed; device_id refused in any case; lengths and the count capped, with Rust's words.
  await store.setSetting(" motion ", "paused");
  assert.equal((await store.getSettings()).motion, "paused", "a key is trimmed");
  await rejects(store.setSetting("DEVICE_ID", "x"), /^That setting cannot be changed\.$/, "device_id in any case");
  await rejects(store.setSetting("k".repeat(65), "x"), /^That setting is too long or empty\.$/, "a key past 64");
  await rejects(store.setSetting("k", "v".repeat(4097)), /^That setting is too long or empty\.$/, "a value past 4096");
  await store.setSetting("k".repeat(64), "v".repeat(4096));
  const have = Object.keys(await store.getSettings()).length;
  for (let i = have; i < 200; i++) await store.setSetting(`fill${i}`, "x");
  await rejects(store.setSetting("one-more", "x"), /^Too many settings\.$/, "at most 200 settings");
  await store.setSetting("motion", "running");
  assert.equal((await store.getSettings()).motion, "running", "a known key can still change at the cap");
  ok("errors: the same words and the same order of checks as db.rs; colours trimmed; merging into the running subject; settings capped");
}

// ---- 12c. Leaves by the store's clock (main.ts reads them with store.now(), not the page's clock) ----
{
  const store = open(new Fake());
  await store.getGarden();
  const s = await store.createSubject("Econ", null);
  await store.startSession(s.id);
  store.skip(130 * MIN);
  await store.stopSession();
  let subject = (await store.getGarden()).subjects[0];
  assert.equal(leafDensity(subject.week), 1, "two hours studied today: full leaves");
  store.skip(4 * DAY);
  subject = (await store.getGarden()).subjects[0];
  assert.ok(subject.lastStudiedAt !== null && subject.lastStudiedAt > t, "the session ended on the dev clock, ahead of the real one");
  assert.deepEqual(subject.week.slice(0, 4), [0, 0, 0, 0], "four days later by the store's clock: nothing in the last four days");
  assert.equal(leafDensity(subject.week), 0.08, "so bare twigs");
  ok("leaves: the store's week is on its own clock, so a skipped dev clock thins them");
}

// ---- 13. Storage that cannot be read or written: the store never throws and runs in memory ----
{
  let warned = await warnings(async () => {
    const blocked = new Broken();
    blocked.blockReads = true;
    blocked.full = true;
    const store = open(blocked);
    assert.equal(store.persistent, false, "blocked storage: in memory");
    const g = await store.getGarden(42);
    assert.equal(g.seed, 42);
    const s = await store.createSubject("Econ", null);
    await store.startSession(s.id);
    for (let m = 0; m < 11; m++) after(store, TICK_MS);
    assert.equal((await store.stopSession()).counted, true);
    assert.equal((await store.getGarden()).totalPoints, 11, "the whole flow works in memory");
    store.skip(MIN);
  });
  assert.equal(warned, 1, "one warning, not one a call");

  warned = await warnings(async () => {
    const full = new Broken();
    full.full = true;
    const store = open(full);
    assert.equal(store.persistent, false, "full storage: in memory");
    await store.createSubject("A", null);
    await store.setSetting("motion", "paused");
    assert.equal((await store.getGarden()).subjects.length, 1);
    assert.equal(full.getItem(DB_KEY), null, "nothing written");
  });
  assert.equal(warned, 1);

  warned = await warnings(async () => {
    // Storage that fills up later: what was saved stays, and newer rows in memory are never replaced by the older ones stored.
    const later = new Broken();
    const store = open(later);
    await store.getGarden();
    await store.createSubject("A", null);
    assert.equal(store.persistent, true);
    later.full = true;
    await store.createSubject("B", null);
    assert.equal(store.persistent, false);
    await store.createSubject("C", null);
    assert.deepEqual((await store.getGarden()).subjects.map((x) => x.name), ["A", "B", "C"], "memory keeps every change");
    later.full = false;
    const reopened = open(later);
    assert.deepEqual((await reopened.getGarden()).subjects.map((x) => x.name), ["A"], "storage keeps what was saved");
  });
  assert.equal(warned, 1);
  ok("storage: blocked or full, the store never throws, runs in memory, warns once, and never lets older stored rows replace newer ones");
}

// ---- 14. Rows that cannot be read are copied aside before anything is written over them ----
{
  for (const bad of ["not json {", '{"version":2,"sections":[]}', "null", "[]"]) {
    const disk = new Fake();
    disk.setItem(DB_KEY, bad);
    let store: DevStore | undefined;
    const warned = await warnings(async () => {
      store = open(disk);
    });
    assert.equal(warned, 1, "one warning");
    assert.equal(disk.getItem(`${BAD_KEY}${t}`), bad, `copied aside as found: ${bad}`);
    assert.equal(store?.persistent, true);
    assert.equal(JSON.parse(disk.getItem(DB_KEY) ?? "{}").version, 1, "then the store starts afresh");
  }
  // The copy cannot be written: the rows are left as they are and the store runs in memory.
  const disk = new Broken();
  disk.setItem(DB_KEY, "not json {");
  disk.refuse = (key) => key.startsWith(BAD_KEY);
  await warnings(async () => {
    const store = open(disk);
    assert.equal(store.persistent, false);
    await store.createSubject("A", null);
    assert.equal((await store.getGarden()).subjects.length, 1, "it still works in memory");
  });
  assert.equal(disk.getItem(DB_KEY), "not json {", "the unreadable rows are never written over");
  assert.equal([...disk.map.keys()].filter((k) => k.startsWith(BAD_KEY)).length, 0);
  // Another tab leaves rows that cannot be read: they are copied aside and this tab's rows take their place.
  const shared = new Fake();
  const a = open(shared);
  await a.getGarden();
  await a.createSubject("A", null);
  shared.setItem(DB_KEY, "garbage");
  t += 1;
  await warnings(async () => {
    assert.deepEqual((await a.getGarden()).subjects.map((x) => x.name), ["A"]);
  });
  assert.equal(shared.getItem(`${BAD_KEY}${t}`), "garbage");
  assert.equal(JSON.parse(shared.getItem(DB_KEY) ?? "{}").subjects.length, 1);
  ok("unreadable rows: copied to tilth.dev.db.bad-<ms> first, then written over; if the copy fails, left alone and the store runs in memory");
}

// ---- 15. Two tabs on one storage: each reads the other's rows before it writes ----
{
  const disk = new Fake();
  let handles = 0;
  const cleared: unknown[] = [];
  const tab = (): DevStore =>
    new DevStore({
      storage: disk as KeyValue,
      clock: () => t,
      random: (n) => Uint8Array.from({ length: n }, (_, i) => (counter++ * 31 + i * 7) & 255),
      every: () => ++handles,
      clear: (h) => cleared.push(h),
    });
  const a = tab();
  await a.getGarden();
  const b = tab();
  const x = await a.createSubject("X", null);
  await b.createSubject("Y", null);
  await a.createSubject("Z", null);
  await b.setSetting("motion", "paused");
  const names = (await tab().getGarden()).subjects.map((s) => s.name).sort();
  assert.deepEqual(names, ["X", "Y", "Z"], "no tab writes back rows it had not seen");
  assert.equal((await a.getSettings()).motion, "paused", "nor settings");

  // A's session is closed by the restart rule when tab C opens; A's next tick must not undo that.
  const session = await a.startSession(x.id);
  assert.equal(handles, 1, "a timer runs while the session is open");
  for (let m = 0; m < 12; m++) after(a, TICK_MS);
  t += 30_000;
  const c = tab();
  const closed = JSON.stringify(JSON.parse(disk.getItem(DB_KEY) ?? "{}").sessions);
  t += 30_000;
  assert.equal(a.tick(), undefined, "A's tick finds its session closed and sends nothing");
  assert.deepEqual(cleared, [1], "and stops its timer");
  assert.equal(JSON.stringify(JSON.parse(disk.getItem(DB_KEY) ?? "{}").sessions), closed, "the close is not undone");
  const row = (raw(disk).sessions as { id: string; status: string; focusedS: number }[]).find((r) => r.id === session.id);
  assert.equal(row?.status, "planted");
  assert.equal(row?.focusedS, 12 * 60);
  await rejects(a.stopSession(), /No session is running/, "A's stop then finds nothing running");
  assert.equal((await c.getGarden()).totalPoints, 12, "the points earned stay, once");
  // A session one tab opened can be stopped from another, with what its last tick saved; the first lets it go at its next tick.
  await b.startSession(x.id);
  for (let m = 0; m < 10; m++) after(b, TICK_MS);
  const stopped = await a.stopSession();
  assert.equal(stopped.session.focusedS, 600);
  assert.equal(after(b, TICK_MS), undefined);
  assert.deepEqual(cleared, [1, 2]);
  assert.equal((await c.getGarden()).totalPoints, 22);
  ok("two tabs: every call reads the other tab's rows first; a tick whose session another tab closed lets it go and stops its timer");
}

// ==== P3: days, goals, multipliers, streaks (spec 2.5, "How P3 adds multipliers, goals and streaks") ====

const HOUR = 3_600_000;
/** A fake zone: the calendar of UTC shifted by `offsetMs`. */
const zone = (offsetMs: number) => (ms: number): Day => utcDate(ms + offsetMs);
/** Unix ms of a UTC wall time, for the fake clock. */
const at = (y: number, mo: number, d: number, h = 0, mi = 0, sec = 0): number => Date.UTC(y, mo - 1, d, h, mi, sec);
interface RawDaily {
  date: string;
  focusedS: number;
  goalS: number;
  streakDay: boolean;
  freezeUsed: boolean;
  updatedAt: number;
}
interface RawRun {
  id: string;
  sessionId: string;
  startedAt: number;
  endedAt: number;
  endedBy: string;
}
const p3 = (storage: Fake): { daily: Record<string, RawDaily>; runs: RawRun[]; events: { type: string; payload: string }[]; sessions: { id: string; subjectId: string; status: string; focusedS: number; points: number; startedAt: number; longestRunS?: number; days?: Record<string, number> }[]; subjects: { points: number }[]; tree: { totalPoints: number } } =>
  JSON.parse(storage.getItem(DB_KEY) ?? "{}");
/** A day row's seconds, goal, streak day and freeze, to compare at once. */
const rowOf = (row: RawDaily | undefined): unknown[] => (row ? [row.focusedS, row.goalS, row.streakDay, row.freezeUsed] : []);
/** Ticks every 60 s for `minutes` minutes. */
function study(store: DevStore, minutes: number): void {
  for (let m = 0; m < minutes; m++) after(store, TICK_MS);
}

// ---- P3.1 Dates ----
{
  assert.equal(dayNumber("1970-01-01"), 0);
  assert.equal(dayFromNumber(dayNumber("2026-12-21")), "2026-12-21");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01", "across a year");
  assert.equal(addDays("2028-03-01", -1), "2028-02-29", "a leap day");
  assert.equal(weekdayOf("2026-12-21"), 1, "2026-12-21 is a Monday");
  assert.equal(weekdayOf("2026-12-27"), 7, "and the 27th a Sunday");
  assert.equal(mondayOf("2026-12-27"), "2026-12-21", "weeks run Monday to Sunday");
  assert.equal(mondayOf("2026-12-21"), "2026-12-21");
  assert.equal(mondayOf("2027-01-02"), "2026-12-28", "a week across the year");
  assert.match(localDateOf(Date.now()), /^\d{4}-\d{2}-\d{2}$/, "the machine's calendar, as YYYY-MM-DD");
  assert.equal(localDateOf(new Date(2026, 11, 21, 23, 59).getTime()), "2026-12-21", "by the local fields");
  assert.throws(() => dayNumber("2026-1-2"), /Not a date/);
  ok("dates: YYYY-MM-DD calendar arithmetic, ISO weekdays, weeks from Monday, local fields");
}

// ---- P3.2 Goals ----
{
  assert.deepEqual(goalsFrom({}), [120, 120, 120, 120, 120, 60, 60], "2 h Monday to Friday, 1 h at the weekend");
  assert.deepEqual([...DEFAULT_GOALS], [120, 120, 120, 120, 120, 60, 60]);
  assert.deepEqual(goalsFrom({ "goal.1": "0", "goal.7": "1440", "goal.3": "90" }), [0, 120, 90, 120, 120, 60, 1440], "set ones are taken, Monday first");
  assert.deepEqual(goalsFrom({ "goal.2": "abc", "goal.4": "1441" }), [120, 120, 120, 120, 120, 60, 60], "a value that is not a goal falls back to the default");
  for (const good of ["0", "1", "60", "1440", "0120", "0000"]) assert.equal(checkGoal(good), Number(good), `goal ${good}`);
  for (const bad of ["", "-1", "+5", " 60", "60 ", "1441", "1.5", "1e3", "abc", "\u0661\u0662", "99999999999999999999"]) assert.throws(() => checkGoal(bad), (e: unknown) => e instanceof Error && e.message === GOAL_ERROR, `goal ${JSON.stringify(bad)}`);
  assert.equal(GOAL_ERROR, "A goal is 0 to 1440 minutes.");
  assert.equal(goalWeekday("goal.1"), 1);
  assert.equal(goalWeekday("goal.7"), 7);
  for (const other of ["goal.0", "goal.8", "Goal.1", "goal.1 ", "goal.10", "goal"]) assert.equal(goalWeekday(other), null, `${other} is not a goal key`);
  ok("goals: goal.1 (Monday) to goal.7, whole minutes 0 to 1440 as ASCII digits; defaults 120 on weekdays and 60 at the weekend");
}

// ---- P3.3 Weights and one tick's credit ----
{
  assert.equal(minuteWeight(1, false), 1000);
  assert.equal(minuteWeight(25, false), 1000, "minute 25: no run bonus yet");
  assert.equal(minuteWeight(26, false), 1250, "x1.25 from minute 26");
  assert.equal(minuteWeight(1, true), 1100, "x1.1 with the goal met");
  assert.equal(minuteWeight(26, true), 1375, "both: x1.375");
  for (let m = 1; m < 400; m++) for (const g of [false, true]) assert.ok(minuteWeight(m, g) <= 1500 && Number.isInteger(minuteWeight(m, g)), "never above x1.5, whole thousandths");

  // weigh(prev, next, milli, share, goal): share = { otherS: other sessions' seconds on the day, minutes: this session's minutes credited on it so far }.
  const day = (otherS: number, minutes = 0) => ({ otherS, minutes });
  assert.deepEqual(weigh(0, 540, 0, day(0), 7200), { milli: 0, share: day(0), dayAddS: 0 }, "under 10 minutes: nothing, and nothing for the day");
  assert.deepEqual(weigh(540, 600, 0, day(0), 7200), { milli: 10_000, share: day(0, 10), dayAddS: 600 }, "minute 10: 10 minutes weighed at once, 600 s to the day");
  assert.deepEqual(weigh(590, 650, 0, day(0), 7200), { milli: 10_000, share: day(0, 10), dayAddS: 650 }, "a tick past minute 10 brings every second so far");
  assert.deepEqual(weigh(600, 660, 10_000, day(0, 10), 7200), { milli: 11_000, share: day(0, 11), dayAddS: 60 }, "then a minute at a time");
  assert.equal(pointsOf(11_999), 11, "points are the whole part");
  assert.equal(pointsOf(-5), 0);
  assert.equal(weigh(540, 600, 0, day(7200), 7200).milli, 11_000, "the 10 at once each get x1.1 when earlier sessions met the goal");
  // The goal is met during the 10 at once: minute k sees the other sessions' seconds plus 60 for each of this session's minutes before it.
  assert.equal(weigh(540, 600, 0, day(7020), 7200).milli, 3 * 1000 + 7 * 1100, "the bonus starts at the minute that finds the goal met exactly (7020 + 3 x 60 = 7200)");
  assert.equal(weigh(540, 600, 0, day(7019), 7200).milli, 4 * 1000 + 6 * 1100, "a second short: one minute later");
  assert.equal(weigh(540, 600, 0, day(0), 120).milli, 2 * 1000 + 8 * 1100, "a 2-minute goal on a fresh day: the session's own minutes 1 and 2 meet it, so minutes 3 to 10 get x1.1");
  assert.equal(weigh(600, 660, 10_800, day(0, 10), 120).milli, 10_800 + 1100, "and minute 11 too");
  // Seconds past the session's last whole minute do not count toward the bonus: 6560 + 10 x 60 = 7160, though the day's row holds 6560 + 650 = 7210.
  assert.equal(weigh(650, 710, 10_000, day(6560, 10), 7200).milli, 11_000, "minute 11 is weighed on whole minutes");
  assert.equal(weigh(710, 770, 11_000, day(6560, 11), 7200).milli, 12_100, "and minute 12 finds 7220: the bonus");
  assert.equal(weigh(1500, 1560, 25_000, day(0, 25), 7200).milli, 25_000 + 1250, "minute 26: x1.25");
  assert.equal(weigh(1500, 1560, 25_000, day(5700, 25), 7200).milli, 25_000 + 1375, "minute 26 with the goal met: x1.375");
  assert.equal(weigh(600, 660, 10_000, day(99_999, 10), 0).milli, 11_000, "a rest day (goal 0) never gives the goal bonus");
  assert.deepEqual(weigh(660, 840, 11_000, day(0, 11), 7200), { milli: 14_000, share: day(0, 14), dayAddS: 180 }, "a long gap credits each minute in it");
  assert.deepEqual(weigh(700, 650, 11_000, day(0, 11), 7200), { milli: 11_000, share: day(0, 11), dayAddS: 0 }, "nothing taken back");
  // After local midnight the new day's share starts from its own other seconds and 0 minutes; the minute count of the session runs on.
  assert.equal(weigh(1500, 1560, 25_000, day(0, 0), 60).milli, 25_000 + 1250, "the new day's goal is checked against the new day only");
  const tick = (before: number, after: number, milli: number, goalMet: boolean) => weigh(before, after, milli, day(goalMet ? 7200 : 0, 0), 7200);
  // A whole session of ticks, no goal: 25 at 1, then x1.25.
  let milli = 0;
  for (let s = 0; s < 90 * 60; s += 60) milli = tick(s, s + 60, milli, false).milli;
  assert.equal(milli, 25_000 + 65 * 1250);
  assert.equal(Math.floor(milli / 1000), 106, "90 minutes: 106 points");
  // Points are the whole part of the sum, never rounded twice: 4 minutes at x1.375 are 5.5, so 5 points, and the next makes 6.875, so 6.
  let m2 = 25_000;
  const pts: number[] = [];
  for (let s = 1500; s < 1500 + 5 * 60; s += 60) {
    m2 = tick(s, s + 60, m2, true).milli;
    pts.push(Math.floor(m2 / 1000));
  }
  assert.deepEqual(pts, [26, 27, 29, 30, 31], "26.375, 27.75, 29.125, 30.5, 31.875");
  ok("weights: 1000, 1250 from minute 26, x1.1 with the goal met, 1375 both, never past 1500; the 10 at once weighed one by one; points are the sum's whole part");
}

// ---- P3.4 Day rows ----
{
  const fresh = addToDay(undefined, "2026-12-21", 600, 900);
  assert.deepEqual(fresh, { row: { date: "2026-12-21", focusedS: 600, goalS: 900, streakDay: false, freezeUsed: false }, reached: false });
  const reached = addToDay(fresh.row, "2026-12-21", 300, 1);
  assert.deepEqual(reached, { row: { date: "2026-12-21", focusedS: 900, goalS: 900, streakDay: true, freezeUsed: false }, reached: true }, "a kept row keeps its goal; reached once");
  assert.equal(addToDay(reached.row, "2026-12-21", 60, 900).reached, false, "and not again");
  assert.equal(addToDay(undefined, "2026-12-21", 9999, 0).row.streakDay, false, "a rest day is never a streak day");
  assert.deepEqual(regoal(fresh.row, 600), { ...fresh.row, goalS: 600, streakDay: true }, "a lowered goal makes it a streak day");
  assert.deepEqual(regoal(reached.row, 3600), { ...reached.row, goalS: 3600, streakDay: false }, "a raised one can unmake it");
  ok("day rows: a new row takes the goal set now, a kept one keeps its own; reaching the goal is seen once; today's goal can change");
}

// ---- P3.5 The streak walk ----
{
  const goals = [60, 60, 60, 60, 60, 0, 0];
  const met = (date: string, extra: Partial<DayRow> = {}): DayRow => ({ date, focusedS: 3600, goalS: 3600, streakDay: true, freezeUsed: false, ...extra });
  const short = (date: string, extra: Partial<DayRow> = {}): DayRow => ({ date, focusedS: 600, goalS: 3600, streakDay: false, freezeUsed: false, ...extra });
  // 2027-01-04 is a Monday; 01-09 and 01-10 the weekend (rest days by these goals).
  assert.deepEqual(streakOf("2027-01-06", [], goals), { current: 0, best: 0, freezeLeft: 1, freezes: [] }, "a new garden: 0, not broken");
  assert.deepEqual(streakOf("2027-01-06", [met("2027-01-04"), met("2027-01-05")], goals), { current: 2, best: 2, freezeLeft: 1, freezes: [] }, "today not yet a streak day: no break");
  assert.equal(streakOf("2027-01-06", [met("2027-01-04"), met("2027-01-05"), met("2027-01-06")], goals).current, 3, "today counts once reached");
  assert.equal(streakOf("2027-01-11", [met("2027-01-07"), met("2027-01-08")], goals).current, 2, "a weekend of rest days neither counts nor breaks");
  // A missed Wednesday: the week's freeze covers it, without adding.
  const frozen = streakOf("2027-01-08", [met("2027-01-04"), met("2027-01-05"), met("2027-01-07")], goals);
  assert.deepEqual(frozen, { current: 3, best: 3, freezeLeft: 0, freezes: ["2027-01-06"] }, "a freeze keeps the streak without adding to it");
  const withRow = streakOf("2027-01-08", [met("2027-01-04"), met("2027-01-05"), { date: "2027-01-06", focusedS: 0, goalS: 3600, streakDay: false, freezeUsed: true }, met("2027-01-07")], goals);
  assert.deepEqual(withRow, { current: 3, best: 3, freezeLeft: 0, freezes: [] }, "once written the freeze is read back, not written again");
  // Two misses in one week: the second breaks it.
  const twice = streakOf("2027-01-07", [met("2027-01-04"), short("2027-01-05"), met("2027-01-06")], goals);
  assert.deepEqual(twice.freezes, ["2027-01-05"]);
  assert.equal(twice.current, 2, "a short day takes the freeze too, its row kept");
  const broken = streakOf("2027-01-08", [met("2027-01-04"), short("2027-01-05"), short("2027-01-06")], goals);
  assert.deepEqual(broken, { current: 0, best: 1, freezeLeft: 0, freezes: ["2027-01-05"] }, "two misses in one week break it");
  // Nothing to save: no freeze is used.
  const nothing = streakOf("2027-01-08", [short("2027-01-04"), short("2027-01-05")], goals);
  assert.deepEqual(nothing, { current: 0, best: 0, freezeLeft: 1, freezes: [] }, "a freeze is not used with nothing to save");
  // A new week brings a new freeze.
  const weeks = streakOf("2027-01-14", [met("2027-01-04"), met("2027-01-05"), met("2027-01-07"), met("2027-01-08"), met("2027-01-11"), met("2027-01-13")], goals);
  assert.deepEqual(weeks, { current: 6, best: 6, freezeLeft: 0, freezes: ["2027-01-06", "2027-01-12"] }, "one freeze a week");
  // Best: the longest run over the history.
  const best = streakOf("2027-01-20", [met("2027-01-04"), met("2027-01-05"), met("2027-01-06"), met("2027-01-07"), short("2027-01-11"), short("2027-01-12"), met("2027-01-19")], goals);
  assert.equal(best.best, 4, "the best streak");
  assert.equal(best.current, 1);
  assert.deepEqual(best.freezes, ["2027-01-08", "2027-01-11"], "Friday the 8th took its week's freeze, Monday the 11th the next; Tuesday broke it");
  // Days with no row use the goal set now: a weekday made a rest day no longer breaks.
  assert.equal(streakOf("2027-01-08", [met("2027-01-04"), met("2027-01-07")], [60, 0, 0, 60, 60, 0, 0]).current, 2, "rest days by the goals set now");
  assert.equal(streakOf("2027-01-08", [met("2027-01-04"), { ...short("2027-01-05"), goalS: 0 }, met("2027-01-07")], [60, 60, 0, 60, 60, 0, 0]).current, 2, "a row's own goal 0 is a rest day");
  // Days before the first counted day never count and never break, even a freeze row is not made for them.
  assert.deepEqual(streakOf("2027-01-20", [met("2027-01-19")], goals), { current: 1, best: 1, freezeLeft: 1, freezes: [] });
  // Rows after today (a clock set back) are left out of the walk.
  assert.equal(streakOf("2027-01-05", [met("2027-01-04"), met("2027-01-09")], goals).current, 1);
  // The past days given a row with the goal they have now, so a later change never rewrites them (streak::unrowed).
  assert.deepEqual(unrowedDays("2026-12-21", []), [], "nothing counted yet: nothing to pin");
  const rowsFrom = (list: [string, number, boolean][]): DayRow[] => list.map(([date, f, freezeUsed]) => ({ date, focusedS: f, goalS: 7200, streakDay: false, freezeUsed }));
  const pinned = unrowedDays("2026-12-21", rowsFrom([["2026-12-10", 0, true], ["2026-12-14", 1800, false], ["2026-12-16", 0, true], ["2026-12-19", 3600, false], ["2026-12-23", 3600, false]]));
  assert.deepEqual(pinned, ["2026-12-15", "2026-12-17", "2026-12-18", "2026-12-20"], "from the first counted day (not a freeze row with no time), before today");
  ok("streak: today counts once reached and never breaks; rest days skip; one freeze a week keeps a missed day without adding; two misses break; best; past days pinned");
}

// ---- P3.6 A session's days and a subject's week ----
{
  const start = at(2026, 12, 21, 23, 40);
  const span = (from: number, secs: number, zoneOf: (ms: number) => Day) => splitByDay(from, from + secs * 1000, zoneOf);
  assert.deepEqual(span(start, 40 * 60, utcDate), [["2026-12-21", 1_200_000], ["2026-12-22", 1_200_000]], "split at local midnight, in ms");
  assert.deepEqual(span(start, 40 * 60, zone(-HOUR)), [["2026-12-21", 2_400_000]], "an hour west, all before midnight");
  assert.deepEqual(span(start, 40 * 60, zone(5.5 * HOUR)), [["2026-12-22", 2_400_000]], "five and a half hours east, all after");
  assert.deepEqual(span(start + 500, 120, utcDate), [["2026-12-21", 120_000]]);
  const odd = at(2026, 12, 21, 23, 59, 59) + 500;
  assert.deepEqual(span(odd, 61, utcDate), [["2026-12-21", 500], ["2026-12-22", 60_500]], "cut to the ms");
  const long = span(at(2026, 12, 20, 22), 50 * 3600, utcDate);
  assert.deepEqual(long.map(([, ms]) => ms), [7_200_000, 86_400_000, 86_400_000], "a long one over three days");
  assert.equal(long.reduce((a, [, b]) => a + b, 0), 50 * 3_600_000, "the days add up to the session");
  assert.deepEqual(span(start, 0, utcDate), []);
  assert.deepEqual(weekOf(new Map([["2026-12-21", 119_999], ["2026-12-20", 3_600_000], ["2026-12-15", 600_000], ["2026-12-14", 6_000_000]]), "2026-12-21"), [1, 60, 0, 0, 0, 0, 10], "today first, floor of each day's ms, 7 days");
  assert.equal(leafDensity(weekOf(new Map([["2026-12-21", 7_200_000]]), "2026-12-21")), 1, "two hours today: full leaves");
  assert.equal(leafDensity(weekOf(new Map([["2026-12-18", 7_200_000]]), "2026-12-21")), 0.08, "three days away: bare twigs");
  ok("days: a session's seconds split at local midnight by the zone given, adding up; the week is the last 7 days, today first, whole minutes");
}

// ---- P3.7 The store: the goal bonus, the goal event, rest days, goal changes ----
{
  t = at(2027, 1, 4, 9); // a Monday
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  const goals: Goal[] = [];
  await store.onGoal((g) => goals.push(g));
  await store.setSetting("goal.1", "15");
  let g = await store.getGarden();
  assert.deepEqual(g.goals, [15, 120, 120, 120, 120, 60, 60]);
  assert.deepEqual(g.today, { date: "2027-01-04", focusedS: 0, goalS: 900, streakDay: false }, "today with no row: the goal set now");
  assert.deepEqual(g.streak, { current: 0, best: 0, freezeLeft: 1 });
  const a = await store.createSubject("A", null);
  await store.startSession(a.id);
  study(store, 9);
  assert.equal(p3(disk).daily["2027-01-04"], undefined, "an open session adds nothing to its day before minute 10");
  study(store, 5);
  assert.equal(p3(disk).daily["2027-01-04"].focusedS, 840);
  assert.equal(goals.length, 0);
  const at15 = after(store, TICK_MS);
  assert.equal(at15?.pointsDelta, 1, "minute 15 has 840 s before it: no bonus");
  assert.deepEqual(goals, [{ date: "2027-01-04", focusedS: 900, goalS: 900 }], "the tick that reaches the goal sends it");
  study(store, 5);
  const session = (await store.getGarden()).openSession;
  // 15 at 1, then minutes 16 to 20 at x1.1: 20.5.
  assert.equal(session?.points, 20, "the goal bonus from the minute that finds it met");
  await store.stopSession();
  assert.equal(goals.length, 1, "once a day");
  g = await store.getGarden();
  assert.deepEqual(g.today, { date: "2027-01-04", focusedS: 1200, goalS: 900, streakDay: true });
  assert.deepEqual(g.streak, { current: 1, best: 1, freezeLeft: 1 });
  // A second session the same day: every minute after its goal is met has the bonus, the 10 at once included; no second event.
  await store.startSession(a.id);
  study(store, 10);
  assert.equal((await store.getGarden()).openSession?.points, 11, "the 10 at once at x1.1");
  await store.stopSession();
  assert.equal(goals.length, 1, "no second goal event that day");
  // A stop under 10 minutes adds nothing to the day.
  await store.startSession(a.id);
  study(store, 9);
  await store.stopSession();
  assert.equal((await store.getGarden()).today.focusedS, 1800, "a stopped session under 10 minutes adds nothing");
  // Raised past today's time and reached again: still no second event that date.
  await store.setSetting("goal.1", "040");
  assert.equal((await store.getSettings())["goal.1"], "40", "a goal is kept as plain digits");
  assert.equal((await store.getGarden()).today.streakDay, false);
  await store.startSession(a.id);
  study(store, 10);
  await store.stopSession();
  assert.deepEqual((await store.getGarden()).today, { date: "2027-01-04", focusedS: 2400, goalS: 2400, streakDay: true });
  assert.equal(goals.length, 1, "tilth://goal at most once a date");
  assert.equal(p3(disk).events.filter((e) => e.type === "goal").length, 1, "recorded in the events table");

  // Goals change today's row, never a past one; a lowered goal makes a streak day without an event.
  t = at(2027, 1, 5, 9); // Tuesday
  await store.startSession(a.id);
  study(store, 30);
  await store.stopSession();
  g = await store.getGarden();
  assert.deepEqual(g.today, { date: "2027-01-05", focusedS: 1800, goalS: 7200, streakDay: false });
  await store.setSetting("goal.1", "600");
  assert.equal(p3(disk).daily["2027-01-04"].goalS, 2400, "a past row keeps its goal");
  await store.setSetting("goal.2", "20");
  g = await store.getGarden();
  assert.deepEqual(g.today, { date: "2027-01-05", focusedS: 1800, goalS: 1200, streakDay: true }, "today's row takes its new goal");
  assert.equal(goals.length, 1, "lowering a goal sends no event");
  assert.deepEqual(g.streak, { current: 2, best: 2, freezeLeft: 1 });
  await store.setSetting("goal.2", "60");
  assert.equal((await store.getGarden()).today.streakDay, false, "raised past today's time: not a streak day");
  await rejects(store.setSetting("goal.2", "1441"), /^A goal is 0 to 1440 minutes\.$/, "a goal past a day");
  await rejects(store.setSetting(" goal.3 ", "-1"), /^A goal is 0 to 1440 minutes\.$/, "the key is trimmed first");
  await store.setSetting("goal.8", "anything");
  assert.equal(p3(disk).daily["2027-01-05"].goalS, 3600);
  // Reaching the raised goal again is a new moment of reaching it: the event comes from the stop's own last tick.
  await store.startSession(a.id);
  study(store, 29);
  t += 70_000;
  await store.stopSession();
  assert.deepEqual(goals.at(-1), { date: "2027-01-05", focusedS: 1800 + 29 * 60 + 70, goalS: 3600 }, "the goal event from stop's last tick");
  assert.equal(goals.length, 2);

  // A rest day: goal 0 is never a streak day and never gives the bonus; it neither counts nor breaks the streak.
  t = at(2027, 1, 6, 9); // Wednesday
  await store.setSetting("goal.3", "0");
  await store.startSession(a.id);
  study(store, 20);
  await store.stopSession();
  g = await store.getGarden();
  assert.deepEqual(g.today, { date: "2027-01-06", focusedS: 1200, goalS: 0, streakDay: false });
  assert.equal(p3(disk).sessions.at(-1)?.points, 20, "no goal bonus on a rest day");
  assert.equal(g.streak.current, 2, "a rest day neither counts nor breaks");
  assert.equal(goals.length, 2);
  ok("store goals: the bonus from the minute that finds the goal met; tilth://goal once a date, from a tick or a stop; rest days; goal changes reach only today");
}

// ---- P3.8 The store: across local midnight, freezes, runs ----
{
  t = at(2027, 1, 4, 23, 40); // Monday 23:40 UTC
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  await store.setSetting("goal.1", "15");
  await store.setSetting("goal.2", "30");
  const a = await store.createSubject("A", null);
  const s = await store.startSession(a.id);
  study(store, 40);
  const stopped = await store.stopSession();
  // Monday: the 10 at once at 23:50 and 9 more ticks to 23:59 (1140 s); the tick at 00:00 is Tuesday's. Monday's goal (900 s) is met from minute 16.
  const daily = p3(disk).daily;
  assert.deepEqual([daily["2027-01-04"].focusedS, daily["2027-01-04"].goalS, daily["2027-01-04"].streakDay], [1140, 900, true]);
  assert.deepEqual([daily["2027-01-05"].focusedS, daily["2027-01-05"].goalS, daily["2027-01-05"].streakDay], [1260, 1800, false], "each tick on the day it came, each day its own goal");
  // 10 + 5 at 1, minutes 16 to 19 at x1.1 (Monday), 20 to 25 at 1 and 26 to 40 at x1.25 (Tuesday, goal not met): 44.15.
  assert.equal(stopped.session.points, 44, "the goal bonus by each minute's own day");
  const g = await store.getGarden();
  assert.equal(g.today.date, "2027-01-05");
  assert.deepEqual(g.subjects[0].week, [21, 19, 0, 0, 0, 0, 0], "the week puts each minute on the day of the tick that counted it, as the days do");
  assert.equal(g.subjects[0].minutes7d, 40);
  assert.deepEqual(g.streak, { current: 1, best: 1, freezeLeft: 1 }, "Monday counts; Tuesday not yet");
  // The runs row and the longest run.
  const runs = p3(disk).runs;
  assert.equal(runs.length, 1);
  assert.match(runs[0].id, UUID7);
  assert.deepEqual([runs[0].sessionId, runs[0].startedAt, runs[0].endedAt, runs[0].endedBy], [s.id, s.startedAt, s.startedAt + 2400_000, "stop"]);
  assert.equal(p3(disk).sessions[0].longestRunS, 2400);

  // Tuesday fell short of its goal. Read on Wednesday, the week's freeze covers it (written lazily, when the garden is read) without adding.
  const goals: Goal[] = [];
  await store.onGoal((x) => goals.push(x));
  t = at(2027, 1, 6, 9);
  let g2 = await store.getGarden();
  assert.deepEqual(g2.streak, { current: 1, best: 1, freezeLeft: 0 }, "Tuesday kept by the freeze, adding nothing");
  assert.equal(p3(disk).daily["2027-01-05"].freezeUsed, true, "the missed day's row is marked");
  assert.equal(p3(disk).daily["2027-01-05"].focusedS, 1260, "and keeps its time");
  await store.setSetting("goal.3", "10");
  await store.startSession(a.id);
  study(store, 10);
  await store.stopSession();
  assert.deepEqual(goals, [{ date: "2027-01-06", focusedS: 600, goalS: 600 }]);
  g2 = await store.getGarden();
  assert.deepEqual(g2.streak, { current: 2, best: 2, freezeLeft: 0 }, "Wednesday adds");
  // Thursday is missed with the week's freeze gone: by Friday the streak is broken (Friday not yet studied does not break it, Thursday does).
  t = at(2027, 1, 8, 9);
  g2 = await store.getGarden();
  assert.deepEqual(g2.streak, { current: 0, best: 2, freezeLeft: 0 }, "two misses in one week break it");
  assert.deepEqual(rowOf(p3(disk).daily["2027-01-07"]), [0, 7200, false, false], "a missed day with no freeze gets a row only to keep its goal");
  // The next Tuesday: Monday was missed with nothing to save, so the new week's freeze is kept.
  t = at(2027, 1, 12, 9);
  g2 = await store.getGarden();
  assert.deepEqual(g2.streak, { current: 0, best: 2, freezeLeft: 1 }, "no freeze used with nothing to save");
  assert.equal(p3(disk).daily["2027-01-11"].freezeUsed, false);

  // The restart rule writes the runs row too, ended by "restart", discarded sessions included.
  const kept = await store.startSession(a.id);
  study(store, 12);
  const reopened = open(disk);
  await reopened.getGarden();
  const short = await reopened.startSession(a.id);
  after(reopened, 3 * MIN);
  open(disk);
  const byId = new Map(p3(disk).runs.map((r) => [r.sessionId, r]));
  assert.deepEqual([byId.get(kept.id)?.endedBy, byId.get(kept.id)?.endedAt], ["restart", kept.startedAt + 12 * 60_000]);
  assert.deepEqual([byId.get(short.id)?.endedBy, byId.get(short.id)?.endedAt], ["restart", short.startedAt + 3 * 60_000], "a discarded session has its run too");
  const rows = p3(disk).sessions;
  assert.deepEqual([rows.find((r) => r.id === kept.id)?.status, rows.find((r) => r.id === kept.id)?.longestRunS], ["planted", 720]);
  assert.deepEqual([rows.find((r) => r.id === short.id)?.status, rows.find((r) => r.id === short.id)?.longestRunS], ["discarded", 180]);
  assert.equal(p3(disk).runs.length, 4, "one run a closed session");
  ok("store days: a session across local midnight splits by tick, each minute weighed by its own day; freezes are written lazily; runs rows on close");
}

// ---- P3.9 A tick on a new local date applies the freezes due, with no read of the garden ----
{
  t = at(2027, 2, 1, 9); // a Monday
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  await store.setSetting("goal.1", "10");
  const a = await store.createSubject("A", null);
  await store.startSession(a.id);
  study(store, 10);
  await store.stopSession();
  // Tuesday is missed; on Wednesday at 23:50 a session starts, and its tick at midnight is Thursday's.
  t = at(2027, 2, 3, 23, 50);
  await store.startSession(a.id);
  assert.equal(p3(disk).daily["2027-02-02"], undefined, "no freeze yet: nothing has read the garden or ticked since Monday");
  after(store, TICK_MS);
  assert.equal(p3(disk).daily["2027-02-02"]?.freezeUsed, true, "the first tick on a new date covers Tuesday");
  study(store, 8);
  after(store, TICK_MS);
  assert.deepEqual(rowOf(p3(disk).daily["2027-02-03"]), [0, 7200, false, false], "Wednesday, missed with the freeze gone, keeps its goal and no time: its 9 minutes were not yet counted");
  assert.equal(p3(disk).daily["2027-02-04"].focusedS, 600, "the 10 at once on Thursday");
  await store.stopSession();
  assert.deepEqual((await store.getGarden()).streak, { current: 0, best: 1, freezeLeft: 0 });
  // The first tick after the store opens applies them too, with no read of the garden before it.
  t = at(2027, 2, 15, 9); // Monday, met
  const fresh = open(disk);
  await fresh.startSession(a.id);
  study(fresh, 10);
  await fresh.stopSession();
  t = at(2027, 2, 17, 9); // Wednesday; Tuesday had no study
  const later = open(disk);
  await later.startSession(a.id);
  assert.equal(p3(disk).daily["2027-02-16"], undefined);
  after(later, TICK_MS);
  assert.equal(p3(disk).daily["2027-02-16"]?.freezeUsed, true, "the store's first tick works the streak out and covers Tuesday");
  await later.stopSession();
  ok("freezes: the first tick after opening, and the first on each new date, apply them, so they never wait for a read of the garden");
}

// ---- P3.9b A subject's week follows the ticks; a goal change never rewrites a day that has passed (both as in db.rs) ----
{
  // The week: Monday 22:00 to 22:20, then the machine sleeps and the first tick is at Tuesday 08:00. Both halves count 2 minutes of the gap (P2's cap,
  // growth.rs take_gap), and both put a tick's seconds on the tick's day, so the week agrees with the days instead of laying the session out from its start.
  t = at(2027, 1, 4, 22);
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  const econ = await store.createSubject("Econ", null);
  const s = await store.startSession(econ.id);
  study(store, 20);
  t = at(2027, 1, 5, 8);
  after(store, 0);
  study(store, 20);
  await store.stopSession();
  const db = p3(disk);
  // A slept gap counts 2 minutes, as the app counts it.
  const gap = 120;
  assert.ok(at(2027, 1, 5, 8) - at(2027, 1, 4, 22, 20) > gap * 1000);
  assert.deepEqual([db.daily["2027-01-04"].focusedS, db.daily["2027-01-05"].focusedS], [1200, gap + 1200]);
  assert.deepEqual(db.sessions[0].days, { "2027-01-04": 1200, "2027-01-05": gap + 1200 }, "the session keeps each tick's seconds by day");
  let g = await store.getGarden();
  assert.deepEqual(g.subjects[0].week, [Math.floor((gap + 1200) / 60), 20, 0, 0, 0, 0, 0], "today's minutes on today, as today.focusedS has them");
  assert.equal(g.today.focusedS, gap + 1200);
  // Merged, the days go with the session.
  const math = await store.createSubject("Math", null);
  await store.mergeSubjects(econ.id, math.id);
  g = await store.getGarden();
  assert.deepEqual(g.subjects.find((x) => x.id === math.id)?.week.slice(0, 2), [Math.floor((gap + 1200) / 60), 20]);
  assert.equal(s.subjectId, econ.id);
  // A session from before P3 (no days of its own) is laid out on its span.
  const old = new Fake();
  t = at(2027, 1, 15, 8);
  const p2 = open(old);
  await p2.getGarden();
  const a = await p2.createSubject("A", null);
  const rows = JSON.parse(old.getItem(DB_KEY) ?? "{}");
  const start = at(2027, 1, 14, 23, 45);
  rows.sessions.push({ id: "p2", subjectId: a.id, source: "manual", startedAt: start, endedAt: start + 1_800_000, focusedS: 1800, points: 30, status: "planted", updatedAt: start, deletedAt: null, deviceId: "old" });
  rows.rev += 1;
  old.setItem(DB_KEY, JSON.stringify(rows));
  assert.deepEqual((await open(old).getGarden()).subjects[0].week, [15, 15, 0, 0, 0, 0, 0]);
  ok("week: each tick's counted seconds on the tick's day, kept on the session and moved by a merge; a session from before P3 by its span");
}
{
  // Goals 10 minutes Monday to Saturday, Sunday a rest day. Mon to Sat of week 1 and Mon to Fri of week 2 met; Saturday 16 missed.
  t = at(2027, 1, 4, 9);
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  for (let d = 1; d <= 6; d++) await store.setSetting(`goal.${d}`, "10");
  await store.setSetting("goal.7", "0");
  const econ = await store.createSubject("Econ", null);
  const studyOn = async (days: number[]): Promise<void> => {
    for (const d of days) {
      t = at(2027, 1, 4 + d, 10);
      await store.startSession(econ.id);
      study(store, 10);
      await store.stopSession();
    }
  };
  await studyOn([0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11]);
  t = at(2027, 1, 18, 9);
  const g = await store.getGarden();
  assert.deepEqual([g.streak.current, g.streak.best], [11, 11]);
  const frozen = () => Object.values(p3(disk).daily).filter((x) => x.freezeUsed).map((x) => x.date).sort();
  assert.deepEqual(frozen(), ["2027-01-16"]);
  for (const date of ["2027-01-10", "2027-01-17"]) assert.deepEqual(rowOf(p3(disk).daily[date]), [0, 0, false, false], `${date} keeps its rest day`);
  await store.setSetting("goal.7", "60");
  const again = await store.getGarden();
  assert.deepEqual(again.streak, g.streak, "a Sunday goal set now leaves the past Sundays rest days");
  assert.deepEqual(frozen(), ["2027-01-16"], "and writes no freeze into an old week");
  assert.equal(again.goals[6], 60);
  ok("goals: every past day from the first counted one keeps the goal it had, so a goal changed later never rewrites it");
}
{
  // A goal changed before anything has read the new day pins the days passed first.
  t = at(2027, 1, 4, 9);
  const disk = new Fake();
  const store = open(disk);
  await store.getGarden();
  for (let d = 1; d <= 6; d++) await store.setSetting(`goal.${d}`, "10");
  await store.setSetting("goal.7", "0");
  const econ = await store.createSubject("Econ", null);
  for (const d of [0, 1, 3, 4, 5]) {
    t = at(2027, 1, 4 + d, 10);
    await store.startSession(econ.id);
    study(store, 10);
    await store.stopSession();
  }
  assert.equal(p3(disk).daily["2027-01-06"].freezeUsed, true, "Wednesday took the week's freeze");
  t = at(2027, 1, 11, 9);
  assert.equal(p3(disk).daily["2027-01-10"], undefined, "nothing has run since Saturday");
  await store.setSetting("goal.7", "30");
  assert.deepEqual(rowOf(p3(disk).daily["2027-01-10"]), [0, 0, false, false], "Sunday pinned as the rest day it was, before the goal changed");
  const g = await store.getGarden();
  assert.deepEqual([g.streak.current, g.streak.best], [5, 5]);
  const count = Object.keys(p3(disk).daily).length;
  t += 2 * DAY;
  await store.setSetting("motion", "paused");
  assert.equal(Object.keys(p3(disk).daily).length, count, "any other setting writes no rows");
  ok("goals: changing one first gives the days passed their rows, with the goal they had");
}

// ---- P3.10 A seeded random history holds together ----
const byDateOf = (daily: Record<string, RawDaily>, date: string): RawDaily => {
  const row = daily[date];
  assert.ok(row, `a row for ${date}`);
  return row;
};
{
  let seed = 0x2545f491;
  const rand = (): number => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 2 ** 32;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];
  const seen = { days: 0, freezes: 0, events: 0, planted: 0, streak: 0 };
  for (const offset of [0, -5 * HOUR, 9.5 * HOUR]) {
    t = at(2027, 3, 1, 6);
    const localDate = zone(offset);
    const disk = new Fake();
    let store = open(disk, localDate);
    await store.getGarden();
    // The model: each tick's counted seconds go to the tick's own local day.
    const model = new Map<string, number>();
    let shown = 0;
    let events: Goal[] = [];
    const hear = async (s: DevStore): Promise<void> => {
      await s.onTick((tick) => {
        const counted = (x: number): number => (x >= COUNT_FROM_S ? x : 0);
        const day = localDate(s.now());
        model.set(day, (model.get(day) ?? 0) + counted(tick.focusedS) - counted(shown));
        shown = tick.focusedS;
      });
      await s.onGoal((g) => events.push(g));
    };
    await hear(store);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await store.createSubject(`S${i}`, null)).id);
    for (let step = 0; step < 1500; step++) {
      const r = rand();
      const g = await store.getGarden();
      if (g.openSession) {
        if (r < 0.94) after(store, 30_000 + Math.floor(rand() * 60_000));
        else if (r < 0.985) {
          t += Math.floor(rand() * 90_000);
          await store.stopSession();
          shown = 0;
        } else {
          // A quit: the next launch closes the session where its last tick left it.
          t += 60_000;
          store = open(disk, localDate);
          await hear(store);
          shown = 0;
        }
      } else if (r < 0.5) {
        const live = g.subjects.filter((s) => !s.archived).map((s) => s.id);
        if (live.length) await store.startSession(pick(live));
        shown = 0;
      } else if (r < 0.75) t += Math.floor(rand() * 16 * HOUR);
      else if (r < 0.8) await store.setSetting(`goal.${1 + Math.floor(rand() * 7)}`, String(pick([0, 5, 10, 15, 20, 30])));
      else if (r < 0.88) ids.push((await store.createSubject(`S${ids.length}`, null)).id);
      else if (r < 0.94 && g.subjects.length > 1) {
        const [from, into] = [pick(g.subjects), pick(g.subjects)];
        if (from.id !== into.id) await store.mergeSubjects(from.id, into.id);
      } else if (g.subjects.length > 1) await store.deleteSubject(pick(g.subjects).id);
    }
    if ((await store.getGarden()).openSession) await store.stopSession();
    const final = await store.getGarden();
    const db = p3(disk);
    const subjectSum = db.subjects.reduce((sum, x) => sum + x.points, 0);
    assert.equal(subjectSum, db.tree.totalPoints, "the subjects' points, deleted ones included, add up to the tree's total");
    assert.equal(db.sessions.reduce((sum, x) => sum + x.points, 0), db.tree.totalPoints, "and so do the sessions'");
    const days = Object.values(db.daily);
    for (const row of days) {
      assert.equal(row.focusedS, model.get(row.date) ?? 0, `the day ${row.date} holds each tick's counted seconds`);
      assert.equal(row.streakDay, row.goalS > 0 && row.focusedS >= row.goalS, "streak_day follows its row");
    }
    for (const [day, secs] of model) if (secs > 0) assert.ok(db.daily[day], `a day with counted time has a row (${day})`);
    const counted = db.sessions.filter((x) => x.status === "planted").reduce((sum, x) => sum + x.focusedS, 0);
    assert.equal(days.reduce((sum, x) => sum + x.focusedS, 0), counted, "the days add up to the planted sessions' seconds");
    assert.equal(new Set(events.map((e) => e.date)).size, events.length, "tilth://goal at most once a date");
    for (const e of events) {
      assert.ok(e.focusedS >= e.goalS && e.goalS > 0, "an event only for a goal met");
      assert.ok(byDateOf(db.daily, e.date).focusedS >= e.focusedS, "on a day with that much counted");
    }
    // One freeze a week at most, never on a day that met its goal.
    const weeksFrozen = days.filter((x) => x.freezeUsed).map((x) => mondayOf(x.date));
    assert.equal(new Set(weeksFrozen).size, weeksFrozen.length, "one freeze a week");
    for (const x of days) if (x.freezeUsed) assert.equal(x.streakDay, false);
    // The streak walked back from today, by the rows as they now stand, matches.
    const goalsNow = final.goals;
    const byDate = new Map(days.map((x) => [x.date, x]));
    const first = days.filter((x) => x.focusedS > 0).map((x) => x.date).sort()[0];
    let current = byDate.get(final.today.date)?.streakDay ? 1 : 0;
    for (let d = addDays(final.today.date, -1); first !== undefined && d >= first; d = addDays(d, -1)) {
      const row = byDate.get(d);
      if (row?.streakDay) current++;
      else if ((row ? row.goalS : goalsNow[weekdayOf(d) - 1] * 60) <= 0 || row?.freezeUsed) continue;
      else break;
    }
    assert.equal(final.streak.current, current, "the streak walked back from today agrees");
    assert.ok(final.streak.best >= final.streak.current);
    // Each session's days add up to its counted seconds, and all sessions' days to each day's row.
    const sessionsByDay = new Map<string, number>();
    for (const x of db.sessions) {
      const own = Object.entries(x.days ?? {});
      assert.equal(own.reduce((a, [, n]) => a + n, 0), x.status === "planted" ? x.focusedS : 0, "a session's days hold its counted seconds");
      for (const [d, n] of own) sessionsByDay.set(d, (sessionsByDay.get(d) ?? 0) + n);
    }
    for (const row of days) assert.equal(sessionsByDay.get(row.date) ?? 0, row.focusedS, `the sessions' days agree with the day ${row.date}`);
    // Each subject's week from its sessions' days: each tick's counted seconds on its own day.
    for (const subject of final.subjects) {
      const perDay = new Map<string, number>();
      for (const x of db.sessions) if (x.subjectId === subject.id && x.status === "planted") for (const [d, n] of Object.entries(x.days ?? {})) perDay.set(d, (perDay.get(d) ?? 0) + n * 1000);
      assert.deepEqual(subject.week, weekOf(perDay, final.today.date));
      assert.equal(subject.minutes7d, subject.week.reduce((a, b) => a + b, 0));
    }
    // Every past day from the first counted one has a row, so its goal is kept.
    for (let d = first; first !== undefined && d < final.today.date; d = addDays(d, 1)) assert.ok(byDate.has(d), `a row for the past day ${d}`);
    seen.days += days.length;
    seen.freezes += days.filter((x) => x.freezeUsed).length;
    seen.events += events.length;
    seen.planted += db.sessions.filter((x) => x.status === "planted").length;
    seen.streak = Math.max(seen.streak, final.streak.best);
    events = [];
  }
  assert.ok(seen.planted > 50 && seen.freezes > 0 && seen.events > 5 && seen.streak >= 3, `the history reaches what it checks: ${JSON.stringify(seen)}`);
  ok("random history (three zones): points add up; each day holds each tick's counted seconds; goal events once a date, only for goals met; one freeze a week; the streak agrees");
}

// ==== P4: plants, rarity, legendaries, animals (spec 2.3 "How P4 plants", 2.4 "How P4 unlocks animals") ====

interface RawPlant {
  id: string;
  sessionId: string;
  species: string;
  rarity: Rarity;
  slot: number;
  plantedAt: number;
  updatedAt: number;
  deletedAt: number | null;
  deviceId: string;
}
interface RawUnlock {
  id: string;
  kind: string;
  ref: string;
  at: number;
  deviceId: string;
}
interface RawSession {
  id: string;
  subjectId: string;
  status: string;
  focusedS: number;
  startedAt: number;
  endedAt: number | null;
  longestRunS?: number;
}
const p4 = (storage: Fake): { plants: RawPlant[]; unlocks: RawUnlock[]; sessions: RawSession[]; daily: Record<string, RawDaily>; settings: Record<string, string> } =>
  JSON.parse(storage.getItem(DB_KEY) ?? "{}");
const TWO32 = 2 ** 32;
/** The garden's total counted seconds, as the milestones and animals read it. */
const totalSOf = (storage: Fake): number => Object.values(p4(storage).daily).reduce((sum, r) => sum + r.focusedS, 0);

/** A dev store whose random bytes come from `queue` first (one entry per call), then from the usual counter. Lets a check choose a session's id. */
function openQueued(storage: Fake, queue: Uint8Array[], localDate: (ms: number) => Day = utcDate): DevStore {
  return new DevStore({
    storage,
    localDate,
    clock: () => t,
    random: (n) => queue.shift() ?? Uint8Array.from({ length: n }, (_, i) => (counter++ * 31 + i * 7) & 255),
  });
}
/** Random bytes that make uuidv7(ms, bytes) an id whose draws pass `test`. */
function bytesFor(ms: number, test: (id: string) => boolean): Uint8Array {
  for (let k = 0; k < 1_000_000; k++) {
    const bytes = Uint8Array.from({ length: 10 }, (_, i) => (i < 4 ? (k >>> (8 * i)) & 255 : (i * 37) & 255));
    if (test(uuidv7(ms, bytes))) return bytes;
  }
  throw new Error("no id found");
}
/** An id-like string (UUIDv7-shaped) numbered k, for searching draws in the pure rules. */
const idNumbered = (k: number): string => uuidv7(Date.UTC(2027, 0, 1) + k, Uint8Array.from({ length: 10 }, (_, i) => (k >>> ((i % 4) * 8)) & 255));
/** The first numbered id whose draws pass `test`. */
function idWhere(test: (d: { u1: number; u2: number }) => boolean): string {
  for (let k = 0; k < 1_000_000; k++) {
    const id = idNumbered(k);
    if (test(drawsFor(id))) return id;
  }
  throw new Error("no id found");
}
/** u1 as a share of 2^32, in percent (exact enough to pick ids by; the rules compare exactly). */
const pct = (u: number): number => (u * 100) / TWO32;

/** Writes rows as a garden from before P4 left them: sessions closed, days counted, no plants and no unlocks. */
function craft(storage: Fake, rows: { sessions: RawSession[]; daily?: RawDaily[]; settings?: Record<string, string>; plants?: RawPlant[] }): void {
  const device = "00000000-0000-7000-8000-000000000001";
  const subject = { id: "subject-1", updatedAt: 0, deletedAt: null, deviceId: device, sectionId: null, name: "Econ", color: "#A63A2B", sort: 0, archived: false, points: 0 };
  const sessions = rows.sessions.map((s) => ({ updatedAt: 0, deletedAt: null, deviceId: device, source: "manual", points: Math.floor(s.focusedS / 60), ...s }));
  const db: Record<string, unknown> = {
    rev: 1,
    by: "",
    version: 1,
    sections: [],
    subjects: [subject],
    sessions,
    tree: { id: "tree-1", seed: 7, totalPoints: sessions.reduce((sum, s) => sum + s.points, 0), updatedAt: 0, deviceId: device },
    settings: { device_id: device, ...(rows.settings ?? {}) },
    daily: Object.fromEntries((rows.daily ?? []).map((r) => [r.date, r])),
    runs: [],
    events: [],
  };
  if (rows.plants) db.plants = rows.plants;
  storage.setItem(DB_KEY, JSON.stringify(db));
}
/** A day row that met a 10-minute goal with `focusedS` counted seconds. */
const metDay = (date: Day, focusedS: number): RawDaily => ({ date, focusedS, goalS: 600, streakDay: true, freezeUsed: false, updatedAt: 0 });

// ---- P4.1 FNV-1a and hash32 against the vectors shared with the Rust half ----
{
  const vectors = JSON.parse(readFileSync(new URL("./fixtures/p4-vectors.json", import.meta.url), "utf8")) as {
    sessions: { id: string; fnv: number; u1: number; u2: number }[];
    texts: { text: string; fnv: number }[];
    hash32: { a: number; b: number; hash: number }[];
  };
  assert.ok(vectors.sessions.length >= 20 && vectors.texts.length > 0 && vectors.hash32.length > 0, "the vectors are there");
  for (const v of vectors.texts) assert.equal(fnv1a32(v.text), v.fnv, `FNV-1a over UTF-8: ${JSON.stringify(v.text)}`);
  // Known FNV-1a 32 values, so the fixture itself is right.
  assert.equal(fnv1a32(""), 0x811c9dc5);
  assert.equal(fnv1a32("a"), 0xe40c292c);
  assert.equal(fnv1a32("foobar"), 0xbf9cf968);
  for (const v of vectors.hash32) assert.equal(hash32(v.a, v.b), v.hash, `hash32(${v.a}, ${v.b})`);
  for (const v of vectors.sessions) {
    assert.match(v.id, UUID7);
    assert.deepEqual(drawsFor(v.id), { h: v.fnv, u1: v.u1, u2: v.u2 }, `the draws of ${v.id}`);
    assert.equal(v.u1, hash32(v.fnv, 1));
    assert.equal(v.u2, hash32(v.fnv, 2));
  }
  // The Rust half's roll vectors (src-tauri/tests/fixtures/p4-rolls.json, ids either side of every cut): the same plant here. Read unconditionally, as
  // plants.rs's include_str! does, and held to the same count (more than 100), so a missing or emptied file fails here instead of checking nothing.
  const rollsUrl = new URL("../src-tauri/tests/fixtures/p4-rolls.json", import.meta.url);
  const rollsFile = JSON.parse(readFileSync(rollsUrl, "utf8")) as { rolls: { sessionId: string; longestRunS: number; epicsThisWeek: number; rarity: string; species: string }[] };
  assert.ok(Array.isArray(rollsFile.rolls) && rollsFile.rolls.length > 100, `p4-rolls.json holds more than 100 roll vectors (it has ${rollsFile.rolls?.length ?? 0})`);
  let rolls = 0;
  for (const r of rollsFile.rolls) {
    assert.deepEqual(rollPlant(r.sessionId, r.longestRunS, r.epicsThisWeek), { species: r.species, rarity: r.rarity }, `the Rust half's roll vector ${JSON.stringify(r)}`);
    rolls++;
  }
  assert.equal(rolls, rollsFile.rolls.length);
  ok(`p4 hash: FNV-1a 32 over UTF-8 and hash32 match scripts/fixtures/p4-vectors.json, shared with the Rust half; ${rolls} of its roll vectors agree`);
}

// ---- P4.2 The catalogues ----
{
  const c = SPECIES_CATALOG;
  assert.equal(c.species.length, 24, "24 species");
  assert.equal(new Set(c.species.map((s) => s.id)).size, 24, "ids are unique");
  const count = (r: Rarity): number => c.species.filter((s) => s.rarity === r).length;
  assert.deepEqual(RARITIES.map(count), [6, 6, 5, 4, 3], "6 common, 6 uncommon, 5 rare, 4 epic, 3 legendary");
  for (const s of c.species) assert.ok(Number.isInteger(s.weight) && s.weight > 0, `${s.id}: a whole weight above 0`);
  assert.deepEqual(c.oddsOrder, ["common", "uncommon", "rare", "epic"]);
  assert.deepEqual(c.odds.map((r) => r.minRunS), [0, 1500, 3600, 5400], "rows from 0, 25, 60 and 90 minutes");
  for (const r of c.odds) {
    assert.equal(r.percent.length, 4);
    assert.equal(r.percent.reduce((a, b) => a + b, 0), 100, "each row adds to 100");
  }
  assert.deepEqual(c.odds.map((r) => r.percent), [[85, 15, 0, 0], [62, 30, 8, 0], [45, 37, 18, 0], [35, 35, 22, 8]], "the table of spec 2.3");
  assert.equal(c.epicPerWeek, 2);
  assert.deepEqual(c.milestones.map((m) => [m.kind, m.at, m.species]), [["streak", 30, "phoenix-lily"], ["hours", 100, "glasswing-sapling"], ["hours", 250, "comet-vine"]]);
  for (const m of c.milestones) assert.equal(c.species.find((s) => s.id === m.species)?.rarity, "legendary");
  const a = ANIMAL_CATALOG;
  assert.deepEqual(a.animals.map((x) => [x.id, x.hours]), [["snail", 1], ["butterfly", 5], ["rabbit", 10], ["bird", 20], ["cat", 40], ["fox", 75], ["owl", 100]]);
  assert.equal(a.maxDefault, 3);
  assert.equal(a.maxLimit, 5);
  assert.ok(!a.animals.some((x) => c.species.some((s) => s.id === x.id)), "no animal shares an id with a species");
  ok("p4 catalogues: 24 species by rarity with whole weights, the odds of spec 2.3, the milestones, the animals and their hours");
}

// ---- P4.3 The odds rows at each boundary, and the rarity cuts ----
{
  assert.equal(oddsRowFor(0).minRunS, 0);
  assert.equal(oddsRowFor(1499).minRunS, 0, "1499 s: the first row");
  assert.equal(oddsRowFor(1500).minRunS, 1500, "1500 s: from 25 minutes");
  assert.equal(oddsRowFor(3599).minRunS, 1500);
  assert.equal(oddsRowFor(3600).minRunS, 3600, "from 60 minutes");
  assert.equal(oddsRowFor(5399).minRunS, 3600);
  assert.equal(oddsRowFor(5400).minRunS, 5400, "from 90 minutes");
  assert.equal(oddsRowFor(1e9).minRunS, 5400);
  // The exact cuts: u1 * 100 < c * 2^32.
  for (const row of SPECIES_CATALOG.odds) {
    let c = 0;
    for (let i = 0; i < 4; i++) {
      c += row.percent[i];
      if (row.percent[i] === 0 || c === 100) continue;
      const cut = Math.ceil((c * TWO32) / 100);
      assert.equal(rarityOf(cut - 1, row), SPECIES_CATALOG.oddsOrder[i], `just under ${c}% in the row from ${row.minRunS} s`);
      assert.notEqual(rarityOf(cut, row), SPECIES_CATALOG.oddsOrder[i], `at ${c}% in the row from ${row.minRunS} s`);
    }
    assert.equal(rarityOf(0, row), "common");
    assert.equal(rarityOf(TWO32 - 1, row), SPECIES_CATALOG.oddsOrder[row.percent.findLastIndex((p) => p > 0)], "the top of the range is the last rarity with a chance");
  }
  assert.equal(rarityOf(3650722201, oddsRowFor(0)), "common", "u1 = floor(0.85 * 2^32) is still common");
  assert.equal(rarityOf(3650722202, oddsRowFor(0)), "uncommon");
  // Sessions whose u1 lands on either side of a cut that moves between rows: the same id rolls differently a second apart.
  const roll = (id: string, s: number): Rarity => rollPlant(id, s, 0).rarity;
  const a = idWhere(({ u1 }) => pct(u1) >= 62 && pct(u1) < 85);
  assert.deepEqual([roll(a, 1499), roll(a, 1500)], ["common", "uncommon"], "62% to 85%: common under 25 minutes, uncommon from 25");
  const b = idWhere(({ u1 }) => pct(u1) >= 85 && pct(u1) < 92);
  assert.deepEqual([roll(b, 1499), roll(b, 1500)], ["uncommon", "uncommon"]);
  const r = idWhere(({ u1 }) => pct(u1) >= 92);
  assert.deepEqual([roll(r, 1499), roll(r, 1500)], ["uncommon", "rare"], "past 92%: rare from 25 minutes");
  const c = idWhere(({ u1 }) => pct(u1) >= 45 && pct(u1) < 62);
  assert.deepEqual([roll(c, 3599), roll(c, 3600)], ["common", "uncommon"], "45% to 62%: common under 60 minutes, uncommon from 60");
  const d = idWhere(({ u1 }) => pct(u1) >= 82 && pct(u1) < 92);
  assert.deepEqual([roll(d, 3599), roll(d, 3600)], ["uncommon", "rare"], "82% to 92%: rare from 60 minutes");
  const e = idWhere(({ u1 }) => pct(u1) >= 92);
  assert.deepEqual([roll(e, 5399), roll(e, 5400)], ["rare", "epic"], "past 92%: epic only from 90 minutes");
  const f = idWhere(({ u1 }) => pct(u1) >= 35 && pct(u1) < 45);
  assert.deepEqual([roll(f, 5399), roll(f, 5400)], ["common", "uncommon"], "35% to 45%: uncommon from 90 minutes");
  const g = idWhere(({ u1 }) => pct(u1) >= 70 && pct(u1) < 82);
  assert.deepEqual([roll(g, 5399), roll(g, 5400)], ["uncommon", "rare"], "70% to 82%: rare from 90 minutes");
  // Over many ids the shares follow the row.
  const tally = new Map<Rarity, number>();
  for (let k = 0; k < 20_000; k++) {
    const x = rollPlant(idNumbered(k), 5400, 0).rarity;
    tally.set(x, (tally.get(x) ?? 0) + 1);
  }
  for (const [rarity, p] of [["common", 35], ["uncommon", 35], ["rare", 22], ["epic", 8]] as const) {
    assert.ok(Math.abs(((tally.get(rarity) ?? 0) / 20_000) * 100 - p) < 1.5, `about ${p}% ${rarity} from 90 minutes`);
  }
  ok("p4 odds: the row is the last whose minRunS <= the run (1499/1500, 3599/3600, 5399/5400 s); exact cuts at u1 * 100 < c * 2^32; ids either side of each cut");
}

// ---- P4.4 The species weight cuts ----
{
  const custom: SpeciesCatalog = {
    ...SPECIES_CATALOG,
    species: [
      { id: "a", name: "A", rarity: "rare", weight: 1 },
      { id: "x", name: "X", rarity: "common", weight: 5 },
      { id: "b", name: "B", rarity: "rare", weight: 2 },
      { id: "c", name: "C", rarity: "rare", weight: 3 },
    ],
  };
  // W = 6: a for u2 * 6 < 2^32, b below 3 * 2^32, c the rest.
  assert.equal(speciesOf("rare", 0, custom), "a");
  assert.equal(speciesOf("rare", 715827882, custom), "a", "floor(2^32 / 6) is still the first");
  assert.equal(speciesOf("rare", 715827883, custom), "b");
  assert.equal(speciesOf("rare", 2147483647, custom), "b");
  assert.equal(speciesOf("rare", 2147483648, custom), "c", "2^31 is exactly half: the third");
  assert.equal(speciesOf("rare", TWO32 - 1, custom), "c");
  // The real catalogue: equal weights split the range evenly, in catalogue order.
  for (const rarity of RARITIES) {
    const pool = SPECIES_CATALOG.species.filter((s) => s.rarity === rarity);
    for (let i = 0; i < pool.length; i++) {
      const from = Math.ceil((i * TWO32) / pool.length);
      assert.equal(speciesOf(rarity, from, SPECIES_CATALOG), pool[i].id, `${rarity}: the ${i}th share starts at ${from}`);
      if (from > 0) assert.equal(speciesOf(rarity, from - 1, SPECIES_CATALOG), pool[i - 1].id);
    }
  }
  assert.throws(() => speciesOf("epic", 0, custom), /No species/);
  ok("p4 species: the first whose cumulative weight c has u2 * W < c * 2^32, in catalogue order, at the exact cuts");
}

// ---- P4.5 The epic cap: a third epic in a local week plants a rare; a new week, Monday by local time, resets it ----
{
  const plantAt = (ms: number, rarity: Rarity = "epic"): PlantLike => ({ species: "starbloom", rarity, plantedAt: ms });
  // 2027-03-01 is a Monday.
  const mon = at(2027, 3, 1, 10);
  const plants = [plantAt(mon), plantAt(mon + DAY), plantAt(mon + 2 * DAY, "rare"), plantAt(mon - DAY), { ...plantAt(mon + 3 * DAY), deletedAt: 5 }];
  assert.equal(epicsInWeek(plants, mon + 6 * DAY, utcDate), 2, "two live epics this week: rare ones, last week's and deleted ones do not count");
  assert.equal(epicsInWeek(plants, mon + 7 * DAY, utcDate), 0, "next Monday starts afresh");
  assert.equal(capEpic("epic", 2), "rare");
  assert.equal(capEpic("epic", 1), "epic");
  assert.equal(capEpic("rare", 5), "rare");
  // Sunday/Monday in local time: 9.5 h east of UTC, Monday 00:30 local is still Sunday in UTC.
  const east = zone(9.5 * HOUR);
  const sundayUtc = at(2027, 3, 7, 15, 0);
  assert.equal(east(sundayUtc), "2027-03-08");
  assert.equal(epicsInWeek(plants, sundayUtc, east), 0, "local Monday: a new week");
  assert.equal(epicsInWeek(plants, sundayUtc, utcDate), 2, "the same moment is Sunday in UTC: the old week");
  const epicId = idWhere(({ u1 }) => pct(u1) >= 92);
  const base = { sessionId: epicId, longestRunS: 5400, plants, legendaries: true, bestStreak: 0, totalS: 0 };
  assert.equal(choosePlant({ ...base, plantedAt: sundayUtc, localDate: utcDate }).rarity, "rare", "a third epic in the week becomes a rare");
  assert.equal(choosePlant({ ...base, plantedAt: sundayUtc, localDate: utcDate }).species, speciesOf("rare", drawsFor(epicId).u2), "its species from the rares, by u2");
  assert.equal(choosePlant({ ...base, plantedAt: sundayUtc, localDate: east }).rarity, "epic", "in the new local week it stays epic");

  // The same through the dev store: three 90-minute sessions whose ids roll epic, in one zone 9.5 h east of UTC.
  const run = async (localDate: (ms: number) => Day, starts: number[]): Promise<Planted[]> => {
    const queue: Uint8Array[] = [];
    const disk = new Fake();
    t = at(2027, 3, 1, 0);
    const store = openQueued(disk, queue, localDate);
    await store.getGarden();
    const econ = await store.createSubject("Econ", null);
    const out: Planted[] = [];
    for (const start of starts) {
      t = start;
      queue.push(bytesFor(t, (id) => pct(drawsFor(id).u1) >= 92));
      const s = await store.startSession(econ.id);
      assert.ok(pct(drawsFor(s.id).u1) >= 92, "the session rolls epic");
      study(store, 90);
      const stopped = await store.stopSession();
      assert.ok(stopped.planted);
      assert.equal(stopped.planted.plantedAt, start + 90 * MIN, "planted at the session's end");
      out.push(stopped.planted);
    }
    return out;
  };
  // Local Tue and Wed; then one ending local Sunday 23:50; then one ending local Monday 01:20 (still Sunday in UTC).
  const starts = [at(2027, 3, 2, 0), at(2027, 3, 3, 0), at(2027, 3, 7, 12, 50), at(2027, 3, 7, 14, 20)];
  assert.deepEqual((await run(east, starts)).map((p) => p.rarity), ["epic", "epic", "rare", "epic"], "east: the third is capped, the fourth starts a new local week");
  assert.deepEqual((await run(utcDate, starts)).map((p) => p.rarity), ["epic", "epic", "rare", "rare"], "UTC: the fourth is still in the old week");
  ok("p4 epic cap: two live epics a local week (Monday to Sunday by planted_at's local date); the third rolls a rare; a new local week resets");
}

// ---- P4.6 Legendaries: owed by milestones, planted once each, in order, in place of the roll ----
{
  const none = new Set<string>();
  assert.deepEqual(owedLegendaries(29, 100 * 3600 - 1, none), [], "nothing reached");
  assert.deepEqual(owedLegendaries(30, 0, none), ["phoenix-lily"], "a best streak of 30");
  assert.deepEqual(owedLegendaries(0, 100 * 3600, none), ["glasswing-sapling"], "exactly 100 hours");
  assert.deepEqual(owedLegendaries(31, 250 * 3600, none), ["phoenix-lily", "glasswing-sapling", "comet-vine"], "in milestone order");
  assert.deepEqual(owedLegendaries(31, 250 * 3600, new Set(["glasswing-sapling"])), ["phoenix-lily", "comet-vine"], "one planted is owed no more");
  const id = idNumbered(3);
  const base = { sessionId: id, longestRunS: 600, plantedAt: at(2027, 3, 1), localDate: utcDate, bestStreak: 40, totalS: 300 * 3600 };
  assert.deepEqual(choosePlant({ ...base, plants: [], legendaries: true }), { species: "phoenix-lily", rarity: "legendary", slot: 0 });
  assert.deepEqual(choosePlant({ ...base, plants: [], legendaries: false }), { ...rollPlant(id, 600, 0), slot: 0 }, "the backfill owes none");
  const deleted: PlantLike = { species: "phoenix-lily", rarity: "legendary", plantedAt: 0, deletedAt: 1 };
  assert.equal(choosePlant({ ...base, plants: [deleted], legendaries: true }).species, "glasswing-sapling", "a deleted plant of the species still counts as planted");

  // Through the dev store: a garden from before P4 with a 30-day streak and 102.5 hours owes two at once, planted over the next two sessions.
  const disk = new Fake();
  t = at(2027, 4, 1, 9);
  const daily = Array.from({ length: 30 }, (_, i) => metDay(addDays("2027-04-01", -30 + i), 12_300));
  const old = { id: "0190a000-0000-7000-8000-00000000000a", subjectId: "subject-1", status: "planted", focusedS: 900, startedAt: at(2027, 3, 20, 9), endedAt: at(2027, 3, 20, 9, 15) };
  craft(disk, { sessions: [old], daily });
  const store = open(disk);
  let db = p4(disk);
  assert.equal(db.plants.length, 1, "the old session is backfilled");
  assert.deepEqual([db.plants[0].species, db.plants[0].rarity], [rollPlant(old.id, 0, 0).species, rollPlant(old.id, 0, 0).rarity], "by its roll (no longest run before P3: the first row), owing no legendary");
  const heard: Planted[] = [];
  await store.onPlanted((p) => heard.push(p));
  const g = await store.getGarden();
  assert.equal(g.streak.best, 30);
  const out: (Planted | null)[] = [];
  for (const minutes of [10, 5, 12, 11]) {
    await store.startSession("subject-1");
    study(store, minutes);
    out.push((await store.stopSession()).planted);
    t += HOUR;
  }
  assert.deepEqual(out.map((p) => p && [p.species, p.rarity, p.slot, p.isNew]), [
    ["phoenix-lily", "legendary", 1, true],
    null,
    ["glasswing-sapling", "legendary", 2, true],
    [rollPlant(out[3]?.sessionId ?? "", 660, 0).species, rollPlant(out[3]?.sessionId ?? "", 660, 0).rarity, 3, out[3]?.species !== db.plants[0].species],
  ], "the streak's first, then the hours', then the roll; a session under 10 minutes plants nothing");
  assert.deepEqual(heard, out.filter((p) => p !== null), "tilth://planted carries each plant Stop reports");
  db = p4(disk);
  assert.equal(db.plants.filter((p) => p.rarity === "legendary").length, 2, "each legendary once");
  ok("p4 legendaries: owed in milestone order (best streak 30, 100 h, 250 h, exact), planted once each in place of the roll, two owed over two sessions");
}

// ---- P4.7 Planting: under 10 minutes nothing, the launch close plants silently, slots never reused, isNew the first time only ----
{
  const disk = new Fake();
  t = at(2027, 5, 3, 9);
  let store = open(disk);
  await store.getGarden();
  const econ = await store.createSubject("Econ", null);
  const heard: Planted[] = [];
  await store.onPlanted((p) => heard.push(p));
  await store.startSession(econ.id);
  study(store, 9);
  t += 59_000;
  const short = await store.stopSession();
  assert.equal(short.counted, false);
  assert.equal(short.planted, null, "9 min 59 s plants nothing");
  assert.equal(p4(disk).plants.length, 0);
  // The launch close: an open session that reached 10 minutes is planted at its last tick's end when the store opens again, with no event.
  const s = await store.startSession(econ.id);
  study(store, 12);
  t += 5 * HOUR;
  store = open(disk);
  await store.onPlanted((p) => heard.push(p));
  let db = p4(disk);
  assert.equal(db.plants.length, 1, "the launch close plants");
  assert.deepEqual([db.plants[0].sessionId, db.plants[0].slot, db.plants[0].plantedAt], [s.id, 0, s.startedAt + 12 * MIN]);
  assert.deepEqual([db.plants[0].species, db.plants[0].rarity], [rollPlant(s.id, 720, 0).species, rollPlant(s.id, 720, 0).rarity]);
  assert.deepEqual(db.unlocks.filter((u) => u.kind === "species").map((u) => [u.ref, u.at]), [[db.plants[0].species, db.plants[0].plantedAt]], "found at planted_at");
  // An open session under 10 minutes is discarded at launch and plants nothing.
  await store.startSession(econ.id);
  study(store, 4);
  store = open(disk);
  assert.equal(p4(disk).plants.length, 1);
  // A deleted plant keeps its slot: the next plant takes the slot after it.
  const raw0 = JSON.parse(disk.getItem(DB_KEY) ?? "{}");
  raw0.plants[0].deletedAt = t;
  disk.setItem(DB_KEY, JSON.stringify(raw0));
  store = open(disk);
  await store.onPlanted((p) => heard.push(p));
  const g0 = await store.getGarden();
  assert.equal(g0.plants.length, 0, "get_garden lists live plants only");
  const seen = new Set<string>([db.plants[0].species]);
  const news: boolean[] = [];
  for (let i = 0; i < 14; i++) {
    await store.startSession(econ.id);
    study(store, 10 + (i % 3));
    const p = (await store.stopSession()).planted;
    assert.ok(p);
    assert.equal(p.slot, i + 1, "slots go on after every plant, deleted ones included");
    assert.equal(p.isNew, !seen.has(p.species), "isNew only the first time a species is planted");
    news.push(p.isNew);
    seen.add(p.species);
    t += 3 * HOUR;
  }
  assert.ok(news.includes(false) && news.includes(true), "both a new species and a repeat were seen");
  db = p4(disk);
  assert.equal(new Set(db.unlocks.filter((u) => u.kind === "species").map((u) => u.ref)).size, db.unlocks.filter((u) => u.kind === "species").length, "one unlock a species");
  const g = await store.getGarden();
  assert.deepEqual(g.plants.map((p) => p.slot), Array.from({ length: 14 }, (_, i) => i + 1), "get_garden: live plants in slot order");
  assert.deepEqual(Object.keys(g.plants[0]).sort(), ["id", "plantedAt", "rarity", "sessionId", "slot", "species"]);
  assert.ok(g.plants.every((p) => UUID7.test(p.id)));
  for (let i = 1; i < g.unlocks.length; i++) assert.ok(g.unlocks[i - 1].at < g.unlocks[i].at || (g.unlocks[i - 1].at === g.unlocks[i].at && g.unlocks[i - 1].ref <= g.unlocks[i].ref), "unlocks by at, then ref");
  assert.ok(heard.length === 14, "Stop sent tilth://planted each time; the launch close sent none");
  // Merging, archiving and deleting subjects leave plants and unlocks alone.
  const math = await store.createSubject("Math", null);
  const before = JSON.stringify([p4(disk).plants, p4(disk).unlocks]);
  await store.mergeSubjects(econ.id, math.id);
  await store.archiveSubject(math.id, true);
  await store.deleteSubject(math.id);
  assert.equal(JSON.stringify([p4(disk).plants, p4(disk).unlocks]), before, "subjects never touch plants or unlocks");
  ok("p4 planting: under 10 minutes nothing; the launch close plants with no event; slots never reused; isNew the first time; unlocks by at then ref");
}

// ---- P4.8 The backfill of gardens from before P4: idempotent, in ended_at order (ties by id), the epic cap, no legendaries ----
{
  const disk = new Fake();
  t = at(2027, 6, 1, 12);
  const end = at(2027, 5, 10, 10);
  const session = (id: string, endedAt: number, focusedS: number, status = "planted", longestRunS?: number): RawSession => ({ id, subjectId: "subject-1", status, focusedS, startedAt: endedAt - focusedS * 1000, endedAt, ...(longestRunS === undefined ? {} : { longestRunS }) });
  // Ids that roll epic from 90 minutes, so the cap shows in the backfill too.
  const epics: string[] = [];
  for (let k = 0; epics.length < 3; k++) if (pct(drawsFor(idNumbered(k)).u1) >= 92) epics.push(idNumbered(k));
  const rows = [
    session("c-late", end + 3 * DAY, 700),
    session(epics[0], end + 1 * HOUR, 5400, "planted", 5400),
    session("b-tie", end, 800),
    session("a-tie", end, 900),
    session("gone", end - DAY, 300, "discarded"),
    session(epics[1], end + 2 * HOUR, 5400, "planted", 5400),
    session(epics[2], end + 3 * HOUR, 5400, "planted", 5400),
  ];
  // 300 hours and a 30-day streak: the backfill still owes no legendary.
  const daily = Array.from({ length: 30 }, (_, i) => metDay(addDays("2027-05-01", i), 36_000));
  craft(disk, { sessions: rows, daily });
  const store = open(disk);
  const db = p4(disk);
  assert.deepEqual(db.plants.map((p) => p.sessionId), ["a-tie", "b-tie", epics[0], epics[1], epics[2], "c-late"], "in ended_at order, ties by id; discarded ones plant nothing");
  assert.deepEqual(db.plants.map((p) => p.slot), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(db.plants.map((p) => p.plantedAt), [end, end, end + HOUR, end + 2 * HOUR, end + 3 * HOUR, end + 3 * DAY], "planted at ended_at");
  assert.deepEqual(db.plants.slice(2, 5).map((p) => p.rarity), ["epic", "epic", "rare"], "the epic cap holds in the backfill");
  assert.ok(!db.plants.some((p) => p.rarity === "legendary"), "the backfill owes no legendaries");
  // Species unlocks at each species' first planted_at.
  const first = new Map<string, number>();
  for (const p of db.plants) if (!first.has(p.species)) first.set(p.species, p.plantedAt);
  assert.deepEqual(new Map(db.unlocks.filter((u) => u.kind === "species").map((u) => [u.ref, u.at])), first);
  // Animals the total already passes unlock at open, at now.
  assert.deepEqual(db.unlocks.filter((u) => u.kind === "animal").map((u) => [u.ref, u.at]), ANIMAL_CATALOG.animals.map((a) => [a.id, t]), "every animal 300 hours reach, at the open");
  const g = await store.getGarden();
  assert.equal(g.plants.length, 6);
  // Opening again changes nothing.
  const kept = disk.getItem(DB_KEY);
  open(disk);
  const again = p4(disk);
  assert.deepEqual([again.plants, again.unlocks], [db.plants, db.unlocks], "idempotent");
  assert.ok(kept !== null);
  // The first legendary comes with the next planted session.
  await store.startSession("subject-1");
  study(store, 10);
  const p = (await store.stopSession()).planted;
  assert.deepEqual(p && [p.species, p.slot], ["phoenix-lily", 6]);
  // A garden from before P4 left with an open session: the backfill comes first, then the launch close, which may owe a legendary.
  const disk2 = new Fake();
  craft(disk2, { sessions: [session("z-old", end, 700), { id: "y-open", subjectId: "subject-1", status: "open", focusedS: 660, startedAt: end + DAY, endedAt: null }], daily });
  open(disk2);
  assert.deepEqual(p4(disk2).plants.map((x) => [x.sessionId, x.slot, x.rarity === "legendary" ? x.species : "rolled"]), [["z-old", 0, "rolled"], ["y-open", 1, "phoenix-lily"]]);
  ok("p4 backfill: once, in ended_at order (ties by id), the roll and the epic cap, no legendaries, before the launch close; animals unlock at open");
}

// ---- P4.9 Animals unlock at exactly their mark, once, from a tick or from Stop ----
{
  const disk = new Fake();
  t = at(2027, 7, 5, 8);
  let store = open(disk);
  await store.getGarden();
  const econ = await store.createSubject("Econ", null);
  const animals = (): [string, number][] => p4(disk).unlocks.filter((u) => u.kind === "animal").map((u) => [u.ref, u.at]);
  await store.startSession(econ.id);
  study(store, 59);
  assert.equal(totalSOf(disk), 3540);
  assert.deepEqual(animals(), [], "not at 59 minutes");
  after(store, TICK_MS);
  assert.equal(totalSOf(disk), 3600);
  assert.deepEqual(animals(), [["snail", t]], "the snail at exactly 1 hour, at that tick");
  study(store, 30);
  store = open(disk);
  assert.deepEqual(animals().map(([id]) => id), ["snail"], "once: later ticks and opening again add nothing");
  // From Stop: the stop's last tick reaches 5 hours.
  await store.startSession(econ.id);
  const need = 5 * 3600 - totalSOf(disk);
  study(store, need / 60 - 1);
  assert.deepEqual(animals().map(([id]) => id), ["snail"]);
  t += 60_000;
  const stopped = await store.stopSession();
  assert.ok(stopped.planted);
  assert.equal(totalSOf(disk), 5 * 3600);
  assert.deepEqual(animals().slice(1), [["butterfly", t]], "the butterfly with the stop that reached it");
  assert.deepEqual(animalsReached(5 * 3600 - 1, new Set()), ["snail"]);
  assert.deepEqual(animalsReached(5 * 3600, new Set(["snail"])), ["butterfly"]);
  assert.deepEqual(animalsReached(100 * 3600, new Set()), ANIMAL_CATALOG.animals.map((a) => a.id));
  ok("p4 animals: unlocked at exactly their mark (total counted seconds >= hours * 3600), once, by the tick or the stop that reached it");
}

// ---- P4.9b Decorations (P7b, spec 2.5): earned by hours as animals are ----
{
  // The catalogue: ids of its own, marks above 0 and rising, and with the animals exactly one thing every 10 hours from 10 to 250 (plants.rs check_decorations).
  const all = DECOR_CATALOG.decorations;
  assert.equal(all.length, 21);
  assert.equal(new Set(all.map((d) => d.id)).size, all.length, "ids are unique");
  for (const [i, d] of all.entries()) {
    assert.ok(d.id !== "" && d.name !== "" && Number.isInteger(d.hours) && d.hours > (all[i - 1]?.hours ?? 0), `${d.id}: a mark above the one before`);
    assert.ok(!ANIMAL_CATALOG.animals.some((a) => a.id === d.id) && !SPECIES_CATALOG.species.some((s) => s.id === d.id), `${d.id} names one thing`);
  }
  for (let mark = 10; mark <= 250; mark += 10) assert.equal([...ANIMAL_CATALOG.animals, ...all].filter((x) => x.hours === mark).length, 1, `one thing at ${mark} hours`);
  assert.equal(all.filter((d) => d.name === "Lantern").length, 16);
  assert.ok(decorRank("bench") === 0 && decorRank("lantern-2") < decorRank("lantern-10") && decorRank("lantern-16") < decorRank("statue"));
  // What each total has brought, either side of every mark, shared with plants.rs.
  const { hours } = JSON.parse(readFileSync(new URL("./fixtures/p4-vectors.json", import.meta.url), "utf8")) as { hours: { totalS: number; animals: string[]; decor: string[] }[] };
  assert.ok(hours.length > 10);
  for (const v of hours) assert.deepEqual([animalsReached(v.totalS, new Set()), decorReached(v.totalS, new Set())], [v.animals, v.decor], `at ${v.totalS} s`);
  assert.deepEqual(decorReached(60 * 3600, new Set(["bench", "fence"])), ["lantern"], "never one already there");

  const decorOf = (storage: Fake): [string, number][] => p4(storage).unlocks.filter((u) => u.kind === "decor").map((u) => [u.ref, u.at]);
  const longAgo = "2027-05-01";
  t = at(2027, 7, 5, 8);
  // A tick: one second short, then the minute that passes 30 hours.
  const disk = new Fake();
  craft(disk, { sessions: [], daily: [metDay(longAgo, 30 * 3600 - 601)] });
  let store = open(disk);
  await store.startSession("subject-1");
  study(store, 10);
  assert.equal(totalSOf(disk), 30 * 3600 - 1);
  assert.deepEqual(decorOf(disk), [], "a second short");
  after(store, TICK_MS);
  const bench: [string, number][] = [["bench", t]];
  assert.deepEqual(decorOf(disk), bench, "the bench at the tick that reached 30 hours");
  study(store, 5);
  await store.stopSession();
  store = open(disk);
  assert.deepEqual((await store.getGarden()).unlocks.filter((u) => u.kind === "decor"), [{ kind: "decor", ref: "bench", at: bench[0][1] }]);
  assert.deepEqual(decorOf(disk), bench, "once: later ticks, the stop and opening again add nothing");
  // A stop.
  const stopped = new Fake();
  craft(stopped, { sessions: [], daily: [metDay(longAgo, 30 * 3600 - 600)] });
  store = open(stopped);
  await store.startSession("subject-1");
  study(store, 9);
  t += MIN;
  await store.stopSession();
  assert.deepEqual(decorOf(stopped), [["bench", t]], "from the stop that reached it");
  // An inbox session of 31 hours, planted: one credit past the bench, the cat and the lantern, to the fence's 60 exactly. It earns nothing while it waits.
  const waiting = new Fake();
  const focusedS = 31 * 3600;
  craft(waiting, { sessions: [{ id: "long", subjectId: "subject-1", status: "inbox", focusedS, startedAt: t - 40 * HOUR, endedAt: t - 40 * HOUR + focusedS * 1000 }], daily: [metDay(longAgo, 29 * 3600)] });
  store = open(waiting);
  await store.getGarden();
  assert.deepEqual(decorOf(waiting), []);
  t += HOUR;
  await store.resolveInbox("long", "plant");
  assert.equal(totalSOf(waiting), 60 * 3600);
  assert.deepEqual(decorOf(waiting), [["bench", t], ["lantern", t], ["fence", t]], "several marks in one credit");
  assert.ok(p4(waiting).unlocks.some((u) => u.kind === "animal" && u.ref === "cat" && u.at === t));
  // A garden from before P7b: the animals it found long ago stay as they were, and the decorations come at the opening, once.
  const before = new Fake();
  craft(before, { sessions: [], daily: [metDay(longAgo, 120 * 3600)] });
  open(before);
  const rows = JSON.parse(before.getItem(DB_KEY) ?? "") as { unlocks: RawUnlock[] };
  rows.unlocks = rows.unlocks.filter((u) => u.kind !== "decor");
  const animals = structuredClone(rows.unlocks);
  assert.equal(animals.length, 7);
  before.setItem(DB_KEY, JSON.stringify(rows));
  t += DAY;
  open(before);
  const eight = ["bench", "lantern", "fence", "pond", "birdbath", "beehive", "lantern-2", "lantern-3"].map((id): [string, number] => [id, t]);
  assert.deepEqual(decorOf(before), eight, "those the hours reach, when it is opened");
  t += DAY;
  await open(before).getGarden();
  assert.deepEqual(decorOf(before), eight, "once");
  assert.deepEqual(p4(before).unlocks.filter((u) => u.kind === "animal"), animals);
  ok("p7b decorations: with the animals one thing every 10 hours to 250; earned at the mark by a tick, a stop or an inbox plant, several at once, never twice; an older garden's at its opening");
}

// ---- P4.10 animals.max ----
{
  const disk = new Fake();
  const store = open(disk);
  assert.equal((await store.getGarden()).animalsMax, 3, "default 3");
  for (const v of ["0", "5", "3", "05", "000"]) {
    await store.setSetting("animals.max", v);
    assert.equal((await store.getSettings())["animals.max"], String(Number(v)), "kept as plain digits");
    assert.equal((await store.getGarden()).animalsMax, Number(v));
  }
  await store.setSetting(" animals.max ", "4");
  assert.equal((await store.getGarden()).animalsMax, 4, "the key is trimmed, as every key is");
  for (const v of ["6", "-1", " 3", "3 ", "3.0", "", "x", "+2", "1e0", "99999999999999999999", "\u0663"]) {
    await rejects(store.setSetting("animals.max", v), /^The animal limit is 0 to 5\.$/, `animals.max ${JSON.stringify(v)}`);
  }
  await rejects(store.setSetting("animals.max", 3 as unknown as string), /value is text/, "a value that is not text");
  assert.equal((await store.getGarden()).animalsMax, 4, "a refused value changes nothing");
  assert.equal(checkAnimalsMax("2"), 2);
  assert.throws(() => checkAnimalsMax(2), new RegExp(ANIMALS_MAX_ERROR.replace(".", "\\.")));
  assert.equal(animalsMaxFrom({ "animals.max": "9" }), 3, "a stored value out of range reads as the default");
  assert.equal(animalsMaxFrom({}), 3);
  ok("p4 animals.max: 0 to 5 as ASCII digits (kept as plain digits), default 3; anything else fails with one message");
}

// ---- P4.11 A seeded random history holds together ----
{
  let seed = 0x6d2b79f5;
  const rand = (): number => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 2 ** 32;
  };
  const seen = { planted: 0, legendary: 0, epic: 0, capped: 0, launch: 0, animals: 0, decor: 0, lucky: 0 };
  for (const [offset, gapHours] of [[0, 14], [-7 * HOUR, 30], [9.5 * HOUR, 20]]) {
    t = at(2027, 1, 4, 7);
    const localDate = zone(offset);
    const disk = new Fake();
    // Some sessions are given ids that roll epic from 90 minutes, so weeks fill up with epics and the cap shows.
    const queue: Uint8Array[] = [];
    let store = openQueued(disk, queue, localDate);
    await store.getGarden();
    for (let d = 1; d <= 7; d++) await store.setSetting(`goal.${d}`, "20");
    const subject = (await store.createSubject("Econ", null)).id;
    // The model: total counted seconds after each tick, and when each animal's mark was crossed.
    let total = 0;
    let shown = 0;
    const crossed = new Map<string, number>();
    const earned = new Map<string, number>();
    const stops: Planted[] = [];
    const heard: Planted[] = [];
    const hear = async (s: DevStore): Promise<void> => {
      await s.onTick((tick) => {
        const counted = (x: number): number => (x >= COUNT_FROM_S ? x : 0);
        total += counted(tick.focusedS) - counted(shown);
        shown = tick.focusedS;
        for (const a of ANIMAL_CATALOG.animals) if (!crossed.has(a.id) && total >= a.hours * 3600) crossed.set(a.id, s.now());
        for (const d of DECOR_CATALOG.decorations) if (!earned.has(d.id) && total >= d.hours * 3600) earned.set(d.id, s.now());
      });
      await s.onPlanted((p) => heard.push(p));
    };
    await hear(store);
    for (let n = 0; n < 200; n++) {
      if (rand() < 0.3) queue.push(bytesFor(t, (id) => pct(drawsFor(id).u1) >= 92));
      await store.startSession(subject);
      queue.length = 0;
      shown = 0;
      const minutes = [4, 9, 10, 12, 30, 61, 95, 120, 150, 180][Math.floor(rand() * 10)];
      let done = 0;
      while (done < minutes) {
        const step = Math.min(minutes - done, 1 + Math.floor(rand() * 8));
        after(store, step * MIN);
        done += step;
      }
      if (rand() < 0.15) {
        // A quit: the next launch closes it.
        t += Math.floor(rand() * 4 * HOUR);
        store = openQueued(disk, queue, localDate);
        await hear(store);
        seen.launch++;
      } else {
        t += Math.floor(rand() * 50_000);
        const stopped = await store.stopSession();
        assert.equal(stopped.planted !== null, stopped.counted, "Stop plants exactly when the session counts");
        if (stopped.planted) stops.push(stopped.planted);
      }
      shown = 0;
      t += Math.floor(rand() * (rand() < 0.9 ? gapHours : 60) * HOUR);
    }
    const final = await store.getGarden();
    const db = p4(disk);
    const plantedSessions = db.sessions.filter((s) => s.status === "planted");
    // One plant per planted session, none for any other.
    assert.equal(db.plants.length, plantedSessions.length, "one plant per planted session");
    assert.equal(new Set(db.plants.map((p) => p.sessionId)).size, db.plants.length);
    for (const p of db.plants) {
      const s = db.sessions.find((x) => x.id === p.sessionId);
      assert.ok(s && s.status === "planted", "only planted sessions plant");
      assert.equal(p.plantedAt, s.endedAt, "planted at ended_at");
    }
    // Slots 0..n-1, distinct, in planting order.
    assert.deepEqual(db.plants.map((p) => p.slot), db.plants.map((_, i) => i), "slots 0..n-1, never reused");
    // Every plant is its roll with the epic cap over the plants before it and the luck of the visitor here then (spec 2.15, worked out again from the
    // rows that stood), or a legendary owed: each once, in milestone order.
    const runs = runOrder(p3(disk).runs) as unknown as (StretchRun & { sessionId: string })[];
    const legendaries = db.plants.filter((p) => p.rarity === "legendary").map((p) => p.species);
    for (const x of legendaries) assert.ok(SPECIES_CATALOG.milestones.some((m) => m.species === x), "a legendary only from a milestone");
    assert.equal(new Set(legendaries).size, legendaries.length, "each legendary once");
    db.plants.forEach((p, i) => {
      if (p.rarity === "legendary") return;
      const s = db.sessions.find((x) => x.id === p.sessionId) as RawSession;
      const epicsBefore = epicsInWeek(db.plants.slice(0, i), p.plantedAt, localDate);
      const then = new Map(
        db.sessions.filter((x) => ["planted", "discarded"].includes(x.status) && (x.endedAt ?? 0) <= p.plantedAt).map((x) => [x.id, x.status === "planted"]),
      );
      const stood = runs.filter((r) => then.has(r.sessionId)).map((r) => ({ ...r, adds: then.get(r.sessionId) }));
      const luck = visitAt(walkRuns(stood).arrivals, db.plants.slice(0, i), p.plantedAt)?.luck ?? 1;
      const found = new Set(db.plants.slice(0, i).map((x) => x.species));
      const roll = (epics: number): { species: string; rarity: Rarity } => rollPlant(p.sessionId, s.longestRunS ?? 0, epics, SPECIES_CATALOG, luck, found);
      assert.deepEqual({ species: p.species, rarity: p.rarity }, roll(epicsBefore), "the roll with the cap and the luck");
      const stop = stops.find((x) => x.id === p.id);
      if (stop) assert.equal(stop.luck, luck, "Stop says the luck");
      if (luck > 1) seen.lucky++;
      if (p.rarity === "epic") seen.epic++;
      if (p.rarity === "rare" && roll(0).rarity === "epic") seen.capped++;
    });
    // No week holds more than two epics.
    const weeks = new Map<string, number>();
    for (const p of db.plants) if (p.rarity === "epic") weeks.set(mondayOf(localDate(p.plantedAt)), (weeks.get(mondayOf(localDate(p.plantedAt))) ?? 0) + 1);
    for (const n of weeks.values()) assert.ok(n <= 2, "at most 2 epics a week");
    // Nothing is owed at the end: every milestone reached has been planted.
    assert.equal(totalSOf(disk), total, "the daily rows hold every tick's counted seconds");
    assert.deepEqual(owedLegendaries(final.streak.best, total, new Set(db.plants.map((p) => p.species))), [], "no legendary left owed");
    // Species unlocks are the plants' first occurrences; animal unlocks the marks crossed, at the tick that crossed them.
    const first = new Map<string, number>();
    for (const p of db.plants) if (!first.has(p.species)) first.set(p.species, p.plantedAt);
    assert.deepEqual(new Map(db.unlocks.filter((u) => u.kind === "species").map((u) => [u.ref, u.at])), first, "a species unlock at its first plant");
    assert.deepEqual(new Map(db.unlocks.filter((u) => u.kind === "animal").map((u) => [u.ref, u.at])), crossed, "an animal unlock at the tick that crossed its mark");
    assert.deepEqual(new Map(db.unlocks.filter((u) => u.kind === "decor").map((u) => [u.ref, u.at])), earned, "and a decoration's");
    assert.equal(db.unlocks.length, new Set(db.unlocks.map((u) => `${u.kind}/${u.ref}`)).size, "one unlock a kind and ref");
    // isNew and the events agree with the rows.
    for (const p of stops) assert.equal(p.isNew, first.get(p.species) === p.plantedAt && db.plants.find((x) => x.species === p.species)?.id === p.id, "isNew for a species' first plant only");
    assert.deepEqual(heard, stops, "tilth://planted once a Stop that planted, never for the launch close");
    assert.deepEqual(final.plants.map((p) => p.id), db.plants.map((p) => p.id), "get_garden lists them all, in slot order");
    assert.deepEqual(final.unlocks, unlockOrder(db.unlocks).map((u) => ({ kind: u.kind, ref: u.ref, at: u.at })));
    seen.planted += db.plants.length;
    seen.legendary += legendaries.length;
    seen.animals += crossed.size;
    seen.decor += earned.size;
  }
  assert.ok(seen.planted > 300 && seen.legendary >= 5 && seen.epic > 10 && seen.capped > 2 && seen.launch > 10 && seen.animals >= 14 && seen.decor >= 14 && seen.lucky > 50, `the history reaches what it checks: ${JSON.stringify(seen)}`);
  ok("p4 random history (three zones): one plant per planted session; slots 0..n-1; each plant its roll and cap or a legendary owed; unlocks match first plants and marks");
}

// ==== P5: rules, classes, the engine, auto sessions, the inbox, lock-in, privacy (spec 2.7 "How P5 detects", decisions 43 and 44) ====

interface RawRule {
  id: string;
  kind: string;
  matchOn: string;
  pattern: string;
  label: string;
  subjectId: string | null;
  enabled: boolean;
  flag: string | null;
  sort: number;
  deletedAt: number | null;
}
interface RawP5Session {
  id: string;
  subjectId: string | null;
  source: string;
  status: string;
  startedAt: number;
  endedAt: number | null;
  focusedS: number;
  idleS?: number;
  distractedS?: number;
  longestRunS?: number;
  lastStudyAt?: number | null;
  points: number;
  days?: Record<string, number>;
}
interface RawRunP5 {
  id: string;
  sessionId: string;
  startedAt: number;
  endedAt: number;
  endedBy: string | null;
}
interface RawBlock {
  id: string;
  sessionId: string;
  ruleId: string;
  at: number;
  response: string | null;
}
const p5 = (
  storage: Fake,
): {
  rules: RawRule[];
  sessions: RawP5Session[];
  runs: RawRunP5[];
  blocks: RawBlock[];
  daily: Record<string, RawDaily>;
  events: { type: string; payload: string }[];
  settings: Record<string, string>;
  subjects: { id: string; points: number }[];
  tree: { totalPoints: number };
  plants: RawPlant[];
} => JSON.parse(storage.getItem(DB_KEY) ?? "{}");

const DOCS: Sample = { app: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", title: "Essay draft - Google Docs - Google Chrome", idleS: 0 };
const NOTEPAD: Sample = { app: "notepad.exe", title: "Untitled - Notepad", idleS: 0 };
const AWAY: Sample = { ...DOCS, idleS: 600 };
const YOUTUBE: Sample = { app: "chrome.exe", title: "Funny cats - YouTube - Google Chrome", idleS: 0 };
const DISCORD: Sample = { app: "Discord.exe", title: "#general - Discord", idleS: 0 };
const hsk = (title = "HSK 4 listening - Google Docs"): Sample => ({ app: "chrome.exe", title, idleS: 0 });

/** When the fake 60 s ticker next fires. */
let nextTick = 0;
/**
 * `n` samples 5 s apart: the first at the clock as it is, the clock left 5 s past the last. The fake ticker ticks the store right after any sample at or
 * past its next 60 s mark, as the Rust ticker thread would. Returns the classes.
 */
function feed(store: DevStore, n: number, sample: Sample): (Classed | null)[] {
  const out: (Classed | null)[] = [];
  for (let i = 0; i < n; i++) {
    out.push(store.sample(sample));
    if (t >= nextTick) {
      store.tick();
      nextTick = t + 60_000;
    }
    t += 5_000;
  }
  return out;
}
/** A fresh P5 garden: a store on new storage at `start`, with the events it sends, and the ticker starting now. */
async function p5Garden(start: number, localDate: (ms: number) => Day = utcDate): Promise<{ store: DevStore; disk: Fake; heard: { kind: string; payload: unknown }[] }> {
  t = start;
  nextTick = start + 60_000;
  const disk = new Fake();
  const store = open(disk, localDate);
  const heard: { kind: string; payload: unknown }[] = [];
  await store.onSample((e) => heard.push({ kind: "sample", payload: e }));
  await store.onLockin((e) => heard.push({ kind: "lockin", payload: e }));
  await store.onInbox((e) => heard.push({ kind: "inbox", payload: e }));
  await store.onPlanted((e) => heard.push({ kind: "planted", payload: e }));
  await store.onGoal((e) => heard.push({ kind: "goal", payload: e }));
  await store.onTick((e) => heard.push({ kind: "tick", payload: e }));
  await store.getGarden();
  return { store, disk, heard };
}
const kinds = (heard: { kind: string; payload: unknown }[], kind: string): unknown[] => heard.filter((h) => h.kind === kind).map((h) => h.payload);

// ---- P5.1 classify against the vectors shared with the Rust half ----
{
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/p5-classify.json", import.meta.url), "utf8")) as {
    ruleSets: Record<string, RuleLike[]>;
    cases: { name: string; rules: string; sample: Sample; idleLimitS: number; manualOpen: boolean; expect: Classed }[];
    appKeys: [string, string][];
  };
  assert.ok(fixture.cases.length >= 40, "the fixture holds the cases");
  const states = new Set<string>();
  for (const c of fixture.cases) {
    const rules = fixture.ruleSets[c.rules];
    assert.deepEqual(classify(c.sample, rules, c.idleLimitS, c.manualOpen), c.expect, c.name);
    // Rule order is by sort, then id: the order the rules come in never matters.
    assert.deepEqual(classify(c.sample, [...rules].reverse(), c.idleLimitS, c.manualOpen), c.expect, `${c.name} (rules reversed)`);
    states.add(c.expect.state);
  }
  assert.deepEqual([...states].sort(), ["distract", "idle", "neutral", "study"], "every class is covered");
  for (const [app, key] of fixture.appKeys) assert.equal(appKey(app), key, `appKey(${JSON.stringify(app)})`);
  // The pieces.
  assert.deepEqual(alternatives(" a |  | B\u00a0|\u2003c d |"), ["a", "b", "c d"], "trimmed of Unicode spaces, lowercased, empty ones dropped");
  assert.deepEqual(alternatives("||"), [], "a pattern of empty alternatives");
  assert.equal(patternMatches("||", ""), false, "never matches, not even empty text");
  assert.ok(cmpText("Z", "z") < 0 && cmpText("f", "é") < 0 && cmpText("\uffff", "\u{1F600}") < 0, "ids compare by code point (UTF-8 byte order), not UTF-16");
  // Rules in force: deleted rules and map rules of deleted or archived subjects drop out; allow and block rules never for a subject.
  const r = (id: string, kind: RuleLike["kind"], subjectId: string | null, deletedAt: number | null = null): RuleLike & { deletedAt: number | null } => ({
    id,
    kind,
    matchOn: "title",
    pattern: "x",
    enabled: true,
    flag: null,
    subjectId,
    sort: 0,
    deletedAt,
  });
  const inForce = rulesInForce([r("a", "allow", null), r("b", "block", "gone"), r("m1", "map", "live"), r("m2", "map", "archived"), r("m3", "map", null), r("d", "allow", null, 5)], new Set(["live"]));
  assert.deepEqual(inForce.map((x) => x.id), ["a", "b", "m1"]);
  ok("p5 classify: every case of scripts/fixtures/p5-classify.json, in any rule order; app names; patterns; rules in force");
}

// ---- P5.2 Seeds: inserted once, in file order; a deleted seed stays deleted ----
{
  const { store, disk } = await p5Garden(at(2027, 1, 4, 9));
  const rules = await store.listRules();
  const seeds = JSON.parse(readFileSync(new URL("../assets/seeds.json", import.meta.url), "utf8")) as { allowlist: { label: string; match: string; pattern: string; flag?: string }[]; blocklist: typeof seeds.allowlist };
  const want = [...seeds.allowlist.map((e) => ({ ...e, kind: "allow" })), ...seeds.blocklist.map((e) => ({ ...e, kind: "block" }))];
  assert.deepEqual(
    rules.map((x) => [x.kind, x.matchOn, x.pattern, x.label, x.flag, x.subjectId, x.enabled, x.sort]),
    want.map((e, i) => [e.kind, e.match, e.pattern, e.label, e.flag ?? null, null, true, i]),
    "every seed, allowlist then blocklist, sort 0..n-1, enabled",
  );
  assert.ok(rules.every((x) => UUID7.test(x.id)));
  assert.equal(p5(disk).settings["rules.seeded"], "2");
  const youtube = rules.find((x) => x.label === "YouTube") as Rule;
  await store.deleteRule(youtube.id);
  // Opened again (the next launch): nothing is inserted again, and the deleted seed stays deleted, in the trash.
  const again = open(disk);
  assert.deepEqual((await again.listRules()).map((x) => x.label), rules.map((x) => x.label).filter((l) => l !== "YouTube"));
  assert.deepEqual((await again.listTrash()).rules.map((x) => x.label), ["YouTube"]);
  assert.equal(p5(disk).rules.length, want.length, "no seed inserted twice");
  // A garden from before P5 gets the seeds at its first open under P5.
  const old = new Fake();
  craft(old, { sessions: [] });
  assert.equal((await open(old).listRules()).length, want.length);
  // A garden seeded before the web's Discord and Reddit's posts were in the file ("1") gets the two once, and nothing the user changed is undone.
  type Kept = { label: string; pattern: string; enabled: boolean; deletedAt: number | null; sort: number; updatedAt: number };
  const WEB = "Discord website";
  /** The rules after a launch of such a garden, `edit`ed first by its user; launched twice, the second time after `then`. */
  const upgraded = async (edit: (of: (label: string) => Kept, rows: Kept[]) => void, then?: (s: Store) => Promise<unknown>): Promise<Rule[]> => {
    const { disk: d } = await p5Garden(at(2027, 1, 4, 9));
    const saved = p5(d);
    saved.settings["rules.seeded"] = "1";
    saved.rules = saved.rules.filter((x) => x.label !== WEB);
    saved.rules.forEach((x, i) => Object.assign(x, { sort: i }));
    const rows = saved.rules as unknown as Kept[];
    const of = (label: string): Kept => rows.find((x) => x.label === label) as Kept;
    of("Reddit").pattern = "reddit";
    edit(of, rows);
    d.setItem(DB_KEY, JSON.stringify(saved));
    const first = open(d);
    assert.equal(p5(d).settings["rules.seeded"], "2");
    await then?.(first);
    const now = await first.listRules();
    assert.deepEqual(await open(d).listRules(), now, "the next launch changes nothing");
    return now;
  };
  const pattern = (list: Rule[], label: string): string | undefined => list.find((x) => x.label === label)?.pattern;
  const seed = (label: string): string => (seeds.blocklist.find((e) => e.label === label) as { pattern: string }).pattern;
  const plain = await upgraded(() => {});
  assert.deepEqual([pattern(plain, "Reddit"), pattern(plain, WEB)], [seed("Reddit"), seed(WEB)]);
  assert.deepEqual([plain.at(-1)?.label, plain.at(-1)?.sort, plain.length], [WEB, want.length - 1, want.length], "the new rule goes last");
  assert.equal(pattern(await upgraded((of) => void (of("Reddit").pattern = "reddit|imgur")), "Reddit"), "reddit|imgur", "an edited rule stays");
  assert.equal(pattern(await upgraded((of) => void (of("Reddit").enabled = false)), "Reddit"), "reddit", "a disabled rule stays");
  assert.equal(pattern(await upgraded((of) => void (of("Reddit").label = "Time sink")), "Time sink"), "reddit", "a renamed rule stays");
  assert.equal(pattern(await upgraded((of) => void (of("Reddit").deletedAt = 5)), "Reddit"), undefined, "a deleted rule stays deleted");
  assert.equal(pattern(await upgraded((of) => void (of("Discord").enabled = false)), WEB), undefined, "Discord let through: its page too");
  assert.equal(pattern(await upgraded((of) => void (of("Discord").deletedAt = 5)), WEB), undefined, "Discord deleted: its page too");
  assert.equal(pattern(await upgraded((of) => void (of("Discord").pattern = "discord|slack")), WEB), seed(WEB), "Discord still blocked by an edited rule");
  const own = (over: Partial<Kept>) => (of: (label: string) => Kept, rows: Kept[]): void =>
    void rows.push({ ...of("Reddit"), ...{ id: "own" }, label: "Chat", pattern: "discord", sort: 90, ...over });
  assert.equal(pattern(await upgraded(own({})), WEB), undefined, "the user has a title rule for it");
  assert.equal(pattern(await upgraded(own({ enabled: false })), WEB), undefined, "or had one, and turned it off");
  assert.equal(pattern(await upgraded(own({ deletedAt: 5 })), WEB), undefined, "or deleted it");
  const gone = await upgraded(
    () => {},
    async (s) => s.deleteRule(((await s.listRules()).find((x) => x.label === WEB) as Rule).id),
  );
  assert.equal(pattern(gone, WEB), undefined, "deleted later, it never returns");
  ok("p5 seeds: inserted once (rules.seeded), allowlist then blocklist in file order; a deleted seed never comes back; a garden with the first seeds gets Reddit's posts and the web's Discord once, and keeps what its user changed");
}

// ---- P5.3 Rules: create, update, delete, restore, reorder, and how they fail ----
{
  const { store } = await p5Garden(at(2027, 1, 4, 9));
  const subject = await store.createSubject("Chinese B", null);
  const other = await store.createSubject("Maths", null);
  const map = await store.createRule({ kind: "map", matchOn: "title", pattern: "  Mandarin|HSK ", label: " Chinese ", subjectId: subject.id });
  assert.deepEqual([map.pattern, map.label, map.subjectId, map.enabled, map.flag, map.sort], ["Mandarin|HSK", "Chinese", subject.id, true, null, 13], "trimmed, last in rule order");
  const allow = await store.createRule({ kind: "allow", matchOn: "app", pattern: "anki", label: "Anki", subjectId: subject.id, flag: "manual", enabled: false });
  assert.deepEqual([allow.subjectId, allow.flag, allow.enabled], [null, "manual", false], "an allow rule keeps no subject");
  // The order things are checked in, and the words.
  const bad: [RuleInput, string][] = [
    [{ kind: "map", matchOn: "title", pattern: "x", label: "  ", subjectId: subject.id }, "A rule needs a label and a pattern."],
    [{ kind: "map", matchOn: "title", pattern: "", label: "x" }, "A rule needs a label and a pattern."],
    [{ kind: "nope" as RuleKind, matchOn: "title", pattern: "", label: "" }, "Not a valid rule."],
    [{ kind: "block", matchOn: "title", pattern: "", label: "", flag: "manual" }, "Not a valid rule."],
    [{ kind: "allow", matchOn: "title", pattern: "x".repeat(81), label: "x" }, "A rule needs a label and a pattern."],
    [{ kind: "allow", matchOn: "title", pattern: "a\u0007b", label: "x" }, "A rule needs a label and a pattern."],
    [{ kind: "nope" as RuleKind, matchOn: "title", pattern: "x", label: "x" }, "Not a valid rule."],
    [{ kind: "allow", matchOn: "url" as MatchOn, pattern: "x", label: "x" }, "Not a valid rule."],
    [{ kind: "allow", matchOn: "title", pattern: "x", label: "x", flag: "mapped" }, "Not a valid rule."],
    [{ kind: "block", matchOn: "title", pattern: "x", label: "x", flag: "manual" }, "Not a valid rule."],
    [{ kind: "map", matchOn: "title", pattern: "x", label: "x", flag: "manual", subjectId: subject.id }, "Not a valid rule."],
    [{ kind: "map", matchOn: "title", pattern: "x", label: "x" }, "Pick a subject for this rule."],
    [{ kind: "map", matchOn: "title", pattern: "x", label: "x", subjectId: "nobody" }, "Pick a subject for this rule."],
  ];
  for (const [input, message] of bad) await rejects(store.createRule(input), new RegExp(`^${message.replace(".", "\\.")}$`), message);
  assert.equal((await store.createRule({ kind: "allow", matchOn: "title", pattern: "x".repeat(80), label: "\u{1F600}".repeat(80) })).label.length, 160, "80 scalar values");
  // Update: the patch laid over the rule, then checked whole.
  const updated = await store.updateRule(map.id, { subjectId: other.id, pattern: "calculus" });
  assert.deepEqual([updated.subjectId, updated.pattern, updated.label, updated.sort], [other.id, "calculus", "Chinese", 13]);
  const toAllow = await store.updateRule(map.id, { kind: "allow" });
  assert.equal(toAllow.subjectId, null, "an allow rule drops its subject");
  await rejects(store.updateRule(map.id, { kind: "map" }), /^Pick a subject for this rule\.$/, "back to map needs a subject");
  await rejects(store.updateRule(map.id, { flag: "mapped" }), /^Not a valid rule\.$/, "mapped on an allow rule");
  assert.equal((await store.updateRule(allow.id, { flag: null })).flag, null, "null clears the flag");
  await rejects(store.updateRule("nope", { label: "x" }), /^That rule is gone\.$/, "unknown rule");
  // A map rule's subject must be live: a deleted subject cannot be picked; an archived one can (its rule then matches nothing until it comes back).
  await store.archiveSubject(other.id, true);
  assert.equal((await store.updateRule(map.id, { kind: "map", subjectId: other.id })).subjectId, other.id);
  await store.deleteSubject(subject.id);
  await rejects(store.updateRule(map.id, { subjectId: subject.id }), /^Pick a subject for this rule\.$/, "a deleted subject");
  // Delete, trash, restore (last in rule order).
  await store.deleteRule(map.id);
  await rejects(store.deleteRule(map.id), /^That rule is gone\.$/, "deleted twice");
  assert.ok(!(await store.listRules()).some((x) => x.id === map.id));
  await store.restore("rules", map.id);
  const listed = await store.listRules();
  assert.equal(listed[listed.length - 1].id, map.id, "restored last");
  // Reorder: the ids given first, the rest after in their order; a bad list changes nothing.
  const before = listed.map((x) => x.id);
  await store.reorderRules([before[3], before[0]]);
  assert.deepEqual((await store.listRules()).map((x) => x.id), [before[3], before[0], ...before.filter((_, i) => i !== 0 && i !== 3)]);
  assert.deepEqual((await store.listRules()).map((x) => x.sort), before.map((_, i) => i), "numbered 0..n-1");
  const now = (await store.listRules()).map((x) => x.id);
  await rejects(store.reorderRules([now[0], now[0]]), /^The list repeats an item\.$/, "repeated");
  await rejects(store.reorderRules([now[0], "nope"]), /^That rule is gone\.$/, "unknown");
  assert.deepEqual((await store.listRules()).map((x) => x.id), now, "a failed reorder changes nothing");
  // Rule order breaks ties by id.
  assert.deepEqual(inRuleOrder([{ id: "b", sort: 1 }, { id: "a", sort: 1 }, { id: "c", sort: 0 }]).map((x) => x.id), ["c", "a", "b"]);
  ok("p5 rules: checked kind, match, flag, pattern, label, subject in that order (as db_p5.rs); update lays a patch over; soft delete, trash, restore; reorder");
}

// ---- P5.4 Settings: tracker.on, lockin.on, idle.s ----
{
  const { store } = await p5Garden(at(2027, 1, 4, 9));
  for (const key of ["tracker.on", "lockin.on"]) {
    for (const v of ["1", "0"]) await store.setSetting(key, v);
    for (const v of ["", "2", "true", " 1", "01", "on"]) await rejects(store.setSetting(key, v), /^Use 1 or 0\.$/, `${key} = ${JSON.stringify(v)}`);
  }
  for (const [v, kept] of [["30", "30"], ["1800", "1800"], ["0120", "120"]]) {
    await store.setSetting("idle.s", v);
    assert.equal((await store.getSettings())["idle.s"], kept);
  }
  for (const v of ["29", "1801", "-5", "60.5", " 60", "", "abc"]) await rejects(store.setSetting("idle.s", v), /^The idle limit is 30 to 1800 seconds\.$/, `idle.s = ${v}`);
  assert.equal(idleLimitFrom({}), 120);
  assert.equal(idleLimitFrom({ "idle.s": "45" }), 45);
  assert.equal(idleLimitFrom({ "idle.s": "9999" }), 120, "a broken value falls back to the default");
  assert.equal(switchOn({}, "tracker.on"), true);
  assert.equal(switchOn({ "tracker.on": "0" }, "tracker.on"), false);
  assert.equal(checkSwitch("1"), "1");
  assert.equal(checkIdle("0045"), 45);
  ok("p5 settings: tracker.on and lockin.on are 1 or 0; idle.s 30 to 1800 as digits (kept plain); defaults on, on, 120");
}

// ---- P5.5 The engine (pure): the same cases as engine.rs's tests ----
{
  const T = 1_800_000_000_000;
  let ids = 0;
  const id = (): string => `run-${ids++}`;
  const cls = (state: Classed["state"], subjectId: string | null = null): Classed => ({ state, subjectId, ruleId: null });
  const feedE = (e: Engine, state: Classed["state"], from: number, n: number): number => {
    for (let i = 1; i <= n; i++) applySample(e, cls(state), from + i * 5000, id);
    return from + n * 5000;
  };
  // Coverage: capped at 10 s; 30 s exactly is no sleep; past it is; a clock set back covers nothing.
  const e0 = newEngine("manual", T);
  assert.deepEqual(cover(e0, T), { d: 0, slept: false }, "the first sample covers nothing");
  assert.deepEqual(cover(e0, T + 5_000), { d: 5_000, slept: false });
  assert.deepEqual(cover(e0, T + 15_000), { d: 10_000, slept: false });
  assert.deepEqual(cover(e0, T + 45_000), { d: 10_000, slept: false }, "30 s exactly is no sleep");
  assert.deepEqual(cover(e0, T + 75_001), { d: 0, slept: true }, "past 30 s is a sleep");
  assert.deepEqual(cover(e0, T + 70_000), { d: 0, slept: false }, "a clock set back covers nothing");
  assert.deepEqual(cover(e0, T + 72_500), { d: 2_500, slept: false });
  // Manual: study and neutral focus; idle and distract do not, and end the run.
  const m = newEngine("manual", T);
  assert.deepEqual(applySample(m, cls("study"), T, id), [{ started: 0 }], "the first sample covers nothing but starts the run");
  let now = feedE(m, "study", T, 12);
  now = feedE(m, "neutral", now, 2);
  assert.equal(m.focusMs, 70_000);
  assert.equal(m.runs.length, 1);
  now = feedE(m, "idle", now, 3);
  now = feedE(m, "distract", now, 4);
  assert.deepEqual([m.idleMs, m.distractMs, m.runs[0].endedBy], [15_000, 20_000, "idle"]);
  feedE(m, "study", now, 2);
  assert.equal(m.runs.length, 2);
  assert.equal(m.runs[1].startedAt, now, "a run starts where its first sample's cover starts");
  assert.deepEqual([m.runs[1].axisMs, m.runs[1].focusMs, focusS(m), m.state], [70_000, 10_000, 80, "study"]);
  // A distract sample ends the run, and so does a sleep; the sample after a sleep starts a new run at 0.
  const d = newEngine("manual", T);
  now = feedE(d, "study", T, 3);
  assert.deepEqual(applySample(d, cls("distract"), now + 5_000, id), [{ ended: 0 }]);
  assert.deepEqual(applySample(d, cls("study"), now + 10_000, id), [{ started: 1 }]);
  assert.deepEqual(applySample(d, cls("study"), now + 50_000, id), [{ ended: 1 }, { started: 2 }]);
  assert.deepEqual([d.runs[1].endedBy, d.runs[2].startedAt, d.runs[2].focusMs], ["sleep", now + 50_000, 0]);
  // A sleep with no run open is marked where it began, and where idle samples resumed after one, by runs of no length (engine.rs's test, step by step).
  const marks = (e: Engine): unknown[] => e.runs.map((r) => [r.startedAt - T, r.focusMs, r.endedBy]);
  const z = newEngine("manual", T);
  applySample(z, cls("study"), T, id);
  now = feedE(z, "idle", feedE(z, "study", T, 2), 2);
  assert.deepEqual(applySample(z, cls("study"), now + 60_000, id), [{ started: 1 }, { started: 2 }]);
  assert.deepEqual(marks(z), [[0, 10_000, "idle"], [20_000, 0, "sleep"], [80_000, 0, null]], "idle, then a sleep");
  assert.deepEqual(applySample(z, cls("idle"), now + 120_000, id), [{ ended: 2 }, { started: 3 }]);
  assert.deepEqual(marks(z).slice(2), [[80_000, 0, "sleep"], [140_000, 0, "idle"]], "a sleep, then idle");
  assert.deepEqual(applySample(z, cls("distract"), now + 200_000, id), [{ ended: 3 }, { started: 4 }]);
  assert.deepEqual(marks(z).slice(3), [[140_000, 0, "sleep"], [220_000, 0, "distract"]], "another sleep straight after: no two runs start together");
  assert.deepEqual([z.focusMs, z.idleMs, z.distractMs, longestRunMs(z), runBonus(z, 1)], [10_000, 10_000, 0, 10_000, false], "the marks count nothing");
  const za = newEngine("auto", T);
  applySample(za, cls("study"), T, id);
  applySample(za, cls("neutral"), T + 5_000, id);
  applySample(za, cls("neutral"), T + 65_000, id);
  assert.deepEqual(marks(za), [[0, 0, "neutral"], [5_000, 0, "sleep"], [65_000, 0, "neutral"]]);
  // Auto: neutral counts nowhere and ends the run; idle and distracted kept as they stood at the last study sample.
  const a = newEngine("auto", T);
  applySample(a, cls("study", "econ"), T, id);
  now = feedE(a, "study", T, 4);
  assert.deepEqual(applySample(a, cls("neutral"), now + 5_000, id), [{ ended: 0 }]);
  assert.deepEqual([a.runs[0].endedBy, a.focusMs, a.idleMs, a.distractMs, a.lastStudyAt], ["neutral", 20_000, 0, 0, now]);
  const k = newEngine("auto", T);
  applySample(k, cls("study"), T, id);
  now = feedE(k, "idle", T, 2);
  now = feedE(k, "study", now, 1);
  feedE(k, "distract", now, 3);
  assert.deepEqual([k.idleMs, k.distractMs, keptIdleMs(k), keptDistractMs(k)], [10_000, 15_000, 10_000, 0]);
  // The auto subject: the most studied, a tie to the first seen, a subject seen at 0 ms counts; none when nothing mapped.
  const s = newEngine("auto", T);
  applySample(s, cls("study", "a"), T, id);
  assert.equal(autoSubject(s.study), "a", "seen at 0 ms");
  applySample(s, cls("study", "b"), T + 5_000, id);
  assert.equal(autoSubject(s.study), "b");
  applySample(s, cls("study", "a"), T + 10_000, id);
  assert.equal(autoSubject(s.study), "a", "a tie: the first seen");
  applySample(s, cls("study"), T + 15_000, id);
  applySample(s, cls("distract", "b"), T + 20_000, id);
  assert.equal(autoSubject(s.study), "a", "unmapped and non-study time adds to none");
  assert.equal(autoSubject(newEngine("auto", T).study), null);
  // Due to close 300 s after the last study sample; a manual session never.
  const c = newEngine("auto", T);
  applySample(c, cls("study"), T, id);
  applySample(c, cls("neutral"), T + 5_000, id);
  assert.deepEqual([dueToClose(c, T + 299_999), dueToClose(c, T + 300_000)], [false, true]);
  const mc = newEngine("manual", T);
  applySample(mc, cls("study"), T, id);
  assert.equal(dueToClose(mc, T + 10_000_000), false);
  // The run bonus is by the run, not the session.
  const one = newEngine("manual", T);
  addClock(one, 3_600_000, T + 3_600_000, id);
  assert.deepEqual([runBonus(one, 25), runBonus(one, 26)], [false, true], "one run from the start: from minute 26, as in P3");
  const two = newEngine("manual", T);
  addClock(two, 20 * MIN, T + 20 * MIN, id);
  endRun(two, "idle");
  addClock(two, 40 * MIN, T + 70 * MIN, id);
  assert.deepEqual([runBonus(two, 26), runBonus(two, 45), runBonus(two, 46)], [false, false, true], "a second run gets it 25 minutes into it");
  const straddle = newEngine("manual", T);
  addClock(straddle, 1_530_000, T, id);
  endRun(straddle, "idle");
  addClock(straddle, 60_000, T, id);
  assert.deepEqual([runBonus(straddle, 25), runBonus(straddle, 26), longestRunMs(straddle)], [false, false, 1_530_000], "a minute goes by the run its last ms lies in");
  // The clock's first run starts at the session's start (P3).
  const ck = newEngine("manual", T);
  assert.deepEqual(addClock(ck, 0, T + 1_000, id), []);
  assert.deepEqual(addClock(ck, 120_000, T + 120_000, id), [{ started: 0 }]);
  assert.equal(ck.runs[0].startedAt, T);
  assert.deepEqual(addClock(ck, 60_000, T + 180_000, id), []);
  assert.equal(runEndedAt(ck.runs[0]), T + 180_000);
  // A sleep ends the clock's run: 70 minutes, 8 hours asleep (2 of them count), 50 minutes.
  const nap = newEngine("manual", T);
  addClock(nap, 70 * MIN, T + 70 * MIN, id);
  const woke = T + 550 * MIN;
  assert.deepEqual(addClock(nap, 2 * MIN, woke, id), [{ ended: 0 }]);
  assert.deepEqual([nap.runs[0].endedBy, runEndedAt(nap.runs[0])], ["sleep", T + 72 * MIN]);
  assert.deepEqual(addClock(nap, MIN, woke + MIN, id), [{ started: 1 }]);
  addClock(nap, 49 * MIN, woke + 50 * MIN, id);
  assert.deepEqual([nap.runs[1].startedAt, nap.focusMs, longestRunMs(nap)], [woke, 122 * MIN, 72 * MIN]);
  assert.deepEqual(addClock(nap, 2 * MIN, woke + 52 * MIN + 999, id), [], "a gap that all counts, and the ms a tick leaves over, end nothing");
  const first = newEngine("manual", T);
  assert.deepEqual(addClock(first, 2 * MIN, T + 60 * MIN, id), [{ started: 0 }, { ended: 0 }]);
  // weighRuns with one run from the start is P3's weigh, tick by tick.
  for (const [prev, next, goal] of [[0, 600, 0], [540, 2700, 0], [600, 3600, 1800], [1500, 1620, 600]]) {
    assert.deepEqual(weighRuns(prev, next, 0, { otherS: 0, minutes: 0 }, goal, (k2) => k2 >= 26), weigh(prev, next, 0, { otherS: 0, minutes: 0 }, goal));
  }
  assert.equal(weighRuns(540, 45 * 60, 0, { otherS: 0, minutes: 0 }, 0, (k2) => k2 >= 40).milli, 39 * 1000 + 6 * 1250);
  assert.deepEqual([minuteWeightOf(false, false), minuteWeightOf(true, false), minuteWeightOf(false, true), minuteWeightOf(true, true)], [1000, 1250, 1100, 1375]);
  // Minutes and seconds laid along the runs.
  const span = (x: number, y: number): RunSpan => ({ id: `${x}`, startedAt: x, endedAt: y });
  const mins = minutesAlong([span(T, T + 90_000), span(T + 600_000, T + 600_000 + 1_620_000)], 1_710, T);
  assert.equal(mins.length, 28);
  assert.deepEqual([mins[0].at, mins[1].at, mins[25].runBonus, mins[26].runBonus], [T + 60_000, T + 630_000, false, true]);
  assert.deepEqual(minutesAlong([span(T, T + 60_000)], 180, T).map((x) => x.at), [T + 60_000, T + 60_000, T + 60_000], "past the runs: at the last run's end");
  assert.deepEqual(minutesAlong([], 120, T + 5), [{ at: T + 5, runBonus: false }, { at: T + 5, runBonus: false }], "no runs: at the fallback");
  const midnight = 1_800_057_600_000;
  const by = secondsByDay([span(midnight - 300_500, midnight + 200_250), span(midnight + 400_000, midnight + 401_000)], 501, midnight, utcDate);
  assert.deepEqual(by, [[utcDate(midnight - 1), 300], [utcDate(midnight), 201]]);
  assert.deepEqual(secondsByDay([span(midnight - 10_000, midnight - 5_000)], 30, 0, utcDate), [[utcDate(midnight - 1), 30]], "past the runs: the last run's day");
  assert.deepEqual([share(100, 1, 3), share(7, 0, 10), share(7, 10, 10), share(7, 5, 0), share(7, 15, 10)], [[33, 67], [0, 7], [7, 0], [0, 7], [7, 0]]);
  assert.deepEqual(runOrder([span(5, 6), { id: "b", startedAt: 1, endedAt: 2 }, { id: "a", startedAt: 1, endedAt: 3 }]).map((x) => x.id), ["a", "b", "5"]);
  ok("p5 engine: cover (10 s cap, 30 s sleep, clock back), runs on the focus axis, manual and auto classes, kept idle, the auto subject, closing, the run bonus by run, minutes and days along runs, shares");
}

// ---- P5.6 A tracked manual session: idle and distract gaps, runs, the bonus by run, the end ----
{
  // 2027-01-04 is a Monday: a 120-minute goal, so no goal bonus here.
  const start = at(2027, 1, 4, 9);
  const { store, disk, heard } = await p5Garden(start);
  const subject = await store.createSubject("Econ", null);
  feed(store, 1, NOTEPAD); // the tracker is available from its first sample
  assert.deepEqual((await store.getGarden()).tracker, { on: true, available: true, titles: "on" });
  const s0 = t;
  const session = await store.startSession(subject.id);
  assert.deepEqual([session.source, session.idleS, session.distractedS, session.state], ["manual", 0, 0, null]);
  nextTick = t + 60_000;
  feed(store, 240, DOCS); // 20 minutes: the first sample covers nothing, so 1195 s
  feed(store, 36, AWAY); // 3 minutes idle
  feed(store, 24, YOUTUBE); // 2 minutes distracted (no map rule: YouTube is DISTRACT)
  const run2 = t - 5_000;
  feed(store, 360, DOCS); // 30 minutes: a new run of 1800 s
  const g = await store.getGarden();
  assert.deepEqual([g.openSession?.focusedS, g.openSession?.idleS, g.openSession?.distractedS, g.openSession?.state], [2995, 180, 120, "study"], "get_garden shows the live seconds");
  const stopAt = t;
  const stopped = await store.stopSession();
  // 49 minutes. Run 1 holds session ms 0..1,195,000; run 2 from there: minute m gets the bonus when 60000 m - 1,195,000 > 1,500,000, so m >= 45.
  assert.equal(stopped.session.focusedS, 2995);
  assert.equal(stopped.session.points, Math.floor((44 * 1000 + 5 * 1250) / 1000), "the bonus by the run, not the session (a single run would give 55)");
  const db = p5(disk);
  const row = db.sessions.find((x) => x.id === session.id) as RawP5Session;
  assert.deepEqual([row.status, row.focusedS, row.idleS, row.distractedS, row.longestRunS, row.points], ["planted", 2995, 180, 120, 1800, 50]);
  assert.equal(row.endedAt, stopAt, "a manual session samples drive ends at its Stop (db.rs close_tx)");
  assert.ok((row.endedAt as number) >= s0 + (2995 + 180 + 120) * 1000);
  const runs = db.runs.filter((r) => r.sessionId === session.id);
  assert.deepEqual(runs.map((r) => [r.startedAt, r.endedAt, r.endedBy]), [[s0, s0 + 1_195_000, "idle"], [run2, run2 + 1_800_000, "stop"]]);
  assert.equal(db.subjects.find((x) => x.id === subject.id)?.points, 50);
  assert.equal(db.daily["2027-01-04"].focusedS, 2995);
  // Each sample sent its class (never its title), with the session's source.
  const samples = kinds(heard, "sample") as SampleEvent[];
  assert.equal(samples.length, 660, "one event a sample while the session is open");
  assert.deepEqual(Object.keys(samples[0]).sort(), ["ruleId", "source", "state", "subjectId"]);
  assert.deepEqual(new Set(samples.map((x) => x.state)), new Set(["study", "idle", "distract"]));
  assert.ok(samples.every((x) => x.source === "manual"));
  ok("p5 manual: samples drive it; idle and distract end runs; the bonus by run; ends at its Stop, never before its runs; runs written with how they ended");
}

// ---- P5.7 Without the tracker a manual session ticks by the clock, as in P2 and P3; it moves between the two ----
{
  const start = at(2027, 1, 4, 9);
  // Never sampled: the clock drives it, as before P5.
  const { store, disk } = await p5Garden(start);
  const subject = await store.createSubject("Econ", null);
  await store.startSession(subject.id);
  for (let i = 0; i < 40; i++) after(store, TICK_MS);
  const clock = await store.stopSession();
  assert.deepEqual([clock.session.focusedS, clock.session.points], [2400, 25 + 15 * 1.25 - 0.75]);
  const runs = p5(disk).runs;
  assert.deepEqual(runs.map((r) => [r.startedAt, r.endedAt, r.endedBy]), [[start, start + 2_400_000, "stop"]], "P3's one run from the start");
  // tracker.on "0": samples are not taken at all.
  await store.setSetting("tracker.on", "0");
  assert.equal(store.sample(DOCS), null);
  assert.deepEqual((await store.getGarden()).tracker, { on: false, available: false, titles: "on" });
  await store.startSession(subject.id);
  for (let i = 0; i < 12; i++) after(store, TICK_MS);
  assert.equal((await store.stopSession()).session.focusedS, 720);
  // Moving between the two: 5 minutes by the clock, then samples (the clock brought up to date first), then the clock again.
  await store.setSetting("tracker.on", "1");
  const s0 = t;
  await store.startSession(subject.id);
  after(store, 5 * MIN);
  nextTick = t + 60_000;
  feed(store, 13, DOCS); // to samples: the clock's 300 s, then 12 samples of 5 s (the first covers 0)
  assert.equal((await store.getGarden()).openSession?.focusedS, 360);
  await store.setSetting("tracker.on", "0");
  t += 2 * MIN;
  store.tick();
  const moved = await store.stopSession();
  assert.equal(moved.session.focusedS, 480);
  const movedRuns = p5(disk).runs.filter((r) => r.sessionId === moved.session.id);
  assert.deepEqual(movedRuns.map((r) => [r.startedAt - s0, r.endedAt - s0, r.endedBy]), [[0, 480_000, "stop"]], "one unbroken run throughout");
  ok("p5 tracker off: the clock drives a manual session as in P2 and P3; tracker.on 0 takes no samples; a session moves between clock and samples");
}

// ---- P5.8 Auto sessions: open, continue, close at 5 minutes, the subject, a manual start, the launch close ----
{
  const start = at(2027, 1, 4, 9);
  const { store, disk, heard } = await p5Garden(start);
  const chinese = await store.createSubject("Chinese B", null);
  const maths = await store.createSubject("Maths", null);
  await store.createRule({ kind: "map", matchOn: "title", pattern: "HSK", label: "HSK", subjectId: chinese.id });
  await store.createRule({ kind: "map", matchOn: "title", pattern: "calculus", label: "Calculus", subjectId: maths.id });
  // Neutral, idle and distract samples open nothing, and send no sample event.
  feed(store, 3, NOTEPAD);
  feed(store, 3, AWAY);
  feed(store, 3, YOUTUBE);
  assert.equal((await store.getGarden()).openSession, null);
  assert.equal(kinds(heard, "sample").length, 0);
  // A STUDY sample opens one, at its time.
  const opened = t;
  feed(store, 1, hsk());
  let g = await store.getGarden();
  assert.deepEqual([g.openSession?.source, g.openSession?.startedAt, g.openSession?.subjectId, g.openSession?.points], ["auto", opened, chinese.id, 0]);
  const docsRule = (await store.listRules()).find((r) => r.label === "Google Docs")?.id;
  assert.deepEqual(kinds(heard, "sample"), [{ state: "study", subjectId: chinese.id, ruleId: docsRule, source: "auto" }]);
  feed(store, 59, hsk()); // 5 minutes of Chinese: 295 s
  feed(store, 60, hsk("calculus notes - Google Docs")); // 5 minutes of maths: 300 s
  g = await store.getGarden();
  assert.equal(g.openSession?.subjectId, maths.id, "the subject with the most STUDY seconds");
  feed(store, 2, NOTEPAD); // neutral: counts nowhere
  feed(store, 4, YOUTUBE); // distracted 20 s
  const lastStudy = t;
  feed(store, 1, hsk()); // 5 s more Chinese: a tie at 300 s, and the first seen wins
  g = await store.getGarden();
  assert.deepEqual([g.openSession?.subjectId, g.openSession?.focusedS, g.openSession?.distractedS], [chinese.id, 600, 20]);
  assert.equal(kinds(heard, "lockin").length, 0, "an auto session never shows the overlay");
  // 300 s with no STUDY sample closes it at its last one: a sample 299 s after leaves it open, one at 300 s closes it.
  feed(store, 59, AWAY); // idle after the last study: not kept
  assert.equal((await store.getGarden()).openSession?.source, "auto", "295 s on: still open");
  feed(store, 1, AWAY);
  g = await store.getGarden();
  assert.equal(g.openSession, null, "300 s on: closed");
  assert.equal(g.inboxCount, 1);
  const inbox = await store.listInbox();
  assert.deepEqual(inbox.map((x) => [x.subjectId, x.startedAt, x.endedAt, x.focusedS, x.idleS, x.distractedS, x.longestRunS]), [[chinese.id, opened, lastStudy, 600, 0, 20, 595]]);
  assert.deepEqual(kinds(heard, "inbox"), [{ count: 1 }]);
  const db = p5(disk);
  assert.deepEqual(db.runs.map((r) => r.endedBy), ["neutral", "idle"], "the run before the neutral samples, and the one the idle samples ended");
  // It credited nothing: no points, no days.
  assert.deepEqual([db.tree.totalPoints, Object.keys(db.daily).length, db.sessions.find((x) => x.id === inbox[0].id)?.points], [0, 0, 0]);
  // Under 10 minutes it is discarded; a manual Start closes an open one at once, at its last STUDY sample.
  feed(store, 1, hsk());
  const short = (await store.getGarden()).openSession as Session;
  feed(store, 10, hsk());
  const shortLast = t - 5_000;
  feed(store, 3, NOTEPAD);
  await store.startSession(maths.id);
  const closed = p5(disk).sessions.find((x) => x.id === short.id) as RawP5Session;
  assert.deepEqual([closed.status, closed.endedAt, closed.focusedS], ["discarded", shortLast, 50]);
  assert.equal(p5(disk).runs.filter((r) => r.sessionId === short.id).at(-1)?.endedBy, "neutral");
  await store.stopSession();
  // Unmapped study: "Unsorted" (no subject). Left open by a quit: the next launch closes it at last_study_at as last saved, ended 'restart'.
  nextTick = t + 60_000;
  feed(store, 160, DOCS); // 795 s; the ticks saved it up to the last one
  const left = (await store.getGarden()).openSession as Session;
  assert.equal(left.subjectId, null);
  const saved = p5(disk).sessions.find((x) => x.id === left.id) as RawP5Session;
  const reopened = open(disk);
  const after2 = p5(disk).sessions.find((x) => x.id === left.id) as RawP5Session;
  assert.deepEqual([after2.status, after2.endedAt, after2.focusedS], [saved.focusedS >= 600 ? "inbox" : "discarded", saved.lastStudyAt, saved.focusedS]);
  assert.ok(saved.focusedS >= 600 && saved.focusedS < 795, "what the last tick saved");
  assert.equal(p5(disk).runs.filter((r) => r.sessionId === left.id).at(-1)?.endedBy, "restart");
  assert.equal((await reopened.getGarden()).inboxCount, 2);
  // Plant with no subject given: the session's own, when it is live and not archived.
  const own = await reopened.resolveInbox(inbox[0].id, "plant");
  assert.ok(own.planted);
  assert.deepEqual([p5(disk).sessions.find((x) => x.id === inbox[0].id)?.subjectId, own.sessions.length], [chinese.id, 1]);
  // Archiving or deleting an auto session's subject is not held up by it.
  const { store: other } = await p5Garden(start);
  const sub = await other.createSubject("Chinese B", null);
  await other.createRule({ kind: "map", matchOn: "title", pattern: "HSK", label: "HSK", subjectId: sub.id });
  feed(other, 3, hsk());
  await other.archiveSubject(sub.id, true);
  feed(other, 1, hsk()); // the archived subject's map rule is not in force: Docs alone, unmapped
  assert.equal((await other.getGarden()).openSession?.source, "auto");
  // A tick 300 s after the last STUDY sample closes it too, with no sample.
  t += 300_000;
  other.tick();
  assert.equal((await other.getGarden()).openSession, null);
  // A detected session grows no leaves, open or waiting, until the user plants it.
  const { store: third, disk: disk3 } = await p5Garden(start);
  const leafy = await third.createSubject("Chinese B", null);
  await third.createRule({ kind: "map", matchOn: "title", pattern: "HSK", label: "HSK", subjectId: leafy.id });
  feed(third, 190, hsk()); // 945 s
  third.tick();
  assert.deepEqual(p5(disk3).sessions.map((x) => [x.status, x.source, x.subjectId, x.focusedS >= 600]), [["open", "auto", leafy.id, true]]);
  const leaves = async (): Promise<[number, boolean]> => {
    const [s] = (await third.getGarden()).subjects;
    return [s.minutes7d, s.lastStudiedAt === null];
  };
  assert.deepEqual(await leaves(), [0, true], "open");
  await third.stopSession();
  const [held] = await third.listInbox();
  assert.deepEqual(await leaves(), [0, true], "in the inbox");
  await third.resolveInbox(held.id, "plant");
  assert.deepEqual(await leaves(), [15, false], "planted");
  ok("p5 auto: a STUDY sample opens one; 5 minutes after its last STUDY sample it closes there; most-studied subject, first seen on a tie; inbox from 10 minutes; Start and launch close it; no leaves until it is planted");
}

// ---- P5.9 The inbox: plant (days, bonuses, a past day's streak, today's goal event, the plant, legendaries) ----
{
  // Monday 2027-01-04 23:50 UTC to Tuesday 00:19:55: 1795 s, 600 s on Monday, 1195 s on Tuesday.
  const start = at(2027, 1, 4, 23, 50);
  const { store, disk, heard } = await p5Garden(start);
  const econ = await store.createSubject("Econ", null);
  await store.setSetting("goal.1", "5");
  await store.setSetting("goal.2", "10");
  feed(store, 360, DOCS);
  feed(store, 61, NOTEPAD);
  const [waiting] = await store.listInbox();
  assert.deepEqual([waiting.focusedS, waiting.subjectId], [1795, null]);
  await rejects(store.resolveInbox(waiting.id, "plant"), /^Pick a subject first\.$/, "an unsorted session needs a subject");
  await rejects(store.resolveInbox(waiting.id, "plant", "nobody"), /^That subject is gone\.$/, "an unknown subject");
  await store.archiveSubject(econ.id, true);
  await rejects(store.resolveInbox(waiting.id, "plant", econ.id), /^That subject is archived\.$/, "an archived subject");
  await store.archiveSubject(econ.id, false);
  await rejects(store.resolveInbox(waiting.id, "water" as InboxAction), /^Unknown action\.$/, "an unknown action");
  await rejects(store.resolveInbox("nope", "water" as InboxAction), /^Unknown action\.$/, "the action is checked first");
  const now = t;
  const done = await store.resolveInbox(waiting.id, "plant", econ.id);
  // Minutes 1..9 on Monday (goal 5: minutes 6..9 x1.1), 10..29 on Tuesday (goal 10: its 11th minute on, session minute 20, x1.1), run bonus from 26.
  const milli = 5 * 1000 + 4 * 1100 + 10 * 1000 + 6 * 1100 + 4 * 1375;
  const db = p5(disk);
  const row = db.sessions.find((x) => x.id === waiting.id) as RawP5Session;
  assert.deepEqual([row.status, row.subjectId, row.points], ["planted", econ.id, Math.floor(milli / 1000)]);
  assert.deepEqual(row.days, { "2027-01-04": 600, "2027-01-05": 1195 }, "each second on the day it happened");
  assert.deepEqual(rowOf(db.daily["2027-01-04"]), [600, 300, true, false], "a past day lifted to its goal becomes a streak day");
  assert.deepEqual(rowOf(db.daily["2027-01-05"]), [1195, 600, true, false]);
  assert.deepEqual([db.tree.totalPoints, db.subjects.find((x) => x.id === econ.id)?.points], [31, 31]);
  assert.deepEqual(kinds(heard, "goal"), [{ date: "2027-01-05", focusedS: 1195, goalS: 600 }], "the goal event is for today only");
  assert.ok(done.planted && done.planted.plantedAt === now && done.planted.isNew && done.planted.slot === 0, "planted now, in slot 0, a new species");
  assert.deepEqual(done.planted, rollPlantOf(done.planted, waiting.id, 1795), "P4's roll by its longest run");
  assert.deepEqual(kinds(heard, "planted"), [done.planted]);
  assert.deepEqual(done.sessions, []);
  assert.deepEqual(kinds(heard, "inbox").at(-1), { count: 0 });
  await rejects(store.resolveInbox(waiting.id, "discard"), /^That session is not in the inbox\.$/, "planted already");
  await rejects(store.resolveInbox("nope", "discard"), /^That session is not in the inbox\.$/, "unknown");
  // Planting a second session today that meets today's goal again sends no second goal event (once a date).
  feed(store, 130, DOCS);
  feed(store, 61, NOTEPAD);
  const [second] = await store.listInbox();
  await store.resolveInbox(second.id, "plant", econ.id);
  assert.equal(kinds(heard, "goal").length, 1);
  // A legendary owed takes the roll's place: 99 h 59 min counted, then 20 minutes planted from the inbox reach 100 hours.
  const legend = new Fake();
  craft(legend, { sessions: [], daily: [{ date: "2026-12-01", focusedS: 359_940, goalS: 0, streakDay: false, freezeUsed: false, updatedAt: 0 }] });
  t = at(2027, 1, 4, 9);
  nextTick = t + 60_000;
  const lstore = open(legend);
  feed(lstore, 241, DOCS);
  feed(lstore, 61, NOTEPAD);
  const [big] = await lstore.listInbox();
  const grown = await lstore.resolveInbox(big.id, "plant", "subject-1");
  assert.deepEqual([grown.planted?.species, grown.planted?.rarity], ["glasswing-sapling", "legendary"]);
  ok("p5 inbox plant: minutes on the days they happened, by run and goal; a past day's streak; today's goal event once; planted now by P4's rules, legendaries owed");
}

/** What P4's roll plants for a session planted alone in a fresh garden (no epics yet, no legendaries owed). */
function rollPlantOf(planted: Planted, sessionId: string, longestRunS: number): Planted {
  return { ...planted, ...rollPlant(sessionId, longestRunS, 0) };
}

// ---- P5.10 The inbox: reassign, split, discard ----
{
  const start = at(2027, 1, 4, 9);
  const { store, disk, heard } = await p5Garden(start);
  const econ = await store.createSubject("Econ", null);
  // 15 minutes of study (895 s), 2 minutes idle, 15 more (900 s), then 5 minutes elsewhere.
  const s0 = t;
  feed(store, 180, DOCS);
  feed(store, 24, AWAY);
  const run2 = t - 5_000;
  feed(store, 180, DOCS);
  const end = t - 5_000;
  feed(store, 61, NOTEPAD);
  const [one] = await store.listInbox();
  assert.deepEqual([one.startedAt, one.endedAt, one.focusedS, one.idleS, one.longestRunS], [s0, end, 1795, 120, 900]);
  // Reassign: a live subject; it stays in the inbox.
  await rejects(store.resolveInbox(one.id, "reassign"), /^Pick a subject first\.$/, "no subject");
  await rejects(store.resolveInbox(one.id, "reassign", "nobody"), /^That subject is gone\.$/, "unknown subject");
  const re = await store.resolveInbox(one.id, "reassign", econ.id);
  assert.deepEqual([re.planted, re.sessions.map((x) => [x.id, x.subjectId])], [null, [[one.id, econ.id]]]);
  // Split: strictly inside, a whole ms.
  for (const bad of [s0, end, s0 - 1, end + 1, s0 + 0.5, NaN]) await rejects(store.resolveInbox(one.id, "split", null, bad), /^Pick a time inside the session\.$/, `split at ${bad}`);
  await rejects(store.resolveInbox(one.id, "split"), /^Pick a time inside the session\.$/, "split with no time");
  // Between the runs (in the idle gap): two parts of 895 s and 900 s, both to the inbox, no run cut; idle shared by wall time.
  const gap = s0 + 1_000_000;
  assert.deepEqual(one.runs, [[s0, s0 + 895_000], [run2, run2 + 900_000]], "the list gives the runs a preview of a split needs");
  assert.deepEqual(splitPreview(one, gap), { first: 14, second: 15, kept: [true, true] });
  const split = await store.resolveInbox(one.id, "split", null, gap);
  const wall = end - s0;
  const idle1 = Math.floor((120 * (gap - s0)) / wall);
  assert.deepEqual(
    split.sessions.map((x) => [x.id === one.id, x.subjectId, x.startedAt, x.endedAt, x.focusedS, x.idleS, x.longestRunS]),
    [
      [true, econ.id, s0, gap, 895, idle1, 895],
      [false, econ.id, gap, end, 900, 120 - idle1, 900],
    ],
  );
  const secondId = split.sessions[1].id;
  assert.ok(UUID7.test(secondId));
  let runs = p5(disk).runs;
  assert.deepEqual(runs.map((r) => [r.sessionId === one.id ? 1 : 2, r.startedAt, r.endedAt, r.endedBy]), [[1, s0, s0 + 895_000, "idle"], [2, run2, run2 + 900_000, "neutral"]]);
  // Across a run: the run is cut there; a part under 10 minutes is discarded.
  const cut = run2 + 400_000;
  assert.deepEqual(splitPreview(split.sessions[1], cut), { first: 6, second: 8, kept: [false, false] }, "the preview says what the split then does");
  const again = await store.resolveInbox(secondId, "split", null, cut);
  assert.deepEqual(again.sessions.map((x) => x.id), [one.id], "the 400 s part is discarded, the 500 s part too");
  const db = p5(disk);
  const parts = db.sessions.filter((x) => x.id === secondId || (x.startedAt === cut && x.source === "auto"));
  assert.deepEqual(parts.map((x) => [x.startedAt, x.endedAt, x.focusedS, x.status, x.longestRunS]), [[gap, cut, 400, "discarded", 400], [cut, end, 500, "discarded", 500]]);
  runs = db.runs.filter((r) => r.sessionId !== one.id);
  assert.deepEqual(runs.map((r) => [r.sessionId === secondId, r.startedAt, r.endedAt, r.endedBy]), [[true, run2, cut, "split"], [false, cut, run2 + 900_000, "neutral"]], "the second half keeps how the run ended");
  // Discard.
  const gone = await store.resolveInbox(one.id, "discard");
  assert.deepEqual(gone.sessions, []);
  assert.equal(p5(disk).sessions.find((x) => x.id === one.id)?.status, "discarded");
  assert.deepEqual(kinds(heard, "inbox"), [{ count: 1 }, { count: 2 }, { count: 1 }, { count: 0 }]);
  assert.equal(p5(disk).tree.totalPoints, 0, "none of it credited anything");
  // The pure split, its shares and runs, on its own.
  const pure = splitSession({ startedAt: 0, endedAt: 3_000_000, focusedS: 1500, idleS: 7, distractedS: 3 }, [{ id: "r", startedAt: 0, endedAt: 1_500_000 }], 1_000_500, (from, s) => ({ ...from, id: "r2", startedAt: s }));
  assert.deepEqual([pure.first.focusedS, pure.second.focusedS, pure.first.idleS, pure.second.idleS, pure.first.distractedS, pure.second.distractedS], [1000, 500, 2, 5, 1, 2]);
  assert.deepEqual([pure.first.status, pure.second.status, pure.first.longestRunS, pure.second.longestRunS], ["inbox", "discarded", 1000, 499]);
  ok("p5 inbox: reassign keeps it waiting; split cuts runs at the time, shares idle and distracted by wall time, discards parts under 10 minutes; discard");
}

// ---- P5.11 Lock-in: appearances, Back to work (10 s), Allow 5 min (300 s), ignored, lockin.on, never in an auto session ----
{
  const start = at(2027, 1, 4, 9);
  const { store, disk, heard } = await p5Garden(start);
  const econ = await store.createSubject("Econ", null);
  feed(store, 1, NOTEPAD);
  const session = await store.startSession(econ.id);
  const rules = await store.listRules();
  const yt = (rules.find((r) => r.label === "YouTube") as Rule).id;
  const discord = (rules.find((r) => r.label === "Discord") as Rule).id;
  feed(store, 12, DOCS);
  const shownAt = t;
  feed(store, 3, YOUTUBE); // one appearance: nothing new while it shows
  feed(store, 2, DISCORD); // another rule, still showing: nothing new
  let lockins = kinds(heard, "lockin") as LockinEvent[];
  let blocks = p5(disk).blocks;
  assert.equal(lockins.length, 1);
  assert.deepEqual(blocks.map((b) => [b.sessionId, b.ruleId, b.at, b.response]), [[session.id, yt, shownAt, null]]);
  assert.deepEqual(lockins[0], { show: true, blockId: blocks[0].id, label: "YouTube", goalLeftS: 7200 }, "today's goal left: nothing counted yet");
  // Back to work: hidden; the same rule cannot show again for 10 s.
  await store.lockinRespond("back");
  feed(store, 2, YOUTUBE); // +0 s and +5 s: quiet
  assert.equal(p5(disk).blocks.length, 1);
  feed(store, 1, YOUTUBE); // +10 s: a new appearance
  blocks = p5(disk).blocks;
  assert.deepEqual(blocks.map((b) => b.response), ["back", null]);
  // Allow 5 min: that rule cannot show for 300 s; another rule can.
  await store.lockinRespond("allow5");
  const allowed = t;
  feed(store, 59, YOUTUBE); // up to +295 s
  assert.equal(p5(disk).blocks.length, 2);
  feed(store, 1, DISCORD);
  assert.deepEqual([p5(disk).blocks.length, p5(disk).blocks[2].ruleId], [3, discord], "Discord is not quieted");
  feed(store, 1, DOCS); // hidden as ignored when the blocked app leaves the front
  assert.equal(p5(disk).blocks[2].response, "ignored");
  assert.equal(t, allowed + 305_000);
  feed(store, 1, YOUTUBE); // past 300 s after Allow 5 min: shows again
  assert.equal(p5(disk).blocks.length, 4);
  // The session ending while it shows: ignored, hidden.
  await store.stopSession();
  blocks = p5(disk).blocks;
  assert.deepEqual(blocks.map((b) => b.response), ["back", "allow5", "ignored", "ignored"]);
  lockins = kinds(heard, "lockin") as LockinEvent[];
  assert.deepEqual(lockins.map((l) => [l.show, l.blockId]), blocks.flatMap((b) => [[true, b.id], [false, b.id]]), "each appearance shows once and hides once");
  // Nothing showing: an answer fails. An answer that is not one fails first.
  await rejects(store.lockinRespond("back"), /^The overlay is not showing\.$/, "nothing showing");
  await rejects(store.lockinRespond("later" as "back"), /^Unknown action\.$/, "unknown answer");
  // lockin.on "0": distraction still counts as distracted, but nothing shows; turning it off hides one showing.
  await store.startSession(econ.id);
  feed(store, 2, YOUTUBE);
  assert.equal(p5(disk).blocks.length, 5);
  await store.setSetting("lockin.on", "0");
  feed(store, 3, YOUTUBE);
  assert.deepEqual([p5(disk).blocks.length, p5(disk).blocks[4].response], [5, "ignored"]);
  const off = await store.stopSession();
  assert.equal(off.session.distractedS, 20);
  // Auto sessions never show it.
  await store.setSetting("lockin.on", "1");
  feed(store, 5, DOCS);
  feed(store, 5, YOUTUBE);
  assert.equal((await store.getGarden()).openSession?.source, "auto");
  assert.equal(p5(disk).blocks.length, 5);
  // Allow 5 min holds for the session it was pressed in, through Tracking off and on, and is over at the next Start, as in Rust.
  {
    const quiet = await p5Garden(at(2027, 1, 4, 9));
    const maths = await quiet.store.createSubject("Maths", null);
    const appearances = (): number => p5(quiet.disk).blocks.length;
    await quiet.store.startSession(maths.id);
    feed(quiet.store, 1, YOUTUBE);
    await quiet.store.lockinRespond("allow5");
    feed(quiet.store, 3, YOUTUBE);
    await quiet.store.setSetting("tracker.on", "0");
    await quiet.store.setSetting("tracker.on", "1");
    feed(quiet.store, 3, YOUTUBE);
    assert.equal(appearances(), 1, "still allowed after Tracking off and on");
    await quiet.store.stopSession();
    await quiet.store.startSession(maths.id);
    feed(quiet.store, 1, YOUTUBE);
    assert.equal(appearances(), 2, "a new session starts with nothing allowed");
  }
  // Somebody sits still: an IDLE sample leaves the overlay up, and brings it back when the 5 minutes are up; its time is still idle.
  {
    const still = await p5Garden(at(2027, 1, 4, 9));
    const maths = await still.store.createSubject("Maths", null);
    const responses = (): (string | null)[] => p5(still.disk).blocks.map((b) => b.response);
    await still.store.startSession(maths.id);
    feed(still.store, 1, YOUTUBE);
    feed(still.store, 30, AWAY);
    assert.deepEqual(responses(), [null], "still up after minutes of nothing");
    assert.equal((await still.store.getGarden()).openSession?.idleS, 150);
    await still.store.lockinRespond("allow5");
    feed(still.store, 24, YOUTUBE);
    feed(still.store, 36, AWAY); // up to +295 s
    assert.deepEqual(responses(), ["allow5"]);
    feed(still.store, 1, AWAY);
    assert.deepEqual(responses(), ["allow5", null], "back at 300 s, with nobody at the keyboard");
    feed(still.store, 1, NOTEPAD);
    assert.deepEqual(responses(), ["allow5", "ignored"], "the app has left the front");
    feed(still.store, 3, AWAY);
    assert.equal(responses().length, 2, "idle in front of nothing blocked");
    // Tracking off and on: what was in front before is not known any more.
    feed(still.store, 1, YOUTUBE);
    await still.store.setSetting("tracker.on", "0");
    await still.store.setSetting("tracker.on", "1");
    feed(still.store, 3, AWAY);
    assert.deepEqual(responses(), ["allow5", "ignored", "ignored"]);
  }
  // The pure rule.
  const l = newLockin();
  const distract = (ruleId: string): Classed => ({ state: "distract", subjectId: null, ruleId });
  assert.deepEqual(lockinOnSample(l, distract("a"), 0, true), { show: { ruleId: "a" } });
  shown(l, "b1", "a");
  assert.equal(lockinOnSample(l, distract("b"), 5_000, true), null);
  assert.deepEqual(lockinRespond(l, "back", 6_000), { blockId: "b1", ruleId: "a" });
  assert.deepEqual([lockinOnSample(l, distract("a"), 15_999, true), lockinOnSample(l, distract("a"), 16_000, true)], [null, { show: { ruleId: "a" } }]);
  assert.equal(lockinOnSample(l, distract("a"), 16_000, false), null, "inactive: nothing");
  shown(l, "b2", "a");
  assert.deepEqual(lockinOnSample(l, { state: "study", subjectId: null, ruleId: "x" }, 17_000, true), { hide: { blockId: "b2", ruleId: "a" } }, "hidden when it leaves the front");
  assert.equal(lockinRespond(l, "back", 17_500), null, "nothing showing: no answer");
  const idle: Classed = { state: "idle", subjectId: null, ruleId: null };
  assert.equal(lockinOnSample(l, idle, 18_000, true), null, "idle after study: nothing in front");
  assert.deepEqual(lockinOnSample(l, distract("a"), 18_500, true), { show: { ruleId: "a" } });
  assert.deepEqual(lockinOnSample(l, idle, 19_000, true), { show: { ruleId: "a" } }, "idle in front of a: as a's sample");
  shown(l, "b2b", "a");
  assert.equal(lockinOnSample(l, idle, 19_500, true), null, "idle leaves it up");
  assert.deepEqual(lockinOnSample(l, idle, 19_600, false), { hide: { blockId: "b2b", ruleId: "a" } }, "lock-in turned off");
  shown(l, "b3", "a");
  assert.deepEqual(lockinRespond(l, "allow5", 20_000), { blockId: "b3", ruleId: "a" });
  assert.deepEqual([lockinOnSample(l, distract("a"), 319_999, true), lockinOnSample(l, distract("a"), 320_000, true)], [null, { show: { ruleId: "a" } }]);
  assert.equal(lockinRespond(newLockin(), "allow5", 0), null);
  assert.equal(goalLeftS(600, 900), 0);
  ok("p5 lock-in: one appearance at a time with its blocks row; back quiets the rule 10 s, allow5 300 s; ignored when it leaves or the session ends; lockin.on; never auto");
}

// ---- P5.11b Merging moves the keyword rules, deleted ones too (db.rs merge_subjects) ----
{
  const { store } = await p5Garden(at(2027, 1, 4, 9));
  const econ = await store.createSubject("Econ", null);
  const chinese = await store.createSubject("Chinese B", null);
  const kept = await store.createRule({ kind: "map", matchOn: "title", pattern: "macro", label: "Econ", subjectId: econ.id });
  const gone = await store.createRule({ kind: "map", matchOn: "title", pattern: "micro", label: "Econ", subjectId: econ.id });
  const other = await store.createRule({ kind: "map", matchOn: "title", pattern: "HSK", label: "Chinese B", subjectId: chinese.id });
  await store.deleteRule(gone.id);
  await store.mergeSubjects(econ.id, chinese.id);
  const now = (await store.listRules()).filter((r) => r.kind === "map");
  assert.deepEqual(now.map((r) => [r.id, r.subjectId]).sort(), [[kept.id, chinese.id], [other.id, chinese.id]].sort());
  assert.deepEqual(feed(store, 1, { app: "chrome.exe", title: "Macro notes - Google Docs", idleS: 0 }).map((c) => c?.subjectId), [chinese.id], "its titles count for the subject it went into");
  await store.restore("rules", gone.id);
  assert.equal((await store.listRules()).find((r) => r.id === gone.id)?.subjectId, chinese.id, "a rule restored later has a live subject");
  ok("p5 merge: the keyword rules go to the subject merged into, deleted ones too");
}

// ---- P5.12 get_garden and track() ----
{
  const start = at(2027, 1, 4, 9);
  const { store, disk } = await p5Garden(start);
  let g = await store.getGarden();
  assert.deepEqual([g.inboxCount, g.tracker], [0, { on: true, available: false, titles: "on" }]);
  // track(): 5 s samples on the dev clock, a tick each 60 s of it.
  const ticks: Tick[] = [];
  await store.onTick((x) => ticks.push(x));
  const classes = store.track(12, DOCS);
  assert.equal(classes.length, 144);
  assert.ok(classes.every((c) => c?.state === "study"));
  g = await store.getGarden();
  assert.deepEqual([g.openSession?.source, g.openSession?.focusedS], ["auto", 715]);
  assert.equal(ticks.length, 0, "an auto session's 60 s saves send no tick");
  assert.equal(Number(disk.getItem(SKEW_KEY)), 12 * MIN, "the dev clock moved on");
  store.track(6, NOTEPAD);
  g = await store.getGarden();
  assert.deepEqual([g.openSession, g.inboxCount], [null, 1]);
  // Stop on an auto session closes it at its last STUDY sample, ended 'stop': counted when it went to the inbox, with one tick crediting nothing.
  store.track(11, DOCS);
  const last = t + Number(disk.getItem(SKEW_KEY));
  const stopped = await store.stopSession();
  assert.deepEqual([stopped.counted, stopped.planted, stopped.session.focusedS, stopped.session.source], [true, null, 655, "auto"]);
  const closedRow = p5(disk).sessions.find((x) => x.id === stopped.session.id) as RawP5Session;
  assert.deepEqual([closedRow.status, closedRow.endedAt], ["inbox", last]);
  assert.deepEqual(ticks, [{ subjectId: "", pointsDelta: 0, totalPoints: 0, focusedS: 655 }]);
  assert.equal(p5(disk).runs.at(-1)?.endedBy, "stop");
    ok("p5 get_garden: inboxCount, tracker on and available; track() moves the dev clock in 5 s samples and ticks every 60 s");
}

// ---- P5.13 Privacy: a marker in every app name and title is found nowhere afterwards ----
{
  const MARKER = "SECRET-7f3a9c-TITLE";
  const start = at(2027, 1, 4, 9);
  const { store, disk, heard } = await p5Garden(start);
  const logged: string[] = [];
  const keep = { log: console.log, warn: console.warn, error: console.error };
  const spy = (...args: unknown[]): void => void logged.push(args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(" "));
  console.warn = spy;
  console.error = spy;
  try {
    const econ = await store.createSubject("Econ", null);
    await store.createRule({ kind: "map", matchOn: "title", pattern: "lecture", label: "Lectures", subjectId: econ.id });
    const mark = (s: Sample): Sample => ({ app: `C:\\${MARKER}\\${s.app}`, title: `${MARKER} ${s.title} ${MARKER}`, idleS: s.idleS });
    const classes: Sample[] = [DOCS, NOTEPAD, AWAY, YOUTUBE, DISCORD, { app: "chrome.exe", title: "Econ lecture 4 - YouTube", idleS: 0 }].map(mark);
    let fed = 0;
    // Half in manual sessions (lock-in on), half with auto sessions opening and closing.
    for (let round = 0; fed < 12_000; round++) {
      if (round % 2 === 0) await store.startSession(econ.id);
      for (let block = 0; block < 12; block++) {
        // Manual rounds go through every class; auto rounds study two blocks in three, so their sessions reach the inbox.
        const s = round % 2 === 0 ? classes[(round + block) % classes.length] : block % 3 === 2 ? classes[1 + ((round + block) % 4)] : classes[block % 2 === 0 ? 0 : 5];
        feed(store, 25, s);
        fed += 25;
        if (block === 4 && round % 2 === 0) await store.lockinRespond(round % 4 === 0 ? "back" : "allow5").catch((e: Error) => assert.equal(e.message, "The overlay is not showing."));
      }
      if (round % 2 === 0) await store.stopSession();
      else feed(store, 61, mark(NOTEPAD));
    }
    // Inbox actions on what waits.
    let inbox = await store.listInbox();
    assert.ok(inbox.length >= 4, `the history left sessions in the inbox (${inbox.length})`);
    await store.resolveInbox(inbox[0].id, "plant", econ.id);
    await store.resolveInbox(inbox[1].id, "reassign", econ.id);
    await store.resolveInbox(inbox[1].id, "split", null, Math.floor((inbox[1].startedAt + inbox[1].endedAt) / 2));
    inbox = await store.listInbox();
    await store.resolveInbox(inbox[inbox.length - 1].id, "discard");
    await store.getGarden();
    open(disk); // and a launch over it
  } finally {
    console.warn = keep.warn;
    console.error = keep.error;
  }
  // Every byte the dev store keeps (its rows, the dev clock, anything set aside), every event it sent, every log line: no marker.
  for (const [key, value] of disk.map) assert.ok(!key.includes(MARKER) && !value.includes(MARKER), `storage key ${key} holds no title`);
  assert.ok(!JSON.stringify(heard).includes(MARKER), "no event carries a title");
  assert.ok(!logged.some((line) => line.includes(MARKER)), "nothing logged a title");
  // Every text cell of every table.
  const db = JSON.parse(disk.getItem(DB_KEY) as string) as Record<string, unknown>;
  let cells = 0;
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      cells++;
      assert.ok(!v.includes(MARKER), "a text cell holds the title");
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(db);
  const p = p5(disk);
  assert.ok(cells > 1000 && p.blocks.length > 20 && p.runs.length > 50 && p.sessions.some((s) => s.source === "auto" && s.status === "planted"), "the history reached every table");
  assert.ok(kinds(heard, "sample").length >= 12_000 - 61 * 20);
  ok("p5 privacy: 12,000 samples of every class with a marker in app and title, manual and auto, inbox actions and a launch: the marker is in no row, key, event or log");
}

// ---- P5.R Review fixes, each the same in db.rs (cargo test has its twin) ----
{
  // The first sample of a session covers 0, however late after Start it comes (engine.rs the_first_sample_covers_nothing_however_late_it_comes).
  {
    const start = at(2027, 1, 4, 9);
    const { store } = await p5Garden(start);
    const subject = await store.createSubject("Econ", null);
    feed(store, 1, NOTEPAD);
    t = start + 14_094_400;
    const t0 = t;
    await store.startSession(subject.id);
    for (const d of [4_700, 9_700, 14_700, 20_300, 25_300, 30_300, 60_301]) {
      t = t0 + d;
      store.sample(DOCS);
    }
    store.tick();
    assert.equal((await store.getGarden()).openSession?.focusedS, 25, "the first sample covers 0, the last one a sleep");
    await store.stopSession();
  }
  // A refused Start (a deleted or archived subject) leaves the open auto session as it was.
  {
    const { store } = await p5Garden(at(2027, 1, 4, 9));
    const econ = await store.createSubject("Econ", null);
    const gone = await store.createSubject("Gone", null);
    const resting = await store.createSubject("Resting", null);
    await store.deleteSubject(gone.id);
    await store.archiveSubject(resting.id, true);
    feed(store, 57, DOCS);
    const id = (await store.getGarden()).openSession?.id;
    await rejects(store.startSession(gone.id), /That subject is gone/, "a deleted subject");
    await rejects(store.startSession(resting.id), /archived/, "an archived subject");
    feed(store, 1, DOCS);
    const open = (await store.getGarden()).openSession;
    assert.deepEqual([open?.id, open?.source, open?.focusedS], [id, "auto", 57 * 5], "the auto session goes on, its time kept");
    await store.stopSession();
    void econ;
  }
  // Lock-in: a sample that is not DISTRACT or IDLE hides the appearance; while it shows, another rule's DISTRACT sample starts nothing.
  {
    const { store, disk, heard } = await p5Garden(at(2027, 1, 4, 9));
    const subject = await store.createSubject("Econ", null);
    feed(store, 1, NOTEPAD);
    await store.startSession(subject.id);
    feed(store, 2, DOCS);
    feed(store, 1, DISCORD);
    feed(store, 2, YOUTUBE);
    assert.equal(p5(disk).blocks.length, 1, "one appearance, whatever the rule");
    feed(store, 1, AWAY);
    assert.deepEqual(
      p5(disk).blocks.map((b) => b.response),
      [null],
      "an IDLE sample leaves it up",
    );
    feed(store, 1, NOTEPAD);
    assert.deepEqual(
      p5(disk).blocks.map((b) => b.response),
      ["ignored"],
      "a NEUTRAL one hides it",
    );
    const lockins = kinds(heard, "lockin") as { show: boolean; label: string }[];
    assert.deepEqual(
      lockins.map((x) => [x.show, x.label]),
      [
        [true, "Discord"],
        [false, "Discord"],
      ],
    );
    // A launch close while an appearance shows answers it 'ignored' too.
    feed(store, 1, DISCORD);
    assert.equal(p5(disk).blocks[1].response, null);
    open(disk);
    assert.deepEqual(
      p5(disk).blocks.map((b) => b.response),
      ["ignored", "ignored"],
      "the launch close ends the appearance with its session",
    );
  }
  // The handovers between the clock and samples tick and save at once, as commands.rs sync does; with Tracking off the state word is null.
  {
    const start = at(2027, 1, 4, 9);
    const { store, disk, heard } = await p5Garden(start);
    const subject = await store.createSubject("Econ", null);
    const s = await store.startSession(subject.id); // no sample yet: the clock drives it
    t += 15_000;
    nextTick = t + 60_000;
    feed(store, 1, DOCS); // the tracker is found: the clock's 15 s are ticked and saved, and this sample covers 0
    const row = (): RawP5Session => p5(disk).sessions.find((x) => x.id === s.id) as RawP5Session;
    assert.deepEqual([row().focusedS, row().longestRunS], [15, 15], "saved at the handover");
    assert.equal((kinds(heard, "tick").at(-1) as Tick).focusedS, 15, "and a tick sent");
    feed(store, 6, DOCS);
    feed(store, 4, YOUTUBE);
    const ticks = kinds(heard, "tick").length;
    await store.setSetting("tracker.on", "0");
    assert.equal(kinds(heard, "tick").length, ticks + 1, "turning Tracking off ticks the samples so far");
    assert.deepEqual([row().focusedS, row().distractedS], [15 + 30, 20], "and saves them");
    assert.equal((await store.getGarden()).openSession?.state, null, "no state word once the clock drives it");
    await store.stopSession();
  }
  // Planting runs the freezes first (db_p5.rs plant_inbox_tx); a planted past day gives back a freeze spent on it; today's planted time counts for the
  // open manual session's goal bonus.
  {
    const { store, disk } = await p5Garden(at(2027, 1, 10, 9)); // a Sunday
    const econ = await store.createSubject("Econ", null);
    for (let d = 1; d <= 7; d++) await store.setSetting(`goal.${d}`, "5");
    const auto = async (when: number): Promise<string> => {
      t = when;
      nextTick = t + 60_000;
      feed(store, 121, DOCS);
      const id = (await store.getGarden()).openSession?.id as string;
      await store.stopSession();
      return id;
    };
    const sun = await auto(at(2027, 1, 10, 9));
    await store.resolveInbox(sun, "plant", econ.id);
    // Monday is the first missed day of a new week; a plant on Thursday writes its freeze at once, with no read of the garden between.
    t = at(2027, 1, 14, 9);
    nextTick = t + 60_000;
    feed(store, 121, DOCS);
    const thuId = p5(disk).sessions.find((x) => x.status === "open")?.id as string;
    store.tick();
    await store.stopSession();
    await store.resolveInbox(thuId, "plant", econ.id);
    assert.equal(p5(disk).daily["2027-01-11"]?.freezeUsed, true, "the plant wrote Monday's freeze");
  }
  {
    const { store, disk } = await p5Garden(at(2027, 1, 11, 9)); // a Monday
    const econ = await store.createSubject("Econ", null);
    for (let d = 1; d <= 7; d++) await store.setSetting(`goal.${d}`, "5");
    const auto = async (when: number): Promise<string> => {
      t = when;
      nextTick = t + 60_000;
      feed(store, 121, DOCS);
      const id = (await store.getGarden()).openSession?.id as string;
      await store.stopSession();
      return id;
    };
    const mon = await auto(at(2027, 1, 11, 9));
    await store.resolveInbox(mon, "plant", econ.id);
    const tue = await auto(at(2027, 1, 12, 9));
    const wed = await auto(at(2027, 1, 13, 9));
    t = at(2027, 1, 13, 11);
    await store.resolveInbox(tue, "plant", econ.id);
    await store.resolveInbox(wed, "plant", econ.id);
    assert.deepEqual([p5(disk).daily["2027-01-12"].focusedS, p5(disk).daily["2027-01-12"].streakDay, p5(disk).daily["2027-01-12"].freezeUsed], [600, true, false], "a streak day keeps no freeze");
    t = at(2027, 1, 15, 9); // Friday; Thursday missed
    const g = await store.getGarden();
    assert.deepEqual([g.streak.current, g.streak.freezeLeft], [3, 0], "Mon, Tue, Wed, with the week's freeze on Thursday");
  }
  {
    const start = at(2027, 1, 15, 8); // a Friday
    const { store } = await p5Garden(start);
    const econ = await store.createSubject("Econ", null);
    await store.setSetting("lockin.on", "0");
    await store.setSetting("goal.5", "30");
    feed(store, 361, DOCS); // 30 minutes, today
    const inbox = (await store.getGarden()).openSession?.id as string;
    await store.stopSession();
    t = start + 3_600_000;
    nextTick = t + 600_000;
    const s = await store.startSession(econ.id);
    feed(store, 121, DOCS);
    t -= 5_000;
    store.tick();
    t += 5_000;
    assert.equal((await store.getGarden()).openSession?.points, 10);
    await store.resolveInbox(inbox, "plant", econ.id);
    nextTick = t;
    feed(store, 120, DOCS);
    const stopped = await store.stopSession();
    assert.deepEqual([stopped.session.id, stopped.session.focusedS, stopped.session.points], [s.id, 1200, 21], "minutes 11 to 20 start with the goal met: x1.1");
  }
  // A manual session never ends before its own runs: at its Stop when samples drive it, at its last run's saved end at a launch close.
  {
    const { store, disk } = await p5Garden(at(2027, 1, 4, 9));
    const subject = await store.createSubject("Econ", null);
    feed(store, 1, NOTEPAD);
    const s = await store.startSession(subject.id);
    feed(store, 133, DOCS);
    t += 20 * MIN;
    nextTick = t;
    feed(store, 24, DOCS);
    store.tick();
    open(disk);
    const row = p5(disk).sessions.find((x) => x.id === s.id) as RawP5Session;
    const lastRunEnd = Math.max(...p5(disk).runs.filter((r) => r.sessionId === s.id).map((r) => r.endedAt));
    assert.equal(row.endedAt, lastRunEnd, "a launch close ends it at its last run's end");
  }
  // The clock path keeps P2's gap cap: a gap over 2 minutes counts 120 s; a clock set back counts nothing. A skip of the dev clock counts in full.
  {
    const { store } = await p5Garden(at(2027, 1, 4, 9));
    await store.setSetting("tracker.on", "0");
    const subject = await store.createSubject("Econ", null);
    await store.startSession(subject.id);
    after(store, MIN);
    t += 1_182_000;
    assert.equal(store.tick()?.focusedS, 60 + 120, "the machine slept: 2 minutes count");
    // get_garden shows the clock's time since the last tick, as commands.rs garden does.
    t += 40_000;
    assert.equal((await store.getGarden()).openSession?.focusedS, 60 + 120 + 40);
    assert.equal(store.skip(10 * MIN)?.focusedS, 60 + 120 + 40 + 600, "a dev skip is study, counted in full");
    await store.stopSession();
  }
  // Settings: rules.seeded cannot be set (any case); idle.s takes any number of leading zeros, as db_p5.rs parse_idle does.
  {
    const { store } = await p5Garden(at(2027, 1, 4, 9));
    for (const key of ["rules.seeded", "Rules.Seeded", " rules.seeded "]) await rejects(store.setSetting(key, "0"), /cannot be changed/, key);
    await store.setSetting("idle.s", "000000120");
    assert.equal((await store.getSettings())["idle.s"], "120");
    await rejects(store.setSetting("idle.s", "0000018000"), /idle limit/, "past 1800 with zeros in front");
    // The trash lists rules latest deleted first, then by id, as db.rs list_trash.
    const rules = await store.listRules();
    await store.deleteRule(rules[0].id);
    t += 1000;
    await store.deleteRule(rules[1].id);
    assert.deepEqual(
      (await store.listTrash()).rules.map((r) => r.id),
      [rules[1].id, rules[0].id],
    );
  }
  ok("p5 review fixes: the first sample covers 0; a refused Start keeps the auto session; IDLE hides the overlay and another rule starts nothing while it shows; a launch close answers it; handovers tick and save; plants run the freezes and give a freeze back; planted time counts for the open session's goal; a session never ends before its runs; the gap cap and the clock peek; settings and the trash order");
}

// ==== P6: stats rows, stats.term and exports (spec 2.10) ====

// ---- P6.1 get_stats: counted sessions only, their days, runs and blocked attempts; removed rows marked; today with no row ----
{
  const start = at(2027, 1, 4, 9);
  const { store, disk } = await p5Garden(start);
  const ib = await store.createSection("IB");
  const econ = await store.createSubject("Econ", ib.id);
  const math = await store.createSubject("Math", null);
  const rules = await store.listRules();
  const yt = (rules.find((r) => r.label === "YouTube") as Rule).id;
  let stats = await store.getStats();
  assert.deepEqual([stats.now, stats.today, stats.sessions, stats.daily], [t, "2027-01-04", [], [{ date: "2027-01-04", focusedS: 0, goalS: 7200, streakDay: false, freezeUsed: false }]]);
  assert.deepEqual(stats.rules.map((r) => r.label), ["YouTube", "Instagram", "Discord", "Discord website", "Reddit", "X", "Steam"], "block rules only, in rule order");
  assert.deepEqual(stats.subjects.map((s) => s.id), [econ.id, math.id], "in tree order: those in no section last");
  assert.deepEqual(stats.subjects[1], { id: math.id, sectionId: null, name: "Math", color: math.color, sort: 0, archived: false, deleted: false, points: 0 });

  // A tracked manual session: not there under 10 focused minutes, then as its last tick saved it.
  feed(store, 1, NOTEPAD);
  const session = await store.startSession(econ.id);
  feed(store, 97, DOCS); // 0 to 480 s
  assert.deepEqual((await store.getStats()).sessions, [], "8 minutes do not count yet");
  feed(store, 36, DOCS); // to 660 s
  const shownAt = t;
  feed(store, 1, YOUTUBE); // the overlay shows
  t += 3_000;
  await store.lockinRespond("back");
  const pressed = t;
  t += 2_000;
  stats = await store.getStats();
  assert.equal(stats.sessions.length, 1);
  const open6 = stats.sessions[0];
  assert.deepEqual([open6.id, open6.subjectId, open6.source, open6.open, open6.startedAt], [session.id, econ.id, "manual", true, session.startedAt]);
  assert.deepEqual(open6.days, [["2027-01-04", open6.focusedS]]);
  assert.equal(stats.daily[0].focusedS, open6.focusedS, "its days add up to the daily row between ticks");
  assert.ok(open6.focusedS >= 600 && open6.focusedS <= 660 && open6.endedAt <= t && open6.endedAt >= open6.runs[0][1], JSON.stringify(open6));
  assert.deepEqual(open6.blocks, [{ ruleId: yt, at: shownAt, response: "back", respondedAt: pressed }], "the moment of the press, not of the overlay");
  // Allow 5 min keeps its time too; an ignored one has none.
  feed(store, 3, DOCS);
  const second = t;
  feed(store, 1, YOUTUBE);
  await store.lockinRespond("allow5");
  feed(store, 1, DOCS);
  feed(store, 1, DISCORD);
  feed(store, 1, DOCS);
  await store.stopSession();
  const closed = (await store.getStats()).sessions[0];
  assert.deepEqual(closed.blocks.map((b) => [b.at, b.response, b.respondedAt]), [[shownAt, "back", pressed], [second, "allow5", second + 5_000], [second + 10_000, "ignored", null]]);
  assert.deepEqual([closed.open, closed.runs.map((r) => r[2])], [false, ["distract", "distract", "distract", "stop"]]);
  assert.equal(closed.endedAt, (p5(disk).sessions.find((s) => s.id === session.id) as RawP5Session).endedAt);

  // An auto session is in none of it while open, nor in the inbox; planted, it is. A discarded one never is.
  feed(store, 200, hsk("Essay - Google Docs"));
  assert.equal((await store.getStats()).sessions.length, 1, "an open auto session");
  t += 6 * MIN;
  feed(store, 1, NOTEPAD);
  const waiting = await store.listInbox();
  assert.equal(waiting.length, 1);
  assert.equal((await store.getStats()).sessions.length, 1, "one in the inbox");
  await store.resolveInbox(waiting[0].id, "plant", math.id);
  await store.startSession(econ.id);
  feed(store, 13, DOCS);
  await store.stopSession();
  stats = await store.getStats();
  assert.deepEqual(stats.sessions.map((s) => [s.subjectId, s.source]), [[econ.id, "manual"], [math.id, "auto"]], "the one-minute session was discarded");
  assert.equal(stats.sessions.reduce((sum, s) => sum + s.focusedS, 0), stats.daily[0].focusedS);

  // Removed rows stay, marked and last; a merge moves the sessions; a rule since made an allow rule keeps its label for what it blocked.
  await store.updateRule(yt, { kind: "allow", flag: null });
  await store.deleteRule((rules.find((r) => r.label === "Discord") as Rule).id);
  await store.deleteRule((rules.find((r) => r.label === "Google Docs") as Rule).id);
  await store.deleteSubject(math.id);
  await store.deleteSection(ib.id);
  stats = await store.getStats();
  assert.deepEqual(stats.rules.map((r) => [r.label, r.deleted]), [["YouTube", false], ["Instagram", false], ["Discord website", false], ["Reddit", false], ["X", false], ["Steam", false], ["Discord", true]]);
  assert.deepEqual([stats.sections.map((s) => s.deleted), stats.subjects.map((s) => [s.name, s.deleted, s.points > 0])], [[true], [["Econ", false, true], ["Math", true, true]]]);
  const chem = await store.createSubject("Chem", null);
  await store.mergeSubjects(econ.id, chem.id);
  assert.deepEqual((await store.getStats()).sessions.map((s) => s.subjectId), [chem.id, math.id]);
  ok("p6 get_stats: counted sessions only, the open one as last saved; when each answer was given; removed, merged and changed rows; today with no row");
}

// ---- P6.2 A session with no days of its own is laid out from its start and split at midnight, in whole seconds ----
{
  const { store, disk } = await p5Garden(at(2027, 1, 4, 23) + 45 * MIN + 400);
  const subject = await store.createSubject("Econ", null);
  await store.startSession(subject.id);
  after(store, 30 * MIN);
  await store.stopSession();
  const db = JSON.parse(disk.getItem(DB_KEY) ?? "") as { sessions: { days?: object }[] };
  delete db.sessions[0].days;
  disk.setItem(DB_KEY, JSON.stringify(db));
  assert.deepEqual((await open(disk).getStats()).sessions[0].days, [["2027-01-04", 899], ["2027-01-05", 901]], "the midnight falls 0.6 s into a second: it goes to the day it ends in");
  ok("p6 get_stats: a session from before migration 003 is split at midnight and still adds up");
}

// ---- P6.3 stats.term ----
{
  const { store } = await p5Garden(at(2027, 1, 4, 9));
  for (const good of ["2027-01-04", "2026-09-01", "2024-02-29", ""]) {
    await store.setSetting("stats.term", good);
    assert.equal((await store.getSettings())["stats.term"], good);
  }
  for (const bad of ["2027-01-05", "2026-02-29", "2026-13-01", "2026-00-10", "2026-01-00", "2026-9-1", "2026/09/01", " 2026-09-01", "2026-09-01 ", "+2026-09-01", "today", "0"])
    await rejects(store.setSetting("stats.term", bad), /^Pick a date up to today\.$/, `term ${JSON.stringify(bad)}`);
  assert.equal((await store.getSettings())["stats.term"], "", "a refused date changes nothing");
  ok("p6 stats.term: a real date up to today, or nothing");
}

// ---- P6.4 Exports: every table and column of the Rust half's schema, rows it takes, a byte order mark on CSV, plain file names ----
{
  const start = at(2027, 1, 4, 9);
  t = start;
  const disk = new Fake();
  const files: { name: string; text: string; type: string }[] = [];
  const store = new DevStore({
    storage: disk,
    localDate: utcDate,
    clock: () => t,
    random: (n) => Uint8Array.from({ length: n }, (_, i) => (counter++ * 31 + i * 7) & 255),
    saveFile: (name, text, type) => {
      files.push({ name, text, type });
      return `Downloads/${name}`;
    },
  });
  store.demoStats(90, 3);
  await store.createSubject("\u7ecf\u6d4e", null);
  await store.deleteRule((await store.listRules())[0].id);
  assert.equal(await store.exportJson(), "Downloads/tilth-export-2027-01-04.json", "resolves to what the saver says");
  const out = JSON.parse(files[0].text) as { app: string; schema: number; exportedAt: number; tables: Record<string, Record<string, string | number | null>[]> };
  const folder = new URL("../src-tauri/migrations/", import.meta.url);
  const migrations = readdirSync(folder).filter((f) => f.endsWith(".sql")).sort();
  assert.deepEqual([out.app, out.schema, out.exportedAt], ["tilth", migrations.length, t]);
  const db = new DatabaseSync(":memory:");
  for (const file of migrations) db.exec(readFileSync(new URL(file, folder), "utf8"));
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => String(r.name));
  assert.deepEqual(Object.keys(out.tables), names, "every table");
  // Every id a row points to must be there too, checked at the commit.
  db.exec("BEGIN; PRAGMA defer_foreign_keys = ON");
  for (const name of names) {
    const columns = db.prepare(`PRAGMA table_info("${name}")`).all().map((r) => String(r.name));
    assert.ok(out.tables[name].length > 0, `${name} has rows to check`);
    for (const row of out.tables[name]) assert.deepEqual(Object.keys(row), columns, `${name}'s columns`);
    const insert = db.prepare(`INSERT INTO "${name}" VALUES (${columns.map(() => "?").join(", ")})`);
    for (const row of out.tables[name]) insert.run(...Object.values(row));
  }
  db.exec("COMMIT");
  assert.ok(out.tables.rules.some((r) => r.deleted_at !== null) && out.tables.blocks.some((b) => b.responded_at !== null) && out.tables.subjects.some((s) => s.name === "\u7ecf\u6d4e"));
  assert.deepEqual(db.prepare("SELECT SUM(focused_s) AS s FROM session_days").get()?.s, db.prepare("SELECT SUM(focused_s) AS s FROM daily").get()?.s, "the days add up to the daily rows");
  assert.deepEqual(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE status = 'inbox'").get()?.n, 2);

  assert.equal(await store.saveCsv("tilth-trend-2027-01-01-to-2027-01-04.csv", "a,b\r\n"), "Downloads/tilth-trend-2027-01-01-to-2027-01-04.csv");
  assert.deepEqual(files[1], { name: "tilth-trend-2027-01-01-to-2027-01-04.csv", text: "\uFEFFa,b\r\n", type: "text/csv;charset=utf-8" });
  await store.saveCsv("tilth-a.csv", "\uFEFFx");
  assert.equal(files[2].text, "\uFEFFx", "one mark, not two");
  for (const bad of ["", "trend.csv", "tilth-.csv", "tilth-Trend.csv", "../tilth-a.csv", "tilth-a/b.csv", "tilth-a.b.csv", "tilth-a.csv\n", "tilth-a.csv.exe", "tilth-\u00e9.csv"])
    await rejects(store.saveCsv(bad, "x"), /^Not a valid file name\.$/, `name ${JSON.stringify(bad)}`);
  assert.equal(files.length, 3);
  ok("p6 exports: the JSON holds every table and column and goes into the Rust half's schema whole; CSV has its mark; only plain tilth-*.csv names");
}

// ---- P7.1 The desktop, made up: hotkeys, switches, quiet hours, launch at login, the widget, and the events ----
/** A store over `disk` with any of its options. */
const openWith = (disk: KeyValue, more: Partial<DevStoreOptions>): DevStore =>
  new DevStore({ storage: disk, localDate: utcDate, clock: () => t, random: (n) => Uint8Array.from({ length: n }, (_, i) => (counter++ * 31 + i * 7) & 255), ...more });
/** Rejects with exactly these words. */
const saying = (run: Promise<unknown>, words: string, what: string): Promise<void> =>
  assert.rejects(run, (e: unknown) => {
    assert.equal((e as Error).message, words, what);
    assert.ok(!words.includes("\u2014"), what);
    return true;
  });
{
  for (const [typed, written] of [
    ["Ctrl+Alt+G", "Ctrl+Alt+G"],
    ["alt + ctrl+g", "Ctrl+Alt+G"],
    ["Control+KeyG", "Ctrl+G"],
    ["Alt+Digit4", "Alt+4"],
    ["Meta+Shift+ArrowUp", "Shift+Win+Up"],
    ["F9", "F9"],
    ["shift+f24", "Shift+F24"],
    ["Ctrl+pageup", "Ctrl+PageUp"],
    ["Ctrl+Alt+Return", "Ctrl+Alt+Enter"],
  ])
    assert.equal(hotkeyText(typed, false), written, typed);
  assert.equal(hotkeyText("Shift+Win+Alt+Ctrl+g", true), "Cmd+Ctrl+Opt+Shift+G");
  for (const bad of ["", "G", "Shift+G", "Ctrl", "Ctrl+", "+G", "Ctrl+Ctrl+G", "Ctrl+;", "Ctrl+GG", "F0", "F25", "F09", "Space", "Hyper+G", "Ctrl+G+Alt", "Ctrl+\u4e2d", "Ctrl+constructor", "constructor+G"])
    assert.equal(hotkeyText(bad, false), null, JSON.stringify(bad));

  t = at(2027, 1, 4, 9);
  const disk = new Fake();
  const store = open(disk);
  const heard: string[] = [];
  let last: Desktop | null = null;
  await store.onDesktop((d) => {
    last = d;
    heard.push("desktop");
  });
  await store.onCompose(() => heard.push("compose"));
  await store.onShown((e) => heard.push(`shown ${e.shown}`));
  const stop = await store.onChanged(() => heard.push("changed"));
  const first = await store.getDesktop();
  assert.deepEqual(first, {
    tray: true,
    autostart: { on: false, available: true },
    hotkeys: [{ action: "toggle", keys: "Ctrl+Alt+G", problem: null }, { action: "open", keys: "", problem: null }, { action: "widget", keys: "", problem: null }, { action: "link", keys: "Ctrl+Alt+Shift+U", problem: null }],
    widgetOn: false,
    closeToTray: true,
    notify: { plant: true, goal: true, streak: true, quiet: "22:00-08:00" },
    mac: false,
  });
  // Conflicts, in the spec's words; the old one keeps working.
  await saying(store.setHotkey("widget", "alt+ctrl+g"), "Start/Stop focus already uses it.", "another action's, however it is typed");
  assert.equal((await store.setHotkey("widget", "Ctrl+Alt+W")).hotkeys[2].keys, "Ctrl+Alt+W");
  await saying(store.setHotkey("open", "Ctrl+Alt+W"), "Toggle widget already uses it.", "the widget's");
  await saying(store.setHotkey("widget", "Alt+F4"), "Another app is using it.", "another app's");
  await saying(store.setHotkey("widget", "Shift+W"), badKeys(false), "no keys");
  await saying(store.setHotkey("close" as "open", "F9"), "That is not a hotkey Tilth has.", "no action");
  assert.equal((await store.getDesktop()).hotkeys[2].keys, "Ctrl+Alt+W");
  // Its own keys again are no conflict; "" unsets, and an unset one is free and stays unset.
  await store.setHotkey("toggle", "Ctrl+Alt+G");
  assert.equal((await store.setHotkey("toggle", " ")).hotkeys[0].keys, "");
  await store.setHotkey("open", "Ctrl+Alt+G");
  assert.deepEqual((await open(disk).getDesktop()).hotkeys.map((h) => h.keys), ["", "Ctrl+Alt+G", "Ctrl+Alt+W", "Ctrl+Alt+Shift+U"], "kept over a restart");
  assert.deepEqual(hotkeyRows({ "hotkey.toggle": "Alt+Tab", "hotkey.open": "ctrl+j", "hotkey.widget": "Ctrl+J" }, false).map((r) => r.problem), ["Another app is using it.", null, "Open garden already uses it.", null], "refused at launch: saved, with its problem");

  // Switches and quiet hours go through setSetting; hotkeys and the widget do not.
  heard.length = 0;
  for (const [key, read] of [["close.tray", (d: Desktop) => d.closeToTray], ["notify.plant", (d: Desktop) => d.notify.plant], ["notify.goal", (d: Desktop) => d.notify.goal], ["notify.streak", (d: Desktop) => d.notify.streak]] as const) {
    await store.setSetting(key, "0");
    assert.equal(read(await store.getDesktop()), false, key);
    await store.setSetting(key, "1");
    assert.equal(read(last as unknown as Desktop), true, `${key} is told`);
    for (const bad of ["", "2", "true", " 1"]) await saying(store.setSetting(key, bad), "Use 1 or 0.", `${key} ${bad}`);
  }
  assert.equal(heard.length, 8);
  for (const good of ["23:30-07:15", "", "00:00-23:59"]) {
    await store.setSetting("notify.quiet", good);
    assert.equal((await store.getDesktop()).notify.quiet, good);
  }
  for (const bad of ["22:00", "22:00-22:00", "24:00-08:00", "9:00-10:00", "22:60-08:00", "22:00 - 08:00", "off"]) await saying(store.setSetting("notify.quiet", bad), BAD_QUIET, bad);
  for (const own of ["hotkey.toggle", "Hotkey.Open", " widget.on ", "close.told", "titles.had", " Titles.Had "]) await saying(store.setSetting(own, "1"), "That setting cannot be changed.", own);
  await store.setSetting("tour.done", "1");
  await store.setSetting("tour.done", "0");
  await saying(store.setSetting("tour.done", "yes"), "Use 1 or 0.", "tour.done");

  assert.equal((await store.setWidget(true)).widgetOn, true);
  assert.equal((await store.setAutostart(true)).autostart.on, true);
  assert.deepEqual([(await open(disk).getDesktop()).autostart.on, (await open(disk).getDesktop()).widgetOn], [true, true]);
  const bare = openWith(disk, { desktop: { tray: false, installed: false, mac: true } });
  assert.deepEqual([(await bare.getDesktop()).tray, (await bare.getDesktop()).autostart], [false, { on: false, available: false }]);
  await saying(bare.setAutostart(true), NO_AUTOSTART, "not installed");
  assert.equal((await openWith(new Fake(), { desktop: { mac: true } }).getDesktop()).hotkeys[0].keys, "Cmd+Opt+G");
  // P8: a Mac's copy still to be moved to Applications (?mac&stays=0). Nowhere else does the folder matter.
  const image = openWith(new Fake(), { desktop: { mac: true, stays: false } });
  assert.deepEqual((await image.getDesktop()).autostart, { on: false, available: false, move: true });
  await saying(image.setAutostart(true), MOVE_FIRST, "still on its disk image");
  assert.deepEqual((await openWith(new Fake(), { desktop: { stays: false } }).getDesktop()).autostart, { on: false, available: true });

  // A session locked to a link (2.16): only with a browser that answers and keys that let go, refused before anything starts, and over with the session.
  {
    const disk = new Fake();
    const bare = open(disk);
    const subject = await bare.createSubject("Essay", null);
    const page = "https://example.com/essay";
    await saying(bare.startSession(subject.id, page), "Tilth's extension is not in the browser yet.", "no browser answers");
    assert.equal((await bare.getGarden()).openSession, null, "nothing was started");
    const locked = openWith(disk, { link: true });
    const states: LinkState[] = [];
    const unhearLink = await locked.onLink((state) => states.push(state));
    const rest = { browser: "Google Chrome", away: false, stuck: false, lost: false, returns: 0 };
    assert.deepEqual(await locked.getLink(), { ...rest, phase: "off", keys: "" });
    await saying(locked.linkDo("back"), "No session is locked to a link.", "nothing to go back to");
    for (const bad of ["", "essay", "javascript:alert(1)", "https://a b"]) await saying(locked.startSession(subject.id, bad), "That is not a link.", bad);
    // Its keys have to work, or there would be no way out but Stop.
    await locked.setHotkey("link", "");
    await saying(locked.startSession(subject.id, page), "The hotkey that unlocks the link does not work. It has no keys. Set another in Settings.", "no keys");
    await locked.setHotkey("link", "Ctrl+Alt+Shift+U");
    assert.equal((await locked.getGarden()).openSession, null, "a refused link starts no session");
    await locked.startSession(subject.id, page, true);
    assert.deepEqual(states.at(-1), { ...rest, phase: "on", keys: "Ctrl+Alt+Shift+U" });
    // The hotkey lets go, and only it: no action a page has does.
    for (const action of ["back", "here", "relock"] as const) assert.equal((await locked.linkDo(action)).phase, "on", action);
    locked.turnLink();
    assert.equal((await locked.getLink()).phase, "unlocked");
    assert.equal((await locked.linkDo("relock")).phase, "on");
    locked.linkBrowser(null);
    assert.deepEqual(await locked.getLink(), { ...rest, browser: null, lost: true, phase: "waiting", keys: "Ctrl+Alt+Shift+U" });
    locked.linkBrowser("Brave");
    assert.equal((await locked.getLink()).phase, "on");
    locked.linkIs({ away: true });
    assert.deepEqual([(await locked.linkDo("back")).away, (await locked.getLink()).returns], [false, 1]);
    await locked.stopSession();
    assert.deepEqual(states.at(-1), { ...rest, browser: "Brave", phase: "off", keys: "" }, "Stop ends the lock");
    // The next session is an ordinary one, and no saved row ever held the link.
    await locked.startSession(subject.id);
    assert.equal((await locked.getLink()).phase, "off");
    await locked.stopSession();
    unhearLink();
    assert.ok(![...disk.map.values()].some((text) => text.includes("example.com")), "the link is written down nowhere");
    ok("a session can be locked to a link: refused without a browser or keys, let go by the hotkey alone, over with the session, and never saved");
  }

  // Start and Stop from outside the page: the last manual subject still live, else the composer.
  heard.length = 0;
  assert.deepEqual(await store.toggleFocus(), { started: false });
  assert.deepEqual(heard, ["shown true", "compose"], "nothing to start");
  // A page that shows the garden's subjects and settings hears each edit, and not one that failed.
  let edits = 0;
  const unhear = await store.onEdited(() => edits++);
  const econ = await store.createSubject("Econ", null);
  const math = await store.createSubject("Math", null);
  await store.updateSubject(econ.id, { color: "#D9604C" });
  await store.setSetting("motion", "paused");
  await assert.rejects(store.updateSubject(econ.id, { name: " " }));
  assert.equal(edits, 4);
  unhear();
  await store.startSession(econ.id);
  after(store, MIN);
  assert.deepEqual(await store.toggleFocus(), { started: false }, "stops it");
  assert.equal((await store.getGarden()).openSession, null);
  after(store, MIN);
  await store.startSession(math.id);
  await store.stopSession();
  await store.archiveSubject(math.id, true);
  heard.length = 0;
  assert.deepEqual(await store.toggleFocus(), { started: true });
  assert.equal((await store.getGarden()).openSession?.subjectId, econ.id, "one under 10 minutes counts, an archived subject does not");
  assert.equal((await store.getGarden()).startSubjectId, econ.id, "and the page is told the same");
  assert.deepEqual(heard, ["changed"]);
  await store.stopSession();
  assert.deepEqual(heard, ["changed", "changed"]);
  // While the tracker follows a session, every Start starts what is being studied.
  const physics = await store.createSubject("Physics", null);
  await store.createRule({ kind: "map", matchOn: "title", pattern: "optics", label: "Physics", subjectId: physics.id });
  store.track(2, { app: "chrome", title: "optics - Google Docs - Google Chrome", idleS: 0 });
  assert.deepEqual([(await store.getGarden()).openSession?.source, (await store.getGarden()).startSubjectId], ["auto", physics.id]);
  await store.archiveSubject(physics.id, true);
  assert.equal((await store.getGarden()).startSubjectId, econ.id, "an archived one cannot start");
  await store.archiveSubject(physics.id, false);
  assert.deepEqual(await store.toggleFocus(), { started: true });
  assert.equal((await store.getGarden()).openSession?.subjectId, physics.id);
  await store.stopSession();
  heard.length = 2;
  stop();
  await store.openGarden(false);
  store.shown(false);
  assert.deepEqual(heard.slice(2), ["shown true", "shown false"]);
  ok("p7 desktop: hotkeys written one way, conflicts in the spec's words, the old one kept; switches and quiet hours; login; toggleFocus; its events");
}

// ---- P8 A Mac: its name in the desktop, the permission for window titles, and starting again ----
{
  assert.deepEqual([titlesOf(null, false), titlesOf(null, true), titlesOf(true, false), titlesOf(false, false), titlesOf(false, true)], ["on", "on", "on", "off", "lost"]);
  t = at(2027, 1, 4, 9);
  const disk = new Fake();
  const seen = async (titles?: "on" | "off" | "lost", mac = true): Promise<[string, string | undefined]> => {
    const store = openWith(disk, { desktop: { mac, titles } });
    assert.equal((await store.getDesktop()).mac, mac);
    const g = await store.getGarden();
    return [g.tracker.titles, g.settings["titles.had"]];
  };
  assert.deepEqual(await seen("off", false), ["on", undefined], "no other system asks, and nothing is noted");
  assert.deepEqual(await seen("off"), ["off", undefined], "never given");
  assert.deepEqual(await seen(), ["on", "1"], "given, and noted at once");
  assert.deepEqual(await seen("on"), ["on", "1"]);
  // As the app finds it: the note stands and macOS says no. The option asks for a Mac that never said yes, or one that did.
  assert.deepEqual(await seen("lost"), ["lost", "1"]);
  assert.deepEqual(await seen("off"), ["off", undefined]);
  assert.deepEqual(await seen("lost"), ["lost", "1"]);
  let again = 0;
  const heard: string[] = [];
  const store = openWith(disk, { desktop: { mac: true, titles: "off" }, restart: () => again++ });
  await store.onSettings(() => heard.push("settings"));
  await store.askTitles();
  assert.equal((await store.getGarden()).tracker.titles, "off", "no page can give it");
  await store.restartApp();
  store.menuSettings();
  assert.deepEqual([again, heard], [1, ["settings"]]);
  // The switch in System Settings, while Tilth runs: the pages hear of each change, once.
  await store.onChanged(() => heard.push("changed"));
  const after = async (on: boolean): Promise<string> => {
    store.allowTitles(on);
    store.allowTitles(on);
    return (await store.getGarden()).tracker.titles;
  };
  assert.deepEqual([await after(true), await after(false)], ["on", "lost"]);
  assert.deepEqual(heard, ["settings", "changed", "changed"]);
  ok("p8 a Mac: window titles on, off or lost, noted once in titles.had; asking changes nothing, the switch shows at once; restarting and the menu's Settings");
}

// ---- P7.2 What's new since the garden was last seen ----
{
  const H = 60 * MIN;
  const start = at(2027, 1, 15, 8);
  t = start;
  const disk = new Fake();
  const store = open(disk);
  const study = async (id: string, from: number, min: number): Promise<void> => {
    t = from;
    await store.startSession(id);
    after(store, min * MIN);
    await store.stopSession();
  };
  const news = async (when: number): Promise<WhatsNew | null> => {
    t = when;
    return store.getWhatsNew();
  };
  const [econ, math, gone] = [await store.createSubject("Econ", null), await store.createSubject("Math", null), await store.createSubject("Gone", null)];
  await store.setSetting("goal.5", "0");
  await study(econ.id, start, 20);
  assert.equal(await news(start + DAY), null, "never seen");
  t = start + H;
  await store.markSeen();
  assert.equal(await news(start + 11 * H), null, "nothing changed");
  await study(econ.id, start + 2 * H, 11);
  const late = await store.createSubject("Late", null);
  await study(late.id, start + 3 * H, 12);
  await study(math.id, start + 4 * H, 15);
  await study(gone.id, start + 4.5 * H, 12);
  await store.deleteSubject(gone.id);
  await store.archiveSubject(math.id, true);
  assert.equal(await news(start + H + AWAY_MS - 1), null, "within four hours");
  assert.equal(await news(start - DAY), null, "a clock set back");
  const told = await news(start + H + AWAY_MS);
  assert.ok(told);
  assert.deepEqual(told.branches.map((b) => [b.subjectId, b.name, b.from, b.to]), [[math.id, "Math", 0, 15], [late.id, "Late", 0, 12], [econ.id, "Econ", 20, 31]]);
  assert.equal(told.since, start + H);
  // The four plants, the first ever of each species first, each group in slot order.
  const { plants } = await store.getGarden();
  const isNew = (slot: number): boolean => plants.findIndex((p) => p.species === plants[slot].species) === slot;
  const slots = [1, 2, 3, 4].sort((a, b) => Number(isNew(b)) - Number(isNew(a)) || a - b);
  assert.deepEqual(told.plants, slots.map((slot) => ({ species: plants[slot].species, rarity: plants[slot].rarity, isNew: isNew(slot) })));
  assert.deepEqual([told.animals, told.freezesUsed, told.streakEnded, told.inbox], [["snail"], 0, null, 0]);
  assert.deepEqual(await news(start + H + AWAY_MS), told, "asking changes nothing");
  await store.markSeen();
  assert.equal(await news(start + 20 * H), null);
  // Decorations: one is news enough; those there before are not told again; several at one time come in the order of their hours, not the alphabet's.
  t = start;
  const yard = new Fake();
  const hoursOf = (total: number): void => {
    const db = JSON.parse(yard.getItem(DB_KEY) ?? "");
    db.daily["2027-01-01"] = { ...metDay("2027-01-01", total * 3600), goalS: 0, streakDay: false };
    db.rev += 1;
    yard.setItem(DB_KEY, JSON.stringify(db));
  };
  craft(yard, { sessions: [] });
  hoursOf(50);
  const earning = open(yard);
  t += H;
  await earning.markSeen();
  t += 5 * H;
  assert.equal(await earning.getWhatsNew(), null);
  hoursOf(60);
  await earning.getGarden();
  const fence = await earning.getWhatsNew();
  assert.deepEqual([fence?.decor, fence?.animals], [["fence"], []]);
  t += H;
  hoursOf(200);
  await earning.getGarden();
  const many = await earning.getWhatsNew();
  assert.deepEqual(many?.decor, ["fence", "pond", "birdbath", "beehive", ...Array.from({ length: 10 }, (_, i) => `lantern-${i + 2}`)]);
  assert.deepEqual(many?.animals, ["fox", "owl"]);
  assert.equal(JSON.parse(disk.getItem(DB_KEY) ?? "").events.filter((e: { type: string }) => e.type === "seen").length, 1, "one row");
  // A session the next launch closes is told; its points were on the branch already.
  t = start + 2 * DAY;
  await store.startSession(econ.id);
  after(store, 30 * MIN);
  await store.markSeen();
  t += DAY;
  const closed = await open(disk).getWhatsNew();
  assert.deepEqual([closed?.plants.length, closed?.branches], [1, []]);

  // The inbox: more of them is news, the same few waiting are not.
  const p5g = await p5Garden(start);
  feed(p5g.store, 150, DOCS);
  t += 6 * MIN;
  feed(p5g.store, 1, NOTEPAD);
  await p5g.store.markSeen();
  t += 5 * H;
  assert.equal(await p5g.store.getWhatsNew(), null);
  feed(p5g.store, 150, DOCS);
  t += 6 * MIN;
  feed(p5g.store, 1, NOTEPAD);
  assert.equal((await p5g.store.getWhatsNew())?.inbox, 2);

  // Streak days on Friday, Saturday and Sunday, then nothing: Monday takes the freeze and Tuesday ends the streak (the days of seen_tests.rs).
  const days = async (met: readonly boolean[], seen: number): Promise<{ store: DevStore; add: (n: number, met: boolean) => void }> => {
    t = start;
    const file = new Fake();
    open(file);
    const add = (n: number, streakDay: boolean): void => {
      const db = JSON.parse(file.getItem(DB_KEY) ?? "");
      const date = utcDate(start + n * DAY);
      db.daily[date] = { date, focusedS: streakDay ? 600 : 60, goalS: 600, streakDay, freezeUsed: false, updatedAt: 0 };
      db.rev += 1;
      file.setItem(DB_KEY, JSON.stringify(db));
    };
    met.forEach((m, n) => add(n, m));
    const garden = open(file);
    t = start + seen * DAY;
    await garden.markSeen();
    return { store: garden, add };
  };
  const week = await days([true, true, true], 2);
  const on = async (n: number, of = week.store): Promise<[number, number | null] | null> => {
    t = start + n * DAY;
    const n1 = await of.getWhatsNew();
    return n1 && [n1.freezesUsed, n1.streakEnded];
  };
  assert.equal(await on(3), null, "Monday can still be one");
  assert.deepEqual(await on(4), [1, null]);
  assert.deepEqual(await on(5), [1, 3]);
  await week.store.getGarden();
  assert.deepEqual(await on(5), [1, 3], "the same once the garden was read");
  week.add(5, true);
  assert.deepEqual(await on(5), [1, 3], "studying since does not hide it");
  await week.store.markSeen();
  t += 5 * H;
  assert.equal(await week.store.getWhatsNew(), null, "told once");
  const two = await days([true, true, true, false, false, true, false], 0);
  assert.equal((await on(20, two.store))?.[1], 3, "of two, the longest");
  ok("p7 what's new: quiet at first, within 4 hours and when nothing changed; plants by slot, branches by points, animals, decorations as earned, the inbox, freezes and streaks");
}

// ---- P7.3 Import ----
{
  interface P7 {
    export: { app: string; schema: number; exportedAt: number; tables: Record<string, Record<string, string | number | null>[]> };
    summary: object;
    refused: { what: string; set?: (string | number)[]; to?: unknown; drop?: (string | number)[]; error: string }[];
  }
  const vectors = JSON.parse(readFileSync(new URL("fixtures/p7-import.json", import.meta.url), "utf8")) as P7;
  t = at(2027, 1, 15, 8);
  const disk = new Fake();
  // A Mac that lets titles be read notes it (P8), before the rest so that no day's backup is made here.
  await openWith(disk, { desktop: { mac: true } }).getGarden();
  const store = open(disk);
  const mine = await store.createSubject("Mine", null);
  await store.setHotkey("open", "Ctrl+Alt+O");
  await store.setWidget(true);
  await store.setSetting("tour.done", "1");
  assert.deepEqual(await store.checkImport(JSON.stringify(vectors.export)), vectors.summary);
  const before = disk.getItem(DB_KEY);
  assert.ok(vectors.refused.length > 60);
  for (const bad of vectors.refused) {
    const file = structuredClone(vectors.export) as unknown as Record<string | number, unknown>;
    const path = bad.set ?? (bad.drop as (string | number)[]);
    const last = path[path.length - 1];
    const parent = path.slice(0, -1).reduce((o, k) => o[k] as Record<string | number, unknown>, file);
    if (bad.set) parent[last] = bad.to;
    else delete parent[last];
    await saying(store.checkImport(JSON.stringify(file)), bad.error, bad.what);
    await saying(store.importJson(JSON.stringify(file)), bad.error, bad.what);
  }
  // Settings the garden keeps are taken: their edges, a term that began where it is already tomorrow, an unknown key, and any value of one not taken.
  for (const [key, value] of [["notify.quiet", ""], ["notify.quiet", "23:59-00:00"], ["close.tray", "0"], ["notify.goal", "1"], ["goal.7", "1440"], ["stats.term", ""], ["stats.term", "2100-01-01"], ["later.key", "banana"], ["hotkey.open", "banana"], ["notify.streak.day", "banana"], ["titles.had", "banana"]]) {
    const file = structuredClone(vectors.export);
    file.tables.settings.push({ key, value, updated_at: 0 });
    const fresh = open(new Fake());
    await fresh.importJson(JSON.stringify(file));
    assert.equal((await fresh.getSettings())[key], importRules.isDeviceSetting(key) ? undefined : value, `${key} ${value}`);
  }
  // An export from before the web's Discord and Reddit's posts were seeds gets the two as it is taken; one made since says it has had them.
  {
    const file = structuredClone(vectors.export);
    const first = { ...file.tables.rules[2], flag: null };
    file.tables.rules.push({ ...first, id: "019b4a00-0000-7000-8000-0000000000a0", match_on: "app", pattern: "discord", label: "Discord", sort: 4 });
    file.tables.rules.push({ ...first, id: "019b4a00-0000-7000-8000-0000000000a1", pattern: "reddit", label: "Reddit", sort: 5 });
    let sent = "";
    const here = openWith(new Fake(), { saveFile: (name, body) => ((sent = body), name) });
    await here.importJson(JSON.stringify(file));
    const kept = async (s: Store): Promise<string[][]> => (await s.listRules()).filter((r) => r.sort > 3).map((r) => [r.label, r.pattern]);
    const want = [["Discord", "discord"], ["Reddit", "reddit|: r/"], ["Discord website", "- Discord|\u2022 Discord"]];
    assert.deepEqual(await kept(here), want);
    await here.deleteRule(((await here.listRules()).at(-1) as Rule).id);
    await here.exportJson();
    const there = open(new Fake());
    await there.importJson(sent);
    assert.deepEqual(await kept(there), want.slice(0, 2));
  }
  for (const none of ["", "[]", "null", "tilth", "{", '{"app":"tilth"}', "[".repeat(100_000)]) await saying(store.checkImport(none), importRules.NOT_EXPORT, none.slice(0, 20));
  await saying(store.checkImport(JSON.stringify(vectors.export) + " ".repeat(importRules.IMPORT_MAX_BYTES)), importRules.TOO_BIG, "too much text");
  assert.equal(disk.getItem(DB_KEY), before, "a refused file changes nothing");

  // The words are the Rust half's.
  const rust = readFileSync(new URL("../src-tauri/src/import.rs", import.meta.url), "utf8");
  for (const words of [importRules.TOO_BIG, importRules.NOT_EXPORT, importRules.NEWER_FILE, importRules.NOT_WHOLE]) assert.ok(rust.includes(`"${words}"`), words);
  assert.ok(readFileSync(new URL("../src-tauri/src/backup.rs", import.meta.url), "utf8").includes(`"${SHUT}"`));

  // COLUMNS is what the migrations make, version by version.
  const folder = new URL("../src-tauri/migrations/", import.meta.url);
  const db = new DatabaseSync(":memory:");
  const files = readdirSync(folder).filter((f) => f.endsWith(".sql")).sort();
  files.forEach((file, i) => {
    db.exec(readFileSync(new URL(file, folder), "utf8"));
    const version = i + 1;
    const made: Record<string, unknown[]> = {};
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[])
      made[name] = db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => [c.name, c.type === "TEXT" ? "text" : "int", c.notnull === 0 && c.pk === 0, c.pk === 1]);
    const ours = Object.fromEntries(
      Object.entries(importRules.COLUMNS)
        .filter(([name]) => version >= (importRules.TABLE_SINCE[name] ?? 1))
        .map(([name, columns]) => [name, Object.entries(columns).filter(([, c]) => version >= (c.since ?? 1)).map(([column, c]) => [column, c.type, c.null === true, c.key === true])]),
    );
    assert.deepEqual(ours, made, `schema ${version}`);
  });

  // A session in the way, a backup that cannot be made, then the import.
  const text = JSON.stringify(vectors.export);
  await store.startSession(mine.id);
  await saying(store.importJson(text), "Stop the session first.", "a manual session");
  await store.checkImport(text);
  await store.stopSession();
  store.sample(DOCS);
  await saying(store.importJson(text), "Wait for the tracked session to end.", "an auto session");
  t += 6 * MIN;
  store.sample(NOTEPAD);
  let full = true;
  const warn = console.warn;
  let warned = 0;
  console.warn = () => warned++;
  const guarded = openWith({ getItem: (k) => disk.getItem(k), setItem: (k, v) => (full && k.startsWith(BACKUPS_KEY) ? assert.fail("full") : disk.setItem(k, v)) }, {});
  try {
    await saying(guarded.importJson(text), "The backup failed, so nothing was changed.", "no backup");
  } finally {
    console.warn = warn;
  }
  assert.equal(warned, 2, "no daily backup either");
  assert.deepEqual((await guarded.getGarden()).subjects.map((s) => s.name), ["Mine"]);
  full = false;
  const counts: number[] = [];
  await guarded.onInbox((e) => counts.push(e.count));
  let replaced = 0;
  await guarded.onChanged(() => replaced++);
  const device = (await guarded.getSettings()).device_id;
  await guarded.importJson(text);
  const garden = await open(disk).getGarden();
  assert.deepEqual([garden.seed, garden.totalPoints, garden.subjects.map((s) => [s.name, s.points]).sort(), garden.inboxCount, garden.plants.map((p) => p.species)], [424242, 92, [["History", 0], ["\u7ecf\u6d4e", 72]], 1, ["clover", "fern"]]);
  assert.deepEqual(counts, [1], "the inbox badge is told");
  assert.equal(replaced, 1, "and every window that another garden is open");
  const { settings } = garden;
  assert.deepEqual([settings.device_id, settings["hotkey.toggle"], settings["hotkey.open"], settings["widget.on"], settings["tour.done"], settings["titles.had"], settings["goal.2"], settings.motion], [device, undefined, "Ctrl+Alt+O", "1", "1", "1", "20", "on"], "this device's own settings stay, the rest come");
  t += DAY;
  assert.equal(await guarded.getWhatsNew(), null, "an import is not news");
  assert.equal(JSON.parse(disk.getItem(`${BACKUPS_KEY}-import-0`) ?? "").subjects[0].name, "Mine", "the garden that was here is kept");
  // Damaged after an import, it is the imported garden that comes back.
  const other = new Fake();
  await open(other).createSubject("Mine", null);
  await open(other).importJson(text);
  assert.equal(JSON.parse(other.getItem(BACKUPS_KEY) ?? "").length, 2, "the day's backup is the new garden's");
  const hurt = openWith(other, { trouble: "damaged" });
  await hurt.recover("restore");
  assert.equal((await hurt.getGarden()).seed, 424242, "not the garden the import replaced");

  // Decorations come as animals do (import_tests.rs): a row is taken whatever it names, and the hours in the file bring what it has no row for, once.
  const rich = structuredClone(vectors.export);
  const old = rich.tables.unlocks[3].at;
  rich.tables.unlocks.push({ ...rich.tables.unlocks[3], id: "u9", ref: "statue" });
  rich.tables.daily[0].focused_s = 60 * 3600;
  const yard = open(new Fake());
  await yard.importJson(JSON.stringify(rich));
  const decor = async (): Promise<[string, number][]> => (await yard.getGarden()).unlocks.filter((u) => u.kind === "decor").map((u) => [u.ref, u.at]);
  const want = [["bench", old], ["statue", old], ["fence", t], ["lantern", t]];
  assert.deepEqual(await decor(), want);
  t += HOUR;
  assert.deepEqual(await decor(), want, "once");

  // Storage with room for the backup and not for the new rows: the import fails, and the old garden is there, with its backup.
  const tight = new Fake();
  t += 1;
  await open(tight).createSubject("Mine", null);
  const size = (): number => [...tight.map.values()].reduce((sum, v) => sum + v.length, 0);
  const names = async (s: Store): Promise<string[]> => (await s.getGarden()).subjects.map((x) => x.name);
  let room = Infinity;
  const small: KeyValue = {
    getItem: (k) => tight.getItem(k),
    setItem: (k, v) => {
      if (size() - (tight.getItem(k) ?? "").length + v.length > room) throw new Error("full");
      tight.setItem(k, v);
    },
  };
  const cramped = openWith(small, {});
  const whole = tight.getItem(DB_KEY) as string;
  // The daily backup of that opening takes the backup's room, so that there is no other to give way.
  tight.map.set(BACKUPS_KEY, "[]");
  tight.map.set(`${BACKUPS_KEY}-daily-0`, "");
  room = size() + whole.length + 200;
  console.warn = () => warned++;
  try {
    await saying(cramped.importJson(text), "The file could not be imported (there is no room for it).", "no room for the rows");
  } finally {
    console.warn = warn;
  }
  assert.equal(tight.getItem(DB_KEY), whole);
  assert.ok(tight.getItem(`${BACKUPS_KEY}-import-0`) === whole, "the backup just made is kept");
  assert.ok(cramped.persistent);
  assert.deepEqual(await names(cramped), ["Mine"]);
  // With room once a daily backup gives way, it is taken.
  room = Infinity;
  const later = openWith(small, {});
  const kept = tight.getItem(DB_KEY);
  assert.ok(tight.getItem(`${BACKUPS_KEY}-daily-0`) === kept);
  room = size() + (kept ?? "").length + 200;
  console.warn = () => warned++;
  try {
    await later.importJson(text);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual((await names(open(tight))).sort(), ["History", "\u7ecf\u6d4e"]);
  assert.ok(tight.getItem(`${BACKUPS_KEY}-import-0`) === kept, "never the import's own backup");
  ok(`p7 import: the shared export is taken and ${vectors.refused.length} changes to it are refused, changing nothing; the columns are the migrations'; this device's settings stay`);

  // A made-up year goes out and comes back the same, and what comes back goes into the Rust half's schema.
  t = at(2027, 1, 4, 9);
  const saved: string[] = [];
  const year = openWith(new Fake(), { saveFile: (name, body) => (saved.push(body), name) });
  year.demoStats(365, 5);
  await year.exportJson();
  const back = openWith(new Fake(), { saveFile: (name, body) => (saved.push(body), name) });
  await back.importJson(saved[0]);
  await back.exportJson();
  const [out, again] = saved.map((body) => (JSON.parse(body) as P7["export"]).tables);
  for (const table of Object.keys(out).filter((name) => !["settings", "events"].includes(name))) assert.deepEqual(again[table], out[table], table);
  assert.deepEqual(again.events.filter((e) => e.type !== "seen"), out.events);
  const told = await back.checkImport(saved[1]);
  const yearS = out.daily.reduce((sum, d) => sum + Number(d.focused_s), 0);
  assert.deepEqual(out.unlocks.filter((u) => u.kind === "decor").map((u) => u.ref), decorReached(yearS, new Set()), "the made-up year earns its decorations");
  assert.ok(new Set(out.unlocks.filter((u) => u.kind === "decor").map((u) => u.at)).size > 5, "each in its own time");
  assert.deepEqual([told.exportedOn, told.sessions, told.focusedS], ["2027-01-04", out.sessions.filter((s) => s.status === "planted").length, out.daily.reduce((sum, d) => sum + Number(d.focused_s), 0)]);

  // Each older schema's export: its columns and tables taken away. A planted session gets the plant it never had.
  for (let version = 1; version <= files.length; version++) {
    const old = structuredClone(vectors.export);
    old.schema = version;
    for (const [name, columns] of Object.entries(importRules.COLUMNS)) {
      if (version < (importRules.TABLE_SINCE[name] ?? 1)) delete old.tables[name];
      else for (const row of old.tables[name]) for (const [column, c] of Object.entries(columns)) if (version < (c.since ?? 1)) delete row[column];
    }
    old.tables.plants = [];
    old.tables.unlocks = [];
    const fresh = open(new Fake());
    await fresh.importJson(JSON.stringify(old));
    assert.equal((await fresh.getGarden()).plants.length, 2, `schema ${version}`);
    if (version === 2) await saying(fresh.checkImport(JSON.stringify({ ...old, schema: 6 })), importRules.NOT_WHOLE, "said to be newer than it is");
  }
  ok("p7 import: a made-up year out and back is the same garden; an export of every older schema is brought up");
}

// ---- P7.4 Backups and recovery ----
{
  t = at(2027, 1, 4, 9);
  const disk = new Fake();
  const list = (): { why: string; date: string }[] => JSON.parse(disk.getItem(BACKUPS_KEY) ?? "[]").map((b: { why: string; date: string }) => ({ why: b.why, date: b.date }));
  await open(disk).createSubject("Econ", null);
  assert.deepEqual(list(), [], "none of a new garden");
  for (let day = 0; day < 5; day++) {
    open(disk);
    open(disk);
    t += DAY;
  }
  assert.deepEqual(list(), [{ why: "daily", date: "2027-01-08" }, { why: "daily", date: "2027-01-07" }], "one a day, the newest two kept");
  assert.equal([...disk.map.keys()].filter((k) => k.startsWith(`${BACKUPS_KEY}-`)).length, 2);
  await open(disk).createSubject("Later", null);

  // Shut: every call about the garden says so, and nothing is written.
  const rows = JSON.stringify([...disk.map]);
  const shut = openWith(disk, { trouble: "damaged" });
  assert.deepEqual(await shut.getRecovery(), { kind: "damaged", reason: "The garden's file is damaged.", backup: { date: "2027-01-09" } });
  const calls: [string, (s: Store) => Promise<unknown>][] = [
    ["getGarden", (s) => s.getGarden()],
    ["createSection", (s) => s.createSection("x")],
    ["renameSection", (s) => s.renameSection("x", "x")],
    ["deleteSection", (s) => s.deleteSection("x")],
    ["createSubject", (s) => s.createSubject("x", null)],
    ["updateSubject", (s) => s.updateSubject("x", {})],
    ["archiveSubject", (s) => s.archiveSubject("x", true)],
    ["deleteSubject", (s) => s.deleteSubject("x")],
    ["mergeSubjects", (s) => s.mergeSubjects("x", "y")],
    ["reorder", (s) => s.reorder("subjects", [])],
    ["startSession", (s) => s.startSession("x")],
    ["stopSession", (s) => s.stopSession()],
    ["getSettings", (s) => s.getSettings()],
    ["setSetting", (s) => s.setSetting("goal.1", "5")],
    ["listTrash", (s) => s.listTrash()],
    ["restore", (s) => s.restore("subjects", "x")],
    ["listRules", (s) => s.listRules()],
    ["createRule", (s) => s.createRule({ kind: "allow", matchOn: "app", pattern: "x", label: "x" })],
    ["updateRule", (s) => s.updateRule("x", {})],
    ["deleteRule", (s) => s.deleteRule("x")],
    ["reorderRules", (s) => s.reorderRules([])],
    ["listInbox", (s) => s.listInbox()],
    ["resolveInbox", (s) => s.resolveInbox("x", "discard")],
    ["lockinRespond", (s) => s.lockinRespond("back")],
    ["getStats", (s) => s.getStats()],
    ["exportJson", (s) => s.exportJson()],
    ["setHotkey", (s) => s.setHotkey("open", "F9")],
    ["setWidget", (s) => s.setWidget(true)],
    ["markSeen", (s) => s.markSeen()],
    ["getWhatsNew", (s) => s.getWhatsNew()],
    ["checkImport", (s) => s.checkImport("{}")],
    ["importJson", (s) => s.importJson("{}")],
  ];
  for (const [name, call] of calls) await saying(call(shut), SHUT, name);
  assert.ok((await shut.listApps()).length > 0, "the apps on this computer are not the garden's");
  assert.equal(shut.sample(DOCS), null);
  assert.equal(shut.tick(), undefined);
  assert.equal((await shut.getDesktop()).closeToTray, true, "the desktop still answers");
  assert.equal(JSON.stringify([...disk.map]), rows, "nothing is written");
  await saying(shut.recover("later" as "new"), "Unknown action.", "no such choice");
  let opened = 0;
  await shut.onChanged(() => opened++);
  await shut.recover("restore");
  assert.equal(opened, 1, "every window is told");
  assert.equal(await shut.getRecovery(), null);
  assert.deepEqual((await shut.getGarden()).subjects.map((s) => s.name), ["Econ"], "as the backup has it");
  assert.equal(JSON.parse(disk.getItem(`${ASIDE_KEY}${t}`) ?? "").subjects.length, 2, "what was there is kept");
  await saying(shut.recover("new"), "The garden is open.", "nothing to recover");

  t += 1;
  const anew = openWith(disk, { trouble: "damaged" });
  await anew.recover("new");
  assert.deepEqual((await anew.getGarden()).subjects, []);
  const newer = openWith(disk, { trouble: "newer" });
  assert.deepEqual(await newer.getRecovery(), { kind: "newer", reason: "This garden was made by a newer Tilth. Update Tilth to open it.", backup: null });
  for (const action of ["restore", "new"] as const) await saying(newer.recover(action), "This garden was made by a newer Tilth. Update Tilth to open it.", action);
  // Another program holds the file: no backup is offered, nothing is set aside, and the garden that is there opens once it is let go.
  const held = openWith(disk, { trouble: "busy" });
  const why = "Another program is using the garden's file.";
  const before = [...disk.map.keys()].filter((k) => k.startsWith(ASIDE_KEY)).length;
  assert.deepEqual(await held.getRecovery(), { kind: "busy", reason: why, backup: null });
  await saying(held.recover("again"), why, "still held");
  await held.recover("again");
  assert.equal(await held.getRecovery(), null);
  assert.equal([...disk.map.keys()].filter((k) => k.startsWith(ASIDE_KEY)).length, before);
  const none = openWith(new Fake(), { trouble: "damaged" });
  await saying(none.recover("again"), "The garden's file is damaged.", "trying again mends nothing");
  assert.equal((await none.getRecovery())?.backup, null);
  await saying(none.recover("restore"), "There is no backup to restore.", "none");
  // With the garden open there is nothing to recover.
  assert.equal(await open(new Fake()).getRecovery(), null);

  // Storage that is full: the backups give way to the garden.
  let room = Infinity;
  const small: KeyValue = {
    getItem: (k) => disk.getItem(k),
    setItem: (k, v) => {
      const used = [...disk.map].reduce((sum, [key, value]) => sum + (key === k ? 0 : value.length), v.length);
      if (used > room) throw new Error("full");
      disk.setItem(k, v);
    },
  };
  const tight = openWith(small, {});
  room = [...disk.map.values()].reduce((sum, v) => sum + v.length, 0) + 10;
  await tight.createSubject("Kept", null);
  assert.equal(tight.persistent, true);
  assert.deepEqual(list(), []);
  assert.deepEqual((await open(disk).getGarden()).subjects.map((s) => s.name), ["Kept"]);
  // Rows too long for one get no daily copy.
  const big = new Fake();
  const wide = open(big);
  for (let i = 0; i < 150; i++) await wide.setSetting(`note.${i}`, "x".repeat(4000));
  await wide.createSubject("Econ", null);
  assert.ok((big.getItem(DB_KEY) ?? "").length > BACKUP_MAX);
  open(big);
  assert.equal(big.getItem(BACKUPS_KEY), null);
  ok("p7 backups: one a day, the newest kept, given up when storage is full; recovery: shut to every call, restored or new, what was there kept");
}

console.log("check:store passed");
