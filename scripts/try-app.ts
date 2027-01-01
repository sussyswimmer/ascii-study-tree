// Uses the installed Tilth on GitHub's Windows machine the way a person would, and checks what only Windows can show: the tray, the hotkeys, launch at
// login, notifications, the tracker, the lock-in overlay and the widget, and that neither of those two takes the keyboard. Called by try-installer.ps1:
//   node scripts/try-app.ts <tilth.exe> <folder for screenshots>
// Tilth's pages are reached through WebView2's debugging port, and everything outside them (mouse, keys, windows, taskbar) through win-hand.ps1.
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Desktop, Garden } from "../src/state/types.ts";

if (process.env.GITHUB_ACTIONS !== "true") throw new Error("This drives the mouse and keyboard. It runs on GitHub Actions only.");
const [exe, shotsArg] = process.argv.slice(2);
if (!exe || !shotsArg) throw new Error("Usage: node scripts/try-app.ts <tilth.exe> <screenshots folder>");
const shots = resolve(shotsArg);
const PORT = 9333;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const ok = (what: string): void => console.log(`ok  ${what}`);

/** Waits for `test` to give something truthy, and gives that. */
async function until<T>(what: string, seconds: number, test: () => Promise<T | null | undefined | false>): Promise<T> {
  const end = Date.now() + seconds * 1000;
  let last = "";
  while (Date.now() < end) {
    try {
      const got = await test();
      if (got) return got;
      last = "";
    } catch (e) {
      last = String(e);
    }
    await sleep(250);
  }
  throw new Error(`Not within ${seconds} s: ${what}${last ? ` (${last})` : ""}`);
}

// ---- the hand ----

interface Win {
  hwnd: number;
  pid: number;
  title: string;
  class: string;
  visible: boolean;
  topmost: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

const hand = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("win-hand.ps1", import.meta.url))], {
  stdio: ["pipe", "pipe", "inherit"],
});
const answers: ((line: string) => void)[] = [];
createInterface({ input: hand.stdout }).on("line", (line) => answers.shift()?.(line));

async function ask<T>(order: Record<string, unknown>): Promise<T> {
  const line = await new Promise<string>((done, fail) => {
    const late = setTimeout(() => fail(new Error(`No answer to ${JSON.stringify(order)}`)), 40_000);
    answers.push((l) => (clearTimeout(late), done(l)));
    hand.stdin.write(`${JSON.stringify(order)}\n`);
  });
  const answer = JSON.parse(line) as { ok: boolean; value: T; error?: string };
  if (!answer.ok) throw new Error(`${String(order.do)}: ${answer.error}`);
  return answer.value;
}

const front = (): Promise<Win> => ask({ do: "front" });
const click = (x: number, y: number, right = false): Promise<boolean> => ask({ do: "click", x: Math.round(x), y: Math.round(y), right });
const shot = (name: string): Promise<boolean> => ask({ do: "shot", path: join(shots, `${name}.png`) });
const KEY = { ctrl: 0x11, alt: 0x12, G: 0x47, W: 0x57 };
const press = (...vk: number[]): Promise<boolean> => ask({ do: "keys", vk });

// ---- Tilth's pages ----

class Page {
  private readonly socket: WebSocket;
  private readonly waiting = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  private next = 0;
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (m.id !== undefined) this.waiting.get(m.id)?.(m), this.waiting.delete(m.id);
    });
  }

  /** The page whose address ends so, or null when there is none. */
  static async find(path: RegExp): Promise<Page | null> {
    const list = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
    const target = list.find((t) => t.type === "page" && path.test(new URL(t.url).pathname));
    if (!target) return null;
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((done, fail) => {
      socket.addEventListener("open", () => done());
      socket.addEventListener("error", () => fail(new Error("The page's socket did not open.")));
    });
    return new Page(socket);
  }

  private async send<T>(method: string, params: object): Promise<T> {
    const id = ++this.next;
    const m = await new Promise<{ result?: unknown; error?: { message: string } }>((done, fail) => {
      const late = setTimeout(() => fail(new Error(`${method}: no answer`)), 15_000);
      this.waiting.set(id, (r) => (clearTimeout(late), done(r)));
      this.socket.send(JSON.stringify({ id, method, params }));
    });
    if (m.error) throw new Error(`${method}: ${m.error.message}`);
    return m.result as T;
  }

  async run<T>(expression: string): Promise<T> {
    const r = await this.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string; value?: unknown } } }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    const e = r.exceptionDetails;
    if (e) throw new Error(`${expression}: ${e.exception?.description ?? String(e.exception?.value ?? e.text)}`);
    return r.result.value;
  }

  /** One of Tilth's own commands, as its pages call it. */
  call<T>(command: string, args: object = {}): Promise<T> {
    return this.run<T>(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`);
  }

  type(text: string): Promise<unknown> {
    return this.send("Input.insertText", { text });
  }

  close(): void {
    this.socket.close();
  }
}

const MAIN = /^\/(index\.html)?$/;
const OVERLAY = /^\/overlay\.html$/;
const WIDGET = /^\/widget\.html$/;

/**
 * Opens (or shuts) the port the pages are driven through. GitHub's machine runs everything as administrator, and there WebView2 takes extra
 * arguments from the machine's policy alone, not from WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS.
 */
function debugPort(open: boolean): void {
  const value = ["HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments", "/v", "tilth.exe", "/f"];
  const data = ["/t", "REG_SZ", "/d", `--remote-debugging-port=${PORT} --remote-allow-origins=*`];
  execFileSync("reg", open ? ["add", ...value, ...data] : ["delete", ...value], { stdio: "ignore" });
}

let tilth: ChildProcess;
let main: Page;

async function start(...args: string[]): Promise<void> {
  tilth = spawn(exe!, args, {
    stdio: "ignore",
  });
  main = await until("Tilth's page answers", 40, () => Page.find(MAIN));
  await until("the garden is read", 20, () => main.call<Garden>("get_garden"));
}

const garden = (): Promise<Garden> => main.call<Garden>("get_garden");
const desktop = (): Promise<Desktop> => main.call<Desktop>("get_desktop");
const windows = (): Promise<Win[]> => ask<Win[]>({ do: "windows", pid: tilth.pid });
const press1 = (selector: string): Promise<boolean> =>
  main.run(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
const shows = (selector: string): Promise<boolean> => main.run(`!!document.querySelector(${JSON.stringify(selector)})`);
const mainWindow = async (): Promise<Win> => {
  const w = (await windows()).find((x) => x.title === "Tilth" && x.class === "Tauri Window" && !x.topmost);
  assert.ok(w, "the main window exists");
  return w;
};

/** The value under `name` in a key of the current user's registry, or null. */
function registry(key: string, name: string): string | null {
  try {
    const out = execFileSync("reg", ["query", `HKCU\\${key}`, "/v", name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return /REG_\w+\s+(.*)/.exec(out)?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

/** Clicks a button of a page with the real mouse, through its window. */
async function clickIn(page: Page, win: Win, selector: string): Promise<void> {
  const at = await page.run<{ x: number; y: number; s: number }>(
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, s: devicePixelRatio }; })()`,
  );
  await click(win.x + at.x * at.s, win.y + at.y * at.s);
}

async function drive(): Promise<void> {
  // This Windows is a server, with animation effects off, and Tilth holds still for that (reduced motion).
  console.log(`animation effects were ${(await ask<boolean>({ do: "motion" })) ? "on" : "off"}, and are on now`);
  // ---- the first visit ----
  await start();
  await until("onboarding shows", 20, () => shows("#ob-title"));
  const opened = await mainWindow();
  const room = await ask<{ x: number; y: number; w: number; h: number }>({ do: "room" });
  const inside = opened.x >= room.x && opened.y >= room.y && opened.x + opened.w <= room.x + room.w && opened.y + opened.h <= room.y + room.h;
  assert.ok(inside, `the window ${JSON.stringify(opened)} is inside the screen's free part ${JSON.stringify(room)}`);
  ok(`the window opens above the taskbar, ${opened.w} x ${opened.h} in ${room.w} x ${room.h}`);
  for (const name of ["Economics", "Chinese B"]) {
    await main.run(`document.querySelector('[aria-label="Add a subject"]').focus()`);
    await main.type(name);
    await main.run(`document.querySelector('[aria-label="Add a subject"]').form.requestSubmit()`);
  }
  await until("two subjects are in the list", 5, () => main.run(`document.querySelectorAll('[aria-label="Subject name"]').length === 2`));
  await press1(".onboard .btn.primary");
  await until("the apps step", 10, () => shows("#ob-apps-title"));
  await until("its button works", 10, () => press1(".onboard .btn.primary"));
  await until("the login step", 10, () => shows("#ob-login-title"));
  assert.equal(registry("Software\\Microsoft\\Windows\\CurrentVersion\\Run", "Tilth"), null, "nothing is set to start at login before the step is confirmed");
  await press1(".onboard .btn.primary");
  await until("the tour", 15, () => shows("#tour-title"));
  await shot("tour");
  await press1(".tour-skip");
  const run = registry("Software\\Microsoft\\Windows\\CurrentVersion\\Run", "Tilth");
  assert.ok(run?.includes("--hidden") && run.toLowerCase().includes(exe!.toLowerCase()), `launch at login runs this Tilth, hidden: ${run}`);
  ok("onboarding makes two subjects and sets launch at login");

  const desk = await desktop();
  assert.equal(desk.tray, true, "there is a tray icon");
  assert.deepEqual(desk.autostart, { on: true, available: true });
  assert.deepEqual(desk.hotkeys[0], { action: "toggle", keys: "Ctrl+Alt+G", problem: null });
  ok("the tray, launch at login and Ctrl+Alt+G are there");

  // ---- the tracker, on its own ----
  await main.call("set_setting", { key: "notify.quiet", value: "" });
  const app = await ask<Win>({ do: "open", exe: "notepad.exe" });
  const retitle = (text: string): Promise<boolean> => ask({ do: "title", hwnd: app.hwnd, text });
  /** Brings the other app to the front with a click on its title bar. */
  const useApp = async (): Promise<void> => {
    await until("the other app is in front", 10, async () => {
      await click(app.x + 200, app.y + 12);
      await sleep(200);
      return (await front()).pid === app.pid;
    });
  };
  /** Waits as a person at the keyboard would, so the time is not idle. */
  const awake = <T>(what: string, seconds: number, test: () => Promise<T | null | undefined | false>): Promise<T> =>
    until(what, seconds, async () => (await ask({ do: "nudge" }), test()));

  await retitle("Essay - Google Docs - Google Chrome");
  await useApp();
  const auto = await awake("the tracker opens a session for a study app", 20, async () => {
    const s = (await garden()).openSession;
    return s?.source === "auto" ? s : null;
  });
  assert.equal(auto.subjectId, null, "nothing sorts it, so it is Unsorted");
  ok("the tracker reads the window in front and opens a session by itself");

  // ---- the hotkey, from another app ----
  await main.run(`document.querySelector('.composer input').focus()`);
  await main.type("Economics");
  await main.run(`document.querySelector('form.composer').requestSubmit()`);
  const mine = await until("Start takes over", 10, async () => {
    const s = (await garden()).openSession;
    return s?.source === "manual" ? s : null;
  });
  await useApp();
  await press(KEY.ctrl, KEY.alt, KEY.G);
  await until("Ctrl+Alt+G stops it", 8, async () => (await garden()).openSession === null);
  await press(KEY.ctrl, KEY.alt, KEY.G);
  const again = await until("Ctrl+Alt+G starts one", 8, async () => (await garden()).openSession);
  assert.equal(again.subjectId, mine.subjectId, "the hotkey starts the subject studied last");
  assert.equal((await front()).pid, app.pid, "the hotkey leaves the other app in front");
  ok("Ctrl+Alt+G stops and starts a session from another app");

  // ---- lock-in ----
  const overlayUp = (): Promise<Page> => awake("the overlay comes up", 25, () => Page.find(OVERLAY));
  const overlayGone = (): Promise<boolean> => until("the overlay goes", 12, async () => (await Page.find(OVERLAY)) === null);
  await retitle("Lo-fi beats - YouTube - Google Chrome");
  let overlay = await overlayUp();
  await sleep(1500);
  assert.equal((await front()).hwnd, app.hwnd, "the overlay leaves the keyboard with the app under it");
  const over = async (): Promise<Win> => {
    const w = (await windows()).find((x) => x.visible && x.topmost && x.w > 800);
    assert.ok(w, "the overlay is a visible window, always on top");
    return w;
  };
  let cover = await over();
  assert.ok(cover.x <= 0 && cover.y <= 0 && cover.w >= 1024, `the overlay covers the work area: ${JSON.stringify(cover)}`);
  assert.equal(await overlay.run(`document.querySelector('#lockin-rule').textContent`), "YouTube is on the blocklist");
  await shot("overlay");
  await clickIn(overlay, cover, "#lockin-back");
  overlay.close();
  await overlayGone();
  ok("the overlay covers a blocked app without taking the keyboard, and Back to work closes it");
  // The site's own home page, whose title begins with its name.
  await retitle("YouTube - Google Chrome");
  await useApp();
  overlay = await overlayUp();
  await sleep(800);
  cover = await over();
  await clickIn(overlay, cover, "#lockin-allow");
  overlay.close();
  await overlayGone();
  await useApp();
  for (let i = 0; i < 24; i++) {
    await ask({ do: "nudge" });
    await sleep(500);
  }
  assert.equal(await Page.find(OVERLAY), null, "Allow 5 min keeps the overlay away");
  assert.equal((await garden()).openSession?.state, "distract", "and its time is still distracted");
  ok("it comes back on the site's own home page, and Allow 5 min keeps it away");
  await retitle("Notes");

  // ---- the widget ----
  await main.call("set_hotkey", { action: "widget", keys: "Ctrl+Alt+W" });
  await useApp();
  await press(KEY.ctrl, KEY.alt, KEY.W);
  const widget = await until("the widget shows", 15, () => Page.find(WIDGET));
  await sleep(2500);
  assert.equal((await front()).hwnd, app.hwnd, "the widget leaves the keyboard with the app in front");
  const small = (await windows()).find((x) => x.visible && x.topmost && x.w < 400 && x.h > 100);
  assert.ok(small, "the widget is a visible window, always on top");
  await shot("widget");
  widget.close();
  await press(KEY.ctrl, KEY.alt, KEY.W);
  await until("the widget goes", 10, async () => (await Page.find(WIDGET)) === null);
  ok("a hotkey of the user's own shows and hides the widget, which never takes the keyboard");

  // ---- minimizing ----
  const SHOW = { maximize: 3, minimize: 6, restore: 9 };
  const show = async (how: keyof typeof SHOW): Promise<unknown> => ask({ do: "show", hwnd: (await mainWindow()).hwnd, how: SHOW[how] });
  // A frame is drawn when the garden puts its picture on the canvas. Frames asked for are not counted: Preact asks for one after it draws a panel
  // anew, so two samples from the tracker would pass for two frames of a garden that stands still.
  await main.run(`(() => { window.__drawn = 0; const c = CanvasRenderingContext2D.prototype, put = c.putImageData; c.putImageData = function (...a) { window.__drawn++; return put.apply(this, a); }; })()`);
  const drawn = async (): Promise<number> => {
    const from = await main.run<number>("window.__drawn");
    await sleep(3000);
    return (await main.run<number>("window.__drawn")) - from;
  };
  assert.equal(await main.run(`matchMedia("(prefers-reduced-motion: reduce)").matches`), false, "Windows asks for no reduced motion");
  await show("maximize");
  await sleep(1500);
  const moving = await drawn();
  assert.ok(moving > 10, `the garden moves while it is up: ${moving} frames in 3 s`);
  await show("minimize");
  await sleep(1500);
  const still = await drawn();
  assert.ok(still <= 1, `nothing is drawn while it is minimized: ${still} frames in 3 s`);
  ok(`the garden stops drawing while minimized (${moving} frames in 3 s, then ${still})`);

  // ---- the tray ----
  const w = await mainWindow();
  await ask({ do: "close", hwnd: w.hwnd });
  await until("closing hides the window", 10, async () => !(await mainWindow()).visible);
  assert.equal(tilth.exitCode, null, "Tilth is still running");
  const toasts = await until("a note says Tilth is still running", 10, async () => {
    const t = await ask<string[] | null>({ do: "toasts", app: "com.tilth.app" });
    return t && t.length > 0 ? t : null;
  });
  assert.ok(toasts.some((t) => t.includes("Tilth is still running in the tray.")), JSON.stringify(toasts));
  ok("closing hides to the tray and says so");
  const icon = await until("Tilth is in the tray", 25, async () => {
    const found = await ask<{ name: string; x: number; y: number } | null>({ do: "taskbar", name: "Tilth" });
    if (found) return found;
    const more = await ask<{ x: number; y: number } | null>({ do: "taskbar", name: "Show Hidden Icons" });
    if (more) await click(more.x, more.y);
    await sleep(900);
    return null;
  });
  // Windows says an icon's first tooltip and then its current one.
  assert.match(icon.name, /^(Tilth )?Tilth: Economics \d+:\d\d$/, "the tray says what is being studied");
  await shot("tray");
  await click(icon.x, icon.y);
  await until("a click on the tray icon opens the garden", 10, async () => (await mainWindow()).visible);
  ok(`the tray icon reads "${icon.name}" and a click on it opens the garden`);
  const place = JSON.parse(readFileSync(join(process.env.APPDATA!, "com.tilth.app", ".window-state.json"), "utf8")) as { main: { maximized: boolean } };
  assert.equal(place.main.maximized, true, "closed while minimized, the window is kept as maximized");
  assert.ok((await drawn()) > 10, "the garden moves again");
  await show("restore");
  ok("a window closed while minimized comes back, and is remembered as maximized");

  // ---- files, and quitting in the middle of a session ----
  const saved = await main.call<string>("export_json");
  assert.ok(existsSync(saved), `the export is at ${saved}`);
  const text = readFileSync(saved, "utf8");
  for (const word of ["Essay", "Lo-fi", "Chrome", "notepad"]) assert.ok(!text.includes(word), `no window title or app is in the export (${word})`);
  ok("everything is exported to Downloads, and no window title is in it");
  await shot("garden");
  await main.call("quit_app").catch(() => null);
  main.close();
  await until("Quit ends Tilth", 15, async () => tilth.exitCode !== null);
  await sleep(1500);
  await start("--hidden");
  const after = await garden();
  assert.deepEqual(after.subjects.map((s) => s.name).sort(), ["Chinese B", "Economics"]);
  assert.equal(after.openSession, null, "the session left open was closed");
  assert.equal((await mainWindow()).visible, false, "a hidden start shows no window");
  assert.deepEqual((await desktop()).hotkeys.map((h) => [h.keys, h.problem]), [["Ctrl+Alt+G", null], ["", null], ["Ctrl+Alt+W", null], ["Ctrl+Alt+Shift+U", null]]);
  ok("after Quit and a hidden start the garden and the hotkeys are as they were");
  await main.call("quit_app").catch(() => null);
}

try {
  debugPort(true);
  await drive();
  debugPort(false);
  await ask({ do: "end" });
  console.log("try-app passed");
  process.exit(0);
} catch (e) {
  console.log(`::error::${String(e instanceof Error ? e.message : e).replace(/\n/g, " ")}`);
  console.log(e);
  try {
    await shot("app-failed");
    console.log("front", JSON.stringify(await front()), "Tilth's", JSON.stringify((await windows()).filter((x) => x.visible)));
    await ask({ do: "end" });
  } catch {
    // The hand is gone too.
  }
  process.exit(1);
}
