// Where branch labels go on the glyph grid (spec 2.2). Pure layout: places come in as cells, places go out as cells.

/** A label that wants a place: the cell its middle should sit on (fractions allowed), how many cells wide its text is, and how much it matters when two collide. */
export interface Want {
  id: number;
  col: number;
  row: number;
  cells: number;
  weight: number;
}

export interface Placed {
  id: number;
  /** First cell of the text. Its plate takes one cell more on each side. */
  col: number;
  row: number;
  cells: number;
}

/** The exact place a label last settled on, and the cell it was snapped to. */
export interface Held {
  col: number;
  row: number;
  atCol: number;
  atRow: number;
}

/** A label keeps its cell until its true place has moved this far, in cells. Without it the camera's idle drift makes labels jitter from cell to cell. */
const HOLD = 0.75;
/** A label this many cells outside the grid is gone, not pinned to the edge: zoomed in on the flowers, the boughs overhead have no label to show. */
const OFF = 4;
/** Rows a label may step aside, nearest first, when its own is taken. */
const STEPS = [0, -1, 1, -2, 2, -3, 3];

/**
 * Places every label that fits: on the grid, one cell clear of the edges, and off each other's plates.
 * The heaviest label is placed first, so a crowded tree keeps the labels of its most studied subjects.
 * `held` carries each label's last place from frame to frame and is updated here.
 */
export function layout(wants: readonly Want[], cols: number, rows: number, held: Map<number, Held>): Placed[] {
  const placed: Placed[] = [];
  const seen = new Set<number>();
  for (const w of [...wants].sort((a, b) => b.weight - a.weight || a.id - b.id)) {
    if (w.cells + 2 > cols || rows < 3) continue;
    if (w.col < -OFF || w.col > cols + OFF || w.row < -OFF || w.row > rows + OFF) continue;
    const last = held.get(w.id);
    const keep = last !== undefined && Math.abs(last.atCol - w.col) < HOLD && Math.abs(last.atRow - w.row) < HOLD;
    const at = keep ? last : { col: Math.round(w.col - w.cells / 2), row: Math.round(w.row), atCol: w.col, atRow: w.row };
    held.set(w.id, at);
    seen.add(w.id);
    const col = Math.min(cols - w.cells - 1, Math.max(1, at.col));
    for (const step of STEPS) {
      const row = Math.min(rows - 2, Math.max(1, at.row)) + step;
      if (row < 1 || row > rows - 2) continue;
      // Plates may not touch: each needs its own cell of margin.
      if (placed.some((p) => p.row === row && col - 1 <= p.col + p.cells && p.col - 1 <= col + w.cells)) continue;
      placed.push({ id: w.id, col, row, cells: w.cells });
      break;
    }
  }
  for (const id of held.keys()) if (!seen.has(id)) held.delete(id);
  return placed;
}

/**
 * The label under a cell, if any. A label's plate and the rows just above and below it count, so the target is not one thin row.
 * A label's own row comes first: where two labels are stacked, pointing at one's text never opens the other.
 */
export function labelAt(placed: readonly Placed[], col: number, row: number): number | undefined {
  const across = (p: Placed): boolean => col >= p.col - 1 && col <= p.col + p.cells;
  return (placed.find((p) => p.row === row && across(p)) ?? placed.find((p) => Math.abs(row - p.row) === 1 && across(p)))?.id;
}

/** Focused time as a label shows it: minutes under an hour, tenths of an hour under ten, whole hours after. */
export function hoursText(minutes: number): string {
  const m = minutes > 0 ? minutes : 0;
  if (m < 60) return `${Math.floor(m)}m`;
  if (m < 600) return `${(Math.floor(m / 6) / 10).toFixed(1)}h`;
  return `${Math.floor(m / 60)}h`;
}
