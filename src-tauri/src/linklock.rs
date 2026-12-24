//! The link lock (CLAUDE.md 2.15): a manual session may be locked to one link. In the browser the
//! extension keeps the user on it (`extension/worker.js`); this file holds the rest of the
//! computer to it, and is the one that knows whether the lock is on.
//!
//! `Lock` is the whole of it without the system (tested): what the pages, the extension and each
//! look at the app in front do to it, and what is to be done about it (`Do`). `LinkLock` runs it:
//! it hears the browsers (`linkpipe.rs`), looks at the app in front while the user is away, and
//! carries out each `Do`.
//!
//! Rules `[DEFAULT, 2026-12-24]`:
//! - **Phases**: Waiting until the link shows (it is being opened, or it led somewhere else, such
//!   as to a sign-in), then On, and Unlocked while the user has let go with the hotkey. Off
//!   without a locked session.
//! - **Away** is any app in front but the browser and Tilth's own windows. A locked screen is
//!   nowhere. After `GRACE_MS` away the browser is brought back once. If the user is still away
//!   `GIVE_UP_MS` later, the overlay covers that app until they come back, unlock or stop: Tilth
//!   does not fight for the front, and Windows gives it to no program that asks from behind.
//!   The browser itself in front without the link (a file picker, another profile's window) is
//!   sent back to it, and never covered.
//! - **Counted**: the time on the link as study, whatever the rules say of it, and the time away
//!   as distracted (`where_is`, which the tracker asks). Times brought back within `ONCE_MS` of
//!   each other are one.
//! - **It ends** with the session, however that ends. When the browser goes, the session goes on
//!   and the lock waits for the browser to come back.
//! - **The link** is in this process's memory and the extension's, for as long as the session. It
//!   is never written down, sent to a page or logged.

use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc::UnboundedSender;

use crate::commands::AppState;
use crate::tracker::{self, Front};
use crate::{desktop, linkpipe, linksetup, lockin};

/// Sent to every window whenever the state changes; the payload is `LinkState`.
pub const EVENT: &str = "tilth://link";

/// Away this long before the browser is brought back: a click past the window, or a window still
/// on its way to the front, is no leaving.
const GRACE_MS: i64 = 700;
/// Still away this long after that, and the overlay comes.
const GIVE_UP_MS: i64 = 1_200;
const ONCE_MS: i64 = 2_000;
/// The longest link taken (`extension/link.js` LINK_MAX).
const LINK_MAX: usize = 4_000;

pub const NOT_READY: &str = "Tilth's extension is not in the browser yet.";
pub const NOT_A_LINK: &str = "That is not a link.";
pub const NO_LOCK: &str = "No session is locked to a link.";

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Off,
    Waiting,
    On,
    Unlocked,
}

/// What the pages know. Never the link.
#[derive(Serialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LinkState {
    pub phase: Phase,
    /// The browser whose extension answers, by name, or null: then no session can be locked.
    pub browser: Option<String>,
    /// The overlay covers the app the user is away in.
    pub away: bool,
    /// Waiting because the link kept leading somewhere else.
    pub stuck: bool,
    /// Waiting for the browser to come back.
    pub lost: bool,
    /// Times brought back this session.
    pub returns: u32,
    /// The hotkey that unlocks and locks again.
    pub keys: String,
}

/// What the browser's side says (`extension/worker.js`, `nativehost.rs`).
#[derive(Deserialize)]
#[serde(tag = "is", rename_all = "lowercase")]
enum Said {
    Host {
        pid: i64,
    },
    Hello {
        browser: String,
        version: String,
    },
    Seen,
    Returned,
    State {
        phase: Phase,
        here: bool,
        stuck: bool,
    },
}

/// Something to do about it, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Do {
    /// Send this to the browser with this connection.
    Tell(u64, String),
    /// Bring the browser to the front (its process, 0 when it is not known).
    Raise(i64),
    /// Put the overlay up or take it down.
    Cover(bool),
    /// The lock came to be, or is over: the hotkey and the widget follow.
    Locked(bool),
}

/// A browser with the extension.
struct Browser {
    id: u64,
    pid: i64,
    /// None until its hello.
    name: Option<String>,
    /// When it last had the front, as a count.
    seen: u64,
}

struct Link {
    address: String,
    whole: bool,
}

/// The lock without the system.
#[derive(Default)]
struct Lock {
    browsers: Vec<Browser>,
    seen: u64,
    /// The connection the lock is held through.
    through: Option<u64>,
    link: Option<Link>,
    phase: Phase,
    stuck: bool,
    /// The extension says that the user has the link in front.
    here: bool,
    /// Since when another app has been in front, and when the browser was brought back from it.
    away_since: Option<i64>,
    raised_at: Option<i64>,
    /// Brought back while the browser itself was in front, without the link.
    from_browser: bool,
    covered: bool,
    returns: u32,
    returned_at: Option<i64>,
    keys: String,
    /// The session that is locked, by its id.
    session: String,
    /// The extension was told to take its newer files.
    renewed: bool,
}

fn message(text: serde_json::Value) -> String {
    text.to_string()
}

impl Lock {
    fn state(&self) -> LinkState {
        let by = self.through.or_else(|| self.newest().map(|b| b.id));
        LinkState {
            phase: self.phase,
            browser: self
                .browsers
                .iter()
                .find(|b| Some(b.id) == by)
                .and_then(|b| b.name.clone()),
            away: self.covered,
            stuck: self.stuck,
            lost: self.phase != Phase::Off && self.through.is_none(),
            returns: self.returns,
            keys: self.keys.clone(),
        }
    }

    /// The browser used last, of those that said hello.
    fn newest(&self) -> Option<&Browser> {
        self.browsers
            .iter()
            .filter(|b| b.name.is_some())
            .max_by_key(|b| b.seen)
    }

    fn pid(&self) -> i64 {
        let of = |id| self.browsers.iter().find(|b| b.id == id);
        self.through.and_then(of).map_or(0, |b| b.pid)
    }

    fn tell(&self, what: &str) -> Vec<Do> {
        let to = self.through.into_iter();
        to.map(|id| Do::Tell(id, message(json!({ "do": what }))))
            .collect()
    }

    /// Has the browser used last open the link and lock to it.
    fn hold(&mut self) -> Vec<Do> {
        self.through = self.newest().map(|b| b.id);
        let (Some(id), Some(link)) = (self.through, &self.link) else {
            return Vec::new();
        };
        let lock = json!({ "do": "lock", "link": link.address, "whole": link.whole });
        vec![Do::Tell(id, message(lock)), Do::Raise(self.pid())]
    }

    fn begin(&mut self, session: &str, address: String, whole: bool, keys: String) -> Vec<Do> {
        let mut out = self.end();
        self.session = session.to_string();
        self.link = Some(Link { address, whole });
        self.phase = Phase::Waiting;
        self.keys = keys;
        self.returns = 0;
        self.returned_at = None;
        out.push(Do::Locked(true));
        out.extend(self.hold());
        out
    }

    fn end(&mut self) -> Vec<Do> {
        if self.phase == Phase::Off {
            return Vec::new();
        }
        let mut out = self.tell("end");
        out.extend(self.settle());
        self.phase = Phase::Off;
        self.link = None;
        self.through = None;
        self.here = false;
        self.stuck = false;
        out.push(Do::Locked(false));
        out
    }

    /// The user is back, or no longer held: whatever was under way about their being away is over.
    fn settle(&mut self) -> Vec<Do> {
        self.away_since = None;
        self.raised_at = None;
        self.from_browser = false;
        if std::mem::take(&mut self.covered) {
            vec![Do::Cover(false)]
        } else {
            Vec::new()
        }
    }

    /// The hotkey: lets go, or takes hold again.
    fn turn(&mut self) -> Vec<Do> {
        match self.phase {
            Phase::Off => Vec::new(),
            Phase::Waiting | Phase::On => {
                self.phase = Phase::Unlocked;
                self.here = false;
                self.stuck = false;
                let mut out = self.tell("unlock");
                out.extend(self.settle());
                out
            }
            Phase::Unlocked => {
                self.phase = Phase::Waiting;
                if self.through.is_none() {
                    return self.hold();
                }
                let mut out = self.tell("relock");
                out.push(Do::Raise(self.pid()));
                out
            }
        }
    }

    /// "Back to your link", on the overlay or in the composer.
    fn back(&mut self, now: i64) -> Vec<Do> {
        if !matches!(self.phase, Phase::Waiting | Phase::On) {
            return Vec::new();
        }
        if self.raised_at.is_some() {
            self.raised_at = Some(now);
        }
        let mut out = vec![Do::Raise(self.pid())];
        out.extend(self.tell("back"));
        out
    }

    /// "Lock this page": the page in front in the browser is the link from now on.
    fn take_page(&mut self) -> Vec<Do> {
        if self.phase != Phase::Waiting {
            return Vec::new();
        }
        let mut out = self.tell("here");
        out.push(Do::Raise(self.pid()));
        out
    }

    fn opened(&mut self, id: u64) {
        self.browsers.push(Browser {
            id,
            pid: 0,
            name: None,
            seen: 0,
        });
    }

    fn closed(&mut self, id: u64) -> Vec<Do> {
        self.browsers.retain(|b| b.id != id);
        if self.through != Some(id) {
            return Vec::new();
        }
        self.through = None;
        self.here = false;
        self.stuck = false;
        if self.phase == Phase::On {
            self.phase = Phase::Waiting;
        }
        self.settle()
    }

    fn heard(&mut self, id: u64, said: Said, version: &str, now: i64) -> Vec<Do> {
        self.seen += 1;
        let seen = self.seen;
        let Some(browser) = self.browsers.iter_mut().find(|b| b.id == id) else {
            return Vec::new();
        };
        let ours = self.through == Some(id);
        match said {
            Said::Host { pid } => browser.pid = pid,
            Said::Seen => browser.seen = seen,
            Said::Hello {
                browser: name,
                version: has,
            } => {
                browser.seen = seen;
                browser.name = Some(name.chars().filter(|c| !c.is_control()).take(40).collect());
                // Once: a copy of the extension somewhere else would never change.
                if has != version && !std::mem::replace(&mut self.renewed, true) {
                    return vec![Do::Tell(id, message(json!({ "do": "reload" })))];
                }
                if self.phase == Phase::Waiting && self.through.is_none() {
                    return self.hold();
                }
            }
            Said::Returned if ours && self.phase == Phase::On => self.count(now),
            Said::Returned => {}
            Said::State { phase, here, stuck } if ours => {
                // What it said before it heard of an unlock, or of a lock taken up again, is late.
                let late = match self.phase {
                    Phase::Off | Phase::Unlocked => true,
                    Phase::Waiting | Phase::On => phase == Phase::Unlocked,
                };
                if late {
                    return Vec::new();
                }
                self.phase = phase;
                self.stuck = stuck;
                self.here = here && phase == Phase::On;
                if self.here {
                    if self.raised_at.is_some() {
                        self.count(now);
                    }
                    return self.settle();
                }
                if phase == Phase::Waiting {
                    return self.settle();
                }
                self.away_since.get_or_insert(now);
            }
            Said::State { .. } => {}
        }
        Vec::new()
    }

    fn count(&mut self, now: i64) {
        if self.returned_at.is_none_or(|at| now - at >= ONCE_MS) {
            self.returns += 1;
        }
        self.returned_at = Some(now);
    }

    /// Whether the app in front has to be looked at.
    fn away(&self) -> bool {
        self.phase == Phase::On && !self.here
    }

    /// One look at the app in front, while the user is not on the link.
    fn look(&mut self, front: Place, now: i64) -> Vec<Do> {
        if !self.away() {
            return Vec::new();
        }
        match front {
            Place::Tilth => return self.settle(),
            Place::Nowhere => {
                // Behind a locked screen the clock of being away starts over.
                if self.raised_at.is_none() {
                    self.away_since = None;
                }
                return Vec::new();
            }
            Place::Overlay if !self.covered => return Vec::new(),
            Place::Browser | Place::Overlay | Place::Elsewhere => {}
        }
        let since = *self.away_since.get_or_insert(now);
        let in_browser = front == Place::Browser;
        let bring = match self.raised_at {
            None => now - since >= GRACE_MS,
            // Out of another app into a window of the browser without the link, such as an
            // incognito one, which the extension cannot see: once more, from there.
            Some(at) => in_browser && !self.from_browser && now - at >= GIVE_UP_MS,
        };
        match self.raised_at {
            _ if bring => {
                self.raised_at = Some(now);
                self.from_browser = in_browser;
                let mut out = vec![Do::Raise(self.pid())];
                out.extend(self.tell("back"));
                out
            }
            Some(at) if now - at >= GIVE_UP_MS && !self.covered && front == Place::Elsewhere => {
                self.covered = true;
                vec![Do::Cover(true)]
            }
            _ => Vec::new(),
        }
    }

    /// Whether the user is on the link, as far as the tracker counts: None when the lock has no
    /// say. A look past it that Tilth has not had to end yet is still time on it, so that no rule
    /// covers an app the user is about to be brought back from.
    fn where_is(&self) -> Option<bool> {
        if self.phase != Phase::On {
            None
        } else if self.here {
            Some(true)
        } else {
            self.away_since.map(|_| self.raised_at.is_none())
        }
    }
}

/// Where the user is, by the app in front.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place {
    /// The garden or the widget.
    Tilth,
    /// Tilth's own overlay, where a click brings it to the front.
    Overlay,
    Browser,
    /// A locked screen, or no window at all.
    Nowhere,
    Elsewhere,
}

/// Which of those an app in front is. On a Mac and Linux the browser is known by its process. On
/// Windows a shell starts the host, so it goes by the program's name there.
fn place(front: Front, overlay: impl Fn() -> bool, pid: i64, browser: &str) -> Place {
    match front {
        Front::Nobody => Place::Nowhere,
        Front::Own if overlay() => Place::Overlay,
        Front::Own => Place::Tilth,
        Front::Other { pid: at, .. } if pid != 0 && at == pid => Place::Browser,
        Front::Other { app, .. } if pid == 0 && Some(app.as_str()) == program(browser) => {
            Place::Browser
        }
        Front::Other { .. } => Place::Elsewhere,
    }
}

fn program(browser: &str) -> Option<&'static str> {
    match browser {
        "Google Chrome" | "Chromium" => Some("chrome"),
        "Microsoft Edge" => Some("msedge"),
        "Brave" => Some("brave"),
        _ => None,
    }
}

/// The lock as the app runs it.
pub struct LinkLock {
    app: AppHandle,
    /// Held from a change to the end of what follows from it, so that two changes at once cannot
    /// have their actions the wrong way round. Nothing done under it waits for another thread.
    order: Mutex<()>,
    lock: Mutex<Lock>,
    /// What time is counted from: the system's clock may be set while the user is away.
    began: Instant,
    says: Mutex<HashMap<u64, UnboundedSender<String>>>,
    wake: Mutex<Sender<()>>,
    version: String,
}

fn held<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// How often the app in front is looked at while the user is away, and whether the session is
/// still open while they are not.
const AWAY_EVERY: Duration = Duration::from_millis(250);
const OPEN_EVERY: Duration = Duration::from_secs(1);

/// Starts listening for browsers, and the thread that looks. For Tauri's state.
pub fn spawn(app: &AppHandle) -> Arc<LinkLock> {
    let (wake, waits) = mpsc::channel();
    let link = Arc::new(LinkLock {
        app: app.clone(),
        order: Mutex::default(),
        lock: Mutex::default(),
        began: Instant::now(),
        says: Mutex::default(),
        wake: Mutex::new(wake),
        version: linksetup::version(),
    });
    if let Ok(dir) = app.path().app_data_dir() {
        let ear = link.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = linkpipe::listen(&dir, ear).await {
                eprintln!("tilth: no browser can reach Tilth, so no link can be locked: {e}");
            }
        });
    }
    let looks = link.clone();
    std::thread::spawn(move || looks.watch(&waits));
    link
}

impl linkpipe::Ear for LinkLock {
    fn opened(&self, id: u64, say: UnboundedSender<String>) {
        held(&self.says).insert(id, say);
        self.change(|lock| {
            lock.opened(id);
            Vec::new()
        });
    }

    fn heard(&self, id: u64, line: &str) {
        // Not said why: a message that cannot be read is not repeated anywhere.
        let Ok(said) = serde_json::from_str::<Said>(line) else {
            eprintln!("tilth: the browser's extension said something Tilth does not know.");
            return;
        };
        self.change(|lock| lock.heard(id, said, &self.version, self.now()));
    }

    fn closed(&self, id: u64) {
        held(&self.says).remove(&id);
        self.change(|lock| lock.closed(id));
    }
}

impl LinkLock {
    fn now(&self) -> i64 {
        self.began.elapsed().as_millis() as i64
    }

    /// Changes the lock, then does what follows from it and tells the pages, once it is let go.
    fn change(&self, change: impl FnOnce(&mut Lock) -> Vec<Do>) {
        let _order = held(&self.order);
        let (todo, before, after) = {
            let mut lock = held(&self.lock);
            let before = lock.state();
            let todo = change(&mut lock);
            (todo, before, lock.state())
        };
        for one in todo {
            match one {
                Do::Tell(id, text) => {
                    if let Some(say) = held(&self.says).get(&id) {
                        // Gone in the meantime: `closed` follows.
                        let _ = say.send(text);
                    }
                }
                Do::Raise(pid) => raise(pid),
                Do::Cover(on) => lockin::cover_for_link(on),
                Do::Locked(on) => desktop::link_locked(&self.app, on),
            }
        }
        if before != after {
            if let Err(e) = self.app.emit(EVENT, &after) {
                eprintln!("tilth: {EVENT} not sent: {e}");
            }
            self.wake();
        }
    }

    fn wake(&self) {
        let _ = held(&self.wake).send(());
    }

    fn state(&self) -> LinkState {
        held(&self.lock).state()
    }

    /// The thread: asleep without a lock, and looking while there is one.
    fn watch(&self, waits: &Receiver<()>) {
        loop {
            let (locked, away, session) = {
                let lock = held(&self.lock);
                (lock.phase != Phase::Off, lock.away(), lock.session.clone())
            };
            let woken = if locked {
                waits.recv_timeout(if away { AWAY_EVERY } else { OPEN_EVERY })
            } else {
                waits.recv().map_err(|_| RecvTimeoutError::Disconnected)
            };
            if woken == Err(RecvTimeoutError::Disconnected) {
                return;
            }
            if !locked {
                continue;
            }
            // Stop ends the lock itself. This is for a session that ended any other way.
            if !self.is_open(&session) {
                self.change(|lock| {
                    // Another may have been locked meanwhile.
                    if lock.session == session {
                        lock.end()
                    } else {
                        Vec::new()
                    }
                });
                continue;
            }
            if away {
                // Not under the lock: a look at one of Tilth's windows asks the main thread.
                let front = tracker::front();
                let (pid, browser) = {
                    let lock = held(&self.lock);
                    (lock.pid(), lock.state().browser.unwrap_or_default())
                };
                let place = place(front, || lockin::in_front(&self.app), pid, &browser);
                self.change(|lock| lock.look(place, self.now()));
            }
        }
    }

    /// A database that cannot be read just now has ended nothing.
    fn is_open(&self, session: &str) -> bool {
        self.app
            .state::<AppState>()
            .with_db(|db| db.open_session())
            .map_or(true, |open| open.is_some_and(|s| s.id == session))
    }
}

/// Brings the browser to the front, as far as the system lets Tilth; the extension brings the
/// right window of it. On Windows only the program in front may hand the front on, which Tilth is
/// once its overlay was clicked.
fn raise(pid: i64) {
    #[cfg(target_os = "macos")]
    crate::mac::bring_forward(pid);
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};
        let _ = pid;
        // SAFETY: takes a number and gives one. Refused when Tilth is not in front.
        unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = pid;
}

/// Whether the user is on the link: None without a lock that is on. For the tracker.
pub fn where_is(app: &AppHandle) -> Option<bool> {
    held(&app.try_state::<Arc<LinkLock>>()?.lock).where_is()
}

/// Whether a session is locked to a link, let go of for now or not.
pub fn active(app: &AppHandle) -> bool {
    app.try_state::<Arc<LinkLock>>()
        .is_some_and(|link| held(&link.lock).phase != Phase::Off)
}

/// The hotkey was pressed.
pub fn turn(app: &AppHandle) {
    if let Some(link) = app.try_state::<Arc<LinkLock>>() {
        link.change(Lock::turn);
    }
}

/// The hotkey was changed.
pub fn keys_changed(app: &AppHandle, keys: &str) {
    if let Some(link) = app.try_state::<Arc<LinkLock>>() {
        link.change(|lock| {
            lock.keys = keys.to_string();
            Vec::new()
        });
    }
}

/// The session was stopped.
pub fn end(app: &AppHandle) {
    if let Some(link) = app.try_state::<Arc<LinkLock>>() {
        link.change(Lock::end);
    }
}

/// A link to lock a session to, before the session starts: checked, with the hotkey that unlocks
/// it taken. Main thread.
pub fn prepare(app: &AppHandle, address: &str) -> Result<(String, String), String> {
    let address = address.trim();
    // The page has read it by the extension's own rules; this only keeps out what is no link.
    if !(address.starts_with("https://") || address.starts_with("http://"))
        || address.len() > LINK_MAX
        || address.contains(char::is_whitespace)
    {
        return Err(NOT_A_LINK.to_string());
    }
    let link = app.try_state::<Arc<LinkLock>>().ok_or(NOT_READY)?;
    if link.state().browser.is_none() {
        return Err(NOT_READY.to_string());
    }
    let keys = desktop::take_link_key(app)?;
    Ok((address.to_string(), keys))
}

/// The session did not start after all: `prepare` is taken back, unless one that runs is locked.
pub fn not_begun(app: &AppHandle) {
    if !active(app) {
        desktop::link_locked(app, false);
    }
}

/// Locks the session that has just started, with what `prepare` gave.
pub fn begin(app: &AppHandle, session: &str, (address, keys): (String, String), whole: bool) {
    if let Some(link) = app.try_state::<Arc<LinkLock>>() {
        link.change(|lock| lock.begin(session, address, whole, keys));
    }
}

/// The commands (CLAUDE.md 3.2).
pub mod ipc {
    use tauri::State;

    use super::*;

    type Link<'a> = State<'a, Arc<LinkLock>>;

    #[tauri::command]
    pub fn get_link(link: Link<'_>) -> LinkState {
        link.state()
    }

    /// `action`: "relock" (after an unlock), "back" (go to the link) or "here" (lock the page the
    /// browser has in front). Unlocking is the hotkey's alone.
    #[tauri::command]
    pub fn link_do(link: Link<'_>, action: String) -> Result<LinkState, String> {
        let phase = link.state().phase;
        if phase == Phase::Off {
            return Err(NO_LOCK.to_string());
        }
        match action.as_str() {
            "relock" if phase == Phase::Unlocked => link.change(Lock::turn),
            "back" => link.change(|lock| lock.back(link.now())),
            "here" => link.change(Lock::take_page),
            _ => {}
        }
        Ok(link.state())
    }

    /// Writes the extension's files, tells the browsers who answers it, and shows the folder.
    #[tauri::command]
    pub fn set_up_link(app: AppHandle) -> Result<(), String> {
        desktop::must_stay_put()?;
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let folder = linksetup::set_up(&dir)?;
        linksetup::reveal(&folder);
        Ok(())
    }
}

#[cfg(test)]
#[path = "linklock_tests.rs"]
mod tests;
