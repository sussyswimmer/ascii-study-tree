// check:shell: the app shell's pure rules (src/ui/shell-rules.ts, decision 40). Pure, so it runs in Node with no browser. Finding a subject as you type,
// "Add <name>", what Start starts, the sidebar's lists, where a dragged row lands and the ids sent to store.reorder, Alt+Arrow moves, the hover intent
// (a crossing pointer leaves it shut, a resting one opens it, the grace before it closes, held open by a menu, input or drag), the timer and minutes as
// text, onboarding's draft rows, the starter templates in assets/templates.json, the daily goal's text, typed values, steppers and top line (P3), and the
// Collection's groups and counts, the notes for plants and animals, the unlock diff and the animal limit's steppers (P4), and the rules' words, chips and
// order, "Try a title", the idle limit, the focus bar, the inbox's times and split preview, and onboarding's app choices (P5), and the Stats panel's tabs, chart
// keys, dates, ticks, typed ranges, filters let go and tile rows (P6), and the rail's short names, the goal meter and the focus bar's fit.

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
  knownText,
  lastTickAt,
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
  fitCells,
  meterCells,
  shortName,
} from "../src/ui/shell-rules.ts";
import {
  bucketText,
  countText,
  dayWords,
  evenTiles,
  halfTyped,
  keepOffered,
  rangeAsk,
  savedText,
  spanText,
  STATS_RANGES,
  STATS_TABS,
  stepMark,
  stepTab,
  timeTicks,
  termOpened,
  termSettle,
  termTyped,
  typedDay,
} from "../src/ui/shell-rules.ts";
import type { StatsQuery } from "../src/state/stats-rules.ts";
import { statTiles, type Tile } from "../src/render/charts.ts";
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
  splitCut,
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
import { addDays, checkGoal, cleanName, DEFAULT_GOALS, GOAL_MAX } from "../src/state/garden-rules.ts";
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
  assert.equal(liveSeconds(0, startedAt, startedAt), 0);
  assert.equal(liveSeconds(0, startedAt, startedAt + 42_500), 42, "runs on by the clock between ticks");
  assert.equal(liveSeconds(120, startedAt + 120_000, startedAt + 150_000), 150, "from the last tick");
  assert.equal(liveSeconds(120, startedAt + 120_000, startedAt + 3_600_000), 120 + RUN_ON_S, "never more than a minute past it");
  assert.equal(liveSeconds(120, startedAt + 120_000, startedAt + 60_000), 120, "a clock behind the tick never runs it back");
  const plain = { startedAt, focusedS: 120, idleS: 60, distractedS: 30 };
  const reached = startedAt + 210_000;
  assert.equal(lastTickAt(plain, reached + 20_000), reached, "a reload mid-minute picks the timer up where it was");
  assert.equal(liveSeconds(120, lastTickAt(plain, reached + 20_000), reached + 20_000), 140);
  // An hour's sleep, in none of the three: the tick that shows the session is the one just seen.
  const woke = reached + 3_600_000;
  assert.equal(lastTickAt(plain, woke), woke, "after a sleep the time slept is not taken for time since the tick");
  assert.deepEqual([0, 1000, 45_000, 60_000, 600_000].map((on) => liveSeconds(120, lastTickAt(plain, woke), woke + on)), [120, 121, 165, 180, 180], "no jump, then it runs on");
  assert.equal(lastTickAt(plain, reached - 5000), reached - 5000, "a clock behind the session starts from now");
  ok("liveSeconds: the last tick plus the clock, at most a minute on, and no jump after a sleep");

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
  ok("the focus bar: state words, cells in proportion, the legend, the timer between samples, the tracking line");
}

// ---- 15b. Keywords a subject already has ----
{
  const rules = [{ pattern: "macro|micro", enabled: true }, { pattern: "Elasticity", enabled: false }];
  assert.equal(knownText("Macro", rules), "That word is already here.");
  assert.equal(knownText("macro, MICRO", rules), "Those words are already here.");
  assert.equal(knownText("elasticity", rules), "That word is already here. Turn its rule on to use it.");
  assert.equal(knownText("macro, elasticity", rules), "Those words are already here. Turn their rules on to use them all.");
  ok("words a subject already has: said in words, and that a rule is off");
}

// ---- 16. The Review inbox (P5) ----
{
  assert.equal(inboxBadge(0), "");
  assert.equal(inboxBadge(3), "3");
  assert.equal(inboxBadge(10), "9+");
  const day = new Date(2026, 11, 21, 14, 5).getTime();
  assert.equal(timeText(day), "14:05");
  assert.equal(timeText(new Date(2026, 11, 21, 9, 0).getTime()), "09:00");
  // Focused for the first 5 minutes, then for the last 45: 50 minutes, most of them late.
  const runs: [number, number][] = [[day, day + 5 * MIN], [day + 20 * MIN, day + 65 * MIN]];
  const s = { startedAt: day, endedAt: day + 65 * MIN, focusedS: 50 * 60, runs };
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
  assert.deepEqual(half, { first: 11, second: 39, kept: [true, true] }, "cut by the runs, as the store cuts them");
  assert.deepEqual(splitPreview(s, day + 20 * MIN), { first: 5, second: 45, kept: [false, true] }, "a third of the wall time, but only 5 minutes of focus: discarded, and said so");
  assert.deepEqual(splitPreview(s, day + 25 * MIN), { first: 10, second: 40, kept: [true, true] }, "ten minutes exactly are kept");
  assert.deepEqual(splitPreview(s, day + 25 * MIN - 1000).kept, [false, true], "a second less is not");
  assert.equal(splitText(half), "Before: 11 min. After: 39 min.");
  assert.equal(splitText(splitPreview(s, day + 20 * MIN)), "Before: 5 min, discarded. After: 45 min.");
  // Right after a split the first part is drawn once with the time it was cut at, which is now its own end: that time is brought back inside, not refused.
  const cut = day + 26 * MIN;
  const part = { ...s, endedAt: cut, focusedS: 11 * 60, runs: [runs[0], [day + 20 * MIN, cut]] as [number, number][] };
  assert.throws(() => splitPreview(part, cut), /inside the session/, "the store's own rule refuses the end");
  assert.equal(splitCut(part, cut), day + 25 * MIN, "the last minute inside");
  assert.deepEqual(splitPreview(part, splitCut(part, cut) as number), { first: 10, second: 1, kept: [true, false] });
  assert.equal(splitCut(s, cut), cut, "a time inside stays");
  assert.equal(splitCut(s, day - 5 * MIN), day + MIN);
  assert.equal(splitCut({ startedAt: day + 10_000, endedAt: day + 50_000 }, day + 30_000), undefined, "nothing to cut");
  for (const at of [day - MIN, day, day + 1, day + 65 * MIN, day + 90 * MIN]) splitPreview(s, splitCut(s, at) as number);
  ok("the inbox: badge, times, whole minutes, the split range, its preview, and a time a split left outside");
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

// ---- P6: the Stats panel ----
{
  assert.deepEqual(
    STATS_RANGES.map((r) => r.id),
    ["today", "7d", "30d", "term", "all", "custom"],
  );
  assert.equal(STATS_TABS.length, 9);
  assert.equal(new Set(STATS_TABS.map((t) => t.id)).size, 9);
  assert.equal(stepTab(0, 9, "ArrowRight"), 1);
  assert.equal(stepTab(8, 9, "ArrowRight"), 0, "goes round");
  assert.equal(stepTab(0, 9, "ArrowLeft"), 8);
  assert.equal(stepTab(4, 9, "Home"), 0);
  assert.equal(stepTab(4, 9, "End"), 8);
  for (const key of ["ArrowUp", "ArrowDown", "Enter", "a"]) assert.equal(stepTab(4, 9, key), undefined, `${key} is left alone`);
  ok("Stats tabs: nine, Left and Right go round, Home and End to the ends, other keys left alone");

  assert.equal(stepMark("row", undefined, 5, "ArrowRight"), 0, "nothing picked: from the start");
  assert.equal(stepMark("row", undefined, 5, "ArrowLeft"), 4, "or from the end");
  assert.equal(stepMark("row", 9, 5, "ArrowDown"), 0, "a pick past the end counts as none");
  assert.equal(stepMark("row", 4, 5, "ArrowRight"), 4, "stays at the edge");
  assert.equal(stepMark("row", 0, 5, "ArrowUp"), 0);
  assert.equal(stepMark("row", 2, 5, "ArrowDown"), 3);
  assert.equal(stepMark("weeks", 10, 30, "ArrowRight"), 17, "a calendar moves a week");
  assert.equal(stepMark("weeks", 10, 30, "ArrowDown"), 11);
  assert.equal(stepMark("weeks", 28, 30, "ArrowRight"), 28);
  assert.equal(stepMark("hours", 23, 168, "ArrowRight"), 23, "an hour stays in its weekday");
  assert.equal(stepMark("hours", 24, 168, "ArrowLeft"), 24);
  assert.equal(stepMark("hours", 23, 168, "ArrowDown"), 47);
  assert.equal(stepMark("hours", 5, 168, "ArrowUp"), 5);
  assert.equal(stepMark("hours", 5, 168, "End"), 167);
  assert.equal(stepMark("row", 1, 5, "Tab"), undefined);
  assert.equal(stepMark("row", undefined, 0, "Home"), undefined, "no marks: nothing to pick");
  ok("chart keys: a row, a calendar and the hour grid move as they are drawn, and stop at the edges");

  assert.equal(dayWords("2026-12-21"), "Mon 21 Dec 2026");
  assert.equal(spanText("2026-12-21", "2026-12-21"), "21 Dec 2026");
  assert.equal(spanText("2026-12-14", "2026-12-20"), "14 to 20 Dec 2026");
  assert.equal(spanText("2026-11-30", "2026-12-06"), "30 Nov to 6 Dec 2026");
  assert.equal(spanText("2026-12-28", "2027-01-03"), "28 Dec 2026 to 3 Jan 2027");
  assert.equal(spanText("2025-12-01", "2026-12-20"), "1 Dec 2025 to 20 Dec 2026", "the same month of two years");
  assert.equal(bucketText({ from: "2026-12-21", to: "2026-12-21" }, "day"), "Mon 21 Dec 2026");
  assert.equal(bucketText({ from: "2026-12-14", to: "2026-12-20" }, "week"), "14 to 20 Dec 2026");
  const days = (n: number, from: string) => Array.from({ length: n }, (_, i) => ({ from: addDays(from, i), to: addDays(from, i) }));
  const weeks = (n: number, from: string) => Array.from({ length: n }, (_, i) => ({ from: addDays(from, 7 * i), to: addDays(from, 7 * i + 6) }));
  const said = (ticks: (string | undefined)[]) => ticks.filter((t) => t !== undefined);
  assert.deepEqual(timeTicks(days(3, "2026-12-19"), "day"), ["Sat 19", "Sun 20", "Mon 21"]);
  assert.deepEqual(said(timeTicks(days(30, "2026-11-22"), "day")), ["23 Nov", "30 Nov", "7 Dec", "14 Dec", "21 Dec"]);
  assert.deepEqual(said(timeTicks(weeks(12, "2026-11-02"), "week")), ["Dec", "2027"], "a week in a new month names it, January by its year");
  assert.deepEqual(said(timeTicks([{ from: "2026-06-01", to: "2026-06-07" }], "week")), ["Jun"], "a week that opens a month");
  const quarters = said(timeTicks(weeks(80, "2025-01-06"), "week"));
  assert.ok(quarters.includes("Apr") && quarters.includes("2026") && !quarters.includes("May"), "past 60 weeks only the quarters");
  assert.ok(
    said(timeTicks(weeks(260, "2022-01-03"), "week")).every((t) => /^\d{4}$/.test(t ?? "")),
    "past 4 years only the years",
  );
  ok("dates in words: spans say each month and year once, ticks thin out from days to years");

  const today = "2026-12-21";
  assert.ok(typedDay("2026-09-01", today) && typedDay(today, today));
  for (const bad of ["", "0202-09-01", "2026-12-22", "2026-09", "soon"]) assert.ok(!typedDay(bad, today), `"${bad}" is not a day to save`);
  // The term's date is settled when it is typed, never key by key.
  const term = "2026-12-01";
  const typed = termTyped(termOpened(term));
  const settle = (value: string, partial = false) => {
    const { step, save } = termSettle(typed, value, term, today, partial);
    return [step, save];
  };
  assert.deepEqual(settle("2026-12-02"), ["save", "2026-12-02"]);
  assert.deepEqual(settle(today), ["save", today], "today is a day a term can start");
  assert.deepEqual(settle("2026-12-29"), ["refuse", undefined], "a day after today leaves the saved one alone");
  assert.deepEqual(settle(""), ["save", ""], "an emptied field clears it");
  assert.deepEqual(settle("", true), ["back", undefined], "half filled in");
  assert.deepEqual(settle("0202-09-01"), ["back", undefined], "a year half typed");
  assert.deepEqual(settle(term), ["back", undefined], "nothing changed");
  // The calendar saves each month passed on the way; a refused day at the end brings back the date from before, once.
  const passed = termSettle(termOpened("2026-10-29"), "2026-11-29", "2026-10-29", today, false);
  const refused = termSettle(passed.edit, "2026-12-29", "2026-11-29", today, false);
  assert.deepEqual([passed.save, refused.step, refused.save], ["2026-11-29", "refuse", "2026-10-29"]);
  assert.equal(termSettle(refused.edit, "2026-12-29", "2026-10-29", today, false).save, undefined);
  // What was picked, or typed and entered, before a refused typed date stands, however the edit began.
  assert.equal(termSettle(termTyped(passed.edit), "2026-12-29", "2026-11-29", today, false).save, undefined);
  for (const start of ["", term]) {
    const entered = termSettle(termTyped(termOpened(start)), "2026-12-05", start, today, false);
    assert.equal(entered.save, "2026-12-05");
    assert.equal(termSettle(termTyped(entered.edit), "2026-12-29", "2026-12-05", today, false).save, undefined);
  }
  const custom = (from?: string, to?: string): StatsQuery => ({ range: "custom", from, to });
  assert.ok(halfTyped(custom()) && halfTyped(custom("0020-10-01", today)) && halfTyped(custom("2026-10-01", "")));
  assert.ok(!halfTyped(custom("2026-10-01", today)));
  assert.ok(!halfTyped({ range: "7d" }), "only a custom range is typed");
  assert.equal(rangeAsk({ range: "term" }, today), "Pick the day your term started.");
  assert.equal(rangeAsk(custom("2026-10-01", ""), today), "Pick the first and the last day.");
  assert.equal(rangeAsk(custom("0002-10-01", "0001-10-01"), today), "Pick the first and the last day.", "a half typed year is not called out of order");
  assert.equal(rangeAsk(custom("2026-10-01", "2026-09-01"), today), "The first day is after the last. Swap them.");
  assert.equal(rangeAsk(custom("2027-01-01", "2027-02-01"), today), "That starts after today. Pick an earlier day.");
  ok("typed ranges: a half typed year is neither saved nor drawn, and the panel says what it needs");

  const offered = () => ({ sections: [{ id: "s1" }], subjects: [{ id: "a" }] });
  const kept: StatsQuery = { range: "7d", sectionId: "s1", subjectId: "a", source: "auto" };
  assert.equal(keepOffered(kept, offered), kept, "the same object while everything is offered");
  assert.deepEqual(keepOffered({ ...kept, subjectId: "gone" }, offered), { ...kept, subjectId: null });
  assert.deepEqual(keepOffered({ ...kept, sectionId: "gone" }, offered), { ...kept, sectionId: null });
  const open: StatsQuery = { range: "all" };
  assert.equal(keepOffered(open, offered), open);
  // "a" was moved from s1 to s2 with both picked: the section stays and the subject goes, and a query of the subject alone keeps it.
  const moved = (q: StatsQuery) => ({ sections: [{ id: "s1" }, { id: "s2" }], subjects: [{ id: "a", in: "s2" }, { id: "b", in: "s1" }].filter((x) => !q.sectionId || x.in === q.sectionId) });
  assert.deepEqual(keepOffered(kept, moved), { ...kept, subjectId: null }, "a subject outside the section picked is let go");
  assert.deepEqual(keepOffered({ ...kept, sectionId: null }, moved), { ...kept, sectionId: null });
  assert.deepEqual(keepOffered({ ...kept, sectionId: "gone" }, moved), { ...kept, sectionId: null }, "with the section gone the subject stays, wherever it is");
  assert.equal(savedText("tilth-export.json"), "Saved as tilth-export.json", "a browser gives only a name");
  assert.equal(savedText("C:\\Users\\me\\Downloads\\a.csv"), "Saved to C:\\Users\\me\\Downloads\\a.csv");
  assert.equal(savedText("/home/me/a.csv"), "Saved to /home/me/a.csv");
  assert.equal(countText(1, "session"), "1 session");
  assert.equal(countText(0, "session"), "0 sessions");
  assert.equal(countText(2, "species", "species"), "2 species");
  ok("filters let go of what is gone; where a file went and counts read right");

  const tiles: Tile[] = Array.from({ length: 6 }, (_, i) => ({ label: `Tile ${i}`, value: "12", note: "of session time" }));
  for (let cols = 36; cols <= 160; cols++) {
    const chart = evenTiles(cols, tiles);
    const across = chart.hits.filter((h) => h.row === 0).length;
    assert.ok(chart.cols <= cols, `${cols}: ${chart.cols} columns fit`);
    assert.equal(6 % across, 0, `${cols}: ${across} across leaves no short row`);
    assert.equal(chart.marks.length, 6);
  }
  // A 40 letter subject in a note: the tiles stay side by side and the readout has the note whole.
  const long = "A subject with a name of forty letters ok";
  for (const n of [4, 6]) {
    const noted = tiles.slice(0, n).map((t, i) => ({ ...t, value: "21h 40m", note: i === 0 ? `21 December 2026, ${long}` : "14 to 20 Dec 2026" }));
    for (let cols = 36; cols <= 160; cols++) {
      const chart = evenTiles(cols, noted);
      const across = chart.hits.filter((h) => h.row === 0).length;
      assert.ok(chart.cols <= cols);
      assert.equal(n % across, 0, `${n} tiles in ${cols}: ${across} across`);
      if (statTiles({ cols, tiles: noted }).hits.filter((h) => h.row === 0).length >= 2) assert.ok(across >= 2, `${n} tiles in ${cols} columns are not one narrow column`);
      assert.ok(chart.marks[0].includes(long), "the readout has the whole name");
    }
  }
  ok("stat tiles stand in even rows at every width from 36 to 160 columns, a long note or not");
}

{
  const names: [string, string][] = [
    ["Economics", "EC"],
    ["Math AA", "MA"],
    ["Theory of Knowledge", "TK"],
    ["日本語の勉強", "日"],
    ["Math 2", "M2"],
    ["économie", "ÉC"],
    ["!!!", "!"],
  ];
  for (const [name, short] of names) assert.equal(shortName(name), short, name);
  ok("a subject's short name on the rail: first and last words, two letters of one word, one in a script without case");

  const day = (focusedS: number, goalS = 7200, streakDay = false) => ({ focusedS, goalS, streakDay });
  assert.deepEqual([0, 60, 3600, 7100, 7200].map((s) => meterCells(day(s), 5)), [0, 1, 2, 4, 5], "one cell at the first counted minute, all only once met");
  assert.equal(meterCells(day(600, 0), 5), 0, "a rest day has nothing to fill");
  assert.equal(meterCells(day(600, 7200, true), 5), 5, "a day already met stays full");
  assert.equal(meterCells(day(600), 0), 0);
  ok("the day's goal meter");

  assert.deepEqual([0, 270, 132, 96, 79.2, 54, 30].map((room) => fitCells(room, 6.6, 8, 20)), [20, 20, 20, 14, 12, 8, 8]);
  assert.equal(fitCells(100, 0, 8, 20), 20, "an unmeasured cell gives the most");
  assert.deepEqual(barCells(4200, 720, 660, 8), [6, 1, 1], "the smallest bar keeps its idle and distracted cells");
  ok("the focus bar has the cells its room holds, 8 to 20");
}

// ---- P7: the mini widget (src/widget/widget-rules.ts) ----
{
  const W = await import("../src/widget/widget-rules.ts");
  const { treeShape } = await import("../src/render/tree.ts");
  type Garden = import("../src/state/types.ts").Garden;
  type Session = import("../src/state/types.ts").Session;
  const NOW = Date.UTC(2026, 11, 23, 15, 0, 0);
  const econ = subject("Economics", { color: "#D9604C", points: 400, lastStudiedAt: NOW - 3 * 3600_000 });
  const phys = subject("Physics", { color: "#4C7BD9", points: 900, lastStudiedAt: NOW - 3600_000 });
  const old = subject("Latin", { archived: true, points: 50, lastStudiedAt: NOW - 60_000 });
  const fresh = subject("History");
  const garden = (more: Partial<Garden> = {}): Garden => ({
    seed: 7,
    totalPoints: 1350,
    sections: [],
    subjects: [econ, phys, old, fresh],
    openSession: null,
    settings: {},
    today: { date: "2026-12-23", focusedS: 72 * 60, goalS: 7200, streakDay: false },
    streak: { current: 6, best: 9, freezeLeft: 1 },
    goals: [120, 120, 120, 120, 120, 60, 60],
    plants: [],
    unlocks: [],
    animalsMax: 3,
    inboxCount: 0,
    tracker: { on: true, available: true },
    ...more,
  });
  const session = (more: Partial<Session> = {}): Session => ({ id: "x1", subjectId: econ.id, startedAt: NOW, focusedS: 0, points: 0, source: "manual", idleS: 0, distractedS: 0, state: null, ...more });

  // Whose growth the picture shows.
  assert.equal(W.watched(garden())?.id, phys.id, "at rest: the live subject studied last, never an archived one");
  assert.equal(W.watched(garden({ openSession: session() }))?.id, econ.id, "in a session: its subject");
  assert.equal(W.watched(garden({ openSession: session({ subjectId: fresh.id }) }))?.id, fresh.id, "a subject never studied before is watched from its first second");
  assert.equal(W.watched(garden({ openSession: session({ source: "auto", subjectId: null }) }))?.id, phys.id, "an unsorted tracked session leaves the one studied last");
  assert.equal(W.watched(garden({ subjects: [fresh] })), undefined, "nothing studied yet: none");
  ok("the widget watches the subject being studied, else the one studied last");

  // What it says.
  const rest = W.faceOf(garden(), 0);
  assert.deepEqual(
    [rest.mode, rest.name, rest.color, rest.time, rest.aside, rest.button, rest.spoken, rest.picture],
    ["rest", "Physics", phys.color, "1:12", "of 2:00 today", "Start", "1h 12m of 2h 00m today", "The tree's newest growth in Physics"],
  );
  assert.deepEqual(rest.bar, { kind: "goal", cells: [21, 15], label: "" }, "the day's meter, 36 cells");
  const met = W.faceOf(garden({ today: { date: "2026-12-23", focusedS: 7300, goalS: 7200, streakDay: true } }), 0);
  assert.deepEqual([met.time, met.aside, met.bar.cells, met.spoken], ["2:01", "Goal met", [36, 0], "2h 01m today. Goal met."]);
  const off = W.faceOf(garden({ today: { date: "2026-12-26", focusedS: 45 * 60, goalS: 0, streakDay: false } }), 0);
  assert.deepEqual([off.time, off.aside, off.bar.cells, off.spoken], ["0:45", "today", [0, 36], "45m today. Rest day."]);
  const long = W.faceOf(garden({ today: { date: "2026-12-23", focusedS: 10 * 3600, goalS: 12 * 3600, streakDay: false } }), 0);
  assert.deepEqual([long.time, long.aside], ["10:00", "of 12:00"], "a line too long for the widget drops its last word");
  assert.equal(W.faceOf(garden({ subjects: [] }), 0).name, W.EMPTY_TEXT);
  assert.equal(W.faceOf(garden({ subjects: [old] }), 0).name, W.EMPTY_TEXT, "only archived subjects: none to start");
  assert.equal(W.faceOf(garden({ subjects: [fresh] }), 0).name, W.UNSTUDIED_TEXT);
  assert.equal(W.faceOf(garden({ subjects: [fresh] }), 0).picture, "The tree");
  ok("the widget at rest: the subject studied last, today against its goal, a met goal, a rest day, an empty garden");

  const early = W.faceOf(garden({ openSession: session({ focusedS: 120 }), tracker: { on: false, available: false } }), 125);
  assert.deepEqual(
    [early.mode, early.name, early.time, early.aside, early.held, early.button, early.spoken],
    ["session", "Economics", "2:05", "Counts from 10:00", false, "Stop", "Time focused, 2 min. Counts from 10:00."],
  );
  assert.equal(early.small, true, "the first ten minutes' note is the one set a size smaller");
  assert.deepEqual(early.bar, { kind: "focus", cells: [36, 0, 0], label: "2 min focused \u00b7 0 idle \u00b7 0 distracted" });
  const counted = W.faceOf(garden({ openSession: session({ focusedS: 4200, idleS: 720, distractedS: 660, state: "study" }) }), 4200);
  assert.deepEqual([counted.time, counted.aside, counted.held, counted.bar.cells], ["1:10:00", "", false, [27, 5, 4]]);
  const idle = W.faceOf(garden({ openSession: session({ focusedS: 840, idleS: 300, state: "idle" }) }), 840);
  assert.deepEqual([idle.time, idle.aside, idle.held, idle.spoken], ["14:00", "Idle", true, "Time focused, 14 min. Idle."]);
  const away = W.faceOf(garden({ openSession: session({ focusedS: 840, distractedS: 300, state: "distract" }) }), 840);
  assert.deepEqual([away.aside, away.held], ["Distracted", true]);
  const clocked = W.faceOf(garden({ openSession: session({ focusedS: 840, state: "idle" }), tracker: { on: false, available: true } }), 840);
  assert.deepEqual([clocked.aside, clocked.held], ["", false], "with the tracker off the clock drives the session, whatever a last sample said");
  assert.equal(W.faceOf(garden({ openSession: session({ subjectId: "gone" }) }), 0).name, "Your subject", "a session whose subject cannot be found still shows");
  const auto = W.faceOf(garden({ openSession: session({ source: "auto", subjectId: null, focusedS: 17 * 60 + 40 }) }), 17 * 60 + 40);
  assert.deepEqual([auto.mode, auto.name, auto.color, auto.time, auto.aside, auto.button, auto.spoken], ["tracking", "Unsorted", undefined, "17 min", "tracked", "Start", "17 min tracked"]);
  assert.equal(W.faceOf(garden({ openSession: session({ source: "auto", subjectId: phys.id }) }), 0).name, "Physics");
  const shut = W.faceOf(undefined, 0);
  assert.deepEqual([shut.mode, shut.name, shut.time, shut.button], ["shut", "The garden is not open.", "", "Open garden"]);
  ok("the widget in a session you start, one the tracker noticed, and with the garden shut");

  // The figure and its words fit the line beside the button: 150 px, at 10.2 px a figure and 6.6 px a letter (6 px in the smaller note) with 6 px between.
  const fits = (f: { time: string; aside: string; small: boolean }): boolean => f.time.length * 10.2 + (f.aside ? 6 + f.aside.length * (f.small ? 6 : 6.6) : 0) <= 150;
  for (const [done, goal] of [[0, 120], [72, 120], [599, 600], [600, 720], [1439, 1440], [1439, 5]]) {
    const f = W.faceOf(garden({ today: { date: "2026-12-23", focusedS: done * 60, goalS: goal * 60, streakDay: false } }), 0);
    assert.ok(fits(f), `${f.time} ${f.aside}`);
  }
  for (const s of [0, 599, 600, 35_999]) {
    for (const state of ["study", "idle", "distract"] as const) {
      const f = W.faceOf(garden({ openSession: session({ focusedS: s, state }) }), s);
      assert.ok(fits(f), `${s} ${state}`);
      assert.equal(f.small, state === "study" && s < 600, "only the first ten minutes' note is set smaller");
    }
  }
  ok("the widget's time line fits beside its button, up to a ten-hour session and a full day's goal");

  // When the picture moves.
  assert.equal(W.swaying(garden(), false), false, "no session: still");
  assert.equal(W.swaying(undefined, false), false);
  assert.equal(W.swaying(garden({ openSession: session({ state: "study" }) }), false), true);
  assert.equal(W.swaying(garden({ openSession: session({ state: "neutral" }) }), false), true);
  assert.equal(W.swaying(garden({ openSession: session({ state: null }) }), false), true, "before the first sample the session counts as it runs");
  assert.equal(W.swaying(garden({ openSession: session({ state: "idle" }) }), false), false);
  assert.equal(W.swaying(garden({ openSession: session({ state: "distract" }) }), false), false);
  assert.equal(W.swaying(garden({ openSession: session({ state: "idle" }), tracker: { on: false, available: true } }), false), true, "the clock drives it");
  assert.equal(W.swaying(garden({ openSession: session({ source: "auto", state: "study" }) }), false), true);
  assert.equal(W.swaying(garden({ openSession: session({ state: "study" }) }), true), false, "motion paused: never");
  ok("the widget's leaves sway only while study is going on, and never with motion paused");

  assert.deepEqual([W.frameWait(-Infinity, 5000), W.frameWait(1000, 1000), W.frameWait(1000, 1040), W.frameWait(1000, 1100), W.frameWait(1000, 9000), W.frameWait(1000, 900)], [0, 100, 60, 0, 0, 100]);
  {
    // Frames asked for as fast as a 60 Hz display allows, for a minute: none follows another by under a tenth of a second.
    let last = -Infinity, drawn = 0;
    for (let t = 0; t < 60_000; t += 1000 / 60) {
      if (W.frameWait(last, t) > 0) continue;
      assert.ok(t - last >= W.FRAME_MS);
      last = t;
      drawn++;
    }
    assert.ok(drawn <= 600 && drawn >= 500, `${drawn} frames in a minute`);
  }
  ok("the widget draws 10 frames a second at most");

  // Where it looks.
  const A = 240 / 144;
  const grown = (points: number[], seed = 7) => treeShape({ seed, subjects: points.map((p, i) => ({ key: `k${i}`, points: p, leaf: 1 })), total: points.reduce((a, b) => a + b, 0) });
  const near = (a: readonly number[], b: readonly number[], eps: number): boolean => a.every((v, k) => Math.abs(v - b[k]) <= eps);
  {
    const shape = grown([900, 400, 0]);
    const bough = shape.limbs.find((l) => l.subject === 0 && l.depth === 0);
    assert.ok(bough && bough.len > 2 * W.TIP_BACK);
    const tip = bough.nodes[bough.nodes.length - 1].p;
    const focus = W.focusOf(shape, 0, 3);
    const back = Math.hypot(focus[0] - tip[0], focus[1] - tip[1], focus[2] - tip[2]);
    assert.ok(back <= W.TIP_BACK + 1e-9 && back > W.TIP_BACK * 0.8, `the place is a little back from the tip, along the branch (${back})`);
    // A subject with no branch yet: on the trunk, where its branch will leave. No subject: the trunk's tip.
    const bare = W.focusOf(shape, 2, 3);
    assert.ok(Math.abs(bare[0]) < 0.6 && Math.abs(bare[2]) < 0.6 && bare[1] > 0 && bare[1] < shape.height, "a subject with no points: on the trunk");
    const top = shape.trunk[shape.trunk.length - 1].p;
    assert.ok(near(W.focusOf(shape, undefined, 3), top, 0) && near(W.focusOf(shape, 9, 3), top, 0), "no subject: the trunk's tip");
    // A short branch: its middle, so the first minutes do not start beyond it.
    const young = grown([12]);
    const twig = young.limbs.find((l) => l.subject === 0 && l.depth === 0);
    assert.ok(twig && twig.len < 2 * W.TIP_BACK);
    const mid = W.focusOf(young, 0, 1);
    const a = twig.nodes[0].p, b = twig.nodes[twig.nodes.length - 1].p;
    assert.ok(Math.hypot(mid[0] - a[0], mid[1] - a[1], mid[2] - a[2]) <= twig.len / 2 + 1e-9 && Math.hypot(mid[0] - b[0], mid[1] - b[1], mid[2] - b[2]) <= twig.len / 2 + 1e-9);
  }
  ok("the widget looks a little back from the tip of the subject's branch, or at the trunk when it has none");

  {
    // A young tree shows whole and in the middle; a grown one fills the most the picture shows and the frame stays on the tree.
    const sprout = grown([0]);
    const first = W.frameOf(sprout, W.focusOf(sprout, 0, 1), A);
    assert.ok(first.tall >= W.VIEW_MIN && first.tall < 2.2 && Math.abs(first.at[0]) < 0.05, `a new garden's sprout fills the picture (${first.tall})`);
    assert.ok(first.at[1] + first.tall / 2 >= sprout.top + W.TOP_ROOM - 1e-9 && first.at[1] - first.tall / 2 <= 0, "from the ground to over its tuft");
    for (const points of [[30], [150], [150, 60, 20], [2000, 900, 400], [9000, 6000, 3000, 1200, 40]]) {
      const shape = grown(points);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity;
      for (const n of [...shape.trunk, ...shape.limbs.flatMap((l) => l.nodes)]) {
        x0 = Math.min(x0, n.p[0]);
        x1 = Math.max(x1, n.p[0]);
        y0 = Math.min(y0, n.p[1]);
      }
      for (let k = 0; k < points.length; k++) {
        const focus = W.focusOf(shape, k, points.length);
        const f = W.frameOf(shape, focus, A);
        const halfW = (f.tall * A) / 2, halfH = f.tall / 2;
        assert.ok(f.tall >= W.VIEW_MIN && f.tall <= W.VIEW_MAX);
        const whole = shape.top + W.TOP_ROOM - (y0 - W.FOOT_ROOM) <= f.tall + 1e-9 && x1 - x0 + 2 * W.LEAF_ROOM <= f.tall * A + 1e-9;
        if (whole) {
          assert.ok(f.at[1] + halfH >= shape.top + W.TOP_ROOM - 1e-9 && f.at[1] - halfH <= y0 - W.FOOT_ROOM + 1e-9, "a tree that fits shows from foot to top");
          assert.ok(f.at[0] - halfW <= x0 - W.LEAF_ROOM + 1e-9 && f.at[0] + halfW >= x1 + W.LEAF_ROOM - 1e-9, "and from side to side");
        } else {
          // The frame never reaches past the tree's top, nor under its foot.
          assert.ok(f.at[1] + halfH <= shape.top + W.TOP_ROOM + 1e-9 || f.tall > shape.top + W.TOP_ROOM - (y0 - W.FOOT_ROOM), `top ${points} ${k}`);
          assert.ok(f.at[1] - halfH >= y0 - W.FOOT_ROOM - 1e-9 || f.tall > shape.top + W.TOP_ROOM - (y0 - W.FOOT_ROOM), `foot ${points} ${k}`);
        }
        // The place it follows is in the picture, away from its edge, whenever the subject has a branch.
        if (points[k] > 0) assert.ok(Math.abs(focus[0] - f.at[0]) <= halfW - 0.5 && Math.abs(focus[1] - f.at[1]) <= halfH - 0.3, `the newest growth is in the picture (${points} ${k})`);
        assert.equal(f.at[2], focus[2]);
      }
    }
    assert.equal(W.frameOf(grown([9000, 6000]), [0, 5, 0], A).tall, W.VIEW_MAX);
  }
  ok("the widget's frame: a young tree whole, a grown one's newest growth inside the picture and the frame on the tree");

  {
    // A growing tree must not jump about in the frame: each point of study moves the frame by under a row of glyphs (12 rows), and after the first
    // hour by under a third of one (the most is a new limb's first length, a quarter of a row), whatever the other subjects hold. The 10 points
    // credited at once at minute 10 are the largest step there is, and the frame glides through it.
    const ROWS = 12;
    for (const seed of [1, 7, 987654321]) {
      for (const others of [[0, 0], [300, 900], [4000, 2500]]) {
        let before: ReturnType<typeof W.frameOf> | undefined;
        let worst = 0, late = 0;
        for (let pts = 0; pts <= 2400; pts++) {
          const shape = grown([pts, ...others], seed);
          const f = W.frameOf(shape, W.focusOf(shape, 0, 3), A);
          if (before) {
            const step = Math.max(Math.abs(f.at[0] - before.at[0]), Math.abs(f.at[1] - before.at[1]), Math.abs(f.tall - before.tall)) / (f.tall / ROWS);
            worst = Math.max(worst, step);
            if (pts > 60) late = Math.max(late, step);
          }
          before = f;
        }
        assert.ok(worst < 1, `seed ${seed}, others ${others}: one point moved the frame ${worst.toFixed(2)} rows`);
        assert.ok(late < 1 / 3, `seed ${seed}, others ${others}: after the first hour one point moved the frame ${late.toFixed(2)} rows`);
        const zero = grown([0, ...others], seed), ten = grown([10, ...others], seed);
        const f0 = W.frameOf(zero, W.focusOf(zero, 0, 3), A), f10 = W.frameOf(ten, W.focusOf(ten, 0, 3), A);
        const first = Math.max(Math.abs(f10.at[0] - f0.at[0]), Math.abs(f10.at[1] - f0.at[1]), Math.abs(f10.tall - f0.tall)) / (f10.tall / ROWS);
        assert.ok(first < 4, `seed ${seed}, others ${others}: the first 10 points moved the frame ${first.toFixed(2)} rows`);
      }
    }
  }
  ok("a growing tree does not jump in the widget's frame: under a row of glyphs a point, 2,400 points in 9 gardens");

  {
    // The glide: closes on its goal without passing it, at any frame length, and ends exactly on it.
    for (const ms of [16, 100, 250, 1000]) {
      const at: [number, number, number, number] = [0, 0, 0, 2], speed: [number, number, number, number] = [0, 0, 0, 0];
      const goal = [3, -2, 0.5, 4.2] as const;
      let arrived = false, time = 0, gap = Infinity;
      while (!arrived && time < 5000) {
        arrived = W.glideStep(at, speed, goal, ms);
        time += ms;
        const now = Math.hypot(at[0] - goal[0], at[1] - goal[1], at[2] - goal[2], at[3] - goal[3]);
        assert.ok(now <= gap + 1e-12, `the glide never moves away (${ms} ms frames)`);
        assert.ok(at[0] <= 3 + 1e-9 && at[1] >= -2 - 1e-9 && at[3] <= 4.2 + 1e-9, "nor past its goal");
        gap = now;
      }
      assert.ok(arrived && time <= 2000, `arrived in ${time} ms with ${ms} ms frames`);
      assert.deepEqual(at, [...goal]);
      assert.deepEqual(speed, [0, 0, 0, 0]);
    }
    const at: [number, number, number, number] = [1, 1, 1, 3], speed: [number, number, number, number] = [0, 0, 0, 0];
    assert.equal(W.glideStep(at, speed, [1, 1, 1, 3], 100), true, "already there");
    const moved: [number, number, number, number] = [0, 0, 0, 2];
    W.glideStep(moved, [0, 0, 0, 0], [3, 3, 3, 4], 0);
    assert.deepEqual(moved, [0, 0, 0, 2], "no time, no move");
  }
  ok("the widget's frame glides to a new place in under 2 s, never past it, at any frame length");

  {
    const subjects = [{ key: "a", points: 10, leaf: 1, color: "#D9604C" }, { key: "b", points: 0, leaf: 0.4, color: "#4C7BD9" }];
    const key = W.treeKey(7, 10, subjects);
    assert.equal(W.treeKey(7, 10, subjects.map((s) => ({ ...s }))), key, "the same tree, the same key");
    const others = [
      W.treeKey(8, 10, subjects),
      W.treeKey(7, 11, subjects),
      W.treeKey(7, 10, [{ ...subjects[0], points: 11 }, subjects[1]]),
      W.treeKey(7, 10, [{ ...subjects[0], color: "#000000" }, subjects[1]]),
      W.treeKey(7, 10, [subjects[0], { ...subjects[1], leaf: 0.7 }]),
      W.treeKey(7, 10, [subjects[1], subjects[0]]),
      W.treeKey(7, 10, [subjects[0]]),
    ];
    assert.equal(new Set([key, ...others]).size, others.length + 1, "seed, total, points, colour, leaves, order and count each change it");
  }
  ok("the widget rebuilds its tree only when the seed, the points, a colour, the leaves or the order changed");
}

// ---- P7: the mini widget, after review: what Start starts, who stands back, a read that fails, the composer's words ----
{
  const W = await import("../src/widget/widget-rules.ts");
  type Garden = import("../src/state/types.ts").Garden;
  type Session = import("../src/state/types.ts").Session;
  const NOW = Date.UTC(2026, 11, 23, 15, 0, 0);
  const econ = subject("Economics", { points: 40, lastStudiedAt: NOW - 3 * 3600_000 });
  const phys = subject("Physics", { points: 31, lastStudiedAt: NOW - 3600_000 });
  const chem = subject("Chemistry");
  const old = subject("Latin", { archived: true, points: 50, lastStudiedAt: NOW - 60_000 });
  const garden = (more: Partial<Garden> = {}): Garden => ({
    seed: 7,
    totalPoints: 121,
    sections: [],
    subjects: [econ, phys, chem, old],
    openSession: null,
    settings: {},
    today: { date: "2026-12-23", focusedS: 31 * 60, goalS: 7200, streakDay: false },
    streak: { current: 0, best: 0, freezeLeft: 1 },
    goals: [120, 120, 120, 120, 120, 60, 60],
    plants: [],
    unlocks: [],
    animalsMax: 3,
    inboxCount: 0,
    tracker: { on: true, available: true },
    ...more,
  });
  const session = (more: Partial<Session> = {}): Session => ({ id: "x1", subjectId: econ.id, startedAt: NOW, focusedS: 0, points: 0, source: "manual", idleS: 0, distractedS: 0, state: null, ...more });

  // Start starts the subject named over it, and nothing else. (Physics for 31 minutes, then 4 discarded minutes of Economics: the garden's contract
  // does not carry the short session, and the widget does not start what it cannot name.)
  const rest = W.faceOf(garden(), 0);
  assert.deepEqual([rest.name, rest.button, rest.start, rest.press], ["Physics", "Start", phys.id, "Start Physics"]);
  assert.equal(W.startOf(garden())?.id, phys.id);
  const tracked = W.faceOf(garden({ openSession: session({ source: "auto", subjectId: chem.id, focusedS: 660 }) }), 660);
  assert.deepEqual([tracked.name, tracked.button, tracked.start, tracked.press], ["Chemistry", "Start", chem.id, "Start Chemistry"], "a tracked session's Start starts its subject, not the one studied last");
  const unsorted = W.faceOf(garden({ openSession: session({ source: "auto", subjectId: null, focusedS: 660 }) }), 660);
  assert.deepEqual([unsorted.name, unsorted.button, unsorted.start, unsorted.press], ["Unsorted", "Start", null, "Start"], "no subject named: Start opens the composer");
  const shelved = W.faceOf(garden({ openSession: session({ source: "auto", subjectId: old.id }) }), 0);
  assert.deepEqual([shelved.name, shelved.start, shelved.press], ["Latin", null, "Start"], "an archived subject cannot start");
  const none = W.faceOf(garden({ subjects: [chem] }), 0);
  assert.deepEqual([none.name, none.start, none.press], [W.UNSTUDIED_TEXT, null, "Start"], "nothing studied yet: nothing is named, so nothing is started");
  assert.deepEqual([W.faceOf(garden({ subjects: [] }), 0).start, W.faceOf(undefined, 0).start, W.faceOf(undefined, 0).press], [null, null, "Open garden"]);
  const running = W.faceOf(garden({ openSession: session() }), 0);
  assert.deepEqual([running.button, running.start, running.press], ["Stop", null, "Stop"]);
  assert.equal(W.startOf(undefined), undefined);
  // Whatever the garden, a Start that starts a subject names that subject over it, and its full name says so.
  for (const g of [garden(), garden({ subjects: [phys, econ] }), garden({ openSession: session({ source: "auto", subjectId: econ.id }) }), garden({ openSession: session({ source: "auto", subjectId: null }) }), garden({ subjects: [old] })]) {
    const f = W.faceOf(g, 0);
    const starts = g.subjects.find((s) => s.id === f.start);
    if (f.start === null) assert.equal(f.press, f.button);
    else assert.deepEqual([starts?.name, starts?.archived, f.press], [f.name, false, `Start ${f.name}`]);
  }
  ok("the widget's Start starts the subject named over it, and opens the composer when none is named");

  // The picture's name does not promise a branch that is not there yet.
  assert.equal(W.faceOf(garden({ openSession: session({ subjectId: chem.id }) }), 0).picture, "The tree");
  assert.equal(W.faceOf(garden({ openSession: session({ subjectId: econ.id }) }), 0).picture, "The tree's newest growth in Economics");
  // The other branches stand back only from a branch that is there.
  assert.deepEqual([W.standsBack(0, 1, true), W.standsBack(1, 1, true), W.standsBack(2, 1, true)], [true, false, true]);
  assert.deepEqual([W.standsBack(0, 1, false), W.standsBack(1, 1, false), W.standsBack(0, -1, false), W.standsBack(0, -1, true)], [false, false, false, false]);
  ok("no branch stands back while the watched subject has none of its own");

  // A read that fails.
  assert.deepEqual(W.readFailed(W.SHUT_TEXT, 1), { shut: true, retryMs: null }, "a shut garden shows as shut at once; tilth://changed tells when it opens");
  const busy = "Another program is using the garden's file.";
  assert.deepEqual([1, 2, 3, 4, 5, 6, 40].map((n) => W.readFailed(busy, n).retryMs), [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  assert.deepEqual([1, 2, 3, 4].map((n) => W.readFailed(busy, n).shut), [false, false, true, true], "one failed read does not take the garden down; three in a row do");
  assert.equal(W.readFailed(busy, 0).retryMs, 2000);
  const unread = W.faceOf(undefined, 0, W.BAR_CELLS, W.UNREAD_TEXT);
  assert.deepEqual([unread.mode, unread.name, unread.button], ["shut", "Cannot read the garden.", "Open garden"]);
  ok("a read that fails is tried again after 2 s, doubling to 30 s, and keeps the garden last read until the third failure");

  // One state, one set of words: the first ten minutes read as the composer's do.
  assert.equal(W.EARLY_TEXT, "Counts from 10:00");
  assert.ok(readFileSync(new URL("../src/ui/composer.tsx", import.meta.url), "utf8").includes(`"${W.EARLY_TEXT}"`), "the composer says the same words");
  ok("the widget's first ten minutes say what the composer's say");
}

console.log("check:shell passed");
