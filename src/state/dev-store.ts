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
//   the epic cap but owing no legendaries; then the restart rule; then any animal or decoration (P7b, spec 2.5) whose mark the total hours
//   already reach gets its unlock, at now.
// - Each tick that brings the total counted seconds (the sum of the daily rows) to an animal's or a decoration's mark writes its unlocks row
//   (animal or decor), at the tick's time. Nothing takes one back.
// - animals.max is 0 to 5 (checkAnimalsMax), default 3.
//
// Storage is never trusted to work (P1 drew the garden with localStorage blocked, and so must P2):
// - Nothing here throws for want of storage. Storage that cannot be read gives a store in memory; one whose write fails keeps working in memory from then
//   on (persistent turns false, and one warning is logged), and stops reading storage too, so older rows there never replace newer ones in memory.
// - Rows that are there but cannot be read (not JSON, or another version) are first copied to tilth.dev.db.bad-<ms>. Only once that copy exists does the
//   store start afresh and write over them; if the copy cannot be written, the store runs in memory and leaves them alone.
// - Two tabs share one tilth.dev.db. Every call reads it again first (only when its revision mark has changed), so no tab writes back rows it has not
//   seen. A tab whose open session another tab closed (by the restart rule, or a stop) lets it go quietly at its next read and stops its timer.
//
// P5 (spec 2.7 "How P5 detects"; the pure rules are in classify.ts and engine-rules.ts, which the Rust half follows too):
// - Rules: the seeds of assets/seeds.json are inserted once, at open, when the setting rules.seeded is absent (then "2"); a garden with
//   "1" gets the two that came later, once (secondSeeding). Rules are soft-deleted, so a deleted seed never comes back on its own; the trash holds them
//   (kind "rules").
// - The simulated tracker: sample({app, title, idleS}) classes one sample at the dev clock and applies it, as the Rust tracker thread does every 5 s;
//   track(minutes, sample) moves the dev clock on in 5 s samples, ticking every 60 s of it. The tracker is available once the first sample comes (with
//   tracker.on), in memory only, as engine.rs's set_tracker_available.
// - Every session this store runs keeps its state in memory (engine-rules.ts Engine, as db.rs keeps engine::Live beside the row). A manual session is
//   driven by samples while the tracker is on and available, else by the wall clock as in P2 (addClock: one run from its start, so P3's numbers stand);
//   it moves between the two when either changes (the clock is first brought up to date, and the first sample after covers 0). Its runs rows are
//   inserted when a run starts (ended_by null) and written at its end and at each tick; its counters at each tick. Each tick credits its focused
//   seconds, every minute weighed by its run (weighRuns). It closes at started_at + (focused + idle + distracted) s, planted from 10 minutes, its open run
//   ended 'stop' or 'restart'; a session that never had a run row gets P3's one run; longest_run_s is its longest run.
// - An auto session opens on a STUDY sample with no session open; it is owned like a manual one but credits nothing. Its row is written when a run
//   starts or ends and at each 60 s save (which sends no tick). It closes at the first sample or save 300 s past its last STUDY sample ('close'), at a
//   manual Start ('manual'), at Stop ('stop': counted when it went to the inbox, with one tick crediting nothing, as db_p5.rs stop_auto) or at the next
//   open ('restart', by last_study_at as last saved), always ending at its last STUDY sample: 'inbox' from 10 focused minutes, else 'discarded'.
// - resolveInbox: plant credits the minutes on the days they happened (minutesAlong, weighInbox) and plants at now; reassign, split (splitSession) and
//   discard. A subject given must not be deleted or archived; plant with none takes the session's own if it is live. lockinRespond with nothing showing
//   fails ("The overlay is not showing."). Events: "tilth://sample", "tilth://lockin", "tilth://inbox", and "tilth://planted" and "tilth://goal" (today
//   only) from a plant.
// - Privacy: a sample's app name and title reach classify and nothing else; no row, event or log holds them.
//
// P6 (spec 2.10; the counting is in stats-rules.ts, which both backends' rows go through):
// - getStats only reads rows, as stats.rs does: planted sessions, and the open manual one as its last tick saved it once that holds 10 focused minutes
//   (its end: that tick's moment, or its last run's end if later). A session with no days of its own is laid out from its start and split at midnight.
// - A lock-in answer keeps when it was given (blocks.respondedAt, the Rust half's migration 006): the dev clock at the press; null when ignored.
// - exportJson gives every table of the Rust half's schema in its column names, so a dev export reads like the app's. Three things are not kept here and
//   are filled in: a session day's id ("<session id>/<date>"), and a settings row's updated_at (when it was exported). saveCsv puts a byte order mark first.
// - demoStats is a dev helper: it writes a seeded history's session, run and block rows directly, and plants each session through the inbox's own rule.
//
// P7 (spec 2.8, 2.11; the pure rules are in desktop-rules.ts, seen-rules.ts and import-rules.ts, which the Rust half follows too):
// - The desktop is made up, since no page has a tray, a login entry, a global hotkey or a second window. Its settings are kept as the Rust half keeps them
//   and answer by its rules and words; the hotkeys in desktop-rules.ts OTHER_APPS are always taken by "another app". Whether it opens at login is kept in
//   LOGIN_KEY, outside the garden, as the system keeps it. openGarden and shown() (dev only) send the window's events; quitApp only says so in the console.
// - markSeen writes the one events row of type "seen"; getWhatsNew reads it (seen-rules.ts).
// - Backups are copies of the rows in localStorage, listed in BACKUPS_KEY: at the first opening of a day, and before an import. A browser has little room,
//   so 2 daily ones and 1 from before an import are kept (the app: 7 and 3), and rows over BACKUP_MAX characters get no daily one. An import whose backup
//   cannot be written changes nothing. In memory only (no storage), there are none.
// - importJson checks the file whole (import-rules.ts), builds the new rows beside the old and puts them in place in one write, for which the daily backups
//   give way if need be, never the one just made. With no room even so it fails and nothing is changed. The new garden then gets the day's backup.
// - Recovery is only acted out: with the option `trouble` the store opens as if the garden could not be ("damaged", or from a "newer" Tilth), every call
//   about the garden fails with the app's words, and recover() really does restore the newest backup, or starts a new garden, with the rows that were
//   there kept under ASIDE_KEY. Rows that truly cannot be read are still copied aside and started afresh, as P2 decided.
//
// P8 (spec 2.8 "How P8 puts Tilth on a Mac"):
// - With the option `desktop.mac` the store stands in for a Mac, whose permission to read window titles is `desktop.titles`: "on", "off" or "lost". Which of
//   the last two it is comes from the setting titles.had, as in the app, so opening the store sets that note to what the option asks for. Nothing a page
//   can do gives or takes the permission: askTitles changes nothing, and restartApp calls `restart` (the browser reloads the page). allowTitles, a check's
//   (window.__tilth.devStore.allowTitles(true) under ?dev), stands in for the switch in System Settings, and the pages hear of it as they do from the tracker.

import {
  addToDay,
  cleanColor,
  cleanName,
  COUNT_FROM_S,
  counts,
  type Day,
  type DayRow,
  dayFromNumber,
  dayNumber,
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
import { animalsMaxFrom, animalsReached, backfillOrder, choosePlant, decorReached, type Rarity, unlockOrder } from "./plant-rules.ts";
import { type Classed, classify, cmpText, inRuleOrder, type RuleFlag, type RuleKind, type MatchOn, rulesInForce, type Sample, type SampleState } from "./classify.ts";
import {
  applySample,
  autoStatus,
  autoSubject,
  cleanRule,
  dueToClose,
  addClock,
  type Engine,
  endRun,
  focusS,
  freshLockin,
  goalLeftS,
  idleLimitFrom,
  keptDistractMs,
  keptIdleMs,
  type Lockin,
  LOCKIN_KEY,
  lockinOnSample,
  lockinRespond,
  NOT_SHOWING,
  longestRunMs,
  MAX_GAP_S,
  minutesAlong,
  newEngine,
  newLockin,
  type Run,
  runBonus,
  type RunEnd,
  runEndedAt,
  runOrder,
  SAMPLE_MS,
  secondsByDay,
  secondSeeding,
  SEEDED_KEY,
  seedRules,
  shown,
  splitSession,
  switchOn,
  TITLES_KEY,
  titlesOf,
  TRACKER_KEY,
  weighInbox,
  weighRuns,
} from "./engine-rules.ts";
import { checkHotkey, DESKTOP_SWITCHES, desktopFrom, hotkeyKey, isOwnSetting, linkKeys, MOVE_FIRST, NO_AUTOSTART, QUIET_KEY, WIDGET_KEY } from "./desktop-rules.ts";
import { type Import, type ImportRow, isDeviceSetting, KEY_MAX, readImport, SETTINGS_MAX, summaryOf, VALUE_MAX } from "./import-rules.ts";
import { cleanSetting } from "./settings-rules.ts";
import { type Had, hadFrom, SEEN, whatsNew } from "./seen-rules.ts";
import { lookBackMs, type StretchRun, stretchMs, type Visit, visitAt, walkRuns } from "./visitor-rules.ts";
import templatesFile from "../../assets/templates.json" with { type: "json" };
import { hash32 } from "../world/world.ts";
import seedsFile from "../../assets/seeds.json" with { type: "json" };
import { devApps } from "./dev-apps.ts";
import type {
  App,
  Deleted,
  Desktop,
  Garden,
  Goal,
  HotkeyAction,
  ImportSummary,
  InboxAction,
  InboxEvent,
  InboxSession,
  Kind,
  LinkAction,
  LinkState,
  LockinEvent,
  Plant,
  Planted,
  Recover,
  Recovery,
  Resolved,
  Rule,
  RuleInput,
  RulePatch,
  SampleEvent,
  Section,
  Session,
  StatsData,
  StatsSession,
  Stopped,
  Store,
  Subject,
  SubjectPatch,
  Tick,
  Titles,
  TitlesList,
  Trash,
  Unlock,
  WhatsNew,
} from "./types.ts";

/** The one localStorage key the dev store keeps its rows in, written whole so a credit is one write. */
export const DB_KEY = "tilth.dev.db";
/** How far the dev clock runs ahead of the real one, in ms (dev only: lets a check skip time). */
export const SKEW_KEY = "tilth.dev.skew";
/** Unreadable rows are copied to this key plus the ms they were found at, before anything is written over them. */
export const BAD_KEY = `${DB_KEY}.bad-`;
/** P7: the list of backups kept, newest first; each one's rows are under this key, a dash and its slot. */
export const BACKUPS_KEY = "tilth.dev.backups";
/** P7: rows that a recovery set aside, plus the ms it did. */
export const ASIDE_KEY = `${DB_KEY}.damaged-`;
/** P7: "1" when the made-up system opens Tilth at login. */
export const LOGIN_KEY = "tilth.dev.login";
/** P7: the most characters of rows that get a daily backup. localStorage holds about 5 million in all. */
export const BACKUP_MAX = 500_000;
/** P7: what every call about the garden says while it cannot be opened (backup.rs SHUT). */
export const SHUT = "The garden is not open.";
const TROUBLE: Record<Recovery["kind"], string> = {
  damaged: "The garden's file is damaged.",
  busy: "Another program is using the garden's file.",
  newer: "This garden was made by a newer Tilth. Update Tilth to open it.",
};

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
  /** Saves a file where the user will find it and returns the name it got (the browser's download). Left out, exports fail. */
  saveFile?: (name: string, text: string, type: string) => string;
  /** P7: opens as if the garden could not be, to try the recovery window. */
  trouble?: Recovery["kind"];
  /** P7: the made-up desktop: a tray icon (default true), an installed copy that can open at login (default true), and a Mac (default false). P8: whether
   * that Mac lets Tilth read window titles (default "on"), and whether its copy is in a folder that stays (default true). */
  desktop?: { tray?: boolean; installed?: boolean; mac?: boolean; titles?: Titles; titlesList?: TitlesList; stays?: boolean };
  /** Whether a browser with Tilth's extension answers as the store opens, so that a session can be locked to a link (spec 2.16). Default false. */
  link?: boolean;
  /** P8: starts the app again: the browser reloads the page. Left out, nothing happens. */
  restart?: () => void;
}

/** P7: one backup in BACKUPS_KEY. */
interface BackupEntry {
  /** Where its rows are: `${BACKUPS_KEY}-${slot}`. */
  slot: string;
  why: "daily" | "import";
  date: Day;
  at: number;
}
/** How many of each kind are kept. */
const BACKUPS_KEPT: Record<BackupEntry["why"], number> = { daily: 2, import: 1 };

/** What demoStats wrote. */
export interface DemoFilled {
  /** The first day with a session in it. */
  from: Day | null;
  sessions: number;
  focusedMinutes: number;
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
  /** null: an auto session with no mapped subject ("Unsorted"). */
  subjectId: string | null;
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
  /** P5: idle and distracted seconds, as of the last save. Missing before P5. */
  idleS?: number;
  distractedS?: number;
  /** P5, auto: the last STUDY sample's time, as of the last save (the Rust half's sessions.last_study_at). */
  lastStudyAt?: number | null;
}
interface RunRow {
  id: string;
  sessionId: string;
  startedAt: number;
  endedAt: number;
  /** null while the run is still going (P5). */
  endedBy: RunEnd | null;
}
interface RuleRow extends Row {
  kind: RuleKind;
  matchOn: MatchOn;
  pattern: string;
  label: string;
  subjectId: string | null;
  enabled: boolean;
  flag: RuleFlag | null;
  sort: number;
}
interface BlockRow {
  id: string;
  sessionId: string;
  ruleId: string;
  at: number;
  response: "back" | "allow5" | "ignored" | null;
  /** P6: when Back to work or Allow 5 min was pressed; null for an ignored one. Missing before P6. */
  respondedAt?: number | null;
  deviceId: string;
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
  /** P5: allow, block and map rules, and each lock-in appearance. Missing before P5. */
  rules: RuleRow[];
  blocks: BlockRow[];
}

const empty = (): Db => ({ rev: 0, by: "", version: 1, sections: [], subjects: [], sessions: [], tree: null, settings: {}, daily: {}, runs: [], events: [], plants: [], unlocks: [], rules: [], blocks: [] });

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
    rules: Array.isArray(db.rules) ? db.rules : [],
    blocks: Array.isArray(db.blocks) ? db.blocks : [],
  };
}

const isSeed = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;

// Messages and limits shared word for word with the Rust half (db.rs), so a call fails the same way in the browser and in the app.
const GONE_SECTION = "That section is gone.";
const GONE_SUBJECT = "That subject is gone.";
const GONE_RULE = "That rule is gone.";
const NOT_IN_INBOX = "That session is not in the inbox.";
const PICK_SUBJECT = "Pick a subject first.";
const ACTION_ERROR = "Unknown action.";
const ARCHIVED = "That subject is archived.";
/** What linklock.rs says of a link. */
const NOT_A_LINK = "That is not a link.";
const LINK_NOT_READY = "Tilth's extension is not in the browser yet.";
const NO_LINK_LOCK = "No session is locked to a link.";
const LINK_OFF: Readonly<LinkState> = { phase: "off", browser: null, away: false, stuck: false, lost: false, returns: 0, keys: "" };
const DEVICE_KEY = "device_id";
/** stats.rs BAD_FILE_NAME, and the names save_csv takes. */
const FILE_NAME_ERROR = "Not a valid file name.";
const CSV_NAME = /^tilth-[a-z0-9-]+\.csv$/;
/** The Rust half's schema version (PRAGMA user_version): how many migrations it has. */
const SCHEMA = 6;
/** Most days demoStats fills: five years. */
const DEMO_MAX_DAYS = 1830;

/** "sections" or "section", "subjects" or "subject", "rules" or "rule", as the Rust half's Kind::parse takes them. */
function parseKind(kind: unknown): "sections" | "subjects" | "rules" {
  if (kind === "sections" || kind === "section") return "sections";
  if (kind === "subjects" || kind === "subject") return "subjects";
  if (kind === "rules" || kind === "rule") return "rules";
  throw new Error("Unknown kind.");
}

export class DevStore implements Store {
  private readonly storage: KeyValue;
  private readonly clock: () => number;
  private readonly random: (n: number) => Uint8Array;
  private readonly every?: (fn: () => void, ms: number) => unknown;
  private readonly clear?: (handle: unknown) => void;
  private readonly localDate: (ms: number) => Day;
  private readonly saveFile?: (name: string, text: string, type: string) => string;
  private db: Db = empty();
  private readonly listeners = new Set<(tick: Tick) => void>();
  private readonly goalListeners = new Set<(goal: Goal) => void>();
  private readonly plantedListeners = new Set<(planted: Planted) => void>();
  private readonly sampleListeners = new Set<(sample: SampleEvent) => void>();
  private readonly lockinListeners = new Set<(lockin: LockinEvent) => void>();
  private readonly inboxListeners = new Set<(inbox: InboxEvent) => void>();
  private readonly desktopListeners = new Set<(desktop: Desktop) => void>();
  private readonly composeListeners = new Set<(event: object) => void>();
  private readonly shownListeners = new Set<(event: { shown: boolean }) => void>();
  private readonly changedListeners = new Set<(event: object) => void>();
  private readonly editedListeners = new Set<(event: object) => void>();
  private readonly settingsListeners = new Set<(event: object) => void>();
  private readonly linkListeners = new Set<(link: LinkState) => void>();
  /** The link lock as linklock.rs has it, with the extension made up. */
  private link: LinkState = { ...LINK_OFF };
  /** P8: what macOS says of the permission; null when this is no Mac. */
  private titlesReadable: boolean | null;
  private readonly restart: () => void;
  /** P7: the made-up desktop, and why the garden is shut (null: it is open). */
  private readonly system: { tray: boolean; installed: boolean; mac: boolean; stays: boolean; titlesList?: TitlesList };
  private atLogin = false;
  private trouble: Recovery["kind"] | null = null;
  /** "busy" is let go on the second try. */
  private tries = 0;
  /** P5: the state in memory of the session this store runs (engine-rules.ts), whether samples or the clock drive it (a manual one), and the overlay's. */
  private engine: Engine | null = null;
  private mode: "samples" | "clock" = "clock";
  private lockin: Lockin = newLockin();
  /** P5: whether the simulated tracker has given a sample (with tracker.on). In memory only. */
  private trackerAvailable = false;
  /** P5: the dev clock at this store's last tick, so track() ticks every 60 s of dev time. */
  private lastTickAt = 0;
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
  /** Dev clock ms skipped (skip) since the last tick: counted in full, outside the gap cap, since a skip is study tried in a moment, not a sleep. */
  private skipped = 0;
  private skew = 0;
  /** Set only while demoStats runs: its own seeded ids, and no saving until it is done. */
  private demoIds: (() => string) | null = null;

  /** Never throws: with storage that cannot be read or written, the store runs in memory. */
  constructor(options: DevStoreOptions) {
    this.storage = options.storage;
    this.clock = options.clock;
    this.random = options.random;
    this.every = options.every;
    this.clear = options.clear;
    this.localDate = options.localDate ?? localDateOf;
    this.saveFile = options.saveFile;
    const mac = options.desktop?.mac ?? false;
    this.system = { tray: options.desktop?.tray ?? true, installed: options.desktop?.installed ?? true, mac, stays: !mac || (options.desktop?.stays ?? true), titlesList: options.desktop?.titlesList };
    const titles = options.desktop?.titles ?? "on";
    this.titlesReadable = mac ? titles === "on" : null;
    this.restart = options.restart ?? (() => {});
    if (options.link) this.link = { ...LINK_OFF, browser: "Google Chrome" };
    this.trouble = options.trouble ?? null;
    this.tag = Array.from(this.random(4), (v) => v.toString(16).padStart(2, "0")).join("");
    try {
      this.atLogin = this.storage.getItem(LOGIN_KEY) === "1";
    } catch {
      // No storage: off.
    }
    let raw: string | null = null;
    // P7: a garden that is shut is not read, let alone written.
    if (this.trouble) {
      try {
        this.skew = this.keptSkew();
      } catch (e) {
        this.inMemory("storage cannot be read", e);
      }
      return;
    }
    try {
      this.skew = this.keptSkew();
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
    const known = this.db.sessions.length + this.db.subjects.length + this.db.sections.length > 0;
    if (this.titlesReadable === false) {
      if (titles === "lost") this.db.settings[TITLES_KEY] = "1";
      else delete this.db.settings[TITLES_KEY];
    }
    this.open();
    if (known) this.dailyBackup();
  }

  private keptSkew(): number {
    const kept = Number(this.storage.getItem(SKEW_KEY));
    return Number.isFinite(kept) && kept > 0 ? kept : 0;
  }

  /** What every launch does to the rows it finds, whoever wrote them. */
  private open(): void {
    const now = this.now();
    if (!this.db.settings.device_id) this.db.settings.device_id = this.newId();
    this.seedOnce(now);
    // P4 opens the garden: the planted sessions from before it get their plants first, then the restart rule, then the animals and
    // decorations already earned.
    this.backfill();
    this.restartRule(now);
    this.unlockByHours(now);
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
    if (!this.stored || this.trouble) return;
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

  /** What every call about the garden does first: fails while it is shut, then reads the rows again if another tab wrote them. */
  private ready(): void {
    if (this.trouble) throw new Error(SHUT);
    this.refresh();
  }

  /** Unix ms by the dev clock. */
  now(): number {
    return this.clock() + this.skew;
  }

  /** Dev only: moves the dev clock on by `ms` and ticks at once, so an hour of study can be tried in a moment. The skew is kept across reloads. */
  skip(ms: number): Tick | undefined {
    if (!(ms > 0)) return undefined;
    this.skew += ms;
    if (this.ownId !== null) this.skipped += ms;
    try {
      this.storage.setItem(SKEW_KEY, String(this.skew));
    } catch {
      // The skew holds until the page reloads, nothing more.
    }
    return this.tick();
  }

  // ---- the contract ----

  async getGarden(legacySeed?: number): Promise<Garden> {
    this.ready();
    this.ensureTree(legacySeed);
    const now = this.now();
    // As the Rust half does on every read: any planted session still without a plant, and any animal or decoration earned with no row (none,
    // once opened).
    const had = this.db.plants.length + this.db.unlocks.length;
    this.backfill();
    this.unlockByHours(now);
    if (this.db.plants.length + this.db.unlocks.length !== had) this.save();
    const today = this.localDate(now);
    const streak = this.applyFreezes(today, now);
    const titles = titlesOf(this.titlesReadable, this.db.settings[TITLES_KEY] === "1");
    // P8: the first time they can be read is noted, so that later they can be lost.
    if (this.titlesReadable && this.db.settings[TITLES_KEY] !== "1") {
      this.db.settings[TITLES_KEY] = "1";
      this.save();
    }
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
      openSession: open ? this.sessionNow(open) : null,
      startSubjectId: this.startSubject(),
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
      visit: this.visitNow(now),
      stretchS: this.stretchS(now),
      inboxCount: this.inboxRows().length,
      tracker: { on: switchOn(this.db.settings, TRACKER_KEY), available: this.trackerAvailable, titles },
    };
  }

  async createSection(name: string): Promise<Section> {
    this.ready();
    const clean = cleanName(name);
    const row: SectionRow = { ...this.row(), name: clean, sort: this.nextSort(this.live(this.db.sections)) };
    this.db.sections.push(row);
    this.save();
    this.edited();
    return sectionOut(row);
  }

  async renameSection(id: string, name: string): Promise<void> {
    this.ready();
    const clean = cleanName(name);
    const row = this.section(id);
    row.name = clean;
    this.touch(row);
    this.save();
    this.edited();
  }

  /** Soft-deletes the section. Its subjects move to no section, after the ones already there, in the order they had. */
  async deleteSection(id: string): Promise<void> {
    this.ready();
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
    this.edited();
  }

  async createSubject(name: string, sectionId: string | null, color?: string): Promise<Subject> {
    this.ready();
    // Checked in the Rust half's order: name, colour, then the section.
    const clean = cleanName(name);
    const given = color === undefined || color === null ? null : cleanColor(color);
    const section = sectionId ?? null;
    if (section !== null) this.section(section);
    const picked = given ?? pickColor(this.live(this.db.subjects).map((s) => s.color));
    const row: SubjectRow = { ...this.row(), sectionId: section, name: clean, color: picked, sort: this.nextSort(this.inSection(section)), archived: false, points: 0 };
    this.db.subjects.push(row);
    this.save();
    this.edited();
    return this.subjectOut(row, this.weeks(this.localDate(this.now())));
  }

  async updateSubject(id: string, patch: SubjectPatch): Promise<Subject> {
    this.ready();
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
    this.edited();
    return this.subjectOut(row, this.weeks(this.localDate(this.now())));
  }

  async archiveSubject(id: string, archived: boolean): Promise<void> {
    this.ready();
    const row = this.subject(id);
    if (archived) this.notRunning(id);
    row.archived = archived;
    this.touch(row);
    this.save();
    this.edited();
  }

  /** Soft-deletes the subject. Its points stay in the tree's total: the trunk keeps them. */
  async deleteSubject(id: string): Promise<void> {
    this.ready();
    const row = this.subject(id);
    this.notRunning(id);
    row.deletedAt = this.now();
    this.touch(row);
    this.save();
    this.edited();
  }

  /**
   * Moves every session and point of `fromId` into `intoId`, then soft-deletes `fromId`. The tree's total does not change. As in the Rust half, only
   * `fromId` must not be running: merging into the running subject is fine, and its session keeps ticking for it.
   */
  async mergeSubjects(fromId: string, intoId: string): Promise<Subject> {
    this.ready();
    if (fromId === intoId) throw new Error("A subject cannot merge into itself.");
    const from = this.subject(fromId);
    const into = this.subject(intoId);
    this.notRunning(fromId);
    for (const s of this.db.sessions) {
      if (s.subjectId !== fromId) continue;
      s.subjectId = intoId;
      this.touch(s);
    }
    // Its keyword rules sort to the other subject now, deleted ones too, so one restored later still has a subject (db.rs merge_subjects).
    for (const r of this.db.rules) {
      if (r.subjectId !== fromId) continue;
      r.subjectId = intoId;
      this.touch(r);
    }
    into.points += from.points;
    from.points = 0;
    from.deletedAt = this.now();
    this.touch(into);
    this.touch(from);
    this.save();
    this.edited();
    return this.subjectOut(into, this.weeks(this.localDate(this.now())));
  }

  /**
   * The ids given come first, in that order, with sort 0..k-1; every other live row of the list follows in its current order (sort, then id) with k..n-1.
   * The list is all live sections, or the live subjects of `sectionId` (left out or null: in no section), which the given subjects all move into. Then the
   * lists the moved subjects left are numbered 0..m-1 again in their current order, so no gaps remain. An unknown, deleted or repeated id fails the whole
   * call and changes nothing. The Rust half follows the same rule.
   */
  async reorder(kind: Kind, ids: string[], sectionId?: string | null): Promise<void> {
    this.ready();
    const which = parseKind(kind);
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length) throw new Error("The list repeats an item.");
    if (which === "rules") {
      const given = ids.map((id) => this.ruleRow(id));
      this.renumber(given, this.live(this.db.rules));
    } else if (which === "sections") {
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
    this.edited();
  }

  async startSession(subjectId: string, link?: string | null, whole?: boolean): Promise<Session> {
    // As linklock.rs prepare: before anything is started. Whether the whole site counts is the extension's to know.
    const keys = link === undefined || link === null ? null : this.linkReady(link, whole);
    this.ready();
    const before = this.openRow();
    if (before && before.source === "manual") throw new Error("A session is already running.");
    const subject = this.subject(subjectId);
    if (subject.archived) throw new Error(ARCHIVED);
    const now = this.now();
    // P5: an auto session open closes first, at its last STUDY sample.
    if (before) this.closeAuto(before, "manual", now);
    const row: SessionRow = { ...this.row(), subjectId, source: "manual", startedAt: now, endedAt: null, focusedS: 0, points: 0, status: "open", idleS: 0, distractedS: 0, longestRunS: 0 };
    this.db.sessions.push(row);
    this.lastTick = now;
    this.skipped = 0;
    this.lastTickAt = now;
    this.milli = 0;
    this.shares = new Map();
    this.engine = newEngine("manual", now);
    this.mode = this.tracking() ? "samples" : "clock";
    this.lockin = newLockin();
    this.save();
    this.own(row.id);
    if (keys !== null) {
      this.linkIs({ ...LINK_OFF, browser: this.link.browser, phase: "waiting", keys });
      // The made-up browser opens the link at once.
      this.linkIs({ phase: "on" });
    }
    this.emit(this.changedListeners, {}, "changed");
    return this.sessionNow(row);
  }

  async stopSession(): Promise<Stopped> {
    this.ready();
    const open = this.openRow();
    if (!open) throw new Error("No session is running.");
    const now = this.now();
    if (open.source === "auto") {
      // P5 (an interpretation): Stop closes an auto session as its 5 minutes would, at its last STUDY sample.
      this.closeAuto(open, "stop", now);
      // As db_p5.rs stop_auto: counted when it went to the inbox, and one last tick that credits nothing.
      const tick: Tick = { subjectId: open.subjectId ?? "", pointsDelta: 0, totalPoints: this.ensureTree().totalPoints, focusedS: open.focusedS };
      this.emit(this.listeners, tick, "tick");
      this.emit(this.changedListeners, {}, "changed");
      return { session: sessionOut(open), counted: open.status === "inbox", planted: null };
    }
    // This store's own session gains the time since its last tick first. One another tab opened is closed with what its last tick saved.
    if (open.id === this.ownId) this.tick();
    const planted = this.closeManual(open, "stop", now);
    this.letGo();
    this.save();
    if (this.link.phase !== "off") this.linkIs({ ...LINK_OFF, browser: this.link.browser });
    if (planted) {
      for (const listener of this.plantedListeners) {
        try {
          listener({ ...planted });
        } catch (e) {
          console.error("Tilth dev store: a planted listener failed", e);
        }
      }
    }
    this.emit(this.changedListeners, {}, "changed");
    return { session: sessionOut(open), counted: open.status === "planted", planted };
  }

  async getSettings(): Promise<Record<string, string>> {
    this.ready();
    return { ...this.db.settings };
  }

  async setSetting(key: string, value: string): Promise<void> {
    this.ready();
    // The Rust half's rule and words: the key trimmed, both within their lengths, device_id in any letter case refused, at most SETTINGS_MAX keys.
    const name = typeof key === "string" ? key.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "") : "";
    if (typeof value !== "string") throw new Error("A setting's value is text.");
    if (name === "" || [...name].length > KEY_MAX || [...value].length > VALUE_MAX) throw new Error("That setting is too long or empty.");
    // device_id, P5's rules.seeded and P8's titles.had, in any letter case, as the Rust half refuses them.
    if ([DEVICE_KEY, SEEDED_KEY, TITLES_KEY].includes(name.toLowerCase())) throw new Error("That setting cannot be changed.");
    // P7: hotkeys and the widget change through calls of their own.
    if (isOwnSetting(name.toLowerCase())) throw new Error("That setting cannot be changed.");
    // The value is checked before the cap, as the Rust half checks.
    const kept = cleanSetting(name, value, this.localDate(this.now()));
    const weekday = goalWeekday(name);
    if (!Object.prototype.hasOwnProperty.call(this.db.settings, name) && Object.keys(this.db.settings).length >= SETTINGS_MAX) throw new Error("Too many settings.");
    // The days already past take a row with the goal they had, before it changes.
    if (weekday !== null) this.applyFreezes(this.localDate(this.now()), this.now());
    this.db.settings[name] = kept;
    // P5: a manual session this store runs moves between samples and the clock as the tracker is turned off or on.
    if (name === TRACKER_KEY && this.ownId !== null && this.openRow()?.source === "manual") {
      if (value === "0") this.toClock(this.now());
      else if (this.trackerAvailable) this.toSamples(this.now());
    }
    if (weekday !== null) {
      // Today's row takes its weekday's new goal; past rows keep theirs. A row is not made for it: the goal set now stands for a day with no row.
      const now = this.now();
      const today = this.localDate(now);
      const row = this.db.daily[today];
      if (row && weekdayOf(today) === weekday) this.db.daily[today] = { ...regoal(row, Number(kept) * 60), updatedAt: now };
    }
    this.save();
    if (name === QUIET_KEY || DESKTOP_SWITCHES.includes(name)) this.desktopChanged();
    this.edited();
  }

  async listTrash(): Promise<Trash> {
    this.ready();
    const weeks = this.weeks(this.localDate(this.now()));
    return {
      sections: trashOrder(this.db.sections.filter((s) => s.deletedAt !== null)).map((s): Deleted<Section> => ({ ...sectionOut(s), deletedAt: s.deletedAt as number })),
      subjects: trashOrder(this.db.subjects.filter((s) => s.deletedAt !== null)).map((s): Deleted<Subject> => ({ ...this.subjectOut(s, weeks), deletedAt: s.deletedAt as number })),
      rules: trashOrder(this.db.rules.filter((r) => r.deletedAt !== null)).map((r): Deleted<Rule> => ({ ...ruleOut(r), deletedAt: r.deletedAt as number })),
    };
  }

  /** Brings a deleted row back, last in its list. A subject whose section is still deleted comes back in no section. */
  async restore(kind: Kind, id: string): Promise<void> {
    this.ready();
    const which = parseKind(kind);
    if (which === "rules") {
      const row = this.db.rules.find((r) => r.id === id && r.deletedAt !== null);
      if (!row) throw new Error("That is not in the trash.");
      row.sort = this.nextSort(this.live(this.db.rules));
      row.deletedAt = null;
      this.touch(row);
    } else if (which === "sections") {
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
    this.edited();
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
    this.lastTickAt = now;
    // P5: an auto session credits nothing. Its row is saved from the engine, and it closes once 300 s have passed since its last STUDY sample.
    if (open.source === "auto") return this.tickAuto(open, now);
    const engine = this.engine;
    // P5: driven by samples, its focus is already in the engine; by the clock, the whole seconds since the last tick go on its run (P2).
    const secs = engine && this.mode === "samples" ? 0 : this.clockSecs(now);
    const day = this.localDate(now);
    if (day !== this.tickDay) {
      this.applyFreezes(day, now);
      this.tickDay = day;
    }
    const before = open.focusedS;
    if (engine) {
      addClock(engine, secs * 1000, now, () => this.newId());
      open.focusedS = focusS(engine);
    } else open.focusedS += secs;
    const kept = this.db.daily[day];
    const goalS = kept ? kept.goalS : goalSecondsOn(day, goalsFrom(this.db.settings));
    const share = this.shares.get(day) ?? { otherS: kept?.focusedS ?? 0, minutes: 0 };
    const weighed = engine ? weighRuns(before, open.focusedS, this.milli, share, goalS, (m) => runBonus(engine, m)) : weigh(before, open.focusedS, this.milli, share, goalS);
    this.persist(open);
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
      goal = this.goalOnce(day, next.reached, next.row, now);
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
    // An animal or a decoration whose mark this tick's counted time reached unlocks with it.
    this.unlockByHours(now);
    this.save();
    const tick: Tick = { subjectId: open.subjectId ?? "", pointsDelta: delta, totalPoints: tree.totalPoints, focusedS: open.focusedS };
    this.emit(this.listeners, tick, "tick");
    if (goal) this.emit(this.goalListeners, goal, "goal");
    return tick;
  }

  // ---- P5: rules, the inbox, lock-in, the simulated tracker ----

  /** Made up (dev-apps.ts): a page cannot know the computer's. */
  async listApps(): Promise<App[]> {
    return devApps(this.system.mac);
  }

  async listRules(): Promise<Rule[]> {
    this.ready();
    return inRuleOrder(this.live(this.db.rules)).map(ruleOut);
  }

  async createRule(input: RuleInput): Promise<Rule> {
    this.ready();
    const clean = cleanRule(input, this.liveSubjectIds());
    const row: RuleRow = { ...this.row(), ...clean, sort: this.nextSort(this.live(this.db.rules)) };
    this.db.rules.push(row);
    this.save();
    return ruleOut(row);
  }

  async updateRule(id: string, patch: RulePatch): Promise<Rule> {
    this.ready();
    const row = this.ruleRow(id);
    const p = (patch ?? {}) as RulePatch;
    const pick = <K extends keyof RulePatch>(key: K, kept: RuleInput[K]): RuleInput[K] => (p[key] === undefined ? kept : (p[key] as RuleInput[K]));
    const kind = pick("kind", row.kind) as RuleKind;
    const merged: RuleInput = {
      kind,
      matchOn: pick("matchOn", row.matchOn) as MatchOn,
      pattern: pick("pattern", row.pattern) as string,
      label: pick("label", row.label) as string,
      subjectId: pick("subjectId", row.subjectId),
      enabled: pick("enabled", row.enabled),
      flag: pick("flag", row.flag),
    };
    const clean = cleanRule(merged, this.liveSubjectIds());
    Object.assign(row, clean);
    this.touch(row);
    this.save();
    return ruleOut(row);
  }

  async deleteRule(id: string): Promise<void> {
    this.ready();
    const row = this.ruleRow(id);
    row.deletedAt = this.now();
    this.touch(row);
    this.save();
  }

  async reorderRules(ids: string[]): Promise<void> {
    return this.reorder("rules", ids);
  }

  async listInbox(): Promise<InboxSession[]> {
    this.ready();
    return this.inboxOut();
  }

  async resolveInbox(id: string, action: InboxAction, subjectId?: string | null, splitAt?: number | null): Promise<Resolved> {
    this.ready();
    if (action !== "plant" && action !== "reassign" && action !== "split" && action !== "discard") throw new Error(ACTION_ERROR);
    const row = this.db.sessions.find((s) => s.id === id && s.deletedAt === null && s.status === "inbox");
    if (!row) throw new Error(NOT_IN_INBOX);
    const now = this.now();
    const count = this.inboxRows().length;
    let planted: Planted | null = null;
    let goal: Goal | undefined;
    if (action === "plant") {
      ({ planted, goal } = this.plantInbox(row, this.inboxSubject(subjectId ?? null, row.subjectId), now));
    } else if (action === "reassign") {
      if (subjectId === null || subjectId === undefined) throw new Error(PICK_SUBJECT);
      row.subjectId = this.inboxSubject(subjectId, null).id;
      this.touch(row);
    } else if (action === "split") {
      this.split(row, typeof splitAt === "number" ? splitAt : NaN, now);
    } else {
      row.status = "discarded";
      this.touch(row);
    }
    this.save();
    this.inboxChanged(count);
    if (planted) this.emit(this.plantedListeners, { ...planted }, "planted");
    if (goal) this.emit(this.goalListeners, goal, "goal");
    return { planted, sessions: this.inboxOut() };
  }

  async lockinRespond(action: "back" | "allow5"): Promise<void> {
    this.ready();
    const now = this.now();
    const answered = lockinRespond(this.lockin, action, now);
    if (!answered) throw new Error(NOT_SHOWING);
    const block = this.db.blocks.find((b) => b.id === answered.blockId);
    if (block && block.response === null) {
      block.response = action;
      block.respondedAt = now;
    }
    this.save();
    this.sendLockin(false, answered.blockId, answered.ruleId);
  }

  async onSample(handler: (sample: SampleEvent) => void): Promise<() => void> {
    this.sampleListeners.add(handler);
    return () => {
      this.sampleListeners.delete(handler);
    };
  }

  async onLockin(handler: (lockin: LockinEvent) => void): Promise<() => void> {
    this.lockinListeners.add(handler);
    return () => {
      this.lockinListeners.delete(handler);
    };
  }

  async onInbox(handler: (inbox: InboxEvent) => void): Promise<() => void> {
    this.inboxListeners.add(handler);
    return () => {
      this.inboxListeners.delete(handler);
    };
  }

  /**
   * Dev only, the simulated tracker: classes one sample at the dev clock and applies it as the Rust tracker thread does (spec 2.7). Nothing happens with
   * tracker.on "0" (returns null). An auto session 300 s past its last STUDY sample closes first; with no session open, a STUDY sample opens an auto one.
   * Returns the class (the sample itself is kept nowhere).
   */
  sample(input: Sample): Classed | null {
    if (this.trouble) return null;
    this.refresh();
    if (!switchOn(this.db.settings, TRACKER_KEY)) return null;
    this.trackerAvailable = true;
    const now = this.now();
    let open = this.openRow();
    if (open && open.source === "auto" && open.id === this.ownId && this.engine && dueToClose(this.engine, now)) {
      this.closeAuto(open, "close", now);
      open = undefined;
    }
    const manualOpen = open !== undefined && open.source === "manual";
    const subjects = this.liveSubjectIds(true);
    const classed = classify(
      { app: String(input?.app ?? ""), title: String(input?.title ?? ""), idleS: Number(input?.idleS ?? 0) },
      rulesInForce(this.db.rules, subjects),
      idleLimitFrom(this.db.settings),
      manualOpen,
    );
    if (open && (open.id !== this.ownId || !this.engine)) return classed;
    if (!open) {
      if (classed.state !== "study") return classed;
      open = this.openAuto(now);
    }
    const engine = this.engine as Engine;
    // A manual session the clock drove until now: the clock is brought up to date, and this first sample covers nothing.
    if (this.mode === "clock") this.toSamples(now);
    const changes = applySample(engine, classed, now, () => this.newId());
    for (const ch of changes) this.writeRun(open, engine.runs["started" in ch ? ch.started : ch.ended]);
    // An auto session's row is written whenever a run starts or ends (db_p5.rs persist_auto_tx), so a crash keeps it.
    if (open.source === "auto" && changes.length > 0) this.persist(open);
    const active = open.source === "manual" && switchOn(this.db.settings, LOCKIN_KEY);
    const step = lockinOnSample(this.lockin, classed, now, active);
    let lockin: [boolean, string, string] | null = null;
    if (step && "show" in step) {
      const block: BlockRow = { id: this.newId(), sessionId: open.id, ruleId: step.show.ruleId, at: now, response: null, respondedAt: null, deviceId: this.db.settings.device_id };
      this.db.blocks.push(block);
      shown(this.lockin, block.id, block.ruleId);
      lockin = [true, block.id, block.ruleId];
    } else if (step && "hide" in step) {
      this.ignore(step.hide.blockId);
      lockin = [false, step.hide.blockId, step.hide.ruleId];
    }
    if (changes.length > 0 || lockin) this.save();
    this.emit(this.sampleListeners, { state: classed.state, subjectId: classed.subjectId, ruleId: classed.ruleId, source: open.source }, "sample");
    if (lockin) this.sendLockin(...lockin);
    return classed;
  }

  /**
   * Dev only: moves the dev clock on `minutes` in 5 s steps, giving the same sample at each (sample()), and ticks whenever 60 s of dev time have passed
   * since this store's last tick. Returns the classes given.
   */
  track(minutes: number, input: Sample): (Classed | null)[] {
    const out: (Classed | null)[] = [];
    const steps = Math.max(0, Math.round((minutes * 60_000) / SAMPLE_MS));
    for (let i = 0; i < steps; i++) {
      this.skew += SAMPLE_MS;
      out.push(this.sample(input));
      if (this.ownId !== null && this.now() - this.lastTickAt >= 60_000) this.tick();
    }
    try {
      this.storage.setItem(SKEW_KEY, String(this.skew));
    } catch {
      // The skew holds until the page reloads, nothing more.
    }
    return out;
  }

  // ---- P7: the desktop, made up ----

  private desktopNow(): Desktop {
    return desktopFrom(this.db.settings, { ...this.system, atLogin: this.atLogin });
  }

  private desktopChanged(): Desktop {
    const desktop = this.desktopNow();
    this.emit(this.desktopListeners, desktop, "desktop");
    return desktop;
  }

  /** One of the desktop's own settings, past the checks setSetting makes for the user's. */
  private keepOwn(key: string, value: string): Desktop {
    this.db.settings[key] = value;
    this.save();
    return this.desktopChanged();
  }

  /** Answers while the garden is shut too, with the defaults, as the app's does. */
  async getDesktop(): Promise<Desktop> {
    this.refresh();
    return this.desktopNow();
  }

  async setHotkey(action: HotkeyAction, keys: string): Promise<Desktop> {
    this.ready();
    const text = checkHotkey(this.db.settings, action, keys, this.system.mac);
    return this.keepOwn(hotkeyKey(action), text);
  }

  /** Nothing to let go: no page holds a global hotkey. */
  async recordHotkey(_on: boolean): Promise<void> {}

  async setAutostart(on: boolean): Promise<Desktop> {
    if (!this.system.installed) throw new Error(NO_AUTOSTART);
    if (!this.system.stays) throw new Error(MOVE_FIRST);
    this.atLogin = on;
    try {
      this.storage.setItem(LOGIN_KEY, on ? "1" : "0");
    } catch {
      // It holds until the page reloads.
    }
    return this.desktopChanged();
  }

  async setWidget(on: boolean): Promise<Desktop> {
    this.ready();
    return this.keepOwn(WIDGET_KEY, on ? "1" : "0");
  }

  /** Stop while a manual session runs, else Start for the last manual session's subject that is still live (one under 10 minutes counts), else the composer. */
  async toggleFocus(): Promise<{ started: boolean }> {
    this.refresh();
    if (this.openRow()?.source === "manual") {
      await this.stopSession();
      return { started: false };
    }
    const last = this.trouble ? null : this.startSubject();
    if (last === null) {
      await this.openGarden(true);
      return { started: false };
    }
    await this.startSession(last);
    return { started: true };
  }

  async openGarden(compose: boolean): Promise<void> {
    this.shown(true);
    if (compose) this.emit(this.composeListeners, {}, "compose");
  }

  async quitApp(): Promise<void> {
    console.info("Tilth dev store: the app would quit here.");
  }

  // ---- a session locked to a link (spec 2.16), with a made-up browser ----

  private linkReady(link: string, _whole?: boolean): string {
    if (!/^https?:\/\/\S+$/.test(link.trim()) || link.trim().length > 4000) throw new Error(NOT_A_LINK);
    if (this.link.browser === null) throw new Error(LINK_NOT_READY);
    return linkKeys(this.db.settings, this.system.mac);
  }

  async getLink(): Promise<LinkState> {
    return { ...this.link };
  }

  async linkDo(action: LinkAction): Promise<LinkState> {
    if (this.link.phase === "off") throw new Error(NO_LINK_LOCK);
    if (action === "relock" && this.link.phase === "unlocked") this.turnLink();
    else if (action === "back" && this.link.away) this.linkIs({ away: false, returns: this.link.returns + 1 });
    else if (action === "here" && this.link.phase === "waiting") this.linkIs({ phase: "on", stuck: false });
    return { ...this.link };
  }

  /** The files it would write are the app's own. The browser comes with linkBrowser. */
  async setUpLink(): Promise<void> {
    if (!this.system.stays) throw new Error(MOVE_FIRST);
  }

  onLink(handler: (link: LinkState) => void): Promise<() => void> {
    return this.listen(this.linkListeners, handler);
  }

  /** Dev only: the hotkey that unlocks the link, or locks it again. */
  turnLink(): void {
    if (this.link.phase === "off") return;
    this.linkIs(this.link.phase === "unlocked" ? { phase: this.link.browser === null ? "waiting" : "on" } : { phase: "unlocked", away: false, stuck: false });
  }

  /** Dev only: a browser with the extension comes (by name) or goes (null). */
  linkBrowser(name: string | null): void {
    const locked = this.link.phase !== "off";
    const phase = this.link.phase === "on" && name === null ? "waiting" : this.link.phase === "waiting" && name !== null ? "on" : this.link.phase;
    this.linkIs({ browser: name, phase, lost: locked && name === null, away: false, stuck: false });
  }

  /** Dev only: any state of the lock, to look at. */
  linkIs(patch: Partial<LinkState>): void {
    this.link = { ...this.link, ...patch };
    this.emit(this.linkListeners, { ...this.link }, "link");
  }

  /** P8: no page can ask macOS for anything, so nothing changes. */
  async askTitles(): Promise<void> {}

  async restartApp(): Promise<void> {
    this.restart();
  }

  /** Dev only: macOS gives or takes the permission for window titles while Tilth runs (commands.rs set_titles_readable). */
  allowTitles(on: boolean): void {
    if (this.titlesReadable === null || this.titlesReadable === on) return;
    this.titlesReadable = on;
    this.emit(this.changedListeners, {}, "changed");
  }

  /** Dev only: what the app's own menu sends for Settings. */
  menuSettings(): void {
    this.emit(this.settingsListeners, {}, "settings");
  }

  /** Dev only: what the app sends when its main window is hidden (closed to the tray) or shown. */
  shown(shown: boolean): void {
    this.emit(this.shownListeners, { shown }, "shown");
  }

  private async listen<T>(set: Set<(value: T) => void>, handler: (value: T) => void): Promise<() => void> {
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }

  onDesktop(handler: (desktop: Desktop) => void): Promise<() => void> {
    return this.listen(this.desktopListeners, handler);
  }

  onCompose(handler: () => void): Promise<() => void> {
    return this.listen(this.composeListeners, () => handler());
  }

  onShown(handler: (event: { shown: boolean }) => void): Promise<() => void> {
    return this.listen(this.shownListeners, handler);
  }

  onChanged(handler: () => void): Promise<() => void> {
    return this.listen(this.changedListeners, () => handler());
  }

  onEdited(handler: () => void): Promise<() => void> {
    return this.listen(this.editedListeners, () => handler());
  }

  onSettings(handler: () => void): Promise<() => void> {
    return this.listen(this.settingsListeners, () => handler());
  }

  /** A section, a subject or a setting was changed. */
  private edited(): void {
    this.emit(this.editedListeners, {}, "edited");
  }

  /** The subject Start starts with none picked (db.rs start_subject). */
  private startSubject(): string | null {
    const live = this.liveSubjectIds(true);
    const rows = this.db.sessions.filter((s) => s.deletedAt === null && s.subjectId !== null && live.has(s.subjectId));
    const tracked = rows.find((s) => s.source === "auto" && s.status === "open");
    if (tracked) return tracked.subjectId;
    const chosen = rows.filter((s) => s.source !== "auto").sort((a, b) => b.startedAt - a.startedAt || cmpText(b.id, a.id))[0];
    const studied = rows.filter((s) => s.status === "planted").sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || cmpText(b.id, a.id))[0];
    return (chosen ?? studied)?.subjectId ?? null;
  }

  // ---- P7: last seen, backups, import and recovery ----

  async markSeen(): Promise<void> {
    this.ready();
    this.seen(this.now());
    this.save();
  }

  private seen(now: number): void {
    const had: Had = { points: Object.fromEntries(this.db.subjects.map((s) => [s.id, s.points])), plants: this.db.plants.length, inbox: this.inboxRows().length };
    const payload = JSON.stringify(had);
    const row = this.db.events.find((e) => e.type === SEEN);
    if (row) Object.assign(row, { at: now, payload });
    else this.db.events.push({ id: this.newId(), at: now, type: SEEN, payload });
  }

  async getWhatsNew(): Promise<WhatsNew | null> {
    this.ready();
    const row = this.db.events.find((e) => e.type === SEEN);
    const had = row ? hadFrom(row.payload) : null;
    if (!row || !had) return null;
    return whatsNew({
      since: row.at,
      had,
      now: this.now(),
      localDate: this.localDate,
      subjects: this.live(this.db.subjects),
      plants: this.db.plants,
      unlocks: this.db.unlocks,
      daily: Object.values(this.db.daily),
      goals: goalsFrom(this.db.settings),
      inbox: this.inboxRows().length,
    });
  }

  /** The backups kept, newest first. None when the list cannot be read. */
  private backups(): BackupEntry[] {
    try {
      const list: unknown = JSON.parse(this.storage.getItem(BACKUPS_KEY) ?? "[]");
      return Array.isArray(list) ? (list as BackupEntry[]) : [];
    } catch {
      return [];
    }
  }

  /** Copies the rows as stored to a backup, over the day's own if it is a daily one, else over the oldest of its kind once there are enough. Throws when
   * storage refuses. */
  private backUp(why: BackupEntry["why"]): void {
    const raw = this.storage.getItem(DB_KEY);
    if (raw === null) return;
    const list = this.backups();
    const same = list.filter((b) => b.why === why);
    const free = Array.from({ length: BACKUPS_KEPT[why] }, (_, i) => `${why}-${i}`).find((slot) => !same.some((b) => b.slot === slot));
    const now = this.now();
    const today = why === "daily" ? same.find((b) => b.date === this.localDate(now)) : undefined;
    const slot = today?.slot ?? free ?? same[same.length - 1].slot;
    // Off the list first, so a copy cut short is never offered.
    const rest = list.filter((b) => b.slot !== slot);
    this.storage.setItem(BACKUPS_KEY, JSON.stringify(rest));
    this.storage.setItem(`${BACKUPS_KEY}-${slot}`, raw);
    this.storage.setItem(BACKUPS_KEY, JSON.stringify([{ slot, why, date: this.localDate(now), at: now }, ...rest].sort((a, b) => b.at - a.at)));
  }

  /** The day's backup, at the first opening of a garden with something in it. One that cannot be made is passed over. */
  private dailyBackup(): void {
    if (!this.stored) return;
    const today = this.localDate(this.now());
    if (!this.backups().some((b) => b.why === "daily" && b.date === today)) this.copyToday();
  }

  /** Makes the day's backup, in the place of one already made. */
  private copyToday(): void {
    try {
      if ((this.storage.getItem(DB_KEY) ?? "").length > BACKUP_MAX) return;
      this.backUp("daily");
    } catch (e) {
      console.warn("Tilth dev store: today's backup was not made.", e);
    }
  }

  /** The newest backup whose rows can be read. */
  private newestBackup(): { date: Day; db: Db } | null {
    for (const b of this.backups()) {
      try {
        const db = parseDb(this.storage.getItem(`${BACKUPS_KEY}-${b.slot}`) ?? "");
        if (db) return { date: b.date, db };
      } catch {
        // The next one.
      }
    }
    return null;
  }

  async getRecovery(): Promise<Recovery | null> {
    if (!this.trouble) return null;
    const backup = this.trouble === "damaged" ? this.newestBackup() : null;
    return { kind: this.trouble, reason: TROUBLE[this.trouble], backup: backup && { date: backup.date } };
  }

  async recover(action: Recover): Promise<void> {
    if (!this.trouble) throw new Error("The garden is open.");
    if (action !== "restore" && action !== "new" && action !== "again") throw new Error(ACTION_ERROR);
    if (this.trouble === "newer") throw new Error(TROUBLE.newer);
    if (this.trouble === "busy") {
      if (++this.tries < 2) throw new Error(TROUBLE.busy);
      this.trouble = null;
      const raw = this.storage.getItem(DB_KEY);
      this.db = (raw !== null && parseDb(raw)) || empty();
      this.mark = raw === null ? null : markOf(raw);
      this.open();
      this.replaced();
      return;
    }
    if (action === "again") throw new Error(TROUBLE.damaged);
    const backup = action === "restore" ? this.newestBackup() : null;
    if (action === "restore" && !backup) throw new Error("There is no backup to restore.");
    try {
      const raw = this.storage.getItem(DB_KEY);
      if (raw !== null) this.storage.setItem(`${ASIDE_KEY}${this.clock()}`, raw);
    } catch {
      throw new Error("The garden's file could not be set aside.");
    }
    this.trouble = null;
    this.db = backup?.db ?? empty();
    this.mark = null;
    this.open();
    this.replaced();
  }

  /** Writes the imported rows, over the daily backups if there is no room beside them. Throws, with storage as it was but for those, when there is none. */
  private writeImport(): void {
    try {
      this.write();
    } catch {
      try {
        this.dropBackups("daily");
        this.write();
      } catch (e) {
        console.warn("Tilth dev store: an import could not be stored.", e);
        throw new Error("The file could not be imported (there is no room for it).");
      }
    }
  }

  /** Another garden is open: everything about it is new, the desktop's settings too (db_p5.rs Event::Replaced). */
  private replaced(): void {
    this.emit(this.changedListeners, {}, "changed");
    this.desktopChanged();
  }

  async checkImport(text: string): Promise<ImportSummary> {
    this.ready();
    return summaryOf(readImport(String(text), SCHEMA), this.localDate);
  }

  async importJson(text: string): Promise<void> {
    this.ready();
    const open = this.openRow();
    if (open) throw new Error(open.source === "manual" ? "Stop the session first." : "Wait for the tracked session to end.");
    const rows = rowsFrom(readImport(String(text), SCHEMA), this.db);
    if (this.stored) {
      try {
        this.backUp("import");
      } catch (e) {
        console.warn("Tilth dev store: no backup was made before the import.", e);
        throw new Error("The backup failed, so nothing was changed.");
      }
    }
    this.letGo();
    this.tickDay = null;
    this.demoIds = null;
    const old = this.db;
    const stored = this.stored;
    this.db = rows;
    try {
      // Nothing is saved until the new rows are whole.
      this.stored = false;
      try {
        this.open();
        this.seen(this.now());
      } finally {
        this.stored = stored;
      }
      if (stored) this.writeImport();
    } catch (e) {
      // Storage still holds the old rows: a write that fails leaves them.
      this.db = old;
      throw e;
    }
    if (stored) this.copyToday();
    this.emit(this.inboxListeners, { count: this.inboxRows().length }, "inbox");
    this.replaced();
  }

  // ---- P6: stats and exports ----

  async getStats(): Promise<StatsData> {
    this.ready();
    const now = this.now();
    const today = this.localDate(now);
    const goals = goalsFrom(this.db.settings);
    const bySession = <T extends { sessionId: string }>(rows: readonly T[]): Map<string, T[]> => {
      const out = new Map<string, T[]>();
      for (const row of rows) {
        const list = out.get(row.sessionId);
        if (list) list.push(row);
        else out.set(row.sessionId, [row]);
      }
      return out;
    };
    const runs = bySession(this.db.runs);
    const blocks = bySession(this.db.blocks);
    const sessions = this.db.sessions
      .filter((s) => s.deletedAt === null && (s.status === "planted" || (s.status === "open" && s.source !== "auto" && counts(s.focusedS))))
      .sort((a, b) => a.startedAt - b.startedAt || cmpText(a.id, b.id))
      .map((s): StatsSession => {
        const own = runOrder(runs.get(s.id) ?? []);
        const open = s.status === "open";
        const idleS = s.idleS ?? 0;
        const distractedS = s.distractedS ?? 0;
        const spent = s.startedAt + (s.focusedS + idleS + distractedS) * 1000;
        const span = { startedAt: s.startedAt, endedAt: s.startedAt + s.focusedS * 1000 };
        const kept = Object.entries(s.days ?? {}).sort((a, b) => cmpText(a[0], b[0]));
        return {
          id: s.id,
          subjectId: s.subjectId ?? "",
          source: s.source ?? "manual",
          open,
          startedAt: s.startedAt,
          // The open one as its last save left it: that save's moment, or its last run's end if later.
          endedAt: open ? own.reduce((top, r) => Math.max(top, r.endedAt), Math.max(s.updatedAt, spent)) : (s.endedAt ?? span.endedAt),
          focusedS: s.focusedS,
          idleS,
          distractedS,
          days: kept.length > 0 ? kept : secondsByDay([span], s.focusedS, s.startedAt, this.localDate),
          runs: own.map((r): [number, number, string | null] => [r.startedAt, r.endedAt, r.endedBy]),
          blocks: (blocks.get(s.id) ?? [])
            .sort((a, b) => a.at - b.at || cmpText(a.id, b.id))
            .map((b) => ({ ruleId: b.ruleId, at: b.at, response: b.response, respondedAt: b.respondedAt ?? null })),
        };
      });
    const daily = this.dailyFilled(today, goals).map(({ date, focusedS, goalS, streakDay, freezeUsed }) => ({ date, focusedS, goalS, streakDay, freezeUsed }));
    if (!this.db.daily[today]) daily.push({ date: today, focusedS: 0, goalS: goalSecondsOn(today, goals), streakDay: false, freezeUsed: false });
    const order = <T extends { deletedAt: number | null; sort: number; id: string }>(a: T, b: T): number =>
      Number(a.deletedAt !== null) - Number(b.deletedAt !== null) || a.sort - b.sort || cmpText(a.id, b.id);
    // Subjects in tree order: by their section's place, those in none (or in a deleted one) after the rest.
    const places = new Map(this.live(this.db.sections).map((s) => [s.id, s.sort]));
    const place = (s: SubjectRow): number => (s.sectionId === null ? undefined : places.get(s.sectionId)) ?? Number.MAX_SAFE_INTEGER;
    // A rule since changed to another kind keeps its label for the attempts it blocked.
    const blocked = new Set(this.db.blocks.map((b) => b.ruleId));
    return {
      now,
      today,
      sections: [...this.db.sections].sort(order).map((s) => ({ id: s.id, name: s.name, sort: s.sort, deleted: s.deletedAt !== null })),
      subjects: [...this.db.subjects].sort((a, b) => Number(a.deletedAt !== null) - Number(b.deletedAt !== null) || place(a) - place(b) || order(a, b)).map((s) => ({
        id: s.id,
        sectionId: s.sectionId,
        name: s.name,
        color: s.color,
        sort: s.sort,
        archived: s.archived,
        deleted: s.deletedAt !== null,
        points: s.points,
      })),
      rules: this.db.rules
        .filter((r) => r.kind === "block" || blocked.has(r.id))
        .sort(order)
        .map((r) => ({ id: r.id, label: r.label, deleted: r.deletedAt !== null })),
      sessions,
      daily: daily.sort((a, b) => cmpText(a.date, b.date)),
    };
  }

  async exportJson(): Promise<string> {
    this.ready();
    const now = this.now();
    const text = JSON.stringify({ app: "tilth", schema: SCHEMA, exportedAt: now, tables: this.tables(now) });
    return this.saveAs(`tilth-export-${this.localDate(now)}.json`, text, "application/json");
  }

  async saveCsv(name: string, text: string): Promise<string> {
    if (typeof name !== "string" || !CSV_NAME.test(name)) throw new Error(FILE_NAME_ERROR);
    return this.saveAs(name, `\uFEFF${text.replace(/^\uFEFF/, "")}`, "text/csv;charset=utf-8");
  }

  private saveAs(name: string, text: string, type: string): string {
    if (!this.saveFile) throw new Error("There is no folder to save to.");
    return this.saveFile(name, text, type);
  }

  /** Every table of the Rust half's schema, in its column names, removed rows included. */
  private tables(now: number): Record<string, Record<string, string | number | null>[]> {
    const db = this.db;
    const flag = (on: boolean): number => (on ? 1 : 0);
    const synced = (r: Row) => ({ updated_at: r.updatedAt, deleted_at: r.deletedAt, device_id: r.deviceId });
    return {
      blocks: db.blocks.map((b) => ({ id: b.id, session_id: b.sessionId, rule_id: b.ruleId, at: b.at, response: b.response, device_id: b.deviceId, responded_at: b.respondedAt ?? null })),
      daily: Object.values(db.daily)
        .sort((a, b) => cmpText(a.date, b.date))
        .map((d) => ({ date: d.date, focused_s: d.focusedS, goal_s: d.goalS, streak_day: flag(d.streakDay), freeze_used: flag(d.freezeUsed), updated_at: d.updatedAt })),
      events: db.events.map((e) => ({ id: e.id, at: e.at, type: e.type, payload: e.payload })),
      plants: db.plants.map((p) => ({ id: p.id, session_id: p.sessionId, species: p.species, rarity: p.rarity, slot: p.slot, planted_at: p.plantedAt, ...synced(p) })),
      rules: db.rules.map((r) => ({
        id: r.id,
        kind: r.kind,
        match_on: r.matchOn,
        pattern: r.pattern,
        label: r.label,
        subject_id: r.subjectId,
        enabled: flag(r.enabled),
        ...synced(r),
        flag: r.flag,
        sort: r.sort,
      })),
      runs: db.runs.map((r) => ({ id: r.id, session_id: r.sessionId, started_at: r.startedAt, ended_at: r.endedAt, ended_by: r.endedBy })),
      sections: db.sections.map((s) => ({ id: s.id, name: s.name, sort: s.sort, ...synced(s) })),
      session_days: db.sessions.flatMap((s) =>
        Object.entries(s.days ?? {}).map(([date, focusedS]) => ({ id: `${s.id}/${date}`, session_id: s.id, date, focused_s: focusedS, updated_at: s.updatedAt, device_id: s.deviceId })),
      ),
      sessions: db.sessions.map((s) => ({
        id: s.id,
        subject_id: s.subjectId,
        source: s.source ?? "manual",
        started_at: s.startedAt,
        ended_at: s.endedAt,
        focused_s: s.focusedS,
        idle_s: s.idleS ?? 0,
        distracted_s: s.distractedS ?? 0,
        longest_run_s: s.longestRunS ?? 0,
        points: s.points,
        status: s.status,
        ...synced(s),
        last_study_at: s.lastStudyAt ?? null,
      })),
      settings: Object.entries(db.settings).map(([key, value]) => ({ key, value, updated_at: now })),
      subjects: db.subjects.map((s) => ({ id: s.id, section_id: s.sectionId, name: s.name, color: s.color, sort: s.sort, archived: flag(s.archived), points: s.points, ...synced(s) })),
      tree: db.tree ? [{ id: db.tree.id, seed: db.tree.seed, total_points: db.tree.totalPoints, updated_at: db.tree.updatedAt, device_id: db.tree.deviceId }] : [],
      unlocks: db.unlocks.map((u) => ({ id: u.id, kind: u.kind, ref: u.ref, at: u.at, device_id: u.deviceId })),
    };
  }

  /**
   * Dev only: fills a garden that has no sessions with a made-up history of `days` days up to now, the same every time for one seed and clock. The
   * sessions, their runs and their lock-in answers are written as rows directly (sampling months of study would take minutes). Everything that follows
   * from them comes from the store's own rules: each session is planted, in time order, as an inbox session is, with its points, days, goals, streaks,
   * freezes, plant and unlocks. Subjects already there are used; with none, some come from the starter templates, one of them removed later. The last
   * two auto sessions wait in the inbox, and a few short ones are discarded, so what must be left out of the stats is there too.
   */
  demoStats(days = 180, seed = 1): DemoFilled {
    this.ready();
    if (this.db.sessions.length > 0) throw new Error("The demo needs a garden with no sessions.");
    const now = this.now();
    const today = this.localDate(now);
    const count = Math.min(DEMO_MAX_DAYS, Math.max(1, Math.floor(Number(days)) || 1));
    let drawn = 0;
    const roll = (): number => hash32(seed >>> 0, ++drawn) / 2 ** 32;
    const between = (low: number, high: number): number => low + Math.floor(roll() * (high - low + 1));
    let idAt = now;
    this.demoIds = () => uuidv7(idAt, Uint8Array.from({ length: 10 }, () => between(0, 255)));
    const added: SessionRow[] = [];
    let removed: SubjectRow | null = null;
    try {
      this.ensureTree();
      const used = (): SubjectRow[] => this.live(this.db.subjects).filter((s) => !s.archived);
      if (used().length === 0) {
        const templates = templatesFile.templates;
        [templates[0], templates[templates.length - 1]].forEach((template, i) => {
          const section: SectionRow = { ...this.row(), name: template.sections[0].name, sort: this.nextSort(this.live(this.db.sections)) };
          this.db.sections.push(section);
          for (const name of template.sections[0].subjects.slice(0, i === 0 ? 4 : 2)) {
            const color = pickColor(this.live(this.db.subjects).map((s) => s.color));
            const row: SubjectRow = { ...this.row(), sectionId: section.id, name, color, sort: this.nextSort(this.inSection(section.id)), archived: false, points: 0 };
            this.db.subjects.push(row);
            if (count >= 60) removed = row;
          }
        });
      }
      const subjects = used();
      const blockers = this.live(this.db.rules).filter((r) => r.kind === "block");
      let cursor = -Infinity;
      for (let back = count - 1; back >= 0; back--) {
        const day = dayFromNumber(dayNumber(today) - back);
        const weekend = weekdayOf(day) >= 6;
        // Most days have study in them; a few weeks go better than others.
        if (roll() > (weekend ? 0.68 : 0.86) + 0.1 * Math.sin(back / 9)) continue;
        const midnight = this.startOf(day);
        cursor = Math.max(cursor, midnight + (weekend ? between(9 * 60, 14 * 60) : between(15 * 60, 18 * 60)) * 60_000);
        for (let left = between(1, 4); left > 0; left--) {
          idAt = cursor + between(0, 59) * 1000;
          // The first subjects get more of the time; the one removed later only the first half of it.
          const pick = Math.min(subjects.length - 1, Math.floor(roll() ** 1.5 * subjects.length));
          const chosen = subjects[pick] === removed && back < count / 2 ? subjects[0] : subjects[pick];
          const end = this.demoSession(idAt, chosen, blockers, back > count * 0.8, now, roll, between, added);
          if (end === null) break;
          cursor = end + between(8, 75) * 60_000;
        }
      }
      const waiting = added.filter((s) => s.source === "auto" && s.focusedS >= COUNT_FROM_S).slice(-2);
      for (const row of added) {
        if (row.focusedS < COUNT_FROM_S || waiting.includes(row)) continue;
        idAt = row.endedAt as number;
        this.plantInbox(row, this.db.subjects.find((s) => s.id === row.subjectId) as SubjectRow, idAt);
      }
      idAt = now;
      this.applyFreezes(today, now);
      if (removed) (removed as SubjectRow).deletedAt = now;
    } finally {
      this.demoIds = null;
    }
    this.save();
    this.inboxChanged(0);
    const planted = added.filter((s) => s.status === "planted");
    return {
      from: planted.length > 0 ? this.localDate(planted[0].startedAt) : null,
      sessions: planted.length,
      focusedMinutes: Math.floor(planted.reduce((sum, s) => sum + s.focusedS, 0) / 60),
    };
  }

  /**
   * One session of demoStats: focus in runs with idle, distracted (a lock-in answer in a manual one) or asleep gaps between them. `clock`: before the
   * tracker, so one unbroken run. Returns when it ended, or null (nothing written) when it would end after `now`.
   */
  private demoSession(
    startedAt: number,
    subject: SubjectRow,
    blockers: readonly RuleRow[],
    clock: boolean,
    now: number,
    roll: () => number,
    between: (low: number, high: number) => number,
    out: SessionRow[],
  ): number | null {
    const auto = !clock && roll() < 0.3;
    const focusS = roll() < 0.05 ? between(120, 590) : roll() < 0.25 ? between(3600, 7800) : between(900, 3600);
    const row: SessionRow = { ...this.row(), subjectId: subject.id, source: auto ? "auto" : "manual", startedAt, endedAt: null, focusedS: focusS, points: 0, status: "discarded" };
    const runs: RunRow[] = [];
    const blocks: BlockRow[] = [];
    const lost = { idle: 0, distract: 0 };
    let at = startedAt;
    for (let left = focusS; left > 0; ) {
      const length = clock ? left : Math.min(left, roll() < 0.3 ? between(1500, 5700) : between(150, 1800));
      left -= length;
      const why = roll();
      const endedBy: RunEnd = left === 0 ? (auto ? "close" : "stop") : why < 0.45 ? "idle" : why < 0.92 ? "distract" : "sleep";
      runs.push({ id: this.newId(), sessionId: row.id, startedAt: at, endedAt: at + length * 1000, endedBy });
      at += length * 1000;
      if (left === 0) break;
      const gap = endedBy === "idle" ? between(60, 480) : endedBy === "distract" ? between(15, 300) : between(300, 2400);
      if (endedBy === "idle") lost.idle += gap;
      else if (endedBy === "distract") {
        lost.distract += gap;
        if (!auto && blockers.length > 0) {
          const answer = roll();
          const response = answer < 0.6 ? "back" : answer < 0.82 ? "allow5" : "ignored";
          const rule = blockers[Math.min(blockers.length - 1, Math.floor(roll() ** 2 * blockers.length))];
          const respondedAt = response === "ignored" ? null : at + Math.min(gap, between(3, 14)) * 1000;
          blocks.push({ id: this.newId(), sessionId: row.id, ruleId: rule.id, at, response, respondedAt, deviceId: this.db.settings.device_id });
        }
      }
      at += gap * 1000;
    }
    if (at > now) return null;
    row.endedAt = at;
    row.idleS = lost.idle;
    row.distractedS = lost.distract;
    row.longestRunS = runs.reduce((top, r) => Math.max(top, (r.endedAt - r.startedAt) / 1000), 0);
    if (auto) row.lastStudyAt = at;
    if (auto && focusS >= COUNT_FROM_S) row.status = "inbox";
    this.db.sessions.push(row);
    this.db.runs.push(...runs);
    this.db.blocks.push(...blocks);
    out.push(row);
    return at;
  }

  /** The first ms of a local day: where localDate turns over to it. */
  private startOf(day: Day): number {
    let low = dayNumber(day) * 86_400_000 - 15 * 3_600_000;
    let high = low + 30 * 3_600_000;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (this.localDate(mid) < day) low = mid;
      else high = mid;
    }
    return high;
  }

  // ---- P5 inside ----

  /**
   * A subject for an inbox session (db_p5.rs inbox_subject): `given` if not deleted ("That subject is gone.") and not archived ("That subject is
   * archived."); with none given, the session's own if it is live and not archived; else "Pick a subject first.".
   */
  private inboxSubject(given: string | null, current: string | null): SubjectRow {
    if (given !== null) {
      const subject = this.db.subjects.find((s) => s.id === given && s.deletedAt === null);
      if (!subject) throw new Error(GONE_SUBJECT);
      if (subject.archived) throw new Error(ARCHIVED);
      return subject;
    }
    const own = current === null ? undefined : this.db.subjects.find((s) => s.id === current && s.deletedAt === null && !s.archived);
    if (!own) throw new Error(PICK_SUBJECT);
    return own;
  }

  /** The seed rules (assets/seeds.json), inserted once: when the setting rules.seeded is absent, which they then set. A garden
   * seeded before the web's Discord and Reddit's posts were in the file ("1") gets those two, once. */
  private seedOnce(now: number): void {
    const seeds = seedsFile as Parameters<typeof seedRules>[0];
    const seeded = Object.prototype.hasOwnProperty.call(this.db.settings, SEEDED_KEY);
    if (seeded && this.db.settings[SEEDED_KEY] !== "1") return;
    if (seeded) {
      const { patterns, add } = secondSeeding(this.db.rules, seeds);
      for (const { rule, pattern } of patterns) Object.assign(rule, { pattern, updatedAt: now, deviceId: this.db.settings.device_id });
      if (add) this.db.rules.push({ ...this.row(), ...add, sort: this.nextSort(this.live(this.db.rules)), updatedAt: now });
    } else {
      for (const seed of seedRules(seeds)) this.db.rules.push({ ...this.row(), ...seed, updatedAt: now });
    }
    this.db.settings[SEEDED_KEY] = "2";
  }

  /** Live subjects' ids: not deleted, and with `unarchived`, not archived either (the subjects whose map rules are in force). */
  private liveSubjectIds(unarchived = false): Set<string> {
    return new Set(this.live(this.db.subjects).filter((s) => !unarchived || !s.archived).map((s) => s.id));
  }

  private ruleRow(id: string): RuleRow {
    const row = this.db.rules.find((r) => r.id === id && r.deletedAt === null);
    if (!row) throw new Error(GONE_RULE);
    return row;
  }

  /** Calls each listener with its own copy, a failing one logged and passed over. */
  private emit<T extends object>(set: ReadonlySet<(value: T) => void>, value: T, what: string): void {
    for (const listener of set) {
      try {
        listener({ ...value });
      } catch (e) {
        console.error(`Tilth dev store: a ${what} listener failed`, e);
      }
    }
  }

  /** Records and returns the goal event for `day` when `reached` and none was sent for it yet (at most once a date). */
  private goalOnce(day: Day, reached: boolean, row: DayRow, now: number): Goal | undefined {
    const payload = JSON.stringify({ date: day });
    if (!reached || this.db.events.some((e) => e.type === "goal" && e.payload === payload)) return undefined;
    this.db.events.push({ id: this.newId(), at: now, type: "goal", payload });
    return { date: day, focusedS: row.focusedS, goalS: row.goalS };
  }

  /** The open session as get_garden shows it: a tracked one this store runs with its engine's live seconds and last class. */
  private sessionNow(row: SessionRow): Session {
    const out = sessionOut(row);
    const e = row.id === this.ownId ? this.engine : null;
    if (!e) return out;
    // A session the clock drives shows the clock's time since its last tick too, as commands.rs garden adds it.
    const peek = row.source === "manual" && this.mode === "clock" ? this.peekClockSecs(this.now()) : 0;
    return {
      ...out,
      subjectId: row.source === "auto" ? autoSubject(e.study) : row.subjectId,
      focusedS: focusS(e) + peek,
      idleS: Math.floor(keptIdleMs(e) / 1000),
      distractedS: Math.floor(keptDistractMs(e) / 1000),
      state: e.state,
    };
  }

  /** The runs a stretch is made of (spec 2.15), in time order: those of the sessions the user started and `counted`, and of the discarded ones, which
   * add nothing to it but are no pause either; but for ones that ended too long before `at` to matter to a visit then. */
  private stretchRuns(at: number, counted: (s: SessionRow) => boolean): StretchRun[] {
    const from = at - lookBackMs();
    const adds = new Map<string, boolean>();
    for (const s of this.db.sessions) {
      if (s.source !== "manual" || s.deletedAt !== null || (s.endedAt ?? at) <= from) continue;
      if (counted(s)) adds.set(s.id, true);
      else if (s.status === "discarded") adds.set(s.id, false);
    }
    return runOrder(this.db.runs.filter((r) => adds.has(r.sessionId))).map((r) => ({
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      endedBy: r.endedBy,
      adds: adds.get(r.sessionId),
    }));
  }

  /** The lucky visitor here at `at` (spec 2.15): the open session counts once it has 10 focused minutes, as last saved. */
  private visitNow(at: number): Visit | null {
    const runs = this.stretchRuns(at, (s) => s.status === "planted" || (s.status === "open" && counts(s.focusedS)));
    return visitAt(walkRuns(runs).arrivals, this.db.plants, at);
  }

  /** The stretch going on, in whole focused seconds: the open session's as its engine has them now (sessionNow), whatever it counts. */
  private stretchS(now: number): number {
    const before = this.stretchRuns(now, (s) => s.status === "planted").map((r) => ({ ...r, endedBy: r.endedBy ?? "stop" }));
    const open = this.openRow();
    const e = open && open.id === this.ownId && open.source === "manual" ? this.engine : null;
    const live = (e?.runs ?? []).map((r) => ({ startedAt: r.startedAt, endedAt: runEndedAt(r), endedBy: r.endedBy }));
    // Until the clock's first tick a session has no run yet, and the pause before it ended where it began.
    const at = e && this.mode === "clock" && e.runs.length === 0 ? Math.min(now, e.startedAt) : now;
    const s = Math.floor(stretchMs(walkRuns([...before, ...live]), at) / 1000);
    return s + (e && this.mode === "clock" ? this.peekClockSecs(now) : 0);
  }

  /** Writes the engine's counters to the open session's row, and the open run's end so far (the 60 s save). An auto session's focused time and subject too. */
  private persist(row: SessionRow): void {
    const e = this.engine;
    if (!e || row.id !== this.ownId) return;
    row.idleS = Math.floor(keptIdleMs(e) / 1000);
    row.distractedS = Math.floor(keptDistractMs(e) / 1000);
    row.longestRunS = Math.floor(longestRunMs(e) / 1000);
    if (row.source === "auto") {
      row.focusedS = focusS(e);
      row.subjectId = autoSubject(e.study);
      row.lastStudyAt = e.lastStudyAt;
    }
    for (const r of e.runs) this.writeRun(row, r);
    this.touch(row);
  }

  /** Inserts a run's row, or writes its end so far and how it ended. */
  private writeRun(session: SessionRow, run: Run): void {
    const kept = this.db.runs.find((r) => r.id === run.id);
    if (kept) {
      kept.endedAt = runEndedAt(run);
      kept.endedBy = run.endedBy;
    } else this.db.runs.push({ id: run.id, sessionId: session.id, startedAt: run.startedAt, endedAt: runEndedAt(run), endedBy: run.endedBy });
  }

  /** Every run of a session still going (ended_by null) ends now, `by`, where it was last written. */
  private endOpenRuns(sessionId: string, by: RunEnd): void {
    for (const r of this.db.runs) if (r.sessionId === sessionId && r.endedBy === null) r.endedBy = by;
  }

  /** An appearance with no answer is closed as 'ignored'. */
  private ignore(blockId: string): void {
    const block = this.db.blocks.find((b) => b.id === blockId);
    if (block && block.response === null) block.response = "ignored";
  }

  private sendLockin(show: boolean, blockId: string, ruleId: string): void {
    const today = this.localDate(this.now());
    const row = this.db.daily[today];
    const goalS = row ? row.goalS : goalSecondsOn(today, goalsFrom(this.db.settings));
    const label = this.db.rules.find((r) => r.id === ruleId)?.label ?? "";
    this.emit(this.lockinListeners, { show, blockId, label, goalLeftS: goalLeftS(goalS, row?.focusedS ?? 0) }, "lockin");
  }

  /** The appearance showing, if any, is hidden as 'ignored' (the session ends). */
  private hideLockin(): void {
    const showing = this.lockin.showing;
    this.lockin = freshLockin(this.lockin);
    if (!showing) return;
    this.ignore(showing.blockId);
    this.sendLockin(false, showing.blockId, showing.ruleId);
  }

  /** Opens an auto session at `at`, owned and ticked by this store. */
  private openAuto(at: number): SessionRow {
    const row: SessionRow = {
      ...this.row(),
      subjectId: null,
      source: "auto",
      startedAt: at,
      endedAt: null,
      focusedS: 0,
      points: 0,
      status: "open",
      idleS: 0,
      distractedS: 0,
      longestRunS: 0,
      lastStudyAt: at,
    };
    this.db.sessions.push(row);
    this.engine = newEngine("auto", at);
    this.mode = "samples";
    this.lockin = freshLockin(this.lockin);
    this.lastTick = at;
    this.lastTickAt = at;
    this.own(row.id);
    return row;
  }

  /** An auto session's 60 s save (db_p5.rs save): saved from the engine, or closed once 300 s have passed since its last STUDY sample. No tick event. */
  private tickAuto(row: SessionRow, now: number): Tick | undefined {
    const e = this.engine;
    if (e && dueToClose(e, now)) {
      this.closeAuto(row, "close", now);
      return undefined;
    }
    this.persist(row);
    this.save();
    return undefined;
  }

  /**
   * Closes an auto session (spec 2.7): saved from the engine when this store runs it, its run ended `by`, ended at its last STUDY sample (last_study_at as
   * last saved, after a restart), to the inbox from 10 focused minutes, else discarded. Saves, and sends "tilth://inbox" when the inbox grew.
   */
  private closeAuto(row: SessionRow, by: RunEnd, now: number): void {
    const count = this.inboxRows().length;
    if (row.id === this.ownId && this.engine) {
      endRun(this.engine, by);
      this.persist(row);
    }
    this.endOpenRuns(row.id, by);
    row.endedAt = row.lastStudyAt ?? row.startedAt;
    row.status = autoStatus(row.focusedS);
    row.updatedAt = now;
    if (row.id === this.ownId) this.letGo();
    this.save();
    this.inboxChanged(count);
  }

  /**
   * Closes a manual session (spec 2.5, 2.7): its run still going ends `by`; an appearance showing is hidden as 'ignored'; a session that never had a run
   * row gets P3's one run from its start. It ends at the latest of started_at + (focused + idle + distracted) s and its last run's end, or at `now` when
   * samples drive it (db.rs close_tx), so it never ends before its own runs; planted from 10 focused minutes with the points it was
   * credited, else discarded; longest_run_s is its longest run. A planted one plants its plant (P4) in the same write; returns it, or null.
   */
  private closeManual(row: SessionRow, by: RunEnd, now: number): Planted | null {
    const sampledUntil = row.id === this.ownId && this.engine && this.mode === "samples" ? now : -Infinity;
    if (row.id === this.ownId && this.engine) {
      endRun(this.engine, by);
      this.persist(row);
      this.hideLockin();
    }
    this.endOpenRuns(row.id, by);
    for (const b of this.db.blocks) if (b.sessionId === row.id && b.response === null) b.response = "ignored";
    const runs = this.db.runs.filter((r) => r.sessionId === row.id);
    if (runs.length === 0) this.db.runs.push({ id: this.newId(), sessionId: row.id, startedAt: row.startedAt, endedAt: row.startedAt + row.focusedS * 1000, endedBy: by });
    const lastRunEnd = this.db.runs.reduce((top, r) => (r.sessionId === row.id ? Math.max(top, r.endedAt) : top), -Infinity);
    row.endedAt = Math.max(row.startedAt + (row.focusedS + (row.idleS ?? 0) + (row.distractedS ?? 0)) * 1000, lastRunEnd, sampledUntil);
    row.status = counts(row.focusedS) ? "planted" : "discarded";
    row.longestRunS =
      runs.length === 0 ? row.focusedS : runs.reduce((top, r) => Math.max(top, Math.floor((r.endedAt - r.startedAt) / 1000)), 0);
    row.updatedAt = now;
    return row.status === "planted" ? this.plant(row, true) : null;
  }

  /** Whether samples drive a manual session now: the tracker on and available. */
  private tracking(): boolean {
    return this.trackerAvailable && switchOn(this.db.settings, TRACKER_KEY);
  }

  /**
   * The whole seconds of wall clock since the last tick, which the last tick then moves on by (growth.rs take_gap, P2): a clock gone back gains nothing
   * and measures from now; a gap over 120 s (the machine slept) counts 120 s and leaves nothing over. Time the dev clock skipped counts in full.
   */
  private clockSecs(now: number): number {
    const { secs, mark } = this.clockGap(now);
    this.lastTick = mark;
    this.skipped = 0;
    return secs;
  }

  /** What clockSecs would count at `now`, changing nothing. */
  private peekClockSecs(now: number): number {
    return this.clockGap(now).secs;
  }

  /** The seconds the clock counts at `now` and where its mark then moves (growth.rs take_gap). */
  private clockGap(now: number): { secs: number; mark: number } {
    if (now < this.lastTick || this.lastTick === 0) return { secs: 0, mark: now };
    const gap = now - this.lastTick;
    const skipped = Math.min(this.skipped, gap);
    if (gap - skipped > MAX_GAP_S * 1000) return { secs: MAX_GAP_S + Math.floor(skipped / 1000), mark: now };
    const secs = Math.floor(gap / 1000);
    return { secs, mark: this.lastTick + secs * 1000 };
  }

  /**
   * A manual session the clock drove goes over to samples: as commands.rs sync does, the clock's time so far is ticked (credited, saved, a tick sent),
   * then the next sample covers 0.
   */
  private toSamples(_now: number): void {
    const e = this.engine;
    if (!e || this.mode === "samples") return;
    this.tick();
    e.lastAt = null;
    this.mode = "samples";
  }

  /**
   * A manual session samples drove goes over to the clock (tracker.on turned off): as commands.rs sync does (Db::save, then to_clock), its samples so far
   * are saved and credited with a tick sent, then the clock measures from now and an appearance showing is hidden.
   */
  private toClock(now: number): void {
    if (!this.engine || this.mode === "clock") return;
    this.tick();
    this.lastTick = now;
    this.skipped = 0;
    this.mode = "clock";
    // Without samples there is no last sample's class (types.ts: null without the tracker).
    this.engine.state = null;
    this.hideLockin();
  }

  private inboxRows(): SessionRow[] {
    return this.db.sessions.filter((s) => s.status === "inbox" && s.deletedAt === null);
  }

  private inboxOut(): InboxSession[] {
    return this.inboxRows()
      .sort((a, b) => a.startedAt - b.startedAt || cmpText(a.id, b.id))
      .map((s) => ({
        id: s.id,
        subjectId: s.subjectId,
        startedAt: s.startedAt,
        endedAt: s.endedAt ?? s.startedAt,
        focusedS: s.focusedS,
        idleS: s.idleS ?? 0,
        distractedS: s.distractedS ?? 0,
        longestRunS: s.longestRunS ?? 0,
        runs: runOrder(this.db.runs.filter((r) => r.sessionId === s.id && r.endedAt > r.startedAt)).map((r): [number, number] => [r.startedAt, r.endedAt]),
      }));
  }

  /** Sends "tilth://inbox" when the inbox's size is no longer `before`. */
  private inboxChanged(before: number): void {
    const count = this.inboxRows().length;
    if (count !== before) this.emit(this.inboxListeners, { count }, "inbox");
  }

  /**
   * Plants an inbox session (spec 2.7 "The Review inbox"): its focused minutes credited now on the days they happened (inboxCredit, weighInbox), its
   * subject's points and the tree's total, its days in `days` and the daily rows (a past day lifted to its goal becomes a streak day; the goal event is
   * for today only, once), animals and decorations unlocked, then its plant, planted now (P4's roll by its longest run, legendaries owed).
   */
  private plantInbox(row: SessionRow, subject: SubjectRow, now: number): { planted: Planted | null; goal: Goal | undefined } {
    // As db_p5.rs plant_inbox_tx: past days take their rows and freezes before anything is added to them.
    this.applyFreezes(this.localDate(now), now);
    const runs = runOrder(this.db.runs.filter((r) => r.sessionId === row.id));
    const fallback = row.endedAt ?? row.startedAt;
    const minutes = minutesAlong(runs, row.focusedS, fallback).map((m) => ({ day: this.localDate(m.at), runBonus: m.runBonus }));
    const goals = goalsFrom(this.db.settings);
    const base = (day: Day): { focusedS: number; goalS: number } => {
      const kept = this.db.daily[day];
      return { focusedS: kept?.focusedS ?? 0, goalS: kept ? kept.goalS : goalSecondsOn(day, goals) };
    };
    const points = pointsOf(weighInbox(minutes, base));
    const today = this.localDate(now);
    let goal: Goal | undefined;
    const days: Record<Day, number> = { ...(row.days ?? {}) };
    for (const [day, secs] of secondsByDay(runs, row.focusedS, fallback, this.localDate)) {
      days[day] = (days[day] ?? 0) + secs;
      const kept = this.db.daily[day];
      const next = addToDay(kept, day, secs, kept ? kept.goalS : goalSecondsOn(day, goals));
      this.db.daily[day] = { ...next.row, updatedAt: now };
      if (day === today) goal = this.goalOnce(day, next.reached, next.row, now) ?? goal;
      // The open manual session weighs its minutes against the other sessions' time on each day it holds (db_p5.rs resolve_inbox): this is some.
      const share = this.shares.get(day);
      if (share) this.shares.set(day, { ...share, otherS: share.otherS + secs });
    }
    row.days = days;
    row.subjectId = subject.id;
    row.points = points;
    row.status = "planted";
    this.touch(row);
    if (points > 0) {
      subject.points += points;
      this.touch(subject);
      const tree = this.ensureTree();
      tree.totalPoints += points;
      tree.updatedAt = now;
    }
    this.unlockByHours(now);
    return { planted: this.plant(row, true, now), goal };
  }

  /** Splits an inbox session at `splitAt` (splitSession): the original keeps the first part and its id, the second is a new session. */
  private split(row: SessionRow, splitAt: number, now: number): void {
    const runs = this.db.runs.filter((r) => r.sessionId === row.id);
    const secondId = this.newId();
    const cut = splitSession(
      { startedAt: row.startedAt, endedAt: row.endedAt ?? row.startedAt, focusedS: row.focusedS, idleS: row.idleS ?? 0, distractedS: row.distractedS ?? 0 },
      runs,
      splitAt,
      (from, startedAt) => ({ ...from, id: this.newId(), sessionId: secondId, startedAt }),
    );
    for (const r of cut.firstRuns) {
      if (!r.cut) continue;
      const kept = this.db.runs.find((x) => x.id === r.id) as RunRow;
      kept.endedAt = r.endedAt;
      kept.endedBy = "split";
    }
    for (const r of cut.secondRuns) {
      const kept = this.db.runs.find((x) => x.id === r.id);
      if (kept) kept.sessionId = secondId;
      else this.db.runs.push({ id: r.id, sessionId: secondId, startedAt: r.startedAt, endedAt: r.endedAt, endedBy: r.endedBy });
    }
    const apply = (target: SessionRow, part: typeof cut.first): void => {
      target.startedAt = part.startedAt;
      target.endedAt = part.endedAt;
      target.focusedS = part.focusedS;
      target.idleS = part.idleS;
      target.distractedS = part.distractedS;
      target.longestRunS = part.longestRunS;
      target.status = part.status;
      target.updatedAt = now;
    };
    const second: SessionRow = { ...row, id: secondId, updatedAt: now };
    apply(row, cut.first);
    apply(second, cut.second);
    this.db.sessions.push(second);
  }

  // ---- rows ----

  private newId(): string {
    if (this.demoIds) return this.demoIds();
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
    if (!this.stored || this.demoIds) return;
    try {
      this.write();
    } catch (e) {
      try {
        // P7: the backups give way to the garden when storage is full.
        if (!this.dropBackups()) throw e;
        this.write();
      } catch {
        this.inMemory("storage cannot be written (it may be full)", e);
      }
    }
  }

  private write(): void {
    const { sections, subjects, sessions, tree, settings, daily, runs, events, plants, unlocks, rules, blocks } = this.db;
    const next: Db = { rev: this.db.rev + 1, by: this.tag, version: 1, sections, subjects, sessions, tree, settings, daily, runs, events, plants, unlocks, rules, blocks };
    const raw = JSON.stringify(next);
    this.storage.setItem(DB_KEY, raw);
    this.db = next;
    this.mark = markOf(raw);
  }

  /** Empties every backup, or every one of a kind. False when there was none. */
  private dropBackups(why?: BackupEntry["why"]): boolean {
    const list = this.backups();
    const gone = list.filter((b) => why === undefined || b.why === why);
    for (const b of gone) this.storage.setItem(`${BACKUPS_KEY}-${b.slot}`, "");
    if (gone.length > 0) this.storage.setItem(BACKUPS_KEY, JSON.stringify(list.filter((b) => !gone.includes(b))));
    return gone.length > 0;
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
    this.engine = null;
    this.lockin = freshLockin(this.lockin);
    this.lastTick = 0;
    this.skipped = 0;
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
    const open = this.openRow();
    // P5: only a manual session holds its subject; an auto session's is a guess the inbox settles.
    if (open?.source !== "auto" && open?.subjectId === subjectId) throw new Error("Stop the session first.");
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
   * Plants a planted session's one plant (choosePlant): at its ended_at, in the next slot, the first legendary owed when `legendaries` (not in the pre-P4
   * backfill), else its roll with the epic cap. The first plant of a species writes its unlocks row at planted_at. A session that already has a plant
   * plants nothing more (the Rust half's unique index plant_per_session). Returns the plant with isNew, or null.
   */
  private plant(row: SessionRow, legendaries: boolean, at?: number): Planted | null {
    if (this.db.plants.some((p) => p.sessionId === row.id)) return null;
    // P5: an inbox session is planted when the user plants it (`at`); every other at its ended_at.
    const plantedAt = at ?? row.endedAt ?? row.startedAt + row.focusedS * 1000;
    const now = this.now();
    const today = this.localDate(now);
    // The visitor here as it is planted (spec 2.15). A plant from before P4 is rolled as it was then.
    const luck = legendaries ? (this.visitNow(plantedAt)?.luck ?? 1) : 1;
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
      luck,
    });
    const plant: PlantRow = { ...this.row(), sessionId: row.id, species: choice.species, rarity: choice.rarity, slot: choice.slot, plantedAt };
    this.db.plants.push(plant);
    const isNew = !this.db.unlocks.some((u) => u.kind === "species" && u.ref === choice.species);
    if (isNew) this.db.unlocks.push({ id: this.newId(), kind: "species", ref: choice.species, at: plantedAt, deviceId: this.db.settings.device_id });
    return { ...plantOut(plant), isNew, luck: choice.rarity === "legendary" ? 1 : luck };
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

  /** Writes an unlocks row, at `at`, for every animal and decoration whose mark the total counted time reaches and that has none yet, in catalogue order. */
  private unlockByHours(at: number): void {
    const have = (kind: Unlock["kind"]): Set<string> => new Set(this.db.unlocks.filter((u) => u.kind === kind).map((u) => u.ref));
    const write = (kind: Unlock["kind"], ids: readonly string[]): void => {
      for (const id of ids) this.db.unlocks.push({ id: this.newId(), kind, ref: id, at, deviceId: this.db.settings.device_id });
    };
    const total = this.totalCountedS();
    write("animal", animalsReached(total, have("animal")));
    write("decor", decorReached(total, have("decor")));
  }

  /** The restart rule: any session still open was cut short by a quit or a crash, and is closed with what its last tick saved. */
  private restartRule(now: number): void {
    for (const row of this.db.sessions) {
      if (row.status !== "open") continue;
      // P5: an auto session ends at its last STUDY sample as last saved; a tracked manual one as P2's, its runs as last saved.
      if (row.source === "auto") this.closeAuto(row, "restart", now);
      else this.closeManual(row, "restart", now);
      row.updatedAt = now;
    }
  }

  /** The daily rows as applyFreezes would leave them, with nothing written: a past day with no row has its goal, a missed one its freeze (stats.rs daily). */
  private dailyFilled(today: Day, goals: readonly number[]): DailyRow[] {
    const rows = new Map(Object.values(this.db.daily).map((d) => [d.date, d]));
    for (const date of unrowedDays(today, [...rows.values()])) {
      rows.set(date, { date, focusedS: 0, goalS: goalSecondsOn(date, goals), streakDay: false, freezeUsed: false, updatedAt: this.now() });
    }
    for (const date of streakOf(today, [...rows.values()], goals).freezes) {
      const row = rows.get(date);
      if (row) rows.set(date, { ...row, freezeUsed: true });
    }
    return [...rows.values()];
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
   * Each subject's week (weekOf), today first: from its planted sessions and the open manual one once it has 10 focused minutes (then it is sure to be planted),
   * each by the seconds its ticks put on each day (`days`, as the daily rows have them), or, for a session from before P3 kept them, laid out as
   * [startedAt, startedAt + focusedS s) and split at local midnight (splitByDay). The same sessions give when it was last studied.
   */
  private weeks(today: Day): Map<string, { week: number[]; last: number | null }> {
    const perDay = new Map<string, Map<Day, number>>();
    const last = new Map<string, number>();
    for (const s of this.db.sessions) {
      if (s.deletedAt !== null) continue;
      // A detected session grows no leaves until the user plants it.
      if (s.status !== "planted" && !(s.status === "open" && s.source !== "auto" && s.focusedS >= COUNT_FROM_S)) continue;
      if (s.subjectId === null) continue;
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

/** The trash's order, as db.rs list_trash: the latest deleted first, then by id. */
const trashOrder = <T extends { id: string; deletedAt: number | null }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0) || cmpText(a.id, b.id));
const sectionOut = (row: SectionRow): Section => ({ id: row.id, name: row.name, sort: row.sort });
const plantOut = (row: PlantRow): Plant => ({ id: row.id, sessionId: row.sessionId, species: row.species, rarity: row.rarity, slot: row.slot, plantedAt: row.plantedAt });
const unlockOrderOut = (rows: readonly UnlockRow[]): Unlock[] => unlockOrder(rows).map((u) => ({ kind: u.kind, ref: u.ref, at: u.at }));
const sessionOut = (row: SessionRow): Session => ({
  id: row.id,
  subjectId: row.subjectId,
  startedAt: row.startedAt,
  focusedS: row.focusedS,
  points: row.points,
  source: row.source ?? "manual",
  idleS: row.idleS ?? 0,
  distractedS: row.distractedS ?? 0,
  state: null as SampleState | null,
});
const ruleOut = (row: RuleRow): Rule => ({
  id: row.id,
  kind: row.kind,
  matchOn: row.matchOn,
  pattern: row.pattern,
  label: row.label,
  subjectId: row.subjectId,
  enabled: row.enabled,
  flag: row.flag,
  sort: row.sort,
});

/** P7: the rows of an import that passed its checks, as this store keeps them, with this device's own settings from `old`, whose place they take. */
function rowsFrom(file: Import, old: Db): Db {
  const { tables } = file;
  const text = (v: string | number | null): string => String(v ?? "");
  const maybe = (v: string | number | null): string | null => (v === null ? null : String(v));
  const time = (v: string | number | null): number | null => (v === null ? null : Number(v));
  const row = (r: ImportRow): Row => ({ id: text(r.id), updatedAt: Number(r.updated_at), deletedAt: time(r.deleted_at), deviceId: text(r.device_id) });
  const days = new Map<string, Record<Day, number>>();
  for (const d of tables.session_days) {
    const of = days.get(text(d.session_id)) ?? {};
    of[text(d.date)] = Number(d.focused_s);
    days.set(text(d.session_id), of);
  }
  const own = (settings: Record<string, string>, mine: boolean) => Object.entries(settings).filter(([key]) => isDeviceSetting(key) === mine);
  const theirs = Object.fromEntries(tables.settings.map((r) => [text(r.key), text(r.value)]));
  const [tree] = tables.tree;
  return {
    ...empty(),
    rev: old.rev,
    by: old.by,
    sections: tables.sections.map((r) => ({ ...row(r), name: text(r.name), sort: Number(r.sort) })),
    subjects: tables.subjects.map((r) => ({
      ...row(r),
      sectionId: maybe(r.section_id),
      name: text(r.name),
      color: text(r.color),
      sort: Number(r.sort),
      archived: r.archived === 1,
      points: Number(r.points),
    })),
    sessions: tables.sessions.map((r) => ({
      ...row(r),
      subjectId: maybe(r.subject_id),
      source: r.source as SessionRow["source"],
      startedAt: Number(r.started_at),
      endedAt: time(r.ended_at),
      focusedS: Number(r.focused_s),
      points: Number(r.points),
      longestRunS: Number(r.longest_run_s),
      ...(days.has(text(r.id)) ? { days: days.get(text(r.id)) } : {}),
      status: r.status as Status,
      idleS: Number(r.idle_s),
      distractedS: Number(r.distracted_s),
      lastStudyAt: time(r.last_study_at),
    })),
    tree: tree ? { id: text(tree.id), seed: Number(tree.seed), totalPoints: Number(tree.total_points), updatedAt: Number(tree.updated_at), deviceId: text(tree.device_id) } : null,
    settings: Object.fromEntries([...own(theirs, false), ...own(old.settings, true)]),
    daily: Object.fromEntries(
      tables.daily.map((r) => [
        text(r.date),
        { date: text(r.date), focusedS: Number(r.focused_s), goalS: Number(r.goal_s), streakDay: r.streak_day === 1, freezeUsed: r.freeze_used === 1, updatedAt: Number(r.updated_at) },
      ]),
    ),
    runs: tables.runs.map((r) => ({ id: text(r.id), sessionId: text(r.session_id), startedAt: Number(r.started_at), endedAt: Number(r.ended_at), endedBy: maybe(r.ended_by) as RunEnd | null })),
    events: tables.events.filter((r) => r.type !== SEEN).map((r) => ({ id: text(r.id), at: Number(r.at), type: text(r.type), payload: text(r.payload) })),
    plants: tables.plants.map((r) => ({ ...row(r), sessionId: text(r.session_id), species: text(r.species), rarity: r.rarity as Rarity, slot: Number(r.slot), plantedAt: Number(r.planted_at) })),
    unlocks: tables.unlocks.map((r) => ({ id: text(r.id), kind: r.kind as Unlock["kind"], ref: text(r.ref), at: Number(r.at), deviceId: text(r.device_id) })),
    rules: tables.rules.map((r) => ({
      ...row(r),
      kind: r.kind as RuleKind,
      matchOn: r.match_on as MatchOn,
      pattern: text(r.pattern),
      label: text(r.label),
      subjectId: maybe(r.subject_id),
      enabled: r.enabled === 1,
      flag: r.flag as RuleFlag | null,
      sort: Number(r.sort),
    })),
    blocks: tables.blocks.map((r) => ({
      id: text(r.id),
      sessionId: text(r.session_id),
      ruleId: text(r.rule_id),
      at: Number(r.at),
      response: r.response as BlockRow["response"],
      respondedAt: time(r.responded_at),
      deviceId: text(r.device_id),
    })),
  };
}
