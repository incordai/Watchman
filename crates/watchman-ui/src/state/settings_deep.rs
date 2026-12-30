//! Reactive state & real engine actions for Phase 6 Deep Settings Parity:
//! - Phones & Devices (LAN pairing URL + QR matrix + WS endpoint)
//! - Plugins (Installed Claude plugins + SHA-256 integrity verifier)
//! - Voice & Audio (STT/TTS HTTP probe + wake-word matcher + voice character selector)
//! - Archive & Cloud Session Bundles (inverted index search, archive/restore, bundle export)
//! - Project Secrets (native cross-platform OS keychain CRUD)
//! - Profile Privacy Shield (live tokenize/detokenize test bench)

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    DnaFieldItem, InstalledClaudePlugin, KeybindingSpec, MicDeviceInfo, OfficialClaudePlugin,
    PhonePairInfo, ProjectSecretMeta, SessionIndexEntry,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

pub struct SettingsDeepState {
    // Phones LAN pairing
    pub phone_pair: Option<PhonePairInfo>,
    // Claude plugins
    pub claude_plugins: Vec<InstalledClaudePlugin>,
    pub official_claude_plugins: Vec<OfficialClaudePlugin>,
    pub plugin_verify_result: Option<String>,
    // Voice & Audio
    pub stt_online: Option<bool>,
    pub tts_online: Option<bool>,
    pub wake_test_input: TextEdit,
    pub wake_test_matched: Option<bool>,
    pub selected_voice_char: usize,
    pub microphones: Vec<MicDeviceInfo>,
    pub mic_recording: bool,
    pub last_dictation: Option<String>,
    // Archive & Session Bundles
    pub archive_search: TextEdit,
    pub indexed_sessions: Vec<SessionIndexEntry>,
    pub last_bundle_path: Option<String>,
    // Project Secrets (OS Keychain / DPAPI / libsecret)
    pub project_secrets: Vec<ProjectSecretMeta>,
    pub secret_key_input: TextEdit,
    pub secret_val_input: TextEdit,
    // Profile Privacy Shield test bench
    pub privacy_sample_input: TextEdit,
    pub privacy_sample_output: Option<String>,
    // DNA field editor
    pub dna_fields: Vec<DnaFieldItem>,
    pub dna_key_input: TextEdit,
    pub dna_val_input: TextEdit,
    // Persistent Keybindings
    pub keybindings: Vec<KeybindingSpec>,
    pub kb_edit_id: Option<String>,
    pub kb_shortcut_input: TextEdit,
    // Inline SKILL.md editor (`GAP-P2-04`)
    pub skill_edit_path: Option<String>,
    pub skill_edit_buf: TextEdit,
}

impl Default for SettingsDeepState {
    fn default() -> Self {
        Self {
            phone_pair: None,
            claude_plugins: Vec::new(),
            official_claude_plugins: Vec::new(),
            plugin_verify_result: None,
            stt_online: None,
            tts_online: None,
            wake_test_input: TextEdit::new("Hey Watchman, check my inbox"),
            wake_test_matched: None,
            selected_voice_char: 0,
            microphones: Vec::new(),
            mic_recording: false,
            last_dictation: None,
            archive_search: TextEdit::new(""),
            indexed_sessions: Vec::new(),
            last_bundle_path: None,
            project_secrets: Vec::new(),
            secret_key_input: TextEdit::new(""),
            secret_val_input: TextEdit::new(""),
            privacy_sample_input: TextEdit::new(""),
            privacy_sample_output: None,
            dna_fields: Vec::new(),
            dna_key_input: TextEdit::new(""),
            dna_val_input: TextEdit::new(""),
            keybindings: watchman_engine::load_keybindings(),
            kb_edit_id: None,
            kb_shortcut_input: TextEdit::new(""),
            skill_edit_path: None,
            skill_edit_buf: TextEdit::new(""),
        }
    }
}

impl WatchmanState {
    /// Loads deep settings metadata (plugins, microphones, session index, secrets) off the UI thread
    /// so clicking Archive or Settings never stalls the click frame.
    /// Topic: non-blocking ui
    pub fn refresh_settings_deep(&mut self) {
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        let persist = self.proj.persist_to_disk;
        if let Some(h) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let phone_pair = Some(watchman_engine::build_lan_pairing_info(9185));
                let claude_plugins = watchman_engine::list_installed_claude_plugins();
                let official_claude_plugins =
                    watchman_engine::list_official_claude_marketplace_plugins();
                let microphones = watchman_engine::list_input_microphones();
                let keybindings = watchman_engine::load_keybindings();
                let fields = watchman_engine::fetch_dna_fields();
                let mut idx = watchman_engine::load_session_index();
                let stale_ids: Vec<String> = idx
                    .entries
                    .iter()
                    .filter(|(_, e)| {
                        let p = e.project_path.trim();
                        !p.is_empty() && !std::path::Path::new(p).is_dir()
                    })
                    .map(|(id, _)| id.clone())
                    .collect();
                if !stale_ids.is_empty() && persist {
                    for id in &stale_ids {
                        idx.entries.remove(id);
                        for set in idx.inverted.values_mut() {
                            set.remove(id);
                        }
                    }
                    idx.inverted.retain(|_, set| !set.is_empty());
                    let _ = watchman_engine::save_session_index(&idx);
                }
                let indexed_sessions: Vec<_> = idx.entries.into_values().collect();
                let project_secrets = if !cwd.is_empty() {
                    watchman_engine::list_project_secrets(&cwd)
                } else {
                    Vec::new()
                };
                h.update_if(move |s, _| {
                    s.deep.phone_pair = phone_pair;
                    s.deep.claude_plugins = claude_plugins;
                    s.deep.official_claude_plugins = official_claude_plugins;
                    s.deep.microphones = microphones;
                    s.deep.keybindings = keybindings;
                    s.deep.dna_fields = fields;
                    s.deep.indexed_sessions = indexed_sessions;
                    if !cwd.is_empty() {
                        s.deep.project_secrets = project_secrets;
                    }
                    true
                });
            });
            return;
        }
        self.deep.phone_pair = Some(watchman_engine::build_lan_pairing_info(9185));
        self.deep.claude_plugins = watchman_engine::list_installed_claude_plugins();
        self.deep.official_claude_plugins =
            watchman_engine::list_official_claude_marketplace_plugins();
        self.deep.microphones = watchman_engine::list_input_microphones();
        self.deep.keybindings = watchman_engine::load_keybindings();
        let mut idx = watchman_engine::load_session_index();
        let stale_ids: Vec<String> = idx
            .entries
            .iter()
            .filter(|(_, e)| {
                let p = e.project_path.trim();
                !p.is_empty() && !std::path::Path::new(p).is_dir()
            })
            .map(|(id, _)| id.clone())
            .collect();
        if !stale_ids.is_empty() && self.proj.persist_to_disk {
            for id in &stale_ids {
                idx.entries.remove(id);
                for set in idx.inverted.values_mut() {
                    set.remove(id);
                }
            }
            idx.inverted.retain(|_, set| !set.is_empty());
            let _ = watchman_engine::save_session_index(&idx);
        }
        self.deep.indexed_sessions = idx.entries.into_values().collect();
        if !cwd.is_empty() {
            self.deep.project_secrets = watchman_engine::list_project_secrets(&cwd);
        }
    }

    pub fn probe_voice_daemons_action(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            self.deep.stt_online = Some(false);
            self.deep.tts_online = Some(false);
            return;
        };
        std::thread::spawn(move || {
            let stt = watchman_engine::stt_status()
                .ok()
                .and_then(|v| v.get("available").and_then(|b| b.as_bool()))
                .unwrap_or(false);
            let tts = watchman_engine::tts_status()
                .ok()
                .and_then(|v| v.get("available").and_then(|b| b.as_bool()))
                .unwrap_or(false);
            handle.update(move |s, _| {
                s.deep.stt_online = Some(stt);
                s.deep.tts_online = Some(tts);
                s.push_notice(
                    NoticeKind::Info,
                    "Voice daemons probed",
                    Some(format!(
                        "STT: {}, TTS: {}",
                        if stt { "online" } else { "offline" },
                        if tts { "online" } else { "offline" }
                    )),
                    Some("voice"),
                );
            });
        });
    }

    pub fn test_wake_phrase_action(&mut self) {
        let phrase = self.deep.wake_test_input.text.clone();
        let matched = watchman_engine::matches_wake_phrase(
            &phrase,
            &["hey watchman", "ok incord", "hey uma"],
        );
        self.deep.wake_test_matched = Some(matched);
    }

    pub fn dictate_from_live_mic_action(&mut self) {
        if self.deep.mic_recording {
            return;
        }
        self.deep.mic_recording = true;
        let Some(handle) = self.app_handle.clone() else {
            self.deep.mic_recording = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::dictate_once_to_text(3_000);
            handle.update(move |s, _| {
                s.deep.mic_recording = false;
                match res {
                    Ok(txt) => {
                        s.deep.last_dictation = Some(txt.clone());
                        s.deep.wake_test_input = TextEdit::new(&txt);
                        s.push_notice(
                            NoticeKind::Success,
                            "Voice transcribed",
                            Some(txt),
                            Some("voice"),
                        );
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Live mic dictation failed",
                        Some(e),
                        Some("voice"),
                    ),
                }
            });
        });
    }

    pub fn verify_claude_plugin_action(&mut self, path: String, expected_hash: Option<String>) {
        match expected_hash {
            Some(h) if !h.is_empty() => match watchman_engine::verify_file_sha256(
                std::path::Path::new(&path),
                &h,
            ) {
                Ok(true) => {
                    self.deep.plugin_verify_result = Some(format!("SHA-256 verified OK: {path}"));
                }
                Ok(false) => {
                    self.deep.plugin_verify_result = Some(format!("SHA-256 MISMATCH: {path}"));
                }
                Err(e) => {
                    self.deep.plugin_verify_result = Some(format!("Verify error: {e}"));
                }
            },
            _ => {
                self.deep.plugin_verify_result =
                    Some(format!("Plugin present on disk (no pinned manifest hash): {path}"));
            }
        }
    }

    pub fn toggle_session_archive_action(&mut self, id: String, archived: bool) {
        let mut idx = watchman_engine::load_session_index();
        watchman_engine::set_session_archived(&mut idx, &id, archived);
        if watchman_engine::save_session_index(&idx).is_ok() {
            self.deep.indexed_sessions = idx.entries.into_values().collect();
            self.push_notice(
                NoticeKind::Success,
                if archived { "Session archived" } else { "Session restored" },
                Some(id),
                Some("archive"),
            );
        }
    }

    pub fn export_first_session_bundle_action(&mut self) {
        let sessions = watchman_engine::load_local_sessions();
        let Some(rec) = sessions.first() else {
            self.push_notice(
                NoticeKind::Warning,
                "No local sessions",
                Some("Create a session first to export a portable cloud bundle.".into()),
                Some("archive"),
            );
            return;
        };
        let out_path = std::env::temp_dir().join(format!("{}.watchman-bundle.json", rec.id));
        match watchman_engine::export_session_bundle(rec)
            .and_then(|json_body| std::fs::write(&out_path, json_body).map_err(|e| e.to_string()))
        {
            Ok(()) => {
                let p_str = out_path.display().to_string();
                self.deep.last_bundle_path = Some(p_str.clone());
                self.push_notice(
                    NoticeKind::Success,
                    "Session bundle exported",
                    Some(p_str),
                    Some("archive"),
                );
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Export failed", Some(e), Some("archive")),
        }
    }

    pub fn save_project_secret_action(&mut self) {
        let key = self.deep.secret_key_input.text.trim().to_string();
        let val = self.deep.secret_val_input.text.clone();
        if key.is_empty() || val.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Missing secret key/value",
                Some("Provide both a secret name and value.".into()),
                Some("secrets"),
            );
            return;
        }
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_else(|| "default".into());
        match watchman_engine::set_project_secret(&cwd, &key, &val) {
            Ok(_) => {
                self.deep.secret_key_input = TextEdit::new("");
                self.deep.secret_val_input = TextEdit::new("");
                self.deep.project_secrets = watchman_engine::list_project_secrets(&cwd);
                self.push_notice(
                    NoticeKind::Success,
                    "Secret saved to OS keychain",
                    Some(format!("{key} ({})", watchman_engine::active_keychain_backend())),
                    Some("secrets"),
                );
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Keychain error", Some(e), Some("secrets")),
        }
    }

    pub fn delete_project_secret_action(&mut self, key: String) {
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_else(|| "default".into());
        match watchman_engine::delete_project_secret(&cwd, &key) {
            Ok(_) => {
                self.deep.project_secrets = watchman_engine::list_project_secrets(&cwd);
                self.push_notice(NoticeKind::Info, "Secret removed", Some(key), Some("secrets"));
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Remove failed", Some(e), Some("secrets")),
        }
    }

    pub fn run_privacy_tokenize_action(&mut self, detokenize: bool) {
        let text = self.deep.privacy_sample_input.text.clone();
        if text.trim().is_empty() {
            return;
        }
        let res = if detokenize {
            watchman_engine::privacy_detokenize_text(&text)
        } else {
            watchman_engine::privacy_tokenize_text(&text)
        };
        match res {
            Ok(out) => self.deep.privacy_sample_output = Some(out),
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Privacy Shield request failed",
                Some(e),
                Some("privacy"),
            ),
        }
    }

    pub fn save_dna_field_action(&mut self) {
        let k = self.deep.dna_key_input.text.trim().to_string();
        let v = self.deep.dna_val_input.text.trim().to_string();
        if k.is_empty() || v.is_empty() {
            return;
        }
        match watchman_engine::save_dna_field(&k, &v) {
            Ok(()) => {
                self.deep.dna_fields.push(DnaFieldItem {
                    section: "assistant".into(),
                    key: k.clone(),
                    value: v,
                    source: "owner".into(),
                });
                self.deep.dna_key_input = TextEdit::new("");
                self.deep.dna_val_input = TextEdit::new("");
                self.push_notice(NoticeKind::Success, "DNA field saved", Some(k), Some("dna"));
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Save DNA failed", Some(e), Some("dna")),
        }
    }

    pub fn save_selected_keybinding_action(&mut self) {
        let Some(id) = self.deep.kb_edit_id.clone() else {
            return;
        };
        let sc = self.deep.kb_shortcut_input.text.trim().to_string();
        match watchman_engine::save_keybinding_override(&id, &sc) {
            Ok(updated) => {
                self.deep.keybindings = updated;
                self.deep.kb_edit_id = None;
                self.deep.kb_shortcut_input = TextEdit::new("");
                self.push_notice(
                    NoticeKind::Success,
                    "Keybinding updated",
                    Some(format!("{id} → {sc}")),
                    Some("keybindings"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Keybinding error",
                Some(e),
                Some("keybindings"),
            ),
        }
    }

    pub fn reset_keybindings_action(&mut self) {
        if let Ok(defs) = watchman_engine::reset_keybindings() {
            self.deep.keybindings = defs;
            self.deep.kb_edit_id = None;
            self.push_notice(
                NoticeKind::Info,
                "Keybindings reset to defaults",
                None,
                Some("keybindings"),
            );
        }
    }

    pub fn open_skill_md_editor_action(&mut self, path: String) {
        if self.deep.skill_edit_path.as_deref() == Some(path.as_str()) {
            self.deep.skill_edit_path = None;
            self.deep.skill_edit_buf = TextEdit::new("");
            return;
        }
        match watchman_engine::read_skill_document(&path) {
            Ok(body) => {
                self.deep.skill_edit_path = Some(path);
                self.deep.skill_edit_buf = TextEdit::new(body);
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Could not open SKILL.md",
                Some(e),
                Some("skills"),
            ),
        }
    }

    pub fn save_skill_md_editor_action(&mut self) {
        let Some(path) = self.deep.skill_edit_path.clone() else {
            return;
        };
        let body = self.deep.skill_edit_buf.text.clone();
        match watchman_engine::write_skill_document(&path, &body) {
            Ok(()) => {
                self.deep.skill_edit_path = None;
                self.push_notice(
                    NoticeKind::Success,
                    "Saved SKILL.md",
                    Some(path),
                    Some("skills"),
                );
                self.refresh_skills_settings();
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Could not save SKILL.md",
                Some(e),
                Some("skills"),
            ),
        }
    }
}

#[cfg(test)]
mod settings_deep_tests {
    use crate::state::WatchmanState;

    /// Verifies `refresh_settings_deep` populates keybindings and phone pairing info cleanly.
    /// Topic: tests
    #[test]
    fn refresh_settings_deep_loads_metadata_cleanly() {
        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        st.refresh_settings_deep();
        assert!(st.deep.phone_pair.is_some());
    }
}
