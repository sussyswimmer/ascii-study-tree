// The app shell (decision 40, spec 2.11): calm by default, the garden fills the window with a slim rail on the left and a composer floating at the
// bottom; the rail slides out the full sidebar over the garden. Panels are Preact components; the garden (main.ts) is a GardenHost.

import { render } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { type Garden, store } from "../state/store";
import { useEscape } from "./bits";
import { Composer } from "./composer";
import type { GardenHost, ShellApi } from "./host";
import { Onboarding } from "./onboarding";
import { SettingsPanel, SubjectPanel } from "./panels";
import { GOAL_MET_TEXT, topLine } from "./shell-rules";
import { Side } from "./sidebar";

/** The panel showing beside the garden, if any: one at a time. */
export type Panel = { kind: "subject"; id: string } | { kind: "settings" };

/** How long a stopped session's result, or the goal's note, shows before it fades away. */
const RESULT_MS = 4500;

/** The quiet top line at the top right (spec 2.12): the streak (best in its title) and today against its goal, with the goal's note under it. */
function TopLine({ garden, beside, note }: { garden: Garden; beside: boolean; note: number }) {
  const line = topLine(garden.today, garden.streak);
  return (
    <div class={beside ? "topline beside" : "topline"}>
      <p class="top-text">
        <span title={line.best}>
          {line.streak}
          <span class="unseen">, {line.best.toLowerCase()}</span>
        </span>
        <span class="unseen">, today </span>
        <span class={garden.today.streakDay ? "top-day met" : "top-day"}>{line.day}</span>
      </p>
      {note > 0 && (
        <p class="goal-note" key={note} aria-hidden="true">
          {GOAL_MET_TEXT}
        </p>
      )}
    </div>
  );
}

/** The garden as the store has it, read again after every change and every tick. Reads never overlap; a burst of changes costs at most two. */
function useGarden(): { garden: Garden | undefined; failed: boolean; reload: () => void } {
  const [garden, setGarden] = useState<Garden | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const state = useRef({ reading: false, again: false, alive: true });
  const reload = useCallback(() => {
    const s = state.current;
    if (s.reading) {
      s.again = true;
      return;
    }
    s.reading = true;
    void (async () => {
      do {
        s.again = false;
        try {
          const next = await store.getGarden();
          if (s.alive) {
            setGarden(next);
            setFailed(false);
          }
        } catch (e) {
          console.error("Tilth: the shell could not read the store.", e);
          if (s.alive) setFailed(true);
        }
      } while (s.again && s.alive);
      s.reading = false;
    })();
  }, []);
  useEffect(() => {
    state.current.alive = true;
    reload();
    const off = store.onChange(reload);
    let offTick: (() => void) | undefined;
    let gone = false;
    store.onTick(reload).then(
      (stop) => (gone ? stop() : (offTick = stop)),
      (e: unknown) => console.error("Tilth: the shell cannot hear ticks.", e),
    );
    return () => {
      gone = true;
      state.current.alive = false;
      off();
      offTick?.();
    };
  }, [reload]);
  return { garden, failed, reload };
}

/** The garden's motion state, kept current. */
function useMotion(host: GardenHost): { paused: boolean; calm: boolean; canReplay: boolean } {
  const read = (): { paused: boolean; calm: boolean; canReplay: boolean } => ({ paused: host.paused, calm: host.calm, canReplay: host.canReplay });
  const [motion, setMotion] = useState(read);
  useEffect(() => host.onMotion(() => setMotion(read())), [host]);
  return motion;
}

function App({ host, api }: { host: GardenHost; api: { open?: (id: string) => boolean } }) {
  const { garden, failed, reload } = useGarden();
  const motion = useMotion(host);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [result, setResult] = useState<{ text: string; n: number } | null>(null);
  const [said, setSaid] = useState("");
  /** Counts the goals reached while open: a new one shows the note again. 0: none to show. */
  const [goalNote, setGoalNote] = useState(0);
  /** Whether onboarding shows: decided once, at the first read of the garden, and kept until it is done or skipped, so the rows Done creates one by one
   * never take it away midway (an error then still shows on it). */
  const [onboarding, setOnboarding] = useState<boolean | undefined>(undefined);
  const latest = useRef(garden);
  latest.current = garden;

  // With motion paused (or the OS asking for less), the sidebar and panels open and close without sliding or fading.
  useEffect(() => {
    document.documentElement.toggleAttribute("data-still", motion.paused);
  }, [motion.paused]);

  const openSubject = useCallback((id: string): boolean => {
    if (!latest.current?.subjects.some((s) => s.id === id)) return false;
    setPanel({ kind: "subject", id });
    return true;
  }, []);
  api.open = openSubject;

  // A subject deleted or merged away closes its panel.
  useEffect(() => {
    if (panel?.kind === "subject" && garden && !garden.subjects.some((s) => s.id === panel.id)) setPanel(null);
  }, [garden, panel]);

  const showResult = useCallback((text: string) => {
    setResult((r) => ({ text, n: (r?.n ?? 0) + 1 }));
    setSaid(text);
  }, []);
  useEffect(() => {
    if (!result) return;
    const id = setTimeout(() => setResult(null), RESULT_MS);
    return () => clearTimeout(id);
  }, [result]);

  // Today's goal reached: the rain falls (main.ts), and a short note shows under the top line and is read out.
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    store
      .onGoal(() => {
        setGoalNote((n) => (n > 0 ? n + 1 : 1));
        setSaid(GOAL_MET_TEXT);
        reload();
      })
      .then(
        (stop) => (gone ? stop() : (off = stop)),
        (e: unknown) => console.error("Tilth: the shell cannot hear the goal.", e),
      );
    return () => {
      gone = true;
      off?.();
    };
  }, [reload]);
  useEffect(() => {
    if (goalNote === 0) return;
    const id = setTimeout(() => setGoalNote(0), RESULT_MS);
    return () => clearTimeout(id);
  }, [goalNote]);

  const closePanel = useCallback(() => setPanel(null), []);
  useEscape(panel !== null, closePanel);

  useEffect(() => {
    if (!garden || onboarding !== undefined) return;
    setOnboarding(!host.placeholder && garden.sections.length === 0 && garden.subjects.length === 0 && garden.settings.onboarded !== "1");
  }, [garden, onboarding, host]);

  if (!garden || onboarding === undefined) {
    return failed ? (
      <p class="shell-note" role="alert">
        Tilth could not read your garden. Your study is safe; try opening Tilth again.
      </p>
    ) : null;
  }

  if (onboarding) {
    return (
      <Onboarding
        onFinish={() => {
          setOnboarding(false);
          reload();
        }}
      />
    );
  }

  return (
    <>
      <Side
        garden={garden}
        still={motion.paused}
        panel={panel}
        openSubject={openSubject}
        openSettings={() => setPanel((p) => (p?.kind === "settings" ? null : { kind: "settings" }))}
        home={() => host.home()}
        say={setSaid}
      />
      {garden.subjects.length > 0 && <TopLine garden={garden} beside={panel !== null} note={goalNote} />}
      <Composer garden={garden} onStopped={showResult} />
      {result && (
        <p class="result" key={result.n}>
          {result.text}
        </p>
      )}
      {panel?.kind === "subject" && <SubjectPanel key={panel.id} garden={garden} id={panel.id} onClose={closePanel} />}
      {panel?.kind === "settings" && <SettingsPanel motion={motion} host={host} garden={garden} onClose={closePanel} />}
      <p class="unseen" aria-live="polite">
        {said}
      </p>
    </>
  );
}

/** Mounts the shell into `root`. Call it once, after the garden's first read of the store. */
export function mountShell(root: HTMLElement, host: GardenHost): ShellApi {
  const api: { open?: (id: string) => boolean } = {};
  render(<App host={host} api={api} />, root);
  return { openSubject: (id) => api.open?.(id) ?? false };
}
