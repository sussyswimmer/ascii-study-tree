// Writes app/vectors/theme.json: a subject's colour as the shell shows it and the ink that reads on it, for the pigments and for colours at the edges.
// Run in blood/: node tools/vectors/app_theme.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { PIGMENTS } from "../../../src/theme.ts";
import { BADGE_INKS, BADGE_LEAST, badgeContrast, badgeInk, contrast, GROUND, uiColor } from "../../../src/ui/shell-rules.ts";

const edges = ["#000000", "#ffffff", "#0e0d0b", "#00003c", "#0000ff", "#101010", "#7f7f7f", "#808080", "#ff0000", "#00ff00", "#123456", "#fedcba", "#3a2a1a", "#AbCdEf"];
const bad = ["", "#12345", "#1234567", "123456", "#12345g", "red", "#ffff"];
// A spread over the whole cube, so every step of the paling and each of the three inks is met.
const spread: string[] = [];
for (let i = 0; i < 160; i++) {
  const n = (Math.imul(i + 1, 2654435761) >>> 8) & 0xffffff;
  spread.push(`#${n.toString(16).padStart(6, "0")}`);
}
const colors = [...PIGMENTS, ...edges, ...spread, ...bad].map((hex) => {
  const rgb = uiColor(hex).slice(4, -1).split(" ").map(Number);
  return { hex, rgb, ink: badgeInk(hex), contrast: badgeContrast(hex, badgeInk(hex)) };
});
const inks = ["#ece5d6", "#beb6a6", "#a49c8d", "#57524a", "#7a7366", "#e39a63", "#3f3a32"].map((ink) => ({ ink, on: contrast(ink, GROUND) }));
const out = { ground: GROUND, least: BADGE_LEAST, badgeInks: BADGE_INKS, colors, inks };
const dir = new URL("../../app/vectors/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("theme.json", dir), JSON.stringify(out));
