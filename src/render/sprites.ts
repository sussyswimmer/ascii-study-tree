/// <reference types="vite/client" />
// Sprite loader. Art is plain text in assets/sprites; each file has a colour mask
// beside it (<name>.color.txt) with one palette key per cell.

import palettes from "../../assets/catalog/palettes.json";
import type { Grid, Layer } from "./grid";
import { splitRows, validateSprite, type Palettes } from "./sprite-rules.ts";

const OPAQUE_BLANK = String.fromCharCode(0xa0); // U+00A0: a blank that hides what is under it

export interface Sprite {
  w: number;
  h: number;
  /** One glyph per cell. A space is transparent. */
  rows: string[][];
  /** Resolved colour per cell. null inherits the colour given to stamp(). */
  fg: (string | null)[][];
}

const PALETTES: Palettes = palettes;

const files = import.meta.glob<string>("../../assets/sprites/**/*.txt", {
  query: "?raw",
  import: "default",
  eager: true,
});

export function parseSprite(id: string, art: string, mask: string, all: Palettes): Sprite {
  const [first] = validateSprite(id, art, mask, all);
  if (first) throw new Error(`sprite ${id} (${first.file} line ${first.line}): ${first.message}`);
  const rows = splitRows(art);
  const palette = all[id] ?? {};
  const fg = splitRows(mask).map((row) => row.map((key) => (key === "." ? null : palette[key])));
  return { w: rows[0].length, h: rows.length, rows, fg };
}

/** Every sprite under assets/sprites, keyed by path without extension, e.g. "plants/daisy". */
export const SPRITES: Record<string, Sprite> = {};
for (const [path, art] of Object.entries(files)) {
  if (path.endsWith(".color.txt")) continue;
  const id = path.slice(path.indexOf("/sprites/") + "/sprites/".length, -".txt".length);
  const mask = files[path.replace(/\.txt$/, ".color.txt")];
  if (mask === undefined) throw new Error(`sprite ${id}: no colour mask file`);
  SPRITES[id] = parseSprite(id, art, mask, PALETTES);
}

/** Draws a sprite with its top-left corner at x, y. */
export function stamp(grid: Grid, layer: Layer, sprite: Sprite, x: number, y: number, inherit: string): void {
  sprite.rows.forEach((row, dy) =>
    row.forEach((ch, dx) => {
      if (ch === " ") return;
      grid.put(layer, x + dx, y + dy, ch === OPAQUE_BLANK ? " " : ch, sprite.fg[dy][dx] ?? inherit);
    }),
  );
}
