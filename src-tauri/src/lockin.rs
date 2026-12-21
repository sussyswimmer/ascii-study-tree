//! The lock-in overlay's window (CLAUDE.md 2.7 "Lock-in", 3.5). The engine decides when it
//! shows and hides (`db::Event::Lockin`, only for a DISTRACT sample in a manual session, decision
//! 44); this file puts a window up or takes it down to match.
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
//!   cursor, else the primary monitor.
//! - **The page** (`overlay.html`, `src/overlay.ts`) asks `lockin_state` on load, since the show
//!   event goes out before it listens, then follows `tilth://lockin`. It answers with
//!   `lockin_respond`.
//! - Windows are built and destroyed on the overlay's own thread, never in a command handler
//!   (building a window on the main thread from a synchronous command deadlocks on Windows).

use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, Sender};

use tauri::window::Color;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

use crate::commands::EventSink;
use crate::db::Event;
use crate::tracker::Rect;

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Order {
    Show,
    Hide,
}

/// The sink for the app: lock-in events show or hide the overlay, then every event goes on to
/// `inner` (the windows).
pub struct OverlaySink {
    inner: Box<dyn EventSink>,
    orders: Mutex<Sender<Order>>,
}

impl OverlaySink {
    /// Starts the overlay thread.
    pub fn new(app: AppHandle, inner: Box<dyn EventSink>) -> OverlaySink {
        let (orders, rx) = mpsc::channel();
        std::thread::spawn(move || run(app, rx));
        OverlaySink {
            inner,
            orders: Mutex::new(orders),
        }
    }
}

impl EventSink for OverlaySink {
    fn emit(&self, event: &Event) {
        if let Event::Lockin(lockin) = event {
            let order = if lockin.show {
                Order::Show
            } else {
                Order::Hide
            };
            let _ = self
                .orders
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .send(order);
        }
        self.inner.emit(event);
    }
}

/// The overlay thread: builds and destroys windows in the order the engine asked.
fn run(app: AppHandle, orders: Receiver<Order>) {
    let mut shown: Option<String> = None;
    let mut made: u64 = 0;
    while let Ok(order) = orders.recv() {
        match order {
            Order::Show => {
                // Another blocked app while one shows: the page follows the event.
                if shown
                    .as_deref()
                    .is_some_and(|l| app.get_webview_window(l).is_some())
                {
                    continue;
                }
                made += 1;
                let label = format!("{LABEL_PREFIX}{made}");
                match build(&app, &label) {
                    Ok(()) => shown = Some(label),
                    Err(e) => {
                        eprintln!("tilth: the lock-in overlay could not open: {e}");
                        shown = None;
                    }
                }
            }
            Order::Hide => {
                if let Some(window) = shown.take().and_then(|l| app.get_webview_window(&l))
                    && let Err(e) = window.destroy()
                {
                    eprintln!("tilth: the lock-in overlay could not close: {e}");
                }
            }
        }
    }
}

/// The work area to cover, in physical pixels, and its scale.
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

fn build(app: &AppHandle, label: &str) -> tauri::Result<()> {
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(PAGE.into()))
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
        .focusable(true)
        .visible(true);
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
    // Exact in pixels, whatever scale the builder's logical units were read at (two monitors at
    // different scales). Moving never activates the window; resizing is done only when needed,
    // since on Windows it rewrites the window's flags.
    if let Some((pos, size, _)) = area {
        window.set_position(pos)?;
        if window.inner_size()? != size {
            window.set_size(size)?;
        }
    }
    Ok(())
}
