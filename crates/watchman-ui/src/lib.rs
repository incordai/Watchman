//! Watchman-RUST core Rune UI crate.

#![forbid(unsafe_code)]

mod heartbeat_loop;
pub mod pages;
pub mod shell;
pub mod state;

pub use watchman_engine::{
    AccountIdentity, ActivityCardRecord, AgentModelInfo, AgentProviderInfo, ApiPoolModel, ApiPoolProvider,
    parse_card_meta_json,
    ApiPoolSnapshot, AuditFindingFull, AuditSettingsFull, BackgroundJobItem, CloudBoxStatus,
    CloudOverview, DirEntryInfo, DnaRelationshipRecord, EmailAccountInfo, EmailSummary, FeedPost,
    FilePreview, FindingRound, GitChangesSnapshot, GitCommitEntry, GitDetailedFile, GitFileChange, GitRefInfo,
    GraphEdgeItem, GraphLayoutMode, GraphNodeItem, InboxWorkItem, InsiCheckItem, InsiErrorIssue,
    InsiErrorsReply, InsiReportFull, InsiTaskItem, JobsSettingsFull, JobsStatusFull,
    LocalModelSlotRecord, LocalRpcServer, MemoryStatsFull, MemoryTopicItem, ModelEdge, ModelNode,
    OAuthProviderStatus, OrchModelSource, OwnerCard, ProjectItem, ProviderAccountRecord,
    ProviderUsageItem,
    ProxyBrief, ProxyDecision, RawMemoryEdge, RawMemoryGraph, RawMemoryNode, ReachDirection,
    RecencyWindow, RecordedProjectItem, RecordedRunItem, RecorderReportFull, RegistryProjectItem,
    RoadmapItem, RuleFullRecord, RunningWork, SelfNodeRecord, SkillFullRecord, SocialGrowthTopic,
    SolvedCallItem, SseHandle,
    LiveRoomAudioMode, LiveScreenSource, LiveSpeakRequest, OrchStageJob, UmaMeetingVoiceMode,
    VoiceAckKind, WatchmanLiveMode, voice_ack_line, voice_chat_ack_kind, voice_greeting_line,
    SyncStatus, SystemResources, TeamPeerRecord, TeamPeersSnapshot, TeamRecord, TopicMergeFull,
    TopicRowFull, TrayAction, UsageGroup, UsageWindow, WorktreeInfo, compute_memory_stats,
    app_log_line,
    check_upgrade_stamp, claim_instance_lock, collapse_effort_model_variants, current_unix_ms,
    load_phone_access_prefs, perform_clean_shutdown, reap_registered_children, record_crash,
    release_instance_lock, start_notifications_stream, start_owner_stream, sync_lan_phone_server,
    take_pending_handoffs, try_handoff_to_running_instance, write_install_stamp,
    DiagramIr, EXPLAINER_PAGE_TEMPLATE, ExplainerStyle, NoteRevision, RealTestResult,
    RealTestSpec, TaskBoardSnapshot, TaskBoardState, TaskBoardSummary, TaskGateResult, TaskHandoff,
    TaskReview, TaskScratchpadEntry, TaskTraceEvent, WhiteboardVisualCard,
    apply_surgical_section_edit,
    diagram_reach, diagram_route, extract_diagram_blocks, extract_whiteboard_calls,
    import_document_bytes, is_board_link, parse_explainer_from_note, render_diagram_svg,
    should_auto_whiteboard, slice_document_sections, visual_card_from_call, with_board_look,
};

pub use state::notices::parse_engine_sse_notice;
pub use watchman_browser::DeviceView;
pub use watchman_kit::NoticeKind;
pub use watchman_theme::{UiFontPreset, WATCHMAN_FAMILIES, WATCHMAN_FONTS, typo, ui_font};
use rune::{Key, KeyEvent, Tx};
use state::WatchmanState;

/// Advances animations, background hook sync, reminders, and polling timers each frame.
/// Topic: desktop shell
pub fn poll(s: &mut WatchmanState, now: f64, tx: &mut Tx) -> bool {
    let mut dirty = s.drain_terminal_clipboard(tx);
    if s.tick_boot_splash(now) {
        tx.request_poll();
        dirty = true;
    }
    if s.app_handle.is_some() {
        s.start_desktop_background_hooks_once();
    }
    if !s.general.ui_font_synced {
        s.general.ui_font_synced = true;
        tx.set_font_families(
            s.general.ui_font.sans_stack(),
            s.general.ui_font.mono_stack(),
        );
        dirty = true;
    }
    if s.poll_browser(now, tx) {
        dirty = true;
    }
    // Periodic 1s UMA timers (25s Computer Use confirmation auto-cancel + local-timezone daily
    // rollover & morning briefing auto-trigger) + live receipt/confirmation countdowns.
    let now_u_tick = watchman_engine::current_unix_ms() / 1000;
    if now_u_tick != s.uma.now_unix {
        let had_confirm = s.uma.pending_cu_confirm.is_some();
        let prev_date = s.uma.feed_date.clone();
        let prev_cards = s.uma.feed_cards.len();
        s.uma.now_unix = now_u_tick;
        s.tick_uma_timers();
        let has_countdown = s.uma.pending_cu_confirm.is_some()
            || s.uma.feed_cards.iter().any(|c| {
                c.kind == "receipt"
                    && c.status == "scheduled_undo"
                    && c.undo_until_unix.unwrap_or(0) > now_u_tick
            });
        if has_countdown
            || had_confirm != s.uma.pending_cu_confirm.is_some()
            || prev_date != s.uma.feed_date
            || prev_cards != s.uma.feed_cards.len()
        {
            dirty = true;
        }
    }
    // Live UMA Chat daily feed bootstrap, 60s background refresh, and dot-field physics
    if !s.settings_open && s.page == state::Page::Chat {
        if !s.uma.feed_loaded && !s.uma.feed_loading {
            s.refresh_uma_chat();
            s.uma.last_poll_secs = now;
            dirty = true;
        } else if now - s.uma.last_poll_secs >= 60.0 {
            s.uma.last_poll_secs = now;
            s.refresh_uma_chat();
            dirty = true;
        }
        // Ensure active greeting dot-field scenes exist & step 60 FPS spring/repulsion physics + light pulses
        if !s.uma.onboarding_dismissed && !s.uma.settings.onboarding_completed {
            let (_, slot) = watchman_engine::current_date_and_slot();
            let key = format!("onboarding:{}", slot.api_key());
            s.uma
                .dot_fields
                .entry(key)
                .or_insert_with(|| pages::chat::dot_field::DotFieldSim::new(slot));
        }
        for c in &s.uma.feed_cards {
            if let Some(slot) = watchman_engine::GreetingSlot::parse_connector(&c.connector, &c.title) {
                let key = format!("{}:{}", c.id, slot.api_key());
                s.uma
                    .dot_fields
                    .entry(key)
                    .or_insert_with(|| pages::chat::dot_field::DotFieldSim::new(slot));
            }
        }
        if !s.uma.dot_fields.is_empty() {
            for sim in s.uma.dot_fields.values_mut() {
                sim.tick(now);
            }
            dirty = true;
        }
    }
    s.enforce_spatial_z_order(now);
    // Interactive 60 FPS dot-art physics while Design Studio "Coming Soon" card is visible
    if !s.settings_open
        && s.page == state::Page::Design
        && s.studio.design_coming_soon_action.is_some()
    {
        let sim = s
            .studio
            .design_coming_soon_dots
            .get_or_insert_with(pages::chat::dot_field::DotFieldSim::design_studio);
        sim.tick(now);
        dirty = true;
    }
    // Interactive 60 FPS Coming Soon dot-art physics on Agents Studio page
    if !s.settings_open && s.page == state::Page::Agents {
        s.ac.agents_anim_secs = now;
        if s.ac.agents_coming_soon.is_some() {
            let sim = s
                .ac
                .agents_coming_soon_dots
                .get_or_insert_with(pages::chat::dot_field::DotFieldSim::agents_studio);
            sim.tick(now);
            dirty = true;
        }
    }
    // Interactive 60 FPS Coming Soon dot-art physics on Company Studio page
    if !s.settings_open && s.page == state::Page::Company {
        s.ac.company_anim_secs = now;
        if s.ac.company_coming_soon.is_some() {
            let sim = s
                .ac
                .company_coming_soon_dots
                .get_or_insert_with(pages::chat::dot_field::DotFieldSim::company_studio);
            sim.tick(now);
            dirty = true;
        }
    }
    // Watchman Voice Help Blob: live MP3 playback metering, sentence captions & gentle orb bob/morph
    if s.poll_voice_help(now) {
        dirty = true;
    }
    // Watchman Live Stage: 60 FPS jelly wobble physics, live webcam/screen Pixels GPU upload,
    // recording timer, bubble expiry & live.incord.ai policy polling
    if s.poll_watchman_live(now) {
        dirty = true;
    }
    // Unified NoticeStack, OwnerCard approval polling, live expiry countdowns & 5s toast auto-dismiss
    if s.tick_notices_and_expiry(now) {
        dirty = true;
    }
    // Global real-time background sync: keep Project Board, Automations, Inbox, and UMA live
    // off-thread regardless of which page is open so badges and panels never wait for a click.
    if s.app_handle.is_some() && s.boot.phase == state::BootPhase::Dismissed {
        if s.notices_ui.last_live_fast_sync_secs == 0.0
            || now - s.notices_ui.last_live_fast_sync_secs >= 15.0
        {
            s.notices_ui.last_live_fast_sync_secs = now;
            s.refresh_project_board_live();
            s.refresh_automations();
        }
        if s.notices_ui.last_live_slow_sync_secs == 0.0
            || now - s.notices_ui.last_live_slow_sync_secs >= 45.0
        {
            s.notices_ui.last_live_slow_sync_secs = now;
            s.refresh_inbox_live();
            // Keep adaptive token-gain savings badge and Memory tool records live in the background.
            s.refresh_tool_records_projects_and_data();
            if !s.uma.feed_loading {
                s.refresh_uma_chat();
                s.uma.last_poll_secs = now;
            }
        }
    }
    // Live project roadmap progress line above workspace composer (30s / cwd / busy refresh)
    if !s.settings_open && s.page == state::Page::Workspace {
        s.poll_roadmap_progress(now);
    }
    // Smooth 3D Team Network Globe spin (3°/sec), packet animation, and 10s peer polling
    if !s.settings_open && s.page == state::Page::Network {
        let dt = if s.net.last_anim_secs > 0.0 {
            (now - s.net.last_anim_secs).clamp(0.0, 0.2)
        } else {
            0.0
        };
        s.net.last_anim_secs = now;
        s.net.anim_secs = now;
        if s.net.mode == state::NetworkMapMode::Globe && s.net.auto_spin && !s.net.dragging {
            s.net.rot_lon = (s.net.rot_lon + (dt as f32) * 3.0) % 360.0;
        }
        if s.net.last_poll_secs == 0.0 || now - s.net.last_poll_secs >= 10.0 {
            s.net.last_poll_secs = now;
            if !s.net.team_id.is_empty() {
                s.refresh_network_roster();
            }
        }
        dirty = true;
    }
    // Smooth 3D Layer-Trunk Knowledge Graph auto-orbit while Memory › Graph › 3D Atlas is visible
    if !s.settings_open
        && s.page == state::Page::Memory
        && s.mem.memory_tab == state::MemoryTab::Graph
        && s.mem.graph_layout == GraphLayoutMode::Atlas3D
        && s.mem.atlas_auto_orbit
        && !s.mem.atlas_dragging
        && s.mem.selected_graph_node.is_none()
    {
        s.mem.atlas_theta = (s.mem.atlas_theta + 0.0045) % std::f32::consts::TAU;
        dirty = true;
    }
    // Smooth 3D Double-Helix rotation while Settings › DNA › User › Identity is visible
    if s.settings_open
        && s.settings_section == state::SettingsSection::Dna
        && s.dna.top_tab == state::DnaTopTab::User
        && s.dna.user_sub_tab == state::DnaUserSubTab::Identity
        && !s.dna.helix_paused
    {
        s.dna.helix_angle = (now as f32 * 0.55) % std::f32::consts::TAU;
        dirty = true;
    }
    // Smooth 60 FPS GPU pet sprite run/jump on floating MiniBar, and lightweight wave/idle in Settings › Appearance › Theme
    let minibar_pet_live = s.phase7.minibar_open
        && s.phase7.bar_pet_visible
        && !s.voice.hands_free
        && !s.phase7.air_menu_open;
    let settings_pet_live = s.settings_open
        && s.settings_section == state::SettingsSection::Appearance
        && s.app_ui.tab == state::AppearanceTab::Theme;
    if minibar_pet_live {
        s.ensure_pet_sprites_loaded();
        s.app_ui.pet_anim_ms = (now * 1000.0) as u64;
        tx.request_poll();
        dirty = true;
    } else if settings_pet_live {
        s.ensure_pet_sprites_loaded();
        let next_ms = (now * 1000.0) as u64;
        if next_ms / 110 != s.app_ui.pet_anim_ms / 110 {
            s.app_ui.pet_anim_ms = next_ms;
            dirty = true;
        }
        tx.request_poll();
    }
    // Repaint immediately whenever a background favicon or article thumbnail finishes decoding
    let media_ver = watchman_engine::remote_media_cache_version();
    if media_ver != s.notices_ui.remote_media_version {
        s.notices_ui.remote_media_version = media_ver;
        dirty = true;
    }
    let design_ver = watchman_engine::design_visuals_version();
    if design_ver != s.notices_ui.design_visuals_version {
        s.notices_ui.design_visuals_version = design_ver;
        dirty = true;
    }
    // Global 60 FPS neumorphic thinking dots animation across Chat, Session (main + subagents),
    // Proxy Chat, Design Whiteboard, and Haru Surgical Editor whenever ANY AI task is working!
    let any_ai_working = s.uma.busy
        || s.sessions.iter().any(|sess| {
            !s.ws.archived_session_ids.contains(&sess.id)
                && (sess.busy
                    || sess.turns.iter().any(|tr| {
                        tr.pending || tr.subagents.iter().any(|sub| sub.active)
                    }))
        })
        || s.auto.proxy_chat.sending
        || s.studio.wb_busy
        || s.mem.surgical_busy;
    let runner_busy = shell::composer_runner::active_page_runner_busy(s);
    if any_ai_working || s.runner_game.exiting {
        s.thinking_anim_secs = now;
        s.ensure_pet_sprites_loaded();
        s.app_ui.pet_anim_ms = (now * 1000.0) as u64;
        let pet_h = watchman_engine::pet_px(
            watchman_engine::PET_BASE_PX,
            &s.app_ui.pet_size,
        );
        let track_w = shell::composer_runner::composer_runner_track_width(s);
        // Inform the runner pet when the centered scroll-to-bottom down-arrow button is visible so it leaps over it.
        s.runner_game.center_hurdle_visible = !s.settings_open
            && s.page == state::Page::Workspace
            && s.current_session().is_some_and(|x| !x.turns.is_empty());
        s.runner_game.tick_frame(now, runner_busy, track_w, pet_h);
        tx.request_poll();
        dirty = true;
    } else if s.runner_game.playing {
        s.runner_game.exit();
        dirty = true;
    }
    // Empty-session stage: only drive 60 FPS when an arcade game is actively playing;
    // when idle on an empty session, throttle the subtle ambient pulse to 4 Hz so idle CPU stays near 0%.
    let empty_sess_stage_visible = !s.settings_open
        && s.page == state::Page::Workspace
        && s.current_session().is_none_or(|sess| {
            sess.turns.is_empty()
                && sess.orch_proposal.is_none()
                && sess.orch_run.is_none()
                && sess.pending_plan.is_none()
                && sess.saved_drafts.is_empty()
        });
    let arcade_actively_running = s.arcade.playing || s.arcade.detached_window;
    if empty_sess_stage_visible {
        if arcade_actively_running {
            s.thinking_anim_secs = now;
            tx.request_poll();
            dirty = true;
        } else if (now * 4.0) as u64 != (s.thinking_anim_secs * 4.0) as u64 {
            s.thinking_anim_secs = now;
            dirty = true;
        }
    }
    let empty_sess_visible = empty_sess_stage_visible && s.agent_sec.chat_prefs.empty_games;
    // Skip main-window arcade tick when the standalone detached OS game window is driving its own 60fps poll.
    if (empty_sess_visible || s.arcade.detached_window) && s.arcade.game_window.is_none() {
        s.ensure_pet_sprites_loaded();
        s.app_ui.pet_anim_ms = (now * 1000.0) as u64;
        if s.arcade.detached_window {
            tx.request_poll();
        }
        if s.arcade.tick(now) {
            dirty = true;
        }
    }
    if !s.settings_open && s.page == state::Page::Workspace && s.tick_orchestrator_intro(now) {
        dirty = true;
    }
    if !s.settings_open
        && s.page == state::Page::Workspace
        && s.poll_editor_files_disk_changes(now)
    {
        dirty = true;
    }
    if (s.sys.perm_setup_open
        || (s.settings_open && s.settings_section == state::SettingsSection::Permissions))
        && s.poll_permissions_live(now)
    {
        dirty = true;
    }
    s.poll_whatsapp_qr_if_needed(now);
    // Exact `App.tsx` 60-second cache-guard sweep (auto-handoff+clear / auto-compact)
    if now - s.last_cache_sweep_secs >= 60.0 {
        s.last_cache_sweep_secs = now;
        s.sweep_cache_guard(watchman_engine::current_unix_ms());
        dirty = true;
    }
    // Native pure-Rust webcam hand/head gesture tracking (`live::gestures`) when Air HUD & Gestures are active
    let want_gestures = s.phase7.gestures_enabled && s.phase7.air_menu_open;
    if want_gestures {
        if s.phase7.gesture_tracker.is_none()
            && let Ok(tr) = watchman_engine::GestureTrackerHandle::start(0, s.phase7.gestures_dwell_ms) {
                s.phase7.gesture_tracker = Some(tr);
            }
        if let Some(events) = s.phase7.gesture_tracker.as_ref().map(|tr| tr.poll_events()) {
            for ev in events {
                match ev {
                    watchman_engine::GestureEvent::SwipeLeft => {
                        s.phase7.gesture_last_label = "Swipe left".into();
                        s.phase7.air_hud_sub_cycle_idx = s.phase7.air_hud_sub_cycle_idx.saturating_sub(1);
                        dirty = true;
                    }
                    watchman_engine::GestureEvent::SwipeRight => {
                        s.phase7.gesture_last_label = "Swipe right".into();
                        s.phase7.air_hud_sub_cycle_idx = s.phase7.air_hud_sub_cycle_idx.saturating_add(1);
                        dirty = true;
                    }
                    watchman_engine::GestureEvent::NodConfirm => {
                        s.phase7.gesture_last_label = "Head nod confirm".into();
                        dirty = true;
                    }
                    watchman_engine::GestureEvent::DwellSelect { .. } => {
                        s.phase7.gesture_last_label = "Palm dwell select".into();
                        dirty = true;
                    }
                    _ => {}
                }
            }
        }
    } else if let Some(mut tr) = s.phase7.gesture_tracker.take() {
        tr.stop();
    }
    // Agent Heartbeat (`heartbeat_mins`), 60s Idle Watch (`useIdleWatch`), and 15s WAG Identity refresh
    if heartbeat_loop::tick_heartbeat_and_idle_watch(s, now) {
        dirty = true;
    }
    dirty
}

/// Handles global keyboard shortcuts, composer runner controls, and keybinding dispatch.
/// Topic: desktop shell
pub fn on_key(s: &mut WatchmanState, ev: &KeyEvent, _tx: &mut Tx) -> bool {
    let mod_key = ev.mods.ctrl || ev.mods.cmd;
    // Empty-session Arcade Games (`Pac-Man`, `Snake`, `Chess`, `Blocks`, `Code Puzzle`).
    // Never steal main-window keys when the game is running in its own standalone OS window!
    if (s.arcade.playing || s.arcade.detached_window)
        && s.arcade.game_window.is_none()
        && !s.settings_open
    {
        match &ev.key {
            Key::Escape => {
                s.arcade.release_control();
                return true;
            }
            Key::Up => {
                s.arcade.steer(0, -1);
                return true;
            }
            Key::Down => {
                s.arcade.steer(0, 1);
                return true;
            }
            Key::Left => {
                s.arcade.steer(-1, 0);
                return true;
            }
            Key::Right => {
                s.arcade.steer(1, 0);
                return true;
            }
            Key::Enter => {
                s.arcade.press_action();
                return true;
            }
            Key::Text(t) if !mod_key && t == " " => {
                s.arcade.press_action();
                return true;
            }
            Key::Text(t) if !mod_key && t.eq_ignore_ascii_case("w") => {
                s.arcade.steer(0, -1);
                return true;
            }
            Key::Text(t) if !mod_key && t.eq_ignore_ascii_case("s") => {
                s.arcade.steer(0, 1);
                return true;
            }
            Key::Text(t) if !mod_key && t.eq_ignore_ascii_case("a") => {
                s.arcade.steer(-1, 0);
                return true;
            }
            Key::Text(t) if !mod_key && t.eq_ignore_ascii_case("d") => {
                s.arcade.steer(1, 0);
                return true;
            }
            _ => {}
        }
    }
    // Playable Composer Runner Jump Game (`ComposerRunner.tsx::onKey` 1:1)
    if matches!(s.page, state::Page::Workspace | state::Page::Chat)
        && shell::composer_runner::handle_composer_runner_key(
            s,
            ev,
            s.page == state::Page::Workspace,
        )
    {
        return true;
    }
    match &ev.key {
        Key::Escape if s.tasks_drawer_open => {
            s.close_tasks_drawer();
            true
        }
        Key::Escape if s.preview_image.is_some() => {
            s.preview_image = None;
            true
        }
        Key::Escape if s.browser.tabs.iter().any(|b| b.device_menu_open || b.capture_menu_open) => {
            for b in &mut s.browser.tabs {
                b.device_menu_open = false;
                b.capture_menu_open = false;
            }
            true
        }
        Key::Escape if s.voice_help.speaking_id.is_some() => {
            s.voice_help_stop();
            true
        }
        Key::Escape if !s.voice_help.menu_ids.is_empty() => {
            s.voice_help.menu_title = None;
            s.voice_help.menu_ids.clear();
            true
        }
        Key::Escape if s.voice_help.open => {
            s.voice_help_close();
            true
        }
        Key::Escape if s.ac.agents_coming_soon.is_some() => {
            s.ac.agents_coming_soon = None;
            true
        }
        Key::Escape if s.ac.company_coming_soon.is_some() => {
            s.ac.company_coming_soon = None;
            true
        }
        Key::Escape if s.studio.design_popover.is_some() => {
            s.studio.design_popover = None;
            true
        }
        Key::Escape if s.studio.design_coming_soon_action.is_some() => {
            s.studio.design_coming_soon_action = None;
            true
        }
        Key::Escape if s.uma.active_popover.is_some() => {
            s.uma.active_popover = None;
            true
        }
        Key::Escape if s.uma.active_drawer.is_some() => {
            s.uma.active_drawer = None;
            true
        }
        Key::Escape if s.active_popover.is_some() => {
            s.close_popovers();
            true
        }
        Key::Escape if s.sys.kb_edit_id.is_some() => {
            s.sys.kb_edit_id = None;
            true
        }
        _ if s.sys.kb_edit_id.is_some() => false,
        Key::Escape
            if s.ws.worktree_dd_open
                || s.ws.session_filter_open
                || s.ws.branch_menu_open
                || s.ws.commit_menu_open
                || s.ws.create_wt_open =>
        {
            s.ws.close_popovers();
            s.ws.create_wt_open = false;
            true
        }
        Key::Escape if s.phase7.air_menu_open => {
            s.close_spatial_air_hud();
            true
        }
        Key::Escape if s.phase7.voice_stage_open => {
            s.phase7.voice_stage_open = false;
            true
        }
        Key::Escape if s.phase7.quick_composer_open => {
            s.close_quick_composer();
            true
        }
        Key::Escape if s.phase7.live_modal_open => {
            s.phase7.live_modal_open = false;
            true
        }
        Key::Escape if s.inbox_ext.notifications_drawer_open => {
            s.inbox_ext.notifications_drawer_open = false;
            true
        }
        Key::Escape if s.search_open => {
            s.search_open = false;
            true
        }
        Key::Escape if s.settings_open => {
            s.close_settings();
            true
        }
        Key::Escape
            if s.proj.background_dialog_project.is_some()
                || s.proj.theme_dialog_project.is_some()
                || s.proj.confirm_remove_project.is_some() =>
        {
            s.proj.background_dialog_project = None;
            s.proj.theme_dialog_project = None;
            s.proj.confirm_remove_project = None;
            true
        }
        Key::Escape if s.proj.menu_project_path.is_some() || s.proj.menu_group_id.is_some() => {
            s.proj.close_menu();
            true
        }
        Key::Enter
            if !s.settings_open
                && s.page == state::Page::Workspace
                && s.ws_tabs.group_menu.is_some()
                && !s.search_open
                && !s.ws.quick_open_modal
                && !s.phase7.quick_composer_open
                && !s.phase7.live_modal_open
                && !s.phase7.voice_stage_open
                && !s.phase7.air_menu_open
                && !s.inbox_ext.notifications_drawer_open
                && !s.tasks_drawer_open
                && s.active_popover.is_none()
                && s.preview_image.is_none()
                && s.ws.btw_question.is_none()
                && !s.ws.transcript_find_open
                && !s.term.search_open
                && s.proj.background_dialog_project.is_none()
                && s.proj.theme_dialog_project.is_none()
                && s.proj.confirm_remove_project.is_none()
                && s.proj.menu_project_path.is_none()
                && s.proj.menu_group_id.is_none() =>
        {
            s.commit_tab_group_rename();
            s.ws_tabs.group_menu = None;
            true
        }
        Key::Escape
            if !s.settings_open
                && s.page == state::Page::Workspace
                && (s.ws_tabs.tab_context_menu.is_some() || s.ws_tabs.group_menu.is_some()) =>
        {
            s.ws_tabs.tab_context_menu = None;
            s.ws_tabs.group_menu = None;
            true
        }
        Key::Escape if s.term.context_menu.is_some() => {
            s.term.context_menu = None;
            true
        }
        Key::Escape if s.term.search_open => {
            s.close_terminal_search();
            true
        }
        Key::Escape if s.term.side_menu_open || s.term.agent_menu_open => {
            s.term.close_popovers();
            true
        }
        Key::Escape if s.ws.transcript_find_open => {
            s.ws.transcript_find_open = false;
            true
        }
        Key::Escape if s.ws.btw_question.is_some() => {
            s.ws.btw_question = None;
            s.ws.btw_answer = None;
            s.ws.btw_busy = false;
            true
        }
        Key::Escape if s.ws.quick_open_modal => {
            s.ws.quick_open_modal = false;
            true
        }
        _ => dispatch_bound_shortcut(s, ev),
    }
}

fn keybinding_matches(shortcut: &str, ev: &KeyEvent) -> bool {
    let mut want_mod = false;
    let mut want_shift = false;
    let mut want_alt = false;
    let mut key_tok = "";
    for raw in shortcut.split('+') {
        let tok = raw.trim();
        if tok.eq_ignore_ascii_case("ctrl")
            || tok.eq_ignore_ascii_case("cmd")
            || tok.eq_ignore_ascii_case("mod")
        {
            want_mod = true;
        } else if tok.eq_ignore_ascii_case("shift") {
            want_shift = true;
        } else if tok.eq_ignore_ascii_case("alt") || tok.eq_ignore_ascii_case("opt") {
            want_alt = true;
        } else if !tok.is_empty() {
            key_tok = tok;
        }
    }
    if key_tok.is_empty() {
        return false;
    }
    let has_mod = ev.mods.ctrl || ev.mods.cmd;
    if has_mod != want_mod || ev.mods.shift != want_shift || ev.mods.alt != want_alt {
        return false;
    }
    match &ev.key {
        Key::Text(t) => {
            if key_tok.eq_ignore_ascii_case("space") {
                t == " "
            } else {
                t.eq_ignore_ascii_case(key_tok)
            }
        }
        Key::Command(ch) => key_tok.len() == 1 && ch.eq_ignore_ascii_case(&key_tok.chars().next().unwrap_or('\0')),
        Key::Tab => key_tok.eq_ignore_ascii_case("tab"),
        Key::Enter => key_tok.eq_ignore_ascii_case("enter"),
        Key::Escape => key_tok.eq_ignore_ascii_case("escape") || key_tok.eq_ignore_ascii_case("esc"),
        _ => false,
    }
}

fn dispatch_bound_shortcut(s: &mut WatchmanState, ev: &KeyEvent) -> bool {
    let mod_key = ev.mods.ctrl || ev.mods.cmd;
    // 1. User-configurable keybindings from Settings › Keybindings (`keybindings.json`)
    let matched_id: Option<String> = s
        .sys
        .keybindings
        .iter()
        .find(|kb| !kb.disabled && keybinding_matches(&kb.shortcut, ev))
        .map(|kb| kb.id.clone());
    if let Some(id) = matched_id {
        return match id.as_str() {
            "toggle-terminal" => {
                s.toggle_terminal_dock();
                true
            }
            "quick-open" => {
                s.ws_tabs.tab_context_menu = None;
                s.ws_tabs.group_menu = None;
                s.open_quick_file_search();
                true
            }
            "find-in-files" => {
                s.ws_tabs.tab_context_menu = None;
                s.ws_tabs.group_menu = None;
                s.navigate(state::Page::Workspace);
                s.rail_open = true;
                s.workspace_tab = state::WorkspaceTab::Explorer;
                s.ws.explorer_search_open = true;
                s.ws.explorer_content_mode = true;
                true
            }
            "new-tab" => {
                s.new_workspace_session_tab();
                true
            }
            "close-tab" => {
                let tid = s.ws_tabs.active_tab_id.clone();
                s.close_workspace_tab(&tid);
                true
            }
            "save-file" => s.save_active_editor_file(),
            "quick-composer" => {
                s.ws_tabs.tab_context_menu = None;
                s.ws_tabs.group_menu = None;
                if s.phase7.quick_composer_open {
                    s.close_quick_composer();
                } else {
                    s.open_quick_composer();
                }
                true
            }
            "live-stage" => {
                s.ws_tabs.tab_context_menu = None;
                s.ws_tabs.group_menu = None;
                if s.phase7.live_modal_open {
                    s.phase7.live_modal_open = false;
                } else {
                    s.open_live_stage(state::LiveOverlayTab::LiveStage);
                }
                true
            }
            "notifications" => {
                s.ws_tabs.tab_context_menu = None;
                s.ws_tabs.group_menu = None;
                s.inbox_ext.notifications_drawer_open = !s.inbox_ext.notifications_drawer_open;
                true
            }
            "quick-search" => {
                s.ws_tabs.tab_context_menu = None;
                s.ws_tabs.group_menu = None;
                s.search_open = !s.search_open;
                true
            }
            "settings" => {
                if s.settings_open {
                    s.close_settings();
                } else {
                    s.open_settings(s.settings_section);
                }
                true
            }
            "toggle-rail" => {
                s.rail_open = !s.rail_open;
                true
            }
            _ => false,
        };
    }

    // 2. Additional built-in workspace & shell shortcuts (New Window, Close All Tabs, Tab cycling, 1..9 tab select, find, minibar, air-hud, capture)
    if keybinding_matches("Ctrl+Shift+N", ev) {
        s.open_new_workspace_window(None);
        return true;
    }
    if !s.settings_open
        && s.page == state::Page::Workspace
        && keybinding_matches("Ctrl+Shift+W", ev)
        && s.workspace_tabs_can_close_all()
    {
        s.close_all_workspace_tabs();
        return true;
    }
    match &ev.key {
        Key::Tab if mod_key && !s.ws_tabs.tabs.is_empty() => {
            let len = s.ws_tabs.tabs.len();
            let cur = s
                .ws_tabs
                .tabs
                .iter()
                .position(|t| t.id == s.ws_tabs.active_tab_id)
                .unwrap_or(0);
            let next = if ev.mods.shift {
                (cur + len - 1) % len
            } else {
                (cur + 1) % len
            };
            let tid = s.ws_tabs.tabs[next].id.clone();
            s.select_workspace_tab(&tid);
            true
        }
        Key::Text(t) if mod_key && !ev.mods.shift && !ev.mods.alt && t.len() == 1 => {
            if let Some(d) = t.chars().next().and_then(|c| c.to_digit(10))
                && (1..=9).contains(&d)
            {
                let idx = (d as usize).saturating_sub(1);
                if let Some(tab) = s.ws_tabs.tabs.get(idx) {
                    let tid = tab.id.clone();
                    s.select_workspace_tab(&tid);
                    return true;
                }
            }
            if t.eq_ignore_ascii_case("f") && s.page == state::Page::Workspace {
                s.ws.transcript_find_open = !s.ws.transcript_find_open;
                return true;
            }
            false
        }
        Key::Text(t)
            if ev.mods.alt
                && ev.mods.shift
                && !ev.mods.ctrl
                && !ev.mods.cmd
                && t.eq_ignore_ascii_case("s") =>
        {
            if let Some(bid) = s.active_visible_browser_tab_id() {
                s.browser_capture_screenshot(&bid);
                return true;
            }
            false
        }
        Key::Text(t) if mod_key && ev.mods.shift && t.eq_ignore_ascii_case("m") => {
            s.toggle_floating_minibar();
            true
        }
        Key::Text(t) if mod_key && ev.mods.shift && t.eq_ignore_ascii_case("a") => {
            s.toggle_spatial_air_hud();
            true
        }
        _ => false,
    }
}

#[cfg(test)]
mod font_tests {
    use super::*;
    use rune::{Env, Family, Runtime};

    #[test]
    fn all_bundled_geist_and_pixel_fonts_register_and_switch_live_in_rune() {
        let mut rt = Runtime::new(
            WatchmanState::default(),
            shell::view,
            (1080.0, 800.0),
            Env::new(true, 1.0),
        );
        let mut registered: Vec<String> = Vec::new();
        for bytes in WATCHMAN_FONTS {
            for fam in rt.add_font(bytes.to_vec()) {
                if !registered.contains(&fam) {
                    registered.push(fam);
                }
            }
        }
        for expected in [
            "Zen Dots",
            "Geist Mono",
            "Geist",
            "Geist Serif",
            "Geist Pixel Square",
            "Geist Pixel Grid",
            "Geist Pixel Circle",
            "Geist Pixel Triangle",
            "Geist Pixel Line",
        ] {
            assert!(
                registered.iter().any(|f| f == expected),
                "Rune did not register font family '{expected}'; got {registered:?}"
            );
        }

        rt.frame(0.0);
        rt.update(|s, _| s.open_settings(state::SettingsSection::General));
        rt.frame(0.016);

        // Click Geist Pixel Square card -> global UI switches, brand logo stays Zen Dots
        let (x, y) = rt.find("font-preset-geist-pixel-square").expect("pixel square card");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        for _ in 0..25 {
            rt.frame(0.016);
        }
        assert_eq!(rt.state.general.ui_font, UiFontPreset::GeistPixelSquare);
        assert_eq!(ui_font(), UiFontPreset::GeistPixelSquare);
        assert_eq!(typo::brand().family, Family::Named("Zen Dots"));
        assert_eq!(typo::body().family, Family::Named("Geist Pixel Square"));
        assert_eq!(typo::label().family, Family::Named("Geist Pixel Square"));

        // Click Reset to Geist Mono -> restores default Geist Mono cleanly
        let (rx, ry) = rt.find("font-reset-default").expect("reset font button");
        rt.pointer_down(rx, ry);
        rt.pointer_up(rx, ry);
        rt.frame(0.016);
        assert_eq!(rt.state.general.ui_font, UiFontPreset::GeistMono);
        assert_eq!(ui_font(), UiFontPreset::GeistMono);
        assert_eq!(typo::body().family, Family::Named("Geist Mono"));
    }

    /// Verifies that an idle empty Workspace session does not busy-spin 60 FPS repaints
    /// on consecutive 16ms ticks when no agent or arcade game is active.
    ///
    /// Topic: tests
    #[test]
    fn idle_empty_workspace_does_not_busy_spin_every_frame() {
        // Initialize top-level fields in struct literal to satisfy clippy::field_reassign_with_default.
        let mut s = WatchmanState {
            page: state::Page::Workspace,
            settings_open: false,
            thinking_anim_secs: 10.0,
            last_cache_sweep_secs: 10.0,
            ..WatchmanState::default()
        };
        s.general.ui_font_synced = true;
        s.uma.now_unix = watchman_engine::current_unix_ms() / 1000;
        s.arcade.playing = false;
        s.arcade.detached_window = false;
        let mut rt = Runtime::new(s, shell::view, (1080.0, 800.0), Env::new(true, 1.0));
        // Advance two frames 16ms apart inside the same 250ms idle quantum: thinking_anim_secs must stay steady.
        rt.state.thinking_anim_secs = 10.01;
        let before = rt.state.thinking_anim_secs;
        rt.frame(10.02);
        assert!(
            (rt.state.thinking_anim_secs - before).abs() < 0.001,
            "idle workspace must throttle ambient pulse instead of spinning 60 FPS"
        );
    }
}
