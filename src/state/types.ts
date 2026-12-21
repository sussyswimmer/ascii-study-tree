// The P2, P3 and P4 data contract as the frontend sees it. The Rust half (src-tauri commands.rs) sends the same shapes, serde rename_all = "camelCase" on every
// input and output; the dev store (dev-store.ts) keeps the same contract in the browser. Times are Unix ms in UTC.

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
   * Focused minutes in the last 7 local days, today included: the sum of `week`. From planted sessions, and from the open one only once it has 10
   * focused minutes (it is then sure to be planted). An open session under 10 minutes adds nothing, nor do discarded ones.
   */
  minutes7d: number;
  /** When it was last studied: the end of its latest planted session, or how far the open one has reached once it has 10 focused minutes. null: never. */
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
  subjectId: string;
  startedAt: number;
  /** Focused seconds as of the last tick. */
  focusedS: number;
  /** Points earned so far: none before 10 focused minutes; the whole part of its weighed minutes' sum. */
  points: number;
}

export interface Garden {
  seed: number;
  totalPoints: number;
  /** Not deleted, in no particular order: sort by `sort`. */
  sections: Section[];
  /** Not deleted, archived ones included, in no particular order: sort by section, then `sort`. */
  subjects: Subject[];
  openSession: Session | null;
  settings: Record<string, string>;
  /** Today, by the store's local calendar. */
  today: Today;
  streak: Streak;
  /** Each weekday's goal in minutes as set now (settings goal.1 to goal.7, with their defaults), Monday first. 0 is a rest day. */
  goals: number[];
  /** P4: the live plants around the tree, in slot order. */
  plants: Plant[];
  /** P4: species found and animals unlocked (decorations later), by `at` then `ref`. */
  unlocks: Unlock[];
  /** P4: how many animals may be on screen at once, 0 to 5: the setting animals.max, 3 when unset. */
  animalsMax: number;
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
}

/** Something found or unlocked: a species (its first plant, at its planted_at), an animal (when the total hours reached its mark), a decoration (later). */
export interface Unlock {
  kind: "species" | "animal" | "decor";
  /** A species or animal id from the catalogues. */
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
}

export type Kind = "sections" | "subjects";

/** The payload of "tilth://tick", sent every 60 s while a session is open. */
export interface Tick {
  subjectId: string;
  /** Points credited by this tick: the 10 minutes at once at minute 10, then a minute at a time, each weighed by the multipliers (spec 2.5). */
  pointsDelta: number;
  totalPoints: number;
  /** The open session's focused seconds. */
  focusedS: number;
}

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
  startSession(subjectId: string): Promise<Session>;
  stopSession(): Promise<Stopped>;
  getSettings(): Promise<Record<string, string>>;
  /**
   * goal.1 (Monday) to goal.7 (Sunday) take whole minutes from 0 to 1440 as ASCII digits, else "A goal is 0 to 1440 minutes."; changing today's weekday's
   * goal changes today's daily row (if it has one) and whether it is a streak day, never a past row. animals.max takes 0 to 5 the same way, else
   * "The animal limit is 0 to 5.".
   */
  setSetting(key: string, value: string): Promise<void>;
  listTrash(): Promise<Trash>;
  restore(kind: Kind, id: string): Promise<void>;
  /** Calls back on every tick. Resolves to the function that stops listening. */
  onTick(handler: (tick: Tick) => void): Promise<() => void>;
  /** Calls back when today's goal is reached ("tilth://goal"). Resolves to the function that stops listening. */
  onGoal(handler: (goal: Goal) => void): Promise<() => void>;
  /** Calls back when Stop plants a plant ("tilth://planted"). The restart rule plants silently. Resolves to the function that stops listening. */
  onPlanted(handler: (planted: Planted) => void): Promise<() => void>;
}
