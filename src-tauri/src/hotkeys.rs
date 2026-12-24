//! Global hotkeys (CLAUDE.md 2.8 "Hotkeys"): Start/Stop focus, Open garden and Toggle widget.
//!
//! Two halves:
//! - **Pure**: what a hotkey's text may be (`parse`), how it is written on each system
//!   (`Keys::text`), and the table of the three actions with the order a change goes through
//!   (`Table::change`, `Table::load`). The system and the save are passed in, so the tests fake
//!   them.
//! - **The system**: `Plugin`, over tauri-plugin-global-shortcut. Its calls hop to the main
//!   thread and wait for it, so `Table` is only ever changed on the main thread (a synchronous
//!   command, or `run_on_main_thread`): a lock held elsewhere while waiting for the main thread
//!   could deadlock.
//!
//! Rules:
//! - A hotkey is a letter, a digit, a function key or a named key, with at least one of Ctrl,
//!   Alt and Win (Ctrl, Opt and Cmd on macOS). A function key may stand alone. Shift may be
//!   added to any of them. Punctuation and the number pad are not offered: their keys move
//!   between keyboard layouts.
//! - It is registered before it is saved. One that another action has, or that the system
//!   refuses, is not saved, and the old one keeps working.
//! - On Windows a Ctrl+Alt combination that types a character on one of the user's keyboard
//!   layouts is refused, because AltGr is Ctrl+Alt there.
//! - One refused at launch stays saved with its problem beside it.
//! - The system keeps a held combination from every window, Tilth's own page included, so all of
//!   them are let go while Settings records one (`Table::pause`) and taken back after
//!   (`Table::resume`).

use serde::Serialize;
use tauri::{AppHandle, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// What a hotkey does, in the order Settings lists them.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Toggle,
    Open,
    Widget,
}

pub const ACTIONS: [Action; 3] = [Action::Toggle, Action::Open, Action::Widget];

/// The settings that hold the hotkeys start with this. They change through `set_hotkey` only.
pub const KEY_PREFIX: &str = "hotkey.";

pub const BAD_ACTION: &str = "That is not a hotkey Tilth has.";
/// The system refused the combination because another app holds it.
pub const TAKEN: &str = "Another app is using it.";
/// The system refused it for another reason.
pub const REFUSED: &str = "This computer does not allow it.";

#[cfg(target_os = "macos")]
pub const BAD_KEYS: &str = "Use a letter, digit, function key or named key with Cmd, Ctrl or Opt.";
#[cfg(not(target_os = "macos"))]
pub const BAD_KEYS: &str = "Use a letter, digit, function key or named key with Ctrl, Alt or Win.";

impl Action {
    pub fn parse(action: &str) -> Result<Action, String> {
        match action {
            "toggle" => Ok(Action::Toggle),
            "open" => Ok(Action::Open),
            "widget" => Ok(Action::Widget),
            _ => Err(BAD_ACTION.to_string()),
        }
    }

    /// The setting that holds its keys.
    pub fn setting(self) -> &'static str {
        match self {
            Action::Toggle => "hotkey.toggle",
            Action::Open => "hotkey.open",
            Action::Widget => "hotkey.widget",
        }
    }

    /// Its name, as Settings shows it.
    pub fn name(self) -> &'static str {
        match self {
            Action::Toggle => "Start/Stop focus",
            Action::Open => "Open garden",
            Action::Widget => "Toggle widget",
        }
    }

    /// Its keys until the user sets them.
    pub fn default_keys(self) -> &'static str {
        match self {
            Action::Toggle if cfg!(target_os = "macos") => "Cmd+Opt+G",
            Action::Toggle => "Ctrl+Alt+G",
            Action::Open | Action::Widget => "",
        }
    }

    fn index(self) -> usize {
        self as usize
    }
}

/// A hotkey that may be registered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Keys {
    ctrl: bool,
    alt: bool,
    shift: bool,
    /// Win, or Cmd on macOS.
    cmd: bool,
    key: Key,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Key {
    /// 'A' to 'Z' or '0' to '9'.
    Char(char),
    /// 1 to 24.
    Function(u8),
    /// An index into `NAMED`.
    Named(usize),
}

/// The named keys: as Tilth writes them, and the other names they may be typed by (the browser's
/// `KeyboardEvent.code`), lowercase.
const NAMED: [(&str, &[&str]); 14] = [
    ("Space", &[]),
    ("Tab", &[]),
    ("Enter", &["return"]),
    ("Backspace", &[]),
    ("Insert", &[]),
    ("Delete", &[]),
    ("Home", &[]),
    ("End", &[]),
    ("PageUp", &[]),
    ("PageDown", &[]),
    ("Up", &["arrowup"]),
    ("Down", &["arrowdown"]),
    ("Left", &["arrowleft"]),
    ("Right", &["arrowright"]),
];

fn parse_key(name: &str) -> Option<Key> {
    let lower = name.to_lowercase();
    // The browser's codes ("KeyG", "Digit1") as well as the plain names.
    let plain = lower
        .strip_prefix("key")
        .or_else(|| lower.strip_prefix("digit"))
        .unwrap_or(&lower);
    let mut chars = plain.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        return c
            .is_ascii_alphanumeric()
            .then(|| Key::Char(c.to_ascii_uppercase()));
    }
    if let Some(n) = lower.strip_prefix('f')
        && !n.starts_with(['0', '+'])
        && let Ok(n) = n.parse::<u8>()
    {
        return (1..=24).contains(&n).then_some(Key::Function(n));
    }
    NAMED
        .iter()
        .position(|(name, also)| name.to_lowercase() == lower || also.contains(&lower.as_str()))
        .map(Key::Named)
}

/// Reads a hotkey's text ("Ctrl+Alt+G", modifiers first, any letter case). None when it is not
/// one that may be registered.
pub fn parse(text: &str) -> Option<Keys> {
    let mut parts: Vec<&str> = text.split('+').map(str::trim).collect();
    let mut keys = Keys {
        ctrl: false,
        alt: false,
        shift: false,
        cmd: false,
        key: parse_key(parts.pop()?)?,
    };
    for part in parts {
        let held = match part.to_lowercase().as_str() {
            "ctrl" | "control" => &mut keys.ctrl,
            "alt" | "opt" | "option" => &mut keys.alt,
            "shift" => &mut keys.shift,
            "win" | "cmd" | "command" | "super" | "meta" => &mut keys.cmd,
            _ => return None,
        };
        // The same modifier twice is a mistake.
        if std::mem::replace(held, true) {
            return None;
        }
    }
    let alone = matches!(keys.key, Key::Function(_));
    (alone || keys.ctrl || keys.alt || keys.cmd).then_some(keys)
}

impl Keys {
    fn key_name(self) -> String {
        match self.key {
            Key::Char(c) => c.to_string(),
            Key::Function(n) => format!("F{n}"),
            Key::Named(i) => NAMED[i].0.to_string(),
        }
    }

    /// How it is written and saved: "Ctrl+Alt+Shift+Win+G", or "Cmd+Ctrl+Opt+Shift+G" on macOS.
    pub fn text(self) -> String {
        self.text_for(cfg!(target_os = "macos"))
    }

    fn text_for(self, mac: bool) -> String {
        let mods = if mac {
            [
                (self.cmd, "Cmd"),
                (self.ctrl, "Ctrl"),
                (self.alt, "Opt"),
                (self.shift, "Shift"),
            ]
        } else {
            [
                (self.ctrl, "Ctrl"),
                (self.alt, "Alt"),
                (self.shift, "Shift"),
                (self.cmd, "Win"),
            ]
        };
        self.joined(mods)
    }

    /// As tauri-plugin-global-shortcut reads it.
    fn accelerator(self) -> String {
        self.joined([
            (self.ctrl, "Control"),
            (self.alt, "Alt"),
            (self.shift, "Shift"),
            (self.cmd, "Super"),
        ])
    }

    fn joined(self, mods: [(bool, &str); 4]) -> String {
        let mut out = String::new();
        for (_, name) in mods.iter().filter(|(held, _)| *held) {
            out.push_str(name);
            out.push('+');
        }
        out + &self.key_name()
    }
}

/// Registers and lets go of hotkeys.
pub trait System {
    /// Err with what the row says when the system refuses it.
    fn register(&self, action: Action, keys: Keys) -> Result<(), String>;
    fn unregister(&self, keys: Keys);
}

/// One action's row.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub action: Action,
    /// As saved, "" for unset.
    pub keys: String,
    /// Why the saved keys do not work, or null when they do (or are unset).
    pub problem: Option<String>,
    /// What the system holds for it.
    #[serde(skip)]
    held: Option<Keys>,
    /// Let go while a hotkey is recorded, to be taken back.
    #[serde(skip)]
    paused: Option<Keys>,
}

/// The three hotkeys as they stand.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Table {
    rows: [Row; 3],
}

impl Default for Table {
    /// Nothing set or held: before the garden is open.
    fn default() -> Self {
        Table {
            rows: ACTIONS.map(|action| Row {
                action,
                keys: String::new(),
                problem: None,
                held: None,
                paused: None,
            }),
        }
    }
}

impl Table {
    pub fn rows(&self) -> &[Row; 3] {
        &self.rows
    }

    /// The other action that has these keys.
    fn owner(&self, keys: Keys, but: Action) -> Option<Action> {
        self.rows
            .iter()
            .find(|r| r.action != but && parse(&r.keys) == Some(keys))
            .map(|r| r.action)
    }

    /// Takes the saved hotkeys (`saved(setting)`, None for the default) and registers each. What
    /// was held before is let go first, so it can run again after an import.
    pub fn load(&mut self, system: &impl System, saved: impl Fn(&str) -> Option<String>) {
        for row in &mut self.rows {
            if let Some(held) = row.held.take() {
                system.unregister(held);
            }
            row.keys.clear();
            row.problem = None;
            row.paused = None;
        }
        for action in ACTIONS {
            let text = saved(action.setting()).unwrap_or_else(|| action.default_keys().to_string());
            let (held, problem) = match parse(&text) {
                _ if text.is_empty() => (None, None),
                None => (None, Some(BAD_KEYS.to_string())),
                Some(keys) => match self.owner(keys, action) {
                    Some(other) => (None, Some(taken_by(other))),
                    None => match system.register(action, keys) {
                        Ok(()) => (Some(keys), None),
                        Err(problem) => (None, Some(problem)),
                    },
                },
            };
            let row = &mut self.rows[action.index()];
            row.keys = text;
            row.held = held;
            row.problem = problem;
        }
    }

    /// Changes one hotkey; "" unsets it. The new keys are registered first, then saved, then the
    /// old ones are let go; a refusal or a failed save leaves everything as it was.
    pub fn change(
        &mut self,
        system: &impl System,
        action: Action,
        text: &str,
        save: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        let keys = match text.trim() {
            "" => None,
            text => Some(parse(text).ok_or(BAD_KEYS)?),
        };
        if let Some(other) = keys.and_then(|k| self.owner(k, action)) {
            return Err(taken_by(other));
        }
        let held = self.rows[action.index()].held;
        // Setting the same keys again is how a hotkey refused at launch is tried once more.
        let fresh = keys.filter(|k| held != Some(*k));
        if let Some(fresh) = fresh {
            system.register(action, fresh)?;
        }
        let text = keys.map(Keys::text).unwrap_or_default();
        if let Err(e) = save(&text) {
            if let Some(fresh) = fresh {
                system.unregister(fresh);
            }
            return Err(e);
        }
        if let Some(old) = held.filter(|h| keys != Some(*h)) {
            system.unregister(old);
        }
        let row = &mut self.rows[action.index()];
        row.keys = text;
        row.held = keys;
        row.problem = None;
        row.paused = None;
        Ok(())
    }

    /// Lets go of every hotkey, so that the page hears the keys as they are recorded and none of
    /// them does what it does. The rows still show them.
    pub fn pause(&mut self, system: &impl System) {
        for row in &mut self.rows {
            if let Some(held) = row.held.take() {
                system.unregister(held);
                row.paused = Some(held);
            }
        }
    }

    /// Takes back what `pause` let go of; nothing when nothing is paused. Says whether a row
    /// changed: one that another app has taken meanwhile stays saved with its problem, as at
    /// launch.
    pub fn resume(&mut self, system: &impl System) -> bool {
        let mut lost = false;
        for row in &mut self.rows {
            if let Some(keys) = row.paused.take() {
                match system.register(row.action, keys) {
                    Ok(()) => row.held = Some(keys),
                    Err(problem) => {
                        row.problem = Some(problem);
                        lost = true;
                    }
                }
            }
        }
        lost
    }
}

fn taken_by(other: Action) -> String {
    format!("{} already uses it.", other.name())
}

/// The real thing. `press` runs on the main thread, once for each press.
pub struct Plugin<'a> {
    pub app: &'a AppHandle,
    pub press: fn(&AppHandle<Wry>, Action),
}

impl System for Plugin<'_> {
    fn register(&self, action: Action, keys: Keys) -> Result<(), String> {
        if let Some(typed) = typed_by(keys) {
            return Err(types(&typed));
        }
        let press = self.press;
        self.app
            .global_shortcut()
            .on_shortcut(keys.accelerator().as_str(), move |app, _, event| {
                if event.state == ShortcutState::Pressed {
                    // On X11 this is the plugin's own thread.
                    let to = app.clone();
                    let _ = app.run_on_main_thread(move || press(&to, action));
                }
            })
            .map_err(|e| {
                let e = e.to_string();
                eprintln!("tilth: a hotkey was refused: {e}");
                refusal(&e).to_string()
            })
    }

    fn unregister(&self, keys: Keys) {
        let let_go = || {
            self.app
                .global_shortcut()
                .unregister(keys.accelerator().as_str())
        };
        let mut done = let_go();
        // On X11 global-hotkey 0.8 only queues the ungrab, and the key stays swallowed until its
        // next request that waits for an answer. Letting go again is one: it asks for the
        // keyboard first, and is not an error there. Elsewhere it would be.
        if cfg!(target_os = "linux") {
            done = done.and_then(|()| let_go());
        }
        if let Err(e) = done {
            eprintln!("tilth: a hotkey was not let go: {e}");
        }
    }
}

/// What the row says for a combination that types something.
fn types(text: &str) -> String {
    format!("On this keyboard it types {text}.")
}

/// Windows: what the keys type on any keyboard layout the user has installed. There AltGr is Ctrl
/// and Alt together, so a hotkey on Ctrl+Alt+G would take AltGr+G from every app, and that is how
/// a Hungarian or Czech keyboard types "]".
#[cfg(windows)]
fn typed_by(keys: Keys) -> Option<String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayoutList, HKL};
    let Key::Char(c) = keys.key else {
        return None;
    };
    if !(keys.ctrl && keys.alt) || keys.cmd {
        return None;
    }
    let mut layouts: [HKL; 32] = [std::ptr::null_mut(); 32];
    // SAFETY: the count is the array's own.
    let n = unsafe { GetKeyboardLayoutList(layouts.len() as i32, layouts.as_mut_ptr()) };
    layouts
        .iter()
        .take(usize::try_from(n).unwrap_or(0))
        .find_map(|&layout| altgr_types(layout, c, keys.shift))
}

#[cfg(not(windows))]
fn typed_by(_keys: Keys) -> Option<String> {
    None
}

/// What AltGr (with Shift) and the letter or digit key `c` type on one layout.
#[cfg(windows)]
fn altgr_types(
    layout: windows_sys::Win32::UI::Input::KeyboardAndMouse::HKL,
    c: char,
    shift: bool,
) -> Option<String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        ToUnicodeEx, VK_CONTROL, VK_MENU, VK_SHIFT,
    };
    const DOWN: u8 = 0x80;
    // Leaves the keyboard's own state alone, so a half-typed accent is not lost.
    const LOOK_ONLY: u32 = 1 << 2;
    let mut state = [0u8; 256];
    state[usize::from(VK_CONTROL)] = DOWN;
    state[usize::from(VK_MENU)] = DOWN;
    if shift {
        state[usize::from(VK_SHIFT)] = DOWN;
    }
    let mut out = [0u16; 8];
    // SAFETY: the state is the 256 bytes the call reads and the length is the buffer's own.
    // A letter's or digit's virtual key is its ASCII code.
    let n = unsafe {
        ToUnicodeEx(
            u32::from(c),
            0,
            state.as_ptr(),
            out.as_mut_ptr(),
            out.len() as i32,
            LOOK_ONLY,
            layout,
        )
    };
    // Below 0 is an accent waiting for its letter, with the accent itself in the buffer.
    let n = if n < 0 { 1 } else { n as usize };
    let text = String::from_utf16_lossy(&out[..n.min(out.len())]);
    let text = text.trim_matches(|c: char| c.is_control() || c.is_whitespace());
    (!text.is_empty()).then(|| text.to_string())
}

/// What the row says for the plugin's error. The plugin passes on only the text of
/// global-hotkey's `AlreadyRegistered`.
fn refusal(error: &str) -> &'static str {
    if error.to_lowercase().contains("already registered") {
        TAKEN
    } else {
        REFUSED
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use tauri_plugin_global_shortcut::Shortcut;

    /// A system that holds hotkeys and refuses the ones another app has.
    #[derive(Default)]
    struct Fake {
        held: RefCell<Vec<(Action, String)>>,
        elsewhere: Vec<&'static str>,
    }

    impl System for Fake {
        fn register(&self, action: Action, keys: Keys) -> Result<(), String> {
            let text = keys.text_for(false);
            if self.elsewhere.contains(&text.as_str()) {
                return Err(TAKEN.to_string());
            }
            assert!(!self.held.borrow().iter().any(|(_, k)| *k == text));
            self.held.borrow_mut().push((action, text));
            Ok(())
        }

        fn unregister(&self, keys: Keys) {
            let text = keys.text_for(false);
            let before = self.held.borrow().len();
            self.held.borrow_mut().retain(|(_, k)| *k != text);
            assert_eq!(self.held.borrow().len(), before - 1, "{text} was not held");
        }
    }

    impl Fake {
        fn holds(&self) -> Vec<(Action, String)> {
            self.held.borrow().clone()
        }
    }

    fn text(s: &str) -> Option<String> {
        parse(s).map(|k| k.text_for(false))
    }

    #[test]
    fn a_hotkey_needs_a_key_and_a_modifier() {
        for (typed, kept) in [
            ("Ctrl+Alt+G", "Ctrl+Alt+G"),
            ("alt + control + g", "Ctrl+Alt+G"),
            ("Shift+Ctrl+KeyT", "Ctrl+Shift+T"),
            ("Alt+Digit1", "Alt+1"),
            ("Win+Space", "Win+Space"),
            ("Cmd+Opt+G", "Alt+Win+G"),
            ("Ctrl+ArrowUp", "Ctrl+Up"),
            ("Ctrl+Return", "Ctrl+Enter"),
            ("Ctrl+pagedown", "Ctrl+PageDown"),
            ("F9", "F9"),
            ("Shift+F5", "Shift+F5"),
            ("Ctrl+F24", "Ctrl+F24"),
            ("Ctrl+F", "Ctrl+F"),
        ] {
            assert_eq!(text(typed).as_deref(), Some(kept), "{typed}");
        }
        for typed in [
            "",
            "+",
            "G",
            "Shift+G",
            "Space",
            "Ctrl",
            "Ctrl+Alt",
            "Ctrl+",
            "Ctrl++",
            "Ctrl+G+Alt",
            "Ctrl+Ctrl+G",
            "Ctrl+Escape",
            "Ctrl+,",
            "Ctrl+Numpad1",
            "F0",
            "F25",
            "F01",
            "F+1",
            "Ctrl+é",
            "Hyper+G",
            "Ctrl+Key",
            "Ctrl+GG",
        ] {
            assert_eq!(text(typed), None, "{typed:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_character_the_keyboard_types_is_left_to_it() {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            KLF_NOTELLSHELL, LoadKeyboardLayoutW,
        };
        let on = |id: &str, c: char| {
            let wide: Vec<u16> = id.encode_utf16().chain([0]).collect();
            // SAFETY: a layout's id as text, with its closing zero.
            let layout = unsafe { LoadKeyboardLayoutW(wide.as_ptr(), KLF_NOTELLSHELL) };
            assert!(!layout.is_null(), "{id}");
            altgr_types(layout, c, false)
        };
        // Hungarian and Czech, German's "@", then US English, which types nothing with AltGr.
        assert_eq!(on("0000040e", 'G').as_deref(), Some("]"));
        assert_eq!(on("00000405", 'G').as_deref(), Some("]"));
        assert_eq!(on("00000407", 'Q').as_deref(), Some("@"));
        assert_eq!(on("00000407", 'G'), None);
        assert_eq!(on("00000409", 'G'), None);
        // Hungarian is among this thread's layouts now, so the default is refused, and one that
        // is not on Ctrl+Alt is not.
        assert_eq!(typed_by(parse("Ctrl+Alt+G").unwrap()).as_deref(), Some("]"));
        assert_eq!(typed_by(parse("Ctrl+Shift+G").unwrap()), None);
        assert_eq!(typed_by(parse("Ctrl+Alt+F9").unwrap()), None);
    }

    #[test]
    fn each_system_writes_it_its_own_way_and_reads_it_back() {
        let keys = parse("Shift+Win+Alt+Ctrl+F3").unwrap();
        assert_eq!(keys.text_for(false), "Ctrl+Alt+Shift+Win+F3");
        assert_eq!(keys.text_for(true), "Cmd+Ctrl+Opt+Shift+F3");
        assert_eq!(parse(&keys.text_for(true)), Some(keys));
        assert_eq!(parse("Cmd+Opt+G").unwrap().text_for(true), "Cmd+Opt+G");
    }

    #[test]
    fn the_plugin_reads_every_key_tilth_offers() {
        let named = NAMED.iter().map(|(name, _)| name.to_string());
        let chars = ('A'..='Z').chain('0'..='9').map(String::from);
        let functions = (1..=24).map(|n| format!("F{n}"));
        for key in named.chain(chars).chain(functions) {
            let keys = parse(&format!("Ctrl+Alt+Shift+Win+{key}")).unwrap();
            let read: Shortcut = keys
                .accelerator()
                .parse()
                .unwrap_or_else(|e| panic!("{key}: {e}"));
            assert_eq!(read.mods.iter().count(), 4, "{key}");
        }
    }

    #[test]
    fn the_defaults_take_one_combination() {
        let system = Fake::default();
        let mut table = Table::default();
        table.load(&system, |_| None);
        assert_eq!(system.holds().len(), 1);
        assert_eq!(system.holds()[0].0, Action::Toggle);
        assert_eq!(table.rows()[0].keys, Action::Toggle.default_keys());
        assert_eq!(table.rows()[1].keys, "");
        assert!(table.rows().iter().all(|r| r.problem.is_none()));
    }

    #[test]
    fn a_change_registers_saves_then_lets_the_old_one_go() {
        let system = Fake::default();
        let mut table = Table::default();
        table.load(&system, |_| None);
        let saved = RefCell::new(String::new());
        table
            .change(&system, Action::Toggle, "alt+shift+f", |text| {
                // Both are held while the save runs.
                assert_eq!(system.holds().len(), 2);
                *saved.borrow_mut() = text.to_string();
                Ok(())
            })
            .unwrap();
        assert_eq!(*saved.borrow(), "Alt+Shift+F");
        assert_eq!(
            system.holds(),
            [(Action::Toggle, "Alt+Shift+F".to_string())]
        );
        // Unset.
        table
            .change(&system, Action::Toggle, " ", |text| {
                assert_eq!(text, "");
                Ok(())
            })
            .unwrap();
        assert!(system.holds().is_empty());
        assert_eq!(table.rows()[0].keys, "");
    }

    #[test]
    fn a_refusal_leaves_the_old_one_working() {
        let system = Fake {
            elsewhere: vec!["Ctrl+Alt+T"],
            ..Fake::default()
        };
        let mut table = Table::default();
        table.load(&system, |key| {
            (key == "hotkey.widget").then(|| "Ctrl+Alt+W".to_string())
        });
        let (before, held) = (table.clone(), system.holds());
        let unsaved = |_: &str| -> Result<(), String> { panic!("not saved") };
        for (keys, says) in [
            ("Ctrl+Alt+T", TAKEN),
            ("Ctrl+Alt+W", "Toggle widget already uses it."),
            ("T", BAD_KEYS),
        ] {
            let e = table.change(&system, Action::Toggle, keys, unsaved);
            assert_eq!(e.unwrap_err(), says);
            assert_eq!((&table, system.holds()), (&before, held.clone()));
        }
        // A save that fails rolls the registration back.
        let e = table.change(&system, Action::Toggle, "Ctrl+Alt+Y", |_| {
            Err("The disk is full.".to_string())
        });
        assert_eq!(e.unwrap_err(), "The disk is full.");
        assert_eq!((&table, system.holds()), (&before, held.clone()));
        let e = table.change(&system, Action::Toggle, "", |_| Err("No.".to_string()));
        assert!(e.is_err());
        assert_eq!((&table, system.holds()), (&before, held));
    }

    #[test]
    fn one_refused_at_launch_stays_saved_and_can_be_tried_again() {
        let mut system = Fake {
            elsewhere: vec!["Ctrl+Alt+K"],
            ..Fake::default()
        };
        let mut table = Table::default();
        let saved = |key: &str| match key {
            "hotkey.toggle" => Some("Ctrl+Alt+K".to_string()),
            "hotkey.open" => Some("Ctrl+Alt+O".to_string()),
            _ => Some("Alt+Ctrl+O".to_string()),
        };
        table.load(&system, saved);
        let rows = table.rows();
        assert_eq!(
            (rows[0].keys.as_str(), rows[0].problem.as_deref()),
            ("Ctrl+Alt+K", Some(TAKEN))
        );
        assert_eq!(rows[1].problem, None);
        assert_eq!(
            rows[2].problem.as_deref(),
            Some("Open garden already uses it.")
        );
        assert_eq!(system.holds(), [(Action::Open, "Ctrl+Alt+O".to_string())]);
        // The other app has quit.
        system.elsewhere.clear();
        table
            .change(&system, Action::Toggle, "Ctrl+Alt+K", |_| Ok(()))
            .unwrap();
        assert_eq!(table.rows()[0].problem, None);
        assert_eq!(system.holds().len(), 2);
        // The same keys again change nothing.
        table
            .change(&system, Action::Toggle, "Ctrl+Alt+K", |_| Ok(()))
            .unwrap();
        assert_eq!(system.holds().len(), 2);
        // Loading again (after an import) lets go of what was held.
        table.load(&system, saved);
        assert_eq!(system.holds().len(), 2);
    }

    #[test]
    fn recording_lets_every_hotkey_go_and_takes_them_back() {
        let mut system = Fake::default();
        let mut table = Table::default();
        table.load(&system, |key| {
            (key == "hotkey.widget").then(|| "Ctrl+Alt+W".to_string())
        });
        let (before, held) = (table.clone(), system.holds());
        assert_eq!(held.len(), 2);
        // Cancelled. Twice over changes nothing.
        table.pause(&system);
        table.pause(&system);
        assert!(system.holds().is_empty(), "the page hears every key");
        assert_eq!(table.rows()[2].keys, "Ctrl+Alt+W", "the rows still say so");
        assert!(!table.resume(&system) && !table.resume(&system));
        assert_eq!((&table, system.holds()), (&before, held.clone()));

        // Another row's keys, recorded: refused by name, and all work as before.
        table.pause(&system);
        let e = table.change(&system, Action::Toggle, "Ctrl+Alt+W", |_| Ok(()));
        assert_eq!(e.unwrap_err(), "Toggle widget already uses it.");
        table.resume(&system);
        assert_eq!((&table, system.holds()), (&before, held));

        // New keys: the old ones do not come back.
        table.pause(&system);
        table
            .change(&system, Action::Toggle, "Ctrl+Alt+Y", |_| Ok(()))
            .unwrap();
        table.resume(&system);
        let now = [
            (Action::Toggle, "Ctrl+Alt+Y".to_string()),
            (Action::Widget, "Ctrl+Alt+W".to_string()),
        ];
        assert_eq!(system.holds(), now);

        // Unset, and another app takes the other one while they are free.
        table.pause(&system);
        table
            .change(&system, Action::Toggle, "", |_| Ok(()))
            .unwrap();
        system.elsewhere.push("Ctrl+Alt+W");
        assert!(table.resume(&system));
        assert!(system.holds().is_empty());
        assert_eq!(table.rows()[0].problem, None);
        assert_eq!(table.rows()[2].keys, "Ctrl+Alt+W");
        assert_eq!(table.rows()[2].problem.as_deref(), Some(TAKEN));
    }

    #[test]
    fn saved_text_that_is_no_hotkey_is_kept_with_its_problem() {
        let system = Fake::default();
        let mut table = Table::default();
        table.load(&system, |_| Some("G".to_string()));
        assert!(system.holds().is_empty());
        assert_eq!(table.rows()[1].keys, "G");
        assert_eq!(table.rows()[1].problem.as_deref(), Some(BAD_KEYS));
    }

    #[test]
    fn the_row_says_who_has_it() {
        assert_eq!(refusal("HotKey already registered: HotKey {..}"), TAKEN);
        assert_eq!(refusal("Unknown VKCode for F24"), REFUSED);
    }

    #[test]
    fn rows_cross_as_the_contract_says() {
        let system = Fake::default();
        let mut table = Table::default();
        table.load(&system, |_| Some(String::new()));
        assert_eq!(
            serde_json::to_value(table.rows()).unwrap(),
            serde_json::json!([
                { "action": "toggle", "keys": "", "problem": null },
                { "action": "open", "keys": "", "problem": null },
                { "action": "widget", "keys": "", "problem": null },
            ])
        );
    }
}
