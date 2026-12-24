// Locking a session to a link, at the composer (spec 2.15; what it says is link-rules.ts). Before Start: a button beside the question opens a slip over the
// composer with the link's field, or how to add the browser's extension when no browser answers. While a locked session runs: one line over the timer bar.
// The link lives in the composer until Start and is kept nowhere; the app never sends it back (types.ts LinkState).

import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { LinkState } from "../state/store";
import { store } from "../state/store";
import { attempt, Icon, useEscape } from "./bits";
import "./link.css";
import { isFront, isLocked, LINK_FIELD, LINK_LABEL, linkLine, linkNote, linkSaid, readLink, readySaid, SET_UP, WHOLE_LABEL } from "./link-rules";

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
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const setUp = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  useEscape(true, onClose);
  const browser = link?.browser ?? null;
  // Focus goes to what there is to do as the slip opens, and to the field when the browser answers while the steps show.
  useLayoutEffect(() => {
    (browser === null ? setUp.current : field.current)?.focus({ preventScroll: true });
  }, [browser === null]);
  const reveal = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem("");
    if (await attempt(() => store.setUpLink(), setProblem)) setShown(true);
    setBusy(false);
  };
  const bad = error !== "" || (text.trim() !== "" && readLink(text) === null);
  return (
    <div class="link-slip" role="group" aria-label={LINK_LABEL}>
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
            <p class={problem || error ? "link-note bad" : "link-note"} role={problem || error ? "alert" : "status"}>
              {problem || error || (shown ? SET_UP.waits : "")}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

/** The line over the timer bar while a locked session runs: how the lock stands, the keys that unlock it, and the one thing to do about it, if any. */
export function LinkCue({ link }: { link: LinkState | undefined }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = isLocked(link);
  const phase = link?.phase;
  useEffect(() => setError(""), [phase]);
  // The line for screen readers is there before its words are, so the first of them are read too.
  const [say, setSay] = useState("");
  const words = link ? linkSaid(link) : "";
  useEffect(() => setSay(words), [words]);
  const line = locked ? linkLine(link) : null;
  const act = async (): Promise<void> => {
    if (busy || !line?.button) return;
    const { action } = line.button;
    setBusy(true);
    setError("");
    await attempt(async () => {
      await store.linkDo(action);
    }, setError);
    setBusy(false);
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
            <button type="button" class="link-cue-do" aria-disabled={busy} onClick={() => void act()}>
              {line.button.text}
            </button>
          )}
        </div>
      )}
    </>
  );
}
