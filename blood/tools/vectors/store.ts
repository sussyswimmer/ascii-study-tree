// Writes pkg/store/vectors/store.json: seeded runs of mixed commands through the TypeScript dev store (the data contract kept in memory), with the ids it made and
// the garden and the trash after each command, as keyed lines that hold only what changed.
// Run in blood/: node tools/vectors/store.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { DevStore } from "../../../src/state/dev-store.ts";

type Any = any; // The script reads the dev store's answers loosely.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

interface Spec {
  name: string;
  seed: number;
  /** Offsets east of UTC in seconds from each moment on. */
  spans: [number, number][];
  start: number;
  steps: number;
}

const SPECS: Spec[] = [
  // India: half-hour offset, no clock changes.
  { name: "india", seed: 11, spans: [[0, 19800]], start: Date.UTC(2027, 0, 4, 3, 0), steps: 170 },
  // New York across the clocks going forward.
  { name: "spring", seed: 29, spans: [[0, -18000], [Date.UTC(2027, 2, 14, 7, 0), -14400]], start: Date.UTC(2027, 2, 11, 1, 0), steps: 170 },
  // UTC, long study: visitors, the epic cap, animals and decorations.
  { name: "long", seed: 47, spans: [[0, 0]], start: Date.UTC(2026, 11, 28, 22, 30), steps: 150 },
];

function offsetAt(spans: [number, number][], ms: number): number {
  let off = spans[0][1];
  for (const [from, o] of spans) if (ms >= from) off = o;
  return off;
}

function run(spec: Spec): Any {
  let s = spec.seed >>> 0;
  const rand = (): number => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
  const int = (n: number): number => Math.floor(rand() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)];
  // The dev store's ids and tag come from a stream of their own, so the script's choices do not move with them.
  let r = (spec.seed * 7919) >>> 0;
  const random = (n: number): Uint8Array =>
    Uint8Array.from({ length: n }, () => {
      r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
      return r >>> 24;
    });
  let now = spec.start;
  const memory = new Map<string, string>();
  const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v) };
  const localDate = (ms: number): string => new Date(ms + offsetAt(spec.spans, ms) * 1000).toISOString().slice(0, 10);
  let events: string[] = [];
  const open = (): DevStore => {
    const store = new DevStore({ storage, clock: () => now, random, localDate });
    void store.onTick((t) => events.push(`tick|${t.subjectId}|${t.pointsDelta}|${t.totalPoints}|${t.focusedS}`));
    void store.onGoal((g) => events.push(`goal|${g.date}|${g.focusedS}|${g.goalS}`));
    void store.onPlanted((p) => events.push(`planted|${plantLine(p)}|${p.isNew}|${p.luck}`));
    return store;
  };
  let store = open();

  const opt = (v: Any): string => (v === null || v === undefined ? "-" : String(v));
  const plantLine = (p: Any): string => `${p.sessionId}|${p.species}|${p.rarity}|${p.slot}|${p.plantedAt}`;
  const sectionLine = (x: Any): string => `${x.name}|${x.sort}`;
  const subjectLine = (x: Any): string =>
    `${opt(x.sectionId)}|${x.name}|${x.color}|${x.sort}|${x.archived}|${x.points}|${x.minutes7d}|${opt(x.lastStudiedAt)}|${x.week.join(",")}`;
  const sessionLine = (x: Any): string =>
    `${x.id}|${opt(x.subjectId)}|${x.source}|${x.startedAt}|${x.focusedS}|${x.points}|${x.idleS}|${x.distractedS}|${opt(x.state)}`;

  async function view(): Promise<{ g: Any; lines: Map<string, string> }> {
    const g = await store.getGarden(0xfeed + spec.seed);
    const t = await store.listTrash();
    const m = new Map<string, string>();
    m.set("seed", `${g.seed}|${g.totalPoints}`);
    for (const x of g.sections) m.set(`section ${x.id}`, sectionLine(x));
    m.set("sections", [...g.sections].sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : 1)).map((x) => x.id).join(","));
    for (const x of g.subjects) m.set(`subject ${x.id}`, subjectLine(x));
    m.set("open", g.openSession ? sessionLine(g.openSession) : "-");
    m.set("start", opt(g.startSubjectId));
    m.set("settings", Object.keys(g.settings).filter((k) => k !== "device_id").sort().map((k) => `${k}=${(g.settings as Any)[k]}`).join(";"));
    m.set("today", `${g.today.date}|${g.today.focusedS}|${g.today.goalS}|${g.today.streakDay}`);
    m.set("streak", `${g.streak.current}|${g.streak.best}|${g.streak.freezeLeft}`);
    m.set("goals", g.goals.join(","));
    for (const p of g.plants) m.set(`plant ${p.slot}`, plantLine(p));
    m.set("unlocks", g.unlocks.map((u: Any) => `${u.kind}:${u.ref}:${u.at}`).join(","));
    m.set("animals", String(g.animalsMax));
    m.set("visit", g.visit ? `${g.visit.visitor}|${g.visit.arrivedAt}|${g.visit.leavesAt}|${g.visit.plantsLeft}|${g.visit.luck}` : "-");
    m.set("stretch", String(g.stretchS));
    m.set("inbox", `${g.inboxCount}|${g.tracker.on}|${g.tracker.available}|${g.tracker.titles}`);
    m.set("trash sections", t.sections.map((x: Any) => `${x.id}|${sectionLine(x)}|${x.deletedAt}`).join(";"));
    m.set("trash subjects", t.subjects.map((x: Any) => `${x.id}|${subjectLine(x)}|${x.deletedAt}`).join(";"));
    return { g, lines: m };
  }

  const steps: Any[] = [];
  let had = new Map<string, string>();
  let g: Any;
  async function record(step: Any): Promise<void> {
    const v = await view();
    g = v.g;
    const set: string[] = [];
    const del: string[] = [];
    for (const [k, val] of v.lines) if (had.get(k) !== val) set.push(`${k}=${val}`);
    for (const k of had.keys()) if (!v.lines.has(k)) del.push(k);
    had = v.lines;
    steps.push({ ...step, now, events, set, del });
    events = [];
  }

  return (async () => {
    await record({ op: "garden" });
    let made = 0;
    const names = ["Economics", "Maths", "Chinois", "中文", "History", "Physics", "Café", "Art", "Biology", "  Padded  ", "Zulu", "عربي"];
    const badNames = ["", "   ", "x".repeat(41), "a\u0007b", "\u200b"];
    const colors = ["#A63A2B", "#2f4a8a", " #1F6B52 ", "red", "#12345G"];

    // A command that may be refused: what the dev store says is kept.
    async function tried(step: Any, f: () => Promise<unknown>): Promise<Any> {
      let err = "";
      let out: Any;
      try {
        out = await f();
      } catch (e) {
        err = (e as Error).message;
      }
      step.err = err;
      return out;
    }

    const live = (): Any[] => g.subjects;
    const anySubject = (): string => (live().length && rand() > 0.04 ? pick(live()).id : "nobody");
    const anySection = (): string => (g.sections.length && rand() > 0.05 ? pick(g.sections as Any[]).id : "nowhere");

    for (let i = 0; i < spec.steps; i++) {
      const session = g.openSession;
      const roll = int(100);
      if (session) {
        if (roll < 46) {
          // Ticks of the usual length, of odd lengths, after a sleep, and with the clock set back.
          const kind = int(20);
          if (kind < 9) {
            const n = spec.name === "long" ? pick([1, 11, 27, 64, 95, 130, 250]) : pick([1, 3, 9, 14, 27, 40]);
            for (let k = 0; k < n; k++) {
              now += MIN;
              store.tick();
            }
            // Of a run's events the last tick is kept, then its goals.
            events = [...events.filter((e) => e.startsWith("tick|")).slice(-1), ...events.filter((e) => e.startsWith("goal|"))];
            await record({ op: "run", n });
          } else {
            const gap =
              kind < 13 ? 1000 + int(119_000) : kind < 16 ? pick([120_000, 121_000, 5 * MIN, 9 * MIN, 11 * MIN, 47 * MIN]) : kind < 18 ? pick([3 * HOUR, 11 * HOUR, DAY + 5 * HOUR]) : kind < 19 ? -pick([30_000, HOUR]) : 0;
            const before = session.focusedS;
            now += gap;
            const t = store.tick();
            await record({ op: "tick", secs: t ? t.focusedS - before : 0 });
          }
        } else if (roll < 66) {
          const before = session.focusedS;
          const gap = pick([0, 0, 500, 30_000, 61_000, 10 * MIN, 5 * HOUR]);
          now += gap;
          const step: Any = { op: "stop" };
          const out = await tried(step, () => store.stopSession());
          step.secs = out ? out.session.focusedS - before : 0;
          step.out = out ? `${sessionLine(out.session)}|${out.counted}|${out.planted ? plantLine(out.planted) : "-"}` : "-";
          await record(step);
        } else if (roll < 72) {
          now += pick([1000, 5 * MIN, 2 * DAY]);
          store = open();
          await record({ op: "restart" });
        } else if (roll < 76) {
          const step: Any = { op: "start", a: anySubject() };
          await tried(step, () => store.startSession(step.a));
          await record(step);
        } else if (roll < 80) {
          const step: Any = { op: "archive", a: rand() < 0.6 ? session.subjectId : anySubject(), flag: rand() < 0.7 };
          await tried(step, () => store.archiveSubject(step.a, step.flag));
          await record(step);
        } else if (roll < 84) {
          const step: Any = { op: "delete_subject", a: rand() < 0.6 ? session.subjectId : anySubject() };
          await tried(step, () => store.deleteSubject(step.a));
          await record(step);
        } else if (roll < 89) {
          const step: Any = { op: "merge", a: rand() < 0.4 ? session.subjectId : anySubject(), b: rand() < 0.4 ? session.subjectId : anySubject() };
          await tried(step, () => store.mergeSubjects(step.a, step.b));
          await record(step);
        } else {
          const wd = int(7) + 1;
          const step: Any = { op: "set", a: pick([`goal.${wd}`, `goal.${new Date(now + offsetAt(spec.spans, now) * 1000).getUTCDay() || 7}`]), b: pick(["0", "1", "10", "25", "60", "060", "240", "1440"]) };
          await tried(step, () => store.setSetting(step.a, step.b));
          await record(step);
        }
        continue;
      }
      // Nothing is running: time may pass before any command.
      const pause = int(20);
      now += pause < 12 ? 1 + int(3 * MIN) : pause < 14 ? 10 * MIN : pause < 15 ? 10 * MIN + 1000 : pause < 18 ? int(5 * HOUR) : pause < 19 ? DAY : int(6 * DAY);
      if ((live().length < 2 && roll < 60) || (roll < 7 && live().length < 9)) {
        const step: Any = { op: "create_subject", a: rand() < 0.08 ? pick(badNames) : pick(names), b: rand() < 0.6 && g.sections.length ? anySection() : null, c: rand() < 0.2 ? pick(colors) : null };
        const out = await tried(step, () => store.createSubject(step.a, step.b, step.c ?? undefined));
        if (out) {
          step.id = out.id;
          made++;
        }
        await record(step);
      } else if (roll < 40) {
        const step: Any = { op: "start", a: anySubject() };
        const out = await tried(step, () => store.startSession(step.a));
        if (out) step.id = out.id;
        await record(step);
      } else if (roll < 48) {
        const step: Any = { op: "create_section", a: rand() < 0.1 ? pick(badNames) : pick(["IB", "SAT", "Hobbies", " Langues "]) };
        const out = await tried(step, () => store.createSection(step.a));
        if (out) step.id = out.id;
        await record(step);
      } else if (roll < 51) {
        const step: Any = { op: "rename_section", a: anySection(), b: rand() < 0.2 ? pick(badNames) : pick(names) };
        await tried(step, () => store.renameSection(step.a, step.b));
        await record(step);
      } else if (roll < 54) {
        const step: Any = { op: "delete_section", a: anySection() };
        await tried(step, () => store.deleteSection(step.a));
        await record(step);
      } else if (roll < 61) {
        const patch: Any = {};
        if (rand() < 0.4) patch.name = rand() < 0.15 ? pick(badNames) : pick(names);
        if (rand() < 0.3) patch.color = pick(colors);
        if (rand() < 0.6) patch.sectionId = rand() < 0.3 ? null : anySection();
        const step: Any = { op: "update_subject", a: anySubject(), patch };
        await tried(step, () => store.updateSubject(step.a, patch));
        await record(step);
      } else if (roll < 65) {
        const step: Any = { op: "archive", a: anySubject(), flag: rand() < 0.5 };
        await tried(step, () => store.archiveSubject(step.a, step.flag));
        await record(step);
      } else if (roll < 69) {
        const step: Any = { op: "delete_subject", a: anySubject() };
        await tried(step, () => store.deleteSubject(step.a));
        await record(step);
      } else if (roll < 73) {
        const trash = await store.listTrash();
        const sections = rand() < 0.4;
        const rows: Any[] = sections ? trash.sections : trash.subjects;
        const step: Any = { op: "restore", a: sections ? "sections" : "subjects", b: rows.length && rand() > 0.1 ? pick(rows).id : "nothing" };
        await tried(step, () => store.restore(step.a, step.b));
        await record(step);
      } else if (roll < 76) {
        const step: Any = { op: "merge", a: anySubject(), b: anySubject() };
        await tried(step, () => store.mergeSubjects(step.a, step.b));
        await record(step);
      } else if (roll < 84) {
        const sections = rand() < 0.35;
        const pool: Any[] = sections ? g.sections : live();
        const ids = pool.filter(() => rand() < 0.5).map((x) => x.id).sort(() => rand() - 0.5);
        if (rand() < 0.06 && ids.length) ids.push(ids[0]);
        if (rand() < 0.05) ids.push("nobody");
        const step: Any = { op: "reorder", a: sections ? "sections" : "subjects", ids, b: !sections && rand() < 0.7 && g.sections.length ? anySection() : null };
        await tried(step, () => store.reorder(step.a, ids, step.b));
        await record(step);
      } else if (roll < 95) {
        const wd = int(7) + 1;
        const [a, b] = pick([
          [`goal.${wd}`, pick(["0", "1", "5", "30", "120", "1441", "-1", "x", " 5"])],
          [`  goal.${wd} `, "45"],
          ["animals.max", pick(["0", "05", "5", "6"])],
          ["idle.s", pick(["30", "29", "1800", "0120"])],
          ["note", pick(["hello", "", "é".repeat(3)])],
          ["device_id", "x"],
          ["Rules.Seeded", "1"],
          ["hotkey.toggle", "Ctrl+G"],
          ["", "1"],
          ["tour.done", pick(["1", "2"])],
        ]) as [string, string];
        const step: Any = { op: "set", a, b };
        await tried(step, () => store.setSetting(a, b));
        await record(step);
      } else if (roll < 97) {
        store = open();
        await record({ op: "restart" });
      } else {
        const step: Any = { op: "stop" };
        await tried(step, () => store.stopSession());
        step.secs = 0;
        step.out = "-";
        await record(step);
      }
    }
    return { name: spec.name, spans: spec.spans, start: spec.start, seed: 0xfeed + spec.seed, steps };
  })();
}

const out: Any[] = [];
for (const spec of SPECS) out.push(await run(spec));
mkdirSync("pkg/store/vectors", { recursive: true });
const text = `[\n${out.map((x) => `{"name":${JSON.stringify(x.name)},"spans":${JSON.stringify(x.spans)},"start":${x.start},"seed":${x.seed},"steps":[\n${x.steps.map((s: Any) => JSON.stringify(s)).join(",\n")}\n]}`).join(",\n")}\n]\n`;
writeFileSync("pkg/store/vectors/store.json", text);
const count = (op: string) => out.reduce((n, x) => n + x.steps.filter((s: Any) => s.op === op).length, 0);
console.log(text.length, "bytes;", out.map((x) => x.steps.length), "steps;", ["run", "tick", "stop", "start", "restart", "merge", "reorder", "restore", "set"].map((o) => `${o} ${count(o)}`).join(", "));
for (const x of out) {
  const last = new Map<string, string>();
  for (const s of x.steps) for (const l of s.set) last.set(l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1));
  console.log(x.name, "plants", [...last.keys()].filter((k) => k.startsWith("plant ")).length, "today", last.get("today"), "streak", last.get("streak"), "total", last.get("seed"));
}
