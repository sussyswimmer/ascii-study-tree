// Writes pkg/scene/vectors/sky.json: every lit cell of the original sky over hours, windows and cells of several sizes.
// Run in blood/: node tools/vectors/sky.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

// The garden's sources import one another without an extension, as Vite allows and Node does not.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      return next(`${specifier}.ts`, context);
    }
  },
});
const { buildSky, isNight } = await import("../../../src/render/sky.ts");

const cases = [];
const add = (hour: number, cols: number, rows: number, cw: number, ch: number, size: number): void => {
  const sky = buildSky(hour, cols, rows, cw, ch, size);
  const cells: number[] = [];
  sky.level.forEach((level, i) => {
    if (level > 0 || sky.rgb[i] > 0) cells.push(i, level, sky.rgb[i]);
  });
  cases.push({ hour, cols, rows, cw, ch, size, cells });
};
for (const hour of [0, 3.25, 5.999, 6, 9.5, 12, 15.75, 17.999, 18, 21, 23.9]) add(hour, 157, 72, 7, 10, 720);
add(12, 183, 60, 14, 20, 1200);
add(0, 183, 60, 14, 20, 1200);
add(-2, 80, 40, 7, 10, 400);
add(30.5, 80, 40, 7, 10, 400);
add(-31, 60, 30, 9, 13, 300);
add(12, 20, 60, 7, 10, 900);
add(1, 1, 1, 7, 10, 100);
add(13, 0, 40, 7, 10, 400);
add(13, 90, 0, 7, 10, 400);
add(7, 100, 50, 7, 10, 0);

const hours = [-1, 0, 5.99, 6, 12, 17.99, 18, 23, 24, 30];
const dir = new URL("../../pkg/scene/vectors/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("sky.json", dir), JSON.stringify({ hours, night: hours.map(isNight), cases }));
