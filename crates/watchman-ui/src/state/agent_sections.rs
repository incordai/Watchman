//! Reactive UI state & real HTTP/disk actions for all Agent-section Settings pages:
//! Agents, Chat, Design, Research, Voice, Local Models, Skills, Plugins, Guards, and Rules.
//! (Providers already has its dedicated `state/providers.rs`.)

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use rune::TextEdit;
use watchman_engine::{
    AgentEngineStatus, AgentPrefs, ChatPrefs, DesignPrefs, GuardsFullSnapshot,
    LocalModelsSnapshot, PluginAuthRecord, ResearchKeyStatus, ResearchPrefs,
    ResearchProviderUsage, RuleFullRecord, SkillFullRecord, StudioModelRecord, VoicePrefs,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AgentSettingsTab {
    #[default]
    Sessions,
    Limits,
    Helpers,
    Orchestrator,
    Identity,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ChatSettingsTab {
    #[default]
    Transcript,
    Chat,
    Composer,
    Editor,
    Extras,
    Browser,
    Logs,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DesignSettingsTab {
    #[default]
    Director,
    Image,
    Video,
    Other,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ResearchSettingsTab {
    #[default]
    Model,
    Sources,
    ReachKeys,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum VoiceSettingsTab {
    #[default]
    Models,
    Dictation,
    Replies,
    Mode,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LocalModelsTab {
    #[default]
    Status,
    Catalog,
    Storage,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SkillsSettingsTab {
    #[default]
    Installed,
    Create,
    Tasks,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PluginsSettingsTab {
    #[default]
    Plugins,
    Auth,
    Sources,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum GuardsSettingsTab {
    #[default]
    Checks,
    Approvals,
    Auditor,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RulesSettingsTab {
    #[default]
    Active,
    Add,
    Test,
}

pub struct AgentSectionsState {
    // ── Agents ────────────────────────────────────────────────────────────
    pub agents_tab: AgentSettingsTab,
    pub agent_prefs: AgentPrefs,
    pub agent_engine: AgentEngineStatus,
    pub wag_subject_input: TextEdit,
    pub wag_scope_input: TextEdit,

    // ── Chat ──────────────────────────────────────────────────────────────
    pub chat_tab: ChatSettingsTab,
    pub chat_prefs: ChatPrefs,
    pub browser_health_text: Option<String>,
    pub browser_project_path: String,
    pub browser_proj_dd_open: bool,
    pub browser_ui_kinds_in: TextEdit,
    pub browser_dev_url_in: TextEdit,

    // ── Design ────────────────────────────────────────────────────────────
    pub design_tab: DesignSettingsTab,
    pub design_prefs: DesignPrefs,
    pub studio_models: Vec<StudioModelRecord>,
    pub custom_model_provider: String,
    pub custom_model_modality: String,
    pub custom_model_id_input: TextEdit,
    pub custom_model_label_input: TextEdit,

    // ── Research ──────────────────────────────────────────────────────────
    pub research_tab: ResearchSettingsTab,
    pub research_prefs: ResearchPrefs,
    pub research_keys: Vec<ResearchKeyStatus>,
    pub research_usage: BTreeMap<String, ResearchProviderUsage>,
    pub research_categories: Vec<String>,
    pub research_key_id: String,
    pub research_key_val_input: TextEdit,
    pub research_key_id2_input: TextEdit,

    // ── Voice ─────────────────────────────────────────────────────────────
    pub voice_tab: VoiceSettingsTab,
    pub voice_prefs: VoicePrefs,
    pub prefer_gemini_tts: bool,
    pub voice_test_text: TextEdit,

    // ── Local Models ──────────────────────────────────────────────────────
    pub local_tab: LocalModelsTab,
    pub local_models: LocalModelsSnapshot,
    pub local_speech_choice: String,
    pub local_models_busy: bool,
    pub llm_test_prompt: TextEdit,
    pub llm_test_reply: Option<String>,
    pub llm_test_busy: bool,

    // ── Skills ────────────────────────────────────────────────────────────
    pub skills_tab: SkillsSettingsTab,
    pub skills_search: TextEdit,
    pub skills_list: Vec<SkillFullRecord>,
    pub skill_view_name: Option<String>,
    pub skill_name_in: TextEdit,
    pub skill_desc_in: TextEdit,
    pub skill_body_in: TextEdit,
    pub task_title_in: TextEdit,
    pub task_goal_in: TextEdit,

    // ── Plugins ───────────────────────────────────────────────────────────
    pub plugins_tab: PluginsSettingsTab,
    pub plugin_install_in: TextEdit,
    pub plugin_cli_busy: bool,
    pub plugin_auths: Vec<PluginAuthRecord>,
    pub plugin_sources: Vec<String>,
    pub plugin_auth_server_in: TextEdit,
    pub plugin_auth_name_in: TextEdit,
    pub plugin_auth_val_in: TextEdit,

    // ── Guards ────────────────────────────────────────────────────────────
    pub guards_tab: GuardsSettingsTab,
    pub guards_search: TextEdit,
    pub guards: GuardsFullSnapshot,
    pub guard_view_key: Option<String>,
    pub guard_repeat_limit: u32,
    pub guard_max_revise: u32,
    pub approval_path_in: TextEdit,
    pub approval_symbol_in: TextEdit,
    pub approval_gate_in: TextEdit,
    pub approval_gate_dd_open: bool,

    // ── Rules ─────────────────────────────────────────────────────────────
    pub rules_tab: RulesSettingsTab,
    pub rules_search: TextEdit,
    pub rules_list: Vec<RuleFullRecord>,
    pub rule_always: bool,
    pub rule_add_actions: Vec<String>,
    pub rule_view_id: Option<String>,
    pub rule_editing: bool,
    pub rule_edit_draft: TextEdit,
    pub rule_edit_always: bool,
    pub rule_edit_actions: Vec<String>,
    pub rule_test_action: String,
    pub rule_test_query: TextEdit,
    pub rule_test_results: Vec<String>,
}

impl Default for AgentSectionsState {
    fn default() -> Self {
        let chat_prefs = watchman_engine::load_chat_prefs();
        let browser_ui_kinds_in = TextEdit::new(&chat_prefs.browser_ui_kinds);
        let browser_dev_url_in = TextEdit::new(&chat_prefs.browser_dev_url);
        Self {
            agents_tab: AgentSettingsTab::Sessions,
            agent_prefs: watchman_engine::load_agent_prefs(),
            agent_engine: AgentEngineStatus {
                subagent_limit: 4,
                roadmap_on: true,
                heartbeat_idle_secs: 180,
                heartbeat_extend_secs: 120,
                heartbeat_retries: 2,
                ..Default::default()
            },
            wag_subject_input: TextEdit::new("agent:builder"),
            wag_scope_input: TextEdit::new("memory:read memory:write"),

            chat_tab: ChatSettingsTab::Transcript,
            chat_prefs,
            browser_health_text: None,
            browser_project_path: String::new(),
            browser_proj_dd_open: false,
            browser_ui_kinds_in,
            browser_dev_url_in,

            design_tab: DesignSettingsTab::Director,
            design_prefs: watchman_engine::load_design_prefs(),
            studio_models: Vec::new(),
            custom_model_provider: "fal".into(),
            custom_model_modality: "image".into(),
            custom_model_id_input: TextEdit::new(""),
            custom_model_label_input: TextEdit::new(""),

            research_tab: ResearchSettingsTab::Model,
            research_prefs: watchman_engine::load_research_prefs(),
            research_keys: watchman_engine::RESEARCH_KEY_PROVIDERS
                .iter()
                .map(|(id, label)| ResearchKeyStatus {
                    id: (*id).into(),
                    label: (*label).into(),
                    saved: false,
                })
                .collect(),
            research_usage: BTreeMap::new(),
            research_categories: Vec::new(),
            research_key_id: "exa".into(),
            research_key_val_input: TextEdit::new(""),
            research_key_id2_input: TextEdit::new(""),

            voice_tab: VoiceSettingsTab::Models,
            voice_prefs: watchman_engine::load_voice_prefs(),
            prefer_gemini_tts: true,
            voice_test_text: TextEdit::new("Watchman voice synthesis is ready."),

            local_tab: LocalModelsTab::Status,
            local_models: LocalModelsSnapshot::default(),
            local_speech_choice: watchman_engine::load_local_speech_choice(),
            local_models_busy: false,
            llm_test_prompt: TextEdit::new("Summarize Watchman in one sentence."),
            llm_test_reply: None,
            llm_test_busy: false,

            skills_tab: SkillsSettingsTab::Installed,
            skills_search: TextEdit::new(""),
            skills_list: Vec::new(),
            skill_view_name: None,
            skill_name_in: TextEdit::new(""),
            skill_desc_in: TextEdit::new(""),
            skill_body_in: TextEdit::new(""),
            task_title_in: TextEdit::new(""),
            task_goal_in: TextEdit::new(""),

            plugins_tab: PluginsSettingsTab::Plugins,
            plugin_install_in: TextEdit::new(""),
            plugin_cli_busy: false,
            plugin_auths: Vec::new(),
            plugin_sources: Vec::new(),
            plugin_auth_server_in: TextEdit::new(""),
            plugin_auth_name_in: TextEdit::new("api_key"),
            plugin_auth_val_in: TextEdit::new(""),

            guards_tab: GuardsSettingsTab::Checks,
            guards_search: TextEdit::new(""),
            guards: GuardsFullSnapshot::default(),
            guard_view_key: None,
            guard_repeat_limit: 3,
            guard_max_revise: 2,
            approval_path_in: TextEdit::new(""),
            approval_symbol_in: TextEdit::new("*"),
            approval_gate_in: TextEdit::new("*"),
            approval_gate_dd_open: false,

            rules_tab: RulesSettingsTab::Active,
            rules_search: TextEdit::new(""),
            rules_list: Vec::new(),
            rule_always: false,
            rule_add_actions: Vec::new(),
            rule_view_id: None,
            rule_editing: false,
            rule_edit_draft: TextEdit::new(""),
            rule_edit_always: false,
            rule_edit_actions: Vec::new(),
            rule_test_action: "git_commit".into(),
            rule_test_query: TextEdit::new("refactoring Rust backend code"),
            rule_test_results: Vec::new(),
        }
    }
}

impl WatchmanState {
    // ── Agents Actions ────────────────────────────────────────────────────
    pub fn persist_agent_prefs(&self) {
        if self.app_handle.is_none() {
            return;
        }
        let _ = watchman_engine::save_agent_prefs(&self.agent_sec.agent_prefs);
    }

    pub fn refresh_agents_settings(&mut self) {
        self.refresh_http_host();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let status = watchman_engine::fetch_agent_engine_status();
            handle.update(move |s, _| {
                s.agent_sec.agent_engine = status;
            });
        });
    }

    pub fn set_agent_subagent_limit(&mut self, limit: u32) {
        let clamped = limit.clamp(1, 16);
        self.agent_sec.agent_engine.subagent_limit = clamped;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_subagent_limit_typed(clamped);
            handle.update(move |s, _| match res {
                Ok(()) => s.push_notice(
                    NoticeKind::Success,
                    format!("Helper limit set to {clamped}"),
                    None,
                    Some("agents"),
                ),
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Could not save helper limit",
                    Some(e),
                    Some("agents"),
                ),
            });
        });
    }

    pub fn toggle_agent_roadmap_continuation(&mut self, on: bool) {
        self.agent_sec.agent_engine.roadmap_on = on;
        let cwd = self.current_project().map(|p| p.path.clone());
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_roadmap_continuation(on, cwd.as_deref());
            handle.update(move |s, _| {
                if let Err(e) = res {
                    s.push_notice(
                        NoticeKind::Error,
                        "Roadmap setting failed",
                        Some(e),
                        Some("agents"),
                    );
                }
            });
        });
    }

    pub fn save_agent_heartbeat_timeout(&mut self, idle: u64, extend: u64, retries: u32) {
        self.agent_sec.agent_engine.heartbeat_idle_secs = idle;
        self.agent_sec.agent_engine.heartbeat_extend_secs = extend;
        self.agent_sec.agent_engine.heartbeat_retries = retries;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_heartbeat_timeout_typed(idle, extend, retries);
            handle.update(move |s, _| {
                if let Err(e) = res {
                    s.push_notice(
                        NoticeKind::Error,
                        "Heartbeat save failed",
                        Some(e),
                        Some("agents"),
                    );
                }
            });
        });
    }

    pub fn wag_rotate_keys_action(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::wag_rotate_keys();
            let status = watchman_engine::fetch_agent_engine_status();
            handle.update(move |s, _| {
                s.agent_sec.agent_engine = status;
                match res {
                    Ok(_) => s.push_notice(
                        NoticeKind::Success,
                        "WAG Ed25519 signing keys rotated",
                        None,
                        Some("wag"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "WAG key rotation failed",
                        Some(e),
                        Some("wag"),
                    ),
                }
            });
        });
    }

    pub fn wag_issue_grant_action(&mut self) {
        let subj = self.agent_sec.wag_subject_input.text.trim().to_string();
        let scope = self.agent_sec.wag_scope_input.text.trim().to_string();
        if subj.is_empty() {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::wag_issue_typed(&subj, &scope);
            let status = watchman_engine::fetch_agent_engine_status();
            handle.update(move |s, _| {
                s.agent_sec.agent_engine = status;
                match res {
                    Ok(_) => s.push_notice(
                        NoticeKind::Success,
                        format!("Issued WAG token for {subj}"),
                        None,
                        Some("wag"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "WAG issue failed",
                        Some(e),
                        Some("wag"),
                    ),
                }
            });
        });
    }

    // ── Chat Actions ──────────────────────────────────────────────────────
    pub fn persist_chat_prefs(&self) {
        if self.app_handle.is_none() {
            return;
        }
        let _ = watchman_engine::save_chat_prefs(&self.agent_sec.chat_prefs);
    }

    pub fn refresh_chat_settings(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let health = watchman_engine::inbrowse_health();
            let text = if health {
                Some("inbrowse (:9187) online & ready for auto-snapshots".into())
            } else {
                Some("inbrowse (:9187) offline — start under Settings › Services".into())
            };
            handle.update(move |s, _| {
                s.agent_sec.browser_health_text = text;
            });
        });
    }

    // ── Design Actions ────────────────────────────────────────────────────
    pub fn persist_design_prefs(&self) {
        if self.app_handle.is_none() {
            return;
        }
        let _ = watchman_engine::save_design_prefs(&self.agent_sec.design_prefs);
    }

    pub fn refresh_design_settings(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let models = watchman_engine::fetch_studio_models_typed().unwrap_or_default();
            handle.update(move |s, _| {
                s.agent_sec.studio_models = models;
            });
        });
    }

    pub fn toggle_design_model_enabled(&mut self, id: &str) {
        if let Some(pos) = self
            .agent_sec
            .design_prefs
            .disabled_model_ids
            .iter()
            .position(|m| m == id)
        {
            self.agent_sec.design_prefs.disabled_model_ids.remove(pos);
        } else {
            self.agent_sec
                .design_prefs
                .disabled_model_ids
                .push(id.to_string());
        }
        self.persist_design_prefs();
    }

    pub fn add_custom_design_model_action(&mut self) {
        let id = self.agent_sec.custom_model_id_input.text.trim().to_string();
        if id.is_empty() {
            return;
        }
        let label = self.agent_sec.custom_model_label_input.text.trim().to_string();
        let prov = match self.agent_sec.custom_model_provider.as_str() {
            "atlas" => "Atlas Cloud",
            "runware" => "Runware",
            _ => "fal.ai",
        };
        self.agent_sec
            .design_prefs
            .custom_models
            .retain(|m| m.id != id);
        self.agent_sec.design_prefs.custom_models.push(StudioModelRecord {
            id: id.clone(),
            label: if label.is_empty() { id.clone() } else { label },
            provider_label: prov.into(),
            modality: self.agent_sec.custom_model_modality.clone(),
            custom: true,
        });
        self.agent_sec.custom_model_id_input = TextEdit::new("");
        self.agent_sec.custom_model_label_input = TextEdit::new("");
        self.persist_design_prefs();
        self.push_notice(
            NoticeKind::Success,
            format!("Added custom Studio model {id}"),
            None,
            Some("design"),
        );
    }

    pub fn remove_custom_design_model_action(&mut self, id: &str) {
        self.agent_sec
            .design_prefs
            .custom_models
            .retain(|m| m.id != id);
        self.persist_design_prefs();
    }

    // ── Research Actions ──────────────────────────────────────────────────
    pub fn persist_and_sync_research(&self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let prefs = self.agent_sec.research_prefs.clone();
        let _ = watchman_engine::save_research_prefs(&prefs);
        std::thread::spawn(move || {
            let mut errs: Vec<String> = Vec::new();
            if let Err(e) = watchman_engine::sync_research_settings_to_engine(&prefs) {
                errs.push(format!("settings: {e}"));
            }
            if let Err(e) = watchman_engine::sync_research_connectors_to_engine(&prefs.connectors) {
                errs.push(format!("keys/connectors: {e}"));
            }
            if !errs.is_empty() {
                let detail = errs.join("; ");
                handle.update(move |s, _| {
                    s.push_notice(
                        NoticeKind::Error,
                        "Research sync to memory engine failed",
                        Some(detail),
                        Some("research"),
                    );
                });
            }
        });
    }

    pub fn sync_research_at_boot(&mut self) {
        if self.app_handle.is_none() {
            return;
        }
        let prefs = self.agent_sec.research_prefs.clone();
        std::thread::spawn(move || {
            let backoff_secs = [0u64, 5, 15, 30];
            for (attempt, wait_s) in backoff_secs.iter().enumerate() {
                if *wait_s > 0 {
                    std::thread::sleep(std::time::Duration::from_secs(*wait_s));
                }
                let s_res = watchman_engine::sync_research_settings_to_engine(&prefs);
                let k_res = watchman_engine::sync_research_connectors_to_engine(&prefs.connectors);
                if s_res.is_ok() && k_res.is_ok() {
                    watchman_engine::app_log_line(
                        "research.sync",
                        &format!("boot sync ok on attempt {}", attempt + 1),
                    );
                    return;
                }
                if attempt + 1 == backoff_secs.len() {
                    watchman_engine::app_log_line(
                        "research.sync",
                        &format!(
                            "boot sync failed: settings={:?} keys={:?}",
                            s_res.err(),
                            k_res.err()
                        ),
                    );
                }
            }
        });
    }

    pub fn refresh_research_settings(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let settings_res = watchman_engine::fetch_research_settings_from_engine();
            let keys_res = watchman_engine::fetch_research_keys_typed();
            let cats_res = watchman_engine::fetch_research_categories_list();
            handle.update(move |s, _| {
                let mut errs: Vec<String> = Vec::new();
                match settings_res {
                    Ok(snap) => {
                        s.agent_sec.research_usage = snap.usage;
                    }
                    Err(e) => errs.push(format!("settings: {e}")),
                }
                match keys_res {
                    Ok(keys) => {
                        s.agent_sec.research_keys = keys;
                    }
                    Err(e) => errs.push(format!("keys: {e}")),
                }
                match cats_res {
                    Ok(cats) => {
                        s.agent_sec.research_categories = cats;
                    }
                    Err(e) => errs.push(format!("categories: {e}")),
                }
                if !errs.is_empty() {
                    s.push_notice(
                        NoticeKind::Warning,
                        "Could not refresh all research settings from inmem",
                        Some(errs.join("; ")),
                        Some("research"),
                    );
                }
            });
        });
    }

    pub fn toggle_research_source(&mut self, source_id: &str) {
        if let Some(pos) = self
            .agent_sec
            .research_prefs
            .enabled_sources
            .iter()
            .position(|x| x == source_id)
        {
            self.agent_sec.research_prefs.enabled_sources.remove(pos);
        } else {
            self.agent_sec
                .research_prefs
                .enabled_sources
                .push(source_id.to_string());
        }
        self.persist_and_sync_research();
    }

    pub fn save_research_key_action(&mut self, clear: bool) {
        let id = self.agent_sec.research_key_id.clone();
        let is_google_pair = id == "google";
        let val = if clear {
            None
        } else {
            let v = self.agent_sec.research_key_val_input.text.trim().to_string();
            if v.is_empty()
                && (!is_google_pair
                    || self.agent_sec.research_key_id2_input.text.trim().is_empty())
            {
                return;
            }
            (!v.is_empty()).then_some(v)
        };
        let val2 = if clear {
            None
        } else if is_google_pair {
            let v2 = self.agent_sec.research_key_id2_input.text.trim().to_string();
            (!v2.is_empty()).then_some(v2)
        } else {
            None
        };
        self.agent_sec.research_key_val_input = TextEdit::new("");
        if is_google_pair {
            self.agent_sec.research_key_id2_input = TextEdit::new("");
        }
        let Some(handle) = self.app_handle.clone() else {
            if let Some(k) = self.agent_sec.research_keys.iter_mut().find(|k| k.id == id) {
                k.saved = !clear && val.is_some();
            }
            if is_google_pair
                && let Some(k2) = self
                    .agent_sec
                    .research_keys
                    .iter_mut()
                    .find(|k| k.id == "google_engine_id")
            {
                k2.saved = !clear && val2.is_some();
            }
            return;
        };
        std::thread::spawn(move || {
            let mut res: Result<(), String> = Ok(());
            if clear || val.is_some() {
                res = watchman_engine::save_research_key(&id, val.as_deref());
            }
            if res.is_ok() && is_google_pair && (clear || val2.is_some()) {
                res = watchman_engine::save_research_key("google_engine_id", val2.as_deref());
            }
            let keys_res = watchman_engine::fetch_research_keys_typed();
            handle.update(move |s, _| {
                match keys_res {
                    Ok(keys) => s.agent_sec.research_keys = keys,
                    Err(e) => s.push_notice(
                        NoticeKind::Warning,
                        "Could not refresh research key status",
                        Some(e),
                        Some("research"),
                    ),
                }
                match res {
                    Ok(()) => s.push_notice(
                        NoticeKind::Success,
                        if clear {
                            format!("Cleared {id} search key")
                        } else {
                            format!("Saved {id} search key")
                        },
                        None,
                        Some("research"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Research key update failed",
                        Some(e),
                        Some("research"),
                    ),
                }
            });
        });
    }

    // ── Voice Actions ─────────────────────────────────────────────────────
    /// Syncs `agent_sec.voice_prefs` into live `self.voice` runtime fields immediately and persists
    /// `voice-settings.json` so changes in Settings › Voice take effect without restarting.
    /// Topic: voice settings
    pub fn persist_voice_prefs(&mut self) {
        // Mirror persisted VoicePrefs into the live runtime VoiceConfig read by `composer_voice.rs`.
        self.voice.spoken_send = self.agent_sec.voice_prefs.spoken_send;
        self.voice.auto_send = self.agent_sec.voice_prefs.auto_send;
        self.voice.pause_ms = self.agent_sec.voice_prefs.auto_send_ms;
        self.voice.haru_filter = self.agent_sec.voice_prefs.haru_filter;
        self.voice.live_narration = self.agent_sec.voice_prefs.live_narration;
        self.voice.noise_suppression = self.agent_sec.voice_prefs.noise_suppression;
        if self.app_handle.is_none() {
            return;
        }
        let _ = watchman_engine::save_voice_prefs(&self.agent_sec.voice_prefs);
    }

    pub fn refresh_voice_settings(&mut self) {
        self.deep.microphones = watchman_engine::list_input_microphones();
        self.probe_voice_daemons_action();
        self.refresh_rustpotter_status_action();
        if !self.general.voices_loaded && !self.general.voices_loading {
            self.refresh_general_voices();
        }
    }

    pub fn toggle_gemini_tts_action(&mut self, on: bool) {
        self.agent_sec.prefer_gemini_tts = on;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::update_api_pool_config(None, None, Some(on));
            handle.update(move |s, _| {
                if let Err(e) = res {
                    s.push_notice(
                        NoticeKind::Error,
                        "Gemini TTS update failed",
                        Some(e),
                        Some("voice"),
                    );
                }
            });
        });
    }

    pub fn probe_streaming_tts_action(&mut self) {
        let sample = self.agent_sec.voice_test_text.text.trim().to_string();
        let text = if sample.is_empty() {
            "Watchman streaming voice probe.".to_string()
        } else {
            sample
        };
        let voice = self.agent_sec.voice_prefs.engine_voice.clone();
        let Some(handle) = self.app_handle.clone() else {
            self.push_notice(
                NoticeKind::Info,
                "Streaming TTS probe queued",
                None,
                Some("voice"),
            );
            return;
        };
        std::thread::spawn(move || {
            let voice_opt = (!voice.trim().is_empty()).then_some(voice.as_str());
            let res = watchman_engine::probe_tts_speak_stream(&text, voice_opt);
            handle.update(move |s, _| match res {
                Ok(bytes) => s.push_notice(
                    NoticeKind::Success,
                    "Streaming TTS ready",
                    Some(format!("Received {bytes} audio bytes from /memory/tts/speak/stream.")),
                    Some("voice"),
                ),
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Streaming TTS probe failed",
                    Some(e),
                    Some("voice"),
                ),
            });
        });
    }

    pub fn probe_gemini_live_session_action(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            self.push_notice(
                NoticeKind::Info,
                "Gemini Live session probe queued",
                None,
                Some("voice"),
            );
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::create_gemini_live_session();
            handle.update(move |s, _| match res {
                Ok(v) => {
                    let model = v
                        .get("model")
                        .and_then(|x| x.as_str())
                        .unwrap_or("gemini-live");
                    s.push_notice(
                        NoticeKind::Success,
                        "Gemini Live session ready",
                        Some(format!("Provisioned live voice session ({model}).")),
                        Some("voice"),
                    );
                }
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Gemini Live session failed",
                    Some(e),
                    Some("voice"),
                ),
            });
        });
    }

    pub fn try_voice_reply_action(&mut self) {
        let sample = self.agent_sec.voice_test_text.text.trim().to_string();
        let text_to_say = if sample.is_empty() {
            "Watchman voice synthesis is ready.".to_string()
        } else {
            sample
        };
        let source = self.agent_sec.voice_prefs.voice_source.clone();
        let voice = if source == "system" {
            self.agent_sec.voice_prefs.system_voice.clone()
        } else {
            self.agent_sec.voice_prefs.engine_voice.clone()
        };
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let use_system = source == "system";
        std::thread::spawn(move || {
            let voice_opt = (!voice.trim().is_empty()).then_some(voice.as_str());
            if let Err(err) =
                watchman_engine::speak_notification_blocking(&text_to_say, use_system, voice_opt)
            {
                handle.update(move |s, _| {
                    s.push_notice(
                        NoticeKind::Error,
                        "Voice reply playback failed",
                        Some(err),
                        Some("voice"),
                    );
                });
            }
        });
    }

    // ── Local Models Actions ──────────────────────────────────────────────
    pub fn refresh_local_models_settings(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let snap = watchman_engine::fetch_local_models_snapshot();
            let choice = watchman_engine::load_local_speech_choice();
            handle.update(move |s, _| {
                s.agent_sec.local_models = snap;
                s.agent_sec.local_speech_choice = choice;
            });
        });
    }

    pub fn choose_local_speech_model_action(&mut self, value: &'static str) {
        self.agent_sec.local_speech_choice = value.into();
        self.agent_sec.local_models_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.local_models_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_local_speech_choice(value);
            handle.update(move |s, _| {
                s.agent_sec.local_models_busy = false;
                match res {
                    Ok(snap) => {
                        s.agent_sec.local_models = snap;
                        s.push_notice(
                            NoticeKind::Success,
                            format!("Speech model set to {value} (replan requested)"),
                            None,
                            Some("local-models"),
                        );
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Could not save speech model choice",
                        Some(e),
                        Some("local-models"),
                    ),
                }
            });
        });
    }

    pub fn restart_local_engine_action(&mut self) {
        self.agent_sec.local_models_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.local_models_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::restart_inmem_engine();
            let snap = watchman_engine::fetch_local_models_snapshot();
            handle.update(move |s, _| {
                s.agent_sec.local_models_busy = false;
                s.agent_sec.local_models = snap;
                match res {
                    Ok(()) => {
                        s.push_notice(
                            NoticeKind::Success,
                            "Inmem engine restarted",
                            Some("Reloaded setup-sources.json and local models.".into()),
                            Some("local-models"),
                        );
                        s.refresh_engines();
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Engine restart failed",
                        Some(e),
                        Some("local-models"),
                    ),
                }
            });
        });
    }

    pub fn test_local_llm_action(&mut self) {
        if self.agent_sec.llm_test_busy {
            return;
        }
        let prompt = self.agent_sec.llm_test_prompt.text.trim().to_string();
        if prompt.is_empty() {
            return;
        }
        self.agent_sec.llm_test_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.llm_test_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::test_local_llm_prompt(&prompt);
            handle.update(move |s, _| {
                s.agent_sec.llm_test_busy = false;
                match res {
                    Ok(reply) => s.agent_sec.llm_test_reply = Some(reply),
                    Err(e) => {
                        s.agent_sec.llm_test_reply = Some(format!("Error: {e}"));
                    }
                }
            });
        });
    }

    // ── Skills Actions ────────────────────────────────────────────────────
    pub fn refresh_skills_settings(&mut self) {
        self.refresh_http_host();
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let list = watchman_engine::fetch_skills_full(&cwd);
            handle.update(move |s, _| {
                s.agent_sec.skills_list = list;
            });
        });
    }

    pub fn toggle_skill_enabled_action(&mut self, path: String, enabled: bool) {
        if let Some(sk) = self.agent_sec.skills_list.iter_mut().find(|s| s.path == path) {
            sk.enabled = enabled;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::set_skill_enabled(&path, enabled);
            handle.update(move |s, _| {
                if let Err(e) = res {
                    s.push_notice(
                        NoticeKind::Error,
                        "Could not toggle skill",
                        Some(e),
                        Some("skills"),
                    );
                }
            });
        });
    }

    pub fn set_skill_category_action(&mut self, path: String, category: String) {
        let mut skill_name = String::new();
        if let Some(sk) = self
            .agent_sec
            .skills_list
            .iter_mut()
            .find(|s| s.path == path || s.name == path)
        {
            sk.category = category.clone();
            skill_name = sk.name.clone();
        }
        if skill_name.trim().is_empty() {
            skill_name = std::path::Path::new(&path)
                .file_stem()
                .and_then(|n| n.to_str())
                .unwrap_or(&path)
                .to_string();
        }
        let Some(handle) = self.app_handle.clone() else {
            self.push_notice(
                NoticeKind::Success,
                format!("Skill category set to {category}"),
                None,
                Some("skills"),
            );
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::set_skill_category(&skill_name, &category);
            handle.update(move |s, _| match res {
                Ok(_) => s.push_notice(
                    NoticeKind::Success,
                    format!("Skill category updated to {category}"),
                    None,
                    Some("skills"),
                ),
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Skill category update failed",
                    Some(e),
                    Some("skills"),
                ),
            });
        });
    }

    pub fn assign_skill_to_project_action(&mut self, path: String) {
        let cwd = self.active_workspace_cwd();
        if cwd.is_empty() {
            self.push_notice(
                NoticeKind::Info,
                "Open a project folder first to assign this skill.",
                None,
                Some("skills"),
            );
            return;
        }
        let skill_cat = self
            .agent_sec
            .skills_list
            .iter()
            .find(|s| s.path == path || s.name == path)
            .map(|s| s.category.trim().to_string())
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| "general".to_string());
        let categories = vec![skill_cat.clone()];
        let Some(handle) = self.app_handle.clone() else {
            self.push_notice(
                NoticeKind::Success,
                "Skill assigned to active project",
                Some(cwd),
                Some("skills"),
            );
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::set_skill_project(&cwd, &categories);
            handle.update(move |s, _| match res {
                Ok(_) => s.push_notice(
                    NoticeKind::Success,
                    format!("Assigned skill category \"{skill_cat}\" to project"),
                    Some(cwd),
                    Some("skills"),
                ),
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Skill project assignment failed",
                    Some(e),
                    Some("skills"),
                ),
            });
        });
    }

    pub fn create_skill_action(&mut self) {
        let name = self.agent_sec.skill_name_in.text.trim().to_string();
        let desc = self.agent_sec.skill_desc_in.text.trim().to_string();
        let body = self.agent_sec.skill_body_in.text.trim().to_string();
        if name.is_empty() {
            return;
        }
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        self.agent_sec.skill_name_in = TextEdit::new("");
        self.agent_sec.skill_desc_in = TextEdit::new("");
        self.agent_sec.skill_body_in = TextEdit::new("");
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::add_skill(&name, &desc, &body);
            let list = watchman_engine::fetch_skills_full(&cwd);
            handle.update(move |s, _| {
                s.agent_sec.skills_list = list;
                match res {
                    Ok(_) => s.push_notice(
                        NoticeKind::Success,
                        format!("Added skill {name}"),
                        None,
                        Some("skills"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Could not add skill",
                        Some(e),
                        Some("skills"),
                    ),
                }
            });
        });
    }

    pub fn create_skill_task_action(&mut self) {
        let title = self.agent_sec.task_title_in.text.trim().to_string();
        let goal = self.agent_sec.task_goal_in.text.trim().to_string();
        if title.is_empty() {
            return;
        }
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        self.agent_sec.task_title_in = TextEdit::new("");
        self.agent_sec.task_goal_in = TextEdit::new("");
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::create_task_blackboard(&cwd, &title, &goal);
            handle.update(move |s, _| match res {
                Ok(_) => {
                    s.push_notice(
                        NoticeKind::Success,
                        format!("Created task {title}"),
                        None,
                        Some("tasks"),
                    );
                    s.refresh_http_host();
                }
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Task creation failed",
                    Some(e),
                    Some("tasks"),
                ),
            });
        });
    }

    // ── Plugins Actions ───────────────────────────────────────────────────
    pub fn refresh_plugins_settings(&mut self) {
        self.deep.claude_plugins = watchman_engine::list_installed_claude_plugins();
        self.deep.official_claude_plugins =
            watchman_engine::list_official_claude_marketplace_plugins();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let auths = watchman_engine::fetch_plugin_auth_list();
            let sources = watchman_engine::fetch_mcp_sources_list();
            handle.update(move |s, _| {
                s.agent_sec.plugin_auths = auths;
                s.agent_sec.plugin_sources = sources;
            });
        });
    }

    pub fn verify_plugin_sha256_action(&mut self, path: String) {
        let msg = match watchman_engine::verify_plugin_manifest_sha256(&path) {
            Ok(hex) => format!("Manifest SHA-256: {hex}"),
            Err(e) => format!("Verification failed: {e}"),
        };
        self.deep.plugin_verify_result = Some(msg);
    }

    pub fn install_claude_plugin_action(&mut self) {
        let spec = self.agent_sec.plugin_install_in.text.trim().to_string();
        if spec.is_empty() || self.agent_sec.plugin_cli_busy {
            return;
        }
        self.agent_sec.plugin_install_in = TextEdit::new("");
        self.install_claude_plugin_spec_action(spec);
    }

    pub fn install_claude_plugin_spec_action(&mut self, spec: String) {
        if spec.trim().is_empty() || self.agent_sec.plugin_cli_busy {
            return;
        }
        self.agent_sec.plugin_cli_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.plugin_cli_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::install_claude_plugin(&spec);
            let plugins = watchman_engine::list_installed_claude_plugins();
            let official = watchman_engine::list_official_claude_marketplace_plugins();
            handle.update(move |s, _| {
                s.agent_sec.plugin_cli_busy = false;
                s.deep.claude_plugins = plugins;
                s.deep.official_claude_plugins = official;
                match res {
                    Ok(msg) => {
                        s.deep.plugin_verify_result = Some(msg.clone());
                        s.push_notice(NoticeKind::Success, format!("Installed plugin {spec}"), Some(msg), Some("plugins"));
                    }
                    Err(e) => s.push_notice(NoticeKind::Error, format!("Plugin install failed: {spec}"), Some(e), Some("plugins")),
                }
            });
        });
    }

    pub fn toggle_claude_plugin_enabled_action(
        &mut self,
        id: String,
        scope: String,
        project_path: Option<String>,
        enable: bool,
    ) {
        if self.agent_sec.plugin_cli_busy {
            return;
        }
        self.agent_sec.plugin_cli_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.plugin_cli_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = if enable {
                watchman_engine::enable_claude_plugin_scoped(&id, &scope, project_path.as_deref())
            } else {
                watchman_engine::disable_claude_plugin_scoped(&id, &scope, project_path.as_deref())
            };
            let plugins = watchman_engine::list_installed_claude_plugins();
            handle.update(move |s, _| {
                s.agent_sec.plugin_cli_busy = false;
                s.deep.claude_plugins = plugins;
                match res {
                    Ok(msg) => {
                        s.deep.plugin_verify_result = Some(msg.clone());
                        s.push_notice(
                            NoticeKind::Success,
                            format!("{} plugin {id}", if enable { "Enabled" } else { "Disabled" }),
                            Some(msg),
                            Some("plugins"),
                        );
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        format!("Plugin toggle failed: {id}"),
                        Some(e),
                        Some("plugins"),
                    ),
                }
            });
        });
    }

    pub fn repair_claude_plugin_action(
        &mut self,
        id: String,
        scope: String,
        project_path: Option<String>,
    ) {
        if self.agent_sec.plugin_cli_busy {
            return;
        }
        self.agent_sec.plugin_cli_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.plugin_cli_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res =
                watchman_engine::repair_claude_plugin_scoped(&id, &scope, project_path.as_deref());
            let plugins = watchman_engine::list_installed_claude_plugins();
            let official = watchman_engine::list_official_claude_marketplace_plugins();
            handle.update(move |s, _| {
                s.agent_sec.plugin_cli_busy = false;
                s.deep.claude_plugins = plugins;
                s.deep.official_claude_plugins = official;
                match res {
                    Ok(msg) => {
                        s.deep.plugin_verify_result = Some(msg.clone());
                        s.push_notice(
                            NoticeKind::Success,
                            format!("Repaired plugin {id}"),
                            Some(msg),
                            Some("plugins"),
                        );
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        format!("Plugin repair failed: {id}"),
                        Some(e),
                        Some("plugins"),
                    ),
                }
            });
        });
    }

    pub fn update_claude_plugin_action(
        &mut self,
        id: String,
        scope: String,
        project_path: Option<String>,
    ) {
        if self.agent_sec.plugin_cli_busy {
            return;
        }
        self.agent_sec.plugin_cli_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.plugin_cli_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res =
                watchman_engine::update_claude_plugin_scoped(&id, &scope, project_path.as_deref());
            let plugins = watchman_engine::list_installed_claude_plugins();
            let official = watchman_engine::list_official_claude_marketplace_plugins();
            handle.update(move |s, _| {
                s.agent_sec.plugin_cli_busy = false;
                s.deep.claude_plugins = plugins;
                s.deep.official_claude_plugins = official;
                match res {
                    Ok(msg) => {
                        s.deep.plugin_verify_result = Some(msg.clone());
                        s.push_notice(NoticeKind::Success, format!("Updated plugin {id}"), Some(msg), Some("plugins"));
                    }
                    Err(e) => s.push_notice(NoticeKind::Error, format!("Plugin update failed: {id}"), Some(e), Some("plugins")),
                }
            });
        });
    }

    pub fn uninstall_claude_plugin_action(
        &mut self,
        id: String,
        scope: String,
        project_path: Option<String>,
    ) {
        if self.agent_sec.plugin_cli_busy {
            return;
        }
        self.agent_sec.plugin_cli_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.plugin_cli_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::uninstall_claude_plugin_scoped(
                &id,
                &scope,
                project_path.as_deref(),
            );
            let plugins = watchman_engine::list_installed_claude_plugins();
            let official = watchman_engine::list_official_claude_marketplace_plugins();
            handle.update(move |s, _| {
                s.agent_sec.plugin_cli_busy = false;
                s.deep.claude_plugins = plugins;
                s.deep.official_claude_plugins = official;
                match res {
                    Ok(msg) => {
                        s.deep.plugin_verify_result = Some(msg.clone());
                        s.push_notice(NoticeKind::Info, format!("Removed plugin {id}"), Some(msg), Some("plugins"));
                    }
                    Err(e) => s.push_notice(NoticeKind::Error, format!("Plugin uninstall failed: {id}"), Some(e), Some("plugins")),
                }
            });
        });
    }

    pub fn start_plugin_oauth_action(&mut self, server: String) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::start_plugin_oauth(&server).and_then(|url| {
                watchman_engine::open_external_url(&url)?;
                Ok(url)
            });
            let auths = watchman_engine::fetch_plugin_auth_list();
            handle.update(move |s, _| {
                s.agent_sec.plugin_auths = auths;
                match res {
                    Ok(_) => s.push_notice(
                        NoticeKind::Success,
                        format!("Opened browser sign-in for {server}"),
                        Some("Complete sign-in in your browser, then click Refresh.".into()),
                        Some("plugins"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        format!("Plugin sign-in failed for {server}"),
                        Some(e),
                        Some("plugins"),
                    ),
                }
            });
        });
    }

    pub fn save_plugin_auth_action(&mut self) {
        let server = self.agent_sec.plugin_auth_server_in.text.trim().to_string();
        let name = self.agent_sec.plugin_auth_name_in.text.trim().to_string();
        let val = self.agent_sec.plugin_auth_val_in.text.trim().to_string();
        if server.is_empty() || val.is_empty() {
            return;
        }
        self.agent_sec.plugin_auth_val_in = TextEdit::new("");
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_plugin_auth_key(
                &server,
                if name.is_empty() { "api_key" } else { &name },
                &val,
            );
            let auths = watchman_engine::fetch_plugin_auth_list();
            handle.update(move |s, _| {
                s.agent_sec.plugin_auths = auths;
                match res {
                    Ok(_) => s.push_notice(
                        NoticeKind::Success,
                        format!("Saved credentials for {server}"),
                        None,
                        Some("plugins"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Plugin auth failed",
                        Some(e),
                        Some("plugins"),
                    ),
                }
            });
        });
    }

    pub fn sign_out_plugin_auth_action(&mut self, server: String) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::sign_out_plugin_auth(&server);
            let auths = watchman_engine::fetch_plugin_auth_list();
            handle.update(move |s, _| {
                s.agent_sec.plugin_auths = auths;
                if let Err(e) = res {
                    s.push_notice(
                        NoticeKind::Error,
                        "Sign-out failed",
                        Some(e),
                        Some("plugins"),
                    );
                }
            });
        });
    }

    // ── Guards Actions ────────────────────────────────────────────────────
    pub fn refresh_guards_settings(&mut self) {
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let snap = watchman_engine::fetch_guards_full(&cwd);
            handle.update(move |s, _| {
                s.agent_sec.guards = snap;
            });
        });
    }

    pub fn set_guard_autopilot_settings_action(&mut self, on: bool) {
        self.agent_sec.guards.autopilot = on;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::set_guard_autopilot(on);
            handle.update(move |s, _| {
                if let Err(e) = res {
                    s.push_notice(
                        NoticeKind::Error,
                        "Autopilot update failed",
                        Some(e),
                        Some("guards"),
                    );
                }
            });
        });
    }

    pub fn toggle_guard_owner_approval_off_action(&mut self, off: bool) {
        self.agent_sec.guards.owner_approval_off = off;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::set_owner_approval_off_typed(off);
            handle.update(move |s, _| {
                if let Err(e) = res {
                    s.push_notice(
                        NoticeKind::Error,
                        "Guard update failed",
                        Some(e),
                        Some("guards"),
                    );
                }
            });
        });
    }

    pub fn toggle_guard_check_action(&mut self, key: String, always: bool) {
        if let Some(c) = self
            .agent_sec
            .guards
            .checks
            .iter_mut()
            .find(|c| c.key == key)
        {
            c.always = always;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let _ = watchman_engine::set_guard_check_typed(&key, always);
            handle.update(|_, _| {});
        });
    }

    pub fn set_all_guard_checks_action(&mut self, always: bool) {
        for c in &mut self.agent_sec.guards.checks {
            c.always = always;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let _ = watchman_engine::set_all_guard_checks_typed(always);
            handle.update(move |s, _| {
                s.push_notice(
                    NoticeKind::Info,
                    if always {
                        "All guard checks set to Allow always"
                    } else {
                        "All guard checks set to Strict"
                    },
                    None,
                    Some("guards"),
                );
            });
        });
    }

    pub fn arm_guard_once_action(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::arm_guard_once_typed();
            handle.update(move |s, _| match res {
                Ok(()) => s.push_notice(
                    NoticeKind::Success,
                    "Armed: the next confirmable action passes once",
                    None,
                    Some("guards"),
                ),
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Arm once failed",
                    Some(e),
                    Some("guards"),
                ),
            });
        });
    }

    pub fn adopt_guard_baseline_action(&mut self) {
        let cwd = self.active_workspace_cwd();
        if cwd.trim().is_empty() {
            self.push_notice(
                NoticeKind::Info,
                "Open a project folder first to adopt its guard baseline.",
                None,
                Some("guards"),
            );
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            self.push_notice(
                NoticeKind::Success,
                "Guard baseline adopted",
                Some(cwd),
                Some("guards"),
            );
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::adopt_guard_baseline(&cwd);
            handle.update(move |s, _| match res {
                Ok(_) => s.push_notice(
                    NoticeKind::Success,
                    "Guard baseline adopted",
                    Some("Current repo state recorded as the clean guard baseline.".into()),
                    Some("guards"),
                ),
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Adopt baseline failed",
                    Some(e),
                    Some("guards"),
                ),
            });
        });
    }

    pub fn set_guard_escalation_action(&mut self, repeat: Option<u32>, revise: Option<u32>) {
        if let Some(n) = repeat {
            self.agent_sec.guard_repeat_limit = n;
        }
        if let Some(n) = revise {
            self.agent_sec.guard_max_revise = n;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let _ = watchman_engine::set_guard_escalation_limits_typed(repeat, revise);
            handle.update(|_, _| {});
        });
    }

    pub fn add_guard_approval_action(&mut self) {
        let path = self.agent_sec.approval_path_in.text.trim().to_string();
        if path.is_empty() {
            return;
        }
        let sym = self.agent_sec.approval_symbol_in.text.trim().to_string();
        let gate = self.agent_sec.approval_gate_in.text.trim().to_string();
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        self.agent_sec.approval_path_in = TextEdit::new("");
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::add_approved_edit_typed(&cwd, &path, &sym, &gate);
            let snap = watchman_engine::fetch_guards_full(&cwd);
            handle.update(move |s, _| {
                s.agent_sec.guards = snap;
                if let Err(e) = res {
                    s.push_notice(
                        NoticeKind::Error,
                        "Could not add approved edit",
                        Some(e),
                        Some("guards"),
                    );
                }
            });
        });
    }

    pub fn revoke_guard_approval_action(&mut self, id: String) {
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.guards.approvals.retain(|a| a.id != id);
            return;
        };
        std::thread::spawn(move || {
            let _ = watchman_engine::revoke_approved_edit_typed(&cwd, &id);
            let snap = watchman_engine::fetch_guards_full(&cwd);
            handle.update(move |s, _| {
                s.agent_sec.guards = snap;
            });
        });
    }

    pub fn dismiss_audit_finding_action(&mut self, id: String) {
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.guards.findings.retain(|f| f.id != id);
            return;
        };
        std::thread::spawn(move || {
            let _ = watchman_engine::dismiss_audit_finding(&id);
            let snap = watchman_engine::fetch_guards_full(&cwd);
            handle.update(move |s, _| {
                s.agent_sec.guards = snap;
            });
        });
    }

    // ── Rules Actions ─────────────────────────────────────────────────────
    pub fn refresh_rules_settings(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let list = watchman_engine::fetch_rules_full();
            handle.update(move |s, _| {
                s.agent_sec.rules_list = list;
            });
        });
    }

    pub fn open_rule_view_action(&mut self, id: String) {
        self.agent_sec.rule_view_id = Some(id);
        self.agent_sec.rule_editing = false;
    }

    pub fn close_rule_view_action(&mut self) {
        self.agent_sec.rule_view_id = None;
        self.agent_sec.rule_editing = false;
    }

    pub fn start_rule_edit_action(&mut self, id: String) {
        if let Some(r) = self.agent_sec.rules_list.iter().find(|r| r.id == id).cloned() {
            let body = watchman_engine::rule_body_text(&r.text);
            let (always, actions) = watchman_engine::parse_rule_tags(&r.text);
            self.agent_sec.rule_view_id = Some(r.id);
            self.agent_sec.rule_edit_draft = TextEdit::new(&body);
            self.agent_sec.rule_edit_always = always;
            self.agent_sec.rule_edit_actions = actions;
            self.agent_sec.rule_editing = true;
        }
    }

    pub fn toggle_rule_add_action(&mut self, key: &str) {
        if let Some(pos) = self.agent_sec.rule_add_actions.iter().position(|k| k == key) {
            self.agent_sec.rule_add_actions.remove(pos);
        } else {
            self.agent_sec.rule_add_actions.push(key.to_string());
        }
    }

    pub fn toggle_rule_edit_action(&mut self, key: &str) {
        if let Some(pos) = self.agent_sec.rule_edit_actions.iter().position(|k| k == key) {
            self.agent_sec.rule_edit_actions.remove(pos);
        } else {
            self.agent_sec.rule_edit_actions.push(key.to_string());
        }
    }

    pub fn save_rule_edit_action(&mut self) {
        let Some(id) = self.agent_sec.rule_view_id.clone() else {
            return;
        };
        let draft = self.agent_sec.rule_edit_draft.text.trim().to_string();
        if draft.is_empty() {
            return;
        }
        let always = self.agent_sec.rule_edit_always;
        let actions = self.agent_sec.rule_edit_actions.clone();
        self.agent_sec.rule_editing = false;
        let Some(handle) = self.app_handle.clone() else {
            if let Some(r) = self.agent_sec.rules_list.iter_mut().find(|r| r.id == id) {
                r.text = watchman_engine::with_rule_tags(&draft, always, &actions);
                r.always = always;
                r.actions = actions;
            }
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::edit_rule_full(&id, &draft, always, &actions);
            let list = watchman_engine::fetch_rules_full();
            handle.update(move |s, _| {
                s.agent_sec.rules_list = list;
                match res {
                    Ok(()) => s.push_notice(NoticeKind::Success, "Rule saved", None, Some("rules")),
                    Err(e) => s.push_notice(NoticeKind::Error, "Could not save rule", Some(e), Some("rules")),
                }
            });
        });
    }

    pub fn add_rule_full_action(&mut self) {
        let title = self.host.rule_title_input.text.trim().to_string();
        let body = self.host.rule_body_input.text.trim().to_string();
        let combined = if title.is_empty() {
            body
        } else if body.is_empty() {
            title
        } else {
            format!("{title} — {body}")
        };
        if combined.is_empty() {
            return;
        }
        let always = self.agent_sec.rule_always;
        let actions = self.agent_sec.rule_add_actions.clone();
        self.host.rule_title_input = TextEdit::new("");
        self.host.rule_body_input = TextEdit::new("");
        self.agent_sec.rule_add_actions.clear();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_rule_full(&combined, always, &actions);
            let list = watchman_engine::fetch_rules_full();
            handle.update(move |s, _| {
                s.agent_sec.rules_list = list;
                match res {
                    Ok(()) => s.push_notice(NoticeKind::Success, "Rule added to inmem", None, Some("rules")),
                    Err(e) => s.push_notice(NoticeKind::Error, "Rule save failed", Some(e), Some("rules")),
                }
            });
        });
    }

    pub fn delete_rule_action(&mut self, id: String) {
        if self.agent_sec.rule_view_id.as_deref() == Some(id.as_str()) {
            self.agent_sec.rule_view_id = None;
            self.agent_sec.rule_editing = false;
        }
        let Some(handle) = self.app_handle.clone() else {
            self.agent_sec.rules_list.retain(|r| r.id != id);
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::delete_rule_full(&id);
            let list = watchman_engine::fetch_rules_full();
            handle.update(move |s, _| {
                s.agent_sec.rules_list = list;
                match res {
                    Ok(()) => s.push_notice(NoticeKind::Info, "Rule removed", None, Some("rules")),
                    Err(e) => s.push_notice(NoticeKind::Error, "Could not remove rule", Some(e), Some("rules")),
                }
            });
        });
    }

    pub fn test_rules_query_action(&mut self) {
        let action = self.agent_sec.rule_test_action.clone();
        let query = self.agent_sec.rule_test_query.text.trim().to_string();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::test_rules_query(&action, &query, 8);
            handle.update(move |s, _| match res {
                Ok(hits) => s.agent_sec.rule_test_results = hits,
                Err(e) => s.agent_sec.rule_test_results = vec![format!("Error: {e}")],
            });
        });
    }
}

#[cfg(test)]
mod voice_prefs_sync_tests {
    use crate::state::WatchmanState;

    /// Verifies `persist_voice_prefs` mirrors updated VoicePrefs into live `self.voice` immediately.
    /// Topic: tests
    #[test]
    fn persist_voice_prefs_mirrors_into_live_voice_config() {
        let mut st = WatchmanState::default();
        st.agent_sec.voice_prefs.spoken_send = false;
        st.agent_sec.voice_prefs.auto_send = true;
        st.agent_sec.voice_prefs.auto_send_ms = 2400;
        st.agent_sec.voice_prefs.haru_filter = false;
        st.agent_sec.voice_prefs.live_narration = true;
        st.agent_sec.voice_prefs.noise_suppression = false;

        st.persist_voice_prefs();

        assert!(!st.voice.spoken_send);
        assert!(st.voice.auto_send);
        assert_eq!(st.voice.pause_ms, 2400);
        assert!(!st.voice.haru_filter);
        assert!(st.voice.live_narration);
        assert!(!st.voice.noise_suppression);
    }
}
