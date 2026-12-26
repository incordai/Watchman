//! Cross-platform OS permissions probe & direct OS Settings launcher
//! (`src-tauri/src/permissions.rs` + `src/features/permissions/model/permissions.ts` 1:1 port).

#![deny(unsafe_code)]

use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

use crate::app::mic::list_input_microphones;
use crate::providers::watchman_data_dir;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionCheck {
    pub id: String,
    pub label: String,
    pub why: String,
    pub required: bool,
    pub granted: bool,
    /// `"granted"` | `"denied"` | `"not_determined"` | `"not_needed"` | `"unknown"`
    pub state: String,
    /// `"prompt"` | `"open_settings"` | `"none"`
    pub next: String,
    pub detail: String,
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn can_read_documents() -> bool {
    let Some(home) = user_home_dir() else {
        return false;
    };
    let docs = home.join("Documents");
    if docs.is_dir() {
        std::fs::read_dir(&docs).is_ok()
    } else {
        watchman_data_dir().is_some_and(|p| std::fs::create_dir_all(&p).is_ok() && p.is_dir())
    }
}

/// Exact OS privacy settings URI for a permission (`src-tauri/src/permissions.rs` `settings_url`).
pub fn permission_settings_url(kind: &str) -> Option<&'static str> {
    #[cfg(target_os = "macos")]
    {
        match kind {
            "accessibility" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"),
            "screen_recording" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"),
            "microphone" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"),
            "camera" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Camera"),
            "automation" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"),
            "calendar" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars"),
            "contacts" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts"),
            "photos" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Photos"),
            "documents" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders"),
            "location" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices"),
            _ => None,
        }
    }
    #[cfg(target_os = "windows")]
    {
        match kind {
            "microphone" => Some("ms-settings:privacy-microphone"),
            "camera" => Some("ms-settings:privacy-webcam"),
            "calendar" => Some("ms-settings:privacy-calendar"),
            "contacts" => Some("ms-settings:privacy-contacts"),
            "photos" => Some("ms-settings:privacy-pictures"),
            "documents" => Some("ms-settings:privacy-documents"),
            "location" => Some("ms-settings:privacy-location"),
            _ => None,
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = kind;
        None
    }
}

/// Opens the native OS Privacy Settings page for a permission (`ms-settings:privacy-*` on Windows,
/// `x-apple.systempreferences:...` on macOS).
pub fn open_permission_settings(kind: &str) -> Result<(), String> {
    let Some(url) = permission_settings_url(kind) else {
        return Err(format!("No OS settings page is needed for '{kind}' on this platform."));
    };
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            "Start-Process -FilePath $env:WATCHMAN_OPEN_URL",
        ])
        .env("WATCHMAN_OPEN_URL", url)
        .creation_flags(0x0800_0000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
        cmd.spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = url;
        Err("Managed by XDG Desktop Portal on Linux.".into())
    }
}

#[cfg(target_os = "windows")]
fn reg_query_consent_value(key: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    let out = Command::new("reg")
        .args(["query", key, "/v", "Value"])
        .creation_flags(0x0800_0000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let trimmed = line.trim();
        if trimmed.to_ascii_lowercase().starts_with("value")
            && let Some(val) = trimmed.split_whitespace().last()
        {
            return Some(val.to_string());
        }
    }
    None
}

/// Resolves Windows' three privacy consent switches (account `HKCU`, desktop `NonPackaged`,
/// machine policy `HKLM`) matching `src-tauri/src/permissions/win.rs::consent_state`:
/// any `Deny` wins; otherwise any `Allow` grants; otherwise `None` (unknown/unset).
pub fn resolve_windows_consent_values(values: &[Option<&str>]) -> Option<&'static str> {
    let said = |word: &str| {
        values
            .iter()
            .flatten()
            .any(|v| v.eq_ignore_ascii_case(word))
    };
    if said("Deny") {
        Some("denied")
    } else if said("Allow") {
        Some("granted")
    } else {
        None
    }
}

#[cfg(target_os = "windows")]
fn win_consent_state(capability: &str) -> Option<&'static str> {
    let subkey = format!(
        r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\{capability}"
    );
    let account = reg_query_consent_value(&format!(r"HKCU\{subkey}"));
    let desktop = reg_query_consent_value(&format!(r"HKCU\{subkey}\NonPackaged"));
    let machine = reg_query_consent_value(&format!(r"HKLM\{subkey}"));
    resolve_windows_consent_values(&[account.as_deref(), desktop.as_deref(), machine.as_deref()])
}

#[cfg(not(target_os = "windows"))]
fn win_consent_state(_capability: &str) -> Option<&'static str> {
    None
}

const PERMISSION_SETUP_CLOSED_FILE: &str = "permission-setup-closed";

/// Whether the user has previously dismissed the first-run Permissions Setup dialog.
pub fn permission_setup_was_closed() -> bool {
    watchman_data_dir()
        .map(|d| d.join(PERMISSION_SETUP_CLOSED_FILE).is_file())
        .unwrap_or(false)
}

/// Records that the user completed/dismissed the first-run Permissions Setup dialog.
pub fn mark_permission_setup_closed() {
    if let Some(dir) = watchman_data_dir() {
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join(PERMISSION_SETUP_CLOSED_FILE), "1\n");
    }
}

/// True when any Required permission still needs approval (`not_determined` or `denied`).
pub fn has_missing_required_permissions(entries: &[PermissionCheck]) -> bool {
    entries
        .iter()
        .any(|e| e.required && matches!(e.state.as_str(), "not_determined" | "denied"))
}

/// Exact 1:1 port of `permissions.ts::shouldOpenPermissionSetup`:
/// opens ALWAYS when any Required permission is missing, or on first launch when any
/// permission still needs attention (`not_determined` or `denied`).
pub fn should_open_permission_setup(entries: &[PermissionCheck], closed_before: bool) -> bool {
    if has_missing_required_permissions(entries) {
        return true;
    }
    !closed_before
        && entries
            .iter()
            .any(|e| matches!(e.state.as_str(), "not_determined" | "denied"))
}

/// Exact 1:1 port of `permissions.ts::enableAllPlan`:
/// acts on every `prompt` permission in order, plus AT MOST ONE `open_settings` permission
/// so OS Settings windows don't clobber each other in a burst.
pub fn enable_all_permission_plan(entries: &[PermissionCheck]) -> Vec<String> {
    let mut plan: Vec<String> = entries
        .iter()
        .filter(|e| !e.granted && e.next == "prompt")
        .map(|e| e.id.clone())
        .collect();
    if let Some(first_settings) = entries
        .iter()
        .find(|e| !e.granted && e.next == "open_settings" && e.state != "not_needed")
    {
        plan.push(first_settings.id.clone());
    }
    plan
}

/// Only Required permissions still needing action (1:1 `enableRequiredPlan`).
pub fn enable_required_permission_plan(entries: &[PermissionCheck]) -> Vec<String> {
    let req: Vec<PermissionCheck> = entries.iter().filter(|e| e.required).cloned().collect();
    enable_all_permission_plan(&req)
}

/// Requests or opens the OS consent prompt/settings for a permission (`permission_request` 1:1).
pub fn request_permission(kind: &str) -> Result<String, String> {
    if permission_settings_url(kind).is_some() {
        open_permission_settings(kind)?;
        return Ok("opened_settings".into());
    }
    Ok("not_needed".into())
}

/// Probes all 11 Watchman OS permissions (Required first, then Optional) matching `permissions.ts`.
pub fn probe_permissions() -> Vec<PermissionCheck> {
    let win_docs = win_consent_state("documentsLibrary");
    let docs_ok = can_read_documents() && win_docs != Some("denied");
    let docs_state = match win_docs {
        Some("denied") => "denied",
        _ if docs_ok => "granted",
        _ => "denied",
    };
    let mics = list_input_microphones();
    let win_mic = win_consent_state("microphone");
    // Exact 1:1 `win.rs` / `other.rs` semantics:
    // - On Windows, OS consent registry wins (`Allow` -> `granted`, `Deny` -> `denied`); when the
    //   switch is unset, detected microphones count as `granted` while absent hardware stays
    //   `unknown` (never falsely `denied`, which would lock headless VMs inside PermissionSetup).
    // - On Linux, OS has no per-app consent switch (`not_needed`).
    let mic_state = if cfg!(windows) {
        match win_mic {
            Some(s) => s,
            None if !mics.is_empty() => "granted",
            None => "unknown",
        }
    } else if cfg!(target_os = "macos") {
        if !mics.is_empty() {
            "granted"
        } else {
            "not_determined"
        }
    } else {
        "not_needed"
    };
    let mic_ok = matches!(mic_state, "granted" | "not_needed");
    let mic_detail = if mic_ok && !mics.is_empty() {
        format!("{} microphone(s) detected", mics.len())
    } else if mic_state == "granted" {
        "Allowed in OS Privacy Settings (no microphone currently plugged in)".into()
    } else if mic_state == "unknown" {
        "No microphone detected; verify under Windows Settings › Privacy › Microphone".into()
    } else if cfg!(windows) {
        "Enable under Windows Settings › Privacy › Microphone".into()
    } else if cfg!(target_os = "macos") {
        "Enable under System Settings › Privacy & Security › Microphone".into()
    } else {
        "Managed by PipeWire / XDG Desktop Portal".into()
    };

    let os_needs_screen_acc = cfg!(target_os = "macos");
    let cap_state = |cap: &str| -> (bool, &'static str) {
        if cfg!(windows) {
            match win_consent_state(cap) {
                Some("granted") => (true, "granted"),
                Some("denied") => (false, "denied"),
                _ => (false, "not_determined"),
            }
        } else if cfg!(target_os = "macos") {
            (false, "not_determined")
        } else {
            (true, "not_needed")
        }
    };
    let (cam_ok, cam_st) = cap_state("webcam");
    let (cal_ok, cal_st) = cap_state("appointments");
    let (con_ok, con_st) = cap_state("contacts");
    let (pho_ok, pho_st) = cap_state("picturesLibrary");
    let (loc_ok, loc_st) = cap_state("location");

    let mk = |id: &str,
              label: &str,
              why: &str,
              required: bool,
              granted: bool,
              state: &str,
              next: &str,
              detail: String| PermissionCheck {
        id: id.into(),
        label: label.into(),
        why: why.into(),
        required,
        granted,
        state: state.into(),
        next: next.into(),
        detail,
    };

    vec![
        // Required
        mk(
            "documents",
            "Project Folders & Files",
            "Needed for coding, Orchestrator, and memory across Desktop, Documents, and Downloads.",
            true,
            docs_ok,
            docs_state,
            if docs_ok { "none" } else { "open_settings" },
            if docs_ok {
                "Read/write access verified".into()
            } else {
                "Allow folder access in OS Settings".into()
            },
        ),
        mk(
            "microphone",
            "Microphone",
            "Needed for voice chat, wake word, and dictation so the OS does not prompt you mid-conversation.",
            true,
            mic_ok,
            mic_state,
            if mic_ok { "none" } else { "open_settings" },
            mic_detail,
        ),
        // Optional
        mk(
            "camera",
            "Camera",
            "Lets you turn on video during Team Live and Uma Live calls.",
            false,
            cam_ok,
            cam_st,
            if cam_ok || permission_settings_url("camera").is_none() {
                "none"
            } else {
                "open_settings"
            },
            if cam_ok {
                "Camera access allowed in OS Privacy Settings".into()
            } else if cfg!(windows) {
                "Windows Settings › Privacy › Camera".into()
            } else {
                "System camera access".into()
            },
        ),
        mk(
            "accessibility",
            "Accessibility",
            "Lets an agent read and click the controls of other apps for you.",
            false,
            !os_needs_screen_acc,
            if os_needs_screen_acc { "not_determined" } else { "not_needed" },
            if os_needs_screen_acc { "open_settings" } else { "none" },
            if os_needs_screen_acc {
                "System Settings › Privacy & Security › Accessibility".into()
            } else {
                "No OS switch needed on Windows (elevated admin windows stay protected).".into()
            },
        ),
        mk(
            "screen_recording",
            "Screen Recording",
            "Lets an agent see your screen (not needed for coding or Orchestrator). Takes effect after Watchman relaunches.",
            false,
            !os_needs_screen_acc,
            if os_needs_screen_acc { "not_determined" } else { "not_needed" },
            if os_needs_screen_acc { "open_settings" } else { "none" },
            if os_needs_screen_acc {
                "System Settings › Privacy & Security › Screen Recording".into()
            } else {
                "Desktop capture allowed natively on Windows.".into()
            },
        ),
        mk(
            "automation",
            "Automation (System Events)",
            "Lets an agent control apps such as Finder through System Events.",
            false,
            !os_needs_screen_acc,
            if os_needs_screen_acc { "not_determined" } else { "not_needed" },
            if os_needs_screen_acc { "open_settings" } else { "none" },
            if os_needs_screen_acc {
                "System Settings › Privacy & Security › Automation".into()
            } else {
                "Not needed on this OS.".into()
            },
        ),
        mk(
            "calendar",
            "Calendar",
            "Lets the assistant check your schedule and book events you approve.",
            false,
            cal_ok,
            cal_st,
            if cal_ok || permission_settings_url("calendar").is_none() {
                "none"
            } else {
                "open_settings"
            },
            if cal_ok {
                "Calendar access allowed in OS Privacy Settings".into()
            } else {
                "OS Calendar privacy switch".into()
            },
        ),
        mk(
            "contacts",
            "Contacts",
            "Lets the assistant recognize known people and addresses locally without exposing raw details to cloud AI.",
            false,
            con_ok,
            con_st,
            if con_ok || permission_settings_url("contacts").is_none() {
                "none"
            } else {
                "open_settings"
            },
            if con_ok {
                "Contacts access allowed in OS Privacy Settings".into()
            } else {
                "OS Contacts privacy switch".into()
            },
        ),
        mk(
            "photos",
            "Gallery & Photos",
            "Lets the assistant attach or edit images from your gallery when you ask to post or design.",
            false,
            pho_ok,
            pho_st,
            if pho_ok || permission_settings_url("photos").is_none() {
                "none"
            } else {
                "open_settings"
            },
            if pho_ok {
                "Pictures library access allowed in OS Privacy Settings".into()
            } else {
                "OS Pictures library privacy switch".into()
            },
        ),
        mk(
            "location",
            "Location (Geo)",
            "Lets Watchman use your local region for timezone and local context.",
            false,
            loc_ok,
            loc_st,
            if loc_ok || permission_settings_url("location").is_none() {
                "none"
            } else {
                "open_settings"
            },
            if loc_ok {
                "Location services allowed in OS Privacy Settings".into()
            } else {
                "OS Location Services switch".into()
            },
        ),
        mk(
            "weather",
            "Weather & Local Context",
            "Lets the assistant include live local weather and time updates in your daily brief and chat.",
            false,
            true,
            "granted",
            "none",
            "Active via local Inagent context".into(),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_perm(id: &str, required: bool, granted: bool, state: &str, next: &str) -> PermissionCheck {
        PermissionCheck {
            id: id.into(),
            label: id.into(),
            why: String::new(),
            required,
            granted,
            state: state.into(),
            next: next.into(),
            detail: String::new(),
        }
    }

    #[test]
    fn resolves_windows_consent_deny_over_allow_precedence() {
        assert_eq!(
            resolve_windows_consent_values(&[Some("Allow"), Some("Deny"), Some("Allow")]),
            Some("denied")
        );
        assert_eq!(
            resolve_windows_consent_values(&[None, Some("Allow"), None]),
            Some("granted")
        );
        assert_eq!(resolve_windows_consent_values(&[None, None, None]), None);
    }

    #[test]
    fn evaluates_permission_setup_gate_and_enable_all_plan() {
        let missing_req = vec![
            mk_perm("documents", true, true, "granted", "none"),
            mk_perm("microphone", true, false, "denied", "open_settings"),
            mk_perm("camera", false, false, "not_determined", "open_settings"),
        ];
        // Required missing opens even if closed before
        assert!(has_missing_required_permissions(&missing_req));
        assert!(should_open_permission_setup(&missing_req, true));
        // Enable all opens at most ONE settings page
        assert_eq!(enable_all_permission_plan(&missing_req), vec!["microphone"]);
        assert_eq!(
            enable_required_permission_plan(&missing_req),
            vec!["microphone"]
        );

        let optional_only = vec![
            mk_perm("documents", true, true, "granted", "none"),
            mk_perm("microphone", true, true, "granted", "none"),
            mk_perm("camera", false, false, "not_determined", "open_settings"),
        ];
        assert!(!has_missing_required_permissions(&optional_only));
        assert!(should_open_permission_setup(&optional_only, false));
        assert!(!should_open_permission_setup(&optional_only, true));

        // Live probe must keep `granted` strictly consistent with `state`
        for p in probe_permissions() {
            assert_eq!(
                p.granted,
                matches!(p.state.as_str(), "granted" | "not_needed"),
                "inconsistent granted/state for permission {}",
                p.id
            );
        }
    }
}
