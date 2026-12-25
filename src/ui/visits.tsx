// The first and returning visits (spec 2.11 "How P7 fills Settings and the first and returning visits"): the what's-new card, the tour and the
// recovery page. Each is a .card as onboarding is (bits.tsx); their words, order and places are decided in visits-rules.ts, which check:shell asserts.
// CSP: places go in through CSS custom properties and the scrim's shape through the CSSOM, never a style attribute.

import "./visits.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type Garden, type Recover, type Recovery, store, type WhatsNew } from "../state/store";
import { Dot, Icon, Steps, useEscape } from "./bits";
import type { GardenHost } from "./host";
import {
  around,
  besidePlaces,
  type Box,
  cornerPlaces,
  failureText,
  fitted,
  moreText,
  type NewsLine,
  NEWS_SHAPES,
  newsEntrance,
  newsOf,
  newsSaid,
  newsWaiting,
  placeCard,
  type RecoveryChoice,
  recoveryView,
  scrimShape,
  TOUR_DONE,
  tourMove,
  tourSaid,
  tourSteps,
  type TourTarget,
  workingCells,
  workingText,
} from "./visits-rules";

// ---- shared ----

/** The window's size in CSS px, kept current. */
function useWindow(): { w: number; h: number } {
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const read = (): void => setSize((s) => (s.w === window.innerWidth && s.h === window.innerHeight ? s : { w: window.innerWidth, h: window.innerHeight }));
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return size;
}

/** Whether the garden is in sight (the window up, the garden open), kept current. What measures the page again and again rests while it is not. */
function useSight(host: GardenHost): boolean {
  const [sight, setSight] = useState(host.inSight);
  useEffect(() => {
    setSight(host.inSight);
    return host.onSight(setSight);
  }, [host]);
  return sight;
}

const boxOf = (el: Element | null): Box | undefined => {
  if (!el) return undefined;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : undefined;
};

/** Puts a box's place and size on an element as --x, --y, --w and --h. */
function setBox(el: HTMLElement | null, box: { x: number; y: number; w?: number; h?: number }): void {
  if (!el) return;
  el.style.setProperty("--x", `${Math.round(box.x)}px`);
  el.style.setProperty("--y", `${Math.round(box.y)}px`);
  if (box.w !== undefined) el.style.setProperty("--w", `${Math.round(box.w)}px`);
  if (box.h !== undefined) el.style.setProperty("--h", `${Math.round(box.h)}px`);
}

/** Where focus goes when a card that held it closes: back where it came from, else the composer, else the rail. */
function giveFocusBack(before: Element | null): void {
  // Nothing had focus: the page itself is no place to give it back to.
  const from = before === document.body ? null : before;
  for (const to of [from, document.querySelector(".composer-box input, .composer-box button"), document.querySelector('[data-rail="opener"]')]) {
    if (!(to instanceof HTMLElement) || !to.isConnected || to.closest("[inert]")) continue;
    to.focus({ preventScroll: true });
    if (document.activeElement === to) return;
  }
}

/** Tab in a card that holds the keyboard: round its own buttons, never out to the page behind it. */
function tabRound(card: HTMLElement | null, e: KeyboardEvent): void {
  if (e.key !== "Tab") return;
  const stops = [...(card?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
  const i = stops.indexOf(document.activeElement as HTMLElement);
  e.preventDefault();
  // From the card itself (no button has focus yet), Tab goes to the first and Shift+Tab to the last.
  const next = i < 0 ? (e.shiftKey ? stops.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length;
  stops[next]?.focus();
}

const typing = (el: Element | null): boolean => el instanceof HTMLElement && el.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
/** Whether focus is in a panel: one asked for while the garden was still opening (Settings from the app's menu) keeps the keyboard, as typing does. */
const inPanel = (el: Element | null): boolean => el !== null && el.closest(".panel") !== null;

// ---- the what's-new card ----

/** Clear space kept between the card and the tree, and between the card and the window's furniture, in CSS px. */
const NEWS_GAP = 10;
const EDGE = 14;
/** Under the top line there is room for its note (a plant, a goal met), so a card in an upper corner starts below both. */
const UNDER_TOP = 78;

/** The part of the window the garden leaves free for a card: right of the rail (or of a pinned sidebar), under the top line, above the composer. */
function freeRoom(win: { w: number; h: number }): Box {
  const pinned = document.documentElement.hasAttribute("data-side-pinned") ? boxOf(document.querySelector(".sidebar")) : undefined;
  const rail = pinned ?? boxOf(document.querySelector(".rail"));
  const composer = boxOf(document.querySelector(".composer"));
  const left = (rail ? rail.x + rail.w : 0) + EDGE - 4;
  const top = document.querySelector(".topline") ? UNDER_TOP : EDGE;
  const bottom = composer ? composer.y - EDGE + 2 : win.h - EDGE;
  return { x: left, y: top, w: win.w - EDGE - left, h: bottom - top };
}

const GLYPH: Record<NewsLine["kind"], string> = { plant: "\u25c6", branch: "\u25cf", animals: "\u25c7", decor: "\u25c7", freeze: "\u25c7", streak: "\u2573" };

/**
 * What changed while the garden was out of sight. It stands in a corner the tree does not reach, by the tree as it is drawn over a whole drift of
 * the view, and waits out of sight while no corner is free (a panel in the way, a window too small). Close and Escape close it; the line about
 * sessions to review opens the inbox. `say` speaks a line; `note` shows one under the top line as well, for news whose card must wait, and takes
 * it away again (null) once the card shows.
 */
export function NewsCard(p: { news: WhatsNew; garden: Garden; host: GardenHost; panel: string | undefined; onClose(): void; onInbox(): void; say(text: string): void; note(text: string | null): void }) {
  const { news, host } = p;
  const win = useWindow();
  const sight = useSight(host);
  const ref = useRef<HTMLElement>(null);
  const held = useRef<{ x: number; y: number } | undefined>(undefined);
  /** Which of the card's shapes is being tried, and how many times the search has started over (so it runs again from the same shape). */
  const [trial, setTrial] = useState({ shape: 0, round: 0 });
  const [clear, setClear] = useState(false);
  /** Whether the first search for a place has ended, and how: the card could show as the news came, or must wait. */
  const [arrival, setArrival] = useState<"searching" | "clear" | "waiting">("searching");
  const shape = NEWS_SHAPES[trial.shape];
  // The cells of growth are counted once, at the camera the garden opened with; and the minutes of a branch that grew less than a cell, from the
  // garden as it was read when the news came, so a line never changes under its reader.
  const units = useMemo(() => host.cellUnits(), [news, host]);
  const weeks = useMemo(() => Object.fromEntries(p.garden.subjects.map((s) => [s.id, s.week])), [news]);
  const told = useMemo(() => store.now(), [news]);
  const view = useMemo(() => newsOf(news, units, told, shape.cap, weeks), [news, units, told, shape.cap, weeks]);
  /** Where the card as it is now drawn can stand. */
  const find = useCallback(() => {
    const el = ref.current;
    if (!el) return undefined;
    const size = { w: el.offsetWidth, h: el.offsetHeight };
    const keep = [...host.treeBoxes(true)];
    for (const panel of document.querySelectorAll(".panel")) {
      const box = boxOf(panel);
      if (box) keep.push(box);
    }
    return placeCard(size, cornerPlaces(freeRoom({ w: window.innerWidth, h: window.innerHeight }), size), keep, NEWS_GAP, held.current);
  }, [host]);
  // The search: this shape if it stands clear somewhere, else the next one. With none clear it waits, out of sight.
  useLayoutEffect(() => {
    const at = find();
    if (at?.clear) {
      held.current = { x: at.x, y: at.y };
      setBox(ref.current, at);
      setClear(true);
      setArrival((a) => (a === "searching" ? "clear" : a));
    } else if (trial.shape + 1 < NEWS_SHAPES.length) {
      setTrial((t) => ({ ...t, shape: t.shape + 1 }));
    } else {
      held.current = undefined;
      setClear(false);
      setArrival((a) => (a === "searching" ? "waiting" : a));
    }
  }, [trial, find]);
  // Whenever the room may have changed (the window, the view come to rest, a panel, and now and then for a pinned sidebar or a started session): it
  // stays where it is while that is still clear, and is looked for again from its widest shape when it is not.
  const check = useCallback(() => {
    const at = find();
    if (at?.clear && held.current && at.x === held.current.x && at.y === held.current.y) return;
    setTrial((t) => ({ shape: 0, round: t.round + 1 }));
  }, [find]);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) first.current = false;
    else check();
  }, [check, p.panel, win.w, win.h]);
  useEffect(() => host.onView(check), [host, check]);
  useEffect(() => {
    if (!sight) return;
    const id = setInterval(check, 1000);
    return () => clearInterval(id);
  }, [check, sight]);

  const before = useRef<Element | null>(null);
  // Hidden with focus in it (the window shrank): focus goes back where it was, not nowhere. Whether focus is in it is read as this renders, before
  // the card is taken out of reach.
  const within = useRef(false);
  within.current = ref.current?.contains(document.activeElement) ?? false;
  useLayoutEffect(() => {
    if (!clear && within.current) giveFocusBack(before.current);
  }, [clear]);

  useEscape(clear, p.onClose);
  // How it makes itself known (visits-rules.ts newsEntrance). Able to show as the news comes, it takes focus, so it is read out and Escape and Tab
  // start from it; someone typing keeps their place and is told instead. News that must wait for room is told at once, in a note under the top line
  // that is read out too; and when its card shows later it is told again and takes no focus, for by then the user is doing something else.
  const entrance = useRef<"none" | "waited" | "made">("none");
  useEffect(() => {
    if (arrival === "searching" || entrance.current === "made") return;
    const how = newsEntrance(arrival === "clear", entrance.current === "waited", typing(document.activeElement) || inPanel(document.activeElement));
    if (how === "wait") {
      entrance.current = "waited";
      return p.note(newsWaiting(view));
    }
    if (!clear) return;
    if (entrance.current === "waited") p.note(null);
    entrance.current = "made";
    if (how === "say") return p.say(newsSaid(view));
    before.current = document.activeElement;
    ref.current?.focus({ preventScroll: true });
  }, [arrival, clear]);
  useEffect(
    () => () => {
      if (document.activeElement === document.body || document.activeElement === null) giveFocusBack(before.current);
    },
    [],
  );
  return (
    <section ref={ref} class={clear ? "card news" : "card news waiting"} data-size={shape.size} role="dialog" aria-labelledby="news-title" aria-describedby="news-lines" tabIndex={-1} inert={!clear}>
      <header class="card-head">
        <h2 id="news-title">What's new</h2>
        <button type="button" class="btn small" onClick={p.onClose}>
          Close
        </button>
      </header>
      <p class="news-since">{view.since}</p>
      <ul id="news-lines" class="news-lines">
        {view.lines.map((line, i) => (
          <li key={i} class={`news-line ${line.kind}${line.kind === "plant" && line.fresh ? " fresh" : ""}`}>
            {line.kind === "branch" ? (
              <Dot color={line.color} class="news-mark" />
            ) : (
              <span class="news-mark" aria-hidden="true">
                {line.kind === "plant" && line.fresh ? "\u2605" : GLYPH[line.kind]}
              </span>
            )}
            <span>{line.text}</span>
          </li>
        ))}
        {view.more > 0 && <li class="news-more">{moreText(view.more)}</li>}
      </ul>
      {view.inbox && (
        <button type="button" class="news-inbox" onClick={p.onInbox}>
          <Icon name="inbox" />
          <span>{view.inbox}</span>
          <Icon name="chev" />
        </button>
      )}
    </section>
  );
}

// ---- the tour ----

/** Space between a tour card and what it points at, and between the card and the window's edge, in CSS px. */
const TIP_GAP = 16;
const TIP_EDGE = 12;
/** A thing pointed at is framed this far outside its own edge; the tree, drawn in loose glyphs, a little further. */
const FRAME_PAD = 6;
const TREE_PAD = 14;
/** The least a frame is across, so a new garden's sprout still reads as something pointed at. */
const FRAME_MIN = 72;

/** The boxes a step points at, as they stand on screen now, the first one being where its card goes. Empty when its thing is not there. */
function targetsOf(target: TourTarget, host: GardenHost, win: { w: number; h: number }): Box[] {
  const within = { x: 4, y: 4, w: win.w - 8, h: win.h - 8 };
  // What is framed in the garden ends above the composer, which floats over the garden's foot: a frame never runs through it.
  const composer = boxOf(document.querySelector(".composer-box") ?? document.querySelector(".composer"));
  const garden = composer ? { ...within, h: Math.max(0, composer.y - FRAME_PAD - within.y) } : within;
  const framed = (box: Box | undefined, pad: number, least = 0, room: Box = within): Box[] => {
    if (!box) return [];
    // A small thing in the garden gets a frame of a size that can be seen, about its middle.
    const w = Math.max(box.w, least - 2 * pad);
    const h = Math.max(box.h, least - 2 * pad);
    const cut = fitted({ x: box.x + box.w / 2 - w / 2, y: box.y + box.h / 2 - h / 2, w, h }, pad, room);
    return cut ? [cut] : [];
  };
  if (target === "tree") return framed(around(host.treeBoxes(false)), TREE_PAD, FRAME_MIN, garden);
  if (target === "composer") return framed(boxOf(document.querySelector(".composer-box") ?? document.querySelector(".composer")), FRAME_PAD);
  if (target === "rail") {
    const side = document.querySelector(".sidebar.open") ?? document.querySelector(".rail");
    const cut = fitted(boxOf(side) ?? { x: 0, y: 0, w: 0, h: 0 }, -4, within);
    return side && cut ? [cut] : [];
  }
  // The Inbox's entry: on the rail, or in the sidebar while that is open over it.
  const inbox = framed(boxOf(document.querySelector(".sidebar.open .nav-row .ico-inbox")?.closest(".nav-row") ?? document.querySelector('[data-rail="inbox"]')), 3);
  return [...inbox, ...framed(host.footBox(), FRAME_PAD, FRAME_MIN, garden)];
}

const sameBoxes = (a: readonly Box[], b: readonly Box[]): boolean =>
  a.length === b.length && a.every((x, i) => Math.round(x.x) === Math.round(b[i].x) && Math.round(x.y) === Math.round(b[i].y) && Math.round(x.w) === Math.round(b[i].w) && Math.round(x.h) === Math.round(b[i].h));

/** One thing pointed at: a frame with a tick at each corner, drawn over the hole the scrim leaves for it. */
function Frame({ box }: { box: Box }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => setBox(ref.current, box), [box.x, box.y, box.w, box.h]);
  return (
    <div ref={ref} class="tour-frame" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </div>
  );
}

/**
 * The tour (spec 2.11): 4 steps, each pointing at the real thing on screen. The garden dims but for what the step is about, which stays lit in a
 * frame; a card beside it says what it is. Next, Back and Skip; Escape skips. It follows the window's size and the view's sway, and however it ends
 * the garden is told the tour is done.
 */
export function Tour({ host, running, onEnd }: { host: GardenHost; running: boolean; onEnd(): void }) {
  const [at, setAt] = useState(0);
  // With a session of the user's own running, the composer is its timer, and the step about it says so.
  const steps = tourSteps(running, document.documentElement.hasAttribute("data-side-pinned"));
  const step = steps[at];
  const win = useWindow();
  const sight = useSight(host);
  const [holes, setHoles] = useState<Box[]>([]);
  const [rested, setRested] = useState(0);
  const card = useRef<HTMLElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const held = useRef<{ x: number; y: number } | undefined>(undefined);
  const ended = useRef(false);

  // The tour points at the tree and the ground at its foot, so the view goes back to them first: a garden travelled across, or looked at from close
  // up, would leave a step pointing at nothing.
  useLayoutEffect(() => host.frameTree(), [host]);

  // What the step points at is looked at every frame: the tree sways with the view, and the window's furniture moves with its size. Not while the
  // window is hidden: nothing moves then, and the page rests as the garden does.
  useLayoutEffect(() => {
    let raf = 0;
    let last: Box[] | undefined;
    const look = (): void => {
      const next = targetsOf(step.target, host, { w: window.innerWidth, h: window.innerHeight });
      if (!last || !sameBoxes(last, next)) setHoles((last = next));
      raf = sight ? requestAnimationFrame(look) : 0;
    };
    look();
    return () => cancelAnimationFrame(raf);
  }, [step.target, host, win.w, win.h, sight]);
  useEffect(() => host.onView(() => setRested((n) => n + 1)), [host]);

  // The scrim dims everything but the holes.
  useLayoutEffect(() => {
    if (scrim.current) scrim.current.style.clipPath = scrimShape(win.w, win.h, holes);
  }, [holes, win.w, win.h]);

  // The card: for the tree, in a corner the tree never reaches as the view sways (so it holds still); for anything else, beside it.
  const swaying = step.target === "tree";
  useLayoutEffect(() => {
    held.current = undefined;
  }, [at]);
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const size = { w: el.offsetWidth, h: el.offsetHeight };
    const room = { x: TIP_EDGE, y: TIP_EDGE, w: win.w - 2 * TIP_EDGE, h: win.h - 2 * TIP_EDGE };
    const first = holes[0];
    const placed = swaying
      ? placeCard(size, cornerPlaces(room, size), host.treeBoxes(true), TIP_GAP, held.current)
      : first
        ? placeCard(size, besidePlaces(room, size, first, TIP_GAP), holes, TIP_GAP / 2)
        : undefined;
    // Nothing to stand beside, or no room for the card anywhere: the middle of the window.
    const to = placed ?? { x: Math.max(0, (win.w - size.w) / 2), y: Math.max(0, (win.h - size.h) / 2) };
    held.current = { x: to.x, y: to.y };
    setBox(el, to);
  }, [at, swaying ? rested : holes, win.w, win.h, host]);

  const finish = useCallback(() => {
    if (ended.current) return;
    ended.current = true;
    // Finished or skipped, it is done: it does not come back unasked.
    store.setSetting(TOUR_DONE, "1").catch((e: unknown) => console.error("Tilth: the tour could not be marked as done.", e));
    onEnd();
  }, [onEnd]);
  useEscape(true, finish);
  const move = (how: "next" | "back"): void => {
    const next = tourMove(at, how, steps.length);
    if (next === "done") finish();
    else setAt(next);
  };

  // Focus starts on the way forward, so Enter walks the tour, and stays in the card: Tab goes round its buttons.
  const before = useRef<Element | null>(null);
  useLayoutEffect(() => {
    before.current = document.activeElement;
    return () => giveFocusBack(before.current);
  }, []);
  useLayoutEffect(() => {
    const el = card.current;
    if (el && !el.contains(document.activeElement)) el.querySelector<HTMLElement>(".primary")?.focus({ preventScroll: true });
  }, [at]);
  const onKeyDown = (e: KeyboardEvent): void => tabRound(card.current, e);

  return (
    <div class="tour" data-own-keys>
      <div ref={scrim} class="tour-scrim" />
      {holes.map((box, i) => (
        <Frame key={i} box={box} />
      ))}
      <section ref={card} class="card tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-text" onKeyDown={onKeyDown}>
        <header class="card-head">
          <span class="mark" aria-hidden="true">
            \|/
          </span>
          <Steps at={at + 1} of={steps.length} />
        </header>
        <div class="tour-body" key={at}>
          <h2 id="tour-title">{step.title}</h2>
          <p id="tour-text">{step.text}</p>
        </div>
        <footer class="card-foot">
          <button type="button" class="btn quiet tour-skip" onClick={finish}>
            Skip
          </button>
          {at > 0 && (
            <button type="button" class="btn" onClick={() => move("back")}>
              Back
            </button>
          )}
          <button type="button" class="btn primary" onClick={() => move("next")}>
            {at + 1 === steps.length ? "Done" : "Next"}
          </button>
        </footer>
      </section>
      {/* Each step is read out as it shows. The first is read as the dialog takes focus. */}
      <p class="unseen" aria-live="polite">
        {at > 0 && <span key={at}>{tourSaid(at, steps)}</span>}
      </p>
    </div>
  );
}

// ---- the recovery page ----

/** How often the bar that shows the store is working moves on. */
const WORKING_MS = 110;
const WORKING_CELLS = 14;
const WORKING_RUN = 4;
/** How long the page waits on Quit before it offers its choices again. */
const QUIT_WAIT_MS = 4000;

/** A line that says the store is working, with a bar of cells going round; still when motion is paused. */
function Working({ text, still }: { text: string; still: boolean }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (still) return;
    const id = setInterval(() => setTick((n) => n + 1), WORKING_MS);
    return () => clearInterval(id);
  }, [still]);
  return (
    <p class="recover-working">
      <span class="meter" aria-hidden="true">
        {workingCells(tick, WORKING_CELLS, WORKING_RUN).map((on, i) => (
          <span key={i} class={on ? "meter-on" : "meter-off"}>
            {on ? "\u2501" : "\u2500"}
          </span>
        ))}
      </span>
      <span>{text}</span>
    </p>
  );
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The page the main window shows in the garden's place when the garden cannot be opened (spec 2.11 "Recovery"): why, in the store's own words, what
 * happens to the file, and the ways on. A new garden is asked about first. While the store works (it can take 10 seconds) the page says so and its
 * buttons wait; a failure is said in the store's words and the choices stand again. `onOpened` is told what opened the garden, and from what fault,
 * so the shell can say which garden stands there.
 */
export function RecoveryPage(p: { recovery: Recovery; still: boolean; onOpened(action: Recover, was: Recovery): void }) {
  const [recovery, setRecovery] = useState(p.recovery);
  const [busy, setBusy] = useState<Recover | null>(null);
  const [error, setError] = useState("");
  const [asking, setAsking] = useState<RecoveryChoice | null>(null);
  const [quitting, setQuitting] = useState(false);
  const card = useRef<HTMLElement>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  const view = recoveryView(recovery);

  // Focus is on the card as it opens, so it is read out and no button is under a stray Enter. A question puts it on the safe answer. Buttons that
  // wait are switched off, so focus waits on the card; and when the choices stand again (a question taken back, a try that failed) it is on the
  // one that was chosen.
  const asked = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    card.current?.focus();
  }, []);
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    if (asking) {
      el.querySelector<HTMLElement>(".recover-no")?.focus();
    } else if (busy !== null || quitting) {
      el.focus();
    } else if (asked.current) {
      el.querySelector<HTMLElement>(`[data-action="${asked.current}"]`)?.focus();
      asked.current = undefined;
    }
  }, [asking, busy, quitting]);
  useEscape(asking !== null && busy === null, () => setAsking(null));

  const run = async (action: Recover): Promise<void> => {
    if (busy) return;
    setBusy(action);
    setError("");
    setAsking(null);
    try {
      await store.recover(action);
      if (alive.current) p.onOpened(action, recovery);
      return;
    } catch (e) {
      // The store may have opened the garden after all, or found another fault: the page shows what is true now.
      const now = await store.getRecovery().catch(() => recovery);
      if (!alive.current) return;
      if (now === null) return p.onOpened(action, recovery);
      setRecovery(now);
      setError(failureText(messageOf(e), now.reason));
      setBusy(null);
    }
  };
  const quit = async (): Promise<void> => {
    setError("");
    setQuitting(true);
    try {
      await store.quitApp();
      // The window goes with the app. Should it still be here after a while, the choices stand again.
      setTimeout(() => alive.current && setQuitting(false), QUIT_WAIT_MS);
    } catch (e) {
      if (!alive.current) return;
      setQuitting(false);
      setError(messageOf(e));
    }
  };
  const choose = (c: RecoveryChoice): void => {
    asked.current = c.action;
    if (c.action === "quit") void quit();
    else if (c.confirm) setAsking(c);
    else void run(c.action);
  };
  const waiting = busy !== null || quitting;

  return (
    <div class="recover-wrap">
      <section ref={card} class="card recover" role="dialog" aria-modal="true" aria-labelledby="recover-title" aria-describedby="recover-why" tabIndex={-1} data-own-keys aria-busy={busy !== null} onKeyDown={(e) => tabRound(card.current, e)}>
        <header class="card-head">
          <span class="mark" aria-hidden="true">
            \|/
          </span>
          <span class="recover-kicker">Tilth</span>
        </header>
        <h1 id="recover-title">{asking?.confirm ? asking.confirm.title : view.title}</h1>
        <div id="recover-why" class="recover-body">
          {asking?.confirm ? (
            <p>{asking.confirm.text}</p>
          ) : (
            <>
              <p class="recover-reason">{view.reason}</p>
              {view.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </>
          )}
        </div>
        <div class="recover-status" role="status">
          {busy !== null && <Working text={workingText(busy)} still={p.still} />}
          {quitting && <p class="recover-working">Closing Tilth.</p>}
        </div>
        {error && (
          <p class="ob-error" role="alert">
            {error}
          </p>
        )}
        <footer class="card-foot">
          {asking?.confirm ? (
            <>
              <button type="button" class="btn recover-no" disabled={waiting} onClick={() => setAsking(null)}>
                {asking.confirm.no}
              </button>
              <button type="button" class="btn strong" disabled={waiting} onClick={() => asking.action !== "quit" && void run(asking.action)}>
                {asking.confirm.yes}
              </button>
            </>
          ) : (
            view.choices.map((c) => (
              <button key={c.action} type="button" data-action={c.action} class={c.primary ? "btn primary" : c.action === "quit" && view.choices.length > 1 ? "btn quiet" : "btn"} disabled={waiting} onClick={() => choose(c)}>
                {c.label}
              </button>
            ))
          )}
        </footer>
      </section>
    </div>
  );
}
