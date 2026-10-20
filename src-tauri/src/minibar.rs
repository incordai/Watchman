//! The floating bar Watchman minimizes to. When the owner minimizes a workspace
//! window and Settings › General › "Minimize to a floating bar" is on, that
//! window calls `minibar_show` (`src/features/minibar/model/minibar.ts`): the
//! window hides (so it leaves the taskbar) and a small always-on-top bar opens
//! on the screen (`minibar.html`, `src/features/minibar/main.tsx`). A click on
//! the bar calls `minibar_restore`, which brings the hidden windows back and
//! closes the bar. The workspace window keeps running while hidden: it sends
//! the bar its status (`minibar:status`) when the bar asks (`minibar:hello`).

use std::sync::Mutex;

use tauri::{
    AppHandle, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

pub(crate) const LABEL: &str = "minibar";
/// The bar's size in logical px (the page draws a rounded pill inside it).
const WIDTH: f64 = 300.0;
const HEIGHT: f64 = 48.0;
/// Its default distance from the bottom of the screen's work area, in logical px.
const BOTTOM_GAP: f64 = 24.0;

/// The workspace windows hidden for the bar, brought back by `minibar_restore`.
static HIDDEN: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Where the bar opens: bottom centre of `area` (a monitor's work area,
/// physical px), unless the owner moved it before (`saved`, physical px).
fn bar_position(
    area_pos: (i32, i32),
    area_size: (u32, u32),
    scale: f64,
    saved: Option<(i32, i32)>,
) -> (i32, i32) {
    if let Some(saved) = saved {
        return saved;
    }
    let width = (WIDTH * scale).round() as i32;
    let height = (HEIGHT * scale).round() as i32;
    let gap = (BOTTOM_GAP * scale).round() as i32;
    let x = area_pos.0 + (area_size.0 as i32 - width) / 2;
    let y = area_pos.1 + area_size.1 as i32 - height - gap;
    (x, y)
}

/// Hides `window` and shows the bar, at `x`/`y` (physical px) when the owner
/// placed it before. Async: building a window from a sync command can
/// deadlock on Windows.
#[tauri::command]
pub async fn minibar_show(
    app: AppHandle,
    window: WebviewWindow,
    x: Option<i32>,
    y: Option<i32>,
) -> Result<(), String> {
    if !crate::window::is_workspace_window(window.label()) {
        return Err("Only a workspace window minimizes to the bar.".into());
    }
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());
    window.hide().map_err(|e| e.to_string())?;
    if let Ok(mut hidden) = HIDDEN.lock() {
        let label = window.label().to_string();
        if !hidden.contains(&label) {
            hidden.push(label);
        }
    }

    if let Some(bar) = app.get_webview_window(LABEL) {
        return bar.show().map_err(|e| e.to_string());
    }
    let saved = x.zip(y);
    let position = match &monitor {
        Some(m) => {
            let area = m.work_area();
            bar_position(
                (area.position.x, area.position.y),
                (area.size.width, area.size.height),
                m.scale_factor(),
                saved,
            )
        }
        None => saved.unwrap_or((0, 0)),
    };
    let bar = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("minibar.html".into()))
        .title("Watchman")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        // A clear webview, so only the page's rounded pill shows, not a dark rectangle.
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("could not open the bar: {e}"))?;
    let _ = bar.set_position(PhysicalPosition::new(position.0, position.1));
    bar.show().map_err(|e| e.to_string())
}

/// Brings back the windows hidden for the bar (the main window when none are
/// recorded) and closes the bar. Called by the bar's click.
#[tauri::command]
pub async fn minibar_restore(app: AppHandle) -> Result<(), String> {
    let mut labels = HIDDEN
        .lock()
        .map(|mut h| std::mem::take(&mut *h))
        .unwrap_or_default();
    if labels.is_empty() {
        labels.push(crate::window::MAIN_LABEL.to_string());
    }
    for label in &labels {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
    if let Some(bar) = app.get_webview_window(LABEL) {
        let _ = bar.destroy();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_bottom_centre_of_the_work_area() {
        // A 1920x1040 work area (taskbar below) at 100% scale.
        assert_eq!(bar_position((0, 0), (1920, 1040), 1.0, None), (810, 968));
        // At 150% the bar and its gap scale with the screen.
        assert_eq!(bar_position((0, 0), (2880, 1560), 1.5, None), (1215, 1452));
        // A second monitor to the right.
        assert_eq!(
            bar_position((1920, 0), (1920, 1040), 1.0, None),
            (2730, 968)
        );
    }

    #[test]
    fn reopens_where_the_owner_left_it() {
        assert_eq!(
            bar_position((0, 0), (1920, 1040), 1.0, Some((40, 50))),
            (40, 50)
        );
    }

    #[test]
    fn the_bar_is_not_a_workspace_window() {
        assert!(!crate::window::is_workspace_window(LABEL));
    }
}
