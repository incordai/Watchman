//! Add Project dialog state actions: supports adding either a local project folder
//! or cloning a GitHub / Git repository into a chosen parent folder.

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_kit::NoticeKind;

use super::{AddProjectDialogState, AddProjectMode, Page, WatchmanState};

impl WatchmanState {
    /// Opens the Add Project modal so the user can add either a local folder or a GitHub repo.
    /// Topic: add project dialog
    pub fn open_add_project_dialog(&mut self, assign_to_group: Option<String>) {
        // Keep the active clone dialog intact while a background git clone is running.
        if self.proj.add_project_dialog.as_ref().is_some_and(|d| d.busy) {
            return;
        }
        self.proj.close_menu();
        let place = self
            .proj
            .projects_place
            .clone()
            .or_else(|| watchman_engine::default_projects_place().ok())
            .unwrap_or_else(watchman_engine::ensure_default_projects_place);
        self.proj.add_project_dialog = Some(AddProjectDialogState {
            mode: AddProjectMode::Local,
            assign_to_group,
            repo_url_input: TextEdit::default(),
            folder_name_input: TextEdit::default(),
            place,
            error: None,
            busy: false,
        });
    }

    /// Closes the Add Project modal when no clone is actively running.
    /// Topic: add project dialog
    pub fn close_add_project_dialog(&mut self) {
        if self.proj.add_project_dialog.as_ref().is_some_and(|d| d.busy) {
            return;
        }
        self.proj.add_project_dialog = None;
    }

    /// Switches between Local folder and From GitHub tabs inside the Add Project modal.
    /// Topic: add project dialog
    pub fn set_add_project_mode(&mut self, mode: AddProjectMode) {
        if let Some(ref mut dlg) = self.proj.add_project_dialog {
            if dlg.busy {
                return;
            }
            dlg.mode = mode;
            dlg.error = None;
        }
    }

    /// Opens the native folder picker to choose the parent directory for a cloned GitHub project.
    /// Topic: add project dialog
    pub fn pick_add_project_place_dialog(&mut self) {
        // Ignore folder-picker triggers when no dialog is open or a clone is already in flight.
        let Some(dlg) = self.proj.add_project_dialog.as_ref() else {
            return;
        };
        if dlg.busy {
            return;
        }
        let Some(picked) = watchman_engine::pick_folder_dialog("Where should this project be cloned?")
        else {
            return;
        };
        let path = picked.trim().to_string();
        if path.is_empty() {
            return;
        }
        if let Some(ref mut dlg) = self.proj.add_project_dialog {
            if dlg.busy {
                return;
            }
            if let Some(refused) = watchman_engine::refused_project_place(&path) {
                dlg.error = Some(format!(
                    "{path} is {refused}. Pick a folder of its own for projects."
                ));
            } else {
                dlg.error = None;
                dlg.place = path;
            }
        }
    }

    /// Opens the native folder picker to add an existing local project folder to Watchman.
    /// Topic: add project dialog
    pub fn browse_and_add_local_project(&mut self) {
        // Never dismiss or overwrite the dialog while a GitHub clone is in flight.
        if self.proj.add_project_dialog.as_ref().is_some_and(|d| d.busy) {
            return;
        }
        let assign_to_group = self
            .proj
            .add_project_dialog
            .as_ref()
            .and_then(|d| d.assign_to_group.clone());
        let Some(picked) = watchman_engine::pick_folder_dialog("Open project folder") else {
            return;
        };
        let path = picked.trim().to_string();
        if path.is_empty() {
            return;
        }
        if let Some(reason) = watchman_engine::is_refused_project_folder(&path) {
            let msg = format!(
                "Watchman cannot register {reason} as a project folder. Choose a dedicated project subfolder instead."
            );
            if let Some(ref mut dlg) = self.proj.add_project_dialog {
                dlg.error = Some(msg.clone());
            }
            self.push_notice(
                NoticeKind::Error,
                "Folder cannot be added as a project",
                Some(msg),
                Some("projects"),
            );
            return;
        }
        self.proj.add_project_dialog = None;
        self.register_project_folder_async(path, assign_to_group, false);
    }

    /// Validates the GitHub / Git URL and destination folder, clones in a background thread,
    /// and registers the cloned folder as a Watchman project.
    /// Topic: add project dialog
    pub fn confirm_clone_github_project(&mut self) {
        let Some(dlg) = self.proj.add_project_dialog.as_mut() else {
            return;
        };
        if dlg.busy {
            return;
        }
        let raw_url = dlg.repo_url_input.text.trim().to_string();
        let parsed = match watchman_engine::parse_github_clone_url(&raw_url) {
            Ok(p) => p,
            Err(err) => {
                dlg.error = Some(err);
                return;
            }
        };
        let custom_name = dlg.folder_name_input.text.trim().to_string();
        let target_name = if custom_name.is_empty() {
            parsed.suggested_folder_name.clone()
        } else {
            match watchman_engine::valid_project_name(&custom_name) {
                Ok(n) => n,
                Err(err) => {
                    dlg.error = Some(err);
                    return;
                }
            }
        };
        let place = dlg.place.trim().to_string();
        if let Some(refused) = watchman_engine::refused_project_place(&place) {
            dlg.error = Some(format!(
                "{place} is {refused}. Pick a folder of its own for projects."
            ));
            return;
        }

        dlg.error = None;
        dlg.busy = true;
        let assign_to_group = dlg.assign_to_group.clone();
        let Some(handle) = self.app_handle.clone() else {
            dlg.busy = false;
            return;
        };

        watchman_engine::app_log_line(
            "projects.clone.start",
            &format!("url={} place={} folder={}", parsed.clone_url, place, target_name),
        );
        std::thread::spawn(move || {
            let folder_opt = (!custom_name.is_empty()).then_some(custom_name.as_str());
            let cloned = watchman_engine::clone_project_from_git(&raw_url, &place, folder_opt);
            match cloned {
                Ok(cloned_path) => {
                    let reg = watchman_engine::register_project_folder(&cloned_path, None);
                    if reg.is_ok() {
                        let _ = watchman_engine::sync_project_env_secrets_once(&cloned_path);
                    }
                    handle.update(move |st, _| match reg {
                        Ok(_) => {
                            watchman_engine::app_log_line(
                                "projects.clone.ok",
                                &format!("path={cloned_path}"),
                            );
                            st.proj.projects_place = Some(place);
                            st.proj.add_project_dialog = None;
                            st.finish_added_project_refresh(
                                cloned_path,
                                assign_to_group,
                                "Cloned from GitHub",
                            );
                        }
                        Err(err) => {
                            // Clone succeeded on disk, so log the registration failure and notify the user clearly.
                            let msg = format!("Cloned, but could not register project: {err}");
                            watchman_engine::app_log_line("projects.clone.err", &msg);
                            if let Some(ref mut d) = st.proj.add_project_dialog {
                                d.busy = false;
                                d.error = Some(msg.clone());
                            }
                            st.push_notice(
                                NoticeKind::Error,
                                "Could not register cloned project",
                                Some(msg),
                                Some("projects"),
                            );
                        }
                    });
                }
                Err(err) => {
                    watchman_engine::app_log_line("projects.clone.err", &err);
                    handle.update(move |st, _| {
                        if let Some(ref mut d) = st.proj.add_project_dialog {
                            d.busy = false;
                            d.error = Some(err.clone());
                        }
                        st.push_notice(
                            NoticeKind::Error,
                            "Could not clone repository",
                            Some(err),
                            Some("projects"),
                        );
                    });
                }
            }
        });
    }

    /// Registers a local folder with `inmem` in the background and refreshes project views.
    /// Topic: add project dialog
    pub(crate) fn register_project_folder_async(
        &mut self,
        path: String,
        assign_to_group: Option<String>,
        already_cloned: bool,
    ) {
        // Persist prefs only after `register_project_folder` succeeds inside `finish_added_project_refresh`.
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let target = path.clone();
        std::thread::spawn(move || {
            let res = watchman_engine::register_project_folder(&target, None);
            if res.is_ok() {
                if !already_cloned {
                    let _ = watchman_engine::ensure_project_repository(&target, false);
                }
                let _ = watchman_engine::sync_project_env_secrets_once(&target);
            }
            handle.update(move |st, _| match res {
                Ok(_) => {
                    st.finish_added_project_refresh(target, assign_to_group, "Project added");
                }
                Err(e) => {
                    st.push_notice(
                        NoticeKind::Error,
                        "Could not add project",
                        Some(e),
                        Some("projects"),
                    );
                }
            });
        });
    }

    /// Updates local prefs, selects the newly added project if already listed, and refreshes engines.
    /// Topic: add project dialog
    fn finish_added_project_refresh(
        &mut self,
        target: String,
        assign_to_group: Option<String>,
        notice_title: &str,
    ) {
        self.proj.prefs = watchman_engine::load_project_prefs();
        let a = self.proj.appearance_mut(&target);
        a.archived = false;
        if let Some(gid) = assign_to_group {
            a.group_id = Some(gid);
        }
        self.persist_project_prefs();
        self.hydrate_saved_project_logos();
        self.refresh_engines();
        self.refresh_automations();
        self.refresh_memory_dashboard();
        self.refresh_topics_projects_and_list();
        self.refresh_tool_records_projects_and_data();

        // Insert into the sidebar list immediately so the newly added or cloned project
        // can be selected right away without waiting for the async engine refresh round-trip.
        let norm = watchman_engine::normalize_project_key(&target);
        let idx = if let Some(existing_idx) = self
            .engine
            .projects
            .iter()
            .position(|p| watchman_engine::normalize_project_key(&p.path) == norm)
        {
            existing_idx
        } else {
            let folder_name = std::path::Path::new(&target)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&target)
                .to_string();
            self.engine.projects.insert(
                0,
                watchman_engine::ProjectItem {
                    id: folder_name.to_ascii_lowercase(),
                    name: folder_name,
                    path: target.clone(),
                    branch: "main".into(),
                    branches: vec!["main".into()],
                    additions: 0,
                    deletions: 0,
                    pinned: false,
                },
            );
            0
        };
        self.select_project(idx);
        self.navigate(Page::Workspace);
        self.push_notice(
            NoticeKind::Success,
            notice_title,
            Some(target),
            Some("projects"),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies Add Project dialog opens, switches between Local and GitHub modes, validates bad URLs, and closes cleanly.
    /// Topic: tests
    #[test]
    fn add_project_dialog_switches_modes_and_validates_github_url() {
        let mut st = WatchmanState::default();
        st.proj.persist_to_disk = false;
        st.open_add_project_dialog(Some("grp-1".into()));
        let dlg = st.proj.add_project_dialog.as_ref().expect("dialog opened");
        assert_eq!(dlg.mode, AddProjectMode::Local);
        assert_eq!(dlg.assign_to_group.as_deref(), Some("grp-1"));

        st.set_add_project_mode(AddProjectMode::GitHub);
        assert_eq!(
            st.proj.add_project_dialog.as_ref().expect("open").mode,
            AddProjectMode::GitHub
        );

        // Empty URL should report an inline validation error without flipping busy.
        st.confirm_clone_github_project();
        let dlg = st.proj.add_project_dialog.as_ref().expect("still open");
        assert!(!dlg.busy);
        assert!(dlg.error.is_some());

        st.close_add_project_dialog();
        assert!(st.proj.add_project_dialog.is_none());
    }
}
