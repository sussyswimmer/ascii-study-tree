// check:store: the P2 data contract as the frontend keeps it (src/state/garden-rules.ts, src/state/dev-store.ts). Pure, so it runs in Node with no browser.
// The crediting rule (nothing before 10 focused minutes, then 10 at once, then 1 a minute, never taken back), names, UUIDv7 ids, the tree's order and leaf
// density, and the dev store against an injected clock and a fake storage: ticks that measure the time that passed, stop, the restart rule, one open
// session, archive, delete, merge, reorder, trash and restore, settings, and the legacy seed.

import assert from "node:assert/strict";
import { cleanColor, cleanName, COUNT_FROM_S, creditFor, daysBetween, inTreeOrder, leafFor, NAME_MAX, pickColor, pointsFor, seedFrom, TICK_MS, uuidv7, uuidv7Time } from "../src/state/garden-rules.ts";
import { BAD_KEY, DB_KEY, DevStore, type KeyValue, SKEW_KEY } from "../src/state/dev-store.ts";
import { PIGMENTS } from "../src/theme.ts";
import type { Kind, Tick } from "../src/state/types.ts";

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
  assert.equal(leafFor({ minutes7d: 120, lastStudiedAt: now }, now), 1, "full at 2 hours in the week, studied today");
  assert.ok(leafFor({ minutes7d: 120, lastStudiedAt: now - DAY }, now) < 1, "thinner after a day away");
  assert.ok(leafFor({ minutes7d: 120, lastStudiedAt: now - 2 * DAY }, now) < leafFor({ minutes7d: 120, lastStudiedAt: now - DAY }, now), "thinner still after two");
  assert.ok(leafFor({ minutes7d: 120, lastStudiedAt: now - 3 * DAY }, now) <= 0.1, "bare twigs from three days away");
  assert.ok(leafFor({ minutes7d: 30, lastStudiedAt: now }, now) < leafFor({ minutes7d: 90, lastStudiedAt: now }, now), "more study, fuller leaves");
  assert.equal(leafFor({ minutes7d: 0, lastStudiedAt: null }, now), 0, "never studied: bare");
  ok("tree order: sections, their subjects, then the rest; leaf density by tree.ts's rule from the week's minutes and the days away");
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
function open(storage: Fake): DevStore {
  return new DevStore({
    storage,
    clock: () => t,
    random: (n) => Uint8Array.from({ length: n }, (_, i) => (counter++ * 31 + i * 7) & 255),
  });
}
/** Moves the fake clock on and ticks, as the 60 s timer would. */
function after(store: DevStore, ms: number): Tick | undefined {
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
  after(store, 5 * MIN);
  t += 4 * MIN;
  const short = await store.stopSession();
  assert.equal(short.counted, false);
  assert.equal(short.session.focusedS, 9 * 60);
  assert.equal(short.session.points, 0);
  g = await store.getGarden();
  assert.equal(g.totalPoints, 13, "a short session adds nothing");
  assert.equal(g.subjects.find((s) => s.id === math.id)?.minutes7d, 0, "nor counts in the week once discarded");
  assert.equal(g.subjects.find((s) => s.id === math.id)?.lastStudiedAt, null);
  assert.equal(ticks.length, 13 + 1 + 2, "a stop sends the tick that adds its last bit");
  stop();
  // The clock going back gains nothing.
  await store.startSession(math.id);
  after(store, MIN);
  assert.equal(ticks.length, 16, "a listener that stopped hears nothing more");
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
  assert.equal(g.subjects[0].points, 30, "its points stay");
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
  assert.equal(g.totalPoints, 55);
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
  // The week counts the focused seconds that fall in it, back from where each session reached (as db.rs counts).
  t += 7 * DAY - 5 * MIN;
  got = (await store.getGarden()).subjects[0];
  assert.equal(got.minutes7d, 5, "a session the week's edge cuts counts only its part inside");
  ok("week: an open session counts from 10 focused minutes, not before; a session the week's edge cuts counts its part inside");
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
  assert.equal(leafFor(subject, store.now()), 1, "two hours studied today: full leaves");
  store.skip(4 * DAY);
  subject = (await store.getGarden()).subjects[0];
  assert.ok(subject.lastStudiedAt !== null && subject.lastStudiedAt > t, "the session ended on the dev clock, ahead of the real one");
  assert.equal(leafFor(subject, store.now()), 0.08, "four days later by the store's clock: bare twigs");
  assert.equal(leafFor(subject, t), 1, "read by the real clock instead it would still look studied today");
  ok("leaves: worked out on the store's clock, so a skipped dev clock thins them");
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

console.log("check:store passed");
