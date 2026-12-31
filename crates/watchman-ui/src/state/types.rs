//! Core enums, settings metadata, session/chat records, and Providers page form state.

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{InstallStep, ProvidersSnapshot};

/// Short badge label and detailed explanation for why a provider or model cannot be selected.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelDisabledReason {
    pub badge: &'static str,
    pub detail: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Page {
    #[default]
    Workspace,
    Chat,
    Inbox,
    Memory,
    Notes,
    Automations,
    Network,
    Design,
    Agents,
    Company,
}

impl Page {
    pub fn title(self) -> &'static str {
        match self {
            Page::Workspace => "Session",
            Page::Chat => "Chat",
            Page::Inbox => "Inbox",
            Page::Memory => "Memory",
            Page::Notes => "Notes",
            Page::Automations => "Automations",
            Page::Network => "Network",
            Page::Design => "Design",
            Page::Agents => "Agents",
            Page::Company => "Company",
        }
    }
}

/// Exact 3 rail groups from `D:\Projects\watchman\src\features\settings\model\settings.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettingsGroup {
    App,
    Agents,
    Workspace,
}

impl SettingsGroup {
    pub const ALL: [SettingsGroup; 3] = [
        SettingsGroup::App,
        SettingsGroup::Agents,
        SettingsGroup::Workspace,
    ];

    pub fn label(self) -> &'static str {
        match self {
            SettingsGroup::App => "App",
            SettingsGroup::Agents => "Agents",
            SettingsGroup::Workspace => "Workspace",
        }
    }
}

/// Exact 29 settings sections from `D:\Projects\watchman\src\features\settings\model\settings.ts`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SettingsSection {
    #[default]
    General,
    Profile,
    Dna,
    Appearance,
    Keybindings,
    Phones,
    Permissions,
    Agents,
    Chat,
    Design,
    Research,
    Voice,
    Gestures,
    LocalModels,
    Providers,
    Skills,
    Plugins,
    Guards,
    Rules,
    Account,
    Services,
    ProjectSites,
    ProjectSecrets,
    Connectors,
    Companies,
    Team,
    Inbox,
    Archive,
    Worktrees,
}

pub struct SettingsMeta {
    pub id: SettingsSection,
    pub group: SettingsGroup,
    pub label: &'static str,
    pub description: &'static str,
}

pub const SETTINGS_SECTIONS: [SettingsMeta; 29] = [
    SettingsMeta { id: SettingsSection::General, group: SettingsGroup::App, label: "General", description: "The build you are running, how Watchman reaches you, and the panels it shows." },
    SettingsMeta { id: SettingsSection::Profile, group: SettingsGroup::App, label: "Profile", description: "Your personal profile, local Privacy Shield (what AI actually sees), Personal Vault, and non-custodial Web3 wallets." },
    SettingsMeta { id: SettingsSection::Dna, group: SettingsGroup::App, label: "DNA", description: "What Watchman knows about you and about each of your agents, field by field, with where each one came from and when." },
    SettingsMeta { id: SettingsSection::Appearance, group: SettingsGroup::App, label: "Appearance", description: "Theme, tint, translucency, workspace layout, and conversation backgrounds." },
    SettingsMeta { id: SettingsSection::Keybindings, group: SettingsGroup::App, label: "Keybindings", description: "Every shortcut the workspace handles, from the app menu and the key handler." },
    SettingsMeta { id: SettingsSection::Phones, group: SettingsGroup::App, label: "Phones & devices", description: "Open Watchman from a phone on the same network, and choose which phones and devices may connect." },
    SettingsMeta { id: SettingsSection::Permissions, group: SettingsGroup::App, label: "Permissions", description: "What this computer makes you allow before Watchman can use the microphone, work other apps, or see the screen." },
    SettingsMeta { id: SettingsSection::Agents, group: SettingsGroup::Agents, label: "Agents", description: "How agents work for you: the heartbeat that keeps them going, sub-agent limits, roadmap continuation, and the Orchestrator." },
    SettingsMeta { id: SettingsSection::Chat, group: SettingsGroup::Agents, label: "Chat", description: "How transcripts read, what the composer does with a follow-up, how files save, and how diffs open." },
    SettingsMeta { id: SettingsSection::Design, group: SettingsGroup::Agents, label: "Design", description: "Separate Studio model lists and defaults for Image, Video, 3D, Audio, and the Design prompt director." },
    SettingsMeta { id: SettingsSection::Research, group: SettingsGroup::Agents, label: "Research", description: "What Chat's Research mode plans with, which recent community sources it searches, and how far back." },
    SettingsMeta { id: SettingsSection::Voice, group: SettingsGroup::Agents, label: "Voice", description: "The speech model the Incord engine uses for the chat box's microphone, and how dictation behaves." },
    SettingsMeta { id: SettingsSection::Gestures, group: SettingsGroup::Agents, label: "Gestures", description: "Hand gestures, spatial Air Menu, dwell timing, and companion voice commands." },
    SettingsMeta { id: SettingsSection::LocalModels, group: SettingsGroup::Agents, label: "Local models", description: "The models that run on this computer: what each is for, which version is installed, and the speech model choice." },
    SettingsMeta { id: SettingsSection::Providers, group: SettingsGroup::Agents, label: "Providers", description: "Provider accounts, agent CLIs Watchman can drive, multi-key API pools with serial fallback, and the default model." },
    SettingsMeta { id: SettingsSection::Skills, group: SettingsGroup::Agents, label: "Skills", description: "Discover and manage file skills from project, personal, and harness folders." },
    SettingsMeta { id: SettingsSection::Plugins, group: SettingsGroup::Agents, label: "Plugins", description: "Install, update and remove Claude Code plugins from Anthropic's official marketplace." },
    SettingsMeta { id: SettingsSection::Guards, group: SettingsGroup::Agents, label: "Guards", description: "Checks every risky action an agent attempts before it runs: strict, or allowed without asking." },
    SettingsMeta { id: SettingsSection::Rules, group: SettingsGroup::Agents, label: "Rules", description: "The working rules Incord delivers to every agent, and when each one is sent." },
    SettingsMeta { id: SettingsSection::Account, group: SettingsGroup::Workspace, label: "Account", description: "Cloud sync to your Incord account, the MCP connector other apps use, the memory engine, and the embedding model." },
    SettingsMeta { id: SettingsSection::Services, group: SettingsGroup::Workspace, label: "Services", description: "Everything Watchman works with on this machine: the Incord services, software, and AI providers." },
    SettingsMeta { id: SettingsSection::ProjectSites, group: SettingsGroup::Workspace, label: "Project sites", description: "Run a project's website from Watchman, open it by a link named after the project, and open it on your phone over Wi-Fi." },
    SettingsMeta { id: SettingsSection::ProjectSecrets, group: SettingsGroup::Workspace, label: "Secrets", description: "Each project's passwords, API keys and tokens, kept in your system's credential store." },
    SettingsMeta { id: SettingsSection::Connectors, group: SettingsGroup::Workspace, label: "Connectors", description: "Sign in once to a database, mailbox, GitHub, X or LinkedIn. Companies use connectors to fill their memory; agents to reach the account." },
    SettingsMeta { id: SettingsSection::Companies, group: SettingsGroup::Workspace, label: "Companies", description: "Create companies and their departments, each with its own memory, and choose the connectors that fill it." },
    SettingsMeta { id: SettingsSection::Team, group: SettingsGroup::Workspace, label: "Team", description: "Create and join teams, manage members, keys and folder sync, and this device's owner key." },
    SettingsMeta { id: SettingsSection::Inbox, group: SettingsGroup::Workspace, label: "Inbox", description: "Manage Inbox services and notification preferences for each project." },
    SettingsMeta { id: SettingsSection::Archive, group: SettingsGroup::Workspace, label: "Archive", description: "Projects and conversations you have archived." },
    SettingsMeta { id: SettingsSection::Worktrees, group: SettingsGroup::Workspace, label: "Worktrees", description: "Manage additional worktrees for each project." },
];

impl SettingsSection {
    pub fn meta(self) -> &'static SettingsMeta {
        SETTINGS_SECTIONS
            .iter()
            .find(|m| m.id == self)
            .unwrap_or(&SETTINGS_SECTIONS[0])
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DotGridMode {
    Off,
    #[default]
    Still,
    Moving,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CollapsedRailMode {
    #[default]
    Compact,
    Hidden,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FileTabMode {
    #[default]
    Replace,
    NewTab,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ProvidersTab {
    #[default]
    Accounts,
    Clis,
    Keys,
    Hooks,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccountEditTarget {
    pub provider: String,
    pub account_id: Option<String>,
    pub auth: String,
}

pub struct ProvidersPageState {
    pub tab: ProvidersTab,
    pub snapshot: ProvidersSnapshot,
    pub loaded: bool,
    pub loading: bool,
    pub refreshing_models: bool,
    pub busy: Option<String>,
    // Tab 1: Accounts
    pub editing_account: Option<AccountEditTarget>,
    pub account_label_input: TextEdit,
    pub account_api_key_input: TextEdit,
    // Tab 2: CLIs
    pub cli_scope: String,
    pub scope_dd_open: bool,
    pub open_cli_model_dd: Option<String>,
    pub open_cli_effort_dd: Option<String>,
    pub open_cli_binary_pop: Option<String>,
    pub editing_cli_binary: bool,
    pub cli_binary_input: TextEdit,
    // Tab 3: Keys — Global API Key Pool
    pub pool_provider: String,
    pub pool_provider_dd_open: bool,
    pub pool_tier: String,
    pub pool_scope: String,
    pub pool_scope_dd_open: bool,
    pub pool_key_input: TextEdit,
    pub pool_label_input: TextEdit,
    pub pool_rpm_input: TextEdit,
    pub pool_rpd_input: TextEdit,
    pub pool_key_scope_filter: String,
    pub catalog_filter: String,
    pub catalog_modality: String,
    pub free_only_models: bool,
    // Tab 3: Keys — Advanced Legacy CLI Keychain & Custom Endpoints
    pub advanced_keys_open: bool,
    pub editing_legacy_key: Option<(String, String)>,
    pub legacy_key_input: TextEdit,
    pub fallback_dd_open: bool,
    pub custom_svc_group: TextEdit,
    pub custom_svc_name: TextEdit,
    pub custom_svc_url: TextEdit,
    pub custom_svc_model: TextEdit,
    pub custom_svc_key_env: TextEdit,
    pub custom_svc_format: String,
    pub custom_svc_format_dd_open: bool,
    // Tab 4: Hooks
    pub confirm_turn_off_hook: Option<(String, String)>,
    pub confirm_claude_delivery: Option<String>,
    pub last_switch_row: Option<String>,
    pub last_switch_steps: Vec<InstallStep>,
}

impl Default for ProvidersPageState {
    fn default() -> Self {
        Self {
            tab: ProvidersTab::Accounts,
            snapshot: ProvidersSnapshot::default(),
            loaded: false,
            loading: false,
            refreshing_models: false,
            busy: None,
            editing_account: None,
            account_label_input: TextEdit::default(),
            account_api_key_input: TextEdit::default(),
            cli_scope: "global".into(),
            scope_dd_open: false,
            open_cli_model_dd: None,
            open_cli_effort_dd: None,
            open_cli_binary_pop: None,
            editing_cli_binary: false,
            cli_binary_input: TextEdit::default(),
            pool_provider: "gemini".into(),
            pool_provider_dd_open: false,
            pool_tier: "free".into(),
            pool_scope: "all".into(),
            pool_scope_dd_open: false,
            pool_key_input: TextEdit::default(),
            pool_label_input: TextEdit::default(),
            pool_rpm_input: TextEdit::default(),
            pool_rpd_input: TextEdit::default(),
            pool_key_scope_filter: "every".into(),
            catalog_filter: "all".into(),
            catalog_modality: "all".into(),
            free_only_models: false,
            advanced_keys_open: false,
            editing_legacy_key: None,
            legacy_key_input: TextEdit::default(),
            fallback_dd_open: false,
            custom_svc_group: TextEdit::default(),
            custom_svc_name: TextEdit::default(),
            custom_svc_url: TextEdit::default(),
            custom_svc_model: TextEdit::default(),
            custom_svc_key_env: TextEdit::default(),
            custom_svc_format: "openai".into(),
            custom_svc_format_dd_open: false,
            confirm_turn_off_hook: None,
            confirm_claude_delivery: None,
            last_switch_row: None,
            last_switch_steps: Vec::new(),
        }
    }
}

impl ProvidersPageState {
    pub fn close_dropdowns(&mut self) {
        self.scope_dd_open = false;
        self.open_cli_model_dd = None;
        self.open_cli_effort_dd = None;
        self.open_cli_binary_pop = None;
        self.editing_cli_binary = false;
        self.pool_provider_dd_open = false;
        self.pool_scope_dd_open = false;
        self.fallback_dd_open = false;
        self.custom_svc_format_dd_open = false;
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum WorkspaceTab {
    #[default]
    Sessions,
    Explorer,
    Changes,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum InboxScope {
    #[default]
    All,
    Github,
    Linear,
    Jira,
    Gitlab,
    AzureDevOps,
    Email,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum InboxFolder {
    #[default]
    Incoming,
    Drafts,
    Sent,
}

/// Which Session composer/header popover is currently open (mutually exclusive).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionPopover {
    Upload,
    Project,
    Branch,
    Cache,
    Context,
    Plus,
    Model,
    Proxy,
    VoiceOptions,
    Effort,
    FooterUsage,
    FooterFeedback,
    FooterResources,
}

/// Exact Watchman `ComposerPlusMenu.tsx` ("Add to message") modes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MessageMode {
    Plan,
    Operator,
    Orchestrator,
    Draft,
    Research,
    Whiteboard,
}

impl MessageMode {
    pub const ALL: [MessageMode; 6] = [
        MessageMode::Plan,
        MessageMode::Operator,
        MessageMode::Orchestrator,
        MessageMode::Draft,
        MessageMode::Research,
        MessageMode::Whiteboard,
    ];

    pub fn label(self) -> &'static str {
        match self {
            MessageMode::Plan => "Plan mode",
            MessageMode::Operator => "Operator",
            MessageMode::Orchestrator => "Orchestrator",
            MessageMode::Draft => "Draft",
            MessageMode::Research => "Research",
            MessageMode::Whiteboard => "Whiteboard",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            MessageMode::Plan => "Plan",
            MessageMode::Operator => "Operator",
            MessageMode::Orchestrator => "Orchestrator",
            MessageMode::Draft => "Draft",
            MessageMode::Research => "Research",
            MessageMode::Whiteboard => "Whiteboard",
        }
    }

    pub fn subtitle(self) -> &'static str {
        match self {
            MessageMode::Plan => "Design step-by-step before touching code",
            MessageMode::Operator => "Control Watchman tabs, models, and tools",
            MessageMode::Orchestrator => "Delegate tasks across parallel sub-agents",
            MessageMode::Draft => "Refine reply or spec without executing tools",
            MessageMode::Research => "Search live web & community sources via Inmem",
            MessageMode::Whiteboard => "Sketch architecture & Mermaid diagrams",
        }
    }
}

/// Exact Watchman `AccessPicker.tsx` / `proxy.ts` unified 0..=3 authority levels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ProxyLevel {
    #[default]
    AskMe = 0,
    Supervised = 1,
    AutoEdits = 2,
    FullAccess = 3,
}

impl ProxyLevel {
    pub const ALL: [ProxyLevel; 4] = [
        ProxyLevel::AskMe,
        ProxyLevel::Supervised,
        ProxyLevel::AutoEdits,
        ProxyLevel::FullAccess,
    ];

    /// Converts a persisted 0..=3 authority value to [`ProxyLevel`], failing closed to `AskMe`
    /// on any out-of-range/corrupted value instead of escalating to `FullAccess`.
    /// Topic: session state
    pub fn from_u8(v: u8) -> Self {
        match v {
            0 => ProxyLevel::AskMe,
            1 => ProxyLevel::Supervised,
            2 => ProxyLevel::AutoEdits,
            3 => ProxyLevel::FullAccess,
            _ => ProxyLevel::AskMe,
        }
    }

    pub fn as_u8(self) -> u8 {
        self as u8
    }

    pub fn short_label(self) -> &'static str {
        match self {
            ProxyLevel::AskMe => "Ask me",
            ProxyLevel::Supervised => "Proxy 1",
            ProxyLevel::AutoEdits => "Proxy 2",
            ProxyLevel::FullAccess => "Proxy 3",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            ProxyLevel::AskMe => "Ask me (Proxy Off)",
            ProxyLevel::Supervised => "Proxy 1 · Supervised",
            ProxyLevel::AutoEdits => "Proxy 2 · Auto-accept edits",
            ProxyLevel::FullAccess => "Proxy 3 · Full access",
        }
    }

    pub fn subtitle(self) -> &'static str {
        match self {
            ProxyLevel::AskMe => "Every edit and shell command asks you directly",
            ProxyLevel::Supervised => "Proxy answers routine questions; risky actions ask",
            ProxyLevel::AutoEdits => "File edits auto-accepted; destructive shell asks",
            ProxyLevel::FullAccess => "Full autonomous execution with guard monitoring",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ReasoningEffort {
    Low,
    #[default]
    Medium,
    High,
    XHigh,
    Max,
}

impl ReasoningEffort {
    pub const ALL: [ReasoningEffort; 5] = [
        ReasoningEffort::Low,
        ReasoningEffort::Medium,
        ReasoningEffort::High,
        ReasoningEffort::XHigh,
        ReasoningEffort::Max,
    ];

    pub fn as_key(self) -> &'static str {
        match self {
            ReasoningEffort::Low => "low",
            ReasoningEffort::Medium => "medium",
            ReasoningEffort::High => "high",
            ReasoningEffort::XHigh => "xhigh",
            ReasoningEffort::Max => "max",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            ReasoningEffort::Low => "Low",
            ReasoningEffort::Medium => "Medium",
            ReasoningEffort::High => "High",
            ReasoningEffort::XHigh => "XHigh",
            ReasoningEffort::Max => "Max",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            ReasoningEffort::Low => "Low",
            ReasoningEffort::Medium => "Med",
            ReasoningEffort::High => "High",
            ReasoningEffort::XHigh => "XHigh",
            ReasoningEffort::Max => "Max",
        }
    }
}

/// Active sub-view inside the bottom `UsageFooter` AI usage popover (`UsageProviderChip.tsx`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FooterUsageView {
    #[default]
    Usage,
    Accounts,
    AddAccount,
}

/// Topic: api provider models
/// One routed API model entry shown under the Incode tab inside `ModelPicker`, carrying
/// free-tier availability and rate-limit metadata so free models are clearly badged.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IncodeApiModelEntry {
    pub route: String,
    pub company_name: String,
    pub model_value: String,
    pub model_label: String,
    pub free_available: bool,
    pub free_rpm: Option<u64>,
    pub free_rpd: Option<u64>,
    pub available_now: bool,
    pub has_key: bool,
    pub pricing_note: Option<String>,
}

/// Exact Watchman `VoiceButton.tsx` hands-free options popover state.
#[derive(Clone, Debug)]
pub struct VoiceConfig {
    pub dictating: bool,
    pub hands_free: bool,
    pub auto_send: bool,
    pub pause_ms: u32,
    pub spoken_send: bool,
    pub haru_filter: bool,
    pub live_narration: bool,
    pub noise_suppression: bool,
}

impl Default for VoiceConfig {
    fn default() -> Self {
        Self {
            dictating: false,
            hands_free: false,
            auto_send: true,
            pause_ms: 2500,
            spoken_send: true,
            haru_filter: true,
            live_narration: true,
            noise_suppression: true,
        }
    }
}

/// Exact Watchman `ActivityPhaseKind` from `AgentTranscript.tsx`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActivityKind {
    Research,
    Edit,
    Run,
    Agent,
    Other,
}

#[derive(Clone, Debug)]
pub struct ActivityStep {
    pub id: u64,
    pub kind: ActivityKind,
    pub verb: String,
    pub target: String,
    pub stat: Option<String>,
    pub detail_markdown: Option<String>,
    pub expanded: bool,
    pub succeeded: bool,
}

#[derive(Clone, Debug)]
pub struct ActivityPhase {
    pub id: u64,
    pub kind: ActivityKind,
    pub title: String,
    pub open: bool,
    pub active: bool,
    pub steps: Vec<ActivityStep>,
}

#[derive(Clone, Debug)]
pub struct SubagentRun {
    pub id: String,
    pub name: String,
    pub type_name: String,
    pub model: String,
    pub brief: String,
    pub active: bool,
    pub failed: bool,
    pub open: bool,
    pub steps: Vec<ActivityStep>,
    pub report: Option<String>,
}

/// One visual image/file attachment attached to the Session composer or a sent turn
/// (e.g., picked element cropped PNG, page screenshot, or iOS/Android responsive pack).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComposerAttachment {
    pub id: String,
    pub label: String,
    pub path: String,
}

/// One prompt-and-reply turn recorded inside a coding session transcript.
/// Topic: session state
#[derive(Clone, Debug, Default)]
pub struct SessionTurn {
    pub id: u64,
    pub agent: String,
    pub model: String,
    pub user_prompt: String,
    pub attachments: Vec<ComposerAttachment>,
    pub work_summary: String,
    pub work_open: bool,
    pub phases: Vec<ActivityPhase>,
    pub subagents: Vec<SubagentRun>,
    pub assistant_markdown: String,
    pub pending: bool,
    pub timestamp: String,
    pub duration: String,
    pub metrics_tooltip: String,
    pub copied: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionDraftItem {
    pub id: String,
    pub text: String,
    pub created_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionPlanPreview {
    pub id: String,
    pub title: String,
    pub markdown: String,
    pub approved: bool,
}

/// Orchestration proposal card state awaiting owner approval, retry, or discard.
/// Topic: session state
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SessionOrchProposal {
    pub proposal_id: String,
    pub status: String,
    pub title: String,
    pub summary: String,
    pub explanation: Option<String>,
    pub tasks: Vec<watchman_engine::OrchProposedTask>,
    pub max_workers: usize,
    pub worker_limit: usize,
    pub error: Option<String>,
    pub docs_only: bool,
    pub rating_changes: Vec<String>,
    pub approving: bool,
    /// Original owner request (used by `Try again` and `Research more`, `orchestrationProposalActions.ts`).
    pub request: String,
    /// Lead harness + model display name shown in the `OrchestrationPreview.tsx` header subtitle.
    pub author_harness: String,
    pub author_name: String,
    /// Task IDs currently expanded in `OrchestrationPreview.tsx`.
    pub expanded_task_ids: Vec<String>,
    /// Whether all tasks beyond the first 3 are expanded (`Show N more tasks`).
    pub show_all_tasks: bool,
}

/// Active orchestration run state attached to a session (workers, status, pause/resume, tasks).
/// Topic: session state
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SessionOrchRun {
    pub run_id: String,
    pub run_token: String,
    pub status: String,
    pub max_workers: usize,
    pub checkout: String,
    pub error: Option<String>,
    pub last_pause_reason: Option<String>,
    pub awaiting_lead_prompt: Option<String>,
    pub awaiting_lead_key: Option<String>,
    pub lead_envelope: Option<String>,
    pub budget_hold: bool,
    pub tasks: Vec<watchman_engine::OrchTaskSnapshot>,
    pub rev: u64,
    pub stop_requested: bool,
}

/// Full reactive state for one Watchman coding session including turns, context, cache, and workers.
/// Topic: session state
#[derive(Clone, Debug, Default)]
pub struct SessionRecord {
    pub id: String,
    pub title: String,
    pub agent: String,
    pub model: String,
    pub project_path: String,
    pub branch: String,
    pub updated: String,
    pub busy: bool,
    pub status_done: bool,
    pub active_activity: String,
    pub provider_session_id: Option<String>,
    /// Which harness was last handed `<incord_memory>` (`MemoryPriming`: prime on start/switch/compact).
    pub memory_primed_agent: Option<String>,
    pub memory_project: Option<String>,
    pub memory_topics: Vec<String>,
    /// Linked Incord engine session IDs (`SessionMemoryLink.sessions`, oldest first) so
    /// reopening or restarting a sidebar session loads its Incord memory packet directly.
    pub memory_session_ids: Vec<String>,
    pub capture_seq: u64,
    pub context_pct: u8,
    pub context_tokens: u64,
    pub cache_last_used_ms: i64,
    pub cache_spell_acted: bool,
    pub cache_warm: bool,
    /// Prompt-cache prefix stability tracker (`watchman_engine::evaluate_prefix_stability`).
    pub prefix_stability: watchman_engine::PrefixStabilityState,
    /// Most recent prefix-stability evaluation (`Cold` / `Stable` / `Busted`).
    pub last_prefix_status: Option<watchman_engine::CachePrefixStatus>,
    pub review_open: bool,
    /// Only files actually edited by THIS session (exact `SessionReview.tsx` checkpoint semantics —
    /// never the whole repository's unrelated `git status` dirty files).
    pub edited_files: Vec<String>,
    pub subagents: Vec<SubagentRun>,
    pub turns: Vec<SessionTurn>,
    /// Operator mode persists across turns once enabled in a thread (`submitSessionPromptTails.ts`).
    pub operator_enabled: bool,
    /// Unsent drafts saved via Draft mode without starting an agent.
    pub saved_drafts: Vec<SessionDraftItem>,
    /// Reviewable Plan preview produced in Plan mode (with Approve & Build action).
    pub pending_plan: Option<SessionPlanPreview>,
    /// Active engine Orchestration proposal card awaiting owner Go / edit / discard.
    pub orch_proposal: Option<SessionOrchProposal>,
    /// Active live Orchestration run (workers, Pause / Resume / Wake / Stop).
    pub orch_run: Option<SessionOrchRun>,
    /// Generation counter incremented on Stop/Cancel so stale background replies are dropped.
    pub turn_gen: u64,
    /// True when started via the rail's "New project" sparkle button (no project folder bound yet;
    /// NEVER inherits another open project's `cwd`!).
    pub is_new_project: bool,
}

/// State for the 1:1 `NewProjectDialog.tsx` modal ("Start a new project?").
#[derive(Clone, Debug)]
pub struct NewProjectDialogState {
    pub session_id: String,
    pub session_title: String,
    pub name_input: rune::TextEdit,
    pub place: String,
    pub summary: String,
    pub place_problem: Option<String>,
    pub busy: bool,
}

/// Active tab inside the Add Project modal (open an existing local folder or clone from GitHub).
/// Topic: add project dialog
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AddProjectMode {
    Local,
    GitHub,
}

/// State for the Add Project modal opened from the `+` button in the Projects rail.
/// Topic: add project dialog
#[derive(Clone, Debug)]
pub struct AddProjectDialogState {
    pub mode: AddProjectMode,
    pub assign_to_group: Option<String>,
    pub repo_url_input: rune::TextEdit,
    pub folder_name_input: rune::TextEdit,
    pub place: String,
    pub error: Option<String>,
    pub busy: bool,
}

#[derive(Clone, Debug)]
pub struct ChatMessage {
    pub id: u64,
    pub from_user: bool,
    pub author: String,
    pub timestamp: String,
    pub created_at_unix: i64,
    pub markdown: String,
    pub attachments: Vec<ComposerAttachment>,
    pub ai_trace: Option<String>,
    pub visual_cards: Vec<watchman_engine::ActivityCardRecord>,
}

#[derive(Clone, Debug)]
pub struct ChatThread {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub workspace_id: String,
    pub day_key: String,
    pub is_daily: bool,
    pub updated_at_unix: i64,
    pub messages: Vec<ChatMessage>,
}

pub const PET_CHOICES: [&str; 4] = ["Off", "Cat", "Fox", "Bot"];
pub const SCALE_CHOICES: [u32; 6] = [85, 90, 95, 100, 110, 125];

#[cfg(test)]
mod tests {
    use super::IncodeApiModelEntry;

    /// Topic: tests
    /// Verifies `IncodeApiModelEntry` preserves free-tier rate limits and key readiness metadata.
    #[test]
    fn incode_api_model_entry_holds_free_tier_metadata() {
        let entry = IncodeApiModelEntry {
            route: "zai".into(),
            company_name: "Z.ai".into(),
            model_value: "incode:zai::glm-5.3-flash".into(),
            model_label: "GLM 5.3 Flash".into(),
            free_available: true,
            free_rpm: Some(10),
            free_rpd: Some(500),
            available_now: true,
            has_key: true,
            pricing_note: Some("Free Flash tier + Paid API".into()),
        };
        assert!(entry.free_available && entry.available_now && entry.has_key);
        assert_eq!(entry.free_rpm, Some(10));
        assert_eq!(entry.free_rpd, Some(500));
    }
}
