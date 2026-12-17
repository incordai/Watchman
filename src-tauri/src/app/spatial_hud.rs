// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: BUSL-1.1

//! Transparent full-screen desktop overlay window for Watchman's Spatial Air-HUD
//! (`air-hud.html`, `src/features/spatial/airHudMain.tsx`).
//!
//! Floats directly over the user's real macOS / Windows desktop (no Watchman app
//! background, no opaque backdrop, no visible webcam feed) so curved app rails,
//! 4-corner docked mini-windows, the glowing fingertip pointer, and the 3D
//! Expressive Uma Blob float seamlessly over the live desktop screen.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

pub(crate) const LABEL: &str = "spatial-hud";

/// Monotonic generation token for the "auto-reopen Air Menu after external app/tab closes" watcher.
/// Any manual open, manual close, or full-Watchman restore bumps this so stale watchers exit cleanly.
static EXTERNAL_WATCH_GEN: AtomicU64 = AtomicU64::new(0);

fn cancel_external_watch() {
    EXTERNAL_WATCH_GEN.fetch_add(1, Ordering::SeqCst);
}

fn notify_closed(app: &AppHandle) {
    let _ = app.emit("spatial-hud:open-state", false);
    let _ = app.emit("spatial-hud:closed", ());
}

fn destroy_hud_only(app: &AppHandle) {
    if let Some(hud) = app.get_webview_window(LABEL) {
        let _ = hud.destroy();
    }
    notify_closed(app);
}

/// Closes the Spatial Air-HUD if open, cancels any pending external-app auto-reopen watcher,
/// and reliably broadcasts close events to both Watchman's main window and the MiniBar.
pub(crate) fn close_if_open(app: &AppHandle) {
    cancel_external_watch();
    destroy_hud_only(app);
}

fn open_hud_internal(app: &AppHandle, caller_window: Option<&WebviewWindow>) -> Result<(), String> {
    cancel_external_watch();

    if let Some(existing) = app.get_webview_window(LABEL) {
        let _ = existing.show();
        let _ = existing.set_focus();
        if let Some(bar) = app.get_webview_window(crate::minibar::LABEL) {
            let _ = bar.set_always_on_top(true);
            let _ = bar.show();
        }
        let _ = app.emit("spatial-hud:open-state", true);
        return Ok(());
    }

    let monitor = caller_window
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| {
            app.get_webview_window(crate::minibar::LABEL)
                .and_then(|w| w.current_monitor().ok().flatten())
        })
        .or_else(|| app.primary_monitor().ok().flatten());

    let (pos_x, pos_y, phys_w, phys_h, scale) = match monitor {
        Some(m) => {
            let area = m.work_area();
            (
                area.position.x,
                area.position.y,
                area.size.width,
                area.size.height,
                m.scale_factor().max(1.0),
            )
        }
        None => (0, 0, 1440, 900, 1.0),
    };

    // Reserve the bottom 82 logical px where Watchman's single floating MiniBar sits
    // (24px gap + 52px bar height) so the MiniBar expands in place and is ALWAYS 100%
    // unobstructed and clickable — zero second bar needed!
    let bar_reserve_phys = (82.0 * scale).round() as u32;
    let hud_phys_h = phys_h.saturating_sub(bar_reserve_phys).max(400);
    let logical_w = (phys_w as f64 / scale).max(800.0);
    let logical_h = (hud_phys_h as f64 / scale).max(400.0);

    let hud = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("air-hud.html".into()))
        .title("Watchman Air Menu")
        .inner_size(logical_w, logical_h)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(true)
        .visible(false)
        .build()
        .map_err(|e| format!("could not open Spatial Air-HUD window: {e}"))?;

    let app_on_close = app.clone();
    hud.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed | WindowEvent::CloseRequested { .. }) {
            notify_closed(&app_on_close);
        }
    });

    let _ = hud.set_position(PhysicalPosition::new(pos_x, pos_y));
    let _ = hud.set_size(PhysicalSize::new(phys_w, hud_phys_h));
    hud.show().map_err(|e| e.to_string())?;
    let _ = hud.set_focus();
    if let Some(bar) = app.get_webview_window(crate::minibar::LABEL) {
        let _ = bar.set_always_on_top(true);
        let _ = bar.show();
    }
    let _ = app.emit("spatial-hud:open-state", true);
    Ok(())
}

/// Opens (or focuses) the transparent full-screen Spatial Air-HUD overlay on the
/// monitor containing the caller window.
#[tauri::command]
pub(crate) fn spatial_hud_open(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    open_hud_internal(&app, Some(&window))
}

#[cfg(target_os = "macos")]
fn osascript_stdout(script: &str) -> Option<String> {
    let out = std::process::Command::new("osascript")
        .arg("-e")
        .arg(script)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(target_os = "macos")]
fn macos_app_window_count(app_name: &str) -> Option<usize> {
    let safe = app_name.replace('"', "");
    let script = format!(
        r#"tell application "System Events"
            if not (exists process "{safe}") then return "-1"
            try
                return (count of windows of process "{safe}") as text
            on error
                return "0"
            end try
        end tell"#
    );
    let raw = osascript_stdout(&script)?;
    let n: i64 = raw.trim().parse().ok()?;
    if n < 0 {
        None
    } else {
        Some(n as usize)
    }
}

#[cfg(target_os = "macos")]
fn macos_browser_tab_count(browser_name: &str) -> Option<usize> {
    let safe = browser_name.replace('"', "");
    let script = if safe == "Safari" {
        r#"tell application "Safari"
            if not running then return "-1"
            set c to 0
            repeat with w in windows
                set c to c + (count of tabs of w)
            end repeat
            return c as text
        end tell"#
            .to_string()
    } else if matches!(
        safe.as_str(),
        "Google Chrome" | "Brave Browser" | "Arc" | "Microsoft Edge" | "Chromium"
    ) {
        format!(
            r#"tell application "{safe}"
                if not running then return "-1"
                set c to 0
                repeat with w in windows
                    set c to c + (count of tabs of w)
                end repeat
                return c as text
            end tell"#
        )
    } else {
        return None;
    };
    let raw = osascript_stdout(&script)?;
    let n: i64 = raw.trim().parse().ok()?;
    if n < 0 {
        None
    } else {
        Some(n as usize)
    }
}

/// Auto-minimizes the Air Menu when the user launches an external app or browser site
/// (so Chrome/Brave/Spotify/Apple TV is NEVER trapped behind the Air Menu!), and watches
/// quietly in the background: once the user closes that app/window/tab while Watchman is
/// still on the floating MiniBar, automatically reopens the Air Menu!
#[tauri::command]
pub(crate) fn spatial_hud_watch_external_app(
    app: AppHandle,
    kind: String,
    target: String,
) -> Result<(), String> {
    let my_gen = EXTERNAL_WATCH_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    // Minimize/hide the Air Menu immediately so the launched app is 100% unobstructed!
    destroy_hud_only(&app);

    let app_bg = app.clone();
    std::thread::spawn(move || {
        // Give the external browser/app time to launch and come to the foreground.
        std::thread::sleep(Duration::from_millis(2200));
        if EXTERNAL_WATCH_GEN.load(Ordering::SeqCst) != my_gen {
            return;
        }

        #[cfg(target_os = "macos")]
        {
            let watched_app = if kind == "app" && !target.trim().is_empty() {
                target.trim().to_string()
            } else {
                osascript_stdout(
                    r#"tell application "System Events" to get name of first application process whose frontmost is true"#,
                )
                .unwrap_or_default()
            };

            if watched_app.is_empty()
                || watched_app.eq_ignore_ascii_case("Watchman")
                || watched_app.eq_ignore_ascii_case("Finder")
            {
                return;
            }

            let initial_tabs = if kind == "site" {
                macos_browser_tab_count(&watched_app)
            } else {
                None
            };
            let mut saw_open = macos_app_window_count(&watched_app).unwrap_or(0) > 0
                || initial_tabs.unwrap_or(0) > 0;

            // Watch up to 15 minutes (600 ticks × 1.5 s)
            for _ in 0..600 {
                std::thread::sleep(Duration::from_millis(1500));
                if EXTERNAL_WATCH_GEN.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                // Stop if user manually reopened Air Menu or restored full Watchman (MiniBar closed)
                if app_bg.get_webview_window(LABEL).is_some()
                    || app_bg.get_webview_window(crate::minibar::LABEL).is_none()
                {
                    return;
                }

                let win_count = macos_app_window_count(&watched_app);
                let tab_count = if initial_tabs.is_some() {
                    macos_browser_tab_count(&watched_app)
                } else {
                    None
                };

                if win_count.unwrap_or(0) > 0 || tab_count.unwrap_or(0) > 0 {
                    saw_open = true;
                }

                let app_closed = saw_open && win_count.unwrap_or(0) == 0;
                let tab_closed = match (initial_tabs, tab_count) {
                    (Some(init), Some(cur)) if init > 0 && cur < init => true,
                    (Some(_), None) => saw_open,
                    _ => false,
                };

                if app_closed || tab_closed {
                    if EXTERNAL_WATCH_GEN.load(Ordering::SeqCst) != my_gen {
                        return;
                    }
                    let app_reopen = app_bg.clone();
                    let _ = app_bg.run_on_main_thread(move || {
                        if app_reopen.get_webview_window(LABEL).is_none()
                            && app_reopen.get_webview_window(crate::minibar::LABEL).is_some()
                        {
                            let _ = open_hud_internal(&app_reopen, None);
                        }
                    });
                    return;
                }
            }
        }

        #[cfg(not(target_os = "macos"))]
        {
            let _ = (&app_bg, &kind, &target);
        }
    });

    Ok(())
}

/// Closes and destroys the floating Spatial Air-HUD overlay (immediately releasing the camera).
#[tauri::command]
pub(crate) fn spatial_hud_close(app: AppHandle) -> Result<(), String> {
    close_if_open(&app);
    Ok(())
}

/// Brings Watchman's primary workspace window forward and hides the floating Air-HUD
/// (normal behavior: full Watchman app open -> Air Menu hidden).
#[tauri::command]
pub(crate) fn spatial_hud_focus_main(app: AppHandle) -> Result<(), String> {
    close_if_open(&app);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
    Ok(())
}
