// Writes pkg/rules/vectors/link_ui.json: what is said of a link typed at the composer and of a locked session.
// Run in blood/: node tools/vectors/link_ui.ts
import { mkdirSync, writeFileSync } from "node:fs";
import * as k from "../../../src/ui/link-rules.ts";

const texts = [
  "", "   ", "essay plan", "no", "localhost", "localhost:3000/x", "example.com", "example.com/a", "example.com/", "https://www.example.com/a", "www.example.com", "http://example.com",
  "docs.google.com/document/d/abc/edit?tab=t.0", "https://user:pw@example.com:8443/", "example.com:8443/a/b", "youtube.com/watch?v=abc", "youtu.be/abc123", "youtube.com", "youtube.com/?v=x",
  "docs.google.com", "notion.so", "https://example.com/?q=1", "https://example.com/#part", "https://example.com/?id=3", "mailto:a@b.com", "ftp://example.com", "EXAMPLE.COM/Essay",
  "example.com.", "sub.WWW.example.com", "drive.google.com/drive/u/1/", "192.168.0.1", "a b.com", "https://www.www.example.org",
];
const keys = ["Cmd+Opt+Shift+U", "Ctrl+Alt+Shift+U", ""];
const before = texts.map((t) => ({
  text: t, site: k.siteOf(t), front: k.isFront(t), button: k.linkButton(t), notes: [k.linkNote(t, false, keys[0]), k.linkNote(t, true, keys[1]), k.linkNote(t, false, "")],
}));
const states: Record<string, unknown>[] = [];
for (const phase of ["off", "waiting", "on", "unlocked"]) for (const stuck of [false, true]) for (const lost of [false, true]) for (const returns of [0, 1, 3]) for (const key of keys) {
  states.push({ phase, stuck, lost, returns, keys: key });
}
const lines = states.map((s) => {
  const state = { browser: "Google Chrome", away: false, ...s } as never;
  const l = k.linkLine(state);
  return { ...s, said: [l.text, l.short, l.button ? `${l.button.text}/${l.button.short}/${l.button.action}` : "-", l.tone, k.linkSaid(state), String(k.isLocked(state)), k.overlayKeys(s.keys as string)].join("|") };
});
const words = [
  k.STOP_MARK, k.STOP_FOCUS, k.LINK_LABEL, k.LINK_FIELD, k.WHOLE_LABEL, k.NOT_A_LINK, k.REMOVE_LINK, k.NOT_LOCKED, k.SET_UP.why, k.SET_UP.button, ...k.SET_UP.steps, k.SET_UP.waits,
  k.readySaid("Brave"), k.BACK_TO_LINK, k.OVERLAY_RULE,
];

mkdirSync("pkg/rules/vectors", { recursive: true });
const json = JSON.stringify({ keys, before, lines, words });
writeFileSync("pkg/rules/vectors/link_ui.json", json);
console.log(json.length, lines.length);
