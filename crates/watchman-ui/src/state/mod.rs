//! Central reactive application state for Watchman-RUST.
//! Cleanly organized into modular subfiles (`types`, `availability`, `session`, `providers`).

#![forbid(unsafe_code)]

pub mod account;
pub mod add_project;
pub mod agent_sections;
pub mod agents_company;
pub mod agents_settings;
pub mod appearance;
pub mod arcade;
pub mod automations;
pub mod automations_split;
pub mod availability;
pub mod boot;
pub mod browser_host;
// Persistent UMA Chat day-tab history, calendar bucketing, and non-destructive tab open/close.
pub mod chat_days;
pub mod chat_dna;
pub mod chat_prompt;
pub mod composer_voice;
pub mod connectors;
pub mod dna;
pub mod dna_outreach;
pub mod general;
pub mod haru_voice_guard;
pub mod host;
pub mod inbox_ext;
pub mod live;
pub mod memory_notes;
pub mod network;
// Full Watchman Operator desktop dispatcher used by Uma and `watchman-cli app`.
pub mod notices;
pub mod operator_actions;
// Live Orchestrator Lead messaging (zero-queue stdin injection & Lead-only redirect).
pub mod orch_live;
pub mod orch_recovery;
pub mod profile;
pub mod project_board;
pub mod projects;
pub mod providers;
pub mod session;
pub mod session_channels;
pub mod session_fallback;
pub mod session_hooks;
pub mod session_orch;
pub mod session_orch_loops;
// Acyclic leaf helpers for handoff dividers and stale provider conversation recovery.
pub mod session_recovery;
pub mod settings_deep;
pub mod shell_phase7;
// Modular Social Growth Copilot reactive state (niche research, ready drafts, scheduling).
pub mod social_growth;
pub mod studio_browser;
pub mod sys_settings;
pub mod task_board;
pub mod terminal;
pub mod types;
pub mod uma_chat;
pub mod voice_help;
pub mod voice_teach;
pub mod workplace_pages;
pub mod workplace_settings;
pub mod workspace_sidebar;
pub mod workspace_tab_groups;
pub mod workspace_tabs;

pub use account::{AccountPageState, AccountTab};
pub use agent_sections::{
    AgentSectionsState, AgentSettingsTab, ChatSettingsTab, DesignSettingsTab, GuardsSettingsTab,
    LocalModelsTab, PluginsSettingsTab, ResearchSettingsTab, RulesSettingsTab, SkillsSettingsTab,
    VoiceSettingsTab,
};
pub use agents_company::{
    AgentStudioCategory, AgentStudioPane, AgentsCompanyState, AgentsTab, CompanyStudioPane,
    CompanyTab,
};
pub use agents_settings::{AgentsFullTab, AgentsSettingsFullState};
pub use appearance::{AppearancePageState, AppearanceTab, CHAT_BG_EFFECTS};
pub use arcade::{ArcadeState, RunnerGameState};
pub use automations::{AuditorViewTab, AutomationsPageState, BuiltinSelection};
pub use boot::{BootPhase, BootSplashState};
pub use browser_host::{
    BrowserHostState, BrowserPaneTab, BrowserTabMode, ResultDetailTab, ResultsViewTab,
};
pub use composer_voice::{ComposerVoiceRuntime, VoiceScope};
pub use connectors::{ConnectorTestPopup, ConnectorsPageState, ConnectorsTab};
pub use dna::{DnaAgentSubTab, DnaContactCatTab, DnaPageState, DnaTopTab, DnaUserSubTab};
pub use general::{GeneralPageState, GeneralTab, NotifyVoiceSource};
pub use host::HttpHostState;
pub use inbox_ext::{InboxExtState, NotificationLogItem};
pub use live::{
    JellyDeform, LiveBubble, LiveConnectionState, LiveStageChatEntry, LiveTile, LiveTileKind,
    LiveTileRect, ScreenPickerTab, UmaBlobVisualState, WatchmanLiveState, compute_live_grid_layout,
};
pub use memory_notes::{
    MemoryNotesState, MemoryTab, NotePlaceTab, NoteViewTab, NotesFilter, ToolRecordsSubTab,
    TopicsKindFilter,
};
pub use network::{NetworkMapMode, NetworkState};
pub use notices::NoticesState;
pub use voice_help::VoiceHelpState;
pub use voice_teach::{RUSTPOTTER_TARGET_SAMPLES, RustpotterTrainerTab, VoiceTeachUiState};
pub use profile::{ProfilePageState, ProfileTab};
pub use projects::ProjectRailState;
pub use settings_deep::SettingsDeepState;
pub use shell_phase7::{LiveOverlayTab, ShellPhase7State};
pub use studio_browser::{
    BrowserTabEntry, ChatAssistantMode, DesignCategory, DesignModality, DesignMode, DesignPopover,
    DesignSubType, StudioBrowserState, WhiteboardKind,
};
pub use sys_settings::{KeybindingsTab, PermissionsTab, PhonesTab, SysSettingsState};
pub use task_board::{TaskBoardTab, TaskBoardUiState};
pub use terminal::{
    DockTermTabDrag, TerminalContextMenu, TerminalDockSide, TerminalDockState, TerminalTabEntry,
};
pub use types::*;
pub use uma_chat::{
    ChatSidePane, ChatWorkspaceGroup, ComputerUseRunCard, CuRunStatus, PendingCuConfirm,
    UmaChannelFilter, UmaChatState, UmaChatTarget, UmaDrawer, UmaPopover, UmaStreamFilter,
    classify_card_channel, is_briefing_card,
};
pub use workplace_pages::{
    ArchiveSettingsTab, CompaniesSettingsTab, InboxSettingsTab, TeamSettingsTab,
    WorkplacePagesState, WorktreesSettingsTab,
};
pub use workplace_settings::{
    ProjectSitesTab, SecretProjectOption, SecretsTab, ServicesTab, SiteCardDraft,
    WorkplaceSettingsState, env_display_label,
};
pub use workspace_sidebar::{SessionFilter, WorkspaceSidebarState, WorkspaceViewer};
pub use workspace_tab_groups::{
    TAB_GROUP_PALETTE, WorkspaceTabGroup, WorkspaceTabGroupMenu, tab_group_default_color_idx,
    tab_group_rgb,
};
pub use workspace_tabs::{
    EditorFileTab, FileTabDrag, RoadmapProgressSummary, TabCloseScope, TitleTabDrag,
    WorkspaceTabContextMenu, WorkspaceTabEntry, WorkspaceTabsState,
};

use rune::{AppHandle, ColorScheme, TextEdit, Tx, WindowBackdrop};
use watchman_engine::{EngineSnapshot, FooterUsageSnapshot, ProjectItem, SystemResources};
use watchman_kit::{NoticeItem, NoticeKind};
use watchman_theme::AppearanceParams;

/// Root reactive UI state for Watchman desktop including isolated per-project and per-session state.
/// Topic: app state
pub struct WatchmanState {
    pub app_handle: Option<AppHandle<WatchmanState>>,
    // Exact Watchman Appearance state (`SettingsAppearancePage.tsx`)
    pub appearance: ColorScheme,
    pub accent: usize,
    pub theme_hue: f32,
    pub theme_saturation: f32,
    pub theme_dark_lightness: f32,
    pub sidebar_opacity: f32,
    pub blur_radius: f32,
    pub body_glass: bool,
    pub backdrop: WindowBackdrop,
    pub background_dots: DotGridMode,
    pub pet: usize,
    pub collapsed_rail_mode: CollapsedRailMode,
    pub ui_scale_idx: usize,
    pub show_excluded_files: bool,
    // Exact Watchman General state (`SettingsGeneralPage.tsx`)
    pub sounds_enabled: bool,
    pub notifications_enabled: bool,
    pub notify_voice: bool,
    pub notes_enabled: bool,
    pub live_agents_enabled: bool,
    pub file_tab_mode: FileTabMode,
    pub tab_animations_enabled: bool,
    pub quick_composer_enabled: bool,
    pub autostart_enabled: bool,
    pub close_to_tray: bool,
    pub minimize_to_bar: bool,
    // Privacy & shell state
    pub mask_emails: bool,
    pub settings_open: bool,
    pub settings_section: SettingsSection,
    pub settings_search: TextEdit,
    pub page: Page,
    pub history: Vec<Page>,
    pub history_idx: usize,
    pub rail_open: bool,
    pub menu_folded: bool,
    pub workspace_tab: WorkspaceTab,
    pub active_project: usize,
    pub terminal_dock_open: bool,
    pub tasks_drawer_open: bool,
    pub search_open: bool,
    pub search_query: TextEdit,
    pub feedback_input: TextEdit,
    pub feedback_kind: String,
    pub feedback_email: TextEdit,
    pub feedback_with_system: bool,
    pub feedback_sending: bool,
    pub feedback_sent: bool,
    pub feedback_error: Option<String>,
    // Real Session View state (`SessionPane.tsx` + `Composer.tsx` + pickers)
    pub sessions: Vec<SessionRecord>,
    pub active_session: usize,
    pub session_input: TextEdit,
    // Tracks which session owns `session_input` and isolates drafts & reasoning effort per session
    // so typing or picking a model in one project window never leaks into another window.
    pub session_input_owner_id: String,
    pub session_draft_inputs: std::collections::HashMap<String, String>,
    pub session_efforts: std::collections::HashMap<String, ReasoningEffort>,
    pub suppress_owner_observe_once: bool,
    pub session_attachments: Vec<ComposerAttachment>,
    pub preview_image: Option<ComposerAttachment>,
    pub active_popover: Option<SessionPopover>,
    pub active_modes: Vec<MessageMode>,
    pub orchestration_stage: Option<watchman_engine::OrchStageJob>,
    pub orch_host_id: String,
    pub selected_agent: String,
    pub selected_model: String,
    pub model_provider_tab: String,
    pub model_api_company_filter: Option<String>,
    // Sliding page offset for the API provider icon strip in the Station model selector.
    pub model_api_company_offset: usize,
    pub model_search: TextEdit,
    pub favorite_models: Vec<String>,
    pub reasoning_effort: ReasoningEffort,
    pub fast_mode: bool,
    pub cache_expiry_setting: watchman_engine::CacheExpirySetting,
    pub last_cache_sweep_secs: f64,
    pub proxy_level: ProxyLevel,
    pub voice: VoiceConfig,
    pub composer_voice: ComposerVoiceRuntime,
    pub footer_usage_view: FooterUsageView,
    pub footer_add_account_name: TextEdit,
    pub footer_add_account_auth: String,
    pub footer_add_account_key: TextEdit,
    // Chat state (real threads only)
    pub chat_threads: Vec<ChatThread>,
    pub active_chat: usize,
    pub chat_input: TextEdit,
    // Unified NoticeStack (errors, offline alerts, approvals, confirmations)
    pub notices: Vec<NoticeItem>,
    pub next_id: u64,
    // Inbox state
    pub inbox_scope: InboxScope,
    pub inbox_folder: InboxFolder,
    pub selected_email: usize,
    pub selected_lead: usize,
    // Live local Incord engines + live footer telemetry + real Providers state
    pub engine: EngineSnapshot,
    pub engine_polling: bool,
    pub offline_notified: bool,
    pub resources: Option<SystemResources>,
    pub footer_usage: FooterUsageSnapshot,
    pub usage_polling: bool,
    pub providers: Box<ProvidersPageState>,
    pub account: Box<AccountPageState>,
    pub agent_sec: Box<AgentSectionsState>,
    pub agents_full: Box<AgentsSettingsFullState>,
    pub ac: Box<AgentsCompanyState>,
    pub app_ui: Box<AppearancePageState>,
    pub auto: Box<AutomationsPageState>,
    pub deep: Box<SettingsDeepState>,
    pub dna: Box<DnaPageState>,
    pub general: Box<GeneralPageState>,
    pub host: Box<HttpHostState>,
    pub inbox_ext: Box<InboxExtState>,
    pub mem: Box<MemoryNotesState>,
    pub net: Box<NetworkState>,
    pub phase7: Box<ShellPhase7State>,
    pub profile: Box<ProfilePageState>,
    pub project_board: Box<project_board::ProjectBoardState>,
    pub studio: Box<StudioBrowserState>,
    pub sys: Box<SysSettingsState>,
    pub ws: Box<WorkspaceSidebarState>,
    pub ws_tabs: Box<WorkspaceTabsState>,
    pub proj: Box<ProjectRailState>,
    pub term: Box<TerminalDockState>,
    pub browser: Box<BrowserHostState>,
    pub conn: Box<ConnectorsPageState>,
    pub uma: Box<UmaChatState>,
    pub notices_ui: Box<NoticesState>,
    pub voice_help: Box<VoiceHelpState>,
    pub voice_teach: Box<VoiceTeachUiState>,
    pub workplace: Box<WorkplaceSettingsState>,
    pub wp_pages: Box<WorkplacePagesState>,
    pub task_board: Box<TaskBoardUiState>,
    pub live: Box<WatchmanLiveState>,
    pub arcade: Box<ArcadeState>,
    pub runner_game: RunnerGameState,
    pub boot: BootSplashState,
    pub session_channels: session_channels::SessionChannelsState,
    pub thinking_anim_secs: f64,
}

impl Default for WatchmanState {
    /// Initializes default Watchman UI state and loads persisted general and appearance preferences.
    /// Topic: app state
    fn default() -> Self {
        let mut st = Self {
            app_handle: None,
            appearance: ColorScheme::Dark,
            accent: 0,
            theme_hue: 250.0,
            theme_saturation: 8.0,
            theme_dark_lightness: 8.0,
            sidebar_opacity: 0.78,
            blur_radius: 18.0,
            body_glass: true,
            backdrop: WindowBackdrop::Acrylic,
            background_dots: DotGridMode::Still,
            pet: 0,
            collapsed_rail_mode: CollapsedRailMode::Compact,
            ui_scale_idx: 3,
            show_excluded_files: false,
            sounds_enabled: true,
            notifications_enabled: true,
            notify_voice: false,
            notes_enabled: true,
            live_agents_enabled: true,
            file_tab_mode: FileTabMode::Replace,
            tab_animations_enabled: true,
            quick_composer_enabled: true,
            autostart_enabled: false,
            close_to_tray: true,
            minimize_to_bar: true,
            mask_emails: true,
            settings_open: false,
            settings_section: SettingsSection::General,
            settings_search: TextEdit::default(),
            page: Page::Workspace,
            history: vec![Page::Workspace],
            history_idx: 0,
            rail_open: true,
            menu_folded: false,
            workspace_tab: WorkspaceTab::Sessions,
            active_project: 0,
            terminal_dock_open: false,
            tasks_drawer_open: false,
            search_open: false,
            search_query: TextEdit::default(),
            feedback_input: TextEdit::default(),
            feedback_kind: "bug".into(),
            feedback_email: TextEdit::new(watchman_engine::load_feedback_email()),
            feedback_with_system: true,
            feedback_sending: false,
            feedback_sent: false,
            feedback_error: None,
            sessions: Vec::new(),
            active_session: 0,
            session_input: TextEdit::default(),
            // Start with empty per-session composer ownership, drafts, and effort overrides.
            session_input_owner_id: String::new(),
            session_draft_inputs: std::collections::HashMap::new(),
            session_efforts: std::collections::HashMap::new(),
            suppress_owner_observe_once: false,
            session_attachments: Vec::new(),
            preview_image: None,
            active_popover: None,
            // Default Session mode is Orchestrator (exact `useComposerDraftAndModes.ts` behavior)
            active_modes: vec![MessageMode::Orchestrator],
            orchestration_stage: None,
            orch_host_id: format!("desktop-watchman-rust-{}", std::process::id()),
            selected_agent: String::new(),
            selected_model: String::new(),
            model_provider_tab: "all".into(),
            model_api_company_filter: None,
            model_api_company_offset: 0,
            model_search: TextEdit::default(),
            favorite_models: Vec::new(),
            reasoning_effort: ReasoningEffort::Medium,
            cache_expiry_setting: watchman_engine::CacheExpirySetting::Handoff,
            last_cache_sweep_secs: 0.0,
            fast_mode: false,
            proxy_level: ProxyLevel::AskMe,
            voice: VoiceConfig::default(),
            composer_voice: ComposerVoiceRuntime::default(),
            footer_usage_view: FooterUsageView::Usage,
            footer_add_account_name: TextEdit::default(),
            footer_add_account_auth: "subscription".into(),
            footer_add_account_key: TextEdit::default(),
            chat_threads: Vec::new(),
            active_chat: 0,
            chat_input: TextEdit::default(),
            notices: Vec::new(),
            next_id: 1,
            inbox_scope: InboxScope::All,
            inbox_folder: InboxFolder::Incoming,
            selected_email: 0,
            selected_lead: 0,
            engine: EngineSnapshot::default(),
            engine_polling: false,
            offline_notified: false,
            resources: None,
            footer_usage: FooterUsageSnapshot::default(),
            usage_polling: false,
            providers: Box::default(),
            account: Box::default(),
            agent_sec: Box::default(),
            agents_full: Box::default(),
            ac: Box::default(),
            app_ui: Box::default(),
            auto: Box::default(),
            deep: Box::default(),
            dna: Box::default(),
            general: Box::default(),
            host: Box::default(),
            inbox_ext: Box::default(),
            mem: Box::default(),
            net: Box::default(),
            phase7: Box::default(),
            profile: Box::default(),
            project_board: Box::default(),
            studio: Box::default(),
            sys: Box::default(),
            ws: Box::default(),
            ws_tabs: Box::default(),
            proj: Box::default(),
            term: Box::default(),
            browser: Box::default(),
            conn: Box::default(),
            uma: Box::default(),
            notices_ui: Box::default(),
            voice_help: Box::default(),
            voice_teach: Box::default(),
            workplace: Box::default(),
            wp_pages: Box::default(),
            task_board: Box::default(),
            live: Box::default(),
            arcade: Box::default(),
            runner_game: RunnerGameState::default(),
            boot: BootSplashState::default(),
            session_channels: session_channels::SessionChannelsState::default(),
            thinking_anim_secs: 0.0,
        };
        st.load_persisted_general_prefs();
        st.load_persisted_appearance_prefs();
        st
    }
}

impl WatchmanState {
    pub fn appearance_params(&self, dark: bool, backdrop: WindowBackdrop, scale: f32) -> AppearanceParams {
        let proj_app = self
            .current_project()
            .and_then(|p| self.proj.appearance_for(&p.path));
        AppearanceParams {
            dark,
            accent_index: proj_app
                .and_then(|a| a.theme_accent_index)
                .unwrap_or(self.accent),
            hue: proj_app.and_then(|a| a.theme_hue).unwrap_or(self.theme_hue),
            saturation: proj_app
                .and_then(|a| a.theme_saturation)
                .unwrap_or(self.theme_saturation),
            dark_lightness: self.theme_dark_lightness,
            sidebar_opacity: self.sidebar_opacity,
            blur_radius: self.blur_radius,
            body_glass: self.body_glass,
            backdrop,
            scale,
        }
    }

    pub fn push_notice(
        &mut self,
        kind: NoticeKind,
        title: impl Into<String>,
        detail: Option<String>,
        source: Option<&str>,
    ) {
        let title_str: String = title.into();
        let detail_log = detail.clone().unwrap_or_default();
        let src_log = source.unwrap_or("watchman").to_string();
        watchman_engine::app_log_line(
            "ui.notice",
            &format!("kind={kind:?} src={src_log} title={title_str} detail={detail_log}"),
        );
        let dedup_key = format!("{kind:?}:{src_log}:{title_str}");

        if let Some(existing) = self.notices.iter_mut().find(|n| n.key == dedup_key) {
            existing.count = existing.count.saturating_add(1);
            if let Some(d) = detail {
                existing.detail = Some(d);
            }
            return;
        }

        let id = self.next_id;
        self.next_id += 1;
        let mut item = NoticeItem::new(id, kind, title_str.clone()).with_key(dedup_key.clone());
        if let Some(d) = detail {
            item = item.with_detail(d);
        }
        if let Some(src) = source {
            item = item.with_source(src);
        }
        self.notices.push(item);
        if self.notices.len() > 8 {
            self.notices.remove(0);
        }
        if matches!(kind, NoticeKind::Error | NoticeKind::Approval | NoticeKind::Offline) {
            let body = if detail_log.is_empty() {
                title_str.clone()
            } else {
                detail_log.chars().take(120).collect()
            };
            self.dispatch_app_notification(&format!("notice:{dedup_key}"), &title_str, &body, true);
        }
        self.inbox_ext.notification_history.insert(
            0,
            NotificationLogItem {
                id,
                title: title_str,
                detail: detail_log,
                source: src_log,
                unread: true,
            },
        );
        if self.inbox_ext.notification_history.len() > 50 {
            self.inbox_ext.notification_history.truncate(50);
        }
    }

    pub fn dismiss_notice(&mut self, id: u64) {
        self.notices.retain(|n| n.id != id);
        self.notices_ui.bar_set_aside_notices.remove(&id);
    }

    pub fn toggle_notice_detail(&mut self, id: u64) {
        if let Some(n) = self.notices.iter_mut().find(|n| n.id == id) {
            n.detail_open = !n.detail_open;
        }
    }

    pub fn toggle_popover(&mut self, pop: SessionPopover) {
        if self.active_popover == Some(pop) {
            self.close_popovers();
        } else {
            self.ws.reminder_menu_open = false;
            self.project_board.filter_dd_open = false;
            self.project_board.status_pop_open = false;
            self.project_board.tag_pop_open = false;
            self.active_popover = Some(pop);
            if pop == SessionPopover::FooterUsage {
                self.footer_usage_view = FooterUsageView::Usage;
                if !self.providers.loading && (self.app_handle.is_some() || !self.providers.loaded) {
                    self.refresh_providers(false);
                }
            }
            if pop == SessionPopover::Model {
                if !self.selected_agent.is_empty() {
                    let norm = Self::normalize_provider_id(&self.selected_agent);
                    if self.engine.agents.iter().any(|a| a.name == self.selected_agent) {
                        self.model_provider_tab = self.selected_agent.clone();
                    } else if self.engine.agents.iter().any(|a| Self::normalize_provider_id(&a.name) == norm) {
                        self.model_provider_tab = norm;
                    }
                }
                if self.engine.agents.is_empty() {
                    self.refresh_engines();
                }
                if !self.providers.loading && (self.app_handle.is_some() || !self.providers.loaded) {
                    self.refresh_providers(false);
                }
            }
        }
    }

    pub fn close_popovers(&mut self) {
        self.active_popover = None;
        self.ws.reminder_menu_open = false;
        self.project_board.filter_dd_open = false;
        self.project_board.status_pop_open = false;
        self.project_board.tag_pop_open = false;
        self.footer_usage_view = FooterUsageView::Usage;
        if self.feedback_sent {
            self.feedback_sent = false;
            self.feedback_error = None;
        }
    }

    /// Sends the footer feedback form via real `POST {gateway}/v1/contact`
    /// (`features/feedback/model/feedback.ts` + `cloud_session.rs::cloud_contact` 1:1).
    pub fn submit_feedback_action(&mut self) {
        if self.feedback_sending {
            return;
        }
        let text = self.feedback_input.text.trim().to_string();
        let email = self.feedback_email.text.trim().to_string();
        if text.is_empty() {
            self.feedback_error = Some("Describe what happened before sending.".into());
            return;
        }
        if !watchman_engine::looks_like_email(&email) {
            self.feedback_error = Some("Enter a valid email address so the team can reply.".into());
            return;
        }
        let gateway = self.account.snapshot.server.gateway.clone();
        let kind = self.feedback_kind.clone();
        let with_sys = self.feedback_with_system;
        self.feedback_sending = true;
        self.feedback_error = None;

        let Some(handle) = self.app_handle.clone() else {
            watchman_engine::save_feedback_email(&email);
            self.feedback_sending = false;
            self.feedback_sent = true;
            self.feedback_input = TextEdit::default();
            return;
        };
        let _ = rune::task::spawn("watchman-send-feedback", move || {
            let res = watchman_engine::send_cloud_feedback(&gateway, &kind, &text, &email, with_sys);
            handle.update_if(move |s, _| {
                s.feedback_sending = false;
                match res {
                    Ok(()) => {
                        s.feedback_input = TextEdit::default();
                        s.feedback_error = None;
                        s.feedback_sent = true;
                        s.push_notice(
                            NoticeKind::Success,
                            "Feedback sent to the Incord team",
                            Some(format!("A copy is on its way to {email}.")),
                            Some("feedback"),
                        );
                    }
                    Err(err) => {
                        s.feedback_error = Some(err.clone());
                        s.push_notice(
                            NoticeKind::Error,
                            "Couldn't send the report",
                            Some(err),
                            Some("feedback"),
                        );
                    }
                }
                true
            });
        });
    }

    /// True when Session Orchestrator mode is active (default on startup).
    pub fn is_orchestration_active(&self) -> bool {
        self.active_modes.contains(&MessageMode::Orchestrator)
    }

    /// Exact 1:1 `ComposerPlusMenu.tsx` mode & orchestration stage toggling:
    /// - When Orchestrator is ON (default): Plan/Draft/Research pick an Orchestration stage
    ///   (`Planning` / `Drafting` / `Research`) for one message; clicking Orchestrator clears
    ///   the stage (or turns Orchestrator OFF if already on Full); Operator exits Orchestrator
    ///   into Operator mode; Whiteboard toggles independently.
    /// - When Orchestrator is OFF: Plan/Operator/Draft are mutually exclusive standalone modes;
    ///   Research & Whiteboard combine cleanly; clicking Orchestrator re-enables Orchestrator.
    pub fn toggle_mode(&mut self, mode: MessageMode) {
        use watchman_engine::OrchStageJob;
        let orch_on = self.is_orchestration_active();
        match mode {
            MessageMode::Whiteboard => {
                if let Some(pos) = self.active_modes.iter().position(|m| *m == MessageMode::Whiteboard) {
                    self.active_modes.remove(pos);
                } else {
                    self.active_modes.push(MessageMode::Whiteboard);
                }
            }
            MessageMode::Orchestrator => {
                if orch_on {
                    if self.orchestration_stage.is_some() {
                        self.orchestration_stage = None;
                    } else {
                        self.active_modes.retain(|m| *m != MessageMode::Orchestrator);
                    }
                } else {
                    self.orchestration_stage = None;
                    self.active_modes.retain(|m| {
                        !matches!(
                            m,
                            MessageMode::Plan
                                | MessageMode::Operator
                                | MessageMode::Draft
                                | MessageMode::Research
                        )
                    });
                    self.active_modes.push(MessageMode::Orchestrator);
                    let ag = self.selected_agent.clone();
                    self.apply_orch_planner_default_for_agent(&ag);
                }
            }
            MessageMode::Plan if orch_on => {
                self.orchestration_stage = if self.orchestration_stage == Some(OrchStageJob::Planning) {
                    None
                } else {
                    Some(OrchStageJob::Planning)
                };
            }
            MessageMode::Draft if orch_on => {
                self.orchestration_stage = if self.orchestration_stage == Some(OrchStageJob::Drafting) {
                    None
                } else {
                    Some(OrchStageJob::Drafting)
                };
            }
            MessageMode::Research if orch_on => {
                self.orchestration_stage = if self.orchestration_stage == Some(OrchStageJob::Research) {
                    None
                } else {
                    Some(OrchStageJob::Research)
                };
            }
            MessageMode::Operator => {
                let was_on = self.active_modes.contains(&MessageMode::Operator);
                self.orchestration_stage = None;
                self.active_modes.retain(|m| {
                    !matches!(
                        m,
                        MessageMode::Orchestrator
                            | MessageMode::Plan
                            | MessageMode::Operator
                            | MessageMode::Draft
                    )
                });
                if !was_on {
                    self.active_modes.push(MessageMode::Operator);
                }
            }
            MessageMode::Plan | MessageMode::Draft => {
                let was_on = self.active_modes.contains(&mode);
                self.active_modes.retain(|m| {
                    !matches!(m, MessageMode::Plan | MessageMode::Operator | MessageMode::Draft)
                });
                if !was_on {
                    self.active_modes.push(mode);
                }
            }
            MessageMode::Research => {
                if let Some(pos) = self.active_modes.iter().position(|m| *m == MessageMode::Research) {
                    self.active_modes.remove(pos);
                } else {
                    self.active_modes.retain(|m| *m != MessageMode::Draft);
                    self.active_modes.push(MessageMode::Research);
                }
            }
        }
        // Persist this project's active composer modes so switching projects or pages preserves them.
        self.save_active_project_settings();
    }

    pub fn has_mode(&self, mode: MessageMode) -> bool {
        use watchman_engine::OrchStageJob;
        if self.active_modes.contains(&mode) {
            return true;
        }
        if self.is_orchestration_active() {
            match (mode, self.orchestration_stage) {
                (MessageMode::Plan, Some(OrchStageJob::Planning))
                | (MessageMode::Draft, Some(OrchStageJob::Drafting))
                | (MessageMode::Research, Some(OrchStageJob::Research)) => return true,
                _ => {}
            }
        }
        false
    }

    pub fn toggle_favorite_model(&mut self, key: String) {
        if let Some(pos) = self.favorite_models.iter().position(|m| m == &key) {
            self.favorite_models.remove(pos);
        } else {
            self.favorite_models.push(key);
        }
    }

    pub fn active_model_label(&self) -> String {
        if !self.selected_model.is_empty() {
            if let Some(m) = self
                .models_for_agent(&self.selected_agent)
                .into_iter()
                .find(|m| m.value == self.selected_model)
            {
                return m.label;
            }
            for prov in &self.engine.agents {
                if prov.name == self.selected_agent
                    && let Some(m) = prov.models.iter().find(|m| m.value == self.selected_model)
                {
                    return m.label.clone();
                }
            }
            if Self::normalize_provider_id(&self.selected_agent) == "incode"
                && let Some(entry) = self
                    .incode_api_models()
                    .into_iter()
                    .find(|e| e.model_value == self.selected_model)
            {
                return entry.model_label;
            }
            if let Some((_, tail)) = self.selected_model.split_once("::") {
                return tail.to_string();
            }
            return self.selected_model.clone();
        }
        if !self.selected_agent.is_empty() {
            return watchman_engine::harness_title(&Self::normalize_provider_id(&self.selected_agent))
                .to_string();
        }
        if let Some(prov) = self.engine.agents.iter().find(|a| a.installed) {
            if let Some(m) = prov.models.first() {
                return m.label.clone();
            }
            return prov.label.clone();
        }
        "Select model".into()
    }

    /// Extracts `<route>` from `incode:<route>::<model>` or `api:<route>::<model>`.
    pub fn api_route_of(model: &str) -> Option<String> {
        let stripped = model
            .trim()
            .trim_start_matches("incode:")
            .trim_start_matches("api:");
        let (route, _) = stripped.split_once("::")?;
        let clean = route.trim().to_ascii_lowercase();
        if clean.is_empty() { None } else { Some(clean) }
    }

    /// Icon for the currently active model (uses API company icon for `incode:<route>::<model>`).
    pub fn active_model_icon(&self) -> &'static rune::Icon {
        if let Some(route) = Self::api_route_of(&self.selected_model) {
            return watchman_icons::resolve_provider(&route);
        }
        if !self.selected_agent.is_empty() {
            return watchman_icons::resolve_provider(&self.selected_agent);
        }
        &watchman_icons::INCORD_MARK
    }

    // Canonical provider id normalization (`agy` -> `antigravity`).

    pub fn restore_appearance_defaults(&mut self, tx: &mut Tx) {
        self.appearance = ColorScheme::Dark;
        self.accent = 0;
        self.theme_hue = 250.0;
        self.theme_saturation = 8.0;
        self.theme_dark_lightness = 8.0;
        self.sidebar_opacity = 0.78;
        self.blur_radius = 18.0;
        self.body_glass = true;
        self.backdrop = WindowBackdrop::Acrylic;
        self.background_dots = DotGridMode::Still;
        self.pet = 0;
        self.collapsed_rail_mode = CollapsedRailMode::Compact;
        self.ui_scale_idx = 3;
        self.show_excluded_files = false;
        tx.set_color_scheme(ColorScheme::Dark);
        tx.set_window_backdrop(WindowBackdrop::Acrylic);
    }

    pub fn open_settings(&mut self, section: SettingsSection) {
        self.settings_open = true;
        self.active_popover = None;
        self.ws.reminder_menu_open = false;
        self.project_board.filter_dd_open = false;
        self.project_board.status_pop_open = false;
        self.project_board.tag_pop_open = false;
        self.ws_tabs.tab_context_menu = None;
        self.ws_tabs.group_menu = None;
        self.select_settings_section(section);
        self.sync_voice_surface();
    }

    pub fn close_settings(&mut self) {
        self.settings_open = false;
        self.sync_voice_surface();
    }

    /// Navigates between top-level Watchman pages while preserving per-project workspace state.
    /// Topic: app navigation
    pub fn navigate(&mut self, next: Page) {
        self.settings_open = false;
        self.active_popover = None;
        self.ws.reminder_menu_open = false;
        self.project_board.filter_dd_open = false;
        self.project_board.status_pop_open = false;
        self.project_board.tag_pop_open = false;
        self.ws_tabs.tab_context_menu = None;
        self.ws_tabs.group_menu = None;
        if matches!(next, Page::Agents | Page::Automations | Page::Company) {
            self.ensure_http_host_loaded();
            if next == Page::Automations {
                self.refresh_automations();
            } else if matches!(next, Page::Agents | Page::Company) {
                self.refresh_agents_company();
            }
        } else if next == Page::Chat {
            self.ensure_today_uma_chat();
            self.refresh_uma_chat();
        } else if next == Page::Network {
            self.refresh_network_teams_and_roster();
        } else if next == Page::Inbox {
            self.refresh_inbox_live();
        } else if next == Page::Memory {
            self.refresh_memory_dashboard();
        } else if next == Page::Notes && self.host.notes.is_empty() {
            if let Some(handle) = self.app_handle.clone() {
                std::thread::spawn(move || {
                    let loaded = watchman_engine::load_notes();
                    handle.update_if(move |s, _| {
                        if s.host.notes.is_empty() {
                            s.host.notes = loaded;
                            return true;
                        }
                        false
                    });
                });
            } else {
                self.host.notes = watchman_engine::load_notes();
            }
        }
        if self.page == next {
            if next == Page::Workspace {
                // Re-sync the active project's saved settings and draft when re-entering Workspace.
                self.sync_active_session_context();
            }
            self.sync_voice_surface();
            return;
        }
        self.page = next;
        if next == Page::Workspace {
            self.sync_active_session_context();
        }
        self.history.truncate(self.history_idx + 1);
        self.history.push(next);
        self.history_idx = self.history.len() - 1;
        self.sync_voice_surface();
    }

    pub fn can_go_back(&self) -> bool {
        self.history_idx > 0
    }

    pub fn can_go_forward(&self) -> bool {
        self.history_idx + 1 < self.history.len()
    }

    pub fn go_back(&mut self) {
        if self.settings_open {
            self.settings_open = false;
            self.sync_voice_surface();
            return;
        }
        if self.can_go_back() {
            self.history_idx -= 1;
            self.page = self.history[self.history_idx];
            self.sync_voice_surface();
        }
    }

    pub fn go_forward(&mut self) {
        if self.can_go_forward() {
            self.history_idx += 1;
            self.page = self.history[self.history_idx];
            self.sync_voice_surface();
        }
    }

    pub fn toggle_theme(&mut self, tx: &mut Tx) {
        let next = match self.appearance {
            ColorScheme::Dark | ColorScheme::System => ColorScheme::Light,
            ColorScheme::Light => ColorScheme::Dark,
        };
        self.set_appearance(next, tx);
        self.persist_appearance_prefs();
    }

    pub fn set_appearance(&mut self, scheme: ColorScheme, tx: &mut Tx) {
        self.appearance = scheme;
        tx.set_color_scheme(scheme);
        if let Some(handle) = &self.app_handle {
            handle.set_color_scheme(scheme);
        }
    }

    pub fn set_body_glass(&mut self, on: bool, tx: &mut Tx) {
        self.body_glass = on;
        let bd = if on {
            WindowBackdrop::Acrylic
        } else {
            WindowBackdrop::None
        };
        self.backdrop = bd;
        tx.set_window_backdrop(bd);
    }


    pub fn current_project(&self) -> Option<&ProjectItem> {
        if let Some(p) = self.engine.projects.get(self.active_project)
            && !self.is_project_archived(&p.path)
        {
            return Some(p);
        }
        self.engine
            .projects
            .iter()
            .find(|p| !self.is_project_archived(&p.path))
    }

    pub fn current_session(&self) -> Option<&SessionRecord> {
        self.sessions
            .get(self.active_session)
            .or_else(|| self.sessions.first())
    }

    pub fn unread_inbox_count(&self) -> usize {
        self.engine.emails.iter().filter(|e| e.unread).count()
    }

    pub fn maybe_mask(&self, value: &str) -> String {
        watchman_kit::mask_email(value, self.mask_emails)
    }

    /// Global Privacy Mask toggle (`footer-mask`, Settings top-bar `set-mask`, Settings › Privacy &
    /// Providers toggles). Always resets per-section temporary reveal overrides (`profile.reveal_profile`,
    /// `dna.reveal_all`) whenever global masking flips — 1:1 with `PrivateText.tsx`.
    pub fn toggle_privacy_mask(&mut self) {
        self.mask_emails = !self.mask_emails;
        self.profile.reveal_profile = false;
        self.dna.reveal_all = false;
    }

    /// Closes all open settings dropdowns before switching active settings tabs.
    /// Topic: settings navigation
    fn close_all_settings_dropdowns(&mut self) {
        self.providers.close_dropdowns();
        self.general.source_dd_open = false;
        self.general.voice_dd_open = false;
        self.profile.close_dropdowns();
        self.dna.close_dropdowns();
        self.app_ui.ui_scale_dd_open = false;
        self.workplace.close_dropdowns();
        self.wp_pages.wt_project_dd_open = false;
        self.wp_pages.wt_create_base_dd_open = false;
    }

    /// Hydrates General settings (autostart probe + voice list).
    /// Topic: settings navigation
    fn refresh_general_settings_section(&mut self) {
        if let Some(handle) = self.app_handle.clone() {
            std::thread::spawn(move || {
                let enabled = watchman_engine::is_autostart_enabled();
                handle.update_if(move |s, _| {
                    s.autostart_enabled = enabled;
                    s.host.autostart_on = enabled;
                    true
                });
            });
        }
        if !self.general.voices_loaded && !self.general.voices_loading {
            self.refresh_general_voices();
        }
    }

    /// Hydrates personal/account/app settings sections (`Appearance`..`LocalModels`).
    /// Topic: settings navigation
    fn refresh_core_settings_section(&mut self, sec: SettingsSection) {
        match sec {
            SettingsSection::Appearance => self.ensure_pet_sprites_loaded(),
            SettingsSection::General => self.refresh_general_settings_section(),
            SettingsSection::Profile if !self.profile.loading => self.refresh_profile_all(),
            SettingsSection::Dna if !self.dna.loading => self.refresh_dna_all(),
            SettingsSection::Providers if !self.providers.loading => self.refresh_providers(false),
            SettingsSection::Account if !self.account.loading => self.refresh_account(),
            SettingsSection::Keybindings => self.refresh_keybindings_tab(),
            SettingsSection::Phones => self.refresh_phones_all(),
            SettingsSection::Permissions => self.refresh_permissions_live(),
            SettingsSection::Chat => self.refresh_chat_settings(),
            SettingsSection::Design => self.refresh_design_settings(),
            SettingsSection::Voice => self.refresh_voice_settings(),
            SettingsSection::LocalModels => self.refresh_local_models_settings(),
            _ => {}
        }
    }

    /// Hydrates agent, extension, and project/workplace settings sections.
    /// Topic: settings navigation
    fn refresh_workspace_settings_section(&mut self, sec: SettingsSection) {
        match sec {
            SettingsSection::Agents => {
                self.refresh_agents_full();
                if self.providers.snapshot.api_pool.is_none() && !self.providers.loading {
                    self.refresh_providers(false);
                }
            }
            SettingsSection::Research => {
                self.refresh_research_settings();
                if self.providers.snapshot.api_pool.is_none() && !self.providers.loading {
                    self.refresh_providers(false);
                }
            }
            SettingsSection::Skills => self.refresh_skills_settings(),
            SettingsSection::Plugins => self.refresh_plugins_settings(),
            SettingsSection::Guards => self.refresh_guards_settings(),
            SettingsSection::Rules => self.refresh_rules_settings(),
            SettingsSection::Services => self.refresh_services_page(),
            SettingsSection::Connectors => self.refresh_connectors_page(),
            SettingsSection::ProjectSites => self.refresh_project_sites_page(),
            SettingsSection::ProjectSecrets => self.refresh_project_secrets_page(),
            SettingsSection::Team => self.refresh_team_settings_action(),
            SettingsSection::Inbox => self.refresh_inbox_settings_action(),
            SettingsSection::Archive => self.refresh_archive_settings_action(),
            SettingsSection::Worktrees => self.refresh_worktrees_settings_action(),
            _ => {}
        }
    }

    /// Switches the active Settings section and triggers its section-specific hydration.
    /// Topic: settings navigation
    pub fn select_settings_section(&mut self, sec: SettingsSection) {
        self.settings_section = sec;
        // Split dropdown reset and core/workspace hydration into focused helpers to keep complexity low.
        self.close_all_settings_dropdowns();
        self.refresh_core_settings_section(sec);
        self.refresh_workspace_settings_section(sec);
    }
}

#[cfg(test)]
mod state_mod_tests {
    use super::WatchmanState;

    /// Verifies `chat_days` module integration and default chat day tab hydration on `WatchmanState`.
    /// Topic: tests
    #[test]
    fn state_mod_hydrates_today_chat_tab_via_chat_days() {
        let mut st = WatchmanState::default();
        st.hydrate_saved_chat_threads();
        assert!(!st.uma.open_chat_tabs.is_empty());
        assert!(!st.chat_threads.is_empty());
    }
}
