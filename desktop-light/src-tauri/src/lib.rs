mod auth;
mod locale;
mod save;
mod scanner;
mod state;

use state::LightState;
use tauri::Manager;

#[tauri::command]
fn get_app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .manage(LightState::default())
        .setup(auth::initialize_deep_links)
        .invoke_handler(tauri::generate_handler![
            auth::begin_login,
            save::choose_save_file,
            save::discover_save_file,
            auth::get_auth_state,
            locale::get_default_locale,
            get_app_version,
            scanner::scan_and_sync,
            auth::sign_out,
        ])
        .run(tauri::generate_context!())
        .expect("Chronum Light could not start");
}
