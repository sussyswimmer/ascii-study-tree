// Tilth's link lock in the browser (spec 2.15). The Tilth app says which link a session is locked to; while the lock is on, this worker keeps the browser
// on it: another tab, another window, another page or a closed tab, and it goes back at once. The app holds the rest of the computer to it.
//
// It talks to the app alone, through a native messaging host (the app's own program, src-tauri/src/nativehost.rs). The app tells it `do`:
//   lock { link, whole }   open the link, or go to the tab that has it, and lock once it shows
//   unlock, relock         let go, and take hold again
//   here                   the page in front is the link from now on (a link that leads somewhere else, such as past a sign-in)
//   back                   bring the link's window to the front
//   end                    the session is over
//   reload                 newer files of the extension are in its folder
// and it answers with what it `is`:
//   hello { browser, version }, seen (the browser came to the front), returned (it brought the user back from inside the browser), and
//   state { phase: "waiting" | "on" | "unlocked", here, stuck }: here is whether the link is what the user has in front.
// No address ever goes back to the app, and none is written down: the lock is in this worker's memory only. The open port to the host keeps the worker
// alive, and when it closes (Tilth was quit) the lock is over.

import { onLink, readLink } from "./link.js";

const HOST = "com.tilth.app";
/** Tilth may start at any time and cannot call the browser, so the browser tries: every half minute, and when tabs change, at most this often. */
const TRY_EVERY_MS = 10_000;
const LOOK_EVERY_MS = 1_000;
/** How long going back in the tab's history may take before the link is loaded afresh. */
const BACK_MS = 400;
/** Leaving again this soon after coming back is the page's doing, not the user's. After LOOPS of those the lock lets go and waits. */
const QUICK_MS = 1_500;
const LOOPS = 3;
/** A page still loading counts as open after this long, and one that opened elsewhere as leading there. After that the link has to stay open for STEADY_MS
 * first. */
const LOADING_MS = 2_000;
const STEADY_MS = 3_000;

let port = null;
let triedAt = 0;
/** The lock, or null: { link, whole, phase, stuck, tab, last, since, strayed, homeAt, loops, back, left }. */
let lock = null;
let told = "";
let timer = 0;

// ---- the app ----

function connect() {
  if (port || Date.now() - triedAt < TRY_EVERY_MS) return;
  triedAt = Date.now();
  const made = chrome.runtime.connectNative(HOST);
  port = made;
  made.onMessage.addListener((message) => turn(() => hear(message)));
  made.onDisconnect.addListener(() => {
    // Read so that Chrome does not report it: no Tilth here, or it is not running.
    void chrome.runtime.lastError;
    if (port !== made) return;
    port = null;
    if (lock) {
      // Tilth takes the lock up again if it is still there.
      end();
      triedAt = 0;
      setTimeout(connect, 1_000);
    }
  });
  tell({ is: "hello", browser: browserName(), version: chrome.runtime.getManifest().version });
}

function tell(message) {
  try {
    port?.postMessage(message);
  } catch {
    // The port closed a moment ago; onDisconnect follows.
  }
}

function browserName() {
  const brands = (navigator.userAgentData?.brands ?? []).map((b) => b.brand);
  return ["Microsoft Edge", "Brave", "Google Chrome", "Chromium"].find((name) => brands.includes(name)) ?? "The browser";
}

/** Says how the lock stands, when that changed. */
function report(here) {
  if (!lock) return;
  const state = { is: "state", phase: lock.phase, here, stuck: lock.stuck };
  const text = JSON.stringify(state);
  if (text === told) return;
  told = text;
  tell(state);
}

async function hear(message) {
  if (message.do === "reload") return chrome.runtime.reload();
  if (message.do === "end") return end();
  if (message.do === "lock") {
    const link = readLink(String(message.link ?? ""));
    if (!link) return;
    end();
    lock = { link, whole: message.whole === true, phase: "waiting", stuck: false, tab: null, last: link, since: 0, strayed: 0, homeAt: 0, loops: 0, back: null, left: null };
    timer = setInterval(look, LOOK_EVERY_MS);
    report(false);
    await bring(true);
    return check();
  }
  if (!lock) return;
  if (message.do === "unlock") {
    lock.phase = "unlocked";
    lock.stuck = false;
    report(false);
  } else if (message.do === "relock" && lock.phase === "unlocked") {
    lock.phase = "waiting";
    lock.since = 0;
    lock.strayed = 0;
    report(false);
    await bring(true);
    await check();
  } else if (message.do === "back") {
    await bring(false);
    await check();
  } else if (message.do === "here") {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const link = tab ? readLink(tab.url ?? "") : null;
    if (!link) return;
    lock.link = link;
    hold(tab);
    await bring(false);
    await check();
  }
}

function end() {
  clearInterval(timer);
  timer = 0;
  lock = null;
  told = "";
}

// ---- one thing at a time ----

let line = Promise.resolve();
let due = false;

/** Runs `job` after what is under way. A failure (a tab gone in between, a tab being dragged) is looked at again shortly. */
function turn(job) {
  line = line.then(job).catch(() => {
    setTimeout(look, 100);
  });
  return line;
}

function look() {
  if (!lock || due) return;
  due = true;
  void turn(() => {
    due = false;
    return check();
  });
}

// ---- the lock ----

const isOn = (tab) => onLink(tab.url ?? "", lock.link, lock.whole);

async function lockedTab() {
  if (lock.tab === null) return null;
  try {
    return await chrome.tabs.get(lock.tab);
  } catch {
    return null;
  }
}

/** The lock takes hold of a tab that shows the link. */
function hold(tab) {
  Object.assign(lock, { phase: "on", stuck: false, tab: tab.id, last: tab.url, since: 0, strayed: 0, homeAt: Date.now(), loops: 0, back: null });
}

/** Brings the link to the front: its own tab, another that has it, or a new one. With `load`, a tab that left the link goes back to it. */
async function bring(load) {
  let tab = await lockedTab();
  if (!tab || !isOn(tab)) {
    const open = (await chrome.tabs.query({})).filter(isOn).sort((a, b) => Number(b.active) - Number(a.active) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
    tab = open[0] ?? tab;
  }
  if (!tab) {
    lock.tab = await open(lock.last);
    return;
  }
  lock.tab = tab.id;
  await chrome.tabs.update(tab.id, load && !isOn(tab) ? { active: true, url: lock.last } : { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

/** Opens `url` in front, in the window used last or a new one. Gives the tab's id. */
async function open(url) {
  let window = null;
  try {
    window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
  } catch {
    // No window is open (a Mac keeps the browser running without one).
  }
  if (!window) return (await chrome.windows.create({ url, focused: true })).tabs[0].id;
  const tab = await chrome.tabs.create({ url, active: true, windowId: window.id });
  await chrome.windows.update(window.id, { focused: true });
  return tab.id;
}

async function check() {
  if (!lock || lock.phase === "unlocked") return;
  if (lock.phase === "waiting" && !(await opened())) return report(false);
  await keep();
}

/** Whether the link has opened, so that the lock is on: in its tab, or in the tab in front (a sign-in can end in another). */
async function opened() {
  if (lock.tab === null) await bring(true);
  let tab = await lockedTab();
  if (!tab || !isOn(tab)) tab = (await chrome.tabs.query({ active: true })).find(isOn) ?? null;
  const now = Date.now();
  if (!tab) {
    lock.since = 0;
    // Loaded, and not the link: it leads somewhere else, such as to a sign-in.
    lock.strayed = (await lockedTab())?.status === "complete" ? lock.strayed || now : 0;
    if (lock.strayed && now - lock.strayed >= LOADING_MS) lock.stuck = true;
    return false;
  }
  lock.strayed = 0;
  lock.since ||= now;
  const wait = lock.stuck ? STEADY_MS : tab.status === "complete" ? 0 : LOADING_MS;
  if (now - lock.since < wait) return false;
  hold(tab);
  return true;
}

/** Puts back whatever is not as the lock wants it, and says whether the user is on the link. */
async function keep() {
  const tab = await lockedTab();
  if (!tab) {
    // Closed: the same page again.
    lock.left = "browser";
    lock.tab = await open(lock.last);
    lock.homeAt = 0;
    lock.back = { at: Date.now(), from: "", afresh: true };
    return report(false);
  }
  const page = await keepPage(tab);
  if (lock.phase !== "on") return report(false);
  const front = await keepFront(tab);
  const here = page && front;
  if (here && lock.left === "browser") tell({ is: "returned" });
  if (here) lock.left = null;
  report(here);
}

/** The tab shows the link, or is sent back to it. */
async function keepPage(tab) {
  const now = Date.now();
  if (isOn(tab)) {
    lock.last = tab.url;
    lock.back = null;
    lock.homeAt ||= now;
    return true;
  }
  // On its way back already.
  const back = lock.back;
  if (back && (back.afresh ? tab.status === "loading" || now - back.at < BACK_MS : tab.url === back.from && now - back.at < BACK_MS)) return false;
  lock.left = "browser";
  lock.loops = lock.homeAt === 0 || now - lock.homeAt < QUICK_MS ? lock.loops + 1 : 0;
  lock.homeAt = 0;
  if (lock.loops >= LOOPS) {
    Object.assign(lock, { phase: "waiting", stuck: true, since: 0, back: null, left: null });
    return false;
  }
  // Back in the tab's history first: the page comes back as it was left, with what was typed in it. If that is not the link, it is loaded afresh.
  let afresh = back !== null;
  if (!afresh) {
    try {
      await chrome.tabs.goBack(tab.id);
    } catch {
      afresh = true;
    }
  }
  if (afresh) await chrome.tabs.update(tab.id, { url: lock.last });
  lock.back = { at: now, from: tab.url, afresh };
  setTimeout(look, BACK_MS + 50);
  return false;
}

/** The tab is the one in front, in the window in front. False too while the user is outside the browser, which is the app's to deal with. */
async function keepFront(tab) {
  if (!tab.active) {
    lock.left = "browser";
    await chrome.tabs.update(tab.id, { active: true });
  }
  const windows = await chrome.windows.getAll({ windowTypes: ["normal", "popup", "devtools"] });
  if (windows.find((w) => w.id === tab.windowId)?.focused) {
    if (!tab.active) setTimeout(look, 50);
    return tab.active;
  }
  if (windows.some((w) => w.focused)) {
    lock.left = "browser";
    await chrome.windows.update(tab.windowId, { focused: true });
    setTimeout(look, 50);
  }
  return false;
}

// ---- the browser ----

function stirred() {
  connect();
  look();
}

chrome.tabs.onActivated.addListener(stirred);
chrome.tabs.onRemoved.addListener(stirred);
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (change.url !== undefined || change.status !== undefined) stirred();
});
chrome.tabs.onReplaced.addListener((added, removed) => {
  if (lock?.tab === removed) lock.tab = added;
  stirred();
});
chrome.windows.onFocusChanged.addListener((id) => {
  stirred();
  if (id !== chrome.windows.WINDOW_ID_NONE) tell({ is: "seen" });
});
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.alarms.onAlarm.addListener(connect);
void chrome.alarms.create("tilth", { periodInMinutes: 0.5 });
connect();
