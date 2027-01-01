// Writes pkg/rules/vectors/link.json: what extension/link.js reads as a link, and what it counts as on one, for many made-up addresses.
// "^" in a path is left out: the URL standard has it encoded now, and not every engine does so yet (link_tests.blood checks it by hand).
// Run in blood/: node tools/vectors/link.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { onLink, readLink } from "../../../extension/link.js";

const ID = "1a2b3c4d".repeat(4);
const typed = [
  "", " ", "a", "a.b", "a.b.", "A.B/C?D#E", "a.b:80", "a.b:443/x", "a.b:8080", "a.b:", "a.b:x", "a.b:99999", ":80", "/a.b", "?a.b", "#a.b", "a@b.com", "user@a.b/x", "user:pw@a.b/x", "https://user@a.b/x@y", "https://:pw@a.b/",
  "https://a:b@c@a.b/x?u=a@b#c@d", "localhost", "LOCALHOST/x", "localhost?x", "localhost:1", "localhost.", "http://localhost", "https://localhost:443/", "http://a.b:443/", "http://a.b:80/", "127.0.0.1", "127.1", "http://0x7f.1/",
  "1.2.3.4.5", "http://[::1]/", "https://[::ffff:1.2.3.4]/", "https://a.b\\c\\d", "a.b\\c", "https:a.b/x", "https:/a.b", "https:///a.b", "ftp://a.b/", "HTTPS://A.B/../x/./y/%2e%2e/z", "https://a.b/a b", "https://a.b/\u{a0}",
  "\u{feff}https://a.b/x\u{feff}", "\u{85}https://a.b/", "https://a.b/\u{85}", "\u{2003}a.b\u{3000}", "a\u{2028}.b", "https://a.b/?", "https://a.b/#", "https://a.b/?#", "https://a.b/x?a=1&&b", "https://ex\u{e4}mple.de/\u{e4}?\u{e4}#\u{e4}",
  "b\u{fc}cher.example", "https://xn--bcher-kva.example/", "https://\u{1F600}.example/\u{1F600}", "https://a.b/%zz%2", "https://a.b/'\"<>`{}|", "https://a.b/?'\"<>`{}|^", "https://a.b/#'\"<>`{}|^", "https://a_b.c/", "https://a.b%2ec/", "https://a%00.b/",
  "https://youtu.be/abc", "youtu.be/a-_Z9", "https://youtu.be/", "https://youtu.be/a/b", "https://youtu.be/a.b", "http://youtu.be:8080/abc?t=1", "https://u:p@youtu.be/abc", "https://YOUTU.BE/abc#x", "https://www.youtu.be/abc", "data:text/html,a.b", "about:blank",
  "tel:123", "view-source:https://a.b/", "https://a.b/x\ty", "https://a..b/", "https://.a.b/", "https://a.b../", "//a.b/c", "https://www.a.b/", "www.a.b", "a.b/\u{1F600}", `a.b/${"x".repeat(3996)}`, `a.b/${"x".repeat(3997)}`,
  `a.b/${"\u{1F600}".repeat(1998)}`, `a.b/${"\u{1F600}".repeat(1999)}`, "file:///c:/a.b", "blob:https://a.b/x", "javascript:a.b", "c:/a.b", "c:80/a.b",
];

const addresses = [
  "https://a.com", "http://www.a.com/", "https://a.com:443/b", "https://a.com:444/b", "http://a.com:444/b", "https://www.a.com:444/b/", "https://www.www.a.com/b", "https://a.com//", "https://a.com//b", "https://a.com/b//", "https://a.com/b//c", "https://a.com/B",
  "https://a.com/b?id=1", "https://a.com/b?id=1&id=2", "https://a.com/b?id=2&id=1", "https://a.com/b?id", "https://a.com/b?id=", "https://a.com/b?ID=1", "https://a.com/b?i%64=1", "https://a.com/b?id=%31", "https://a.com/b?id=+a", "https://a.com/b?id=%20a",
  "https://a.com/b?id=%ff", "https://a.com/b?id=%fe", "https://a.com/b?id=%EF%BF%BD", "https://a.com/b?id=%zz", "https://a.com/b?id=%25zz", "https://a.com/b?id=%E1%80", "https://a.com/b?&&page_id=3&docid=4", "https://a.com/b?page_id=3", "https://a.com/b?docid=4",
  "https://a.com/b?docid=a=b", "https://a.com/b?docid=a%3Db", "https://a.com/b?=1", "https://a.com/b?v=1", "https://x.a.com/b", "https://xa.com/b", "https://a.com.b/", "https://a.com/b%2Fc", "https://a.com/b/c", "https://a.com/%62", "ftp://a.com/b", "nothing",
  "https://youtube.com/watch?v=a", "https://m.youtube.com/watch?v=a", "https://www.youtube.com/watch?v=b&id=1", "https://www.youtube.com/watch", "https://www.youtube-nocookie.com/watch?v=a", "https://notyoutube.com/watch?v=a", "https://notyoutube.com/watch?v=b",
  "https://docs.google.com", "https://docs.google.com/document/d/X", "https://docs.google.com/document/d/X/", "https://docs.google.com/document/d/X/edit", "https://docs.google.com/document/u/0/d/X/edit", "https://docs.google.com/u/12/document/d/X", "https://docs.google.com/u/1x/document/d/X",
  "https://docs.google.com/document/u/1/u/2/d/X", "https://docs.google.com/document/u//d/X/edit", "https://docs.google.com/document/d/Y/edit", "https://docs.google.com/Document/d/X/edit", "https://docs.google.com/document/d/e/X/pub", "https://docs.google.com/document/d/e/Y/pub",
  "https://docs.google.com/document/d/e", "https://docs.google.com/document/d/", "https://docs.google.com/document/d//edit", "https://docs.google.com/document/d/eX/edit", "https://docs.google.com/file/d/e/X/Y", "https://docs.google.com/file/d/e/Z", "https://docs.google.com/forms/d/e/F/viewform",
  "https://docs.google.com/forms/d/e/F", "https://docs.google.com/forms/d/e/F/a/b", "https://docs.google.com/forms/d/e//a", "https://docs.google.com/forms/d/F/edit", "https://drive.google.com/file/d/X/view", "https://drive.google.com/file/d/X", "https://drive.google.com/open?id=X",
  "https://drive.google.com/open?id=Y", "https://www.docs.google.com/document/d/X/edit", "https://www.docs.google.com/document/d/X", "https://sheets.google.com/spreadsheets/d/S/edit#gid=1", "https://sheets.google.com/spreadsheets/d/S/htmlview",
  `https://notion.so/T-${ID}`, `https://www.notion.so/a/b-${ID}?pvs=4`, `https://notion.so/${ID}/`, `https://notion.so/${ID.toUpperCase()}`, `https://notion.so/T-${ID}x`, `https://notion.so/x${ID}`, `https://notion.so/${ID}/sub`, `https://me.notion.site/T-${ID}`,
  `https://me.notion.site/U-${ID}`, `https://app.notion.com/U-${ID}`, `https://notion.com/U-${ID}`, `https://notnotion.so/T-${ID}`, `https://notnotion.so/U-${ID}`, "https://notion.so/short",
];

// For each link, the places in the list of the addresses that are on it, and with the whole site.
const on = addresses.map((link) => [false, true].map((whole) => addresses.flatMap((at, i) => (onLink(at, link, whole) ? [i] : []))));
const folder = new URL("../../pkg/rules/vectors/", import.meta.url);
mkdirSync(folder, { recursive: true });
const out = JSON.stringify({ typed: typed.map((text) => ({ text, link: readLink(text) })), addresses, on });
writeFileSync(new URL("link.json", folder), `${out}\n`);
console.log(`${typed.length} typed, ${addresses.length} addresses, ${out.length} bytes`);
