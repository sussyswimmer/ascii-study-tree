// Writes pkg/rules/shell_fold_table.blood, the compatibility forms rules.shell_fold makes plain, as this Node's own NFKC gives them. Canonical
// joining (NFC) is the standard library's. Also the characters whose capitals are more than one character, which the library does one to one.
// Run from blood/: node tools/vectors/shell_fold.ts
import { writeFileSync } from "node:fs";

const esc = (s: string): string => [...s].map((c) => `\\u{${c.codePointAt(0)!.toString(16)}}`).join("");
const chr = (c: number): string => String.fromCharCode(c);

// Compatibility forms in the ranges a name can plausibly hold. Fullwidth ASCII is worked out by rule.
const ranges = [[0xa0, 0x24f], [0x2b0, 0x2ff], [0x340, 0x387], [0x1e00, 0x1fff], [0x2000, 0x24ff], [0x3000, 0x30ff], [0x3200, 0x33ff], [0xfb00, 0xfb4f], [0xff5f, 0xffef]];
const compat: string[] = [];
for (const [a, b] of ranges) {
  for (let c = a; c <= b; c++) {
    const s = chr(c);
    const k = s.normalize("NFKC");
    if (k !== s) compat.push(s + k);
  }
}

const capitals: string[] = [];
for (let c = 0; c <= 0xffff; c++) {
  if (c >= 0xd800 && c <= 0xdfff) continue;
  const u = chr(c).toUpperCase();
  if ([...u].length > 1) capitals.push(chr(c) + u);
}

const out = `/// Made by tools/vectors/shell_fold.ts: do not edit by hand.
namespace rules.shell_fold

/// The first and last characters that have a compatibility entry below, range by range.
pub const RANGES: [u32; ${ranges.length * 2}] = [${ranges.flat().map((n) => `0x${n.toString(16)}`).join(", ")}]
/// Entries apart by U+0001, each a character and then what it stands for.
pub const COMPAT: str = "${compat.map(esc).join("\\u{1}")}"
/// The same shape: each a character and then its capitals.
pub const CAPITALS: str = "${capitals.map(esc).join("\\u{1}")}"
`;
writeFileSync(new URL("../../pkg/rules/shell_fold_table.blood", import.meta.url), out);
console.log(compat.length, "compat", capitals.length, "capitals", out.length, "bytes");
