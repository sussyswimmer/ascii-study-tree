// Lucky visitors in the shell (spec 2.15): the composer's one line about them, and their part of the Collection. What each says is lucky-rules.ts.

import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import visitorsFile from "../../assets/catalog/visitors.json" with { type: "json" };
import type { Garden } from "../state/store";
import { store } from "../state/store";
import { Meter } from "./bits";
import "./lucky.css";
import { LUCKY_CELLS, luckyHow, luckyLine, luckyRows, type LuckyRow, stretchText } from "./lucky-rules";

// ---- the way from the line to the Collection's part ----

const asked = new Set<() => void>();
/** When the part was last asked for (performance.now), so the panel that opens for it knows; a wish nobody took soon is forgotten. */
let wishAt = Number.NEGATIVE_INFINITY;
const WISH_MS = 2000;

/** Opens the Collection at its "Lucky visitors" part, with focus on it: the shell opens the panel, and the part comes into sight. */
export function askLucky(): void {
  wishAt = performance.now();
  for (const listener of [...asked]) listener();
}

/** Hears askLucky. Returns the function that stops listening. */
export function onLuckyAsked(listener: () => void): () => void {
  asked.add(listener);
  return () => asked.delete(listener);
}

function takeLuckyWish(): boolean {
  const due = performance.now() - wishAt < WISH_MS;
  wishAt = Number.NEGATIVE_INFINITY;
  return due;
}

// ---- the composer's line ----

/**
 * The composer's line about lucky visitors, as a slip over it (never in its box, so nothing in the timer bar moves): how far the next one is, or
 * that one is here. `secs` is the running session's focused seconds as the timer bar counts them, or null where no session the user started runs.
 * `busy` while something else speaks there. It is a button that opens the Collection's part, after the box in the page, so Tab reaches Start or Stop
 * first. It is no live region: the minutes change in silence, and a visitor's coming is told by its note.
 */
export function LuckySlip({ garden, secs, busy }: { garden: Garden; secs: number | null; busy: boolean }) {
  const el = useRef<HTMLButtonElement>(null);
  const open = garden.openSession;
  const line = busy ? null : luckyLine({ visit: garden.visit, stretchS: garden.stretchS, session: open && secs !== null ? { focusedS: open.focusedS, secs } : null });
  const text = line?.text ?? "";
  const more = line?.more ?? "";
  // The next visitor is named after the one that is here only where both fit whole: it is measured with it in, and left out when it does not.
  useLayoutEffect(() => {
    const slip = el.current;
    if (!slip) return;
    const fit = (): void => {
      slip.classList.remove("cut");
      // With too little room the line's own words are the ones squeezed (the next visitor's never shrink): then the next visitor goes.
      const words = slip.querySelector<HTMLElement>(".lucky-text");
      if (words && words.scrollWidth > words.clientWidth) slip.classList.add("cut");
    };
    fit();
    const room = slip.parentElement;
    if (!room || typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(fit);
    seen.observe(room);
    return () => seen.disconnect();
  }, [text, more]);
  if (!line) return null;
  return (
    // "tracking": the shell's slip over the composer, for which every card already leaves room.
    <button ref={el} type="button" class={line.here ? "tracking lucky here" : "tracking lucky"} aria-label={line.label} title="About lucky visitors" onClick={askLucky}>
      {line.here ? (
        <span class="lucky-mark" aria-hidden="true">
          {"\u25c6"}
        </span>
      ) : (
        line.on !== null && <Meter cells={LUCKY_CELLS} on={line.on} class="lucky-meter" />
      )}
      <span class="lucky-text">{line.text}</span>
      {line.more && (
        <span class="lucky-more">
          {line.here && line.on !== null && <Meter cells={LUCKY_CELLS} on={line.on} class="lucky-meter" />}
          {line.more}
        </span>
      )}
    </button>
  );
}

// ---- the Collection's part ----

/** Each visitor's colour, for its mark: the light of its coat in the catalogue (art stays in assets). */
const VISITOR_COLOR: ReadonlyMap<string, string> = new Map(
  (visitorsFile as unknown as { visitors: { id: string; look?: { colors?: Record<string, string[]> } }[] }).visitors.flatMap((v) => {
    const fur = v.look?.colors?.fur ?? [];
    const c = fur[Math.min(fur.length - 1, 2)];
    return c ? [[v.id, c] as const] : [];
  }),
);

function LuckyRowItem({ row }: { row: LuckyRow }) {
  const mark = useRef<HTMLSpanElement>(null);
  const color = VISITOR_COLOR.get(row.id);
  useLayoutEffect(() => {
    if (color) mark.current?.style.setProperty("--c", color);
    else mark.current?.style.removeProperty("--c");
  }, [color]);
  return (
    <li class={row.here ? "herb-row lucky-row here" : "herb-row lucky-row"}>
      <span class="herb-mark" ref={mark} aria-hidden="true">
        {row.here ? "\u25c6" : "\u25c7"}
      </span>
      <span class="herb-name">{row.name}</span>
      <span class="herb-n">
        <span class="unseen">, </span>
        {row.luck}
      </span>
      <span class="herb-meta">
        <span class="unseen">, </span>
        {row.after}
        {row.here && (
          <span class="lucky-here">
            <span class="unseen">. </span>
            Here now: {row.here}
          </span>
        )}
      </span>
    </li>
  );
}

/**
 * For the panel that holds the part: the part's head, which comes into sight with focus on it when the composer's line asks for it, as the panel
 * opens for it or while it was open already. The panel calls this itself, so its effect runs after the card has taken focus for itself.
 */
export function useLuckyHead(): RefObject<HTMLHeadingElement | null> {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const show = (): void => {
      takeLuckyWish();
      head.current?.scrollIntoView({ block: "start" });
      head.current?.focus({ preventScroll: true });
    };
    if (takeLuckyWish()) show();
    return onLuckyAsked(show);
  }, []);
  return head;
}

/** The Collection's "Lucky visitors" part: the three, how long each takes and its luck, the one that is here with what it has left, and how it works. */
export function LuckyPart({ garden, head }: { garden: Garden; head: RefObject<HTMLHeadingElement | null> }) {
  // "Goes at" is told against the clock: looked at when the garden is read, which is each minute while a session runs.
  const [now, setNow] = useState(() => store.now());
  useEffect(() => setNow(store.now()), [garden]);
  const rows = luckyRows(garden.visit, now);
  const stretch = stretchText(garden.stretchS);
  return (
    <section class="herb lucky-part" aria-labelledby="lucky-head">
      <h3 class="herb-head" id="lucky-head" ref={head} tabIndex={-1}>
        <span class="herb-rarity">Lucky visitors</span>
        <span class="herb-rule" aria-hidden="true" />
        {stretch && (
          <span class="herb-found">
            <span class="unseen">, </span>
            {stretch}
          </span>
        )}
      </h3>
      <ul class="herb-list" aria-labelledby="lucky-head">
        {rows.map((row) => (
          <LuckyRowItem key={row.id} row={row} />
        ))}
      </ul>
      <p class="panel-note">{luckyHow()}</p>
    </section>
  );
}
