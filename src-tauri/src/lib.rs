pub mod commands;
pub mod db;
pub mod growth;

use tauri::{Manager, RunEvent};

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Must be the first plugin. Two copies on one tilth.db would fight over the running session
    // (a second copy's launch closes the first's open session), so a second launch hands over
    // to the first, which comes to the front, and exits.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    builder
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let now = commands::now_ms();
            // Fails with "Could not open the garden: <reason>" and leaves the file as it is; Tauri
            // reports a setup error as "Failed to setup app: ...". Recovery is P7.
            let mut db = db::Db::open(&dir.join("tilth.db"), now)?;
            // A session left open by a quit or a crash ends with the points it had earned.
            db.close_open_sessions(now)?;
            app.manage(AppState::new(db));
            app.manage(commands::spawn_ticker(app.handle().clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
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
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                commands::shutdown(app);
            }
        });
}
