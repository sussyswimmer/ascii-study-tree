// Writes pkg/rules/vectors/settings.json: what each setting keeps of a value, or why it refuses it.
// Run in blood/: node tools/vectors/settings.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { cleanSetting } from "../../../src/state/settings-rules.ts";

const TODAY = "2026-12-22";
const KEYS = ["goal.1", "goal.7", "goal.8", "goal.01", "animals.max", "animals.maximum", "idle.s", "stats.term", "tracker.on", "lockin.on", "tour.done", "close.tray", "notify.plant", "notify.goal", "notify.streak", "notify.quiet", "notify.other", "hotkey.open", "stats.Term", ""];
const VALUES = [
  "", "0", "1", "5", "05", "6", "00", "29", "30", "0030", "120", "060", "000000120", "1440", "1441", "1800", "1801", "99999999999999999999", "+5", "-1", " 1", "1 ", "1.0", "1e3", "true", "\uff15", "\u0665",
  "2026-12-22", "2026-12-23", "2026-12-21", "2026-02-29", "2024-02-29", "1970-01-01", "1969-12-31", "0001-01-01", "0000-01-01", "+2026-12-01", "2026-1-01", "2026-12-1", "20261201", "2026/12/01", "2026-13-01", "2026-00-10", "2026-12-00", "2026-11-31", "9999-12-31",
  "22:00-08:00", "00:00-23:59", "22:00-22:00", "24:00-08:00", "9:00-17:00", "22:60-08:00", "22:00", "some words",
];
const cases = KEYS.map((key) => ({
  key,
  values: VALUES.map((value) => {
    try {
      return { value, kept: cleanSetting(key, value, TODAY), why: null };
    } catch (e) {
      return { value, kept: null, why: (e as Error).message };
    }
  }),
}));
mkdirSync("pkg/rules/vectors", { recursive: true });
writeFileSync("pkg/rules/vectors/settings.json", JSON.stringify({ today: TODAY, cases }));
