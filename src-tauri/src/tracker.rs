//! The tracker's OS half (CLAUDE.md 2.7 "How P5 detects", 3.1, 3.5): a background thread that,
//! while the setting `tracker.on` is on, looks at the foreground window and the idle seconds
//! every 5 s, classes the look with the engine's classifier and hands the class to
//! `AppState::apply_sample`. The engine does the rest (sessions, runs, lock-in, the inbox).
//!
//! Privacy (2.7, 3.3): the window title exists only inside `read_system` and `Sampler::step` on
//! this thread. It is classed outside the database lock and dropped there; it is never logged,
//! stored, sent in an event or put in an error. What leaves this file is the class (state, rule
//! id, subject id), the foreground window's rectangle (for the overlay's monitor) and whether the
//! foreground window is Tilth's own.
//!
//! Rules `[DEFAULT, 2026-12-21]`:
//! - **A look** is the foreground window (active-win-pos-rs: its process path, falling back to
//!   the app name it reports, and its title) and the idle seconds (user-idle). Only the
//!   foreground window counts, so a second monitor changes nothing (3.5).
//! - **An error** reading the idle seconds is no sample: the engine's gap rule then counts at
//!   most 10 s for the next one, and nothing once 30 s have gone by.
//! - **No window** (the system says no window is in front: a locked screen on Windows, the
//!   moment of an Alt+Tab, an X11 desktop with nothing active) is a NEUTRAL sample with no app and
//!   no title, but only while the user is giving input (idle under 5 s). Otherwise it is no
//!   sample, so a locked screen ends the run after 30 s and counts nothing (3.5).
//! - **The lock screen** (`is_lock_screen`): Windows puts it in front as a window of its own, and
//!   it counts as no window. So do a Mac's lock screen, login window and screen saver.
//! - **Availability**: the tracker is available from the first look that could be a sample: a
//!   window found and the idle seconds read. Until then samples are not sent and a manual
//!   session keeps P2's clock. A system that has given no such look after 12 looks (a minute) is
//!   marked unavailable once, with a note on stderr (Wayland outside KWin and Hyprland, a
//!   headless session, or KWin and Hyprland with no `DISPLAY`, where idle cannot be read). It
//!   stays available once it has been, whatever the window (a locked screen can last hours and
//!   must not hand a session to the clock), unless the idle seconds then fail 12 looks in a row:
//!   it is unavailable again until a whole look returns.
//! - **Sleep and a reopened lid** (3.5): a gap of over 30 s between two looks means the machine
//!   slept. The engine counts nothing for it; here the idle seconds are reset at the wake, so
//!   the time asleep never reads as idle (no backfill).
//! - **An app too busy to say its title** (a Mac's, `Window::unanswered`): what is in front is not
//!   known, so a look that would be NEUTRAL is skipped, `UNANSWERED_LOOKS` in a row at most. A
//!   browser stuck on a page thus keeps the overlay up and counts as nothing until it answers. An
//!   app that never answers still gives samples after that, and rules on its name work at once.
//! - **Tilth in front while the overlay shows**: the look is skipped. Clicking the overlay brings
//!   it to the front, and that must not close the appearance as `ignored` before the click's
//!   answer lands. A skipped look costs nothing, since the next sample covers up to 10 s. Not on a
//!   Mac: a click on the overlay leaves the app in front there (`appkit::show_floating`), so Tilth
//!   in front is the garden, which the user went to, and the overlay must not stay over it.
//! - With `tracker.on` off, nothing is read at all.
//!
//! Per platform:
//! - Windows: GetForegroundWindow and GetLastInputInfo. Neither needs a permission.
//! - Linux: X11 (`_NET_ACTIVE_WINDOW` and the MIT-SCREEN-SAVER extension). The title is
//!   `_NET_WM_NAME`, or WM_NAME when that is empty (`x11_wm_name`: xterm and plain Xlib apps set
//!   only WM_NAME, and active-win-pos-rs gives them no title). Under Wayland the
//!   window comes from KWin or Hyprland only; elsewhere the tracker is unavailable. user-idle
//!   opens the X display with no null check, so idle is read only when `DISPLAY` is set and a
//!   window was just read.
//! - macOS (P8, `mac.rs`):
//!   - The title is what the app in front answers for its own window, which takes the Accessibility
//!     permission (`mac::front_title`), else what the list of windows says, which takes Screen
//!     Recording. Without either it is empty, so title rules never match and only app rules work.
//!     This thread also looks every 5 s whether macOS gave or took the permission, and the pages
//!     hear of it, so nobody has to restart Tilth for it.
//!   - The app is its bundle's path ("/Applications/Google Chrome.app"), so its key is the bundle's
//!     name in lowercase ("google chrome").
//!   - active-win-pos-rs finds no window for an app that has none open (Finder in front of the
//!     desktop) and takes the frontmost piece of one that has several, a floating video too. So the
//!     app in front is asked for by itself when it has none, as Windows has its desktop in front as
//!     a window, and else its ordinary window is looked for (`mac::working_window`).
//!   - A locked screen, another user's session in front (fast user switching), a screen saver and a
//!     display that sleeps are no window. macOS leaves the last app in front in the last three.
//!   - The idle seconds are this session's own, not user-idle's (`mac::idle_s`).
//!   - AppKit's objects are let go at the end of each look, since this thread has no pool of its
//!     own to do it.
//!   - Rectangles are in points, not pixels.
//!   - App Nap is held off while the tracker is on or a session is open (`mac::hold_off_nap`).

use std::sync::Mutex;
use std::sync::mpsc::{self, RecvTimeoutError, Sender, TryRecvError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::classify::{Class, Sample, State, normalize_app};
use crate::commands::{AppState, now_ms};
use crate::linklock;
use crate::lockin;
use crate::mac;

/// Seconds between two looks (2.7).
pub const LOOK_S: u64 = 5;
/// A gap between two looks longer than this means the machine slept (the engine's sleep gap).
const SLEEP_GAP_MS: i64 = 30_000;
/// Looks with no window, from launch, before the tracker is marked unavailable.
const GIVE_UP_LOOKS: u32 = 12;
/// Idle seconds under which "no window" still counts as the user being at the machine.
const ACTIVE_IDLE_S: i64 = LOOK_S as i64;
/// Looks in a row passed over because the app in front did not answer for its title. With two, the
/// next sample comes 15 s after the last, well inside the engine's sleep gap, so no run ends.
const UNANSWERED_LOOKS: u32 = 2;

/// A window's place on screen, in the system's units (pixels on Windows and X11, points on
/// macOS).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The foreground window, as one look sees it.
pub struct Window {
    /// The process path or name; `classify::normalize_app` makes it the rule key.
    pub app: String,
    /// Never leaves this file.
    pub title: String,
    /// Whether the app did not answer when asked for its title, and nothing else gave one.
    pub unanswered: bool,
    /// Whether the window belongs to this process (the garden or the overlay).
    pub own: bool,
    pub rect: Option<Rect>,
}

/// One look at the system.
pub struct Look {
    /// None when the system says no window is in front, or could not say.
    pub window: Option<Window>,
    /// Seconds since the last keyboard or mouse input; None when it could not be read.
    pub idle_s: Option<i64>,
    /// In a session locked to a link (linklock.rs), whether the user is on it. None when the lock
    /// has no say.
    pub on_link: Option<bool>,
}

/// The app in front, for the link lock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Front {
    /// A locked screen, a sleeping display, or no window.
    Nobody,
    /// One of Tilth's own windows.
    Own,
    /// `app` is the rule key (`classify::normalize_app`).
    Other { pid: i64, app: String },
}

/// What `Sampler::step` did with a look.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stepped {
    /// A sample went to the engine.
    Sampled,
    /// No sample: the look could not be read, or it is not one to count.
    Skipped,
}

/// The tracker's memory between looks. Holds no title.
#[derive(Debug, Default)]
pub struct Sampler {
    /// The wall clock of the last look, Unix ms.
    last_look: Option<i64>,
    /// The wall clock of the last wake from sleep; idle is counted from here at most.
    woke_at: Option<i64>,
    /// Whether a look has ever found a window.
    found: bool,
    /// Looks since launch that found no window, while none has.
    misses: u32,
    /// Looks in a row, once found, whose idle time could not be read.
    idle_misses: u32,
    /// Looks passed over since an app in front last answered for its title.
    unanswered: u32,
}

impl Sampler {
    pub fn new() -> Sampler {
        Sampler::default()
    }

    /// Forgets the last look, so the next look after `tracker.on` comes back is not taken for a
    /// wake from sleep. Idle is the engine's business then: its gap rule counts nothing.
    pub fn pause(&mut self) {
        self.last_look = None;
    }

    /// Takes one look made at `now` (Unix ms) and sends its sample to `state`, if it is one.
    pub fn step(&mut self, look: Look, now: i64, state: &AppState) -> Stepped {
        if let Some(last) = self.last_look
            && now - last > SLEEP_GAP_MS
        {
            self.woke_at = Some(now);
        }
        self.last_look = Some(now);

        let Look {
            window,
            idle_s,
            on_link,
        } = look;
        // Found only by a look that can become a sample: a window and the idle time both read.
        // Where idle can never be read (Linux with no DISPLAY, e.g. Wayland on KWin or
        // Hyprland), no look ever could, so the tracker stays unavailable and a manual session
        // keeps P2's clock rather than waiting for samples that never come.
        if window.is_some() && idle_s.is_some() {
            self.idle_misses = 0;
            if !self.found {
                self.found = true;
                if let Err(e) = state.set_tracker_available(true, now, Instant::now()) {
                    eprintln!("tilth: the tracker could not start: {e}");
                }
            }
        } else if self.found && idle_s.is_none() {
            self.idle_misses = self.idle_misses.saturating_add(1);
            if self.idle_misses == GIVE_UP_LOOKS {
                // Idle stopped being readable: back to the clock until a whole look returns.
                self.found = false;
                self.misses = GIVE_UP_LOOKS;
                eprintln!("tilth: idle time cannot be read, so manual sessions keep the clock.");
                if let Err(e) = state.set_tracker_available(false, now, Instant::now()) {
                    eprintln!("tilth: {e}");
                }
            }
        }
        if !self.found {
            self.misses = self.misses.saturating_add(1);
            if self.misses == GIVE_UP_LOOKS {
                eprintln!(
                    "tilth: the system gives no sampleable foreground window, so manual sessions keep the clock."
                );
                if let Err(e) = state.set_tracker_available(false, now, Instant::now()) {
                    eprintln!("tilth: {e}");
                }
            }
            return Stepped::Skipped;
        }
        let Some(idle) = idle_s else {
            return Stepped::Skipped;
        };
        let locked = idle >= ACTIVE_IDLE_S;
        // Asleep is not idle: after a wake, idle counts from the wake at most.
        let idle = match self.woke_at {
            Some(woke) => idle.min(((now - woke) / 1000).max(0)),
            None => idle,
        }
        .max(0);
        let unanswered = window.as_ref().is_some_and(|w| w.unanswered);
        if !unanswered {
            self.unanswered = 0;
        }
        let sample = match window {
            // Locked: nobody is studying, so nothing is counted and the engine's gap rule ends
            // the run (CLAUDE.md 3.5). Input under 5 s ago still counts, because Windows has been
            // seen to keep this window in front for a while after an unlock.
            Some(window) if locked && is_lock_screen(&window.app, ON_MAC) => {
                return Stepped::Skipped;
            }
            Some(window) => {
                if !ON_MAC && window.own && matches!(state.lockin_showing(now), Ok(Some(_))) {
                    return Stepped::Skipped;
                }
                if let Some(rect) = window.rect {
                    lockin::note_foreground(rect);
                }
                Sample {
                    app: window.app,
                    title: window.title,
                    idle_s: idle,
                }
            }
            None if idle < ACTIVE_IDLE_S => Sample {
                app: String::new(),
                title: String::new(),
                idle_s: idle,
            },
            None => return Stepped::Skipped,
        };
        // Classed here, outside the lock; only the class goes on.
        let class = match state.classifier() {
            Ok(classifier) => by_link(classifier.classify(&sample), on_link),
            Err(e) => {
                eprintln!("tilth: the rules could not be read: {e}");
                return Stepped::Skipped;
            }
        };
        drop(sample);
        if unanswered && class.state == State::Neutral && self.unanswered < UNANSWERED_LOOKS {
            self.unanswered += 1;
            return Stepped::Skipped;
        }
        match state.apply_sample(&class, now) {
            Ok(()) => Stepped::Sampled,
            Err(e) => {
                eprintln!("tilth: a sample was not counted: {e}");
                Stepped::Skipped
            }
        }
    }
}

const ON_MAC: bool = cfg!(target_os = "macos");

/// A sample in a session locked to a link: on it is study and away from it is distracted, whatever
/// the rules say of the app or the page. No rule brought the user there, so none is named and no
/// blocked attempt is written. Idle stays idle.
fn by_link(class: Class, on_link: Option<bool>) -> Class {
    match on_link {
        Some(_) if class.state == State::Idle => class,
        Some(true) => Class::of(State::Study),
        Some(false) => Class::of(State::Distract),
        None => class,
    }
}

/// Whether an app is the system's lock screen, which is in front like any other: Windows' own, or a
/// Mac's login window and screen saver.
fn is_lock_screen(app: &str, mac: bool) -> bool {
    let key = normalize_app(app);
    if mac {
        key == "loginwindow" || key == "screensaverengine"
    } else {
        key == "lockapp"
    }
}

/// user-idle's seconds as the tracker counts them. On Windows it subtracts two 32-bit
/// millisecond ticks in an order that lets input between them wrap the answer to 49.7 days, so
/// an answer within a minute of that is input made just now.
#[cfg(any(not(target_os = "macos"), test))]
fn idle_seconds(read: u64) -> i64 {
    const WRAP_S: u64 = u32::MAX as u64 / 1000;
    if cfg!(windows) && (WRAP_S - 60..=WRAP_S).contains(&read) {
        return 0;
    }
    i64::try_from(read).unwrap_or(i64::MAX)
}

/// Reads the foreground window and the idle seconds.
pub fn read_system() -> Look {
    // A panic in a platform call (user-idle subtracts tick counts that can wrap on Windows)
    // costs one look, not the tracker. Release builds abort on panic, and there the
    // subtraction wraps instead of panicking.
    std::panic::catch_unwind(read_system_unguarded).unwrap_or(Look {
        window: None,
        idle_s: None,
        on_link: None,
    })
}

/// The app in front, for the link lock (linklock.rs), which asks more often than the tracker while
/// the user is away from the link. Notes where its window is, for the overlay's monitor. No title
/// leaves this file.
pub fn front() -> Front {
    std::panic::catch_unwind(front_unguarded).unwrap_or(Front::Nobody)
}

#[cfg(target_os = "macos")]
fn front_unguarded() -> Front {
    objc2::rc::autoreleasepool(|_| {
        let windows = mac::windows();
        if mac::away() || mac::display_asleep() || mac::saver_up(&windows) {
            return Front::Nobody;
        }
        let Some((pid, app)) = mac::front_app() else {
            return Front::Nobody;
        };
        let rect = mac::working_window(&windows, pid).map(|(rect, _)| rect);
        front_of(pid, &app, pid == i64::from(std::process::id()), rect)
    })
}

#[cfg(not(target_os = "macos"))]
fn front_unguarded() -> Front {
    front_window().map_or(Front::Nobody, |(pid, window)| {
        front_of(pid, &window.app, window.own, window.rect)
    })
}

fn front_of(pid: i64, app: &str, own: bool, rect: Option<Rect>) -> Front {
    if own {
        return Front::Own;
    }
    if is_lock_screen(app, ON_MAC) {
        return Front::Nobody;
    }
    if let Some(rect) = rect {
        lockin::note_foreground(rect);
    }
    Front::Other {
        pid,
        app: normalize_app(app),
    }
}

#[cfg(target_os = "macos")]
fn read_system_unguarded() -> Look {
    objc2::rc::autoreleasepool(|_| {
        let idle_s = mac::idle_s();
        let windows = mac::windows();
        if mac::away() || mac::display_asleep() || mac::saver_up(&windows) {
            return Look {
                window: None,
                idle_s,
                on_link: None,
            };
        }
        let front = match front_window() {
            Some((pid, mut window)) => {
                if let Some((rect, title)) = mac::working_window(&windows, pid) {
                    window.rect = Some(rect);
                    if let Some(title) = title {
                        window.title = title;
                    }
                }
                Some((pid, window))
            }
            None => mac::front_app().map(|(pid, app)| {
                let window = Window {
                    app,
                    title: String::new(),
                    unanswered: false,
                    own: pid == i64::from(std::process::id()),
                    rect: None,
                };
                (pid, window)
            }),
        };
        let window = front.map(|(pid, mut window)| {
            // Not Tilth's own: see `front_title`.
            if !window.own {
                match mac::front_title(pid) {
                    Ok(Some(title)) => window.title = mac::shown_title(&window.app, title),
                    Err(mac::Untold::Stuck) => window.unanswered = window.title.is_empty(),
                    Ok(None) | Err(mac::Untold::Refused) => {}
                }
            }
            window
        });
        Look {
            window,
            idle_s,
            on_link: None,
        }
    })
}

#[cfg(not(target_os = "macos"))]
fn read_system_unguarded() -> Look {
    let window = front_window().map(|(_, window)| window);
    let idle_s = if idle_readable(window.is_some()) {
        user_idle::UserIdle::get_time()
            .ok()
            .map(|t| idle_seconds(t.as_seconds()))
    } else {
        None
    };
    Look {
        window,
        idle_s,
        on_link: None,
    }
}

/// The foreground window as active-win-pos-rs gives it, after its process.
fn front_window() -> Option<(i64, Window)> {
    active_win_pos_rs::get_active_window().ok().map(|w| {
        let path = w.process_path.to_string_lossy();
        let app = if path.is_empty() {
            w.app_name
        } else {
            path.into_owned()
        };
        let p = w.position;
        let rect = (p.width > 0.0 && p.height > 0.0).then_some(Rect {
            x: p.x,
            y: p.y,
            width: p.width,
            height: p.height,
        });
        let title = if w.title.is_empty() {
            x11_wm_name(&w.window_id).unwrap_or_default()
        } else {
            w.title
        };
        let own = w.process_id == u64::from(std::process::id());
        let pid = i64::try_from(w.process_id).unwrap_or(-1);
        let window = Window {
            app,
            title,
            unanswered: false,
            own,
            rect,
        };
        (pid, window)
    })
}

/// The X11 window's WM_NAME, for a window whose title active-win-pos-rs gave as empty. The
/// crate reads `_NET_WM_NAME` first and falls back to WM_NAME only when that read errs, but a
/// window without the property answers with an empty value, not an error, so a window that sets
/// only WM_NAME (xterm, plain Xlib apps) had no title and title rules never matched it. None
/// when the id is not an X11 window id (a Wayland compositor's), no display answers, or the
/// window has no WM_NAME either. The title stays in this file, as every title does.
#[cfg(target_os = "linux")]
fn x11_wm_name(window_id: &str) -> Option<String> {
    use xcb::{XidNew, x};
    let id: u32 = window_id.parse().ok().filter(|&id| id != 0)?;
    if std::env::var_os("DISPLAY").is_none_or(|d| d.is_empty()) {
        return None;
    }
    let (conn, _) = xcb::Connection::connect(None).ok()?;
    // A stale or foreign id makes the request fail with BadWindow, an error here.
    let window = x::Window::new(id);
    let cookie = conn.send_request(&x::GetProperty {
        delete: false,
        window,
        property: x::ATOM_WM_NAME,
        r#type: x::ATOM_ANY,
        long_offset: 0,
        long_length: 1024,
    });
    let reply = conn.wait_for_reply(cookie).ok()?;
    if reply.format() != 8 {
        return None;
    }
    let title = decode_wm_name(reply.r#type() == x::ATOM_STRING, reply.value::<u8>());
    (!title.is_empty()).then_some(title)
}

#[cfg(not(target_os = "linux"))]
fn x11_wm_name(_window_id: &str) -> Option<String> {
    None
}

/// WM_NAME's bytes as text: type STRING is Latin-1 (ICCCM 2.7.1); UTF8_STRING, and the ASCII
/// part of COMPOUND_TEXT, read as UTF-8. Trailing NULs are dropped.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn decode_wm_name(latin1: bool, bytes: &[u8]) -> String {
    let end = bytes.iter().rposition(|&b| b != 0).map_or(0, |i| i + 1);
    let bytes = &bytes[..end];
    if latin1 {
        bytes.iter().map(|&b| char::from(b)).collect()
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// Whether user-idle may be called. Its X11 code dereferences the display without checking
/// that it opened, so on Linux it runs only with `DISPLAY` set; a window just read through X11
/// says the display answers. Without a window, the display is trusted when `DISPLAY` is set.
#[cfg(target_os = "linux")]
fn idle_readable(_window_read: bool) -> bool {
    std::env::var_os("DISPLAY").is_some_and(|d| !d.is_empty())
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn idle_readable(_window_read: bool) -> bool {
    true
}

/// The tracker thread and the way to stop it.
pub struct Tracker(Mutex<Option<(Sender<()>, JoinHandle<()>)>>);

/// How long a quit waits for a look under way.
const STOP_WAIT: Duration = Duration::from_secs(1);

/// Starts the tracker thread. It sleeps on a channel, so `stop` ends it at once.
pub fn spawn(app: AppHandle) -> Tracker {
    let (stop, wait) = mpsc::channel::<()>();
    let handle = std::thread::spawn(move || {
        let mut sampler = Sampler::new();
        while let Err(RecvTimeoutError::Timeout) = wait.recv_timeout(Duration::from_secs(LOOK_S)) {
            let state = app.state::<AppState>();
            // A garden that would not open (P7) has nothing to track.
            if state.recovery().is_some() {
                mac::hold_off_nap(false);
                sampler.pause();
                continue;
            }
            state.set_titles_readable(mac::titles_readable());
            let on = state.with_db(|db| {
                let on = db.tracker_on()?;
                Ok((on, on || db.open_session()?.is_some()))
            });
            match on {
                Ok((true, _)) => mac::hold_off_nap(true),
                Ok((false, open)) => {
                    mac::hold_off_nap(open);
                    sampler.pause();
                    continue;
                }
                Err(e) => {
                    eprintln!("tilth: {e}");
                    continue;
                }
            }
            let look = Look {
                on_link: linklock::where_is(&app),
                ..read_system()
            };
            // Told to stop during the look: a quit may have given up waiting and saved the last
            // tick already.
            if !matches!(wait.try_recv(), Err(TryRecvError::Empty)) {
                return;
            }
            sampler.step(look, now_ms(), &state);
        }
    });
    Tracker(Mutex::new(Some((stop, handle))))
}

/// Stops the tracker thread and waits for it, so no sample lands after the last tick. The wait
/// has an end: this is the main thread, and on Windows a look at one of Tilth's own windows asks
/// the main thread for its title, so waiting for good could be for ever.
pub fn stop(app: &AppHandle) {
    if let Some(tracker) = app.try_state::<Tracker>()
        && let Some((stop, handle)) = tracker.0.lock().unwrap_or_else(|e| e.into_inner()).take()
    {
        let _ = stop.send(());
        let end = Instant::now() + STOP_WAIT;
        while !handle.is_finished() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::commands::EventSink;
    use crate::db::{Db, Event, RuleInput};

    const T0: i64 = 1_800_000_000_000;

    #[derive(Default)]
    struct Heard(Mutex<Vec<Event>>);

    struct Ear(Arc<Heard>);

    impl EventSink for Ear {
        fn emit(&self, event: &Event) {
            self.0.0.lock().unwrap().push(event.clone());
        }
    }

    fn window(app: &str, title: &str) -> Option<Window> {
        Some(Window {
            app: app.to_string(),
            title: title.to_string(),
            unanswered: false,
            own: false,
            rect: None,
        })
    }

    fn look(window: Option<Window>, idle_s: i64) -> Look {
        Look {
            window,
            idle_s: Some(idle_s),
            on_link: None,
        }
    }

    fn setup() -> (AppState, Arc<Heard>, String) {
        let mut db = Db::open_in_memory(T0).unwrap();
        let s = db.create_subject("Econ", None, None, T0).unwrap();
        let state = AppState::new(db);
        let heard = Arc::new(Heard::default());
        state.set_sink(Box::new(Ear(heard.clone())));
        (state, heard, s.id)
    }

    fn samples(heard: &Heard) -> Vec<String> {
        heard
            .0
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                Event::Sample(s) => Some(s.state.as_str().to_string()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn nothing_is_sent_until_a_window_is_found() {
        let (state, heard, _) = setup();
        let mut sampler = Sampler::new();
        let mut now = T0;
        for _ in 0..GIVE_UP_LOOKS + 3 {
            now += 5_000;
            assert_eq!(sampler.step(look(None, 0), now, &state), Stepped::Skipped);
        }
        assert!(samples(&heard).is_empty());
        let g = state.garden(None, now, Instant::now()).unwrap();
        assert!(!g.tracker.available, "never found a window");

        now += 5_000;
        assert_eq!(
            sampler.step(look(window("C:\\x\\Code.exe", "notes"), 0), now, &state),
            Stepped::Sampled,
            "the engine takes it"
        );
        assert!(
            samples(&heard).is_empty(),
            "with no session open and nothing studied, it says nothing"
        );
        let g = state.garden(None, now, Instant::now()).unwrap();
        assert!(g.tracker.available, "a window makes it available");
        let told = |heard: &Heard| {
            let heard = heard.0.lock().unwrap();
            heard
                .iter()
                .filter(|e| matches!(e, Event::TrackerSeen))
                .count()
        };
        assert_eq!(told(&heard), 1, "and the pages hear of it");
        now += 5_000;
        sampler.step(look(window("C:\\x\\Code.exe", "notes"), 0), now, &state);
        assert_eq!(told(&heard), 1, "once");
    }

    #[test]
    fn a_window_with_no_idle_reading_never_makes_it_available() {
        let (state, heard, subject) = setup();
        let mut sampler = Sampler::new();
        let unread = || Look {
            window: window("notes", "x"),
            idle_s: None,
            on_link: None,
        };
        let mut now = T0;
        state.start(&subject, now, Instant::now()).unwrap();
        for _ in 0..GIVE_UP_LOOKS + 3 {
            now += 5_000;
            assert_eq!(sampler.step(unread(), now, &state), Stepped::Skipped);
        }
        let g = state.garden(None, now, Instant::now()).unwrap();
        assert!(!g.tracker.available, "no look could ever be a sample");
        assert!(samples(&heard).is_empty());

        // Found by a whole look, then idle fails 12 looks in a row: unavailable again.
        now += 5_000;
        assert_eq!(
            sampler.step(look(window("notes", "x"), 0), now, &state),
            Stepped::Sampled
        );
        assert!(
            state
                .garden(None, now, Instant::now())
                .unwrap()
                .tracker
                .available
        );
        for _ in 0..GIVE_UP_LOOKS {
            now += 5_000;
            sampler.step(unread(), now, &state);
        }
        assert!(
            !state
                .garden(None, now, Instant::now())
                .unwrap()
                .tracker
                .available,
            "idle stopped being readable: the session goes back to the clock"
        );
    }

    #[test]
    fn a_manual_session_hears_each_look() {
        let (state, heard, subject) = setup();
        let mut sampler = Sampler::new();
        sampler.step(look(window("notes", "x"), 0), T0, &state);
        state.start(&subject, T0, Instant::now()).unwrap();
        let mut now = T0;
        for idle in [0, 1, 2] {
            now += 5_000;
            assert_eq!(
                sampler.step(look(window("notes", "x"), idle), now, &state),
                Stepped::Sampled
            );
        }
        // No window while the user types: neutral. No window and nobody there: no sample.
        now += 5_000;
        assert_eq!(sampler.step(look(None, 1), now, &state), Stepped::Sampled);
        now += 5_000;
        assert_eq!(sampler.step(look(None, 60), now, &state), Stepped::Skipped);
        // Idle could not be read: no sample.
        now += 5_000;
        let unread = Look {
            window: window("notes", "x"),
            idle_s: None,
            on_link: None,
        };
        assert_eq!(sampler.step(unread, now, &state), Stepped::Skipped);
        assert_eq!(samples(&heard), ["neutral"; 4]);
    }

    #[test]
    fn a_wake_resets_idle() {
        let (state, heard, subject) = setup();
        state
            .set_setting("idle.s", "60", T0, Instant::now())
            .unwrap();
        let mut sampler = Sampler::new();
        sampler.step(look(window("notes", "x"), 0), T0, &state);
        state.start(&subject, T0, Instant::now()).unwrap();
        // An hour asleep: the system says 3600 s idle, but only 5 s have passed since the wake.
        let woke = T0 + 3_600_000;
        sampler.step(look(window("notes", "x"), 3_600), woke, &state);
        sampler.step(look(window("notes", "x"), 3_605), woke + 5_000, &state);
        assert_eq!(samples(&heard), ["neutral", "neutral"]);
        // Once the user really is away past the limit, it is idle again.
        for n in 2..=13 {
            sampler.step(
                look(window("notes", "x"), 3_600 + n * 5),
                woke + n * 5_000,
                &state,
            );
        }
        let heard = samples(&heard);
        assert_eq!(heard[..12], ["neutral"; 12]);
        assert_eq!(heard[12..], ["idle", "idle"]);
    }

    #[test]
    fn a_locked_screen_counts_nothing_and_ends_the_run() {
        let (state, heard, subject) = setup();
        let lock = if ON_MAC {
            "/System/Library/CoreServices/loginwindow.app"
        } else {
            r"C:\Windows\SystemApps\Microsoft.LockApp_cw5n1h2txyewy\LockApp.exe"
        };
        let mut sampler = Sampler::new();
        sampler.step(look(window("notes", "x"), 0), T0, &state);
        state.start(&subject, T0, Instant::now()).unwrap();
        for n in 1..=12 {
            sampler.step(look(window("notes", "x"), 0), T0 + n * 5_000, &state);
        }
        // Locked for ten minutes with the computer awake, then a minute more of study.
        for n in 13..=132 {
            let stepped =
                sampler.step(look(window(lock, ""), (n - 12) * 5), T0 + n * 5_000, &state);
            assert_eq!(stepped, Stepped::Skipped);
        }
        for n in 133..=145 {
            sampler.step(look(window("notes", "x"), 0), T0 + n * 5_000, &state);
        }
        assert_eq!(samples(&heard), ["neutral"; 25]);
        let open = state
            .open_now(T0 + 145 * 5_000, Instant::now())
            .unwrap()
            .unwrap();
        assert_eq!((open.focused_s, open.idle_s), (115, 0));
        // In front but being typed at: Windows can leave it there after an unlock.
        let at = T0 + 146 * 5_000;
        let stepped = sampler.step(look(window(lock, ""), 1), at, &state);
        assert_eq!(stepped, Stepped::Sampled);
        // Waking onto it counts nothing either.
        let woke = at + 3_600_000;
        let stepped = sampler.step(look(window(lock, ""), 3_600), woke, &state);
        assert_eq!(stepped, Stepped::Skipped);
    }

    #[test]
    fn each_system_has_its_own_lock_screen() {
        let lock = r"C:\Windows\SystemApps\Microsoft.LockApp_cw5n1h2txyewy\LockApp.exe";
        assert!(is_lock_screen(lock, false));
        assert!(!is_lock_screen(lock, true));
        for app in [
            "/System/Library/CoreServices/loginwindow.app",
            "/System/Library/CoreServices/ScreenSaverEngine.app",
            "loginwindow",
        ] {
            assert!(is_lock_screen(app, true), "{app}");
            assert!(!is_lock_screen(app, false), "{app}");
        }
        assert!(!is_lock_screen("/System/Applications/Notes.app", true));
    }

    #[test]
    fn a_wrapped_idle_time_is_input_just_now() {
        assert_eq!((idle_seconds(0), idle_seconds(3_600)), (0, 3_600));
        let wrapped = u64::from(u32::MAX) / 1000;
        let read = if cfg!(windows) { 0 } else { wrapped as i64 };
        assert_eq!(idle_seconds(wrapped), read);
        assert_eq!(idle_seconds(u64::MAX), i64::MAX);
    }

    #[test]
    fn tilth_in_front_while_the_overlay_shows_is_skipped_but_on_a_mac() {
        let (state, heard, subject) = setup();
        state
            .with_db(|db| {
                db.create_rule(
                    &RuleInput {
                        kind: "block".into(),
                        match_on: "title".into(),
                        pattern: "videos".into(),
                        label: "Videos".into(),
                        subject_id: None,
                        enabled: None,
                        flag: None,
                    },
                    T0,
                )
            })
            .unwrap();
        let mut sampler = Sampler::new();
        sampler.step(look(window("notes", "x"), 0), T0, &state);
        state.start(&subject, T0, Instant::now()).unwrap();
        sampler.step(look(window("browser", "videos"), 0), T0 + 5_000, &state);
        assert!(state.lockin_showing(T0 + 5_000).unwrap().is_some());
        let own = Some(Window {
            app: "tilth".into(),
            title: "Tilth".into(),
            unanswered: false,
            own: true,
            rect: None,
        });
        let stepped = sampler.step(look(own, 0), T0 + 10_000, &state);
        if ON_MAC {
            assert_eq!(stepped, Stepped::Sampled, "the user went to the garden");
            assert!(state.lockin_showing(T0 + 10_000).unwrap().is_none());
            return;
        }
        assert_eq!(stepped, Stepped::Skipped);
        assert!(
            state.lockin_showing(T0 + 10_000).unwrap().is_some(),
            "still up for the click"
        );
        state.lockin_respond("back", T0 + 11_000).unwrap();
        assert_eq!(
            samples(&heard),
            ["distract"],
            "the skipped look sent nothing"
        );
    }

    /// A window of an app that did not answer for its title.
    fn stuck(app: &str) -> Option<Window> {
        window(app, "").map(|w| Window {
            unanswered: true,
            ..w
        })
    }

    /// A manual session with a block rule on titles and one on an app's name.
    fn blocking() -> (AppState, Arc<Heard>, Sampler) {
        let (state, heard, subject) = setup();
        for (match_on, pattern) in [("title", "- YouTube"), ("app", "steam")] {
            let rule = RuleInput {
                kind: "block".into(),
                match_on: match_on.into(),
                pattern: pattern.into(),
                label: pattern.into(),
                subject_id: None,
                enabled: None,
                flag: None,
            };
            state.with_db(|db| db.create_rule(&rule, T0)).unwrap();
        }
        let mut sampler = Sampler::new();
        sampler.step(look(window("notes", "x"), 0), T0, &state);
        state.start(&subject, T0, Instant::now()).unwrap();
        (state, heard, sampler)
    }

    #[test]
    fn a_browser_too_busy_to_answer_keeps_the_overlay() {
        const CHROME: &str = "/Applications/Google Chrome.app";
        let (state, heard, mut sampler) = blocking();
        let mut now = T0;
        let mut step = |window, idle| {
            now += 5_000;
            let stepped = sampler.step(look(window, idle), now, &state);
            let showing = state.lockin_showing(now).unwrap().map(|s| s.block_id);
            (stepped, showing)
        };
        let video = || window(CHROME, "Lo-fi beats - YouTube - Google Chrome");
        let (_, first) = step(video(), 0);
        assert!(first.is_some());
        for _ in 0..3 {
            assert_eq!(step(stuck(CHROME), 0), (Stepped::Skipped, first.clone()));
            assert_eq!(step(stuck(CHROME), 1), (Stepped::Skipped, first.clone()));
            // It answers again: the same visit, and the time in between is no focus.
            assert_eq!(step(video(), 0), (Stepped::Sampled, first.clone()));
        }
        let (_, none) = step(window(CHROME, "Essay - Google Docs - Google Chrome"), 0);
        assert_eq!(none, None, "a page that is not blocked still takes it down");
        assert_eq!(
            samples(&heard),
            ["distract", "distract", "distract", "distract", "study"]
        );
        let open = state.open_now(now, Instant::now()).unwrap().unwrap();
        assert_eq!(open.focused_s, 5, "the essay's alone");
    }

    #[test]
    fn an_app_that_never_answers_still_gives_samples() {
        let (state, heard, mut sampler) = blocking();
        let mut now = T0;
        let mut step = |window, idle| {
            now += 5_000;
            sampler.step(look(window, idle), now, &state)
        };
        for n in 0..12 {
            let skipped = n < UNANSWERED_LOOKS;
            let stepped = step(stuck("game"), 0);
            assert_eq!(stepped == Stepped::Skipped, skipped, "look {n}");
        }
        // Away from the keyboard, and rules on its name: no title is needed.
        assert_eq!(step(window("notes", "x"), 0), Stepped::Sampled);
        assert_eq!(step(stuck("game"), 600), Stepped::Sampled);
        assert_eq!(step(stuck("/Applications/Steam.app"), 0), Stepped::Sampled);
        assert!(state.lockin_showing(now).unwrap().is_some());
        let heard = samples(&heard);
        assert_eq!(heard[..11], ["neutral"; 11]);
        assert_eq!(heard[11..], ["idle", "distract"]);
        let open = state.open_now(now, Instant::now()).unwrap().unwrap();
        // The session's first sample stands for no time, and the ten after it for 5 s each.
        assert_eq!((open.focused_s, open.idle_s, open.distracted_s), (50, 5, 5));
    }

    #[test]
    fn wm_name_decodes_latin1_and_utf8() {
        assert_eq!(
            decode_wm_name(true, b"Funny cats - YouTube"),
            "Funny cats - YouTube"
        );
        // STRING is Latin-1: 0xE9 is e-acute, not a broken UTF-8 byte.
        assert_eq!(decode_wm_name(true, b"Caf\xe9 notes"), "Caf\u{e9} notes");
        assert_eq!(
            decode_wm_name(false, "\u{6c49}\u{8bed} HSK".as_bytes()),
            "\u{6c49}\u{8bed} HSK"
        );
        assert_eq!(decode_wm_name(false, b"Docs\0\0"), "Docs");
        assert_eq!(decode_wm_name(true, b"\0"), "");
        assert_eq!(decode_wm_name(false, b""), "");
    }

    #[test]
    fn wm_name_needs_an_x11_window_id() {
        // A Wayland compositor's ids (KWin's UUIDs, Hyprland's hex addresses) and the null
        // window are never looked up.
        assert_eq!(x11_wm_name(""), None);
        assert_eq!(x11_wm_name("0"), None);
        assert_eq!(x11_wm_name("0x55d1c2a0"), None);
        assert_eq!(x11_wm_name("{6f1c9e0e-2b1a-4d6e-9a59-0d1c1f3b9a10}"), None);
    }

    /// D1: a window that sets only WM_NAME (as xterm does) gets its title from WM_NAME, so title
    /// rules match it. Runs only where an X display answers (`DISPLAY` set, e.g. under Xvfb);
    /// the window is never mapped, so nothing shows.
    #[cfg(target_os = "linux")]
    #[test]
    fn wm_name_fallback_reads_a_window_without_net_wm_name() {
        use xcb::{Xid, x};
        if std::env::var_os("DISPLAY").is_none_or(|d| d.is_empty()) {
            return;
        }
        let Ok((conn, screen)) = xcb::Connection::connect(None) else {
            return;
        };
        let root = conn
            .get_setup()
            .roots()
            .nth(usize::try_from(screen).unwrap())
            .unwrap()
            .root();
        let make = |name: Option<(&[u8], x::Atom)>| {
            let window: x::Window = conn.generate_id();
            conn.send_and_check_request(&x::CreateWindow {
                depth: x::COPY_FROM_PARENT as u8,
                wid: window,
                parent: root,
                x: 0,
                y: 0,
                width: 10,
                height: 10,
                border_width: 0,
                class: x::WindowClass::InputOutput,
                visual: x::COPY_FROM_PARENT,
                value_list: &[],
            })
            .unwrap();
            if let Some((bytes, kind)) = name {
                conn.send_and_check_request(&x::ChangeProperty {
                    mode: x::PropMode::Replace,
                    window,
                    property: x::ATOM_WM_NAME,
                    r#type: kind,
                    data: bytes,
                })
                .unwrap();
            }
            window
        };
        // _NET_WM_NAME exists as an atom (any EWMH window manager has it) but not on the window.
        conn.wait_for_reply(conn.send_request(&x::InternAtom {
            only_if_exists: false,
            name: b"_NET_WM_NAME",
        }))
        .unwrap();
        let utf8 = conn
            .wait_for_reply(conn.send_request(&x::InternAtom {
                only_if_exists: false,
                name: b"UTF8_STRING",
            }))
            .unwrap()
            .atom();
        let plain = make(Some((b"Funny cats - YouTube", x::ATOM_STRING)));
        let latin1 = make(Some((b"Caf\xe9 - YouTube", x::ATOM_STRING)));
        let wide = make(Some(("\u{6c49}\u{8bed} HSK".as_bytes(), utf8)));
        let bare = make(None);
        let id = |w: x::Window| w.resource_id().to_string();
        assert_eq!(
            x11_wm_name(&id(plain)).as_deref(),
            Some("Funny cats - YouTube")
        );
        assert_eq!(
            x11_wm_name(&id(latin1)).as_deref(),
            Some("Caf\u{e9} - YouTube")
        );
        assert_eq!(
            x11_wm_name(&id(wide)).as_deref(),
            Some("\u{6c49}\u{8bed} HSK")
        );
        assert_eq!(x11_wm_name(&id(bare)), None, "no WM_NAME either");
        for w in [plain, latin1, wide, bare] {
            conn.send_request(&x::DestroyWindow { window: w });
        }
        conn.flush().unwrap();
        assert_eq!(
            x11_wm_name(&id(plain)),
            None,
            "a destroyed window has no title"
        );
    }
}
