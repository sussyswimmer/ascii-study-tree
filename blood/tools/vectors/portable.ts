// Writes pkg/rules/vectors/portable.json: what the page's own import rules say of many changed exports, of an export of every older schema, and of a made-up month.
// Run from blood/: node tools/vectors/portable.ts
process.env.TZ = "UTC";
import { readFileSync, writeFileSync } from "node:fs";
import * as rules from "../../../src/state/import-rules.ts";

type File = { app: string; schema: number; exportedAt: number; tables: Record<string, Record<string, unknown>[]> };
const shared = JSON.parse(readFileSync("../scripts/fixtures/p7-import.json", "utf8")).export as File;
const SCHEMA = 6;
const date = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** What is said of a file: its summary on one line, or why it is refused. */
function said(file: unknown): string {
  try {
    const s = rules.summaryOf(rules.readImport(JSON.stringify(file), SCHEMA), date as never);
    return `${s.exportedOn} ${s.subjects} ${s.sessions} ${s.focusedS}`;
  } catch (e) {
    return (e as Error).message;
  }
}

// Every column of every table, in the first row and the last, given each of these values.
const values = [null, -1, 0, 1, 2, 86_401, 1_000_000_001, 9e15, 253_402_300_800_000, 1.5, "", "x", " x", "open", "manual", "map", "#7A3B73", "2025-02-29", "1969-12-31", "2025-02-28", true, []];
const changed: { table: string; column: string; row: number; said: string[] }[] = [];
for (const [table, columns] of Object.entries(rules.COLUMNS)) {
  for (const column of Object.keys(columns)) {
    const last = shared.tables[table].length - 1;
    for (const row of last > 0 ? [0, last] : [0]) {
      changed.push({
        table, column, row,
        said: values.map((v) => {
          const file = structuredClone(shared);
          file.tables[table][row][column] = v;
          const got = said(file);
          return got === rules.badRow(table) ? "" : got;
        }),
      });
    }
  }
}

// Each setting the garden checks, with good and bad values.
const settings: string[][] = [];
for (const key of ["goal.1", "goal.8", "animals.max", "idle.s", "tracker.on", "lockin.on", "close.tray", "notify.plant", "notify.quiet", "stats.term", "widget.on", "hotkey.toggle", "other"]) {
  for (const value of ["", "0", "1", "5", "6", "30", "060", "1440", "1441", "banana", "22:00-08:00", "2099-12-31", "2099-02-30"]) {
    const file = structuredClone(shared);
    file.tables.settings = [{ key, value, updated_at: 0 }];
    settings.push([key, value, said(file)]);
  }
}

// The export as each older schema would have written it.
const older = Array.from({ length: SCHEMA }, (_, i) => {
  const old = structuredClone(shared);
  old.schema = i + 1;
  for (const [name, columns] of Object.entries(rules.COLUMNS)) {
    if (old.schema < (rules.TABLE_SINCE[name] ?? 1)) delete old.tables[name];
    else for (const row of old.tables[name]) for (const [column, c] of Object.entries(columns)) if (old.schema < (c.since ?? 1)) delete row[column];
  }
  // Every row that came out of it, its values joined, so what was filled in shows.
  const read = rules.readImport(JSON.stringify(old), SCHEMA);
  const rows = Object.entries(read.tables).map(([name, list]) => `${name}: ${list.map((r) => Object.keys(rules.COLUMNS[name]).map((c) => JSON.stringify(r[c])).join(",")).join(" | ")}`);
  return { text: JSON.stringify(old), said: said(old), rows, newer: said({ ...old, schema: SCHEMA }) };
});

const columns = Object.entries(rules.COLUMNS).map(([name, list]) =>
  `${name}@${rules.TABLE_SINCE[name] ?? 1}: ${Object.entries(list).map(([c, k]) => `${c} ${k.type}${k.null ? " null" : ""}${k.key ? " key" : ""} ${k.since ?? 1}`).join(", ")}`);
const device = ["device_id", "tour.done", "widget.on", "close.told", "notify.streak.day", "titles.had", "hotkey.open", "hotkey", "goal.1", "close.tray", ""].map((k) => [k, String(rules.isDeviceSetting(k))]);

const text = JSON.stringify({ columns, device, values: JSON.stringify(values), changed, settings, older });
writeFileSync("pkg/rules/vectors/portable.json", text);
console.log(text.length);
