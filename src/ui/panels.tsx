// The small panels beside the garden: a subject's (spec 2.11 Subject panel, P2's part of it), Settings (the daily goal per weekday, the animal limit,
// motion, replay, recently removed) and the Collection (P4, spec 2.3: the herbarium of species found and not yet found).
// Each is a near-black card at the top right (bits.tsx Card), its settings laid out as rows (SetRow); the garden stays the picture. P5 adds a subject's keyword rules (rules.tsx) and deleted rules in
// Recently removed. Last sessions come with their phase.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import speciesFile from "../../assets/catalog/species.json" with { type: "json" };
import { hoursText } from "../render/labels";
import type { Garden, Trash } from "../state/store";
import { store } from "../state/store";
import { PIGMENT_NAMES, PIGMENTS } from "../theme";
import { attempt, Card, Dot, InlineInput, SetRow, Switch } from "./bits";
import { KeywordRules } from "./rules";
import type { GardenHost } from "./host";
import { goalKey, localDateOf, weekdayOf } from "../state/garden-rules";
import { ANIMALS_MAX_KEY } from "../state/plant-rules";
import {
  agoText,
  ANIMALS_LIMIT,
  canStep,
  canStepAnimals,
  collection,
  type CollectionRow,
  dayText,
  freezeText,
  goalText,
  parseGoal,
  plantedText,
  stepAnimals,
  stepPress,
  trashText,
  uiColor,
  UNFOUND_LABEL,
  UNFOUND_TEXT,
  WEEKDAYS,
} from "./shell-rules";

export function SubjectPanel({ garden, id, onClose }: { garden: Garden; id: string; onClose(): void }) {
  const s = garden.subjects.find((x) => x.id === id);
  const [mode, setMode] = useState<"main" | "rename" | "colour" | "delete">("main");
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => store.now());
  useEffect(() => {
    setNow(store.now());
    const t = setInterval(() => setNow(store.now()), 30_000);
    return () => clearInterval(t);
  }, [garden]);
  if (!s) return null;
  // An auto session (P5) is not one the user started: Start closes it, and it holds no subject back from archiving.
  const running = garden.openSession?.source === "manual" ? garden.openSession : null;
  const isRunning = running?.subjectId === s.id;
  const section = s.sectionId ? garden.sections.find((g) => g.id === s.sectionId) : undefined;
  const act = async (run: () => Promise<unknown>, after?: () => void): Promise<void> => {
    setError("");
    if (await attempt(run, setError)) after?.();
  };

  return (
    <Card
      label={`${s.name} details`}
      class="subject-panel"
      rail={`subject:${s.id}`}
      onClose={onClose}
      title={
        mode === "rename" ? (
          <InlineInput
            label={`New name for ${s.name}`}
            initial={s.name}
            class="head-input"
            onSave={async (name) => {
              await store.updateSubject(s.id, { name });
              setMode("main");
            }}
            onCancel={() => setMode("main")}
          />
        ) : (
          <h2 class="panel-title">
            <Dot color={s.color} />
            <span>{s.name}</span>
          </h2>
        )
      }
    >
      <p class="panel-sub">
        {s.archived ? "Archived. Its branch stays on the tree and stops growing." : section ? section.name : "No section"}
        {isRunning && " \u00b7 studying now"}
      </p>
      <dl class="facts">
        <div>
          <dt>Hours studied</dt>
          <dd>{hoursText(s.points)}</dd>
        </div>
        <div>
          <dt>This week</dt>
          <dd>{hoursText(s.minutes7d)}</dd>
        </div>
        <div>
          <dt>Last studied</dt>
          <dd>{agoText(s.lastStudiedAt, now)}</dd>
        </div>
      </dl>

      {mode === "colour" && (
        <div class="panel-block">
          <p class="panel-label" id="panel-colour">
            Colour
          </p>
          <div class="swatches" role="group" aria-labelledby="panel-colour">
            {PIGMENTS.map((c, i) => (
              <PanelSwatch
                key={c}
                color={c}
                name={PIGMENT_NAMES[i]}
                checked={c.toLowerCase() === s.color.toLowerCase()}
                onPick={() => void act(() => store.updateSubject(s.id, { color: c }), () => setMode("main"))}
              />
            ))}
          </div>
        </div>
      )}

      {mode === "delete" ? (
        <div class="panel-block confirm">
          <p>Delete {s.name}? Its wood stays on the tree. You can restore it from Settings.</p>
          <div class="actions">
            <button type="button" class="btn strong" onClick={() => void act(() => store.deleteSubject(s.id), onClose)}>
              Delete
            </button>
            <button type="button" class="btn" onClick={() => setMode("main")}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div class="actions">
          {!s.archived && (
            <button type="button" class="btn primary" disabled={running !== null} onClick={() => void act(() => store.startSession(s.id))}>
              Start
            </button>
          )}
          <button type="button" class="btn small" onClick={() => setMode(mode === "rename" ? "main" : "rename")}>
            Rename
          </button>
          <button type="button" class="btn small" aria-expanded={mode === "colour"} onClick={() => setMode(mode === "colour" ? "main" : "colour")}>
            Colour
          </button>
          <button type="button" class="btn small" disabled={isRunning && !s.archived} onClick={() => void act(() => store.archiveSubject(s.id, !s.archived))}>
            {s.archived ? "Unarchive" : "Archive"}
          </button>
          <button type="button" class="btn small" disabled={isRunning} onClick={() => setMode("delete")}>
            Delete
          </button>
        </div>
      )}
      {running !== null && !isRunning && !s.archived && <p class="panel-note">A session is running. Stop it to start this one.</p>}
      {isRunning && <p class="panel-note">Stop the session to archive or delete it.</p>}
      {error && (
        <p class="panel-error" role="alert">
          {error}
        </p>
      )}
      {mode !== "delete" && <KeywordRules garden={garden} subject={s} />}
    </Card>
  );
}

function PanelSwatch({ color, name, checked, onPick }: { color: string; name: string; checked: boolean; onPick(): void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    ref.current?.style.setProperty("--c", uiColor(color));
  }, [color]);
  return (
    <button ref={ref} type="button" class="swatch" aria-pressed={checked} aria-label={name} title={name} onClick={onPick}>
      <span aria-hidden="true">{checked ? "\u25cf" : ""}</span>
    </button>
  );
}

interface Motion {
  paused: boolean;
  calm: boolean;
  canReplay: boolean;
}

export function SettingsPanel({ motion, host, garden, onClose }: { motion: Motion; host: GardenHost; garden: Garden; onClose(): void }) {
  const [trash, setTrash] = useState<Trash | undefined>(undefined);
  const [error, setError] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // The row just restored, and the rows to go to when it goes: those after it, then those before it, nearest first.
  const restored = useRef<{ id: string; next: string[] } | null>(null);
  // Read again whenever the garden changes: a delete elsewhere shows here at once.
  useEffect(() => {
    let alive = true;
    store.listTrash().then(
      (t) => alive && setTrash(t),
      (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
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
    (row ?? heading.current)?.focus();
  }, [trash]);

  return (
    <Card label="Settings" class="settings-panel" rail="settings" onClose={onClose} title={<h2 class="panel-title">Settings</h2>}>
      <Goals garden={garden} />

      {/* Each section is a heading and a column of settings rows (SetRow): a name and a note on the left, the control on the right. */}
      <section class="panel-block" aria-labelledby="set-garden">
        <h3 id="set-garden">Garden</h3>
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
      </section>

      <section class="panel-block" aria-labelledby="set-trash">
        <h3 id="set-trash" ref={heading} tabIndex={-1}>
          Recently removed
        </h3>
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
      </section>
      {error && (
        <p class="panel-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}

/** Daily goal (spec 2.5): one row a weekday, Monday first, each with - and + steppers of 15 minutes and a typed value. 0 is a rest day. */
function Goals({ garden }: { garden: Garden }) {
  const today = weekdayOf(garden.today.date);
  return (
    <section class="panel-block" aria-labelledby="set-goal">
      <h3 id="set-goal">Daily goal</h3>
      <ul class="goals">
        {WEEKDAYS.map((day, i) => (
          <GoalRow key={day.short} weekday={i + 1} short={day.short} long={day.long} minutes={garden.goals[i] ?? 0} today={today === i + 1} />
        ))}
      </ul>
      <p class="panel-note" id="goal-hint">
        Type minutes or h:mm. 0 is a rest day.
      </p>
      <p class="panel-note">{freezeText(garden.streak.freezeLeft)}</p>
    </section>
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

/** Each species' colour, for its mark in the Collection: the middle of its petals in the catalogue (art stays in assets). */
const SPECIES_COLOR: ReadonlyMap<string, string> = new Map(
  (speciesFile as { species: { id: string; look?: { petals?: string[] } }[] }).species.flatMap((s) => {
    const petals = s.look?.petals ?? [];
    const c = petals[Math.min(petals.length - 1, Math.floor(petals.length / 2))];
    return c ? [[s.id, c] as const] : [];
  }),
);

/** The Collection (spec 2.3): an ASCII herbarium. Every species by rarity; one not yet found shows only ???, and a legendary how to earn it. */
export function CollectionPanel({ garden, onClose }: { garden: Garden; onClose(): void }) {
  const c = collection(garden.plants, garden.unlocks);
  return (
    <Card
      label="Collection"
      class="collection-panel"
      rail="collection"
      ownKeys
      onClose={onClose}
      title={
        <h2 class="panel-title">
          <span>Collection</span>
          <span class="herb-count">
            {c.found} of {c.total}
            <span class="unseen"> found</span>
          </span>
        </h2>
      }
    >
      {c.groups.map((g) => (
        <section key={g.rarity} class={`herb herb-${g.rarity}`} aria-labelledby={`herb-${g.rarity}`}>
          <h3 class="herb-head" id={`herb-${g.rarity}`}>
            <span class="herb-rarity">{g.title}</span>
            <span class="herb-rule" aria-hidden="true" />
            <span class="herb-found">
              {g.found} of {g.total}
              <span class="unseen"> found</span>
            </span>
          </h3>
          <ul class="herb-list" aria-labelledby={`herb-${g.rarity}`}>
            {g.rows.map((row) => (
              <HerbRow key={row.id} row={row} />
            ))}
          </ul>
        </section>
      ))}
      <p class="panel-note">A species is found the first time it is planted.</p>
    </Card>
  );
}

function HerbRow({ row }: { row: CollectionRow }) {
  const mark = useRef<HTMLSpanElement>(null);
  const color = row.found ? SPECIES_COLOR.get(row.id) : undefined;
  useLayoutEffect(() => {
    if (color) mark.current?.style.setProperty("--c", color);
    else mark.current?.style.removeProperty("--c");
  }, [color]);
  if (!row.found) {
    return (
      <li class="herb-row unfound">
        <span class="herb-mark" aria-hidden="true">
          {"\u25cb"}
        </span>
        <span class="herb-name">
          <span aria-hidden="true">{UNFOUND_TEXT}</span>
          <span class="unseen">{UNFOUND_LABEL}</span>
        </span>
        {row.hint && (
          <span class="herb-meta herb-hint">
            <span class="unseen">. How to earn: </span>
            {row.hint}
          </span>
        )}
      </li>
    );
  }
  return (
    <li class="herb-row found">
      <span class="herb-mark" ref={mark} aria-hidden="true">
        {"\u25cf"}
      </span>
      <span class="herb-name">{row.name}</span>
      <span class="herb-n">
        <span class="unseen">, </span>
        {plantedText(row.planted)}
      </span>
      {row.foundAt !== null && (
        <span class="herb-meta">
          <span class="unseen">, </span>
          found {dayText(localDateOf(row.foundAt))}
        </span>
      )}
    </li>
  );
}
