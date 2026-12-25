#[cfg(target_os = "macos")]
pub mod appkit;
pub mod apps;
pub mod backup;
pub mod classify;
pub mod commands;
pub mod db;
pub mod desktop;
pub mod engine;
pub mod growth;
pub mod hotkeys;
pub mod import;
pub mod linklock;
pub mod linkpipe;
pub mod linksetup;
pub mod lockin;
pub mod mac;
pub mod nativehost;
pub mod notify;
pub mod plants;
pub mod seen;
pub mod stats;
pub mod streak;
pub mod tracker;
pub mod tray;
pub mod visitors;
pub mod widget;

use tauri::{Manager, RunEvent};

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Must be the first plugin. Two copies on one tilth.db would fight over the running session
    // (a second copy's launch closes the first's open session), so a second launch hands over
    // to the first, which comes to the front, and exits.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        desktop::launched_again(app, &args);
    }));
    #[cfg(target_os = "macos")]
    let builder = desktop::before_build(builder);
    let commands = commands();
    let app = builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .arg(desktop::HIDDEN_ARG)
                .build(),
        )
        // The main window only: the widget keeps its own place and the overlay has none.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(desktop::window_parts())
                .with_filter(|label| label == desktop::MAIN)
                .build(),
        )
        .on_window_event(desktop::on_window_event)
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            claim_garden(&dir);
            // Closes a session left open by a quit or a crash, and makes the day's backup. A garden
            // that cannot be opened leaves its file as it is: the app runs with it shut, and the
            // window says why and offers a way back (backup.rs).
            let state = AppState::open(&dir, commands::now_ms())?;
            // Lock-in events show or hide the overlay window, then every event goes to the
            // windows.
            state.set_sink(Box::new(lockin::OverlaySink::new(
                app.handle().clone(),
                Box::new(commands::TauriSink(app.handle().clone())),
            )));
            app.manage(state);
            app.manage(commands::spawn_ticker(app.handle().clone()));
            // Looks at the foreground window every 5 s while `tracker.on` is on.
            app.manage(tracker::spawn(app.handle().clone()));
            // The tray, hotkeys and widget, then the main window unless started `--hidden`.
            desktop::setup(app.handle());
            // Hears the browser's extension. After the hotkeys and the widget, which it uses.
            linksetup::refresh(&dir);
            app.manage(linklock::spawn(app.handle()));
            #[cfg(unix)]
            if let Err(e) = quit_on_signals(app.handle().clone()) {
                eprintln!("tilth: a kill or a logout will skip the last tick: {e}");
            }
            Ok(())
        })
        .invoke_handler(move |invoke| {
            let app = invoke.message.webview_ref().app_handle().clone();
            let may_change = desktop::may_change(invoke.message.command());
            let known = commands(invoke);
            // The tray shows subjects, goals and the session, so any change may be one to it.
            if may_change {
                desktop::poke(&app);
            }
            known
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    #[cfg(target_os = "macos")]
    let app = {
        let mut app = app;
        desktop::before_run(&mut app);
        app
    };
    app.run(|app, event| match event {
        RunEvent::Exit => {
            // No sample lands after the last tick.
            tracker::stop(app);
            commands::shutdown(app);
            desktop::quitting(app);
        }
        // Opening Tilth again on macOS (the Dock, Finder) starts no second copy: the system
        // tells this one.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => desktop::open_garden(app, false),
        _ => {}
    });
}

/// Every command (CLAUDE.md 3.2).
fn commands() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        commands::get_garden,
        commands::create_section,
        commands::rename_section,
        commands::delete_section,
        commands::create_subject,
        commands::update_subject,
        commands::archive_subject,
        commands::delete_subject,
        commands::merge_subjects,
        commands::reorder,
        commands::start_session,
        commands::stop_session,
        commands::get_settings,
        commands::set_setting,
        commands::list_trash,
        commands::restore,
        commands::list_rules,
        commands::create_rule,
        commands::update_rule,
        commands::delete_rule,
        commands::reorder_rules,
        commands::list_inbox,
        commands::resolve_inbox,
        commands::lockin_respond,
        commands::lockin_state,
        commands::lockin_drawn,
        linklock::ipc::get_link,
        linklock::ipc::link_do,
        linklock::ipc::set_up_link,
        commands::get_stats,
        commands::export_json,
        commands::save_csv,
        commands::mark_seen,
        commands::get_whats_new,
        commands::check_import,
        commands::import_json,
        commands::get_recovery,
        commands::recover,
        commands::ask_titles,
        commands::list_apps,
        commands::restart_app,
        desktop::ipc::get_desktop,
        desktop::ipc::set_hotkey,
        desktop::ipc::record_hotkey,
        desktop::ipc::set_autostart,
        desktop::ipc::set_widget,
        desktop::ipc::toggle_focus,
        desktop::ipc::open_garden,
        desktop::ipc::quit_app,
    ]
}

/// The second guard against two copies on one garden. The single-instance plugin is the first,
/// but on Linux it needs a D-Bus session bus and, without one, lets a second copy launch, whose
/// setup would close the first copy's open session. A second copy finds this lock held and
/// exits before it touches the database.
fn claim_garden(dir: &std::path::Path) {
    match lock_garden(dir) {
        Ok(Some(file)) => {
            // Kept open, and so held, until the process ends.
            std::mem::forget(file);
        }
        Ok(None) => {
            eprintln!("tilth: Tilth is already running.");
            std::process::exit(0);
        }
        // A folder that cannot be locked (some network drives) must not keep the garden shut.
        Err(e) => {
            eprintln!(
                "tilth: the garden could not be locked, so a second copy is not kept out: {e}"
            );
        }
    }
}

/// Locks `tilth.lock` in `dir`: the open file that holds the lock, or None when another holds
/// it. The lock is the operating system's (flock on unix, LockFileEx on Windows), so a crash or
/// a kill lets it go.
fn lock_garden(dir: &std::path::Path) -> std::io::Result<Option<std::fs::File>> {
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("tilth.lock"))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

/// On unix a kill, a logout or a shutdown ends the app with SIGTERM (and Ctrl+C in a terminal with
/// SIGINT), which Tauri does not turn into `RunEvent::Exit`, so the last tick
/// (`commands::shutdown`) would be skipped. Each now asks the app to exit as a quit does. A
/// second signal while that runs ends the process at once. SIGHUP is left alone, so `nohup`
/// still keeps the app running when its terminal closes.
#[cfg(unix)]
fn quit_on_signals(app: tauri::AppHandle) -> std::io::Result<()> {
    use std::io::{Read, Write};
    use std::os::unix::net::UnixStream;
    use std::sync::OnceLock;

    // The numbers kill(1) gives them, the same on Linux and macOS: INT, TERM.
    const SIGNALS: [i32; 2] = [2, 15];
    static WAKE: OnceLock<UnixStream> = OnceLock::new();

    let (mut wait, wake) = UnixStream::pair()?;
    wake.set_nonblocking(true)?;
    if WAKE.set(wake).is_err() {
        return Ok(());
    }
    for signal in SIGNALS {
        // SAFETY: the action is async-signal-safe: an atomic load and one write(2) of one byte to
        // a non-blocking socket. It neither allocates nor takes a lock.
        unsafe {
            signal_hook_registry::register(signal, || {
                if let Some(mut wake) = WAKE.get() {
                    let _ = wake.write(&[1]);
                }
            })?;
        }
    }
    std::thread::spawn(move || {
        let mut byte = [0u8];
        if wait.read(&mut byte).is_ok_and(|n| n == 1) {
            app.exit(0);
        }
        if wait.read(&mut byte).is_ok_and(|n| n == 1) {
            std::process::exit(1);
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::lock_garden;

    #[test]
    fn one_copy_holds_the_garden_until_it_lets_go() {
        let dir = std::env::temp_dir().join(format!("tilth-lock-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = lock_garden(&dir)
            .unwrap()
            .expect("the first copy gets the lock");
        assert!(
            lock_garden(&dir).unwrap().is_none(),
            "a second copy is kept out"
        );
        drop(first);
        assert!(
            lock_garden(&dir).unwrap().is_some(),
            "free again once the first is gone"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
