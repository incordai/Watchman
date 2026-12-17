// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// ── Desktop app shell, OS integration, lifecycle, windows ────────────────────
#[path = "app/app_commands.rs"]
mod app_commands;
#[path = "app/app_lifecycle.rs"]
mod app_lifecycle;
#[path = "app/app_log.rs"]
mod app_log;
#[path = "app/app_setup.rs"]
mod app_setup;
#[path = "app/autostart.rs"]
mod autostart;
#[path = "app/background_work.rs"]
mod background_work;
#[path = "app/crash_log.rs"]
mod crash_log;
#[path = "app/game_window.rs"]
mod game_window;
#[path = "app/host_env.rs"]
mod host_env;
#[path = "app/install_stamp.rs"]
mod install_stamp;
#[cfg(target_os = "macos")]
#[path = "app/macos.rs"]
mod macos;
#[cfg(target_os = "macos")]
#[path = "app/macos_background.rs"]
mod macos_background;
#[path = "app/menu.rs"]
mod menu;
#[path = "app/minibar.rs"]
mod minibar;
#[path = "app/spatial_hud.rs"]
mod spatial_hud;
#[path = "app/notifications.rs"]
mod notifications;
#[path = "app/open_files.rs"]
mod open_files;
#[path = "app/pasteboard.rs"]
mod pasteboard;
#[path = "app/reaper.rs"]
mod reaper;
#[path = "app/rustpotter_wake.rs"]
mod rustpotter_wake;
#[path = "app/screen_fit.rs"]
mod screen_fit;
#[path = "app/shutdown_guard.rs"]
mod shutdown_guard;
#[path = "app/single_app.rs"]
pub mod single_app;
#[path = "app/software.rs"]
mod software;
#[path = "app/sonora_audio.rs"]
mod sonora_audio;
#[cfg(target_os = "windows")]
#[path = "app/tray.rs"]
mod tray;
#[path = "app/uninstall.rs"]
pub mod uninstall;
#[path = "app/window.rs"]
mod window;
#[path = "app/window_transfer.rs"]
mod window_transfer;
#[cfg(windows)]
#[path = "app/windows.rs"]
mod windows;

// ── Agents, harness orchestration, terminals, tools & local services ─────────
#[path = "agents/agent_memory.rs"]
mod agent_memory;
#[path = "agents/agent_tools.rs"]
mod agent_tools;
#[path = "agents/agents_live.rs"]
mod agents_live;
#[path = "agents/agents_live_codex.rs"]
mod agents_live_codex;
#[path = "agents/control.rs"]
mod control;
#[path = "agents/control_cli.rs"]
pub mod control_cli;
#[path = "agents/harness_updates.rs"]
mod harness_updates;
#[path = "agents/inagent_service.rs"]
mod inagent_service;
#[path = "agents/inbrowse_plugin.rs"]
mod inbrowse_plugin;
#[path = "agents/inbrowse_service.rs"]
mod inbrowse_service;
#[path = "agents/incode_settings.rs"]
mod incode_settings;
#[path = "agents/incu_service.rs"]
mod incu_service;
#[path = "agents/inmetric_service.rs"]
mod inmetric_service;
#[path = "agents/insi_errors.rs"]
mod insi_errors;
#[path = "agents/mcp_sources.rs"]
mod mcp_sources;
#[path = "agents/orch_runs.rs"]
mod orch_runs;
#[path = "agents/pty.rs"]
mod pty;
#[path = "agents/research_engine.rs"]
mod research_engine;
#[path = "agents/sandbox_pool.rs"]
mod sandbox_pool;
#[path = "agents/terminal_agents.rs"]
mod terminal_agents;
#[path = "agents/terminal_history.rs"]
mod terminal_history;
#[path = "agents/web_reader.rs"]
mod web_reader;

// ── Sessions, live chats, event logs & attachments ───────────────────────────
#[path = "sessions/attachment_read.rs"]
mod attachment_read;
#[path = "sessions/chats_live.rs"]
mod chats_live;
#[path = "sessions/cloud_session.rs"]
mod cloud_session;
#[path = "sessions/provider_session_transfer.rs"]
mod provider_session_transfer;
#[path = "sessions/session_capture.rs"]
mod session_capture;
#[path = "sessions/session_events.rs"]
mod session_events;
#[path = "sessions/session_events_acp.rs"]
mod session_events_acp;
#[path = "sessions/session_events_agy.rs"]
mod session_events_agy;
#[path = "sessions/session_events_claude.rs"]
mod session_events_claude;
#[path = "sessions/session_events_codex.rs"]
mod session_events_codex;
#[path = "sessions/session_events_common.rs"]
mod session_events_common;
#[path = "sessions/session_events_opencode.rs"]
mod session_events_opencode;
#[path = "sessions/session_events_pi.rs"]
mod session_events_pi;
#[path = "sessions/session_files.rs"]
mod session_files;
#[path = "sessions/sessions_live.rs"]
mod sessions_live;

// ── Projects, git worktrees, checkpoints, filesystem & search ────────────────
#[path = "projects/checkpoint.rs"]
mod checkpoint;
#[path = "projects/downloads.rs"]
mod downloads;
#[path = "projects/external_editor.rs"]
mod external_editor;
#[path = "projects/fs.rs"]
mod fs;
#[path = "projects/project_logo.rs"]
mod project_logo;
#[path = "projects/project_places.rs"]
mod project_places;
#[path = "projects/project_repo.rs"]
mod project_repo;
#[path = "projects/project_secrets.rs"]
mod project_secrets;
#[path = "projects/project_sites.rs"]
mod project_sites;
#[path = "projects/search.rs"]
mod search;
#[path = "projects/worktree_include.rs"]
mod worktree_include;
#[path = "projects/worktree_lifecycle.rs"]
mod worktree_lifecycle;
#[path = "projects/worktree_setup.rs"]
mod worktree_setup;
#[path = "projects/worktrees.rs"]
mod worktrees;

// ── External integrations, accounts, auth, trackers, vault & LAN ─────────────
#[path = "integrations/account_identity.rs"]
mod account_identity;
#[path = "integrations/azure_devops.rs"]
mod azure_devops;
#[path = "integrations/calendar.rs"]
mod calendar;
#[path = "integrations/codex_api_login.rs"]
mod codex_api_login;
#[path = "integrations/connectors.rs"]
mod connectors;
#[path = "integrations/copilot_models.rs"]
mod copilot_models;
#[path = "integrations/cursor_store.rs"]
mod cursor_store;
#[path = "integrations/gitlab.rs"]
mod gitlab;
#[path = "integrations/inbox_media.rs"]
mod inbox_media;
#[path = "integrations/integration_tokens.rs"]
mod integration_tokens;
#[path = "integrations/jira.rs"]
mod jira;
#[path = "integrations/lan.rs"]
mod lan;
#[path = "integrations/linear.rs"]
mod linear;
#[path = "integrations/link_preview.rs"]
mod link_preview;
#[path = "integrations/live_recordings.rs"]
mod live_recordings;
#[path = "integrations/live_screen.rs"]
mod live_screen;
#[path = "integrations/oauth_loopback.rs"]
mod oauth_loopback;
#[path = "integrations/pi_usage.rs"]
mod pi_usage;
#[path = "integrations/provider_keys.rs"]
mod provider_keys;
#[path = "integrations/rate_limits.rs"]
mod rate_limits;
#[path = "integrations/reminders.rs"]
mod reminders;
#[path = "integrations/social_calls.rs"]
mod social_calls;
#[path = "integrations/social_login.rs"]
mod social_login;
#[path = "integrations/vault.rs"]
mod vault;

// ── Personal workspace, notes, themes, pets & voice characters ───────────────
#[path = "workspace/chat_background.rs"]
mod chat_background;
#[path = "workspace/chat_workspace.rs"]
mod chat_workspace;
#[path = "workspace/notes.rs"]
mod notes;
#[path = "workspace/pets.rs"]
mod pets;
#[path = "workspace/voice_characters.rs"]
mod voice_characters;

// ── Multi-file subsystems (own folders at crate root) ────────────────────────
mod agent_email;
mod browser;
mod claude_plugins;
mod harness;
pub mod memory_engine;
/// Which step of starting the engine is in, for the loading screen; it sits with the
/// engine's files and is declared here, beside `memory_engine`, which it reads.
#[path = "memory_engine/boot_status.rs"]
mod memory_engine_boot_status;
mod permissions;
#[cfg(target_os = "macos")]
mod quick_composer;
pub mod runtime;
mod session_store;
#[cfg(test)]
mod test_dir;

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
                    spatial_hud::LABEL,
                ])
                .build(),
        )
        .manage(harness::HarnessHost::new())
        .manage(pty::PtyHost::new())
        .manage(agent_email::AgentEmail::new())
        .manage(window_transfer::WindowTransferState::new())
        .manage(insi_errors::InsiErrorsHost::new())
        .manage(inagent_service::InagentHost::new())
        .manage(inbrowse_service::InbrowseHost::new())
        .manage(incu_service::IncuHost::new())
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
