//! What only a Mac needs (CLAUDE.md 2.8 "How P8 puts Tilth on a Mac"): the Screen Recording
//! permission, App Nap, what the tracker reads there beside active-win-pos-rs, starting Tilth again,
//! whether the app is in a folder that stays, and whether Login Items lets it start.
//!
//! The decisions are plain functions over plain data, so they are tested on every system. The
//! system calls are in `sys`, and each has a stand-in here that does nothing elsewhere.
//!
//! Privacy: `Seen::name` is a window title. It goes to `tracker.rs` and nowhere else, so `Seen` has
//! no `Debug`.
//!
//! What is known of macOS and what is only believed `[2026-12-24]`:
//! - `CGPreflightScreenCaptureAccess` never prompts. A permission given while Tilth runs is seen
//!   for certain only after a restart.
//! - `CGRequestScreenCaptureAccess` shows macOS's own prompt at most once per app and returns
//!   before it is answered. After that it returns false and shows nothing, and it does not say
//!   which of the two it did. The prompt has an Open System Settings button of its own. So
//!   `ask_titles` looks whether a window came up, and opens the pane only when none did.
//! - On recent versions the request is said to show nothing at all and to leave the app off the
//!   pane's list until it has asked ScreenCaptureKit for something. So that is asked too, once the
//!   request has shown nothing. What it answers is thrown away.
//! - The lock screen puts `loginwindow` in front. The session's own dictionary says it better
//!   (`CGSSessionScreenIsLocked`, which Apple does not document), and it alone tells of fast user
//!   switching: the session goes on in the background with its last app still in front.

use std::path::{Path, PathBuf};

use crate::tracker::Rect;

pub const NO_PANE: &str =
    "System Settings did not open. Open it yourself: Privacy & Security, Screen Recording.";
pub const NO_RESTART: &str = "Tilth could not start itself again. Quit it and open it.";

/// The page of System Settings that holds the permission.
#[cfg(target_os = "macos")]
const PANE: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

/// A window's shorter side under which it is not one the user works in (active-win-pos-rs has the
/// same limit).
const SMALL: f64 = 50.0;
/// The level macOS draws screen savers at (kCGScreenSaverWindowLevel).
const SAVER_LEVEL: i64 = 1000;

/// A window on screen, front to back in a list of them.
#[derive(Clone)]
pub struct Seen {
    pub id: i64,
    pub pid: i64,
    /// The name of the program it belongs to.
    pub owner: String,
    /// Its title: empty without the permission. Never logged or stored.
    pub name: String,
    pub level: i64,
    pub rect: Rect,
}

impl Seen {
    fn small(&self) -> bool {
        self.rect.width < SMALL || self.rect.height < SMALL
    }

    fn holds(&self, x: f64, y: f64) -> bool {
        let r = self.rect;
        (r.x..=r.x + r.width).contains(&x) && (r.y..=r.y + r.height).contains(&y)
    }
}

/// Whether an app at `path` is in a folder that stays: not on a mounted disk image, nor where macOS
/// runs a fresh download from (App Translocation). Launch at login needs one that does.
pub fn stays_put(path: &Path) -> bool {
    !path.starts_with("/Volumes") && !path.iter().any(|part| part == "AppTranslocation")
}

/// The `.app` that holds the program at `exe` (`Tilth.app/Contents/MacOS/tilth`), if one does.
pub fn bundle_of(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    (macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && bundle.extension()? == "app")
        .then(|| bundle.to_path_buf())
}

/// Whether this login session is out of the user's sight, by what the session says of itself:
/// locked, or behind another user's (fast user switching). A session that says neither is in sight.
pub fn session_away(locked: Option<bool>, on_console: Option<bool>) -> bool {
    locked == Some(true) || on_console == Some(false)
}

/// Whether a screen saver covers the screen. The app that was in front can stay the front one then.
pub fn saver_up(windows: &[Seen]) -> bool {
    windows.iter().any(|w| {
        w.level >= SAVER_LEVEL
            && !w.small()
            && (w.owner == "ScreenSaverEngine" || w.owner.starts_with("legacyScreenSaver"))
    })
}

/// The window the user is in, of the app in front: where it is, and its title if one is found. It is
/// the app's first ordinary window. What floats above those (Picture in Picture, menus, tips) has a
/// title of its own, or none, and is not what the user works in. In full screen a browser's toolbar
/// is a window over the page's and has no title, so the title is that of the first titled window
/// under the middle of the one in front.
pub fn working_window(windows: &[Seen], pid: i64) -> Option<(Rect, Option<String>)> {
    let mut own = windows
        .iter()
        .filter(|w| w.pid == pid && w.level == 0 && !w.small());
    let front = own.clone().next()?.rect;
    let (x, y) = (front.x + front.width / 2.0, front.y + front.height / 2.0);
    let title = own
        .find(|w| !w.name.is_empty() && w.holds(x, y))
        .map(|w| w.name.clone());
    Some((front, title))
}

/// Whether macOS's permission prompt came up: a window of prompt size that was not there before,
/// from a program that is not this one. The pointer and the menu bar belong to the window server.
pub fn prompt_showed(before: &[i64], now: &[Seen], own_pid: i64) -> bool {
    now.iter().any(|w| {
        w.pid != own_pid
            && w.owner != "Window Server"
            && w.rect.width >= 200.0
            && w.rect.height >= 100.0
            && !before.contains(&w.id)
    })
}

/// The system's idle time as whole seconds; None when it is not a time.
pub fn idle_from(seconds: f64) -> Option<i64> {
    (seconds.is_finite() && seconds >= 0.0).then_some(seconds as i64)
}

/// Waits for the program `$1` to end, 30 s at most, so that the new copy finds the garden's lock
/// and the single-instance socket free. If the old one is still there after that, the new one
/// brings it to the front and ends.
#[cfg(unix)]
const WAIT: &str =
    r#"n=0; while kill -0 "$1" 2>/dev/null && [ $n -lt 150 ]; do sleep 0.2; n=$((n+1)); done; "#;
/// `-n` for a new copy, whatever macOS still thinks is running. The address macOS ran a fresh
/// download from can be gone with it, and then the app is found by its identifier.
#[cfg(unix)]
const OPEN_BUNDLE: &str = r#"/usr/bin/open -n "$2" || /usr/bin/open -n -b "$3""#;
#[cfg(unix)]
const RUN_PROGRAM: &str = r#"exec "$2""#;

/// Starts `exe` (its bundle, on a Mac) once the program `pid` has ended. No argument is passed on,
/// so a run that began with `--hidden` comes back with its window shown.
#[cfg(unix)]
fn start_after(pid: u32, exe: &Path, identifier: &str) -> std::io::Result<()> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let bundle = bundle_of(exe);
    let (then, what) = match &bundle {
        Some(bundle) => (OPEN_BUNDLE, bundle.as_path()),
        None => (RUN_PROGRAM, exe),
    };
    Command::new("/bin/sh")
        .arg("-c")
        .arg(format!("{WAIT}{then}"))
        .arg("tilth-restart")
        .arg(pid.to_string())
        .arg(what)
        .arg(identifier)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // Its own group, so that what ends with this program does not take it along.
        .process_group(0)
        .spawn()
        .map(drop)
}

/// Arranges for Tilth to start again once this copy has quit. The caller then quits.
#[cfg(unix)]
pub fn start_again(identifier: &str) -> Result<(), String> {
    std::env::current_exe()
        .and_then(|exe| start_after(std::process::id(), &exe, identifier))
        .map_err(|e| {
            eprintln!("tilth: no restart: {e}");
            NO_RESTART.to_string()
        })
}

/// Only a Mac offers a restart.
#[cfg(not(unix))]
pub fn start_again(_identifier: &str) -> Result<(), String> {
    Err(NO_RESTART.to_string())
}

#[cfg(target_os = "macos")]
pub use sys::{
    ask_titles, away, display_asleep, front_app, hold_off_nap, idle_s, login_refused,
    titles_readable, windows,
};

/// Whether macOS lets Tilth read window titles; None where nobody has to be asked.
#[cfg(not(target_os = "macos"))]
pub fn titles_readable() -> Option<bool> {
    None
}

#[cfg(not(target_os = "macos"))]
pub fn ask_titles() -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn hold_off_nap(_on: bool) {}

/// Only a Mac keeps the user's answer apart from the entry.
#[cfg(not(target_os = "macos"))]
pub fn login_refused(_entry: &Path) -> bool {
    false
}

#[cfg(target_os = "macos")]
mod sys {
    use std::ffi::{CStr, c_char, c_int, c_void};
    use std::path::Path;
    use std::process::Command;
    use std::sync::Mutex;
    use std::time::Duration;

    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyClass, AnyObject, NSObjectProtocol, ProtocolObject};
    use objc2_app_kit::NSWorkspace;
    use objc2_core_foundation::{
        CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType, CGRect,
    };
    use objc2_core_graphics::{
        CGDisplayIsAsleep, CGEventSource, CGEventSourceStateID, CGEventType, CGMainDisplayID,
        CGPreflightScreenCaptureAccess, CGRectMakeWithDictionaryRepresentation,
        CGRequestScreenCaptureAccess, CGSessionCopyCurrentDictionary, CGWindowListCopyWindowInfo,
        CGWindowListOption, kCGNullWindowID,
    };
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString, NSURL};
    use objc2_service_management::{SMAppService, SMAppServiceStatus};

    use super::{NO_PANE, PANE, Rect, Seen, idle_from, prompt_showed, session_away};

    pub fn titles_readable() -> Option<bool> {
        Some(CGPreflightScreenCaptureAccess())
    }

    // ---- the permission ----

    /// Asks for the permission: macOS's prompt when it shows one, else the pane of System Settings.
    /// Takes up to about three seconds, so not on the main thread. One press at a time.
    pub fn ask_titles() -> Result<(), String> {
        static ASKING: Mutex<()> = Mutex::new(());
        let Ok(_one) = ASKING.try_lock() else {
            return Ok(());
        };
        if CGPreflightScreenCaptureAccess() {
            return Ok(());
        }
        let before: Vec<i64> = windows().iter().map(|w| w.id).collect();
        CGRequestScreenCaptureAccess();
        if prompted(&before) {
            return Ok(());
        }
        ask_screen_capture_kit();
        if prompted(&before) {
            return Ok(());
        }
        match Command::new("/usr/bin/open").arg(PANE).status() {
            Ok(status) if status.success() => Ok(()),
            _ => Err(NO_PANE.to_string()),
        }
    }

    /// Whether macOS's prompt comes up within a second and a half.
    fn prompted(before: &[i64]) -> bool {
        (0..10).any(|_| {
            std::thread::sleep(Duration::from_millis(150));
            prompt_showed(before, &windows(), i64::from(std::process::id()))
        })
    }

    /// Asks ScreenCaptureKit what could be shared, which makes macOS put Tilth on the pane's list.
    /// The answer (a list, or an error without the permission) is not looked at. The framework is
    /// opened here so that no other run of Tilth loads it.
    fn ask_screen_capture_kit() {
        const PATH: &CStr =
            c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit";
        const RTLD_LAZY: c_int = 1;
        unsafe extern "C" {
            fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        }
        // SAFETY: a system framework, opened by a constant path and never closed.
        if unsafe { dlopen(PATH.as_ptr(), RTLD_LAZY) }.is_null() {
            return;
        }
        let Some(class) = AnyClass::get(c"SCShareableContent") else {
            return;
        };
        let done = block2::RcBlock::new(|_content: *mut AnyObject, _error: *mut AnyObject| {});
        autoreleasepool(|_| {
            // SAFETY: `+getShareableContentWithCompletionHandler:` (macOS 12.3) returns nothing and
            // takes a block of these two arguments, which it copies.
            unsafe {
                let _: () =
                    objc2::msg_send![class, getShareableContentWithCompletionHandler: &*done];
            }
        });
    }

    // ---- App Nap ----

    /// What `beginActivityWithOptions` gave, to end it with.
    struct Activity(Retained<ProtocolObject<dyn NSObjectProtocol>>);
    // SAFETY: a token that is only kept, then handed back to NSProcessInfo, which any thread may
    // use. Nothing is called on it.
    unsafe impl Send for Activity {}

    static HELD: Mutex<Option<Activity>> = Mutex::new(None);

    /// Asks macOS not to slow Tilth's timers while its window is out of sight (`on`), or lets it
    /// again. The Mac may still go to sleep. Asking twice is asking once.
    pub fn hold_off_nap(on: bool) {
        hold(&mut HELD.lock().unwrap_or_else(|e| e.into_inner()), on);
    }

    fn hold(held: &mut Option<Activity>, on: bool) {
        if held.is_some() == on {
            return;
        }
        autoreleasepool(|_| {
            let process = NSProcessInfo::processInfo();
            match held.take() {
                // SAFETY: the token came from `beginActivityWithOptions_reason` below.
                Some(activity) => unsafe { process.endActivity(&activity.0) },
                None => {
                    *held = Some(Activity(process.beginActivityWithOptions_reason(
                        NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
                        &NSString::from_str("Counting study time"),
                    )));
                }
            }
        });
    }

    // ---- launch at login ----

    /// Whether the user has turned off the login entry in the file `entry`, under Login Items in
    /// System Settings. macOS keeps that to itself and leaves the file there. Any other answer is
    /// no: a file it has not looked at yet still works.
    pub fn login_refused(entry: &Path) -> bool {
        let Some(path) = entry.to_str() else {
            return false;
        };
        autoreleasepool(|_| {
            let url = NSURL::fileURLWithPath(&NSString::from_str(path));
            // SAFETY: a question about a file's address (macOS 13), whatever is there.
            let status = unsafe { SMAppService::statusForLegacyURL(&url) };
            status == SMAppServiceStatus::RequiresApproval
        })
    }

    // ---- the tracker ----

    /// Seconds since this session's last keyboard or mouse input. Not user-idle, which reads the
    /// hardware's own clock on a Mac: that hears another user's typing after a fast user switch,
    /// and the crate lets go of one kernel handle twice at every look.
    pub fn idle_s() -> Option<i64> {
        // kCGAnyInputEventType, which the crate has no name for.
        const ANY_INPUT: CGEventType = CGEventType(u32::MAX);
        idle_from(CGEventSource::seconds_since_last_event_type(
            CGEventSourceStateID::CombinedSessionState,
            ANY_INPUT,
        ))
    }

    /// Whether the screen is locked or another user's session is in front. True as well where there
    /// is no session at all (started over ssh), where there is no window to read either.
    pub fn away() -> bool {
        let Some(session) = CGSessionCopyCurrentDictionary() else {
            return true;
        };
        // SAFETY: the session's dictionary has strings for keys and property list values.
        let session: CFRetained<CFDictionary<CFString, CFType>> =
            unsafe { CFRetained::cast_unchecked(session) };
        let says = |key: &'static str| {
            session
                .get(&CFString::from_static_str(key))
                .and_then(|v| yes(&v))
        };
        session_away(
            says("CGSSessionScreenIsLocked"),
            says("kCGSSessionOnConsoleKey"),
        )
    }

    /// Whether the display sleeps. A Mac wakes itself now and then with it off (Power Nap): programs
    /// run, and the app that was in front still is, with nobody there.
    pub fn display_asleep() -> bool {
        CGDisplayIsAsleep(CGMainDisplayID())
    }

    fn yes(value: &CFType) -> Option<bool> {
        value
            .downcast_ref::<CFBoolean>()
            .map(CFBoolean::as_bool)
            .or_else(|| number(value).map(|n| n != 0))
    }

    fn number(value: &CFType) -> Option<i64> {
        value.downcast_ref::<CFNumber>()?.as_i64()
    }

    /// The app in front: its process, and its bundle's path, or its name when it has no bundle.
    pub fn front_app() -> Option<(i64, String)> {
        autoreleasepool(|_| {
            let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
            let path = app.bundleURL().and_then(|url| url.path());
            let name = path.or_else(|| app.localizedName())?;
            Some((i64::from(app.processIdentifier()), name.to_string()))
        })
    }

    /// The windows on screen, front to back, without the desktop's own.
    pub fn windows() -> Vec<Seen> {
        let which =
            CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
        let Some(list) = CGWindowListCopyWindowInfo(which, kCGNullWindowID) else {
            return Vec::new();
        };
        // SAFETY: an array of dictionaries whose keys are strings.
        let list: CFRetained<CFArray<CFDictionary<CFString, CFType>>> =
            unsafe { CFRetained::cast_unchecked(list) };
        list.iter().filter_map(|w| seen(&w)).collect()
    }

    fn seen(window: &CFDictionary<CFString, CFType>) -> Option<Seen> {
        let get = |key: &'static str| window.get(&CFString::from_static_str(key));
        let int = |key| get(key).and_then(|v| number(&v));
        let text = |key| {
            get(key)
                .and_then(|v| v.downcast_ref::<CFString>().map(ToString::to_string))
                .unwrap_or_default()
        };
        let bounds = get("kCGWindowBounds")?;
        let mut rect = CGRect::default();
        // SAFETY: `rect` is ours, and a dictionary that is no rectangle is refused.
        let fits = unsafe {
            CGRectMakeWithDictionaryRepresentation(bounds.downcast_ref::<CFDictionary>(), &mut rect)
        };
        fits.then(|| {
            Some(Seen {
                id: int("kCGWindowNumber")?,
                pid: int("kCGWindowOwnerPID")?,
                owner: text("kCGWindowOwnerName"),
                name: text("kCGWindowName"),
                level: int("kCGWindowLayer").unwrap_or(0),
                rect: Rect {
                    x: rect.origin.x,
                    y: rect.origin.y,
                    width: rect.size.width,
                    height: rect.size.height,
                },
            })
        })
        .flatten()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// Only that the calls hold together: what they say depends on the Mac.
        #[test]
        fn the_system_answers() {
            assert!(titles_readable().is_some());
            assert!(idle_s().is_some());
            if !away() {
                assert!(windows().iter().all(|w| w.id > 0 && w.pid > 0));
            }
            let _ = (front_app(), display_asleep());
        }

        #[test]
        fn an_entry_that_is_not_there_is_not_refused() {
            assert!(!login_refused(Path::new(
                "/nowhere/LaunchAgents/Tilth.plist"
            )));
        }

        #[test]
        fn the_activity_is_held_once_and_let_go() {
            // Its own, because the other tests start sessions, which hold the one Tilth keeps.
            let mut held = None;
            for on in [true, true, false, false, true, false] {
                hold(&mut held, on);
                assert_eq!(held.is_some(), on);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(id: i64, pid: i64, owner: &str, name: &str, level: i64, at: [f64; 4]) -> Seen {
        let [x, y, width, height] = at;
        Seen {
            id,
            pid,
            owner: owner.into(),
            name: name.into(),
            level,
            rect: Rect {
                x,
                y,
                width,
                height,
            },
        }
    }

    const FULL: [f64; 4] = [0.0, 0.0, 1440.0, 900.0];

    #[test]
    fn a_disk_image_and_a_moved_download_do_not_stay() {
        for (path, stays) in [
            ("/Applications/Tilth.app", true),
            ("/Applications/Tilth.app/Contents/MacOS/tilth", true),
            ("/Users/sam/Applications/Tilth.app", true),
            ("/Users/sam/Volumes/Tilth.app", true),
            ("/Volumes/Tilth/Tilth.app", false),
            ("/Volumes/Tilth/Tilth.app/Contents/MacOS/tilth", false),
            (
                "/private/var/folders/zz/T/AppTranslocation/0F6A/d/Tilth.app",
                false,
            ),
        ] {
            assert_eq!(stays_put(Path::new(path)), stays, "{path}");
        }
    }

    #[test]
    fn the_bundle_is_found_from_the_program() {
        let of = |p: &str| bundle_of(Path::new(p));
        assert_eq!(
            of("/Applications/Tilth.app/Contents/MacOS/tilth"),
            Some(PathBuf::from("/Applications/Tilth.app"))
        );
        assert_eq!(of("/home/sam/tilth/target/debug/tilth"), None);
        assert_eq!(of("/x/Tilth.app/Contents/Resources/tilth"), None);
        assert_eq!(of("/tilth"), None);
    }

    #[test]
    fn a_locked_or_switched_session_is_away() {
        assert!(!session_away(None, None));
        assert!(!session_away(None, Some(true)));
        assert!(!session_away(Some(false), Some(true)));
        assert!(session_away(Some(true), Some(true)));
        assert!(session_away(None, Some(false)));
    }

    #[test]
    fn a_screen_saver_is_told_by_its_window() {
        let page = win(1, 7, "Browser", "", 0, FULL);
        let saver = win(2, 8, "ScreenSaverEngine", "", 1000, FULL);
        let old = win(3, 9, "legacyScreenSaver (Wallpaper)", "", 1000, FULL);
        assert!(!saver_up(std::slice::from_ref(&page)));
        assert!(saver_up(&[saver.clone(), page.clone()]));
        assert!(saver_up(&[old, page.clone()]));
        // Its picture in System Settings, and Tilth's own overlay at the same level.
        let preview = win(4, 8, "ScreenSaverEngine", "", 0, [10.0, 10.0, 200.0, 120.0]);
        let overlay = win(5, 6, "Tilth", "", 1000, FULL);
        assert!(!saver_up(&[preview, overlay, page]));
    }

    #[test]
    fn a_title_comes_from_the_window_under_the_toolbar() {
        let toolbar = win(1, 7, "Browser", "", 0, [0.0, 0.0, 1440.0, 88.0]);
        let page = win(2, 7, "Browser", "Essay - Docs", 0, FULL);
        let other = win(3, 7, "Browser", "Videos", 0, FULL);
        let title_below = |windows: &[Seen], pid| working_window(windows, pid)?.1;
        let windows = [toolbar.clone(), page, other.clone()];
        assert_eq!(title_below(&windows, 7).as_deref(), Some("Essay - Docs"));
        assert_eq!(title_below(&windows, 8), None, "another app");
        // A titled window elsewhere on the screen is not the one the user is in.
        let aside = win(4, 7, "Browser", "Videos", 0, [900.0, 400.0, 300.0, 300.0]);
        assert_eq!(title_below(&[toolbar.clone(), aside], 7), None);
        // A small one in front is passed over, as the crate does.
        let tip = win(5, 7, "Browser", "", 101, [0.0, 0.0, 300.0, 20.0]);
        assert_eq!(title_below(&[tip, other], 7).as_deref(), Some("Videos"));
        // Without the permission no window has a title.
        assert_eq!(title_below(&[toolbar], 7), None);
    }

    #[test]
    fn a_floating_window_is_not_the_one_the_user_is_in() {
        let video = win(
            1,
            7,
            "Browser",
            "Picture in picture",
            3,
            [1000.0, 600.0, 400.0, 225.0],
        );
        let page = win(2, 7, "Browser", "Essay - Docs", 0, FULL);
        let (rect, title) = working_window(&[video.clone(), page.clone()], 7).unwrap();
        assert_eq!(title.as_deref(), Some("Essay - Docs"));
        assert_eq!(rect, page.rect);
        // Nothing but floating windows: the caller keeps what it has.
        assert!(working_window(&[video], 7).is_none());
        // An ordinary window without a title still says where the user is.
        let bare = win(3, 7, "Browser", "", 0, FULL);
        let (rect, title) = working_window(&[bare], 7).unwrap();
        assert_eq!((rect.width, title), (1440.0, None));
    }

    #[test]
    fn a_prompt_is_a_new_window_of_another_program() {
        let size = [500.0, 300.0, 260.0, 280.0];
        let old = win(1, 7, "Browser", "", 0, FULL);
        let prompt = win(9, 30, "UserNotificationCenter", "", 8, size);
        let before = [1];
        let own = 6;
        assert!(!prompt_showed(&before, std::slice::from_ref(&old), own));
        assert!(prompt_showed(&before, &[prompt, old], own));
        for not in [
            win(10, own, "Tilth", "", 0, size),
            win(11, 88, "Window Server", "", 2_147_483_630, size),
            win(12, 31, "Clock", "", 25, [0.0, 0.0, 400.0, 24.0]),
        ] {
            assert!(!prompt_showed(&before, &[not], own));
        }
    }

    #[test]
    fn an_idle_time_that_is_none_is_not_read() {
        assert_eq!(idle_from(0.0), Some(0));
        assert_eq!(idle_from(59.9), Some(59));
        assert_eq!(idle_from(-1.0), None);
        assert_eq!(idle_from(f64::NAN), None);
        assert_eq!(idle_from(f64::INFINITY), None);
    }

    #[cfg(unix)]
    #[test]
    fn the_new_copy_starts_only_once_the_old_one_is_gone() {
        use std::os::unix::fs::PermissionsExt;
        use std::time::{Duration, Instant};

        // A name with a space and a quote, as a folder may have.
        let dir = std::env::temp_dir().join(format!("tilth it's {}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let (exe, ran) = (dir.join("copy"), dir.join("ran"));
        std::fs::write(
            &exe,
            "#!/bin/sh\necho \"args:$#\" > \"$(dirname \"$0\")/ran\"\n",
        )
        .unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut old = std::process::Command::new("sleep")
            .arg("60")
            .spawn()
            .unwrap();
        start_after(old.id(), &exe, "com.tilth.app").unwrap();
        std::thread::sleep(Duration::from_millis(700));
        assert!(!ran.exists(), "the old one still runs");
        old.kill().unwrap();
        old.wait().unwrap();
        let end = Instant::now() + Duration::from_secs(10);
        while std::fs::read_to_string(&ran).unwrap_or_default().is_empty() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(std::fs::read_to_string(&ran).unwrap().trim(), "args:0");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
