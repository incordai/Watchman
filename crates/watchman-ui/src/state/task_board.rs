//! Reactive state & live HTTP actions for the 1:1 Task Blackboard Drawer (`TaskBoardDrawer.tsx`).

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_engine::{TaskBoardSnapshot, TaskBoardSummary};

use super::WatchmanState;

// Default to `Overview` so opening the Task Board immediately displays the task goal,
// required tests, acceptance checklist, and every worker subtask with accurate live status.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TaskBoardTab {
    #[default]
    Overview,
    Scratchpad,
    Handoffs,
    Reviews,
    Trace,
}

impl TaskBoardTab {
    /// Ordered list of Task Board drawer tabs shown in the header tab strip.
    /// Topic: task board
    pub const ALL: [Self; 5] = [
        Self::Overview,
        Self::Scratchpad,
        Self::Handoffs,
        Self::Reviews,
        Self::Trace,
    ];
}

pub struct TaskBoardUiState {
    pub tasks: Vec<TaskBoardSummary>,
    pub selected_id: Option<String>,
    pub snapshot: Option<TaskBoardSnapshot>,
    pub loading: bool,
    pub busy_action: Option<&'static str>,
    pub error: Option<String>,
    pub error_guide: Option<String>,
    pub notice: Option<String>,
    pub empty_guide: Option<String>,
    pub tab: TaskBoardTab,
    pub creating: bool,
    pub task_picker_open: bool,
    pub kind_picker_open: bool,
    // Inline + New task form
    pub new_title: TextEdit,
    pub new_goal: TextEdit,
    pub new_acceptance: TextEdit,
    // Inline scratchpad append form
    pub pad_kind: &'static str,
    pub pad_body: TextEdit,
}

impl Default for TaskBoardUiState {
    /// Constructs default Task Board drawer state opened to the `Overview` tab.
    /// Topic: task board
    fn default() -> Self {
        Self {
            tasks: Vec::new(),
            selected_id: None,
            snapshot: None,
            loading: false,
            busy_action: None,
            error: None,
            error_guide: None,
            notice: None,
            empty_guide: None,
            tab: TaskBoardTab::Overview,
            creating: false,
            task_picker_open: false,
            kind_picker_open: false,
            new_title: TextEdit::new(""),
            new_goal: TextEdit::new(""),
            new_acceptance: TextEdit::new(""),
            pad_kind: "note",
            pad_body: TextEdit::new(""),
        }
    }
}

impl WatchmanState {
    pub fn toggle_tasks_drawer(&mut self) {
        self.tasks_drawer_open = !self.tasks_drawer_open;
        if self.tasks_drawer_open {
            self.task_board.task_picker_open = false;
            self.task_board.kind_picker_open = false;
            self.refresh_task_board(None);
        }
    }

    pub fn close_tasks_drawer(&mut self) {
        self.tasks_drawer_open = false;
        self.task_board.task_picker_open = false;
        self.task_board.kind_picker_open = false;
    }

    /// Reloads the project's Task Board list and selects the preferred or active run snapshot.
    /// Topic: task board
    pub fn refresh_task_board(&mut self, preferred_id: Option<String>) {
        let cwd = self.active_workspace_cwd();
        if cwd.trim().is_empty() {
            self.task_board.tasks.clear();
            self.task_board.snapshot = None;
            self.task_board.empty_guide = Some(
                "Select or open a project workspace to inspect its task blackboard.".into(),
            );
            return;
        }
        let explicit_pref = preferred_id.is_some();
        let target_pref = preferred_id
            .or_else(|| watchman_engine::active_task_id_for_project(&cwd))
            .or_else(|| self.task_board.selected_id.clone());
        self.task_board.loading = true;
        self.task_board.error = None;
        self.task_board.error_guide = None;
        let Some(handle) = self.app_handle.clone() else {
            self.task_board.loading = false;
            return;
        };
        let _ = rune::task::spawn("watchman-task-board-load", move || {
            let listed = watchman_engine::list_task_boards(&cwd);
            // Auto-prefer an active/running task over a stale saved `stopped` task unless the
            // owner explicitly clicked that specific task in the dropdown.
            let has_live_active = listed.tasks.iter().any(|t| {
                matches!(t.status.as_str(), "active" | "running" | "waiting_approval")
            });
            let resolved = if listed.error.is_some() {
                None
            } else {
                target_pref
                    .filter(|id| {
                        listed.tasks.iter().any(|t| {
                            t.task_id == *id
                                && (explicit_pref
                                    || !has_live_active
                                    || matches!(
                                        t.status.as_str(),
                                        "active" | "running" | "waiting_approval" | "paused"
                                    ))
                        })
                    })
                    .or_else(|| listed.tasks.first().map(|t| t.task_id.clone()))
            };
            let snap = resolved.as_deref().and_then(|id| {
                watchman_engine::set_active_task_id_for_project(&cwd, Some(id));
                let is_orch_only = listed
                    .tasks
                    .iter()
                    .find(|t| t.task_id == id)
                    .is_some_and(|t| t.is_orch_only);
                watchman_engine::get_task_board_with_hint(&cwd, id, is_orch_only)
            });
            handle.update_if(move |s, _| {
                s.task_board.loading = false;
                if let Some(err) = listed.error {
                    s.task_board.error = Some(err);
                    s.task_board.error_guide = listed.next_step;
                    s.task_board.tasks.clear();
                    s.task_board.snapshot = None;
                } else {
                    s.task_board.tasks = listed.tasks;
                    s.task_board.empty_guide = listed.next_step;
                    s.task_board.selected_id = resolved;
                    s.task_board.snapshot = snap;
                }
                true
            });
        });
    }

    /// Switches the Task Board drawer to the requested task or orchestration run ID.
    /// Topic: task board
    pub fn select_task_board(&mut self, task_id: String) {
        self.task_board.task_picker_open = false;
        let clean = task_id.trim().to_string();
        let cwd = self.active_workspace_cwd();
        if clean.is_empty() {
            watchman_engine::set_active_task_id_for_project(&cwd, None);
            self.task_board.selected_id = None;
            self.task_board.snapshot = None;
            return;
        }
        watchman_engine::set_active_task_id_for_project(&cwd, Some(&clean));
        self.task_board.selected_id = Some(clean.clone());
        self.task_board.loading = true;
        self.task_board.error = None;
        let Some(handle) = self.app_handle.clone() else {
            self.task_board.loading = false;
            return;
        };
        let is_orch_only = self
            .task_board
            .tasks
            .iter()
            .find(|t| t.task_id == clean)
            .is_some_and(|t| t.is_orch_only);
        let _ = rune::task::spawn("watchman-task-board-select", move || {
            // Respect `is_orch_only` so selecting an orch run skips the redundant `/v1/memory/tasks` 404.
            let snap = watchman_engine::get_task_board_with_hint(&cwd, &clean, is_orch_only);
            handle.update_if(move |s, _| {
                s.task_board.loading = false;
                s.task_board.snapshot = snap;
                true
            });
        });
    }

    pub fn create_task_board_action(&mut self) {
        let title = self.task_board.new_title.text.trim().to_string();
        let goal = self.task_board.new_goal.text.trim().to_string();
        if title.is_empty() || goal.is_empty() || self.task_board.busy_action.is_some() {
            return;
        }
        let acceptance: Vec<String> = self
            .task_board
            .new_acceptance
            .text
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        let cwd = self.active_workspace_cwd();
        self.task_board.busy_action = Some("create");
        self.task_board.error = None;
        self.task_board.error_guide = None;
        self.task_board.notice = None;
        let Some(handle) = self.app_handle.clone() else {
            self.task_board.busy_action = None;
            return;
        };
        let _ = rune::task::spawn("watchman-task-board-create", move || {
            let res = watchman_engine::open_task_board(&cwd, &title, &goal, &acceptance);
            handle.update_if(move |s, _| {
                s.task_board.busy_action = None;
                match res {
                    Ok(st) => {
                        let tid = st.task_id;
                        let active_cwd = s.active_workspace_cwd();
                        watchman_engine::set_active_task_id_for_project(&active_cwd, Some(&tid));
                        s.task_board.new_title = TextEdit::new("");
                        s.task_board.new_goal = TextEdit::new("");
                        s.task_board.new_acceptance = TextEdit::new("");
                        s.task_board.creating = false;
                        s.task_board.notice = Some(format!("Created task `{tid}`."));
                        s.refresh_task_board(Some(tid));
                    }
                    Err(e) => {
                        s.task_board.error = Some(e);
                        s.task_board.error_guide = Some(
                            "Verify the local Incord memory engine is running and try again.".into(),
                        );
                    }
                }
                true
            });
        });
    }

    pub fn append_task_scratchpad_action(&mut self) {
        let body = self.task_board.pad_body.text.trim().to_string();
        let Some(task_id) = self.task_board.selected_id.clone() else {
            return;
        };
        if body.is_empty() || self.task_board.busy_action.is_some() {
            return;
        }
        let kind = self.task_board.pad_kind.to_string();
        let cwd = self.active_workspace_cwd();
        self.task_board.busy_action = Some("scratchpad");
        self.task_board.error = None;
        let Some(handle) = self.app_handle.clone() else {
            self.task_board.busy_action = None;
            return;
        };
        let _ = rune::task::spawn("watchman-task-board-scratchpad", move || {
            let res = watchman_engine::append_task_board_scratchpad(
                &task_id, &cwd, "owner", &kind, &body,
            );
            let snap = if res.is_ok() {
                watchman_engine::get_task_board(&cwd, &task_id)
            } else {
                None
            };
            handle.update_if(move |s, _| {
                s.task_board.busy_action = None;
                match res {
                    Ok(()) => {
                        s.task_board.pad_body = TextEdit::new("");
                        if let Some(sn) = snap {
                            s.task_board.snapshot = Some(sn);
                        }
                    }
                    Err(e) => {
                        s.task_board.error = Some(e);
                    }
                }
                true
            });
        });
    }

    pub fn task_board_state_action(&mut self, action: &'static str) {
        let Some(task_id) = self.task_board.selected_id.clone() else {
            return;
        };
        if self.task_board.busy_action.is_some() {
            return;
        }
        let cwd = self.active_workspace_cwd();
        self.task_board.busy_action = Some(action);
        self.task_board.error = None;
        self.task_board.notice = None;
        let Some(handle) = self.app_handle.clone() else {
            self.task_board.busy_action = None;
            return;
        };
        let _ = rune::task::spawn("watchman-task-board-state", move || {
            let res = watchman_engine::update_task_board_state(&task_id, &cwd, action);
            handle.update_if(move |s, _| {
                s.task_board.busy_action = None;
                match res {
                    Ok(()) => {
                        s.task_board.notice = Some(if action == "approve" {
                            "Task approved.".into()
                        } else {
                            "Task resumed.".into()
                        });
                        s.refresh_task_board(Some(task_id));
                    }
                    Err(e) => {
                        s.task_board.error = Some(e);
                    }
                }
                true
            });
        });
    }

    pub fn refresh_task_repo_map_action(&mut self) {
        if self.task_board.busy_action.is_some() {
            return;
        }
        let cwd = self.active_workspace_cwd();
        let sel = self.task_board.selected_id.clone();
        self.task_board.busy_action = Some("repo-map");
        self.task_board.error = None;
        self.task_board.notice = None;
        let Some(handle) = self.app_handle.clone() else {
            self.task_board.busy_action = None;
            return;
        };
        let _ = rune::task::spawn("watchman-task-board-repomap", move || {
            let res = watchman_engine::refresh_task_board_repo_map(&cwd);
            let snap = if res.ok {
                sel.as_deref()
                    .and_then(|id| watchman_engine::get_task_board(&cwd, id))
            } else {
                None
            };
            handle.update_if(move |s, _| {
                s.task_board.busy_action = None;
                if res.ok {
                    let lines_str = if res.lines > 0 {
                        format!(" ({} lines)", res.lines)
                    } else {
                        String::new()
                    };
                    let path_str = res
                        .path
                        .map(|p| format!(" · {p}"))
                        .unwrap_or_default();
                    s.task_board.notice = Some(format!("Repo map updated{lines_str}{path_str}."));
                    if let Some(sn) = snap {
                        s.task_board.snapshot = Some(sn);
                    }
                } else {
                    s.task_board.error = Some(
                        res.error
                            .unwrap_or_else(|| "Could not generate repo map".into()),
                    );
                    s.task_board.error_guide = res.next_step;
                }
                true
            });
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies the Task Board opens on `Overview` by default so goal, required tests,
    /// acceptance criteria, and all worker subtasks are immediately visible.
    /// Topic: tests
    #[test]
    fn task_board_ui_state_defaults_to_overview_tab() {
        let tb = TaskBoardUiState::default();
        assert_eq!(tb.tab, TaskBoardTab::Overview);
        assert_eq!(TaskBoardTab::ALL.len(), 5);
    }
}
