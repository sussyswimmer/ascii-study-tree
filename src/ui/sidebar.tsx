// The rail and the sidebar (decision 40, spec 2.11). At rest a slim rail of icons sits on the left over the garden: the opener, today's goal as a
// few cells, Garden (back to the tree), Inbox (with its count, P5), Stats, Collection, Rules (P5), a dot and a short name per live subject and
// Settings. Resting the pointer on the rail, or dragging out from the window's left edge, slides the full sidebar out over the garden (the canvas
// never resizes): the same entries with names, each on the rail's own line so the rail reads as widening, then the sections and their subjects with
// this week's minutes, drag to sort, and the inline adds. Moving off it slides it back after a short grace, unless a menu, an input or a drag inside it is active; the pin keeps it open.

import { Fragment } from "preact";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Garden, Section, Subject } from "../state/store";
import { store } from "../state/store";
import { PIGMENT_NAMES, PIGMENTS } from "../theme";
import { attempt, Disc, Dot, Icon, InlineInput, Menu, Meter, useEscape } from "./bits";
import { altWord } from "./mac-rules";
import { onMac } from "./settings-desktop";
import type { Panel } from "./shell";
import {
  CLOSED,
  clickThrough,
  dropIndex,
  groupAt,
  inboxBadge,
  type Intent,
  type IntentEvent,
  intentDue,
  intentOpen,
  intentStep,
  lists,
  meterCells,
  minutesText,
  placeAt,
  PULL_PX,
  shortName,
  type Span,
  stepSection,
  stepSubject,
  topLine,
  uiColor as uiColorOf,
} from "./shell-rules";

const PIN_KEY = "sidebar.pinned";
/** A press that moves this far, in CSS px, is a drag, not a click. */
const DRAG_PX = 4;
/** Within this many px of the list's top or bottom edge a drag scrolls the list, faster nearer the edge. */
const SCROLL_EDGE = 36;
const SCROLL_MAX = 14;
/** The day's meter: a few cells on the rail, more beside the figures in the sidebar. */
const RAIL_CELLS = 5;
const SIDE_CELLS = 12;

interface SideProps {
  garden: Garden;
  still: boolean;
  panel: Panel | null;
  openSubject(id: string): void;
  openSettings(): void;
  openCollection(): void;
  openInbox(): void;
  openStats(): void;
  openRules(): void;
  home(): void;
  say(text: string): void;
}

/** What a menu is open for, where, and what opened it (focus goes back there). */
interface MenuFor {
  kind: "subject" | "section";
  id: string;
  at: { x: number; y: number };
  trigger: HTMLElement | null;
}

/** An input open in the sidebar: a rename, or a new subject or section. */
type Editing =
  | { kind: "rename-subject"; id: string }
  | { kind: "rename-section"; id: string }
  | { kind: "add-subject"; section: string | null }
  | { kind: "add-section" };

interface Drag {
  kind: "subject" | "section";
  id: string;
  pointer: number;
  x: number;
  y: number;
  active: boolean;
  lastX: number;
  lastY: number;
  target?: { group: string | null; index: number };
}

/** A row to focus once it is drawn where it belongs: after a keyboard move, in its new group (null: no section) at its new place. */
interface FocusAfter {
  key: string;
  at?: { index: number; group?: string | null };
}

/** What a rail button does, by its data-rail. */
type RailAction = "opener" | "home" | "settings" | "collection" | "inbox" | "stats" | "rules" | `subject:${string}`;

export function Side(p: SideProps) {
  const { garden } = p;
  const { groups, archived } = useMemo(() => lists(garden.sections, garden.subjects), [garden]);
  // Only a session the user started holds its subject (an auto session's is a guess the inbox settles).
  const running = garden.openSession?.source === "manual" ? garden.openSession.subjectId : null;
  const badge = inboxBadge(garden.inboxCount);
  const inboxLabel = garden.inboxCount > 0 ? `Inbox, ${garden.inboxCount} to review` : "Inbox";

  // ---- open and shut ----
  const [intent, setIntent] = useState<Intent>(CLOSED);
  const intentRef = useRef(intent);
  const [pinned, setPinned] = useState(garden.settings[PIN_KEY] === "1");
  const [menu, setMenu] = useState<MenuFor | null>(null);
  const [inputFocused, setInputFocused] = useState(false);
  const [dragging, setDragging] = useState(false);
  /**
   * Opened from the keyboard and still driven by it: it stays open with the pointer away, through menus and inputs, until Escape, the close button or Tab
   * out of it. The pointer coming onto it, or a press elsewhere, hands it back to the hover rules.
   */
  const [byKeys, setByKeysState] = useState(false);
  const byKeysRef = useRef(false);
  const setByKeys = useCallback((on: boolean) => {
    if (byKeysRef.current === on) return;
    byKeysRef.current = on;
    setByKeysState(on);
  }, []);
  const held = pinned || menu !== null || inputFocused || dragging || byKeys;
  const heldRef = useRef(held);
  heldRef.current = held;
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const open = pinned || intentOpen(intent);
  const opener = useRef<HTMLButtonElement>(null);
  const side = useRef<HTMLElement>(null);
  const rail = useRef<HTMLElement>(null);
  /** Where the pointer rested, and when, as hover intent slid the sidebar out: a click there just after means the rail button beneath. */
  const opened = useRef<{ x: number; y: number; t: number } | undefined>(undefined);

  /** Whether focus is in the sidebar or one of its menus. */
  const focusWithin = (): boolean => {
    const at = document.activeElement;
    return at instanceof Element && (side.current?.contains(at) === true || at.closest(".menu") !== null);
  };

  const feed = useCallback((e: IntentEvent) => {
    const before = intentRef.current;
    const next = intentStep(before, e);
    intentRef.current = next;
    if (before.phase === "arming" && next.phase === "open") opened.current = { x: next.x, y: next.y, t: e.t };
    else if (!intentOpen(next)) opened.current = undefined;
    // Shut while focus was in it (the grace ran out): the sidebar goes inert, so focus goes back to the opener rather than being lost to the page.
    if (intentOpen(before) && !intentOpen(next) && !pinnedRef.current && focusWithin()) requestAnimationFrame(() => opener.current?.focus());
    // Moves that change nothing that shows are not worth a render.
    if (next.phase !== before.phase || next.since !== before.since || next.inside !== before.inside) setIntent(next);
  }, []);
  useEffect(() => {
    const due = intentDue(intent);
    if (due === undefined) return;
    const id = setTimeout(() => feed({ type: "time", t: performance.now(), held: heldRef.current }), Math.max(0, due - performance.now()) + 1);
    return () => clearTimeout(id);
  }, [intent, feed]);
  // A menu, an input or a drag let go (or the pin taken out) with the pointer away: the grace starts now.
  const wasHeld = useRef(held);
  useEffect(() => {
    if (wasHeld.current && !held) feed({ type: "release", t: performance.now() });
    wasHeld.current = held;
  }, [held, feed]);

  const close = useCallback(
    (refocus: boolean) => {
      const had = focusWithin();
      setByKeys(false);
      feed({ type: "close", t: performance.now() });
      setMenu(null);
      // The rail is inert while the sidebar covers it, so focus goes back once it is not.
      if (refocus || had) requestAnimationFrame(() => opener.current?.focus());
    },
    [feed, setByKeys],
  );
  const openByKeys = (): void => {
    setByKeys(true);
    feed({ type: "open", t: performance.now() });
    requestAnimationFrame(() => side.current?.querySelector<HTMLElement>("button, input")?.focus());
  };
  useEscape(open && !pinned, () => close(true));
  // The composer moves aside for the open sidebar (shell.css): told through the root, as motion is.
  useEffect(() => {
    document.documentElement.toggleAttribute("data-side-open", open);
  }, [open]);
  // Pinned, it stays: the Stats panel makes room for it (a passing hover does not lay its charts out again).
  useEffect(() => {
    document.documentElement.toggleAttribute("data-side-pinned", pinned);
  }, [pinned]);
  useEffect(
    () => () => {
      document.documentElement.removeAttribute("data-side-open");
      document.documentElement.removeAttribute("data-side-pinned");
    },
    [],
  );

  // A press outside the sidebar and its menus hands a keyboard-opened sidebar back to the hover rules: with the pointer away, the grace starts.
  useEffect(() => {
    if (!byKeys) return;
    const press = (e: PointerEvent): void => {
      const at = e.target instanceof Element ? e.target : null;
      if (!at || (!side.current?.contains(at) && !at.closest(".menu"))) setByKeys(false);
    };
    window.addEventListener("pointerdown", press, true);
    return () => window.removeEventListener("pointerdown", press, true);
  }, [byKeys, setByKeys]);

  const pin = (): void => {
    const next = !pinned;
    setPinned(next);
    if (!next) feed({ type: "open", t: performance.now() });
    store.setSetting(PIN_KEY, next ? "1" : "0").catch((e: unknown) => console.error("Tilth: the pin could not be saved.", e));
  };

  // A pull from the window's left edge: a press on the rail that moves right.
  const pull = useRef<{ x: number; id: number } | undefined>(undefined);
  useEffect(() => {
    const move = (e: PointerEvent): void => {
      gone(e);
      // Let go where the page could not hear it, outside the window for one.
      if (intentRef.current.pressed && e.buttons === 0) feed({ type: "lift", t: performance.now() });
      if (!pull.current || e.pointerId !== pull.current.id) return;
      if (e.clientX - pull.current.x >= PULL_PX) {
        pull.current = undefined;
        feed({ type: "open", t: performance.now() });
      }
    };
    // A sidebar that slid in under a pressed button may never hear the pointer come or go, and would then stay out for good. So the window's own moves
    // tell it too: a pointer past its box, and on nothing of its own, has left.
    const gone = (e: PointerEvent): void => {
      const box = side.current;
      if (!box || !intentRef.current.inside || !intentOpen(intentRef.current) || e.clientX < box.offsetLeft + box.offsetWidth) return;
      if (e.target instanceof Node && (box.contains(e.target) || rail.current?.contains(e.target))) return;
      feed({ type: "leave", t: performance.now() });
    };
    // Out of the window there are no moves to tell of. A finger lifted counts as out of it too, and a tap in the sidebar is no reason to shut it.
    const out = (e: PointerEvent): void => {
      if (e.pointerType !== "touch" && intentRef.current.inside && intentOpen(intentRef.current)) feed({ type: "leave", t: performance.now() });
    };
    const up = (): void => {
      pull.current = undefined;
      feed({ type: "lift", t: performance.now() });
    };
    const page = document.documentElement;
    page.addEventListener("pointerleave", out);
    // A finger taps with no move before it.
    window.addEventListener("pointerdown", gone, true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      page.removeEventListener("pointerleave", out);
      window.removeEventListener("pointerdown", gone, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [feed]);

  const hover = {
    onPointerEnter: (e: PointerEvent) => {
      setByKeys(false);
      feed({ type: "enter", t: performance.now(), x: e.clientX, y: e.clientY });
    },
    onPointerMove: (e: PointerEvent) => {
      setByKeys(false);
      feed({ type: "move", t: performance.now(), x: e.clientX, y: e.clientY });
    },
    onPointerLeave: (e: PointerEvent) => {
      // From the rail onto the sidebar sliding out under the pointer (or back) is not leaving: Chrome may send the rail's leave after the sidebar's enter.
      const to = e.relatedTarget;
      if (to instanceof Node && (rail.current?.contains(to) || side.current?.contains(to))) return;
      // Nor is the rail turning inert as the sidebar opens, with the pointer still where the sidebar is sliding in (the garden shows there for a moment):
      // while it shows, only a pointer outside its box has left. Its layout box, not its sliding one.
      const box = side.current;
      const showing = pinnedRef.current || intentOpen(intentRef.current);
      if (showing && box && e.clientX >= 0 && e.clientX < box.offsetLeft + box.offsetWidth && e.clientY >= 0 && e.clientY < innerHeight) return;
      feed({ type: "leave", t: performance.now() });
    },
  };

  // ---- a click meant for the rail ----
  // Hover intent slides the sidebar out under a pointer resting on the rail, so a click a moment later would land on whatever row slid under it. While the
  // pointer has not moved since, a press in the rail's strip goes to the rail button that was there (see clickThrough).
  const through = useRef<RailAction | undefined>(undefined);
  const railUnder = (x: number, y: number): RailAction | undefined => {
    if (!clickThrough(opened.current, { x, y, t: performance.now() })) return undefined;
    for (const b of rail.current?.querySelectorAll<HTMLElement>("[data-rail]") ?? []) {
      const r = b.getBoundingClientRect();
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return b.dataset.rail as RailAction;
    }
    return undefined;
  };
  const runRail = (action: RailAction): void => {
    if (action === "home") p.home();
    else if (action === "settings") p.openSettings();
    else if (action === "collection") p.openCollection();
    else if (action === "inbox") p.openInbox();
    else if (action === "stats") p.openStats();
    else if (action === "rules") p.openRules();
    else if (action.startsWith("subject:")) p.openSubject(action.slice(8));
    // The opener: the sidebar it opens is already out.
  };

  /** A rail button's name shows beside it. The tip is fixed (the dots' list scrolls and would clip it), so it is told the button's height on the page. */
  const placeTip = (e: Event): void => {
    const button = e.target instanceof Element ? e.target.closest(".rail-btn") : null;
    const tip = button?.querySelector<HTMLElement>(".tip");
    if (!button || !tip) return;
    const r = button.getBoundingClientRect();
    tip.style.setProperty("--tip-y", `${Math.round(r.top + r.height / 2)}px`);
  };

  // ---- the lists ----
  const [editing, setEditing] = useState<Editing | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [showArchived, setShowArchived] = useState(false);
  const [notice, setNotice] = useState("");
  const [focusAfter, setFocusAfterState] = useState<FocusAfter | null>(null);
  const setFocusAfter = (key: string | null, at?: FocusAfter["at"]): void => setFocusAfterState(key === null ? null : { key, at });
  const list = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);

  // ---- the rail's own list ----
  const dots = useRef<HTMLUListElement>(null);
  /** Whether the rail's list runs on above or below what shows: each end fades only then, so a faded end always means more. */
  const [more, setMore] = useState({ up: false, down: false });
  const seeMore = useCallback(() => {
    const el = dots.current;
    if (!el) return;
    const up = el.scrollTop > 1;
    const down = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setMore((was) => (was.up === up && was.down === down ? was : { up, down }));
  }, []);
  useLayoutEffect(() => {
    const el = dots.current;
    if (!el) return;
    seeMore();
    const watch = new ResizeObserver(seeMore);
    watch.observe(el);
    return () => watch.disconnect();
  }, [seeMore, garden.subjects, garden.sections]);
  // The sidebar opens with its lists where the rail's are. Its rows have the rail's heights, so scrolled as far as the rail's list they stand on the
  // rail's lines; that holds what the pointer rests on in place. Opened from anywhere else (an icon, the keyboard, a pull) it starts at the top, where
  // its icons stand on the rail's.
  useLayoutEffect(() => {
    if (!open || !list.current || !dots.current) return;
    const at = opened.current;
    const box = dots.current.getBoundingClientRect();
    const onDots = at !== undefined && at.y >= box.top && at.y < box.bottom;
    list.current.scrollTop = onDots ? dots.current.scrollTop : 0;
  }, [open]);
  const [markY, setMarkY] = useState<number | null>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const justDragged = useRef(false);

  // A row added, renamed or moved is drawn anew (a moved one perhaps in another section): focus follows it once it is drawn where it belongs. A move waits
  // for the garden that has it in its new group and place, so focus is not put on the old row just before it is taken away.
  useEffect(() => {
    if (!focusAfter) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusAfter.key)}"]`);
    if (!row) return;
    const want = focusAfter.at;
    if (want) {
      if (focusAfter.key.startsWith("s:")) {
        const li = row.closest<HTMLElement>("[data-row]");
        const block = row.closest<HTMLElement>("[data-group]");
        if (!li || !block || (block.dataset.group || null) !== (want.group ?? null)) return;
        if ([...block.querySelectorAll("[data-row]")].indexOf(li) !== want.index) return;
      } else {
        const block = row.closest<HTMLElement>("[data-section]");
        if (!block || [...(list.current?.querySelectorAll("[data-section]") ?? [])].indexOf(block) !== want.index) return;
      }
    }
    row.focus();
    setFocusAfterState(null);
  }, [garden, focusAfter]);

  useLayoutEffect(() => {
    if (markY !== null) mark.current?.style.setProperty("--y", `${Math.round(markY)}px`);
  }, [markY]);

  const subjectById = (id: string): Subject | undefined => garden.subjects.find((s) => s.id === id);
  const sectionById = (id: string): Section | undefined => garden.sections.find((s) => s.id === id);
  const groupIds = groups.map((g) => ({ sectionId: g.section?.id ?? null, ids: g.subjects.map((s) => s.id) }));
  const sectionIds = groups.filter((g) => g.section).map((g) => (g.section as Section).id);

  const reorderSubjects = async (sectionId: string | null, ids: string[], moved: string): Promise<void> => {
    const ok = await attempt(() => store.reorder("subjects", ids, sectionId), setNotice);
    if (!ok) setFocusAfterState(null);
    if (ok) {
      const where = sectionId ? (sectionById(sectionId)?.name ?? "its section") : "No section";
      p.say(`${subjectById(moved)?.name ?? "Subject"} moved to place ${ids.indexOf(moved) + 1} in ${where}.`);
    }
  };
  const reorderSections = async (ids: string[], moved: string): Promise<void> => {
    const ok = await attempt(() => store.reorder("sections", ids), setNotice);
    if (!ok) setFocusAfterState(null);
    if (ok) p.say(`${sectionById(moved)?.name ?? "Section"} moved to place ${ids.indexOf(moved) + 1}.`);
  };

  /** Where a drag at clientY would drop, and the drop marker's place in the list's own coordinates. */
  const aim = (d: Drag, clientY: number): { group: string | null; index: number; y: number } | undefined => {
    const box = list.current;
    if (!box) return undefined;
    const top = box.getBoundingClientRect().top - box.scrollTop;
    const spanOf = (el: Element, id: string): Span => {
      const r = el.getBoundingClientRect();
      return { id, top: r.top, bottom: r.bottom };
    };
    if (d.kind === "subject") {
      const blocks = [...box.querySelectorAll<HTMLElement>("[data-group]")];
      const at = groupAt(
        blocks.map((b) => b.getBoundingClientRect()),
        clientY,
      );
      if (at < 0) return undefined;
      const block = blocks[at];
      const rows = [...block.querySelectorAll<HTMLElement>("[data-row]")].filter((r) => r.dataset.row !== d.id);
      const shut = block.querySelector<HTMLElement>("[data-rows]");
      // A collapsed section shows no rows: a drop on it goes last, and the marker sits under its heading.
      if (!shut || shut.hidden) {
        const head = block.querySelector(".group-head")?.getBoundingClientRect() ?? block.getBoundingClientRect();
        return { group: block.dataset.group || null, index: rows.length, y: head.bottom - top };
      }
      const spans = rows.map((r) => spanOf(r, r.dataset.row ?? ""));
      const index = dropIndex(spans, clientY);
      const y = index < spans.length ? spans[index].top : spans.length ? spans[spans.length - 1].bottom : shut.getBoundingClientRect().top;
      return { group: block.dataset.group || null, index, y: y - top };
    }
    const blocks = [...box.querySelectorAll<HTMLElement>("[data-section]")].filter((b) => b.dataset.section !== d.id);
    const spans = blocks.map((b) => spanOf(b, b.dataset.section ?? ""));
    const index = dropIndex(spans, clientY);
    const y = index < spans.length ? spans[index].top : spans.length ? spans[spans.length - 1].bottom : 0;
    return { group: null, index, y: y - top };
  };

  // The drag's window listeners, and the autoscroll loop while the pointer is near the list's top or bottom.
  const scrolling = useRef(0);
  /** Takes the drag's window listeners off. */
  const dragOff = useRef<(() => void) | undefined>(undefined);
  const endDrag = (): void => {
    dragOff.current?.();
    dragOff.current = undefined;
    drag.current = undefined;
    cancelAnimationFrame(scrolling.current);
    scrolling.current = 0;
    setDragging(false);
    setMarkY(null);
  };
  /** Escape mid-drag: nothing moves, and the click that the release makes is not a click on the row. */
  const cancelDrag = (): void => {
    endDrag();
    justDragged.current = true;
    const clear = (): void => {
      window.removeEventListener("pointerup", clear, true);
      setTimeout(() => (justDragged.current = false), 0);
    };
    window.addEventListener("pointerup", clear, true);
  };
  useEscape(dragging, cancelDrag);
  /** Whether a pointer is over the sidebar's lists: off them (over the garden, out of the window), a drop does nothing. */
  const overList = (x: number, y: number): boolean => {
    const r = side.current?.getBoundingClientRect();
    return r !== undefined && x >= r.left && x < r.right && y >= 0 && y < innerHeight;
  };
  const track = (d: Drag): void => {
    const aimed = overList(d.lastX, d.lastY) ? aim(d, d.lastY) : undefined;
    d.target = aimed && { group: aimed.group, index: aimed.index };
    setMarkY(aimed ? aimed.y : null);
  };
  const autoscroll = (): void => {
    const d = drag.current;
    const box = list.current;
    if (!d?.active || !box) return;
    const r = box.getBoundingClientRect();
    const up = r.top + SCROLL_EDGE - d.lastY;
    const down = d.lastY - (r.bottom - SCROLL_EDGE);
    const step = up > 0 ? -Math.min(SCROLL_MAX, up / 2) : down > 0 ? Math.min(SCROLL_MAX, down / 2) : 0;
    if (step !== 0) {
      box.scrollTop += step;
      track(d);
    }
    scrolling.current = requestAnimationFrame(autoscroll);
  };
  const startPress = (kind: "subject" | "section", id: string, e: PointerEvent): void => {
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    drag.current = { kind, id, pointer: e.pointerId, x: e.clientX, y: e.clientY, active: false, lastX: e.clientX, lastY: e.clientY };
    const move = (ev: PointerEvent): void => {
      const d = drag.current;
      if (!d || ev.pointerId !== d.pointer) return;
      if (!d.active) {
        if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) < DRAG_PX) return;
        d.active = true;
        setDragging(true);
        setMenu(null);
        scrolling.current = requestAnimationFrame(autoscroll);
      }
      ev.preventDefault();
      d.lastX = ev.clientX;
      d.lastY = ev.clientY;
      track(d);
    };
    const up = (ev: PointerEvent): void => {
      const d = drag.current;
      if (!d || ev.pointerId !== d.pointer) return;
      if (d.active && ev.type === "pointerup" && d.target && overList(ev.clientX, ev.clientY)) {
        justDragged.current = true;
        // The click that follows the drag's pointerup is not a click on the row.
        setTimeout(() => (justDragged.current = false), 0);
        const t = d.target;
        if (d.kind === "subject") {
          const ids = groupIds.find((g) => g.sectionId === t.group)?.ids ?? [];
          const next = placeAt(ids, d.id, t.index);
          const from = subjectById(d.id)?.sectionId ?? null;
          if (from !== t.group || next.join() !== ids.join()) void reorderSubjects(t.group, next, d.id);
        } else {
          const next = placeAt(sectionIds, d.id, t.index);
          if (next.join() !== sectionIds.join()) void reorderSections(next, d.id);
        }
      }
      endDrag();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    dragOff.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  };
  useEffect(
    () => () => {
      cancelAnimationFrame(scrolling.current);
      dragOff.current?.();
    },
    [],
  );

  const keySort = (kind: "subject" | "section", id: string, e: KeyboardEvent): void => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const delta = e.key === "ArrowUp" ? -1 : 1;
    if (kind === "subject") {
      const move = stepSubject(groupIds, id, delta);
      if (!move) return;
      setFocusAfter(`s:${id}`, { group: move.sectionId, index: move.ids.indexOf(id) });
      void reorderSubjects(move.sectionId, move.ids, id);
    } else {
      const next = stepSection(sectionIds, id, delta);
      if (!next) return;
      setFocusAfter(`g:${id}`, { index: next.indexOf(id) });
      void reorderSections(next, id);
    }
  };

  const openMenu = (kind: "subject" | "section", id: string, e: MouseEvent, fromButton: boolean): void => {
    e.preventDefault();
    const el = e.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    const r = el?.getBoundingClientRect();
    const at = fromButton && r ? { x: r.right - 4, y: r.bottom + 2 } : { x: e.clientX, y: e.clientY };
    setNotice("");
    setMenu({ kind, id, at, trigger: el });
  };
  const closeMenu = (refocus: boolean): void => {
    const trigger = menu?.trigger;
    setMenu(null);
    if (!refocus) return;
    if (trigger?.isConnected) trigger.focus();
    // Its row is gone (or not drawn): focus stays in the sidebar rather than being lost to the page.
    else side.current?.querySelector<HTMLElement>(".row-main")?.focus();
  };

  // ---- rows ----
  const subjectRow = (s: Subject) => {
    if (editing?.kind === "rename-subject" && editing.id === s.id) {
      return (
        <li key={s.id} class="srow editing" data-row={s.id}>
          <Dot color={s.color} />
          <InlineInput
            label={`New name for ${s.name}`}
            initial={s.name}
            onSave={async (name) => {
              await store.updateSubject(s.id, { name });
              setEditing(null);
              setFocusAfter(`s:${s.id}`);
            }}
            onCancel={() => {
              setEditing(null);
              setFocusAfter(`s:${s.id}`);
            }}
          />
        </li>
      );
    }
    const studying = running === s.id;
    const menuOpen = menu?.kind === "subject" && menu.id === s.id;
    return (
      <li key={s.id} class={["srow", dragging && drag.current?.id === s.id ? "lifted" : "", studying ? "now" : ""].filter(Boolean).join(" ")} data-row={s.id}>
        <button
          type="button"
          class={p.panel?.kind === "subject" && p.panel.id === s.id ? "row-main current" : "row-main"}
          data-focus-key={`s:${s.id}`}
          aria-label={`${s.name}, ${minutesText(s.minutes7d)} this week${studying ? ", studying now" : ""}. ${altWord(onMac())} and arrow keys move it.`}
          onPointerDown={(e) => startPress("subject", s.id, e)}
          onClick={() => {
            if (!justDragged.current) p.openSubject(s.id);
          }}
          onKeyDown={(e) => keySort("subject", s.id, e)}
          onContextMenu={(e) => openMenu("subject", s.id, e, false)}
        >
          <Dot color={s.color} />
          <span class="row-label" dir="auto">{s.name}</span>
          <span class={studying ? "row-fig now" : "row-fig"}>{studying ? "now" : minutesText(s.minutes7d)}</span>
        </button>
        <button
          type="button"
          class={menuOpen ? "more open" : "more"}
          aria-label={`More for ${s.name}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => openMenu("subject", s.id, e, true)}
        >
          <Icon name="more" />
        </button>
      </li>
    );
  };

  const addSubjectRow = (section: string | null) =>
    editing?.kind === "add-subject" && editing.section === section ? (
      <li class="srow editing" key="add">
        <span class="dot ring" aria-hidden="true" />
        <InlineInput
          label={section ? `New subject in ${sectionById(section)?.name ?? "this section"}` : "New subject"}
          placeholder="Subject name"
          onSave={async (name) => {
            const made = await store.createSubject(name, section);
            setEditing(null);
            setFocusAfter(`s:${made.id}`);
          }}
          onCancel={() => setEditing(null)}
        />
      </li>
    ) : null;

  const sectionBlock = (section: Section, subjects: Subject[]) => {
    const shut = collapsed.has(section.id);
    const menuOpen = menu?.kind === "section" && menu.id === section.id;
    const renaming = editing?.kind === "rename-section" && editing.id === section.id;
    return (
      <div key={section.id} class={dragging && drag.current?.id === section.id ? "group lifted" : "group"} data-group={section.id} data-section={section.id}>
        <div class="group-head">
          {renaming ? (
            <InlineInput
              label={`New name for ${section.name}`}
              initial={section.name}
              class="head-input"
              onSave={async (name) => {
                await store.renameSection(section.id, name);
                setEditing(null);
                setFocusAfter(`g:${section.id}`);
              }}
              onCancel={() => {
                setEditing(null);
                setFocusAfter(`g:${section.id}`);
              }}
            />
          ) : (
            <button
              type="button"
              class="head-main"
              data-focus-key={`g:${section.id}`}
              aria-expanded={!shut}
              aria-label={`${section.name}, ${subjects.length} ${subjects.length === 1 ? "subject" : "subjects"}. ${altWord(onMac())} and arrow keys move it.`}
              onPointerDown={(e) => startPress("section", section.id, e)}
              onClick={() => {
                if (justDragged.current) return;
                const next = new Set(collapsed);
                if (shut) next.delete(section.id);
                else next.add(section.id);
                setCollapsed(next);
              }}
              onKeyDown={(e) => keySort("section", section.id, e)}
              onContextMenu={(e) => openMenu("section", section.id, e, false)}
            >
              <Icon name="chev" />
              <span class="row-label" dir="auto">{section.name}</span>
            </button>
          )}
          {!renaming && (
            <>
              <button
                type="button"
                class="more"
                aria-label={`Add subject to ${section.name}`}
                onClick={() => {
                  if (shut) {
                    const next = new Set(collapsed);
                    next.delete(section.id);
                    setCollapsed(next);
                  }
                  setEditing({ kind: "add-subject", section: section.id });
                }}
              >
                <Icon name="plus" />
              </button>
              <button
                type="button"
                class={menuOpen ? "more open" : "more"}
                aria-label={`More for ${section.name}`}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={(e) => openMenu("section", section.id, e, true)}
              >
                <Icon name="more" />
              </button>
            </>
          )}
        </div>
        <ul class="rows" data-rows hidden={shut}>
          {subjects.map(subjectRow)}
          {addSubjectRow(section.id)}
        </ul>
        {!shut && subjects.length === 0 && !(editing?.kind === "add-subject" && editing.section === section.id) && <p class="empty">No subjects yet</p>}
      </div>
    );
  };

  const loose = groups[groups.length - 1];
  const hasSections = groups.length > 1;
  const day = topLine(garden.today, garden.streak);

  return (
    <>
      <nav ref={rail} class="rail" aria-label="Tilth" inert={open} {...hover} onPointerOver={placeTip} onFocusIn={placeTip} onPointerDown={(e) => {
          pull.current = { x: e.clientX, id: e.pointerId };
          if (e.button === 0) feed({ type: "press", t: performance.now() });
        }}>
        <button
          ref={opener}
          type="button"
          class="rail-btn opener"
          aria-label={open ? "Close sidebar" : "Open sidebar"}
          aria-expanded={open}
          aria-controls="sidebar"
          data-rail="opener"
          onClick={() => (open ? close(true) : openByKeys())}
        >
          <span class="mark" aria-hidden="true">
            \|/
          </span>
        </button>
        {/* Today against its goal, as a few cells: the same slot the sidebar's own line takes, so the rows under it never move as it slides out. The
            top line and the sidebar say the figures. */}
        <span class={garden.today.streakDay ? "rail-goal met" : "rail-goal"} aria-hidden="true">
          <Meter cells={RAIL_CELLS} on={meterCells(garden.today, RAIL_CELLS)} />
        </span>
        <button type="button" id="home" class="rail-btn" aria-label="Back to the tree" data-rail="home" onClick={p.home}>
          <Icon name="garden" />
          <span class="tip" aria-hidden="true">
            Back to the tree
          </span>
        </button>
        <button
          type="button"
          class={p.panel?.kind === "inbox" ? "rail-btn current" : "rail-btn"}
          aria-label={inboxLabel}
          data-rail="inbox"
          onClick={p.openInbox}
        >
          <Icon name="inbox" />
          {badge && (
            <span class="badge" aria-hidden="true">
              {badge}
            </span>
          )}
          <span class="tip" aria-hidden="true">
            {inboxLabel}
          </span>
        </button>
        <button type="button" class={p.panel?.kind === "stats" ? "rail-btn current" : "rail-btn"} aria-label="Stats" data-rail="stats" onClick={p.openStats}>
          <Icon name="stats" />
          <span class="tip" aria-hidden="true">
            Stats
          </span>
        </button>
        <button
          type="button"
          class={p.panel?.kind === "collection" ? "rail-btn current" : "rail-btn"}
          aria-label="Collection"
          data-rail="collection"
          onClick={p.openCollection}
        >
          <Icon name="collection" />
          <span class="tip" aria-hidden="true">
            Collection
          </span>
        </button>
        <button type="button" class={p.panel?.kind === "rules" ? "rail-btn current" : "rail-btn"} aria-label="Rules" data-rail="rules" onClick={p.openRules}>
          <Icon name="rules" />
          <span class="tip" aria-hidden="true">
            Rules
          </span>
        </button>
        <span class="rail-rule" aria-hidden="true" />
        {/* The sidebar's lists, drawn slim: each section's arrow and each subject's dot stand on the line they have there (shell.css keeps the heights
            in step), so the sidebar opens with every name beside a mark that did not move. A section shut in the sidebar still shows its subjects here. */}
        <div class={["rail-list", more.up ? "more-up" : "", more.down ? "more-down" : ""].filter(Boolean).join(" ")}>
          <ul class="rail-dots" aria-label="Subjects" ref={dots} onScroll={seeMore}>
            {groups.map((g) => {
              if (g.section === null && g.subjects.length === 0) return null;
              return (
                <Fragment key={g.section?.id ?? ""}>
                  {hasSections && (
                    <li class="rail-sec" aria-hidden="true">
                      {g.section ? <Icon name="chev" /> : <span class="rail-loose" />}
                    </li>
                  )}
                  {g.subjects.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        class={[
                          "rail-btn dot-btn",
                          running === s.id ? "now" : "",
                          p.panel?.kind === "subject" && p.panel.id === s.id ? "current" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        aria-label={running === s.id ? `${s.name}, studying now` : s.name}
                        data-rail={`subject:${s.id}`}
                        onClick={() => p.openSubject(s.id)}
                      >
                        <Disc color={s.color} text={shortName(s.name)} />
                        <span class="tip" aria-hidden="true">
                          {s.name}
                        </span>
                      </button>
                    </li>
                  ))}
                  {g.section && g.subjects.length === 0 && <li class="rail-none" aria-hidden="true" />}
                </Fragment>
              );
            })}
          </ul>
        </div>
        <button type="button" class={p.panel?.kind === "settings" ? "rail-btn current" : "rail-btn"} aria-label="Settings" data-rail="settings" onClick={p.openSettings}>
          <Icon name="settings" />
          <span class="tip" aria-hidden="true">
            Settings
          </span>
        </button>
      </nav>

      <aside
        ref={side}
        id="sidebar"
        class={open ? "sidebar open" : "sidebar"}
        aria-label="Sidebar"
        inert={!open}
        {...hover}
        onPointerDownCapture={(e) => {
          through.current = e.isPrimary && e.button === 0 ? railUnder(e.clientX, e.clientY) : undefined;
          if (through.current) e.stopPropagation();
        }}
        onClickCapture={(e) => {
          const action = through.current;
          through.current = undefined;
          // Only the pointer's own click: a key's click (detail 0) on a focused row is never sent to the rail.
          if (!action || e.detail === 0) return;
          e.stopPropagation();
          e.preventDefault();
          runRail(action);
        }}
        onKeyDown={(e) => {
          // Shift+Tab off the first control leaves the sidebar the way Tab off the last does: it shuts and focus goes back to the opener (otherwise focus
          // would leave the page's controls with the sidebar still covering the garden).
          if (e.key !== "Tab" || !e.shiftKey || pinned || !(e.target instanceof Element)) return;
          if (e.target.closest(".menu") || e.target !== side.current?.querySelector("button")) return;
          e.preventDefault();
          close(true);
        }}
        onFocusIn={(e) => setInputFocused(e.target instanceof HTMLInputElement)}
        onFocusOut={(e) => {
          const to = e.relatedTarget;
          setInputFocused(to instanceof HTMLInputElement && side.current?.contains(to) === true);
          // Keyboard users who tab out of it leave it shut behind them; a menu of its own does not count as out.
          const inside = to instanceof Node && (side.current?.contains(to) || (to instanceof Element && to.closest(".menu")));
          if (byKeysRef.current && !pinned && to !== null && !inside && !intentRef.current.inside) close(false);
        }}
      >
        <div class="side-top">
          <span class="brand">
            <span class="mark" aria-hidden="true">
              \|/
            </span>
            Tilth
          </span>
          <button type="button" class={pinned ? "icon-btn pinned" : "icon-btn"} aria-pressed={pinned} aria-label="Keep the sidebar open" title="Keep the sidebar open" onClick={pin}>
            <Icon name="pin" />
          </button>
          <button
            type="button"
            class="icon-btn"
            aria-label="Close sidebar"
            title="Close sidebar"
            onClick={() => {
              if (pinned) {
                setPinned(false);
                store.setSetting(PIN_KEY, "0").catch((e: unknown) => console.error("Tilth: the pin could not be saved.", e));
              }
              close(true);
            }}
          >
            <Icon name="close" />
          </button>
        </div>

        {/* Today against its goal (the mockup's sidebar): the figures in words, and the meter that the rail shows alone. */}
        <p class={garden.today.streakDay ? "side-goal met" : "side-goal"}>
          <span class="side-goal-label">Today</span>
          <span class="side-goal-fig">{day.day}</span>
          <Meter cells={SIDE_CELLS} on={meterCells(garden.today, SIDE_CELLS)} />
        </p>

        <div class="side-scroll" ref={list}>
          <ul class="nav">
            <li>
              <button type="button" class="row-main nav-row" aria-label="Garden, back to the tree" onClick={p.home}>
                <Icon name="garden" />
                <span class="row-label">Garden</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                class={p.panel?.kind === "inbox" ? "row-main nav-row current" : "row-main nav-row"}
                aria-label={inboxLabel}
                onClick={p.openInbox}
              >
                <Icon name="inbox" />
                <span class="row-label">Inbox</span>
                {badge && (
                  <span class="count" aria-hidden="true">
                    {badge}
                  </span>
                )}
              </button>
            </li>
            <li>
              <button type="button" class={p.panel?.kind === "stats" ? "row-main nav-row current" : "row-main nav-row"} onClick={p.openStats}>
                <Icon name="stats" />
                <span class="row-label">Stats</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                class={p.panel?.kind === "collection" ? "row-main nav-row current" : "row-main nav-row"}
                onClick={p.openCollection}
              >
                <Icon name="collection" />
                <span class="row-label">Collection</span>
              </button>
            </li>
            <li>
              <button type="button" class={p.panel?.kind === "rules" ? "row-main nav-row current" : "row-main nav-row"} onClick={p.openRules}>
                <Icon name="rules" />
                <span class="row-label">Rules</span>
              </button>
            </li>
          </ul>

          <div class="lists-head">
            <h2>Subjects</h2>
            <span>this week</span>
          </div>
          {notice && (
            <p class="side-notice" role="alert">
              {notice}
            </p>
          )}

          <div class="lists">
            {groups.slice(0, -1).map((g) => sectionBlock(g.section as Section, g.subjects))}
            <div class="group loose" data-group="">
              {hasSections && (
                <div class="group-head">
                  <span class="loose-head">No section</span>
                </div>
              )}
              <ul class="rows" data-rows>
                {loose.subjects.map(subjectRow)}
                {addSubjectRow(null)}
              </ul>
              {!hasSections && loose.subjects.length === 0 && editing?.kind !== "add-subject" && <p class="empty">No subjects yet</p>}
            </div>
            {markY !== null && <div class="drop-mark" ref={mark} aria-hidden="true" />}
          </div>

          <ul class="adds">
            <li>
              {editing?.kind === "add-section" ? (
                <InlineInput
                  label="New section"
                  placeholder="Section name"
                  onSave={async (name) => {
                    const made = await store.createSection(name);
                    setEditing(null);
                    setFocusAfter(`g:${made.id}`);
                  }}
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <button type="button" class="row-main add" onClick={() => setEditing({ kind: "add-subject", section: null })}>
                  <Icon name="plus" />
                  <span class="row-label">Add subject</span>
                </button>
              )}
            </li>
            {editing?.kind !== "add-section" && (
              <li>
                <button type="button" class="row-main add" onClick={() => setEditing({ kind: "add-section" })}>
                  <Icon name="plus" />
                  <span class="row-label">Add section</span>
                </button>
              </li>
            )}
          </ul>

          {archived.length > 0 && (
            <div class="archived">
              <button type="button" class="row-main arch-head" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}>
                <Icon name="chev" />
                <span class="row-label">Archived</span>
                <span class="row-fig">{archived.length}</span>
              </button>
              {showArchived && (
                <ul class="rows">
                  {archived.map((s) => {
                    const menuOpen = menu?.kind === "subject" && menu.id === s.id;
                    if (editing?.kind === "rename-subject" && editing.id === s.id) return subjectRow(s);
                    return (
                      <li key={s.id} class="srow">
                        <button
                          type="button"
                          class="row-main"
                          data-focus-key={`s:${s.id}`}
                          aria-label={`${s.name}, archived`}
                          onClick={() => p.openSubject(s.id)}
                          onContextMenu={(e) => openMenu("subject", s.id, e, false)}
                        >
                          <Dot color={s.color} />
                          <span class="row-label" dir="auto">{s.name}</span>
                        </button>
                        <button
                          type="button"
                          class={menuOpen ? "more open" : "more"}
                          aria-label={`More for ${s.name}`}
                          aria-haspopup="menu"
                          aria-expanded={menuOpen}
                          onClick={(e) => openMenu("subject", s.id, e, true)}
                        >
                          <Icon name="more" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
        <div class="side-foot">
          <button type="button" class={p.panel?.kind === "settings" ? "row-main nav-row current" : "row-main nav-row"} onClick={p.openSettings}>
            <Icon name="settings" />
            <span class="row-label">Settings</span>
          </button>
        </div>
      </aside>

      {menu?.kind === "subject" && subjectById(menu.id) && (
        <SubjectMenu
          subject={subjectById(menu.id) as Subject}
          garden={garden}
          at={menu.at}
          running={running}
          onClose={closeMenu}
          onRename={() => {
            setMenu(null);
            setEditing({ kind: "rename-subject", id: menu.id });
          }}
          say={p.say}
        />
      )}
      {menu?.kind === "section" && sectionById(menu.id) && (
        <SectionMenu
          section={sectionById(menu.id) as Section}
          at={menu.at}
          onClose={closeMenu}
          onRename={() => {
            setMenu(null);
            setEditing({ kind: "rename-section", id: menu.id });
          }}
          say={p.say}
        />
      )}
    </>
  );
}

// ---- menus ----

interface SubjectMenuProps {
  subject: Subject;
  garden: Garden;
  at: { x: number; y: number };
  running: string | null;
  onClose(refocus: boolean): void;
  onRename(): void;
  say(text: string): void;
}

/** A subject's menu: Start, Rename, Colour, Move to section, Merge into, Archive or Unarchive, Delete. Choices that need more open a view in place. */
function SubjectMenu(p: SubjectMenuProps) {
  const s = p.subject;
  const [view, setView] = useState<string>("main");
  const [error, setError] = useState("");
  const act = async (run: () => Promise<unknown>, said?: string): Promise<void> => {
    setError("");
    if (await attempt(run, setError)) {
      if (said) p.say(said);
      p.onClose(true);
    }
  };
  const others = p.garden.subjects.filter((o) => o.id !== s.id && !o.archived);
  const sections = [...p.garden.sections].sort((a, b) => a.sort - b.sort);
  const into = view.startsWith("merge:") ? p.garden.subjects.find((o) => o.id === view.slice(6)) : undefined;
  const isRunning = p.running === s.id;

  let body;
  if (view === "colour") {
    body = (
      <>
        <p class="menu-title">Colour for {s.name}</p>
        <div class="swatches">
          {PIGMENTS.map((c, i) => (
            <Swatch
              key={c}
              color={c}
              name={PIGMENT_NAMES[i]}
              checked={c.toLowerCase() === s.color.toLowerCase()}
              onPick={() => void act(() => store.updateSubject(s.id, { color: c }), `${s.name} is now ${PIGMENT_NAMES[i]}.`)}
            />
          ))}
        </div>
      </>
    );
  } else if (view === "move") {
    body = (
      <>
        <p class="menu-title">Move {s.name} to</p>
        {sections.map((g) => (
          <button
            key={g.id}
            type="button"
            role="menuitemradio"
            aria-checked={s.sectionId === g.id}
            class="mi"
            onClick={() => void act(() => store.updateSubject(s.id, { sectionId: g.id }), `${s.name} moved to ${g.name}.`)}
          >
            {g.name}
          </button>
        ))}
        <button
          type="button"
          role="menuitemradio"
          aria-checked={s.sectionId === null}
          class="mi"
          onClick={() => void act(() => store.updateSubject(s.id, { sectionId: null }), `${s.name} moved out of its section.`)}
        >
          No section
        </button>
      </>
    );
  } else if (view === "merge") {
    body = (
      <>
        <p class="menu-title">Merge {s.name} into</p>
        {others.length === 0 && <p class="menu-note">There is no other subject to merge into.</p>}
        {others.map((o) => (
          <button key={o.id} type="button" role="menuitem" class="mi" onClick={() => setView(`merge:${o.id}`)}>
            <Dot color={o.color} />
            {o.name}
          </button>
        ))}
      </>
    );
  } else if (into) {
    body = (
      <>
        <p class="menu-note">
          Merge {s.name} into {into.name}? Its sessions and wood move to {into.name}, and {s.name} goes to Recently removed.
        </p>
        <button type="button" role="menuitem" class="mi strong" onClick={() => void act(() => store.mergeSubjects(s.id, into.id), `${s.name} merged into ${into.name}.`)}>
          Merge
        </button>
        <button type="button" role="menuitem" class="mi" onClick={() => setView("merge")}>
          Cancel
        </button>
      </>
    );
  } else if (view === "delete") {
    body = (
      <>
        <p class="menu-note">Delete {s.name}? Its wood stays on the tree. You can restore it from Settings.</p>
        <button type="button" role="menuitem" class="mi strong" onClick={() => void act(() => store.deleteSubject(s.id), `${s.name} deleted.`)}>
          Delete
        </button>
        <button type="button" role="menuitem" class="mi" onClick={() => setView("main")}>
          Cancel
        </button>
      </>
    );
  } else {
    body = (
      <>
        {!s.archived && (
          <button
            type="button"
            role="menuitem"
            class="mi"
            disabled={p.running !== null}
            title={p.running !== null ? "A session is running." : undefined}
            onClick={() => void act(() => store.startSession(s.id), `Started ${s.name}.`)}
          >
            Start
          </button>
        )}
        <button type="button" role="menuitem" class="mi" onClick={p.onRename}>
          Rename
        </button>
        <button type="button" role="menuitem" class="mi" aria-haspopup="true" onClick={() => setView("colour")}>
          Colour...
        </button>
        {!s.archived && (
          <button type="button" role="menuitem" class="mi" aria-haspopup="true" onClick={() => setView("move")}>
            Move to section...
          </button>
        )}
        <button type="button" role="menuitem" class="mi" aria-haspopup="true" disabled={isRunning} onClick={() => setView("merge")}>
          Merge into...
        </button>
        <button
          type="button"
          role="menuitem"
          class="mi"
          disabled={isRunning && !s.archived}
          onClick={() => void act(() => store.archiveSubject(s.id, !s.archived), s.archived ? `${s.name} unarchived.` : `${s.name} archived.`)}
        >
          {s.archived ? "Unarchive" : "Archive"}
        </button>
        <button type="button" role="menuitem" class="mi" disabled={isRunning} onClick={() => setView("delete")}>
          Delete...
        </button>
        {isRunning && <p class="menu-note">Stop the session to merge, archive or delete it.</p>}
      </>
    );
  }
  return (
    <Menu label={`${s.name} menu`} at={p.at} view={view} onClose={p.onClose}>
      {body}
      {error && (
        <p class="menu-error" role="alert">
          {error}
        </p>
      )}
    </Menu>
  );
}

function Swatch({ color, name, checked, onPick }: { color: string; name: string; checked: boolean; onPick(): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    ref.current?.style.setProperty("--c", uiColorOf(color));
  }, [color]);
  return (
    <button ref={ref} type="button" role="menuitemradio" aria-checked={checked} aria-label={name} title={name} class="swatch" onClick={onPick}>
      <span aria-hidden="true">{checked ? "\u25cf" : ""}</span>
    </button>
  );
}

function SectionMenu(p: { section: Section; at: { x: number; y: number }; onClose(refocus: boolean): void; onRename(): void; say(text: string): void }) {
  const [view, setView] = useState("main");
  const [error, setError] = useState("");
  const g = p.section;
  return (
    <Menu label={`${g.name} menu`} at={p.at} view={view} onClose={p.onClose}>
      {view === "delete" ? (
        <>
          <p class="menu-note">Delete {g.name}? Its subjects stay, in no section. You can restore it from Settings.</p>
          <button
            type="button"
            role="menuitem"
            class="mi strong"
            onClick={() =>
              void attempt(() => store.deleteSection(g.id), setError).then((ok) => {
                if (!ok) return;
                p.say(`${g.name} deleted.`);
                p.onClose(false);
              })
            }
          >
            Delete
          </button>
          <button type="button" role="menuitem" class="mi" onClick={() => setView("main")}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <button type="button" role="menuitem" class="mi" onClick={p.onRename}>
            Rename
          </button>
          <button type="button" role="menuitem" class="mi" onClick={() => setView("delete")}>
            Delete...
          </button>
        </>
      )}
      {error && (
        <p class="menu-error" role="alert">
          {error}
        </p>
      )}
    </Menu>
  );
}

