// The desktop as the page knows it (spec 2.8 "How P7 puts Tilth on the desktop"): read once, then kept current from "tilth://desktop". Settings shows
// and changes all of it, onboarding asks about launch at login, and the composer shows the Start/Stop hotkey.

import { useEffect, useState } from "preact/hooks";
import { type Desktop, store } from "../state/store";

/** Whether this is a Mac, where the modifiers have other names. */
export const onMac = typeof navigator !== "undefined" && navigator.userAgent.includes("Mac");

/**
 * The desktop, undefined until it is first read. `failed` says why it could not be read. `set` takes the desktop a change resolved to, so the row
 * that made it shows it without waiting for the event.
 */
export function useDesktop(): { desktop: Desktop | undefined; failed: string; set(desktop: Desktop): void } {
  const [desktop, setDesktop] = useState<Desktop | undefined>(undefined);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let alive = true;
    let off: (() => void) | undefined;
    // An event may come while the first read is on its way: whichever is later stands, and the event is the later one.
    let heard = false;
    store
      .onDesktop((next) => {
        heard = true;
        if (alive) setDesktop(next);
      })
      .then(
        (stop) => (alive ? (off = stop) : stop()),
        (e: unknown) => console.error("Tilth: changes to the desktop are not heard.", e),
      );
    store.getDesktop().then(
      (first) => alive && !heard && setDesktop(first),
      (e: unknown) => alive && setFailed(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  return { desktop, failed, set: setDesktop };
}
