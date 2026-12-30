//! Multi-tab Workspace & Side-by-Side Split Editor state (exact 1:1 port of
//! `workspaceTabModel.ts`, `workspaceTabGroups.ts`, `titleTabModel.ts`, and `PaneTree.tsx`).
//!
//! - Every open session or detached file is a real tab in the Top `TitleBar` (`TitleTabStrip`).
//! - Clicking a file/diff in Explorer or Changes opens it **side-by-side** beside the session
//!   inside the active tab's Editor Pane (`SurfaceTabs`), never replacing the session.
//! - Dragging a file tab up to the Top Bar (or clicking "Move to top bar") detaches it into its
//!   own standalone Top-Bar tab; dragging a file-only Top-Bar tab back onto the session pane
//!   splits it side-by-side again; dragging Top-Bar tabs left/right reorders them.

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_kit::NoticeKind;

use super::{Page, SessionRecord, WatchmanState, WorkspaceViewer};

/// Typed Rune in-app drag payload when dragging a file tab from the side-by-side Editor Pane
/// up to the Top `TitleBar` (or onto another tab).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileTabDrag {
    pub from_tab_id: String,
    pub file_id: String,
}

/// Typed Rune in-app drag payload when dragging a Top-Bar tab to reorder it or drop it
/// onto the session pane to split side-by-side.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TitleTabDrag {
    pub tab_id: String,
}

/// Relative close scope for right-click Top-Bar tab context menu (`titleTabModel.ts` 1:1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TabCloseScope {
    Others,
    Right,
    Left,
}

/// Anchored right-click context menu for one Top-Bar Workspace tab (`TitleBar.tsx` `TabMenuAt`).
#[derive(Clone, Debug)]
pub struct WorkspaceTabContextMenu {
    pub tab_id: String,
    pub x: f32,
    pub y: f32,
}

/// Compact 1-line project roadmap status shown inside the top edge of the composer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoadmapProgressSummary {
    pub done: usize,
    pub total: usize,
    pub parts_done: usize,
    pub parts_total: usize,
    /// Per-milestone weighted progress in `0..=1000` (each done milestone = 1.0,
    /// open milestone with sub-parts contributes up to 0.90 of its own slice).
    pub progress_permille: u16,
    pub finished: bool,
    pub line: String,
    pub detail: String,
    pub held: bool,
}

/// One open file or diff tab inside a workspace tab's Editor Pane (`FilePaneTab`).
#[derive(Clone, Debug)]
pub struct EditorFileTab {
    pub id: String,
    pub title: String,
    pub icon_name: String,
    pub is_diff: bool,
    pub viewer: WorkspaceViewer,
    pub editing: bool,
    pub dirty: bool,
    pub edit_buf: TextEdit,
    pub find_open: bool,
    pub find_buf: TextEdit,
    pub replace_buf: TextEdit,
    pub highlight_line: Option<usize>,
    pub show_all_lines: bool,
    pub disk_mtime: Option<std::time::SystemTime>,
}

impl EditorFileTab {
    pub fn from_viewer(id: String, viewer: WorkspaceViewer) -> Self {
        match &viewer {
            WorkspaceViewer::File(preview) => {
                let name = preview
                    .rel_path
                    .rsplit(['/', '\\'])
                    .next()
                    .filter(|s| !s.is_empty())
                    .unwrap_or(preview.rel_path.as_str())
                    .to_string();
                let initial_text = if preview.is_binary {
                    String::new()
                } else {
                    preview.content.clone()
                };
                let disk_mtime = std::fs::metadata(&preview.full_path)
                    .and_then(|m| m.modified())
                    .ok();
                Self {
                    id,
                    title: name.clone(),
                    icon_name: name,
                    is_diff: false,
                    viewer,
                    editing: false,
                    dirty: false,
                    edit_buf: TextEdit::new(initial_text),
                    find_open: false,
                    find_buf: TextEdit::default(),
                    replace_buf: TextEdit::default(),
                    highlight_line: None,
                    show_all_lines: false,
                    disk_mtime,
                }
            }
            WorkspaceViewer::Diff { title, .. } => {
                let clean = title
                    .split(" · ")
                    .next()
                    .unwrap_or(title.as_str())
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or(title.as_str())
                    .to_string();
                Self {
                    id,
                    title: clean.clone(),
                    icon_name: clean,
                    is_diff: true,
                    viewer,
                    editing: false,
                    dirty: false,
                    edit_buf: TextEdit::default(),
                    find_open: false,
                    find_buf: TextEdit::default(),
                    replace_buf: TextEdit::default(),
                    highlight_line: None,
                    show_all_lines: false,
                    disk_mtime: None,
                }
            }
        }
    }

    pub fn is_editable_file(&self) -> bool {
        matches!(&self.viewer, WorkspaceViewer::File(p) if !p.is_binary && !p.truncated)
    }

    pub fn match_key(&self) -> String {
        match &self.viewer {
            WorkspaceViewer::File(p) => format!("file:{}", p.full_path.to_ascii_lowercase()),
            WorkspaceViewer::Diff { title, .. } => format!("diff:{title}"),
        }
    }
}

/// One tab in the Top `TitleBar` (`WorkspaceTab`).
#[derive(Clone, Debug)]
pub struct WorkspaceTabEntry {
    pub id: String,
    pub project_path: String,
    pub project_name: String,
    /// Present for session tabs (or session + side-by-side files); `None` for detached file-only tabs.
    pub session_id: Option<String>,
    /// Optional live terminal id (standalone Top-Bar terminal tab or side-by-side beside session).
    pub terminal_id: Option<String>,
    /// Optional live Watchman Browser tab id (standalone Top-Bar browser tab, `BrowserTabView.tsx` 1:1).
    pub browser_tab_id: Option<String>,
    /// Optional Top-Bar tab group id (`tabGroups.ts` 1:1).
    pub group_id: Option<String>,
    /// Files/diffs open in this tab's Editor Pane (rendered side-by-side if `session_id.is_some()`).
    pub editor_files: Vec<EditorFileTab>,
    pub active_file_id: Option<String>,
    /// Horizontal split ratio for left Session pane (`0.25..=0.75`).
    pub split_ratio: f32,
}

impl WorkspaceTabEntry {
    pub fn active_editor_file(&self) -> Option<&EditorFileTab> {
        if let Some(ref fid) = self.active_file_id
            && let Some(f) = self.editor_files.iter().find(|f| &f.id == fid)
        {
            return Some(f);
        }
        self.editor_files.first()
    }

    pub fn active_editor_file_mut(&mut self) -> Option<&mut EditorFileTab> {
        if let Some(ref fid) = self.active_file_id
            && let Some(pos) = self.editor_files.iter().position(|f| &f.id == fid)
        {
            return self.editor_files.get_mut(pos);
        }
        self.editor_files.first_mut()
    }

    pub fn has_split(&self) -> bool {
        self.session_id.is_some() && !self.editor_files.is_empty()
    }

    pub fn is_file_only(&self) -> bool {
        self.session_id.is_none()
            && self.terminal_id.is_none()
            && self.browser_tab_id.is_none()
            && !self.editor_files.is_empty()
    }

    pub fn is_terminal_only(&self) -> bool {
        self.session_id.is_none()
            && self.browser_tab_id.is_none()
            && self.editor_files.is_empty()
            && self.terminal_id.is_some()
    }

    pub fn is_browser_only(&self) -> bool {
        self.session_id.is_none()
            && self.terminal_id.is_none()
            && self.editor_files.is_empty()
            && self.browser_tab_id.is_some()
    }

    pub fn has_terminal_split(&self) -> bool {
        self.session_id.is_some() && self.terminal_id.is_some()
    }
}

/// Reactive state for Top-Bar workspace tabs, side-by-side split editors, tab groups,
/// live project roadmap progress, and transcript jump-to-bottom triggers.
/// Topic: workspace tabs
pub struct WorkspaceTabsState {
    pub tabs: Vec<WorkspaceTabEntry>,
    pub active_tab_id: String,
    pub next_tab_seq: u64,
    pub next_file_seq: u64,
    /// Highlight Top `TitleBar` strip while dragging a file tab over it.
    pub top_drop_hover: bool,
    /// Highlight Session pane while dragging a file-only Top-Bar tab over it to dock side-by-side.
    pub split_drop_hover: bool,
    /// Last poll timestamp (seconds) when open clean editor files were checked for on-disk edits.
    pub last_editor_watch_secs: f64,
    /// Active right-click context menu on a Top-Bar workspace tab (`TitleBar.tsx` `TitleTabMenu`).
    pub tab_context_menu: Option<WorkspaceTabContextMenu>,
    /// Top-Bar workspace tab groups (`tabGroups.ts` + `TabGroupMenu.tsx`).
    pub groups: Vec<super::WorkspaceTabGroup>,
    pub next_group_seq: u64,
    pub group_menu: Option<super::WorkspaceTabGroupMenu>,
    pub group_rename_input: TextEdit,
    /// Secondary native OS Workspace windows opened via `Ctrl+Shift+N` or tab/group menus.
    pub extra_windows: Vec<(String, rune::WindowHandle)>,
    pub next_window_seq: u64,
    /// Live project roadmap progress line rendered above the session composer (`RoadmapProgress.tsx`).
    pub roadmap_summary: Option<RoadmapProgressSummary>,
    pub roadmap_cwd: String,
    pub roadmap_last_busy: bool,
    pub roadmap_last_poll_secs: f64,
    pub roadmap_poll_gen: u64,
    pub roadmap_poll_inflight: bool,
    /// Tracks active orchestration run progress signature so roadmap refreshes immediately when tasks complete.
    pub roadmap_last_orch_sig: String,
    /// Monotonic jump-to-bottom trigger bumped by the centered down-arrow button to snap scroll to latest turn.
    pub scroll_to_bottom_seq: u64,
    /// True ONLY when the coding transcript is scrolled up with content remaining below the viewport
    /// so the centered down-arrow button hides automatically at the bottom.
    pub transcript_has_content_below: bool,
}

impl Default for WorkspaceTabsState {
    /// Initializes a clean default Workspace tab strip with one empty session tab.
    /// Topic: workspace tabs
    fn default() -> Self {
        let first_id = "wtab-1".to_string();
        Self {
            tabs: vec![WorkspaceTabEntry {
                id: first_id.clone(),
                project_path: String::new(),
                project_name: String::new(),
                session_id: Some("session-0".into()),
                terminal_id: None,
                browser_tab_id: None,
                group_id: None,
                editor_files: Vec::new(),
                active_file_id: None,
                split_ratio: 0.5,
            }],
            active_tab_id: first_id,
            next_tab_seq: 2,
            next_file_seq: 1,
            top_drop_hover: false,
            split_drop_hover: false,
            last_editor_watch_secs: 0.0,
            tab_context_menu: None,
            groups: Vec::new(),
            next_group_seq: 1,
            group_menu: None,
            group_rename_input: TextEdit::default(),
            extra_windows: Vec::new(),
            next_window_seq: 2,
            roadmap_summary: None,
            roadmap_cwd: String::new(),
            roadmap_last_busy: false,
            roadmap_last_poll_secs: -60.0,
            roadmap_poll_gen: 0,
            roadmap_poll_inflight: false,
            roadmap_last_orch_sig: String::new(),
            scroll_to_bottom_seq: 0,
            transcript_has_content_below: false,
        }
    }
}

impl WatchmanState {
    pub fn active_workspace_tab(&self) -> Option<&WorkspaceTabEntry> {
        self.ws_tabs
            .tabs
            .iter()
            .find(|t| t.id == self.ws_tabs.active_tab_id)
            .or_else(|| self.ws_tabs.tabs.first())
    }

    pub fn active_workspace_tab_mut(&mut self) -> Option<&mut WorkspaceTabEntry> {
        let active_id = self.ws_tabs.active_tab_id.clone();
        if let Some(pos) = self.ws_tabs.tabs.iter().position(|t| t.id == active_id) {
            return self.ws_tabs.tabs.get_mut(pos);
        }
        self.ws_tabs.tabs.first_mut()
    }

    /// Exact `titleTabClosable` rule from `titleTabModel.ts`:
    /// any tab is closable when there is >1 visible tab in the active workspace, OR it is a
    /// blank New Project tab while another project exists, OR the single tab is non-blank.
    pub fn workspace_tab_closable(&self, tab: &WorkspaceTabEntry) -> bool {
        let visible_count = self
            .ws_tabs
            .tabs
            .iter()
            .filter(|t| self.tab_belongs_to_active_workspace(t))
            .count();
        if visible_count > 1 || (self.is_blank_new_project_tab(tab) && self.ws_tabs.tabs.len() > 1)
        {
            return true;
        }
        if !tab.editor_files.is_empty()
            || tab.terminal_id.is_some()
            || tab.browser_tab_id.is_some()
        {
            return true;
        }
        if let Some(ref sid) = tab.session_id
            && let Some(sess) = self.sessions.iter().find(|s| &s.id == sid)
        {
            return !sess.turns.is_empty();
        }
        false
    }

    /// Display headline + optional subtitle for one Top-Bar tab (`titleTabModel.ts` `tabCopy`).
    pub fn workspace_tab_copy(&self, tab: &WorkspaceTabEntry) -> (String, Option<String>) {
        let sess_title = tab
            .session_id
            .as_deref()
            .and_then(|sid| self.sessions.iter().find(|s| s.id == sid))
            .map(|s| s.title.trim())
            .filter(|t| !t.is_empty() && *t != "New session")
            .map(String::from);
        let file_title = tab.active_editor_file().map(|f| f.title.clone());

        if tab.is_browser_only() {
            if let Some(btab) = tab
                .browser_tab_id
                .as_deref()
                .and_then(|bid| self.browser.find(bid))
            {
                return (btab.display_title(), None);
            }
            return ("Incord X".into(), None);
        }

        if tab.is_terminal_only() {
            if let Some(entry) = tab.terminal_id.as_deref().and_then(|tid| self.term.find(tid)) {
                return entry.tab_copy();
            }
            return ("Terminal".into(), None);
        }

        if tab.is_file_only() {
            let headline = file_title.unwrap_or_else(|| "File".into());
            let meta = if tab.editor_files.len() > 1 {
                Some(format!("+{} files", tab.editor_files.len() - 1))
            } else {
                None
            };
            return (headline, meta);
        }

        let headline = sess_title
            .or_else(|| {
                if tab.has_split() {
                    Some("New session".into())
                } else {
                    None
                }
            })
            .unwrap_or_else(|| "New session".into());
        let meta = file_title.or_else(|| {
            tab.terminal_id
                .as_deref()
                .and_then(|tid| self.term.find(tid))
                .map(|t| t.title.clone())
        });
        (headline, meta)
    }

    /// Opens a brand-new Session tab right in the Top `TitleBar` (`+` / `Ctrl+T`).
    /// Hard rule: at most ONE empty 0-turn session window may exist for the active project (or
    /// projectless) at a time — if one already exists, focus/reuse it instead of creating duplicates!
    pub fn new_workspace_session_tab(&mut self) {
        let focused_cwd = self.active_workspace_cwd();
        let (proj_path, proj_name, branch) = self
            .current_project()
            .map(|p| {
                let cwd = if !focused_cwd.trim().is_empty() {
                    focused_cwd.clone()
                } else {
                    p.path.clone()
                };
                (cwd, self.project_display_name(p), p.branch.clone())
            })
            .unwrap_or_else(|| (focused_cwd, "Workspace".into(), String::new()));

        let same_empty = |s: &SessionRecord| {
            s.turns.is_empty()
                && !s.busy
                && !s.is_new_project
                && !self.ws.archived_session_ids.contains(&s.id)
                && ((proj_path.is_empty() && s.project_path.trim().is_empty())
                    || (!proj_path.is_empty()
                        && watchman_engine::same_project_ref(&s.project_path, &proj_path)))
        };
        if let Some(existing_tab) = self.ws_tabs.tabs.iter().find(|t| {
            t.editor_files.is_empty()
                && t.terminal_id.is_none()
                && t.browser_tab_id.is_none()
                && t.session_id
                    .as_deref()
                    .and_then(|sid| self.sessions.iter().find(|s| s.id == sid))
                    .is_some_and(same_empty)
        }) {
            let tid = existing_tab.id.clone();
            self.select_workspace_tab(&tid);
            return;
        }
        let existing_sess_id = self
            .sessions
            .iter()
            .position(same_empty)
            .map(|pos| {
                self.active_session = pos;
                self.sessions[pos].id.clone()
            });
        let sess_id = if let Some(sid) = existing_sess_id {
            sid
        } else {
            let sid = format!("session-{}", self.next_id);
            self.next_id += 1;
            self.sessions.insert(
                0,
                SessionRecord {
                    id: sid.clone(),
                    title: "New session".into(),
                    agent: self.selected_agent.clone(),
                    model: self.selected_model.clone(),
                    project_path: proj_path.clone(),
                    branch,
                    updated: "just now".into(),
                    busy: false,
                    status_done: false,
                    active_activity: String::new(),
                    provider_session_id: None,
                    memory_primed_agent: None,
                    memory_project: None,
                    memory_topics: Vec::new(),
                    memory_session_ids: Vec::new(),
                    capture_seq: 0,
                    context_pct: 0,
                    context_tokens: 0,
                    cache_last_used_ms: 0,
                    cache_spell_acted: false,
                    cache_warm: false, prefix_stability: Default::default(), last_prefix_status: None,
                    review_open: false,
                    edited_files: Vec::new(),
                    subagents: Vec::new(),
                    turns: Vec::new(),
                    operator_enabled: false,
                    saved_drafts: Vec::new(),
                    pending_plan: None,
                    orch_proposal: None,
                    orch_run: None,
                    turn_gen: 0,
                    is_new_project: false,
                },
            );
            self.active_session = 0;
            sid
        };

        let tab_id = format!("wtab-{}", self.ws_tabs.next_tab_seq);
        self.ws_tabs.next_tab_seq += 1;
        self.ws_tabs.tabs.push(WorkspaceTabEntry {
            id: tab_id.clone(),
            project_path: proj_path,
            project_name: proj_name,
            session_id: Some(sess_id),
            terminal_id: None,
            browser_tab_id: None,
            group_id: None,
            editor_files: Vec::new(),
            active_file_id: None,
            split_ratio: 0.5,
        });
        self.ws_tabs.active_tab_id = tab_id;
        // Sync per-session composer draft & model selection for the newly created/focused tab.
        self.sync_active_session_context();
        self.navigate(Page::Workspace);
        self.sync_voice_surface();
    }

    /// 1:1 port of `ProjectRail.tsx::onNewProject`: opens a blank new project session tab
    /// with no project folder bound yet. Hard rule: AT MOST ONE empty projectless `"New project"`
    /// window may exist at any time — clicking it again focuses the existing blank window!
    pub fn start_new_blank_project_session(&mut self) {
        let is_empty_new_proj = |s: &SessionRecord| {
            s.is_new_project && s.project_path.trim().is_empty() && s.turns.is_empty() && !s.busy
        };
        if let Some(existing_tab) = self.ws_tabs.tabs.iter().find(|t| {
            t.session_id
                .as_deref()
                .and_then(|sid| self.sessions.iter().find(|s| s.id == sid))
                .is_some_and(is_empty_new_proj)
        }) {
            let tid = existing_tab.id.clone();
            self.settings_open = false;
            self.select_workspace_tab(&tid);
            return;
        }
        let existing_sid = self
            .sessions
            .iter()
            .position(is_empty_new_proj)
            .map(|pos| {
                self.active_session = pos;
                self.sessions[pos].id.clone()
            });
        let sess_id = if let Some(sid) = existing_sid {
            sid
        } else {
            let sid = format!("session-{}", self.next_id);
            self.next_id += 1;
            self.sessions.insert(
                0,
                SessionRecord {
                    id: sid.clone(),
                    title: "New project".into(),
                    agent: self.selected_agent.clone(),
                    model: self.selected_model.clone(),
                    project_path: String::new(),
                    branch: String::new(),
                    updated: "just now".into(),
                    busy: false,
                    status_done: false,
                    active_activity: String::new(),
                    provider_session_id: None,
                    memory_primed_agent: None,
                    memory_project: None,
                    memory_topics: Vec::new(),
                    memory_session_ids: Vec::new(),
                    capture_seq: 0,
                    context_pct: 0,
                    context_tokens: 0,
                    cache_last_used_ms: 0,
                    cache_spell_acted: false,
                    cache_warm: false, prefix_stability: Default::default(), last_prefix_status: None,
                    review_open: false,
                    edited_files: Vec::new(),
                    subagents: Vec::new(),
                    turns: Vec::new(),
                    operator_enabled: false,
                    saved_drafts: Vec::new(),
                    pending_plan: None,
                    orch_proposal: None,
                    orch_run: None,
                    turn_gen: 0,
                    is_new_project: true,
                },
            );
            self.active_session = 0;
            sid
        };

        let tab_id = format!("wtab-{}", self.ws_tabs.next_tab_seq);
        self.ws_tabs.next_tab_seq += 1;
        self.ws_tabs.tabs.push(WorkspaceTabEntry {
            id: tab_id.clone(),
            project_path: String::new(),
            project_name: "New project".into(),
            session_id: Some(sess_id),
            terminal_id: None,
            browser_tab_id: None,
            group_id: None,
            editor_files: Vec::new(),
            active_file_id: None,
            split_ratio: 0.5,
        });
        self.ws_tabs.active_tab_id = tab_id;
        // Isolate the blank New project session composer from any prior project's typed draft.
        self.sync_active_session_context();
        self.workspace_tab = super::WorkspaceTab::Sessions;
        self.settings_open = false;
        self.navigate(Page::Workspace);
    }

    /// Selects an existing Top-Bar tab and focuses its backing session (if any), keeping the
    /// active project rail and workspace sidebar synchronized with the selected tab's project.
    pub fn select_workspace_tab(&mut self, tab_id: &str) {
        self.project_board.open = false;
        if let Some(tab) = self.ws_tabs.tabs.iter().find(|t| t.id == tab_id).cloned() {
            self.ws_tabs.active_tab_id = tab.id.clone();
            if let Some(ref sid) = tab.session_id {
                if let Some(pos) = self.sessions.iter().position(|s| &s.id == sid) {
                    self.active_session = pos;
                } else {
                    // Tab's backing session was removed: bind a clean empty session instead of
                    // leaving `active_session` pointing at a different tab's session!
                    let new_sid = format!("session-{}", self.next_id);
                    self.next_id += 1;
                    let branch = self
                        .engine
                        .projects
                        .iter()
                        .find(|p| watchman_engine::same_project_ref(&p.path, &tab.project_path))
                        .map(|p| p.branch.clone())
                        .unwrap_or_default();
                    self.sessions.insert(
                        0,
                        SessionRecord {
                            id: new_sid.clone(),
                            title: "New session".into(),
                            agent: self.selected_agent.clone(),
                            model: self.selected_model.clone(),
                            project_path: tab.project_path.clone(),
                            branch,
                            updated: "just now".into(),
                            busy: false,
                            status_done: false,
                            active_activity: String::new(),
                            provider_session_id: None,
                            memory_primed_agent: None,
                            memory_project: None,
                            memory_topics: Vec::new(),
                            memory_session_ids: Vec::new(),
                            capture_seq: 0,
                            context_pct: 0,
                            context_tokens: 0,
                            cache_last_used_ms: 0,
                            cache_spell_acted: false,
                            cache_warm: false, prefix_stability: Default::default(), last_prefix_status: None,
                            review_open: false,
                            edited_files: Vec::new(),
                            subagents: Vec::new(),
                            turns: Vec::new(),
                            operator_enabled: false,
                            saved_drafts: Vec::new(),
                            pending_plan: None,
                            orch_proposal: None,
                            orch_run: None,
                            turn_gen: 0,
                            is_new_project: false,
                        },
                    );
                    self.active_session = 0;
                    if let Some(tmut) = self.ws_tabs.tabs.iter_mut().find(|t| t.id == tab.id) {
                        tmut.session_id = Some(new_sid);
                    }
                }
            }
            if !tab.project_path.trim().is_empty()
                && let Some(pidx) = self
                    .engine
                    .projects
                    .iter()
                    .position(|p| watchman_engine::same_project_ref(&p.path, &tab.project_path))
                && pidx != self.active_project
            {
                self.active_project = pidx;
                self.ws.reset_for_project();
                self.refresh_workspace_sidebar();
            }
            // Swap composer draft text and per-project model/mode state to this tab's session.
            self.sync_active_session_context();
            self.navigate(Page::Workspace);
            self.sync_voice_surface();
        }
    }

    /// Opens or focuses a sidebar session by index, closing Project Board and any inline viewer,
    /// reusing an existing tab for that session (or opening a dedicated tab when another non-blank
    /// session is already open in the active tab so one project supports multiple concurrent tabs).
    /// Topic: workspace tabs
    pub fn open_or_focus_session(&mut self, idx: usize) {
        let Some((sid, proj_path)) = self.sessions.get_mut(idx).map(|ss| {
            ss.status_done = false;
            (ss.id.clone(), ss.project_path.clone())
        }) else {
            return;
        };
        self.project_board.open = false;
        self.ws.active_viewer = None;
        self.active_session = idx;

        // Keep the active project rail synced to this session's project.
        if !proj_path.trim().is_empty()
            && let Some(pidx) = self
                .engine
                .projects
                .iter()
                .position(|p| watchman_engine::same_project_ref(&p.path, &proj_path))
            && pidx != self.active_project
        {
            self.active_project = pidx;
            self.ws.reset_for_project();
            self.refresh_workspace_sidebar();
        }

        // 1. If a top-bar tab already holds this session, switch directly to it.
        if let Some(tid) = self
            .ws_tabs
            .tabs
            .iter()
            .find(|t| t.session_id.as_deref() == Some(sid.as_str()))
            .map(|t| t.id.clone())
        {
            self.select_workspace_tab(&tid);
            return;
        }

        let proj_name = self
            .engine
            .projects
            .iter()
            .find(|p| !proj_path.trim().is_empty() && watchman_engine::same_project_ref(&p.path, &proj_path))
            .map(|p| self.project_display_name(p))
            .unwrap_or_else(|| {
                std::path::Path::new(&proj_path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .filter(|n| !n.is_empty())
                    .unwrap_or("Session")
                    .to_string()
            });

        // 2. If the active tab is empty/blank (or has no session yet), adopt it cleanly;
        //    otherwise open a fresh tab so the previous session stays open in its own tab!
        let can_reuse_active = self.active_workspace_tab().is_some_and(|t| {
            t.session_id.is_none() || self.is_blank_session_tab(t)
        });
        if can_reuse_active && let Some(tab) = self.active_workspace_tab_mut() {
            tab.session_id = Some(sid);
            if !proj_path.trim().is_empty() {
                tab.project_path = proj_path;
                tab.project_name = proj_name;
            }
            tab.browser_tab_id = None;
        } else {
            let tab_id = format!("wtab-{}", self.ws_tabs.next_tab_seq);
            self.ws_tabs.next_tab_seq += 1;
            self.ws_tabs.tabs.push(WorkspaceTabEntry {
                id: tab_id.clone(),
                project_path: proj_path,
                project_name: proj_name,
                session_id: Some(sid),
                terminal_id: None,
                browser_tab_id: None,
                group_id: None,
                editor_files: Vec::new(),
                active_file_id: None,
                split_ratio: 0.5,
            });
            self.ws_tabs.active_tab_id = tab_id;
        }

        self.workspace_tab = super::WorkspaceTab::Sessions;
        self.sync_active_session_context();
        self.navigate(Page::Workspace);
        self.sync_voice_surface();
    }

    /// Closes a Top-Bar tab via its `×` button (`Ctrl+W`).
    pub fn close_workspace_tab(&mut self, tab_id: &str) {
        self.ws_tabs.tab_context_menu = None;
        self.ws_tabs.group_menu = None;
        let Some(idx) = self.ws_tabs.tabs.iter().position(|t| t.id == tab_id) else {
            return;
        };
        let closing_sid = self.ws_tabs.tabs[idx].session_id.clone();
        if let Some(ref sid) = closing_sid
            && let Some(pos) = self.sessions.iter().position(|s| &s.id == sid)
        {
            let fallback_cwd = if self.sessions[pos].is_new_project {
                String::new()
            } else {
                self.active_workspace_cwd()
            };
            let mut pause_run: Option<(String, String)> = None;
            {
                let sess = &mut self.sessions[pos];
                let was_working = sess.busy
                    || sess.turns.iter().any(|t| t.pending || t.subagents.iter().any(|sb| sb.active));
                if was_working {
                    let _ = watchman_engine::cancel_active_harness_turn(sid);
                    sess.busy = false;
                    sess.active_activity.clear();
                    sess.turn_gen = sess.turn_gen.wrapping_add(1);
                    for t in &mut sess.turns {
                        t.pending = false;
                        t.work_open = false;
                        for sb in &mut t.subagents {
                            sb.active = false;
                        }
                    }
                    for sb in &mut sess.subagents {
                        sb.active = false;
                    }
                }
                if let Some(ref mut run) = sess.orch_run
                    && run.status == "active"
                {
                    run.status = "paused".into();
                    run.stop_requested = true;
                    let cwd = if sess.project_path.is_empty() {
                        fallback_cwd.clone()
                    } else {
                        sess.project_path.clone()
                    };
                    pause_run = Some((run.run_id.clone(), cwd));
                }
            }
            if let Some((run_id, cwd)) = pause_run {
                super::session_orch_loops::cancel_orch_loop(&run_id);
                if self.app_handle.is_some() && !cwd.is_empty() {
                    let _ = rune::task::spawn("watchman-close-tab-pause-orch", move || {
                        let _ = watchman_engine::orch_run_pause_cwd(&run_id, &cwd, "Session tab closed");
                    });
                }
            }
            super::session_fallback::spawn_finalize_session_on_close(
                self.app_handle.clone(),
                &self.sessions[pos],
                &fallback_cwd,
            );
            // If the closed session was a completely empty draft (0 turns), remove it instead of
            // leaving duplicate blank "New session" entries piling up in the sidebar.
            if self.sessions[pos].turns.is_empty() && !self.sessions[pos].busy {
                self.sessions.remove(pos);
            }
        }
        if self.ws_tabs.tabs.len() == 1 {
            // Reset last non-blank tab to a clean blank session tab — reusing any existing empty
            // session for this project so closing a tab NEVER creates duplicate "New session" rows!
            if !self.workspace_tab_closable(&self.ws_tabs.tabs[0]) {
                return;
            }
            let focused_cwd = self.active_workspace_cwd();
            let (proj_path, branch) = self
                .current_project()
                .map(|p| {
                    let cwd = if !focused_cwd.trim().is_empty() {
                        focused_cwd.clone()
                    } else {
                        p.path.clone()
                    };
                    (cwd, p.branch.clone())
                })
                .unwrap_or_else(|| (focused_cwd, String::new()));
            let reused_pos = self.sessions.iter().position(|s| {
                s.turns.is_empty()
                    && !s.busy
                    && !s.is_new_project
                    && !self.ws.archived_session_ids.contains(&s.id)
                    && (proj_path.is_empty()
                        || watchman_engine::same_project_ref(&s.project_path, &proj_path))
            });
            let (target_idx, sess_id) = if let Some(pos) = reused_pos {
                (pos, self.sessions[pos].id.clone())
            } else {
                let sess_id = format!("session-{}", self.next_id);
                self.next_id += 1;
                self.sessions.insert(
                    0,
                    SessionRecord {
                        id: sess_id.clone(),
                        title: "New session".into(),
                        agent: self.selected_agent.clone(),
                        model: self.selected_model.clone(),
                        project_path: proj_path.clone(),
                        branch,
                        updated: "just now".into(),
                        busy: false,
                        status_done: false,
                        active_activity: String::new(),
                        provider_session_id: None,
                        memory_primed_agent: None,
                        memory_project: None,
                        memory_topics: Vec::new(),
                        memory_session_ids: Vec::new(),
                        capture_seq: 0,
                        context_pct: 0,
                        context_tokens: 0,
                        cache_last_used_ms: 0,
                        cache_spell_acted: false,
                        cache_warm: false, prefix_stability: Default::default(), last_prefix_status: None,
                        review_open: false,
                        edited_files: Vec::new(),
                        subagents: Vec::new(),
                        turns: Vec::new(),
                        operator_enabled: false,
                        saved_drafts: Vec::new(),
                        pending_plan: None,
                        orch_proposal: None,
                        orch_run: None,
                        turn_gen: 0,
                        is_new_project: false,
                    },
                );
                (0, sess_id)
            };
            let old_term = self.ws_tabs.tabs[0].terminal_id.take();
            let old_browser = self.ws_tabs.tabs[0].browser_tab_id.take();
            if let Some(tid) = old_term {
                self.close_terminal_tab(&tid);
            }
            if let Some(bid) = old_browser {
                self.close_browser_host_tab(&bid);
            }
            self.active_session = target_idx;
            self.ws_tabs.tabs[0].session_id = Some(sess_id.clone());
            self.ws_tabs.tabs[0].project_path = proj_path;
            self.ws_tabs.tabs[0].group_id = None;
            self.ws_tabs.tabs[0].editor_files.clear();
            self.ws_tabs.tabs[0].active_file_id = None;
            self.prune_empty_tab_groups();
            // Prune any orphaned duplicate 0-turn empty sessions not bound to any open tab.
            let tab_sids: Vec<String> = self
                .ws_tabs
                .tabs
                .iter()
                .filter_map(|t| t.session_id.clone())
                .collect();
            self.sessions.retain(|s| {
                !s.turns.is_empty() || s.busy || tab_sids.iter().any(|id| id == &s.id)
            });
            self.active_session = self
                .sessions
                .iter()
                .position(|s| s.id == sess_id)
                .unwrap_or(0);
            self.sync_voice_surface();
            return;
        }

        let was_active = self.ws_tabs.active_tab_id == tab_id;
        let removed_term = if self.ws_tabs.tabs[idx].is_terminal_only() {
            self.ws_tabs.tabs[idx].terminal_id.clone()
        } else {
            None
        };
        let removed_browser = if self.ws_tabs.tabs[idx].is_browser_only() {
            self.ws_tabs.tabs[idx].browser_tab_id.clone()
        } else {
            None
        };
        self.ws_tabs.tabs.remove(idx);
        if let Some(tid) = removed_term {
            self.close_terminal_tab(&tid);
        }
        if let Some(bid) = removed_browser {
            self.close_browser_host_tab(&bid);
        }
        if was_active {
            let next_idx = idx.min(self.ws_tabs.tabs.len() - 1);
            let next_id = self.ws_tabs.tabs[next_idx].id.clone();
            self.select_workspace_tab(&next_id);
        }
        self.ws_tabs.tab_context_menu = None;
        self.prune_empty_tab_groups();
        self.sync_voice_surface();
    }

    /// Exact `titleTabContextCloseIds` (`titleTabModel.ts`): tab ids affected by a right-click
    /// context-menu close action relative to `target_id`.
    pub fn workspace_tab_context_close_ids(
        &self,
        target_id: &str,
        scope: TabCloseScope,
    ) -> Vec<String> {
        let Some(target_idx) = self.ws_tabs.tabs.iter().position(|t| t.id == target_id) else {
            return Vec::new();
        };
        match scope {
            TabCloseScope::Left => self.ws_tabs.tabs[..target_idx]
                .iter()
                .map(|t| t.id.clone())
                .collect(),
            TabCloseScope::Right => self.ws_tabs.tabs[target_idx + 1..]
                .iter()
                .map(|t| t.id.clone())
                .collect(),
            TabCloseScope::Others => self
                .ws_tabs
                .tabs
                .iter()
                .filter(|t| t.id != target_id)
                .map(|t| t.id.clone())
                .collect(),
        }
    }

    /// Exact `titleTabsCanCloseAll` (`titleTabModel.ts`): true unless the sole remaining tab is blank.
    pub fn workspace_tabs_can_close_all(&self) -> bool {
        self.ws_tabs
            .tabs
            .iter()
            .any(|tab| self.workspace_tab_closable(tab))
    }

    /// Closes a batch of workspace tabs and focuses `fallback_id` if still present.
    pub fn close_workspace_tabs_many(&mut self, ids: Vec<String>, fallback_id: Option<&str>) {
        self.ws_tabs.tab_context_menu = None;
        for id in ids {
            if self.ws_tabs.tabs.len() <= 1 {
                break;
            }
            self.close_workspace_tab(&id);
        }
        if let Some(fb) = fallback_id
            && self.ws_tabs.tabs.iter().any(|t| t.id == fb)
        {
            self.select_workspace_tab(fb);
        }
    }

    /// Closes all workspace tabs, leaving one clean blank session tab (`TitleBar.tsx` `onCloseAll`).
    pub fn close_all_workspace_tabs(&mut self) {
        self.ws_tabs.tab_context_menu = None;
        self.ws_tabs.group_menu = None;
        let ids: Vec<String> = self.ws_tabs.tabs.iter().map(|t| t.id.clone()).collect();
        for id in ids {
            if self.ws_tabs.tabs.len() > 1 {
                self.close_workspace_tab(&id);
            }
        }
        if let Some(last_id) = self.ws_tabs.tabs.first().map(|t| t.id.clone())
            && self
                .ws_tabs
                .tabs
                .first()
                .is_some_and(|t| self.workspace_tab_closable(t))
        {
            self.close_workspace_tab(&last_id);
        }
        for tab in &mut self.ws_tabs.tabs {
            tab.group_id = None;
        }
        self.ws_tabs.group_menu = None;
        self.prune_empty_tab_groups();
    }

    /// Archives the conversation associated with `tab_id` (`TitleBar.tsx` `onArchiveTab`).
    pub fn archive_workspace_tab_session(&mut self, tab_id: &str) {
        self.ws_tabs.tab_context_menu = None;
        if let Some(sid) = self
            .ws_tabs
            .tabs
            .iter()
            .find(|t| t.id == tab_id)
            .and_then(|t| t.session_id.clone())
        {
            self.archive_session(sid);
        }
    }

    /// Opens the permanent delete confirmation dialog for `tab_id`'s session (`TitleBar.tsx` `onDeleteTab`).
    pub fn request_delete_workspace_tab_session(&mut self, tab_id: &str) {
        self.ws_tabs.tab_context_menu = None;
        let Some(sid) = self
            .ws_tabs
            .tabs
            .iter()
            .find(|t| t.id == tab_id)
            .and_then(|t| t.session_id.clone())
        else {
            return;
        };
        self.ws.confirm_remove_session = Some(sid);
    }

    /// Computes `(done_tasks, accepted_tasks, total_tasks, signature)` for the active workspace's
    /// live orchestration run so the roadmap strip updates in real time as workers finish tasks.
    /// Topic: roadmap live sync
    pub fn active_project_orch_progress(&self, cwd: &str) -> Option<(usize, usize, usize, String)> {
        let run = self
            .current_session()
            .and_then(|x| x.orch_run.as_ref())
            .or_else(|| {
                self.sessions.iter().find_map(|sess| {
                    if sess.project_path.eq_ignore_ascii_case(cwd) {
                        sess.orch_run.as_ref()
                    } else {
                        None
                    }
                })
            })?;
        let total = run.tasks.len();
        if total == 0 {
            return None;
        }
        let done = run
            .tasks
            .iter()
            .filter(|t| t.status.eq_ignore_ascii_case("completed") || t.accepted)
            .count();
        let accepted = run.tasks.iter().filter(|t| t.accepted).count();
        let sig = format!("{}:{}:{}:{}:{total}", run.run_id, run.status, done, accepted);
        Some((done, accepted, total, sig))
    }

    /// Non-blocking 30s (or 8s during active orchestration) / cwd-change / busy-transition /
    /// orchestration-task-completion poller for the active project's roadmap (`RoadmapProgress.tsx` 1:1).
    /// Topic: roadmap live sync
    pub fn poll_roadmap_progress(&mut self, now: f64) {
        let cwd = self.active_workspace_cwd();
        let is_blank_new = self
            .current_session()
            .is_some_and(|x| x.is_new_project || x.project_path.trim().is_empty());
        if cwd.trim().is_empty() || is_blank_new {
            if self.ws_tabs.roadmap_summary.is_some() || !self.ws_tabs.roadmap_cwd.is_empty() {
                self.ws_tabs.roadmap_summary = None;
                self.ws_tabs.roadmap_cwd.clear();
                self.ws_tabs.roadmap_last_orch_sig.clear();
                self.ws_tabs.roadmap_poll_gen = self.ws_tabs.roadmap_poll_gen.wrapping_add(1);
                self.ws_tabs.roadmap_poll_inflight = false;
            }
            return;
        }
        let busy = self.current_session().is_some_and(|x| x.busy);
        let orch_sig = self
            .active_project_orch_progress(&cwd)
            .map(|(_, _, _, sig)| sig)
            .unwrap_or_default();
        let has_active_orch = !orch_sig.is_empty();
        let cwd_changed = !self.ws_tabs.roadmap_cwd.eq_ignore_ascii_case(&cwd);
        let busy_flipped = busy != self.ws_tabs.roadmap_last_busy;
        let orch_changed = orch_sig != self.ws_tabs.roadmap_last_orch_sig;
        let poll_interval = if has_active_orch { 8.0 } else { 30.0 };
        let interval_due = now - self.ws_tabs.roadmap_last_poll_secs >= poll_interval;
        if !cwd_changed && !busy_flipped && !orch_changed && !interval_due {
            return;
        }
        if cwd_changed {
            self.ws_tabs.roadmap_summary = None;
            self.ws_tabs.roadmap_cwd = cwd.clone();
            self.ws_tabs.roadmap_poll_inflight = false;
        } else if self.ws_tabs.roadmap_poll_inflight {
            return;
        }
        self.ws_tabs.roadmap_last_busy = busy;
        self.ws_tabs.roadmap_last_orch_sig = orch_sig;
        self.ws_tabs.roadmap_last_poll_secs = now;
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.ws_tabs.roadmap_poll_gen = self.ws_tabs.roadmap_poll_gen.wrapping_add(1);
        let req_gen = self.ws_tabs.roadmap_poll_gen;
        self.ws_tabs.roadmap_poll_inflight = true;
        let _ = rune::task::spawn("watchman-roadmap-status", move || {
            let summary = watchman_engine::fetch_project_roadmap(&cwd, "status", None)
                .ok()
                .and_then(|v| parse_roadmap_progress_summary(&v));
            handle.update_if(move |s, _| {
                if s.ws_tabs.roadmap_poll_gen != req_gen {
                    return false;
                }
                s.ws_tabs.roadmap_poll_inflight = false;
                if !s.ws_tabs.roadmap_cwd.eq_ignore_ascii_case(&cwd) {
                    return false;
                }
                if s.ws_tabs.roadmap_summary != summary {
                    s.ws_tabs.roadmap_summary = summary;
                    true
                } else {
                    false
                }
            });
        });
    }

    /// Opens a file or diff **side-by-side** beside the current session in the active Workspace Tab!
    /// Never replaces/hides the session pane (exact `openFileInWorkspace` from Watchman).
    pub fn open_file_in_workspace_split(&mut self, viewer: WorkspaceViewer) {
        let fid = format!("efile-{}", self.ws_tabs.next_file_seq);
        self.ws_tabs.next_file_seq += 1;
        let entry = EditorFileTab::from_viewer(fid.clone(), viewer);
        let match_key = entry.match_key();

        if self.ws_tabs.tabs.is_empty() {
            self.new_workspace_session_tab();
        }
        if let Some(tab) = self.active_workspace_tab_mut() {
            if let Some(existing) = tab
                .editor_files
                .iter_mut()
                .find(|f| f.match_key() == match_key)
            {
                let has_unsaved = existing.dirty
                    || matches!(
                        &existing.viewer,
                        WorkspaceViewer::File(p) if !p.is_binary && existing.edit_buf.text != p.content
                    );
                if has_unsaved {
                    existing.dirty = true;
                } else {
                    if let WorkspaceViewer::File(ref p) = entry.viewer
                        && !p.is_binary
                    {
                        existing.edit_buf = TextEdit::new(p.content.clone());
                    }
                    existing.disk_mtime = entry.disk_mtime;
                    existing.viewer = entry.viewer;
                }
                let existing_id = existing.id.clone();
                tab.active_file_id = Some(existing_id);
            } else {
                tab.editor_files.push(entry);
                tab.active_file_id = Some(fid);
            }
        }
        self.navigate(Page::Workspace);
    }

    pub fn select_editor_file(&mut self, tab_id: &str, file_id: &str) {
        if let Some(tab) = self.ws_tabs.tabs.iter_mut().find(|t| t.id == tab_id)
            && tab.editor_files.iter().any(|f| f.id == file_id)
        {
            tab.active_file_id = Some(file_id.to_string());
        }
    }

    pub fn close_editor_file(&mut self, tab_id: &str, file_id: &str) {
        let Some(pos) = self.ws_tabs.tabs.iter().position(|t| t.id == tab_id) else {
            return;
        };
        let tab = &mut self.ws_tabs.tabs[pos];
        let Some(fidx) = tab.editor_files.iter().position(|f| f.id == file_id) else {
            return;
        };
        tab.editor_files.remove(fidx);
        if tab.active_file_id.as_deref() == Some(file_id) {
            tab.active_file_id = tab
                .editor_files
                .get(fidx.min(tab.editor_files.len().saturating_sub(1)))
                .map(|f| f.id.clone());
        }
        // If this was a detached file-only top-bar tab and its last file closed, close the tab too
        if tab.editor_files.is_empty() && tab.session_id.is_none() {
            let tid = tab.id.clone();
            self.close_workspace_tab(&tid);
        }
    }

    /// Removes any open editor file matching `full_path` (e.g. after deleting a file in Explorer).
    pub fn close_open_file_by_path(&mut self, full_path: &str) {
        let target = format!("file:{}", full_path.to_ascii_lowercase());
        let matches: Vec<(String, String)> = self
            .ws_tabs
            .tabs
            .iter()
            .flat_map(|t| {
                t.editor_files
                    .iter()
                    .filter(|f| f.match_key() == target)
                    .map(|f| (t.id.clone(), f.id.clone()))
            })
            .collect();
        for (tid, fid) in matches {
            self.close_editor_file(&tid, &fid);
        }
    }

    /// Detaches `file_id` from a side-by-side split pane and promotes it into its OWN
    /// standalone Top-Bar tab (`PaneTree.tsx` `onDetachPane` 1:1 port)!
    pub fn detach_file_to_top_bar(
        &mut self,
        from_tab_id: &str,
        file_id: &str,
        insert_before_tab_id: Option<&str>,
    ) {
        self.ws_tabs.top_drop_hover = false;
        let Some(from_idx) = self.ws_tabs.tabs.iter().position(|t| t.id == from_tab_id) else {
            return;
        };
        // Already a standalone single-file top-bar tab: just reorder if target specified
        if self.ws_tabs.tabs[from_idx].is_file_only()
            && self.ws_tabs.tabs[from_idx].editor_files.len() == 1
        {
            if let Some(target_id) = insert_before_tab_id {
                self.reorder_workspace_tab(from_tab_id, target_id);
            }
            return;
        }
        let Some(fidx) = self.ws_tabs.tabs[from_idx]
            .editor_files
            .iter()
            .position(|f| f.id == file_id)
        else {
            return;
        };
        let file = self.ws_tabs.tabs[from_idx].editor_files.remove(fidx);
        let proj_path = self.ws_tabs.tabs[from_idx].project_path.clone();
        let proj_name = self.ws_tabs.tabs[from_idx].project_name.clone();
        if self.ws_tabs.tabs[from_idx].active_file_id.as_deref() == Some(file_id) {
            let next_f = self.ws_tabs.tabs[from_idx]
                .editor_files
                .get(fidx.min(self.ws_tabs.tabs[from_idx].editor_files.len().saturating_sub(1)))
                .map(|f| f.id.clone());
            self.ws_tabs.tabs[from_idx].active_file_id = next_f;
        }

        let new_tab_id = format!("wtab-{}", self.ws_tabs.next_tab_seq);
        self.ws_tabs.next_tab_seq += 1;
        let fid = file.id.clone();
        let mut new_tab = WorkspaceTabEntry {
            id: new_tab_id.clone(),
            project_path: proj_path,
            project_name: proj_name,
            session_id: None,
            terminal_id: None,
            browser_tab_id: None,
            group_id: None,
            editor_files: vec![file],
            active_file_id: Some(fid),
            split_ratio: 0.5,
        };

        if let Some(target_id) = insert_before_tab_id
            && let Some(ins_idx) = self.ws_tabs.tabs.iter().position(|t| t.id == target_id)
        {
            // Never split a contiguous tab group run: if inserted strictly between two tabs of the
            // same group, inherit that group membership (`applyDetachPaneToTab` 1:1).
            if ins_idx > 0
                && let Some(prev_gid) = self.ws_tabs.tabs[ins_idx - 1].group_id.clone()
                && self.ws_tabs.tabs[ins_idx].group_id.as_deref() == Some(prev_gid.as_str())
            {
                new_tab.group_id = Some(prev_gid);
            }
            self.ws_tabs.tabs.insert(ins_idx, new_tab);
        } else {
            self.ws_tabs.tabs.push(new_tab);
        }
        self.ws_tabs.active_tab_id = new_tab_id;
        self.navigate(Page::Workspace);
    }

    /// Docks a file-only Top-Bar tab back into `target_tab_id`'s side-by-side Editor Pane
    /// (`TitleBar.tsx` `onPlaceOnPane` 1:1 port)!
    pub fn dock_top_tab_side_by_side(&mut self, from_tab_id: &str, target_tab_id: &str) {
        self.ws_tabs.split_drop_hover = false;
        if from_tab_id == target_tab_id {
            return;
        }
        let Some(from_idx) = self.ws_tabs.tabs.iter().position(|t| t.id == from_tab_id) else {
            return;
        };
        if !self.ws_tabs.tabs[from_idx].is_file_only() {
            return;
        }
        let mut files = std::mem::take(&mut self.ws_tabs.tabs[from_idx].editor_files);
        let active_fid = self.ws_tabs.tabs[from_idx].active_file_id.clone();
        self.ws_tabs.tabs.remove(from_idx);
        self.prune_empty_tab_groups();
        if let Some(target) = self.ws_tabs.tabs.iter_mut().find(|t| t.id == target_tab_id) {
            for f in files.drain(..) {
                let mk = f.match_key();
                if !target.editor_files.iter().any(|e| e.match_key() == mk) {
                    target.editor_files.push(f);
                }
            }
            if active_fid.is_some() {
                target.active_file_id = active_fid;
            } else if target.active_file_id.is_none() {
                target.active_file_id = target.editor_files.first().map(|f| f.id.clone());
            }
            self.ws_tabs.active_tab_id = target.id.clone();
        }
    }

    /// Reorders Top-Bar tabs when dragging one Top-Bar tab onto another, preserving contiguous
    /// tab groups (`tabGroups.ts::applyGroupedReorder` 1:1):
    /// - Dropping between two tabs of the same group joins that group.
    /// - Moving along the edge of the same group keeps membership.
    /// - Dragging away from a group removes membership and prunes empty groups.
    pub fn reorder_workspace_tab(&mut self, from_tab_id: &str, to_tab_id: &str) {
        if from_tab_id == to_tab_id {
            return;
        }
        let Some(from_idx) = self.ws_tabs.tabs.iter().position(|t| t.id == from_tab_id) else {
            return;
        };
        let Some(to_idx) = self.ws_tabs.tabs.iter().position(|t| t.id == to_tab_id) else {
            return;
        };
        let tab = self.ws_tabs.tabs.remove(from_idx);
        let ins = to_idx.min(self.ws_tabs.tabs.len());
        self.ws_tabs.tabs.insert(ins, tab);

        let prev_gid = ins
            .checked_sub(1)
            .and_then(|p| self.ws_tabs.tabs.get(p))
            .and_then(|t| t.group_id.clone());
        let next_gid = self
            .ws_tabs
            .tabs
            .get(ins + 1)
            .and_then(|t| t.group_id.clone());
        let cur_gid = self.ws_tabs.tabs[ins].group_id.clone();

        let resolved_gid = if prev_gid.is_some() && prev_gid == next_gid {
            prev_gid
        } else if cur_gid.is_some() && (prev_gid == cur_gid || next_gid == cur_gid) {
            cur_gid
        } else {
            None
        };
        self.ws_tabs.tabs[ins].group_id = resolved_gid;
        self.prune_empty_tab_groups();
    }

    pub fn adjust_active_split_ratio(&mut self, delta: f32) {
        if let Some(tab) = self.active_workspace_tab_mut() {
            tab.split_ratio = (tab.split_ratio + delta).clamp(0.25, 0.75);
        }
    }

    /// Toggles inline editing directly inside the file pane.
    pub fn toggle_editor_file_edit(&mut self, tab_id: &str, file_id: &str) {
        let Some(tab) = self.ws_tabs.tabs.iter_mut().find(|t| t.id == tab_id) else {
            return;
        };
        let Some(file) = tab.editor_files.iter_mut().find(|f| f.id == file_id) else {
            return;
        };
        if !file.is_editable_file() {
            return;
        }
        if !file.editing
            && let WorkspaceViewer::File(ref p) = file.viewer
        {
            let has_unsaved = file.dirty
                || (!file.edit_buf.text.is_empty() && file.edit_buf.text != p.content);
            if !has_unsaved {
                file.edit_buf = TextEdit::new(p.content.clone());
            }
        } else if file.editing
            && let WorkspaceViewer::File(ref p) = file.viewer
        {
            file.dirty = file.edit_buf.text != p.content;
        }
        file.editing = !file.editing;
    }

    /// Mutable access to the active editor file's inline text buffer (used by `glass_textarea`).
    pub fn active_editor_file_buf_mut(&mut self) -> &mut TextEdit {
        let tab_idx = self
            .ws_tabs
            .tabs
            .iter()
            .position(|t| t.id == self.ws_tabs.active_tab_id)
            .or_else(|| (!self.ws_tabs.tabs.is_empty()).then_some(0));
        if let Some(ti) = tab_idx {
            let tab = &self.ws_tabs.tabs[ti];
            let file_idx = tab
                .active_file_id
                .as_deref()
                .and_then(|fid| tab.editor_files.iter().position(|f| f.id == fid))
                .or_else(|| (!tab.editor_files.is_empty()).then_some(0));
            if let Some(fi) = file_idx {
                let file = &mut self.ws_tabs.tabs[ti].editor_files[fi];
                if let WorkspaceViewer::File(ref p) = file.viewer {
                    file.dirty = file.edit_buf.text != p.content;
                }
                return &mut file.edit_buf;
            }
        }
        &mut self.search_query
    }

    /// Saves the inline-edited file straight to disk and refreshes Git status.
    pub fn save_editor_file(&mut self, tab_id: &str, file_id: &str) {
        let (full_path, new_text, rel_name) = {
            let Some(tab) = self.ws_tabs.tabs.iter().find(|t| t.id == tab_id) else {
                return;
            };
            let Some(file) = tab.editor_files.iter().find(|f| f.id == file_id) else {
                return;
            };
            let WorkspaceViewer::File(ref p) = file.viewer else {
                return;
            };
            if p.is_binary {
                return;
            }
            if p.truncated {
                let name = file.title.clone();
                self.push_notice(
                    NoticeKind::Warning,
                    format!("Cannot save truncated file {name}"),
                    Some("Files larger than 4 MB open read-only to prevent data loss.".into()),
                    Some("editor"),
                );
                return;
            }
            (p.full_path.clone(), file.edit_buf.text.clone(), file.title.clone())
        };

        match std::fs::write(&full_path, &new_text) {
            Ok(()) => {
                if let Some(tab) = self.ws_tabs.tabs.iter_mut().find(|t| t.id == tab_id)
                    && let Some(file) = tab.editor_files.iter_mut().find(|f| f.id == file_id)
                {
                    if let WorkspaceViewer::File(ref mut p) = file.viewer {
                        p.content = new_text.clone();
                        p.line_count = new_text.lines().count();
                        p.truncated = false;
                    }
                    file.disk_mtime = std::fs::metadata(&full_path)
                        .and_then(|m| m.modified())
                        .ok();
                    file.dirty = false;
                }
                self.refresh_workspace_sidebar();
                self.push_notice(
                    NoticeKind::Success,
                    format!("Saved {rel_name}"),
                    None,
                    Some("editor"),
                );
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    format!("Could not save {rel_name}"),
                    Some(err.to_string()),
                    Some("editor"),
                );
            }
        }
    }

    /// Saves the currently active editor file (wired to `Ctrl+S`).
    pub fn save_active_editor_file(&mut self) -> bool {
        let target = self.active_workspace_tab().and_then(|tab| {
            tab.active_editor_file()
                .filter(|f| f.is_editable_file() && (f.editing || f.dirty))
                .map(|f| (tab.id.clone(), f.id.clone()))
        });
        if let Some((tid, fid)) = target {
            self.save_editor_file(&tid, &fid);
            true
        } else {
            false
        }
    }

    pub fn toggle_editor_find(&mut self, tab_id: &str, file_id: &str) {
        if let Some(tab) = self.ws_tabs.tabs.iter_mut().find(|t| t.id == tab_id)
            && let Some(file) = tab.editor_files.iter_mut().find(|f| f.id == file_id)
        {
            file.find_open = !file.find_open;
        }
    }

    pub fn editor_show_all_lines(&mut self, tab_id: &str, file_id: &str) {
        if let Some(tab) = self.ws_tabs.tabs.iter_mut().find(|t| t.id == tab_id)
            && let Some(file) = tab.editor_files.iter_mut().find(|f| f.id == file_id)
        {
            file.show_all_lines = true;
        }
    }

    pub fn active_editor_find_buf_mut(&mut self) -> &mut TextEdit {
        let tab_idx = self
            .ws_tabs
            .tabs
            .iter()
            .position(|t| t.id == self.ws_tabs.active_tab_id)
            .or_else(|| (!self.ws_tabs.tabs.is_empty()).then_some(0));
        if let Some(ti) = tab_idx {
            let tab = &self.ws_tabs.tabs[ti];
            let file_idx = tab
                .active_file_id
                .as_deref()
                .and_then(|fid| tab.editor_files.iter().position(|f| f.id == fid))
                .or_else(|| (!tab.editor_files.is_empty()).then_some(0));
            if let Some(fi) = file_idx {
                return &mut self.ws_tabs.tabs[ti].editor_files[fi].find_buf;
            }
        }
        &mut self.search_query
    }

    pub fn active_editor_replace_buf_mut(&mut self) -> &mut TextEdit {
        let tab_idx = self
            .ws_tabs
            .tabs
            .iter()
            .position(|t| t.id == self.ws_tabs.active_tab_id)
            .or_else(|| (!self.ws_tabs.tabs.is_empty()).then_some(0));
        if let Some(ti) = tab_idx {
            let tab = &self.ws_tabs.tabs[ti];
            let file_idx = tab
                .active_file_id
                .as_deref()
                .and_then(|fid| tab.editor_files.iter().position(|f| f.id == fid))
                .or_else(|| (!tab.editor_files.is_empty()).then_some(0));
            if let Some(fi) = file_idx {
                return &mut self.ws_tabs.tabs[ti].editor_files[fi].replace_buf;
            }
        }
        &mut self.search_query
    }

    /// Replaces all occurrences of `find_buf` with `replace_buf` inside the open editor file.
    pub fn editor_replace_all(&mut self, tab_id: &str, file_id: &str) {
        let Some(tab) = self.ws_tabs.tabs.iter_mut().find(|t| t.id == tab_id) else {
            return;
        };
        let Some(file) = tab.editor_files.iter_mut().find(|f| f.id == file_id) else {
            return;
        };
        if !file.is_editable_file() {
            return;
        }
        let needle = file.find_buf.text.clone();
        if needle.is_empty() {
            return;
        }
        let repl = file.replace_buf.text.clone();
        let src = if file.editing || file.dirty {
            file.edit_buf.text.clone()
        } else if let WorkspaceViewer::File(ref p) = file.viewer {
            p.content.clone()
        } else {
            return;
        };
        let count = src.matches(&needle).count();
        if count == 0 {
            self.push_notice(
                NoticeKind::Info,
                "No matches found",
                Some(format!("`{needle}` did not match in this file.")),
                Some("editor"),
            );
            return;
        }
        let next = src.replace(&needle, &repl);
        file.edit_buf = TextEdit::new(next);
        file.editing = true;
        file.dirty = true;
        self.push_notice(
            NoticeKind::Success,
            format!("Replaced {count} match(es)"),
            Some("Press Ctrl+S or Save to write changes to disk.".into()),
            Some("editor"),
        );
    }

    /// Opens a file in the workspace split editor and highlights `line` (1-indexed) for jump-to-line.
    pub fn open_file_at_line(&mut self, cwd: &str, rel_path: &str, line: usize) {
        match watchman_engine::read_file_text(cwd, rel_path, 4 * 1024 * 1024) {
            Ok(preview) => {
                self.open_file_in_workspace_split(WorkspaceViewer::File(preview));
                if let Some(tab) = self.active_workspace_tab_mut()
                    && let Some(af) = tab.active_editor_file_mut()
                {
                    af.highlight_line = (line > 0).then_some(line);
                    if line > 3500 {
                        af.show_all_lines = true;
                    }
                }
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    format!("Could not open {rel_path}"),
                    Some(err),
                    Some("editor"),
                );
            }
        }
    }

    /// Watches open clean editor tabs for external disk modifications (`GAP-P1-08`) and reloads
    /// them seamlessly in place without ever clobbering dirty user edits.
    pub fn poll_editor_files_disk_changes(&mut self, now: f64) -> bool {
        if now - self.ws_tabs.last_editor_watch_secs < 2.0 {
            return false;
        }
        self.ws_tabs.last_editor_watch_secs = now;
        let mut changed = false;
        for tab in &mut self.ws_tabs.tabs {
            for file in &mut tab.editor_files {
                if file.is_diff {
                    continue;
                }
                let WorkspaceViewer::File(ref mut preview) = file.viewer else {
                    continue;
                };
                if preview.is_binary || preview.full_path.is_empty() {
                    continue;
                }
                // Check BOTH `file.dirty` AND live `edit_buf` divergence so a first keystroke or
                // paste whose `dirty` flag wasn't updated before `glass_textarea` mutated `edit_buf`
                // can NEVER be overwritten by a background reload.
                if file.dirty || file.edit_buf.text != preview.content {
                    file.dirty = true;
                    continue;
                }
                let Ok(meta) = std::fs::metadata(&preview.full_path) else {
                    continue;
                };
                let Ok(mtime) = meta.modified() else {
                    continue;
                };
                if file.disk_mtime == Some(mtime) {
                    continue;
                }
                let Ok(raw) = std::fs::read(&preview.full_path) else {
                    continue;
                };
                let max_bytes = 4 * 1024 * 1024;
                let truncated = raw.len() > max_bytes;
                let slice = if truncated { &raw[..max_bytes] } else { &raw[..] };
                if slice.contains(&0) {
                    file.disk_mtime = Some(mtime);
                    continue;
                }
                let next_text = String::from_utf8_lossy(slice).into_owned();
                if next_text != preview.content {
                    preview.content = next_text.clone();
                    preview.line_count = next_text.lines().count();
                    preview.truncated = truncated;
                    file.edit_buf = TextEdit::new(next_text);
                    changed = true;
                }
                file.disk_mtime = Some(mtime);
            }
        }
        changed
    }
}

#[cfg(test)]
mod editor_auto_reload_tests {
    use super::*;

    #[test]
    fn reloads_clean_editor_tab_on_disk_change_and_preserves_dirty_edits() {
        let dir = std::env::temp_dir().join(format!("wm-ed-watch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file_path = dir.join("demo.rs");
        std::fs::write(&file_path, "fn v1() {}\n").unwrap();

        let mut s = WatchmanState::default();
        s.open_file_at_line(dir.to_str().unwrap(), "demo.rs", 1);
        // Simulate an older recorded mtime so any external disk write triggers reload even on
        // coarse filesystem mtime granularity.
        {
            let tab = s.active_workspace_tab_mut().unwrap();
            tab.editor_files[0].disk_mtime = Some(std::time::UNIX_EPOCH);
        }
        std::fs::write(&file_path, "fn v2() {}\n").unwrap();
        assert!(s.poll_editor_files_disk_changes(10.0));
        let content = match &s.active_workspace_tab().unwrap().editor_files[0].viewer {
            WorkspaceViewer::File(p) => p.content.clone(),
            _ => panic!("expected file viewer"),
        };
        assert_eq!(content, "fn v2() {}\n");

        // Dirty edits must NEVER be overwritten by disk reload
        {
            let tab = s.active_workspace_tab_mut().unwrap();
            tab.editor_files[0].dirty = true;
            tab.editor_files[0].edit_buf = TextEdit::new("fn unsaved() {}\n");
            tab.editor_files[0].disk_mtime = Some(std::time::UNIX_EPOCH);
        }
        std::fs::write(&file_path, "fn v3() {}\n").unwrap();
        assert!(!s.poll_editor_files_disk_changes(20.0));
        assert_eq!(
            s.active_workspace_tab().unwrap().editor_files[0]
                .edit_buf
                .text,
            "fn unsaved() {}\n"
        );
        // Unflagged first-keystroke edit (`dirty == false`, `edit_buf != content`) must also
        // never be overwritten!
        {
            let tab = s.active_workspace_tab_mut().unwrap();
            tab.editor_files[0].dirty = false;
            tab.editor_files[0].edit_buf = TextEdit::new("fn first_keystroke() {}\n");
            tab.editor_files[0].disk_mtime = Some(std::time::UNIX_EPOCH);
        }
        std::fs::write(&file_path, "fn v4() {}\n").unwrap();
        assert!(!s.poll_editor_files_disk_changes(30.0));
        assert!(s.active_workspace_tab().unwrap().editor_files[0].dirty);
        assert_eq!(
            s.active_workspace_tab().unwrap().editor_files[0]
                .edit_buf
                .text,
            "fn first_keystroke() {}\n"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
#[path = "workspace_tabs_tests.rs"]
mod empty_window_and_hard_stop_tests;

/// Exact 1:1 port of `roadmapSummary(parseView(val))` from `roadmapFlow.ts`.
pub fn parse_roadmap_progress_summary(val: &serde_json::Value) -> Option<RoadmapProgressSummary> {
    let registered = val.get("registered").and_then(|v| v.as_bool()).unwrap_or(false);
    let setup_done = val.get("setup_done").and_then(|v| v.as_bool()).unwrap_or(false);
    let milestones = val.get("milestones").and_then(|v| v.as_array())?;
    if !registered || !setup_done || milestones.is_empty() {
        return None;
    }
    let finished = val.get("finished").and_then(|v| v.as_bool()).unwrap_or(false);
    let stopped = val.get("stopped").and_then(|v| v.as_bool()).unwrap_or(false);
    let next_id = val.get("next").and_then(|v| v.as_str()).unwrap_or("");
    let total = milestones.len();
    let mut done = 0usize;
    let mut parts_done = 0usize;
    let mut parts_total = 0usize;
    let mut weighted_units = 0.0f32;
    let mut next_label: Option<String> = None;
    let mut detail_lines = Vec::with_capacity(total);

    for m in milestones {
        let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let title = m.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let status = m.get("status").and_then(|v| v.as_str()).unwrap_or("pending");
        let is_m_done = matches!(status, "done" | "committed");
        if is_m_done {
            done += 1;
        }
        let mut m_parts_done = 0usize;
        let mut m_parts_total = 0usize;
        if let Some(parts) = m.get("parts").and_then(|v| v.as_array()) {
            for p in parts {
                m_parts_total += 1;
                parts_total += 1;
                let pst = p.get("status").and_then(|v| v.as_str()).unwrap_or("todo");
                if pst.eq_ignore_ascii_case("done") {
                    m_parts_done += 1;
                    parts_done += 1;
                }
            }
        }
        weighted_units += if is_m_done {
            1.0
        } else if m_parts_total > 0 {
            (m_parts_done as f32 / m_parts_total as f32) * 0.9
        } else {
            0.0
        };
        if !next_id.is_empty() && id == next_id {
            next_label = Some(format!("{id} {title}").trim().to_string());
        }
        let mark = match status {
            "in progress" => "in progress",
            "done" => "done",
            "committed" => "committed",
            _ => "to do",
        };
        detail_lines.push(format!("{id} {title}: {mark}"));
    }

    let is_finished = finished || (total > 0 && done >= total);
    let progress_permille = if is_finished {
        1000
    } else if total > 0 {
        ((weighted_units / total as f32).clamp(0.0, 0.99) * 1000.0).round() as u16
    } else {
        0
    };
    let line = if is_finished {
        format!("Roadmap done: {total} of {total} milestones")
    } else if stopped {
        format!("Roadmap held, you stopped it: {done} of {total} done. Send a message to go on.")
    } else if let Some(next) = next_label {
        format!("Roadmap: {done} of {total} done, next {next}")
    } else {
        format!("Roadmap: {done} of {total} done")
    };

    Some(RoadmapProgressSummary {
        done,
        total,
        parts_done,
        parts_total,
        progress_permille,
        finished: is_finished,
        line,
        detail: detail_lines.join("\n"),
        held: stopped && !is_finished,
    })
}

/// Blends live orchestration worker task completion (`orch_done / orch_total`) into the active
/// `in progress` roadmap milestone so the composer water-tube progress bar and badge update
/// in real time as each worker completes instead of staying stuck at `0/4` until final commit.
/// Topic: roadmap live sync
pub fn enrich_roadmap_summary_with_orch(
    base: &RoadmapProgressSummary,
    orch_done: usize,
    orch_accepted: usize,
    orch_total: usize,
) -> RoadmapProgressSummary {
    if base.finished || base.total == 0 || base.done >= base.total || orch_total == 0 {
        return base.clone();
    }
    let mut out = base.clone();
    let clamped_done = orch_done.min(orch_total);
    let clamped_acc = orch_accepted.min(orch_total);
    let active_slice = (clamped_done as f32 / orch_total as f32) * 0.90;
    let blended_units = (base.done as f32) + active_slice;
    let blended_permille = ((blended_units / base.total as f32).clamp(0.0, 0.99) * 1000.0).round() as u16;
    if blended_permille > out.progress_permille {
        out.progress_permille = blended_permille;
    }
    if out.parts_total == 0 {
        out.parts_done = clamped_done;
        out.parts_total = orch_total;
    }
    if clamped_done > 0 {
        let task_note = if clamped_acc > 0 && clamped_acc < clamped_done {
            format!("Live orchestration: {clamped_done}/{orch_total} tasks done ({clamped_acc} accepted)")
        } else {
            format!("Live orchestration: {clamped_done}/{orch_total} tasks done")
        };
        if out.detail.is_empty() {
            out.detail = task_note;
        } else {
            out.detail = format!("{}\n{task_note}", out.detail);
        }
    }
    out
}
