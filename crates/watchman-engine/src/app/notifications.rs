//! Cross-platform notification prefs, quiet-hours filter, and native OS notification dispatch
//! (macOS `osascript` via env vars, Windows toast, Linux `notify-send`). Zero `unsafe`.

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

use crate::providers::watchman_data_dir;

const FILE: &str = "notifications.json";
const APP_ICON_PNG: &[u8] = include_bytes!("../../assets/watchman-icon.png");
const APP_ICON_FILENAME: &str = "watchman-icon.png";
const WINDOWS_AUMID: &str = "ai.incord.watchman";

/// Materializes the embedded official Watchman PNG icon to an absolute local path inside
/// `~/.incord/watchman/watchman-icon.png` so Windows Toast, macOS notifications, and Linux
/// `notify-send` always display Watchman's real app icon (in both installed and portable runs).
pub fn ensure_notification_icon_path() -> Option<PathBuf> {
    let dir = watchman_data_dir()?;
    let path = dir.join(APP_ICON_FILENAME);
    let needs_write = fs::metadata(&path)
        .map(|m| m.len() != APP_ICON_PNG.len() as u64)
        .unwrap_or(true);
    if needs_write {
        let _ = fs::create_dir_all(&dir);
        let _ = fs::write(&path, APP_ICON_PNG);
    }
    path.is_file().then_some(path)
}

fn file_uri_for_icon(path: &std::path::Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    if raw.starts_with('/') {
        format!("file://{raw}")
    } else {
        format!("file:///{raw}")
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotificationPrefs {
    pub enabled: bool,
    pub sounds: bool,
    pub voice_alerts: bool,
    pub muted_projects: Vec<String>,
    pub quiet_hours_start: Option<u8>,
    pub quiet_hours_end: Option<u8>,
    /// Optional Unix epoch seconds until which OS notifications are temporarily muted (`NotificationMuteControl.tsx`).
    #[serde(default)]
    pub muted_until_unix: Option<i64>,
}

impl Default for NotificationPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            sounds: true,
            voice_alerts: false,
            muted_projects: Vec::new(),
            quiet_hours_start: None,
            quiet_hours_end: None,
            muted_until_unix: None,
        }
    }
}

fn prefs_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(FILE))
}

pub fn load_notification_prefs() -> NotificationPrefs {
    prefs_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_notification_prefs(prefs: &NotificationPrefs) -> Result<(), String> {
    let p = prefs_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

/// Evaluates whether a notification for `project` should fire at local `hour` (0..=23) and `now_unix`.
pub fn should_notify_at(prefs: &NotificationPrefs, project: &str, hour: u8, now_unix: i64) -> bool {
    if !prefs.enabled {
        return false;
    }
    if let Some(until) = prefs.muted_until_unix
        && until > now_unix
    {
        return false;
    }
    let proj = project.trim().to_ascii_lowercase();
    if !proj.is_empty()
        && prefs
            .muted_projects
            .iter()
            .any(|m| m.trim().eq_ignore_ascii_case(&proj))
    {
        return false;
    }
    if let (Some(start), Some(end)) = (prefs.quiet_hours_start, prefs.quiet_hours_end) {
        let in_quiet = if start <= end {
            hour >= start && hour < end
        } else {
            hour >= start || hour < end
        };
        if in_quiet {
            return false;
        }
    }
    true
}

/// Evaluates whether a notification for `project` should fire at local `hour` (0..=23).
pub fn should_notify(prefs: &NotificationPrefs, project: &str, hour: u8) -> bool {
    let now_unix = crate::current_unix_ms() / 1000;
    should_notify_at(prefs, project, hour, now_unix)
}

/// Dispatches a native OS notification with Watchman's official app icon on macOS, Windows,
/// or Linux (zero string interpolation injection, zero `unsafe`).
pub fn send_os_notification(title: &str, body: &str) -> Result<(), String> {
    let icon_path = ensure_notification_icon_path();

    #[cfg(target_os = "macos")]
    {
        let icon_str = icon_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();

        // 1. Prefer `terminal-notifier` when available (supports explicit `-appIcon` + `-sender`).
        if !icon_str.is_empty() {
            let tn = Command::new("terminal-notifier")
                .args([
                    "-title",
                    title,
                    "-message",
                    body,
                    "-sender",
                    WINDOWS_AUMID,
                    "-appIcon",
                    &icon_str,
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            if let Ok(st) = tn
                && st.success()
            {
                return Ok(());
            }
        }

        // 2. Native JXA `NSUserNotification` with Watchman app icon attached (`contentImage`).
        let jxa = r#"
ObjC.import('Foundation');
ObjC.import('AppKit');
var env = $.NSProcessInfo.processInfo.environment;
var title = ObjC.unwrap(env.objectForKey('WM_TITLE')) || 'Watchman';
var body = ObjC.unwrap(env.objectForKey('WM_BODY')) || '';
var iconPath = ObjC.unwrap(env.objectForKey('WM_ICON')) || '';
var n = $.NSUserNotification.alloc.init;
n.title = title;
n.informativeText = body;
n.soundName = $.NSUserNotificationDefaultSoundName;
if (iconPath.length > 0) {
  var img = $.NSImage.alloc.initWithContentsOfFile(iconPath);
  if (img && !img.isNil()) { n.contentImage = img; }
}
$.NSUserNotificationCenter.defaultUserNotificationCenter.deliverNotification(n);
"#;
        let jxa_st = Command::new("osascript")
            .args(["-l", "JavaScript", "-e", jxa])
            .env("WM_TITLE", title)
            .env("WM_BODY", body)
            .env("WM_ICON", &icon_str)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if let Ok(st) = jxa_st
            && st.success()
        {
            return Ok(());
        }

        // 3. Fallback AppleScript (when bundled inside Watchman.app, CFBundleIconFile supplies icon.icns).
        let st = Command::new("osascript")
            .args([
                "-e",
                "display notification (system attribute \"WM_BODY\") with title (system attribute \"WM_TITLE\")",
            ])
            .env("WM_TITLE", title)
            .env("WM_BODY", body)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| e.to_string())?;
        return if st.success() { Ok(()) } else { Err("osascript notification failed".into()) };
    }
    #[cfg(target_os = "linux")]
    {
        let mut cmd = Command::new("notify-send");
        cmd.args(["-a", "Watchman"]);
        if let Some(ref p) = icon_path {
            cmd.arg("-i").arg(p);
        }
        let st = cmd
            .args([title, body])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| e.to_string())?;
        return if st.success() { Ok(()) } else { Err("notify-send failed".into()) };
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let icon_path_str = icon_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let icon_uri = icon_path
            .as_ref()
            .map(|p| file_uri_for_icon(p))
            .unwrap_or_default();
        // Register per-user HKCU AppUserModelId with Watchman's display name & official PNG icon,
        // then dispatch a modern ToastGeneric notification with `appLogoOverride` so BOTH the toast
        // header and the notification logo show Watchman's real orange spiral icon!
        let script = r#"
$aumid = $env:WM_AUMID
$regPath = "HKCU:\Software\Classes\AppUserModelId\$aumid"
if (-not (Test-Path $regPath)) { New-Item -Path $regPath -Force > $null }
Set-ItemProperty -Path $regPath -Name 'DisplayName' -Value 'Watchman' -Force > $null
Set-ItemProperty -Path $regPath -Name 'IconBackgroundColor' -Value 'FF111114' -Force > $null
if ($env:WM_ICON_PATH -and (Test-Path $env:WM_ICON_PATH)) {
    Set-ItemProperty -Path $regPath -Name 'IconUri' -Value $env:WM_ICON_PATH -Force > $null
}
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null
$escTitle = [System.Security.SecurityElement]::Escape($env:WM_TITLE)
$escBody  = [System.Security.SecurityElement]::Escape($env:WM_BODY)
$imgTag   = ''
if ($env:WM_ICON_URI) {
    $escUri = [System.Security.SecurityElement]::Escape($env:WM_ICON_URI)
    $imgTag = "<image placement='appLogoOverride' src='$escUri'/>"
}
$xmlStr = "<toast><visual><binding template='ToastGeneric'>$imgTag<text>$escTitle</text><text>$escBody</text></binding></visual></toast>"
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($xmlStr)
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($aumid).Show($toast)
"#;
        let st = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
            .env("WM_AUMID", WINDOWS_AUMID)
            .env("WM_TITLE", title)
            .env("WM_BODY", body)
            .env("WM_ICON_PATH", &icon_path_str)
            .env("WM_ICON_URI", &icon_uri)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status()
            .map_err(|e| e.to_string())?;
        if st.success() { Ok(()) } else { Err("Windows toast failed".into()) }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        let _ = (title, body, icon_path);
        Err("Notifications are not supported on this OS.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn respects_mute_and_overnight_quiet_hours() {
        let p = NotificationPrefs {
            enabled: true,
            muted_projects: vec!["noisy".into()],
            quiet_hours_start: Some(22),
            quiet_hours_end: Some(7),
            ..Default::default()
        };
        assert!(!should_notify(&p, "Noisy", 12));
        assert!(!should_notify(&p, "app", 23));
        assert!(!should_notify(&p, "app", 6));
        assert!(should_notify(&p, "app", 10));
        let timed = NotificationPrefs {
            enabled: true,
            muted_until_unix: Some(2_000),
            ..Default::default()
        };
        assert!(!should_notify_at(&timed, "app", 10, 1_500));
        assert!(should_notify_at(&timed, "app", 10, 2_500));
        assert!(!APP_ICON_PNG.is_empty());
        assert_eq!(
            file_uri_for_icon(std::path::Path::new("C:\\Users\\test\\watchman-icon.png")),
            "file:///C:/Users/test/watchman-icon.png"
        );
    }
}
