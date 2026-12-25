// The main window's life as the page sees it (spec 2.8 "Closing and quitting", 2.11 "What's new card"): whether the window is up when the page loads,
// and the asking and marking that keep "last seen" true. main.ts owns when the garden is in sight; this keeps the store's calls in order.

import { inTauri, type WhatsNew } from "../state/store";
import { SEEN_EVERY_MS, seenSteps } from "./visits-rules";

/**
 * Whether the main window is visible as the page loads. A start at login (--hidden) leaves it hidden and sends no "tilth://shown" until it is first
 * shown, so the window itself is asked. A plain browser has no such window: it is up. Should the window not answer, it counts as up, so a garden
 * is never left undrawn.
 */
export async function windowShown(): Promise<boolean> {
  if (!inTauri) return true;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    return await getCurrentWindow().isVisible();
  } catch (e) {
    console.error("Tilth: the window would not say whether it is visible.", e);
    return true;
  }
}

export interface SeenCalls {
  /** store.getWhatsNew */
  ask(): Promise<WhatsNew | null>;
  /** store.markSeen */
  mark(): Promise<void>;
  /** What was new when the garden came back into sight. */
  news(news: WhatsNew): void;
}

/**
 * Keeps "last seen" (spec 2.11): told whenever the garden comes into sight or goes out of it, it asks what is new before it marks the garden seen,
 * marks it again now and then while it stays in sight, and once more as it goes. The calls run one after another, never across each other, so a
 * mark can never slip in ahead of the question it would spoil.
 */
export class SeenWatch {
  private seeing = false;
  private chain: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly calls: SeenCalls) {}

  /** The garden is in sight now, or is not. `quiet`: it came into sight by being opened on the recovery page, so nothing is asked. */
  look(inSight: boolean, quiet = false): void {
    const steps = seenSteps(this.seeing, inSight, quiet);
    this.seeing = inSight;
    if (steps.length === 0) return;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = inSight ? setInterval(() => this.run("mark"), SEEN_EVERY_MS) : undefined;
    for (const step of steps) this.run(step);
  }

  private run(step: "ask" | "mark"): void {
    this.chain = this.chain.then(async () => {
      try {
        if (step === "mark") return await this.calls.mark();
        const news = await this.calls.ask();
        if (news) this.calls.news(news);
      } catch (e) {
        console.error(step === "mark" ? "Tilth: the garden could not be marked as seen." : "Tilth: what is new could not be read.", e);
      }
    });
  }
}
