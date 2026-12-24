//! Setting up the browser's half of the link lock (CLAUDE.md 2.15): the extension's files, which
//! the user loads into the browser by hand until it is in the browsers' stores, and the note that
//! tells each browser which program answers the extension (`nativehost.rs`).
//!
//! - Nothing is written until the user asks for it (`set_up`). After that each launch puts right
//!   what a new version or a moved app has made old (`refresh`).
//! - All of it is the user's own: the extension in the app data folder, and the notes where
//!   browsers look for those of one user. On a Mac and Linux that is a file in the folder of each
//!   browser that has one; on Windows a registry key for each browser, all naming one file. The
//!   uninstaller removes the keys (installer/hooks.nsh).
//! - Chrome, Edge, Brave and Chromium. Safari and Firefox have no such extension.

use std::path::{Path, PathBuf};

use serde_json::json;

/// What the extension calls the host (`extension/worker.js`).
pub const HOST_NAME: &str = "com.tilth.app";
/// The extension's id, which follows from the key in its manifest (`npm run check:link`).
const EXTENSION: &str = "ancjjjnjhjpdjpbbhbeoceehfkcabobj";
/// In the app data folder. The user sees its name.
const FOLDER: &str = "Tilth link lock";

const FILES: [(&str, &[u8]); 5] = [
    (
        "manifest.json",
        include_bytes!("../../extension/manifest.json"),
    ),
    ("worker.js", include_bytes!("../../extension/worker.js")),
    ("link.js", include_bytes!("../../extension/link.js")),
    ("icon-32.png", include_bytes!("../../extension/icon-32.png")),
    (
        "icon-128.png",
        include_bytes!("../../extension/icon-128.png"),
    ),
];

const NO_BROWSER: &str = "Tilth found no Chrome, Edge or Brave for this user.";

/// The version of the extension this app has, as its manifest says it.
pub fn version() -> String {
    serde_json::from_slice::<serde_json::Value>(FILES[0].1)
        .ok()
        .and_then(|manifest| Some(manifest["version"].as_str()?.to_string()))
        .unwrap_or_default()
}

/// Writes the files and the notes. Gives the extension's folder, for the user to load.
pub fn set_up(dir: &Path) -> Result<PathBuf, String> {
    let folder = dir.join(FOLDER);
    write_files(&folder).map_err(not_set_up)?;
    let note = note(&std::env::current_exe().map_err(not_set_up)?);
    if register(dir, &note, true).map_err(not_set_up)? {
        Ok(folder)
    } else {
        Err(NO_BROWSER.to_string())
    }
}

/// Puts right what an earlier version, or this app somewhere else, has written. Nothing where
/// the lock was never set up.
pub fn refresh(dir: &Path) {
    let folder = dir.join(FOLDER);
    if !folder.exists() {
        return;
    }
    let done = write_files(&folder)
        .and_then(|()| std::env::current_exe())
        .and_then(|exe| register(dir, &note(&exe), false));
    if let Err(e) = done {
        eprintln!("tilth: the link lock's files were not brought up to date: {e}");
    }
}

fn not_set_up(e: std::io::Error) -> String {
    format!("The link lock was not set up ({e}).")
}

fn write_files(folder: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(folder)?;
    for (name, bytes) in FILES {
        write(&folder.join(name), bytes)?;
    }
    Ok(())
}

/// Leaves a file that is right already as it is.
fn write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if std::fs::read(path).is_ok_and(|there| there == bytes) {
        return Ok(());
    }
    std::fs::write(path, bytes)
}

/// What a browser reads about the host.
fn note(exe: &Path) -> Vec<u8> {
    let note = json!({
        "name": HOST_NAME,
        "description": "Tilth link lock",
        "path": exe,
        "type": "stdio",
        "allowed_origins": [format!("chrome-extension://{EXTENSION}/")],
    });
    serde_json::to_vec_pretty(&note).unwrap_or_default()
}

/// The folders each browser keeps for one user, under the system's folder for such.
#[cfg(target_os = "macos")]
const BROWSERS: [&str; 4] = [
    "Google/Chrome",
    "Microsoft Edge",
    "BraveSoftware/Brave-Browser",
    "Chromium",
];
#[cfg(all(unix, not(target_os = "macos")))]
const BROWSERS: [&str; 4] = [
    "google-chrome",
    "microsoft-edge",
    "BraveSoftware/Brave-Browser",
    "chromium",
];

/// Tells the browsers about the host: with `all` every browser there is, else only those told
/// before. Says whether there was one.
#[cfg(unix)]
fn register(_dir: &Path, note: &[u8], all: bool) -> std::io::Result<bool> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let base = if cfg!(target_os = "macos") {
        home.map(|h| h.join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| home.map(|h| h.join(".config")))
    };
    let base = base.ok_or(std::io::ErrorKind::NotFound)?;
    let mut any = false;
    for browser in BROWSERS {
        any |= tell(&base.join(browser), note, all)?;
    }
    Ok(any)
}

#[cfg(unix)]
fn tell(browser: &Path, note: &[u8], all: bool) -> std::io::Result<bool> {
    let hosts = browser.join("NativeMessagingHosts");
    let file = hosts.join(format!("{HOST_NAME}.json"));
    if !(file.exists() || all && browser.is_dir()) {
        return Ok(false);
    }
    std::fs::create_dir_all(&hosts)?;
    write(&file, note)?;
    Ok(true)
}

/// The keys browsers read on Windows. The uninstaller has the same list.
#[cfg(any(windows, test))]
const KEYS: [&str; 4] = [
    r"Software\Google\Chrome\NativeMessagingHosts",
    r"Software\Microsoft\Edge\NativeMessagingHosts",
    r"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts",
    r"Software\Chromium\NativeMessagingHosts",
];

#[cfg(windows)]
fn register(dir: &Path, note: &[u8], all: bool) -> std::io::Result<bool> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW};
    let file = dir.join(format!("{HOST_NAME}.json"));
    if !(all || file.exists()) {
        return Ok(false);
    }
    write(&file, note)?;
    let value: Vec<u16> = file.as_os_str().encode_wide().chain([0]).collect();
    for key in KEYS {
        let key: Vec<u16> = format!(r"{key}\{HOST_NAME}")
            .encode_utf16()
            .chain([0])
            .collect();
        // SAFETY: both texts end in a zero, and the size is the value's own in bytes. The key is
        // made when it is not there, and its default value (a null name) is set.
        let error = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                std::ptr::null(),
                REG_SZ,
                value.as_ptr().cast(),
                (value.len() * 2) as u32,
            )
        };
        if error != 0 {
            return Err(std::io::Error::from_raw_os_error(error as i32));
        }
    }
    Ok(true)
}

/// Shows the folder in Finder, or whatever shows folders here, to be dragged into the browser.
pub fn reveal(folder: &Path) {
    let mut show = if cfg!(target_os = "macos") {
        let mut show = std::process::Command::new("/usr/bin/open");
        show.arg("-R").arg(folder);
        show
    } else if cfg!(windows) {
        let mut show = std::process::Command::new("explorer.exe");
        show.arg("/select,").arg(folder);
        show
    } else {
        let mut show = std::process::Command::new("xdg-open");
        show.arg(folder.parent().unwrap_or(folder));
        show
    };
    // Waited for on a thread of its own, so that it leaves nothing behind.
    std::thread::spawn(move || {
        if let Err(e) = show.status() {
            eprintln!("tilth: the folder could not be shown: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tilth-setup-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_extension_is_written_whole_and_only_once() {
        let folder = temp().join(FOLDER);
        write_files(&folder).unwrap();
        for (name, bytes) in FILES {
            assert_eq!(std::fs::read(folder.join(name)).unwrap(), bytes, "{name}");
        }
        let at = |name: &str| {
            let file = std::fs::metadata(folder.join(name)).unwrap();
            file.modified().unwrap()
        };
        let before = at("link.js");
        std::fs::write(folder.join("worker.js"), "old").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        write_files(&folder).unwrap();
        assert_eq!(at("link.js"), before, "what is right stays as it is");
        assert_eq!(std::fs::read(folder.join("worker.js")).unwrap(), FILES[1].1);
        assert!(!version().is_empty());
    }

    #[test]
    fn the_note_lets_in_tilths_extension_and_no_other() {
        let note: serde_json::Value =
            serde_json::from_slice(&note(Path::new("/Applications/Tilth \"2\".app/tilth")))
                .unwrap();
        assert_eq!(note["name"], HOST_NAME);
        assert_eq!(note["type"], "stdio");
        assert_eq!(note["path"], "/Applications/Tilth \"2\".app/tilth");
        let origins = note["allowed_origins"].as_array().unwrap();
        assert_eq!(
            origins,
            &[json!(format!("chrome-extension://{EXTENSION}/"))]
        );
        assert_eq!(EXTENSION.len(), 32);
    }

    #[cfg(unix)]
    #[test]
    fn only_a_browser_that_is_there_is_told() {
        let base = temp();
        let chrome = base.join("Google/Chrome");
        assert!(!tell(&chrome, b"{}", true).unwrap(), "no such browser");
        assert!(!chrome.exists());
        std::fs::create_dir_all(&chrome).unwrap();
        assert!(
            !tell(&chrome, b"{}", false).unwrap(),
            "never set up, so a launch writes nothing"
        );
        assert!(tell(&chrome, b"{}", true).unwrap());
        let file = chrome.join("NativeMessagingHosts/com.tilth.app.json");
        assert!(tell(&chrome, b"{\"path\":\"moved\"}", false).unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), b"{\"path\":\"moved\"}");
        // Taken away by the user: a launch does not bring it back.
        std::fs::remove_file(&file).unwrap();
        assert!(!tell(&chrome, b"{}", false).unwrap());
    }

    #[test]
    fn the_uninstaller_clears_the_same_keys() {
        let hooks = include_str!("../installer/hooks.nsh");
        for key in KEYS {
            let line = format!(r#"DeleteRegKey HKCU "{key}\{HOST_NAME}""#);
            assert!(hooks.contains(&line), "{line}");
        }
    }
}
