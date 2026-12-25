//! The IPC surface (CLAUDE.md 3.2) and the 60 s ticker (3.1).
//!
//! Argument names follow Tauri's default: snake_case here, camelCase from the frontend
//! (`invoke("start_session", { subjectId })`). Every struct crosses as camelCase too. Errors
//! cross as plain, short strings.
//!
//! The open session's clock lives in memory next to the connection, behind one lock. Its mark
//! is the moment up to which focused time has been counted, kept on the wall clock and on the
//! monotonic clock (`Instant`). Each tick (and Stop) counts the measured time since the mark
//! (`growth::take_gap`, the smaller of the two gaps), persists it, and emits `tilth://tick`.
//!
//! `Instant` leaves out time the machine spent suspended on Linux and macOS, but may include it
//! on Windows; there the 120 s cap in `growth::MAX_GAP_S` is the backstop against a long sleep.
//!
//! P5: the clock drives only a manual session started while the tracker is off or unavailable.
//! Otherwise the tracker's samples drive it (`AppState::sample` or `classifier` then
//! `apply_sample`, every 5 s) and the ticker's `tick` saves it every 60 s. `sync` moves the open
//! manual session between the two whenever `tracker.on` or the tracker's availability changes.
//! Everything the database queues (`db::Event`: sample, lockin, inbox, planted, goal, tick) goes
//! to the `EventSink` once the lock is let go.
//!
//! P7: the garden may not be open (`Inner::shut`, a file that would not open). An empty database
//! in memory then stands in for it, so the ticker finds nothing to do, and every data command (the
//! tracker's calls too) goes through `held`, which fails with `backup::SHUT`. `import` and
//! `recover` replace the open database under the same lock, then send `Event::Replaced`.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use std::collections::BTreeMap;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::apps::{self, App};
use crate::backup::{self, Recovery};
use crate::classify::{Class, Classifier, Sample};
use crate::db::{
    self, Db, Drive, Event, Garden, GoalReached, InboxSession, Kind, LockinEvent, Resolved, Rule,
    RuleInput, RulePatch, Section, Session, StopResult, Subject, SubjectPatch, Tick, Trash,
};
use crate::desktop;
use crate::engine::Source;
use crate::growth;
use crate::import;
use crate::linklock;
use crate::mac;
use crate::seen::{self, WhatsNew};
use crate::stats::{self, StatsData};

/// Emitted every tick of the open session, when it stops, and once when the ticker finds it
/// closed underneath (crediting nothing). Payload: `db::Tick`.
pub const TICK_EVENT: &str = "tilth://tick";

/// Emitted once a local date, after the tick (or Stop) that makes that date a streak day: its
/// counted seconds reach its goal. The window starts the goal rain. Payload: `db::GoalReached`
/// (`{ date, focusedS, goalS }`). A goal lowered in Settings below today's time sends nothing.
pub const GOAL_EVENT: &str = "tilth://goal";

/// Emitted by Stop when the session planted a plant (P4, spec 2.3), after its last tick and
/// goal. Payload: `db::Planted` (`{ id, sessionId, species, rarity, slot, plantedAt, isNew, luck }`),
/// the same object Stop returns as `planted`. A session closed at launch plants silently.
pub const PLANTED_EVENT: &str = "tilth://planted";

/// What one tick (or Stop) tells the window.
pub type Ticked = (Tick, Option<GoalReached>);

/// Unix milliseconds, UTC.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

struct Clock {
    session_id: String,
    /// The mark on the wall clock, Unix ms.
    mark_ms: i64,
    /// The same mark on the monotonic clock.
    mark_mono: Instant,
}

impl Clock {
    fn new(session_id: String, now: i64, mono: Instant) -> Clock {
        Clock {
            session_id,
            mark_ms: now,
            mark_mono: mono,
        }
    }

    /// Whole seconds to count since the mark, and the milliseconds left over.
    fn gap(&self, now: i64, mono: Instant) -> (i64, i64) {
        let mono_ms = mono.saturating_duration_since(self.mark_mono).as_millis();
        growth::take_gap(
            now - self.mark_ms,
            i64::try_from(mono_ms).unwrap_or(i64::MAX),
        )
    }

    /// Moves the mark to now, less the leftover that counts next time.
    fn advance(&mut self, now: i64, mono: Instant, leftover_ms: i64) {
        let leftover = leftover_ms.max(0);
        self.mark_ms = now - leftover;
        self.mark_mono = mono
            .checked_sub(Duration::from_millis(leftover as u64))
            .unwrap_or(mono);
    }
}

pub struct Inner {
    /// The garden; while it is shut, an empty one in memory.
    db: Db,
    clock: Option<Clock>,
    /// Why the garden's file could not be opened, until `recover` opens one.
    shut: Option<Recovery>,
}

/// Where the database's events go: the window in the app, a list in tests.
pub trait EventSink: Send + Sync {
    fn emit(&self, event: &Event);
}

/// Sends events to the windows, and to the desktop (the tray, notifications).
pub struct TauriSink(pub AppHandle);

impl EventSink for TauriSink {
    fn emit(&self, event: &Event) {
        if let Err(e) = self.0.emit(event.name(), event.payload()) {
            eprintln!("tilth: {} not sent: {e}", event.name());
        }
        desktop::heard(&self.0, event);
    }
}

pub struct AppState {
    inner: Mutex<Inner>,
    /// The app data folder. None in tests over a database in memory.
    dir: Option<PathBuf>,
    /// Held through an import, so two never write the same new file.
    importing: Mutex<()>,
    sink: OnceLock<Box<dyn EventSink>>,
}

type Res<T> = Result<T, String>;

impl AppState {
    pub fn new(db: Db) -> Self {
        AppState {
            inner: Mutex::new(Inner {
                db,
                clock: None,
                shut: None,
            }),
            dir: None,
            importing: Mutex::new(()),
            sink: OnceLock::new(),
        }
    }

    /// The launch: opens the garden kept in `dir`, or stands with it shut and why.
    pub fn open(dir: &Path, now: i64) -> db::Result<Self> {
        let (db, shut) = match backup::launch(dir, now) {
            Ok(db) => (db, None),
            Err(why) => {
                eprintln!("tilth: the garden could not be opened: {}", why.reason);
                (Db::open_in_memory(now)?, Some(why))
            }
        };
        let mut state = Self::new(db);
        state.dir = Some(dir.to_path_buf());
        state
            .inner
            .get_mut()
            .unwrap_or_else(|e| e.into_inner())
            .shut = shut;
        Ok(state)
    }

    /// Sets where events go. The first call wins.
    pub fn set_sink(&self, sink: Box<dyn EventSink>) {
        let _ = self.sink.set(sink);
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // A panic elsewhere must not lock the user out of their garden: the data is in SQLite,
        // and every write is a transaction, so the state behind a poisoned lock is still whole.
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `lock`, for a command that needs the garden: an error while it is shut.
    fn held(&self) -> Res<MutexGuard<'_, Inner>> {
        let inner = self.lock();
        match inner.shut {
            Some(_) => Err(backup::SHUT.to_string()),
            None => Ok(inner),
        }
    }

    /// Sends the events the database queued, once its lock is let go.
    fn send(&self, mut inner: MutexGuard<'_, Inner>) {
        let events = inner.db.take_events();
        drop(inner);
        if let Some(sink) = self.sink.get() {
            for event in &events {
                sink.emit(event);
            }
        }
    }

    /// Runs `f` on the database under the lock, then sends what it queued.
    pub fn with_db<T>(&self, f: impl FnOnce(&mut Db) -> db::Result<T>) -> Res<T> {
        let mut inner = self.held()?;
        let out = f(&mut inner.db).map_err(|e| e.0);
        self.send(inner);
        out
    }

    /// Moves the open manual session between the clock and the tracker's samples when tracking
    /// (`tracker.on` and available) no longer matches what drives it: the samples so far are
    /// saved and the clock takes over from `now`, or the clock's time up to `now` is ticked and
    /// samples take over. A clock-driven session with no clock gets one.
    fn sync(inner: &mut Inner, now: i64, mono: Instant) -> Res<()> {
        let db = &mut inner.db;
        let tracking = db.tracking().map_err(|e| e.0)?;
        match db.drive(now).map_err(|e| e.0)? {
            Some((id, Drive::Samples)) if !tracking => {
                if let Some((tick, goal)) = db.save(now).map_err(|e| e.0)? {
                    db.queue(Event::Tick(tick));
                    if let Some(goal) = goal {
                        db.queue(Event::Goal(goal));
                    }
                }
                db.to_clock(now).map_err(|e| e.0)?;
                inner.clock = Some(Clock::new(id, now, mono));
            }
            Some((id, Drive::Clock)) => {
                if tracking {
                    if let Some(clock) = inner.clock.take().filter(|c| c.session_id == id) {
                        let (tick, goal) = db.tick(clock.gap(now, mono).0, now).map_err(|e| e.0)?;
                        db.queue(Event::Tick(tick));
                        if let Some(goal) = goal {
                            db.queue(Event::Goal(goal));
                        }
                    }
                    db.to_samples(now);
                } else if inner.clock.as_ref().is_none_or(|c| c.session_id != id) {
                    inner.clock = Some(Clock::new(id, now, mono));
                }
            }
            Some(_) => inner.clock = None,
            None => {}
        }
        Ok(())
    }

    /// Counts the time since the clock's mark into the open session. None when nothing runs.
    /// The lock is held only for the write, never while waiting. If the session was closed
    /// underneath the clock, the clock stops too, so later ticks are quiet and Start works, and
    /// this tick reports the closed session as it stands, crediting nothing. Like Stop's last
    /// tick, it tells the window to read the garden again, which drops its running view.
    ///
    /// A session driven by samples (or an auto session) is saved instead (`Db::save`): a manual
    /// one reports its tick, an auto one may close.
    pub fn tick(&self, now: i64, mono: Instant) -> Option<Res<Ticked>> {
        let mut inner = self.lock();
        let out = Self::tick_locked(&mut inner, now, mono);
        self.send(inner);
        out
    }

    fn tick_locked(inner: &mut Inner, now: i64, mono: Instant) -> Option<Res<Ticked>> {
        if let Err(e) = Self::sync(inner, now, mono) {
            return Some(Err(e));
        }
        let Inner { db, clock, .. } = inner;
        let Some(running) = clock.as_mut() else {
            return db.save(now).map_err(|e| e.0).transpose();
        };
        let (secs, leftover) = running.gap(now, mono);
        match db.tick(secs, now) {
            Ok(ticked) => {
                running.advance(now, mono, leftover);
                Some(Ok(ticked))
            }
            Err(e) => {
                if e.0 == db::NO_SESSION {
                    let id = running.session_id.clone();
                    *clock = None;
                    if let Ok(Some(last)) = db.session_tick(&id) {
                        return Some(Ok((last, None)));
                    }
                }
                Some(Err(e.0))
            }
        }
    }

    /// Starts a manual session, and its clock when the tracker is off or unavailable. An open
    /// auto session closes first.
    pub fn start(&self, subject_id: &str, now: i64, mono: Instant) -> Res<Session> {
        let mut inner = self.held()?;
        let started = inner.db.start_session(subject_id, now).map_err(|e| e.0);
        if let Ok(session) = &started {
            let clocked = matches!(inner.db.drive(now), Ok(Some((_, Drive::Clock))));
            inner.clock = clocked.then(|| Clock::new(session.id.clone(), now, mono));
            // With the tracker off nothing held it off until now; the tracker's thread, which lets
            // it go again, could itself be slowed down.
            mac::hold_off_nap(true);
        }
        self.send(inner);
        started
    }

    /// Stops the running session, counting the time since the last tick first. The clock stops
    /// whenever the database has no open session, so a session closed underneath it fails once
    /// with "No session is running." and leaves nothing behind.
    pub fn stop(&self, now: i64, mono: Instant) -> Res<(StopResult, Tick, Option<GoalReached>)> {
        let mut inner = self.held()?;
        let secs = inner.clock.as_ref().map_or(0, |c| c.gap(now, mono).0);
        let out = match inner.db.stop_session(secs, now) {
            Ok(out) => {
                inner.clock = None;
                Ok(out)
            }
            Err(e) => {
                if e.0 == db::NO_SESSION {
                    inner.clock = None;
                }
                Err(e.0)
            }
        };
        self.send(inner);
        out
    }

    /// The rules, idle limit and session kind to class samples against, so the tracker can
    /// class a sample outside the lock (the title never leaves its thread).
    pub fn classifier(&self) -> Res<Classifier> {
        self.held()?.db.classifier().map_err(|e| e.0)
    }

    /// Applies a classed sample taken at `at` (Unix ms on the sample clock).
    pub fn apply_sample(&self, class: &Class, at: i64) -> Res<()> {
        let mut inner = self.held()?;
        let out = Self::sync(&mut inner, at, Instant::now())
            .and_then(|()| inner.db.apply_sample(class, at).map_err(|e| e.0));
        self.send(inner);
        out
    }

    /// Classes a sample and applies it, under one lock. Returns its class.
    pub fn sample(&self, sample: &Sample, at: i64) -> Res<Class> {
        let mut inner = self.held()?;
        let out = Self::sync(&mut inner, at, Instant::now()).and_then(|()| {
            let class = inner.db.classifier().map_err(|e| e.0)?.classify(sample);
            inner.db.apply_sample(&class, at).map_err(|e| e.0)?;
            Ok(class)
        });
        self.send(inner);
        out
    }

    /// The OS layer says whether the system gives it a foreground window.
    pub fn set_tracker_available(&self, available: bool, now: i64, mono: Instant) -> Res<()> {
        let mut inner = self.lock();
        inner.db.set_tracker_available(available);
        let out = Self::sync(&mut inner, now, mono);
        self.send(inner);
        out
    }

    /// The OS layer says whether macOS lets it read window titles; None on other systems. The pages
    /// hear of a change.
    pub fn set_titles_readable(&self, readable: Option<bool>) {
        let mut inner = self.lock();
        inner.db.set_titles_readable(readable);
        self.send(inner);
    }

    /// Sets a setting; `tracker.on` hands the open manual session to the clock or the tracker.
    pub fn set_setting(&self, key: &str, value: &str, now: i64, mono: Instant) -> Res<()> {
        let mut inner = self.held()?;
        let out = inner
            .db
            .set_setting(key, value, now)
            .map_err(|e| e.0)
            .and_then(|()| Self::sync(&mut inner, now, mono));
        self.send(inner);
        out
    }

    /// The answer to the lock-in overlay: "back" or "allow5".
    pub fn lockin_respond(&self, action: &str, at: i64) -> Res<()> {
        self.with_db(|db| db.lockin_respond(action, at))
    }

    /// The lock-in appearance showing, if any.
    pub fn lockin_showing(&self, now: i64) -> Res<Option<LockinEvent>> {
        self.held()?.db.lockin_showing(now).map_err(|e| e.0)
    }

    /// The rows the Stats screen counts, as of the last save. Credits and writes nothing.
    pub fn stats(&self, now: i64) -> Res<StatsData> {
        self.with_db(|db| stats::read(db, now))
    }

    /// The whole dataset and its file name: `tilth-export-YYYY-MM-DD.json`, by the local date.
    pub fn export(&self, now: i64) -> Res<(String, Vec<u8>)> {
        self.with_db(|db| Ok((stats::export_name(db.date_of(now)), stats::export(db, now)?)))
    }

    pub fn resolve_inbox(
        &self,
        id: &str,
        action: &str,
        subject_id: Option<&str>,
        split_at: Option<i64>,
        now: i64,
    ) -> Res<Resolved> {
        self.with_db(|db| db.resolve_inbox(id, action, subject_id, split_at, now))
    }

    /// The garden, with the running session's time shown up to now, not just to its last tick.
    /// Points stay as credited.
    pub fn garden(&self, legacy_seed: Option<f64>, now: i64, mono: Instant) -> Res<Garden> {
        let mut inner = self.held()?;
        let mut garden = inner.db.get_garden(legacy_seed, now).map_err(|e| e.0)?;
        if let (Some(open), Some(clock)) = (garden.open_session.as_mut(), inner.clock.as_ref())
            && open.id == clock.session_id
        {
            let gap = clock.gap(now, mono).0;
            open.focused_s += gap;
            garden.stretch_s += gap;
        }
        Ok(garden)
    }

    /// The open session as `garden` shows it, for the tray and Start from outside the page.
    /// Reads only.
    pub fn open_now(&self, now: i64, mono: Instant) -> Res<Option<Session>> {
        let inner = self.held()?;
        let mut open = inner.db.open_session().map_err(|e| e.0)?;
        if let (Some(open), Some(clock)) = (open.as_mut(), inner.clock.as_ref())
            && open.id == clock.session_id
        {
            open.focused_s += clock.gap(now, mono).0;
        }
        Ok(open)
    }

    /// Why the garden is shut, or None when it is open.
    pub fn recovery(&self) -> Option<Recovery> {
        self.lock().shut.clone()
    }

    /// Opens the garden again: `action` "restore" (from the newest backup that opens),
    /// "new", or "again" (only try the file that is there once more).
    pub fn recover(&self, action: &str, now: i64) -> Res<()> {
        let mut inner = self.lock();
        let (Some(_), Some(dir)) = (&inner.shut, &self.dir) else {
            return Err(backup::NOT_SHUT.to_string());
        };
        let choice = backup::Choice::parse(action).ok_or(backup::BAD_CHOICE)?;
        let out = match backup::recover(dir, choice, now) {
            Ok(db) => {
                Self::replace(&mut inner, db);
                Ok(())
            }
            // It may have got halfway: the file is set aside, say. The window is told how things
            // stand now.
            Err(e) => match backup::look_again(dir, now) {
                Ok(db) => {
                    Self::replace(&mut inner, db);
                    Ok(())
                }
                Err(why) => {
                    inner.shut = Some(why);
                    Err(e)
                }
            },
        };
        self.send(inner);
        out
    }

    /// Puts another garden in the place of the one held, and says so once the lock is let go.
    fn replace(inner: &mut Inner, db: Db) {
        let old = std::mem::replace(&mut inner.db, db);
        inner.db.take_over(old);
        inner.db.queue(Event::Replaced);
        inner.clock = None;
        inner.shut = None;
    }

    /// Checks an export and says what is in it. Changes nothing.
    pub fn check_import(&self, text: &str, now: i64) -> Res<import::Summary> {
        drop(self.held()?);
        import::read(text)
            .and_then(|file| file.check(now))
            .map_err(|e| e.0)
    }

    /// Replaces the garden with the one an export holds. The new garden is made whole in a file
    /// of its own while the old one is still in use; then, under the lock, the old one is backed
    /// up and the new file takes its place in one rename. Refused while a session is open.
    pub fn import(&self, text: &str, now: i64) -> Res<()> {
        let _one = self.importing.lock().unwrap_or_else(|e| e.into_inner());
        let device = {
            let inner = self.held()?;
            no_session(&inner.db)?;
            inner.db.device_id().to_string()
        };
        let dir = self.dir.as_deref().ok_or(backup::SHUT)?;
        let file = import::read(text).map_err(|e| e.0)?;
        let path = backup::incoming(dir).map_err(not_imported)?;
        let out = rusqlite::Connection::open(&path)
            .map_err(db::DbError::from)
            .and_then(|conn| file.build(conn, &device, now))
            .map_err(|e| e.0)
            .and_then(|new| self.take_in(new, dir, now));
        if out.is_err()
            && let Err(e) = backup::incoming(dir)
        {
            eprintln!("tilth: a half-made garden could not be cleared away: {e}");
        }
        out
    }

    /// The end of an import: `new`, whole in `tilth-incoming.db`, becomes the garden.
    fn take_in(&self, mut new: Db, dir: &Path, now: i64) -> Res<()> {
        let mut inner = self.held()?;
        // One may have been opened while the new garden was made.
        no_session(&inner.db)?;
        import::settle_in(&mut new, &inner.db, now).map_err(|e| e.0)?;
        new.to_one_file().map_err(|e| e.0)?;
        drop(new);
        if let Err(e) = backup::make(inner.db.conn(), dir, backup::Why::Import, now) {
            eprintln!("tilth: no backup was made before the import: {e}");
            return Err("The backup failed, so nothing was changed.".to_string());
        }
        let out = Self::swap(&mut inner, dir, now);
        // A moment later than the old garden's, so it is the newest.
        if out.is_ok()
            && let Err(e) = backup::make(inner.db.conn(), dir, backup::Why::Daily, now + 1)
        {
            eprintln!("tilth: no backup was made of the imported garden: {e}");
        }
        if let Ok(count) = inner.db.inbox_count() {
            inner.db.queue(Event::Inbox(db::InboxCount { count }));
        }
        self.send(inner);
        out
    }

    /// Closes the garden, puts `tilth-incoming.db` in its place and opens that. When the rename
    /// fails, the garden that was there is opened again.
    fn swap(inner: &mut Inner, dir: &Path, now: i64) -> Res<()> {
        let empty = Db::open_in_memory(now).map_err(|e| e.0)?;
        inner.db.to_one_file().map_err(|e| e.0)?;
        // The file is closed before it is replaced: Windows would refuse otherwise.
        let old = std::mem::replace(&mut inner.db, empty);
        inner.db.take_over(old);
        inner.clock = None;
        let swapped = backup::swap_in(dir).map_err(not_imported);
        match backup::look_again(dir, now) {
            Ok(db) => {
                Self::replace(inner, db);
                swapped
            }
            Err(why) => {
                let reason = why.reason.clone();
                inner.shut = Some(why);
                Err(reason)
            }
        }
    }
}

/// An import waits until no session is open, manual or detected.
fn no_session(db: &Db) -> Res<()> {
    match db.open_session().map_err(|e| e.0)? {
        None => Ok(()),
        Some(s) if s.source == Source::Manual => Err("Stop the session first.".to_string()),
        Some(_) => Err("Wait for the tracked session to end.".to_string()),
    }
}

fn not_imported(e: std::io::Error) -> String {
    format!("The file could not be imported ({e}).")
}

/// The ticker thread and the way to stop it.
pub struct Ticker(Mutex<Option<(Sender<()>, JoinHandle<()>)>>);

/// Starts the 60 s ticker. It sleeps on a channel, so a stop message (or the sender going
/// away) ends it at once; it never holds the database lock while it waits.
pub fn spawn_ticker(app: AppHandle) -> Ticker {
    let (stop, wait) = mpsc::channel::<()>();
    let handle = std::thread::spawn(move || {
        // Ends on a stop message or when the sender goes away.
        while let Err(RecvTimeoutError::Timeout) =
            wait.recv_timeout(Duration::from_secs(growth::TICK_S))
        {
            let state = app.state::<AppState>();
            match state.tick(now_ms(), Instant::now()) {
                Some(Ok((tick, goal))) => emit_tick(&app, tick, goal),
                Some(Err(e)) => eprintln!("tilth: tick failed: {e}"),
                None => {}
            }
        }
    });
    Ticker(Mutex::new(Some((stop, handle))))
}

/// Sends a tick, then the goal it reached, if any.
fn emit_tick(app: &AppHandle, tick: Tick, goal: Option<GoalReached>) {
    let sink = TauriSink(app.clone());
    sink.emit(&Event::Tick(tick));
    if let Some(goal) = goal {
        sink.emit(&Event::Goal(goal));
    }
}

/// On exit: stop the ticker, then count the time since the last tick so a quit loses nothing.
/// A quit includes SIGTERM and SIGINT on unix (lib.rs `quit_on_signals`); only a crash or a
/// SIGKILL loses the time since the last tick. The session itself stays open; the next launch
/// closes it (`Db::close_open_sessions`).
pub fn shutdown(app: &AppHandle) {
    if let Some(ticker) = app.try_state::<Ticker>()
        && let Some((stop, handle)) = ticker.0.lock().unwrap_or_else(|e| e.into_inner()).take()
    {
        let _ = stop.send(());
        let _ = handle.join();
    }
    if let Some(state) = app.try_state::<AppState>()
        && let Some(Err(e)) = state.tick(now_ms(), Instant::now())
    {
        eprintln!("tilth: last tick failed: {e}");
    }
}

#[tauri::command]
pub fn get_garden(state: State<'_, AppState>, legacy_seed: Option<f64>) -> Res<Garden> {
    state.set_titles_readable(mac::titles_readable());
    state.garden(legacy_seed, now_ms(), Instant::now())
}

#[tauri::command]
pub fn create_section(app: AppHandle, state: State<'_, AppState>, name: String) -> Res<Section> {
    let out = state
        .held()?
        .db
        .create_section(&name, now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(out)
}

#[tauri::command]
pub fn rename_section(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> Res<()> {
    state
        .held()?
        .db
        .rename_section(&id, &name, now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(())
}

#[tauri::command]
pub fn delete_section(app: AppHandle, state: State<'_, AppState>, id: String) -> Res<()> {
    state
        .held()?
        .db
        .delete_section(&id, now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(())
}

#[tauri::command]
pub fn create_subject(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    section_id: Option<String>,
    color: Option<String>,
) -> Res<Subject> {
    let out = state
        .held()?
        .db
        .create_subject(&name, section_id.as_deref(), color.as_deref(), now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(out)
}

/// `patch`: `{ name?, color?, sectionId? }`. A missing field is unchanged; `sectionId: null`
/// moves the subject out of its section.
#[tauri::command]
pub fn update_subject(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    patch: SubjectPatch,
) -> Res<Subject> {
    let out = state
        .held()?
        .db
        .update_subject(&id, &patch, now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(out)
}

#[tauri::command]
pub fn archive_subject(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    archived: bool,
) -> Res<()> {
    state
        .held()?
        .db
        .archive_subject(&id, archived, now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(())
}

#[tauri::command]
pub fn delete_subject(app: AppHandle, state: State<'_, AppState>, id: String) -> Res<()> {
    state
        .held()?
        .db
        .delete_subject(&id, now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(())
}

#[tauri::command]
pub fn merge_subjects(
    app: AppHandle,
    state: State<'_, AppState>,
    from_id: String,
    into_id: String,
) -> Res<Subject> {
    let out = state
        .held()?
        .db
        .merge_subjects(&from_id, &into_id, now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(out)
}

/// `kind`: "sections" or "subjects". For subjects, `sectionId` is the section they all land in
/// (missing or null: no section).
#[tauri::command]
pub fn reorder(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: String,
    ids: Vec<String>,
    section_id: Option<String>,
) -> Res<()> {
    let kind = Kind::parse(&kind).map_err(|e| e.0)?;
    state
        .held()?
        .db
        .reorder(kind, &ids, section_id.as_deref(), now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(())
}

#[tauri::command]
pub fn start_session(
    app: AppHandle,
    state: State<'_, AppState>,
    subject_id: String,
    link: Option<String>,
    whole: Option<bool>,
) -> Res<Session> {
    let lock = link
        .map(|link| linklock::prepare(&app, &link))
        .transpose()?;
    let started = state.start(&subject_id, now_ms(), Instant::now());
    match (lock, &started) {
        (Some(lock), Ok(session)) => {
            linklock::begin(&app, &session.id, lock, whole.unwrap_or(false));
        }
        (Some(_), Err(_)) => linklock::not_begun(&app),
        (None, _) => {}
    }
    let started = started?;
    desktop::session_changed(&app);
    Ok(started)
}

/// Stops the running session, counting the time since the last tick first. Also emits a last
/// `tilth://tick` with what that credited, `tilth://goal` if that reached today's goal, and
/// `tilth://planted` with the plant, if the session counted.
#[tauri::command]
pub fn stop_session(app: AppHandle, state: State<'_, AppState>) -> Res<StopResult> {
    stop_and_tell(&app, &state)
}

/// Stops the running session and sends its events: from the page, the tray, a hotkey or the
/// widget.
pub fn stop_and_tell(app: &AppHandle, state: &AppState) -> Res<StopResult> {
    let (result, tick, goal) = state.stop(now_ms(), Instant::now())?;
    linklock::end(app);
    emit_tick(app, tick, goal);
    if let Some(planted) = &result.planted {
        TauriSink(app.clone()).emit(&Event::Planted(planted.clone()));
    }
    desktop::session_changed(app);
    Ok(result)
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Res<BTreeMap<String, String>> {
    state.held()?.db.settings().map_err(|e| e.0)
}

#[tauri::command]
pub fn set_setting(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Res<()> {
    state.set_setting(&key, &value, now_ms(), Instant::now())?;
    desktop::setting_changed(&app, &key);
    desktop::edited(&app);
    Ok(())
}

#[tauri::command]
pub fn list_trash(state: State<'_, AppState>) -> Res<Trash> {
    state.held()?.db.list_trash(now_ms()).map_err(|e| e.0)
}

#[tauri::command]
pub fn list_rules(state: State<'_, AppState>) -> Res<Vec<Rule>> {
    state.held()?.db.list_rules().map_err(|e| e.0)
}

/// `input`: `{ kind, matchOn, pattern, label, subjectId?, enabled?, flag? }`.
#[tauri::command]
pub fn create_rule(state: State<'_, AppState>, input: RuleInput) -> Res<Rule> {
    state.with_db(|db| db.create_rule(&input, now_ms()))
}

/// `patch`: any of `{ kind, matchOn, pattern, label, subjectId, enabled, flag }`; `subjectId:
/// null` and `flag: null` clear.
#[tauri::command]
pub fn update_rule(state: State<'_, AppState>, id: String, patch: RulePatch) -> Res<Rule> {
    state.with_db(|db| db.update_rule(&id, &patch, now_ms()))
}

#[tauri::command]
pub fn delete_rule(state: State<'_, AppState>, id: String) -> Res<()> {
    state.with_db(|db| db.delete_rule(&id, now_ms()))
}

#[tauri::command]
pub fn reorder_rules(state: State<'_, AppState>, ids: Vec<String>) -> Res<()> {
    state.with_db(|db| db.reorder_rules(&ids, now_ms()))
}

#[tauri::command]
pub fn list_inbox(state: State<'_, AppState>) -> Res<Vec<InboxSession>> {
    state.held()?.db.list_inbox().map_err(|e| e.0)
}

/// `action`: "plant", "reassign", "split" or "discard". Emits `tilth://planted`, `tilth://goal`
/// (today only) and `tilth://inbox` as they happen.
#[tauri::command]
pub fn resolve_inbox(
    state: State<'_, AppState>,
    id: String,
    action: String,
    subject_id: Option<String>,
    split_at: Option<i64>,
) -> Res<Resolved> {
    state.resolve_inbox(&id, &action, subject_id.as_deref(), split_at, now_ms())
}

/// `action`: "back" or "allow5".
#[tauri::command]
pub fn lockin_respond(state: State<'_, AppState>, action: String) -> Res<()> {
    state.lockin_respond(&action, now_ms())
}

/// The lock-in appearance showing, as `tilth://lockin` carried it, or null. The overlay page
/// asks on load, since the show event goes out before it listens.
#[tauri::command]
pub fn lockin_state(state: State<'_, AppState>) -> Res<Option<LockinEvent>> {
    state.lockin_showing(now_ms())
}

/// Sent by the overlay's page once its words are drawn: a Mac brings the overlay into sight then.
#[tauri::command]
pub fn lockin_drawn(window: tauri::WebviewWindow) {
    crate::lockin::drawn(&window);
}

/// The rows the Stats screen counts (spec 2.10); `src/state/stats-rules.ts` does the counting.
/// Off the main thread, as are the two below: a big garden takes a while to read and send.
#[tauri::command(async)]
pub fn get_stats(state: State<'_, AppState>) -> Res<StatsData> {
    state.stats(now_ms())
}

/// Saves every table as JSON to the Downloads folder. Returns the file's full path.
#[tauri::command(async)]
pub fn export_json(app: AppHandle, state: State<'_, AppState>) -> Res<String> {
    let (name, bytes) = state.export(now_ms())?;
    save_file(&app, &name, &bytes)
}

/// Saves a chart's CSV to the Downloads folder. `name` is a bare file name,
/// `tilth-<a-z 0-9 ->.csv`. Returns the file's full path.
#[tauri::command(async)]
pub fn save_csv(app: AppHandle, name: String, text: String) -> Res<String> {
    let bytes = stats::csv_file(&name, &text).map_err(|e| e.0)?;
    save_file(&app, &name, &bytes)
}

/// Saves a new file in the Downloads folder, or the home folder when there is none.
fn save_file(app: &AppHandle, name: &str, bytes: &[u8]) -> Res<String> {
    let paths = app.path();
    let dir =
        stats::first_folder([paths.download_dir().ok(), paths.home_dir().ok()]).map_err(|e| e.0)?;
    let saved = stats::save_new(&dir, name, bytes).map_err(|e| e.0)?;
    Ok(saved.display().to_string())
}

/// `kind`: "section", "subject" or "rule" (the plural works too).
#[tauri::command]
pub fn restore(app: AppHandle, state: State<'_, AppState>, kind: String, id: String) -> Res<()> {
    let kind = Kind::parse(&kind).map_err(|e| e.0)?;
    state
        .held()?
        .db
        .restore(kind, &id, now_ms())
        .map_err(|e| e.0)?;
    desktop::edited(&app);
    Ok(())
}

/// The main window is visible now. Keeps the moment and what the garden has, for the what's-new
/// card. The window asks `get_whats_new` first.
#[tauri::command]
pub fn mark_seen(state: State<'_, AppState>) -> Res<()> {
    state.with_db(|db| seen::mark(db, now_ms()))
}

/// What changed since the garden was last seen: null within 4 hours of that, on a first launch,
/// and when nothing did.
#[tauri::command]
pub fn get_whats_new(state: State<'_, AppState>) -> Res<Option<WhatsNew>> {
    state.with_db(|db| seen::whats_new(db, now_ms()))
}

/// What is in an export's text. Fails, in plain words, on one that could not be imported.
#[tauri::command(async)]
pub fn check_import(state: State<'_, AppState>, text: String) -> Res<import::Summary> {
    state.check_import(&text, now_ms())
}

/// Replaces the garden with the one in an export's text, once the garden here is backed up.
#[tauri::command(async)]
pub fn import_json(state: State<'_, AppState>, text: String) -> Res<()> {
    state.import(&text, now_ms())
}

/// Why the garden could not be opened, and the backup there is; null when it is open.
#[tauri::command]
pub fn get_recovery(state: State<'_, AppState>) -> Option<Recovery> {
    state.recovery()
}

/// `action`: "restore", "new" or "again".
#[tauri::command(async)]
pub fn recover(state: State<'_, AppState>, action: String) -> Res<()> {
    state.recover(&action, now_ms())
}

/// Asks macOS for the permission that window titles need (P8, `mac.rs`). Does nothing elsewhere.
#[tauri::command(async)]
pub fn ask_titles() -> Res<()> {
    mac::ask_titles()
}

/// The apps on this computer (`apps.rs`), for the pickers in the Rules panel. Off the main thread;
/// kept nowhere.
#[tauri::command(async)]
pub fn list_apps() -> Vec<App> {
    apps::list()
}

/// Quits as Quit does, the last tick counted, and starts Tilth again with its window shown (P8: for
/// a permission that macOS has given and a running copy does not see).
#[tauri::command]
pub fn restart_app(app: AppHandle) -> Res<()> {
    mac::start_again(&app.config().identifier)?;
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_800_000_000_000;

    fn ms(n: i64) -> Duration {
        Duration::from_millis(n as u64)
    }

    #[test]
    fn the_clock_counts_measured_time_and_carries_leftovers() {
        let mut db = Db::open_in_memory(T0).unwrap();
        let s = db.create_subject("Econ", None, None, T0).unwrap();
        let state = AppState::new(db);
        let m0 = Instant::now();
        assert!(state.tick(T0, m0).is_none(), "nothing runs, nothing ticks");
        state.start(&s.id, T0, m0).unwrap();
        // Ticks a little late and uneven: 61.5 s, then 59 s. The half second carries over.
        let t = state.tick(T0 + 61_500, m0 + ms(61_500)).unwrap().unwrap().0;
        assert_eq!(t.focused_s, 61);
        let t = state
            .tick(T0 + 120_500, m0 + ms(120_500))
            .unwrap()
            .unwrap()
            .0;
        assert_eq!(t.focused_s, 120);
        // The machine slept for an hour: at most the cap counts.
        let t = state
            .tick(T0 + 3_720_500, m0 + ms(3_720_500))
            .unwrap()
            .unwrap()
            .0;
        assert_eq!(t.focused_s, 120 + growth::MAX_GAP_S);
        // Nine more steady minutes cross the 10 minute line.
        let mut now = 3_720_500;
        let mut last = t;
        for _ in 0..9 {
            now += 60_000;
            last = state.tick(T0 + now, m0 + ms(now)).unwrap().unwrap().0;
        }
        assert_eq!(last.focused_s, 120 + growth::MAX_GAP_S + 540);
        assert_eq!(last.total_points, 13);
    }

    #[test]
    fn the_smaller_clock_counts_and_drift_is_dropped() {
        let mut db = Db::open_in_memory(T0).unwrap();
        let s = db.create_subject("Econ", None, None, T0).unwrap();
        let state = AppState::new(db);
        let m0 = Instant::now();
        state.start(&s.id, T0, m0).unwrap();
        // The wall clock jumps 95 s ahead during a 5 s gap: 5 s count.
        let t = state.tick(T0 + 100_000, m0 + ms(5_000)).unwrap().unwrap().0;
        assert_eq!(t.focused_s, 5);
        // The jump is not counted later either: the next 60 s count as 60.
        let t = state
            .tick(T0 + 160_000, m0 + ms(65_000))
            .unwrap()
            .unwrap()
            .0;
        assert_eq!(t.focused_s, 65);
        // The monotonic clock runs 95 s ahead of a 5 s wall gap: 5 s count.
        let t = state
            .tick(T0 + 165_000, m0 + ms(165_000))
            .unwrap()
            .unwrap()
            .0;
        assert_eq!(t.focused_s, 70);
        let (stop, _, _) = state.stop(T0 + 225_000, m0 + ms(225_000)).unwrap();
        assert_eq!(stop.session.focused_s, 130);
    }

    #[test]
    fn a_session_closed_underneath_stops_the_clock() {
        let mut db = Db::open_in_memory(T0).unwrap();
        let s = db.create_subject("Econ", None, None, T0).unwrap();
        let state = AppState::new(db);
        let m0 = Instant::now();
        state.start(&s.id, T0, m0).unwrap();
        state.tick(T0 + 60_000, m0 + ms(60_000)).unwrap().unwrap();
        // Something else (a second copy of the app at launch) closes the open session.
        assert_eq!(state.lock().db.close_open_sessions(T0 + 90_000).unwrap(), 1);
        // The next tick reports the closed session as it stands, crediting nothing, so the
        // window reads the garden again. Then the clock is stopped and ticks are quiet.
        let last = state.tick(T0 + 120_000, m0 + ms(120_000)).unwrap().unwrap();
        assert_eq!(
            last.0,
            Tick {
                subject_id: s.id.clone(),
                points_delta: 0,
                total_points: 0,
                focused_s: 60
            }
        );
        assert!(state.tick(T0 + 180_000, m0 + ms(180_000)).is_none());
        assert!(state.lock().clock.is_none());
        // Stop says so plainly, and Start works again.
        assert_eq!(
            state.stop(T0 + 190_000, m0 + ms(190_000)).unwrap_err(),
            db::NO_SESSION
        );
        let again = state.start(&s.id, T0 + 200_000, m0 + ms(200_000)).unwrap();
        let t = state
            .tick(T0 + 260_000, m0 + ms(260_000))
            .unwrap()
            .unwrap()
            .0;
        assert_eq!(t.focused_s, 60);
        let (stop, _, _) = state.stop(T0 + 270_000, m0 + ms(270_000)).unwrap();
        assert_eq!((stop.session.id, stop.session.focused_s), (again.id, 70));

        // Closed underneath with no tick in between: Stop fails once and clears the clock.
        state.start(&s.id, T0 + 300_000, m0 + ms(300_000)).unwrap();
        state.lock().db.close_open_sessions(T0 + 310_000).unwrap();
        assert_eq!(
            state.stop(T0 + 320_000, m0 + ms(320_000)).unwrap_err(),
            db::NO_SESSION
        );
        assert!(state.lock().clock.is_none());
        assert!(state.tick(T0 + 330_000, m0 + ms(330_000)).is_none());
        assert!(state.start(&s.id, T0 + 340_000, m0 + ms(340_000)).is_ok());
    }

    #[test]
    fn the_garden_shows_the_running_time_up_to_now() {
        let mut db = Db::open_in_memory(T0).unwrap();
        let s = db.create_subject("Econ", None, None, T0).unwrap();
        let state = AppState::new(db);
        let m0 = Instant::now();
        state.start(&s.id, T0, m0).unwrap();
        state.tick(T0 + 60_000, m0 + ms(60_000)).unwrap().unwrap();
        let g = state.garden(None, T0 + 90_500, m0 + ms(90_500)).unwrap();
        assert_eq!(g.open_session.unwrap().focused_s, 90);
        assert_eq!(g.stretch_s, 90, "and so does the stretch");
    }
}
