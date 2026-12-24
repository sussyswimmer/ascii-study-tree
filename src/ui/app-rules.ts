// The apps on this computer in the Rules panel (spec 2.7): finding one as it is typed, small slips forgiven, what "Try a title" says of an app, and an app's
// key as a word of a rule. The key is what the tracker reads for the app ("chrome" on Windows, "google chrome" on a Mac), so a rule made of one matches it.
// Pure; npm run check:shell.

import { appKey, inRuleOrder, patternMatches } from "../state/classify.ts";
import { RULE_TEXT_MAX } from "../state/engine-rules.ts";
import type { App, Rule, Subject, Titles } from "../state/types.ts";
import { matchRank, patternWords, TITLES_UNREAD, type Tried, tryText } from "./shell-rules.ts";

// ---- finding an app ----

/** Text as names are compared: any case, compatibility forms and accents folded. */
const fold = (text: string): string => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
/** The same with nothing but letters and digits: "Google Chrome" and "google-chrome" are one. */
const bare = (text: string): string => fold(text).replace(/[^\p{L}\p{N}]/gu, "");

/** How many slips are forgiven in what has been typed: none while it is short, when anything would match. */
export const slipsAllowed = (typed: number): number => (typed < 4 ? 0 : typed < 8 ? 1 : typed < 12 ? 2 : 3);

/**
 * The fewest slips that turn `typed` into the start of `whole`: a letter too many, one missing, one wrong, or two next to each other the wrong way round
 * (optimal string alignment). The start, so that a name is found before it is typed to its end.
 */
export function slipsTo(typed: string, whole: string): number {
  const a = [...typed];
  const b = [...whole];
  let before: number[] = [];
  let last = b.map((_, j) => j).concat(b.length);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? before[j - 2] + 1 : Infinity;
      row.push(Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), swapped));
    }
    before = last;
    last = row;
  }
  return Math.min(...last);
}

/** How well an app matches with nothing misspelt, lower is better (matchRank's scale); -1: it does not. */
function plainRank(app: App, query: string): number {
  const ranks = [matchRank(fold(app.name), fold(query)), matchRank(fold(app.key), fold(query))];
  const typed = bare(query);
  const name = bare(app.name);
  if (typed !== "") ranks.push(name === typed ? 0 : name.startsWith(typed) ? 1 : name.includes(typed) ? 3 : -1);
  const met = ranks.filter((r) => r >= 0);
  return met.length > 0 ? Math.min(...met) : -1;
}

/** The slips between what is typed and an app's name (from any of its words on) or key, with how much longer that is; undefined past what is forgiven. */
function slipRank(app: App, typed: string): { slips: number; longer: number } | undefined {
  const words = fold(app.name).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  let best: { slips: number; longer: number } | undefined;
  for (const whole of [...words.map((_, i) => words.slice(i).join("")), bare(app.key)]) {
    const slips = slipsTo(typed, whole);
    const longer = Math.abs(whole.length - typed.length);
    if (slips <= slipsAllowed([...typed].length) && (!best || slips < best.slips || (slips === best.slips && longer < best.longer))) best = { slips, longer };
  }
  return best;
}

/**
 * The apps that match what is typed, best first: the whole name, its start, a later word's start, then anywhere in it, in any case, with or without spaces.
 * The key counts as the name does. Only when none does, those a slip or two away ("googl ehcorme" finds Google Chrome). Ties keep the list's order, where
 * apps now running come first. Nothing typed gives them all.
 */
export function findApps(apps: readonly App[], query: string): App[] {
  if (query.trim() === "") return [...apps];
  const plain = apps
    .map((app, i) => ({ app, i, rank: plainRank(app, query) }))
    .filter((m) => m.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.i - b.i);
  if (plain.length > 0) return plain.map((m) => m.app);
  const typed = bare(query);
  if (typed === "") return [];
  return apps
    .flatMap((app, i) => {
      const rank = slipRank(app, typed);
      return rank ? [{ app, i, ...rank }] : [];
    })
    .sort((a, b) => a.slips - b.slips || a.longer - b.longer || a.i - b.i)
    .map((m) => m.app);
}

/** The app typed in full: by its name, or by its key or program ("chrome", "Chrome.exe"). */
export function exactApp(apps: readonly App[], text: string): App | undefined {
  const typed = text.trim();
  if (typed === "") return undefined;
  return apps.find((a) => fold(a.name) === fold(typed)) ?? apps.find((a) => a.key === appKey(typed));
}

/** The app that a text typed as a window title may be the name of, once it is long enough to say: "googl ehcorme" is no title anyone looks for. */
export const appMeant = (apps: readonly App[], text: string): App | undefined => ([...bare(text)].length < 4 ? undefined : findApps(apps, text)[0]);

// ---- "Try a title" on an app ----

/** Said of a browser, whose sites no rule on apps can tell apart. */
export const BROWSER_NOTE = "Sites are told apart by their window titles. To try one, choose Title.";

export interface TriedApp extends Tried {
  /** The app that may have been meant, when the one typed is not on the list. */
  meant?: App;
  /** One more line, for a browser. */
  more?: string;
}

/** Why no rule on apps counts for this key: the first that names it, turned off or for other sessions, or none. */
function noRule(key: string, name: string, rules: readonly Rule[]): string {
  const rule = inRuleOrder(rules).find((r) => r.kind !== "map" && r.matchOn === "app" && patternMatches(r.pattern, key));
  if (!rule) return `No rule names ${name}.`;
  return rule.enabled ? `The rule ${rule.label} counts only in a session you start.` : `The rule ${rule.label} is turned off.`;
}

/**
 * What "Try a title" says of an app: tryText on its key, and in words what stands behind a Neutral. `picked` is the app chosen from the list; typed text that
 * is an app's whole name counts as that app, and any other is tried as it is. `apps` is empty while the list is not known: then nothing is said of it.
 * A browser is pointed to titles, or told that none can be read (`titles`).
 */
export function tryApp(
  text: string,
  picked: App | undefined,
  apps: readonly App[],
  browsers: readonly string[],
  rules: readonly Rule[],
  subjects: readonly Subject[],
  manual: boolean,
  titles: Titles,
): TriedApp | undefined {
  const typed = text.trim();
  const app = picked ?? exactApp(apps, typed);
  const key = app?.key ?? appKey(typed);
  const unknown = !app && apps.length > 0;
  const tried = tryText(app?.key ?? typed, "app", rules, subjects, manual, noRule(key, app?.name ?? `"${typed}"`, rules));
  if (!tried) return undefined;
  if (unknown) {
    const none = `No app called "${typed}" was found here.`;
    return { ...tried, detail: tried.state === "neutral" ? none : `${tried.detail} ${none}`, meant: findApps(apps, typed)[0] };
  }
  return tried.state === "neutral" && browsers.includes(key) ? { ...tried, more: titles === "on" ? BROWSER_NOTE : TITLES_UNREAD } : tried;
}

// ---- an app as a word of a rule ----

/** The word being typed: what follows the last `|`. */
export const lastWord = (pattern: string): string => pattern.slice(pattern.lastIndexOf("|") + 1).trim();

/** The pattern with its last word (lastWord) made `key`, a word already there left out. Undefined when it would grow past what a rule holds. */
export function putWord(pattern: string, key: string): string | undefined {
  const at = pattern.lastIndexOf("|");
  const kept = patternWords(at < 0 ? "" : pattern.slice(0, at)).filter((w) => w.toLowerCase() !== key);
  const next = [...kept, key].join("|");
  return [...next].length <= RULE_TEXT_MAX ? next : undefined;
}

/** The pattern with one of its words made `key`. */
export const swapWord = (pattern: string, word: string, key: string): string =>
  [...new Set(patternWords(pattern).map((w) => (w === word ? key : w)))].join("|");

/**
 * The other apps here that a rule's words catch as well, in the list's order. A word that stands for an app (exactApp: picked, or typed in full) matches any
 * part of a key, as every word does: "dia" is Dia's, and is in "obsidian" too. An app that another of the words stands for is meant, as is one of the
 * same name (two programs may share one), and a word that is no app's was typed as part of a name, so nothing is said of any of them.
 */
export function alsoMatched(pattern: string, apps: readonly App[]): App[] {
  const words = patternWords(settleWords(pattern, apps).pattern).flatMap((word) => {
    const app = exactApp(apps, word);
    return app ? [{ word, app }] : [];
  });
  return apps.filter((a) => words.some((w) => patternMatches(w.word, a.key)) && words.every((w) => w.app.key !== a.key && w.app.name !== a.name));
}

/** How many of them are named. */
const ALSO_NAMED = 3;

/** Them in one line under the words: "Also matches Obsidian.", with the rest counted when they are many. "" when the words match no other app. */
export function alsoText(others: readonly App[]): string {
  if (others.length === 0) return "";
  const names = [...new Set(others.map((a) => a.name))];
  const rest = names.length > ALSO_NAMED + 1 ? names.splice(ALSO_NAMED).length : 0;
  if (rest > 0) names.push(`${rest} more`);
  return `Also matches ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]}.`;
}

/**
 * An app rule's words before it is saved. A word that is an app's whole name becomes that app's key ("Google Chrome" on Windows is "chrome", and would never
 * match as typed). The first word that is in no app's key is `unknown`, with the app that may have been meant: a rule on it would match nothing here. Words
 * the rule had before (`had`) are left as they are, and with no list to go by, all of them.
 */
export function settleWords(pattern: string, apps: readonly App[], had: readonly string[] = []): { pattern: string; unknown?: { word: string; meant?: App } } {
  if (apps.length === 0) return { pattern };
  const before = new Set(had.map((w) => w.toLowerCase()));
  let unknown: { word: string; meant?: App } | undefined;
  let changed = false;
  const words = patternWords(pattern).map((word) => {
    const low = word.toLowerCase();
    if (before.has(low) || apps.some((a) => a.key.includes(low))) return word;
    const app = exactApp(apps, word);
    if (app) {
      changed = true;
      return app.key;
    }
    unknown ??= { word, meant: findApps(apps, word)[0] };
    return word;
  });
  return { pattern: changed ? [...new Set(words)].join("|") : pattern, unknown };
}
