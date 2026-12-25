// Window titles on a Mac (spec 2.8 "How P8 puts Tilth on a Mac"): macOS lets Tilth read them only with its Accessibility permission. It is asked
// for once, in onboarding's last step, and after that from the "Window titles" row of the Rules panel's Detection section. Both have the button Open
// System Settings (macOS's own prompt the first time). The tracker sees the permission given within a few seconds, and both then say so by themselves.
// Once System Settings was asked for there is also Restart Tilth, for a Mac on which a running program does not see it. What they say is in mac-rules.ts.

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { type Session, store, type Titles, type TitlesList } from "../state/store";
import { Steps, useFocusKept } from "./bits";
import {
  restartNote,
  TITLES_GIVEN,
  TITLES_LATER,
  TITLES_OPEN,
  TITLES_POINTS,
  TITLES_RESTART,
  TITLES_TITLE,
  TITLES_WITHOUT,
  titlesAsked,
  titlesLede,
  titlesNote,
  titlesRowAsked,
} from "./mac-rules";
import "./titles.css";

/** Whether System Settings has been asked for since Tilth started. It is kept here, so the row in Rules still says what to do there after onboarding
 * asked, or after the panel was closed and opened again. */
let askedOnce = false;

/** The two buttons' work: asking macOS, and starting Tilth again. One at a time; what the store says to either is kept in `error`. */
function useTitles(): { asked: boolean; busy: boolean; error: string; ask(): void; restart(): void } {
  const [asked, setAsked] = useState(askedOnce);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const waiting = useRef(false);
  const run = (work: () => Promise<void>, then?: () => void): void => {
    if (waiting.current) return;
    waiting.current = true;
    setBusy(true);
    setError("");
    work()
      .then(then, (e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        waiting.current = false;
        setBusy(false);
      });
  };
  return {
    asked,
    busy,
    error,
    ask: () =>
      run(
        () => store.askTitles(),
        () => {
          askedOnce = true;
          setAsked(true);
        },
      ),
    // The page goes away with Tilth, so only a restart that could not be made comes back here.
    restart: () => run(() => store.restartApp()),
  };
}

type Open = Pick<Session, "source"> | null;

/**
 * Onboarding's last step, on a Mac that does not let Tilth read window titles. Not now ends onboarding as Skip does elsewhere. Everything asked
 * before it is already saved, so a restart from here (Tilth's, or macOS's own "Quit & Reopen") loses nothing, and the tour comes after it.
 */
export function TitlesStep({ at, of, titles, list, open, onFinish }: { at: number; of: number; titles: Titles; list: TitlesList | undefined; open: Open; onFinish(): void }) {
  const { asked, busy, error, ask, restart } = useTitles();
  const given = titles === "on";
  const first = useRef<HTMLButtonElement>(null);
  // Again once the permission is there: the button that had focus is gone, and Done is the way on.
  useLayoutEffect(() => first.current?.focus(), [given]);
  const ends = restartNote(open);
  const next = ends ? `${titlesAsked(list)} ${ends}` : titlesAsked(list);
  return (
    <div class="onboard-wrap">
      <section class="card onboard" role="dialog" data-own-keys aria-labelledby="ob-titles-title" aria-describedby="ob-titles-lede">
        <header class="card-head">
          <span class="mark" aria-hidden="true">
            \|/
          </span>
          <Steps at={at} of={of} />
        </header>
        <h1 id="ob-titles-title">{TITLES_TITLE}</h1>
        <p id="ob-titles-lede" class="ob-lede">
          {titlesLede(list)}
        </p>
        <ul class="ob-points">
          {TITLES_POINTS.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        {!given && (
          <p class="ob-label">
            {TITLES_WITHOUT} {TITLES_LATER}
          </p>
        )}
        {/* Here from the start, so what comes into it is read out. */}
        <p class={given || asked ? "ob-asked" : "ob-asked none"} role="status">
          {given ? TITLES_GIVEN : asked && next}
        </p>
        {error && !given && (
          <p class="ob-error" role="alert">
            {error}
          </p>
        )}
        {given ? (
          <footer key="given" class="card-foot">
            <button ref={first} type="button" class="btn primary" onClick={onFinish}>
              Done
            </button>
          </footer>
        ) : (
          <footer key="ask" class="card-foot">
            <button type="button" class="btn quiet" onClick={onFinish}>
              Not now
            </button>
            {asked && (
              <button type="button" class="btn" aria-disabled={busy ? true : undefined} onClick={restart}>
                {TITLES_RESTART}
              </button>
            )}
            <button ref={first} type="button" class="btn primary" aria-disabled={busy ? true : undefined} onClick={ask}>
              {TITLES_OPEN}
            </button>
          </footer>
        )}
      </section>
    </div>
  );
}

/** The "Window titles" row of the Rules panel's Detection section: On, or Off with what stops working and the way to turn it on. */
export function TitlesRow({
  titles,
  list,
  open,
  pointed,
  onLeave,
}: {
  titles: Titles;
  list: TitlesList | undefined;
  open: Open;
  /** Just pointed at from where blocking says it needs this (blocking.tsx): lit, until focus leaves the row or the titles can be read (`onLeave`). */
  pointed?: boolean;
  onLeave?(): void;
}) {
  const { asked, busy, error, ask, restart } = useTitles();
  const ends = restartNote(open);
  const ctl = useRef<HTMLDivElement>(null);
  const given = titles === "on";
  // The buttons go as the permission comes, whether or not it was asked for here, and the focus one of them had goes to the panel, not out of it.
  useFocusKept(ctl, given, () => ctl.current?.closest<HTMLElement>(".panel")?.focus({ preventScroll: true }));
  // There is nothing left to point at then. The focus leaving says so too, but not in WebKit, where a button that is taken away sends no focusout.
  useLayoutEffect(() => {
    if (given) onLeave?.();
  }, [given]);
  const described = ["rules-titles-note", asked ? "rules-titles-asked" : "", error ? "rules-titles-err" : ""].filter(Boolean).join(" ");
  return (
    <div
      class={`set-row titles-row${titles === "on" ? "" : " off"}${pointed ? " pointed" : ""}`}
      onFocusOut={(e) => {
        if (pointed && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) onLeave?.();
      }}
    >
      <div class="set-text">
        <p class="set-label" id="rules-titles-label">
          Window titles
        </p>
        <p class="set-note" id="rules-titles-note">
          {titlesNote(titles, list)}
        </p>
      </div>
      <div ref={ctl} class="set-ctl">
        {titles === "on" ? (
          <span class="set-value">On</span>
        ) : (
          <>
            <button type="button" class="btn small" aria-describedby={described} aria-disabled={busy ? true : undefined} onClick={ask}>
              {TITLES_OPEN}
            </button>
            {asked && (
              <button type="button" class="btn small" aria-describedby={described} aria-disabled={busy ? true : undefined} onClick={restart}>
                {TITLES_RESTART}
              </button>
            )}
          </>
        )}
      </div>
      <p class={asked ? "set-note set-wide hint" : "set-note set-wide hint none"} id="rules-titles-asked" role="status">
        {asked && (titles === "on" ? TITLES_GIVEN : ends ? `${titlesRowAsked(titles, list)} ${ends}` : titlesRowAsked(titles, list))}
      </p>
      {error && titles !== "on" && (
        <p class="panel-error set-wide" id="rules-titles-err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
