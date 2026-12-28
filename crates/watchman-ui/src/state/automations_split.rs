//! Independent Automations toggles & selection helpers separating free Static Checks,
//! free Insi (with opt-in Insi AI Research off by default), and opt-in AI Auditor (`llm_enabled`).
//!
//! Topic: automations split

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::same_project_ref;
use watchman_kit::NoticeKind;

use super::WatchmanState;
use super::automations::{AuditorDraftState, AuditorViewTab, BuiltinSelection};

impl WatchmanState {
    /// Opens a brand-new folder draft shared by Static Checks, Insi, or AI Auditor setup.
    /// Topic: automations split
    pub(crate) fn init_new_folder_automation_draft(&mut self, default_tab: AuditorViewTab) {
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
        d.insi_mins_in = TextEdit::new(d.settings.insi_daily_minutes.unwrap_or(60).to_string());
        self.auto.auditor_draft = d;
        self.auto.auditor_tab = default_tab;
    }

    /// Opens the dedicated free Static Checks panel for `folder` (0 AI tokens, ON by default).
    /// Topic: automations split
    pub(crate) fn open_static_checks_builtin(&mut self, folder: Option<String>) {
        match folder {
            None => self.init_new_folder_automation_draft(AuditorViewTab::Settings),
            Some(f) => {
                self.load_auditor_draft(&f);
                self.auto.auditor_tab = AuditorViewTab::Findings;
                self.refresh_auditor_findings(&f);
            }
        }
    }

    /// Opens the dedicated Insi verification panel for `folder` (0 AI by default; AI Research OFF).
    /// Topic: automations split
    pub(crate) fn open_insi_builtin(&mut self, folder: Option<String>) {
        match folder {
            None => self.init_new_folder_automation_draft(AuditorViewTab::Settings),
            Some(f) => {
                self.load_auditor_draft(&f);
                self.auto.auditor_tab = AuditorViewTab::Checks;
                self.refresh_auditor_insi_report(&f);
                self.refresh_insi_errors(&f);
            }
        }
    }

    /// Toggles AI Auditor (`llm_enabled`, AI-only) independently without turning off free
    /// Static Checks or Insi. Persists immediately to `inmem`.
    /// Topic: automations split
    pub fn toggle_ai_auditor_llm_action(&mut self, enabled: bool) {
        self.auto.audit_state.settings.llm_enabled = enabled;
        self.auto.auditor_draft.settings.llm_enabled = enabled;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = (|| {
                let mut fresh = watchman_engine::fetch_audit_state_live(None)?.settings;
                fresh.llm_enabled = enabled;
                watchman_engine::save_audit_settings_live(&fresh)
            })();
            handle.update(move |s, _| match res {
                Ok(next) => {
                    s.auto.audit_state = next;
                    s.auto.auditor_draft.settings.llm_enabled =
                        s.auto.audit_state.settings.llm_enabled;
                }
                Err(e) => {
                    s.refresh_automations();
                    s.push_notice(
                        NoticeKind::Error,
                        "AI Auditor switch failed",
                        Some(e),
                        Some("auditor"),
                    );
                }
            });
        });
    }

    /// Toggles Insi test & verification runner independently (`insi_daily_minutes`: 60 when ON,
    /// 0 when OFF) without affecting free Static Checks or AI Auditor.
    /// Topic: automations split
    pub fn toggle_insi_enabled_action(&mut self, enabled: bool) {
        let mins = if enabled { 60 } else { 0 };
        self.auto.audit_state.settings.insi_daily_minutes = Some(mins);
        self.auto.auditor_draft.settings.insi_daily_minutes = Some(mins);
        self.auto.auditor_draft.insi_mins_in = TextEdit::new(mins.to_string());
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = (|| {
                let mut fresh = watchman_engine::fetch_audit_state_live(None)?.settings;
                fresh.insi_daily_minutes = Some(mins);
                watchman_engine::save_audit_settings_live(&fresh)
            })();
            handle.update(move |s, _| match res {
                Ok(next) => {
                    s.auto.audit_state = next;
                    s.auto.auditor_draft.settings.insi_daily_minutes =
                        s.auto.audit_state.settings.insi_daily_minutes;
                }
                Err(e) => {
                    s.refresh_automations();
                    s.push_notice(
                        NoticeKind::Error,
                        "Insi switch failed",
                        Some(e),
                        Some("insi"),
                    );
                }
            });
        });
    }

    /// Toggles opt-in Insi AI Research (`insi_research`, OFF by default) independently.
    /// Topic: automations split
    pub fn toggle_insi_research_action(&mut self, enabled: bool) {
        self.auto.audit_state.settings.insi_research = Some(enabled);
        self.auto.auditor_draft.settings.insi_research = Some(enabled);
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let res = (|| {
                let mut fresh = watchman_engine::fetch_audit_state_live(None)?.settings;
                fresh.insi_research = Some(enabled);
                watchman_engine::save_audit_settings_live(&fresh)
            })();
            handle.update(move |s, _| match res {
                Ok(next) => {
                    s.auto.audit_state = next;
                    s.auto.auditor_draft.settings.insi_research =
                        s.auto.audit_state.settings.insi_research;
                }
                Err(e) => {
                    s.refresh_automations();
                    s.push_notice(
                        NoticeKind::Error,
                        "Insi AI Research switch failed",
                        Some(e),
                        Some("insi"),
                    );
                }
            });
        });
    }

    /// Re-syncs Static Checks or Insi drafts when Automations refreshes in the background.
    /// Topic: automations split
    pub(crate) fn resync_split_builtin_draft(&mut self) {
        match self.auto.selection.clone() {
            Some(BuiltinSelection::StaticChecks(Some(folder)))
            | Some(BuiltinSelection::Insi(Some(folder)))
                if !self.auto.auditor_draft.dirty =>
            {
                self.load_auditor_draft(&folder);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies Static Checks, Insi, Insi AI Research, and AI Auditor toggle independently with
    /// safe zero-token defaults (Static Checks ON, Insi ON, Insi AI Research OFF, AI Auditor OFF).
    /// Topic: tests
    #[test]
    fn static_checks_insi_and_ai_auditor_toggle_independently() {
        let mut s = WatchmanState::default();
        assert!(s.auto.audit_state.settings.enabled);
        assert!(!s.auto.audit_state.settings.llm_enabled);
        assert_eq!(s.auto.audit_state.settings.insi_research, Some(false));
        assert!(s.auto.audit_state.settings.insi_daily_minutes.unwrap_or(60) > 0);

        s.toggle_ai_auditor_llm_action(true);
        assert!(s.auto.audit_state.settings.llm_enabled);
        assert!(s.auto.audit_state.settings.enabled);

        s.toggle_insi_enabled_action(false);
        assert_eq!(s.auto.audit_state.settings.insi_daily_minutes, Some(0));
        assert!(s.auto.audit_state.settings.llm_enabled);

        s.toggle_insi_research_action(true);
        assert_eq!(s.auto.audit_state.settings.insi_research, Some(true));
    }
}
