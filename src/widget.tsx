// The mini widget's page (widget.html; spec 2.8 "Widget", src-tauri/src/widget.rs): a 240 x 200 window with no frame, always on top. The study tree's
// newest growth, drawn by the garden's renderer (widget/picture.ts), and under it the subject, the timer or today's time against its goal, and Start
// or Stop. The picture drags the window; two small buttons over its corner open the garden and close the widget.
//
// It follows the store as the garden's own shell does: ticks, samples, a reached goal and "tilth://changed" (a session started or stopped anywhere, an
// import, a recovery) each read the garden again. The app tells other windows nothing of a rename, a new colour, a changed goal or Pause motion, so the
// garden is also read once a minute (which catches the day turning over too), every 10 seconds while the picture moves, and when the pointer comes
// onto the widget. A garden that cannot be read (it is shut, while the main window offers to recover it) leaves the way to open it.
//
// Rust opens the window unfocused and destroys it when the widget is turned off, so this page starts fresh each time. It may only listen to events
// and be dragged (capabilities/widget.json); everything it does goes through the app's own commands. In a browser it runs on the dev store, where
// ?dev puts the store and the picture's cost on window.__tilth.

import { render } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { devStore, type Garden, store } from "./state/store";
import { Dot, Icon, useColor } from "./ui/bits";
import { lastTickAt, liveSeconds, stateWord, trackedSeconds } from "./ui/shell-rules";
import { Picture } from "./widget/picture";
import { BAR_CELLS, faceOf, swaying, watched } from "./widget/widget-rules";

/** The garden is read again this often with nothing heard: a rename, a colour or a goal changed in the main window sends no event. */
const READ_EVERY_MS = 60_000;
/** And this often while the picture moves, so Pause motion pressed in the main window (no event either) stills it soon. */
const READ_MOVING_MS = 10_000;
/** A pointer coming onto the widget reads the garden, at most this often. */
const READ_ON_POINTER_MS = 5_000;
/** A problem stays in the name's place this long. */
const NOTE_MS = 6_000;
/** The bar's glyphs, as the composer's focus bar and the rail's meter draw them. */
const GLYPH = { focused: "\u2501", idle: "\u2504", distracted: "\u2573", on: "\u2501", off: "\u2500" } as const;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : typeof e === "string" ? e : "That did not work.");

/**
 * The garden as last read: not yet read, read, or shut (the read failed). Reads never overlap, and a burst of events costs at most two. `moving` is
 * whether the picture moves now, which sets how often the garden is read with nothing heard.
 */
function useGarden(moving: (garden: Garden | undefined) => boolean): { garden: Garden | undefined; read: boolean; reload: () => void } {
  const [state, setState] = useState<{ garden: Garden | undefined; read: boolean }>({ garden: undefined, read: false });
  const flow = useRef({ reading: false, again: false, alive: true });
  const reload = useCallback(() => {
    const f = flow.current;
    if (f.reading) {
      f.again = true;
      return;
    }
    f.reading = true;
    void (async () => {
      do {
        f.again = false;
        try {
          const garden = await store.getGarden();
          if (f.alive) setState({ garden, read: true });
        } catch (e) {
          // Shut: the main window is offering to recover it. "tilth://changed" follows when it opens.
          if (f.alive) setState({ garden: undefined, read: true });
          if (messageOf(e) !== "The garden is not open.") console.error("Tilth widget: the garden could not be read.", e);
        }
      } while (f.again && f.alive);
      f.reading = false;
    })();
  }, []);
  useEffect(() => {
    const f = flow.current;
    f.alive = true;
    reload();
    const offs: (() => void)[] = [store.onChange(reload)];
    let gone = false;
    const hear = (what: string, listen: Promise<() => void>): void => {
      listen.then(
        (stop) => (gone ? stop() : offs.push(stop)),
        (e: unknown) => console.error(`Tilth widget: ${what} cannot be heard.`, e),
      );
    };
    hear("ticks", store.onTick(reload));
    hear("samples", store.onSample(reload));
    hear("the goal", store.onGoal(reload));
    let entered = -Infinity;
    const enter = (): void => {
      if (performance.now() - entered < READ_ON_POINTER_MS) return;
      entered = performance.now();
      reload();
    };
    document.documentElement.addEventListener("pointerenter", enter);
    const back = (): void => {
      if (!document.hidden) reload();
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      gone = true;
      f.alive = false;
      document.documentElement.removeEventListener("pointerenter", enter);
      document.removeEventListener("visibilitychange", back);
      for (const stop of offs) stop();
    };
  }, [reload]);
  const every = moving(state.garden) ? READ_MOVING_MS : READ_EVERY_MS;
  useEffect(() => {
    const timer = setInterval(reload, every);
    return () => clearInterval(timer);
  }, [reload, every]);
  return { ...state, reload };
}

/** Whether the system asks for reduced motion, kept current. */
function useCalm(): boolean {
  const [calm, setCalm] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const changed = (): void => setCalm(query.matches);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  return calm;
}

/**
 * The open session's seconds as they run on between the store's ticks and samples, by the composer's own rule: on the clock, up to a minute past the
 * last tick; with the tracker, up to one sample past the last one and only while focused. A session the tracker noticed shows what the store last said.
 */
function useSeconds(garden: Garden | undefined): number {
  const open = garden?.openSession ?? null;
  const manual = open?.source === "manual";
  const word = garden && open && manual && garden.tracker.on && garden.tracker.available ? stateWord(open.state) : null;
  const running = manual && (word === null || word === "Focused");
  const [now, setNow] = useState(() => store.now());
  const seen = useRef<{ id: string; focusedS: number; at: number; tick: number; clocked: boolean } | null>(null);
  if (!open) seen.current = null;
  else if (!seen.current || seen.current.id !== open.id) seen.current = { id: open.id, focusedS: open.focusedS, at: store.now(), tick: lastTickAt(open, store.now()), clocked: word === null };
  else if (seen.current.focusedS !== open.focusedS) seen.current = { ...seen.current, focusedS: open.focusedS, at: store.now(), tick: store.now() };
  // Handed to the clock mid-session: the timer runs on from here, not from a last focused sample that may be long past.
  if (seen.current && word === null && !seen.current.clocked) seen.current.tick = store.now();
  if (seen.current) seen.current.clocked = word === null;
  const id = open?.id;
  const focusedS = open?.focusedS;
  useEffect(() => {
    if (!running) return;
    setNow(store.now());
    const timer = setInterval(() => setNow(store.now()), 1000);
    return () => clearInterval(timer);
  }, [running, id, focusedS]);
  if (!open || !seen.current) return 0;
  if (!manual) return open.focusedS;
  return word === null ? liveSeconds(open.focusedS, seen.current.tick, now) : trackedSeconds(open.focusedS, seen.current.at, now, word === "Focused");
}

/**
 * Tauri's drag region drags on a press and asks to maximize on a double press, which this window is not allowed (capabilities/widget.json) and has no
 * use for: the second press of a pair goes no further than the picture.
 */
const oneClickOnly = (e: MouseEvent): void => {
  if (e.detail > 1) e.stopPropagation();
};

function Widget() {
  const calm = useCalm();
  const { garden, read, reload } = useGarden((g) => swaying(g, calm || g?.settings.motion === "paused"));
  const paused = calm || garden?.settings.motion === "paused";
  const secs = useSeconds(garden);
  const face = faceOf(garden, secs, BAR_CELLS);
  const [busy, setBusy] = useState(false);
  /** A problem, shown in the name's place for a while, and what a press came to, said to a screen reader. */
  const [note, setNote] = useState<{ text: string; n: number } | null>(null);
  const [said, setSaid] = useState("");
  const noted = useRef(0);

  const view = useRef<HTMLCanvasElement>(null);
  const glow = useRef<HTMLCanvasElement>(null);
  const picture = useRef<Picture | null>(null);
  useEffect(() => {
    if (!view.current || !glow.current) return;
    const made = new Picture(view.current, glow.current);
    picture.current = made;
    made.start();
    if (new URLSearchParams(location.search).has("dev")) {
      // Dev only: the store, the dev clock and the picture's cost, for the checks. store.ts adds the simulated tracker to whatever is put here.
      (window as unknown as { __tilth: unknown }).__tilth = {
        store,
        devStore,
        skip: (minutes: number) => {
          const tick = devStore?.skip(minutes * 60_000);
          store.notify();
          return tick;
        },
        widget: made,
      };
    }
  }, []);
  // The picture follows the garden. Still until the first read: a widget that opened with motion it then had to stop would be worse than a still one.
  const watch = garden ? watched(garden)?.id : undefined;
  const sway = swaying(garden, paused);
  useEffect(() => {
    if (read) picture.current?.show(garden, watch, { paused, sway });
  }, [garden, read, watch, paused, sway]);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-still", paused);
  }, [paused]);
  // The still picture's glow is tinted for the day or the night: looked at again with each read (once a minute at least).
  useEffect(() => {
    picture.current?.checkHour();
  }, [garden]);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note]);

  const fail = (e: unknown): void => {
    const text = messageOf(e);
    setNote({ text, n: ++noted.current });
    setSaid("");
  };
  const press = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      if (face.button === "Open garden") {
        await store.openGarden(false);
        setSaid("The garden is open.");
      } else {
        const stopping = face.button === "Stop";
        const { started } = await store.toggleFocus();
        // With nothing to start, the app opens the garden on its composer.
        setSaid(stopping ? "Session stopped." : started ? "Session started." : "Pick a subject in the garden.");
      }
    } catch (e) {
      fail(e);
    }
    setBusy(false);
    reload();
  };
  const openGarden = (): void => {
    store.openGarden(false).catch(fail);
  };
  const close = (): void => {
    store.setWidget(false).catch(fail);
  };

  return (
    <>
      <div class="w-picture">
        <canvas class="w-glow" ref={glow} aria-hidden="true" />
        <canvas class="w-view" ref={view} role="img" aria-label={face.picture} data-tauri-drag-region="" onMouseDown={oneClickOnly} />
        {read && !garden && (
          <p class="w-mark" aria-hidden="true">
            {"\\|/"}
          </p>
        )}
        <div class="w-tools">
          <button type="button" class="w-tool" aria-label="Open garden" title="Open garden" onClick={openGarden}>
            <Icon name="garden" />
          </button>
          <button type="button" class="w-tool" aria-label="Close widget" title="Close widget" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
      </div>
      {face.bar.kind === "focus" ? (
        <FocusBar cells={face.bar.cells} label={face.bar.label} color={face.color} />
      ) : (
        <p class="w-bar" aria-hidden="true">
          <span class="w-bar-on">{GLYPH.on.repeat(face.bar.cells[0])}</span>
          <span class="w-bar-off">{GLYPH.off.repeat(face.bar.cells[1])}</span>
        </p>
      )}
      <div class="w-foot">
        <div class="w-words">
          {note ? (
            <p class="w-note" role="alert" key={note.n}>
              {note.text}
            </p>
          ) : (
            <>
              <p class={face.mode === "shut" ? "w-name plain" : "w-name"} title={face.name}>
                {face.color && <Dot color={face.color} />}
                <b dir="auto">{read ? face.name : ""}</b>
              </p>
              {face.time !== "" && (
                <p class={face.held ? "w-time held" : "w-time"} role={face.mode === "session" ? "timer" : undefined}>
                  <b aria-hidden="true">{face.time}</b>
                  {face.aside && (
                    <span class={face.aside === "Distracted" ? "w-aside warn" : "w-aside"} aria-hidden="true">
                      {face.aside}
                    </span>
                  )}
                  <span class="unseen">{face.spoken}</span>
                </p>
              )}
            </>
          )}
        </div>
        {read && (
          <button type="button" class={face.button === "Stop" ? "w-go stop" : "w-go"} aria-disabled={busy} onClick={() => void press()}>
            {face.button}
          </button>
        )}
      </div>
      <p class="unseen" role="status">
        {said}
      </p>
    </>
  );
}

/**
 * A session's bar: its focused, idle and distracted time, each part its own glyph as well as its own shade, the focused part in the subject's colour
 * (set with the CSSOM, never a style attribute: CSP). The composer's focus bar, at the widget's width.
 */
function FocusBar({ cells, label, color }: { cells: [number, number, number]; label: string; color: string | undefined }) {
  const focused = useColor<HTMLSpanElement>(color);
  return (
    <p class="w-bar" role="img" aria-label={label} title={label}>
      <span class="w-bar-f" ref={focused}>
        {GLYPH.focused.repeat(cells[0])}
      </span>
      <span class="w-bar-i">{GLYPH.idle.repeat(cells[1])}</span>
      <span class="w-bar-d">{GLYPH.distracted.repeat(cells[2])}</span>
    </p>
  );
}

const root = document.getElementById("widget");
if (!root) throw new Error("widget.html has no #widget");
render(<Widget />, root);
