// The one theme: dense shaded glyphs on black. Colour belongs to the garden and the sky.

export const FONT_FAMILY = "JetBrains Mono";

/**
 * Size of one glyph cell in CSS pixels. It is rounded to whole device pixels when drawn, so glyphs stay crisp. Large enough that each glyph can be read
 * as a character, because the owner wants to see what the picture is made of, and shaped as a letter that fills it is: the 6 x 12 cell before this one
 * squeezed every letter to two thirds of its width, and the whole garden looked stretched upward.
 */
export const CELL = { w: 7, h: 10 } as const;

/** Share of the blurred glow layer that is drawn, 0 to 1. A full glow fills the gaps between glyphs and hides them. */
export const GLOW = 0.35;

/** Sky colours. Each disc runs from its rim to its middle. The glow tints are laid over the blurred copy of the frame. */
export const SKY = {
  sun: ["#ff8a1e", "#fff0b0"],
  moon: ["#6f86c8", "#eef3ff"],
  star: "#cfdcff",
  glowDay: "rgba(255, 170, 80, 0.12)",
  glowNight: "rgba(110, 150, 255, 0.12)",
} as const;

// Subject pigments, mixed for the retired paper theme. The garden lifts them to full strength so they glow on black.
export const PIGMENTS: readonly string[] = [
  "#A63A2B", // madder
  "#2F4A8A", // indigo
  "#1F6B52", // viridian
  "#855510", // raw sienna
  "#7A3B73", // plum
  "#1E6478", // petrol
  "#56682A", // moss
  "#A83660", // rose
];

/** Each pigment's name, in the same order: a swatch is named, never shown by colour alone. */
export const PIGMENT_NAMES: readonly string[] = ["Madder", "Indigo", "Viridian", "Raw sienna", "Plum", "Petrol", "Moss", "Rose"];

/** Colour for the subject at this place in the user's order. */
// shortcut: repeats after 8 subjects, replace with a hue walk when subjects get editable colours (P2).
export function subjectColor(order: number): string {
  return PIGMENTS[order % PIGMENTS.length];
}
