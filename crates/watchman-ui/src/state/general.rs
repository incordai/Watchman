//! Settings › General state & live engine actions (`SettingsGeneralPage.tsx` 1:1 port).
//! Persists all General preferences to `general-prefs.json`, live-scales UI typography via
//! `watchman_theme::set_font_size_pct`, queries real `inmem` + OS TTS voices, speaks live
//! notification previews, checks GitHub releases, and runs real disconnect/uninstall previews.

#![forbid(unsafe_code)]

use rune::{TextEdit, Tx};
use watchman_engine::{
    GeneralPrefs, UninstallReport, UpdateCheckResult, check_watchman_release_update,
    disconnect_and_uninstall_report, list_engine_tts_voices, list_system_tts_voices,
    load_general_prefs, play_ui_cue, save_general_prefs, save_notification_prefs,
    speak_notification_blocking,
};
use watchman_kit::NoticeKind;
use watchman_theme::UiFontPreset;

use super::{FileTabMode, WatchmanState};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum GeneralTab {
    #[default]
    Text,
    Alerts,
    Workspace,
    About,
}

impl GeneralTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Alerts => "alerts",
            Self::Workspace => "workspace",
            Self::About => "about",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "alerts" => Self::Alerts,
            "workspace" => Self::Workspace,
            "about" => Self::About,
            _ => Self::Text,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum NotifyVoiceSource {
    #[default]
    Engine,
    System,
}

impl NotifyVoiceSource {
    pub fn id(self) -> &'static str {
        match self {
            Self::Engine => "engine",
            Self::System => "system",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Engine => "Incord voice",
            Self::System => "This computer's voices",
        }
    }
}

pub struct GeneralPageState {
    pub tab: GeneralTab,
    pub font_size_pct: i32,
    pub ui_font: UiFontPreset,
    pub ui_font_synced: bool,
    pub autosave_enabled: bool,
    pub notify_source: NotifyVoiceSource,
    pub notify_engine_voice: String,
    pub notify_system_voice: String,
    pub engine_voices: Vec<String>,
    pub engine_default_voice: String,
    pub system_voices: Vec<String>,
    pub voices_loaded: bool,
    pub voices_loading: bool,
    pub source_dd_open: bool,
    pub voice_dd_open: bool,
    pub voice_search: TextEdit,
    pub trying_voice: bool,
    pub whats_new_open: bool,
    pub update_checking: bool,
    pub update_result: Option<UpdateCheckResult>,
    pub update_error: Option<String>,
    pub uninstall_restore_originals: bool,
    pub uninstall_remove_data: bool,
    pub uninstall_busy: bool,
    pub uninstall_report: Option<UninstallReport>,
}

impl Default for GeneralPageState {
    fn default() -> Self {
        Self {
            tab: GeneralTab::Text,
            font_size_pct: 0,
            ui_font: UiFontPreset::GeistMono,
            ui_font_synced: false,
            autosave_enabled: true,
            notify_source: NotifyVoiceSource::Engine,
            notify_engine_voice: String::new(),
            notify_system_voice: String::new(),
            engine_voices: Vec::new(),
            engine_default_voice: "af_heart".into(),
            system_voices: Vec::new(),
            voices_loaded: false,
            voices_loading: false,
            source_dd_open: false,
            voice_dd_open: false,
            voice_search: TextEdit::default(),
            trying_voice: false,
            whats_new_open: false,
            update_checking: false,
            update_result: None,
            update_error: None,
            uninstall_restore_originals: true,
            uninstall_remove_data: false,
            uninstall_busy: false,
            uninstall_report: None,
        }
    }
}

impl WatchmanState {
    /// Loads persisted General settings from disk and applies live font scaling on startup.
    pub fn load_persisted_general_prefs(&mut self) {
        let p = load_general_prefs();
        self.general.font_size_pct = p.font_size_pct;
        watchman_theme::set_font_size_pct(p.font_size_pct);
        let preset = UiFontPreset::from_id(&p.ui_font);
        self.general.ui_font = preset;
        self.general.ui_font_synced = preset == UiFontPreset::GeistMono;
        // Skip mutating the process-global font during unit-test default construction so parallel
        // Rune tests never race against `font_tests::all_bundled_geist_and_pixel_fonts_*`.
        #[cfg(not(test))]
        watchman_theme::set_ui_font(preset);
        self.sounds_enabled = p.sounds_enabled;
        self.notifications_enabled = p.notifications_enabled;
        self.notify_voice = p.spoken_notifications;
        self.general.notify_source = if p.notify_source == "system" {
            NotifyVoiceSource::System
        } else {
            NotifyVoiceSource::Engine
        };
        self.general.notify_engine_voice = p.notify_engine_voice;
        self.general.notify_system_voice = p.notify_system_voice;
        self.file_tab_mode = if p.file_tab_mode == "workspace" {
            FileTabMode::NewTab
        } else {
            FileTabMode::Replace
        };
        self.tab_animations_enabled = p.tab_animations;
        self.notes_enabled = p.notes_enabled;
        self.general.autosave_enabled = p.autosave_enabled;
        self.quick_composer_enabled = p.quick_composer_enabled;
        self.live_agents_enabled = p.working_agents_enabled;
        self.close_to_tray = p.close_to_tray;
        self.minimize_to_bar = p.minimize_to_bar;
        self.host.notif_prefs.enabled = p.notifications_enabled;
        self.host.notif_prefs.sounds = p.sounds_enabled;
        self.host.notif_prefs.voice_alerts = p.spoken_notifications;
    }

    pub fn persist_general_prefs(&self) {
        let prefs = GeneralPrefs {
            font_size_pct: self.general.font_size_pct,
            ui_font: self.general.ui_font.id().into(),
            sounds_enabled: self.sounds_enabled,
            notifications_enabled: self.notifications_enabled,
            spoken_notifications: self.notify_voice,
            notify_source: self.general.notify_source.id().into(),
            notify_engine_voice: self.general.notify_engine_voice.clone(),
            notify_system_voice: self.general.notify_system_voice.clone(),
            file_tab_mode: match self.file_tab_mode {
                FileTabMode::Replace => "pane".into(),
                FileTabMode::NewTab => "workspace".into(),
            },
            tab_animations: self.tab_animations_enabled,
            notes_enabled: self.notes_enabled,
            autosave_enabled: self.general.autosave_enabled,
            quick_composer_enabled: self.quick_composer_enabled,
            working_agents_enabled: self.live_agents_enabled,
            close_to_tray: self.close_to_tray,
            minimize_to_bar: self.minimize_to_bar,
        };
        let notif = self.host.notif_prefs.clone();
        std::thread::spawn(move || {
            let _ = save_general_prefs(&prefs);
            let _ = save_notification_prefs(&notif);
        });
    }

    pub fn play_switch_cue_if_enabled(&self) {
        if self.sounds_enabled {
            play_ui_cue();
        }
    }

    pub fn set_general_tab(&mut self, tab: GeneralTab) {
        self.general.tab = tab;
        self.general.source_dd_open = false;
        self.general.voice_dd_open = false;
        if tab == GeneralTab::Alerts && !self.general.voices_loaded && !self.general.voices_loading {
            self.refresh_general_voices();
        }
    }

    /// Updates global text scale (`-50%..=+50%` step `10%`, `0%` = normal) live across Watchman.
    pub fn set_general_font_size(&mut self, value: f32) {
        let snapped = ((value / 10.0).round() as i32 * 10).clamp(-50, 50);
        if self.general.font_size_pct != snapped {
            self.general.font_size_pct = snapped;
            watchman_theme::set_font_size_pct(snapped);
            self.persist_general_prefs();
        }
    }

    /// Updates the global UI font family across all text and buttons (never changes the `"Zen Dots"` brand logo).
    pub fn set_general_ui_font(&mut self, preset: UiFontPreset, tx: &mut Tx) {
        self.general.ui_font = preset;
        self.general.ui_font_synced = true;
        watchman_theme::set_ui_font(preset);
        tx.set_font_families(preset.sans_stack(), preset.mono_stack());
        self.persist_general_prefs();
    }

    /// Fetches real `inmem` TTS engine voices + real OS Speech Synthesizer voices off-thread.
    pub fn refresh_general_voices(&mut self) {
        if self.general.voices_loading {
            return;
        }
        self.general.voices_loading = true;
        let Some(app) = self.app_handle.clone() else {
            self.general.voices_loading = false;
            self.general.voices_loaded = true;
            return;
        };
        std::thread::spawn(move || {
            let (engine_voices, engine_default) = list_engine_tts_voices();
            let system_voices = list_system_tts_voices();
            app.update_if(move |st, _| {
                st.general.engine_voices = engine_voices;
                st.general.engine_default_voice = engine_default;
                st.general.system_voices = system_voices;
                st.general.voices_loading = false;
                st.general.voices_loaded = true;
                true
            });
        });
    }

    /// Speaks the real notification preview sentence using the selected source & voice.
    pub fn try_general_notification_voice(&mut self) {
        if self.general.trying_voice {
            return;
        }
        let use_system = self.general.notify_source == NotifyVoiceSource::System;
        let voice = if use_system {
            self.general.notify_system_voice.clone()
        } else {
            self.general.notify_engine_voice.clone()
        };
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.general.trying_voice = true;
        std::thread::spawn(move || {
            let voice_opt = (!voice.trim().is_empty()).then_some(voice.as_str());
            let res = speak_notification_blocking(
                "You have a decision notification.",
                use_system,
                voice_opt,
            );
            app.update_if(move |st, _| {
                st.general.trying_voice = false;
                if let Err(err) = res {
                    st.push_notice(
                        NoticeKind::Warning,
                        "Voice preview unavailable",
                        Some(err),
                        Some("voice"),
                    );
                }
                true
            });
        });
    }

    /// Runs a real HTTP update check against Watchman's GitHub releases feed.
    pub fn check_general_updates(&mut self) {
        if self.general.update_checking {
            return;
        }
        // If an update was already discovered, open the release download page directly
        if let Some(res) = &self.general.update_result
            && res.update_available
        {
            let _ = watchman_engine::open_external_url(&res.release_url);
            return;
        }
        let current = env!("CARGO_PKG_VERSION").to_string();
        let Some(app) = self.app_handle.clone() else {
            self.general.update_result = Some(UpdateCheckResult {
                current_version: current.clone(),
                latest_version: Some(current),
                update_available: false,
                release_url: watchman_engine::WATCHMAN_RELEASES_PAGE_URL.into(),
                status_message: "You're on the latest version.".into(),
            });
            return;
        };
        self.general.update_checking = true;
        self.general.update_error = None;
        std::thread::spawn(move || {
            let res = check_watchman_release_update(&current);
            app.update_if(move |st, _| {
                st.general.update_checking = false;
                match res {
                    Ok(info) => {
                        st.general.update_result = Some(info);
                        st.general.update_error = None;
                    }
                    Err(e) => {
                        st.general.update_error = Some(e);
                    }
                }
                true
            });
        });
    }

    /// Runs a real dry-run preview or actual disconnect/uninstall cleanup report.
    pub fn run_general_uninstall(&mut self, dry_run: bool) {
        if self.general.uninstall_busy {
            return;
        }
        let restore = self.general.uninstall_restore_originals;
        let remove = self.general.uninstall_remove_data;
        let Some(app) = self.app_handle.clone() else {
            self.general.uninstall_report =
                Some(disconnect_and_uninstall_report(restore, remove, dry_run));
            return;
        };
        self.general.uninstall_busy = true;
        std::thread::spawn(move || {
            let report = disconnect_and_uninstall_report(restore, remove, dry_run);
            app.update_if(move |st, _| {
                st.general.uninstall_busy = false;
                if !dry_run {
                    st.autostart_enabled = watchman_engine::is_autostart_enabled();
                    st.host.autostart_on = st.autostart_enabled;
                }
                st.general.uninstall_report = Some(report);
                true
            });
        });
    }
}
