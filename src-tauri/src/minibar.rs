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
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub(crate) const LABEL: &str = "minibar";
/// The bar's size in logical px: the page's 322x44 pill (MiniBar.tsx) and its
/// 4px padding all round.
const WIDTH: f64 = 330.0;
const HEIGHT: f64 = 52.0;
/// Its default distance from the bottom of the screen's work area, in logical px.
const BOTTOM_GAP: f64 = 24.0;

/// The workspace windows hidden for the bar, brought back by `minibar_restore`.
static HIDDEN: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Where the bar opens: bottom centre of `area` (a monitor's work area,
/// physical px), unless the owner moved it before (`saved`: the bar's
/// bottom-centre point, physical px, which stays put as the bar grows for its
/// popups).
fn bar_position(
    area_pos: (i32, i32),
    area_size: (u32, u32),
    scale: f64,
    saved: Option<(i32, i32)>,
) -> (i32, i32) {
    let width = (WIDTH * scale).round() as i32;
    let height = (HEIGHT * scale).round() as i32;
    if let Some((anchor_x, anchor_y)) = saved {
        return (anchor_x - width / 2, anchor_y - height);
    }
    let gap = (BOTTOM_GAP * scale).round() as i32;
    let x = area_pos.0 + (area_size.0 as i32 - width) / 2;
    let y = area_pos.1 + area_size.1 as i32 - height - gap;
    (x, y)
}

/// The bar's new bounds (physical px: x, y, width, height) for content of
/// `want` (logical px), keeping its bottom-centre point where it is so the
/// pill stays put while popups grow above it. Never taller than the work area
/// `area` (position, size) and never off its edges.
fn fit_bounds(
    pos: (i32, i32),
    size: (u32, u32),
    scale: f64,
    want: (f64, f64),
    area: Option<((i32, i32), (u32, u32))>,
) -> (i32, i32, u32, u32) {
    let mut width = (want.0.max(WIDTH) * scale).round() as u32;
    let mut height = (want.1.max(HEIGHT) * scale).round() as u32;
    if let Some((_, area_size)) = area {
        width = width.min(area_size.0);
        height = height.min(area_size.1);
    }
    let centre = pos.0 + size.0 as i32 / 2;
    let bottom = pos.1 + size.1 as i32;
    let mut x = centre - width as i32 / 2;
    let mut y = bottom - height as i32;
    if let Some((area_pos, area_size)) = area {
        let right = area_pos.0 + area_size.0 as i32 - width as i32;
        let lowest = area_pos.1 + area_size.1 as i32 - height as i32;
        x = x.clamp(area_pos.0, right);
        y = y.clamp(area_pos.1, lowest);
    }
    (x, y, width, height)
}

/// Hides `window` and shows the bar, its bottom centre at `x`/`y` (physical
/// px) when the owner placed it before. Async: building a window from a sync
/// command can deadlock on Windows.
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

/// Resizes the bar to its content, `width` x `height` logical px, growing
/// upward from where its pill sits (`fit_bounds`). Called by the bar's page
/// (`src/features/minibar/ui/MiniBar.tsx`) as popups come and go above the pill.
#[tauri::command]
pub async fn minibar_fit(window: WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Only the bar fits itself.".into());
    }
    if !(width.is_finite() && height.is_finite()) {
        return Err("The bar's size must be a number.".into());
    }
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let area = window.current_monitor().ok().flatten().map(|m| {
        let area = m.work_area();
        (
            (area.position.x, area.position.y),
            (area.size.width, area.size.height),
        )
    });
    let (x, y, w, h) = fit_bounds(
        (pos.x, pos.y),
        (size.width, size.height),
        scale,
        (width, height),
        area,
    );
    if (w, h) == (size.width, size.height) && (x, y) == (pos.x, pos.y) {
        return Ok(());
    }
    window
        .set_size(PhysicalSize::new(w, h))
        .map_err(|e| e.to_string())?;
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_bottom_centre_of_the_work_area() {
        // A 1920x1040 work area (taskbar below) at 100% scale.
        assert_eq!(bar_position((0, 0), (1920, 1040), 1.0, None), (795, 964));
        // At 150% the bar and its gap scale with the screen.
        assert_eq!(bar_position((0, 0), (2880, 1560), 1.5, None), (1192, 1446));
        // A second monitor to the right.
        assert_eq!(
            bar_position((1920, 0), (1920, 1040), 1.0, None),
            (2715, 964)
        );
    }

    #[test]
    fn reopens_where_the_owner_left_it() {
        // The saved point is the bar's bottom centre.
        assert_eq!(
            bar_position((0, 0), (1920, 1040), 1.0, Some((400, 900))),
            (235, 848)
        );
        assert_eq!(
            bar_position((0, 0), (2880, 1560), 1.5, Some((600, 1350))),
            (353, 1272)
        );
    }

    #[test]
    fn grows_upward_and_wider_keeping_the_pill_in_place() {
        let area = Some(((0, 0), (1920, 1040)));
        // The 330x52 bar at (795, 964) grows to 380x300 for a card above it.
        assert_eq!(
            fit_bounds((795, 964), (330, 52), 1.0, (380.0, 300.0), area),
            (770, 716, 380, 300)
        );
        // And shrinks back to the bar once the card is answered.
        assert_eq!(
            fit_bounds((770, 716), (380, 300), 1.0, (330.0, 52.0), area),
            (795, 964, 330, 52)
        );
        // Never smaller than the bar.
        assert_eq!(
            fit_bounds((795, 964), (330, 52), 1.0, (10.0, 10.0), area),
            (795, 964, 330, 52)
        );
    }

    #[test]
    fn stays_on_the_screen_when_it_grows() {
        let area = Some(((0, 0), (1920, 1040)));
        // Near the top: the popups push the window down to the screen's top edge.
        assert_eq!(
            fit_bounds((810, 10), (300, 48), 1.0, (380.0, 300.0), area),
            (770, 0, 380, 300)
        );
        // In the left corner: kept inside the left edge.
        assert_eq!(
            fit_bounds((0, 968), (300, 48), 1.0, (380.0, 300.0), area),
            (0, 716, 380, 300)
        );
        // Taller than the screen: capped at its height.
        assert_eq!(
            fit_bounds((810, 968), (300, 48), 1.0, (380.0, 5000.0), area),
            (770, 0, 380, 1040)
        );
        // At 150% the logical size scales.
        assert_eq!(
            fit_bounds((0, 1000), (450, 72), 1.5, (380.0, 100.0), None),
            (-60, 922, 570, 150)
        );
    }

    #[test]
    fn the_bar_is_not_a_workspace_window() {
        assert!(!crate::window::is_workspace_window(LABEL));
    }
}
