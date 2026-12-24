// check:link: what counts as being on the link a session is locked to (spec 2.15, extension/link.js), and that the extension's files agree with the app's
// (its fixed id, the native host's name, the permissions it asks for). Pure, so it runs in Node with no browser.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { LINK_MAX, onLink, readLink } from "../extension/link.js";

const ok = (name: string): void => console.log(`  ok  ${name}`);
const root = new URL("../", import.meta.url);
const text = (file: string): string => readFileSync(new URL(file, root), "utf8");

// 1. What is pasted.
{
  const reads: [string, string | null][] = [
    ["https://example.com/a", "https://example.com/a"],
    ["  https://example.com/a?b=1#c \n", "https://example.com/a?b=1#c"],
    ["example.com/essay", "https://example.com/essay"],
    ["HTTP://Example.com", "http://example.com/"],
    ["localhost:3000/x", "http://localhost:3000/x"],
    ["https://user:secret@example.com/a", "https://example.com/a"],
    ["https://youtu.be/dQw4w9WgXcQ?si=abc", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
    ["https://vi.example.vn/b\u00e0i-h\u1ecdc", "https://vi.example.vn/b%C3%A0i-h%E1%BB%8Dc"],
    ["", null],
    ["essay", null],
    ["two words.com", null],
    ["https://a.com https://b.com", null],
    ["chrome://settings", null],
    ["file:///home/a.pdf", null],
    ["javascript:alert(1)", null],
    ["mailto:a@example.com", null],
    ["https://", null],
    ["https://example.", null],
    [`https://example.com/${"a".repeat(LINK_MAX)}`, null],
  ];
  for (const [typed, link] of reads) assert.equal(readLink(typed), link, JSON.stringify(typed.slice(0, 60)));
  ok("a pasted link is read as a full address, and anything else is refused");
}

// 2. On the link or off it.
{
  const doc = "https://docs.google.com/document/d/1AbC/edit?tab=t.0";
  const video = "https://www.youtube.com/watch?v=aaa&t=30s";
  const page = "https://www.example.com/ib/math/";
  const note = "1a2b3c4d".repeat(4);
  const same: [string, string][] = [
    [page, "https://www.example.com/ib/math"],
    [page, "http://example.com/ib/math?sort=new#top"],
    [page, "https://example.com/ib/math/questions/12"],
    [doc, "https://docs.google.com/document/d/1AbC/edit?tab=t.7#heading=h.1"],
    [doc, "https://docs.google.com/document/u/1/d/1AbC/preview"],
    ["https://drive.google.com/file/d/9Z/view?usp=sharing", "https://drive.google.com/file/d/9Z/edit"],
    [video, "https://youtube.com/watch?v=aaa&list=PL1"],
    ["https://example.com/", "https://example.com/anything/at/all"],
    ["https://example.com/a?view=1", "https://example.com/a?view=2"],
    ["https://example.com/a?v=1", "https://example.com/a?v=2"],
    ["https://docs.google.com/forms/d/e/1FaI/viewform?usp=header", "https://docs.google.com/forms/d/e/1FaI/formResponse"],
    [`https://www.notion.so/team/Essay-plan-${note}`, `https://www.notion.so/team/Essay-plan-two-${note}?pvs=4`],
    [`https://www.notion.so/${note}`, `https://www.notion.so/Essay-${note}`],
  ];
  for (const [link, at] of same) assert.ok(onLink(at, link, false), `${at} is on ${link}`);
  const off: [string, string][] = [
    [page, "https://www.example.com/ib/mathematics"],
    [page, "https://www.example.com/ib"],
    [page, "https://www.example.com/"],
    [page, "https://shop.example.com/ib/math"],
    [page, "https://example.com.evil.net/ib/math"],
    [page, "https://example.com:8443/ib/math"],
    [doc, "https://docs.google.com/document/d/2XyZ/edit"],
    [doc, "https://docs.google.com/document/u/0/"],
    [doc, "https://accounts.google.com/signin?continue=https://docs.google.com/document/d/1AbC/edit"],
    [video, "https://www.youtube.com/watch?v=bbb"],
    [video, "https://www.youtube.com/watch"],
    [video, "https://www.youtube.com/"],
    ["https://docs.google.com/forms/d/e/1FaI/viewform", "https://docs.google.com/forms/d/e/2XyZ/viewform"],
    [`https://www.notion.so/Essay-${note}`, `https://www.notion.so/Essay-${"0".repeat(32)}`],
    [page, "chrome://newtab/"],
    [page, "about:blank"],
    [page, ""],
  ];
  for (const [link, at] of off) assert.ok(!onLink(at, link, false), `${at} is not on ${link}`);
  ok("the link's page and what is below it count, and nothing else does");
}

// 3. The whole site.
{
  const link = "https://www.example.com/ib/math";
  for (const at of ["https://example.com/", "http://www.example.com/shop", "https://help.example.com/x"]) assert.ok(onLink(at, link, true), at);
  for (const at of ["https://example.org/ib/math", "https://notexample.com/ib/math", "chrome://newtab/"]) assert.ok(!onLink(at, link, true), at);
  assert.ok(!onLink("https://www.youtube.com/watch?v=a", "https://music.youtube.com/", true), "the site over the link's is not part of it");
  ok("with Whole site every page of the site counts, and of the sites under it");
}

// 4. A link is always on itself, whatever it holds.
{
  for (const typed of ["https://docs.google.com/spreadsheets/d/e/2PACX/pubhtml", "https://a.com/?id=", "https://a.com/x?id=1&id=2", "https://a.com//b//", "https://docs.google.com/", "https://drive.google.com/drive/u/0/folders/F1", "https://docs.google.com/forms/d/e/1FaI", "https://www.notion.so/team"]) {
    const link = readLink(typed);
    assert.ok(link !== null && onLink(link, link, false) && onLink(link, link, true), typed);
  }
  ok("a link is on itself");
}

// 5. The extension's files and the app's.
{
  const manifest = JSON.parse(text("extension/manifest.json")) as { key: string; permissions: string[]; background: { service_worker: string }; icons: Record<string, string>; version: string };
  const id = [...createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
  const rust = text("src-tauri/src/linksetup.rs");
  assert.ok(rust.includes(`"${id}"`), `linksetup.rs lets in the extension's own id, ${id}`);
  const name = /HOST_NAME: &str = "([^"]+)"/.exec(rust)?.[1];
  const worker = text("extension/worker.js");
  assert.ok(name && worker.includes(`"${name}"`), "the worker calls the host by the name the app gives it");
  assert.deepEqual([...manifest.permissions].sort(), ["alarms", "nativeMessaging", "tabs", "webNavigation"], "no permission more than it needs: none to read or change a page");
  for (const file of [manifest.background.service_worker, ...Object.values(manifest.icons), "link.js"]) {
    assert.ok(readdirSync(new URL("extension/", root)).includes(file), `${file} is there`);
    assert.ok(rust.includes(`extension/${file}`), `linksetup.rs writes ${file}`);
  }
  assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|chrome\.storage|console\.log/.test(worker + text("extension/link.js")), "it sends nothing anywhere, keeps nothing and logs no address");
  ok(`the extension and the app agree (id ${id})`);
}

console.log("check:link passed");
