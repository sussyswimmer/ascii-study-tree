// Blocking that says when it cannot work (spec 2.7 "Lock-in"; what it says is blocking-rules.ts). Two places:
// - the status line at the head of the Blocklist in Rules: that blocking works in sessions you start, or the one reason it does not;
// - one quiet line at the composer, where a session is started and while one the user started runs, on a Mac that does not let Tilth read window
//   titles: no site can be blocked there, and nothing else would say so. Its button opens Rules at the "Window titles" row, whose buttons ask macOS.
//   It can be put away until Tilth starts again, and is read out once a launch.
// The composer's line shows nowhere titles can be read (every Windows and Linux computer), and not where Tracking or Lock-in was switched off.

import { useEffect, useRef, useState } from "preact/hooks";
import { store } from "../state/store";
import { Icon, useFocusKept } from "./bits";
import "./blocking.css";
import { type Blocking, type BlockingInput, type BlockRule, blockingStatus, CUE_FIX, CUE_HIDE, cueMayApply, cueSaid, cueShown, cueText, STATUS_FIX } from "./blocking-rules";

// ---- asking for the "Window titles" row ----

const asked = new Set<() => void>();
/** When the row was last asked for (performance.now), so a panel that opens for it knows; a wish nobody took soon is forgotten. */
let wishAt = Number.NEGATIVE_INFINITY;
const WISH_MS = 2000;

/** Opens Rules at its "Window titles" row, with focus on it: the shell opens the panel, and the panel points at the row. */
export function askTitlesRow(): void {
  wishAt = performance.now();
  for (const listener of [...asked]) listener();
}

/** Hears askTitlesRow. Returns the function that stops listening. */
export function onTitlesRowAsked(listener: () => void): () => void {
  asked.add(listener);
  return () => asked.delete(listener);
}

/** Whether the row was just asked for, once: the panel that takes the wish points at the row. */
export function takeTitlesWish(): boolean {
  const due = performance.now() - wishAt < WISH_MS;
  wishAt = Number.NEGATIVE_INFINITY;
  return due;
}

// ---- the rules, for the composer ----

const changed = new Set<(rules: readonly BlockRule[]) => void>();

/** The Rules panel has read the rules again (after each change it makes): whoever shows what the blocklist can do takes them, with no read of its own. */
export function rulesChanged(rules: readonly BlockRule[]): void {
  for (const listener of [...changed]) listener(rules);
}

/** The blocklist as last read, kept through the composer's swap between the question and the timer bar, so the line does not blink at Start. */
let lastRules: readonly BlockRule[] | undefined;

/** The live rules while `wanted`: read as the composer shows and after any change to the garden made here (a rule restored from the trash), and taken
 * from the Rules panel whenever it reads them. Undefined until first read. */
function useBlockRules(wanted: boolean): readonly BlockRule[] | undefined {
  const [rules, setRules] = useState(lastRules);
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    const read = (): void => {
      store.listRules().then(
        (next) => {
          lastRules = next;
          if (!gone) setRules(next);
        },
        (e: unknown) => console.error("Tilth: the composer cannot read the blocklist.", e),
      );
    };
    read();
    const offGarden = store.onChange(read);
    const offRules = onRulesChanged((next) => {
      lastRules = next;
      setRules(next);
    });
    return () => {
      gone = true;
      offGarden();
      offRules();
    };
  }, [wanted]);
  return wanted ? rules : undefined;
}

function onRulesChanged(listener: (rules: readonly BlockRule[]) => void): () => void {
  changed.add(listener);
  return () => changed.delete(listener);
}

// ---- the composer's line ----

/** Put away until Tilth starts again. */
let hiddenThisLaunch = false;
/** Read out already since Tilth started. */
let saidThisLaunch = false;

/** Focus stays at the composer when the slip goes: its box, or the timer bar. */
const toComposer = (): void =>
  (document.querySelector<HTMLElement>(".composer input") ?? document.querySelector<HTMLElement>(".composer"))?.focus({ preventScroll: true });

/**
 * The composer's one line, as a slip over it (never in its box, so nothing in the timer bar moves). `busy` while something else speaks there.
 * It comes after the box in the page, so Tab reaches Start or Stop first. It is read out once the garden's opening is over (`settled`): words that come
 * while the shell is still hidden are said by nobody.
 */
export function BlockCue({ blocking, busy, settled }: { blocking: Omit<BlockingInput, "rules">; busy: boolean; settled: boolean }) {
  const may = cueMayApply(blocking);
  const rules = useBlockRules(may);
  const [hidden, setHidden] = useState(hiddenThisLaunch);
  const [say, setSay] = useState("");
  const shown = cueShown(rules ? blockingStatus({ ...blocking, rules }) : undefined, hidden, busy);
  // Read once a launch: the words come into a line that was there before them. After that the button carries them (aria-describedby).
  useEffect(() => {
    if (!shown || !settled || saidThisLaunch) return;
    saidThisLaunch = true;
    setSay(cueSaid(blocking.titles));
  }, [shown, settled, blocking.titles]);
  // It goes by itself when the permission comes, and may have focus then.
  const slip = useRef<HTMLDivElement>(null);
  useFocusKept(slip, !shown, toComposer);
  if (!may) return null;
  const hide = (): void => {
    hiddenThisLaunch = true;
    setHidden(true);
    toComposer();
  };
  return (
    <>
      <span class="unseen" role="status">
        {say}
      </span>
      {shown && (
        // "tracking": the shell's slip over the composer, for which every card already leaves room.
        <div ref={slip} class="tracking block-cue">
          <span class="block-cue-mark" aria-hidden="true">
            {"\u25cb"}
          </span>
          <span id="block-cue-text">{cueText(blocking.titles)}</span>
          <button type="button" class="block-cue-fix" aria-describedby="block-cue-text" onClick={askTitlesRow}>
            {CUE_FIX}
          </button>
          <button type="button" class="block-cue-hide" aria-label={CUE_HIDE} title={CUE_HIDE} onClick={hide}>
            <Icon name="close" />
          </button>
        </div>
      )}
    </>
  );
}

// ---- the Blocklist's status line ----

/** At the head of the Blocklist: that blocking works, or the one reason it does not, and where titles are the cause, the way to their row. */
export function BlockStatus({ status, onTitles }: { status: Blocking; onTitles(): void }) {
  // Every rule that is on blocks: a full mark. Where some or all do not, a hollow one: quiet where the user chose it (a switch, an empty list), warm
  // where nobody did (rules that wait for the titles, a computer that gives no window).
  const whole = status.works && !status.cue;
  const tone = whole ? "fine" : status.cue || status.why === "unavailable" ? "held" : "off";
  // Its button goes when the permission comes.
  const box = useRef<HTMLDivElement>(null);
  useFocusKept(box, !status.toTitles, () => box.current?.closest<HTMLElement>(".panel")?.focus({ preventScroll: true }));
  return (
    <div ref={box} class={`block-status ${tone}`}>
      <p id="rules-block-status" role="status">
        <span class="block-status-mark" aria-hidden="true">
          {whole ? "\u25cf" : "\u25cb"}
        </span>
        {status.text}
      </p>
      {status.toTitles && (
        <button type="button" class="btn small" aria-describedby="rules-block-status" onClick={onTitles}>
          {STATUS_FIX}
        </button>
      )}
    </div>
  );
}
