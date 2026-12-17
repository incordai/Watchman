// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The floating bar Watchman minimizes to. When the owner minimizes a workspace
//! window and Settings › General › "Minimize to a floating bar" is on, that
//! window calls `minibar_show` (`src/features/minibar/model/minibar.ts`): the
//! window hides (so it leaves the taskbar) and a small always-on-top bar opens
//! on the screen (`minibar.html`, `src/features/minibar/main.tsx`). A click on
//! the bar calls `minibar_restore`, which brings the hidden windows back and
//! closes the bar. The workspace window keeps running while hidden: it sends
//! the bar its status (`minibar:status`) when the bar asks (`minibar:hello`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::screen_fit::{Rect, Screen};

pub(crate) const LABEL: &str = "minibar";
/// The bar's size in logical px: the page's 322x44 pill (MiniBar.tsx) and its
/// 4px padding all round.
const WIDTH: f64 = 330.0;
const HEIGHT: f64 = 52.0;
/// Its default distance from the bottom of the screen's work area, in logical px.
const BOTTOM_GAP: f64 = 24.0;

/// The workspace windows hidden for the bar, brought back by `minibar_restore`.
static HIDDEN: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The workspace windows on their way to the bar (`minibar_show`): their focus events
/// are the minimize animation settling, not the window coming back.
static GOING: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// When a workspace window last came back from the bar (or was brought to the front).
static LAST_BACK: Mutex<Option<Instant>> = Mutex::new(None);

/// How long after a window came back a new "minimized" is not believed: macOS goes on
/// reporting a window as minimized while its restore animation runs, and the focus lost
/// to the system at that moment sent the window straight back to the bar, again and
/// again (the owner, 2026-11-05: "when I minimize it opens back again").
const BOUNCE_MS: u128 = 2000;

/// Whether `since_back` (time since a window came back, if one did) is too short to
/// believe a minimize.
fn bounced(since_back: Option<Duration>) -> bool {
    since_back.is_some_and(|d| d.as_millis() < BOUNCE_MS)
}

fn note_back() {
    if let Ok(mut last) = LAST_BACK.lock() {
        *last = Some(Instant::now());
    }
}

/// What a workspace window is sent when the owner asks to minimize it and the bar is on:
/// it goes to the bar at once (`goToBar` in `model/minibar.ts`, which knows where the
/// owner left the bar). The yellow button, Cmd-M and Window > Minimize all end here
/// (macOS: `macos::intercept_minimize`, `menu.rs`), so the window never makes the trip to
/// the Dock that an after-the-fact check could only follow.
pub(crate) const MINIMIZE_EVENT: &str = "minibar:minimize";

/// Whether "Minimize to a floating bar" is on: the page tells (`minibar_set_enabled`);
/// on by default, as the setting is.
static ENABLED: AtomicBool = AtomicBool::new(true);

/// The page says whether "Minimize to a floating bar" is on, at start and when it changes.
#[tauri::command]
pub fn minibar_set_enabled(on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
}

/// Whether a minimize request goes to the bar: only with the setting on, and only for a
/// workspace window.
fn goes_to_bar(enabled: bool, workspace_window: bool) -> bool {
    enabled && workspace_window
}

/// The owner asked to minimize window `label` (its yellow button, Cmd-M, Window >
/// Minimize). To the bar when that is on; else the window minimizes as it always did.
pub(crate) fn minimize_requested(app: &AppHandle, label: &str) {
    let workspace = crate::window::is_workspace_window(label);
    if goes_to_bar(ENABLED.load(Ordering::Relaxed), workspace)
        && app.emit_to(label, MINIMIZE_EVENT, ()).is_ok()
    {
        return;
    }
    if let Some(window) = crate::window::app_window(app, label) {
        let _ = window.minimize();
    }
}

/// `step` up to `tries` times, `gap` apart, until it answers true; whether it did.
fn until(tries: u32, gap: Duration, mut step: impl FnMut() -> bool) -> bool {
    for attempt in 0..tries {
        if step() {
            return true;
        }
        if attempt + 1 < tries {
            std::thread::sleep(gap);
        }
    }
    false
}

/// Where the bar opens (physical px): where the owner moved it before
/// (`saved`: the bar's bottom-centre point, which stays put as the bar grows
/// for its popups), when that point is on one of the `screens` there now; else
/// bottom centre of `home` (the work area of the monitor the minimized window
/// was on). Sized in the scale of the screen it opens on, and kept whole
/// inside that screen's work area.
///
/// A point left on a monitor that has since been unplugged opened the bar off
/// every screen, out of reach, before; it now opens at its default place. The
/// same rule as `screen_fit` (upstream MonoCode ba8c58ee: never restore a
/// place that is not on a screen any more).
fn bar_position(home: Option<Screen>, screens: &[Screen], saved: Option<(i32, i32)>) -> (i32, i32) {
    let size = |scale: f64| {
        (
            (WIDTH * scale).round() as i32,
            (HEIGHT * scale).round() as i32,
        )
    };
    let inside = |area: &Rect, (x, y): (i32, i32), (w, h): (i32, i32)| {
        let right = (area.x + area.width as i32 - w).max(area.x);
        let lowest = (area.y + area.height as i32 - h).max(area.y);
        (x.clamp(area.x, right), y.clamp(area.y, lowest))
    };
    if let Some((anchor_x, anchor_y)) = saved {
        let on = screens.iter().find(|s| {
            let a = s.area;
            (a.x..a.x + a.width as i32).contains(&anchor_x)
                && (a.y..=a.y + a.height as i32).contains(&anchor_y)
        });
        if let Some(screen) = on {
            let (w, h) = size(screen.scale);
            return inside(&screen.area, (anchor_x - w / 2, anchor_y - h), (w, h));
        }
    }
    let Some(home) = home.or_else(|| screens.first().copied()) else {
        return saved.unwrap_or((0, 0));
    };
    let (w, h) = size(home.scale);
    let gap = (BOTTOM_GAP * home.scale).round() as i32;
    let area = home.area;
    let x = area.x + (area.width as i32 - w) / 2;
    let y = area.y + area.height as i32 - h - gap;
    inside(&area, (x, y), (w, h))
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
    // A `Window`: one holding a browser tab is not a `WebviewWindow`, and this
    // command failed for it (`window::app_window`).
    window: tauri::Window,
    x: Option<i32>,
    y: Option<i32>,
) -> Result<(), String> {
    if !crate::window::is_workspace_window(window.label()) {
        return Err("Only a workspace window minimizes to the bar.".into());
    }
    // A window that has only just come back is not minimized again: its restore animation
    // still says so, and it would go straight back to the bar.
    let since_back = LAST_BACK
        .lock()
        .ok()
        .and_then(|last| last.map(|at| at.elapsed()));
    // (A window that is not minimized, sent here by the owner's own minimize request, is
    // believed at once.)
    if bounced(since_back) && window.is_minimized().unwrap_or(false) {
        return Ok(());
    }
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());
    // A MINIMIZED WINDOW THAT IS ONLY HIDDEN STAYS IN THE DOCK on macOS as a minimized
    // thumbnail, so the app showed twice, the bar and a minimized window (the owner,
    // 2026-11-05). Brought back first, it is hidden whole and leaves no thumbnail. Windows
    // has no such thumbnail (a hidden window leaves the taskbar), so it is hidden as it is.
    //
    // THE UNMINIMIZE IS AN ANIMATION, and hiding the window while it runs lost: the window
    // came back whole when the animation ended, its focus closed the bar, and the owner saw
    // neither (macOS 26, 2026-11-05). So the window is waited on until it is no longer
    // minimized, given a moment to finish, and hidden until it stays hidden; its focus
    // events meanwhile are not "back" (`GOING`).
    let label = window.label().to_string();
    if let Ok(mut going) = GOING.lock() {
        going.push(label.clone());
    }
    #[cfg(target_os = "macos")]
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
        let w = window.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            until(75, Duration::from_millis(20), || {
                !w.is_minimized().unwrap_or(false)
            });
            std::thread::sleep(Duration::from_millis(300));
        })
        .await;
    }
    let w = window.clone();
    let hidden_now = tauri::async_runtime::spawn_blocking(move || {
        until(8, Duration::from_millis(150), || {
            w.hide().is_ok() && !w.is_visible().unwrap_or(false)
        })
    })
    .await
    .unwrap_or(false);
    if let Ok(mut hidden) = HIDDEN.lock() {
        if hidden_now && !hidden.contains(&label) {
            hidden.push(label.clone());
        }
    }
    if let Ok(mut going) = GOING.lock() {
        going.retain(|l| l != &label);
    }
    if !hidden_now {
        return Err("The window would not hide, so it stays and the bar is not shown.".into());
    }

    if let Some(bar) = app.get_webview_window(LABEL) {
        return bar.show().map_err(|e| e.to_string());
    }
    let home = monitor.as_ref().map(|m| {
        let area = m.work_area();
        Screen {
            area: Rect {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width,
                height: area.size.height,
            },
            scale: m.scale_factor(),
        }
    });
    let (screens, _) = crate::screen_fit::screens(&window);
    let position = bar_position(home, &screens, x.zip(y));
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

/// Whether the bar must close now that `back` is in front again: `hidden` loses it, and the
/// bar goes once no window is hidden for it. A bar with nothing hidden for it (a window
/// brought back some other way, or a record lost) closes at the next window in front.
/// The bar shows only while a workspace window is really hidden for it.
fn bar_closes_when_back(hidden: &mut Vec<String>, back: &str) -> bool {
    hidden.retain(|label| label != back);
    hidden.is_empty()
}

/// A workspace window is in front again, however it came back: the Dock, a notification, a
/// reminder, the app reopened, the bar's own button. macOS sends no resize or other
/// event on the bar's side, so the bar was left open over a visible window (2026-11-05);
/// only the bar's own click closed it. Called from `lib.rs` for every window that gains
/// focus, the same on every OS.
pub(crate) fn window_is_back(app: &AppHandle, label: &str) {
    if !crate::window::is_workspace_window(label) {
        return;
    }
    if GOING
        .lock()
        .map(|going| going.iter().any(|l| l == label))
        .unwrap_or(false)
    {
        return;
    }
    note_back();
    let close = HIDDEN
        .lock()
        .map(|mut hidden| bar_closes_when_back(&mut hidden, label))
        .unwrap_or(false);
    if close {
        if let Some(bar) = app.get_webview_window(LABEL) {
            let _ = bar.destroy();
        }
    }
}

/// Whether windows are hidden for the bar now. Called by `lib.rs` for the Dock's click
/// while the bar is up, which only macOS has, so only macOS builds it.
#[cfg(target_os = "macos")]
pub(crate) fn has_hidden() -> bool {
    HIDDEN
        .lock()
        .map(|hidden| !hidden.is_empty())
        .unwrap_or(false)
}

/// Brings back the windows hidden for the bar (the main window when none are
/// recorded) and closes the bar. Called by the bar's click, and by the Dock's
/// reopen while the bar is up (the bar is a visible window, so the Dock's click
/// found one and did nothing).
#[tauri::command]
pub async fn minibar_restore(app: AppHandle) -> Result<(), String> {
    restore_hidden(&app);
    Ok(())
}

/// The work of [`minibar_restore`].
pub(crate) fn restore_hidden(app: &AppHandle) {
    let app = app.clone();
    // Normal behavior: whenever the full Watchman app opens, hide the floating Air Menu
    // so standby gesture wake immediately resumes cleanly on the main window.
    crate::spatial_hud::close_if_open(&app);
    note_back();
    let mut labels = HIDDEN
        .lock()
        .map(|mut h| std::mem::take(&mut *h))
        .unwrap_or_default();
    if labels.is_empty() {
        labels.push(crate::window::MAIN_LABEL.to_string());
    }
    for label in &labels {
        if let Some(window) = crate::window::app_window(&app, label) {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
    if let Some(bar) = app.get_webview_window(LABEL) {
        let _ = bar.destroy();
    }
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

    fn screen(x: i32, y: i32, width: u32, height: u32, scale: f64) -> Screen {
        Screen {
            area: Rect {
                x,
                y,
                width,
                height,
            },
            scale,
        }
    }

    /// The bar shows only while a workspace window is really hidden for it: it closes when
    /// the last hidden window is back, however that window came back, and stays while
    /// another is still hidden or a different window is the one in front.
    /// FAILS if the bar stays after the last hidden window returns, closes while another
    /// is still hidden, or ignores a stray bar with nothing hidden.
    #[test]
    fn the_bar_closes_when_the_last_hidden_window_is_back() {
        let mut hidden = vec!["main".to_string()];
        assert!(
            bar_closes_when_back(&mut hidden, "main"),
            "the only hidden window is back"
        );
        assert!(hidden.is_empty());

        let mut two = vec!["main".to_string(), "w2".to_string()];
        assert!(
            !bar_closes_when_back(&mut two, "main"),
            "another is still hidden"
        );
        assert_eq!(two, ["w2"]);
        assert!(bar_closes_when_back(&mut two, "w2"));

        let mut other_in_front = vec!["main".to_string()];
        assert!(
            !bar_closes_when_back(&mut other_in_front, "w3"),
            "a window that was never hidden coming to the front leaves it"
        );
        assert_eq!(other_in_front, ["main"]);

        let mut stray: Vec<String> = Vec::new();
        assert!(
            bar_closes_when_back(&mut stray, "main"),
            "a bar with nothing hidden for it goes"
        );
    }

    /// A minimize request goes to the bar only when the setting is on and the window is a
    /// workspace window; otherwise the window minimizes as it always did.
    /// FAILS if the bar is used with the setting off, or for a window that is no workspace.
    #[test]
    fn a_minimize_request_goes_to_the_bar_only_when_it_is_on_for_a_workspace_window() {
        assert!(goes_to_bar(true, true));
        assert!(!goes_to_bar(false, true), "setting off: normal minimize");
        assert!(!goes_to_bar(true, false), "not a workspace window");
        assert!(!goes_to_bar(false, false));
    }

    /// A window that has only just come back is not sent to the bar again: macOS still says
    /// "minimized" while the restore animation runs, which bounced the window back to the
    /// bar as it opened. After the quiet time a minimize is believed again.
    /// FAILS if a minimize right after a restore is believed, or one long after is not.
    #[test]
    fn a_minimize_right_after_a_restore_is_not_believed() {
        assert!(bounced(Some(Duration::from_millis(200))));
        assert!(bounced(Some(Duration::from_millis(1999))));
        assert!(!bounced(Some(Duration::from_millis(2000))));
        assert!(!bounced(Some(Duration::from_secs(30))));
        assert!(!bounced(None), "no restore yet: believed");
    }

    /// A window is waited on, then hidden until it stays hidden: `until` stops at the first
    /// try that answers true, tries no more than asked, and reports a miss.
    /// FAILS if it gives up before its tries are spent, runs past the first success, or
    /// reports a miss as a success.
    #[test]
    fn until_tries_again_and_stops_at_the_first_success() {
        let gap = Duration::from_millis(1);
        let mut calls = 0;
        assert!(until(5, gap, || {
            calls += 1;
            calls == 3
        }));
        assert_eq!(calls, 3, "stops at the first success");
        let mut misses = 0;
        assert!(!until(4, gap, || {
            misses += 1;
            false
        }));
        assert_eq!(misses, 4, "spends exactly its tries");
    }

    #[test]
    fn opens_bottom_centre_of_the_work_area() {
        // A 1920x1040 work area (taskbar below) at 100% scale.
        let laptop = screen(0, 0, 1920, 1040, 1.0);
        assert_eq!(bar_position(Some(laptop), &[laptop], None), (795, 964));
        // At 150% the bar and its gap scale with the screen.
        let hidpi = screen(0, 0, 2880, 1560, 1.5);
        assert_eq!(bar_position(Some(hidpi), &[hidpi], None), (1192, 1446));
        // A second monitor to the right, where the window was minimized.
        let second = screen(1920, 0, 1920, 1040, 1.0);
        assert_eq!(
            bar_position(Some(second), &[laptop, second], None),
            (2715, 964)
        );
    }

    #[test]
    fn reopens_where_the_owner_left_it() {
        // The saved point is the bar's bottom centre.
        let laptop = screen(0, 0, 1920, 1040, 1.0);
        assert_eq!(
            bar_position(Some(laptop), &[laptop], Some((400, 900))),
            (235, 848)
        );
        let hidpi = screen(0, 0, 2880, 1560, 1.5);
        assert_eq!(
            bar_position(Some(hidpi), &[hidpi], Some((600, 1350))),
            (353, 1272)
        );
    }

    #[test]
    fn reopens_on_the_other_monitor_in_that_monitors_scale() {
        // Left on a 150% monitor right of a 100% laptop; the window is
        // minimized from the laptop. The bar goes back to the other monitor,
        // sized 495x78 for its scale, not 330x52 for the laptop's.
        let laptop = screen(0, 0, 1920, 1040, 1.0);
        let wide = screen(1920, 0, 3840, 2100, 1.5);
        assert_eq!(
            bar_position(Some(laptop), &[laptop, wide], Some((3000, 2000))),
            (2753, 1922)
        );
    }

    #[test]
    fn a_place_on_a_monitor_that_is_gone_opens_at_the_default() {
        // Left on a monitor right of the laptop, now unplugged: bottom centre
        // of the laptop, not off every screen.
        let laptop = screen(0, 0, 1920, 1040, 1.0);
        assert_eq!(
            bar_position(Some(laptop), &[laptop], Some((2715, 1016))),
            (795, 964)
        );
        // Or above / left of it (negative coordinates).
        assert_eq!(
            bar_position(Some(laptop), &[laptop], Some((-800, -200))),
            (795, 964)
        );
        // No monitor known for the window: the first screen there.
        assert_eq!(bar_position(None, &[laptop], Some((9000, 500))), (795, 964));
    }

    #[test]
    fn a_place_at_a_screen_edge_keeps_the_whole_bar_on_it() {
        // Its bottom centre on the left edge: the bar would hang half off.
        let laptop = screen(0, 0, 1920, 1040, 1.0);
        assert_eq!(
            bar_position(Some(laptop), &[laptop], Some((0, 1040))),
            (0, 988)
        );
        // Near the top: not above the work area.
        assert_eq!(
            bar_position(Some(laptop), &[laptop], Some((1900, 10))),
            (1590, 0)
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
