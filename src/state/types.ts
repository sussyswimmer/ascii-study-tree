// The P2 to P7 data contract as the frontend sees it. The Rust half (src-tauri commands.rs) sends the same shapes, serde rename_all = "camelCase" on every
// input and output; the dev store (dev-store.ts) keeps the same contract in the browser. Times are Unix ms in UTC.

import type { MatchOn, RuleFlag, RuleKind, SampleState } from "./classify.ts";
import type { Visit } from "./visitor-rules.ts";

export type { Visit } from "./visitor-rules.ts";
export type { MatchOn, RuleFlag, RuleKind, SampleState } from "./classify.ts";

export interface Section {
  id: string;
  name: string;
  sort: number;
}

export interface Subject {
  id: string;
  /** null: in no section. */
  sectionId: string | null;
  name: string;
  /** CSS hex colour. */
  color: string;
  sort: number;
  /** An archived subject keeps its branch and cannot start a session. */
  archived: boolean;
  points: number;
  /**
   * Focused minutes in the last 7 local days, today included: the sum of `week`. From planted sessions, and from the open manual one only once it has
   * 10 focused minutes (it is then sure to be planted). An open session under 10 minutes adds nothing, nor do discarded ones, nor a detected one until
   * the user plants it.
   */
  minutes7d: number;
  /** When it was last studied: the end of its latest planted session, or how far the open manual one has reached once it has 10 focused minutes. null: never. */
  lastStudiedAt: number | null;
  /**
   * Focused minutes on each of the last 7 local days, today first (index 0 today, 6 six days ago), from the same sessions as minutes7d: each session's
   * focused time laid out from its start and split at local midnight, then the floor of each day's seconds / 60. minutes7d is their sum. Leaf density
   * comes from this (tree.ts leafDensity).
   */
  week: number[];
}

export interface Session {
  id: string;
  /** The subject chosen at Start. P5: an auto session's is its mapped subject with the most STUDY seconds so far, or null ("Unsorted"). */
  subjectId: string | null;
  startedAt: number;
  /** Focused seconds: as of the last tick, or (P5, a tracked session read by get_garden) as of the last sample. */
  focusedS: number;
  /** Points earned so far: none before 10 focused minutes; the whole part of its weighed minutes' sum. An auto session earns none until planted. */
  points: number;
  /** P5: "manual" (Start) or "auto" (opened by a STUDY sample). */
  source: "manual" | "auto";
  /** P5: idle and distracted seconds, by the samples (0 without the tracker). */
  idleS: number;
  distractedS: number;
  /** P5: the last sample's class, or null before the first (and always without the tracker). */
  state: SampleState | null;
}

export interface Garden {
  seed: number;
  totalPoints: number;
  /** Not deleted, in no particular order: sort by `sort`. */
  sections: Section[];
  /** Not deleted, archived ones included, in no particular order: sort by section, then `sort`. */
  subjects: Subject[];
  openSession: Session | null;
  /**
   * P7: the subject Start starts when none is picked, the same from the composer, the tray, the hotkey and the widget: that of the tracked session
   * under way, else that of the last session the user started (a short one too), else the one studied last. Only a live subject counts. Null when there is none.
   */
  startSubjectId: string | null;
  settings: Record<string, string>;
  /** Today, by the store's local calendar. */
  today: Today;
  streak: Streak;
  /** Each weekday's goal in minutes as set now (settings goal.1 to goal.7, with their defaults), Monday first. 0 is a rest day. */
  goals: number[];
  /** P4: the live plants around the tree, in slot order. */
  plants: Plant[];
  /** P4: species found, animals unlocked and decorations earned (P7b), by `at` then `ref`. */
  unlocks: Unlock[];
  /** P4: how many animals may be on screen at once, 0 to 5: the setting animals.max, 3 when unset. */
  animalsMax: number;
  /** The lucky visitor here now, or null (spec 2.15). */
  visit: Visit | null;
  /** The focused seconds of the stretch going on (spec 2.15): the open manual session's and those before it with only short pauses between. It has the same
   * seconds of the open session in it as `openSession.focusedS`. 0 once a pause has been too long. */
  stretchS: number;
  /** P5: auto sessions waiting in the Review inbox. */
  inboxCount: number;
  /** P5: whether the tracker is switched on (setting tracker.on, default on) and whether this system gives it a window to read. */
  tracker: {
    on: boolean;
    available: boolean;
    /** P8: whether macOS lets Tilth read other apps' window titles (its Accessibility permission, or Screen Recording where that was given before): "off"
     * it was never seen to, "lost" it did before and does not now. A change while Tilth runs is told with "tilth://changed". Always "on" elsewhere. */
    titles: Titles;
  };
}

/** P8: Garden.tracker.titles. */
export type Titles = "on" | "off" | "lost";

/** An app on this computer, for a rule to name. */
export interface App {
  /** What the user knows it by: "Google Chrome". */
  name: string;
  /** What a rule on apps is matched against, as the tracker reads it: "google chrome" on a Mac, "chrome" on Windows. */
  key: string;
}

/** P5: an allow, block or map rule (spec 2.7). Patterns are `|`-separated, case-insensitive substrings; no regular expressions. */
export interface Rule {
  id: string;
  kind: RuleKind;
  matchOn: MatchOn;
  pattern: string;
  /** The user's own name for it ("YouTube"). */
  label: string;
  /** A map rule's subject; null for allow and block rules. */
  subjectId: string | null;
  enabled: boolean;
  /** `manual` (allow only): counts only in a manual session. `mapped` (block only): study when a map rule matches too. */
  flag: RuleFlag | null;
  /** Its place in rule order (then id): the first map rule that matches names the subject. */
  sort: number;
}

/** What create_rule takes. Left out: enabled true, flag null, subjectId null. */
export interface RuleInput {
  kind: RuleKind;
  matchOn: MatchOn;
  pattern: string;
  label: string;
  subjectId?: string | null;
  enabled?: boolean;
  flag?: RuleFlag | null;
}

/** What update_rule takes: the fields to change. null clears flag and subjectId; left out, a field stays. */
export type RulePatch = Partial<RuleInput>;

/** P5: an auto session waiting in the Review inbox. */
export interface InboxSession {
  id: string;
  /** Its mapped subject, or null ("Unsorted"). */
  subjectId: string | null;
  startedAt: number;
  endedAt: number;
  focusedS: number;
  idleS: number;
  distractedS: number;
  longestRunS: number;
  /** Its runs that hold time, in order, each [startedAt, endedAt]: Split cuts them, and its preview does the same. */
  runs: [number, number][];
}

export type InboxAction = "plant" | "reassign" | "split" | "discard";

export interface Resolved {
  /** The plant a "plant" planted; null for the other actions. */
  planted: Planted | null;
  /** The inbox after the action, oldest first. */
  sessions: InboxSession[];
}

/** The payload of "tilth://sample": sent on each sample while a session is open, or when one opens. Never a title or an app name. */
export interface SampleEvent {
  state: SampleState;
  subjectId: string | null;
  ruleId: string | null;
  source: "manual" | "auto";
}

/** The payload of "tilth://lockin": the overlay shows (a new appearance, its blocks row `blockId`) or hides. */
export interface LockinEvent {
  show: boolean;
  blockId: string;
  /** The blocking rule's label. */
  label: string;
  /** What is left of today's goal: its goal less its counted focused time, never below 0. */
  goalLeftS: number;
}

/** Where a session locked to a link stands (spec 2.16): "off" with none, "waiting" until the link shows, "on", or "unlocked" by the hotkey. */
export type LinkPhase = "off" | "waiting" | "on" | "unlocked";

/** getLink, and the payload of "tilth://link", sent whenever any of it changes. The link itself is never sent back to a page. */
export interface LinkState {
  phase: LinkPhase;
  /** The browser whose extension answers, by name ("Google Chrome"); null when none does, and then no session can be locked. */
  browser: string | null;
  /** The overlay covers the app the user is away in. */
  away: boolean;
  /** Waiting, because the link kept leading somewhere else. */
  stuck: boolean;
  /** Waiting for the browser to come back. */
  lost: boolean;
  /** Times the user was brought back this session. */
  returns: number;
  /** The hotkey that unlocks and locks again, as saved; "" with no locked session. */
  keys: string;
}

/** "relock" after an unlock, "back" goes to the link, "here" makes the page in front in the browser the link while it waits. Unlocking is the hotkey's alone. */
export type LinkAction = "relock" | "back" | "here";

/** The payload of "tilth://inbox": the inbox's size, sent when it changes. */
export interface InboxEvent {
  count: number;
}

export type Rarity = "common" | "uncommon" | "rare" | "epic" | "legendary";

/** A base plant (spec 2.3): one per planted session. */
export interface Plant {
  id: string;
  sessionId: string;
  /** A species id from assets/catalog/species.json. */
  species: string;
  rarity: Rarity;
  /** The plants the garden had before it (0, 1, 2 and on), never reused. The renderer turns it into a place. */
  slot: number;
  /** The session's ended_at. */
  plantedAt: number;
}

/** A plant as Stop reports it and "tilth://planted" sends it. */
export interface Planted extends Plant {
  /** The first plant of its species: it was just found, and can be announced. */
  isNew: boolean;
  /** What a lucky visitor multiplied its chances by (spec 2.15): 1 when none was here, and for a legendary. */
  luck: number;
}

/** Something found or unlocked: a species (its first plant, at its planted_at), an animal or a decoration (when the total hours reached its mark). */
export interface Unlock {
  kind: "species" | "animal" | "decor";
  /** A species, animal or decoration id from the catalogues. */
  ref: string;
  at: number;
}

/** Today's counted focus against its goal. */
export interface Today {
  /** Local date, "YYYY-MM-DD". */
  date: string;
  /** Counted focused seconds today: from sessions that reached 10 minutes (an open one only from its 10th minute), each tick on the day it came. */
  focusedS: number;
  /** Today's goal in seconds: its daily row's, or the goal set now for its weekday. */
  goalS: number;
  /** Whether today's goal (above 0) is reached. */
  streakDay: boolean;
}

export interface Streak {
  /** Streak days back from today. Today counts once it is a streak day; rest days and days a freeze covers neither count nor break it. */
  current: number;
  /** The longest streak in the history. */
  best: number;
  /** 1 while this week (Monday to Sunday) still has its freeze, else 0. */
  freezeLeft: number;
}

/** The payload of "tilth://goal": sent once when a tick (the last one of a stop included) makes today a streak day. */
export interface Goal {
  date: string;
  focusedS: number;
  goalS: number;
}

export interface SubjectPatch {
  name?: string;
  color?: string;
  /** null moves it out of every section; left out, it stays where it is. */
  sectionId?: string | null;
}

export interface Stopped {
  session: Session;
  /** Whether it reached 10 focused minutes, so it is planted and not discarded. */
  counted: boolean;
  /** P4: the plant it planted, or null when it did not count. */
  planted: Planted | null;
}

export type Deleted<T> = T & { deletedAt: number };

export interface Trash {
  sections: Deleted<Section>[];
  subjects: Deleted<Subject>[];
  /** P5: deleted rules (a deleted seed never comes back on its own). */
  rules: Deleted<Rule>[];
}

export type Kind = "sections" | "subjects" | "rules";

/** The payload of "tilth://tick", sent every 60 s while a session is open. */
export interface Tick {
  /** Empty for an auto session with no subject (Stop on an auto session sends one tick, crediting nothing; its 60 s saves send none). */
  subjectId: string;
  /** Points credited by this tick: the 10 minutes at once at minute 10, then a minute at a time, each weighed by the multipliers (spec 2.5). */
  pointsDelta: number;
  totalPoints: number;
  /** The open session's focused seconds. */
  focusedS: number;
}

// ---- P6: stats (spec 2.10 "How P6 counts") ----

/** What get_stats() returns: the rows the Stats screen counts, nothing worked out. All the counting is in stats-rules.ts. */
export interface StatsData {
  now: number;
  /** Local date, "YYYY-MM-DD". */
  today: string;
  /** Deleted ones too. */
  sections: { id: string; name: string; sort: number; deleted: boolean }[];
  /** Deleted ones too. */
  subjects: { id: string; sectionId: string | null; name: string; color: string; sort: number; archived: boolean; deleted: boolean; points: number }[];
  /** Block rules only, deleted ones too. */
  rules: { id: string; label: string; deleted: boolean }[];
  /** Counted sessions only: planted and not deleted, and the open manual one once focusedS >= 600. By startedAt, then id. */
  sessions: StatsSession[];
  /** By date. Today is included even without a row, its goal as get_garden's today gives it. */
  daily: { date: string; focusedS: number; goalS: number; streakDay: boolean; freezeUsed: boolean }[];
}

export interface StatsSession {
  id: string;
  subjectId: string;
  source: "manual" | "auto";
  open: boolean;
  startedAt: number;
  /** The open one: its last credited or sampled moment. */
  endedAt: number;
  focusedS: number;
  idleS: number;
  distractedS: number;
  /** Local day and counted focused seconds, by day: its session_days rows, or the fallback a subject's week uses when it has none. */
  days: [string, number][];
  /** startedAt, endedAt, endedBy; by startedAt. */
  runs: [number, number, string | null][];
  /** By at. `respondedAt` is null for an ignored one, for one still showing, and for an answer from before migration 006. */
  blocks: { ruleId: string; at: number; response: "back" | "allow5" | "ignored" | null; respondedAt: number | null }[];
}

// ---- P7 ----

/** What a global hotkey does, in the order Settings lists them. */
export type HotkeyAction = "toggle" | "open" | "widget" | "link";

export interface Hotkey {
  action: HotkeyAction;
  /** As saved ("Ctrl+Alt+G"); "" when unset. */
  keys: string;
  /** Why the saved keys do not work, in words for its row; null when they do, or are unset. */
  problem: string | null;
}

/** How Tilth sits on this desktop (spec 2.8 "How P7 puts Tilth on the desktop"): get_desktop, and the payload of "tilth://desktop". */
export interface Desktop {
  /** Whether there is a tray icon. Without one, closing the window quits. */
  tray: boolean;
  /** `move` (P8, a Mac; sent only when true): not available until Tilth is moved to Applications. */
  autostart: { on: boolean; available: boolean; move?: boolean };
  /** toggle, open, widget, link, in that order. */
  hotkeys: Hotkey[];
  widgetOn: boolean;
  closeToTray: boolean;
  notify: {
    plant: boolean;
    goal: boolean;
    streak: boolean;
    /** Quiet hours, "HH:MM-HH:MM", or "" for none. */
    quiet: string;
  };
  /** P8: whether this is a Mac: "menu bar" for "tray", Cmd and Opt for Win and Alt, and the window titles step. */
  mac: boolean;
  /** P8, sent only on a Mac: the list in System Settings that holds the window titles' permission, by the name this macOS gives it (mac.rs). */
  titlesList?: TitlesList;
}

/** Accessibility up to macOS 26, Device Control and Data Access from 27.0, System & App Protection Override from 27.3. */
export type TitlesList = "accessibility" | "control" | "override";

/** What changed while the garden was out of sight (get_whats_new; seen.rs and seen-rules.ts). */
export interface WhatsNew {
  /** When the main window was last visible, Unix ms. */
  since: number;
  /** Plants planted since: new species first, then in the order they were planted. */
  plants: { species: string; rarity: Rarity; isNew: boolean }[];
  /** Branches that grew, in points, most grown first. */
  branches: { subjectId: string; name: string; color: string; from: number; to: number }[];
  /** Ids of the animals that came, in order. */
  animals: string[];
  /** Ids of the decorations earned (P7b), in order. */
  decor: string[];
  freezesUsed: number;
  /** How long the streak that ended was, in streak days (the longest, if more than one did); null when none did. */
  streakEnded: number | null;
  /** Sessions waiting in the inbox now, whether or not any of them is new. */
  inbox: number;
}

/** What is in an export (check_import). */
export interface ImportSummary {
  /** The local date it was exported, "YYYY-MM-DD". */
  exportedOn: string;
  /** Subjects not removed, archived ones included. */
  subjects: number;
  /** Planted sessions. */
  sessions: number;
  /** All counted focused time, in seconds. */
  focusedS: number;
}

/** Why the garden could not be opened (get_recovery). */
export interface Recovery {
  /**
   * "damaged": the file is damaged, missing or empty. "busy": the file is not at fault (another program holds it, the disk is full, Tilth may not write
   * there), so it stays where it is and only trying again helps. "newer": it was made by a newer Tilth, so nothing here can open it and it is left alone.
   */
  kind: "damaged" | "busy" | "newer";
  /** One plain sentence. */
  reason: string;
  /** The newest backup that opens, by its local date; null when there is none, and always unless `kind` is "damaged". */
  backup: { date: string } | null;
}

/** What recover is asked to do. */
export type Recover = "restore" | "new" | "again";

/** One async function per IPC command (spec 3.2). Every failure rejects with an Error whose message is short and plain. */
export interface Store {
  getGarden(legacySeed?: number): Promise<Garden>;
  createSection(name: string): Promise<Section>;
  renameSection(id: string, name: string): Promise<void>;
  deleteSection(id: string): Promise<void>;
  /** Left out, the colour is picked by the store: the palette's least used among live subjects. */
  createSubject(name: string, sectionId: string | null, color?: string): Promise<Subject>;
  updateSubject(id: string, patch: SubjectPatch): Promise<Subject>;
  archiveSubject(id: string, archived: boolean): Promise<void>;
  deleteSubject(id: string): Promise<void>;
  /** Resolves to the subject kept, with the merged points. */
  mergeSubjects(fromId: string, intoId: string): Promise<Subject>;
  /**
   * The ids given come first in that order (sort 0..k-1), then every other live row of the list in its current order (k..n-1). The list is all sections,
   * or for subjects the section they all land in, `sectionId` (left out or null: no section); the lists moved subjects left are numbered again with no
   * gaps. An unknown, deleted or repeated id fails the whole call and changes nothing.
   */
  reorder(kind: Kind, ids: string[], sectionId?: string | null): Promise<void>;
  startSession(subjectId: string, link?: string | null, whole?: boolean): Promise<Session>;
  stopSession(): Promise<Stopped>;
  getSettings(): Promise<Record<string, string>>;
  /**
   * goal.1 (Monday) to goal.7 (Sunday) take whole minutes from 0 to 1440 as ASCII digits, else "A goal is 0 to 1440 minutes."; changing today's weekday's
   * goal changes today's daily row (if it has one) and whether it is a streak day, never a past row. animals.max takes 0 to 5 the same way, else
   * "The animal limit is 0 to 5.". P6: stats.term takes a date "YYYY-MM-DD" not after today, or "" to clear it, else "Pick a date up to today.".
   * P7: tour.done, close.tray, notify.plant, notify.goal and notify.streak take "1" or "0"; notify.quiet "HH:MM-HH:MM", two different times, or "" for
   * none. hotkey.* and widget.on change through setHotkey and setWidget only, and titles.had (P8) is Tilth's own note.
   */
  setSetting(key: string, value: string): Promise<void>;
  listTrash(): Promise<Trash>;
  restore(kind: Kind, id: string): Promise<void>;
  /** Calls back on every tick. Resolves to the function that stops listening. */
  onTick(handler: (tick: Tick) => void): Promise<() => void>;
  /** Calls back when today's goal is reached ("tilth://goal"). Resolves to the function that stops listening. */
  onGoal(handler: (goal: Goal) => void): Promise<() => void>;
  /** Calls back when Stop or an inbox plant plants a plant ("tilth://planted"). The restart rule plants silently. Resolves to the function that stops listening. */
  onPlanted(handler: (planted: Planted) => void): Promise<() => void>;

  // ---- P5 ----

  /**
   * The apps on this computer, those running with a window first, then the rest, each part by name, one entry a key. Read afresh at each call, in up to 3
   * seconds, and kept nowhere. A source that fails gives a shorter list, not an error. Works while the garden is shut.
   */
  listApps(): Promise<App[]>;
  /** Live rules in rule order (sort, then id). */
  listRules(): Promise<Rule[]>;
  /**
   * Checked in this order: label, then pattern, trimmed, 1 to 80 characters, no control character ("A rule needs a label and a pattern."); kind, matchOn,
   * flag and enabled ("Not a valid rule."); `manual` only on allow and `mapped` only on block ("Not a valid rule."); a map rule's live subject ("Pick a
   * subject for this rule."). Goes last in rule order.
   */
  createRule(input: RuleInput): Promise<Rule>;
  /** The patch laid over the rule, then checked as createRule checks; "That rule is gone." for a deleted or unknown one. */
  updateRule(id: string, patch: RulePatch): Promise<Rule>;
  /** Soft-deletes it; it shows in listTrash and comes back with restore("rules", id), last in rule order. */
  deleteRule(id: string): Promise<void>;
  /** As reorder: the ids given first, in that order, then every other live rule in its current order; an unknown, deleted or repeated id changes nothing. */
  reorderRules(ids: string[]): Promise<void>;
  /** The inbox, oldest first (started_at, then id). */
  listInbox(): Promise<InboxSession[]>;
  /**
   * plant (needs a live, unarchived subject: `subjectId`, else the session's; "Pick a subject first."), reassign (`subjectId`, a live subject; it stays in
   * the inbox), split (`splitAt`, strictly inside the session; "Pick a time inside the session."), discard. "That session is not in the inbox." for one that
   * is not there.
   */
  resolveInbox(id: string, action: InboxAction, subjectId?: string | null, splitAt?: number | null): Promise<Resolved>;
  /** The overlay's buttons: "back" (Back to work) or "allow5" (Allow 5 min). Nothing happens when it is not showing. */
  lockinRespond(action: "back" | "allow5"): Promise<void>;
  /** The link the open session is locked to, as far as a page may know of it. */
  getLink(): Promise<LinkState>;
  /** Fails with "No session is locked to a link." when none is. An action that does not fit the phase does nothing. */
  linkDo(action: LinkAction): Promise<LinkState>;
  /** Writes the browser extension's folder, tells the browsers of this user who answers it, and shows the folder. `browser` is set once it was loaded. */
  setUpLink(): Promise<void>;
  /** "tilth://link". Resolves to the function that stops listening. */
  onLink(handler: (link: LinkState) => void): Promise<() => void>;
  /** "tilth://sample". Resolves to the function that stops listening. */
  onSample(handler: (sample: SampleEvent) => void): Promise<() => void>;
  /** "tilth://lockin". Resolves to the function that stops listening. */
  onLockin(handler: (lockin: LockinEvent) => void): Promise<() => void>;
  /** "tilth://inbox". Resolves to the function that stops listening. */
  onInbox(handler: (inbox: InboxEvent) => void): Promise<() => void>;

  // ---- P6 ----

  /** The rows the Stats screen counts. */
  getStats(): Promise<StatsData>;
  /** Saves every table as "tilth-export-YYYY-MM-DD.json" in the Downloads folder, never over another file. Resolves to the full path or file name saved. */
  exportJson(): Promise<string>;
  /** Saves `text` as UTF-8 with a byte order mark (so `text` has none). `name` is a bare "tilth-*.csv" of a to z, 0 to 9 and "-", else "Not a valid file name.". */
  saveCsv(name: string, text: string): Promise<string>;

  // ---- P7: the desktop. Each change resolves to the desktop as it then stands. ----

  getDesktop(): Promise<Desktop>;
  /**
   * Sets a hotkey, or unsets it with "". One that cannot be had is not saved and the old one keeps working: "Toggle widget already uses it." (the other
   * action's name), "Another app is using it.", or, for keys that are none, "Use a letter, digit, function key or named key with Ctrl, Alt or Win.".
   */
  setHotkey(action: HotkeyAction, keys: string): Promise<Desktop>;
  /**
   * True as Settings starts to record a hotkey, false when that is cancelled. The system keeps the keys of Tilth's own hotkeys from the page, so all of them
   * are let go meanwhile. setHotkey ends the recording too, saved or refused, and so does the window losing focus.
   */
  recordHotkey(on: boolean): Promise<void>;
  /** Fails where `autostart.available` is false. */
  setAutostart(on: boolean): Promise<Desktop>;
  setWidget(on: boolean): Promise<Desktop>;
  /** Stops the manual session, or starts the last manual subject. With none to start it opens the garden at the composer, and `started` is false. */
  toggleFocus(): Promise<{ started: boolean }>;
  /** Brings the main window forward; with `compose`, to the composer. */
  openGarden(compose: boolean): Promise<void>;
  quitApp(): Promise<void>;
  /** "tilth://desktop": any of the desktop changed. Resolves to the function that stops listening, as every on... does. */
  onDesktop(handler: (desktop: Desktop) => void): Promise<() => void>;
  /** "tilth://compose": put the caret in the composer. */
  onCompose(handler: () => void): Promise<() => void>;
  /** "tilth://shown": the main window was hidden (stop drawing) or shown. */
  onShown(handler: (event: { shown: boolean }) => void): Promise<() => void>;
  /** "tilth://changed": a session was started or stopped, maybe outside this page, or an import or a recovery put another garden in this one's place. The
   * client's onChange listeners hear it too. */
  onChanged(handler: () => void): Promise<() => void>;
  /** "tilth://edited": a section, a subject or a setting was changed by some page, this one included. For a page that shows them but does not change them
   * (the widget): the client's onChange listeners already hear of the changes made here. */
  onEdited(handler: () => void): Promise<() => void>;

  // ---- P7: the data ----

  /** The main window is visible now. Ask getWhatsNew first: this is what it counts from. */
  markSeen(): Promise<void>;
  /** null within 4 hours of the last markSeen, before the first one, and when nothing changed. Writes nothing. */
  getWhatsNew(): Promise<WhatsNew | null>;
  /** Checks an export whole and says what is in it, changing nothing. Fails in plain words on one that cannot be imported. */
  checkImport(text: string): Promise<ImportSummary>;
  /** Replaces the garden with the export's, once the one here is backed up. Refused while a session is open. */
  importJson(text: string): Promise<void>;
  /** null when the garden is open. Until then every other call about the garden fails with "The garden is not open.". */
  getRecovery(): Promise<Recovery | null>;
  /**
   * "restore" the newest backup that opens, start a "new" garden, or only try the file that is there "again". Whichever is asked, a file that opens after
   * all is used and nothing else is done. The file that would not open is kept. It can take 10 seconds while another program holds the file.
   */
  recover(action: Recover): Promise<void>;

  // ---- P8: a Mac ----

  /**
   * Asks macOS for the Accessibility permission that window titles need (Garden.tracker.titles): its own prompt the first time, and System Settings on
   * the right page after that. It resolves at once, before the user has answered. Fails in words when System Settings would not open. Nothing happens on
   * other systems.
   */
  askTitles(): Promise<void>;
  /** Ends Tilth as Quit does (an open session ends there) and starts it again with its window shown. The page goes away with it. */
  restartApp(): Promise<void>;
  /** "tilth://settings": open Settings (the app's own menu, Cmd+,). */
  onSettings(handler: () => void): Promise<() => void>;
}
