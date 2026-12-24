/**
 * The lock-in overlay's page (CLAUDE.md 2.7 "Lock-in", src-tauri/src/lockin.rs). Rust opens one window per appearance over the blocked app, unfocused,
 * and destroys it when the appearance ends. This page reads the appearance on load (`lockin_state`, since the show event went out before it listened),
 * follows `tilth://lockin` after that, and answers with `lockin_respond`. Once its words are on the screen it says so (`lockin_drawn`), and a Mac
 * brings the window into sight then.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { LockinEvent } from "./state/types.ts";
import banner from "../assets/banners/tilth.txt?raw";
import { macPage } from "./ui/webkit.ts";

const LOCKIN_EVENT = "tilth://lockin";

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
element<HTMLPreElement>("lockin-banner").textContent = banner.replace(/\n+$/, "");

let blockId: string | null = null;

function show(lockin: LockinEvent): void {
  if (!lockin.show) return;
  if (lockin.blockId !== blockId) {
    blockId = lockin.blockId;
    note.textContent = "";
    back.disabled = false;
    allow.disabled = false;
  }
  rule.textContent = `${lockin.label} is on the blocklist`;
  goal.textContent = goalLeftText(lockin.goalLeftS);
}

async function respond(action: "back" | "allow5"): Promise<void> {
  back.disabled = true;
  allow.disabled = true;
  try {
    await invoke("lockin_respond", { action });
    // The window closes when the engine hides the appearance.
  } catch (e) {
    const message = typeof e === "string" ? e : "That did not work.";
    // Already over (the blocked app left the front): the window is closing anyway.
    if (message === "The overlay is not showing.") return;
    note.textContent = message;
    back.disabled = false;
    allow.disabled = false;
  }
}

back.addEventListener("click", () => void respond("back"));
allow.addEventListener("click", () => void respond("allow5"));

/** When what the page shows now has been drawn: a frame with it, and the start of the next. Or a second later, for a web view that draws none unseen. */
async function drawn(): Promise<void> {
  const frame = (): Promise<unknown> => new Promise(requestAnimationFrame);
  const late = new Promise((done) => setTimeout(done, 1000));
  await Promise.race([document.fonts.ready.then(frame).then(frame), late]);
}

async function start(): Promise<void> {
  await listen<LockinEvent>(LOCKIN_EVENT, (event) => show(event.payload));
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
