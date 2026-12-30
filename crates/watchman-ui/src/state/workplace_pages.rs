//! State & real live API actions for the final 5 Workplace Settings pages:
//! - Settings › Companies (7 coming-soon tabs, zero API calls)
//! - Settings › Team (1:1 `TeamSettingsPage.tsx` + `TeamPage.tsx` + `TeamDetail.tsx` + `TeamDevices.tsx` + `MergePanel.tsx`)
//! - Settings › Inbox (1:1 `InboxSettings.tsx` + Connectors GitHub account sync + GitLab/ADO/Jira/Linear/Notifications)
//! - Settings › Archive (1:1 `ArchivePage` Projects + Conversations)
//! - Settings › Worktrees (1:1 `WorktreesSection` + `WorktreesPage` + Create/Delete modals + Cleanup)

#![forbid(unsafe_code)]

use std::collections::BTreeMap;
use std::path::Path;

use rune::TextEdit;
use watchman_engine::{
    ArchivedProjectRecord, CodeVersionRecord, GithubCliStatus, InboxGithubAccountStatus,
    InboxTrackerHiddenPrefs, JiraAccountStatus, JiraProjectItem, LinearTeamItem,
    MergeCandidateRecord, MergeStateSnapshot, OwnerKeySnapshot, P2pBindingsSnapshot,
    ProjectNotificationRule, TeamMemberRecord, TeamPeersSnapshot, TeamRecord, TokenTrackerStatus,
    WorktreeInfo,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CompaniesSettingsTab {
    #[default]
    Companies,
    Departments,
    Board,
    Permissions,
    Policies,
    Sources,
    Connections,
}

impl CompaniesSettingsTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Companies => "companies",
            Self::Departments => "departments",
            Self::Board => "board",
            Self::Permissions => "permissions",
            Self::Policies => "policies",
            Self::Sources => "sources",
            Self::Connections => "connections",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "departments" => Self::Departments,
            "board" => Self::Board,
            "permissions" => Self::Permissions,
            "policies" => Self::Policies,
            "sources" => Self::Sources,
            "connections" => Self::Connections,
            _ => Self::Companies,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TeamSettingsTab {
    #[default]
    Teams,
    Key,
    Device,
}

impl TeamSettingsTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Teams => "teams",
            Self::Key => "owner-key",
            Self::Device => "device",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "owner-key" => Self::Key,
            "device" => Self::Device,
            _ => Self::Teams,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum InboxSettingsTab {
    #[default]
    Notifications,
    Github,
    Gitlab,
    Ado,
    Jira,
    Linear,
}

impl InboxSettingsTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Notifications => "notifications",
            Self::Github => "github",
            Self::Gitlab => "gitlab",
            Self::Ado => "azuredevops",
            Self::Jira => "jira",
            Self::Linear => "linear",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "github" => Self::Github,
            "gitlab" => Self::Gitlab,
            "azuredevops" => Self::Ado,
            "jira" => Self::Jira,
            "linear" => Self::Linear,
            _ => Self::Notifications,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ArchiveSettingsTab {
    #[default]
    Projects,
    Conversations,
}

impl ArchiveSettingsTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Projects => "projects",
            Self::Conversations => "conversations",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "conversations" => Self::Conversations,
            _ => Self::Projects,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum WorktreesSettingsTab {
    #[default]
    Worktrees,
    Cleanup,
}

impl WorktreesSettingsTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Worktrees => "worktrees",
            Self::Cleanup => "cleanup",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "cleanup" => Self::Cleanup,
            _ => Self::Worktrees,
        }
    }
}

pub struct WorkplacePagesState {
    // 1. Companies (Coming Soon)
    pub companies_tab: CompaniesSettingsTab,

    // 2. Team (`TeamSettingsPage.tsx`)
    pub team_tab: TeamSettingsTab,
    pub teams: Vec<TeamRecord>,
    pub teams_loaded: bool,
    pub teams_failed: bool,
    pub bindings: P2pBindingsSnapshot,
    pub bindings_loaded: bool,
    pub p2p_off: bool,
    pub device_syncing: Option<bool>,
    pub owner_channel_pinned: String,
    pub owner_key: Option<OwnerKeySnapshot>,
    pub owner_key_failed: bool,
    pub show_owner_key: bool,
    pub owner_key_paste: TextEdit,
    pub team_note: Option<String>,
    pub team_error: Option<String>,
    pub team_busy: bool,
    pub team_create_open: bool,
    pub team_create_name: TextEdit,
    pub team_create_folder: TextEdit,
    pub team_join_open: bool,
    pub team_join_id: TextEdit,
    pub team_join_key: TextEdit,
    pub team_join_owner: TextEdit,
    pub team_join_folder: TextEdit,
    pub team_join_crew_code: TextEdit,
    pub team_join_owner_code: TextEdit,
    pub team_join_codes_open: bool,
    pub team_pasted_keys: BTreeMap<String, String>,
    pub team_orphan_keys: BTreeMap<String, String>,
    pub team_detail_id: Option<String>,
    pub team_detail_members: Vec<TeamMemberRecord>,
    pub team_detail_members_loaded: bool,
    pub team_detail_peers: Option<TeamPeersSnapshot>,
    pub team_detail_candidates: Vec<MergeCandidateRecord>,
    pub team_detail_merge_state: Option<MergeStateSnapshot>,
    pub team_detail_open_file: Option<String>,
    pub team_detail_versions: Vec<CodeVersionRecord>,
    pub team_detail_invite: String,
    pub team_detail_owner_code: String,
    pub team_detail_email: TextEdit,
    pub team_detail_bind_folder: TextEdit,
    pub team_detail_bind_key: TextEdit,
    pub team_detail_set_key: TextEdit,
    pub team_detail_revealed_key: String,
    pub team_detail_delete_open: bool,
    pub team_detail_delete_in: TextEdit,
    pub team_detail_notice: Option<String>,
    pub team_detail_chat_messages: Vec<watchman_engine::P2pTeamMessage>,
    pub team_detail_chat_in: TextEdit,
    pub team_detail_chat_busy: bool,
    pub team_detail_chat_gen: u64,
    pub team_detail_chat_err: Option<String>,

    // 3. Inbox Settings (`InboxSettings.tsx` + Connectors GitHub sync)
    pub inbox_tab: InboxSettingsTab,
    pub notif_rules: BTreeMap<String, ProjectNotificationRule>,
    pub notif_selecting: bool,
    pub notif_selected: Vec<String>,
    pub notif_expanded: Option<String>,
    pub github_account: InboxGithubAccountStatus,
    pub github_cli: GithubCliStatus,
    pub github_checked: bool,
    pub github_token_open: bool,
    pub github_token_in: TextEdit,
    pub github_note: Option<String>,
    pub gitlab_status: TokenTrackerStatus,
    pub gitlab_url_in: TextEdit,
    pub gitlab_token_in: TextEdit,
    pub gitlab_err: Option<String>,
    pub ado_status: TokenTrackerStatus,
    pub ado_url_in: TextEdit,
    pub ado_token_in: TextEdit,
    pub ado_err: Option<String>,
    pub jira_status: JiraAccountStatus,
    pub jira_site_in: TextEdit,
    pub jira_email_in: TextEdit,
    pub jira_token_in: TextEdit,
    pub jira_projects: Vec<JiraProjectItem>,
    pub jira_err: Option<String>,
    pub linear_connected: bool,
    pub linear_token_in: TextEdit,
    pub linear_teams: Vec<LinearTeamItem>,
    pub linear_err: Option<String>,
    pub tracker_hidden: InboxTrackerHiddenPrefs,

    // 4. Archive (`ArchivePage`)
    pub archive_tab: ArchiveSettingsTab,
    pub archived_projects: Vec<ArchivedProjectRecord>,
    pub show_archived_in_sidebar: bool,
    pub confirm_delete_archived: Option<ArchivedProjectRecord>,

    // 5. Worktrees (`WorktreesSection` + `WorktreesPage`)
    pub worktrees_tab: WorktreesSettingsTab,
    pub wt_project_path: String,
    pub wt_project_dd_open: bool,
    pub wt_trees: Vec<WorktreeInfo>,
    pub wt_branches: Vec<String>,
    pub wt_loaded: bool,
    pub wt_error: Option<String>,
    pub wt_clean_finished: bool,
    pub wt_create_open: bool,
    pub wt_create_existing: bool,
    pub wt_create_branch_in: TextEdit,
    pub wt_create_base: String,
    pub wt_create_base_dd_open: bool,
    pub wt_create_run_setup: bool,
    pub wt_create_error: Option<String>,
    pub wt_delete_target: Option<WorktreeInfo>,
    pub wt_delete_sessions: bool,
    pub wt_delete_error: Option<String>,
}

impl Default for WorkplacePagesState {
    fn default() -> Self {
        let gitlab = TokenTrackerStatus::default();
        let ado = TokenTrackerStatus::default();
        let jira = JiraAccountStatus::default();
        let linear = false;
        Self {
            companies_tab: CompaniesSettingsTab::Companies,
            team_tab: TeamSettingsTab::Teams,
            teams: Vec::new(),
            teams_loaded: false,
            teams_failed: false,
            bindings: P2pBindingsSnapshot::default(),
            bindings_loaded: false,
            p2p_off: false,
            device_syncing: None,
            owner_channel_pinned: String::new(),
            owner_key: None,
            owner_key_failed: false,
            show_owner_key: false,
            owner_key_paste: TextEdit::default(),
            team_note: None,
            team_error: None,
            team_busy: false,
            team_create_open: false,
            team_create_name: TextEdit::default(),
            team_create_folder: TextEdit::default(),
            team_join_open: false,
            team_join_id: TextEdit::default(),
            team_join_key: TextEdit::default(),
            team_join_owner: TextEdit::default(),
            team_join_folder: TextEdit::default(),
            team_join_crew_code: TextEdit::default(),
            team_join_owner_code: TextEdit::default(),
            team_join_codes_open: false,
            team_pasted_keys: BTreeMap::new(),
            team_orphan_keys: BTreeMap::new(),
            team_detail_id: None,
            team_detail_members: Vec::new(),
            team_detail_members_loaded: false,
            team_detail_peers: None,
            team_detail_candidates: Vec::new(),
            team_detail_merge_state: None,
            team_detail_open_file: None,
            team_detail_versions: Vec::new(),
            team_detail_invite: String::new(),
            team_detail_owner_code: String::new(),
            team_detail_email: TextEdit::default(),
            team_detail_bind_folder: TextEdit::default(),
            team_detail_bind_key: TextEdit::default(),
            team_detail_set_key: TextEdit::default(),
            team_detail_revealed_key: String::new(),
            team_detail_delete_open: false,
            team_detail_delete_in: TextEdit::default(),
            team_detail_notice: None,
            team_detail_chat_messages: Vec::new(),
            team_detail_chat_in: TextEdit::default(),
            team_detail_chat_busy: false,
            team_detail_chat_gen: 0,
            team_detail_chat_err: None,

            inbox_tab: InboxSettingsTab::Notifications,
            notif_rules: watchman_engine::load_project_notification_rules(),
            notif_selecting: false,
            notif_selected: Vec::new(),
            notif_expanded: None,
            github_account: InboxGithubAccountStatus::default(),
            github_cli: GithubCliStatus::default(),
            github_checked: false,
            github_token_open: false,
            github_token_in: TextEdit::default(),
            github_note: None,
            gitlab_url_in: TextEdit::new(gitlab.url.clone()),
            gitlab_status: gitlab,
            gitlab_token_in: TextEdit::default(),
            gitlab_err: None,
            ado_url_in: TextEdit::new(ado.url.clone()),
            ado_status: ado,
            ado_token_in: TextEdit::default(),
            ado_err: None,
            jira_site_in: TextEdit::new(jira.site.clone()),
            jira_email_in: TextEdit::new(jira.email.clone()),
            jira_status: jira,
            jira_token_in: TextEdit::default(),
            jira_projects: Vec::new(),
            jira_err: None,
            linear_connected: linear,
            linear_token_in: TextEdit::default(),
            linear_teams: Vec::new(),
            linear_err: None,
            tracker_hidden: watchman_engine::load_inbox_tracker_hidden_prefs(),

            archive_tab: ArchiveSettingsTab::Projects,
            archived_projects: watchman_engine::load_archived_projects(),
            show_archived_in_sidebar: false,
            confirm_delete_archived: None,

            worktrees_tab: WorktreesSettingsTab::Worktrees,
            wt_project_path: String::new(),
            wt_project_dd_open: false,
            wt_trees: Vec::new(),
            wt_branches: Vec::new(),
            wt_loaded: false,
            wt_error: None,
            wt_clean_finished: watchman_engine::load_clean_finished_worktrees(),
            wt_create_open: false,
            wt_create_existing: false,
            wt_create_branch_in: TextEdit::default(),
            wt_create_base: "HEAD".into(),
            wt_create_base_dd_open: false,
            wt_create_run_setup: true,
            wt_create_error: None,
            wt_delete_target: None,
            wt_delete_sessions: false,
            wt_delete_error: None,
        }
    }
}

impl WatchmanState {
    /* ── Team Settings Live Actions ───────────────────────────────────────── */

    /// Refreshes Team, P2P bindings, owner channel, and owner key off the UI thread so clicking
    /// Settings › Team renders immediately in one click without freezing the UI loop.
    /// Topic: non-blocking ui
    pub fn refresh_team_settings_action(&mut self) {
        self.wp_pages.team_error = None;
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let teams = watchman_engine::fetch_teams_typed();
                let bindings = watchman_engine::fetch_p2p_bindings_live().map(|snap| {
                    let mut any_syncing = false;
                    for b in snap.bindings.iter().filter(|x| !x.removed) {
                        if let Ok(peers) = watchman_engine::fetch_p2p_peers_live(&b.team_id)
                            && peers.device_syncing(&snap.node_id)
                        {
                            any_syncing = true;
                        }
                    }
                    (snap, any_syncing)
                });
                let pinned = watchman_engine::fetch_owner_channel_live().ok();
                let key = watchman_engine::fetch_owner_key_live();
                handle.update_if(move |s, _| {
                    match teams {
                        Ok(list) => {
                            s.wp_pages.teams = list;
                            s.wp_pages.teams_failed = false;
                        }
                        Err(_) => s.wp_pages.teams_failed = true,
                    }
                    s.wp_pages.teams_loaded = true;
                    match bindings {
                        Ok((snap, any_syncing)) => {
                            s.wp_pages.bindings = snap;
                            s.wp_pages.p2p_off = false;
                            s.wp_pages.device_syncing = Some(any_syncing);
                        }
                        Err(_) => {
                            s.wp_pages.p2p_off = true;
                            s.wp_pages.device_syncing = Some(false);
                        }
                    }
                    s.wp_pages.bindings_loaded = true;
                    if let Some(p) = pinned {
                        s.wp_pages.owner_channel_pinned = p;
                    }
                    match key {
                        Ok(k) => {
                            s.wp_pages.owner_key = Some(k);
                            s.wp_pages.owner_key_failed = false;
                        }
                        Err(_) => s.wp_pages.owner_key_failed = true,
                    }
                    true
                });
            });
            return;
        }
        match watchman_engine::fetch_teams_typed() {
            Ok(list) => {
                self.wp_pages.teams = list;
                self.wp_pages.teams_failed = false;
            }
            Err(_) => {
                self.wp_pages.teams_failed = true;
            }
        }
        self.wp_pages.teams_loaded = true;

        match watchman_engine::fetch_p2p_bindings_live() {
            Ok(snap) => {
                let mut any_syncing = false;
                for b in snap.bindings.iter().filter(|x| !x.removed) {
                    if let Ok(peers) = watchman_engine::fetch_p2p_peers_live(&b.team_id)
                        && peers.device_syncing(&snap.node_id) {
                            any_syncing = true;
                        }
                }
                self.wp_pages.bindings = snap;
                self.wp_pages.p2p_off = false;
                self.wp_pages.device_syncing = Some(any_syncing);
            }
            Err(_) => {
                self.wp_pages.p2p_off = true;
                self.wp_pages.device_syncing = Some(false);
            }
        }
        self.wp_pages.bindings_loaded = true;

        if let Ok(pinned) = watchman_engine::fetch_owner_channel_live() {
            self.wp_pages.owner_channel_pinned = pinned;
        }

        match watchman_engine::fetch_owner_key_live() {
            Ok(k) => {
                self.wp_pages.owner_key = Some(k);
                self.wp_pages.owner_key_failed = false;
            }
            Err(_) => {
                self.wp_pages.owner_key_failed = true;
            }
        }
    }

    pub fn open_team_detail_action(&mut self, team_id: String) {
        self.wp_pages.team_detail_id = Some(team_id.clone());
        self.wp_pages.team_detail_invite.clear();
        self.wp_pages.team_detail_owner_code.clear();
        self.wp_pages.team_detail_revealed_key.clear();
        self.wp_pages.team_detail_notice = None;
        self.wp_pages.team_detail_open_file = None;
        self.wp_pages.team_detail_versions.clear();
        self.wp_pages.team_detail_delete_open = false;
        self.wp_pages.team_detail_delete_in.text.clear();
        self.wp_pages.team_detail_chat_messages.clear();
        self.wp_pages.team_detail_chat_in.text.clear();
        self.wp_pages.team_detail_chat_busy = false;
        self.wp_pages.team_detail_chat_gen = self.wp_pages.team_detail_chat_gen.wrapping_add(1);
        self.wp_pages.team_detail_chat_err = None;
        let pasted = self
            .wp_pages
            .team_pasted_keys
            .get(&team_id)
            .cloned()
            .unwrap_or_default();
        self.wp_pages.team_detail_bind_key = TextEdit::new(pasted);
        if self.wp_pages.team_detail_bind_folder.text.is_empty() {
            self.wp_pages.team_detail_bind_folder = TextEdit::new(self.current_project_cwd());
        }
        self.refresh_team_detail_action(&team_id);
    }

    pub fn refresh_team_detail_action(&mut self, team_id: &str) {
        self.wp_pages.team_detail_members =
            watchman_engine::fetch_team_members_live(team_id).unwrap_or_default();
        self.wp_pages.team_detail_members_loaded = true;
        self.wp_pages.team_detail_peers = watchman_engine::fetch_p2p_peers_live(team_id).ok();
        self.wp_pages.team_detail_candidates =
            watchman_engine::fetch_p2p_merge_candidates_live(team_id).unwrap_or_default();
        self.wp_pages.team_detail_merge_state =
            watchman_engine::fetch_p2p_merge_state_live(team_id).ok();
        self.refresh_team_chat_action(team_id);
    }

    pub fn refresh_team_chat_action(&mut self, team_id: &str) {
        let tid = team_id.trim().to_string();
        if tid.is_empty() {
            return;
        }
        let chat_gen = self.wp_pages.team_detail_chat_gen;
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let res = watchman_engine::fetch_team_messages_live(&tid, 50);
                handle.update(move |s, _| {
                    if s.wp_pages.team_detail_chat_gen != chat_gen
                        || s.wp_pages.team_detail_id.as_deref() != Some(tid.as_str())
                    {
                        return;
                    }
                    match res {
                        Ok(msgs) => {
                            s.wp_pages.team_detail_chat_messages = msgs;
                            s.wp_pages.team_detail_chat_err = None;
                        }
                        Err(e) => s.wp_pages.team_detail_chat_err = Some(e),
                    }
                });
            });
            return;
        }
        match watchman_engine::fetch_team_messages_live(&tid, 50) {
            Ok(msgs) => {
                self.wp_pages.team_detail_chat_messages = msgs;
                self.wp_pages.team_detail_chat_err = None;
            }
            Err(e) => self.wp_pages.team_detail_chat_err = Some(e),
        }
    }

    pub fn send_team_chat_message_action(&mut self, team_id: String) {
        if self.wp_pages.team_detail_chat_busy {
            return;
        }
        let body = self.wp_pages.team_detail_chat_in.text.trim().to_string();
        if body.is_empty() || team_id.trim().is_empty() {
            return;
        }
        self.wp_pages.team_detail_chat_busy = true;
        self.wp_pages.team_detail_chat_err = None;
        let chat_gen = self.wp_pages.team_detail_chat_gen;
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let res = watchman_engine::post_team_message_live(&team_id, &body);
                handle.update(move |s, _| {
                    if s.wp_pages.team_detail_chat_gen != chat_gen
                        || s.wp_pages.team_detail_id.as_deref() != Some(team_id.as_str())
                    {
                        return;
                    }
                    s.wp_pages.team_detail_chat_busy = false;
                    match res {
                        Ok(msg) => {
                            s.wp_pages.team_detail_chat_messages.push(msg);
                            s.wp_pages.team_detail_chat_in = TextEdit::default();
                            s.wp_pages.team_detail_chat_err = None;
                        }
                        Err(e) => s.wp_pages.team_detail_chat_err = Some(e),
                    }
                });
            });
            return;
        }
        self.wp_pages.team_detail_chat_busy = false;
        match watchman_engine::post_team_message_live(&team_id, &body) {
            Ok(msg) => {
                self.wp_pages.team_detail_chat_messages.push(msg);
                self.wp_pages.team_detail_chat_in = TextEdit::default();
                self.wp_pages.team_detail_chat_err = None;
            }
            Err(e) => self.wp_pages.team_detail_chat_err = Some(e),
        }
    }

    pub fn team_create_submit_action(&mut self) {
        let name = self.wp_pages.team_create_name.text.trim().to_string();
        let folder = self.wp_pages.team_create_folder.text.trim().to_string();
        if name.is_empty() {
            self.wp_pages.team_error = Some("Enter a team name.".into());
            return;
        }
        if folder.is_empty() {
            self.wp_pages.team_error = Some("Pick the folder this team shares.".into());
            return;
        }
        match watchman_engine::create_team_live(&name, &folder) {
            Ok(_) => {
                self.wp_pages.team_create_open = false;
                self.wp_pages.team_create_name.text.clear();
                self.wp_pages.team_note =
                    Some("Team created — you own it, and its key was generated here.".into());
                self.wp_pages.team_error = None;
                self.refresh_team_settings_action();
            }
            Err(e) => {
                self.wp_pages.team_error = Some(e);
            }
        }
    }

    pub fn team_join_direct_action(&mut self) {
        let id = self.wp_pages.team_join_id.text.trim().to_string();
        let key = self.wp_pages.team_join_key.text.trim().to_string();
        let owner = self.wp_pages.team_join_owner.text.trim().to_string();
        let folder = self.wp_pages.team_join_folder.text.trim().to_string();
        if id.is_empty() || key.is_empty() || folder.is_empty() {
            self.wp_pages.team_error = Some("Team ID, team key, and a folder are all needed.".into());
            return;
        }
        if watchman_engine::looks_like_node_key(&key) {
            self.wp_pages.team_error = Some(
                "That is the OWNER key (64 hex chars), not the team key — swap the two boxes."
                    .into(),
            );
            return;
        }
        if !owner.is_empty() && owner.ends_with('=') {
            self.wp_pages.team_error = Some(
                "That is the TEAM key (ends in '='), not the owner key — swap the two boxes."
                    .into(),
            );
            return;
        }
        match watchman_engine::bind_p2p_folder_live(
            &id,
            &folder,
            Some(&key),
            false,
            if owner.is_empty() { None } else { Some(&owner) },
        ) {
            Ok(_) => {
                self.wp_pages.team_join_open = false;
                self.wp_pages.team_note = Some(if owner.is_empty() {
                    "Joined and syncing. Add the owner key later to verify signed rosters.".into()
                } else {
                    "Joined — syncing this folder, and the owner's roster is verifiable here."
                        .into()
                });
                self.wp_pages.team_error = None;
                self.refresh_team_settings_action();
            }
            Err(e) => self.wp_pages.team_error = Some(e),
        }
    }

    pub fn team_join_codes_action(&mut self) {
        let crew_raw = self.wp_pages.team_join_crew_code.text.trim().to_string();
        let owner_raw = self.wp_pages.team_join_owner_code.text.trim().to_string();
        if watchman_engine::looks_like_team_key(&crew_raw)
            || watchman_engine::looks_like_team_key(&owner_raw)
        {
            self.wp_pages.team_error = Some(
                "That is the team KEY, not an invitation code. Use the direct boxes above instead."
                    .into(),
            );
            return;
        }
        let mut entries = Vec::new();
        if !crew_raw.is_empty() {
            entries.push(("crew", watchman_engine::read_invite_bundle(&crew_raw)));
        }
        if !owner_raw.is_empty() {
            entries.push(("owner", watchman_engine::read_invite_bundle(&owner_raw)));
        }
        if entries.is_empty() {
            self.wp_pages.team_error =
                Some("Paste a crew invitation code, an owner pairing code, or both.".into());
            return;
        }
        for (expected, b) in &entries {
            if let Some(ref kind) = b.kind
                && kind != expected {
                    self.wp_pages.team_error = Some(format!(
                        "That is a {kind} code pasted into the {expected} box. Move it to the other box."
                    ));
                    return;
                }
        }
        let mut msgs = Vec::new();
        for (_, b) in entries {
            match watchman_engine::join_team_with_code_live(&b.code) {
                Ok(joined) => {
                    if !b.team_key.is_empty() && !joined.team_id.is_empty() {
                        self.wp_pages
                            .team_pasted_keys
                            .insert(joined.team_id.clone(), b.team_key.clone());
                    }
                    if !b.owner_key.is_empty() {
                        let _ = watchman_engine::set_owner_key_live(&b.owner_key);
                    }
                    msgs.push(if joined.role == "owner-device" {
                        format!("Paired to \"{}\" as your own device.", joined.name)
                    } else {
                        format!("Joined \"{}\". Open it to bind a local folder.", joined.name)
                    });
                }
                Err(e) => {
                    self.wp_pages.team_error = Some(e);
                    return;
                }
            }
        }
        self.wp_pages.team_join_open = false;
        self.wp_pages.team_join_crew_code.text.clear();
        self.wp_pages.team_join_owner_code.text.clear();
        self.wp_pages.team_note = Some(msgs.join(" "));
        self.wp_pages.team_error = None;
        self.refresh_team_settings_action();
    }

    pub fn team_mint_owner_key_action(&mut self) {
        match watchman_engine::set_owner_key_live("") {
            Ok(()) => {
                self.wp_pages.team_note = Some("Owner key created on this device.".into());
                self.refresh_team_settings_action();
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Couldn't create owner key", Some(e), Some("team")),
        }
    }

    pub fn team_adopt_owner_key_action(&mut self) {
        let key = self.wp_pages.owner_key_paste.text.trim().to_string();
        if key.is_empty() {
            return;
        }
        match watchman_engine::set_owner_key_live(&key) {
            Ok(()) => {
                self.wp_pages.owner_key_paste.text.clear();
                self.wp_pages.team_note = Some("This device now holds your owner key.".into());
                self.refresh_team_settings_action();
            }
            Err(e) => self.push_notice(NoticeKind::Error, "Couldn't set owner key", Some(e), Some("team")),
        }
    }

    pub fn team_detail_make_invite_action(&mut self, team_id: String, owner_device: bool) {
        let (uses, ttl) = if owner_device { (2, 1) } else { (3, 168) };
        match watchman_engine::create_team_invite_live(&team_id, uses, ttl, owner_device) {
            Ok(inv) => {
                let tkey = watchman_engine::reveal_p2p_team_key_live(&team_id).unwrap_or_default();
                let okey = if owner_device {
                    watchman_engine::fetch_owner_key_live()
                        .map(|k| k.key)
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                let bundle = watchman_engine::make_invite_bundle(
                    &inv.code,
                    &tkey,
                    if owner_device { "owner" } else { "crew" },
                    &okey,
                );
                if owner_device {
                    self.wp_pages.team_detail_owner_code = bundle;
                    self.wp_pages.team_detail_notice =
                        Some("Pairing code ready — valid 1 hour. Redeem on your other device.".into());
                } else {
                    self.wp_pages.team_detail_invite = bundle;
                    self.wp_pages.team_detail_notice = Some(if tkey.is_empty() {
                        "Invite ready. Bind a folder first if you want the team key included.".into()
                    } else {
                        "Invite ready — share it (includes the team key).".into()
                    });
                }
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(format!("Invite failed: {e}")),
        }
    }

    pub fn team_detail_add_member_action(&mut self, team_id: String) {
        let email = self.wp_pages.team_detail_email.text.trim().to_string();
        if email.is_empty() {
            return;
        }
        match watchman_engine::add_team_member_live(&team_id, &email) {
            Ok(added) => {
                self.wp_pages.team_detail_email.text.clear();
                self.wp_pages.team_detail_notice = Some(format!(
                    "Added {}.",
                    if added.is_empty() { email } else { added }
                ));
                self.refresh_team_detail_action(&team_id);
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(format!("Add member failed: {e}")),
        }
    }

    pub fn team_detail_set_role_action(&mut self, team_id: String, user_id: String, role: &'static str) {
        match watchman_engine::set_team_member_role_live(&team_id, &user_id, role) {
            Ok(()) => {
                self.wp_pages.team_detail_notice = Some(if role == "viewer" {
                    "Member set to read-only — writes are refused by every peer.".into()
                } else {
                    "Member can write to the team again.".into()
                });
                self.refresh_team_detail_action(&team_id);
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    pub fn team_detail_remove_member_action(&mut self, team_id: String, user_id: String) {
        match watchman_engine::remove_team_member_live(&team_id, &user_id) {
            Ok(()) => {
                self.wp_pages.team_detail_notice = Some("Member removed from team.".into());
                self.refresh_team_detail_action(&team_id);
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    pub fn team_detail_bind_folder_action(&mut self, team_id: String, is_owner: bool) {
        let folder = self.wp_pages.team_detail_bind_folder.text.trim().to_string();
        if folder.is_empty() {
            self.wp_pages.team_detail_notice = Some("Pick a local folder to sync.".into());
            return;
        }
        let key = self.wp_pages.team_detail_bind_key.text.trim().to_string();
        let minting = is_owner && key.is_empty();
        match watchman_engine::bind_p2p_folder_live(
            &team_id,
            &folder,
            if key.is_empty() { None } else { Some(&key) },
            minting,
            None,
        ) {
            Ok(_) => {
                if minting {
                    self.wp_pages.team_detail_revealed_key =
                        watchman_engine::reveal_p2p_team_key_live(&team_id).unwrap_or_default();
                }
                self.wp_pages.team_detail_notice = Some("Syncing this team on this device.".into());
                self.refresh_team_settings_action();
                self.refresh_team_detail_action(&team_id);
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    pub fn team_detail_unbind_action(&mut self, team_id: String) {
        match watchman_engine::unbind_p2p_folder_live(&team_id) {
            Ok(()) => {
                self.wp_pages.team_detail_revealed_key.clear();
                self.wp_pages.team_detail_notice = Some("Stopped syncing on this device.".into());
                self.refresh_team_settings_action();
                self.refresh_team_detail_action(&team_id);
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    pub fn team_detail_toggle_reveal_key_action(&mut self, team_id: String) {
        if !self.wp_pages.team_detail_revealed_key.is_empty() {
            self.wp_pages.team_detail_revealed_key.clear();
            return;
        }
        match watchman_engine::reveal_p2p_team_key_live(&team_id) {
            Ok(k) => self.wp_pages.team_detail_revealed_key = k,
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    pub fn team_detail_rotate_key_action(&mut self, team_id: String) {
        match watchman_engine::rotate_p2p_team_key_live(&team_id, None) {
            Ok(true) => {
                self.wp_pages.team_detail_invite.clear();
                self.wp_pages.team_detail_owner_code.clear();
                self.wp_pages.team_detail_revealed_key =
                    watchman_engine::reveal_p2p_team_key_live(&team_id).unwrap_or_default();
                self.wp_pages.team_detail_notice =
                    Some("New team key in use. Share it with all members; earlier invites discarded.".into());
                self.refresh_team_settings_action();
            }
            Ok(false) => {
                self.wp_pages.team_detail_notice = Some("Nothing changed — key unchanged.".into());
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    pub fn team_detail_set_grant_action(&mut self, team_id: String, memory: Option<bool>, chat: Option<bool>) {
        if let Err(e) = watchman_engine::set_p2p_grants_live(&team_id, memory, chat, None) {
            self.wp_pages.team_detail_notice = Some(e);
        } else {
            self.refresh_team_settings_action();
        }
    }

    pub fn team_detail_unpin_decisions_action(&mut self) {
        let _ = watchman_engine::set_owner_channel_live("");
        for b in self.wp_pages.bindings.bindings.clone() {
            if !b.removed {
                let _ = watchman_engine::set_p2p_grants_live(&b.team_id, None, None, Some(false));
            }
        }
        self.wp_pages.team_detail_notice = Some("Unpinned approvals from this team key.".into());
        self.refresh_team_settings_action();
    }

    pub fn team_detail_pause_device_action(&mut self, team_id: String, node_id: String, paused: bool) {
        match watchman_engine::set_team_sync_paused_live(&team_id, &node_id, paused) {
            Ok(()) => {
                self.wp_pages.team_detail_notice = Some(if paused {
                    if node_id.is_empty() {
                        "Stopped sync on every device.".into()
                    } else {
                        "Device removed from sync.".into()
                    }
                } else {
                    "Device allowed to sync again.".into()
                });
                self.refresh_team_detail_action(&team_id);
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    pub fn team_detail_set_merge_policy_action(&mut self, team_id: String, policy: &'static str) {
        match watchman_engine::set_team_merge_policy_live(&team_id, policy) {
            Ok(()) => {
                self.wp_pages.team_detail_notice = Some(if policy == "all" {
                    "Every writing member must now approve a merge.".into()
                } else {
                    "Owner can merge alone now.".into()
                });
                self.refresh_team_detail_action(&team_id);
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    pub fn team_detail_approve_merge_action(&mut self, team_id: String, proposal_id: String) {
        match watchman_engine::approve_p2p_merge_live(&team_id, &proposal_id) {
            Ok(retired) => {
                self.wp_pages.team_detail_notice = Some(if retired > 0 {
                    format!("Approved & merged — {retired} competing version(s) archived.")
                } else {
                    "Merge proposal approved.".into()
                });
                self.refresh_team_detail_action(&team_id);
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    pub fn team_detail_delete_action(&mut self, team_id: String, expected_name: String) {
        if self.wp_pages.team_detail_delete_in.text.trim() != expected_name.trim() {
            self.wp_pages.team_detail_notice =
                Some(format!("Type \"{expected_name}\" exactly to confirm deleting this team."));
            return;
        }
        match watchman_engine::delete_team_live(&team_id) {
            Ok(()) => {
                self.wp_pages.team_detail_id = None;
                self.wp_pages.team_detail_delete_open = false;
                self.wp_pages.team_detail_delete_in.text.clear();
                self.wp_pages.team_note = Some(format!("Deleted team \"{expected_name}\"."));
                self.refresh_team_settings_action();
            }
            Err(e) => self.wp_pages.team_detail_notice = Some(e),
        }
    }

    /* ── Inbox Settings Live Actions (1:1 + Connectors GitHub Sync) ───────── */

    /// Refreshes Inbox tracker/GitHub status off the UI thread so clicking Settings › Inbox
    /// opens immediately without blocking on HTTP or `gh` CLI probes.
    /// Topic: non-blocking ui
    pub fn refresh_inbox_settings_action(&mut self) {
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let notif_rules = watchman_engine::load_project_notification_rules();
                let github_account = watchman_engine::fetch_inbox_github_status_live();
                let github_cli = watchman_engine::probe_github_cli_live();
                let gitlab_status = watchman_engine::gitlab_settings_status();
                let ado_status = watchman_engine::ado_settings_status();
                let jira_status = watchman_engine::jira_settings_status();
                let linear_connected = watchman_engine::linear_settings_connected();
                let tracker_hidden = watchman_engine::load_inbox_tracker_hidden_prefs();
                let jira_projects = if jira_status.connected {
                    watchman_engine::list_jira_projects_live().ok()
                } else {
                    None
                };
                let linear_teams = if linear_connected {
                    watchman_engine::list_linear_teams_live().ok()
                } else {
                    None
                };
                handle.update_if(move |s, _| {
                    s.wp_pages.notif_rules = notif_rules;
                    s.wp_pages.github_account = github_account;
                    s.wp_pages.github_cli = github_cli;
                    s.wp_pages.github_checked = true;
                    s.wp_pages.gitlab_status = gitlab_status;
                    s.wp_pages.ado_status = ado_status;
                    s.wp_pages.jira_status = jira_status;
                    s.wp_pages.linear_connected = linear_connected;
                    s.wp_pages.tracker_hidden = tracker_hidden;
                    if let Some(list) = jira_projects {
                        s.wp_pages.jira_projects = list;
                    }
                    if let Some(list) = linear_teams {
                        s.wp_pages.linear_teams = list;
                    }
                    true
                });
            });
            return;
        }
        self.wp_pages.notif_rules = watchman_engine::load_project_notification_rules();
        self.wp_pages.github_account = watchman_engine::fetch_inbox_github_status_live();
        self.wp_pages.github_cli = watchman_engine::probe_github_cli_live();
        self.wp_pages.github_checked = true;

        self.wp_pages.gitlab_status = watchman_engine::gitlab_settings_status();
        self.wp_pages.ado_status = watchman_engine::ado_settings_status();
        self.wp_pages.jira_status = watchman_engine::jira_settings_status();
        self.wp_pages.linear_connected = watchman_engine::linear_settings_connected();
        self.wp_pages.tracker_hidden = watchman_engine::load_inbox_tracker_hidden_prefs();

        if self.wp_pages.jira_status.connected
            && let Ok(list) = watchman_engine::list_jira_projects_live() {
                self.wp_pages.jira_projects = list;
            }
        if self.wp_pages.linear_connected
            && let Ok(list) = watchman_engine::list_linear_teams_live() {
                self.wp_pages.linear_teams = list;
            }
    }

    pub fn toggle_project_notif_mute_action(&mut self, project_ids: Vec<String>, muted: bool) {
        for pid in project_ids {
            let entry = self.wp_pages.notif_rules.entry(pid).or_default();
            entry.muted = muted;
        }
        let _ = watchman_engine::save_project_notification_rules(&self.wp_pages.notif_rules);
    }

    pub fn toggle_project_notif_category_action(&mut self, project_id: String, cat: &'static str) {
        let entry = self.wp_pages.notif_rules.entry(project_id).or_default();
        if let Some(idx) = entry.disabled_categories.iter().position(|c| c == cat) {
            entry.disabled_categories.remove(idx);
        } else {
            entry.disabled_categories.push(cat.to_string());
        }
        let _ = watchman_engine::save_project_notification_rules(&self.wp_pages.notif_rules);
    }

    pub fn inbox_github_start_device_action(&mut self) {
        self.wp_pages.github_note = None;
        match watchman_engine::start_github_device_signin_live() {
            Ok(code) => {
                let _ = watchman_engine::open_external_url(&code.verification_uri);
                self.wp_pages.github_account.signin = Some(code);
            }
            Err(e) => self.wp_pages.github_note = Some(e),
        }
    }

    pub fn inbox_github_poll_device_action(&mut self) {
        match watchman_engine::poll_github_device_signin_live() {
            Ok(st) if st == "connected" => {
                self.wp_pages.github_account.signin = None;
                self.wp_pages.github_note = Some("Connected to GitHub.".into());
                self.refresh_inbox_settings_action();
            }
            Ok(st) if st == "pending" => {
                self.wp_pages.github_note =
                    Some("Waiting for GitHub confirmation in your browser…".into());
            }
            Ok(other) => {
                self.wp_pages.github_account.signin = None;
                self.wp_pages.github_note = Some(format!("GitHub sign-in status: {other}"));
            }
            Err(e) => self.wp_pages.github_note = Some(e),
        }
    }

    pub fn inbox_github_save_token_action(&mut self) {
        let tok = self.wp_pages.github_token_in.text.trim().to_string();
        match watchman_engine::save_inbox_github_token_live(&tok) {
            Ok(login) => {
                self.wp_pages.github_token_in.text.clear();
                self.wp_pages.github_token_open = false;
                self.wp_pages.github_note = Some(format!("Connected as @{login}."));
                self.refresh_inbox_settings_action();
            }
            Err(e) => self.wp_pages.github_note = Some(e),
        }
    }

    pub fn inbox_github_disconnect_action(&mut self) {
        let _ = watchman_engine::disconnect_inbox_github_live();
        self.wp_pages.github_note = Some("Disconnected GitHub.".into());
        self.refresh_inbox_settings_action();
    }

    pub fn inbox_gitlab_connect_action(&mut self) {
        self.wp_pages.gitlab_err = None;
        let url = self.wp_pages.gitlab_url_in.text.trim().to_string();
        let tok = self.wp_pages.gitlab_token_in.text.trim().to_string();
        match watchman_engine::save_gitlab_settings_live(&url, &tok) {
            Ok(st) => {
                self.wp_pages.gitlab_status = st;
                self.wp_pages.gitlab_token_in.text.clear();
                self.push_notice(NoticeKind::Success, "GitLab connected", Some(url), Some("inbox"));
            }
            Err(e) => self.wp_pages.gitlab_err = Some(e),
        }
    }

    pub fn inbox_gitlab_disconnect_action(&mut self) {
        self.wp_pages.gitlab_status = watchman_engine::disconnect_gitlab_settings();
        self.wp_pages.gitlab_err = None;
    }

    pub fn inbox_ado_connect_action(&mut self) {
        self.wp_pages.ado_err = None;
        let url = self.wp_pages.ado_url_in.text.trim().to_string();
        let tok = self.wp_pages.ado_token_in.text.trim().to_string();
        match watchman_engine::save_ado_settings_live(&url, &tok) {
            Ok(st) => {
                self.wp_pages.ado_status = st;
                self.wp_pages.ado_token_in.text.clear();
                self.push_notice(NoticeKind::Success, "Azure DevOps connected", Some(url), Some("inbox"));
            }
            Err(e) => self.wp_pages.ado_err = Some(e),
        }
    }

    pub fn inbox_ado_disconnect_action(&mut self) {
        self.wp_pages.ado_status = watchman_engine::disconnect_ado_settings();
        self.wp_pages.ado_err = None;
    }

    pub fn inbox_jira_connect_action(&mut self) {
        self.wp_pages.jira_err = None;
        let site = self.wp_pages.jira_site_in.text.trim().to_string();
        let email = self.wp_pages.jira_email_in.text.trim().to_string();
        let tok = self.wp_pages.jira_token_in.text.trim().to_string();
        match watchman_engine::save_jira_settings_live(&site, &email, &tok) {
            Ok(st) => {
                self.wp_pages.jira_status = st;
                self.wp_pages.jira_token_in.text.clear();
                self.wp_pages.tracker_hidden.hidden_jira_project_ids.clear();
                let _ = watchman_engine::save_inbox_tracker_hidden_prefs(&self.wp_pages.tracker_hidden);
                self.wp_pages.jira_projects =
                    watchman_engine::list_jira_projects_live().unwrap_or_default();
                self.push_notice(NoticeKind::Success, "Jira Cloud connected", Some(site), Some("inbox"));
            }
            Err(e) => self.wp_pages.jira_err = Some(e),
        }
    }

    pub fn inbox_jira_disconnect_action(&mut self) {
        self.wp_pages.jira_status = watchman_engine::disconnect_jira_settings();
        self.wp_pages.jira_projects.clear();
        self.wp_pages.jira_err = None;
    }

    pub fn inbox_jira_toggle_project_action(&mut self, project_id: String) {
        let hidden = &mut self.wp_pages.tracker_hidden.hidden_jira_project_ids;
        if let Some(i) = hidden.iter().position(|id| id == &project_id) {
            hidden.remove(i);
        } else {
            hidden.push(project_id);
        }
        let _ = watchman_engine::save_inbox_tracker_hidden_prefs(&self.wp_pages.tracker_hidden);
    }

    pub fn inbox_linear_connect_action(&mut self) {
        self.wp_pages.linear_err = None;
        let tok = self.wp_pages.linear_token_in.text.trim().to_string();
        match watchman_engine::save_linear_settings_live(&tok) {
            Ok(teams) => {
                self.wp_pages.linear_connected = true;
                self.wp_pages.linear_token_in.text.clear();
                self.wp_pages.linear_teams = teams;
                self.push_notice(NoticeKind::Success, "Linear connected", None, Some("inbox"));
            }
            Err(e) => self.wp_pages.linear_err = Some(e),
        }
    }

    pub fn inbox_linear_disconnect_action(&mut self) {
        watchman_engine::disconnect_linear_settings();
        self.wp_pages.linear_connected = false;
        self.wp_pages.linear_teams.clear();
        self.wp_pages.linear_err = None;
    }

    pub fn inbox_linear_toggle_team_action(&mut self, team_id: String) {
        let hidden = &mut self.wp_pages.tracker_hidden.hidden_linear_team_ids;
        if let Some(i) = hidden.iter().position(|id| id == &team_id) {
            hidden.remove(i);
        } else {
            hidden.push(team_id);
        }
        let _ = watchman_engine::save_inbox_tracker_hidden_prefs(&self.wp_pages.tracker_hidden);
    }

    pub fn current_project_cwd(&self) -> String {
        self.current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default()
    }

    /* ── Archive Settings Live Actions (1:1 `ArchivePage`) ────────────────── */

    pub fn refresh_archive_settings_action(&mut self) {
        let mut items = if self.proj.persist_to_disk {
            watchman_engine::load_archived_projects()
        } else {
            self.wp_pages.archived_projects.clone()
        };
        // Also merge any projects archived from the Project Rail (`self.proj.prefs.projects`)
        for (path, app) in &self.proj.prefs.projects {
            if app.archived && !items.iter().any(|x| x.path.eq_ignore_ascii_case(path)) {
                let label = app
                    .label
                    .clone()
                    .filter(|s| !s.is_empty())
                    .or_else(|| {
                        Path::new(path)
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                    })
                    .unwrap_or_else(|| path.clone());
                items.push(ArchivedProjectRecord {
                    path: path.clone(),
                    label,
                    archived_at: 0,
                });
            }
        }
        self.wp_pages.archived_projects = items;
        self.refresh_settings_deep();
    }

    pub fn restore_archived_project_action(&mut self, path: String) {
        self.wp_pages
            .archived_projects
            .retain(|p| !p.path.eq_ignore_ascii_case(&path));
        let _ = watchman_engine::save_archived_projects(&self.wp_pages.archived_projects);
        let app = self.proj.appearance_mut(&path);
        app.archived = false;
        self.persist_project_prefs();
        if let Some(handle) = self.app_handle.clone() {
            let target = path.clone();
            std::thread::spawn(move || {
                let _ = watchman_engine::register_project_folder(&target, None);
                handle.update(move |st, _| {
                    st.proj.prefs = watchman_engine::load_project_prefs();
                    st.hydrate_saved_project_logos();
                    st.refresh_engines();
                    st.refresh_automations();
                });
            });
        } else {
            let _ = watchman_engine::register_project_folder(&path, None);
        }
        self.push_notice(NoticeKind::Success, "Project restored", Some(path), Some("archive"));
    }

    pub fn delete_archived_project_action(&mut self, path: String) {
        self.wp_pages
            .archived_projects
            .retain(|p| !watchman_engine::same_project_ref(&p.path, &path));
        if self.proj.persist_to_disk {
            let _ = watchman_engine::save_archived_projects(&self.wp_pages.archived_projects);
        }
        self.wp_pages.confirm_delete_archived = None;
        self.confirm_remove_project(path.clone());
        watchman_engine::app_log_line("archive.project.delete", &format!("path={path}"));
        self.push_notice(NoticeKind::Info, "Archived project removed", Some(path), Some("archive"));
    }

    /// Permanently clears ALL archived projects from `archived-projects.json`, `project-prefs.json`,
    /// and `inmem` so none can ever come back on refresh or restart.
    pub fn clear_all_archived_projects_action(&mut self) {
        let mut paths: Vec<String> = self
            .wp_pages
            .archived_projects
            .drain(..)
            .map(|p| p.path)
            .collect();
        for (p, app) in &self.proj.prefs.projects {
            if app.archived && !paths.iter().any(|x| watchman_engine::same_project_ref(x, p)) {
                paths.push(p.clone());
            }
        }
        let count = paths.len();
        self.wp_pages.confirm_delete_archived = None;
        self.proj.prefs.projects.retain(|_, app| !app.archived);
        let kept_keys: std::collections::HashSet<String> =
            self.proj.prefs.projects.keys().cloned().collect();
        self.proj.prefs.order.retain(|k| kept_keys.contains(k));
        if self.proj.persist_to_disk {
            let _ = watchman_engine::save_archived_projects(&[]);
        }
        self.persist_project_prefs();
        for p in paths {
            self.confirm_remove_project(p);
        }
        watchman_engine::app_log_line("archive.projects.clear_all", &format!("count={count}"));
        self.push_notice(
            NoticeKind::Success,
            format!("Cleared {count} archived project(s)"),
            None,
            Some("archive"),
        );
    }

    pub fn delete_archived_session_action(&mut self, session_id: String) {
        if self.proj.persist_to_disk {
            let _ = watchman_engine::delete_local_session(&session_id);
        }
        self.deep.indexed_sessions.retain(|e| e.id != session_id);
        self.ws.archived_session_ids.remove(&session_id);
        self.sessions.retain(|s| s.id != session_id);
        if self.active_session >= self.sessions.len() && !self.sessions.is_empty() {
            self.active_session = self.sessions.len() - 1;
        }
        watchman_engine::app_log_line("archive.session.delete", &format!("sid={session_id}"));
        self.push_notice(NoticeKind::Info, "Conversation deleted", Some(session_id), Some("archive"));
    }

    /// Permanently clears ALL archived conversations from disk, `session-index.json`, and memory.
    pub fn clear_all_archived_sessions_action(&mut self) {
        let ids: Vec<String> = self
            .deep
            .indexed_sessions
            .iter()
            .filter(|e| e.archived)
            .map(|e| e.id.clone())
            .collect();
        let count = ids.len();
        for id in ids {
            if self.proj.persist_to_disk {
                let _ = watchman_engine::delete_local_session(&id);
            }
            self.ws.archived_session_ids.remove(&id);
            self.sessions.retain(|s| s.id != id);
        }
        self.deep.indexed_sessions.retain(|e| !e.archived);
        if self.active_session >= self.sessions.len() && !self.sessions.is_empty() {
            self.active_session = self.sessions.len() - 1;
        }
        watchman_engine::app_log_line("archive.sessions.clear_all", &format!("count={count}"));
        self.push_notice(
            NoticeKind::Success,
            format!("Cleared {count} archived conversation(s)"),
            None,
            Some("archive"),
        );
    }

    /* ── Worktrees Settings Live Actions (1:1 `WorktreesSection`) ─────────── */

    /// Lists git worktrees and branches off the UI thread so clicking Settings › Worktrees
    /// switches instantly without spawning synchronous `git` subprocesses on the click frame.
    /// Topic: non-blocking ui
    pub fn refresh_worktrees_settings_action(&mut self) {
        if self.wp_pages.wt_project_path.is_empty() {
            self.wp_pages.wt_project_path = self.current_project_cwd();
        }
        let cwd = self.wp_pages.wt_project_path.clone();
        self.wp_pages.wt_error = None;
        if cwd.trim().is_empty() || !Path::new(&cwd).is_dir() {
            self.wp_pages.wt_trees.clear();
            self.wp_pages.wt_branches.clear();
            self.wp_pages.wt_loaded = true;
            return;
        }
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let trees = watchman_engine::list_git_worktrees(&cwd);
                let branches = watchman_engine::list_git_branches_for_worktree(&cwd);
                handle.update_if(move |s, _| {
                    if watchman_engine::same_project_ref(&s.wp_pages.wt_project_path, &cwd) {
                        s.wp_pages.wt_trees = trees;
                        s.wp_pages.wt_branches = branches;
                        s.wp_pages.wt_loaded = true;
                        return true;
                    }
                    false
                });
            });
            return;
        }
        self.wp_pages.wt_trees = watchman_engine::list_git_worktrees(&cwd);
        self.wp_pages.wt_branches = watchman_engine::list_git_branches_for_worktree(&cwd);
        self.wp_pages.wt_loaded = true;
    }

    pub fn select_worktrees_project_action(&mut self, path: String) {
        self.wp_pages.wt_project_path = path;
        self.wp_pages.wt_project_dd_open = false;
        self.wp_pages.wt_delete_target = None;
        self.refresh_worktrees_settings_action();
    }

    pub fn toggle_clean_finished_worktrees_action(&mut self, enabled: bool) {
        self.wp_pages.wt_clean_finished = enabled;
        let _ = watchman_engine::save_clean_finished_worktrees(enabled);
    }

    pub fn create_worktree_modal_submit_action(&mut self) {
        let cwd = self.wp_pages.wt_project_path.clone();
        let branch = self.wp_pages.wt_create_branch_in.text.trim().to_string();
        if cwd.is_empty() {
            self.wp_pages.wt_create_error = Some("Select a project first.".into());
            return;
        }
        if branch.is_empty() {
            self.wp_pages.wt_create_error = Some("Enter a branch name.".into());
            return;
        }
        let base = if self.wp_pages.wt_create_base.trim().is_empty() {
            "HEAD".to_string()
        } else {
            self.wp_pages.wt_create_base.clone()
        };
        match watchman_engine::create_git_worktree(
            &cwd,
            &branch,
            &base,
            self.wp_pages.wt_create_existing,
        ) {
            Ok(wt) => {
                if self.wp_pages.wt_create_run_setup {
                    let _ = watchman_engine::copy_worktree_includes(
                        Path::new(&cwd),
                        Path::new(&wt.path),
                    );
                }
                self.wp_pages.wt_create_open = false;
                self.wp_pages.wt_create_branch_in.text.clear();
                self.wp_pages.wt_create_error = None;
                self.push_notice(
                    NoticeKind::Success,
                    "Worktree created",
                    Some(format!("{} ({})", wt.branch, wt.path)),
                    Some("worktrees"),
                );
                self.refresh_worktrees_settings_action();
            }
            Err(e) => self.wp_pages.wt_create_error = Some(e),
        }
    }

    pub fn confirm_delete_worktree_action(&mut self) {
        let Some(tree) = self.wp_pages.wt_delete_target.clone() else {
            return;
        };
        let cwd = self.wp_pages.wt_project_path.clone();
        let del_sessions = self.wp_pages.wt_delete_sessions;
        match watchman_engine::remove_git_worktree(&cwd, &tree.path, true) {
            Ok(()) => {
                if del_sessions {
                    let ids: Vec<String> = self
                        .deep
                        .indexed_sessions
                        .iter()
                        .filter(|e| e.project_path.eq_ignore_ascii_case(&tree.path))
                        .map(|e| e.id.clone())
                        .collect();
                    for id in ids {
                        let _ = watchman_engine::delete_local_session(&id);
                    }
                    self.deep
                        .indexed_sessions
                        .retain(|e| !e.project_path.eq_ignore_ascii_case(&tree.path));
                }
                self.wp_pages.wt_delete_target = None;
                self.wp_pages.wt_delete_error = None;
                self.push_notice(
                    NoticeKind::Info,
                    "Worktree deleted",
                    Some(tree.branch),
                    Some("worktrees"),
                );
                self.refresh_worktrees_settings_action();
            }
            Err(e) => self.wp_pages.wt_delete_error = Some(e),
        }
    }
}

#[cfg(test)]
mod archive_clear_tests {
    use super::*;

    #[test]
    fn deleted_archived_project_never_returns_on_refresh() {
        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        st.wp_pages.archived_projects.clear();
        st.proj.prefs.projects.clear();
        let path = "D:\\Systum\\pool-game".to_string();
        st.proj.appearance_mut(&path).archived = true;
        st.wp_pages.archived_projects.push(ArchivedProjectRecord {
            path: path.clone(),
            label: "pool-game".into(),
            archived_at: 1,
        });

        st.delete_archived_project_action(path.clone());
        assert!(st.wp_pages.archived_projects.is_empty());
        assert!(!st.is_project_archived(&path));

        // Re-running refresh must NOT resurrect the deleted project.
        st.refresh_archive_settings_action();
        assert!(st.wp_pages.archived_projects.is_empty());
    }

    #[test]
    fn clear_all_archived_projects_and_sessions_wipes_clean() {
        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        st.wp_pages.archived_projects.clear();
        st.proj.prefs.projects.clear();
        st.deep.indexed_sessions.clear();
        st.ws.archived_session_ids.clear();
        st.proj.appearance_mut("D:\\Tmp\\a").archived = true;
        st.proj.appearance_mut("D:\\Tmp\\b").archived = true;
        st.wp_pages.archived_projects.push(ArchivedProjectRecord {
            path: "D:\\Tmp\\a".into(),
            label: "a".into(),
            archived_at: 1,
        });

        st.clear_all_archived_projects_action();
        assert!(st.wp_pages.archived_projects.is_empty());
        assert!(st.proj.prefs.projects.values().all(|a| !a.archived));

        st.new_session();
        let sid = st.sessions[0].id.clone();
        st.ws.archived_session_ids.insert(sid.clone());
        st.deep.indexed_sessions.push(watchman_engine::SessionIndexEntry {
            id: sid.clone(),
            title: "Old chat".into(),
            project_path: "D:\\Tmp\\a".into(),
            agent: "codex".into(),
            orch_run_id: None,
            linked_work_item: None,
            archived: true,
            pinned: false,
            updated_at_ms: 1,
        });
        st.clear_all_archived_sessions_action();
        assert!(st.deep.indexed_sessions.is_empty());
        assert!(!st.ws.archived_session_ids.contains(&sid));
        assert!(st.sessions.iter().all(|s| s.id != sid));
    }

    #[test]
    fn remove_session_x_removes_without_archiving() {
        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        st.new_session();
        let sid = st.sessions[0].id.clone();
        st.ws.pinned_session_ids.insert(sid.clone());
        st.ws.confirm_remove_session = Some(sid.clone());

        st.confirm_remove_session(sid.clone());
        assert!(st.ws.confirm_remove_session.is_none());
        assert!(st.sessions.iter().all(|s| s.id != sid));
        assert!(!st.ws.archived_session_ids.contains(&sid));
        assert!(!st.ws.pinned_session_ids.contains(&sid));
    }

    /// Verifies worktrees refresh handles missing/non-existent project directory without blocking.
    /// Topic: tests
    #[test]
    fn refresh_worktrees_settings_handles_missing_dir_cleanly() {
        let mut st = WatchmanState::default();
        st.wp_pages.wt_project_path = r"D:\Projects\__nonexistent_dir_xyz__".into();
        st.refresh_worktrees_settings_action();
        assert!(st.wp_pages.wt_loaded);
        assert!(st.wp_pages.wt_trees.is_empty());
    }
}
