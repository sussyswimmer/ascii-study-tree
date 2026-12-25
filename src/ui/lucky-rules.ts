// Lucky visitors on the page (spec 2.15): the composer's one line, the notes, and the Collection's part. Pure: no DOM and no clock of its own, so
// `npm run check:shell` can run it. What a visitor is and when one comes is state/visitor-rules.ts; this file only finds the words.

import { COUNT_FROM_S } from "../state/garden-rules.ts";
import { SPECIES_CATALOG, type SpeciesCatalog } from "../state/plant-rules.ts";
import type { Garden, Rarity } from "../state/types.ts";
import { VISITOR_CATALOG, type Visit, type VisitorCatalog, type VisitorEntry } from "../state/visitor-rules.ts";
import { article, minutesText, NOTE_MAX, rarityTitle, speciesName, timeText } from "./shell-rules.ts";

/**
 * Whether what the last read said of visitors may have run out by the clock alone: with no session open nothing else has the garden read again, while
 * a visitor goes after its day and a stretch lapses with a long pause.
 */
export function visitDue(g: Pick<Garden, "visit" | "stretchS" | "openSession">, now: number): boolean {
  return g.openSession === null && (g.stretchS > 0 || (g.visit !== null && now >= g.visit.leavesAt));
}

// ---- words ----

/** A visitor's name as the catalogue has it ("Gold hare"); an id the catalogue does not know reads as its own words. */
export function visitorName(id: string, catalog: VisitorCatalog = VISITOR_CATALOG): string {
  const name = catalog.visitors.find((v) => v.id === id)?.name ?? id.replace(/[-_]+/g, " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** "luck x2". */
export const luckText = (luck: number): string => `luck x${luck}`;

/** "3 plants left", "1 plant left". */
export function plantsLeftText(n: number): string {
  const left = Math.max(0, Math.floor(n));
  return `${left} ${left === 1 ? "plant" : "plants"} left`;
}

/** How long until something, to the minute above: "48 min", "1 min", "1h 12m". */
export function inText(seconds: number): string {
  const m = Math.max(1, Math.ceil(seconds / 60));
  return m < 60 ? `${m} min` : minutesText(m);
}

/** How long a visitor takes: "2 h in a row", "2 h 30 min in a row", "45 min in a row". */
export function afterText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${[h > 0 ? `${h} h` : "", rest > 0 || h === 0 ? `${rest} min` : ""].filter(Boolean).join(" ")} in a row`;
}

// ---- the composer's line ----

/** Cells in the line's meter. */
export const LUCKY_CELLS = 8;
/** A visitor whose mark the stretch has passed is said to be on its way for this long: the garden is read again within a minute. */
export const ON_ITS_WAY_S = 90;

export interface LuckyInput {
  /** Garden.visit and Garden.stretchS, as last read. */
  visit: Visit | null;
  stretchS: number;
  /**
   * The session the user started that is running: its focused seconds as last read (openSession.focusedS) and as the timer bar counts them now.
   * Null with no such session (none open, or one the tracker noticed): then nothing is on its way.
   */
  session: { focusedS: number; secs: number } | null;
}

export interface LuckyLine {
  /** The line: the visitor that is here, or else the one on its way. */
  text: string;
  /** With a visitor here and a session running, the one on its way: shown after `text` only where all of it fits. "" when there is none. */
  more: string;
  /** Whether a visitor is here. */
  here: boolean;
  /** The meter toward the visitor on its way, cells on of LUCKY_CELLS; null when none is on its way. */
  on: number | null;
  /** The whole line for a screen reader, as the name of the button that opens the Collection's part. */
  label: string;
}

/** The stretch as it stands this second: what the garden last read, and what the running session has focused since. */
export function liveStretchS(input: LuckyInput): number {
  const s = Math.max(0, input.stretchS);
  return input.session ? s + Math.max(0, input.session.secs - input.session.focusedS) : s;
}

/** What is on its way in a running session: who, in how many seconds (0 or less: due, and not read yet), and how far along from the mark before. */
function coming(input: LuckyInput, catalog: VisitorCatalog): { visitor: VisitorEntry; inS: number; share: number } | null {
  const session = input.session;
  if (!session) return null;
  const s = liveStretchS(input);
  const marks = [...catalog.visitors].sort((a, b) => a.afterMinutes - b.afterMinutes);
  const mark = (v: VisitorEntry): number => v.afterMinutes * 60;
  const here = input.visit?.luck ?? 0;
  // A session counts from its 10th focused minute, and a visitor waits for that too: one whose mark this session passes before then comes then.
  const counts = Math.max(0, COUNT_FROM_S - session.secs);
  const began = s - session.secs;
  const passed = [...marks].reverse().find((v) => mark(v) > began && mark(v) <= s + counts && v.luck >= here);
  if (counts > 0 && passed) return { visitor: passed, inS: counts, share: 1 - counts / COUNT_FROM_S };
  // One that has just come (its mark passed, and the session counting) and that the garden has not shown yet: the next read brings it.
  if (passed && passed.luck > here && Math.min(s - mark(passed), session.secs - COUNT_FROM_S) < ON_ITS_WAY_S) return { visitor: passed, inS: 0, share: 1 };
  // A weaker one than the one here would change nothing, so it is not counted down to.
  const next = marks.find((v) => s < mark(v) && v.luck >= here);
  if (!next) return null;
  const from = Math.max(0, ...marks.filter((v) => mark(v) <= s).map(mark));
  return { visitor: next, inS: Math.max(mark(next) - s, counts), share: (s - from) / (mark(next) - from) };
}

/**
 * The composer's line about lucky visitors, or null when there is nothing to say: no visitor is here and none is on its way (no session the user
 * started is running, or the stretch is past the last visitor's mark).
 *   on its way:  "Gold hare in 48 min", with the meter
 *   due:         "Gold hare is on its way"
 *   here:        "Gold hare here: luck x2, 3 plants left", and in a session `more` is "Silver fox in 12 min"
 */
export function luckyLine(input: LuckyInput, catalog: VisitorCatalog = VISITOR_CATALOG): LuckyLine | null {
  const next = coming(input, catalog);
  const nextText = next ? (next.inS <= 0 ? `${next.visitor.name} is on its way` : `${next.visitor.name} in ${inText(next.inS)}`) : "";
  const on = next ? Math.max(0, Math.min(LUCKY_CELLS, Math.floor(next.share * LUCKY_CELLS + 1e-9))) : null;
  const about = "About lucky visitors";
  const v = input.visit;
  if (v) {
    const text = `${visitorName(v.visitor, catalog)} here: ${luckText(v.luck)}, ${plantsLeftText(v.plantsLeft)}`;
    return { text, more: nextText, here: true, on, label: `${text}. ${nextText ? `${nextText}. ` : ""}${about}` };
  }
  if (!next) return null;
  return { text: nextText, more: "", here: false, on, label: `${nextText}. ${about}` };
}

// ---- notes ----

/** The note when a visitor comes: "A gold hare has come. Luck x2 for 3 plants." */
export function visitorCameNote(visit: Pick<Visit, "visitor" | "luck" | "plantsLeft">, catalog: VisitorCatalog = VISITOR_CATALOG): string {
  const name = visitorName(visit.visitor, catalog).toLowerCase();
  const a = article(name);
  const n = Math.max(1, Math.floor(visit.plantsLeft));
  return `${a.charAt(0).toUpperCase()}${a.slice(1)} ${name} has come. Luck x${visit.luck} for ${n} ${n === 1 ? "plant" : "plants"}.`;
}

/** The note when it goes: "The gold hare has gone." */
export const visitorGoneNote = (id: string, catalog: VisitorCatalog = VISITOR_CATALOG): string => `The ${visitorName(id, catalog).toLowerCase()} has gone.`;

/**
 * The notes a read of the garden owes, from the visit the read before it found (`before`: undefined on the first read, which owes nothing) and the
 * one this read found. Another visit than before has come: one note for it, and none for the one it took the place of. None where one was: it has
 * gone.
 */
export function visitNotes(before: Visit | null | undefined, now: Visit | null, catalog: VisitorCatalog = VISITOR_CATALOG): string[] {
  if (before === undefined) return [];
  if (now) return before && before.visitor === now.visitor && before.arrivedAt === now.arrivedAt ? [] : [visitorCameNote(now, catalog)];
  return before ? [visitorGoneNote(before.visitor, catalog)] : [];
}

const BETTER: readonly Rarity[] = ["rare", "epic", "legendary"];

/**
 * The note for a plant that luck had a hand in, when it is one to be glad of: rare or better, or the first of its species. "Lucky find: Moonflower.
 * Rare.", and for a first "Lucky find: Moonflower. Rare. New species." where that fits a note. Null for any other plant: it gets the plain note.
 */
export function luckyPlantNote(p: { species: string; rarity: Rarity; isNew: boolean; luck: number }, catalog: Pick<SpeciesCatalog, "species"> = SPECIES_CATALOG): string | null {
  if (!(p.luck > 1) || !(p.isNew || BETTER.includes(p.rarity))) return null;
  const find = `Lucky find: ${speciesName(p.species, catalog)}. ${rarityTitle(p.rarity)}.`;
  const first = `${find} New species.`;
  return p.isNew && first.length <= NOTE_MAX ? first : find;
}

// ---- the Collection's part ----

export interface LuckyRow {
  id: string;
  name: string;
  /** "2 h in a row". */
  after: string;
  /** "luck x2". */
  luck: string;
  /** Here now: "3 plants left, goes tomorrow at 14:05". "" for one that is not here. */
  here: string;
}

/** When a visitor goes if its plants are not planted first: "goes at 14:05", "goes tomorrow at 14:05", or with the day after that "goes 26 Dec at 14:05". */
export function goesText(leavesAt: number, now: number): string {
  const day = (ms: number): number => {
    const d = new Date(ms);
    return Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime() / 86_400_000);
  };
  const days = day(leavesAt) - day(now);
  const at = timeText(leavesAt);
  if (days <= 0) return `goes at ${at}`;
  if (days === 1) return `goes tomorrow at ${at}`;
  const d = new Date(leavesAt);
  return `goes ${d.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} at ${at}`;
}

/** The catalogue's visitors, weakest first, each with how long it takes and its luck, and the one that is here with what it has left. */
export function luckyRows(visit: Visit | null, now: number, catalog: VisitorCatalog = VISITOR_CATALOG): LuckyRow[] {
  return [...catalog.visitors]
    .sort((a, b) => a.afterMinutes - b.afterMinutes)
    .map((v) => ({
      id: v.id,
      name: v.name,
      after: afterText(v.afterMinutes),
      luck: luckText(v.luck),
      here: visit && visit.visitor === v.id ? `${plantsLeftText(visit.plantsLeft)}, ${goesText(visit.leavesAt, now)}` : "",
    }));
}

/** The stretch going on, for the part's head: "1h 12m in a row now", or "" under a minute. */
export const stretchText = (stretchS: number): string => (stretchS >= 60 ? `${minutesText(stretchS / 60)} in a row now` : "");

/** How it works, breaks included, in one sentence, with the catalogue's own numbers. */
export function luckyHow(catalog: VisitorCatalog = VISITOR_CATALOG): string {
  const first = catalog.visitors[0];
  const plants = first?.plants ?? 0;
  const hours = first?.hours ?? 0;
  const minutes = (n: number): string => `${n} ${n === 1 ? "minute" : "minutes"}`;
  return `Study that long in sessions you start, with no break over ${minutes(catalog.breakMinutes)} (${minutes(catalog.slipMinutes)} after a blocked app), and one comes: rare, epic and new species are likelier for your next ${plants} ${plants === 1 ? "plant" : "plants"}, or ${hours} hours.`;
}
