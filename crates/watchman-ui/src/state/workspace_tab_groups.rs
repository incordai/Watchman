//! Top-Bar Workspace Tab Groups & Multi-Window Workspace Spawn (`GAP-P2-03` Wave 12).
//!
//! 1:1 native Rust port of:
//! - `D:\Projects\watchman\src\features\workspace\model\tabGroups.ts`
//! - `D:\Projects\watchman\src\features\workspace\ui\TabGroupMenu.tsx`
//! - `D:\Projects\watchman\src-tauri\src\app\window.rs` (`open_new_window`)

#![forbid(unsafe_code)]

use rune::{SharedWindowSpec, TextEdit, WindowOptions};

use super::WatchmanState;

/// Window key prefix for secondary OS Workspace windows spawned via `open_new_workspace_window`.
/// Primary main windows use Rune's default `"main"` key and must NEVER match this prefix.
pub const EXTRA_WORKSPACE_WINDOW_PREFIX: &str = "watchman-window-";

/// Exact 9 Chrome-like tab group colors converted from `tabGroups.ts::TAB_GROUP_COLORS`
/// (`hsl(210 8% 58%)`, `hsl(211 92% 62%)`, `hsl(12 80% 58%)`, `hsl(45 90% 55%)`,
/// `hsl(142 55% 50%)`, `hsl(330 70% 62%)`, `hsl(280 55% 62%)`, `hsl(175 55% 48%)`,
/// `hsl(25 85% 58%)`).
pub const TAB_GROUP_PALETTE: [[u8; 3]; 9] = [
    [139, 148, 156], // 0: Slate
    [69, 157, 247],  // 1: Blue
    [233, 98, 63],   // 2: Coral
    [244, 198, 37],  // 3: Amber
    [57, 198, 109],  // 4: Green
    [226, 90, 158],  // 5: Pink
    [177, 105, 211], // 6: Purple
    [55, 190, 179],  // 7: Teal
    [239, 134, 57],  // 8: Orange
];

/// Returns the RGB triplet for a tab group palette index.
pub fn tab_group_rgb(color_idx: usize) -> [u8; 3] {
    TAB_GROUP_PALETTE[color_idx % TAB_GROUP_PALETTE.len()]
}

/// Deterministic palette index in `1..TAB_GROUP_PALETTE.len()` matching `tabGroupColor(project)`.
pub fn tab_group_default_color_idx(seed: &str) -> usize {
    let mut hash: u32 = 0;
    for ch in seed.encode_utf16() {
        hash = hash.wrapping_mul(31).wrapping_add(u32::from(ch));
    }
    let vibrant = (TAB_GROUP_PALETTE.len() - 1) as u32;
    ((hash % vibrant) as usize) + 1
}

/// One Top-Bar Workspace Tab Group (`tabGroups.ts` + `TabGroupMenu.tsx`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceTabGroup {
    pub id: String,
    pub label: String,
    pub color_idx: usize,
    pub collapsed: bool,
}

/// Anchored right-click context menu for one Top-Bar Tab Group (`TabGroupMenu.tsx`).
#[derive(Clone, Debug)]
pub struct WorkspaceTabGroupMenu {
    pub group_id: String,
    pub x: f32,
    pub y: f32,
}

impl WatchmanState {
    /// Looks up a tab group by id.
    pub fn find_tab_group(&self, group_id: &str) -> Option<&WorkspaceTabGroup> {
        self.ws_tabs.groups.iter().find(|g| g.id == group_id)
    }

    /// Removes any tab group that no longer has any member tabs and clears stale group menus.
    pub fn prune_empty_tab_groups(&mut self) {
        self.ws_tabs.groups.retain(|g| {
            self.ws_tabs
                .tabs
                .iter()
                .any(|t| t.group_id.as_deref() == Some(g.id.as_str()))
        });
        if let Some(ref menu) = self.ws_tabs.group_menu
            && !self.ws_tabs.groups.iter().any(|g| g.id == menu.group_id)
        {
            self.ws_tabs.group_menu = None;
        }
    }

    /// Creates a new Top-Bar tab group containing `tab_id` (`addTabsToNewGroup` 1:1).
    pub fn add_tab_to_new_group(&mut self, tab_id: &str) -> Option<String> {
        self.ws_tabs.tab_context_menu = None;
        self.ws_tabs.group_menu = None;
        let idx = self.ws_tabs.tabs.iter().position(|t| t.id == tab_id)?;
        let default_label = {
            let p = self.ws_tabs.tabs[idx].project_name.trim();
            if !p.is_empty() && p != "~" {
                p.chars().take(40).collect::<String>()
            } else {
                "Group".to_string()
            }
        };
        let gid = format!("tgrp-{}", self.ws_tabs.next_group_seq);
        self.ws_tabs.next_group_seq += 1;
        let color_idx = tab_group_default_color_idx(if default_label == "Group" {
            &gid
        } else {
            &default_label
        });
        self.ws_tabs.groups.push(WorkspaceTabGroup {
            id: gid.clone(),
            label: default_label,
            color_idx,
            collapsed: false,
        });
        self.ws_tabs.tabs[idx].group_id = Some(gid.clone());
        self.prune_empty_tab_groups();
        Some(gid)
    }

    /// Assigns `tab_id` to an existing group (placing it contiguously at the end of that group's
    /// run, exact `addTabToGroup`), or removes it from its current group when `group_id` is `None`.
    pub fn assign_tab_to_group(&mut self, tab_id: &str, group_id: Option<&str>) {
        self.ws_tabs.tab_context_menu = None;
        let Some(pos) = self.ws_tabs.tabs.iter().position(|t| t.id == tab_id) else {
            return;
        };
        match group_id {
            Some(gid) => {
                if !self.ws_tabs.groups.iter().any(|g| g.id == gid) {
                    return;
                }
                let mut tab = self.ws_tabs.tabs.remove(pos);
                tab.group_id = Some(gid.to_string());
                let insert_at = self
                    .ws_tabs
                    .tabs
                    .iter()
                    .rposition(|t| t.group_id.as_deref() == Some(gid))
                    .map(|last| last + 1)
                    .unwrap_or(self.ws_tabs.tabs.len());
                self.ws_tabs.tabs.insert(insert_at, tab);
                if let Some(g) = self.ws_tabs.groups.iter_mut().find(|g| g.id == gid) {
                    g.collapsed = false;
                }
            }
            None => {
                self.ws_tabs.tabs[pos].group_id = None;
            }
        }
        self.prune_empty_tab_groups();
    }

    /// Toggles collapsed state for a Top-Bar tab group (`loadCollapsedTabGroups` behavior).
    pub fn toggle_tab_group_collapsed(&mut self, group_id: &str) {
        self.ws_tabs.tab_context_menu = None;
        self.ws_tabs.group_menu = None;
        if let Some(g) = self.ws_tabs.groups.iter_mut().find(|g| g.id == group_id) {
            g.collapsed = !g.collapsed;
        }
    }

    /// Opens the anchored `TabGroupMenu` popover for `group_id`.
    pub fn open_tab_group_menu(&mut self, group_id: &str, x: f32, y: f32) {
        let Some(label) = self
            .ws_tabs
            .groups
            .iter()
            .find(|g| g.id == group_id)
            .map(|g| g.label.clone())
        else {
            return;
        };
        self.ws_tabs.tab_context_menu = None;
        self.term.context_menu = None;
        self.ws_tabs.group_rename_input = TextEdit::new(label);
        self.ws_tabs.group_menu = Some(WorkspaceTabGroupMenu {
            group_id: group_id.to_string(),
            x,
            y,
        });
    }

    /// Renames `group_id` (UTF-8-safe max 40 chars; falls back to `"Group"` when blank).
    pub fn rename_tab_group(&mut self, group_id: &str, label: &str) {
        let clean: String = label.trim().chars().take(40).collect();
        if let Some(g) = self.ws_tabs.groups.iter_mut().find(|g| g.id == group_id) {
            g.label = if clean.is_empty() {
                "Group".to_string()
            } else {
                clean
            };
        }
    }

    /// Commits the current `group_rename_input` text to the open `group_menu`'s group.
    pub fn commit_tab_group_rename(&mut self) {
        if let Some(gid) = self.ws_tabs.group_menu.as_ref().map(|m| m.group_id.clone()) {
            let next = self.ws_tabs.group_rename_input.text.clone();
            self.rename_tab_group(&gid, &next);
        }
    }

    /// Updates a tab group's palette color index (`0..TAB_GROUP_PALETTE.len()`).
    pub fn set_tab_group_color(&mut self, group_id: &str, color_idx: usize) {
        if let Some(g) = self.ws_tabs.groups.iter_mut().find(|g| g.id == group_id) {
            g.color_idx = color_idx % TAB_GROUP_PALETTE.len();
        }
    }

    /// Creates/focuses a fresh session tab directly inside `group_id` (`TabGroupMenu` `new-tab`).
    /// Never steals an existing empty session tab from another tab group.
    pub fn new_tab_in_group(&mut self, group_id: &str) {
        self.ws_tabs.group_menu = None;
        if !self.ws_tabs.groups.iter().any(|g| g.id == group_id) {
            return;
        }
        if let Some(g) = self.ws_tabs.groups.iter_mut().find(|g| g.id == group_id) {
            g.collapsed = false;
        }
        // Reuse an empty 0-turn session tab ONLY if it is already inside `group_id`.
        if let Some(existing_tid) = self.ws_tabs.tabs.iter().find_map(|t| {
            if t.group_id.as_deref() != Some(group_id)
                || !t.editor_files.is_empty()
                || t.terminal_id.is_some()
                || t.browser_tab_id.is_some()
            {
                return None;
            }
            let sid = t.session_id.as_deref()?;
            let empty = self
                .sessions
                .iter()
                .find(|s| s.id == sid)
                .is_some_and(|s| s.turns.is_empty() && !s.busy && !s.is_new_project);
            empty.then(|| t.id.clone())
        }) {
            self.select_workspace_tab(&existing_tid);
            return;
        }

        // Inherit project context from the group's existing members (or active project).
        let group_proj = self.ws_tabs.tabs.iter().find_map(|t| {
            (t.group_id.as_deref() == Some(group_id) && !t.project_path.trim().is_empty())
                .then(|| (t.project_path.clone(), t.project_name.clone()))
        });
        let (proj_path, proj_name, branch) = if let Some((pp, pn)) = group_proj {
            let br = self
                .engine
                .projects
                .iter()
                .find(|p| watchman_engine::same_project_ref(&p.path, &pp))
                .map(|p| p.branch.clone())
                .unwrap_or_default();
            (pp, pn, br)
        } else {
            let focused_cwd = self.active_workspace_cwd();
            self.current_project()
                .map(|p| {
                    let cwd = if !focused_cwd.trim().is_empty() {
                        focused_cwd.clone()
                    } else {
                        p.path.clone()
                    };
                    (cwd, self.project_display_name(p), p.branch.clone())
                })
                .unwrap_or_else(|| (focused_cwd, "Workspace".into(), String::new()))
        };

        let sess_id = format!("session-{}", self.next_id);
        self.next_id += 1;
        self.sessions.insert(
            0,
            super::SessionRecord {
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
                cache_warm: false,
                // Initialize prompt-cache prefix stability tracking for new tab-group sessions.
                prefix_stability: Default::default(),
                last_prefix_status: None,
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

        let tab_id = format!("wtab-{}", self.ws_tabs.next_tab_seq);
        self.ws_tabs.next_tab_seq += 1;
        let insert_at = self
            .ws_tabs
            .tabs
            .iter()
            .rposition(|t| t.group_id.as_deref() == Some(group_id))
            .map(|last| last + 1)
            .unwrap_or(self.ws_tabs.tabs.len());
        self.ws_tabs.tabs.insert(
            insert_at,
            super::WorkspaceTabEntry {
                id: tab_id.clone(),
                project_path: proj_path,
                project_name: proj_name,
                session_id: Some(sess_id),
                terminal_id: None,
                browser_tab_id: None,
                group_id: Some(group_id.to_string()),
                editor_files: Vec::new(),
                active_file_id: None,
                split_ratio: 0.5,
            },
        );
        self.ws_tabs.active_tab_id = tab_id;
        self.navigate(super::Page::Workspace);
        self.sync_voice_surface();
    }

    /// Removes group membership from every tab in `group_id` while keeping all tabs open
    /// (`ungroupTabs` 1:1).
    pub fn ungroup_tab_group(&mut self, group_id: &str) {
        self.ws_tabs.group_menu = None;
        for tab in &mut self.ws_tabs.tabs {
            if tab.group_id.as_deref() == Some(group_id) {
                tab.group_id = None;
            }
        }
        self.ws_tabs.groups.retain(|g| g.id != group_id);
    }

    /// Closes every tab belonging to `group_id` and removes the group (`close-group` / `delete-group`).
    pub fn close_tab_group(&mut self, group_id: &str) {
        self.ws_tabs.group_menu = None;
        let member_ids: Vec<String> = self
            .ws_tabs
            .tabs
            .iter()
            .filter(|t| t.group_id.as_deref() == Some(group_id))
            .map(|t| t.id.clone())
            .collect();
        if member_ids.is_empty() {
            self.ws_tabs.groups.retain(|g| g.id != group_id);
            return;
        }
        if member_ids.len() >= self.ws_tabs.tabs.len() {
            self.close_all_workspace_tabs();
            for tab in &mut self.ws_tabs.tabs {
                tab.group_id = None;
            }
        } else {
            for tid in member_ids {
                self.close_workspace_tab(&tid);
            }
        }
        self.prune_empty_tab_groups();
    }

    /// Spawns a secondary native Rune Workspace OS window (`window.rs::open_new_window` 1:1).
    /// Returns `true` when an OS window handle was opened, `false` in headless environments.
    pub fn open_new_workspace_window(&mut self, focus_tab_id: Option<&str>) -> bool {
        self.ws_tabs.tab_context_menu = None;
        self.ws_tabs.group_menu = None;
        self.ws_tabs
            .extra_windows
            .retain(|(_, handle)| !handle.is_closed());
        if let Some(tid) = focus_tab_id {
            self.select_workspace_tab(tid);
        } else {
            self.navigate(super::Page::Workspace);
        }
        let Some(app) = self.app_handle.clone() else {
            return false;
        };
        let win_key = format!(
            "{EXTRA_WORKSPACE_WINDOW_PREFIX}{}",
            self.ws_tabs.next_window_seq
        );
        self.ws_tabs.next_window_seq += 1;

        let opts = WindowOptions::default()
            .transparent(true)
            .borderless(true)
            .resizable(true)
            .min_size((900.0, 620.0));

        let spec = SharedWindowSpec::new(
            win_key.clone(),
            "Watchman",
            (1280.0, 820.0),
            crate::shell::view,
        )
        .options(opts)
        .window_backdrop(self.backdrop)
        .color_scheme(self.appearance)
        .on_key(crate::on_key)
        .on_close(prune_closed_extra_windows);

        let handle = app.open_shared_window(spec);
        self.ws_tabs.extra_windows.push((win_key, handle));
        true
    }

    /// Current OS window width in logical pixels (defaults to 1280px before first layout pass).
    pub fn window_width(&self) -> f32 {
        self.composer_voice
            .window_size
            .map(|[w, _]| w)
            .filter(|&w| w > 100.0)
            .unwrap_or(1280.0)
    }

    /// Available width of the active Session composer pane (accounts for rail, workspace sidebar,
    /// AND live side-by-side File/Terminal split ratio so narrow/split panes collapse to icons
    /// immediately on frame 0 without right-edge clipping).
    pub fn session_composer_width(&self) -> f32 {
        let win_w = self.window_width();
        let rail_w = if self.rail_open {
            watchman_theme::dim::PROJECT_RAIL_W
        } else {
            0.0
        };
        let side_w = watchman_theme::dim::WORKSPACE_SIDEBAR_W;
        let stage_w = (win_w - rail_w - side_w).max(240.0);
        let pane_w = match self.active_workspace_tab() {
            Some(tab) if tab.has_split() || tab.has_terminal_split() => {
                (stage_w * tab.split_ratio.clamp(0.25, 0.75) - 5.0).max(220.0)
            }
            _ => stage_w,
        };
        if let Some([_, _, w, _]) = self.composer_voice.session_composer_rect
            && w > 120.0
        {
            pane_w.min(w + 24.0)
        } else {
            pane_w
        }
    }

    /// Available width of the main content stage for any 2-pane page (Chat, Agents, Design,
    /// Company, Automations) with optional left rail + page sidebar width.
    pub fn page_main_width(&self, sidebar_w: f32) -> f32 {
        let win_w = self.window_width();
        let rail_w = if self.rail_open {
            watchman_theme::dim::PROJECT_RAIL_W
        } else {
            0.0
        };
        (win_w - rail_w - sidebar_w).max(240.0)
    }

    /// True when the active workspace tab/session is an unbound blank `"New project"` session
    /// (not yet tied to any folder on disk).
    pub fn is_in_blank_new_project(&self) -> bool {
        if let Some(tab) = self.active_workspace_tab() {
            return self.is_blank_new_project_tab(tab);
        }
        self.current_session()
            .is_some_and(|s| s.is_new_project && s.project_path.trim().is_empty())
    }

    /// True when `tab` belongs to a blank `"New project"` window (no project folder bound yet).
    pub fn is_blank_new_project_tab(&self, tab: &super::WorkspaceTabEntry) -> bool {
        if !tab.project_path.trim().is_empty() {
            return false;
        }
        if let Some(ref sid) = tab.session_id {
            return self
                .sessions
                .iter()
                .find(|s| &s.id == sid)
                .is_some_and(|s| s.is_new_project && s.project_path.trim().is_empty());
        }
        tab.project_name.eq_ignore_ascii_case("New project")
    }

    /// Strict per-project Top-Bar tab isolation:
    /// - When inside a blank `"New project"` workspace, show ONLY blank New Project tabs (never
    ///   `Watchman-RUST` or another project's tabs).
    /// - When inside a saved project, show ONLY tabs belonging to that project (or its linked
    ///   worktrees) — never another project's tabs or a blank `"New project"` tab.
    pub fn tab_belongs_to_active_workspace(&self, tab: &super::WorkspaceTabEntry) -> bool {
        let active_blank = self.is_in_blank_new_project();
        let tab_blank = self.is_blank_new_project_tab(tab);
        if active_blank {
            return tab_blank
                || (tab.project_path.trim().is_empty() && tab.session_id.is_none());
        }
        if tab_blank {
            return false;
        }
        let Some(proj_path) = self
            .current_project()
            .map(|p| p.path.trim())
            .filter(|p| !p.is_empty())
        else {
            return true;
        };
        let tpath = tab.project_path.trim();
        if tpath.is_empty() {
            return tab.id == self.ws_tabs.active_tab_id;
        }
        if watchman_engine::same_project_ref(tpath, proj_path) {
            return true;
        }
        let wt_belongs = (!self.ws.loaded_cwd.trim().is_empty()
            && watchman_engine::same_project_ref(&self.ws.loaded_cwd, proj_path))
            || self
                .ws
                .worktrees
                .iter()
                .any(|w| w.is_main && watchman_engine::same_project_ref(&w.path, proj_path));
        wt_belongs
            && self
                .ws
                .worktrees
                .iter()
                .any(|w| watchman_engine::same_project_ref(tpath, &w.path))
    }

    /// Focuses the first tab of `group_id` and spawns a secondary native OS Workspace window
    /// (`TabGroupMenu.tsx` `new-window`).
    pub fn move_tab_group_to_new_window(&mut self, group_id: &str) -> bool {
        if let Some(g) = self.ws_tabs.groups.iter_mut().find(|g| g.id == group_id) {
            g.collapsed = false;
        }
        let first_tab_id = self
            .ws_tabs
            .tabs
            .iter()
            .find(|t| t.group_id.as_deref() == Some(group_id))
            .map(|t| t.id.clone());
        self.open_new_workspace_window(first_tab_id.as_deref())
    }

    /// Closes a single secondary OS Workspace window without quitting the primary app.
    pub fn close_extra_workspace_window(&mut self, win_key: &str) {
        if let Some(pos) = self
            .ws_tabs
            .extra_windows
            .iter()
            .position(|(k, _)| k == win_key)
        {
            let (_, handle) = self.ws_tabs.extra_windows.remove(pos);
            handle.close();
        }
    }
}

fn prune_closed_extra_windows(st: &mut WatchmanState, _tx: &mut rune::Tx) {
    st.ws_tabs
        .extra_windows
        .retain(|(_, handle)| !handle.is_closed());
}

#[cfg(test)]
mod tab_group_tests {
    use super::*;
    use crate::state::WorkspaceTabEntry;

    fn make_tab(id: &str, project_name: &str, session_id: &str) -> WorkspaceTabEntry {
        WorkspaceTabEntry {
            id: id.into(),
            project_path: String::new(),
            project_name: project_name.into(),
            session_id: Some(session_id.into()),
            terminal_id: None,
            browser_tab_id: None,
            group_id: None,
            editor_files: Vec::new(),
            active_file_id: None,
            split_ratio: 0.5,
        }
    }

    #[test]
    fn tab_group_lifecycle_create_assign_collapse_rename_recolor_ungroup_close() {
        let mut s = WatchmanState::default();
        s.ws_tabs.tabs = vec![
            make_tab("t1", "Alpha", "s1"),
            make_tab("t2", "Alpha", "s2"),
            make_tab("t3", "Beta", "s3"),
        ];
        s.ws_tabs.active_tab_id = "t1".into();

        // Create group from t1
        let gid = s.add_tab_to_new_group("t1").expect("group created");
        assert_eq!(s.ws_tabs.groups.len(), 1);
        assert_eq!(s.ws_tabs.groups[0].label, "Alpha");
        assert_eq!(s.ws_tabs.tabs[0].group_id.as_deref(), Some(gid.as_str()));

        // Assign t3 into group -> moves contiguously after t1
        s.assign_tab_to_group("t3", Some(&gid));
        let ids: Vec<&str> = s.ws_tabs.tabs.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["t1", "t3", "t2"]);
        assert_eq!(s.ws_tabs.tabs[1].group_id.as_deref(), Some(gid.as_str()));

        // Toggle collapse
        s.toggle_tab_group_collapsed(&gid);
        assert!(s.find_tab_group(&gid).unwrap().collapsed);
        s.toggle_tab_group_collapsed(&gid);
        assert!(!s.find_tab_group(&gid).unwrap().collapsed);

        // Open menu, rename (including UTF-8 safety & blank fallback), recolor
        s.open_tab_group_menu(&gid, 120.0, 42.0);
        assert_eq!(s.ws_tabs.group_rename_input.text, "Alpha");
        s.ws_tabs.group_rename_input = TextEdit::new("  Core 🚀 Sprint  ");
        s.commit_tab_group_rename();
        assert_eq!(s.find_tab_group(&gid).unwrap().label, "Core 🚀 Sprint");
        s.rename_tab_group(&gid, "   ");
        assert_eq!(s.find_tab_group(&gid).unwrap().label, "Group");
        s.set_tab_group_color(&gid, 4);
        assert_eq!(s.find_tab_group(&gid).unwrap().color_idx, 4);
        assert_eq!(tab_group_rgb(4), TAB_GROUP_PALETTE[4]);

        // Ungroup keeps all tabs open and removes group
        s.ungroup_tab_group(&gid);
        assert!(s.ws_tabs.groups.is_empty());
        assert_eq!(s.ws_tabs.tabs.len(), 3);
        assert!(s.ws_tabs.tabs.iter().all(|t| t.group_id.is_none()));

        // Re-group t1 and t3, then close group -> leaves t2 open and prunes group
        let gid2 = s.add_tab_to_new_group("t1").unwrap();
        s.assign_tab_to_group("t3", Some(&gid2));
        s.close_tab_group(&gid2);
        assert!(s.ws_tabs.groups.is_empty());
        assert_eq!(s.ws_tabs.tabs.len(), 1);
        assert_eq!(s.ws_tabs.tabs[0].id, "t2");
    }

    #[test]
    fn orphan_group_pruned_on_tab_close_and_new_window_headless_safe() {
        let mut s = WatchmanState::default();
        s.ws_tabs.tabs = vec![make_tab("t1", "Alpha", "s1"), make_tab("t2", "Beta", "s2")];
        s.ws_tabs.active_tab_id = "t1".into();

        let gid = s.add_tab_to_new_group("t1").unwrap();
        s.open_tab_group_menu(&gid, 40.0, 40.0);
        assert!(s.ws_tabs.group_menu.is_some());

        // Closing the sole tab in the group prunes the group and clears the open menu
        s.close_workspace_tab("t1");
        assert!(s.ws_tabs.groups.is_empty());
        assert!(s.ws_tabs.group_menu.is_none());

        // Headless open_new_workspace_window returns false safely while focusing target tab
        assert!(!s.open_new_workspace_window(Some("t2")));
        assert_eq!(s.ws_tabs.active_tab_id, "t2");

        // open_new_workspace_window(None) navigates from Settings back to Workspace
        s.open_settings(crate::state::SettingsSection::General);
        assert!(s.settings_open);
        assert!(!s.open_new_workspace_window(None));
        assert!(!s.settings_open);
        assert_eq!(s.page, crate::state::Page::Workspace);
    }

    #[test]
    fn reorder_keeps_groups_contiguous_and_new_tab_in_group_never_steals_other_groups() {
        let mut s = WatchmanState::default();
        s.sessions.clear();
        s.ws_tabs.tabs = vec![
            make_tab("t1", "Alpha", "s1"),
            make_tab("t2", "Alpha", "s2"),
            make_tab("t3", "Alpha", "s3"),
            make_tab("t4", "Beta", "s4"),
        ];
        s.ws_tabs.active_tab_id = "t1".into();

        // Group t1, t2, t3 into g1
        let g1 = s.add_tab_to_new_group("t1").unwrap();
        s.assign_tab_to_group("t2", Some(&g1));
        s.assign_tab_to_group("t3", Some(&g1));
        // Drag ungrouped t4 onto middle tab t2 -> joins g1 so g1 remains contiguous!
        s.reorder_workspace_tab("t4", "t2");
        let order: Vec<(&str, Option<&str>)> = s
            .ws_tabs
            .tabs
            .iter()
            .map(|t| (t.id.as_str(), t.group_id.as_deref()))
            .collect();
        assert_eq!(
            order,
            vec![
                ("t1", Some(g1.as_str())),
                ("t4", Some(g1.as_str())),
                ("t2", Some(g1.as_str())),
                ("t3", Some(g1.as_str())),
            ]
        );

        // Create second group g2 with a blank session tab, verify new_tab_in_group(g1) never steals it
        s.assign_tab_to_group("t4", None);
        let g2 = s.add_tab_to_new_group("t4").unwrap();
        s.new_tab_in_group(&g1);
        assert_eq!(
            s.ws_tabs
                .tabs
                .iter()
                .find(|t| t.id == "t4")
                .unwrap()
                .group_id
                .as_deref(),
            Some(g2.as_str())
        );
        assert!(s.find_tab_group(&g2).is_some());

        // close_all_workspace_tabs clears group membership and prunes every group even on blank tab
        s.close_all_workspace_tabs();
        assert!(s.ws_tabs.groups.is_empty());
        assert!(s.ws_tabs.tabs.iter().all(|t| t.group_id.is_none()));
    }

    #[test]
    fn primary_main_window_key_still_minimizes_to_floating_minibar_while_secondary_window_does_not() {
        use rune::{Env, Runtime};

        // 1. Primary OS window reports `window_key() == Some("main")` in Rune desktop host.
        // Clicking `win-min` with `minimize_to_bar == true` MUST minimize to floating MiniBar!
        let s = WatchmanState {
            minimize_to_bar: true,
            ..WatchmanState::default()
        };
        let mut rt = Runtime::new(s, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.set_window_key(Some("main"));
        rt.frame(0.0);
        let (x, y) = rt.find("win-min").expect("main window minimize button");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(0.016);
        assert!(
            rt.state.phase7.minibar_open && rt.state.phase7.main_hidden_to_bar,
            "primary 'main' window Minimize must open floating MiniBar"
        );

        // 2. Secondary OS Workspace window (`watchman-window-1`) MUST NOT hijack MiniBar.
        let s2 = WatchmanState {
            minimize_to_bar: true,
            ..WatchmanState::default()
        };
        let mut rt2 = Runtime::new(s2, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt2.set_window_key(Some("watchman-window-1"));
        rt2.frame(0.0);
        let (x2, y2) = rt2.find("win-min").expect("secondary window minimize button");
        rt2.pointer_down(x2, y2);
        rt2.pointer_up(x2, y2);
        rt2.frame(0.016);
        assert!(
            !rt2.state.phase7.minibar_open && !rt2.state.phase7.main_hidden_to_bar,
            "secondary workspace window Minimize must only minimize itself, not open MiniBar"
        );
    }

    #[test]
    fn blank_new_project_isolated_from_existing_project_tabs() {
        let mut s = WatchmanState::default();
        s.engine.projects = vec![watchman_engine::ProjectItem {
            id: "watchman-rust".into(),
            name: "Watchman-RUST".into(),
            path: r"D:\Projects\Watchman-RUST".into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 10,
            deletions: 2,
        }];
        s.select_project(0);
        assert!(!s.is_in_blank_new_project());
        let project_tab_id = s.ws_tabs.active_tab_id.clone();

        s.start_new_blank_project_session();
        assert!(s.is_in_blank_new_project());
        let blank_tab_id = s.ws_tabs.active_tab_id.clone();
        assert_ne!(blank_tab_id, project_tab_id);

        let visible_in_blank: Vec<String> = s
            .ws_tabs
            .tabs
            .iter()
            .filter(|t| s.tab_belongs_to_active_workspace(t))
            .map(|t| t.id.clone())
            .collect();
        assert_eq!(visible_in_blank, vec![blank_tab_id]);

        s.select_project(0);
        assert!(!s.is_in_blank_new_project());
        let visible_in_project: Vec<String> = s
            .ws_tabs
            .tabs
            .iter()
            .filter(|t| s.tab_belongs_to_active_workspace(t))
            .map(|t| t.id.clone())
            .collect();
        assert_eq!(visible_in_project, vec![project_tab_id]);
    }

    #[test]
    fn split_pane_and_narrow_window_trigger_responsive_icon_only_composer_width() {
        let mut s = WatchmanState::default();
        s.composer_voice.window_size = Some([1280.0, 800.0]);
        s.rail_open = true;
        // Full single-pane Session at 1280px: wide enough for full text labels
        assert!(s.session_composer_width() >= 580.0);

        // Opening a 2nd side-by-side file tab cuts pane in half -> MUST switch to icon-only (<580px)
        let preview = watchman_engine::FilePreview {
            rel_path: "MIGRATION_GAPS.md".into(),
            full_path: "D:/Projects/Watchman-RUST/MIGRATION_GAPS.md".into(),
            content: "# Title\nLong line".into(),
            line_count: 2,
            is_binary: false,
            truncated: false,
        };
        if let Some(tab) = s.active_workspace_tab_mut() {
            tab.editor_files.push(super::super::EditorFileTab::from_viewer(
                "file-1".into(),
                super::super::WorkspaceViewer::File(preview),
            ));
            tab.active_file_id = Some("file-1".into());
        }
        assert!(s.session_composer_width() < 580.0);

        // Shrinking window on Chat / Agents / Design / Company -> MUST switch to icon-only (<580px)
        s.composer_voice.window_size = Some([960.0, 720.0]);
        assert!(s.page_main_width(280.0) < 580.0);

        // Headless Rune pixel-bounds proof at 1280px split pane AND 920px narrow pages!
        use rune::{Env, Runtime};
        watchman_theme::set_viewport_size(1280.0, 800.0);
        let mut rt = Runtime::new(
            WatchmanState::default(),
            crate::shell::view,
            (1280.0, 800.0),
            Env::new(true, 1.0),
        );
        rt.update(|st, _| {
            st.boot.phase = crate::state::BootPhase::Dismissed;
            st.page = crate::state::Page::Workspace;
            let long_line = "| **GAP-P0-01** | **Security / Vault** | `src-tauri/src/integrations/vault.rs` | AES-256-GCM WMV1/WMK1 vault verification with long unbroken column text | **VERIFIED** |";
            let preview = watchman_engine::FilePreview {
                rel_path: "MIGRATION_GAPS.md".into(),
                full_path: "D:/Projects/Watchman-RUST/MIGRATION_GAPS.md".into(),
                content: format!("# Gaps\n{long_line}\n{long_line}"),
                line_count: 86,
                is_binary: false,
                truncated: false,
            };
            if let Some(tab) = st.active_workspace_tab_mut() {
                tab.editor_files.push(super::super::EditorFileTab::from_viewer(
                    "file-1".into(),
                    super::super::WorkspaceViewer::File(preview),
                ));
                tab.active_file_id = Some("file-1".into());
            }
        });
        rt.frame(0.0);
        rt.frame(0.016);
        let (sash_x, _) = rt.find("ws-split-sash").expect("split sash rendered");
        let (send_x, _) = rt.find("comp-send").expect("session Send button rendered");
        let (vh_x, _) = rt.find("comp-voice-help-btn").expect("session Voice Help orb rendered");
        let (move_top_x, _) = rt.find("ed-move-top").expect("file viewer move-to-top button rendered");
        assert!(send_x < sash_x, "comp-send x={send_x:.1} must fit left of sash x={sash_x:.1}");
        assert!(vh_x < sash_x, "comp-voice-help-btn x={vh_x:.1} must fit left of sash x={sash_x:.1}");
        assert!(move_top_x < 1274.0, "ed-move-top x={move_top_x:.1} clipped past 1280px window edge");

        // Narrow window (920x720) across Chat, Design, Agents, Company, Auditor (6 tabs),
        // ALL 5 Memory subpages, and Settings (8 tabs) + global Top Bar / Footer:
        watchman_theme::set_viewport_size(920.0, 720.0);
        let mut narrow = Runtime::new(
            WatchmanState::default(),
            crate::shell::view,
            (920.0, 720.0),
            Env::new(true, 1.0),
        );
        for (page, expected_key) in [
            (crate::state::Page::Chat, "chat-send-btn"),
            (crate::state::Page::Design, "design-generate-btn"),
            (crate::state::Page::Agents, "agents-chat-send-btn"),
            (crate::state::Page::Company, "company-board-send-btn"),
        ] {
            narrow.update(|st, _| {
                st.boot.phase = crate::state::BootPhase::Dismissed;
                st.settings_open = false;
                st.page = page;
                if page == crate::state::Page::Agents {
                    st.ac.agent_pane = crate::state::AgentStudioPane::AgentChat;
                } else if page == crate::state::Page::Company {
                    st.ac.company_pane = crate::state::CompanyStudioPane::Boardroom;
                }
            });
            narrow.frame(0.0);
            narrow.frame(0.016);
            let (kx, _) = narrow
                .find(expected_key)
                .unwrap_or_else(|| panic!("expected `{expected_key}` on {page:?} at 920px"));
            assert!(
                kx < 914.0,
                "`{expected_key}` on {page:?} at 920px clipped right edge (x={kx:.1})"
            );
        }

        // Auditor with ALL 6 tabs (including `Research and development` + `Settings`):
        narrow.update(|st, _| {
            st.boot.phase = crate::state::BootPhase::Dismissed;
            st.settings_open = false;
            st.page = crate::state::Page::Automations;
            st.auto.selection = Some(crate::state::automations::BuiltinSelection::Auditor(Some(
                "D:/Projects/Watchman-RUST".into(),
            )));
            st.auto.auditor_draft.is_new = false;
            st.auto.auditor_draft.project = "D:/Projects/Watchman-RUST".into();
            st.auto.auditor_draft.settings.insi_research = Some(true);
            st.auto.auditor_tab = crate::state::automations::AuditorViewTab::Findings;
        });
        narrow.frame(0.0);
        narrow.frame(0.016);
        let (aud_set_x, _) = narrow
            .find("auditor-tab-settings")
            .expect("Auditor Settings tab rendered at 920px");
        assert!(
            aud_set_x < 914.0,
            "Auditor Settings tab clipped right edge at 920px (x={aud_set_x:.1})"
        );

        // ALL 5 Memory pages at 920px:
        for (mtab, expected_key) in [
            (crate::state::MemoryTab::Overview, "mem-overview-refresh"),
            (crate::state::MemoryTab::Insights, "ins-refresh"),
            (crate::state::MemoryTab::Graph, "mem-graph-export"),
            (crate::state::MemoryTab::Topics, "mem-topics-refresh"),
            (crate::state::MemoryTab::ToolRecords, "mem-rec-refresh"),
        ] {
            narrow.update(|st, _| {
                st.boot.phase = crate::state::BootPhase::Dismissed;
                st.settings_open = false;
                st.page = crate::state::Page::Memory;
                st.mem.memory_tab = mtab;
            });
            narrow.frame(0.0);
            narrow.frame(0.016);
            let (mx, _) = narrow
                .find(expected_key)
                .unwrap_or_else(|| panic!("expected `{expected_key}` on Memory::{mtab:?} at 920px"));
            assert!(
                mx < 914.0,
                "`{expected_key}` on Memory::{mtab:?} at 920px clipped right edge (x={mx:.1})"
            );
        }

        // Settings › Agents (8-tab bar + global Settings HeaderBar) at 920px:
        narrow.update(|st, _| {
            st.boot.phase = crate::state::BootPhase::Dismissed;
            st.settings_open = true;
            st.settings_section = crate::state::SettingsSection::Agents;
        });
        narrow.frame(0.0);
        narrow.frame(0.016);
        let (sx, _) = narrow
            .find("set-search-input")
            .expect("Settings search rendered at 920px");
        assert!(sx < 914.0, "Settings search clipped right edge at 920px (x={sx:.1})");

        // System Monitor popover with long realistic RAM string ("13.0 GB / 15.7 GB (2.7 GB free)")
        // MUST keep `82%` right readout strictly inside the popover frame & 920px viewport!
        narrow.update(|st, _| {
            st.boot.phase = crate::state::BootPhase::Dismissed;
            st.settings_open = false;
            st.page = crate::state::Page::Workspace;
            st.resources = Some(watchman_engine::SystemResources {
                cpu_percent: 42,
                cpu_cores: 16,
                gpu_percent: Some(38),
                memory_percent: Some(82),
                free_memory_bytes: Some(2_900_000_000),
                total_memory_bytes: Some(16_860_000_000),
            });
            st.toggle_popover(crate::state::SessionPopover::FooterResources);
        });
        narrow.frame(0.0);
        narrow.frame(0.016);
        let (ram_pct_x, _) = narrow
            .find("sys-slider-ram-pct")
            .expect("System Monitor RAM % rendered");
        assert!(
            ram_pct_x < 914.0,
            "System Monitor RAM % clipped right edge at 920px (x={ram_pct_x:.1})"
        );

        // Floating 2-question OwnerCard (`Screenshot 2026-12-25 124013.png`):
        // `"Send answers"` + `"0/2"` + `"Answer in terminal"` MUST stay strictly inside card frame!
        narrow.update(|st, _| {
            st.close_popovers();
            st.notices_ui.pending_cards = vec![watchman_engine::OwnerCard {
                token: "test-q1".into(),
                severity: 2,
                source: "continuation".into(),
                project: "D:/Projects/Watchman-RUST".into(),
                title: "Agent asks: Which default model & effort setup should we apply?".into(),
                detail: String::new(),
                questions: vec![
                    watchman_engine::OwnerQuestion {
                        question: "Which default model & effort setup?".into(),
                        header: "Defaults".into(),
                        multi_select: false,
                        options: vec![watchman_engine::OwnerQuestionOption {
                            label: "(Recommended) Carbon High".into(),
                            description: String::new(),
                        }],
                    },
                    watchman_engine::OwnerQuestion {
                        question: "Should we align Antigravity subagents?".into(),
                        header: "Subagents".into(),
                        multi_select: false,
                        options: vec![watchman_engine::OwnerQuestionOption {
                            label: "Helium High".into(),
                            description: String::new(),
                        }],
                    },
                ],
                ..Default::default()
            }];
        });
        narrow.frame(0.0);
        narrow.frame(0.016);
        let (ans_term_x, _) = narrow
            .find("card-qdis-test-q1")
            .expect("Floating QuestionCard Answer in terminal rendered");
        assert!(
            ans_term_x < 906.0,
            "QuestionCard `Answer in terminal` clipped right edge at 920px (x={ans_term_x:.1})"
        );
        watchman_theme::set_viewport_size(1280.0, 800.0);
    }
}
