//! Reactive state & playback controller for the Watchman Voice Help Blob (`VoiceHelpBlob.tsx` 1:1):
//! - Embedded offline catalog + TF-IDF/synonym/typo matcher (`watchman_engine::voice_help`)
//! - Pre-recorded local MP3 playback (`VoiceHelpAudioPlayer`) with live audio level (`0..1`)
//!   and sentence-synced captions (`voice_help_sentence_at`)
//! - Shared across inline Composer orbs (28px) and page-level Floating orbs (56px) so only one
//!   orb is ever visible on any page and only one clip plays at a time.

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    VoiceHelpAudioPlayer, best_voice_help_match, normalize_page_id, rank_voice_help,
    voice_help_asks_about_this_page, voice_help_catalog, voice_help_sentence_at,
};

use super::{
    AgentStudioPane, BuiltinSelection, CompanyStudioPane, DesignMode, DesignSubType, Page,
    SettingsSection, WatchmanState,
};

const AUTO_CLOSE_SECS: f64 = 5.0;

pub struct VoiceHelpState {
    pub open: bool,
    pub scope_all: bool,
    pub question: TextEdit,
    pub speaking_id: Option<String>,
    pub speaking_title: String,
    pub speaking_say: String,
    pub speaking_path: String,
    pub speaking_anchor: Option<String>,
    pub paused: bool,
    pub live_line: String,
    pub live_level: f32,
    pub menu_title: Option<String>,
    pub menu_ids: Vec<String>,
    pub suggest_ids: Vec<String>,
    pub last_page_id: String,
    pub anim_secs: f64,
    pub last_activity_secs: f64,
    pub last_question_text: String,
    pub last_scope_all: bool,
    pub eye_x: f32,
    pub eye_y: f32,
    pub orb_center: [f32; 2],
    pub orb_compact: bool,
    pub orb_hovered: bool,
    pub mouth_hovered: bool,
    pub player: VoiceHelpAudioPlayer,
}

impl Default for VoiceHelpState {
    fn default() -> Self {
        Self {
            open: false,
            scope_all: false,
            question: TextEdit::new(""),
            speaking_id: None,
            speaking_title: String::new(),
            speaking_say: String::new(),
            speaking_path: String::new(),
            speaking_anchor: None,
            paused: false,
            live_line: String::new(),
            live_level: 0.0,
            menu_title: None,
            menu_ids: Vec::new(),
            suggest_ids: Vec::new(),
            last_page_id: "composer".into(),
            anim_secs: 0.0,
            last_activity_secs: 0.0,
            last_question_text: String::new(),
            last_scope_all: false,
            eye_x: 0.0,
            eye_y: 0.0,
            orb_center: [0.0, 0.0],
            orb_compact: false,
            orb_hovered: false,
            mouth_hovered: false,
            player: VoiceHelpAudioPlayer::new(),
        }
    }
}

impl VoiceHelpState {
    pub fn is_playing(&self) -> bool {
        self.speaking_id.is_some() && !self.paused
    }

    pub fn show_popover(&self) -> bool {
        self.open || self.speaking_id.is_some() || !self.menu_ids.is_empty()
    }
}

impl WatchmanState {
    /// Maps the current Watchman page or Settings section to its exact voice-help `pageId`.
    pub fn voice_help_page_id(&self) -> &'static str {
        if self.settings_open {
            return match self.settings_section {
                SettingsSection::General => "settings/general",
                SettingsSection::Profile => "settings/profile",
                SettingsSection::Dna => "settings/dna",
                SettingsSection::Appearance => "settings/appearance",
                SettingsSection::Keybindings => "settings/keybindings",
                SettingsSection::Phones => "settings/phones",
                SettingsSection::Permissions => "settings/permissions",
                SettingsSection::Agents => "settings/agents",
                SettingsSection::Chat => "settings/chat",
                SettingsSection::Design => "settings/design",
                SettingsSection::Research => "settings/research",
                SettingsSection::Voice => "settings/voice",
                SettingsSection::Gestures => "settings/gestures",
                SettingsSection::LocalModels => "settings/local-models",
                SettingsSection::Providers => "settings/providers",
                SettingsSection::Skills => "settings/skills",
                SettingsSection::Plugins => "settings/plugins",
                SettingsSection::Guards => "settings/guards",
                SettingsSection::Rules => "settings/rules",
                SettingsSection::Account => "settings/account",
                SettingsSection::Services => "settings/services",
                SettingsSection::ProjectSites => "settings/project-sites",
                SettingsSection::ProjectSecrets => "settings/project-secrets",
                SettingsSection::Connectors => "settings/connectors",
                SettingsSection::Companies => "settings/companies",
                SettingsSection::Team => "settings/team",
                SettingsSection::Inbox => "settings/inbox",
                SettingsSection::Archive => "settings/archive",
                SettingsSection::Worktrees => "settings/worktrees",
            };
        }
        match self.page {
            Page::Workspace => match self.active_workspace_tab() {
                Some(tab)
                    if tab.is_browser_only() || tab.is_terminal_only() || tab.is_file_only() =>
                {
                    "workspace-tools"
                }
                _ => "composer",
            },
            Page::Chat => "chat",
            Page::Inbox => "inbox",
            Page::Memory => "memory",
            Page::Notes => "notes",
            Page::Automations => "automations",
            Page::Agents | Page::Company => "spaces",
            Page::Network => "network",
            Page::Design => "settings/design",
        }
    }

    /// True when the active page currently displays an inline composer Voice Help Blob, so the
    /// page-level floating orb stays hidden and no page ever renders two orbs at once.
    pub fn voice_help_has_inline_composer_orb(&self) -> bool {
        if self.settings_open {
            return false;
        }
        match self.page {
            Page::Workspace => !matches!(
                self.active_workspace_tab(),
                Some(tab)
                    if tab.is_browser_only() || tab.is_terminal_only() || tab.is_file_only()
            ),
            Page::Chat => true,
            Page::Automations => {
                matches!(self.auto.selection, Some(BuiltinSelection::Proxy(_)))
                    && !self.auto.proxy_draft.is_new
                    && self.auto.proxy_chat_open
            }
            Page::Agents => {
                self.ac.agents_coming_soon.is_none()
                    && self.ac.agent_pane == AgentStudioPane::AgentChat
            }
            Page::Company => {
                self.ac.company_coming_soon.is_none()
                    && matches!(
                        self.ac.company_pane,
                        CompanyStudioPane::Boardroom | CompanyStudioPane::DeptChat
                    )
            }
            Page::Design => {
                self.studio.design_sub_type != DesignSubType::Whiteboard
                    && self.studio.design_mode != DesignMode::Whiteboard
            }
            Page::Inbox | Page::Memory | Page::Notes | Page::Network => false,
        }
    }

    fn stop_hands_free_tts_for_voice_help(&mut self) {
        self.composer_voice.active_tts_gen = self.composer_voice.active_tts_gen.wrapping_add(1);
        self.composer_voice.active_tts_scope = None;
        self.composer_voice.active_tts_remaining.clear();
        watchman_engine::stop_speaking_now();
    }

    pub fn voice_help_toggle_open(&mut self) {
        let next = !self.voice_help.open;
        self.voice_help.open = next;
        if next {
            self.voice_help.last_activity_secs = self.voice_help.anim_secs;
        } else {
            self.voice_help.suggest_ids.clear();
            self.voice_help.menu_title = None;
            self.voice_help.menu_ids.clear();
            if self.voice_help.paused {
                self.voice_help_stop();
            }
        }
    }

    pub fn voice_help_close(&mut self) {
        self.voice_help_stop();
        self.voice_help.open = false;
        self.voice_help.menu_title = None;
        self.voice_help.menu_ids.clear();
        self.voice_help.suggest_ids.clear();
    }

    pub fn voice_help_stop(&mut self) {
        self.voice_help.player.stop();
        self.voice_help.speaking_id = None;
        self.voice_help.speaking_title.clear();
        self.voice_help.speaking_say.clear();
        self.voice_help.speaking_path.clear();
        self.voice_help.speaking_anchor = None;
        self.voice_help.paused = false;
        self.voice_help.live_line.clear();
        self.voice_help.live_level = 0.0;
    }

    pub fn voice_help_pause(&mut self) {
        if self.voice_help.speaking_id.is_none() || self.voice_help.paused {
            return;
        }
        self.voice_help.player.pause();
        self.voice_help.paused = true;
        self.voice_help.live_level = 0.0;
        self.voice_help.last_activity_secs = self.voice_help.anim_secs;
    }

    pub fn voice_help_resume(&mut self) {
        if self.voice_help.speaking_id.is_none() || !self.voice_help.paused {
            return;
        }
        self.stop_hands_free_tts_for_voice_help();
        self.voice_help.player.resume();
        self.voice_help.paused = false;
        self.voice_help.last_activity_secs = self.voice_help.anim_secs;
    }

    pub fn voice_help_toggle_mouth(&mut self, page_id: &str) {
        if self.voice_help.speaking_id.is_some() {
            if self.voice_help.paused {
                self.voice_help_resume();
            } else {
                self.voice_help_pause();
            }
            return;
        }
        let cat = voice_help_catalog();
        let entries = cat.entries_for_page(page_id);
        if let Some(summary) = entries.iter().find(|e| e.page).or_else(|| entries.first()) {
            let id = summary.id.clone();
            self.voice_help.open = true;
            self.voice_help_speak_entry(&id);
            return;
        }
        self.voice_help_toggle_open();
    }

    pub fn voice_help_speak_entry(&mut self, entry_id: &str) {
        let Some(entry) = voice_help_catalog().entry_by_id(entry_id).cloned() else {
            return;
        };
        self.stop_hands_free_tts_for_voice_help();
        self.voice_help.last_activity_secs = self.voice_help.anim_secs;
        self.voice_help.suggest_ids.clear();
        if !entry.choices.is_empty() {
            self.voice_help.menu_title = Some(entry.title.clone());
            self.voice_help.menu_ids = entry.choices.clone();
        } else if !self.voice_help.menu_ids.iter().any(|id| id == &entry.id) {
            self.voice_help.menu_title = None;
            self.voice_help.menu_ids.clear();
        }
        self.voice_help.paused = false;
        self.voice_help.speaking_id = Some(entry.id.clone());
        self.voice_help.speaking_title = entry.title.clone();
        self.voice_help.speaking_say = entry.say.clone();
        self.voice_help.speaking_path = entry.path.clone();
        self.voice_help.speaking_anchor = entry.anchor.clone();
        self.voice_help.live_line = voice_help_sentence_at(&entry.say, 0.0);
        self.voice_help.player.play(entry.id, entry.say);
    }

    pub fn voice_help_ask(&mut self, page_id: &str) {
        let q = self.voice_help.question.text.trim().to_string();
        if q.is_empty() {
            return;
        }
        let cat = voice_help_catalog();
        let norm_page = normalize_page_id(page_id);
        if voice_help_asks_about_this_page(&q)
            && let Some(summary) = cat.entries_for_page(&norm_page).into_iter().find(|e| e.page)
        {
            let id = summary.id.clone();
            self.voice_help_speak_entry(&id);
            return;
        }
        if let Some(hit) = best_voice_help_match(&q, Some(&norm_page)) {
            self.voice_help_speak_entry(&hit.entry.id);
            return;
        }

        // No confident match -> play saved `shared-noMatch.mp3` & show closest topic buttons
        let near: Vec<String> = rank_voice_help(&q, Some(&norm_page))
            .into_iter()
            .filter(|m| m.score >= 0.15)
            .take(4)
            .map(|m| m.entry.id)
            .collect();
        let fallback_ids = if !near.is_empty() {
            near
        } else {
            let here: Vec<String> = cat
                .entries_for_page(&norm_page)
                .into_iter()
                .take(4)
                .map(|e| e.id.clone())
                .collect();
            if !here.is_empty() {
                here
            } else {
                cat.entries.iter().take(4).map(|e| e.id.clone()).collect()
            }
        };
        self.stop_hands_free_tts_for_voice_help();
        self.voice_help.last_activity_secs = self.voice_help.anim_secs;
        self.voice_help.suggest_ids = fallback_ids;
        let say = cat.shared.no_match.clone();
        self.voice_help.paused = false;
        self.voice_help.speaking_id = Some("shared-noMatch".into());
        self.voice_help.speaking_title = "Closest topics".into();
        self.voice_help.speaking_say = say.clone();
        self.voice_help.speaking_path.clear();
        self.voice_help.speaking_anchor = None;
        self.voice_help.live_line = voice_help_sentence_at(&say, 0.0);
        self.voice_help.player.play("shared-noMatch".into(), say);
    }

    pub fn voice_help_jump_to_setting(&mut self, section_slug: &str) {
        let target = match section_slug {
            "general" => Some(SettingsSection::General),
            "profile" => Some(SettingsSection::Profile),
            "dna" => Some(SettingsSection::Dna),
            "appearance" => Some(SettingsSection::Appearance),
            "keybindings" => Some(SettingsSection::Keybindings),
            "phones" => Some(SettingsSection::Phones),
            "permissions" => Some(SettingsSection::Permissions),
            "agents" => Some(SettingsSection::Agents),
            "chat" => Some(SettingsSection::Chat),
            "design" => Some(SettingsSection::Design),
            "research" => Some(SettingsSection::Research),
            "voice" => Some(SettingsSection::Voice),
            "gestures" => Some(SettingsSection::Gestures),
            "local-models" => Some(SettingsSection::LocalModels),
            "providers" => Some(SettingsSection::Providers),
            "skills" => Some(SettingsSection::Skills),
            "plugins" => Some(SettingsSection::Plugins),
            "guards" => Some(SettingsSection::Guards),
            "rules" => Some(SettingsSection::Rules),
            "account" => Some(SettingsSection::Account),
            "services" => Some(SettingsSection::Services),
            "project-sites" => Some(SettingsSection::ProjectSites),
            "project-secrets" => Some(SettingsSection::ProjectSecrets),
            "connectors" => Some(SettingsSection::Connectors),
            "companies" => Some(SettingsSection::Companies),
            "team" => Some(SettingsSection::Team),
            "inbox" => Some(SettingsSection::Inbox),
            "archive" => Some(SettingsSection::Archive),
            "worktrees" => Some(SettingsSection::Worktrees),
            _ => None,
        };
        if let Some(sec) = target {
            self.open_settings(sec);
        }
    }

    /// Global window-wide cursor tracking for the Voice Help Blob's eyes (1:1 `VoiceHelpBlob.tsx`).
    /// Works when moving the pointer over ANY part of the app!
    pub fn voice_help_update_cursor(&mut self, mx: f32, my: f32) {
        let [cx, cy] = self.voice_help.orb_center;
        if cx <= 0.0 && cy <= 0.0 {
            return;
        }
        let max_travel = if self.voice_help.orb_compact {
            1.3_f32
        } else {
            2.4_f32
        };
        let dx = mx - cx;
        let dy = my - cy;
        let dist = dx.hypot(dy);
        let angle = dy.atan2(dx);
        let travel = max_travel * (dist / 140.0).min(1.0);
        self.voice_help.eye_x = angle.cos() * travel;
        self.voice_help.eye_y = angle.sin() * travel;
    }

    /// Polls live MP3 playback progress & amplitude at 60 FPS, enforces cross-audio exclusion
    /// with Hands-Free TTS, auto-closes after 5s idle when not playing, and resets transient menus on page change.
    pub fn poll_voice_help(&mut self, now_secs: f64) -> bool {
        let cur_page = self.voice_help_page_id().to_string();
        if self.voice_help.last_page_id != cur_page {
            self.voice_help.last_page_id = cur_page;
            self.voice_help.suggest_ids.clear();
            self.voice_help.menu_title = None;
            self.voice_help.menu_ids.clear();
            self.voice_help.scope_all = false;
        }

        self.voice_help.anim_secs = now_secs;

        // Track user activity (typing, scope switches, hovering) to reset the 5s auto-close timer.
        if self.voice_help.question.text != self.voice_help.last_question_text {
            self.voice_help.last_question_text = self.voice_help.question.text.clone();
            self.voice_help.last_activity_secs = now_secs;
        }
        if self.voice_help.scope_all != self.voice_help.last_scope_all {
            self.voice_help.last_scope_all = self.voice_help.scope_all;
            self.voice_help.last_activity_secs = now_secs;
        }
        if self.voice_help.orb_hovered || self.voice_help.mouth_hovered {
            self.voice_help.last_activity_secs = now_secs;
        }

        // Cross-audio exclusion: if Hands-Free TTS starts speaking, stop Voice Help MP3 immediately.
        if self.voice_help.is_playing() && watchman_engine::app::is_tts_speaking() {
            self.voice_help_stop();
            return true;
        }

        let snap = self.voice_help.player.snapshot();
        if self.voice_help.speaking_id.is_some() {
            if snap.playing {
                self.voice_help.paused = snap.paused;
                self.voice_help.live_level = snap.level;
                if !snap.paused {
                    self.voice_help.last_activity_secs = now_secs;
                }
                if !self.voice_help.speaking_say.is_empty() {
                    self.voice_help.live_line =
                        voice_help_sentence_at(&self.voice_help.speaking_say, snap.progress);
                }
            } else if snap.progress >= 0.99 || snap.active_id.is_none() {
                self.voice_help.speaking_id = None;
                self.voice_help.paused = false;
                self.voice_help.live_level = 0.0;
                self.voice_help.live_line.clear();
                self.voice_help.last_activity_secs = now_secs;
            }
            return true;
        }

        // Auto-close the Voice Help popover after 5s idle when not playing (`AUTO_CLOSE_MS = 5000`).
        if self.voice_help.open && !self.voice_help.is_playing() {
            if self.voice_help.last_activity_secs <= 0.0 {
                self.voice_help.last_activity_secs = now_secs;
            } else if now_secs - self.voice_help.last_activity_secs >= AUTO_CLOSE_SECS {
                self.voice_help.open = false;
                self.voice_help.menu_title = None;
                self.voice_help.menu_ids.clear();
                self.voice_help.suggest_ids.clear();
                return true;
            }
        }

        // Idle bobbing & morphing run 100% on the GPU shader clock (`with_clock()`), zero CPU wakeups!
        false
    }
}
