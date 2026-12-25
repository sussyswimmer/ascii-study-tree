// Locking a session to a link, at the composer (spec 2.16; what it says is link-rules.ts). Before Start: a button beside the question opens a slip over the
// composer with the link's field, or how to add the browser's extension when no browser answers. While a locked session runs: one line over the timer bar.
// The link lives in the composer until its Start and is kept nowhere; the app never sends it back (types.ts LinkState).

import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { LinkState } from "../state/store";
import { store } from "../state/store";
import { attempt, Icon, useEscape } from "./bits";
import "./link.css";
import { isFront, isLocked, LINK_FIELD, LINK_LABEL, linkLine, linkNote, linkSaid, NOT_LOCKED, readLink, readySaid, REMOVE_LINK, SET_UP, WHOLE_LABEL } from "./link-rules";

/** The slip before Start. `error` is the composer's own, shown here while the slip covers its place. */
export function LinkSlip({
  link,
  keys,
  text,
  whole,
  error,
  onText,
  onWhole,
  onClose,
  onLeave,
}: {
  link: LinkState | undefined;
  /** The hotkey that unlocks. */
  keys: string;
  text: string;
  whole: boolean;
  error: string;
  onText(text: string): void;
  onWhole(whole: boolean): void;
  onClose(): void;
  /** Something else on the page has focus now: a panel, a card. */
  onLeave(): void;
}) {
  const id = useId();
  const slip = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const setUp = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  useEscape(true, onClose);
  const browser = link?.browser ?? null;
  // Focus goes to what there is to do as the slip opens, and to the field when the browser answers while the steps show. Never out of anything else.
  const opened = useRef(false);
  useLayoutEffect(() => {
    const now = document.activeElement;
    const free = !opened.current || now === null || now === document.body || slip.current?.contains(now);
    opened.current = true;
    if (free) (browser === null ? setUp.current : field.current)?.focus({ preventScroll: true });
  }, [browser === null]);
  // The slip lies over the panels, so it goes when one of them is turned to. Another window in front does not close it: the set-up takes the user there.
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => {
    const moved = (e: FocusEvent): void => {
      if (e.target instanceof Element && e.target !== document.body && !e.target.closest(".composer")) leave.current();
    };
    document.addEventListener("focusin", moved);
    return () => document.removeEventListener("focusin", moved);
  }, []);
  const reveal = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    if (await attempt(() => store.setUpLink(), setProblem)) setShown(true);
    setBusy(false);
  };
  const bad = error !== "" || (text.trim() !== "" && readLink(text) === null);
  return (
    <div ref={slip} class="link-slip" role="group" aria-label={LINK_LABEL}>
      <header class="link-head">
        <Icon name="link" />
        <h2>{LINK_LABEL}</h2>
        <span class="link-ready" role="status">
          {browser !== null && readySaid(browser)}
        </span>
        <button type="button" class="icon-btn" aria-label="Close" title="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {browser !== null ? (
        <>
          <div class="link-row">
            <input
              ref={field}
              class="field"
              type="text"
              inputMode="url"
              aria-label={LINK_FIELD}
              aria-describedby={`${id}-note`}
              aria-invalid={bad}
              placeholder={LINK_FIELD}
              value={text}
              autoComplete="off"
              autoCapitalize="off"
              spellcheck={false}
              onInput={(e) => onText(e.currentTarget.value)}
            />
            <label class="check link-whole">
              <input type="checkbox" checked={whole || isFront(text)} disabled={isFront(text)} onChange={(e) => onWhole(e.currentTarget.checked)} />
              {WHOLE_LABEL}
            </label>
          </div>
          <p class={bad ? "link-note bad" : "link-note"} id={`${id}-note`} role={error ? "alert" : undefined}>
            {error || linkNote(text, whole, keys)}
          </p>
        </>
      ) : (
        <>
          <p class="link-note">{SET_UP.why}</p>
          <ol class="link-steps">
            {SET_UP.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <div class="link-row">
            <button type="button" class="btn small" ref={setUp} aria-disabled={busy} onClick={() => void reveal()}>
              {SET_UP.button}
            </button>
            {text !== "" && (
              <button
                type="button"
                class="btn small"
                onClick={() => {
                  onText("");
                  setUp.current?.focus({ preventScroll: true });
                }}
              >
                {REMOVE_LINK}
              </button>
            )}
            <p class={problem || error ? "link-note bad" : "link-note"} role={problem || error ? "alert" : "status"}>
              {problem || error || (shown ? SET_UP.waits : "")}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

/** The line over the timer bar while a locked session runs: how the lock stands, the keys that unlock it, and the one thing to do about it, if any.
 * `missed`: a link waited at the composer and the session was started from elsewhere, without it. */
export function LinkCue({ link, missed }: { link: LinkState | undefined; missed: boolean }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = isLocked(link);
  const phase = link?.phase;
  useEffect(() => setError(""), [phase]);
  // The line for screen readers is there before its words are, so the first of them are read too.
  const [say, setSay] = useState("");
  const words = locked ? linkSaid(link) : missed && phase === "off" ? NOT_LOCKED : "";
  useEffect(() => setSay(words), [words]);
  const line = locked ? linkLine(link) : null;
  const act = async (button: HTMLElement): Promise<void> => {
    if (busy || !line?.button) return;
    const { action } = line.button;
    const had = document.activeElement === button;
    setBusy(true);
    setError("");
    const done = await attempt(async () => {
      await store.linkDo(action);
    }, setError);
    setBusy(false);
    // The button goes with what it did: focus stays at the composer.
    if (done && had) document.querySelector<HTMLElement>(".composer")?.focus({ preventScroll: true });
  };
  return (
    <>
      <span class="unseen" role="status">
        {say}
      </span>
      {line && (
        // "tracking": the shell's slip over the composer, for which every card already leaves room.
        <div class={`tracking link-cue ${line.tone}`}>
          <Icon name="link" />
          <span class="link-cue-text" title={line.text}>{error || line.text}</span>
          {line.button && (
            <button type="button" class="link-cue-do" aria-disabled={busy} onClick={(e) => void act(e.currentTarget)}>
              {line.button.text}
            </button>
          )}
        </div>
      )}
      {!line && words !== "" && (
        <div class="tracking link-cue wait">
          <Icon name="link" />
          <span class="link-cue-text">{words}</span>
        </div>
      )}
    </>
  );
}
