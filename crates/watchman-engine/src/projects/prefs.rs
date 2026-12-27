//! Real persisted project appearance, mascot, logo, pinning, groups, order, and external editor
//! operations (`~/.incord/watchman/project-prefs.json` + `~/.incord/watchman/project-logos/`).

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

/// Exact 9 Watchman project palette colors from `tabGroups.ts` (`TAB_GROUP_COLORS`),
/// stored as `[H, S, L]` matching `hsl(h s% l%)`.
pub const PROJECT_COLOR_HSL: [(f32, f32, f32); 9] = [
    (210.0, 8.0, 58.0),  // 0: Default slate
    (211.0, 92.0, 62.0), // 1: Sky blue
    (12.0, 80.0, 58.0),  // 2: Coral red
    (45.0, 90.0, 55.0),  // 3: Amber gold
    (142.0, 55.0, 50.0), // 4: Emerald green
    (330.0, 70.0, 62.0), // 5: Rose pink
    (280.0, 55.0, 62.0), // 6: Violet purple
    (175.0, 55.0, 48.0), // 7: Teal cyan
    (25.0, 85.0, 58.0),  // 8: Tangerine orange
];

/// Persisted per-project appearance, sidebar organization, and workspace model/mode defaults.
/// Topic: project prefs
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ProjectAppearance {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub color_index: Option<usize>,
    #[serde(default)]
    pub custom_color: Option<String>,
    #[serde(default)]
    pub mascot: Option<String>,
    #[serde(default)]
    pub logo_path: Option<String>,
    #[serde(default)]
    pub background_path: Option<String>,
    #[serde(default)]
    pub background_opacity: Option<f32>,
    #[serde(default)]
    pub theme_accent_index: Option<usize>,
    #[serde(default)]
    pub theme_hue: Option<f32>,
    #[serde(default)]
    pub theme_saturation: Option<f32>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub muted: bool,
    /// `Some(0)` = muted until resumed; `Some(epoch_ms)` = muted until timestamp.
    #[serde(default)]
    pub muted_until_ms: Option<i64>,
    // Persisted per-project workspace composer defaults (agent, model, effort, fast mode, modes)
    // so every project maintains its own independent state across project switches, page changes,
    // and app restarts instead of sharing one global setting across all projects.
    #[serde(default)]
    pub preferred_agent: Option<String>,
    #[serde(default)]
    pub preferred_model: Option<String>,
    #[serde(default)]
    pub preferred_effort: Option<String>,
    #[serde(default)]
    pub preferred_fast_mode: Option<bool>,
    #[serde(default)]
    pub preferred_modes: Option<Vec<String>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProjectGroupRecord {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub color_index: Option<usize>,
    #[serde(default)]
    pub custom_color: Option<String>,
    #[serde(default)]
    pub mascot: Option<String>,
    #[serde(default)]
    pub collapsed: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct ProjectPrefsStore {
    #[serde(default)]
    pub projects: BTreeMap<String, ProjectAppearance>,
    #[serde(default)]
    pub groups: Vec<ProjectGroupRecord>,
    #[serde(default)]
    pub order: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExternalEditorInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub command: String,
}

/// Canonical project key (normalized forward slashes; lowercase on Windows).
pub fn normalize_project_key(path: &str) -> String {
    let norm = path.trim().replace('\\', "/").trim_end_matches('/').to_string();
    #[cfg(windows)]
    {
        norm.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        norm
    }
}

/// Deterministic fallback color index (1..9) matching `tabGroups.ts` `tabGroupColor`.
pub fn default_project_color_index(project_key: &str) -> usize {
    let mut hash: u32 = 0;
    for ch in project_key.encode_utf16() {
        hash = hash.wrapping_mul(31).wrapping_add(ch as u32);
    }
    ((hash as usize) % (PROJECT_COLOR_HSL.len() - 1)) + 1
}

/// Validates and normalizes `#RRGGBB` hex color strings.
pub fn normalize_hex_color(raw: &str) -> Option<String> {
    let clean = raw.trim().trim_start_matches('#');
    if clean.len() == 6 && clean.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(format!("#{}", clean.to_ascii_lowercase()))
    } else {
        None
    }
}

pub fn watchman_data_dir() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    Some(home.join(".incord").join("watchman"))
}

fn prefs_file_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("project-prefs.json"))
}

fn logos_dir_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("project-logos"))
}

fn backgrounds_dir_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("project-backgrounds"))
}

pub fn load_project_prefs() -> ProjectPrefsStore {
    let Some(path) = prefs_file_path() else {
        return ProjectPrefsStore::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return ProjectPrefsStore::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_project_prefs(store: &ProjectPrefsStore) -> Result<(), String> {
    let path = prefs_file_path().ok_or_else(|| "Could not resolve home directory".to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create watchman data dir: {e}"))?;
    }
    let body = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Could not serialize project prefs: {e}"))?;
    fs::write(&path, body).map_err(|e| format!("Could not write project prefs: {e}"))
}

fn fnv1a_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in input.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Opens the real native OS file picker filtered to image files (`png`, `jpg`, `jpeg`, `webp`, `gif`, `svg`, `ico`).
pub fn pick_project_logo_dialog(initial_dir: &str) -> Option<String> {
    #[cfg(windows)]
    {
        let escaped_dir = initial_dir.replace('\'', "''");
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.OpenFileDialog; \
             $d.Title = 'Choose project logo'; \
             $d.Filter = 'Images (*.png;*.jpg;*.jpeg;*.webp;*.gif;*.svg;*.ico)|*.png;*.jpg;*.jpeg;*.webp;*.gif;*.svg;*.ico|All files (*.*)|*.*'; \
             if (Test-Path '{escaped_dir}') {{ $d.InitialDirectory = '{escaped_dir}'; }}; \
             if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ Write-Output $d.FileName }}"
        );
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-STA", "-Command", &script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let out = cmd.output().ok()?;
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !picked.is_empty() && Path::new(&picked).is_file() {
            return Some(picked);
        }
        None
    }
    #[cfg(not(windows))]
    {
        let _ = initial_dir;
        None
    }
}

/// Copies a chosen logo image into `~/.incord/watchman/project-logos/<hash>.<ext>` and returns the saved path.
pub fn save_project_logo_file(project_path: &str, source_path: &str) -> Result<String, String> {
    let src = Path::new(source_path);
    if !src.is_file() {
        return Err("Selected logo file does not exist.".into());
    }
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "ico"))
        .ok_or_else(|| "Unsupported image format (use PNG, JPG, WebP, GIF, SVG, or ICO).".to_string())?;
    let dir = logos_dir_path().ok_or_else(|| "Could not resolve logos folder".to_string())?;
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create project-logos dir: {e}"))?;

    let stem = fnv1a_hex(&normalize_project_key(project_path));
    let dest = dir.join(format!("{stem}.{ext}"));
    fs::copy(src, &dest).map_err(|e| format!("Could not copy logo file: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

pub fn remove_project_logo_file(logo_path: &str) {
    let p = Path::new(logo_path);
    if let Some(dir) = logos_dir_path()
        && p.starts_with(&dir)
    {
        let _ = fs::remove_file(p);
    }
}

/// Opens the native OS image picker for a project's workspace background image.
pub fn pick_project_background_dialog(initial_dir: &str) -> Option<String> {
    #[cfg(windows)]
    {
        let escaped_dir = initial_dir.replace('\'', "''");
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.OpenFileDialog; \
             $d.Title = 'Choose project background image'; \
             $d.Filter = 'Images (*.png;*.jpg;*.jpeg;*.webp;*.gif)|*.png;*.jpg;*.jpeg;*.webp;*.gif|All files (*.*)|*.*'; \
             if (Test-Path '{escaped_dir}') {{ $d.InitialDirectory = '{escaped_dir}'; }}; \
             if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ Write-Output $d.FileName }}"
        );
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-STA", "-Command", &script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let out = cmd.output().ok()?;
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !picked.is_empty() && Path::new(&picked).is_file() {
            return Some(picked);
        }
        None
    }
    #[cfg(not(windows))]
    {
        let _ = initial_dir;
        None
    }
}

/// Copies a chosen background image into `~/.incord/watchman/project-backgrounds/<hash>.<ext>`.
pub fn save_project_background_file(
    project_path: &str,
    source_path: &str,
) -> Result<String, String> {
    let src = Path::new(source_path);
    if !src.is_file() {
        return Err("Selected background image does not exist.".into());
    }
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif"))
        .ok_or_else(|| "Unsupported background image format (use PNG, JPG, WebP, or GIF).".to_string())?;
    let dir =
        backgrounds_dir_path().ok_or_else(|| "Could not resolve backgrounds folder".to_string())?;
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Could not create project-backgrounds dir: {e}"))?;

    let stem = fnv1a_hex(&normalize_project_key(project_path));
    let dest = dir.join(format!("{stem}.{ext}"));
    fs::copy(src, &dest).map_err(|e| format!("Could not copy background image: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

pub fn remove_project_background_file(bg_path: &str) {
    let p = Path::new(bg_path);
    if let Some(dir) = backgrounds_dir_path()
        && p.starts_with(&dir)
    {
        let _ = fs::remove_file(p);
    }
}

/// Opens an external OS terminal directly inside `project_path` (`wt.exe` -> `powershell.exe` on Windows).
pub fn open_in_terminal(project_path: &str) -> Result<(), String> {
    if project_path.trim().is_empty() || !Path::new(project_path).is_dir() {
        return Err("Project folder does not exist.".into());
    }
    #[cfg(windows)]
    {
        let wt = Command::new("wt.exe")
            .args(["-d", project_path])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        if wt.is_ok() {
            return Ok(());
        }
        let escaped = project_path.replace('\'', "''");
        Command::new("powershell.exe")
            .args([
                "-NoExit",
                "-Command",
                &format!("Set-Location -LiteralPath '{escaped}'"),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Could not open terminal: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = project_path;
        Err("Open in terminal is only wired for Windows in this build.".into())
    }
}

/// Detects real installed external code editors on this machine.
pub fn detect_external_editors() -> Vec<ExternalEditorInfo> {
    let candidates: &[(&'static str, &'static str, &[&str])] = &[
        ("vscode", "VS Code", &["code.cmd", "code"]),
        ("cursor", "Cursor", &["cursor.cmd", "cursor"]),
        ("antigravity", "Antigravity", &["antigravity.cmd", "agy.cmd", "antigravity"]),
        ("windsurf", "Windsurf", &["windsurf.cmd", "windsurf"]),
        ("zed", "Zed", &["zed.exe", "zed"]),
        ("sublime", "Sublime Text", &["subl.exe", "subl"]),
    ];

    let mut found = Vec::new();
    for (id, name, bins) in candidates {
        for bin in *bins {
            let mut probe = Command::new(if cfg!(windows) { "where" } else { "which" });
            probe
                .arg(bin)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                probe.creation_flags(0x0800_0000);
            }
            if let Ok(out) = probe.output()
                && out.status.success()
            {
                let resolved = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .next()
                    .unwrap_or(bin)
                    .trim()
                    .to_string();
                if !resolved.is_empty() {
                    found.push(ExternalEditorInfo {
                        id,
                        name,
                        command: resolved,
                    });
                    break;
                }
            }
        }
    }
    found
}

/// Opens `project_path` inside the chosen external editor command.
pub fn open_in_external_editor(editor_cmd: &str, project_path: &str) -> Result<(), String> {
    let mut cmd = if cfg!(windows) && editor_cmd.to_ascii_lowercase().ends_with(".cmd") {
        let mut c = Command::new("cmd");
        c.args(["/C", editor_cmd, project_path]);
        c
    } else {
        let mut c = Command::new(editor_cmd);
        c.arg(project_path);
        c
    };
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.spawn()
        .map_err(|e| format!("Could not launch editor: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_hex_and_project_keys() {
        assert_eq!(normalize_hex_color("#FF8800").as_deref(), Some("#ff8800"));
        assert_eq!(normalize_hex_color("a1b2c3").as_deref(), Some("#a1b2c3"));
        assert_eq!(normalize_hex_color("not-hex"), None);
        let k1 = normalize_project_key(r"D:\PABNA\hindi-news-portal\");
        let k2 = normalize_project_key("D:/PABNA/hindi-news-portal");
        assert_eq!(k1, k2);
        let ci = default_project_color_index(&k1);
        assert!((1..PROJECT_COLOR_HSL.len()).contains(&ci));
    }
}
