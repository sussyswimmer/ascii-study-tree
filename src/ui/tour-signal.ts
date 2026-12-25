// How Settings asks for the tour (CLAUDE.md 2.11 "Tour"), which the shell shows. The setting `tour.done` says what a garden wants: "0" the tour is still
// to be shown (onboarding writes it as it ends), "1" it was finished or skipped, unset a garden from before P7, which is not shown it unasked.

const listeners = new Set<() => void>();

/** "Show the tour again". */
export function askTour(): void {
  for (const listener of [...listeners]) listener();
}

/** Hears askTour. Returns the function that stops listening. */
export function onTourAsked(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
