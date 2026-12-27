// TileCropper desktop entry point: registers the official dialog, fs and store plugins.
use std::time::Duration;
use tauri::{WebviewWindow, WebviewWindowBuilder};

/// Main window label; must match tauri.conf.json and capabilities/default.json.
const MAIN_WINDOW_LABEL: &str = "main";

/// Browser arguments applied to every build:
/// - `--disable-features=...`: wry defaults on Windows;
/// - `--disable-gpu --use-angle=swiftshader --enable-unsafe-swiftshader`: render WebGL through
///   SwiftShader and keep composition in software. On some machines the D3D11/ANGLE hardware path
///   stalls during WebGL initialization (blank window), and with GPU composition enabled native
///   `<select>` dropdowns open invisibly. Software composition keeps dropdowns visible and makes
///   canvas panning and node dragging smooth; the preview and export workloads are small.
const BASE_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-gpu --use-angle=swiftshader --enable-unsafe-swiftshader";

/// Builds the WebView2 browser arguments.
/// Debug builds only: when TILECROPPER_DEBUG_PORT is numeric, append a remote debugging port for
/// automated acceptance scripts; TILECROPPER_DEBUG_EXTRA_ARGS appends extra flags (for example
/// `--no-sandbox` in restricted automation sessions). Release builds never open a debug port.
#[cfg(debug_assertions)]
fn browser_args() -> String {
    let mut args = String::from(BASE_BROWSER_ARGS);
    if let Ok(port) = std::env::var("TILECROPPER_DEBUG_PORT") {
        let port = port.trim();
        if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) {
            args.push_str(&format!(" --remote-debugging-port={port}"));
            if let Ok(extra) = std::env::var("TILECROPPER_DEBUG_EXTRA_ARGS") {
                let extra = extra.trim();
                if !extra.is_empty() {
                    args.push(' ');
                    args.push_str(extra);
                }
            }
        }
    }
    args
}

#[cfg(not(debug_assertions))]
fn browser_args() -> String {
    String::from(BASE_BROWSER_ARGS)
}

/// Called once the frontend script starts running: shows the main window.
/// The window is created with `visible: false` so the first frame the user sees is the
/// boot splash instead of an empty background.
#[tauri::command]
fn ui_ready(window: WebviewWindow) {
    let _ = window.show();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .invoke_handler(tauri::generate_handler![ui_ready])
        .setup(|app| {
            // The main window is created here rather than by Tauri config because Tauri 2.13.1
            // does not forward additionalBrowserArgs to windows created from config.
            let windows = &app.config().app.windows;
            let main_cfg = windows
                .iter()
                .find(|w| w.label == MAIN_WINDOW_LABEL)
                .or_else(|| windows.first())
                .ok_or_else(|| "tauri.conf.json is missing the main window config".to_string())?;

            let builder = WebviewWindowBuilder::from_config(app.handle(), main_cfg)?;
            let win = builder.additional_browser_args(&browser_args()).build()?;
            // Fallback: if the frontend never calls ui_ready, show the window after 6 seconds.
            let fallback = win.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(6));
                let _ = fallback.show();
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to start TileCropper");
}
