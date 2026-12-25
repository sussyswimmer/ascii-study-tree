// The Review inbox (spec 2.7 "The Review inbox", 2.11): auto-detected sessions wait here, and grow nothing until the user plants them. Each shows its
// subject (or Unsorted), when it ran and its focused minutes, with Plant, Reassign, Split and Discard. Errors show under the session they belong to.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Garden, InboxSession, Planted, Resolved, Subject } from "../state/store";
import { store } from "../state/store";
import { attempt, Card, Dot, useColor } from "./bits";
import { inboxAside, inboxWhen, lists, minText, splitCut, splitMiddle, splitPreview, splitRange, splitText, timeText } from "./shell-rules";

export function InboxPanel({ garden, onClose, onPlanted }: { garden: Garden; onClose(): void; onPlanted(p: Planted): void }) {
  const [list, setList] = useState<InboxSession[] | undefined>(undefined);
  const [failed, setFailed] = useState("");
  const [said, setSaid] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const [focusAt, setFocusAt] = useState<number | null>(null);

  // Read again when the garden changes (a session closed into the inbox, or one planted elsewhere) and when the inbox says it changed.
  useEffect(() => {
    let alive = true;
    store.listInbox().then(
      (l) => {
        if (!alive) return;
        setList(l);
        setFailed("");
      },
      (e: unknown) => alive && setFailed(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [garden]);

  // After a session leaves the list, focus goes to the one that took its place, or the last, or the panel.
  useLayoutEffect(() => {
    if (focusAt === null || !list) return;
    const items = panel.current?.querySelectorAll<HTMLElement>(".inbox-item");
    const item = items?.[Math.min(focusAt, items.length - 1)];
    (item?.querySelector<HTMLElement>("button") ?? panel.current?.closest<HTMLElement>(".panel"))?.focus();
    setFocusAt(null);
  }, [list, focusAt]);

  const resolved = (at: number, r: Resolved, words: string): void => {
    setList(r.sessions);
    if (r.planted) onPlanted(r.planted);
    setSaid(words);
    setFocusAt(at);
  };

  const { live } = lists(garden.sections, garden.subjects);
  return (
    <Card
      label="Review inbox"
      class="inbox-panel"
      rail="inbox"
      ownKeys
      onClose={onClose}
      title={
        <h2 class="panel-title">
          <span>Review inbox</span>
          {list && list.length > 0 && <span class="herb-count">{list.length} waiting</span>}
        </h2>
      }
    >
      <div ref={panel}>
        <p class="panel-sub">Sessions Tilth noticed on its own. They grow nothing until you plant them.</p>
        {list && list.length === 0 && <p class="inbox-empty">Nothing to review.</p>}
        <ul class="inbox-list">
          {list?.map((s, i) => (
            <InboxItem key={s.id} session={s} subjects={garden.subjects} live={live} onResolved={(r, words) => resolved(i, r, words)} />
          ))}
        </ul>
        {failed && (
          <p class="panel-error" role="alert">
            {failed}
          </p>
        )}
        <p class="unseen" aria-live="polite">
          {said}
        </p>
      </div>
    </Card>
  );
}

type Mode = "main" | "plant" | "reassign" | "split" | "discard";

function InboxItem({ session: s, subjects, live, onResolved }: { session: InboxSession; subjects: Subject[]; live: Subject[]; onResolved(r: Resolved, words: string): void }) {
  const [mode, setMode] = useState<Mode>("main");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const subject = s.subjectId === null ? undefined : subjects.find((x) => x.id === s.subjectId);
  // Plant takes the colour of the subject it grows.
  const tint = useColor<HTMLButtonElement>(subject?.color);
  /** Its subject can be planted as it is: live and not archived. */
  const plantable = subject !== undefined && !subject.archived;
  const [picked, setPick] = useState<string>("");
  // The pick in force, worked out at each render: what the user picked while it is still live, else the session's own subject when it can be planted,
  // else the first live subject. So a subject archived or deleted while the panel is open, or one added to an empty list, never leaves a blank select.
  const pick = live.some((x) => x.id === picked) ? picked : plantable ? (subject as Subject).id : (live[0]?.id ?? "");
  const range = splitRange(s);
  const [at, setAt] = useState<number>(() => splitMiddle(s) ?? s.startedAt);
  // Kept inside at each render: right after a split the first part is drawn once more with the old time, which is now its end, before the effect below runs.
  const cut = splitCut(s, at);
  // A session cut shorter by a split starts again from its own middle.
  useEffect(() => setAt(splitMiddle(s) ?? s.startedAt), [s.startedAt, s.endedAt]);
  const root = useRef<HTMLLIElement>(null);
  const head = `inbox-${s.id}`;
  const name = subject?.name ?? "Unsorted";

  // A new mode's first control takes focus; back to the main row, its button does.
  const was = useRef<Mode>("main");
  useLayoutEffect(() => {
    if (was.current === mode) return;
    const from = was.current;
    was.current = mode;
    const el = root.current;
    if (!el) return;
    if (mode === "main") el.querySelector<HTMLElement>(`[data-act="${from}"]`)?.focus();
    // A disabled button cannot take focus (a plant form with no subject to pick has only Cancel to offer).
    else el.querySelector<HTMLElement>(".inbox-more select, .inbox-more input, .inbox-more button:not(:disabled)")?.focus();
  }, [mode]);

  const act = async (action: "plant" | "reassign" | "split" | "discard", words: string, subjectId?: string | null, splitAt?: number | null): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError("");
    let out: Resolved | undefined;
    const ok = await attempt(async () => {
      out = await store.resolveInbox(s.id, action, subjectId, splitAt);
    }, setError);
    setBusy(false);
    if (ok && out) {
      // A part that stays (split keeps the first part's id, reassign keeps the session) shows its main row again.
      setMode("main");
      onResolved(out, words);
    }
  };

  const picker = (label: string) =>
    live.length === 0 ? (
      <p class="panel-note">Add a subject first.</p>
    ) : (
      <label class="form-row">
        <span>{label}</span>
        <select class="field" value={pick} onChange={(e) => setPick(e.currentTarget.value)}>
          {live.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </label>
    );
  const pickName = live.find((x) => x.id === pick)?.name ?? "";
  const cancel = (
    <button type="button" class="btn small" onClick={() => setMode("main")}>
      Cancel
    </button>
  );

  const preview = mode === "split" && cut !== undefined ? splitPreview(s, cut) : undefined;
  return (
    <li
      ref={root}
      class="inbox-item"
      aria-labelledby={head}
      onKeyDown={(e) => {
        // Escape backs out of a choice first; the panel closes on the next one.
        if (e.key !== "Escape" || mode === "main") return;
        e.preventDefault();
        e.stopPropagation();
        setMode("main");
        setError("");
      }}
    >
      <p class="inbox-head" id={head}>
        {subject ? <Dot color={subject.color} /> : <span class="dot ring" aria-hidden="true" />}
        <span class={subject ? "inbox-name" : "inbox-name unsorted"}>{name}</span>
        {subject?.archived && <span class="tag">Archived</span>}
        <span class="inbox-min">{minText(s.focusedS)}</span>
      </p>
      <p class="inbox-when">
        {inboxWhen(s, store.now())}
        {inboxAside(s) && (
          <span class="inbox-aside">
            {" \u00b7 "}
            {inboxAside(s)}
          </span>
        )}
      </p>

      {mode === "main" && (
        <div class="inbox-acts" role="group" aria-label={`${name}, ${minText(s.focusedS)}`}>
          <button
            type="button"
            ref={tint}
            class="btn small primary"
            data-act="plant"
            disabled={busy}
            onClick={() => (plantable ? void act("plant", `Planted ${minText(s.focusedS)} of ${name}.`) : setMode("plant"))}
          >
            Plant
          </button>
          <button type="button" class="btn small" data-act="reassign" disabled={busy} onClick={() => setMode("reassign")}>
            Reassign
          </button>
          <button type="button" class="btn small" data-act="split" disabled={busy || !range} onClick={() => setMode("split")}>
            Split
          </button>
          <button type="button" class="btn small quiet" data-act="discard" disabled={busy} onClick={() => setMode("discard")}>
            Discard
          </button>
        </div>
      )}

      {mode === "plant" && (
        <form
          class="inbox-more"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) void act("plant", `Planted ${minText(s.focusedS)} of ${pickName}.`, pick);
          }}
        >
          <p class="panel-note top">{subject?.archived ? `${subject.name} is archived. Plant it as:` : "Which subject was this?"}</p>
          {picker("Plant as")}
          <div class="form-actions">
            <button type="submit" class="btn small primary" disabled={busy || !pick}>
              Plant
            </button>
            {cancel}
          </div>
        </form>
      )}

      {mode === "reassign" && (
        <form
          class="inbox-more"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) void act("reassign", `Moved to ${pickName}.`, pick);
          }}
        >
          {picker("Subject")}
          <div class="form-actions">
            <button type="submit" class="btn small primary" disabled={busy || !pick || pick === s.subjectId}>
              Save
            </button>
            {cancel}
          </div>
        </form>
      )}

      {range && cut !== undefined && preview && (
        <form
          class="inbox-more"
          onSubmit={(e) => {
            e.preventDefault();
            void act("split", `Split at ${timeText(cut)}.`, null, cut);
          }}
        >
          <label class="form-row split-row" for={`${head}-at`}>
            <span>Split at</span>
            <output class="split-time" for={`${head}-at`}>
              {timeText(cut)}
            </output>
          </label>
          <input
            id={`${head}-at`}
            class="split-range"
            type="range"
            min={range.min}
            max={range.max}
            step={range.step}
            value={cut}
            aria-valuetext={`${timeText(cut)}. ${splitText(preview)}`}
            aria-describedby={`${head}-preview`}
            onInput={(e) => setAt(Number(e.currentTarget.value))}
          />
          <p class="split-ends" aria-hidden="true">
            <span>{timeText(s.startedAt)}</span>
            <span>{timeText(s.endedAt)}</span>
          </p>
          <p class="split-preview" id={`${head}-preview`}>
            {splitText(preview)}
          </p>
          <p class="panel-note">A part under 10 focused minutes is discarded.</p>
          <div class="form-actions">
            <button type="submit" class="btn small primary" disabled={busy}>
              Split
            </button>
            {cancel}
          </div>
        </form>
      )}

      {mode === "discard" && (
        <div class="inbox-more">
          <p class="panel-note top">Discard this session? It will not grow the tree.</p>
          <div class="form-actions">
            <button type="button" class="btn small strong" disabled={busy} onClick={() => void act("discard", "Discarded.")}>
              Discard
            </button>
            {cancel}
          </div>
        </div>
      )}

      {error && (
        <p class="panel-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
