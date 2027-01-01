// Writes pkg/scene/vectors/ramp.json: what the original raster measures of FreeType's masks (pkg/scene/vectors/font.json) and the ramp it picks from them.
// Usage: python3 tools/vectors/font.py && node tools/vectors/ramp.ts
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { inflateSync } from "node:zlib";

const real = new URL("../../../src/render/ramp.ts", import.meta.url).href;
const spy = `import * as r from ${JSON.stringify(real)}; export const { GLYPHS, LEVELS } = r;
export const pickRamp = (ink, even) => { globalThis.measured = { ink, even }; return r.pickRamp(ink, even); };`;
registerHooks({
  resolve(specifier, context, next) {
    // The raster hears of the glyphs through a module that notes what it measured.
    if (specifier === "./ramp" && context.parentURL?.endsWith("/raster.ts")) return { url: `data:text/javascript,${encodeURIComponent(spy)}`, shortCircuit: true };
    // The garden's sources import one another without an extension, as Vite allows and Node does not.
    return next(/^\..*\/[a-z-]+$/.test(specifier) ? `${specifier}.ts` : specifier, context);
  },
});

interface Cell {
  w: number;
  h: number;
  masks: string;
}
const font = JSON.parse(readFileSync("pkg/scene/vectors/font.json", "utf8")) as { cps: number[]; cells: Cell[] };
const places = Array.from({ length: 94 }, (_, i) => font.cps.indexOf(33 + i));

// A canvas that answers with the masks, each glyph in its own cell, side by side.
let sheet = new Uint8ClampedArray(0);
const pen = new Proxy({} as Record<string, unknown>, {
  get: (_, key) => (key === "measureText" ? () => ({ width: 1, actualBoundingBoxAscent: 1 }) : key === "getImageData" ? () => ({ data: sheet }) : () => undefined),
  set: () => true,
});
Object.assign(globalThis, {
  document: { createElement: () => ({ getContext: () => pen }) },
  ImageData: class {
    data: Uint8ClampedArray;
    constructor(w: number, h: number) {
      this.data = new Uint8ClampedArray(w * h * 4);
    }
  },
});

const { Raster } = await import("../../../src/render/raster.ts");
const cells = font.cells.map(({ w, h, masks }) => {
  const all = inflateSync(Buffer.from(masks, "base64"));
  sheet = new Uint8ClampedArray(94 * w * h * 4);
  places.forEach((place, g) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sheet[(y * w * 94 + g * w + x) * 4 + 3] = all[(place * h + y) * w + x];
  });
  const raster = new Raster();
  raster.resize(10 * w, 10 * h, w, h, "font");
  const { ink, even } = (globalThis as unknown as { measured: { ink: number[]; even: number[] } }).measured;
  return { w, h, glyphs: (raster as unknown as { glyphs: string }).glyphs, ink: [...ink], even: [...even] };
});
writeFileSync("pkg/scene/vectors/ramp.json", JSON.stringify({ cells }));
for (const c of cells) console.log(c.w, c.h, c.glyphs);
