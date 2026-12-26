//! Phase 7 desktop shell state & actions:
//! - Quick Composer spotlight overlay (`projects/quick_composer.rs`)
//! - Watchman Live Stage & Explain Deck (`integrations/media.rs`)
//! - Cross-platform Tray & App Menu command dispatchers (`app/tray.rs`, `app/menu.rs`)

#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::sync::Arc;

use rune::{
    Live, SharedWindowSpec, TextEdit, Tx, WindowBackdrop, WindowHandle, WindowOptions,
};
use watchman_engine::app::{
    ACTIVE_DICTATION_PROMPT, LiveVoiceOptions, VoiceLiveEvent, is_ambient_stt_junk, is_filler_only,
    is_non_speech,
};
use watchman_engine::{
    LiveVoiceSession, QuickGitPopup, RecordingEntry, RunningWork, TrayAction,
    speak_text_blocking, stop_speaking_now,
};
use watchman_kit::NoticeKind;

use crate::shell::{air_catalog, air_menu, minibar};

use super::{InboxFolder, Page, SettingsSection, WatchmanState};

pub const MINIBAR_WINDOW_KEY: &str = "watchman-minibar";
pub const MINIBAR_WINDOW_TITLE: &str = "Watchman Bar";
pub const SPATIAL_HUD_WINDOW_KEY: &str = "watchman-spatial-hud";
pub const SPATIAL_HUD_WINDOW_TITLE: &str = "Watchman Air Menu";
pub const MINIBAR_W: f32 = 330.0;
pub const MINIBAR_AIR_W: f32 = 428.0;
pub const MINIBAR_H: f32 = 52.0;
pub const MINIBAR_VOICE_H: f32 = 200.0;
pub const MINIBAR_BOTTOM_GAP: f32 = 28.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LiveOverlayTab {
    #[default]
    LiveStage,
    ExplainDeck,
}

pub struct ShellPhase7State {
    // Quick Composer spotlight
    pub quick_composer_open: bool,
    pub quick_composer_window: Option<WindowHandle>,
    pub quick_prompt: TextEdit,
    pub quick_git: Option<QuickGitPopup>,
    pub quick_git_popup_open: bool,
    pub quick_last_capture: Option<String>,
    // Offscreen CDP rendered note widget PNG cache (`widget_hash -> png_path`, BLK-05)
    pub note_widget_pngs: HashMap<String, String>,
    // Live Stage & Inline OrchestratorIntro (`SpokenDeck.tsx` + `OrchestratorIntro.tsx` 1:1)
    pub live_modal_open: bool,
    pub live_tab: LiveOverlayTab,
    pub explain_slide: usize,
    pub orch_intro_dismissed: bool,
    pub intro_playing: bool,
    pub intro_paused: bool,
    pub intro_stage: usize,
    pub intro_gap_until_secs: f64,
    pub intro_player: watchman_engine::VoiceHelpAudioPlayer,
    pub intro_dot_field: crate::pages::explain_dot_field::ExplainDotField,
    pub intro_space_w: f32,
    pub intro_space_h: f32,
    pub prompt_outline_selected_turn: Option<u64>,
    pub prompt_outline_hovered_turn: Option<u64>,
    pub explain_card_slides: HashMap<u64, usize>,
    pub recordings: Vec<RecordingEntry>,
    pub last_live_frame: Option<String>,
    // MiniBar, Spatial Air Menu, GPU Globe & Voice Avatar Stage
    pub minibar_open: bool,
    pub main_hidden_to_bar: bool,
    pub bar_pet_visible: bool,
    /// Exact 1:1 `barPet.ts` (`BarPetMotion`) physics driven by MiniBar's own `poll()`.
    pub bar_pet_along: f32,
    pub bar_pet_facing: i8,
    pub bar_pet_jumping_ms: Option<f32>,
    pub bar_pet_next_jump_ms: f32,
    pub bar_pet_last_secs: f64,
    pub bar_pet_rng: u64,
    pub bar_voice_active: bool,
    pub bar_voice_muted: bool,
    pub minibar_screen_pos: (f32, f32),
    pub last_minibar_size: (f32, f32),
    pub minibar_window: Option<WindowHandle>,
    pub air_menu_open: bool,
    pub air_desktop: crate::shell::air_desktop::AirDesktopState,
    pub air_hud_window: Option<WindowHandle>,
    pub air_hud_paused: bool,
    pub air_hud_customize_open: bool,
    pub air_hud_active_tile: Option<String>,
    pub air_hud_sub_cycle_idx: usize,
    pub air_blob_entered: bool,
    pub last_zorder_enforce_secs: f64,
    pub air_tts_speaking: bool,
    pub air_hud_status: String,
    pub air_hud_left_ids: Vec<String>,
    pub air_hud_right_ids: Vec<String>,
    pub air_voice_level: Live<f32>,
    pub air_voice_speaking: bool,
    pub air_voice_last_transcript: String,
    pub air_voice_session: Option<LiveVoiceSession>,
    pub gestures_enabled: bool,
    pub gestures_dwell_ms: u32,
    pub gesture_tracker: Option<watchman_engine::GestureTrackerHandle>,
    pub gesture_last_label: String,
    pub voice_stage_open: bool,
    pub voice_pulse_step: u32,
    pub globe_yaw: f32,
    pub globe_pitch: f32,
}

impl Default for ShellPhase7State {
    fn default() -> Self {
        Self {
            quick_composer_open: false,
            quick_composer_window: None,
            quick_prompt: TextEdit::new(""),
            quick_git: None,
            quick_git_popup_open: false,
            quick_last_capture: None,
            note_widget_pngs: HashMap::new(),
            live_modal_open: false,
            live_tab: LiveOverlayTab::LiveStage,
            explain_slide: 0,
            orch_intro_dismissed: false,
            intro_playing: false,
            intro_paused: false,
            intro_stage: 0,
            intro_gap_until_secs: 0.0,
            intro_player: watchman_engine::VoiceHelpAudioPlayer::new(),
            intro_dot_field: crate::pages::explain_dot_field::ExplainDotField::new(),
            intro_space_w: 0.0,
            intro_space_h: 0.0,
            prompt_outline_selected_turn: None,
            prompt_outline_hovered_turn: None,
            explain_card_slides: HashMap::new(),
            recordings: Vec::new(),
            last_live_frame: None,
            minibar_open: false,
            main_hidden_to_bar: false,
            bar_pet_visible: true,
            bar_pet_along: 0.0,
            bar_pet_facing: 1,
            bar_pet_jumping_ms: None,
            bar_pet_next_jump_ms: 4200.0,
            bar_pet_last_secs: 0.0,
            bar_pet_rng: 0x9e37_79b9_7f4a_7c15,
            bar_voice_active: false,
            bar_voice_muted: false,
            minibar_screen_pos: (0.0, 0.0),
            last_minibar_size: (0.0, 0.0),
            minibar_window: None,
            air_menu_open: false,
            air_desktop: crate::shell::air_desktop::AirDesktopState::default(),
            air_hud_window: None,
            air_hud_paused: false,
            air_hud_customize_open: false,
            air_hud_active_tile: None,
            air_hud_sub_cycle_idx: 0,
            air_blob_entered: false,
            last_zorder_enforce_secs: 0.0,
            air_tts_speaking: false,
            air_hud_status: "Select any tile on the Left or Right arc — Esc to close".into(),
            air_hud_left_ids: air_catalog::DEFAULT_LEFT_IDS
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
            air_hud_right_ids: air_catalog::DEFAULT_RIGHT_IDS
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
            air_voice_level: Live::new(0.0),
            air_voice_speaking: false,
            air_voice_last_transcript: String::new(),
            air_voice_session: None,
            gestures_enabled: true,
            gestures_dwell_ms: 650,
            gesture_tracker: None,
            gesture_last_label: String::new(),
            voice_stage_open: false,
            voice_pulse_step: 0,
            globe_yaw: 0.35,
            globe_pitch: 0.25,
        }
    }
}

impl WatchmanState {
    pub fn open_quick_composer(&mut self) {
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        self.phase7.quick_git = if cwd.is_empty() {
            None
        } else {
            Some(watchman_engine::quick_git_summary(&cwd))
        };
        self.phase7.quick_composer_open = true;
        crate::shell::quick_composer::open_standalone_window(self);
    }

    pub fn close_quick_composer(&mut self) {
        self.phase7.quick_composer_open = false;
        self.phase7.quick_git_popup_open = false;
        crate::shell::quick_composer::close_standalone_window(self);
    }

    pub fn send_quick_composer_to_session(&mut self) {
        let txt = self.phase7.quick_prompt.text.trim().to_string();
        let shot = self.phase7.quick_last_capture.clone();
        if txt.is_empty() && shot.is_none() {
            return;
        }
        if self.cloud_sync_blocking_work().is_some() {
            self.push_notice(
                NoticeKind::Warning,
                "Waiting for cloud sync",
                Some("Your quick prompt is kept until cloud sync finishes.".into()),
                Some("quick-composer"),
            );
            return;
        }
        let saved_draft = self.session_input.clone();
        let prev_att_len = self.session_attachments.len();
        if let Some(ref p) = shot {
            self.attach_session_image("Quick Screenshot", p.clone());
        }
        let prompt = if txt.is_empty() {
            "Look at this captured screenshot.".to_string()
        } else {
            txt.clone()
        };
        self.session_input = TextEdit::new(prompt);
        self.navigate(Page::Workspace);
        let before_turns = self
            .sessions
            .get(self.active_session)
            .map(|s| s.turns.len())
            .unwrap_or(0);
        self.send_session_turn();
        let after_turns = self
            .sessions
            .get(self.active_session)
            .map(|s| s.turns.len())
            .unwrap_or(0);
        if after_turns > before_turns {
            self.phase7.quick_prompt = TextEdit::new("");
            self.phase7.quick_last_capture = None;
            self.close_quick_composer();
            if let Some(ref h) = self.app_handle {
                h.open();
            }
            if !saved_draft.text.trim().is_empty() && self.session_input.text.is_empty() {
                self.session_input = saved_draft;
            }
        } else {
            // Turn did not dispatch (e.g. blank project gate opened NewProjectDialog): restore the
            // user's existing session draft & attachments without losing the quick composer draft.
            self.session_input = saved_draft;
            self.session_attachments.truncate(prev_att_len);
            if let Some(ref h) = self.app_handle {
                h.open();
            }
        }
    }

    pub fn save_quick_composer_as_note(&mut self) {
        let txt = self.phase7.quick_prompt.text.trim().to_string();
        if txt.is_empty() {
            return;
        }
        let title: String = txt.lines().next().unwrap_or("Quick Note").chars().take(64).collect();
        match watchman_engine::deliver_quick_note(&title, &txt) {
            Ok(_) => {
                self.host.notes = watchman_engine::load_notes();
                self.phase7.quick_prompt = TextEdit::new("");
                self.close_quick_composer();
                self.push_notice(
                    NoticeKind::Success,
                    "Quick note saved",
                    Some(title),
                    Some("quick-composer"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Quick note failed",
                Some(e),
                Some("quick-composer"),
            ),
        }
    }

    pub fn capture_quick_screenshot_action(&mut self) {
        match watchman_engine::capture_quick_screenshot() {
            Ok(path) => {
                let p_str = path.display().to_string();
                self.ensure_media_image(&p_str);
                self.phase7.quick_last_capture = Some(p_str.clone());
                self.push_notice(
                    NoticeKind::Success,
                    "Screen captured",
                    Some(p_str),
                    Some("quick-composer"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Screen capture failed",
                Some(e),
                Some("quick-composer"),
            ),
        }
    }

    pub fn paste_quick_clipboard_image(&mut self) {
        static QC_CLIP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let save_clip = || -> Result<Option<String>, String> {
            let Some(bytes) = watchman_engine::read_clipboard_image_png()? else {
                return Ok(None);
            };
            if bytes.is_empty() {
                return Ok(None);
            }
            let seq = QC_CLIP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "watchman-qc-clip-{}-{}-{}.png",
                std::process::id(),
                seq,
                watchman_engine::current_unix_ms()
            ));
            std::fs::write(&path, bytes).map_err(|e| format!("Clipboard image save failed: {e}"))?;
            Ok(Some(path.display().to_string()))
        };
        if let Some(handle) = self.app_handle.clone() {
            let _ = rune::task::spawn("watchman-qc-clip-paste", move || {
                let res = save_clip();
                handle.update_if(move |s, _| {
                    match res {
                        Ok(Some(p_str)) => {
                            s.ensure_media_image(&p_str);
                            s.phase7.quick_last_capture = Some(p_str.clone());
                            s.push_notice(
                                NoticeKind::Success,
                                "Attached clipboard image",
                                Some(p_str),
                                Some("quick-composer"),
                            );
                        }
                        Ok(None) => s.push_notice(
                            NoticeKind::Info,
                            "No image in clipboard",
                            None,
                            Some("quick-composer"),
                        ),
                        Err(e) => s.push_notice(
                            NoticeKind::Error,
                            "Clipboard read failed",
                            Some(e),
                            Some("quick-composer"),
                        ),
                    }
                    true
                });
            });
            return;
        }
        match save_clip() {
            Ok(Some(p_str)) => {
                self.ensure_media_image(&p_str);
                self.phase7.quick_last_capture = Some(p_str.clone());
                self.push_notice(
                    NoticeKind::Success,
                    "Attached clipboard image",
                    Some(p_str),
                    Some("quick-composer"),
                );
            }
            Ok(None) => self.push_notice(
                NoticeKind::Info,
                "No image in clipboard",
                None,
                Some("quick-composer"),
            ),
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Clipboard read failed",
                Some(e),
                Some("quick-composer"),
            ),
        }
    }

    pub fn cycle_quick_composer_project(&mut self) {
        let visible: Vec<usize> = self
            .engine
            .projects
            .iter()
            .enumerate()
            .filter(|(_, p)| !self.is_project_archived(&p.path))
            .map(|(i, _)| i)
            .collect();
        if visible.len() <= 1 {
            return;
        }
        let cur_pos = visible
            .iter()
            .position(|&i| i == self.active_project)
            .unwrap_or(0);
        let next_idx = visible[(cur_pos + 1) % visible.len()];
        self.select_project(next_idx);
        if let Some(p) = self.current_project() {
            let cwd = p.path.clone();
            self.phase7.quick_git = Some(watchman_engine::quick_git_summary(&cwd));
        }
    }

    pub fn cycle_quick_composer_agent(&mut self) {
        const HARNESSES: [&str; 6] = ["claude", "codex", "antigravity", "opencode", "grok", "copilot"];
        if let Some(sess) = self.sessions.get_mut(self.active_session) {
            let cur = watchman_engine::normalize_provider_id(&sess.agent);
            let idx = HARNESSES.iter().position(|h| *h == cur).unwrap_or(0);
            let next = HARNESSES[(idx + 1) % HARNESSES.len()];
            sess.agent = next.to_string();
        }
    }

    /// Renders a Note ```` ```widget ```` HTML block via an isolated one-shot headless Chromium
    /// process (fresh empty temp profile + strict `default-src 'none'` CSP — zero script execution,
    /// zero network access, zero access to Watchman's authenticated browser daemon) into a cached
    /// PNG for native `rune::Pixels` GPU display (`BLK-05`).
    pub fn render_note_widget_via_cdp(&mut self, widget_key: String, html: String) {
        let cache_dir = std::env::temp_dir().join("watchman-note-widgets");
        let _ = std::fs::create_dir_all(&cache_dir);
        let html_path = cache_dir.join(format!("{widget_key}.html"));
        let png_path = cache_dir.join(format!("{widget_key}.png"));
        let csp_meta = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:;\">";
        // Case-insensitive `<script` / `</script>` neutralization alongside strict `default-src 'none'` CSP.
        let mut sanitized = String::with_capacity(html.len());
        let mut rest = html.as_str();
        while !rest.is_empty() {
            let low = rest.to_ascii_lowercase();
            if let Some(pos) = low.find("<script") {
                sanitized.push_str(&rest[..pos]);
                let after = &rest[pos..];
                let after_low = &low[pos..];
                if let Some(end_tag) = after_low.find("</script>") {
                    rest = &after[end_tag + 9..];
                } else {
                    break;
                }
            } else {
                sanitized.push_str(rest);
                break;
            }
        }
        let wrapped = format!(
            "<!doctype html><html><head><meta charset=\"utf-8\">{csp_meta}\
             <style>body{{margin:0;padding:14px;background:#14161a;color:#e7e9ee;font-family:system-ui,sans-serif;}}</style>\
             </head><body>{sanitized}</body></html>"
        );
        if let Err(e) = std::fs::write(&html_path, wrapped) {
            self.push_notice(
                NoticeKind::Error,
                "Widget render failed",
                Some(e.to_string()),
                Some("notes"),
            );
            return;
        }
        let norm_path = html_path.to_string_lossy().replace('\\', "/");
        let trimmed = norm_path.trim_start_matches('/');
        let mut encoded = String::with_capacity(trimmed.len() + 24);
        for b in trimmed.bytes() {
            let safe = b.is_ascii_alphanumeric()
                || matches!(b, b'/' | b'-' | b'_' | b'.' | b'~' | b':');
            if safe {
                encoded.push(b as char);
            } else {
                use std::fmt::Write as _;
                let _ = write!(encoded, "%{b:02X}");
            }
        }
        let file_url = format!("file:///{encoded}");
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        static WIDGET_PROFILE_SEQ: std::sync::atomic::AtomicU64 =
            std::sync::atomic::AtomicU64::new(1);
        let seq = WIDGET_PROFILE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let _ = rune::task::spawn("watchman-note-widget-cdp", move || {
            let res: Result<String, String> = (|| {
                let bin = watchman_browser::discover_chromium_bin().ok_or_else(|| {
                    "Chromium/Edge/Chrome binary not found for offscreen widget render.".to_string()
                })?;
                let profile_dir = std::env::temp_dir().join(format!(
                    "watchman-widget-iso-{}-{}-{}",
                    std::process::id(),
                    seq,
                    watchman_engine::current_unix_ms()
                ));
                let _ = std::fs::create_dir_all(&profile_dir);
                let mut cmd = std::process::Command::new(&bin);
                cmd.args([
                    "--headless=new",
                    "--disable-gpu",
                    "--no-first-run",
                    "--disable-extensions",
                    "--disable-background-networking",
                    "--disable-sync",
                    "--blink-settings=scriptEnabled=false",
                    "--window-size=860,420",
                    &format!("--user-data-dir={}", profile_dir.display()),
                    &format!("--screenshot={}", png_path.display()),
                    &file_url,
                ])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x0800_0000);
                }
                let status = cmd
                    .status()
                    .map_err(|e| format!("Failed running isolated Chromium widget render: {e}"));
                let _ = std::fs::remove_dir_all(&profile_dir);
                let status = status?;
                if !status.success() || !png_path.is_file() {
                    return Err("Isolated headless Chromium did not produce widget PNG.".into());
                }
                Ok(png_path.display().to_string())
            })();
            handle.update_if(move |s, _| {
                match res {
                    Ok(path) => {
                        s.ensure_media_image(&path);
                        s.phase7.note_widget_pngs.insert(widget_key, path);
                    }
                    Err(e) => {
                        s.push_notice(
                            NoticeKind::Warning,
                            "Widget preview unavailable",
                            Some(e),
                            Some("notes"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn open_live_stage(&mut self, tab: LiveOverlayTab) {
        self.phase7.live_tab = tab;
        self.phase7.recordings = watchman_engine::list_recordings();
        self.phase7.live_modal_open = true;
    }

    fn sync_intro_dot_field_scene(&mut self, snap: bool) {
        let deck = crate::pages::explain_deck::orchestrator_deck();
        if deck.slides.is_empty() {
            return;
        }
        let idx = self.phase7.explain_slide % deck.slides.len();
        let slide = &deck.slides[idx];
        let stage = self
            .phase7
            .intro_stage
            .min(slide.parts.len().saturating_sub(1));
        let frame = slide
            .parts
            .get(stage)
            .map(|p| p.frame.as_str())
            .or_else(|| slide.scenes.keys().next().map(String::as_str));
        let Some(frame) = frame else {
            return;
        };
        let Some(scene) = slide.scenes.get(frame) else {
            return;
        };
        let scene_id = format!("decks/watchman-orchestrator/{}/{frame}", slide.id);
        self.phase7.intro_dot_field.show(&scene_id, scene, snap);
    }

    pub fn intro_start_slide(&mut self, slide_idx: usize) {
        let deck = crate::pages::explain_deck::orchestrator_deck();
        if deck.slides.is_empty() {
            return;
        }
        let idx = slide_idx % deck.slides.len();
        let slide = &deck.slides[idx];
        let dur = crate::pages::explain_deck::orchestrator_cues()
            .get(&slide.id)
            .map(|c| c.duration)
            .filter(|d| *d > 0.5)
            .unwrap_or(10.0);
        self.phase7.explain_slide = idx;
        self.phase7.intro_stage = 0;
        self.phase7.intro_playing = true;
        self.phase7.intro_paused = false;
        self.phase7.intro_gap_until_secs = 0.0;
        self.sync_intro_dot_field_scene(false);
        self.phase7
            .intro_player
            .play_deck_slide("watchman-orchestrator", slide.id.clone(), dur);
    }

    pub fn intro_toggle_play(&mut self) {
        if self.phase7.intro_playing && !self.phase7.intro_paused {
            self.phase7.intro_player.pause();
            self.phase7.intro_paused = true;
            return;
        }
        if self.phase7.intro_playing && self.phase7.intro_paused {
            let snap = self.phase7.intro_player.snapshot();
            if snap.playing {
                self.phase7.intro_player.resume();
                self.phase7.intro_paused = false;
                return;
            }
        }
        let idx = self.phase7.explain_slide;
        self.intro_start_slide(idx);
    }

    pub fn intro_dismiss(&mut self) {
        self.phase7.intro_player.stop();
        self.phase7.intro_playing = false;
        self.phase7.intro_paused = false;
        self.phase7.intro_gap_until_secs = 0.0;
        self.phase7.intro_dot_field.set_pointer(None);
        self.phase7.orch_intro_dismissed = true;
    }

    pub fn tick_orchestrator_intro(&mut self, now_secs: f64) -> bool {
        if self.phase7.orch_intro_dismissed {
            return false;
        }
        let is_empty_session = self.current_session().is_none_or(|sess| {
            sess.turns.is_empty()
                && sess.orch_proposal.is_none()
                && sess.orch_run.is_none()
                && sess.pending_plan.is_none()
                && sess.saved_drafts.is_empty()
        });
        let arcade_takeover = self.arcade.playing
            && !self.arcade.detached_window
            && self.agent_sec.chat_prefs.empty_games;
        if !is_empty_session || arcade_takeover {
            return false;
        }
        // Typing in the composer or turning on hands-free voice steps the intro aside (`OrchestratorIntro.tsx`)
        if !self.session_input.text.is_empty() || self.voice.hands_free {
            self.intro_dismiss();
            return true;
        }
        let deck = crate::pages::explain_deck::orchestrator_deck();
        if deck.slides.is_empty() {
            return false;
        }

        let mut state_changed = false;
        if self.phase7.intro_playing && !self.phase7.intro_paused {
            if self.phase7.intro_gap_until_secs > 0.0 {
                if now_secs >= self.phase7.intro_gap_until_secs {
                    let next = self.phase7.explain_slide + 1;
                    if next >= deck.slides.len() {
                        self.intro_dismiss();
                        return true;
                    }
                    self.intro_start_slide(next);
                    state_changed = true;
                }
            } else {
                let idx = self.phase7.explain_slide % deck.slides.len();
                let slide = &deck.slides[idx];
                let snap = self.phase7.intro_player.snapshot();
                let cue = crate::pages::explain_deck::orchestrator_cues().get(&slide.id);
                let dur = cue.map(|c| c.duration).filter(|d| *d > 0.5).unwrap_or(10.0);
                if snap.playing {
                    let elapsed = snap.progress * dur + 0.25; // LEAD_S = 0.25 (`SpokenDeck.tsx`)
                    if let Some(c) = cue {
                        let mut next_stage = 0usize;
                        for (i, &st) in c.starts.iter().enumerate() {
                            if elapsed >= st {
                                next_stage = i;
                            }
                        }
                        let max_stage = slide.parts.len().saturating_sub(1);
                        let clamped = next_stage.min(max_stage);
                        if clamped != self.phase7.intro_stage {
                            self.phase7.intro_stage = clamped;
                            state_changed = true;
                        }
                    }
                } else {
                    // Audio clip finished -> hold 900ms breath (`NEXT_SLIDE_GAP_MS = 900`), then next slide or finish
                    self.phase7.intro_stage = slide.parts.len().saturating_sub(1);
                    if idx + 1 >= deck.slides.len() {
                        self.intro_dismiss();
                        return true;
                    }
                    self.phase7.intro_gap_until_secs = now_secs + 0.9;
                    state_changed = true;
                }
            }
        }

        // Keep the living 11k-dot spring field synced and stepping at 60 FPS even while waiting/paused
        // (for initial settle, pointer repulsion, scene transitions, and travelling accent pulses).
        self.sync_intro_dot_field_scene(false);
        let dark = self.appearance != rune::ColorScheme::Light;
        let fallback_theme = watchman_theme::WatchmanTheme::resolve(
            self.appearance_params(dark, self.backdrop, 1.0),
        );
        let dots_dirty = self.phase7.intro_dot_field.tick(
            now_secs,
            fallback_theme.content,
            fallback_theme.accent,
        );
        state_changed || dots_dirty
    }

    pub fn capture_live_stage_frame(&mut self) {
        let now = watchman_engine::current_unix_ms();
        let dest = std::env::temp_dir().join(format!("watchman-live-{now}.png"));
        match watchman_engine::capture_screen_png(&dest) {
            Ok(()) => {
                let p_str = dest.display().to_string();
                let entry = RecordingEntry {
                    id: format!("rec-{now}"),
                    title: "Live Screen Frame".into(),
                    path: p_str.clone(),
                    duration_secs: 0,
                    created_at_ms: now,
                };
                let _ = watchman_engine::save_recording_entry(entry);
                self.ensure_media_image(&p_str);
                self.phase7.recordings = watchman_engine::list_recordings();
                self.phase7.last_live_frame = Some(p_str.clone());
                self.push_notice(
                    NoticeKind::Success,
                    "Live frame recorded",
                    Some(p_str),
                    Some("live"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Live capture failed",
                Some(e),
                Some("live"),
            ),
        }
    }

    /// Dispatches a cross-platform System Tray action (macOS menu bar / Windows tray / Linux SNI).
    pub fn dispatch_tray_action(&mut self, action: TrayAction) -> Option<String> {
        match action {
            TrayAction::ShowWindow => {
                self.settings_open = false;
                None
            }
            TrayAction::NewSession => {
                self.new_workspace_session_tab();
                self.navigate(Page::Workspace);
                None
            }
            TrayAction::ToggleTerminal => {
                self.toggle_terminal_dock();
                None
            }
            TrayAction::OpenSettings => {
                self.open_settings(SettingsSection::General);
                None
            }
            TrayAction::SyncNow => {
                self.refresh_account();
                self.refresh_engines();
                None
            }
            TrayAction::Quit => {
                let unsynced = self
                    .account
                    .snapshot
                    .sync_status
                    .as_ref()
                    .is_some_and(|st| st.sync_percent < 100);
                let busy_sessions = self.sessions.iter().filter(|s| s.busy).count();
                let work = RunningWork {
                    agents: busy_sessions,
                    terminals: self.term.tabs.len(),
                    unsynced_cloud: unsynced,
                };
                if let Some(reason) = watchman_engine::tray_quit_warning(work) {
                    self.account.confirm_close_unsynced = true;
                    if self.phase7.main_hidden_to_bar || self.phase7.minibar_open {
                        self.restore_from_floating_bar();
                    } else if let Some(app) = &self.app_handle {
                        app.open();
                    }
                    Some(reason)
                } else {
                    None
                }
            }
        }
    }

    /// Minimizes the main Watchman window into the real floating transparent desktop MiniBar
    /// instead of sending the app to the OS taskbar/dock (`app/minibar.rs` exact port).
    pub fn minimize_to_floating_bar(&mut self) {
        self.phase7.main_hidden_to_bar = true;
        if let Some(app) = &self.app_handle {
            app.hide();
        }
        self.open_floating_minibar();
    }

    /// Computes the exact logical `(width, height)` for the floating MiniBar window:
    /// - Compact: `330 × 52`
    /// - Voice ON + Air Menu OFF: `330 × 166` (grows upward so the 3D Blob stands on the bar's top edge)
    /// - Air Menu ON: `428 × 52` (blob moves to Air Menu center; bar widens for Air-HUD controls)
    pub fn minibar_target_size(&self) -> (f32, f32) {
        let voice_on = self.voice.hands_free || self.phase7.bar_voice_active;
        let (base_w, base_h) = if self.phase7.air_menu_open {
            (MINIBAR_AIR_W, MINIBAR_H)
        } else if voice_on {
            (MINIBAR_W, MINIBAR_VOICE_H)
        } else if self.phase7.bar_pet_visible {
            let pet_h = watchman_engine::pet_px(
                watchman_engine::PET_BASE_PX,
                &self.app_ui.pet_size,
            );
            let peak = (pet_h * watchman_engine::PET_BAR_JUMP_SHARE).round();
            let foot = watchman_engine::pet_foot_px(pet_h);
            let strip_h = (pet_h + peak + watchman_engine::PET_BAR_BUBBLE_PX - foot).max(pet_h);
            (MINIBAR_W, MINIBAR_H + strip_h)
        } else {
            (MINIBAR_W, MINIBAR_H)
        };

        // Expand upward cleanly whenever pending approvals or notifications sit above the MiniBar!
        let active_cards = self.active_owner_cards();
        let has_bar_card = active_cards
            .iter()
            .any(|c| !self.notices_ui.bar_set_aside_cards.contains(&c.token));
        let bar_notice_count = self
            .notices
            .iter()
            .filter(|n| !self.notices_ui.bar_set_aside_notices.contains(&n.id))
            .count();
        let hidden_cards = active_cards.len().saturating_sub(usize::from(has_bar_card));

        if !has_bar_card && bar_notice_count == 0 && hidden_cards == 0 {
            return (base_w, base_h);
        }

        let mut popups_h: f32 = 24.0;
        if let Some(card) = active_cards
            .iter()
            .find(|c| !self.notices_ui.bar_set_aside_cards.contains(&c.token))
        {
            if !card.questions.is_empty() {
                // 1:1 `BarPopups.tsx` + `QuestionForm.tsx` (`bounded`): header + scrollable
                // question body (up to 340px) + Send/Skip footer + timeout bar.
                let q_est = (card.questions.len() as f32 * 165.0).clamp(200.0, 340.0);
                popups_h += 172.0 + q_est;
            } else {
                let detail_open = self.notices_ui.card_detail_open.contains(&card.token);
                let revising = self.notices_ui.card_revising_token.as_deref()
                    == Some(card.token.as_str());
                let has_proxy_note = !card.proxy_note.trim().is_empty();
                let long_title = card.title.len() > 64;
                let has_err = self
                    .notices_ui
                    .card_error_note
                    .as_ref()
                    .is_some_and(|(tok, _)| tok == &card.token);
                popups_h += 248.0
                    + if detail_open { 140.0 } else { 0.0 }
                    + if revising { 64.0 } else { 0.0 }
                    + if has_proxy_note { 56.0 } else { 0.0 }
                    + if long_title { 40.0 } else { 0.0 }
                    + if card.pin_required { 48.0 } else { 0.0 }
                    + if has_err { 36.0 } else { 0.0 };
            }
        }
        if bar_notice_count > 0 {
            // Each compact notice card is ~76px + 6px gap, bounded by a 240px scroll stack
            let list_h = ((bar_notice_count as f32) * 86.0).min(256.0);
            popups_h += list_h + if has_bar_card { 6.0 } else { 0.0 };
        }
        if hidden_cards > 0 {
            popups_h += 36.0;
        }

        let max_work_h = rune::displays()
            .into_iter()
            .find(|d| d.primary)
            .or_else(|| rune::displays().into_iter().next())
            .map(|d| {
                let scale = if d.scale.is_finite() && d.scale > 0.0 {
                    d.scale
                } else {
                    1.0
                };
                ((d.work_area().1.1 as f64 / scale) as f32 - 32.0).clamp(240.0, 860.0)
            })
            .unwrap_or(720.0);
        // Match in-app `NoticeStack` card width (`408px`) + 16px horizontal margin so borders/shadows never clip
        let target_w = base_w.max(424.0);
        let target_h = (base_h + popups_h.max(120.0)).min(max_work_h);
        (target_w, target_h)
    }

    pub fn sync_minibar_window_geometry(&mut self) {
        if !self.phase7.minibar_open {
            return;
        }
        let (w, h) = self.minibar_target_size();
        self.phase7.last_minibar_size = (w, h);
        let pos = anchored_minibar_logical_pos(w, h);
        self.phase7.minibar_screen_pos = (pos.0 as f32, pos.1 as f32);
        if let Some(mb) = &self.phase7.minibar_window
            && !mb.is_closed()
        {
            mb.resize_instant((w, h));
            mb.set_logical_position(pos);
            mb.set_always_on_top(true);
            mb.show();
            mb.raise();
        }
        let _ = watchman_engine::raise_topmost_window_no_activate(MINIBAR_WINDOW_TITLE);
    }

    /// Periodically guarantees the Air Menu stays strictly on the desktop layer behind all
    /// other apps (`HWND_BOTTOM`) while the MiniBar stays strictly visible on top (`HWND_TOPMOST`).
    pub fn enforce_spatial_z_order(&mut self, now_secs: f64) {
        if !self.phase7.air_menu_open {
            return;
        }
        if now_secs - self.phase7.last_zorder_enforce_secs < 0.25 {
            return;
        }
        self.phase7.last_zorder_enforce_secs = now_secs;
        if self.phase7.minibar_open {
            let _ = watchman_engine::raise_topmost_window_no_activate(MINIBAR_WINDOW_TITLE);
        }
    }

    /// Opens (or re-focuses and repositions) the real transparent always-on-top MiniBar window
    /// centered cleanly ABOVE the OS taskbar/dock (or anchored at wherever the user dragged it!).
    pub fn open_floating_minibar(&mut self) {
        self.phase7.minibar_open = true;
        let (target_w, target_h) = self.minibar_target_size();
        self.phase7.last_minibar_size = (target_w, target_h);
        let pos = anchored_minibar_logical_pos(target_w, target_h);
        self.phase7.minibar_screen_pos = (pos.0 as f32, pos.1 as f32);

        if let Some(win) = &self.phase7.minibar_window
            && !win.is_closed()
        {
            win.resize_instant((target_w, target_h));
            win.set_logical_position(pos);
            win.set_always_on_top(true);
            win.show();
            win.raise();
            let _ = watchman_engine::raise_topmost_window_no_activate(MINIBAR_WINDOW_TITLE);
            return;
        }

        let Some(app) = self.app_handle.clone() else {
            return;
        };
        let opts = WindowOptions::default()
            .transparent(true)
            .borderless(true)
            .always_on_top(true)
            .resizable(false)
            .min_size((0.0, 0.0))
            .windows(|w| w.tool_window(true).skip_taskbar(true))
            .linux(|l| l.skip_taskbar(true));

        let spec = SharedWindowSpec::new(
            MINIBAR_WINDOW_KEY,
            MINIBAR_WINDOW_TITLE,
            (target_w, target_h),
            minibar::standalone_view,
        )
        .options(opts)
        .logical_position(pos)
        .window_backdrop(WindowBackdrop::None)
        .color_scheme(self.appearance)
        .compositor(crate::shell::blob_3d::Blob3dCompositor::new(0.0))
        .poll(minibar::poll)
        .on_key(minibar::on_key)
        .on_close(|st, _| {
            if let Some((l, _t, r, b)) = watchman_engine::get_window_rect_px(MINIBAR_WINDOW_TITLE) {
                let scale = primary_display_scale();
                watchman_engine::save_minibar_anchor_pos(((l + r) as f64 * 0.5) / scale, b as f64 / scale);
            }
            st.phase7.minibar_open = false;
            st.phase7.bar_voice_active = false;
            st.phase7.bar_voice_muted = false;
            st.phase7.minibar_window = None;
            st.stop_spatial_voice_listener();
            if st.phase7.main_hidden_to_bar {
                st.phase7.main_hidden_to_bar = false;
                if let Some(h) = &st.app_handle {
                    h.open();
                }
            }
        });

        let handle = app.open_shared_window(spec);
        handle.set_logical_position(pos);
        self.phase7.minibar_window = Some(handle);
    }

    /// Toggles shared Hands-Free voice mode on the floating MiniBar (spawns the 3D Blob standing
    /// on top of the bar when Air Menu is closed and shares Watchman's main Hands-Free toggle).
    pub fn toggle_minibar_mic(&mut self) {
        self.toggle_composer_hands_free();
        self.phase7.bar_voice_active = self.voice.hands_free;
        self.phase7.bar_voice_muted = self.composer_voice.hands_free_muted;
        // Share ONE microphone (`composer_voice.session`) — NEVER open `air_voice_session`
        // simultaneously with `composer_voice.session`!
        if self.composer_voice.session.is_some() {
            self.stop_spatial_voice_listener();
        } else if self.voice.hands_free && !self.composer_voice.hands_free_muted {
            self.start_spatial_voice_listener();
        } else if !self.phase7.air_menu_open {
            self.stop_spatial_voice_listener();
        }
        self.sync_minibar_window_geometry();
    }

    /// Ends MiniBar voice mode, hides the standing 3D Blob, turns off shared Hands-Free mode,
    /// stops the mic (unless Air Menu is open), and shrinks the MiniBar back to compact height.
    pub fn end_minibar_voice(&mut self) {
        if self.voice.hands_free {
            self.toggle_composer_hands_free();
        }
        self.phase7.bar_voice_active = false;
        self.phase7.bar_voice_muted = false;
        if !self.phase7.air_menu_open {
            self.stop_spatial_voice_listener();
        }
        self.sync_minibar_window_geometry();
    }

    /// Toggles the floating MiniBar window (hiding to bar when closed, restoring when open).
    pub fn toggle_floating_minibar(&mut self) {
        if self.phase7.minibar_open {
            self.restore_from_floating_bar();
        } else {
            self.minimize_to_floating_bar();
        }
    }

    /// Closes the floating MiniBar (and Spatial Air-HUD if open) and restores/focuses the main
    /// Watchman window cleanly.
    pub fn restore_from_floating_bar(&mut self) {
        self.phase7.bar_voice_active = false;
        self.phase7.bar_voice_muted = false;
        self.close_spatial_air_hud();
        if let Some(air) = self.phase7.air_hud_window.take() {
            air.close();
        }
        self.stop_spatial_voice_listener();
        self.phase7.minibar_open = false;
        self.phase7.main_hidden_to_bar = false;
        if let Some(win) = self.phase7.minibar_window.take() {
            win.close();
        }
        if let Some(app) = &self.app_handle {
            app.open();
        }
    }

    /// Opens the real transparent full-screen Spatial Air-HUD ("spiral/air menu") window floating
    /// strictly on the bare desktop BEHIND every other open application and ABOVE the wallpaper,
    /// placing the single 3D Blob cleanly in the CENTER of the Air Menu while keeping the MiniBar
    /// visible and glitch-free (zero cropped blob head in the footer!).
    pub fn open_spatial_air_hud(&mut self) {
        self.phase7.air_menu_open = true;
        self.phase7.air_hud_active_tile = None;
        self.phase7.air_hud_sub_cycle_idx = 0;
        self.phase7.air_blob_entered = true;
        self.phase7.air_hud_status =
            "Spatial Air Menu — say any app name or press Esc".into();

        // If the MiniBar is NOT open yet, open it cleanly at `(428, 52)`.
        // If the MiniBar IS ALREADY open (e.g. `330 × 200` with the standing Half-Human),
        // DO NOT shrink it synchronously before its next frame paints `standing_blob = None` —
        // otherwise Windows crops the old `200px` texture into a `52px` box and flashes the
        // sliced top of the blob's head in the footer! We defer the shrink by 45ms below.
        let minibar_already_open = self
            .phase7
            .minibar_window
            .as_ref()
            .is_some_and(|w| !w.is_closed());
        if !minibar_already_open {
            self.open_floating_minibar();
        }

        let (lx, ly, lw, lh) = primary_spatial_hud_bounds();

        // Connect live OS microphone + Watchman Voice STT API so the 3D Blob pulses with voice
        // and executes spoken Air Menu commands immediately!
        if !self.phase7.air_hud_paused && !self.phase7.bar_voice_muted {
            self.start_spatial_voice_listener();
        }

        if let Some(win) = &self.phase7.air_hud_window
            && !win.is_closed()
        {
            win.set_always_on_top(false);
            win.show();
            win.raise();
        } else if let Some(app) = self.app_handle.clone() {
            // Interactive full-screen Watchman AI Desktop surface (second screen / OS home screen):
            // focusable so Search, Ask Watchman, resizable panels, games, and voice operator work.
            let opts = WindowOptions::default()
                .transparent(true)
                .borderless(true)
                .always_on_top(false)
                .resizable(false)
                .min_size((0.0, 0.0))
                .windows(|w| w.skip_taskbar(true))
                .linux(|l| l.skip_taskbar(true));

            let backdrop = if self.body_glass {
                WindowBackdrop::Acrylic
            } else {
                WindowBackdrop::None
            };
            let spec = SharedWindowSpec::new(
                SPATIAL_HUD_WINDOW_KEY,
                SPATIAL_HUD_WINDOW_TITLE,
                (lw, lh),
                air_menu::standalone_view,
            )
            .options(opts)
            .logical_position((lx, ly))
            .window_backdrop(backdrop)
            .color_scheme(self.appearance)
            .compositor(crate::shell::blob_3d::Blob3dCompositor::new(1.0))
            .poll(air_menu::poll)
            .on_key(air_menu::on_key)
            .on_close(|st, _| {
                st.phase7.air_menu_open = false;
                st.phase7.air_hud_customize_open = false;
                st.phase7.air_hud_active_tile = None;
                st.phase7.air_hud_window = None;
                if !st.phase7.bar_voice_active || st.phase7.bar_voice_muted {
                    st.stop_spatial_voice_listener();
                }
                st.sync_minibar_window_geometry();
            });

            let handle = app.open_shared_window(spec);
            self.phase7.air_hud_window = Some(handle);
        }

        // Deferred glitch-free MiniBar shrink once Frame 0 has painted cleanly!
        if minibar_already_open
            && let Some(app) = self.app_handle.clone()
        {
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(60));
                app.update_if(|st, _| {
                    if st.phase7.air_menu_open {
                        st.sync_minibar_window_geometry();
                        true
                    } else {
                        false
                    }
                });
            });
        }

        // Keep the single MiniBar raised cleanly and visible immediately.
        if let Some(mb) = &self.phase7.minibar_window
            && !mb.is_closed()
        {
            mb.set_always_on_top(true);
            mb.show();
            mb.raise();
        }
    }

    /// Closes (hides) the floating Spatial Air-HUD window keeping its GPU pipelines warm for
    /// instant reopening, and restores the MiniBar geometry cleanly!
    pub fn close_spatial_air_hud(&mut self) {
        self.stop_spatial_tts();
        self.phase7.air_menu_open = false;
        self.phase7.air_hud_customize_open = false;
        self.phase7.air_hud_active_tile = None;
        self.phase7.air_hud_sub_cycle_idx = 0;
        self.phase7.air_blob_entered = false;
        self.phase7.air_voice_last_transcript.clear();
        if !self.phase7.bar_voice_active || self.phase7.bar_voice_muted {
            self.stop_spatial_voice_listener();
        }
        if let Some(win) = &self.phase7.air_hud_window
            && !win.is_closed()
        {
            win.hide();
        }
        self.sync_minibar_window_geometry();
    }

    /// Opens a Spatial Air-HUD app's beside-rail sub-menu, resets option focus to Option A (`0`),
    /// moves the 3D Blob right beside that opened sub-menu box, and speaks the available options
    /// aloud asking in Yes / No / Pass style (`SpatialGestureHud.tsx` exact behavior!).
    pub fn open_spatial_submenu(&mut self, tile_id: &str) {
        let _ = watchman_engine::send_window_to_desktop_bottom(SPATIAL_HUD_WINDOW_TITLE);
        let _ = watchman_engine::raise_topmost_window_no_activate(MINIBAR_WINDOW_TITLE);
        self.phase7.air_hud_active_tile = Some(tile_id.to_string());
        self.phase7.air_hud_sub_cycle_idx = 0;
        if let Some(tile) = air_catalog::find_tile(tile_id) {
            let subs = air_catalog::resolve_sub_actions(self, tile);
            if !subs.is_empty() {
                let names = subs
                    .iter()
                    .take(4)
                    .map(|a| a.label.as_str())
                    .collect::<Vec<_>>()
                    .join(", ");
                let first = &subs[0].label;
                self.speak_spatial_prompt(format!(
                    "{}. Options are: {names}. Do you want {first}? Say yes, no for next, or pass to exit.",
                    tile.label
                ));
            }
        }
    }

    /// Speaks a Spatial Air-HUD voice prompt asynchronously on a background thread using `inmem`
    /// TTS with OS SpeechSynthesizer fallback, muting VAD while Uma speaks and pulsing the 3D Blob!
    pub fn speak_spatial_prompt(&mut self, line: String) {
        let clean = line.trim().to_string();
        if clean.is_empty() {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        if let Some(sess) = &self.phase7.air_voice_session {
            sess.set_tts_muted(true);
        }
        if let Some(sess) = &self.composer_voice.session {
            sess.set_tts_muted(true);
        }
        self.record_tts_spoken_line(&clean);
        self.phase7.air_tts_speaking = true;
        let live_level = self.phase7.air_voice_level.clone();
        let board_url = self.studio.wb_live_board_url.clone();
        std::thread::spawn(move || {
            if let Some(ref b) = board_url {
                let _ = watchman_engine::post_board_voice(b, true, true, &clean, "Watchman");
            }
            let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let done_pulse = Arc::clone(&done);
            let lvl_pulse = live_level.clone();
            std::thread::spawn(move || {
                let mut step = 0u32;
                while !done_pulse.load(std::sync::atomic::Ordering::Acquire) {
                    let wave = 0.28 + 0.34 * ((step as f32 * 0.45).sin().abs());
                    lvl_pulse.set(wave);
                    step = step.wrapping_add(1);
                    std::thread::sleep(std::time::Duration::from_millis(32));
                }
                lvl_pulse.set(0.0);
            });

            let _ = speak_text_blocking(&clean, None);
            done.store(true, std::sync::atomic::Ordering::Release);
            if let Some(ref b) = board_url {
                let _ = watchman_engine::post_board_voice(b, false, true, "", "Watchman");
            }

            app.update_if(|st, _| {
                st.phase7.air_tts_speaking = false;
                st.composer_voice.saying_now.clear();
                st.composer_voice.last_tts_done_secs = st.composer_voice.clock_secs;
                if let Some(sess) = &st.phase7.air_voice_session {
                    sess.set_tts_muted(false);
                }
                if let Some(sess) = &st.composer_voice.session {
                    sess.set_tts_muted(false);
                }
                true
            });
        });
    }

    pub fn stop_spatial_tts(&mut self) {
        if self.phase7.air_tts_speaking {
            std::thread::spawn(stop_speaking_now);
        }
        self.phase7.air_tts_speaking = false;
        self.composer_voice.saying_now.clear();
        self.composer_voice.last_tts_done_secs = self.composer_voice.clock_secs;
        if let Some(sess) = &self.phase7.air_voice_session {
            sess.set_tts_muted(false);
        }
        if let Some(sess) = &self.composer_voice.session {
            sess.set_tts_muted(false);
        }
    }

    /// Toggles pause/resume of live voice capture inside the Spatial Air-HUD.
    pub fn toggle_spatial_air_hud_pause(&mut self) {
        self.phase7.air_hud_paused = !self.phase7.air_hud_paused;
        if self.phase7.air_hud_paused {
            self.stop_spatial_voice_listener();
        } else if self.phase7.air_menu_open {
            self.start_spatial_voice_listener();
        }
    }

    /// Starts the real OS microphone capture + live RMS 3D Blob bridge + Watchman STT HTTP router.
    /// Respects single-mic ownership: if `composer_voice.session` is already active, reuses it
    /// instead of opening a duplicate OS microphone stream!
    pub fn start_spatial_voice_listener(&mut self) {
        if self.phase7.air_voice_session.is_some() || self.composer_voice.session.is_some() {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        let live_level = self.phase7.air_voice_level.clone();
        let app_for_ev = app.clone();
        let opts = LiveVoiceOptions {
            language: self.agent_sec.voice_prefs.language.clone(),
            prompt: ACTIVE_DICTATION_PROMPT.into(),
            command_prompt: String::new(),
            cwd: self.active_workspace_cwd(),
            keep_words: Vec::new(),
            wake_standby: false,
            commands_only: false,
            noise_suppression: self.voice.noise_suppression,
            wake_name: self.agent_sec.voice_prefs.wake_name.clone(),
            wake_aliases: Vec::new(),
        };
        let on_event: Arc<dyn Fn(VoiceLiveEvent) + Send + Sync> = Arc::new(move |ev| match ev {
            VoiceLiveEvent::Level { level, speaking } => {
                live_level.set(level);
                app_for_ev.update_if(move |st, _| {
                    if st.phase7.air_voice_speaking != speaking {
                        st.phase7.air_voice_speaking = speaking;
                        true
                    } else {
                        false
                    }
                });
            }
            VoiceLiveEvent::Transcript { text, .. } => {
                app.update_if(move |st, tx| {
                    st.handle_spatial_voice_command(&text, tx);
                    true
                });
            }
            VoiceLiveEvent::Error(err) => {
                watchman_engine::app_log_line("spatial.voice.err", &err);
            }
            VoiceLiveEvent::WakeDetected { .. } => {}
        });
        match LiveVoiceSession::start_with_events(opts, on_event) {
            Ok(session) => {
                self.phase7.air_voice_session = Some(session);
                watchman_engine::app_log_line(
                    "spatial.voice",
                    "Live OS microphone connected to 3D Blob & STT router",
                );
            }
            Err(err) => {
                watchman_engine::app_log_line("spatial.voice.err", &err);
            }
        }
    }

    /// Stops and releases the live OS microphone stream cleanly.
    pub fn stop_spatial_voice_listener(&mut self) {
        if let Some(sess) = self.phase7.air_voice_session.take() {
            sess.stop();
        }
        self.phase7.air_voice_speaking = false;
        self.phase7.air_voice_level.set(0.0);
    }

    /// Routes single OR chained spoken phrases transcribed by Watchman STT / OS SpeechRecognition
    /// into ALL Spatial Air-HUD & MiniBar voice commands (`spatialHudCatalog.ts` exact port).
    pub fn handle_spatial_voice_command(&mut self, spoken: &str, tx: &mut Tx) {
        let raw = spoken.trim();
        if raw.is_empty() {
            return;
        }
        for step in split_spatial_voice_commands(raw) {
            self.handle_single_spatial_voice_command(&step, tx);
        }
    }

    fn handle_single_spatial_voice_command(&mut self, spoken: &str, tx: &mut Tx) {
        let clean = norm_voice_phrase(spoken);
        if clean.is_empty() {
            return;
        }

        // While minimized on the MiniBar with Voice ON and Air Menu OFF:
        // allow hands-free voice wake ("open items" / "show menu" / "air menu" / "open watchman")!
        if !self.phase7.air_menu_open {
            let voice_on = self.voice.hands_free || self.phase7.bar_voice_active;
            let voice_muted = self.composer_voice.hands_free_muted || self.phase7.bar_voice_muted;
            if !voice_on || voice_muted {
                return;
            }
            self.phase7.air_voice_last_transcript = spoken.trim().to_string();
            if is_open_menu_phrase(&clean) {
                self.open_spatial_air_hud();
                return;
            }
            if matches!(clean.as_str(), "open watchman" | "watchman" | "restore") {
                self.restore_from_floating_bar();
                return;
            }
            // Drop noise/filler/echo BEFORE touching Chat or restoring the window, then route
            // through the full Haru + voice-command + noise-gate pipeline instead of raw send_chat()!
            if is_non_speech(spoken)
                || is_ambient_stt_junk(spoken)
                || is_filler_only(spoken)
                || self.is_recent_voice_echo(spoken)
                || self.is_in_tts_echo_window()
            {
                return;
            }
            if self.current_voice_surface() == super::VoiceScope::Other {
                self.navigate(Page::Chat);
                self.sync_voice_surface();
            }
            self.handle_composer_voice_transcript(spoken.trim());
            return;
        }

        if self.phase7.air_hud_paused {
            return;
        }
        self.phase7.air_voice_last_transcript = spoken.trim().to_string();
        self.phase7.air_desktop.last_companion_note = spoken.trim().to_string();

        // 0. Watchman AI Desktop voice layout & panel focus commands
        match clean.as_str() {
            "expand center" | "enlarge center" | "focus center" | "widen center" => {
                self.phase7.air_desktop.center_expanded = true;
                return;
            }
            "reset layout" | "normal layout" | "balanced layout" => {
                self.phase7.air_desktop.reset_layout();
                return;
            }
            "focus markets" | "show markets" => {
                self.phase7
                    .air_desktop
                    .focus_panel(crate::shell::air_desktop::AirDesktopPanel::Markets);
                return;
            }
            "focus news" | "show news" | "focus social" => {
                self.phase7
                    .air_desktop
                    .focus_panel(crate::shell::air_desktop::AirDesktopPanel::NewsSocial);
                return;
            }
            "focus games" | "show games" | "game lounge" => {
                self.phase7
                    .air_desktop
                    .focus_panel(crate::shell::air_desktop::AirDesktopPanel::GameLounge);
                return;
            }
            "focus inbox" | "show inbox" | "focus calendar" => {
                self.phase7
                    .air_desktop
                    .focus_panel(crate::shell::air_desktop::AirDesktopPanel::InboxSchedule);
                return;
            }
            "focus companion" | "show companion" => {
                self.phase7
                    .air_desktop
                    .focus_panel(crate::shell::air_desktop::AirDesktopPanel::AiCompanion);
                return;
            }
            "focus workspace" | "show workspace" => {
                self.phase7
                    .air_desktop
                    .focus_panel(crate::shell::air_desktop::AirDesktopPanel::Workspace);
                return;
            }
            _ => {}
        }

        // 1. Stop speaking immediately
        if matches!(
            clean.as_str(),
            "stop" | "stop talking" | "stop speaking" | "quiet" | "be quiet" | "silence" | "wait"
        ) {
            self.stop_spatial_tts();
            return;
        }

        // 2. Explicit close Air Menu
        if matches!(
            clean.as_str(),
            "close menu" | "hide menu" | "exit menu" | "dismiss" | "close air menu" | "close items" | "close all"
        ) {
            self.close_spatial_air_hud();
            return;
        }

        // 3. Restore Watchman main window
        if matches!(clean.as_str(), "open watchman" | "watchman" | "restore") {
            self.restore_from_floating_bar();
            return;
        }

        // 4. Minimize / MiniBar
        if matches!(clean.as_str(), "minimize" | "minimize app" | "mini bar" | "minibar") {
            self.close_spatial_air_hud();
            return;
        }

        // 5. Smart close ("close" / "close app" / "close window")
        if matches!(clean.as_str(), "close" | "close app" | "close window" | "close this") {
            self.stop_spatial_tts();
            if self.phase7.air_hud_active_tile.is_some() {
                self.phase7.air_hud_active_tile = None;
                self.phase7.air_hud_sub_cycle_idx = 0;
            } else {
                self.close_spatial_air_hud();
            }
            return;
        }

        // 6. Pass / Go back (returns from sub-menu to circle & moves blob back to center!)
        if matches!(
            clean.as_str(),
            "pass" | "pass it" | "back" | "go back" | "return" | "previous" | "leave" | "exit"
        ) {
            self.stop_spatial_tts();
            if self.phase7.air_hud_active_tile.is_some() {
                self.phase7.air_hud_active_tile = None;
                self.phase7.air_hud_sub_cycle_idx = 0;
            } else if clean == "exit" {
                self.close_spatial_air_hud();
            }
            return;
        }

        // 7. Sub-menu active: Yes / No (cycle) / Option A..D / sub-action name
        if let Some(active_id) = self.phase7.air_hud_active_tile.clone()
            && let Some(tile) = air_catalog::find_tile(&active_id)
        {
            let subs = air_catalog::resolve_sub_actions(self, tile);
            let visible_count = subs.len().min(4);
            if visible_count > 0 {
                // Confirm YES -> execute currently focused option (`air_hud_sub_cycle_idx`)
                if matches!(
                    clean.as_str(),
                    "yes" | "yeah" | "yep" | "yup" | "confirm" | "do it" | "ok" | "okay" | "sure"
                        | "go ahead" | "open it" | "select it" | "that one"
                ) {
                    self.stop_spatial_tts();
                    let idx = self.phase7.air_hud_sub_cycle_idx % visible_count;
                    let act = &subs[idx];
                    let kind = act.kind.clone();
                    let target = act.target.clone();
                    let label = act.label.clone();
                    self.execute_spatial_action(&kind, &target, &label, tx);
                    return;
                }

                // Cycle NO / NEXT -> advance highlighted option and ask aloud about the next one!
                if matches!(
                    clean.as_str(),
                    "no" | "nope" | "nah" | "next" | "skip" | "other" | "other one" | "next one"
                        | "switch" | "not this"
                ) {
                    self.stop_spatial_tts();
                    let next_idx = (self.phase7.air_hud_sub_cycle_idx + 1) % visible_count;
                    self.phase7.air_hud_sub_cycle_idx = next_idx;
                    let next_label = subs[next_idx].label.clone();
                    self.speak_spatial_prompt(format!(
                        "How about {next_label}? Say yes, no for next, or pass."
                    ));
                    return;
                }

                // Explicit Option A..D / 1..4 / sub-action label
                let opt_idx = match clean.as_str() {
                    "option a" | "a" | "option 1" | "1" | "first" => Some(0),
                    "option b" | "b" | "option 2" | "2" | "second" => Some(1),
                    "option c" | "c" | "option 3" | "3" | "third" => Some(2),
                    "option d" | "d" | "option 4" | "4" | "fourth" => Some(3),
                    _ => subs.iter().take(4).position(|a| {
                        let lbl = norm_voice_phrase(&a.label);
                        lbl == clean || clean.contains(&lbl) || (clean.len() >= 4 && lbl.contains(&clean))
                    }),
                };
                if let Some(idx) = opt_idx
                    && let Some(act) = subs.get(idx)
                {
                    self.stop_spatial_tts();
                    let kind = act.kind.clone();
                    let target = act.target.clone();
                    let label = act.label.clone();
                    self.execute_spatial_action(&kind, &target, &label, tx);
                    return;
                }
            }
        }

        // 8. Match any root app tile by name or voice alias (opens its sub-menu + moves 3D Blob + speaks options!)
        let stripped = clean
            .strip_prefix("open ")
            .or_else(|| clean.strip_prefix("show "))
            .or_else(|| clean.strip_prefix("launch "))
            .or_else(|| clean.strip_prefix("go to "))
            .unwrap_or(&clean);

        let tile_match: Option<&str> = if stripped.contains("project") || stripped.contains("folder") || stripped == "code" {
            Some("projects")
        } else if stripped.contains("chat") || stripped.contains("uma") || stripped.contains("assistant") {
            Some("chat")
        } else if stripped.contains("session") || stripped.contains("workspace") || stripped.contains("terminal") {
            Some("workspace")
        } else if stripped.contains("inbox") {
            Some("inbox")
        } else if stripped == "x" || stripped.contains("twitter") || stripped.contains("tweet") {
            Some("x")
        } else if stripped.contains("youtube") || stripped.contains("video") || stripped.contains("music") {
            Some("youtube")
        } else if stripped.contains("github") || stripped.contains("repo") || stripped.contains("pull request") {
            Some("github")
        } else if stripped.contains("gmail") || stripped.contains("email") || stripped.contains("mail") {
            Some("gmail")
        } else if stripped.contains("agent") || stripped.contains("company") || stripped.contains("automation") {
            Some("agents")
        } else if stripped.contains("browser") || stripped.contains("web") {
            Some("browser")
        } else if stripped.contains("design") || stripped.contains("whiteboard") || stripped.contains("live stage") {
            Some("design")
        } else if stripped.contains("voice") || stripped.contains("speak") {
            Some("voice")
        } else if stripped.contains("memory") || stripped.contains("graph") {
            Some("memory")
        } else if stripped.contains("note") || stripped.contains("page") {
            Some("notes")
        } else {
            None
        };

        if let Some(tid) = tile_match {
            self.open_spatial_submenu(tid);
        }
    }

    /// Toggles the transparent Spatial Air-HUD desktop overlay.
    pub fn toggle_spatial_air_hud(&mut self) {
        if self.phase7.air_menu_open {
            self.close_spatial_air_hud();
        } else {
            self.open_spatial_air_hud();
        }
    }

    /// Toggles whether a tile appears on the Left or Right curved arc in Customize mode.
    pub fn toggle_air_hud_tile(&mut self, tile_id: &str, left_rail: bool) {
        let target = if left_rail {
            &mut self.phase7.air_hud_left_ids
        } else {
            &mut self.phase7.air_hud_right_ids
        };
        if let Some(pos) = target.iter().position(|id| id == tile_id) {
            if target.len() > 1 {
                target.remove(pos);
            }
        } else if target.len() < 6 {
            target.push(tile_id.to_string());
        }
    }

    /// `"Brief Me"` spatial voice tour (`spatialVoiceTour.ts` 1:1): summarizes active projects,
    /// running sessions, pending approvals, and notifications aloud via Watchman TTS.
    pub fn run_spatial_voice_tour(&mut self) {
        let proj_count = self
            .engine
            .projects
            .iter()
            .filter(|p| !self.is_project_archived(&p.path))
            .count();
        let active_sessions = self.sessions.iter().filter(|x| x.busy).count();
        let pending_approvals = self
            .notices
            .iter()
            .filter(|n| n.kind == watchman_kit::NoticeKind::Approval)
            .count();
        let active_proj = self
            .current_project()
            .map(|p| self.project_display_name(p))
            .unwrap_or_else(|| "your workspace".into());
        let summary = format!(
            "Briefing: you have {proj_count} active project{}, focused on {active_proj}. {} session{} currently running, and {pending_approvals} approval{} waiting.",
            if proj_count == 1 { "" } else { "s" },
            active_sessions,
            if active_sessions == 1 { " is" } else { "s are" },
            if pending_approvals == 1 { "" } else { "s" },
        );
        self.phase7.air_hud_status = summary.clone();
        self.phase7.air_voice_last_transcript = summary.clone();
        self.speak_reply_if_enabled(&summary);
    }

    /// Executes a Spatial Air-HUD tile or sub-menu action (Watchman surfaces, live projects,
    /// chat prompts, or external URLs).
    pub fn execute_spatial_action(&mut self, kind: &str, target: &str, label: &str, _tx: &mut Tx) {
        match kind {
            "brief_me" => {
                self.run_spatial_voice_tour();
            }
            "site" => {
                self.restore_from_floating_bar();
                self.open_link_in_watchman_browser(target.to_string());
                self.phase7.air_hud_status = format!("Opened {label}");
                self.close_spatial_air_hud();
            }
            "project" => {
                if let Ok(idx) = target.parse::<usize>()
                    && idx < self.engine.projects.len()
                {
                    self.active_project = idx;
                    self.refresh_workspace_sidebar();
                }
                self.restore_from_floating_bar();
                self.navigate(Page::Workspace);
            }
            "prompt" => {
                self.chat_input = TextEdit::new(target);
                self.restore_from_floating_bar();
                self.navigate(Page::Chat);
            }
            _ => {
                self.restore_from_floating_bar();
                match target {
                    "chat" => self.navigate(Page::Chat),
                    "workspace" => self.navigate(Page::Workspace),
                    "new_session" => {
                        self.new_workspace_session_tab();
                        self.navigate(Page::Workspace);
                    }
                    "quick_composer" => self.open_quick_composer(),
                    "terminal" => {
                        self.navigate(Page::Workspace);
                        self.toggle_terminal_dock();
                    }
                    "inbox" => self.navigate(Page::Inbox),
                    "inbox_drafts" => {
                        self.inbox_scope = super::InboxScope::Email;
                        self.inbox_folder = InboxFolder::Drafts;
                        self.navigate(Page::Inbox);
                    }
                    "notifications" => {
                        self.inbox_ext.notifications_drawer_open = true;
                    }
                    "notes" => self.open_notes_page(),
                    "memory" => self.navigate(Page::Memory),
                    "agents" => self.navigate(Page::Agents),
                    "company" => self.navigate(Page::Company),
                    "automations" => self.navigate(Page::Automations),
                    "network" => self.navigate(Page::Network),
                    "design" => self.navigate(Page::Design),
                    "live_stage" => self.open_live_stage(LiveOverlayTab::LiveStage),
                    "voice_stage" => self.phase7.voice_stage_open = true,
                    _ => self.navigate(Page::Workspace),
                }
            }
        }
    }

    /// Dispatches a native OS Menu Bar command id from `app/menu.rs`.
    pub fn dispatch_app_menu_id(&mut self, id: &str) -> bool {
        match id {
            "new-tab" => {
                self.new_workspace_session_tab();
                true
            }
            "new-window" => {
                self.open_new_workspace_window(None);
                true
            }
            "quick-open" => {
                self.open_quick_file_search();
                true
            }
            "save-file" => self.save_active_editor_file(),
            "close-tab" => {
                let tid = self.ws_tabs.active_tab_id.clone();
                self.close_workspace_tab(&tid);
                true
            }
            "quick-search" => {
                self.search_open = !self.search_open;
                true
            }
            "toggle-rail" => {
                self.rail_open = !self.rail_open;
                true
            }
            "toggle-terminal" => {
                self.toggle_terminal_dock();
                true
            }
            "settings" => {
                self.open_settings(self.settings_section);
                true
            }
            _ => false,
        }
    }
}

fn norm_voice_phrase(raw: &str) -> String {
    let stripped: String = raw
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c.is_ascii_whitespace() {
                c
            } else {
                ' '
            }
        })
        .collect();
    let collapsed = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    for prefix in ["hey uma ", "hi uma ", "ok uma ", "okay uma ", "uma ", "please "] {
        if let Some(rest) = collapsed.strip_prefix(prefix) {
            return rest.trim().to_string();
        }
    }
    collapsed
}

fn is_open_menu_phrase(clean: &str) -> bool {
    matches!(
        clean,
        "open items"
            | "open menu"
            | "show menu"
            | "air menu"
            | "open air menu"
            | "open ai menu"
            | "open apps"
            | "show items"
            | "show apps"
            | "spatial menu"
    )
}

fn split_spatial_voice_commands(utterance: &str) -> Vec<String> {
    let normalized = utterance
        .replace(" and then ", " || ")
        .replace(" then ", " || ")
        .replace([',', ';'], " || ")
        .replace(" and open ", " || open ")
        .replace(" and show ", " || show ")
        .replace(" and close ", " || close ")
        .replace(" and option ", " || option ");
    let parts: Vec<String> = normalized
        .split("||")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        vec![utterance.trim().to_string()]
    } else {
        parts
    }
}

fn primary_display_scale() -> f64 {
    let displays = rune::displays();
    displays
        .iter()
        .find(|d| d.primary)
        .or_else(|| displays.first())
        .map(|d| if d.scale.is_finite() && d.scale > 0.0 { d.scale } else { 1.0 })
        .unwrap_or(1.0)
}

fn clamp_anchor_to_primary(cx: f64, bottom: f64, win_w: f32, win_h: f32) -> (f64, f64) {
    let lx = cx - f64::from(win_w) * 0.5;
    let ly = bottom - f64::from(win_h);
    let scale = primary_display_scale();
    if let Some(primary) = rune::displays()
        .into_iter()
        .find(|d| d.primary)
        .or_else(|| rune::displays().into_iter().next())
    {
        let ((wx, wy), (ww, wh)) = primary.work_area();
        let min_x = wx as f64 / scale + 8.0;
        let max_x = ((wx + ww as i32) as f64 / scale - f64::from(win_w) - 8.0).max(min_x);
        let min_y = wy as f64 / scale + 8.0;
        let max_y = ((wy + wh as i32) as f64 / scale - f64::from(win_h) - 8.0).max(min_y);
        return (lx.clamp(min_x, max_x).round(), ly.clamp(min_y, max_y).round());
    }
    (lx.round(), ly.max(8.0).round())
}

/// Preserves the user's current dragged MiniBar bottom-center position whenever resizing for
/// Voice Mode or Air Menu; falls back to saved `bar_pos.json` or bottom-center above taskbar.
fn anchored_minibar_logical_pos(win_w: f32, win_h: f32) -> (f64, f64) {
    if let Some((l, _t, r, b)) = watchman_engine::get_window_rect_px(MINIBAR_WINDOW_TITLE) {
        let scale = primary_display_scale();
        let cx = ((l + r) as f64 * 0.5) / scale;
        let bottom = b as f64 / scale;
        watchman_engine::save_minibar_anchor_pos(cx, bottom);
        return clamp_anchor_to_primary(cx, bottom, win_w, win_h);
    }
    if let Some(saved) = watchman_engine::load_minibar_anchor_pos() {
        return clamp_anchor_to_primary(saved.cx, saved.bottom, win_w, win_h);
    }
    primary_minibar_logical_pos(win_w, win_h)
}

fn primary_minibar_logical_pos(win_w: f32, win_h: f32) -> (f64, f64) {
    let displays = rune::displays();
    let Some(primary) = displays.iter().find(|d| d.primary).or_else(|| displays.first()) else {
        return (460.0, 620.0);
    };
    let scale = if primary.scale.is_finite() && primary.scale > 0.0 {
        primary.scale
    } else {
        1.0
    };
    let ((wx, wy), (ww, wh)) = primary.work_area();
    let work_left = wx as f64 / scale;
    let work_top = wy as f64 / scale;
    let work_w = ww as f64 / scale;
    let work_bottom = (wy + wh as i32) as f64 / scale;
    let full_bottom = (primary.position.1 + primary.size.1 as i32) as f64 / scale;
    // Guarantee visible air gap above the OS taskbar/dock even if work_area reports full height.
    let extra_taskbar = if (full_bottom - work_bottom).abs() < 4.0 {
        52.0
    } else {
        0.0
    };
    let lx = work_left + (work_w - f64::from(win_w)) * 0.5;
    let ly = work_bottom - f64::from(win_h) - f64::from(MINIBAR_BOTTOM_GAP) - extra_taskbar;
    (lx.round(), ly.max(work_top + 8.0).round())
}

fn primary_spatial_hud_bounds() -> (f64, f64, f32, f32) {
    let displays = rune::displays();
    let Some(primary) = displays.iter().find(|d| d.primary).or_else(|| displays.first()) else {
        return (40.0, 40.0, 1280.0, 720.0);
    };
    let scale = if primary.scale.is_finite() && primary.scale > 0.0 {
        primary.scale
    } else {
        1.0
    };
    let ((wx, wy), (ww, wh)) = primary.work_area();
    let lx = wx as f64 / scale;
    let ly = wy as f64 / scale;
    let lw = (ww as f64 / scale).max(640.0) as f32;
    let lh = (wh as f64 / scale).max(480.0) as f32;
    (lx, ly, lw, lh)
}
