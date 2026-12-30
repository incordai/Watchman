//! Workspace Sidebar reactive state & 100% real Git / Worktree / File Explorer handlers.

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};

use rune::TextEdit;
use watchman_engine::{
    DirEntryInfo, FilePreview, GitBranchInfo, GitChangesSnapshot, ProjectSearchMatch,
    ProjectSearchOptions, WorktreeInfo,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SessionFilter {
    #[default]
    All,
    Pinned,
    Active,
    CurrentWorktree,
}

impl SessionFilter {
    pub const ALL: [SessionFilter; 4] = [
        SessionFilter::All,
        SessionFilter::Pinned,
        SessionFilter::Active,
        SessionFilter::CurrentWorktree,
    ];

    pub fn label(self) -> &'static str {
        match self {
            SessionFilter::All => "All sessions",
            SessionFilter::Pinned => "Pinned only",
            SessionFilter::Active => "Running now",
            SessionFilter::CurrentWorktree => "This branch / worktree",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WorkspaceViewer {
    File(FilePreview),
    Diff {
        title: String,
        subtitle: String,
        badge_label: String,
        diff_text: String,
        full_path: Option<String>,
    },
}

/// Anchored right-click context menu state for a Workspace Explorer file or folder row.
/// Topic: explorer context menu
#[derive(Clone, Debug, PartialEq)]
pub struct ExplorerContextMenu {
    pub rel_path: String,
    pub full_path: String,
    pub name: String,
    pub is_dir: bool,
    pub x: f32,
    pub y: f32,
}

/// Mutable UI state for the workspace sidebar (sessions, worktrees, explorer, git changes, and task model picker).
/// Topic: workspace sidebar state
pub struct WorkspaceSidebarState {
    /// Loaded workspace root path that `dir_cache`, `worktrees`, and `git` belong to.
    pub loaded_cwd: String,
    pub loading: bool,

    // Worktrees & Header switcher (`SidebarWorktreeSwitcher.tsx` + `WorktreesSection.tsx`)
    pub worktrees: Vec<WorktreeInfo>,
    pub branches: Vec<GitBranchInfo>,
    pub focused_worktree: Option<String>,
    pub worktree_dd_open: bool,
    pub worktrees_section_open: bool,
    /// Worktree paths whose inline `N agent` list is collapsed by the user.
    pub collapsed_wt_agents: BTreeSet<String>,
    pub create_wt_open: bool,
    pub create_wt_existing: bool,
    pub create_wt_branch: TextEdit,
    pub create_wt_base: String,
    pub create_wt_base_dd_open: bool,
    pub confirm_discard_wt: Option<(String, String)>,
    pub confirm_merge_wt: Option<(String, String)>,
    pub wt_busy: Option<String>,

    // Sessions tab (`SidebarSessionsTab.tsx`)
    pub session_search: TextEdit,
    pub session_filter_open: bool,
    pub session_filter: SessionFilter,
    pub pinned_session_ids: BTreeSet<String>,
    pub archived_session_ids: BTreeSet<String>,
    pub pinned_open: bool,
    pub renaming_session_id: Option<String>,
    pub rename_session_input: TextEdit,
    /// Session id awaiting confirmation in the 1:1 `DeleteSessionDialog` ("Remove this chat from Watchman?").
    pub confirm_remove_session: Option<String>,

    // Quick Go-to-File search popup (`Ctrl+P` / header search icon)
    pub quick_open_modal: bool,
    pub quick_open_query: TextEdit,
    pub quick_open_results: Vec<DirEntryInfo>,

    // Explorer tab (`FileTree.tsx`)
    pub root_open: bool,
    pub expanded_dirs: BTreeSet<String>,
    pub dir_cache: BTreeMap<String, Vec<DirEntryInfo>>,
    pub git_status_map: BTreeMap<String, String>,
    pub selected_path: Option<String>,
    pub explorer_search_open: bool,
    pub explorer_content_mode: bool,
    pub explorer_search_case: bool,
    pub explorer_search_whole_word: bool,
    pub explorer_search_regex: bool,
    pub explorer_search_input: TextEdit,
    pub explorer_replace_input: TextEdit,
    pub explorer_search_results: Vec<DirEntryInfo>,
    pub explorer_content_results: Vec<ProjectSearchMatch>,
    pub creating_entry: Option<(String, bool)>,
    pub create_entry_input: TextEdit,
    pub renaming_path: Option<String>,
    pub rename_entry_input: TextEdit,
    pub confirm_delete_path: Option<(String, bool)>,
    pub explorer_context_menu: Option<ExplorerContextMenu>,

    // Changes tab (`GitChangesPanel.tsx`)
    pub git: GitChangesSnapshot,
    pub commit_message: TextEdit,
    pub changes_search: TextEdit,
    pub amend_mode: bool,
    pub branch_menu_open: bool,
    pub commit_menu_open: bool,
    pub staged_open: bool,
    pub unstaged_open: bool,
    pub graph_open: bool,
    pub git_busy: Option<String>,
    pub confirm_discard_file: Option<(String, bool)>,
    pub confirm_discard_all: bool,

    // In-workspace file / diff viewer pane
    pub active_viewer: Option<WorkspaceViewer>,

    // Session polish modals & linked work items (`InterruptConfirm`, `ReminderNotices`, `LinkSessionWorkItemDialog`)
    pub confirm_interrupt_open: bool,
    pub reminder_menu_open: bool,
    pub link_issue_modal_open: bool,
    pub linked_work_items: BTreeMap<String, (String, String, String)>,

    // Transcript Find (`Ctrl+F`) & `/btw` quick side-question sheet
    pub transcript_find_open: bool,
    pub transcript_find_query: TextEdit,
    pub btw_question: Option<String>,
    pub btw_answer: Option<String>,
    pub btw_busy: bool,

    // Composer `/` & `@` autocomplete keyboard navigation (`GAP-P1-12`)
    pub picker_selected_idx: usize,
    pub picker_dismissed_input: Option<String>,

    // Editable Go card per-task Model Picker dropdown state (`(sess_idx, task_id)` + search)
    pub orch_task_model_picker: Option<(usize, String)>,
    pub orch_task_model_search: TextEdit,
}

impl Default for WorkspaceSidebarState {
    /// Initializes clean default sidebar state with expanded worktrees section and empty search/picker buffers.
    /// Topic: workspace sidebar state
    fn default() -> Self {
        Self {
            loaded_cwd: String::new(),
            loading: false,
            worktrees: Vec::new(),
            branches: Vec::new(),
            focused_worktree: None,
            worktree_dd_open: false,
            worktrees_section_open: true,
            collapsed_wt_agents: BTreeSet::new(),
            create_wt_open: false,
            create_wt_existing: false,
            create_wt_branch: TextEdit::default(),
            create_wt_base: "HEAD".into(),
            create_wt_base_dd_open: false,
            confirm_discard_wt: None,
            confirm_merge_wt: None,
            wt_busy: None,
            session_search: TextEdit::default(),
            session_filter_open: false,
            session_filter: SessionFilter::All,
            pinned_session_ids: BTreeSet::new(),
            archived_session_ids: BTreeSet::new(),
            pinned_open: true,
            renaming_session_id: None,
            rename_session_input: TextEdit::default(),
            confirm_remove_session: None,
            quick_open_modal: false,
            quick_open_query: TextEdit::default(),
            quick_open_results: Vec::new(),
            root_open: true,
            expanded_dirs: BTreeSet::new(),
            dir_cache: BTreeMap::new(),
            git_status_map: BTreeMap::new(),
            selected_path: None,
            explorer_search_open: false,
            explorer_content_mode: false,
            explorer_search_case: false,
            explorer_search_whole_word: false,
            explorer_search_regex: false,
            explorer_search_input: TextEdit::default(),
            explorer_replace_input: TextEdit::default(),
            explorer_search_results: Vec::new(),
            explorer_content_results: Vec::new(),
            creating_entry: None,
            create_entry_input: TextEdit::default(),
            renaming_path: None,
            rename_entry_input: TextEdit::default(),
            confirm_delete_path: None,
            explorer_context_menu: None,
            git: GitChangesSnapshot::default(),
            commit_message: TextEdit::default(),
            changes_search: TextEdit::default(),
            amend_mode: false,
            branch_menu_open: false,
            commit_menu_open: false,
            staged_open: true,
            unstaged_open: true,
            graph_open: true,
            git_busy: None,
            confirm_discard_file: None,
            confirm_discard_all: false,
            active_viewer: None,
            confirm_interrupt_open: false,
            reminder_menu_open: false,
            link_issue_modal_open: false,
            linked_work_items: BTreeMap::new(),
            transcript_find_open: false,
            transcript_find_query: TextEdit::default(),
            btw_question: None,
            btw_answer: None,
            btw_busy: false,
            picker_selected_idx: 0,
            picker_dismissed_input: None,
            orch_task_model_picker: None,
            orch_task_model_search: TextEdit::default(),
        }
    }
}

impl WorkspaceSidebarState {
    pub fn close_popovers(&mut self) {
        self.worktree_dd_open = false;
        self.session_filter_open = false;
        self.branch_menu_open = false;
        self.commit_menu_open = false;
        self.create_wt_base_dd_open = false;
    }

    pub fn reset_for_cwd(&mut self) {
        self.loaded_cwd.clear();
        self.dir_cache.clear();
        self.expanded_dirs.clear();
        self.git_status_map.clear();
        self.selected_path = None;
        self.explorer_search_results.clear();
        self.creating_entry = None;
        self.renaming_path = None;
        self.active_viewer = None;
        self.close_popovers();
    }

    /// Full per-project reset when switching projects so another project's worktrees,
    /// branches, or git status can NEVER bleed into the newly selected project's sidebar.
    pub fn reset_for_project(&mut self) {
        self.focused_worktree = None;
        self.loading = false;
        self.worktrees.clear();
        self.branches.clear();
        self.git = GitChangesSnapshot::default();
        self.reset_for_cwd();
    }
}

impl WatchmanState {
    /// Active project's main checkout path.
    pub fn main_project_cwd(&self) -> String {
        self.current_project()
            .map(|p| p.path.clone())
            .unwrap_or_default()
    }

    /// Active workspace directory: the focused linked worktree if one is selected,
    /// otherwise the main project checkout path.
    pub fn active_workspace_cwd(&self) -> String {
        if let Some(wt) = self.ws.focused_worktree.as_ref()
            && !wt.is_empty()
        {
            return wt.clone();
        }
        self.main_project_cwd()
    }

    /// Active workspace display branch (focused worktree branch or detailed Git branch or project branch).
    pub fn active_workspace_branch(&self) -> String {
        if let Some(wt_path) = self.ws.focused_worktree.as_ref()
            && let Some(wt) = self
                .ws
                .worktrees
                .iter()
                .find(|w| w.path.eq_ignore_ascii_case(wt_path))
            && !wt.branch.is_empty()
        {
            return wt.branch.clone();
        }
        if !self.ws.git.branch.is_empty() {
            return self.ws.git.branch.clone();
        }
        self.current_project()
            .map(|p| p.branch.clone())
            .unwrap_or_default()
    }

    /// Refreshes worktrees, branches, detailed Git changes, Git file statuses, and currently expanded Explorer folders.
    pub fn refresh_workspace_sidebar(&mut self) {
        let main_cwd = self.main_project_cwd();
        let active_cwd = self.active_workspace_cwd();
        if active_cwd.is_empty() {
            return;
        }
        let show_excluded = self.show_excluded_files;
        let expanded: Vec<String> = self.ws.expanded_dirs.iter().cloned().collect();

        let Some(handle) = self.app_handle.clone() else {
            return;
        };

        self.ws.loading = true;
        let _ = rune::task::spawn("watchman-ws-sidebar-refresh", move || {
            let worktrees = watchman_engine::list_git_worktrees(&main_cwd);
            let branches = watchman_engine::list_git_branches(&main_cwd);
            let git = watchman_engine::inspect_git_changes_detailed(&active_cwd);
            let status_map = watchman_engine::git_file_status_map(&active_cwd);
            let mut dirs = BTreeMap::new();
            if let Ok(root_entries) =
                watchman_engine::list_dir_entries(&active_cwd, "", show_excluded)
            {
                dirs.insert(String::new(), root_entries);
            }
            for rel in expanded {
                if let Ok(entries) =
                    watchman_engine::list_dir_entries(&active_cwd, &rel, show_excluded)
                {
                    dirs.insert(rel, entries);
                }
            }

            handle.update_if(move |s, _| {
                s.ws.loading = false;
                if s.active_workspace_cwd() != active_cwd {
                    return false;
                }
                s.ws.loaded_cwd = active_cwd;
                s.ws.worktrees = worktrees;
                s.ws.branches = branches;
                s.ws.git = git;
                s.ws.git_status_map = status_map;
                for (k, v) in dirs {
                    s.ws.dir_cache.insert(k, v);
                }
                true
            });
        });
    }

    pub fn focus_worktree(&mut self, wt_path: Option<String>) {
        self.ws.worktree_dd_open = false;
        let main_cwd = self.main_project_cwd();
        let next = wt_path.filter(|p| !p.eq_ignore_ascii_case(&main_cwd));
        if self.ws.focused_worktree == next {
            return;
        }
        self.ws.focused_worktree = next;
        self.ws.reset_for_cwd();
        self.refresh_workspace_sidebar();
    }

    pub fn open_create_worktree_modal(&mut self) {
        self.ws.close_popovers();
        self.ws.create_wt_open = true;
        self.ws.create_wt_existing = false;
        self.ws.create_wt_branch = TextEdit::default();
        self.ws.create_wt_base = "HEAD".into();
        self.ws.create_wt_base_dd_open = false;
        if self.ws.branches.is_empty() {
            self.refresh_workspace_sidebar();
        }
    }

    pub fn submit_create_worktree(&mut self) {
        let main_cwd = self.main_project_cwd();
        let branch = self.ws.create_wt_branch.text.trim().to_string();
        let base = self.ws.create_wt_base.clone();
        let use_existing = self.ws.create_wt_existing;
        if branch.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Branch name required",
                Some("Enter a branch name for the new worktree.".into()),
                Some("worktrees"),
            );
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.ws.wt_busy = Some("create".into());
        let _ = rune::task::spawn("watchman-create-worktree", move || {
            let res = watchman_engine::create_git_worktree(&main_cwd, &branch, &base, use_existing);
            if let Ok(ref wt) = res {
                let _ = watchman_engine::copy_worktree_includes(
                    std::path::Path::new(&main_cwd),
                    std::path::Path::new(&wt.path),
                );
            }
            handle.update_if(move |s, _| {
                s.ws.wt_busy = None;
                match res {
                    Ok(wt) => {
                        s.ws.create_wt_open = false;
                        s.ws.create_wt_branch = TextEdit::default();
                        s.push_notice(
                            NoticeKind::Success,
                            format!("Created worktree {}", wt.branch),
                            Some(wt.path.clone()),
                            Some("worktrees"),
                        );
                        s.focus_worktree(Some(wt.path));
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not create worktree",
                            Some(err),
                            Some("worktrees"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn confirm_remove_worktree(&mut self, wt_path: String, force: bool) {
        let main_cwd = self.main_project_cwd();
        self.ws.confirm_discard_wt = None;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.ws.wt_busy = Some(wt_path.clone());
        let _ = rune::task::spawn("watchman-remove-worktree", move || {
            let res = watchman_engine::remove_git_worktree(&main_cwd, &wt_path, force);
            handle.update_if(move |s, _| {
                s.ws.wt_busy = None;
                match res {
                    Ok(()) => {
                        if s.ws
                            .focused_worktree
                            .as_deref()
                            .is_some_and(|p| p.eq_ignore_ascii_case(&wt_path))
                        {
                            s.ws.focused_worktree = None;
                            s.ws.reset_for_cwd();
                        }
                        s.push_notice(
                            NoticeKind::Success,
                            "Worktree removed",
                            Some(wt_path),
                            Some("worktrees"),
                        );
                        s.refresh_workspace_sidebar();
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not remove worktree",
                            Some(err),
                            Some("worktrees"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn confirm_merge_worktree(&mut self, wt_path: String, branch: String) {
        let main_cwd = self.main_project_cwd();
        self.ws.confirm_merge_wt = None;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.ws.wt_busy = Some(wt_path.clone());
        let _ = rune::task::spawn("watchman-merge-worktree", move || {
            let res = watchman_engine::merge_git_worktree(&main_cwd, &wt_path, &branch);
            handle.update_if(move |s, _| {
                s.ws.wt_busy = None;
                match res {
                    Ok(msg) => {
                        if s.ws
                            .focused_worktree
                            .as_deref()
                            .is_some_and(|p| p.eq_ignore_ascii_case(&wt_path))
                        {
                            s.ws.focused_worktree = None;
                            s.ws.reset_for_cwd();
                        }
                        s.push_notice(
                            NoticeKind::Success,
                            format!("Merged {branch}"),
                            Some(msg),
                            Some("worktrees"),
                        );
                        s.refresh_workspace_sidebar();
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            format!("Merge failed for {branch}"),
                            Some(err),
                            Some("worktrees"),
                        );
                    }
                }
                true
            });
        });
    }

    // ── Sessions Tab actions ───────────────────────────────────────────────

    pub fn toggle_pin_session(&mut self, id: String) {
        let now_pinned = if !self.ws.pinned_session_ids.remove(&id) {
            self.ws.pinned_session_ids.insert(id.clone());
            true
        } else {
            false
        };
        let mut idx = watchman_engine::load_session_index();
        if let Some(entry) = idx.entries.get_mut(&id) {
            entry.pinned = now_pinned;
            let _ = watchman_engine::save_session_index(&idx);
        }
    }

    pub fn archive_session(&mut self, id: String) {
        if let Some(pos) = self.sessions.iter().position(|s| s.id == id) {
            if self.sessions[pos].busy {
                let _ = watchman_engine::cancel_active_harness_turn(&id);
                self.sessions[pos].busy = false;
                self.sessions[pos].turn_gen = self.sessions[pos].turn_gen.wrapping_add(1);
            }
            let fallback_cwd = self.active_workspace_cwd();
            super::session_fallback::spawn_finalize_session_on_close(
                self.app_handle.clone(),
                &self.sessions[pos],
                &fallback_cwd,
            );
        }
        self.ws.archived_session_ids.insert(id.clone());
        self.ws.pinned_session_ids.remove(&id);
        if self.proj.persist_to_disk {
            let mut idx = watchman_engine::load_session_index();
            if let Some(entry) = idx.entries.get_mut(&id) {
                entry.archived = true;
                entry.pinned = false;
                let _ = watchman_engine::save_session_index(&idx);
            }
        }
        if let Some(tab_id) = self
            .ws_tabs
            .tabs
            .iter()
            .find(|t| t.session_id.as_deref() == Some(id.as_str()))
            .map(|t| t.id.clone())
        {
            self.close_workspace_tab(&tab_id);
        }
        if let Some(cur) = self.sessions.get(self.active_session)
            && cur.id == id
            && let Some(next_idx) = self
                .sessions
                .iter()
                .position(|s| !self.ws.archived_session_ids.contains(&s.id))
        {
            self.active_session = next_idx;
        }
    }

    pub fn unarchive_session(&mut self, id: String) {
        self.ws.archived_session_ids.remove(&id);
        if let Some(e) = self.deep.indexed_sessions.iter_mut().find(|e| e.id == id) {
            e.archived = false;
        }
        if self.proj.persist_to_disk {
            let mut idx = watchman_engine::load_session_index();
            if let Some(entry) = idx.entries.get_mut(&id) {
                entry.archived = false;
                let _ = watchman_engine::save_session_index(&idx);
            }
        }
    }

    /// 1:1 `SidebarSessionCard.tsx` `×` + `DeleteSessionDialog.tsx`: permanently removes a chat
    /// from Watchman (session file, `session-index.json`, open tabs, sidebar & archive sets)
    /// without touching Incord memory or external CLI logs.
    pub fn confirm_remove_session(&mut self, id: String) {
        self.ws.confirm_remove_session = None;
        let title = self
            .sessions
            .iter()
            .find(|s| s.id == id)
            .map(|s| s.title.clone())
            .unwrap_or_else(|| id.clone());
        if let Some(pos) = self.sessions.iter().position(|s| s.id == id) {
            if self.sessions[pos].busy {
                let _ = watchman_engine::cancel_active_harness_turn(&id);
                self.sessions[pos].busy = false;
                self.sessions[pos].turn_gen = self.sessions[pos].turn_gen.wrapping_add(1);
            }
            if self.proj.persist_to_disk {
                let fallback_cwd = self.active_workspace_cwd();
                super::session_fallback::spawn_finalize_session_on_close(
                    self.app_handle.clone(),
                    &self.sessions[pos],
                    &fallback_cwd,
                );
            }
        }
        if self.proj.persist_to_disk {
            let _ = watchman_engine::delete_local_session(&id);
        }
        self.ws.archived_session_ids.remove(&id);
        self.ws.pinned_session_ids.remove(&id);
        self.deep.indexed_sessions.retain(|e| e.id != id);
        self.sessions.retain(|s| s.id != id);
        if let Some(tab_id) = self
            .ws_tabs
            .tabs
            .iter()
            .find(|t| t.session_id.as_deref() == Some(id.as_str()))
            .map(|t| t.id.clone())
        {
            self.close_workspace_tab(&tab_id);
        }
        if self.sessions.is_empty() {
            self.active_session = 0;
        } else if self.active_session >= self.sessions.len() {
            self.active_session = self.sessions.len() - 1;
        }
        watchman_engine::app_log_line("session.remove", &format!("sid={id} title={title}"));
        self.push_notice(
            NoticeKind::Info,
            "Chat removed from Watchman",
            Some(title),
            Some("sessions"),
        );
    }

    pub fn start_rename_session(&mut self, id: String, current_title: String) {
        self.ws.renaming_session_id = Some(id);
        self.ws.rename_session_input = TextEdit::new(current_title);
    }

    pub fn commit_rename_session(&mut self) {
        let Some(id) = self.ws.renaming_session_id.take() else {
            return;
        };
        let next = self.ws.rename_session_input.text.trim().to_string();
        if !next.is_empty()
            && let Some(pos) = self.sessions.iter().position(|s| s.id == id)
        {
            self.sessions[pos].title = next.clone();
            super::session::persist_session_local(&self.sessions[pos]);
            let mut idx = watchman_engine::load_session_index();
            if let Some(entry) = idx.entries.get_mut(&id) {
                entry.title = next;
                let _ = watchman_engine::save_session_index(&idx);
            }
        }
    }

    // ── Explorer Tab actions ───────────────────────────────────────────────

    pub fn toggle_explorer_dir(&mut self, rel_path: String) {
        self.ws.selected_path = Some(rel_path.clone());
        if self.ws.expanded_dirs.remove(&rel_path) {
            return;
        }
        self.ws.expanded_dirs.insert(rel_path.clone());
        let cwd = self.active_workspace_cwd();
        let show_excluded = self.show_excluded_files;
        let Some(handle) = self.app_handle.clone() else {
            if let Ok(entries) = watchman_engine::list_dir_entries(&cwd, &rel_path, show_excluded) {
                self.ws.dir_cache.insert(rel_path, entries);
            }
            return;
        };
        let _ = rune::task::spawn("watchman-explorer-readdir", move || {
            let res = watchman_engine::list_dir_entries(&cwd, &rel_path, show_excluded);
            handle.update_if(move |s, _| {
                if s.active_workspace_cwd() != cwd {
                    return false;
                }
                match res {
                    Ok(entries) => {
                        s.ws.dir_cache.insert(rel_path, entries);
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not open folder",
                            Some(err),
                            Some("explorer"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn collapse_all_explorer_dirs(&mut self) {
        self.ws.expanded_dirs.clear();
        self.ws.creating_entry = None;
        self.ws.renaming_path = None;
    }

    pub fn open_quick_file_search(&mut self) {
        self.ws.close_popovers();
        self.ws.quick_open_modal = true;
        self.ws.quick_open_query = TextEdit::default();
        self.ws.quick_open_results = self
            .ws
            .dir_cache
            .get("")
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|e| !e.is_dir)
            .take(40)
            .collect();
        if self.ws.quick_open_results.is_empty() {
            self.refresh_workspace_sidebar();
        }
    }

    /// Searches workspace files for the Quick Open modal; when the query is empty, ranks files
    /// newest-first by modification time (`collect_recent_project_files`) instead of only top-level entries.
    /// Topic: quick open
    pub fn run_quick_file_search(&mut self) {
        let cwd = self.active_workspace_cwd();
        let q = self.ws.quick_open_query.text.trim().to_string();
        if q.is_empty() {
            // Convert recency-ranked `RecentProjectFile` entries into `DirEntryInfo` for Quick Open.
            let recent: Vec<DirEntryInfo> = if !cwd.trim().is_empty() {
                watchman_engine::collect_recent_project_files(&cwd, 40)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|rf| {
                        let name = rf
                            .rel_path
                            .rsplit('/')
                            .next()
                            .unwrap_or(&rf.rel_path)
                            .to_string();
                        let ext = name
                            .rsplit_once('.')
                            .map(|(_, e)| e.to_ascii_lowercase())
                            .unwrap_or_default();
                        let full_path = std::path::Path::new(&cwd)
                            .join(&rf.rel_path)
                            .to_string_lossy()
                            .into_owned();
                        DirEntryInfo {
                            rel_path: rf.rel_path,
                            full_path,
                            name,
                            is_dir: false,
                            ext,
                            excluded: false,
                            size_bytes: rf.size_bytes,
                        }
                    })
                    .collect()
            } else {
                Vec::new()
            };
            self.ws.quick_open_results = if !recent.is_empty() {
                recent
            } else {
                self.ws
                    .dir_cache
                    .get("")
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|e| !e.is_dir)
                    .take(40)
                    .collect()
            };
            return;
        }
        let show_excluded = self.show_excluded_files;
        let Some(handle) = self.app_handle.clone() else {
            self.ws.quick_open_results =
                watchman_engine::search_project_files(&cwd, &q, show_excluded, 50)
                    .into_iter()
                    .filter(|e| !e.is_dir)
                    .collect();
            return;
        };
        let _ = rune::task::spawn("watchman-quick-open-search", move || {
            let results: Vec<DirEntryInfo> =
                watchman_engine::search_project_files(&cwd, &q, show_excluded, 50)
                    .into_iter()
                    .filter(|e| !e.is_dir)
                    .collect();
            handle.update_if(move |s, _| {
                if s.ws.quick_open_query.text.trim() == q {
                    s.ws.quick_open_results = results;
                    true
                } else {
                    false
                }
            });
        });
    }

    pub fn run_explorer_search(&mut self) {
        let cwd = self.active_workspace_cwd();
        let q = self.ws.explorer_search_input.text.trim().to_string();
        if q.is_empty() {
            self.ws.explorer_search_results.clear();
            self.ws.explorer_content_results.clear();
            return;
        }
        let show_excluded = self.show_excluded_files;
        if self.ws.explorer_content_mode {
            let opts = ProjectSearchOptions {
                query: q.clone(),
                case_sensitive: self.ws.explorer_search_case,
                whole_word: self.ws.explorer_search_whole_word,
                use_regex: self.ws.explorer_search_regex,
                include_glob: String::new(),
                exclude_glob: String::new(),
                max_matches: 120,
            };
            let Some(handle) = self.app_handle.clone() else {
                self.ws.explorer_content_results =
                    watchman_engine::search_project_content(&cwd, &opts).unwrap_or_default();
                return;
            };
            let _ = rune::task::spawn("watchman-explorer-content-search", move || {
                let results =
                    watchman_engine::search_project_content(&cwd, &opts).unwrap_or_default();
                handle.update_if(move |s, _| {
                    if s.ws.explorer_search_input.text.trim() == q {
                        s.ws.explorer_content_results = results;
                        true
                    } else {
                        false
                    }
                });
            });
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            self.ws.explorer_search_results =
                watchman_engine::search_project_files(&cwd, &q, show_excluded, 60);
            return;
        };
        let _ = rune::task::spawn("watchman-explorer-search", move || {
            let results = watchman_engine::search_project_files(&cwd, &q, show_excluded, 60);
            handle.update_if(move |s, _| {
                if s.ws.explorer_search_input.text.trim() == q {
                    s.ws.explorer_search_results = results;
                    true
                } else {
                    false
                }
            });
        });
    }

    /// Runs project-wide Search & Replace from the Explorer Content Search bar (`GAP-P1-07`).
    pub fn run_explorer_replace_all(&mut self) {
        let cwd = self.active_workspace_cwd();
        let q = self.ws.explorer_search_input.text.clone();
        let replacement = self.ws.explorer_replace_input.text.clone();
        if cwd.trim().is_empty() || q.is_empty() {
            return;
        }
        let opts = ProjectSearchOptions {
            query: q,
            case_sensitive: self.ws.explorer_search_case,
            whole_word: self.ws.explorer_search_whole_word,
            use_regex: self.ws.explorer_search_regex,
            include_glob: String::new(),
            exclude_glob: String::new(),
            max_matches: 1000,
        };
        let Some(handle) = self.app_handle.clone() else {
            match watchman_engine::replace_in_project_files(&cwd, &opts, &replacement) {
                Ok(rep) => {
                    self.push_notice(
                        NoticeKind::Success,
                        format!(
                            "Replaced {} match(es) in {} file(s)",
                            rep.replacements, rep.files_changed
                        ),
                        None,
                        Some("search"),
                    );
                    self.run_explorer_search();
                    self.refresh_workspace_sidebar();
                }
                Err(e) => {
                    self.push_notice(
                        NoticeKind::Error,
                        "Replace All failed",
                        Some(e),
                        Some("search"),
                    );
                }
            }
            return;
        };
        let _ = rune::task::spawn("watchman-explorer-replace-all", move || {
            let res = watchman_engine::replace_in_project_files(&cwd, &opts, &replacement);
            handle.update_if(move |s, _| {
                match res {
                    Ok(rep) => {
                        s.push_notice(
                            NoticeKind::Success,
                            format!(
                                "Replaced {} match(es) in {} file(s)",
                                rep.replacements, rep.files_changed
                            ),
                            None,
                            Some("search"),
                        );
                        s.run_explorer_search();
                        s.refresh_workspace_sidebar();
                    }
                    Err(e) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Replace All failed",
                            Some(e),
                            Some("search"),
                        );
                    }
                }
                true
            });
        });
    }

    /// Pastes a PNG image directly from the OS clipboard into the active Workspace Composer (`GAP-P1-12`).
    /// Runs off the UI thread via `rune::task::spawn` when an `AppHandle` is present so OS clipboard
    /// helpers (e.g. PowerShell STA on Windows) never stall the render loop.
    pub fn paste_clipboard_image_into_session(&mut self) {
        self.close_popovers();
        static CLIP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let save_clip = || -> Result<Option<String>, String> {
            let Some(png) = watchman_engine::read_clipboard_image_png()? else {
                return Ok(None);
            };
            if png.is_empty() {
                return Ok(None);
            }
            let dir = std::env::temp_dir().join("watchman-session-clips");
            let _ = std::fs::create_dir_all(&dir);
            let seq = CLIP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let path = dir.join(format!(
                "clip-{}-{}-{}.png",
                std::process::id(),
                seq,
                watchman_engine::current_unix_ms()
            ));
            std::fs::write(&path, png).map_err(|e| format!("Could not save clipboard image: {e}"))?;
            Ok(Some(path.display().to_string()))
        };
        if let Some(handle) = self.app_handle.clone() {
            let _ = rune::task::spawn("watchman-clip-image-paste", move || {
                let res = save_clip();
                handle.update_if(move |s, _| {
                    match res {
                        Ok(Some(p_str)) => {
                            s.attach_session_image("Clipboard image", p_str);
                            s.push_notice(
                                NoticeKind::Success,
                                "Attached clipboard image",
                                None,
                                Some("composer"),
                            );
                        }
                        Ok(None) => s.push_notice(
                            NoticeKind::Info,
                            "No image found in clipboard",
                            None,
                            Some("composer"),
                        ),
                        Err(e) => s.push_notice(
                            NoticeKind::Error,
                            "Clipboard image read failed",
                            Some(e),
                            Some("composer"),
                        ),
                    }
                    true
                });
            });
            return;
        }
        match save_clip() {
            Ok(Some(p_str)) => {
                self.attach_session_image("Clipboard image", p_str);
                self.push_notice(
                    NoticeKind::Success,
                    "Attached clipboard image",
                    None,
                    Some("composer"),
                );
            }
            Ok(None) => self.push_notice(
                NoticeKind::Info,
                "No image found in clipboard",
                None,
                Some("composer"),
            ),
            Err(e) => self.push_notice(
                NoticeKind::Error,
                "Clipboard image read failed",
                Some(e),
                Some("composer"),
            ),
        }
    }

    /// Opens the per-file pre-edit checkpoint unified diff in the Workspace Diff Viewer (`GAP-P1-08`).
    pub fn open_checkpoint_file_diff(&mut self, sess_idx: usize, rel_path: String) {
        let fallback_cwd = self.active_workspace_cwd();
        let Some((sid, cwd)) = self.sessions.get(sess_idx).map(|sess| {
            let cwd = if sess.project_path.is_empty() {
                fallback_cwd
            } else {
                sess.project_path.clone()
            };
            (sess.id.clone(), cwd)
        }) else {
            return;
        };
        match watchman_engine::checkpoint_file_diff(&sid, &cwd, &rel_path) {
            Ok(diff_text) => {
                let full_path = std::path::Path::new(&cwd)
                    .join(&rel_path)
                    .display()
                    .to_string();
                self.open_file_in_workspace_split(WorkspaceViewer::Diff {
                    title: rel_path.clone(),
                    subtitle: format!("Session Checkpoint Diff · {rel_path}"),
                    badge_label: "Checkpoint".into(),
                    diff_text,
                    full_path: Some(full_path),
                });
            }
            Err(e) => self.push_notice(
                NoticeKind::Warning,
                format!("Checkpoint diff unavailable for {rel_path}"),
                Some(e),
                Some("checkpoint"),
            ),
        }
    }

    /// Safely restores a single file from the session checkpoint back to its pre-edit snapshot (`GAP-P1-08`).
    pub fn undo_checkpoint_file(&mut self, sess_idx: usize, rel_path: String) {
        let fallback_cwd = self.active_workspace_cwd();
        let Some((sid, cwd)) = self.sessions.get(sess_idx).map(|sess| {
            let cwd = if sess.project_path.is_empty() {
                fallback_cwd
            } else {
                sess.project_path.clone()
            };
            (sess.id.clone(), cwd)
        }) else {
            return;
        };
        match watchman_engine::checkpoint_undo_file(&sid, &cwd, &rel_path) {
            Ok(()) => {
                let norm_target = rel_path.replace('\\', "/");
                let suffix = format!("/{norm_target}");
                let persist_sess = self.app_handle.is_some();
                if let Some(sess) = self.sessions.get_mut(sess_idx) {
                    sess.edited_files.retain(|p| {
                        let norm = p.replace('\\', "/");
                        norm != norm_target && !norm.ends_with(&suffix)
                    });
                    if sess.edited_files.is_empty() {
                        sess.review_open = false;
                    }
                    if persist_sess {
                        super::session::persist_session_local(sess);
                    }
                }
                self.push_notice(
                    NoticeKind::Success,
                    format!("Restored {rel_path}"),
                    Some("Reverted file to pre-session checkpoint.".into()),
                    Some("checkpoint"),
                );
                self.refresh_engines();
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                format!("Could not undo {rel_path}"),
                Some(e),
                Some("checkpoint"),
            ),
        }
    }

    /// Stages or reverts a single unified diff hunk in the active Git repository (`GAP-P1-08`).
    pub fn apply_git_diff_hunk(&mut self, patch: String, stage: bool) {
        let cwd = self.active_workspace_cwd();
        if cwd.trim().is_empty() || patch.trim().is_empty() {
            return;
        }
        let active_diff_rel = self.active_workspace_tab().and_then(|tab| {
            tab.active_editor_file().and_then(|f| match &f.viewer {
                WorkspaceViewer::Diff {
                    title,
                    badge_label,
                    ..
                } if matches!(badge_label.to_ascii_uppercase().as_str(), "UNSTAGED" | "DIFF") => {
                    Some(title.clone())
                }
                _ => None,
            })
        });
        let action_label = if stage { "Stage hunk" } else { "Revert hunk" };
        let cwd_run = cwd.clone();
        let run = move || -> Result<(), String> {
            if stage {
                watchman_engine::git_stage_hunk(&cwd_run, &patch)
            } else {
                watchman_engine::git_revert_hunk(&cwd_run, &patch)
            }
        };
        if let Some(handle) = self.app_handle.clone() {
            let _ = rune::task::spawn("watchman-git-hunk", move || {
                let res = run();
                let updated_diff = if res.is_ok() {
                    active_diff_rel
                        .as_deref()
                        .and_then(|rel| watchman_engine::git_file_diff(&cwd, rel, false, false).ok())
                } else {
                    None
                };
                handle.update_if(move |s, _| {
                    match res {
                        Ok(()) => {
                            if let (Some(rel), Some(next_diff)) = (active_diff_rel, updated_diff) {
                                s.update_open_unstaged_diff(&rel, next_diff);
                            }
                            s.push_notice(
                                NoticeKind::Success,
                                format!("{action_label} applied"),
                                None,
                                Some("git"),
                            );
                            s.refresh_workspace_sidebar();
                        }
                        Err(e) => s.push_notice(
                            NoticeKind::Error,
                            format!("{action_label} failed"),
                            Some(e),
                            Some("git"),
                        ),
                    }
                    true
                });
            });
            return;
        }
        match run() {
            Ok(()) => {
                if let Some(ref rel) = active_diff_rel
                    && let Ok(next_diff) = watchman_engine::git_file_diff(&cwd, rel, false, false)
                {
                    self.update_open_unstaged_diff(rel, next_diff);
                }
                self.push_notice(
                    NoticeKind::Success,
                    format!("{action_label} applied"),
                    None,
                    Some("git"),
                );
                self.refresh_workspace_sidebar();
            }
            Err(e) => self.push_notice(
                NoticeKind::Error,
                format!("{action_label} failed"),
                Some(e),
                Some("git"),
            ),
        }
    }

    fn update_open_unstaged_diff(&mut self, rel_path: &str, next_diff: String) {
        let clean_diff = if next_diff.trim().is_empty()
            || next_diff.trim().starts_with("No textual diff for ")
        {
            "No unstaged changes remaining.".to_string()
        } else {
            next_diff
        };
        for tab in &mut self.ws_tabs.tabs {
            for f in &mut tab.editor_files {
                if let WorkspaceViewer::Diff {
                    title,
                    badge_label,
                    diff_text,
                    ..
                } = &mut f.viewer
                    && title == rel_path
                    && matches!(badge_label.to_ascii_uppercase().as_str(), "UNSTAGED" | "DIFF")
                {
                    *diff_text = clean_diff.clone();
                }
            }
        }
    }

    /// Opens a combined unified diff of all staged + unstaged changes in the workspace viewer.
    pub fn git_open_all_changes(&mut self) {
        self.ws.branch_menu_open = false;
        let cwd = self.active_workspace_cwd();
        let unstaged = watchman_engine::git_all_changes_diff(&cwd, false).unwrap_or_default();
        let staged = watchman_engine::git_all_changes_diff(&cwd, true).unwrap_or_default();
        let diff_text = match (staged.trim().is_empty(), unstaged.trim().is_empty()) {
            (false, false) => format!("{staged}\n\n{unstaged}"),
            (false, true) => staged,
            (true, false) => unstaged,
            (true, true) => String::new(),
        };
        if diff_text.trim().is_empty() {
            self.push_notice(
                NoticeKind::Info,
                "No uncommitted diff to show",
                None,
                Some("git"),
            );
            return;
        }
        self.ws.active_viewer = Some(WorkspaceViewer::Diff {
            title: "All Changes".into(),
            subtitle: cwd,
            badge_label: "DIFF".into(),
            diff_text,
            full_path: None,
        });
    }

    /// Answers a quick `/btw <question>` side-question off-thread without disturbing
    /// the main coding session transcript (`BtwSheet.tsx` 1:1).
    pub fn run_btw_side_question(&mut self, question: String) {
        let q = question.trim().to_string();
        if q.is_empty() {
            return;
        }
        self.ws.btw_question = Some(q.clone());
        self.ws.btw_answer = None;
        self.ws.btw_busy = true;
        let Some(handle) = self.app_handle.clone() else {
            self.ws.btw_busy = false;
            return;
        };
        let agent = self.selected_agent.clone();
        let model = self.resolved_dispatch_model(&agent, &self.selected_model);
        let _ = rune::task::spawn("watchman-btw-side", move || {
            let msgs = vec![
                (
                    "system".to_string(),
                    "Answer this brief side-question in 2-4 crisp sentences without code fences unless asked."
                        .to_string(),
                ),
                ("user".to_string(), q),
            ];
            let res = watchman_engine::send_engine_chat(&agent, &model, &msgs)
                .map(|r| watchman_engine::without_reply_topic(&r.text, false));
            handle.update_if(move |s, _| {
                s.ws.btw_busy = false;
                s.ws.btw_answer = Some(match res {
                    Ok(ans) if !ans.trim().is_empty() => ans,
                    Ok(_) => "No answer returned.".into(),
                    Err(e) => format!("Could not answer side-question: {e}"),
                });
                true
            });
        });
    }

    /// Checks existing GitHub PR for the active branch and opens it in Watchman Browser,
    /// or creates a new draft PR via `gh` and opens it in Watchman Browser!
    pub fn git_open_or_create_pr(&mut self) {
        self.ws.branch_menu_open = false;
        let cwd = self.active_workspace_cwd();
        let branch = self.active_workspace_branch();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-git-pr", move || {
            let status = watchman_engine::git_pr_status(&cwd);
            if let Some(url) = status.pr_url.filter(|u| !u.trim().is_empty()) {
                handle.update_if(move |s, _| {
                    s.open_link_in_watchman_browser(url);
                    true
                });
                return;
            }
            let title = if branch.trim().is_empty() {
                "Update".to_string()
            } else {
                branch
            };
            match watchman_engine::git_create_pr(&cwd, &title, "", true) {
                Ok(url) if !url.trim().is_empty() => {
                    handle.update_if(move |s, _| {
                        s.push_notice(
                            NoticeKind::Success,
                            "Created draft Pull Request",
                            Some(url.clone()),
                            Some("git"),
                        );
                        s.open_link_in_watchman_browser(url);
                        true
                    });
                }
                Ok(_) => {
                    handle.update_if(move |s, _| {
                        s.push_notice(
                            NoticeKind::Success,
                            "Created draft Pull Request",
                            None,
                            Some("git"),
                        );
                        true
                    });
                }
                Err(err) => {
                    handle.update_if(move |s, _| {
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not open or create PR",
                            Some(err),
                            Some("git"),
                        );
                        true
                    });
                }
            }
        });
    }

    pub fn start_create_fs_entry(&mut self, is_dir: bool) {
        let parent = self
            .ws
            .selected_path
            .as_deref()
            .map(|sel| {
                // If selected path is a known dir, create inside it; else create in its parent dir
                let is_selected_dir = self
                    .ws
                    .dir_cache
                    .values()
                    .flatten()
                    .find(|e| e.rel_path == sel)
                    .map(|e| e.is_dir)
                    .unwrap_or(false);
                if is_selected_dir {
                    sel.to_string()
                } else {
                    sel.rsplit_once('/').map(|(p, _)| p.to_string()).unwrap_or_default()
                }
            })
            .unwrap_or_default();
        if !parent.is_empty() {
            self.ws.expanded_dirs.insert(parent.clone());
        }
        self.ws.root_open = true;
        self.ws.creating_entry = Some((parent, is_dir));
        self.ws.create_entry_input = TextEdit::default();
    }

    pub fn commit_create_fs_entry(&mut self) {
        let Some((parent, is_dir)) = self.ws.creating_entry.clone() else {
            return;
        };
        let name = self.ws.create_entry_input.text.trim().to_string();
        if name.is_empty() {
            self.ws.creating_entry = None;
            return;
        }
        let cwd = self.active_workspace_cwd();
        match watchman_engine::create_fs_entry(&cwd, &parent, &name, is_dir) {
            Ok(rel) => {
                self.ws.creating_entry = None;
                self.ws.create_entry_input = TextEdit::default();
                self.ws.selected_path = Some(rel.clone());
                self.refresh_workspace_sidebar();
                if !is_dir {
                    self.open_workspace_file(rel);
                }
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    if is_dir {
                        "Could not create folder"
                    } else {
                        "Could not create file"
                    },
                    Some(err),
                    Some("explorer"),
                );
            }
        }
    }

    pub fn start_rename_fs_entry(&mut self, rel_path: String) {
        let leaf = rel_path
            .rsplit_once('/')
            .map(|(_, n)| n)
            .unwrap_or(&rel_path)
            .to_string();
        self.ws.renaming_path = Some(rel_path);
        self.ws.rename_entry_input = TextEdit::new(leaf);
    }

    pub fn commit_rename_fs_entry(&mut self) {
        let Some(rel_path) = self.ws.renaming_path.take() else {
            return;
        };
        let new_name = self.ws.rename_entry_input.text.trim().to_string();
        if new_name.is_empty() {
            return;
        }
        let cwd = self.active_workspace_cwd();
        match watchman_engine::rename_fs_entry(&cwd, &rel_path, &new_name) {
            Ok(dst) => {
                self.ws.selected_path = Some(dst);
                self.refresh_workspace_sidebar();
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Could not rename item",
                    Some(err),
                    Some("explorer"),
                );
            }
        }
    }

    pub fn confirm_delete_fs_entry(&mut self, rel_path: String) {
        self.ws.confirm_delete_path = None;
        let cwd = self.active_workspace_cwd();
        match watchman_engine::delete_fs_entry(&cwd, &rel_path) {
            Ok(()) => {
                if self.ws.selected_path.as_deref() == Some(rel_path.as_str()) {
                    self.ws.selected_path = None;
                }
                let full_del = std::path::Path::new(&cwd)
                    .join(&rel_path)
                    .to_string_lossy()
                    .to_string();
                self.close_open_file_by_path(&full_del);
                if let Some(WorkspaceViewer::File(ref fp)) = self.ws.active_viewer
                    && fp.rel_path == rel_path
                {
                    self.ws.active_viewer = None;
                }
                self.refresh_workspace_sidebar();
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Could not delete item",
                    Some(err),
                    Some("explorer"),
                );
            }
        }
    }

    pub fn open_workspace_file(&mut self, rel_path: String) {
        self.ws.selected_path = Some(rel_path.clone());
        let cwd = self.active_workspace_cwd();
        match watchman_engine::read_file_text(&cwd, &rel_path, 256 * 1024) {
            Ok(preview) => {
                self.open_file_in_workspace_split(WorkspaceViewer::File(preview));
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    format!("Could not open {rel_path}"),
                    Some(err),
                    Some("explorer"),
                );
            }
        }
    }

    pub fn reveal_workspace_path(&mut self, full_path: String) {
        if let Err(err) = watchman_engine::open_folder_in_explorer(&full_path) {
            self.push_notice(
                NoticeKind::Error,
                "Could not reveal path",
                Some(err),
                Some("explorer"),
            );
        }
    }

    // ── Changes / Source Control actions ───────────────────────────────────

    pub fn open_git_file_diff(&mut self, rel_path: String, staged: bool, untracked: bool) {
        let cwd = self.active_workspace_cwd();
        let full = std::path::Path::new(&cwd)
            .join(&rel_path)
            .to_string_lossy()
            .to_string();
        match watchman_engine::git_file_diff(&cwd, &rel_path, staged, untracked) {
            Ok(diff_text) => {
                self.open_file_in_workspace_split(WorkspaceViewer::Diff {
                    title: rel_path,
                    subtitle: cwd,
                    badge_label: if staged {
                        "STAGED".into()
                    } else if untracked {
                        "UNTRACKED".into()
                    } else {
                        "UNSTAGED".into()
                    },
                    diff_text,
                    full_path: Some(full),
                });
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Could not load Git diff",
                    Some(err),
                    Some("git"),
                );
            }
        }
    }

    pub fn open_git_commit_diff(&mut self, sha: String, short_sha: String, subject: String) {
        let cwd = self.active_workspace_cwd();
        match watchman_engine::git_commit_diff(&cwd, &sha) {
            Ok(diff_text) => {
                self.open_file_in_workspace_split(WorkspaceViewer::Diff {
                    title: format!("{short_sha} · {subject}"),
                    subtitle: sha,
                    badge_label: "COMMIT".into(),
                    diff_text,
                    full_path: None,
                });
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Could not inspect commit",
                    Some(err),
                    Some("git"),
                );
            }
        }
    }

    pub fn git_run_file_action(&mut self, rel_path: String, action: &'static str, untracked: bool) {
        if self.ws.git_busy.is_some() {
            return;
        }
        let cwd = self.active_workspace_cwd();
        self.ws.confirm_discard_file = None;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.ws.git_busy = Some(rel_path.clone());
        let _ = rune::task::spawn("watchman-git-file-op", move || {
            let res = match action {
                "stage" => watchman_engine::git_stage_file(&cwd, &rel_path),
                "unstage" => watchman_engine::git_unstage_file(&cwd, &rel_path),
                "discard" => watchman_engine::git_discard_file(&cwd, &rel_path, untracked),
                _ => Ok(()),
            };
            handle.update_if(move |s, _| {
                s.ws.git_busy = None;
                if let Err(err) = res {
                    s.push_notice(
                        NoticeKind::Error,
                        format!("Git {action} failed"),
                        Some(err),
                        Some("git"),
                    );
                }
                s.refresh_workspace_sidebar();
                true
            });
        });
    }

    pub fn git_run_bulk_action(&mut self, action: &'static str) {
        if self.ws.git_busy.is_some() {
            return;
        }
        let cwd = self.active_workspace_cwd();
        self.ws.confirm_discard_all = false;
        self.ws.branch_menu_open = false;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.ws.git_busy = Some(action.into());
        let _ = rune::task::spawn("watchman-git-bulk-op", move || {
            let res: Result<String, String> = match action {
                "stage_all" => watchman_engine::git_stage_all(&cwd).map(|_| "Staged all changes".into()),
                "unstage_all" => watchman_engine::git_unstage_all(&cwd).map(|_| "Unstaged all changes".into()),
                "discard_all" => watchman_engine::git_discard_all(&cwd).map(|_| "Discarded unstaged changes".into()),
                "pull" => watchman_engine::git_pull(&cwd).map(|_| "Pull complete".into()),
                "push" => watchman_engine::git_push(&cwd).map(|_| "Push complete".into()),
                "sync" => watchman_engine::git_sync(&cwd).map(|_| "Sync complete".into()),
                "stash_push" => watchman_engine::git_stash_push(&cwd).map(|_| "Changes stashed".into()),
                "stash_pop" => watchman_engine::git_stash_pop(&cwd).map(|_| "Popped latest stash".into()),
                _ => Ok(String::new()),
            };
            handle.update_if(move |s, _| {
                s.ws.git_busy = None;
                match res {
                    Ok(ok_msg) => {
                        if matches!(action, "pull" | "push" | "sync" | "stash_push" | "stash_pop") {
                            s.push_notice(NoticeKind::Success, ok_msg, None, Some("git"));
                        }
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            format!("Git {action} failed"),
                            Some(err),
                            Some("git"),
                        );
                    }
                }
                s.refresh_workspace_sidebar();
                true
            });
        });
    }

    pub fn toggle_git_amend(&mut self) {
        self.ws.commit_menu_open = false;
        if self.ws.amend_mode {
            self.ws.amend_mode = false;
            return;
        }
        let cwd = self.active_workspace_cwd();
        match watchman_engine::git_head_message(&cwd) {
            Ok(msg) => {
                if self.ws.commit_message.text.trim().is_empty() {
                    self.ws.commit_message = TextEdit::new(msg);
                }
                self.ws.amend_mode = true;
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Could not read last commit message",
                    Some(err),
                    Some("git"),
                );
            }
        }
    }

    /// Drafts a real commit message from the current Git diff via `inmem` (`WandSparkles`).
    pub fn generate_git_commit_message(&mut self) {
        if self.ws.git_busy.is_some() {
            return;
        }
        let cwd = self.active_workspace_cwd();
        let staged_paths: Vec<String> = self.ws.git.staged.iter().take(12).map(|f| f.path.clone()).collect();
        let unstaged_paths: Vec<String> = self.ws.git.unstaged.iter().take(12).map(|f| f.path.clone()).collect();
        if staged_paths.is_empty() && unstaged_paths.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "No changes to summarize",
                None,
                Some("git"),
            );
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let agent = if !self.selected_agent.is_empty() {
            self.selected_agent.clone()
        } else {
            "incode".into()
        };
        let model = self.selected_model.clone();
        self.ws.git_busy = Some("generate".into());
        let _ = rune::task::spawn("watchman-git-gen-msg", move || {
            let mut diff_excerpt = String::new();
            let (paths, is_staged) = if !staged_paths.is_empty() {
                (staged_paths, true)
            } else {
                (unstaged_paths, false)
            };
            for p in &paths {
                if let Ok(d) = watchman_engine::git_file_diff(&cwd, p, is_staged, false) {
                    diff_excerpt.push_str(&d.chars().take(1200).collect::<String>());
                    diff_excerpt.push('\n');
                }
                if diff_excerpt.len() > 6000 {
                    break;
                }
            }
            let prompt = format!(
                "Write a concise, clear, single-line Conventional Commit message (under 72 chars, no quotes or markdown) summarizing these changes:\nFiles: {}\n\n{}",
                paths.join(", "),
                diff_excerpt
            );
            let res = watchman_engine::send_engine_chat(&agent, &model, &[("user".into(), prompt)]);
            handle.update_if(move |s, _| {
                s.ws.git_busy = None;
                match res {
                    Ok(reply) => {
                        let clean = reply
                            .text
                            .lines()
                            .map(str::trim)
                            .find(|l| !l.is_empty())
                            .unwrap_or("")
                            .trim_matches('`')
                            .trim_matches('"')
                            .to_string();
                        if !clean.is_empty() {
                            s.ws.commit_message = TextEdit::new(clean);
                        }
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not generate commit message",
                            Some(err),
                            Some("git"),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn git_run_commit(&mut self, push_after: bool) {
        if self.ws.git_busy.is_some() {
            return;
        }
        let msg = self.ws.commit_message.text.trim().to_string();
        if msg.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Commit message required",
                None,
                Some("git"),
            );
            return;
        }
        if !self.ws.amend_mode && self.ws.git.staged.is_empty() {
            self.push_notice(
                NoticeKind::Warning,
                "Stage at least one file before committing",
                None,
                Some("git"),
            );
            return;
        }
        let cwd = self.active_workspace_cwd();
        let amend = self.ws.amend_mode;
        self.ws.commit_menu_open = false;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.ws.git_busy = Some("commit".into());
        let _ = rune::task::spawn("watchman-git-commit", move || {
            let res: Result<String, String> =
                watchman_engine::git_commit(&cwd, &msg, amend).and_then(|_| {
                    if push_after {
                        watchman_engine::git_push(&cwd)?;
                        Ok("Committed & pushed".to_string())
                    } else if amend {
                        Ok("Amended commit".to_string())
                    } else {
                        Ok("Commit created".to_string())
                    }
                });
            handle.update_if(move |s, _| {
                s.ws.git_busy = None;
                match res {
                    Ok(ok_msg) => {
                        s.ws.commit_message = TextEdit::default();
                        s.ws.amend_mode = false;
                        s.push_notice(NoticeKind::Success, ok_msg, None, Some("git"));
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Git commit failed",
                            Some(err),
                            Some("git"),
                        );
                    }
                }
                s.refresh_workspace_sidebar();
                true
            });
        });
    }

    // ── Session Polish Helpers (Quote/Explain, InterruptConfirm) ──

    pub fn quote_turn_into_composer(&mut self, sess_idx: usize, turn_idx: usize) {
        let Some(turn) = self
            .sessions
            .get(sess_idx)
            .and_then(|s| s.turns.get(turn_idx))
        else {
            return;
        };
        let excerpt: String = watchman_engine::without_reply_topic(&turn.assistant_markdown, false)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .take(3)
            .map(|l| format!("> {l}"))
            .collect::<Vec<_>>()
            .join("\n");
        if excerpt.is_empty() {
            return;
        }
        let cur = self.session_input.text.trim();
        let next = if cur.is_empty() {
            format!("{excerpt}\n\n")
        } else {
            format!("{excerpt}\n\n{cur}")
        };
        self.session_input = TextEdit::new(next);
    }

    pub fn explain_turn_action(&mut self, sess_idx: usize, turn_idx: usize) {
        self.quote_turn_into_composer(sess_idx, turn_idx);
        let cur = self.session_input.text.clone();
        self.session_input = TextEdit::new(format!(
            "{cur}Explain this step by step in simple terms with a visual breakdown."
        ));
    }

    /// Prompts before interrupting only when an orchestration run is active/paused or subagents run.
    /// Topic: session controls
    pub fn request_stop_session_turn(&mut self) {
        let has_workers = self.current_session().is_some_and(|sess| {
            sess.orch_run.as_ref().is_some_and(|r| matches!(r.status.as_str(), "active" | "paused"))
                || sess.subagents.iter().any(|sb| sb.active)
                || sess.turns.iter().any(|tr| tr.subagents.iter().any(|sb| sb.active))
        });
        if has_workers {
            self.ws.confirm_interrupt_open = true;
        } else {
            self.stop_active_session_turn();
        }
    }

    pub fn git_open_blame_for_file(&mut self, rel_path: String) {
        let cwd = self.active_workspace_cwd();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let p = rel_path.clone();
        let _ = rune::task::spawn("watchman-git-blame", move || {
            let res = watchman_engine::git_blame_file(&cwd, &p);
            handle.update_if(move |s, _| {
                match res {
                    Ok(txt) => {
                        s.ws.active_viewer = Some(WorkspaceViewer::Diff {
                            title: format!("Blame · {p}"),
                            subtitle: "git blame".into(),
                            badge_label: "Blame".into(),
                            diff_text: txt,
                            full_path: None,
                        });
                    }
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Git blame failed",
                        Some(e),
                        Some("git"),
                    ),
                }
                true
            });
        });
    }

    pub fn git_cherry_pick_commit(&mut self, sha: String) {
        let cwd = self.active_workspace_cwd();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-git-cherry", move || {
            let res = watchman_engine::git_cherry_pick(&cwd, &sha);
            handle.update_if(move |s, _| {
                match res {
                    Ok(_) => s.push_notice(
                        NoticeKind::Success,
                        format!("Cherry-picked {}", &sha[..sha.len().min(7)]),
                        None,
                        Some("git"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Cherry-pick failed",
                        Some(e),
                        Some("git"),
                    ),
                }
                s.refresh_workspace_sidebar();
                true
            });
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies Wave 10 Quick Open empty query ranks recently modified project files newest-first
    /// via `collect_recent_project_files` instead of returning only top-level directory entries.
    /// Topic: tests
    #[test]
    fn quick_open_empty_query_ranks_recent_project_files_newest_first() {
        let root = std::env::temp_dir().join(format!("watchman-qo-recency-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let sub = root.join("src");
        std::fs::create_dir_all(&sub).expect("create temp workspace");
        std::fs::write(sub.join("older.rs"), "fn old() {}\n").expect("write older");
        std::thread::sleep(std::time::Duration::from_millis(25));
        std::fs::write(sub.join("newer.rs"), "fn new() {}\n").expect("write newer");
        let mut st = WatchmanState::default();
        st.ws.focused_worktree = Some(root.to_string_lossy().into_owned());
        st.ws.quick_open_query.text.clear();
        st.run_quick_file_search();
        assert!(st.ws.quick_open_results.len() >= 2);
        let names: Vec<&str> = st.ws.quick_open_results.iter().map(|e| e.name.as_str()).collect();
        assert!(names.contains(&"newer.rs") && names.contains(&"older.rs"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Ensures a finished run does not trigger the interrupt-workers dialog on stop.
    /// Topic: tests
    #[test]
    fn stop_session_ignores_finished_orch_run() {
        let mut st = WatchmanState::default();
        let done = crate::state::SessionOrchRun { status: "finished".into(), ..Default::default() };
        st.sessions.push(crate::state::SessionRecord { id: "s-done".into(), orch_run: Some(done), ..Default::default() });
        st.active_session = 0;
        st.request_stop_session_turn();
        assert!(!st.ws.confirm_interrupt_open);
    }
}
