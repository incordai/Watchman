//! Headless UI verification suite for Phases 1–7 of the full Watchman-RUST port.
//! Kept modular so `main.rs` stays comfortably below the 2,000-line ceiling.

#![forbid(unsafe_code)]

use rune::{Env, Runtime, TextEdit};
use watchman_ui::{
    shell::view,
    state::{MemoryTab, Page, WatchmanState},
};

fn boot_rt() -> Runtime<WatchmanState> {
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (1320.0, 820.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);
    rt
}

fn click(rt: &mut Runtime<WatchmanState>, key: &str) {
    let (x, y) = rt
        .find(key)
        .unwrap_or_else(|| panic!("expected UI element with key '{key}'"));
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
}

#[test]
fn phase1_memory_six_tabs_graph_and_notes_workspace_work() {
    let mut rt = boot_rt();
    rt.update(|s, _| {
        s.mem.dashboard.topics.push(watchman_ui::MemoryTopicItem {
            id: "t-auth".into(),
            title: "OAuth PKCE".into(),
            project: "watchman".into(),
            entry_count: 3,
            summary: "SHA-256 PKCE verifier".into(),
            updated_at: "just now".into(),
        });
        s.mem.dashboard.graph.nodes.push(watchman_ui::GraphNodeItem {
            id: "owner".into(),
            label: "Owner".into(),
            kind: "person".into(),
            project: "watchman".into(),
            weight: 5,
        });
        s.mem.raw_graph = watchman_ui::RawMemoryGraph {
            nodes: vec![
                watchman_ui::RawMemoryNode {
                    id: "conv-1".into(),
                    kind: "Conversation".into(),
                    title: "Fix auth".into(),
                    space: "proj:watchman".into(),
                    space_kind: "project".into(),
                    ts: 1_700_000_000,
                },
                watchman_ui::RawMemoryNode {
                    id: "file-a".into(),
                    kind: "File".into(),
                    title: "src/auth.rs".into(),
                    space: "proj:watchman".into(),
                    space_kind: "project".into(),
                    ts: 1_700_010_000,
                },
                watchman_ui::RawMemoryNode {
                    id: "file-b".into(),
                    kind: "File".into(),
                    title: "src/session.rs".into(),
                    space: "proj:watchman".into(),
                    space_kind: "project".into(),
                    ts: 1_700_020_000,
                },
            ],
            edges: vec![
                watchman_ui::RawMemoryEdge {
                    from: "conv-1".into(),
                    to: "file-a".into(),
                    kind: "mentions".into(),
                    weight: 1.0,
                },
                watchman_ui::RawMemoryEdge {
                    from: "file-a".into(),
                    to: "file-b".into(),
                    kind: "imports".into(),
                    weight: 1.0,
                },
                watchman_ui::RawMemoryEdge {
                    from: "file-b".into(),
                    to: "file-a".into(),
                    kind: "imports".into(),
                    weight: 1.0,
                },
            ],
        };
        s.mem.stats = watchman_ui::compute_memory_stats(&s.mem.raw_graph);
        s.mem.graph_space = "proj:watchman".into();
        s.navigate(Page::Memory);
    });
    rt.frame(0.016);
    assert!(rt.find("mem-overview").is_some());

    // Switch through all 5 exact Memory subpages (1:1 memoryPages.ts)
    click(&mut rt, "mem-tab-insights");
    assert_eq!(rt.state.mem.memory_tab, MemoryTab::Insights);
    assert!(rt.find("mem-insights").is_some());

    click(&mut rt, "mem-tab-graph");
    assert_eq!(rt.state.mem.memory_tab, MemoryTab::Graph);
    assert!(rt.find("mem-graph-stage").is_some());
    click(&mut rt, "mem-graph-node-0");
    assert!(rt.state.mem.selected_graph_node.is_some());
    click(&mut rt, "mem-graph-zoom-in");
    assert!(rt.state.mem.graph_zoom > 1.0);
    // Switch to interactive 3D Layer-Trunk Atlas
    click(&mut rt, "mem-layout-3d");
    assert_eq!(rt.state.mem.graph_layout, watchman_ui::GraphLayoutMode::Atlas3D);
    assert!(rt.find("mem-graph-3d-stage").is_some());

    click(&mut rt, "mem-tab-topics");
    assert_eq!(rt.state.mem.memory_tab, MemoryTab::Topics);
    assert!(rt.find("mem-topics").is_some());
    assert!(rt.find("mem-topics-find-run").is_some());

    click(&mut rt, "mem-tab-records");
    assert_eq!(rt.state.mem.memory_tab, MemoryTab::ToolRecords);
    assert!(rt.find("mem-records").is_some());
    assert!(rt.find("mem-rec-tab-solved").is_some());

    // Open Notes workspace from Memory header button
    click(&mut rt, "mem-open-notes");
    assert_eq!(rt.state.page, Page::Notes);
    assert!(rt.find("page-notes").is_some());
    assert!(rt.find("notes-list-pane").is_some());
    assert!(rt.find("notes-editor-pane").is_some());

    // 1:1 NotesView: New Note -> Source editor, Place Picker, Tags Editor, Group toggle, Preview
    click(&mut rt, "notes-new-btn");
    rt.update(|s, _| {
        s.mem.note_title = TextEdit::new("Architecture Decision");
        s.mem.note_body = TextEdit::new("# Pure Rust\nZero WebView.");
        s.note_add_tag("rust");
    });
    rt.frame(0.016);
    assert!(rt.find("note-source-editor").is_some());
    assert!(rt.find("note-tag-chip-rust").is_some());
    click(&mut rt, "note-place-picker-btn");
    assert!(rt.find("note-place-popover").is_some());
    click(&mut rt, "note-place-tab-projects");
    click(&mut rt, "note-place-picker-btn");
    click(&mut rt, "note-preview-toggle");
    assert!(rt.state.mem.note_preview_md);
    assert!(rt.find("note-md-preview").is_some());
    click(&mut rt, "notes-group-toggle");
    assert!(rt.state.mem.notes_grouped);
}

#[test]
fn phase2_inbox_scopes_reply_pr_trackers_and_notifications_drawer_work() {
    let mut rt = boot_rt();
    rt.update(|s, _| {
        s.wp_pages.github_account.connected = true;
        s.wp_pages.github_checked = true;
        s.inbox_ext.items.push(watchman_ui::InboxWorkItem {
            provider: "github".into(), kind: "pr".into(), id: "github:incord/watchman:pr:42".into(),
            number: 42, identifier: "#42".into(), title: "Pure Rust native Inbox".into(),
            state: "OPEN".into(), repo: "incord/watchman".into(),
            url: "https://github.com/incord/watchman/pull/42".into(),
            author: "ravi".into(), body: "Full 1:1 Inbox parity.".into(), ..Default::default()
        });
        s.engine.emails.push(watchman_ui::EmailSummary {
            id: "em-1".into(), folder: "incoming".into(), provider: "resend".into(),
            from: "alex@example.com".into(), to: "owner@incord.ai".into(),
            subject: "Release sign-off".into(), preview: "All checks green for Watchman-RUST.".into(),
            body_html: "<h2>Release Ready</h2><p>All checks green for <strong>Watchman-RUST</strong>.</p><a href=\"https://incord.ai/release\" style=\"background-color:#2563eb;padding:8px 14px;border-radius:6px\">View Release</a>".into(),
            timestamp: "2m ago".into(), unread: true, ..Default::default()
        });
        s.navigate(Page::Inbox);
    });
    rt.frame(0.016);
    assert!(rt.find("inbox-source-bar").is_some() && rt.find("inbox-empty-detail").is_some() && rt.find("inbox-compose-pane").is_none());
    click(&mut rt, "email-0");
    assert!(rt.find("email-rendered-body").is_some() && rt.find("email-html-toggle").is_some());
    click(&mut rt, "email-inline-reply");
    assert!(rt.state.inbox_ext.reply_open && rt.find("inbox-reply-composer").is_some());
    assert_eq!(rt.state.host.mail_to_input.text, "alex@example.com");
    click(&mut rt, "scope-email");
    assert!(rt.find("inbox-folder-bar").is_some());
    click(&mut rt, "inbox-compose");
    assert!(rt.find("inbox-compose-pane").is_some() && rt.find("mail-from").is_some() && rt.find("mail-to").is_some());
    assert!(rt.find("mail-save-draft-btn").is_some() && rt.find("mail-send-btn").is_some());
    click(&mut rt, "inbox-compose-close");
    assert!(rt.find("inbox-compose-pane").is_none());

    // GitHub scope shows real GitHub PRs/Issues in sidebar (no fake repair form!) and opens item detail
    click(&mut rt, "scope-github");
    assert_eq!(rt.state.inbox_scope, watchman_ui::state::InboxScope::Github);
    assert!(rt.find("inbox-folder-bar").is_none());
    click(&mut rt, "inbox-item-0");
    assert!(rt.find("inbox-work-item-detail").is_some());
    assert!(rt.find("inbox-item-work-btn").is_some());

    // Connected GitHub is shown as `scope-github` (NOT `inbox-connect-github`);
    // remaining providers fill available bar slots directly instead of leaving empty space!
    assert!(rt.find("inbox-connect-github").is_none());
    assert!(rt.find("inbox-connect-linear").is_some());
    assert!(rt.find("inbox-connect-jira").is_some());
    assert!(rt.find("inbox-connect-gitlab").is_some());
    assert!(rt.find("inbox-connect-ado").is_some());

    // When Email has multiple accounts (adding the account chevron), overflow moves to `+` dropdown
    rt.update(|s, _| {
        s.inbox_scope = watchman_ui::state::InboxScope::Email;
        s.engine.email_accounts = vec![
            watchman_ui::EmailAccountInfo {
                provider: "resend".into(),
                address: "team@incord.ai".into(),
            },
            watchman_ui::EmailAccountInfo {
                provider: "gmail".into(),
                address: "ravi@gmail.com".into(),
            },
        ];
    });
    rt.frame(0.016);
    assert!(rt.find("inbox-email-acct-btn").is_some());
    click(&mut rt, "inbox-connect-btn");
    assert!(rt.find("inbox-connect-popover").is_some());
    assert!(rt.find("inbox-connect-ado").is_some());
    click(&mut rt, "inbox-connect-btn");

    // Notifications Center Drawer opens, shows live OwnerCard confirmation actions, timed mute-until & quiet hours
    rt.update(|s, _| {
        s.proj.persist_to_disk = false;
        s.inbox_ext.notify_prefs.enabled = true;
        s.inbox_ext.notify_prefs.muted_until_unix = None;
        s.notices_ui.pending_cards.push(watchman_ui::OwnerCard {
            token: "notif-card-test-1".into(),
            title: "Approve migration PR".into(),
            detail: "Confirm before pushing release".into(),
            source: "guard".into(),
            project: "watchman".into(),
            session_id: s.sessions.first().map(|x| x.id.clone()).unwrap_or_else(|| "sess-1".into()),
            ..Default::default()
        });
    });
    rt.frame(0.016);
    click(&mut rt, "inbox-notifs-toggle");
    assert!(rt.state.inbox_ext.notifications_drawer_open);
    assert!(rt.find("notif-mute-sw").is_some() && rt.find("notif-mute-30m").is_some());
    assert!(rt.find("notif-card-open-notif-card-test-1").is_some());
    assert!(rt.find("notif-card-ok-notif-card-test-1").is_some());
    assert!(rt.find("notif-card-no-notif-card-test-1").is_some());
    click(&mut rt, "notif-mute-30m");
    assert!(rt.state.inbox_ext.notify_prefs.muted_until_unix.is_some());
    assert!(rt.find("notif-unmute-btn").is_some());
    click(&mut rt, "notif-unmute-btn");
    assert!(rt.state.inbox_ext.notify_prefs.muted_until_unix.is_none());
    let before_quiet = rt.state.inbox_ext.notify_prefs.quiet_hours_start.is_some();
    click(&mut rt, "notif-quiet-sw");
    assert_ne!(rt.state.inbox_ext.notify_prefs.quiet_hours_start.is_some(), before_quiet);
    click(&mut rt, "notif-close-btn");
    assert!(!rt.state.inbox_ext.notifications_drawer_open);
}

#[test]
fn phase3_automations_proxy_auditor_and_jobs_builtin_panes_work() {
    let mut rt = boot_rt();
    rt.update(|s, _| {
        s.auto.loaded = true;
        s.auto.proxy_config.briefs.push(watchman_ui::ProxyBrief {
            project: "watchman".into(),
            about: "Watchman native port".into(),
            goals: "1:1 parity".into(),
            handoff: true,
            watch_agent: false,
            synopsis: "Pure Rust Watchman desktop".into(),
            prd: "Full PRD content".into(),
            roadmap: vec![watchman_ui::RoadmapItem {
                id: "r1".into(),
                title: "Automations 1:1".into(),
                status: "doing".into(),
                note: "Proxy + Auditor + Jobs".into(),
                at: 1700000000,
                milestone_id: String::new(), body: String::new(), parts: Vec::new(),
            }],
            paused: Some(false),
            decision: Some(watchman_ui::ProxyDecision {
                mode: "decide".into(),
                auto_max_severity: 4,
                rules: vec!["Never guess".into()],
                ..Default::default()
            }),
            ..Default::default()
        });
        s.auto.proxy_chat.pending_cards.push(watchman_ui::OwnerCard {
            token: "tok-42".into(),
            item_id: "item-42".into(),
            title: "Should I merge the refactor?".into(),
            detail: "All tests passed".into(),
            severity: 2,
            source: "claude".into(),
            project: "watchman".into(),
            ..Default::default()
        });
        s.auto.audit_state.settings = watchman_ui::AuditSettingsFull {
            enabled: true,
            folders: vec!["D:\\Projects\\Watchman-RUST".into()],
            cadence: "daily".into(),
            budget: 12,
            settle_minutes: 15,
            max_rounds: 2,
            llm_enabled: true,
            pairing_policy: Some("same_vendor_tiered".into()),
            cold_unanchored: Some(false),
            paused_folders: Some(Vec::new()),
            insi_daily_minutes: Some(30),
            insi_research: Some(true),
            ..Default::default()
        };
        s.auto.findings.push(watchman_ui::AuditFindingFull {
            id: "find-7".into(),
            file: "src/lib.rs".into(),
            symbol: "parse_header".into(),
            category: "bug".into(),
            severity: 4,
            status: "open".into(),
            rounds: vec![watchman_ui::FindingRound {
                author: "auditor".into(),
                text: "Unchecked slice index".into(),
                at: 1700000000,
            }],
            updated_at: 1700000000,
        });
        s.auto.insi_report = Some(watchman_ui::InsiReportFull {
            checks: vec![watchman_ui::InsiCheckItem {
                command: "cargo test".into(),
                passed: true,
                timed_out: false,
                output: "all passed".into(),
            }],
            tasks: vec![watchman_ui::InsiTaskItem {
                id: "11".into(),
                title: "Fix retry backoff".into(),
                status: "open".into(),
            }],
            ..Default::default()
        });
        s.auto.errors_reply = Some(watchman_ui::InsiErrorsReply {
            dsn: Some("http://key@127.0.0.1:9185/1".into()),
            errors: vec![watchman_ui::InsiErrorIssue {
                id: "err-1".into(),
                project_id: "watchman-rust".into(),
                title: "Panic in parser".into(),
                process: "desktop".into(),
                status: "open".into(),
                count: 3,
                ..Default::default()
            }],
        });
        s.auto.jobs_state.settings = watchman_ui::JobsSettingsFull {
            mode: "cli".into(),
            max_calls: 5,
            interval_secs: 60,
            max_calls_per_hour: Some(60),
            ..Default::default()
        };
        s.auto.jobs_state.status = Some(watchman_ui::JobsStatusFull {
            state: "active".into(),
            titled_total: Some(14),
            pending: Some(2),
            ..Default::default()
        });
        s.navigate(Page::Automations);
    });
    rt.frame(0.016);

    // 1. Sidebar + Built-in Picker
    assert!(rt.find("auto-sidebar").is_some());
    assert!(rt.find("auto-builtin-picker").is_some());
    assert!(rt.find("auto-card-proxy-0").is_some());
    assert!(rt.find("auto-card-auditor-0").is_some());
    assert!(rt.find("auto-card-jobs").is_some());

    // 2. Open Proxy -> Chat tab (unified single scroll + Session model picker + mic + hands-free + top-right `?` voice help + Session-style mode chip) & Settings tab
    click(&mut rt, "auto-card-proxy-0");
    assert!(rt.find("proxy-chat-pane").is_some());
    assert!(rt.find("proxy-waiting-cards").is_some());
    assert!(rt.find("proxy-chat-model-btn").is_some());
    assert!(rt.find("comp-mic").is_some());
    assert!(rt.find("comp-handsfree").is_some());
    assert!(rt.find("proxy-help-btn").is_some());
    assert!(rt.find("proxy-mode-chip").is_some());
    click(&mut rt, "proxy-mode-chip");
    assert!(rt.find("proxy-mode-ask").is_some());
    click(&mut rt, "proxy-mode-ask");
    assert_eq!(rt.state.auto.proxy_chat.mode, "ask");

    // Verify bi-directional instant On/Off sync between Proxy editor & Automations sidebar!
    assert!(rt.state.is_proxy_on_for("watchman"));
    click(&mut rt, "proxy-enabled-sw");
    assert!(!rt.state.is_proxy_on_for("watchman"));
    assert!(rt.state.auto.proxy_draft.paused);
    click(&mut rt, "proxy-enabled-sw");
    assert!(rt.state.is_proxy_on_for("watchman"));
    assert!(!rt.state.auto.proxy_draft.paused);

    // Verify creating a NEW Auditor populates the folder dropdown with workspace folders + Browse folder
    click(&mut rt, "auto-create-btn");
    click(&mut rt, "auto-pick-auditor");
    assert!(rt.find("auditor-proj-pick-btn").is_some());
    click(&mut rt, "auditor-proj-pick-btn");
    assert!(rt.find("auditor-proj-opt-0").is_some());
    assert!(rt.find("auditor-proj-browse").is_some());
    click(&mut rt, "auditor-proj-opt-0");
    assert!(!rt.state.auto.auditor_draft.project.is_empty());
    click(&mut rt, "auto-card-proxy-0");

    click(&mut rt, "proxy-tab-settings");
    assert!(rt.find("proxy-auth-2").is_some());
    assert!(rt.find("proxy-forward-all-sw").is_some());
    assert!(rt.find("proxy-add-rule").is_some());
    assert!(rt.find("proxy-prd-toggle").is_some());
    assert!(rt.find("proxy-add-roadmap").is_some());
    assert!(rt.find("proxy-handoff-sw").is_some());
    assert!(rt.find("proxy-watch-agent-sw").is_some());

    // 3. Open AI Auditor -> strictly 2 AI-only tabs (Findings, Settings); Insi tabs moved to standalone Insi panel.
    click(&mut rt, "auto-card-auditor-0");
    assert!(rt.find("auditor-tab-findings").is_some());
    assert!(rt.find("auditor-tab-settings").is_some());
    assert!(rt.find("auditor-tab-errors").is_none());
    assert!(rt.find("auditor-tab-checks").is_none());

    click(&mut rt, "auditor-tab-settings");
    assert_eq!(rt.state.auto.auditor_tab, watchman_ui::state::AuditorViewTab::Settings);
    assert!(rt.find("auditor-llm-sw").is_some());
    assert!(rt.find("auditor-cold-sw").is_some());

    // 3b. Open standalone Insi panel -> owns Checks, Runtime errors, Issues, AI Research, and Insi Settings.
    click(&mut rt, "auto-card-insi-0");
    assert!(rt.find("insi-tab-checks").is_some());
    assert!(rt.find("insi-tab-errors").is_some());
    assert!(rt.find("insi-tab-issues").is_some());
    assert!(rt.find("insi-tab-research").is_some());
    assert!(rt.find("insi-tab-settings").is_some());
    click(&mut rt, "insi-tab-errors");
    assert_eq!(rt.state.auto.auditor_tab, watchman_ui::state::AuditorViewTab::Errors);
    assert!(rt.find("auditor-err-copy-dsn").is_some());
    click(&mut rt, "insi-tab-settings");
    assert!(rt.find("insi-research-sw").is_some());

    // 4. Open Background Jobs
    click(&mut rt, "auto-card-jobs");
    assert!(rt.find("jobs-enabled-sw").is_some());
    assert!(rt.find("jobs-run-now-btn").is_some());
    assert!(rt.find("jobs-max-calls-in").is_some());
    assert!(rt.find("jobs-interval-in").is_some());
    assert!(rt.find("jobs-max-hour-in").is_some());
    assert!(rt.find("jobs-save-btn").is_some());
}

#[test]
fn phase4_agents_orchestrator_sandboxes_and_company_spaces_work() {
    let mut rt = boot_rt();
    rt.update(|s, _| s.navigate(Page::Agents));
    rt.frame(0.016);
    assert!(rt.find("agents-sidebar").is_some());
    // Default view is the All Agents Communication Board (view-only: NO send button!)
    assert!(rt.find("agents-board-stage").is_some());
    assert!(rt.find("agents-board-stream").is_some());
    assert!(rt.find("agents-board-readonly-bar").is_some());
    assert!(rt.find("agents-chat-send-btn").is_none(), "All Agents Board must not have a send button");
    assert!(rt.find("agent-card-finance").is_some());
    assert!(rt.find("agent-card-travel").is_some());

    // Switch shared board task
    click(&mut rt, "board-task-1");
    assert_eq!(rt.state.ac.selected_board_task, 1);

    // Filter sidebar categories & toggle agent automation switch in sidebar
    click(&mut rt, "agents-cat-personal");
    assert_eq!(rt.state.ac.agent_category, watchman_ui::state::AgentStudioCategory::Personal);
    assert!(rt.find("agent-card-travel").is_some());
    click(&mut rt, "agents-cat-all");

    // Click gear icon on Finance card -> opens right-pane Agent Settings with synced On/Off switch
    let before_auto = rt.state.ac.agent_automation_on.get("finance").copied().unwrap_or(true);
    click(&mut rt, "agent-settings-btn-finance");
    assert!(rt.find("agents-settings-stage").is_some());
    assert!(rt.find("agent-settings-auto-sw").is_some());
    click(&mut rt, "agent-settings-auto-sw");
    assert_eq!(
        rt.state.ac.agent_automation_on.get("finance").copied().unwrap_or(true),
        !before_auto
    );

    // Switch to Agent Chat tab -> Proxy-style composer (`+` mode, `?` help, voice, model, send)
    click(&mut rt, "agent-tab-chat");
    assert!(rt.find("agents-chat-stage").is_some());
    assert!(rt.find("agents-mode-btn").is_some());
    assert!(rt.find("agents-help-btn").is_some());
    assert!(rt.find("agents-chat-send-btn").is_some());
    click(&mut rt, "agents-chat-send-btn");
    assert!(rt.find("agents-coming-soon-card").is_some());
    assert!(rt.find("agents-coming-soon-dots").is_some());
    click(&mut rt, "agents-coming-soon-dismiss");
    assert!(rt.find("agents-coming-soon-card").is_none());

    // Clicking Create Agent shows Coming Soon with dot art
    click(&mut rt, "agents-create-btn");
    assert!(rt.find("agents-coming-soon-card").is_some());
    click(&mut rt, "agents-coming-soon-dismiss");

    rt.update(|s, _| s.navigate(Page::Company));
    rt.frame(0.016);
    assert!(rt.find("company-sidebar").is_some());
    assert!(rt.find("company-picker-btn").is_some());
    assert!(rt.find("company-board-stage").is_some());
    assert!(rt.find("company-board-stream").is_some());
    assert!(rt.find("company-ceo-badge").is_some());
    assert!(rt.find("company-dept-card-finance").is_some());
    assert!(rt.find("company-dept-card-marketing").is_some());

    // Switch active company via top dropdown
    click(&mut rt, "company-picker-btn");
    click(&mut rt, "company-opt-northstar-media");
    assert_eq!(rt.state.ac.selected_company_idx, 1);

    // Open Finance department Settings via sidebar gear & toggle synced automation + CEO gate
    let before_dept_auto = rt.state.ac.dept_automation_on.get("finance").copied().unwrap_or(true);
    click(&mut rt, "company-dept-settings-btn-finance");
    assert!(rt.find("company-dept-settings-stage").is_some());
    click(&mut rt, "company-settings-auto-sw");
    assert_eq!(
        rt.state.ac.dept_automation_on.get("finance").copied().unwrap_or(true),
        !before_dept_auto
    );
    assert!(rt.find("company-settings-ceo-sw").is_some());

    // Switch to Department Chat & trigger Coming Soon with interactive Company Dot Art
    click(&mut rt, "company-dept-tab-chat");
    assert!(rt.find("company-dept-chat-stage").is_some());
    assert!(rt.find("company-mode-btn").is_some());
    assert!(rt.find("company-help-btn").is_some());
    click(&mut rt, "company-dept-send-btn");
    assert!(rt.find("company-coming-soon-card").is_some());
    assert!(rt.find("company-coming-soon-dots").is_some());
    click(&mut rt, "company-coming-soon-dismiss");
    assert!(rt.find("company-coming-soon-card").is_none());
}

#[test]
fn phase5_chat_modes_multitab_browser_and_design_whiteboard_work() {
    let mut rt = boot_rt();

    // Unified UMA Chat (zero mode tabs!) + docked composer filters + drawers + inline Computer Use safety gate
    rt.update(|s, _| s.navigate(Page::Chat));
    rt.frame(0.016);
    assert!(rt.find("chat-mode-bar").is_none(), "UMA Chat must not have manual mode tabs");
    assert!(rt.find("uma-upload-btn").is_some());
    assert!(rt.find("uma-filter-dd-trigger").is_some());
    assert!(rt.find("uma-plus-btn").is_some());
    assert!(rt.find("uma-voice-help-btn").is_some());
    assert!(rt.find("uma-chat-model-trigger").is_some());
    assert!(rt.find("comp-handsfree").is_some());

    // Verify UMA Chat AI selector opens the full unified picker (isolated Chat keys: chat-prov-all, chat-prov-fav, Search)
    click(&mut rt, "uma-chat-model-trigger");
    assert!(rt.find("chat-prov-all").is_some());
    assert!(rt.find("chat-prov-fav").is_some());
    assert!(rt.find("chat-model-search-input").is_some());
    click(&mut rt, "uma-chat-model-trigger");

    // Open Assistant Controls slide-up drawer & Proactive Alerts drawer
    click(&mut rt, "uma-dock-controls");
    assert!(rt.find("uma-controls-drawer").is_some());
    click(&mut rt, "uma-dock-alerts");
    assert!(rt.find("uma-alerts-drawer").is_some());
    click(&mut rt, "uma-drawer-close");

    // Verify daily briefing card renders GreetingDotArt, Market Radar Charts, Weather, News, and Docs inline
    rt.update(|s, _| {
        s.uma.onboarding_dismissed = true;
        s.uma.feed_cards.push(watchman_ui::ActivityCardRecord {
            id: "brief-test-1".into(),
            kind: "watch".into(),
            connector: "briefing:morning".into(),
            status: "open".into(),
            title: "Morning Briefing".into(),
            body: String::new(),
            summary: Some("Markets higher overnight.".into()),
            recipient: Some("Uma".into()),
            contact_key: None,
            timestamp: Some("2026-12-21T08:00:00Z".into()),
            created_at_unix: 1_797_840_000,
            card_id: None,
            payload_sha256: None,
            action_id: None,
            undo_until_unix: None,
            url: None,
            meta: watchman_ui::parse_card_meta_json(
                r#"{
                    "executive_summary": "Tech leads; mild weather ahead.",
                    "charts": [
                        { "symbol": "NVDA", "name": "NVIDIA", "price": 148.2, "change_pct": 2.4 },
                        { "symbol": "BTC", "name": "Bitcoin", "price": 98400.0, "change_pct": -1.1, "asset_class": "crypto" }
                    ],
                    "weather": {
                        "location": "Austin, TX",
                        "temp_c": "21",
                        "feels_like_c": "20",
                        "condition": "Clear",
                        "humidity_pct": "45",
                        "wind_kmph": "11",
                        "hi_c": "25",
                        "lo_c": "14",
                        "uv_index": 5
                    },
                    "news": [
                        { "id": "n1", "title": "Rust GPU UI", "source": "TrendKia", "category": "AI & Dev", "sentiment": "positive", "summary": "Fast native UI." }
                    ],
                    "docs": [
                        { "id": "d1", "doc_type": "10-Q", "title": "NVDA Filing", "source": "SEC" }
                    ]
                }"#,
            ),
        });
    });
    rt.frame(0.016);
    assert!(rt.find("uma-today-channel-strip").is_some());
    assert!(rt.find("uma-greeting-brief-test-1").is_some());
    assert!(rt.find("uma-radar-box-brief-test-1").is_some());
    assert!(rt.find("uma-news-box-brief-test-1").is_some());
    assert!(rt.find("uma-docs-box-brief-test-1").is_some());

    // Inline Computer Use auto-routes inside SAME chat & shows Safety Gate banner for destructive actions
    rt.update(|s, _| {
        s.chat_input = rune::TextEdit::new("delete old files in Downloads folder");
        s.send_chat();
    });
    rt.frame(0.016);
    assert!(rt.find("chat-cu-confirm-banner").is_some());
    assert_eq!(rt.state.uma.cu_runs.len(), 1);
    click(&mut rt, "chat-cu-run-now");
    assert!(rt.find("chat-cu-confirm-banner").is_none());
    assert_eq!(rt.state.uma.cu_runs[0].status, watchman_ui::state::CuRunStatus::Verified);

    // Stream filter dropdown inside composer filters cleanly without leaving the chat
    click(&mut rt, "uma-filter-dd-trigger");
    click(&mut rt, "uma-filter-tasks");
    assert_eq!(rt.state.uma.stream_filter, watchman_ui::state::UmaStreamFilter::Tasks);
    click(&mut rt, "uma-filter-dd-trigger");
    click(&mut rt, "uma-filter-all");
    assert_eq!(rt.state.uma.stream_filter, watchman_ui::state::UmaStreamFilter::All);

    // Multi-tab Watchman Browser (Workspace Top-Bar tab)
    rt.update(|s, _| s.open_browser_in_top_bar(None));
    rt.frame(0.016);
    assert!(rt.find("ixs-home-page-browser-1").is_some());
    assert!(rt.find("btab-bar-browser-1").is_some());
    rt.update(|s, _| s.open_browser_in_top_bar(None));
    rt.frame(0.016);
    assert_eq!(rt.state.browser.tabs.len(), 2);
    click(&mut rt, "btab-dev-phone-browser-2");
    assert_eq!(
        rt.state.browser.find("browser-2").unwrap().device,
        watchman_ui::DeviceView::phone()
    );

    // Design Studio (1:1 DesignSidebar + InlineReferenceStrip + animated Coming Soon on button action)
    rt.update(|s, _| s.navigate(Page::Design));
    rt.frame(0.016);
    assert!(rt.find("design-sidebar").is_some());
    assert!(rt.find("design-studio-composer").is_some());
    assert!(rt.find("design-add-ref-tile").is_some());
    assert!(rt.find("design-mode-whiteboard-hdr").is_none());
    click(&mut rt, "studio-mod-video");
    assert_eq!(
        rt.state.studio.design_modality,
        watchman_ui::state::DesignModality::Video
    );
    click(&mut rt, "design-generate-btn");
    assert!(rt.state.notices.iter().any(|n| n.title == "Prompt required"));
    click(&mut rt, "design-sketch-btn");
    assert!(rt.find("design-sketch-modal-dialog").is_some());
    click(&mut rt, "design-sketch-cancel");
    assert!(rt.find("design-sketch-modal-dialog").is_none());
    rt.update(|s, _| s.studio.design_mode = watchman_ui::state::DesignMode::Whiteboard);
    rt.frame(0.016);
    assert!(rt.find("wb-canvas-stage").is_some());
    click(&mut rt, "wb-add-sticky");
    click(&mut rt, "wb-add-box");
    assert_eq!(rt.state.studio.wb_items.len(), 2);
    click(&mut rt, "wb-undo-btn");
    assert_eq!(rt.state.studio.wb_items.len(), 1);
}

#[test]
fn phase6_deep_settings_phones_qr_plugins_voice_archive_secrets_and_privacy_work() {
    let mut rt = boot_rt();

    // Phones & Devices 2-tab suite (Remote: Away from home + Cloud Box; Local: Wi-Fi QR + Paired Devices)
    rt.update(|s, _| s.open_settings(watchman_ui::state::SettingsSection::Phones));
    rt.frame(0.016);
    assert!(rt.find("phones-tab-remote").is_some());
    assert!(rt.find("phones-tab-local").is_some());
    assert!(rt.find("phones-relay-pair-btn").is_some());
    assert!(rt.find("phones-cb-create-btn").is_some());
    click(&mut rt, "phones-tab-local");
    assert!(rt.find("phones-local-enable-sw").is_some());
    assert!(rt.find("phones-qr-canvas").is_some());
    assert!(rt.find("phones-copy-lan").is_some());
    assert!(rt.find("phones-dev-add-btn").is_some());

    // Permissions 3-tab suite (All, Required, Optional + OS settings launchers)
    rt.update(|s, _| s.open_settings(watchman_ui::state::SettingsSection::Permissions));
    rt.frame(0.016);
    assert!(rt.find("perm-tab-all").is_some());
    assert!(rt.find("perm-tab-required").is_some());
    assert!(rt.find("perm-tab-optional").is_some());
    assert!(rt.find("perm-refresh-btn").is_some());
    assert!(rt.find("perm-row-documents").is_some());
    assert!(rt.find("perm-row-microphone").is_some());
    click(&mut rt, "perm-tab-required");
    assert!(rt.find("perm-panel-required").is_some());
    click(&mut rt, "perm-tab-optional");
    assert!(rt.find("perm-panel-optional").is_some());

    // Plugins integrity scanner
    rt.update(|s, _| s.open_settings(watchman_ui::state::SettingsSection::Plugins));
    rt.frame(0.016);
    assert!(rt.find("plugins-reload-btn").is_some());

    // Voice & Audio 4-tab suite (Models, Dictation Teach + Rustpotter Wake/Activity/Incu, Replies, Mode)
    rt.update(|s, _| s.open_settings(watchman_ui::state::SettingsSection::Voice));
    rt.frame(0.016);
    assert!(rt.find("voice-set-tab-models").is_some());
    assert!(rt.find("voice-gemini-tts-sw").is_some());
    click(&mut rt, "voice-set-tab-dictation");
    assert!(rt.find("voice-teach-open-btn").is_some());
    assert!(rt.find("rpw-tab-wake").is_some());
    assert!(rt.find("rpw-tab-voice_cmd").is_some());
    assert!(rt.find("rpw-tab-incu_shortcut").is_some());
    assert!(rt.find("rpw-train-wake-primary").is_some());
    click(&mut rt, "rpw-tab-voice_cmd");
    assert!(rt.find("rpw-train-cmd-stop").is_some());
    click(&mut rt, "rpw-tab-incu_shortcut");
    assert!(rt.find("rpw-train-incu-open-chrome").is_some());
    // Teach your voice modal + approve confirmation gate (use unique phrase & clean up)
    click(&mut rt, "voice-teach-open-btn");
    assert!(rt.find("teach-pick-stop").is_some());
    rt.update(|s, _| {
        s.voice_teach.personal_phrases.remove("approve");
        s.start_teach_command_action("approve");
        s.handle_teach_heard_transcript("greenlight now");
    });
    rt.frame(0.016);
    assert!(rt.find("teach-confirm-yes").is_some());
    click(&mut rt, "teach-confirm-yes");
    click(&mut rt, "teach-cmd-done-btn");
    click(&mut rt, "teach-list-done-btn");
    rt.update(|s, _| s.clear_taught_command_action(Some("approve")));
    // Mode tab (`BLK-01` owner decision): dead VRoid toggle removed; verify native 3D Uma Bust Size + Clip Sounds
    click(&mut rt, "voice-set-tab-mode");
    assert!(rt.find("voice-avk-vroid").is_none());
    assert!(rt.find("voice-clip-snd-sw").is_some());
    click(&mut rt, "voice-avsz-large");
    assert_eq!(rt.state.agent_sec.voice_prefs.avatar_size, "large");

    // Archive & Session Bundles
    rt.update(|s, _| s.open_settings(watchman_ui::state::SettingsSection::Archive));
    rt.frame(0.016);
    click(&mut rt, "archive-set-tab-conversations");
    assert!(rt.find("archive-export-bundle").is_some());

    // Project Secrets OS Keychain form
    rt.update(|s, _| s.open_settings(watchman_ui::state::SettingsSection::ProjectSecrets));
    rt.frame(0.016);
    assert!(rt.find("psec-save-btn").is_some());

    // Settings › Profile 4-tab suite (About, People, Payments, Privacy)
    rt.update(|s, _| s.open_settings(watchman_ui::state::SettingsSection::Profile));
    rt.frame(0.016);
    assert!(rt.find("profile-tab-about").is_some());
    assert!(rt.find("profile-tab-people").is_some());
    assert!(rt.find("profile-tab-payments").is_some());
    assert!(rt.find("profile-tab-privacy").is_some());
    assert!(rt.find("profile-name-in").is_some());
    assert!(rt.find("profile-save-btn").is_some());
    // Settings top bar Eye icon (`set-mask`) toggles global privacy masking on/off cleanly
    let masked_before = rt.state.mask_emails;
    click(&mut rt, "set-mask");
    assert_eq!(rt.state.mask_emails, !masked_before);
    click(&mut rt, "set-mask");
    assert_eq!(rt.state.mask_emails, masked_before);

    // People tab (WhatsApp / Email / X contacts + relationships)
    click(&mut rt, "profile-tab-people");
    assert!(rt.find("people-sync-btn").is_some());
    assert!(rt.find("people-filter-all").is_some());

    // Payments tab (Local Payment Cards/Links + Crypto Web3 wallets)
    click(&mut rt, "profile-tab-payments");
    assert!(rt.find("pay-card-add-btn").is_some());
    assert!(rt.find("crypto-auto-push-sw").is_some());
    assert!(rt.find("crypto-wallet-add-btn").is_some());

    // Privacy tab (Cloud Privacy Shield + Tokenize/Detokenize + Personal Vault)
    click(&mut rt, "profile-tab-privacy");
    assert!(rt.find("privacy-master-sw").is_some());
    assert!(rt.find("privacy-contacts-sw").is_some());
    assert!(rt.find("privacy-tok-btn").is_some());
    assert!(rt.find("privacy-detok-btn").is_some());
    assert!(rt.find("vault-add-btn").is_some());
}

#[test]
fn phase7_quick_composer_live_stage_explain_deck_and_tray_menu_work() {
    let mut rt = boot_rt();

    // Quick Composer Spotlight dispatch to session
    rt.update(|s, _| {
        s.open_quick_composer();
        s.phase7.quick_prompt = TextEdit::new("Ship release build");
    });
    rt.frame(0.016);
    assert!(rt.find("qc-send-session-btn").is_some());
    assert!(rt.find("qc-save-note-btn").is_some());
    assert!(rt.find("qc-capture-btn").is_some());
    click(&mut rt, "qc-send-session-btn");
    assert!(!rt.state.phase7.quick_composer_open);
    assert_eq!(rt.state.page, Page::Workspace);
    assert!(
        rt.state
            .sessions
            .first()
            .is_some_and(|s| s.turns.iter().any(|t| t.user_prompt == "Ship release build"))
            || rt.state.session_input.text == "Ship release build",
        "Quick Composer must dispatch or stage the prompt into Workspace session"
    );

    // Live Stage & Explain Deck walkthrough
    rt.update(|s, _| s.open_live_stage(watchman_ui::state::LiveOverlayTab::LiveStage));
    rt.frame(0.016);
    assert!(rt.find("live-capture-frame-btn").is_some());
    click(&mut rt, "live-tab-explain");
    assert!(rt.find("explain-deck-body").is_some());
    assert_eq!(rt.state.phase7.explain_slide, 0);
    click(&mut rt, "explain-next-btn");
    assert_eq!(rt.state.phase7.explain_slide, 1);
    click(&mut rt, "live-modal-close");
    assert!(!rt.state.phase7.live_modal_open);

    // Tray & App Menu cross-platform command dispatchers
    rt.update(|s, _| {
        assert!(s.dispatch_app_menu_id("toggle-rail"));
        assert!(s.dispatch_tray_action(watchman_ui::TrayAction::OpenSettings).is_none());
        assert!(s.settings_open);
    });
}

#[test]
fn phase8_dna_keybindings_drag_whiteboard_globe_minibar_air_and_voice_stage_work() {
    let mut rt = boot_rt();

    // 1. Settings › DNA (3D Double Helix, Segmented Contacts + WhatsApp Country-Code Fixer, Agent Playbook & Outreach, Company, Policy)
    rt.update(|s, _| {
        s.dna.snapshot.dna_relationships.push(watchman_ui::DnaRelationshipRecord {
            contact_id: "wa-1".into(),
            display_name: "Mom".into(),
            relation: "mother".into(),
            tier: "vip".into(),
            channels: [("whatsapp".into(), "9876543210".into())].into_iter().collect(),
            ..Default::default()
        });
        s.dna.default_dial_code = "+91".into();
        s.open_settings(watchman_ui::state::SettingsSection::Dna);
    });
    rt.frame(0.016);
    assert!(rt.find("dna-tab-user").is_some());
    assert!(rt.find("dna-tab-agent").is_some());
    assert!(rt.find("dna-tab-company").is_some());
    assert!(rt.find("dna-tab-policy").is_some());
    assert!(rt.find("dna-helix-3d-canvas").is_some());
    assert!(rt.find("dna-observe-btn").is_some());

    // Switch to User › Contacts tab -> verify Family tab + WhatsApp country code fixer
    click(&mut rt, "dna-user-sub-contacts");
    assert!(rt.find("dna-ccat-family").is_some());
    assert!(rt.find("dna-ccat-business").is_some());
    assert!(rt.find("dna-wa-fix-all-btn").is_some());
    assert!(rt.find("dna-wa-fix-wa-1").is_some());
    click(&mut rt, "dna-wa-fix-wa-1");
    assert_eq!(
        rt.state.dna.snapshot.dna_relationships[0].channels.get("whatsapp").map(String::as_str),
        Some("+919876543210")
    );

    // Switch to Agent › Playbook & Soul and Outreach & Leads
    click(&mut rt, "dna-tab-agent");
    assert!(rt.find("dna-soul-save-btn").is_some());
    assert!(rt.find("dna-ai-new-rule-btn").is_some());
    click(&mut rt, "dna-agent-sub-outreach");
    assert!(rt.find("dna-outreach-hb-btn").is_some());
    assert!(rt.find("dna-outreach-save-btn").is_some());
    assert!(rt.find("dna-outreach-find-btn").is_some());

    // Company & Policy tabs
    click(&mut rt, "dna-tab-company");
    assert!(rt.find("dna-panel-company").is_some());
    click(&mut rt, "dna-tab-policy");
    assert!(rt.find("dna-grant-save-btn").is_some());
    assert!(rt.find("dna-audit-allowed").is_some());

    rt.update(|s, _| s.open_settings(watchman_ui::state::SettingsSection::Keybindings));
    rt.frame(0.016);
    assert!(rt.find("kb-tab-all").is_some());
    assert!(rt.find("kb-tab-app").is_some());
    assert!(rt.find("kb-tab-workspace").is_some());
    assert!(rt.find("kb-tab-modified").is_some());
    assert!(rt.find("kb-reset-all").is_some());
    click(&mut rt, "kb-edit-quick-search");
    assert!(rt.find("kb-save-btn").is_some());
    click(&mut rt, "kb-cancel-btn");
    click(&mut rt, "kb-tab-workspace");
    assert!(rt.find("kb-panel-workspace").is_some());

    // General 4-tab settings (Text Neumorphism Soft drag bar, Alerts voice dropdowns + Try, Workspace, About)
    rt.update(|s, _| s.open_settings(watchman_ui::state::SettingsSection::General));
    rt.frame(0.016);
    assert!(rt.find("general-tab-text").is_some());
    assert!(rt.find("general-tab-alerts").is_some());
    assert!(rt.find("general-tab-workspace").is_some());
    assert!(rt.find("general-tab-about").is_some());
    assert!(rt.find("sl-font-size").is_some());
    assert!(rt.find("sl-font-size-neu-well").is_some());
    assert!(rt.find("sl-font-size-neu-thumb").is_some());

    // Switch to Alerts tab -> 2 voice dropdowns + Try button + 3 switches
    click(&mut rt, "general-tab-alerts");
    assert!(rt.find("sw-sounds").is_some());
    assert!(rt.find("sw-notifs").is_some());
    assert!(rt.find("sw-notify-voice").is_some());
    assert!(rt.find("general-notify-source-btn").is_some());
    assert!(rt.find("general-notify-voice-btn").is_some());
    assert!(rt.find("general-notify-try").is_some());

    // Switch to Workspace tab -> File tabs, Tab animations, Notes, Autosave, Quick composer, Working agents, Autostart, Minimize to bar (NO Gestures!)
    click(&mut rt, "general-tab-workspace");
    assert!(rt.find("ft-replace").is_some());
    assert!(rt.find("ft-new").is_some());
    assert!(rt.find("sw-autosave").is_some());
    assert!(rt.find("sw-autostart").is_some());
    assert!(rt.find("sw-min-bar").is_some());
    assert!(rt.find("gestures-enable-sw").is_none());

    // Switch to About tab -> Version + What's new + Check for updates + Social links + Disconnect & Uninstall Preview
    click(&mut rt, "general-tab-about");
    assert!(rt.find("general-whats-new").is_some());
    assert!(rt.find("general-check-updates").is_some());
    assert!(rt.find("general-social-website").is_some());
    assert!(rt.find("general-uninstall-preview").is_some());
    click(&mut rt, "general-uninstall-preview");
    assert!(rt.find("general-uninstall-report").is_some());

    // Air Menu toggle still works cleanly via keyboard/MiniBar
    rt.update(|s, _| s.toggle_spatial_air_hud());
    assert!(rt.state.phase7.air_menu_open);
    assert!(rt.state.phase7.minibar_open);
    rt.update(|s, _| s.toggle_spatial_air_hud());
    assert!(!rt.state.phase7.air_menu_open);

    // Expressive Voice Stage modal
    rt.update(|s, _| s.phase7.voice_stage_open = true);
    rt.frame(0.016);
    assert!(rt.find("voice-avatar-stage-canvas").is_some());
    click(&mut rt, "vstage-char-2");
    assert_eq!(rt.state.deep.selected_voice_char, 2);
    click(&mut rt, "vstage-close-btn");
    assert!(!rt.state.phase7.voice_stage_open);

    // Memory › 3D Layer-Trunk Knowledge Graph Atlas
    rt.update(|s, _| {
        s.mem.raw_graph = watchman_ui::RawMemoryGraph {
            nodes: vec![
                watchman_ui::RawMemoryNode {
                    id: "trunk".into(),
                    kind: "Project".into(),
                    title: "watchman".into(),
                    space: "proj:watchman".into(),
                    space_kind: "project".into(),
                    ts: 1_700_000_000,
                },
                watchman_ui::RawMemoryNode {
                    id: "leaf".into(),
                    kind: "File".into(),
                    title: "src/main.rs".into(),
                    space: "proj:watchman".into(),
                    space_kind: "project".into(),
                    ts: 1_700_005_000,
                },
            ],
            edges: vec![watchman_ui::RawMemoryEdge {
                from: "trunk".into(),
                to: "leaf".into(),
                kind: "contains".into(),
                weight: 1.0,
            }],
        };
        s.mem.graph_space = "proj:watchman".into();
        s.navigate(Page::Memory);
    });
    rt.frame(0.016);
    click(&mut rt, "mem-tab-graph");
    click(&mut rt, "mem-layout-3d");
    assert!(rt.find("mem-graph-3d-stage").is_some());
    assert!(rt.state.mem.atlas_auto_orbit);
    click(&mut rt, "atlas-orbit-toggle");
    assert!(!rt.state.mem.atlas_auto_orbit);

    // Whiteboard Pen draw mode toggle
    rt.update(|s, _| {
        s.navigate(Page::Design);
        s.studio.design_mode = watchman_ui::state::DesignMode::Whiteboard;
    });
    rt.frame(0.016);
    click(&mut rt, "wb-draw-toggle");
    assert!(rt.state.studio.wb_draw_mode);
}

#[test]
fn phase9_floating_minibar_and_spatial_air_hud_windows_work() {
    // 1. Clicking TitleBar minimize with `minimize_to_bar == true` enters floating MiniBar mode
    let mut main_rt = boot_rt();
    assert!(main_rt.state.minimize_to_bar);
    assert!(!main_rt.state.phase7.minibar_open);
    click(&mut main_rt, "win-min");
    assert!(main_rt.state.phase7.minibar_open);
    assert!(main_rt.state.phase7.main_hidden_to_bar);

    // 2. Standalone transparent Floating MiniBar window view
    let mut mb_state = WatchmanState::default();
    mb_state.phase7.minibar_open = true;
    mb_state.phase7.main_hidden_to_bar = true;
    let mut mb_rt = Runtime::new(
        mb_state,
        watchman_ui::shell::minibar::standalone_view,
        (440.0, 210.0),
        Env::new(true, 1.0),
    );
    mb_rt.frame(0.0);
    assert!(mb_rt.find("minibar-drag-grip").is_some());
    assert!(mb_rt.find("minibar-restore-body").is_some());
    assert!(mb_rt.find("minibar-pet-toggle").is_some());
    assert!(mb_rt.find("minibar-mic-toggle").is_some());
    assert!(mb_rt.find("minibar-air-toggle").is_some());
    assert!(mb_rt.find("minibar-blob-3d").is_none());
    assert!(mb_rt.find("minibar-air-pause").is_none());

    // Click Mic on MiniBar -> activates Voice Mode with 3D Blob standing ON TOP of the MiniBar!
    click(&mut mb_rt, "minibar-mic-toggle");
    assert!(mb_rt.state.phase7.bar_voice_active);
    assert!(mb_rt.find("minibar-blob-3d").is_some());
    assert!(mb_rt.find("minibar-voice-end").is_some());

    // Toggle Air Menu from MiniBar -> blob moves off MiniBar into Air Menu (only ONE blob on screen!)
    click(&mut mb_rt, "minibar-air-toggle");
    assert!(mb_rt.state.phase7.air_menu_open);
    assert!(mb_rt.find("minibar-blob-3d").is_none());
    assert!(mb_rt.find("minibar-air-pause").is_some());
    assert!(mb_rt.find("minibar-air-customize").is_some());
    assert!(mb_rt.find("minibar-air-close").is_some());

    // Closing Air Menu returns the 3D Blob cleanly onto the MiniBar while Voice Mode stays ON!
    click(&mut mb_rt, "minibar-air-close");
    assert!(!mb_rt.state.phase7.air_menu_open);
    assert!(mb_rt.find("minibar-blob-3d").is_some());

    // Clicking MiniBar brand body restores Watchman and closes MiniBar & Voice Mode
    click(&mut mb_rt, "minibar-restore-body");
    assert!(!mb_rt.state.phase7.minibar_open);
    assert!(!mb_rt.state.phase7.bar_voice_active);
    assert!(!mb_rt.state.phase7.main_hidden_to_bar);
    assert!(!mb_rt.state.phase7.air_menu_open);

    // 3. Standalone full-screen Watchman AI Desktop (replaces old circular Air Menu):
    // 6 resizable/swappable monochrome glass neumorphic panels + animated Watchman relief mask
    // + 3D AI Companion Orb + top search bar + bottom floating glass dock!
    let mut air_state = WatchmanState::default();
    air_state.phase7.air_menu_open = true;
    air_state.phase7.air_blob_entered = true;
    air_state.phase7.minibar_open = true;
    let mut air_rt = Runtime::new(
        air_state,
        watchman_ui::shell::air_menu::standalone_view,
        (1440.0, 900.0),
        Env::new(false, 1.0),
    );
    air_rt.frame(0.0);
    for k in [
        "air-desktop-root", "air-desktop-grid", "air-panel-markets-0", "air-panel-news-1",
        "air-panel-workspace-2", "air-panel-games-3", "air-panel-inbox-4",
        "air-panel-companion-5", "spatial-blob-3d", "air-bottom-dock",
    ] {
        assert!(air_rt.find(k).is_some(), "missing {k}");
    }
    // Footer switches ONLY the Center Main Page without moving other boxes
    click(&mut air_rt, "air-dock-page-2");
    assert_eq!(air_rt.state.phase7.air_desktop.workspace_tab, 2);
    assert_eq!(air_rt.state.phase7.air_desktop.slots, watchman_ui::shell::air_desktop::AirDesktopPanel::DEFAULT_SLOTS);
    // Enlarge Center button widens center & slides side columns compact (horizontal only)
    click(&mut air_rt, "air-expand-2");
    assert!(air_rt.state.phase7.air_desktop.center_expanded);
    let (l_exp, c_exp, r_exp) = air_rt.state.phase7.air_desktop.effective_col_shares();
    assert!(c_exp > 0.60 && l_exp < 0.20 && r_exp < 0.20);
    // Swap Markets panel (slot 0) with Workspace (slot 2) via its `⋯` swap menu
    click(&mut air_rt, "air-menu-btn-0");
    assert!(air_rt.find("air-shift-bar-0").is_some());
    click(&mut air_rt, "air-swap-0-to-2");
    assert!(air_rt.find("air-panel-markets-2").is_some());
    assert!(air_rt.find("air-panel-workspace-0").is_some());

    // Voice command: "reset layout" restores default 6-panel arrangement
    air_rt.update(|s, tx| s.handle_spatial_voice_command("reset layout", tx));
    air_rt.frame(0.016);
    assert!(!air_rt.state.phase7.air_desktop.center_expanded);
    assert!(air_rt.find("air-panel-workspace-2").is_some());
    assert!(air_rt.find("air-panel-markets-0").is_some());

    // Voice command: "open chat, yes" still launches Watchman Chat cleanly
    air_rt.update(|s, tx| s.handle_spatial_voice_command("open chat, yes", tx));
    air_rt.frame(0.016);
    assert!(!air_rt.state.phase7.air_menu_open);
    assert!(!air_rt.state.phase7.minibar_open);
    assert_eq!(air_rt.state.page, Page::Chat);
}

#[test]
fn phase10_all_eleven_agent_section_settings_tabs_and_apis_work() {
    use watchman_ui::state::SettingsSection;
    let mut rt = boot_rt();

    // 1. Agents (ALL 8 exact tabs from AgentsSettings.tsx — seed signed-in CLI so real-availability UI renders live controls)
    rt.update(|s, _| {
        s.engine.agents.push(watchman_ui::AgentProviderInfo { name: "claude".into(), label: "Claude Code".into(), installed: true, is_api: false, models: vec![] }); s.providers.snapshot.identities.insert("claude:default".into(), watchman_ui::AccountIdentity { signed_in: true, ..Default::default() });
        s.open_settings(SettingsSection::Agents);
    });
    rt.frame(0.016);
    assert!(rt.find("agents-set-tab-sessions").is_some());
    assert!(rt.find("ag-hb-fallback-in").is_some());
    assert!(rt.find("orch-refresh").is_some());
    click(&mut rt, "agents-set-tab-limits");
    assert!(rt.find("incode-max-tokens").is_some());
    assert!(rt.find("incode-sub-max-tokens").is_some());
    assert!(rt.find("chat-max-tokens").is_some());
    assert!(rt.find("incode-cli-fold").is_some());
    click(&mut rt, "agents-set-tab-helpers");
    assert!(rt.find("ag-sub-enable-sw").is_some());
    assert!(rt.find("ag-sub-cli-dd-btn").is_some());
    assert!(rt.find("ag-btw-cli-dd-btn").is_some());
    // Open Subagent provider dropdown and verify all CLI + API providers + Manthan are present
    click(&mut rt, "ag-sub-cli-dd-btn");
    for api_id in [
        "claude",
        "local",
        "api:gemini",
        "api:openai",
        "api:openrouter",
        "api:anthropic",
        "api:zai",
        "api:fal",
        "api:runware",
        "api:atlascloud",
        "manthan",
    ] {
        assert!(
            rt.find(&format!("ag-sub-cli-dd-opt-{api_id}")).is_some(),
            "missing subagent provider option {api_id}"
        );
    }
    // Select Anthropic API provider and verify quick "Add API key" action appears
    rt.update(|s, _| {
        s.agents_full.open_dd = None;
        s.agents_full.sub_cli_tab = "api:anthropic".into();
    });
    rt.frame(0.016);
    assert!(rt.find("ag-sub-open-prov").is_some());
    rt.update(|s, _| s.agents_full.sub_cli_tab = "claude".into());
    rt.frame(0.016);
    // Verify BTW provider dropdown also exposes all API providers
    click(&mut rt, "ag-btw-cli-dd-btn");
    assert!(rt.find("ag-btw-cli-dd-opt-api:openrouter").is_some());
    assert!(rt.find("ag-btw-cli-dd-opt-manthan").is_some());
    rt.update(|s, _| s.agents_full.open_dd = None);
    rt.frame(0.016);
    click(&mut rt, "agents-set-tab-models");
    assert!(rt.find("ag-models-read-now").is_some());
    assert!(rt.find("ag-mview-catalog").is_some());
    assert!(rt.find("ag-mview-benchmark").is_some());
    click(&mut rt, "ag-mview-benchmark");
    assert!(rt.find("ag-models-benchmark-view").is_some());
    assert!(rt.find("ag-bench-health-btn").is_some());
    click(&mut rt, "ag-mview-catalog");
    click(&mut rt, "agents-set-tab-background");
    assert!(rt.find("agents-set-panel-background").is_some());
    assert!(rt.find("ag-bg-cli-dd-btn").is_some());
    click(&mut rt, "agents-set-tab-orchestrator");
    assert!(rt.find("ag-orch-lead-dd-btn").is_some());
    assert!(rt.find("ag-auto-wt-sw").is_some());
    click(&mut rt, "agents-set-tab-identity");
    assert!(rt.find("wag-idp-client").is_some());
    assert!(rt.find("wag-idp-add-btn").is_some());
    assert!(rt.find("wag-issue-btn").is_some());
    click(&mut rt, "agents-set-tab-coverage");
    assert!(rt.find("agents-set-panel-coverage").is_some());

    // 2. Chat (ALL 7 exact tabs from SettingsChatPage.tsx)
    rt.update(|s, _| s.open_settings(SettingsSection::Chat));
    rt.frame(0.016);
    assert!(rt.find("chat-set-tab-transcript").is_some());
    assert!(rt.find("chat-anchor-sw").is_some());
    click(&mut rt, "chat-set-tab-chat");
    assert!(rt.find("chat-tools-sw").is_some());
    click(&mut rt, "chat-set-tab-composer");
    assert!(rt.find("chat-fu-auto").is_some());
    click(&mut rt, "chat-set-tab-editor");
    assert!(rt.find("chat-fmt-sw").is_some());
    click(&mut rt, "chat-set-tab-extras");
    assert!(rt.find("chat-minipet-btn-sw").is_some());
    assert!(rt.find("chat-minigrip-sw").is_some());
    assert!(rt.find("note-save").is_some());
    click(&mut rt, "chat-set-tab-browser");
    assert!(rt.find("chat-bsnap-sw").is_some());
    assert!(rt.find("chat-browser-kinds-in").is_some());
    assert!(rt.find("chat-browser-devurl-in").is_some());
    assert!(rt.find("chat-browser-kinds-save").is_some());
    assert!(rt.find("chat-browser-devurl-save").is_some());
    click(&mut rt, "chat-set-tab-logs");
    assert!(rt.find("chat-cap-en-sw").is_some());

    // 3. Design (4 tabs)
    rt.update(|s, _| s.open_settings(SettingsSection::Design));
    rt.frame(0.016);
    assert!(rt.find("design-set-tab-director").is_some());
    click(&mut rt, "design-set-tab-image");
    assert!(rt.find("design-set-panel-image").is_some());
    click(&mut rt, "design-set-tab-video");
    assert!(rt.find("design-set-panel-video").is_some());
    click(&mut rt, "design-set-tab-other");
    assert!(rt.find("design-add-custom-btn").is_some());

    // 4. Research (3 tabs)
    rt.update(|s, _| s.open_settings(SettingsSection::Research));
    rt.frame(0.016);
    assert!(rt.find("res-set-tab-model").is_some());
    assert!(rt.find("res-run-btn").is_some());
    click(&mut rt, "res-set-tab-sources");
    assert!(rt.find("res-src-markets").is_some());
    click(&mut rt, "res-set-tab-reach");
    assert!(rt.find("res-key-save-btn").is_some());

    // 5. Voice (4 tabs + Microphone readiness + scrollable Teach your voice modal)
    rt.update(|s, _| s.open_settings(SettingsSection::Voice));
    rt.frame(0.016);
    assert!(rt.find("voice-set-tab-models").is_some());
    assert!(rt.find("voice-mic-check-btn").is_some());
    click(&mut rt, "voice-set-tab-dictation");
    click(&mut rt, "voice-teach-open-btn");
    assert!(rt.find("teach-cmd-scroll-box").is_some());
    assert!(rt.find("teach-list-done-btn").is_some());
    click(&mut rt, "teach-list-done-btn");
    click(&mut rt, "voice-set-tab-replies");
    assert!(rt.find("voice-try-btn").is_some());

    // 6. Local Models (3 tabs)
    rt.update(|s, _| s.open_settings(SettingsSection::LocalModels));
    rt.frame(0.016);
    assert!(rt.find("local-set-tab-status").is_some());
    assert!(rt.find("models-replan-btn").is_some());
    click(&mut rt, "local-set-tab-catalog");
    assert!(rt.find("local-llm-run-btn").is_some());
    click(&mut rt, "local-set-tab-storage");
    assert!(rt.find("local-open-folder-btn").is_some());

    // 7. Providers (4 unified icon tabs)
    rt.update(|s, _| s.open_settings(SettingsSection::Providers));
    rt.frame(0.016);
    assert!(rt.find("prov-tab-accounts").is_some());
    assert!(rt.find("prov-tab-clis").is_some());
    assert!(rt.find("prov-tab-keys").is_some());
    assert!(rt.find("prov-tab-hooks").is_some());

    // 8. Skills (3 tabs)
    rt.update(|s, _| s.open_settings(SettingsSection::Skills));
    rt.frame(0.016);
    assert!(rt.find("skills-set-tab-installed").is_some());
    assert!(rt.find("skills-refresh").is_some());
    click(&mut rt, "skills-set-tab-create");
    assert!(rt.find("skill-create-submit").is_some());
    click(&mut rt, "skills-set-tab-tasks");
    assert!(rt.find("skill-task-create-btn").is_some());

    // 9. Plugins (3 tabs)
    rt.update(|s, _| s.open_settings(SettingsSection::Plugins));
    rt.frame(0.016);
    assert!(rt.find("plugins-set-tab-plugins").is_some());
    assert!(rt.find("plugins-reload-btn").is_some());
    click(&mut rt, "plugins-set-tab-auth");
    assert!(rt.find("pauth-save-btn").is_some());
    click(&mut rt, "plugins-set-tab-sources");
    assert!(rt.find("plugins-set-panel-sources").is_some());

    // 10. Guards (3 tabs + Remembered Approvals gate dropdown)
    rt.update(|s, _| s.open_settings(SettingsSection::Guards));
    rt.frame(0.016);
    assert!(rt.find("guards-set-tab-checks").is_some());
    assert!(rt.find("insi-run-btn").is_some());
    assert!(rt.find("guard-autopilot-sw").is_some());
    click(&mut rt, "guards-set-tab-approvals");
    assert!(rt.find("guard-app-add-btn").is_some());
    assert!(rt.find("guard-app-gate-dd-btn").is_some());
    click(&mut rt, "guard-app-gate-dd-btn");
    for gate in [
        "*",
        "comment_gate",
        "style_gate",
        "docs_gate",
        "project_layout",
        "commit_gate",
    ] {
        assert!(
            rt.find(&format!("guard-app-gate-dd-opt-{gate}")).is_some(),
            "missing guard approval gate option {gate}"
        );
    }
    rt.update(|s, _| s.agent_sec.approval_gate_dd_open = false);
    rt.frame(0.016);
    click(&mut rt, "guards-set-tab-auditor");
    assert!(rt.find("guard-secret-scan-btn").is_some());

    // 11. Rules (3 tabs + Eye view + Edit + Remove)
    rt.update(|s, _| {
        s.agent_sec.rules_list = vec![watchman_ui::RuleFullRecord {
            id: "r-long".into(),
            text: "GLOBAL RULE 22 — Always verify right-side buttons stay strictly inside glass cards on every screen size with zero text overflow [always] [on: git_commit, git_push]".into(),
            always: true,
            actions: vec!["git_commit".into(), "git_push".into()],
        }];
        s.open_settings(SettingsSection::Rules);
    });
    rt.frame(0.016);
    assert!(rt.find("rules-set-tab-active").is_some());
    assert!(rt.find("rule-view-r-long").is_some());
    assert!(rt.find("rule-edit-r-long").is_some());
    assert!(rt.find("rule-del-r-long").is_some());
    assert!(rt.find("rule-save-btn").is_some());
    click(&mut rt, "rule-view-r-long");
    assert!(rt.find("rule-view-panel").is_some());
    assert!(rt.find("rule-panel-edit-btn").is_some());
    assert!(rt.find("rule-panel-remove-btn").is_some());
    click(&mut rt, "rule-panel-edit-btn");
    assert!(rt.find("rule-edit-draft-in").is_some());
    assert!(rt.find("rule-ed-act-git_commit").is_some());
    assert!(rt.find("rule-edit-save-btn").is_some());
    click(&mut rt, "rules-set-tab-add");
    assert!(rt.find("rule-always-sw").is_some());
    assert!(rt.find("rule-add-act-git_commit").is_some());
    click(&mut rt, "rules-set-tab-test");
    assert!(rt.find("rule-test-run-btn").is_some());
}

fn assert_in_bounds(rt: &Runtime<WatchmanState>, key: &str, win_w: f32) {
    let (rect, _) = rt
        .presented(key)
        .unwrap_or_else(|| panic!("expected presented bounds for '{key}'"));
    let right = rect[0] + rect[2];
    assert!(
        rect[0] >= 0.0 && rect[2] > 0.0 && rect[3] > 0.0 && right <= win_w - 4.0,
        "element '{key}' clipped or out of bounds at win_w={win_w}: rect={rect:?} (right={right})"
    );
}

#[test]
fn phase11_no_right_edge_button_clipping_across_all_settings_pages() {
    use watchman_ui::state::SettingsSection;
    let win_w = 1080.0;
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (win_w, 800.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    // Seed long real-world records to stress-test truncation & right-edge layout
    rt.update(|s, _| {
        s.engine.agents.push(watchman_ui::AgentProviderInfo { name: "claude".into(), label: "Claude Code".into(), installed: true, is_api: false, models: vec![] }); s.providers.snapshot.identities.insert("claude:default".into(), watchman_ui::AccountIdentity { signed_in: true, ..Default::default() });
        s.agents_full.wag.issuer = "https://auth.incord.enterprise.example.com/v1/memory/wag/issuer/organization-primary".into();
        s.agents_full.wag.jwks_url = "https://auth.incord.enterprise.example.com/.well-known/jwks.json?tenant=primary".into();
        s.agent_sec.rules_list = vec![watchman_ui::RuleFullRecord {
            id: "r1".into(),
            text: "GLOBAL RULE 99 — Never allow very long working rule headings or body paragraphs to push the Eye view, Edit, or Remove buttons past the right border of the settings card [always] [on: git_commit, git_push]".into(),
            always: true,
            actions: vec!["git_commit".into(), "git_push".into()],
        }];
        s.agent_sec.skills_list = vec![watchman_ui::SkillFullRecord {
            name: "very-long-workspace-architecture-auditor-skill-name".into(),
            description: "Performs exhaustive multi-pass architectural reviews across Rust crates and verifies zero regressions.".into(),
            category: "engineering".into(),
            path: "D:/Projects/Watchman-RUST/.skills/very-long-workspace-architecture-auditor-skill-name/SKILL.md".into(),
            enabled: true,
        }];
        s.agent_sec.local_models.restart_needed = true;
        s.agent_sec.local_models.slots = vec![watchman_ui::LocalModelSlotRecord {
            id: "speech".into(),
            name: "Speech to text (Fast)".into(),
            kind: "fast".into(),
            state: "downloading".into(),
            detail: "Installed: not installed · Offered: 120 MB download, 310 MB on disk".into(),
            percent: Some(62),
        }];
    });

    // 1. Agents (all 8 tabs + Refresh + Helpers/Background/Orchestrator dropdowns + WAG buttons)
    rt.update(|s, _| s.open_settings(SettingsSection::Agents));
    rt.frame(0.016);
    assert_in_bounds(&rt, "orch-refresh", win_w);
    assert_in_bounds(&rt, "ag-hb-fallback-save", win_w);
    click(&mut rt, "agents-set-tab-helpers");
    assert_in_bounds(&rt, "ag-sub-limit-dd-btn", win_w);
    assert_in_bounds(&rt, "ag-sub-cli-dd-btn", win_w);
    assert_in_bounds(&rt, "ag-btw-cli-dd-btn", win_w);
    assert_in_bounds(&rt, "ag-btw-effort-dd-btn", win_w);
    click(&mut rt, "agents-set-tab-models");
    assert_in_bounds(&rt, "ag-models-read-now", win_w);
    click(&mut rt, "agents-set-tab-background");
    assert_in_bounds(&rt, "ag-bg-cli-dd-btn", win_w);
    assert_in_bounds(&rt, "ag-bg-local-e-btn", win_w);
    assert_in_bounds(&rt, "ag-job-prx-e-btn", win_w);
    click(&mut rt, "agents-set-tab-orchestrator");
    assert_in_bounds(&rt, "ag-orch-lead-dd-btn", win_w);
    assert_in_bounds(&rt, "ag-or-bld-e-btn", win_w);
    assert_in_bounds(&rt, "ag-or-rdr-e-btn", win_w);
    click(&mut rt, "agents-set-tab-identity");
    assert_in_bounds(&rt, "wag-copy-iss", win_w);
    assert_in_bounds(&rt, "wag-copy-jwks", win_w);
    assert_in_bounds(&rt, "wag-rotate-btn", win_w);
    assert_in_bounds(&rt, "wag-idp-add-btn", win_w);
    assert_in_bounds(&rt, "wag-issue-btn", win_w);

    // 2. Chat (all 7 tabs + extras note save)
    rt.update(|s, _| s.open_settings(SettingsSection::Chat));
    rt.frame(0.016);
    assert_in_bounds(&rt, "chat-set-tab-logs", win_w);
    click(&mut rt, "chat-set-tab-extras");
    assert_in_bounds(&rt, "note-save", win_w);

    // 3. Design (4 tabs + Refresh + Add model)
    rt.update(|s, _| s.open_settings(SettingsSection::Design));
    rt.frame(0.016);
    assert_in_bounds(&rt, "design-refresh-models", win_w);
    click(&mut rt, "design-set-tab-other");
    assert_in_bounds(&rt, "design-add-custom-btn", win_w);

    // 4. Research (Model + Reach & keys)
    rt.update(|s, _| s.open_settings(SettingsSection::Research));
    rt.frame(0.016);
    assert_in_bounds(&rt, "res-prov-dd-btn", win_w);
    assert_in_bounds(&rt, "res-run-btn", win_w);
    click(&mut rt, "res-set-tab-reach");
    assert_in_bounds(&rt, "res-key-clear-btn", win_w);

    // 4.5. Voice (Dictation Teach + Rustpotter Wake / Activity / Incu tabs bounds)
    rt.update(|s, _| s.open_settings(SettingsSection::Voice));
    rt.frame(0.016);
    click(&mut rt, "voice-set-tab-dictation");
    assert_in_bounds(&rt, "voice-teach-open-btn", win_w);
    assert_in_bounds(&rt, "rpw-refresh-btn", win_w);
    assert_in_bounds(&rt, "rpw-tab-incu_shortcut", win_w);
    assert_in_bounds(&rt, "rpw-train-wake-primary", win_w);
    click(&mut rt, "rpw-tab-voice_cmd");
    assert_in_bounds(&rt, "rpw-train-cmd-stop", win_w);
    click(&mut rt, "rpw-tab-incu_shortcut");
    assert_in_bounds(&rt, "rpw-train-incu-open-chrome", win_w);

    // 5. Local Models (Restart + Speech Fast/Small/Both + Replan + Catalog Run)
    rt.update(|s, _| s.open_settings(SettingsSection::LocalModels));
    rt.frame(0.016);
    assert_in_bounds(&rt, "local-refresh-btn", win_w);
    assert_in_bounds(&rt, "local-restart-engine-btn", win_w);
    assert_in_bounds(&rt, "local-speech-both", win_w);
    assert_in_bounds(&rt, "models-replan-btn", win_w);
    click(&mut rt, "local-set-tab-catalog");
    assert_in_bounds(&rt, "local-llm-run-btn", win_w);

    // 6. Skills (Eye view + toggle + Create + Tasks)
    rt.update(|s, _| s.open_settings(SettingsSection::Skills));
    rt.frame(0.016);
    assert_in_bounds(&rt, "skills-refresh", win_w);
    assert_in_bounds(&rt, "skill-view-very-long-workspace-architecture-auditor-skill-name", win_w);
    assert_in_bounds(&rt, "skill-en-very-long-workspace-architecture-auditor-skill-name", win_w);
    click(&mut rt, "skill-view-very-long-workspace-architecture-auditor-skill-name");
    assert_in_bounds(&rt, "skill-panel-close", win_w);
    click(&mut rt, "skills-set-tab-tasks");
    assert_in_bounds(&rt, "skill-task-create-btn", win_w);

    // 7. Plugins (Reload + Auth Save Key)
    rt.update(|s, _| s.open_settings(SettingsSection::Plugins));
    rt.frame(0.016);
    assert_in_bounds(&rt, "plugins-reload-btn", win_w);
    click(&mut rt, "plugins-set-tab-auth");
    assert_in_bounds(&rt, "pauth-save-btn", win_w);

    // 8. Guards (Checks + Approvals Approve + Auditor Secret Scan)
    rt.update(|s, _| s.open_settings(SettingsSection::Guards));
    rt.frame(0.016);
    assert_in_bounds(&rt, "guards-refresh-btn", win_w);
    assert_in_bounds(&rt, "guard-all-allow-btn", win_w);
    click(&mut rt, "guards-set-tab-approvals");
    assert_in_bounds(&rt, "guard-app-add-btn", win_w);
    click(&mut rt, "guards-set-tab-auditor");
    assert_in_bounds(&rt, "guard-secret-scan-btn", win_w);

    // 9. Rules (Eye + Edit + Remove + Panel buttons + Add + Test)
    rt.update(|s, _| s.open_settings(SettingsSection::Rules));
    rt.frame(0.016);
    assert_in_bounds(&rt, "rules-refresh-btn", win_w);
    assert_in_bounds(&rt, "rule-view-r1", win_w);
    assert_in_bounds(&rt, "rule-edit-r1", win_w);
    assert_in_bounds(&rt, "rule-del-r1", win_w);
    assert_in_bounds(&rt, "rule-save-btn", win_w);
    click(&mut rt, "rule-view-r1");
    assert_in_bounds(&rt, "rule-panel-close-btn", win_w);
    assert_in_bounds(&rt, "rule-panel-remove-btn", win_w);
    click(&mut rt, "rules-set-tab-test");
    assert_in_bounds(&rt, "rule-test-run-btn", win_w);

    // 10. Profile (About Save + People Sync contacts)
    rt.update(|s, _| s.open_settings(SettingsSection::Profile));
    rt.frame(0.016);
    assert_in_bounds(&rt, "profile-refresh-btn", win_w);
    click(&mut rt, "profile-tab-people");
    assert_in_bounds(&rt, "people-sync-btn", win_w);
}

#[test]
fn phase12_watchman_browser_incord_x_search_market_toolbar_and_topbar_tabs() {
    let win_w = 1080.0_f32;
    let mut rt = Runtime::new(
        WatchmanState::default(),
        watchman_ui::shell::view,
        (win_w, 800.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    // 1. Open Watchman Browser (Workspace Top-Bar tab) -> Incord X Search Home + all 5 categories + toolbar in bounds
    rt.update(|s, _| s.open_browser_in_top_bar(None));
    rt.frame(0.016);
    assert!(rt.find("ixs-home-page-browser-1").is_some());
    assert!(rt.find("ixs-cat-browser-1-general").is_some());
    assert!(rt.find("ixs-cat-browser-1-finance").is_some());
    assert!(rt.find("ixs-cat-browser-1-business").is_some());
    assert!(rt.find("ixs-cat-browser-1-research").is_some());
    assert!(rt.find("ixs-cat-browser-1-commerce").is_some());
    assert_in_bounds(&rt, "btab-dev-phone-browser-1", win_w);
    assert_in_bounds(&rt, "btab-dev-ipad-browser-1", win_w);
    assert_in_bounds(&rt, "btab-dev-desk-browser-1", win_w);
    assert_in_bounds(&rt, "btab-shot-browser-1", win_w);
    assert_in_bounds(&rt, "btab-pick-browser-1", win_w);
    assert_in_bounds(&rt, "btab-rules-browser-1", win_w);
    assert_in_bounds(&rt, "btab-ext-browser-1", win_w);

    // 2. Device view switching: iPad + Rotate + full iOS & Android Device Catalog + Capture Options bar
    click(&mut rt, "btab-dev-ipad-browser-1");
    rt.frame(0.35);
    assert_eq!(
        rt.state.browser.find("browser-1").unwrap().device,
        watchman_ui::DeviceView::ipad()
    );
    assert!(rt.find("btab-dev-turn-browser-1").is_some());
    click(&mut rt, "btab-dev-turn-browser-1");
    assert_eq!(
        rt.state.browser.find("browser-1").unwrap().device,
        watchman_ui::DeviceView::ipad_landscape()
    );

    // Open iOS & Android device sizes catalog -> verify ALL iOS & Android chips fit inside 1080px without clipping!
    click(&mut rt, "btab-dev-menu-browser-1");
    assert!(rt.find("btab-dev-catalog-browser-1").is_some());
    assert_in_bounds(&rt, "btab-dev-pick-browser-1-iphone-16-pro-max", win_w);
    assert_in_bounds(&rt, "btab-dev-pick-browser-1-ipad-pro-11", win_w);
    assert_in_bounds(&rt, "btab-dev-pick-browser-1-galaxy-s24", win_w);
    assert_in_bounds(&rt, "btab-dev-pick-browser-1-galaxy-tab-s9", win_w);
    click(&mut rt, "btab-dev-pick-browser-1-galaxy-s24");
    assert!(rt.state.browser.find("browser-1").unwrap().device.is_android());

    // Open Image Capture Options popup -> verify Current, Full Page, iOS, Android, All 3 pack -> close via Esc
    click(&mut rt, "btab-shot-menu-browser-1");
    assert!(rt.find("btab-cap-current-browser-1").is_some());
    assert!(rt.find("btab-cap-full-browser-1").is_some());
    assert!(rt.find("btab-cap-ios-browser-1").is_some());
    assert!(rt.find("btab-cap-android-browser-1").is_some());
    assert!(rt.find("btab-cap-pack-browser-1").is_some());
    rt.key(rune::Key::Escape.into());
    rt.frame(0.016);
    click(&mut rt, "btab-dev-desk-browser-1");

    // 3a. Default Google live search with inside-box logo engine dropdown & icon operator dropdown
    assert!(rt.find("ixs-eng-btn-browser-1").is_some());
    assert!(rt.find("ixs-ops-btn-browser-1").is_some());
    click(&mut rt, "ixs-ops-btn-browser-1");
    assert!(rt.find("ixs-op-browser-1-0").is_some());
    assert_in_bounds(&rt, "ixs-op-browser-1-0", win_w);
    click(&mut rt, "ixs-ops-btn-browser-1");
    click(&mut rt, "ixs-cat-browser-1-business");
    rt.update(|s, _| s.browser_submit_input("browser-1", "openai".into()));
    rt.frame(0.016);
    {
        let b = rt.state.browser.find("browser-1").unwrap();
        assert_eq!(b.mode, watchman_ui::state::BrowserTabMode::WebPage);
        assert!(
            b.last_attempted_url.starts_with("https://www.google.com/search?q="),
            "expected Google live search URL, got {}",
            b.last_attempted_url
        );
        assert!(
            b.last_attempted_url.contains("crunchbase"),
            "expected Business pre-built operator in URL, got {}",
            b.last_attempted_url
        );
    }
    rt.update(|s, _| s.browser_go_home("browser-1"));
    rt.frame(0.016);

    // 3b. Open Search Engine icon dropdown inside search bar -> switch to Incord X Demo -> Finance search
    click(&mut rt, "ixs-eng-btn-browser-1");
    assert!(rt.find("ixs-eng-browser-1-google").is_some());
    click(&mut rt, "ixs-eng-browser-1-incordx_demo");
    click(&mut rt, "ixs-cat-browser-1-finance");
    rt.update(|s, _| s.browser_submit_input("browser-1", "nvidia".into()));
    rt.frame(0.016);
    assert!(rt.find("isr-shell-browser-1").is_some());
    assert!(rt.find("mkt-panel-browser-1").is_some());
    assert!(rt.find("mkt-price-browser-1").is_some());
    assert!(rt.find("mkt-rsi-browser-1").is_some());
    assert!(rt.find("mkt-macd-browser-1").is_some());
    assert!(rt.find("isr-card-browser-1-r1").is_some());

    // Switch to General so Social column sits at top of viewport -> open X slider -> close
    click(&mut rt, "isr-cat-browser-1-general");
    for _ in 0..20 {
        rt.frame(0.016);
    }
    click(&mut rt, "isr-soc-btn-browser-1-x");
    assert!(rt.find("isr-slider-browser-1-x").is_some());
    click(&mut rt, "isr-slider-close-browser-1");
    assert!(rt.find("isr-slider-browser-1-x").is_none());

    // Switch to AI tab -> JSON + Copy JSON button
    click(&mut rt, "isr-tab-ai-browser-1");
    assert!(rt.find("isr-copy-json-browser-1").is_some());

    // 4. Open Watchman Browser directly inside the Workspace Top Bar!
    rt.update(|s, _| s.open_browser_in_top_bar(None));
    rt.frame(0.016);
    assert_eq!(rt.state.page, Page::Workspace);
    let active_wtab = rt.state.active_workspace_tab().unwrap();
    assert!(active_wtab.is_browser_only());
    let bid = active_wtab.browser_tab_id.clone().unwrap();
    assert!(rt.find(&format!("ixs-home-page-{bid}")).is_some());
    assert!(rt.find(&format!("btab-bar-{bid}")).is_some());

    // 5. Device dropdown renders all iOS/Android items cleanly without clipping!
    click(&mut rt, &format!("btab-dev-menu-{bid}"));
    assert!(rt.find(&format!("btab-dev-catalog-{bid}")).is_some());
    assert!(rt.find(&format!("btab-dev-pick-{bid}-iphone-16-pro-max")).is_some());
    assert!(rt.find(&format!("btab-dev-pick-{bid}-ipad-pro-11")).is_some());
    assert_in_bounds(&rt, &format!("btab-dev-pick-{bid}-iphone-16-pro-max"), 1080.0);
    assert_in_bounds(&rt, &format!("btab-dev-pick-{bid}-ipad-pro-11"), 1080.0);
    click(&mut rt, &format!("btab-dev-menu-{bid}"));

    // 6. Typing a URL in the address bar and pressing Enter ACTUALLY opens WebPage mode!
    click(&mut rt, &format!("btab-addr-{bid}"));
    rt.update(|s, _| {
        s.current_browser_address_edit().text = "example.com".into();
    });
    rt.frame(0.016);
    rt.key(rune::Key::Enter.into());
    rt.frame(0.016);
    let btab = rt.state.browser.find(&bid).unwrap();
    assert_eq!(btab.mode, watchman_ui::state::BrowserTabMode::WebPage);
    let active_wtab2 = rt.state.active_workspace_tab().unwrap().clone();
    let (tab_headline, tab_meta) = rt.state.workspace_tab_copy(&active_wtab2);
    assert_eq!(tab_headline, "example.com");
    assert_eq!(tab_meta, None, "Browser tabs should show the site title, never a 'Browser' subtitle");
    assert_eq!(btab.last_attempted_url, "https://example.com");

    // 6b. Upgraded liquid-glass browser error page renders Reload, Switch Engine, Back/Home, External
    rt.update(|s, _| {
        if let Some(b) = s.browser.find_mut(&bid) {
            b.error = Some("Connection refused (127.0.0.1:9999)".into());
        }
    });
    rt.frame(0.016);
    assert!(rt.find(&format!("btab-err-card-{bid}")).is_some());
    assert!(rt.find(&format!("btab-err-reload-{bid}")).is_some());
    assert!(rt.find(&format!("btab-err-back-{bid}")).is_some());
    assert!(rt.find(&format!("btab-err-sys-{bid}")).is_some());
    assert_in_bounds(&rt, &format!("btab-err-card-{bid}"), 1080.0);
    rt.update(|s, _| {
        if let Some(b) = s.browser.find_mut(&bid) {
            b.error = None;
        }
    });
    rt.frame(0.016);

    // 6. Real visual image attachment in Session composer (NOT a plain text link!) -> sent into transcript
    rt.update(|s, _| {
        s.attach_session_image("iPhone 15 / 16", "C:\\tmp\\iphone-shot.png");
        s.browser_jump_to_session();
    });
    rt.frame(0.016);
    assert!(rt.find("composer-attachments-strip").is_some());
    assert_eq!(rt.state.session_attachments.len(), 1);
    rt.update(|s, _| s.send_session_turn());
    rt.frame(0.016);
    assert!(rt.state.session_attachments.is_empty());
    assert_eq!(rt.state.current_session().unwrap().turns[0].attachments.len(), 1);
}

#[test]
fn phase13_geist_font_selection_defaults_to_geist_mono_and_preserves_brand_logo() {
    use watchman_ui::{UiFontPreset, state::SettingsSection, typo};

    // 1. All 15 bundled TTF fonts (Zen Dots + Geist Mono/Sans/Serif/Pixel) are embedded
    assert_eq!(watchman_ui::WATCHMAN_FONTS.len(), 15);
    assert!(watchman_ui::WATCHMAN_FAMILIES.0.starts_with("Geist Mono"));

    let win_w = 1080.0;
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (win_w, 800.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    // 2. Default UI font preset is Geist Mono; brand logo stays locked to Zen Dots + exact IncordWordmark on rail
    assert_eq!(UiFontPreset::default(), UiFontPreset::GeistMono);
    assert_eq!(typo::brand().family, rune::Family::Named("Zen Dots"));
    assert!(rt.find("incord-wordmark").is_some());

    // 3. Open Settings › General › Text and verify all 9 Geist/System preset cards render in-bounds
    //    and every Geist Pixel sub-style has its own distinct Typographic Family name for Rune
    rt.update(|s, _| s.open_settings(SettingsSection::General));
    rt.frame(0.016);
    for preset in UiFontPreset::ALL {
        let key = format!("font-preset-{}", preset.id());
        assert!(rt.find(&key).is_some(), "missing font preset card {key}");
        assert_in_bounds(&rt, &key, win_w);
        if let Some(fam) = preset.family_name() {
            assert_eq!(typo::sample(preset, 14.0, 400.0).family, rune::Family::Named(fam));
        }
    }
    assert_in_bounds(&rt, "font-preview-primary", win_w);
    assert_in_bounds(&rt, "font-preview-secondary", win_w);
}

/// Verifies Account, Services, Project Sites, and Project Secrets settings pages render cleanly.
/// Topic: tests
#[test]
fn phase14_account_services_project_sites_and_secrets_pages() {
    use watchman_ui::{ProjectItem, state::SettingsSection};

    let tmp_dir = std::env::temp_dir().join(format!(
        "watchman-phase14-proj-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).unwrap();
    std::fs::write(
        tmp_dir.join("package.json"),
        r#"{"name":"demo-app","scripts":{"dev":"vite --port 5173"}}"#,
    )
    .unwrap();
    std::fs::write(
        tmp_dir.join(".env"),
        "STRIPE_KEY=example_demo_value_12345\nDATABASE_URL=postgres://localhost/demo\n",
    )
    .unwrap();
    let proj_path = tmp_dir.to_string_lossy().to_string();

    let win_w = 1080.0;
    let mut init = WatchmanState::default();
    init.engine.projects = vec![ProjectItem {
        id: "demo-app".into(),
        name: "demo-app".into(),
        path: proj_path.clone(),
        branch: "main".into(),
        branches: vec!["main".into()],
        pinned: false,
        additions: 0,
        deletions: 0,
    }];
    let mut rt = Runtime::new(init, view, (win_w, 800.0), Env::new(true, 1.0));
    rt.frame(0.0);

    // 1. Settings › Account — compact left-aligned icon tabs
    rt.update(|s, _| s.open_settings(SettingsSection::Account));
    rt.frame(0.016);
    assert!(rt.find("acc-tab-account").is_some());
    assert!(rt.find("acc-tab-apps").is_some());
    assert!(rt.find("acc-tab-engine").is_some());
    assert_in_bounds(&rt, "acc-tab-engine", win_w);
    click(&mut rt, "acc-tab-apps");
    click(&mut rt, "acc-tab-engine");
    click(&mut rt, "acc-tab-account");

    // 2. Settings › Services — 3 icon tabs (Incord services | AI providers | Software & Host)
    rt.update(|s, _| s.open_settings(SettingsSection::Services));
    rt.frame(0.016);
    assert!(rt.find("svc-set-tab-services").is_some());
    assert!(rt.find("svc-set-tab-providers").is_some());
    assert!(rt.find("svc-set-tab-software").is_some());
    assert!(rt.find("svc-row-inmem").is_some());
    assert!(rt.find("svc-row-inbrowse").is_some());
    assert!(rt.find("svc-row-incu").is_some());
    assert_in_bounds(&rt, "svc-refresh-all", win_w);
    click(&mut rt, "svc-set-tab-providers");
    assert!(rt.find("svc-tab-body-providers").is_some());
    click(&mut rt, "svc-set-tab-software");
    assert!(rt.find("svc-tab-body-software").is_some());

    // 3. Settings › Project sites — 2 icon tabs, site card, inline edit, quick jump to Secrets
    rt.update(|s, _| s.open_settings(SettingsSection::ProjectSites));
    rt.frame(0.016);
    assert!(rt.find("psites-set-tab-sites").is_some());
    assert!(rt.find("psites-set-tab-manage").is_some());
    assert!(rt.find("psite-card-0").is_some());
    assert!(rt.find("psite-run-0").is_some());
    assert!(rt.find("psite-open-browser-0").is_some());
    assert_in_bounds(&rt, "psite-card-0", win_w);
    click(&mut rt, "psite-edit-0");
    assert!(rt.find("psite-edit-name-in").is_some());
    assert!(rt.find("psite-edit-port-in").is_some());
    assert!(rt.find("psite-edit-cmd-in").is_some());
    click(&mut rt, "psites-set-tab-manage");
    assert!(rt.find("site-add-btn").is_some());
    assert_in_bounds(&rt, "site-add-btn", win_w);
    click(&mut rt, "psites-set-tab-sites");

    // 4. Jump directly into Settings › Secrets from Project sites card
    click(&mut rt, "psite-secrets-0");
    assert_eq!(rt.state.settings_section, SettingsSection::ProjectSecrets);
    assert!(rt.find("psec-top-project-bar").is_some());
    assert!(rt.find("psec-proj-btn").is_some());
    assert!(rt.find("psec-env-default").is_some());
    assert!(rt.find("psec-add-env-btn").is_some());
    assert!(rt.find("psec-env-scan-banner").is_some());
    assert!(rt.find("psec-env-sync-btn").is_some());
    assert!(rt.find("psec-env-sync-clean-btn").is_some());
    assert!(rt.find("psec-key-in").is_some());
    assert!(rt.find("psec-val-in").is_some());
    assert_in_bounds(&rt, "psec-top-project-bar", win_w);
    assert_in_bounds(&rt, "psec-save-btn", win_w);

    // Switch to Production environment and verify lock warning banner
    rt.update(|s, _| s.select_secrets_env("production".into()));
    rt.frame(0.016);
    assert!(rt.find("psec-env-production").is_some());
    assert!(rt.find("psec-prod-warning").is_some());

    // Switch to Server / SSH tab -> verify SSH inputs, auth dropdown, save to .incord/project-profile.json
    click(&mut rt, "psec-set-tab-ssh");
    assert!(rt.find("psec-ssh-host-in").is_some());
    assert!(rt.find("psec-ssh-user-in").is_some());
    assert!(rt.find("psec-ssh-port-in").is_some());
    assert!(rt.find("psec-ssh-auth-btn").is_some());
    assert!(rt.find("psec-ssh-cred-in").is_some());
    assert_in_bounds(&rt, "psec-ssh-save-btn", win_w);
    rt.update(|s, _| {
        s.workplace.ssh_host_in = rune::TextEdit::new("10.0.0.42");
        s.workplace.ssh_user_in = rune::TextEdit::new("deploy");
        s.workplace.ssh_port_in = rune::TextEdit::new("2222");
        s.workplace.ssh_auth = "ssh_key".into();
        s.workplace.ssh_remote_path_in = rune::TextEdit::new("/srv/demo");
        s.save_project_server_action();
    });
    rt.frame(0.016);
    assert!(rt.find("psec-ssh-summary").is_some());

    // Switch to Links & Commands tab -> save URLs & commands to .incord/project-profile.json
    click(&mut rt, "psec-set-tab-links");
    assert!(rt.find("psec-link-github-in").is_some());
    assert!(rt.find("psec-cmd-deploy-in").is_some());
    assert_in_bounds(&rt, "psec-links-save-btn", win_w);
    rt.update(|s, _| {
        s.workplace.github_url_in = rune::TextEdit::new("https://github.com/incord/demo-app");
        s.workplace.deploy_cmd_in = rune::TextEdit::new("npm run deploy");
        s.save_project_links_action();
    });
    rt.frame(0.016);
    assert!(rt.state.workplace.links_saved_note);
    assert_eq!(
        rt.state.workplace.profile.github_url,
        "https://github.com/incord/demo-app"
    );
    assert_eq!(rt.state.workplace.profile.servers.len(), 1);
    assert_eq!(rt.state.workplace.profile.servers[0].host, "10.0.0.42");
    assert_eq!(rt.state.workplace.profile.servers[0].auth, "ssh_key");
    let raw_profile = std::fs::read_to_string(tmp_dir.join(".incord/project-profile.json")).unwrap();
    assert!(raw_profile.contains("https://github.com/incord/demo-app"));
    assert!(raw_profile.contains("10.0.0.42"));

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[test]
fn phase15_connectors_deduped_tabs_and_pass_fail_test_popup() {
    use watchman_ui::state::SettingsSection;

    let win_w = 1080.0;
    let mut rt = Runtime::new(WatchmanState::default(), view, (win_w, 800.0), Env::new(true, 1.0));
    rt.frame(0.0);
    rt.update(|s, _| s.open_settings(SettingsSection::Connectors));
    rt.frame(0.016);
    assert!(rt.find("conn-set-tab-connectors").is_some());
    assert!(rt.find("conn-set-tab-mail").is_some());
    assert!(rt.find("conn-set-tab-perms").is_some());
    assert!(rt.find("conn-oauth-row-gmail").is_some());
    assert!(rt.find("conn-oauth-row-calendar").is_some());
    assert!(rt.find("conn-oauth-row-github").is_some());
    assert!(rt.find("conn-wa-test-btn").is_some());
    assert_in_bounds(&rt, "conn-open-add-btn", win_w);

    // 2. Clicking Test opens a centered Pass/Fail popup modal (NO scrolling up!)
    click(&mut rt, "conn-oauth-test-gmail");
    assert!(rt.find("conn-test-result-modal-dialog").is_some());
    assert!(
        rt.find("conn-test-modal-pass").is_some() || rt.find("conn-test-modal-fail").is_some(),
        "test popup must show explicit PASS or FAIL status"
    );
    assert!(rt.find("conn-test-modal-retry").is_some());
    assert!(rt.find("conn-test-modal-close").is_some());
    click(&mut rt, "conn-test-modal-close");
    assert!(rt.find("conn-test-result-modal-dialog").is_none());

    // 3. Add Connector 2-step dialog (zero duplicate WhatsApp Web / Gmail Web cards,
    //    plus 2-option Cookie vs API Key login + Login browser selector for X & Reddit!)
    click(&mut rt, "conn-open-add-btn");
    assert!(rt.find("conn-add-modal-dialog").is_some());
    assert!(rt.find("conn-pick-database").is_some());
    assert!(rt.find("conn-pick-discord").is_some());
    assert!(rt.find("conn-pick-x").is_some());
    assert!(rt.find("conn-pick-whatsapp").is_none());
    assert!(rt.find("conn-pick-gmail_web").is_none());
    click(&mut rt, "conn-pick-x");
    assert!(rt.find("conn-social-way-cookie").is_some());
    assert!(rt.find("conn-social-way-api").is_some());
    assert!(rt.find("conn-login-browser-btn").is_some());
    assert!(rt.find("conn-social-open-login-btn").is_some());
    assert!(rt.find("conn-social-check-login-btn").is_some());
    click(&mut rt, "conn-social-way-api");
    assert!(rt.find("conn-add-secret-in").is_some());
    click(&mut rt, "conn-add-back-btn");
    click(&mut rt, "conn-pick-database");
    assert!(rt.find("conn-db-type-sqlite").is_some());
    assert!(rt.find("conn-db-type-postgres").is_some());
    assert!(rt.find("conn-db-type-mysql").is_some());
    click(&mut rt, "conn-add-back-btn");
    click(&mut rt, "conn-pick-agent_mail");
    assert!(rt.find("conn-amail-way-resend").is_some());
    assert!(rt.find("conn-amail-way-server").is_some());
    click(&mut rt, "conn-add-back-btn");
    click(&mut rt, "conn-add-cancel-btn");
    assert!(rt.find("conn-add-modal-dialog").is_none());

    // 4. Mail tab (mail.tm + Local Mailpit) -> Test opens the same centered Pass/Fail popup
    click(&mut rt, "conn-set-tab-mail");
    assert!(rt.find("conn-mail-mailtm").is_some());
    assert!(rt.find("conn-mail-local").is_some());
    click(&mut rt, "conn-mail-test-local");
    assert!(rt.find("conn-test-result-modal-dialog").is_some());
    click(&mut rt, "conn-test-modal-close");

    // 5. Permissions tab -> Watch/Draft/Reply toggles with LinkedIn Reply locked
    click(&mut rt, "conn-set-tab-perms");
    assert!(rt.find("conn-perm-row-whatsapp").is_some());
    assert!(rt.find("conn-perm-row-linkedin").is_some());
    assert!(rt.find("conn-perm-reply-linkedin").is_none());
    assert!(rt.find("conn-perm-watch-whatsapp").is_some());
}
