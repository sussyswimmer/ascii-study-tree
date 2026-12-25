// Settings (spec 2.11): the card beside the garden where the garden's own choices are made. It is long, so an index stays under its head: one word a
// section, the one in sight marked, a press jumps there. The sections come in the spec's order: Daily goal and Garden (P3, P4), then P7's Hotkeys,
// Desktop, Notifications, Your data and Tour, and Recently removed last.
// Every setting is a row (bits.tsx SetRow, or the same markup with a line under it): its name and a note on the left, its control on the right.
// The desktop's settings come from getDesktop and "tilth://desktop" (settings-desktop.ts); what each row says and decides is in settings-rules.ts.

import "./settings.css";
import type { ComponentChildren } from "preact";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { QUIET_DEFAULT, QUIET_KEY, CLOSE_KEY } from "../state/desktop-rules";
import { goalKey, weekdayOf } from "../state/garden-rules";
import { ANIMALS_MAX_KEY } from "../state/plant-rules";
import { type Desktop, type Garden, type HotkeyAction, IMPORT_MAX_BYTES, IMPORT_TOO_BIG, store, type Trash } from "../state/store";
import { attempt, Card, Dot, Icon, SetRow, Switch } from "./bits";
import type { GardenHost } from "./host";
import { autostartNote, closeLabel, noTrayNote } from "./mac-rules";
import { useDesktop } from "./settings-desktop";
import {
  closeNote,
  headingId,
  HOTKEY_NAMES,
  HOTKEY_NOTES,
  HOTKEY_UNSET,
  hotkeySaid,
  hotkeyTrouble,
  IMPORT_ASK,
  IMPORT_DONE,
  IMPORT_IDLE,
  IMPORT_NOTE,
  IMPORT_UNREADABLE,
  importBlocked,
  importEscape,
  importKept,
  type ImportStage,
  importText,
  QUIET_NOTE,
  quietAside,
  quietParts,
  quietValue,
  RECORD_HINT,
  RECORD_LOST,
  RECORD_MISSED,
  recorderLabel,
  type Recording,
  RECORDING,
  recordStep,
  retrySaid,
  type SectionId,
  sectionAt,
  SETTINGS_SECTIONS,
  STREAK_NOTE,
  WIDGET_FAILED,
  WIDGET_NOTE,
  widgetFailed,
} from "./settings-rules";
import { ANIMALS_LIMIT, canStep, canStepAnimals, freezeText, goalText, parseGoal, savedText, stepAnimals, stepPress, stepTab, trashText, WEEKDAYS } from "./shell-rules";
import { askTour } from "./tour-signal";

interface Motion {
  paused: boolean;
  calm: boolean;
  canReplay: boolean;
}

const words = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function SettingsPanel({ motion, host, garden, onClose }: { motion: Motion; host: GardenHost; garden: Garden; onClose(): void }) {
  const { desktop, failed, set } = useDesktop();
  /** Said for screen readers when a row changes with nothing else to tell it: a hotkey saved, a recording begun or dropped. */
  const [said, setSaid] = useState("");
  // A close asked for while the garden is being replaced waits for it: Settings then goes if the import went well, and stays to say why if it did not.
  const stage = useImport();
  const leaving = useRef(false);
  const importing = stage.at === "importing";
  const close = (): void => {
    if (importing) leaving.current = true;
    else onClose();
  };
  useEffect(() => {
    if (importing || !leaving.current) return;
    leaving.current = false;
    if (stage.at === "idle" && stage.done) onClose();
  }, [importing]);
  return (
    <Card label="Settings" class="settings-panel" rail="settings" ownKeys onClose={close} title={<h2 class="panel-title">Settings</h2>}>
      <Index still={motion.paused} />
      <Goals garden={garden} />

      <Block id="garden">
        <AnimalsLimit max={garden.animalsMax} />
        <SetRow
          label="Pause motion"
          labelId="motion-label"
          noteId="motion-note"
          note={motion.calm ? "Motion is paused because your system asks for reduced motion." : "Leaves, animals and the camera hold still."}
        >
          <Switch id="motion" on={motion.paused} labelledBy="motion-label" describedBy="motion-note" disabled={motion.calm} onToggle={() => host.toggleMotion()} />
        </SetRow>
        {motion.canReplay && (
          <SetRow label="Replay growth" labelId="replay-label" note="Watch the garden grow in again.">
            <button type="button" id="replay" class="btn small" aria-labelledby="replay-label" onClick={() => host.replay()}>
              Replay
            </button>
          </SetRow>
        )}
      </Block>

      <Block id="hotkeys">
        <p class="panel-note top">They work anywhere on this computer while Tilth runs.</p>
        {desktop ? <Hotkeys desktop={desktop} set={set} say={setSaid} /> : <Waiting failed={failed} />}
      </Block>

      <Block id="desktop">{desktop ? <DesktopRows desktop={desktop} set={set} /> : <Waiting failed={failed} again />}</Block>

      <Block id="notify">{desktop ? <Notifications desktop={desktop} /> : <Waiting failed={failed} again />}</Block>

      <Block id="data">
        <YourData garden={garden} stage={stage} />
      </Block>

      <Block id="tour">
        <SetRow label="Show the tour again" labelId="tour-label" note="Four short steps around the garden.">
          <button
            type="button"
            class="btn small"
            aria-labelledby="tour-label"
            onClick={() => {
              // The tour points at the garden, the composer and the rail, so this card gets out of its way.
              askTour();
              onClose();
            }}
          >
            Show
          </button>
        </SetRow>
      </Block>

      <Removed garden={garden} />
      <p class="unseen" aria-live="polite">
        {said}
      </p>
    </Card>
  );
}

/** A section of Settings: its heading (which the index jumps to, so it can take focus) and its rows. */
function Block({ id, children }: { id: SectionId; children: ComponentChildren }) {
  const title = SETTINGS_SECTIONS.find((s) => s.id === id)?.title ?? "";
  return (
    <section class="panel-block" data-section={id} aria-labelledby={headingId(id)}>
      <h3 id={headingId(id)} tabIndex={-1}>
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The desktop has not been read yet, or could not be. Three sections wait on it and each shows why; `again` marks the later two, so it is read out once. */
function Waiting({ failed, again }: { failed: string; again?: boolean }) {
  return failed ? (
    <p class="panel-error" role={again ? undefined : "alert"}>
      {failed}
    </p>
  ) : null;
}

// ---- the index ----

/**
 * One word a section, under the card's head, where it stays while the sections scroll beneath. The section in sight is marked (aria-current, a brighter
 * word and a line under it): the one at the card's top line, or the one focus is in. It is one stop for Tab: Left, Right, Home and End move along it,
 * and Enter or a click brings its section to the top and puts focus on that section's heading, so the next Tab is its first setting.
 */
function Index({ still }: { still: boolean }) {
  const nav = useRef<HTMLElement>(null);
  const [at, setAt] = useState(0);
  /** The section just jumped to: it stays marked until the user scrolls by hand (the last sections are too short to reach the top). */
  const held = useRef<number | null>(null);
  const panelOf = (): HTMLElement | null => nav.current?.closest<HTMLElement>(".panel") ?? null;

  useEffect(() => {
    const panel = panelOf();
    const bar = nav.current;
    if (!panel || !bar) return;
    const read = (): void => {
      // The head and the index together, from the card's inner edge, for where a jump stops (settings.css). A custom property, set through the CSSOM (CSP).
      const head = bar.getBoundingClientRect().bottom - panel.getBoundingClientRect().top - panel.clientTop;
      panel.style.setProperty("--set-head", `${Math.round(head)}px`);
      if (held.current !== null) return setAt(held.current);
      const tops = SETTINGS_SECTIONS.map((s) => panel.querySelector<HTMLElement>(`[data-section="${s.id}"]`)?.offsetTop ?? 0);
      setAt(sectionAt(tops, { scrollTop: panel.scrollTop, max: panel.scrollHeight - panel.clientHeight, height: panel.clientHeight, head }));
    };
    const inBar = (e: Event): boolean => e.target instanceof Node && bar.contains(e.target);
    // Scrolled by hand (the wheel, a finger, the scrollbar, a key that scrolls): the mark follows the scroll again.
    const byHand = (e: Event): void => {
      if (inBar(e) || (e instanceof KeyboardEvent && e.key === "Tab")) return;
      held.current = null;
      read();
    };
    // Focus in a section marks it: with the keyboard, that is where you are, wherever the card's top line happens to be.
    const onFocus = (e: FocusEvent): void => {
      const id = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-section]")?.dataset.section : undefined;
      const i = SETTINGS_SECTIONS.findIndex((s) => s.id === id);
      if (i < 0) return;
      held.current = i;
      setAt(i);
    };
    read();
    panel.addEventListener("scroll", read, { passive: true });
    panel.addEventListener("focusin", onFocus);
    const hands = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    for (const type of hands) panel.addEventListener(type, byHand, { passive: true });
    const watch = new ResizeObserver(read);
    watch.observe(panel);
    return () => {
      panel.removeEventListener("scroll", read);
      panel.removeEventListener("focusin", onFocus);
      for (const type of hands) panel.removeEventListener(type, byHand);
      watch.disconnect();
    };
  }, []);

  const go = (i: number): void => {
    const panel = panelOf();
    const id = SETTINGS_SECTIONS[i].id;
    const block = panel?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (!block) return;
    held.current = i;
    setAt(i);
    const calm = still || matchMedia("(prefers-reduced-motion: reduce)").matches;
    block.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
    document.getElementById(headingId(id))?.focus({ preventScroll: true });
  };

  return (
    <nav
      ref={nav}
      class="set-index"
      aria-label="Sections of Settings"
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        const buttons = [...(nav.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        const from = buttons.indexOf(document.activeElement as HTMLElement);
        const next = from < 0 ? undefined : stepTab(from, buttons.length, e.key);
        if (next === undefined) return;
        e.preventDefault();
        buttons[next]?.focus();
      }}
    >
      {SETTINGS_SECTIONS.map((s, i) => (
        <button
          key={s.id}
          type="button"
          class={i === at ? "set-jump on" : "set-jump"}
          aria-label={s.short === s.title ? undefined : s.title}
          aria-current={i === at ? "true" : undefined}
          tabIndex={i === at ? 0 : -1}
          onClick={() => go(i)}
        >
          {s.short}
        </button>
      ))}
    </nav>
  );
}

// ---- Daily goal and Garden (P3, P4) ----

/** Daily goal (spec 2.5): one row a weekday, Monday first, each with - and + steppers of 15 minutes and a typed value. 0 is a rest day. */
function Goals({ garden }: { garden: Garden }) {
  const today = weekdayOf(garden.today.date);
  return (
    <Block id="goal">
      <ul class="goals">
        {WEEKDAYS.map((day, i) => (
          <GoalRow key={day.short} weekday={i + 1} short={day.short} long={day.long} minutes={garden.goals[i] ?? 0} today={today === i + 1} />
        ))}
      </ul>
      <p class="panel-note" id="goal-hint">
        Type minutes or h:mm. 0 is a rest day.
      </p>
      <p class="panel-note">{freezeText(garden.streak.freezeLeft)}</p>
    </Block>
  );
}

function GoalRow(p: { weekday: number; short: string; long: string; minutes: number; today: boolean }) {
  // What the row shows: the store's goal, or the last value sent while it is on its way (steppers pressed fast build on each other).
  const [shown, setShown] = useState(p.minutes);
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState("");
  const sent = useRef(0);
  const pending = useRef(0);
  // The store's goal shows once nothing sent from here is still on its way.
  useEffect(() => {
    if (pending.current === 0) setShown(p.minutes);
  }, [p.minutes]);
  const id = `goal-${p.weekday}`;

  const save = async (minutes: number): Promise<void> => {
    setError("");
    setShown(minutes);
    const n = ++sent.current;
    pending.current++;
    const ok = await attempt(() => store.setSetting(goalKey(p.weekday), String(minutes)), (m) => n === sent.current && setError(m));
    pending.current--;
    // Refused: the row shows the goal the store still has (the garden is read again either way, but may not change).
    if (!ok && n === sent.current) setShown(p.minutes);
  };
  // A stepper at its limit stays focusable (aria-disabled, not disabled), so a press that reaches 0 or 24:00 keeps the keyboard in the row; it does nothing.
  const step = (delta: -1 | 1): void => {
    const next = stepPress(shown, delta);
    if (next !== undefined) void save(next);
  };
  const commit = (): void => {
    if (typed === null) return;
    const read = parseGoal(typed);
    if ("error" in read) {
      setError(read.error);
      return;
    }
    setTyped(null);
    if (read.minutes !== shown) void save(read.minutes);
  };

  return (
    <li class={p.today ? "goal today" : "goal"}>
      <label class="goal-day" for={`${id}-in`} title={p.long}>
        <span aria-hidden="true">{p.short}</span>
        <span class="unseen">{p.today ? `${p.long}, today` : p.long}</span>
      </label>
      {p.today && (
        <span class="goal-today" aria-hidden="true">
          today
        </span>
      )}
      <div class="stepper">
        <button type="button" class="step" aria-label={`15 minutes less on ${p.long}`} aria-disabled={!canStep(shown, -1)} onClick={() => step(-1)}>
          <span aria-hidden="true">-</span>
        </button>
        <input
          id={`${id}-in`}
          class="goal-in"
          type="text"
          inputMode="text"
          autoComplete="off"
          spellcheck={false}
          maxLength={12}
          value={typed ?? goalText(shown)}
          aria-invalid={error !== ""}
          aria-describedby={error ? `${id}-err goal-hint` : "goal-hint"}
          onFocus={(e) => e.currentTarget.select()}
          onInput={(e) => {
            setTyped(e.currentTarget.value);
            setError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape" && (typed !== null || error !== "")) {
              // The edit is dropped; the panel stays open (its Escape is the next one).
              e.preventDefault();
              e.stopPropagation();
              setTyped(null);
              setError("");
            }
          }}
          onBlur={commit}
        />
        <button type="button" class="step" aria-label={`15 minutes more on ${p.long}`} aria-disabled={!canStep(shown, 1)} onClick={() => step(1)}>
          <span aria-hidden="true">+</span>
        </button>
      </div>
      {error && (
        <p class="goal-error" id={`${id}-err`} role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** Animals on screen (spec 2.4): 0 to 5, with - and + steppers. A stepper at either end stays focusable (aria-disabled) and does nothing. */
function AnimalsLimit({ max }: { max: number }) {
  // As the goal rows: what was last sent shows while it is on its way, so presses in a row build on each other.
  const [shown, setShown] = useState(max);
  const [error, setError] = useState("");
  const sent = useRef(0);
  const pending = useRef(0);
  useEffect(() => {
    if (pending.current === 0) setShown(max);
  }, [max]);
  const step = async (delta: -1 | 1): Promise<void> => {
    const next = stepAnimals(shown, delta);
    if (next === undefined) return;
    setError("");
    setShown(next);
    const n = ++sent.current;
    pending.current++;
    const ok = await attempt(() => store.setSetting(ANIMALS_MAX_KEY, String(next)), (m) => n === sent.current && setError(m));
    pending.current--;
    if (!ok && n === sent.current) setShown(max);
  };
  return (
    <SetRow label="Animals on screen" note={`At most this many roam at once, up to ${ANIMALS_LIMIT}. 0 shows none.`}>
      <div class="stepper">
        <button type="button" class="step" aria-label="One animal fewer" aria-disabled={!canStepAnimals(shown, -1)} onClick={() => void step(-1)}>
          <span aria-hidden="true">-</span>
        </button>
        <output class="animals-n" aria-live="polite" aria-label={`Animals on screen: ${shown}`}>
          {shown}
        </output>
        <button type="button" class="step" aria-label="One animal more" aria-disabled={!canStepAnimals(shown, 1)} onClick={() => void step(1)}>
          <span aria-hidden="true">+</span>
        </button>
      </div>
      {error && (
        <p class="panel-error" role="alert">
          {error}
        </p>
      )}
    </SetRow>
  );
}

// ---- a switch that is sent to the store ----

/**
 * A settings row with a switch whose change is a call to the store. It shows what was last sent while that is on its way, so it answers at once, and
 * goes back to what the store has if the call is refused, with the store's words under it. `problem` is something else to say there.
 */
function SwitchRow(p: { id: string; label: string; note: string; on: boolean; disabled?: boolean; problem?: string; send(next: boolean): Promise<unknown> }) {
  const [shown, setShown] = useState(p.on);
  const [error, setError] = useState("");
  const sent = useRef(0);
  const pending = useRef(0);
  const real = useRef(p.on);
  real.current = p.on;
  useEffect(() => {
    if (pending.current === 0) setShown(p.on);
  }, [p.on]);
  const toggle = async (): Promise<void> => {
    const next = !shown;
    setError("");
    setShown(next);
    const n = ++sent.current;
    pending.current++;
    const ok = await attempt(() => p.send(next), (m) => n === sent.current && setError(m));
    pending.current--;
    if (!ok && n === sent.current) setShown(real.current);
  };
  const said = error || p.problem || "";
  return (
    <SetRow label={p.label} labelId={`${p.id}-label`} note={p.note} noteId={`${p.id}-note`}>
      <Switch id={p.id} on={shown} labelledBy={`${p.id}-label`} describedBy={`${p.id}-note`} disabled={p.disabled} onToggle={() => void toggle()} />
      {said && (
        <p class="panel-error" role="alert">
          {said}
        </p>
      )}
    </SetRow>
  );
}

// ---- Hotkeys ----

const NO_ERRORS: Readonly<Record<HotkeyAction, string>> = { toggle: "", open: "", widget: "", link: "" };

/**
 * The hotkeys (spec 2.8): each row's button shows its keys and records new ones. Press it, then the keys: they are saved when the main key is let
 * go. Escape, the field's Cancel, a press anywhere else and the window losing focus all drop the recording, and the field's Clear unsets the hotkey. A refusal is said on the
 * row in the store's words and the old keys keep working. Keys that are saved but did not register at launch say so, with a way to try them again.
 */
function Hotkeys({ desktop, set, say }: { desktop: Desktop; set(desktop: Desktop): void; say(text: string): void }) {
  /** The names a Mac's keyboard has (Cmd, Opt), and its way of sending no keyup under Cmd. */
  const mac = desktop.mac;
  const [rec, setRec] = useState<{ action: HotkeyAction; state: Recording } | null>(null);
  /** The recording as the key listeners see it: written before the next key can come, not at the next draw. */
  const live = useRef(rec);
  const [errors, setErrors] = useState(NO_ERRORS);
  const busy = useRef(false);
  const alive = useRef(true);
  const box = useRef<HTMLDivElement>(null);
  /** The row whose Try again was last pressed. When the keys work again the button goes, and focus goes to the row's field, not to the page. */
  const retried = useRef<HotkeyAction | null>(null);

  const record = (next: { action: HotkeyAction; state: Recording } | null): void => {
    live.current = next;
    setRec(next);
  };
  const fail = (action: HotkeyAction, message: string): void => setErrors((e) => ({ ...e, [action]: message }));
  const recorder = (action: HotkeyAction): HTMLElement | null => box.current?.querySelector<HTMLElement>(`.recorder[data-hotkey="${action}"]`) ?? null;
  const quiet = (e: unknown): void => console.error("Tilth: the hotkeys could not be told the recording ended.", e);

  /** Drops the recording: the hotkeys Tilth let go of come back. */
  const cancel = useCallback((): void => {
    if (!live.current) return;
    record(null);
    say("Recording cancelled.");
    store.recordHotkey(false).catch(quiet);
  }, [say]);

  const save = async (action: HotkeyAction, keys: string, again = false): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    // setHotkey ends the recording itself, saved or refused.
    record(null);
    fail(action, "");
    // A second refusal in the same words is still news to someone who cannot see the row.
    if (again) say("");
    try {
      const next = await store.setHotkey(action, keys);
      set(next);
      say(hotkeySaid(action, next.hotkeys.find((h) => h.action === action)?.keys ?? ""));
    } catch (e) {
      fail(action, words(e));
      if (again) say(retrySaid(action, keys, words(e)));
    } finally {
      busy.current = false;
    }
  };

  // Try again goes when its keys work. Focus that was on it goes to the row's field, as it does from Clear.
  useLayoutEffect(() => {
    const action = retried.current;
    if (action === null || box.current?.querySelector(`[data-retry="${action}"]`)) return;
    retried.current = null;
    if (document.activeElement === null || document.activeElement === document.body) recorder(action)?.focus();
  });

  const begin = async (action: HotkeyAction): Promise<void> => {
    if (live.current?.action === action) return cancel();
    if (busy.current) return;
    fail(action, "");
    try {
      // The system keeps Tilth's own hotkeys from the page, so all of them are let go while one is recorded.
      await store.recordHotkey(true);
    } catch (e) {
      fail(action, words(e));
      return;
    }
    // The card closed meanwhile: nothing is listening for the keys, so the hotkeys go back.
    if (!alive.current) return void store.recordHotkey(false).catch(quiet);
    record({ action, state: RECORDING });
    say(`Recording the hotkey for ${HOTKEY_NAMES[action]}. Press the keys, or Escape to cancel.`);
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (live.current) store.recordHotkey(false).catch(quiet);
    };
  }, []);

  // While recording, every key goes to the recording and nowhere else: not to the garden's arrows, the card's Escape or the button under focus.
  const recording = rec?.action;
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent): void => {
      const now = live.current;
      if (!now) return;
      const step = recordStep(now.state, e.type === "keyup" ? "keyup" : "keydown", e, mac);
      // A plain Tab is let through, so the keyboard is never held in the row.
      if (step.do === "leave") return cancel();
      e.preventDefault();
      e.stopPropagation();
      if (step.do === "cancel") cancel();
      else if (step.do === "save") void save(now.action, step.keys);
      else record({ action: now.action, state: step.state });
    };
    // By the time the window has lost focus the hotkeys are back, so later presses would act instead of being recorded.
    // The system may also have taken the keyboard for a combination another program holds, so the row says why nothing was saved.
    const onBlur = (): void => {
      const action = live.current?.action;
      cancel();
      if (action) fail(action, RECORD_LOST);
    };
    const onPointer = (e: PointerEvent): void => {
      if (e.target instanceof Element && e.target.closest(`[data-hotkey="${recording}"]`)) return;
      cancel();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    window.addEventListener("blur", onBlur);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [recording, cancel, mac]);

  return (
    <div ref={box}>
      {desktop.hotkeys.map((row) => {
        const { action } = row;
        const on = rec?.action === action;
        // What the store said to the last change tried here, and why the saved keys do not work: the second stays, with Try again, until they do.
        const trouble = hotkeyTrouble(on, errors[action], row.problem);
        const id = `hotkey-${action}`;
        return (
          <div key={action} class={on ? "set-row hotkey recording" : "set-row hotkey"}>
            <div class="set-text">
              <p class="set-label" id={`${id}-label`}>
                {HOTKEY_NAMES[action]}
              </p>
            </div>
            <div class="set-ctl">
              {/* One field: the keys, on the button that records new ones, and at its end the way to clear them (or, while recording, to cancel). */}
              <div class={on ? "keys-field on" : "keys-field"}>
                <button
                  type="button"
                  class={row.keys === "" && !on ? "recorder unset" : "recorder"}
                  data-hotkey={action}
                  aria-label={recorderLabel(action, row.keys, on)}
                  aria-pressed={on}
                  aria-describedby={[`${id}-note`, trouble.error ? `${id}-err` : "", trouble.problem ? `${id}-problem` : ""].filter(Boolean).join(" ")}
                  onClick={() => void begin(action)}
                >
                  {on ? rec.state.shown || "Press keys" : row.keys || HOTKEY_UNSET}
                </button>
                {on ? (
                  <button
                    key="cancel"
                    type="button"
                    class="keys-x"
                    data-hotkey={action}
                    aria-label="Cancel recording"
                    title="Cancel"
                    onClick={() => {
                      recorder(action)?.focus();
                      cancel();
                    }}
                  >
                    <Icon name="close" />
                  </button>
                ) : (
                  row.keys !== "" && (
                    <button
                      key="clear"
                      type="button"
                      class="keys-x"
                      aria-label={`Clear the hotkey for ${HOTKEY_NAMES[action]}`}
                      title="Clear"
                      onClick={() => {
                        // Clear goes with the keys it clears: focus moves to the row's button first, so it is not dropped to the page.
                        recorder(action)?.focus();
                        void save(action, "");
                      }}
                    >
                      <Icon name="close" />
                    </button>
                  )
                )}
              </div>
            </div>
            <p class={on ? "set-note set-wide hint" : "set-note set-wide"} id={`${id}-note`}>
              {on ? (rec.state.missed ? RECORD_MISSED : RECORD_HINT) : HOTKEY_NOTES[action]}
            </p>
            {trouble.error && (
              <p class="panel-error set-wide" id={`${id}-err`} role="alert">
                {trouble.error}
              </p>
            )}
            {trouble.problem && (
              <p class="panel-error set-wide" id={`${id}-problem`}>
                <span>{trouble.problem}</span>
                {trouble.retry && (
                  <button
                    type="button"
                    class="btn small"
                    data-retry={action}
                    aria-label={`Try ${row.keys} again for ${HOTKEY_NAMES[action]}`}
                    onClick={() => {
                      retried.current = action;
                      void save(action, row.keys, true);
                    }}
                  >
                    Try again
                  </button>
                )}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---- Desktop ----

/** Launch at login, the widget and closing to the tray, a Mac's menu bar (spec 2.8). A row the system cannot honour is off and disabled, and its note says why. */
function DesktopRows({ desktop, set }: { desktop: Desktop; set(desktop: Desktop): void }) {
  /** When the widget was last turned on from here, to tell a widget that could not open from one that was closed. */
  const asked = useRef<number | null>(null);
  const [widgetProblem, setWidgetProblem] = useState("");
  useEffect(() => {
    if (widgetFailed(asked.current, Date.now(), desktop.widgetOn)) setWidgetProblem(WIDGET_FAILED);
    if (!desktop.widgetOn) asked.current = null;
  }, [desktop.widgetOn]);
  const login = desktop.autostart;
  return (
    <>
      <SwitchRow
        id="autostart"
        label="Launch at login"
        note={autostartNote(login, desktop.tray, desktop.mac)}
        on={login.available && login.on}
        disabled={!login.available}
        send={async (next) => set(await store.setAutostart(next))}
      />
      <SwitchRow
        id="widget"
        label="Widget"
        note={WIDGET_NOTE}
        on={desktop.widgetOn}
        problem={widgetProblem}
        send={async (next) => {
          setWidgetProblem("");
          asked.current = next ? Date.now() : null;
          set(await store.setWidget(next));
        }}
      />
      <SwitchRow
        id="close-tray"
        label={closeLabel(desktop.mac)}
        note={desktop.tray ? closeNote(desktop.closeToTray) : noTrayNote(desktop.mac)}
        on={desktop.tray && desktop.closeToTray}
        disabled={!desktop.tray}
        send={(next) => store.setSetting(CLOSE_KEY, next ? "1" : "0")}
      />
    </>
  );
}

// ---- Notifications ----

const NOTICES: readonly { key: "plant" | "goal" | "streak"; label: string; note: string }[] = [
  { key: "plant", label: "A plant is planted", note: "Or a lucky visitor comes. Sent when Tilth is not in front of you." },
  { key: "goal", label: "Today's goal is met", note: "Sent when Tilth is not in front of you." },
  { key: "streak", label: "Streak at risk", note: STREAK_NOTE },
];

/** The three notifications, each with its own switch, and quiet hours (spec 2.8). */
function Notifications({ desktop }: { desktop: Desktop }) {
  return (
    <>
      {NOTICES.map((n) => (
        <SwitchRow key={n.key} id={`notify-${n.key}`} label={n.label} note={n.note} on={desktop.notify[n.key]} send={(next) => store.setSetting(`notify.${n.key}`, next ? "1" : "0")} />
      ))}
      <Quiet quiet={desktop.notify.quiet} />
    </>
  );
}

/** The quiet hours last seen switched on. The setting is "" while they are off, so they are kept here: for as long as Tilth runs, not past a restart. */
let quietLast: { from: string; to: string } | null = null;

/**
 * Quiet hours: a switch (off is none), and while it is on, the two times, typed on the 24-hour clock. Enter or leaving a field saves; Escape brings
 * back what was saved. Turned on again, it comes back with the times it last had since Tilth was opened (Settings may have been closed meanwhile),
 * else with the default.
 */
function Quiet({ quiet }: { quiet: string }) {
  const parts = quietParts(quiet);
  if (parts) quietLast = parts;
  const back = (): string => {
    const was = quietLast ?? quietParts(QUIET_DEFAULT) ?? { from: "22:00", to: "08:00" };
    return `${was.from}-${was.to}`;
  };
  const [typed, setTyped] = useState<{ from: string | null; to: string | null }>({ from: null, to: null });
  const [error, setError] = useState<{ text: string; field: "from" | "to" } | null>(null);
  // The error stands under the fields, which may be the last thing in sight: it is brought into view with them.
  const errorLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorLine.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  // What is saved shows again whenever it changes.
  useEffect(() => {
    setTyped({ from: null, to: null });
    setError(null);
  }, [quiet]);

  const commit = async (): Promise<void> => {
    if (!parts || (typed.from === null && typed.to === null)) return;
    const read = quietValue(typed.from ?? parts.from, typed.to ?? parts.to, typed.to === null ? "from" : "to");
    if ("error" in read) return setError({ text: read.error, field: read.field });
    setError(null);
    if (read.value === quiet) return setTyped({ from: null, to: null });
    await attempt(() => store.setSetting(QUIET_KEY, read.value), (m) => setError({ text: m, field: typed.to !== null ? "to" : "from" }));
  };

  const field = (which: "from" | "to", label: string) => (
    <input
      id={`quiet-${which}`}
      class="goal-in time-in"
      type="text"
      inputMode="text"
      autoComplete="off"
      spellcheck={false}
      maxLength={8}
      aria-label={label}
      value={typed[which] ?? parts?.[which] ?? ""}
      aria-invalid={error?.field === which}
      aria-describedby={error?.field === which ? "quiet-err" : "quiet-aside"}
      onFocus={(e) => e.currentTarget.select()}
      onInput={(e) => {
        const value = e.currentTarget.value;
        setTyped((t) => ({ ...t, [which]: value }));
        setError(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void commit();
        } else if (e.key === "Escape" && (typed[which] !== null || error !== null)) {
          // The edit is dropped; the card stays open (its Escape is the next one).
          e.preventDefault();
          e.stopPropagation();
          setTyped({ from: null, to: null });
          setError(null);
        }
      }}
      onBlur={() => void commit()}
    />
  );

  return (
    <>
      <SwitchRow
        id="quiet"
        label="Quiet hours"
        note={QUIET_NOTE}
        on={parts !== null}
        send={(next) => store.setSetting(QUIET_KEY, next ? back() : "")}
      />
      {parts && (
        <div class="set-row quiet-times" role="group" aria-label="Quiet hours, from and to">
          <div class="set-text">
            <p class="set-label">Quiet from</p>
          </div>
          <div class="set-ctl">
            {field("from", "Quiet hours start")}
            <span class="quiet-to" aria-hidden="true">
              to
            </span>
            {field("to", "Quiet hours end")}
          </div>
          {/* Of the saved times: it gives way to an error about the ones typed, or the two would contradict each other. */}
          <p class="set-aside set-wide" id="quiet-aside" hidden={error !== null}>
            {quietAside(parts.from, parts.to)}
          </p>
          {error && (
            <p ref={errorLine} class="panel-error set-wide" id="quiet-err" role="alert">
              {error.text}
            </p>
          )}
        </div>
      )}
    </>
  );
}

// ---- Your data ----

// An import is kept outside the card (settings-rules.ts ImportStage): the store cannot stop one that has begun, so it must be able to end, and say how
// it ended, after Settings has closed.
let importStage: ImportStage = IMPORT_IDLE;
const importWatchers = new Set<() => void>();
function setImport(next: ImportStage): void {
  importStage = next;
  for (const watcher of [...importWatchers]) watcher();
}

/** The import as it stands, for the card that is open. When the card closes, only an import under way is kept (importKept). */
function useImport(): ImportStage {
  const [, redraw] = useState(0);
  useEffect(() => {
    const watcher = (): void => redraw((n) => n + 1);
    importWatchers.add(watcher);
    return () => {
      importWatchers.delete(watcher);
      setImport(importKept(importStage));
    };
  }, []);
  return importStage;
}

/**
 * Export everything, and import (spec 2.11 "Import"). Import takes a file, says what is in it, and asks before it replaces the garden here: nothing
 * changes until Replace is pressed, and the garden here is backed up first. While a session is open it is refused, and the question says so beside
 * its answers. Escape on the question takes the question back and leaves Settings open.
 */
function YourData({ garden, stage }: { garden: Garden; stage: ImportStage }) {
  const [saved, setSaved] = useState<{ text: string; failed: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const ask = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const blocked = importBlocked(garden.openSession);

  useEffect(() => {
    alive.current = true;
    // An import that ended while Settings was closed left its news here: it is brought into sight, and focus with it so that it is read.
    const news = importStage.at !== "idle" || importStage.done === true || importStage.error !== undefined;
    const frame = news
      ? requestAnimationFrame(() => {
          const heading = document.getElementById(headingId("data"));
          if (ask.current) ask.current.scrollIntoView({ block: "nearest" });
          else heading?.closest("[data-section]")?.scrollIntoView({ block: "start" });
          (ask.current ?? heading)?.focus({ preventScroll: true });
        })
      : 0;
    return () => {
      alive.current = false;
      cancelAnimationFrame(frame);
    };
  }, []);

  const exportAll = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    setSaved(null);
    try {
      setSaved({ text: savedText(await store.exportJson()), failed: false });
    } catch (e) {
      setSaved({ text: words(e), failed: true });
    } finally {
      setSaving(false);
    }
  };

  const picked = async (chosen: File): Promise<void> => {
    const name = chosen.name;
    // A huge file is refused by its size, before any of it is read.
    if (chosen.size > IMPORT_MAX_BYTES) return setImport({ at: "idle", error: `${name}: ${IMPORT_TOO_BIG}` });
    setImport({ at: "reading", name });
    let next: ImportStage;
    try {
      const text = await chosen.text();
      try {
        next = { at: "asking", name, text, summary: await store.checkImport(text) };
      } catch (e) {
        next = { at: "idle", error: `${name}: ${words(e)}` };
      }
    } catch {
      next = { at: "idle", error: `${name}: ${IMPORT_UNREADABLE}` };
    }
    // Settings closed meanwhile: the question is not kept for later.
    if (alive.current) setImport(next);
  };

  const replace = async (): Promise<void> => {
    if (stage.at !== "asking" || blocked) return;
    const { name, text, summary } = stage;
    setImport({ at: "importing", name, text, summary });
    // What it comes to is kept whether or not this card is still open.
    try {
      await store.importJson(text);
      setImport({ at: "idle", done: true });
    } catch (e) {
      setImport({ at: "asking", name, text, summary, error: words(e) });
    }
  };

  // The question takes focus when it comes, so it is read out and its buttons are next; when it goes, focus is back on the button that began it.
  const asking = stage.at === "asking" || stage.at === "importing";
  const was = useRef(asking);
  useLayoutEffect(() => {
    if (was.current === asking) return;
    was.current = asking;
    if (asking) {
      // All of it in sight, its answers too, where the card is tall enough.
      ask.current?.scrollIntoView({ block: "nearest" });
      ask.current?.focus({ preventScroll: true });
    } else choose.current?.focus();
  }, [asking]);

  const busy = stage.at === "reading" || stage.at === "importing";
  return (
    <>
      <SetRow label="Export everything" labelId="export-label" note="Your whole garden as one file, in your Downloads folder." noteId="export-note">
        <button type="button" class="btn small" aria-labelledby="export-label" aria-describedby="export-note" aria-disabled={saving} onClick={() => void exportAll()}>
          Export
        </button>
      </SetRow>
      {/* Always in the page, so that what comes into it is read out; empty, it takes no room. */}
      <p class={saved?.failed ? "panel-error data-said" : "data-said"} role="status">
        {saved?.text}
      </p>

      <SetRow label="Import" labelId="import-label" note={IMPORT_NOTE} noteId="import-note">
        <input
          ref={file}
          class="unseen"
          type="file"
          accept=".json,application/json"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const chosen = e.currentTarget.files?.[0];
            // The field is emptied, so the same file can be chosen again after a fix.
            e.currentTarget.value = "";
            if (chosen) void picked(chosen);
          }}
        />
        <button
          ref={choose}
          type="button"
          class="btn small"
          aria-label="Choose a file to import"
          aria-describedby={blocked ? "import-note import-blocked" : "import-note"}
          aria-disabled={blocked !== "" || busy || asking}
          onClick={() => {
            if (blocked || busy || asking) return;
            setImport(IMPORT_IDLE);
            file.current?.click();
          }}
        >
          Choose a file
        </button>
      </SetRow>
      {/* Why it cannot start now. With the question open it is said there, beside the answer it holds back. */}
      {blocked && !asking && (
        <p class="panel-note data-blocked" id="import-blocked">
          {blocked}
        </p>
      )}
      <p class={stage.at === "idle" && stage.error ? "panel-error data-said" : "data-said"} role="status">
        {stage.at === "reading" && `Checking ${stage.name}.`}
        {stage.at === "importing" && "Importing. The garden here is backed up first."}
        {stage.at === "idle" && (stage.error ?? (stage.done ? IMPORT_DONE : ""))}
      </p>
      {(stage.at === "asking" || stage.at === "importing") && (
        <div
          ref={ask}
          class="import-ask"
          role="group"
          aria-labelledby="import-file"
          aria-describedby="import-holds import-asks"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            const does = importEscape(stage);
            if (does === "pass") return;
            // The card's own Escape is the next one (bits.tsx leaves an Escape that was taken alone).
            e.preventDefault();
            e.stopPropagation();
            if (does === "cancel") setImport(IMPORT_IDLE);
          }}
        >
          <p class="import-file" id="import-file" title={stage.name}>
            {stage.name}
          </p>
          <p class="import-holds" id="import-holds">
            {importText(stage.summary)}
          </p>
          <p class="import-asks" id="import-asks">
            {IMPORT_ASK}
          </p>
          {stage.at === "asking" && stage.error && (
            <p class="panel-error" role="alert">
              {stage.error}
            </p>
          )}
          <p class="data-said import-why" id="import-blocked" role="status">
            {blocked}
          </p>
          <div class="import-actions">
            <button type="button" class="btn small quiet" aria-disabled={stage.at === "importing"} onClick={() => stage.at === "asking" && setImport(IMPORT_IDLE)}>
              Cancel
            </button>
            <button
              type="button"
              class="btn small strong"
              aria-disabled={stage.at === "importing" || blocked !== ""}
              aria-describedby={blocked ? "import-blocked" : undefined}
              onClick={() => void replace()}
            >
              Replace this garden
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// ---- Recently removed ----

/** Sections, subjects and rules that were deleted, newest first, each with Restore (spec 2.11). */
function Removed({ garden }: { garden: Garden }) {
  const [trash, setTrash] = useState<Trash | undefined>(undefined);
  const [error, setError] = useState("");
  const list = useRef<HTMLUListElement>(null);
  // The row just restored, and the rows to go to when it goes: those after it, then those before it, nearest first.
  const restored = useRef<{ id: string; next: string[] } | null>(null);
  // Read again whenever the garden changes: a delete elsewhere shows here at once.
  useEffect(() => {
    let alive = true;
    store.listTrash().then(
      (t) => alive && setTrash(t),
      (e: unknown) => alive && setError(words(e)),
    );
    return () => {
      alive = false;
    };
  }, [garden]);
  const removed = trash
    ? [
        ...trash.sections.map((g) => ({ kind: "sections" as const, id: g.id, name: g.name, color: undefined, at: g.deletedAt, text: trashText({ kind: "sections", name: g.name }) })),
        ...trash.subjects.map((s) => ({ kind: "subjects" as const, id: s.id, name: s.name, color: s.color, at: s.deletedAt, text: trashText({ kind: "subjects", name: s.name }) })),
        ...(trash.rules ?? []).map((r) => ({
          kind: "rules" as const,
          id: r.id,
          name: r.label,
          color: undefined,
          at: r.deletedAt,
          text: trashText({ kind: "rules", name: r.label, ruleKind: r.kind, pattern: r.pattern }),
        })),
      ].sort((a, b) => b.at - a.at)
    : [];
  // A restored row takes its button away: focus goes to the row that takes its place, or to the heading when none is left.
  useLayoutEffect(() => {
    const last = restored.current;
    if (!last || removed.some((r) => r.id === last.id)) return;
    restored.current = null;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const row = last.next.map((id) => list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"] button`)).find((b) => b);
    (row ?? document.getElementById(headingId("trash")))?.focus();
  }, [trash]);

  return (
    <Block id="trash">
      {trash && removed.length === 0 && <p class="panel-note">Nothing here.</p>}
      <ul class="trash" ref={list}>
        {removed.map((r, i) => (
          <li key={r.id} data-row={r.id}>
            {r.color ? <Dot color={r.color} /> : <span class="dot ring" aria-hidden="true" />}
            <span class="trash-name" title={`${r.name}${r.text.kind}${r.text.words}`}>
              <span class="trash-label">{r.name}</span>
              <span class="trash-kind">{r.text.kind}</span>
              <span class="trash-words">{r.text.words}</span>
            </span>
            <button
              type="button"
              class="btn small"
              aria-label={r.text.restore}
              onClick={() => {
                const ids = removed.map((x) => x.id);
                restored.current = { id: r.id, next: [...ids.slice(i + 1), ...ids.slice(0, i).reverse()] };
                void attempt(() => store.restore(r.kind, r.id), setError).then((ok) => {
                  if (ok) setError("");
                  else restored.current = null;
                });
              }}
            >
              Restore
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p class="panel-error" role="alert">
          {error}
        </p>
      )}
    </Block>
  );
}
