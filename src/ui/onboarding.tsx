// Onboarding (spec 2.6): on first launch there are no preset subjects. A calm card over the sprout asks "What are you studying for?"; the user types
// subjects, makes sections and puts subjects in them, or starts from a template (assets/templates.json, generic names only). Every row stays editable
// and nothing reaches the store until Done, which creates them in order. Skip leaves the garden empty. Either way 'onboarded' is set to '1'. The tour is P7.

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import templateFile from "../../assets/templates.json";
import { store } from "../state/store";
import {
  addDraftSection,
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

const TEMPLATES: readonly Template[] = templateFile.templates;

export function Onboarding({ onFinish }: { onFinish(): void }) {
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
    setBusy(true);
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
      <section ref={card} class="onboard" role="dialog" data-own-keys aria-labelledby="ob-title" aria-describedby="ob-lede">
        <pre class="ob-mark" aria-hidden="true">{" \\|/\n--+--"}</pre>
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
        <footer class="ob-foot">
          <button type="button" class="btn quiet" disabled={busy} onClick={() => void skip()}>
            Skip
          </button>
          <button type="button" class="btn primary" disabled={busy || count === 0} onClick={() => void done()}>
            Done
          </button>
        </footer>
      </section>
    </div>
  );
}
