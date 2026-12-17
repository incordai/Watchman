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

use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

pub(crate) const LABEL: &str = "spatial-hud";

fn notify_closed(app: &AppHandle) {
    let _ = app.emit("spatial-hud:open-state", false);
    let _ = app.emit("spatial-hud:closed", ());
}

/// Closes the Spatial Air-HUD if open and reliably broadcasts close events to both
/// Watchman's main window (restarting standby gesture wake) and the MiniBar (returning the blob).
pub(crate) fn close_if_open(app: &AppHandle) {
    if let Some(hud) = app.get_webview_window(LABEL) {
        let _ = hud.destroy();
    }
    notify_closed(app);
}

/// Opens (or focuses) the transparent full-screen Spatial Air-HUD overlay on the
/// monitor containing the caller window.
#[tauri::command]
pub(crate) fn spatial_hud_open(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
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

    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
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

    let hud = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("air-hud.html".into()))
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
