//! Complete 1:1 reactive state & live API actions for Automations (`AutomationsView.tsx`,
//! `ProxyEditor.tsx`, `ConsoleChat.tsx`, `AuditorEditor.tsx`, `InsiReport.tsx`,
//! `InsiErrorsTab.tsx`, `BackgroundJobsPanel.tsx`). Zero mocks; 100% live engine HTTP APIs.

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    AuditFindingFull, AuditSettingsFull, AuditStateFull, AutomationsSnapshot, FeedPost,
    ForwardAllProject, InsiErrorsReply, InsiReportFull, JobsSettingsFull, JobsStateFull,
    OwnerCard, PRD_MAX_CHARS, ProxyBrief, ProxyConfig, ProxyDecision, RoadmapItem,
    audit_on_for, audit_per_folder, authority_from_decision, authority_to_decision_patch,
    forward_all_on_for, jobs_is_on, next_roadmap_id, proxy_on_for, proxy_per_project,
    same_project_ref, with_folder_audit,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BuiltinSelection {
    Proxy(Option<String>),
    Auditor(Option<String>),
    Jobs,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AuditorViewTab {
    #[default]
    Findings,
    Errors,
    Checks,
    Research,
    Issues,
    Settings,
}

impl AuditorViewTab {
    pub const ALL: [AuditorViewTab; 6] = [
        Self::Findings,
        Self::Errors,
        Self::Checks,
        Self::Research,
        Self::Issues,
        Self::Settings,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Findings => "findings",
            Self::Errors => "errors",
            Self::Checks => "checks",
            Self::Research => "research",
            Self::Issues => "issues",
            Self::Settings => "settings",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Findings => "Findings",
            Self::Errors => "Runtime errors",
            Self::Checks => "Insi checks",
            Self::Research => "Research and development",
            Self::Issues => "Issues Insi worked",
            Self::Settings => "Settings",
        }
    }
}

/// Editable Proxy draft mirroring `ProxyEditor.tsx` 1:1.
pub struct ProxyDraftState {
    pub project: String,
    pub is_new: bool,
    pub paused: bool,
    pub mode: String,
    pub last_active_mode: String,
    pub auto_max_severity: u8,
    pub approve_everything: bool,
    pub initial_approve_everything: bool,
    pub about: TextEdit,
    pub goals: TextEdit,
    pub rules: Vec<TextEdit>,
    pub synopsis: TextEdit,
    pub prd: TextEdit,
    pub prd_at: i64,
    pub prd_open: bool,
    pub docs_read: Vec<String>,
    pub roadmap: Vec<(RoadmapItem, TextEdit)>,
    pub roadmap_status_dd: Option<usize>,
    pub handoff: bool,
    pub watch_agent: bool,
    pub harness: String,
    pub model: String,
    pub effort: String,
    pub project_dd_open: bool,
    pub dirty: bool,
}

impl Default for ProxyDraftState {
    fn default() -> Self {
        Self {
            project: String::new(),
            is_new: true,
            paused: false,
            mode: "off".into(),
            last_active_mode: "recommend".into(),
            auto_max_severity: 4,
            approve_everything: false,
            initial_approve_everything: false,
            about: TextEdit::default(),
            goals: TextEdit::default(),
            rules: Vec::new(),
            synopsis: TextEdit::default(),
            prd: TextEdit::default(),
            prd_at: 0,
            prd_open: false,
            docs_read: Vec::new(),
            roadmap: Vec::new(),
            roadmap_status_dd: None,
            handoff: true,
            watch_agent: true,
            harness: String::new(),
            model: String::new(),
            effort: String::new(),
            project_dd_open: false,
            dirty: false,
        }
    }
}

/// Proxy Chat (`ConsoleChat.tsx` `ProxyChat`) state.
pub struct ProxyChatState {
    pub feed: Vec<FeedPost>,
    pub pending_cards: Vec<OwnerCard>,
    pub input: TextEdit,
    /// `"prd"` (Brief & PRD) | `"ask"` (Decisions)
    pub mode: &'static str,
    pub plus_menu_open: bool,
    pub model_dd_open: bool,
    pub voice_help_open: bool,
    pub voice_recording: bool,
    pub sending: bool,
    pub revise_token: Option<String>,
    pub revise_note: TextEdit,
    pub pin_input: TextEdit,
}

impl Default for ProxyChatState {
    fn default() -> Self {
        Self {
            feed: Vec::new(),
            pending_cards: Vec::new(),
            input: TextEdit::default(),
            mode: "prd",
            plus_menu_open: false,
            model_dd_open: false,
            voice_help_open: false,
            voice_recording: false,
            sending: false,
            revise_token: None,
            revise_note: TextEdit::default(),
            pin_input: TextEdit::default(),
        }
    }
}

/// Editable Auditor draft mirroring `AuditorEditor.tsx` 1:1.
pub struct AuditorDraftState {
    pub project: String,
    pub is_new: bool,
    pub on: bool,
    pub per_folder: bool,
    pub settings: AuditSettingsFull,
    pub budget_in: TextEdit,
    pub settle_in: TextEdit,
    pub rounds_in: TextEdit,
    pub insi_mins_in: TextEdit,
    pub cadence_dd_open: bool,
    pub pairing_dd_open: bool,
    pub project_dd_open: bool,
    pub dirty: bool,
}

impl Default for AuditorDraftState {
    fn default() -> Self {
        let s = AuditSettingsFull::default();
        Self {
            project: String::new(),
            is_new: true,
            on: true,
            per_folder: true,
            budget_in: TextEdit::new(s.budget.to_string()),
            settle_in: TextEdit::new(s.settle_minutes.to_string()),
            rounds_in: TextEdit::new(s.max_rounds.to_string()),
            insi_mins_in: TextEdit::new(s.insi_daily_minutes.unwrap_or(60).to_string()),
            settings: s,
            cadence_dd_open: false,
            pairing_dd_open: false,
            project_dd_open: false,
            dirty: false,
        }
    }
}

/// Editable Background Jobs draft mirroring `BackgroundJobsPanel.tsx` 1:1.
pub struct JobsDraftState {
    pub settings: JobsSettingsFull,
    pub max_calls_in: TextEdit,
    pub interval_in: TextEdit,
    pub max_per_hour_in: TextEdit,
    pub dirty: bool,
    pub running: bool,
    pub run_note: Option<String>,
}

impl Default for JobsDraftState {
    fn default() -> Self {
        let s = JobsSettingsFull::default();
        Self {
            max_calls_in: TextEdit::new(s.max_calls.to_string()),
            interval_in: TextEdit::new(s.interval_secs.to_string()),
            max_per_hour_in: TextEdit::new(
                s.max_calls_per_hour.map(|n| n.to_string()).unwrap_or_default(),
            ),
            settings: s,
            dirty: false,
            running: false,
            run_note: None,
        }
    }
}

pub struct AutomationsPageState {
    pub filter_input: TextEdit,
    pub selection: Option<BuiltinSelection>,
    pub loaded: bool,
    pub loading: bool,
    pub saving: bool,
    pub save_note: Option<String>,
    // Live engine data
    pub proxy_config: ProxyConfig,
    pub forward_all: Vec<ForwardAllProject>,
    pub audit_state: AuditStateFull,
    pub jobs_state: JobsStateFull,
    // Proxy editor + Chat
    pub proxy_chat_open: bool,
    pub proxy_draft: ProxyDraftState,
    pub proxy_chat: ProxyChatState,
    // Auditor editor + 6 tabs
    pub auditor_tab: AuditorViewTab,
    pub auditor_draft: AuditorDraftState,
    pub findings: Vec<AuditFindingFull>,
    pub findings_tab: &'static str,
    pub kept_finding_ids: Vec<String>,
    pub confirm_clear_solved: bool,
    pub errors_status: &'static str,
    pub errors_reply: Option<InsiErrorsReply>,
    pub errors_problem: Option<String>,
    pub errors_loading: bool,
    pub dsn_copied: bool,
    pub insi_report: Option<InsiReportFull>,
    pub insi_problem: Option<String>,
    pub insi_busy: bool,
    pub insi_note: Option<String>,
    // Background jobs editor
    pub jobs_draft: JobsDraftState,
    // Legacy compatibility snapshot
    pub snapshot: AutomationsSnapshot,
}

impl Default for AutomationsPageState {
    fn default() -> Self {
        Self {
            filter_input: TextEdit::default(),
            selection: None,
            loaded: false,
            loading: false,
            saving: false,
            save_note: None,
            proxy_config: ProxyConfig::default(),
            forward_all: Vec::new(),
            audit_state: AuditStateFull::default(),
            jobs_state: JobsStateFull::default(),
            proxy_chat_open: false,
            proxy_draft: ProxyDraftState::default(),
            proxy_chat: ProxyChatState::default(),
            auditor_tab: AuditorViewTab::Findings,
            auditor_draft: AuditorDraftState::default(),
            findings: Vec::new(),
            findings_tab: "open",
            kept_finding_ids: Vec::new(),
            confirm_clear_solved: false,
            errors_status: "open",
            errors_reply: None,
            errors_problem: None,
            errors_loading: false,
            dsn_copied: false,
            insi_report: None,
            insi_problem: None,
            insi_busy: false,
            insi_note: None,
            jobs_draft: JobsDraftState::default(),
            snapshot: AutomationsSnapshot::default(),
        }
    }
}

impl WatchmanState {
    /// Collects every known project folder `(display_name, path)` for Proxy & Auditor pickers:
    /// active project first -> `engine.projects` -> `forward_all.folders` -> `proxy_config.briefs`
    /// -> `audit_state.settings.folders` -> persisted `proj.prefs.projects` paths.
    pub fn automation_project_folders(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = Vec::new();
        let mut push_unique = |name_hint: Option<&str>, raw_path: &str| {
            let p = raw_path.trim();
            if p.is_empty() {
                return;
            }
            let norm = |s: &str| {
                s.trim()
                    .replace('\\', "/")
                    .trim_end_matches('/')
                    .to_ascii_lowercase()
            };
            let key = norm(p);
            if out.iter().any(|(_, existing)| norm(existing) == key) {
                return;
            }
            let label = name_hint
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| watchman_engine::project_short_label(p));
            out.push((label, p.to_string()));
        };

        // 1. Active workspace project FIRST
        if let Some(cur) = self.current_project() {
            let path = if !cur.path.trim().is_empty() {
                cur.path.as_str()
            } else {
                cur.name.as_str()
            };
            push_unique(Some(&cur.name), path);
        }
        // 2. All workspace projects from engine / rail
        for proj in &self.engine.projects {
            let mut resolved_path = proj.path.trim().to_string();
            if resolved_path.is_empty() {
                // Fallback: look up real folder path from forward_all or prefs
                if let Some(f) = self
                    .auto
                    .forward_all
                    .iter()
                    .find(|fa| same_project_ref(&fa.name, &proj.name))
                    .and_then(|fa| fa.folders.first())
                {
                    resolved_path = f.clone();
                } else if let Some(k) = self.proj.prefs.projects.keys().find(|k| {
                    (k.contains('/') || k.contains('\\')) && same_project_ref(k, &proj.name)
                }) {
                    resolved_path = k.clone();
                } else {
                    resolved_path = proj.name.clone();
                }
            }
            push_unique(Some(&proj.name), &resolved_path);
        }
        // 3. Folders from forward_all_projects
        for fa in &self.auto.forward_all {
            for f in &fa.folders {
                push_unique(Some(&fa.name), f);
            }
        }
        // 4. Existing proxy briefs
        for b in &self.auto.proxy_config.briefs {
            push_unique(None, &b.project);
        }
        // 5. Existing auditor folders
        for f in &self.auto.audit_state.settings.folders {
            push_unique(None, f);
        }
        // 6. Saved project rail folder paths
        for k in self.proj.prefs.projects.keys() {
            if k.contains('/') || k.contains('\\') {
                push_unique(None, k);
            }
        }
        out
    }

    pub fn browse_automation_folder(&mut self, for_auditor: bool) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        if for_auditor {
            self.auto.auditor_draft.project_dd_open = false;
        } else {
            self.auto.proxy_draft.project_dd_open = false;
        }
        std::thread::spawn(move || {
            let picked = watchman_engine::pick_folder_dialog(if for_auditor {
                "Select project folder to audit"
            } else {
                "Select project folder for Proxy"
            });
            if let Some(folder) = picked {
                handle.update(move |s, _| {
                    if for_auditor {
                        s.auto.auditor_draft.project = folder;
                        s.auto.auditor_draft.dirty = true;
                    } else {
                        s.auto.proxy_draft.project = folder;
                        s.auto.proxy_draft.dirty = true;
                    }
                });
            }
        });
    }

    fn default_automation_project(&self) -> String {
        self.automation_project_folders()
            .into_iter()
            .next()
            .map(|(_, p)| p)
            .unwrap_or_default()
    }

    pub fn refresh_automations(&mut self) {
        if self.auto.loading {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let sel = self.auto.selection.clone();
        self.auto.loading = true;
        std::thread::spawn(move || {
            let proxy = match watchman_engine::fetch_proxy_config_live() {
                Ok(v) => Some(v),
                Err(e) => {
                    watchman_engine::app_log_line("automations.err", &format!("proxy fetch failed: {e}"));
                    None
                }
            };
            let fwd = match watchman_engine::fetch_forward_all_live() {
                Ok(v) => v,
                Err(e) => {
                    watchman_engine::app_log_line("automations.err", &format!("forward_all fetch failed: {e}"));
                    Vec::new()
                }
            };
            let audit_cwd = match &sel {
                Some(BuiltinSelection::Auditor(Some(f))) => Some(f.as_str()),
                _ => None,
            };
            let audit = match watchman_engine::fetch_audit_state_live(audit_cwd) {
                Ok(v) => Some(v),
                Err(e) => {
                    watchman_engine::app_log_line("automations.err", &format!("audit fetch failed: {e}"));
                    None
                }
            };
            let jobs = match watchman_engine::fetch_jobs_state_live() {
                Ok(v) => Some(v),
                Err(e) => {
                    watchman_engine::app_log_line("automations.err", &format!("jobs fetch failed: {e}"));
                    None
                }
            };
            let eng_models = match watchman_engine::fetch_engine_agent_models() {
                Ok(v) => Some(v),
                Err(e) => {
                    watchman_engine::app_log_line("automations.err", &format!("agent-models fetch failed: {e}"));
                    None
                }
            };
            let gh_acc = watchman_engine::fetch_inbox_github_status_live();
            handle.update(move |s, _| {
                s.auto.loading = false;
                s.auto.loaded = true;
                if let Some(em) = eng_models {
                    s.agents_full.engine_models = em;
                }
                let mut orphan_archived: Vec<String> = Vec::new();
                if let Some(mut p) = proxy {
                    p.briefs.retain(|b| {
                        if s.is_project_archived_ref(&b.project) {
                            orphan_archived.push(b.project.clone());
                            false
                        } else {
                            true
                        }
                    });
                    s.auto.proxy_config = p;
                }
                s.auto.forward_all = fwd;
                if let Some(mut a) = audit {
                    a.settings.folders.retain(|f| {
                        if s.is_project_archived_ref(f) {
                            if !orphan_archived
                                .iter()
                                .any(|x| watchman_engine::same_project_ref(x, f))
                            {
                                orphan_archived.push(f.clone());
                            }
                            false
                        } else {
                            true
                        }
                    });
                    if let Some(ref mut paused) = a.settings.paused_folders {
                        paused.retain(|f| !s.is_project_archived_ref(f));
                    }
                    if a.settings.folders.is_empty() {
                        a.settings.enabled = false;
                    }
                    s.auto.audit_state = a;
                }
                if !orphan_archived.is_empty() {
                    std::thread::spawn(move || {
                        for proj in orphan_archived {
                            let _ = watchman_engine::remove_project_automations_live(&proj);
                        }
                    });
                }
                if let Some(j) = jobs {
                    s.auto.jobs_state = j;
                }
                s.wp_pages.github_account = gh_acc;
                s.wp_pages.github_checked = true;
                // Re-sync currently open draft if not dirty
                match s.auto.selection.clone() {
                    Some(BuiltinSelection::Proxy(Some(proj))) if !s.auto.proxy_draft.dirty => {
                        s.load_proxy_draft(&proj);
                    }
                    Some(BuiltinSelection::Auditor(Some(folder)))
                        if !s.auto.auditor_draft.dirty =>
                    {
                        s.load_auditor_draft(&folder);
                    }
                    Some(BuiltinSelection::Jobs) if !s.auto.jobs_draft.dirty => {
                        s.load_jobs_draft();
                    }
                    _ => {}
                }
            });
        });
    }

    pub fn open_builtin_selection(&mut self, sel: Option<BuiltinSelection>) {
        self.auto.selection = sel.clone();
        self.auto.save_note = None;
        match sel {
            None => {}
            Some(BuiltinSelection::Proxy(None)) => {
                let default_proj = self.default_automation_project();
                let (h, m, e) = self.resolve_proxy_default_harness();
                let d = ProxyDraftState {
                    project: default_proj,
                    is_new: true,
                    harness: h,
                    model: m,
                    effort: e,
                    ..Default::default()
                };
                self.auto.proxy_draft = d;
                self.auto.proxy_chat_open = false;
            }
            Some(BuiltinSelection::Proxy(Some(proj))) => {
                self.load_proxy_draft(&proj);
                self.auto.proxy_chat_open = true;
                self.refresh_proxy_chat(&proj);
            }
            Some(BuiltinSelection::Auditor(None)) => {
                let mut d = AuditorDraftState::default();
                let candidates = self.automation_project_folders();
                let unaudited = candidates.iter().find(|(_, p)| {
                    !self
                        .auto
                        .audit_state
                        .settings
                        .folders
                        .iter()
                        .any(|f| same_project_ref(f, p))
                });
                d.project = unaudited
                    .map(|(_, p)| p.clone())
                    .unwrap_or_else(|| self.default_automation_project());
                d.is_new = true;
                d.on = true;
                d.settings = self.auto.audit_state.settings.clone();
                d.budget_in = TextEdit::new(d.settings.budget.to_string());
                d.settle_in = TextEdit::new(d.settings.settle_minutes.to_string());
                d.rounds_in = TextEdit::new(d.settings.max_rounds.to_string());
                d.insi_mins_in =
                    TextEdit::new(d.settings.insi_daily_minutes.unwrap_or(60).to_string());
                self.auto.auditor_draft = d;
                self.auto.auditor_tab = AuditorViewTab::Settings;
            }
            Some(BuiltinSelection::Auditor(Some(folder))) => {
                self.load_auditor_draft(&folder);
                self.auto.auditor_tab = AuditorViewTab::Findings;
                self.refresh_auditor_findings(&folder);
                self.refresh_auditor_insi_report(&folder);
            }
            Some(BuiltinSelection::Jobs) => {
                self.load_jobs_draft();
            }
        }
    }

    /// Resolves `(harness, model, effort)` for a Proxy draft using active CLI or first available
    /// signed-in CLI/API — never hardcoding `"claude"`.
    pub fn resolve_proxy_default_harness(&self) -> (String, String, String) {
        let harness = self.resolve_default_cli_tab(&self.selected_agent, true);
        let model = if !self.selected_model.is_empty()
            && Self::normalize_provider_id(&self.selected_agent)
                == Self::normalize_provider_id(&harness)
        {
            self.selected_model.clone()
        } else {
            self.models_for_agent(&harness)
                .first()
                .map(|m| m.value.clone())
                .unwrap_or_default()
        };
        let effort = self
            .effective_effort_for(&harness, (!model.is_empty()).then_some(model.as_str()))
            .map(|e| e.as_key().to_string())
            .unwrap_or_else(|| "low".into());
        (harness, model, effort)
    }

    pub fn load_proxy_draft(&mut self, project: &str) {
        let brief = self
            .auto
            .proxy_config
            .briefs
            .iter()
            .find(|b| b.project == project || same_project_ref(&b.project, project))
            .cloned();
        let canonical_proj = brief
            .as_ref()
            .map(|b| b.project.clone())
            .unwrap_or_else(|| project.to_string());
        let dec = brief
            .as_ref()
            .and_then(|b| b.decision.clone())
            .unwrap_or_default();
        let fwd_on = forward_all_on_for(&self.auto.forward_all, &canonical_proj)
            || forward_all_on_for(&self.auto.forward_all, project);
        let resolved = self
            .auto
            .proxy_config
            .resolved
            .get(&canonical_proj)
            .or_else(|| self.auto.proxy_config.resolved.get(project))
            .or_else(|| {
                self.auto
                    .proxy_config
                    .resolved
                    .iter()
                    .find(|(k, _)| same_project_ref(k, project))
                    .map(|(_, v)| v)
            })
            .cloned();
        let (fallback_h, _, fallback_e) = self.resolve_proxy_default_harness();
        let harness = resolved
            .as_ref()
            .map(|r| r.agent.clone())
            .filter(|s| !s.is_empty())
            .or_else(|| (!dec.agent.is_empty()).then(|| dec.agent.clone()))
            .unwrap_or(fallback_h);
        let model = resolved
            .as_ref()
            .map(|r| r.model.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| dec.model.clone());
        let effort = if !dec.effort.trim().is_empty() {
            dec.effort.clone()
        } else {
            fallback_e
        };
        let last_active = if dec.mode != "off" {
            dec.mode.clone()
        } else {
            "recommend".into()
        };
        let b = brief.unwrap_or_default();
        self.auto.proxy_draft = ProxyDraftState {
            project: canonical_proj,
            is_new: false,
            paused: b.paused == Some(true),
            mode: dec.mode,
            last_active_mode: last_active,
            auto_max_severity: dec.auto_max_severity,
            approve_everything: fwd_on,
            initial_approve_everything: fwd_on,
            about: TextEdit::new(&b.about),
            goals: TextEdit::new(&b.goals),
            rules: dec.rules.iter().map(TextEdit::new).collect(),
            synopsis: TextEdit::new(&b.synopsis),
            prd: TextEdit::new(&b.prd),
            prd_at: b.prd_at,
            prd_open: false,
            docs_read: b.docs_read,
            roadmap: b
                .roadmap
                .into_iter()
                .map(|it| {
                    let ed = TextEdit::new(&it.title);
                    (it, ed)
                })
                .collect(),
            roadmap_status_dd: None,
            handoff: b.handoff,
            watch_agent: b.watch_agent,
            harness,
            model,
            effort,
            project_dd_open: false,
            dirty: false,
        };
    }

    pub fn load_auditor_draft(&mut self, folder: &str) {
        let s = self.auto.audit_state.settings.clone();
        let on = audit_on_for(&s, folder);
        let per_folder = audit_per_folder(&s);
        self.auto.auditor_draft = AuditorDraftState {
            project: folder.to_string(),
            is_new: false,
            on,
            per_folder,
            budget_in: TextEdit::new(s.budget.to_string()),
            settle_in: TextEdit::new(s.settle_minutes.to_string()),
            rounds_in: TextEdit::new(s.max_rounds.to_string()),
            insi_mins_in: TextEdit::new(s.insi_daily_minutes.unwrap_or(60).to_string()),
            settings: s,
            cadence_dd_open: false,
            pairing_dd_open: false,
            project_dd_open: false,
            dirty: false,
        };
    }

    pub fn load_jobs_draft(&mut self) {
        let s = self.auto.jobs_state.settings.clone();
        self.auto.jobs_draft = JobsDraftState {
            max_calls_in: TextEdit::new(s.max_calls.to_string()),
            interval_in: TextEdit::new(s.interval_secs.to_string()),
            max_per_hour_in: TextEdit::new(
                s.max_calls_per_hour.map(|n| n.to_string()).unwrap_or_default(),
            ),
            settings: s,
            dirty: false,
            running: false,
            run_note: None,
        };
    }

    /* ── Proxy Chat Actions (`ConsoleChat.tsx` 1:1) ─────────────────────── */

    pub fn refresh_proxy_chat(&mut self, project: &str) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let proj = project.to_string();
        std::thread::spawn(move || {
            let feed = watchman_engine::fetch_project_feed_live(&proj).unwrap_or_default();
            let cards = watchman_engine::fetch_pending_owner_cards_live(&proj).unwrap_or_default();
            handle.update(move |s, _| {
                s.auto.proxy_chat.feed = feed;
                s.auto.proxy_chat.pending_cards = cards;
            });
        });
    }

    pub fn send_proxy_chat_message(&mut self) {
        let msg = self.auto.proxy_chat.input.text.trim().to_string();
        if msg.is_empty() || self.auto.proxy_chat.sending {
            return;
        }
        let project = self.auto.proxy_draft.project.clone();
        let open_q_id = self
            .auto
            .proxy_chat
            .feed
            .iter()
            .rev()
            .find(|p| p.kind == "question" && p.by != "owner")
            .filter(|q| {
                !self
                    .auto
                    .proxy_chat
                    .feed
                    .iter()
                    .any(|r| r.reply_to == q.id && r.by == "owner")
            })
            .map(|q| q.id.clone())
            .unwrap_or_default();
        let kind = if !open_q_id.is_empty() {
            "prd"
        } else {
            self.auto.proxy_chat.mode
        };
        self.auto.proxy_chat.input = TextEdit::default();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.auto.proxy_chat.sending = true;
        std::thread::spawn(move || {
            let res = watchman_engine::post_to_proxy_live(&msg, &project, kind, &open_q_id);
            handle.update(move |s, _| {
                s.auto.proxy_chat.sending = false;
                match res {
                    Ok(()) => s.refresh_proxy_chat(&project),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't send to proxy",
                        Some(e),
                        Some("proxy"),
                    ),
                }
            });
        });
    }

    pub fn decide_proxy_card_action(&mut self, token: String, verb: &'static str) {
        let note = if verb == "change" {
            self.auto.proxy_chat.revise_note.text.trim().to_string()
        } else {
            String::new()
        };
        let pin = self.auto.proxy_chat.pin_input.text.trim().to_string();
        let project = self.auto.proxy_draft.project.clone();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::decide_owner_card_live(&token, verb, &note, &pin);
            handle.update(move |s, _| match res {
                Ok(()) => {
                    s.auto.proxy_chat.revise_token = None;
                    s.auto.proxy_chat.revise_note = TextEdit::default();
                    s.auto.proxy_chat.pin_input = TextEdit::default();
                    s.refresh_proxy_chat(&project);
                }
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Decision card error",
                    Some(e),
                    Some("proxy"),
                ),
            });
        });
    }

    /* ── Proxy Settings Save / Remove / Card Switch ─────────────────────── */

    pub fn set_proxy_draft_authority(&mut self, level: u8) {
        let (mode, sev, paused) = authority_to_decision_patch(level);
        if mode != "off" {
            self.auto.proxy_draft.last_active_mode = mode.into();
        }
        self.auto.proxy_draft.mode = mode.into();
        self.auto.proxy_draft.auto_max_severity = sev;
        self.auto.proxy_draft.paused = paused;
        self.auto.proxy_draft.dirty = true;
    }

    pub fn add_proxy_standing_rule(&mut self) {
        self.auto.proxy_draft.rules.push(TextEdit::default());
        self.auto.proxy_draft.dirty = true;
    }

    pub fn remove_proxy_standing_rule(&mut self, idx: usize) {
        if idx < self.auto.proxy_draft.rules.len() {
            self.auto.proxy_draft.rules.remove(idx);
            self.auto.proxy_draft.dirty = true;
        }
    }

    pub fn add_proxy_roadmap_item(&mut self) {
        let existing: Vec<RoadmapItem> = self
            .auto
            .proxy_draft
            .roadmap
            .iter()
            .map(|(it, _)| it.clone())
            .collect();
        let id = next_roadmap_id(&existing);
        self.auto.proxy_draft.roadmap.push((
            RoadmapItem {
                id,
                title: String::new(),
                status: "todo".into(),
                note: String::new(),
                at: 0,
                milestone_id: String::new(),
                body: String::new(),
                parts: Vec::new(),
            },
            TextEdit::default(),
        ));
        self.auto.proxy_draft.dirty = true;
    }

    pub fn remove_proxy_roadmap_item(&mut self, idx: usize) {
        if idx < self.auto.proxy_draft.roadmap.len() {
            self.auto.proxy_draft.roadmap.remove(idx);
            self.auto.proxy_draft.dirty = true;
        }
    }

    /// Topic: proxy authority sync
    /// Persists Proxy draft settings to inmem and synchronizes the active Session Window Proxy level pill.
    pub fn save_proxy_draft_action(&mut self) {
        let project = self.auto.proxy_draft.project.trim().to_string();
        if project.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Choose a project",
                Some("Select a project before saving the proxy.".into()),
                Some("proxy"),
            );
            return;
        }
        let prd_text = self.auto.proxy_draft.prd.text.clone();
        if prd_text.len() > PRD_MAX_CHARS {
            self.push_notice(
                NoticeKind::Error,
                "PRD too long",
                Some(format!("PRD is capped at {PRD_MAX_CHARS} characters.")),
                Some("proxy"),
            );
            return;
        }
        let is_new = self.auto.proxy_draft.is_new;
        let about = self.auto.proxy_draft.about.text.trim().to_string();
        let goals = self.auto.proxy_draft.goals.text.trim().to_string();
        let synopsis = self.auto.proxy_draft.synopsis.text.trim().to_string();
        let rules: Vec<String> = self
            .auto
            .proxy_draft
            .rules
            .iter()
            .map(|r| r.text.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let roadmap: Vec<RoadmapItem> = self
            .auto
            .proxy_draft
            .roadmap
            .iter()
            .map(|(it, ed)| RoadmapItem {
                title: ed.text.trim().to_string(),
                ..it.clone()
            })
            .filter(|it| !it.title.is_empty())
            .collect();
        let mode = self.auto.proxy_draft.mode.clone();
        let auto_max_severity = self.auto.proxy_draft.auto_max_severity;
        let paused = self.auto.proxy_draft.paused;
        let handoff = self.auto.proxy_draft.handoff;
        let watch_agent = self.auto.proxy_draft.watch_agent;
        let approve_everything = self.auto.proxy_draft.approve_everything;
        let init_approve = self.auto.proxy_draft.initial_approve_everything;
        let harness = self.auto.proxy_draft.harness.clone();
        let model = self.auto.proxy_draft.model.clone();
        let effort = self.auto.proxy_draft.effort.clone();
        let prd_at = if !prd_text.is_empty() {
            (watchman_engine::current_unix_ms() / 1000) as i64
        } else {
            0
        };

        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.auto.saving = true;
        self.auto.save_note = None;
        std::thread::spawn(move || {
            let res: Result<(ProxyConfig, u8), String> = (|| {
                let fresh = watchman_engine::fetch_proxy_config_live()?;
                if is_new && fresh.briefs.iter().any(|b| same_project_ref(&b.project, &project)) {
                    return Err("The proxy already watches this project.".into());
                }
                let per_proj = fresh.briefs.is_empty() || proxy_per_project(&fresh);
                let existing = fresh.briefs.iter().find(|b| b.project == project).cloned();
                let mut dec = existing
                    .as_ref()
                    .and_then(|b| b.decision.clone())
                    .unwrap_or_else(ProxyDecision::default);
                dec.mode = mode.clone();
                dec.auto_max_severity = auto_max_severity;
                dec.rules = rules;
                if !harness.is_empty() {
                    dec.agent = harness;
                }
                if !model.is_empty() {
                    dec.model = model;
                }
                dec.effort = effort;
                let brief = ProxyBrief {
                    project: project.clone(),
                    about,
                    goals,
                    synopsis,
                    prd: prd_text,
                    prd_at,
                    docs_read: existing.as_ref().map(|b| b.docs_read.clone()).unwrap_or_default(),
                    roadmap,
                    handoff,
                    watch_agent,
                    paused: if per_proj { Some(paused) } else { None },
                    decision: Some(dec),
                    extra: existing.map(|b| b.extra).unwrap_or_default(),
                };
                let mut next = fresh.clone();
                if let Some(pos) = next.briefs.iter().position(|b| b.project == project) {
                    next.briefs[pos] = brief;
                } else {
                    next.briefs.push(brief);
                }
                watchman_engine::save_proxy_config_live(&fresh, &next)?;
                let lvl = authority_from_decision(&mode, auto_max_severity, Some(paused));
                let _ = watchman_engine::set_proxy_authority(&project, lvl);
                if approve_everything != init_approve {
                    let _ = watchman_engine::set_forward_all_live(approve_everything, &project);
                }
                Ok((next, lvl))
            })();
            handle.update(move |s, _| {
                s.auto.saving = false;
                match res {
                    Ok((next, lvl)) => {
                        // Sync Session Window bottom-bar Proxy pill immediately when saving the active project.
                        if s.current_project().is_some_and(|p| same_project_ref(&p.path, &project)) {
                            s.proxy_level = super::ProxyLevel::from_u8(lvl);
                        }
                        s.auto.proxy_config = next;
                        s.auto.proxy_draft.is_new = false;
                        s.auto.proxy_draft.dirty = false;
                        s.auto.proxy_draft.initial_approve_everything = approve_everything;
                        s.auto.selection = Some(BuiltinSelection::Proxy(Some(project.clone())));
                        s.auto.save_note = Some(if is_new {
                            "Proxy created.".into()
                        } else {
                            "Saved.".into()
                        });
                        s.refresh_automations();
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't save proxy",
                        Some(e),
                        Some("proxy"),
                    ),
                }
            });
        });
    }

    pub fn remove_proxy_project_action(&mut self, project: String) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.auto.saving = true;
        std::thread::spawn(move || {
            let res: Result<(), String> = (|| {
                let fresh = watchman_engine::fetch_proxy_config_live()?;
                let mut next = fresh.clone();
                next.briefs.retain(|b| b.project != project);
                watchman_engine::save_proxy_config_live(&fresh, &next)?;
                let _ = watchman_engine::set_forward_all_live(false, &project);
                Ok(())
            })();
            handle.update(move |s, _| {
                s.auto.saving = false;
                match res {
                    Ok(()) => {
                        s.auto.selection = None;
                        s.push_notice(
                            NoticeKind::Info,
                            "Proxy removed from project",
                            None,
                            Some("proxy"),
                        );
                        s.refresh_automations();
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't remove proxy",
                        Some(e),
                        Some("proxy"),
                    ),
                }
            });
        });
    }

    /// Topic: proxy toggle authority preservation
    /// Toggles a project's Proxy on/off while preserving high authority instead of downgrading to Proxy 1.
    pub fn toggle_proxy_card_action(&mut self, project: String, enabled: bool) {
        // Optimistically sync BOTH sidebar (`proxy_config.briefs`) AND open editor (`proxy_draft`) immediately.
        // Default to `"decide"` (not `"recommend"` / Proxy 1) so toggling Proxy back on never silently downgrades Proxy 3 to Proxy 1.
        let fallback_mode = if self.auto.proxy_draft.last_active_mode.is_empty()
            || self.auto.proxy_draft.last_active_mode == "off"
            || self.auto.proxy_draft.last_active_mode == "recommend"
        {
            "decide".to_string()
        } else {
            self.auto.proxy_draft.last_active_mode.clone()
        };
        let fallback_sev = if self.auto.proxy_draft.auto_max_severity >= 4 {
            self.auto.proxy_draft.auto_max_severity
        } else {
            5
        };
        for b in &mut self.auto.proxy_config.briefs {
            if same_project_ref(&b.project, &project) {
                b.paused = Some(!enabled);
                if enabled {
                    let d = b.decision.get_or_insert_with(ProxyDecision::default);
                    if d.mode == "off" || d.mode.is_empty() {
                        d.mode = fallback_mode.clone();
                    }
                    if d.auto_max_severity == 0 {
                        d.auto_max_severity = fallback_sev;
                    }
                }
            }
        }
        if same_project_ref(&self.auto.proxy_draft.project, &project) {
            self.auto.proxy_draft.paused = !enabled;
            if enabled && (self.auto.proxy_draft.mode == "off" || self.auto.proxy_draft.mode.is_empty()) {
                self.auto.proxy_draft.mode = fallback_mode.clone();
                if self.auto.proxy_draft.auto_max_severity == 0 {
                    self.auto.proxy_draft.auto_max_severity = fallback_sev;
                }
            }
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res: Result<u8, String> = (|| {
                let fresh = watchman_engine::fetch_proxy_config_live()?;
                if !proxy_per_project(&fresh) {
                    return Err("Engine cannot switch proxy per project.".into());
                }
                let mut next = fresh.clone();
                let mut saved_lvl = 0u8;
                for b in &mut next.briefs {
                    if same_project_ref(&b.project, &project) {
                        b.paused = Some(!enabled);
                        let d = b.decision.get_or_insert_with(ProxyDecision::default);
                        if enabled {
                            if d.mode == "off" || d.mode.is_empty() {
                                d.mode = fallback_mode.clone();
                            }
                            if d.auto_max_severity == 0 {
                                d.auto_max_severity = fallback_sev;
                            }
                        }
                        saved_lvl =
                            authority_from_decision(&d.mode, d.auto_max_severity, b.paused);
                    }
                }
                watchman_engine::save_proxy_config_live(&fresh, &next)?;
                let _ = watchman_engine::set_proxy_authority(&project, saved_lvl);
                Ok(saved_lvl)
            })();
            handle.update(move |s, _| match res {
                Ok(saved_lvl) => {
                    // Keep the Session Window bottom-bar Proxy pill synchronized with the toggled project.
                    if s.current_project().is_some_and(|p| same_project_ref(&p.path, &project)) {
                        s.proxy_level = super::ProxyLevel::from_u8(saved_lvl);
                    }
                    s.refresh_automations();
                }
                Err(e) => {
                    s.refresh_automations();
                    s.push_notice(
                        NoticeKind::Error,
                        "Proxy switch failed",
                        Some(e),
                        Some("proxy"),
                    );
                }
            });
        });
    }

    /* ── Auditor & Insi Actions (`AuditorEditor.tsx` 1:1) ───────────────── */

    pub fn select_auditor_tab(&mut self, tab: AuditorViewTab) {
        self.auto.auditor_tab = tab;
        let folder = self.auto.auditor_draft.project.clone();
        if folder.is_empty() {
            return;
        }
        match tab {
            AuditorViewTab::Findings => self.refresh_auditor_findings(&folder),
            AuditorViewTab::Errors => self.refresh_insi_errors(&folder),
            AuditorViewTab::Checks | AuditorViewTab::Research | AuditorViewTab::Issues => {
                self.refresh_auditor_insi_report(&folder);
            }
            AuditorViewTab::Settings => {}
        }
    }

    pub fn refresh_auditor_findings(&mut self, folder: &str) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let f = folder.to_string();
        std::thread::spawn(move || {
            let res = watchman_engine::fetch_audit_findings_live(&f);
            handle.update(move |s, _| {
                if let Ok(list) = res {
                    s.auto.findings = list;
                }
            });
        });
    }

    pub fn dismiss_auditor_finding_action(&mut self, id: String) {
        let folder = self.auto.auditor_draft.project.clone();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::dismiss_audit_finding_live(&id);
            handle.update(move |s, _| match res {
                Ok(()) => s.refresh_auditor_findings(&folder),
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Dismiss finding failed",
                    Some(e),
                    Some("auditor"),
                ),
            });
        });
    }

    pub fn clear_auditor_solved_findings_action(&mut self) {
        if !self.auto.confirm_clear_solved {
            self.auto.confirm_clear_solved = true;
            return;
        }
        let folder = self.auto.auditor_draft.project.clone();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.auto.confirm_clear_solved = false;
        std::thread::spawn(move || {
            let res = watchman_engine::clear_solved_audit_findings_live(&folder);
            handle.update(move |s, _| match res {
                Ok(n) => {
                    s.push_notice(
                        NoticeKind::Success,
                        format!("Cleared {n} solved findings"),
                        None,
                        Some("auditor"),
                    );
                    s.refresh_auditor_findings(&folder);
                }
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Clear solved failed",
                    Some(e),
                    Some("auditor"),
                ),
            });
        });
    }

    pub fn refresh_auditor_insi_report(&mut self, folder: &str) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let f = folder.to_string();
        std::thread::spawn(move || {
            let res = watchman_engine::fetch_insi_report_live(&f);
            handle.update(move |s, _| match res {
                Ok(rep) => {
                    s.auto.insi_report = Some(rep);
                    s.auto.insi_problem = None;
                }
                Err(e) => s.auto.insi_problem = Some(e),
            });
        });
    }

    pub fn run_insi_now_action(&mut self) {
        let folder = self.auto.auditor_draft.project.clone();
        if folder.is_empty() || self.auto.insi_busy {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let prev_last_at = self
            .auto
            .insi_report
            .as_ref()
            .map(|r| r.last_at)
            .unwrap_or(0);
        self.auto.insi_busy = true;
        self.auto.insi_note = Some("Starting Insi…".into());
        std::thread::spawn(move || {
            let res = watchman_engine::run_insi_now_live(&folder);
            let started_ok = res.is_ok();
            let folder_poll = folder.clone();
            let handle_poll = handle.clone();
            handle.update(move |s, _| {
                s.auto.insi_busy = false;
                match res {
                    Ok(note) => {
                        s.auto.insi_note = Some(note.clone());
                        s.push_notice(
                            NoticeKind::Info,
                            "Insi run started",
                            Some(note),
                            Some("auditor"),
                        );
                        s.refresh_auditor_insi_report(&folder);
                    }
                    Err(e) => {
                        s.auto.insi_note = Some(e.clone());
                        s.push_notice(
                            NoticeKind::Error,
                            "Run Insi failed",
                            Some(e),
                            Some("auditor"),
                        );
                    }
                }
            });
            // Insi runs asynchronously in `inmem`; poll the report shortly after so immediate
            // failures (e.g. `insi init failed` on a repo with 0 commits) surface visibly as a
            // banner and toast instead of vanishing silently.
            if started_ok {
                for wait_secs in [3u64, 6u64] {
                    std::thread::sleep(std::time::Duration::from_secs(wait_secs));
                    if let Ok(rep) = watchman_engine::fetch_insi_report_live(&folder_poll) {
                        let outcome = rep.last_outcome.trim().to_string();
                        let updated = rep.last_at > prev_last_at && !outcome.is_empty();
                        let failed = updated
                            && (outcome.to_ascii_lowercase().contains("fail")
                                || outcome.to_ascii_lowercase().contains("error")
                                || outcome.to_ascii_lowercase().contains("could not"));
                        handle_poll.update(move |s, _| {
                            s.auto.insi_report = Some(rep);
                            s.auto.insi_problem = None;
                            if updated {
                                s.auto.insi_note = Some(outcome.clone());
                                if failed {
                                    s.push_notice(
                                        NoticeKind::Error,
                                        "Insi run failed",
                                        Some(outcome),
                                        Some("auditor"),
                                    );
                                }
                            }
                        });
                        if updated {
                            break;
                        }
                    }
                }
            }
        });
    }

    pub fn refresh_insi_errors(&mut self, folder: &str) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let f = folder.to_string();
        let st = self.auto.errors_status;
        self.auto.errors_loading = true;
        std::thread::spawn(move || {
            let res = watchman_engine::fetch_insi_errors_live(&f, st);
            handle.update(move |s, _| {
                s.auto.errors_loading = false;
                match res {
                    Ok(rep) => {
                        s.auto.errors_reply = Some(rep);
                        s.auto.errors_problem = None;
                    }
                    Err(e) => s.auto.errors_problem = Some(e),
                }
            });
        });
    }

    pub fn register_insi_error_dsn_action(&mut self) {
        let folder = self.auto.auditor_draft.project.clone();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.auto.errors_loading = true;
        std::thread::spawn(move || {
            let res = watchman_engine::register_insi_error_project_live(&folder);
            handle.update(move |s, _| {
                s.auto.errors_loading = false;
                match res {
                    Ok(rep) => {
                        s.auto.errors_reply = Some(rep);
                        s.auto.errors_problem = None;
                        s.refresh_insi_errors(&folder);
                    }
                    Err(e) => s.auto.errors_problem = Some(e),
                }
            });
        });
    }

    pub fn set_insi_error_issue_action(
        &mut self,
        issue_id: String,
        project_id: String,
        action: &'static str,
    ) {
        let folder = self.auto.auditor_draft.project.clone();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::set_insi_error_status_live(&issue_id, &project_id, action);
            handle.update(move |s, _| match res {
                Ok(()) => s.refresh_insi_errors(&folder),
                Err(e) => s.auto.errors_problem = Some(e),
            });
        });
    }

    pub fn save_auditor_draft_action(&mut self) {
        let raw_project = self.auto.auditor_draft.project.trim().to_string();
        if raw_project.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Choose a project",
                Some("Select a project folder before saving the auditor.".into()),
                Some("auditor"),
            );
            return;
        }
        let project = if cfg!(windows) && self.auto.auditor_draft.is_new {
            raw_project.replace('/', "\\")
        } else {
            raw_project
        };
        let is_new = self.auto.auditor_draft.is_new;
        let on = self.auto.auditor_draft.on;
        let mut settings = self.auto.auditor_draft.settings.clone();
        if let Ok(v) = self.auto.auditor_draft.budget_in.text.trim().parse::<u32>() {
            settings.budget = v.clamp(1, 200);
        }
        if let Ok(v) = self.auto.auditor_draft.settle_in.text.trim().parse::<u32>() {
            settings.settle_minutes = v.clamp(0, 1440);
        }
        if let Ok(v) = self.auto.auditor_draft.rounds_in.text.trim().parse::<u32>() {
            settings.max_rounds = v.clamp(1, 20);
        }
        if let Ok(v) = self.auto.auditor_draft.insi_mins_in.text.trim().parse::<u32>() {
            settings.insi_daily_minutes = Some(v.clamp(0, 1440));
        }

        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.auto.saving = true;
        self.auto.save_note = None;
        std::thread::spawn(move || {
            let res: Result<AuditStateFull, String> = (|| {
                let fresh = watchman_engine::fetch_audit_state_live(None)?.settings;
                if is_new && fresh.folders.iter().any(|f| same_project_ref(f, &project)) {
                    return Err("The auditor already reviews this project.".into());
                }
                let mut folders = fresh.folders.clone();
                if !folders.iter().any(|f| f == &project) {
                    folders.push(project.clone());
                }
                let per_folder = audit_per_folder(&fresh) || (is_new && fresh.folders.is_empty());
                let enabled = if per_folder {
                    fresh.enabled || on
                } else {
                    settings.enabled
                };
                let paused_folders = if per_folder {
                    let mut p: Vec<String> = fresh
                        .paused_folders
                        .clone()
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|f| f != &project)
                        .collect();
                    if !fresh.enabled && on {
                        for f in &folders {
                            if f != &project && !p.contains(f) {
                                p.push(f.clone());
                            }
                        }
                    }
                    if !on && !p.contains(&project) {
                        p.push(project.clone());
                    }
                    Some(p)
                } else {
                    fresh.paused_folders
                };
                let payload = AuditSettingsFull {
                    folders,
                    enabled,
                    paused_folders,
                    extra: fresh.extra,
                    ..settings
                };
                watchman_engine::save_audit_settings_live(&payload)
            })();
            handle.update(move |s, _| {
                s.auto.saving = false;
                match res {
                    Ok(next) => {
                        s.auto.audit_state = next;
                        s.auto.auditor_draft.is_new = false;
                        s.auto.auditor_draft.dirty = false;
                        s.auto.selection = Some(BuiltinSelection::Auditor(Some(project.clone())));
                        s.auto.save_note = Some(if is_new {
                            "Auditor created.".into()
                        } else {
                            "Saved.".into()
                        });
                        s.refresh_automations();
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't save auditor",
                        Some(e),
                        Some("auditor"),
                    ),
                }
            });
        });
    }

    pub fn remove_auditor_folder_action(&mut self, folder: String) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.auto.saving = true;
        std::thread::spawn(move || {
            let res: Result<(), String> = (|| {
                let mut fresh = watchman_engine::fetch_audit_state_live(None)?.settings;
                fresh.folders.retain(|f| f != &folder);
                fresh.enabled = !fresh.folders.is_empty() && fresh.enabled;
                if let Some(ref mut p) = fresh.paused_folders {
                    p.retain(|f| f != &folder);
                }
                let _ = watchman_engine::save_audit_settings_live(&fresh)?;
                Ok(())
            })();
            handle.update(move |s, _| {
                s.auto.saving = false;
                match res {
                    Ok(()) => {
                        s.auto.selection = None;
                        s.push_notice(
                            NoticeKind::Info,
                            "Auditor removed from project",
                            None,
                            Some("auditor"),
                        );
                        s.refresh_automations();
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't remove auditor",
                        Some(e),
                        Some("auditor"),
                    ),
                }
            });
        });
    }

    pub fn toggle_auditor_card_action(&mut self, folder: String, enabled: bool) {
        // Optimistically sync BOTH sidebar (`audit_state.settings`) AND open editor (`auditor_draft`)
        if let Some(next) = with_folder_audit(&self.auto.audit_state.settings, &folder, enabled) {
            self.auto.audit_state.settings = next;
        } else if !audit_per_folder(&self.auto.audit_state.settings) {
            self.auto.audit_state.settings.enabled = enabled;
        }
        if same_project_ref(&self.auto.auditor_draft.project, &folder) {
            self.auto.auditor_draft.on = enabled;
            if !self.auto.auditor_draft.per_folder {
                self.auto.auditor_draft.settings.enabled = enabled;
            }
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res: Result<(), String> = (|| {
                let fresh = watchman_engine::fetch_audit_state_live(None)?.settings;
                let next = with_folder_audit(&fresh, &folder, enabled)
                    .ok_or_else(|| "Engine cannot switch auditor per folder.".to_string())?;
                let _ = watchman_engine::save_audit_settings_live(&next)?;
                Ok(())
            })();
            handle.update(move |s, _| match res {
                Ok(()) => s.refresh_automations(),
                Err(e) => {
                    s.refresh_automations();
                    s.push_notice(
                        NoticeKind::Error,
                        "Auditor switch failed",
                        Some(e),
                        Some("auditor"),
                    );
                }
            });
        });
    }

    /* ── Background Jobs Actions (`BackgroundJobsPanel.tsx` 1:1) ────────── */

    pub fn save_jobs_draft_action(&mut self) {
        let mut settings = self.auto.jobs_draft.settings.clone();
        if let Ok(v) = self.auto.jobs_draft.max_calls_in.text.trim().parse::<u32>() {
            settings.max_calls = v.clamp(1, 1000);
        }
        if let Ok(v) = self.auto.jobs_draft.interval_in.text.trim().parse::<u32>() {
            settings.interval_secs = v.clamp(0, 86400);
        }
        let hour_raw = self.auto.jobs_draft.max_per_hour_in.text.trim();
        if !hour_raw.is_empty()
            && let Ok(v) = hour_raw.parse::<u32>()
        {
            settings.max_calls_per_hour = Some(v.clamp(1, watchman_engine::MAX_JOBS_CALLS_PER_HOUR));
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.auto.saving = true;
        self.auto.save_note = None;
        std::thread::spawn(move || {
            let res = watchman_engine::save_jobs_settings_live(&settings);
            handle.update(move |s, _| {
                s.auto.saving = false;
                match res {
                    Ok(next) => {
                        s.auto.jobs_state = next;
                        s.load_jobs_draft();
                        s.auto.save_note = Some("Saved.".into());
                        s.refresh_automations();
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Couldn't save background jobs",
                        Some(e),
                        Some("jobs"),
                    ),
                }
            });
        });
    }

    pub fn run_jobs_now_action(&mut self) {
        if self.auto.jobs_draft.running || !jobs_is_on(&self.auto.jobs_draft.settings) {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.auto.jobs_draft.running = true;
        self.auto.jobs_draft.run_note = None;
        std::thread::spawn(move || {
            let res = watchman_engine::run_jobs_now_live();
            handle.update(move |s, _| {
                s.auto.jobs_draft.running = false;
                match res {
                    Ok(msg) => {
                        s.auto.jobs_draft.run_note = Some(msg);
                        s.refresh_automations();
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Run background jobs failed",
                        Some(e),
                        Some("jobs"),
                    ),
                }
            });
        });
    }

    pub fn toggle_jobs_card_action(&mut self, enabled: bool) {
        // Optimistically sync BOTH sidebar (`jobs_state.settings`) AND open editor (`jobs_draft.settings`)
        let next_mode = if enabled {
            if jobs_is_on(&self.auto.jobs_state.settings) {
                self.auto.jobs_state.settings.mode.clone()
            } else {
                "local".into()
            }
        } else {
            "off".into()
        };
        self.auto.jobs_state.settings.mode = next_mode.clone();
        self.auto.jobs_draft.settings.mode = next_mode;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res: Result<(), String> = (|| {
                let mut fresh = watchman_engine::fetch_jobs_state_live()?.settings;
                fresh.mode = if enabled {
                    if jobs_is_on(&fresh) {
                        fresh.mode
                    } else {
                        "local".into()
                    }
                } else {
                    "off".into()
                };
                let _ = watchman_engine::save_jobs_settings_live(&fresh)?;
                Ok(())
            })();
            handle.update(move |s, _| match res {
                Ok(()) => s.refresh_automations(),
                Err(e) => {
                    s.refresh_automations();
                    s.push_notice(
                        NoticeKind::Error,
                        "Background jobs switch failed",
                        Some(e),
                        Some("jobs"),
                    );
                }
            });
        });
    }

    pub fn is_proxy_on_for(&self, project: &str) -> bool {
        proxy_on_for(&self.auto.proxy_config, project)
    }
}
