// Writes pkg/rules/vectors/stats.json (made-up rows in four zones and rows from the dev store's own samples) and stats-demo.json (the dev store's 200 days
// of history and its garden), each with what every view says of them.
// Run in blood/: node tools/vectors/stats.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { treeShape } from "../../../src/render/tree.ts";
import { DevStore } from "../../../src/state/dev-store.ts";
import { addDays, type Day, inTreeOrder, localDateOf } from "../../../src/state/garden-rules.ts";
import * as S from "../../../src/state/stats-rules.ts";
import type { Garden, StatsData, StatsSession } from "../../../src/state/types.ts";
import { hash32 } from "../../../src/world/world.ts";

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let draws = 0;
const unit = (): number => hash32(20270102, draws++) / 2 ** 32;
const below = (n: number): number => Math.floor(unit() * n);
const pick = <T>(list: readonly T[]): T => list[below(list.length)];

/** Each clock change of the zone as [from ms, offset s]. */
function spans(from: number, to: number): { from_ms: number; offset_s: number }[] {
  const offset = (ms: number): number => -new Date(ms).getTimezoneOffset() * 60;
  const out = [{ from_ms: from, offset_s: offset(from) }];
  for (let at = from; at < to; at += HOUR / 2) if (offset(at + HOUR / 2) !== offset(at)) out.push({ from_ms: at + HOUR / 2, offset_s: offset(at + HOUR / 2) });
  return out;
}

// ---- rows as text, one line each ----

const flag = (b: boolean): string => (b ? "1" : "0");
/** id;subject;source;open;start;end - start;focus;idle;distracted;day=secs,..;from:to:by,..;rule:at:answer:pressed,.. with times from the start. */
const sessionLine = (s: StatsSession): string =>
  [
    s.id, s.subjectId, s.source, flag(s.open), s.startedAt, s.endedAt - s.startedAt, s.focusedS, s.idleS, s.distractedS,
    s.days.map(([d, secs]) => `${d}=${secs}`).join(","),
    s.runs.map(([a, b, by]) => `${a - s.startedAt}:${b - s.startedAt}:${by ?? ""}`).join(","),
    s.blocks.map((b) => `${b.ruleId}:${b.at - s.startedAt}:${b.response ?? ""}:${b.respondedAt === null ? "" : b.respondedAt - s.startedAt}`).join(","),
  ].join(";");
const rowsOf = (d: StatsData) => ({
  now: d.now,
  today: d.today,
  sections: d.sections.map((s) => [s.id, s.name, s.sort, flag(s.deleted)].join(";")),
  subjects: d.subjects.map((s) => [s.id, s.sectionId ?? "", s.name, s.color, s.sort, flag(s.archived), flag(s.deleted), s.points].join(";")),
  rules: d.rules.map((r) => [r.id, r.label, flag(r.deleted)].join(";")),
  sessions: d.sessions.map(sessionLine),
  daily: d.daily.map((x) => [x.date, x.focusedS, x.goalS, flag(x.streakDay), flag(x.freezeUsed)].join(";")),
});

// ---- what each view says, one line each ----

const or = (x: unknown): string => (x === null || x === undefined ? "-" : String(x));
function fnv(text: string): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(text)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h;
}
const gridText = (grid: S.HourGrid): string => grid.flatMap((row, d) => row.flatMap((x, h) => (x === 0 ? [] : [`${d * 24 + h}=${x}`]))).join(" ");

function viewsOf(data: StatsData, q: S.StatsQuery, r: S.StatsRange): string[] {
  const o = S.overview(data, q, r);
  const by = S.bySubject(data, q, r);
  const t = S.trend(data, q, r);
  const l = S.lockin(data, q, r);
  const b = S.blocked(data, q, r);
  const h = S.rhythm(data, q, r);
  const d = S.distraction(data, q, r);
  const rec = S.records(data, q);
  const choices = S.filterChoices(data, q);
  const csv = [S.overviewCsv(o), S.subjectsCsv(by), S.sectionsCsv(by), S.trendCsv(t), S.calendarCsv(t), S.runsCsv(l), S.blockedRulesCsv(b), S.blockedDaysCsv(b), S.afterBlockedCsv(b), S.rhythmCsv(h), S.lostHoursCsv(d), S.lostSessionsCsv(d), S.recordsCsv(rec)];
  const long = (text: string): string => (text.length > 900 ? `#${fnv(text)}` : text);
  return [
    `choices ${choices.sections.map((s) => `${s.id}=${s.label}`).join(",")} | ${choices.subjects.map((s) => `${s.id}=${s.label}=${s.color}`).join(",")}`,
    `overview ${o.empty} ${o.totalS} ${o.sessions} ${or(o.averageS)} ${or(o.ratio)} ${o.today.focusedS} ${o.today.goalS} ${o.today.streakDay} ${o.streak.current} ${o.streak.best}`,
    `subjects ${by.empty} ${by.totalS} ${by.subjects.map((s) => `${s.id}=${s.label}=${s.color}=${s.section}=${s.deleted}=${s.focusedS}=${s.share}`).join(",")} | ${by.sections.map((s) => `${s.id}=${s.label}=${s.focusedS}=${s.share}`).join(",")}`,
    long(`trend ${t.empty} ${t.unit} ${t.points.map((p) => `${p.label}=${p.focusedS}=${or(p.average)}=${or(p.goalS)}`).join(",")}`),
    long(`days ${t.days.map((x) => `${x.date}=${x.focusedS}`).join(",")}`),
    `lockin ${l.empty} ${l.runs} ${l.longest ? `${l.longest.seconds} ${l.longest.startedAt} ${l.longest.day} ${l.longest.subject}` : "-"} ${l.bins.map((x) => x.count).join(",")} ${l.over25} ${l.over60} ${l.over90}`,
    `blocked ${b.empty} ${b.attempts} ${b.back} ${b.allow5} ${b.ignored} ${b.byRule.map((x) => `${x.id}=${x.label}=${x.attempts}=${x.back}=${x.allow5}=${x.ignored}`).join(",")} ${b.top.map((x) => x.id).join(",")} ${b.unit} ${b.reclaimedS} ${b.givenAwayS}`,
    long(`attempts ${b.byDay.map((x) => `${x.label}=${x.attempts}`).join(",")}`),
    `rhythm ${h.empty} ${h.best.map((x) => `${x.hour}=${x.label}=${x.focusedS}`).join(",")} ${h.hours.join(",")}`,
    long(`hours ${gridText(h.grid)}`),
    `distraction ${d.empty} ${d.idleS} ${d.distractedS} ${d.worst.map((x) => `${x.weekday}=${x.hour}=${x.label}=${x.lostS}`).join(",")}`,
    long(`lost ${d.sessions.map((s) => `${s.id}=${s.subject}=${s.color}=${s.startedAt}=${s.day}=${s.focusedS}=${s.idleS}=${s.distractedS}`).join(",")}`),
    long(`lost hours ${gridText(d.grid)}`),
    `records ${rec.empty} ${rec.longestSession ? `${rec.longestSession.id} ${rec.longestSession.subject} ${rec.longestSession.startedAt} ${rec.longestSession.day} ${rec.longestSession.focusedS}` : "-"} ${rec.bestDay ? `${rec.bestDay.date} ${rec.bestDay.focusedS}` : "-"} ${rec.bestWeek ? `${rec.bestWeek.from} ${rec.bestWeek.to} ${rec.bestWeek.focusedS}` : "-"} ${rec.longestStreak ? `${rec.longestStreak.days} ${rec.longestStreak.from} ${rec.longestStreak.to}` : "-"}`,
    `csv ${csv.map(fnv).join(" ")}`,
  ];
}

function caseOf(data: StatsData, queries: [S.StatsQuery, string?][]) {
  return {
    zone: spans(Math.min(...data.sessions.map((s) => s.startedAt), data.now) - DAY, data.now + DAY),
    rows: rowsOf(data),
    asks: queries.map(([q, term]) => {
      const r = S.resolveRange(data, q, term ?? "");
      return {
        ask: [q.range, q.from ?? "", q.to ?? "", q.sectionId ?? "*", q.subjectId ?? "*", q.source ?? "", term ?? ""].join(";"),
        range: r ? `${r.from} to ${r.to}` : "",
        views: r ? viewsOf(data, q, r) : [],
      };
    }),
  };
}

// ---- made-up rows ----

const RULES = [["r1", "YouTube", false], ["r2", "Discord", true], ["r3", "Chess, club", false], ["r4", "=sum", false], ["r5", "Chess, club", false], ["r6", "Reddit", false]] as const;
function madeUp(zone: string, endsAt: number): StatsData {
  process.env.TZ = zone;
  const today = localDateOf(endsAt);
  const sections = ["ca", "cb", "cc", "cd"].map((id, i) => ({ id, name: `Part ${id}`, sort: below(3), deleted: i === 3 || unit() < 0.2 }));
  const subjects = Array.from({ length: 7 }, (_, i) => ({
    id: `u${i}`, sectionId: unit() < 0.25 ? null : unit() < 0.1 ? "nowhere" : pick(sections).id, name: i === 2 ? "Ti\u1ebfng \"Vi\u1ec7t\"" : `Subject ${i}`, color: `#10203${i}`, sort: below(4), archived: unit() < 0.2, deleted: unit() < 0.3, points: below(900),
  }));
  const daily = new Map<Day, number>([[today, 0]]);
  const sessions: StatsSession[] = [];
  for (let n = 0; n < 34; n++) {
    // Most in the last 50 days, some up to 150 days back, a few at the very end (round the clock change).
    const back = n < 8 ? below(3 * DAY) : n < 27 ? below(50 * DAY) : below(150 * DAY);
    const startedAt = endsAt - 5 * HOUR - Math.floor(back / 1000) * 1000;
    const runs: [number, number, string | null][] = [];
    let at = startedAt + (unit() < 0.3 ? below(300) * 1000 : 0);
    for (let k = below(6); k > 0; k--) {
      const len = unit() < 0.12 ? 0 : (1 + below(unit() < 0.2 ? 7000 : 2400)) * 1000 + below(3) * 250;
      runs.push([at, at + len, pick(["idle", "distract", "sleep", "stop", null])]);
      at += len + below(900) * 1000;
    }
    const lastRun = runs.length ? runs[runs.length - 1][1] : startedAt + 900_000;
    const endedAt = Math.min(endsAt, pick([lastRun, at, Math.max(startedAt, lastRun - 60_000)]));
    const focusedS = Math.round(runs.reduce((sum, r) => sum + r[1] - r[0], 0) / 1000) || 600;
    const day = localDateOf(startedAt);
    const split = unit() < 0.25 && day < today ? below(focusedS) : 0;
    const days: [Day, number][] = split > 0 ? [[day, focusedS - split], [addDays(day, 1), split]] : [[day, focusedS]];
    for (const [d, secs] of days) daily.set(d, (daily.get(d) ?? 0) + secs);
    const blocks = Array.from({ length: unit() < 0.5 ? below(6) : 0 }, () => {
      const when = startedAt + below(Math.max(1, Math.floor((endedAt - startedAt) / 1000))) * 1000;
      const response = pick(["back", "allow5", "ignored", null] as const);
      return { ruleId: unit() < 0.1 ? "zz" : pick(RULES)[0], at: when, response, respondedAt: response === "back" || response === "allow5" ? (unit() < 0.15 ? null : when + below(60) * 1000) : null };
    }).sort((a, b) => a.at - b.at);
    const lost = unit() < 0.3;
    sessions.push({ id: `s${100 + n}`, subjectId: unit() < 0.06 ? "ghost" : pick(subjects).id, source: unit() < 0.4 ? "auto" : "manual", open: n === 0, startedAt, endedAt, focusedS, idleS: lost ? 0 : below(900), distractedS: lost ? 0 : below(700), days, runs, blocks });
  }
  sessions.sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
  for (let i = below(20); i > 0; i--) daily.set(addDays(today, -below(60)), daily.get(addDays(today, -i)) ?? 0);
  return {
    now: endsAt, today, sections, subjects,
    rules: RULES.map(([id, label, deleted]) => ({ id, label, deleted })),
    sessions,
    daily: [...daily].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, focusedS]) => {
      const goalS = pick([0, 20, 30, 30, 120]) * 60;
      return { date, focusedS, goalS, streakDay: goalS > 0 && focusedS >= goalS, freezeUsed: unit() < 0.08 };
    }),
  };
}
const asksFor = (data: StatsData): [S.StatsQuery, string?][] => {
  const back = (n: number): Day => addDays(data.today, -n);
  return [
    [{ range: "all" }],
    [{ range: "7d" }],
    [{ range: "30d", source: "manual" }],
    [{ range: "today" }],
    [{ range: "term", sectionId: data.sections[0].id }, back(60)],
    [{ range: "term" }, addDays(data.today, 1)],
    [{ range: "custom", from: back(2), to: back(1) }],
    [{ range: "custom", from: back(110), to: back(3), source: "auto" }],
    [{ range: "custom", from: back(1), to: back(2) }],
    [{ range: "all", sectionId: S.NO_SECTION }],
    [{ range: "all", subjectId: "u2", source: "manual" }],
    [{ range: "30d", sectionId: data.subjects[3].sectionId, subjectId: "u3" }],
  ];
};

const made = [
  madeUp("America/New_York", Date.UTC(2026, 2, 10, 2)),
  madeUp("America/New_York", Date.UTC(2026, 10, 2, 3)),
  madeUp("Australia/Lord_Howe", Date.UTC(2026, 3, 5, 12)),
  madeUp("Asia/Kathmandu", Date.UTC(2026, 11, 21, 18, 30)),
];
const zones = ["America/New_York", "America/New_York", "Australia/Lord_Howe", "Asia/Kathmandu"];
const cases = made.map((data, i) => {
  process.env.TZ = zones[i];
  return caseOf(data, asksFor(data));
});

// ---- rows from the dev store's own samples ----

process.env.TZ = "UTC";
const utc = (text: string): number => Date.parse(`${text.replace(" ", "T")}:00Z`);
let now = 0;
let n = 0;
const open = (start: string): DevStore => {
  now = utc(start);
  const disk = new Map<string, string>();
  return new DevStore({ storage: { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => void disk.set(k, v) }, clock: () => now, random: (k) => Uint8Array.from({ length: k }, () => (n++ * 37) & 255), saveFile: (name) => name });
};
const STUDY = { app: "chrome.exe", title: "Notes - Google Docs", idleS: 0 };
const AWAY = { ...STUDY, idleS: 900 };
const until = (store: DevStore, end: string, sample: typeof STUDY): void => {
  for (; now <= utc(end); now += 5_000) store.sample(sample);
  now = utc(end);
};
const night = open("2026-12-20 21:00");
const econ = await night.createSubject("Econ", null);
now = utc("2026-12-20 22:00");
await night.startSession(econ.id);
until(night, "2026-12-20 22:30", STUDY);
now += 5_000;
until(night, "2026-12-20 22:35", AWAY);
now = utc("2026-12-21 08:00");
until(night, "2026-12-21 08:30", STUDY);
await night.stopSession();
now = utc("2026-12-21 13:00");
await night.startSession(econ.id);
until(night, "2026-12-21 13:30", STUDY);
now = utc("2026-12-21 15:00");
until(night, "2026-12-21 15:20", AWAY);
await night.stopSession();
const slept = caseOf(await night.getStats(), [[{ range: "custom", from: "2026-12-20", to: "2026-12-21" }]]);

const away = open("2026-06-01 09:00");
const maths = await away.createSubject("Maths", null);
for (let d = 1; d <= 7; d++) await away.setSetting(`goal.${d}`, d <= 3 ? "10" : "0");
for (const day of ["2026-06-01", "2026-06-02", "2026-06-03"]) {
  now = utc(`${day} 10:00`);
  await away.startSession(maths.id);
  until(away, `${day} 10:30`, STUDY);
  await away.stopSession();
}
now = utc("2026-06-07 12:00");
const unread = caseOf(await away.getStats(), [[{ range: "all" }]]);
now = utc("2026-06-09 12:00");
const missed = caseOf(await away.getStats(), [[{ range: "all" }]]);
const read = await away.getGarden();
const reread = rowsOf(await away.getStats()).daily;

// ---- 200 days of history, and its garden ----

const store = open("2026-12-21 21:00");
const filled = store.demoStats(200, 7);
const demo = await store.getStats();
const garden = await store.getGarden();
const gardenLines = (g: S.GardenStats): string[] => [
  `tree ${g.treeHeight} ${g.points} ${g.plants}`,
  ...g.branches.map((b) => `${b.id} ${b.label} ${b.color} ${b.length} ${b.limbs}`),
  `species ${g.species.map((s) => `${s.rarity}=${s.found}=${s.total}`).join(",")}`,
  `animals ${g.animals.map((a) => `${a.id}=${a.name}=${a.hours}=${a.unlocked}`).join(",")}`,
  `decor ${g.decorations.map((a) => `${a.id}=${a.name}=${a.hours}=${a.unlocked}`).join(",")}`,
  `groups ${g.decorGroups.map((d) => `${d.name}=${d.here}=${d.total}=${or(d.nextHours)}`).join(",")}`,
  S.branchesCsv(g), S.speciesCsv(g), S.animalsCsv(g), S.decorationsCsv(g),
];
function gardenOf(g: Garden) {
  const order = inTreeOrder(g.sections, g.subjects);
  const shape = treeShape({ seed: g.seed, subjects: order.map((s) => ({ key: s.id, points: s.points, leaf: 0 })), total: g.totalPoints });
  return {
    points: g.totalPoints,
    plants: g.plants.length,
    sections: g.sections.map((s) => [s.id, s.name, s.sort].join(";")),
    subjects: g.subjects.map((s) => [s.id, s.sectionId ?? "", s.name, s.color, s.sort, flag(s.archived), s.points].join(";")),
    unlocks: g.unlocks.map((u) => `${u.kind};${u.ref}`),
    tree_height: shape.height,
    limbs: shape.limbs.map((l) => ({ subject: l.subject, len: l.len })),
    lines: gardenLines(S.gardenStats(g)),
  };
}
const small: Garden = { ...garden, seed: 7, totalPoints: 100, sections: [], plants: [], unlocks: [], subjects: [{ ...garden.subjects[0], id: "a", name: "A", points: 25 }, { ...garden.subjects[0], id: "b", name: "B", points: 0, sort: 9 }] };

mkdirSync("pkg/rules/vectors", { recursive: true });
const write = (name: string, value: unknown): void => {
  const text = `${JSON.stringify(value)}\n`;
  writeFileSync(`pkg/rules/vectors/${name}.json`, text);
  console.log(`${name}.json ${text.length}`);
};
const streak = (g: Garden): string => `${g.streak.current} ${g.streak.best}`;
write("stats", { made: cases, slept, unread, missed, read_streak: streak(read), reread });
write("stats-demo", {
  demo: caseOf(demo, [[{ range: "all" }], [{ range: "30d", source: "auto" }], [{ range: "7d" }]]),
  sessions: filled.sessions,
  streak: streak(garden),
  today: `${garden.today.focusedS} ${garden.today.goalS} ${garden.today.streakDay}`,
  gardens: [gardenOf(garden), gardenOf(small)],
});
