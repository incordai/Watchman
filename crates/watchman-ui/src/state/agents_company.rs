//! Reactive state and live actions for Phase 4:
//! - Agents & Orchestration (Live Agents, Orch Runs/Proposals, Sandbox Pool, Codex JSONL,
//!   Skills & Task Blackboard, Agent Memory & Inmetric Benchmarks)
//! - Company & Spaces (Registry Spaces, Teams & P2P Folders, Connectors & Trackers)

#![forbid(unsafe_code)]

use std::collections::HashMap;

use rune::TextEdit;
use watchman_engine::{CodexSessionFile, HarnessVersionStatus, MemorySearchHit, SandboxSlot};
use watchman_kit::NoticeKind;

use super::WatchmanState;
use crate::pages::chat::dot_field::DotFieldSim;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AgentStudioCategory {
    #[default]
    All,
    Personal,
    Pro,
}

impl AgentStudioCategory {
    pub const ALL: [AgentStudioCategory; 3] = [
        AgentStudioCategory::All,
        AgentStudioCategory::Personal,
        AgentStudioCategory::Pro,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::All => "All",
            Self::Personal => "Personal",
            Self::Pro => "Pro",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AgentStudioPane {
    #[default]
    Board,
    AgentChat,
    AgentSettings,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CompanyStudioPane {
    #[default]
    Boardroom,
    DeptChat,
    DeptSettings,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AgentsTab {
    #[default]
    LiveOrch,
    Sandboxes,
    SkillsTasks,
    MemoryBench,
}

impl AgentsTab {
    pub const ALL: [AgentsTab; 4] = [
        AgentsTab::LiveOrch,
        AgentsTab::Sandboxes,
        AgentsTab::SkillsTasks,
        AgentsTab::MemoryBench,
    ];

    pub fn label(self) -> &'static str {
        match self {
            AgentsTab::LiveOrch => "Live & Orchestrator",
            AgentsTab::Sandboxes => "Sandboxes & Codex",
            AgentsTab::SkillsTasks => "Skills & Tasks",
            AgentsTab::MemoryBench => "Memory & Benchmarks",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CompanyTab {
    #[default]
    Spaces,
    TeamP2p,
    Connectors,
}

impl CompanyTab {
    pub const ALL: [CompanyTab; 3] = [
        CompanyTab::Spaces,
        CompanyTab::TeamP2p,
        CompanyTab::Connectors,
    ];

    pub fn label(self) -> &'static str {
        match self {
            CompanyTab::Spaces => "Spaces & Companies",
            CompanyTab::TeamP2p => "Team, Devices & P2P",
            CompanyTab::Connectors => "Connectors & Vault",
        }
    }
}

pub struct AgentsCompanyState {
    pub agents_tab: AgentsTab,
    pub company_tab: CompanyTab,
    pub sandboxes: Vec<SandboxSlot>,
    pub codex_sessions: Vec<CodexSessionFile>,
    pub harness_versions: Vec<HarnessVersionStatus>,
    pub loading: bool,
    // Agents Studio (`All Agents` communication board + per-agent chat & settings)
    pub agent_category: AgentStudioCategory,
    pub agent_pane: AgentStudioPane,
    pub selected_agent_id: String,
    pub selected_board_task: usize,
    pub agent_chat_input: TextEdit,
    pub agent_chat_mode: &'static str,
    pub agent_plus_menu_open: bool,
    pub agent_automation_on: HashMap<String, bool>,
    pub agent_board_collab_on: HashMap<String, bool>,
    pub agents_coming_soon: Option<(String, String)>,
    pub agents_coming_soon_dots: Option<DotFieldSim>,
    pub agents_anim_secs: f64,
    // Company Studio (Company dropdown + Executive Boardroom with Human CEO controller + Departments)
    pub company_pane: CompanyStudioPane,
    pub selected_company_idx: usize,
    pub company_picker_open: bool,
    pub selected_dept_id: String,
    pub selected_company_topic: usize,
    pub company_chat_input: TextEdit,
    pub company_chat_mode: &'static str,
    pub company_plus_menu_open: bool,
    pub dept_automation_on: HashMap<String, bool>,
    pub dept_board_report_on: HashMap<String, bool>,
    pub dept_ceo_approval_req: HashMap<String, bool>,
    pub company_coming_soon: Option<(String, String)>,
    pub company_coming_soon_dots: Option<DotFieldSim>,
    pub company_anim_secs: f64,
    // Skills & Tasks forms
    pub skill_name: TextEdit,
    pub skill_desc: TextEdit,
    pub skill_body: TextEdit,
    pub task_title: TextEdit,
    pub task_goal: TextEdit,
    // Agent memory recall
    pub recall_query: TextEdit,
    pub recall_hits: Vec<MemorySearchHit>,
    // Company / Team / P2P forms
    pub team_name_input: TextEdit,
    pub team_invite_input: TextEdit,
    pub p2p_folder_input: TextEdit,
}

impl Default for AgentsCompanyState {
    fn default() -> Self {
        Self {
            agents_tab: AgentsTab::LiveOrch,
            company_tab: CompanyTab::Spaces,
            sandboxes: Vec::new(),
            codex_sessions: Vec::new(),
            harness_versions: Vec::new(),
            loading: false,
            agent_category: AgentStudioCategory::All,
            agent_pane: AgentStudioPane::Board,
            selected_agent_id: "finance".into(),
            selected_board_task: 0,
            agent_chat_input: TextEdit::new(""),
            agent_chat_mode: "direct",
            agent_plus_menu_open: false,
            agent_automation_on: HashMap::from([
                ("finance".into(), true),
                ("travel".into(), true),
                ("planner".into(), true),
                ("marketer".into(), false),
                ("researcher".into(), true),
                ("builder".into(), true),
                ("wellness".into(), false),
            ]),
            agent_board_collab_on: HashMap::from([
                ("finance".into(), true),
                ("travel".into(), true),
                ("planner".into(), true),
                ("marketer".into(), true),
                ("researcher".into(), true),
                ("builder".into(), true),
                ("wellness".into(), true),
            ]),
            agents_coming_soon: None,
            agents_coming_soon_dots: None,
            agents_anim_secs: 0.0,
            company_pane: CompanyStudioPane::Boardroom,
            selected_company_idx: 0,
            company_picker_open: false,
            selected_dept_id: "finance".into(),
            selected_company_topic: 0,
            company_chat_input: TextEdit::new(""),
            company_chat_mode: "directive",
            company_plus_menu_open: false,
            dept_automation_on: HashMap::from([
                ("finance".into(), true),
                ("marketing".into(), true),
                ("hr".into(), true),
                ("ops".into(), true),
                ("sales".into(), false),
            ]),
            dept_board_report_on: HashMap::from([
                ("finance".into(), true),
                ("marketing".into(), true),
                ("hr".into(), true),
                ("ops".into(), true),
                ("sales".into(), true),
            ]),
            dept_ceo_approval_req: HashMap::from([
                ("finance".into(), true),
                ("marketing".into(), true),
                ("hr".into(), true),
                ("ops".into(), true),
                ("sales".into(), true),
            ]),
            company_coming_soon: None,
            company_coming_soon_dots: None,
            company_anim_secs: 0.0,
            skill_name: TextEdit::new(""),
            skill_desc: TextEdit::new(""),
            skill_body: TextEdit::new(""),
            task_title: TextEdit::new(""),
            task_goal: TextEdit::new(""),
            recall_query: TextEdit::new(""),
            recall_hits: Vec::new(),
            team_name_input: TextEdit::new(""),
            team_invite_input: TextEdit::new(""),
            p2p_folder_input: TextEdit::new(""),
        }
    }
}

impl WatchmanState {
    pub fn refresh_agents_company(&mut self) {
        if self.ac.loading {
            return;
        }
        self.ac.loading = true;
        let Some(handle) = self.app_handle.clone() else {
            self.ac.loading = false;
            return;
        };
        std::thread::spawn(move || {
            let sandboxes = watchman_engine::list_sandboxes();
            let codex_sessions = watchman_engine::inspect_live_codex_sessions(900);
            let harness_versions = watchman_engine::check_harness_versions();
            let insights = watchman_engine::compute_inmetric_insights();
            handle.update(move |s, _| {
                s.ac.sandboxes = sandboxes;
                s.ac.codex_sessions = codex_sessions;
                s.ac.harness_versions = harness_versions;
                s.mem.dashboard.insights = insights;
                s.ac.loading = false;
            });
        });
    }

    pub fn release_sandbox_action(&mut self, id: String) {
        match watchman_engine::release_sandbox(&id) {
            Ok(_) => {
                self.ac.sandboxes = watchman_engine::list_sandboxes();
                self.push_notice(NoticeKind::Info, "Sandbox released", Some(id), Some("sandboxes"));
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Release failed", Some(e), Some("sandboxes")),
        }
    }

    pub fn prune_idle_sandboxes_action(&mut self) {
        match watchman_engine::prune_idle_sandboxes() {
            Ok(removed) => {
                self.ac.sandboxes = watchman_engine::list_sandboxes();
                self.push_notice(
                    NoticeKind::Success,
                    "Pruned idle sandboxes",
                    Some(format!("Removed {removed} idle worktree sandboxes.")),
                    Some("sandboxes"),
                );
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Prune failed",
                Some(e),
                Some("sandboxes"),
            ),
        }
    }

    pub fn wake_orch_run_action(&mut self, run_id: String) {
        match watchman_engine::orch_wake_run(&run_id) {
            Ok(_) => {
                self.push_notice(NoticeKind::Success, "Orchestrator woken", Some(run_id), Some("orch"));
                self.refresh_http_host();
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Wake failed", Some(e), Some("orch")),
        }
    }

    pub fn respond_orch_proposal_action(&mut self, id: String, decision: &'static str) {
        match watchman_engine::respond_orch_proposal(&id, decision) {
            Ok(_) => {
                self.host.orch_proposals.retain(|p| p.id != id);
                self.push_notice(
                    NoticeKind::Success,
                    format!("Proposal {decision}"),
                    Some(id),
                    Some("orch"),
                );
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Proposal response failed", Some(e), Some("orch")),
        }
    }

    pub fn add_skill_action(&mut self) {
        let name = self.ac.skill_name.text.trim().to_string();
        let desc = self.ac.skill_desc.text.trim().to_string();
        let body = self.ac.skill_body.text.trim().to_string();
        if name.is_empty() {
            return;
        }
        match watchman_engine::add_skill(&name, &desc, &body) {
            Ok(_) => {
                self.ac.skill_name = TextEdit::new("");
                self.ac.skill_desc = TextEdit::new("");
                self.ac.skill_body = TextEdit::new("");
                self.push_notice(NoticeKind::Success, "Skill added", Some(name), Some("skills"));
                self.refresh_http_host();
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Add skill failed", Some(e), Some("skills")),
        }
    }

    pub fn create_task_blackboard_action(&mut self) {
        let title = self.ac.task_title.text.trim().to_string();
        let goal = self.ac.task_goal.text.trim().to_string();
        if title.is_empty() {
            return;
        }
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        match watchman_engine::create_task_blackboard(&cwd, &title, &goal) {
            Ok(_) => {
                self.ac.task_title = TextEdit::new("");
                self.ac.task_goal = TextEdit::new("");
                self.push_notice(NoticeKind::Success, "Task created", Some(title), Some("tasks"));
                self.refresh_http_host();
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Create task failed", Some(e), Some("tasks")),
        }
    }

    pub fn run_agent_memory_recall(&mut self) {
        let query = self.ac.recall_query.text.trim().to_string();
        if query.is_empty() {
            self.ac.recall_hits.clear();
            return;
        }
        let cwd = self
            .current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default();
        match watchman_engine::search_memory_entries(&query, &cwd, 20) {
            Ok(hits) => self.ac.recall_hits = hits,
            Err(e) => self.push_notice(NoticeKind::Error, "Recall failed", Some(e), Some("memory")),
        }
    }

    pub fn create_team_action(&mut self) {
        let name = self.ac.team_name_input.text.trim().to_string();
        if name.is_empty() {
            return;
        }
        match watchman_engine::create_team_named(&name) {
            Ok(()) => {
                self.ac.team_name_input = TextEdit::new("");
                self.push_notice(NoticeKind::Success, "Team created", Some(name), Some("team"));
                self.refresh_http_host();
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Create team failed", Some(e), Some("team")),
        }
    }

    pub fn join_team_action(&mut self) {
        let code = self.ac.team_invite_input.text.trim().to_string();
        if code.is_empty() {
            return;
        }
        match watchman_engine::join_team_invite(&code) {
            Ok(()) => {
                self.ac.team_invite_input = TextEdit::new("");
                self.push_notice(NoticeKind::Success, "Joined team", Some(code), Some("team"));
                self.refresh_http_host();
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Join team failed", Some(e), Some("team")),
        }
    }

    pub fn bind_p2p_action(&mut self) {
        let folder = self.ac.p2p_folder_input.text.trim().to_string();
        if folder.is_empty() {
            return;
        }
        match watchman_engine::bind_p2p_folder_path(&folder) {
            Ok(()) => {
                self.ac.p2p_folder_input = TextEdit::new("");
                self.push_notice(NoticeKind::Success, "P2P folder bound", Some(folder), Some("p2p"));
                self.refresh_http_host();
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Bind failed", Some(e), Some("p2p")),
        }
    }
}
