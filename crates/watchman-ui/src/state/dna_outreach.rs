//! Reactive Settings › DNA › Agent › Outreach actions for Company Email Sender Selection,
//! Strictly Separated Investor vs. User Email Templates, and Platform Posting Rules.
//!
//! Topic: uma email and platform policies

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{
    OutreachEmailTemplate, delete_outreach_template_live, fetch_outreach_templates_live,
    fetch_platform_rules_live, fetch_uma_email_accounts_live, save_outreach_sender_emails_live,
    save_outreach_template_live,
};

use super::WatchmanState;

impl WatchmanState {
    /// Refreshes live company email accounts, separated templates, and platform rules off-thread.
    /// Topic: uma email access
    pub fn refresh_uma_email_and_rules_action(&mut self) {
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let accts = fetch_uma_email_accounts_live().ok();
            let tpls = fetch_outreach_templates_live(None).ok();
            let rules = fetch_platform_rules_live().ok();
            app.update_if(move |st, _| {
                if let Some(a) = accts {
                    st.dna.outreach_investor_sender =
                        TextEdit::new(a.investor_sender_email.as_deref().unwrap_or(""));
                    st.dna.outreach_user_sender =
                        TextEdit::new(a.user_sender_email.as_deref().unwrap_or(""));
                    st.dna.email_accounts = a;
                }
                if let Some(list) = tpls {
                    st.dna.email_templates = list;
                    st.hydrate_selected_email_template_editor();
                }
                if let Some(r) = rules {
                    st.dna.platform_rules = r;
                }
                true
            });
        });
    }

    /// Saves strictly separated Investor vs. User company sender email overrides to Inagent.
    /// Topic: uma email access
    pub fn save_outreach_sender_emails_action(&mut self) {
        let inv = self.dna.outreach_investor_sender.text.trim().to_string();
        let usr = self.dna.outreach_user_sender.text.trim().to_string();
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = save_outreach_sender_emails_live(&inv, &usr);
            let accts = fetch_uma_email_accounts_live().ok();
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                if let Some(a) = accts {
                    st.dna.email_accounts = a;
                }
                match res {
                    Ok(()) => {
                        st.dna.notice = Some(
                            "Saved separate Investor & User sender email addresses in Inagent."
                                .into(),
                        );
                    }
                    Err(e) => st.dna.error = Some(format!("Save sender emails failed: {e}")),
                }
                true
            });
        });
    }

    /// Switches the active email template editor pool strictly between `investors` and `users_customers`.
    /// Topic: uma email templates
    pub fn select_email_template_pool_action(&mut self, pool: &str) {
        let norm = if pool == "investors" {
            "investors"
        } else {
            "users_customers"
        };
        self.dna.email_tpl_pool = norm.to_string();
        self.dna.email_tpl_dd_open = false;
        // Pick the first template belonging strictly to the newly selected pool.
        let next_id = self
            .dna
            .email_templates
            .iter()
            .find(|t| t.pool == norm)
            .map(|t| t.id.clone())
            .unwrap_or_default();
        self.dna.email_tpl_selected_id = next_id;
        self.hydrate_selected_email_template_editor();
    }

    /// Selects one pool-scoped email template by id and loads its subject/body into the editor.
    /// Topic: uma email templates
    pub fn select_email_template_id_action(&mut self, id: String) {
        self.dna.email_tpl_selected_id = id;
        self.dna.email_tpl_dd_open = false;
        self.hydrate_selected_email_template_editor();
    }

    /// Hydrates the template subject/body `TextEdit` fields from the currently selected template.
    /// Topic: uma email templates
    pub fn hydrate_selected_email_template_editor(&mut self) {
        let pool = self.dna.email_tpl_pool.as_str();
        let hit = self
            .dna
            .email_templates
            .iter()
            .find(|t| t.id == self.dna.email_tpl_selected_id && t.pool == pool)
            .or_else(|| self.dna.email_templates.iter().find(|t| t.pool == pool))
            .cloned();
        if let Some(tpl) = hit {
            self.dna.email_tpl_selected_id = tpl.id;
            self.dna.email_tpl_subject = TextEdit::new(&tpl.subject_template);
            self.dna.email_tpl_body = TextEdit::new(&tpl.body_template);
        }
    }

    /// Saves edits to the currently selected email template (enforcing strict pool purity in Inagent).
    /// Topic: uma email templates
    pub fn save_email_template_action(&mut self) {
        let pool = self.dna.email_tpl_pool.clone();
        let id = self.dna.email_tpl_selected_id.trim().to_string();
        if id.is_empty() {
            self.dna.error = Some("Select a template first.".into());
            return;
        }
        let existing = self.dna.email_templates.iter().find(|t| t.id == id);
        let tpl = OutreachEmailTemplate {
            id: id.clone(),
            pool,
            purpose: existing
                .map(|e| e.purpose.clone())
                .unwrap_or_else(|| "cold_intro".into()),
            label: existing
                .map(|e| e.label.clone())
                .unwrap_or_else(|| id.clone()),
            description: existing.map(|e| e.description.clone()).unwrap_or_default(),
            subject_template: self.dna.email_tpl_subject.text.trim().to_string(),
            body_template: self.dna.email_tpl_body.text.trim().to_string(),
            builtin: false,
        };
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = save_outreach_template_live(&tpl);
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                match res {
                    Ok(all) => {
                        st.dna.email_templates = all;
                        st.hydrate_selected_email_template_editor();
                        st.dna.notice = Some(format!("Saved email template `{id}`."));
                    }
                    Err(e) => st.dna.error = Some(format!("Save template failed: {e}")),
                }
                true
            });
        });
    }

    /// Resets the currently selected template back to its built-in default (deletes custom override).
    /// Topic: uma email templates
    pub fn reset_email_template_action(&mut self) {
        let id = self.dna.email_tpl_selected_id.trim().to_string();
        if id.is_empty() {
            return;
        }
        let Some(app) = self.app_handle.clone() else {
            return;
        };
        self.dna.outreach_busy = true;
        self.dna.error = None;
        std::thread::spawn(move || {
            let res = delete_outreach_template_live(&id);
            app.update_if(move |st, _| {
                st.dna.outreach_busy = false;
                match res {
                    Ok(all) => {
                        st.dna.email_templates = all;
                        st.hydrate_selected_email_template_editor();
                        st.dna.notice = Some(format!("Reset template `{id}` to default."));
                    }
                    Err(e) => st.dna.error = Some(format!("Reset template failed: {e}")),
                }
                true
            });
        });
    }
}
