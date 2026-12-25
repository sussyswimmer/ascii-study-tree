//! The lock-in overlay's window (CLAUDE.md 2.7 "Lock-in", 3.5). The engine decides when it
//! shows and hides (`db::Event::Lockin`, only for a DISTRACT sample in a manual session, decision
//! 44); this file puts a window up or takes it down to match.
//!
//! It shows for a second reason too: in a session locked to a link, over an app that keeps the user
//! from it (`cover_for_link`, linklock.rs). The page says which.
//!
//! `OverlaySink` wraps the window's event sink: a lock-in event first goes to the overlay thread
//! (show or hide), then to every window as `tilth://lockin`, like any other event.
//!
//! Rules `[DEFAULT, 2026-12-21]`:
//! - **One window per appearance**, labelled `lockin-<n>` (capability `lockin`, `lockin-*`).
//!   It is created visible and unfocused, then destroyed when the appearance ends. A window
//!   that is hidden and shown again would take focus on Windows: tao shows a window without
//!   activating it only when it is created that way. A new label each time means a window still
//!   being torn down never blocks the next.
//! - **Never takes focus when it shows**: `focused(false)`. It stays focusable, so a click or
//!   Tab reaches its buttons. It never shows over an allowlisted app: a STUDY sample closes the
//!   appearance (`ignored`), and the window goes with it.
//! - **Where**: borderless, always on top, out of the taskbar, covering the work area of the
//!   monitor the foreground window was last seen on (from the tracker), else the one under the
//!   cursor, else the primary monitor. On a Mac, over a full-screen window it covers all of
//!   that: the menu bar and the Dock are out of sight there, and the app would show in their place.
//! - **While it shows** it is looked at once a second. It follows the blocked app to another monitor
//!   or, on a Mac, to full screen, once the tracker has seen that. One that could not be opened, or
//!   that something closed, is opened again.
//! - **On a Mac** it is built hidden, put up too faint to see (`appkit::show_faint`), and brought
//!   into sight when its page says that its words are drawn (`lockin_drawn`), so it never stands
//!   black first. A page that does not say so is brought into sight at the third look. It stands
//!   over a full-screen app too, without bringing Tilth to the front. It cannot be focused at all
//!   there; a click still reaches its buttons, the first one too.
//! - **The page** (`overlay.html`, `src/overlay.ts`) asks `lockin_state` on load, since the show
//!   event goes out before it listens, then follows `tilth://lockin`. It answers with
//!   `lockin_respond`.
//! - Windows are built and destroyed on the overlay's own thread, never in a command handler
//!   (building a window on the main thread from a synchronous command deadlocks on Windows).

use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::Duration;

use tauri::window::Color;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
#[cfg(target_os = "macos")]
use tauri::{LogicalPosition, LogicalSize};
#[cfg(not(target_os = "macos"))]
use tauri::{PhysicalPosition, PhysicalSize};

use crate::commands::EventSink;
use crate::db::Event;
use crate::tracker::Rect;
#[cfg(any(target_os = "macos", test))]
use crate::widget::Screen;

/// The page the overlay loads (a second Vite entry).
pub const PAGE: &str = "overlay.html";
/// Labels start with this; the capability `lockin` covers `lockin-*`.
pub const LABEL_PREFIX: &str = "lockin-";

/// The foreground window's place, as the tracker last saw it. Never a title.
static FOREGROUND: Mutex<Option<Rect>> = Mutex::new(None);

/// The tracker notes where the foreground window is, for the overlay's monitor.
pub fn note_foreground(rect: Rect) {
    *FOREGROUND.lock().unwrap_or_else(|e| e.into_inner()) = Some(rect);
}

fn foreground() -> Option<Rect> {
    *FOREGROUND.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether the overlay is wanted, for a blocked app or for a link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Order {
    Rule(bool),
    Link(bool),
}

/// The way to the overlay thread, once it runs.
static ORDERS: Mutex<Option<Sender<Order>>> = Mutex::new(None);

fn order(order: Order) {
    if let Some(orders) = &*ORDERS.lock().unwrap_or_else(|e| e.into_inner()) {
        let _ = orders.send(order);
    }
}

/// Puts the overlay up over an app that keeps the user from their link, or takes it down.
pub fn cover_for_link(on: bool) {
    order(Order::Link(on));
}

/// Whether the overlay is what the user is in: a click brings it to the front, except on a Mac.
pub fn in_front(app: &AppHandle) -> bool {
    app.webview_windows().iter().any(|(label, window)| {
        label.starts_with(LABEL_PREFIX) && crate::desktop::is_foreground(window)
    })
}

/// The sink for the app: lock-in events show or hide the overlay, then every event goes on to
/// `inner` (the windows).
pub struct OverlaySink {
    inner: Box<dyn EventSink>,
}

impl OverlaySink {
    /// Starts the overlay thread.
    pub fn new(app: AppHandle, inner: Box<dyn EventSink>) -> OverlaySink {
        let (orders, rx) = mpsc::channel();
        std::thread::spawn(move || run(app, rx));
        *ORDERS.lock().unwrap_or_else(|e| e.into_inner()) = Some(orders);
        OverlaySink { inner }
    }
}

impl EventSink for OverlaySink {
    fn emit(&self, event: &Event) {
        if let Event::Lockin(lockin) = event {
            order(Order::Rule(lockin.show));
        }
        self.inner.emit(event);
    }
}

/// How often the overlay is looked at while it shows.
const LOOK_EVERY: Duration = Duration::from_secs(1);

/// The look at which the overlay is brought into sight on a Mac whatever its page has said.
#[cfg(target_os = "macos")]
const SIGHT_LOOK: u32 = 3;

/// The overlay's page has its words on the screen. Elsewhere the window shows from the start.
pub fn drawn(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    if window.label().starts_with(LABEL_PREFIX) {
        crate::appkit::reveal(window);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// The overlay thread: keeps a window up while it is wanted, over the app in front meanwhile.
fn run(app: AppHandle, orders: Receiver<Order>) {
    let (mut for_rule, mut for_link) = (false, false);
    let mut wanted = false;
    let mut label = String::new();
    let mut made: u64 = 0;
    let mut told = false;
    // Where it was put last. The first look fits it whatever it finds, because the tracker may have
    // seen the app halfway to full screen.
    let mut over = None;
    #[cfg(target_os = "macos")]
    let mut looks = 0;
    loop {
        let order = if wanted {
            orders.recv_timeout(LOOK_EVERY)
        } else {
            orders.recv().map_err(|_| RecvTimeoutError::Disconnected)
        };
        match order {
            Ok(Order::Rule(on)) => (for_rule, told) = (on, false),
            Ok(Order::Link(on)) => (for_link, told) = (on, false),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        wanted = for_rule || for_link;
        match app.get_webview_window(&label) {
            Some(window) if !wanted => {
                if let Err(e) = window.destroy() {
                    eprintln!("tilth: the lock-in overlay could not close: {e}");
                }
                // A new label for the next, whether this one is gone by then or not.
                label.clear();
            }
            // Another blocked app while one shows: the page follows the event.
            Some(window) => {
                #[cfg(target_os = "macos")]
                {
                    looks += 1;
                    if looks == SIGHT_LOOK {
                        crate::appkit::reveal(&window);
                    }
                }
                let now = area(&app);
                if now == over {
                    continue;
                }
                over = now;
                if let Some(area) = now
                    && let Err(e) = fit(&window, area)
                {
                    eprintln!("tilth: the lock-in overlay could not follow the app: {e}");
                }
            }
            None if wanted => {
                made += 1;
                label = format!("{LABEL_PREFIX}{made}");
                over = None;
                #[cfg(target_os = "macos")]
                {
                    looks = 0;
                }
                if let Err(e) = build(&app, &label)
                    && !std::mem::replace(&mut told, true)
                {
                    eprintln!("tilth: the lock-in overlay could not open: {e}");
                }
            }
            None => {}
        }
    }
}

/// What to cover on a Mac, in points, as the tracker gives the window in front there: the work area
/// of the screen its middle is on, and as much more as a full-screen window shows. With no window,
/// the screen under the pointer, else the first.
#[cfg(any(target_os = "macos", test))]
fn cover(front: Option<Rect>, pointer: Option<(f64, f64)>, screens: &[Screen]) -> Option<Rect> {
    let middle = front.map(|r| (r.x + r.width / 2.0, r.y + r.height / 2.0));
    let screen = middle
        .or(pointer)
        .and_then(|(x, y)| {
            screens.iter().find(|s| {
                let f = s.full;
                x >= f.x && y >= f.y && x < f.x + f.width && y < f.y + f.height
            })
        })
        .or(screens.first())?;
    let (full, work) = (screen.full, screen.work);
    let below = |r: Rect| r.y + r.height;
    // A window as wide as the screen and down to its foot: the Dock is out of the way. In full
    // screen it goes up past the menu bar's place too, or to the notch where there is one.
    let Some(front) = front.filter(|r| {
        r.x <= full.x && r.x + r.width >= full.x + full.width && below(*r) >= below(full)
    }) else {
        return Some(work);
    };
    let top = front.y.max(full.y).min(work.y);
    Some(Rect {
        x: full.x,
        y: top,
        width: full.width,
        height: below(full) - top,
    })
}

#[cfg(target_os = "macos")]
fn area(app: &AppHandle) -> Option<Rect> {
    let screens = crate::widget::screens(app);
    // Tauri gives the pointer by the primary screen's scale, whichever screen it is on.
    let pointer = app.cursor_position().ok().and_then(|p| {
        let scale = app.primary_monitor().ok()??.scale_factor();
        let p = p.to_logical::<f64>(scale);
        Some((p.x, p.y))
    });
    cover(foreground(), pointer, &screens)
}

#[cfg(target_os = "macos")]
fn fit(window: &WebviewWindow, a: Rect) -> tauri::Result<()> {
    window.set_size(LogicalSize::new(a.width, a.height))?;
    window.set_position(LogicalPosition::new(a.x, a.y))
}

/// Exact in pixels, whatever scale the window was built at (two monitors at different scales).
/// Moving never activates the window; resizing is done only when needed, since on Windows it
/// rewrites the window's flags.
#[cfg(not(target_os = "macos"))]
fn fit(
    window: &WebviewWindow,
    (pos, size, _): (PhysicalPosition<i32>, PhysicalSize<u32>, f64),
) -> tauri::Result<()> {
    window.set_position(pos)?;
    if window.inner_size()? != size {
        window.set_size(size)?;
    }
    Ok(())
}

/// The work area to cover, in physical pixels, and its scale.
#[cfg(not(target_os = "macos"))]
fn area(app: &AppHandle) -> Option<(PhysicalPosition<i32>, PhysicalSize<u32>, f64)> {
    let monitors = app.available_monitors().ok()?;
    let point = foreground()
        .map(|r| (r.x + r.width / 2.0, r.y + r.height / 2.0))
        .or_else(|| app.cursor_position().ok().map(|p| (p.x, p.y)));
    let inside = |m: &&tauri::Monitor| {
        point.is_some_and(|(x, y)| {
            let p = m.position();
            let s = m.size();
            x >= f64::from(p.x)
                && y >= f64::from(p.y)
                && x < f64::from(p.x) + f64::from(s.width)
                && y < f64::from(p.y) + f64::from(s.height)
        })
    };
    let monitor = monitors
        .iter()
        .find(inside)
        .cloned()
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| monitors.first().cloned())?;
    let work = monitor.work_area();
    Some((work.position, work.size, monitor.scale_factor()))
}

fn builder<'a>(app: &'a AppHandle, label: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(PAGE.into()))
        .title("Tilth")
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .background_color(Color(0, 0, 0, 255))
        // Shown at creation and never focused by it: the only way tao shows a window
        // without activating it on Windows.
        .focused(false)
        .focusable(!cfg!(target_os = "macos"))
        .accept_first_mouse(true)
        .visible(!cfg!(target_os = "macos"))
}

#[cfg(target_os = "macos")]
fn build(app: &AppHandle, label: &str) -> tauri::Result<()> {
    let builder = builder(app, label);
    let builder = match area(app) {
        Some(a) => builder.position(a.x, a.y).inner_size(a.width, a.height),
        None => builder.center(),
    };
    crate::appkit::show_faint(&builder.build()?);
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn build(app: &AppHandle, label: &str) -> tauri::Result<()> {
    let mut builder = builder(app, label);
    let area = area(app);
    if let Some((pos, size, scale)) = area {
        let scale = if scale > 0.0 { scale } else { 1.0 };
        builder = builder
            .position(f64::from(pos.x) / scale, f64::from(pos.y) / scale)
            .inner_size(
                f64::from(size.width) / scale,
                f64::from(size.height) / scale,
            );
    } else {
        // Maximizing would activate it on Windows.
        builder = builder.center();
    }
    let window = builder.build()?;
    match area {
        Some(area) => fit(&window, area),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn a_mac_covers_the_screen_the_app_is_on() {
        // In points: a laptop's screen with a menu bar 38 high and a Dock 70, and a second screen
        // above it and to the right.
        let laptop = Screen {
            full: rect(0.0, 0.0, 1512.0, 982.0),
            work: rect(0.0, 38.0, 1512.0, 874.0),
            scale: 1.0,
        };
        let second = Screen {
            full: rect(1512.0, -400.0, 1920.0, 1080.0),
            work: rect(1512.0, -375.0, 1920.0, 1055.0),
            scale: 1.0,
        };
        let screens = [laptop, second];
        let over = |front| cover(front, None, &screens).unwrap();
        assert_eq!(over(Some(rect(100.0, 60.0, 900.0, 700.0))), laptop.work);
        assert_eq!(over(Some(rect(1400.0, 0.0, 900.0, 600.0))), second.work);
        // Zoomed, it still leaves the menu bar; in full screen it does not.
        assert_eq!(over(Some(laptop.work)), laptop.work);
        assert_eq!(over(Some(laptop.full)), laptop.full);
        assert_eq!(over(Some(second.full)), second.full);
        // Below a notch, and one that only reaches under the Dock.
        let notched = rect(0.0, 38.0, 1512.0, 944.0);
        assert_eq!(over(Some(notched)), notched);
        assert_eq!(over(Some(rect(300.0, 60.0, 900.0, 960.0))), laptop.work);
        // No window seen yet: under the pointer, else the first screen, and none without screens.
        let pointer = Some((2000.0, 10.0));
        assert_eq!(cover(None, pointer, &screens), Some(second.work));
        assert_eq!(over(None), laptop.work);
        assert_eq!(over(Some(rect(9000.0, 0.0, 10.0, 10.0))), laptop.work);
        assert_eq!(cover(None, pointer, &[]), None);
    }
}
