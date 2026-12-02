// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

mod account_identity;
mod agent_email;
mod agent_tools;
mod app_commands;
mod app_lifecycle;
mod app_log;
mod app_setup;
mod agents_live;
mod agents_live_codex;
mod autostart;
mod azure_devops;
mod background_work;
mod browser;
mod calendar;
mod chat_background;
mod chat_workspace;
mod checkpoint;
mod cloud_session;
mod codex_api_login;
mod connectors;
mod control;
pub mod control_cli;
mod crash_log;
mod cursor_store;
mod external_editor;
mod fs;
mod game_window;
mod minibar;
mod gitlab;
mod copilot_models;
mod harness;
mod harness_updates;
mod host_env;
mod inbox_media;
mod inagent_service;
mod insi_errors;
mod install_stamp;
mod integration_tokens;
mod jira;
mod linear;
mod link_preview;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
mod macos_background;
pub mod memory_engine;
/// Which step of starting the engine is in, for the loading screen; it sits with the
/// engine's files and is declared here, beside `memory_engine`, which it reads.
#[path = "memory_engine/boot_status.rs"]
mod memory_engine_boot_status;
mod menu;
mod notes;
mod notifications;
mod oauth_loopback;
mod attachment_read;
mod claude_plugins;
mod inbrowse_plugin;
mod incode_settings;
mod mcp_sources;
mod downloads;
mod pets;
mod voice_characters;
mod open_files;
mod orch_runs;
mod pasteboard;
mod permissions;
mod pi_usage;
mod project_logo;
mod project_places;
mod project_repo;
mod project_secrets;
mod project_sites;
mod provider_keys;
mod provider_session_transfer;
mod vault;
mod lan;
mod pty;
#[cfg(target_os = "macos")]
mod quick_composer;
mod rate_limits;
mod reaper;
mod reminders;
pub mod runtime;
mod sandbox_pool;
mod screen_fit;
mod search;
mod session_capture;
mod session_events;
mod session_events_acp;
mod session_events_agy;
mod session_events_claude;
mod session_events_codex;
mod session_events_common;
mod session_events_opencode;
mod session_events_pi;
mod session_files;
mod session_store;
mod sessions_live;
mod shutdown_guard;
pub mod single_app;
mod chats_live;
mod social_login;
mod software;
mod terminal_agents;
mod terminal_history;
#[cfg(test)]
mod test_dir;
#[cfg(target_os = "windows")]
mod tray;
mod web_reader;
mod agent_memory;
mod research_engine;
mod social_calls;
mod window;
mod window_transfer;
#[cfg(windows)]
mod windows;
mod worktree_include;
mod worktree_lifecycle;
mod worktree_setup;
mod worktrees;

// Phase 1 seam: spawn / kill harness children per Watchman thread.
// Adapters own the protocol; this host only supervises processes.

pub(crate) use host_env::{
    default_cwd_path, dirs_home, hide_window_console, home_dir_path, in_watchman_install_dir,
    passwd_identity,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    windows::initialize().expect("Failed to initialize Windows process safety");
    // Before anything opens files: macOS gives an app only 256.
    #[cfg(unix)]
    if let Err(e) = open_files::raise() {
        eprintln!("[open-files] {e}");
    }
    let (sentry_plugin, _sentry_guard) = init_sentry();

    let app = tauri::Builder::default()
        .plugin(sentry_plugin)
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&[
                    window::QUICK_COMPOSER_LABEL,
                    window::QUICK_COMPOSER_GIT_LABEL,
                    // The bar places itself (minibar.rs `bar_position`, from
                    // where the owner left it). Restored by window-state, it
                    // was shown and focused at its last place, perhaps on a
                    // monitor since unplugged, before being moved.
                    minibar::LABEL,
                ])
                .build(),
        )
        .manage(harness::HarnessHost::new())
        .manage(pty::PtyHost::new())
        .manage(agent_email::AgentEmail::new())
        .manage(window_transfer::WindowTransferState::new())
        .manage(insi_errors::InsiErrorsHost::new())
        .manage(inagent_service::InagentHost::new())
        .setup(app_setup::setup_app)
        .on_menu_event(|app, event| {
            menu::dispatch(app, event.id().as_ref());
        })
        .invoke_handler(app_commands::app_invoke_handler!())
        .build(tauri::generate_context!())
        .expect("error while building Watchman");

    app.run(app_lifecycle::handle_run_event);
}

fn init_sentry() -> (tauri_plugin_sentry::Sentry, sentry::ClientInitGuard) {
    let sentry_plugin = tauri_plugin_sentry::Sentry::new();
    let mut sentry_options = sentry::ClientOptions::new()
        .add_integration(sentry_plugin.clone())
        .maybe_release(sentry::release_name!())
        .auto_session_tracking(true);
    sentry_options.dsn = insi_errors::watchman_dsn().and_then(|raw| raw.parse().ok());
    let guard = sentry::init(sentry_options);
    (sentry_plugin, guard)
}

#[cfg(all(debug_assertions, target_os = "macos"))]
pub fn ensure_macos_dev_bundle() {
    macos::ensure_dev_bundle();
}
