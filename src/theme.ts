// Paper: the one theme. Blue-black ink on warm stock.
// Colour is kept for subject branches, plants and animals. Everything else is ink.

export const FONT_FAMILY = "JetBrains Mono";

/** Size of one glyph cell in CSS pixels. */
export const CELL = { w: 9, h: 20 } as const;

// Keep PAPER.day in step with --paper in styles.css.
export const PAPER = {
  day: "#F1EBDC",
  night: "#E8EAE9",
  /** Soft wash at the top of the sheet: warm by day, cool by night. */
  glowDay: "#F7DDA6",
  glowNight: "#C5D0E4",
} as const;

export const INK = {
  strong: "#22283A",
  /** Secondary text. Still 4.5:1 or better on every paper tone. */
  soft: "#565C6B",
  /** Drawn marks that are not text: the ground line, small stars. */
  faint: "#84868B",
} as const;

// Botanical-plate pigments. Each one is 4.5:1 or better on day and night paper,
// because branch labels are set in the subject colour.
const PIGMENTS = [
  "#A63A2B", // madder
  "#2F4A8A", // indigo
  "#1F6B52", // viridian
  "#855510", // raw sienna
  "#7A3B73", // plum
  "#1E6478", // petrol
  "#56682A", // moss
  "#A83660", // rose
];

/** Colour for the subject at this place in the user's order. */
// shortcut: repeats after 8 subjects, replace with a hue walk when subjects get editable colours (P2).
export function subjectColor(order: number): string {
  return PIGMENTS[order % PIGMENTS.length];
}

/** Blend two #RRGGBB colours. t = 0 gives a, t = 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const channel = (i: number): string => {
    const from = parseInt(a.slice(i, i + 2), 16);
    const to = parseInt(b.slice(i, i + 2), 16);
    return Math.round(from + (to - from) * t).toString(16).padStart(2, "0");
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}
