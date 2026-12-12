// Sprite, colour-mask and banner rules. Pure: no Vite imports, so both the loader
// (sprites.ts) and scripts/check-sprites.ts (plain Node) run the same checks.

/** g leaf, s stem, p petal, y centre, . inherit */
export const MASK_KEYS = "gspy.";
export const BANNER_MAX_WIDTH = 60;

export type Palettes = Record<string, Record<string, string>>;
export interface RuleError {
  file: "sprite" | "mask";
  /** 1-based */
  line: number;
  message: string;
}

// Single-width only: ASCII, U+00A0 (opaque blank), box drawing + blocks (U+2500-259F), a few named shapes.
// Keep in sync with ALLOWED in scripts/gen-banners.py.
const SHAPES = [0x25cf, 0x25cb, 0x25c6, 0x25c7, 0x2605, 0x2606]; // ● ○ ◆ ◇ ★ ☆

export function isAllowedChar(cp: number): boolean {
  return (cp >= 0x20 && cp <= 0x7e) || cp === 0xa0 || (cp >= 0x2500 && cp <= 0x259f) || SHAPES.includes(cp);
}

const hex = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;

/** One code point per cell. Only CRLF is normalised; a stray CR is reported as a bad character. */
export function splitRows(text: string): string[][] {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => Array.from(line));
}

function checkRows(
  rows: string[][],
  file: RuleError["file"],
  errors: RuleError[],
  badChar: (ch: string) => string | null,
  maxWidth = Infinity,
): void {
  const w = rows[0].length;
  if (w === 0) {
    errors.push({ file, line: 1, message: "empty (first line has no characters)" });
    return;
  }
  rows.forEach((row, i) => {
    if (row.length !== w) errors.push({ file, line: i + 1, message: `width ${row.length}, expected ${w}` });
    if (row.length > maxWidth) errors.push({ file, line: i + 1, message: `wider than ${maxWidth} (${row.length})` });
    for (const ch of row) {
      const message = badChar(ch);
      if (message) errors.push({ file, line: i + 1, message });
    }
  });
}

const badArtChar = (ch: string) => {
  const cp = ch.codePointAt(0) as number; // ch is never empty: it comes from Array.from
  return isAllowedChar(cp) ? null : `disallowed character ${hex(cp)}`;
};

export function validateBanner(text: string): RuleError[] {
  const errors: RuleError[] = [];
  checkRows(splitRows(text), "sprite", errors, badArtChar, BANNER_MAX_WIDTH);
  return errors;
}

/** `id` is the path under assets/sprites without extension; `palettes[id]` is that sprite's own palette. */
export function validateSprite(id: string, spriteText: string, maskText: string, palettes: Palettes): RuleError[] {
  const errors: RuleError[] = [];
  const rows = splitRows(spriteText);
  const keys = splitRows(maskText);
  const palette = palettes[id] ?? {};
  checkRows(rows, "sprite", errors, badArtChar);
  checkRows(keys, "mask", errors, (ch) => {
    if (ch === " ") return "space in colour mask (use '.' to inherit)";
    if (!MASK_KEYS.includes(ch)) return `unknown mask key '${ch}'`;
    if (ch !== "." && !palette[ch]) return `palette '${id}' has no '${ch}'`;
    return null;
  });
  if (keys.length !== rows.length) {
    errors.push({ file: "mask", line: 1, message: `${keys.length} lines, sprite has ${rows.length}` });
  } else {
    keys.forEach((row, i) => {
      if (row.length !== rows[i].length) {
        errors.push({ file: "mask", line: i + 1, message: `width ${row.length}, sprite line is ${rows[i].length}` });
      }
    });
  }
  return errors;
}
