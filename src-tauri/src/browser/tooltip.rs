// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use tauri::{
    webview::PageLoadEvent, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
};

/// Coordinates and styling measured from the workspace tooltip.
/// Topic: browser overlay layering
#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tooltip {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    zoom: f64,
    pieces: Vec<TooltipPiece>,
    font_size: String,
    line_height: String,
    font_family: String,
    background: String,
    border_color: String,
}

/// One styled text run copied from the normal tooltip content.
/// Topic: browser overlay layering
#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TooltipPiece {
    text: String,
    color: String,
    weight: String,
    margin_left: String,
}

/// Holds the latest tooltip while the popup page loads.
/// Topic: browser overlay layering
#[derive(Default)]
struct Presentation {
    ready: bool,
    tooltip: Option<Tooltip>,
}

// A pointer-inert popup is shared by the Browser tabs in each workspace window.
static TOOLTIP_WINDOWS: LazyLock<Mutex<HashMap<String, Presentation>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Draws the latest tip in the native child window without focusing it.
/// Topic: browser overlay layering
fn present(owner: &Window, popup: &WebviewWindow) -> Result<(), String> {
    let tooltip = {
        let windows = TOOLTIP_WINDOWS.lock().map_err(|e| e.to_string())?;
        let Some(state) = windows.get(popup.label()) else {
            return Ok(());
        };
        if !state.ready {
            return Ok(());
        }
        state.tooltip.clone()
    };
    let Some(tooltip) = tooltip else {
        return popup.hide().map_err(|e| e.to_string());
    };
    let origin = owner.inner_position().map_err(|e| e.to_string())?;
    let payload = serde_json::to_string(&tooltip).map_err(|e| e.to_string())?;
    popup
        .set_ignore_cursor_events(true)
        .map_err(|e| e.to_string())?;
    popup
        .set_position(PhysicalPosition::new(
            origin.x.saturating_add(tooltip.x),
            origin.y.saturating_add(tooltip.y),
        ))
        .map_err(|e| e.to_string())?;
    popup
        .set_size(PhysicalSize::new(tooltip.width, tooltip.height))
        .map_err(|e| e.to_string())?;
    popup.set_zoom(tooltip.zoom).map_err(|e| e.to_string())?;
    popup
        .eval(format!(
            "window.dispatchEvent(new CustomEvent('watchman:tooltip', {{detail:{payload}}}))"
        ))
        .map_err(|e| e.to_string())?;
    show_without_focus(popup)
}

/// Orders the tooltip above the Browser without changing workspace focus.
/// Topic: browser overlay layering
fn show_without_focus(popup: &WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // Tauri's show calls makeKeyAndOrderFront on macOS. That can make
        // the owning window lose focus and close its own tooltip immediately.
        let ordered = popup.clone();
        popup
            .run_on_main_thread(move || {
                let pending = TOOLTIP_WINDOWS.lock().is_ok_and(|windows| {
                    windows
                        .get(ordered.label())
                        .is_some_and(|state| state.tooltip.is_some())
                });
                if !pending {
                    return;
                }
                if let Some(window) = crate::macos::ns_window(&ordered) {
                    window.orderFrontRegardless();
                    crate::app_log::line("browser.tooltip_shown", "");
                }
            })
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        popup.show().map_err(|e| e.to_string())
    }
}

/// Creates the workspace's tooltip window on first use. The page-load callback
/// draws the latest request, which may have been replaced or cleared by then.
/// Topic: browser overlay layering
async fn open_popup(owner: &Window, label: &str) -> Result<(), String> {
    let loaded_owner = owner.clone();
    let builder = WebviewWindowBuilder::new(
        owner.app_handle(),
        label,
        WebviewUrl::App("src/features/browser/tooltip.html".into()),
    );
    // A workspace hosts multiple webviews. Attach to its native window so
    // the hover surface can layer above the Browser child while remaining click-through.
    #[cfg(target_os = "macos")]
    let builder = builder.parent_raw(owner.ns_window().map_err(|e| e.to_string())?);
    #[cfg(windows)]
    let builder = builder.owner_raw(owner.hwnd().map_err(|e| e.to_string())?);
    let popup = builder
        .inner_size(1.0, 1.0)
        .decorations(false)
        .resizable(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .on_page_load(move |popup, payload| {
            // First-load events for the initial blank page cannot render a tip. `payload.url()` is the page-load event's own
            // address (safe), not the webview's url() that panics (`address.rs`).
            if payload.event() != PageLoadEvent::Finished
                || !payload.url().path().ends_with("/tooltip.html")
            {
                return;
            }
            if let Ok(mut windows) = TOOLTIP_WINDOWS.lock() {
                if let Some(state) = windows.get_mut(popup.label()) {
                    state.ready = true;
                }
            }
            // A failed native draw is logged without exposing hover text.
            if let Err(error) = present(&loaded_owner, &popup) {
                crate::app_log::line("browser.tooltip_failed", &error);
            }
        })
        .build()
        .map_err(|e| e.to_string())?;

    // The tooltip follows its workspace lifetime and never stays above a
    // different app or at an old desktop position when its parent moves.
    owner.on_window_event(move |event| match event {
        WindowEvent::Destroyed => {
            if let Ok(mut windows) = TOOLTIP_WINDOWS.lock() {
                windows.remove(popup.label());
            }
            let _ = popup.destroy();
        }
        WindowEvent::Focused(false) | WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if let Ok(mut windows) = TOOLTIP_WINDOWS.lock() {
                if let Some(state) = windows.get_mut(popup.label()) {
                    state.tooltip = None;
                }
            }
            let _ = popup.hide();
        }
        _ => {}
    });
    Ok(())
}

/// Shows or clears a tooltip layered above a native Browser tab.
/// The invoking window supplies the coordinate origin. A WebviewWindow
/// command argument would reject the workspace once a Browser child opens.
/// Topic: browser overlay layering
#[tauri::command]
pub async fn browser_tooltip(owner: Window, tooltip: Option<Tooltip>) -> Result<(), String> {
    if !super::tabs::TABS_SUPPORTED {
        return Ok(());
    }
    let label = format!("browser-tooltip-{}", owner.label());
    let popup = owner.app_handle().get_webview_window(&label);
    if popup.is_none() && tooltip.is_none() {
        return Ok(());
    }
    if tooltip.as_ref().is_some_and(|tip| {
        tip.width == 0
            || tip.height == 0
            || tip.width > 2048
            || tip.height > 2048
            || !tip.zoom.is_finite()
            || !(0.2..=8.0).contains(&tip.zoom)
    }) {
        return Err("Invalid browser tooltip bounds".into());
    }
    TOOLTIP_WINDOWS
        .lock()
        .map_err(|e| e.to_string())?
        .entry(label.clone())
        .or_default()
        .tooltip = tooltip;
    if let Some(popup) = popup {
        present(&owner, &popup)
    } else {
        open_popup(&owner, &label).await
    }
}
