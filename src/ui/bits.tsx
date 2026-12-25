// Small parts every panel uses: the colour dot, icons, the glyph meter, the Escape stack, an inline name input, the popup menu, and the three patterns
// later screens build on: the card beside the garden (Card), a settings row (SetRow, with Switch) and a step of a short sequence (Steps).
// A card that stands on its own (onboarding now; a tour step or a what's-new card later) is plain markup on shell.css's .card: a .card-head (the mark,
// then Steps or a Close), the body, and a .card-foot with the quiet way out first and the primary button last.
// CSP: nothing here writes a style attribute. A subject's colour and a menu's place go in through CSS custom properties set with the CSSOM.

import type { ComponentChildren, RefObject } from "preact";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { badgeInk, uiColor } from "./shell-rules";

/** A subject's colour as a small dot: --c, as the garden shows it. Its name is always written next to it: colour is never the only cue. */
export function Dot({ color, class: extra }: { color: string; class?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ref.current?.style.setProperty("--c", uiColor(color));
  }, [color]);
  return <span ref={ref} class={extra ? `dot ${extra}` : "dot"} aria-hidden="true" />;
}

/**
 * A subject on the rail: a disc in the colour its leaves have in the garden, with its short name written on it in an ink that stands 4.5:1 off it
 * (shell-rules badgeInk), so colour is never the only cue. The disc is centred where the sidebar has the subject's dot.
 */
export function Disc({ color, text }: { color: string; text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ref.current?.style.setProperty("--c", uiColor(color));
    ref.current?.style.setProperty("--ci", badgeInk(color));
  }, [color]);
  return (
    <span ref={ref} class="disc" aria-hidden="true">
      {text}
    </span>
  );
}

/**
 * A ref that sets a subject's colour on an element and all inside it: --c as the garden shows it, and --ci, the ink that reads on it (shell-rules badgeInk).
 * A primary button there takes the two; with no colour they are taken away, and it is plain bone.
 */
export function useColor<T extends HTMLElement>(color: string | undefined): (el: T | null) => void {
  // A ref that is called: it colours the element whenever it comes to the page, not only when the colour changes.
  return useCallback(
    (el: T | null) => {
      const style = el?.style;
      if (!style) return;
      if (color) {
        style.setProperty("--c", uiColor(color));
        style.setProperty("--ci", badgeInk(color));
      } else {
        style.removeProperty("--c");
        style.removeProperty("--ci");
      }
    },
    [color],
  );
}

/**
 * Keeps focus when what it is on goes: `box` or the buttons in it are left out from the render that makes `gone` true, and `rescue` then gives focus a
 * place. Asked during that render, while they are still in the page: once they are gone focus is on the page itself, and WebKit sends no focusout for it.
 */
export function useFocusKept(box: RefObject<HTMLElement | null>, gone: boolean, rescue: () => void): void {
  const held = box.current?.contains(document.activeElement) ?? false;
  useLayoutEffect(() => {
    if (gone && held) rescue();
  }, [gone]);
}

const PATHS = {
  garden: "M5 20h14M12 20v-8M12 12c0-3-2-5-6-5 0 3 2 5 6 5zM12 9c0-3 2-5 6-5 0 3-2 5-6 5z",
  collection: "M5 4h14v16H5zM9 16c0-5 2.5-8 7-8 0 4.5-2.5 8-7 8zM9 16l4-4",
  settings: "M4 7h8M18 7h2M4 17h2M12 17h8M15 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM9 14.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  pin: "M9 4h6M10 4v5l-3 4h10l-3-4V4M12 13v7",
  close: "M6 6l12 12M18 6L6 18",
  plus: "M12 5v14M5 12h14",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  chev: "M9 6l6 6-6 6",
  link: "M10 13.5a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10.5a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  side: "M4 5h16v14H4zM9 5v14",
  inbox: "M4 13l2.5-8h11L20 13v6H4zM4 13h5l1.5 2.5h3L15 13h5",
  stats: "M4 20h16M7 20v-6M12 20V5M17 20v-9",
  rules: "M12 3l7 3v5c0 4.5-3 7.8-7 10-4-2.2-7-5.5-7-10V6zM9 12l2 2 4-4",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
} as const;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg class={`ico ico-${name}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

// ---- the glyph meter ----

/**
 * A meter drawn in characters, as the garden is: heavy cells for the part done, light ones for the rest. It is decoration (hidden from screen readers):
 * the figure it stands for is always written beside it or named by whatever holds it.
 */
export function Meter({ cells, on, class: extra }: { cells: number; on: number; class?: string }) {
  const lit = Math.max(0, Math.min(cells, Math.floor(on)));
  return (
    <span class={extra ? `meter ${extra}` : "meter"} aria-hidden="true">
      <span class="meter-on">{"\u2501".repeat(lit)}</span>
      <span class="meter-off">{"\u2500".repeat(cells - lit)}</span>
    </span>
  );
}

// ---- Escape: the innermost open thing closes first ----

const layers: { close: () => void }[] = [];

if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => {
    // An input that cancels its edit, or a list that closes, takes its own Escape first and stops it there.
    if (e.key !== "Escape" || e.defaultPrevented || layers.length === 0) return;
    e.preventDefault();
    layers[layers.length - 1].close();
  });
}

/** While `active`, Escape calls `close`, unless something opened later is still open: that one closes first. */
export function useEscape(active: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!active) return;
    const layer = { close: () => latest.current() };
    layers.push(layer);
    return () => {
      const at = layers.indexOf(layer);
      if (at >= 0) layers.splice(at, 1);
    };
  }, [active]);
}

// ---- an inline name input ----

export interface InlineProps {
  /** The input's accessible name. */
  label: string;
  initial?: string;
  placeholder?: string;
  /** Saves the name; a rejection's message is shown under the input as it is. Resolving closes the input (the caller does it). */
  onSave(name: string): Promise<void>;
  onCancel(): void;
  class?: string;
}

/** A name typed in place: Enter saves, Escape cancels. Leaving it empty, or as it was, cancels it too. The store's error shows under it. */
export function InlineInput(p: InlineProps) {
  const [value, setValue] = useState(p.initial ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const id = useRef(`in-${++inputs}`).current;
  // Focus as soon as it is drawn, so the first keys typed land in it.
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const save = async (): Promise<void> => {
    if (busy) return;
    if (value.trim() === "" || value === p.initial) return p.onCancel();
    setBusy(true);
    try {
      await p.onSave(value);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
      ref.current?.focus();
    }
  };
  return (
    <div class={p.class ? `inline ${p.class}` : "inline"}>
      <input
        ref={ref}
        type="text"
        value={value}
        placeholder={p.placeholder}
        aria-label={p.label}
        aria-invalid={error !== ""}
        aria-describedby={error ? `${id}-err` : undefined}
        maxLength={80}
        autoComplete="off"
        spellcheck={false}
        disabled={busy}
        onInput={(e) => {
          setValue(e.currentTarget.value);
          setError("");
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            p.onCancel();
          }
        }}
        onBlur={() => {
          if (!busy && (value.trim() === "" || value === p.initial)) p.onCancel();
        }}
      />
      {error && (
        <p class="inline-error" id={`${id}-err`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
let inputs = 0;

// ---- the popup menu ----

export interface MenuProps {
  label: string;
  /** Where it opens, in CSS px: by a "..." button, or where the pointer right-clicked. */
  at: { x: number; y: number };
  /** Which view of the menu is showing: a change moves focus to its first item. */
  view: string;
  /** `refocus`: give focus back to whatever opened the menu (Escape, Tab, a choice made); not after a click elsewhere. */
  onClose(refocus: boolean): void;
  children: ComponentChildren;
}

const ITEMS = '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled), [data-menu-focus]:not(:disabled)';

/** A popup menu: arrows, Home and End move through it, Escape and Tab close it, a click outside closes it, and so does focus moving elsewhere. */
export function Menu(p: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(p.onClose);
  close.current = p.onClose;
  useEscape(true, () => p.onClose(true));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const x = Math.max(8, Math.min(p.at.x, innerWidth - box.width - 8));
    const below = p.at.y + box.height <= innerHeight - 8;
    const y = below ? p.at.y : Math.max(8, p.at.y - box.height);
    el.style.setProperty("--x", `${Math.round(x)}px`);
    el.style.setProperty("--y", `${Math.round(y)}px`);
    el.querySelector<HTMLElement>(ITEMS)?.focus();
  }, [p.at.x, p.at.y, p.view]);
  useEffect(() => {
    const outside = (e: PointerEvent): void => {
      if (ref.current && e.target instanceof Node && !ref.current.contains(e.target)) close.current(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, []);
  // A Mac's Cmd+, opens Settings with the menu still up. With no new focus named, the window lost focus or an item went as the view changed.
  const onFocusOut = (e: FocusEvent): void => {
    if (e.relatedTarget instanceof Node && !ref.current?.contains(e.relatedTarget)) p.onClose(false);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (at + 1) % items.length;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (at - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (e.key === "Tab") {
      e.preventDefault();
      p.onClose(true);
      return;
    } else return;
    e.preventDefault();
    items[next]?.focus();
  };
  return (
    <div ref={ref} class="menu" role="menu" aria-label={p.label} tabIndex={-1} onKeyDown={onKeyDown} onFocusOut={onFocusOut} onContextMenu={(e) => e.preventDefault()}>
      {p.children}
    </div>
  );
}

/** Runs a store call and hands its error message to `fail`. Resolves to whether it worked. */
export async function attempt(run: () => Promise<unknown>, fail: (message: string) => void): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return false;
  }
}

// ---- the card beside the garden ----

/** The card itself: a heading, a close button, and focus moved in when it opens. */
export function Card(p: { label: string; title: ComponentChildren; onClose(): void; children: ComponentChildren; class?: string; rail: string; ownKeys?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    return () => {
      // Focus goes back where it came from, if that is still there and focus was in the card. Where it came from may have gone inert (a row in the sidebar
      // that closed as the card took focus): then it goes to the rail button that opens this card, or the rail's opener, never the page.
      // With the sidebar out it is the rail that is inert (Settings opened over a row's menu, which closed): then to the sidebar's own entry, or its first.
      const lost = (): boolean => document.activeElement === document.body || document.activeElement === null;
      if (!lost()) return;
      if (before?.isConnected) before.focus();
      const ways = [`[data-rail="${CSS.escape(p.rail)}"]`, '[data-rail="opener"]', `.sidebar.open .nav-row:has(.ico-${CSS.escape(p.rail)})`, ".sidebar.open .nav-row"];
      for (const way of ways) {
        if (!lost()) break;
        document.querySelector<HTMLElement>(way)?.focus();
      }
    };
  }, []);
  return (
    <section ref={ref} class={p.class ? `panel ${p.class}` : "panel"} role="dialog" aria-label={p.label} tabIndex={-1} data-own-keys={p.ownKeys ? "" : undefined}>
      <header class="panel-head">
        {p.title}
        <button type="button" class="icon-btn" aria-label={`Close ${p.label}`} onClick={p.onClose}>
          <Icon name="close" />
        </button>
      </header>
      {p.children}
    </section>
  );
}

// ---- a settings row ----

/**
 * One setting: its name and an optional note on the left, its control on the right (a Switch, a stepper, a value with a button). Every setting in a
 * panel is one of these, so a panel reads as one column of names and one of controls. The note's id lets the control point at it (aria-describedby).
 */
export function SetRow(p: { label: ComponentChildren; labelFor?: string; labelId?: string; note?: ComponentChildren; noteId?: string; class?: string; children: ComponentChildren }) {
  return (
    <div class={p.class ? `set-row ${p.class}` : "set-row"}>
      <div class="set-text">
        {p.labelFor ? (
          <label class="set-label" id={p.labelId} for={p.labelFor}>
            {p.label}
          </label>
        ) : (
          <p class="set-label" id={p.labelId}>
            {p.label}
          </p>
        )}
        {p.note !== undefined && p.note !== null && p.note !== "" && (
          <p class="set-note" id={p.noteId}>
            {p.note}
          </p>
        )}
      </div>
      <div class="set-ctl">{p.children}</div>
    </div>
  );
}

/**
 * An on/off switch for a settings row: a track and a knob, with its state in a word beside it, so colour and place are never the only cue. Its name
 * comes from the row's label (labelledBy), or from `label` when it stands alone.
 */
export function Switch(p: { id: string; on: boolean; label?: string; labelledBy?: string; describedBy?: string; disabled?: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      id={p.id}
      class={p.on ? "switch on" : "switch"}
      role="switch"
      aria-checked={p.on}
      aria-label={p.label}
      aria-labelledby={p.labelledBy}
      aria-describedby={p.describedBy}
      disabled={p.disabled}
      onClick={p.onToggle}
    >
      <span class="switch-word" aria-hidden="true">
        {p.on ? "On" : "Off"}
      </span>
      <span class="switch-track" aria-hidden="true">
        <span class="switch-knob" />
      </span>
    </button>
  );
}

// ---- a step of a short sequence ----

/**
 * Where a short sequence stands (onboarding's two steps, and a tour later): one mark a step, the current one lit, with "Step 1 of 2" in words for
 * everyone. The marks are decoration.
 */
export function Steps({ at, of }: { at: number; of: number }) {
  return (
    <p class="steps">
      <span class="steps-marks" aria-hidden="true">
        {Array.from({ length: of }, (_, i) => (
          <span key={i} class={i + 1 === at ? "steps-mark on" : i + 1 < at ? "steps-mark done" : "steps-mark"}>
            {i + 1 <= at ? "\u25cf" : "\u25cb"}
          </span>
        ))}
      </span>
      <span class="steps-text">
        Step {at} of {of}
      </span>
    </p>
  );
}
