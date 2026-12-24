//! The mini widget's window (CLAUDE.md 2.8 "Widget"): 240 x 200 CSS px, borderless, always on
//! top, out of the taskbar, showing `widget.html`. `desktop.rs` keeps the setting `widget.on`;
//! this file puts the window up or takes it down to match, and keeps its place.
//!
//! - **Never takes focus when it shows**: like the lock-in overlay (`lockin.rs`), the window is
//!   created visible and unfocused, and destroyed rather than hidden, since showing a hidden
//!   window takes focus on Windows.
//! - Windows are built and destroyed on the widget's own thread, never in a command or on the
//!   main thread. The main thread never waits for this one.
//! - **On a Mac** the window is built hidden and shown by `appkit::show_floating`, so that it
//!   stands over a full-screen app and never brings Tilth to the front. It cannot be focused at all
//!   there: a click still reaches its buttons, the first one too, and the keys stay where they were.
//! - **Its place** is in `widget.json` in the app data folder, in physical pixels (in points on a
//!   Mac, `in_points`), written half a second after the last move. It is not in the database, so
//!   an import leaves it alone. A place that is off every screen is not used: the widget goes to
//!   the lower right corner of the primary screen's work area.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
#[cfg(not(target_os = "macos"))]
use tauri::PhysicalPosition;
use tauri::window::Color;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// The page the widget loads (a third Vite entry).
pub const PAGE: &str = "widget.html";
pub const LABEL: &str = "widget";
const FILE: &str = "widget.json";

const WIDTH: f64 = 240.0;
const HEIGHT: f64 = 200.0;
/// From the corner of the work area, in CSS px.
const MARGIN: f64 = 16.0;
/// A kept place is used when at least this much of the widget is on one screen, across and
/// down, in CSS px: enough to see it and drag it back.
const GRIP: f64 = 48.0;

/// The widget's top left corner, in physical pixels, or in points on a Mac.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub x: i32,
    pub y: i32,
}

/// A stretch of the desktop.
pub type Area = crate::tracker::Rect;

/// A screen, in physical pixels, or in points on a Mac.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Screen {
    pub full: Area,
    /// Without the taskbar, or the menu bar and the Dock.
    pub work: Area,
    /// Its units to one CSS px.
    pub scale: f64,
}

/// A Mac lays its screens out in points and gives no place in pixels. Tauri gives each screen's
/// place and size as that times the screen's own scale, so two screens of different scales overlap
/// or stand apart, and a window's place is by the scale of the screen it is on. In points they all
/// fit together again, and a CSS px is one point.
#[cfg(any(target_os = "macos", test))]
fn in_points(screen: Screen) -> Screen {
    let points = |a: Area| Area {
        x: a.x / screen.scale,
        y: a.y / screen.scale,
        width: a.width / screen.scale,
        height: a.height / screen.scale,
    };
    Screen {
        full: points(screen.full),
        work: points(screen.work),
        scale: 1.0,
    }
}

/// Where the widget goes: its kept place if enough of it would be on a screen, else the lower
/// right corner of the first screen given. None with no screens.
fn place(kept: Option<Place>, screens: &[Screen]) -> Option<Place> {
    let on = |p: &Place, s: &Screen| {
        let overlap = |at: i32, len: f64, from: f64, size: f64| {
            let at = f64::from(at);
            (at + len * s.scale).min(from + size) - at.max(from) >= GRIP * s.scale
        };
        overlap(p.x, WIDTH, s.full.x, s.full.width) && overlap(p.y, HEIGHT, s.full.y, s.full.height)
    };
    if let Some(kept) = kept.filter(|p| screens.iter().any(|s| on(p, s))) {
        return Some(kept);
    }
    screens.first().map(|s| Place {
        x: (s.work.x + s.work.width - (WIDTH + MARGIN) * s.scale).round() as i32,
        y: (s.work.y + s.work.height - (HEIGHT + MARGIN) * s.scale).round() as i32,
    })
}

fn load(file: &Path) -> Option<Place> {
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
}

fn store(file: &Path, place: Place) {
    let saved = serde_json::to_vec(&place)
        .map_err(std::io::Error::from)
        .and_then(|bytes| std::fs::write(file, bytes));
    if let Err(e) = saved {
        eprintln!("tilth: the widget's place was not kept: {e}");
    }
}

#[derive(Debug, Clone, Copy)]
enum Order {
    Show,
    Hide,
    Moved(Place),
}

/// The widget thread, as the app drives it.
pub struct Widget {
    orders: Mutex<Sender<Order>>,
}

impl Widget {
    /// Starts the thread. `failed` runs on it when the window cannot be opened.
    pub fn new(app: AppHandle, dir: PathBuf, failed: fn(&AppHandle)) -> Widget {
        let (orders, rx) = mpsc::channel();
        std::thread::spawn(move || run(&RealPane { app, failed }, &dir.join(FILE), &rx));
        Widget {
            orders: Mutex::new(orders),
        }
    }

    pub fn show(&self, on: bool) {
        self.send(if on { Order::Show } else { Order::Hide });
    }

    /// The window moved, by the user or by this file.
    pub fn moved(&self, to: Place) {
        self.send(Order::Moved(to));
    }

    fn send(&self, order: Order) {
        let _ = self
            .orders
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .send(order);
    }
}

/// The window itself, so the tests can fake it.
trait Pane {
    fn exists(&self) -> bool;
    /// Opens it and says where it was put.
    fn open(&self, kept: Option<Place>) -> Result<Option<Place>, String>;
    /// Asks for it to go. It may still exist for a moment after.
    fn close(&self);
    /// It could not be opened.
    fn failed(&self);
}

struct RealPane {
    app: AppHandle,
    failed: fn(&AppHandle),
}

impl Pane for RealPane {
    fn exists(&self) -> bool {
        self.app.get_webview_window(LABEL).is_some()
    }

    fn open(&self, kept: Option<Place>) -> Result<Option<Place>, String> {
        build(&self.app, kept).map_err(|e| e.to_string())
    }

    fn close(&self) {
        if let Some(window) = self.app.get_webview_window(LABEL)
            && let Err(e) = window.destroy()
        {
            eprintln!("tilth: the widget could not close: {e}");
        }
    }

    fn failed(&self) {
        (self.failed)(&self.app);
    }
}

/// How long a closed window may take to go before the next order is looked at anyway.
const GONE_WITHIN: Duration = Duration::from_secs(2);

/// Closes the window and waits until it is gone: the main thread destroys it in its own time,
/// and until then a Show right behind would find it there and do nothing. Only this thread
/// waits.
fn close(pane: &impl Pane) {
    pane.close();
    let until = Instant::now() + GONE_WITHIN;
    while pane.exists() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn run(pane: &impl Pane, file: &Path, orders: &Receiver<Order>) {
    // Where this file put it, until the user has moved it from there. The moves of opening end
    // at this place and are not kept, so a widget that was never dragged keeps to the corner
    // when the screen changes.
    let mut put: Option<Place> = None;
    let mut unsaved: Option<Place> = None;
    loop {
        let order = if unsaved.is_some() {
            orders.recv_timeout(Duration::from_millis(500))
        } else {
            orders.recv().map_err(|_| RecvTimeoutError::Disconnected)
        };
        match order {
            Ok(Order::Moved(to)) => {
                unsaved = (put != Some(to)).then_some(to);
            }
            Ok(Order::Show) if !pane.exists() => {
                save(file, &mut unsaved);
                match pane.open(load(file)) {
                    Ok(at) => put = at,
                    Err(e) => {
                        eprintln!("tilth: the widget could not open: {e}");
                        pane.failed();
                    }
                }
            }
            Ok(Order::Show) => {}
            Ok(Order::Hide) => {
                save(file, &mut unsaved);
                close(pane);
            }
            Err(RecvTimeoutError::Timeout) => {
                save(file, &mut unsaved);
                put = None;
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

fn save(file: &Path, unsaved: &mut Option<Place>) {
    if let Some(place) = unsaved.take() {
        store(file, place);
    }
}

/// Where the moved window is: what the event says, in pixels.
#[cfg(not(target_os = "macos"))]
pub fn place_of(_window: &tauri::Window, to: PhysicalPosition<i32>) -> Option<Place> {
    Some(Place { x: to.x, y: to.y })
}

/// Where the moved window is, in points. The event has it by a scale the window may have left by
/// now, so the window is asked for both at once.
#[cfg(target_os = "macos")]
pub fn place_of(window: &tauri::Window, _to: tauri::PhysicalPosition<i32>) -> Option<Place> {
    let at = window
        .outer_position()
        .ok()?
        .to_logical::<f64>(window.scale_factor().ok()?);
    Some(Place {
        x: at.x.round() as i32,
        y: at.y.round() as i32,
    })
}

/// The screens, the primary one first.
pub fn screens(app: &AppHandle) -> Vec<Screen> {
    let screens = screens_as_given(app);
    #[cfg(target_os = "macos")]
    let screens = screens.into_iter().map(in_points).collect();
    screens
}

fn screens_as_given(app: &AppHandle) -> Vec<Screen> {
    let primary = app.primary_monitor().ok().flatten();
    let mut monitors = app.available_monitors().unwrap_or_default();
    if let Some(primary) = &primary {
        monitors.sort_by_key(|m| m.position() != primary.position());
    }
    monitors
        .iter()
        .map(|m| {
            let work = m.work_area();
            Screen {
                full: Area {
                    x: f64::from(m.position().x),
                    y: f64::from(m.position().y),
                    width: f64::from(m.size().width),
                    height: f64::from(m.size().height),
                },
                work: Area {
                    x: f64::from(work.position.x),
                    y: f64::from(work.position.y),
                    width: f64::from(work.size.width),
                    height: f64::from(work.size.height),
                },
                scale: if m.scale_factor() > 0.0 {
                    m.scale_factor()
                } else {
                    1.0
                },
            }
        })
        .collect()
}

/// Opens the window and says where it was put.
fn build(app: &AppHandle, kept: Option<Place>) -> tauri::Result<Option<Place>> {
    let screens = screens(app);
    let at = place(kept, &screens);
    let mut builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App(PAGE.into()))
        .title("Tilth widget")
        .inner_size(WIDTH, HEIGHT)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .background_color(Color(0, 0, 0, 255))
        // Shown at creation and never focused by it: the only way tao shows a window
        // without activating it on Windows.
        .focused(false)
        .focusable(!cfg!(target_os = "macos"))
        .accept_first_mouse(true)
        .visible(!cfg!(target_os = "macos"));
    if let Some(at) = at {
        // Close enough for the first frame; the exact pixels are set below.
        let scale = screens.first().map_or(1.0, |s| s.scale);
        builder = builder.position(f64::from(at.x) / scale, f64::from(at.y) / scale);
    }
    let window = builder.build()?;
    // The builder's points are exact on a Mac.
    #[cfg(target_os = "macos")]
    crate::appkit::show_floating(&window, false);
    #[cfg(not(target_os = "macos"))]
    if let Some(at) = at {
        window.set_position(PhysicalPosition::new(at.x, at.y))?;
    }
    Ok(at)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn screen(x: f64, y: f64, width: f64, height: f64, scale: f64) -> Screen {
        let full = Area {
            x,
            y,
            width,
            height,
        };
        Screen {
            full,
            // A taskbar 40 px high at the bottom.
            work: Area {
                height: height - 40.0 * scale,
                ..full
            },
            scale,
        }
    }

    #[test]
    fn a_new_widget_sits_in_the_lower_right_corner() {
        let one = screen(0.0, 0.0, 1920.0, 1080.0, 1.0);
        assert_eq!(place(None, &[one]), Some(Place { x: 1664, y: 824 }));
        // At 150% it is half as big again, and so is its margin.
        let dense = screen(0.0, 0.0, 1920.0, 1080.0, 1.5);
        assert_eq!(place(None, &[dense]), Some(Place { x: 1536, y: 696 }));
        assert_eq!(place(None, &[]), None);
    }

    #[test]
    fn a_kept_place_is_used_while_it_is_on_a_screen() {
        let main = screen(0.0, 0.0, 1920.0, 1080.0, 1.0);
        let left = screen(-1280.0, 0.0, 1280.0, 1024.0, 1.0);
        let corner = place(None, &[main]);
        let kept = |x, y, screens: &[Screen]| place(Some(Place { x, y }), screens);
        for (x, y) in [(10, 10), (-100, 500), (1872, 1032), (0, 0)] {
            assert_eq!(kept(x, y, &[main]), Some(Place { x, y }), "{x},{y}");
        }
        // Off the screen, or only a sliver of it on.
        for (x, y) in [
            (-1000, 300),
            (1873, 500),
            (500, 1033),
            (-200, 500),
            (1, -190),
        ] {
            assert_eq!(kept(x, y, &[main]), corner, "{x},{y}");
        }
        // The second screen is there, then unplugged.
        let there = Some(Place { x: -1000, y: 300 });
        assert_eq!(kept(-1000, 300, &[main, left]), there);
        assert_eq!(kept(-1000, 300, &[main]), corner);
    }

    #[test]
    fn a_macs_screens_fit_together_in_points() {
        // A Retina screen of 1440 x 900 points, and a plain one of 1920 x 1080 to its right, as
        // Tauri gives them: each by its own scale.
        let retina = in_points(screen(0.0, 0.0, 2880.0, 1800.0, 2.0));
        let plain = in_points(screen(1440.0, 0.0, 1920.0, 1080.0, 1.0));
        assert_eq!(retina.full, screen(0.0, 0.0, 1440.0, 900.0, 1.0).full);
        assert_eq!((retina.work.height, retina.scale), (860.0, 1.0));
        assert_eq!(plain, screen(1440.0, 0.0, 1920.0, 1080.0, 1.0));
        // The corner, 16 points in, and places on both screens.
        let screens = [retina, plain];
        assert_eq!(place(None, &screens), Some(Place { x: 1184, y: 644 }));
        for (x, y) in [(100, 100), (1430, 500), (1500, 40), (3300, 1000)] {
            let kept = Some(Place { x, y });
            assert_eq!(place(kept, &screens), kept, "{x},{y}");
        }
        // The second screen is gone.
        let kept = Some(Place { x: 1500, y: 40 });
        assert_eq!(
            place(kept, &[retina]),
            Some(Place { x: 1184, y: 644 }),
            "off every screen"
        );
    }

    /// A window that goes a moment after it is closed, as the main thread's does.
    #[derive(Default)]
    struct Slow {
        up: Cell<bool>,
        gone_at: Cell<Option<Instant>>,
        opened: Cell<u32>,
    }

    impl Pane for Slow {
        fn exists(&self) -> bool {
            if self.gone_at.get().is_some_and(|at| Instant::now() >= at) {
                self.gone_at.set(None);
                self.up.set(false);
            }
            self.up.get()
        }

        fn open(&self, _: Option<Place>) -> Result<Option<Place>, String> {
            assert!(!self.exists(), "one at a time");
            self.up.set(true);
            self.opened.set(self.opened.get() + 1);
            Ok(None)
        }

        fn close(&self) {
            if self.exists() {
                self.gone_at
                    .set(Some(Instant::now() + Duration::from_millis(40)));
            }
        }

        fn failed(&self) {
            panic!("it opens");
        }
    }

    #[test]
    fn off_and_on_at_once_leaves_it_on() {
        let after = |orders: &[Order]| {
            let (send, orders_in) = mpsc::channel();
            for order in orders {
                send.send(*order).unwrap();
            }
            drop(send);
            let pane = Slow::default();
            run(&pane, Path::new("not-used.json"), &orders_in);
            std::thread::sleep(Duration::from_millis(50));
            (pane.exists(), pane.opened.get())
        };
        use Order::{Hide, Show};
        assert_eq!(after(&[Show, Hide, Show]), (true, 2));
        assert_eq!(after(&[Show, Hide, Show, Hide]), (false, 2));
        assert_eq!(after(&[Show, Show]), (true, 1));
        assert_eq!(after(&[Hide]), (false, 0));
    }

    #[test]
    fn its_place_is_kept_in_a_file() {
        let dir = std::env::temp_dir().join(format!("tilth-widget-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(FILE);
        assert_eq!(load(&file), None);
        let at = Place { x: -40, y: 700 };
        store(&file, at);
        assert_eq!(load(&file), Some(at));
        std::fs::write(&file, b"{\"x\":1").unwrap();
        assert_eq!(load(&file), None, "a broken file is no place");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
