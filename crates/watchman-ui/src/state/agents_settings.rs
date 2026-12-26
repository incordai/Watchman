//! Reactive state & real API actions for ALL 8 tabs of Settings › Agents (`AgentsSettings.tsx`).

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    AgentsFullPrefs, EngineAgentModels, HeartbeatTimeoutConfig, IncodeTokenLimits, ModelEffortPair,
    OrchModelTable, OrchRoleChoice, SubagentLimitConfig, WagFullSnapshot, WagProviderRecord,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AgentsFullTab {
    #[default]
    Sessions,
    Limits,
    Helpers,
    Models,
    Background,
    Orchestrator,
    Identity,
    Coverage,
}

impl AgentsFullTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Sessions => "sessions",
            Self::Limits => "limits",
            Self::Helpers => "helpers",
            Self::Models => "models",
            Self::Background => "background",
            Self::Orchestrator => "orchestrator",
            Self::Identity => "identity",
            Self::Coverage => "coverage",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "limits" => Self::Limits,
            "helpers" => Self::Helpers,
            "models" => Self::Models,
            "background" => Self::Background,
            "orchestrator" => Self::Orchestrator,
            "identity" => Self::Identity,
            "coverage" => Self::Coverage,
            _ => Self::Sessions,
        }
    }
}

pub struct AgentsSettingsFullState {
    pub tab: AgentsFullTab,
    pub prefs: AgentsFullPrefs,
    pub limits: IncodeTokenLimits,
    // Tab 1: Sessions
    pub hb_timeout: HeartbeatTimeoutConfig,
    pub hb_fallback_in: TextEdit,
    pub hb_loaded: bool,
    pub roadmap_on: bool,
    // Tab 3: Helpers
    pub sub_limit: SubagentLimitConfig,
    pub sub_cli_tab: String,
    pub btw_cli_tab: String,
    // Tab 4: Models
    pub model_table: OrchModelTable,
    pub model_table_busy: bool,
    pub model_view: String,
    pub bench_category: String,
    pub bench_health_note: Option<String>,
    pub model_company_filter: String,
    pub model_show_all: bool,
    pub model_edit_key: Option<(String, String)>,
    pub model_edit_index: TextEdit,
    pub model_edit_in: TextEdit,
    pub model_edit_out: TextEdit,
    // Tab 5: Background
    pub bg_cli_tab: String,
    pub res_cli_tab: String,
    pub engine_models: EngineAgentModels,
    // Tab 6: Orchestrator
    pub orch_lead_tab: String,
    pub sandbox_can_setup: bool,
    pub sandbox_ready: bool,
    pub sandbox_busy: bool,
    pub sandbox_note: Option<String>,
    // Tab 7: Identity (WAG)
    pub wag: WagFullSnapshot,
    pub wag_busy: bool,
    pub wag_preset: String,
    pub wag_idp_name: TextEdit,
    pub wag_idp_token_ep: TextEdit,
    pub wag_idp_issuer: TextEdit,
    pub wag_idp_audience: TextEdit,
    pub wag_idp_scopes: TextEdit,
    pub wag_idp_grant_mode: String,
    pub wag_idp_client_id: TextEdit,
    pub wag_test_agent: TextEdit,
    pub wag_test_role: TextEdit,
    pub wag_test_scopes: TextEdit,
    pub wag_test_ttl: TextEdit,
    pub wag_test_provider_id: String,
    pub wag_last_exchange: Option<String>,
    // Open dropdown key (only one open at a time across Agents page)
    pub open_dd: Option<String>,
}

impl Default for AgentsSettingsFullState {
    fn default() -> Self {
        let prefs = watchman_engine::load_agents_full_prefs();
        let orch_lead_tab = prefs.shown_orch_lead.clone();
        let (can_setup, ready) = (cfg!(target_os = "windows"), false);
        Self {
            tab: AgentsFullTab::Sessions,
            prefs,
            limits: watchman_engine::load_incode_token_limits(),
            hb_timeout: HeartbeatTimeoutConfig::default(),
            hb_fallback_in: TextEdit::new(""),
            hb_loaded: false,
            roadmap_on: true,
            sub_limit: SubagentLimitConfig::default(),
            sub_cli_tab: String::new(),
            btw_cli_tab: String::new(),
            model_table: OrchModelTable::default(),
            model_table_busy: false,
            model_view: "catalog".into(),
            bench_category: "all".into(),
            bench_health_note: None,
            model_company_filter: "all".into(),
            model_show_all: false,
            model_edit_key: None,
            model_edit_index: TextEdit::new(""),
            model_edit_in: TextEdit::new(""),
            model_edit_out: TextEdit::new(""),
            bg_cli_tab: String::new(),
            res_cli_tab: String::new(),
            engine_models: EngineAgentModels::default(),
            orch_lead_tab,
            sandbox_can_setup: can_setup,
            sandbox_ready: ready,
            sandbox_busy: false,
            sandbox_note: None,
            wag: WagFullSnapshot::default(),
            wag_busy: false,
            wag_preset: "okta".into(),
            wag_idp_name: TextEdit::new(""),
            wag_idp_token_ep: TextEdit::new(""),
            wag_idp_issuer: TextEdit::new(""),
            wag_idp_audience: TextEdit::new(""),
            wag_idp_scopes: TextEdit::new("mcp.tools.read api.read"),
            wag_idp_grant_mode: "token_exchange".into(),
            wag_idp_client_id: TextEdit::new(""),
            wag_test_agent: TextEdit::new("worker-demo-1"),
            wag_test_role: TextEdit::new("builder"),
            wag_test_scopes: TextEdit::new("memory.read mcp.tools.read"),
            wag_test_ttl: TextEdit::new("300"),
            wag_test_provider_id: String::new(),
            wag_last_exchange: None,
            open_dd: None,
        }
    }
}

impl WatchmanState {
    pub fn persist_agents_full_prefs(&self) {
        if self.app_handle.is_none() {
            return;
        }
        let _ = watchman_engine::save_agents_full_prefs(&self.agents_full.prefs);
    }

    pub fn persist_incode_token_limits(&self) {
        if self.app_handle.is_none() {
            return;
        }
        let _ = watchman_engine::save_incode_token_limits(&self.agents_full.limits);
    }

    /// True when `tab` (CLI id, `"local"`, or `"api:<id>"`) is actually installed/configured and available.
    pub fn is_agent_tab_available(&self, tab: &str) -> bool {
        let trimmed = tab.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("manthan") || trimmed.eq_ignore_ascii_case("auto") {
            return false;
        }
        if trimmed.eq_ignore_ascii_case("local") {
            return self.agent_sec.local_models.online || !self.agent_sec.local_models.slots.is_empty();
        }
        if let Some(pid) = trimmed.strip_prefix("api:") {
            let has_engine = self.engine.agents.iter().any(|a| {
                (a.is_api || a.name.starts_with("api:")) && a.name.eq_ignore_ascii_case(trimmed)
            });
            let has_pool = self
                .providers
                .snapshot
                .api_pool
                .as_ref()
                .and_then(|pool| pool.providers.iter().find(|p| p.id.eq_ignore_ascii_case(pid)))
                .is_some_and(|p| p.has_free_key || p.has_paid_key);
            return (has_engine || has_pool) && self.provider_unavailable_reason(trimmed).is_none();
        }
        let norm = Self::normalize_provider_id(trimmed);
        let installed = self
            .engine
            .agents
            .iter()
            .find(|a| Self::normalize_provider_id(&a.name) == norm)
            .map(|a| a.installed)
            .or_else(|| {
                self.providers
                    .snapshot
                    .clis
                    .iter()
                    .find(|c| Self::normalize_provider_id(&c.harness) == norm)
                    .map(|c| c.available)
            })
            .unwrap_or(false);
        installed && self.provider_unavailable_reason(&norm).is_none()
    }

    /// Mirrors `CliTabs.tsx::useShownCli`: keeps `current` when available; otherwise resolves to
    /// the user's current `active_cli` / `selected_agent` (normalized `"agy" -> "antigravity"`),
    /// else the first actually installed & signed-in CLI, else first configured API source (when
    /// `with_apis`), else `"local"` if online — NEVER silently defaulting to `"claude"` when Claude
    /// is not signed in.
    pub fn resolve_default_cli_tab(&self, current: &str, with_apis: bool) -> String {
        const MODEL_CLIS: [&str; 5] = ["claude", "codex", "antigravity", "copilot", "incode"];
        let norm_tab = |raw: &str| -> String {
            let t = raw.trim();
            if t.starts_with("api:") || t.eq_ignore_ascii_case("local") || t.eq_ignore_ascii_case("manthan") {
                t.to_string()
            } else {
                Self::normalize_provider_id(t)
            }
        };

        let cur = norm_tab(current);
        if !cur.is_empty() && cur != "auto" && self.is_agent_tab_available(&cur) {
            return cur;
        }

        // 1. Active session agent (last picked in composer) or engine active_cli
        //    (Chat agent is strictly isolated and must never leak into Station/Settings default CLI.)
        for cand in [
            self.selected_agent.as_str(),
            self.engine.active_cli.as_deref().unwrap_or(""),
        ] {
            let n = norm_tab(cand);
            if !n.is_empty() && self.is_agent_tab_available(&n) {
                return n;
            }
        }

        // 2. First actually installed & signed-in CLI
        for id in MODEL_CLIS {
            if self.is_agent_tab_available(id) {
                return id.to_string();
            }
        }

        // 3. First configured API source (when allowed)
        if with_apis {
            for a in &self.engine.agents {
                if (a.is_api || a.name.starts_with("api:")) && self.is_agent_tab_available(&a.name) {
                    return a.name.clone();
                }
            }
            if let Some(ref pool) = self.providers.snapshot.api_pool {
                for p in &pool.providers {
                    let key = format!("api:{}", p.id);
                    if self.is_agent_tab_available(&key) {
                        return key;
                    }
                }
            }
        }

        // 4. Local on-device model if ready
        if self.is_agent_tab_available("local") {
            return "local".into();
        }

        // 5. Any installed CLI (even before sign-in)
        for id in MODEL_CLIS {
            let installed = self
                .engine
                .agents
                .iter()
                .find(|a| Self::normalize_provider_id(&a.name) == id)
                .is_some_and(|a| a.installed);
            if installed {
                return id.to_string();
            }
        }

        if !cur.is_empty() && cur != "auto" {
            cur
        } else {
            MODEL_CLIS[0].to_string()
        }
    }

    /// Clears any manually-picked Settings › Agents / Research tab ONLY if it became unavailable,
    /// while leaving unpinned (`""`) tabs empty so they dynamically follow `active_cli` (Antigravity,
    /// etc.) whenever the user switches CLI in the composer or on fresh boot!
    pub fn sync_default_agent_tabs(&mut self) {
        for slot in [
            &mut self.agents_full.sub_cli_tab,
            &mut self.agents_full.btw_cli_tab,
            &mut self.agents_full.bg_cli_tab,
            &mut self.agents_full.orch_lead_tab,
            &mut self.agents_full.res_cli_tab,
        ] {
            let trimmed = slot.trim().to_string();
            if trimmed.eq_ignore_ascii_case("auto") {
                slot.clear();
            }
        }
        if !self.agents_full.sub_cli_tab.is_empty()
            && !self.is_agent_tab_available(&self.agents_full.sub_cli_tab)
        {
            self.agents_full.sub_cli_tab.clear();
        }
        if !self.agents_full.btw_cli_tab.is_empty()
            && !self.is_agent_tab_available(&self.agents_full.btw_cli_tab)
        {
            self.agents_full.btw_cli_tab.clear();
        }
        if !self.agents_full.bg_cli_tab.is_empty()
            && !self.is_agent_tab_available(&self.agents_full.bg_cli_tab)
        {
            self.agents_full.bg_cli_tab.clear();
        }
        if !self.agents_full.orch_lead_tab.is_empty()
            && !self.is_agent_tab_available(&self.agents_full.orch_lead_tab)
        {
            self.agents_full.orch_lead_tab.clear();
        }
        if !self.agents_full.res_cli_tab.is_empty()
            && !self.is_agent_tab_available(&self.agents_full.res_cli_tab)
        {
            self.agents_full.res_cli_tab.clear();
        }
        // Keep `research_prefs.provider` in `"auto"` unless explicitly set to an available provider
        // so Research always follows the active CLI (Antigravity) rather than freezing on Codex!
        let cur_res = self.agent_sec.research_prefs.provider.trim().to_string();
        if !cur_res.is_empty()
            && !cur_res.eq_ignore_ascii_case("auto")
            && !self.is_agent_tab_available(&cur_res)
        {
            self.agent_sec.research_prefs.provider = "auto".into();
        }
    }

    pub fn refresh_agents_full(&mut self) {
        self.sync_default_agent_tabs();
        self.refresh_http_host();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let (can_setup, ready) = watchman_engine::detect_windows_sandbox_status();
            let hb = watchman_engine::fetch_heartbeat_timeout_typed().ok();
            let sub = watchman_engine::fetch_subagent_limit_typed().ok();
            let eng_models = watchman_engine::fetch_engine_agent_models().ok();
            let table = watchman_engine::fetch_orch_model_table().ok();
            let wag = watchman_engine::fetch_wag_full_snapshot();
            let status = watchman_engine::fetch_agent_engine_status();
            handle.update(move |s, _| {
                s.agents_full.sandbox_can_setup = can_setup;
                s.agents_full.sandbox_ready = ready;
                if let Some(cfg) = hb {
                    s.agents_full.hb_fallback_in = TextEdit::new(&cfg.fallback_model);
                    s.agents_full.hb_timeout = cfg;
                    s.agents_full.hb_loaded = true;
                }
                if let Some(lim) = sub {
                    s.agents_full.sub_limit = lim;
                }
                if let Some(em) = eng_models {
                    s.agents_full.engine_models = em;
                }
                if let Some(tbl) = table {
                    s.agents_full.model_table = tbl;
                }
                s.agents_full.wag = wag;
                s.agents_full.roadmap_on = status.roadmap_on;
                s.sync_default_agent_tabs();
            });
        });
    }

    pub fn setup_windows_sandbox_action(&mut self) {
        if self.agents_full.sandbox_busy || !self.agents_full.sandbox_can_setup {
            return;
        }
        self.agents_full.sandbox_busy = true;
        self.agents_full.sandbox_note = None;
        let Some(handle) = self.app_handle.clone() else {
            self.agents_full.sandbox_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::memory_engine::agents_full::run_windows_sandbox_setup_action_engine();
            let (can_setup, ready) = watchman_engine::detect_windows_sandbox_status();
            handle.update(move |s, _| {
                s.agents_full.sandbox_busy = false;
                s.agents_full.sandbox_can_setup = can_setup;
                s.agents_full.sandbox_ready = ready;
                match res {
                    Ok(msg) => {
                        s.agents_full.sandbox_note = Some(msg.clone());
                        s.push_notice(
                            NoticeKind::Success,
                            "Windows sandbox ready",
                            Some(msg),
                            Some("agents"),
                        );
                    }
                    Err(err) => {
                        s.agents_full.sandbox_note = Some(err.clone());
                        s.push_notice(
                            NoticeKind::Warning,
                            "Sandbox setup did not finish",
                            Some(err),
                            Some("agents"),
                        );
                    }
                }
            });
        });
    }

    pub fn save_agents_hb_timeout(&mut self) {
        let mut cfg = self.agents_full.hb_timeout.clone();
        cfg.fallback_model = self.agents_full.hb_fallback_in.text.trim().to_string();
        self.agents_full.hb_timeout = cfg.clone();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_heartbeat_timeout_exact(&cfg);
            handle.update(move |s, _| match res {
                Ok(saved) => {
                    s.agents_full.hb_fallback_in = TextEdit::new(&saved.fallback_model);
                    s.agents_full.hb_timeout = saved;
                    s.agents_full.hb_loaded = true;
                }
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Heartbeat timeout save failed",
                    Some(e),
                    Some("agents"),
                ),
            });
        });
    }

    pub fn save_agents_roadmap_toggle(&mut self, on: bool) {
        self.agents_full.roadmap_on = on;
        let cwd = self.current_project().map(|p| p.path.clone());
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_roadmap_continuation(on, cwd.as_deref());
            handle.update(move |s, _| {
                if let Err(e) = res {
                    s.agents_full.roadmap_on = !on;
                    s.push_notice(
                        NoticeKind::Error,
                        "Roadmap continuation failed",
                        Some(e),
                        Some("agents"),
                    );
                }
            });
        });
    }

    pub fn save_agents_subagent_limit(&mut self, next_val: u32) {
        self.agents_full.sub_limit.value = next_val;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_subagent_limit_exact(next_val);
            handle.update(move |s, _| match res {
                Ok(saved) => s.agents_full.sub_limit = saved,
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Sub-agent limit save failed",
                    Some(e),
                    Some("agents"),
                ),
            });
        });
    }

    pub fn save_engine_job_model_action(&mut self, job: &'static str, agent: String, pair: ModelEffortPair) {
        let map = match job {
            "auditor" => &mut self.agents_full.engine_models.auditor,
            "proxy" => &mut self.agents_full.engine_models.proxy,
            _ => &mut self.agents_full.engine_models.titles,
        };
        map.insert(agent, pair);
        let payload = self.agents_full.engine_models.clone();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::save_engine_agent_models(&payload);
            handle.update(move |s, _| match res {
                Ok(saved) => {
                    s.agents_full.engine_models = saved;
                    s.refresh_automations();
                }
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Job model save failed",
                    Some(e),
                    Some("agents"),
                ),
            });
        });
    }

    /// Syncs the Session composer's selected model AND reasoning effort (`low` / `medium` / `high` /
    /// `xhigh` / `max`) to the Orchestrator `planner` default configured for `agent` in
    /// Settings › Agents › Orchestrator whenever Orchestrator mode is active.
    pub fn apply_orch_planner_default_for_agent(&mut self, agent: &str) {
        if !self.is_orchestration_active() {
            return;
        }
        let norm = Self::normalize_provider_id(agent);
        if norm.is_empty() {
            return;
        }
        let alt = if norm == "antigravity" { "agy" } else { norm.as_str() };
        let choice = self
            .agents_full
            .prefs
            .orch_roles
            .get(&format!("{norm}:planner"))
            .or_else(|| self.agents_full.prefs.orch_roles.get(&format!("{alt}:planner")))
            .or_else(|| self.agents_full.prefs.orch_roles.get(&format!("{agent}:planner")))
            .cloned();

        let models = self.models_for_agent(agent);
        let catalog: Vec<(String, String)> = models
            .iter()
            .map(|m| (m.value.clone(), m.label.clone()))
            .collect();
        let (def_m, def_e) = watchman_engine::resolve_agent_slot_default(
            &norm,
            watchman_engine::AgentModelSlot::OrchPlanner,
            &catalog,
        );
        let (want_model, want_effort) = if let Some(c) = choice {
            let m = if c.model.trim().is_empty() {
                def_m
            } else {
                c.model.trim().to_string()
            };
            let e = if c.effort.trim().is_empty() {
                def_e
            } else {
                c.effort.trim().to_string()
            };
            (m, e)
        } else {
            (def_m, def_e)
        };

        if !want_model.is_empty() {
            let resolved_val = models
                .iter()
                .find(|m| {
                    m.value.eq_ignore_ascii_case(&want_model)
                        || m.label.eq_ignore_ascii_case(&want_model)
                })
                .map(|m| m.value.clone())
                .unwrap_or_else(|| want_model.clone());
            if self.model_disabled_reason(agent, Some(&resolved_val)).is_none()
                && (models.is_empty() || models.iter().any(|m| m.value == resolved_val))
            {
                self.selected_model = resolved_val;
            }
        }
        if let Some(eff) = super::session::parse_effort_key(&want_effort) {
            self.reasoning_effort = eff;
        }
        let sel_m = self.selected_model.clone();
        self.clamp_effort_to(agent, Some(&sel_m));
    }

    pub fn save_orch_role_choice_action(&mut self, lead: &str, role: &str, choice: OrchRoleChoice) {
        let key = format!("{lead}:{role}");
        self.agents_full.prefs.orch_roles.insert(key, choice);
        self.persist_agents_full_prefs();
        if role == "planner"
            && self.is_orchestration_active()
            && Self::normalize_provider_id(&self.selected_agent)
                == Self::normalize_provider_id(lead)
        {
            let ag = self.selected_agent.clone();
            self.apply_orch_planner_default_for_agent(&ag);
        }
    }

    pub fn refresh_orch_models_now_action(&mut self) {
        if self.agents_full.model_table_busy {
            return;
        }
        self.agents_full.model_table_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agents_full.model_table_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::refresh_orch_model_table();
            handle.update(move |s, _| {
                s.agents_full.model_table_busy = false;
                match res {
                    Ok(tbl) => {
                        s.agents_full.model_table = tbl;
                        s.push_notice(
                            NoticeKind::Success,
                            "Model prices & benchmark scores refreshed",
                            None,
                            Some("models"),
                        );
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Could not refresh model table",
                        Some(e),
                        Some("models"),
                    ),
                }
            });
        });
    }

    pub fn save_orch_model_correction_action(&mut self, clear: bool) {
        let Some((agent, model)) = self.agents_full.model_edit_key.clone() else {
            return;
        };
        let idx = self.agents_full.model_edit_index.text.trim().parse::<f64>().ok();
        let pin = self.agents_full.model_edit_in.text.trim().parse::<f64>().ok();
        let pout = self.agents_full.model_edit_out.text.trim().parse::<f64>().ok();
        self.agents_full.model_edit_key = None;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::correct_orch_model_row(&agent, &model, idx, pin, pout, clear);
            handle.update(move |s, _| match res {
                Ok(tbl) => {
                    s.agents_full.model_table = tbl;
                    s.push_notice(
                        NoticeKind::Success,
                        if clear {
                            format!("Restored source figures for {model}")
                        } else {
                            format!("Saved custom figures for {model}")
                        },
                        None,
                        Some("models"),
                    );
                }
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Model correction failed",
                    Some(e),
                    Some("models"),
                ),
            });
        });
    }

    pub fn clear_orch_model_correction_action(&mut self, agent: String, model: String) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::correct_orch_model_row(&agent, &model, None, None, None, true);
            handle.update(move |s, _| {
                if let Ok(tbl) = res {
                    s.agents_full.model_table = tbl;
                }
            });
        });
    }

    pub fn wag_full_rotate_action(&mut self) {
        self.agents_full.wag_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agents_full.wag_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::wag_rotate_keys();
            let snap = watchman_engine::fetch_wag_full_snapshot();
            handle.update(move |s, _| {
                s.agents_full.wag_busy = false;
                s.agents_full.wag = snap;
                match res {
                    Ok(_) => s.push_notice(
                        NoticeKind::Success,
                        "Rotated Ed25519 signing key (previous key stays in JWKS 24h)",
                        None,
                        Some("wag"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Key rotation failed",
                        Some(e),
                        Some("wag"),
                    ),
                }
            });
        });
    }

    pub fn wag_full_add_idp_action(&mut self) {
        let name = self.agents_full.wag_idp_name.text.trim().to_string();
        let token_ep = self.agents_full.wag_idp_token_ep.text.trim().to_string();
        if name.is_empty() || token_ep.is_empty() {
            self.push_notice(
                NoticeKind::Error,
                "Name and Token Endpoint URL are required",
                None,
                Some("wag"),
            );
            return;
        }
        let issuer = self.agents_full.wag_idp_issuer.text.trim().to_string();
        let aud = self.agents_full.wag_idp_audience.text.trim().to_string();
        let scopes: Vec<String> = self
            .agents_full
            .wag_idp_scopes
            .text
            .split(|c: char| c.is_whitespace() || c == ',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect();
        let client_id = self.agents_full.wag_idp_client_id.text.trim().to_string();
        let prov = WagProviderRecord {
            id: String::new(),
            name: name.clone(),
            kind: self.agents_full.wag_preset.clone(),
            issuer: if issuer.is_empty() { token_ep.clone() } else { issuer },
            token_endpoint: token_ep,
            default_audience: if aud.is_empty() { "api://watchman".into() } else { aud },
            default_scopes: scopes,
            grant_mode: self.agents_full.wag_idp_grant_mode.clone(),
            client_id: if client_id.is_empty() { None } else { Some(client_id) },
            enabled: true,
        };
        self.agents_full.wag_idp_name = TextEdit::new("");
        self.agents_full.wag_idp_token_ep = TextEdit::new("");
        self.agents_full.wag_idp_issuer = TextEdit::new("");
        self.agents_full.wag_idp_audience = TextEdit::new("");
        self.agents_full.wag_idp_client_id = TextEdit::new("");
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::upsert_wag_provider_typed(&prov);
            let snap = watchman_engine::fetch_wag_full_snapshot();
            handle.update(move |s, _| {
                s.agents_full.wag = snap;
                match res {
                    Ok(()) => s.push_notice(
                        NoticeKind::Success,
                        format!("Connected Auth Server '{name}'"),
                        None,
                        Some("wag"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Could not add IdP",
                        Some(e),
                        Some("wag"),
                    ),
                }
            });
        });
    }

    pub fn wag_full_delete_idp_action(&mut self, id: String) {
        let Some(handle) = self.app_handle.clone() else {
            self.agents_full.wag.providers.retain(|p| p.id != id);
            return;
        };
        std::thread::spawn(move || {
            let _ = watchman_engine::delete_wag_provider_typed(&id);
            let snap = watchman_engine::fetch_wag_full_snapshot();
            handle.update(move |s, _| s.agents_full.wag = snap);
        });
    }

    pub fn wag_full_mint_exchange_action(&mut self) {
        let agent = self.agents_full.wag_test_agent.text.trim().to_string();
        let role = self.agents_full.wag_test_role.text.trim().to_string();
        let scopes: Vec<String> = self
            .agents_full
            .wag_test_scopes
            .text
            .split(|c: char| c.is_whitespace() || c == ',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect();
        let ttl = self
            .agents_full
            .wag_test_ttl
            .text
            .trim()
            .parse::<u64>()
            .unwrap_or(300);
        let prov = self.agents_full.wag_test_provider_id.clone();
        self.agents_full.wag_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.agents_full.wag_busy = false;
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::mint_and_exchange_wag_typed(
                if agent.is_empty() { "worker-demo-1" } else { &agent },
                if role.is_empty() { "builder" } else { &role },
                &scopes,
                ttl,
                if prov.is_empty() { None } else { Some(prov.as_str()) },
            );
            let snap = watchman_engine::fetch_wag_full_snapshot();
            handle.update(move |s, _| {
                s.agents_full.wag_busy = false;
                s.agents_full.wag = snap;
                match res {
                    Ok(summary) => {
                        s.agents_full.wag_last_exchange = Some(summary.clone());
                        s.push_notice(NoticeKind::Success, "WAG minted & exchanged", Some(summary), Some("wag"));
                    }
                    Err(e) => {
                        s.agents_full.wag_last_exchange = Some(format!("Error: {e}"));
                        s.push_notice(NoticeKind::Error, "WAG exchange failed", Some(e), Some("wag"));
                    }
                }
            });
        });
    }

    pub fn wag_full_revoke_action(&mut self, jti: String) {
        let Some(handle) = self.app_handle.clone() else {
            self.agents_full.wag.grants.retain(|g| g.jti != jti);
            return;
        };
        std::thread::spawn(move || {
            let _ = watchman_engine::revoke_wag_jti_typed(&jti);
            let snap = watchman_engine::fetch_wag_full_snapshot();
            handle.update(move |s, _| s.agents_full.wag = snap);
        });
    }
}

#[cfg(test)]
mod orch_planner_sync_tests {
    use super::*;
    use crate::state::{MessageMode, ReasoningEffort};

    #[test]
    fn orchestrator_mode_syncs_composer_model_and_effort_to_company_planner_default() {
        let mut st = WatchmanState {
            selected_agent: "codex".into(),
            selected_model: "gpt-5.4".into(),
            reasoning_effort: ReasoningEffort::Low,
            ..Default::default()
        };
        st.providers.snapshot.identities.insert(
            "codex:default".into(),
            watchman_engine::AccountIdentity {
                signed_in: true,
                ..Default::default()
            },
        );
        st.engine.agents = vec![watchman_engine::AgentProviderInfo {
            name: "codex".into(),
            label: "Codex".into(),
            installed: true,
            is_api: false,
            models: vec![
                watchman_engine::AgentModelInfo {
                    value: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                    supported_efforts: vec![
                        "low".into(),
                        "medium".into(),
                        "high".into(),
                        "xhigh".into(),
                    ],
                    ..Default::default()
                },
                watchman_engine::AgentModelInfo {
                    value: "gpt-6.2-sol".into(),
                    label: "GPT-6.2 Sol".into(),
                    supported_efforts: vec![
                        "low".into(),
                        "medium".into(),
                        "high".into(),
                        "xhigh".into(),
                    ],
                    ..Default::default()
                },
            ],
        }];
        st.agents_full.prefs.orch_roles.insert(
            "codex:planner".into(),
            OrchRoleChoice {
                harness: "codex".into(),
                model: "gpt-6.2-sol".into(),
                effort: "xhigh".into(),
                account_id: String::new(),
            },
        );
        // Turn Orchestrator OFF, then back ON -> must sync BOTH model AND effort (`xhigh`)!
        st.active_modes.clear();
        st.toggle_mode(MessageMode::Orchestrator);
        assert_eq!(st.selected_model, "gpt-6.2-sol");
        assert_eq!(st.reasoning_effort, ReasoningEffort::XHigh);

        // Changing Planner effort to `high` in Settings while Orchestrator is ON syncs immediately!
        st.save_orch_role_choice_action(
            "codex",
            "planner",
            OrchRoleChoice {
                harness: "codex".into(),
                model: "gpt-5.4".into(),
                effort: "high".into(),
                account_id: String::new(),
            },
        );
        assert_eq!(st.selected_model, "gpt-5.4");
        assert_eq!(st.reasoning_effort, ReasoningEffort::High);
    }
}
