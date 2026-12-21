// The dev store: the P2 data contract (types.ts) kept in memory and in localStorage, for when the page runs in a plain browser on the Vite dev server
// rather than in Tauri. It follows the Rust half's rules (src-tauri db.rs, growth.rs) so the whole flow can be tried in a browser: the same rows
// (UUIDv7 ids, updated_at, soft deletes, device_id), the 60 s tick, the 10-minute rule and the restart rule. Its clock, storage, randomness and timer
// are passed in, so scripts/check-store.ts drives it in Node.
//
// Rules decided for P2 (see also garden-rules.ts):
// - At most one open session. Manual sessions only; while one is open, wall-clock time counts as focused (the tracker's idle detection is P5).
// - Every TICK_MS the open session gains the seconds that really passed since its last tick (measured, never assumed), is saved, and "tilth://tick" is
//   sent. Credit goes to the subject's points and the tree's total in one write.
// - Restart: a session still open when the store loads (the app was quit or crashed) is closed at started_at + focused_s with the points it had already
//   earned; it is planted if it reached 10 focused minutes, else discarded. stop_session does the same for the running session, adding the time since
//   the last tick first.
// - The tree row is made by the first get_garden, from the legacy seed when one is passed, else a random u32. The seed never changes after that.
// - Nothing is ever hard-deleted: deletes set deleted_at, and restore clears it.
//
// P3 (spec 2.5; the pure rules are in garden-rules.ts, which the Rust half follows too):
// - Days are local calendar dates from an injected function (localDate, by default this machine's zone), so checks pin days and cross midnights.
// - Each tick weighs the minutes it credits (weigh): x1.25 from minute 26, x1.1 once the tick's day's goal is met before the minute, at most x1.5,
//   summed in thousandths. The open session's sum, and what it has put on each day (DayShare), are kept in memory only; a restart closes the session
//   with the points already credited.
// - The daily rows keep each day's counted seconds (each tick's on the tick's day; at minute 10 the first 600 s at once), the goal the day had when its
//   row was first written, and whether it is a streak day. The tick that makes a day a streak day sends "tilth://goal", at most once a date: each is
//   recorded in the events table (type "goal", payload {"date":"..."}). Every past day from the first counted one gets a row with the goal it has then,
//   when the streak is worked out and before a goal changes (unrowedDays), so changing a goal never rewrites the past.
// - Each tick's counted seconds also go on its session, by day (`days`, the Rust half's session_days), and a subject's week is read from them.
// - Freezes are written lazily by getGarden, and by the first tick after the store opens and the first on each new local date (streakOf).
// - Closing a session writes its one runs row (ended_by "stop" or "restart") and its longest run (all of it: a manual session is one run in P3).
//
// P4 (spec 2.3, 2.4; the pure rules are in plant-rules.ts, which the Rust half follows too):
// - A session that is planted (at Stop, or by the restart rule) plants one plant in the same write: the first legendary a milestone owes, else its roll
//   (choosePlant) with the epic cap; planted_at is its ended_at, its slot the plants the garden has ever had. The first plant of a species writes an
//   unlocks row (species) at planted_at, and Stop reports the plant with isNew. Stop sends "tilth://planted"; the restart rule plants silently.
// - Opening the store first plants every planted session that has none (rows from before P4), in the order they ended (ties by id), by the roll and
//   the epic cap but owing no legendaries; then the restart rule; then any animal whose mark the total hours already reach gets its unlock, at now.
// - Each tick that brings the total counted seconds (the sum of the daily rows) to an animal's mark writes its unlocks row (animal), at the tick's time.
// - animals.max is 0 to 5 (checkAnimalsMax), default 3.
//
// Storage is never trusted to work (P1 drew the garden with localStorage blocked, and so must P2):
// - Nothing here throws for want of storage. Storage that cannot be read gives a store in memory; one whose write fails keeps working in memory from then
//   on (persistent turns false, and one warning is logged), and stops reading storage too, so older rows there never replace newer ones in memory.
// - Rows that are there but cannot be read (not JSON, or another version) are first copied to tilth.dev.db.bad-<ms>. Only once that copy exists does the
//   store start afresh and write over them; if the copy cannot be written, the store runs in memory and leaves them alone.
// - Two tabs share one tilth.dev.db. Every call reads it again first (only when its revision mark has changed), so no tab writes back rows it has not
//   seen. A tab whose open session another tab closed (by the restart rule, or a stop) lets it go quietly at its next read and stops its timer.

import {
  addToDay,
  checkGoal,
  cleanColor,
  cleanName,
  COUNT_FROM_S,
  counts,
  type Day,
  type DayRow,
  type DayShare,
  goalSecondsOn,
  goalsFrom,
  goalWeekday,
  localDateOf,
  pickColor,
  regoal,
  seedFrom,
  pointsOf,
  splitByDay,
  streakOf,
  TICK_MS,
  unrowedDays,
  uuidv7,
  weekdayOf,
  weekOf,
  weigh,
} from "./garden-rules.ts";
import { animalsMaxFrom, animalsReached, ANIMALS_MAX_KEY, backfillOrder, checkAnimalsMax, choosePlant, type Rarity, unlockOrder } from "./plant-rules.ts";
import type { Deleted, Garden, Goal, Kind, Plant, Planted, Section, Session, Stopped, Store, Subject, SubjectPatch, Tick, Trash, Unlock } from "./types.ts";

/** The one localStorage key the dev store keeps its rows in, written whole so a credit is one write. */
export const DB_KEY = "tilth.dev.db";
/** How far the dev clock runs ahead of the real one, in ms (dev only: lets a check skip time). */
export const SKEW_KEY = "tilth.dev.skew";
/** Unreadable rows are copied to this key plus the ms they were found at, before anything is written over them. */
export const BAD_KEY = `${DB_KEY}.bad-`;

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface DevStoreOptions {
  storage: KeyValue;
  /** Unix ms now, before the dev skew is added. */
  clock: () => number;
  /** n random bytes. */
  random: (n: number) => Uint8Array;
  /** Runs `fn` every `ms`, as setInterval does, and returns a handle for `clear`. It runs only while this store has a session open. Left out, nothing
   * ticks on its own and the caller calls tick(). */
  every?: (fn: () => void, ms: number) => unknown;
  /** Stops a timer `every` started, as clearInterval does. */
  clear?: (handle: unknown) => void;
  /** The local calendar date of a time, "YYYY-MM-DD". Left out, this machine's zone (Date's local fields). */
  localDate?: (ms: number) => Day;
}

interface Row {
  id: string;
  updatedAt: number;
  deletedAt: number | null;
  deviceId: string;
}
interface SectionRow extends Row {
  name: string;
  sort: number;
}
interface SubjectRow extends Row {
  sectionId: string | null;
  name: string;
  color: string;
  sort: number;
  archived: boolean;
  points: number;
}
type Status = "open" | "inbox" | "planted" | "discarded";
interface SessionRow extends Row {
  subjectId: string;
  source: "manual" | "auto";
  startedAt: number;
  endedAt: number | null;
  focusedS: number;
  points: number;
  /** Seconds of the longest unbroken run, set when the session closes: all of it, since a manual session is one run in P3. Missing in P2 rows. */
  longestRunS?: number;
  /** The counted seconds each tick put on its local day (the Rust half's session_days), so a subject's week agrees with the daily rows. Missing in P2
   * rows, which are laid out on their span instead. */
  days?: Record<Day, number>;
  status: Status;
}
interface RunRow {
  id: string;
  sessionId: string;
  startedAt: number;
  endedAt: number;
  endedBy: "stop" | "restart";
}
interface DailyRow extends DayRow {
  updatedAt: number;
}
interface EventRow {
  id: string;
  at: number;
  type: string;
  payload: string;
}
interface PlantRow extends Row {
  sessionId: string;
  species: string;
  rarity: Rarity;
  slot: number;
  plantedAt: number;
}
interface UnlockRow {
  id: string;
  kind: Unlock["kind"];
  ref: string;
  at: number;
  deviceId: string;
}
interface TreeRow {
  id: string;
  seed: number;
  totalPoints: number;
  updatedAt: number;
  deviceId: string;
}
interface Db {
  /** Bumped by every write, with the writer's tag: another tab reads the rows again only when this mark has changed. Written first, so it can be read
   * without parsing the rest. */
  rev: number;
  by: string;
  version: 1;
  sections: SectionRow[];
  subjects: SubjectRow[];
  sessions: SessionRow[];
  tree: TreeRow | null;
  settings: Record<string, string>;
  /** The daily table, by date. Missing in P2 rows. */
  daily: Record<Day, DailyRow>;
  runs: RunRow[];
  events: EventRow[];
  /** P4: every plant ever planted (slot order), and what has been found or unlocked. Missing in P2 and P3 rows. */
  plants: PlantRow[];
  unlocks: UnlockRow[];
}

const empty = (): Db => ({ rev: 0, by: "", version: 1, sections: [], subjects: [], sessions: [], tree: null, settings: {}, daily: {}, runs: [], events: [], plants: [], unlocks: [] });

/** The rows' revision mark, read from the start of the stored text without parsing the rest; null when it is not there. */
function markOf(raw: string): string | null {
  const m = /^\{"rev":(\d+),"by":"([0-9a-f]*)"/.exec(raw);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The stored rows, or null when the text is not rows this version can read. */
function parseDb(raw: string): Db | null {
  let db: Partial<Db> | null;
  try {
    db = JSON.parse(raw) as Partial<Db> | null;
  } catch {
    return null;
  }
  if (!db || typeof db !== "object" || db.version !== 1) return null;
  return {
    rev: typeof db.rev === "number" && Number.isInteger(db.rev) && db.rev >= 0 ? db.rev : 0,
    by: typeof db.by === "string" ? db.by : "",
    version: 1,
    sections: Array.isArray(db.sections) ? db.sections : [],
    subjects: Array.isArray(db.subjects) ? db.subjects : [],
    sessions: Array.isArray(db.sessions) ? db.sessions : [],
    tree: db.tree ?? null,
    settings: db.settings && typeof db.settings === "object" ? db.settings : {},
    daily: db.daily && typeof db.daily === "object" && !Array.isArray(db.daily) ? db.daily : {},
    runs: Array.isArray(db.runs) ? db.runs : [],
    events: Array.isArray(db.events) ? db.events : [],
    plants: Array.isArray(db.plants) ? db.plants : [],
    unlocks: Array.isArray(db.unlocks) ? db.unlocks : [],
  };
}

const isSeed = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;

// Messages and limits shared word for word with the Rust half (db.rs), so a call fails the same way in the browser and in the app.
const GONE_SECTION = "That section is gone.";
const GONE_SUBJECT = "That subject is gone.";
/** Longest setting key and value, in Unicode scalar values, and most settings kept (db.rs KEY_MAX, VALUE_MAX, SETTINGS_MAX). */
const KEY_MAX = 64;
const VALUE_MAX = 4096;
const SETTINGS_MAX = 200;
const DEVICE_KEY = "device_id";

/** "sections" or "section", "subjects" or "subject", as the Rust half's Kind::parse takes them. */
function parseKind(kind: unknown): "sections" | "subjects" {
  if (kind === "sections" || kind === "section") return "sections";
  if (kind === "subjects" || kind === "subject") return "subjects";
  throw new Error("Unknown kind.");
}

export class DevStore implements Store {
  private readonly storage: KeyValue;
  private readonly clock: () => number;
  private readonly random: (n: number) => Uint8Array;
  private readonly every?: (fn: () => void, ms: number) => unknown;
  private readonly clear?: (handle: unknown) => void;
  private readonly localDate: (ms: number) => Day;
  private db: Db = empty();
  private readonly listeners = new Set<(tick: Tick) => void>();
  private readonly goalListeners = new Set<(goal: Goal) => void>();
  private readonly plantedListeners = new Set<(planted: Planted) => void>();
  /** The open session's running sum of minute weights, in thousandths of a point, and what it has put on each day. In memory only, as in the Rust half. */
  private milli = 0;
  private shares = new Map<Day, DayShare>();
  /** The local date of this store's last tick, of any session: the first tick after the store opens, and the first on a new date, apply the freezes due. */
  private tickDay: Day | null = null;
  /** This store's own tag in the revision mark. */
  private readonly tag: string;
  /** The mark of the rows last read or written: storage is parsed again only when its mark differs. */
  private mark: string | null = null;
  private stored = true;
  private warned = false;
  /** The session this store opened and ticks. Another tab may close it; then it is let go. */
  private ownId: string | null = null;
  private timer: unknown;
  /** When the open session last gained its seconds. Kept in memory only, as in the Rust half: a restart closes the session anyway. */
  private lastTick = 0;
  private skew = 0;

  /** Never throws: with storage that cannot be read or written, the store runs in memory. */
  constructor(options: DevStoreOptions) {
    this.storage = options.storage;
    this.clock = options.clock;
    this.random = options.random;
    this.every = options.every;
    this.clear = options.clear;
    this.localDate = options.localDate ?? localDateOf;
    this.tag = Array.from(this.random(4), (v) => v.toString(16).padStart(2, "0")).join("");
    let raw: string | null = null;
    try {
      const kept = Number(this.storage.getItem(SKEW_KEY));
      this.skew = Number.isFinite(kept) && kept > 0 ? kept : 0;
      raw = this.storage.getItem(DB_KEY);
    } catch (e) {
      this.inMemory("storage cannot be read", e);
    }
    if (raw !== null) {
      const db = parseDb(raw);
      if (db) {
        this.db = db;
        this.mark = markOf(raw);
      } else if (!this.keepBad(raw)) {
        // Nothing is written over rows that could not be copied aside.
        this.inMemory("the saved rows cannot be read, nor copied aside", undefined);
      }
      // Copied aside: the store starts afresh and the save below writes over them.
    }
    const now = this.now();
    if (!this.db.settings.device_id) this.db.settings.device_id = this.newId();
    // P4 opens the garden: the planted sessions from before it get their plants first, then the restart rule, then the animals already earned.
    this.backfill();
    this.recover(now);
    this.unlockAnimals(now);
    this.save();
  }

  /** False once storage could not be read or written: the store then lives in memory only, and nothing more is saved. */
  get persistent(): boolean {
    return this.stored;
  }

  /**
   * Reads the rows again if another tab has written them since (the revision mark differs), so nothing stale is written back. If the session this store
   * opened is no longer open there, it is let go quietly and its timer stops. Every call does this first; the app calls it too when another tab writes.
   */
  refresh(): void {
    if (!this.stored) return;
    let raw: string | null;
    try {
      raw = this.storage.getItem(DB_KEY);
    } catch (e) {
      this.inMemory("storage cannot be read", e);
      return;
    }
    // Gone (cleared by hand): the rows in memory are written back at the next change.
    if (raw === null) return;
    const mark = markOf(raw);
    if (mark !== null && mark === this.mark) return;
    const db = parseDb(raw);
    if (db) {
      this.db = db;
      this.mark = mark;
    } else if (this.keepBad(raw)) {
      // Another tab left rows that cannot be read: they are copied aside, and the rows here take their place.
      this.save();
    } else {
      this.inMemory("the saved rows cannot be read, nor copied aside", undefined);
      return;
    }
    if (this.ownId !== null && this.openRow()?.id !== this.ownId) this.letGo();
  }

  /** Unix ms by the dev clock. */
  now(): number {
    return this.clock() + this.skew;
  }

  /** Dev only: moves the dev clock on by `ms` and ticks at once, so an hour of study can be tried in a moment. The skew is kept across reloads. */
  skip(ms: number): Tick | undefined {
    if (!(ms > 0)) return undefined;
    this.skew += ms;
    try {
      this.storage.setItem(SKEW_KEY, String(this.skew));
    } catch {
      // The skew holds until the page reloads, nothing more.
    }
    return this.tick();
  }

  // ---- the contract ----

  async getGarden(legacySeed?: number): Promise<Garden> {
    this.refresh();
    this.ensureTree(legacySeed);
    const now = this.now();
    // As the Rust half does on every read: any planted session still without a plant, and any animal earned with no row (none, once opened).
    const had = this.db.plants.length + this.db.unlocks.length;
    this.backfill();
    this.unlockAnimals(now);
    if (this.db.plants.length + this.db.unlocks.length !== had) this.save();
    const today = this.localDate(now);
    const streak = this.applyFreezes(today, now);
    const tree = this.db.tree as TreeRow;
    const open = this.openRow();
    const goals = goalsFrom(this.db.settings);
    const row = this.db.daily[today];
    const weeks = this.weeks(today);
    return {
      seed: tree.seed,
      totalPoints: tree.totalPoints,
      sections: this.live(this.db.sections).map(sectionOut),
      subjects: this.live(this.db.subjects).map((s) => this.subjectOut(s, weeks)),
      openSession: open ? sessionOut(open) : null,
      settings: { ...this.db.settings },
      today: { date: today, focusedS: row?.focusedS ?? 0, goalS: row?.goalS ?? goalSecondsOn(today, goals), streakDay: row?.streakDay ?? false },
      streak,
      goals,
      plants: this.db.plants
        .filter((p) => p.deletedAt === null)
        .sort((a, b) => a.slot - b.slot)
        .map(plantOut),
      unlocks: unlockOrderOut(this.db.unlocks),
      animalsMax: animalsMaxFrom(this.db.settings),
    };
  }

  async createSection(name: string): Promise<Section> {
    this.refresh();
    const clean = cleanName(name);
    const row: SectionRow = { ...this.row(), name: clean, sort: this.nextSort(this.live(this.db.sections)) };
    this.db.sections.push(row);
    this.save();
    return sectionOut(row);
  }

  async renameSection(id: string, name: string): Promise<void> {
    this.refresh();
    const clean = cleanName(name);
    const row = this.section(id);
    row.name = clean;
    this.touch(row);
    this.save();
  }

  /** Soft-deletes the section. Its subjects move to no section, after the ones already there, in the order they had. */
  async deleteSection(id: string): Promise<void> {
    this.refresh();
    const row = this.section(id);
    const now = this.now();
    row.deletedAt = now;
    this.touch(row);
    const moving = this.live(this.db.subjects)
      .filter((s) => s.sectionId === id)
      .sort((a, b) => a.sort - b.sort);
    let sort = this.nextSort(this.inSection(null));
    for (const s of moving) {
      s.sectionId = null;
      s.sort = sort++;
      this.touch(s);
    }
    this.save();
  }

  async createSubject(name: string, sectionId: string | null, color?: string): Promise<Subject> {
    this.refresh();
    // Checked in the Rust half's order: name, colour, then the section.
    const clean = cleanName(name);
    const given = color === undefined || color === null ? null : cleanColor(color);
    const section = sectionId ?? null;
    if (section !== null) this.section(section);
    const picked = given ?? pickColor(this.live(this.db.subjects).map((s) => s.color));
    const row: SubjectRow = { ...this.row(), sectionId: section, name: clean, color: picked, sort: this.nextSort(this.inSection(section)), archived: false, points: 0 };
    this.db.subjects.push(row);
    this.save();
    return this.subjectOut(row, this.weeks(this.localDate(this.now())));
  }

  async updateSubject(id: string, patch: SubjectPatch): Promise<Subject> {
    this.refresh();
    // Checked in the Rust half's order: name, colour, the subject, then the section it moves to.
    const name = patch.name === undefined || patch.name === null ? undefined : cleanName(patch.name);
    const color = patch.color === undefined || patch.color === null ? undefined : cleanColor(patch.color);
    const row = this.subject(id);
    if (patch.sectionId !== undefined && patch.sectionId !== null && patch.sectionId !== row.sectionId) this.section(patch.sectionId);
    if (name !== undefined) row.name = name;
    if (color !== undefined) row.color = color;
    // A move to another section puts the subject last there.
    if (patch.sectionId !== undefined && patch.sectionId !== row.sectionId) {
      row.sort = this.nextSort(this.inSection(patch.sectionId));
      row.sectionId = patch.sectionId;
    }
    this.touch(row);
    this.save();
    return this.subjectOut(row, this.weeks(this.localDate(this.now())));
  }

  async archiveSubject(id: string, archived: boolean): Promise<void> {
    this.refresh();
    const row = this.subject(id);
    if (archived) this.notRunning(id);
    row.archived = archived;
    this.touch(row);
    this.save();
  }

  /** Soft-deletes the subject. Its points stay in the tree's total: the trunk keeps them. */
  async deleteSubject(id: string): Promise<void> {
    this.refresh();
    const row = this.subject(id);
    this.notRunning(id);
    row.deletedAt = this.now();
    this.touch(row);
    this.save();
  }

  /**
   * Moves every session and point of `fromId` into `intoId`, then soft-deletes `fromId`. The tree's total does not change. As in the Rust half, only
   * `fromId` must not be running: merging into the running subject is fine, and its session keeps ticking for it.
   */
  async mergeSubjects(fromId: string, intoId: string): Promise<Subject> {
    this.refresh();
    if (fromId === intoId) throw new Error("A subject cannot merge into itself.");
    const from = this.subject(fromId);
    const into = this.subject(intoId);
    this.notRunning(fromId);
    for (const s of this.db.sessions) {
      if (s.subjectId !== fromId) continue;
      s.subjectId = intoId;
      this.touch(s);
    }
    into.points += from.points;
    from.points = 0;
    from.deletedAt = this.now();
    this.touch(into);
    this.touch(from);
    this.save();
    return this.subjectOut(into, this.weeks(this.localDate(this.now())));
  }

  /**
   * The ids given come first, in that order, with sort 0..k-1; every other live row of the list follows in its current order (sort, then id) with k..n-1.
   * The list is all live sections, or the live subjects of `sectionId` (left out or null: in no section), which the given subjects all move into. Then the
   * lists the moved subjects left are numbered 0..m-1 again in their current order, so no gaps remain. An unknown, deleted or repeated id fails the whole
   * call and changes nothing. The Rust half follows the same rule.
   */
  async reorder(kind: Kind, ids: string[], sectionId?: string | null): Promise<void> {
    this.refresh();
    const which = parseKind(kind);
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length) throw new Error("The list repeats an item.");
    if (which === "sections") {
      const given = ids.map((id) => this.section(id));
      this.renumber(given, this.live(this.db.sections));
    } else {
      const section = sectionId ?? null;
      if (section !== null) this.section(section);
      const given = ids.map((id) => this.subject(id));
      const left = new Set(given.map((row) => row.sectionId).filter((from) => from !== section));
      const rest = this.inSection(section);
      for (const row of given) {
        if (row.sectionId === section) continue;
        row.sectionId = section;
        this.touch(row);
      }
      this.renumber(given, rest);
      for (const from of left) this.renumber([], this.inSection(from));
    }
    this.save();
  }

  async startSession(subjectId: string): Promise<Session> {
    this.refresh();
    if (this.openRow()) throw new Error("A session is already running.");
    const subject = this.subject(subjectId);
    if (subject.archived) throw new Error("That subject is archived.");
    const now = this.now();
    const row: SessionRow = { ...this.row(), subjectId, source: "manual", startedAt: now, endedAt: null, focusedS: 0, points: 0, status: "open" };
    this.db.sessions.push(row);
    this.lastTick = now;
    this.milli = 0;
    this.shares = new Map();
    this.save();
    this.own(row.id);
    return sessionOut(row);
  }

  async stopSession(): Promise<Stopped> {
    this.refresh();
    const open = this.openRow();
    if (!open) throw new Error("No session is running.");
    // This store's own session gains the time since its last tick first. One another tab opened is closed with what its last tick saved.
    if (open.id === this.ownId) this.tick();
    const planted = this.close(open, "stop");
    this.letGo();
    this.save();
    if (planted) {
      for (const listener of this.plantedListeners) {
        try {
          listener({ ...planted });
        } catch (e) {
          console.error("Tilth dev store: a planted listener failed", e);
        }
      }
    }
    return { session: sessionOut(open), counted: open.status === "planted", planted };
  }

  async getSettings(): Promise<Record<string, string>> {
    this.refresh();
    return { ...this.db.settings };
  }

  async setSetting(key: string, value: string): Promise<void> {
    this.refresh();
    // The Rust half's rule and words: the key trimmed, both within their lengths, device_id in any letter case refused, at most SETTINGS_MAX keys.
    const name = typeof key === "string" ? key.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "") : "";
    if (typeof value !== "string") throw new Error("A setting's value is text.");
    if (name === "" || [...name].length > KEY_MAX || [...value].length > VALUE_MAX) throw new Error("That setting is too long or empty.");
    if (name.toLowerCase() === DEVICE_KEY) throw new Error("That setting cannot be changed.");
    // P3: a weekday's goal is whole minutes, 0 to 1440. Checked before the cap, as the Rust half checks.
    const weekday = goalWeekday(name);
    const minutes = weekday === null ? null : checkGoal(value);
    // P4: the animal cap is 0 to 5, kept as plain digits as a goal is.
    const animals = name === ANIMALS_MAX_KEY ? checkAnimalsMax(value) : null;
    if (!Object.prototype.hasOwnProperty.call(this.db.settings, name) && Object.keys(this.db.settings).length >= SETTINGS_MAX) throw new Error("Too many settings.");
    // The days already past take a row with the goal they had, before it changes.
    if (weekday !== null) this.applyFreezes(this.localDate(this.now()), this.now());
    // A goal is kept as plain digits ("060" as "60").
    this.db.settings[name] = minutes !== null ? String(minutes) : animals !== null ? String(animals) : value;
    if (weekday !== null && minutes !== null) {
      // Today's row takes its weekday's new goal; past rows keep theirs. A row is not made for it: the goal set now stands for a day with no row.
      const now = this.now();
      const today = this.localDate(now);
      const row = this.db.daily[today];
      if (row && weekdayOf(today) === weekday) this.db.daily[today] = { ...regoal(row, minutes * 60), updatedAt: now };
    }
    this.save();
  }

  async listTrash(): Promise<Trash> {
    this.refresh();
    const weeks = this.weeks(this.localDate(this.now()));
    return {
      sections: this.db.sections.filter((s) => s.deletedAt !== null).map((s): Deleted<Section> => ({ ...sectionOut(s), deletedAt: s.deletedAt as number })),
      subjects: this.db.subjects.filter((s) => s.deletedAt !== null).map((s): Deleted<Subject> => ({ ...this.subjectOut(s, weeks), deletedAt: s.deletedAt as number })),
    };
  }

  /** Brings a deleted row back, last in its list. A subject whose section is still deleted comes back in no section. */
  async restore(kind: Kind, id: string): Promise<void> {
    this.refresh();
    if (parseKind(kind) === "sections") {
      const row = this.db.sections.find((s) => s.id === id && s.deletedAt !== null);
      if (!row) throw new Error("That is not in the trash.");
      row.sort = this.nextSort(this.live(this.db.sections));
      row.deletedAt = null;
      this.touch(row);
    } else {
      const row = this.db.subjects.find((s) => s.id === id && s.deletedAt !== null);
      if (!row) throw new Error("That is not in the trash.");
      const home = row.sectionId !== null && this.live(this.db.sections).some((s) => s.id === row.sectionId) ? row.sectionId : null;
      row.sort = this.nextSort(this.inSection(home));
      row.sectionId = home;
      row.deletedAt = null;
      this.touch(row);
    }
    this.save();
  }

  async onTick(handler: (tick: Tick) => void): Promise<() => void> {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  async onGoal(handler: (goal: Goal) => void): Promise<() => void> {
    this.goalListeners.add(handler);
    return () => {
      this.goalListeners.delete(handler);
    };
  }

  async onPlanted(handler: (planted: Planted) => void): Promise<() => void> {
    this.plantedListeners.add(handler);
    return () => {
      this.plantedListeners.delete(handler);
    };
  }

  /**
   * The 60 s tick: the open session gains the whole seconds that passed since its last tick, the minutes it newly credits are weighed (weigh), and
   * the points they earn go to its subject and the tree, with the counted seconds to the tick's day, in one write. A tick goes out, and "tilth://goal"
   * too if this made today a streak day (once a date). The first tick after the store opens, and one on another local date than the last, first
   * apply the freezes due. Only the session this store opened
   * ticks here, so two tabs never both count one session's time. Nothing happens when it is not open any more (another tab closed it): it is let go
   * quietly. Returns the tick sent.
   */
  tick(): Tick | undefined {
    this.refresh();
    const open = this.openRow();
    if (!open || open.id !== this.ownId) {
      if (this.ownId !== null) this.letGo();
      return undefined;
    }
    const now = this.now();
    // A clock that went back gains nothing and starts measuring again from now.
    if (now < this.lastTick || this.lastTick === 0) this.lastTick = now;
    const secs = Math.floor((now - this.lastTick) / 1000);
    this.lastTick += secs * 1000;
    const day = this.localDate(now);
    if (day !== this.tickDay) {
      this.applyFreezes(day, now);
      this.tickDay = day;
    }
    const before = open.focusedS;
    open.focusedS += secs;
    const kept = this.db.daily[day];
    const goalS = kept ? kept.goalS : goalSecondsOn(day, goalsFrom(this.db.settings));
    const share = this.shares.get(day) ?? { otherS: kept?.focusedS ?? 0, minutes: 0 };
    const weighed = weigh(before, open.focusedS, this.milli, share, goalS);
    this.milli = weighed.milli;
    if (counts(open.focusedS)) this.shares.set(day, weighed.share);
    const delta = Math.max(0, pointsOf(this.milli) - open.points);
    open.points += delta;
    this.touch(open);
    let goal: Goal | undefined;
    if (weighed.dayAddS > 0) {
      const days = open.days ?? {};
      days[day] = (days[day] ?? 0) + weighed.dayAddS;
      open.days = days;
      const next = addToDay(kept, day, weighed.dayAddS, goalS);
      this.db.daily[day] = { ...next.row, updatedAt: now };
      // At most once a date, recorded as the Rust half records it.
      const payload = JSON.stringify({ date: day });
      if (next.reached && !this.db.events.some((e) => e.type === "goal" && e.payload === payload)) {
        this.db.events.push({ id: this.newId(), at: now, type: "goal", payload });
        goal = { date: day, focusedS: next.row.focusedS, goalS: next.row.goalS };
      }
    }
    const subject = this.db.subjects.find((s) => s.id === open.subjectId);
    if (subject && delta > 0) {
      subject.points += delta;
      this.touch(subject);
    }
    const tree = this.ensureTree();
    if (delta > 0) {
      tree.totalPoints += delta;
      tree.updatedAt = now;
    }
    // An animal whose mark this tick's counted time reached unlocks with it.
    this.unlockAnimals(now);
    this.save();
    const tick: Tick = { subjectId: open.subjectId, pointsDelta: delta, totalPoints: tree.totalPoints, focusedS: open.focusedS };
    for (const listener of this.listeners) {
      try {
        listener(tick);
      } catch (e) {
        console.error("Tilth dev store: a tick listener failed", e);
      }
    }
    if (goal) {
      for (const listener of this.goalListeners) {
        try {
          listener(goal);
        } catch (e) {
          console.error("Tilth dev store: a goal listener failed", e);
        }
      }
    }
    return tick;
  }

  // ---- rows ----

  private newId(): string {
    return uuidv7(this.now(), this.random(10));
  }

  private row(): Row {
    return { id: this.newId(), updatedAt: this.now(), deletedAt: null, deviceId: this.db.settings.device_id };
  }

  private touch(row: { updatedAt: number }): void {
    row.updatedAt = this.now();
  }

  /** Writes the rows whole, with a new revision mark first. Never throws: a write that fails leaves the store in memory from then on. */
  private save(): void {
    if (!this.stored) return;
    const { sections, subjects, sessions, tree, settings, daily, runs, events, plants, unlocks } = this.db;
    const next: Db = { rev: this.db.rev + 1, by: this.tag, version: 1, sections, subjects, sessions, tree, settings, daily, runs, events, plants, unlocks };
    try {
      const raw = JSON.stringify(next);
      this.storage.setItem(DB_KEY, raw);
      this.db = next;
      this.mark = markOf(raw);
    } catch (e) {
      this.inMemory("storage cannot be written (it may be full)", e);
    }
  }

  /** From now on, memory only: storage is neither read nor written again, so older rows there never replace newer ones here. Warns once. */
  private inMemory(why: string, error: unknown): void {
    this.stored = false;
    if (this.warned) return;
    this.warned = true;
    console.warn(`Tilth dev store: ${why}. The garden works, but nothing is saved until the page is reloaded.`, ...(error === undefined ? [] : [error]));
  }

  /** Copies rows that cannot be read to BAD_KEY + the ms now, so they may be written over. False when the copy cannot be written. */
  private keepBad(raw: string): boolean {
    const key = `${BAD_KEY}${this.clock()}`;
    try {
      this.storage.setItem(key, raw);
    } catch {
      return false;
    }
    console.warn(`Tilth dev store: the saved rows could not be read, so they were copied to ${key}.`);
    return true;
  }

  /** This store ticks the session it opened. */
  private own(id: string): void {
    this.ownId = id;
    if (this.every && this.timer === undefined) {
      this.timer = this.every(() => {
        try {
          this.tick();
        } catch (e) {
          console.error("Tilth dev store: a tick failed", e);
        }
      }, TICK_MS);
    }
  }

  /** Lets the session go: no more ticks, and the timer stops. */
  private letGo(): void {
    this.ownId = null;
    this.lastTick = 0;
    this.milli = 0;
    this.shares = new Map();
    if (this.timer !== undefined) this.clear?.(this.timer);
    this.timer = undefined;
  }

  /** Sort 0..n-1: the rows given first, in their order, then the rest of the list (not among them) by their sort, then id. Touches only rows that change. */
  private renumber<T extends Row & { sort: number }>(given: T[], list: T[]): void {
    const first = new Set(given);
    const rest = list.filter((r) => !first.has(r)).sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    [...given, ...rest].forEach((row, i) => {
      if (row.sort === i) return;
      row.sort = i;
      this.touch(row);
    });
  }

  private live<T extends Row>(rows: T[]): T[] {
    return rows.filter((r) => r.deletedAt === null);
  }

  private inSection(sectionId: string | null): SubjectRow[] {
    return this.live(this.db.subjects).filter((s) => s.sectionId === sectionId);
  }

  private nextSort(rows: { sort: number }[]): number {
    return rows.reduce((top, r) => Math.max(top, r.sort + 1), 0);
  }

  private section(id: string): SectionRow {
    const row = this.db.sections.find((s) => s.id === id && s.deletedAt === null);
    if (!row) throw new Error(GONE_SECTION);
    return row;
  }

  private subject(id: string): SubjectRow {
    const row = this.db.subjects.find((s) => s.id === id && s.deletedAt === null);
    if (!row) throw new Error(GONE_SUBJECT);
    return row;
  }

  private openRow(): SessionRow | undefined {
    return this.db.sessions.find((s) => s.status === "open" && s.deletedAt === null);
  }

  private notRunning(subjectId: string): void {
    if (this.openRow()?.subjectId === subjectId) throw new Error("Stop the session first.");
  }

  private ensureTree(legacySeed?: number): TreeRow {
    if (!this.db.tree) {
      const now = this.now();
      this.db.tree = { id: this.newId(), seed: isSeed(legacySeed) ? legacySeed : seedFrom(this.random(4)), totalPoints: 0, updatedAt: now, deviceId: this.db.settings.device_id };
      this.save();
    }
    return this.db.tree;
  }

  /**
   * Ends a session at started_at + focused_s, keeping the points it earned: planted from 10 focused minutes, else discarded. Its one unbroken run (P3: a
   * manual session is one run) is written to the runs table, discarded or not (run stats leave out discarded sessions, spec 3.3), and is its longest run.
   * A planted session plants its plant in the same write (P4), legendaries owed included; returns it, or null when discarded.
   */
  private close(row: SessionRow, endedBy: RunRow["endedBy"]): Planted | null {
    row.endedAt = row.startedAt + row.focusedS * 1000;
    row.status = counts(row.focusedS) ? "planted" : "discarded";
    row.longestRunS = row.focusedS;
    this.touch(row);
    this.db.runs.push({ id: this.newId(), sessionId: row.id, startedAt: row.startedAt, endedAt: row.endedAt, endedBy });
    return row.status === "planted" ? this.plant(row, true) : null;
  }

  /**
   * Plants a planted session's one plant (choosePlant): at its ended_at, in the next slot, the first legendary owed when `legendaries` (not in the pre-P4
   * backfill), else its roll with the epic cap. The first plant of a species writes its unlocks row at planted_at. A session that already has a plant
   * plants nothing more (the Rust half's unique index plant_per_session). Returns the plant with isNew, or null.
   */
  private plant(row: SessionRow, legendaries: boolean): Planted | null {
    if (this.db.plants.some((p) => p.sessionId === row.id)) return null;
    const plantedAt = row.endedAt ?? row.startedAt + row.focusedS * 1000;
    const now = this.now();
    const today = this.localDate(now);
    const choice = choosePlant({
      sessionId: row.id,
      // Rows closed before P3 never had a longest run written (the Rust half's column holds its default 0 for them), so they roll on the first odds row.
      longestRunS: row.longestRunS ?? 0,
      plantedAt,
      plants: this.db.plants,
      legendaries,
      bestStreak: legendaries ? streakOf(today, Object.values(this.db.daily), goalsFrom(this.db.settings)).best : 0,
      totalS: this.totalCountedS(),
      localDate: this.localDate,
    });
    const plant: PlantRow = { ...this.row(), sessionId: row.id, species: choice.species, rarity: choice.rarity, slot: choice.slot, plantedAt };
    this.db.plants.push(plant);
    const isNew = !this.db.unlocks.some((u) => u.kind === "species" && u.ref === choice.species);
    if (isNew) this.db.unlocks.push({ id: this.newId(), kind: "species", ref: choice.species, at: plantedAt, deviceId: this.db.settings.device_id });
    return { ...plantOut(plant), isNew };
  }

  /**
   * The pre-P4 backfill: every planted session with no plant, in the order they ended (ties by id), plants by its roll and the epic cap, owing no
   * legendaries. Idempotent: once each has its plant, it does nothing.
   */
  private backfill(): void {
    const planted = new Set(this.db.plants.map((p) => p.sessionId));
    const waiting = this.db.sessions
      .filter((s) => s.status === "planted" && !planted.has(s.id))
      .map((s) => ({ id: s.id, endedAt: s.endedAt ?? s.startedAt + s.focusedS * 1000, row: s }));
    for (const s of backfillOrder(waiting)) this.plant(s.row, false);
  }

  /** The total counted seconds: the sum of the daily rows (the total hours of spec 2.3, in seconds). */
  private totalCountedS(): number {
    return Object.values(this.db.daily).reduce((sum, r) => sum + r.focusedS, 0);
  }

  /** Writes an unlocks row (animal, at `at`) for every animal whose mark the total counted time reaches and that has none yet, in catalogue order. */
  private unlockAnimals(at: number): void {
    const have = new Set(this.db.unlocks.filter((u) => u.kind === "animal").map((u) => u.ref));
    for (const id of animalsReached(this.totalCountedS(), have)) this.db.unlocks.push({ id: this.newId(), kind: "animal", ref: id, at, deviceId: this.db.settings.device_id });
  }

  /** The restart rule: any session still open was cut short by a quit or a crash, and is closed with what its last tick saved. */
  private recover(now: number): void {
    for (const row of this.db.sessions) {
      if (row.status !== "open") continue;
      this.close(row, "restart");
      row.updatedAt = now;
    }
  }

  /**
   * Works out the streak on `today` and writes the freezes it calls for (streakOf): a missed day's row gets freeze_used, made with 0 seconds and the goal
   * set now for its weekday when it has none. First every past day from the first counted day that has no row gets one, with the goal set now for its
   * weekday (unrowedDays), so it keeps that goal. Saved only when a row was written.
   */
  private applyFreezes(today: Day, now: number): { current: number; best: number; freezeLeft: number } {
    const goals = goalsFrom(this.db.settings);
    const unrowed = unrowedDays(today, Object.values(this.db.daily));
    for (const day of unrowed) {
      this.db.daily[day] = { date: day, focusedS: 0, goalS: goalSecondsOn(day, goals), streakDay: false, freezeUsed: false, updatedAt: now };
    }
    const { freezes, ...streak } = streakOf(today, Object.values(this.db.daily), goals);
    for (const day of freezes) {
      const row = this.db.daily[day] ?? { date: day, focusedS: 0, goalS: goalSecondsOn(day, goals), streakDay: false, freezeUsed: false, updatedAt: now };
      this.db.daily[day] = { ...row, freezeUsed: true, updatedAt: now };
    }
    if (freezes.length > 0 || unrowed.length > 0) this.save();
    return streak;
  }

  /**
   * Each subject's week (weekOf), today first: from its planted sessions and the open one once it has 10 focused minutes (it is then sure to be planted),
   * each by the seconds its ticks put on each day (`days`, as the daily rows have them), or, for a session from before P3 kept them, laid out as
   * [startedAt, startedAt + focusedS s) and split at local midnight (splitByDay). The same sessions give when it was last studied.
   */
  private weeks(today: Day): Map<string, { week: number[]; last: number | null }> {
    const perDay = new Map<string, Map<Day, number>>();
    const last = new Map<string, number>();
    for (const s of this.db.sessions) {
      if (s.deletedAt !== null) continue;
      if (s.status !== "planted" && !(s.status === "open" && s.focusedS >= COUNT_FROM_S)) continue;
      const days = perDay.get(s.subjectId) ?? new Map<Day, number>();
      perDay.set(s.subjectId, days);
      const own = s.days && Object.keys(s.days).length > 0 ? Object.entries(s.days).map(([day, secs]): [Day, number] => [day, secs * 1000]) : null;
      for (const [day, ms] of own ?? splitByDay(s.startedAt, s.startedAt + s.focusedS * 1000, this.localDate)) days.set(day, (days.get(day) ?? 0) + ms);
      const end = s.endedAt ?? s.startedAt + s.focusedS * 1000;
      last.set(s.subjectId, Math.max(last.get(s.subjectId) ?? -Infinity, end));
    }
    const out = new Map<string, { week: number[]; last: number | null }>();
    for (const [id, days] of perDay) out.set(id, { week: weekOf(days, today), last: last.get(id) ?? null });
    return out;
  }

  /** A subject as the contract sends it, with its week (from `weeks`), the week's sum and when it was last studied. */
  private subjectOut(row: SubjectRow, weeks: ReadonlyMap<string, { week: number[]; last: number | null }>): Subject {
    const studied = weeks.get(row.id);
    const week = studied ? studied.week : new Array<number>(7).fill(0);
    return {
      id: row.id,
      sectionId: row.sectionId,
      name: row.name,
      color: row.color,
      sort: row.sort,
      archived: row.archived,
      points: row.points,
      minutes7d: week.reduce((sum, m) => sum + m, 0),
      lastStudiedAt: studied ? studied.last : null,
      week,
    };
  }
}

const sectionOut = (row: SectionRow): Section => ({ id: row.id, name: row.name, sort: row.sort });
const plantOut = (row: PlantRow): Plant => ({ id: row.id, sessionId: row.sessionId, species: row.species, rarity: row.rarity, slot: row.slot, plantedAt: row.plantedAt });
const unlockOrderOut = (rows: readonly UnlockRow[]): Unlock[] => unlockOrder(rows).map((u) => ({ kind: u.kind, ref: u.ref, at: u.at }));
const sessionOut = (row: SessionRow): Session => ({ id: row.id, subjectId: row.subjectId, startedAt: row.startedAt, focusedS: row.focusedS, points: row.points });
