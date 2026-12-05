pub mod accessibility;
pub mod activity_tracker;
pub mod ai;
pub mod cdn;
pub mod clipboard;
pub mod env_detector;
pub mod hotkeys;
pub mod http_server;
pub mod local_ports;
pub mod media_assets;
pub mod media_embed;
pub mod media_library;
pub mod memory_analyzer;
pub mod navigation;
pub mod settings;
pub mod toast;
pub mod vault;
pub mod visual_recall;
pub mod whiteboard;
pub mod mutagen;
pub mod power;

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

static LAST_TRAY_CLICK_MS: AtomicU64 = AtomicU64::new(0);

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[tauri::command]
fn open_main_window(app: tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    if let Some(tray_win) = app.get_webview_window("tray-receipt") {
        let _ = tray_win.hide();
    }
    if let Some(hub) = app.get_webview_window("hub") {
        let _ = hub.hide();
    }
}

#[tauri::command]
fn tray_hide_receipt_window(app: tauri::AppHandle) {
    if let Some(tray_win) = app.get_webview_window("tray-receipt") {
        let _ = tray_win.hide();
    }
}

#[tauri::command]
fn hub_hide(app: tauri::AppHandle) {
    if let Some(hub) = app.get_webview_window("hub") {
        hotkeys::LAST_HUB_MODE.store(0, Ordering::Relaxed);
        hotkeys::HUB_PENDING_REVEAL.store(false, Ordering::Relaxed);
        let _ = hub.hide();
    }
}

#[tauri::command]
fn hub_get_mode() -> u8 {
    hotkeys::LAST_HUB_MODE.load(Ordering::Relaxed)
}

/// Hide hub + main windows and hand focus back to the previously active app.
/// Used after clipboard OCR so ⌘V lands in the user's target app, not EVA.
#[tauri::command]
fn hub_hide_all(app: tauri::AppHandle) {
    if let Some(hub) = app.get_webview_window("hub") {
        hotkeys::LAST_HUB_MODE.store(0, Ordering::Relaxed);
        hotkeys::HUB_PENDING_REVEAL.store(false, Ordering::Relaxed);
        let _ = hub.hide();
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    if let Some(tray_win) = app.get_webview_window("tray-receipt") {
        let _ = tray_win.hide();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app.hide();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .on_window_event(|window, event| {
            if window.label() == "tray-receipt" {
                if let WindowEvent::Focused(false) = event {
                    let _ = window.hide();
                }
            }
            if window.label() == "hub" {
                if let WindowEvent::Focused(false) = event {
                    hotkeys::LAST_HUB_MODE.store(0, Ordering::Relaxed);
                    hotkeys::HUB_PENDING_REVEAL.store(false, Ordering::Relaxed);
                    let _ = window.hide();
                }
            }

            #[cfg(target_os = "macos")]
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }

            if let WindowEvent::Focused(true) = event {
                let app = window.app_handle();
                let state = app.state::<clipboard::SharedClipboardState>();
                clipboard::emit_clipboard_url_if_present(&app, state.inner());
            }
        })
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // Initialise clipboard service
            let clipboard_state = clipboard::init(app.handle());
            app.manage(clipboard_state);

            // 预热悬浮提示条窗口，保证第一条提示也能渲染出来
            toast::prewarm(app.handle());
            power::init(app.handle());

            // Initialise activity tracker (creates DB, starts polling)
            let activity_state = activity_tracker::init(app.handle());
            app.manage(activity_state);

            // Initialise vault
            let vault_state = vault::init(app.handle());
            app.manage(vault_state);

            // Initialise visual recall
            let vr_state = visual_recall::init(app.handle());
            app.manage(vr_state);

            // Initialise media assets library
            let media_assets_state = media_assets::init(app.handle());
            if let Ok(g) = media_assets_state.lock() {
                media_library::allow_root_in_asset_scope(app.handle(), &g.user_data_dir);
            }
            app.manage(media_assets_state);

            // Initialise media embeddings (Ollama)
            let media_embed_state = media_embed::init(app.handle());
            app.manage(media_embed_state);

            // Initialise whiteboard
            let whiteboard_state = whiteboard::init(app.handle());
            app.manage(whiteboard_state);

            // Initialise CDN / image bed
            let cdn_state = cdn::init(app.handle());
            app.manage(cdn_state);

            // Initialise local HTTP API server
            let http_state = http_server::init(app.handle());
            app.manage(http_state);

            // Initialise Tray Icon for Time Receipt
            let show_receipt_item = MenuItem::with_id(app, "show_receipt", "🧾 查看时间小票", true, None::<&str>)?;
            let open_main_item = MenuItem::with_id(app, "open_main", "💻 打开 EVA 主界面", true, None::<&str>)?;
            let awake_item = MenuItem::with_id(app, "toggle_awake", "☕ 切换保持唤醒 (1h)", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "❌ 退出 EVA", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&show_receipt_item, &open_main_item, &awake_item, &quit_item])?;

            let tray_icon = app.default_window_icon().cloned();
            let mut tray_builder = TrayIconBuilder::with_id("main_tray")
                .tooltip("EVA - 时间小票")
                .menu(&tray_menu)
                .show_menu_on_left_click(false);

            if let Some(icon) = tray_icon {
                tray_builder = tray_builder.icon(icon);
            }

            tray_builder
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show_receipt" => {
                        if let Some(win) = app.get_webview_window("tray-receipt") {
                            let _ = win.show();
                            let _ = win.set_focus();
                            let _ = win.emit("tray-receipt-show", ());
                        }
                    }
                    "open_main" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                        }
                    }
                    "toggle_awake" => {
                        if power::power_awake_status().active {
                            power::power_awake_stop();
                            toast::show(app, "保持唤醒", "已关闭，Mac 恢复正常休眠");
                        } else if power::power_awake_start("display".to_string(), Some(3600)).is_ok() {
                            toast::show(app, "保持唤醒", "已开启 1 小时（防息屏）");
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        LAST_TRAY_CLICK_MS.store(now_millis(), Ordering::Relaxed);
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("tray-receipt") {
                            if win.is_visible().unwrap_or(false) {
                                let _ = win.hide();
                            } else {
                                let win_width = 360.0;
                                let scale_factor = win.scale_factor().unwrap_or(2.0);
                                let pos = rect.position.to_logical::<f64>(scale_factor);
                                let size = rect.size.to_logical::<f64>(scale_factor);

                                let x = pos.x + (size.width / 2.0) - (win_width / 2.0);
                                let y = pos.y + size.height + 4.0;

                                let _ = win.set_position(tauri::LogicalPosition::new(x, y));
                                let _ = win.show();
                                let _ = win.set_focus();
                                let _ = win.emit("tray-receipt-show", ());
                            }
                        }
                    }
                })
                .build(app)?;

            // Initialise Dynamic Global Shortcuts
            let hotkey_map: hotkeys::HotkeyActionMap = std::collections::HashMap::new();
            let shared_hotkey_state: hotkeys::SharedHotkeyState =
                std::sync::Arc::new(std::sync::RwLock::new(hotkey_map));
            app.manage(shared_hotkey_state);

            let global_shortcut_plugin = tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        if let Some(state) = app.try_state::<hotkeys::SharedHotkeyState>() {
                            if let Ok(guard) = state.read() {
                                if let Some(action) = guard.get(shortcut) {
                                    hotkeys::handle_hotkey_action(app, *action);
                                }
                            }
                        }
                    }
                })
                .build();
            app.handle().plugin(global_shortcut_plugin)?;

            // Load and apply configured hotkeys dynamically
            let current_hotkeys = hotkeys::load_saved_hotkeys(app.handle());
            let _ = hotkeys::apply_hotkeys(app.handle(), &current_hotkeys);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_main_window,
            tray_hide_receipt_window,
            hub_hide,
            hub_hide_all,
            hub_get_mode,
            hotkeys::hub_reveal,
            // Hotkeys
            hotkeys::hotkeys_get_all,
            hotkeys::hotkeys_save_all,
            hotkeys::hotkeys_reset_all,
            // Navigation
            navigation::get_navigation_data,
            navigation::save_navigation_data,
            navigation::get_navigation_data_dir,
            navigation::get_nav_icon_data,
            navigation::get_icon_list,
            navigation::delete_icon,
            navigation::delete_icons,
            navigation::add_navigation_item,
            navigation::update_navigation_item,
            navigation::remove_navigation_item,
            navigation::move_navigation_item,
            navigation::add_category,
            navigation::update_category,
            navigation::remove_category,
            navigation::reorder_categories,
            navigation::add_sub_category,
            navigation::update_sub_category,
            navigation::remove_sub_category,
            navigation::reorder_sub_categories,
            navigation::fetch_site_info,
            navigation::download_favicon,
            navigation::open_nav_link_in_browser,
            navigation::import_navigation_data,
            // Settings / Storage
            settings::get_data_dir,
            settings::get_storage_stats,
            settings::open_in_finder,
            // HTTP API Server Settings
            http_server::http_server_get_config,
            http_server::http_server_save_config,
            http_server::http_server_generate_token,
            http_server::http_server_test_connection,
            // AI Proxy
            ai::ai_chat_completion,
            ai::ai_list_models,
            ai::ai_list_calls,
            ai::ai_clear_calls,
            ai::ai_get_call_by_hash,
            ai::ai_ocr_hashes,
            ai::ai_get_image_by_hash,
            // LocalPorts
            local_ports::get_listening_ports,
            local_ports::kill_process,
            local_ports::open_url_in_browser,
            // EnvDetector
            env_detector::env_detect,
            env_detector::env_save_description,
            // MemoryAnalyzer
            memory_analyzer::get_memory_analysis,
            memory_analyzer::inspect_memory_processes,
            memory_analyzer::get_process_lineage,
            memory_analyzer::kill_memory_process,
            // Clipboard
            clipboard::clipboard_get_items,
            clipboard::clipboard_search_items,
            clipboard::clipboard_delete_item,
            clipboard::clipboard_clear_all,
            clipboard::clipboard_write_to_clipboard,
            clipboard::clipboard_get_current_image,
            clipboard::clipboard_set_text,
            clipboard::clipboard_image_save_config_get,
            clipboard::clipboard_image_save_config_set,
            // Accessibility（自动粘贴到光标处）
            accessibility::accessibility_is_trusted,
            accessibility::accessibility_request_trust,
            accessibility::accessibility_open_settings,
            clipboard::clipboard_get_stats,
            clipboard::clipboard_get_daily_stats,
            clipboard::clipboard_get_image_data,
            clipboard::clipboard_write_image_data,
            // ActivityTracker
            activity_tracker::activity_get_today_stats,
            activity_tracker::activity_get_today_logs,
            activity_tracker::activity_get_today_total_duration,
            activity_tracker::activity_get_stats_by_category,
            activity_tracker::activity_get_stats_by_project,
            activity_tracker::activity_get_today_logs_count,
            activity_tracker::activity_get_daily_summary,
            activity_tracker::activity_update_remark,
            activity_tracker::activity_classify_now,
            activity_tracker::activity_get_unclassified_batch,
            activity_tracker::activity_apply_ai_classification,
            activity_tracker::activity_generate_summary,
            activity_tracker::activity_get_heatmap_data,
            activity_tracker::activity_rebuild_daily_stats,
            activity_tracker::activity_get_custom_rules,
            activity_tracker::activity_set_custom_rule,
            activity_tracker::activity_batch_set_custom_rules,
            activity_tracker::activity_delete_custom_rule,
            activity_tracker::activity_get_unclassified_apps,
            // Vault
            vault::vault_can_use_biometric,
            vault::vault_unlock,
            vault::vault_has_password,
            vault::vault_unlock_with_password,
            vault::vault_set_password,
            vault::vault_lock,
            vault::vault_save,
            vault::vault_set_content_protection,
            vault::vault_unlock_with_biometric,
            vault::vault_prompt_biometric,
            // VisualRecall
            visual_recall::visual_recall_get_config,
            visual_recall::visual_recall_set_enabled,
            visual_recall::visual_recall_update_config,
            visual_recall::visual_recall_search_snapshots,
            visual_recall::visual_recall_get_storage_stats,
            visual_recall::visual_recall_cleanup,
            visual_recall::visual_recall_get_image_data,
            visual_recall::visual_recall_check_permission,
            visual_recall::visual_recall_request_permission,
            // MediaAssets
            media_assets::media_assets_list,
            media_assets::media_assets_get,
            media_assets::media_assets_ingest,
            media_assets::media_assets_update,
            media_assets::media_assets_list_tags,
            media_assets::media_assets_delete,
            media_assets::media_assets_import_piclist,
            media_assets::media_assets_stats,
            // Media Library (local-first + AI organize)
            media_library::media_library_get_config,
            media_library::media_library_save_config,
            media_library::media_library_pick_folder,
            media_library::media_library_list_folders,
            media_library::media_library_import_bytes,
            media_library::media_library_upload_asset_to_cdn,
            media_library::media_library_reveal_in_finder,
            media_library::media_library_open_path,
            media_library::media_library_open_inbox,
            media_library::media_library_scan_paths,
            media_library::media_library_scan_inbox,
            media_library::media_library_plan_organize,
            media_library::media_library_execute_organize,
            media_library::media_library_list_batches,
            media_library::media_library_undo_batch,
            media_library::media_library_ensure_video_thumb,
            // Media embeddings / semantic search
            media_embed::media_embed_get_config,
            media_embed::media_embed_save_config,
            media_embed::media_embed_test,
            media_embed::media_embed_stats,
            media_embed::media_embed_enqueue_missing,
            media_embed::media_embed_process_queue,
            media_embed::media_embed_start_indexing,
            media_embed::media_embed_stop_indexing,
            media_embed::media_embed_index_one,
            media_embed::media_embed_semantic_search,
            media_embed::media_embed_list_statuses,
            media_embed::media_embed_get_asset_info,
            media_embed::media_embed_generate_caption,
            media_embed::media_embed_start_caption,
            // CDN / Image bed
            cdn::cdn_get_config,
            cdn::cdn_save_config,
            cdn::cdn_test_connection,
            cdn::cdn_import_from_piclist,
            cdn::cdn_upload_file,
            cdn::cdn_upload_bytes,
            // Whiteboard
            whiteboard::whiteboard_list_boards,
            whiteboard::whiteboard_create_board,
            whiteboard::whiteboard_rename_board,
            whiteboard::whiteboard_delete_board,
            whiteboard::whiteboard_get_board,
            whiteboard::whiteboard_save_viewport,
            whiteboard::whiteboard_add_image_from_bytes,
            whiteboard::whiteboard_add_image_from_path,
            whiteboard::whiteboard_update_images_batch,
            whiteboard::whiteboard_delete_images,
            whiteboard::whiteboard_add_text,
            whiteboard::whiteboard_update_texts_batch,
            whiteboard::whiteboard_delete_texts,
            // Mutagen File Sync
            mutagen::mutagen_get_status,
            mutagen::mutagen_list_sessions,
            mutagen::mutagen_create_session,
            mutagen::mutagen_pause_session,
            mutagen::mutagen_resume_session,
            mutagen::mutagen_flush_session,
            mutagen::mutagen_reset_session,
            mutagen::mutagen_terminate_session,
            mutagen::mutagen_test_ssh,
            mutagen::mutagen_pick_local_dir,
            mutagen::mutagen_list_ssh_hosts,
            mutagen::mutagen_list_remote_dir,
            mutagen::mutagen_make_remote_dir,
            // Power & Awake
            power::power_awake_status,
            power::power_awake_start,
            power::power_awake_stop,
            power::power_battery_info,
            power::power_top_processes,
            power::power_get_guard_config,
            power::power_set_guard_config,
            power::power_batt_status,
            power::power_batt_set_limit,
            power::power_batt_disable,
            power::power_batt_charge_once,
            power::power_batt_discharge,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| {
            if let RunEvent::Exit = event {
                power::cleanup_on_exit();
            }
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen { .. } = event {
                // 如果最近 800ms 内点击过托盘图标，说明是托盘激活而非点击 Dock 栏，不自动打开主界面
                let last_click = LAST_TRAY_CLICK_MS.load(Ordering::Relaxed);
                let is_from_tray = now_millis().saturating_sub(last_click) < 800;

                if !is_from_tray {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                    }
                }
            }
        });
}
