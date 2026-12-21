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

/** Whether a pattern matches a text already lowercased (an appKey, or a lowercased title). */
export function patternMatches(pattern: string, lowered: string): boolean {
  return alternatives(pattern).some((alt) => lowered.includes(alt));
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
  const matches = (r: RuleLike): boolean => patternMatches(r.pattern, r.matchOn === "app" ? app : title);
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
