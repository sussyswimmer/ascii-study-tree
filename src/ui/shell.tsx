// The app shell (decision 40, spec 2.11): calm by default, the garden fills the window with a slim rail on the left and a composer floating at the
// bottom; the rail slides out the full sidebar over the garden. Panels are Preact components; the garden (main.ts) is a GardenHost.
// P7 (spec 2.11 "How P7 fills Settings and the first and returning visits"): a garden that cannot be opened shows the recovery page in the shell's
// place; after onboarding, or when Settings asks, the tour; and when the garden comes back into sight with news, the what's-new card, never over
// onboarding or the tour. When another garden takes this one's place (an import, a recovery) the shell starts afresh on it: no panel, note or
// half-typed subject of the old one is kept. Settings alone stays open through an import, since that is where it was asked for and where it says
// how it ended.

import { render } from "preact";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { type Garden, type Planted, type Stopped, store, type Unlock, type WhatsNew } from "../state/store";
import { useEscape } from "./bits";
import { onTitlesRowAsked } from "./blocking";
import { Composer } from "./composer";
import type { GardenHost, OpeningState, ShellApi } from "./host";
import { Onboarding } from "./onboarding";
import { InboxPanel } from "./inbox";
import { onLuckyAsked } from "./lucky";
import { luckyPlantNote, visitNotes } from "./lucky-rules";
import { lostNoteDue, TITLES_LOST_NOTE } from "./mac-rules";
import { CollectionPanel, SettingsPanel, SubjectPanel } from "./panels";
import { RulesPanel } from "./rules";
import { useDesktop } from "./settings-desktop";
import { GOAL_MET_TEXT, newAnimals, newDecor, type Note, plantNote, queueAnimals, queueDecor, queueNote, topLine } from "./shell-rules";
import { Side } from "./sidebar";
import { StatsPanel } from "./stats";
import { onTourAsked } from "./tour-signal";
import { NewsCard, RecoveryPage, Tour } from "./visits";
import { openedText, outlives, replaced, TOUR_DONE, tourWanted } from "./visits-rules";

/** The panel showing beside the garden, if any: one at a time. */
export type Panel = { kind: "subject"; id: string } | { kind: "settings" } | { kind: "collection" } | { kind: "inbox" } | { kind: "stats" } | { kind: "rules" };

/** How far left the top line moves to clear the panel. */
const besideOf = (panel: Panel | null): false | "panel" | "wide" | "stats" =>
  panel === null ? false : panel.kind === "stats" ? "stats" : panel.kind === "inbox" || panel.kind === "rules" ? "wide" : "panel";

/** How long the line that says which garden a recovery opened stays in its status region. */
const OPENED_MS = 10_000;
/** P8: whether this launch has said that macOS took the window titles' permission back (spec 2.8: one note a launch). A new garden in the same run
 * (an import, a recovery) is not a new launch. */
let lostTold = false;
/** How long a stopped session's result, or a note (the goal met, a plant, an animal, a decoration), shows before it fades away. */
const RESULT_MS = 4500;

/** The quiet top line at the top right (spec 2.12): the streak (best in its title) and today against its goal, with the current note under it. A garden with
 * no subjects has nothing to count yet, and shows a note alone. */
function TopLine({ garden, beside, note }: { garden: Garden; beside: false | "panel" | "wide" | "stats"; note: Note | undefined }) {
  const line = topLine(garden.today, garden.streak);
  return (
    <div class={beside === "wide" || beside === "stats" ? `topline beside ${beside}` : beside ? "topline beside" : "topline"}>
      {garden.subjects.length > 0 && (
        <p class="top-text">
          <span title={line.best}>
            {line.streak}
            <span class="unseen">, {line.best.toLowerCase()}</span>
          </span>
          <span class="unseen">, today </span>
          <span class={garden.today.streakDay ? "top-day met" : "top-day"}>{line.day}</span>
        </p>
      )}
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
 * P7: while the garden is `shut` (it could not be opened, and the recovery page is up) nothing is read. `epoch` counts the gardens that have stood
 * here: it goes up when the garden read is another one than the last (visits-rules.ts replaced), which an import that ended since the last read
 * always makes it (`swaps`, the count of imports at that read).
 */
function useGarden(shut: boolean): { garden: Garden | undefined; epoch: number; failed: boolean; reload: () => void } {
  const [{ garden, epoch }, setRead] = useState<{ garden: Garden | undefined; epoch: number; swaps: number }>({ garden: undefined, epoch: 0, swaps: store.imports() });
  const [failed, setFailed] = useState(false);
  const state = useRef({ reading: false, again: false, alive: true, shut });
  state.current.shut = shut;
  const reload = useCallback(() => {
    const s = state.current;
    if (s.shut) return;
    if (s.reading) {
      s.again = true;
      return;
    }
    s.reading = true;
    void (async () => {
      do {
        s.again = false;
        try {
          // Counted before the read: one that began before an import ended may still hold the garden before.
          const swaps = store.imports();
          const next = await store.getGarden();
          if (s.alive) {
            setRead((r) => ({ garden: next, swaps, epoch: replaced(r.garden, next, swaps !== r.swaps) ? r.epoch + 1 : r.epoch }));
            setFailed(false);
          }
        } catch (e) {
          console.error("Tilth: the shell could not read the store.", e);
          if (s.alive) setFailed(true);
        }
      } while (s.again && s.alive && !s.shut);
      s.reading = false;
    })();
  }, []);
  useEffect(() => {
    state.current.alive = true;
    state.current.shut = shut;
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
  }, [reload, shut]);
  return { garden, epoch, failed, reload };
}

/** The garden's motion state, kept current. */
function useMotion(host: GardenHost): { paused: boolean; calm: boolean; canReplay: boolean } {
  const read = (): { paused: boolean; calm: boolean; canReplay: boolean } => ({ paused: host.paused, calm: host.calm, canReplay: host.canReplay });
  const [motion, setMotion] = useState(read);
  useEffect(() => host.onMotion(() => setMotion(read())), [host]);
  return motion;
}

type Motion = { paused: boolean; calm: boolean; canReplay: boolean };

/** Where the shell stands in the garden's opening (host.ts OpeningState), kept current. */
function useOpening(host: GardenHost): OpeningState {
  const [opening, setOpening] = useState(host.opening);
  useEffect(() => {
    setOpening(host.opening);
    return host.onOpening(() => setOpening(host.opening));
  }, [host]);
  return opening;
}

/** What stands in the window: the recovery page while the garden cannot be opened, else the shell on the garden that is here. */
function App({ host, api }: { host: GardenHost; api: { open?: (id: string) => boolean } }) {
  const [recovery, setRecovery] = useState(host.recovery);
  const { garden, epoch, failed, reload } = useGarden(recovery !== null);
  const motion = useMotion(host);
  /** What to say once the recovery page has opened the garden: the page goes without a word of its own, and focus with it. */
  const [opened, setOpened] = useState<string | null>(null);

  // With motion paused (or the OS asking for less), the sidebar and panels open and close without sliding or fading.
  useEffect(() => {
    document.documentElement.toggleAttribute("data-still", motion.paused);
  }, [motion.paused]);

  // Once the page has opened the garden, the garden (main.ts) reads the store again by itself, and so does the shell.
  const open = !recovery && garden !== undefined;
  // Said once the garden stands there, then taken away, so it is not come upon later as if it had just happened.
  useEffect(() => {
    if (!open || !opened) return;
    const id = setTimeout(() => setOpened(""), OPENED_MS);
    return () => clearTimeout(id);
  }, [open, opened]);
  return (
    <>
      {recovery ? (
        <RecoveryPage
          recovery={recovery}
          still={motion.paused}
          onOpened={(action, was) => {
            setOpened(openedText(action, was));
            setRecovery(null);
          }}
        />
      ) : garden ? (
        <Shell host={host} api={api} garden={garden} epoch={epoch} motion={motion} reload={reload} arrived={opened !== null} />
      ) : failed ? (
        <p class="shell-note" role="alert">
          Tilth could not read your garden. Your study is safe; try opening Tilth again.
        </p>
      ) : null}
      {/* Here from the start, so what it comes to say is heard: the garden a recovery opened, by name. */}
      <p class="unseen" role="status">
        {open && opened}
      </p>
    </>
  );
}

type ShellProps = { host: GardenHost; api: { open?: (id: string) => boolean }; garden: Garden; epoch: number; motion: Motion; reload: () => void; arrived: boolean };
type SetPanel = (next: Panel | null | ((now: Panel | null) => Panel | null)) => void;

/**
 * The shell on the garden that is here. What belongs to one garden (its notes, its tour, its news, what was typed, every panel but Settings) lives
 * in Stage, which starts afresh when another garden takes this one's place (`epoch`). The panel that is open is kept here with the garden it was
 * opened on, so Settings can outlive that garden (visits-rules.ts outlives): an import is asked for there, and says there how it ended.
 */
function Shell({ host, api, garden, epoch, motion, reload, arrived }: ShellProps) {
  const [held, setHeld] = useState<{ panel: Panel; epoch: number } | null>(null);
  const now = useRef(epoch);
  now.current = epoch;
  const panelOf = (h: { panel: Panel; epoch: number } | null): Panel | null => (h && (h.epoch === now.current || outlives(h.panel.kind)) ? h.panel : null);
  const panel = panelOf(held);
  const setPanel: SetPanel = useCallback((next) => {
    setHeld((h) => {
      const to = typeof next === "function" ? next(panelOf(h)) : next;
      return to ? { panel: to, epoch: now.current } : null;
    });
  }, []);
  /** A garden a recovery opened, or one put in another's place: focus, if it went with the recovery page or a panel of the garden before, is given
   * to the composer by the Stage that starts on it. Focus that is somewhere (in Settings, after an import) is left there. */
  const arrive = useRef(arrived);
  const stood = useRef(epoch);
  if (stood.current !== epoch) {
    stood.current = epoch;
    arrive.current = true;
  }
  const latest = useRef(garden);
  latest.current = garden;

  const openSubject = useCallback((id: string): boolean => {
    if (!latest.current?.subjects.some((s) => s.id === id)) return false;
    setPanel({ kind: "subject", id });
    return true;
  }, []);
  api.open = openSubject;

  // A subject deleted or merged away closes its panel.
  useEffect(() => {
    if (panel?.kind === "subject" && !garden.subjects.some((s) => s.id === panel.id)) setPanel(null);
  }, [garden, panel]);

  const closePanel = useCallback(() => setPanel(null), []);
  useEscape(panel !== null, closePanel);

  return (
    <>
      <Stage key={epoch} host={host} garden={garden} motion={motion} reload={reload} panel={panel} setPanel={setPanel} openSubject={openSubject} arrive={arrive} />
      {panel?.kind === "settings" && <SettingsPanel motion={motion} host={host} garden={garden} onClose={closePanel} />}
    </>
  );
}

type StageProps = {
  host: GardenHost;
  garden: Garden;
  motion: Motion;
  reload: () => void;
  panel: Panel | null;
  setPanel: SetPanel;
  openSubject: (id: string) => boolean;
  arrive: { current: boolean };
};

function Stage({ host, garden, motion, reload, panel, setPanel, openSubject, arrive }: StageProps) {
  /** The garden's opening (render/opening.ts): until the shell has arrived nothing here can be seen or focused, so onboarding is not put up yet;
   * and until the opening is over nothing is laid over it: a note, the what's-new card and the tour wait their turn. */
  const opening = useOpening(host);
  const arrived = opening !== "wait";
  const settled = opening === "done";
  const [result, setResult] = useState<{ text: string; n: number } | null>(null);
  const [said, setSaid] = useState("");
  /** Short notes under the top line (the goal met, a plant planted, animals come, decorations earned), one at a time: the first shows, the rest wait their turn, a plant's
   * ahead of the others, and the queue stays short (queueNote). */
  const [notes, setNotes] = useState<Note[]>([]);
  const noteCount = useRef(0);
  const pushNote = useCallback((text: string, first = false, visit = false) => setNotes((q) => queueNote(q, text, ++noteCount.current, { first, visit })), []);
  /** Plants already announced: Stop in this window reports its plant, and "tilth://planted" sends it too. */
  const announced = useRef(new Set<string>());
  const announcePlant = useCallback(
    (p: Planted) => {
      if (announced.current.has(p.id)) return;
      announced.current.add(p.id);
      // A plant luck had a hand in (spec 2.15), when it is rare or better or the first of its species, says so in place of the plain note.
      pushNote(luckyPlantNote(p) ?? plantNote(p), true);
    },
    [pushNote],
  );
  /** The unlocks of the last read: an animal or a decoration that was not there before is news; on the first read nothing is. */
  const seenUnlocks = useRef<Unlock[] | undefined>(undefined);
  /** The lucky visitor of the last read (spec 2.15): one that was not there before has come, one that is no longer there has gone; on the first read
   * neither is news. */
  const seenVisit = useRef<Garden["visit"] | undefined>(undefined);
  /** Whether onboarding shows: decided once, at the first read of the garden, and kept until it is done or skipped, so the rows Done creates one by one
   * never take it away midway (an error then still shows on it). */
  const [onboarding, setOnboarding] = useState(
    () => !host.placeholder && garden.sections.length === 0 && garden.subjects.length === 0 && garden.settings.onboarded !== "1",
  );
  /** The tour (spec 2.11): shown when the garden still owes it (onboarding leaves tour.done "0") or Settings asks, never over onboarding. However it
   * ends it is not owed again here, whatever the garden last read still says. */
  const [tour, setTour] = useState(false);
  const toured = useRef(false);
  /** What changed while the garden was out of sight, until its card is closed. It waits while onboarding or the tour is up. */
  const [news, setNews] = useState<WhatsNew | null>(null);
  /** Onboarding just ended, or this garden was just opened by a recovery or put in another's place: focus, when it is nowhere, goes to the composer
   * once the shell has drawn it, so the next Tab is not lost at the top of the page. */
  const focusComposer = useRef(arrive.current);
  arrive.current = false;
  // Onboarding has the window to itself: a panel kept from the garden before (Settings, after an import of a garden not yet begun) closes.
  useLayoutEffect(() => {
    if (onboarding) setPanel(null);
  }, [onboarding]);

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
  // Animals unlocked (spec 2.4) and decorations earned (2.5) since the last read: one note for each kind, joining one already waiting. Not on the first
  // read, when what is there is not news.
  useEffect(() => {
    const animals = newAnimals(seenUnlocks.current, garden.unlocks);
    const decor = newDecor(seenUnlocks.current, garden.unlocks);
    seenUnlocks.current = garden.unlocks;
    if (animals.length > 0) setNotes((q) => queueAnimals(q, animals, ++noteCount.current));
    if (decor.length > 0) setNotes((q) => queueDecor(q, decor, ++noteCount.current));
  }, [garden]);
  // A lucky visitor come or gone since the last read (spec 2.15). Its coming waits with the plants' notes, ahead of the others.
  useEffect(() => {
    const before = seenVisit.current;
    seenVisit.current = garden.visit;
    // A visitor's note that still waits is dropped for this one, so no old note shows beside the visitor that took its place.
    for (const text of visitNotes(before, garden.visit)) pushNote(text, garden.visit !== null, true);
  }, [garden, pushNote]);
  // The first note shows for its while, then the next one; a note queued behind it never cuts it short. None shows, or is read out, while the garden opens.
  const head = settled ? notes[0] : undefined;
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

  useEffect(() => {
    if (!focusComposer.current || onboarding || !arrived) return;
    const target = document.querySelector<HTMLElement>(".composer-box input, .composer-box button");
    if (!target) return;
    focusComposer.current = false;
    if (!(document.activeElement instanceof HTMLElement) || document.activeElement === document.body) target.focus();
  });

  // The tour: owed by the garden, or asked for in Settings ("Show the tour again"). It points at the garden itself, so any panel closes first.
  useEffect(() => {
    if (!settled || onboarding || tour || toured.current || host.placeholder || !tourWanted(garden.settings[TOUR_DONE], false)) return;
    setPanel(null);
    setTour(true);
  }, [garden, onboarding, tour, host, settled]);
  useEffect(
    () =>
      onTourAsked(() => {
        setPanel(null);
        setTour(true);
      }),
    [],
  );
  const endTour = useCallback(() => {
    toured.current = true;
    setTour(false);
  }, []);

  // Blocking says it needs the window titles (the composer's line, blocking.tsx): Rules opens, and points at their row itself.
  useEffect(() => onTitlesRowAsked(() => setPanel({ kind: "rules" })), [setPanel]);
  // The composer's line about lucky visitors opens the Collection, which shows their part.
  useEffect(() => onLuckyAsked(() => setPanel({ kind: "collection" })), [setPanel]);
  // What is new since the garden was last seen (main.ts asks as it comes back into sight).
  useEffect(() => host.onNews(setNews), [host]);
  const closeNews = useCallback(() => setNews(null), []);
  // News whose card must wait for room says so under the top line, ahead of the notes that only wait their turn; once the card shows, that note
  // has nothing left to say and goes.
  const waitingNote = useRef("");
  const noteNews = useCallback(
    (text: string | null) => {
      if (text === null) {
        const gone = waitingNote.current;
        if (gone) setNotes((q) => q.filter((n) => n.text !== gone));
      } else pushNote(text, true);
      waitingNote.current = text ?? "";
    },
    [pushNote],
  );
  const newsToInbox = useCallback(() => {
    setNews(null);
    setPanel({ kind: "inbox" });
  }, []);

  // P8: the desktop is read as the shell starts, so a word that differs on a Mac ("Option and arrow keys") is right wherever it is written.
  useDesktop();
  // P8: macOS took back the permission to read window titles (spec 2.8). Said once a launch, when the garden is in sight to be read; the row in Rules
  // says it for as long as it lasts. A garden still in onboarding is asked there instead.
  useEffect(() => {
    if (onboarding) {
      lostTold = true;
      return;
    }
    if (!lostNoteDue(garden.tracker.titles, lostTold)) return;
    const tell = (): void => {
      if (lostTold) return;
      lostTold = true;
      pushNote(TITLES_LOST_NOTE);
    };
    if (host.inSight) return tell();
    return host.onSight((inSight) => inSight && tell());
  }, [garden.tracker.titles, onboarding, host, pushNote]);

  // "tilth://compose": the tray or a hotkey had nothing to start, so the garden opens at the composer (spec 2.8). Not under a card that keeps focus.
  const covered = useRef(false);
  covered.current = onboarding || tour;
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    store
      .onCompose(() => {
        // What was asked for cannot wait for the garden's opening: it ends, and the shell is there to take the keyboard.
        host.skipOpening();
        if (!covered.current) document.querySelector<HTMLElement>(".composer-box input, .composer-box button")?.focus();
      })
      .then(
        (stop) => (gone ? stop() : (off = stop)),
        (e: unknown) => console.error("Tilth: the shell cannot hear the composer being asked for.", e),
      );
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  // P8, "tilth://settings": the app's own menu on a Mac (Settings, Cmd+,) opens Settings, and gives it the keyboard if it is open already. Like the
  // composer, not under a card that keeps focus.
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    store
      .onSettings(() => {
        host.skipOpening();
        if (covered.current) return;
        setPanel({ kind: "settings" });
        document.querySelector<HTMLElement>(".settings-panel")?.focus();
      })
      .then(
        (stop) => (gone ? stop() : (off = stop)),
        (e: unknown) => console.error("Tilth: the shell cannot hear Settings being asked for.", e),
      );
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  if (onboarding) {
    // Put up once the shell may be seen: its first field takes the keyboard as it is mounted.
    if (!arrived) return null;
    return (
      <Onboarding
        titles={garden.tracker.titles}
        open={garden.openSession}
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
      {(garden.subjects.length > 0 || head) && <TopLine garden={garden} beside={besideOf(panel)} note={head} />}
      <Composer garden={garden} settled={settled} onStopped={onStopped} />
      {result && (
        <p class="result" key={result.n}>
          {result.text}
        </p>
      )}
      {panel?.kind === "subject" && <SubjectPanel key={panel.id} garden={garden} id={panel.id} onClose={closePanel} />}
      {panel?.kind === "collection" && <CollectionPanel garden={garden} onClose={closePanel} />}
      {panel?.kind === "inbox" && <InboxPanel garden={garden} onClose={closePanel} onPlanted={announcePlant} />}
      {panel?.kind === "stats" && <StatsPanel garden={garden} onClose={closePanel} />}
      {panel?.kind === "rules" && <RulesPanel garden={garden} onClose={closePanel} />}
      {news && !tour && settled && <NewsCard key={news.since} news={news} garden={garden} host={host} panel={panel?.kind} onClose={closeNews} onInbox={newsToInbox} say={setSaid} note={noteNews} />}
      {tour && <Tour host={host} running={garden.openSession?.source === "manual"} onEnd={endTour} />}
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
