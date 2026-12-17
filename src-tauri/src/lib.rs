mod commands;
mod doc;
mod model;
mod sidecar;
mod watcher;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(watcher::WatchState::default())
        .invoke_handler(tauri::generate_handler![
            commands::ping,
            commands::sidecar_hello,
            commands::doc_new,
            commands::doc_open,
            commands::doc_save,
            commands::watch_set,
            commands::watch_stop,
            commands::data_refresh,
            commands::export_pptx,
            commands::demo_path,
        ])
        .setup(|_app| {
            // 默认不再自动打开 devtools：启动即开 devtools 会造成首屏明显卡顿。
            // 需要时设环境变量 HUOBAN_DEVTOOLS=1 再启动。
            #[cfg(debug_assertions)]
            if std::env::var("HUOBAN_DEVTOOLS").ok().as_deref() == Some("1") {
                use tauri::Manager;
                if let Some(window) = _app.get_webview_window("main") {
                    window.open_devtools();
                }
            }
            let _ = _app;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running 活板");
}
