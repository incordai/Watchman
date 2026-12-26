//! Cross-platform native screen & open-window enumeration and live capture via `xcap`.
//! Direct 1:1 counterpart to `src-tauri/src/integrations/live_screen.rs` + `liveScreenSources.ts`,
//! working natively on Windows (DXGI/GDI), macOS (CoreGraphics/ScreenCaptureKit), and Linux.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

use super::LiveFrameRgba;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LiveScreenSource {
    /// Stable source ID: `"display:1"`, `"display:2"`, or `"window:<OSWindowID>"`.
    pub id: String,
    /// `"display"` or `"window"`.
    pub kind: String,
    /// Owning app name (e.g. `"Google Chrome"`) or `"Entire Screen"`.
    pub app: String,
    /// Window title or display resolution label.
    pub title: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub on_screen: bool,
    #[serde(skip)]
    pub thumbnail: Option<LiveFrameRgba>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScreenTarget {
    Display(u32),
    Window(u32),
}

pub fn parse_screen_source_id(raw: &str) -> Result<ScreenTarget, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(ScreenTarget::Display(1));
    }
    if let Some(rest) = trimmed.strip_prefix("display:") {
        let idx: u32 = rest
            .parse()
            .map_err(|_| format!("Invalid display id: {trimmed}"))?;
        if (1..=16).contains(&idx) {
            return Ok(ScreenTarget::Display(idx));
        }
        return Err(format!("Display id out of range: {trimmed}"));
    }
    if let Some(rest) = trimmed.strip_prefix("window:") {
        let wid: u32 = rest
            .parse()
            .map_err(|_| format!("Invalid window id: {trimmed}"))?;
        if wid > 0 {
            return Ok(ScreenTarget::Window(wid));
        }
        return Err(format!("Window id must be non-zero: {trimmed}"));
    }
    Err(format!("Unsupported screen source id: {trimmed}"))
}

pub fn is_excluded_live_app(app: &str, pid: u32, self_pid: u32) -> bool {
    if pid != 0 && pid == self_pid {
        return true;
    }
    let norm = app.trim().to_ascii_lowercase();
    if norm.is_empty() {
        return true;
    }
    matches!(
        norm.as_str(),
        "watchman"
            | "watchman.exe"
            | "watchman-desktop"
            | "watchman-desktop.exe"
            | "incu"
            | "program manager"
            | "windows input experience"
            | "textinputhost"
            | "notification center"
            | "control center"
            | "window server"
            | "windowserver"
            | "dock"
            | "spotlight"
            | "systemuiserver"
            | "wallpaper"
            | "loginwindow"
            | "screencapture"
    )
}

pub fn format_live_screen_source_label(src: &LiveScreenSource) -> String {
    if src.kind == "display" {
        if src.title.is_empty() {
            src.app.clone()
        } else {
            format!("{} ({})", src.app, src.title)
        }
    } else if src.title.is_empty() || src.title.eq_ignore_ascii_case(&src.app) {
        src.app.clone()
    } else {
        let short_t: String = src.title.chars().take(36).collect();
        format!("{} — {}", src.app, short_t)
    }
}

/// Enumerates all native monitors + visible user application windows using `xcap`.
pub fn list_live_screen_sources(include_thumbnails: bool) -> Vec<LiveScreenSource> {
    let mut sources = Vec::new();
    let self_pid = std::process::id();

    if let Ok(monitors) = xcap::Monitor::all() {
        let multi = monitors.len() > 1;
        for (idx, mon) in monitors.into_iter().enumerate() {
            let num = (idx + 1) as u32;
            let w = mon.width().unwrap_or(0);
            let h = mon.height().unwrap_or(0);
            let x = mon.x().unwrap_or(0);
            let y = mon.y().unwrap_or(0);
            let thumb = if include_thumbnails {
                mon.capture_image()
                    .ok()
                    .map(|img| LiveFrameRgba::from_rgba_image(img, 320))
            } else {
                None
            };
            sources.push(LiveScreenSource {
                id: format!("display:{num}"),
                kind: "display".into(),
                app: if multi {
                    format!("Display {num}")
                } else {
                    "Entire Screen".into()
                },
                title: if w > 0 && h > 0 {
                    format!("{w}×{h}")
                } else {
                    "Full Display".into()
                },
                x,
                y,
                width: w,
                height: h,
                on_screen: true,
                thumbnail: thumb,
            });
        }
    }

    if let Ok(windows) = xcap::Window::all() {
        let mut win_count = 0usize;
        for win in windows {
            if win_count >= 14 {
                break;
            }
            if win.is_minimized().unwrap_or(false) {
                continue;
            }
            let pid = win.pid().unwrap_or(0);
            let app = win.app_name().unwrap_or_default().trim().to_string();
            let title = win.title().unwrap_or_default().trim().to_string();
            if is_excluded_live_app(&app, pid, self_pid) || title.is_empty() {
                continue;
            }
            let w = win.width().unwrap_or(0);
            let h = win.height().unwrap_or(0);
            if w < 180 || h < 120 {
                continue;
            }
            let wid = win.id().unwrap_or(0);
            if wid == 0 {
                continue;
            }
            let thumb = if include_thumbnails && win_count < 8 {
                win.capture_image()
                    .ok()
                    .map(|img| LiveFrameRgba::from_rgba_image(img, 280))
            } else {
                None
            };
            sources.push(LiveScreenSource {
                id: format!("window:{wid}"),
                kind: "window".into(),
                app: if app.is_empty() { "Window".into() } else { app },
                title,
                x: win.x().unwrap_or(0),
                y: win.y().unwrap_or(0),
                width: w,
                height: h,
                on_screen: true,
                thumbnail: thumb,
            });
            win_count += 1;
        }
    }

    sources
}

/// Captures a single native RGBA frame of a monitor (`"display:1"`) or open window (`"window:<id>"`).
pub fn capture_live_screen_rgba(source_id: &str, max_edge: u32) -> Result<LiveFrameRgba, String> {
    let target = parse_screen_source_id(source_id)?;
    match target {
        ScreenTarget::Display(idx) => {
            let monitors = xcap::Monitor::all()
                .map_err(|e| format!("Failed to enumerate displays: {e}"))?;
            let mon = monitors
                .get((idx as usize).saturating_sub(1))
                .or_else(|| monitors.first())
                .ok_or_else(|| "No active display found.".to_string())?;
            let img = mon
                .capture_image()
                .map_err(|e| format!("Display capture failed: {e}"))?;
            Ok(LiveFrameRgba::from_rgba_image(img, max_edge))
        }
        ScreenTarget::Window(wid) => {
            let windows = xcap::Window::all()
                .map_err(|e| format!("Failed to enumerate windows: {e}"))?;
            let win = windows
                .into_iter()
                .find(|w| w.id().unwrap_or(0) == wid)
                .ok_or_else(|| format!("Window {wid} is no longer open."))?;
            let img = win
                .capture_image()
                .map_err(|e| format!("Window capture failed: {e}"))?;
            Ok(LiveFrameRgba::from_rgba_image(img, max_edge))
        }
    }
}
