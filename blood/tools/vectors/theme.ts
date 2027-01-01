// Writes pkg/scene/vectors/theme.json: the original theme's cell, glow, sky colours, pigments and each subject's colour.
// Run in blood/: node tools/vectors/theme.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { CELL, FONT_FAMILY, GLOW, PIGMENT_NAMES, PIGMENTS, SKY, subjectColor } from "../../../src/theme.ts";

const tint = (css: string): number[] => css.slice(5, -1).split(",").map(Number);
const theme = {
  font: FONT_FAMILY,
  cell: [CELL.w, CELL.h],
  glow: GLOW,
  sky: [...SKY.sun, ...SKY.moon, SKY.star],
  glowDay: tint(SKY.glowDay),
  glowNight: tint(SKY.glowNight),
  pigments: PIGMENTS,
  names: PIGMENT_NAMES,
  subjects: Array.from({ length: 30 }, (_, i) => subjectColor(i)),
};
const dir = new URL("../../pkg/scene/vectors/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("theme.json", dir), JSON.stringify(theme));
