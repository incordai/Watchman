//! Unified UMA Personal Assistant Chat state & live HTTP actions:
//! - Single chronological stream (zero mode tabs!) with docked quick filters right at the composer
//! - Daily auto-rollover chat (`YYYY-MM-DD`) + custom Chat Workspaces + rename/delete
//! - Chat-isolated Model Picker (never hijacks Workspace Session active CLI)
//! - Live `inagent :9186`, `inmem :9180`, and `incu :9189` actions (briefings, drafts, undo,
//!   proactive alerts, guard & persona controls, research radar, inline Computer Use + safety gate)

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, atomic::AtomicBool};

use rune::TextEdit;
use watchman_engine::{
    ActivityCardRecord, ComputerUseSafetyVerdict, ComputerUseStepResult, ConnectedAppStatus,
    EarnedAutonomyItem, GreetingSlot, LiveSystemContextInfo, PersonalAssistantSettings,
    ResearchTemplateInfo, SocialGrowthSnapshot, UserProfileRecord, UserProfileStatus,
    WatchAlertItem,
};
use watchman_kit::NoticeKind;

use crate::pages::chat::dot_field::DotFieldSim;
use super::{ChatThread, ComposerAttachment, Page, WatchmanState};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum UmaStreamFilter {
    #[default]
    All,
    Briefings,
    Drafts,
    Alerts,
    Tasks,
    Chat,
}

impl UmaStreamFilter {
    pub const ALL: [UmaStreamFilter; 6] = [
        UmaStreamFilter::All,
        UmaStreamFilter::Briefings,
        UmaStreamFilter::Drafts,
        UmaStreamFilter::Alerts,
        UmaStreamFilter::Tasks,
        UmaStreamFilter::Chat,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::All => "All",
            Self::Briefings => "Briefings",
            Self::Drafts => "Drafts",
            Self::Alerts => "Alerts",
            Self::Tasks => "Tasks",
            Self::Chat => "Chat",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum UmaChannelFilter {
    #[default]
    All,
    Email,
    WhatsApp,
    X,
    Calendar,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum UmaChatTarget {
    #[default]
    Personal,
    Team,
    ProjectProxy,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum ChatSidePane {
    #[default]
    None,
    Browser(String),
    Notes,
    Terminal(String),
}

impl UmaChatTarget {
    pub const ALL: [UmaChatTarget; 3] = [
        UmaChatTarget::Personal,
        UmaChatTarget::Team,
        UmaChatTarget::ProjectProxy,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::Personal => "Personal (UMA)",
            Self::Team => "Team Memory",
            Self::ProjectProxy => "Project Proxy",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Personal => "Personal",
            Self::Team => "Team",
            Self::ProjectProxy => "Proxy",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UmaDrawer {
    Controls,
    Alerts,
    Growth,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UmaPopover {
    Upload,
    Filter,
    Plus,
    Model,
    VoiceOptions,
    VoiceHelp,
    Workspace,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatWorkspaceGroup {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CuRunStatus {
    WaitingConfirm,
    Running,
    Verified,
    Stopped,
    Undone,
    Failed,
}

#[derive(Clone, Debug)]
pub struct ComputerUseRunCard {
    pub id: String,
    pub prompt: String,
    pub created_at_unix: i64,
    pub status: CuRunStatus,
    pub safety: Option<ComputerUseSafetyVerdict>,
    pub steps: Vec<ComputerUseStepResult>,
    pub reversible_note: Option<String>,
}

#[derive(Clone, Debug)]
pub struct PendingCuConfirm {
    pub run_id: String,
    pub prompt: String,
    pub verdict: ComputerUseSafetyVerdict,
    pub created_at_secs: i64,
    pub expires_at_unix: i64,
}

/// Reactive UI state for Uma Chat, Daily Briefing feed, Social Growth Copilot, and side panes.
/// Topic: social growth
pub struct UmaChatState {
    // Workspaces & daily rollover
    pub workspaces: Vec<ChatWorkspaceGroup>,
    pub active_workspace_id: String,
    pub new_workspace_input: TextEdit,
    pub adding_workspace: bool,
    pub renaming_thread_id: Option<String>,
    pub rename_thread_input: TextEdit,

    // Chat-isolated model picker (NEVER overwrites Session active CLI)
    pub chat_agent: String,
    pub chat_model: String,
    pub chat_provider_tab: String,
    pub chat_api_company_filter: Option<String>,
    // Sliding page offset for the API provider icon strip in the Chat model selector.
    pub chat_api_company_offset: usize,
    pub chat_model_search: TextEdit,
    pub chat_account_by_provider: BTreeMap<String, String>,

    // Unified stream filters (docked directly above composer + TodayChannelStrip)
    pub stream_filter: UmaStreamFilter,
    pub channel_filter: UmaChannelFilter,
    pub target: UmaChatTarget,

    // Composer flags, attachments, queue, drawers & popovers
    pub research_on: bool,
    pub whiteboard_on: bool,
    pub show_ai_view: bool,
    pub uma_live_on: bool,
    pub busy: bool,
    pub thinking_status: String,
    pub thinking_started_secs: f64,
    pub streaming_reply_text: String,
    pub active_turn_cancel: Option<Arc<AtomicBool>>,
    pub active_turn_session_id: Option<String>,
    pub active_focus: String,
    pub last_auto_briefing_key: String,
    pub active_drawer: Option<UmaDrawer>,
    pub active_popover: Option<UmaPopover>,
    pub attachments: Vec<ComposerAttachment>,
    pub queued_messages: Vec<String>,
    pub attach_path_input: TextEdit,

    // Daily feed, briefings, weather, drafts, receipts, earned autonomy
    pub feed_date: String,
    pub feed_loaded: bool,
    pub feed_loading: bool,
    pub last_poll_secs: f64,
    pub now_unix: i64,
    pub feed_cards: Vec<ActivityCardRecord>,
    pub earned_autonomy: Vec<EarnedAutonomyItem>,
    pub dismissed_card_ids: HashSet<String>,
    pub collapsed_card_ids: HashSet<String>,
    pub busy_card_ids: HashSet<String>,
    pub card_errors: HashMap<String, String>,
    pub playing_audio_card_id: Option<String>,

    // Per-card interactive UI state
    pub draft_editing_id: Option<String>,
    pub draft_edit_text: TextEdit,
    pub draft_rewrite_id: Option<String>,
    pub draft_rewrite_input: TextEdit,
    pub expanded_body_ids: HashSet<String>,
    pub radar_asset_idx: HashMap<String, usize>,
    pub radar_tab_offset: HashMap<String, usize>,
    pub radar_timeframe: HashMap<String, u8>, // 0=24H, 1=7D, 2=30D
    pub radar_show_cone: HashMap<String, bool>,
    pub radar_hover_idx: HashMap<String, usize>,
    pub news_category: HashMap<String, String>,
    pub news_item_tab: HashMap<String, usize>, // 0=Summary, 1=What it means, 2=Why it happened, 3=Q&A, 4=Comments
    pub weather_hour_idx: HashMap<String, usize>,
    pub spark_offset: HashMap<String, usize>,
    pub dot_fields: HashMap<String, DotFieldSim>,

    // Live context (weather/date), connected apps, onboarding & quick profile setup strip
    pub live_context: Option<LiveSystemContextInfo>,
    pub connected_apps: Vec<ConnectedAppStatus>,
    pub onboarding_dismissed: bool,
    pub user_profile: UserProfileRecord,
    pub user_profile_status: UserProfileStatus,
    pub profile_card_dismissed: bool,
    pub profile_step: usize,
    pub profile_name_input: TextEdit,
    pub profile_place_input: TextEdit,
    pub profile_country_input: TextEdit,
    pub profile_job_input: TextEdit,
    pub profile_interests_input: TextEdit,
    pub profile_dob_input: TextEdit,
    pub profile_saving: bool,
    pub profile_error: Option<String>,

    // Assistant controls & proactive alerts
    pub settings: PersonalAssistantSettings,
    pub settings_saving: bool,
    pub quiet_start_input: TextEdit,
    pub quiet_end_input: TextEdit,
    pub morning_time_input: TextEdit,
    pub night_time_input: TextEdit,
    pub websites_input: TextEdit,
    pub alerts: Vec<WatchAlertItem>,
    pub dismissed_alert_ids: HashSet<String>,
    pub alerts_checking: bool,
    pub alerts_notice: Option<String>,
    pub research_template: Option<ResearchTemplateInfo>,
    pub radar_running: bool,
    pub radar_notice: Option<String>,

    // Inline Computer Use runs & Safety Gate confirmation banner
    pub cu_runs: Vec<ComputerUseRunCard>,
    pub pending_cu_confirm: Option<PendingCuConfirm>,

    // Social Growth Copilot & Post Scheduler (`inagent :9186` live endpoints)
    pub growth: SocialGrowthSnapshot,
    pub growth_loading: bool,
    pub growth_busy: bool,
    pub growth_platform: String,
    // Editable niche research inputs hydrated live from `inagent` config.
    pub growth_niche_input: TextEdit,
    pub growth_monitored_input: TextEdit,
    pub growth_criteria_input: TextEdit,
    pub growth_topic_input: TextEdit,
    pub growth_draft_input: TextEdit,
    pub growth_when_input: TextEdit,
    pub growth_notice: Option<String>,
    pub connectors_context_summary: String,

    // Chat Top-Bar Tabs (`open_chat_tabs` = open conversation IDs, `chat_top_tabs` = Notes/Browser/Terminal)
    pub open_chat_tabs: Vec<String>,
    pub side_pane: ChatSidePane,
    pub chat_top_tabs: Vec<ChatSidePane>,
    pub side_split_ratio: f32,
}

impl Default for UmaChatState {
    /// Initializes Uma Chat state with today's workspace, default filters, and live Social Growth buffers.
    /// Topic: social growth
    fn default() -> Self {
        let (today, _slot) = watchman_engine::current_date_and_slot();
        let now_unix = watchman_engine::current_unix_ms() / 1000;
        let settings = PersonalAssistantSettings::default();
        Self {
            workspaces: vec![ChatWorkspaceGroup {
                id: "personal".into(),
                name: "Personal".into(),
            }],
            active_workspace_id: "personal".into(),
            new_workspace_input: TextEdit::default(),
            adding_workspace: false,
            renaming_thread_id: None,
            rename_thread_input: TextEdit::default(),
            chat_agent: String::new(),
            chat_model: String::new(),
            chat_provider_tab: "all".into(),
            chat_api_company_filter: None,
            chat_api_company_offset: 0,
            chat_model_search: TextEdit::default(),
            chat_account_by_provider: BTreeMap::new(),
            stream_filter: UmaStreamFilter::All,
            channel_filter: UmaChannelFilter::All,
            target: UmaChatTarget::Personal,
            research_on: false,
            whiteboard_on: false,
            show_ai_view: false,
            uma_live_on: false,
            busy: false,
            thinking_status: String::new(),
            thinking_started_secs: 0.0,
            streaming_reply_text: String::new(),
            active_turn_cancel: None,
            active_turn_session_id: None,
            active_focus: "Auto-routing".into(),
            last_auto_briefing_key: String::new(),
            active_drawer: None,
            active_popover: None,
            attachments: Vec::new(),
            queued_messages: Vec::new(),
            attach_path_input: TextEdit::default(),
            feed_date: today,
            feed_loaded: false,
            feed_loading: false,
            last_poll_secs: 0.0,
            now_unix,
            feed_cards: Vec::new(),
            earned_autonomy: Vec::new(),
            dismissed_card_ids: HashSet::new(),
            collapsed_card_ids: HashSet::new(),
            busy_card_ids: HashSet::new(),
            card_errors: HashMap::new(),
            playing_audio_card_id: None,
            draft_editing_id: None,
            draft_edit_text: TextEdit::default(),
            draft_rewrite_id: None,
            draft_rewrite_input: TextEdit::default(),
            expanded_body_ids: HashSet::new(),
            radar_asset_idx: HashMap::new(),
            radar_tab_offset: HashMap::new(),
            radar_timeframe: HashMap::new(),
            radar_show_cone: HashMap::new(),
            radar_hover_idx: HashMap::new(),
            news_category: HashMap::new(),
            news_item_tab: HashMap::new(),
            weather_hour_idx: HashMap::new(),
            spark_offset: HashMap::new(),
            dot_fields: HashMap::new(),
            live_context: None,
            connected_apps: Vec::new(),
            onboarding_dismissed: false,
            user_profile: UserProfileRecord::default(),
            user_profile_status: UserProfileStatus::None,
            profile_card_dismissed: false,
            profile_step: 0,
            profile_name_input: TextEdit::default(),
            profile_place_input: TextEdit::default(),
            profile_country_input: TextEdit::default(),
            profile_job_input: TextEdit::default(),
            profile_interests_input: TextEdit::default(),
            profile_dob_input: TextEdit::default(),
            profile_saving: false,
            profile_error: None,
            quiet_start_input: TextEdit::new(&settings.quiet_hours_start),
            quiet_end_input: TextEdit::new(&settings.quiet_hours_end),
            morning_time_input: TextEdit::new(&settings.morning_briefing_time),
            night_time_input: TextEdit::new(&settings.night_wrap_time),
            websites_input: TextEdit::new(""),
            settings,
            settings_saving: false,
            alerts: Vec::new(),
            dismissed_alert_ids: HashSet::new(),
            alerts_checking: false,
            alerts_notice: None,
            research_template: None,
            radar_running: false,
            radar_notice: None,
            cu_runs: Vec::new(),
            pending_cu_confirm: None,
            growth: SocialGrowthSnapshot::default(),
            growth_loading: false,
            growth_busy: false,
            growth_platform: "x".into(),
            // Start empty; hydrated from live `inagent` config on drawer open.
            growth_niche_input: TextEdit::default(),
            growth_monitored_input: TextEdit::default(),
            growth_criteria_input: TextEdit::default(),
            growth_topic_input: TextEdit::default(),
            growth_draft_input: TextEdit::default(),
            growth_when_input: TextEdit::default(),
            growth_notice: None,
            connectors_context_summary: String::new(),
            open_chat_tabs: Vec::new(),
            side_pane: ChatSidePane::None,
            chat_top_tabs: Vec::new(),
            side_split_ratio: 0.5,
        }
    }
}

impl UmaChatState {
    pub fn visible_alerts(&self) -> Vec<&WatchAlertItem> {
        self.alerts
            .iter()
            .filter(|a| !self.dismissed_alert_ids.contains(&a.id))
            .collect()
    }

    /// Returns visible daily feed cards filtered to the active `feed_date` in local time.
    /// Topic: chat day tabs
    pub fn visible_cards(&self) -> Vec<&ActivityCardRecord> {
        self.visible_cards_for_day(&self.feed_date)
    }

    /// Returns deduplicated, readable feed cards belonging strictly to `day_key` in the user's
    /// local timezone (assigning overnight `Good Night` wrap-ups from `00:00..05:00` to Yesterday
    /// so last night's Good Night never pollutes Today's morning/afternoon stream).
    /// Topic: chat day tabs
    pub fn visible_cards_for_day(&self, day_key: &str) -> Vec<&ActivityCardRecord> {
        let kept_indices = watchman_engine::dedupe_daily_feed_cards(&self.feed_cards);
        kept_indices
            .into_iter()
            .filter_map(|i| self.feed_cards.get(i))
            .filter(|c| {
                !self.dismissed_card_ids.contains(&c.id)
                    && is_card_readable_for_ui(c)
                    && (day_key.trim().is_empty()
                        || watchman_engine::card_matches_local_day(c, day_key))
            })
            .collect()
    }

    pub fn sync_setting_inputs(&mut self) {
        self.quiet_start_input = TextEdit::new(&self.settings.quiet_hours_start);
        self.quiet_end_input = TextEdit::new(&self.settings.quiet_hours_end);
        self.morning_time_input = TextEdit::new(&self.settings.morning_briefing_time);
        self.night_time_input = TextEdit::new(&self.settings.night_wrap_time);
        self.websites_input = TextEdit::new(self.settings.websites.join(", "));
    }

    pub fn close_popovers(&mut self) {
        self.active_popover = None;
    }

    pub fn toggle_popover(&mut self, p: UmaPopover) {
        self.active_popover = if self.active_popover == Some(p) {
            None
        } else {
            Some(p)
        };
    }

    pub fn toggle_drawer(&mut self, d: UmaDrawer) {
        self.active_popover = None;
        self.active_drawer = if self.active_drawer == Some(d) {
            None
        } else {
            Some(d)
        };
    }
}

pub fn classify_card_channel(card: &ActivityCardRecord) -> UmaChannelFilter {
    let conn = card.connector.trim().to_ascii_lowercase();
    if card.kind == "calendar" || conn.contains("calendar") {
        UmaChannelFilter::Calendar
    } else if conn.contains("whatsapp") || conn == "wa" {
        UmaChannelFilter::WhatsApp
    } else if conn == "x" || conn.contains("twitter") {
        UmaChannelFilter::X
    } else if conn.contains("gmail") || conn.contains("mail") || conn.contains("email") {
        UmaChannelFilter::Email
    } else {
        UmaChannelFilter::All
    }
}

pub fn is_briefing_card(card: &ActivityCardRecord) -> bool {
    GreetingSlot::parse_connector(&card.connector, &card.title).is_some()
        || card.connector.eq_ignore_ascii_case("research")
        || card.kind == "trend"
}

fn parse_hm_str(raw: &str) -> Option<(u32, u32)> {
    let (h, m) = raw.trim().split_once(':')?;
    let hh = h.trim().parse::<u32>().ok()?;
    let mm = m.trim().parse::<u32>().ok()?;
    (hh < 24 && mm < 60).then_some((hh, mm))
}

/// Topic: chat cards
/// Identifies empty X/Twitter niche-radar and hashtag-stub activity cards that add feed noise.
fn is_x_hashtag_noise(id_low: &str, title_low: &str, summary_low: &str) -> bool {
    title_low.starts_with("x niche radar")
        || title_low.contains("trending #hashtag")
        || title_low.contains("0 trending")
        || (id_low.starts_with("xgrowth-")
            && (title_low.contains("trending") || summary_low.contains("draft ideas ready")))
}

/// Topic: chat cards
/// Rejects low-signal social posts that have too few real words beyond URLs, hashtags, and mentions.
fn is_short_social_stub(connector: &str, body: &str) -> bool {
    let conn_low = connector.trim().to_ascii_lowercase();
    let is_social = matches!(conn_low.as_str(), "x" | "twitter" | "linkedin")
        || conn_low.contains("reddit");
    if !is_social {
        return false;
    }
    let word_count = body
        .split_whitespace()
        .filter(|w| !w.starts_with("http") && !w.starts_with('#') && !w.starts_with('@') && w.len() >= 2)
        .count();
    body.len() < 24 || word_count < 4
}

/// Topic: chat cards
/// 1:1 port of `AssistantActivityCards.tsx::isCardReadableForUi` + `chatCardsData.ts::isRawXHashtagNoise`:
/// drops raw `"X Niche Radar · 0 trending #hashtags"` stubs, empty social items, and raw JSON blobs
/// so only real actionable cards, briefings, charts, news, docs, and drafts awaiting approval appear.
pub fn is_card_readable_for_ui(card: &ActivityCardRecord) -> bool {
    if matches!(card.kind.as_str(), "draft" | "receipt" | "calendar") {
        return true;
    }
    if watchman_engine::GreetingSlot::parse_connector(&card.connector, &card.title).is_some() {
        return true;
    }
    let title_low = card.title.trim().to_ascii_lowercase();
    let summary_low = card.summary.as_deref().unwrap_or("").trim().to_ascii_lowercase();
    let id_low = card.id.trim().to_ascii_lowercase();
    if is_x_hashtag_noise(&id_low, &title_low, &summary_low) {
        return false;
    }
    // Cards carrying structured chart, news, or doc arrays are always actionable even with brief text.
    if ["charts", "news", "docs"].iter().any(|k| {
        card.meta
            .get(*k)
            .and_then(|v| v.as_array())
            .is_some_and(|a| !a.is_empty())
    }) {
        return true;
    }
    let body = card.body.trim();
    if body.starts_with('{') && body.ends_with('}') && body.contains("\":") {
        return false;
    }
    if is_short_social_stub(&card.connector, body) {
        return false;
    }
    !(body.is_empty() && summary_low.is_empty() && title_low.len() < 12)
}

impl WatchmanState {
    /// Opens and activates the chat thread at `idx` in the top-bar tab strip.
    /// Topic: chat day tabs
    pub fn select_chat(&mut self, idx: usize) {
        self.open_chat_thread_tab(idx);
    }

    /// Closes the top-bar tab for the chat thread at `idx` without deleting sidebar history.
    /// Topic: chat day tabs
    pub fn delete_chat_thread(&mut self, idx: usize) {
        if let Some(tid) = self.chat_threads.get(idx).map(|t| t.id.clone()) {
            self.close_chat_thread_tab(&tid);
        }
    }

    /// Ensures today's auto-rollover daily UMA thread exists in the `personal` workspace while
    /// preserving all prior-day threads intact (and updating past daily titles cleanly).
    /// Topic: chat day tabs
    pub fn ensure_today_uma_chat(&mut self) -> usize {
        let (today, _) = watchman_engine::current_date_and_slot();
        if self.uma.feed_date != today {
            self.uma.feed_date = today.clone();
        }
        // Relabel past daily threads after midnight rollover without dropping them from history.
        for th in &mut self.chat_threads {
            if th.is_daily && th.day_key != today {
                th.title = super::chat_days::daily_thread_display_title(&th.day_key, &today);
            }
        }
        let daily_id = format!("daily-{today}");
        if let Some(pos) = self.chat_threads.iter().position(|t| t.id == daily_id) {
            if !self.uma.open_chat_tabs.contains(&daily_id) && self.uma.open_chat_tabs.is_empty() {
                self.uma.open_chat_tabs.push(daily_id);
            }
            return pos;
        }
        let now_unix = watchman_engine::current_unix_ms() / 1000;
        self.chat_threads.insert(
            0,
            ChatThread {
                id: daily_id.clone(),
                title: format!("Today · {today}"),
                subtitle: "UMA Daily Stream".into(),
                workspace_id: "personal".into(),
                day_key: today,
                is_daily: true,
                updated_at_unix: now_unix,
                messages: Vec::new(),
            },
        );
        if !self.uma.open_chat_tabs.contains(&daily_id) {
            self.uma.open_chat_tabs.insert(0, daily_id);
        }
        self.persist_local_chat_threads();
        0
    }

    /// Resolves the UMA Chat page's own agent independently of whichever Workspace project is open,
    /// reading live Chat state -> persisted `chat_prefs.uma_chat_agent` -> first installed agent.
    /// Topic: chat settings isolation
    pub fn uma_effective_agent(&self) -> String {
        if !self.uma.chat_agent.is_empty() {
            return self.uma.chat_agent.clone();
        }
        if !self.agent_sec.chat_prefs.uma_chat_agent.trim().is_empty() {
            return self.agent_sec.chat_prefs.uma_chat_agent.clone();
        }
        self.engine
            .agents
            .iter()
            .find(|a| a.installed)
            .map(|a| a.name.clone())
            .unwrap_or_else(|| "incode".into())
    }

    /// Resolves the UMA Chat page's own model independently of Workspace project model choices.
    /// Topic: chat settings isolation
    pub fn uma_effective_model(&self) -> String {
        if !self.uma.chat_model.is_empty() {
            return self.uma.chat_model.clone();
        }
        if !self.agent_sec.chat_prefs.uma_chat_model.trim().is_empty()
            && (self.uma.chat_agent.is_empty()
                || self.uma.chat_agent == self.agent_sec.chat_prefs.uma_chat_agent)
        {
            return self.agent_sec.chat_prefs.uma_chat_model.clone();
        }
        let agent = self.uma_effective_agent();
        self.models_for_agent(&agent)
            .first()
            .map(|m| m.value.clone())
            .unwrap_or_default()
    }

    pub fn uma_model_label(&self) -> String {
        let agent = self.uma_effective_agent();
        let model = self.uma_effective_model();
        if let Some(m) = self.models_for_agent(&agent).iter().find(|m| m.value == model) {
            return m.label.clone();
        }
        if let Some(e) = self
            .incode_api_models()
            .iter()
            .find(|e| e.model_value == model)
        {
            return e.model_label.clone();
        }
        if !model.is_empty() {
            model
        } else {
            watchman_engine::harness_title(&agent).to_string()
        }
    }

    /// Chat-isolated model selection — updates and persists ONLY UMA Chat's own model,
    /// never overwriting any Workspace project's model selection.
    /// Topic: chat settings isolation
    pub fn uma_select_model(&mut self, agent: String, model: String) {
        if self.model_disabled_reason(&agent, Some(&model)).is_some() {
            return;
        }
        self.uma.chat_agent = agent.clone();
        self.uma.chat_model = model.clone();
        self.agent_sec.chat_prefs.uma_chat_agent = agent;
        self.agent_sec.chat_prefs.uma_chat_model = model;
        let _ = watchman_engine::save_chat_prefs(&self.agent_sec.chat_prefs);
        self.uma.active_popover = None;
    }

    /// Resolves the Chat-scoped account ID for `provider`, falling back to the workspace default.
    pub fn uma_active_account_id_for(&self, provider: &str) -> String {
        let norm = Self::normalize_provider_id(provider);
        if let Some(id) = self
            .uma
            .chat_account_by_provider
            .get(&norm)
            .filter(|s| !s.trim().is_empty())
        {
            return id.clone();
        }
        self.active_account_id_for(&norm)
    }

    /// Selects an account ONLY for UMA Chat (isolated from Workspace Session global selection).
    pub fn uma_select_provider_account(&mut self, provider: &str, account_id: &str) {
        let norm = Self::normalize_provider_id(provider);
        self.uma
            .chat_account_by_provider
            .insert(norm, account_id.to_string());
    }

    /// Attaches an image (e.g. a Watchman Browser screenshot or picked DOM element crop) directly
    /// to the UMA Chat composer input box with a live GPU preview thumbnail.
    pub fn attach_uma_image(&mut self, label: String, path: String) {
        let id = self.next_id;
        self.next_id += 1;
        self.ensure_media_image(&path);
        self.uma.attachments.push(ComposerAttachment {
            id: id.to_string(),
            label,
            path,
        });
        // Switch back to the Chat tab so the newly attached screenshot is immediately visible in the input box!
        self.uma.side_pane = ChatSidePane::None;
    }

    /// Opens a live Watchman Browser tab directly in Chat's Top Bar (full-width tab, NOT side-by-side!).
    /// Screenshots and picked DOM elements from this tab still attach straight to the Chat composer.
    pub fn open_chat_browser_pane(&mut self, initial_url: Option<String>) {
        // Reuse an existing Chat Browser tab if it is already on the exact same URL
        if let Some(ref url) = initial_url
            && !url.trim().is_empty()
            && let Some(existing_id) = self.uma.chat_top_tabs.iter().find_map(|p| {
                if let ChatSidePane::Browser(bid) = p
                    && self
                        .browser
                        .find(bid)
                        .is_some_and(|bt| bt.last_attempted_url.eq_ignore_ascii_case(url.trim()))
                {
                    Some(bid.clone())
                } else {
                    None
                }
            })
        {
            self.browser.active_tab_id = existing_id.clone();
            self.uma.side_pane = ChatSidePane::Browser(existing_id);
            self.navigate(Page::Chat);
            return;
        }
        let btab_id = self.create_browser_tab(initial_url);
        let pane = ChatSidePane::Browser(btab_id.clone());
        if !self.uma.chat_top_tabs.contains(&pane) {
            self.uma.chat_top_tabs.push(pane.clone());
        }
        self.browser.active_tab_id = btab_id;
        self.uma.side_pane = pane;
        self.navigate(Page::Chat);
    }

    /// Opens or focuses the Notes full-width tab in Chat's Top Bar (same as Station top bar).
    pub fn open_chat_notes_pane(&mut self) {
        if !self.uma.chat_top_tabs.contains(&ChatSidePane::Notes) {
            self.uma.chat_top_tabs.push(ChatSidePane::Notes);
        }
        self.uma.side_pane = ChatSidePane::Notes;
        self.navigate(Page::Chat);
    }

    /// Opens or focuses a live Watchman PTY Terminal full-width tab in Chat's Top Bar.
    pub fn open_chat_terminal_pane(&mut self, command: Option<&str>) {
        let tid = if let Some(existing) = self.uma.chat_top_tabs.iter().find_map(|p| {
            if let ChatSidePane::Terminal(id) = p
                && self.term.find(id).is_some()
            {
                Some(id.clone())
            } else {
                None
            }
        }) && command.is_none()
        {
            existing
        } else {
            self.spawn_terminal_program(
                watchman_term::Program::default_shell(),
                None,
                false,
                None,
                Some("Chat Terminal".into()),
            )
        };
        if let Some(cmd) = command.map(str::trim).filter(|s| !s.is_empty()) {
            self.write_terminal_input(&tid, format!("{cmd}\r\n").as_bytes());
        }
        let pane = ChatSidePane::Terminal(tid);
        if !self.uma.chat_top_tabs.contains(&pane) {
            self.uma.chat_top_tabs.push(pane.clone());
        }
        self.uma.side_pane = pane;
        self.navigate(Page::Chat);
    }

    pub fn select_chat_top_tab(&mut self, pane: ChatSidePane) {
        if let ChatSidePane::Browser(ref bid) = pane {
            self.browser.active_tab_id = bid.clone();
        }
        self.uma.side_pane = pane;
    }

    pub fn close_chat_top_tab(&mut self, pane: &ChatSidePane) {
        if let Some(pos) = self.uma.chat_top_tabs.iter().position(|p| p == pane) {
            self.uma.chat_top_tabs.remove(pos);
            if &self.uma.side_pane == pane {
                self.uma.side_pane = if pos > 0 {
                    self.uma
                        .chat_top_tabs
                        .get(pos - 1)
                        .cloned()
                        .unwrap_or(ChatSidePane::None)
                } else {
                    self.uma
                        .chat_top_tabs
                        .first()
                        .cloned()
                        .unwrap_or(ChatSidePane::None)
                };
            }
        } else if &self.uma.side_pane == pane {
            self.uma.side_pane = ChatSidePane::None;
        }
    }

    pub fn close_chat_side_pane(&mut self) {
        let cur = self.uma.side_pane.clone();
        self.close_chat_top_tab(&cur);
    }

    /// Ticks UMA Chat timers:
    /// 1. Auto-cancels `pending_cu_confirm` when its 25s safety deadline expires.
    /// 2. Rolls over the daily UMA chat thread automatically when the local date changes.
    /// 3. Auto-triggers the daily briefing once per local day & learned morning/slot window.
    pub fn tick_uma_timers(&mut self) {
        let now_unix = watchman_engine::current_unix_ms() / 1000;
        self.uma.now_unix = now_unix;

        // 1. Auto-cancel expired pending Computer Use confirmation (25s deadline)
        let expired_run_id = self
            .uma
            .pending_cu_confirm
            .as_ref()
            .filter(|p| {
                !p.verdict.hard_denied && p.expires_at_unix > 0 && now_unix >= p.expires_at_unix
            })
            .map(|p| p.run_id.clone());
        if let Some(rid) = expired_run_id {
            self.uma_resolve_cu_confirm(false);
            if let Some(run) = self.uma.cu_runs.iter_mut().find(|r| r.id == rid)
                && let Some(last) = run.steps.last_mut()
            {
                last.output = "Auto-cancelled after 25s safety timeout.".into();
            }
        }

        // 2. Local timezone daily rollover
        let (today, slot) = watchman_engine::current_date_and_slot();
        if !self.uma.feed_date.is_empty() && self.uma.feed_date != today {
            self.uma.feed_date = today.clone();
            self.uma.last_auto_briefing_key.clear();
            self.ensure_today_uma_chat();
            self.refresh_uma_chat();
            return;
        }

        // 3. Learned morning briefing slot auto-trigger (once per local day/slot)
        if self.uma.feed_loaded && !self.uma.settings.kill_all && self.app_handle.is_some() {
            let key = format!("{today}:{}", slot.api_key());
            if self.uma.last_auto_briefing_key != key {
                let (cur_h, cur_m) = watchman_engine::agents::computer_use::local_time_hm();
                let (target_h, target_m) = parse_hm_str(&self.uma.settings.morning_briefing_time)
                    .unwrap_or((8, 0));
                let slot_ready = match slot {
                    GreetingSlot::Morning => (cur_h, cur_m) >= (target_h, target_m),
                    GreetingSlot::Afternoon | GreetingSlot::Evening | GreetingSlot::Night => true,
                };
                if slot_ready {
                    self.uma.last_auto_briefing_key = key;
                    let already_has = self.uma.feed_cards.iter().any(|c| {
                        GreetingSlot::parse_connector(&c.connector, &c.title) == Some(slot)
                    });
                    if !already_has {
                        self.uma_trigger_briefing(slot, false);
                    }
                }
            }
        }
    }

    pub fn uma_add_workspace(&mut self) {
        let name = self.uma.new_workspace_input.text.trim().to_string();
        if name.is_empty() {
            self.uma.adding_workspace = false;
            return;
        }
        let id = format!("ws-{}", self.next_id);
        self.next_id += 1;
        self.uma.workspaces.push(ChatWorkspaceGroup {
            id: id.clone(),
            name,
        });
        self.uma.active_workspace_id = id;
        self.uma.new_workspace_input = TextEdit::default();
        self.uma.adding_workspace = false;
        self.uma.active_popover = None;
    }

    pub fn uma_remove_workspace(&mut self, id: &str) {
        if id == "personal" {
            return;
        }
        self.uma.workspaces.retain(|w| w.id != id);
        if self.uma.active_workspace_id == id {
            self.uma.active_workspace_id = "personal".into();
        }
        for th in &mut self.chat_threads {
            if th.workspace_id == id {
                th.workspace_id = "personal".into();
            }
        }
    }

    /// Commits an inline sidebar thread rename and persists the updated chat thread list to disk.
    /// Topic: chat day tabs
    pub fn uma_commit_rename_thread(&mut self) {
        let Some(tid) = self.uma.renaming_thread_id.take() else {
            return;
        };
        let next = self.uma.rename_thread_input.text.trim().to_string();
        self.uma.rename_thread_input = TextEdit::default();
        if next.is_empty() {
            return;
        }
        if let Some(th) = self.chat_threads.iter_mut().find(|t| t.id == tid) {
            th.title = next;
            self.persist_local_chat_threads();
        }
    }

    /// Clears messages for a daily thread or removes a custom thread from history and open tabs, then persists to disk.
    /// Topic: chat day tabs
    pub fn uma_delete_thread(&mut self, id: &str) {
        let Some(pos) = self.chat_threads.iter().position(|t| t.id == id) else {
            return;
        };
        if self.chat_threads[pos].is_daily {
            // Daily thread clears messages instead of disappearing
            self.chat_threads[pos].messages.clear();
            self.persist_local_chat_threads();
            return;
        }
        self.uma.open_chat_tabs.retain(|tid| tid != id);
        self.chat_threads.remove(pos);
        if self.active_chat >= self.chat_threads.len() {
            self.active_chat = self.chat_threads.len().saturating_sub(1);
        }
        self.persist_local_chat_threads();
    }

    pub fn uma_attach_file_dialog(&mut self, kind_label: &'static str) {
        self.uma.active_popover = None;
        let path = self.uma.attach_path_input.text.trim().to_string();
        if !path.is_empty() {
            self.uma.attach_path_input = TextEdit::default();
            let label = std::path::Path::new(&path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(kind_label)
                .to_string();
            self.uma_add_attachment(label, path);
            return;
        }
        // Native folder/file pick fallback using existing engine helper
        if let Some(chosen) = watchman_engine::pick_folder_dialog("Attach file or folder") {
            let label = std::path::Path::new(&chosen)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(kind_label)
                .to_string();
            self.uma_add_attachment(label, chosen);
        }
    }

    pub fn uma_add_attachment(&mut self, label: String, path: String) {
        if path.trim().is_empty() || self.uma.attachments.iter().any(|a| a.path == path) {
            return;
        }
        self.ensure_media_image(&path);
        let id = format!("chat-att-{}", self.next_id);
        self.next_id += 1;
        self.uma.attachments.push(ComposerAttachment { id, label, path });
    }

    pub fn uma_remove_attachment(&mut self, id: &str) {
        self.uma.attachments.retain(|a| a.id != id);
    }

    /// Refreshes UMA's live daily feed, weather context, assistant settings, proactive alerts,
    /// research template, and connected apps from `inagent :9186` + `inmem :9180`.
    pub fn refresh_uma_chat(&mut self) {
        if self.uma.feed_loading {
            return;
        }
        self.ensure_today_uma_chat();
        let date = self.uma.feed_date.clone();
        self.uma.feed_loading = true;
        self.uma.now_unix = watchman_engine::current_unix_ms() / 1000;
        let Some(handle) = self.app_handle.clone() else {
            self.uma.feed_loading = false;
            return;
        };
        let _ = rune::task::spawn("watchman-uma-refresh", move || {
            let _ = watchman_engine::ensure_inagent_running();
            let feed = watchman_engine::fetch_personal_daily_feed(&date);
            let ctx = watchman_engine::fetch_personal_live_context("");
            let settings = watchman_engine::fetch_personal_assistant_settings();
            let alerts = watchman_engine::fetch_personal_watch_alerts(20);
            let tpl = watchman_engine::fetch_personal_research_template();
            let apps = watchman_engine::fetch_personal_connected_apps();
            let prof = watchman_engine::fetch_user_profile_typed();
            let dna_snap = watchman_engine::fetch_dna_snapshot_full();
            handle.update_if(move |s, _| {
                s.uma.feed_loading = false;
                s.uma.feed_loaded = true;
                s.uma.now_unix = watchman_engine::current_unix_ms() / 1000;
                if let Ok(p_resp) = prof {
                    s.uma.user_profile = p_resp.profile.clone();
                    s.uma.user_profile_status = p_resp.status;
                    if !p_resp.line.is_empty() {
                        s.host.profile_summary = Some(p_resp.line.clone());
                    }
                    if !s.profile.loaded || p_resp.status == UserProfileStatus::Saved {
                        s.profile.apply_profile_response(p_resp);
                    }
                }
                if let Ok(snap) = dna_snap {
                    s.dna.snapshot = snap;
                }
                if let Ok(f) = feed {
                    // Auto-collapse older briefing cards when multiple exist so today's stream stays scannable
                    let briefing_ids: Vec<String> = f
                        .cards
                        .iter()
                        .filter(|c| is_briefing_card(c))
                        .map(|c| c.id.clone())
                        .collect();
                    if briefing_ids.len() > 1 {
                        for id in &briefing_ids[..briefing_ids.len() - 1] {
                            s.uma.collapsed_card_ids.insert(id.clone());
                        }
                    }
                    s.uma.feed_cards = f.cards;
                    s.uma.earned_autonomy = f.earned_autonomy;
                }
                if let Ok(c) = ctx {
                    s.uma.live_context = Some(c);
                }
                if let Ok(st) = settings {
                    s.uma.settings = st;
                    s.uma.sync_setting_inputs();
                }
                if let Ok(al) = alerts {
                    s.uma.alerts = al;
                }
                if let Ok(t) = tpl {
                    s.uma.research_template = Some(t);
                }
                s.uma.connected_apps = apps;
                true
            });
        });
    }

    pub fn uma_trigger_briefing(&mut self, slot: GreetingSlot, force: bool) {
        let date = self.uma.feed_date.clone();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.push_notice(
            NoticeKind::Info,
            format!("Refreshing {} briefing…", slot.short_label()),
            None,
            Some("inagent"),
        );
        let _ = rune::task::spawn("watchman-uma-briefing", move || {
            let res = watchman_engine::trigger_personal_daily_briefing(slot, &date, force);
            handle.update_if(move |s, _| {
                match res {
                    Ok(_) => s.refresh_uma_chat(),
                    Err(e) => s.push_notice(
                        NoticeKind::Warning,
                        "Briefing unavailable",
                        Some(e),
                        Some("inagent"),
                    ),
                }
                true
            });
        });
    }

    /// Runs a live proactive watch evaluation in the background and reports fired alerts and evaluated asset count.
    /// Topic: proactive alerts
    pub fn uma_check_alerts_now(&mut self) {
        if self.uma.alerts_checking {
            return;
        }
        self.uma.alerts_checking = true;
        self.uma.alerts_notice = None;
        self.uma.active_drawer = Some(UmaDrawer::Alerts);
        let Some(handle) = self.app_handle.clone() else {
            self.uma.alerts_checking = false;
            return;
        };
        // Run live watcher check with evaluated asset counts so the Alerts drawer confirms checks.
        let _ = rune::task::spawn("watchman-uma-alerts", move || {
            let res = watchman_engine::run_personal_watch_check_with_counts();
            handle.update_if(move |s, _| {
                s.uma.alerts_checking = false;
                match res {
                    Ok((fired, evaluated, list)) => {
                        for a in &list {
                            s.uma.dismissed_alert_ids.remove(&a.id);
                        }
                        if !list.is_empty() {
                            s.uma.alerts = list;
                        }
                        s.uma.alerts_notice = Some(if fired > 0 {
                            format!(
                                "Check complete: {fired} new alert(s) across {evaluated} watched asset(s)."
                            )
                        } else if evaluated > 0 {
                            format!(
                                "Checked {evaluated} watched asset(s) live — all within your configured alert thresholds."
                            )
                        } else {
                            "Checked now — no watched asset tickers configured yet (add one in Settings › DNA).".into()
                        });
                    }
                    Err(e) => {
                        s.uma.alerts_notice = Some(format!("Watcher offline: {e}"));
                    }
                }
                true
            });
        });
    }

    pub fn uma_save_settings(&mut self) {
        self.uma.settings.quiet_hours_start = self.uma.quiet_start_input.text.trim().to_string();
        self.uma.settings.quiet_hours_end = self.uma.quiet_end_input.text.trim().to_string();
        self.uma.settings.morning_briefing_time =
            self.uma.morning_time_input.text.trim().to_string();
        self.uma.settings.night_wrap_time = self.uma.night_time_input.text.trim().to_string();
        self.uma.settings.websites = self
            .uma
            .websites_input
            .text
            .split([',', '\n'])
            .map(|x| x.trim().to_string())
            .filter(|x| !x.is_empty())
            .collect();
        let snapshot = self.uma.settings.clone();
        self.uma.settings_saving = true;
        let Some(handle) = self.app_handle.clone() else {
            self.uma.settings_saving = false;
            return;
        };
        let _ = rune::task::spawn("watchman-uma-save-settings", move || {
            let res = watchman_engine::save_personal_assistant_settings(&snapshot);
            handle.update_if(move |s, _| {
                s.uma.settings_saving = false;
                match res {
                    Ok(saved) => {
                        s.uma.settings = saved;
                        s.uma.sync_setting_inputs();
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Warning,
                        "Could not save assistant settings",
                        Some(e),
                        Some("inmem"),
                    ),
                }
                true
            });
        });
    }

    pub fn uma_run_research_radar_now(&mut self) {
        if self.uma.radar_running {
            return;
        }
        self.uma.radar_running = true;
        self.uma.radar_notice = None;
        let Some(handle) = self.app_handle.clone() else {
            self.uma.radar_running = false;
            return;
        };
        let _ = rune::task::spawn("watchman-uma-radar", move || {
            let res = watchman_engine::run_personal_research_template_now();
            handle.update_if(move |s, _| {
                s.uma.radar_running = false;
                match res {
                    Ok((created, tpl)) => {
                        s.uma.research_template = Some(tpl);
                        s.uma.radar_notice = Some(if created > 0 {
                            format!("Found {created} new radar update(s).")
                        } else {
                            "Radar checked — no brand-new changes yet.".into()
                        });
                        if created > 0 {
                            s.refresh_uma_chat();
                        }
                    }
                    Err(_) => s.uma.radar_notice = Some("Research radar offline.".into()),
                }
                true
            });
        });
    }

    pub fn uma_decide_draft(&mut self, card_uid: String, decision: &'static str, edited_body: Option<String>) {
        let Some(card) = self.uma.feed_cards.iter().find(|c| c.id == card_uid).cloned() else {
            return;
        };
        let Some(num_id) = card.card_id.or_else(|| card.id.parse::<i64>().ok()) else {
            return;
        };
        self.uma.busy_card_ids.insert(card_uid.clone());
        self.uma.card_errors.remove(&card_uid);
        let sha = card.payload_sha256.clone();
        let Some(handle) = self.app_handle.clone() else {
            self.uma.busy_card_ids.remove(&card_uid);
            return;
        };
        let _ = rune::task::spawn("watchman-uma-draft-decide", move || {
            let res = watchman_engine::decide_personal_approval(
                num_id,
                decision,
                sha.as_deref(),
                edited_body.as_deref(),
            );
            handle.update_if(move |s, _| {
                s.uma.busy_card_ids.remove(&card_uid);
                match res {
                    Ok(r) => {
                        if let Some(note) = r.note {
                            s.uma.card_errors.insert(card_uid.clone(), note);
                        }
                        if let Some(c) = s.uma.feed_cards.iter_mut().find(|x| x.id == card_uid) {
                            c.status = r.status.clone();
                            if let Some(body) = edited_body {
                                c.body = body;
                            }
                            if decision == "approve" && r.status == "scheduled_undo" {
                                c.kind = "receipt".into();
                                if let Some(aid) = r.action_id {
                                    c.action_id = Some(aid);
                                }
                                if let Some(u) = r.undo_until_unix {
                                    c.undo_until_unix = Some(u);
                                }
                            }
                        }
                        s.uma.draft_editing_id = None;
                        s.uma.now_unix = watchman_engine::current_unix_ms() / 1000;
                    }
                    Err(e) => {
                        s.uma.card_errors.insert(card_uid, e);
                    }
                }
                true
            });
        });
    }

    pub fn uma_undo_receipt(&mut self, card_uid: String) {
        let Some(action_id) = self
            .uma
            .feed_cards
            .iter()
            .find(|c| c.id == card_uid)
            .map(|c| c.action_id.clone().unwrap_or_else(|| c.id.clone()))
        else {
            return;
        };
        self.uma.busy_card_ids.insert(card_uid.clone());
        let Some(handle) = self.app_handle.clone() else {
            self.uma.busy_card_ids.remove(&card_uid);
            return;
        };
        let _ = rune::task::spawn("watchman-uma-undo", move || {
            let res = watchman_engine::undo_personal_action(&action_id);
            handle.update_if(move |s, _| {
                s.uma.busy_card_ids.remove(&card_uid);
                match res {
                    Ok(status) => {
                        if let Some(c) = s.uma.feed_cards.iter_mut().find(|x| x.id == card_uid) {
                            c.status = status;
                            c.undo_until_unix = None;
                        }
                    }
                    Err(e) => {
                        s.uma.card_errors.insert(card_uid, e);
                    }
                }
                true
            });
        });
    }

    pub fn uma_promote_autonomy(&mut self, id: String, connector: String, contact_key: String, accept: bool) {
        self.uma.busy_card_ids.insert(id.clone());
        let Some(handle) = self.app_handle.clone() else {
            self.uma.busy_card_ids.remove(&id);
            return;
        };
        let _ = rune::task::spawn("watchman-uma-autonomy", move || {
            let res = watchman_engine::promote_personal_autonomy(&connector, &contact_key, accept);
            handle.update_if(move |s, _| {
                s.uma.busy_card_ids.remove(&id);
                if res.is_ok() {
                    s.uma.earned_autonomy.retain(|x| x.id != id);
                }
                true
            });
        });
    }

    pub fn uma_toggle_listen(&mut self, card_id: String, summary: String) {
        if self.uma.playing_audio_card_id.as_deref() == Some(card_id.as_str()) {
            watchman_engine::stop_speaking_now();
            self.uma.playing_audio_card_id = None;
            return;
        }
        watchman_engine::stop_speaking_now();
        self.uma.playing_audio_card_id = Some(card_id.clone());
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-uma-speak", move || {
            // Speak the card's prepared voice summary directly (1:1 `cardAudio.ts` — never
            // re-summarize or chop to 60 words via LLM, so Listen reads the full briefing summary!).
            let spoken = watchman_engine::clean_speakable_text(&summary);
            if !spoken.is_empty() {
                let _ = watchman_engine::speak_text_blocking(&spoken, None);
            }
            handle.update_if(move |s, _| {
                if s.uma.playing_audio_card_id.as_deref() == Some(card_id.as_str()) {
                    s.uma.playing_audio_card_id = None;
                }
                true
            });
        });
    }

    /// Launches an inline Computer Use run inside the unified Chat stream (or gates behind
    /// `ComputerUseConfirmBanner` when irreversible or hard-denied).
    pub fn uma_dispatch_computer_use(&mut self, prompt: String, bypass_safety: bool) {
        let now_unix = watchman_engine::current_unix_ms() / 1000;
        let run_id = format!("cu-{}", self.next_id);
        self.next_id += 1;

        let safety = watchman_engine::evaluate_computer_use_safety(&prompt);
        if safety.hard_denied {
            self.uma.pending_cu_confirm = Some(PendingCuConfirm {
                run_id: run_id.clone(),
                prompt: prompt.clone(),
                verdict: safety.clone(),
                created_at_secs: now_unix,
                expires_at_unix: 0,
            });
            let blocked_line = format!("Blocked for safety: {}", safety.reason);
            self.uma.cu_runs.push(ComputerUseRunCard {
                id: run_id,
                prompt,
                created_at_unix: now_unix,
                status: CuRunStatus::Stopped,
                safety: Some(safety.clone()),
                steps: vec![ComputerUseStepResult {
                    tool: safety.tool,
                    target: safety.label,
                    ok: false,
                    output: safety.reason,
                    reversible_note: None,
                }],
                reversible_note: None,
            });
            self.speak_reply_if_enabled_for(super::VoiceScope::Chat, &blocked_line);
            return;
        }

        if !bypass_safety && safety.needs_confirm {
            let timeout_s = i64::from(if safety.timeout_secs > 0 {
                safety.timeout_secs
            } else {
                25
            });
            self.uma.pending_cu_confirm = Some(PendingCuConfirm {
                run_id: run_id.clone(),
                prompt: prompt.clone(),
                verdict: safety.clone(),
                created_at_secs: now_unix,
                expires_at_unix: now_unix + timeout_s,
            });
            let confirm_line = format!("Please confirm before I proceed: {}", safety.reason);
            self.uma.cu_runs.push(ComputerUseRunCard {
                id: run_id,
                prompt,
                created_at_unix: now_unix,
                status: CuRunStatus::WaitingConfirm,
                safety: Some(safety),
                steps: Vec::new(),
                reversible_note: None,
            });
            self.speak_reply_if_enabled_for(super::VoiceScope::Chat, &confirm_line);
            return;
        }

        self.uma.cu_runs.push(ComputerUseRunCard {
            id: run_id.clone(),
            prompt: prompt.clone(),
            created_at_unix: now_unix,
            status: CuRunStatus::Running,
            safety: None,
            steps: Vec::new(),
            reversible_note: None,
        });
        self.uma_execute_cu_run(run_id, prompt);
    }

    pub fn uma_resolve_cu_confirm(&mut self, approved: bool) {
        let Some(pending) = self.uma.pending_cu_confirm.take() else {
            return;
        };
        if !approved || pending.verdict.hard_denied {
            if let Some(run) = self.uma.cu_runs.iter_mut().find(|r| r.id == pending.run_id) {
                run.status = CuRunStatus::Stopped;
                if run.steps.is_empty() {
                    run.steps.push(ComputerUseStepResult {
                        tool: pending.verdict.tool,
                        target: pending.verdict.label,
                        ok: false,
                        output: if pending.verdict.hard_denied {
                            pending.verdict.reason
                        } else {
                            "Cancelled by user at safety gate.".into()
                        },
                        reversible_note: None,
                    });
                }
            }
            return;
        }
        if let Some(run) = self.uma.cu_runs.iter_mut().find(|r| r.id == pending.run_id) {
            run.status = CuRunStatus::Running;
        }
        self.uma_execute_cu_run(pending.run_id, pending.prompt);
    }

    fn uma_execute_cu_run(&mut self, run_id: String, prompt: String) {
        let Some(handle) = self.app_handle.clone() else {
            if let Some(run) = self.uma.cu_runs.iter_mut().find(|r| r.id == run_id) {
                run.status = CuRunStatus::Verified;
                run.steps.push(ComputerUseStepResult {
                    tool: "incu_action".into(),
                    target: prompt,
                    ok: true,
                    output: "Dispatched to incu :9189".into(),
                    reversible_note: Some("Reversible action".into()),
                });
            }
            return;
        };
        let _ = rune::task::spawn("watchman-uma-cu-run", move || {
            let _ = watchman_engine::ensure_incu_running();
            let steps = watchman_engine::agents::computer_use::execute_computer_use_prompt_with_run(
                &run_id, &prompt,
            );
            let needs_llm = steps.len() == 1 && steps[0].tool == "needs_llm_cu";
            if needs_llm {
                handle.update_if(move |s, _| {
                    s.uma.cu_runs.retain(|r| r.id != run_id);
                    super::chat_prompt::dispatch_chat_llm_turn(s, prompt, true);
                    true
                });
                return;
            }
            let all_ok = !steps.is_empty() && steps.iter().all(|st| st.ok);
            let rev = steps.iter().find_map(|st| st.reversible_note.clone());
            let spoken_summary = if all_ok {
                steps
                    .last()
                    .map(|st| {
                        if let Some(ref note) = st.reversible_note
                            && !note.trim().is_empty()
                        {
                            format!("Done. {note}.")
                        } else if !st.target.trim().is_empty() {
                            format!("Done. {}.", st.target)
                        } else {
                            "Done.".to_string()
                        }
                    })
                    .unwrap_or_else(|| "Done.".to_string())
            } else {
                let err = steps
                    .iter()
                    .find(|st| !st.ok)
                    .map(|st| st.output.as_str())
                    .unwrap_or("the desktop service did not respond");
                format!("I couldn't finish that desktop action: {err}")
            };
            handle.update_if(move |s, _| {
                if let Some(run) = s.uma.cu_runs.iter_mut().find(|r| r.id == run_id) {
                    if run.status != CuRunStatus::Stopped {
                        run.status = if all_ok {
                            CuRunStatus::Verified
                        } else {
                            CuRunStatus::Failed
                        };
                    }
                    run.reversible_note = rev;
                    run.steps = steps;
                }
                s.speak_reply_if_enabled_for(super::VoiceScope::Chat, &spoken_summary);
                true
            });
        });
    }

    pub fn uma_stop_cu_run(&mut self, run_id: String) {
        if let Some(run) = self.uma.cu_runs.iter_mut().find(|r| r.id == run_id) {
            run.status = CuRunStatus::Stopped;
        }
        if self
            .uma
            .pending_cu_confirm
            .as_ref()
            .is_some_and(|p| p.run_id == run_id)
        {
            self.uma.pending_cu_confirm = None;
        }
        let _ = rune::task::spawn("watchman-incu-stop", move || {
            let _ = watchman_engine::incu_stop();
        });
    }

    pub fn uma_undo_cu_run(&mut self, run_id: String) {
        let target_lbl = self
            .uma
            .cu_runs
            .iter()
            .find(|r| r.id == run_id)
            .and_then(|r| r.reversible_note.clone())
            .unwrap_or_else(|| "Last desktop action".into());
        let Some(handle) = self.app_handle.clone() else {
            let outcome = watchman_engine::agents::computer_use::undo_last_incu_run(&run_id);
            if let Some(run) = self.uma.cu_runs.iter_mut().find(|r| r.id == run_id) {
                if outcome.ok {
                    run.status = CuRunStatus::Undone;
                }
                for msg in outcome.undone {
                    run.steps.push(ComputerUseStepResult {
                        tool: "undo".into(),
                        target: target_lbl.clone(),
                        ok: true,
                        output: msg,
                        reversible_note: None,
                    });
                }
                for err in outcome.errors {
                    run.steps.push(ComputerUseStepResult {
                        tool: "undo".into(),
                        target: target_lbl.clone(),
                        ok: false,
                        output: err,
                        reversible_note: None,
                    });
                }
            }
            return;
        };
        let run_id_bg = run_id.clone();
        let _ = rune::task::spawn("watchman-incu-undo", move || {
            let outcome = watchman_engine::agents::computer_use::undo_last_incu_run(&run_id_bg);
            handle.update_if(move |s, _| {
                if let Some(run) = s.uma.cu_runs.iter_mut().find(|r| r.id == run_id) {
                    if outcome.ok {
                        run.status = CuRunStatus::Undone;
                    }
                    for msg in &outcome.undone {
                        run.steps.push(ComputerUseStepResult {
                            tool: "undo".into(),
                            target: target_lbl.clone(),
                            ok: true,
                            output: msg.clone(),
                            reversible_note: None,
                        });
                    }
                    for err in &outcome.errors {
                        run.steps.push(ComputerUseStepResult {
                            tool: "undo".into(),
                            target: target_lbl.clone(),
                            ok: false,
                            output: err.clone(),
                            reversible_note: None,
                        });
                    }
                }
                if !outcome.ok && !outcome.errors.is_empty() {
                    s.push_notice(
                        NoticeKind::Warning,
                        "Desktop undo failed",
                        Some(outcome.errors.join(" · ")),
                        Some("incu"),
                    );
                } else if let Some(first) = outcome.undone.first() {
                    s.speak_reply_if_enabled_for(super::VoiceScope::Chat, first);
                }
                true
            });
        });
    }

    pub fn uma_prefill_and_send(&mut self, prompt: String) {
        self.chat_input = TextEdit::new(&prompt);
        self.navigate(Page::Chat);
        self.send_chat();
    }

    // ── Social Growth Copilot & Post Scheduler (`inagent :9186`) ─────────────

    pub fn uma_toggle_growth_drawer(&mut self) {
        let opening = self.uma.active_drawer != Some(UmaDrawer::Growth);
        self.uma.toggle_drawer(UmaDrawer::Growth);
        if opening {
            self.uma_load_social_growth(false);
        }
    }

    // Social Growth Copilot handlers moved to `state/social_growth.rs` to keep `uma_chat.rs` modular.

    // ── Chat User Profile Onboarding Strip (`ProfileCard`) ───────────────────

    /// Exact trigger predicate (`profileCardShown.ts`):
    /// Show directly above the Chat composer ONLY when user profile has NOT been saved yet,
    /// `!s.uma.profile_card_dismissed`, and current active chat thread has `messages.is_empty()`.
    pub fn uma_profile_card_shown(&self) -> bool {
        if self.uma.profile_card_dismissed {
            return false;
        }
        if !self.uma.user_profile.name.trim().is_empty() {
            return false;
        }
        if self.uma.feed_loading && !self.uma.feed_loaded {
            return false;
        }
        let msg_count = self
            .chat_threads
            .get(self.active_chat)
            .or_else(|| self.chat_threads.first())
            .map(|th| th.messages.len())
            .unwrap_or(0);
        msg_count == 0
    }

    pub fn uma_profile_dismiss(&mut self) {
        self.uma.profile_card_dismissed = true;
        self.uma.profile_error = None;
    }

    pub fn uma_profile_back(&mut self) {
        self.uma.profile_error = None;
        self.uma.profile_step = self.uma.profile_step.saturating_sub(1);
    }

    pub fn uma_profile_skip(&mut self) {
        self.uma.profile_error = None;
        if self.uma.profile_step + 1 < crate::pages::chat::profile_card::PROFILE_STEP_COUNT {
            self.uma.profile_step += 1;
        }
    }

    pub fn uma_profile_next_or_save(&mut self) {
        self.uma.profile_error = None;
        let step = self.uma.profile_step;
        if step == 0 && self.uma.profile_name_input.text.trim().is_empty() {
            self.uma.profile_error = Some("Please enter your name first.".into());
            return;
        }
        if step + 1 >= crate::pages::chat::profile_card::PROFILE_STEP_COUNT {
            self.uma_profile_finish();
            return;
        }
        self.uma.profile_step = step + 1;
    }

    pub fn uma_profile_finish(&mut self) {
        if self.uma.profile_saving {
            return;
        }
        let rec = UserProfileRecord {
            name: self.uma.profile_name_input.text.trim().to_string(),
            place: self.uma.profile_place_input.text.trim().to_string(),
            country: self.uma.profile_country_input.text.trim().to_string(),
            dob: self.uma.profile_dob_input.text.trim().to_string(),
            interests: watchman_engine::parse_interests_csv(
                &self.uma.profile_interests_input.text,
            ),
            job: self.uma.profile_job_input.text.trim().to_string(),
            updated_at_ms: None,
        };
        let errs = watchman_engine::validate_user_profile(&rec);
        if let Some(msg) = errs.get("name") {
            self.uma.profile_step = 0;
            self.uma.profile_error = Some(msg.clone());
            return;
        }
        if let Some((_, first)) = errs.into_iter().next() {
            self.uma.profile_error = Some(first);
            return;
        }

        self.uma.profile_error = None;
        let Some(handle) = self.app_handle.clone() else {
            self.uma.user_profile = rec;
            self.uma.user_profile_status = UserProfileStatus::Saved;
            self.uma.profile_step = 0;
            self.push_notice(
                NoticeKind::Success,
                "Profile saved",
                Some("Uma now knows your profile and synced your DNA.".into()),
                Some("profile"),
            );
            return;
        };

        self.uma.profile_saving = true;
        let _ = rune::task::spawn("watchman-uma-profile-save", move || {
            let res = watchman_engine::save_user_profile_typed(&rec);
            let dna_snap = if res.is_ok() {
                // Fire-and-forget DNA observer run + refresh snapshot so DNA fills immediately
                let _ = watchman_engine::trigger_dna_observe();
                watchman_engine::fetch_dna_snapshot_full().ok()
            } else {
                None
            };
            handle.update_if(move |s, _| {
                s.uma.profile_saving = false;
                match res {
                    Ok(resp) => {
                        s.uma.user_profile = resp.profile.clone();
                        s.uma.user_profile_status = resp.status;
                        s.uma.profile_step = 0;
                        s.uma.profile_error = None;
                        s.uma.profile_name_input = TextEdit::default();
                        s.uma.profile_place_input = TextEdit::default();
                        s.uma.profile_country_input = TextEdit::default();
                        s.uma.profile_job_input = TextEdit::default();
                        s.uma.profile_interests_input = TextEdit::default();
                        s.uma.profile_dob_input = TextEdit::default();
                        if !resp.line.is_empty() {
                            s.host.profile_summary = Some(resp.line.clone());
                        }
                        s.profile.apply_profile_response(resp);
                        if let Some(snap) = dna_snap {
                            s.dna.snapshot = snap;
                        } else {
                            s.refresh_dna_all();
                        }
                        s.push_notice(
                            NoticeKind::Success,
                            "Profile saved",
                            Some("Uma now knows your profile and synced your DNA.".into()),
                            Some("profile"),
                        );
                    }
                    Err(e) => {
                        s.uma.profile_error = Some(e);
                    }
                }
                true
            });
        });
    }
}

#[cfg(test)]
mod chat_day_tabs_tests {
    use super::*;

    /// Verifies closing a top-bar day tab (Today/Yesterday/older) never deletes the conversation
    /// from sidebar history and re-clicking it re-opens its top-bar tab cleanly.
    /// Topic: tests
    #[test]
    fn closing_chat_day_tab_preserves_history_and_reopens_cleanly() {
        // Verify calendar buckets and non-destructive tab close/reopen using struct literal init.
        assert_eq!(crate::state::chat_days::chat_day_bucket("2026-12-30", "2026-12-30"), "TODAY");
        assert_eq!(crate::state::chat_days::chat_day_bucket("2026-12-29", "2026-12-30"), "YESTERDAY");
        assert_eq!(crate::state::chat_days::chat_day_bucket("2026-12-26", "2026-12-30"), "PREVIOUS 7 DAYS");
        assert_eq!(crate::state::chat_days::chat_day_bucket("2026-12-10", "2026-12-30"), "PREVIOUS 30 DAYS");
        assert_eq!(crate::state::chat_days::chat_day_bucket("2026-10-01", "2026-12-30"), "EARLIER");

        let mut s = WatchmanState {
            chat_threads: vec![
                ChatThread {
                    id: "daily-2026-12-30".into(),
                    title: "Today · 2026-12-30".into(),
                    subtitle: "UMA Daily Stream".into(),
                    workspace_id: "personal".into(),
                    day_key: "2026-12-30".into(),
                    is_daily: true,
                    updated_at_unix: 200,
                    messages: Vec::new(),
                },
                ChatThread {
                    id: "daily-2026-12-29".into(),
                    title: "Yesterday · 2026-12-29".into(),
                    subtitle: "UMA Daily Stream".into(),
                    workspace_id: "personal".into(),
                    day_key: "2026-12-29".into(),
                    is_daily: true,
                    updated_at_unix: 100,
                    messages: Vec::new(),
                },
            ],
            active_chat: 1,
            ..WatchmanState::default()
        };
        s.uma.open_chat_tabs = vec!["daily-2026-12-30".into(), "daily-2026-12-29".into()];

        // Close Yesterday's top-bar tab -> removed from open tabs, preserved in sidebar history.
        s.close_chat_thread_tab("daily-2026-12-29");
        assert_eq!(s.chat_threads.len(), 2, "old day thread must NOT be deleted when tab closes");
        assert_eq!(s.uma.open_chat_tabs, vec!["daily-2026-12-30".to_string()]);
        assert_eq!(s.active_chat, 0);

        // Re-open Yesterday from sidebar -> adds back to open tabs and activates it.
        s.open_chat_thread_tab(1);
        assert_eq!(s.active_chat, 1);
        assert_eq!(
            s.uma.open_chat_tabs,
            vec!["daily-2026-12-30".to_string(), "daily-2026-12-29".to_string()]
        );
    }
}
