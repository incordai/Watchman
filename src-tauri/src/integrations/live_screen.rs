// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Native screen & open-window enumeration and frame capture for Watchman Live.
//!
//! Runs directly inside Watchman's own process (which already holds the OS Screen
//! Recording permission) so Live Screen Share NEVER spawns `incu`, NEVER creates a
//! duplicate Watchman icon in the macOS Dock, excludes Watchman's own windows and
//! system widgets, and renders live thumbnail previews matching `hang.live` /
//! browser `getDisplayMedia` pickers.

use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LiveScreenSource {
    /// Stable source id: `"display:1"`, `"display:2"`, or `"window:<OSWindowID>"`.
    pub id: String,
    /// `"display"` or `"window"`.
    pub kind: String,
    /// Owning app name (e.g. `"Google Chrome"`, `"Calendar"`) or `"Entire Screen"`.
    pub app: String,
    /// Window title or display resolution label.
    pub title: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    /// Whether the window is currently visible on the active desktop/space.
    pub on_screen: bool,
    /// Optional `data:image/jpeg;base64,...` live preview thumbnail for the picker.
    pub thumbnail_data_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowGeometryResult {
    pub ok: bool,
    pub detail: String,
    pub app: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Computes pixel `(x, y, width, height)` for standard spatial window tiling presets.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
pub(crate) fn compute_tile_rect(
    action: &str,
    screen_w: u32,
    screen_h: u32,
    menu_bar_h: i32,
) -> Option<(i32, i32, u32, u32)> {
    let sw = screen_w.max(640);
    let sh = screen_h.max(480);
    let top = menu_bar_h.max(0);
    let usable_h = sh.saturating_sub(top as u32).max(320);
    let half_w = sw / 2;
    let half_h = usable_h / 2;
    match action.trim().to_ascii_lowercase().as_str() {
        "tile_left" | "left" | "left_half" => Some((0, top, half_w, usable_h)),
        "tile_right" | "right" | "right_half" => Some((half_w as i32, top, sw - half_w, usable_h)),
        "tile_top" | "top" | "top_half" => Some((0, top, sw, half_h)),
        "tile_bottom" | "bottom" | "bottom_half" => {
            Some((0, top + half_h as i32, sw, usable_h - half_h))
        }
        "tile_top_left" | "top_left" => Some((0, top, half_w, half_h)),
        "tile_top_right" | "top_right" => Some((half_w as i32, top, sw - half_w, half_h)),
        "tile_bottom_left" | "bottom_left" => {
            Some((0, top + half_h as i32, half_w, usable_h - half_h))
        }
        "tile_bottom_right" | "bottom_right" => Some((
            half_w as i32,
            top + half_h as i32,
            sw - half_w,
            usable_h - half_h,
        )),
        "maximize" | "full" | "fullscreen" => Some((0, top, sw, usable_h)),
        "center" => {
            let cw = ((sw as f64) * 0.72).round() as u32;
            let ch = ((usable_h as f64) * 0.78).round() as u32;
            let cx = ((sw.saturating_sub(cw)) / 2) as i32;
            let cy = top + ((usable_h.saturating_sub(ch)) / 2) as i32;
            Some((cx, cy, cw, ch))
        }
        _ => None,
    }
}

/// Validates an OS app name passed to window-geometry actions (rejects control chars / injection).
pub(crate) fn sanitize_window_app_name(raw: &str) -> Result<String, String> {
    let cleaned = raw.trim();
    if cleaned.is_empty() || cleaned.len() > 80 {
        return Err("App name must be 1..80 characters.".to_string());
    }
    if cleaned
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '\'' | '`' | '$' | ';' | '\\'))
    {
        return Err(format!("Unsupported characters in app name: {cleaned}"));
    }
    Ok(cleaned.to_string())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LiveScreenFrame {
    pub data: String,
    pub mime_type: String,
    pub source_id: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ScreenTarget {
    Display(u32),
    Window(u32),
}

/// Parses and validates a Live screen source id (`""` / `"display:<1..=16>"` / `"window:<id>"`).
pub(crate) fn parse_source_id(raw: &str) -> Result<ScreenTarget, String> {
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

/// Filters out Watchman itself, its `incu` helper, and macOS desktop widgets/system chrome
/// so the picker only shows real shareable user applications (Chrome, Calendar, Notes, etc.).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn is_excluded_live_app(app: &str, pid: u32, self_pid: u32) -> bool {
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
            | "incu"
            | "notification center"
            | "notification centre"
            | "control center"
            | "control centre"
            | "window server"
            | "windowserver"
            | "dock"
            | "spotlight"
            | "systemuiserver"
            | "wallpaper"
            | "universal control"
            | "loginwindow"
            | "screencapture"
            | "screenrecordingui"
            | "textinputmenuagent"
            | "coreservicesuiauthentication"
            | "usernotificationcenter"
    )
}

#[cfg(target_os = "macos")]
mod platform {
    use std::collections::HashSet;
    use std::ffi::{c_char, c_void};
    use std::fs;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicU64, Ordering};

    use base64::Engine as _;

    use super::{is_excluded_live_app, LiveScreenFrame, LiveScreenSource, ScreenTarget};

    type CFTypeRef = *const c_void;
    type CFIndex = isize;
    type CFTypeId = usize;
    type Boolean = u8;

    const UTF8: u32 = 0x0800_0100;
    const CF_NUMBER_SINT64: CFIndex = 4;
    const CF_NUMBER_FLOAT64: CFIndex = 6;
    /// `kCGWindowListOptionAll (0) | kCGWindowListExcludeDesktopElements (16)`.
    const CG_ALL_WITHOUT_DESKTOP: u32 = 16;

    static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGGetActiveDisplayList(
            max_displays: u32,
            active_displays: *mut u32,
            display_count: *mut u32,
        ) -> i32;
        fn CGMainDisplayID() -> u32;
        fn CGDisplayPixelsWide(display: u32) -> usize;
        fn CGDisplayPixelsHigh(display: u32) -> usize;
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> CFTypeRef;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: CFTypeRef);
        fn CFGetTypeID(cf: CFTypeRef) -> CFTypeId;
        fn CFArrayGetTypeID() -> CFTypeId;
        fn CFArrayGetCount(array: CFTypeRef) -> CFIndex;
        fn CFArrayGetValueAtIndex(array: CFTypeRef, idx: CFIndex) -> CFTypeRef;
        fn CFDictionaryGetTypeID() -> CFTypeId;
        fn CFDictionaryGetValue(dict: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
        fn CFStringGetTypeID() -> CFTypeId;
        fn CFStringCreateWithBytes(
            alloc: CFTypeRef,
            bytes: *const u8,
            len: CFIndex,
            encoding: u32,
            external: Boolean,
        ) -> CFTypeRef;
        fn CFStringGetLength(string: CFTypeRef) -> CFIndex;
        fn CFStringGetMaximumSizeForEncoding(len: CFIndex, encoding: u32) -> CFIndex;
        fn CFStringGetCString(
            string: CFTypeRef,
            buffer: *mut c_char,
            size: CFIndex,
            encoding: u32,
        ) -> Boolean;
        fn CFNumberGetTypeID() -> CFTypeId;
        fn CFNumberGetValue(number: CFTypeRef, kind: CFIndex, out: *mut c_void) -> Boolean;
        fn CFBooleanGetTypeID() -> CFTypeId;
        fn CFBooleanGetValue(boolean: CFTypeRef) -> Boolean;
    }

    struct OwnedCf(CFTypeRef);

    impl OwnedCf {
        fn take(raw: CFTypeRef) -> Option<Self> {
            (!raw.is_null()).then_some(Self(raw))
        }
    }

    impl Drop for OwnedCf {
        fn drop(&mut self) {
            unsafe { CFRelease(self.0) };
        }
    }

    struct TempFileGuard(PathBuf);

    impl Drop for TempFileGuard {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }

    fn cf_string(text: &str) -> Option<OwnedCf> {
        OwnedCf::take(unsafe {
            CFStringCreateWithBytes(
                std::ptr::null(),
                text.as_ptr(),
                text.len() as CFIndex,
                UTF8,
                0,
            )
        })
    }

    fn dict_string(dict: CFTypeRef, key: &str) -> Option<String> {
        let cf_key = cf_string(key)?;
        unsafe {
            let val = CFDictionaryGetValue(dict, cf_key.0);
            if val.is_null() || CFGetTypeID(val) != CFStringGetTypeID() {
                return None;
            }
            let max_len = CFStringGetMaximumSizeForEncoding(CFStringGetLength(val), UTF8) + 1;
            let cap = usize::try_from(max_len).ok()?;
            let mut buf = vec![0 as c_char; cap];
            if CFStringGetCString(val, buf.as_mut_ptr(), max_len, UTF8) == 0 {
                return None;
            }
            let bytes: Vec<u8> = buf
                .iter()
                .take_while(|&&c| c != 0)
                .map(|&c| c as u8)
                .collect();
            Some(String::from_utf8_lossy(&bytes).into_owned())
        }
    }

    fn dict_i64(dict: CFTypeRef, key: &str) -> Option<i64> {
        let cf_key = cf_string(key)?;
        unsafe {
            let val = CFDictionaryGetValue(dict, cf_key.0);
            if val.is_null() || CFGetTypeID(val) != CFNumberGetTypeID() {
                return None;
            }
            let mut out = 0i64;
            (CFNumberGetValue(val, CF_NUMBER_SINT64, (&mut out as *mut i64).cast()) != 0)
                .then_some(out)
        }
    }

    fn dict_f64(dict: CFTypeRef, key: &str) -> Option<f64> {
        let cf_key = cf_string(key)?;
        unsafe {
            let val = CFDictionaryGetValue(dict, cf_key.0);
            if val.is_null() || CFGetTypeID(val) != CFNumberGetTypeID() {
                return None;
            }
            let mut out = 0f64;
            (CFNumberGetValue(val, CF_NUMBER_FLOAT64, (&mut out as *mut f64).cast()) != 0)
                .then_some(out)
        }
    }

    fn dict_bool(dict: CFTypeRef, key: &str) -> Option<bool> {
        let cf_key = cf_string(key)?;
        unsafe {
            let val = CFDictionaryGetValue(dict, cf_key.0);
            if val.is_null() || CFGetTypeID(val) != CFBooleanGetTypeID() {
                return None;
            }
            Some(CFBooleanGetValue(val) != 0)
        }
    }

    fn dict_bounds_rect(dict: CFTypeRef) -> Option<(i32, i32, u32, u32)> {
        let cf_key = cf_string("kCGWindowBounds")?;
        unsafe {
            let bounds = CFDictionaryGetValue(dict, cf_key.0);
            if bounds.is_null() || CFGetTypeID(bounds) != CFDictionaryGetTypeID() {
                return None;
            }
            let x = dict_f64(bounds, "X").unwrap_or(0.0);
            let y = dict_f64(bounds, "Y").unwrap_or(0.0);
            let w = dict_f64(bounds, "Width").unwrap_or(0.0);
            let h = dict_f64(bounds, "Height").unwrap_or(0.0);
            if w <= 0.0 || h <= 0.0 {
                return None;
            }
            Some((
                x.round() as i32,
                y.round() as i32,
                w.round() as u32,
                h.round() as u32,
            ))
        }
    }

    fn list_displays() -> Vec<LiveScreenSource> {
        let mut ids = [0u32; 16];
        let mut count = 0u32;
        let rc = unsafe { CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut count) };
        let main_id = unsafe { CGMainDisplayID() };
        let mut ordered: Vec<u32> = if rc == 0 && count > 0 {
            ids[..usize::min(count as usize, 16)].to_vec()
        } else {
            vec![main_id]
        };
        if let Some(pos) = ordered.iter().position(|&id| id == main_id) {
            let primary = ordered.remove(pos);
            ordered.insert(0, primary);
        }
        let multi = ordered.len() > 1;
        ordered
            .into_iter()
            .enumerate()
            .map(|(idx, did)| {
                let display_num = (idx + 1) as u32;
                let width = unsafe { CGDisplayPixelsWide(did) } as u32;
                let height = unsafe { CGDisplayPixelsHigh(did) } as u32;
                LiveScreenSource {
                    id: format!("display:{display_num}"),
                    kind: "display".to_string(),
                    app: if multi {
                        format!("Display {display_num}")
                    } else {
                        "Entire Screen".to_string()
                    },
                    title: if width > 0 && height > 0 {
                        format!("{width} × {height}")
                    } else {
                        "Full display".to_string()
                    },
                    x: 0,
                    y: 0,
                    width,
                    height,
                    on_screen: true,
                    thumbnail_data_url: None,
                }
            })
            .collect()
    }

    fn list_windows() -> Vec<LiveScreenSource> {
        let self_pid = std::process::id();
        let Some(list) =
            OwnedCf::take(unsafe { CGWindowListCopyWindowInfo(CG_ALL_WITHOUT_DESKTOP, 0) })
        else {
            return Vec::new();
        };

        let mut on_screen_wins: Vec<LiveScreenSource> = Vec::new();
        let mut other_space_wins: Vec<LiveScreenSource> = Vec::new();
        let mut seen_ids: HashSet<u32> = HashSet::new();

        unsafe {
            if CFGetTypeID(list.0) != CFArrayGetTypeID() {
                return Vec::new();
            }
            let total = CFArrayGetCount(list.0);
            for i in 0..total {
                let dict = CFArrayGetValueAtIndex(list.0, i);
                if dict.is_null() || CFGetTypeID(dict) != CFDictionaryGetTypeID() {
                    continue;
                }
                let layer = dict_i64(dict, "kCGWindowLayer").unwrap_or(-1);
                if layer != 0 {
                    continue;
                }
                let alpha = dict_f64(dict, "kCGWindowAlpha").unwrap_or(1.0);
                if alpha <= 0.01 {
                    continue;
                }
                let wid = match dict_i64(dict, "kCGWindowNumber") {
                    Some(n) if n > 0 && n <= u32::MAX as i64 => n as u32,
                    _ => continue,
                };
                if !seen_ids.insert(wid) {
                    continue;
                }
                let pid = dict_i64(dict, "kCGWindowOwnerPID")
                    .and_then(|p| u32::try_from(p).ok())
                    .unwrap_or(0);
                let owner = dict_string(dict, "kCGWindowOwnerName")
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
                if is_excluded_live_app(&owner, pid, self_pid) {
                    continue;
                }
                let Some((x, y, width, height)) = dict_bounds_rect(dict) else {
                    continue;
                };
                if width < 140 || height < 100 {
                    continue;
                }
                let title = dict_string(dict, "kCGWindowName")
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
                let on_screen = dict_bool(dict, "kCGWindowIsOnscreen").unwrap_or(false);
                if !on_screen && (title.is_empty() || width < 220 || height < 150) {
                    continue;
                }
                let entry = LiveScreenSource {
                    id: format!("window:{wid}"),
                    kind: "window".to_string(),
                    app: owner.clone(),
                    title: if title.is_empty() { owner } else { title },
                    x,
                    y,
                    width,
                    height,
                    on_screen,
                    thumbnail_data_url: None,
                };
                if on_screen {
                    on_screen_wins.push(entry);
                } else {
                    other_space_wins.push(entry);
                }
            }
        }

        on_screen_wins.extend(other_space_wins);
        on_screen_wins.truncate(16);
        on_screen_wins
    }

    pub(super) fn capture_jpeg(
        target: ScreenTarget,
        max_edge: u32,
    ) -> Result<LiveScreenFrame, String> {
        let dir = std::env::temp_dir().join("watchman-live-screen");
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to prepare live screen temp folder: {e}"))?;
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path = dir.join(format!("cap-{}-{seq}.jpg", std::process::id()));
        let _guard = TempFileGuard(tmp_path.clone());

        let mut cmd = Command::new("/usr/sbin/screencapture");
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let source_id = match target {
            ScreenTarget::Display(idx) => {
                cmd.args(["-x", "-D", &idx.to_string(), "-t", "jpg"]);
                format!("display:{idx}")
            }
            ScreenTarget::Window(wid) => {
                cmd.args(["-x", "-o", "-l", &wid.to_string(), "-t", "jpg"]);
                format!("window:{wid}")
            }
        };
        cmd.arg(&tmp_path);

        let status = cmd
            .status()
            .map_err(|e| format!("Failed to run screencapture: {e}"))?;
        if !status.success() || !tmp_path.is_file() {
            return Err(format!("Could not capture {source_id}."));
        }

        let clamped_edge = max_edge.clamp(240, 1920);
        let _ = Command::new("/usr/bin/sips")
            .args([
                "-Z",
                &clamped_edge.to_string(),
                "-s",
                "format",
                "jpeg",
                "-s",
                "formatOptions",
                "78",
            ])
            .arg(&tmp_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        let bytes = fs::read(&tmp_path)
            .map_err(|e| format!("Failed to read captured screen frame: {e}"))?;
        if bytes.is_empty() {
            return Err(format!("Captured empty frame for {source_id}."));
        }

        Ok(LiveScreenFrame {
            data: base64::engine::general_purpose::STANDARD.encode(&bytes),
            mime_type: "image/jpeg".to_string(),
            source_id,
        })
    }

    pub(super) fn list_sources(include_thumbnails: bool) -> Vec<LiveScreenSource> {
        let mut sources = list_displays();
        sources.extend(list_windows());

        if include_thumbnails && !sources.is_empty() {
            let thumb_limit = sources.len().min(10);
            let mut thumbs: Vec<Option<String>> = vec![None; thumb_limit];
            std::thread::scope(|s| {
                let handles: Vec<_> = sources[..thumb_limit]
                    .iter()
                    .map(|src| {
                        let id = src.id.clone();
                        s.spawn(move || {
                            let target = super::parse_source_id(&id).ok()?;
                            let frame = capture_jpeg(target, 360).ok()?;
                            Some(format!("data:{};base64,{}", frame.mime_type, frame.data))
                        })
                    })
                    .collect();
                for (slot, handle) in thumbs.iter_mut().zip(handles) {
                    *slot = handle.join().ok().flatten();
                }
            });
            for (src, thumb) in sources.iter_mut().zip(thumbs) {
                src.thumbnail_data_url = thumb;
            }
            // Drop off-screen/other-Space windows whose capture returned empty so every
            // picker card represents a real capturable window.
            sources.retain(|src| {
                src.kind == "display" || src.on_screen || src.thumbnail_data_url.is_some()
            });
        }

        sources
    }

    pub(super) fn window_geometry_action(
        action: &str,
        app: &str,
        behind_app: Option<&str>,
        x: Option<i32>,
        y: Option<i32>,
        width: Option<u32>,
        height: Option<u32>,
    ) -> Result<super::WindowGeometryResult, String> {
        let app_clean = super::sanitize_window_app_name(app)?;
        let behind_clean = match behind_app {
            Some(b) if !b.trim().is_empty() => Some(super::sanitize_window_app_name(b)?),
            _ => None,
        };
        let main_id = unsafe { CGMainDisplayID() };
        let screen_w = (unsafe { CGDisplayPixelsWide(main_id) } as u32).max(1280);
        let screen_h = (unsafe { CGDisplayPixelsHigh(main_id) } as u32).max(720);

        let act_lower = action.trim().to_ascii_lowercase();
        let rect =
            if let Some(preset) = super::compute_tile_rect(&act_lower, screen_w, screen_h, 28) {
                Some(preset)
            } else if act_lower == "move" || act_lower == "resize" {
                let rx = x.unwrap_or(40);
                let ry = y.unwrap_or(40);
                let rw = width.unwrap_or(screen_w / 2).clamp(240, screen_w);
                let rh = height
                    .unwrap_or(screen_h.saturating_sub(60))
                    .clamp(180, screen_h);
                Some((rx, ry, rw, rh))
            } else {
                None
            };

        let script = r#"
on run argv
  set targetApp to item 1 of argv
  set modeStr to item 2 of argv
  set rx to (item 3 of argv) as integer
  set ry to (item 4 of argv) as integer
  set rw to (item 5 of argv) as integer
  set rh to (item 6 of argv) as integer
  set behindApp to item 7 of argv
  tell application "System Events"
    set matchedProc to missing value
    repeat with p in (every application process whose background only is false)
      set pName to name of p
      if (pName is targetApp) or (pName contains targetApp) then
        set matchedProc to p
        exit repeat
      end if
    end repeat
    if matchedProc is missing value then
      error "Window not found for " & targetApp
    end if
    set frontmost of matchedProc to true
    if (count of windows of matchedProc) is 0 then
      error "No open window for " & targetApp
    end if
    set w to window 1 of matchedProc
    if modeStr is "rect" then
      set position of w to {rx, ry}
      set size of w to {rw, rh}
    end if
    if behindApp is not "" then
      repeat with b in (every application process whose background only is false)
        set bName to name of b
        if (bName is behindApp) or (bName contains behindApp) then
          set frontmost of b to true
          exit repeat
        end if
      end repeat
    end if
    set finalPos to position of w
    set finalSize to size of w
    return (item 1 of finalPos as text) & "," & (item 2 of finalPos as text) & "," & (item 1 of finalSize as text) & "," & (item 2 of finalSize as text)
  end tell
end run
"#;

        let (mode_arg, rx, ry, rw, rh) = match rect {
            Some((rx, ry, rw, rh)) => ("rect", rx, ry, rw, rh),
            None => ("order", 0, 0, 0, 0),
        };
        let out = Command::new("/usr/bin/osascript")
            .arg("-e")
            .arg(script)
            .arg("--")
            .arg(&app_clean)
            .arg(mode_arg)
            .arg(rx.to_string())
            .arg(ry.to_string())
            .arg(rw.to_string())
            .arg(rh.to_string())
            .arg(behind_clean.as_deref().unwrap_or(""))
            .output()
            .map_err(|e| format!("Failed to invoke osascript: {e}"))?;

        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() {
                format!("Could not arrange window for {app_clean}.")
            } else {
                err
            });
        }

        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let nums: Vec<i32> = stdout
            .split(',')
            .filter_map(|s| s.trim().parse::<i32>().ok())
            .collect();
        let (fx, fy, fw, fh) = if nums.len() == 4 {
            (
                nums[0],
                nums[1],
                nums[2].max(0) as u32,
                nums[3].max(0) as u32,
            )
        } else {
            (rx, ry, rw, rh)
        };
        let detail = if let Some(b) = behind_clean {
            format!("Positioned {app_clean} ({fx},{fy} {fw}×{fh}) behind {b}.")
        } else if mode_arg == "rect" {
            format!("Positioned {app_clean} to ({fx},{fy} {fw}×{fh}).")
        } else {
            format!("Brought {app_clean} to front.")
        };
        Ok(super::WindowGeometryResult {
            ok: true,
            detail,
            app: app_clean,
            x: fx,
            y: fy,
            width: fw,
            height: fh,
        })
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{LiveScreenFrame, LiveScreenSource, ScreenTarget, WindowGeometryResult};

    pub(super) fn list_sources(_include_thumbnails: bool) -> Vec<LiveScreenSource> {
        Vec::new()
    }

    pub(super) fn capture_jpeg(
        _target: ScreenTarget,
        _max_edge: u32,
    ) -> Result<LiveScreenFrame, String> {
        Err(
            "Native screen capture is handled by browser getDisplayMedia on this platform."
                .to_string(),
        )
    }

    pub(super) fn window_geometry_action(
        action: &str,
        app: &str,
        behind_app: Option<&str>,
        x: Option<i32>,
        y: Option<i32>,
        width: Option<u32>,
        height: Option<u32>,
    ) -> Result<WindowGeometryResult, String> {
        let app_clean = super::sanitize_window_app_name(app)?;
        let behind_clean = match behind_app {
            Some(b) if !b.trim().is_empty() => Some(super::sanitize_window_app_name(b)?),
            _ => None,
        };
        #[cfg(target_os = "windows")]
        {
            use std::process::Command;
            let act_lower = action.trim().to_ascii_lowercase();
            let rect = super::compute_tile_rect(&act_lower, 1920, 1040, 0).or_else(|| {
                if act_lower == "move" || act_lower == "resize" {
                    Some((
                        x.unwrap_or(40),
                        y.unwrap_or(40),
                        width.unwrap_or(960).clamp(240, 3840),
                        height.unwrap_or(720).clamp(180, 2160),
                    ))
                } else {
                    None
                }
            });
            let (has_rect, rx, ry, rw, rh) = match rect {
                Some((rx, ry, rw, rh)) => (1, rx, ry, rw, rh),
                None => (0, 0, 0, 0, 0),
            };
            let ps = r#"
$appName = $env:WM_WIN_APP
$hasRect = [int]$env:WM_WIN_HAS_RECT
$rx = [int]$env:WM_WIN_X
$ry = [int]$env:WM_WIN_Y
$rw = [int]$env:WM_WIN_W
$rh = [int]$env:WM_WIN_H
$behindName = $env:WM_WIN_BEHIND
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinGeo {
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$proc = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -like "*$appName*" -or $_.MainWindowTitle -like "*$appName*") } | Select-Object -First 1
if (-not $proc) { throw "Window not found for $appName" }
[WinGeo]::ShowWindow($proc.MainWindowHandle, 9) | Out-Null
if ($hasRect -eq 1) {
  [WinGeo]::MoveWindow($proc.MainWindowHandle, $rx, $ry, $rw, $rh, $true) | Out-Null
}
[WinGeo]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null
if ($behindName) {
  $bproc = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -like "*$behindName*" -or $_.MainWindowTitle -like "*$behindName*") } | Select-Object -First 1
  if ($bproc) { [WinGeo]::SetForegroundWindow($bproc.MainWindowHandle) | Out-Null }
}
Write-Output "OK"
"#;
            let out = Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", ps])
                .env("WM_WIN_APP", &app_clean)
                .env("WM_WIN_HAS_RECT", has_rect.to_string())
                .env("WM_WIN_X", rx.to_string())
                .env("WM_WIN_Y", ry.to_string())
                .env("WM_WIN_W", rw.to_string())
                .env("WM_WIN_H", rh.to_string())
                .env("WM_WIN_BEHIND", behind_clean.as_deref().unwrap_or(""))
                .output()
                .map_err(|e| format!("Failed to invoke Windows window manager: {e}"))?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(if err.is_empty() {
                    format!("Could not arrange window for {app_clean}.")
                } else {
                    err
                });
            }
            let detail = if let Some(b) = behind_clean {
                if has_rect == 1 {
                    format!("Positioned {app_clean} ({rx},{ry} {rw}×{rh}) behind {b}.")
                } else {
                    format!("Placed {app_clean} behind {b}.")
                }
            } else if has_rect == 1 {
                format!("Positioned {app_clean} to ({rx},{ry} {rw}×{rh}).")
            } else {
                format!("Brought {app_clean} to front.")
            };
            Ok(WindowGeometryResult {
                ok: true,
                detail,
                app: app_clean,
                x: rx,
                y: ry,
                width: rw,
                height: rh,
            })
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (action, behind_clean, x, y, width, height);
            Err(format!(
                "Window geometry action not supported on this OS for {app_clean}."
            ))
        }
    }
}

#[tauri::command]
pub(crate) async fn live_window_geometry_action(
    action: String,
    app: String,
    behind_app: Option<String>,
    x: Option<i32>,
    y: Option<i32>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<WindowGeometryResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        platform::window_geometry_action(&action, &app, behind_app.as_deref(), x, y, width, height)
    })
    .await
    .map_err(|e| format!("live_window_geometry_action join error: {e}"))?
}

#[tauri::command]
pub(crate) async fn live_list_screen_sources(
    include_thumbnails: Option<bool>,
) -> Result<Vec<LiveScreenSource>, String> {
    let want_thumbs = include_thumbnails.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || platform::list_sources(want_thumbs))
        .await
        .map_err(|e| format!("live_list_screen_sources join error: {e}"))
}

#[tauri::command]
pub(crate) async fn live_capture_screen_source(
    source_id: Option<String>,
    max_edge: Option<u32>,
) -> Result<LiveScreenFrame, String> {
    let target = parse_source_id(source_id.as_deref().unwrap_or(""))?;
    let edge = max_edge.unwrap_or(1280).clamp(240, 1920);
    tauri::async_runtime::spawn_blocking(move || platform::capture_jpeg(target, edge))
        .await
        .map_err(|e| format!("live_capture_screen_source join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_display_and_window_source_ids_safely() {
        assert_eq!(parse_source_id("").unwrap(), ScreenTarget::Display(1));
        assert_eq!(
            parse_source_id("display:1").unwrap(),
            ScreenTarget::Display(1)
        );
        assert_eq!(
            parse_source_id("display:2").unwrap(),
            ScreenTarget::Display(2)
        );
        assert_eq!(
            parse_source_id("window:1070").unwrap(),
            ScreenTarget::Window(1070)
        );
        assert!(parse_source_id("display:0").is_err());
        assert!(parse_source_id("display:99").is_err());
        assert!(parse_source_id("window:0").is_err());
        assert!(parse_source_id("window:1070; rm -rf /").is_err());
        assert!(parse_source_id("other:1").is_err());
    }

    #[test]
    fn excludes_watchman_incu_and_macos_widgets_but_keeps_user_apps() {
        assert!(is_excluded_live_app("Watchman", 100, 999));
        assert!(is_excluded_live_app("watchman", 100, 999));
        assert!(is_excluded_live_app("incu", 200, 999));
        assert!(is_excluded_live_app("AnyApp", 999, 999));
        assert!(is_excluded_live_app("Notification Centre", 739, 999));
        assert!(is_excluded_live_app("Notification Center", 739, 999));
        assert!(is_excluded_live_app("Window Server", 12, 999));
        assert!(is_excluded_live_app("Dock", 15, 999));

        assert!(!is_excluded_live_app("Google Chrome", 41780, 999));
        assert!(!is_excluded_live_app("Calendar", 38306, 999));
        assert!(!is_excluded_live_app("Notes", 50698, 999));
        assert!(!is_excluded_live_app("System Settings", 77648, 999));
        assert!(!is_excluded_live_app("Finder", 500, 999));
    }

    #[test]
    fn computes_window_tile_rects_and_sanitizes_app_names() {
        assert_eq!(
            compute_tile_rect("tile_left", 1920, 1080, 28),
            Some((0, 28, 960, 1052))
        );
        assert_eq!(
            compute_tile_rect("tile_right", 1920, 1080, 28),
            Some((960, 28, 960, 1052))
        );
        assert_eq!(
            compute_tile_rect("maximize", 1920, 1080, 28),
            Some((0, 28, 1920, 1052))
        );
        assert!(compute_tile_rect("center", 1920, 1080, 28).is_some());
        assert_eq!(compute_tile_rect("unknown", 1920, 1080, 28), None);
        assert_eq!(
            sanitize_window_app_name("Google Chrome").unwrap(),
            "Google Chrome"
        );
        assert!(sanitize_window_app_name("").is_err());
        assert!(sanitize_window_app_name("Chrome; rm -rf /").is_err());
    }
}
