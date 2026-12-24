// The picker of the apps on this computer, in the Rules panel: in "Try a title", and where the words of a rule on apps are typed. It is a text field with a
// list under it (the composer's pattern): type to narrow, small slips forgiven, arrows, Enter, Escape or the pointer. What is typed counts as well, for an app
// that is not on the list. The list lies over the panel and past its edges, so the panel never cuts it off.
// The apps are read when a field for one shows, held only while one does, and never stored or sent.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import browsersFile from "../../assets/browsers.json";
import type { App, Rule, Subject, Titles } from "../state/store";
import { store } from "../state/store";
import { alsoMatched, alsoText, findApps, settleWords, swapWord, tryApp } from "./app-rules";
import { Icon } from "./bits";
import "./apps.css";
import { pointerMoved } from "./composer";

// ---- the list ----

let held: App[] | undefined;
let holders = 0;
let asking: Promise<void> | undefined;
const waiting = new Set<(apps: App[]) => void>();

/** The apps on this computer while `on`; undefined until they are read. Each field that shows has them read again, and the last list stands meanwhile. */
export function useApps(on: boolean): App[] | undefined {
  const [apps, setApps] = useState<App[] | undefined>(held);
  useEffect(() => {
    if (!on) return;
    holders++;
    waiting.add(setApps);
    setApps(held);
    asking ??= store
      .listApps()
      .catch((e: unknown): App[] => {
        console.error("Tilth: the apps on this computer could not be read.", e);
        return held ?? [];
      })
      .then((list) => {
        asking = undefined;
        if (holders > 0) held = list;
        for (const show of waiting) show(list);
      });
    return () => {
      waiting.delete(setApps);
      if (--holders === 0) held = undefined;
    };
  }, [on]);
  return on ? apps : undefined;
}

// ---- the field ----

export interface AppFieldProps {
  id: string;
  value: string;
  /** What narrows the list: the word being typed, or "" for all of them (an app already chosen). */
  query: string;
  apps: App[] | undefined;
  onText(value: string): void;
  onPick(app: App): void;
  /** The field's name, unless a <label for> gives it. */
  label?: string;
  placeholder: string;
  describedBy: string;
  maxLength: number;
  /** Said in the list's place when no app matches what is typed. */
  none?: string;
}

/** The list's greatest height, and the room under the field that is enough to keep it there. */
const TALL = 264;
const ENOUGH = 170;
const GAP = 4;

export function AppField(p: AppFieldProps) {
  const [open, setOpen] = useState(false);
  /** The row the keyboard is on; -1 for none, so Enter in an empty field picks nothing. */
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  /** Opened by its arrow: all of them, whatever is typed. */
  const [all, setAll] = useState(false);
  const query = all ? "" : p.query;
  const found = p.apps ? findApps(p.apps, query) : [];
  const listed = open && found.length > 0;
  /** What stands in the list's place: while it is read, and when the system gave none. */
  const note = !open || found.length > 0 ? "" : p.apps === undefined ? "Looking for your apps." : p.apps.length === 0 ? (query === "" ? "No apps were found here. Type a name." : "") : (p.none ?? "");
  const shown = listed || note !== "";
  const at = Math.min(active, found.length - 1);

  // Placed against the window, not the panel, and again when either moves. A field scrolled out of the panel's sight takes its list with it.
  useLayoutEffect(() => {
    if (!shown) return;
    const place = (): void => {
      const field = box.current?.getBoundingClientRect();
      const el = pop.current;
      if (!field || !el) return;
      const panel = box.current?.closest(".panel")?.getBoundingClientRect();
      if (panel && (field.bottom < panel.top + 40 || field.top > panel.bottom - 8)) {
        setOpen(false);
        return;
      }
      const under = innerHeight - field.bottom - GAP - 8;
      const over = field.top - GAP - 8;
      const up = under < ENOUGH && over > under;
      el.classList.toggle("up", up);
      el.style.setProperty("--x", `${field.left}px`);
      el.style.setProperty("--w", `${field.width}px`);
      el.style.setProperty("--y", `${up ? innerHeight - field.top + GAP : field.bottom + GAP}px`);
      el.style.setProperty("--h", `${Math.max(80, Math.min(TALL, up ? over : under))}px`);
    };
    place();
    const onScroll = (e: Event): void => {
      if (!(e.target instanceof Node && pop.current?.contains(e.target))) place();
    };
    addEventListener("resize", place);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      removeEventListener("resize", place);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [shown]);

  // The row the keyboard is on stays in the list's sight. Scrolled here, not with scrollIntoView, which would move the panel too.
  useLayoutEffect(() => {
    const ul = list.current;
    if (!ul || !listed) return;
    const row = at < 0 ? undefined : (ul.children[at] as HTMLElement | undefined);
    if (!row) ul.scrollTop = 0;
    else if (row.offsetTop < ul.scrollTop + 6) ul.scrollTop = row.offsetTop - 6;
    else if (row.offsetTop + row.offsetHeight > ul.scrollTop + ul.clientHeight - 6) ul.scrollTop = row.offsetTop + row.offsetHeight - ul.clientHeight + 6;
  }, [at, listed, query]);

  const show = (row: number, whole = false): void => {
    setOpen(true);
    setAll(whole);
    setActive(row);
  };
  const pick = (app: App): void => {
    setOpen(false);
    p.onPick(app);
    input.current?.focus();
  };

  return (
    <div
      ref={box}
      class="app-box"
      onFocusOut={(e) => {
        if (!(e.relatedTarget instanceof Node && box.current?.contains(e.relatedTarget))) setOpen(false);
      }}
    >
      <input
        ref={input}
        id={p.id}
        class="field"
        type="text"
        role="combobox"
        aria-label={p.label}
        aria-expanded={listed}
        aria-controls={`${p.id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={listed && at >= 0 ? `${p.id}-opt-${at}` : undefined}
        aria-describedby={p.describedBy}
        placeholder={p.placeholder}
        value={p.value}
        maxLength={p.maxLength}
        autoComplete="off"
        spellcheck={false}
        onInput={(e) => {
          p.onText(e.currentTarget.value);
          show(e.currentTarget.value.trim() === "" ? -1 : 0);
        }}
        onClick={() => {
          if (!shown) show(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            // Alt with an arrow moves a rule in its list, and opens a picker everywhere else: here it is the picker's.
            e.preventDefault();
            e.stopPropagation();
            const down = e.key === "ArrowDown";
            if (!listed) show(down ? 0 : found.length - 1);
            else setActive(at < 0 ? (down ? 0 : found.length - 1) : (at + (down ? 1 : -1) + found.length) % found.length);
          } else if (e.key === "Enter" && listed && at >= 0) {
            e.preventDefault();
            pick(found[at]);
          } else if (e.key === "Escape" && shown) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {/* A pointer's way to the whole list; the keyboard's is the arrows, so this is no tab stop. */}
      <button
        type="button"
        class="app-more"
        tabIndex={-1}
        aria-label="Show your apps"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          input.current?.focus();
          if (shown) setOpen(false);
          else show(-1, true);
        }}
      >
        <Icon name="chev" />
      </button>
      {shown && (
        <div ref={pop} class="app-pop" onMouseDown={(e) => e.preventDefault()}>
          {listed ? (
            <ul ref={list} class="app-list" id={`${p.id}-list`} role="listbox" aria-label="Your apps">
              {found.map((app, i) => (
                <li
                  key={app.key}
                  id={`${p.id}-opt-${i}`}
                  role="option"
                  aria-selected={i === at}
                  class={i === at ? "opt active" : "opt"}
                  onPointerMove={(e) => {
                    if (pointerMoved(e)) setActive(i);
                  }}
                  onClick={() => pick(app)}
                >
                  <span class="opt-name">{app.name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p class="app-note" role="status">
              {note}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ---- "Try a title", with App chosen ----

/** What the field for an app holds: its text, and the app when it was picked from the list. */
export interface AppTry {
  text: string;
  picked?: App;
}

export function TryApp({ value, apps, onValue }: { value: AppTry; apps: App[] | undefined; onValue(next: AppTry): void }) {
  return (
    <AppField
      id="rules-try-app"
      value={value.text}
      query={value.picked ? "" : value.text}
      apps={apps}
      label="An app to try"
      placeholder="Choose or type an app"
      describedBy="rules-try-note"
      maxLength={80}
      onText={(text) => onValue({ text })}
      onPick={(picked) => onValue({ text: picked.name, picked })}
    />
  );
}

/** The verdict on an app: the class in a word and why, in words, whatever was typed. */
export function AppVerdict(p: { value: AppTry; apps: App[] | undefined; rules: Rule[]; subjects: Subject[]; manual: boolean; titles: Titles; onValue(next: AppTry): void }) {
  const tried = tryApp(p.value.text, p.value.picked, p.apps ?? [], browsersFile.keys, p.rules, p.subjects, p.manual, p.titles);
  const meant = tried?.meant;
  return (
    <div class={tried ? `try-out try-${tried.state}` : "try-out"}>
      <p role="status">
        {tried ? (
          <>
            <b class="try-verdict">{tried.verdict}.</b> {tried.detail}
            {tried.more && <span class="try-more">{tried.more}</span>}
          </>
        ) : (
          "Choose an app to see how it would count."
        )}
      </p>
      {meant && <Meant app={meant} onPick={() => p.onValue({ text: meant.name, picked: meant })} />}
    </div>
  );
}

/** "Did you mean Google Chrome?", which picks it. */
function Meant({ app, onPick }: { app: App; onPick(): void }) {
  return (
    <button
      type="button"
      class="btn small app-meant"
      onClick={(e) => {
        // The button goes once it is pressed: focus goes to the field it filled.
        const field = e.currentTarget.closest("section, form")?.querySelector<HTMLElement>(".app-box input");
        onPick();
        field?.focus();
      }}
    >
      Did you mean {app.name}?
    </button>
  );
}

/** Under the verdict on a title that is an app's name: tries it as the app, and goes to its field. */
export function TryAsApp({ app, onPick }: { app: App; onPick(): void }) {
  return (
    <button
      type="button"
      class="btn small app-meant"
      onClick={() => {
        onPick();
        // The field for apps is there once the panel has been drawn again.
        requestAnimationFrame(() => document.getElementById("rules-try-app")?.focus());
      }}
    >
      Try the app {app.name}
    </button>
  );
}

// ---- the words of a rule on apps ----

/** A word that no app here has in its key, found as the rule was saved. */
export interface UnknownWord {
  word: string;
  meant?: App;
}

/**
 * Checks an app rule's words as it is saved. Names become keys. A word that no app here matches holds the first save back, so a slip never becomes a rule
 * that matches nothing; saved again as it stands, it is kept, for an app that is not on this computer yet.
 */
export function checkWords(pattern: string, apps: App[] | undefined, had: string[], kept: string | undefined): { pattern: string; unknown?: UnknownWord } {
  const settled = settleWords(pattern, apps ?? [], had);
  return kept === settled.pattern ? { pattern: settled.pattern } : settled;
}

/** Says which other apps the words match too, as any part of a name does. Here from the start, so that it is read out when it fills. */
export function AlsoNote({ pattern, apps }: { pattern: string; apps: App[] | undefined }) {
  const text = alsoText(alsoMatched(pattern, apps ?? []));
  return (
    <p class={text ? "panel-note app-also" : "unseen"} role="status">
      {text}
    </p>
  );
}

export function UnknownNote({ unknown, pattern, onPattern }: { unknown: UnknownWord; pattern: string; onPattern(pattern: string): void }) {
  const { word, meant } = unknown;
  const ref = useRef<HTMLDivElement>(null);
  // It holds the save back, so it is never left out of the panel's sight.
  useLayoutEffect(() => ref.current?.scrollIntoView({ block: "nearest" }), [unknown]);
  return (
    <div class="app-unknown" ref={ref}>
      <p class="panel-error" role="alert">
        No app here matches "{word}". Save again to keep it as it is.
      </p>
      {meant && <Meant app={meant} onPick={() => onPattern(swapWord(pattern, word, meant.key))} />}
    </div>
  );
}
