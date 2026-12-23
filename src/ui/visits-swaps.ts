// The imports that put another garden in this one's place (spec 2.11 "Import"), counted as they end, so the garden's readers (main.ts, the shell) can
// tell another garden from the same one grown. It imports nothing, so npm run check:shell can run it as it is.

/** Imports that have ended well since the page loaded: each put another garden in the place of the one shown. */
let swaps = 0;
const watched = new WeakSet<object>();

/** How many gardens an import has put in this one's place so far. A reader that finds it moved on since its last read holds another garden (visits-rules.ts replaced). */
export const gardenSwaps = (): number => swaps;

/**
 * Watches the client's imports (spec 2.11 "Import"). The garden read after an import cannot always tell that it is another garden: a newer export of
 * this same garden reads as one that only grew. So each import that ends well is counted here, and the garden is read once more after the count, for
 * a read the import itself set off may have come back before it. Called once, by main.ts, before anything can import.
 * The count belongs in the client (store.ts, beside importJson) once the three parts of P7 are merged; it is kept here so they merge.
 */
export function watchImports(client: { importJson(text: string): Promise<void>; notify(): void }): void {
  if (watched.has(client)) return;
  watched.add(client);
  const inner = client.importJson;
  client.importJson = async (text) => {
    await inner.call(client, text);
    swaps++;
    client.notify();
  };
}
