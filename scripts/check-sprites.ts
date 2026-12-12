// Validates ASCII art under assets/sprites and assets/banners. Usage: node scripts/check-sprites.ts [root]
// Rules live in src/render/sprite-rules.ts, shared with the runtime loader.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import process from "node:process";
import { validateBanner, validateSprite, type Palettes, type RuleError } from "../src/render/sprite-rules.ts";

const root = resolve(process.argv[2] ?? ".");
const rel = (p: string) => relative(root, p).replaceAll("\\", "/");
const fails: string[] = [];
const fail = (p: string, line: number, msg: string) => fails.push(`${rel(p)}:${line}: ${msg}`);
const report = (spritePath: string, maskPath: string, errors: RuleError[]) =>
  errors.forEach((e) => fail(e.file === "mask" ? maskPath : spritePath, e.line, e.message));

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const palPath = join(root, "assets/catalog/palettes.json");
let palettes: Palettes = {};
if (existsSync(palPath)) palettes = JSON.parse(readFileSync(palPath, "utf8")) as Palettes;
else fail(palPath, 1, "missing palettes.json");

const spriteDir = join(root, "assets/sprites");
const all = [...walk(spriteDir), ...walk(join(root, "assets/banners"))];
// The loader's glob is case-sensitive "*.txt", so any other name would be silently ignored at runtime. Dotfiles are skipped.
const files = all.filter((p) => !p.split(/[\\/]/).at(-1)!.startsWith("."));
for (const p of files) if (!p.endsWith(".txt")) fail(p, 1, "unexpected file (only lowercase .txt allowed)");
const texts = files.filter((p) => p.endsWith(".txt"));
if (texts.length === 0) fail(spriteDir, 1, "no sprite or banner files found under assets/sprites or assets/banners");

for (const p of texts) {
  if (rel(p).startsWith("assets/banners/")) {
    report(p, p, validateBanner(readFileSync(p, "utf8")));
  } else if (p.endsWith(".color.txt")) {
    if (!existsSync(p.replace(/\.color\.txt$/, ".txt"))) fail(p, 1, "mask without sprite");
  } else {
    const mp = p.replace(/\.txt$/, ".color.txt");
    if (!existsSync(mp)) fail(p, 1, "missing sibling .color.txt");
    else {
      const id = relative(spriteDir, p).replaceAll("\\", "/").replace(/\.txt$/, ""); // same id the loader derives
      report(p, mp, validateSprite(id, readFileSync(p, "utf8"), readFileSync(mp, "utf8"), palettes));
    }
  }
}

if (fails.length) {
  console.error(fails.join("\n"));
  process.exit(1);
}
console.log(`check:sprites OK (${texts.length} files)`);
