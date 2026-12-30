//! Unit tests for workspace tab close scopes, empty window invariants, and live roadmap sync.
//! Topic: tests

use super::*;

/// Verifies new-project and new-session actions enforce a single empty blank window and hard-stop prompt submit.
/// Topic: tests
#[test]
fn enforces_single_empty_new_project_and_new_session_window() {
    let mut s = WatchmanState::default();
    s.sessions.clear();
    s.ws_tabs.tabs.clear();

    // Clicking "New project" 3 times creates strictly ONE empty projectless window.
    s.start_new_blank_project_session();
    s.start_new_blank_project_session();
    s.start_new_blank_project_session();
    let blank_proj_count = s
        .sessions
        .iter()
        .filter(|x| x.is_new_project && x.turns.is_empty())
        .count();
    assert_eq!(blank_proj_count, 1);
    assert_eq!(s.ws_tabs.tabs.len(), 1);

    // Hard stop: submitting a prompt on the projectless session opens NewProjectDialog
    // and NEVER starts an agent (`busy == false`).
    s.session_input = TextEdit::new("Build an 8-ball pool game");
    s.send_session_turn();
    assert!(s.proj.new_project_dialog.is_some());
    assert!(!s.sessions[s.active_session].busy);

    // Clicking "+ New session" 3 times for the same project creates strictly ONE empty window.
    s.new_workspace_session_tab();
    s.new_workspace_session_tab();
    s.new_workspace_session_tab();
    let empty_sess_count = s
        .sessions
        .iter()
        .filter(|x| !x.is_new_project && x.turns.is_empty())
        .count();
    assert_eq!(empty_sess_count, 1);
}

/// Verifies Left/Right/Others/All close scopes for the Top-Bar workspace tab context menu.
/// Topic: tests
#[test]
fn title_tab_context_close_ids_and_close_all_match_title_tab_model() {
    let mut s = WatchmanState::default();
    s.ws_tabs.tabs = vec![
        WorkspaceTabEntry {
            id: "t1".into(),
            project_path: String::new(),
            project_name: String::new(),
            session_id: Some("s1".into()),
            terminal_id: None,
            browser_tab_id: None,
            group_id: None,
            editor_files: Vec::new(),
            active_file_id: None,
            split_ratio: 0.5,
        },
        WorkspaceTabEntry {
            id: "t2".into(),
            project_path: String::new(),
            project_name: String::new(),
            session_id: Some("s2".into()),
            terminal_id: None,
            browser_tab_id: None,
            group_id: None,
            editor_files: Vec::new(),
            active_file_id: None,
            split_ratio: 0.5,
        },
        WorkspaceTabEntry {
            id: "t3".into(),
            project_path: String::new(),
            project_name: String::new(),
            session_id: Some("s3".into()),
            terminal_id: None,
            browser_tab_id: None,
            group_id: None,
            editor_files: Vec::new(),
            active_file_id: None,
            split_ratio: 0.5,
        },
    ];
    s.ws_tabs.active_tab_id = "t2".into();

    assert_eq!(
        s.workspace_tab_context_close_ids("t2", TabCloseScope::Left),
        vec!["t1".to_string()]
    );
    assert_eq!(
        s.workspace_tab_context_close_ids("t2", TabCloseScope::Right),
        vec!["t3".to_string()]
    );
    assert_eq!(
        s.workspace_tab_context_close_ids("t2", TabCloseScope::Others),
        vec!["t1".to_string(), "t3".to_string()]
    );
    assert!(s.workspace_tabs_can_close_all());

    let right = s.workspace_tab_context_close_ids("t2", TabCloseScope::Right);
    s.close_workspace_tabs_many(right, Some("t2"));
    assert_eq!(s.ws_tabs.tabs.len(), 2);
    assert_eq!(s.ws_tabs.active_tab_id, "t2");

    s.close_all_workspace_tabs();
    assert_eq!(s.ws_tabs.tabs.len(), 1);
}

/// Verifies roadmap JSON status parsing matches `roadmapFlow.ts` for unregistered, active, held, and finished states.
/// Topic: tests
#[test]
fn parses_roadmap_progress_summary_matching_roadmap_flow_ts() {
    let unregistered = serde_json::json!({
        "registered": false,
        "setup_done": true,
        "milestones": [{"id": "m1", "title": "Init", "status": "pending"}]
    });
    assert!(parse_roadmap_progress_summary(&unregistered).is_none());

    let active = serde_json::json!({
        "registered": true,
        "setup_done": true,
        "next": "m2",
        "finished": false,
        "stopped": false,
        "milestones": [
            {"id": "m1", "title": "Foundation", "status": "committed"},
            {"id": "m2", "title": "Core Engine", "status": "in progress"},
            {"id": "m3", "title": "Polish", "status": "pending"}
        ]
    });
    let sum = parse_roadmap_progress_summary(&active).expect("active roadmap");
    assert_eq!(sum.done, 1);
    assert_eq!(sum.total, 3);
    assert!(!sum.held);
    assert_eq!(sum.line, "Roadmap: 1 of 3 done, next m2 Core Engine");
    assert!(sum.detail.contains("m1 Foundation: committed"));
    assert!(sum.detail.contains("m2 Core Engine: in progress"));
    assert!(sum.detail.contains("m3 Polish: to do"));

    let held = serde_json::json!({
        "registered": true,
        "setup_done": true,
        "next": "m2",
        "finished": false,
        "stopped": true,
        "milestones": [
            {"id": "m1", "title": "Foundation", "status": "done"},
            {"id": "m2", "title": "Core Engine", "status": "in progress"}
        ]
    });
    let held_sum = parse_roadmap_progress_summary(&held).expect("held roadmap");
    assert!(held_sum.held);
    assert_eq!(
        held_sum.line,
        "Roadmap held, you stopped it: 1 of 2 done. Send a message to go on."
    );

    let finished = serde_json::json!({
        "registered": true,
        "setup_done": true,
        "next": null,
        "finished": true,
        "stopped": false,
        "milestones": [
            {"id": "m1", "title": "Foundation", "status": "committed"}
        ]
    });
    let fin_sum = parse_roadmap_progress_summary(&finished).expect("finished roadmap");
    assert_eq!(fin_sum.line, "Roadmap done: 1 of 1 milestones");
    assert!(!fin_sum.held);
}

/// Verifies live orchestration worker progress (`4/5 tasks done`) blends into the active
/// roadmap milestone's progress bar and badge in real time instead of staying stuck at `0/4`.
/// Topic: tests
#[test]
fn enriches_roadmap_summary_with_live_orch_tasks() {
    let base = RoadmapProgressSummary {
        done: 0,
        total: 4,
        parts_done: 0,
        parts_total: 0,
        progress_permille: 0,
        finished: false,
        line: "Roadmap: 0 of 4 done, next m1 M1 M2 M8".into(),
        detail: "m1 M1 M2 M8: in progress".into(),
        held: false,
    };
    let live = enrich_roadmap_summary_with_orch(&base, 4, 4, 5);
    assert_eq!(live.parts_done, 4);
    assert_eq!(live.parts_total, 5);
    assert!(live.progress_permille >= 175 && live.progress_permille <= 185);
    assert!(live.detail.contains("4/5 tasks done"));
}

/// Verifies clean editor tabs reload on disk changes while dirty or edited buffers are preserved.
/// Topic: tests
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
