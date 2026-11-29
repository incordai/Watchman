// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use tauri::Manager;

mod account_identity;
mod agent_email;
mod agent_tools;
mod app_log;
mod agents_live;
mod agents_live_codex;
mod autostart;
mod azure_devops;
mod background_work;
mod browser;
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
mod inbox_media;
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
mod provider_keys;
mod provider_session_transfer;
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

/// Project directory for new sessions — prefer cwd, else home.
#[tauri::command]
fn default_cwd() -> String {
    default_cwd_path()
}

/// `default_cwd`, also answered to a device (`runtime/desk.rs`): Watchman's
/// working folder, unless that is its own install folder, as it is when
/// started from the Start menu or a shortcut. That folder is no project, and a
/// new session there (the window's, or a phone's) would run its agent among
/// Watchman's own files; home is used instead.
pub(crate) fn default_cwd_path() -> String {
    if let Ok(cwd) = std::env::current_dir() {
        if !in_watchman_install_dir(&cwd) && !is_filesystem_root(&cwd) {
            return fs::path_to_js(&cwd);
        }
    }
    dirs_home()
        .map(|home| fs::path_to_js(std::path::Path::new(&home)))
        .unwrap_or_else(|| "~".into())
}

/// Whether `path` is the folder this Watchman runs from, or inside it: never
/// a session's folder. Also checked where a phone picks one (`runtime/agents.rs`
/// `agent_folder`), since a session there makes the memory engine register
/// Watchman's own folder as a project.
pub(crate) fn in_watchman_install_dir(path: &std::path::Path) -> bool {
    let install_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf));
    inside_install_dir(path, install_dir.as_deref())
}

/// Whether `path` is the top of a drive (`/`, `C:\`). macOS starts an app opened from the
/// Dock, Finder or `open` with `/` as its working folder; that is no project, and a new
/// session there would run its agent over the whole disk.
fn is_filesystem_root(path: &std::path::Path) -> bool {
    path.parent().is_none()
}

/// Whether `cwd` is the folder Watchman runs from, or inside it.
fn inside_install_dir(cwd: &std::path::Path, install_dir: Option<&std::path::Path>) -> bool {
    let Some(install_dir) = install_dir else {
        return false;
    };
    match (std::fs::canonicalize(cwd), std::fs::canonicalize(install_dir)) {
        (Ok(cwd), Ok(install_dir)) => cwd.starts_with(install_dir),
        _ => false,
    }
}

#[cfg(test)]
mod default_cwd_tests {
    use super::{inside_install_dir, is_filesystem_root};

    /// An app opened from the Dock or `open` starts in `/`, which is no project.
    /// FAILS if a drive's top is taken for a project folder, or a real folder is not.
    #[test]
    fn the_top_of_a_drive_is_never_a_sessions_default() {
        assert!(is_filesystem_root(std::path::Path::new("/")));
        let here = std::env::temp_dir();
        assert!(!is_filesystem_root(&here));
        let top = here.ancestors().last().unwrap().to_path_buf();
        assert!(is_filesystem_root(&top), "{top:?}");
    }

    #[test]
    fn the_install_folder_is_never_a_sessions_default() {
        let root = std::env::temp_dir().join(format!("wm-cwd-{}", std::process::id()));
        let install = root.join("Watchman");
        let project = root.join("project");
        std::fs::create_dir_all(install.join("resources")).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        assert!(inside_install_dir(&install, Some(&install)));
        assert!(inside_install_dir(&install.join("resources"), Some(&install)));
        assert!(!inside_install_dir(&project, Some(&install)));
        assert!(!inside_install_dir(&root, Some(&install)));
        assert!(!inside_install_dir(&install, None));
        std::fs::remove_dir_all(&root).unwrap();
    }
}

#[tauri::command]
fn home_dir() -> String {
    home_dir_path()
}

/// `home_dir`, also answered to a device (`runtime/desk.rs`).
pub(crate) fn home_dir_path() -> String {
    dirs_home()
        .map(|home| fs::path_to_js(std::path::Path::new(&home)))
        .unwrap_or_else(|| "~".into())
}

pub(crate) struct PasswdIdentity {
    pub home: String,
    pub user: String,
    pub shell: String,
}

pub(crate) fn dirs_home() -> Option<String> {
    #[cfg(windows)]
    let keys = ["USERPROFILE", "HOME"];
    #[cfg(not(windows))]
    let keys = ["HOME", "USERPROFILE"];
    for key in keys {
        if let Some(home) = std::env::var_os(key) {
            let home = home.to_string_lossy().into_owned();
            if !home.is_empty() {
                return Some(home);
            }
        }
    }
    match (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH")) {
        (Ok(drive), Ok(path)) if !drive.is_empty() && !path.is_empty() => {
            Some(format!("{drive}{path}"))
        }
        _ => passwd_identity().map(|id| id.home),
    }
}

/// Hide the console window that Windows allocates for GUI-spawned children.
pub(crate) fn hide_window_console(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(WINDOWS_BACKGROUND_CREATION_FLAGS);
    }
    let _ = cmd;
}

#[cfg(windows)]
const WINDOWS_BACKGROUND_CREATION_FLAGS: u32 = 0x0800_0000; // CREATE_NO_WINDOW

#[cfg(all(test, windows))]
mod background_command_tests {
    use super::*;

    #[test]
    fn background_commands_keep_piped_output_and_exit_status() {
        assert_eq!(WINDOWS_BACKGROUND_CREATION_FLAGS, 0x0800_0000);

        let mut cmd = std::process::Command::new("cmd.exe");
        cmd.args(["/D", "/C", "(echo stdout)&(echo stderr 1>&2)&exit /b 7"]);
        hide_window_console(&mut cmd);

        let output = cmd.output().expect("background command should run");
        assert_eq!(output.status.code(), Some(7));
        assert!(String::from_utf8_lossy(&output.stdout).contains("stdout"));
        assert!(String::from_utf8_lossy(&output.stderr).contains("stderr"));
    }
}

/// Finder-launched .app bundles often omit HOME/USER/SHELL. Fall back to the
/// passwd database so harness CLIs still find `~/.fx` and the login keychain.
pub(crate) fn passwd_identity() -> Option<PasswdIdentity> {
    #[cfg(unix)]
    {
        let uid = unsafe { libc::getuid() };
        let mut buf = vec![0u8; 4096];
        let mut pwd = unsafe { std::mem::zeroed::<libc::passwd>() };
        let mut result = std::ptr::null_mut::<libc::passwd>();
        let rc = unsafe {
            libc::getpwuid_r(
                uid,
                &mut pwd,
                buf.as_mut_ptr() as *mut libc::c_char,
                buf.len(),
                &mut result,
            )
        };
        if rc != 0 || result.is_null() {
            return None;
        }
        unsafe {
            let user = std::ffi::CStr::from_ptr(pwd.pw_name)
                .to_string_lossy()
                .into_owned();
            let home = std::ffi::CStr::from_ptr(pwd.pw_dir)
                .to_string_lossy()
                .into_owned();
            let shell = std::ffi::CStr::from_ptr(pwd.pw_shell)
                .to_string_lossy()
                .into_owned();
            if user.is_empty() || home.is_empty() {
                return None;
            }
            Some(PasswdIdentity { home, user, shell })
        }
    }
    #[cfg(not(unix))]
    {
        None
    }
}

// The window chrome commands below act only on macOS (`macos.rs`). Each is
// defined once per OS under the same name: on macOS with the arguments it
// uses, elsewhere with none, as there is nothing to change (Windows and Linux
// draw their own window controls, blur nothing behind the window and have no
// Dock). The page sends the same call on every OS (`{ visible }`, `{ radius }`,
// `{ count }`); a command ignores the arguments it does not declare, so the
// call answers the same everywhere.

/// Shows or hides the window's traffic lights (`App.tsx`).
#[cfg(target_os = "macos")]
#[tauri::command]
fn set_traffic_lights_visible(window: tauri::Window, visible: bool) {
    macos::set_visible(&window, visible);
}

/// No traffic lights off macOS: nothing to show or hide.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn set_traffic_lights_visible() {}

/// The blur radius behind the window's glass (`appearance.ts`).
#[cfg(target_os = "macos")]
#[tauri::command]
fn set_window_background_blur(window: tauri::Window, radius: u8) {
    macos::set_background_blur_radius(&window, radius);
}

/// No background blur off macOS: nothing to set.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn set_window_background_blur() {}

/// This window's pending approvals on the Dock badge (`dockBadge.ts`).
#[cfg(target_os = "macos")]
#[tauri::command]
fn set_dock_badge(window: tauri::Window, count: u32) {
    macos::set_window_badge(&window, count);
}

/// No Dock off macOS: no badge to set.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn set_dock_badge() {}

// Async so the window is built off the main thread. Building it from a sync
// command deadlocks WebView2 on Windows and leaves the new window blank
// (upstream Watchman #908).
#[tauri::command]
async fn open_new_window(app: tauri::AppHandle) -> Result<(), String> {
    window::open_new_window(&app)
}

fn should_request_quit(code: Option<i32>) -> bool {
    code.is_some() || cfg!(any(target_os = "linux", target_os = "windows"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    windows::initialize().expect("Failed to initialize Windows process safety");
    // Before anything opens files: macOS gives an app only 256.
    #[cfg(unix)]
    if let Err(e) = open_files::raise() {
        eprintln!("[open-files] {e}");
    }
    let sentry_plugin = tauri_plugin_sentry::Sentry::new();
    let mut sentry_options = sentry::ClientOptions::new()
        .add_integration(sentry_plugin.clone())
        .maybe_release(sentry::release_name!())
        .auto_session_tracking(true);
    sentry_options.dsn = insi_errors::watchman_dsn()
        .and_then(|raw| raw.parse().ok());
    let _sentry_guard = sentry::init(sentry_options);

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
        .setup(|app| {
            // First, so a panic anywhere after this is kept for the next launch.
            crash_log::install(app.path().app_data_dir()?);
            app_log::install(app.path().app_data_dir()?);
            // Incode's API services (the Anthropic API, Z.ai, OpenRouter, Manthan) in its settings from the first start,
            // so their key fields show in Settings › Providers (`incode_settings.rs`).
            if let Err(e) = incode_settings::ensure_default_api_models() {
                eprintln!("[watchman] Incode's API services could not be added to its settings: {e}");
            }
            app_log::line(
                "app.start",
                &format!("version={} os={}", app.package_info().version, std::env::consts::OS),
            );
            // Only one Watchman per machine: the installed app takes the other
            // copies out of the OS's list of apps (a copy already handed off, main.rs).
            single_app::clean_up_registrations();
            // A second Watchman on the same app data would share its database
            // and its runtime.json; a server refuses before touching either.
            if runtime::serve::options().is_some() {
                if let Err(e) = runtime::serve::check_single_instance(&app.path().app_data_dir()?) {
                    eprintln!("watchman serve: {e}");
                    std::process::exit(runtime::serve::EXIT_ALREADY_RUNNING);
                }
            }
            harness::reap_orphaned_harness_processes();
            session_store::init(app.handle())?;
            // After the store it writes to: the log of what agents say in a chat.
            session_events::init(app.handle());
            // Sends that log to the memory engine and clears it once the engine holds it.
            session_capture::init(app.handle());
            control::init(app.handle())?;
            reminders::init(app.handle());
            checkpoint::init(app.handle())?;
            // The memory engine Watchman ships: started, or replaced, on its
            // own thread; the window reads its progress.
            memory_engine::init(app.handle());
            insi_errors::init(app.handle());
            // The CLI's way in. Watchman works without it, so a failure to
            // listen is reported, not fatal.
            if let Err(e) = runtime::start(app.handle()) {
                // A server with no API serves nothing.
                if runtime::serve::options().is_some() {
                    eprintln!("watchman serve: {e}");
                    std::process::exit(1);
                }
                eprintln!("[runtime] the CLI can't reach this Watchman: {e}");
            }
            menu::install(app.handle())?;
            #[cfg(target_os = "windows")]
            tray::install(app.handle())?;
            #[cfg(target_os = "macos")]
            {
                quick_composer::init(app.handle())?;
                macos::install_dock_menu(app.handle());
                if let Some(window) = app.get_webview_window("main") {
                    macos::install(&window);
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_decorations(false);
                    let _ = window.set_shadow(true);
                }
            }
            // The window still runs the engine; a server just doesn't show it.
            if runtime::serve::options().is_some() {
                for window in app.webview_windows().values() {
                    let _ = window.hide();
                }
            } else if autostart::launched_at_login() {
                // Started with the computer (autostart.rs): open quietly, to the
                // tray on Windows (tray.rs reopens it), minimized elsewhere.
                if let Some(window) = app.get_webview_window("main") {
                    #[cfg(target_os = "windows")]
                    let _ = window.hide();
                    // The window starts hidden (it waits for memory,
                    // `memory_engine/ready_window.rs`): shown, then minimized,
                    // so it is in the dock.
                    #[cfg(not(target_os = "windows"))]
                    {
                        let _ = window.show();
                        let _ = window.minimize();
                    }
                }
            }
            // After the windows exist: one of them answers a shutdown.
            shutdown_guard::install(app.handle());
            Ok(())
        })
        .on_menu_event(|app, event| {
            menu::dispatch(app, event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            autostart::autostart_enabled,
            autostart::autostart_set,
            control::control_enable,
            control::control_disable,
            control::control_session_env,
            control::control_reply,
            control::control_save,
            control::control_load,
            control::control_unfinished,
            memory_engine::engine_owner_key,
            memory_engine::memory_engine_status,
            memory_engine::memory_engine_repair,
            memory_engine::chat_board::chat_whiteboard_server,
            memory_engine::chat_board::chat_agy_home,
            harness::chat_codex_servers,
            memory_engine::local_models::local_models_choices,
            memory_engine::local_models::local_models_choose,
            memory_engine::local_models::local_models_restart_engine,
            memory_engine::memory_engine_ready,
            memory_engine_boot_status::memory_engine_boot,
            memory_engine::memory_engine_show_window,
            orch_runs::orch_run_token_save,
            orch_runs::orch_run_token_forget,
            orch_runs::orch_run_action,
            control::control_scopes,
            control::control_write_path,
            control::control_attach_worker,
            control::control_authorize_turn,
            control::control_turn_finished,
            control::app_cli_path,
            agent_email::agent_email_new,
            agent_email::agent_email_wait,
            agent_email::agent_email_delete,
            agent_email::agent_email_end,
            agent_email::agent_email_inboxes,
            agent_email::agent_email_open,
            agent_email::provider::agent_email_read,
            agent_email::provider::agent_email_draft,
            agent_email::provider::agent_mail_chosen,
            agent_email::provider::agent_mail_choose,
            agent_email::provider::agent_mail_update,
            agent_email::provider::agent_mail_test,
            agent_email::provider::agent_mail_inbox,
            agent_email::provider::agent_mail_open,
            agent_email::provider::agent_mail_drafts,
            agent_email::provider::agent_mail_decide,
            agent_tools::agent_guard,
            agent_tools::agent_run_admin,
            agent_tools::agent_command_digest,
            agent_tools::agent_resolve_cwd,
            default_cwd,
            project_places::refused_project_place,
            project_places::project_folder_kind,
            project_places::resolve_project_subfolder,
            project_places::default_projects_place,
            project_places::create_project_folder,
            home_dir,
            notifications::notification_permission,
            notifications::request_notification_permission,
            notifications::show_notification,
            notifications::open_notification_settings,
            permissions::permissions_status,
            permissions::permission_request,
            permissions::permission_open_settings,
            claude_plugins::claude_plugins_list,
            claude_plugins::claude_plugin_action,
            claude_plugins::claude_plugins_update,
            claude_plugins::claude_plugins_auto_update,
            claude_plugins::claude_plugins_health,
            pets::pet_gallery,
            pets::pet_install,
            pets::pets_installed,
            pets::pets_update,
            pets::pet_remove,
            voice_characters::voice_characters,
            voice_characters::voice_character_install,
            voice_characters::voice_character_remove,
            voice_characters::voice_character_pictures,
            reminders::reminder_list,
            reminders::reminder_set,
            reminders::reminder_clear,
            reminders::reminder_configure,
            reminders::reminder_take_open,
            reminders::reminder_register_window,
            reminders::reminder_open,
            external_editor::list_external_editors,
            external_editor::open_in_external_editor,
            fs::resolve_project_location,
            fs::open_path_with_default_app,
            fs::list_dir,
            fs::list_project_files,
            fs::git_diff_stats,
            fs::git_diff_index,
            fs::git_diff_files,
            fs::git_file_diff,
            fs::git_history,
            fs::git_commit_files,
            fs::git_commit_file_diff,
            fs::git_stage_file,
            fs::git_stage_contents,
            fs::git_unstage_file,
            fs::git_discard_file,
            fs::git_discard_all,
            fs::git_stage_all,
            fs::git_unstage_all,
            fs::git_commit,
            fs::git_head_message,
            fs::git_staged_context,
            fs::git_push,
            fs::git_pull,
            fs::git_sync,
            fs::git_range_context,
            fs::git_pr_status,
            fs::git_pr_create,
            fs::git_github_status,
            fs::github_watchman_star_status,
            fs::github_star_watchman,
            fs::git_github_repo,
            fs::git_github_repositories,
            fs::git_github_work_item,
            fs::git_github_work_items,
            fs::git_github_work_item_details,
            fs::git_github_work_item_thread,
            fs::git_github_work_item_comment,
            fs::git_github_pr_action,
            fs::git_github_pr_diff,
            fs::git_github_pr_checks,
            fs::git_github_check_details,
            inbox_media::fetch_inbox_media,
            gitlab::gitlab_status,
            gitlab::gitlab_set_config,
            gitlab::gitlab_repo,
            gitlab::gitlab_list_work_items,
            gitlab::gitlab_list_todos,
            gitlab::gitlab_work_item_details,
            gitlab::gitlab_work_item_thread,
            gitlab::gitlab_work_item_comment,
            gitlab::gitlab_mr_diff,
            azure_devops::azure_devops_status,
            azure_devops::azure_devops_set_config,
            azure_devops::azure_devops_repo,
            azure_devops::azure_devops_list_work_items,
            azure_devops::azure_devops_list_todos,
            azure_devops::azure_devops_work_item_details,
            azure_devops::azure_devops_work_item_thread,
            azure_devops::azure_devops_work_item_comment,
            azure_devops::azure_devops_mr_diff,
            linear::linear_status,
            linear::linear_set_token,
            linear::linear_list_teams,
            linear::linear_list_issues,
            linear::linear_issue_details,
            linear::linear_issue_thread,
            linear::linear_issue_comment,
            jira::jira_status,
            jira::jira_set_config,
            jira::jira_list_projects,
            jira::jira_list_issues,
            jira::jira_issue_details,
            jira::jira_issue_thread,
            jira::jira_issue_comment,
            link_preview::fetch_link_preview,
            social_login::social_login_open,
            browser::browser_open,
            browser::tabs::browser_capability,
            browser::tabs::browser_tab_open,
            browser::tabs::browser_tab_place,
            browser::tabs::browser_tab_view,
            browser::tabs::browser_tab_go,
            browser::tabs::browser_tab_close,
            browser::tooltip::browser_tooltip,
            #[cfg(target_os = "macos")]
            browser::notices::browser_notices,
            #[cfg(target_os = "macos")]
            browser::notices::browser_notices_ready,
            #[cfg(target_os = "macos")]
            browser::notices::browser_notice_action,
            browser::agent::browser_agent_read,
            browser::agent::browser_agent_act,
            browser::agent::browser_agent_pointer,
            browser::agent::browser_agent_reload,
            browser::agent::browser_agent_navigate,
            browser::agent::browser_agent_pick,
            browser::snapshot::browser_agent_snapshot,
            browser::snapshot::browser_tab_picture,
            browser::snapshot::browser_tab_capture,
            browser::devices::browser_devices,
            browser::snapshot::browser_agent_watch,
            browser::look::browser_agent_look,
            browser::page_tools::browser_agent_wait,
            browser::page_tools::browser_agent_console,
            browser::page_tools::browser_agent_eval,
            browser::page_tools::browser_agent_tabs,
            browser::auto::browser_auto_snapshot,
            game_window::open_game_window,
            minibar::minibar_show,
            minibar::minibar_set_enabled,
            minibar::minibar_restore,
            minibar::minibar_fit,
            agents_live::agents_live,
            sessions_live::sessions_live_set,
            sessions_live::session_stream_push,
            chats_live::chat_stream_push,
            web_reader::web_reader_status,
            web_reader::web_search,
            web_reader::web_page_text,
            web_reader::web_fetch_raw,
            attachment_read::attachment_read,
            research_engine::research_engine_sync,
            agent_memory::agent_memory,
            connectors::connectors_list,
            connectors::connector_create,
            connectors::connector_remove,
            connectors::connector_test,
            connectors::connector_uses_list,
            connectors::connector_use_add,
            connectors::connector_use_remove,
            connectors::connector_use_sync,
            mcp_sources::mcp_source_tools,
            mcp_sources::mcp_source_news,
            mcp_sources::mcp_source_latest,
            mcp_sources::mcp_source_categories,
            social_login::social_login_status,
            social_login::social_login_close,
            social_login::social_login_forget,
            oauth_loopback::cloud_oauth_listen,
            oauth_loopback::cloud_oauth_cancel,
            cloud_session::cloud_session_status,
            cloud_session::cloud_sign_in_finish,
            cloud_session::cloud_sign_out,
            cloud_session::cloud_call,
            cloud_session::cloud_link_engine,
            cloud_session::cloud_session_import,
            cloud_session::cloud_oauth_metadata,
            cloud_session::cloud_contact,
            cloud_session::cloud_oauth_register,
            provider_keys::provider_keys_status,
            provider_keys::provider_key_set,
            provider_keys::provider_key_delete,
            provider_keys::incode_keys_engine_sync,
            incode_settings::incode_api_fallback,
            incode_settings::incode_api_fallback_set,
            incode_settings::incode_api_service_add,
            incode_settings::incode_sub_models,
            incode_settings::incode_sub_model_set,
            incode_settings::incode_token_limits,
            incode_settings::incode_token_limits_set,
            project_secrets::project_secret_hide,
            project_secrets::project_secrets_list,
            project_secrets::project_secrets_redact,
            project_secrets::project_secrets_hide_found,
            project_secrets::project_secret_set,
            project_secrets::project_secret_delete,
            fs::git_branches,
            fs::git_checkout,
            fs::git_create_branch,
            fs::git_stash,
            worktrees::git_worktrees,
            worktrees::git_worktree_create,
            worktrees::git_orchestration_worktree_create,
            sandbox_pool::sandbox_pool_available,
            sandbox_pool::sandbox_pool_can_set_up,
            sandbox_pool::sandbox_pool_setup,
            project_repo::project_repo_prepare,
            project_repo::project_repo_commit,
            project_repo::project_repo_unstage,
            project_repo::project_repo_unstage_files,
            worktree_setup::worktree_setup_config,
            worktree_setup::worktree_setup_approve,
            worktree_setup::worktree_setup_run,
            worktree_setup::worktree_link_dependencies,
            worktrees::git_worktree_rename_branch,
            worktrees::git_worktree_check_remove,
            worktrees::git_worktree_remove,
            worktrees::git_worktree_merge,
            worktrees::git_worktree_merge_review,
            worktrees::git_worktrees_stamp,
            worktrees::worktree_present,
            worktrees::git_orchestration_worktree_remove,
            worktrees::git_orchestration_branch_remove,
            fs::create_path,
            fs::rename_path,
            fs::delete_path,
            fs::copy_path,
            fs::move_path,
            fs::reveal_path,
            pasteboard::clipboard_file_paths,
            pasteboard::clipboard_image,
            pasteboard::copy_file_to_clipboard,
            fs::clone_repo,
            fs::read_file_preview,
            fs::stat_files,
            fs::inspect_paths,
            fs::read_file_base64,
            fs::read_binary_file,
            fs::read_project_image,
            fs::write_attachment,
            session_files::session_attachment_write,
            session_files::session_attachment_adopt,
            fs::save_generated_image,
            fs::delete_generated_images,
            fs::read_text_file,
            fs::omp_session_interjections,
            fs::omp_active_assistant_texts,
            fs::claude_shell_commands,
            fs::write_text_file,
            search::search_project,
            search::cancel_project_search,
            cursor_store::cursor_tool_calls,
            cursor_store::cursor_subagent_runs,
            harness::harness_resolve_cursor,
            harness::harness_resolve_codex,
            harness::harness_resolve_opencode,
            harness::harness_resolve_configured,
            harness::harness_runtime_binary_paths,
            harness::harness_resolve_claude,
            harness::harness_resolve_omp,
            harness::harness_resolve_pi,
            harness::harness_resolve_fx,
            harness::harness_resolve_grok,
            harness::harness_resolve_hermes,
            harness::harness_resolve_copilot,
            copilot_models::copilot_available_models,
            harness::harness_resolve_incode,
            harness::harness_resolve_antigravity,
            harness::harness_resolve_agy,
            harness::harness_free_port,
            harness::harness_spawn,
            harness::harness_write,
            harness::harness_kill,
            harness::harness_kill_all,
            harness::harness_http,
            harness::harness_sse_open,
            harness::harness_sse_close,
            harness::harness_exec,
            harness_updates::harness_latest_version,
            harness_updates::harness_update_check_claim,
            harness_updates::harness_update,
            harness::provider_account_remove,
            harness::provider_account_folder,
            provider_session_transfer::provider_session_transfer,
            provider_keys::provider_account_key_set,
            provider_keys::provider_account_key_status,
            provider_keys::provider_account_key_delete,
            codex_api_login::provider_account_codex_api_login,
            account_identity::provider_account_identity,
            pi_usage::fetch_pi_usage,
            rate_limits::fetch_claude_usage,
            rate_limits::fetch_opencode_go_usage,
            lan::lan_address,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_status,
            pty::pty_shell_state,
            pty::pty_kill,
            pty::pty_kill_all,
            runtime::phone_access::phone_access_status,
            runtime::phone_access::phone_access_set,
            runtime::phone_access::phone_devices_list,
            runtime::phone_access::phone_devices_add,
            runtime::phone_access::phone_devices_revoke,
            runtime::link_local::phone_link_status,
            runtime::link_local::phone_link_devices,
            runtime::link_local::phone_link_allow,
            runtime::link_local::phone_link_forget,
            runtime::link_local::phone_link_engine_status,
            runtime::serve::runtime_serving,
            runtime::link_local::phone_link_pair_start,
            runtime::link_local::phone_link_relay_devices,
            runtime::link_local::phone_link_remove,
            runtime::link_local::phone_link_sign_out,
            session_store::session_upsert,
            session_store::session_list_by_project,
            session_store::session_rebase_project,
            session_store::session_list_linked,
            session_store::session_search,
            session_store::cancel_session_search,
            session_store::session_get,
            session_store::session_delete,
            session_store::session_set_archived,
            session_store::session_set_pinned,
            session_store::session_set_linked_work_item,
            session_store::session_set_in_flight,
            session_store::session_list_in_flight,
            session_store::session_take_in_flight,
            session_store::workspace_set_snapshot,
            session_store::workspace_get_snapshot,
            session_events::session_events_note,
            session_events::session_events_read,
            session_events::session_events_delete,
            session_events::session_events_captured_get,
            session_events::session_events_captured_set,
            session_capture::session_capture_settings_get,
            session_capture::session_capture_settings_set,
            notes::notes_list,
            notes::notes_get,
            notes::notes_upsert,
            notes::notes_delete,
            notes::notes_save_image,
            notes::notes_image_path,
            checkpoint::session_checkpoint_ensure,
            checkpoint::session_checkpoint_prepare,
            checkpoint::session_checkpoint_capture,
            checkpoint::session_checkpoint_status,
            checkpoint::session_checkpoint_apply,
            checkpoint::session_checkpoint_cleanup_safe,
            checkpoint::session_checkpoint_forget,
            checkpoint::session_checkpoint_file_diff,
            checkpoint::session_checkpoint_undo,
            checkpoint::session_checkpoint_keep,
            set_traffic_lights_visible,
            set_window_background_blur,
            set_dock_badge,
            #[cfg(target_os = "macos")]
            menu::keybindings_set_overrides,
            #[cfg(target_os = "macos")]
            menu::autosave_set_enabled,
            open_new_window,
            window::hide_window,
            window::destroy_window,
            window::quit_poll_reply,
            window::quit_decision,
            window::quit_ready,
            window::set_window_glass_enabled,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_set_enabled,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_prepare,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_fit,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_submit,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_take,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_ack,
            #[cfg(target_os = "macos")]
            quick_composer::screenshots::quick_composer_release_capture,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_capture,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_git_open,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_git_state,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_git_fit,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_git_complete,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_composer_dismiss,
            window_transfer::stage_window_transfer,
            window_transfer::take_window_transfer,
            chat_background::save_chat_background,
            chat_background::remove_chat_background,
            chat_background::save_project_chat_background,
            chat_background::remove_project_chat_background,
            chat_workspace::chat_workspace_dir,
            terminal_agents::terminal_agents_list,
            software::software_status,
            terminal_history::terminal_history_load,
            terminal_history::terminal_history_save,
            terminal_history::terminal_history_retain,
            crash_log::crash_log_unseen,
            insi_errors::insi_errors_status,
            insi_errors::insi_errors_ensure,
            insi_errors::insi_errors_report_frontend,
            app_log::app_log,
            install_stamp::install_stamp,
            project_logo::save_project_logo,
            project_logo::remove_project_logo,
            project_logo::forget_logo_file,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Watchman");

    app.run(|handle, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            let _ = window::show_hidden_or_open_new(handle);
        }
        // The Dock's click while the bar is up: the bar is itself a visible window, so
        // macOS says a window is visible and the click used to do nothing.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows: true,
            ..
        } if minibar::has_hidden() => {
            minibar::restore_hidden(handle);
        }
        // A workspace window in front again, however it came back: the bar has nothing
        // left to stand for once none is hidden. The same on every OS.
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Focused(true),
            ..
        } => {
            minibar::window_is_back(handle, &label);
        }
        tauri::RunEvent::Ready => {
            #[cfg(target_os = "macos")]
            {
                macos::request_badge_authorization();
                notifications::install_delegate(handle);
                #[cfg(debug_assertions)]
                macos::prefer_bundle_dock_icon();
            }
            if runtime::serve::options().is_none() {
                // window-state restored each where it was left; a monitor it
                // sat on may be unplugged since.
                for window in window::workspace_windows(handle) {
                    window::keep_workspace_on_screen(&window);
                }
                window::ensure_launch_window_visible(handle);
            }
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } => {
            app_log::line("window.closed", &label);
            window::forget_quit_window(handle, &label);
            let other_window = window::workspace_windows(handle)
                .iter()
                .any(|window| window.label() != label);
            control::window_closed(handle, &label);
            if !other_window {
                reap_harness_children(handle);
            }
        }
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            if window::allow_exit() {
                return;
            }
            api.prevent_exit();
            // Last window destroyed (red button). Stay in the dock on macOS;
            // ⌘Q is a separate menu handler and arrives with an exit code.
            // Linux and Windows have no dock, so the last close is a quit.
            if !should_request_quit(code) {
                return;
            }
            window::request_quit(handle);
        }
        tauri::RunEvent::Exit => {
            app_log::line("app.exit", "");
            if let Some(email) = handle.try_state::<agent_email::AgentEmail>() {
                email.end_all();
            }
            if let Some(errors) = handle.try_state::<insi_errors::InsiErrorsHost>() {
                errors.stop();
            }
            reap_harness_children(handle);
            runtime::stop(handle);
        }
        _ => {}
    });
}

fn reap_harness_children(handle: &tauri::AppHandle) {
    if let Some(host) = handle.try_state::<harness::HarnessHost>() {
        host.kill_all();
    }
    if let Some(host) = handle.try_state::<pty::PtyHost>() {
        host.kill_all();
    }
}

#[cfg(all(debug_assertions, target_os = "macos"))]
pub fn ensure_macos_dev_bundle() {
    macos::ensure_dev_bundle();
}

#[cfg(test)]
mod tests {
    use super::should_request_quit;

    #[test]
    fn explicit_exit_requests_quit() {
        assert!(should_request_quit(Some(0)));
    }

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    #[test]
    fn last_window_close_requests_quit_without_dock() {
        assert!(should_request_quit(None));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn last_window_close_stays_alive_with_dock() {
        assert!(!should_request_quit(None));
    }
}
