// The small panels beside the garden: a subject's (spec 2.11 Subject panel, P2's part of it) and Settings (motion, replay, recently removed).
// Each is a translucent-black card at the top right; the garden stays the picture. Last sessions and keyword rules come with their phases.

import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { hoursText } from "../render/labels";
import type { Garden, Trash } from "../state/store";
import { store } from "../state/store";
import { PIGMENT_NAMES, PIGMENTS } from "../theme";
import { attempt, Dot, Icon, InlineInput } from "./bits";
import type { GardenHost } from "./host";
import { agoText, uiColor } from "./shell-rules";

/** The card itself: a heading, a close button, and focus moved in when it opens. */
function Card(p: { label: string; title: ComponentChildren; onClose(): void; children: ComponentChildren; class?: string; rail: string }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    return () => {
      // Focus goes back where it came from, if that is still there and focus was in the card. Where it came from may have gone inert (a row in the sidebar
      // that closed as the card took focus): then it goes to the rail button that opens this card, or the rail's opener, never the page.
      const lost = (): boolean => document.activeElement === document.body || document.activeElement === null;
      if (!lost()) return;
      if (before?.isConnected) before.focus();
      for (const want of [p.rail, "opener"]) {
        if (!lost()) break;
        document.querySelector<HTMLElement>(`[data-rail="${CSS.escape(want)}"]`)?.focus();
      }
    };
  }, []);
  return (
    <section ref={ref} class={p.class ? `panel ${p.class}` : "panel"} role="dialog" aria-label={p.label} tabIndex={-1}>
      <header class="panel-head">
        {p.title}
        <button type="button" class="icon-btn" aria-label={`Close ${p.label}`} onClick={p.onClose}>
          <Icon name="close" />
        </button>
      </header>
      {p.children}
    </section>
  );
}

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
  const running = garden.openSession;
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
          <button type="button" class="btn" onClick={() => setMode(mode === "rename" ? "main" : "rename")}>
            Rename
          </button>
          <button type="button" class="btn" aria-expanded={mode === "colour"} onClick={() => setMode(mode === "colour" ? "main" : "colour")}>
            Colour
          </button>
          <button type="button" class="btn" disabled={isRunning && !s.archived} onClick={() => void act(() => store.archiveSubject(s.id, !s.archived))}>
            {s.archived ? "Unarchive" : "Archive"}
          </button>
          <button type="button" class="btn" disabled={isRunning} onClick={() => setMode("delete")}>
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
        ...trash.sections.map((g) => ({ kind: "sections" as const, id: g.id, name: g.name, color: undefined, at: g.deletedAt })),
        ...trash.subjects.map((s) => ({ kind: "subjects" as const, id: s.id, name: s.name, color: s.color, at: s.deletedAt })),
      ].sort((a, b) => b.at - a.at)
    : [];

  return (
    <Card label="Settings" class="settings-panel" rail="settings" onClose={onClose} title={<h2 class="panel-title">Settings</h2>}>
      <section class="panel-block" aria-labelledby="set-motion">
        <h3 id="set-motion">Motion</h3>
        <div class="set-row">
          <button type="button" id="motion" class="btn" aria-describedby={motion.calm ? "motion-note" : undefined} disabled={motion.calm} onClick={() => host.toggleMotion()}>
            {motion.paused ? "Motion: paused" : "Motion: on"}
          </button>
          {motion.canReplay && (
            <button type="button" id="replay" class="btn" onClick={() => host.replay()}>
              Replay growth
            </button>
          )}
        </div>
        <p id="motion-note" class="panel-note" hidden={!motion.calm}>
          Motion is paused because your system asks for reduced motion.
        </p>
      </section>

      <section class="panel-block" aria-labelledby="set-trash">
        <h3 id="set-trash">Recently removed</h3>
        {trash && removed.length === 0 && <p class="panel-note">Nothing here.</p>}
        <ul class="trash">
          {removed.map((r) => (
            <li key={r.id}>
              {r.color ? <Dot color={r.color} /> : <span class="dot ring" aria-hidden="true" />}
              <span class="trash-name">
                {r.name}
                <span class="trash-kind">{r.kind === "sections" ? " section" : ""}</span>
              </span>
              <button
                type="button"
                class="btn small"
                aria-label={`Restore ${r.name}`}
                onClick={() =>
                  void attempt(() => store.restore(r.kind, r.id), setError).then((ok) => {
                    if (ok) setError("");
                  })
                }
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
