// The P2 data rules that the frontend shares with the Rust half (src-tauri growth.rs and db.rs): crediting, names, ids, and how stored subjects become the
// tree's. Pure: no I/O, no clock, no randomness of its own. Checked by `npm run check:store` (scripts/check-store.ts).
//
// Rules decided for P2, [DEFAULT]s until the owner changes them:
// - Manual sessions only (auto detection is P5). While a session is open, wall-clock time counts as focused: idle detection comes with the tracker in P5.
// - 1 growth point per focused minute (spec 2.5). Multipliers, streaks and goals are P3.
// - A session counts only from 10 focused minutes (decision 4). Nothing is credited before minute 10; at minute 10 the first 10 points are credited at
//   once, then 1 a minute. So points are never taken back.
// - tree.total_points only ever grows: deleting, archiving or merging a subject never lowers it.

import { leafDensity, type SubjectIn } from "../render/tree.ts";
import { PIGMENTS } from "../theme.ts";

/** Focused seconds before a session counts (decision 4). */
export const COUNT_FROM_S = 600;
/** Focused seconds per growth point (spec 2.5). */
export const S_PER_POINT = 60;
/** The background timer's period while a session is open. Each tick measures the time that really passed; it never assumes this much. */
export const TICK_MS = 60_000;
/** Longest section or subject name, in Unicode scalar values (as Rust's chars() counts them). [DEFAULT] */
export const NAME_MAX = 40;
const DAY_MS = 86_400_000;

/** Points a session has earned at this many focused seconds: none before minute 10, then one a whole minute. Never falls as the seconds rise. */
export function pointsFor(focusedS: number): number {
  if (!(focusedS >= COUNT_FROM_S)) return 0;
  return Math.floor(focusedS / S_PER_POINT);
}

/** Points to credit when a session's focused seconds go from `before` to `after`. Never negative. */
export function creditFor(before: number, after: number): number {
  return Math.max(0, pointsFor(after) - pointsFor(before));
}

/** Whether a session with this many focused seconds counts: it is planted, not discarded, when it ends. */
export const counts = (focusedS: number): boolean => focusedS >= COUNT_FROM_S;

/** Invisible format characters: a name made only of these (and spaces) looks empty, so it counts as none. The Rust half (db.rs) keeps the same list. */
const INVISIBLE = /^[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]$/u;
const SPACE = /^\p{White_Space}$/u;
/** Unicode White_Space at either end, as Rust's str::trim takes it. String.prototype.trim differs: it strips U+FEFF and keeps U+0085. */
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;
const CONTROL = /\p{Cc}/u;
/** A lone UTF-16 surrogate: not a Unicode scalar value, so not text Rust can hold (serde_json refuses it before db.rs ever sees it). */
const LONE_SURROGATE = /\p{Cs}/u;
/** A colour as stored: `#RRGGBB`. */
const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * A name as stored, by the same rule as the Rust half's clean_name (db.rs): trimmed of Unicode White_Space at both ends; no control character anywhere;
 * at least one character that is neither a space nor an invisible format character; 1 to 40 characters counted as Unicode scalar values, any script.
 * Throws a short plain message otherwise. A string with a lone surrogate is not text at all (Rust never receives one: the IPC layer refuses it), so it is
 * refused here as no name, the same as a value that is not a string.
 */
export function cleanName(raw: unknown): string {
  if (typeof raw !== "string" || LONE_SURROGATE.test(raw)) throw new Error("A name is needed.");
  const name = raw.replace(EDGE_SPACE, "");
  if (CONTROL.test(name)) throw new Error("Names can't hold control characters.");
  const chars = [...name];
  if (!chars.some((c) => !SPACE.test(c) && !INVISIBLE.test(c))) throw new Error("A name is needed.");
  // [DEFAULT] 40 scalar values: room for a long subject name in any script; the label on the tree is cut shorter anyway.
  if (chars.length > NAME_MAX) throw new Error(`Names need 1 to ${NAME_MAX} characters.`);
  return name;
}

/** A colour as stored, by the same rule as the Rust half's clean_color (db.rs): trimmed as names are, then `#RRGGBB`. Throws a short plain message otherwise. */
export function cleanColor(raw: unknown): string {
  const color = typeof raw === "string" ? raw.replace(EDGE_SPACE, "") : "";
  if (!HEX.test(color)) throw new Error("Colours look like #A63A2B.");
  return color;
}

/**
 * The colour for a new subject when none is given, by the same rule as the Rust half: the palette's colour used by the fewest live subjects (archived ones
 * count, deleted ones do not), compared without case; a tie goes to the earliest in the palette. Returned as the palette writes it.
 */
export function pickColor(used: readonly string[], palette: readonly string[] = PIGMENTS): string {
  const counts = palette.map((p) => used.filter((c) => c.toLowerCase() === p.toLowerCase()).length);
  let best = 0;
  for (let i = 1; i < palette.length; i++) if (counts[i] < counts[best]) best = i;
  return palette[best];
}

/**
 * A UUIDv7 (RFC 9562): 48 bits of Unix ms, the version, 12 random bits, the variant, 62 random bits. `random` gives the 10 random bytes; only their low
 * bits are used where the version and variant take the rest. Sorting the ids sorts them by time to the millisecond.
 */
export function uuidv7(ms: number, random: Uint8Array): string {
  if (random.length < 10) throw new Error("uuidv7 needs 10 random bytes");
  const b = new Uint8Array(16);
  const t = Math.max(0, Math.floor(ms));
  // 48 bits do not fit a 32-bit shift, so the high 16 come by division.
  const high = Math.floor(t / 2 ** 32);
  const low = t >>> 0;
  b[0] = (high >>> 8) & 255;
  b[1] = high & 255;
  b[2] = (low >>> 24) & 255;
  b[3] = (low >>> 16) & 255;
  b[4] = (low >>> 8) & 255;
  b[5] = low & 255;
  b[6] = 0x70 | (random[0] & 0x0f);
  b[7] = random[1];
  b[8] = 0x80 | (random[2] & 0x3f);
  for (let i = 9; i < 16; i++) b[i] = random[i - 6];
  const hex = Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The Unix ms a UUIDv7 was made at. */
export function uuidv7Time(id: string): number {
  return parseInt(id.replace(/-/g, "").slice(0, 12), 16);
}

/** A garden seed from random bytes: the low 32 bits of four of them, as the Rust half takes a u32 from a UUIDv4's random bits. */
export function seedFrom(random: Uint8Array): number {
  return ((random[0] << 24) | (random[1] << 16) | (random[2] << 8) | random[3]) >>> 0;
}

// ---- stored subjects as the tree's ----

export interface SectionLike {
  id: string;
  sort: number;
}
export interface SubjectLike {
  id: string;
  sectionId: string | null;
  sort: number;
}

/**
 * Subjects in the tree's order (spec 2.6): each section in its order with its subjects in theirs, then the subjects in no section. A subject whose
 * section is not listed (deleted) counts as in no section. Ties keep the order given.
 */
export function inTreeOrder<T extends SubjectLike>(sections: readonly SectionLike[], subjects: readonly T[]): T[] {
  const bySort = <U extends { sort: number }>(list: readonly U[]): U[] => list.map((v, i) => ({ v, i })).sort((a, b) => a.v.sort - b.v.sort || a.i - b.i).map((e) => e.v);
  const known = new Set(sections.map((s) => s.id));
  const out: T[] = [];
  for (const section of bySort(sections)) out.push(...bySort(subjects.filter((s) => s.sectionId === section.id)));
  out.push(...bySort(subjects.filter((s) => s.sectionId === null || !known.has(s.sectionId))));
  return out;
}

/** Local calendar days from `then` to `now`: 0 the same day, 1 yesterday. Never negative. */
export function daysBetween(then: number, now: number): number {
  const a = new Date(then);
  const b = new Date(now);
  const dayA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const dayB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.max(0, Math.round((dayB - dayA) / DAY_MS));
}

/**
 * Leaf density for a stored subject, 0 to 1, by tree.ts's rule (spec 2.2). P2 knows only the week's focused minutes and when the subject was last studied,
 * not each day's minutes, so the week's minutes are put on the day it was last studied. That gives the rule's own answer for the days away and the week's
 * fill; P3 passes the real days. Never studied: bare twigs (a subject with no points has no bough anyway).
 */
export function leafFor(subject: { minutes7d: number; lastStudiedAt: number | null }, now: number): number {
  if (subject.lastStudiedAt === null) return leafDensity([]);
  const idle = daysBetween(subject.lastStudiedAt, now);
  if (idle >= 7) return leafDensity([]);
  const days = new Array<number>(7).fill(0);
  // Studied today but under a minute so far still counts as studied today.
  days[idle] = Math.max(subject.minutes7d, 1e-6);
  return leafDensity(days);
}

/** What the tree needs from a stored subject: its id as the bough's key, its points, and its leaf density. */
export function treeSubject(subject: { id: string; points: number; minutes7d: number; lastStudiedAt: number | null }, now: number): SubjectIn {
  return { key: subject.id, points: subject.points, leaf: leafFor(subject, now) };
}
