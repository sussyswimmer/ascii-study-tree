// What the shell needs from the garden (main.ts), and what the garden asks of the shell. The garden owns motion, the camera and the labels; the shell owns
// the panels. Neither imports the other's module state: main.ts builds a GardenHost and mounts the shell with it.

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
}

export interface ShellApi {
  /** Opens the Subject panel for a subject of the store. False when the shell does not know it (a placeholder subject). */
  openSubject(id: string): boolean;
}
