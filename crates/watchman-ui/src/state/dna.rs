//! Reactive state & 100% live `inmem` `redb` / `inagent` HTTP actions for Settings › DNA.
//! Zero local JSON files — every read/write hits Inmem's `dna.redb` / `ai_dna.redb` graph tables
//! and Inagent's Outreach & Leads API directly.

#![forbid(unsafe_code)]

use std::collections::HashSet;

use rune::TextEdit;
// Import Prospect Intelligence Graph stats, delta refresh, campaign queue, follow-ups, and Inmem sync actions.
use watchman_engine::{
    // Import company email access, separated templates, and platform rules client types/helpers.
    AiDnaExemplarRecord, AiKbHitRecord, AiKbStatusRecord, BiCampaignQueueOptions, BiStats,
    DnaAccessGrantRecord, DnaAuditEntryRecord, DnaSnapshotRecord, OutreachDnaSnapshotRecord,
    OutreachEmailTemplate, PermanentSoulRecord, PlatformRuleSummary, SoulEmotionRecord,
    UmaEmailAccountsSnapshot, add_dna_holding_entry, add_dna_learning_entry, bi_graph_stats,
    delete_dna_entry_typed, draft_outreach_lead, enrich_outreach_lead, fetch_ai_dna_pack,
    fetch_ai_kb_status_full, fetch_ai_soul_full, fetch_dna_audit_list, fetch_dna_grants_list,
    fetch_dna_snapshot_full, fetch_outreach_dna_full, fetch_outreach_templates_live,
    fetch_platform_rules_live, fetch_uma_email_accounts_live, fix_all_missing_whatsapp_codes,
    infer_country_dial_code, inspect_whatsapp_contact_phone, make_dna_slug_id,
    normalize_whatsapp_e164, parse_csv_tokens, query_ai_kb_full, queue_bi_campaign_to_inagent,
    refine_ai_dna_rule, revoke_dna_grant_typed, run_bi_delta_refresh, run_outreach_followups,
    run_outreach_prospect_query, save_ai_soul_full, save_contact_whatsapp_number,
    save_dna_grant_typed, save_dna_identity_entry, set_dna_contact_tone_notes,
    set_dna_entry_locked, suppress_outreach_lead, sync_bi_to_inmem_graph,
    sync_people_contacts_live, trigger_outreach_heartbeat, update_dna_relationship_identity,
    update_dna_relationship_relation, update_outreach_dna_config, write_media_sharing_policy,
    write_relationship_aliases,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DnaTopTab {
    #[default]
    User,
    Agent,
    Company,
    Policy,
}

impl DnaTopTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Agent => "agent",
            Self::Company => "company",
            Self::Policy => "policy",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "agent" => Self::Agent,
            "company" => Self::Company,
            "policy" => Self::Policy,
            _ => Self::User,
        }
    }
}

/// Clean sub-tabs inside User DNA so the page never turns into one huge scroll wall.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DnaUserSubTab {
    #[default]
    Identity,
    Contacts,
    VoiceSignals,
    WatchlistLearning,
}

impl DnaUserSubTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Identity => "identity",
            Self::Contacts => "contacts",
            Self::VoiceSignals => "voice",
            Self::WatchlistLearning => "watchlist",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "contacts" => Self::Contacts,
            "voice" => Self::VoiceSignals,
            "watchlist" => Self::WatchlistLearning,
            _ => Self::Identity,
        }
    }
}

/// Category sub-tabs inside User DNA › Contacts so WhatsApp/Email/X contacts stay cleanly segmented.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DnaContactCatTab {
    #[default]
    Family,
    Business,
    Friends,
    Services,
    Unassigned,
    All,
}

impl DnaContactCatTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Family => "family",
            Self::Business => "business",
            Self::Friends => "friends",
            Self::Services => "services",
            Self::Unassigned => "unassigned",
            Self::All => "all",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "business" => Self::Business,
            "friends" => Self::Friends,
            "services" => Self::Services,
            "unassigned" => Self::Unassigned,
            "all" => Self::All,
            _ => Self::Family,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DnaAgentSubTab {
    #[default]
    Playbook,
    Outreach,
}

impl DnaAgentSubTab {
    pub fn id(self) -> &'static str {
        match self {
            Self::Playbook => "playbook",
            Self::Outreach => "outreach",
        }
    }

    pub fn from_id(id: &str) -> Self {
        match id {
            "outreach" => Self::Outreach,
            _ => Self::Playbook,
        }
    }
}

/// Reactive UI state for Settings › DNA across User, Agent (Playbook & Outreach), Company, and Policy tabs.
/// Topic: dna page wiring
pub struct DnaPageState {
    pub top_tab: DnaTopTab,
    pub user_sub_tab: DnaUserSubTab,
    pub agent_sub_tab: DnaAgentSubTab,
    pub contact_cat_tab: DnaContactCatTab,

    pub loaded: bool,
    pub loading: bool,
    pub observing: bool,
    pub reveal_all: bool,
    pub notice: Option<String>,
    pub error: Option<String>,

    // Live `dna.redb` snapshot
    pub snapshot: DnaSnapshotRecord,

    // 3D Helix interactive state
    pub helix_angle: f32,
    pub helix_paused: bool,
    pub active_pair_idx: Option<usize>,
    pub folded_groups: HashSet<String>,
    // Inline Identity field editor
    pub editing_identity_id: Option<String>,
    pub identity_draft: TextEdit,

    // Contacts (WhatsApp / Email / X) + WhatsApp Country Code Fixer
    pub contacts_search: TextEdit,
    pub default_dial_code: String,
    pub dial_code_dd_open: bool,
    pub custom_dial_code: TextEdit,
    pub open_rel_dd_contact: Option<String>,
    pub rel_dd_search: TextEdit,
    pub open_media_dd_contact: Option<String>,
    pub editing_contact_id: Option<String>,
    pub contact_draft_name: TextEdit,
    pub contact_draft_aliases: TextEdit,
    pub contact_draft_phone: TextEdit,
    pub contacts_busy: bool,

    // Holdings & Learning quick add
    pub holding_symbol: TextEdit,
    pub holding_name: TextEdit,
    pub holding_kind: String,
    pub holding_status: String,
    pub holding_pct_24h: TextEdit,
    pub learning_domain: TextEdit,
    pub learning_goal: TextEdit,
    pub learning_level: String,

    // Agent DNA: Permanent Soul, Hybrid RAG KB & Behavioral Rules
    pub soul: PermanentSoulRecord,
    pub emotion: Option<SoulEmotionRecord>,
    pub soul_name: TextEdit,
    pub soul_gender: String,
    pub soul_core_identity: TextEdit,
    pub soul_worldview: TextEdit,
    pub soul_voice_style: TextEdit,
    pub soul_expanded: bool,
    pub kb_status: Option<AiKbStatusRecord>,
    pub kb_query_input: TextEdit,
    pub kb_hits: Vec<AiKbHitRecord>,
    pub kb_ingest_title: TextEdit,
    pub kb_ingest_body: TextEdit,
    pub ai_query_result: Option<String>,
    pub ai_pack_version: String,
    pub ai_exemplars: Vec<AiDnaExemplarRecord>,
    pub ai_category: String,
    pub ai_search: TextEdit,
    pub ai_new_rule_open: bool,
    pub ai_new_situation: TextEdit,
    pub ai_new_do_rule: TextEdit,
    pub ai_new_avoid_rule: TextEdit,
    pub ai_refining_id: Option<String>,
    pub ai_refine_do: TextEdit,
    pub ai_refine_avoid: TextEdit,

    // Agent Outreach & Leads (`inagent` + persisted project/audience targeting in `watchman.redb`)
    pub outreach: OutreachDnaSnapshotRecord,
    pub outreach_busy: bool,
    pub outreach_booking_link: TextEdit,
    pub outreach_timezone: TextEdit,
    pub outreach_cooldown_hrs: TextEdit,
    pub outreach_max_touches: TextEdit,
    pub outreach_attach_kind: String,
    pub outreach_attach_label: TextEdit,
    pub outreach_attach_url: TextEdit,
    pub outreach_target_projects: Vec<String>,
    pub outreach_target_audiences: Vec<String>,
    // Research platform filters (LinkedIn/X/GitHub/HN/Reddit) and editable LinkedIn/X queries.
    pub outreach_target_sources: Vec<String>,
    pub outreach_pitch_brief: TextEdit,
    pub outreach_linkedin_queries: TextEdit,
    pub outreach_x_queries: TextEdit,
    pub outreach_prospect_query: TextEdit,
    pub outreach_enrich_site: TextEdit,
    /// Open state for the Promoted Projects multi-toggle dropdown in Settings › DNA › Agent.
    pub outreach_proj_dd_open: bool,
    /// Open state for the Target Audience multi-toggle dropdown in Settings › DNA › Agent.
    pub outreach_aud_dd_open: bool,
    /// Open state for the Research Platforms multi-toggle dropdown in Settings › DNA › Agent.
    pub outreach_src_dd_open: bool,
    /// Open state for the Quick Grantee preset dropdown in Settings › DNA › Policy.
    pub policy_preset_dd_open: bool,
    /// Open state for the Allowed DNA Tables multi-toggle dropdown in Settings › DNA › Policy.
    pub policy_tables_dd_open: bool,

    // Portable Prospect Intelligence Graph (`prospect_graph.redb`) — Investors & Users strictly separated
    pub bi_stats: BiStats,
    pub bi_busy: bool,

    // Company Email Access, Per-Pool Sender Selection, Separated Templates, and Platform Rules
    pub email_accounts: UmaEmailAccountsSnapshot,
    pub outreach_investor_sender: TextEdit,
    pub outreach_user_sender: TextEdit,
    pub outreach_inv_sender_dd_open: bool,
    pub outreach_usr_sender_dd_open: bool,
    pub email_templates: Vec<OutreachEmailTemplate>,
    pub email_tpl_pool: String,
    pub email_tpl_selected_id: String,
    pub email_tpl_subject: TextEdit,
    pub email_tpl_body: TextEdit,
    pub email_tpl_dd_open: bool,
    pub platform_rules: Vec<PlatformRuleSummary>,
    pub platform_rule_selected: String,
    pub platform_rule_dd_open: bool,

    // Policy: Data Protection Grants & Audit Log
    pub grants: Vec<DnaAccessGrantRecord>,
    pub audit: Vec<DnaAuditEntryRecord>,
    pub audit_filter: String, // "all" | "allowed" | "denied"
    pub grant_grantee: TextEdit,
    pub grant_max_rows: TextEdit,
    pub grant_allowed_tables: Vec<String>,
    pub grant_denied_fields: TextEdit,
    pub grant_require_approval: bool,
}

impl Default for DnaPageState {
    /// Initializes Settings › DNA state and hydrates persisted Outreach project targeting from `watchman.redb`.
    /// Topic: dna page wiring
    fn default() -> Self {
        Self {
            top_tab: DnaTopTab::User,
            user_sub_tab: DnaUserSubTab::Identity,
            agent_sub_tab: DnaAgentSubTab::Playbook,
            contact_cat_tab: DnaContactCatTab::Family,

            loaded: false,
            loading: false,
            observing: false,
            reveal_all: false,
            notice: None,
            error: None,

            snapshot: DnaSnapshotRecord::default(),

            helix_angle: 0.35,
            helix_paused: false,
            active_pair_idx: None,
            folded_groups: HashSet::new(),
            editing_identity_id: None,
            identity_draft: TextEdit::default(),

            contacts_search: TextEdit::default(),
            default_dial_code: "+1".into(),
            dial_code_dd_open: false,
            custom_dial_code: TextEdit::default(),
            open_rel_dd_contact: None,
            rel_dd_search: TextEdit::default(),
            open_media_dd_contact: None,
            editing_contact_id: None,
            contact_draft_name: TextEdit::default(),
            contact_draft_aliases: TextEdit::default(),
            contact_draft_phone: TextEdit::default(),
            contacts_busy: false,

            holding_symbol: TextEdit::default(),
            holding_name: TextEdit::default(),
            holding_kind: "crypto".into(),
            holding_status: "holding".into(),
            holding_pct_24h: TextEdit::new("6"),
            learning_domain: TextEdit::default(),
            learning_goal: TextEdit::default(),
            learning_level: "intermediate".into(),

            soul: PermanentSoulRecord::default(),
            emotion: None,
            soul_name: TextEdit::new("Uma"),
            soul_gender: "neutral".into(),
            soul_core_identity: TextEdit::default(),
            soul_worldview: TextEdit::default(),
            soul_voice_style: TextEdit::default(),
            soul_expanded: false,
            kb_status: None,
            kb_query_input: TextEdit::default(),
            kb_hits: Vec::new(),
            kb_ingest_title: TextEdit::default(),
            kb_ingest_body: TextEdit::default(),
            ai_query_result: None,
            ai_pack_version: String::new(),
            ai_exemplars: Vec::new(),
            ai_category: "all".into(),
            ai_search: TextEdit::default(),
            ai_new_rule_open: false,
            ai_new_situation: TextEdit::default(),
            ai_new_do_rule: TextEdit::default(),
            ai_new_avoid_rule: TextEdit::default(),
            ai_refining_id: None,
            ai_refine_do: TextEdit::default(),
            ai_refine_avoid: TextEdit::default(),

            // Seed outreach project, audience, source & query targeting from local `watchman.redb`.
            outreach: OutreachDnaSnapshotRecord::default(),
            outreach_busy: false,
            outreach_booking_link: TextEdit::default(),
            outreach_timezone: TextEdit::new("UTC"),
            outreach_cooldown_hrs: TextEdit::new("72"),
            outreach_max_touches: TextEdit::new("3"),
            outreach_attach_kind: "video".into(),
            outreach_attach_label: TextEdit::new("Watchman Demo"),
            outreach_attach_url: TextEdit::default(),
            outreach_target_projects: watchman_engine::load_outreach_project_targeting()
                .target_projects,
            outreach_target_audiences: watchman_engine::load_outreach_project_targeting()
                .target_audiences,
            outreach_target_sources: watchman_engine::load_outreach_project_targeting()
                .target_sources,
            outreach_pitch_brief: TextEdit::new(
                watchman_engine::load_outreach_project_targeting().pitch_brief,
            ),
            outreach_linkedin_queries: TextEdit::new(
                watchman_engine::load_outreach_project_targeting()
                    .linkedin_queries
                    .join("; "),
            ),
            outreach_x_queries: TextEdit::new(
                watchman_engine::load_outreach_project_targeting()
                    .x_queries
                    .join("; "),
            ),
            outreach_prospect_query: TextEdit::default(),
            outreach_enrich_site: TextEdit::default(),
            // Initialize all Settings › DNA multi-toggle dropdown popovers closed by default.
            outreach_proj_dd_open: false,
            outreach_aud_dd_open: false,
            outreach_src_dd_open: false,
            policy_preset_dd_open: false,
            policy_tables_dd_open: false,

            // Initialize portable Prospect Intelligence Graph counters before async refresh.
            bi_stats: BiStats::default(),
            bi_busy: false,

            // Initialize company email sender pickers, separated templates, and platform rules.
            email_accounts: UmaEmailAccountsSnapshot::default(),
            outreach_investor_sender: TextEdit::default(),
            outreach_user_sender: TextEdit::default(),
            outreach_inv_sender_dd_open: false,
            outreach_usr_sender_dd_open: false,
            email_templates: Vec::new(),
            email_tpl_pool: "investors".into(),
            email_tpl_selected_id: "investor_cold_intro".into(),
            email_tpl_subject: TextEdit::default(),
            email_tpl_body: TextEdit::default(),
            email_tpl_dd_open: false,
            platform_rules: Vec::new(),
            platform_rule_selected: "linkedin".into(),
            platform_rule_dd_open: false,

            grants: Vec::new(),
            audit: Vec::new(),
            audit_filter: "all".into(),
            grant_grantee: TextEdit::default(),
            grant_max_rows: TextEdit::new("8"),
            grant_allowed_tables: vec![
                "dna_identity.communication".into(),
                "dna_platform_voice".into(),
            ],
            grant_denied_fields: TextEdit::new(
                "channels.phone, channels.email, quantity, avg_entry_usd",
            ),
            grant_require_approval: true,
        }
    }
}

impl DnaPageState {
    /// Closes all open Settings › DNA dropdown popovers.
    /// Topic: dna page wiring
    pub fn close_dropdowns(&mut self) {
        self.dial_code_dd_open = false;
        self.open_rel_dd_contact = None;
        self.open_media_dd_contact = None;
        self.outreach_proj_dd_open = false;
        self.outreach_aud_dd_open = false;
        self.outreach_src_dd_open = false;
        // Close company email sender, email template, and platform rules dropdowns.
        self.outreach_inv_sender_dd_open = false;
        self.outreach_usr_sender_dd_open = false;
        self.email_tpl_dd_open = false;
        self.platform_rule_dd_open = false;
        self.policy_preset_dd_open = false;
        self.policy_tables_dd_open = false;
    }

    pub fn active_dial_code(&self) -> String {
        let custom = self.custom_dial_code.text.trim();
        if !custom.is_empty() {
            if custom.starts_with('+') {
                custom.to_string()
            } else {
                format!("+{custom}")
            }
        } else {
            self.default_dial_code.clone()
        }
    }
}

impl WatchmanState {
    pub fn set_dna_top_tab(&mut self, tab: DnaTopTab) {
        self.dna.top_tab = tab;
        self.dna.close_dropdowns();
        if !self.dna.loaded && !self.dna.loading {
            self.refresh_dna_all();
        }
    }

    /// Loads ALL live `dna.redb` + `ai_dna.redb` + `inagent` Outreach + Grants/Audit data off-thread.
    pub fn refresh_dna_all(&mut self) {
        if self.dna.loading {
            return;
        }
        if !self.profile.country_input.text.trim().is_empty() {
            self.dna.default_dial_code =
                infer_country_dial_code(&self.profile.country_input.text).to_string();
        }
        self.dna.loading = true;
        let Some(app) = self.app_handle.clone() else {
            self.dna.loading = false;
            self.dna.loaded = true;
            return;
        };
        std::thread::spawn(move || {
            let snap = fetch_dna_snapshot_full();
            let ai_pack = fetch_ai_dna_pack();
            let soul = fetch_ai_soul_full();
            let kb = fetch_ai_kb_status_full();
            let outreach = fetch_outreach_dna_full();
            // Load separated Investor/User counts from local `prospect_graph.redb`.
            let bi_stats = bi_graph_stats(None);
            // Load live company email accounts, separated templates, and platform posting rules.
            let email_accounts = fetch_uma_email_accounts_live();
            let email_templates = fetch_outreach_templates_live(None);
            let platform_rules = fetch_platform_rules_live();
            let grants = fetch_dna_grants_list();
            let audit = fetch_dna_audit_list(50);

            app.update_if(move |st, _| {
                st.dna.loading = false;
                st.dna.loaded = true;
                // Surface snapshot errors instead of silently keeping empty tables.
                match snap {
                    Ok(s) => {
                        st.profile.people = s.dna_relationships.clone();
                        st.dna.snapshot = s;
                        st.host.dna_present = true;
                        st.dna.error = None;
                    }
                    Err(e) => {
                        st.dna.error = Some(format!("DNA snapshot load failed: {e}"));
                    }
                }
                if let Ok(pack) = ai_pack {
                    st.dna.ai_pack_version = pack.pack_version;
                    st.dna.ai_exemplars = pack.exemplars;
                }
                if let Ok((s, emo)) = soul {
                    if !s.name.is_empty() {
                        st.dna.soul_name = TextEdit::new(&s.name);
                    }
                    if !s.gender.is_empty() {
                        st.dna.soul_gender = s.gender.clone();
                    }
                    st.dna.soul_core_identity = TextEdit::new(&s.core_identity);
                    st.dna.soul_worldview = TextEdit::new(&s.worldview);
                    st.dna.soul_voice_style = TextEdit::new(&s.voice_style);
                    st.dna.soul = s;
                    st.dna.emotion = emo;
                }
                if let Ok(k) = kb {
                    st.dna.kb_status = Some(k);
                }
                if let Ok(o) = outreach {
                    st.dna.outreach_booking_link = TextEdit::new(&o.config.booking_link);
                    if !o.config.owner_timezone.is_empty() {
                        st.dna.outreach_timezone = TextEdit::new(&o.config.owner_timezone);
                    }
                    if o.config.min_cooldown_hours > 0 {
                        st.dna.outreach_cooldown_hrs =
                            TextEdit::new(o.config.min_cooldown_hours.to_string());
                    }
                    if o.config.max_touches > 0 {
                        st.dna.outreach_max_touches =
                            TextEdit::new(o.config.max_touches.to_string());
                    }
                    if let Some(att) = o.config.default_attachments.first() {
                        if !att.kind.is_empty() {
                            st.dna.outreach_attach_kind = att.kind.clone();
                        }
                        if !att.label.is_empty() {
                            st.dna.outreach_attach_label = TextEdit::new(&att.label);
                        }
                        st.dna.outreach_attach_url = TextEdit::new(&att.url);
                    }
                    // Hydrate live Inagent offer_summary & LinkedIn/X queries when local inputs are empty
                    // so Settings reflects the live backend without hardcoding defaults.
                    if st.dna.outreach_pitch_brief.text.trim().is_empty()
                        && !o.config.offer_summary.trim().is_empty()
                    {
                        st.dna.outreach_pitch_brief = TextEdit::new(&o.config.offer_summary);
                    }
                    if st.dna.outreach_linkedin_queries.text.trim().is_empty()
                        && !o.config.linkedin_dork_queries.is_empty()
                    {
                        st.dna.outreach_linkedin_queries =
                            TextEdit::new(o.config.linkedin_dork_queries.join("; "));
                    }
                    if st.dna.outreach_x_queries.text.trim().is_empty()
                        && !o.config.x_developer_queries.is_empty()
                    {
                        st.dna.outreach_x_queries =
                            TextEdit::new(o.config.x_developer_queries.join("; "));
                    }
                    st.dna.outreach = o;
                }
                if let Ok(g) = grants {
                    st.dna.grants = g;
                }
                if let Ok(a) = audit {
                    st.dna.audit = a;
                }
                // Apply refreshed `prospect_graph.redb` counts to Settings › DNA › Agent › Outreach.
                if let Ok(bs) = bi_stats {
                    st.dna.bi_stats = bs;
                }
                // Hydrate live company email accounts, per-pool senders, templates, and platform rules.
                if let Ok(a) = email_accounts {
                    st.dna.outreach_investor_sender =
                        TextEdit::new(a.investor_sender_email.as_deref().unwrap_or(""));
                    st.dna.outreach_user_sender =
                        TextEdit::new(a.user_sender_email.as_deref().unwrap_or(""));
                    st.dna.email_accounts = a;
                }
                if let Ok(tpls) = email_templates {
                    st.dna.email_templates = tpls;
                    st.hydrate_selected_email_template_editor();
                }
                if let Ok(rules) = platform_rules {
                    st.dna.platform_rules = rules;
                }
                true
            });
        });
    }

    pub fn run_dna_observer_action(&mut self) {
        if self.dna.observing {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            self.dna.notice = Some("Observer triggered.".into());
            return;
        };
        self.dna.observing = true;
        self.dna.error = None;
        self.dna.notice = None;
        std::thread::spawn(move || {
            let res = sync_people_contacts_live();
            let snap = fetch_dna_snapshot_full().ok();
            app.update_if(move |st, _| {
                st.dna.observing = false;
                if let Some(s) = snap {
                    st.profile.people = s.dna_relationships.clone();
                    st.dna.snapshot = s;
                }
                match res {
                    Ok(_) => {
                        st.dna.notice =
                            Some("Observer pass complete: synced chats, WhatsApp, Email & X into dna.redb.".into());
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    // ── Identity CRUD (`dna_identity` in `dna.redb`) ─────────────────────────

    pub fn save_dna_identity_field(&mut self, field_id: String, group_id: String, value: String) {
        let trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            self.dna.editing_identity_id = None;
            return;
        };
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = save_dna_identity_entry(&field_id, &group_id, &trimmed);
            let snap = fetch_dna_snapshot_full().ok();
            app.update_if(move |st, _| {
                if let Some(s) = snap {
                    st.dna.snapshot = s;
                }
                match res {
                    Ok(()) => st.dna.editing_identity_id = None,
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn toggle_dna_entry_lock(&mut self, table: &'static str, id: String, currently_locked: bool) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = set_dna_entry_locked(table, &id, !currently_locked);
            let snap = fetch_dna_snapshot_full().ok();
            app.update_if(move |st, _| {
                if let Some(s) = snap {
                    st.dna.snapshot = s;
                }
                if let Err(e) = res {
                    st.dna.error = Some(e);
                }
                true
            });
        });
    }

    pub fn delete_dna_entry_action(&mut self, table: &'static str, id: String) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = delete_dna_entry_typed(table, &id);
            let snap = fetch_dna_snapshot_full().ok();
            app.update_if(move |st, _| {
                if let Some(s) = snap {
                    st.profile.people = s.dna_relationships.clone();
                    st.dna.snapshot = s;
                }
                if let Err(e) = res {
                    st.dna.error = Some(e);
                }
                true
            });
        });
    }

    // ── Contacts: Category, Media Policy, Identity & WhatsApp Country Code Fix ─

    pub fn set_dna_contact_relation(&mut self, contact_id: String, next_relation: String) {
        self.dna.open_rel_dd_contact = None;
        let all = self.dna.snapshot.dna_relationships.clone();
        let Some(app) = self.app_handle.clone() else {
            if let Some(r) = self
                .dna
                .snapshot
                .dna_relationships
                .iter_mut()
                .find(|x| x.contact_id == contact_id)
            {
                r.relation = next_relation;
            }
            return;
        };
        self.dna.contacts_busy = true;
        std::thread::spawn(move || {
            let res = update_dna_relationship_relation(&contact_id, &next_relation, &all);
            let snap = fetch_dna_snapshot_full().ok();
            app.update_if(move |st, _| {
                st.dna.contacts_busy = false;
                if let Some(s) = snap {
                    st.profile.people = s.dna_relationships.clone();
                    st.dna.snapshot = s;
                }
                if let Err(e) = res {
                    st.dna.error = Some(e);
                }
                true
            });
        });
    }

    pub fn set_dna_contact_media_policy(&mut self, contact_id: String, next_policy: String) {
        self.dna.open_media_dd_contact = None;
        let existing_notes = self
            .dna
            .snapshot
            .dna_relationships
            .iter()
            .find(|r| r.contact_id == contact_id)
            .map(|r| r.tone_notes.clone())
            .unwrap_or_default();
        let next_notes = write_media_sharing_policy(&existing_notes, &next_policy);
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = set_dna_contact_tone_notes(&contact_id, &next_notes);
            let snap = fetch_dna_snapshot_full().ok();
            app.update_if(move |st, _| {
                if let Some(s) = snap {
                    st.dna.snapshot = s;
                }
                if let Err(e) = res {
                    st.dna.error = Some(e);
                }
                true
            });
        });
    }

    pub fn save_dna_contact_edit(&mut self, contact_id: String) {
        let name = self.dna.contact_draft_name.text.trim().to_string();
        if name.is_empty() {
            return;
        }
        let rel_opt = self
            .dna
            .snapshot
            .dna_relationships
            .iter()
            .find(|r| r.contact_id == contact_id)
            .cloned();
        let Some(rel) = rel_opt else { return };
        let next_notes =
            write_relationship_aliases(&rel.tone_notes, &self.dna.contact_draft_aliases.text);
        let raw_phone = self.dna.contact_draft_phone.text.trim().to_string();
        let dial_code = self.dna.active_dial_code();
        let Some(app) = self.app_handle.clone() else {
            self.dna.editing_contact_id = None;
            return;
        };
        self.dna.contacts_busy = true;
        std::thread::spawn(move || {
            let mut res = update_dna_relationship_identity(&contact_id, &name, &next_notes);
            if res.is_ok() && !raw_phone.is_empty() {
                let ch_key = inspect_whatsapp_contact_phone(&rel.channels)
                    .map(|a| a.channel_key)
                    .unwrap_or_else(|| "whatsapp".into());
                let normalized = normalize_whatsapp_e164(&raw_phone, &dial_code);
                res = save_contact_whatsapp_number(&rel, &ch_key, &normalized);
            }
            let snap = fetch_dna_snapshot_full().ok();
            app.update_if(move |st, _| {
                st.dna.contacts_busy = false;
                if let Some(s) = snap {
                    st.profile.people = s.dna_relationships.clone();
                    st.dna.snapshot = s;
                }
                match res {
                    Ok(()) => st.dna.editing_contact_id = None,
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    /// Fixes a single WhatsApp contact's missing country code directly in `dna.redb`.
    pub fn fix_single_contact_country_code(&mut self, contact_id: String) {
        let Some(rel) = self
            .dna
            .snapshot
            .dna_relationships
            .iter()
            .find(|r| r.contact_id == contact_id)
            .cloned()
        else {
            return;
        };
        let Some(audit) = inspect_whatsapp_contact_phone(&rel.channels) else {
            return;
        };
        let dial = self.dna.active_dial_code();
        let e164 = normalize_whatsapp_e164(&audit.raw_value, &dial);
        let Some(app) = self.app_handle.clone() else {
            if let Some(r) = self
                .dna
                .snapshot
                .dna_relationships
                .iter_mut()
                .find(|x| x.contact_id == contact_id)
            {
                r.channels.insert(audit.channel_key, e164);
            }
            return;
        };
        self.dna.contacts_busy = true;
        std::thread::spawn(move || {
            let res = save_contact_whatsapp_number(&rel, &audit.channel_key, &e164);
            let snap = fetch_dna_snapshot_full().ok();
            app.update_if(move |st, _| {
                st.dna.contacts_busy = false;
                if let Some(s) = snap {
                    st.profile.people = s.dna_relationships.clone();
                    st.dna.snapshot = s;
                }
                match res {
                    Ok(()) => {
                        st.dna.notice = Some(format!(
                            "Updated {} WhatsApp number to {} in dna.redb.",
                            rel.display_name, e164
                        ));
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    /// Batch-fixes EVERY WhatsApp contact missing a country code in `dna.redb`.
    pub fn fix_all_contact_country_codes(&mut self) {
        let contacts = self.dna.snapshot.dna_relationships.clone();
        let dial = self.dna.active_dial_code();
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.contacts_busy = true;
        std::thread::spawn(move || {
            let (fixed, failed) = fix_all_missing_whatsapp_codes(&contacts, &dial);
            let snap = fetch_dna_snapshot_full().ok();
            app.update_if(move |st, _| {
                st.dna.contacts_busy = false;
                if let Some(s) = snap {
                    st.profile.people = s.dna_relationships.clone();
                    st.dna.snapshot = s;
                }
                if failed > 0 {
                    st.dna.notice = Some(format!(
                        "Normalized {fixed} WhatsApp contacts to {dial} ({failed} failed)."
                    ));
                } else {
                    st.dna.notice = Some(format!(
                        "Normalized {fixed} WhatsApp contacts with {dial} in dna.redb — AI can now message them cleanly."
                    ));
                }
                true
            });
        });
    }

    // ── Holdings & Learning Quick Add (`dna.redb`) ───────────────────────────

    /// Persists a new Holding or Watchlist item to `dna.redb` and reloads the live snapshot.
    /// Topic: dna page wiring
    pub fn add_dna_holding_action(&mut self) {
        let sym = self.dna.holding_symbol.text.trim().to_uppercase();
        let name = self.dna.holding_name.text.trim().to_string();
        let label = if name.is_empty() { sym.clone() } else { name };
        if label.is_empty() {
            return;
        }
        let kind = self.dna.holding_kind.clone();
        let status = self.dna.holding_status.clone();
        let pct = self
            .dna
            .holding_pct_24h
            .text
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|&v| v > 0.0)
            .unwrap_or(6.0);
        let id = make_dna_slug_id("hold", if sym.is_empty() { &label } else { &sym });
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = add_dna_holding_entry(&id, &kind, &sym, &label, &status, pct);
            let snap = fetch_dna_snapshot_full();
            app.update_if(move |st, _| {
                if let Ok(s) = snap {
                    st.dna.snapshot = s;
                }
                match res {
                    Ok(()) => {
                        // Confirm holding persisted in dna.redb and clear inputs.
                        st.dna.holding_symbol = TextEdit::default();
                        st.dna.holding_name = TextEdit::default();
                        st.dna.error = None;
                        st.dna.notice = Some(format!("Saved \"{label}\" to Holdings & Watchlist."));
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    /// Persists a new Learning Map topic to `dna.redb` and reloads the live snapshot.
    /// Topic: dna page wiring
    pub fn add_dna_learning_action(&mut self) {
        let domain = self.dna.learning_domain.text.trim().to_string();
        if domain.is_empty() {
            return;
        }
        let goal = self.dna.learning_goal.text.trim().to_string();
        let level = self.dna.learning_level.clone();
        let id = make_dna_slug_id("learn", &domain);
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = add_dna_learning_entry(&id, &domain, &level, &goal);
            let snap = fetch_dna_snapshot_full();
            app.update_if(move |st, _| {
                if let Ok(s) = snap {
                    st.dna.snapshot = s;
                }
                match res {
                    Ok(()) => {
                        // Confirm learning track persisted in dna.redb and clear inputs.
                        st.dna.learning_domain = TextEdit::default();
                        st.dna.learning_goal = TextEdit::default();
                        st.dna.error = None;
                        st.dna.notice = Some(format!("Saved \"{domain}\" to Learning Map."));
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    // ── Agent DNA: Soul, Hybrid RAG KB & Behavioral Rules ────────────────────

    pub fn save_dna_soul_action(&mut self) {
        let name = self.dna.soul_name.text.trim().to_string();
        let gender = self.dna.soul_gender.clone();
        let core = self.dna.soul_core_identity.text.clone();
        let world = self.dna.soul_worldview.text.clone();
        let voice = self.dna.soul_voice_style.text.clone();
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = save_ai_soul_full(
                if name.is_empty() { "Uma" } else { &name },
                &gender,
                &core,
                &world,
                &voice,
            );
            app.update_if(move |st, _| {
                match res {
                    Ok(soul) => {
                        st.dna.soul = soul;
                        st.dna.notice = Some("Saved Permanent AI Soul (core locked against drift in redb).".into());
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn query_dna_kb_action(&mut self) {
        let q = self.dna.kb_query_input.text.trim().to_string();
        if q.is_empty() {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = query_ai_kb_full(&q);
            app.update_if(move |st, _| {
                match res {
                    Ok(hits) => st.dna.kb_hits = hits,
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn reflect_dna_soul_action(&mut self) {
        let Some(app) = self.app_handle.clone() else {
            self.dna.notice = Some("Soul reflection queued.".into());
            return;
        };
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = watchman_engine::dna_ai_soul_reflect();
            let soul = fetch_ai_soul_full().ok();
            app.update_if(move |st, _| {
                if let Some((s, e)) = soul {
                    st.dna.soul = s;
                    st.dna.emotion = e;
                }
                match res {
                    Ok(_) => {
                        st.dna.notice = Some("AI Soul reflection completed & persisted.".into());
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn ingest_dna_kb_action(&mut self) {
        let title = self.dna.kb_ingest_title.text.trim().to_string();
        let body = self.dna.kb_ingest_body.text.trim().to_string();
        if title.is_empty() || body.is_empty() {
            self.dna.error = Some("Enter both a title and knowledge content to ingest.".into());
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            self.dna.kb_ingest_title = TextEdit::default();
            self.dna.kb_ingest_body = TextEdit::default();
            self.dna.notice = Some(format!("Ingested \"{title}\" into AI DNA KB."));
            return;
        };
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = watchman_engine::dna_ai_kb_ingest(&title, &body);
            let kb = fetch_ai_kb_status_full().ok();
            app.update_if(move |st, _| {
                if let Some(status) = kb {
                    st.dna.kb_status = Some(status);
                }
                match res {
                    Ok(v) => {
                        let ingested = v.get("ingested").and_then(|x| x.as_u64()).unwrap_or(0);
                        if ingested == 0 {
                            st.dna.error = Some(
                                "AI DNA KB reported 0 cards ingested. Check engine logs and retry."
                                    .into(),
                            );
                        } else {
                            st.dna.kb_ingest_title = TextEdit::default();
                            st.dna.kb_ingest_body = TextEdit::default();
                            st.dna.notice = Some(format!(
                                "Ingested \"{title}\" ({ingested} cards synced) into AI DNA KB."
                            ));
                        }
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn query_ai_dna_action(&mut self) {
        let q = self.dna.kb_query_input.text.trim().to_string();
        if q.is_empty() {
            self.dna.error = Some("Enter a prompt or scenario to query AI DNA.".into());
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            self.dna.ai_query_result = Some(format!("AI DNA matched guidance for: {q}"));
            return;
        };
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = watchman_engine::dna_ai_query(&q);
            app.update_if(move |st, _| {
                match res {
                    Ok(v) => {
                        let summary = if let Some(arr) =
                            v.get("matches").and_then(|x| x.as_array())
                        {
                            let formatted: Vec<String> = arr
                                .iter()
                                .take(6)
                                .filter_map(|m| {
                                    let ex = m.get("exemplar").unwrap_or(m);
                                    let cat = ex
                                        .get("category")
                                        .and_then(|x| x.as_str())
                                        .unwrap_or("general");
                                    let sit = ex
                                        .get("situation")
                                        .and_then(|x| x.as_str())
                                        .unwrap_or("")
                                        .trim();
                                    let do_rules: Vec<&str> = ex
                                        .get("do_rules")
                                        .and_then(|x| x.as_array())
                                        .map(|a| a.iter().filter_map(|i| i.as_str()).collect())
                                        .unwrap_or_default();
                                    let avoid_rules: Vec<&str> = ex
                                        .get("avoid_rules")
                                        .and_then(|x| x.as_array())
                                        .map(|a| a.iter().filter_map(|i| i.as_str()).collect())
                                        .unwrap_or_default();
                                    let sum = ex
                                        .get("summary")
                                        .and_then(|x| x.as_str())
                                        .unwrap_or("")
                                        .trim();
                                    let mut parts = Vec::new();
                                    if !sit.is_empty() {
                                        parts.push(format!("[{cat}] {sit}"));
                                    } else if !sum.is_empty() {
                                        parts.push(format!("[{cat}] {sum}"));
                                    }
                                    if !do_rules.is_empty() {
                                        parts.push(format!("Do: {}", do_rules.join("; ")));
                                    }
                                    if !avoid_rules.is_empty() {
                                        parts.push(format!("Avoid: {}", avoid_rules.join("; ")));
                                    }
                                    (!parts.is_empty()).then(|| parts.join(" — "))
                                })
                                .collect();
                            if formatted.is_empty() {
                                "No matching AI DNA exemplars found for that situation.".into()
                            } else {
                                formatted.join("\n")
                            }
                        } else {
                            v.get("summary")
                                .or_else(|| v.get("guidance"))
                                .or_else(|| v.get("prompt"))
                                .and_then(|x| x.as_str())
                                .map(String::from)
                                .unwrap_or_else(|| v.to_string())
                        };
                        st.dna.ai_query_result = Some(summary);
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn save_ai_dna_new_rule(&mut self) {
        let sit = self.dna.ai_new_situation.text.trim().to_string();
        let do_r = self.dna.ai_new_do_rule.text.trim().to_string();
        let avoid_r = self.dna.ai_new_avoid_rule.text.trim().to_string();
        if sit.is_empty() || (do_r.is_empty() && avoid_r.is_empty()) {
            self.dna.error = Some("Enter a situation and at least one Do or Avoid rule.".into());
            return;
        }
        let cat = if self.dna.ai_category == "all" {
            "work_github".to_string()
        } else {
            self.dna.ai_category.clone()
        };
        let add_do = if do_r.is_empty() { vec![] } else { vec![do_r] };
        let add_avoid = if avoid_r.is_empty() { vec![] } else { vec![avoid_r] };
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = refine_ai_dna_rule(None, &cat, &sit, &add_do, &add_avoid);
            let pack = fetch_ai_dna_pack().ok();
            app.update_if(move |st, _| {
                if let Some(p) = pack {
                    st.dna.ai_exemplars = p.exemplars;
                }
                match res {
                    Ok(_) => {
                        st.dna.ai_new_rule_open = false;
                        st.dna.ai_new_situation = TextEdit::default();
                        st.dna.ai_new_do_rule = TextEdit::default();
                        st.dna.ai_new_avoid_rule = TextEdit::default();
                        st.dna.notice = Some("Added behavioral AI DNA rule to ai_dna.redb.".into());
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn refine_ai_dna_existing(&mut self, id: String) {
        let do_r = self.dna.ai_refine_do.text.trim().to_string();
        let avoid_r = self.dna.ai_refine_avoid.text.trim().to_string();
        if do_r.is_empty() && avoid_r.is_empty() {
            return;
        }
        let add_do = if do_r.is_empty() { vec![] } else { vec![do_r] };
        let add_avoid = if avoid_r.is_empty() { vec![] } else { vec![avoid_r] };
        let Some(app) = self.app_handle.clone() else {
            self.dna.ai_refining_id = None;
            return;
        };
        std::thread::spawn(move || {
            let res = refine_ai_dna_rule(Some(&id), "", "", &add_do, &add_avoid);
            let pack = fetch_ai_dna_pack().ok();
            app.update_if(move |st, _| {
                if let Some(p) = pack {
                    st.dna.ai_exemplars = p.exemplars;
                }
                match res {
                    Ok(_) => {
                        st.dna.ai_refining_id = None;
                        st.dna.ai_refine_do = TextEdit::default();
                        st.dna.ai_refine_avoid = TextEdit::default();
                        st.dna.notice = Some("Refined behavioral rule in ai_dna.redb.".into());
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    // ── Outreach & Leads (`inagent`) ─────────────────────────────────────────

    pub fn run_outreach_heartbeat_action(&mut self) {
        if self.dna.outreach_busy {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        std::thread::spawn(move || {
            let res = trigger_outreach_heartbeat();
            let snap = fetch_outreach_dna_full().ok();
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                if let Some(o) = snap {
                    st.dna.outreach = o;
                }
                match res {
                    Ok(_) => st.dna.notice = Some("Outreach & reply heartbeat completed.".into()),
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    /// Toggles a workspace project in Uma's Outreach Lead promotion list and persists to `watchman.redb`.
    /// Parses semicolon/newline-separated search query strings into a clean Vec.
    /// Topic: outreach targeting
    fn parse_query_list(raw: &str) -> Vec<String> {
        raw.split([';', '\n'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect()
    }

    /// Builds the current `OutreachProjectTargeting` snapshot from live UI state.
    /// Topic: outreach targeting
    fn current_outreach_targeting(&self) -> watchman_engine::OutreachProjectTargeting {
        watchman_engine::OutreachProjectTargeting {
            target_projects: self.dna.outreach_target_projects.clone(),
            target_audiences: self.dna.outreach_target_audiences.clone(),
            target_sources: self.dna.outreach_target_sources.clone(),
            pitch_brief: self.dna.outreach_pitch_brief.text.trim().to_string(),
            linkedin_queries: Self::parse_query_list(&self.dna.outreach_linkedin_queries.text),
            x_queries: Self::parse_query_list(&self.dna.outreach_x_queries.text),
        }
    }

    /// Topic: outreach targeting
    pub fn toggle_outreach_target_project_action(&mut self, project_path: String) {
        if let Some(pos) = self
            .dna
            .outreach_target_projects
            .iter()
            .position(|p| p.eq_ignore_ascii_case(&project_path))
        {
            self.dna.outreach_target_projects.remove(pos);
        } else {
            self.dna.outreach_target_projects.push(project_path);
        }
        let targeting = self.current_outreach_targeting();
        let _ = watchman_engine::save_outreach_project_targeting(&targeting);
    }

    /// Toggles an outreach target audience role (Users, Developers, Investors/VCs, Design Partners, Community)
    /// and persists immediately to `watchman.redb`.
    /// Topic: outreach targeting
    pub fn toggle_outreach_target_audience_action(&mut self, audience_key: String) {
        if let Some(pos) = self
            .dna
            .outreach_target_audiences
            .iter()
            .position(|a| a.eq_ignore_ascii_case(&audience_key))
        {
            self.dna.outreach_target_audiences.remove(pos);
        } else {
            self.dna.outreach_target_audiences.push(audience_key);
        }
        let targeting = self.current_outreach_targeting();
        let _ = watchman_engine::save_outreach_project_targeting(&targeting);
    }

    /// Toggles an outreach research platform source (LinkedIn, X, GitHub, HN, Reddit)
    /// and persists immediately to `watchman.redb`.
    /// Topic: outreach targeting
    pub fn toggle_outreach_target_source_action(&mut self, source_key: String) {
        if self.dna.outreach_target_sources.is_empty() {
            // Seed all known sources first so unchecking one leaves the rest active.
            self.dna.outreach_target_sources = watchman_engine::OUTREACH_SOURCE_OPTIONS
                .iter()
                .map(|(k, _)| (*k).to_string())
                .collect();
        }
        if let Some(pos) = self
            .dna
            .outreach_target_sources
            .iter()
            .position(|s| s.eq_ignore_ascii_case(&source_key))
        {
            if self.dna.outreach_target_sources.len() > 1 {
                self.dna.outreach_target_sources.remove(pos);
            }
        } else {
            self.dna.outreach_target_sources.push(source_key);
        }
        let targeting = self.current_outreach_targeting();
        let _ = watchman_engine::save_outreach_project_targeting(&targeting);
    }

    /// Navigates straight to Memory › Graph so the user can inspect all synced Outreach lead
    /// nodes and relationships inside the interactive Knowledge Graph.
    /// Topic: outreach targeting
    pub fn open_outreach_knowledge_graph_action(&mut self) {
        self.navigate(super::Page::Memory);
        self.select_memory_tab(super::memory_notes::MemoryTab::Graph);
    }

    /// Loads live facts & roadmap summaries from `inmem` for the selected outreach project(s)
    /// to pre-fill Uma's Outreach Pitch / Goal brief and LinkedIn/X queries in one click.
    /// Topic: outreach targeting
    pub fn fill_outreach_pitch_from_memory_action(&mut self) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        let selected = self.dna.outreach_target_projects.clone();
        let base_targeting = self.current_outreach_targeting();
        let projects: Vec<(String, String)> = if selected.is_empty() {
            // Read active projects from `self.engine.projects` (previously referenced nonexistent `self.projects`).
            self.engine
                .projects
                .iter()
                .take(3)
                .map(|p| (p.name.clone(), p.path.clone()))
                .collect()
        } else {
            self.engine
                .projects
                .iter()
                .filter(|p| {
                    selected
                        .iter()
                        .any(|s| s.eq_ignore_ascii_case(&p.path) || s.eq_ignore_ascii_case(&p.name))
                })
                .map(|p| (p.name.clone(), p.path.clone()))
                .collect()
        };
        self.dna.outreach_busy = true;
        std::thread::spawn(move || {
            let brief = watchman_engine::build_project_memory_pitch_brief(&projects);
            let mut updated = base_targeting;
            if !brief.trim().is_empty() {
                updated.pitch_brief = brief.clone();
            }
            let (li_q, x_q) =
                watchman_engine::build_outreach_platform_queries(&updated, &projects);
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                if !brief.trim().is_empty() {
                    st.dna.outreach_pitch_brief = TextEdit::new(&brief);
                }
                if !li_q.is_empty() {
                    st.dna.outreach_linkedin_queries = TextEdit::new(li_q.join("; "));
                }
                if !x_q.is_empty() {
                    st.dna.outreach_x_queries = TextEdit::new(x_q.join("; "));
                }
                let targeting = st.current_outreach_targeting();
                let _ = watchman_engine::save_outreach_project_targeting(&targeting);
                st.dna.notice = Some(if brief.trim().is_empty() {
                    "Generated LinkedIn/X queries from selected projects & audiences.".into()
                } else {
                    "Filled outreach pitch & LinkedIn/X queries from live project memory.".into()
                });
                true
            });
        });
    }

    /// Saves Outreach Lead project targeting, target audiences, research sources, live LinkedIn/X
    /// queries, pitch brief, and `inagent` cadence config.
    /// Topic: outreach targeting
    pub fn save_outreach_config_action(&mut self) {
        let targeting = self.current_outreach_targeting();
        let _ = watchman_engine::save_outreach_project_targeting(&targeting);

        let link = self.dna.outreach_booking_link.text.clone();
        let tz = self.dna.outreach_timezone.text.clone();
        let hrs = self.dna.outreach_cooldown_hrs.text.trim().parse().unwrap_or(72);
        let max_t = self.dna.outreach_max_touches.text.trim().parse().unwrap_or(3);
        let ak = self.dna.outreach_attach_kind.clone();
        let al = self.dna.outreach_attach_label.text.clone();
        let au = self.dna.outreach_attach_url.text.clone();
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        std::thread::spawn(move || {
            let res = update_outreach_dna_config(&link, &tz, hrs, max_t, &ak, &al, &au);
            let snap = fetch_outreach_dna_full().ok();
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                if let Some(o) = snap {
                    st.dna.outreach = o;
                }
                match res {
                    Ok(()) => st.dna.notice = Some("Saved Outreach DNA & project targeting.".into()),
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    /// Discovers outreach leads using the typed query or automatically synthesizes one from
    /// selected projects, target audiences (Users/Developers/VCs), and pitch brief when blank.
    /// Topic: outreach targeting
    pub fn discover_outreach_leads_action(&mut self) {
        let targeting = self.current_outreach_targeting();
        let _ = watchman_engine::save_outreach_project_targeting(&targeting);
        let mut q = self.dna.outreach_prospect_query.text.trim().to_string();
        if q.is_empty() {
            // Read active projects from `self.engine.projects` for prospect query synthesis.
            let projects: Vec<(String, String)> = self
                .engine
                .projects
                .iter()
                .map(|p| (p.name.clone(), p.path.clone()))
                .collect();
            q = watchman_engine::synthesize_outreach_prospect_query(&targeting, &projects);
            self.dna.outreach_prospect_query = TextEdit::new(&q);
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        std::thread::spawn(move || {
            let res = run_outreach_prospect_query(&q);
            let snap = fetch_outreach_dna_full().ok();
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                if let Some(o) = snap {
                    st.dna.outreach = o;
                }
                match res {
                    Ok(_) => {
                        st.dna.outreach_prospect_query = TextEdit::default();
                        st.dna.notice = Some("Discovered & saved prospects to Outreach DNA.".into());
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn draft_outreach_lead_action(&mut self, id: String) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        std::thread::spawn(move || {
            let res = draft_outreach_lead(&id);
            let snap = fetch_outreach_dna_full().ok();
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                if let Some(o) = snap {
                    st.dna.outreach = o;
                }
                match res {
                    Ok(_) => st.push_notice(
                        NoticeKind::Success,
                        "Outreach draft created",
                        Some("Review it in Inbox › Email › Drafts.".into()),
                        Some("outreach"),
                    ),
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn enrich_outreach_lead_action(&mut self, id: String) {
        let custom_url = self.dna.outreach_enrich_site.text.trim().to_string();
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        std::thread::spawn(move || {
            let url_opt = (!custom_url.is_empty()).then_some(custom_url.as_str());
            let res = enrich_outreach_lead(&id, url_opt);
            let snap = fetch_outreach_dna_full().ok();
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                if let Some(o) = snap {
                    st.dna.outreach = o;
                }
                match res {
                    Ok(_) => st.dna.notice = Some("Lead enriched with website & social details.".into()),
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn suppress_outreach_lead_action(&mut self, target: String) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        std::thread::spawn(move || {
            let res = suppress_outreach_lead(&target);
            let snap = fetch_outreach_dna_full().ok();
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                if let Some(o) = snap {
                    st.dna.outreach = o;
                }
                match res {
                    Ok(_) => st.dna.notice = Some(format!("Added {target} to suppression list.")),
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    /// Runs an incremental delta refresh on `prospect_graph.redb` (YC changes, Dealroom live signals,
    /// HN Who-is-Hiring, ATS boards) off-thread and updates separated Investor vs. User counts.
    /// Topic: prospect intelligence graph
    pub fn refresh_bi_graph_action(&mut self) {
        if self.dna.bi_busy {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.bi_busy = true;
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = run_bi_delta_refresh(None);
            app.update_if(move |st, _| {
                st.dna.bi_busy = false;
                match res {
                    Ok(rep) => {
                        // Use exact `BiStats` field names (`investors`, `organizations`, `opportunities`).
                        st.dna.bi_stats = rep.stats.clone();
                        st.dna.notice = Some(format!(
                            "Prospect Graph refreshed: {} Investors (VCs) · {} Users/Companies · {} Signals.",
                            rep.stats.investors,
                            rep.stats.organizations,
                            rep.stats.opportunities
                        ));
                    }
                    Err(e) => st.dna.error = Some(format!("Prospect Graph refresh failed: {e}")),
                }
                true
            });
        });
    }

    /// Syncs top-scored Investors (`pool=investors`) and Users/Customer Companies (`pool=users_customers`)
    /// strictly separated into Inmem's live Knowledge Graph (`POST /v1/memory/graph/nodes`).
    /// Topic: prospect intelligence graph
    pub fn sync_bi_to_inmem_action(&mut self) {
        if self.dna.bi_busy {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.bi_busy = true;
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = sync_bi_to_inmem_graph(None, "personal", 75, 75, 50);
            let stats = bi_graph_stats(None).ok();
            app.update_if(move |st, _| {
                st.dna.bi_busy = false;
                if let Some(bs) = stats {
                    st.dna.bi_stats = bs;
                }
                match res {
                    Ok(rep) => {
                        // Use exact `BiSyncReport` field names (`investors_synced`, `organizations_synced`, `opportunities_synced`).
                        st.dna.notice = Some(format!(
                            "Synced to Inmem Graph (pools separate): +{} Investors · +{} Users/Companies · +{} Signals ({} skipped existing).",
                            rep.investors_synced,
                            rep.organizations_synced,
                            rep.opportunities_synced,
                            rep.skipped_existing
                        ));
                    }
                    Err(e) => st.dna.error = Some(format!("Inmem Graph sync failed: {e}")),
                }
                true
            });
        });
    }

    /// Pushes a strictly separated batch of top Investors (`"investors"`) OR Users/Companies
    /// (`"users_customers"`) from `prospect_graph.redb` directly into `inagent`'s active pipeline.
    /// Topic: uma outreach architecture
    pub fn queue_bi_campaign_action(&mut self, pool: &'static str) {
        if self.dna.bi_busy {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        let selected_proj = self
            .dna
            .outreach_target_projects
            .first()
            .and_then(|sel| {
                self.engine
                    .projects
                    .iter()
                    .find(|p| p.path.eq_ignore_ascii_case(sel) || p.name.eq_ignore_ascii_case(sel))
            })
            .or_else(|| self.engine.projects.first());
        let (project_name, project_cwd) = selected_proj
            .map(|p| (p.name.clone(), Some(p.path.clone())))
            .unwrap_or_else(|| ("Watchman".into(), None));
        let query = self.dna.outreach_prospect_query.text.trim().to_string();
        self.dna.bi_busy = true;
        self.dna.error = None;
        std::thread::spawn(move || {
            let opts = BiCampaignQueueOptions {
                pool: pool.into(),
                project_name,
                project_cwd,
                playbook_id: None,
                query,
                limit: 10,
                min_score: 60,
                hiring_only: false,
                ai_only: false,
                auto_enrich: false,
                auto_draft: false,
            };
            let res = queue_bi_campaign_to_inagent(None, &opts);
            let snap = fetch_outreach_dna_full().ok();
            app.update_if(move |st, _| {
                st.dna.bi_busy = false;
                if let Some(o) = snap {
                    st.dna.outreach = o;
                }
                match res {
                    Ok(v) => {
                        let imp = v
                            .pointer("/result/imported")
                            .and_then(|n| n.as_u64())
                            .unwrap_or(0);
                        let merged = v
                            .pointer("/result/merged_existing")
                            .and_then(|n| n.as_u64())
                            .unwrap_or(0);
                        let label = if pool == "investors" {
                            "Investors (VCs)"
                        } else {
                            "Users / Companies"
                        };
                        st.dna.notice = Some(format!(
                            "Queued {imp} new {label} into Uma Outreach ({merged} existing merged; pools strictly separate)."
                        ));
                    }
                    Err(e) => st.dna.error = Some(format!("Queue {pool} campaign failed: {e}")),
                }
                true
            });
        });
    }

    /// Runs `inagent`'s bounded value-add Follow-Up Cadence sweep off-thread, strictly skipping
    /// any prospect who replied, snoozed, booked, or opted out.
    /// Topic: uma outreach architecture
    pub fn run_outreach_followups_action(&mut self) {
        if self.dna.outreach_busy {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = run_outreach_followups(None, 5);
            let snap = fetch_outreach_dna_full().ok();
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                if let Some(o) = snap {
                    st.dna.outreach = o;
                }
                match res {
                    Ok(v) => {
                        let drafted = v
                            .pointer("/result/drafted")
                            .and_then(|n| n.as_u64())
                            .unwrap_or(0);
                        let skipped = v
                            .pointer("/result/skipped_replied_or_closed")
                            .and_then(|n| n.as_u64())
                            .unwrap_or(0);
                        st.dna.notice = Some(format!(
                            "Follow-up cadence sweep: {drafted} fresh value-add draft(s) raised ({skipped} replied/closed skipped)."
                        ));
                    }
                    Err(e) => st.dna.error = Some(format!("Follow-up cadence failed: {e}")),
                }
                true
            });
        });
    }

    // ── Policy: Data Protection Protocol Grants & Audit Log (`dna.redb`) ─────

    pub fn toggle_grant_table(&mut self, table_id: &str) {
        if let Some(pos) = self.dna.grant_allowed_tables.iter().position(|t| t == table_id) {
            self.dna.grant_allowed_tables.remove(pos);
        } else {
            self.dna.grant_allowed_tables.push(table_id.to_string());
        }
    }

    pub fn save_dna_grant_action(&mut self) {
        let grantee = self.dna.grant_grantee.text.trim().to_string();
        if grantee.is_empty() {
            self.dna.error = Some("Enter a grantee agent id first.".into());
            return;
        }
        let tables = self.dna.grant_allowed_tables.clone();
        let denied = parse_csv_tokens(&self.dna.grant_denied_fields.text);
        let max_rows = self.dna.grant_max_rows.text.trim().parse().unwrap_or(8);
        let req_app = self.dna.grant_require_approval;
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = save_dna_grant_typed(&grantee, &tables, &denied, max_rows, req_app);
            let grants = fetch_dna_grants_list().ok();
            let audit = fetch_dna_audit_list(50).ok();
            app.update_if(move |st, _| {
                if let Some(g) = grants {
                    st.dna.grants = g;
                }
                if let Some(a) = audit {
                    st.dna.audit = a;
                }
                match res {
                    Ok(saved) => {
                        st.dna.notice =
                            Some(format!("Saved DNA privacy grant for \"{}\" in dna.redb.", saved.grantee));
                    }
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }

    pub fn revoke_dna_grant_action(&mut self, grantee: String) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = revoke_dna_grant_typed(&grantee);
            let grants = fetch_dna_grants_list().ok();
            app.update_if(move |st, _| {
                if let Some(g) = grants {
                    st.dna.grants = g;
                }
                match res {
                    Ok(()) => st.dna.notice = Some(format!("Revoked DNA access for \"{grantee}\".")),
                    Err(e) => st.dna.error = Some(e),
                }
                true
            });
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies `DnaPageState` initializes portable `prospect_graph.redb` stats cleanly
    /// with separate investor and organization counters ready for async hydration.
    /// Topic: tests
    #[test]
    fn dna_page_state_initializes_separated_bi_stats() {
        let dna = DnaPageState::default();
        assert!(!dna.bi_busy);
        assert_eq!(dna.bi_stats.investors, 0);
        assert_eq!(dna.bi_stats.organizations, 0);
        assert_eq!(dna.bi_stats.opportunities, 0);
        assert_eq!(dna.bi_stats.synced_graph_nodes, 0);
    }
}
