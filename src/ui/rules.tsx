// P5's rules (spec 2.7 "How P5 detects", 2.11 Rules): the Rules panel (the allowlist and the blocklist, "Try a title", and the tracker's settings) and a
// subject's keyword rules, shown in its Subject panel. Every rule lives in the store; this module keeps none. "Try a title" runs the pure classify on
// what the user types, on this screen only: the text is never stored, logged or sent anywhere.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { inRuleOrder, type MatchOn, type RuleKind } from "../state/classify";
import { IDLE_KEY, idleLimitFrom, LOCKIN_KEY, switchOn, TRACKER_KEY } from "../state/engine-rules";
import type { Desktop, Garden, Rule, Subject, Titles } from "../state/store";
import { store } from "../state/store";
import { attempt, Card, Icon, InlineInput, SetRow, Switch, useEscape } from "./bits";
import { BlockStatus, onTitlesRowAsked, rulesChanged, takeTitlesWish } from "./blocking";
import { type Blocking, blockingOf, blockingStatus } from "./blocking-rules";
import { altWord, appsPicked, titlesRowShown } from "./mac-rules";
import { onMac, useDesktop } from "./settings-desktop";
import {
  dropIndex,
  dropRule,
  FLAG_TEXT,
  flagOf,
  flagText,
  idleField,
  idleText,
  keywordPattern,
  keywordText,
  knownText,
  MATCH_TEXT,
  parseIdle,
  patternWords,
  rulesOf,
  type Span,
  stepIdle,
  stepRule,
  titleCaveat,
  tryText,
} from "./shell-rules";
import { TitlesRow } from "./titles";
import { AlsoNote, AppField, type AppTry, AppVerdict, checkWords, TryApp, TryAsApp, type UnknownWord, UnknownNote, useApps } from "./apps";
import { appMeant, lastWord, putWord } from "./app-rules";

/** The live rules, read again whenever the garden changes (a rule restored from the trash shows at once) and after each change made here. */
function useRules(garden: Garden): { rules: Rule[] | undefined; failed: string; reload(): Promise<void> } {
  const [rules, setRules] = useState<Rule[] | undefined>(undefined);
  const [failed, setFailed] = useState("");
  const alive = useRef(true);
  const reload = useCallback(async () => {
    try {
      const next = await store.listRules();
      if (alive.current) {
        setRules(next);
        setFailed("");
      }
      // The composer says what the blocklist cannot do (blocking.tsx): it takes the rules as they now are.
      rulesChanged(next);
    } catch (e) {
      if (alive.current) setFailed(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    void reload();
  }, [garden, reload]);
  return { rules, failed, reload };
}

export function RulesPanel({ garden, onClose }: { garden: Garden; onClose(): void }) {
  const { rules, failed, reload } = useRules(garden);
  const { desktop, failed: noDesktop } = useDesktop();
  // On a Mac the Blocklist's status waits for the desktop, which says whether single apps may have been picked, so that it never first promises too much.
  const mac = desktop?.mac ?? onMac();
  const known = !mac || desktop !== undefined || noDesktop !== "";
  const status = rules && known ? blockingStatus({ ...blockingOf(garden), picked: mac && appsPicked(desktop?.titlesList), rules }) : undefined;
  // The "Window titles" row, pointed at from the composer's line or the Blocklist's status (blocking.tsx): brought into sight, and its first button
  // (Open System Settings) given focus, the row lit until focus leaves it. Asked for as the panel opens, or while it is open.
  const [pointed, setPointed] = useState(false);
  const point = useCallback(() => {
    const row = document.querySelector<HTMLElement>(".rules-panel .titles-row");
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    const button = row.querySelector<HTMLElement>("button");
    if (!button) return;
    setPointed(true);
    button.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    // After the card has taken focus for itself (its effect runs before this one).
    if (takeTitlesWish()) point();
    return onTitlesRowAsked(() => {
      takeTitlesWish();
      point();
    });
  }, [point]);
  return (
    <Card label="Rules" class="rules-panel" rail="rules" ownKeys onClose={onClose} title={<h2 class="panel-title">Rules</h2>}>
      <Tracking garden={garden} desktop={desktop} pointed={pointed} onUnpoint={() => setPointed(false)} />
      <TryTitle rules={rules ?? []} subjects={garden.subjects} titles={garden.tracker.titles} />
      {rules && <RuleList kind="allow" rules={rules} reload={reload} />}
      {rules && <RuleList kind="block" rules={rules} reload={reload} status={status} onTitles={point} />}
      <p class="panel-note rules-foot">Keyword rules that sort study to a subject are in each subject's panel.</p>
      {failed && (
        <p class="panel-error" role="alert">
          {failed}
        </p>
      )}
    </Card>
  );
}

// ---- the tracker's settings ----

function Tracking({
  garden,
  desktop,
  pointed,
  onUnpoint,
}: {
  garden: Garden;
  /** Says whether this is a Mac (P8), which has a row for its window titles' permission. */
  desktop: Desktop | undefined;
  /** The "Window titles" row has just been pointed at. */
  pointed: boolean;
  onUnpoint(): void;
}) {
  const [error, setError] = useState("");
  const tracking = garden.tracker.on;
  const lockin = switchOn(garden.settings, LOCKIN_KEY);
  const set = async (key: string, value: string): Promise<void> => {
    setError("");
    await attempt(() => store.setSetting(key, value), setError);
    // The garden carries these settings (and tracker.on as garden.tracker): read it again so they show.
    store.notify();
  };
  // The tracker may still be finding its first window (seconds after launch): read the garden now and then until it has one.
  const waiting = tracking && !garden.tracker.available;
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => store.notify(), 5000);
    return () => clearInterval(id);
  }, [waiting]);
  return (
    <section class="panel-block first" aria-labelledby="rules-track">
      <h3 id="rules-track">Detection</h3>
      <SetRow
        label="Tracking"
        labelId="rules-tracker-label"
        noteId="rules-tracker-note"
        note={
          !tracking
            ? "Off. Nothing is read, and sessions you start count by the clock."
            : waiting
              ? "Not available on this computer."
              : "Reads the app in front every 5 seconds. Window titles are never saved."
        }
      >
        <Switch
          id="rules-tracker"
          on={tracking}
          labelledBy="rules-tracker-label"
          describedBy="rules-tracker-note"
          onToggle={() => void set(TRACKER_KEY, tracking ? "0" : "1")}
        />
      </SetRow>
      {titlesRowShown(desktop?.mac, garden.tracker.titles) && <TitlesRow titles={garden.tracker.titles} list={desktop?.titlesList} open={garden.openSession} pointed={pointed} onLeave={onUnpoint} />}
      <IdleRow seconds={idleLimitFrom(garden.settings)} onSave={(s) => set(IDLE_KEY, String(s))} />
      <SetRow
        label="Lock-in during sessions you start"
        labelId="rules-lockin-label"
        noteId="rules-lockin-note"
        note={'A blocked app brings up "Your tree is waiting" over it.'}
      >
        <Switch
          id="rules-lockin"
          on={lockin}
          labelledBy="rules-lockin-label"
          describedBy="rules-lockin-note"
          onToggle={() => void set(LOCKIN_KEY, lockin ? "0" : "1")}
        />
      </SetRow>
      <SetRow label="Minimum session" note="Shorter ones are not counted.">
        <span class="set-value">10 minutes</span>
      </SetRow>
      {error && (
        <p class="panel-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Idle after: m:ss typed, or - and + by 30 s. 30 s to 30 min. As the goal rows, what was sent shows while it is on its way. */
function IdleRow({ seconds, onSave }: { seconds: number; onSave(seconds: number): Promise<void> }) {
  const [shown, setShown] = useState(seconds);
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState("");
  const pending = useRef(0);
  useEffect(() => {
    if (pending.current === 0) setShown(seconds);
  }, [seconds]);
  const save = async (s: number): Promise<void> => {
    setError("");
    setShown(s);
    pending.current++;
    await onSave(s);
    pending.current--;
  };
  const step = (delta: -1 | 1): void => {
    const next = stepIdle(shown, delta);
    if (next !== undefined) void save(next);
  };
  const commit = (): void => {
    if (typed === null) return;
    const read = parseIdle(typed);
    if ("error" in read) {
      setError(read.error);
      return;
    }
    setTyped(null);
    if (read.seconds !== shown) void save(read.seconds);
  };
  return (
    <SetRow
      class="idle-row"
      label="Idle after"
      labelFor="rules-idle"
      noteId="rules-idle-hint"
      note="No keys or mouse for this long pauses focus. 30 s to 30 min."
    >
      <div class="stepper">
        <button type="button" class="step" aria-label="30 seconds less" aria-disabled={stepIdle(shown, -1) === undefined} onClick={() => step(-1)}>
          <span aria-hidden="true">-</span>
        </button>
        <input
          id="rules-idle"
          class="goal-in"
          type="text"
          autoComplete="off"
          spellcheck={false}
          maxLength={10}
          value={typed ?? idleField(shown)}
          aria-invalid={error !== ""}
          aria-describedby={error ? "rules-idle-err rules-idle-hint" : "rules-idle-hint"}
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
              e.preventDefault();
              e.stopPropagation();
              setTyped(null);
              setError("");
            }
          }}
          onBlur={commit}
        />
        <button type="button" class="step" aria-label="30 seconds more" aria-disabled={stepIdle(shown, 1) === undefined} onClick={() => step(1)}>
          <span aria-hidden="true">+</span>
        </button>
      </div>
      <span class="set-aside" aria-hidden="true">
        {idleText(shown)}
      </span>
      {error && (
        <p class="goal-error idle-error" id="rules-idle-err" role="alert">
          {error}
        </p>
      )}
    </SetRow>
  );
}

// ---- Try a title ----

/** Classes typed text with the rules as they stand, and says so where no title can be read for them just now. The text stays in this component's state and goes nowhere else. */
function TryTitle({ rules, subjects, titles }: { rules: Rule[]; subjects: Subject[]; titles: Titles }) {
  const [text, setText] = useState("");
  const [as, setAs] = useState<MatchOn>("title");
  const [app, setApp] = useState<AppTry>({ text: "" });
  const [manual, setManual] = useState(true);
  const apps = useApps(as === "app" || text.trim() !== "");
  const tried = tryText(text, "title", rules, subjects, manual);
  const caveat = titleCaveat(tried, titles);
  /** An app's name typed as a title matches no title: it is offered as the app. */
  const meant = as === "title" && tried?.state === "neutral" ? appMeant(apps ?? [], text) : undefined;
  // The verdict comes into the panel's sight with what it is about: under its edge, typing would seem to do nothing.
  const block = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if ((as === "app" ? app.text : text) !== "") block.current?.querySelector(".try-out")?.scrollIntoView({ block: "nearest" });
  }, [as, app, apps, text]);
  return (
    <section class="panel-block" aria-labelledby="rules-try" ref={block}>
      <h3 id="rules-try">Try a title</h3>
      <div class="try-row">
        {as === "app" ? (
          <TryApp value={app} apps={apps} onValue={setApp} />
        ) : (
          <input
            type="text"
            class="field"
            value={text}
            placeholder="A window title"
            aria-label="A window title to try"
            aria-describedby="rules-try-note"
            maxLength={300}
            autoComplete="off"
            spellcheck={false}
            onInput={(e) => setText(e.currentTarget.value)}
          />
        )}
        <select class="field" aria-label="Try it as" value={as} onChange={(e) => setAs(e.currentTarget.value === "app" ? "app" : "title")}>
          <option value="title">Title</option>
          <option value="app">App</option>
        </select>
      </div>
      <label class="check">
        <input type="checkbox" checked={manual} onChange={(e) => setManual(e.currentTarget.checked)} />
        <span>In a session you start</span>
      </label>
      {as === "app" ? (
        <AppVerdict value={app} apps={apps} rules={rules} subjects={subjects} manual={manual} titles={titles} onValue={setApp} />
      ) : (
        <div class={tried ? `try-out try-${tried.state}` : "try-out"}>
          <p role="status">
            {tried ? (
              <>
                <b class="try-verdict">{tried.verdict}.</b> {tried.detail}
                {caveat && <span class="try-more">{caveat}</span>}
              </>
            ) : (
              "Type a title to see how it would count."
            )}
          </p>
          {meant && (
            <TryAsApp
              app={meant}
              onPick={() => {
                setApp({ text: meant.name, picked: meant });
                setAs("app");
              }}
            />
          )}
        </div>
      )}
      <p class="panel-note" id="rules-try-note">
        What you type here stays on this screen. It is never saved.
      </p>
    </section>
  );
}

// ---- the allowlist and the blocklist ----

const LIST_TEXT: Record<"allow" | "block", { title: string; lede: string; add: string; empty: string }> = {
  allow: { title: "Allowlist", lede: "These count as study.", add: "Add to allowlist", empty: "No allowlist rules." },
  block: { title: "Blocklist", lede: "These count as distracted, and bring up lock-in.", add: "Add to blocklist", empty: "No blocklist rules." },
};

function RuleList({
  kind,
  rules,
  reload,
  status,
  onTitles,
}: {
  kind: "allow" | "block";
  rules: Rule[];
  reload(): Promise<void>;
  /** The Blocklist only: whether blocking works as things stand, and the way to the "Window titles" row. */
  status?: Blocking;
  onTitles?(): void;
}) {
  const mine = rulesOf(rules, kind);
  const words = LIST_TEXT[kind];
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [said, setSaid] = useState("");
  const [focusId, setFocusId] = useState<{ id: string; on: string } | null>(null);
  const [drag, setDrag] = useState<{ id: string; index: number } | null>(null);
  const press = useRef<{ id: string; pointer: number; y: number; active: boolean; index: number; grip: HTMLElement } | null>(null);
  const list = useRef<HTMLUListElement>(null);

  // Focus follows a rule that moved or was edited, once it is drawn in its new place.
  useLayoutEffect(() => {
    if (!focusId) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-rule="${CSS.escape(focusId.id)}"]`);
    const target = row?.querySelector<HTMLElement>(focusId.on) ?? row?.querySelector<HTMLElement>("input, button");
    if (target) {
      target.focus();
      setFocusId(null);
    }
  }, [rules, focusId]);

  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setError("");
    const ok = await attempt(fn, setError);
    await reload();
    return ok;
  };
  const move = async (r: Rule, delta: -1 | 1, on: string): Promise<void> => {
    const ids = stepRule(rules, r.id, delta);
    if (!ids) return;
    if (await run(() => store.reorderRules(ids))) {
      setFocusId({ id: r.id, on });
      const at = rulesOf(rules, kind).findIndex((x) => x.id === r.id) + delta;
      setSaid(`${r.label} moved to ${at + 1} of ${mine.length}.`);
    }
  };

  // ---- drag by the grip ----
  const spans = (id: string): Span[] =>
    [...(list.current?.querySelectorAll<HTMLElement>("li[data-rule]") ?? [])]
      .filter((li) => li.dataset.rule !== id)
      .map((li) => {
        const box = li.getBoundingClientRect();
        return { id: li.dataset.rule ?? "", top: box.top, bottom: box.bottom };
      });
  const onGripDown = (r: Rule, e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    const grip = e.currentTarget as HTMLElement;
    grip.setPointerCapture(e.pointerId);
    press.current = { id: r.id, pointer: e.pointerId, y: e.clientY, active: false, index: mine.findIndex((x) => x.id === r.id), grip };
  };
  const onGripMove = (e: PointerEvent): void => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointer) return;
    if (!p.active && Math.abs(e.clientY - p.y) < 4) return;
    p.active = true;
    p.index = dropIndex(spans(p.id), e.clientY);
    setDrag({ id: p.id, index: p.index });
  };
  const onGripUp = (e: PointerEvent): void => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointer) return;
    press.current = null;
    setDrag(null);
    if (!p.active) return;
    const ids = dropRule(rules, p.id, p.index);
    if (ids) void run(() => store.reorderRules(ids));
  };
  // Escape during a drag cancels the drag, as the sidebar's does, and nothing under it closes.
  useEscape(drag !== null, () => {
    const p = press.current;
    press.current = null;
    setDrag(null);
    if (p && p.grip.hasPointerCapture(p.pointer)) p.grip.releasePointerCapture(p.pointer);
  });
  /** Where the drop mark shows: before this row, or after the last. */
  const others = drag ? mine.filter((r) => r.id !== drag.id) : [];
  const markBefore = drag && drag.index < others.length ? others[drag.index].id : null;
  const markAfter = drag && drag.index >= others.length && others.length > 0 ? others[others.length - 1].id : null;

  return (
    <section class="panel-block" aria-labelledby={`rules-${kind}`}>
      <h3 id={`rules-${kind}`}>{words.title}</h3>
      <p class="panel-note top" id={`rules-${kind}-lede`}>
        {words.lede} Drag, or press {altWord(onMac())} with Up or Down, to change the order.
      </p>
      {status && <BlockStatus status={status} onTitles={() => onTitles?.()} />}
      {mine.length === 0 && editing !== "new" && <p class="panel-note">{words.empty}</p>}
      <ul class="rule-list" ref={list} aria-labelledby={`rules-${kind}`} aria-describedby={`rules-${kind}-lede`}>
        {mine.map((r) =>
          editing === r.id ? (
            <li key={r.id} class="rule editing" data-rule={r.id}>
              <RuleForm
                kind={kind}
                rule={r}
                onCancel={() => {
                  setEditing(null);
                  setFocusId({ id: r.id, on: ".rule-edit" });
                }}
                onSaved={async () => {
                  setEditing(null);
                  await reload();
                  setFocusId({ id: r.id, on: ".rule-edit" });
                }}
              />
            </li>
          ) : (
            <li
              key={r.id}
              data-rule={r.id}
              class={[
                "rule",
                r.enabled ? "" : "off",
                drag?.id === r.id ? "lifted" : "",
                markBefore === r.id ? "mark-before" : "",
                markAfter === r.id ? "mark-after" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onKeyDown={(e) => {
                if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                e.preventDefault();
                const on = e.target instanceof HTMLElement && e.target.matches(".rule-edit") ? ".rule-edit" : e.target instanceof HTMLElement && e.target.matches(".rule-del") ? ".rule-del" : ".rule-on";
                void move(r, e.key === "ArrowUp" ? -1 : 1, on);
              }}
            >
              <span
                class="rule-grip"
                aria-hidden="true"
                title="Drag to change the order"
                onPointerDown={(e) => onGripDown(r, e)}
                onPointerMove={onGripMove}
                onPointerUp={onGripUp}
                onPointerCancel={onGripUp}
              >
                <Icon name="grip" />
              </span>
              <input
                type="checkbox"
                class="rule-on"
                id={`rule-on-${r.id}`}
                checked={r.enabled}
                aria-describedby={`rule-what-${r.id}`}
                onChange={(e) => {
                  const enabled = e.currentTarget.checked;
                  void run(() => store.updateRule(r.id, { enabled })).then((ok) => ok && setSaid(`${r.label} ${enabled ? "on" : "off"}.`));
                }}
              />
              <label class="rule-label" for={`rule-on-${r.id}`} title={r.label}>
                {r.label}
              </label>
              <span class="tag">{MATCH_TEXT[r.matchOn]}</span>
              <button type="button" class="btn small quiet rule-edit" aria-label={`Edit ${r.label}`} onClick={() => setEditing(r.id)}>
                Edit
              </button>
              <button
                type="button"
                class="icon-btn rule-del"
                aria-label={`Delete ${r.label}`}
                title="Delete"
                onClick={() =>
                  void run(() => store.deleteRule(r.id)).then((ok) => {
                    if (!ok) return;
                    setSaid(`${r.label} deleted. You can restore it from Settings.`);
                    // Focus goes to the next rule, or the previous one, or the add button.
                    const at = mine.findIndex((x) => x.id === r.id);
                    const next = mine[at + 1] ?? mine[at - 1];
                    if (next) setFocusId({ id: next.id, on: ".rule-on" });
                    else list.current?.parentElement?.querySelector<HTMLElement>(".rule-add")?.focus();
                  })
                }
              >
                <Icon name="close" />
              </button>
              <p class="rule-what" id={`rule-what-${r.id}`}>
                <span class="unseen">{MATCH_TEXT[r.matchOn]} matches </span>
                {patternWords(r.pattern).map((w, i) => (
                  <span key={i} class="chip">
                    {w}
                    {i < patternWords(r.pattern).length - 1 && <span class="unseen"> or </span>}
                  </span>
                ))}
                {flagText(r) && (
                  <span class="rule-flag">
                    <span class="unseen">. </span>
                    {flagText(r)}
                  </span>
                )}
              </p>
            </li>
          ),
        )}
      </ul>
      {editing === "new" ? (
        <RuleForm
          kind={kind}
          onCancel={() => {
            setEditing(null);
            requestAnimationFrame(() => list.current?.parentElement?.querySelector<HTMLElement>(".rule-add")?.focus());
          }}
          onSaved={async (made) => {
            setEditing(null);
            await reload();
            if (made) setFocusId({ id: made.id, on: ".rule-on" });
            setSaid(`${made?.label ?? "Rule"} added.`);
          }}
        />
      ) : (
        <button type="button" class="row-main add rule-add" onClick={() => setEditing("new")}>
          <Icon name="plus" />
          <span class="row-label">{words.add}</span>
        </button>
      )}
      {error && (
        <p class="panel-error" role="alert">
          {error}
        </p>
      )}
      <p class="unseen" aria-live="polite">
        {said}
      </p>
    </section>
  );
}

/** Adds a rule of `kind`, or edits `rule`: its name, what it matches, the pattern and its flag. Enter saves, Escape cancels. */
function RuleForm(p: { kind: "allow" | "block"; rule?: Rule; onCancel(): void; onSaved(made: Rule | undefined): Promise<void> }) {
  const [label, setLabel] = useState(p.rule?.label ?? "");
  const [matchOn, setMatchOn] = useState<MatchOn>(p.rule?.matchOn ?? "title");
  const [pattern, setPattern] = useState(p.rule?.pattern ?? "");
  const flag = flagOf(p.kind);
  const [flagged, setFlagged] = useState(p.rule ? p.rule.flag !== null : false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const apps = useApps(matchOn === "app");
  /** The app last picked, so its name follows a change of mind while the user has not named the rule. */
  const [picked, setPicked] = useState<{ name: string; key: string } | undefined>(undefined);
  /** A word no app here matches, which held the save back; the words as they stood then. */
  const [unknown, setUnknown] = useState<(UnknownWord & { pattern: string }) | undefined>(undefined);
  /** Whether the words stand as chosen, not half typed: the picker then lists every app. */
  const [chosen, setChosen] = useState(pattern !== "");
  const words = (next: string, whole = false): void => {
    setPattern(next);
    setChosen(whole);
    setUnknown(undefined);
    setError("");
  };
  const first = useRef<HTMLInputElement>(null);
  const id = p.rule ? `rf-${p.rule.id}` : `rf-new-${p.kind}`;
  useLayoutEffect(() => first.current?.focus(), []);
  const save = async (): Promise<void> => {
    if (busy) return;
    // A pattern of only bars and spaces would never match anything.
    if (pattern.trim() !== "" && patternWords(pattern).length === 0) {
      setError("Type at least one word.");
      return;
    }
    let settled = pattern;
    if (matchOn === "app") {
      const had = p.rule?.matchOn === "app" ? patternWords(p.rule.pattern) : [];
      const checked = checkWords(pattern, apps, had, unknown?.pattern);
      settled = checked.pattern;
      setPattern(settled);
      setError("");
      setUnknown(checked.unknown && { ...checked.unknown, pattern: settled });
      if (checked.unknown) return;
    }
    setBusy(true);
    setError("");
    let made: Rule | undefined;
    const ok = await attempt(async () => {
      const f = flagged ? flag : null;
      made = p.rule
        ? await store.updateRule(p.rule.id, { label, matchOn, pattern: settled, flag: f })
        : await store.createRule({ kind: p.kind as RuleKind, matchOn, pattern: settled, label, flag: f });
    }, setError);
    setBusy(false);
    if (ok) await p.onSaved(made);
  };
  return (
    <form
      class="rule-form"
      aria-label={p.rule ? `Edit ${p.rule.label}` : LIST_TEXT[p.kind].add}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        p.onCancel();
      }}
    >
      <label class="form-row" for={`${id}-label`}>
        <span>Name</span>
        <input
          ref={first}
          id={`${id}-label`}
          class="field"
          type="text"
          value={label}
          placeholder="YouTube"
          maxLength={80}
          autoComplete="off"
          spellcheck={false}
          onInput={(e) => setLabel(e.currentTarget.value)}
        />
      </label>
      <label class="form-row" for={`${id}-match`}>
        <span>Matches</span>
        <select id={`${id}-match`} class="field" value={matchOn}
          onChange={(e) => {
            setMatchOn(e.currentTarget.value === "app" ? "app" : "title");
            setUnknown(undefined);
          }}
        >
          <option value="title">Window title</option>
          <option value="app">App name</option>
        </select>
      </label>
      {matchOn === "app" ? (
        <div class="form-row">
          <label for={`${id}-pattern`}>Words</label>
          <AppField
            id={`${id}-pattern`}
            value={pattern}
            query={chosen ? "" : lastWord(pattern)}
            apps={apps}
            placeholder="Choose or type an app"
            describedBy={`${id}-hint`}
            maxLength={80}
            none="No app here by that name."
            onText={(next) => words(next)}
            onPick={(app) => {
              // In place of what is half typed, or of the last pick, which was a change of mind. Words the rule had stay, and it goes after them.
              const over = !chosen || lastWord(pattern) === picked?.key;
              const next = putWord(over ? pattern : `${pattern}|`, app.key);
              if (next === undefined) {
                setError("There is no room for another app. Add a rule of its own for it.");
                return;
              }
              words(next, true);
              if (label.trim() === "" || label === picked?.name) {
                setLabel(app.name);
              }
              setPicked(app);
            }}
          />
        </div>
      ) : (
        <label class="form-row" for={`${id}-pattern`}>
          <span>Words</span>
          <input
            id={`${id}-pattern`}
            class="field"
            type="text"
            value={pattern}
            placeholder="- YouTube"
            maxLength={80}
            autoComplete="off"
            spellcheck={false}
            aria-describedby={`${id}-hint`}
            onInput={(e) => words(e.currentTarget.value)}
          />
        </label>
      )}
      {matchOn === "app" && <AlsoNote pattern={pattern} apps={apps} />}
      {unknown && <UnknownNote unknown={unknown} pattern={pattern} onPattern={(next) => words(next, true)} />}
      <p class="panel-note form-hint" id={`${id}-hint`}>
        {matchOn === "app"
          ? "Matches any part of the app's own name, in any case. Put | between two to match either."
          : "Matches any part of the title, in any case. Put | between words to match any of them."}
      </p>
      {flag && (
        <label class="check">
          <input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.currentTarget.checked)} />
          <span>{FLAG_TEXT[flag]}</span>
        </label>
      )}
      <div class="form-actions">
        <button type="submit" class="btn small primary" disabled={busy}>
          Save
        </button>
        <button type="button" class="btn small" onClick={p.onCancel}>
          Cancel
        </button>
      </div>
      {error && (
        <p class="panel-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

// ---- a subject's keyword rules (Subject panel) ----

/** A subject's map rules: titles with any of their words count for it (and sort an auto session to it). Add, edit, turn off, delete. */
export function KeywordRules({ garden, subject }: { garden: Garden; subject: Subject }) {
  const { rules, reload } = useRules(garden);
  const mine = rules ? inRuleOrder(rules).filter((r) => r.kind === "map" && r.subjectId === subject.id) : [];
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [said, setSaid] = useState("");
  const [note, setNote] = useState("");
  const block = useRef<HTMLElement>(null);
  // Focus follows a rule that was edited, and goes to the one beside a deleted rule (or the field to add one), once the list is drawn without what held it.
  const [focusOn, setFocusOn] = useState<{ gone?: string; to: string[] } | null>(null);
  useLayoutEffect(() => {
    if (!focusOn || mine.some((r) => r.id === focusOn.gone)) return;
    setFocusOn(null);
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const target = [...focusOn.to, ".kw-add input"].map((to) => block.current?.querySelector<HTMLElement>(to)).find((el) => el);
    target?.focus();
  }, [rules, editing, focusOn]);
  const rowOf = (id: string, on: string): string => `[data-kw="${CSS.escape(id)}"] ${on}`;
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setError("");
    setNote("");
    const ok = await attempt(fn, setError);
    await reload();
    return ok;
  };
  const doneEditing = (id: string): void => {
    setEditing(null);
    setFocusOn({ to: [rowOf(id, ".kw-edit")] });
  };
  const remove = async (id: string): Promise<void> => {
    const ids = mine.map((r) => r.id);
    const at = ids.indexOf(id);
    if (!(await run(() => store.deleteRule(id)))) return;
    setSaid("Deleted. You can restore it from Settings.");
    setFocusOn({ gone: id, to: [...ids.slice(at + 1), ...ids.slice(0, at).reverse()].map((x) => rowOf(x, ".kw-on")) });
  };
  const add = async (): Promise<void> => {
    // Words this subject's rules already have are not added again; with none new, nothing is made.
    const pattern = keywordPattern(text, mine.flatMap((r) => patternWords(r.pattern)));
    if (pattern === "") {
      // What was typed stays, to change or clear.
      if (keywordPattern(text) !== "") setNote(knownText(text, mine));
      return;
    }
    if (await run(() => store.createRule({ kind: "map", matchOn: "title", pattern, label: subject.name, subjectId: subject.id }))) {
      setText("");
      setSaid(`Added ${patternWords(pattern).join(", ")}.`);
    }
  };
  const head = `kw-${subject.id}`;
  return (
    <section class="panel-block" aria-labelledby={head} ref={block}>
      <h3 id={head}>Keyword rules</h3>
      <p class="panel-note top">Titles with any of these words count for this subject.</p>
      {subject.archived && mine.length > 0 && <p class="panel-note">Resting while the subject is archived.</p>}
      <ul class="kw-list">
        {mine.map((r) =>
          editing === r.id ? (
            <li key={r.id} class="kw editing">
              <InlineInput
                label={`Words for this rule, separated by commas`}
                initial={keywordText(r.pattern)}
                onSave={async (value) => {
                  const pattern = keywordPattern(value);
                  if (pattern === "") throw new Error("Type at least one word.");
                  await store.updateRule(r.id, { pattern });
                  doneEditing(r.id);
                  await reload();
                }}
                onCancel={() => doneEditing(r.id)}
              />
            </li>
          ) : (
            <li key={r.id} data-kw={r.id} class={r.enabled ? "kw" : "kw off"}>
              <input
                type="checkbox"
                class="kw-on"
                checked={r.enabled}
                aria-label={`Use ${patternWords(r.pattern).join(", ")}`}
                onChange={(e) => {
                  const enabled = e.currentTarget.checked;
                  void run(() => store.updateRule(r.id, { enabled }));
                }}
              />
              <span class="chips">
                {patternWords(r.pattern).map((w, i) => (
                  <span key={i} class="chip">
                    {w}
                  </span>
                ))}
                {r.matchOn === "app" && <span class="tag">App</span>}
              </span>
              <button type="button" class="btn small quiet kw-edit" aria-label={`Edit ${patternWords(r.pattern).join(", ")}`} onClick={() => setEditing(r.id)}>
                Edit
              </button>
              <button
                type="button"
                class="icon-btn"
                aria-label={`Delete ${patternWords(r.pattern).join(", ")}`}
                title="Delete"
                onClick={() => void remove(r.id)}
              >
                <Icon name="close" />
              </button>
            </li>
          ),
        )}
      </ul>
      <form
        class="kw-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          type="text"
          class="field"
          value={text}
          placeholder="Words, separated by commas"
          aria-label={`New keywords for ${subject.name}, separated by commas`}
          maxLength={80}
          autoComplete="off"
          spellcheck={false}
          onInput={(e) => {
            setText(e.currentTarget.value);
            setError("");
            setNote("");
          }}
        />
        <button type="submit" class="btn small" disabled={keywordPattern(text) === ""}>
          Add
        </button>
      </form>
      {note && (
        <p class="panel-note" role="status">
          {note}
        </p>
      )}
      {error && (
        <p class="panel-error" role="alert">
          {error}
        </p>
      )}
      <p class="unseen" aria-live="polite">
        {said}
      </p>
    </section>
  );
}
