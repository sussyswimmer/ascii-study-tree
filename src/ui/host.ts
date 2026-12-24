// What the shell needs from the garden (main.ts), and what the garden asks of the shell. The garden owns motion, the camera and the labels; the shell owns
// the panels. Neither imports the other's module state: main.ts builds a GardenHost and mounts the shell with it.

import type { Recovery, WhatsNew } from "../state/store";
import type { Box } from "./visits-rules";

export type { Box };

/**
 * Where the shell stands in the garden's opening (render/opening.ts): "wait" while the garden opens and the shell is not to be seen or used yet,
 * "in" once it has arrived and can be used while it fades in, "done" when the opening is over, or when none plays.
 */
export type OpeningState = "wait" | "in" | "done";

export interface GardenHost {
  /** Whether motion is paused: by the button, by a still held with ?grow, or because the OS asks for reduced motion. The shell then opens and closes
   * without sliding. main.ts decides this; the shell only reads it. */
  readonly paused: boolean;
  /** Whether the OS asks for reduced motion: the motion button is then disabled and a note says why. */
  readonly calm: boolean;
  /** Whether Replay growth can be offered: motion is on and no still is held. */
  readonly canReplay: boolean;
  /** The garden shows demo.json's placeholder subjects (?points, ?subjects, ?live), not the store's: onboarding is not shown over a check's still. */
  readonly placeholder: boolean;
  /** Calls back whenever any of the above changes. Returns the function that stops listening. */
  onMotion(handler: () => void): () => void;
  /** Pause motion, or let it run again. Remembered in the store's 'motion' setting. */
  toggleMotion(): void;
  /** Shows the garden growing in again. */
  replay(): void;
  /** Glides back to the tree (Back to the tree, the Home key). */
  home(): void;
  /** Where the shell stands in the garden's opening. The garden hides the shell while it waits and fades it in (opening.css); the shell itself only
   * holds back what must not come before its time: onboarding until it has arrived, and notes, the what's-new card and the tour until it is over. */
  readonly opening: OpeningState;
  /** Calls back whenever `opening` changes. Returns the function that stops listening. */
  onOpening(handler: () => void): () => void;
  /** Ends the opening now: the shell can be seen and used at once, and the garden settles within a fifth of a second. For what cannot wait for it
   * (the composer or Settings asked for from the tray or a menu). Nothing happens when none plays. */
  skipOpening(): void;

  // ---- P7: the first and returning visits (spec 2.11) ----

  /** Why the garden could not be opened as the page loaded, or null when it was. The shell then shows the recovery page in the garden's place, and
   * the garden reads the store again by itself once the page has opened it. */
  readonly recovery: Recovery | null;
  /**
   * Where the tree is drawn in the window, as small boxes in CSS px (trunk, limbs, leaves, labels): a card that keeps off all of them does not cover
   * the tree. `swept`: over the whole idle drift, so a card placed once stays clear while the view sways. None before the first frame.
   */
  treeBoxes(swept: boolean): Box[];
  /** The ground round the trunk's foot, where the first base plants stand, in CSS px. */
  footBox(): Box | undefined;
  /** World units one glyph cell spans at the opening camera, for a branch's growth in cells. 0 before the window has a size. */
  cellUnits(): number;
  /**
   * Shows the tree as a garden opens with it: the view glides back to the tree (at once with motion paused) and, when it had come closer than the
   * opening distance, steps back to it. The turn and tilt the user chose are kept. The tour asks for it, so what a step points at is on screen.
   */
  frameTree(): void;
  /** Whether the garden is in sight: the main window is up (hidden to the tray it is not, whatever the web view says of itself) with the garden open. */
  readonly inSight: boolean;
  /** Calls back when the garden comes into sight or goes out of it. What follows the garden frame by frame stops while it is out of sight. Returns the
   * function that stops listening. */
  onSight(handler: (inSight: boolean) => void): () => void;
  /** Calls back once the view has come to rest somewhere new (a move, a new size, a taller tree, motion paused). Returns the function that stops listening. */
  onView(handler: () => void): () => void;
  /**
   * Calls back with what changed while the garden was out of sight, each time it comes back into sight with news (asked before the garden is marked
   * seen). News that came before anyone listened is handed over at once. Returns the function that stops listening.
   */
  onNews(handler: (news: WhatsNew) => void): () => void;
}

export interface ShellApi {
  /** Opens the Subject panel for a subject of the store. False when the shell does not know it (a placeholder subject). */
  openSubject(id: string): boolean;
}
