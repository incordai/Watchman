//! Extended state and live HTTP/CLI actions for Watchman Unified Inbox (`InboxView.tsx` 1:1):
//! - Live GitHub PRs & Issues + connected Linear/Jira/GitLab/Azure DevOps work items
//! - Live Email mailbox (`incoming`, `drafts`, `sent`, connected `From` accounts, full HTML/text body)
//! - Persistent Notifications Center Drawer + live SSE DecisionCards + Quiet Hours mute

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{InboxWorkItem, NotificationPrefs, PrCheckRun, TrackerComment};
use watchman_kit::NoticeKind;

use super::workplace_pages::InboxSettingsTab;
use super::{InboxFolder, InboxScope, Page, WatchmanState};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotificationLogItem {
    pub id: u64,
    pub title: String,
    pub detail: String,
    pub source: String,
    pub unread: bool,
}

/// Live state for the Unified Inbox page, including work items, Email HTML loading,
/// and separated Investor/User email template selection.
/// Topic: inbox email rendering
pub struct InboxExtState {
    pub search_input: TextEdit,
    pub unread_only: bool,
    // Live work items across GitHub / Linear / Jira / GitLab / Azure DevOps
    pub items: Vec<InboxWorkItem>,
    pub loading: bool,
    pub loaded: bool,
    pub errors: Vec<(String, String)>,
    // Current selection in right detail pane (None until user clicks an item!)
    pub selected_item_id: Option<String>,
    pub selected_email_id: Option<String>,
    // Email view & compose (`InboxEmailMailbox.tsx` 1:1)
    pub email_account_filter: Option<String>,
    pub email_account_menu_open: bool,
    pub email_plain_mode: bool,
    pub email_body_loading: bool,
    /// Tracks message IDs whose full HTML/text detail has already been fetched once from the server.
    pub email_body_fetched_ids: std::collections::HashSet<String>,
    pub compose_open: bool,
    pub compose_from: TextEdit,
    pub compose_from_dd_open: bool,
    /// Pool filter (`"investors"` or `"users_customers"`) for Inbox Compose & Reply email templates.
    pub compose_tpl_pool: String,
    pub compose_tpl_dd_open: bool,
    pub reply_tpl_dd_open: bool,
    pub compose_attachment_url: TextEdit,
    pub compose_include_booking: bool,
    // Inline reply/forward bar inside Email detail
    pub reply_open: bool,
    pub reply_mode: &'static str,
    pub reply_body: TextEdit,
    // Connect / link account popover (`InboxConnectMenu.tsx` 1:1)
    pub connect_menu_open: bool,
    // Persistent Notifications Center Drawer + Mute/Quiet Hours
    pub notifications_drawer_open: bool,
    pub notification_history: Vec<NotificationLogItem>,
    pub notify_prefs: NotificationPrefs,
    // Live work-item detail (comments, PR diff, CI check-runs)
    pub detail_item_id: Option<String>,
    pub detail_loading: bool,
    pub detail_comments: Vec<TrackerComment>,
    pub detail_checks: Vec<PrCheckRun>,
    pub detail_pr_diff: Option<String>,
    pub detail_comment_draft: TextEdit,
    pub detail_error: Option<String>,
}

impl Default for InboxExtState {
    /// Builds default Inbox state with empty selections, Users/Customers template pool, and closed popovers.
    /// Topic: inbox email rendering
    fn default() -> Self {
        Self {
            search_input: TextEdit::new(""),
            unread_only: false,
            items: Vec::new(),
            loading: false,
            loaded: false,
            errors: Vec::new(),
            selected_item_id: None,
            selected_email_id: None,
            email_account_filter: None,
            email_account_menu_open: false,
            email_plain_mode: false,
            email_body_loading: false,
            email_body_fetched_ids: std::collections::HashSet::new(),
            compose_open: false,
            compose_from: TextEdit::new(""),
            compose_from_dd_open: false,
            // Default Inbox template picker to Users/Customers pool and keep dropdowns closed.
            compose_tpl_pool: "users_customers".into(),
            compose_tpl_dd_open: false,
            reply_tpl_dd_open: false,
            compose_attachment_url: TextEdit::new(""),
            compose_include_booking: false,
            reply_open: false,
            reply_mode: "reply",
            reply_body: TextEdit::new(""),
            connect_menu_open: false,
            notifications_drawer_open: false,
            notification_history: Vec::new(),
            notify_prefs: watchman_engine::load_notification_prefs(),
            detail_item_id: None,
            detail_loading: false,
            detail_comments: Vec::new(),
            detail_checks: Vec::new(),
            detail_pr_diff: None,
            detail_comment_draft: TextEdit::new(""),
            detail_error: None,
        }
    }
}

impl WatchmanState {
    /// Refreshes live GitHub/tracker connection status, live GitHub PRs/Issues, connected
    /// tracker issues, and all 3 Email folders + connected `From` accounts off the UI thread.
    pub fn refresh_inbox_live(&mut self) {
        if self.inbox_ext.loading {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let project_paths: Vec<String> = self
            .engine
            .projects
            .iter()
            .map(|p| p.path.clone())
            .filter(|p| !p.trim().is_empty())
            .collect();
        self.inbox_ext.loading = true;
        std::thread::spawn(move || {
            let snap = watchman_engine::fetch_inbox_live_snapshot(&project_paths);
            let mail_res = watchman_engine::fetch_email_mailbox_live();
            handle.update(move |s, _| {
                s.inbox_ext.loading = false;
                s.inbox_ext.loaded = true;
                s.wp_pages.github_account.connected = snap.github_connected;
                if snap.github_login.is_some() {
                    s.wp_pages.github_account.login = snap.github_login;
                }
                s.wp_pages.github_checked = true;
                s.wp_pages.linear_connected = snap.linear_connected;
                s.wp_pages.jira_status.connected = snap.jira_connected;
                s.wp_pages.gitlab_status.connected = snap.gitlab_connected;
                s.wp_pages.ado_status.connected = snap.ado_connected;
                s.inbox_ext.items = snap.items;
                s.inbox_ext.errors = snap.errors;

                if let Ok((emails, accounts)) = mail_res {
                    s.engine.emails = emails;
                    s.engine.email_accounts = accounts;
                    if s.inbox_ext.compose_from.text.trim().is_empty()
                        && let Some(first) = s
                            .engine
                            .email_accounts
                            .first()
                            .filter(|a| !a.address.trim().is_empty())
                    {
                        s.inbox_ext.compose_from = TextEdit::new(&first.address);
                    }
                }
            });
        });
    }

    pub fn select_inbox_work_item(&mut self, id: String) {
        self.inbox_ext.selected_item_id = Some(id);
        self.inbox_ext.selected_email_id = None;
        self.inbox_ext.compose_open = false;
        self.inbox_ext.reply_open = false;
    }

    /// Selects an Inbox email and fetches full rich HTML/text detail once if HTML is missing.
    /// Topic: inbox email rendering
    pub fn select_inbox_email(&mut self, email_id: String) {
        self.inbox_ext.selected_email_id = Some(email_id.clone());
        self.inbox_ext.selected_item_id = None;
        self.inbox_ext.compose_open = false;
        self.inbox_ext.reply_open = false;
        self.inbox_ext.email_plain_mode = false;

        let mut needs_body_fetch = None;
        if let Some((idx, em)) = self
            .engine
            .emails
            .iter_mut()
            .enumerate()
            .find(|(_, e)| e.id == email_id)
        {
            self.selected_email = idx;
            em.unread = false;
            // Always fetch full message detail once when HTML is missing (Resend list rows omit HTML).
            if em.body_html.trim().is_empty()
                && !self.inbox_ext.email_body_fetched_ids.contains(&em.id)
                && !em.id.is_empty()
            {
                self.inbox_ext.email_body_fetched_ids.insert(em.id.clone());
                needs_body_fetch = Some((em.id.clone(), em.folder.clone()));
            }
        }

        if let Some((id, folder)) = needs_body_fetch
            && let Some(handle) = self.app_handle.clone()
        {
            self.inbox_ext.email_body_loading = true;
            std::thread::spawn(move || {
                let res = watchman_engine::get_email_message(&id, &folder);
                handle.update(move |s, _| {
                    s.inbox_ext.email_body_loading = false;
                    if let Ok(msg) = res
                        && let Some(em) = s.engine.emails.iter_mut().find(|e| e.id == id)
                    {
                        if !msg.body_html.trim().is_empty() {
                            em.body_html = msg.body_html;
                        }
                        if !msg.body_text.trim().is_empty() {
                            em.body_text = msg.body_text;
                        }
                    }
                });
            });
        }
    }

    /// Opens the Inbox Email Compose pane and hydrates separated email templates if needed.
    /// Topic: uma email templates
    pub fn open_email_compose(&mut self, to: String, subject: String, body: String) {
        self.inbox_scope = InboxScope::Email;
        self.inbox_ext.compose_open = true;
        self.inbox_ext.selected_item_id = None;
        self.inbox_ext.reply_open = false;
        self.host.mail_to_input = TextEdit::new(to);
        self.host.mail_subject_input = TextEdit::new(subject);
        self.host.mail_body_input = TextEdit::new(body);
        if self.inbox_ext.compose_from.text.trim().is_empty()
            && let Some(first) = self
                .engine
                .email_accounts
                .first()
                .filter(|a| !a.address.trim().is_empty())
        {
            self.inbox_ext.compose_from = TextEdit::new(&first.address);
        }
        // Hydrate separated Investor/User email templates for manual Compose selection if not loaded yet.
        if self.dna.email_templates.is_empty() {
            self.refresh_uma_email_and_rules_action();
        }
    }

    /// Closes the Inbox Email Compose pane and dismisses its dropdown menus.
    /// Topic: uma email templates
    pub fn close_email_compose(&mut self) {
        self.inbox_ext.compose_open = false;
        self.inbox_ext.compose_from_dd_open = false;
        self.inbox_ext.compose_tpl_dd_open = false;
    }

    /// Inserts one separated Investor or User email template into either the Inbox Compose pane
    /// or the Inline Reply box, pre-filling recipient name, project, sender name, and pool From email.
    /// Topic: uma email templates
    pub fn apply_inbox_email_template_action(&mut self, template_id: String, for_reply: bool) {
        let Some(tpl) = self
            .dna
            .email_templates
            .iter()
            .find(|t| t.id == template_id)
            .cloned()
        else {
            return;
        };
        let to_raw = self.host.mail_to_input.text.trim();
        let recipient_name = to_raw
            .split('<')
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.contains('@'))
            .or_else(|| to_raw.split('@').next().map(str::trim).filter(|s| !s.is_empty()))
            .unwrap_or("there");
        let project_name = self
            .engine
            .projects
            .first()
            .map(|p| p.name.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Watchman");
        let sender_name = self
            .profile
            .name_input
            .text
            .split_whitespace()
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("Team");
        let booking_line = {
            let link = self.dna.outreach_booking_link.text.trim();
            if link.is_empty() {
                String::new()
            } else {
                format!("Book directly: {link}")
            }
        };
        let render = |raw: &str| -> String {
            let mut out = raw
                .replace("{{name}}", recipient_name)
                .replace("{{project}}", project_name)
                .replace("{{sender_name}}", sender_name)
                .replace("{{booking_line}}", &booking_line);
            while out.contains("\n\n\n") {
                out = out.replace("\n\n\n", "\n\n");
            }
            out.trim().to_string()
        };
        let rendered_subj = render(&tpl.subject_template);
        let rendered_body = render(&tpl.body_template);
        if for_reply {
            self.inbox_ext.reply_body = TextEdit::new(&rendered_body);
            self.inbox_ext.reply_tpl_dd_open = false;
        } else {
            if self.host.mail_subject_input.text.trim().is_empty() || !rendered_subj.is_empty() {
                self.host.mail_subject_input = TextEdit::new(&rendered_subj);
            }
            self.host.mail_body_input = TextEdit::new(&rendered_body);
            self.inbox_ext.compose_tpl_dd_open = false;
            // Switch `From` automatically to the pool's configured company sender email when set.
            let pool_from = if tpl.pool == "investors" {
                self.dna.outreach_investor_sender.text.trim()
            } else {
                self.dna.outreach_user_sender.text.trim()
            };
            if pool_from.contains('@') {
                self.inbox_ext.compose_from = TextEdit::new(pool_from);
            }
        }
    }

    pub fn decide_email_draft(&mut self, card_id: i64, decision: &'static str) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = watchman_engine::decide_email_draft_card(card_id, decision);
            handle.update(move |s, _| match res {
                Ok(_) => {
                    s.inbox_ext.selected_email_id = None;
                    s.push_notice(
                        NoticeKind::Success,
                        if decision == "approve" {
                            "Draft approved & queued"
                        } else {
                            "Draft discarded"
                        },
                        None,
                        Some("email"),
                    );
                    s.refresh_inbox_live();
                }
                Err(e) => s.push_notice(
                    NoticeKind::Error,
                    "Draft action failed",
                    Some(e),
                    Some("email"),
                ),
            });
        });
    }

    /// Opens the Inline Reply / Forward composer and hydrates separated email templates if needed.
    /// Topic: uma email templates
    pub fn start_email_reply(&mut self, mode: &'static str) {
        let Some(email) = self.selected_inbox_email_ref().cloned() else {
            return;
        };
        self.inbox_ext.reply_mode = mode;
        self.inbox_ext.reply_open = true;
        if mode == "forward" {
            self.host.mail_to_input = TextEdit::new("");
            self.host.mail_subject_input = TextEdit::new(format!("Fwd: {}", email.subject));
            let body_src = if !email.body_text.trim().is_empty() {
                email.body_text.clone()
            } else {
                email.preview.clone()
            };
            self.inbox_ext.reply_body = TextEdit::new(format!(
                "\n\n--- Forwarded from {} ---\n{}",
                email.from, body_src
            ));
        } else {
            self.host.mail_to_input = TextEdit::new(&email.from);
            let subj = if email.subject.to_ascii_lowercase().starts_with("re:") {
                email.subject.clone()
            } else {
                format!("Re: {}", email.subject)
            };
            self.host.mail_subject_input = TextEdit::new(subj);
            self.inbox_ext.reply_body = TextEdit::new("");
        }
        // Hydrate separated Investor/User email templates for manual Inline Reply selection.
        if self.dna.email_templates.is_empty() {
            self.refresh_uma_email_and_rules_action();
        }
    }

    pub fn send_inline_email_reply(&mut self) {
        let body = self.inbox_ext.reply_body.text.trim().to_string();
        if body.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Empty reply",
                Some("Write a message before sending.".into()),
                Some("inbox"),
            );
            return;
        }
        self.host.mail_body_input = TextEdit::new(body);
        self.inbox_ext.reply_open = false;
        self.inbox_ext.reply_body = TextEdit::new("");
        self.submit_email_compose(true);
    }

    pub fn compose_email_to_lead(&mut self, email_addr: String, lead_name: String) {
        self.open_email_compose(
            email_addr,
            format!("Following up, {lead_name}"),
            String::new(),
        );
    }

    pub fn selected_inbox_email_ref(&self) -> Option<&watchman_engine::EmailSummary> {
        let id = self.inbox_ext.selected_email_id.as_deref()?;
        self.engine.emails.iter().find(|e| e.id == id)
    }

    pub fn selected_inbox_work_item_ref(&self) -> Option<&InboxWorkItem> {
        let id = self.inbox_ext.selected_item_id.as_deref()?;
        self.inbox_ext.items.iter().find(|it| it.id == id)
    }

    pub fn start_session_from_inbox_item(&mut self, item: &InboxWorkItem) {
        let mut prompt = format!(
            "Work on {} {} {} ({}) — {}\n{}",
            item.provider, item.kind, item.identifier, item.repo, item.title, item.url
        );
        if !item.body.trim().is_empty() {
            prompt.push_str("\n\n");
            prompt.push_str(item.body.trim());
        }
        self.session_input = TextEdit::new(prompt);
        self.navigate(Page::Workspace);
    }

    pub fn toggle_notifications_mute(&mut self) {
        self.inbox_ext.notify_prefs.enabled = !self.inbox_ext.notify_prefs.enabled;
        if self.inbox_ext.notify_prefs.enabled {
            self.inbox_ext.notify_prefs.muted_until_unix = None;
        }
        if self.proj.persist_to_disk {
            let _ = watchman_engine::save_notification_prefs(&self.inbox_ext.notify_prefs);
        }
        self.push_notice(
            NoticeKind::Info,
            if !self.inbox_ext.notify_prefs.enabled {
                "Notifications muted"
            } else {
                "Notifications enabled"
            },
            None,
            Some("notifications"),
        );
    }

    /// Mutes OS notifications for `duration_secs` (or clears timed mute when `duration_secs == 0`).
    pub fn mute_notifications_for(&mut self, duration_secs: i64, label: &str) {
        if duration_secs <= 0 {
            self.inbox_ext.notify_prefs.enabled = true;
            self.inbox_ext.notify_prefs.muted_until_unix = None;
        } else {
            let now_s = (watchman_engine::current_unix_ms() / 1000) as i64;
            self.inbox_ext.notify_prefs.enabled = true;
            self.inbox_ext.notify_prefs.muted_until_unix = Some(now_s + duration_secs);
        }
        if self.proj.persist_to_disk {
            let _ = watchman_engine::save_notification_prefs(&self.inbox_ext.notify_prefs);
        }
        self.push_notice(NoticeKind::Info, label.to_string(), None, Some("notifications"));
    }

    pub fn toggle_reminder_completed(&mut self, id: &str) {
        let mut items = watchman_engine::list_reminders();
        if let Some(it) = items.iter_mut().find(|r| r.id == id) {
            it.completed = !it.completed;
            let _ = watchman_engine::save_reminders(&items);
            self.host.reminders = items;
        }
    }

    pub fn delete_reminder_item(&mut self, id: &str) {
        let mut items = watchman_engine::list_reminders();
        let before = items.len();
        items.retain(|r| r.id != id);
        if items.len() != before {
            let _ = watchman_engine::save_reminders(&items);
            self.host.reminders = items;
        }
    }

    pub fn toggle_quiet_hours(&mut self) {
        let p = &mut self.inbox_ext.notify_prefs;
        if p.quiet_hours_start.is_some() {
            p.quiet_hours_start = None;
            p.quiet_hours_end = None;
        } else {
            p.quiet_hours_start = Some(22);
            p.quiet_hours_end = Some(8);
        }
        if self.proj.persist_to_disk {
            let _ = watchman_engine::save_notification_prefs(p);
        }
    }

    pub fn mark_all_notifications_read(&mut self) {
        for n in &mut self.inbox_ext.notification_history {
            n.unread = false;
        }
    }

    pub fn mark_all_inbox_read(&mut self) {
        for e in &mut self.engine.emails {
            e.unread = false;
        }
        self.mark_all_notifications_read();
        self.push_notice(
            NoticeKind::Success,
            "Marked all as read",
            None,
            Some("inbox"),
        );
    }

    pub fn open_inbox_source_settings(&mut self, tab: InboxSettingsTab) {
        self.inbox_ext.connect_menu_open = false;
        self.wp_pages.inbox_tab = tab;
        self.open_settings(super::SettingsSection::Inbox);
    }

    /// Loads live comments, PR diff, and CI check-runs for the given Inbox work item (`GAP-P1-06`).
    pub fn load_inbox_item_details(&mut self, item: &InboxWorkItem) {
        let item = item.clone();
        self.inbox_ext.detail_item_id = Some(item.id.clone());
        self.inbox_ext.detail_loading = true;
        self.inbox_ext.detail_error = None;
        self.inbox_ext.detail_comments.clear();
        self.inbox_ext.detail_checks.clear();
        self.inbox_ext.detail_pr_diff = None;

        let fetch = move || -> (Vec<TrackerComment>, Vec<PrCheckRun>, Option<String>, Option<String>) {
            let mut comments = Vec::new();
            let mut checks = Vec::new();
            let mut diff = None;
            let mut err = None;
            match item.provider.as_str() {
                "github" => {
                    let tok = watchman_engine::vault_get("inbox_trackers", "github_token")
                        .ok()
                        .flatten()
                        .unwrap_or_default();
                    if !item.repo.is_empty() && item.number > 0 {
                        match watchman_engine::fetch_github_item_comments(&item.repo, item.number, &tok) {
                            Ok(c) => comments = c,
                            Err(e) => err = Some(e),
                        }
                        if item.kind == "pr" {
                            match watchman_engine::fetch_github_pr_diff(&item.repo, item.number, &tok) {
                                Ok(d) => diff = Some(d),
                                Err(e) if err.is_none() => err = Some(format!("PR diff unavailable: {e}")),
                                Err(_) => {}
                            }
                            if !item.head_ref.is_empty() {
                                match watchman_engine::fetch_github_pr_checks(&item.repo, &item.head_ref, &tok) {
                                    Ok(ch) => checks = ch,
                                    Err(e) if err.is_none() => err = Some(format!("CI checks unavailable: {e}")),
                                    Err(_) => {}
                                }
                            }
                        }
                    }
                }
                "linear" => {
                    match watchman_engine::vault_get("inbox_trackers", "linear_api_key") {
                        Ok(Some(tok)) if !tok.trim().is_empty() => {
                            match watchman_engine::fetch_linear_comments(&tok, &item.id) {
                                Ok(c) => comments = c,
                                Err(e) => err = Some(e),
                            }
                        }
                        _ => err = Some("Linear API key is not configured in Settings -> Integrations.".into()),
                    }
                }
                "jira" => {
                    let st = watchman_engine::jira_settings_status();
                    match watchman_engine::vault_get("inbox_trackers", "jira_api_token") {
                        Ok(Some(tok)) if !tok.trim().is_empty() && !st.site.is_empty() => {
                            match watchman_engine::fetch_jira_comments(&st.site, &st.email, &tok, &item.identifier) {
                                Ok(c) => comments = c,
                                Err(e) => err = Some(e),
                            }
                        }
                        _ => err = Some("Jira site URL or API token is not configured in Settings -> Integrations.".into()),
                    }
                }
                "gitlab" => {
                    let st = watchman_engine::gitlab_settings_status();
                    match watchman_engine::vault_get("inbox_trackers", "gitlab_token") {
                        Ok(Some(tok)) if !tok.trim().is_empty() && !st.url.is_empty() && item.number > 0 => {
                            let project = item.repo.as_str();
                            match watchman_engine::fetch_gitlab_notes(&st.url, project, item.number, &tok) {
                                Ok(c) => comments = c,
                                Err(e) => err = Some(e),
                            }
                        }
                        _ => err = Some("GitLab URL or token is not configured in Settings -> Integrations.".into()),
                    }
                }
                "azuredevops" => {
                    let st = watchman_engine::ado_settings_status();
                    match watchman_engine::vault_get("inbox_trackers", "ado_pat") {
                        Ok(Some(tok)) if !tok.trim().is_empty() && !st.url.is_empty() && item.number > 0 => {
                            let project = item.repo.as_str();
                            match watchman_engine::fetch_ado_comments(&st.url, project, item.number, &tok) {
                                Ok(c) => comments = c,
                                Err(e) => err = Some(e),
                            }
                        }
                        _ => err = Some("Azure DevOps URL or PAT is not configured in Settings -> Integrations.".into()),
                    }
                }
                _ => {}
            }
            (comments, checks, diff, err)
        };

        let target_id = self.inbox_ext.detail_item_id.clone();
        if let Some(handle) = self.app_handle.clone() {
            let _ = rune::task::spawn("watchman-inbox-detail", move || {
                let (comments, checks, diff, err) = fetch();
                handle.update_if(move |s, _| {
                    if s.inbox_ext.detail_item_id == target_id {
                        s.inbox_ext.detail_loading = false;
                        s.inbox_ext.detail_comments = comments;
                        s.inbox_ext.detail_checks = checks;
                        s.inbox_ext.detail_pr_diff = diff;
                        s.inbox_ext.detail_error = err;
                        true
                    } else {
                        false
                    }
                });
            });
        } else {
            let (comments, checks, diff, err) = fetch();
            self.inbox_ext.detail_loading = false;
            self.inbox_ext.detail_comments = comments;
            self.inbox_ext.detail_checks = checks;
            self.inbox_ext.detail_pr_diff = diff;
            self.inbox_ext.detail_error = err;
        }
    }

    /// Posts the drafted comment onto the selected GitHub / Linear / Jira / GitLab / ADO item.
    pub fn post_inbox_item_comment(&mut self, item: &InboxWorkItem) {
        let body = self.inbox_ext.detail_comment_draft.text.trim().to_string();
        if body.is_empty() {
            return;
        }
        let item_clone = item.clone();
        let body_clone = body.clone();
        let send = move || -> Result<(), String> {
            match item_clone.provider.as_str() {
                "github" => {
                    let tok = watchman_engine::vault_get("inbox_trackers", "github_token")
                        .ok()
                        .flatten()
                        .unwrap_or_default();
                    watchman_engine::post_github_item_comment(
                        &item_clone.repo,
                        item_clone.number,
                        &tok,
                        &body_clone,
                    )?;
                    Ok(())
                }
                "linear" => {
                    let tok = watchman_engine::vault_get("inbox_trackers", "linear_api_key")
                        .ok()
                        .flatten()
                        .ok_or("Linear API key not configured")?;
                    watchman_engine::post_linear_comment(&tok, &item_clone.id, &body_clone)?;
                    Ok(())
                }
                "jira" => {
                    let st = watchman_engine::jira_settings_status();
                    let tok = watchman_engine::vault_get("inbox_trackers", "jira_api_token")
                        .ok()
                        .flatten()
                        .ok_or("Jira API token not configured")?;
                    watchman_engine::post_jira_comment(
                        &st.site,
                        &st.email,
                        &tok,
                        &item_clone.identifier,
                        &body_clone,
                    )
                }
                "gitlab" => {
                    let st = watchman_engine::gitlab_settings_status();
                    let tok = watchman_engine::vault_get("inbox_trackers", "gitlab_token")
                        .ok()
                        .flatten()
                        .ok_or("GitLab token not configured")?;
                    let project = item_clone.repo.as_str();
                    watchman_engine::post_gitlab_note(
                        &st.url,
                        project,
                        item_clone.number,
                        &tok,
                        &body_clone,
                    )
                }
                "azuredevops" => {
                    let st = watchman_engine::ado_settings_status();
                    let tok = watchman_engine::vault_get("inbox_trackers", "ado_pat")
                        .ok()
                        .flatten()
                        .ok_or("Azure DevOps PAT not configured")?;
                    let project = item_clone.repo.as_str();
                    watchman_engine::post_ado_comment(
                        &st.url,
                        project,
                        item_clone.number,
                        &tok,
                        &body_clone,
                    )
                }
                other => Err(format!("Posting comments is not supported for `{other}`")),
            }
        };

        let reload_item = item.clone();
        if let Some(handle) = self.app_handle.clone() {
            self.inbox_ext.detail_comment_draft = TextEdit::new("");
            let _ = rune::task::spawn("watchman-inbox-post-comment", move || {
                let res = send();
                handle.update_if(move |s, _| {
                    match res {
                        Ok(()) => {
                            s.push_notice(NoticeKind::Success, "Comment posted", None, Some("inbox"));
                            s.load_inbox_item_details(&reload_item);
                        }
                        Err(e) => {
                            s.push_notice(NoticeKind::Error, "Comment failed", Some(e), Some("inbox"));
                        }
                    }
                    true
                });
            });
        } else if let Err(e) = send() {
            self.push_notice(NoticeKind::Error, "Comment failed", Some(e), Some("inbox"));
        } else {
            self.inbox_ext.detail_comment_draft = TextEdit::new("");
        }
    }

    /// Opens the loaded PR diff in Watchman's native side-by-side Diff Viewer.
    pub fn open_inbox_pr_diff(&mut self, item: &InboxWorkItem) {
        if let Some(ref diff) = self.inbox_ext.detail_pr_diff {
            self.open_file_in_workspace_split(super::WorkspaceViewer::Diff {
                title: format!("PR #{} — {}", item.number, item.title),
                subtitle: item.repo.clone(),
                badge_label: "PR Diff".into(),
                diff_text: diff.clone(),
                full_path: None,
            });
            self.page = Page::Workspace;
        }
    }

    /// Launches a Watchman coding session specifically tasked with repairing failing CI checks on a PR.
    pub fn repair_inbox_pr_checks(&mut self, item: &InboxWorkItem) {
        let failing: Vec<String> = self
            .inbox_ext
            .detail_checks
            .iter()
            .filter(|c| {
                matches!(
                    c.conclusion.to_ascii_lowercase().as_str(),
                    "failure" | "timed_out" | "cancelled" | "action_required"
                )
            })
            .map(|c| format!("- {} ({})", c.name, c.conclusion))
            .collect();
        let mut synthetic = item.clone();
        if !failing.is_empty() {
            synthetic.body = format!(
                "Fix the failing CI checks on PR #{} ({}):\n{}\n\n{}",
                item.number,
                item.title,
                failing.join("\n"),
                item.body
            );
        }
        self.start_session_from_inbox_item(&synthetic);
    }
}

/// Returns all distinct available sender (`From`) email addresses derived from connected accounts
/// and verified incoming/sent messages.
pub fn available_from_addresses(s: &WatchmanState) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push_unique = |addr: &str| {
        let clean = addr.trim();
        if clean.contains('@') && !out.iter().any(|x| x.eq_ignore_ascii_case(clean)) {
            out.push(clean.to_string());
        }
    };
    for acc in &s.engine.email_accounts {
        push_unique(&acc.address);
    }
    for em in &s.engine.emails {
        if em.folder == "sent" {
            push_unique(&em.from);
        } else if em.folder == "incoming" {
            push_unique(&em.to);
        }
    }
    out
}

/// Ensures `InboxFolder` stays referenced cleanly when switching email folder tabs.
pub fn folder_matches(email_folder: &str, folder: InboxFolder) -> bool {
    match folder {
        InboxFolder::Incoming => email_folder == "incoming",
        InboxFolder::Drafts => email_folder == "drafts" || email_folder == "draft",
        InboxFolder::Sent => email_folder == "sent",
    }
}
