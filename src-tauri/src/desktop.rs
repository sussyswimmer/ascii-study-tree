//! The app on the desktop (CLAUDE.md 2.8 "How P7 puts Tilth on the desktop"): closing to the
//! tray, Quit, Start and Stop from outside the page, launch at login, the widget's setting, and
//! the `Desktop` record Settings shows. The tray, hotkeys, widget window and notifications have
//! files of their own; this one ties them to the garden.
//!
//! # Threads and locks
//!
//! - Tray clicks, hotkeys, window events and synchronous commands run on the main thread. The
//!   hotkey table and the tray are changed there and nowhere else.
//! - **The desktop worker** is a thread that hears what happened (`poke`, `heard`), reads the
//!   garden, sends notifications, and hands the tray's new view to the main thread without
//!   waiting for it. Nothing ever joins it or waits for it, so it may ask the window system and
//!   wait (the tracker and the ticker may not: a quit joins them on the main thread).
//! - The database lock is held only while the database is read or written (`AppState::with_db`),
//!   never while calling the window system. No lock of this file is held then either, except the
//!   hotkey table's on the main thread.
//! - The widget's window is built and destroyed on the widget's own thread.
//!
//! # A garden that will not open
//!
//! Everything here still runs: the tray says so, closing the window quits, no hotkey is
//! registered and the widget stays away. `garden_opened` brings them in once it is open.
//!
//! # On a Mac
//!
//! - **The Dock icon** (the activation policy Regular) is there while the main window is, and goes
//!   with it (Accessory) when it is closed to the menu bar or never shown (`before_run`). It comes
//!   back in `come_forward`.
//! - **A window in full screen** has a desktop of its own, and hidden there it leaves that black. So
//!   a close takes it out of full screen first and hides it once it is out (`Desk.leaving`).
//! - **The app's own menu** is Tauri's, with Settings added (`app_menu`).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use chrono::{Local, NaiveDate, Timelike};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, Window, WindowEvent,
};
#[cfg(not(any(windows, target_os = "macos")))]
use tauri_plugin_autostart::{AutoLaunchManager, ManagerExt};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

#[cfg(target_os = "macos")]
use tauri::Wry;

use crate::commands::{self, AppState, now_ms};
use crate::db::{self, Db, Event, Planted};
use crate::hotkeys::{self, Action, Row, Table};
use crate::linklock;
use crate::notify::{self, Kind, Prefs};
use crate::streak;
use crate::tray::{self, Glance, Toggle, Tray};
use crate::visitors::{self, Visit};
use crate::widget::{self, Widget};

/// The payload is a `Desktop`, sent whenever any of it changes.
pub const DESKTOP_EVENT: &str = "tilth://desktop";
/// A section, a subject or a setting was changed by some page. No payload.
pub const EDITED_EVENT: &str = "tilth://edited";
/// Focus the composer. No payload.
pub const COMPOSE_EVENT: &str = "tilth://compose";
/// Open Settings: the app's own menu on a Mac, or Cmd+,. No payload.
pub const SETTINGS_EVENT: &str = "tilth://settings";
/// `{ shown }`: the main window was hidden or shown.
pub const SHOWN_EVENT: &str = "tilth://shown";

/// What the login entry starts Tilth with: the window stays hidden, the tray icon is up.
pub const HIDDEN_ARG: &str = "--hidden";
pub const MAIN: &str = "main";

pub const CLOSE_KEY: &str = "close.tray";
pub const WIDGET_KEY: &str = "widget.on";
/// Set once the note about the tray has been sent.
const TOLD_KEY: &str = "close.told";
/// The last local date the streak was looked at from 20:00.
const RISK_KEY: &str = "notify.streak.day";

const NO_AUTOSTART: &str = "Launch at login is only for an installed Tilth.";
/// A Mac: Tilth runs from its disk image, or from where macOS puts a fresh download, and will not
/// be there at the next login.
const MOVE_FIRST: &str = "Move Tilth to Applications first.";
/// A Mac: the user turned Tilth off in Login Items, which only they can take back.
const ALLOW_FIRST: &str = "Allow Tilth in System Settings, General, Login Items.";

/// The parts of the main window that are kept. Whether it was hidden is not. A Mac has no maximized
/// windows: one that fills its screen says it is one, and put back as one it comes back a little
/// smaller each time. `keep_frame` keeps its size and place there.
pub fn window_parts() -> StateFlags {
    let place = StateFlags::SIZE | StateFlags::POSITION;
    if cfg!(target_os = "macos") {
        place
    } else {
        place | StateFlags::MAXIMIZED
    }
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Autostart {
    pub on: bool,
    pub available: bool,
    /// It is not available until Tilth is moved to Applications. Sent only when it is so.
    #[serde(rename = "move", skip_serializing_if = "std::ops::Not::not")]
    pub move_first: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Notify {
    pub plant: bool,
    pub goal: bool,
    pub streak: bool,
    /// `HH:MM-HH:MM`, or "" for none.
    pub quiet: String,
}

/// What Settings shows of the desktop: `get_desktop` and `tilth://desktop`.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Desktop {
    /// Whether there is a tray icon. Without one, closing the window always quits.
    pub tray: bool,
    pub autostart: Autostart,
    pub hotkeys: [Row; 4],
    pub widget_on: bool,
    pub close_to_tray: bool,
    pub notify: Notify,
    /// Whether this is a Mac: its menu bar for the tray, Cmd and Opt for Win and Alt.
    pub mac: bool,
    /// On a Mac: which list of System Settings holds the window titles' permission.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub titles_list: Option<crate::mac::TitlesList>,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shown {
    pub shown: bool,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Toggled {
    /// Whether a session was started. False when one was stopped, or there was no subject to
    /// start and the garden opened on the composer.
    pub started: bool,
}

// ---- settings ----

/// Settings that `set_setting` refuses, by their lowercase key: they change through this file.
pub fn is_own_setting(lower: &str) -> bool {
    lower.starts_with(hotkeys::KEY_PREFIX) || [WIDGET_KEY, TOLD_KEY, RISK_KEY].contains(&lower)
}

/// Checks a desktop setting for `set_setting`: the value to keep, or what is wrong with it. None
/// for a key that is not one.
pub fn check_setting(key: &str, value: &str) -> Option<Result<String, &'static str>> {
    match key {
        CLOSE_KEY | notify::PLANT_KEY | notify::GOAL_KEY | notify::STREAK_KEY => Some(
            matches!(value, "1" | "0")
                .then(|| value.to_string())
                .ok_or("Use 1 or 0."),
        ),
        notify::QUIET_KEY => Some(
            (value.is_empty() || notify::parse_quiet(value).is_some())
                .then(|| value.to_string())
                .ok_or(notify::BAD_QUIET),
        ),
        _ => None,
    }
}

fn read_setting(db: &Db, key: &str) -> db::Result<Option<String>> {
    Ok(db
        .conn()
        .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
            r.get(0)
        })
        .optional()?)
}

/// Writes one of this file's own settings.
fn write_setting(db: &Db, key: &str, value: &str) -> db::Result<()> {
    db.conn().execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_ms()],
    )?;
    Ok(())
}

/// The desktop's settings, with their defaults filled in.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Settings {
    widget_on: bool,
    close_to_tray: bool,
    notify: Notify,
}

impl Settings {
    fn from(get: impl Fn(&str) -> Option<String>) -> Settings {
        let on = |key: &str, or: bool| get(key).map_or(or, |v| v == "1");
        Settings {
            widget_on: on(WIDGET_KEY, false),
            close_to_tray: on(CLOSE_KEY, true),
            notify: Notify {
                plant: on(notify::PLANT_KEY, true),
                goal: on(notify::GOAL_KEY, true),
                streak: on(notify::STREAK_KEY, true),
                quiet: get(notify::QUIET_KEY).unwrap_or_else(|| notify::QUIET_DEFAULT.to_string()),
            },
        }
    }

    fn read(db: &Db) -> db::Result<Settings> {
        let all = db.settings()?;
        Ok(Settings::from(|key| all.get(key).cloned()))
    }

    fn prefs(&self) -> Prefs {
        Prefs {
            plant: self.notify.plant,
            goal: self.notify.goal,
            streak: self.notify.streak,
            quiet: notify::parse_quiet(&self.notify.quiet),
        }
    }
}

/// Runs `f` on the garden; an error when it is not open.
fn garden<T>(app: &AppHandle, f: impl FnOnce(&mut Db) -> db::Result<T>) -> Result<T, String> {
    app.try_state::<AppState>()
        .ok_or("The garden is not open.")?
        .with_db(f)
}

// ---- what the garden is doing ----

fn subject_name(db: &Db, id: &str) -> db::Result<Option<String>> {
    Ok(db
        .conn()
        .query_row("SELECT name FROM subjects WHERE id = ?1", [id], |r| {
            r.get(0)
        })
        .optional()?)
}

/// Reads what the tray needs. Writes nothing.
fn glance(state: &AppState) -> Result<Glance, String> {
    let now = now_ms();
    let open = state.open_now(now, Instant::now())?;
    state.with_db(|db| {
        let today = db.today(now)?;
        let open = match open {
            None => None,
            Some(s) => Some(tray::Open {
                subject: match &s.subject_id {
                    Some(id) => subject_name(db, id)?,
                    None => None,
                },
                manual: s.source == crate::engine::Source::Manual,
                focused_s: s.focused_s,
            }),
        };
        Ok(Glance {
            open,
            last: db.start_subject()?,
            today_s: today.focused_s,
            goal_s: today.goal_s,
            widget_on: read_setting(db, WIDGET_KEY)?.as_deref() == Some("1"),
        })
    })
}

fn view(app: &AppHandle) -> tray::View {
    let glance = app.try_state::<AppState>().and_then(|s| glance(&s).ok());
    tray::view(glance.as_ref())
}

/// "Streak at risk" for `today`, if it goes out at `minute`: marks the day as spent, and gives
/// the text unless there is nothing at risk or it is quiet. While the streak is not at risk the
/// day is not spent, so it is looked at again (a plant from the inbox can lengthen it).
fn streak_risk(db: &Db, now: i64, today: NaiveDate, minute: u32) -> db::Result<Option<String>> {
    let prefs = Settings::read(db)?.prefs();
    if !prefs.risk_time(minute, today, read_setting(db, RISK_KEY)?.as_deref()) {
        return Ok(None);
    }
    let line = db.today(now)?;
    // As `get_garden` would leave it, but nothing is written: a freeze is spent when the garden
    // is read.
    let mut days = db::all_days(db.conn())?;
    let goals = db::goals_of(db.conn())?;
    for date in streak::unrowed(&days, today) {
        days.insert(
            date,
            streak::Day {
                goal_s: goals[streak::weekday(date)] * 60,
                ..streak::Day::default()
            },
        );
    }
    let streak = streak::walk(&days, &goals, today).streak;
    let Some(text) = notify::risk_text(
        line.focused_s,
        line.goal_s,
        streak.current,
        streak.freeze_left,
    ) else {
        return Ok(None);
    };
    write_setting(db, RISK_KEY, &streak::date_key(today))?;
    Ok((!prefs.is_quiet(minute)).then_some(text))
}

// ---- the worker ----

enum Note {
    /// Something changed: look again.
    Look,
    /// Look again and set every part of the tray: a click ticked its menu by itself.
    LookAgain,
    /// A tick was saved: look again, and see whether a visitor has come.
    Ticked,
    Planted(Planted),
    Goal,
    /// The main window was closed to the tray.
    Hidden,
}

/// Everything this file keeps, in Tauri's state.
pub struct Desk {
    notes: Mutex<Sender<Note>>,
    /// Main thread only.
    keys: Mutex<Table>,
    /// Main thread only.
    tray: Mutex<Option<Tray>>,
    /// Whether there is a tray, once setup knows.
    has_tray: OnceLock<bool>,
    /// The window-state file as it was when the main window was last seen, while it is hidden.
    place: Mutex<Option<Vec<u8>>>,
    /// Windows only: whether the main window is minimized, and whether it was maximized when it
    /// last was not.
    minimized: AtomicBool,
    maximized: AtomicBool,
    /// macOS only: the window-state file as it was before the main window went to full screen, while
    /// it is there, and whether the window is on its way out of it to be closed.
    windowed: Mutex<Option<Vec<u8>>>,
    leaving: AtomicBool,
    widget: Widget,
}

impl Desk {
    fn tell(&self, note: Note) {
        let _ = locked(&self.notes).send(note);
    }

    fn has_tray(&self) -> bool {
        self.has_tray.get().copied().unwrap_or(false)
    }
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn tell(app: &AppHandle, note: Note) {
    if let Some(desk) = app.try_state::<Desk>() {
        desk.tell(note);
    }
}

/// Something the tray shows may have changed. Cheap, from any thread.
pub fn poke(app: &AppHandle) {
    tell(app, Note::Look);
}

/// Hears every event the garden sends, whichever way it is sent.
pub fn heard(app: &AppHandle, event: &Event) {
    match event {
        Event::Planted(planted) => tell(app, Note::Planted(planted.clone())),
        Event::Goal(_) => tell(app, Note::Goal),
        Event::Tick(_) => tell(app, Note::Ticked),
        Event::Sample(_) => poke(app),
        Event::Lockin(_) | Event::Inbox(_) | Event::TrackerSeen => {}
        // An import or a recovery: its hotkeys, widget and tray are another garden's.
        Event::Replaced => garden_opened(app),
    }
}

/// How long until the clock's next minute begins, so the once-a-minute look comes on it.
fn to_next_minute() -> Duration {
    let into = now_ms().rem_euclid(60_000);
    Duration::from_millis((60_000 - into) as u64 + 50)
}

/// The visitor to tell of now: one that came after the last one seen here. `seen` is when that
/// one came, and None before the first look since Tilth started: a visitor found by that look was
/// here already, so it is only noted. How long ago one came says nothing, because a session
/// counts from its 10th minute, and those 10 can take an hour.
fn visit_news(visit: Option<Visit>, seen: &mut Option<i64>) -> Option<Visit> {
    let came = visit.as_ref().map_or(i64::MIN, |v| v.arrived_at);
    let before = seen.replace(seen.unwrap_or(i64::MIN).max(came));
    visit.filter(|_| before.is_some_and(|b| came > b))
}

fn work(app: AppHandle, notes: Receiver<Note>) {
    let mut seen_visit = None;
    loop {
        let mut again = false;
        let first = match notes.recv_timeout(to_next_minute()) {
            Ok(note) => Some(note),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        // A Stop sends several at once: one look answers them all.
        for note in first.into_iter().chain(notes.try_iter()) {
            match note {
                Note::Look => {}
                Note::LookAgain => again = true,
                Note::Ticked => {
                    let now = now_ms();
                    let visit = garden(&app, |db| db.visit(now)).unwrap_or_default();
                    if let Some(v) = visit_news(visit, &mut seen_visit)
                        && let Some(text) = visitors::arrival_text(visitors::visitor_catalog(), &v)
                    {
                        notify_if(&app, Kind::Visitor, &text);
                    }
                }
                Note::Planted(p) => {
                    let text = notify::plant_text(&p.species, p.rarity, p.is_new);
                    notify_if(&app, Kind::Plant, &text);
                }
                Note::Goal => {
                    notify_if(&app, Kind::Goal, notify::GOAL_TEXT);
                }
                Note::Hidden => hidden_once(&app),
            }
        }
        let view = view(&app);
        let to = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(desk) = to.try_state::<Desk>()
                && let Some(tray) = locked(&desk.tray).as_mut()
            {
                tray.show(&to, view, again);
            }
        });
        let now = now_ms();
        let at_risk = garden(&app, |db| streak_risk(db, now, db.date_of(now), minute()));
        if let Ok(Some(text)) = at_risk {
            notify::send(&app, &text);
        }
    }
}

/// The local minute of the day.
fn minute() -> u32 {
    let now = Local::now();
    now.hour() * 60 + now.minute()
}

/// Whether the main window is what the user is looking at.
fn in_front(app: &AppHandle) -> bool {
    app.get_webview_window(MAIN).is_some_and(|w| {
        w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) && is_foreground(&w)
    })
}

#[cfg(not(windows))]
pub fn is_foreground(window: &WebviewWindow) -> bool {
    window.is_focused().unwrap_or(false)
}

/// Not `is_focused` on Windows: tao answers that from the window's own keyboard focus, which it
/// loses to WebView2's child window as soon as the page has it, so it says no while the user is
/// in the garden. The system's foreground window is always the top-level one.
#[cfg(windows)]
pub fn is_foreground(window: &WebviewWindow) -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> *mut std::ffi::c_void;
    }
    // SAFETY: takes nothing, and the handle it returns (null for none) is only compared.
    let front = unsafe { GetForegroundWindow() };
    window.hwnd().is_ok_and(|own| own.0 == front)
}

/// Sends a notification if it is wanted now. Says whether it was.
fn notify_if(app: &AppHandle, kind: Kind, text: &str) -> bool {
    let Ok(settings) = garden(app, |db| Settings::read(db)) else {
        return false;
    };
    let send = settings.prefs().allows(kind, minute(), in_front(app));
    if send {
        notify::send(app, text);
    }
    send
}

/// The note that Tilth is still running, once ever. A close in quiet hours says nothing and does
/// not count as told, so the next one outside them does.
fn hidden_once(app: &AppHandle) {
    let told = garden(app, |db| read_setting(db, TOLD_KEY));
    if matches!(told, Ok(None))
        && notify_if(
            app,
            Kind::Hidden,
            notify::hidden_text(cfg!(target_os = "macos")),
        )
        && let Err(e) = garden(app, |db| write_setting(db, TOLD_KEY, "1"))
    {
        eprintln!("tilth: {e}");
    }
}

// ---- starting up ----

/// Puts Tilth on the desktop: the tray, the worker, the hotkeys and the widget, then the main
/// window unless it was started `--hidden`. Runs in setup, on the main thread, after the garden
/// is opened (or was found not to open).
pub fn setup(app: &AppHandle) {
    let (notes, rx) = mpsc::channel();
    let dir = app.path().app_data_dir().unwrap_or_default();
    app.manage(Desk {
        notes: Mutex::new(notes),
        keys: Mutex::new(Table::default()),
        tray: Mutex::new(None),
        has_tray: OnceLock::new(),
        place: Mutex::new(None),
        minimized: AtomicBool::new(false),
        maximized: AtomicBool::new(false),
        windowed: Mutex::new(None),
        leaving: AtomicBool::new(false),
        widget: Widget::new(app.clone(), dir, |app| {
            // The widget could not open: off again, rather than a tick with no window.
            if let Err(e) = keep_widget(app, false) {
                eprintln!("tilth: {e}");
            }
        }),
    });
    let desk = app.state::<Desk>();
    let handlers = tray::Handlers {
        act: on_tray,
        quit: |app| app.exit(0),
    };
    let made = tray::build(app, view(app), handlers);
    let _ = desk.has_tray.set(made.is_ok());
    match made {
        Ok(tray) => *locked(&desk.tray) = Some(tray),
        Err(e) => eprintln!("tilth: no tray icon, so closing the window quits: {e}"),
    }
    notify::on_click(app, |app| open_garden(app, false));
    garden_opened(app);
    let to = app.clone();
    std::thread::spawn(move || work(to, rx));
    // With no tray icon a hidden window could not be found again, and a garden that would not open
    // has to be said: nothing is tracked until the window's recovery page is answered.
    let hidden = desk.has_tray() && app.state::<AppState>().recovery().is_none() && asked_to_hide();
    if cfg!(windows) {
        fit_main(app);
    }
    #[cfg(target_os = "macos")]
    settle_on_mac(app);
    if hidden {
        remember_place(app);
    } else {
        show_main(app);
    }
}

/// Whether this copy was started with the window to stay hidden.
fn asked_to_hide() -> bool {
    std::env::args().any(|arg| arg == HIDDEN_ARG)
}

/// Before Tilth is built: a start at login must not take the front from what the user is doing.
#[cfg(target_os = "macos")]
pub fn before_build(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    builder.activate_ignoring_other_apps(!asked_to_hide())
}

/// Built and not yet running: a start with `--hidden` has no Dock icon. Said twice, because the
/// event loop sets its own idea of it once it runs, and until then macOS would show the icon.
/// Should the window show after all (no menu bar icon, a garden that will not open), it brings the
/// icon with it.
#[cfg(target_os = "macos")]
pub fn before_run(app: &mut tauri::App) {
    if asked_to_hide() {
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        crate::appkit::set_in_dock(false);
    }
}

/// The parts of a start that only a Mac has.
#[cfg(target_os = "macos")]
fn settle_on_mac(app: &AppHandle) {
    if let Err(e) = app_menu(app) {
        eprintln!("tilth: the app's menu has no Settings: {e}");
    }
    renew_login_entry(app);
    let Some(window) = app.get_webview_window(MAIN) else {
        return;
    };
    // A black garden under a white title bar otherwise: a transparent bar shows the window's own
    // black, and a dark window writes its title in white. Before the place is put back, because it
    // moves the page out from under the bar.
    if let Err(e) = window
        .set_theme(Some(tauri::Theme::Dark))
        .and_then(|()| window.set_title_bar_style(tauri::TitleBarStyle::Transparent))
    {
        eprintln!("tilth: the title bar is not dark: {e}");
    }
    if let Err(e) = put_back(app, &window) {
        eprintln!("tilth: the window was not put back in its place: {e}");
    }
    // A place kept before its scale was, or none at all.
    let lost = || -> tauri::Result<bool> {
        let scale = window.scale_factor()?;
        let at = window.outer_position()?.to_logical::<f64>(scale);
        let size = window.outer_size()?.to_logical::<f64>(scale);
        let bar = widget::Area {
            x: at.x,
            y: at.y,
            width: size.width,
            height: TITLE_BAR,
        };
        Ok(!within_reach(bar, &widget::screens(app)))
    };
    if lost().unwrap_or(false)
        && let Err(e) = window.center()
    {
        eprintln!("tilth: the window was not brought back to the screen: {e}");
    }
    crate::appkit::watch_full_screen(app, &window, entering_full_screen, left_full_screen);
}

/// Puts the main window where it was, in points. The window-state plugin keeps the place in pixels
/// by the scale of the screen the window was on, and has just put it back by the scale of the one
/// it was made on.
#[cfg(target_os = "macos")]
fn put_back(app: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
    use tauri::{LogicalPosition, LogicalSize};
    let scale = window.scale_factor()?;
    let bar = f64::from(window.inner_position()?.y - window.outer_position()?.y) / scale;
    let kept = place_file(app)
        .and_then(|file| std::fs::read(file).ok())
        .and_then(|file| place_in_points(&file, bar.max(0.0), &widget::screens(app)));
    if let Some(to) = kept {
        // To its screen first, since macOS may cut a window to the height of the one it is on. Then
        // the corner again, whichever corner the new size was measured from.
        window.set_position(LogicalPosition::new(to.x, to.y))?;
        window.set_size(LogicalSize::new(to.width, to.height))?;
        window.set_position(LogicalPosition::new(to.x, to.y))?;
    }
    Ok(())
}

/// The main window's smallest size inside its frame, in points, as `tauri.conf.json` has it.
#[cfg(any(target_os = "macos", test))]
const LEAST: (f64, f64) = (760.0, 520.0);

/// Where the window-state file puts the main window, in points: its frame's corner, and the size
/// inside the frame, which is `bar` lower than the frame. It is cut to the free part of the screen
/// most of it is on (the first one given, when it is on none), and stands in the middle there when
/// its title bar could not be held where it was. None for a file from before the scale was kept.
#[cfg(any(target_os = "macos", test))]
fn place_in_points(file: &[u8], bar: f64, screens: &[widget::Screen]) -> Option<widget::Area> {
    let all: serde_json::Value = serde_json::from_slice(file).ok()?;
    let main = all.get(MAIN)?;
    let scale = main.get("scale")?.as_f64().filter(|s| *s > 0.0)?;
    let points = |key: &str| Some(main.get(key)?.as_f64()? / scale);
    let (x, y) = (points("x")?, points("y")?);
    let (width, height) = (points("width")?, points("height")?);
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    let height = height + bar;

    let shared = |s: &widget::Screen| {
        let along = |at: f64, len: f64, from: f64, room: f64| {
            ((at + len).min(from + room) - at.max(from)).max(0.0)
        };
        along(x, width, s.work.x, s.work.width) * along(y, height, s.work.y, s.work.height)
    };
    let mut on = screens.first()?;
    for screen in screens {
        if shared(screen) > shared(on) {
            on = screen;
        }
    }
    let room = on.work;
    // One that is cut is moved into the room. One that fits stays where the user had it.
    let cut = |at: f64, len: f64, least: f64, from: f64, room: f64| {
        let short = len.min(room).max(least);
        if short < len {
            (at.min(from + room - short).max(from), short)
        } else {
            (at, short)
        }
    };
    let (mut x, width) = cut(x, width, LEAST.0, room.x, room.width);
    let (mut y, height) = cut(y, height, LEAST.1 + bar, room.y, room.height);
    let held = widget::Area {
        x,
        y,
        width,
        height: TITLE_BAR,
    };
    if !within_reach(held, screens) {
        x = room.x + ((room.width - width) / 2.0).max(0.0);
        y = room.y + ((room.height - height) / 2.0).max(0.0);
    }
    Some(widget::Area {
        x,
        y,
        width,
        height: height - bar,
    })
}

/// A window's title bar on a Mac, in points: what it is dragged by.
#[cfg(any(target_os = "macos", test))]
const TITLE_BAR: f64 = 28.0;

/// Whether the title bar can be taken hold of: at least 100 points of it, and its full height, on
/// one screen's free part. All in points.
#[cfg(any(target_os = "macos", test))]
fn within_reach(bar: widget::Area, screens: &[widget::Screen]) -> bool {
    screens.is_empty()
        || screens.iter().any(|s| {
            let w = s.work;
            let across = (bar.x + bar.width).min(w.x + w.width) - bar.x.max(w.x);
            across >= 100.0_f64.min(bar.width)
                && bar.y >= w.y - 1.0
                && bar.y + bar.height <= w.y + w.height
        })
}

/// Tauri's menu for a Mac (About, Services, Hide, Quit, File, Edit, View, Window), with Settings
/// where every Mac app has it. Cmd+W there is the window's red button, and Cmd+Q ends the app
/// through `RunEvent::Exit`, as Quit in the menu bar's menu does.
#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
    const SETTINGS: &str = "app-settings";
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(first)) = menu.items()?.first() {
        let settings = MenuItem::with_id(app, SETTINGS, "Settings...", true, Some("Cmd+,"))?;
        // After About and its line.
        first.insert_items(&[&settings, &PredefinedMenuItem::separator(app)?], 2)?;
    }
    app.set_menu(menu)?;
    // The menu bar icon's entries come by here too, under ids of their own.
    app.on_menu_event(|app, event| {
        if event.id().as_ref() == SETTINGS {
            open_garden(app, false);
            emit(app, SETTINGS_EVENT, ());
        }
    });
    Ok(())
}

/// Runs `then` on the main thread after `wait`, which another thread waits out.
#[cfg(target_os = "macos")]
fn later(app: &AppHandle, wait: Duration, then: fn(&AppHandle)) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        let to = app.clone();
        let _ = app.run_on_main_thread(move || then(&to));
    });
}

/// Takes the garden's hotkeys and widget in, from any thread: at launch, and again whenever
/// another garden takes the place of the one that was open (recovery, an import).
pub fn garden_opened(app: &AppHandle) {
    let to = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(desk) = to.try_state::<Desk>() else {
            return;
        };
        let Ok(all) = garden(&to, |db| db.settings()) else {
            return;
        };
        let system = plugin(&to);
        locked(&desk.keys).load(&system, |key| all.get(key).cloned());
        let on = Settings::from(|key| all.get(key).cloned()).widget_on;
        desk.widget.show(on || linklock::active(&to));
        changed(&to);
    });
}

/// The window is about to go to full screen: its own place is saved and kept, because the
/// window-state plugin does not tell a full-screen window's from it.
#[cfg(target_os = "macos")]
fn entering_full_screen(app: &AppHandle) {
    let Some(desk) = app.try_state::<Desk>() else {
        return;
    };
    if let Err(e) = app.save_window_state(window_parts()) {
        eprintln!("tilth: the window's place was not kept: {e}");
        return;
    }
    keep_frame(app);
    *locked(&desk.windowed) = place_file(app).and_then(|file| std::fs::read(file).ok());
}

/// How long a window may take to leave full screen before it is hidden anyway. The animation takes
/// under a second.
#[cfg(target_os = "macos")]
const OUT_WITHIN: Duration = Duration::from_secs(3);

/// The window is out of full screen. tao puts its frame back in the same turn of the main thread and
/// a little after, so a close waits a moment more.
#[cfg(target_os = "macos")]
fn left_full_screen(app: &AppHandle) {
    if let Some(desk) = app.try_state::<Desk>() {
        *locked(&desk.windowed) = None;
    }
    later(app, Duration::from_millis(100), finish_leaving);
}

/// Hides the window that was closed in full screen, once, unless it was asked for again meanwhile.
#[cfg(target_os = "macos")]
fn finish_leaving(app: &AppHandle) {
    let leaving = app
        .try_state::<Desk>()
        .is_some_and(|d| d.leaving.swap(false, Ordering::Relaxed));
    if leaving && let Some(window) = app.get_webview_window(MAIN) {
        hide_main(&window.as_ref().window());
    }
}

/// Starts a full-screen window on its way out, to be hidden once it is. False when it is not in full
/// screen.
#[cfg(target_os = "macos")]
fn leaves_full_screen(window: &Window) -> bool {
    let app = window.app_handle();
    let Some(desk) = app.try_state::<Desk>() else {
        return false;
    };
    // Closed twice.
    if desk.leaving.load(Ordering::Relaxed) {
        return true;
    }
    if !window.is_fullscreen().unwrap_or(false) || window.set_fullscreen(false).is_err() {
        return false;
    }
    desk.leaving.store(true, Ordering::Relaxed);
    later(app, OUT_WITHIN, finish_leaving);
    true
}

fn plugin(app: &AppHandle) -> hotkeys::Plugin<'_> {
    hotkeys::Plugin { app, press: act }
}

/// Lets the hotkeys go while Settings records one, and takes them back. Main thread.
fn record(app: &AppHandle, on: bool) {
    let Some(desk) = app.try_state::<Desk>() else {
        return;
    };
    let lost = {
        let mut keys = locked(&desk.keys);
        if on {
            keys.pause(&plugin(app));
            false
        } else {
            keys.resume(&plugin(app))
        }
    };
    if lost {
        changed(app);
    }
}

/// A second copy of Tilth was launched and handed over to this one. The login entry's copy
/// (`--hidden`) leaves the window as it is. The plugin says so on a thread of its own on a Mac,
/// where AppKit answers the main thread only.
pub fn launched_again(app: &AppHandle, args: &[String]) {
    if !args.iter().any(|arg| arg == HIDDEN_ARG) {
        let to = app.clone();
        let _ = app.run_on_main_thread(move || open_garden(&to, false));
    }
}

// ---- the main window ----

/// The window-state plugin's file.
fn place_file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join(app.filename()))
}

/// Keeps the main window's saved place as it is for as long as the window is hidden.
fn remember_place(app: &AppHandle) {
    if let Some(desk) = app.try_state::<Desk>() {
        *locked(&desk.place) = place_file(app).and_then(|file| std::fs::read(file).ok());
    }
}

/// The window-state plugin has just saved the main window. On Windows a minimized window says it
/// is not maximized, whatever it was before, and the plugin believes it: the next launch would
/// put a normal window at the maximized one's corner. This puts the mark back.
fn keep_maximized(app: &AppHandle) {
    let Some(desk) = app.try_state::<Desk>() else {
        return;
    };
    if !desk.minimized.load(Ordering::Relaxed) || !desk.maximized.load(Ordering::Relaxed) {
        return;
    }
    mark_place(app, marked_maximized);
}

/// The window-state plugin has just saved the main window. On a Mac this writes the window's real
/// frame over that. The plugin keeps no size for a window that fills its screen, which macOS calls
/// zoomed, but does keep its corner; and it keeps pixels without saying by which scale, while the
/// next launch may make the window on a screen of another one (`put_back`). The plugin passes the
/// scale by, and drops it each time it saves.
#[cfg(target_os = "macos")]
fn keep_frame(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN) else {
        return;
    };
    let frame = || -> tauri::Result<Frame> {
        let (at, size) = (window.outer_position()?, window.outer_size()?);
        // Not `inner_size`, which is the web view's.
        let bar = u32::try_from(window.inner_position()?.y - at.y).unwrap_or(0);
        Ok(Frame {
            x: at.x,
            y: at.y,
            width: size.width,
            height: size.height.saturating_sub(bar),
            scale: window.scale_factor()?,
        })
    };
    match frame() {
        Ok(frame) => mark_place(app, |file| marked_frame(file, frame)),
        Err(e) => eprintln!("tilth: the window's place was not kept: {e}"),
    }
}

/// Changes the window-state file as `mark` says, if it does.
fn mark_place(app: &AppHandle, mark: impl FnOnce(&[u8]) -> Option<Vec<u8>>) {
    if let Some(file) = place_file(app)
        && let Some(saved) = std::fs::read(&file).ok().and_then(|b| mark(&b))
        && let Err(e) = std::fs::write(file, saved)
    {
        eprintln!("tilth: the window's place was not kept: {e}");
    }
}

/// The window-state file with the main window marked as maximized. The plugin then restores it
/// from the place it had before that, which it keeps beside the corner.
fn marked_maximized(file: &[u8]) -> Option<Vec<u8>> {
    let mut all: serde_json::Value = serde_json::from_slice(file).ok()?;
    *all.get_mut(MAIN)?.get_mut("maximized")? = true.into();
    serde_json::to_vec_pretty(&all).ok()
}

/// The main window on a Mac: its frame's corner and the size inside the frame, in pixels, and the
/// scale they are by.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Copy)]
struct Frame {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
}

/// The window-state file with the main window at `frame`. All five numbers belong together, so all
/// are written.
#[cfg(any(target_os = "macos", test))]
fn marked_frame(file: &[u8], frame: Frame) -> Option<Vec<u8>> {
    if frame.width == 0 || frame.height == 0 {
        return None;
    }
    let mut all: serde_json::Value = serde_json::from_slice(file).ok()?;
    let main = all.get_mut(MAIN)?.as_object_mut()?;
    main.insert("x".into(), frame.x.into());
    main.insert("y".into(), frame.y.into());
    main.insert("width".into(), frame.width.into());
    main.insert("height".into(), frame.height.into());
    main.insert("scale".into(), frame.scale.into());
    main.insert("maximized".into(), false.into());
    serde_json::to_vec_pretty(&all).ok()
}

/// Whether the main window is in full screen now. Only a Mac's keeps a place from before
/// (`Desk.windowed`). Main thread.
fn fills_screen(app: &AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    return app
        .get_webview_window(MAIN)
        .is_some_and(|window| crate::appkit::fills_screen(&window));
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        false
    }
}

/// The place to keep instead of the one just saved: the hidden window's, or the one from before
/// full screen while it is still there. macOS does not say when going to full screen failed, and
/// then the window has been moved since.
fn place_to_keep(
    hidden: Option<Vec<u8>>,
    windowed: Option<Vec<u8>>,
    fills_screen: bool,
) -> Option<Vec<u8>> {
    hidden.or(windowed.filter(|_| fills_screen))
}

/// The main window was resized, which on Windows is also how it is minimized and restored. The
/// web view is told of neither there, so the page is: it draws nothing while minimized, and the
/// garden does not count as seen.
fn resized(window: &Window) {
    let app = window.app_handle();
    let Some(desk) = app.try_state::<Desk>() else {
        return;
    };
    let minimized = window.is_minimized().unwrap_or(false);
    if !minimized {
        let maximized = window.is_maximized().unwrap_or(false);
        desk.maximized.store(maximized, Ordering::Relaxed);
    }
    let changed = desk.minimized.swap(minimized, Ordering::Relaxed) != minimized;
    let hidden = locked(&desk.place).is_some();
    if changed && !hidden {
        emit(app, SHOWN_EVENT, Shown { shown: !minimized });
    }
}

/// The app is ending, and the window-state plugin has just saved the main window. A hidden
/// window can say it is where it is not (one never shown on Linux gives its default size), so a
/// quit from the tray puts the last seen place back.
pub fn quitting(app: &AppHandle) {
    keep_maximized(app);
    #[cfg(target_os = "macos")]
    keep_frame(app);
    let kept = app.try_state::<Desk>().and_then(|desk| {
        // The second is a quit in full screen, on a Mac.
        let hidden = locked(&desk.place).take();
        let windowed = locked(&desk.windowed).take();
        place_to_keep(hidden, windowed, fills_screen(app))
    });
    if let Some(place) = kept
        && let Some(file) = place_file(app)
        && let Err(e) = std::fs::write(file, place)
    {
        eprintln!("tilth: the window's place was not kept: {e}");
    }
}

/// A stretch of one axis, in pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Span {
    at: i32,
    len: i32,
}

/// The window's stretch inside `room`: moved only as far as it must be, and cut only when it is
/// longer than the room.
fn fitted(window: Span, room: Span) -> Span {
    let len = window.len.min(room.len);
    let last = room.at + room.len - len;
    Span {
        at: window.at.clamp(room.at, last),
        len,
    }
}

/// Windows opens a window at the size it is given, taskbar or not, and a laptop at 150 % has less
/// room than Tilth asks for: the composer at the window's foot would be behind the taskbar. So the
/// main window is fitted into its screen's free part before it is first shown. Sideways it is left
/// where the user had it, unless it is too wide.
fn fit_main(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN) else {
        return;
    };
    let fit = || -> tauri::Result<()> {
        let Some(screen) = window.current_monitor()? else {
            return Ok(());
        };
        if window.is_maximized()? {
            return Ok(());
        }
        let (at, outer, inner) = (
            window.outer_position()?,
            window.outer_size()?,
            window.inner_size()?,
        );
        let room = screen.work_area();
        let span = |at: i32, len: u32| Span {
            at,
            len: i32::try_from(len).unwrap_or(i32::MAX),
        };
        let (wide, tall) = (span(at.x, outer.width), span(at.y, outer.height));
        let room_x = span(room.position.x, room.size.width);
        let x = if wide.len > room_x.len {
            fitted(wide, room_x)
        } else {
            wide
        };
        let y = fitted(tall, span(room.position.y, room.size.height));
        // `set_size` sets the size inside the frame.
        let cut = |inner: u32, from: Span, to: Span| {
            inner.saturating_sub(u32::try_from(from.len - to.len).unwrap_or(0))
        };
        if (x.len, y.len) != (wide.len, tall.len) {
            window.set_size(PhysicalSize::new(
                cut(inner.width, wide, x),
                cut(inner.height, tall, y),
            ))?;
        }
        if (x.at, y.at) != (at.x, at.y) {
            window.set_position(PhysicalPosition::new(x.at, y.at))?;
        }
        Ok(())
    };
    if let Err(e) = fit() {
        eprintln!("tilth: the window was not fitted to the screen: {e}");
    }
}

fn show_main(app: &AppHandle) {
    if let Some(desk) = app.try_state::<Desk>() {
        *locked(&desk.place) = None;
        desk.leaving.store(false, Ordering::Relaxed);
    }
    #[cfg(target_os = "macos")]
    come_forward(app);
    #[cfg(not(target_os = "macos"))]
    front_main(app);
}

/// Brings the window forward, and the Dock icon with it when it was closed to the menu bar.
#[cfg(target_os = "macos")]
fn come_forward(app: &AppHandle) {
    use crate::appkit;
    appkit::unhide();
    if appkit::in_dock() {
        front_main(app);
    } else if appkit::is_active() {
        // Opened from the Finder, say, which has put Tilth in front already.
        appkit::lend_front_to_dock();
        later(app, Duration::from_millis(10), into_dock);
    } else {
        into_dock(app);
    }
}

#[cfg(target_os = "macos")]
fn into_dock(app: &AppHandle) {
    // Closed again meanwhile.
    if !main_wanted(app) {
        return;
    }
    crate::appkit::set_in_dock(true);
    front_main(app);
    // macOS takes a moment to make an app of the Dock's of it, and a call to the front before that
    // can leave the menu bar with the app before.
    later(app, Duration::from_millis(100), |app| {
        if main_wanted(app) {
            front_main(app);
        }
    });
}

/// How long after the window closes Tilth leaves the Dock. Cmd+W lights its menu's title for a
/// moment, and a menu bar taken away meanwhile comes back with it lit.
#[cfg(target_os = "macos")]
const OFF_SCREEN_IN: Duration = Duration::from_millis(250);

/// Closed to the menu bar. The app was hidden only to give the keyboard back, and is not left so:
/// the widget still stands, and a hidden app may say it has no windows to VoiceOver.
#[cfg(target_os = "macos")]
fn leave_dock(app: &AppHandle) {
    if !main_wanted(app) {
        crate::appkit::set_in_dock(false);
        crate::appkit::unhide();
    }
}

#[cfg(target_os = "macos")]
fn main_wanted(app: &AppHandle) -> bool {
    app.try_state::<Desk>()
        .is_some_and(|desk| locked(&desk.place).is_none())
}

fn front_main(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN) else {
        return;
    };
    if let Err(e) = window
        .show()
        .and_then(|()| window.unminimize())
        .and_then(|()| window.set_focus())
    {
        eprintln!("tilth: the window did not come forward: {e}");
    }
    #[cfg(target_os = "macos")]
    crate::appkit::raise(&window);
}

/// Brings the main window back, and to the composer with `compose`.
pub fn open_garden(app: &AppHandle, compose: bool) {
    show_main(app);
    emit(app, SHOWN_EVENT, Shown { shown: true });
    if compose {
        emit(app, COMPOSE_EVENT, ());
    }
}

/// Closing the main window hides it to the tray, or quits; closing the widget turns it off.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    match (window.label(), event) {
        (MAIN, WindowEvent::CloseRequested { api, .. }) => {
            if !closes_to_tray(app) {
                // The widget's window would keep the app running.
                app.exit(0);
                return;
            }
            api.prevent_close();
            #[cfg(target_os = "macos")]
            if leaves_full_screen(window) {
                return;
            }
            hide_main(window);
        }
        // Keys are recorded in this window only, so leaving it ends that, whatever the page does.
        (MAIN, WindowEvent::Focused(false)) => record(app, false),
        (MAIN, WindowEvent::Resized(_)) if cfg!(windows) => resized(window),
        (widget::LABEL, WindowEvent::CloseRequested { api, .. }) => {
            api.prevent_close();
            if let Err(e) = turn_widget(app, false) {
                eprintln!("tilth: {e}");
            }
        }
        (widget::LABEL, WindowEvent::Moved(to)) => {
            if let Some(desk) = app.try_state::<Desk>()
                && let Some(to) = widget::place_of(window, *to)
            {
                desk.widget.moved(to);
            }
        }
        _ => {}
    }
}

/// Closes the main window to the tray.
fn hide_main(window: &Window) {
    let app = window.app_handle();
    if let Err(e) = app.save_window_state(window_parts()) {
        eprintln!("tilth: the window's place was not kept: {e}");
    }
    keep_maximized(app);
    #[cfg(target_os = "macos")]
    keep_frame(app);
    // A window that never said it left full screen: the place it had before.
    let windowed = app
        .try_state::<Desk>()
        .and_then(|desk| locked(&desk.windowed).take());
    if let Some(windowed) = place_to_keep(None, windowed, fills_screen(app))
        && let Some(file) = place_file(app)
        && let Err(e) = std::fs::write(file, windowed)
    {
        eprintln!("tilth: the window's place was not kept: {e}");
    }
    if let Err(e) = window.hide() {
        eprintln!("tilth: the window was not hidden: {e}");
        return;
    }
    remember_place(app);
    #[cfg(target_os = "macos")]
    {
        crate::appkit::step_back();
        later(app, OFF_SCREEN_IN, leave_dock);
    }
    record(app, false);
    emit(app, SHOWN_EVENT, Shown { shown: false });
    tell(app, Note::Hidden);
}

/// Whether closing the main window hides it. Not with no tray, nor while the garden cannot be
/// opened: then the window is the only thing there is.
fn closes_to_tray(app: &AppHandle) -> bool {
    app.try_state::<Desk>().is_some_and(|d| d.has_tray())
        && garden(app, |db| Settings::read(db)).is_ok_and(|s| s.close_to_tray)
}

// ---- actions ----

fn on_tray(app: &AppHandle, action: Action) {
    act(app, action);
    tell(app, Note::LookAgain);
}

/// Does what a hotkey or a tray entry asks. Main thread.
fn act(app: &AppHandle, action: Action) {
    let done = match action {
        Action::Toggle => toggle(app).map(|_| ()),
        Action::Open => {
            open_garden(app, false);
            Ok(())
        }
        Action::Widget => garden(app, |db| Settings::read(db))
            .and_then(|settings| turn_widget(app, !settings.widget_on)),
        Action::Link => {
            linklock::turn(app);
            Ok(())
        }
    };
    if let Err(e) = done {
        eprintln!("tilth: {e}");
    }
}

/// Starts or stops focus, or opens the garden on the composer when there is nothing to start.
fn toggle(app: &AppHandle) -> Result<Toggled, String> {
    let Some(state) = app.try_state::<AppState>() else {
        open_garden(app, true);
        return Ok(Toggled { started: false });
    };
    let started = match glance(&state).map(|g| tray::toggle(&g)) {
        Ok(Toggle::Stop) => {
            commands::stop_and_tell(app, &state)?;
            false
        }
        Ok(Toggle::Start(subject)) => {
            state.start(&subject, now_ms(), Instant::now())?;
            session_changed(app);
            true
        }
        Ok(Toggle::Compose) | Err(_) => {
            open_garden(app, true);
            false
        }
    };
    Ok(Toggled { started })
}

/// A session was started or stopped, by whichever window.
pub fn session_changed(app: &AppHandle) {
    emit(app, db::CHANGED_EVENT, ());
    poke(app);
}

/// Sections, subjects or a setting changed, by whichever window: the widget and the tray show
/// some of them.
pub fn edited(app: &AppHandle) {
    emit(app, EDITED_EVENT, ());
    poke(app);
}

fn keep_widget(app: &AppHandle, on: bool) -> Result<(), String> {
    garden(app, |db| {
        write_setting(db, WIDGET_KEY, if on { "1" } else { "0" })
    })?;
    changed(app);
    Ok(())
}

fn turn_widget(app: &AppHandle, on: bool) -> Result<(), String> {
    keep_widget(app, on)?;
    if let Some(desk) = app.try_state::<Desk>() {
        // It has the way out of a locked session, so it stays until that ends.
        desk.widget.show(on || linklock::active(app));
    }
    Ok(())
}

// ---- a session locked to a link (linklock.rs) ----

/// Takes the hotkey that unlocks the link, before a session is locked to one: its keys, or why it
/// cannot be. Main thread.
pub fn take_link_key(app: &AppHandle) -> Result<String, String> {
    let desk = app.try_state::<Desk>().ok_or(hotkeys::BAD_ACTION)?;
    let took = locked(&desk.keys).want_link(&plugin(app), true);
    took.map_err(|problem| {
        changed(app);
        format!(
            "The hotkey that unlocks the link does not work. {problem} Set another in Settings."
        )
    })
}

/// A session was locked to a link, or that is over: its hotkey is held or let go, and the widget
/// shows meanwhile whatever its setting says. From any thread.
pub fn link_locked(app: &AppHandle, on: bool) {
    let to = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(desk) = to.try_state::<Desk>() else {
            return;
        };
        if let Err(e) = locked(&desk.keys).want_link(&plugin(&to), on) {
            eprintln!("tilth: the link's hotkey is not held: {e}");
        }
        let wanted = garden(&to, |db| Settings::read(db)).is_ok_and(|s| s.widget_on);
        desk.widget.show(on || wanted);
    });
}

/// Fails while Tilth is somewhere it will not stay, where nothing may be told to find it.
pub fn must_stay_put() -> Result<(), String> {
    if stays_put() {
        Ok(())
    } else {
        Err(MOVE_FIRST.to_string())
    }
}

// ---- the record ----

fn desktop(app: &AppHandle) -> Desktop {
    let settings =
        garden(app, |db| Settings::read(db)).unwrap_or_else(|_| Settings::from(|_| None));
    let desk = app.state::<Desk>();
    let hotkeys = locked(&desk.keys).rows().clone();
    Desktop {
        tray: desk.has_tray(),
        autostart: autostart(app),
        hotkeys,
        widget_on: settings.widget_on,
        close_to_tray: settings.close_to_tray,
        notify: settings.notify,
        mac: cfg!(target_os = "macos"),
        titles_list: crate::mac::titles_list(),
    }
}

/// The system's launch-at-login entry.
#[cfg(not(any(windows, target_os = "macos")))]
fn login_entry(app: &AppHandle) -> Result<tauri::State<'_, AutoLaunchManager>, String> {
    Ok(app.autolaunch())
}

/// The system's launch-at-login entry, a file in the user's LaunchAgents folder. Not through the
/// plugin, which leaves out whose it is: with Tilth's identifier, Login Items in System Settings
/// shows Tilth by its name and icon.
#[cfg(target_os = "macos")]
fn login_entry(app: &AppHandle) -> Result<auto_launch::AutoLaunch, String> {
    let exe = std::env::current_exe()
        .and_then(|exe| exe.canonicalize())
        .map_err(|e| e.to_string())?;
    auto_launch::AutoLaunchBuilder::new()
        .set_app_name(&app.package_info().name)
        .set_app_path(&exe.display().to_string())
        .set_macos_launch_mode(auto_launch::MacOSLaunchMode::LaunchAgent)
        .set_bundle_identifiers(&[app.config().identifier.as_str()])
        .set_args(&[HIDDEN_ARG])
        .build()
        .map_err(|e| e.to_string())
}

/// Tilth was moved since launch at login was turned on, and the entry starts a program that is not
/// there: it is written again for this one.
#[cfg(target_os = "macos")]
fn renew_login_entry(app: &AppHandle) {
    // Whatever Login Items says: a refused entry may be allowed again.
    if !autostart_with(!cfg!(debug_assertions), stays_put(), || login_entered(app)).on {
        return;
    }
    let gone = login_file(app)
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|entry| program_of(&entry))
        .is_some_and(|program| !std::path::Path::new(&program).exists());
    if gone
        && let Err(e) = login_entry(app).and_then(|entry| entry.enable().map_err(|e| e.to_string()))
    {
        eprintln!("tilth: launch at login still starts Tilth from its old place: {e}");
    }
}

/// The file of a Mac's login entry, where auto-launch puts it.
fn login_file(app: &AppHandle) -> Option<PathBuf> {
    let name = format!("{}.plist", app.package_info().name);
    Some(
        app.path()
            .home_dir()
            .ok()?
            .join("Library/LaunchAgents")
            .join(name),
    )
}

/// Whether the user has turned Tilth off in a Mac's Login Items, entry or not.
fn login_refused(app: &AppHandle) -> bool {
    cfg!(target_os = "macos")
        && login_file(app).is_some_and(|file| crate::mac::login_refused(&file))
}

/// The program a LaunchAgents file starts, as auto-launch writes it.
#[cfg(any(target_os = "macos", test))]
fn program_of(entry: &str) -> Option<String> {
    let (_, after) = entry.split_once("<key>ProgramArguments</key>")?;
    let (_, after) = after.split_once("<string>")?;
    let (program, _) = after.split_once("</string>")?;
    let plain = program.replace("&lt;", "<").replace("&gt;", ">");
    Some(plain.replace("&amp;", "&"))
}

/// The system's launch-at-login entry, for this user only. The plugin does not offer that choice:
/// run as administrator, it would register Tilth for everyone on the computer, where neither
/// Tilth run normally nor its uninstaller can take it out again.
#[cfg(windows)]
fn login_entry(app: &AppHandle) -> Result<auto_launch::AutoLaunch, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    auto_launch::AutoLaunchBuilder::new()
        .set_app_name(&app.package_info().name)
        .set_app_path(&exe.display().to_string())
        .set_windows_enable_mode(auto_launch::WindowsEnableMode::CurrentUser)
        .set_args(&[HIDDEN_ARG])
        .build()
        .map_err(|e| e.to_string())
}

/// Whether the system has a login entry for Tilth.
fn login_entered(app: &AppHandle) -> bool {
    login_entry(app).is_ok_and(|e| e.is_enabled().unwrap_or(false))
}

/// The system's own entry is the truth, and on a Mac what Login Items says of it. A debug build
/// neither registers itself nor reports on an installed copy's entry.
fn autostart(app: &AppHandle) -> Autostart {
    autostart_with(!cfg!(debug_assertions), stays_put(), || {
        login_entered(app) && !login_refused(app)
    })
}

fn autostart_with(installed: bool, stays: bool, on: impl FnOnce() -> bool) -> Autostart {
    let available = installed && stays;
    Autostart {
        on: available && on(),
        available,
        move_first: installed && !stays,
    }
}

/// Whether Tilth will be where it is at the next login.
fn stays_put() -> bool {
    !cfg!(target_os = "macos")
        || std::env::current_exe().is_ok_and(|exe| crate::mac::stays_put(&exe))
}

/// Some of the record changed: tells the windows, and the tray looks again.
fn changed(app: &AppHandle) {
    emit(app, DESKTOP_EVENT, desktop(app));
    poke(app);
}

/// A setting was saved through `set_setting`.
pub fn setting_changed(app: &AppHandle, key: &str) {
    if check_setting(key.trim(), "").is_some() {
        changed(app);
    }
}

fn emit<S: Serialize + Clone>(app: &AppHandle, event: &str, payload: S) {
    if let Err(e) = app.emit(event, payload) {
        eprintln!("tilth: {event} not sent: {e}");
    }
}

/// Whether a command may change what the tray shows, by its name: any that is not a read.
pub fn may_change(command: &str) -> bool {
    !command.starts_with("get_") && !command.starts_with("list_") && !command.contains('|')
}

/// The commands, in a module of their own so each keeps its name in the contract. All are
/// synchronous, so they run on the main thread.
pub mod ipc {
    use super::*;

    #[tauri::command]
    pub fn get_desktop(app: AppHandle) -> Desktop {
        desktop(&app)
    }

    /// `action`: "toggle", "open", "widget" or "link". `keys` "" unsets it. An error says why it was not
    /// changed; the old keys keep working. Either way it ends a recording.
    #[tauri::command]
    pub fn set_hotkey(app: AppHandle, action: String, keys: String) -> Result<Desktop, String> {
        let keys = hotkeys::recorded(&keys);
        let done = Action::parse(&action).and_then(|action| {
            locked(&app.state::<Desk>().keys).change(&plugin(&app), action, &keys, |text| {
                garden(&app, |db| write_setting(db, action.setting(), text))
            })
        });
        record(&app, false);
        done?;
        changed(&app);
        let now = desktop(&app);
        linklock::keys_changed(&app, &now.hotkeys[Action::Link as usize].keys);
        Ok(now)
    }

    /// Settings starts (`on`) or cancels recording a hotkey. The system keeps a registered
    /// combination from the page, so all of them are let go until `set_hotkey`, a cancel, or the
    /// main window losing focus.
    #[tauri::command]
    pub fn record_hotkey(app: AppHandle, on: bool) {
        record(&app, on);
    }

    #[tauri::command]
    pub fn set_autostart(app: AppHandle, on: bool) -> Result<Desktop, String> {
        if cfg!(debug_assertions) {
            return Err(NO_AUTOSTART.to_string());
        }
        must_stay_put()?;
        let failed = |e: String| format!("Launch at login was not changed: {e}");
        let entry = login_entry(&app).map_err(failed)?;
        let done = if on { entry.enable() } else { entry.disable() };
        done.map_err(|e| failed(e.to_string()))?;
        // The entry is there now, so allowing it is all that is left.
        if on && login_refused(&app) {
            return Err(ALLOW_FIRST.to_string());
        }
        changed(&app);
        Ok(desktop(&app))
    }

    /// The window opens and closes on the widget's own thread, just after this returns.
    #[tauri::command]
    pub fn set_widget(app: AppHandle, on: bool) -> Result<Desktop, String> {
        turn_widget(&app, on)?;
        Ok(desktop(&app))
    }

    #[tauri::command]
    pub fn toggle_focus(app: AppHandle) -> Result<Toggled, String> {
        toggle(&app)
    }

    #[tauri::command]
    pub fn open_garden(app: AppHandle, compose: bool) {
        super::open_garden(&app, compose);
    }

    #[tauri::command]
    pub fn quit_app(app: AppHandle) {
        app.exit(0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_visitor_is_told_of_once_and_only_as_it_comes() {
        let visit = |arrived_at| {
            Some(Visit {
                visitor: "gold-hare".into(),
                arrived_at,
                leaves_at: arrived_at + 86_400_000,
                plants_left: 3,
                luck: 2,
            })
        };
        let mut seen = None;
        assert!(visit_news(None, &mut seen).is_none());
        assert!(visit_news(visit(1_000), &mut seen).is_some(), "it came");
        assert!(
            visit_news(visit(1_000), &mut seen).is_none(),
            "told already"
        );
        assert!(
            visit_news(visit(5_000), &mut seen).is_some(),
            "another came"
        );
        assert!(visit_news(None, &mut seen).is_none());
        assert!(
            visit_news(visit(1_000), &mut seen).is_none(),
            "an earlier one, back in sight"
        );
        let mut started = None;
        assert!(
            visit_news(visit(1_000), &mut started).is_none(),
            "here before Tilth started"
        );
        assert!(visit_news(visit(1_000), &mut started).is_none());
        assert!(visit_news(visit(9_000), &mut started).is_some());
    }
    use crate::commands::AppState;

    const T0: i64 = 1_800_000_000_000;
    const DAY: i64 = 86_400_000;

    fn db() -> Db {
        let mut db = Db::open_in_memory(T0).unwrap();
        db.set_date_of(|ms| streak::fixed_zone(ms, 0));
        db
    }

    #[test]
    fn its_settings_are_checked_and_its_own_are_refused() {
        let mut db = db();
        for key in [
            CLOSE_KEY,
            notify::PLANT_KEY,
            notify::GOAL_KEY,
            notify::STREAK_KEY,
        ] {
            db.set_setting(key, "0", T0).unwrap();
            assert!(db.set_setting(key, "yes", T0).is_err(), "{key}");
        }
        db.set_setting(notify::QUIET_KEY, "", T0).unwrap();
        db.set_setting(notify::QUIET_KEY, "21:30-07:00", T0)
            .unwrap();
        assert_eq!(
            db.set_setting(notify::QUIET_KEY, "9-5", T0).unwrap_err().0,
            notify::BAD_QUIET
        );
        for key in [
            "hotkey.toggle",
            "Hotkey.Open",
            "hotkey.other",
            "widget.on",
            "close.told",
            "notify.streak.day",
        ] {
            assert!(db.set_setting(key, "1", T0).is_err(), "{key}");
        }
        let kept = Settings::read(&db).unwrap();
        assert!(!kept.close_to_tray && !kept.notify.plant && !kept.widget_on);
        assert_eq!(kept.notify.quiet, "21:30-07:00");
        // Other keys are none of this file's business.
        assert_eq!(check_setting("tour.done", "1"), None);
        db.set_setting("tour.done", "1", T0).unwrap();
    }

    #[test]
    fn a_minimized_window_is_kept_as_maximized() {
        let file = br#"{"main":{"width":900,"x":-8,"prev_x":60,"maximized":false}}"#;
        let kept: serde_json::Value =
            serde_json::from_slice(&marked_maximized(file).unwrap()).unwrap();
        let main = serde_json::json!({"width":900,"x":-8,"prev_x":60,"maximized":true});
        assert_eq!(kept, serde_json::json!({ "main": main }));
        for broken in ["", "{}", r#"{"main":{}}"#] {
            assert_eq!(marked_maximized(broken.as_bytes()), None, "{broken}");
        }
    }

    #[test]
    fn a_macs_window_that_fills_its_screen_comes_back_as_large() {
        // What the plugin leaves of one: the corner it has now, and the size it had before.
        let stale = saved_at([0, 25, 1100, 692], true, None);
        let screens = [mac_screen(0.0, 1440.0, 900.0)];
        let room = screens[0].work;
        let frame = Frame {
            x: 0,
            y: (room.y * 2.0) as i32,
            width: (room.width * 2.0) as u32,
            height: ((room.height - 28.0) * 2.0) as u32,
            scale: 2.0,
        };
        let kept = marked_frame(&stale, frame).unwrap();
        let back = place_in_points(&kept, 28.0, &screens).unwrap();
        assert_eq!(
            (back.x, back.y, back.width, back.height + 28.0),
            (room.x, room.y, room.width, room.height)
        );
        // Saved again on a screen of another scale: that one stands, with its own numbers.
        let small = Frame {
            x: 10,
            y: 40,
            width: 900,
            height: 600,
            scale: 1.0,
        };
        let again = marked_frame(&kept, small).unwrap();
        let back = place_in_points(&again, 28.0, &screens).unwrap();
        assert_eq!(
            (back.x, back.y, back.width, back.height),
            (10.0, 40.0, 900.0, 600.0)
        );
        assert_eq!(marked_frame(&kept, Frame { width: 0, ..small }), None);
        for broken in ["", "{}", r#"{"main":4}"#] {
            assert_eq!(marked_frame(broken.as_bytes(), small), None, "{broken}");
        }
    }

    #[test]
    fn a_place_from_before_full_screen_is_kept_only_in_full_screen() {
        let (hidden, windowed) = (|| Some(vec![1]), || Some(vec![2]));
        assert_eq!(place_to_keep(None, windowed(), true), windowed());
        // It never got there, and may have been moved since.
        assert_eq!(place_to_keep(None, windowed(), false), None);
        assert_eq!(place_to_keep(hidden(), windowed(), true), hidden());
        assert_eq!(place_to_keep(hidden(), None, false), hidden());
        assert_eq!(place_to_keep(None, None, true), None);
    }

    #[test]
    fn a_window_is_fitted_into_the_room() {
        let s = |at, len| Span { at, len };
        // Taller than the room above the taskbar: cut and put at its top.
        assert_eq!(fitted(s(9, 759), s(0, 720)), s(0, 720));
        // It fits but reaches behind the taskbar, or over the top: moved, not cut.
        assert_eq!(fitted(s(40, 700), s(0, 720)), s(20, 700));
        assert_eq!(fitted(s(-30, 700), s(0, 720)), s(0, 700));
        // Inside already, on a screen left of the first one too.
        assert_eq!(fitted(s(10, 600), s(0, 720)), s(10, 600));
        assert_eq!(fitted(s(-1900, 600), s(-1920, 1920)), s(-1900, 600));
    }

    #[test]
    fn the_defaults_are_the_specs() {
        let s = Settings::from(|_| None);
        assert!(s.close_to_tray && !s.widget_on);
        assert!(s.notify.plant && s.notify.goal && s.notify.streak);
        assert_eq!(s.notify.quiet, "22:00-08:00");
        assert!(s.prefs().is_quiet(0));
    }

    #[test]
    fn start_takes_the_last_manual_sessions_live_subject() {
        let mut db = db();
        assert_eq!(db.start_subject().unwrap(), None);
        let a = db.create_subject("Econ", None, None, T0).unwrap();
        let b = db.create_subject("Maths", None, None, T0).unwrap();
        for (i, s) in [&a, &b].iter().enumerate() {
            let at = T0 + i as i64 * 1_000_000;
            db.start_session(&s.id, at).unwrap();
            db.stop_session(60, at + 60_000).unwrap();
        }
        let last = |db: &Db| db.start_subject().unwrap().map(|(_, name)| name);
        assert_eq!(
            last(&db).as_deref(),
            Some("Maths"),
            "too short still counts"
        );
        db.archive_subject(&b.id, true, T0).unwrap();
        assert_eq!(last(&db).as_deref(), Some("Econ"));
        db.archive_subject(&b.id, false, T0).unwrap();
        db.delete_subject(&b.id, T0).unwrap();
        assert_eq!(last(&db).as_deref(), Some("Econ"));
        // A garden only the tracker has fed starts the subject studied last.
        db.conn()
            .execute("UPDATE sessions SET source = 'auto'", [])
            .unwrap();
        assert_eq!(last(&db), None, "too short to count, and not asked for");
        db.conn()
            .execute(
                "UPDATE sessions SET status = 'planted' WHERE subject_id = ?1",
                [&a.id],
            )
            .unwrap();
        assert_eq!(last(&db).as_deref(), Some("Econ"));
        let garden = db.get_garden(None, T0).unwrap();
        assert_eq!(garden.start_subject_id.as_deref(), Some(a.id.as_str()));
        // While the tracker follows a session, Start starts what is being studied.
        let c = db.create_subject("Physics", None, None, T0).unwrap();
        let track = |sql: &str| db.conn().execute(sql, [&c.id]).unwrap();
        track(
            "UPDATE sessions SET status = 'open', ended_at = NULL, subject_id = ?1
             WHERE id = (SELECT max(id) FROM sessions)",
        );
        assert_eq!(last(&db).as_deref(), Some("Physics"));
        track("UPDATE subjects SET archived = 1 WHERE id = ?1");
        assert_eq!(last(&db).as_deref(), Some("Econ"));
        db.delete_subject(&a.id, T0).unwrap();
        assert_eq!(last(&db), None);
    }

    #[test]
    fn the_glance_reads_the_running_session_and_today() {
        let mut db = Db::open_in_memory(now_ms()).unwrap();
        let s = db.create_subject("Econ", None, None, now_ms()).unwrap();
        let state = AppState::new(db);
        let g = glance(&state).unwrap();
        assert_eq!((g.open.clone(), g.last.clone()), (None, None));
        assert!(g.goal_s > 0);
        state.start(&s.id, now_ms(), Instant::now()).unwrap();
        let g = glance(&state).unwrap();
        let open = g.open.unwrap();
        assert_eq!((open.subject.as_deref(), open.manual), (Some("Econ"), true));
        assert_eq!(g.last.unwrap().1, "Econ");
    }

    /// Yesterday was a streak day; today has a goal of `goal` minutes and no time yet.
    fn on_a_streak(goal: i64) -> (Db, i64) {
        let mut db = db();
        for day in 1..=7 {
            db.set_setting(&format!("goal.{day}"), "10", T0).unwrap();
        }
        let s = db.create_subject("Econ", None, None, T0).unwrap();
        db.start_session(&s.id, T0).unwrap();
        db.stop_session(660, T0 + 660_000).unwrap();
        for day in 1..=7 {
            db.set_setting(&format!("goal.{day}"), &goal.to_string(), T0 + DAY)
                .unwrap();
        }
        (db, T0 + DAY)
    }

    #[test]
    fn the_streak_is_warned_of_once_a_day() {
        let (db, now) = on_a_streak(90);
        let today = db.date_of(now);
        let at = |minute| streak_risk(&db, now, today, minute).unwrap();
        assert_eq!(at(19 * 60), None);
        assert_eq!(
            at(20 * 60).as_deref(),
            Some(
                "1:30 left today to keep your 1-day streak. Your weekly freeze will cover a miss."
            )
        );
        assert_eq!(at(20 * 60 + 1), None, "once");
        let tomorrow = streak_risk(&db, now + DAY, db.date_of(now + DAY), 1200).unwrap();
        assert!(
            tomorrow.is_some_and(|t| !t.contains("freeze")),
            "today was missed and took the week's freeze"
        );
    }

    #[test]
    fn a_warning_that_falls_in_quiet_hours_is_not_saved_up() {
        let (mut db, now) = on_a_streak(90);
        db.set_setting(notify::QUIET_KEY, "19:00-21:00", now)
            .unwrap();
        let today = db.date_of(now);
        assert_eq!(streak_risk(&db, now, today, 20 * 60).unwrap(), None);
        assert_eq!(streak_risk(&db, now, today, 21 * 60).unwrap(), None);
    }

    #[test]
    fn a_rest_day_and_a_lost_streak_are_not_at_risk() {
        let (db, now) = on_a_streak(0);
        let today = db.date_of(now);
        assert_eq!(streak_risk(&db, now, today, 20 * 60).unwrap(), None);
        // Nothing was sent, so the day is not spent.
        assert_eq!(read_setting(&db, RISK_KEY).unwrap(), None);
        let (db, now) = on_a_streak(90);
        let later = now + 9 * DAY;
        let day = db.date_of(later);
        assert_eq!(streak_risk(&db, later, day, 20 * 60).unwrap(), None);
    }

    #[test]
    fn the_record_crosses_as_the_contract_says() {
        let settings = Settings::from(|_| None);
        let record = Desktop {
            tray: true,
            autostart: Autostart {
                on: false,
                available: true,
                move_first: false,
            },
            hotkeys: Table::default().rows().clone(),
            widget_on: settings.widget_on,
            close_to_tray: settings.close_to_tray,
            notify: settings.notify,
            mac: true,
            titles_list: Some(crate::mac::TitlesList::Control),
        };
        let row = |action| serde_json::json!({ "action": action, "keys": "", "problem": null });
        assert_eq!(
            serde_json::to_value(record).unwrap(),
            serde_json::json!({
                "tray": true,
                "autostart": { "on": false, "available": true },
                "hotkeys": [row("toggle"), row("open"), row("widget"), row("link")],
                "widgetOn": false,
                "closeToTray": true,
                "notify": { "plant": true, "goal": true, "streak": true, "quiet": "22:00-08:00" },
                "mac": true,
                "titlesList": "control",
            })
        );
    }

    #[test]
    fn launch_at_login_needs_a_tilth_that_stays() {
        let record =
            |installed, stays| serde_json::to_value(autostart_with(installed, stays, || true));
        assert_eq!(
            record(true, true).unwrap(),
            serde_json::json!({ "on": true, "available": true })
        );
        assert_eq!(
            record(true, false).unwrap(),
            serde_json::json!({ "on": false, "available": false, "move": true })
        );
        // Turned off in a Mac's Login Items, it can still be asked for.
        assert_eq!(
            serde_json::to_value(autostart_with(true, true, || false)).unwrap(),
            serde_json::json!({ "on": false, "available": true })
        );
        // Moving a debug build would not help.
        assert_eq!(
            record(false, false).unwrap(),
            serde_json::json!({ "on": false, "available": false })
        );
    }

    #[test]
    fn the_program_a_login_entry_starts_is_read_back() {
        // As auto-launch 0.6 writes it.
        let entry = "<dict>\n  <key>Label</key>\n  <string>Tilth</string>\n  \
            <key>AssociatedBundleIdentifiers</key>\n  <array><string>com.tilth.app</string></array>\n  \
            <key>ProgramArguments</key>\n  \
            <array><string>/Users/a/R&amp;D &lt;1&gt;/Tilth.app/Contents/MacOS/tilth</string>\
            <string>--hidden</string></array>\n  <key>RunAtLoad</key>\n  <true/>\n  </dict>";
        assert_eq!(
            program_of(entry).as_deref(),
            Some("/Users/a/R&D <1>/Tilth.app/Contents/MacOS/tilth")
        );
        assert_eq!(program_of("<dict></dict>"), None);
        assert_eq!(program_of(""), None);
    }

    #[test]
    fn a_macs_window_is_kept_where_its_title_bar_can_be_held() {
        let area = |x, y, width, height| widget::Area {
            x,
            y,
            width,
            height,
        };
        let screen = |x, width| widget::Screen {
            full: area(x, 0.0, width, 900.0),
            work: area(x, 25.0, width, 805.0),
            scale: 1.0,
        };
        let screens = [screen(0.0, 1440.0), screen(1440.0, 1920.0)];
        let held = |x, y| within_reach(area(x, y, 1100.0, TITLE_BAR), &screens);
        for (x, y) in [
            (170.0, 25.0),
            (-900.0, 300.0),
            (1000.0, 60.0),
            (3260.0, 60.0),
        ] {
            assert!(held(x, y), "{x},{y}");
        }
        for (x, y) in [
            (-1050.0, 300.0),
            (3300.0, 60.0),
            (170.0, 0.0),
            (170.0, 820.0),
            (170.0, 2000.0),
        ] {
            assert!(!held(x, y), "{x},{y}");
        }
        assert!(
            within_reach(area(0.0, 0.0, 9.0, 9.0), &[]),
            "no screen to go by"
        );
    }

    /// A screen of a Mac in points, with its menu bar and Dock taken off.
    fn mac_screen(x: f64, width: f64, height: f64) -> widget::Screen {
        let area = |y, height| widget::Area {
            x,
            y,
            width,
            height,
        };
        widget::Screen {
            full: area(0.0, height),
            work: area(25.0, height - 95.0),
            scale: 1.0,
        }
    }

    /// The window-state file of a window at `[x, y, width, height]` pixels.
    fn saved_at(at: [i32; 4], maximized: bool, scale: Option<f64>) -> Vec<u8> {
        let [x, y, width, height] = at;
        let mut main = serde_json::json!({
            "width": width, "height": height, "x": x, "y": y, "prev_x": 0, "prev_y": 0,
            "maximized": maximized, "visible": true, "decorated": true, "fullscreen": false,
        });
        if let Some(scale) = scale {
            main["scale"] = scale.into();
        }
        serde_json::to_vec(&serde_json::json!({ "main": main })).unwrap()
    }

    #[test]
    fn a_macs_window_comes_back_by_the_scale_it_was_kept_with() {
        let laptop = mac_screen(0.0, 1440.0, 900.0);
        let beside = mac_screen(1440.0, 1920.0, 1080.0);
        let back = |at, scale, screens: &[widget::Screen]| {
            place_in_points(&saved_at(at, false, Some(scale)), 28.0, screens)
                .map(|a| [a.x, a.y, a.width, a.height])
        };
        let both = [laptop, beside];
        // On the plain screen beside a Retina laptop, where the window is made.
        assert_eq!(
            back([1600, 100, 1400, 900], 1.0, &both),
            Some([1600.0, 100.0, 1400.0, 900.0])
        );
        // Kept on the laptop, opened with its lid closed: the same points, not twice them.
        let alone = [mac_screen(0.0, 1920.0, 1080.0)];
        assert_eq!(
            back([340, 100, 2200, 1440], 2.0, &alone),
            Some([170.0, 50.0, 1100.0, 720.0])
        );
        // Partly off the side, where the user had it.
        assert_eq!(
            back([-400, 100, 1100, 700], 1.0, &both),
            Some([-400.0, 100.0, 1100.0, 700.0])
        );
        // Too big for the screen it is on now: cut to the free part, title bar and all.
        assert_eq!(
            back([100, 60, 1900, 1000], 1.0, &[laptop]),
            Some([0.0, 25.0, 1440.0, 777.0])
        );
        // Its screen is gone: in the middle of the first one.
        assert_eq!(
            back([3000, 100, 1100, 700], 1.0, &[laptop]),
            Some([170.0, 63.5, 1100.0, 700.0])
        );
        // Never under the smallest size, nor in a room that is smaller than that.
        assert_eq!(
            back([100, 100, 700, 450], 1.0, &both),
            Some([100.0, 100.0, 760.0, 520.0])
        );
        let tiny = [mac_screen(0.0, 640.0, 480.0)];
        assert_eq!(
            back([100, 100, 1100, 700], 1.0, &tiny),
            Some([0.0, 25.0, 760.0, 520.0])
        );
        assert_eq!(back([0, 40, 1100, 700], 1.0, &[]), None, "no screen");
    }

    #[test]
    fn a_place_that_says_too_little_is_left_to_the_plugin() {
        let screens = [mac_screen(0.0, 1440.0, 900.0)];
        let at = [100, 100, 1100, 700];
        let back = |file: &[u8]| place_in_points(file, 28.0, &screens);
        assert!(back(&saved_at(at, false, Some(1.0))).is_some());
        assert_eq!(
            back(&saved_at(at, false, None)),
            None,
            "from before the scale"
        );
        assert_eq!(
            back(&saved_at(at, true, Some(1.0))),
            back(&saved_at(at, false, Some(1.0))),
            "a Mac has no maximized windows"
        );
        assert_eq!(back(&saved_at(at, false, Some(0.0))), None);
        assert_eq!(back(&saved_at([0, 0, 0, 0], false, Some(1.0))), None);
        for broken in ["", "{}", r#"{"main":{"scale":1.0}}"#] {
            assert_eq!(back(broken.as_bytes()), None, "{broken}");
        }
    }

    #[test]
    fn the_smallest_size_is_the_windows_own() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let window = &conf["app"]["windows"][0];
        let own = (window["minWidth"].as_f64(), window["minHeight"].as_f64());
        assert_eq!(own, (Some(LEAST.0), Some(LEAST.1)));
    }

    #[test]
    fn reads_do_not_wake_the_tray() {
        for (command, may) in [
            ("get_garden", false),
            ("list_rules", false),
            ("plugin:event|listen", false),
            ("update_subject", true),
            ("start_session", true),
        ] {
            assert_eq!(may_change(command), may, "{command}");
        }
    }
}
