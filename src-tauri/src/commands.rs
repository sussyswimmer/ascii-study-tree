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

use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use std::collections::BTreeMap;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::db::{
    self, Db, Garden, GoalReached, Kind, Planted, Section, Session, StopResult, Subject,
    SubjectPatch, Tick, Trash,
};
use crate::growth;

/// Emitted every tick of the open session, when it stops, and once when the ticker finds it
/// closed underneath (crediting nothing). Payload: `db::Tick`.
pub const TICK_EVENT: &str = "tilth://tick";

/// Emitted once a local date, after the tick (or Stop) that makes that date a streak day: its
/// counted seconds reach its goal. The window starts the goal rain. Payload: `db::GoalReached`
/// (`{ date, focusedS, goalS }`). A goal lowered in Settings below today's time sends nothing.
pub const GOAL_EVENT: &str = "tilth://goal";

/// Emitted by Stop when the session planted a plant (P4, spec 2.3), after its last tick and
/// goal. Payload: `db::Planted` (`{ id, sessionId, species, rarity, slot, plantedAt, isNew }`),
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
    db: Db,
    clock: Option<Clock>,
}

pub struct AppState(Mutex<Inner>);

type Res<T> = Result<T, String>;

impl AppState {
    pub fn new(db: Db) -> Self {
        AppState(Mutex::new(Inner { db, clock: None }))
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // A panic elsewhere must not lock the user out of their garden: the data is in SQLite,
        // and every write is a transaction, so the state behind a poisoned lock is still whole.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Counts the time since the clock's mark into the open session. None when nothing runs.
    /// The lock is held only for the write, never while waiting. If the session was closed
    /// underneath the clock, the clock stops too, so later ticks are quiet and Start works, and
    /// this tick reports the closed session as it stands, crediting nothing. Like Stop's last
    /// tick, it tells the window to read the garden again, which drops its running view.
    pub fn tick(&self, now: i64, mono: Instant) -> Option<Res<Ticked>> {
        let mut inner = self.lock();
        let Inner { db, clock } = &mut *inner;
        let running = clock.as_mut()?;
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

    /// Starts a session and its clock.
    pub fn start(&self, subject_id: &str, now: i64, mono: Instant) -> Res<Session> {
        let mut inner = self.lock();
        let session = inner.db.start_session(subject_id, now).map_err(|e| e.0)?;
        inner.clock = Some(Clock::new(session.id.clone(), now, mono));
        Ok(session)
    }

    /// Stops the running session, counting the time since the last tick first. The clock stops
    /// whenever the database has no open session, so a session closed underneath it fails once
    /// with "No session is running." and leaves nothing behind.
    pub fn stop(&self, now: i64, mono: Instant) -> Res<(StopResult, Tick, Option<GoalReached>)> {
        let mut inner = self.lock();
        let secs = inner.clock.as_ref().map_or(0, |c| c.gap(now, mono).0);
        match inner.db.stop_session(secs, now) {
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
        }
    }

    /// The garden, with the running session's time shown up to now, not just to its last tick.
    /// Points stay as credited.
    pub fn garden(&self, legacy_seed: Option<f64>, now: i64, mono: Instant) -> Res<Garden> {
        let mut inner = self.lock();
        let mut garden = inner.db.get_garden(legacy_seed, now).map_err(|e| e.0)?;
        if let (Some(open), Some(clock)) = (garden.open_session.as_mut(), inner.clock.as_ref())
            && open.id == clock.session_id
        {
            open.focused_s += clock.gap(now, mono).0;
        }
        Ok(garden)
    }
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
    if let Err(e) = app.emit(TICK_EVENT, tick) {
        eprintln!("tilth: tick not sent: {e}");
    }
    if let Some(goal) = goal
        && let Err(e) = app.emit(GOAL_EVENT, goal)
    {
        eprintln!("tilth: goal not sent: {e}");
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
    state.garden(legacy_seed, now_ms(), Instant::now())
}

#[tauri::command]
pub fn create_section(state: State<'_, AppState>, name: String) -> Res<Section> {
    state
        .lock()
        .db
        .create_section(&name, now_ms())
        .map_err(|e| e.0)
}

#[tauri::command]
pub fn rename_section(state: State<'_, AppState>, id: String, name: String) -> Res<()> {
    state
        .lock()
        .db
        .rename_section(&id, &name, now_ms())
        .map_err(|e| e.0)
}

#[tauri::command]
pub fn delete_section(state: State<'_, AppState>, id: String) -> Res<()> {
    state
        .lock()
        .db
        .delete_section(&id, now_ms())
        .map_err(|e| e.0)
}

#[tauri::command]
pub fn create_subject(
    state: State<'_, AppState>,
    name: String,
    section_id: Option<String>,
    color: Option<String>,
) -> Res<Subject> {
    state
        .lock()
        .db
        .create_subject(&name, section_id.as_deref(), color.as_deref(), now_ms())
        .map_err(|e| e.0)
}

/// `patch`: `{ name?, color?, sectionId? }`. A missing field is unchanged; `sectionId: null`
/// moves the subject out of its section.
#[tauri::command]
pub fn update_subject(state: State<'_, AppState>, id: String, patch: SubjectPatch) -> Res<Subject> {
    state
        .lock()
        .db
        .update_subject(&id, &patch, now_ms())
        .map_err(|e| e.0)
}

#[tauri::command]
pub fn archive_subject(state: State<'_, AppState>, id: String, archived: bool) -> Res<()> {
    state
        .lock()
        .db
        .archive_subject(&id, archived, now_ms())
        .map_err(|e| e.0)
}

#[tauri::command]
pub fn delete_subject(state: State<'_, AppState>, id: String) -> Res<()> {
    state
        .lock()
        .db
        .delete_subject(&id, now_ms())
        .map_err(|e| e.0)
}

#[tauri::command]
pub fn merge_subjects(
    state: State<'_, AppState>,
    from_id: String,
    into_id: String,
) -> Res<Subject> {
    state
        .lock()
        .db
        .merge_subjects(&from_id, &into_id, now_ms())
        .map_err(|e| e.0)
}

/// `kind`: "sections" or "subjects". For subjects, `sectionId` is the section they all land in
/// (missing or null: no section).
#[tauri::command]
pub fn reorder(
    state: State<'_, AppState>,
    kind: String,
    ids: Vec<String>,
    section_id: Option<String>,
) -> Res<()> {
    let kind = Kind::parse(&kind).map_err(|e| e.0)?;
    state
        .lock()
        .db
        .reorder(kind, &ids, section_id.as_deref(), now_ms())
        .map_err(|e| e.0)
}

#[tauri::command]
pub fn start_session(state: State<'_, AppState>, subject_id: String) -> Res<Session> {
    state.start(&subject_id, now_ms(), Instant::now())
}

/// Stops the running session, counting the time since the last tick first. Also emits a last
/// `tilth://tick` with what that credited, `tilth://goal` if that reached today's goal, and
/// `tilth://planted` with the plant, if the session counted.
#[tauri::command]
pub fn stop_session(app: AppHandle, state: State<'_, AppState>) -> Res<StopResult> {
    let (result, tick, goal) = state.stop(now_ms(), Instant::now())?;
    emit_tick(&app, tick, goal);
    if let Some(planted) = &result.planted {
        emit_planted(&app, planted);
    }
    Ok(result)
}

fn emit_planted(app: &AppHandle, planted: &Planted) {
    if let Err(e) = app.emit(PLANTED_EVENT, planted) {
        eprintln!("tilth: planted not sent: {e}");
    }
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Res<BTreeMap<String, String>> {
    state.lock().db.settings().map_err(|e| e.0)
}

#[tauri::command]
pub fn set_setting(state: State<'_, AppState>, key: String, value: String) -> Res<()> {
    state
        .lock()
        .db
        .set_setting(&key, &value, now_ms())
        .map_err(|e| e.0)
}

#[tauri::command]
pub fn list_trash(state: State<'_, AppState>) -> Res<Trash> {
    state.lock().db.list_trash(now_ms()).map_err(|e| e.0)
}

/// `kind`: "section" or "subject" (the plural works too).
#[tauri::command]
pub fn restore(state: State<'_, AppState>, kind: String, id: String) -> Res<()> {
    let kind = Kind::parse(&kind).map_err(|e| e.0)?;
    state
        .lock()
        .db
        .restore(kind, &id, now_ms())
        .map_err(|e| e.0)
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
    }
}
