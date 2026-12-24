// Where a session locked to a link stands (spec 2.15), followed for the composer and the widget.

import { useEffect, useState } from "preact/hooks";
import type { LinkState } from "../state/store";
import { store } from "../state/store";

/** As last heard, kept through the composer's swap between the question and the timer bar, so nothing blinks at Start. */
let last: LinkState | undefined;

/** Where the lock stands. Undefined until first read. */
export function useLink(): LinkState | undefined {
  const [link, setLink] = useState(last);
  useEffect(() => {
    let gone = false;
    let heard = false;
    let off: (() => void) | undefined;
    const take = (next: LinkState): void => {
      last = next;
      if (!gone) setLink(next);
    };
    const failed = (e: unknown): void => console.error("Tilth: the link lock cannot be followed.", e);
    store
      .onLink((next) => {
        heard = true;
        take(next);
      })
      .then((stop) => {
        if (gone) stop();
        else off = stop;
        return store.getLink();
      })
      // An event since is newer than what was asked for.
      .then((now) => {
        if (!heard) take(now);
      })
      .catch(failed);
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  return link;
}
