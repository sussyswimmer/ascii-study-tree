// Reading an export back in (spec 2.11 "Import"): the checks the Rust half makes (src-tauri import.rs, whose notes say them in full) on a file that is not to
// be trusted, for the dev store. Pure. Both are held to scripts/fixtures/p7-import.json, and COLUMNS to the migrations themselves, by check:store.
//
// The Rust half asks the database for the schema and its keys; here they are written out. One thing it refuses is not seen here: a key given twice in one
// JSON object, which JSON.parse passes over.

import { type Day, cleanColor, cleanName } from "./garden-rules.ts";
import { cleanRule, isDay, TITLES_KEY } from "./engine-rules.ts";
import { RARITIES, SPECIES_CATALOG } from "./plant-rules.ts";
import { cleanSetting } from "./settings-rules.ts";
import type { RuleInput } from "./types.ts";
import { TOUR_KEY, WIDGET_KEY } from "./desktop-rules.ts";

/** The most text an import holds, in bytes. The file's size can be checked against it before it is read. */
export const IMPORT_MAX_BYTES = 64 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 1_000_000;

export const TOO_BIG = "That file is too big for Tilth.";
export const NOT_EXPORT = "That is not a Tilth export.";
export const NEWER_FILE = "That file is from a newer Tilth. Update Tilth first.";
export const NOT_WHOLE = "That file does not hold a whole garden.";
export const badRow = (table: string): string => `Tilth can't use a row of ${table} in that file.`;

/** Longest setting key and value, in Unicode scalar values, and most settings kept (db.rs KEY_MAX, VALUE_MAX, SETTINGS_MAX). */
export const KEY_MAX = 64;
export const VALUE_MAX = 4096;
export const SETTINGS_MAX = 200;

type Value = string | number | null;
export type ImportRow = Readonly<Record<string, Value>>;
export type ImportTables = Record<string, ImportRow[]>;

export interface Column {
  type: "text" | "int";
  /** May be null. */
  null?: true;
  key?: true;
  /** The schema version that added it, when that is after its table's. A row from before it gets `null`, or 0 where that is not allowed. */
  since?: number;
}

const text: Column = { type: "text" };
const int: Column = { type: "int" };
const id: Column = { type: "text", key: true };
const maybeText: Column = { type: "text", null: true };
const maybeInt: Column = { type: "int", null: true };
const synced = { updated_at: int, deleted_at: maybeInt, device_id: text };

/** Every table and its columns, in the order the schema has them. */
export const COLUMNS: Readonly<Record<string, Readonly<Record<string, Column>>>> = {
  blocks: { id, session_id: maybeText, rule_id: text, at: int, response: maybeText, device_id: text, responded_at: { ...maybeInt, since: 6 } },
  daily: { date: id, focused_s: int, goal_s: int, streak_day: int, freeze_used: int, updated_at: int },
  events: { id, at: int, type: text, payload: maybeText },
  plants: { id, session_id: maybeText, species: text, rarity: text, slot: int, planted_at: int, ...synced },
  rules: { id, kind: maybeText, match_on: maybeText, pattern: text, label: text, subject_id: maybeText, enabled: int, ...synced, flag: { ...maybeText, since: 5 }, sort: { ...int, since: 5 } },
  runs: { id, session_id: text, started_at: int, ended_at: int, ended_by: maybeText },
  sections: { id, name: text, sort: int, ...synced },
  session_days: { id, session_id: text, date: text, focused_s: int, updated_at: int, device_id: text },
  sessions: {
    id,
    subject_id: maybeText,
    source: maybeText,
    started_at: int,
    ended_at: maybeInt,
    focused_s: int,
    idle_s: int,
    distracted_s: int,
    longest_run_s: int,
    points: int,
    status: text,
    ...synced,
    last_study_at: { ...maybeInt, since: 5 },
  },
  settings: { key: id, value: text, updated_at: int },
  subjects: { id, section_id: maybeText, name: text, color: text, sort: int, archived: int, points: int, ...synced },
  tree: { id, seed: int, total_points: int, updated_at: int, device_id: text },
  unlocks: { id, kind: maybeText, ref: text, at: int, device_id: text },
};
/** Tables made after migration 001. */
export const TABLE_SINCE: Readonly<Record<string, number>> = { session_days: 3 };

/** Columns that point to another table's id. */
const REFERENCES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  blocks: { session_id: "sessions", rule_id: "rules" },
  plants: { session_id: "sessions" },
  rules: { subject_id: "subjects" },
  runs: { session_id: "sessions" },
  session_days: { session_id: "sessions" },
  sessions: { subject_id: "subjects" },
  subjects: { section_id: "sections" },
};
/** Rows of a table that may not be alike in these columns: the primary keys, and the migrations' unique indexes. A null is like nothing. */
const UNIQUE: Readonly<Record<string, readonly string[]>> = { plants: ["session_id"], unlocks: ["kind", "ref"], session_days: ["session_id", "date"] };

/** The end of the year 9999. */
const TIME_MAX = 253_402_300_799_999;
/** Ten years. */
const SPAN_MAX_S = 3650 * 86_400;
/** The numbers a column can mean, the same for each table (import.rs range). */
const RANGES: readonly [columns: readonly string[], low: number, high: number][] = [
  [["at", "started_at", "ended_at", "last_study_at", "planted_at", "responded_at", "updated_at", "deleted_at"], 0, TIME_MAX],
  [["focused_s", "idle_s", "distracted_s", "longest_run_s"], 0, SPAN_MAX_S],
  [["goal_s"], 0, 86_400],
  [["points", "total_points"], 0, 100_000_000],
  [["archived", "enabled", "streak_day", "freeze_used"], 0, 1],
  [["sort", "slot"], 0, 1_000_000_000],
  [["seed"], 0, 0xffffffff],
];

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const has = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);

function fits(value: unknown, name: string, column: Column): value is Value {
  if (value === null) return column.null === true;
  if (column.type === "text") return typeof value === "string" && !(column.key && value === "");
  const range = RANGES.find(([columns]) => columns.includes(name));
  return typeof value === "number" && Number.isSafeInteger(value) && (!range || (value >= range[1] && value <= range[2]));
}

/** Whether `check` takes the value and would keep it as it is. */
function kept(check: (raw: unknown) => unknown, value: Value): boolean {
  try {
    return check(value) === value;
  } catch {
    return false;
  }
}

/** Whether a row's end lies within ten years of its start. */
const near = (row: ImportRow): boolean => row.ended_at === null || Math.abs(Number(row.ended_at) - Number(row.started_at)) <= SPAN_MAX_S * 1000;

/** Whether a setting's key and value are of a size that is kept (db.rs setting_fits). */
export const settingFits = (key: string, value: string): boolean => key !== "" && [...key].length <= KEY_MAX && [...value].length <= VALUE_MAX;

/** What a row must hold beyond its columns' types (import.rs makes_sense, and the schema's CHECKs). */
function makesSense(table: string, row: ImportRow): boolean {
  const oneOf = (column: string, ...values: Value[]): boolean => values.includes(row[column]);
  switch (table) {
    case "sections":
      return kept(cleanName, row.name);
    case "subjects":
      return kept(cleanName, row.name) && kept(cleanColor, row.color);
    case "rules": {
      const rule = { kind: row.kind, matchOn: row.match_on, pattern: row.pattern, label: row.label, flag: row.flag ?? null, subjectId: row.subject_id } as RuleInput;
      try {
        const clean = cleanRule(rule, new Set(row.subject_id === null ? [] : [String(row.subject_id)]));
        return clean.pattern === row.pattern && clean.label === row.label;
      } catch {
        return false;
      }
    }
    case "sessions":
      return oneOf("source", "manual", "auto") && oneOf("status", "open", "inbox", "planted", "discarded") && (row.status === "open" || row.ended_at !== null) && near(row);
    case "runs":
      return near(row);
    case "blocks":
      return oneOf("response", null, "back", "allow5", "ignored");
    case "plants":
      return oneOf("rarity", ...RARITIES) && SPECIES_CATALOG.species.some((s) => s.id === row.species);
    case "unlocks":
      return oneOf("kind", "species", "animal", "decor");
    case "daily":
    case "session_days":
      return isDay(row.date) && row.date >= "1970-01-01";
    case "settings": {
      const [key, value] = [String(row.key), String(row.value)];
      // One of a device's own is not taken, so what it holds is no matter. A term may have begun where the file comes from and not here yet.
      return settingFits(key, value) && (isDeviceSetting(key) || kept((raw) => cleanSetting(key, String(raw), "9999-12-31"), value));
    }
    default:
      return true;
  }
}

/** Whether no two rows are alike in `columns`. */
function distinct(rows: readonly ImportRow[], columns: readonly string[]): boolean {
  const seen = new Set<string>();
  for (const row of rows) {
    const values = columns.map((c) => row[c]);
    if (values.includes(null)) continue;
    const key = JSON.stringify(values);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/** What only a table's rows together can break. */
function holdTogether(table: string, rows: readonly ImportRow[]): boolean {
  if (table === "tree" && rows.length > 1) return false;
  if (table === "settings" && rows.length > SETTINGS_MAX) return false;
  if (table === "plants" && !(distinct(rows, ["slot"]) && rows.every((r) => Number(r.slot) < rows.length))) return false;
  if (table === "sessions" && rows.filter((r) => r.status === "open").length > 1) return false;
  const key = Object.keys(COLUMNS[table]).find((c) => COLUMNS[table][c].key) as string;
  return distinct(rows, [key]) && (!has(UNIQUE, table) || distinct(rows, UNIQUE[table]));
}

/** An export that passed every check, its rows as the newest schema has them. */
export interface Import {
  exportedAt: number;
  tables: ImportTables;
}

/** Reads and checks an export whole, for a Tilth whose schema is `current`. Throws one of the messages above. */
export function readImport(raw: string, current: number): Import {
  if (raw.length > IMPORT_MAX_BYTES || (raw.length > IMPORT_MAX_BYTES / 3 && new TextEncoder().encode(raw).length > IMPORT_MAX_BYTES)) throw new Error(TOO_BIG);
  let file: unknown;
  try {
    file = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(NOT_EXPORT);
  }
  if (!isRecord(file) || file.app !== "tilth" || !has(file, "tables")) throw new Error(NOT_EXPORT);
  const { schema, exportedAt, tables } = file;
  if (typeof schema !== "number" || !Number.isSafeInteger(schema) || schema < 1) throw new Error(NOT_EXPORT);
  if (typeof exportedAt !== "number" || !Number.isSafeInteger(exportedAt) || exportedAt < 0 || exportedAt > TIME_MAX) throw new Error(NOT_EXPORT);
  if (schema > current) throw new Error(NEWER_FILE);
  if (!isRecord(tables)) throw new Error(NOT_WHOLE);
  const total = Object.values(tables).reduce((sum: number, rows) => sum + (Array.isArray(rows) ? rows.length : 0), 0);
  if (total > IMPORT_MAX_ROWS) throw new Error(TOO_BIG);
  const names = Object.keys(COLUMNS).filter((name) => schema >= (TABLE_SINCE[name] ?? 1));
  // A table that is no list of rows is said to be so before the others are looked at, as the Rust half meets it while reading.
  for (const name of names) if (has(tables, name) && !(Array.isArray(tables[name]) && (tables[name] as unknown[]).every(isRecord))) throw new Error(badRow(name));
  if (Object.keys(tables).length !== names.length || !names.every((name) => has(tables, name))) throw new Error(NOT_WHOLE);
  const out: ImportTables = Object.fromEntries(Object.keys(COLUMNS).map((name) => [name, []]));
  for (const name of names) {
    const columns = Object.entries(COLUMNS[name]);
    const there = columns.filter(([, c]) => schema >= (c.since ?? 1));
    const added: Record<string, Value> = Object.fromEntries(columns.filter(([, c]) => schema < (c.since ?? 1)).map(([column, c]) => [column, c.null ? null : 0]));
    out[name] = (tables[name] as Record<string, unknown>[]).map((row) => {
      if (Object.keys(row).length !== there.length || !there.every(([column, c]) => has(row, column) && fits(row[column], column, c))) throw new Error(badRow(name));
      const whole = { ...row, ...added } as ImportRow;
      if (!makesSense(name, whole)) throw new Error(badRow(name));
      return whole;
    });
    if (!holdTogether(name, out[name])) throw new Error(badRow(name));
  }
  for (const [name, columns] of Object.entries(REFERENCES)) {
    for (const [column, to] of Object.entries(columns)) {
      const ids = new Set(out[to].map((r) => r.id));
      if (out[name].some((r) => r[column] !== null && !ids.has(r[column]))) throw new Error(badRow(name));
    }
  }
  return { exportedAt, tables: out };
}

/** What check_import says of it. */
export function summaryOf(file: Import, localDate: (ms: number) => Day): { exportedOn: Day; subjects: number; sessions: number; focusedS: number } {
  const { subjects, sessions, daily } = file.tables;
  return {
    exportedOn: localDate(file.exportedAt),
    subjects: subjects.filter((s) => s.deleted_at === null).length,
    sessions: sessions.filter((s) => s.status === "planted" && s.deleted_at === null).length,
    focusedS: daily.reduce((sum, d) => sum + Number(d.focused_s), 0),
  };
}

/** A setting that belongs to this computer and stays when a garden is imported (import.rs is_device_setting). */
export const isDeviceSetting = (key: string): boolean =>
  ["device_id", TOUR_KEY, WIDGET_KEY, "close.told", "notify.streak.day", TITLES_KEY].includes(key) || key.startsWith("hotkey.");
