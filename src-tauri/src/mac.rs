//! What only a Mac needs (CLAUDE.md 2.8 "How P8 puts Tilth on a Mac"): the permission to read window
//! titles, App Nap, what the tracker reads there beside active-win-pos-rs, starting Tilth again,
//! whether the app is in a folder that stays, and whether Login Items lets it start.
//!
//! The decisions are plain functions over plain data, so they are tested on every system. The
//! system calls are in `sys`, and each has a stand-in here that does nothing elsewhere.
//!
//! Privacy: `Seen::name` and what `front_title` gives are window titles. They go to `tracker.rs` and
//! nowhere else, so `Seen` has no `Debug`. Of another app Tilth reads one thing, the title of the
//! window in front: never what is in it, and it never types or clicks there.
//!
//! What is known of macOS and what is only believed `[2026-12-24]`:
//! - The permission asked for is Accessibility. With it an app says the title of its own window, so
//!   it works for every app and every browser. Asking whether it is there never prompts. Screen
//!   Recording, which Tilth asked for before, puts titles in the list of windows (`Seen::name`), and
//!   where it was given it still does.
//! - A program that runs may never hear that it was given: `AXIsProcessTrusted` keeps its answer until
//!   System Settings announces a change, and at the first switch, the one that takes a password or a
//!   finger, that comes about a second before macOS has written the permission down. A look in that
//!   second keeps the old no for as long as the program runs. (Seen on macOS 26.7 with the answer kept
//!   from before; the order is as AltTab and others measured it on macOS 27.) So a no is checked with
//!   tccd, which keeps the permissions and answers each time anew (`tccd_allows`).
//! - Asking with the prompt shows macOS's own question, which has an Open System Settings button, and
//!   puts Tilth on the list there. Later it may show nothing, and it does not say which it did. So
//!   `ask_titles` looks whether a window came up, and opens the pane only when none did.
//! - macOS 27.3 calls the list System & App Protection Override and shows no question: the user adds
//!   Tilth with the plus button, for every app or for the ones they pick. It says that Tilth is
//!   trusted in both cases, and an app that was not picked answers API_DISABLED. So, it seems, does
//!   one left at Ask First: only asking for that app by name shows a question, and Tilth does not.
//!   (27.0 to 27.2 call the list Device Control and Data Access.)
//! - Taking Tilth off the list with the minus button can leave a running Tilth "trusted". Before 27.3
//!   API_DISABLED can mean only that (`allowed`).
//! - The role of the app itself is never asked for: that is what makes Chrome and Firefox build the
//!   accessibility tree of their pages, which slows them down.
//! - The lock screen puts `loginwindow` in front. The session's own dictionary says it better
//!   (`CGSSessionScreenIsLocked`, which Apple does not document), and it alone tells of fast user
//!   switching: the session goes on in the background with its last app still in front.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::classify::normalize_app;
use crate::tracker::Rect;

pub const NO_RESTART: &str = "Tilth could not start itself again. Quit it and open it.";

/// The list of System Settings, Privacy & Security, that holds the permission: Apple has renamed it
/// twice, and the pages say the name that this Mac shows.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TitlesList {
    /// Up to macOS 26.
    Accessibility,
    /// "Device Control and Data Access", macOS 27.0 to 27.2.
    Control,
    /// "System & App Protection Override", from macOS 27.3. The user may pick single apps there.
    Override,
}

impl TitlesList {
    /// The list of the macOS of this version.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn of(major: isize, minor: isize) -> Self {
        match (major, minor) {
            (..27, _) => Self::Accessibility,
            (27, ..3) => Self::Control,
            _ => Self::Override,
        }
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn name(self) -> &'static str {
        match self {
            Self::Accessibility => "Accessibility",
            Self::Control => "Device Control and Data Access",
            Self::Override => "System & App Protection Override",
        }
    }
}

/// What the user is told when System Settings would not open.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn no_pane(list: TitlesList) -> String {
    format!(
        "System Settings did not open. Open it yourself: Privacy & Security, {}.",
        list.name()
    )
}

/// The page of System Settings that holds the permission.
#[cfg(target_os = "macos")]
const PANE: &str = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

/// A window's shorter side under which it is not one the user works in (active-win-pos-rs has the
/// same limit).
const SMALL: f64 = 50.0;
/// The height under which a browser's front window can be its toolbar in full screen, not a page.
const TOOLBAR: f64 = 200.0;
/// The level macOS draws screen savers at (kCGScreenSaverWindowLevel).
const SAVER_LEVEL: i64 = 1000;

/// A window on screen, front to back in a list of them.
#[derive(Clone)]
pub struct Seen {
    pub id: i64,
    pub pid: i64,
    /// The name of the program it belongs to.
    pub owner: String,
    /// Its title: empty without Screen Recording. Never logged or stored.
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
/// is a window of its own in front of the page's, without a title, and Chrome keeps it above the top of
/// the screen while a video fills that (as far up again as the notch is high, where there is one). So
/// the window meant is the page's then. The title is that of the first titled window under its middle.
pub fn working_window(windows: &[Seen], pid: i64) -> Option<(Rect, Option<String>)> {
    let mut own = windows
        .iter()
        .filter(|w| w.pid == pid && w.level == 0 && !w.small());
    let first = own.clone().next()?.rect;
    let foot = first.y + first.height;
    let front = own
        .clone()
        .map(|w| w.rect)
        .find(|r| {
            first.height < TOOLBAR
                && r.height >= TOOLBAR
                && r.x <= first.x + 1.0
                && r.x + r.width >= first.x + first.width - 1.0
                && r.y <= foot + 2.0 * SMALL
                && r.y + r.height > foot
        })
        .unwrap_or(first);
    let (x, y) = (front.x + front.width / 2.0, front.y + front.height / 2.0);
    let title = own
        .find(|w| !w.name.is_empty() && w.holds(x, y))
        .map(|w| w.name.clone());
    Some((front, title))
}

/// The windows of an app that can be the one the user is in, in the order their titles are asked for.
/// The main one is the document or the page. The one with the keyboard can be a panel or a video
/// floating over it, and is asked when the main one has no title.
const WINDOWS: [&str; 2] = ["AXMainWindow", "AXFocusedWindow"];
/// macOS does not let Tilth ask this app (kAXErrorAPIDisabled).
const API_DISABLED: i32 = -25211;
/// The app did not answer in time (kAXErrorCannotComplete).
const CANNOT_COMPLETE: i32 = -25204;

/// Why an app told nothing of its windows, not even that they have no title.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Untold {
    /// macOS does not let Tilth ask the app.
    Refused,
    /// The app did not answer in time: it is busy, or it never answers anyone.
    Stuck,
}

/// The title of the window the user is in, from what the app answers for each of `WINDOWS`: the
/// title, or macOS's error. An app that is stuck is asked once a look, so that a look stays short.
pub fn title_among(
    mut ask: impl FnMut(&'static str) -> Result<String, i32>,
) -> Result<Option<String>, Untold> {
    for window in WINDOWS {
        match ask(window) {
            Ok(title) if !title.is_empty() => return Ok(Some(title)),
            Err(API_DISABLED) => return Err(Untold::Refused),
            Err(CANNOT_COMPLETE) => return Err(Untold::Stuck),
            _ => {}
        }
    }
    Ok(None)
}

/// Whether Tilth has the permission, by what the system's own check says (`AXIsProcessTrusted`), which can
/// be an old no, and by what tccd says, where that can be asked. An old yes shows by itself: the
/// apps refuse (`allowed`).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn given(kept: bool, tccd: impl FnOnce() -> Option<bool>) -> bool {
    kept || tccd() == Some(true)
}

/// Whether Tilth may ask apps for their titles: macOS says so (`trusted`), and does not refuse look
/// after look all the same (`refused`, in a row), as it does once Tilth was taken off the list. Where
/// the user picks the apps (`by_app`, macOS 27.3) a refusal is about that app alone.
pub fn allowed(trusted: bool, refused: u8, by_app: bool) -> bool {
    trusted && (by_app || refused < 2)
}

/// The browsers whose windows Chromium names for screen readers: how the app's key begins, and what
/// they put after the page's title, in every language. Edge's and Comet's own strings were not read
/// on a Mac, so there is none and what stands after their pages is kept.
const CHROMIUMS: [(&str, &str); 5] = [
    ("google chrome", " - Google Chrome"),
    ("chromium", " - Chromium"),
    ("brave browser", " - Brave"),
    ("microsoft edge", ""),
    ("comet", ""),
];
/// What Chromium puts before the name of the tab's group. In English: another language's words are
/// not known here, and the group's name then stays.
const GROUP: &str = " - Part of group ";

/// A title as `app` shows it. Chromium gives its window a longer one for screen readers, with the
/// name of the tab's group after the page's title, and that of the user's profile at the end
/// ("Essay - Google Docs - Part of group Work - Pinned - Google Chrome - Sam"). Both are the user's
/// own words and no part of the page, so they must not match a rule. What stands between the group
/// and the browser's name is Chromium's too (pinned, playing, memory) and goes with it.
pub fn shown_title(app: &str, mut title: String) -> String {
    let key = normalize_app(app);
    let Some((_, tail)) = CHROMIUMS.iter().find(|(app, _)| key.starts_with(app)) else {
        return title;
    };
    let end = title.rfind(tail).unwrap_or(title.len());
    title.truncate(end + tail.len());
    if let Some(group) = title[..end].rfind(GROUP) {
        title.replace_range(group..end, "");
    }
    title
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

/// Brings the app that runs as `pid` to the front, however far back it is: opening what is open
/// already does, and unlike asking the app itself macOS lets a program behind another do it.
#[cfg(target_os = "macos")]
pub fn bring_forward(pid: i64) {
    let Some(bundle) = sys::bundle_of_pid(pid) else {
        return;
    };
    // Waited for on a thread of its own: it takes a moment, and leaves nothing behind.
    std::thread::spawn(move || {
        let done = std::process::Command::new("/usr/bin/open")
            .arg(bundle)
            .status();
        if let Err(e) = done {
            eprintln!("tilth: the browser was not brought forward: {e}");
        }
    });
}

/// Only a Mac offers a restart.
#[cfg(not(unix))]
pub fn start_again(_identifier: &str) -> Result<(), String> {
    Err(NO_RESTART.to_string())
}

#[cfg(target_os = "macos")]
pub use sys::{
    ask_titles, away, display_asleep, front_app, front_title, hold_off_nap, idle_s, login_refused,
    titles_list, titles_readable, windows,
};

/// Whether macOS lets Tilth read window titles; None where nobody has to be asked.
#[cfg(not(target_os = "macos"))]
pub fn titles_readable() -> Option<bool> {
    None
}

/// The list that holds that permission; None where nobody has to be asked.
#[cfg(not(target_os = "macos"))]
pub fn titles_list() -> Option<TitlesList> {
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
    use std::ptr::NonNull;
    use std::sync::atomic::{AtomicU8, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::Duration;

    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_app_kit::{NSRunningApplication, NSWorkspace};
    use objc2_core_foundation::{
        CFArray, CFBoolean, CFDictionary, CFGetTypeID, CFNumber, CFRetained, CFString, CFType,
        CFTypeID, CGRect,
    };
    use objc2_core_graphics::{
        CGDisplayIsAsleep, CGEventSource, CGEventSourceStateID, CGEventType, CGMainDisplayID,
        CGPreflightScreenCaptureAccess, CGRectMakeWithDictionaryRepresentation,
        CGSessionCopyCurrentDictionary, CGWindowListCopyWindowInfo, CGWindowListOption,
        kCGNullWindowID,
    };
    use objc2_foundation::{
        NSActivityOptions, NSOperatingSystemVersion, NSProcessInfo, NSString, NSURL,
    };
    use objc2_service_management::{SMAppService, SMAppServiceStatus};

    use super::{
        PANE, Rect, Seen, TitlesList, Untold, allowed, given, idle_from, no_pane, prompt_showed,
        session_away, title_among,
    };

    // ---- the permission ----

    // The Accessibility API, as `AXUIElement.h` has it (macOS 10.9). An `AXUIElement` is a
    // CoreFoundation object, and a function with Create or Copy in its name gives one that is ours
    // to let go of.
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        static kAXTrustedCheckOptionPrompt: &'static CFString;
        fn AXIsProcessTrustedWithOptions(options: Option<&CFDictionary>) -> u8;
        fn AXUIElementGetTypeID() -> CFTypeID;
        fn AXUIElementCreateApplication(pid: i32) -> Option<NonNull<CFType>>;
        fn AXUIElementSetMessagingTimeout(element: &CFType, seconds: f32) -> i32;
        fn AXUIElementCopyAttributeValue(
            element: &CFType,
            attribute: &CFString,
            value: &mut Option<NonNull<CFType>>,
        ) -> i32;
    }

    /// `audit_token_t`: how the system tells which process asks.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AuditToken([u32; 8]);

    // From `dlfcn.h`, `mach/mach_init.h` and `mach/task.h`, in the library every program has.
    unsafe extern "C" {
        static mach_task_self_: u32;
        fn task_info(task: u32, flavor: u32, info: *mut AuditToken, count: *mut u32) -> c_int;
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(library: *mut c_void, name: *const c_char) -> *mut c_void;
    }

    /// `Boolean TCCAccessCheckAuditToken(CFStringRef service, audit_token_t token, CFDictionaryRef options)`
    type TccCheck = unsafe extern "C" fn(&CFString, AuditToken, Option<&CFDictionary>) -> u8;

    /// The check of TCC.framework, which is Apple's own and undocumented. It is looked up as Tilth runs,
    /// so a macOS without it only leaves the answer out.
    fn tcc_check() -> Option<TccCheck> {
        const TCC: &CStr = c"/System/Library/PrivateFrameworks/TCC.framework/TCC";
        const RTLD_LAZY: c_int = 1;
        static FOUND: OnceLock<Option<TccCheck>> = OnceLock::new();
        *FOUND.get_or_init(|| {
            // SAFETY: both names end in a NUL, and a library that is not there gives null. What is
            // found is the function above, whose shape other apps use as it stands here.
            unsafe {
                let library = NonNull::new(dlopen(TCC.as_ptr(), RTLD_LAZY))?;
                let check = NonNull::new(dlsym(
                    library.as_ptr(),
                    c"TCCAccessCheckAuditToken".as_ptr(),
                ))?;
                Some(std::mem::transmute::<*mut c_void, TccCheck>(check.as_ptr()))
            }
        })
    }

    /// Whether tccd, which keeps the permissions, says that Tilth has Accessibility now; None where it
    /// cannot be asked. Never prompts. Takes about 10 ms.
    fn tccd_allows() -> Option<bool> {
        const TASK_AUDIT_TOKEN: u32 = 15;
        let check = tcc_check()?;
        let mut token = AuditToken([0; 8]);
        let mut count = 8;
        // SAFETY: `token` is ours and as long as `count` says.
        let error = unsafe { task_info(mach_task_self_, TASK_AUDIT_TOKEN, &mut token, &mut count) };
        if error != 0 {
            return None;
        }
        let service = CFString::from_static_str("kTCCServiceAccessibility");
        // SAFETY: the service is a string, the token is this process's, and no options are given.
        Some(unsafe { check(&service, token, None) } != 0)
    }

    /// Whether macOS says that Tilth has the Accessibility permission. Never prompts.
    fn trusted() -> bool {
        // SAFETY: no options are asked for.
        given(
            unsafe { AXIsProcessTrustedWithOptions(None) } != 0,
            tccd_allows,
        )
    }

    /// Looks in a row at which macOS did not let Tilth ask the app in front.
    static REFUSED: AtomicU8 = AtomicU8::new(0);

    /// Whether Tilth has the Accessibility permission, and apps do not refuse it all the same.
    fn may_ask_apps() -> bool {
        let refused = REFUSED.load(Ordering::Relaxed);
        allowed(trusted(), refused, refused > 0 && apps_are_picked())
    }

    /// Whether this macOS lets the user give the permission for some apps alone.
    fn apps_are_picked() -> bool {
        list() == TitlesList::Override
    }

    fn list() -> TitlesList {
        let NSOperatingSystemVersion {
            majorVersion,
            minorVersion,
            ..
        } = autoreleasepool(|_| NSProcessInfo::processInfo().operatingSystemVersion());
        TitlesList::of(majorVersion, minorVersion)
    }

    /// The list that holds the permission on this Mac.
    pub fn titles_list() -> Option<TitlesList> {
        Some(list())
    }

    /// Whether window titles can be read, with either permission.
    pub fn titles_readable() -> Option<bool> {
        Some(may_ask_apps() || CGPreflightScreenCaptureAccess())
    }

    /// Asks for the permission: macOS's prompt when it shows one, else the pane of System Settings.
    /// Takes up to about two seconds, so not on the main thread. One press at a time.
    pub fn ask_titles() -> Result<(), String> {
        static ASKING: Mutex<()> = Mutex::new(());
        let Ok(_one) = ASKING.try_lock() else {
            return Ok(());
        };
        if titles_readable() == Some(true) {
            return Ok(());
        }
        let before: Vec<i64> = windows().iter().map(|w| w.id).collect();
        // SAFETY: a constant of the framework's.
        let prompt = unsafe { kAXTrustedCheckOptionPrompt };
        let options = CFDictionary::from_slices(&[prompt], &[CFBoolean::new(true)]);
        // SAFETY: the one option is a boolean, as it must be.
        unsafe { AXIsProcessTrustedWithOptions(Some(options.as_opaque())) };
        if prompted(&before) {
            return Ok(());
        }
        match Command::new("/usr/bin/open").arg(PANE).status() {
            Ok(status) if status.success() => Ok(()),
            _ => Err(no_pane(list())),
        }
    }

    /// Whether macOS's prompt comes up within a second and a half.
    fn prompted(before: &[i64]) -> bool {
        (0..10).any(|_| {
            std::thread::sleep(Duration::from_millis(150));
            prompt_showed(before, &windows(), i64::from(std::process::id()))
        })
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

    /// Where the app that runs as `pid` is.
    pub fn bundle_of_pid(pid: i64) -> Option<std::path::PathBuf> {
        let pid = i32::try_from(pid).ok().filter(|pid| *pid > 0)?;
        autoreleasepool(|_| {
            let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)?;
            Some(app.bundleURL()?.path()?.to_string().into())
        })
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

    /// The title of the window the user is in, of the app in front, by the Accessibility permission;
    /// None without it, and for an app that says none. For the tracker's thread alone, and never
    /// about Tilth itself, whose main thread would have to answer while a quit waits for this one.
    pub fn front_title(pid: i64) -> Result<Option<String>, Untold> {
        if !trusted() {
            REFUSED.store(0, Ordering::Relaxed);
            return Ok(None);
        }
        let Some(app) = i32::try_from(pid)
            .ok()
            // SAFETY: a function with Create in its name, about any process there is or is not.
            .and_then(|pid| unsafe { AXUIElementCreateApplication(pid) })
        else {
            return Ok(None);
        };
        // SAFETY: it is ours, by the rule above.
        let app = unsafe { CFRetained::from_raw(app) };
        let title = title_among(|window| {
            let window = ask(&app, window)?;
            // SAFETY: takes nothing.
            if CFGetTypeID(Some(&window)) != unsafe { AXUIElementGetTypeID() } {
                return Ok(String::new());
            }
            let title = ask(&window, "AXTitle")?;
            Ok(title
                .downcast_ref::<CFString>()
                .map(ToString::to_string)
                .unwrap_or_default())
        });
        let refused = match title {
            Err(Untold::Refused) => REFUSED.load(Ordering::Relaxed).saturating_add(1),
            Err(Untold::Stuck) | Ok(_) => 0,
        };
        REFUSED.store(refused, Ordering::Relaxed);
        title
    }

    /// One attribute of `element`, which must be an `AXUIElement`, or macOS's error. The app it
    /// belongs to answers on its main thread, so one that is stuck is given up on soon.
    fn ask(element: &CFType, attribute: &'static str) -> Result<CFRetained<CFType>, i32> {
        // Long enough for most browsers busy with a page; the tracker passes over a look or two at
        // one that is not done. Under the second that a quit waits for this thread.
        const PATIENCE_S: f32 = 0.8;
        const NO_VALUE: i32 = -25212;
        let mut value = None;
        // SAFETY: `element` is what these want, `value` is ours, and what is put there is a copy.
        unsafe {
            AXUIElementSetMessagingTimeout(element, PATIENCE_S);
            let attribute = CFString::from_static_str(attribute);
            match AXUIElementCopyAttributeValue(element, &attribute, &mut value) {
                0 => value.map(|v| CFRetained::from_raw(v)).ok_or(NO_VALUE),
                error => Err(error),
            }
        }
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
            // Apple's own check is there, and answers.
            assert!(tccd_allows().is_some());
            assert!(idle_s().is_some());
            if !away() {
                assert!(windows().iter().all(|w| w.id > 0 && w.pid > 0));
            }
            let _ = (front_app(), display_asleep());
            // Tilth itself is never asked, and no process has this number.
            assert!(!matches!(front_title(i64::from(i32::MAX)), Ok(Some(_))));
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

    #[test]
    fn the_list_goes_by_the_name_this_macos_gives_it() {
        use TitlesList::{Accessibility, Control, Override};
        for (major, minor, list) in [
            (13, 0, Accessibility),
            (26, 7, Accessibility),
            (27, 0, Control),
            (27, 2, Control),
            (27, 3, Override),
            (28, 0, Override),
        ] {
            assert_eq!(TitlesList::of(major, minor), list, "macOS {major}.{minor}");
        }
        assert_eq!(serde_json::json!(Control), "control");
        assert!(no_pane(Control).ends_with("Privacy & Security, Device Control and Data Access."));
    }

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
        // The place is the page's too, with the toolbar in sight or waiting above the screen: right
        // over it, or higher by a notch.
        for (y, page) in [(0.0, 0.0), (-88.0, 0.0), (-126.0, 0.0), (-126.0, 38.0)] {
            let bar = win(1, 7, "Browser", "", 0, [0.0, y, 1440.0, 88.0]);
            let page = win(2, 7, "Browser", "Lo-fi", 0, [0.0, page, 1440.0, 862.0]);
            let (at, title) = working_window(&[bar, page.clone()], 7).unwrap();
            assert_eq!((at, title.as_deref()), (page.rect, Some("Lo-fi")), "{y}");
        }
        // Two windows that fill screens one above the other: the front one is meant.
        let upper = win(1, 7, "Browser", "", 0, [0.0, -900.0, 1440.0, 900.0]);
        let lower = win(2, 7, "Browser", "Videos", 0, FULL);
        assert_eq!(
            working_window(&[upper.clone(), lower], 7),
            Some((upper.rect, None))
        );
        // A titled window elsewhere on the screen is not the one the user is in.
        let aside = win(4, 7, "Browser", "Videos", 0, [900.0, 400.0, 300.0, 300.0]);
        assert_eq!(title_below(&[toolbar.clone(), aside], 7), None);
        // A small one in front is passed over, as the crate does.
        let tip = win(5, 7, "Browser", "", 101, [0.0, 0.0, 300.0, 20.0]);
        assert_eq!(title_below(&[tip, other], 7).as_deref(), Some("Videos"));
        // Without Screen Recording no window has a title here.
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
    fn the_main_window_says_the_title_and_else_the_one_with_the_keyboard() {
        const NO_VALUE: i32 = -25212;
        type Answer = Result<&'static str, i32>;
        let title = |main: Answer, focused: Answer| {
            let mut asked = Vec::new();
            let got = title_among(|window| {
                asked.push(window);
                let answer = if window == "AXMainWindow" {
                    main
                } else {
                    focused
                };
                answer.map(String::from)
            });
            (got.map(|t| t.unwrap_or_default()), asked.len())
        };
        let ok = |t: &str| Ok(t.to_string());
        // A video that floats over the page has the keyboard: the page is what counts.
        assert_eq!(
            title(Ok("Essay - Docs"), Ok("Picture in Picture")),
            (ok("Essay - Docs"), 1)
        );
        for main in [Ok(""), Err(NO_VALUE), Err(-25205), Err(-25200)] {
            assert_eq!(title(main, Ok("Notes")), (ok("Notes"), 2), "{main:?}");
        }
        assert_eq!(title(Err(NO_VALUE), Err(NO_VALUE)), (ok(""), 2));
        // Stuck: that is told apart from no title, and there is no second wait.
        assert_eq!(
            title(Err(CANNOT_COMPLETE), Ok("Notes")),
            (Err(Untold::Stuck), 1)
        );
        assert_eq!(
            title(Err(NO_VALUE), Err(CANNOT_COMPLETE)),
            (Err(Untold::Stuck), 2)
        );
        assert_eq!(
            title(Err(API_DISABLED), Ok("Notes")),
            (Err(Untold::Refused), 1)
        );
    }

    #[test]
    fn a_permission_given_while_tilth_runs_is_seen_past_an_old_no() {
        assert!(
            given(false, || Some(true)),
            "the answer kept is from before"
        );
        assert!(!given(false, || Some(false)));
        assert!(!given(false, || None), "nobody to ask but the old answer");
        assert!(given(true, || panic!(
            "a yes is not checked: apps refuse if it is old"
        )));
    }

    #[test]
    fn a_permission_taken_away_under_a_running_tilth_is_noticed() {
        assert!(allowed(true, 0, false));
        assert!(allowed(true, 1, false), "one refusal may be the app's own");
        assert!(!allowed(true, 2, false));
        assert!(!allowed(true, u8::MAX, false));
        // macOS 27.3: the apps the user did not pick refuse for good, and the others still answer.
        assert!(allowed(true, u8::MAX, true));
        assert!(!allowed(false, 0, false) && !allowed(false, 0, true));
    }

    #[test]
    fn the_name_of_a_browser_profile_is_no_part_of_a_title() {
        let shown = |app: &str, title: &str| shown_title(app, title.to_string());
        const CHROME: &str = "/Applications/Google Chrome.app";
        for (title, is) in [
            (
                "Cats - YouTube - Google Chrome",
                "Cats - YouTube - Google Chrome",
            ),
            (
                "Cats - YouTube - Audio playing - Google Chrome - Economics",
                "Cats - YouTube - Audio playing - Google Chrome",
            ),
            (
                "Cats - YouTube - Google Chrome (Incognito)",
                "Cats - YouTube - Google Chrome",
            ),
            (
                "Tips - Google Chrome - YouTube - Google Chrome - Sam",
                "Tips - Google Chrome - YouTube - Google Chrome",
            ),
            ("New Tab", "New Tab"),
            ("", ""),
        ] {
            assert_eq!(shown(CHROME, title), is);
        }
        // A profile named after a subject would make every page count for it.
        for (app, title, is) in [
            (
                "/Applications/Brave Browser.app",
                "Cats - YouTube - Brave - Economics",
                "Cats - YouTube - Brave",
            ),
            (
                "/Applications/Chromium.app",
                "Cats - YouTube - Chromium - Economics",
                "Cats - YouTube - Chromium",
            ),
        ] {
            assert_eq!(shown(app, title), is);
        }
        // A browser whose own strings were not read keeps what it says.
        let page = "Cats - YouTube - Microsoft Edge - Sam";
        assert_eq!(shown("/Applications/Microsoft Edge.app", page), page);
        // Another browser's page that is about Chrome keeps all of its title.
        let page = "Tips - Google Chrome - YouTube";
        assert_eq!(shown("/Applications/Safari.app", page), page);
    }

    #[test]
    fn the_name_of_a_tab_group_is_no_part_of_a_title() {
        const CHROME: &str = "/Applications/Google Chrome.app";
        const EDGE: &str = "/Applications/Microsoft Edge.app";
        const VIDEO: &str = "Lo-fi beats - YouTube - Google Chrome";
        for (app, title, is) in [
            (
                CHROME,
                "Lo-fi beats - YouTube - Part of group Economics - Google Chrome",
                VIDEO,
            ),
            (
                CHROME,
                "Lo-fi beats - YouTube - Part of group Economics - Pinned - Google Chrome",
                VIDEO,
            ),
            (
                CHROME,
                "Lo-fi beats - YouTube - Part of group IB - Economics - Audio playing - Google Chrome - Economics",
                VIDEO,
            ),
            (
                CHROME,
                "Lo-fi beats - YouTube - Part of group Economics - Pinned - Audio playing - High memory usage - 800 MB - Google Chrome (Incognito)",
                VIDEO,
            ),
            (
                CHROME,
                "YouTube - Left view - Part of group Economics - Google Chrome",
                "YouTube - Left view - Google Chrome",
            ),
            // The browser's name as some languages write it, after an en dash.
            (
                CHROME,
                "YouTube - Part of group Economics \u{2013} Google Chrome Beta",
                "YouTube",
            ),
            // A group with no name says nothing of the user's.
            (
                CHROME,
                "YouTube - Part of unnamed group - Google Chrome",
                "YouTube - Part of unnamed group - Google Chrome",
            ),
            (
                "/Applications/Brave Browser.app",
                "YouTube - Part of group Economics - Brave",
                "YouTube - Brave",
            ),
            (
                EDGE,
                "YouTube - Part of group Economics - Microsoft Edge - Sam",
                "YouTube",
            ),
            (
                "/Applications/Comet.app",
                "YouTube - Part of group Economics - Pinned - Comet",
                "YouTube",
            ),
            (
                "/Applications/Safari.app",
                "Z4 - Part of group theory",
                "Z4 - Part of group theory",
            ),
        ] {
            assert_eq!(shown_title(app, title.to_string()), is, "{title}");
        }
    }

    /// What the tracker makes of a tab in a group: the group's name chooses nothing.
    #[test]
    fn a_tab_group_named_after_a_subject_or_a_site_counts_for_neither() {
        use crate::classify::{Flag, MatchOn, RuleKind, RuleRow, Sample, State, classify, usable};
        let rule = |id: &str, kind, pattern: &str, flag| RuleRow {
            id: id.into(),
            kind,
            match_on: MatchOn::Title,
            pattern: pattern.into(),
            subject_id: (kind == RuleKind::Map).then(|| "econ".to_string()),
            enabled: true,
            flag,
            sort: 0,
            deleted: false,
        };
        let rules = usable(
            &[
                rule("yt", RuleKind::Block, "- YouTube", Some(Flag::Mapped)),
                rule("reddit", RuleKind::Block, "reddit", None),
                rule("docs", RuleKind::Allow, "- Google Docs", None),
                rule("dojo", RuleKind::Allow, "RevisionDojo", None),
                rule("econ", RuleKind::Map, "Economics", None),
            ],
            &["econ".to_string()].into(),
        );
        for (title, state) in [
            (
                "Lo-fi beats - YouTube - Part of group Economics - Audio playing - Google Chrome",
                State::Distract,
            ),
            (
                "YouTube - Part of group Economics - Google Chrome - Sam",
                State::Distract,
            ),
            (
                "Economics 101 - YouTube - Part of group Fun - Google Chrome",
                State::Study,
            ),
            (
                "Nike shoes - Part of group RevisionDojo - Google Chrome",
                State::Neutral,
            ),
            (
                "Essay - Google Docs - Part of group Reddit - Google Chrome",
                State::Study,
            ),
        ] {
            let app = "/Applications/Google Chrome.app".to_string();
            let sample = Sample {
                title: shown_title(&app, title.to_string()),
                app,
                idle_s: 0,
            };
            assert_eq!(classify(&sample, &rules, 120, true).state, state, "{title}");
        }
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
