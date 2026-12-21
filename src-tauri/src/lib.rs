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
