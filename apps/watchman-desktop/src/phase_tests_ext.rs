//! Extended desktop phase tests (Phases 16+ — kept modular under the 2,000-line file limit).

use rune::{Env, Runtime};
use watchman_ui::{
    shell::view,
    state::{Page, SettingsSection, WatchmanState},
};

fn boot_rt() -> Runtime<WatchmanState> {
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (1280.0, 820.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);
    rt
}

fn click(rt: &mut Runtime<WatchmanState>, key: &str) {
    let (x, y) = rt
        .find(key)
        .unwrap_or_else(|| panic!("expected interactive element `{key}` to be rendered"));
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.016);
}

fn assert_in_bounds(rt: &Runtime<WatchmanState>, key: &str, max_w: f32) {
    let (x, _y) = rt
        .find(key)
        .unwrap_or_else(|| panic!("expected `{key}` to be rendered"));
    assert!(
        x < max_w - 6.0,
        "element `{key}` center x={x:.1} clipped past window width {max_w:.1}"
    );
}

#[test]
fn phase16_companies_team_inbox_archive_and_worktrees_pages() {
    let win_w = 1080.0_f32;
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (win_w, 800.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    // 1. Settings › Companies: all 7 coming-soon tabs render cleanly within bounds
    rt.update(|s, _| s.open_settings(SettingsSection::Companies));
    rt.frame(0.016);
    for tab in [
        "companies",
        "departments",
        "board",
        "permissions",
        "policies",
        "sources",
        "connections",
    ] {
        click(&mut rt, &format!("comp-set-tab-{tab}"));
        assert!(rt.find(&format!("comp-coming-soon-{tab}")).is_some());
        assert_in_bounds(&rt, &format!("comp-coming-soon-{tab}"), win_w);
    }

    // 2. Settings › Team: 3 tabs (Teams, Key, This device) + Create & Join modals
    rt.update(|s, _| s.open_settings(SettingsSection::Team));
    rt.frame(0.016);
    assert!(rt.find("team-create-open-btn").is_some());
    assert!(rt.find("team-join-open-btn").is_some());
    assert_in_bounds(&rt, "team-create-open-btn", win_w);
    click(&mut rt, "team-create-open-btn");
    assert!(rt.find("team-create-modal-dialog").is_some());
    click(&mut rt, "team-create-cancel");
    assert!(rt.find("team-create-modal-dialog").is_none());
    click(&mut rt, "team-join-open-btn");
    assert!(rt.find("team-join-modal-dialog").is_some());
    click(&mut rt, "team-join-codes-toggle");
    assert!(rt.find("team-join-crew-in").is_some());
    click(&mut rt, "team-join-close");
    click(&mut rt, "team-set-tab-owner-key");
    assert!(rt.find("team-set-tab-owner-key").is_some());
    click(&mut rt, "team-set-tab-device");
    assert!(rt.find("team-set-tab-device").is_some());

    // 3. Settings › Inbox: all 6 tabs + Connectors GitHub account sync
    rt.update(|s, _| {
        s.conn.oauth_statuses = vec![watchman_ui::OAuthProviderStatus {
            provider: "github".into(),
            connected: true,
            account_label: Some("octocat".into()),
            scope: Some("repo".into()),
        }];
        s.open_settings(SettingsSection::Inbox);
    });
    rt.frame(0.016);
    assert!(rt.find("inbox-set-tab-notifications").is_some());
    click(&mut rt, "inbox-set-tab-github");
    assert!(rt.find("inbox-gh-open-connectors").is_some());
    assert!(rt.find("inbox-gh-cli-check").is_some());
    assert_in_bounds(&rt, "inbox-gh-open-connectors", win_w);
    click(&mut rt, "inbox-set-tab-gitlab");
    assert!(rt.find("inbox-gitlab-url-in").is_some() || rt.find("inbox-gitlab-disconnect").is_some());
    click(&mut rt, "inbox-set-tab-azuredevops");
    assert!(rt.find("inbox-ado-url-in").is_some() || rt.find("inbox-ado-disconnect").is_some());
    click(&mut rt, "inbox-set-tab-jira");
    assert!(rt.find("inbox-jira-site-in").is_some() || rt.find("inbox-jira-disconnect").is_some());
    click(&mut rt, "inbox-set-tab-linear");
    assert!(rt.find("inbox-linear-tok-in").is_some() || rt.find("inbox-linear-disconnect").is_some());

    // 4. Settings › Archive: Projects + Conversations tabs
    rt.update(|s, _| s.open_settings(SettingsSection::Archive));
    rt.frame(0.016);
    assert!(rt.find("archive-set-tab-projects").is_some());
    click(&mut rt, "archive-set-tab-conversations");
    assert!(rt.find("archive-show-sidebar").is_some());
    assert!(rt.find("archive-export-bundle").is_some());
    assert_in_bounds(&rt, "archive-export-bundle", win_w);

    // 5. Settings › Worktrees: Worktrees + Cleanup tabs + Create Worktree modal
    rt.update(|s, _| s.open_settings(SettingsSection::Worktrees));
    rt.frame(0.016);
    assert!(rt.find("wt-create-open-btn").is_some());
    assert!(rt.find("wt-refresh-btn").is_some());
    assert_in_bounds(&rt, "wt-refresh-btn", win_w);
    click(&mut rt, "wt-create-open-btn");
    assert!(rt.find("wt-create-modal-dialog").is_some());
    assert!(rt.find("wt-cr-mode-new").is_some());
    assert!(rt.find("wt-cr-mode-existing").is_some());
    click(&mut rt, "wt-cr-cancel");
    assert!(rt.find("wt-create-modal-dialog").is_none());
    click(&mut rt, "wt-set-tab-cleanup");
    assert!(rt.find("wt-clean-finished-toggle").is_some());
}

#[test]
fn phase17_team_network_globe_map_topology_and_peer_ips() {
    let mut rt = boot_rt();
    rt.update(|s, _| {
        s.net.teams = Some(vec![watchman_ui::TeamRecord {
            id: "team-core".into(),
            name: "Core Team".into(),
            owner_id: "me".into(),
            role: "owner".into(),
        }]);
        s.net.team_id = "team-core".into();
        s.net.roster = Some(watchman_ui::TeamPeersSnapshot {
            team_id: "team-core".into(),
            bound: true,
            geo_enabled: true,
            self_node: Some(watchman_ui::SelfNodeRecord {
                node_id: "selfnode1234".into(),
                addr: "http://203.0.113.10:9180".into(),
                relay_only: false,
                scope: "public".into(),
                country: Some("US".into()),
                country_from: Some("geo".into()),
            }),
            peers: vec![watchman_ui::TeamPeerRecord {
                node_id: "peerindia5678".into(),
                addr: "http://198.51.100.22:9180".into(),
                scope: "public".into(),
                country: Some("IN".into()),
                relay_only: false,
                role: "member".into(),
                can_write: true,
                compatible: true,
                healthy: true,
                last_seen_ms: 0,
                paused: false,
            }],
        });
        s.navigate(Page::Network);
    });
    rt.frame(0.016);
    assert!(rt.find("page-network").is_some());
    assert!(rt.find("net-globe-stage").is_some());
    click(&mut rt, "net-globe-spin-btn");
    assert!(!rt.state.net.auto_spin);
    click(&mut rt, "net-mode-flat");
    assert_eq!(rt.state.net.mode, watchman_ui::state::NetworkMapMode::Flat);
    assert!(rt.find("net-pin-US").is_some());
    click(&mut rt, "net-pin-US");
    assert!(rt.find("net-globe-country-card").is_some());
    click(&mut rt, "net-mode-topology");
    assert_eq!(rt.state.net.mode, watchman_ui::state::NetworkMapMode::Topology);
    assert!(rt.find("net-topology-stage").is_some());
    click(&mut rt, "topo-node-you");
    assert!(rt.find("topo-detail-card").is_some());
}

#[test]
fn phase18_agents_and_company_no_right_edge_overflow() {
    let win_w = 1040.0_f32;
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (win_w, 780.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    // 1. Agents Studio: Board (all 3 tasks + participating crew chips), Agent Chat, Agent Settings
    rt.update(|s, _| s.navigate(Page::Agents));
    rt.frame(0.016);
    assert_in_bounds(&rt, "agents-create-btn", win_w);
    assert_in_bounds(&rt, "board-task-0", win_w);
    assert_in_bounds(&rt, "board-task-2", win_w);
    assert_in_bounds(&rt, "board-crew-tokyo-summit-marketer", win_w);
    assert_in_bounds(&rt, "agents-board-readonly-bar", win_w);

    click(&mut rt, "board-task-2");
    assert_in_bounds(&rt, "board-crew-weekly-reset-finance", win_w);

    click(&mut rt, "agent-settings-btn-finance");
    assert_in_bounds(&rt, "agent-tab-settings", win_w);
    assert_in_bounds(&rt, "agent-open-board-btn", win_w);
    assert_in_bounds(&rt, "agent-settings-auto-sw", win_w);
    assert_in_bounds(&rt, "agent-settings-schedule-btn", win_w);
    assert_in_bounds(&rt, "agent-settings-save-btn", win_w);

    click(&mut rt, "agent-tab-chat");
    assert_in_bounds(&rt, "agents-help-btn", win_w);
    assert_in_bounds(&rt, "agents-chat-send-btn", win_w);

    // 2. Company Studio: Boardroom (CEO badge + dept chips + CEO approve/hold + composer), Dept Settings, Dept Chat
    rt.update(|s, _| s.navigate(Page::Company));
    rt.frame(0.016);
    assert_in_bounds(&rt, "company-picker-btn", win_w);
    assert_in_bounds(&rt, "company-create-btn", win_w);
    assert_in_bounds(&rt, "company-board-topic-2", win_w);
    assert_in_bounds(&rt, "company-ceo-badge", win_w);
    assert_in_bounds(&rt, "company-board-dept-sales", win_w);
    assert_in_bounds(&rt, "company-ceo-hold-morning-brief-1", win_w);
    assert_in_bounds(&rt, "company-help-btn", win_w);
    assert_in_bounds(&rt, "company-board-send-btn", win_w);

    click(&mut rt, "company-dept-settings-btn-finance");
    assert_in_bounds(&rt, "company-dept-tab-settings", win_w);
    assert_in_bounds(&rt, "company-open-board-btn", win_w);
    assert_in_bounds(&rt, "company-settings-auto-sw", win_w);
    assert_in_bounds(&rt, "company-settings-ceo-sw", win_w);
    assert_in_bounds(&rt, "company-settings-schedule-btn", win_w);
    assert_in_bounds(&rt, "company-settings-save-btn", win_w);

    click(&mut rt, "company-dept-tab-chat");
    assert_in_bounds(&rt, "company-help-btn", win_w);
    assert_in_bounds(&rt, "company-dept-send-btn", win_w);
}

#[test]
fn phase19_voice_help_blob_popup_offline_matcher_and_saved_sounds() {
    let win_w = 1080.0_f32;
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (win_w, 800.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    // 1. Workspace Session shows inline composer orb & hides floating orb (never duplicated!)
    assert!(rt.find("comp-voice-help-btn").is_some());
    assert!(rt.find("floating-voice-help-btn").is_none());
    assert_in_bounds(&rt, "comp-voice-help-btn", win_w);

    // Window-wide cursor tracking: moving pointer to far top-left of app makes eyes look up-left!
    rt.frame(0.016);
    rt.pointer_move(40.0, 40.0);
    rt.frame(0.016);
    assert!(
        rt.state.voice_help.eye_x < -0.5 && rt.state.voice_help.eye_y < -0.5,
        "expected eyes to track cursor anywhere in window, got ({:.2}, {:.2})",
        rt.state.voice_help.eye_x,
        rt.state.voice_help.eye_y
    );

    // Click orb to open Watchman Voice Help popup -> browse This/All + ask offline question
    click(&mut rt, "comp-voice-help-btn");
    assert!(rt.find("vh-popup-window").is_some());
    assert!(rt.find("vh-list-page").is_some());
    assert!(rt.find("vh-topic-composer-summary").is_some());

    // Switch to All tab -> shows all Watchman topics grouped by page
    click(&mut rt, "vh-scope-all");
    assert!(rt.find("vh-list-all").is_some());
    click(&mut rt, "vh-scope-page");

    // Offline question -> matches `composer-cache-dot` & plays saved MP3
    rt.update(|s, _| {
        s.voice_help.question = rune::TextEdit::new("what is the red dot");
        s.voice_help_ask("composer");
    });
    rt.frame(0.016);
    assert_eq!(
        rt.state.voice_help.speaking_id.as_deref(),
        Some("composer-cache-dot")
    );
    assert!(rt.find("vh-now-speaking").is_some());
    assert!(rt.find("vh-pause-resume-btn").is_some());
    click(&mut rt, "vh-stop-btn");
    assert!(rt.state.voice_help.speaking_id.is_none());
    click(&mut rt, "vh-popup-close");
    assert!(rt.find("vh-popup-window").is_none());

    // 2. UMA Chat shows inline composer orb (no duplicate floating orb)
    rt.update(|s, _| s.navigate(Page::Chat));
    rt.frame(0.016);
    assert!(rt.find("uma-voice-help-btn").is_some());
    assert!(rt.find("floating-voice-help-btn").is_none());

    // 3. Settings & pages without composers show the bottom-right floating Voice Help Blob
    rt.update(|s, _| s.open_settings(SettingsSection::Appearance));
    rt.frame(0.016);
    assert!(rt.find("floating-voice-help-btn").is_some());
    assert_in_bounds(&rt, "floating-voice-help-btn", win_w);
    click(&mut rt, "floating-voice-help-btn");
    assert!(rt.find("vh-popup-window").is_some());
    assert!(rt.find("vh-topic-settings-appearance-summary").is_some());

    // Asking about a different settings page offers `Go to setting` jump button
    rt.update(|s, _| {
        s.voice_help.question = rune::TextEdit::new("turn off pacman games");
        s.voice_help_ask("settings/appearance");
    });
    rt.frame(0.016);
    assert_eq!(
        rt.state.voice_help.speaking_id.as_deref(),
        Some("setting-chat-extras")
    );
    assert!(rt.find("vh-goto-setting-btn").is_some());
    click(&mut rt, "vh-goto-setting-btn");
    assert_eq!(rt.state.settings_section, SettingsSection::Chat);
    rt.update(|s, _| s.voice_help_close());

    // 4. Memory, Inbox, Network, Notes & Agents Board all display floating Voice Help Blob
    for pg in [Page::Memory, Page::Inbox, Page::Network, Page::Notes, Page::Agents] {
        rt.update(|s, _| {
            s.settings_open = false;
            s.navigate(pg);
        });
        rt.frame(0.016);
        assert!(
            rt.find("floating-voice-help-btn").is_some(),
            "expected floating Voice Help Blob on {pg:?}"
        );
        assert_in_bounds(&rt, "floating-voice-help-btn", win_w);
    }

    // 5. Design Studio renders the compact inline Voice Help Blob inside the composer top-right
    //    (and hides the floating orb so it never covers the Generate button!)
    rt.update(|s, _| {
        s.settings_open = false;
        s.navigate(Page::Design);
    });
    rt.frame(0.016);
    assert!(rt.find("design-voice-help-btn").is_some());
    assert!(rt.find("floating-voice-help-btn").is_none());
}

/// Verifies notice deck stacking, footer minimize/restore, expiry, SSE parsing, and MiniBar popups.
/// Topic: tests
#[test]
fn phase20_notifications_approvals_footer_minimize_expiry_and_minibar_popups() {
    use watchman_ui::{NoticeKind, OwnerCard, shell::minibar};

    let win_w = 1280.0_f32;
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (win_w, 820.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    let now_s = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(1_760_000_000);
    // 1. Seed a live pending OwnerCard approval (with 120s deadline) + an Error notice
    rt.update(|s, _| {
        s.proj.persist_to_disk = false;
        s.proj.prefs.projects.clear();
        s.notices_ui.now_unix_secs = now_s;
        s.notices_ui.pending_cards.push(OwnerCard {
            token: "tok-guard-1".into(),
            item_id: "item-1".into(),
            title: "Run database migration".into(),
            detail: "command: cargo run --bin migrate".into(),
            severity: 3,
            source: "guard".into(),
            project: "D:/Projects/Watchman-RUST".into(),
            created_at: now_s - 30,
            expires_at: now_s + 120,
            wait_until: Some(now_s + 90),
            held: false,
            pin_required: false,
            proxy_reviewed: false,
            proxy_note: String::new(),
            round: 0,
            session_id: String::new(),
            cwd: String::new(),
            questions: Vec::new(),
        });
        s.push_notice(
            NoticeKind::Error,
            "Couldn't sync connectors",
            Some("HTTP 503 upstream timeout".into()),
            Some("connectors"),
        );
        // Repeating the same error deduplicates into count = 2 instead of a duplicate card
        s.push_notice(
            NoticeKind::Error,
            "Couldn't sync connectors",
            Some("HTTP 503 upstream timeout".into()),
            Some("connectors"),
        );
    });
    rt.frame(0.016);
    assert_eq!(rt.state.notices.len(), 1);
    assert_eq!(rt.state.notices[0].count, 2);

    // 2. Unified bottom-right NoticeStack shows front approval card + collapse/expand button
    assert!(rt.find("watchman-notice-stack").is_some());
    assert!(rt.find("card-tok-guard-1").is_some());
    assert!(rt.find("notice-stack-toggle").is_some());
    assert!(rt.find("notice-deck-back-0").is_some());
    assert_in_bounds(&rt, "card-tok-guard-1", win_w);

    // Clicking the peeking older card behind the top card opens/expands all cards (newest on top)
    click(&mut rt, "notice-deck-back-0");
    assert!(rt.find("notice-stack-expanded-list").is_some());
    assert!(rt.find("notice-card-1").is_some());

    // 3. Minimize both cards -> both move cleanly into the Footer right-side minimized chips slot!
    click(&mut rt, "card-min-tok-guard-1");
    click(&mut rt, "notice-min-1");
    assert!(rt.find("footer-minimized-slot").is_some());
    assert!(rt.find("footer-chip-card-tok-guard-1").is_some());
    assert!(rt.find("footer-chip-notice-1").is_some());
    assert_in_bounds(&rt, "footer-chip-card-tok-guard-1", win_w);
    assert!(rt.find("card-tok-guard-1").is_none());

    // Clicking the minimized approval chip in footer restores the full DecisionCard
    click(&mut rt, "footer-chip-card-tok-guard-1");
    assert!(rt.find("card-tok-guard-1").is_some());
    assert!(rt.find("footer-chip-card-tok-guard-1").is_none());

    // 4. Floating MiniBar renders the approval card + error notice above the bar pill!
    let mut bar_rt = Runtime::new(
        WatchmanState::default(),
        minibar::standalone_view,
        (420.0, 560.0),
        Env::new(true, 1.0),
    );
    bar_rt.update(|s, _| {
        s.proj.persist_to_disk = false;
        s.proj.prefs.projects.clear();
        s.notices_ui.now_unix_secs = now_s;
        s.notices_ui.pending_cards.push(OwnerCard {
            token: "tok-bar-1".into(),
            item_id: "item-bar".into(),
            title: "Deploy release build".into(),
            detail: "git push origin main".into(),
            severity: 5,
            source: "guard".into(),
            project: "Watchman-RUST".into(),
            created_at: now_s - 10,
            expires_at: now_s + 60,
            wait_until: None,
            held: false,
            pin_required: false,
            proxy_reviewed: false,
            proxy_note: String::new(),
            round: 0,
            session_id: String::new(),
            cwd: String::new(),
            questions: Vec::new(),
        });
        s.push_notice(NoticeKind::Error, "Engine offline", Some("inmem :9180".into()), Some("inmem"));
    });
    bar_rt.frame(0.016);
    // MiniBar OS window target size automatically grows upward to fit popups (never clipped at 52px!)
    let (mb_w, mb_h) = bar_rt.state.minibar_target_size();
    assert!(
        mb_w >= 384.0 && mb_h >= 280.0,
        "MiniBar window must expand to show notifications & approvals on top: got ({mb_w}, {mb_h})"
    );
    assert!(bar_rt.find("minibar-popups").is_some());
    assert!(bar_rt.find("bar-card-tok-bar-1").is_some());
    assert!(bar_rt.find("bar-card-approve-tok-bar-1").is_some());
    assert!(bar_rt.find("bar-notice-1").is_some());

    // Approving on MiniBar removes the card immediately
    click(&mut bar_rt, "bar-card-approve-tok-bar-1");
    assert!(bar_rt.find("bar-card-tok-bar-1").is_none());
    // Dismissing the remaining notice shrinks MiniBar back to its resting height (compact 52px when pet hidden)
    click(&mut bar_rt, "bar-notice-x-1");
    bar_rt.update(|s, _| s.phase7.bar_pet_visible = false);
    bar_rt.frame(0.016);
    let (_, compact_h) = bar_rt.state.minibar_target_size();
    assert!(compact_h <= 56.0, "expected compact MiniBar height after clearing popups, got {compact_h}");

    // 5. Expiry check: once deadline passes, expired cards automatically leave active_owner_cards
    rt.update(|s, _| {
        s.notices_ui.now_unix_secs = now_s + 200;
    });
    rt.frame(0.016);
    assert!(rt.find("card-tok-guard-1").is_none());

    // 6. SSE JSON engine notifications parse cleanly (zero raw JSON wall) and expanded long-token
    //    details wrap strictly inside the notification card without overflowing right edge!
    let raw_sse = r#"{"id":6,"key":"guard:D:\\PABNA\\hindi-news-portal:Commits need your decision","ts":1797893449,"kind":"guard_pending","severity":"warn","title":"Commits need your decision","body":"Commits failed the checks or could not be checked."}"#;
    let (sse_kind, sse_title, sse_body, is_approval) = watchman_ui::parse_engine_sse_notice(
        "notification",
        raw_sse,
        NoticeKind::Info,
        "Engine notification",
    );
    assert!(is_approval);
    assert_eq!(sse_kind, NoticeKind::Approval);
    assert_eq!(sse_title, "Commits need your decision");
    assert!(sse_body.as_deref().unwrap_or("").contains("hindi-news-portal"));
    assert!(!sse_body.as_deref().unwrap_or("").contains("{\"id\":6"));

    rt.update(|s, _| {
        s.push_notice(
            sse_kind,
            sse_title,
            Some("https://very-long-unbroken-domain.example.com/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/x/y/z?ref=0000111122223333".into()),
            Some("inmem"),
        );
        if let Some(n) = s.notices.last_mut() {
            n.detail_open = true;
        }
    });
    rt.frame(0.016);
    let last_id = rt.state.notices.last().unwrap().id;
    let det_key = format!("notice-detail-{last_id}");
    assert!(rt.find(&det_key).is_some());
    assert_in_bounds(&rt, &det_key, win_w);
}

#[test]
fn phase21_whiteboard_http_api_and_pages_documents_studio() {
    use watchman_ui::state::{DesignMode, NoteViewTab};

    let (win_w, win_h) = (1360.0, 860.0);
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (win_w, win_h),
        Env::new(true, 1.0),
    );
    rt.frame(0.016);

    // 1. Whiteboard auto-detect, block extraction, GPU visual cards, and wm=1 hash theme sync
    assert!(watchman_ui::should_auto_whiteboard("Draw a bar chart of Q1 revenue"));
    let sample_reply = "Here is the Q1 breakdown.\n```whiteboard\n{\"tool\":\"draw_chart\",\"args\":{\"title\":\"Q1 Revenue\",\"labels\":[\"Jan\",\"Feb\",\"Mar\"],\"values\":[12,18,27]}}\n```";
    let (calls, clean) = watchman_ui::extract_whiteboard_calls(sample_reply);
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].tool, "draw_chart");
    assert!(!clean.contains("```whiteboard"));
    let card = watchman_ui::visual_card_from_call(&calls[0].tool, &calls[0].args)
        .expect("visual card for draw_chart");
    assert_eq!(card.values.len(), 3);

    let styled = watchman_ui::with_board_look("http://127.0.0.1:4123/#wm=1&t=abc", true, true);
    assert!(watchman_ui::is_board_link(&styled));
    assert!(styled.contains("theme=dark") && styled.contains("glass=1"));

    rt.update(|s, _| {
        s.navigate(Page::Design);
        s.studio.design_mode = DesignMode::Whiteboard;
        s.studio.wb_visual_cards.push(card);
        s.studio.wb_live_board_url = Some(styled);
    });
    rt.frame(0.016);
    assert!(rt.find("wb-ai-draw-bar").is_some());
    assert!(rt.find("wb-visual-card-0").is_some());
    assert!(rt.find("wb-open-live-tab").is_some());
    assert_in_bounds(&rt, "wb-visual-card-0", win_w);

    // 2. Pages & Notes + Documents Studio: Document Import (CSV), Explainer Page (4 styles),
    //    10-Mode Interactive GPU Diagram (reach + route + SVG), Haru Surgical Edit, & Revisions
    let csv_doc = watchman_ui::import_document_bytes(
        "metrics.csv",
        b"Metric,Value\nLatency,12ms\nFPS,60\n",
    );
    assert!(csv_doc.markdown.contains("| Metric | Value |"));

    rt.update(|s, _| {
        s.navigate(Page::Notes);
        s.mem.selected_note_id = Some("test-explainer-1".into());
        s.mem.note_title = rune::TextEdit::new("Architecture Explainer");
        s.mem.note_body = rune::TextEdit::new(watchman_ui::EXPLAINER_PAGE_TEMPLATE);
        s.mem.note_view_tab = NoteViewTab::Page;
        s.mem.surgical_open = true;
        s.mem.revisions_open = true;
    });
    rt.frame(0.016);
    assert!(rt.find("notes-title-bar").is_some());
    assert!(rt.find("notes-group-toggle").is_some());
    assert!(rt.find("notes-new-explainer-btn").is_some());
    assert!(rt.find("notes-import-doc-btn").is_some());
    assert!(rt.find("note-place-picker-btn").is_some());
    assert!(rt.find("note-tags-editor").is_some());
    assert!(rt.find("note-add-chat-btn").is_some());
    assert!(rt.find("note-export-html-btn").is_some());
    assert!(rt.find("explainer-export-html").is_some());
    assert!(rt.find("interactive-diagram-0").is_some());
    assert!(rt.find("note-surgical-edit-bar").is_some());
    assert!(rt.find("note-revisions-drawer").is_some());

    // Switch explainer style -> Blueprint & check Interactive Diagram Route + Reach
    click(&mut rt, "explainer-style-blueprint");
    assert_eq!(rt.state.mem.explainer_style, watchman_ui::ExplainerStyle::Blueprint);

    let diags = watchman_ui::extract_diagram_blocks(&rt.state.mem.note_body.text);
    assert_eq!(diags.len(), 1);
    let (reach_nodes, _) = watchman_ui::diagram_reach(&diags[0], "ui", "downstream");
    assert!(reach_nodes.contains("board"));
    let (path, _) = watchman_ui::diagram_route(&diags[0], "ui", "board").expect("route ui->board");
    assert_eq!(path.first().map(String::as_str), Some("ui"));
    assert_eq!(path.last().map(String::as_str), Some("board"));
    assert!(watchman_ui::render_diagram_svg(&diags[0]).contains("<svg"));

    // Haru surgical 1-section patch splice leaves untouched sections byte-identical
    let sections = watchman_ui::slice_document_sections(&rt.state.mem.note_body.text);
    let target_sec = sections.last().expect("at least one section").id.clone();
    let (patched, report) = watchman_ui::apply_surgical_section_edit(
        &rt.state.mem.note_body.text,
        &target_sec,
        "<section_patch>\n## 2. Surgical Editing & Revisions\n\nVerified surgical update.\n</section_patch>",
    )
    .expect("surgical splice");
    assert!(patched.contains("Verified surgical update."));
    assert!(report.untouched_sections >= 1);
    assert!(patched.contains("Watchman Local-First Pipeline"));
}

#[test]
fn phase22_ai_thinking_dots_and_live_agent_activity_across_pages() {
    use watchman_ui::state::{
        ActivityKind, ActivityStep, DesignMode, SessionTurn, SubagentRun,
    };

    let (win_w, win_h) = (1360.0, 860.0);
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (win_w, win_h),
        Env::new(true, 1.0),
    );
    rt.frame(0.016);

    // 1. Chat page: when user sends "hi" and UMA is busy, shows clean inline provider icon + thinking dots!
    rt.update(|s, _| {
        s.navigate(Page::Chat);
        s.uma.busy = true;
        s.uma.thinking_status = "Thinking via Claude Sonnet…".into();
        s.uma.thinking_started_secs = 1.0;
        s.thinking_anim_secs = 2.4;
    });
    rt.frame(0.016);
    assert!(rt.find("chat-thinking-inline").is_some());
    assert_in_bounds(&rt, "chat-thinking-inline", win_w);

    // 2. Session page: Main agent pending + 2 active subagents working simultaneously!
    rt.update(|s, _| {
        s.navigate(Page::Workspace);
        s.new_session();
        if let Some(sess) = s.sessions.get_mut(s.active_session) {
            sess.busy = true;
            sess.turns.push(SessionTurn {
                id: 99,
                agent: "claude".into(),
                model: "claude-sonnet-4-6".into(),
                user_prompt: "Fix thinking indicator".into(),
                attachments: Vec::new(),
                work_summary: "Editing crates/watchman-ui/src/lib.rs".into(),
                work_open: true,
                phases: Vec::new(),
                subagents: vec![
                    SubagentRun {
                        id: "sub-1".into(),
                        name: "Codebase Scout".into(),
                        type_name: "scout".into(),
                        model: "claude-haiku".into(),
                        brief: "Inspecting chat & session transcripts".into(),
                        active: true,
                        failed: false,
                        open: false,
                        steps: vec![ActivityStep {
                            id: 1,
                            kind: ActivityKind::Research,
                            verb: "Read".into(),
                            target: "pages/chat/thread.rs".into(),
                            stat: None,
                            detail_markdown: None,
                            expanded: false,
                            succeeded: true,
                        }],
                        report: None,
                    },
                    SubagentRun {
                        id: "sub-2".into(),
                        name: "Test Reviewer".into(),
                        type_name: "reviewer".into(),
                        model: "claude-sonnet".into(),
                        brief: "Checking edge cases".into(),
                        active: true,
                        failed: false,
                        open: false,
                        steps: Vec::new(),
                        report: None,
                    },
                ],
                assistant_markdown: String::new(),
                pending: true,
                timestamp: "now".into(),
                duration: "…".into(),
                metrics_tooltip: "claude".into(),
                copied: false,
            });
        }
    });
    rt.frame(0.016);
    assert!(rt.find("work-fold-99").is_some());
    assert!(
        rt.find("turn-thinking-99").is_none(),
        "must show clean borderless inline work-fold — never a heavy floating turn-thinking card"
    );
    assert!(rt.find("subagent-row-sub-1").is_some());
    assert!(rt.find("subagent-row-sub-2").is_some());
    assert_in_bounds(&rt, "work-fold-99", win_w);

    // Once streaming tokens start arriving, streaming footer pulse stays visible until pending=false
    rt.update(|s, _| {
        let idx = s.active_session;
        s.sessions[idx].turns[0].assistant_markdown = "Working on the patch now…".into();
    });
    rt.frame(0.016);
    assert!(rt.find("turn-streaming-99").is_some());
    assert!(rt.find("turn-thinking-99").is_none());

    // 3. Design Whiteboard AI Draw shows live thinking card while wb_busy
    rt.update(|s, _| {
        s.navigate(Page::Design);
        s.studio.design_mode = DesignMode::Whiteboard;
        s.studio.wb_busy = true;
    });
    rt.frame(0.016);
    assert!(rt.find("wb-thinking-card").is_some());
}

#[test]
fn phase23_task_board_drawer_all_tabs_and_actions() {
    use watchman_ui::{
        RealTestResult, RealTestSpec, TaskBoardSnapshot, TaskBoardState, TaskBoardSummary,
        TaskGateResult, TaskHandoff, TaskReview, TaskScratchpadEntry, TaskTraceEvent,
        state::TaskBoardTab,
    };

    let (win_w, win_h) = (1360.0, 860.0);
    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (win_w, win_h),
        Env::new(true, 1.0),
    );
    rt.frame(0.016);

    // 1. Clicking footer `Tasks` opens the 1:1 Task Blackboard Drawer (empty state first)
    click(&mut rt, "footer-tasks");
    assert!(rt.state.tasks_drawer_open);
    assert!(rt.find("task-board-drawer").is_some());
    assert!(rt.find("task-board-empty").is_some());
    assert_in_bounds(&rt, "task-board-drawer", win_w);

    // 2. Toggle inline `+ New task` form
    click(&mut rt, "task-board-new-btn");
    assert!(rt.find("task-board-create-form").is_some());
    assert!(rt.find("task-new-title-in").is_some());
    click(&mut rt, "task-create-cancel");
    assert!(rt.find("task-board-create-form").is_none());

    // 3. Populate full live snapshot (Stage & Budget + Approve/Resume + all 4 tabs!)
    rt.update(|s, _| {
        s.task_board.selected_id = Some("task-42".into());
        s.task_board.tasks = vec![TaskBoardSummary {
            task_id: "task-42".into(),
            title: "Port TaskBoardDrawer 1:1".into(),
            stage: "review".into(),
            status: "waiting_approval".into(),
            iteration: 2,
            max_iterations: 8,
            cost_usd: 0.145,
            max_cost_usd: 2.0,
            active_agent: Some("claude".into()),
            active_account: Some("work".into()),
            updated_at: Some("19:40:00".into()),
            is_orch_only: false,
        }];
        s.task_board.snapshot = Some(TaskBoardSnapshot {
            state: TaskBoardState {
                task_id: "task-42".into(),
                title: "Port TaskBoardDrawer 1:1".into(),
                goal: Some("Full 1:1 task blackboard in pure Rust".into()),
                project_id: Some("watchman-rust".into()),
                project_root: Some("D:\\Projects\\Watchman-RUST".into()),
                lead_agent: Some("claude".into()),
                lead_account: Some("work".into()),
                lead_session_id: None,
                orchestrator_run_id: Some("run-7".into()),
                stage: "review".into(),
                status: "waiting_approval".into(),
                iteration: 2,
                max_iterations: 8,
                cost_usd: 0.145,
                max_cost_usd: 2.0,
                repeated_failures: 1,
                active_agent: Some("claude".into()),
                active_account: Some("work".into()),
                implementer_agent: Some("claude".into()),
                implementer_account: Some("work".into()),
                updated_at: Some("19:40:00".into()),
                created_at: None,
            },
            plan: Some("# Plan".into()),
            acceptance: Vec::new(),
            worker_tasks: Vec::new(),
            scratchpad_tail: vec![TaskScratchpadEntry {
                id: Some("sp-1".into()),
                ts: Some("19:39:00".into()),
                agent: "owner".into(),
                account: None,
                kind: "decision".into(),
                body: "Match TaskBoardDrawer.tsx 1:1".into(),
                refs: vec!["shell/task_board.rs".into()],
            }],
            handoffs: vec![TaskHandoff {
                id: Some("ho-1".into()),
                ts: Some("19:39:30".into()),
                from_agent: "claude".into(),
                from_account: Some("work".into()),
                to_agent: "codex".into(),
                to_account: None,
                worktree_path: None,
                status: None,
                facts: vec!["All 9 engine_api::memory::task* routes wired".into()],
                evidence: vec!["104 engine tests green".into()],
                files_touched: vec!["crates/watchman-ui/src/shell/task_board.rs".into()],
                uncertainties: Vec::new(),
                requested_next_action: "Run desktop GUI test suite".into(),
            }],
            reviews: vec![TaskReview {
                id: Some("rev-1".into()),
                ts: None,
                reviewer_agent: "codex".into(),
                reviewer_account: None,
                verdict: "approve".into(),
                score: 9.6,
                blocking_issues: Vec::new(),
                non_blocking_issues: Vec::new(),
                evidence_checked: vec!["cargo test -p watchman-desktop".into()],
                recommended_next_step: Some("Ship".into()),
            }],
            gates: vec![TaskGateResult {
                id: Some("gate-1".into()),
                ts: None,
                agent: Some("codex".into()),
                account: None,
                passed: true,
                observed_test_count: Some(39),
                violations: Vec::new(),
                summary: Some("Zero warnings, all tests passed".into()),
            }],
            real_tests: vec![RealTestSpec {
                id: "rt-drawer".into(),
                title: "TaskBoardDrawer renders all tabs".into(),
                target_component: "TaskBoardDrawer".into(),
                command: "cargo test -p watchman-desktop phase23".into(),
                expected_behavior: "Scratchpad, Handoffs, Reviews & Gates, and Trace render".into(),
            }],
            test_results: vec![RealTestResult {
                test_id: "rt-drawer".into(),
                command: "cargo test -p watchman-desktop phase23".into(),
                exit_code: 0,
                passed: true,
                observed_output: "test result: ok. 1 passed".into(),
                tested_by_agent: "codex".into(),
                tested_by_account: None,
                ran_at: Some("19:40:00".into()),
            }],
            recent_trace: vec![TaskTraceEvent {
                ts: Some("19:40:00".into()),
                event: "gate_passed".into(),
                agent: Some("codex".into()),
                account: None,
                model: Some("gpt-5.4".into()),
                latency_ms: Some(380),
                tokens: Some(1200),
                cost_usd: Some(0.015),
            }],
            repo_map_exists: true,
            next_step: None,
        });
    });
    rt.frame(0.016);

    // Stage strip + Approve / Resume buttons visible when waiting_approval; drawer opens on Overview
    assert!(rt.find("task-stage-strip").is_some());
    assert!(rt.find("task-board-approve-btn").is_some());
    assert!(rt.find("task-board-resume-btn").is_some());
    assert_eq!(rt.state.task_board.tab, TaskBoardTab::Overview);

    // Switch through Scratchpad -> Handoffs -> Reviews & Gates -> Trace
    click(&mut rt, "task-tab-scratchpad");
    assert_eq!(rt.state.task_board.tab, TaskBoardTab::Scratchpad);
    assert!(rt.find("task-sp-0").is_some());
    assert!(rt.find("task-pad-body-in").is_some());

    click(&mut rt, "task-tab-handoffs");
    assert_eq!(rt.state.task_board.tab, TaskBoardTab::Handoffs);
    assert!(rt.find("task-ho-0").is_some());

    click(&mut rt, "task-tab-reviews");
    assert_eq!(rt.state.task_board.tab, TaskBoardTab::Reviews);
    assert!(rt.find("task-rt-rt-drawer").is_some());
    assert!(rt.find("task-gate-0").is_some());
    assert!(rt.find("task-rev-0").is_some());

    click(&mut rt, "task-tab-trace");
    assert_eq!(rt.state.task_board.tab, TaskBoardTab::Trace);
    assert!(rt.find("task-trace-0").is_some());

    // Close drawer cleanly
    click(&mut rt, "task-board-close-btn");
    assert!(!rt.state.tasks_drawer_open);
    assert!(rt.find("task-board-drawer").is_none());
}

#[test]
fn phase24_session_turn_actions_chat_growth_and_settings_apis() {
    use watchman_ui::state::{
        DnaTopTab, ProfileTab, SessionPopover, SessionRecord, SessionTurn, UmaDrawer,
    };
    use watchman_ui::{SkillFullRecord, SocialGrowthTopic};

    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (1280.0, 820.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    // 1. Session turn actions: Copy, Save to Notes, and Ask Second Opinion
    rt.update(|s, _| {
        s.engine.projects.push(watchman_ui::ProjectItem {
            id: "watchman-rust".into(),
            name: "Watchman-RUST".into(),
            path: "D:/Projects/Watchman-RUST".into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 0,
            deletions: 0,
        });
        s.sessions.push(SessionRecord {
            id: "sess-p24".into(),
            title: "Phase 24 Session".into(),
            agent: "codex".into(),
            model: "gpt-5.4".into(),
            project_path: "D:/Projects/Watchman-RUST".into(),
            branch: "main".into(),
            updated: "now".into(),
            busy: false,
            status_done: true,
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
            prefix_stability: Default::default(),
            last_prefix_status: None,
            review_open: false,
            edited_files: Vec::new(),
            subagents: Vec::new(),
            operator_enabled: false,
            saved_drafts: Vec::new(),
            pending_plan: None,
            orch_proposal: None,
            orch_run: None,
            turn_gen: 0,
            is_new_project: false,
            turns: vec![SessionTurn {
                id: 2401,
                agent: "codex".into(),
                model: "gpt-5.4".into(),
                user_prompt: "Audit leftover endpoints".into(),
                attachments: Vec::new(),
                work_summary: String::new(),
                work_open: false,
                phases: Vec::new(),
                subagents: Vec::new(),
                assistant_markdown: "All leftover API endpoints are now wired end-to-end.".into(),
                pending: false,
                timestamp: "20:20".into(),
                duration: "1.2s".into(),
                metrics_tooltip: String::new(),
                copied: false,
            }],
        });
        s.active_session = s.sessions.len() - 1;
        s.navigate(Page::Workspace);
    });
    rt.frame(0.016);

    assert!(rt.find("turn-copy-2401").is_some());
    assert!(rt.find("turn-note-2401").is_some());
    assert!(rt.find("turn-opinion-2401").is_some());

    click(&mut rt, "turn-copy-2401");
    assert!(rt.state.sessions[rt.state.active_session].turns[0].copied);

    click(&mut rt, "turn-opinion-2401");
    assert!(rt.state.session_input.text.contains("Second opinion request"));
    assert_eq!(rt.state.active_popover, Some(SessionPopover::Model));

    // 2. Chat Social Growth Copilot & Post Scheduler drawer
    rt.update(|s, _| {
        s.active_popover = None;
        s.navigate(Page::Chat);
        s.uma.growth.topics.push(SocialGrowthTopic {
            title: "Pure Rust GPU desktop engines".into(),
            platform: "x".into(),
            signal: "High developer momentum".into(),
            delta: "+42%".into(),
        });
        s.uma.growth.best_times = vec!["09:00".into(), "14:30".into()];
        s.uma_toggle_growth_drawer();
    });
    rt.frame(0.016);

    assert_eq!(rt.state.uma.active_drawer, Some(UmaDrawer::Growth));
    assert!(rt.find("uma-growth-drawer").is_some());
    assert!(rt.find("uma-growth-toggle").is_some());
    assert!(rt.find("uma-growth-topic-draft-0").is_some());
    assert!(rt.find("uma-growth-topic-sig-0").is_some());

    click(&mut rt, "uma-growth-topic-draft-0");
    assert!(rt.state.uma.growth_draft_input.text.contains("Pure Rust GPU desktop engines"));

    click(&mut rt, "uma-growth-schedule-btn");
    assert_eq!(rt.state.uma.growth.scheduled.len(), 1);
    let sched_id = rt.state.uma.growth.scheduled[0].id.clone();
    click(&mut rt, &format!("uma-sched-del-{sched_id}"));
    assert!(rt.state.uma.growth.scheduled.is_empty());

    // 3. Settings Guards: Adopt Baseline
    rt.update(|s, _| s.open_settings(SettingsSection::Guards));
    rt.frame(0.016);
    assert!(rt.find("guard-adopt-baseline-btn").is_some());
    click(&mut rt, "guard-adopt-baseline-btn");

    // 4. Settings Skills: Category + Assign to Project
    rt.update(|s, _| {
        s.agent_sec.skills_list.push(SkillFullRecord {
            name: "audit-helper".into(),
            description: "Checks APIs".into(),
            category: "general".into(),
            path: "C:/skills/audit-helper/SKILL.md".into(),
            enabled: true,
        });
        s.agent_sec.skill_view_name = Some("audit-helper".into());
        s.open_settings(SettingsSection::Skills);
    });
    rt.frame(0.016);
    assert!(rt.find("skill-panel-assign-project").is_some());
    assert!(rt.find("skill-panel-cat-workflow").is_some());
    click(&mut rt, "skill-panel-cat-workflow");
    assert_eq!(rt.state.agent_sec.skills_list[0].category, "workflow");

    // 5. Settings DNA › Agent: Reflect Soul, Query AI DNA, Ingest KB
    rt.update(|s, _| {
        s.open_settings(SettingsSection::Dna);
        s.set_dna_top_tab(DnaTopTab::Agent);
        s.dna.kb_query_input = rune::TextEdit::new("release policy");
        s.dna.kb_ingest_title = rune::TextEdit::new("Zero Warnings Rule");
        s.dna.kb_ingest_body = rune::TextEdit::new("Always ship with 0 rustc warnings.");
    });
    rt.frame(0.016);
    assert!(rt.find("dna-soul-reflect-btn").is_some());
    assert!(rt.find("dna-ai-query-btn").is_some());
    assert!(rt.find("dna-kb-ingest-btn").is_some());
    click(&mut rt, "dna-ai-query-btn");
    assert!(rt.state.dna.ai_query_result.is_some());
    click(&mut rt, "dna-kb-ingest-btn");
    assert!(rt.state.dna.kb_ingest_title.text.is_empty());

    // 6. Settings Profile › Payments: Refresh Signing Requests Queue
    rt.update(|s, _| {
        s.open_settings(SettingsSection::Profile);
        s.profile.tab = ProfileTab::Payments;
    });
    rt.frame(0.016);
    assert!(rt.find("crypto-refresh-requests-btn").is_some());
    click(&mut rt, "crypto-refresh-requests-btn");

    // 7. Settings Voice: Streaming TTS + Gemini Live Session Probes
    rt.update(|s, _| s.open_settings(SettingsSection::Voice));
    rt.frame(0.016);
    assert!(rt.find("voice-stream-tts-btn").is_some());
    assert!(rt.find("voice-gemini-live-btn").is_some());
    click(&mut rt, "voice-stream-tts-btn");
    click(&mut rt, "voice-gemini-live-btn");
}

#[test]
fn phase25_watchman_live_stage_camera_screen_notes_and_security() {
    use watchman_ui::{LiveRoomAudioMode, LiveSpeakRequest, UmaMeetingVoiceMode, WatchmanLiveMode};

    let mut rt = Runtime::new(
        WatchmanState::default(),
        view,
        (1280.0, 820.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    // 1. Open inline Uma Live directly from Chat composer video button
    rt.update(|s, _| s.navigate(Page::Chat));
    rt.frame(0.016);
    assert!(rt.find("uma-live-btn").is_some());
    click(&mut rt, "uma-live-btn");
    assert!(rt.state.live.open);
    assert_eq!(rt.state.live.mode, WatchmanLiveMode::Uma);
    assert!(rt.find("watchman-live-stage").is_some());
    assert!(rt.find("live-tile-uma").is_some());
    assert!(rt.find("live-tile-local").is_some());
    assert_eq!(rt.state.live.tiles[0].id, "uma");
    assert_eq!(rt.state.live.tiles[1].id, "local");

    // 1b. Drag Uma tile over Local tile -> triggers rubber jelly physics & swaps slots 0 <-> 1!
    let (ux, uy) = rt.find("live-tile-uma").unwrap();
    let (lx, ly) = rt.find("live-tile-local").unwrap();
    rt.pointer_down(ux, uy);
    rt.frame(0.016);
    assert_eq!(rt.state.live.dragging_tile_id.as_deref(), Some("uma"));
    for step in 1..=6 {
        let frac = step as f32 / 6.0;
        rt.pointer_move(ux + (lx - ux) * frac, uy + (ly - uy) * frac);
        rt.frame(0.016);
    }
    let uma_deform_active = rt
        .state
        .live
        .tiles
        .iter()
        .find(|t| t.id == "uma")
        .map(|t| t.deform.is_active())
        .unwrap_or(false);
    assert!(uma_deform_active, "dragging tile should activate continuous jelly physics");
    rt.pointer_up(lx, ly);
    for _ in 0..8 {
        rt.frame(0.016);
    }
    assert!(rt.state.live.dragging_tile_id.is_none());
    assert_eq!(rt.state.live.tiles[0].id, "local");
    assert_eq!(rt.state.live.tiles[1].id, "uma");

    // Swapped order must persist across sync_tiles() updates
    rt.update(|s, _| s.live.sync_tiles());
    rt.frame(0.016);
    assert_eq!(rt.state.live.tiles[0].id, "local");
    assert_eq!(rt.state.live.tiles[1].id, "uma");

    // 1c. Tapping Uma while speaking interrupts active bubble
    rt.update(|s, _| {
        s.live.uma_bubble = Some(watchman_ui::state::LiveBubble {
            id: "test-uma-spk".into(),
            sender: "Uma".into(),
            text: "Speaking test".into(),
            expires_at_secs: s.live.anim_secs + 10.0,
        });
    });
    rt.frame(0.016);
    let (ux2, uy2) = rt.find("live-tile-uma").unwrap();
    rt.pointer_down(ux2, uy2);
    rt.pointer_up(ux2, uy2);
    rt.frame(0.016);
    assert!(rt.state.live.uma_bubble.is_none());

    // 2. Toggle Mic, Camera, Fit-All, Expand/Collapse, and Uma Voice Mode (Talk -> OnDemand -> Silent)
    click(&mut rt, "live-mic-btn");
    assert!(rt.state.live.mic_on);
    click(&mut rt, "live-cam-btn");
    assert!(rt.state.live.cam_on);
    click(&mut rt, "live-fit-btn");
    assert!(rt.state.live.fit_all);
    click(&mut rt, "live-expand-btn");
    assert!(rt.state.live.expanded);
    click(&mut rt, "live-expand-btn");
    assert!(!rt.state.live.expanded);

    click(&mut rt, "live-uma-mode-btn");
    assert_eq!(rt.state.live.uma_voice_mode, UmaMeetingVoiceMode::OnDemand);
    click(&mut rt, "live-uma-mode-btn");
    assert_eq!(rt.state.live.uma_voice_mode, UmaMeetingVoiceMode::Silent);

    // 3. Screen/Window Picker -> select Entire Screen -> adds live screen tile
    rt.frame(0.35);
    click(&mut rt, "live-screen-btn");
    assert!(rt.state.live.screen_picker_open);
    assert!(rt.find("live-screen-picker").is_some());
    click(&mut rt, "live-scr-tab-disp");
    assert!(rt.find("live-src-card-display:1").is_some());
    click(&mut rt, "live-src-card-display:1");
    assert!(rt.state.live.screen_on);
    assert!(rt.find("live-tile-screen").is_some());

    // 4. Ephemeral Live Stage Chat Bubble + Meeting Scribe Auto-Note
    rt.update(|s, _| {
        s.live.chat_input = rune::TextEdit::new("We decided to launch Watchman Live v1 today.");
    });
    rt.frame(0.016);
    click(&mut rt, "live-stage-chat-send");
    assert!(rt.state.live.local_bubble.is_some());
    assert!(rt.find("live-ephemeral-bubbles").is_some());
    assert!(rt.state.live.meeting_notes_saved >= 1);

    // 5. Room Security & Guest Audio Moderation Popover (Password Lock + Hard Mute + Speak Request)
    rt.update(|s, _| {
        s.live.policy.speak_requests.push(LiveSpeakRequest {
            identity: "guest-abc".into(),
            name: "Priya".into(),
            requested_at: 100,
        });
    });
    click(&mut rt, "live-security-btn");
    assert!(rt.find("live-security-popover").is_some());
    rt.update(|s, _| {
        s.live.room_password_input = rune::TextEdit::new("secret123");
    });
    rt.frame(0.016);
    click(&mut rt, "live-room-lock-btn");
    assert!(rt.state.live.policy.password_protected);
    click(&mut rt, "live-audio-hard-mute");
    assert_eq!(rt.state.live.policy.audio_mode, LiveRoomAudioMode::HardMute);
    click(&mut rt, "live-speak-allow-guest-abc");
    assert!(rt.state.live.policy.allowed_speakers.contains(&"guest-abc".to_string()));
    click(&mut rt, "live-mute-all-btn");
    assert!(rt.state.live.policy.allowed_speakers.is_empty());
    click(&mut rt, "live-security-close");

    // 6. Record Meeting toggle + Share Link copy + Close cleanly
    click(&mut rt, "live-rec-btn");
    assert!(rt.state.live.recording);
    click(&mut rt, "live-rec-btn");
    assert!(!rt.state.live.recording);
    click(&mut rt, "live-share-btn");
    assert!(rt.state.live.copied_link);
    click(&mut rt, "live-stage-close-btn");
    assert!(!rt.state.live.open);

    // 7. Team Live Stage launch directly from Settings › Team
    rt.update(|s, _| s.open_settings(SettingsSection::Team));
    rt.frame(0.016);
    assert!(rt.find("team-live-open-btn").is_some());
    click(&mut rt, "team-live-open-btn");
    assert!(rt.state.live.open);
    assert_eq!(rt.state.live.mode, WatchmanLiveMode::Team);
    assert!(rt.find("watchman-live-stage").is_some());
    click(&mut rt, "live-stage-close-btn");
    assert!(!rt.state.live.open);
}

#[test]
fn phase26_session_orchestration_default_and_all_modes_wired() {
    use watchman_ui::OrchStageJob;
    use watchman_ui::state::MessageMode;

    let mut rt = boot_rt();

    // 1. Default Session mode is Orchestrator ON (Full), visible as active chip
    assert!(rt.state.is_orchestration_active());
    assert!(rt.state.has_mode(MessageMode::Orchestrator));
    assert_eq!(rt.state.orchestration_stage, None);
    assert!(rt.find("active-mode-Orchestrator").is_some());

    // Hard-stop gate: a blank 0-project session opens the Create Project Folder modal (no silent fallback)
    rt.update(|s, _| {
        s.proj.persist_to_disk = false;
        s.proj.prefs.projects.clear();
        s.engine.projects.clear();
        s.session_input = rune::TextEdit::new("hi");
    });
    rt.frame(0.016);
    click(&mut rt, "comp-send");
    assert!(rt.state.sessions[0].orch_proposal.is_none());
    assert!(rt.state.proj.new_project_dialog.is_some());
    assert!(rt.state.notices.is_empty());

    // Bind an active existing project folder so Orchestrator proposals can run for build requests
    let valid_proj_dir = std::env::temp_dir().to_string_lossy().into_owned();
    rt.update(|s, _| {
        s.proj.new_project_dialog = None;
        s.engine.projects.push(watchman_ui::ProjectItem {
            id: "phase26-orch-proj".into(),
            name: "phase26-orch-proj".into(),
            path: valid_proj_dir.clone(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 0,
            deletions: 0,
        });
        s.active_project = 0;
        s.sessions[0].project_path = valid_proj_dir;
        s.sessions[0].is_new_project = false;
    });
    rt.frame(0.016);

    // 2. While Orchestrator is ON, clicking Plan/Draft/Research picks Orchestration Stage!
    click(&mut rt, "comp-plus");
    click(&mut rt, "plus-mode-Plan");
    assert!(rt.state.is_orchestration_active());
    assert_eq!(rt.state.orchestration_stage, Some(OrchStageJob::Planning));
    assert!(rt.state.has_mode(MessageMode::Plan));

    // Sending in Orchestrator Planning stage dispatches PRD stage job & resets stage to Full
    rt.update(|s, _| s.session_input = rune::TextEdit::new("Design our realtime sync PRD"));
    rt.frame(0.016);
    click(&mut rt, "comp-send");
    assert_eq!(rt.state.orchestration_stage, None);
    assert!(!rt.state.sessions.is_empty());
    assert_eq!(rt.state.sessions[0].turns.len(), 2);

    // 3. Full Orchestrator turn opens 1:1 Proposal Card -> Talk more / Research more / Task harness cycle -> Go -> Pause -> Resume -> Wake -> Stop
    rt.update(|s, _| s.session_input = rune::TextEdit::new("Build notifications service and tests"));
    rt.frame(0.016);
    click(&mut rt, "comp-send");
    assert!(rt.state.sessions[0].orch_proposal.is_some());
    assert!(rt.find("orch-proposal-card").is_some());
    assert!(rt.find("orch-talk-more-btn").is_some());
    assert!(rt.find("orch-research-more-btn").is_some());
    if let Some(first_tid) = rt.state.sessions[0]
        .orch_proposal
        .as_ref()
        .and_then(|p| p.tasks.first())
        .map(|t| t.id.clone())
    {
        assert!(rt.find(&format!("orch-task-harness-{first_tid}")).is_some());
        click(&mut rt, &format!("orch-task-harness-{first_tid}"));
    }
    click(&mut rt, "orch-approve-btn");
    assert!(rt.state.sessions[0].orch_proposal.is_none());
    assert!(rt.state.sessions[0].orch_run.is_some());
    assert!(rt.find("orch-run-card").is_some());
    if let Some(first_wk) = rt.state.sessions[0]
        .orch_run
        .as_ref()
        .and_then(|r| r.tasks.first())
        .map(|t| if t.task_id.is_empty() { t.session_id.clone() } else { t.task_id.clone() })
    {
        click(&mut rt, &format!("orch-worker-row-{first_wk}"));
        assert!(rt.state.sessions[0].subagents.iter().any(|sa| sa.id == first_wk && sa.open));
    }
    click(&mut rt, "orch-wake-btn");
    click(&mut rt, "orch-pause-btn");
    assert_eq!(
        rt.state.sessions[0].orch_run.as_ref().unwrap().status,
        "paused"
    );
    click(&mut rt, "orch-resume-btn");
    assert_eq!(
        rt.state.sessions[0].orch_run.as_ref().unwrap().status,
        "active"
    );
    click(&mut rt, "orch-stop-btn");
    assert_eq!(
        rt.state.sessions[0].orch_run.as_ref().unwrap().status,
        "stopped"
    );
    click(&mut rt, "orch-dismiss-run-btn");
    assert!(rt.state.sessions[0].orch_run.is_none());

    // 4. Turn Orchestrator OFF -> test standalone Draft (saves without starting agent), Operator, Research, Whiteboard, Plan
    click(&mut rt, "active-mode-Orchestrator");
    assert!(!rt.state.is_orchestration_active());

    click(&mut rt, "comp-plus");
    click(&mut rt, "plus-mode-Draft");
    assert!(rt.state.has_mode(MessageMode::Draft));
    let turns_before_draft = rt.state.sessions[0].turns.len();
    rt.update(|s, _| s.session_input = rune::TextEdit::new("Remember to check auth expiry tomorrow"));
    rt.frame(0.016);
    click(&mut rt, "comp-send");
    assert_eq!(rt.state.sessions[0].turns.len(), turns_before_draft);
    assert_eq!(rt.state.sessions[0].saved_drafts.len(), 1);
    let draft_id = rt.state.sessions[0].saved_drafts[0].id.clone();
    assert!(rt.find(&format!("session-draft-card-{draft_id}")).is_some());
    click(&mut rt, &format!("draft-edit-{draft_id}"));
    assert!(rt.state.sessions[0].saved_drafts.is_empty());
    assert!(rt.state.session_input.text.contains("auth expiry"));

    // Operator + Research + Whiteboard modes toggle cleanly
    click(&mut rt, "comp-plus");
    click(&mut rt, "plus-mode-Operator");
    assert!(rt.state.has_mode(MessageMode::Operator));
    click(&mut rt, "comp-plus");
    click(&mut rt, "plus-mode-Research");
    assert!(rt.state.has_mode(MessageMode::Research));
    click(&mut rt, "comp-plus");
    click(&mut rt, "plus-mode-Whiteboard");
    assert!(rt.state.has_mode(MessageMode::Whiteboard));

    // Sending with Operator persists `operator_enabled = true` on the session
    click(&mut rt, "comp-send");
    assert!(rt.state.sessions[0].operator_enabled);

    // 5. Plan Preview Card -> Approve & Build dispatches approved plan
    rt.update(|s, _| {
        s.notices.clear();
        s.sessions[0].busy = false;
        s.sessions[0].turns.clear();
        s.sessions[0].pending_plan = Some(watchman_ui::state::SessionPlanPreview {
            id: "plan-test-1".into(),
            title: "Migrate OAuth Tokens".into(),
            markdown: "# Migrate OAuth Tokens\n\n1. Add column\n2. Migrate rows".into(),
            approved: false,
        });
    });
    rt.frame(0.016);
    assert!(rt.find("plan-preview-card").is_some());
    click(&mut rt, "plan-approve-btn");
    assert!(rt.state.sessions[0].pending_plan.as_ref().unwrap().approved);

    // 6. Composer Context "Compact now" is wired and compacts session cleanly
    rt.update(|s, _| {
        s.notices.clear();
        s.sessions[0].busy = false;
        s.sessions[0].context_pct = 68;
        s.sessions[0].cache_warm = true;
    });
    rt.frame(0.016);
    click(&mut rt, "comp-context-meter");
    assert!(rt.find("ctx-compact-btn").is_some());
    click(&mut rt, "ctx-compact-btn");
    assert_eq!(rt.state.sessions[0].context_pct, 0);
    assert!(!rt.state.sessions[0].cache_warm);
}

#[test]
fn phase26_remove_project_strips_proxy_auditor_and_dedups_commit_cards() {
    use watchman_ui::{NoticeKind, OwnerCard, ProjectItem, ProxyBrief};

    let mut rt = boot_rt();
    let proj_path = "D:\\Temp\\phase26-demo-repo".to_string();

    // 1. Seed a project with Proxy brief, Auditor folder, duplicate commit-review OwnerCards,
    //    and ensure SSE `guard_pending` notifications never spawn duplicate `Approval x12` toasts.
    rt.update(|s, _| {
        s.proj.persist_to_disk = false;
        s.proj.prefs.projects.clear();
        s.engine.projects.push(ProjectItem {
            id: "phase26-demo-repo-test".into(),
            name: "phase26-demo-repo".into(),
            path: proj_path.clone(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 0,
            deletions: 0,
        });
        s.auto.proxy_config.briefs.push(ProxyBrief {
            project: proj_path.clone(),
            ..Default::default()
        });
        s.auto.audit_state.settings.folders.push(proj_path.clone());
        s.auto.audit_state.settings.enabled = true;
        s.auto.selection = Some(watchman_ui::state::BuiltinSelection::Proxy(Some(
            proj_path.clone(),
        )));

        let now = s.notices_ui.now_unix_secs;
        s.notices_ui.pending_cards.push(OwnerCard {
            token: "tok-commit-old".into(),
            title: "Commits in D:/Temp/phase26-demo-repo cannot be judged: no recorded start".into(),
            source: "commit-integration".into(),
            project: "phase26-demo-repo".into(),
            severity: 2,
            created_at: now - 30,
            expires_at: now + 300,
            ..Default::default()
        });
        s.notices_ui.pending_cards.push(OwnerCard {
            token: "tok-commit-new".into(),
            title: "Commits in D:/Temp/phase26-demo-repo cannot be judged: no recorded start".into(),
            source: "commit-integration".into(),
            project: "D:/Temp/phase26-demo-repo".into(),
            severity: 2,
            created_at: now - 5,
            expires_at: now + 300,
            ..Default::default()
        });

        // SSE guard_pending pings must NEVER push redundant Approval notice toasts
        let raw_guard_sse = r#"{"id":6,"key":"guard:D:\\Temp\\phase26-demo-repo:Commits need your decision","kind":"guard_pending","severity":"warn","title":"Commits need your decision","body":"Commits failed"}"#;
        s.handle_notify_sse_event("notification", raw_guard_sse);
        s.handle_owner_sse_event("guard_pending", raw_guard_sse);
    });
    rt.frame(0.016);

    // Duplicate commit-review cards for the same project/source/title deduplicate to 1 (the newest)
    let active = rt.state.active_owner_cards();
    assert_eq!(active.len(), 1);
    assert_eq!(active[0].token, "tok-commit-new");
    // No duplicate Approval notice pill was pushed into `notices`
    assert!(
        rt.state
            .notices
            .iter()
            .all(|n| n.kind != NoticeKind::Approval),
        "guard_pending SSE must never push redundant Approval toast pills"
    );

    // 2. Removing the project immediately strips its Proxy brief, Auditor folder, selection,
    //    and suppresses all pending commit-review OwnerCards for that project!
    rt.update(|s, _| {
        s.confirm_remove_project(proj_path.clone());
    });
    rt.frame(0.016);

    assert!(rt.state.auto.proxy_config.briefs.is_empty());
    assert!(rt.state.auto.audit_state.settings.folders.is_empty());
    assert!(!rt.state.auto.audit_state.settings.enabled);
    assert!(rt.state.auto.selection.is_none());
    assert!(rt.state.active_owner_cards().is_empty());
    assert!(rt.state.engine.projects.is_empty());
    assert!(rt.state.current_project().is_none());

    // Even if an older engine snapshot still includes an archived project, `current_project()`
    // never returns it (so Settings -> Archive -> Conversations never displays archived projects).
    rt.update(|s, _| {
        s.proj.appearance_mut(&proj_path).archived = true;
        s.engine.projects.push(ProjectItem {
            id: "phase26-demo-repo".into(),
            name: "phase26-demo-repo".into(),
            path: proj_path.clone(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 0,
            deletions: 0,
        });
        s.open_settings(SettingsSection::Archive);
        s.wp_pages.archive_tab = watchman_ui::state::ArchiveSettingsTab::Conversations;
    });
    rt.frame(0.016);
    assert!(rt.state.current_project().is_none());
}

#[test]
fn phase27_rail_new_blank_project_groups_voice_and_models_layout() {
    let mut rt = boot_rt();
    rt.update(|s, _| {
        s.proj.persist_to_disk = false;
        s.proj.prefs.groups.clear();
        s.proj.prefs.projects.clear();
    });
    rt.frame(0.016);

    // 1. Project Rail exposes New project (blank session), Open project folder, and New group
    assert!(rt.find("rail-new-project-btn").is_some());
    assert!(rt.find("rail-add-project-btn").is_some());
    assert!(rt.find("rail-new-group-btn").is_some());

    // Clicking Sparkles opens a blank "New project" session with no folder bound
    click(&mut rt, "rail-new-project-btn");
    assert_eq!(rt.state.page, Page::Workspace);
    assert_eq!(rt.state.sessions[0].title, "New project");
    assert!(rt.state.sessions[0].project_path.is_empty());

    // Creating a group renders its per-group `+` Add project button & empty-state button
    click(&mut rt, "rail-new-group-btn");
    assert!(!rt.state.proj.prefs.groups.is_empty());
    assert!(rt.find("rail-grp-add-proj-0").is_some());
    assert!(rt.find("rail-grp-empty-add-0").is_some());

    // 2. Settings -> Agents -> Models keeps `Read now` strictly in bounds even with 3 long sources
    rt.update(|s, _| {
        s.open_settings(SettingsSection::Agents);
        s.agents_full.tab = watchman_ui::state::AgentsFullTab::Models;
        s.agents_full.model_table.sources = vec![
            watchman_ui::OrchModelSource {
                name: "Artificial Analysis Intelligence Index, leaderboard".into(),
                ok: true,
                read: 43,
                error: None,
            },
            watchman_ui::OrchModelSource {
                name: "Artificial Analysis Intelligence Index, model page".into(),
                ok: false,
                read: 0,
                error: Some("timeout".into()),
            },
            watchman_ui::OrchModelSource {
                name: "Artificial Analysis Intelligence Index, prices".into(),
                ok: true,
                read: 310,
                error: None,
            },
        ];
    });
    rt.frame(0.016);
    assert_in_bounds(&rt, "ag-models-read-now", 1280.0);

    // 3. Incode model picker ALWAYS shows ALL bare API providers (Anthropic, OpenAI, Gemini,
    //    Z.ai, OpenRouter, Fal.ai, Runware, Atlas Cloud) — separate from Subscription CLIs!
    rt.update(|s, _| {
        s.close_settings();
        s.active_popover = Some(watchman_ui::state::SessionPopover::Model);
        s.model_provider_tab = "incode".into();
        s.model_api_company_filter = None;
    });
    rt.frame(0.016);
    for route in ["anthropic", "openai", "gemini", "zai", "openrouter", "fal", "runware", "atlascloud"] {
        assert!(
            rt.find(&format!("api-co-{route}")).is_some(),
            "expected API provider `{route}` icon in Incode model picker"
        );
    }
}

#[test]
fn phase28_hands_free_3d_blob_minimized_controls_and_page_silence() {
    use watchman_ui::shell::blob_3d::ExpressiveEmotion;
    use watchman_ui::shell::hands_free_stage::resolve_hands_free_emotion;
    use watchman_ui::state::VoiceScope;

    let win_w = 1280.0_f32;
    let mut rt = boot_rt();

    // 1. Hands-Free ON in Chat mounts 3D blob overlay + compact docked controls bar
    rt.update(|s, _| {
        s.navigate(Page::Chat);
        s.toggle_composer_hands_free();
    });
    rt.frame(0.016);
    rt.frame(0.016);

    assert!(rt.state.voice.hands_free);
    assert!(!rt.state.composer_voice.hands_free_paused_by_nav);
    assert_eq!(rt.state.current_voice_surface(), VoiceScope::Chat);
    assert!(rt.find("hf-blob-overlay").is_some());
    assert!(rt.find("hf-blob-3d").is_some());
    assert!(rt.find("hf-docked-bar").is_some());
    assert!(rt.find("hf-btn-mic").is_some());
    assert!(rt.find("hf-btn-minimize").is_some());
    assert!(rt.find("hf-btn-end").is_some());
    assert_in_bounds(&rt, "hf-docked-bar", win_w);

    // 2. Clicking hf-btn-minimize shrinks to compact PILL_STAGE while keeping blob & bar mounted
    click(&mut rt, "hf-btn-minimize");
    assert!(rt.state.composer_voice.hands_free_minimized);
    assert!(rt.find("hf-blob-overlay").is_some());
    assert!(rt.find("hf-blob-3d").is_some());
    assert!(rt.find("hf-docked-bar").is_some());
    // Clicking again restores full PANEL_STAGE
    click(&mut rt, "hf-btn-minimize");
    assert!(!rt.state.composer_voice.hands_free_minimized);

    // 3. Clicking hf-btn-mic mutes mic while keeping Hands-Free ON; muted transcripts are dropped
    click(&mut rt, "hf-btn-mic");
    assert!(rt.state.voice.hands_free);
    assert!(rt.state.composer_voice.hands_free_muted);
    rt.update(|s, _| s.handle_composer_voice_transcript("this must not be written while muted"));
    assert!(rt.state.chat_input.text.is_empty());
    click(&mut rt, "hf-btn-mic");
    assert!(!rt.state.composer_voice.hands_free_muted);

    // Keep minimized=true across navigation to verify state preservation
    click(&mut rt, "hf-btn-minimize");
    assert!(rt.state.composer_voice.hands_free_minimized);

    // Clear any initial Hands-Free greeting queue before testing per-scope sentence queueing
    rt.update(|s, _| {
        s.composer_voice.tts_queues.clear();
        s.composer_voice.active_tts_scope = None;
        s.composer_voice.active_tts_remaining.clear();
        s.composer_voice.speaking = false;
    });

    // Queue a 2-sentence TTS reply on Chat (sentence 1 starts active, sentence 2 stays queued)
    rt.update(|s, _| {
        s.speak_reply_if_enabled("First sentence on chat. Second sentence queued.");
    });
    assert_eq!(
        rt.state.composer_voice.active_tts_scope,
        Some(VoiceScope::Chat)
    );
    assert_eq!(rt.state.composer_voice.active_tts_remaining.len(), 1);
    assert_eq!(
        rt.state
            .composer_voice
            .tts_queues
            .get(&VoiceScope::Chat)
            .map(|q| q.len()),
        Some(1)
    );

    // 4. Navigating Chat -> Memory pauses Hands-Free, hides blob & bar, requeues active TTS,
    //    and drops off-page transcripts so nothing writes to hidden session_input or chat_input!
    rt.update(|s, _| s.navigate(Page::Memory));
    rt.frame(0.016);
    assert!(rt.state.voice.hands_free);
    assert!(rt.state.composer_voice.hands_free_paused_by_nav);
    assert_eq!(rt.state.current_voice_surface(), VoiceScope::Other);
    assert!(rt.find("hf-blob-overlay").is_none());
    assert!(rt.find("hf-docked-bar").is_none());
    assert!(rt.state.composer_voice.active_tts_scope.is_none());
    assert_eq!(
        rt.state
            .composer_voice
            .tts_queues
            .get(&VoiceScope::Chat)
            .map(|q| q.len()),
        Some(2),
        "departed Chat sentence must be pushed back onto front of Chat TTS queue"
    );
    rt.update(|s, _| s.handle_composer_voice_transcript("off page noise must not leak"));
    assert!(rt.state.session_input.text.is_empty());
    assert!(rt.state.chat_input.text.is_empty());

    // Opening Settings also keeps Hands-Free paused & hidden
    rt.update(|s, _| s.open_settings(SettingsSection::Voice));
    rt.frame(0.016);
    assert!(rt.state.composer_voice.hands_free_paused_by_nav);
    assert!(rt.find("hf-blob-overlay").is_none());
    assert!(rt.find("hf-docked-bar").is_none());
    // Settings -> Voice -> Mode exposes Extra large avatar size option
    click(&mut rt, "voice-set-tab-mode");
    assert!(rt.find("voice-avsz-extra-large").is_some());

    // 5. Navigating back to Chat auto-resumes Hands-Free, restores blob & bar (preserving minimized!),
    //    and pumps the suspended Chat TTS queue immediately!
    rt.update(|s, _| s.navigate(Page::Chat));
    rt.frame(0.016);
    assert!(!rt.state.composer_voice.hands_free_paused_by_nav);
    assert!(rt.state.composer_voice.hands_free_minimized);
    assert!(rt.find("hf-blob-overlay").is_some());
    assert!(rt.find("hf-blob-3d").is_some());
    assert!(rt.find("hf-docked-bar").is_some());
    assert_eq!(
        rt.state.composer_voice.active_tts_scope,
        Some(VoiceScope::Chat)
    );

    // Clicking the 3D blob while speaking interrupts TTS -> Startled emotion
    click(&mut rt, "hf-blob-hit");
    assert!(rt.state.composer_voice.active_tts_scope.is_none());
    assert_eq!(resolve_hands_free_emotion(&rt.state), ExpressiveEmotion::Startled);

    // 6. Exact same Hands-Free 3D blob + minimize + page silence & resume works in Session!
    rt.update(|s, _| {
        s.composer_voice.hands_free_minimized = false;
        s.navigate(Page::Workspace);
    });
    rt.frame(0.5);
    rt.frame(0.5);
    assert!(matches!(
        rt.state.current_voice_surface(),
        VoiceScope::Session(_)
    ));
    assert!(!rt.state.composer_voice.hands_free_paused_by_nav);
    assert!(rt.find("hf-blob-overlay").is_some());
    assert!(rt.find("hf-blob-3d").is_some());
    assert!(rt.find("hf-docked-bar").is_some());
    assert_in_bounds(&rt, "hf-docked-bar", win_w);

    click(&mut rt, "hf-btn-minimize");
    assert!(rt.state.composer_voice.hands_free_minimized);
    assert!(rt.find("hf-blob-3d").is_some());

    // Leaving Session -> Inbox silences & hides; returning -> Session restores!
    rt.update(|s, _| s.navigate(Page::Inbox));
    rt.frame(0.016);
    assert!(rt.state.composer_voice.hands_free_paused_by_nav);
    assert!(rt.find("hf-blob-overlay").is_none());
    assert!(rt.find("hf-docked-bar").is_none());

    rt.update(|s, _| s.navigate(Page::Workspace));
    rt.frame(0.016);
    assert!(!rt.state.composer_voice.hands_free_paused_by_nav);
    assert!(rt.state.composer_voice.hands_free_minimized);
    assert!(rt.find("hf-blob-overlay").is_some());
    assert!(rt.find("hf-docked-bar").is_some());

    // Clicking hf-btn-end cleanly closes Hands-Free voice mode
    click(&mut rt, "hf-btn-end");
    assert!(!rt.state.voice.hands_free);
    assert!(rt.find("hf-blob-overlay").is_none());
    assert!(rt.find("hf-docked-bar").is_none());
}

#[test]
fn phase29_boot_wave_blob_framing_greetings_and_default_cli() {
    use watchman_ui::{
        AgentProviderInfo, VoiceAckKind,
        state::BootPhase,
        voice_ack_line, voice_chat_ack_kind, voice_greeting_line,
    };

    let mut rt = boot_rt();
    rt.frame(0.0);

    // 1. Startup loader: 50% -> EaseTo100 (smooth 1pt/18ms, never teleports!) -> GreenWave -> FadeOut -> Dismissed
    rt.update(|s, _| {
        s.boot.phase = BootPhase::EaseTo100;
        s.boot.best_percent = 100;
        s.boot.shown_percent = 50;
        s.boot.status_text = "All good".into();
        s.boot.opacity = 1.0;
        s.boot.wave_elapsed = -1.0;
        s.boot.last_tick_secs = 1.0;
        s.boot.ease_accum_secs = 0.0;
        s.boot.phase_elapsed_secs = 0.0;
        s.boot.hydrated = true;
    });
    rt.frame(0.016);
    assert!(rt.find("boot-ring").is_some());
    // Even after a huge 2.0s stall tick, bounded dt (<= 50ms) advances only ~2 pts, NEVER skipping EaseTo100!
    rt.update(|s, _| {
        s.tick_boot_splash(3.0);
    });
    assert_eq!(rt.state.boot.phase, BootPhase::EaseTo100);
    assert!(rt.state.boot.shown_percent > 50 && rt.state.boot.shown_percent < 60);

    // Step smoothly at 60 FPS until GreenWave starts (around 0.90s for 50 pts * 18ms)
    let mut t = 3.0;
    for _ in 0..80 {
        t += 0.016;
        rt.update(|s, _| {
            s.tick_boot_splash(t);
        });
        if rt.state.boot.phase == BootPhase::GreenWave {
            break;
        }
    }
    assert_eq!(rt.state.boot.phase, BootPhase::GreenWave);
    assert_eq!(rt.state.boot.shown_percent, 100);
    assert_eq!(rt.state.boot.status_text, "All good");

    // Step through 600ms green wave + 350ms All good hold -> FadeOut -> Dismissed
    for _ in 0..85 {
        t += 0.016;
        rt.update(|s, _| {
            s.tick_boot_splash(t);
        });
    }
    assert_eq!(rt.state.boot.phase, BootPhase::Dismissed);

    // 2. Exact 1:1 Voice Greeting & Immediate Acknowledgements
    assert_eq!(
        voice_greeting_line("Ravi", false, false),
        "Hi, Ravi. Let us start our conversation."
    );
    assert_eq!(
        voice_greeting_line("Ravi", true, true),
        "Welcome back, Ravi. Let us start the session. What is the next task?"
    );
    assert_eq!(
        voice_ack_line(VoiceAckKind::Answer, "Ravi", 0),
        "Okay Ravi, let me find that for you."
    );
    assert_eq!(
        voice_ack_line(VoiceAckKind::Research, "Ravi", 0),
        "Let me do some research for you, Ravi. Give it a little time."
    );
    assert_eq!(
        voice_chat_ack_kind(false, &[(false, "Do you like Rust?".into())], "Yes I love it"),
        VoiceAckKind::Followup
    );

    // 3. Hands-Free 3D Blob renders 1:1 SQUARE (zero cut shoulders!) and sits BEHIND popovers
    rt.update(|s, _| {
        s.navigate(Page::Chat);
        s.profile.name_input = rune::TextEdit::new("Ravi Kumar");
        s.toggle_composer_hands_free();
    });
    rt.frame(0.016);
    assert!(rt.state.composer_voice.hands_free_greeted);
    assert!(rt.find("hf-blob-3d").is_some(), "expected 1:1 square 3D blob");

    // 4. Background Jobs & Research follow Antigravity (active CLI) instead of sticking on Codex
    rt.update(|s, _| {
        s.engine.agents = vec![
            AgentProviderInfo {
                name: "codex".into(),
                label: "Codex".into(),
                installed: true,
                is_api: false,
                models: vec![],
            },
            AgentProviderInfo {
                name: "agy".into(),
                label: "Antigravity".into(),
                installed: true,
                is_api: false,
                models: vec![],
            },
        ];
        s.providers.snapshot.identities.insert(
            "antigravity:default".into(),
            watchman_ui::AccountIdentity {
                signed_in: true,
                email: Some("ravi@example.com".into()),
                plan: Some("pro".into()),
                org: None,
            },
        );
        s.selected_agent = "antigravity".into();
        s.agents_full.bg_cli_tab.clear();
        s.agents_full.res_cli_tab.clear();
        s.sync_default_agent_tabs();
    });
    assert_eq!(rt.state.resolve_default_cli_tab("", true), "antigravity");
}
