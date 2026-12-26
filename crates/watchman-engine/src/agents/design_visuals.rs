//! 1:1 pure-Rust port of OLD Watchman's visual question cards:
//! - `questionVisuals.ts` (`swatches:`, `dark:`, `palette:`, `tag:`, `gallery: backgrounds`)
//! - `designPalette.ts` (`GET /v1/design/palette?seed=...`, cached per seed)
//! - `designBackgrounds.ts` (`GET /v1/design/backgrounds`, cached for the session)
//!
//! Fetches run off-thread on first demand so UI rendering is strictly non-blocking (0ms).

#![deny(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{fetch_design_backgrounds, fetch_design_palette};

static DESIGN_VISUALS_VER: AtomicU64 = AtomicU64::new(1);

/// Monotonic version counter bumped whenever an async `/v1/design/palette` or
/// `/v1/design/backgrounds` fetch finishes so the Rune UI knows to repaint immediately.
pub fn design_visuals_version() -> u64 {
    DESIGN_VISUALS_VER.load(Ordering::Relaxed)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PaletteSwatches {
    pub swatches: Vec<String>,
    pub dark_swatches: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageBackgroundPreset {
    pub id: String,
    pub name: String,
    /// `"light"` or `"dark"`.
    pub mode: String,
    pub base_hex: String,
    /// Up to 3 real hex color stops extracted from `base` + CSS `style` gradients.
    pub stop_hexes: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OptionVisualSpec {
    pub tag: Option<String>,
    pub swatches: Vec<String>,
    pub dark_swatches: Vec<String>,
    pub palette_seed: Option<String>,
    pub gallery_backgrounds: bool,
    pub preview_path: Option<String>,
    pub css_bg: Option<String>,
    pub clean_description: String,
}

/// Resolves a CSS Color Level 4 named color or `#hex` label to `#rrggbb` (`questionVisuals.ts::colourOfName`).
pub fn colour_of_name(label: &str) -> Option<&'static str> {
    let key: String = label
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '_' && *c != '-')
        .collect();
    match key.as_str() {
        "black" => Some("#000000"), "white" => Some("#ffffff"), "red" => Some("#ff0000"),
        "green" => Some("#008000"), "blue" => Some("#0000ff"), "yellow" => Some("#ffff00"),
        "orange" => Some("#ffa500"), "purple" => Some("#800080"), "pink" => Some("#ffc0cb"),
        "cyan" | "aqua" => Some("#00ffff"), "teal" => Some("#008080"), "navy" => Some("#000080"),
        "indigo" => Some("#4b0082"), "violet" => Some("#ee82ee"), "magenta" | "fuchsia" => Some("#ff00ff"),
        "gold" => Some("#ffd700"), "silver" => Some("#c0c0c0"), "gray" | "grey" => Some("#808080"),
        "slategray" | "slategrey" => Some("#708090"), "coral" => Some("#ff7f50"),
        "crimson" => Some("#dc143c"), "emerald" => Some("#10b981"), "amber" => Some("#f59e0b"),
        "rose" => Some("#f43f5e"), "sky" | "skyblue" => Some("#87ceeb"),
        "turquoise" => Some("#40e0d0"), "lavender" => Some("#e6e6fa"), "beige" => Some("#f5f5dc"),
        "ivory" => Some("#fffff0"), "mint" | "mintcream" => Some("#f5fffa"),
        "olive" => Some("#808000"), "maroon" => Some("#800000"), "salmon" => Some("#fa8072"),
        "chocolate" => Some("#d2691e"), "tan" => Some("#d2b48c"), "plum" => Some("#dda0dd"),
        "royalblue" => Some("#4169e1"), "steelblue" => Some("#4682b4"),
        "forestgreen" => Some("#228b22"), "seagreen" => Some("#2e8b57"),
        "midnightblue" => Some("#191970"), "lightblue" => Some("#add8e6"),
        "darkblue" => Some("#00008b"), "darkgreen" => Some("#006400"), "darkred" => Some("#8b0000"),
        "charcoal" => Some("#36454f"), "cream" => Some("#fffdd0"),
        _ => None,
    }
}

fn extract_hexes_anywhere(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() && out.len() < 8 {
        if bytes[i] == b'#' {
            let start = i;
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_hexdigit() {
                i += 1;
            }
            let tok = &raw[start..i];
            if is_valid_hex(tok) {
                let low = tok.to_ascii_lowercase();
                if !out.contains(&low) {
                    out.push(low);
                }
            }
        } else {
            i += 1;
        }
    }
    out
}

fn is_valid_hex(s: &str) -> bool {
    let t = s.trim();
    if !t.starts_with('#') {
        return false;
    }
    let hex = &t[1..];
    matches!(hex.len(), 3 | 4 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit())
}

fn parse_hex_list(raw: &str) -> Vec<String> {
    raw.split(|c: char| c.is_whitespace() || c == ',' || c == ';')
        .map(str::trim)
        .filter(|s| is_valid_hex(s))
        .map(|s| s.to_ascii_lowercase())
        .take(12)
        .collect()
}

fn parse_hex_array(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(Value::as_str)
            .filter(|s| is_valid_hex(s))
            .map(|s| s.trim().to_ascii_lowercase())
            .take(12)
            .collect(),
        Some(Value::String(s)) => parse_hex_list(s),
        _ => Vec::new(),
    }
}

fn valid_palette_seed(raw: &str) -> Option<String> {
    let seed = raw.trim().to_ascii_lowercase();
    if is_valid_hex(&seed) {
        return Some(seed);
    }
    if (2..=16).contains(&seed.len()) && seed.chars().all(|c| c.is_ascii_lowercase()) {
        return Some(seed);
    }
    None
}

/// Parses visual directives (`swatches:`, `dark:`, `palette:`, `tag:`, `gallery: backgrounds`)
/// out of an option's description, returning both the visual spec and the cleaned prose.
pub fn parse_option_visual(description: &str) -> OptionVisualSpec {
    let mut spec = OptionVisualSpec::default();
    let mut kept_lines: Vec<&str> = Vec::new();

    for line in description.lines() {
        let trimmed = line.trim();
        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            match key.as_str() {
                "swatches" => {
                    let cols = parse_hex_list(val);
                    if !cols.is_empty() {
                        spec.swatches = cols;
                        continue;
                    }
                }
                "dark" | "darkswatches" => {
                    let cols = parse_hex_list(val);
                    if !cols.is_empty() {
                        spec.dark_swatches = cols;
                        continue;
                    }
                }
                "palette" => {
                    if let Some(seed) = valid_palette_seed(val) {
                        spec.palette_seed = Some(seed);
                        continue;
                    }
                }
                "tag" => {
                    if !val.is_empty() {
                        spec.tag = Some(val.chars().take(24).collect());
                        continue;
                    }
                }
                "gallery" => {
                    if val.eq_ignore_ascii_case("backgrounds") {
                        spec.gallery_backgrounds = true;
                        continue;
                    }
                }
                "preview" => {
                    if !val.is_empty() {
                        spec.preview_path = Some(val.to_string());
                    }
                    continue;
                }
                "css" => {
                    if !val.is_empty() {
                        spec.css_bg = Some(val.to_string());
                        if spec.swatches.is_empty() {
                            let stops = extract_hexes_anywhere(val);
                            if !stops.is_empty() {
                                spec.swatches = stops;
                            }
                        }
                    }
                    continue;
                }
                _ => {}
            }
        }
        kept_lines.push(line);
    }
    spec.clean_description = kept_lines.join("\n").trim().to_string();
    spec
}

/// Same as `parse_option_visual`, falling back to a single color swatch when `label` names a
/// CSS color or `#hex` (`questionVisuals.ts::optionLook` 1:1).
pub fn parse_option_visual_with_label(label: &str, description: &str) -> OptionVisualSpec {
    let mut spec = parse_option_visual(description);
    let has_any = !spec.swatches.is_empty()
        || !spec.dark_swatches.is_empty()
        || spec.palette_seed.is_some()
        || spec.gallery_backgrounds
        || spec.preview_path.is_some();
    if !has_any {
        let trimmed = label.trim();
        if is_valid_hex(trimmed) {
            spec.swatches.push(trimmed.to_ascii_lowercase());
        } else if let Some(hex) = colour_of_name(trimmed) {
            spec.swatches.push(hex.to_string());
        }
    }
    spec
}

/// Formats light + dark page background IDs exactly as `DESIGN.md` & `design_lint.rs` expect.
pub fn format_background_picks(light_id: Option<&str>, dark_id: Option<&str>) -> String {
    let mut parts = Vec::new();
    if let Some(l) = light_id.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("page-background-light: {l}"));
    }
    if let Some(d) = dark_id.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("page-background-dark: {d}"));
    }
    parts.join(", ")
}

/// Parses `page-background-light: <id>, page-background-dark: <id>` back into `(light, dark)`.
pub fn parse_background_picks(text: &str) -> (Option<String>, Option<String>) {
    let mut light = None;
    let mut dark = None;
    for part in text.split([',', '\n']) {
        let p = part.trim();
        if let Some(rest) = p.strip_prefix("page-background-light:") {
            let id = rest.trim();
            if !id.is_empty() {
                light = Some(id.to_string());
            }
        } else if let Some(rest) = p.strip_prefix("page-background-dark:") {
            let id = rest.trim();
            if !id.is_empty() {
                dark = Some(id.to_string());
            }
        }
    }
    (light, dark)
}

static PALETTE_CACHE: LazyLock<Mutex<HashMap<String, PaletteSwatches>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static PALETTE_INFLIGHT: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

/// Returns cached swatches for `seed` from `GET /v1/design/palette?seed=...`, kicking off a
/// one-shot background fetch on cache miss (non-blocking).
pub fn cached_design_palette(seed: &str) -> Option<PaletteSwatches> {
    let norm = valid_palette_seed(seed)?;
    if let Ok(g) = PALETTE_CACHE.lock()
        && let Some(hit) = g.get(&norm)
    {
        return Some(hit.clone());
    }
    let should_fetch = PALETTE_INFLIGHT
        .lock()
        .ok()
        .is_some_and(|mut inf| inf.insert(norm.clone()));
    if should_fetch {
        std::thread::spawn(move || {
            if let Ok(v) = fetch_design_palette(&norm) {
                let mut swatches = parse_hex_array(v.get("swatches"));
                let mut dark_swatches = parse_hex_array(
                    v.get("darkSwatches").or_else(|| v.get("dark_swatches")),
                );
                if swatches.is_empty()
                    && let Some(card) = v.get("card").and_then(Value::as_str)
                {
                    let parsed = parse_option_visual(card);
                    swatches = parsed.swatches;
                    if dark_swatches.is_empty() {
                        dark_swatches = parsed.dark_swatches;
                    }
                }
                if !swatches.is_empty() {
                    if let Ok(mut c) = PALETTE_CACHE.lock() {
                        c.insert(
                            norm.clone(),
                            PaletteSwatches {
                                swatches,
                                dark_swatches,
                            },
                        );
                    }
                    DESIGN_VISUALS_VER.fetch_add(1, Ordering::Relaxed);
                }
            } else {
                crate::app_log_line("design.palette.err", &format!("seed={norm}"));
            }
            if let Ok(mut inf) = PALETTE_INFLIGHT.lock() {
                inf.remove(&norm);
            }
        });
    }
    None
}

static BACKGROUNDS_CACHE: LazyLock<Mutex<Option<Vec<PageBackgroundPreset>>>> =
    LazyLock::new(|| Mutex::new(None));
static BACKGROUNDS_INFLIGHT: LazyLock<Mutex<bool>> = LazyLock::new(|| Mutex::new(false));

fn extract_hex_stops_from_style(style: Option<&Value>, base: Option<&str>) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(b) = base.map(str::trim).filter(|s| is_valid_hex(s)) {
        out.push(b.to_ascii_lowercase());
    }
    if let Some(arr) = style.and_then(Value::as_array) {
        for pair in arr {
            let Some(val) = pair.get(1).and_then(Value::as_str) else {
                continue;
            };
            let bytes = val.as_bytes();
            let mut i = 0;
            while i < bytes.len() && out.len() < 3 {
                if bytes[i] == b'#' {
                    let start = i;
                    i += 1;
                    while i < bytes.len() && bytes[i].is_ascii_hexdigit() {
                        i += 1;
                    }
                    let token = &val[start..i];
                    if is_valid_hex(token) {
                        let low = token.to_ascii_lowercase();
                        if !out.contains(&low) {
                            out.push(low);
                        }
                    }
                } else {
                    i += 1;
                }
            }
        }
    }
    out
}

fn parse_backgrounds_json(v: &Value) -> Vec<PageBackgroundPreset> {
    let Some(arr) = v.get("backgrounds").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let id = item.get("id")?.as_str()?.trim();
            let name = item.get("name")?.as_str()?.trim();
            let mode = item.get("mode")?.as_str()?.trim();
            if id.is_empty() || name.is_empty() || (mode != "light" && mode != "dark") {
                return None;
            }
            let raw_base = item.get("base").and_then(Value::as_str);
            let stop_hexes = extract_hex_stops_from_style(item.get("style"), raw_base);
            let base = raw_base
                .map(str::trim)
                .filter(|s| is_valid_hex(s))
                .map(str::to_string)
                .or_else(|| stop_hexes.first().cloned())
                .unwrap_or_else(|| {
                    if mode == "dark" {
                        "#12141a".into()
                    } else {
                        "#f7f8fa".into()
                    }
                });
            Some(PageBackgroundPreset {
                id: id.to_string(),
                name: name.to_string(),
                mode: mode.to_string(),
                base_hex: base,
                stop_hexes,
            })
        })
        .collect()
}

/// Returns cached page background presets from `GET /v1/design/backgrounds`, fetching once in
/// the background if not loaded yet (non-blocking).
pub fn cached_design_backgrounds() -> Option<Vec<PageBackgroundPreset>> {
    if let Ok(g) = BACKGROUNDS_CACHE.lock()
        && let Some(ref list) = *g
    {
        return Some(list.clone());
    }
    let should_fetch = BACKGROUNDS_INFLIGHT.lock().ok().is_some_and(|mut busy| {
        if *busy {
            false
        } else {
            *busy = true;
            true
        }
    });
    if should_fetch {
        std::thread::spawn(|| {
            if let Ok(v) = fetch_design_backgrounds() {
                let parsed = parse_backgrounds_json(&v);
                if !parsed.is_empty()
                    && let Ok(mut c) = BACKGROUNDS_CACHE.lock()
                {
                    *c = Some(parsed);
                    DESIGN_VISUALS_VER.fetch_add(1, Ordering::Relaxed);
                }
            } else {
                crate::app_log_line("design.backgrounds.err", "GET /v1/design/backgrounds failed");
            }
            if let Ok(mut busy) = BACKGROUNDS_INFLIGHT.lock() {
                *busy = false;
            }
        });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_visual_directives_and_strips_them_from_description() {
        let desc = "Clean SaaS palette\nswatches: #0b1020 #1d4ed8 #93c5fd #f8fafc\ndark: #f8fafc #1d4ed8\npalette: calm\ntag: Palette";
        let v = parse_option_visual(desc);
        assert_eq!(v.clean_description, "Clean SaaS palette");
        assert_eq!(v.swatches, vec!["#0b1020", "#1d4ed8", "#93c5fd", "#f8fafc"]);
        assert_eq!(v.dark_swatches, vec!["#f8fafc", "#1d4ed8"]);
        assert_eq!(v.palette_seed.as_deref(), Some("calm"));
        assert_eq!(v.tag.as_deref(), Some("Palette"));
    }

    #[test]
    fn roundtrips_background_gallery_picks() {
        let formatted = format_background_picks(Some("paper-mist"), Some("obsidian-glow"));
        assert_eq!(
            formatted,
            "page-background-light: paper-mist, page-background-dark: obsidian-glow"
        );
        let (l, d) = parse_background_picks(&formatted);
        assert_eq!(l.as_deref(), Some("paper-mist"));
        assert_eq!(d.as_deref(), Some("obsidian-glow"));
    }

    #[test]
    fn parses_css_gradient_preview_and_named_color_labels() {
        let v = parse_option_visual_with_label(
            "Liquid Glass",
            "Frosted surface\ncss: linear-gradient(135deg, #0b1020, #1d4ed8)\npreview: C:/tmp/mock.png",
        );
        assert_eq!(v.clean_description, "Frosted surface");
        assert_eq!(v.preview_path.as_deref(), Some("C:/tmp/mock.png"));
        assert!(v.css_bg.as_deref().unwrap().contains("linear-gradient"));
        assert_eq!(v.swatches, vec!["#0b1020", "#1d4ed8"]);

        let named = parse_option_visual_with_label("Emerald", "Vibrant green accent");
        assert_eq!(named.swatches, vec!["#10b981"]);
    }
}
