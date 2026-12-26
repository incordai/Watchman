//! Reactive UI state & live microphone actions for Settings › Voice:
//! - **Teach your voice** (`TeachVoiceModal.tsx` 1:1 — all 12 commands, 3 takes, live mic STT,
//!   personal phrase persistence, `approve`/`deny` confirmation gate)
//! - **Offline acoustic triggers (Rustpotter)** (`WakeWordTrainerCard.tsx` 1:1 — `Wake word`,
//!   `Activity words` (14 presets), `Incu shortcuts` (29 presets), live 3-sample mic enrollment,
//!   retrain & delete `.rpw` models)
//! - **Voice Avatar settings** (`VoiceAvatarSetting.tsx` 1:1)

#![forbid(unsafe_code)]

use std::sync::Arc;

use rune::TextEdit;
use watchman_engine::{
    LiveVoiceSession, PersonalPhrasesStore, RustpotterPreset, RustpotterTrainingCapture,
    TeachSessionState, WakeRustpotterStatus, add_personal_voice_phrase,
    clear_personal_voice_phrases, load_personal_phrases_store, mark_voice_command_checked,
    wake_rustpotter_delete, wake_rustpotter_enroll_buffers, wake_rustpotter_status,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

pub const RUSTPOTTER_TARGET_SAMPLES: usize = 3;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RustpotterTrainerTab {
    #[default]
    Wake,
    ActivityWords,
    IncuShortcuts,
}

impl RustpotterTrainerTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Wake => "wake",
            Self::ActivityWords => "voice_cmd",
            Self::IncuShortcuts => "incu_shortcut",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "voice_cmd" => Self::ActivityWords,
            "incu_shortcut" => Self::IncuShortcuts,
            _ => Self::Wake,
        }
    }
}

pub struct VoiceTeachUiState {
    // ── Offline acoustic triggers (Rustpotter) ────────────────────────────
    pub trainer_tab: RustpotterTrainerTab,
    pub rpw_status: WakeRustpotterStatus,
    pub rpw_active_target: Option<RustpotterPreset>,
    pub rpw_captured_count: usize,
    pub rpw_busy: bool,
    pub rpw_message: Option<String>,
    pub rpw_error: Option<String>,
    pub rpw_capture: Option<RustpotterTrainingCapture>,

    // ── Teach your voice modal (`TeachVoiceModal.tsx`) ────────────────────
    pub teach_open: bool,
    pub personal_phrases: PersonalPhrasesStore,
    pub teach_session: Option<TeachSessionState>,
    pub teach_mic_level: f32,
    pub teach_error: Option<String>,
    pub teach_live_mic: Option<LiveVoiceSession>,

    // ── Voice Avatar VRoid path adder ─────────────────────────────────────
    pub vroid_path_input: TextEdit,
    pub wake_name_input: TextEdit,
}

impl Default for VoiceTeachUiState {
    fn default() -> Self {
        let status = wake_rustpotter_status().unwrap_or_default();
        let personal = load_personal_phrases_store();
        Self {
            trainer_tab: RustpotterTrainerTab::Wake,
            rpw_status: status,
            rpw_active_target: None,
            rpw_captured_count: 0,
            rpw_busy: false,
            rpw_message: None,
            rpw_error: None,
            rpw_capture: None,
            teach_open: false,
            personal_phrases: personal,
            teach_session: None,
            teach_mic_level: 0.0,
            teach_error: None,
            teach_live_mic: None,
            vroid_path_input: TextEdit::new(""),
            wake_name_input: TextEdit::new("Uma"),
        }
    }
}

impl WatchmanState {
    // ── Rustpotter Wake / Activity / Incu Trainer Actions ─────────────────
    pub fn refresh_rustpotter_status_action(&mut self) {
        self.voice_teach.wake_name_input = TextEdit::new(&self.agent_sec.voice_prefs.wake_name);
        self.voice_teach.personal_phrases = load_personal_phrases_store();
        let Some(handle) = self.app_handle.clone() else {
            if let Ok(st) = wake_rustpotter_status() {
                self.voice_teach.rpw_status = st;
            }
            return;
        };
        std::thread::spawn(move || {
            let res = wake_rustpotter_status();
            handle.update(move |s, _| {
                if let Ok(st) = res {
                    s.voice_teach.rpw_status = st;
                }
            });
        });
    }

    pub fn stop_rustpotter_training_action(&mut self) {
        if let Some(cap) = self.voice_teach.rpw_capture.take() {
            cap.cancel();
        }
        self.voice_teach.rpw_active_target = None;
        self.voice_teach.rpw_captured_count = 0;
    }

    pub fn start_rustpotter_training_action(&mut self, preset: RustpotterPreset) {
        self.stop_rustpotter_training_action();
        self.voice_teach.rpw_error = None;
        self.voice_teach.rpw_message = None;
        self.voice_teach.rpw_captured_count = 0;
        self.voice_teach.rpw_active_target = Some(preset.clone());

        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let h_sample = handle.clone();
        let h_done = handle.clone();
        let p_done = preset.clone();

        let on_sample = Arc::new(move |count: usize| {
            h_sample.update(move |s, _| {
                s.voice_teach.rpw_captured_count = count;
            });
        });
        let on_complete = Arc::new(move |res: Result<Vec<Vec<u8>>, String>| {
            match res {
                Ok(clips) => {
                    h_done.update(|s, _| {
                        s.voice_teach.rpw_capture = None;
                        s.voice_teach.rpw_active_target = None;
                        s.voice_teach.rpw_busy = true;
                    });
                    let enroll_res = wake_rustpotter_enroll_buffers(
                        &p_done.label,
                        &clips,
                        p_done.threshold,
                        Some(&p_done.category),
                        Some(&p_done.phrase),
                    );
                    let lbl = p_done.label.clone();
                    let phr = p_done.phrase.clone();
                    h_done.update(move |s, _| {
                        s.voice_teach.rpw_busy = false;
                        match enroll_res {
                            Ok(next) => {
                                s.voice_teach.rpw_status = next;
                                s.voice_teach.rpw_message = Some(format!(
                                    "Saved offline acoustic model \"{lbl}\" -> \"{phr}\" ({RUSTPOTTER_TARGET_SAMPLES} samples)."
                                ));
                                s.push_notice(
                                    NoticeKind::Success,
                                    format!("Trained \"{lbl}\""),
                                    None,
                                    Some("voice"),
                                );
                            }
                            Err(e) => {
                                s.voice_teach.rpw_error = Some(e);
                            }
                        }
                    });
                }
                Err(e) => {
                    h_done.update(move |s, _| {
                        s.voice_teach.rpw_capture = None;
                        s.voice_teach.rpw_active_target = None;
                        s.voice_teach.rpw_busy = false;
                        if e != "Training cancelled." {
                            s.voice_teach.rpw_error = Some(e);
                        }
                    });
                }
            }
        });

        match RustpotterTrainingCapture::start(RUSTPOTTER_TARGET_SAMPLES, on_sample, on_complete) {
            Ok(cap) => {
                self.voice_teach.rpw_capture = Some(cap);
            }
            Err(e) => {
                self.voice_teach.rpw_active_target = None;
                self.voice_teach.rpw_error = Some(e);
            }
        }
    }

    pub fn delete_rustpotter_model_action(&mut self, slug: String, label: String) {
        self.voice_teach.rpw_error = None;
        self.voice_teach.rpw_message = None;
        self.voice_teach.rpw_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.voice_teach.rpw_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = wake_rustpotter_delete(&slug);
            handle.update(move |s, _| {
                s.voice_teach.rpw_busy = false;
                match res {
                    Ok(next) => {
                        s.voice_teach.rpw_status = next;
                        s.voice_teach.rpw_message = Some(format!("Removed \"{label}\"."));
                    }
                    Err(e) => s.voice_teach.rpw_error = Some(e),
                }
            });
        });
    }

    // ── Teach Your Voice Modal Actions (`TeachVoiceModal.tsx`) ────────────
    pub fn open_teach_voice_modal_action(&mut self) {
        self.voice_teach.personal_phrases = load_personal_phrases_store();
        self.voice_teach.teach_session = None;
        self.voice_teach.teach_error = None;
        self.voice_teach.teach_open = true;
    }

    pub fn close_teach_voice_modal_action(&mut self) {
        self.stop_teach_mic();
        self.voice_teach.teach_session = None;
        self.voice_teach.teach_open = false;
    }

    pub fn stop_teach_mic(&mut self) {
        if let Some(sess) = self.voice_teach.teach_live_mic.take() {
            sess.stop();
        }
        self.voice_teach.teach_mic_level = 0.0;
    }

    pub fn start_teach_command_action(&mut self, command: &'static str) {
        self.stop_teach_mic();
        self.voice_teach.teach_error = None;
        self.voice_teach.teach_session = Some(TeachSessionState::start(command));
        self.ensure_teach_mic_synced();
    }

    pub fn back_from_teach_command_action(&mut self) {
        self.stop_teach_mic();
        self.voice_teach.teach_session = None;
        self.voice_teach.teach_error = None;
    }

    pub fn ensure_teach_mic_synced(&mut self) {
        let waiting = self
            .voice_teach
            .teach_session
            .as_ref()
            .and_then(|s| s.active_take())
            .is_some();
        if !waiting {
            self.stop_teach_mic();
            return;
        }
        if self.voice_teach.teach_live_mic.is_some() {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let h_lvl = handle.clone();
        let h_txt = handle.clone();
        let on_level = Arc::new(move |lvl: f32, _spk: bool| {
            h_lvl.update(move |s, _| {
                s.voice_teach.teach_mic_level = lvl;
            });
        });
        let on_transcript = Arc::new(move |heard: String| {
            h_txt.update(move |s, _| {
                s.handle_teach_heard_transcript(&heard);
            });
        });
        match LiveVoiceSession::start(on_level, on_transcript) {
            Ok(sess) => {
                self.voice_teach.teach_live_mic = Some(sess);
            }
            Err(e) => {
                self.voice_teach.teach_error = Some(e);
            }
        }
    }

    pub fn handle_teach_heard_transcript(&mut self, heard: &str) {
        let Some(mut sess) = self.voice_teach.teach_session.take() else {
            return;
        };
        let save_phrase = sess.hear(heard, &self.voice_teach.personal_phrases);
        if let Some(ref phrase) = save_phrase {
            let _ = add_personal_voice_phrase(
                &mut self.voice_teach.personal_phrases,
                &sess.command,
                phrase,
                false,
            );
        }
        if sess.is_finished() && sess.good_takes() > 0 {
            mark_voice_command_checked(&mut self.voice_teach.personal_phrases, &sess.command);
        }
        self.voice_teach.teach_session = Some(sess);
        self.ensure_teach_mic_synced();
    }

    pub fn teach_answer_confirm_action(&mut self, yes: bool) {
        let Some(mut sess) = self.voice_teach.teach_session.take() else {
            return;
        };
        if let Some(phrase) = sess.answer_confirm(yes) {
            let _ = add_personal_voice_phrase(
                &mut self.voice_teach.personal_phrases,
                &sess.command,
                &phrase,
                true,
            );
        }
        if sess.is_finished() && sess.good_takes() > 0 {
            mark_voice_command_checked(&mut self.voice_teach.personal_phrases, &sess.command);
        }
        self.voice_teach.teach_session = Some(sess);
        self.ensure_teach_mic_synced();
    }

    pub fn teach_skip_take_action(&mut self) {
        if let Some(sess) = self.voice_teach.teach_session.as_mut() {
            sess.skip_active();
            if sess.is_finished() && sess.good_takes() > 0 {
                mark_voice_command_checked(&mut self.voice_teach.personal_phrases, &sess.command);
            }
        }
        self.ensure_teach_mic_synced();
    }

    pub fn teach_redo_take_action(&mut self, idx: usize) {
        self.voice_teach.teach_error = None;
        if let Some(sess) = self.voice_teach.teach_session.as_mut() {
            sess.redo_take(idx);
        }
        self.ensure_teach_mic_synced();
    }

    pub fn clear_taught_command_action(&mut self, command: Option<&str>) {
        clear_personal_voice_phrases(&mut self.voice_teach.personal_phrases, command);
    }

    pub fn save_wake_name_action(&mut self) {
        let clean = self.voice_teach.wake_name_input.text.trim().to_string();
        let next = if clean.is_empty() {
            "Uma".to_string()
        } else {
            clean
        };
        self.agent_sec.voice_prefs.wake_name = next;
        self.persist_voice_prefs();
    }

    pub fn add_vroid_path_action(&mut self) {
        let path = self.voice_teach.vroid_path_input.text.trim().to_string();
        if path.is_empty() {
            return;
        }
        if !self.agent_sec.voice_prefs.vroid_paths.contains(&path) {
            self.agent_sec.voice_prefs.vroid_paths.push(path);
            self.persist_voice_prefs();
        }
        self.voice_teach.vroid_path_input = TextEdit::new("");
    }

    pub fn remove_vroid_path_action(&mut self, path: &str) {
        self.agent_sec
            .voice_prefs
            .vroid_paths
            .retain(|p| p != path);
        self.persist_voice_prefs();
    }
}
