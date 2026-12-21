// check:shell: the app shell's pure rules (src/ui/shell-rules.ts, decision 40). Pure, so it runs in Node with no browser. Finding a subject as you type,
// "Add <name>", what Start starts, the sidebar's lists, where a dragged row lands and the ids sent to store.reorder, Alt+Arrow moves, the hover intent
// (a crossing pointer leaves it shut, a resting one opens it, the grace before it closes, held open by a menu, input or drag), the timer and minutes as
// text, onboarding's draft rows, the starter templates in assets/templates.json, and the daily goal's text, typed values, steppers and top line (P3).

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
import { checkGoal, cleanName, DEFAULT_GOALS, GOAL_MAX } from "../src/state/garden-rules.ts";
import type { Section, Subject } from "../src/state/types.ts";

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

console.log("check:shell passed");
