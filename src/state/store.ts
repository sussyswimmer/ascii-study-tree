// The app's store: a typed client for the P2 to P7 data contract (types.ts). Inside Tauri every call is an IPC command to the Rust half (src-tauri
// commands.rs), ticks come as the "tilth://tick" event, a reached goal as "tilth://goal" and the plant Stop plants as "tilth://planted". In a plain browser (the Vite dev server, where the renderer
// is checked in Chromium) the dev store (dev-store.ts) keeps the same contract in localStorage.
// P5 adds the rules, the Review inbox and lock-in, and the events "tilth://sample", "tilth://lockin" and "tilth://inbox". In the dev store a simulated
// tracker stands in for the Rust one: with ?dev, window.__tilth.sample({app, title, idleS}) gives it one sample at the dev clock, and
// window.__tilth.track(minutes, {app, title, idleS}) moves the dev clock on in 5 s samples.
// P7 adds the desktop (tray, hotkeys, launch at login, the widget, notifications), what's new, imports and recovery, and the events "tilth://desktop",
// "tilth://compose", "tilth://shown" and "tilth://changed". In a plain browser the desktop is made up (dev-store.ts), and these flags act out what is
// rare: ?recovery=damaged, ?recovery=busy or ?recovery=newer (the garden cannot be opened; a backup is on offer once a garden with a subject
// in it was opened again on this browser),
// ?tray=0 (no tray icon) and ?installed=0 (cannot open at login). With ?dev, window.__tilth.shown(false) hides the window and shown(true) shows it.
// P8 adds a Mac: askTitles and restartApp, Garden.tracker.titles, Desktop.mac, and the event "tilth://settings". In a plain browser ?mac shows one (as does a
// browser on a Mac), and with it ?titles=off or ?titles=lost the permission for window titles never given, or taken back, and ?stays=0 a copy still to be moved
// to Applications; restartApp reloads the page. With ?dev, window.__tilth.menuSettings() sends what the app's menu does.
// A session can be locked to a link (spec 2.16): getLink, linkDo, setUpLink and "tilth://link". No page can hold anyone anywhere, so in a plain browser the
// extension is made up: ?link=ready has it answer, and with ?dev window.__tilth.linkBrowser("Brave") lets it come and linkBrowser(null) go, turnLink() is the
// hotkey, and linkIs({ away: true }) shows any other state.
// P6 adds getStats, exportJson and saveCsv. In a plain browser the two exports are downloads (a Blob), and with ?dev window.__tilth.demoStats(days, seed)
// fills an empty dev store with a made-up history to look at.
//
// IPC: commands are snake_case; their arguments and results are camelCase on the wire (serde rename_all = "camelCase", and Tauri's own camelCase
// argument names), so the keys below match the Rust parameter names (legacy_seed is legacySeed). Errors cross IPC as plain strings and are rethrown here
// as Errors with that message.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DB_KEY, type DemoFilled, DevStore, type DevStoreOptions, type KeyValue } from "./dev-store";
import { ANIMALS_MAX_KEY } from "./plant-rules";
import type {
  App,
  Desktop,
  Garden,
  Goal,
  HotkeyAction,
  ImportSummary,
  InboxAction,
  InboxEvent,
  InboxSession,
  Kind,
  LinkAction,
  LinkState,
  LockinEvent,
  Planted,
  Recover,
  Recovery,
  Resolved,
  Rule,
  RuleInput,
  RulePatch,
  SampleEvent,
  Section,
  Session,
  StatsData,
  Stopped,
  Store,
  Subject,
  SubjectPatch,
  Tick,
  Trash,
  WhatsNew,
} from "./types";
import type { Classed, Sample } from "./classify";

export type * from "./types";
/** The most text an import holds: look at the file's size first, so a huge one is refused ("That file is too big for Tilth.") before it is read. */
export { IMPORT_MAX_BYTES, TOO_BIG as IMPORT_TOO_BIG } from "./import-rules";

export const TICK_EVENT = "tilth://tick";
/** Sent once when a tick makes today a streak day (spec 2.5). */
export const GOAL_EVENT = "tilth://goal";
/** Sent with the plant a Stop plants (spec 2.3). */
export const PLANTED_EVENT = "tilth://planted";
/** P5: each tracker sample while a session is open, or when one opens (spec 2.7). */
export const SAMPLE_EVENT = "tilth://sample";
/** P5: the lock-in overlay shows or hides. */
export const LOCKIN_EVENT = "tilth://lockin";
/** Where a session locked to a link stands (spec 2.16). */
export const LINK_EVENT = "tilth://link";
/** P5: the Review inbox's size changed. */
export const INBOX_EVENT = "tilth://inbox";
/** P7: the desktop settings changed; the payload is all of them. */
export const DESKTOP_EVENT = "tilth://desktop";
/** P7: focus the composer. */
export const COMPOSE_EVENT = "tilth://compose";
/** P7: the main window was hidden or shown. */
export const SHOWN_EVENT = "tilth://shown";
/** P7: a session was started or stopped, maybe outside this page, or another garden was opened (an import, a recovery). */
export const CHANGED_EVENT = "tilth://changed";
export const EDITED_EVENT = "tilth://edited";
/** P8: the app's own menu asks for Settings. */
export const SETTINGS_EVENT = "tilth://settings";

/** Whether the page runs inside Tauri. */
export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** An IPC command, its rejection (a string from Rust) turned into an Error. */
async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
  }
}

class TauriStore implements Store {
  getGarden(legacySeed?: number): Promise<Garden> {
    return call("get_garden", { legacySeed: legacySeed ?? null });
  }
  createSection(name: string): Promise<Section> {
    return call("create_section", { name });
  }
  renameSection(id: string, name: string): Promise<void> {
    return call("rename_section", { id, name });
  }
  deleteSection(id: string): Promise<void> {
    return call("delete_section", { id });
  }
  createSubject(name: string, sectionId: string | null, color?: string): Promise<Subject> {
    return call("create_subject", { name, sectionId, color: color ?? null });
  }
  updateSubject(id: string, patch: SubjectPatch): Promise<Subject> {
    return call("update_subject", { id, patch });
  }
  archiveSubject(id: string, archived: boolean): Promise<void> {
    return call("archive_subject", { id, archived });
  }
  deleteSubject(id: string): Promise<void> {
    return call("delete_subject", { id });
  }
  mergeSubjects(fromId: string, intoId: string): Promise<Subject> {
    return call("merge_subjects", { fromId, intoId });
  }
  reorder(kind: Kind, ids: string[], sectionId?: string | null): Promise<void> {
    return call("reorder", { kind, ids, sectionId: sectionId ?? null });
  }
  startSession(subjectId: string, link?: string | null, whole?: boolean): Promise<Session> {
    return call("start_session", { subjectId, link: link ?? null, whole: whole ?? false });
  }
  stopSession(): Promise<Stopped> {
    return call("stop_session");
  }
  getSettings(): Promise<Record<string, string>> {
    return call("get_settings");
  }
  setSetting(key: string, value: string): Promise<void> {
    return call("set_setting", { key, value });
  }
  listTrash(): Promise<Trash> {
    return call("list_trash");
  }
  restore(kind: Kind, id: string): Promise<void> {
    return call("restore", { kind, id });
  }
  async onTick(handler: (tick: Tick) => void): Promise<() => void> {
    return listen<Tick>(TICK_EVENT, (event) => handler(event.payload));
  }
  async onGoal(handler: (goal: Goal) => void): Promise<() => void> {
    return listen<Goal>(GOAL_EVENT, (event) => handler(event.payload));
  }
  async onPlanted(handler: (planted: Planted) => void): Promise<() => void> {
    return listen<Planted>(PLANTED_EVENT, (event) => handler(event.payload));
  }
  listApps(): Promise<App[]> {
    return call("list_apps");
  }
  listRules(): Promise<Rule[]> {
    return call("list_rules");
  }
  createRule(input: RuleInput): Promise<Rule> {
    return call("create_rule", { input });
  }
  updateRule(id: string, patch: RulePatch): Promise<Rule> {
    return call("update_rule", { id, patch });
  }
  deleteRule(id: string): Promise<void> {
    return call("delete_rule", { id });
  }
  reorderRules(ids: string[]): Promise<void> {
    return call("reorder_rules", { ids });
  }
  listInbox(): Promise<InboxSession[]> {
    return call("list_inbox");
  }
  resolveInbox(id: string, action: InboxAction, subjectId?: string | null, splitAt?: number | null): Promise<Resolved> {
    return call("resolve_inbox", { id, action, subjectId: subjectId ?? null, splitAt: splitAt ?? null });
  }
  lockinRespond(action: "back" | "allow5"): Promise<void> {
    return call("lockin_respond", { action });
  }
  getLink(): Promise<LinkState> {
    return call("get_link");
  }
  linkDo(action: LinkAction): Promise<LinkState> {
    return call("link_do", { action });
  }
  setUpLink(): Promise<void> {
    return call("set_up_link");
  }
  async onLink(handler: (link: LinkState) => void): Promise<() => void> {
    return listen<LinkState>(LINK_EVENT, (event) => handler(event.payload));
  }
  getStats(): Promise<StatsData> {
    return call("get_stats");
  }
  exportJson(): Promise<string> {
    return call("export_json");
  }
  saveCsv(name: string, text: string): Promise<string> {
    return call("save_csv", { name, text });
  }
  async onSample(handler: (sample: SampleEvent) => void): Promise<() => void> {
    return listen<SampleEvent>(SAMPLE_EVENT, (event) => handler(event.payload));
  }
  async onLockin(handler: (lockin: LockinEvent) => void): Promise<() => void> {
    return listen<LockinEvent>(LOCKIN_EVENT, (event) => handler(event.payload));
  }
  async onInbox(handler: (inbox: InboxEvent) => void): Promise<() => void> {
    return listen<InboxEvent>(INBOX_EVENT, (event) => handler(event.payload));
  }
  getDesktop(): Promise<Desktop> {
    return call("get_desktop");
  }
  setHotkey(action: HotkeyAction, keys: string): Promise<Desktop> {
    return call("set_hotkey", { action, keys });
  }
  recordHotkey(on: boolean): Promise<void> {
    return call("record_hotkey", { on });
  }
  setAutostart(on: boolean): Promise<Desktop> {
    return call("set_autostart", { on });
  }
  setWidget(on: boolean): Promise<Desktop> {
    return call("set_widget", { on });
  }
  toggleFocus(): Promise<{ started: boolean }> {
    return call("toggle_focus");
  }
  openGarden(compose: boolean): Promise<void> {
    return call("open_garden", { compose });
  }
  quitApp(): Promise<void> {
    return call("quit_app");
  }
  async onDesktop(handler: (desktop: Desktop) => void): Promise<() => void> {
    return listen<Desktop>(DESKTOP_EVENT, (event) => handler(event.payload));
  }
  async onCompose(handler: () => void): Promise<() => void> {
    return listen(COMPOSE_EVENT, () => handler());
  }
  async onShown(handler: (event: { shown: boolean }) => void): Promise<() => void> {
    return listen<{ shown: boolean }>(SHOWN_EVENT, (event) => handler(event.payload));
  }
  async onChanged(handler: () => void): Promise<() => void> {
    return listen(CHANGED_EVENT, () => handler());
  }
  async onEdited(handler: () => void): Promise<() => void> {
    return listen(EDITED_EVENT, () => handler());
  }
  markSeen(): Promise<void> {
    return call("mark_seen");
  }
  getWhatsNew(): Promise<WhatsNew | null> {
    return call("get_whats_new");
  }
  checkImport(text: string): Promise<ImportSummary> {
    return call("check_import", { text });
  }
  importJson(text: string): Promise<void> {
    return call("import_json", { text });
  }
  getRecovery(): Promise<Recovery | null> {
    return call("get_recovery");
  }
  recover(action: Recover): Promise<void> {
    return call("recover", { action });
  }
  askTitles(): Promise<void> {
    return call("ask_titles");
  }
  restartApp(): Promise<void> {
    return call("restart_app");
  }
  async onSettings(handler: () => void): Promise<() => void> {
    return listen(SETTINGS_EVENT, () => handler());
  }
}

/** localStorage, each touch of it able to throw (blocked storage throws on the getter itself; a full one on setItem). The dev store catches them. */
const local: KeyValue = {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
};

/** Storage in memory, for a dev store that could not be built over localStorage at all. */
function memory(): KeyValue {
  const map = new Map<string, string>();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value) };
}

/** Hands the browser a file to download, and gives the name it was offered under (the browser keeps one already there and numbers the new one). */
function download(name: string, text: string, type: string): string {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // The download reads the Blob after the click, so its address is let go a little later.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return name;
}

/** The dev store over localStorage. It never throws for want of storage, but should anything else go wrong it falls back to one in memory, so the garden
 * always draws (P1 drew it with storage blocked). */
function makeDevStore(): DevStore {
  const flags = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  const trouble = flags.get("recovery");
  const titles = flags.get("titles");
  const list = flags.get("list");
  const options: Omit<DevStoreOptions, "storage"> = {
    clock: () => Date.now(),
    random: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
    every: (fn: () => void, ms: number) => setInterval(fn, ms),
    clear: (handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>),
    saveFile: download,
    trouble: trouble === "damaged" || trouble === "busy" || trouble === "newer" ? trouble : undefined,
    desktop: {
      tray: flags.get("tray") !== "0",
      installed: flags.get("installed") !== "0",
      mac: flags.has("mac") || (typeof navigator !== "undefined" && navigator.userAgent.includes("Mac")),
      titles: titles === "off" || titles === "lost" ? titles : "on",
      titlesList: list === "control" || list === "override" ? list : "accessibility",
      stays: flags.get("stays") !== "0",
    },
    link: flags.get("link") === "ready",
    restart: () => window.location.reload(),
  };
  try {
    return new DevStore({ ...options, storage: local });
  } catch (e) {
    console.warn("Tilth dev store: storage could not be used, so the garden is kept in memory.", e);
    return new DevStore({ ...options, storage: memory() });
  }
}

/** The dev store, when the page is not in Tauri: dev tools may skip its clock. */
export const devStore: DevStore | undefined = inTauri ? undefined : makeDevStore();

const backend: Store = devStore ?? new TauriStore();

/**
 * Calls that change what the garden shows. The garden listens, so a change made anywhere (a panel, the dev hook) shows at once. It hears a failed call
 * too: a failure can mean the garden shown is out of date (a session closed underneath, so Stop says none is running), and reading it again shows that.
 */
const changed = new Set<() => void>();
function after<A extends unknown[], R>(run: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args: A) => {
    try {
      return await run(...args);
    } finally {
      for (const listener of changed) listener();
    }
  };
}

/** Imports that ended well since the page loaded. */
let imports = 0;

/** A setting that changes what the garden shows. */
const setGoal = after((key: string, value: string) => backend.setSetting(key, value));

export interface Client extends Store {
  /** Calls back after any call that changes sections, subjects, sessions or points, whether it succeeded or failed. Returns the function that stops listening. */
  onChange(handler: () => void): () => void;
  /** Calls every onChange listener with no call made: what the garden shows moved on its own (the store's local day turned over). */
  notify(): void;
  /** How many gardens an import has put in this one's place since the page loaded. The garden read after an import cannot always tell (a newer export of the
   * same garden reads as one that only grew), so a reader that finds this moved on since its last read holds another garden (visits-rules.ts replaced). */
  imports(): number;
  /** Unix ms by the store's clock: the dev store's (which a check may skip ahead), or the real one in Tauri, where the Rust half reads the system clock.
   * Whatever is worked out from the garden's times (a subject's leaves) uses this, so it agrees with the store's own `minutes7d` and `lastStudiedAt`. */
  now(): number;
}

// Another tab wrote the dev store's rows: read them again and show them here.
if (devStore && typeof window !== "undefined") {
  const dev = devStore;
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== DB_KEY) return;
    dev.refresh();
    for (const listener of changed) listener();
  });
}

export const store: Client = {
  getGarden: (legacySeed) => backend.getGarden(legacySeed),
  createSection: after((name: string) => backend.createSection(name)),
  renameSection: after((id: string, name: string) => backend.renameSection(id, name)),
  deleteSection: after((id: string) => backend.deleteSection(id)),
  // Left out, the colour is picked by the backend (the least used of the palette), by the same rule in both halves.
  createSubject: after((name: string, sectionId: string | null, color?: string) => backend.createSubject(name, sectionId, color)),
  updateSubject: after((id: string, patch: SubjectPatch) => backend.updateSubject(id, patch)),
  archiveSubject: after((id: string, archived: boolean) => backend.archiveSubject(id, archived)),
  deleteSubject: after((id: string) => backend.deleteSubject(id)),
  mergeSubjects: after((fromId: string, intoId: string) => backend.mergeSubjects(fromId, intoId)),
  reorder: after((kind: Kind, ids: string[], sectionId?: string | null) => backend.reorder(kind, ids, sectionId)),
  startSession: after((subjectId: string, link?: string | null, whole?: boolean) => backend.startSession(subjectId, link, whole)),
  stopSession: after(() => backend.stopSession()),
  getSettings: () => backend.getSettings(),
  // A weekday's goal changes today's goal and maybe its streak day, and animals.max the garden's animalsMax, so the garden is read again after them; other
  // settings (motion) change nothing it shows.
  setSetting: (key, value) =>
    typeof key === "string" && (key.trim().startsWith("goal.") || key.trim() === ANIMALS_MAX_KEY) ? setGoal(key, value) : backend.setSetting(key, value),
  listTrash: () => backend.listTrash(),
  restore: after((kind: Kind, id: string) => backend.restore(kind, id)),
  onTick: (handler) => backend.onTick(handler),
  onGoal: (handler) => backend.onGoal(handler),
  onPlanted: (handler) => backend.onPlanted(handler),
  listApps: () => backend.listApps(),
  listRules: () => backend.listRules(),
  createRule: (input) => backend.createRule(input),
  updateRule: (id, patch) => backend.updateRule(id, patch),
  deleteRule: (id) => backend.deleteRule(id),
  reorderRules: (ids) => backend.reorderRules(ids),
  listInbox: () => backend.listInbox(),
  // Planting credits points and plants a plant, and every action can change the inbox's count: the garden reads again.
  resolveInbox: after((id: string, action: InboxAction, subjectId?: string | null, splitAt?: number | null) => backend.resolveInbox(id, action, subjectId, splitAt)),
  lockinRespond: (action) => backend.lockinRespond(action),
  getLink: () => backend.getLink(),
  linkDo: (action) => backend.linkDo(action),
  setUpLink: () => backend.setUpLink(),
  onLink: (handler) => backend.onLink(handler),
  getStats: () => backend.getStats(),
  exportJson: () => backend.exportJson(),
  saveCsv: (name, text) => backend.saveCsv(name, text),
  onSample: (handler) => backend.onSample(handler),
  onLockin: (handler) => backend.onLockin(handler),
  onInbox: (handler) => backend.onInbox(handler),
  getDesktop: () => backend.getDesktop(),
  setHotkey: (action, keys) => backend.setHotkey(action, keys),
  recordHotkey: (on) => backend.recordHotkey(on),
  setAutostart: (on) => backend.setAutostart(on),
  setWidget: (on) => backend.setWidget(on),
  // The garden hears of a session started or stopped from "tilth://changed".
  toggleFocus: () => backend.toggleFocus(),
  openGarden: (compose) => backend.openGarden(compose),
  quitApp: () => backend.quitApp(),
  onDesktop: (handler) => backend.onDesktop(handler),
  onCompose: (handler) => backend.onCompose(handler),
  onShown: (handler) => backend.onShown(handler),
  onChanged: (handler) => backend.onChanged(handler),
  onEdited: (handler) => backend.onEdited(handler),
  markSeen: () => backend.markSeen(),
  getWhatsNew: () => backend.getWhatsNew(),
  checkImport: (text) => backend.checkImport(text),
  // Another garden takes this one's place.
  importJson: after(async (text: string) => {
    await backend.importJson(text);
    // Counted before the listeners hear of it, so the read they make knows.
    imports++;
  }),
  imports: () => imports,
  getRecovery: () => backend.getRecovery(),
  recover: after((action: Recover) => backend.recover(action)),
  askTitles: () => backend.askTitles(),
  restartApp: () => backend.restartApp(),
  onSettings: (handler) => backend.onSettings(handler),
  now: () => (devStore ? devStore.now() : Date.now()),
  notify() {
    for (const listener of changed) listener();
  },
  onChange(handler) {
    changed.add(handler);
    return () => {
      changed.delete(handler);
    };
  },
};

// A session started or stopped from the tray, a hotkey or the widget: the garden reads again, as after a call made here.
backend.onChanged(() => store.notify()).catch((e: unknown) => console.error("Tilth: changes made outside this page are not heard", e));

// Dev only, with ?dev: the simulated tracker on window.__tilth, beside what main.ts puts there (it assigns the object; this adds to it whenever it is
// set, so the order the modules run in does not matter). sample() gives one sample at the dev clock; track() moves the clock on in 5 s samples;
// demoStats(days = 180, seed = 1) fills an empty store with a seeded history. Each tells the garden to read again.
if (devStore && typeof window !== "undefined" && new URLSearchParams(window.location.search).has("dev")) {
  const dev = devStore;
  const tracker = {
    sample: (input: Sample): Classed | null => {
      const classed = dev.sample(input);
      store.notify();
      return classed;
    },
    track: (minutes: number, input: Sample): (Classed | null)[] => {
      const classes = dev.track(minutes, input);
      store.notify();
      return classes;
    },
    demoStats: (days?: number, seed?: number): DemoFilled => {
      const filled = dev.demoStats(days, seed);
      store.notify();
      return filled;
    },
    shown: (shown: boolean): void => dev.shown(shown),
    menuSettings: (): void => dev.menuSettings(),
    linkBrowser: (name: string | null): void => dev.linkBrowser(name),
    turnLink: (): void => dev.turnLink(),
    linkIs: (patch: Partial<LinkState>): void => dev.linkIs(patch),
  };
  let held: object = { ...tracker };
  Object.defineProperty(window, "__tilth", {
    configurable: true,
    get: () => held,
    set: (value: unknown) => {
      held = Object.assign(value !== null && typeof value === "object" ? value : {}, tracker);
    },
  });
}
