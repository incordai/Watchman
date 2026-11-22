// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};
use tauri::{
    Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
};

const PAGE: &str = "src/app/shell/notices.html";
const PREFIX: &str = "browser-notices-";

/// A notice stack measured in the workspace's physical viewport coordinates.
/// Topic: watchman notices
#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notices {
    revision: u32,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    zoom: f64,
    markup: String,
    theme: String,
    colors: Vec<(String, String)>,
}

/// The newest request replaces any previous one while the native page loads.
/// Topic: watchman notices
#[derive(Default)]
struct Popup {
    ready: bool,
    notices: Option<Notices>,
}

static POPUPS: LazyLock<Mutex<HashMap<String, Popup>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Place the popup and send its latest contents to its registered listener.
/// Topic: watchman notices
fn present(owner: &Window, popup: &WebviewWindow) -> Result<(), String> {
    let notices = {
        let popups = POPUPS.lock().map_err(|e| e.to_string())?;
        let Some(state) = popups.get(popup.label()).filter(|state| state.ready) else {
            return Ok(());
        };
        state.notices.clone()
    };
    let Some(notices) = notices else {
        return popup.hide().map_err(|e| e.to_string());
    };
    let origin = owner.inner_position().map_err(|e| e.to_string())?;
    popup
        .set_position(PhysicalPosition::new(
            origin.x.saturating_add(notices.x),
            origin.y.saturating_add(notices.y),
        ))
        .map_err(|e| e.to_string())?;
    popup
        .set_size(PhysicalSize::new(notices.width, notices.height))
        .map_err(|e| e.to_string())?;
    popup.set_zoom(notices.zoom).map_err(|e| e.to_string())?;
    popup
        .emit_to(popup.label(), "browser-notices-content", notices)
        .map_err(|e| e.to_string())
}

/// Create a transparent child popup above the workspace's native Browser.
/// Topic: watchman notices
fn open_popup(owner: &Window, label: &str) -> Result<(), String> {
    let popup = WebviewWindowBuilder::new(owner.app_handle(), label, WebviewUrl::App(PAGE.into()))
        .parent_raw(owner.ns_window().map_err(|e| e.to_string())?)
        .inner_size(1.0, 1.0)
        .decorations(false)
        .resizable(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .accept_first_mouse(true)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;

    let event_owner = owner.clone();
    owner.on_window_event(move |event| match event {
        WindowEvent::Destroyed => {
            if let Ok(mut popups) = POPUPS.lock() {
                popups.remove(popup.label());
            }
            let _ = popup.destroy();
        }
        // A click into the embedded Browser can blur the workspace webview.
        // The native parent keeps the popup with the workspace while it blurs.
        WindowEvent::Focused(true) | WindowEvent::Moved(_) => {
            let _ = present(&event_owner, &popup);
        }
        _ => {}
    });
    Ok(())
}

/// Wait until the popup listens and draws before ordering it above the Browser.
/// Topic: watchman notices
#[tauri::command]
pub fn browser_notices_ready(popup: WebviewWindow, revision: Option<u32>) -> Result<(), String> {
    let Some(label) = popup.label().strip_prefix(PREFIX) else {
        return Err("A native notice popup is required".into());
    };
    let owner = popup
        .app_handle()
        .get_window(label)
        .ok_or("Missing notice workspace")?;
    let Some(revision) = revision else {
        if let Some(state) = POPUPS
            .lock()
            .map_err(|e| e.to_string())?
            .get_mut(popup.label())
        {
            state.ready = true;
        }
        return present(&owner, &popup);
    };
    let ordered = popup.clone();
    popup
        .run_on_main_thread(move || {
            let current = POPUPS.lock().is_ok_and(|popups| {
                popups
                    .get(ordered.label())
                    .and_then(|state| state.notices.as_ref())
                    .is_some_and(|live| live.revision == revision)
            });
            if !current {
                return;
            }
            if let Some(window) = crate::macos::ns_window(&ordered) {
                // Browser focus can reorder sibling surfaces. Stay above the
                // workspace while letting macOS hide the popup in other apps.
                window.setHidesOnDeactivate(true);
                if owner.is_focused().unwrap_or(false) {
                    window.orderFrontRegardless();
                }
                let _ = owner.emit_to(owner.label(), "browser-notices-ready", revision);
            }
        })
        .map_err(|e| e.to_string())
}

/// Show or clear the workspace's native notices. Only the workspace measures them.
/// Topic: watchman notices
#[tauri::command]
pub async fn browser_notices(owner: Window, notices: Option<Notices>) -> Result<(), String> {
    let label = format!("{PREFIX}{}", owner.label());
    let popup = owner.app_handle().get_webview_window(&label);
    if popup.is_none() && notices.is_none() {
        return Ok(());
    }
    if notices.as_ref().is_some_and(|notice| {
        !(1..=8192).contains(&notice.width)
            || !(1..=8192).contains(&notice.height)
            || !(0.2..=8.0).contains(&notice.zoom)
            || notice.markup.len() > 100_000
    }) {
        return Err("Invalid native notice presentation".into());
    }
    POPUPS
        .lock()
        .map_err(|e| e.to_string())?
        .entry(label.clone())
        .or_default()
        .notices = notices;
    if let Some(popup) = popup {
        present(&owner, &popup)
    } else {
        open_popup(&owner, &label)
    }
}

/// Relay a click only from the workspace's own popup and its current revision.
/// Topic: watchman notices
#[tauri::command]
pub fn browser_notice_action(popup: Window, revision: u32, index: usize) -> Result<(), String> {
    let Some(label) = popup.label().strip_prefix(PREFIX) else {
        return Err("A native notice popup is required".into());
    };
    let current = POPUPS
        .lock()
        .map_err(|e| e.to_string())?
        .get(popup.label())
        .and_then(|state| state.notices.as_ref())
        .is_some_and(|notice| notice.revision == revision);
    if !current {
        return Ok(());
    }
    popup
        .app_handle()
        .emit_to(label, "browser-notice-action", (revision, index))
        .map_err(|e| e.to_string())
}
