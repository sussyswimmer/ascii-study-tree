//! The apps on this computer, for the pickers in the Rules panel (CLAUDE.md 2.7 "How P5 shows
//! detection"): what the user calls each, and the key the tracker would hand to the rules for it.
//!
//! Privacy: no window title is asked for here, and nothing is kept or sent. The list goes to the
//! window that asked, which shows it and drops it.
//!
//! - **The key** is `classify::normalize_app` of what `tracker.rs` reads for that app: a Mac's
//!   bundle path, elsewhere the program's own file. An app whose file cannot be told for certain
//!   is left out, because a rule made from a wrong key would never match.
//! - **Two sources**: the apps now running with a window, then those installed. Each has a thread
//!   of its own and hands over an app as it finds it. What has come when `PATIENCE` runs out is the
//!   list, so a slow folder, or a source that fails, gives a shorter list and never an error.
//! - **Per platform** (`sys`):
//!   - macOS: NSWorkspace's running apps of the regular kind (those with a Dock icon), and the
//!     bundles in the Applications folders, by the names Finder shows.
//!   - Windows: the processes of the windows the taskbar would show, named by the program's own
//!     description, and the Start menu's shortcuts (`shortcut`), whose names win.
//!   - Linux: the X11 window manager's list of clients, and .desktop entries whose Exec is a
//!     program and not a script, since /proc names only the interpreter of a script.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::classify::normalize_app;

/// An app a rule can name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct App {
    /// What the user knows it by: "Google Chrome".
    pub name: String,
    /// What a rule on apps is matched against: "google chrome" on a Mac, "chrome" on Windows.
    pub key: String,
}

impl App {
    /// `file` is what the tracker would read for the app.
    fn new(name: &str, file: &str) -> App {
        App {
            name: name.trim().to_string(),
            key: normalize_app(file),
        }
    }
}

/// How long the list may take.
const PATIENCE: Duration = Duration::from_secs(3);
/// The most entries of folders looked at, and the most apps given.
const ENTRIES: usize = 5000;
const APPS: usize = 1000;
/// The longest pattern a rule holds (db_p5.rs), in characters.
const LONGEST: usize = 80;

/// The apps on this computer: those running with a window, then the rest, each by name. Takes up
/// to `PATIENCE`, so not on the main thread.
pub fn list() -> Vec<App> {
    let until = Instant::now() + PATIENCE;
    let running = start("apps-running", sys::running);
    let installed = start("apps-installed", sys::installed);
    merge(collect(&running, until), collect(&installed, until))
}

/// Runs a source on a thread of its own; its apps come over the channel, which closes at its end.
fn start(name: &str, source: fn(&Sender<App>)) -> mpsc::Receiver<App> {
    let (send, receive) = mpsc::channel();
    let thread = std::thread::Builder::new().name(name.to_string());
    if let Err(e) = thread.spawn(move || source(&send)) {
        eprintln!("tilth: {name} did not start: {e}");
    }
    receive
}

fn collect(from: &mpsc::Receiver<App>, until: Instant) -> Vec<App> {
    let mut apps = Vec::new();
    while apps.len() < APPS
        && let Ok(app) = from.recv_timeout(until.saturating_duration_since(Instant::now()))
    {
        apps.push(app);
    }
    apps
}

/// One list of both: running first, each half by name, one entry a key. An installed app's name is
/// the one the user sees in the Start menu or in Finder, so a running one takes it.
pub fn merge(running: Vec<App>, installed: Vec<App>) -> Vec<App> {
    let mut names: HashMap<String, String> = HashMap::new();
    for app in installed.iter().filter(|a| usable(a)) {
        names
            .entry(app.key.clone())
            .or_insert_with(|| app.name.clone());
    }
    let mut seen = HashSet::new();
    let mut list = Vec::new();
    for part in [running, installed] {
        let mut part: Vec<App> = part
            .into_iter()
            .map(|app| match names.get(&app.key) {
                Some(name) => App {
                    name: name.clone(),
                    ..app
                },
                None => app,
            })
            .filter(|app| usable(app) && seen.insert(app.key.clone()))
            .collect();
        part.sort_by_cached_key(|app| (app.name.to_lowercase(), app.key.clone()));
        list.extend(part);
    }
    list.truncate(APPS);
    list
}

/// Whether an app belongs on the list: not Tilth, not a program that only serves another, and with
/// a key that a rule can hold as one word.
fn usable(app: &App) -> bool {
    let fits = |text: &str| {
        !text.trim().is_empty()
            && text.chars().count() <= LONGEST
            && !text.contains(char::is_control)
    };
    fits(&app.name)
        && fits(&app.key)
        && !app.key.contains('|')
        && app.key != "tilth"
        && !serves(&app.name)
        && !serves(&app.key)
}

/// Whether a name is a helper's, an updater's, an uninstaller's or a crash reporter's.
fn serves(name: &str) -> bool {
    name.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .any(|word| {
            word.starts_with("uninstall")
                || word.ends_with("helper")
                || word.ends_with("updater")
                || word.starts_with("crashpad")
                || word.starts_with("crashreport")
        })
}

/// The files and bundles with the extension `ext` in `folders` and, `deep` levels down, in the
/// folders there. Links to folders are not followed, and `ENTRIES` bounds the whole walk.
pub fn find(folders: &[PathBuf], ext: &str, deep: usize) -> Vec<PathBuf> {
    fn walk(dir: &Path, ext: &str, deep: usize, left: &mut usize, found: &mut Vec<PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            if *left == 0 {
                return;
            }
            *left -= 1;
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            if path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case(ext))
            {
                found.push(path);
            } else if deep > 0 && entry.file_type().is_ok_and(|t| t.is_dir()) {
                walk(&path, ext, deep - 1, left, found);
            }
        }
    }
    let mut left = ENTRIES;
    let mut found = Vec::new();
    for folder in folders {
        walk(folder, ext, deep, &mut left, &mut found);
    }
    found
}

// ---- Windows: a Start menu shortcut ----

/// Programs that run something else, so a shortcut to one does not say which app comes up.
const HOSTS: [&str; 20] = [
    "chrome_proxy",
    "cmd",
    "conhost",
    "control",
    "cscript",
    "explorer",
    "hh",
    "java",
    "javaw",
    "mmc",
    "msedge_proxy",
    "msiexec",
    "powershell",
    "private_browsing",
    "pwsh",
    "python",
    "pythonw",
    "rundll32",
    "update",
    "wscript",
];

/// What a shortcut starts: the program's file name, and whether it is started with arguments (of
/// two shortcuts to a program, the plain one has the app's own name).
#[derive(Debug, PartialEq, Eq)]
pub struct Target {
    pub program: String,
    pub arguments: bool,
}

/// Reads a .lnk file (MS-SHLLINK) as far as its target. None when the target is not a program or
/// cannot be told: a shortcut Windows Installer resolves itself, a Store app's, a folder's, one that
/// runs another program (`HOSTS`). Squirrel's shortcuts (Discord) start
/// `Update.exe --processStart Discord.exe`, which says it.
pub fn shortcut(bytes: &[u8]) -> Option<Target> {
    const ID_LIST: u32 = 0x1;
    const LINK_INFO: u32 = 0x2;
    /// Name, relative path, working folder, arguments: strings in this order, each if its flag is on.
    const STRINGS: [u32; 4] = [0x4, 0x8, 0x10, 0x20];
    const UNICODE: u32 = 0x80;
    const DARWIN: u32 = 0x1000;

    if u32_at(bytes, 0)? != 0x4c {
        return None;
    }
    let flags = u32_at(bytes, 0x14)?;
    if flags & DARWIN != 0 {
        return None;
    }
    let mut at = 0x4c;
    if flags & ID_LIST != 0 {
        at += 2 + usize::from(u16_at(bytes, at)?);
    }
    let mut path = None;
    if flags & LINK_INFO != 0 {
        let size = usize::try_from(u32_at(bytes, at)?).ok()?;
        path = link_path(bytes.get(at..at.checked_add(size)?)?);
        at += size;
    }
    let mut strings: [Option<String>; 4] = Default::default();
    for (flag, string) in STRINGS.into_iter().zip(&mut strings) {
        if flags & flag == 0 {
            continue;
        }
        let wide = flags & UNICODE != 0;
        let length = usize::from(u16_at(bytes, at)?) * if wide { 2 } else { 1 };
        at += 2;
        let text = bytes.get(at..at + length)?;
        at += length;
        *string = if wide { utf16(text) } else { ascii(text) };
    }
    let [_, relative, _, arguments] = strings;
    let arguments = arguments.unwrap_or_default();
    let path = path.or(relative)?;
    let mut program = program_of(&path)?;
    if normalize_app(&program) == "update"
        && let Some((_, started)) = arguments.split_once("--processStart")
    {
        let started = started.trim_start_matches([' ', '=']);
        let started = match started.strip_prefix('"') {
            Some(quoted) => quoted.split('"').next(),
            None => started.split(' ').next(),
        };
        program = program_of(started?)?;
    }
    (!HOSTS.contains(&normalize_app(&program).as_str())).then(|| Target {
        program,
        arguments: !arguments.trim().is_empty(),
    })
}

/// A path's last part, when it is a program's.
fn program_of(path: &str) -> Option<String> {
    let name = path.rsplit(['\\', '/']).next()?.trim();
    (name.len() > 4 && name.to_lowercase().ends_with(".exe")).then(|| name.to_string())
}

/// The local path in a shortcut's LinkInfo, in Unicode where it has one.
fn link_path(info: &[u8]) -> Option<String> {
    let header = u32_at(info, 4)?;
    if u32_at(info, 8)? & 1 == 0 {
        return None;
    }
    let part = |field: usize, wide: bool| -> Option<String> {
        let text = info.get(usize::try_from(u32_at(info, field)?).ok()?..)?;
        if wide {
            let end = text.as_chunks::<2>().0.iter().position(|c| *c == [0, 0])?;
            utf16(&text[..end * 2])
        } else {
            ascii(&text[..text.iter().position(|&b| b == 0)?])
        }
    };
    if header >= 0x24 {
        Some(part(0x1c, true)? + &part(0x20, true)?)
    } else {
        Some(part(0x10, false)? + &part(0x18, false)?)
    }
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    let two = bytes.get(at..at.checked_add(2)?)?;
    Some(u16::from_le_bytes(two.try_into().ok()?))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    let four = bytes.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes(four.try_into().ok()?))
}

fn utf16(bytes: &[u8]) -> Option<String> {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .collect();
    String::from_utf16(&units).ok()
}

/// Text in the system's own code page, which the file does not name: read only when it is ASCII.
fn ascii(bytes: &[u8]) -> Option<String> {
    bytes
        .is_ascii()
        .then(|| String::from_utf8_lossy(bytes).into_owned())
}

// ---- Linux: a .desktop entry ----

/// An application's name and the command its Exec starts, from a .desktop file. None for one that
/// is hidden, runs in a terminal, or is no application.
pub fn desktop_entry(text: &str) -> Option<(String, String)> {
    let mut fields: HashMap<&str, &str> = HashMap::new();
    let mut inside = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            inside = line == "[Desktop Entry]";
        } else if inside && let Some((key, value)) = line.split_once('=') {
            fields.entry(key.trim()).or_insert(value.trim());
        }
    }
    let is = |key: &str| fields.get(key).is_some_and(|v| *v == "true");
    if fields.get("Type") != Some(&"Application")
        || is("NoDisplay")
        || is("Hidden")
        || is("Terminal")
    {
        return None;
    }
    let exec = fields.get("Exec")?;
    let command = match exec.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next()?,
        None => exec.split_whitespace().next()?,
    };
    (!command.is_empty()).then(|| ((*fields.get("Name").unwrap_or(&"")).into(), command.into()))
}

#[cfg(target_os = "macos")]
mod sys {
    use std::path::{Path, PathBuf};
    use std::sync::mpsc::Sender;

    use objc2::rc::autoreleasepool;
    use objc2_app_kit::{NSApplicationActivationPolicy, NSWorkspace};
    use objc2_foundation::{NSFileManager, NSString};

    use super::{App, find};

    /// The apps with a Dock icon, by their bundle, or by their name when they have none, as the
    /// tracker reads them.
    pub fn running(send: &Sender<App>) {
        autoreleasepool(|_| {
            let own = i32::try_from(std::process::id()).unwrap_or(-1);
            for app in NSWorkspace::sharedWorkspace().runningApplications().iter() {
                if app.activationPolicy() != NSApplicationActivationPolicy::Regular
                    || app.processIdentifier() == own
                {
                    continue;
                }
                let bundle = app.bundleURL().and_then(|url| url.path());
                let found = match (bundle, app.localizedName()) {
                    (Some(path), _) => {
                        let path = path.to_string();
                        App::new(&shown(&path), &path)
                    }
                    (None, Some(name)) => {
                        let name = name.to_string();
                        App::new(&name, &name)
                    }
                    (None, None) => continue,
                };
                if send.send(found).is_err() {
                    return;
                }
            }
        });
    }

    pub fn installed(send: &Sender<App>) {
        let mut folders: Vec<PathBuf> = [
            "/Applications",
            "/System/Applications",
            // Safari, which macOS 13 and later keep apart from the rest and show with them.
            "/System/Cryptexes/App/System/Applications",
        ]
        .map(PathBuf::from)
        .into();
        if let Some(home) = std::env::home_dir() {
            folders.push(home.join("Applications"));
        }
        // One level down: Utilities, and the folders some apps come in.
        for path in find(&folders, "app", 1) {
            let Some(path) = path.to_str() else { continue };
            let app = autoreleasepool(|_| App::new(&shown(path), path));
            if send.send(app).is_err() {
                return;
            }
        }
    }

    /// The name Finder shows for a bundle, in the user's language.
    fn shown(path: &str) -> String {
        let name = NSFileManager::defaultManager()
            .displayNameAtPath(&NSString::from_str(path))
            .to_string();
        // With "Show all filename extensions" on, Finder shows this one too.
        match name.strip_suffix(".app") {
            Some(stem) => stem.to_string(),
            None if name.is_empty() => Path::new(path)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default(),
            None => name,
        }
    }
}

#[cfg(windows)]
mod sys {
    use std::path::{Path, PathBuf};
    use std::ptr::{null, null_mut};
    use std::sync::mpsc::Sender;

    use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, TRUE};
    use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, GW_OWNER, GWL_EXSTYLE, GetWindow, GetWindowLongPtrW,
        GetWindowThreadProcessId, IsWindowVisible, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW,
    };
    use windows_sys::core::BOOL;

    use super::{App, find, shortcut};
    use crate::classify::normalize_app;

    /// The programs behind the windows the taskbar would show.
    pub fn running(send: &Sender<App>) {
        let mut windows: Vec<HWND> = Vec::new();
        // SAFETY: `gather` is called only during this call, with the list this call is given.
        unsafe { EnumWindows(Some(gather), &raw mut windows as LPARAM) };
        let mut seen = std::collections::HashSet::new();
        for window in windows.into_iter().filter(|&w| on_taskbar(w)) {
            let Some(pid) = process_of(window).filter(|&pid| pid != std::process::id()) else {
                continue;
            };
            let Some(path) = seen.insert(pid).then(|| path_of(pid)).flatten() else {
                continue;
            };
            let name = description(&path).unwrap_or_else(|| stem(&path));
            if send.send(App::new(&name, &path)).is_err() {
                return;
            }
        }
    }

    /// The Start menu's shortcuts, the plain ones first.
    pub fn installed(send: &Sender<App>) {
        let folders: Vec<PathBuf> = ["APPDATA", "ProgramData"]
            .iter()
            .filter_map(std::env::var_os)
            .map(|base| Path::new(&base).join(r"Microsoft\Windows\Start Menu\Programs"))
            .collect();
        let mut rest = Vec::new();
        for path in find(&folders, "lnk", 3) {
            // The system's own tools, which nobody studies in or is kept from.
            if path
                .iter()
                .any(|part| part.to_string_lossy().ends_with("Administrative Tools"))
            {
                continue;
            }
            let Some(target) = std::fs::read(&path).ok().and_then(|b| shortcut(&b)) else {
                continue;
            };
            let app = App::new(&stem(&path.to_string_lossy()), &target.program);
            if target.arguments {
                rest.push(app);
            } else if send.send(app).is_err() {
                return;
            }
        }
        for app in rest {
            let _ = send.send(app);
        }
    }

    unsafe extern "system" fn gather(window: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the list `running` lends for the length of its call.
        unsafe { (*(list as *mut Vec<HWND>)).push(window) };
        TRUE
    }

    /// Shown, not a palette or a tip, not owned by another window, and not cloaked, as the windows of
    /// Store apps that Windows has put to sleep are.
    fn on_taskbar(window: HWND) -> bool {
        // SAFETY: questions about a window, which answer with an error when it has gone.
        unsafe {
            if IsWindowVisible(window) == 0 {
                return false;
            }
            let style = GetWindowLongPtrW(window, GWL_EXSTYLE) as u32;
            let mut cloaked = 0u32;
            DwmGetWindowAttribute(
                window,
                DWMWA_CLOAKED as u32,
                (&raw mut cloaked).cast(),
                size_of::<u32>() as u32,
            );
            cloaked == 0
                && style & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) == 0
                && (style & WS_EX_APPWINDOW != 0 || GetWindow(window, GW_OWNER).is_null())
        }
    }

    /// The process a window belongs to. A Store app's window is a frame of ApplicationFrameHost's
    /// around the app's own, which the tracker looks through too.
    fn process_of(window: HWND) -> Option<u32> {
        // SAFETY: questions about windows, which answer with nothing when they have gone.
        let pid = |window: HWND| unsafe {
            let mut pid = 0;
            GetWindowThreadProcessId(window, &mut pid);
            (pid != 0).then_some(pid)
        };
        let host = pid(window)?;
        let framed = path_of(host).is_some_and(|p| normalize_app(&p) == "applicationframehost");
        if !framed {
            return Some(host);
        }
        let class = wide("Windows.UI.Core.CoreWindow");
        // SAFETY: `class` ends in a zero and outlives the call.
        let inner = unsafe { FindWindowExW(window, null_mut(), class.as_ptr(), null()) };
        (!inner.is_null()).then(|| pid(inner)).flatten()
    }

    /// A process's program, by the call the tracker's crate makes.
    fn path_of(pid: u32) -> Option<String> {
        let mut path = [0u16; 1024];
        let mut length = path.len() as u32;
        // SAFETY: `path` holds `length` units, and the handle is closed once.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let read = QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                path.as_mut_ptr(),
                &mut length,
            );
            CloseHandle(process);
            if read == 0 {
                return None;
            }
        }
        String::from_utf16(path.get(..length as usize)?).ok()
    }

    /// The description a program carries in its file ("Google Chrome").
    fn description(path: &str) -> Option<String> {
        let file = wide(path);
        // SAFETY: `file` ends in a zero, and `info` has the size Windows asked for.
        let info = unsafe {
            let size = GetFileVersionInfoSizeW(file.as_ptr(), null_mut());
            let mut info = vec![0u8; size as usize];
            let read = size > 0
                && GetFileVersionInfoW(file.as_ptr(), 0, size, info.as_mut_ptr().cast()) != 0;
            read.then_some(info)?
        };
        let language = value(&info, r"\VarFileInfo\Translation", 1)?;
        let at = |i: usize| language.get(i).copied();
        let key = format!(
            r"\StringFileInfo\{:04x}{:04x}\FileDescription",
            at(0)?,
            at(1)?
        );
        let text = String::from_utf16(&value(&info, &key, 2)?).ok()?;
        let text = text.trim_matches(['\0', ' ']);
        (!text.is_empty()).then(|| text.to_string())
    }

    /// A value of a file's version block in 16-bit units; its length is given in units of `unit`
    /// bytes (bytes for the languages, characters for a text).
    fn value(info: &[u8], key: &str, unit: usize) -> Option<Vec<u16>> {
        let key = wide(key);
        let mut start = null_mut();
        let mut length = 0u32;
        // SAFETY: Windows answers with a place inside `info` and its length there; each unit is read
        // whatever its alignment.
        unsafe {
            if VerQueryValueW(info.as_ptr().cast(), key.as_ptr(), &mut start, &mut length) == 0
                || start.is_null()
            {
                return None;
            }
            let units = length as usize * unit / 2;
            Some(
                (0..units)
                    .map(|i| start.cast::<u16>().add(i).read_unaligned())
                    .collect(),
            )
        }
    }

    fn stem(path: &str) -> String {
        let stem = Path::new(path).file_stem();
        stem.map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default()
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_program_is_found_and_described() {
            let own = path_of(std::process::id()).expect("this process");
            assert!(own.to_lowercase().ends_with(".exe"), "{own}");
            let shell = std::env::var("SystemRoot").unwrap() + r"\explorer.exe";
            assert!(description(&shell).is_some_and(|d| !d.is_empty()));
        }
    }
}

#[cfg(target_os = "linux")]
mod sys {
    use std::io::Read;
    use std::path::{Path, PathBuf};
    use std::sync::mpsc::Sender;

    use xcb::{Xid, x};

    use super::{App, desktop_entry, find};
    use crate::classify::normalize_app;

    /// Programs a .desktop entry starts another app through.
    const LAUNCHERS: [&str; 8] = [
        "bash",
        "dbus-launch",
        "env",
        "flatpak",
        "java",
        "sh",
        "snap",
        "xdg-open",
    ];

    pub fn running(send: &Sender<App>) {
        // No display, no window manager: no windows.
        let _ = clients(send);
    }

    /// The windows the X11 window manager knows of: the program of each, as the tracker's crate reads
    /// it, and the class it gives itself for a name. Their titles are not asked for.
    fn clients(send: &Sender<App>) -> Option<()> {
        if std::env::var_os("DISPLAY").is_none_or(|d| d.is_empty()) {
            return None;
        }
        let (conn, _) = xcb::Connection::connect(None).ok()?;
        let atom = |name: &[u8]| {
            let cookie = conn.send_request(&x::InternAtom {
                only_if_exists: true,
                name,
            });
            let atom = conn.wait_for_reply(cookie).ok()?.atom();
            (!atom.is_none()).then_some(atom)
        };
        let read = |window: x::Window, property: x::Atom| {
            let cookie = conn.send_request(&x::GetProperty {
                delete: false,
                window,
                property,
                r#type: x::ATOM_ANY,
                long_offset: 0,
                long_length: 1024,
            });
            conn.wait_for_reply(cookie).ok()
        };
        let (list, pid) = (atom(b"_NET_CLIENT_LIST")?, atom(b"_NET_WM_PID")?);
        let root = conn.get_setup().roots().next()?.root();
        let windows = read(root, list).filter(|r| r.format() == 32)?;
        for &window in windows.value::<x::Window>() {
            let process = read(window, pid)
                .filter(|r| r.format() == 32)
                .and_then(|r| r.value::<u32>().first().copied());
            if process == Some(std::process::id()) {
                continue;
            }
            let class = read(window, x::ATOM_WM_CLASS)
                .filter(|r| r.format() == 8)
                .map(|r| String::from_utf8_lossy(r.value::<u8>()).into_owned())
                .and_then(|c| c.split('\0').rfind(|s| !s.is_empty()).map(str::to_string));
            let file = process
                .and_then(|p| std::fs::read_link(format!("/proc/{p}/exe")).ok())
                .map(|p| p.to_string_lossy().into_owned())
                .or_else(|| class.clone());
            let Some(file) = file else { continue };
            let name = class.unwrap_or_else(|| normalize_app(&file));
            if send.send(App::new(&name, &file)).is_err() {
                break;
            }
        }
        Some(())
    }

    pub fn installed(send: &Sender<App>) {
        let set = |key| std::env::var_os(key).filter(|v| !v.is_empty());
        let own = set("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::home_dir().map(|home| home.join(".local/share")));
        let shared = set("XDG_DATA_DIRS").unwrap_or_else(|| "/usr/local/share:/usr/share".into());
        let folders: Vec<PathBuf> = own
            .into_iter()
            .chain(std::env::split_paths(&shared))
            .map(|dir| dir.join("applications"))
            .collect();
        for path in find(&folders, "desktop", 1) {
            let found = std::fs::read_to_string(path)
                .ok()
                .and_then(|text| desktop_entry(&text))
                .and_then(|(name, command)| Some((name, program(&command)?)));
            if let Some((name, file)) = found
                && send.send(App::new(&name, &file.to_string_lossy())).is_err()
            {
                return;
            }
        }
    }

    /// The file /proc would name for a command, if it is a program: links followed, and no script,
    /// whose process is its interpreter's.
    fn program(command: &str) -> Option<PathBuf> {
        let file = if command.contains('/') {
            PathBuf::from(command)
        } else {
            std::env::split_paths(&std::env::var_os("PATH")?)
                .map(|dir| dir.join(command))
                .find(|p| p.is_file())?
        };
        let file = file.canonicalize().ok()?;
        (is_program(&file) && !LAUNCHERS.contains(&normalize_app(&file.to_string_lossy()).as_str()))
            .then_some(file)
    }

    fn is_program(file: &Path) -> bool {
        let mut start = [0u8; 4];
        std::fs::File::open(file)
            .and_then(|mut f| f.read_exact(&mut start))
            .is_ok_and(|()| start == *b"\x7fELF")
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_script_is_no_program() {
            let own = std::env::current_exe().unwrap();
            assert!(is_program(&own));
            assert_eq!(program(own.to_str().unwrap()), own.canonicalize().ok());
            let script = std::env::temp_dir().join(format!("tilth-{}.sh", uuid::Uuid::now_v7()));
            std::fs::write(&script, "#!/bin/sh\n").unwrap();
            assert_eq!(program(script.to_str().unwrap()), None);
            std::fs::remove_file(&script).unwrap();
            assert_eq!(program("env"), None, "it starts another");
            assert_eq!(program("no-such-program-here"), None);
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
mod sys {
    use super::App;
    use std::sync::mpsc::Sender;

    pub fn running(_: &Sender<App>) {}
    pub fn installed(_: &Sender<App>) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(name: &str, key: &str) -> App {
        App {
            name: name.into(),
            key: key.into(),
        }
    }

    #[test]
    fn the_key_is_the_trackers() {
        for (name, file, key) in [
            (
                "Google Chrome",
                "/Applications/Google Chrome.app",
                "google chrome",
            ),
            (
                "Google Chrome",
                r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                "chrome",
            ),
            (" Discord ", "Discord.exe", "discord"),
            ("Firefox", "/usr/lib/firefox/firefox", "firefox"),
        ] {
            assert_eq!(App::new(name, file), app(name.trim(), key));
        }
    }

    #[test]
    fn running_come_first_and_each_once_by_name() {
        let list = merge(
            vec![
                app("Notes", "notes"),
                app("Windows Explorer", "explorer"),
                app("arc", "arc"),
                app("Notes", "notes"),
            ],
            vec![
                app("Zotero", "zotero"),
                app("File Explorer", "explorer"),
                app("Anki", "anki"),
                app("Notes", "notes"),
                app("Anki again", "anki"),
            ],
        );
        assert_eq!(
            list,
            [
                app("arc", "arc"),
                app("File Explorer", "explorer"),
                app("Notes", "notes"),
                app("Anki", "anki"),
                app("Zotero", "zotero"),
            ]
        );
        assert_eq!(merge(vec![], vec![]), []);
    }

    #[test]
    fn what_serves_another_app_and_tilth_are_left_out() {
        for (name, key) in [
            ("Tilth", "tilth"),
            ("Steam Client WebHelper", "steamwebhelper"),
            ("Discord Helper (Renderer)", "discord helper (renderer)"),
            ("Uninstall Zoom", "installer"),
            ("Zoom Updater", "zoomupdater"),
            ("", "nameless"),
            ("Nameless", ""),
            ("Bar", "a|b"),
            ("Bell", "be\u{7}ll"),
            ("Long", &"x".repeat(81)),
        ] {
            assert_eq!(merge(vec![app(name, key)], vec![]), [], "{name}");
        }
        for name in ["Update Notes", "Helpers of Oz", "Tilth Farm"] {
            assert_eq!(merge(vec![], vec![app(name, "x")]).len(), 1, "{name}");
        }
    }

    #[test]
    fn a_source_that_is_late_or_fails_gives_a_shorter_list() {
        fn slow(send: &Sender<App>) {
            let _ = send.send(app("First", "first"));
            std::thread::sleep(Duration::from_secs(5));
            let _ = send.send(app("Late", "late"));
        }
        fn broken(send: &Sender<App>) {
            let _ = send.send(app("One", "one"));
            // As a panic would: gone before it was done.
        }
        let began = Instant::now();
        let until = began + Duration::from_millis(200);
        let (slow, broken) = (start("t", slow), start("t", broken));
        assert_eq!(collect(&slow, until), [app("First", "first")]);
        assert_eq!(collect(&broken, until), [app("One", "one")], "it had come");
        assert!(began.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn this_computers_list_holds_together() {
        let began = Instant::now();
        let list = list();
        assert!(began.elapsed() < PATIENCE + Duration::from_secs(1));
        let mut keys = HashSet::new();
        for app in &list {
            assert!(usable(app) && keys.insert(&app.key), "{app:?}");
            assert_eq!(normalize_app(&app.key), app.key);
        }
        if cfg!(target_os = "macos") {
            assert!(list.iter().any(|a| a.key == "calendar"), "{list:?}");
        }
    }

    #[test]
    fn folders_are_walked_to_a_depth() {
        let dir = std::env::temp_dir().join(format!("tilth-apps-{}", uuid::Uuid::now_v7()));
        for bundle in [
            "Chess.app/Contents/Helper.app",
            "Utilities/Terminal.app",
            "a/b/Deep.app",
            ".hidden/Secret.app",
        ] {
            std::fs::create_dir_all(dir.join(bundle)).unwrap();
        }
        std::fs::write(dir.join("notes.txt"), "").unwrap();
        let folders = [dir.join("nowhere"), dir.clone()];
        let mut found = find(&folders, "app", 1);
        found.sort();
        assert_eq!(
            found,
            [dir.join("Chess.app"), dir.join("Utilities/Terminal.app")],
            "nothing inside a bundle, nothing hidden, nothing deeper"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A .lnk file as Windows writes one: an ID list, a LinkInfo with the path (in Unicode too when
    /// `wide`), then the strings.
    fn lnk(path: Option<&str>, wide: bool, relative: Option<&str>, args: Option<&str>) -> Vec<u8> {
        let mut flags = 0x81u32;
        let mut rest = vec![3, 0, 9, 9, 9];
        if let Some(path) = path {
            flags |= 0x2;
            let header: u32 = if wide { 0x24 } else { 0x1c };
            let ansi: Vec<u8> = path
                .chars()
                .map(|c| if c.is_ascii() { c as u8 } else { b'?' })
                .chain([0])
                .collect();
            let suffix = header + ansi.len() as u32;
            let unicode = suffix + 1;
            let units: Vec<u8> = path
                .encode_utf16()
                .chain([0, 0])
                .flat_map(u16::to_le_bytes)
                .collect();
            let end = unicode + if wide { units.len() as u32 } else { 0 };
            let mut fields = vec![end, header, 1, 0, header, 0, suffix];
            if wide {
                fields.extend([unicode, end - 2]);
            }
            rest.extend(fields.into_iter().flat_map(u32::to_le_bytes));
            rest.extend(ansi);
            rest.push(0);
            if wide {
                rest.extend(units);
            }
        }
        for (flag, text) in [(0x8, relative), (0x20, args)] {
            if let Some(text) = text {
                flags |= flag;
                rest.extend((text.encode_utf16().count() as u16).to_le_bytes());
                rest.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
            }
        }
        let mut file = vec![0u8; 0x4c];
        file[0] = 0x4c;
        file[0x14..0x18].copy_from_slice(&flags.to_le_bytes());
        file.extend(rest);
        file
    }

    #[test]
    fn a_shortcut_says_which_program_it_starts() {
        let target = |program: &str, arguments| {
            Some(Target {
                program: program.into(),
                arguments,
            })
        };
        let chrome = r"C:\Program Files\Google\Chrome\Application\chrome.exe";
        assert_eq!(
            shortcut(&lnk(Some(chrome), false, None, None)),
            target("chrome.exe", false)
        );
        assert_eq!(
            shortcut(&lnk(Some(chrome), true, None, Some("--profile=Work"))),
            target("chrome.exe", true)
        );
        assert_eq!(
            shortcut(&lnk(Some(r"C:\应用\微信.exe"), true, None, None)),
            target("微信.exe", false)
        );
        assert_eq!(
            shortcut(&lnk(None, false, Some(r"..\..\Office\WINWORD.EXE"), None)),
            target("WINWORD.EXE", false),
            "by the relative path when there is no other"
        );
        // Discord, installed by Squirrel.
        let update = r"C:\Users\sam\AppData\Local\Discord\Update.exe";
        for args in [
            "--processStart Discord.exe",
            "--processStart \"Discord.exe\" --process-start-args x",
        ] {
            assert_eq!(
                shortcut(&lnk(Some(update), true, None, Some(args))),
                target("Discord.exe", true)
            );
        }
    }

    #[test]
    fn a_shortcut_that_does_not_say_is_passed_over() {
        let none = |bytes: &[u8]| assert_eq!(shortcut(bytes), None);
        none(&lnk(Some(r"C:\x\Update.exe"), true, None, None));
        none(&lnk(
            Some(r"C:\Windows\System32\cmd.exe"),
            true,
            None,
            Some("/k x.bat"),
        ));
        none(&lnk(
            Some(r"C:\x\chrome_proxy.exe"),
            true,
            None,
            Some("--app-id=1"),
        ));
        none(&lnk(Some(r"C:\x\private_browsing.exe"), true, None, None));
        none(&lnk(Some(r"C:\x\readme.txt"), true, None, None));
        none(&lnk(Some(r"C:\x\.exe"), true, None, None));
        none(&lnk(None, true, None, None));
        let mut advertised = lnk(Some(r"C:\Windows\Installer\x\icon.exe"), true, None, None);
        advertised[0x15] |= 0x10;
        none(&advertised);
        // Cut short anywhere, or with lengths that point outside: nothing read, no panic.
        let whole = lnk(Some(r"C:\x\app.exe"), true, Some("app.exe"), Some("-x"));
        for end in 0..whole.len() {
            none(&whole[..end]);
        }
        for at in 0x4c..whole.len() {
            let mut broken = whole.clone();
            broken[at] = 0xff;
            let _ = shortcut(&broken);
        }
        none(b"not a shortcut at all, only text that is long enough to be taken for one, or so it seems");
    }

    #[test]
    fn a_desktop_entry_gives_its_name_and_command() {
        let entry =
            |text: &str| desktop_entry(&format!("[Desktop Entry]\nType=Application\n{text}"));
        let is = |name: &str, command: &str| Some((name.to_string(), command.to_string()));
        assert_eq!(
            entry(
                "Name=Firefox\nName[de]=Feuerfuchs\nExec=firefox %u\n[Desktop Action new]\nName=New Window\nExec=other"
            ),
            is("Firefox", "firefox")
        );
        assert_eq!(
            entry("Name = Zotero\nExec = \"/opt/my apps/zotero\" -url %U"),
            is("Zotero", "/opt/my apps/zotero")
        );
        for hidden in [
            "NoDisplay=true",
            "Hidden=true",
            "Terminal=true",
            "Type=Link",
        ] {
            let text = format!("[Desktop Entry]\n{hidden}\nType=Application\nName=x\nExec=x");
            assert_eq!(desktop_entry(&text), None, "{hidden}");
        }
        assert_eq!(entry("Name=x"), None);
        assert_eq!(entry("Name=x\nExec="), None);
        assert_eq!(desktop_entry(""), None);
    }
}
