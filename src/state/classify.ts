// P5: how one tracker sample is classed (spec 2.7 "How P5 detects", decisions 43 and 44). The TypeScript twin of src-tauri classify.rs: pure, no I/O, no
// clock. The dev store's simulated tracker classes its samples here; check:store runs it against the vectors shared with the Rust half
// (scripts/fixtures/p5-classify.json).
//
// Privacy (spec 2.7): a sample's app name and title exist only in the call; nothing here keeps, logs or returns them. A class carries only the state, the
// subject id and the rule id.
//
// The rule, in order:
// 1. idleS at or past the idle limit is IDLE (no subject, no rule).
// 2. The first enabled map rule that matches, in rule order (sort, then id), names the sample's subject. It stands for every state below.
// 3. The first enabled block rule that matches, in rule order, makes it DISTRACT (ruleId: that block rule), unless that rule is flagged `mapped` and a map
//    rule matched: then it is STUDY, and ruleId is the map rule.
// 4. Otherwise the first enabled allow rule that matches makes it STUDY (ruleId: that allow rule). An allow rule flagged `manual` counts only while a manual
//    session is open; otherwise it is passed over and the next allow rule may match.
// 5. Anything else is NEUTRAL (ruleId null).
// A flag on a kind it does not belong to (validation refuses it, but rows are not trusted) is ignored.
//
// Patterns: alternatives split on `|`, each trimmed of Unicode White_Space (as Rust's str::trim), empty ones dropped, matched as a substring of the app name
// or the title after both are lowercased (String.prototype.toLowerCase here, str::to_lowercase there: both the full Unicode mapping, final sigma included).
// A pattern with no alternative left never matches. No regular expressions.
//
// Sites (title rules of every kind, titleMatches): an alternative that begins with a dash and a space names a site ("- YouTube"). A hyphen, an en dash and
// an em dash before a space are then the same in it and in the title, so "Personal — YouTube" (a Safari profile's window) holds "- YouTube". It also
// matches the site's own home page, whose title begins with the name: the title's first part, which is what is left of it up to the first spaced dash or
// spaced bar once a leading counter ("(3) ", "(99+) ") and Edge's trailing "and 3 more pages" are taken off, is exactly the name ("(3) YouTube - Google
// Chrome", "Discord | Friends"). So "YouTube essay plan - Google Docs" is no page of YouTube's, and neither is "youtube - Google Search": a Google page, a
// search or Wikipedia right after the name is another site. After a Safari profile's name the counter stands behind
// an em dash: when what follows the title's first spaced em dash begins with one, its first part may be the name too ("Personal — (3) YouTube").
//
// The end of a page's title (title rules of every kind, titleMatches): an alternative that begins with a slash and a space ("/ X") matches only where the
// page's title ends, since that is where X puts its name and "1 / x - Google Search" is maths. After it may come only what a browser adds (onlyBrowser): its
// name, the words Chromium has for a tab, Edge's "and 3 more pages" in any language, and one profile's name, which stands behind an em dash
// (Firefox), behind the browser's name, or before Edge's. Before Edge's name, "Search" (Bing's pages) and a part that begins with "Google " are sites, and
// "Brave Search" is one everywhere.
//
// App names (appKey): lowercased, everything up to the last `/` or `\` dropped, then one trailing `.exe` or `.app` dropped.

export type SampleState = "study" | "neutral" | "idle" | "distract";
export type RuleKind = "allow" | "block" | "map";
export type MatchOn = "app" | "title";
/** `manual` belongs to allow rules (counts only in a manual session), `mapped` to block rules (study when a map rule matches too). */
export type RuleFlag = "manual" | "mapped";

/** One tracker sample. The title never leaves the tracker; this is the only place it is read. */
export interface Sample {
  /** The foreground process's executable name or path. */
  app: string;
  /** The foreground window's title. */
  title: string;
  /** Seconds since the last keyboard or mouse input. */
  idleS: number;
}

/** A rule as classify reads it: a stored rule, or anything with these fields. */
export interface RuleLike {
  id: string;
  kind: RuleKind;
  matchOn: MatchOn;
  pattern: string;
  enabled: boolean;
  flag: RuleFlag | null;
  /** A map rule's subject. */
  subjectId: string | null;
  sort: number;
}

export interface Classed {
  state: SampleState;
  /** The first matching map rule's subject (not for IDLE), else null. */
  subjectId: string | null;
  /** The rule that decided the state: the block rule (DISTRACT), the allow rule or the map rule (STUDY); null for IDLE and NEUTRAL. */
  ruleId: string | null;
}

/** Unicode White_Space at either end, as Rust's str::trim takes it. */
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;

/** Compares two strings by code point, which is the order of their UTF-8 bytes: the order Rust's String Ord gives. */
export function cmpText(a: string, b: string): number {
  if (a === b) return 0;
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    if (x[i] === y[i]) continue;
    return (x[i].codePointAt(0) as number) - (y[i].codePointAt(0) as number);
  }
  return x.length - y.length;
}

/** Rules in rule order: by sort, then id (by code point). A copy; the input is left as it was. */
export function inRuleOrder<T extends { sort: number; id: string }>(rules: readonly T[]): T[] {
  return [...rules].sort((a, b) => a.sort - b.sort || cmpText(a.id, b.id));
}

/** A pattern's alternatives as they are matched: split on `|`, trimmed, lowercased, empty ones dropped. */
export function alternatives(pattern: string): string[] {
  return pattern
    .split("|")
    .map((alt) => alt.replace(EDGE_SPACE, "").toLowerCase())
    .filter((alt) => alt.length > 0);
}

/** The app name rules match against: lowercased, its folders dropped (after the last `/` or `\`), then one trailing `.exe` or `.app` dropped. */
export function appKey(app: string): string {
  const lower = app.toLowerCase();
  const cut = Math.max(lower.lastIndexOf("/"), lower.lastIndexOf("\\"));
  const name = cut >= 0 ? lower.slice(cut + 1) : lower;
  return name.endsWith(".exe") || name.endsWith(".app") ? name.slice(0, -4) : name;
}

/** Whether a pattern matches a text already lowercased, as a plain substring (an appKey; a title goes through titleMatches). */
export function patternMatches(pattern: string, lowered: string): boolean {
  return alternatives(pattern).some((alt) => lowered.includes(alt));
}

/** En and em dashes that stand before a space, as hyphens. */
const plainDashes = (text: string): string => text.replace(/[\u2013\u2014](?= )/g, "-");

/** A leading "(3)" or "(99+)". */
const COUNTER = /^\([0-9]+\+?\)/;

/** Edge's trailing " and 3 more pages". */
const MORE_PAGES = / and [0-9]+ more pages?$/;

/** Whether what follows a name in a lowercased title with plain dashes begins with another site: "youtube - google search" is Google's page. */
const OTHER_SITE = /^ - (?:google (?!chrome(?: |$))|(?:(?:brave )?search|wikipedia)(?: |$))/;

/**
 * The first part of a lowercased title with plain dashes: where a home page has its site's name (see the notes on sites at the top). Empty when another
 * site's name comes next.
 */
function firstPart(title: string): string {
  const rest = title.replace(EDGE_SPACE, "").replace(COUNTER, "").replace(EDGE_SPACE, "");
  const cuts = [rest.indexOf(" - "), rest.indexOf(" | ")].filter((i) => i >= 0);
  const part = cuts.length > 0 ? rest.slice(0, Math.min(...cuts)) : rest;
  if (OTHER_SITE.test(rest.slice(part.length))) return "";
  return part.replace(EDGE_SPACE, "").replace(MORE_PAGES, "").replace(EDGE_SPACE, "");
}

/**
 * Whether a lowercased title is of the site's own page: its first part is the name, or the part after a Safari profile's name is, when that begins with a
 * counter. Without one the title holds "- name" and matches as a substring.
 */
function isPageOf(title: string, name: string): boolean {
  if (firstPart(plainDashes(title)) === name) return true;
  const dash = title.indexOf(" \u2014 ");
  const page = dash < 0 ? "" : plainDashes(title.slice(dash + 3).replace(EDGE_SPACE, ""));
  return COUNTER.test(page) && firstPart(page) === name;
}

/** Browsers' own names, as they end a lowercased title. */
const BROWSERS: readonly string[] = [
  "google chrome",
  "chromium",
  "brave",
  "microsoft edge",
  "opera",
  "vivaldi",
  "yandex browser",
  "comet",
  "whale",
  "c\u1ed1c c\u1ed1c",
  "mozilla firefox",
  "firefox",
  "librewolf",
  "waterfox",
  "zen browser",
  "tor browser",
  "pale moon",
  "seamonkey",
];

/**
 * What a browser says of a tab or a window after the page's title: Chromium's words for screen readers, which a Mac gives as the title, and Firefox's
 * private window. English only.
 */
const LABELS: readonly string[] = [
  "left view",
  "right view",
  "top view",
  "bottom view",
  "part of unnamed group",
  "part of group",
  "pinned",
  "permission requested,",
  "audio playing",
  "audio muted",
  "video playing in picture-in-picture mode",
  "camera and microphone recording",
  "microphone recording",
  "camera recording",
  "tab content shared",
  "high memory usage",
  "private browsing",
];

/** Whether `part` is one of `names`, alone or with more words after it ("google chrome (incognito)"). */
const isNamed = (part: string, names: readonly string[]): boolean => names.some((name) => part === name || part.startsWith(`${name} `));

/** Whether `part` is a browser's name. "Brave Search" is a site. */
const isBrowser = (part: string): boolean => isNamed(part, BROWSERS) && !isNamed(part, ["brave search"]);

/** Whether `text` is what Edge says of a window's other tabs, in any language: words with one number among them (" and 3 more pages", " und 3 weitere seiten"). */
const isOtherTabs = (text: string): boolean => text.startsWith(" ") && text.match(/[0-9]+/g)?.length === 1 && !/[!-&(-/:-@[-`{-~]/.test(text);

/** Whether what follows a page's title in a lowercased window title is a browser's alone (see the notes on the end of a page's title at the top). */
function onlyBrowser(after: string): boolean {
  // Edge writes a zero-width space in its name, and in Spanish a colon before it.
  const groups = after.replace(/\u200b/g, "").replace(/: microsoft edge/g, " - microsoft edge").replace(/ \u2013 /g, " - ").split(" \u2014 ");
  const parts = groups.flatMap((group, i) => group.split(" - ").map((part, j) => ({ part, emDash: i > 0 && j === 0 })));
  const isEdge = (part: string): boolean => isNamed(part, ["microsoft edge"]);
  const first = parts[0].part;
  if (first !== "" && !(parts.some(({ part }) => isEdge(part)) && isOtherTabs(first))) return false;
  let profile = false;
  return parts.slice(1).every(({ part, emDash }, i) => {
    const before = parts[i].part;
    // The amount of memory is a part of its own.
    if (isBrowser(part) || isNamed(part, LABELS) || before === "high memory usage") return true;
    const beforeEdge = i + 2 < parts.length && isEdge(parts[i + 2].part);
    const site = part.startsWith("google ") || isNamed(part, ["search", "brave search"]);
    if (profile || !(emDash || isBrowser(before) || (beforeEdge && !site))) return false;
    profile = true;
    return true;
  });
}

/** Whether a pattern matches a window title already lowercased: as a substring, as a site's name, or at the end of the page's title (see the top). */
export function titleMatches(pattern: string, lowered: string): boolean {
  const title = plainDashes(lowered);
  const whole = lowered.replace(/\p{White_Space}+$/u, "");
  return alternatives(pattern).some((alt) => {
    if (alt.startsWith("/ ")) {
      const at = whole.lastIndexOf(alt);
      return at >= 0 && onlyBrowser(whole.slice(at + alt.length));
    }
    if (whole.includes(alt)) return true;
    const site = plainDashes(alt);
    return site.startsWith("- ") && (title.includes(site) || isPageOf(lowered, site.slice(2).replace(EDGE_SPACE, "")));
  });
}

/**
 * Classes one sample (spec 2.7). `rules` may come in any order (they are taken in rule order) and should hold the rules in force: not deleted, and no map
 * rule of a deleted or archived subject (rulesInForce); disabled rules are passed over here. `idleLimitS` is the setting idle.s; `manualOpen` whether a
 * manual session is open.
 */
export function classify(sample: Sample, rules: readonly RuleLike[], idleLimitS: number, manualOpen: boolean): Classed {
  if (sample.idleS >= idleLimitS) return { state: "idle", subjectId: null, ruleId: null };
  const app = appKey(sample.app);
  const title = sample.title.toLowerCase();
  const ordered = inRuleOrder(rules).filter((r) => r.enabled);
  const matches = (r: RuleLike): boolean => (r.matchOn === "app" ? patternMatches(r.pattern, app) : titleMatches(r.pattern, title));
  const map = ordered.find((r) => r.kind === "map" && matches(r));
  const subjectId = map ? map.subjectId : null;
  const block = ordered.find((r) => r.kind === "block" && matches(r));
  if (block) {
    if (block.flag === "mapped" && map) return { state: "study", subjectId, ruleId: map.id };
    return { state: "distract", subjectId, ruleId: block.id };
  }
  const allow = ordered.find((r) => r.kind === "allow" && (r.flag !== "manual" || manualOpen) && matches(r));
  if (allow) return { state: "study", subjectId, ruleId: allow.id };
  return { state: "neutral", subjectId, ruleId: null };
}

/**
 * The rules in force, for classify: not deleted, and a map rule only while its subject is live (in `liveSubjects`: not deleted and not archived). Rules of
 * other kinds keep no subject and are never dropped for one.
 */
export function rulesInForce<T extends RuleLike & { deletedAt?: number | null }>(rules: readonly T[], liveSubjects: ReadonlySet<string>): T[] {
  return rules.filter((r) => (r.deletedAt ?? null) === null && (r.kind !== "map" || (r.subjectId !== null && liveSubjects.has(r.subjectId))));
}
