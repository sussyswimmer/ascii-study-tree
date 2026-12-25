// check:shell: the app shell's pure rules (src/ui/shell-rules.ts, decision 40). Pure, so it runs in Node with no browser. Finding a subject as you type,
// "Add <name>", what Start starts, the sidebar's lists, where a dragged row lands and the ids sent to store.reorder, Alt+Arrow moves, the hover intent
// (a crossing pointer leaves it shut, a resting one opens it, the grace before it closes, held open by a menu, input or drag), the timer and minutes as
// text, onboarding's draft rows, the starter templates in assets/templates.json, the daily goal's text, typed values, steppers and top line (P3), and the
// Collection's groups and counts, the notes for plants, animals and decorations (P7b), the unlock diff and the animal limit's steppers (P4), and the rules' words, chips and
// order, "Try a title", the idle limit, the focus bar, the inbox's times and split preview, and onboarding's app choices (P5), and the Stats panel's tabs, chart
// keys, dates, ticks, typed ranges, filters let go and tile rows (P6), and the rail's short names, the goal meter and the focus bar's fit, and Settings'
// sections and index, a hotkey's recording, the composer's hotkey, quiet hours as typed, what an import says, and onboarding's steps (P7, settings-rules.ts);
// and after review a recording saved by a modifier's release, a hotkey row's trouble, an import's stages and the hotkey beside Stop; and a Mac's
// words, its window titles' step and row, a pinch, and which web view is a Mac's (P8, mac-rules.ts and webkit-rules.ts).
// And whether blocking can work as things stand, the one sentence that says why not, and when the composer says so too (blocking-rules.ts).

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
  startSubject,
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
  contrast,
  badgeInk,
  badgeContrast,
  BADGE_INKS,
  BADGE_LEAST,
  GROUND,
  stepPress,
  fitCells,
  meterCells,
  shortName,
} from "../src/ui/shell-rules.ts";
import {
  bucketText,
  countText,
  dayWords,
  decorGroupText,
  decorNote,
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
  newDecor,
  plantedText,
  plantNote,
  NOTE_MAX,
  NOTES_WAITING,
  queueAnimals,
  queueDecor,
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
  titleCaveat,
  TITLES_UNREAD,
  tryText,
  withKindOrder,
} from "../src/ui/shell-rules.ts";
import { alternatives, appKey, classify, patternMatches } from "../src/state/classify.ts";
import { devApps } from "../src/state/dev-apps.ts";
import { alsoMatched, alsoText, appMeant, BROWSER_NOTE, exactApp, findApps, lastWord, putWord, settleWords, slipsAllowed, slipsTo, swapWord, tryApp } from "../src/ui/app-rules.ts";
import { checkIdle, cleanRule, IDLE_MAX_S, IDLE_MIN_S, SAMPLE_CAP_S } from "../src/state/engine-rules.ts";
import { addDays, checkGoal, cleanName, DEFAULT_GOALS, GOAL_MAX } from "../src/state/garden-rules.ts";
import { ANIMAL_CATALOG, checkAnimalsMax, DECOR_CATALOG, type DecorCatalog, SPECIES_CATALOG } from "../src/state/plant-rules.ts";
import type { Rule, Section, Subject, Titles, Unlock } from "../src/state/types.ts";
import { PIGMENTS } from "../src/theme.ts";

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

  const [first, second] = [subject("A"), subject("B", { archived: true })];
  const starts = (startSubjectId: string | null) => startSubject({ subjects: [first, second], startSubjectId })?.name;
  assert.equal(starts(first.id), "A", "the one the store names");
  assert.equal(starts(second.id), undefined, "never an archived one");
  assert.equal(starts(null), undefined, "nothing studied: none, so the composer asks");
  assert.equal(starts("gone"), undefined);
  ok("Start with nothing typed starts the subject the store names");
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
  s = run(s, { type: "leave", t: 7 }, { type: "enter", t: 8, x: 50, y: 50 }, { type: "move", t: 9, x: 51, y: 50 }, { type: "time", t: 9000, held: false });
  assert.equal(s.phase, "closed", "after a close, a pointer still there does not open it again, though the browser says it came back");
  s = run(s, { type: "move", t: 9010, x: 50 + THROUGH_PX + 1, y: 50 });
  assert.equal(s.phase, "arming", "once it moves off that spot the hover works as before");
  s = run(CLOSED, { type: "open", t: 0 }, { type: "close", t: 6 }, { type: "enter", t: 7, x: 0, y: 0 });
  assert.equal(s.phase, "arming", "shut with the pointer elsewhere: nothing is held against it");
  s = run(CLOSED, { type: "enter", t: 0, x: 5, y: 5 }, { type: "close", t: 6 }, { type: "open", t: 7 }, { type: "close", t: 8 }, { type: "open", t: 9 });
  assert.equal(s.phase, "open", "the keyboard opens it whatever the pointer does");

  // A press on the rail is for its button: the sidebar does not slide in before the button comes up, or the click would be lost.
  s = run(CLOSED, { type: "enter", t: 0, x: 26, y: 180 }, { type: "press", t: 100 }, { type: "move", t: 110, x: 27, y: 180 });
  assert.equal(intentDue(s), undefined, "nothing is due while the button is down");
  s = run(s, { type: "time", t: 5000, held: false }, { type: "lift", t: 5001 }, { type: "move", t: 5002, x: 27, y: 181 }, { type: "time", t: 9000, held: false });
  assert.equal(s.phase, "closed", "nor after it came up, until the pointer moves on");
  assert.equal(run(s, { type: "move", t: 9010, x: 27, y: 181 + THROUGH_PX + 1 }).phase, "arming", "then the hover works as before");
  s = run(CLOSED, { type: "enter", t: 0, x: 2, y: 300 }, { type: "press", t: 20 }, { type: "open", t: 90 });
  assert.equal(s.phase, "open", "a pull to the right still opens it");
  assert.equal(run(s, { type: "lift", t: 95 }).phase, "open", "and letting go leaves it out");
  s = run(CLOSED, { type: "enter", t: 0, x: 2, y: 300 }, { type: "press", t: 20 }, { type: "leave", t: 40 }, { type: "lift", t: 60 }, { type: "enter", t: 90, x: 2, y: 300 });
  assert.equal(s.phase, "arming", "let go away from the rail: nothing is held against it");
  assert.equal(run(CLOSED, { type: "open", t: 0 }, { type: "press", t: 5 }).phase, "open", "a press on an open one changes nothing");
  assert.equal(run(CLOSED, { type: "lift", t: 5 }), CLOSED, "a press elsewhere, let go, is nothing to it");
  ok("hover intent: crossing stays shut, rest opens at 120 ms, 300 ms grace, held, release, open and close, never during a press");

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

  // In the shell a subject's colour is the one its leaves have in the garden, paled only when it would not stand 3:1 off the shell's ground.
  const hexOf = (css: string): string => `#${(css.match(/\d+/g) ?? []).map((v) => Number(v).toString(16).padStart(2, "0")).join("")}`;
  assert.equal(uiColor("#A63A2B"), "rgb(255 106 85)", "a pigment bright enough is kept as the garden shows it");
  for (const c of PIGMENTS) assert.ok(contrast(hexOf(uiColor(c)), GROUND) >= 4.5, `${c} stands ${contrast(hexOf(uiColor(c)), GROUND).toFixed(2)} off the ground`);
  for (const dark of ["#000000", "#0000ff", "#00007f", "#0010ff", "#3000ff", "#2b0057"]) {
    const hex = hexOf(uiColor(dark));
    assert.ok(contrast(hex, GROUND) >= 3, `${dark} is paled until it shows on the ground (${contrast(hex, GROUND).toFixed(2)})`);
    assert.ok(contrast(hex, GROUND) < 4, `${dark} is paled no further than it must be`);
  }
  let dimmest = 21;
  for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) dimmest = Math.min(dimmest, contrast(hexOf(uiColor(hexOf(`${r} ${g} ${b}`))), GROUND));
  assert.ok(dimmest >= 3, `the darkest colour of 5,832 still shows on the ground (${dimmest.toFixed(2)})`);
  assert.ok(Math.abs(contrast("#000000", "#ffffff") - 21) < 1e-9 && contrast("#777777", "#777777") === 1);
  ok("uiColor on the ground");

  // A subject's short name on its disc on the rail: every pigment, and any colour an import may bring, reads at 4.5:1 or more.
  assert.equal(BADGE_LEAST, 4.5);
  for (const c of PIGMENTS) {
    assert.equal(badgeInk(c), BADGE_INKS[0], `${c}: a pigment's disc takes the shell's own black`);
    assert.ok(badgeContrast(c, badgeInk(c)) >= BADGE_LEAST, `${c}: ${badgeContrast(c, badgeInk(c)).toFixed(2)}`);
  }
  let least = 21;
  for (let r = 0; r < 256; r += 15) {
    for (let g = 0; g < 256; g += 15) {
      for (let b = 0; b < 256; b += 15) {
        const c = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
        const ink = badgeInk(c);
        assert.ok((BADGE_INKS as readonly string[]).includes(ink), c);
        least = Math.min(least, badgeContrast(c, ink));
      }
    }
  }
  assert.ok(least >= BADGE_LEAST, `the worst colour of 5,832 still reads (${least.toFixed(2)})`);
  for (const bad of ["blue", "#12345"]) assert.ok(badgeContrast(bad, badgeInk(bad)) >= BADGE_LEAST, "an unreadable colour's grey disc reads too");
  ok("badgeInk: a short name stands 4.5:1 off its disc, whatever the colour");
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

// ---- 10b. Notes for decorations (P7b) ----
{
  const all = DECOR_CATALOG.decorations;
  assert.equal(decorNote(["bench"]), "New in the garden: a bench.");
  assert.equal(decorNote(["lantern-7"]), "New in the garden: a lantern.", "a later one of a name is told by the name alone");
  assert.equal(decorNote(["bench", "lantern"]), "New in the garden: a bench and a lantern.");
  assert.equal(decorNote(["fence", "lantern"]), "New in the garden: a lantern and a fence.", "in the order they are earned, whatever order the garden lists them in");
  assert.equal(decorNote(["lantern-2", "lantern-3"]), "New in the garden: 2 lanterns.", "two of one name by count");
  assert.equal(decorNote(["lantern", "lantern-2", "lantern-3"]), "New in the garden: 3 lanterns.");
  assert.equal(decorNote(["bench", "lantern", "fence", "pond"]), "New in the garden: 4 decorations.");
  assert.equal(decorNote(["beehive", "lantern-2", "lantern-3"]), "New in the garden: 3 decorations.", "two names among three");
  assert.equal(decorNote(["not-known"]), "New in the garden: a not known.", "an id the catalogue does not have still reads");
  const long: DecorCatalog = { version: 1, decorations: [{ id: "a", name: "Urn of ivy", hours: 1 }, { id: "b", name: "Weathervane post", hours: 2 }] };
  assert.equal(decorNote(["a", "b"], long), "New in the garden: 2 decorations.", "two by count when the names make it too long");
  assert.equal(decorNote(["a"], long), "New in the garden: an urn of ivy.");
  const notes = [
    decorNote(all.map((d) => d.id)),
    ...all.flatMap((d) => [decorNote([d.id]), ...all.filter((e) => e.id !== d.id).map((e) => decorNote([d.id, e.id]))]),
  ];
  for (const text of notes) {
    assert.match(text, /^New in the garden: [a-z0-9 ]+\.$/, "plain copy");
    assert.ok(text.length <= NOTE_MAX, `short: ${text}`);
  }

  const bench: Unlock = { kind: "decor", ref: "bench", at: 1 };
  const lantern: Unlock = { kind: "decor", ref: "lantern", at: 2 };
  const cat: Unlock = { kind: "animal", ref: "cat", at: 2 };
  assert.deepEqual(newDecor(undefined, [bench, lantern]), [], "the first read is not news");
  assert.deepEqual(newDecor([bench], [bench, cat, lantern]), ["lantern"], "an animal is not a decoration");
  assert.deepEqual(newAnimals([bench], [bench, cat, lantern]), ["cat"], "nor a decoration an animal");
  assert.deepEqual(newDecor([bench, lantern], [lantern, bench]), []);

  const texts = (x: readonly { text: string }[]): string[] => x.map((y) => y.text);
  const head = queueNote([], "Planted a clover.", 1);
  let q = queueDecor(head, ["lantern"], 2);
  q = queueAnimals(q, ["cat"], 3);
  q = queueDecor(q, ["fence"], 4);
  q = queueAnimals(q, ["owl"], 5);
  assert.deepEqual(texts(q), ["Planted a clover.", "New in the garden: a lantern and a fence.", "A cat and an owl have come to the garden."], "each kind joins its own waiting note, in its place");
  assert.deepEqual(q.map((x) => x.n), [1, 2, 3]);
  assert.deepEqual(queueDecor(q, [], 6), q, "nothing earned, nothing queued");
  assert.deepEqual(q[1]?.decor, ["lantern", "fence"]);
  assert.deepEqual(texts(queueDecor(queueDecor([], ["bench"], 1), ["lantern"], 2)), [decorNote(["bench"]), decorNote(["lantern"])], "a showing note is not changed under the reader");
  assert.deepEqual(texts(queueDecor(queueDecor([], ["lantern"], 1), ["lantern-2"], 2)), [decorNote(["lantern"]), decorNote(["lantern-2"])], "another lantern is news though its words are the same");
  assert.equal(queueDecor(queueDecor([], ["lantern"], 1), ["lantern"], 2).length, 1, "the same one is told once");

  // Its rank past the limit: after the goal's, with the animals', the older of the two first; a plant's stays.
  const plant = { first: true };
  const goalFirst = queueNote(queueNote(queueDecor(queueNote(head, "goal", 2), ["bench"], 3), "Planted a daisy.", 4, plant), "Planted a tulip.", 5, plant);
  assert.deepEqual(texts(goalFirst), ["Planted a clover.", "Planted a daisy.", "Planted a tulip.", decorNote(["bench"])], "a goal note goes before a decorations note");
  const older = (decorFirst: boolean): string[] => {
    const two = decorFirst ? queueAnimals(queueDecor(head, ["bench"], 2), ["cat"], 3) : queueDecor(queueAnimals(head, ["cat"], 2), ["bench"], 3);
    return texts(queueNote(queueNote(two, "Planted a daisy.", 4, plant), "Planted a tulip.", 5, plant)).slice(3);
  };
  assert.deepEqual(older(true), [animalNote("cat")]);
  assert.deepEqual(older(false), [decorNote(["bench"])]);

  // Its line in Stats.
  assert.equal(decorGroupText({ here: 0, total: 1, nextHours: 30 }), "at 30h");
  assert.equal(decorGroupText({ here: 1, total: 1, nextHours: null }), "here");
  assert.equal(decorGroupText({ here: 0, total: 16, nextHours: 50 }), "at 50h");
  assert.equal(decorGroupText({ here: 3, total: 16, nextHours: 130 }), "3 of 16, next at 130h");
  assert.equal(decorGroupText({ here: 16, total: 16, nextHours: null }), "all 16 here");
  ok("decorNote, newDecor, decorations in the note queue, and their line in Stats");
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
  // While no title can be read, no rule on titles matches anything: a verdict that names one says so, a neutral one sorted to a subject too. With no rule there is nothing to take back.
  for (const t of ["off", "lost"] as const) assert.deepEqual([docs, yt, ytEcon, sorted, tryText("My Notion page", "title", rules, subjects, true), undefined].map((x) => titleCaveat(x, t)), [TITLES_UNREAD, TITLES_UNREAD, TITLES_UNREAD, TITLES_UNREAD, "", ""]);
  assert.deepEqual([docs, yt, sorted].map((x) => titleCaveat(x, "on")), ["", "", ""]);
  assert.match(TITLES_UNREAD, /^macOS does not let Tilth read window titles.*match nothing for now\.$/);
  ok("tryText: the pure classify on typed text, archived keywords left out, manual-only rules");

  // The apps on this computer (app-rules.ts): found as they are typed, slips forgiven, and never "nothing happens".
  const [win, mac] = [devApps(false), devApps(true)];
  const names = (apps: typeof win, query: string): string[] => findApps(apps, query).map((a) => a.name);
  for (const apps of [win, mac]) {
    assert.deepEqual(findApps(apps, " "), apps, "nothing typed: all of them, as they came");
    for (const typed of ["googl ehcorme", "Google Chrome", "googlechrome", "google-chrome", "chrome", "chorme", "crome", "goolge chr", "GOOGLE C"]) assert.equal(names(apps, typed)[0], "Google Chrome", typed);
    for (const [typed, name] of [["discrod", "Discord"], ["dsicord", "Discord"], ["spotfiy", "Spotify"], ["whatsap", "WhatsApp"], ["visual studo", "Visual Studio Code"], ["studoi code", "Visual Studio Code"]]) assert.equal(names(apps, typed)[0], name, typed);
    for (const typed of ["zzzz", "wq", "minecraft", "!!"]) assert.deepEqual(names(apps, typed), [], typed);
  }
  assert.deepEqual(names(win, "code"), ["Visual Studio Code"], "by its key");
  assert.deepEqual(names(win, "winword"), ["Word"]);
  assert.deepEqual(names(win, "s").slice(0, 4), ["Spotify", "Steam", "Visual Studio Code", "Discord"], "starts first, then words, then anywhere");
  assert.deepEqual(names(win, "word"), ["Word"], "a slip is looked for only when nothing matches as typed");
  const accents = [{ name: "Caf\u00e9 Notes", key: "cafe\u0301 notes" }];
  for (const typed of ["cafe", "Cafe\u0301", "caf\u00e9 n"]) assert.equal(findApps(accents, typed).length, 1, typed);
  assert.equal(findApps([{ name: "\u5fae\u4fe1", key: "wechat" }], "\u5fae").length, 1, "any script");
  assert.deepEqual([3, 4, 7, 8, 11, 12, 40].map(slipsAllowed), [0, 1, 1, 2, 2, 3, 3]);
  assert.deepEqual([slipsTo("abc", "abc"), slipsTo("ab", "abc"), slipsTo("abcx", "abc"), slipsTo("acb", "abc"), slipsTo("xbc", "abc"), slipsTo("", "abc"), slipsTo("abc", "")], [0, 0, 1, 1, 1, 0, 3]);
  ok("findApps: name or key, any case, with small slips");

  assert.equal(appMeant(win, "googl ehcorme")?.name, "Google Chrome");
  for (const title of ["", "goo", "Google Chrome for beginners - YouTube", "Unit 3 notes - Google Docs"]) assert.equal(appMeant(win, title), undefined, title);
  assert.equal(exactApp(win, " google chrome ")?.key, "chrome");
  assert.equal(exactApp(win, "Chrome.exe")?.key, "chrome");
  assert.equal(exactApp(win, "chrom"), undefined);
  assert.equal(exactApp(win, ""), undefined);
  const browsers = (JSON.parse(readFileSync(new URL("../assets/browsers.json", import.meta.url), "utf8")) as { keys: string[] }).keys;
  assert.deepEqual(browsers, [...new Set(browsers.map(appKey))].sort(), "browser keys are as the tracker gives them, in order, once each");
  for (const apps of [win, mac]) assert.ok(apps.some((a) => browsers.includes(a.key)));
  const tryIt = (text: string, apps = win, by = rules, manual = true, picked?: (typeof win)[number], titles: Titles = "on") => tryApp(text, picked, apps, browsers, by, subjects, manual, titles);
  assert.equal(tryIt("  "), undefined);
  const slip = tryIt("googl ehcorme");
  assert.equal(slip?.state, "neutral");
  assert.equal(slip?.detail, 'No app called "googl ehcorme" was found here.');
  assert.equal(slip?.meant?.name, "Google Chrome");
  assert.equal(tryIt("zzzz")?.meant, undefined);
  for (const apps of [win, mac]) {
    const chrome = tryIt("Google Chrome", apps);
    assert.match(chrome?.detail ?? "", /^No rule names Google Chrome\. /);
    assert.equal(chrome?.more, BROWSER_NOTE);
    assert.equal(chrome?.meant, undefined);
    // No title to try where none can be read: the browser says that instead.
    for (const t of ["off", "lost"] as const) {
      assert.equal(tryIt("Google Chrome", apps, rules, true, undefined, t)?.more, TITLES_UNREAD);
      assert.equal(tryIt("Notion", apps, rules, true, undefined, t)?.more, undefined, "no browser");
      assert.equal(tryIt("Discord", apps, rules, true, undefined, t)?.more, undefined, "a rule on apps still matches");
    }
    assert.equal(tryIt("Discord", apps)?.state, "distract");
    assert.equal(tryIt("Discord", apps)?.more, undefined);
    assert.equal(tryIt("Notion", apps)?.more, undefined, "no browser");
  }
  assert.equal(tryIt("Google Chrome", win, rules, true, { name: "Google Chrome", key: "discord" })?.state, "distract", "the app picked decides, not its name");
  assert.equal(tryIt("discord canary")?.detail, 'Blocked by Discord. No app called "discord canary" was found here.', "a rule on part of a name still counts");
  assert.match(tryIt("googl", [])?.detail ?? "", /^No rule names "googl"\. /, "with no list, nothing is said of it");
  const discord = rules.find((r) => r.label === "Discord");
  assert.ok(discord);
  assert.match(tryIt("Discord", win, [{ ...discord, enabled: false }])?.detail ?? "", /^The rule Discord is turned off\./);
  const onlyManual = [{ ...discord, kind: "allow" as const, flag: "manual" as const }];
  assert.equal(tryIt("Discord", win, onlyManual)?.state, "study");
  assert.match(tryIt("Discord", win, onlyManual, false)?.detail ?? "", /^The rule Discord counts only in a session you start\./);
  assert.match(tryText("Some page", "title", rules, subjects, true)?.detail ?? "", /^No rule matches this title\./);
  ok("tryApp: names the app, says when it is not here, and points a browser to titles");

  assert.deepEqual(["", "a", "a|b c ", "a|"].map(lastWord), ["", "a", "b c", ""]);
  assert.equal(putWord("disc", "discord"), "discord");
  assert.equal(putWord("Steam | disc", "discord"), "Steam|discord");
  assert.equal(putWord("Discord|slack|di", "discord"), "slack|discord", "once");
  assert.equal(putWord(`${"x".repeat(75)}|`, "discord"), undefined, "no room");
  assert.equal(swapWord("a | discrod|discord", "discrod", "discord"), "a|discord");
  assert.deepEqual(settleWords("Google Chrome|Discord", win), { pattern: "chrome|Discord", unknown: undefined }, "a name becomes the key it would never match");
  assert.deepEqual(settleWords("Google Chrome", mac), { pattern: "Google Chrome", unknown: undefined });
  assert.deepEqual(settleWords("disc|discrod|zzzz", win), { pattern: "disc|discrod|zzzz", unknown: { word: "discrod", meant: win[0] } });
  assert.equal(settleWords("steam|steamwebhelper", win, ["Steam", "SteamWebHelper"]).unknown, undefined, "what the rule had stays");
  assert.deepEqual(settleWords("discrod", []), { pattern: "discrod" }, "no list to go by");
  // A rule made by picking an app matches that app, on either system.
  for (const app of [...win, ...mac]) {
    const rule = { id: "r", kind: "block" as const, matchOn: "app" as const, pattern: putWord("", app.key) ?? "", enabled: true, flag: null, subjectId: null, sort: 0 };
    assert.equal(classify({ app: app.key, title: "", idleS: 0 }, [rule], 120, true).state, "distract", app.name);
  }
  // What such a word catches besides, since a rule matches any part of a name: said as the app is picked.
  const more = [...mac, ...["Dia", "Obsidian", "Arc", "Archive Utility", "Xcode", "Code"].map((name) => ({ name, key: name.toLowerCase() }))];
  const also = (pattern: string, apps = more): string => alsoText(alsoMatched(pattern, apps));
  assert.deepEqual([also("dia"), also("arc"), also("code")], ["Also matches Obsidian.", "Also matches Archive Utility.", "Also matches Visual Studio Code and Xcode."]);
  assert.deepEqual([also("Dia"), also(" steam | DIA ")], ["Also matches Obsidian.", "Also matches Obsidian."], "a name typed in full is the app too");
  assert.equal(also("dia|obsidian"), "", "both are meant");
  assert.equal(also("whatsapp", [{ name: "WhatsApp", key: "whatsapp" }, { name: "WhatsApp", key: "whatsapp.root" }]), "", "two programs of one name are one app to the user");
  assert.deepEqual([also(""), also("obs"), also("discord"), also("dia", [])], ["", "", "", ""], "no app's word, nothing else, or no list to go by");
  assert.equal(also("Visual Studio Code", [...win, { name: "Xcode", key: "xcode" }]), "Also matches Xcode.", "by the key it is saved as");
  for (const app of alsoMatched("dia", more)) assert.ok(patternMatches("dia", app.key), "the rule does match it");
  const many = ["Word", "Pages", "Mail", "Notes", "Books"].map((name) => ({ name, key: name.toLowerCase() }));
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => alsoText(many.slice(0, n))), ["Also matches Word.", "Also matches Word and Pages.", "Also matches Word, Pages and Mail.", "Also matches Word, Pages, Mail and Notes.", "Also matches Word, Pages, Mail and 2 more."]);
  assert.equal(alsoText([many[0], many[0]]), "Also matches Word.", "one name once");
  ok("an app as a word of a rule: its key, once, and a slip held back");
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

// ---- P7: Settings, onboarding's last step and the composer's hotkey (src/ui/settings-rules.ts) ----
import {
  ariaShortcut,
  closeNote,
  composerHotkey,
  forwardWord,
  headingId,
  heldText,
  HOTKEY_NAMES,
  hotkeySaid,
  importBlocked,
  importText,
  type KeyPress,
  nextStep,
  onboardSteps,
  parseTime,
  pressText,
  QUIET_SAME_ERROR,
  QUIET_TYPED_ERROR,
  quietAside,
  quietParts,
  quietValue,
  recorderLabel,
  RECORDING,
  type Recording,
  recordStep,
  sectionAt,
  SETTINGS_SECTIONS,
  WIDGET_OPENS_MS,
  widgetFailed,
} from "../src/ui/settings-rules.ts";
import { checkHotkey, checkQuiet, desktopFrom, HOTKEY_ACTIONS, hotkeyRows, hotkeyText, macTypes, QUIET_DEFAULT } from "../src/state/desktop-rules.ts";

{
  // The sections: what Settings had, then P7's in the spec's order (2.11), Recently removed last.
  assert.deepEqual(
    SETTINGS_SECTIONS.map((s) => s.title),
    ["Daily goal", "Garden", "Hotkeys", "Desktop", "Notifications", "Your data", "Tour", "Recently removed"],
  );
  assert.equal(new Set(SETTINGS_SECTIONS.map((s) => s.id)).size, SETTINGS_SECTIONS.length, "each section has its own id");
  assert.equal(new Set(SETTINGS_SECTIONS.map((s) => s.short)).size, SETTINGS_SECTIONS.length, "and its own word in the index");
  for (const s of SETTINGS_SECTIONS) {
    // The index's word is part of the heading, so what is seen is in what is said (WCAG 2.5.3).
    assert.ok(s.title.toLowerCase().includes(s.short.toLowerCase()), `${s.short} is in ${s.title}`);
    assert.ok(s.short.length <= 13 && !/\s/.test(s.short), `${s.short} is one short word`);
  }
  assert.equal(headingId("trash"), "set-trash");
  assert.equal(headingId("goal"), "set-goal");
  ok("Settings has its eight sections in the spec's order, each with one word for the index");

  // Which section the index marks, from where each starts and how far the card is scrolled.
  const tops = [110, 400, 620, 900, 1100, 1400, 1600, 1680];
  const head = 105;
  // A card of 1760 px in a view of 510: the last three sections can never come up to the line.
  const at = (scrollTop: number, max = 1250, height = 510): number => sectionAt(tops, { scrollTop, max, height, head });
  assert.equal(sectionAt([], { scrollTop: 0, max: 1250, height: 510, head }), -1);
  assert.equal(at(0), 0, "at rest it is the first");
  assert.equal(at(293), 0, "a section is marked once its top reaches the line under the index");
  assert.equal(at(294), 1, "a pixel early, since a jump may land a pixel short");
  assert.equal(at(296), 1, "a jump leaves the section's top line under the index's own");
  assert.equal(at(516), 2);
  assert.equal(at(993), 3);
  assert.equal(at(994), 4, "the last section that can reach the line is marked as it does");
  assert.equal(at(1250), 7, "the very end marks the last section");
  assert.equal(at(99999), 7);
  assert.equal(at(-50), 0);
  const marked: number[] = [];
  for (let y = 0; y <= 1250; y++) {
    const i = at(y);
    if (marked[marked.length - 1] !== i) marked.push(i);
  }
  assert.deepEqual(marked, [0, 1, 2, 3, 4, 5, 6, 7], "scrolling from top to bottom marks every section once, in order");
  // Past 994 the line runs ahead, from 1100 to the card's end (1760) over the 256 px left: a tall section keeps its mark longer than a short one.
  assert.deepEqual([1110, 1111, 1187, 1188, 1218, 1219].map((y) => at(y)), [4, 5, 5, 6, 6, 7]);
  // A card that all fits, or one whose every section can come up to the line, has the plain rule alone.
  assert.equal(at(0, 0, 1760), 0);
  assert.equal(at(1574, 2000, 510), 7);
  assert.equal(at(1573, 2000, 510), 6);
  for (const [max, height] of [[0, 1760], [300, 1460], [700, 1060], [1250, 510], [1474, 286], [1600, 510], [2000, 510]]) {
    let before = 0;
    for (let y = 0; y <= max; y++) {
      const i = at(y, max, height);
      assert.ok(i === before || i === before + 1, `scrolling down moves the mark on one section at a time (${max})`);
      before = i;
    }
    assert.equal(at(0, max, height), 0);
    if (max > 0) assert.equal(at(max, max, height), tops.length - 1, `the end of a card that scrolls marks the last section (${max})`);
  }
  ok("the index marks the section at the line under it, and every section in turn down to the end");
}

{
  // Recording a hotkey: what a key press is sent as, and when.
  const press = (key: string, code: string, held: Partial<KeyPress> = {}): KeyPress => ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...held });
  const ctrlAlt = { ctrlKey: true, altKey: true };
  assert.equal(pressText(press("g", "KeyG", ctrlAlt), false), "Ctrl+Alt+G");
  assert.equal(pressText(press("G", "KeyG", { ...ctrlAlt, shiftKey: true }), false), "Ctrl+Alt+Shift+G");
  assert.equal(pressText(press("q", "KeyA", ctrlAlt), false), "Ctrl+Alt+Q", "the letter printed on the key, whatever the layout");
  assert.equal(pressText(press("я", "KeyZ", ctrlAlt), false), "Ctrl+Alt+KeyZ", "a letter that is not A to Z goes by its place");
  assert.equal(pressText(press("1", "Digit1", { ctrlKey: true }), false), "Ctrl+Digit1");
  assert.equal(pressText(press("!", "Digit1", { ctrlKey: true, shiftKey: true }), false), "Ctrl+Shift+Digit1");
  assert.equal(pressText(press("ArrowUp", "ArrowUp", { altKey: true }), false), "Alt+ArrowUp");
  assert.equal(pressText(press("F8", "F8"), false), "F8");
  assert.equal(pressText(press("g", "KeyG", { metaKey: true, altKey: true }), true), "Cmd+Opt+G", "a Mac's names, in its order");
  assert.equal(pressText(press("g", "KeyG", { metaKey: true, ctrlKey: true }), false), "Ctrl+Win+G");
  for (const key of ["Control", "Alt", "Shift", "Meta", "AltGraph", "CapsLock", "OS"]) assert.equal(pressText(press(key, `${key}Left`, ctrlAlt), false), null, `${key} alone is no hotkey`);
  assert.equal(heldText(press("Control", "ControlLeft", { ctrlKey: true }), false), "Ctrl+");
  assert.equal(heldText(press("Alt", "AltLeft", ctrlAlt), false), "Ctrl+Alt+");
  assert.equal(heldText(press("Meta", "MetaLeft", { metaKey: true, altKey: true, shiftKey: true }), true), "Cmd+Opt+Shift+");
  assert.equal(heldText(press("Shift", "ShiftLeft"), false), "");
  // Every press the page can send is one the store reads the same way (desktop-rules.ts, which follows hotkeys.rs).
  const sends: [KeyPress, boolean, string][] = [
    [press("g", "KeyG", ctrlAlt), false, "Ctrl+Alt+G"],
    [press("1", "Digit1", { ctrlKey: true }), false, "Ctrl+1"],
    [press("ArrowUp", "ArrowUp", { altKey: true }), false, "Alt+Up"],
    [press("Enter", "Enter", { ctrlKey: true }), false, "Ctrl+Enter"],
    [press(" ", "Space", ctrlAlt), false, "Ctrl+Alt+Space"],
    [press("F8", "F8"), false, "F8"],
    [press("g", "KeyG", { metaKey: true, altKey: true }), true, "Cmd+Opt+G"],
    [press("g", "KeyG", { metaKey: true, shiftKey: true }), false, "Shift+Win+G"],
  ];
  for (const [e, mac, saved] of sends) assert.equal(hotkeyText(pressText(e, mac) ?? "", mac), saved, saved);
  for (const e of [press("g", "KeyG"), press(",", "Comma", ctrlAlt), press("1", "Numpad1", ctrlAlt), press("Enter", "Enter")]) {
    assert.equal(hotkeyText(pressText(e, false) ?? "", false), null, "the store refuses it, in its own words");
  }
  ok("a key press is sent as the modifiers held and the key, in words the store reads");

  // The recording: keys are read on the way down and saved when the main key comes up.
  const run = (events: [("keydown" | "keyup"), KeyPress][], mac = false): { state: Recording; last: string; saved: string[] } => {
    let state = RECORDING;
    let last = "";
    const saved: string[] = [];
    for (const [type, e] of events) {
      const step = recordStep(state, type, e, mac);
      last = step.do;
      if (step.do === "wait") state = step.state;
      else if (step.do === "save") saved.push(step.keys);
      if (step.do !== "wait") break;
    }
    return { state, last, saved };
  };
  const ctrl = press("Control", "ControlLeft", { ctrlKey: true });
  const alt = press("Alt", "AltLeft", ctrlAlt);
  const g = press("g", "KeyG", ctrlAlt);
  let r = run([["keydown", ctrl], ["keydown", alt]]);
  assert.deepEqual([r.last, r.state.shown, r.state.keys], ["wait", "Ctrl+Alt+", null], "modifiers alone show and save nothing");
  assert.ok(!r.state.missed, "still held: the key may yet come");
  const altUp = press("Alt", "AltLeft", { ctrlKey: true });
  const ctrlUp = press("Control", "ControlLeft");
  r = run([["keydown", ctrl], ["keydown", alt], ["keyup", altUp], ["keyup", ctrlUp]]);
  assert.deepEqual([r.last, r.state.missed], ["wait", true], "a combination whose key never came: another program has it, and the row says so");
  assert.ok(!run([["keydown", ctrl], ["keyup", ctrlUp]]).state.missed, "one modifier tapped is not a combination");
  r = run([["keydown", ctrl], ["keydown", alt], ["keyup", altUp], ["keydown", alt], ["keydown", g]]);
  assert.ok(!r.state.missed && r.state.keys !== null, "keys that come after it are recorded as ever");
  r = run([["keydown", ctrl], ["keydown", alt], ["keydown", g]]);
  assert.deepEqual([r.last, r.state.shown, r.saved], ["wait", "Ctrl+Alt+G", []], "the key is shown on the way down and not saved yet");
  r = run([["keydown", ctrl], ["keydown", alt], ["keydown", g], ["keydown", { ...g, repeat: true }], ["keydown", { ...g, repeat: true }]]);
  assert.deepEqual([r.last, r.saved], ["wait", []], "key repeat saves nothing");
  r = run([["keydown", ctrl], ["keydown", alt], ["keydown", g], ["keyup", g]]);
  assert.deepEqual([r.last, r.saved], ["save", ["Ctrl+Alt+G"]], "saved when the main key is let go");
  r = run([["keydown", ctrl], ["keydown", alt], ["keydown", g], ["keyup", press("Alt", "AltLeft", { ctrlKey: true })], ["keyup", press("Control", "ControlLeft")], ["keyup", press("g", "KeyG")]]);
  assert.deepEqual([r.last, r.saved], ["save", ["Ctrl+Alt+G"]], "the modifiers let go first: the keys are as they were pressed");
  r = run([["keyup", press("Enter", "Enter")]]);
  assert.deepEqual([r.last, r.saved], ["wait", []], "the Enter that pressed the button is not part of the recording");
  r = run([["keydown", ctrl], ["keyup", press("Control", "ControlLeft")]]);
  assert.deepEqual([r.last, r.state.shown], ["wait", ""], "modifiers let go: back to nothing held");
  r = run([["keydown", ctrl], ["keydown", alt], ["keydown", g], ["keydown", press("h", "KeyH", ctrlAlt)], ["keyup", g]]);
  assert.deepEqual([r.last, r.state.shown, r.saved], ["wait", "Ctrl+Alt+H", []], "a second key takes the first one's place");
  r = run([["keydown", ctrl], ["keydown", alt], ["keydown", g], ["keydown", press("h", "KeyH", ctrlAlt)], ["keyup", g], ["keyup", press("h", "KeyH", ctrlAlt)]]);
  assert.deepEqual(r.saved, ["Ctrl+Alt+H"]);
  assert.equal(run([["keydown", press("Escape", "Escape")]]).last, "cancel");
  assert.equal(run([["keydown", ctrl], ["keydown", alt], ["keydown", press("Escape", "Escape", ctrlAlt)]]).last, "cancel", "Escape cancels whatever is held");
  assert.equal(run([["keydown", press("Tab", "Tab")]]).last, "leave", "a plain Tab moves on, so the keyboard is never held in the row");
  assert.equal(run([["keydown", press("Tab", "Tab", { shiftKey: true })]]).last, "leave");
  assert.equal(run([["keydown", press("Tab", "Tab", { altKey: true })]]).last, "wait", "Alt+Tab is a hotkey to ask for (the system has it, and says so)");
  r = run([["keydown", press("F8", "F8")], ["keyup", press("F8", "F8")]]);
  assert.deepEqual(r.saved, ["F8"], "a function key may stand alone");
  r = run([["keydown", press("q", "KeyQ")], ["keyup", press("q", "KeyQ")]]);
  assert.deepEqual(r.saved, ["Q"], "a plain letter is sent too: the store says why it will not do");
  assert.throws(() => checkHotkey({}, "open", r.saved[0], false), /Use a letter, digit, function key or named key with Ctrl, Alt or Win\./);
  ok("a recording saves on the main key's release, Escape cancels it and Tab leaves it");

  // What the composer shows, and how the rows are called.
  const rows = hotkeyRows({}, false);
  assert.equal(composerHotkey(rows), "Ctrl+Alt+G", "the default shows");
  assert.equal(composerHotkey(hotkeyRows({}, true)), "Cmd+Opt+G");
  assert.equal(composerHotkey(hotkeyRows({ "hotkey.toggle": "" }, false)), "", "none when it is unset");
  assert.equal(composerHotkey(hotkeyRows({ "hotkey.toggle": "Ctrl+Alt+P" }, false)), "", "none when another app has it");
  assert.equal(composerHotkey(hotkeyRows({ "hotkey.open": "Ctrl+Alt+P" }, false)), "Ctrl+Alt+G", "another row's trouble is not its own");
  assert.equal(composerHotkey(undefined), "", "nothing until the desktop is read");
  assert.equal(composerHotkey([]), "");
  assert.equal(ariaShortcut("Ctrl+Alt+G"), "Control+Alt+G");
  assert.equal(ariaShortcut("Cmd+Opt+Shift+G"), "Meta+Alt+Shift+G");
  assert.equal(ariaShortcut("Ctrl+Win+Up"), "Control+Meta+ArrowUp");
  assert.equal(ariaShortcut("F8"), "F8");
  assert.equal(ariaShortcut(""), undefined, "no attribute for no hotkey");
  assert.deepEqual(Object.keys(HOTKEY_NAMES), [...HOTKEY_ACTIONS], "a name for each of the store's hotkeys");
  // The store's refusal names the other action by the name its row has here.
  const uses = (name: string): RegExp => new RegExp(`^Error: ${name.replace("/", "\\/")} already uses it\\.$`);
  assert.throws(() => checkHotkey({}, "open", "Ctrl+Alt+G", false), uses(HOTKEY_NAMES.toggle));
  assert.throws(() => checkHotkey({ "hotkey.open": "Ctrl+Alt+O" }, "widget", "Ctrl+Alt+O", false), uses(HOTKEY_NAMES.open));
  assert.throws(() => checkHotkey({ "hotkey.widget": "Ctrl+Alt+W" }, "open", "Ctrl+Alt+W", false), uses(HOTKEY_NAMES.widget));
  assert.equal(recorderLabel("toggle", "Ctrl+Alt+G", false), "Hotkey for Start/Stop focus: Ctrl+Alt+G. Press to change it.");
  assert.equal(recorderLabel("open", "", false), "Hotkey for Open garden: not set. Press to record one.");
  assert.equal(recorderLabel("widget", "", true), "Recording the hotkey for Toggle widget. Press the keys, or Escape to cancel.");
  assert.equal(hotkeySaid("open", "Ctrl+Shift+O"), "Open garden is now Ctrl+Shift+O.");
  assert.equal(hotkeySaid("open", ""), "Open garden has no hotkey now.");
  ok("the composer shows the Start/Stop hotkey only while it is set and works");

  // A Mac types characters with Opt alone, so such a hotkey is refused there, and only there.
  assert.throws(() => checkHotkey({}, "open", "Opt+KeyG", true), /^Error: On this keyboard it types \u00a9\.$/);
  assert.throws(() => checkHotkey({}, "open", "Shift+Opt+2", true), /^Error: On this keyboard it types \u20ac\.$/);
  for (const keys of ["Cmd+Opt+K", "Ctrl+Opt+G", "Ctrl+G", "Cmd+Shift+G", "Opt+Space", "Opt+F5", "F5"]) assert.equal(checkHotkey({}, "open", keys, true), keys, keys);
  assert.equal(checkHotkey({}, "open", "Alt+G", false), "Alt+G");
  assert.deepEqual(hotkeyRows({ "hotkey.open": "Opt+G" }, true).map((h) => h.problem), [null, "On this keyboard it types \u00a9.", null, null], "one saved before says why at launch");
  const typedByOpt = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"].flatMap((c) => [macTypes(`Opt+${c}`), macTypes(`Opt+Shift+${c}`)]);
  assert.ok(typedByOpt.every((c) => c !== null && [...c].length === 1), "each letter and digit types one character, with Shift and without");
  ok("on a Mac a letter or digit with Opt alone is no hotkey, and the row says what it types");

  // Launch at login on a Mac waits for Tilth to be in Applications.
  const mac = { tray: true, installed: true, atLogin: true, mac: true };
  assert.deepEqual(desktopFrom({}, mac).autostart, { on: true, available: true });
  assert.deepEqual(desktopFrom({}, { ...mac, stays: false }).autostart, { on: false, available: false, move: true });
  assert.deepEqual(desktopFrom({}, { ...mac, installed: false, stays: false }).autostart, { on: false, available: false }, "moving a debug build would not help");
  assert.deepEqual([desktopFrom({}, mac).mac, desktopFrom({}, { ...mac, mac: false }).mac], [true, false]);
  assert.deepEqual([desktopFrom({}, mac).titlesList, desktopFrom({}, { ...mac, titlesList: "control" }).titlesList, "titlesList" in desktopFrom({}, { ...mac, mac: false })], ["accessibility", "control", false]);
  ok("launch at login is off until a Mac's Tilth is moved to Applications");

  // The desktop's rows.
  assert.notEqual(closeNote(true), closeNote(false));
  assert.match(closeNote(false), /quits Tilth/);
  assert.equal(widgetFailed(null, 5000, false), false, "not turned on from here: it was closed, not refused");
  assert.equal(widgetFailed(1000, 1400, false), true, "off again right after it was turned on: it could not open");
  assert.equal(widgetFailed(1000, 1000 + WIDGET_OPENS_MS, false), true);
  assert.equal(widgetFailed(1000, 1001 + WIDGET_OPENS_MS, false), false, "later, it was closed by its own button");
  assert.equal(widgetFailed(1000, 1400, true), false);
  assert.equal(widgetFailed(1000, 900, false), false, "a clock set back says nothing");
  ok("a widget that goes off just after it was turned on could not open");
}

{
  // Quiet hours: two typed times.
  const times: [string, string | null][] = [
    ["22:00", "22:00"],
    ["22", "22:00"],
    ["8", "08:00"],
    ["8:30", "08:30"],
    ["08.30", "08:30"],
    ["0830", "08:30"],
    ["830", "08:30"],
    [" 7:05 ", "07:05"],
    ["0", "00:00"],
    ["23:59", "23:59"],
    ["10pm", "22:00"],
    ["10 PM", "22:00"],
    ["7:15 am", "07:15"],
    ["12am", "00:00"],
    ["12pm", "12:00"],
    ["12:30a", "00:30"],
    ["24:00", null],
    ["25", null],
    ["7:60", null],
    ["13pm", null],
    ["0am", null],
    ["", null],
    ["late", null],
    ["22:0", null],
    ["-1", null],
    ["22:00-08:00", null],
  ];
  for (const [typed, read] of times) assert.equal(parseTime(typed), read, JSON.stringify(typed));
  assert.deepEqual(quietParts(QUIET_DEFAULT), { from: "22:00", to: "08:00" });
  assert.equal(quietParts(""), null, "none");
  assert.equal(quietParts("22:00"), null);
  assert.equal(quietParts("24:00-08:00"), null);
  assert.deepEqual(quietValue("22", "8"), { value: "22:00-08:00" });
  assert.deepEqual(quietValue("9pm", "730"), { value: "21:00-07:30" });
  assert.deepEqual(quietValue("late", "8"), { error: QUIET_TYPED_ERROR, field: "from" });
  assert.deepEqual(quietValue("22", "soon"), { error: QUIET_TYPED_ERROR, field: "to" });
  assert.deepEqual(quietValue("22:00", "10pm"), { error: QUIET_SAME_ERROR, field: "to" });
  assert.deepEqual(quietValue("8", "08:00", "from"), { error: QUIET_SAME_ERROR, field: "from" }, "the field that was typed in is the one marked");
  // Whatever the row would save, the store takes; and it refuses what the row refuses.
  for (const [a, b] of [["22", "8"], ["0", "23:59"], ["13", "14:30"], ["12am", "12pm"]] as const) {
    const made = quietValue(a, b);
    assert.ok("value" in made);
    assert.equal(checkQuiet(made.value), made.value);
    assert.deepEqual(quietParts(made.value), { from: parseTime(a), to: parseTime(b) });
  }
  assert.throws(() => checkQuiet("22:00-22:00"));
  assert.equal(quietAside("22:00", "08:00"), "10 h, until 08:00 the next day");
  assert.equal(quietAside("21:00", "07:30"), "10 h 30 min, until 07:30 the next day");
  assert.equal(quietAside("13:00", "14:30"), "1 h 30 min, the same day");
  assert.equal(quietAside("13:00", "13:45"), "45 min, the same day");
  assert.equal(quietAside("00:00", "23:59"), "23 h 59 min, the same day");
  assert.equal(quietAside("23:59", "00:00"), "1 min, until 00:00 the next day");
  ok("quiet hours are two times typed on the 24-hour clock, or with am and pm, and never the same time twice");
}

{
  // Your data: what an export holds, in words, and when an import may start.
  assert.equal(importText({ exportedOn: "2026-12-22", subjects: 9, sessions: 214, focusedS: 131 * 3600 + 1799 }), "Exported 22 Dec 2026. 9 subjects, 214 sessions, 131 h.");
  assert.equal(importText({ exportedOn: "2026-01-05", subjects: 1, sessions: 1, focusedS: 42 * 60 + 59 }), "Exported 5 Jan 2026. 1 subject, 1 session, 42 min.");
  assert.equal(importText({ exportedOn: "2026-01-05", subjects: 0, sessions: 0, focusedS: 0 }), "Exported 5 Jan 2026. 0 subjects, 0 sessions, 0 min.");
  assert.equal(importText({ exportedOn: "2026-01-05", subjects: 2, sessions: 3, focusedS: 3600 }), "Exported 5 Jan 2026. 2 subjects, 3 sessions, 1 h.");
  assert.equal(importBlocked(null), "");
  assert.equal(importBlocked(undefined), "");
  assert.equal(importBlocked({ source: "manual" }), "Stop the session first.");
  assert.equal(importBlocked({ source: "auto" }), "Wait for the tracked session to end.");
  ok("an import says what the file holds, and waits while a session is open");
}

{
  // Onboarding's steps on this computer.
  assert.deepEqual(onboardSteps({ apps: true, login: true }), ["subjects", "apps", "login"]);
  assert.deepEqual(onboardSteps({ apps: true, login: false }), ["subjects", "apps"], "launch at login is left out where it cannot be registered");
  assert.deepEqual(onboardSteps({ apps: false, login: true }), ["subjects", "login"]);
  assert.deepEqual(onboardSteps({ apps: false, login: false }), ["subjects"]);
  for (const apps of [true, false]) {
    for (const login of [true, false]) {
      const steps = onboardSteps({ apps, login });
      // Walking forward from the first step passes each step once and ends; only the last says Done.
      const walked = [];
      for (let step: ReturnType<typeof nextStep> = steps[0]; step !== null; step = nextStep(steps, step)) {
        walked.push(step);
        assert.equal(forwardWord(steps, step), walked.length === steps.length ? "Done" : "Next");
        assert.ok(walked.length <= steps.length);
      }
      assert.deepEqual(walked, steps);
      if (login) assert.equal(steps[steps.length - 1], "login", "launch at login is asked last");
    }
  }
  assert.equal(nextStep(["subjects", "apps"], "login"), null, "a step that is not there ends it");
  ok("onboarding's steps count right with and without the apps and the login step");

  // P8: the window titles' step on a Mac. It is last, so a restart from it skips no other step.
  assert.deepEqual(onboardSteps({ apps: true, login: true, titles: true }), ["subjects", "apps", "login", "titles"]);
  assert.deepEqual(onboardSteps({ apps: true, login: false, titles: true }), ["subjects", "apps", "titles"]);
  assert.deepEqual(onboardSteps({ apps: false, login: false, titles: true }), ["subjects", "titles"]);
  assert.deepEqual(onboardSteps({ apps: true, login: true, titles: false }), onboardSteps({ apps: true, login: true }), "no step where titles can be read");
  for (const apps of [true, false]) {
    for (const login of [true, false]) {
      const steps = onboardSteps({ apps, login, titles: true });
      assert.equal(steps[steps.length - 1], "titles");
      assert.equal(steps.length, 2 + Number(apps) + Number(login), "Step n of m counts it");
      if (login) assert.equal(forwardWord(steps, "login"), "Next", "launch at login is no longer the last step, and is saved before the titles are asked for");
      assert.equal(nextStep(steps, "titles"), null);
    }
  }
  ok("a Mac's titles step is the last, after every answer a restart could lose");
}

// ---- P7, after review: a Mac's missing keyup, a hotkey that still does not work, an import that outlives its card, the hotkey beside Stop ----
import { hotkeyTrouble, IMPORT_IDLE, importEscape, importKept, type ImportStage, retrySaid, runKeyFits, STREAK_NOTE } from "../src/ui/settings-rules.ts";

{
  const press = (key: string, code: string, held: Partial<KeyPress> = {}): KeyPress => ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...held });
  const run = (events: [("keydown" | "keyup"), KeyPress][], mac: boolean): { state: Recording; last: string; saved: string[]; left: number } => {
    let state = RECORDING;
    let last = "";
    const saved: string[] = [];
    let left = events.length;
    for (const [type, e] of events) {
      left--;
      const step = recordStep(state, type, e, mac);
      last = step.do;
      if (step.do === "wait") state = step.state;
      else if (step.do === "save") saved.push(step.keys);
      if (step.do !== "wait") break;
    }
    return { state, last, saved, left };
  };
  // A Mac sends no keyup for a key let go while Cmd is down. Cmd+Opt+G (the Start/Stop default there) as a Mac's web view reports it: Opt turns the
  // letter into a sign, so it goes by its place, and the only keyups are the modifiers'.
  const cmd = { metaKey: true };
  const cmdOpt = { metaKey: true, altKey: true };
  const down: [("keydown" | "keyup"), KeyPress][] = [
    ["keydown", press("Meta", "MetaLeft", cmd)],
    ["keydown", press("Alt", "AltLeft", cmdOpt)],
    ["keydown", press("\u00a9", "KeyG", cmdOpt)],
  ];
  let r = run(down, true);
  assert.deepEqual([r.last, r.state.keys, r.state.shown, r.saved], ["wait", "Cmd+Opt+KeyG", "Cmd+Opt+G", []], "held: shown as it will be written, and not saved yet");
  r = run([...down, ["keyup", press("Alt", "AltLeft", cmd)], ["keyup", press("Meta", "MetaLeft")]], true);
  assert.deepEqual([r.last, r.saved, r.left], ["save", ["Cmd+Opt+KeyG"], 1], "saved when the first of its modifiers is let go, with no keyup for the letter");
  r = run([...down, ["keyup", press("Meta", "MetaLeft", { altKey: true })]], true);
  assert.deepEqual([r.last, r.saved], ["save", ["Cmd+Opt+KeyG"]], "Cmd let go first");
  assert.equal(hotkeyText(r.saved[0], true), "Cmd+Opt+G", "and the store reads it as the hotkey it is");
  r = run([["keydown", press("Meta", "MetaLeft", cmd)], ["keydown", press("k", "KeyK", cmd)], ["keyup", press("Meta", "MetaLeft")]], true);
  assert.deepEqual(r.saved, ["Cmd+K"]);
  // The same rule everywhere: with a modifier gone, what is still held is no longer the hotkey, so key repeat cannot fire it once it is saved.
  const ctrlAlt = { ctrlKey: true, altKey: true };
  const held: [("keydown" | "keyup"), KeyPress][] = [
    ["keydown", press("Control", "ControlLeft", { ctrlKey: true })],
    ["keydown", press("Alt", "AltLeft", ctrlAlt)],
    ["keydown", press("g", "KeyG", ctrlAlt)],
  ];
  r = run([...held, ["keyup", press("Control", "ControlLeft", { altKey: true })]], false);
  assert.deepEqual([r.last, r.saved], ["save", ["Ctrl+Alt+G"]]);
  r = run([...held, ["keyup", press("OS", "MetaLeft", ctrlAlt)], ["keyup", press("Shift", "ShiftLeft", ctrlAlt)], ["keyup", press("h", "KeyH", ctrlAlt)]], false);
  assert.deepEqual([r.last, r.saved, r.state.shown], ["wait", [], "Ctrl+Alt+G"], "a key that is not part of it, let go: nothing is saved");
  r = run([["keydown", press("F8", "F8")], ["keyup", press("Shift", "ShiftLeft")]], false);
  assert.deepEqual([r.last, r.saved], ["wait", []], "a function key alone is saved by its own release only");
  r = run([...held, ["keydown", press("Shift", "ShiftLeft", { ...ctrlAlt, shiftKey: true })]], false);
  assert.deepEqual([r.last, r.state.keys, r.state.shown], ["wait", "Ctrl+Alt+G", "Ctrl+Alt+G"], "a modifier pressed late changes nothing");
  // What shows while held is what will be written, where the store can read it; what it cannot read shows as pressed.
  for (const [e, shown] of [
    [press("!", "Digit1", { ctrlKey: true, shiftKey: true }), "Ctrl+Shift+1"],
    [press("ArrowUp", "ArrowUp", { altKey: true }), "Alt+Up"],
    [press("\u044f", "KeyZ", ctrlAlt), "Ctrl+Alt+Z"],
    [press(",", "Comma", ctrlAlt), "Ctrl+Alt+Comma"],
    [press("q", "KeyQ"), "Q"],
  ] as const) {
    assert.equal(run([["keydown", e]], false).state.shown, shown);
  }
  ok("a recording is saved when its main key or one of its modifiers is let go, so a Mac's Cmd hotkeys are saved too");

  // A hotkey's row: what the store said to the last change, and why the saved keys do not work.
  const TAKEN = "Another app is using it.";
  assert.deepEqual(hotkeyTrouble(false, "", null), { error: "", problem: "", retry: false }, "nothing wrong: nothing said");
  assert.deepEqual(hotkeyTrouble(false, "", TAKEN), { error: "", problem: TAKEN, retry: true }, "refused at launch: the reason, and a way to try again");
  assert.deepEqual(hotkeyTrouble(false, TAKEN, TAKEN), { error: "", problem: TAKEN, retry: true }, "tried again and refused: Try again is still there, and the reason is said once");
  assert.deepEqual(hotkeyTrouble(false, "Open garden already uses it.", TAKEN), { error: "Open garden already uses it.", problem: TAKEN, retry: true }, "new keys refused: both are said");
  assert.deepEqual(hotkeyTrouble(false, TAKEN, null), { error: TAKEN, problem: "", retry: false }, "new keys refused on a row whose own keys work");
  assert.deepEqual(hotkeyTrouble(true, TAKEN, TAKEN), { error: "", problem: "", retry: false }, "recording: the row says only what to press");
  // The rows a launch leaves in trouble all keep their way out, whatever the store answers to a retry.
  for (const row of hotkeyRows({ "hotkey.toggle": "Ctrl+Alt+P", "hotkey.open": "Ctrl+Alt+P", "hotkey.widget": "Ctrl+Comma" }, false)) {
    // The link's keys are tried only when a session is locked.
    if (row.action === "link") continue;
    assert.ok(row.problem !== null);
    let said = "";
    try {
      checkHotkey({ "hotkey.toggle": "Ctrl+Alt+P", "hotkey.open": "Ctrl+Alt+P", "hotkey.widget": "Ctrl+Comma" }, row.action, row.keys, false);
    } catch (e) {
      said = e instanceof Error ? e.message : String(e);
    }
    assert.notEqual(said, "", `${row.action} is refused again`);
    assert.equal(hotkeyTrouble(false, said, row.problem).retry, true, `${row.action} can be tried again after a refusal`);
  }
  assert.equal(retrySaid("toggle", "Ctrl+Alt+P", TAKEN), "Ctrl+Alt+P still does not work for Start/Stop focus. Another app is using it.");
  ok("a hotkey that still does not work keeps its Try again, and says why once");

  // An import and the card it was begun in.
  const summary = { exportedOn: "2026-12-22", subjects: 9, sessions: 214, focusedS: 0 };
  const asking: ImportStage = { at: "asking", name: "garden.json", text: "{}", summary };
  const importing: ImportStage = { at: "importing", name: "garden.json", text: "{}", summary };
  const stages: ImportStage[] = [IMPORT_IDLE, { at: "idle", done: true }, { at: "idle", error: "That is not a Tilth export." }, { at: "reading", name: "garden.json" }, asking, { ...asking, error: "The disk is full." }, importing];
  assert.deepEqual(stages.map(importEscape), ["pass", "pass", "pass", "pass", "cancel", "cancel", "hold"], "Escape takes the question back, and never closes Settings over a question or an import");
  assert.equal(importKept(importing), importing, "an import under way goes on when Settings closes");
  for (const stage of stages) if (stage.at !== "importing") assert.deepEqual(importKept(stage), IMPORT_IDLE, `${stage.at} is not kept`);
  assert.deepEqual(IMPORT_IDLE, { at: "idle" });
  ok("Escape on an import's question takes the question back, and an import under way outlives its card");

  // The streak notice is for a streak there is (spec 2.8), and its note says so.
  assert.match(STREAK_NOTE, /streak/);
  assert.match(STREAK_NOTE, /20:00/);
  assert.match(STREAK_NOTE, /today's goal/);
  assert.ok(!/[\u2014\u2013]/.test(STREAK_NOTE));

  // The hotkey beside Stop: only where the bar gives up nothing for it.
  assert.equal(runKeyFits(240, 88, 134), true, "room for the bar's every cell and the hotkey");
  assert.equal(runKeyFits(222, 88, 134), true, "to the pixel");
  assert.equal(runKeyFits(221, 88, 134), false, "a cell would be lost: the hotkey gives way");
  assert.equal(runKeyFits(240, 88, 160), false, "or the figures under the bar would be");
  assert.equal(runKeyFits(0, 88, 134), false, "nothing measured yet: nothing shown");
  assert.equal(runKeyFits(240, 0, 134), false, "no hotkey in the page (a narrow window)");
  assert.equal(runKeyFits(240, 88, 0), false);
  assert.equal(runKeyFits(Number.NaN, 88, 134), false);
  // Showing it and leaving it out agree, so the bar never flickers between the two: with it in, the bar's room is `open - key`.
  for (let open = 100; open <= 400; open += 7) {
    const fits = runKeyFits(open, 88, 134);
    assert.equal(open - 88 >= 134, fits);
  }
  ok("the streak note names the streak, and the hotkey stands beside Stop only where the bar keeps all it had");
}

// ---- P7 visits: the window's life, the what's-new card, the tour and the recovery page (src/ui/visits-rules.ts) ----
{
  const v = await import("../src/ui/visits-rules.ts");
  const { boughLength } = await import("../src/render/tree.ts");
  type News = Parameters<typeof v.newsOf>[0];

  // Another garden in this one's place.
  assert.equal(v.replaced(undefined, { seed: 7, totalPoints: 0 }), false, "a first read replaces nothing");
  assert.equal(v.replaced({ seed: 7, totalPoints: 40 }, { seed: 7, totalPoints: 40 }), false);
  assert.equal(v.replaced({ seed: 7, totalPoints: 40 }, { seed: 7, totalPoints: 41 }), false, "study is the same garden growing");
  assert.equal(v.replaced({ seed: 7, totalPoints: 40 }, { seed: 8, totalPoints: 40 }), true, "another seed is another garden");
  assert.equal(v.replaced({ seed: 7, totalPoints: 40 }, { seed: 7, totalPoints: 39 }), true, "a total never drops in one garden");
  assert.equal(v.replaced({ seed: 7, totalPoints: 40 }, { seed: 7, totalPoints: 90 }), false, "a newer export of this garden reads as growth");
  assert.equal(v.replaced({ seed: 7, totalPoints: 40 }, { seed: 7, totalPoints: 90 }, true), true, "so an import that was seen to end says it is another garden");
  assert.equal(v.replaced({ seed: 7, totalPoints: 40 }, { seed: 7, totalPoints: 40 }, true), true, "even the same export over again");
  assert.equal(v.replaced(undefined, { seed: 7, totalPoints: 0 }, true), false, "a first read replaces nothing, whatever was imported before it");
  assert.equal(v.outlives("settings"), true, "Settings stays through an import: it is asked for there, and says there how it ended");
  for (const kind of ["subject", "inbox", "stats", "collection", "rules", undefined]) assert.equal(v.outlives(kind), false, `${kind} is of the garden before`);
  ok("another garden is told from the same one growing");

  // Whether the window is up as the page loads.
  assert.equal(v.shownAtLoad(true, undefined), true);
  assert.equal(v.shownAtLoad(false, undefined), false, "a start at login: hidden, and no event says so");
  assert.equal(v.shownAtLoad(false, true), true, "opened from the tray while the page loaded: the event is newer than the answer");
  assert.equal(v.shownAtLoad(true, false), false, "closed to the tray while the page loaded");
  ok("the window's own answer stands until an event says otherwise");

  // When the garden counts as seen.
  assert.deepEqual(v.seenSteps(false, true), ["ask", "mark"], "coming into sight asks what is new before marking it seen");
  assert.deepEqual(v.seenSteps(true, false), ["mark"], "going out of sight marks it seen as it leaves");
  assert.deepEqual(v.seenSteps(true, true), []);
  assert.deepEqual(v.seenSteps(false, false), [], "a hidden start marks nothing seen");
  assert.deepEqual(v.seenSteps(false, true, true), ["mark"], "after a recovery nothing is asked");
  assert.equal(v.SEEN_EVERY_MS, 5 * 60_000);
  ok("what's new is asked before the garden is marked seen");

  // What the card lists.
  const at = (y: number, m: number, d: number, h: number, min: number): number => new Date(y, m - 1, d, h, min).getTime();
  const now = at(2026, 12, 23, 10, 30);
  const base: News = { since: at(2026, 12, 22, 21, 40), plants: [], branches: [], animals: [], decor: [], freezesUsed: 0, streakEnded: null, inbox: 0 };
  assert.equal(v.sinceText(at(2026, 12, 23, 6, 5), now), "Since 06:05");
  assert.equal(v.sinceText(at(2026, 12, 22, 21, 40), now), "Since yesterday 21:40");
  assert.equal(v.sinceText(at(2026, 12, 14, 9, 0), now), "Since Mon 14 Dec");

  const UNITS = 0.1;
  assert.equal(v.cellsGrown(100, 100, UNITS), 0);
  assert.equal(v.cellsGrown(100, 400, UNITS), Math.floor((boughLength(400) - boughLength(100)) / UNITS));
  assert.equal(v.cellsGrown(100, 400, UNITS), 20, "0.2 * (20 - 10) units at 0.1 units a cell");
  assert.equal(v.cellsGrown(400, 100, UNITS), 0, "a branch never shrinks");
  assert.equal(v.cellsGrown(100, 400, 0), 0, "no camera yet, no cells");
  assert.equal(v.branchText("Economics", 100, 400, UNITS), "Economics branch grew 20 cells.");
  assert.equal(v.branchText("Economics", 100, 121, 0.2), "Economics branch grew 1 cell.");
  assert.equal(v.branchText("Economics", 100, 112, 0.2), "Economics branch grew for 12m.", "under one cell it is told in minutes");
  assert.equal(v.branchText("Economics", 60_000, 60_090, 0.2), "Economics branch grew for 1h 30m.", "a branch near its full length grows in minutes too");
  // Points are minutes weighed by the multipliers: the minutes said are never more than were studied on the days since the garden was seen.
  assert.equal(v.minutesGrown(50, [45, 0, 0, 0, 0, 0, 0], 0), 45, "a 45 minute session that earned 50 points grew the branch for 45m");
  assert.equal(v.minutesGrown(50, [45, 30, 0, 0, 0, 0, 0], 1), 50, "never more than the points");
  assert.equal(v.minutesGrown(50, [20, 25, 90, 0, 0, 0, 0], 1), 45, "the days since it was seen, the day it was seen included");
  assert.equal(v.minutesGrown(50, [75, 0, 0, 0, 0, 0, 0], 0), 50, "study already seen that day cannot be told apart: the points stand");
  assert.equal(v.minutesGrown(50, undefined, 0), 50, "a subject the garden no longer has: its points");
  assert.equal(v.minutesGrown(50, [0, 0, 0, 0, 0, 0, 0], 7), 50, "seen more than a week ago: its points");
  assert.equal(v.minutesGrown(50, [0, 0, 0, 0, 0, 0, 0], 0), 1, "never no time at all");
  assert.equal(v.minutesGrown(0.4, [10, 0, 0, 0, 0, 0, 0], 0), 1);
  assert.equal(v.branchText("Economics", 1000, 1050, 0.2, 45), "Economics branch grew for 45m.");
  assert.equal(v.branchText("Economics", 100, 400, UNITS, 45), "Economics branch grew 20 cells.", "a cell or more is told in cells, whatever the minutes");

  const empty = v.newsOf(base, UNITS, now);
  assert.deepEqual(empty, { since: "Since yesterday 21:40", lines: [], more: 0, inbox: "" });
  const full: News = {
    ...base,
    plants: [
      { species: "moonflower", rarity: "rare", isNew: true },
      { species: "clover", rarity: "common", isNew: false },
    ],
    branches: [
      { subjectId: "a", name: "Economics", color: "#A63A2B", from: 100, to: 400 },
      { subjectId: "b", name: "Chinese B", color: "#2F4A8A", from: 100, to: 104 },
    ],
    animals: ["snail", "rabbit"],
    freezesUsed: 1,
    streakEnded: 6,
    inbox: 3,
  };
  const card = v.newsOf(full, UNITS, now);
  assert.deepEqual(
    card.lines.map((l) => l.text),
    ["New species: Moonflower. Rare.", "Planted a clover.", "Economics branch grew 20 cells.", "Chinese B branch grew for 4m.", animalsNote(["snail", "rabbit"])],
    "new species, plants, branches, then animals, and the cut at 6 lines with the inbox's",
  );
  assert.equal(card.more, 2, "the freeze and the streak are the 2 more");
  assert.equal(card.inbox, "3 sessions to review");
  assert.equal(card.lines.length + (card.inbox ? 1 : 0), v.NEWS_LINES, "6 lines at most, the inbox's among them");
  assert.deepEqual(card.lines[0], { kind: "plant", text: "New species: Moonflower. Rare.", fresh: true });
  assert.deepEqual(card.lines[2], { kind: "branch", text: "Economics branch grew 20 cells.", color: "#A63A2B" });
  const noInbox = v.newsOf({ ...full, inbox: 0 }, UNITS, now);
  assert.equal(noInbox.lines.length, 6);
  assert.equal(noInbox.more, 1);
  assert.deepEqual(noInbox.lines[5], { kind: "freeze", text: "A streak freeze covered a missed day." });
  const six = v.newsOf({ ...full, inbox: 0, streakEnded: null }, UNITS, now);
  assert.equal(six.lines.length, 6, "exactly 6 lines are all shown");
  assert.equal(six.more, 0);
  const decor = v.newsOf({ ...base, animals: ["cat"], decor: ["bench", "lantern"], freezesUsed: 1 }, UNITS, now);
  assert.deepEqual(
    decor.lines,
    [
      { kind: "animals", text: animalNote("cat") },
      { kind: "decor", text: "New in the garden: a bench and a lantern." },
      { kind: "freeze", text: "A streak freeze covered a missed day." },
    ],
    "the decorations are one line, after the animals and before the freeze",
  );
  const tail = v.newsOf({ ...base, freezesUsed: 2, streakEnded: 12, inbox: 1 }, UNITS, now);
  assert.deepEqual(tail.lines.map((l) => l.text), ["2 streak freezes covered missed days.", "Your 12-day streak ended."]);
  assert.equal(tail.inbox, "1 session to review");
  assert.equal(v.newsOf({ ...base, streakEnded: 0 }, UNITS, now).lines.length, 0, "a streak of no days did not end");
  const small = v.newsOf(full, UNITS, now, 3);
  assert.equal(small.lines.length, 2, "a card with room for 3 lines keeps one for the inbox");
  assert.equal(small.more, 5);
  assert.equal(small.inbox, "3 sessions to review");
  assert.equal(v.newsOf(full, UNITS, now, 99).lines.length, 5, "never more than 6 lines, whatever room is offered");
  assert.equal(v.newsOf(full, UNITS, now, 0).lines.length, 1, "never a card with no line");
  assert.equal(v.moreText(3), "and 3 more");
  assert.equal(v.newsSaid(card), "What's new: 8 things. Escape closes it.");
  assert.equal(v.newsSaid(v.newsOf({ ...base, inbox: 1 }, UNITS, now)), "What's new: 1 thing. Escape closes it.");
  // A branch that grew less than a cell is told by the subject's real minutes since the garden was seen (yesterday 21:40: yesterday and today).
  const slow: News = { ...base, branches: [{ subjectId: "b", name: "Chinese B", color: "#2F4A8A", from: 1000, to: 1050 }] };
  assert.equal(v.newsOf(slow, 0.2, now).lines[0].text, "Chinese B branch grew for 50m.", "with no minutes to go by, its points");
  assert.equal(v.newsOf(slow, 0.2, now, 6, { b: [30, 15, 60, 0, 0, 0, 0] }).lines[0].text, "Chinese B branch grew for 45m.");
  assert.equal(v.newsOf(slow, 0.2, now, 6, { a: [5, 0, 0, 0, 0, 0, 0] }).lines[0].text, "Chinese B branch grew for 50m.", "another subject's minutes are not its own");
  // How the card makes itself known.
  assert.equal(v.newsEntrance(true, false, false), "focus", "able to show as the news comes, it takes focus and is read out");
  assert.equal(v.newsEntrance(true, false, true), "say", "someone typing keeps their place and is told");
  assert.equal(v.newsEntrance(false, false, false), "wait", "no room yet (a panel, a small window): told at once that it waits");
  assert.equal(v.newsEntrance(false, false, true), "wait");
  assert.equal(v.newsEntrance(false, true, false), "say", "a card that shows later never takes focus from what the user is doing");
  assert.equal(v.newsEntrance(true, true, false), "say");
  assert.equal(v.newsWaiting(card), "What's new: 8 things. They show when there is room.");
  assert.equal(v.newsWaiting(v.newsOf({ ...base, inbox: 1 }, UNITS, now)), "What's new: 1 thing. It shows when there is room.");
  assert.equal(v.newsWaiting(v.newsOf(full, UNITS, now, 3)), v.newsWaiting(card), "a card cut short for room still counts everything");
  assert.deepEqual(v.NEWS_SHAPES[0], { size: 0, cap: v.NEWS_LINES }, "the first shape tried is the whole card");
  for (let i = 1; i < v.NEWS_SHAPES.length; i++) {
    const a = v.NEWS_SHAPES[i - 1];
    const b = v.NEWS_SHAPES[i];
    assert.ok(b.cap < a.cap || (b.cap === a.cap && b.size > a.size), "each shape after is narrower, or shorter");
  }
  for (const line of [...card.lines.map((l) => l.text), card.inbox, v.moreText(2), card.since]) assert.ok(!/[\u2014\u2013]/.test(line), "no dashes in the card's words");
  ok("the what's-new card lists plants, branches, animals, freezes and streaks, 6 lines at most");

  // Where a card may stand.
  const A = { x: 0, y: 0, w: 10, h: 10 };
  assert.equal(v.near(A, { x: 10, y: 0, w: 5, h: 5 }), false, "touching edges do not overlap");
  assert.equal(v.near(A, { x: 9, y: 9, w: 5, h: 5 }), true);
  assert.equal(v.near(A, { x: 14, y: 0, w: 5, h: 5 }, 5), true, "inside the gap counts");
  assert.equal(v.near(A, { x: 15, y: 0, w: 5, h: 5 }, 5), false);
  assert.equal(v.around([]), undefined);
  assert.deepEqual(v.around([A, { x: 20, y: -5, w: 5, h: 10 }]), { x: 0, y: -5, w: 25, h: 15 });
  const WIN = { x: 0, y: 0, w: 100, h: 80 };
  assert.deepEqual(v.fitted({ x: 10, y: 10, w: 20, h: 20 }, 5, WIN), { x: 5, y: 5, w: 30, h: 30 });
  assert.deepEqual(v.fitted({ x: 90, y: 70, w: 30, h: 30 }, 5, WIN), { x: 85, y: 65, w: 15, h: 15 }, "cut to the window");
  assert.equal(v.fitted({ x: 200, y: 0, w: 10, h: 10 }, 5, WIN), undefined, "nothing of it is in the window");

  const room = { x: 60, y: 80, w: 1000, h: 560 };
  const size = { w: 280, h: 200 };
  const corners = v.cornerPlaces(room, size);
  assert.deepEqual(corners, [{ x: 780, y: 440 }, { x: 60, y: 440 }, { x: 780, y: 80 }, { x: 60, y: 80 }], "bottom right first, then bottom left, top right, top left");
  assert.deepEqual(v.cornerPlaces({ x: 0, y: 0, w: 200, h: 500 }, size), [], "a card wider than the room has no place");
  assert.deepEqual(v.placeCard(size, corners, [], 10), { x: 780, y: 440, clear: true });
  const crown = { x: 300, y: 0, w: 600, h: 500 };
  assert.deepEqual(v.placeCard(size, corners, [crown], 10), { x: 60, y: 440, clear: false }, "every corner touches the crown: the least covered, and not clear");
  const lean = { x: 500, y: 100, w: 500, h: 500 };
  assert.deepEqual(v.placeCard(size, corners, [lean], 10), { x: 60, y: 440, clear: true }, "the first corner the tree does not reach");
  assert.deepEqual(v.placeCard(size, corners, [lean], 10, { x: 60, y: 80 }), { x: 60, y: 80, clear: true }, "a clear place already held is kept");
  assert.deepEqual(v.placeCard(size, corners, [lean], 10, { x: 780, y: 440 }), { x: 60, y: 440, clear: true }, "a held place that is no longer clear is left");
  assert.deepEqual(v.placeCard(size, corners, [lean], 10, { x: 5, y: 5 }), { x: 60, y: 440, clear: true }, "a held place that is no longer a place is forgotten");
  assert.deepEqual(v.placeCard(size, corners, [{ x: 340, y: 440, w: 10, h: 10 }], 0), { x: 780, y: 440, clear: true });
  assert.equal(v.placeCard(size, corners, [{ x: 0, y: 0, w: 2000, h: 2000 }], 10)?.clear, false);
  assert.equal(v.placeCard(size, [], [], 10), undefined, "no place, no card");
  // The gap is kept: a tree 9 px from a corner's card spoils that corner, 10 px away does not.
  assert.equal(v.placeCard(size, [corners[0]], [{ x: 700, y: 440, w: 71, h: 50 }], 10)?.clear, false);
  assert.equal(v.placeCard(size, [corners[0]], [{ x: 700, y: 440, w: 70, h: 50 }], 10)?.clear, true);

  const win = { x: 12, y: 12, w: 1076, h: 696 };
  const tip = { w: 316, h: 220 };
  const railBox = { x: 4, y: 4, w: 44, h: 712 };
  assert.deepEqual(v.besidePlaces(win, tip, railBox, 16)[0], { x: 64, y: 12 }, "right of the rail, kept inside the window");
  const composerBox = { x: 204, y: 642, w: 692, h: 72 };
  assert.deepEqual(v.besidePlaces(win, tip, composerBox, 16), [{ x: 392, y: 406 }], "only above the composer is there room, centred on it");
  const middle = { x: 500, y: 300, w: 100, h: 100 };
  assert.deepEqual(v.besidePlaces(win, tip, middle, 16), [{ x: 616, y: 300 }, { x: 168, y: 300 }, { x: 392, y: 64 }, { x: 392, y: 416 }], "right, left, above, below");
  assert.deepEqual(v.besidePlaces({ x: 0, y: 0, w: 300, h: 200 }, tip, middle, 16), [], "a window smaller than the card");
  for (const place of v.besidePlaces(win, tip, middle, 16)) {
    assert.equal(v.near({ ...place, ...tip }, middle, 15), false, "a card beside a thing never covers it");
    assert.ok(place.x >= win.x && place.y >= win.y && place.x + tip.w <= win.x + win.w && place.y + tip.h <= win.y + win.h, "and stays in the window");
  }
  ok("a card stands in the first place clear of what it must not cover, and says so when there is none");

  // The tour.
  assert.equal(v.TOUR.length, 4);
  assert.deepEqual(v.TOUR.map((t) => t.target), ["tree", "composer", "rail", "plants"], "the tree, the composer, the rail and sidebar, plants and the inbox");
  for (const step of v.TOUR) {
    assert.ok(step.title.length > 0 && step.title.length <= 24, `${step.title} is a short title`);
    assert.ok(step.text.length <= 180, `${step.title} is said shortly`);
    assert.ok(!/[\u2014\u2013]/.test(step.title + step.text), "no dashes in the tour's words");
  }
  assert.equal(v.TOUR_DONE, "tour.done");
  assert.equal(v.tourWanted("0", false), true, "onboarding leaves it owed");
  assert.equal(v.tourWanted("1", false), false, "finished or skipped, it does not come back");
  assert.equal(v.tourWanted(undefined, false), false, "a garden from before P7 is not shown it unasked");
  assert.equal(v.tourWanted("1", true), true, "Settings can ask for it again");
  assert.equal(v.tourWanted(undefined, true), true);
  assert.equal(v.tourMove(0, "next"), 1);
  assert.equal(v.tourMove(2, "next"), 3);
  assert.equal(v.tourMove(3, "next"), "done", "Next on the last step ends it");
  assert.equal(v.tourMove(3, "back"), 2);
  assert.equal(v.tourMove(0, "back"), 0, "Back on the first step stays");
  assert.equal(v.tourSaid(0), `Step 1 of 4. Your tree. ${v.TOUR[0].text}`);
  assert.equal(v.tourSaid(3), `Step 4 of 4. Plants and the Inbox. ${v.TOUR[3].text}`);
  assert.equal(v.tourSaid(4), "");
  // With a session of the user's own running the composer is its timer: the second step says so, and says nothing of typing or Start.
  assert.equal(v.tourSteps(false), v.TOUR);
  const during = v.tourSteps(true);
  assert.deepEqual(during.map((t) => t.target), v.TOUR.map((t) => t.target), "the same 4 things are pointed at");
  assert.deepEqual(during.filter((t, i) => t !== v.TOUR[i]).map((t) => t.target), ["composer"], "only the composer's step is said otherwise");
  assert.ok(!/\bStart\b|Type /.test(during[1].text) && /Stop/.test(during[1].text), "the timer bar has no box to type in and no Start");
  assert.ok(during[1].title.length <= 24 && during[1].text.length <= 180 && !/[\u2014\u2013]/.test(during[1].title + during[1].text));
  const pinned = v.tourSteps(false, true);
  assert.deepEqual(pinned.filter((t, i) => t !== v.TOUR[i]).map((t) => t.target), ["rail"], "a pinned sidebar is told of as it stands");
  assert.ok(!/[Rr]est the pointer/.test(pinned[2].text) && pinned[2].text.length <= 180);
  assert.equal(v.tourSteps(true, true).filter((t, i) => t !== v.TOUR[i]).length, 2);
  assert.equal(v.tourSaid(1, during), `Step 2 of 4. Your session. ${during[1].text}`);
  assert.equal(v.scrimShape(100, 80, []), "polygon(evenodd, 0px 0px, 100px 0px, 100px 80px, 0px 80px, 0px 0px)", "nothing pointed at dims the whole window");
  assert.equal(
    v.scrimShape(100, 80, [{ x: 10.4, y: 20, w: 30, h: 40 }]),
    "polygon(evenodd, 0px 0px, 100px 0px, 100px 80px, 0px 80px, 0px 0px, 10px 20px, 10px 60px, 40px 60px, 40px 20px, 10px 20px, 0px 0px)",
    "a hole is walked out to, round and back",
  );
  assert.equal(v.scrimShape(100, 80, [A, A]).split(", ").length, 1 + 5 + 6 + 6 - 1 + 1, "every hole adds 6 points");
  ok("the tour has 4 steps, is owed after onboarding only, and ends on the last Next");

  // The recovery page.
  const damaged = v.recoveryView({ kind: "damaged", reason: "The garden's file is damaged.", backup: { date: "2026-12-22" } });
  assert.equal(damaged.title, "Tilth could not open your garden");
  assert.equal(damaged.reason, "The garden's file is damaged.", "why, in the store's own words");
  assert.deepEqual(damaged.choices.map((c) => [c.action, c.label, c.primary]), [
    ["quit", "Quit", false],
    ["new", "Start a new garden", false],
    ["restore", "Restore the backup from 22 Dec 2026", true],
  ]);
  assert.ok(damaged.notes.some((n) => n.includes("kept under a new name") && n.includes("never deleted")), "it says what happens to the file");
  assert.ok(damaged.notes[0].includes("22 Dec 2026") && damaged.notes[0].includes("without anything studied since"), "and what a backup holds");
  const fresh = damaged.choices[1];
  assert.deepEqual(fresh.confirm, {
    title: "Start a new garden?",
    text: "It starts empty, with a new tree. The file that would not open is kept under a new name, and so is the backup.",
    yes: "Start a new garden",
    no: "Go back",
  });
  assert.equal(damaged.choices[2].confirm, undefined, "restoring asks nothing more");
  const bare = v.recoveryView({ kind: "damaged", reason: "The garden's file is damaged.", backup: null });
  assert.deepEqual(bare.choices.map((c) => [c.action, c.primary]), [["quit", false], ["new", true]], "no backup, no Restore");
  assert.equal(bare.notes[0], "There is no backup that opens.");
  assert.equal(bare.choices[1].confirm?.text, "It starts empty, with a new tree. The file that would not open is kept under a new name.", "a new garden is asked about all the same");
  const busy = v.recoveryView({ kind: "busy", reason: "Another program is using the garden's file.", backup: { date: "2026-12-22" } });
  assert.deepEqual(busy.choices.map((c) => [c.action, c.label, c.primary]), [["quit", "Quit", false], ["again", "Try again", true]], "busy: try again or quit, whatever backups there are");
  assert.ok(busy.notes[0].includes("nothing was changed or moved"));
  assert.ok(busy.choices.every((c) => c.confirm === undefined));
  const newer = v.recoveryView({ kind: "newer", reason: "This garden was made by a newer Tilth. Update Tilth to open it.", backup: { date: "2026-12-22" } });
  assert.equal(newer.title, "This garden needs a newer Tilth");
  assert.deepEqual(newer.choices.map((c) => c.action), ["quit"], "a newer garden is left alone: Quit only");
  assert.ok(newer.notes[0].includes("left exactly as it is"));
  for (const view of [damaged, bare, busy, newer]) {
    assert.equal(view.choices.filter((c) => c.primary).length, view === newer ? 0 : 1, "one way on stands out, and never Quit");
    assert.equal(view.choices[0].action, "quit", "Quit is always there, first");
    for (const text of [view.title, ...view.notes, ...view.choices.map((c) => c.label)]) assert.ok(!/[\u2014\u2013]/.test(text), "no dashes on the recovery page");
  }
  // Once the page has opened the garden, which garden it is, is said: the page itself goes without a word.
  assert.equal(v.openedText("restore", { kind: "damaged", reason: "The garden's file is damaged.", backup: { date: "2026-12-22" } }), "The backup from 22 Dec 2026 is open.");
  assert.equal(v.openedText("again", { kind: "busy", reason: "Another program is using the garden's file.", backup: null }), "Your garden is open.");
  assert.equal(v.openedText("restore", { kind: "damaged", reason: "The garden's file is damaged.", backup: null }), "Your garden is open.", "no backup named, none claimed");
  assert.equal(v.openedText("new", { kind: "damaged", reason: "The garden's file is damaged.", backup: null }), "", "a new garden's first question speaks for itself");
  assert.equal(v.workingText("restore"), "Restoring the backup. This can take a few seconds.");
  assert.equal(v.workingText("new"), "Starting a new garden. This can take a few seconds.");
  assert.equal(v.workingText("again"), "Trying again. This can take a few seconds.");
  assert.equal(v.failureText("There is no backup to restore.", "The garden's file is damaged."), "There is no backup to restore.", "a failure is said in the store's words");
  assert.equal(v.failureText("The garden's file is damaged.", "The garden's file is damaged."), "Tilth tried, and the garden still would not open.", "but not the reason over again");
  assert.equal(v.failureText("  ", "The garden's file is damaged."), "Tilth tried, and the garden still would not open.");
  assert.deepEqual(v.workingCells(0, 6, 2), [true, true, false, false, false, false]);
  assert.deepEqual(v.workingCells(1, 6, 2), [false, true, true, false, false, false]);
  assert.deepEqual(v.workingCells(5, 6, 2), [true, false, false, false, false, true], "the run goes round the end");
  assert.deepEqual(v.workingCells(6, 6, 2), v.workingCells(0, 6, 2));
  for (let t = 0; t < 30; t++) assert.equal(v.workingCells(t, 14, 4).filter(Boolean).length, 4, "the run keeps its length");
  ok("the recovery page offers what each fault allows, and asks before a new garden");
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
    startSubjectId: phys.id,
    settings: {},
    today: { date: "2026-12-23", focusedS: 72 * 60, goalS: 7200, streakDay: false },
    streak: { current: 6, best: 9, freezeLeft: 1 },
    goals: [120, 120, 120, 120, 120, 60, 60],
    plants: [],
    unlocks: [],
    animalsMax: 3,
    visit: null,
    stretchS: 0,
    inboxCount: 0,
    tracker: { on: true, available: true, titles: "on" },
    ...more,
  });
  const session = (more: Partial<Session> = {}): Session => ({ id: "x1", subjectId: econ.id, startedAt: NOW, focusedS: 0, points: 0, source: "manual", idleS: 0, distractedS: 0, state: null, ...more });

  // Whose growth the picture shows.
  assert.equal(W.watched(garden())?.id, phys.id, "at rest: the live subject studied last, never an archived one");
  assert.equal(W.watched(garden({ openSession: session() }))?.id, econ.id, "in a session: its subject");
  assert.equal(W.watched(garden({ openSession: session({ subjectId: fresh.id }) }))?.id, fresh.id, "a subject never studied before is watched from its first second");
  assert.equal(W.watched(garden({ openSession: session({ source: "auto", subjectId: null }) }))?.id, phys.id, "an unsorted tracked session leaves the one studied last");
  assert.equal(W.watched(garden({ subjects: [fresh], startSubjectId: null })), undefined, "nothing studied yet: none");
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
  assert.equal(W.faceOf(garden({ subjects: [fresh], totalPoints: 0 }), 0).name, W.UNSTUDIED_TEXT);
  assert.equal(W.faceOf(garden({ subjects: [fresh], totalPoints: 32 }), 0).name, W.UNPICKED_TEXT, "studied, but the subject is archived or gone");
  assert.equal(W.faceOf(garden({ subjects: [fresh] }), 0).picture, "The tree");
  ok("the widget at rest: the subject studied last, today against its goal, a met goal, a rest day, an empty garden");

  const early = W.faceOf(garden({ openSession: session({ focusedS: 120 }), tracker: { on: false, available: false, titles: "on" } }), 125);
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
  const clocked = W.faceOf(garden({ openSession: session({ focusedS: 840, state: "idle" }), tracker: { on: false, available: true, titles: "on" } }), 840);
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
  assert.equal(W.swaying(garden({ openSession: session({ state: "idle" }), tracker: { on: false, available: true, titles: "on" } }), false), true, "the clock drives it");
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
    startSubjectId: phys.id,
    settings: {},
    today: { date: "2026-12-23", focusedS: 31 * 60, goalS: 7200, streakDay: false },
    streak: { current: 0, best: 0, freezeLeft: 1 },
    goals: [120, 120, 120, 120, 120, 60, 60],
    plants: [],
    unlocks: [],
    animalsMax: 3,
    visit: null,
    stretchS: 0,
    inboxCount: 0,
    tracker: { on: true, available: true, titles: "on" },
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
  const none = W.faceOf(garden({ subjects: [chem], totalPoints: 0 }), 0);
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

// ---- P8: a Mac (src/ui/mac-rules.ts, src/ui/webkit-rules.ts) ----
import * as M from "../src/ui/mac-rules.ts";
import { macWebKit } from "../src/ui/webkit-rules.ts";
import { AUTOSTART_NOTE, AUTOSTART_NOTE_NO_TRAY, AUTOSTART_UNAVAILABLE, NO_TRAY_NOTE } from "../src/ui/settings-rules.ts";

{
  // The words. Windows and Linux read exactly what they read before P8.
  assert.deepEqual([M.trayWord(false), M.trayWord(true)], ["tray", "menu bar"]);
  assert.deepEqual([M.altWord(false), M.altWord(true)], ["Alt", "Option"]);
  assert.deepEqual([M.closeLabel(false), M.closeLabel(true)], ["Close to the tray", "Close to the menu bar"]);
  assert.equal(M.noTrayNote(false), NO_TRAY_NOTE);
  assert.equal(M.noTrayNote(true), "There is no menu bar icon on this computer, so closing the window quits Tilth.");
  assert.equal(M.autostartNote({ available: true }, true, false), AUTOSTART_NOTE);
  assert.equal(M.autostartNote({ available: true }, false, false), AUTOSTART_NOTE_NO_TRAY);
  assert.equal(M.autostartNote({ available: false }, true, false), AUTOSTART_UNAVAILABLE);
  assert.equal(M.autostartNote({ available: true }, true, true), "Tilth starts with your computer, hidden in the menu bar.");
  assert.equal(M.autostartNote({ available: true }, false, true), AUTOSTART_NOTE_NO_TRAY);
  assert.equal(M.autostartNote({ available: false, move: true }, true, true), "Move Tilth to Applications first.", "a Mac's Tilth in a folder that does not stay (spec 2.8)");
  assert.equal(M.autostartNote({ available: false, move: true }, false, true), "Move Tilth to Applications first.");
  assert.equal(M.autostartNote({ available: false }, true, true), AUTOSTART_UNAVAILABLE, "a debug build on a Mac: moving it would not help");
  assert.equal(M.loginLede(true, false), "Tilth can start with your computer and wait in the tray, so study is noticed without opening it first.");
  assert.equal(M.loginLede(true, true), "Tilth can start with your computer and wait in the menu bar, so study is noticed without opening it first.");
  assert.equal(M.loginLede(false, true), M.loginLede(false, false));
  for (const mac of [true, false]) {
    for (const text of [M.closeLabel(mac), M.noTrayNote(mac), M.autostartNote({ available: true }, true, mac), M.loginLede(true, mac)]) {
      assert.equal(/\btray\b/.test(text), !mac, `"${text}"`);
      assert.equal(/menu bar/.test(text), mac, `"${text}"`);
    }
  }
  ok("a Mac says menu bar where Windows says tray, and Option where it says Alt");

  // Window titles: who is asked, where the row shows, and what it says.
  assert.deepEqual(
    (["on", "off", "lost"] as const).map((t) => [M.titlesStepWanted(true, t), M.titlesStepWanted(false, t)]),
    [[false, false], [true, false], [true, false]],
    "onboarding asks on a Mac that cannot read titles, and nowhere else",
  );
  assert.deepEqual(
    (["on", "off", "lost"] as const).map((t) => [M.titlesRowShown(true, t), M.titlesRowShown(false, t), M.titlesRowShown(undefined, t)]),
    [[true, false, false], [true, true, true], [true, true, true]],
    "Rules has the row on a Mac, and hides it on Windows and Linux, where titles are always on",
  );
  const LISTS = ["accessibility", "control", "override", undefined] as const;
  for (const l of LISTS) assert.match(M.titlesNote("on", l), /^Rules on titles work\./);
  assert.match(M.titlesNote("off", undefined), /^Off\. .*match nothing/);
  assert.match(M.titlesNote("lost", undefined), /^Off\. .*match nothing/);
  assert.notEqual(M.titlesNote("off", undefined), M.titlesNote("lost", undefined));
  assert.equal(M.restartNote(null), "");
  assert.equal(M.restartNote(undefined), "");
  assert.equal(M.restartNote({ source: "manual" }), "Your session ends when Tilth restarts.");
  assert.equal(M.restartNote({ source: "auto" }), "The tracked session ends when Tilth restarts.");
  assert.deepEqual([M.lostNoteDue("lost", false), M.lostNoteDue("lost", true), M.lostNoteDue("off", false), M.lostNoteDue("on", false)], [true, false, false, false]);
  // What the step must say (spec 2.8): what it is for, macOS's name for it and what macOS says of it, the front window only, nothing kept, no hands.
  const said = [M.titlesLede(undefined), ...M.TITLES_POINTS, M.TITLES_WITHOUT].join(" ");
  for (const must of [/any browser/, /Accessibility/, /control this computer/, /only the title of the window in front/, /No title is kept/, /never types, clicks or reads pages/, /app names still work/, /sessions you start still count/]) assert.match(said, must);
  // The list by all its names, the way in for a Tilth that is not on it, and the restart as what is left to try.
  for (const must of [/under Accessibility/, /Device Control and Data Access/, /System & App Protection Override/, /At Any Time/, /plus button/, /within seconds/, /If not, restart Tilth\.$/]) assert.match(M.titlesAsked(undefined), must);
  // Where this macOS is known, its one name and no other, and picking apps only where macOS lets them be picked.
  const NAMES = { accessibility: "Accessibility", control: "Device Control and Data Access", override: "System & App Protection Override" };
  for (const l of ["accessibility", "control", "override"] as const) {
    for (const text of [M.titlesLede(l), M.titlesAsked(l)]) assert.deepEqual(Object.values(NAMES).filter((n) => text.includes(n)), [NAMES[l]], `"${text}"`);
    assert.match(M.titlesAsked(l), /plus button.*within seconds\. If not, restart Tilth\.$/);
    assert.deepEqual([/At Any Time/.test(M.titlesAsked(l)), /only theirs/.test(M.titlesNote("on", l))], [l === "override", l === "override"]);
  }
  // From macOS 27.3 the permission can be there for some apps alone, and "On" must not promise the others.
  assert.match(M.titlesNote("on", undefined), /If you picked apps .* only theirs/);
  // A lost permission may still show as on in System Settings, for the build before an update: only taking that entry out brings it back.
  assert.equal(M.titlesRowAsked("off", "control"), M.titlesAsked("control"));
  assert.ok(M.titlesRowAsked("lost", "control").startsWith(M.titlesAsked("control")));
  assert.match(M.titlesRowAsked("lost", "control"), /minus button and add it again/);
  // The line that says what to do next is read out only if it was there, empty, before it filled: out of sight, but never display: none.
  const empty = /#shell :is\(\.ob-asked, \.titles-row \.hint\)\.none \{([^}]*)\}/.exec(readFileSync(new URL("../src/ui/titles.css", import.meta.url), "utf8"));
  assert.ok(empty, "titles.css has a rule for the empty line");
  assert.ok(!/display|visibility/.test(empty[1]) && /position: absolute/.test(empty[1]));
  // UI copy: plain, no em dashes, no emoji.
  const copy = [said, M.TITLES_TITLE, M.TITLES_GIVEN, M.TITLES_OPEN, M.TITLES_RESTART, M.TITLES_LATER, M.TITLES_LOST_NOTE, M.AUTOSTART_MOVE, ...(["on", "off", "lost"] as const).flatMap((t) => LISTS.flatMap((l) => [M.titlesNote(t, l), M.titlesRowAsked(t, l), M.titlesLede(l)]))];
  for (const text of copy) assert.match(text, /^[\x20-\x7e]+$/, `"${text}"`);
  ok("window titles: asked for on a Mac alone, with what the permission is and is not");

  // A pinch: fingers twice as far apart come twice as close, and a scale that is no number moves nothing.
  assert.equal(M.pinchDist(12, 1), 12);
  assert.equal(M.pinchDist(12, 2), 6);
  assert.equal(M.pinchDist(12, 0.5), 24);
  assert.deepEqual([0, -1, Number.NaN, Number.POSITIVE_INFINITY].map((scale) => M.pinchDist(12, scale)), [12, 12, 12, 12]);
  ok("a pinch zooms by how far the fingers spread");

  // Which web view needs the click-to-focus help: a Mac's own, not Chrome there, not WebKit on Linux, not Windows.
  const UA = {
    tauriMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
    safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    chromeMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    webview2: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    webkitGtk: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    chromeLinux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    ipad: "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  };
  assert.deepEqual(
    Object.fromEntries(Object.entries(UA).map(([name, ua]) => [name, macWebKit(ua)])),
    { tauriMac: true, safari: true, chromeMac: false, webview2: false, webkitGtk: false, chromeLinux: false, ipad: false },
  );
  ok("only a Mac's own web view is set up as one");
}

// ---- Blocking that says when it cannot work (src/ui/blocking-rules.ts) ----
import * as B from "../src/ui/blocking-rules.ts";

{
  const seeded = JSON.parse(readFileSync(new URL("../assets/seeds.json", import.meta.url), "utf8")) as {
    allowlist: { label: string; match: "app" | "title"; pattern: string; flag?: "manual" | "mapped" }[];
    blocklist: { label: string; match: "app" | "title"; pattern: string; flag?: "manual" | "mapped" }[];
  };
  const seeds: Rule[] = [...seeded.allowlist.map((e) => ({ ...e, kind: "allow" as const })), ...seeded.blocklist.map((e) => ({ ...e, kind: "block" as const }))].map(
    (e, i) => ({ id: `r${i}`, kind: e.kind, matchOn: e.match, pattern: e.pattern, label: e.label, subjectId: null, enabled: true, flag: e.flag ?? null, sort: i }),
  );
  const all = { tracking: true, available: true, lockin: true, titles: "on" as const, rules: seeds };
  const off = (r: Rule): Rule => ({ ...r, enabled: false });
  const appsOf = seeds.filter((r) => r.kind !== "block" || r.matchOn === "app");
  const titlesOf = seeds.filter((r) => r.kind !== "block" || r.matchOn === "title");

  // All in place: it works, there is nothing to fix, and the composer says nothing.
  assert.deepEqual(B.blockingStatus(all), { works: true, why: null, text: B.BLOCKING_WORKS, toTitles: false, cue: false });

  // Where the user picks the apps Tilth reads (macOS 27.3), titles are "on" with a browser left out: sites are not promised in every browser.
  const some = { ...all, picked: true };
  assert.deepEqual(B.blockingStatus(some), { works: true, why: null, text: B.BLOCKING_PICKED, toTitles: false, cue: false });
  assert.match(B.BLOCKING_PICKED, /only in browsers macOS lets Tilth read\.$/);
  assert.equal(B.blockingStatus({ ...some, rules: appsOf }).text, B.BLOCKING_WORKS, "apps are told by their names, whatever was picked");
  assert.equal(B.blockingStatus({ ...some, lockin: false }).text, B.BLOCKING_LOCKIN_OFF_PICKED);
  assert.equal(B.blockingStatus({ ...some, lockin: false, rules: appsOf }).text, B.BLOCKING_LOCKIN_OFF);
  assert.equal(B.blockingStatus({ ...some, titles: "off" }).text, B.blockingAppsOnly("off"), "with no title at all, that comes first");
  assert.deepEqual((["accessibility", "control", "override", undefined] as const).map(M.appsPicked), [false, false, true, true]);
  // The panel asks for it on a Mac alone, and does not promise more while the desktop is not read yet.
  assert.match(readFileSync(new URL("../src/ui/rules.tsx", import.meta.url), "utf8"), /picked: mac && appsPicked\(/);

  // One reason at a time, the nearest first: Tracking, this computer, Lock-in, the list, and only then the titles.
  const worst = { tracking: false, available: false, lockin: false, titles: "off" as const, rules: [] as Rule[] };
  assert.equal(B.blockingStatus(worst).why, "tracker-off");
  assert.equal(B.blockingStatus({ ...worst, tracking: true }).why, "unavailable");
  assert.equal(B.blockingStatus({ ...worst, tracking: true, available: true }).why, "lockin-off");
  assert.equal(B.blockingStatus({ ...worst, tracking: true, available: true, lockin: true }).why, "empty");
  assert.equal(B.blockingStatus({ ...all, titles: "off", rules: seeds.map(off) }).why, "all-off");
  assert.equal(B.blockingStatus({ ...all, titles: "off" }).why, "titles");
  // The allowlist does not count as something to block, and neither does a subject's keyword rule.
  assert.equal(B.blockingStatus({ ...all, rules: seeds.filter((r) => r.kind === "allow") }).why, "empty");
  assert.equal(B.blockingStatus({ ...all, rules: [{ kind: "map", matchOn: "title", enabled: true }] }).why, "empty");
  // Each has its own sentence, and none of them is the titles' doing: no way to their row, and nothing at the composer.
  for (const [input, why, text] of [
    [{ ...all, tracking: false }, "tracker-off", B.BLOCKING_TRACKER_OFF],
    [{ ...all, available: false }, "unavailable", B.BLOCKING_UNAVAILABLE],
    [{ ...all, lockin: false }, "lockin-off", B.BLOCKING_LOCKIN_OFF],
    [{ ...all, rules: [] }, "empty", B.BLOCKING_EMPTY],
    [{ ...all, rules: seeds.map(off) }, "all-off", B.BLOCKING_ALL_OFF],
  ] as const) {
    assert.deepEqual(B.blockingStatus(input), { works: false, why, text, toTitles: false, cue: false }, text);
  }
  ok("blocking: it works, or the one nearest reason it does not");

  // Titles that cannot be read (a Mac without the permission): sites are never blocked, apps still are.
  for (const titles of ["off", "lost"] as const) {
    const both = B.blockingStatus({ ...all, titles });
    assert.deepEqual(both, { works: true, why: "titles", text: B.blockingAppsOnly(titles), toTitles: true, cue: true }, "apps still block, sites do not");
    const sites = B.blockingStatus({ ...all, titles, rules: titlesOf });
    assert.deepEqual(sites, { works: false, why: "titles", text: B.blockingNoTitles(titles), toTitles: true, cue: true }, "only rules on titles: nothing blocks");
    const apps = B.blockingStatus({ ...all, titles, rules: appsOf });
    assert.deepEqual(apps, { works: true, why: "titles", text: B.blockingAppsFine(titles), toTitles: true, cue: false }, "only rules on apps: all of them block");
    // A rule on titles that is turned off waits for nothing.
    assert.equal(B.blockingStatus({ ...all, titles, rules: seeds.map((r) => (r.kind === "block" && r.matchOn === "title" ? off(r) : r)) }).cue, false);
    // With Lock-in off as well, rules on titles do not pause focus either: the line does not say that they do, and has the way out. The composer keeps quiet.
    const unlocked = { ...all, titles, lockin: false };
    assert.deepEqual(B.blockingStatus(unlocked), { works: false, why: "lockin-off", text: B.lockinOffAppsOnly(titles), toTitles: true, cue: false });
    assert.deepEqual(B.blockingStatus({ ...unlocked, rules: titlesOf }), { works: false, why: "lockin-off", text: B.lockinOffNoTitles(titles), toTitles: true, cue: false });
    assert.match(B.lockinOffAppsOnly(titles), /Only apps pause focus/);
    assert.match(B.lockinOffNoTitles(titles), /do not pause focus/);
    assert.equal(B.blockingStatus({ ...unlocked, rules: appsOf }).text, B.BLOCKING_LOCKIN_OFF, "rules on apps do pause focus");
    // With no rule turned on nothing pauses focus, whatever the titles.
    for (const t of ["on", titles] as const) for (const none of [[], seeds.map(off)]) assert.deepEqual(B.blockingStatus({ ...unlocked, titles: t, rules: none }), { works: false, why: "lockin-off", text: B.BLOCKING_LOCKIN_OFF_NO_RULE, toTitles: false, cue: false });
    for (const text of [both.text, sites.text, apps.text]) assert.match(text, titles === "lost" ? /macOS no longer allows\.$/ : /macOS has not allowed yet\.$/);
  }
  // What the status says is what the classifier does: with no title to read, a seed that names a site is not a distraction and one that names an app is.
  const untitled = (app: string) => classify({ app, title: "", idleS: 0 }, seeds, 120, true).state;
  const titled = (app: string, title: string) => classify({ app, title, idleS: 0 }, seeds, 120, true).state;
  assert.equal(titled("Google Chrome", "cats - YouTube"), "distract");
  assert.equal(untitled("Google Chrome"), "neutral", "a browser with no title read is no rule's");
  assert.equal(untitled("Discord"), "distract", "an app is still told by its name");
  assert.ok(seeds.some((r) => r.kind === "block" && r.matchOn === "title") && seeds.some((r) => r.kind === "block" && r.matchOn === "app"), "the seeds hold both kinds");
  ok("blocking without window titles: apps only, and the way to the row");

  // The composer's line: only where nobody chose it. Never where titles can be read (every Windows and Linux computer), never with Tracking or Lock-in
  // switched off, not before the rules are read, not once put away, and not while something else speaks over the composer.
  const garden = (titles: "on" | "off" | "lost", settings: Record<string, string> = {}, tracker: { on?: boolean; available?: boolean } = {}) =>
    B.blockingOf({ tracker: { on: tracker.on ?? true, available: tracker.available ?? true, titles }, settings });
  assert.deepEqual(garden("off"), { tracking: true, available: true, lockin: true, titles: "off" });
  assert.equal(garden("off", { "lockin.on": "0" }).lockin, false);
  assert.equal(garden("off", { "lockin.on": "1" }).lockin, true);
  assert.deepEqual(
    [garden("on"), garden("off"), garden("lost"), garden("off", { "lockin.on": "0" }), garden("off", {}, { on: false }), garden("off", {}, { available: false })].map(B.cueMayApply),
    [false, true, true, false, false, false],
    "the rules are read for the composer only where its line could show",
  );
  const cue = (titles: "on" | "off" | "lost", rules: readonly B.BlockRule[] = seeds, settings: Record<string, string> = {}) => B.blockingStatus({ ...garden(titles, settings), rules });
  assert.equal(B.cueShown(cue("off"), false, false), true);
  assert.equal(B.cueShown(cue("lost"), false, false), true);
  assert.equal(B.cueShown(cue("on"), false, false), false, "titles are read: nothing to say");
  assert.equal(B.cueShown(cue("off", seeds, { "lockin.on": "0" }), false, false), false, "Lock-in was switched off on purpose");
  assert.equal(B.cueShown(B.blockingStatus({ ...garden("off", {}, { on: false }), rules: seeds }), false, false), false, "Tracking was switched off on purpose");
  assert.equal(B.cueShown(cue("off", appsOf), false, false), false, "no rule waits for a title");
  assert.equal(B.cueShown(cue("off", []), false, false), false);
  assert.equal(B.cueShown(undefined, false, false), false, "the rules are not read yet");
  assert.equal(B.cueShown(cue("off"), true, false), false, "put away until Tilth starts again");
  assert.equal(B.cueShown(cue("off"), false, true), false, "something else is speaking there");
  // Read out once, and not at all where the launch's own note has already said the permission is gone.
  assert.equal(B.cueSaid("off"), "Sites cannot be blocked yet. Rules has the way.");
  assert.equal(B.cueSaid("lost"), "");
  assert.equal(B.cueSaid("on"), "");
  assert.notEqual(B.cueText("off"), B.cueText("lost"));
  ok("the composer's line: on a Mac without titles alone, and never where blocking was switched off");

  // UI copy: plain, short, no em dashes, no emoji; "cannot", as everywhere else in the shell.
  const blockCopy = [
    B.BLOCKING_WORKS,
    B.BLOCKING_PICKED,
    B.BLOCKING_LOCKIN_OFF_PICKED,
    B.BLOCKING_LOCKIN_OFF_NO_RULE,
    B.BLOCKING_TRACKER_OFF,
    B.BLOCKING_UNAVAILABLE,
    B.BLOCKING_LOCKIN_OFF,
    B.BLOCKING_EMPTY,
    B.BLOCKING_ALL_OFF,
    B.CUE_FIX,
    B.CUE_HIDE,
    B.STATUS_FIX,
    ...(["off", "lost"] as const).flatMap((t) => [B.blockingAppsFine(t), B.blockingAppsOnly(t), B.blockingNoTitles(t), B.lockinOffAppsOnly(t), B.lockinOffNoTitles(t), B.cueText(t), B.cueSaid("off")]),
  ];
  for (const text of blockCopy) {
    assert.match(text, /^[\x20-\x7e]+$/, `"${text}"`);
    assert.doesNotMatch(text, /n't|--/, `"${text}"`);
    assert.ok(text.length <= 100, `"${text}" is one short sentence or two`);
  }
  for (const t of ["off", "lost"] as const) assert.ok(B.cueText(t).length <= 30, "the composer's line is a few words");
  // The row the status and the composer's line point at is the one titles.tsx draws, and the slip is the one every card leaves room for.
  assert.ok(readFileSync(new URL("../src/ui/titles.tsx", import.meta.url), "utf8").includes("titles-row"));
  assert.ok(readFileSync(new URL("../src/ui/rules.tsx", import.meta.url), "utf8").includes('".rules-panel .titles-row"'));
  const page = (file: string): string => readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8");
  assert.ok(page("blocking.tsx").includes('class="tracking block-cue"'));
  // The permission takes buttons away that may have focus: each place keeps it, and the row is no longer lit. WebKit sends no focusout for either.
  assert.match(page("titles.tsx"), /useFocusKept\(ctl, given, /, "the row's buttons");
  assert.match(page("titles.tsx"), /if \(given\) onLeave\?\.\(\);/, "the row's light");
  assert.match(page("blocking.tsx"), /useFocusKept\(slip, !shown, toComposer\)/, "the composer's slip");
  assert.match(page("blocking.tsx"), /useFocusKept\(box, !status\.toTitles, /, "the Blocklist's button");
  assert.ok(readFileSync(new URL("../src/ui/shell.css", import.meta.url), "utf8").includes("#shell:has(.tracking) .panel"), "cards leave room for a slip over the composer");
  ok("blocking's words are plain and short");
}

// ---- lucky visitors (spec 2.15): the composer's line, the notes and the Collection's part (lucky-rules.ts) ----

import * as L from "../src/ui/lucky-rules.ts";
import { type Visit, VISITOR_CATALOG } from "../src/state/visitor-rules.ts";
import { COUNT_FROM_S } from "../src/state/garden-rules.ts";
import { NOTE_MAX as LUCKY_NOTE_MAX, plantNote as plainPlantNote, queueNote as queueLucky } from "../src/ui/shell-rules.ts";
import type { Rarity as LuckyRarity } from "../src/state/types.ts";
{
  const MIN = 60;
  const visit = (visitor: string, luck: number, plantsLeft = 3, arrivedAt = 1_000): Visit => ({ visitor, arrivedAt, leavesAt: arrivedAt + 24 * 3_600_000, plantsLeft, luck });
  const hare = visit("gold-hare", 2);
  const fox = visit("silver-fox", 3);
  const stag = visit("white-stag", 4);
  /** A session the user started, `mins` minutes in, that began with `prior` minutes of stretch behind it; the garden was read `stale` seconds ago. */
  const running = (mins: number, prior = 0, v: Visit | null = null, stale = 0): L.LuckyInput => {
    const secs = Math.round(mins * MIN);
    const focusedS = Math.max(0, secs - stale);
    return { visit: v, stretchS: prior * MIN + focusedS, session: { focusedS, secs } };
  };
  const text = (i: L.LuckyInput): string | null => L.luckyLine(i)?.text ?? null;

  // The catalogue this copy is written for: the three, at 2, 3 and 4 hours, each for the same plants and hours (the "how" sentence says them once).
  assert.deepEqual(VISITOR_CATALOG.visitors.map((v) => [v.id, v.afterMinutes, v.luck]), [["gold-hare", 120, 2], ["silver-fox", 180, 3], ["white-stag", 240, 4]]);
  assert.ok(VISITOR_CATALOG.visitors.every((v) => v.plants === 3 && v.hours === 24), "every visitor stays for the same plants and hours");

  // Words.
  assert.equal(L.visitorName("gold-hare"), "Gold hare");
  assert.equal(L.visitorName("moon_moth"), "Moon moth", "an id the catalogue does not know reads as its own words");
  assert.equal(L.luckText(2), "luck x2");
  assert.deepEqual([3, 2, 1, 0].map(L.plantsLeftText), ["3 plants left", "2 plants left", "1 plant left", "0 plants left"]);
  assert.deepEqual([1, 59, 60, 61, 48 * MIN, 59 * MIN + 1, 60 * MIN, 72 * MIN, 120 * MIN].map(L.inText), ["1 min", "1 min", "1 min", "2 min", "48 min", "1h 00m", "1h 00m", "1h 12m", "2h 00m"], "time to go is told to the minute above");
  assert.deepEqual([120, 180, 240, 150, 45].map(L.afterText), ["2 h in a row", "3 h in a row", "4 h in a row", "2 h 30 min in a row", "45 min in a row"]);
  ok("lucky visitors: names, luck, plants left and times in words");

  // The line. Nothing to say where no visitor is here and none is on its way: no session, a tracked one (no `session`), or past the last mark.
  assert.equal(L.luckyLine({ visit: null, stretchS: 0, session: null }), null, "no session, no visitor: no line");
  assert.equal(L.luckyLine({ visit: null, stretchS: 100 * MIN, session: null }), null, "a stretch that waits between sessions counts down to nothing");
  assert.equal(L.luckyLine(running(250)), null, "past the last visitor's mark with none here: no line");
  assert.equal(L.luckyLine(running(30, 230)), null, "the same when the stretch began before this session");
  // On its way.
  assert.deepEqual(L.luckyLine(running(0)), { text: "Gold hare in 2h 00m", more: "", here: false, on: 0, label: "Gold hare in 2h 00m. About lucky visitors" });
  assert.deepEqual(L.luckyLine(running(72)), { text: "Gold hare in 48 min", more: "", here: false, on: 4, label: "Gold hare in 48 min. About lucky visitors" });
  assert.equal(text(running(72, 0, null, 45)), "Gold hare in 48 min", "between two reads of the garden the timer's own seconds carry the stretch on");
  assert.equal(text(running(72.5, 0, null, 59)), "Gold hare in 48 min", "to the minute above");
  assert.equal(text(running(119)), "Gold hare in 1 min");
  assert.equal(text(running(119.99)), "Gold hare in 1 min");
  assert.equal(text(running(20, 52)), "Gold hare in 48 min", "a stretch goes on across a Stop and a new Start");
  assert.equal(text(running(150)), "Silver fox in 30 min", "after the hare has come and gone, the fox is next");
  assert.equal(text(running(200)), "White stag in 40 min");
  // A session counts from its 10th minute, and a visitor waits for that.
  assert.equal(text(running(1, 118)), "Gold hare in 9 min", "a mark passed before the session counts is kept until it does");
  assert.equal(text(running(5, 119)), "Gold hare in 5 min", "passed already, it still waits for the 10th minute");
  assert.equal(text(running(9.99, 119)), "Gold hare in 1 min");
  assert.equal(text(running(5, 100)), "Gold hare in 15 min", "a mark further off than the 10th minute is counted down to as ever");
  assert.equal(text(running(5, 178, hare)), "Gold hare here: luck x2, 3 plants left");
  assert.equal(L.luckyLine(running(5, 178, hare))?.more, "Silver fox in 5 min");
  // Due: the mark is passed and the garden has not been read since. The next read brings it.
  assert.deepEqual(L.luckyLine(running(120, 0, null, 30)), { text: "Gold hare is on its way", more: "", here: false, on: L.LUCKY_CELLS, label: "Gold hare is on its way. About lucky visitors" });
  assert.equal(text(running(121, 0, null, 60)), "Gold hare is on its way");
  assert.equal(text(running(120 + L.ON_ITS_WAY_S / 60, 0)), "Silver fox in 59 min", "one that has come and gone is not said to be coming");
  assert.equal(text(running(10, 115, null, 0)), "Gold hare is on its way", "at the 10th minute of a session that passed the mark");
  // Here.
  assert.deepEqual(L.luckyLine(running(120.1, 0, hare)), {
    text: "Gold hare here: luck x2, 3 plants left",
    more: "Silver fox in 1h 00m",
    here: true,
    on: 0,
    label: "Gold hare here: luck x2, 3 plants left. Silver fox in 1h 00m. About lucky visitors",
  });
  assert.equal(L.luckyLine(running(180, 0, hare, 20))?.more, "Silver fox is on its way");
  assert.deepEqual(L.luckyLine({ visit: visit("silver-fox", 3, 1), stretchS: 0, session: null }), {
    text: "Silver fox here: luck x3, 1 plant left",
    more: "",
    here: true,
    on: null,
    label: "Silver fox here: luck x3, 1 plant left. About lucky visitors",
  });
  assert.equal(L.luckyLine(running(245, 0, stag))?.more, "", "past the last mark nothing more is on its way");
  // A weaker one than the one here would change nothing: it is not counted down to. One as strong would stay as long again, so it is.
  assert.equal(L.luckyLine(running(15, 0, stag))?.more, "White stag in 3h 45m");
  assert.equal(L.luckyLine(running(15, 0, fox))?.more, "Silver fox in 2h 45m");
  assert.equal(L.luckyLine(running(15, 0, hare))?.more, "Gold hare in 1h 45m");
  assert.equal(L.luckyLine(running(121, 0, stag, 60))?.more, "White stag in 1h 59m", "nor is a weaker one said to be on its way");
  // Through a whole stretch, second by second where it matters: always one short plain line, the meter in step, never backwards within a mark.
  let lastOn = -1;
  let lastMark = "";
  for (let secs = 0; secs < 240 * MIN; secs += 7) {
    const line = L.luckyLine({ visit: null, stretchS: secs - (secs % 60), session: { focusedS: secs - (secs % 60), secs } });
    assert.ok(line, `a line ${secs} s into a stretch`);
    assert.match(line.text, /^(Gold hare|Silver fox|White stag) (in (\d+ min|\dh \d\dm)|is on its way)$/);
    assert.ok(line.text.length <= 28 && line.on !== null && line.on >= 0 && line.on <= L.LUCKY_CELLS);
    const who = line.text.slice(0, 9);
    if (who === lastMark && !line.text.endsWith("way")) assert.ok(line.on >= lastOn, "the meter only fills toward a visitor");
    if (line.text.endsWith("way")) assert.equal(line.on, L.LUCKY_CELLS, "full when it is due");
    else assert.ok(line.on < L.LUCKY_CELLS, "never full before it is due");
    lastOn = line.on;
    lastMark = who;
  }
  for (const v of [hare, fox, stag]) for (const left of [1, 2, 3]) for (const mins of [0, 30, 150, 239, 300]) {
    const line = L.luckyLine(running(mins, 0, { ...v, plantsLeft: left }));
    assert.ok(line && line.here && line.text.length <= 44, `"${line?.text}" fits a slip`);
    for (const t of [line.text, line.more, line.label]) assert.match(t, /^[\x20-\x7e]*$/, `"${t}" is plain`);
    assert.ok(line.label.startsWith(line.text) && line.label.endsWith("About lucky visitors"), "the button says the line, then what it opens");
  }
  assert.equal(L.liveStretchS(running(72, 30, null, 45)), 102 * MIN, "the live stretch is the read one and the seconds since");
  assert.equal(COUNT_FROM_S, 600);
  ok("lucky visitors: the composer's line (on its way with a meter, due, here with what is next), the 10th minute, a stretch across sessions, nothing when there is nothing");

  // Notes: one that came or went since the last read. Nothing on the first read.
  assert.deepEqual(L.visitNotes(undefined, hare), [], "a visitor found on the first read is not news");
  assert.deepEqual(L.visitNotes(undefined, null), []);
  assert.deepEqual(L.visitNotes(null, null), []);
  assert.deepEqual(L.visitNotes(null, hare), ["A gold hare has come. Luck x2 for 3 plants."]);
  assert.deepEqual(L.visitNotes(hare, hare), [], "still here: no note");
  assert.deepEqual(L.visitNotes(hare, { ...hare, plantsLeft: 2 }), [], "a plant planted is not a coming");
  assert.deepEqual(L.visitNotes(hare, fox), ["A silver fox has come. Luck x3 for 3 plants."], "a stronger one in its place: one note, and none for the one that gave way");
  assert.deepEqual(L.visitNotes(fox, stag), ["A white stag has come. Luck x4 for 3 plants."]);
  assert.deepEqual(L.visitNotes(hare, visit("gold-hare", 2, 3, 9_000_000)), ["A gold hare has come. Luck x2 for 3 plants."], "the same one come again is a coming");
  assert.deepEqual(L.visitNotes(null, { ...hare, plantsLeft: 2 }), ["A gold hare has come. Luck x2 for 2 plants."], "read after its first plant, it says what it still has");
  assert.deepEqual(L.visitNotes(null, { ...stag, plantsLeft: 1 }), ["A white stag has come. Luck x4 for 1 plant."]);
  assert.deepEqual(L.visitNotes(hare, null), ["The gold hare has gone."]);
  assert.deepEqual(L.visitNotes(stag, null), ["The white stag has gone."]);
  for (const v of VISITOR_CATALOG.visitors) {
    for (const left of [1, 2, 3]) {
      const came = L.visitorCameNote({ visitor: v.id, luck: v.luck, plantsLeft: left });
      assert.ok(came.length <= LUCKY_NOTE_MAX, `"${came}" fits a note`);
      assert.match(came, /^[\x20-\x7e]+$/);
    }
    assert.ok(L.visitorGoneNote(v.id).length <= LUCKY_NOTE_MAX);
  }
  // Its coming waits with the plants' notes, ahead of the others.
  const waiting = queueLucky(queueLucky(queueLucky([], "A", 1), "A snail has come to the garden.", 2), L.visitNotes(null, hare)[0], 3, { first: true });
  assert.deepEqual(waiting.map((n) => n.text), ["A", "A gold hare has come. Luck x2 for 3 plants.", "A snail has come to the garden."]);

  // A plant that luck had a hand in: rare or better, or the first of its species. Any other plant, and any without luck, gets the plain note.
  const plant = (species: string, rarity: LuckyRarity, isNew: boolean, luck: number) => ({ species, rarity, isNew, luck });
  assert.equal(L.luckyPlantNote(plant("moonflower", "rare", false, 2)), "Lucky find: Moonflower. Rare.");
  assert.equal(L.luckyPlantNote(plant("moonflower", "rare", true, 2)), "Lucky find: Moonflower. Rare. New species.");
  assert.equal(L.luckyPlantNote(plant("starbloom", "epic", false, 4)), "Lucky find: Starbloom. Epic.");
  assert.equal(L.luckyPlantNote(plant("clover", "common", true, 3)), "Lucky find: Clover. Common. New species.", "luck favours species not found yet");
  assert.equal(L.luckyPlantNote(plant("clover", "common", false, 3)), null, "a common plant found before is not a find");
  assert.equal(L.luckyPlantNote(plant("fern", "uncommon", false, 4)), null);
  assert.equal(L.luckyPlantNote(plant("moonflower", "rare", true, 1)), null, "without luck the plain note stands");
  assert.equal(L.luckyPlantNote(plant("phoenix-lily", "legendary", true, 1)), null, "a legendary comes from a milestone, never from luck");
  assert.equal(plainPlantNote(plant("moonflower", "rare", true, 1)), "New species: Moonflower. Rare.");
  for (const s of SPECIES_CATALOG.species) {
    // A legendary is never planted with luck (Planted.luck is 1 for it).
    if (s.rarity === "legendary") continue;
    for (const isNew of [false, true]) {
      const note = L.luckyPlantNote(plant(s.id, s.rarity as LuckyRarity, isNew, 2));
      if (note === null) continue;
      assert.ok(note.length <= LUCKY_NOTE_MAX, `"${note}" fits a note`);
      assert.match(note, /^Lucky find: [A-Z][a-z ]+\. (Common|Uncommon|Rare|Epic|Legendary)\.( New species\.)?$/);
      assert.equal(note.endsWith("New species."), isNew, "a first of its species says so");
    }
  }
  // A name too long for both keeps the find and its rarity.
  const long = { species: [{ id: "x", name: "Midsummer night orchid", rarity: "uncommon", weight: 1 }] } as unknown as Parameters<typeof L.luckyPlantNote>[1];
  assert.equal(L.luckyPlantNote(plant("x", "uncommon", true, 2), long), "Lucky find: Midsummer night orchid. Uncommon.");
  ok("lucky visitors: notes for a coming and a going (none on the first read, one when a stronger one takes over), and a lucky find, all within a note");

  // The Collection's part.
  const now = new Date(2026, 11, 24, 15, 0).getTime();
  assert.deepEqual(L.luckyRows(null, now), [
    { id: "gold-hare", name: "Gold hare", after: "2 h in a row", luck: "luck x2", here: "" },
    { id: "silver-fox", name: "Silver fox", after: "3 h in a row", luck: "luck x3", here: "" },
    { id: "white-stag", name: "White stag", after: "4 h in a row", luck: "luck x4", here: "" },
  ]);
  const until = (y: number, m: number, d: number, h: number, min: number): Visit => ({ ...visit("silver-fox", 3, 2), leavesAt: new Date(y, m, d, h, min).getTime() });
  assert.deepEqual(L.luckyRows(until(2026, 11, 25, 14, 5), now).map((r) => r.here), ["", "2 plants left, goes tomorrow at 14:05", ""], "only the one that is here says what it has left");
  assert.equal(L.goesText(new Date(2026, 11, 24, 23, 10).getTime(), now), "goes at 23:10");
  assert.equal(L.goesText(new Date(2026, 11, 25, 0, 0).getTime(), now), "goes tomorrow at 00:00");
  assert.equal(L.goesText(new Date(2026, 11, 26, 9, 0).getTime(), now), "goes 26 Dec at 09:00");
  assert.equal(L.goesText(new Date(2027, 0, 1, 9, 0).getTime(), new Date(2026, 11, 31, 10, 0).getTime()), "goes tomorrow at 09:00", "over the year's end");
  assert.deepEqual([0, 59, 60, 72 * MIN, 130 * MIN].map(L.stretchText), ["", "", "1m in a row now", "1h 12m in a row now", "2h 10m in a row now"]);
  const how = L.luckyHow();
  assert.equal(
    how,
    "Study that long in sessions you start, with no break over 10 minutes (1 minute after a blocked app), and one comes: rare, epic and new species are likelier for your next 3 plants, or 24 hours.",
  );
  assert.equal(how.split(". ").length, 1, "how it works is one sentence");
  assert.match(how, /^[\x20-\x7e]+\.$/);
  assert.ok(L.luckyHow({ ...VISITOR_CATALOG, breakMinutes: 5, slipMinutes: 2 }).includes("no break over 5 minutes (2 minutes after a blocked app)"), "its numbers are the catalogue's");
  ok("lucky visitors: the Collection's part (the three, the one here with what it has left and when it goes, how it works in one sentence)");

  // The page: the line is the slip every card leaves room for, a button and no live region; it gives way to the blocking cue, to what a session came
  // to and to the tour; the composer shows it in both its states, and the Collection has the part.
  const page = readFileSync(new URL("../src/ui/lucky.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/ui/lucky.css", import.meta.url), "utf8");
  const composer = readFileSync(new URL("../src/ui/composer.tsx", import.meta.url), "utf8");
  assert.ok(page.includes('"tracking lucky here" : "tracking lucky"'), "the line is the composer's slip");
  assert.ok(page.includes("<button ref={el}") && page.includes("aria-label={line.label}"), "it is a button that says the whole line");
  assert.doesNotMatch(page, /role="(status|alert|timer)"|aria-live/, "no live region: the minutes change in silence");
  assert.doesNotMatch(page, /style=\{/, "no inline style");
  assert.ok(css.includes(".composer:has(.block-cue) .lucky") && css.includes("#shell:has(.result, .tour) .lucky"), "it gives way to the blocking cue, a result and the tour");
  assert.doesNotMatch(css, /color-mix|@container/, "nothing Safari 16.0 lacks");
  assert.equal(composer.split("<LuckySlip ").length - 1, 2, "the composer shows it in the timer bar and at the picker");
  assert.match(composer, /<LuckySlip garden=\{garden\} secs=\{secs\} busy=\{error !== ""\} \/>/, "in the timer bar it gives way to an error");
  assert.match(composer, /<LuckySlip garden=\{garden\} secs=\{null\} busy=\{showList \|\| linkOpen \|\| fresh \|\| error !== "" \|\| tracking !== undefined\} \/>/, "at the picker it is quiet while anything else speaks there");
  assert.ok(readFileSync(new URL("../src/ui/panels.tsx", import.meta.url), "utf8").includes("<LuckyPart garden={garden} head={luckyHead} />"), "the Collection has the part");
  const shellPage = readFileSync(new URL("../src/ui/shell.tsx", import.meta.url), "utf8");
  assert.ok(shellPage.includes("visitNotes(before, garden.visit)") && shellPage.includes("luckyPlantNote(p) ?? plantNote(p)"), "the shell queues the notes");
  // The rule that hides the line under the blocking cue outweighs the one that lays it out (an id each, and more behind it).
  assert.match(readFileSync(new URL("../src/ui/lucky.css", import.meta.url), "utf8"), /#shell \.composer:has\(\.block-cue\) \.lucky \{\s*display: none;/, "the blocking cue has the place");
  // So has the line of a session locked to a link (2.16): it says the way out.
  const linkCss = readFileSync(new URL("../src/ui/link.css", import.meta.url), "utf8");
  assert.match(linkCss, /#shell \.composer:has\(\.link-cue\) \.lucky \{\s*display: none;/, "the link lock's line has the place");
  // With nothing being studied the clock alone ends a visitor's stay and a stretch, so the garden is read again.
  const leaves = { visitor: "gold-hare", arrivedAt: 0, leavesAt: 1000, plantsLeft: 2, luck: 2 };
  assert.deepEqual([999, 1000].map((now) => L.visitDue({ visit: leaves, stretchS: 0, openSession: null }, now)), [false, true]);
  assert.equal(L.visitDue({ visit: null, stretchS: 6000, openSession: null }, 0), true, "a stretch that waits may lapse");
  assert.equal(L.visitDue({ visit: null, stretchS: 0, openSession: null }, 0), false);
  assert.equal(L.visitDue({ visit: leaves, stretchS: 6000, openSession: {} as import("../src/state/types.ts").Garden["openSession"] }, 5000), false, "a session's own ticks have it read");
  ok("lucky visitors: the line is a quiet button over the composer, with no live region, and gives way");
}

// A visitor's note takes the place of one still waiting; the note showing stays, and other notes keep their turn.
{
  const hare = "A gold hare has come. Luck x2 for 3 plants.";
  const fox = "A silver fox has come. Luck x3 for 3 plants.";
  let q = queueNote([], "Planted a clover.", 1, { first: true });
  q = queueNote(q, hare, 2, { first: true, visit: true });
  q = queueNote(q, GOAL_MET_TEXT, 3);
  q = queueNote(q, fox, 4, { first: true, visit: true });
  assert.deepEqual(q.map((x) => x.text), ["Planted a clover.", fox, GOAL_MET_TEXT], "a waiting visitor's note gives way to the next one");
  let showing = queueNote([], hare, 1, { first: true, visit: true });
  showing = queueNote(showing, fox, 2, { first: true, visit: true });
  assert.deepEqual(showing.map((x) => x.text), [hare, fox], "the note showing is never dropped");
  showing = queueNote(showing, "The silver fox has gone.", 3, { visit: true });
  assert.deepEqual(showing.map((x) => x.text), [hare, "The silver fox has gone."], "nor does a coming wait behind once it has gone");
  console.log("  ok  lucky visitors: a visitor's note still waiting gives way to the next; the one showing stays");
}

// ---- A session locked to a link (src/ui/link-rules.ts, 2.16) ----
import * as K from "../src/ui/link-rules.ts";
import { hotkeyRows as rowsOf } from "../src/state/desktop-rules.ts";

{
  const keys = rowsOf({}, true)[3].keys;
  assert.equal(keys, "Cmd+Opt+Shift+U");
  const on = { phase: "on", browser: "Google Chrome", away: false, stuck: false, lost: false, returns: 0, keys } as const;
  const offNow = { ...on, phase: "off", keys: "" } as const;
  assert.equal(K.isLocked(undefined), false);
  assert.equal(K.isLocked(offNow), false);
  for (const phase of ["waiting", "on", "unlocked"] as const) assert.equal(K.isLocked({ ...on, phase }), true, phase);

  // Before Start: the site is named, never the whole link, and a front page stands for its site.
  const essay = "docs.google.com/document/d/abc/edit?tab=t.0";
  assert.equal(K.siteOf(essay), "docs.google.com");
  assert.equal(K.siteOf("https://www.example.com/a"), "example.com");
  assert.equal(K.siteOf("essay plan"), "");
  assert.equal(K.linkButton(""), K.LINK_LABEL);
  assert.equal(K.linkButton(essay), "Locked to docs.google.com when you start");
  assert.deepEqual([K.isFront("example.com"), K.isFront("example.com/a"), K.isFront("no")], [true, false, false]);
  assert.equal(K.linkNote("essay plan", false, keys), K.NOT_A_LINK);
  assert.ok(K.linkNote(essay, false, keys).startsWith("This page and those under it count."));
  assert.ok(K.linkNote(essay, true, keys).startsWith("Any page of docs.google.com counts."));
  assert.ok(K.linkNote("example.com", false, keys).startsWith("Any page of example.com counts."));
  for (const text of ["", essay]) assert.ok(K.linkNote(text, false, keys).endsWith(`until you press ${keys} or stop the session.`), "the way out is said before Start");
  assert.ok(K.linkNote("", false, "").endsWith("until you stop the session."));

  // While it runs: one thing to do at most, and unlocking is never a button.
  const said = [
    { ...on },
    { ...on, returns: 1 },
    { ...on, returns: 3 },
    { ...on, phase: "unlocked" as const },
    { ...on, phase: "waiting" as const },
    { ...on, phase: "waiting" as const, stuck: true },
    { ...on, phase: "waiting" as const, lost: true, browser: null },
  ];
  const lines = said.map(K.linkLine);
  assert.deepEqual(lines.map((l) => l.button?.action ?? null), [null, null, null, "relock", "here", "here", null]);
  assert.deepEqual(lines.map((l) => l.tone), ["held", "held", "held", "open", "wait", "wait", "wait"]);
  assert.equal(lines[0].text, `Locked to your link. ${keys} unlocks.`);
  assert.ok(lines[1].text.endsWith("Brought back once.") && lines[2].text.endsWith("Brought back 3 times."));
  assert.equal(K.linkSaid(said[0]), K.linkSaid(said[2]), "being brought back is not read out each time");
  assert.equal(K.linkSaid(offNow), "");
  for (const l of lines) assert.ok(l.short.length <= 24, `"${l.short}" fits the widget`);

  const words = [
    ...lines.flatMap((l) => [l.text, l.short, l.button?.text ?? "Stop", l.button?.short ?? "Stop"]),
    ...["", essay, "example.com", "no"].flatMap((t) => [K.linkNote(t, false, keys), K.linkNote(t, true, ""), K.linkButton(t)]),
    ...K.SET_UP.steps, K.SET_UP.why, K.SET_UP.waits, K.SET_UP.button, K.readySaid("Brave"), K.BACK_TO_LINK, K.OVERLAY_RULE, K.overlayKeys(keys), K.STOP_FOCUS, K.STOP_MARK,
  ];
  for (const text of words) {
    assert.match(text, /^[\x20-\x7e]+$/, `"${text}"`);
    assert.doesNotMatch(text, /n't|--/, `"${text}"`);
  }
  // The slip names the folder the app shows, and the overlay's corner says what the widget's does.
  assert.ok(K.SET_UP.steps.some((s) => s.includes(/const FOLDER: &str = "([^"]+)"/.exec(readFileSync(new URL("../src-tauri/src/linksetup.rs", import.meta.url), "utf8"))![1])));
  assert.ok(readFileSync(new URL("../overlay.html", import.meta.url), "utf8").includes(`${K.STOP_MARK}</span>${K.STOP_FOCUS}</button>`));
  ok("a locked session says how it stands and which keys let go, with one thing to do at most");
}


// ---- One set of tokens (spec 2.9): a stylesheet that names a token nobody sets draws nothing there, and says nothing ----
{
  const src = new URL("../src/", import.meta.url);
  const sheets = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".css"))
    .map((f) => [f, readFileSync(new URL(f.replaceAll("\\", "/"), src), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")] as const);
  assert.ok(sheets.length >= 10 && sheets.some(([f]) => f === "tokens.css"), "the stylesheets are found");
  const setIn = (css: string): string[] => [...css.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)].map((m) => m[1]);
  // --c and --ci are a subject's colour and the ink on it, set from code (bits.tsx useColor).
  const known = new Set([...sheets.flatMap(([, css]) => setIn(css)), "--c", "--ci"]);
  for (const [file, css] of sheets) {
    for (const [, token, after] of css.matchAll(/var\((--[\w-]+)\s*([,)])/g)) assert.ok(after === "," || known.has(token), `${file} names ${token}, which nothing sets`);
  }
  // The widget and the overlay load tokens.css and their own sheet alone.
  const tokens = setIn(sheets.find(([f]) => f === "tokens.css")![1]);
  for (const page of ["widget.css", "overlay.css"]) {
    const css = sheets.find(([f]) => f === page)![1];
    const here = new Set([...tokens, ...setIn(css), "--c", "--ci"]);
    for (const [, token, after] of css.matchAll(/var\((--[\w-]+)\s*([,)])/g)) assert.ok(after === "," || here.has(token), `${page} names ${token}, which it does not load`);
  }
  // Night is drawn with a ruler: the only circles are a subject's dot and badge and what is made of them, and type is never heavier than its font goes.
  for (const [file, css] of sheets) {
    for (const [, weight] of css.matchAll(/font(?:-weight)?:\s*([89]\d\d)\b/g)) assert.fail(`${file} asks for type at ${weight}; IBM Plex Sans goes to 700`);
    for (const [, shadow] of css.matchAll(/box-shadow:\s*([^;]+);/g)) assert.doesNotMatch(shadow, /\b0 [1-9]\d*px [1-9]\d*px\b/, `${file} casts a shadow: ${shadow}`);
  }
  ok("every token a stylesheet names is set, the widget and the overlay name only what they load, and nothing casts a shadow");
}

console.log("check:shell passed");
