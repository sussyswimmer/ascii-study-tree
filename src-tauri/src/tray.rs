//! The tray icon (CLAUDE.md 2.8 "Tray"): what its tooltip and menu say (`view`, pure), and the
//! icon itself. It is made and changed on the main thread only.
//!
//! The menu is made once and its texts change in place. Its handlers never touch the menu: the
//! desktop worker sends the new view afterwards.

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Wry};

use crate::hotkeys::Action;

const ID: &str = "tilth";
const TOGGLE: &str = "toggle";
const OPEN: &str = "open";
const WIDGET: &str = "widget";
const QUIT: &str = "quit";

#[cfg(not(target_os = "macos"))]
const IDLE_ICON: Image<'_> = tauri::include_image!("icons/tray.png");
#[cfg(not(target_os = "macos"))]
const RUNNING_ICON: Image<'_> = tauri::include_image!("icons/tray-running.png");
// Black on clear: macOS takes the shape alone and tints it to suit the menu bar (a template image).
#[cfg(target_os = "macos")]
const IDLE_ICON: Image<'_> = tauri::include_image!("icons/tray-mac.png");
#[cfg(target_os = "macos")]
const RUNNING_ICON: Image<'_> = tauri::include_image!("icons/tray-mac-running.png");

/// What the garden is doing, as the tray and Start from outside the page need it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Glance {
    pub open: Option<Open>,
    /// The subject of the last manual session whose subject is still live: its id and name.
    pub last: Option<(String, String)>,
    pub today_s: i64,
    pub goal_s: i64,
    pub widget_on: bool,
}

/// The open session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Open {
    /// None for an auto session no rule has sorted ("Unsorted").
    pub subject: Option<String>,
    pub manual: bool,
    pub focused_s: i64,
}

/// What Start/Stop does from the tray, a hotkey or the widget.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Toggle {
    Stop,
    Start(String),
    /// Nothing to start: open the garden on the composer.
    Compose,
}

/// An auto session does not stop Start: starting closes it (2.7).
pub fn toggle(glance: &Glance) -> Toggle {
    match (&glance.open, &glance.last) {
        (Some(open), _) if open.manual => Toggle::Stop,
        (_, Some((id, _))) => Toggle::Start(id.clone()),
        _ => Toggle::Compose,
    }
}

/// What the tray shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct View {
    /// The tooltip, and the menu's first line.
    line: String,
    /// The Start or Stop entry.
    toggle: String,
    /// A manual session runs, so the icon carries its mark.
    running: bool,
    widget_on: bool,
}

/// "0:42": hours and whole minutes.
fn hm(seconds: i64) -> String {
    let minutes = seconds.max(0) / 60;
    format!("{}:{:02}", minutes / 60, minutes % 60)
}

/// None is a garden that could not be read.
pub fn view(glance: Option<&Glance>) -> View {
    let Some(glance) = glance else {
        return View {
            line: "Tilth: the garden is not open".to_string(),
            toggle: "Start focus".to_string(),
            running: false,
            widget_on: false,
        };
    };
    let line = match &glance.open {
        Some(open) => format!(
            "Tilth: {} {}",
            open.subject.as_deref().unwrap_or("Unsorted"),
            hm(open.focused_s)
        ),
        // A rest day has no goal to be part of.
        None if glance.goal_s <= 0 => format!("Tilth: {} today", hm(glance.today_s)),
        None => format!(
            "Tilth: {} of {} today",
            hm(glance.today_s),
            hm(glance.goal_s)
        ),
    };
    let running = toggle(glance) == Toggle::Stop;
    let toggle = match &glance.last {
        _ if running => "Stop".to_string(),
        Some((_, name)) => format!("Start {name}"),
        None => "Start focus".to_string(),
    };
    View {
        line,
        toggle,
        running,
        widget_on: glance.widget_on,
    }
}

/// A menu's text: "&" marks the next letter as the access key, so one in a name is doubled.
fn menu_text(text: &str) -> String {
    text.replace('&', "&&")
}

/// What the menu and the icon ask for.
pub struct Handlers {
    pub act: fn(&AppHandle, Action),
    pub quit: fn(&AppHandle),
}

pub struct Tray {
    line: MenuItem<Wry>,
    toggle: MenuItem<Wry>,
    widget: CheckMenuItem<Wry>,
    /// What shows now; None when it must be set again whatever it was.
    shown: Option<View>,
}

/// Makes the icon. An error means there is no tray, and closing the window then quits.
pub fn build(app: &AppHandle, view: View, handlers: Handlers) -> Result<Tray, String> {
    if !library_present() {
        return Err("no app indicator library is installed".to_string());
    }
    make(app, view, handlers).map_err(|e| e.to_string())
}

fn make(app: &AppHandle, view: View, handlers: Handlers) -> tauri::Result<Tray> {
    let line = MenuItem::new(app, menu_text(&view.line), false, None::<&str>)?;
    let toggle = MenuItem::with_id(app, TOGGLE, menu_text(&view.toggle), true, None::<&str>)?;
    let open = MenuItem::with_id(app, OPEN, "Open garden", true, None::<&str>)?;
    let widget = CheckMenuItem::with_id(
        app,
        WIDGET,
        "Show widget",
        true,
        view.widget_on,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, QUIT, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &line,
            &toggle,
            &PredefinedMenuItem::separator(app)?,
            &open,
            &widget,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let act = handlers.act;
    let tray = TrayIconBuilder::with_id(ID)
        // A template on a Mac; the same as `icon` elsewhere.
        .icon_templated(icon(view.running))
        // Windows 11 keeps the first tooltip an icon had and has screen readers say it before the
        // one it has now, so the first is the name alone.
        .tooltip("Tilth")
        .menu(&menu)
        // On Windows a left click opens the garden; elsewhere a click opens the menu.
        .show_menu_on_left_click(!cfg!(windows))
        .on_menu_event(move |app, event| match event.id().as_ref() {
            TOGGLE => act(app, Action::Toggle),
            OPEN => act(app, Action::Open),
            WIDGET => act(app, Action::Widget),
            QUIT => (handlers.quit)(app),
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| {
            if cfg!(windows)
                && let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
            {
                act(tray.app_handle(), Action::Open);
            }
        })
        .build(app)?;
    // Refused while the taskbar is not up yet (a start at login): the next look sets it again.
    let told = tray.set_tooltip(Some(&view.line)).is_ok();
    Ok(Tray {
        line,
        toggle,
        widget,
        shown: told.then_some(view),
    })
}

fn icon(running: bool) -> Image<'static> {
    if running { RUNNING_ICON } else { IDLE_ICON }
}

impl Tray {
    /// Shows `view`, touching only what changed. With `again` everything is set: clicking Show
    /// widget ticks it by itself, whatever came of it.
    pub fn show(&mut self, app: &AppHandle, view: View, again: bool) {
        let old = self.shown.take().filter(|_| !again);
        if old.as_ref() != Some(&view)
            && let Err(e) = self.set(app, &view, old.as_ref())
        {
            eprintln!("tilth: the tray was not updated: {e}");
            return;
        }
        self.shown = Some(view);
    }

    fn set(&self, app: &AppHandle, view: &View, old: Option<&View>) -> tauri::Result<()> {
        let tray = app.tray_by_id(ID);
        if old.is_none_or(|o| o.line != view.line) {
            self.line.set_text(menu_text(&view.line))?;
            if let Some(tray) = &tray {
                tray.set_tooltip(Some(&view.line))?;
            }
        }
        if old.is_none_or(|o| o.toggle != view.toggle) {
            self.toggle.set_text(menu_text(&view.toggle))?;
        }
        if old.is_none_or(|o| o.widget_on != view.widget_on) {
            self.widget.set_checked(view.widget_on)?;
        }
        if old.is_none_or(|o| o.running != view.running)
            && let Some(tray) = &tray
        {
            tray.set_icon_templated(Some(icon(view.running)))?;
        }
        Ok(())
    }
}

/// On Linux the tray needs libayatana-appindicator3 or libappindicator3, and the crate that
/// loads it panics without one, which ends a release build. So it is looked for first, by the
/// names the crate tries.
#[cfg(target_os = "linux")]
fn library_present() -> bool {
    use std::ffi::{CStr, c_char, c_int, c_void};
    // SAFETY: dlopen's signature in dlfcn.h; std already links the C library that has it.
    unsafe extern "C" {
        fn dlopen(name: *const c_char, flags: c_int) -> *mut c_void;
    }
    const RTLD_LAZY: c_int = 1;
    const NAMES: [&CStr; 4] = [
        c"libayatana-appindicator3.so.1",
        c"libappindicator3.so.1",
        c"libayatana-appindicator3.so",
        c"libappindicator3.so",
    ];
    // SAFETY: the names are NUL-terminated. The library stays loaded, as the crate's own copy
    // does.
    NAMES
        .iter()
        .any(|name| !unsafe { dlopen(name.as_ptr(), RTLD_LAZY) }.is_null())
}

#[cfg(not(target_os = "linux"))]
fn library_present() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn econ() -> Option<(String, String)> {
        Some(("s1".to_string(), "Economics".to_string()))
    }

    fn session(subject: Option<&str>, manual: bool, focused_s: i64) -> Option<Open> {
        Some(Open {
            subject: subject.map(str::to_string),
            manual,
            focused_s,
        })
    }

    #[test]
    fn a_session_shows_its_subject_and_time() {
        let v = view(Some(&Glance {
            open: session(Some("Economics"), true, 42 * 60 + 59),
            last: econ(),
            today_s: 60,
            goal_s: 7200,
            widget_on: true,
        }));
        assert_eq!(v.line, "Tilth: Economics 0:42");
        assert_eq!(v.toggle, "Stop");
        assert!(v.running && v.widget_on);
    }

    #[test]
    fn outside_one_it_shows_today_against_the_goal() {
        let mut g = Glance {
            last: econ(),
            today_s: 72 * 60,
            goal_s: 7200,
            ..Glance::default()
        };
        let v = view(Some(&g));
        assert_eq!(v.line, "Tilth: 1:12 of 2:00 today");
        assert_eq!(v.toggle, "Start Economics");
        assert!(!v.running);
        g.goal_s = 0;
        assert_eq!(view(Some(&g)).line, "Tilth: 1:12 today");
        g.last = None;
        assert_eq!(view(Some(&g)).toggle, "Start focus");
    }

    #[test]
    fn an_auto_session_can_still_be_started_over() {
        let g = Glance {
            open: session(None, false, 600),
            last: econ(),
            ..Glance::default()
        };
        let v = view(Some(&g));
        assert_eq!(v.line, "Tilth: Unsorted 0:10");
        assert_eq!(v.toggle, "Start Economics");
        assert!(!v.running, "only a manual session marks the icon");
        assert_eq!(toggle(&g), Toggle::Start("s1".to_string()));
    }

    #[test]
    fn start_takes_the_last_subject_or_asks() {
        let mut g = Glance::default();
        assert_eq!(toggle(&g), Toggle::Compose);
        g.last = econ();
        assert_eq!(toggle(&g), Toggle::Start("s1".to_string()));
        g.open = session(Some("Economics"), true, 0);
        assert_eq!(toggle(&g), Toggle::Stop);
        // Its subject archived mid-session: it still stops.
        g.last = None;
        assert_eq!(toggle(&g), Toggle::Stop);
    }

    #[test]
    fn a_garden_that_will_not_open_still_has_a_tray() {
        let v = view(None);
        assert_eq!(v.line, "Tilth: the garden is not open");
        assert_eq!(v.toggle, "Start focus");
    }

    #[test]
    fn an_ampersand_in_a_name_is_shown() {
        assert_eq!(menu_text("Start R&D"), "Start R&&D");
    }
}
