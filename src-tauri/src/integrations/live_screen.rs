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
    pub width: u32,
    pub height: u32,
    /// Whether the window is currently visible on the active desktop/space.
    pub on_screen: bool,
    /// Optional `data:image/jpeg;base64,...` live preview thumbnail for the picker.
    pub thumbnail_data_url: Option<String>,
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

    fn dict_bounds_size(dict: CFTypeRef) -> Option<(u32, u32)> {
        let cf_key = cf_string("kCGWindowBounds")?;
        unsafe {
            let bounds = CFDictionaryGetValue(dict, cf_key.0);
            if bounds.is_null() || CFGetTypeID(bounds) != CFDictionaryGetTypeID() {
                return None;
            }
            let w = dict_f64(bounds, "Width").unwrap_or(0.0);
            let h = dict_f64(bounds, "Height").unwrap_or(0.0);
            if w <= 0.0 || h <= 0.0 {
                return None;
            }
            Some((w.round() as u32, h.round() as u32))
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
                let Some((width, height)) = dict_bounds_size(dict) else {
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
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::{LiveScreenFrame, LiveScreenSource, ScreenTarget};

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
}
