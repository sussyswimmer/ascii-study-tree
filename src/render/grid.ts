// The cell grid. Layers hold what each part of the scene wants to show;
// composite() flattens them bottom-up and reports only the cells that changed.

export const LAYERS = ["sky", "ground", "tree", "plants", "animals", "labels", "overlay"] as const;
export type Layer = (typeof LAYERS)[number];

export interface Cell {
  ch: string;
  fg: string;
  /** null means the paper shows through. */
  bg: string | null;
}

export class Grid {
  private readonly layers: Record<Layer, (Cell | undefined)[]>;
  /** What is on screen after the last composite(). */
  readonly front: (Cell | undefined)[];

  constructor(
    readonly cols: number,
    readonly rows: number,
  ) {
    const empty = (): (Cell | undefined)[] => new Array<Cell | undefined>(cols * rows).fill(undefined);
    this.front = empty();
    this.layers = Object.fromEntries(LAYERS.map((name) => [name, empty()])) as Record<Layer, (Cell | undefined)[]>;
  }

  private index(x: number, y: number): number {
    return x >= 0 && y >= 0 && x < this.cols && y < this.rows ? y * this.cols + x : -1;
  }

  /** Writes outside the grid are dropped, so callers can draw past an edge. */
  put(layer: Layer, x: number, y: number, ch: string, fg: string, bg: string | null = null): void {
    const i = this.index(x, y);
    if (i >= 0) this.layers[layer][i] = { ch, fg, bg };
  }

  get(layer: Layer, x: number, y: number): Cell | undefined {
    return this.layers[layer][this.index(x, y)];
  }

  text(layer: Layer, x: number, y: number, text: string, fg: string): void {
    Array.from(text).forEach((ch, i) => this.put(layer, x + i, y, ch, fg));
  }

  /** Empties every layer. The screen is untouched until the next composite(). */
  clear(): void {
    for (const name of LAYERS) this.layers[name].fill(undefined);
  }

  /** Forgets what is on screen, so the next composite() reports every filled cell. */
  invalidate(): void {
    this.front.fill(undefined);
  }

  /** Flattens the layers and returns the indices of cells that differ from the screen. */
  composite(): number[] {
    const dirty: number[] = [];
    for (let i = 0; i < this.front.length; i++) {
      // The top-most cell gives the glyph; the top-most background at or below it shows behind.
      let top: Cell | undefined;
      let bg: string | null = null;
      for (let l = LAYERS.length - 1; l >= 0 && bg === null; l--) {
        const cell = this.layers[LAYERS[l]][i];
        if (!cell) continue;
        top ??= cell;
        bg = cell.bg;
      }
      const prev = this.front[i];
      if (prev?.ch === top?.ch && prev?.fg === top?.fg && (prev?.bg ?? null) === bg) continue;
      this.front[i] = top && { ch: top.ch, fg: top.fg, bg };
      dirty.push(i);
    }
    return dirty;
  }
}
