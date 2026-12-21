// The composer (spec 2.11): floats at the bottom centre over the garden. At rest it asks "What are you studying?", finds a subject as you type and offers
// to add a new one; Start starts it. While a session runs it is the Focus overlay: the subject, a live timer, the focused/idle/distracted bar and Stop.
// The timer ticks here once a second and redraws only the composer: it never asks the garden for a frame.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Garden, Session, Stopped, Subject } from "../state/store";
import { store } from "../state/store";
import { attempt, Dot, useColor } from "./bits";
import { addable, archivedNamed, clockText, COUNTS_FROM_S, exactSubject, findSubjects, liveSeconds, mostRecent, stopText } from "./shell-rules";

/** At most this many subjects are listed while typing. */
const SHOWN = 7;

export function Composer({ garden, onStopped }: { garden: Garden; onStopped(text: string, stopped: Stopped): void }) {
  const open = garden.openSession;
  const subject = open ? garden.subjects.find((s) => s.id === open.subjectId) : undefined;
  return open ? <Running session={open} subject={subject} onStopped={onStopped} /> : <Picker subjects={garden.subjects} />;
}

type Option = { kind: "subject"; subject: Subject } | { kind: "add"; name: string };

function Picker({ subjects }: { subjects: Subject[] }) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const chosen = picked ? subjects.find((s) => s.id === picked && !s.archived) : undefined;
  const options = useMemo((): Option[] => {
    const found: Option[] = findSubjects(subjects, text)
      .slice(0, SHOWN)
      .map((subject) => ({ kind: "subject", subject }));
    const name = addable(subjects, text);
    return name ? [...found, { kind: "add", name }] : found;
  }, [subjects, text]);
  const showList = listOpen && options.length > 0;
  const activeAt = Math.min(active, options.length - 1);

  const choose = async (option: Option): Promise<void> => {
    setError("");
    if (option.kind === "subject") {
      setPicked(option.subject.id);
      setText(option.subject.name);
      setListOpen(false);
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
      setText(made.name);
      setListOpen(false);
    }
    input.current?.focus();
  };

  const start = async (id: string): Promise<void> => {
    setBusy(true);
    const ok = await attempt(() => store.startSession(id), setError);
    setBusy(false);
    if (ok) {
      setText("");
      setPicked(null);
      setListOpen(false);
    }
  };

  const submit = (): void => {
    if (busy) return;
    setError("");
    const target = chosen ?? exactSubject(subjects, text) ?? (text.trim() === "" ? mostRecent(subjects) : undefined);
    if (target) {
      void start(target.id);
      return;
    }
    // Nothing to start yet: show the list to pick from (or to add the name typed).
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
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onFocusOut={(e) => {
        if (!(e.relatedTarget instanceof Node && form.current?.contains(e.relatedTarget))) setListOpen(false);
      }}
    >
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
      <div class="composer-box">
        {chosen ? <Dot color={chosen.color} class="lead" /> : <span class="dot lead ring" aria-hidden="true" />}
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="What are you studying?"
          aria-expanded={showList}
          aria-controls="composer-list"
          aria-autocomplete="list"
          aria-activedescendant={showList ? `composer-opt-${activeAt}` : undefined}
          aria-describedby={error ? "composer-error" : undefined}
          placeholder="What are you studying?"
          value={text}
          maxLength={80}
          autoComplete="off"
          spellcheck={false}
          onInput={(e) => {
            const value = e.currentTarget.value;
            setText(value);
            setPicked(null);
            setListOpen(true);
            setActive(0);
            setError("");
          }}
          onFocus={() => {
            if (text !== "" && !chosen) setListOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!showList) {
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
            }
          }}
        />
        <button type="submit" class="btn-start" disabled={busy}>
          Start
        </button>
      </div>
      {error && (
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
function pointerMoved(e: PointerEvent): boolean {
  return `${e.screenX},${e.screenY}` !== pointerBefore;
}

/** The focused/idle/distracted bar: one glyph a cell. P2 knows only focused time, so every cell is focused; idle and distracted stay at zero. */
const BAR_CELLS = 14;

function Running({ session, subject, onStopped }: { session: Session; subject: Subject | undefined; onStopped(text: string, stopped: Stopped): void }) {
  const [now, setNow] = useState(() => store.now());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const bar = useColor<HTMLSpanElement>(subject?.color);
  useEffect(() => {
    setNow(store.now());
    const id = setInterval(() => setNow(store.now()), 1000);
    return () => clearInterval(id);
  }, [session.id, session.focusedS]);
  const secs = liveSeconds(session, now);
  const mins = Math.floor(secs / 60);
  const name = subject?.name ?? "Your subject";
  const counting = secs >= COUNTS_FROM_S;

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
    <div class="composer running" role="group" aria-label="Session running">
      <div class="composer-box">
        <p class="run-what">
          {subject && <Dot color={subject.color} />}
          <b class="run-name">{name}</b>
        </p>
        <p class="run-bar">
          <span class="bar" role="img" aria-label={`${mins} min focused, 0 idle, 0 distracted`} ref={bar}>
            {"\u2501".repeat(BAR_CELLS)}
          </span>
          <span class="run-legend" aria-hidden="true">
            {counting ? `${mins} focused \u00b7 0 idle \u00b7 0 distracted` : "Counts from 10:00"}
          </span>
        </p>
        <p class="run-time" role="timer" aria-label="Time focused">
          {clockText(secs)}
        </p>
        <button type="button" class="btn-stop" disabled={busy} onClick={() => void stop()}>
          Stop
        </button>
      </div>
      {!counting && <p class="unseen">This session counts from 10 minutes.</p>}
      {error && (
        <p class="composer-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
