//! Reactive state, GPU pet spritesheet cache, GitHub Pet Gallery actions, and persistent
//! Settings › Appearance preferences (`SettingsAppearancePage.tsx` + `PetPicker.tsx` 1:1 port).

#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::sync::Arc;

use rune::{ColorScheme, Image, Tx, WindowBackdrop};
use watchman_engine::{
    AppearancePrefs, BUILTIN_PET_ID, GalleryPet, InstalledPet, fetch_pet_gallery,
    install_gallery_pet, list_installed_pets, load_appearance_prefs, pick_project_background_dialog,
    remove_global_chat_background, remove_installed_pet, save_appearance_prefs,
    save_global_chat_background, update_installed_pets,
};
use watchman_kit::NoticeKind;
use watchman_theme::RAVI_SPRITESHEET_WEBP;

use super::{CollapsedRailMode, DotGridMode, SCALE_CHOICES, WatchmanState};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AppearanceTab {
    #[default]
    Theme,
    Color,
    Translucency,
    Background,
    Layout,
}

impl AppearanceTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Theme => "theme",
            Self::Color => "color",
            Self::Translucency => "translucency",
            Self::Background => "background",
            Self::Layout => "layout",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "color" => Self::Color,
            "translucency" => Self::Translucency,
            "background" => Self::Background,
            "layout" => Self::Layout,
            _ => Self::Theme,
        }
    }
}

pub const CHAT_BG_EFFECTS: [(&str, &str, &str); 6] = [
    ("none", "None", "Shows the original artwork."),
    ("dither", "Dither", "Rebuilds the artwork with a dithered color palette."),
    ("ascii", "ASCII", "Recreates the artwork with colored characters on black."),
    ("halftone", "Halftone", "Recreates the artwork with colored print dots on black."),
    ("scanlines", "Scanlines", "Adds a pronounced horizontal display-line texture."),
    ("gradient-blur", "Haze", "Blurs and fades the artwork into the background below."),
];

pub struct AppearancePageState {
    pub tab: AppearanceTab,
    // Pet picker & GitHub Pet Gallery (`https://github.com/incordai/watchman-pets`)
    pub pet_id: String,
    pub pet_size: String,
    pub installed_pets: Vec<InstalledPet>,
    pub pet_sheets: HashMap<String, Image>,
    pub pet_anim_ms: u64,
    pub gallery_open: bool,
    pub gallery_loading: bool,
    pub gallery_updating: bool,
    pub gallery_pets: Vec<GalleryPet>,
    pub gallery_busy_id: Option<String>,
    pub gallery_error: Option<String>,
    pub gallery_notice: Option<String>,
    // Global Chat Background
    pub chat_bg_path: Option<String>,
    pub chat_bg_scope: String, // "empty" | "all"
    pub chat_bg_effect: String,
    pub chat_bg_empty_opacity: f32,
    pub chat_bg_session_opacity: f32,
    pub chat_bg_busy: bool,
    pub chat_bg_error: Option<String>,
    // Layout dropdown
    pub ui_scale_dd_open: bool,
}

impl Default for AppearancePageState {
    fn default() -> Self {
        Self {
            tab: AppearanceTab::Theme,
            pet_id: BUILTIN_PET_ID.into(),
            pet_size: "extra-large".into(),
            installed_pets: Vec::new(),
            pet_sheets: HashMap::new(),
            pet_anim_ms: 0,
            gallery_open: false,
            gallery_loading: false,
            gallery_updating: false,
            gallery_pets: Vec::new(),
            gallery_busy_id: None,
            gallery_error: None,
            gallery_notice: None,
            chat_bg_path: None,
            chat_bg_scope: "all".into(),
            chat_bg_effect: "none".into(),
            chat_bg_empty_opacity: 0.24,
            chat_bg_session_opacity: 0.24,
            chat_bg_busy: false,
            chat_bg_error: None,
            ui_scale_dd_open: false,
        }
    }
}

impl WatchmanState {
    /// Restores persisted Appearance & Pet preferences on startup.
    pub fn load_persisted_appearance_prefs(&mut self) {
        let p = load_appearance_prefs();
        self.appearance = match p.theme_preference.as_str() {
            "system" => ColorScheme::System,
            "light" => ColorScheme::Light,
            _ => ColorScheme::Dark,
        };
        self.accent = p.accent_index.min(6);
        self.theme_hue = p.theme_hue.clamp(0.0, 360.0);
        self.theme_saturation = p.theme_saturation.clamp(0.0, 100.0);
        self.theme_dark_lightness = p.theme_dark_lightness.clamp(0.0, 30.0);
        self.sidebar_opacity = p.sidebar_opacity.clamp(0.15, 1.0);
        self.blur_radius = p.blur_radius.clamp(1.0, 64.0);
        self.body_glass = p.body_glass;
        self.backdrop = if p.body_glass {
            WindowBackdrop::Acrylic
        } else {
            WindowBackdrop::None
        };
        self.background_dots = match p.background_dots.as_str() {
            "off" => DotGridMode::Off,
            "moving" => DotGridMode::Moving,
            _ => DotGridMode::Still,
        };
        self.collapsed_rail_mode = if p.collapsed_rail_mode == "hidden" {
            CollapsedRailMode::Hidden
        } else {
            CollapsedRailMode::Compact
        };
        self.ui_scale_idx = p.ui_scale_idx.min(SCALE_CHOICES.len().saturating_sub(1));
        self.show_excluded_files = p.show_excluded_files;

        self.app_ui.pet_id = if p.pet_id.trim().is_empty() {
            BUILTIN_PET_ID.into()
        } else {
            p.pet_id
        };
        self.app_ui.pet_size = if p.pet_size.trim().is_empty() {
            "extra-large".into()
        } else {
            p.pet_size
        };
        self.app_ui.chat_bg_path = p.chat_bg_path;
        self.app_ui.chat_bg_scope = p.chat_bg_scope;
        self.app_ui.chat_bg_effect = p.chat_bg_effect;
        self.app_ui.chat_bg_empty_opacity = p.chat_bg_empty_opacity.clamp(0.05, 0.65);
        self.app_ui.chat_bg_session_opacity = p.chat_bg_session_opacity.clamp(0.05, 0.65);
        self.app_ui.installed_pets = list_installed_pets();
    }

    pub fn persist_appearance_prefs(&self) {
        if self.app_handle.is_none() {
            return;
        }
        let prefs = AppearancePrefs {
            theme_preference: match self.appearance {
                ColorScheme::System => "system".into(),
                ColorScheme::Light => "light".into(),
                ColorScheme::Dark => "dark".into(),
            },
            accent_index: self.accent,
            pet_id: self.app_ui.pet_id.clone(),
            pet_size: self.app_ui.pet_size.clone(),
            background_dots: match self.background_dots {
                DotGridMode::Off => "off".into(),
                DotGridMode::Moving => "moving".into(),
                DotGridMode::Still => "still".into(),
            },
            theme_hue: self.theme_hue,
            theme_saturation: self.theme_saturation,
            theme_dark_lightness: self.theme_dark_lightness,
            sidebar_opacity: self.sidebar_opacity,
            blur_radius: self.blur_radius,
            body_glass: self.body_glass,
            collapsed_rail_mode: match self.collapsed_rail_mode {
                CollapsedRailMode::Hidden => "hidden".into(),
                CollapsedRailMode::Compact => "compact".into(),
            },
            ui_scale_idx: self.ui_scale_idx,
            show_excluded_files: self.show_excluded_files,
            chat_bg_path: self.app_ui.chat_bg_path.clone(),
            chat_bg_scope: self.app_ui.chat_bg_scope.clone(),
            chat_bg_effect: self.app_ui.chat_bg_effect.clone(),
            chat_bg_empty_opacity: self.app_ui.chat_bg_empty_opacity,
            chat_bg_session_opacity: self.app_ui.chat_bg_session_opacity,
        };
        let _ = save_appearance_prefs(&prefs);
    }

    /// Loads built-in Ravi + all installed GitHub pet WebP spritesheets into the GPU `ImageCache`.
    pub fn ensure_pet_sprites_loaded(&mut self) {
        let Some(cache) = self.proj.image_cache.clone() else {
            return;
        };
        if !self.app_ui.pet_sheets.contains_key(BUILTIN_PET_ID) {
            let arc: Arc<[u8]> = Arc::from(RAVI_SPRITESHEET_WEBP);
            self.app_ui
                .pet_sheets
                .insert(BUILTIN_PET_ID.into(), cache.load(arc));
        }
        for pet in &self.app_ui.installed_pets {
            if self.app_ui.pet_sheets.contains_key(&pet.id) {
                continue;
            }
            if let Ok(bytes) = std::fs::read(&pet.sheet_path) {
                let arc: Arc<[u8]> = bytes.into();
                self.app_ui.pet_sheets.insert(pet.id.clone(), cache.load(arc));
            }
        }
        // Ensure the configured global chat background (with active effect) is decoded into GPU memory on boot.
        self.ensure_chat_background_image();
    }

    pub fn refresh_installed_pets(&mut self) {
        self.app_ui.installed_pets = list_installed_pets();
        // Keep active pet valid (fallback to built-in Ravi if removed)
        let active_exists = self.app_ui.pet_id == BUILTIN_PET_ID
            || self
                .app_ui
                .installed_pets
                .iter()
                .any(|p| p.id == self.app_ui.pet_id);
        if !active_exists {
            self.app_ui.pet_id = BUILTIN_PET_ID.into();
            self.persist_appearance_prefs();
        }
        self.ensure_pet_sprites_loaded();
    }

    pub fn select_pet_id(&mut self, id: String) {
        if self.app_ui.pet_id != id {
            self.app_ui.pet_id = id;
            self.persist_appearance_prefs();
            self.play_switch_cue_if_enabled();
        }
    }

    pub fn select_pet_size(&mut self, size_id: &'static str) {
        if self.app_ui.pet_size != size_id {
            self.app_ui.pet_size = size_id.into();
            self.persist_appearance_prefs();
            self.sync_minibar_window_geometry();
        }
    }

    /// Opens the GitHub Pet Gallery (`https://github.com/incordai/watchman-pets`) and fetches `catalog.json`.
    pub fn open_pet_gallery_action(&mut self) {
        self.app_ui.gallery_open = true;
        if self.app_ui.gallery_loading {
            return;
        }
        if !self.app_ui.gallery_pets.is_empty() {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.app_ui.gallery_loading = true;
        self.app_ui.gallery_error = None;
        std::thread::spawn(move || {
            let res = fetch_pet_gallery();
            app.update_if(move |st, _| {
                st.app_ui.gallery_loading = false;
                match res {
                    Ok(pets) => {
                        st.app_ui.gallery_pets = pets;
                        st.app_ui.gallery_error = None;
                    }
                    Err(e) => st.app_ui.gallery_error = Some(e),
                }
                true
            });
        });
    }

    /// Downloads and SHA-256 verifies a pet from the GitHub Pet Gallery, then auto-closes the gallery.
    /// Topic: pet gallery
    pub fn download_gallery_pet_action(&mut self, id: String, display_name: String) {
        if self.app_ui.gallery_busy_id.is_some() {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.app_ui.gallery_busy_id = Some(id.clone());
        self.app_ui.gallery_error = None;
        self.app_ui.gallery_notice = None;
        std::thread::spawn(move || {
            let res = install_gallery_pet(&id);
            app.update_if(move |st, _| {
                st.app_ui.gallery_busy_id = None;
                match res {
                    Ok(installed) => {
                        st.app_ui.pet_sheets.remove(&installed.id);
                        st.refresh_installed_pets();
                        // Auto-close the GitHub Pet Gallery after a successful download so the newly installed pet is immediately visible.
                        st.app_ui.gallery_open = false;
                        st.app_ui.gallery_notice = Some(format!(
                            "Downloaded {} from GitHub (SHA-256 verified).",
                            installed.display_name
                        ));
                        st.push_notice(
                            NoticeKind::Success,
                            format!("Installed pet: {display_name}"),
                            Some("SHA-256 verified from github.com/incordai/watchman-pets.".into()),
                            Some("pets"),
                        );
                    }
                    Err(e) => st.app_ui.gallery_error = Some(e),
                }
                true
            });
        });
    }

    pub fn remove_gallery_pet_action(&mut self, id: String) {
        if id == BUILTIN_PET_ID || id == self.app_ui.pet_id {
            return;
        }
        if let Err(e) = remove_installed_pet(&id) {
            self.app_ui.gallery_error = Some(e);
            return;
        }
        self.app_ui.pet_sheets.remove(&id);
        self.refresh_installed_pets();
        self.app_ui.gallery_notice = Some(format!("Removed pet '{id}' from this computer."));
    }

    pub fn update_gallery_pets_action(&mut self) {
        if self.app_ui.gallery_updating {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.app_ui.gallery_updating = true;
        self.app_ui.gallery_error = None;
        std::thread::spawn(move || {
            let res = update_installed_pets();
            let catalog = fetch_pet_gallery().ok();
            app.update_if(move |st, _| {
                st.app_ui.gallery_updating = false;
                if let Some(c) = catalog {
                    st.app_ui.gallery_pets = c;
                }
                match res {
                    Ok(names) if !names.is_empty() => {
                        st.app_ui.pet_sheets.clear();
                        st.refresh_installed_pets();
                        st.app_ui.gallery_notice =
                            Some(format!("Updated pets from GitHub: {}", names.join(", ")));
                    }
                    Ok(_) => {
                        st.app_ui.gallery_notice =
                            Some("All installed pets are up to date with GitHub.".into());
                    }
                    Err(e) => st.app_ui.gallery_error = Some(e),
                }
                true
            });
        });
    }

    // ── Global Chat Background actions ───────────────────────────────────────

    /// Cache key for the active chat background path + effect pair in `proj.media_images`.
    /// Topic: chat background effects
    pub fn chat_bg_cache_key(&self) -> Option<String> {
        let path = self.app_ui.chat_bg_path.as_deref()?.trim();
        if path.is_empty() {
            return None;
        }
        let fx = self.app_ui.chat_bg_effect.trim();
        if fx.is_empty() || fx == "none" {
            Some(path.to_string())
        } else {
            Some(format!("{path}#fx={fx}"))
        }
    }

    /// Loads the configured global chat background (with active visual effect applied) into the GPU cache.
    /// Topic: chat background effects
    pub fn ensure_chat_background_image(&mut self) {
        let Some(path) = self.app_ui.chat_bg_path.clone().filter(|p| !p.trim().is_empty()) else {
            return;
        };
        let Some(key) = self.chat_bg_cache_key() else {
            return;
        };
        if self.proj.media_images.contains_key(&key) {
            return;
        }
        let Some(cache) = self.proj.image_cache.clone() else {
            return;
        };
        let fx = self.app_ui.chat_bg_effect.clone();
        if let Ok(bytes) = watchman_engine::render_chat_background_effect_bytes(&path, &fx) {
            let arc: Arc<[u8]> = bytes.into();
            let img = cache.load_scaled(arc, 2048.0, 1.0);
            self.proj.media_images.insert(key, img);
        }
    }

    /// Clears cached GPU textures associated with a chat background source path (raw and `#fx=` variants).
    /// Topic: chat background effects
    fn evict_chat_background_cache(&mut self, path: &str) {
        let prefix = format!("{path}#fx=");
        self.proj
            .media_images
            .retain(|k, _| k != path && !k.starts_with(&prefix));
    }

    /// Returns the active global chat background GPU image and opacity for Chat & Workspace panes,
    /// honoring `Show on` (`empty` vs `all`), `Empty chat visibility`, and `Session visibility`.
    /// Topic: chat background effects
    pub fn chat_background_image(&self, is_empty: bool) -> Option<(&rune::Image, f32)> {
        if self.app_ui.chat_bg_scope == "empty" && !is_empty {
            return None;
        }
        let key = self.chat_bg_cache_key()?;
        let img = self
            .proj
            .media_images
            .get(&key)
            .or_else(|| {
                self.app_ui
                    .chat_bg_path
                    .as_deref()
                    .and_then(|p| self.proj.media_images.get(p))
            })?;
        let opacity = if is_empty {
            self.app_ui.chat_bg_empty_opacity
        } else {
            self.app_ui.chat_bg_session_opacity
        }
        .clamp(0.05, 0.65);
        Some((img, opacity))
    }

    /// Applies a curated built-in wallpaper preset, refreshes its effect texture, and persists prefs.
    /// Topic: chat background effects
    pub fn apply_chat_background_preset(&mut self, preset_id: &str) {
        match watchman_engine::generate_builtin_background_preset(preset_id) {
            Ok(saved) => {
                if let Some(old) = self.app_ui.chat_bg_path.clone() {
                    self.evict_chat_background_cache(&old);
                }
                self.evict_chat_background_cache(&saved);
                self.app_ui.chat_bg_path = Some(saved);
                self.app_ui.chat_bg_error = None;
                self.ensure_chat_background_image();
                self.persist_appearance_prefs();
            }
            Err(err) => {
                self.app_ui.chat_bg_error = Some(err);
            }
        }
    }

    /// Switches the active chat background visual effect (`none`, `dither`, `ascii`, `halftone`,
    /// `scanlines`, `haze`) and renders its cached GPU texture immediately.
    /// Topic: chat background effects
    pub fn set_chat_background_effect(&mut self, effect: &str) {
        self.app_ui.chat_bg_effect = effect.to_string();
        self.ensure_chat_background_image();
        self.persist_appearance_prefs();
    }

    /// Opens a native file dialog to pick and install a custom global chat background image.
    /// Topic: chat background effects
    pub fn choose_chat_background_action(&mut self) {
        if self.app_ui.chat_bg_busy {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.app_ui.chat_bg_busy = true;
        self.app_ui.chat_bg_error = None;
        std::thread::spawn(move || {
            let picked = pick_project_background_dialog("");
            let saved = picked.map(|src| save_global_chat_background(&src));
            app.update_if(move |st, _| {
                st.app_ui.chat_bg_busy = false;
                if let Some(res) = saved {
                    match res {
                        Ok(dst) => {
                            if let Some(old) = st.app_ui.chat_bg_path.clone() {
                                st.evict_chat_background_cache(&old);
                            }
                            st.evict_chat_background_cache(&dst);
                            st.app_ui.chat_bg_path = Some(dst);
                            st.ensure_chat_background_image();
                            st.persist_appearance_prefs();
                        }
                        Err(e) => st.app_ui.chat_bg_error = Some(e),
                    }
                }
                true
            });
        });
    }

    /// Clears the global chat background image from disk, GPU cache, and appearance prefs.
    /// Topic: chat background effects
    pub fn clear_chat_background_action(&mut self) {
        if let Some(old) = self.app_ui.chat_bg_path.take() {
            self.evict_chat_background_cache(&old);
        }
        let _ = remove_global_chat_background();
        self.app_ui.chat_bg_error = None;
        self.persist_appearance_prefs();
    }

    pub fn restore_all_appearance_defaults(&mut self, tx: &mut Tx) {
        self.restore_appearance_defaults(tx);
        self.app_ui.pet_id = BUILTIN_PET_ID.into();
        self.app_ui.pet_size = "extra-large".into();
        self.app_ui.chat_bg_scope = "all".into();
        self.app_ui.chat_bg_effect = "none".into();
        self.app_ui.chat_bg_empty_opacity = 0.24;
        self.app_ui.chat_bg_session_opacity = 0.24;
        self.clear_chat_background_action();
        self.persist_appearance_prefs();
    }
}

#[cfg(test)]
mod appearance_gallery_tests {
    use crate::state::WatchmanState;

    /// Verifies opening the GitHub Pet Gallery sets `gallery_open` and toggling closes it cleanly.
    /// Topic: tests
    #[test]
    fn pet_gallery_open_and_close_state_works() {
        let mut st = WatchmanState::default();
        assert!(!st.app_ui.gallery_open);
        st.open_pet_gallery_action();
        assert!(st.app_ui.gallery_open);
        st.app_ui.gallery_open = false;
        assert!(!st.app_ui.gallery_open);
    }

    /// Verifies chat background cache keys track active visual effects and `empty` scope suppresses
    /// backgrounds on active sessions.
    /// Topic: tests
    #[test]
    fn chat_background_cache_key_and_scope_behave_correctly() {
        let mut st = WatchmanState::default();
        st.app_ui.chat_bg_path = Some("C:/tmp/bg.png".into());
        st.app_ui.chat_bg_effect = "none".into();
        assert_eq!(st.chat_bg_cache_key().as_deref(), Some("C:/tmp/bg.png"));
        st.app_ui.chat_bg_effect = "halftone".into();
        assert_eq!(
            st.chat_bg_cache_key().as_deref(),
            Some("C:/tmp/bg.png#fx=halftone")
        );
        st.app_ui.chat_bg_scope = "empty".into();
        assert!(st.chat_background_image(false).is_none());
    }
}
