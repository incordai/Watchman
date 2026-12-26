//! Persistent Watchman Appearance & Global Chat Background preferences (`appearance.ts` 1:1 port).

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AppearancePrefs {
    /// `"system"` | `"dark"` | `"light"`
    #[serde(default = "default_scheme")]
    pub theme_preference: String,
    #[serde(default)]
    pub accent_index: usize,
    #[serde(default = "default_pet_id")]
    pub pet_id: String,
    #[serde(default = "default_pet_size")]
    pub pet_size: String,
    /// `"off"` | `"still"` | `"moving"`
    #[serde(default = "default_dots")]
    pub background_dots: String,
    #[serde(default = "default_hue")]
    pub theme_hue: f32,
    #[serde(default = "default_sat")]
    pub theme_saturation: f32,
    #[serde(default = "default_lightness")]
    pub theme_dark_lightness: f32,
    #[serde(default = "default_opacity")]
    pub sidebar_opacity: f32,
    #[serde(default = "default_blur")]
    pub blur_radius: f32,
    #[serde(default = "default_true")]
    pub body_glass: bool,
    /// `"compact"` | `"hidden"`
    #[serde(default = "default_rail")]
    pub collapsed_rail_mode: String,
    #[serde(default = "default_scale_idx")]
    pub ui_scale_idx: usize,
    #[serde(default)]
    pub show_excluded_files: bool,
    #[serde(default)]
    pub chat_bg_path: Option<String>,
    /// `"empty"` | `"all"`
    #[serde(default = "default_bg_scope")]
    pub chat_bg_scope: String,
    /// `"none"` | `"dither"` | `"ascii"` | `"halftone"` | `"scanlines"` | `"gradient-blur"`
    #[serde(default = "default_bg_effect")]
    pub chat_bg_effect: String,
    #[serde(default = "default_bg_opacity")]
    pub chat_bg_empty_opacity: f32,
    #[serde(default = "default_bg_opacity")]
    pub chat_bg_session_opacity: f32,
}

fn default_scheme() -> String {
    "dark".into()
}
fn default_pet_id() -> String {
    "ravi".into()
}
fn default_pet_size() -> String {
    "extra-large".into()
}
fn default_dots() -> String {
    "still".into()
}
fn default_hue() -> f32 {
    240.0
}
fn default_sat() -> f32 {
    8.0
}
fn default_lightness() -> f32 {
    9.0
}
fn default_opacity() -> f32 {
    0.78
}
fn default_blur() -> f32 {
    18.0
}
fn default_true() -> bool {
    true
}
fn default_rail() -> String {
    "compact".into()
}
fn default_scale_idx() -> usize {
    3
}
fn default_bg_scope() -> String {
    "all".into()
}
fn default_bg_effect() -> String {
    "none".into()
}
fn default_bg_opacity() -> f32 {
    0.24
}

impl Default for AppearancePrefs {
    fn default() -> Self {
        Self {
            theme_preference: default_scheme(),
            accent_index: 0,
            pet_id: default_pet_id(),
            pet_size: default_pet_size(),
            background_dots: default_dots(),
            theme_hue: default_hue(),
            theme_saturation: default_sat(),
            theme_dark_lightness: default_lightness(),
            sidebar_opacity: default_opacity(),
            blur_radius: default_blur(),
            body_glass: true,
            collapsed_rail_mode: default_rail(),
            ui_scale_idx: default_scale_idx(),
            show_excluded_files: false,
            chat_bg_path: None,
            chat_bg_scope: default_bg_scope(),
            chat_bg_effect: default_bg_effect(),
            chat_bg_empty_opacity: default_bg_opacity(),
            chat_bg_session_opacity: default_bg_opacity(),
        }
    }
}

fn watchman_app_data_dir() -> Option<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("APPDATA"))
        .or_else(|| std::env::var_os("XDG_CONFIG_HOME"))
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|h| PathBuf::from(h).join(".config"))
        })?;
    Some(base.join("Watchman"))
}

fn appearance_prefs_path() -> Option<PathBuf> {
    Some(watchman_app_data_dir()?.join("appearance-prefs.json"))
}

pub fn load_appearance_prefs() -> AppearancePrefs {
    let Some(path) = appearance_prefs_path() else {
        return AppearancePrefs::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return AppearancePrefs::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_appearance_prefs(prefs: &AppearancePrefs) -> Result<(), String> {
    let path = appearance_prefs_path()
        .ok_or_else(|| "Could not resolve appearance preferences path.".to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

/// Copies a chosen global chat background image into local Watchman app data (`chat-background.<ext>`).
pub fn save_global_chat_background(source_path: &str) -> Result<String, String> {
    const MAX_BG_BYTES: u64 = 25 * 1024 * 1024;
    let expanded = if let Some(rest) = source_path.trim().strip_prefix("~/").or_else(|| source_path.trim().strip_prefix("~\\")) {
        std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(|h| PathBuf::from(h).join(rest))
            .unwrap_or_else(|| PathBuf::from(source_path.trim()))
    } else {
        PathBuf::from(source_path.trim())
    };
    if !expanded.is_file() {
        return Err("Selected image does not exist.".into());
    }
    let meta = fs::metadata(&expanded).map_err(|e| format!("Could not read background image: {e}"))?;
    if meta.len() > MAX_BG_BYTES {
        return Err("Background image must be 25 MB or smaller.".into());
    }
    let ext = expanded
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif"))
        .ok_or_else(|| "Unsupported image format (use PNG, JPG, WebP, or GIF).".to_string())?;
    let dir = watchman_app_data_dir()
        .ok_or_else(|| "Could not resolve Watchman app data folder.".to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("chat-background.tmp.{}.{ext}", std::process::id()));
    fs::copy(&expanded, &tmp).map_err(|e| format!("Could not copy background image: {e}"))?;
    // Remove any previous chat-background.* AFTER temp copy succeeds so re-selecting saved image never deletes source
    for old_ext in ["png", "jpg", "jpeg", "webp", "gif"] {
        let old = dir.join(format!("chat-background.{old_ext}"));
        if old.is_file() {
            let _ = fs::remove_file(old);
        }
    }
    let dst = dir.join(format!("chat-background.{ext}"));
    if let Err(e) = fs::rename(&tmp, &dst) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Could not save background image: {e}"));
    }
    Ok(dst.to_string_lossy().into_owned())
}

/// Removes the global chat background image from Watchman app data.
pub fn remove_global_chat_background() -> Result<(), String> {
    let Some(dir) = watchman_app_data_dir() else {
        return Ok(());
    };
    for ext in ["png", "jpg", "jpeg", "webp", "gif"] {
        let p = dir.join(format!("chat-background.{ext}"));
        if p.is_file() {
            let _ = fs::remove_file(p);
        }
    }
    Ok(())
}

/// Curated built-in procedural wallpapers (`BackgroundGallery.tsx` 1:1 native port).
/// `(id, label, top_left_rgb, bottom_right_rgb, glow_rgb)`
#[allow(clippy::type_complexity)]
pub const BUILTIN_BG_PRESETS: [(&str, &str, [u8; 3], [u8; 3], [u8; 3]); 5] = [
    ("aurora", "Midnight Aurora", [12, 18, 38], [8, 36, 44], [56, 189, 248]),
    ("ember", "Warm Ember", [32, 14, 18], [52, 24, 16], [249, 115, 22]),
    ("ocean", "Deep Ocean", [10, 20, 42], [16, 48, 72], [99, 102, 241]),
    ("obsidian", "Obsidian Grid", [16, 18, 22], [26, 28, 34], [148, 163, 184]),
    ("sunset", "Sunset Mist", [36, 18, 46], [62, 28, 44], [244, 114, 182]),
];

/// Renders one of the curated built-in wallpapers as a crisp 640×360 PNG directly into
/// Watchman's app data directory (`chat-background.png`) and returns its saved path.
pub fn generate_builtin_background_preset(preset_id: &str) -> Result<String, String> {
    let (_, _, c0, c1, glow) = BUILTIN_BG_PRESETS
        .iter()
        .find(|p| p.0 == preset_id)
        .copied()
        .unwrap_or(BUILTIN_BG_PRESETS[0]);
    let w = 640u32;
    let h = 360u32;
    let mut img = image::RgbImage::new(w, h);
    let is_grid = preset_id == "obsidian";
    for y in 0..h {
        let fy = y as f32 / (h - 1) as f32;
        for x in 0..w {
            let fx = x as f32 / (w - 1) as f32;
            let mix = (fx * 0.55 + fy * 0.45).clamp(0.0, 1.0);
            let dx = fx - 0.72;
            let dy = fy - 0.28;
            let radial = (1.0 - (dx * dx + dy * dy).sqrt() * 1.45).clamp(0.0, 1.0).powi(2);
            let dot = if is_grid && x % 16 == 0 && y % 16 == 0 {
                0.16
            } else {
                0.0
            };
            let mut rgb = [0u8; 3];
            for ch in 0..3 {
                let base = c0[ch] as f32 * (1.0 - mix) + c1[ch] as f32 * mix;
                let v = (base + glow[ch] as f32 * (radial * 0.42 + dot)).clamp(0.0, 255.0);
                rgb[ch] = v as u8;
            }
            img.put_pixel(x, y, image::Rgb(rgb));
        }
    }
    let dir = watchman_app_data_dir()
        .ok_or_else(|| "Could not resolve Watchman app data folder.".to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for old_ext in ["png", "jpg", "jpeg", "webp", "gif"] {
        let old = dir.join(format!("chat-background.{old_ext}"));
        if old.is_file() {
            let _ = fs::remove_file(old);
        }
    }
    let dst = dir.join("chat-background.png");
    img.save(&dst)
        .map_err(|e| format!("Failed writing preset wallpaper: {e}"))?;
    Ok(dst.to_string_lossy().into_owned())
}
