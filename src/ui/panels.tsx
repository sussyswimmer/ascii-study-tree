// The small panels beside the garden: a subject's (spec 2.11 Subject panel, P2's part of it) and the Collection (P4, spec 2.3: the herbarium of species
// found and not yet found). Settings has a file of its own (settings.tsx) since P7 made it long; it is still handed on from here.
// Each is a near-black card at the top right (bits.tsx Card); the garden stays the picture. P5 adds a subject's keyword rules (rules.tsx). Last sessions
// come with their phase.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import speciesFile from "../../assets/catalog/species.json" with { type: "json" };
import { hoursText } from "../render/labels";
import type { Garden } from "../state/store";
import { store } from "../state/store";
import { PIGMENT_NAMES, PIGMENTS } from "../theme";
import { attempt, Card, Dot, InlineInput, useColor } from "./bits";
import { LuckyPart, useLuckyHead } from "./lucky";
import { KeywordRules } from "./rules";
import { localDateOf } from "../state/garden-rules";
import { agoText, collection, type CollectionRow, dayText, plantedText, uiColor, UNFOUND_LABEL, UNFOUND_TEXT } from "./shell-rules";

export { SettingsPanel } from "./settings";

export function SubjectPanel({ garden, id, onClose }: { garden: Garden; id: string; onClose(): void }) {
  const s = garden.subjects.find((x) => x.id === id);
  const [mode, setMode] = useState<"main" | "rename" | "colour" | "delete">("main");
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => store.now());
  // Start takes the subject's own colour.
  const tint = useColor<HTMLButtonElement>(s?.color);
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
            <button ref={tint} type="button" class="btn primary" disabled={running !== null} onClick={() => void act(() => store.startSession(s.id))}>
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
  const luckyHead = useLuckyHead();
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
      <LuckyPart garden={garden} head={luckyHead} />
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
