// Onboarding (spec 2.6): on first launch there are no preset subjects. A calm card over the sprout asks "What are you studying for?"; the user types
// subjects, makes sections and puts subjects in them, or starts from a template (assets/templates.json, generic names only). Every row stays editable
// and nothing reaches the store until Next, which creates them in order. Skip leaves the garden empty. Either way 'onboarded' is set to '1'.
// P5 adds a second step, "Which apps count as study?": the seeded allowlist and blocklist as checkboxes (a box left unchecked turns its rule off, as
// Rules can). Skip leaves them as they are.
// P7 adds a last step, "Launch Tilth at login?" (spec 2.8): its box starts ticked, and nothing is registered with the system before Done. It is left
// out where the system cannot register it. The steps this computer has are known before the first one shows, so "Step 1 of 3" is right from the start.
// It writes the setting tour.done "0": the tour is still to be shown, and the shell shows it once onboarding is gone (tour-signal.ts). That is written
// as the first step is left (by Next or by Skip), together with 'onboarded', so a garden that is quit before the last step is still owed its tour;
// and once more as onboarding ends, should the first write have failed.
// P8 adds, on a Mac that does not let Tilth read window titles, a step that asks for it (spec 2.8, titles.tsx). It is the last one, after launch at
// login, because it may end in a restart and onboarding does not come back after one: by then every other answer is saved, and the tour follows.
// A button that waits for the store is aria-disabled, not disabled: it keeps focus, so a failure is said with the keyboard still on the button.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import templateFile from "../../assets/templates.json";
import { TOUR_KEY } from "../state/desktop-rules";
import { type Desktop, type Rule, type Session, store, type Titles } from "../state/store";
import { Steps } from "./bits";
import { loginLede, titlesStepWanted } from "./mac-rules";
import "./settings.css";
import { forwardWord, nextStep, type OnboardStep, onboardSteps } from "./settings-rules";
import {
  addDraftSection,
  appChoices,
  choiceChanges,
  flagText,
  addDraftSubjects,
  applyTemplate,
  type Draft,
  draftOrder,
  draftProblems,
  EMPTY_DRAFT,
  removeDraftSection,
  splitRows,
  type Template,
} from "./shell-rules";
import { TitlesStep } from "./titles";

const TEMPLATES: readonly Template[] = templateFile.templates;

/** Where a step stands, and the word on the button that carries it forward. */
interface StepProps {
  at: number;
  of: number;
  word: "Next" | "Done";
  onFinish(): void;
}

/** aria-disabled for a button that waits for the store: set while it waits, left out otherwise. The press itself is turned away in the handler. */
const waits = (busy: boolean): true | undefined => (busy ? true : undefined);

/** `titles` and `open` are the garden's: whether window titles can be read (P8), and the session under way, which a restart would end. */
export function Onboarding({ titles, open, onFinish }: { titles: Titles; open: Pick<Session, "source"> | null; onFinish(): void }) {
  const [step, setStep] = useState<OnboardStep>("subjects");
  /** What this computer's onboarding holds: read once, before the first step shows. A read that fails leaves the apps step in (it says why) and the
   * login step out. */
  const [found, setFound] = useState<{ apps: boolean; desktop: Desktop | null } | undefined>(undefined);
  const ended = useRef(false);
  /** The write of tour.done "0": made once, and made again only if it failed. */
  const owed = useRef<Promise<void> | null>(null);
  const oweTour = (): Promise<void> =>
    (owed.current ??= store.setSetting(TOUR_KEY, "0").catch((e: unknown) => {
      owed.current = null;
      console.error("Tilth: the tour could not be asked for.", e);
    }));
  useEffect(() => {
    let alive = true;
    const rules = store.listRules().then(
      (r) => r.some((x) => x.kind !== "map"),
      () => true,
    );
    const desktop = store.getDesktop().catch((e: unknown) => {
      console.error("Tilth: onboarding could not read the desktop, so it leaves out launch at login.", e);
      return null;
    });
    void Promise.all([rules, desktop]).then(([apps, d]) => alive && setFound({ apps, desktop: d }));
    return () => {
      alive = false;
    };
  }, []);
  /** Whether the titles step is among the steps: decided as onboarding opens, so the count of steps never changes under the user. */
  const asks = useRef<boolean | null>(null);
  if (!found) return null;
  asks.current ??= titlesStepWanted(found.desktop?.mac === true, titles);
  const steps = onboardSteps({ apps: found.apps, login: found.desktop?.autostart.available === true, titles: asks.current });
  const forward = (): void => {
    const next = nextStep(steps, step);
    if (next !== null) return setStep(next);
    if (ended.current) return;
    ended.current = true;
    // The tour is still to be shown. It is written before the shell reads the garden again, and onboarding ends whether or not it could be.
    void oweTour().then(onFinish);
  };
  const at = { at: steps.indexOf(step) + 1, of: steps.length, word: forwardWord(steps, step), onFinish: forward };
  if (step === "apps") return <AppsStep {...at} />;
  if (step === "login" && found.desktop) return <LoginStep {...at} desktop={found.desktop} />;
  if (step === "titles") return <TitlesStep at={at.at} of={at.of} titles={titles} list={found.desktop?.titlesList} open={open} onFinish={forward} />;
  return <SubjectsStep {...at} onLeave={oweTour} />;
}

/** Step 1. `onLeave` is called as the step is left, before anything is made: from then on the garden is owed its tour. */
function SubjectsStep({ at, of, word, onFinish, onLeave }: StepProps & { onLeave(): Promise<void> }) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [entry, setEntry] = useState("");
  /** The draft section new subjects go into: none, or a section's key. */
  const [into, setInto] = useState<number | null>(null);
  const [sectionName, setSectionName] = useState("");
  const [applied, setApplied] = useState<ReadonlySet<string>>(new Set());
  const [problems, setProblems] = useState<ReadonlyMap<number, string>>(new Map());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** Rows already in the store, by draft key, so a Done tried again after an error never makes them twice. */
  const created = useRef(new Map<number, string>());
  const entryRef = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLElement>(null);

  useLayoutEffect(() => entryRef.current?.focus(), []);

  const addNames = (names: string[]): void => {
    if (names.length === 0) return;
    setDraft((d) => addDraftSubjects(d, names, into !== null && d.sections.some((g) => g.key === into) ? into : null));
    setEntry("");
    setProblems(new Map());
  };
  const update = (fn: (d: Draft) => Draft): void => {
    setDraft(fn);
    setProblems(new Map());
    setError("");
  };

  const done = async (): Promise<void> => {
    if (busy) return;
    // Anything still in the entry box counts too.
    const pending = splitRows(entry);
    const final = pending.length ? addDraftSubjects(draft, pending, into) : draft;
    if (pending.length) {
      setDraft(final);
      setEntry("");
    }
    const found = draftProblems(final);
    setProblems(found);
    if (found.size > 0) {
      const first = [...found.keys()][0];
      requestAnimationFrame(() => card.current?.querySelector<HTMLInputElement>(`[data-key="${first}"]`)?.focus());
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onLeave();
      for (const g of final.sections) {
        if (!created.current.has(g.key)) created.current.set(g.key, (await store.createSection(g.name)).id);
      }
      for (const s of draftOrder(final)) {
        if (created.current.has(s.key)) continue;
        const section = s.section === null ? null : (created.current.get(s.section) ?? null);
        created.current.set(s.key, (await store.createSubject(s.name, section)).id);
      }
      await store.setSetting("onboarded", "1");
      onFinish();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const skip = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    await onLeave();
    await store.setSetting("onboarded", "1").catch((e: unknown) => console.error("Tilth: onboarding could not be marked done.", e));
    onFinish();
  };

  const sectionSelect = (value: number | null, label: string, onPick: (key: number | null) => void) => (
    <select aria-label={label} value={value === null ? "" : String(value)} onChange={(e) => onPick(e.currentTarget.value === "" ? null : Number(e.currentTarget.value))}>
      <option value="">No section</option>
      {draft.sections.map((g) => (
        <option key={g.key} value={String(g.key)}>
          {g.name.trim() || "Untitled section"}
        </option>
      ))}
    </select>
  );

  const problem = (key: number) =>
    problems.has(key) ? (
      <p class="ob-problem" id={`ob-p-${key}`}>
        {problems.get(key)}
      </p>
    ) : null;

  const subjectRows = (section: number | null) =>
    draft.subjects
      .filter((s) => s.section === section || (section === null && s.section !== null && !draft.sections.some((g) => g.key === s.section)))
      .map((s) => (
        <li key={s.key} class="ob-row">
          <input
            type="text"
            data-key={s.key}
            value={s.name}
            aria-label="Subject name"
            aria-invalid={problems.has(s.key)}
            aria-describedby={problems.has(s.key) ? `ob-p-${s.key}` : undefined}
            maxLength={80}
            spellcheck={false}
            onInput={(e) => {
              const name = e.currentTarget.value;
              update((d) => ({ ...d, subjects: d.subjects.map((x) => (x.key === s.key ? { ...x, name } : x)) }));
            }}
          />
          {draft.sections.length > 0 &&
            sectionSelect(s.section, `Section for ${s.name.trim() || "this subject"}`, (key) =>
              update((d) => ({ ...d, subjects: d.subjects.map((x) => (x.key === s.key ? { ...x, section: key } : x)) })),
            )}
          <button type="button" class="btn small quiet" aria-label={`Remove ${s.name.trim() || "this subject"}`} onClick={() => update((d) => ({ ...d, subjects: d.subjects.filter((x) => x.key !== s.key) }))}>
            Remove
          </button>
          {problem(s.key)}
        </li>
      ));

  const loose = subjectRows(null);
  const count = draft.subjects.length + (splitRows(entry).length > 0 ? 1 : 0);

  return (
    <div class="onboard-wrap">
      <section ref={card} class="card onboard" role="dialog" data-own-keys aria-labelledby="ob-title" aria-describedby="ob-lede">
        <header class="card-head">
          <span class="mark" aria-hidden="true">
            \|/
          </span>
          <Steps at={at} of={of} />
        </header>
        <h1 id="ob-title">What are you studying for?</h1>
        <p id="ob-lede" class="ob-lede">
          Type your subjects, one at a time or one a line. Each one grows a branch on your tree. You can change them all later.
        </p>

        <form
          class="ob-entry"
          onSubmit={(e) => {
            e.preventDefault();
            addNames(splitRows(entry));
          }}
        >
          <input
            ref={entryRef}
            type="text"
            value={entry}
            placeholder="A subject, then Enter"
            aria-label="Add a subject"
            maxLength={400}
            autoComplete="off"
            spellcheck={false}
            onInput={(e) => setEntry(e.currentTarget.value)}
            onPaste={(e) => {
              const text = e.clipboardData?.getData("text") ?? "";
              if (!/[\r\n]/.test(text)) return;
              e.preventDefault();
              addNames(splitRows(entry + text));
            }}
          />
          {draft.sections.length > 0 && sectionSelect(into, "Section for new subjects", setInto)}
          <button type="submit" class="btn">
            Add
          </button>
        </form>

        <div class="ob-templates" role="group" aria-labelledby="ob-tpl">
          <span id="ob-tpl" class="ob-label">
            Or start from
          </span>
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              class="btn small"
              disabled={applied.has(t.id)}
              aria-label={applied.has(t.id) ? `${t.name} added` : `Add the ${t.name} template`}
              onClick={() => {
                update((d) => applyTemplate(d, t));
                setApplied(new Set([...applied, t.id]));
              }}
            >
              {t.name}
            </button>
          ))}
        </div>

        <div class="ob-rows">
          {draft.sections.map((g) => (
            <div key={g.key} class="ob-group">
              <div class="ob-ghead">
                <input
                  type="text"
                  data-key={g.key}
                  class="ob-gname"
                  value={g.name}
                  aria-label="Section name"
                  aria-invalid={problems.has(g.key)}
                  aria-describedby={problems.has(g.key) ? `ob-p-${g.key}` : undefined}
                  maxLength={80}
                  spellcheck={false}
                  onInput={(e) => {
                    const name = e.currentTarget.value;
                    update((d) => ({ ...d, sections: d.sections.map((x) => (x.key === g.key ? { ...x, name } : x)) }));
                  }}
                />
                <button
                  type="button"
                  class="btn small quiet"
                  aria-label={`Remove section ${g.name.trim() || "Untitled"}`}
                  onClick={() => {
                    update((d) => removeDraftSection(d, g.key));
                    if (into === g.key) setInto(null);
                  }}
                >
                  Remove section
                </button>
                {problem(g.key)}
              </div>
              <ul>{subjectRows(g.key)}</ul>
            </div>
          ))}
          {loose.length > 0 && (
            <div class="ob-group">
              {draft.sections.length > 0 && <p class="ob-label">No section</p>}
              <ul>{loose}</ul>
            </div>
          )}
          {draft.subjects.length === 0 && draft.sections.length === 0 && <p class="ob-empty">Nothing added yet.</p>}
        </div>

        <form
          class="ob-entry ob-section"
          onSubmit={(e) => {
            e.preventDefault();
            if (sectionName.trim() === "") return;
            const made = addDraftSection(draft, sectionName);
            update(() => made.draft);
            setInto(made.key);
            setSectionName("");
          }}
        >
          <input
            type="text"
            value={sectionName}
            placeholder="A section, like a course or exam"
            aria-label="New section name"
            maxLength={80}
            autoComplete="off"
            spellcheck={false}
            onInput={(e) => setSectionName(e.currentTarget.value)}
          />
          <button type="submit" class="btn">
            Add section
          </button>
        </form>

        {error && (
          <p class="ob-error" role="alert">
            {error}
          </p>
        )}
        {problems.size > 0 && (
          <p class="ob-error" role="alert">
            Some names need a fix before Tilth can plant them.
          </p>
        )}
        <footer class="card-foot">
          <button type="button" class="btn quiet" aria-disabled={waits(busy)} onClick={() => void skip()}>
            Skip
          </button>
          <button type="button" class="btn primary" disabled={count === 0} aria-disabled={waits(busy)} onClick={() => void done()}>
            {word}
          </button>
        </footer>
      </section>
    </div>
  );
}

/** Step 2 (P5): which of the seeded apps and sites count as study, and which pull the user away. Every box starts as its rule stands (on). */
function AppsStep({ at, of, word, onFinish }: StepProps) {
  const [rules, setRules] = useState<Rule[] | undefined>(undefined);
  const [checked, setChecked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    let alive = true;
    store.listRules().then(
      (r) => {
        if (!alive) return;
        // Nothing to choose from: there is no step to show.
        if (r.every((x) => x.kind === "map")) onFinish();
        else setRules(r);
      },
      (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (rules) card.current?.querySelector<HTMLElement>("input")?.focus();
  }, [rules !== undefined]);
  const choices = rules ? appChoices(rules) : { allow: [], block: [] };
  const isOn = (r: Rule): boolean => checked.get(r.id) ?? r.enabled;

  const done = async (): Promise<void> => {
    if (busy || !rules) return;
    setBusy(true);
    setError("");
    try {
      for (const c of choiceChanges(rules, checked)) await store.updateRule(c.id, { enabled: c.enabled });
      onFinish();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const box = (r: Rule) => (
    <li key={r.id}>
      <label class="check ob-check">
        <input type="checkbox" checked={isOn(r)} onChange={(e) => {
            const on = e.currentTarget.checked;
            setChecked((c) => new Map(c).set(r.id, on));
          }} />
        <span>{r.label}</span>
        {flagText(r) && <span class="ob-flag">{flagText(r)}</span>}
      </label>
    </li>
  );

  return (
    <div class="onboard-wrap">
      <section ref={card} class="card onboard" role="dialog" data-own-keys aria-labelledby="ob-apps-title" aria-describedby="ob-apps-lede">
        <header class="card-head">
          <span class="mark" aria-hidden="true">
            \|/
          </span>
          <Steps at={at} of={of} />
        </header>
        <h1 id="ob-apps-title">Which apps count as study?</h1>
        <p id="ob-apps-lede" class="ob-lede">
          Tilth can notice study on its own and keep it for you to review. It keeps which rule matched, never a window title.
        </p>
        {rules && (
          <div class="ob-rows ob-apps">
            <ul class="ob-checks" aria-labelledby="ob-apps-title">
              {choices.allow.map(box)}
            </ul>
            <h2 class="ob-sub" id="ob-block-title">
              Which ones pull you away?
            </h2>
            <ul class="ob-checks" aria-labelledby="ob-block-title">
              {choices.block.map(box)}
            </ul>
          </div>
        )}
        <p class="ob-label">You can change these any time in Rules.</p>
        {error && (
          <p class="ob-error" role="alert">
            {error}
          </p>
        )}
        <footer class="card-foot">
          <button type="button" class="btn quiet" aria-disabled={waits(busy)} onClick={() => !busy && onFinish()}>
            Skip
          </button>
          <button type="button" class="btn primary" disabled={!rules} aria-disabled={waits(busy)} onClick={() => void done()}>
            {word}
          </button>
        </footer>
      </section>
    </div>
  );
}

/**
 * The last step (P7, spec 2.8): whether Tilth opens at login. The box starts ticked. Nothing is registered with the system before Done, and Skip
 * registers nothing. Done changes the system's entry only when the box differs from it.
 */
function LoginStep({ at, of, word, desktop, onFinish }: StepProps & { desktop: Desktop }) {
  const [on, setOn] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => box.current?.focus(), []);

  const done = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (on !== desktop.autostart.on) await store.setAutostart(on);
      onFinish();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div class="onboard-wrap">
      <section class="card onboard" role="dialog" data-own-keys aria-labelledby="ob-login-title" aria-describedby="ob-login-lede">
        <header class="card-head">
          <span class="mark" aria-hidden="true">
            \|/
          </span>
          <Steps at={at} of={of} />
        </header>
        <h1 id="ob-login-title">Launch Tilth at login?</h1>
        <p id="ob-login-lede" class="ob-lede">
          {loginLede(desktop.tray, desktop.mac)}
        </p>
        <div class="ob-login">
          <label class="check ob-check">
            <input ref={box} type="checkbox" checked={on} onChange={(e) => setOn(e.currentTarget.checked)} />
            <span>Launch at login</span>
          </label>
        </div>
        <p class="ob-label">You can change this any time in Settings.</p>
        {error && (
          <p class="ob-error" role="alert">
            {error}
          </p>
        )}
        <footer class="card-foot">
          <button type="button" class="btn quiet" aria-disabled={waits(busy)} onClick={() => !busy && onFinish()}>
            Skip
          </button>
          <button type="button" class="btn primary" aria-disabled={waits(busy)} onClick={() => void done()}>
            {word}
          </button>
        </footer>
      </section>
    </div>
  );
}
