// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use tauri::Manager;

pub(crate) fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    init_logs_and_single_instance(app)?;
    init_core_services(app.handle())?;
    crate::app_lifecycle::setup_chrome_and_windows(app)?;
    Ok(())
}

fn init_logs_and_single_instance(app: &tauri::App) -> tauri::Result<()> {
    let app_data_dir = app.path().app_data_dir()?;
    // First, so a panic anywhere after this is kept for the next launch.
    crate::crash_log::install(app_data_dir.clone());
    crate::app_log::install(app_data_dir.clone());
    // Incode's API services (the Anthropic API, Z.ai, OpenRouter, Manthan) in its settings from the first start,
    // so their key fields show in Settings › Providers (`incode_settings.rs`).
    if let Err(e) = crate::incode_settings::ensure_default_api_models() {
        eprintln!("[watchman] Incode's API services could not be added to its settings: {e}");
    }
    crate::app_log::line(
        "app.start",
        &format!(
            "version={} os={}",
            app.package_info().version,
            std::env::consts::OS
        ),
    );
    // Only one Watchman per machine: the installed app takes the other
    // copies out of the OS's list of apps (a copy already handed off, main.rs).
    crate::single_app::clean_up_registrations();
    // A second Watchman on the same app data would share its database
    // and its runtime.json; refuse before touching either (including duplicate
    // macOS LaunchAgent `--autostart` + Dock/Login Item launches).
    if crate::runtime::serve::options().is_some() {
        if let Err(e) = crate::runtime::serve::check_single_instance(&app_data_dir) {
            eprintln!("watchman serve: {e}");
            std::process::exit(crate::runtime::serve::EXIT_ALREADY_RUNNING);
        }
    } else if !cfg!(debug_assertions) && std::env::var_os("WATCHMAN_DEV").is_none() {
        if let Err(e) = crate::runtime::serve::check_single_instance(&app_data_dir) {
            crate::app_log::line(
                "app.single_instance",
                &format!("duplicate launch skipped: {e}"),
            );
            #[cfg(target_os = "macos")]
            if !crate::autostart::launched_at_login() {
                let _ = std::process::Command::new("osascript")
                    .args([
                        "-e",
                        "tell application \"Watchman\" to reopen",
                        "-e",
                        "tell application \"Watchman\" to activate",
                    ])
                    .status();
            }
            std::process::exit(0);
        }
    }
    Ok(())
}

fn init_core_services(handle: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    crate::harness::reap_orphaned_harness_processes();
    crate::session_store::init(handle)?;
    // After the store it writes to: the log of what agents say in a chat.
    crate::session_events::init(handle);
    // Sends that log to the memory engine and clears it once the engine holds it.
    crate::session_capture::init(handle);
    crate::control::init(handle)?;
    crate::reminders::init(handle);
    crate::checkpoint::init(handle)?;
    // The memory engine Watchman ships: started, or replaced, on its
    // own thread; the window reads its progress.
    crate::memory_engine::init(handle);
    crate::insi_errors::init(handle);
    crate::inagent_service::init(handle);
    crate::inbrowse_service::init(handle);
    crate::inmetric_service::init(handle);
    // The CLI's way in. Watchman works without it, so a failure to
    // listen is reported, not fatal.
    if let Err(e) = crate::runtime::start(handle) {
        // A server with no API serves nothing.
        if crate::runtime::serve::options().is_some() {
            eprintln!("watchman serve: {e}");
            std::process::exit(1);
        }
        eprintln!("[runtime] the CLI can't reach this Watchman: {e}");
    }
    Ok(())
}
