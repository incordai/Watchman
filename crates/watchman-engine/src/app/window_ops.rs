//! Cross-platform window geometry clamp (`app/screen_fit.rs`) and safe uninstall manifest (`app/uninstall.rs`).

#![deny(unsafe_code)]

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::providers::watchman_data_dir;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct MinibarAnchorPos {
    pub cx: f64,
    pub bottom: f64,
}

pub(crate) fn load_minibar_anchor_pos_from(path: &std::path::Path) -> Option<MinibarAnchorPos> {
    let raw = std::fs::read_to_string(path).ok()?;
    let pos: MinibarAnchorPos = serde_json::from_str(&raw).ok()?;
    if pos.cx.is_finite() && pos.bottom.is_finite() {
        Some(pos)
    } else {
        None
    }
}

pub(crate) fn save_minibar_anchor_pos_to(path: &std::path::Path, cx: f64, bottom: f64) {
    if !cx.is_finite() || !bottom.is_finite() {
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(&MinibarAnchorPos { cx, bottom }) {
        let _ = std::fs::write(path, json);
    }
}

/// Loads the user's last persisted MiniBar bottom-center logical anchor (`bar_pos.json`).
pub fn load_minibar_anchor_pos() -> Option<MinibarAnchorPos> {
    let path = watchman_data_dir()?.join("bar_pos.json");
    load_minibar_anchor_pos_from(&path)
}

/// Persists the user's MiniBar bottom-center logical anchor (`bar_pos.json`).
pub fn save_minibar_anchor_pos(cx: f64, bottom: f64) {
    if let Some(dir) = watchman_data_dir() {
        save_minibar_anchor_pos_to(&dir.join("bar_pos.json"), cx, bottom);
    }
}

/// Clamps `win` cleanly inside `screen` so restored windows never open off-screen on any OS.
pub fn fit_window_to_screen(win: WindowBounds, screen: WindowBounds) -> WindowBounds {
    let min_w = 480u32.min(screen.width);
    let min_h = 360u32.min(screen.height);
    let width = win.width.clamp(min_w, screen.width.max(min_w));
    let height = win.height.clamp(min_h, screen.height.max(min_h));
    let max_x = screen.x + (screen.width.saturating_sub(width)) as i32;
    let max_y = screen.y + (screen.height.saturating_sub(height)) as i32;
    WindowBounds {
        x: win.x.clamp(screen.x, max_x.max(screen.x)),
        y: win.y.clamp(screen.y, max_y.max(screen.y)),
        width,
        height,
    }
}

/// Returns the live OS pointer position in physical screen pixels `(x, y)` so floating
/// transparent windows (like the MiniBar's standing 3D Half-Human Blob) can smoothly follow
/// the user's cursor across the entire desktop, not only when hovering inside the small bar.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn global_cursor_pos_px() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut pt = POINT { x: 0, y: 0 };
    // SAFETY: `GetCursorPos` writes two `i32` coordinates into a valid stack `POINT`.
    let ok = unsafe { GetCursorPos(&mut pt) };
    (ok != 0).then_some((pt.x, pt.y))
}

#[cfg(not(windows))]
pub fn global_cursor_pos_px() -> Option<(i32, i32)> {
    None
}

/// Looks up a top-level Win32 window by title, or queries foreground PID ownership when empty.
/// Topic: window management
#[cfg(windows)]
#[allow(unsafe_code)]
fn find_hwnd_by_title(title: &str) -> isize {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, GetForegroundWindow, GetWindowThreadProcessId,
    };
    if title.is_empty() {
        // SAFETY: `GetForegroundWindow` and `GetWindowThreadProcessId` take plain OS handles/pointers.
        unsafe {
            let fg = GetForegroundWindow();
            if fg == 0 {
                return 0;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(fg, &mut pid);
            return isize::from(pid == std::process::id());
        }
    }
    let wide: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: `wide` is a valid NUL-terminated UTF-16 buffer for the duration of the call.
    unsafe { FindWindowW(std::ptr::null(), wide.as_ptr()) }
}

/// Returns the live OS bounding rectangle `(left, top, right, bottom)` in physical pixels
/// for a Watchman window matching `title`, so we know wherever the user dragged the MiniBar.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn get_window_rect_px(title: &str) -> Option<(i32, i32, i32, i32)> {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

    let hwnd = find_hwnd_by_title(title);
    if hwnd == 0 {
        return None;
    }
    let mut rc = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    // SAFETY: `hwnd` is a live window handle and `rc` is a valid stack `RECT`.
    let ok = unsafe { GetWindowRect(hwnd, &mut rc) };
    (ok != 0).then_some((rc.left, rc.top, rc.right, rc.bottom))
}

#[cfg(not(windows))]
pub fn get_window_rect_px(_title: &str) -> Option<(i32, i32, i32, i32)> {
    None
}

/// Returns `true` when the OS foreground window belongs to the current Watchman process
/// (main window, secondary workspace window, Quick Composer, or floating MiniBar), enabling
/// `noticePlace.ts` 1:1 single-place notification routing without duplicate OS toasts.
///
/// Topic: window management
#[cfg(windows)]
pub fn is_current_process_foreground() -> bool {
    find_hwnd_by_title("") != 0
}

/// Returns `false` on non-Windows targets where foreground PID probing is unavailable,
/// ensuring background OS notifications are never suppressed erroneously.
///
/// Topic: window management
#[cfg(not(windows))]
pub fn is_current_process_foreground() -> bool {
    false
}

/// Pins a Watchman desktop overlay window (like `"Watchman Air Menu"`) strictly BEHIND
/// every visible normal application window, while keeping it strictly ABOVE the Windows
/// desktop wallpaper (`Progman` / `WorkerW`) so it is 100% visible on the bare desktop
/// and NEVER overlaps any open app window!
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn send_window_to_desktop_bottom(title: &str) -> bool {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GWL_EXSTYLE, GetClassNameW, GetWindowLongW, GetWindowRect, HWND_NOTOPMOST,
        IsIconic, IsWindowVisible, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
        SetWindowPos, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    };

    let air_hwnd = find_hwnd_by_title(title);
    if air_hwnd == 0 {
        return false;
    }
    let bar_hwnd = find_hwnd_by_title("Watchman Bar");

    struct EnumCtx {
        air_hwnd: HWND,
        bar_hwnd: HWND,
        lowest_normal_app: HWND,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        // SAFETY: `lparam` points to our stack `EnumCtx` for the duration of `EnumWindows`.
        let ctx = unsafe { &mut *(lparam as *mut EnumCtx) };
        if hwnd == ctx.air_hwnd || hwnd == ctx.bar_hwnd {
            return 1;
        }
        // SAFETY: Win32 query functions on an enumerated live HWND.
        unsafe {
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return 1;
            }
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if (ex & WS_EX_TOPMOST) != 0 || (ex & WS_EX_TOOLWINDOW) != 0 {
                return 1;
            }
            let mut rc = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            if GetWindowRect(hwnd, &mut rc) == 0 || (rc.right - rc.left) < 100 || (rc.bottom - rc.top) < 80 {
                return 1;
            }
            let mut cls = [0u16; 64];
            let len = GetClassNameW(hwnd, cls.as_mut_ptr(), cls.len() as i32);
            if len > 0 {
                let name = String::from_utf16_lossy(&cls[..len as usize]);
                // Skip Windows desktop wallpaper & shell chrome so Air Menu NEVER drops
                // underneath the wallpaper, while still sitting behind every real app!
                if matches!(
                    name.as_str(),
                    "Progman"
                        | "WorkerW"
                        | "Shell_TrayWnd"
                        | "Shell_SecondaryTrayWnd"
                        | "Windows.UI.Core.CoreWindow"
                ) {
                    return 1;
                }
            }
            // `EnumWindows` visits windows strictly top-to-bottom in Z-order, so the last
            // visible non-topmost app window we see is the bottom-most open app above desktop!
            ctx.lowest_normal_app = hwnd;
        }
        1
    }

    let mut ctx = EnumCtx {
        air_hwnd,
        bar_hwnd,
        lowest_normal_app: 0,
    };
    // SAFETY: `EnumWindows` synchronously invokes `enum_proc` on this thread while `ctx` is live.
    unsafe {
        EnumWindows(Some(enum_proc), (&mut ctx as *mut EnumCtx) as LPARAM);
    }

    // Place Air Menu immediately BELOW the lowest visible app window (above wallpaper!),
    // or at `HWND_NOTOPMOST` when no other app windows are open on the desktop.
    let insert_after = if ctx.lowest_normal_app != 0 {
        ctx.lowest_normal_app
    } else {
        HWND_NOTOPMOST
    };
    // SAFETY: `SetWindowPos` only updates Z-order without activating or moving.
    let ok = unsafe {
        SetWindowPos(
            air_hwnd,
            insert_after,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    };
    ok != 0
}

#[cfg(not(windows))]
pub fn send_window_to_desktop_bottom(_title: &str) -> bool {
    false
}

/// Ensures an always-on-top floating bar window (`"Watchman Bar"`) stays strictly topmost
/// and visible without stealing focus (`HWND_TOPMOST | SWP_NOACTIVATE | SWP_SHOWWINDOW`).
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn raise_topmost_window_no_activate(title: &str) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowPos,
    };

    let hwnd = find_hwnd_by_title(title);
    if hwnd == 0 {
        return false;
    }
    // SAFETY: `SetWindowPos` with `HWND_TOPMOST` keeps the floating bar visible above desktop overlays.
    let ok = unsafe {
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    };
    ok != 0
}

#[cfg(not(windows))]
pub fn raise_topmost_window_no_activate(_title: &str) -> bool {
    false
}

/// Centers a top-level Watchman window (clamped cleanly inside the primary monitor's usable
/// work area excluding the taskbar) so it never opens near the bottom edge of the screen.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn center_window_on_primary_monitor(title: &str) -> bool {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOZORDER, SetWindowPos,
        SystemParametersInfoW,
    };

    let hwnd = find_hwnd_by_title(title);
    if hwnd == 0 {
        return false;
    }
    let mut work = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let mut rc = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    // SAFETY: both `work` and `rc` are valid stack `RECT` buffers.
    unsafe {
        if SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            (&mut work as *mut RECT) as *mut core::ffi::c_void,
            0,
        ) == 0
        {
            return false;
        }
        if GetWindowRect(hwnd, &mut rc) == 0 {
            return false;
        }
        let work_w = (work.right - work.left).max(640);
        let work_h = (work.bottom - work.top).max(480);
        let max_w = (work_w - 32).max(640);
        let max_h = (work_h - 32).max(480);
        let w = (rc.right - rc.left).clamp(640, max_w);
        let h = (rc.bottom - rc.top).clamp(480, max_h);
        let x = work.left + (work_w - w) / 2;
        let y = work.top + (work_h - h) / 2;
        SetWindowPos(hwnd, 0, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE) != 0
    }
}

#[cfg(not(windows))]
pub fn center_window_on_primary_monitor(_title: &str) -> bool {
    false
}

/// Exact Incord public links from `memory-engine.json` (`watchman.links`).
pub const INCORD_SOCIAL_LINKS: [(&str, &str, &str); 5] = [
    ("website", "Incord's website", "https://incord.ai"),
    ("github", "Incord on GitHub", "https://github.com/incordai"),
    ("x", "Incord on X", "https://x.com/incordai"),
    ("linkedin", "Incord on LinkedIn", "https://www.linkedin.com/company/incordai"),
    ("youtube", "Incord on YouTube", "https://www.youtube.com/@incordai"),
];

pub const WATCHMAN_RELEASES_API_URL: &str =
    "https://api.github.com/repos/incordai/Watchman/releases/latest";
pub const WATCHMAN_RELEASES_PAGE_URL: &str =
    "https://github.com/incordai/Watchman/releases/latest";

fn default_ui_font() -> String {
    "geist-mono".into()
}

/// Persisted Settings › General preferences (`general-prefs.json` in Watchman's data dir).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeneralPrefs {
    /// `-50..=50` step `10`, where `0` is default (`fontScale.ts`).
    pub font_size_pct: i32,
    /// Global UI font preset id (`"geist-mono"` default, `"geist"`, `"geist-serif"`, `"geist-pixel-*"`, `"system"`).
    #[serde(default = "default_ui_font")]
    pub ui_font: String,
    pub sounds_enabled: bool,
    pub notifications_enabled: bool,
    pub spoken_notifications: bool,
    /// `"engine"` (`Incord voice`) or `"system"` (`This computer's voices`).
    pub notify_source: String,
    pub notify_engine_voice: String,
    pub notify_system_voice: String,
    /// `"pane"` (`Beside chat`) or `"workspace"` (`Top bar`).
    pub file_tab_mode: String,
    pub tab_animations: bool,
    pub notes_enabled: bool,
    pub autosave_enabled: bool,
    pub quick_composer_enabled: bool,
    pub working_agents_enabled: bool,
    pub close_to_tray: bool,
    pub minimize_to_bar: bool,
}

impl Default for GeneralPrefs {
    fn default() -> Self {
        Self {
            font_size_pct: 0,
            ui_font: default_ui_font(),
            sounds_enabled: true,
            notifications_enabled: true,
            spoken_notifications: false,
            notify_source: "engine".into(),
            notify_engine_voice: String::new(),
            notify_system_voice: String::new(),
            file_tab_mode: "pane".into(),
            tab_animations: true,
            notes_enabled: true,
            autosave_enabled: true,
            quick_composer_enabled: true,
            working_agents_enabled: true,
            close_to_tray: true,
            minimize_to_bar: true,
        }
    }
}

fn general_prefs_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("general-prefs.json"))
}

pub fn load_general_prefs() -> GeneralPrefs {
    let Some(path) = general_prefs_path() else {
        return GeneralPrefs::default();
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<GeneralPrefs>(&raw).ok())
        .map(|mut p| {
            p.font_size_pct = ((p.font_size_pct as f32 / 10.0).round() as i32 * 10).clamp(-50, 50);
            if p.notify_source != "system" {
                p.notify_source = "engine".into();
            }
            p
        })
        .unwrap_or_default()
}

pub fn save_general_prefs(prefs: &GeneralPrefs) -> Result<(), String> {
    let path = general_prefs_path().ok_or_else(|| "Unable to resolve Watchman data dir".to_string())?;
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let body = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
    std::fs::write(path, body).map_err(|e| e.to_string())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_url: String,
    pub status_message: String,
}

/// Checks GitHub's Watchman release feed for a newer version than `current_version`.
pub fn check_watchman_release_update(current_version: &str) -> Result<UpdateCheckResult, String> {
    let agent = crate::client_with_timeout(6);
    let mut resp = agent
        .get(WATCHMAN_RELEASES_API_URL)
        .header("User-Agent", &format!("Watchman/{current_version}"))
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("Update check failed: {e}"))?;
    let status = resp.status().as_u16();
    if status == 404 {
        return Ok(UpdateCheckResult {
            current_version: current_version.into(),
            latest_version: Some(current_version.into()),
            update_available: false,
            release_url: WATCHMAN_RELEASES_PAGE_URL.into(),
            status_message: "You're on the latest version.".into(),
        });
    }
    if status >= 400 {
        return Err(format!("Update check failed: HTTP {status}"));
    }
    let val: serde_json::Value = resp
        .body_mut()
        .read_json()
        .map_err(|e| format!("Invalid release feed JSON: {e}"))?;
    let tag = val
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .trim_start_matches('v')
        .to_string();
    let url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or(WATCHMAN_RELEASES_PAGE_URL)
        .to_string();
    if tag.is_empty() || tag == current_version {
        Ok(UpdateCheckResult {
            current_version: current_version.into(),
            latest_version: Some(if tag.is_empty() {
                current_version.into()
            } else {
                tag
            }),
            update_available: false,
            release_url: url,
            status_message: "You're on the latest version.".into(),
        })
    } else {
        Ok(UpdateCheckResult {
            current_version: current_version.into(),
            latest_version: Some(tag.clone()),
            update_available: true,
            release_url: url,
            status_message: format!("Version {tag} is available."),
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UninstallStep {
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UninstallReport {
    pub ok: bool,
    pub dry_run: bool,
    pub restore_originals: bool,
    pub remove_data: bool,
    pub steps: Vec<UninstallStep>,
    pub next_step: String,
}

/// Real dry-run preview or full 1:1 disconnect & uninstall sequence (`src-tauri/src/app/uninstall.rs`):
/// 1. Stop companion daemons (`inagent`, `web-reader`, `incu`)
/// 2. Remove Watchman login autostart entry
/// 3. Disable & remove OS background supervisor (`Inmem` / `Incord Memory`)
/// 4. Run `inmem unsetup --json --force-stop [--restore-originals] [--dry-run]` to disconnect
///    every coding agent (Claude, Codex, Antigravity/agy, Cursor, Windsurf, Copilot, OpenCode,
///    Hermes) and restore untouched `~/.incord/pre-install-backup/` originals + git `core.hooksPath`
/// 5. Keep `~/.incord/data` by default, or delete it + Watchman prefs when `remove_data` is true.
pub fn disconnect_and_uninstall_report(
    restore_originals: bool,
    remove_data: bool,
    dry_run: bool,
) -> UninstallReport {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    let incord_home = std::env::var_os("INCORD_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|h| h.join(".incord")));

    let run_quiet = |program: &str, args: &[&str]| -> Result<std::process::Output, String> {
        let mut cmd = std::process::Command::new(program);
        cmd.args(args);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        cmd.output().map_err(|e| format!("{program}: {e}"))
    };

    let mut steps = Vec::new();

    // 1. Stop companion sidecars (`inagent`, `web-reader`, `incu`)
    if dry_run {
        steps.push(UninstallStep {
            id: "stop_inagent".into(),
            label: "Stop assistant & companion sidecars".into(),
            status: "dry_run".into(),
            detail: "Would stop running inagent, web-reader, and incu processes if active.".into(),
        });
    } else {
        #[cfg(windows)]
        {
            for img in ["inagent.exe", "web-reader.exe", "incu.exe"] {
                let _ = run_quiet("taskkill", &["/F", "/IM", img]);
            }
        }
        #[cfg(not(windows))]
        {
            for proc_name in ["inagent", "web-reader", "incu"] {
                let _ = run_quiet("pkill", &["-x", proc_name]);
            }
        }
        steps.push(UninstallStep {
            id: "stop_inagent".into(),
            label: "Stop assistant & companion sidecars".into(),
            status: "ok".into(),
            detail: "Stopped inagent/web-reader/incu (or they were not running).".into(),
        });
    }

    // 2. Autostart entry
    let auto_on = super::autostart::is_autostart_enabled();
    if dry_run {
        steps.push(UninstallStep {
            id: "autostart".into(),
            label: "Remove login autostart".into(),
            status: if auto_on { "dry_run".into() } else { "skipped".into() },
            detail: if auto_on {
                "Would disable Watchman launch-at-login entry.".into()
            } else {
                "Launch-at-login is already disabled.".into()
            },
        });
    } else if auto_on {
        match super::autostart::set_autostart_enabled(false) {
            Ok(()) => steps.push(UninstallStep {
                id: "autostart".into(),
                label: "Remove login autostart".into(),
                status: "ok".into(),
                detail: "Removed Watchman login autostart entry.".into(),
            }),
            Err(e) => steps.push(UninstallStep {
                id: "autostart".into(),
                label: "Remove login autostart".into(),
                status: "error".into(),
                detail: e,
            }),
        }
    } else {
        steps.push(UninstallStep {
            id: "autostart".into(),
            label: "Remove login autostart".into(),
            status: "skipped".into(),
            detail: "Already disabled.".into(),
        });
    }

    // 3. Remove OS background supervisor BEFORE stopping `inmem` so OS doesn't respawn it
    let sup_files: Vec<PathBuf> = match (home.as_deref(), incord_home.as_deref()) {
        (Some(_h), Some(ih)) => {
            #[cfg(windows)]
            {
                vec![
                    ih.join("start-inmem.vbs"),
                    ih.join("start-inmem.cmd"),
                    ih.join("inmem-task.xml"),
                    ih.join("start-memory.vbs"),
                    ih.join("start-memory.cmd"),
                    ih.join("incord-memory-task.xml"),
                ]
            }
            #[cfg(target_os = "macos")]
            {
                let agents = _h.join("Library/LaunchAgents");
                vec![
                    agents.join("ai.incord.inmem.plist"),
                    agents.join("ai.incord.memory.plist"),
                    agents.join("ai.incord.watchman.plist"),
                    agents.join("ai.incord.inagent.plist"),
                ]
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                let _ = ih;
                vec![
                    _h.join(".config/systemd/user/inmem.service"),
                    _h.join(".config/systemd/user/incord-memory.service"),
                ]
            }
        }
        _ => Vec::new(),
    };
    if dry_run {
        steps.push(UninstallStep {
            id: "supervisor".into(),
            label: "Remove background service".into(),
            status: "dry_run".into(),
            detail: format!(
                "Would stop and remove OS background service entries ({} launcher file(s)).",
                sup_files.len()
            ),
        });
    } else {
        #[cfg(windows)]
        {
            for task in ["Inmem", "Incord Memory"] {
                let _ = run_quiet("schtasks", &["/End", "/TN", task]);
                let _ = run_quiet("schtasks", &["/Change", "/TN", task, "/DISABLE"]);
                let _ = run_quiet("schtasks", &["/Delete", "/TN", task, "/F"]);
            }
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let _ = run_quiet("systemctl", &["--user", "disable", "--now", "inmem.service"]);
            let _ = run_quiet(
                "systemctl",
                &["--user", "disable", "--now", "incord-memory.service"],
            );
        }
        let mut removed = 0usize;
        for f in &sup_files {
            if std::fs::remove_file(f).is_ok() {
                removed += 1;
            }
        }
        steps.push(UninstallStep {
            id: "supervisor".into(),
            label: "Remove background service".into(),
            status: "ok".into(),
            detail: format!("Removed OS background services and {removed} launcher file(s)."),
        });
    }

    // 4. Real `inmem unsetup --json --force-stop [--restore-originals] [--dry-run]`
    let inmem_bin = crate::find_local_binary("inmem").or_else(|| {
        let exe = if cfg!(windows) { "inmem.exe" } else { "inmem" };
        incord_home
            .as_ref()
            .and_then(|ih| [ih.join(exe), ih.join("bin").join(exe)].into_iter().find(|p| p.is_file()))
    });
    match inmem_bin {
        None => steps.push(UninstallStep {
            id: "inmem_unsetup".into(),
            label: "Disconnect coding agents & restore backups".into(),
            status: if dry_run { "dry_run".into() } else { "skipped".into() },
            detail: if dry_run {
                "Would run `inmem unsetup --force-stop` (inmem binary not found in this environment).".into()
            } else {
                "inmem binary not found beside Watchman or on PATH.".into()
            },
        }),
        Some(bin) => {
            let help_txt = run_quiet(&bin.to_string_lossy(), &["unsetup", "--help"])
                .ok()
                .filter(|o| o.status.success())
                .map(|o| {
                    format!(
                        "{}\n{}",
                        String::from_utf8_lossy(&o.stdout),
                        String::from_utf8_lossy(&o.stderr)
                    )
                });
            let Some(help) = help_txt else {
                steps.push(UninstallStep {
                    id: "inmem_unsetup".into(),
                    label: "Disconnect coding agents & restore backups".into(),
                    status: "error".into(),
                    detail: format!("{} does not support `unsetup`.", bin.display()),
                });
                let ok = false;
                return UninstallReport {
                    ok,
                    dry_run,
                    restore_originals,
                    remove_data,
                    steps,
                    next_step: "Update inmem or remove agent hooks manually.".into(),
                };
            };
            let supports_force_stop = help.contains("--force-stop");
            let supports_restore = help.contains("--restore-originals");
            if !dry_run && !supports_force_stop {
                let _ = run_quiet(&bin.to_string_lossy(), &["stop", "--wait-secs", "10"]);
            }
            let mut args: Vec<&str> = vec!["unsetup", "--json"];
            if supports_force_stop {
                args.push("--force-stop");
            }
            if restore_originals && supports_restore {
                args.push("--restore-originals");
            }
            if dry_run {
                args.push("--dry-run");
            }
            match run_quiet(&bin.to_string_lossy(), &args) {
                Ok(out) => {
                    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    let summary = summarize_inmem_unsetup_ndjson(&stdout, restore_originals, dry_run);
                    if out.status.success() {
                        steps.push(UninstallStep {
                            id: "inmem_unsetup".into(),
                            label: "Disconnect coding agents & restore backups".into(),
                            status: if dry_run { "dry_run".into() } else { "ok".into() },
                            detail: summary.unwrap_or_else(|| {
                                if !stdout.is_empty() {
                                    stdout
                                } else {
                                    "Disconnected coding agents and restored pre-install backups & git hooks.".into()
                                }
                            }),
                        });
                    } else {
                        steps.push(UninstallStep {
                            id: "inmem_unsetup".into(),
                            label: "Disconnect coding agents & restore backups".into(),
                            status: "error".into(),
                            detail: summary.unwrap_or_else(|| {
                                if !stderr.is_empty() {
                                    stderr
                                } else if !stdout.is_empty() {
                                    stdout
                                } else {
                                    format!("inmem unsetup exited with {}", out.status)
                                }
                            }),
                        });
                    }
                }
                Err(e) => steps.push(UninstallStep {
                    id: "inmem_unsetup".into(),
                    label: "Disconnect coding agents & restore backups".into(),
                    status: "error".into(),
                    detail: format!("Failed to run inmem unsetup: {e}"),
                }),
            }
        }
    }

    // 5. Local memory & Watchman data dir
    let mem_data = incord_home.as_ref().map(|ih| ih.join("data"));
    let wm_dir = watchman_data_dir();
    if !remove_data {
        steps.push(UninstallStep {
            id: "memory_data".into(),
            label: "Local memory & Watchman data".into(),
            status: "skipped".into(),
            detail: format!(
                "Kept your local memory data at {}.",
                mem_data
                    .as_ref()
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|| "~/.incord/data".into())
            ),
        });
    } else if dry_run {
        steps.push(UninstallStep {
            id: "memory_data".into(),
            label: "Local memory & Watchman data".into(),
            status: "dry_run".into(),
            detail: format!(
                "Would delete local memory data at {} and Watchman prefs.",
                mem_data
                    .as_ref()
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|| "~/.incord/data".into())
            ),
        });
    } else {
        let mut errs = Vec::new();
        if let Some(ref d) = mem_data
            && d.exists()
            && let Err(e) = std::fs::remove_dir_all(d)
        {
            errs.push(format!("{}: {e}", d.display()));
        }
        if let Some(ref w) = wm_dir
            && w.exists()
            && let Err(e) = std::fs::remove_dir_all(w)
        {
            errs.push(format!("{}: {e}", w.display()));
        }
        steps.push(UninstallStep {
            id: "memory_data".into(),
            label: "Local memory & Watchman data".into(),
            status: if errs.is_empty() { "ok".into() } else { "error".into() },
            detail: if errs.is_empty() {
                "Deleted local memory database and Watchman preferences.".into()
            } else {
                errs.join("; ")
            },
        });
    }

    let ok = steps.iter().all(|s| s.status != "error");
    UninstallReport {
        ok,
        dry_run,
        restore_originals,
        remove_data,
        steps,
        next_step: if cfg!(target_os = "macos") {
            "All coding agents and background services are disconnected. Quit Watchman and drag Watchman.app to Trash.".into()
        } else {
            "All coding agents and background services are disconnected. You can now remove Watchman from OS Installed Apps.".into()
        },
    }
}

fn summarize_inmem_unsetup_ndjson(
    stdout: &str,
    restore_originals: bool,
    dry_run: bool,
) -> Option<String> {
    let mut changed = 0usize;
    let mut errors = 0usize;
    let mut parsed_any = false;
    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if let Some(err) = val.get("error").and_then(serde_json::Value::as_str) {
            return Some(err.to_string());
        }
        if let Some(outcome) = val.get("outcome") {
            parsed_any = true;
            if outcome.as_object().and_then(|o| o.get("failed")).is_some() {
                errors += 1;
            } else {
                changed += 1;
            }
        }
    }
    if !parsed_any {
        return None;
    }
    let mode = if restore_originals {
        "restoring untouched pre-install originals"
    } else {
        "stripping Incord hooks/MCP/rules"
    };
    let verb = if dry_run { "Previewed" } else { "Completed" };
    Some(format!(
        "{verb} agent & git hook cleanup ({mode}): {changed} item(s) updated, {errors} error(s)."
    ))
}

/// Returns all Watchman-owned local paths that an explicit uninstall would clean up.
pub fn uninstall_manifest_paths() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(data) = watchman_data_dir() {
        out.push(data);
    }
    if let Some(entry) = super::autostart::autostart_entry_path() {
        out.push(entry);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_offscreen_window_inside_display_bounds() {
        let screen = WindowBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let off = WindowBounds {
            x: 2400,
            y: -200,
            width: 2200,
            height: 900,
        };
        let fitted = fit_window_to_screen(off, screen);
        assert_eq!(fitted.width, 1920);
        assert_eq!(fitted.height, 900);
        assert_eq!(fitted.x, 0);
        assert_eq!(fitted.y, 0);
    }

    #[test]
    fn persists_and_loads_minibar_anchor_pos_and_rejects_non_finite() {
        let tmp = std::env::temp_dir().join(format!(
            "wm-bar-pos-test-{}.json",
            crate::current_unix_ms()
        ));
        save_minibar_anchor_pos_to(&tmp, f64::NAN, 500.0);
        assert!(load_minibar_anchor_pos_from(&tmp).is_none());
        save_minibar_anchor_pos_to(&tmp, 960.0, 1020.0);
        let loaded = load_minibar_anchor_pos_from(&tmp).expect("saved bar_pos");
        assert!((loaded.cx - 960.0).abs() < 1e-6);
        assert!((loaded.bottom - 1020.0).abs() < 1e-6);
        let _ = std::fs::remove_file(&tmp);
    }
}
