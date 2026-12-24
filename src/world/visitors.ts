// Lucky visitors: which animal a stretch of focus has earned, and which one is next (spec 2.14). The numbers live in assets/catalog/visitors.json; growth.rs applies the luck.

import catalog from "../../assets/catalog/visitors.json";

export type VisitorId = "hare" | "fox" | "stag";

export interface Visitor {
  id: VisitorId;
  name: string;
  /** Focused minutes in one stretch that bring it. */
  afterMinutes: number;
  /** What the rare and epic odds are multiplied by while it stays. */
  luck: number;
  /** Plants its luck covers, and the hours it stays at most. */
  plants: number;
  hours: number;
}

/** A break in focus up to this many minutes long keeps the stretch going. */
export const BREAK_MINUTES: number = catalog.breakMinutes;

/** Weakest first, as in the catalogue. JSON gives the ids as plain strings, so the cast names them. */
export const VISITORS = catalog.visitors as Visitor[];

/** The best visitor a stretch of this many focused minutes has earned. */
export const visitorAt = (minutes: number): Visitor | undefined => VISITORS.filter((v) => minutes >= v.afterMinutes).pop();

/** The visitor the stretch is working toward, or undefined once the last one has come. */
export const nextVisitor = (minutes: number): Visitor | undefined => VISITORS.find((v) => minutes < v.afterMinutes);
