// A setting's value, checked: the rules and words db.rs clean_setting has, for the dev store's setSetting and for the settings an import brings. Pure.

import { checkQuiet, DESKTOP_SWITCHES, QUIET_KEY, TOUR_KEY } from "./desktop-rules.ts";
import { checkIdle, checkSwitch, checkTerm, IDLE_KEY, LOCKIN_KEY, TERM_KEY, TRACKER_KEY } from "./engine-rules.ts";
import { checkGoal, type Day, goalWeekday } from "./garden-rules.ts";
import { ANIMALS_MAX_KEY, checkAnimalsMax } from "./plant-rules.ts";

const SWITCHES: readonly string[] = [TRACKER_KEY, LOCKIN_KEY, TOUR_KEY, ...DESKTOP_SWITCHES];

/**
 * The value as it is kept: a goal, the animal cap and the idle limit as plain digits ("060" as "60"), every other as given. Throws what is wrong with one
 * that its key may not have. A key with no rule of its own takes any value.
 */
export function cleanSetting(key: string, value: string, today: Day): string {
  // P3: a weekday's goal is whole minutes, 0 to 1440.
  if (goalWeekday(key) !== null) return String(checkGoal(value));
  // P4: the animal cap is 0 to 5.
  if (key === ANIMALS_MAX_KEY) return String(checkAnimalsMax(value));
  // P5: the idle limit is 30 to 1800 seconds.
  if (key === IDLE_KEY) return String(checkIdle(value));
  // P6: the term's first day is a date up to today, or "" for none.
  if (key === TERM_KEY) return checkTerm(value, today);
  if (SWITCHES.includes(key)) return checkSwitch(value);
  if (key === QUIET_KEY) return checkQuiet(value);
  return value;
}
