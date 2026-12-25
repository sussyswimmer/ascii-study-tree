// The composer (spec 2.11): floats at the bottom centre over the garden. At rest it asks "What are you studying?", finds a subject as you type and offers
// to add a new one; Start starts it. The subject Start will start shows as a chip at its left (the one picked, the one typed in full, or with nothing
// typed the one studied last), so Start never starts something unseen. While a session runs it is the Focus overlay: the tracker's state, the
// subject, the focused/idle/distracted bar, a live timer and Stop.
// The timer ticks here once a second and redraws only the composer: it never asks the garden for a frame.
// P5: a manual session's bar shows its real focused, idle and distracted time, with the tracker's state in a word. An auto session (the tracker noticed
// study on its own) leaves the composer as it is, with a quiet "Tracking" line over it; Start still works, and closes the auto session.
// P7: the Start/Stop hotkey shows between the question and Start, and while a session runs before Stop, while it is set and works (spec 2.8), and
// "tilth://compose" (the tray, a hotkey or the widget asking for the composer) puts the caret in the question, whatever else is open.
// A session can be locked to a link (spec 2.16): the button beside the question opens its slip, and while a locked session runs one line says how it stands
// (link.tsx).
// Where no site can be blocked (a Mac that does not let Tilth read window titles, with Lock-in and Tracking on), one quiet slip over the composer
// says so, before Start and while a session the user started runs (blocking.tsx).

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Garden, LinkState, Session, Stopped, Subject } from "../state/store";
import { store } from "../state/store";
import { attempt, Dot, Icon, useColor } from "./bits";
import { BlockCue } from "./blocking";
import { LuckySlip } from "./lucky";
import { type BlockingInput, blockingOf } from "./blocking-rules";
import { LinkCue, LinkSlip } from "./link";
import { useLink } from "./link-life";
import { isLocked, linkButton, NOT_A_LINK, readLink } from "./link-rules";
import "./settings.css";
import { useDesktop } from "./settings-desktop";
import { ariaShortcut, composerHotkey, runKeyFits } from "./settings-rules";
import {
  addable,
  archivedNamed,
  barAside,
  barCells,
  barLegend,
  clockText,
  COUNTS_FROM_S,
  exactSubject,
  findSubjects,
  fitCells,
  lastTickAt,
  liveSeconds,
  startSubject,
  stateWord,
  stopText,
  trackedSeconds,
  trackingText,
} from "./shell-rules";

/** At most this many subjects are listed while typing. */
const SHOWN = 7;

/** `settled`: the garden's opening is over, so what is said here can be heard. */
export function Composer({ garden, settled, onStopped }: { garden: Garden; settled: boolean; onStopped(text: string, stopped: Stopped): void }) {
  const open = garden.openSession;
  const subject = open ? garden.subjects.find((s) => s.id === open.subjectId) : undefined;
  const manual = open?.source === "manual";
  // Start and Stop swap everything in the composer, and what had focus goes with it. Focus that was inside stays on the composer (its box shows it,
  // and Tab goes on to Stop or the question) rather than fall to the page. It does not land on a button, so a held Enter cannot press the next one.
  const was = useRef(manual);
  const inside = useRef(false);
  if (was.current !== manual) inside.current = document.activeElement instanceof Element && document.activeElement.closest(".composer") !== null;
  useLayoutEffect(() => {
    if (was.current === manual) return;
    was.current = manual;
    if (inside.current) document.querySelector<HTMLElement>(".composer")?.focus({ preventScroll: true });
  }, [manual]);
  // The Start/Stop hotkey as the desktop has it now: "" while it is unset or does not work, and then nothing shows.
  const hotkeys = useDesktop().desktop?.hotkeys;
  const hotkey = composerHotkey(hotkeys);
  const link = useLink();
  /** The link to lock the next session to, as typed, and whether any page of its site counts. In this page's memory, until a Start here takes it. */
  const [address, setAddress] = useState("");
  const [whole, setWhole] = useState(false);
  // Asked for from outside the page: the caret goes to the question, or with a session running to the bar itself (not to Stop: the keys of the hotkey
  // that asked may still be down). A card or the sidebar may be open; neither holds focus back.
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    store
      .onCompose(() => (document.querySelector<HTMLElement>(".composer-box input") ?? document.querySelector<HTMLElement>(".composer"))?.focus({ preventScroll: true }))
      .then(
        (stop) => (gone ? stop() : (off = stop)),
        (e: unknown) => console.error("Tilth: the composer cannot hear when it is asked for.", e),
      );
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  const blocking = blockingOf(garden);
  if (open?.source === "manual") {
    return <Running garden={garden} session={open} subject={subject} tracking={garden.tracker.on && garden.tracker.available} blocking={blocking} settled={settled} hotkey={hotkey} link={link} missed={readLink(address) !== null} onStopped={onStopped} />;
  }
  return (
    <Picker
      garden={garden}
      subjects={garden.subjects}
      grown={garden.totalPoints > 0}
      last={startSubject(garden)}
      tracking={open ? trackingText(subject?.name, open.focusedS) : undefined}
      blocking={blocking}
      settled={settled}
      hotkey={hotkey}
      link={link}
      unlocks={hotkeys?.find((h) => h.action === "link")?.keys ?? ""}
      address={address}
      setAddress={setAddress}
      whole={whole}
      setWhole={setWhole}
    />
  );
}

/** What the composer needs to know of blocking: the garden's side of it. */
type Blocks = Omit<BlockingInput, "rules">;

type Option = { kind: "subject"; subject: Subject } | { kind: "add"; name: string };

function Picker({
  garden,
  subjects,
  grown,
  last,
  tracking,
  blocking,
  settled,
  hotkey,
  link,
  unlocks,
  address,
  setAddress,
  whole,
  setWhole,
}: {
  /** For the line about a lucky visitor that is here. */
  garden: Garden;
  subjects: Subject[];
  /** Whether any study has grown the tree, in a subject since archived or removed too. */
  grown: boolean;
  /** What Start starts with nothing picked. */
  last?: Subject;
  tracking?: string;
  blocking: Blocks;
  settled: boolean;
  hotkey: string;
  link: LinkState | undefined;
  /** The hotkey that lets go of a link. */
  unlocks: string;
  address: string;
  setAddress(address: string): void;
  whole: boolean;
  setWhole(whole: boolean): void;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** A pick said aloud: it shows on the chip and leaves the box empty, so nothing else would tell a screen reader it was taken. */
  const [said, setSaid] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const linkBtn = useRef<HTMLButtonElement>(null);
  const toLock = readLink(address);
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const chosen = picked ? subjects.find((s) => s.id === picked && !s.archived) : undefined;
  /** What Start starts as things stand: the subject picked, the one whose whole name is typed, or with nothing typed the one last started. */
  const target = chosen ?? exactSubject(subjects, text) ?? (text.trim() === "" ? last : undefined);
  // Start takes the colour of the subject it is about to start, and is plain bone with none.
  const box = useColor<HTMLDivElement>(target?.color);
  const options = useMemo((): Option[] => {
    const found: Option[] = findSubjects(subjects, text)
      .slice(0, SHOWN)
      .map((subject) => ({ kind: "subject", subject }));
    const name = addable(subjects, text);
    return name ? [...found, { kind: "add", name }] : found;
  }, [subjects, text]);
  const showList = listOpen && options.length > 0;
  const activeAt = Math.min(active, options.length - 1);
  /** A garden nobody has studied in yet says how to begin, until something is typed or picked. */
  const fresh = !grown && !target && text === "" && !showList && !linkOpen && error === "" && !tracking;
  const hasLive = subjects.some((s) => !s.archived);

  const choose = async (option: Option): Promise<void> => {
    setError("");
    if (option.kind === "subject") {
      // The chip shows the pick; the box is free for the next search.
      setPicked(option.subject.id);
      setText("");
      setListOpen(false);
      setSaid(`${option.subject.name} chosen. Start studies it.`);
      return;
    }
    setBusy(true);
    let made: Subject | undefined;
    const ok = await attempt(async () => {
      made = await store.createSubject(option.name, null);
    }, setError);
    setBusy(false);
    if (ok && made) {
      setPicked(made.id);
      setText("");
      setListOpen(false);
      setSaid(`${made.name} added and chosen. Start studies it.`);
    }
    input.current?.focus();
  };

  const start = async (id: string): Promise<void> => {
    setBusy(true);
    const ok = await attempt(() => store.startSession(id, toLock, whole), setError);
    setBusy(false);
    if (ok) {
      setAddress("");
      setWhole(false);
      setLinkOpen(false);
      setText("");
      setPicked(null);
      setListOpen(false);
    }
  };

  const submit = (): void => {
    if (busy) return;
    setError("");
    // Never a session that only looks locked: what was typed as a link has to be one.
    if (address.trim() !== "" && toLock === null) {
      setLinkOpen(true);
      setListOpen(false);
      setError(NOT_A_LINK);
      return;
    }
    if (target) {
      void start(target.id);
      return;
    }
    // Nothing to start yet: show the list to pick from (or to add the name typed).
    setLinkOpen(false);
    setListOpen(true);
    setActive(0);
    input.current?.focus();
    const shelved = archivedNamed(subjects, text);
    if (shelved) setError(`${shelved.name} is archived. Unarchive it to study it.`);
    else if (text.trim() === "" && !subjects.some((s) => !s.archived)) setError("Add a subject first: type its name.");
  };

  return (
    <form
      ref={form}
      class="composer"
      aria-label="Start a session"
      tabIndex={-1}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onFocusOut={(e) => {
        if (!(e.relatedTarget instanceof Node && form.current?.contains(e.relatedTarget))) setListOpen(false);
      }}
    >
      {tracking && !showList && !linkOpen && (
        <p class="tracking" role="status">
          <span class="tracking-mark" aria-hidden="true">
            {"\u25cf"}
          </span>
          {tracking}
          <span class="unseen">. Start a session to take over.</span>
        </p>
      )}
      {fresh && (
        <p class="composer-hint" id="composer-hint">
          <b>Nothing planted yet</b>
          {hasLive ? "Choose a subject, then press Start." : "Type a subject to add it, then press Start."}
          <br />
          The tree grows while you study.
        </p>
      )}
      {showList && (
        <ul class="picker" id="composer-list" role="listbox" aria-label="Subjects">
          {options.map((o, i) => (
            <li
              key={o.kind === "add" ? "add" : o.subject.id}
              id={`composer-opt-${i}`}
              role="option"
              aria-selected={i === activeAt}
              class={i === activeAt ? "opt active" : "opt"}
              onPointerDown={(e) => e.preventDefault()}
              onPointerMove={(e) => {
                if (pointerMoved(e)) setActive(i);
              }}
              onClick={() => void choose(o)}
            >
              {o.kind === "subject" ? (
                <>
                  <Dot color={o.subject.color} />
                  <span class="opt-name">{o.subject.name}</span>
                </>
              ) : (
                <>
                  <span class="opt-plus" aria-hidden="true">
                    +
                  </span>
                  <span class="opt-name">Add {o.name}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <div class="composer-box" ref={box}>
        {target ? (
          // A pointer's way to the list; the keyboard's is the arrow keys in the box, so this is no tab stop of its own. What it says is read with the box.
          <span
            class="target"
            aria-hidden="true"
            title={`Start studies ${target.name}. Click to choose another.`}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              input.current?.focus();
              setLinkOpen(false);
              setListOpen(true);
              setActive(0);
            }}
          >
            <Dot color={target.color} />
            <span class="target-name">{target.name}</span>
            <Icon name="chev" />
          </span>
        ) : (
          <span class="dot lead ring" aria-hidden="true" />
        )}
        {target && (
          <span class="unseen" id="composer-target">
            Start studies {target.name}.
          </span>
        )}
        <span class="unseen" role="status">
          {said}
        </span>
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="What are you studying?"
          aria-expanded={showList}
          aria-controls="composer-list"
          aria-autocomplete="list"
          aria-activedescendant={showList ? `composer-opt-${activeAt}` : undefined}
          aria-describedby={[error ? "composer-error" : "", target ? "composer-target" : "", fresh ? "composer-hint" : ""].filter(Boolean).join(" ") || undefined}
          placeholder="What are you studying?"
          value={text}
          maxLength={80}
          autoComplete="off"
          spellcheck={false}
          onInput={(e) => {
            const value = e.currentTarget.value;
            setText(value);
            setSaid("");
            setPicked(null);
            setLinkOpen(false);
            setListOpen(true);
            setActive(0);
            setError("");
          }}
          onFocus={() => {
            if (text !== "" && !chosen && !linkOpen) setListOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!showList) {
                setLinkOpen(false);
                setListOpen(true);
                setActive(e.key === "ArrowDown" ? 0 : options.length - 1);
              } else setActive((activeAt + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
            } else if (e.key === "Enter" && showList && options[activeAt]) {
              e.preventDefault();
              void choose(options[activeAt]);
            } else if (e.key === "Escape" && showList) {
              e.preventDefault();
              e.stopPropagation();
              setListOpen(false);
            } else if (e.key === "Backspace" && text === "" && picked !== null) {
              // Backspace in the empty box lets the pick go, as it would a word.
              setSaid(last ? `Choice cleared. Start studies ${last.name}.` : "Choice cleared.");
              setPicked(null);
            }
          }}
        />
        <button
          ref={linkBtn}
          type="button"
          class={toLock !== null ? "link-btn set" : "link-btn"}
          aria-expanded={linkOpen}
          aria-label={linkButton(address)}
          title={linkButton(address)}
          onClick={() => {
            setListOpen(false);
            setError("");
            setLinkOpen(!linkOpen);
          }}
        >
          <Icon name="link" />
        </button>
        {hotkey && address === "" && (
          // Not beside a link: the hotkey starts without it. For the eye; Start carries it for screen readers (aria-keyshortcuts).
          <kbd class="composer-key" aria-hidden="true" title={`${hotkey} starts or stops a session from anywhere on this computer.`}>
            {hotkey}
          </kbd>
        )}
        <button type="submit" class="btn-start" disabled={busy} aria-keyshortcuts={address === "" ? ariaShortcut(hotkey) : undefined}>
          Start
        </button>
      </div>
      {linkOpen && (
        <LinkSlip
          link={link}
          keys={unlocks}
          text={address}
          whole={whole}
          error={error}
          onText={(value) => {
            setAddress(value);
            setError("");
          }}
          onWhole={setWhole}
          onClose={() => {
            setLinkOpen(false);
            setError("");
            linkBtn.current?.focus({ preventScroll: true });
          }}
          onLeave={() => {
            setLinkOpen(false);
            setError("");
          }}
        />
      )}
      {/* Quiet: only while nothing else speaks over the composer. */}
      <BlockCue blocking={blocking} settled={settled} busy={showList || linkOpen || fresh || error !== "" || tracking !== undefined} />
      {/* A lucky visitor that is here (spec 2.15), as quiet: with none here this adds nothing. */}
      <LuckySlip garden={garden} secs={null} busy={showList || linkOpen || fresh || error !== "" || tracking !== undefined} />
      {error && !linkOpen && (
        <p class="composer-error" id="composer-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

// WebKit sends a pointermove when the list appears or scrolls under a pointer that has not moved. That must not
// take the keyboard's choice (Enter would then pick whatever row the still pointer sits on), so a row follows the
// pointer only when the pointer really moved since the last pointermove anywhere in the window.
let lastPointer = "";
let pointerBefore = "";
window.addEventListener(
  "pointermove",
  (e) => {
    pointerBefore = lastPointer;
    lastPointer = `${e.screenX},${e.screenY}`;
  },
  { capture: true, passive: true },
);
export function pointerMoved(e: PointerEvent): boolean {
  return `${e.screenX},${e.screenY}` !== pointerBefore;
}

/**
 * The focused/idle/distracted bar: one glyph a cell, each part its own glyph so colour is never the only cue. It has as many cells as its room holds,
 * so no part of it is ever cut off: the full count beside a short name in a wide window, fewer beside a long one or with the sidebar out.
 */
const BAR_MOST = 20;
const BAR_LEAST = 8;
const BAR_GLYPH = { focused: "\u2501", idle: "\u2504", distracted: "\u2573" } as const;

function Running({
  garden,
  session,
  subject,
  tracking,
  blocking,
  settled,
  hotkey,
  link,
  missed,
  onStopped,
}: {
  /** For the line about lucky visitors. */
  garden: Garden;
  session: Session;
  subject: Subject | undefined;
  tracking: boolean;
  blocking: Blocks;
  settled: boolean;
  hotkey: string;
  link: LinkState | undefined;
  /** Whether a link still waits at the composer: this session was started from elsewhere, without it. */
  missed: boolean;
  onStopped(text: string, stopped: Stopped): void;
}) {
  const [now, setNow] = useState(() => store.now());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The subject's colour, for the state's mark and the focused part of the bar.
  const box = useColor<HTMLDivElement>(subject?.color);
  // When its focused seconds were last seen to change, so the timer runs on from there between samples, or between the clock's ticks (`tick`: at first
  // sight, when the last one came as near as the session can tell).
  const seen = useRef({ focusedS: session.focusedS, at: store.now(), tick: lastTickAt(session, store.now()) });
  if (seen.current.focusedS !== session.focusedS) seen.current = { focusedS: session.focusedS, at: store.now(), tick: store.now() };
  useEffect(() => {
    setNow(store.now());
    const id = setInterval(() => setNow(store.now()), 1000);
    return () => clearInterval(id);
  }, [session.id, session.focusedS]);
  // With Tracking off (or no tracker) the clock drives the session, whatever class a last sample had: no state word, and the clock's timer.
  const word = tracking ? stateWord(session.state) : null;
  // Handed to the clock mid-session: the timer runs on from here, not from a last focused sample that may be long past.
  const clocked = useRef(word === null);
  if (word === null && !clocked.current) seen.current.tick = store.now();
  clocked.current = word === null;
  // Without samples (the clock drives it, P2's rule) the timer runs on from the last tick; with them, from the last sample, and only while focused.
  const secs = word === null ? liveSeconds(session.focusedS, seen.current.tick, now) : trackedSeconds(session.focusedS, seen.current.at, now, word === "Focused");
  const mins = Math.floor(secs / 60);
  const name = subject?.name ?? "Your subject";
  const counting = secs >= COUNTS_FROM_S;
  const legend = barLegend(secs, session.idleS, session.distractedS);
  const aside = counting ? barAside(session.idleS, session.distractedS) : "Counts from 10:00";
  // The bar's room is what the state, the name, the timer and Stop leave. The bar is cut to the cells that fit there, and its figures show under it
  // only when they fit whole: a figure cut mid-word says less than none.
  // The Start/Stop hotkey (P7) shows before Stop only where it costs the bar nothing: it is left out, and measured out of sight, wherever the bar
  // would lose a cell or its figures to it.
  const room = useRef<HTMLParagraphElement>(null);
  const cellsEl = useRef<HTMLSpanElement>(null);
  const asideEl = useRef<HTMLSpanElement>(null);
  const keyEl = useRef<HTMLElement>(null);
  const [fit, setFit] = useState({ cells: BAR_MOST, aside: true, key: false });
  const shown = useRef(fit.cells);
  shown.current = fit.cells;
  const keyIn = useRef(fit.key);
  keyIn.current = fit.key;
  useLayoutEffect(() => {
    const box = room.current;
    if (!box) return;
    const measure = (): void => {
      const cell = (cellsEl.current?.getBoundingClientRect().width ?? 0) / shown.current;
      const figures = asideEl.current?.scrollWidth ?? 0;
      // The hotkey's width with the gap beside it (0 when a narrow window has taken it out of the page), and the bar's room without it.
      const keyWidth = keyEl.current?.offsetWidth ?? 0;
      const key = keyWidth > 0 ? keyWidth + (parseFloat(getComputedStyle(box.parentElement ?? box).columnGap) || 0) : 0;
      const open = box.clientWidth + (keyIn.current ? key : 0);
      const keyFits = runKeyFits(open, key, Math.max(BAR_MOST * cell, figures));
      const width = keyFits ? open - key : open;
      const cells = fitCells(width, cell, BAR_LEAST, BAR_MOST);
      const fits = figures <= width;
      setFit((was) => (was.cells === cells && was.aside === fits && was.key === keyFits ? was : { cells, aside: fits, key: keyFits }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [aside, hotkey]);
  const [f, i, d] = barCells(secs, session.idleS, session.distractedS, fit.cells);

  const stop = async (): Promise<void> => {
    setBusy(true);
    let stopped: Stopped | undefined;
    const ok = await attempt(async () => {
      stopped = await store.stopSession();
    }, setError);
    setBusy(false);
    if (ok && stopped) onStopped(stopText(name, stopped), stopped);
  };

  return (
    <div class="composer running" role="group" aria-label="Session running" tabIndex={-1}>
      <div class="composer-box" ref={box}>
        {word && (
          <p class={`run-state state-${word.toLowerCase()}`}>
            <span class="live" aria-hidden="true" />
            {word}
            <span class="unseen">, </span>
          </p>
        )}
        <p class="run-what" title={name}>
          {subject && <Dot color={subject.color} />}
          <b class="run-name">{name}</b>
        </p>
        <p class="run-bar" ref={room}>
          <span class="bar" role="img" aria-label={legend} title={legend} ref={cellsEl}>
            <span class="bar-f">
              {BAR_GLYPH.focused.repeat(f)}
            </span>
            <span class="bar-i">{BAR_GLYPH.idle.repeat(i)}</span>
            <span class="bar-d">{BAR_GLYPH.distracted.repeat(d)}</span>
          </span>
          <span class={fit.aside ? "run-legend" : "run-legend cut"} aria-hidden="true" ref={asideEl}>
            {aside}
          </span>
        </p>
        <p class={word === null || word === "Focused" ? "run-time" : "run-time held"} role="timer" aria-label={`Time focused, ${mins} min`}>
          {clockText(secs)}
        </p>
        {hotkey && (
          // The way to stop without coming back to this window, for the eye; Stop carries it for screen readers (aria-keyshortcuts).
          <kbd ref={keyEl} class={fit.key ? "composer-key" : "composer-key cut"} aria-hidden="true" title={`${hotkey} stops the session from anywhere on this computer.`}>
            {hotkey}
          </kbd>
        )}
        <button type="button" class="btn-stop" disabled={busy} title={hotkey ? `Stop (${hotkey})` : undefined} aria-keyshortcuts={ariaShortcut(hotkey)} onClick={() => void stop()}>
          Stop
        </button>
      </div>
      <LinkCue link={error === "" ? link : undefined} missed={missed} />
      <BlockCue blocking={blocking} settled={settled} busy={error !== "" || isLocked(link)} />
      {/* How far the next lucky visitor is, or that one is here (spec 2.15): only in a session the user started. */}
      <LuckySlip garden={garden} secs={secs} busy={error !== ""} />
      {!counting && <p class="unseen">This session counts from 10 minutes.</p>}
      {error && (
        <p class="composer-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
