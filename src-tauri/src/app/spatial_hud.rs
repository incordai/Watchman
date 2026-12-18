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
        if matches!(
            event,
            WindowEvent::Destroyed | WindowEvent::CloseRequested { .. }
        ) {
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
    if n <= 0 {
        Some(0)
    } else {
        Some(n as usize)
    }
}

#[cfg(target_os = "macos")]
fn extract_url_host(url: &str) -> Option<String> {
    let trimmed = url.trim();
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let host_port = without_scheme.split(['/', '?', '#']).next()?.trim();
    let host = host_port.split(':').next()?.trim().to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    if host.is_empty() || !host.contains('.') {
        None
    } else {
        Some(host)
    }
}

#[cfg(target_os = "macos")]
fn macos_browser_has_url_host(browser_name: &str, host: &str) -> Option<bool> {
    let safe_browser = browser_name.replace('"', "");
    let safe_host = host.replace('"', "").to_ascii_lowercase();
    if safe_host.is_empty() {
        return None;
    }
    let script = if safe_browser == "Safari" {
        format!(
            r#"tell application "Safari"
                if not running then return "closed"
                repeat with w in windows
                    repeat with t in tabs of w
                        try
                            if (URL of t as text) contains "{safe_host}" then return "yes"
                        end try
                    end repeat
                end repeat
                return "no"
            end tell"#
        )
    } else if matches!(
        safe_browser.as_str(),
        "Google Chrome" | "Brave Browser" | "Arc" | "Microsoft Edge" | "Chromium"
    ) {
        format!(
            r#"tell application "{safe_browser}"
                if not running then return "closed"
                repeat with w in windows
                    repeat with t in tabs of w
                        try
                            if (URL of t as text) contains "{safe_host}" then return "yes"
                        end try
                    end repeat
                end repeat
                return "no"
            end tell"#
        )
    } else {
        return None;
    };
    let raw = osascript_stdout(&script)?;
    match raw.trim() {
        "yes" => Some(true),
        "no" | "closed" => Some(false),
        _ => None,
    }
}

/// Auto-minimizes the Air Menu when the user launches an external app or browser site
/// (so Chrome/Brave/Spotify/Apple TV is NEVER trapped behind the Air Menu!), and watches
/// quietly in the background: once the user actually closes that specific site tab or app
/// (confirmed across 2 consecutive checks so transient AppleScript errors or redirect tabs
/// NEVER pop Air Menu back over an open browser!), automatically reopens the Air Menu!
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
        // Give the external browser/app time to launch and load the target tab.
        std::thread::sleep(Duration::from_millis(2600));
        if EXTERNAL_WATCH_GEN.load(Ordering::SeqCst) != my_gen {
            return;
        }

        #[cfg(target_os = "macos")]
        {
            let mut watched_app = if kind == "app" && !target.trim().is_empty() {
                target.trim().to_string()
            } else {
                String::new()
            };
            if watched_app.is_empty() {
                for _ in 0..4 {
                    let front = osascript_stdout(
                        r#"tell application "System Events" to get name of first application process whose frontmost is true"#,
                    )
                    .unwrap_or_default();
                    if !front.is_empty()
                        && !front.eq_ignore_ascii_case("Watchman")
                        && !front.eq_ignore_ascii_case("Finder")
                    {
                        watched_app = front;
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(800));
                    if EXTERNAL_WATCH_GEN.load(Ordering::SeqCst) != my_gen {
                        return;
                    }
                }
            }

            if watched_app.is_empty()
                || watched_app.eq_ignore_ascii_case("Watchman")
                || watched_app.eq_ignore_ascii_case("Finder")
            {
                crate::app_log::line(
                    "spatial.external_watch_skip",
                    &format!("kind={kind} target={target} frontmost={watched_app}"),
                );
                return;
            }

            let target_host = if kind == "site" {
                extract_url_host(&target)
            } else {
                None
            };

            let mut saw_open = macos_app_window_count(&watched_app).unwrap_or(0) > 0;
            let mut saw_host_tab = target_host
                .as_deref()
                .and_then(|h| macos_browser_has_url_host(&watched_app, h))
                .unwrap_or(false);
            let mut closed_streak: u8 = 0;

            crate::app_log::line(
                "spatial.external_watch_start",
                &format!(
                    "kind={kind} app={watched_app} host={} saw_open={saw_open} saw_tab={saw_host_tab}",
                    target_host.as_deref().unwrap_or("none")
                ),
            );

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
                let host_present = target_host
                    .as_deref()
                    .and_then(|h| macos_browser_has_url_host(&watched_app, h));

                if win_count.unwrap_or(0) > 0 {
                    saw_open = true;
                }
                if host_present == Some(true) {
                    saw_host_tab = true;
                }

                // Only count as closed when macOS positively confirms the window or specific host
                // tab is gone — NEVER reopen on transient AppleScript `None` errors or unrelated tab changes!
                let app_closed = saw_open && matches!(win_count, Some(0));
                let host_tab_closed = saw_host_tab && host_present == Some(false);

                if app_closed || host_tab_closed {
                    closed_streak = closed_streak.saturating_add(1);
                } else {
                    closed_streak = 0;
                }

                if closed_streak >= 2 {
                    if EXTERNAL_WATCH_GEN.load(Ordering::SeqCst) != my_gen {
                        return;
                    }
                    crate::app_log::line(
                        "spatial.external_watch_reopen",
                        &format!("app={watched_app} app_closed={app_closed} host_tab_closed={host_tab_closed}"),
                    );
                    let app_reopen = app_bg.clone();
                    let _ = app_bg.run_on_main_thread(move || {
                        if app_reopen.get_webview_window(LABEL).is_none()
                            && app_reopen
                                .get_webview_window(crate::minibar::LABEL)
                                .is_some()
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

pub(crate) const GUIDANCE_LABEL: &str = "visual-guidance";

/// Shows (or updates) Watchman's transparent, click-through visual guidance overlay over
/// the active monitor without stealing OS focus or blocking user mouse clicks.
#[tauri::command]
pub(crate) fn spatial_guidance_show(
    app: AppHandle,
    payload: serde_json::Value,
) -> Result<(), String> {
    let win = if let Some(existing) = app.get_webview_window(GUIDANCE_LABEL) {
        let _ = existing.set_ignore_cursor_events(true);
        let _ = existing.show();
        existing
    } else {
        let monitor = app
            .get_webview_window(crate::minibar::LABEL)
            .and_then(|w| w.current_monitor().ok().flatten())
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
        let logical_w = (phys_w as f64 / scale).max(800.0);
        let logical_h = (phys_h as f64 / scale).max(400.0);

        let created = WebviewWindowBuilder::new(
            &app,
            GUIDANCE_LABEL,
            WebviewUrl::App("visual-guidance.html".into()),
        )
        .title("Watchman Visual Guidance")
        .inner_size(logical_w, logical_h)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("could not open Visual Guidance overlay: {e}"))?;

        let _ = created.set_position(PhysicalPosition::new(pos_x, pos_y));
        let _ = created.set_size(PhysicalSize::new(phys_w, phys_h));
        let _ = created.set_ignore_cursor_events(true);
        created.show().map_err(|e| e.to_string())?;
        created
    };

    let _ = win.set_ignore_cursor_events(true);
    let _ = app.emit("visual-guidance:update", payload.clone());
    // Emit a second time shortly after initial mount so a freshly created webview never misses the first payload.
    let app_retry = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(220));
        if app_retry.get_webview_window(GUIDANCE_LABEL).is_some() {
            let _ = app_retry.emit("visual-guidance:update", payload);
        }
    });
    Ok(())
}

/// Immediately hides and clears the click-through Visual Guidance overlay.
#[tauri::command]
pub(crate) fn spatial_guidance_clear(app: AppHandle) -> Result<(), String> {
    let _ = app.emit("visual-guidance:clear", ());
    if let Some(win) = app.get_webview_window(GUIDANCE_LABEL) {
        let _ = win.hide();
    }
    Ok(())
}
