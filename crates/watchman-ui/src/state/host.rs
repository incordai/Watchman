//! Live pure-Rust HTTP state & async actions for all local Incord services (`0 MCP`):
//! `inmem :9180`, `inagent :9186`, `inbrowse :9187`, `incu :9189`, connectors, vault,
//! Orchestrator runs, skills/tasks, calendar/reminders, paired devices, browser snapshots,
//! and host diagnostics.

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    CalendarEvent, ConnectorRecord, CrashEntry, DeviceAccess, HarnessVersionStatus, HostEnvReport,
    InbrowseSnapshot, LiveAgentEntry, LocalServiceInfo, NoteRecord, NotificationPrefs,
    OrchProposal, OrchRun, PairedDevice, PermissionCheck, ProjectSiteConfig, ReminderItem,
    SendMailRequest, SitePermission, SiteRule, SkillItem, TaskItem,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

pub struct HttpHostState {
    pub loaded: bool,
    pub loading: bool,
    pub local_services: Vec<LocalServiceInfo>,
    pub live_agents: Vec<LiveAgentEntry>,
    pub orch_runs: Vec<OrchRun>,
    pub orch_proposals: Vec<OrchProposal>,
    pub skills: Vec<SkillItem>,
    pub tasks: Vec<TaskItem>,
    pub connectors: Vec<ConnectorRecord>,
    pub paired_devices: Vec<PairedDevice>,
    pub site_rules: Vec<SiteRule>,
    pub calendar_events: Vec<CalendarEvent>,
    pub reminders: Vec<ReminderItem>,
    pub crash_entries: Vec<CrashEntry>,
    pub host_env: Option<HostEnvReport>,
    // Connectors form
    pub conn_id_input: TextEdit,
    pub conn_kind_input: TextEdit,
    pub conn_auth_input: TextEdit,
    pub conn_label_input: TextEdit,
    pub conn_secret_input: TextEdit,
    // Paired device form
    pub device_name_input: TextEdit,
    pub device_token_input: TextEdit,
    pub device_access: DeviceAccess,
    // Browser HTTP snapshot bar (`inbrowse :9187`)
    pub browser_url_input: TextEdit,
    pub browser_snapshot: Option<InbrowseSnapshot>,
    pub browser_error: Option<String>,
    pub browser_busy: bool,
    pub rule_pattern_input: TextEdit,
    pub rule_permission: SitePermission,
    // Reminders form
    pub reminder_title_input: TextEdit,
    pub reminder_due_input: TextEdit,
    // Email compose form (`inagent :9186`)
    pub mail_to_input: TextEdit,
    pub mail_subject_input: TextEdit,
    pub mail_body_input: TextEdit,
    pub mail_sending: bool,
    // Extra HTTP domains (`extra_apis.rs`, `permissions`, `workspace_meta/notes`, `app/notifications`)
    pub permissions: Vec<PermissionCheck>,
    pub notes: Vec<NoteRecord>,
    pub note_title_input: TextEdit,
    pub note_body_input: TextEdit,
    pub notif_prefs: NotificationPrefs,
    pub autostart_on: bool,
    pub research_query_input: TextEdit,
    pub research_result: Option<String>,
    pub research_busy: bool,
    pub profile_summary: Option<String>,
    pub dna_present: bool,
    pub local_llm_status: Option<String>,
    pub voice_models_count: usize,
    pub studio_models_count: usize,
    pub rules_count: usize,
    pub audit_findings_count: usize,
    pub spaces_count: usize,
    pub teams_count: usize,
    pub p2p_bindings_count: usize,
    pub vault_meta_keys: Vec<String>,
    pub wag_present: bool,
    pub guard_summary: Option<String>,
    pub project_sites: Vec<ProjectSiteConfig>,
    pub cli_versions: Vec<HarnessVersionStatus>,
    // Interactive write forms for Profile, Rules, ProjectSites, Companies
    pub profile_name_input: TextEdit,
    pub profile_role_input: TextEdit,
    pub rule_title_input: TextEdit,
    pub rule_body_input: TextEdit,
    pub site_name_input: TextEdit,
    pub site_port_input: TextEdit,
    pub site_cmd_input: TextEdit,
    pub space_name_input: TextEdit,
}

impl Default for HttpHostState {
    fn default() -> Self {
        Self {
            loaded: false,
            loading: false,
            local_services: Vec::new(),
            live_agents: Vec::new(),
            orch_runs: Vec::new(),
            orch_proposals: Vec::new(),
            skills: Vec::new(),
            tasks: Vec::new(),
            connectors: Vec::new(),
            paired_devices: Vec::new(),
            site_rules: Vec::new(),
            calendar_events: Vec::new(),
            reminders: Vec::new(),
            crash_entries: Vec::new(),
            host_env: None,
            conn_id_input: TextEdit::default(),
            conn_kind_input: TextEdit::new("github"),
            conn_auth_input: TextEdit::new("token"),
            conn_label_input: TextEdit::default(),
            conn_secret_input: TextEdit::default(),
            device_name_input: TextEdit::default(),
            device_token_input: TextEdit::default(),
            device_access: DeviceAccess::Read,
            browser_url_input: TextEdit::default(),
            browser_snapshot: None,
            browser_error: None,
            browser_busy: false,
            rule_pattern_input: TextEdit::default(),
            rule_permission: SitePermission::Ask,
            reminder_title_input: TextEdit::default(),
            reminder_due_input: TextEdit::default(),
            mail_to_input: TextEdit::default(),
            mail_subject_input: TextEdit::default(),
            mail_body_input: TextEdit::default(),
            mail_sending: false,
            permissions: Vec::new(),
            notes: Vec::new(),
            note_title_input: TextEdit::default(),
            note_body_input: TextEdit::default(),
            notif_prefs: NotificationPrefs::default(),
            autostart_on: false,
            research_query_input: TextEdit::default(),
            research_result: None,
            research_busy: false,
            profile_summary: None,
            dna_present: false,
            local_llm_status: None,
            voice_models_count: 0,
            studio_models_count: 0,
            rules_count: 0,
            audit_findings_count: 0,
            spaces_count: 0,
            teams_count: 0,
            p2p_bindings_count: 0,
            vault_meta_keys: Vec::new(),
            wag_present: false,
            guard_summary: None,
            project_sites: Vec::new(),
            cli_versions: Vec::new(),
            profile_name_input: TextEdit::default(),
            profile_role_input: TextEdit::default(),
            rule_title_input: TextEdit::default(),
            rule_body_input: TextEdit::default(),
            site_name_input: TextEdit::default(),
            site_port_input: TextEdit::new("3000"),
            site_cmd_input: TextEdit::default(),
            space_name_input: TextEdit::default(),
        }
    }
}

impl WatchmanState {
    /// Refreshes all HTTP-backed host domains off the UI thread (zero MCP).
    pub fn refresh_http_host(&mut self) {
        if self.host.loading {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let cwd = self.active_workspace_cwd();
        self.host.loading = true;
        let _ = rune::task::spawn("watchman-http-host-refresh", move || {
            let local_services = watchman_engine::discover_local_services();
            let live_agents = watchman_engine::fetch_agents_live().unwrap_or_default();
            let orch_runs = watchman_engine::fetch_orch_runs(&cwd).unwrap_or_default();
            let orch_proposals = watchman_engine::fetch_orch_proposals().unwrap_or_default();
            let skills = watchman_engine::fetch_skills(&cwd).unwrap_or_default();
            let tasks = watchman_engine::fetch_tasks(&cwd).unwrap_or_default();
            let connectors = watchman_engine::load_connectors().connectors;
            let paired_devices = watchman_engine::load_devices().devices;
            let site_rules = watchman_engine::load_site_rules().rules;
            let calendar_events =
                watchman_engine::list_calendar_events("", "").unwrap_or_default();
            let reminders = watchman_engine::list_reminders();
            let crash_entries = watchman_engine::load_crash_log();
            let host_env = Some(watchman_engine::inspect_host_env());
            let permissions = watchman_engine::probe_permissions();
            let notes = watchman_engine::load_notes();
            let notif_prefs = watchman_engine::load_notification_prefs();
            let autostart_on = watchman_engine::is_autostart_enabled();
            let summary = watchman_engine::poll_host_http_summary(&cwd);
            let vault_meta_keys = watchman_engine::vault_list_meta("connectors")
                .map(|rows| rows.into_iter().map(|r| r.key).collect())
                .unwrap_or_default();
            let project_sites = watchman_engine::load_project_sites();
            let cli_versions = watchman_engine::check_harness_versions();

            handle.update_if(move |s, _| {
                s.host.loaded = true;
                s.host.loading = false;
                s.host.local_services = local_services;
                s.host.live_agents = live_agents;
                s.host.orch_runs = orch_runs;
                s.host.orch_proposals = orch_proposals;
                s.host.skills = skills;
                s.host.tasks = tasks;
                s.host.connectors = connectors;
                s.host.paired_devices = paired_devices;
                s.host.site_rules = site_rules;
                s.host.calendar_events = calendar_events;
                s.host.reminders = reminders;
                s.host.crash_entries = crash_entries;
                s.host.host_env = host_env;
                s.host.permissions = permissions;
                s.host.notes = notes;
                s.host.notif_prefs = notif_prefs;
                s.host.autostart_on = autostart_on;
                s.host.profile_summary = summary.profile_summary;
                s.host.dna_present = summary.dna_present;
                s.host.local_llm_status = summary.local_llm_status;
                s.host.voice_models_count = summary.voice_models_count;
                s.host.studio_models_count = summary.studio_models_count;
                s.host.rules_count = summary.rules_count;
                s.host.audit_findings_count = summary.audit_findings_count;
                s.host.spaces_count = summary.spaces_count;
                s.host.teams_count = summary.teams_count;
                s.host.p2p_bindings_count = summary.p2p_bindings_count;
                s.host.vault_meta_keys = vault_meta_keys;
                s.host.wag_present = summary.wag_present;
                s.host.guard_summary = summary.guard_summary;
                s.host.project_sites = project_sites;
                s.host.cli_versions = cli_versions;
                true
            });
        });
    }

    pub fn ensure_http_host_loaded(&mut self) {
        if !self.host.loaded && !self.host.loading {
            self.refresh_http_host();
        }
    }

    /// Starts one of the companion pure-Rust HTTP daemons (`inmem`, `inagent`, `inbrowse`, `incu`).
    pub fn start_companion_service(&mut self, name: &'static str) {
        if name == "inmem" {
            self.start_inmem_engine();
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-start-companion", move || {
            let res = match name {
                "inagent" => watchman_engine::ensure_inagent_running(),
                "inbrowse" => watchman_engine::ensure_inbrowse_running(),
                "incu" => watchman_engine::ensure_incu_running(),
                other => Err(format!("Unknown service `{other}`")),
            };
            let services = watchman_engine::discover_local_services();
            handle.update_if(move |s, _| {
                s.host.local_services = services;
                match res {
                    Ok(()) => s.push_notice(
                        NoticeKind::Success,
                        format!("{name} online"),
                        Some("Connected over local HTTP (0 MCP).".into()),
                        Some(name),
                    ),
                    Err(err) => s.push_notice(
                        NoticeKind::Error,
                        format!("Could not start {name}"),
                        Some(err),
                        Some(name),
                    ),
                }
                true
            });
        });
    }

    /// Controls an Orchestrator run via HTTP (`pause` | `resume` | `stop`).
    pub fn orch_run_control(&mut self, run_id: String, action: &'static str) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let cwd = self.active_workspace_cwd();
        let _ = rune::task::spawn("watchman-orch-ctrl", move || {
            let res = match action {
                "pause" => watchman_engine::orch_run_pause(&run_id),
                "resume" => watchman_engine::orch_run_resume(&run_id),
                "stop" => watchman_engine::orch_run_stop(&run_id),
                _ => Err("Unknown action".into()),
            };
            let runs = watchman_engine::fetch_orch_runs(&cwd).unwrap_or_default();
            handle.update_if(move |s, _| {
                s.host.orch_runs = runs;
                match res {
                    Ok(_) => s.push_notice(
                        NoticeKind::Info,
                        format!("Orchestrator run {action}"),
                        None,
                        Some("orch"),
                    ),
                    Err(err) => s.push_notice(
                        NoticeKind::Error,
                        format!("Run {action} failed"),
                        Some(err),
                        Some("orch"),
                    ),
                }
                true
            });
        });
    }

    /// Saves a connector record in `connectors.json` and optional secret in `vault`.
    pub fn save_connector_form(&mut self) {
        let id = self.host.conn_id_input.text.trim().to_string();
        let kind = self.host.conn_kind_input.text.trim().to_ascii_lowercase();
        let auth = self.host.conn_auth_input.text.trim().to_ascii_lowercase();
        let label = self.host.conn_label_input.text.trim().to_string();
        let secret = self.host.conn_secret_input.text.trim().to_string();
        let rec_id = if id.is_empty() {
            format!("{kind}-{}", watchman_engine::current_unix_ms())
        } else {
            id
        };
        let rec = ConnectorRecord {
            id: rec_id.clone(),
            kind: kind.clone(),
            label: if label.is_empty() { kind.clone() } else { label },
            auth: auth.clone(),
            enabled: true,
            settings: Default::default(),
            updated_at_ms: watchman_engine::current_unix_ms(),
        };
        match watchman_engine::upsert_connector(rec) {
            Ok(store) => {
                if !secret.is_empty()
                    && let Some(field) = watchman_engine::connector_secret_fields(&kind, &auth).first()
                {
                    let _ = watchman_engine::vault_set("connectors", &format!("{rec_id}:{field}"), &secret);
                }
                self.host.connectors = store.connectors;
                self.host.conn_id_input = TextEdit::default();
                self.host.conn_label_input = TextEdit::default();
                self.host.conn_secret_input = TextEdit::default();
                self.push_notice(
                    NoticeKind::Success,
                    "Connector saved",
                    Some("Stored locally (metadata in connectors.json, secret in vault).".into()),
                    Some("connectors"),
                );
            }
            Err(err) => {
                self.push_notice(NoticeKind::Error, "Invalid connector", Some(err), Some("connectors"));
            }
        }
    }

    pub fn remove_connector_item(&mut self, id: String) {
        if let Ok(store) = watchman_engine::remove_connector(&id) {
            self.host.connectors = store.connectors;
            self.push_notice(NoticeKind::Info, "Connector removed", None, Some("connectors"));
        }
    }

    pub fn add_paired_device_form(&mut self) {
        let name = self.host.device_name_input.text.trim().to_string();
        let tok = self.host.device_token_input.text.trim().to_string();
        match watchman_engine::add_paired_device(&name, self.host.device_access, &tok) {
            Ok(_) => {
                self.host.paired_devices = watchman_engine::load_devices().devices;
                self.host.device_name_input = TextEdit::default();
                self.host.device_token_input = TextEdit::default();
                self.push_notice(
                    NoticeKind::Success,
                    "Device paired",
                    Some("Only its token digest is stored on disk.".into()),
                    Some("runtime"),
                );
            }
            Err(err) => {
                self.push_notice(NoticeKind::Error, "Could not pair device", Some(err), Some("runtime"));
            }
        }
    }

    pub fn revoke_device_item(&mut self, id: String) {
        if let Ok(true) = watchman_engine::revoke_paired_device(&id) {
            self.host.paired_devices = watchman_engine::load_devices().devices;
            self.push_notice(NoticeKind::Info, "Device revoked", None, Some("runtime"));
        }
    }

    pub fn clear_crash_entries(&mut self) {
        if watchman_engine::clear_crash_log().is_ok() {
            self.host.crash_entries.clear();
            self.push_notice(NoticeKind::Info, "Crash log cleared", None, Some("app"));
        }
    }

    /// Fetches a live page snapshot over HTTP via `inagent :9186` (`POST personal/inbrowse/fetch`, 0 MCP, 0 WebView).
    pub fn fetch_browser_snapshot(&mut self) {
        let raw = self.host.browser_url_input.text.trim().to_string();
        let url = match watchman_engine::normalize_address_input(&raw) {
            Ok(u) => u,
            Err(err) => {
                self.host.browser_error = Some(err);
                return;
            }
        };
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.host.browser_url_input = TextEdit::new(&url);
        self.host.browser_busy = true;
        self.host.browser_error = None;
        let _ = rune::task::spawn("watchman-inbrowse-fetch", move || {
            let res = watchman_engine::inbrowse_snapshot(&url);
            handle.update_if(move |s, _| {
                s.host.browser_busy = false;
                match res {
                    Ok(snap) => {
                        s.host.browser_snapshot = Some(snap);
                        s.host.browser_error = None;
                    }
                    Err(err) => {
                        s.host.browser_error = Some(err);
                    }
                }
                true
            });
        });
    }

    pub fn add_site_rule_form(&mut self) {
        let pat = self.host.rule_pattern_input.text.trim().to_string();
        if pat.is_empty() {
            return;
        }
        let mut store = watchman_engine::load_site_rules();
        store.rules.push(SiteRule {
            pattern: pat,
            permission: self.host.rule_permission,
            note: String::new(),
        });
        if watchman_engine::save_site_rules(&store).is_ok() {
            self.host.site_rules = store.rules;
            self.host.rule_pattern_input = TextEdit::default();
        }
    }

    pub fn add_reminder_form(&mut self) {
        let title = self.host.reminder_title_input.text.trim().to_string();
        if title.is_empty() {
            return;
        }
        let due = self.host.reminder_due_input.text.trim().to_string();
        self.host.reminders.push(ReminderItem {
            id: format!("rem-{}", watchman_engine::current_unix_ms()),
            title,
            due_iso: (!due.is_empty()).then_some(due),
            completed: false,
            notes: String::new(),
        });
        let _ = watchman_engine::save_reminders(&self.host.reminders);
        self.host.reminder_title_input = TextEdit::default();
        self.host.reminder_due_input = TextEdit::default();
    }

    pub fn toggle_reminder_done(&mut self, id: String) {
        if let Some(r) = self.host.reminders.iter_mut().find(|r| r.id == id) {
            r.completed = !r.completed;
        }
        let _ = watchman_engine::save_reminders(&self.host.reminders);
    }

    /// Sends or saves an email draft through `inagent :9186` HTTP API (`POST personal/email/draft`).
    pub fn send_inbox_email(&mut self) {
        self.submit_email_compose(true);
    }

    pub fn submit_email_compose(&mut self, send_now: bool) {
        let from_val = self.inbox_ext.compose_from.text.trim().to_string();
        let attach_val = self.inbox_ext.compose_attachment_url.text.trim().to_string();
        let provider = self
            .engine
            .email_accounts
            .iter()
            .find(|a| !from_val.is_empty() && a.address.eq_ignore_ascii_case(&from_val))
            .map(|a| a.provider.clone())
            .or_else(|| {
                self.engine
                    .email_accounts
                    .first()
                    .map(|a| a.provider.clone())
            });
        let req = SendMailRequest {
            to: self.host.mail_to_input.text.trim().to_string(),
            from: (!from_val.is_empty()).then_some(from_val),
            provider,
            subject: self.host.mail_subject_input.text.trim().to_string(),
            text: self.host.mail_body_input.text.clone(),
            reply_to_id: None,
            attachments: if attach_val.is_empty() {
                Vec::new()
            } else {
                vec![attach_val]
            },
            include_booking_link: self.inbox_ext.compose_include_booking,
            send_now,
        };
        if watchman_engine::parse_email_address(&req.to).is_none() {
            self.push_notice(
                NoticeKind::Error,
                "Invalid recipient address",
                Some("Enter a valid email like name@example.com.".into()),
                Some("email"),
            );
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.host.mail_sending = true;
        let _ = rune::task::spawn("watchman-send-email", move || {
            let res = watchman_engine::send_email_message(&req);
            handle.update_if(move |s, _| {
                s.host.mail_sending = false;
                match res {
                    Ok(_) => {
                        s.host.mail_to_input = TextEdit::default();
                        s.host.mail_subject_input = TextEdit::default();
                        s.host.mail_body_input = TextEdit::default();
                        s.inbox_ext.compose_attachment_url = TextEdit::default();
                        s.inbox_ext.compose_include_booking = false;
                        s.inbox_ext.compose_open = false;
                        s.push_notice(
                            NoticeKind::Success,
                            if send_now { "Email sent" } else { "Saved to Drafts" },
                            Some(if send_now {
                                "Delivered and logged under Sent.".into()
                            } else {
                                "Saved to Drafts (ready for approval).".into()
                            }),
                            Some("email"),
                        );
                        s.refresh_inbox_live();
                    }
                    Err(err) => s.push_notice(
                        NoticeKind::Error,
                        "Email request failed",
                        Some(err),
                        Some("email"),
                    ),
                }
                true
            });
        });
    }

    pub fn run_live_research(&mut self) {
        let q = self.host.research_query_input.text.trim().to_string();
        if q.is_empty() {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let window = self.agent_sec.research_prefs.window.clone();
        let news_cat = self.agent_sec.research_prefs.news_category.clone();
        self.host.research_busy = true;
        self.host.research_result = None;
        let _ = rune::task::spawn("watchman-research-ctx", move || {
            let res = watchman_engine::run_research_context_text_with_news(
                &q,
                None,
                &window,
                Some(&news_cat),
            );
            handle.update_if(move |s, _| {
                s.host.research_busy = false;
                s.host.research_result = Some(match res {
                    Ok(txt) => txt,
                    Err(err) => format!("Research unavailable: {err}"),
                });
                true
            });
        });
    }

    pub fn save_note_form(&mut self) {
        let title = self.host.note_title_input.text.trim().to_string();
        let body = self.host.note_body_input.text.clone();
        if title.is_empty() && body.trim().is_empty() {
            return;
        }
        if watchman_engine::save_note(None, &title, &body, false).is_ok() {
            self.host.notes = watchman_engine::load_notes();
            self.host.note_title_input = TextEdit::default();
            self.host.note_body_input = TextEdit::default();
        }
    }

    pub fn delete_note_item(&mut self, id: String) {
        if let Ok(true) = watchman_engine::delete_note(&id) {
            self.host.notes = watchman_engine::load_notes();
        }
    }

    pub fn toggle_autostart_os(&mut self) {
        let next = !self.host.autostart_on;
        match watchman_engine::set_autostart_enabled(next) {
            Ok(()) => {
                self.host.autostart_on = next;
                self.autostart_enabled = next;
            }
            Err(err) => self.push_notice(NoticeKind::Error, "Autostart failed", Some(err), Some("app")),
        }
    }

    pub fn toggle_notification_pref(&mut self, field: &'static str) {
        match field {
            "enabled" => self.host.notif_prefs.enabled = !self.host.notif_prefs.enabled,
            "sounds" => self.host.notif_prefs.sounds = !self.host.notif_prefs.sounds,
            "voice" => self.host.notif_prefs.voice_alerts = !self.host.notif_prefs.voice_alerts,
            _ => {}
        }
        let _ = watchman_engine::save_notification_prefs(&self.host.notif_prefs);
    }

    /// Runs an `inmem` background HTTP write action (`insi`, `audit`, `dna`, `orch`).
    pub fn run_host_action(&mut self, action: &'static str) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let cwd = self.active_workspace_cwd();
        let _ = rune::task::spawn("watchman-host-action", move || {
            let res: Result<String, String> = match action {
                "insi_run" => watchman_engine::trigger_insi_run(&cwd).map(|_| "Insi check started.".into()),
                "audit_clear" => watchman_engine::clear_solved_audit_findings(&cwd).map(|_| "Cleared solved audit findings.".into()),
                "dna_observe" => watchman_engine::trigger_dna_observe().map(|_| "DNA observer pass complete.".into()),
                "dna_watch" => watchman_engine::trigger_dna_watch().map(|_| "DNA watcher pass complete.".into()),
                "orch_models" => watchman_engine::orch_models_refresh().map(|_| "Orchestrator model table refreshed.".into()),
                "voice_replan" => watchman_engine::voice_models_replan().map(|_| "Local model downloader replanned.".into()),
                other => Err(format!("Unknown action `{other}`")),
            };
            let summary = watchman_engine::poll_host_http_summary(&cwd);
            handle.update_if(move |s, _| {
                s.host.rules_count = summary.rules_count;
                s.host.audit_findings_count = summary.audit_findings_count;
                s.host.dna_present = summary.dna_present;
                s.host.guard_summary = summary.guard_summary;
                s.host.voice_models_count = summary.voice_models_count;
                match res {
                    Ok(msg) => s.push_notice(NoticeKind::Success, msg, None, Some("inmem")),
                    Err(err) => s.push_notice(NoticeKind::Error, "Action failed", Some(err), Some("inmem")),
                }
                true
            });
        });
    }

    pub fn save_profile_form(&mut self) {
        let name = self.host.profile_name_input.text.trim().to_string();
        let role = self.host.profile_role_input.text.trim().to_string();
        if name.is_empty() {
            self.push_notice(NoticeKind::Error, "Name is required", None, Some("profile"));
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let cwd = self.active_workspace_cwd();
        let _ = rune::task::spawn("watchman-save-profile", move || {
            let res = watchman_engine::save_user_profile_name(&name, &role);
            let summary = watchman_engine::poll_host_http_summary(&cwd);
            handle.update_if(move |s, _| {
                s.host.profile_summary = summary.profile_summary;
                match res {
                    Ok(_) => {
                        s.host.profile_name_input = TextEdit::default();
                        s.host.profile_role_input = TextEdit::default();
                        s.push_notice(NoticeKind::Success, "Profile saved", None, Some("inmem"));
                    }
                    Err(err) => s.push_notice(NoticeKind::Error, "Profile save failed", Some(err), Some("inmem")),
                }
                true
            });
        });
    }

    pub fn add_rule_form(&mut self) {
        let title = self.host.rule_title_input.text.trim().to_string();
        let body = self.host.rule_body_input.text.trim().to_string();
        if title.is_empty() || body.is_empty() {
            self.push_notice(NoticeKind::Error, "Rule title and body are required", None, Some("rules"));
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let cwd = self.active_workspace_cwd();
        let _ = rune::task::spawn("watchman-add-rule", move || {
            let res = watchman_engine::add_rule_text(&title, &body);
            let summary = watchman_engine::poll_host_http_summary(&cwd);
            handle.update_if(move |s, _| {
                s.host.rules_count = summary.rules_count;
                match res {
                    Ok(_) => {
                        s.host.rule_title_input = TextEdit::default();
                        s.host.rule_body_input = TextEdit::default();
                        s.push_notice(NoticeKind::Success, "Rule saved", None, Some("inmem"));
                    }
                    Err(err) => s.push_notice(NoticeKind::Error, "Could not add rule", Some(err), Some("inmem")),
                }
                true
            });
        });
    }

    pub fn create_space_form(&mut self) {
        let name = self.host.space_name_input.text.trim().to_string();
        if name.is_empty() {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let cwd = self.active_workspace_cwd();
        let _ = rune::task::spawn("watchman-create-space", move || {
            let res = watchman_engine::create_registry_space(&name, "company", None);
            let summary = watchman_engine::poll_host_http_summary(&cwd);
            handle.update_if(move |s, _| {
                s.host.spaces_count = summary.spaces_count;
                match res {
                    Ok(_) => {
                        s.host.space_name_input = TextEdit::default();
                        s.push_notice(NoticeKind::Success, "Company space created", None, Some("inmem"));
                    }
                    Err(err) => s.push_notice(NoticeKind::Error, "Space create failed", Some(err), Some("inmem")),
                }
                true
            });
        });
    }

    pub fn add_project_site_form(&mut self) {
        let name = self.host.site_name_input.text.trim().to_string();
        let cmd = self.host.site_cmd_input.text.trim().to_string();
        let port = self.host.site_port_input.text.trim().parse::<u16>().unwrap_or(3000);
        if name.is_empty() {
            return;
        }
        let mut sites = watchman_engine::load_project_sites();
        sites.push(ProjectSiteConfig {
            id: format!("site-{}", watchman_engine::current_unix_ms()),
            project_path: self.active_workspace_cwd(),
            name,
            port,
            command: cmd,
        });
        if watchman_engine::save_project_sites(&sites).is_ok() {
            self.host.project_sites = sites;
            self.host.site_name_input = TextEdit::default();
            self.host.site_cmd_input = TextEdit::default();
            self.push_notice(NoticeKind::Success, "Project site saved", None, Some("sites"));
        }
    }

    pub fn remove_project_site_item(&mut self, id: String) {
        let mut sites = watchman_engine::load_project_sites();
        sites.retain(|s| s.id != id);
        if watchman_engine::save_project_sites(&sites).is_ok() {
            self.host.project_sites = sites;
        }
    }
}
