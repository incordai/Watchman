// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use tauri::Manager;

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
pub fn set_traffic_lights_visible(window: tauri::Window, visible: bool) {
    crate::macos::set_visible(&window, visible);
}

/// No traffic lights off macOS: nothing to show or hide.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn set_traffic_lights_visible() {}

/// The blur radius behind the window's glass (`appearance.ts`).
#[cfg(target_os = "macos")]
#[tauri::command]
pub fn set_window_background_blur(window: tauri::Window, radius: u8) {
    crate::macos::set_background_blur_radius(&window, radius);
}

/// No background blur off macOS: nothing to set.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn set_window_background_blur() {}

/// This window's pending approvals on the Dock badge (`dockBadge.ts`).
#[cfg(target_os = "macos")]
#[tauri::command]
pub fn set_dock_badge(window: tauri::Window, count: u32) {
    crate::macos::set_window_badge(&window, count);
}

/// No Dock off macOS: no badge to set.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn set_dock_badge() {}

// Async so the window is built off the main thread. Building it from a sync
// command deadlocks WebView2 on Windows and leaves the new window blank
// (upstream Watchman #908).
#[tauri::command]
pub async fn open_new_window(app: tauri::AppHandle) -> Result<(), String> {
    crate::window::open_new_window(&app)
}

pub(crate) fn setup_chrome_and_windows(app: &tauri::App) -> tauri::Result<()> {
    crate::menu::install(app.handle())?;
    #[cfg(target_os = "windows")]
    crate::tray::install(app.handle())?;
    #[cfg(target_os = "macos")]
    {
        crate::quick_composer::init(app.handle())?;
        crate::macos::install_dock_menu(app.handle());
        if let Some(window) = app.get_webview_window("main") {
            crate::macos::install(&window);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_decorations(false);
            let _ = window.set_shadow(true);
        }
    }
    apply_launch_visibility(app);
    // After the windows exist: one of them answers a shutdown.
    crate::shutdown_guard::install(app.handle());
    Ok(())
}

fn apply_launch_visibility(app: &tauri::App) {
    // The window still runs the engine; a server just doesn't show it.
    if crate::runtime::serve::options().is_some() {
        for window in app.webview_windows().values() {
            let _ = window.hide();
        }
    } else if crate::autostart::launched_at_login() {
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
}

pub(crate) fn handle_run_event(handle: &tauri::AppHandle, event: tauri::RunEvent) {
    match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            // Clicking the Dock icon or launching Watchman while it is hidden behind the minibar,
            // minimized from `--autostart`, or has no visible windows must always bring it forward.
            if crate::minibar::has_hidden() {
                crate::minibar::restore_hidden(handle);
            } else if !has_visible_windows || crate::window::any_minimized_workspace_window(handle)
            {
                let _ = crate::window::show_hidden_or_open_new(handle);
            }
        }
        // A workspace window in front again, however it came back: the bar has nothing
        // left to stand for once none is hidden. The same on every OS.
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Focused(true),
            ..
        } => {
            crate::minibar::window_is_back(handle, &label);
        }
        tauri::RunEvent::Ready => on_ready(handle),
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } => on_window_destroyed(handle, &label),
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            on_exit_requested(handle, api, code);
        }
        tauri::RunEvent::Exit => on_exit(handle),
        _ => {}
    }
}

fn on_ready(handle: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        crate::macos::request_badge_authorization();
        crate::notifications::install_delegate(handle);
        #[cfg(debug_assertions)]
        crate::macos::prefer_bundle_dock_icon();
    }
    if crate::runtime::serve::options().is_none() {
        // window-state restored each where it was left; a monitor it
        // sat on may be unplugged since.
        for window in crate::window::workspace_windows(handle) {
            crate::window::keep_workspace_on_screen(&window);
        }
        crate::window::ensure_launch_window_visible(handle);
    }
}

fn on_window_destroyed(handle: &tauri::AppHandle, label: &str) {
    crate::app_log::line("window.closed", label);
    crate::window::forget_quit_window(handle, label);
    let other_window = crate::window::workspace_windows(handle)
        .iter()
        .any(|window| window.label() != label);
    crate::control::window_closed(handle, label);
    if !other_window {
        reap_harness_children(handle);
    }
}

fn on_exit_requested(handle: &tauri::AppHandle, api: tauri::ExitRequestApi, code: Option<i32>) {
    if crate::window::allow_exit() {
        return;
    }
    api.prevent_exit();
    // Last window destroyed (red button). Stay in the dock on macOS;
    // ⌘Q is a separate menu handler and arrives with an exit code.
    // Linux and Windows have no dock, so the last close is a quit.
    if !should_request_quit(code) {
        return;
    }
    crate::window::request_quit(handle);
}

fn on_exit(handle: &tauri::AppHandle) {
    crate::app_log::line("app.exit", "");
    if let Some(email) = handle.try_state::<crate::agent_email::AgentEmail>() {
        email.end_all();
    }
    if let Some(errors) = handle.try_state::<crate::insi_errors::InsiErrorsHost>() {
        errors.stop();
    }
    if let Some(inagent) = handle.try_state::<crate::inagent_service::InagentHost>() {
        inagent.stop();
    }
    if let Some(inbrowse) = handle.try_state::<crate::inbrowse_service::InbrowseHost>() {
        inbrowse.stop();
    }
    if let Some(incu) = handle.try_state::<crate::incu_service::IncuHost>() {
        incu.stop();
    }
    reap_harness_children(handle);
    crate::runtime::stop(handle);
}

fn reap_harness_children(handle: &tauri::AppHandle) {
    if let Some(host) = handle.try_state::<crate::harness::HarnessHost>() {
        host.kill_all();
    }
    if let Some(host) = handle.try_state::<crate::pty::PtyHost>() {
        host.kill_all();
    }
}

fn should_request_quit(code: Option<i32>) -> bool {
    code.is_some() || cfg!(any(target_os = "linux", target_os = "windows"))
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
