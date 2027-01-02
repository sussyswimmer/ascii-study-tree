// Writes pkg/scene/vectors/picture-plots.json: sums over the meshes of thousands of plots at their three details, forty plots to a row, so that every kind of
// thing that grows on the land is held and not only a sample of plots.
// Usage: node tools/vectors/picture_plots.ts
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(name, context, next) {
    try {
      return next(name, context);
    } catch (e) {
      if (name.startsWith(".")) return next(`${name}.ts`, context);
      throw e;
    }
  },
});
// biome-ignore lint/suspicious/noExplicitAny: read for its numbers alone.
type Any = any;
const { buildMesh, PALETTE, TONES }: Any = await import("../../../src/render/garden.ts");
const { plotAt }: Any = await import("../../../src/world/world.ts");
const { hash32 }: Any = await import("../../../src/world/world.ts");

buildMesh([{ kind: "island" }, { kind: "flowers" }, { kind: "specks" }]);
const rows: number[][] = [];
for (const seed of [1, 7, 99, 123456]) {
  for (let from = 1; from < 681; from += 40) {
    for (const detail of [0, 1, 2]) {
      const sum = [0, 0, 0, 0, 0, 0, 0];
      for (let i = from; i < from + 40; i++) {
        const m = buildMesh([{ kind: "plot", plot: plotAt(seed, i), detail, world: seed }], hash32(seed, i));
        sum[0] += m.verts;
        sum[1] += m.tris;
        for (let k = 0; k < m.pos.length; k++) sum[2] += m.pos[k] * ((k % 3) + 1);
        for (let k = 0; k < m.nrm.length; k++) sum[3] += m.nrm[k] * ((k % 3) + 1);
        for (let v = 0; v < m.verts; v++) sum[4] += m.tone[v] + 3 * m.birth[v] + 5 * m.span[v] + 7 * m.ao[v] + 11 * m.sway[v] + 13 * m.kind[v] + m.gust[v] / 64;
        for (let t = 0; t < m.tris; t++) { const at = m.ramp[t] * TONES * 3; sum[5] += PALETTE[at] + 2 * PALETTE[at + 1] + 3 * PALETTE[at + (TONES - 1) * 3 + 2]; }
        for (let d = 0; d < m.dots.length; d++) sum[6] += m.dots[d] % 97;
      }
      rows.push([seed, from, detail, ...sum.map((v) => Math.round(v * 100) / 100)]);
    }
  }
}
const text = JSON.stringify(rows);
writeFileSync("pkg/scene/vectors/picture-plots.json", `${text}\n`);
console.log(rows.length, "rows,", text.length, "bytes,", rows.reduce((n, r) => n + r[3], 0), "vertices");
