// The app shell (decision 40, spec 2.11): calm by default, the garden fills the window with a slim rail on the left and a composer floating at the
// bottom; the rail slides out the full sidebar over the garden. Panels are Preact components; the garden (main.ts) is a GardenHost.

import { render } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { type Garden, type Planted, type Stopped, store, type Unlock } from "../state/store";
import { useEscape } from "./bits";
import { Composer } from "./composer";
import type { GardenHost, ShellApi } from "./host";
import { Onboarding } from "./onboarding";
import { InboxPanel } from "./inbox";
import { CollectionPanel, SettingsPanel, SubjectPanel } from "./panels";
import { RulesPanel } from "./rules";
import { GOAL_MET_TEXT, newAnimals, type Note, plantNote, queueAnimals, queueNote, topLine } from "./shell-rules";
import { Side } from "./sidebar";
import { StatsPanel } from "./stats";

/** The panel showing beside the garden, if any: one at a time. */
export type Panel = { kind: "subject"; id: string } | { kind: "settings" } | { kind: "collection" } | { kind: "inbox" } | { kind: "stats" } | { kind: "rules" };

/** How far left the top line moves to clear the panel. */
const besideOf = (panel: Panel | null): false | "panel" | "wide" | "stats" =>
  panel === null ? false : panel.kind === "stats" ? "stats" : panel.kind === "inbox" || panel.kind === "rules" ? "wide" : "panel";

/** How long a stopped session's result, or a note (the goal met, a plant, an animal), shows before it fades away. */
const RESULT_MS = 4500;

/** The quiet top line at the top right (spec 2.12): the streak (best in its title) and today against its goal, with the current note under it. */
function TopLine({ garden, beside, note }: { garden: Garden; beside: false | "panel" | "wide" | "stats"; note: Note | undefined }) {
  const line = topLine(garden.today, garden.streak);
  return (
    <div class={beside === "wide" || beside === "stats" ? `topline beside ${beside}` : beside ? "topline beside" : "topline"}>
      <p class="top-text">
        <span title={line.best}>
          {line.streak}
          <span class="unseen">, {line.best.toLowerCase()}</span>
        </span>
        <span class="unseen">, today </span>
        <span class={garden.today.streakDay ? "top-day met" : "top-day"}>{line.day}</span>
      </p>
      {note && (
        <p class="goal-note" key={note.n} aria-hidden="true">
          {note.text}
        </p>
      )}
    </div>
  );
}

/**
 * The garden as the store has it, read again after every change and every tick, and (P5) after each tracker sample while a session is open and each
 * change to the inbox. Reads never overlap; a burst of changes costs at most two.
 */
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
    const offs: (() => void)[] = [];
    let gone = false;
    const hear = (what: string, listen: Promise<() => void>): void => {
      listen.then(
        (stop) => (gone ? stop() : offs.push(stop)),
        (e: unknown) => console.error(`Tilth: the shell cannot hear ${what}.`, e),
      );
    };
    hear("ticks", store.onTick(reload));
    hear("samples", store.onSample(reload));
    hear("the inbox", store.onInbox(reload));
    return () => {
      gone = true;
      state.current.alive = false;
      off();
      for (const stop of offs) stop();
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
  /** Short notes under the top line (the goal met, a plant planted, animals come), one at a time: the first shows, the rest wait their turn, a plant's
   * ahead of the others, and the queue stays short (queueNote). */
  const [notes, setNotes] = useState<Note[]>([]);
  const noteCount = useRef(0);
  const pushNote = useCallback((text: string, first = false) => setNotes((q) => queueNote(q, text, ++noteCount.current, { first })), []);
  /** Plants already announced: Stop in this window reports its plant, and "tilth://planted" sends it too. */
  const announced = useRef(new Set<string>());
  const announcePlant = useCallback(
    (p: Planted) => {
      if (announced.current.has(p.id)) return;
      announced.current.add(p.id);
      pushNote(plantNote(p), true);
    },
    [pushNote],
  );
  /** The unlocks of the last read: an animal that was not there before is news; on the first read nothing is. */
  const seenUnlocks = useRef<Unlock[] | undefined>(undefined);
  /** Whether onboarding shows: decided once, at the first read of the garden, and kept until it is done or skipped, so the rows Done creates one by one
   * never take it away midway (an error then still shows on it). */
  const [onboarding, setOnboarding] = useState<boolean | undefined>(undefined);
  /** Onboarding just ended: focus goes to the composer once the shell has drawn it, so the next Tab is not lost at the top of the page. */
  const focusComposer = useRef(false);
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
        pushNote(GOAL_MET_TEXT);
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
  }, [reload, pushNote]);
  // A plant planted (spec 2.3): by Stop anywhere, "tilth://planted"; Stop in this window reports it as well (onStopped), and it is said once.
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    store.onPlanted(announcePlant).then(
      (stop) => (gone ? stop() : (off = stop)),
      (e: unknown) => console.error("Tilth: the shell cannot hear plants.", e),
    );
    return () => {
      gone = true;
      off?.();
    };
  }, [announcePlant]);
  // Animals unlocked since the last read (spec 2.4): one note for them all, joining one already waiting. Not on the first read, when what is there is not news.
  useEffect(() => {
    if (!garden) return;
    const ids = newAnimals(seenUnlocks.current, garden.unlocks);
    seenUnlocks.current = garden.unlocks;
    if (ids.length > 0) setNotes((q) => queueAnimals(q, ids, ++noteCount.current));
  }, [garden]);
  // The first note shows for its while, then the next one; a note queued behind it never cuts it short.
  const head = notes[0];
  useEffect(() => {
    if (!head) return;
    const id = setTimeout(() => setNotes((q) => (q[0]?.n === head.n ? q.slice(1) : q)), RESULT_MS);
    return () => clearTimeout(id);
  }, [head?.n]);
  const onStopped = useCallback(
    (text: string, stopped: Stopped) => {
      showResult(text);
      if (stopped.planted) announcePlant(stopped.planted);
    },
    [showResult, announcePlant],
  );

  const closePanel = useCallback(() => setPanel(null), []);
  useEscape(panel !== null, closePanel);

  useEffect(() => {
    if (!garden || onboarding !== undefined) return;
    setOnboarding(!host.placeholder && garden.sections.length === 0 && garden.subjects.length === 0 && garden.settings.onboarded !== "1");
  }, [garden, onboarding, host]);

  useEffect(() => {
    if (!focusComposer.current || onboarding !== false || !garden) return;
    const target = document.querySelector<HTMLElement>(".composer input, .composer button");
    if (!target) return;
    focusComposer.current = false;
    if (!(document.activeElement instanceof HTMLElement) || document.activeElement === document.body) target.focus();
  });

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
          focusComposer.current = true;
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
        openCollection={() => setPanel((p) => (p?.kind === "collection" ? null : { kind: "collection" }))}
        openInbox={() => setPanel((p) => (p?.kind === "inbox" ? null : { kind: "inbox" }))}
        openStats={() => setPanel((p) => (p?.kind === "stats" ? null : { kind: "stats" }))}
        openRules={() => setPanel((p) => (p?.kind === "rules" ? null : { kind: "rules" }))}
        home={() => host.home()}
        say={setSaid}
      />
      {garden.subjects.length > 0 && <TopLine garden={garden} beside={besideOf(panel)} note={head} />}
      <Composer garden={garden} onStopped={onStopped} />
      {result && (
        <p class="result" key={result.n}>
          {result.text}
        </p>
      )}
      {panel?.kind === "subject" && <SubjectPanel key={panel.id} garden={garden} id={panel.id} onClose={closePanel} />}
      {panel?.kind === "settings" && <SettingsPanel motion={motion} host={host} garden={garden} onClose={closePanel} />}
      {panel?.kind === "collection" && <CollectionPanel garden={garden} onClose={closePanel} />}
      {panel?.kind === "inbox" && <InboxPanel garden={garden} onClose={closePanel} onPlanted={announcePlant} />}
      {panel?.kind === "stats" && <StatsPanel garden={garden} onClose={closePanel} />}
      {panel?.kind === "rules" && <RulesPanel garden={garden} onClose={closePanel} />}
      <p class="unseen" aria-live="polite">
        {said}
      </p>
      {/* The notes are read out as each one shows, apart from the stop's result, so neither cuts the other off. */}
      <p class="unseen" aria-live="polite">
        {head && <span key={head.n}>{head.text}</span>}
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
