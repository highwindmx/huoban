mod appstate;
mod commands;
mod doc;
mod model;
mod recover;
mod sidecar;
mod watcher;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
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
            commands::source_preview,
            commands::source_import,
            commands::data_refresh_table,
            commands::run_content_script,
            commands::font_subset,
            commands::list_system_fonts,
            commands::export_pptx,
            commands::export_pdf_headless,
            commands::save_files,
            commands::reveal_path,
            commands::display_info,
            commands::presenter_open,
            commands::presenter_update,
            commands::presenter_close,
            commands::presenter_self_close,
            commands::present_fullscreen,
            commands::window_register,
            commands::window_unregister,
            commands::window_list,
            commands::window_boot_doc,
            commands::window_send_doc,
            commands::window_focus,
            commands::doc_open_window,
            commands::demo_path,
            commands::set_custom_titlebar,
            commands::win_minimize,
            commands::win_toggle_maximize,
            commands::win_close,
            appstate::app_state_load,
            appstate::app_state_save,
            appstate::recent_load,
            appstate::recent_save,
            recover::recover_save,
            recover::recover_list,
            recover::recover_load,
            recover::recover_discard,
            commands::read_refs_file,
            commands::zotero_local_fetch,
            commands::import_document,
        ])
        .setup(|app| {
            // 默认不再自动打开 devtools：启动即开 devtools 会造成首屏明显卡顿。
            // 需要时设环境变量 HUOBAN_DEVTOOLS=1 再启动。
            #[cfg(debug_assertions)]
            if std::env::var("HUOBAN_DEVTOOLS").ok().as_deref() == Some("1") {
                use tauri::Manager;
                if let Some(window) = app.get_webview_window("main") {
                    window.open_devtools();
                }
            }
            // 退出事件由 Rust 侧直接兜底销毁副窗，不再依赖副窗 JS 能否自关
            use tauri::Listener;
            let handle = app.handle().clone();
            let _ = app.listen("hb-presenter-exit", move |_| {
                use tauri::Manager;
                if let Some(p) = handle.get_webview_window("presenter") {
                    let _ = p.destroy();
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            use tauri::{Emitter, Manager};
            if let tauri::WindowEvent::Destroyed = event {
                if window.label() == "presenter" {
                    let _ = window.app_handle().emit("hb-presenter-closed", serde_json::json!({ "reason": "destroyed" }));
                } else if window.label() == "main" {
                    // 主窗关闭时一并销毁演讲者副窗，避免残留孤立窗口
                    if let Some(p) = window.app_handle().get_webview_window("presenter") {
                        let _ = p.destroy();
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running 活板");
}
