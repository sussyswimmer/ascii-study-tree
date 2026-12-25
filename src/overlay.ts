/**
 * The lock-in overlay's page (CLAUDE.md 2.7 "Lock-in", src-tauri/src/lockin.rs). Rust opens one window per appearance over the blocked app, unfocused,
 * and destroys it when the appearance ends. This page reads the appearance on load (`lockin_state`, since the show event went out before it listened),
 * follows `tilth://lockin` after that, and answers with `lockin_respond`. Once its words are on the screen it says so (`lockin_drawn`), and a Mac
 * brings the window into sight then.
 *
 * A session locked to a link (2.16, src-tauri/src/linklock.rs) puts it over the app the user went to instead: then there is no blocklist rule to name
 * and no five minutes to allow, but the way back to the link, the keys that unlock it, and "Stop focus" in the corner.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LinkState, LockinEvent } from "./state/types.ts";
import banner from "../assets/banners/tilth.txt?raw";
import { BACK_TO_LINK, OVERLAY_RULE, overlayKeys } from "./ui/link-rules.ts";
import { macPage } from "./ui/webkit.ts";

const LOCKIN_EVENT = "tilth://lockin";
const LINK_EVENT = "tilth://link";

// A Mac's web view: its own text smoothing, and focus for a clicked button (ui/webkit.ts). Nothing happens elsewhere.
macPage();

/** "1:12" for 72 minutes, "0:05" for 5; seconds round up, so a goal with any time left never reads 0:00. */
export function goalLeftText(goalLeftS: number): string {
  if (!(goalLeftS > 0)) return "Today's goal is met";
  const minutes = Math.ceil(goalLeftS / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}:${String(m).padStart(2, "0")} left of today's goal`;
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`overlay.html has no #${id}`);
  return found as T;
}

const rule = element<HTMLParagraphElement>("lockin-rule");
const goal = element<HTMLParagraphElement>("lockin-goal");
const note = element<HTMLParagraphElement>("lockin-note");
const back = element<HTMLButtonElement>("lockin-back");
const allow = element<HTMLButtonElement>("lockin-allow");
const stop = element<HTMLButtonElement>("lockin-stop");
element<HTMLPreElement>("lockin-banner").textContent = banner.replace(/\n+$/, "");

let blockId: string | null = null;
/** Whether it covers an app because the session is locked to a link. */
let forLink = false;

function ready(on: boolean): void {
  back.disabled = !on;
  allow.disabled = !on;
  stop.disabled = !on;
}

function showLink(link: LinkState): void {
  if (!link.away) return;
  if (!forLink) {
    forLink = true;
    note.textContent = "";
    ready(true);
  }
  rule.textContent = OVERLAY_RULE;
  goal.textContent = overlayKeys(link.keys);
  back.textContent = BACK_TO_LINK;
  allow.hidden = true;
  stop.hidden = false;
}

function show(lockin: LockinEvent): void {
  if (!lockin.show || forLink) return;
  if (lockin.blockId !== blockId) {
    blockId = lockin.blockId;
    note.textContent = "";
    ready(true);
  }
  rule.textContent = `${lockin.label} is on the blocklist`;
  goal.textContent = goalLeftText(lockin.goalLeftS);
}

async function answer(command: string, args: Record<string, unknown>): Promise<void> {
  ready(false);
  try {
    await invoke(command, args);
    // The lock tries again for the front. Where the system does not give it, the page stays, and so do its buttons.
    if (command === "link_do") ready(true);
    // The window closes when the engine hides the appearance.
  } catch (e) {
    const message = typeof e === "string" ? e : "That did not work.";
    // Already over (the blocked app left the front): the window is closing anyway.
    if (message === "The overlay is not showing.") return;
    note.textContent = message;
    ready(true);
  }
}

back.addEventListener("click", () => void (forLink ? answer("link_do", { action: "back" }) : answer("lockin_respond", { action: "back" })));
allow.addEventListener("click", () => void answer("lockin_respond", { action: "allow5" }));
stop.addEventListener("click", () => void answer("stop_session", {}));

/** When what the page shows now has been drawn: a frame with it, and the start of the next. Or a second later, for a web view that draws none unseen. */
async function drawn(): Promise<void> {
  const frame = (): Promise<unknown> => new Promise(requestAnimationFrame);
  const late = new Promise((done) => setTimeout(done, 1000));
  await Promise.race([document.fonts.ready.then(frame).then(frame), late]);
}

async function start(): Promise<void> {
  await listen<LockinEvent>(LOCKIN_EVENT, (event) => show(event.payload));
  await listen<LinkState>(LINK_EVENT, (event) => showLink(event.payload));
  showLink(await invoke<LinkState>("get_link"));
  const now = await invoke<LockinEvent | null>("lockin_state");
  if (now) show(now);
  // Ready for Enter or Space once the user brings the window forward. Focusing inside the page does not take focus from the app in front, and a
  // window that was never focused may forget it, so it is set again whenever the window gains focus with nothing focused inside.
  back.focus({ preventScroll: true });
  window.addEventListener("focus", () => {
    if (document.activeElement === null || document.activeElement === document.body) back.focus({ preventScroll: true });
  });
}

start()
  .catch(() => {
    note.textContent = "Tilth could not be reached.";
  })
  .then(drawn)
  .then(() => invoke("lockin_drawn"))
  .catch((e: unknown) => console.error("Tilth: the overlay could not say that it is drawn.", e));
