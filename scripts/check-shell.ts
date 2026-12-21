// check:shell: the app shell's pure rules (src/ui/shell-rules.ts, decision 40). Pure, so it runs in Node with no browser. Finding a subject as you type,
// "Add <name>", what Start starts, the sidebar's lists, where a dragged row lands and the ids sent to store.reorder, Alt+Arrow moves, the hover intent
// (a crossing pointer leaves it shut, a resting one opens it, the grace before it closes, held open by a menu, input or drag), the timer and minutes as
// text, onboarding's draft rows, the starter templates in assets/templates.json, the daily goal's text, typed values, steppers and top line (P3), and the
// Collection's groups and counts, the notes for plants and animals, the unlock diff and the animal limit's steppers (P4), and the rules' words, chips and
// order, "Try a title", the idle limit, the focus bar, the inbox's times and split preview, and onboarding's app choices (P5).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addable,
  addDraftSection,
  addDraftSubjects,
  agoText,
  applyTemplate,
  archivedNamed,
  CLOSE_AFTER_MS,
  clickThrough,
  CLOSED,
  clockText,
  COUNTS_FROM_S,
  canStep,
  dayWatch,
  freezeText,
  GOAL_MET_TEXT,
  GOAL_STEP,
  GOAL_TYPED_ERROR,
  goalText,
  hmText,
  parseGoal,
  stepGoal,
  topLine,
  WEEKDAYS,
  draftOrder,
  draftProblems,
  dropIndex,
  EMPTY_DRAFT,
  exactSubject,
  findSubjects,
  groupAt,
  type Intent,
  intentDue,
  intentOpen,
  intentStep,
  lists,
  liveSeconds,
  matchRank,
  minutesText,
  mostRecent,
  OPEN_AFTER_MS,
  placeAt,
  removeDraftSection,
  RUN_ON_S,
  splitRows,
  stepSection,
  stepSubject,
  stopText,
  type Template,
  THROUGH_MS,
  THROUGH_PX,
  uiColor,
  stepPress,
} from "../src/ui/shell-rules.ts";
import {
  ANIMALS_LIMIT,
  animalNote,
  animalsNote,
  article,
  canStepAnimals,
  collection,
  dayText,
  milestoneText,
  newAnimals,
  plantedText,
  plantNote,
  NOTE_MAX,
  NOTES_WAITING,
  queueAnimals,
  queueNote,
  rarityTitle,
  speciesName,
  stepAnimals,
  UNFOUND_LABEL,
  UNFOUND_TEXT,
} from "../src/ui/shell-rules.ts";
import {
  appChoices,
  barAside,
  barCells,
  barLegend,
  choiceChanges,
  dropRule,
  FLAG_TEXT,
  flagOf,
  flagText,
  IDLE_STEP_S,
  IDLE_TYPED_ERROR,
  idleField,
  idleText,
  inboxAside,
  inboxBadge,
  inboxWhen,
  keywordPattern,
  keywordText,
  MATCH_TEXT,
  minText,
  parseIdle,
  patternWords,
  rulesOf,
  splitMiddle,
  splitPreview,
  splitRange,
  splitText,
  stateWord,
  stepIdle,
  stepRule,
  timeText,
  trackedSeconds,
  trackingText,
  trashText,
  tryText,
  withKindOrder,
} from "../src/ui/shell-rules.ts";
import { alternatives } from "../src/state/classify.ts";
import { checkIdle, cleanRule, IDLE_MAX_S, IDLE_MIN_S, SAMPLE_CAP_S } from "../src/state/engine-rules.ts";
import { checkGoal, cleanName, DEFAULT_GOALS, GOAL_MAX } from "../src/state/garden-rules.ts";
import { ANIMAL_CATALOG, checkAnimalsMax, SPECIES_CATALOG } from "../src/state/plant-rules.ts";
import type { Rule, Section, Subject, Unlock } from "../src/state/types.ts";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const MIN = 60_000;

let n = 0;
function subject(name: string, more: Partial<Subject> = {}): Subject {
  n++;
  return { id: `s${n}`, sectionId: null, name, color: "#3A6EA5", sort: n, archived: false, points: 0, minutes7d: 0, lastStudiedAt: null, week: [0, 0, 0, 0, 0, 0, 0], ...more };
}
const names = (list: readonly { name: string }[]): string[] => list.map((s) => s.name);

// ---- 1. Finding a subject ----
{
  assert.equal(matchRank("Math", "math"), 0, "the whole name, any case");
  assert.equal(matchRank("Mathematics", "MAT"), 1, "its start");
  assert.equal(matchRank("Further Maths", "math"), 2, "a later word's start");
  assert.equal(matchRank("Aftermath", "math"), 3, "anywhere");
  assert.equal(matchRank("Biology", "math"), -1, "no match");
  assert.equal(matchRank("Reading and Writing", "  writ "), 2, "the query is trimmed");
  assert.equal(matchRank("Ｍath", "math"), 0, "compatibility forms fold");
  assert.equal(matchRank("Physics", ""), 3, "an empty query matches all");

  const t = 1_700_000_000_000;
  const all = [
    subject("Aftermath"),
    subject("Further Maths", { lastStudiedAt: t - 5 * MIN }),
    subject("Mathematics", { lastStudiedAt: t - 60 * MIN }),
    subject("Math tutoring", { lastStudiedAt: t - MIN }),
    subject("Math"),
    subject("Math history", { archived: true, lastStudiedAt: t }),
    subject("Biology", { lastStudiedAt: t - 2 * MIN }),
  ];
  assert.deepEqual(names(findSubjects(all, "math")), ["Math", "Math tutoring", "Mathematics", "Further Maths", "Aftermath"], "best match first, ties to the newest");
  assert.ok(!names(findSubjects(all, "history")).length, "archived subjects are never offered");
  assert.deepEqual(names(findSubjects(all, "")), ["Math tutoring", "Biology", "Further Maths", "Mathematics", "Aftermath", "Math"], "empty: every live one, newest first, then in order");
  assert.deepEqual(names(findSubjects(all, "zzz")), [], "nothing matches");
  ok("search: whole name, start, later word, anywhere; any case; ties to the newest; live only");

  assert.equal(addable(all, "  Chemistry "), "Chemistry", "a new name is offered, trimmed");
  assert.equal(addable(all, "MATH"), undefined, "a name already there, any case, is not");
  assert.equal(addable(all, "math HISTORY"), undefined, "nor an archived one's name");
  assert.equal(addable(all, "   "), undefined, "nor nothing");
  assert.equal(exactSubject(all, " mathematics ")?.name, "Mathematics");
  assert.equal(exactSubject(all, "Math history"), undefined, "an archived subject is never picked");
  assert.equal(exactSubject(all, ""), undefined);
  assert.equal(archivedNamed(all, " MATH history")?.name, "Math history", "an archived subject's exact name is found, so the composer can say why");
  assert.equal(archivedNamed(all, "Math"), undefined, "a live name is not archived");
  assert.equal(archivedNamed(all, "history"), undefined, "only the whole name");
  assert.equal(archivedNamed(all, ""), undefined);
  ok("Add <name> only for a name no subject has; an exact name picks its subject; an archived one's is told apart");

  assert.equal(mostRecent(all)?.name, "Math tutoring", "the newest live one, never an archived one");
  assert.equal(mostRecent([subject("A"), subject("B")]), undefined, "nothing studied: none, so Start opens the picker");
  assert.equal(mostRecent([]), undefined);
  ok("Start with nothing typed starts the most recent subject");
}

// ---- 2. The sidebar's lists ----
{
  const sections: Section[] = [
    { id: "b", name: "SAT", sort: 2 },
    { id: "a", name: "IB", sort: 1 },
    { id: "c", name: "Empty", sort: 3 },
  ];
  const subjects = [
    subject("Loose two", { sort: 2 }),
    subject("Econ", { sectionId: "a", sort: 2 }),
    subject("Chinese", { sectionId: "a", sort: 1 }),
    subject("Reading", { sectionId: "b", sort: 1 }),
    subject("Old", { sectionId: "a", sort: 3, archived: true }),
    subject("Loose one", { sort: 1 }),
    subject("Orphan", { sectionId: "gone", sort: 3 }),
  ];
  const l = lists(sections, subjects);
  assert.deepEqual(
    l.groups.map((g) => [g.section?.name ?? null, names(g.subjects)]),
    [
      ["IB", ["Chinese", "Econ"]],
      ["SAT", ["Reading"]],
      ["Empty", []],
      [null, ["Loose one", "Loose two", "Orphan"]],
    ],
    "sections in order with their live subjects, then the ones in no section",
  );
  assert.deepEqual(names(l.archived), ["Old"], "archived ones apart");
  assert.equal(l.live.length, 6, "the rail's dots: every live subject");
  assert.ok(!l.live.some((s) => s.archived));
  const bare = lists([], [subject("Solo")]);
  assert.equal(bare.groups.length, 1, "with no sections, one group");
  assert.equal(bare.groups[0].section, null);
  assert.deepEqual(lists([], []).groups, [{ section: null, subjects: [] }], "an empty garden still has a place to drop");
  ok("lists: sections in order, then no section (always there), archived apart");
}

// ---- 3. Drag and keyboard sorting ----
{
  const spans = [
    { id: "a", top: 0, bottom: 20 },
    { id: "b", top: 20, bottom: 40 },
    { id: "c", top: 40, bottom: 60 },
  ];
  assert.equal(dropIndex(spans, -50), 0);
  assert.equal(dropIndex(spans, 9), 0, "above the first row's middle");
  assert.equal(dropIndex(spans, 11), 1, "below it");
  assert.equal(dropIndex(spans, 55), 3, "after the last");
  assert.equal(dropIndex([], 10), 0, "an empty list takes it first");
  ok("dropIndex: before the first row whose middle is below the pointer");

  const groups = [
    { top: 0, bottom: 100 },
    { top: 120, bottom: 200 },
  ];
  assert.equal(groupAt(groups, 50), 0);
  assert.equal(groupAt(groups, 150), 1);
  assert.equal(groupAt(groups, 109), 0, "a gap goes to the nearer group");
  assert.equal(groupAt(groups, 112), 1);
  assert.equal(groupAt(groups, 999), 1, "past the end: the last");
  assert.equal(groupAt([], 5), -1);
  ok("groupAt: the group under the pointer, else the nearest");

  assert.deepEqual(placeAt(["a", "b", "c", "d"], "a", 2), ["b", "c", "a", "d"]);
  assert.deepEqual(placeAt(["a", "b", "c"], "c", 0), ["c", "a", "b"]);
  assert.deepEqual(placeAt(["a", "b"], "x", 1), ["a", "x", "b"], "a row from another list goes in");
  assert.deepEqual(placeAt(["a", "b"], "a", 99), ["b", "a"], "clamped");
  assert.deepEqual(placeAt(["a", "b"], "b", -3), ["b", "a"]);
  assert.deepEqual(placeAt([], "a", 0), ["a"]);
  for (const id of ["a", "b", "c"]) for (let i = 0; i <= 3; i++) assert.equal(new Set(placeAt(["a", "b", "c"], id, i)).size, 3, "never doubles a row");
  ok("placeAt: the whole destination list, the moved id once");

  const g = [
    { sectionId: "x", ids: ["a", "b"] },
    { sectionId: "y", ids: [] as string[] },
    { sectionId: null, ids: ["c"] },
  ];
  assert.deepEqual(stepSubject(g, "b", -1), { sectionId: "x", ids: ["b", "a"] });
  assert.deepEqual(stepSubject(g, "a", 1), { sectionId: "x", ids: ["b", "a"] });
  assert.deepEqual(stepSubject(g, "b", 1), { sectionId: "y", ids: ["b"] }, "off the bottom into the next list, even an empty one");
  assert.deepEqual(stepSubject(g, "c", -1), { sectionId: "y", ids: ["c"] }, "off the top into the one above, last");
  assert.deepEqual(stepSubject([{ sectionId: "x", ids: ["a"] }, { sectionId: null, ids: ["c"] }], "a", 1), { sectionId: null, ids: ["a", "c"] }, "first in the one below");
  assert.equal(stepSubject(g, "a", -1), undefined, "the top of everything");
  assert.equal(stepSubject(g, "c", 1), undefined, "the bottom of everything");
  assert.equal(stepSubject(g, "zz", 1), undefined);
  assert.deepEqual(stepSection(["a", "b", "c"], "b", -1), ["b", "a", "c"]);
  assert.deepEqual(stepSection(["a", "b", "c"], "b", 1), ["a", "c", "b"]);
  assert.equal(stepSection(["a", "b"], "a", -1), undefined);
  assert.equal(stepSection(["a", "b"], "b", 1), undefined);
  assert.equal(stepSection(["a"], "q", 1), undefined);
  ok("Alt+Arrow: one place, across into the neighbouring list, nothing past the ends");
}

// ---- 4. The sidebar's hover intent ----
{
  const run = (s: Intent, ...events: Parameters<typeof intentStep>[1][]): Intent => events.reduce(intentStep, s);

  // A pointer that crosses the rail on its way somewhere leaves it shut.
  let s = run(CLOSED, { type: "enter", t: 1000, x: 2, y: 300 }, { type: "move", t: 1010, x: 30, y: 300 }, { type: "leave", t: 1030 });
  assert.equal(s.phase, "closed", "a crossing leaves it shut");
  assert.equal(intentDue(s), undefined);
  s = run(s, { type: "time", t: 2000, held: false });
  assert.equal(intentOpen(s), false);

  // A fast pointer restarts the wait; a resting one opens it after OPEN_AFTER_MS.
  s = run(CLOSED, { type: "enter", t: 0, x: 10, y: 100 }, { type: "move", t: 10, x: 10, y: 140 });
  assert.equal(s.phase, "arming");
  assert.equal(s.since, 10, "moving fast restarts the wait");
  assert.equal(intentDue(s), 10 + OPEN_AFTER_MS);
  s = run(s, { type: "time", t: 10 + OPEN_AFTER_MS - 1, held: false });
  assert.equal(intentOpen(s), false, "not before the wait");
  s = run(s, { type: "move", t: 60, x: 12, y: 141 });
  assert.equal(s.since, 10, "a slow move keeps the wait");
  s = run(s, { type: "time", t: 10 + OPEN_AFTER_MS, held: false });
  assert.equal(s.phase, "open", "a resting pointer opens it");
  assert.equal(intentDue(s), undefined);

  // Away: a grace of CLOSE_AFTER_MS, coming back cancels it.
  s = run(s, { type: "leave", t: 500 });
  assert.equal(s.phase, "closing");
  assert.equal(intentOpen(s), true, "it still shows in the grace");
  assert.equal(intentDue(s), 500 + CLOSE_AFTER_MS);
  s = run(s, { type: "time", t: 700, held: false }, { type: "enter", t: 750, x: 100, y: 100 });
  assert.equal(s.phase, "open", "coming back in the grace keeps it");
  s = run(s, { type: "leave", t: 800 }, { type: "time", t: 800 + CLOSE_AFTER_MS - 1, held: false });
  assert.equal(s.phase, "closing");
  s = run(s, { type: "time", t: 800 + CLOSE_AFTER_MS, held: false });
  assert.equal(s.phase, "closed", "shut after the grace");

  // Held: a menu, an input, a drag or the pin keeps it open with the pointer away; letting go starts the grace then.
  s = run(CLOSED, { type: "open", t: 0 }, { type: "leave", t: 10 }, { type: "time", t: 5000, held: true });
  assert.equal(s.phase, "open", "held open");
  s = run(s, { type: "time", t: 9000, held: true });
  assert.equal(s.phase, "open");
  s = run(s, { type: "release", t: 9000 });
  assert.equal(s.phase, "closing", "let go with the pointer away: the grace starts");
  assert.equal(intentDue(s), 9000 + CLOSE_AFTER_MS);
  s = run(s, { type: "time", t: 9000 + CLOSE_AFTER_MS, held: false });
  assert.equal(s.phase, "closed");
  s = run(CLOSED, { type: "open", t: 0 }, { type: "enter", t: 5, x: 50, y: 50 }, { type: "release", t: 10 });
  assert.equal(s.phase, "open", "let go with the pointer inside: it stays");

  // Keys and buttons act at once.
  s = run(CLOSED, { type: "open", t: 0 });
  assert.equal(s.phase, "open", "the keyboard or a pull from the edge opens it at once");
  s = run(s, { type: "enter", t: 5, x: 50, y: 50 }, { type: "close", t: 6 });
  assert.equal(s.phase, "closed", "Escape or the close button shuts it at once, pointer or not");
  s = run(s, { type: "move", t: 7, x: 51, y: 50 });
  assert.equal(s.phase, "arming", "after a close, a pointer still there must rest again");
  ok("hover intent: crossing stays shut, rest opens at 120 ms, 300 ms grace, held, release, open and close");

  // The sidebar slid out under a resting pointer: a click soon after, with the pointer still there, means the rail button beneath.
  const opened = { x: 26, y: 180, t: 1000 };
  assert.equal(clickThrough(opened, { x: 26, y: 180, t: 1080 }), true, "aimed at a dot, clicked 80 ms after it opened: the dot");
  assert.equal(clickThrough(opened, { x: 29, y: 183, t: 1000 + THROUGH_MS }), true, "a hand's tremor still counts");
  assert.equal(clickThrough(opened, { x: 26, y: 180, t: 1001 + THROUGH_MS }), false, "later, the sidebar has been seen: its row");
  assert.equal(clickThrough(opened, { x: 26 + THROUGH_PX + 1, y: 180, t: 1100 }), false, "moved since: aiming at the sidebar");
  assert.equal(clickThrough(undefined, { x: 26, y: 180, t: 1100 }), false, "opened by keys, a pull or the pin: no rail beneath to mean");
  ok("a click just after a hover open goes to the rail button that was under the pointer");
}

// ---- 5. Time and minutes as text ----
{
  assert.equal(clockText(0), "0:00");
  assert.equal(clockText(9.9), "0:09");
  assert.equal(clockText(600), "10:00");
  assert.equal(clockText(3599), "59:59");
  assert.equal(clockText(3600), "1:00:00");
  assert.equal(clockText(3661), "1:01:01");
  assert.equal(clockText(-5), "0:00");
  assert.equal(minutesText(0), "0m");
  assert.equal(minutesText(48), "48m");
  assert.equal(minutesText(65), "1h 05m");
  assert.equal(minutesText(600.7), "10h 00m");
  ok("clockText and minutesText");

  const at = (d: number, h: number, m = 0): number => new Date(2026, 11, d, h, m).getTime();
  const now = at(21, 15);
  assert.equal(agoText(null, now), "Not yet");
  assert.equal(agoText(now - 20_000, now), "Just now");
  assert.equal(agoText(now - 5 * MIN, now), "5m ago");
  assert.equal(agoText(at(21, 12), now), "3h ago");
  assert.equal(agoText(at(20, 23, 30), now), "Yesterday");
  assert.equal(agoText(at(21, 0, 30), at(21, 0, 50)), "20m ago", "just after midnight, minutes still");
  assert.equal(agoText(at(20, 23, 50), at(21, 0, 10)), "20m ago", "across midnight, minutes still");
  assert.equal(agoText(at(17, 9), now), "4 days ago");
  assert.equal(agoText(at(1, 9), now), "2 weeks ago");
  ok("agoText");

  const startedAt = 1_000_000;
  assert.equal(liveSeconds({ startedAt, focusedS: 0 }, startedAt), 0);
  assert.equal(liveSeconds({ startedAt, focusedS: 0 }, startedAt + 42_500), 42, "runs on by the clock between ticks");
  assert.equal(liveSeconds({ startedAt, focusedS: 120 }, startedAt + 150_000), 150, "from the last tick");
  assert.equal(liveSeconds({ startedAt, focusedS: 120 }, startedAt + 3_600_000), 120 + RUN_ON_S, "never more than a minute past it");
  assert.equal(liveSeconds({ startedAt, focusedS: 120 }, startedAt + 60_000), 120, "a clock behind the tick never runs it back");
  ok("liveSeconds: the last tick plus the clock, at most a minute on");

  assert.equal(COUNTS_FROM_S, 600);
  assert.equal(stopText("Econ", { session: { focusedS: 12 * 60 + 40 }, counted: true }), "Econ: 12 min. Counted.");
  assert.equal(stopText("Econ", { session: { focusedS: 180 }, counted: false }), "Under 10 minutes, so this one does not count.");
  for (const text of [stopText("X", { session: { focusedS: 900 }, counted: true }), stopText("X", { session: { focusedS: 1 }, counted: false })]) {
    assert.ok(!text.includes("\u2014") && !/\p{Extended_Pictographic}/u.test(text), "plain copy");
  }
  ok("stopText");

  assert.match(uiColor("#3A6EA5"), /^rgb\(\d{1,3} \d{1,3} \d{1,3}\)$/);
  assert.equal(uiColor("#3a6ea5"), uiColor("#3A6EA5"));
  assert.equal(uiColor("blue"), "rgb(142 149 140)", "an unreadable colour is grey");
  assert.equal(uiColor("#12345"), "rgb(142 149 140)");
  ok("uiColor");
}

// ---- 6. Onboarding's draft ----
{
  assert.deepEqual(splitRows("  Econ \n\n Math AA\r\nChinese B\r  \n"), ["Econ", "Math AA", "Chinese B"]);
  assert.deepEqual(splitRows("   "), []);

  let d = addDraftSubjects(EMPTY_DRAFT, ["Econ", " econ ", "Math", ""], null);
  assert.deepEqual(names(d.subjects), ["Econ", "Math"], "a name twice, any case, is added once");
  const made = addDraftSection(d, " IB ");
  d = made.draft;
  assert.equal(d.sections[0].name, "IB");
  assert.equal(addDraftSection(d, "ib").key, made.key, "a section by the same name is found, not made");
  d = addDraftSubjects(d, ["History"], made.key);

  const ib: Template = { id: "ib", name: "IB", sections: [{ name: "IB", subjects: ["Econ", "Physics"] }] };
  const sat: Template = { id: "sat", name: "SAT", sections: [{ name: "SAT", subjects: ["Reading", "Math"] }] };
  d = applyTemplate(d, ib);
  assert.equal(d.sections.length, 1, "the template's section joins the one the draft has");
  assert.deepEqual(names(d.subjects), ["Econ", "Math", "History", "Physics"], "names already there are skipped");
  d = applyTemplate(d, sat);
  assert.deepEqual(names(d.sections), ["IB", "SAT"]);
  assert.deepEqual(names(d.subjects), ["Econ", "Math", "History", "Physics", "Reading"]);
  const keys = [...d.sections, ...d.subjects].map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length, "every row has its own key");
  assert.ok(keys.every((k) => k < d.next));

  assert.deepEqual(names(draftOrder(d)), ["History", "Physics", "Reading", "Econ", "Math"], "each section's in order, then no section");
  const satKey = d.sections[1].key;
  const without = removeDraftSection(d, satKey);
  assert.deepEqual(names(without.sections), ["IB"]);
  assert.equal(without.subjects.find((s) => s.name === "Reading")?.section, null, "its subjects stay, in no section");
  assert.deepEqual(names(draftOrder(without)), ["History", "Physics", "Econ", "Math", "Reading"]);
  assert.equal(draftProblems(d).size, 0, "a good draft may go");

  const bad = {
    ...d,
    subjects: [...d.subjects, { key: 90, name: "   ", section: null }, { key: 91, name: "x".repeat(41), section: null }, { key: 92, name: "PHYSICS ", section: null }],
  };
  const problems = draftProblems(bad);
  assert.equal(problems.get(90), "A name is needed.");
  assert.equal(problems.get(91), "Names need 1 to 40 characters.");
  assert.equal(problems.get(92), "This name is already in the list.");
  assert.equal(problems.size, 3);
  assert.equal(draftProblems({ ...d, sections: [...d.sections, { key: 93, name: "sat" }] }).get(93), "This name is already in the list.");
  ok("draft: dedupe, sections found by name, templates reuse, removal keeps subjects, Done's order, problems");
}

// ---- 7. The starter templates ----
{
  const file = JSON.parse(readFileSync(new URL("../assets/templates.json", import.meta.url), "utf8")) as { version: number; templates: Template[] };
  assert.equal(file.version, 1);
  assert.deepEqual(
    file.templates.map((t) => t.name),
    ["IB", "AP", "A-Levels", "SAT/ACT", "University", "Languages"],
    "the six starter templates of spec 2.6",
  );
  const ids = new Set<string>();
  for (const t of file.templates) {
    assert.match(t.id, /^[a-z0-9-]+$/);
    assert.ok(!ids.has(t.id), "ids are unique");
    ids.add(t.id);
    assert.ok(t.sections.length > 0);
    const d = applyTemplate(EMPTY_DRAFT, t);
    assert.equal(draftProblems(d).size, 0, `${t.name}: every name passes the store's rule`);
    assert.equal(d.subjects.length, t.sections.reduce((sum, s) => sum + s.subjects.length, 0), `${t.name}: no name twice`);
    for (const name of [t.name, ...t.sections.map((s) => s.name), ...t.sections.flatMap((s) => s.subjects)]) {
      assert.equal(cleanName(name), name, "names as stored");
      assert.ok(!/[\u2014]|\p{Extended_Pictographic}/u.test(name), "plain names");
      for (const ch of name) assert.ok((ch.codePointAt(0) ?? 0) < 0x2e80, `${name}: single-width characters only`);
    }
  }
  ok("templates.json: the six templates, generic, every name valid");
}

// ---- 8. The daily goal (P3) ----
{
  assert.equal(WEEKDAYS.length, 7);
  assert.deepEqual(
    WEEKDAYS.map((d) => d.short),
    ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    "Monday first, as goal.1 to goal.7",
  );
  assert.equal(DEFAULT_GOALS.length, WEEKDAYS.length);

  assert.equal(hmText(0), "0:00");
  assert.equal(hmText(45), "0:45");
  assert.equal(hmText(120), "2:00");
  assert.equal(hmText(72.9), "1:12", "whole minutes, floored");
  assert.equal(hmText(GOAL_MAX), "24:00");
  assert.equal(hmText(-5), "0:00");
  assert.equal(hmText(Number.NaN), "0:00");
  assert.equal(goalText(0), "Rest day");
  assert.equal(goalText(90), "1:30");
  ok("hmText and goalText: h:mm, 0 as Rest day");

  const minutes = (typed: string): number | string => {
    const r = parseGoal(typed);
    return "minutes" in r ? r.minutes : r.error;
  };
  assert.equal(minutes("1:30"), 90);
  assert.equal(minutes(" 2:00 "), 120);
  assert.equal(minutes("0:45"), 45);
  assert.equal(minutes("24:00"), GOAL_MAX);
  assert.equal(minutes("90"), 90, "a bare number is minutes");
  assert.equal(minutes("060"), 60);
  assert.equal(minutes("45m"), 45);
  assert.equal(minutes("45 min"), 45);
  assert.equal(minutes("2h"), 120);
  assert.equal(minutes("1h30"), 90);
  assert.equal(minutes("1H 30M"), 90, "any case");
  assert.equal(minutes("0"), 0);
  assert.equal(minutes("Rest day"), 0, "the text a rest day shows reads back as 0");
  assert.equal(minutes("rest"), 0);
  assert.equal(minutes(goalText(0)), 0);
  for (const m of [0, 1, 15, 59, 60, 61, 125, 1439, 1440]) assert.equal(minutes(goalText(m)), m, `goalText(${m}) reads back`);
  assert.equal(minutes("25:00"), 1500, "past 1440 is still read, so the store says what a goal may be");
  assert.throws(() => checkGoal(String(minutes("25:00"))), /A goal is 0 to 1440 minutes\./, "and the store refuses it");
  for (const bad of ["", "  ", "abc", "1:75", "1:5", "-30", "1.5", "1,5", "1h75", ":30", "2:", "1:30:00", "\u0661\u0662", "99999h"]) {
    assert.equal(minutes(bad), GOAL_TYPED_ERROR, `"${bad}" cannot be read`);
  }
  for (const typed of ["1:30", "90", "2h", "rest", "24:00", "0"]) {
    const r = parseGoal(typed);
    assert.ok("minutes" in r && Number.isInteger(r.minutes) && r.minutes >= 0);
    assert.equal(checkGoal(String("minutes" in r ? r.minutes : -1)), "minutes" in r ? r.minutes : -1, "sent as plain digits the store takes");
  }
  ok("parseGoal: h:mm, minutes, 1h30, rest; text it cannot read says how to type it");

  assert.equal(GOAL_STEP, 15);
  assert.equal(stepGoal(120, 1), 135);
  assert.equal(stepGoal(120, -1), 105);
  assert.equal(stepGoal(50, 1), 60, "an off-step goal lands on the next step up");
  assert.equal(stepGoal(50, -1), 45, "or down");
  assert.equal(stepGoal(0, -1), 0, "never below 0");
  assert.equal(stepGoal(15, -1), 0, "down to a rest day");
  assert.equal(stepGoal(GOAL_MAX, 1), GOAL_MAX, "never past 1440");
  assert.equal(stepGoal(1430, 1), GOAL_MAX);
  assert.equal(stepGoal(5000, -1), 1425, "out of range in, in range out");
  assert.equal(stepGoal(-30, 1), 15);
  assert.ok(!canStep(0, -1) && canStep(0, 1));
  assert.ok(canStep(GOAL_MAX, -1) && !canStep(GOAL_MAX, 1));
  assert.ok(canStep(1439, 1));
  for (let m = 0; m <= GOAL_MAX; m++) {
    for (const d of [-1, 1] as const) {
      const next = stepGoal(m, d);
      assert.ok(next >= 0 && next <= GOAL_MAX && next % GOAL_STEP === 0, `stepGoal(${m}, ${d}) on a step, in bounds`);
      if (canStep(m, d)) assert.ok(d > 0 ? next > m : next < m, `stepGoal(${m}, ${d}) moves that way`);
      else assert.equal(next, m, `stepGoal(${m}, ${d}) stays at the bound`);
      assert.equal(checkGoal(String(next)), next, "every stepped value is one the store takes");
    }
  }
  ok("stepGoal and canStep: 15 minutes, onto a step, 0 to 1440");

  // A stepper at its limit stays focusable (aria-disabled), so a press there must do nothing rather than send the same goal again.
  assert.equal(stepPress(1425, 1), GOAL_MAX, "23:45 up to 24:00");
  assert.equal(stepPress(GOAL_MAX, 1), undefined, "at 24:00, + does nothing");
  assert.equal(stepPress(15, -1), 0, "down to a rest day");
  assert.equal(stepPress(0, -1), undefined, "at a rest day, - does nothing");
  for (let m = 0; m <= GOAL_MAX; m++) for (const d of [-1, 1] as const) assert.equal(stepPress(m, d), canStep(m, d) ? stepGoal(m, d) : undefined);
  ok("stepPress: a press at a limit is a no-op; elsewhere it steps");

  // The day turning over: the check tells the listeners once a day, with the window left open and nothing changed through the store.
  {
    let day = "2026-12-21";
    let told = 0;
    const check = dayWatch(
      () => day,
      () => told++,
    );
    assert.equal(check(), false);
    assert.equal(told, 0, "the same day: nothing");
    day = "2026-12-22";
    assert.equal(check(), true);
    assert.equal(check(), false, "once a turn, not on every check after it");
    assert.equal(told, 1);
    day = "2026-12-21";
    assert.equal(check(), true, "a clock set back is a turn too");
    assert.equal(told, 2);
  }
  ok("dayWatch: tells its listener once each time the day differs from the last seen");

  const today = { date: "2026-12-21", focusedS: 72 * 60 + 30, goalS: 120 * 60, streakDay: false };
  const streak = { current: 6, best: 9, freezeLeft: 1 };
  assert.deepEqual(topLine(today, streak), { streak: "streak 6", best: "Best streak 9", day: "1:12 / 2:00" });
  assert.equal(topLine({ ...today, focusedS: 0 }, streak).day, "0:00 / 2:00");
  assert.equal(topLine({ ...today, focusedS: 7300, streakDay: true }, streak).day, "goal met");
  assert.equal(topLine({ ...today, goalS: 0 }, streak).day, "rest day");
  assert.equal(topLine({ ...today, goalS: 0, focusedS: 9000 }, streak).day, "rest day", "a rest day never shows a ratio");
  assert.equal(topLine(today, { current: 0, best: 0, freezeLeft: 0 }).streak, "streak 0");
  for (const t of [topLine(today, streak), topLine({ ...today, streakDay: true }, streak), topLine({ ...today, goalS: 0 }, streak)]) {
    assert.ok(`${t.streak}  ${t.day}`.length <= 28, "one short line");
  }
  assert.equal(freezeText(1), "One streak freeze a week. 1 left this week.");
  assert.equal(freezeText(0), "One streak freeze a week. 0 left this week.");
  assert.equal(GOAL_MET_TEXT, "Goal met for today.");
  for (const text of [GOAL_MET_TEXT, freezeText(1), GOAL_TYPED_ERROR, goalText(0), topLine(today, streak).best]) {
    assert.ok(!text.includes("\u2014") && !/\p{Extended_Pictographic}/u.test(text), "plain copy");
  }
  ok("topLine, freezeText and the goal's note");
}

// ---- 9. The Collection (P4) ----
{
  const empty = collection([], []);
  assert.equal(empty.total, 24, "the catalogue's 24 species");
  assert.equal(empty.found, 0);
  assert.deepEqual(
    empty.groups.map((g) => [g.rarity, g.title, g.total, g.found]),
    [
      ["common", "Common", 6, 0],
      ["uncommon", "Uncommon", 6, 0],
      ["rare", "Rare", 5, 0],
      ["epic", "Epic", 4, 0],
      ["legendary", "Legendary", 3, 0],
    ],
    "by rarity, common first, each with its own count",
  );
  assert.deepEqual(
    empty.groups.flatMap((g) => g.rows.map((r) => r.id)),
    SPECIES_CATALOG.species.filter((s) => s.rarity !== "legendary").map((s) => s.id).concat(SPECIES_CATALOG.species.filter((s) => s.rarity === "legendary").map((s) => s.id)),
    "each group in catalogue order",
  );
  for (const row of empty.groups.flatMap((g) => g.rows)) {
    assert.equal(row.found, false);
    assert.equal(row.foundAt, null);
    assert.equal(row.planted, 0);
  }
  const hints = Object.fromEntries(empty.groups[4].rows.map((r) => [r.id, r.hint]));
  assert.deepEqual(hints, { "phoenix-lily": "A 30-day streak", "glasswing-sapling": "100 hours", "comet-vine": "250 hours" }, "unfound legendaries say how to earn them");
  assert.ok(empty.groups.slice(0, 4).every((g) => g.rows.every((r) => r.hint === undefined)), "no hint for a rolled rarity");
  assert.equal(milestoneText({ kind: "streak", at: 30 }), "A 30-day streak");
  assert.equal(milestoneText({ kind: "hours", at: 100 }), "100 hours");

  const day = 86_400_000;
  const t0 = Date.UTC(2026, 11, 14, 12);
  const plants = [
    { species: "clover", plantedAt: t0 },
    { species: "daisy", plantedAt: t0 + day },
    { species: "clover", plantedAt: t0 + 2 * day },
    { species: "moonflower", plantedAt: t0 + 3 * day },
    { species: "phoenix-lily", plantedAt: t0 + 4 * day },
    // A plant with no unlock row (a missing row): still found, at its first plant.
    { species: "fern", plantedAt: t0 + 5 * day },
  ];
  const unlocks: Unlock[] = [
    { kind: "species", ref: "clover", at: t0 },
    { kind: "species", ref: "daisy", at: t0 + day },
    { kind: "animal", ref: "snail", at: t0 + day },
    { kind: "species", ref: "moonflower", at: t0 + 3 * day },
    { kind: "species", ref: "phoenix-lily", at: t0 + 4 * day },
  ];
  const c = collection(plants, unlocks);
  assert.equal(c.found, 5);
  assert.equal(c.total, 24);
  assert.deepEqual(c.groups.map((g) => g.found), [2, 1, 1, 0, 1]);
  const row = (id: string) => c.groups.flatMap((g) => g.rows).find((r) => r.id === id);
  assert.deepEqual(row("clover"), { id: "clover", name: "Clover", rarity: "common", found: true, planted: 2, foundAt: t0 });
  assert.equal(row("daisy")?.planted, 1);
  assert.equal(row("fern")?.foundAt, t0 + 5 * day, "found at its first plant when the unlock row is missing");
  assert.equal(row("phoenix-lily")?.hint, undefined, "a found legendary needs no hint");
  assert.equal(row("glasswing-sapling")?.hint, "100 hours");
  assert.equal(row("tulip")?.found, false);
  assert.equal(c.groups.reduce((n, g) => n + g.total, 0), c.total);
  // A species found whose unlock came before its oldest live plant keeps the unlock's time.
  assert.equal(collection([{ species: "daisy", plantedAt: t0 + day }], [{ kind: "species", ref: "daisy", at: t0 }]).groups[0].rows[0].foundAt, t0);
  // An animal unlock never finds a species of the same id.
  assert.equal(collection([], [{ kind: "animal", ref: "daisy", at: t0 }]).found, 0);
  // A small catalogue: rarities with no species are left out.
  const tiny = collection([], [], { species: [{ id: "a", name: "A", rarity: "rare", weight: 1 }], milestones: [] });
  assert.deepEqual(tiny.groups.map((g) => g.rarity), ["rare"]);

  assert.equal(dayText("2026-12-21"), "21 Dec 2026");
  assert.equal(dayText("2027-01-05"), "5 Jan 2027");
  assert.equal(dayText("nope"), "nope");
  assert.equal(dayText("2026-13-01"), "2026-13-01", "no thirteenth month");
  assert.equal(plantedText(1), "1 planted");
  assert.equal(plantedText(3), "3 planted");
  assert.equal(rarityTitle("uncommon"), "Uncommon");
  assert.equal(UNFOUND_TEXT, "???");
  assert.equal(UNFOUND_LABEL, "Not found yet");
  ok("collection: by rarity in catalogue order, found and planted counts, first found, legendary hints");
}

// ---- 10. Notes for plants and animals (P4) ----
{
  assert.equal(article("clover"), "a");
  assert.equal(article("ember rose"), "an");
  assert.equal(article("Owl"), "an");
  assert.equal(speciesName("fire-lily"), "Fire lily");
  assert.equal(speciesName("not-in-catalogue"), "Not in catalogue");
  assert.equal(plantNote({ species: "clover", rarity: "common", isNew: false }), "Planted a clover.");
  assert.equal(plantNote({ species: "aurora-orchid", rarity: "epic", isNew: false }), "Planted an aurora orchid.");
  assert.equal(plantNote({ species: "grass-tuft", rarity: "common", isNew: false }), "Planted a grass tuft.");
  assert.equal(plantNote({ species: "moonflower", rarity: "rare", isNew: true }), "New species: Moonflower. Rare.");
  assert.equal(plantNote({ species: "phoenix-lily", rarity: "legendary", isNew: true }), "New species: Phoenix lily. Legendary.");
  assert.equal(animalNote("snail"), "A snail has come to the garden.");
  assert.equal(animalNote("owl"), "An owl has come to the garden.");
  for (const a of ANIMAL_CATALOG.animals) assert.match(animalNote(a.id), /^An? [a-z ]+ has come to the garden\.$/);
  const notes = [
    ...SPECIES_CATALOG.species.flatMap((s) => [plantNote({ species: s.id, rarity: s.rarity, isNew: false }), plantNote({ species: s.id, rarity: s.rarity, isNew: true })]),
    ...ANIMAL_CATALOG.animals.map((a) => animalNote(a.id)),
    ...ANIMAL_CATALOG.animals.flatMap((a) => ANIMAL_CATALOG.animals.filter((b) => b.id !== a.id).map((b) => animalsNote([a.id, b.id]))),
    animalsNote(ANIMAL_CATALOG.animals.map((a) => a.id)),
  ];
  for (const text of notes) {
    assert.ok(!text.includes("\u2014") && !text.includes("\u2013") && !/\p{Extended_Pictographic}/u.test(text), `plain copy: ${text}`);
    assert.ok(text.length <= NOTE_MAX, `short: ${text}`);
  }

  const snail: Unlock = { kind: "animal", ref: "snail", at: 1 };
  const daisy: Unlock = { kind: "species", ref: "daisy", at: 1 };
  const butterfly: Unlock = { kind: "animal", ref: "butterfly", at: 2 };
  const rabbit: Unlock = { kind: "animal", ref: "rabbit", at: 3 };
  assert.deepEqual(newAnimals(undefined, [snail, butterfly]), [], "the first read is not news");
  assert.deepEqual(newAnimals([], [snail]), ["snail"]);
  assert.deepEqual(newAnimals([snail, daisy], [snail, daisy, butterfly, rabbit]), ["butterfly", "rabbit"], "in the order the garden lists them");
  assert.deepEqual(newAnimals([snail], [snail, { kind: "species", ref: "clover", at: 4 }]), [], "a species found is not an animal");
  assert.deepEqual(newAnimals([snail, butterfly], [butterfly, snail]), [], "the same unlocks in another order");
  assert.deepEqual(newAnimals([snail], [snail, butterfly, butterfly]), ["butterfly"], "never twice");
  assert.deepEqual(newAnimals([{ kind: "species", ref: "snail", at: 0 }], [snail]), ["snail"], "a species of the same id is not that animal");

  let q = queueNote([], "Planted a clover.", 1);
  q = queueNote(q, "A snail has come to the garden.", 2);
  assert.deepEqual(q.map((x) => [x.text, x.n]), [["Planted a clover.", 1], ["A snail has come to the garden.", 2]], "in turn, the first stays first");

  assert.equal(animalsNote(["snail"]), animalNote("snail"));
  assert.equal(animalsNote(["snail", "owl"]), "A snail and an owl have come to the garden.");
  assert.equal(animalsNote(["snail", "butterfly", "rabbit"]), "3 animals have come to the garden.");
  assert.equal(animalsNote(["butterfly", "rabbit"]), "2 animals have come to the garden.", "two by count when the names make it too long");

  const texts = (x: readonly { text: string }[]): string[] => x.map((y) => y.text);
  // The defect: a burst of unlocks and goal notes queued during a long session kept Stop's plant note waiting about 54 s.
  let burst = queueNote([], GOAL_MET_TEXT, 1);
  let n = 1;
  for (const a of ANIMAL_CATALOG.animals) {
    burst = queueAnimals(burst, [a.id], ++n);
    burst = queueNote(burst, GOAL_MET_TEXT, ++n);
  }
  assert.deepEqual(texts(burst), [GOAL_MET_TEXT, `${ANIMAL_CATALOG.animals.length} animals have come to the garden.`], "the goal once, the animals as one");
  burst = queueAnimals(burst, ["late-1"], ++n);
  burst = queueNote(burst.slice(1), GOAL_MET_TEXT, ++n);
  burst = queueNote(burst, "Planted a clover.", ++n, { first: true });
  assert.deepEqual(
    texts(burst),
    [`${ANIMAL_CATALOG.animals.length + 1} animals have come to the garden.`, "Planted a clover.", GOAL_MET_TEXT],
    "Stop's plant next, behind only the note showing",
  );
  assert.ok(burst.length - 1 <= NOTES_WAITING);

  const head = queueNote([], "Planted a clover.", 1);
  assert.deepEqual(texts(queueNote(head, "Planted a daisy.", 2, { first: true })), ["Planted a clover.", "Planted a daisy."], "the note showing is never moved");
  let order = queueNote(head, "goal", 2);
  order = queueAnimals(order, ["snail"], 3);
  order = queueNote(order, "Planted a daisy.", 4, { first: true });
  order = queueNote(order, "Planted a tulip.", 5, { first: true });
  assert.deepEqual(texts(order), ["Planted a clover.", "Planted a daisy.", "Planted a tulip.", animalNote("snail")], "plants ahead in their order; past the limit a goal note goes before an animals note");
  let full = queueNote(head, "g1", 2);
  for (let i = 3; i < 9; i++) full = queueNote(full, `g${i - 1}`, i);
  assert.deepEqual(texts(full), ["Planted a clover.", "g5", "g6", "g7"], "past the limit the oldest goes");
  assert.deepEqual(texts(queueNote(head, "Planted a clover.", 2)), ["Planted a clover."], "the same words are not queued twice");
  const showing = queueAnimals([], ["snail"], 1);
  assert.deepEqual(texts(queueAnimals(showing, ["owl"], 2)), [animalNote("snail"), animalNote("owl")], "a showing animals note is not changed under the reader");
  const joined = queueAnimals(queueAnimals(showing, ["owl"], 2), ["bird"], 3);
  assert.deepEqual(joined.map((x) => x.n), [1, 2], "joining keeps the waiting note's place");
  assert.equal(joined[1]?.text, "An owl and a bird have come to the garden.");
  ok("plantNote, animalNote, newAnimals and the note queue");
}

// ---- 11. The animal limit (P4) ----
{
  assert.equal(ANIMALS_LIMIT, 5);
  assert.equal(canStepAnimals(0, -1), false);
  assert.equal(canStepAnimals(0, 1), true);
  assert.equal(canStepAnimals(5, 1), false);
  assert.equal(canStepAnimals(5, -1), true);
  assert.equal(stepAnimals(0, -1), undefined, "a press at 0 does nothing");
  assert.equal(stepAnimals(5, 1), undefined, "a press at 5 does nothing");
  assert.equal(stepAnimals(3, 1), 4);
  assert.equal(stepAnimals(3, -1), 2);
  for (let n = 0; n <= 5; n++) {
    for (const d of [-1, 1] as const) {
      const next = stepAnimals(n, d);
      if (next !== undefined) assert.equal(checkAnimalsMax(String(next)), next, "every value a stepper sends is one the store takes");
    }
  }
  ok("the animal limit's steppers: 0 to 5, a no-op at either end");
}

// ---- 12. Rules: words, chips and order (P5) ----
{
  assert.equal(MATCH_TEXT.app, "App");
  assert.equal(MATCH_TEXT.title, "Title");
  assert.equal(FLAG_TEXT.manual, "Only in sessions you start");
  assert.equal(FLAG_TEXT.mapped, "Study when the title matches a subject");
  assert.equal(flagOf("allow"), "manual");
  assert.equal(flagOf("block"), "mapped");
  assert.equal(flagOf("map"), null);
  assert.equal(flagText({ kind: "allow", flag: "manual" }), FLAG_TEXT.manual);
  assert.equal(flagText({ kind: "block", flag: "mapped" }), FLAG_TEXT.mapped);
  assert.equal(flagText({ kind: "block", flag: "manual" }), "", "a flag on the wrong kind is not shown (classify ignores it too)");
  assert.equal(flagText({ kind: "allow", flag: null }), "");

  assert.deepEqual(patternWords("Google Classroom|- Classroom"), ["Google Classroom", "- Classroom"]);
  assert.deepEqual(patternWords(" a | | B "), ["a", "B"], "trimmed, empty dropped, case kept");
  assert.deepEqual(patternWords("||"), []);
  assert.equal(keywordPattern("Econ, macro | Paper 1\nmacro"), "Econ|macro|Paper 1", "commas, bars and lines split; a repeat in any case dropped");
  assert.equal(keywordPattern(" , | "), "");
  assert.equal(keywordText("Econ|macro|Paper 1"), "Econ, macro, Paper 1");
  assert.equal(keywordPattern(keywordText("Econ|macro")), "Econ|macro", "edit text goes back to the same pattern");
  // Every keyword pattern matches what its words match (classify's alternatives see the same words, lowercased).
  for (const text of ["HSK, Mandarin", "a|b,c", "  Paper 2  "]) {
    assert.deepEqual(alternatives(keywordPattern(text)), patternWords(keywordPattern(text)).map((w) => w.toLowerCase()));
  }

  const rule = (id: string, kind: Rule["kind"], sort: number, more: Partial<Rule> = {}): Rule => ({
    id,
    kind,
    matchOn: "title",
    pattern: id,
    label: id.toUpperCase(),
    subjectId: null,
    enabled: true,
    flag: null,
    sort,
    ...more,
  });
  const rules = [rule("a1", "allow", 0), rule("b1", "block", 1), rule("a2", "allow", 2), rule("m1", "map", 3), rule("a3", "allow", 4), rule("b2", "block", 5)];
  assert.deepEqual(rulesOf(rules, "allow").map((r) => r.id), ["a1", "a2", "a3"]);
  assert.deepEqual(rulesOf([...rules].reverse(), "block").map((r) => r.id), ["b1", "b2"], "rule order, whatever order they come in");
  assert.deepEqual(withKindOrder(rules, "allow", ["a3", "a1", "a2"]), ["a3", "b1", "a1", "m1", "a2", "b2"], "the kind's places stay; others never move");
  assert.equal(withKindOrder(rules, "allow", ["a1", "a2"]), undefined, "not the whole kind");
  assert.equal(withKindOrder(rules, "allow", ["a1", "a1", "a2"]), undefined, "a repeat");
  assert.equal(withKindOrder(rules, "allow", ["a1", "a2", "b1"]), undefined, "another kind's rule");
  assert.deepEqual(stepRule(rules, "a2", -1), ["a2", "b1", "a1", "m1", "a3", "b2"]);
  assert.deepEqual(stepRule(rules, "a2", 1), ["a1", "b1", "a3", "m1", "a2", "b2"]);
  assert.equal(stepRule(rules, "a1", -1), undefined, "top of its kind");
  assert.equal(stepRule(rules, "b2", 1), undefined, "bottom of its kind");
  assert.equal(stepRule(rules, "zz", 1), undefined);
  assert.deepEqual(stepRule(rules, "b1", 1), ["a1", "b2", "a2", "m1", "a3", "b1"]);
  assert.deepEqual(dropRule(rules, "a1", 2), ["a2", "b1", "a3", "m1", "a1", "b2"], "dropped after the rest of its kind");
  assert.equal(dropRule(rules, "a1", 0), undefined, "let go where it was");
  // A step and a step back give the order it had.
  const once = stepRule(rules, "a3", -1) as string[];
  const back = stepRule(once.map((id, i) => ({ ...(rules.find((r) => r.id === id) as Rule), sort: i })), "a3", 1);
  assert.deepEqual(back, rules.map((r) => r.id));
  ok("rules: match and flag words, chips, keyword text, kind order, Alt+Arrow and drops");
}

// ---- 13. Try a title (P5) ----
{
  const econ = subject("Econ");
  const old = subject("Latin", { archived: true });
  const rules: Rule[] = [
    { id: "r1", kind: "allow", matchOn: "title", pattern: "- Google Docs", label: "Google Docs", subjectId: null, enabled: true, flag: null, sort: 0 },
    { id: "r2", kind: "allow", matchOn: "title", pattern: "- Google Search", label: "Google Search", subjectId: null, enabled: true, flag: "manual", sort: 1 },
    { id: "r3", kind: "block", matchOn: "title", pattern: "- YouTube", label: "YouTube", subjectId: null, enabled: true, flag: "mapped", sort: 2 },
    { id: "r4", kind: "block", matchOn: "app", pattern: "discord", label: "Discord", subjectId: null, enabled: true, flag: null, sort: 3 },
    { id: "r5", kind: "map", matchOn: "title", pattern: "Econ|macro", label: "Econ", subjectId: econ.id, enabled: true, flag: null, sort: 4 },
    { id: "r6", kind: "map", matchOn: "title", pattern: "Cicero", label: "Latin", subjectId: old.id, enabled: true, flag: null, sort: 5 },
    { id: "r7", kind: "allow", matchOn: "title", pattern: "Notion", label: "Notion", subjectId: null, enabled: false, flag: null, sort: 6 },
  ];
  const subjects = [econ, old];
  assert.equal(tryText("   ", "title", rules, subjects, true), undefined, "blank text tries nothing");
  const docs = tryText("Essay - Google Docs", "title", rules, subjects, false);
  assert.equal(docs?.state, "study");
  assert.equal(docs?.verdict, "Study");
  assert.match(docs?.detail ?? "", /Google Docs/);
  assert.equal(tryText("cats - Google Search", "title", rules, subjects, true)?.state, "study", "Search counts in a session you start");
  assert.equal(tryText("cats - Google Search", "title", rules, subjects, false)?.state, "neutral", "and not otherwise (decision 43)");
  const yt = tryText("Funny cats - YouTube", "title", rules, subjects, true);
  assert.equal(yt?.state, "distract");
  assert.equal(yt?.verdict, "Distracting");
  assert.match(yt?.detail ?? "", /YouTube/);
  const ytEcon = tryText("Macro lecture 3 - YouTube", "title", rules, subjects, true);
  assert.equal(ytEcon?.state, "study", "YouTube counts when a subject's keywords match (spec 2.7)");
  assert.match(ytEcon?.detail ?? "", /Econ/);
  assert.equal(tryText("Discord.exe", "app", rules, subjects, true)?.state, "distract", "as an app name");
  assert.equal(tryText("Discord", "title", rules, subjects, true)?.state, "neutral", "an app rule never reads a title");
  assert.equal(tryText("Cicero - YouTube", "title", rules, subjects, true)?.state, "distract", "an archived subject's keywords are not in force");
  assert.equal(tryText("My Notion page", "title", rules, subjects, true)?.state, "neutral", "a rule turned off is passed over");
  const sorted = tryText("econ notes", "title", rules, subjects, false);
  assert.equal(sorted?.state, "neutral");
  assert.match(sorted?.detail ?? "", /Sorted to Econ/);
  for (const t of [docs, yt, ytEcon, sorted]) assert.ok(t && !/\u2014/.test(t.detail + t.verdict), "no em dashes");
  ok("tryText: the pure classify on typed text, archived keywords left out, manual-only rules");
}

// ---- 14. The idle limit (P5) ----
{
  assert.equal(idleText(30), "30 s");
  assert.equal(idleText(120), "2 min");
  assert.equal(idleText(150), "2 min 30 s");
  assert.equal(idleField(120), "2:00");
  assert.equal(idleField(1800), "30:00");
  assert.equal(idleField(45), "0:45");
  assert.deepEqual(parseIdle("2:30"), { seconds: 150 });
  assert.deepEqual(parseIdle(" 5 "), { seconds: 300 });
  assert.deepEqual(parseIdle("45s"), { seconds: 45 });
  assert.deepEqual(parseIdle("45 sec"), { seconds: 45 });
  assert.deepEqual(parseIdle("3 min"), { seconds: 180 });
  assert.deepEqual(parseIdle("30:00"), { seconds: 1800 });
  assert.deepEqual(parseIdle("0:30"), { seconds: 30 });
  for (const bad of ["0:29", "30:01", "31", "", "abc", "2:75", "-1", "10s"]) assert.deepEqual(parseIdle(bad), { error: IDLE_TYPED_ERROR }, bad);
  assert.equal(stepIdle(120, 1), 150);
  assert.equal(stepIdle(120, -1), 90);
  assert.equal(stepIdle(30, -1), undefined, "at the bottom");
  assert.equal(stepIdle(1800, 1), undefined, "at the top");
  assert.equal(stepIdle(45, 1), 60, "an odd value steps to the next multiple");
  assert.equal(stepIdle(45, -1), 30);
  for (let s = IDLE_MIN_S; s <= IDLE_MAX_S; s += 15) {
    for (const d of [-1, 1] as const) {
      const next = stepIdle(s, d);
      if (next !== undefined) assert.equal(checkIdle(String(next)), next, "every stepper value is one the store takes");
    }
    assert.equal(parseIdle(idleField(s)).hasOwnProperty("seconds"), true, "the field's own text reads back");
  }
  assert.equal(IDLE_STEP_S, 30);
  ok("the idle limit: words, m:ss, typed values and 30 s steppers within 30 s to 30 min");
}

// ---- 15. The focus bar and the composer (P5) ----
{
  assert.equal(stateWord(null), null);
  assert.equal(stateWord("study"), "Focused");
  assert.equal(stateWord("neutral"), "Focused", "neutral time is focused in a session you start");
  assert.equal(stateWord("idle"), "Idle");
  assert.equal(stateWord("distract"), "Distracted");
  assert.deepEqual(barCells(0, 0, 0, 14), [14, 0, 0], "nothing known: all focused");
  assert.deepEqual(barCells(600, 0, 0, 14), [14, 0, 0]);
  assert.deepEqual(barCells(700, 350, 350, 14), [7, 4, 3], "largest remainder; a tie goes to the earlier part");
  for (const [f, i, d] of [
    [700, 350, 350],
    [3000, 10, 5],
    [1, 1, 1],
    [0, 600, 0],
    [2995, 600, 205],
  ]) {
    const cells = barCells(f, i, d, 14);
    assert.equal(cells[0] + cells[1] + cells[2], 14, "always the bar's width");
    [f, i, d].forEach((v, k) => assert.equal(cells[k] > 0, v > 0, "a part shows exactly when it is there"));
  }
  assert.deepEqual(barCells(2800, 140, 60, 14), [12, 1, 1], "a sliver still gets its cell");
  assert.deepEqual(barCells(500, 500, 0, 4), [2, 2, 0]);
  assert.equal(barLegend(2995, 600, 205), "49 min focused \u00b7 10 idle \u00b7 3 distracted");
  assert.equal(barAside(600, 205), "10m idle \u00b7 3m distracted");
  assert.equal(trackedSeconds(300, 1000, 4000, true), 303, "runs on while focused");
  assert.equal(trackedSeconds(300, 1000, 60_000, true), 300 + SAMPLE_CAP_S, "never past one sample's worth");
  assert.equal(trackedSeconds(300, 1000, 60_000, false), 300, "stands still idle or distracted");
  assert.equal(trackedSeconds(300, 5000, 1000, true), 300, "a clock behind never runs it back");
  assert.equal(trackingText("Econ", 754), "Tracking Econ  12 min");
  assert.equal(trackingText(undefined, 59), "Tracking Unsorted  0 min");
  // P2's clock timer, with P5's idle and distracted time in the wall time.
  assert.equal(liveSeconds({ startedAt: 0, focusedS: 120, idleS: 60, distractedS: 30 }, 230_000), 140, "from where all three reached");
  ok("the focus bar: state words, cells in proportion, the legend, the timer between samples, the tracking line");
}

// ---- 16. The Review inbox (P5) ----
{
  assert.equal(inboxBadge(0), "");
  assert.equal(inboxBadge(3), "3");
  assert.equal(inboxBadge(10), "9+");
  const day = new Date(2026, 11, 21, 14, 5).getTime();
  assert.equal(timeText(day), "14:05");
  assert.equal(timeText(new Date(2026, 11, 21, 9, 0).getTime()), "09:00");
  const s = { startedAt: day, endedAt: day + 65 * MIN, focusedS: 50 * 60 };
  assert.equal(inboxWhen(s, day + 70 * MIN), "Today 14:05 to 15:10");
  assert.equal(inboxWhen(s, new Date(2026, 11, 22, 9, 0).getTime()), "Yesterday 14:05 to 15:10");
  assert.equal(inboxWhen(s, new Date(2026, 11, 24, 9, 0).getTime()), "Mon 21 Dec 14:05 to 15:10");
  assert.equal(minText(599), "9 min");
  assert.equal(minText(3000), "50 min");
  const r = splitRange(s);
  assert.ok(r);
  assert.equal(r?.min, day + MIN, "strictly after the start");
  assert.equal(r?.max, day + 64 * MIN, "strictly before the end");
  assert.equal(splitRange({ startedAt: day + 10_000, endedAt: day + 50_000 }), undefined, "no whole minute inside");
  const odd = { startedAt: day + 10_000, endedAt: day + 3 * MIN + 20_000 };
  assert.deepEqual(splitRange(odd), { min: day + MIN, max: day + 3 * MIN, step: MIN }, "whole minutes strictly inside");
  const mid = splitMiddle(s) as number;
  assert.ok(mid > s.startedAt && mid < s.endedAt && mid % MIN === 0);
  const half = splitPreview(s, day + 26 * MIN);
  assert.deepEqual(half, { first: 20, second: 30, kept: [true, true] }, "focused time shared by wall time");
  const early = splitPreview(s, day + 5 * MIN);
  assert.equal(early.kept[0], false, "a part under 10 minutes is discarded");
  assert.equal(early.first + early.second <= 50 && early.first + early.second >= 49, true, "the parts add up to the whole, give or take a minute");
  assert.equal(splitText(half), "Before: about 20 min. After: about 30 min.");
  assert.equal(splitText(early), `Before: about ${early.first} min, discarded. After: about ${early.second} min.`);
  ok("the inbox: badge, times, whole minutes, the split range and its preview");
}

// ---- 17. Onboarding's apps (P5) ----
{
  const seeded = JSON.parse(readFileSync(new URL("../assets/seeds.json", import.meta.url), "utf8")) as {
    allowlist: { label: string; match: "app" | "title"; pattern: string; flag?: "manual" | "mapped" }[];
    blocklist: { label: string; match: "app" | "title"; pattern: string; flag?: "manual" | "mapped" }[];
  };
  const rules: Rule[] = [...seeded.allowlist.map((e) => ({ ...e, kind: "allow" as const })), ...seeded.blocklist.map((e) => ({ ...e, kind: "block" as const }))].map(
    (e, i) => ({ id: `r${i}`, kind: e.kind, matchOn: e.match, pattern: e.pattern, label: e.label, subjectId: null, enabled: true, flag: e.flag ?? null, sort: i }),
  );
  // Every seed is a rule the store would take, and every flag shows in words.
  for (const r of rules) {
    cleanRule(r, new Set());
    if (r.flag) assert.notEqual(flagText(r), "");
  }
  const { allow, block } = appChoices([...rules, { ...rules[0], id: "m", kind: "map", subjectId: "s" }]);
  assert.deepEqual(
    allow.map((r) => r.label),
    seeded.allowlist.map((e) => e.label),
  );
  assert.deepEqual(
    block.map((r) => r.label),
    seeded.blocklist.map((e) => e.label),
  );
  const checked = new Map<string, boolean>([
    [allow[5].id, false],
    [block[0].id, true],
    [block[1].id, false],
  ]);
  assert.deepEqual(choiceChanges(rules, checked), [
    { id: allow[5].id, enabled: false },
    { id: block[1].id, enabled: false },
  ]);
  assert.deepEqual(choiceChanges(rules, new Map()), [], "Done with nothing changed changes nothing");
  ok("onboarding's apps: the seeds in file order as boxes, and only the boxes changed are sent");
}

// ---- P5 review fixes: the inbox row's aside, keyword words a subject already has, the trash's rule rows ----
{
  assert.equal(inboxAside({ idleS: 240, distractedS: 0 }), "4 min idle", "only the parts of a minute or more");
  assert.equal(inboxAside({ idleS: 59, distractedS: 120 }), "2 min distracted");
  assert.equal(inboxAside({ idleS: 60, distractedS: 61 }), "1 min idle, 1 min distracted");
  assert.equal(inboxAside({ idleS: 30, distractedS: 59 }), "");
  assert.equal(keywordPattern("econ, Paper 2", ["Econ", "macro", "Paper 1"]), "Paper 2", "a word the subject has, in any case, is left out");
  assert.equal(keywordPattern("ECON | macro", ["Econ", "macro"]), "", "nothing new: nothing to add");
  assert.deepEqual(trashText({ kind: "rules", name: "Economics", ruleKind: "map", pattern: "macro|micro" }), {
    kind: " rule",
    words: ": macro, micro",
    restore: "Restore Economics rule: macro, micro",
  });
  assert.deepEqual(trashText({ kind: "rules", name: "YouTube", ruleKind: "block", pattern: "- YouTube" }), { kind: " rule", words: "", restore: "Restore YouTube rule" });
  assert.equal(trashText({ kind: "subjects", name: "Economics" }).restore, "Restore subject Economics");
  assert.equal(trashText({ kind: "sections", name: "IB" }).restore, "Restore section IB");
  const a = trashText({ kind: "rules", name: "Economics", ruleKind: "map", pattern: "macro|micro" }).restore;
  const b = trashText({ kind: "rules", name: "Economics", ruleKind: "map", pattern: "solo" }).restore;
  assert.notEqual(a, b, "two keyword rules of one subject read apart");
  assert.equal(patternWords(" | ").length, 0, "a pattern of bars alone has no words (the rule form refuses it)");
  ok("inbox aside shows only minutes that are there; keyword rules skip words already there; trash rows and Restore names tell rules apart");
}

console.log("check:shell passed");
