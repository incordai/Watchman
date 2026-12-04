// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Keeps a restored window on a screen that is there now.
//!
//! tauri-plugin-window-state (`lib.rs`) brings a workspace window, the games
//! window or the browser window back where it was last left, in physical px. That place can be gone:
//! the second monitor it sat on was unplugged, or a laptop left its dock. The
//! plugin skips the saved place only when no corner of the window lands on any
//! monitor, so a window can still come back with its title strip off every
//! screen (nothing left to drag it by) or bigger than the one screen left
//! (saved on a 4K monitor, back on a 1080p one).
//!
//! `keep_on_screen` runs after that restore (`lib.rs` at `RunEvent::Ready`,
//! `window::open_session_window`, `game_window::open_game_window`,
//! `browser.rs`) and, only
//! when the window cannot be reached or does not fit, moves it onto the screen
//! that holds most of it, or the primary screen when none does, and shrinks it
//! to that screen's work area. A window the owner left half off a screen on
//! purpose, its title strip still in reach, is left where it is.
//!
//! Upstream MonoCode's native app (ba8c58ee, 913f4edc) solved the same thing
//! by never restoring a position at all: it keeps the size and the
//! maximized / full-screen mode and centres the window each launch. Watchman
//! keeps the place where it is still on a screen and fixes only the rest.

// A `Window`, not a `WebviewWindow`: a workspace window holding a browser tab
// is no longer a `WebviewWindow` (`window::app_window`).
use tauri::{PhysicalPosition, PhysicalSize, Window};

/// A rectangle in physical px, in the desktop's coordinates (a monitor left of
/// or above the primary one has negative x or y).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    fn right(&self) -> i64 {
        self.x as i64 + self.width as i64
    }

    fn bottom(&self) -> i64 {
        self.y as i64 + self.height as i64
    }

    /// The part of `self` inside `other`, as (width, height); zero when apart.
    fn overlap(&self, other: &Rect) -> (i64, i64) {
        let w = self.right().min(other.right()) - (self.x as i64).max(other.x as i64);
        let h = self.bottom().min(other.bottom()) - (self.y as i64).max(other.y as i64);
        (w.max(0), h.max(0))
    }
}

/// A monitor as a window sees it: its work area (the screen less the taskbar,
/// dock or panels; physical px) and its scale (1.0 at 100%, 1.5 at 150%).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Screen {
    pub area: Rect,
    pub scale: f64,
}

/// The strip along a window's top that it is dragged by, in logical px: the
/// height of Watchman's own title bar.
const GRAB_HEIGHT: f64 = 32.0;
/// How much of that strip must be on one screen for the owner to grab it.
const GRAB_WIDTH: f64 = 120.0;

/// Where `window` (its outer bounds, physical px) should go so it can be
/// reached and fits, or `None` when it is fine where it is. `screens` are the
/// monitors there now; `primary` the index of the primary one; `min` the
/// window's minimum size in logical px, turned into each screen's own px.
pub(crate) fn fit_window(
    window: Rect,
    screens: &[Screen],
    primary: usize,
    min: (f64, f64),
) -> Option<Rect> {
    if screens.is_empty() || window.width == 0 || window.height == 0 {
        return None;
    }
    let reachable = |s: &Screen| {
        let band = Rect {
            height: ((GRAB_HEIGHT * s.scale).round() as u32).min(window.height),
            ..window
        };
        let (w, h) = band.overlap(&s.area);
        let need_w = ((GRAB_WIDTH * s.scale).round() as i64).min(window.width as i64);
        w >= need_w && h * 2 >= band.height as i64
    };
    let covered = |s: &Screen| {
        let (w, h) = window.overlap(&s.area);
        w * h
    };
    // The screen holding most of the window, ties to the earlier one.
    let most = (0..screens.len())
        .filter(|&i| covered(&screens[i]) > 0)
        .max_by_key(|&i| (covered(&screens[i]), std::cmp::Reverse(i)));
    let in_reach = screens.iter().any(reachable);
    let home = most.unwrap_or_else(|| primary.min(screens.len() - 1));
    let screen = screens[home];
    let area = screen.area;
    let min_w = ((min.0 * screen.scale).round() as u32).min(area.width);
    let min_h = ((min.1 * screen.scale).round() as u32).min(area.height);
    let width = window.width.clamp(min_w, area.width.max(min_w));
    let height = window.height.clamp(min_h, area.height.max(min_h));
    let fits = width == window.width && height == window.height;
    if in_reach && fits {
        return None;
    }
    let (x, y) = if in_reach {
        // Shrunk to the screen: kept as close to where it was as fits.
        (window.x as i64, window.y as i64)
    } else {
        // Out of reach: centred on its new screen.
        (
            area.x as i64 + (area.width as i64 - width as i64) / 2,
            area.y as i64 + (area.height as i64 - height as i64) / 2,
        )
    };
    let x = x.clamp(area.x as i64, area.right() - width as i64);
    let y = y.clamp(area.y as i64, area.bottom() - height as i64);
    Some(Rect {
        x: x as i32,
        y: y as i32,
        width,
        height,
    })
}

/// The monitors there now as `Screen`s, and the index of the primary one (0
/// when the system names none).
pub(crate) fn screens(window: &Window) -> (Vec<Screen>, usize) {
    let monitors = window.available_monitors().unwrap_or_default();
    let primary = window.primary_monitor().ok().flatten();
    let index = primary
        .and_then(|p| {
            monitors
                .iter()
                .position(|m| m.position() == p.position() && m.size() == p.size())
        })
        .unwrap_or(0);
    let screens = monitors
        .iter()
        .map(|m| {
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
        })
        .collect();
    (screens, index)
}

/// Moves `window` onto a screen that is there now and shrinks it to fit, when
/// it came back out of reach or too big (`fit_window`). A maximized,
/// full-screen or minimized window is left to the system. `min` is the
/// window's minimum size in logical px.
pub(crate) fn keep_on_screen(window: &Window, min: (f64, f64)) {
    let left_alone = window.is_maximized().unwrap_or(true)
        || window.is_fullscreen().unwrap_or(true)
        || window.is_minimized().unwrap_or(true);
    if left_alone {
        return;
    }
    let (Ok(pos), Ok(outer), Ok(inner)) = (
        window.outer_position(),
        window.outer_size(),
        window.inner_size(),
    ) else {
        return;
    };
    let (screens, primary) = screens(window);
    let now = Rect {
        x: pos.x,
        y: pos.y,
        width: outer.width,
        height: outer.height,
    };
    let Some(next) = fit_window(now, &screens, primary, min) else {
        return;
    };
    crate::app_log::line(
        "window.fit",
        &format!(
            "{} {}x{}@{},{} -> {}x{}@{},{}",
            window.label(),
            now.width,
            now.height,
            now.x,
            now.y,
            next.width,
            next.height,
            next.x,
            next.y
        ),
    );
    if (next.width, next.height) != (now.width, now.height) {
        // set_size takes the inner size: keep the frame's own share.
        let frame_w = outer.width.saturating_sub(inner.width);
        let frame_h = outer.height.saturating_sub(inner.height);
        let _ = window.set_size(PhysicalSize::new(
            next.width.saturating_sub(frame_w).max(1),
            next.height.saturating_sub(frame_h).max(1),
        ));
    }
    let _ = window.set_position(PhysicalPosition::new(next.x, next.y));
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: (f64, f64) = (800.0, 520.0);

    fn rect(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    /// A 1920x1080 primary at 100% with a 40px taskbar below it.
    fn laptop() -> Screen {
        Screen {
            area: rect(0, 0, 1920, 1040),
            scale: 1.0,
        }
    }

    #[test]
    fn a_window_on_a_screen_stays_where_it_is() {
        let second = Screen {
            area: rect(1920, 0, 2560, 1400),
            scale: 1.0,
        };
        let screens = [laptop(), second];
        assert_eq!(fit_window(rect(100, 80, 1280, 800), &screens, 0, MIN), None);
        // On the second monitor too.
        assert_eq!(
            fit_window(rect(2200, 100, 1280, 800), &screens, 0, MIN),
            None
        );
        // Straddling both, its title strip on the first.
        assert_eq!(
            fit_window(rect(1500, 100, 1280, 800), &screens, 0, MIN),
            None
        );
    }

    #[test]
    fn a_window_saved_on_a_monitor_that_is_gone_comes_to_one_that_is_there() {
        // Left on a monitor right of the laptop, which is now unplugged.
        assert_eq!(
            fit_window(rect(2200, 100, 1280, 800), &[laptop()], 0, MIN),
            Some(rect(320, 120, 1280, 800))
        );
        // A monitor that was above or left of the primary (negative coordinates).
        assert_eq!(
            fit_window(rect(-1800, -900, 1280, 800), &[laptop()], 0, MIN),
            Some(rect(320, 120, 1280, 800))
        );
        // With two screens left, the primary takes it.
        let left = Screen {
            area: rect(-1280, 0, 1280, 984),
            scale: 1.0,
        };
        assert_eq!(
            fit_window(rect(5000, 100, 1000, 700), &[left, laptop()], 1, MIN),
            Some(rect(460, 170, 1000, 700))
        );
    }

    #[test]
    fn a_window_with_its_title_strip_off_every_screen_is_brought_back() {
        // Above the top edge: only its bottom shows, nothing to drag it by.
        assert_eq!(
            fit_window(rect(200, -760, 1280, 800), &[laptop()], 0, MIN),
            Some(rect(320, 120, 1280, 800))
        );
        // Only a 60px sliver at the right edge, less than a grab.
        assert_eq!(
            fit_window(rect(1860, 100, 1280, 800), &[laptop()], 0, MIN),
            Some(rect(320, 120, 1280, 800))
        );
    }

    #[test]
    fn a_window_left_half_off_a_screen_on_purpose_is_not_moved() {
        // Its title strip is on the screen, 400px of it.
        assert_eq!(
            fit_window(rect(1520, 300, 1280, 800), &[laptop()], 0, MIN),
            None
        );
        // Hanging below the taskbar.
        assert_eq!(
            fit_window(rect(100, 700, 1280, 800), &[laptop()], 0, MIN),
            None
        );
    }

    #[test]
    fn a_window_bigger_than_the_screen_left_is_shrunk_to_it() {
        // Saved 3200x1900 on a 4K monitor; back on the 1080p laptop alone.
        assert_eq!(
            fit_window(rect(0, 0, 3200, 1900), &[laptop()], 0, MIN),
            Some(rect(0, 0, 1920, 1040))
        );
        // Shrunk where it is, kept on the screen.
        assert_eq!(
            fit_window(rect(300, 200, 1920, 1200), &[laptop()], 0, MIN),
            Some(rect(0, 0, 1920, 1040))
        );
    }

    #[test]
    fn sizes_and_reach_follow_each_monitors_scale() {
        // The only screen left is a 2880x1800 panel at 200% (1440x900 logical),
        // with a dock: its work area is 2880x1700.
        let retina = Screen {
            area: rect(0, 50, 2880, 1700),
            scale: 2.0,
        };
        // A window saved at 1280x800 physical on a 100% monitor that is gone
        // is 640x400 logical here: grown to the 800x520 minimum, in this
        // screen's px, and centred.
        assert_eq!(
            fit_window(rect(3000, 0, 1280, 800), &[retina], 0, MIN),
            Some(rect(640, 380, 1600, 1040))
        );
        // At 200% a grab needs 240px of a 64px title strip: 200px is not enough.
        assert_eq!(
            fit_window(rect(2680, 400, 1600, 1040), &[retina], 0, MIN),
            Some(rect(640, 380, 1600, 1040))
        );
        // At 100% the same 200px is.
        let flat = Screen {
            area: rect(0, 0, 2880, 1700),
            scale: 1.0,
        };
        assert_eq!(
            fit_window(rect(2680, 400, 1600, 1040), &[flat], 0, MIN),
            None
        );
        // A 150% screen beside a 100% one: the window on it gets its minimum in
        // its own px (1200x780).
        let wide = Screen {
            area: rect(1920, 0, 3840, 2100),
            scale: 1.5,
        };
        assert_eq!(
            fit_window(rect(2000, 100, 900, 600), &[laptop(), wide], 0, MIN),
            Some(rect(2000, 100, 1200, 780))
        );
    }

    #[test]
    fn a_screen_smaller_than_the_minimum_takes_the_whole_work_area() {
        let tiny = Screen {
            area: rect(0, 0, 1024, 600),
            scale: 1.25,
        };
        assert_eq!(
            fit_window(rect(5000, 0, 1280, 800), &[tiny], 0, MIN),
            Some(rect(0, 0, 1024, 600))
        );
    }

    #[test]
    fn no_screens_or_an_empty_window_change_nothing() {
        assert_eq!(fit_window(rect(5000, 0, 1280, 800), &[], 0, MIN), None);
        assert_eq!(fit_window(rect(5000, 0, 0, 800), &[laptop()], 0, MIN), None);
        // A primary index past the list falls back to the last screen.
        assert_eq!(
            fit_window(rect(5000, 0, 1280, 800), &[laptop()], 7, MIN),
            Some(rect(320, 120, 1280, 800))
        );
    }
}
