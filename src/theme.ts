// The one theme: dense shaded glyphs on black. Colour belongs to the garden and the sky.

export const FONT_FAMILY = "JetBrains Mono";

/** Size of one glyph cell in CSS pixels. It is rounded to whole device pixels when drawn, so glyphs stay crisp. */
export const CELL = { w: 3, h: 6 } as const;

/** Sky colours. Each disc runs from its rim to its middle. The glow tints are laid over the blurred copy of the frame. */
export const SKY = {
  sun: ["#ff8a1e", "#fff0b0"],
  moon: ["#6f86c8", "#eef3ff"],
  star: "#cfdcff",
  glowDay: "rgba(255, 170, 80, 0.12)",
  glowNight: "rgba(110, 150, 255, 0.12)",
} as const;

// Subject pigments, mixed for the retired paper theme. The garden lifts them to full strength so they glow on black.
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
