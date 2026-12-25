// Uses the installed Tilth on GitHub's Mac the way a person would, and checks what only a Mac can show: the Dock and the menu bar, the hotkeys, launch
// at login, the permission to read window titles, the tracker, every browser there is, the lock-in overlay and the widget over other apps and over a full-screen one, quitting in the
// middle of a session, a session locked to a link in a real browser, and what the app costs. Called by try-mac.sh:
//   node scripts/try-mac-app.ts <Tilth.app> <mac-hand> <folder with Essay.app and Discord.app> <folder for screenshots>
// WKWebView has no debugging port, so Tilth's pages are read as VoiceOver reads them and used with a real mouse and keyboard, through mac-hand.swift.
// What came of it is read from the garden's database, which this never writes, and from macOS.
//
// Each step sets up what it needs, so one that fails is reported with a screenshot and the page as VoiceOver sees it, and the rest still run.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";

if (process.env.GITHUB_ACTIONS !== "true" || process.platform !== "darwin") {
  throw new Error("This drives the mouse and keyboard and changes this Mac's privacy settings. It runs on GitHub's Macs only.");
}
const [appArg, handArg, desksArg, shotsArg] = process.argv.slice(2);
if (!appArg || !handArg || !desksArg || !shotsArg) throw new Error("Usage: node scripts/try-mac-app.ts <Tilth.app> <mac-hand> <apps folder> <screenshots folder>");
const [appPath, handPath, desks, shots] = [resolve(appArg), resolve(handArg), resolve(desksArg), resolve(shotsArg)];
const BUNDLE = "com.tilth.app";
const DATA = join(homedir(), "Library", "Application Support", BUNDLE);
const AGENT = join(homedir(), "Library", "LaunchAgents", "Tilth.plist");
/** Steps not begun by then are not begun at all. The longest, the browsers, ends within 6 more minutes, and the job gives all of this 20. */
const ENOUGH_MS = 12 * 60_000;
const began = Date.now();

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const ok = (what: string): void => console.log(`ok  ${what}`);
const skip = (what: string): void => console.log(`::warning::skipped: ${what}`);
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");
const run = (file: string, ...args: string[]): string => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }).trim();
/** Runs a program whose failure does not matter. */
const attempt = (file: string, ...args: string[]): string | null => {
  try {
    return run(file, ...args);
  } catch {
    return null;
  }
};

/** Waits for `test` to give something truthy, and gives that. */
async function until<T>(what: string, seconds: number, test: () => Promise<T | null | undefined | false> | T | null | undefined | false): Promise<T> {
  const end = Date.now() + seconds * 1000;
  let last = "";
  do {
    try {
      const got = await test();
      if (got) return got;
      last = "";
    } catch (e) {
      last = words(e);
    }
    await sleep(250);
  } while (Date.now() < end);
  throw new Error(`Not within ${seconds} s: ${what}${last ? ` (${last})` : ""}`);
}

// ---- the hand ----

interface Win {
  id: number;
  pid: number;
  owner: string;
  title: string | null;
  layer: number;
  shown: boolean;
  alpha: number;
  x: number;
  y: number;
  w: number;
  h: number;
}
interface App {
  pid: number;
  name: string;
  bundle: string;
  policy: "regular" | "accessory" | "prohibited" | "unknown";
  active: boolean;
  intel: boolean;
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Node extends Partial<Box> {
  i: number;
  depth: number;
  role?: string;
  subrole?: string;
  title?: string | number;
  about?: string;
  value?: string | number;
  help?: string;
  enabled?: number | boolean;
  mark?: string;
}
type Placed = Node & Box;

const hand = spawn(handPath, [], { stdio: ["pipe", "pipe", "inherit"] });
let handGone = false;
const answers: { done(line: string): void; fail(e: Error): void }[] = [];
createInterface({ input: hand.stdout }).on("line", (line) => answers.shift()?.done(line));
hand.on("exit", (code) => {
  handGone = true;
  for (const a of answers.splice(0)) a.fail(new Error(`mac-hand ended with ${code}`));
});
hand.stdin.on("error", () => {});

async function ask<T>(order: Record<string, unknown>): Promise<T> {
  if (handGone) throw new Error("mac-hand is gone");
  const line = await new Promise<string>((done, fail) => {
    const late = setTimeout(() => fail(new Error(`No answer to ${JSON.stringify(order)}`)), 40_000);
    answers.push({ done: (l) => (clearTimeout(late), done(l)), fail: (e) => (clearTimeout(late), fail(e)) });
    hand.stdin.write(`${JSON.stringify(order)}\n`);
  });
  const answer = JSON.parse(line) as { ok: boolean; value: T; error?: string };
  if (!answer.ok) throw new Error(`${String(order.do)}: ${answer.error}`);
  return answer.value;
}

const KEY = { G: 5, T: 17, U: 32, W: 13, Q: 12, comma: 43, enter: 36, escape: 53 };
const press = (key: number, ...held: ("cmd" | "opt" | "ctrl" | "shift")[]): Promise<boolean> => ask({ do: "keys", key, held });
const typeText = (text: string): Promise<boolean> => ask({ do: "type", text });
const click = (x: number, y: number): Promise<boolean> => ask({ do: "click", x, y });
const nudge = (): Promise<unknown> => ask({ do: "nudge" });
const front = (): Promise<App | null> => ask({ do: "front" });
const windowsOf = (pid?: number): Promise<Win[]> => ask({ do: "windows", pid });
const middle = (b: Box): [number, number] => [b.x + b.w / 2, b.y + b.h / 2];
const inside = (n: Node, b: Box): n is Placed =>
  n.x !== undefined && n.y !== undefined && n.w !== undefined && n.h !== undefined && n.x + n.w / 2 >= b.x && n.x + n.w / 2 <= b.x + b.w && n.y + n.h / 2 >= b.y && n.y + n.h / 2 <= b.y + b.h;
/** Waits as a person at the keyboard would, so the time is not idle. */
const awake = <T>(what: string, seconds: number, test: () => Promise<T | null | undefined | false> | T | null | undefined | false): Promise<T> =>
  until(what, seconds, async () => (await nudge(), test()));

function shot(name: string, box?: Box): string | null {
  const path = join(shots, `${name}.png`);
  const area = box ? ["-R", [box.x, box.y, box.w, box.h].map(Math.round).join(",")] : [];
  attempt("/usr/sbin/screencapture", "-x", ...area, path);
  if (!existsSync(path)) console.log(`No screenshot (${name})`);
  return existsSync(path) ? path : null;
}

// ---- Tilth ----

/** What `sql` finds in the garden, opened for reading only. */
function rows<T>(sql: string): T[] {
  const out = run("/usr/bin/sqlite3", "-readonly", "-json", "-cmd", ".timeout 3000", join(DATA, "tilth.db"), sql);
  return out === "" ? [] : (JSON.parse(out) as T[]);
}

interface Session {
  id: string;
  subject: string | null;
  source: "manual" | "auto";
  status: string;
  started_at: number;
  ended_at: number | null;
  longest_run_s: number;
  distracted_s: number;
}
const SESSIONS = `SELECT s.id, u.name AS subject, s.source, s.status, s.started_at, s.ended_at, s.longest_run_s, s.distracted_s
  FROM sessions s LEFT JOIN subjects u ON u.id = s.subject_id`;
const openSession = (): Session | undefined => rows<Session>(`${SESSIONS} WHERE s.status = 'open'`)[0];
const session = (id: string): Session => {
  const found = rows<Session>(`${SESSIONS} WHERE s.id = '${id}'`)[0];
  assert.ok(found, `session ${id} is in the database`);
  return found;
};
const setting = (key: string): string | undefined => rows<{ value: string }>(`SELECT value FROM settings WHERE key = '${key}'`)[0]?.value;
const lastBlock = (): { id: string; label: string; response: string | null } | undefined =>
  rows<{ id: string; label: string; response: string | null }>("SELECT b.id, r.label, b.response FROM blocks b JOIN rules r ON r.id = b.rule_id ORDER BY b.at DESC LIMIT 1")[0];

const copies = (): Promise<App[]> => ask({ do: "apps", bundle: BUNDLE });
const tilth = async (): Promise<App> => {
  const [one] = await copies();
  assert.ok(one, "Tilth is running");
  return one;
};
const own = async (): Promise<Win[]> => windowsOf((await tilth()).pid);
/** Tilth's garden window, if it is on screen. The others are told by their size, because a window's title takes the permission this tests without. */
const garden = async (): Promise<Win | undefined> => (await own()).find((w) => w.shown && w.layer === 0 && w.w >= 700);
const overlay = async (): Promise<Win | undefined> => (await own()).find((w) => w.shown && w.alpha > 0.5 && w.layer > 0 && w.w >= 800 && w.h >= 400);
const widget = async (): Promise<Win | undefined> => (await own()).find((w) => w.shown && w.layer > 0 && w.w === 240 && w.h >= 150 && w.h <= 260);

let woken = 0;
/** What VoiceOver sees of an app: its windows, its menus, or its icon in the menu bar. */
async function seen(of: "windows" | "menubar" | "extras" = "windows", pid?: number): Promise<Node[]> {
  const id = pid ?? (await tilth()).pid;
  if (pid === undefined && woken !== id) {
    await ask({ do: "wake", pid: id, how: "manual" });
    woken = id;
  }
  const nodes = await ask<Node[]>({ do: "tree", pid: id, of });
  // A page that shows nothing at all has not been asked in the way it knows.
  if (pid === undefined && of === "windows" && nodes.some((n) => n.role === "AXWindow") && !nodes.some((n) => n.role === "AXWebArea")) {
    await ask({ do: "wake", pid: id, how: "voiceover" });
  }
  return nodes;
}
/** The garden's window as VoiceOver finds it, a moment after the screen shows it. */
const bigWindow = async (): Promise<Node | undefined> => (await seen()).find((n) => n.role === "AXWindow" && (n.w ?? 0) >= 700);
const called = (n: Node): string[] => [n.title, n.about, n.value].filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim());
const is = (n: Node, name: RegExp, role?: RegExp): boolean => (!role || role.test(n.role ?? "")) && called(n).some((s) => name.test(s));
const reads = async (name: RegExp): Promise<boolean> => (await seen()).some((n) => is(n, name));
const BUTTON = /^AX(Button|MenuButton|PopUpButton)$/;
const FIELD = /^AX(TextField|ComboBox|TextArea)$/;

/** A thing on Tilth's pages, once it is there, and brought into sight when it is further down a list. */
async function thing(name: RegExp, role: RegExp, seconds = 10, within?: Box): Promise<Placed> {
  const look = async (): Promise<Placed | undefined> => {
    const room = within ?? { x: -1e6, y: -1e6, w: 2e6, h: 2e6 };
    return (await seen()).find((n): n is Placed => is(n, name, role) && inside(n, room) && (n.w ?? 0) > 0 && (n.h ?? 0) > 0);
  };
  const found = await until(`${name} is on the page`, seconds, look);
  await ask({ do: "act", i: found.i, action: "AXScrollToVisible" }).catch(() => null);
  await sleep(150);
  return (await look()) ?? found;
}
async function clickOn(name: RegExp, role: RegExp = BUTTON, seconds = 10, within?: Box): Promise<void> {
  const at = await thing(name, role, seconds, within);
  await click(...middle(at));
}

/** Words stand there when more of a picture than this is lit, in percent. A page still loading is black through and through, whatever colours it will have. */
const WORDS_LIT = 3;
const lit = async (picture: string): Promise<number> => (await ask<{ lit: number }>({ do: "ink", path: picture })).lit;

// While another app is in full screen, macOS lists none of Tilth's windows for VoiceOver, though they are there. What stands at one place can still be
// asked for, and the places are known from the desktop: from the middle of the window, since the widget's size is fixed and the overlay's words are centred.
const stood = new Map<string, [number, number]>();
function remember(what: string, at: Box, w: Box): void {
  const [[x, y], [mx, my]] = [middle(at), middle(w)];
  stood.set(what, [x - mx, y - my]);
}
/** Where `what` is in `w`, and a line in the log on whether macOS says that it is `name` that stands there. */
async function placed(what: string, name: RegExp, role: RegExp, w: Box): Promise<[number, number]> {
  const off = stood.get(what);
  assert.ok(off, `${what} was seen on the desktop, so its place is known`);
  const [mx, my] = middle(w);
  const at: [number, number] = [mx + off[0], my + off[1]];
  const { pid } = await tilth();
  let [by, there] = ["", "nothing"];
  await until(what, 4, async () => {
    for (const whom of [undefined, pid]) {
      try {
        // The thing there, then what holds it, up to its window.
        const found = await ask<Node[]>({ do: "at", x: at[0], y: at[1], pid: whom });
        if (found.some((n) => is(n, name, role))) by = whom === undefined ? "the system" : "Tilth";
        there = found.map((n) => [n.role, ...called(n).slice(0, 1)].join(" ")).join(" < ");
      } catch (e) {
        there = words(e);
      }
      if (by) return true;
    }
    return false;
  }).catch(() => null);
  const where = at.map(Math.round).join(",");
  console.log(by ? `${what} is at ${where}, by name (asked of ${by})` : `::warning::${what} should be at ${where}, and macOS does not name it there: ${there.slice(0, 300)}`);
  return at;
}

// ---- the Dock ----

/** Tilth's tiles in the Dock, and whether each has the dot of a running app. */
async function tiles(): Promise<boolean[]> {
  const items = (await seen("windows", Number(run("/usr/bin/pgrep", "-n", "-x", "Dock")))).filter((n) => n.role === "AXDockItem");
  assert.ok(items.length > 3, `the Dock can be read: ${items.length} tiles`);
  const dots: boolean[] = [];
  for (const n of items.filter((i) => is(i, /^Tilth$/))) dots.push(Boolean(await ask({ do: "attribute", i: n.i, name: "AXIsApplicationRunning" })));
  return dots;
}
const inDock = (dots: boolean[]): string => `${dots.length} Tilth tile(s) in the Dock, ${dots.filter(Boolean).length} with a dot`;
/** The same for the log, where it fails nothing. */
const dockNow = (): Promise<string> => tiles().then(inDock, words);
async function oneTile(when: string): Promise<void> {
  let last: boolean[] = [];
  await until("one tile", 6, async () => (last = await tiles()).length === 1 && last[0]).catch((e) => {
    throw new Error(`${when}: ${inDock(last)} (${words(e)})`);
  });
  ok(`${when}, the Dock has one Tilth tile`);
}

/** macOS's icon service: the part of this user and the part of the system. */
const ICON_SERVICE = ["iconservicesagent", "iconservicesd"];
/** The apps whose icon macOS does not give within 15 s. */
function iconless(apps: string[]): string[] {
  return apps.filter((app) => {
    const at = Date.now();
    let got = "";
    try {
      got = execFileSync(handPath, ["--icon", app], { encoding: "utf8", timeout: 15_000, killSignal: "SIGKILL" }).trim();
    } catch (e) {
      got = words(e).slice(0, 120);
    }
    const drawn = Number(got) > 0;
    console.log(`the icon of ${basename(app)}: ${drawn ? `${got} bytes` : `none (${got})`} after ${((Date.now() - at) / 1000).toFixed(1)} s`);
    return !drawn;
  });
}
/**
 * On GitHub's Intel Macs with macOS 26 the icon service never answers, not even for Apple's own apps, and starting it again does not help. The Dock and
 * every app that then needs an icon, for the Apple menu's recent items say, wait for it for good, and Tilth with them. Asked before Tilth is ever started,
 * so that such a Mac is not taken for a fault of Tilth's, and Tilth's own icon is known to be drawn. Gives whether anything can be used on this Mac.
 */
function iconsAnswer(): boolean {
  // Apple's own first, then one that has no icon, then Tilth's: the first that gets no answer says whose fault it is.
  const apple = "/System/Applications/TextEdit.app";
  const none = iconless([apple, join(desks, "Essay.app"), appPath]);
  assert.ok(none.includes(apple) || !none.includes(appPath), "macOS draws TextEdit's icon and not Tilth's");
  return !none.includes(apple);
}

const since = (at: number): string => `${((Date.now() - at) / 1000).toFixed(1)} s`;

/** Tilth in front with its garden open, started or brought back as a click on it in Finder or Launchpad does. */
async function openGarden(): Promise<Win> {
  run("/usr/bin/open", appPath);
  const w = await until("the garden's window is on screen", 30, garden);
  await until("Tilth is in front", 10, async () => (await front())?.bundle === BUNDLE);
  return w;
}

/** Quits as a person does, and waits for the copy that ran to be gone. */
async function quitTilth(): Promise<void> {
  await openGarden();
  const { pid } = await tilth();
  await press(KEY.Q, "cmd");
  await until("Cmd+Q ends Tilth", 12, async () => !(await copies()).some((c) => c.pid === pid));
}

/** Opens a panel from the rail, and takes the pointer off the rail, so that the sidebar it slides out goes again. */
async function openPanel(name: string): Promise<void> {
  const w = await openGarden();
  if (await reads(new RegExp(`^Close ${name}$`))) return;
  await clickOn(new RegExp(`^${name}$`), BUTTON, 10, { x: w.x, y: w.y, w: 80, h: w.h });
  await ask({ do: "move", x: w.x + w.w - 40, y: w.y + w.h / 2 });
  await until(`${name} opens`, 8, () => reads(new RegExp(`^Close ${name}$`)));
  await sleep(700);
}

// ---- the other apps ----

interface DeskState {
  title: string;
  active: boolean;
  key: boolean;
  full: boolean;
  /** On its way into full screen or back. */
  moving: boolean;
  text: string;
  /** Its window's number, as the list of windows has it. */
  window: number;
}
/** One of the two other apps: a window to type in whose title this sets. */
class Desk {
  readonly name: string;
  private readonly folder: string;
  private order: { title: string; full: boolean } = { title: "Notes", full: false };
  constructor(name: string) {
    this.name = name;
    this.folder = join(desks, name);
    mkdirSync(this.folder, { recursive: true });
    this.write();
  }
  private write(): void {
    writeFileSync(join(this.folder, "order.json"), JSON.stringify(this.order));
  }
  get running(): boolean {
    return existsSync(join(this.folder, "state.json"));
  }
  state(): DeskState {
    return JSON.parse(readFileSync(join(this.folder, "state.json"), "utf8")) as DeskState;
  }
  async set(order: Partial<{ title: string; full: boolean }>): Promise<void> {
    this.order = { ...this.order, ...order };
    this.write();
    await until(`${this.name} is as asked: ${JSON.stringify(this.order)}`, 12, () => {
      const s = this.state();
      return s.title === this.order.title && s.full === this.order.full && !s.moving;
    });
  }
  /** Its window, if that is on screen: told by its number, because macOS shows others of this app's on the way into full screen and back. */
  async window(): Promise<Win | undefined> {
    const { window } = this.state();
    return (await windowsOf()).find((w) => w.id === window && w.owner === this.name && w.shown);
  }
  /** Brings it to the front, starting it the first time. */
  async use(): Promise<void> {
    run("/usr/bin/open", "-a", join(desks, `${this.name}.app`), "--args", "--desk", this.folder);
    await until(`${this.name} is in front with the keyboard`, 15, async () => (await front())?.bundle === `test.${this.name.toLowerCase()}` && this.state().key);
  }
  /** Fails unless this app is in front and what is typed lands in it. */
  async keeps(what: string): Promise<void> {
    assert.equal((await front())?.bundle, `test.${this.name.toLowerCase()}`, `${what}: ${this.name} is still the app in front`);
    const mark = `k${Math.floor(Math.random() * 1e6)}`;
    await typeText(mark);
    await until(`${what}: what is typed goes to ${this.name}`, 4, () => this.state().text.endsWith(mark));
  }
}
const essay = new Desk("Essay");
const discord = new Desk("Discord");

const hotkey = (): Promise<boolean> => press(KEY.G, "cmd", "opt");
/** Ends whatever session is open. The hotkey takes over from a tracked one first. */
async function noSession(): Promise<void> {
  for (let i = 0; i < 3 && openSession(); i++) {
    const was = openSession()?.id;
    await hotkey();
    await until("the hotkey changes the session", 8, () => openSession()?.id !== was);
  }
  assert.equal(openSession(), undefined, "no session is open");
}
async function studying(): Promise<Session> {
  const now = openSession();
  if (now?.source === "manual") return now;
  await hotkey();
  return until("a session is started", 8, () => {
    const s = openSession();
    return s?.source === "manual" && s;
  });
}

// ---- the menu bar ----

/** Opens Tilth's menu in the menu bar with the mouse, and gives its entries. */
async function openMenu(): Promise<Placed[]> {
  const icon = await until("Tilth's icon is in the menu bar", 10, async () => (await seen("extras")).find((n): n is Placed => n.depth > 0 && (n.w ?? 0) > 0 && n.x !== undefined));
  await click(...middle(icon));
  return until("the menu opens", 6, async () => {
    const all = [...(await seen("extras")), ...(await seen())];
    const items = all.filter((n): n is Placed => n.role === "AXMenuItem" && n.x !== undefined && (n.w ?? 0) > 0 && called(n).length > 0);
    return items.some((n) => is(n, /^Open garden$/)) && items;
  });
}
async function choose(name: RegExp): Promise<void> {
  const item = (await openMenu()).find((n) => is(n, name));
  assert.ok(item, `the menu has ${name}`);
  await sleep(200);
  await click(...middle(item));
}

// ---- what it costs ----

/** Tilth's own process and the web view's, which the system starts for it. */
async function family(): Promise<number[]> {
  const { pid } = await tilth();
  const web = run("/bin/ps", "-axo", "pid=,comm=")
    .split("\n")
    .filter((l) => l.includes("com.apple.WebKit"))
    .map((l) => Number.parseInt(l, 10));
  const whose = web.length > 0 ? await ask<number[]>({ do: "responsible", pids: web }) : [];
  return [pid, ...web.filter((_, i) => whose[i] === pid)];
}
/** Seconds of processor time and MB of memory used by these processes. */
function used(pids: number[]): { cpu: number; mb: number; count: number } {
  const lines = (attempt("/bin/ps", "-o", "cputime=,rss=", "-p", pids.join(",")) ?? "").split("\n").filter(Boolean);
  let [cpu, mb] = [0, 0];
  for (const line of lines) {
    const [time = "0", kb = "0"] = line.trim().split(/\s+/);
    cpu += time.split(/[:-]/).reduce((sum, part) => sum * 60 + Number(part), 0);
    mb += Number(kb) / 1024;
  }
  return { cpu, mb, count: lines.length };
}
/** The share of one processor core used while `work` runs, in percent. */
async function cost(work: () => Promise<void>): Promise<{ percent: number; mb: number; count: number }> {
  const pids = await family();
  const [from, at] = [used(pids), Date.now()];
  await work();
  const to = used(pids);
  return { percent: (100 * (to.cpu - from.cpu)) / ((Date.now() - at) / 1000), mb: to.mb, count: to.count };
}

// ---- macOS's privacy settings ----

const TCC = "/Library/Application Support/com.apple.TCC/TCC.db";
/** The permission Tilth asks for, and the one it asked for before. */
type Service = "Accessibility" | "ScreenCapture";
/**
 * Gives Tilth a permission or takes it away, by writing what its switch in System Settings makes macOS write. GitHub's Macs run without the lock Apple
 * puts on this file. The program that keeps the permissions (tccd) is started again to read it, and what it tells after a change is told for it.
 */
function permit(what: Service, on: boolean): boolean {
  const [now, value] = [Math.floor(Date.now() / 1000), on ? 2 : 0];
  const row = `service = 'kTCCService${what}' AND client = '${BUNDLE}'`;
  const sql = `UPDATE access SET auth_value = ${value}, auth_reason = 4 WHERE ${row};
    INSERT INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier, flags, last_modified)
      SELECT 'kTCCService${what}', '${BUNDLE}', 0, ${value}, 4, 1, 'UNUSED', 0, ${now} WHERE NOT EXISTS (SELECT 1 FROM access WHERE ${row});`;
  try {
    run("sudo", "-n", "/usr/bin/sqlite3", TCC, sql);
    const kept = run("sudo", "-n", "/usr/bin/sqlite3", TCC, `SELECT auth_value FROM access WHERE ${row}`);
    attempt("sudo", "-n", "/usr/bin/killall", "tccd");
    attempt("/usr/bin/notifyutil", "-p", "com.apple.tcc.access.changed");
    return kept === String(value);
  } catch (e) {
    console.log(`The permission could not be changed: ${words(e)}`);
    return false;
  }
}
const NOT_GIVEN = "this Mac does not let a script give the permission, so window titles are tested only without it";

/** The programs that show macOS's own questions. */
const ASKERS = ["UserNotificationCenter", "universalAccessAuthWarn", "CoreServicesUIAgent", "SecurityAgent"];
const questions = async (): Promise<Win[]> => (await windowsOf()).filter((w) => w.shown && ASKERS.includes(w.owner) && w.w > 100 && w.h > 60);
/** Closes what macOS showed. A question left open keeps the keyboard, so every app behind it is in front without being typed in. */
const closeQuestions = (): void => {
  for (const name of [...ASKERS.slice(0, 3), "System Settings"]) attempt("/usr/bin/killall", name);
};

// ---- the steps ----

const failed: string[] = [];
let picture = 0;

/** How busy this Mac is, and where macOS's icon service and Dock and Tilth stand: once at the first failure, and once more when Tilth answers nothing at all. */
let sampled = 0;
const say = (what: string, text: string | null): void => console.log(`::group::${what}\n${text ?? "no answer"}\n::endgroup::`);
/** Where a program stands. As root: macOS lets nobody else look into the Dock, or into an app signed as Tilth is. */
function sample(name: string): void {
  const text = attempt("sudo", "-n", "/usr/bin/sample", name, "1", "-mayDie", "-file", "/dev/stdout");
  say(`Where ${name} stands`, text && text.split("\n").slice(0, 110).map((l) => l.slice(0, 260)).join("\n"));
}
function stuck(): void {
  sampled++;
  if (sampled === 1) say("The busiest programs", attempt("/usr/bin/top", "-l", "2", "-n", "12", "-o", "cpu", "-stats", "pid,command,cpu,mem,state"));
  for (const name of [...ICON_SERVICE, "Dock", "tilth"]) sample(name);
}

async function evidence(name: string): Promise<void> {
  shot(`failed-${++picture}-${name.toLowerCase().replace(/[^a-z]+/g, "-").slice(0, 40)}`);
  const tell = async (what: string, get: () => unknown): Promise<void> => {
    try {
      console.log(`  ${what}: ${JSON.stringify(await get())}`);
    } catch (e) {
      console.log(`  ${what}: ${words(e)}`);
    }
  };
  await tell("in front", front);
  await tell("its windows on screen", async () => {
    const app = await front();
    return app && (await windowsOf(app.pid)).filter((w) => w.shown).map((w) => [w.id, w.layer, w.title, w.x, w.y, w.w, w.h]);
  });
  await tell("Tilth", copies);
  await tell("Tilth's windows", async () => (await own()).filter((w) => w.shown || w.w >= 200));
  await tell("macOS asks", questions);
  await tell("the Dock", dockNow);
  await tell("session", openSession);
  await tell("idle", () => ask({ do: "idle" }));
  if (sampled === 0) stuck();
  try {
    const nodes = await seen();
    if (nodes.length === 0 && sampled < 2 && (await copies()).length > 0) stuck();
    console.log(`::group::What VoiceOver sees (${nodes.length})`);
    for (const n of nodes.slice(0, 250)) {
      const at = n.x === undefined ? "" : ` @${Math.round(n.x)},${Math.round(n.y ?? 0)} ${Math.round(n.w ?? 0)}x${Math.round(n.h ?? 0)}`;
      console.log(`${"  ".repeat(Math.min(n.depth, 20))}${n.role ?? "?"}${n.subrole ? `/${n.subrole}` : ""} ${called(n).map((s) => JSON.stringify(s.slice(0, 80))).join(" ")}${at}`);
    }
    console.log("::endgroup::");
  } catch (e) {
    console.log(`  VoiceOver: ${words(e)}`);
  }
}

async function step(name: string, work: () => Promise<void>): Promise<boolean> {
  const from = Date.now();
  if (handGone || from - began > ENOUGH_MS) {
    failed.push(name);
    console.log(`::error::${name}: not tried, ${handGone ? "mac-hand is gone" : "out of time"}`);
    return false;
  }
  try {
    await work();
    console.log(`--  ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
    return true;
  } catch (e) {
    failed.push(name);
    console.log(`::error::${name}: ${words(e)}`);
    await evidence(name);
    // Nothing of this step stays in the next one's way.
    closeQuestions();
    await press(KEY.escape).catch(() => null);
    for (const desk of [essay, discord]) if (desk.running) await desk.set({ title: "Notes", full: false }).catch(() => null);
    // An overlay goes with its session.
    if (await overlay().catch(() => undefined)) await noSession().catch(() => null);
    return false;
  }
}

/** Whether Tilth may read window titles, once that has been given. */
let titles = false;
/** When the copy that Rules started was first seen running. */
let restarted = 0;

let icons = true;
await step("The hand works", async () => {
  const may = await ask<{ control: boolean; screen: boolean }>({ do: "allowed" });
  console.log(`mac-hand may use the mouse and keyboard: ${may.control}, see window titles: ${may.screen}; screen ${JSON.stringify(await ask({ do: "screen" }))}`);
  assert.ok(may.control, "macOS lets this script use the mouse, the keyboard and the accessibility tree");
  // Before Tilth is ever started, so that a Dock that does not answer is known to be this Mac's own trouble.
  console.log(`the Dock before Tilth: ${await dockNow()}`);
  icons = iconsAnswer();
  // Which of the system's idle clocks this script's input counts for: the tracker is idle, and nothing works, if its clock is not one of them.
  for (const how of ["mouse", "active", "driver"]) {
    const before = await ask({ do: "idle" });
    const after = await ask({ do: "nudge", how });
    console.log(`idle seconds before and after "${how}": ${JSON.stringify(before)} ${JSON.stringify(after)}`);
    await sleep(1200);
  }
});

if (!icons) {
  for (const name of ICON_SERVICE) sample(name);
  await ask({ do: "end" }).catch(() => null);
  console.log("::error::This Mac's icon service does not answer, for TextEdit either, so no app can be used on it. Nothing was tried.");
  process.exit(1);
}

const started = await step("The first start", async () => {
  const at = Date.now();
  run("/usr/bin/open", appPath);
  await until("Tilth runs", 30, async () => (await copies()).length > 0);
  const w = await until("the window shows", 30, garden);
  console.log(`the first start shows its window after ${since(at)}`);
  await until("Tilth is in front", 10, async () => (await front())?.bundle === BUNDLE);
  assert.equal((await tilth()).policy, "regular", "it has a Dock icon");
  const room = (await ask<{ free: Box }>({ do: "screen" })).free;
  assert.ok(w.y >= room.y - 1 && w.y + w.h <= room.y + room.h + 1, `the window ${JSON.stringify(w)} is inside the screen's free part ${JSON.stringify(room)}`);
  ok(`the first start shows the window in front, ${w.w} x ${w.h}, with a Dock icon`);
  await until("VoiceOver reads the page", 25, () => reads(/^What are you studying for\?$/));
  shot("first-start");
  ok("onboarding asks for subjects, and VoiceOver reads it");
});

if (started) {
  await step("The title bar", async () => {
    const w = await openGarden();
    const strip = shot("title-bar", { x: w.x, y: w.y + 2, w: w.w, h: 24 });
    assert.ok(strip, "the title bar can be pictured");
    const { mean } = await ask<{ mean: number }>({ do: "ink", path: strip });
    assert.ok(mean < 30, `the title bar is dark: ${mean.toFixed(0)} % of white`);
    ok(`the title bar is dark, ${mean.toFixed(0)} % of white`);
  });
  await step("The Dock after the first start", () => oneTile("after the first start"));
}

if (started) {
  await step("Onboarding", async () => {
    await clickOn(/^Add a subject$/, FIELD);
    for (const name of ["Economics", "Chinese B"]) {
      await typeText(name);
      await press(KEY.enter);
    }
    await until("two subjects are in the list", 8, async () => (await seen()).filter((n) => is(n, /^Subject name$/, FIELD)).length === 2);
    const steps = { apps: /^Which apps count as study\?$/, titles: /^Open System Settings$/, login: /^Launch Tilth at login\?$/, tour: /^Your tree$/ };
    const passed: string[] = [];
    await clickOn(/^Next$/);
    while (!passed.includes("tour") && passed.length < 6) {
      const at = await until(`the step after ${passed.at(-1) ?? "subjects"}`, 20, async () => {
        const nodes = await seen();
        return (Object.keys(steps) as (keyof typeof steps)[]).find((k) => !passed.includes(k) && nodes.some((n) => is(n, steps[k])));
      });
      passed.push(at);
      shot(`onboarding-${passed.length}-${at}`);
      if (at === "titles") {
        assert.ok(await reads(/Accessibility/), "the step says what macOS calls the permission");
        await clickOn(/^Not now$/);
      } else if (at === "login") {
        assert.ok(!existsSync(AGENT), "nothing is set to start at login before the step is confirmed");
        await clickOn(/^(Next|Done)$/);
      } else if (at === "apps") await clickOn(/^Next$/);
    }
    assert.deepEqual(passed, ["apps", "login", "titles", "tour"], "the steps come in their order");
    await clickOn(/^Next$/);
    await until("the tour goes on", 6, () => reads(/^Start here$/));
    await press(KEY.escape);
    await until("Escape ends the tour", 6, async () => !(await reads(/^Start here$/)));
    assert.deepEqual(rows<{ name: string }>("SELECT name FROM subjects WHERE deleted_at IS NULL ORDER BY sort").map((r) => r.name), ["Economics", "Chinese B"]);
    assert.equal(setting("onboarded"), "1");
    ok("onboarding makes two subjects by keyboard and mouse, asks about login and window titles, and the tour follows");
  });
}

await step("Launch at login", async () => {
  await until("the login entry is there", 5, () => existsSync(AGENT));
  const entry = JSON.parse(run("/usr/bin/plutil", "-convert", "json", "-o", "-", AGENT)) as { ProgramArguments?: string[]; RunAtLoad?: boolean };
  const line = entry.ProgramArguments ?? [];
  assert.ok(line[0]?.startsWith(`${appPath}/`) && line.includes("--hidden"), `it runs this Tilth, hidden: ${line.join(" ")}`);
  assert.equal(entry.RunAtLoad, true);
  ok("onboarding sets launch at login, as an entry of this user's");
});

await step("The garden", async () => {
  const w = await openGarden();
  await sleep(7500); // Its opening takes about 4 s, from the first frame drawn; the garden is whole well before this.
  shot("garden", w);
  // Only where the island lies, between the rail and the composer: those two are light whether or not the garden is drawn.
  const path = shot("garden-island", { x: w.x + 60, y: w.y + w.h * 0.62, w: w.w - 60, h: w.h * 0.38 - 86 });
  assert.ok(path, "the window can be pictured");
  const share = await lit(path);
  assert.ok(share > 8, `the island is drawn: ${share.toFixed(1)} % of where it lies is lit`);
  const menus = (await seen("menubar")).flatMap(called);
  for (const entry of [/^About Tilth/, /^Settings/, /^Hide Tilth/, /^Quit Tilth/, /^Edit$/, /^Window$/]) {
    assert.ok(menus.some((m) => entry.test(m)), `the app's menus have ${entry}: ${menus.join(" | ")}`);
  }
  ok(`the island is drawn (${share.toFixed(1)} % of where it lies is lit), and the app has its menus`);
});

await step("Without the permission", async () => {
  await essay.use();
  await essay.set({ title: "Essay - Google Docs" });
  for (let i = 0; i < 6; i++) {
    await nudge();
    await sleep(2000);
  }
  assert.equal(openSession(), undefined, "a title that cannot be read starts nothing");
  ok("with no permission a study title is not seen, and nothing breaks");
});

await step("Start and the hotkey", async () => {
  await openGarden();
  await noSession();
  await clickOn(/^What are you studying\?$/, FIELD);
  await typeText("Economics");
  await clickOn(/^Start$/);
  const mine = await until("Start starts a session", 8, openSession);
  assert.deepEqual([mine.source, mine.subject], ["manual", "Economics"]);
  await until("the bar has a Stop", 6, async () => (await seen()).some((n) => is(n, /^Stop$/, BUTTON)));
  await essay.use();
  const typed = essay.state().text;
  await hotkey();
  await until("Cmd+Opt+G stops it", 8, () => openSession() === undefined);
  await hotkey();
  const again = await until("Cmd+Opt+G starts one", 8, openSession);
  assert.equal(again.subject, "Economics", "it starts the subject studied last");
  assert.equal(essay.state().text, typed, "the hotkey types nothing into the other app");
  await essay.keeps("after the hotkey");
  ok("Start works, and Cmd+Opt+G stops and starts a session from another app");
});

const BACK = /^Back to work$/;
const ALLOW = /^Allow 5 min$/;
/** Waits for the overlay over `desk`, checks that the keyboard stays there, and answers it with one click. */
const covers = (w: Box, room: Box): boolean => w.x <= room.x + 2 && w.y <= room.y + 2 && w.x + w.w >= room.x + room.w - 2 && w.y + w.h >= room.y + room.h - 2;
async function blocked(desk: Desk, label: string, answer: { button: RegExp; response: string }, name: string, before: string | undefined, full = false): Promise<void> {
  await awake("the overlay comes up", 25, overlay);
  let room = (await ask<{ free: Box }>({ do: "screen" })).free;
  if (full) {
    const theirs = (await windowsOf((await front())!.pid)).filter((w) => w.shown && w.layer === 0).sort((a, b) => b.w * b.h - a.w * a.h)[0];
    assert.ok(theirs, "the full-screen app has a window");
    room = theirs;
  }
  // An app blocked by its name brings the overlay up while it is still on its way to full screen, and then the overlay follows it.
  const cover = await until(`the overlay covers ${full ? "the full-screen app" : "the free part of the screen"} ${JSON.stringify(room)}`, full && !titles ? 10 : 1, async () => {
    const w = await overlay();
    return w && covers(w, room) && w;
  });
  const says = new RegExp(`^${label} is on the blocklist$`);
  let at: [number, number];
  if (full) {
    await placed("The overlay's reason", says, /./, cover);
    at = await placed(`The overlay's ${String(answer.button)}`, answer.button, BUTTON, cover);
  } else {
    remember("The overlay's reason", await thing(says, /./, 8, cover), cover);
    for (const button of [BACK, ALLOW]) remember(`The overlay's ${String(button)}`, await thing(button, BUTTON, 6, cover), cover);
    at = middle(await thing(answer.button, BUTTON, 6, cover));
  }
  await desk.keeps("under the overlay");
  shot(name);
  await click(...at);
  await until("one click answers the overlay", 5, async () => !(await overlay()));
  const row = lastBlock();
  assert.ok(row && row.id !== before, "the blocked attempt is in the log");
  assert.deepEqual([row.label, row.response], [label, answer.response]);
  await desk.keeps("after the overlay");
}

await step("Lock-in over a window", async () => {
  await studying();
  const before = lastBlock()?.id;
  await discord.use();
  await blocked(discord, "Discord", { button: BACK, response: "back" }, "overlay", before);
  await essay.use();
  ok("a rule on an app's name brings the overlay without the permission, the keyboard stays where it was, and Back to work answers the first click");
});

await step("Hidden for a minute", async () => {
  const w = await openGarden();
  const root = await until("VoiceOver sees the window", 8, bigWindow);
  const red = await ask<Partial<Box> | null>({ do: "attribute", i: root.i, name: "AXCloseButton" });
  assert.ok(red?.x !== undefined && red.y !== undefined && red.w !== undefined && red.h !== undefined, "the window has a red button");
  await click(red.x + red.w / 2, red.y + red.h / 2);
  await until("the red button closes the window", 8, async () => !(await garden()));
  await until("the Dock icon goes", 5, async () => (await tilth()).policy === "accessory");
  ok(`the red button (window ${w.w} x ${w.h}) hides Tilth to the menu bar, and its Dock icon goes`);
  await essay.set({ title: "Notes" });
  await essay.use();
  await noSession();
  const mine = await studying();
  const spent = await cost(async () => {
    for (let i = 0; i < 13; i++) {
      await nudge();
      await sleep(5000);
    }
  });
  await noSession();
  const done = session(mine.id);
  const wall = Math.round(((done.ended_at ?? 0) - done.started_at) / 1000);
  // The first look is up to 5 s in, and the last one up to 5 s before the end.
  assert.ok(done.longest_run_s >= wall - 13, `${done.longest_run_s} s of the ${wall} s were counted in one run`);
  ok(`hidden behind another app, ${done.longest_run_s} of ${wall} s were counted in one unbroken run, so macOS did not slow the tracker down`);
  ok(`hidden, Tilth uses ${spent.percent.toFixed(1)} % of a core and ${spent.mb.toFixed(0)} MB in ${spent.count} processes`);
  assert.ok(spent.percent < 10, "a hidden garden is not drawn");
  // macOS may keep the tile, without its dot, among its recent apps.
  console.log(`closed to the menu bar: ${await dockNow()}`);
});

await step("The menu bar", async () => {
  await essay.use();
  await noSession();
  const items = await openMenu();
  const names = items.flatMap((n) => called(n).slice(0, 1));
  shot("menu");
  assert.match(names[0] ?? "", /^Tilth: \d+:\d\d of \d+:\d\d today$/, names.join(" | "));
  for (const entry of [/^Start Economics$/, /^Open garden$/, /^Show widget$/, /^Quit/]) assert.ok(names.some((n) => entry.test(n)), `${entry} is in ${names.join(" | ")}`);
  const start = items.find((n) => is(n, /^Start Economics$/));
  await click(...middle(start!));
  await until("Start in the menu starts a session", 8, () => openSession()?.source === "manual");
  await choose(/^Show widget$/);
  const small = await until("the widget shows", 12, widget);
  await sleep(2500);
  await essay.keeps("beside the widget");
  shot("widget");
  const again = await openMenu();
  assert.ok(again.some((n) => is(n, /^Tilth: Economics 0:0\d$/)) && again.some((n) => is(n, /^Stop$/)), "in a session the menu says so");
  assert.ok(again.find((n) => is(n, /^Show widget$/))?.mark, "Show widget is ticked");
  await click(...middle(again.find((n) => is(n, /^Open garden$/))!));
  await until("Open garden brings the window back in front", 10, async () => (await garden()) && (await front())?.bundle === BUNDLE);
  assert.equal((await tilth()).policy, "regular", "the Dock icon is back");
  await press(KEY.W, "cmd");
  await until("Cmd+W closes it again", 8, async () => !(await garden()) && (await tilth()).policy === "accessory");
  assert.ok(await widget(), `the widget stays, at layer ${small.layer}`);
  ok("the menu bar's menu has its entries, starts a session, shows the widget, which never takes the keyboard, and opens the garden");
});

await step("The Dock after hiding", async () => {
  await openGarden();
  await oneTile("after hiding and coming back");
});

/** Whether the open Rules panel says that window titles can be read, or that they cannot, with the button that asks macOS. */
const titlesRow = async (on: boolean): Promise<boolean> => {
  const nodes = await seen();
  return nodes.some((n) => is(n, /^Window titles/)) && nodes.some((n) => is(n, /^Open System Settings$/, BUTTON)) !== on;
};
/** Presses Open System Settings in the Rules panel, and waits for what macOS shows for it. */
async function askMacOS(name: string): Promise<void> {
  const { pid } = await tilth();
  const others = async (): Promise<Win[]> => (await windowsOf()).filter((w) => w.shown && w.pid !== pid && w.owner !== "Window Server" && w.w >= 200 && w.h >= 100);
  const before = new Set((await others()).map((w) => w.id));
  await clickOn(/^Open System Settings$/);
  const shown = await until("macOS asks, or opens System Settings", 20, async () => {
    const news = (await others()).filter((w) => !before.has(w.id));
    return news.length > 0 && news;
  });
  await sleep(2500);
  shot(name);
  console.log(`macOS shows a window of ${shown.map((w) => w.owner).join(", ")}`);
}
/** Presses Restart Tilth in the Rules panel, and waits for the new copy and its window. */
async function restartFromRules(): Promise<void> {
  const { pid } = await tilth();
  const at = Date.now();
  await clickOn(/^Restart Tilth$/);
  await until("Tilth starts again by itself", 25, async () => {
    const all = await copies();
    return all.length === 1 && all[0]!.pid !== pid;
  });
  restarted = Date.now();
  await until("with its window", 20, garden);
  console.log(`the restart from Rules shows its window ${since(at)} after the click`);
}

await step("Asking for the permission, and Restart", async () => {
  await noSession();
  await openPanel("Rules");
  await until("Rules says window titles are off", 10, () => titlesRow(false));
  await askMacOS("permission");
  closeQuestions();
  const was = await openGarden();
  // The way out for a Mac on which a running Tilth does not see the permission.
  await restartFromRules();
  await sleep(1000);
  const now = await garden();
  assert.ok(now, "the window stays");
  assert.deepEqual([now.x, now.y, now.w, now.h].map(Math.round), [was.x, was.y, was.w, was.h].map(Math.round), "the window comes back where it was, and as large");
  ok("the Rules panel asks macOS for the permission and restarts Tilth");
});

await step("Tracking after the restart", async () => {
  assert.ok(restarted > 0, "Tilth was started again");
  await openPanel("Rules");
  const left = (restarted + 8000 - Date.now()) / 1000;
  await until("Rules says that the tracker reads the app in front", Math.max(1, left), async () => {
    const nodes = await seen();
    return nodes.some((n) => is(n, /^Reads the app in front/)) && !nodes.some((n) => is(n, /^Not available on this computer/));
  });
  ok(`${since(restarted)} after the restart, Rules says that the tracker reads the app in front`);
});

await step("The Dock after the restart", async () => {
  await openGarden();
  await oneTile("after the restart from Rules");
});

/** Waits for the tracker to open a session by itself for a study title in Essay. */
async function tracked(): Promise<Session> {
  await noSession();
  await essay.use();
  await essay.set({ title: "Essay - Google Docs" });
  return awake("the tracker opens a session for a study title", 20, () => {
    const s = openSession();
    return s?.source === "auto" && s;
  });
}

await step("Screen Recording from before", async () => {
  if (!permit("ScreenCapture", true)) return skip(NOT_GIVEN);
  await quitTilth();
  await openPanel("Rules");
  await until("Rules says window titles are on", 12, () => titlesRow(true));
  await tracked();
  ok("a Tilth that was given Screen Recording before reads window titles with that alone");
});

await step("The permission while Tilth runs", async () => {
  await essay.set({ title: "Notes" });
  await noSession();
  // GitHub's Macs have always let a script do this. One that does not would leave every step below untested, so it is a failure.
  assert.ok(permit("ScreenCapture", false), NOT_GIVEN);
  await quitTilth();
  await openPanel("Rules");
  await until("Rules says window titles are off", 12, () => titlesRow(false));
  // Said only where they were on before, as with the step above.
  console.log(`Rules says that macOS took the permission back: ${await reads(/^Off\. macOS took this permission back/)}`);
  await askMacOS("permission-again");
  closeQuestions();
  await openGarden();
  const { pid } = await tilth();
  const on = (seconds: number): Promise<boolean> => until("Rules says window titles are on", seconds, () => titlesRow(true)).catch(() => false);
  // Turned on for the first time, the switch tells the apps before macOS has written the permission down, about a second before. A look of the tracker's
  // in between makes the running Tilth keep the old answer, and nothing tells it again. A second is hit by some looks only, so here it is longer than
  // the 5 s from one look to the next, which makes it the worst that can happen.
  await ask({ do: "announce" });
  await sleep(6500);
  assert.ok(await titlesRow(false), "nothing is given yet");
  assert.ok(permit("Accessibility", true), NOT_GIVEN);
  const at = Date.now();
  // On in Rules is macOS's word for it. The user gives the permission for the titles, so this Tilth must also get one out of another app.
  const titled = (): Promise<boolean> => tracked().then(() => true).catch(() => false);
  const said = (await on(20)) && since(at);
  shot("rules");
  if (said && (await titled())) {
    assert.equal((await tilth()).pid, pid, "it is the same Tilth");
    titles = true;
    await essay.set({ title: "Notes" });
    await noSession();
    return ok(`Accessibility given while Tilth runs shows in Rules ${said} later, and titles are read, with no restart, though Tilth was told of it before it was so`);
  }
  // Not seen. What does bring it is worth knowing, and the steps after this need it.
  const wrong = said ? `Rules said On after ${said}, but the running Tilth got no title out of another app` : "a running Tilth did not see the permission in 20 s";
  await ask({ do: "announce" });
  await openPanel("Rules");
  let what = "It did once it was told again, after the permission was written";
  if (!((await on(12)) && (await titled()))) {
    await noSession();
    await openPanel("Rules");
    // The button is there only while Rules says Off.
    const button = await titlesRow(false);
    await (button ? restartFromRules() : quitTilth());
    await openPanel("Rules");
    await until("Rules says window titles are on after a restart", 12, () => titlesRow(true));
    await tracked();
    what = `Told again it did not either, and ${button ? "Restart Tilth in Rules" : "quitting and opening it"} brought it`;
  }
  titles = true;
  throw new Error(`${wrong}. ${what}`);
});

await step("A second start", async () => {
  await openGarden();
  const { pid } = await tilth();
  const alone = async (): Promise<boolean> => (await copies()).map((c) => c.pid).join() === String(pid);
  run("/usr/bin/open", "-n", appPath);
  await sleep(4000);
  assert.ok(await alone(), "the first copy runs alone");
  // macOS may keep the second copy's tile among its recent apps.
  ok(`a second start leaves one copy running (${await dockNow()})`);

  await openGarden();
  await press(KEY.W, "cmd");
  await until("Cmd+W closes the garden", 8, async () => !(await garden()) && (await tilth()).policy === "accessory");
  await essay.use();
  const at = Date.now();
  run("/usr/bin/open", "-n", appPath);
  await until("a second start brings the closed garden back", 12, garden);
  console.log(`a second start brings the garden back after ${since(at)}`);
  await until("the second copy goes", 8, alone);
  await until("in front", 8, async () => (await front())?.bundle === BUNDLE);
  await until("with its Dock icon", 5, async () => (await tilth()).policy === "regular");
  await until("with its menus in the menu bar", 5, async () => (await ask<App | null>({ do: "menu-owner" }))?.bundle === BUNDLE);
  const menus = (await seen("menubar")).flatMap(called);
  assert.ok(menus.includes("Window") && menus.some((m) => /^Quit Tilth/.test(m)), `they are Tilth's own: ${menus.join(" | ")}`);
  shot("second-start");
  ok(`with the garden closed to the menu bar, a second start brings it back in front, with its Dock icon and its menus (${await dockNow()})`);
});

await step("The tracker", async () => {
  if (!titles) return skip("a session from a window title needs the permission");
  const auto = await tracked();
  assert.equal(auto.subject, null, "nothing sorts it, so it is Unsorted");
  ok("the tracker reads the title of the window in front and opens a session by itself");
});

// ---- the browsers ----

interface Browser {
  name: string;
  bundle: string;
  /** What `open` is given to start it on a page, with a profile of its own, so that no first-run page or question comes before the test's. */
  start(app: string, profile: string, url: string): string[];
}
/** No keychain, which macOS asks about, and no page that asks for a search engine. */
const EXTRA = ["--use-mock-keychain", "--disable-search-engine-choice-screen"];
const chromium = (app: string, profile: string, url: string): string[] => [
  ...["-n", "-a", app, "--args", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", ...EXTRA, url],
];
const FIREFOX_PREFS = [
  ...["browser.aboutwelcome.enabled", "browser.preonboarding.enabled", "browser.shell.checkDefaultBrowser", "datareporting.policy.dataSubmissionEnabled"].map((k) => [k, false]),
  ...["termsofuse.bypassNotification"].map((k) => [k, true]),
];
const BROWSERS: Browser[] = [
  { name: "Safari", bundle: "com.apple.Safari", start: (app, _, url) => ["-a", app, url] },
  { name: "Google Chrome", bundle: "com.google.Chrome", start: chromium },
  {
    name: "Firefox",
    bundle: "org.mozilla.firefox",
    start: (app, profile, url) => {
      writeFileSync(join(profile, "user.js"), FIREFOX_PREFS.map(([k, v]) => `user_pref("${k}", ${v});\n`).join(""));
      return ["-n", "-a", app, "--args", "-no-remote", "-profile", profile, url];
    },
  },
  { name: "Microsoft Edge", bundle: "com.microsoft.edgemac", start: chromium },
];

/** Every Mac has the first, and most people use the second: without either of them this proves nothing for them. */
const NEEDED = ["Safari", "Google Chrome"];
/** After this no other browser is begun, so that the steps that follow still get their time. */
const BROWSERS_MS = 4 * 60_000;
/** The tracker looks every 5 s, and the overlay is a new window with a page to load. */
const COVERED_S = 8;
/** A browser that has only just started may be too busy to say its title at one look, and then it is told at the next. */
const COLD_S = COVERED_S + 5;

/** Takes away the mark of a download, for which macOS asks before it opens an app the first time. GitHub's image has it on some of its browsers. */
function unmark(name: string, app: string): void {
  const marked = (): boolean => attempt("/usr/bin/xattr", "-p", "com.apple.quarantine", app) !== null;
  if (!marked()) return;
  attempt("sudo", "-n", "/usr/bin/xattr", "-dr", "com.apple.quarantine", app);
  console.log(`${name} was marked as a download: ${marked() ? "the mark stays, so macOS will ask" : "the mark is gone, so macOS does not ask"}`);
}
/** Says Open where macOS asks whether to open a download. */
async function openAnyway(): Promise<void> {
  for (const q of await questions()) {
    if (q.owner !== "CoreServicesUIAgent") continue;
    const open = (await seen("windows", q.pid)).find((n): n is Placed => is(n, /^Open$/, BUTTON) && n.x !== undefined && (n.w ?? 0) > 0);
    if (!open) continue;
    shot("open-question");
    console.log("macOS asks whether to open it, and the answer is Open");
    await click(...middle(open));
    await sleep(1000);
  }
}

await step("A blocked site in every browser", async () => {
  if (!titles) return skip("a site in a browser is told by its title, which needs the permission");
  const folder = join(desks, "browsers");
  mkdirSync(folder, { recursive: true });
  // One page that goes from a video to the site's home page, as YouTube's own does, by changing its title.
  const [VIDEO, HOME] = ["Lo-fi beats - YouTube", "YouTube"];
  let title = VIDEO;
  const site = createServer((asked, answer) => {
    const only = asked.url === "/title";
    answer.setHeader("Content-Type", `text/${only ? "plain" : "html"}; charset=utf-8`);
    answer.setHeader("Cache-Control", "no-store");
    const script = 'setInterval(async () => { document.title = await (await fetch("/title")).text(); }, 500);';
    answer.end(only ? title : `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><h1>A page to block</h1><script>${script}</script></html>`);
  });
  await new Promise<void>((done, fail) => site.once("error", fail).listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;

  const from = Date.now();
  const [blockedIn, skipped, wrong]: string[][] = [[], [], []];
  for (const { name, bundle, start } of BROWSERS) {
    const app = `/Applications/${name}.app`;
    if (!existsSync(app)) {
      (NEEDED.includes(name) ? wrong : skipped).push(`${name}: not installed`);
      continue;
    }
    if (Date.now() - from > BROWSERS_MS) {
      wrong.push(`${name}: not tried, out of time`);
      continue;
    }
    const slug = name.toLowerCase().replaceAll(" ", "-");
    const running = (): Promise<App[]> => ask({ do: "apps", bundle });
    /** The browser's window, if it is the app in front. Asked of the list of windows and not of the browser, so that Tilth is the first to ask it. */
    const window = async (): Promise<Win | undefined> => {
      const now = await front();
      return now?.bundle === bundle ? (await windowsOf(now.pid)).find((w) => w.shown && w.layer === 0 && w.w >= 300 && w.h >= 200) : undefined;
    };
    /** Waits for the overlay over the page whose title has just come into sight in a session, checks it and answers it. */
    const covered = async (page: string, seconds: number, before: string | undefined, answer: { button: RegExp; response: string }): Promise<string> => {
      const at = Date.now();
      const cover = await awake(`${page}: the overlay comes up`, seconds, overlay);
      const up = since(at);
      // At once, before anything slower is asked: the words in its middle, or the black screen of a page still loading.
      const middlePart = { x: cover.x + cover.w / 2 - 200, y: cover.y + cover.h / 2 - 110, w: 400, h: 220 };
      const early = shot(`first-look-${slug}-${page.replaceAll(" ", "-")}`, middlePart);
      const looked = since(at);
      const first = early && (await lit(early)) > WORDS_LIT ? "drawn" : "black";
      if (first === "black") wrong.push(`${name}: the overlay came up black over ${page}`);
      const reason = await thing(/^YouTube is on the blocklist$/, /./, 8, cover);
      // The window is there before its page: a picture taken now may be black, and so may be what the user sees.
      await until(`${page}: the overlay is drawn`, 6, async () => {
        const path = shot(`overlay-${slug}`, reason);
        return path && (await lit(path)) > WORDS_LIT;
      });
      const drawn = since(at);
      shot(`blocked-in-${slug}-${page.replaceAll(" ", "-")}`);
      const row = lastBlock();
      assert.ok(row && row.id !== before && row.label === "YouTube", `${page}: the blocked attempt is in the log: ${JSON.stringify(row)}`);
      assert.equal((await front())?.bundle, bundle, `${page}: the browser is still the app in front`);
      await click(...middle(await thing(answer.button, BUTTON, 6, cover)));
      await until(`${page}: one click answers the overlay`, 5, async () => !(await overlay()));
      assert.deepEqual([lastBlock()?.id, lastBlock()?.response], [row.id, answer.response], `${page}: the answer is in the log`);
      return `${page} covered after ${up}, ${first} in the first picture at ${looked}, its words read and drawn by ${drawn}`;
    };
    let were = new Set<number>();
    try {
      were = new Set((await running()).map((a) => a.pid));
      title = VIDEO;
      await essay.set({ title: "Notes" });
      await essay.use();
      // A session of its own for each: Back to work holds for 10 s and Allow 5 min for 5 minutes, but neither goes on into the next session.
      await noSession();
      await studying();
      const profile = join(folder, slug);
      mkdirSync(profile, { recursive: true });
      unmark(name, app);
      let before = lastBlock()?.id;
      const at = Date.now();
      // Not waited for: while macOS asks whether to open a download, `open` does not come back.
      spawn("/usr/bin/open", start(app, profile, url), { stdio: "ignore" }).on("error", () => {});
      await awake("it is in front with a window", 40, async () => (await openAnyway(), window()));
      const up = since(at);
      await awake("the video's title is in its window", 25, async () => (await window())?.title?.startsWith(VIDEO));
      const said = since(at);
      const video = await covered("a video", COLD_S, before, { button: BACK, response: "back" });

      await noSession();
      title = HOME;
      await awake("the home page's title is in its window", 10, async () => /^YouTube\b/.test((await window())?.title ?? ""));
      before = lastBlock()?.id;
      await studying();
      const home = await covered("the home page", COLD_S, before, { button: ALLOW, response: "allow5" });
      blockedIn.push(name);
      console.log(`${name}: its window after ${up} and the title after ${said}; ${video}; ${home}`);
    } catch (e) {
      const now = await front().catch(() => null);
      const shown = now ? await windowsOf(now.pid).catch(() => []) : [];
      wrong.push(`${name}: ${words(e)}`);
      console.log(`${name}: ${words(e)}; in front ${now?.name}, its windows ${JSON.stringify(shown.filter((w) => w.shown).map((w) => [w.title, w.w, w.h]))}`);
      shot(`not-blocked-in-${slug}`);
    }
    // Nothing of this browser stays in the next one's way.
    try {
      closeQuestions();
      const mine = async (): Promise<App[]> => (await running()).filter((a) => !were.has(a.pid));
      for (const a of await mine()) attempt("/bin/kill", String(a.pid));
      await until("it closes", 8, async () => (await mine()).length === 0).catch(async () => {
        for (const a of await mine()) attempt("/bin/kill", "-9", String(a.pid));
      });
      await essay.use();
      await noSession();
      await until("no overlay is left", 12, async () => (await nudge(), !(await overlay())));
    } catch (e) {
      wrong.push(`after ${name}: ${words(e)}`);
      shot(`left-by-${slug}`);
    }
  }
  site.close();
  site.closeAllConnections();
  for (const what of skipped) skip(`blocking in ${what}`);
  assert.deepEqual(wrong, [], "a page titled as YouTube's is blocked in every browser on this Mac");
  ok(`in a session the user started, a YouTube video and YouTube's home page are covered in ${blockedIn.join(", ")}`);
});

await step("The widget with the garden closed", async () => {
  await openGarden();
  await studying();
  if (!(await widget())) await choose(/^Show widget$/);
  const small = await until("the widget shows", 12, widget);
  await press(KEY.W, "cmd");
  await until("Cmd+W closes the garden", 8, async () => !(await garden()) && (await tilth()).policy === "accessory");
  await essay.use();
  assert.ok(await widget(), "the widget stays");
  try {
    remember("The widget's Stop", await thing(/^Stop$/, BUTTON, 10, small), small);
  } catch (e) {
    console.log(`Tilth answers VoiceOver: ${JSON.stringify(await ask({ do: "answers", pid: (await tilth()).pid }))}`);
    throw e;
  }
  await essay.keeps("beside the widget");
  ok("with the garden closed to the menu bar, VoiceOver still reads the widget");
});

await step("Over a full-screen app", async () => {
  // Without titles only the app whose name is blocked can bring the overlay.
  const desk = titles ? essay : discord;
  await openGarden();
  await press(KEY.W, "cmd");
  await until("Cmd+W closes the garden", 8, async () => !(await garden()));
  await desk.set({ title: "Notes" });
  await desk.use();
  // Taken before anything blocked is in front, because the tracker may look at once.
  let before = lastBlock()?.id;
  await studying();
  if (!(await widget())) await choose(/^Show widget$/);
  await desk.set({ full: true });
  await sleep(1500);
  if (titles) {
    const small = await until("the widget stands over the full-screen app", 6, widget);
    await desk.keeps("full screen, beside the widget");
    shot("widget-over-full-screen");
    await click(...(await placed("The widget's Stop", /^Stop$/, BUTTON, small)));
    await until("the widget's Stop answers the first click", 6, () => openSession() === undefined);
    await desk.keeps("after the widget's Stop");
    ok("the widget stands over a full-screen app and answers the first click, and the keyboard stays there");
    await studying();
    before = lastBlock()?.id;
    // The site's own home page: its title in Safari is the name alone.
    await desk.set({ title: "YouTube" });
  }
  await blocked(desk, titles ? "YouTube" : "Discord", { button: ALLOW, response: "allow5" }, "overlay-over-full-screen", before, true);
  assert.equal(desk.state().full, true, "the app is still in full screen");
  for (let i = 0; i < 12; i++) {
    await nudge();
    await sleep(1000);
    assert.ok(!(await overlay()), "Allow 5 min keeps the overlay away");
  }
  await noSession();
  await desk.set({ title: "Notes", full: false });
  ok("the overlay covers a full-screen app, on a site's home page too where titles are read, without taking the keyboard, and Allow 5 min keeps it away");
});

await step("The overlay follows an app to full screen", async () => {
  if (!titles) return skip("the step before allowed the app for 5 minutes, and saw the overlay follow it");
  await noSession();
  // A video this time. It also shows that Allow 5 min, pressed in the step before, went with its session.
  await essay.set({ title: "Lo-fi beats - YouTube" });
  await essay.use();
  await studying();
  await awake("the overlay comes up", 25, overlay);
  assert.equal(lastBlock()?.label, "YouTube");
  await essay.set({ full: true });
  const full = (await ask<{ full: Box }>({ do: "screen" })).full;
  await awake("the overlay covers the whole screen", 15, async () => {
    const w = await overlay();
    return w && covers(w, full);
  });
  await essay.keeps("under the overlay");
  shot("overlay-followed");
  await noSession();
  await until("the overlay goes with its session", 6, async () => !(await overlay()));
  await essay.set({ title: "Notes", full: false });
  ok("a video is blocked in the next session, its allowed minutes over, and an app sent to full screen under the overlay stays covered");
});

await step("Closing in full screen", async () => {
  await essay.use();
  await until("the other app's window is on the desktop", 8, () => essay.window());
  await openGarden();
  const full = (await ask<{ full: Box }>({ do: "screen" })).full;
  const root = await until("VoiceOver sees the window", 8, bigWindow);
  await ask({ do: "full", i: root.i, on: true });
  await until("the garden fills the screen", 10, async () => (await garden())?.w === full.w);
  await sleep(2000);
  shot("garden-full-screen");
  await press(KEY.W, "cmd");
  await until("Cmd+W closes it", 12, async () => !(await garden()));
  await until("the desktop is back, with the other app's window", 8, () => essay.window());
  await until("the Dock icon goes", 5, async () => (await tilth()).policy === "accessory");
  await sleep(1000);
  const left = (await own()).filter((w) => w.shown && w.w >= 700);
  assert.deepEqual(left, [], "nothing of Tilth's covers the screen");
  shot("after-full-screen");
  const back = await openGarden();
  assert.ok(back.w < full.w || back.h < full.h, `it comes back as a window: ${back.w} x ${back.h}`);
  ok("closing a garden in full screen leaves full screen, and it comes back as a window");
});

await step("The window's place", async () => {
  const frame = async (): Promise<number[]> => {
    const w = await garden();
    return w ? [w.x, w.y, w.w, w.h].map(Math.round) : [];
  };
  // Where the window stays, once whatever moves it is done.
  const still = async (): Promise<number[]> => {
    let last = "";
    return until("the window stands still", 8, async () => {
      const now = await frame();
      const same = now.length > 0 && String(now) === last;
      last = String(now);
      if (!same) await sleep(500);
      return same && now;
    });
  };
  // What Tilth wrote down as it quit, to tell a place kept wrong from one put back wrong.
  const kept = (): string => {
    const file = join(DATA, ".window-state.json");
    return existsSync(file) ? JSON.stringify((JSON.parse(readFileSync(file, "utf8")) as { main?: unknown }).main) : "no file";
  };
  const wrong: string[] = [];
  const { full: screen } = await ask<{ full: Box }>({ do: "screen" });
  const again = async (what: string): Promise<number[]> => {
    const was = await still();
    const { pid } = await tilth();
    await press(KEY.Q, "cmd");
    await until("Cmd+Q ends Tilth", 12, async () => !(await copies()).some((c) => c.pid === pid));
    const file = kept();
    await openGarden();
    const now = await still();
    console.log(`${what}: was ${was.join()}, kept as ${file}, came back at ${now.join()}`);
    // macOS brings a window that hangs over the screen's side whole onto the screen as it is first shown, by just what it hung over. Nothing else may
    // move, and the size is always the one it had.
    const whole = [Math.max(screen.x, Math.min(was[0], screen.x + screen.w - was[2])), ...was.slice(1)];
    if (String(now) !== String(was) && String(now) !== String(whole)) wrong.push(`${what}: ${was.join()} came back at ${now.join()}`);
    return was;
  };
  const place = async (x: number, y: number, w: number, h: number): Promise<void> => {
    const root = await until("VoiceOver sees the window", 8, bigWindow);
    const says = await ask<Node>({ do: "place", i: root.i, pid: (await tilth()).pid, x, y, w, h });
    assert.deepEqual([says.x, says.y, says.w, says.h], [x, y, w, h], "the window goes where it is put");
    assert.deepEqual(await still(), [x, y, w, h], "and stays there");
  };
  await noSession();
  await openGarden();
  await place(90, 60, 800, 600);
  await again("moved and made smaller");
  await place(300, 80, 820, 560);
  await again("hanging over the screen's right edge");
  await place(90, 60, 800, 600);
  const zoom = (await seen("menubar")).find((n) => is(n, /^(Zoom|Maximize)$/) && n.role === "AXMenuItem");
  assert.ok(zoom, "the Window menu has Zoom");
  await ask({ do: "act", i: zoom.i, action: "AXPress" });
  await until("Zoom makes it larger", 6, async () => ((await garden())?.w ?? 0) > 900);
  const large = await again("filling the screen");
  assert.deepEqual(wrong, [], "the window comes back where it was, and as large");
  ok(`the window comes back where it was after Cmd+Q: moved, whole if it hung over the screen's side, and filling the screen at ${large.join()}`);
});

await step("Settings and the export", async () => {
  await openGarden();
  // Tilth may have just started, and a page still loading does not hear the menu.
  await until("the garden's page is up", 20, () => reads(/^What are you studying\?$/));
  await press(KEY.comma, "cmd");
  await until("Cmd+, opens Settings", 8, () => reads(/^Export everything$/));
  const downloads = join(homedir(), "Downloads");
  const exports = (): string[] => (existsSync(downloads) ? readdirSync(downloads) : []).filter((f) => /^tilth-export-.*\.json$/.test(f));
  const before = exports();
  await clickOn(/^Export( everything)?$/);
  let asked = false;
  const name = await until("the export is in Downloads", 25, async () => {
    for (const q of await questions()) {
      if (!asked) shot("downloads-question");
      asked = true;
      const allow = (await seen("windows", q.pid)).find((n): n is Placed => is(n, /^(Allow|OK)$/, BUTTON) && n.x !== undefined && (n.w ?? 0) > 0);
      if (allow) await click(...middle(allow));
    }
    return exports().find((f) => !before.includes(f));
  });
  const path = join(downloads, name);
  const text = readFileSync(path, "utf8");
  assert.ok(text.includes("Economics"), "the garden is in the export");
  for (const word of ["Essay", "Lo-fi"]) {
    assert.ok(!text.includes(word), `no window title is in the export (${word})`);
    for (const file of readdirSync(DATA).filter((f) => f.startsWith("tilth.db"))) assert.ok(!readFileSync(join(DATA, file)).includes(word), `no window title is in ${file} (${word})`);
  }
  rmSync(path);
  ok(`everything is exported to Downloads, macOS ${asked ? "asking first" : "asking nothing"}, and no window title is in it or in the database`);
});

await step("What it costs", async () => {
  const w = await openGarden();
  await press(KEY.escape);
  await sleep(1000);
  const one = shot("garden-again", w);
  const spent = await cost(() => sleep(8000));
  const two = shot("garden-later", w);
  const changed = one && two ? (await ask<{ changed: number }>({ do: "ink", path: two, than: one })).changed : 0;
  const still = attempt("/usr/bin/defaults", "read", "com.apple.universalaccess", "reduceMotion") === "1";
  ok(`in front, Tilth uses ${spent.percent.toFixed(0)} % of a core and ${spent.mb.toFixed(0)} MB in ${spent.count} processes (reduced motion ${still ? "on, so it holds still" : "off"})`);
  assert.ok(spent.mb < 1500, "it does not eat memory");
  if (!still) assert.ok(changed > 0.3, `the garden moves: ${changed.toFixed(1)} % of the window changed in 8 s`);
});

// The browser must let a script add an extension, which the everyday Chrome and Edge no longer do. Chrome for Testing does. Its profile is Chromium's
// folder, so that it reads the note Tilth itself writes for Chromium.
await step("A session locked to a link", async () => {
  const bundle = "com.google.chrome.for.testing";
  const app = ["/Applications/Google Chrome for Testing.app", ...(attempt("/usr/bin/mdfind", `kMDItemCFBundleIdentifier == '${bundle}'`) ?? "").split("\n")].find((a) => a !== "" && existsSync(a));
  if (!app) return skip(`the link lock needs Chrome for Testing, and /Applications has only ${readdirSync("/Applications").join(", ")}`);
  const profile = join(homedir(), "Library", "Application Support", "Chromium");
  const folder = join(DATA, "Tilth link lock");
  const note = join(profile, "NativeMessagingHosts", `${BUNDLE}.json`);
  mkdirSync(profile, { recursive: true });
  const secret = "zebra-essay";
  const site = createServer((asked, answer) => {
    answer.setHeader("content-type", "text/html; charset=utf-8");
    answer.end(`<!doctype html><html lang="en"><title>${asked.url?.startsWith(`/${secret}`) ? "Locked page" : "Other page"}</title><h1>A page</h1></html>`);
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const running = (): Promise<App[]> => ask({ do: "apps", bundle });
  const were = new Set((await running()).map((a) => a.pid));
  const onLink = async (): Promise<boolean> => {
    const now = await front();
    return now?.bundle === bundle && (await windowsOf(now.pid)).some((w) => w.shown && w.layer === 0 && w.title?.startsWith("Locked page"));
  };
  const unlock = (): Promise<boolean> => press(KEY.U, "cmd", "opt", "shift");
  try {
    await openGarden();
    await noSession();
    // It is still on from the steps before, and on this small screen it lies over Start. The lock shows it whatever its setting.
    if (await widget()) await clickOn(/^Close widget$/);
    await until("the widget is closed", 6, async () => !(await widget()));
    await clickOn(/^Lock to a link$/);
    await clickOn(/^Show the folder$/);
    await until("Tilth writes the extension's folder and the note for the browser", 8, () => existsSync(join(folder, "worker.js")) && existsSync(note));
    assert.equal((JSON.parse(readFileSync(note, "utf8")) as { path: string }).path.startsWith(`${appPath}/`), true, "the note names this Tilth");
    run("/usr/bin/open", ...chromium(app, profile, `${base}/other`), `--disable-extensions-except=${folder}`, `--load-extension=${folder}`);
    await until("the browser is in front with its page", 25, async () => {
      const now = await front();
      return now?.bundle === bundle && (await windowsOf(now.pid)).some((w) => w.shown && w.layer === 0 && w.title?.startsWith("Other page"));
    });
    await openGarden();
    await until("Tilth hears the browser", 20, () => reads(/ is ready\.$/));
    // A browser that has only just started can come to the front once more by itself, and would get the clicks and the keys.
    await until("the garden stays in front", 20, async () => {
      await openGarden();
      await sleep(2000);
      return (await front())?.bundle === BUNDLE;
    });
    shot("link-ready");

    await clickOn(/^Paste a link$/, FIELD);
    await typeText(`${base}/${secret}?from=test`);
    await until("the link is typed", 5, () => reads(new RegExp(`/${secret}\\?from=test$`)));
    await clickOn(/^Start$/);
    await until("Start starts a session", 8, openSession);
    await until("the link opens in front", 15, onLink);
    await until("Tilth says that it is locked, and the keys", 8, () => reads(/^Locked to your link\. .*unlocks\./));
    const small = await until("the widget shows", 8, widget);
    shot("link-locked");

    await press(KEY.T, "cmd");
    await until("a new tab is left again", 8, async () => (await reads(/Brought back once\.$/)) && onLink());
    // Two returns within 2 s of each other are counted as one.
    await sleep(2500);
    run("/usr/bin/open", "-a", join(desks, "Essay.app"));
    await until("another app comes to the front", 5, async () => (await front())?.bundle === "test.essay");
    const left = Date.now();
    await awake("the browser comes back by itself", 15, onLink);
    console.log(`the browser was back in front ${since(left)} after another app was seen there`);
    await until("Tilth counts it", 6, () => reads(/Brought back 2 times\.$/));

    await unlock();
    await until("the keys unlock it", 6, () => reads(/^Unlocked\./));
    await essay.use();
    await sleep(5000);
    await essay.keeps("while the link is unlocked");
    await unlock();
    await until("the keys lock it again", 10, onLink);

    await clickOn(/Stop focus$/, BUTTON, 8, (await widget()) ?? small);
    await until("Stop focus on the widget ends the session", 6, () => openSession() === undefined);
    await until("the widget goes with the lock", 6, async () => !(await widget()));
    await essay.use();
    await sleep(3000);
    await essay.keeps("after Stop focus");
    for (const file of readdirSync(DATA).filter((f) => f.startsWith("tilth.db"))) assert.ok(!readFileSync(join(DATA, file)).includes(secret), `the link is not in ${file}`);
    ok("a session locked to a link brings the user back from another tab and another app, the keys unlock and lock it, and the widget's Stop focus ends it");
  } catch (e) {
    const now = await front().catch(() => null);
    const shown = now ? await windowsOf(now.pid).catch(() => []) : [];
    // Before the browser is closed below, which the picture of a failed step comes after.
    shot("link-failed");
    console.log(`in front ${now?.name}, its windows ${JSON.stringify(shown.filter((w) => w.shown).map((w) => [w.title, w.w, w.h]))}`);
    throw e;
  } finally {
    site.close();
    site.closeAllConnections();
    for (const a of await running().catch(() => [])) if (!were.has(a.pid)) attempt("/bin/kill", String(a.pid));
    await noSession().catch(() => null);
  }
});

await step("Quitting in a session", async () => {
  await openGarden();
  await noSession();
  const mine = await studying();
  for (let i = 0; i < 8; i++) {
    await nudge();
    await sleep(3000);
  }
  await openGarden();
  const { pid } = await tilth();
  const pids = await family();
  const quit = Date.now();
  await press(KEY.Q, "cmd");
  await until("Cmd+Q ends Tilth", 12, async () => (await copies()).length === 0);
  await until("and its web view", 10, () => used(pids).count === 0);
  const kept = rows<{ ended_at: number }>(`SELECT ended_at FROM runs WHERE session_id = '${mine.id}' ORDER BY ended_at DESC LIMIT 1`)[0];
  // Under a minute in, only the save a quit makes can have written this.
  assert.ok(kept && quit - kept.ended_at < 9000, `the time is kept up to the quit: ${kept ? quit - kept.ended_at : "no run"} ms short`);
  assert.equal(session(mine.id).status, "open");
  ok(`Cmd+Q ends process ${pid} and keeps the time up to the last look`);
});

await step("The start that login makes", async () => {
  if ((await copies()).length > 0) {
    attempt("/usr/bin/pkill", "-TERM", "-x", "tilth");
    await until("Tilth ends", 12, async () => (await copies()).length === 0);
  }
  await essay.use();
  const user = `gui/${run("/usr/bin/id", "-u")}`;
  const at = Date.now();
  run("/bin/launchctl", "bootstrap", user, AGENT);
  await until("macOS starts Tilth from its login entry", 20, async () => (await copies()).length === 1);
  console.log(`the login entry has Tilth running after ${since(at)}`);
  await until("the session left open is closed", 15, () => openSession() === undefined);
  await sleep(5000);
  assert.equal(await garden(), undefined, "no window shows");
  assert.equal((await tilth()).policy, "accessory", "no Dock icon shows");
  await essay.keeps("after a hidden start");
  assert.equal(rows<{ n: number }>("SELECT count(*) AS n FROM subjects WHERE deleted_at IS NULL")[0]?.n, 2);
  ok("the login entry starts Tilth with no window and no Dock icon, and it closes the session left open");
  const asked = Date.now();
  await openGarden();
  console.log(`its window shows in front ${since(asked)} after it is opened`);
  assert.equal((await tilth()).policy, "regular");
  ok("opening it again shows the garden and the Dock icon");
  await choose(/^Quit/);
  await until("Quit in the menu bar ends Tilth", 12, async () => (await copies()).length === 0);
  attempt("/bin/launchctl", "bootout", user, AGENT);
  ok("Quit in the menu bar ends it");
});

await step("The Intel half", async () => {
  if (attempt("/usr/bin/arch", "-x86_64", "/usr/bin/true") === null) return skip("this Mac has no Rosetta, so the Intel half was built and not started");
  if ((await copies()).length > 0) {
    attempt("/usr/bin/pkill", "-TERM", "-x", "tilth");
    await until("Tilth ends", 12, async () => (await copies()).length === 0);
  }
  const at = Date.now();
  run("/usr/bin/open", "--arch", "x86_64", appPath);
  // Rosetta translates the whole app the first time.
  await until("it starts", 60, async () => (await copies()).length === 1);
  await until("its window shows", 60, garden);
  console.log(`the Intel half shows its window after ${since(at)}`);
  assert.ok((await tilth()).intel, "it runs as an Intel app");
  await until("the page is up", 30, () => reads(/^What are you studying\?$/));
  shot("intel");
  attempt("/usr/bin/pkill", "-TERM", "-x", "tilth");
  await until("it quits", 15, async () => (await copies()).length === 0);
  ok("the Intel half starts, opens the same garden and quits");
});

for (const name of ["Essay", "Discord"]) attempt("/usr/bin/pkill", "-f", join(desks, `${name}.app`));
await ask({ do: "end" }).catch(() => null);
console.log(`${((Date.now() - began) / 1000).toFixed(0)} s in all`);
if (failed.length > 0) console.log(`::error::${failed.length} went wrong: ${failed.join(", ")}`);
else console.log("try-mac-app passed");
process.exit(failed.length > 0 ? 1 : 0);
