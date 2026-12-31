//! Direct real-API bridge to the existing pure-Rust Incord engine binaries
//! (`inmem` on :9180, `inagent` on :9186, `inbrowse` on :9187, `incu` on :9189)
//! + real local Git & filesystem inspection. Zero mock data.
//!
//! Architecture mirrors `D:\Projects\watchman\src-tauri\src\`:
//! - `engine_api` — single canonical endpoint config (zero hardcoded `/v1/` literals)
//! - `http` — shared `ureq` client, owner-token resolution, JSON helpers, URL encoding
//! - `memory_engine` — dynamic service URLs/version, daemon host/supervisor, live snapshot polling
//! - `agents` — live agents, Orchestrator runs/proposals, companion services, skills/tasks/MCP
//! - `agent_email` — RFC address/header parsing, mailbox rate limiter, live `inagent` mail client
//! - `browser` — strict URL validator, persistent site rules, `inbrowse` HTTP client
//! - `integrations` — connectors registry, scoped secret vault, tracker REST clients, calendar/reminders
//! - `projects` — project prefs/groups, Git/files/worktrees, per-session file checkpoints
//! - `harness` — local CLI harness runner & stream parsers (`agy`, `claude`, `codex`, `grok`)
//! - `sessions` — memory priming/handoff/local store, cache guard, event log, debounced capture
//! - `providers` — multi-account credentials, API pool, CLI discovery, hooks, registry
//! - `runtime` — local daemon discovery, paired devices store, typed local RPC dispatch
//! - `account` — cloud OAuth, sync status, server config
//! - `app` — rotating `watchman.log`, `crash-log.json`, install stamp, shutdown guard, host env
//! - `usage` — live quota & reset countdown polling
//! - `resources` — CPU/GPU/RAM sampling

#![deny(unsafe_code)]

pub mod account;
pub mod agent_email;
pub mod agents;
pub mod app;
// Export portable Business Intelligence & Prospect Knowledge Graph (`prospect_graph.redb`) module.
pub mod bi_graph;
pub mod browser;
pub mod documents;
pub mod engine_api;
pub mod harness;
pub mod http;
pub mod integrations;
// Export topic-linked `watchman.redb` local relational database module.
pub mod live;
pub mod local_db;
pub mod memory_engine;
pub mod permissions;
pub mod projects;
pub mod providers;
pub mod resources;
pub mod runtime;
pub mod sessions;
pub mod task_board;
pub mod usage;
pub mod whiteboard;
pub mod workspace_meta;

pub(crate) use http::{
    client_with_timeout, delete_json, delete_json_body, get_json, patch_json, post_json, put_json,
    read_owner_token, url_encode,
};

pub use memory_engine::is_refused_project_folder;
// Re-export Prospect Intelligence Graph (`prospect_graph.redb`) types, collectors, and separated Investor/User queries.
pub use bi_graph::{
    // Re-export Prospect Intelligence Graph + strictly separated Inagent campaign & reply helpers.
    BI_DB_FILENAME, BiCampaignQueueOptions, BiGraphEdge, BiGraphStore, BiIngestReport, BiInvestor,
    BiOpportunity, BiOrganization, BiQueryFilter, BiQueryHits, BiRepresentative, BiSegment,
    BiSourceCursor, BiStats, BiSyncReport, bi_edges_for, bi_graph_stats,
    build_bi_campaign_import_payload, default_bi_db_path, ingest_ats_job_boards,
    list_outreach_playbooks, normalize_domain, process_outreach_reply, queue_bi_campaign_to_inagent,
    record_outreach_outcome, run_bi_delta_refresh, run_bi_delta_refresh_if_due, run_bi_full_build,
    run_outreach_followups, score_investor_funding, score_organization_partnerships,
    score_organization_sales, search_bi_investors, search_bi_opportunities,
    search_bi_organizations, slugify, sync_bi_to_inmem_graph, upsert_outreach_playbook,
};
pub use projects::{
    RepoEnsureOutcome, ensure_project_repository, sync_project_env_secrets_once,
};
pub use sessions::clear_station_ram_state;
// Re-export orchestrator efficiency, host capability manifest, resume-state checkpointing,
// summary polling, and adaptive tiering helpers for UI and CLI crates.
pub use agents::{
    AdaptiveTierChoice, HostCapabilityManifest, INMEM_TRIM_AUTO_ENV, PreReviewVerdict,
    WORKER_AUTO_TRIM_GUIDANCE, WORKER_CHECKPOINT_HARD_TOKENS, WORKER_CHECKPOINT_MAX_CHARS,
    WORKER_CHECKPOINT_MIN_FLOOR, build_orch_resume_context_block,
    build_worker_checkpoint_handoff_prompt, classify_worker_pre_review,
    detect_host_capabilities_manifest, format_host_capabilities_block,
    is_host_capability_mismatch_issue, orch_fetch_run_summary, select_adaptive_worker_tier,
    should_checkpoint_worker_context, trim_worker_shell_output,
};

pub use app::{
    VoiceAckKind, VoiceHelpAudioPlayer, VoiceHelpCatalog, VoiceHelpEntry, VoiceHelpMatch,
    VoiceHelpPageGroup, VoiceHelpPlaybackSnapshot, VoiceHelpSharedLines, VoiceHelpTopicKind,
    best_voice_help_match, format_voice_help_page_label, is_current_process_foreground,
    normalize_page_id, prewarm_tts_phrases,
    rank_voice_help, resolve_deck_mp3, resolve_voice_help_mp3, settings_section_from_page_id, voice_ack_line,
    voice_chat_ack_kind, voice_eager_ack_lines, voice_first_name, voice_greeting_line,
    voice_help_asks_about_this_page, voice_help_catalog, voice_help_sentence_at,
};

pub use account::{
    AccountSnapshot, CloudApiKey, CloudBoxPhoneRecord, CloudBoxStatus, CloudKeyList, CloudOverview,
    CreatedCloudKey, EmbedSettings, FEEDBACK_MAX_TEXT, INCORD_CLOUD_GATEWAY, INCORD_CLOUD_WEB,
    LinkSyncResult, MAX_CLOUD_KEY_NAME, MAX_EMBED_PACE, MemoryServerConfig, StopSyncResult,
    SyncHealth, SyncStatus, allow_cloud_box_device, cloud_api_url, cloud_dashboard_url,
    cloud_pricing_url, copy_to_clipboard, create_cloud_api_key, ensure_fresh_access_token,
    fetch_cloud_box, fetch_cloud_box_devices, fetch_cloud_keys, fetch_cloud_overview,
    fetch_embed_settings, fetch_sync_status, format_feedback_message, link_relay_origin,
    load_feedback_email, load_memory_server, looks_like_email, mcp_connector_url,
    open_external_url, open_folder_in_explorer, pair_cloud_box, parse_cloud_box,
    pick_folder_dialog, poll_account_snapshot, provision_cloud_box,
    provision_free_manthan_embed_key, remove_cloud_box_device, revoke_cloud_api_key,
    save_embed_api_config, save_embed_mode, save_embed_pace, save_feedback_email,
    save_memory_server, send_cloud_feedback, sign_in_cloud_oauth, sign_out_cloud,
    start_cloud_sync, stop_cloud_sync, validate_server_origin,
};
pub use app::{
    CachedRgbaImage, SPOKEN_WORD_LIMIT, SentenceQueue, clean_speakable_text,
    get_or_fetch_remote_thumbnail,
    get_or_fetch_site_favicon, get_or_fetch_site_favicon_with_title, is_tool_or_markup_noise,
    remote_media_cache_version, resolve_favicon_host, resolve_favicon_host_with_title,
    spoken_summary_for_tts,
};
pub use harness::{
    HarnessHttpResponse, LOCAL_MAX_ROUNDS, LOCAL_TIMEOUT_MS, OpenCodeTextTracker,
    acp_args_for_harness, assert_opencode_loopback, generate_local_session_title,
    is_stale_provider_conversation_error, opencode_http,
    parse_acp_update_events, parse_opencode_sse_event, parse_pi_rpc_line,
    read_opencode_sse_stream, run_local_text_prompt, run_opencode_turn,
};
// Re-export roadmap, team, and Uma company email / template / platform policy client helpers.
pub use memory_engine::{
    OutreachEmailTemplate, P2pTeamMessage, PlatformRuleSummary, ProjectRoadmapMilestone,
    ProjectRoadmapPart, ProjectRoadmapView, UmaEmailAccountSummary, UmaEmailAccountsSnapshot,
    add_roadmap_milestone_live, add_roadmap_part_live, delete_outreach_template_live,
    fetch_ai_kb_joke, fetch_engine_embeddings, fetch_outreach_templates_live,
    fetch_platform_rules_live, fetch_project_roadmap_live, fetch_team_messages_live,
    fetch_uma_email_accounts_live, mark_roadmap_part_done_live, mark_roadmap_proxy_done_live,
    post_team_message_live, save_outreach_sender_emails_live, save_outreach_template_live,
};
// Re-export bounded project search (`SearchLimits`, `ProjectSearchOutcome`) and git helpers.
pub use projects::{
    GitPrStatus, ProjectReplaceReport, ProjectSearchMatch, ProjectSearchOptions,
    ProjectSearchOutcome, SearchLimits, git_all_changes_diff, git_create_pr, git_pr_status,
    git_revert_hunk, git_stage_hunk, replace_in_project_files, search_project_content,
    search_project_content_bounded,
};
// Re-export phone-link bridge, PWA live-session sync, and local RPC dispatch helpers.
pub use runtime::{
    LinkDevice, LinkLocalStatus, allow_link_device, announce_sessions_changed,
    clear_session_stream_tail, dispatch_engine_request, dispatch_local_rpc_with_access,
    engine_request_needs_full_access, forget_link_device, link_local_status, load_link_devices,
    lookup_link_device_access, set_live_desktop_sessions, set_session_stream_tail,
    start_link_local_bridge, sync_lan_phone_server,
};
pub use sessions::{
    GeneratedSessionTitle, GeneratedWorkItemHint, OwnerQuestion, OwnerQuestionOption,
    REPLY_ASK_SOURCE, ReplyQuestion, SqliteImportReport, approved_action_excerpt,
    build_thread_title_prompt, claim_owner_card_delivered, detect_reply_question,
    extract_inline_reply_questions, finish_session_scratch, import_legacy_sqlite_db,
    import_legacy_sqlite_db_from, late_approval_prompt, parse_generated_session_title,
    parse_owner_questions, raise_reply_ask_card, reply_ask_answer_prompt, sanitize_thread_title,
};
pub use agent_email::{
    EmailAddress, EmailBlock, EmailDocument, EmailDraftItem, EmailSpan, ImapClient,
    ImapMessageDetail, ImapMessageHeader, ImapUntagged, MailDoor, MailLogin, MailMessage,
    MailSecurity, MailServerAccountConfig, MailServerConfig, MailboxRateLimiter, OutgoingMail,
    ParsedMimeMessage, SendMailRequest, approve_and_send_email_draft, clean_wire_address,
    decide_email_draft_card, decode_html_entities, decode_mime_words, delete_imap_messages,
    ensure_mailpit_running, extract_mime_parts, extract_mime_plain_text, extract_plain_snippet,
    fetch_email_mailbox_live, get_email_message, is_valid_inbox_id, list_agent_email_drafts,
    list_email_messages, list_imap_messages, list_outreach_prospects, load_mail_server_account,
    looks_like_html, mailpit_base_url, mailpit_delete_message, mailpit_get_message,
    mailpit_health, mailpit_list_messages, mailtm_create_account, mailtm_delete_account,
    mailtm_domains, mailtm_list_messages, mailtm_token, normalize_subject, parse_email_address,
    parse_email_document, parse_mime_headers, parse_mime_message, parse_simple_headers,
    queue_agent_email_draft, read_imap_message, reject_email_draft, save_mail_server_account,
    scrub_secrets, send_email_message, send_resend_email, smtp_send, test_mail_server_connection,
    validate_mail_server_config, DEFAULT_MAILPIT_URL,
};
pub use agents::{
    AgentGuardVerdict, AppToolContext, CodingSessionSummary, CONTROL_ACTIONS, LiveAgentItem, LiveAgentPeer,
    LiveAgentSession, ProxyVerdict, SavedControlState, StationRamState, TOOL_ACTIONS, agent_command_digest,
    agent_guard, agent_guard_in, apply_lead_control_env, await_proxy_verdict, build_live_coding_snapshot,
    control_load, control_reply_timeout, control_save, control_unfinished,
    dispatch_app_tool_action, emit_coding_live_event, ensure_control_host_started,
    execute_control_cli_request, fetch_live_agent_peers, fetch_live_terminal_agents,
    fetch_station_ram_states, get_lead_control_env, get_session_app_env, is_agent_tool_action,
    new_project_docs_gate_instructions, new_project_docs_gate_with_design_kit,
    project_request_needs_visual_design, proxy_request_detail, proxy_verdict_decision,
    raise_proxy_card, register_app_tool_dispatcher, register_lead_control_grant,
    register_session_app_grant, resolve_watchman_control_cli_path,
    review_coding_approval_via_proxy, revoke_lead_control_grant, revoke_session_app_grant,
    send_agent_peer_message, settle_proxy_card, uses_proxy_review, watchman_tools_instructions,
    wire_agents_before_start_debounced,
    BackendBootReport, LiveAgentEntry, LocalServiceInfo, OrchProposal, OrchRun, SkillItem, TaskItem,
    ensure_all_backend_services,
    ApprovedOrchRun, LeadingSessionCommand, OpenedOrchProposal, OrchChoice, OrchHostCatalogEntry,
    OrchHostInfo, OrchIntentItem, OrchModelRatingRow, OrchModelRatingsSnapshot, OrchProposalCard,
    OrchProposalReply, OrchProposedTask, OrchRunSnapshot, OrchStageJob, OrchTaskSnapshot,
    PROVEN_RESEARCH_TIMEOUT_MS, ProvenResearchResult, build_orch_roles_settings_v2,
    cleanup_worker_worktree, estimate_task_usd_cost, extract_lead_orchestration_envelope,
    fetch_orch_model_ratings, format_orch_control_cli, format_usd, go_refused_prompt,
    // Export stale/merged orchestrator worktree pruner alongside worker integration helpers.
    integrate_worker_worktree, orch_ack_intent_retry, orch_cancel_task_full,
    prune_stale_orch_worktrees,
    orch_report_fact_retry, should_rollback_remediation,
    build_operator_app_block, build_plan_prompt, build_start_worker_workspace_detail, checkout_git_branch, drafting_stage_request,
    extract_plan_title, format_research_findings_tail, is_lead_talk_or_research, is_reviewable_plan,
    orch_ack_intent, orch_ack_start_worker, orch_ack_start_worker_workspace,
    orch_approve_proposal_host, orch_cancel_task, orch_cancel_task_with_token, orch_edit_proposal,
    orch_fail_proposal,
    orch_fetch_run_view, orch_open_proposal, orch_open_proposal_with_roles,
    build_orch_roles_settings, orch_plan_context, orch_poll_intents,
    resolve_insbx, sandbox_pool_available, sandbox_pool_can_set_up,
    detect_windows_sandbox_real, run_windows_sandbox_setup, WorkerWagEnv,
    default_scopes_for_role, mint_and_bind_worker_wag, get_worker_wag_env,
    revoke_worker_wag, apply_worker_wag_env, STALL_BEATS, MIN_UNCOMMITTED_CODE_LINES,
    LEAD_IDLE_MS, SILENT_MS, MAX_RESUMES, RESUME_WINDOW_MS, summarize_uncommitted_code,
    evaluate_session_heartbeat, trigger_central_inagent_heartbeat,
    orch_report_fact, orch_report_turn_settled, orch_report_turn_started, orch_respond_proposal,
    orch_run_delete, orch_run_pause_cwd, orch_run_pause_with_cwd, orch_run_resume_host,
    orch_run_stop_cwd, orch_run_stop_with_cwd, orch_wait_run_view,
    ORCH_TALK_MORE_PROMPT, build_guided_repo_fix_prompt, format_orch_estimate, orch_folder_kind,
    orch_git_head_sha, orch_harness_has_engine_stop_hook, orch_repo_blocker, orch_report_session_gone,
    orch_report_verification_observed, orch_report_write_observed, orch_research_more_note,
    orch_roadmap_setup_done,
    parse_leading_session_mode, parse_orch_proposal_card, parse_orch_run_snapshot,
    pick_session_upload_dialog, plan_turn_prompt, planning_stage_message, post_proxy_prd_stage,
    proxy_research_with_proof, save_plan_decision_memory,
    discover_local_services, ensure_inagent_running, ensure_inbrowse_running, ensure_incu_running,
    fetch_agents_live, fetch_mcp_sources, fetch_orch_proposals, fetch_orch_runs, fetch_skills,
    fetch_task, fetch_tasks, incu_call, incu_doctor, incu_mode, incu_set_mode, incu_stop,
    incu_telemetry, orch_run_pause, orch_run_resume, orch_run_stop, orch_run_token_forget,
    orch_run_token_load, orch_run_token_save, probe_inbrowse, probe_incu, read_skill_document,
    write_skill_document,
    validate_orch_run_id, validate_orch_run_token, fetch_orch_run_detail, report_orch_run_fact_cwd,
    report_orch_run_facts, respond_orch_proposal, respond_orch_proposal_cwd,
    submit_orch_run_action, wait_orch_run_update, CodexSessionFile,
    AutoBenchmarkModelRow, AutoBenchmarkSnapshot, AutoBenchmarkSuiteRow, AutoTaskBenchmarkRecord,
    InmetricInsights, InmetricPrivacyConfig, MetricSample, SandboxSlot, acquire_sandbox,
    clear_auto_task_benchmarks, compute_auto_benchmark_snapshot, compute_inmetric_insights,
    export_signed_inmetric_manifest, fetch_agent_topics_for, inspect_live_codex_sessions,
    list_sandboxes, load_inmetric_privacy, prune_idle_sandboxes, prune_inmetric_samples,
    recall_agent_memory, record_auto_task_benchmark, record_metric_sample,
    record_orch_action_metric, release_sandbox, save_inmetric_privacy,
    write_agent_lesson,
    ASSISTANT_CHANNELS, ActivityCardRecord, AiOutlookInfo, ApprovalDecisionResult,
    ComputerUseSafetyVerdict, ComputerUseStepResult, ConnectedAppStatus, DailyFeedSnapshot,
    DocItemData, EarnedAutonomyItem, GreetingSlot, LiveSystemContextInfo, LiveWeatherHourPoint,
    LiveWeatherInfo, NewsItemData, PersonalAssistantSettings, RadarAssetData,
    ResearchTemplateEntry, ResearchTemplateInfo, TurnClassificationInfo, WatchAlertItem,
    classify_personal_turn, classify_turn_locally, current_date_and_slot,
    decide_personal_approval, evaluate_computer_use_safety, execute_computer_use_prompt,
    is_protected_watchman_app, match_watchman_browser_intent,
    extract_docs_from_card, extract_news_from_card, extract_radar_charts_from_card,
    extract_weather_from_card, fetch_personal_assistant_settings, fetch_personal_connected_apps,
    fetch_personal_daily_feed, fetch_personal_live_context, fetch_personal_research_template,
    fetch_personal_watch_alerts, is_computer_use_prompt, parse_card_meta_json,
    // Export local-timezone daily feed filter and evaluated-holdings alert counter.
    build_card_voice_summary, card_belongs_to_local_day, card_matches_local_day,
    dedupe_daily_feed_cards, patch_weather_summary_text,
    personal_briefing_health_and_life_tips, pick_greeting_spark,
    promote_personal_autonomy, run_personal_research_template_now,
    run_personal_research_template_with_signals, run_personal_watch_check,
    run_personal_watch_check_with_counts,
    ChatResearchResult, ParsedResearchToolCall, WatchmanToolExecution, active_research_sources,
    auto_detect_and_fetch_live_inveda, build_visual_cards_from_research,
    extract_and_run_watchman_tools, extract_chat_research_signals,
    format_research_template_context, matches_live_research_intent,
    parse_watchman_research_tool_blocks, run_chat_research_pipeline, window_to_days,
    save_personal_assistant_settings, trigger_personal_daily_briefing,
    trigger_personal_watch_collect, undo_personal_action,
    // Export Social Growth draft, niche config, and card-queueing helpers alongside existing exports.
    ScheduledSocialPost, SocialGrowthConfigPatch, SocialGrowthDraft, SocialGrowthSnapshot,
    SocialGrowthTopic, delete_personal_social_schedule, draft_personal_social_post,
    fetch_personal_connectors_context, fetch_personal_social_growth,
    fetch_personal_social_schedule, flush_personal_social_schedule, post_personal_research_signals,
    queue_personal_social_draft_card, refresh_personal_social_growth,
    save_personal_social_growth_config, save_personal_social_growth_niche_config,
    schedule_personal_social_post,
    IncodeServeAddress, book_personal_calendar_event, clear_audit_findings_live,
    fetch_design_backgrounds, fetch_design_palette, fetch_engine_tool_schema,
    fetch_incode_project_gate, fetch_incode_run_state, fetch_incode_tasks, fetch_incode_team,
    fetch_personal_calendar_providers, fetch_personal_judge_status, fetch_personal_outbound_queue,
    fetch_personal_scheduler_status, ingest_insi_error_live, probe_insi_http_doctor,
    probe_inveda_health, query_personal_calendar_free_busy, read_incode_serve_address,
    record_personal_judge, refresh_personal_x_growth, resolve_audit_finding_live,
    cache_studio_media_preview, rasterize_sketch_png, resolve_studio_file_url, run_engine_ocr,
    run_insi_http_check, run_personal_email_cleanup,
    run_personal_judge, sync_incode_provider_keys, sync_project_secret_values,
    update_personal_x_growth_config,
    // Re-export full Watchman Operator catalog, extended Uma tools, and project/outreach context helpers.
    OPERATOR_ACTIONS, UMA_OPERATOR_TOOLS_PROMPT, build_outreach_leads_mermaid_graph,
    build_outreach_platform_queries, build_proactive_uma_topic_context,
    build_project_memory_pitch_brief, build_uma_projects_and_outreach_context,
    build_uma_projects_and_outreach_context_with, execute_uma_extra_tool, is_operator_action,
    is_uma_extra_tool, maybe_autosave_explainer_note, normalize_spoken_uma_prompt,
    outreach_audience_label, record_uma_topic_learning, resolve_option_disambiguation,
    synthesize_outreach_prospect_query,
    OptionVisualSpec, PageBackgroundPreset, PaletteSwatches, ReplyJudgeInput, ReplyJudgeIssue,
    ReplyJudgeVerdict, cached_design_backgrounds, cached_design_palette, colour_of_name,
    design_visuals_version, format_background_picks,
    judge_chat_reply, parse_background_picks, parse_option_visual, parse_option_visual_with_label,
    record_reply_judge_turn_async,
};
pub use app::{
    CrashEntry, GeneralPrefs, HostEnvReport, INCORD_SOCIAL_LINKS, InstallStamp, NotificationPrefs,
    RunningWork, UninstallReport, UninstallStep, UpdateCheckResult, WATCHMAN_RELEASES_PAGE_URL,
    WindowBounds, app_log_install, app_log_line, app_log_module, app_log_path,
    attach_child_log_pipes, autostart_entry_path, blocks_shutdown,
    read_combined_log_tail, redact_log_secrets, start_external_log_tailer,
    check_upgrade_stamp, check_watchman_release_update, claim_instance_lock, clear_crash_log,
    MinibarAnchorPos, disconnect_and_uninstall_report, fit_window_to_screen, format_log_line,
    get_window_rect_px, load_minibar_anchor_pos, save_minibar_anchor_pos,
    global_cursor_pos_px, inspect_host_env, install_crash_panic_hook, is_autostart_enabled,
    list_engine_tts_voices, list_system_tts_voices, load_crash_log, load_general_prefs,
    load_notification_prefs, play_ui_cue, raise_topmost_window_no_activate,
    read_clipboard_files, read_clipboard_image_png, read_clipboard_text, read_install_stamp,
    read_running_instance_pid, reap_registered_children, record_crash, register_child_pid,
    release_instance_lock, render_linux_autostart_desktop, render_macos_launch_agent_plist,
    save_general_prefs, save_notification_prefs, send_os_notification,
    send_window_to_desktop_bottom, set_autostart_enabled, should_notify, should_notify_at,
    shutdown_block_reason,
    sync_autostart_if_stale,
    center_window_on_primary_monitor, speak_notification_blocking, tracked_child_pids,
    record_handoff_args, take_pending_handoffs, try_handoff_to_running_instance,
    uninstall_manifest_paths, unregister_child_pid,
    write_clipboard_text, write_install_stamp,
    AppMenuCommand, AppMenuGroup, TrayAction, TrayMenuItem, build_app_menu, build_tray_menu,
    tray_quit_warning, matches_wake_phrase, perform_clean_shutdown, play_wav_file, stt_status,
    stt_transcribe_wav, tts_list_voices, tts_speak_bytes, tts_status, speak_text_blocking,
    stop_speaking_now, transcribe_wav_with_fallback, LiveVoiceSession, MicDeviceInfo,
    dictate_once_to_text, encode_mono_16k_wav, encode_pcm16_wav, list_input_microphones,
    record_mic_wav, RustpotterTrainingCapture, WakeModelMeta, WakeRustpotterCheckResult,
    WakeRustpotterStatus, effective_wake_threshold, pcm16_le_to_wav, slugify_wake_name,
    wake_rustpotter_check_pcm, wake_rustpotter_delete, wake_rustpotter_enroll_buffers,
    wake_rustpotter_status, MAX_PERSONAL_PHRASES, PersonalPhraseEntry, PersonalPhrasesStore,
    RustpotterPreset, StoredCommandPhrases, TEACH_TAKES, TeachSessionState, TeachTake,
    TeachTakeStatus, VOICE_COMMAND_DEFS, VoiceCommandDef, add_personal_voice_phrase,
    clear_personal_voice_phrases, incu_shortcut_presets, load_personal_phrases_store,
    mark_voice_command_checked, normalise_voice_phrase, save_personal_phrases_store,
    voice_command_def, wake_word_preset, watchman_activity_presets,
};
// Re-export topic-linked `watchman.redb` local relational store helpers including outreach project targeting.
pub use local_db::{
    AskedDnaHistoryStore, OUTREACH_AUDIENCE_OPTIONS, OUTREACH_SOURCE_OPTIONS,
    OutreachProjectTargeting, close_local_db, load_asked_dna_history,
    load_outreach_project_targeting, local_db_load_or_migrate,
    local_db_load_or_migrate_with_links, local_db_save_and_index, query_local_records_by_topic,
    save_asked_dna_history, save_outreach_project_targeting, watchman_local_db_dir,
};
pub use permissions::{
    PermissionCheck, enable_all_permission_plan, enable_required_permission_plan,
    has_missing_required_permissions, mark_permission_setup_closed, open_permission_settings,
    permission_settings_url, permission_setup_was_closed, probe_permissions, request_permission,
    resolve_windows_consent_values, should_open_permission_setup,
};
pub use workspace_meta::{
    AppearancePrefs, BUILTIN_BG_PRESETS, BUILTIN_PET_DESC, BUILTIN_PET_ID, BUILTIN_PET_NAME,
    GalleryPet, InstalledPet, KeybindingSpec, NoteRecord, PET_ATLAS_COLS, PET_ATLAS_ROWS,
    PET_BAR_BUBBLE_PX, PET_BAR_JUMP_SHARE, PET_BASE_PX, PET_FRAME_H, PET_FRAME_W,
    PET_GALLERY_BASE, PET_GALLERY_CATALOG, PET_GALLERY_REPO_URL, PET_SIZES, PetSizeSpec,
    VOICE_CHARACTERS, VoiceCharacterSpec, default_keybindings, delete_note, disable_keybinding,
    fetch_pet_gallery, generate_builtin_background_preset, install_gallery_pet,
    list_installed_pets, load_appearance_prefs, load_keybindings, load_notes, pet_foot_px, pet_px,
    // Re-export `render_chat_background_effect_bytes` so `watchman-ui` can render global chat background effects.
    pet_size_scale, pet_width, remove_global_chat_background, remove_installed_pet,
    render_chat_background_effect_bytes,
    reset_keybindings, reset_single_keybinding, save_appearance_prefs, save_global_chat_background,
    save_keybinding_override, save_note, save_note_full, search_notes, update_installed_pets,
    valid_pet_id,
};
pub use browser::{
    InbrowseSnapshot, NO_ADDRESS, SitePermission, SiteRule, SiteRulesStore, evaluate_site_rule,
    inbrowse_capabilities, inbrowse_dork, inbrowse_dork_text, inbrowse_extract, inbrowse_health,
    inbrowse_snapshot,
    load_site_rules, normalize_address_input, safe_search_url, save_site_rules,
    validate_browser_url,
};
pub use harness::{
    AgyStreamParser, ClaudeStreamParser, HarnessStreamEvent, HarnessSubagentEvent,
    // Re-export live mid-turn stdin injection helpers so Orchestrator Lead chat works without queueing.
    HarnessToolKind, HarnessTurnRequest, HarnessTurnResult, cancel_active_harness_turn,
    clear_session_cancelled, format_live_harness_user_payload, has_active_harness_stdin,
    inject_live_harness_user_message, is_cli_harness, is_session_cancelled, run_harness_turn,
    should_use_incode_chat, write_active_harness_stdin,
};
pub use integrations::{
    AGENT_MAIL_KIND, CONNECTOR_CATALOG, CalendarEvent, ConnectorKindSpec, ConnectorPermissionRow,
    ConnectorRecord, ConnectorStore, ConnectorTestResult, LinkPreview, LoginBrowserOption,
    NativeWhatsAppStatus, OAuthCallbackResult, OAuthProviderStatus, RateLimitStore, ReminderItem,
    SOCIAL_SITE_SPECS, SecretMeta, SocialCookieRecord, SocialLoginLaunch, SocialSiteSpec,
    PrCheckRun, TrackerComment, TrackerIssue, bind_oauth_loopback, capture_and_save_social_cookies,
    create_github_issue, create_linear_issue, fetch_ado_comments, fetch_github_item_comments,
    fetch_github_pr_checks, fetch_github_pr_diff, fetch_gitlab_notes, fetch_jira_comments,
    fetch_linear_comments, post_ado_comment, post_github_item_comment, post_gitlab_note,
    post_jira_comment, post_linear_comment, update_github_item_state, connect_native_whatsapp,
    connect_cloud_oauth_provider, connector_auth_allowed, connector_catalog_unique_ids,
    connector_kind_spec, connector_secret_fields, create_calendar_event, dedupe_connectors,
    detect_login_browsers, disconnect_native_whatsapp, disconnect_oauth_provider,
    fetch_azure_devops_work_items, fetch_connector_permissions, fetch_gitlab_issues,
    fetch_jira_issues, fetch_linear_issues, fetch_link_preview, fetch_native_whatsapp_status,
    fetch_oauth_statuses, forget_social_login, is_safe_public_preview_url,
    is_social_cookie_site, list_calendar_events, list_reminders, load_all_saved_social_cookies,
    load_connectors, local_lan_ipv4, open_social_login_browser, parse_html_preview,
    register_watchman_browser_cdp_port, remove_connector, request_whatsapp_pair_code,
    save_connector_from_dialog, save_connector_full, save_connectors, save_reminders,
    saved_social_cookie_count, social_site_spec, sync_all_cloud_oauth_tokens_to_inagent,
    sync_cloud_oauth_token_to_inagent, watchman_browser_cdp_port,
    test_builtin_mail_live, test_connector_live, test_oauth_provider_live, test_whatsapp_live,
    update_connector_permission, upsert_connector, vault_delete, vault_get, vault_list_meta,
    vault_set, wait_oauth_callback, RecordingEntry, cache_inbox_media, capture_screen_png,
    discord_connector_me, github_connector_viewer, list_recordings, save_recording_entry,
    x_connector_user_by_username,
    ArchivedProjectRecord, GithubCliStatus, GithubDeviceCode, InboxGithubAccountStatus,
    InboxLiveSnapshot, InboxTrackerHiddenPrefs, InboxWorkItem, JiraAccountStatus, JiraProjectItem,
    LinearTeamItem, NOTIFICATION_CATEGORY_SPECS, ProjectNotificationRule, TokenTrackerStatus,
    ado_settings_status, default_worktrees_root, disconnect_ado_settings,
    disconnect_gitlab_settings, disconnect_inbox_github_live, disconnect_jira_settings,
    disconnect_linear_settings, fetch_inbox_github_status_live, fetch_inbox_live_snapshot,
    gitlab_settings_status,
    jira_settings_status, linear_settings_connected, list_git_branches_for_worktree,
    list_jira_projects_live, list_linear_teams_live, load_archived_projects,
    load_clean_finished_worktrees, load_inbox_tracker_hidden_prefs,
    load_project_notification_rules, poll_github_device_signin_live, probe_github_cli_live,
    save_ado_settings_live, save_archived_projects, save_clean_finished_worktrees,
    save_gitlab_settings_live, save_inbox_github_token_live, save_inbox_tracker_hidden_prefs,
    save_jira_settings_live, save_linear_settings_live, save_project_notification_rules,
    start_github_device_signin_live,
};
pub use memory_engine::{
    AgentModelInfo, AgentModelSlot, AgentProviderInfo, BootGateSnapshot, BootModelInfo, ChatReply,
    DEFAULT_API_VERSION, DEFAULT_CLOUD_GATEWAY_URL, DEFAULT_CLOUD_WEB_URL,
    DEFAULT_ENGINE_TIMEOUT_MS, DEFAULT_INAGENT_URL, DEFAULT_INBROWSE_URL, DEFAULT_INCU_URL,
    DEFAULT_INMEM_URL, DEFAULT_INSI_ERRORS_URL, DEFAULT_INSI_HTTP_URL, DEFAULT_INVEDA_URL,
    DEFAULT_LIVE_ORIGIN_URL,
    DEFAULT_MAILPIT_SMTP_ADDR, DEFAULT_ORCH_CONTROL_TIMEOUT_MS, DEFAULT_ORCH_EDIT_TIMEOUT_MS,
    DEFAULT_ORCH_FAIL_TIMEOUT_MS, DEFAULT_ORCH_LONG_POLL_HOLD_S, DEFAULT_ORCH_LONG_POLL_MARGIN_MS,
    DEFAULT_ORCH_LONG_POLL_MAX_S, DEFAULT_ORCH_MAX_REPAIRS, DEFAULT_ORCH_MAX_WORKERS,
    DEFAULT_PHONE_APP_HOST, DEFAULT_PROBE_TIMEOUT_MS, DEFAULT_STT_TIMEOUT_MS,
    DEFAULT_TTS_TIMEOUT_MS, HEADER_ENGINE_TIMEOUT_MS, HEADER_OWNER_APP_KEY,
    cloud_gateway_base_url, cloud_web_base_url, custom_service_api_url, engine_timeout_ms,
    inagent_bind_addr, inagent_port, inbrowse_bind_addr, inbrowse_host_port, incu_bind_addr,
    incu_port, inmem_bind_addr, inmem_port, insi_errors_api_url, insi_errors_base_url,
    insi_errors_bind_addr, insi_http_api_url, insi_http_base_url, insi_http_bind_addr,
    inveda_api_url, inveda_base_url, inveda_bind_addr,
    live_origin_base_url, mailpit_base_url_cfg, mailpit_bind_addr, mailpit_smtp_addr,
    orch_approve_timeout_ms, orch_control_timeout_ms, orch_edit_timeout_ms, orch_fail_timeout_ms,
    orch_max_proposal_repairs, orch_max_workers_cap, orch_plan_context_timeout_ms,
    orch_propose_timeout_ms, orch_respond_timeout_ms, phone_app_host,
    EmailAccountInfo, EmailSummary, EngineBootStep, EngineProjectGroupRecord, EngineSnapshot,
    BootProbeClient, api_name, default_ready_paths, evaluate_boot_snapshot, fetch_boot_models,
    fetch_memory_groups_live, mutate_memory_group_live, probe_ready_path, read_engine_boot_step,
    pretty_model_label, resolve_agent_slot_default,
    GitFileChange, LeadSummary, LiveChatMessage, LiveConversation, LiveSessionEntry,
    LiveSessionInfo, PendingApproval, ProjectFileEntry, ProjectItem, ServiceStatus, api_version,
    collapse_effort_model_variants, ensure_default_incode_api_models, ensure_inmem_running,
    inagent_api_url, inagent_base_url, inbrowse_api_url, inbrowse_base_url, incu_api_url,
    incu_base_url, inmem_api_url, inmem_base_url, inspect_git, list_project_files,
    load_engine_config, poll_snapshot, restart_inmem_engine, run_inmem_setup_background,
    run_inmem_setup_sync,
    send_engine_chat, set_active_cli, set_active_cli_with_model, set_proxy_authority, start_inmem_service,
    trigger_inmem_models_replan, unwrap_api_chat_target, write_setup_sources, find_local_binary, HostHttpSummary,
    fetch_assistant_settings, fetch_audit_findings, fetch_dna_snapshot, fetch_graph_export,
    fetch_guard_enforcement, fetch_insi_report, fetch_local_llm_status, fetch_orch_models,
    fetch_owner_feed, fetch_owner_history, fetch_p2p_bindings, fetch_privacy_settings,
    fetch_registry_spaces, fetch_research_categories, fetch_research_categories_list,
    fetch_rules_list, fetch_studio_models,
    fetch_teams_list, fetch_topic_merges, fetch_topics, fetch_user_profile,
    fetch_voice_models_status, fetch_wag_status, format_research_context_markdown,
    poll_host_http_summary, post_owner_decision,
    register_fresh_project_folder, register_project_folder, remove_project_automations_live, remove_project_completely_live,
    remove_registered_project, resolve_project_cwd,
    run_research_context, run_research_context_full, run_research_context_text,
    run_research_context_text_with_news, run_research_source, SseHandle, SseMessage, add_rule,
    add_rule_text, add_skill, bind_p2p_folder, bind_p2p_folder_path, clear_solved_audit_findings,
    create_registry_space, create_task_blackboard, create_team, create_team_named,
    dismiss_audit_finding, github_device_poll, github_device_start, github_disconnect, join_team,
    join_team_invite, local_llm_generate, orch_approve_proposal,
    orch_models_refresh, orch_wake_run, parse_sse_block, post_task_gate, post_task_handoff,
    post_task_review, post_task_scratchpad, post_task_state, privacy_detokenize,
    privacy_detokenize_text, privacy_tokenize, privacy_tokenize_text, run_commit_secret_scan,
    adopt_guard_baseline, create_gemini_live_session, dna_ai_kb_ingest, dna_ai_query,
    dna_ai_soul_reflect, fetch_crypto_signing_requests, probe_tts_speak_stream,
    save_assistant_settings, save_guard_enforcement,
    save_heartbeat_timeout, save_plugin_auth_key, save_privacy_settings,
    save_roadmap_continuation, save_user_profile, save_user_profile_name, set_skill_category,
    set_skill_enabled, set_skill_project, start_notifications_stream,
    start_owner_stream, studio_delete_history, studio_generate, studio_generate_prompt,
    trigger_dna_observe,
    trigger_dna_watch, trigger_insi_run, unbind_p2p_folder, undo_topic_merge,
    voice_models_replan, wag_issue, wag_revoke, wag_rotate_keys, GraphEdgeItem, GraphNodeItem,
    GuardApprovalItem, MemoryDashboardSnapshot, MemoryGraphSnapshot, MemoryGuardSnapshot,
    MemoryRuleItem, MemorySearchHit, MemoryTopicItem, ToolRecordItem, TopicMergeItem,
    fetch_memory_dashboard, rename_memory_topic, search_memory_entries, set_guard_autopilot,
    write_memory_lesson,
    Atlas3DLayout, CountRow, DegreeBucket, GraphConversationMessage, GraphHealthSummary,
    GraphHotspot, GraphLayoutMode, GraphModel, GrowthPoint, MEMORY_GRAPH_MAX_NODES,
    MemoryStatsFull, ModelEdge, ModelNode, NodeMetrics, Point2D, Point3D, RawMemoryEdge,
    RawMemoryGraph, RawMemoryNode, ReachDirection, ReachResult, RecencyWindow,
    RecordedProjectItem, RecordedRunItem, RecorderReportFull, RegistryProjectItem, RouteResult,
    SolvedCallItem, SpaceGraphView, SpaceSummary, StarMapLayout, StarSector,
    TOPICS_ITEMS_PER_STORE, TOPICS_RANKED_LIMIT, TOPIC_STORE_NAMES, TopicMergeFull, TopicRowFull,
    TopicStoreBucket, TopicStoreItem, TopicViewFull, analyze_graph_health, build_graph_model,
    compute_atlas_3d_layout, compute_force_layout, compute_layered_layout, compute_memory_stats,
    compute_reach, compute_star_map_layout, fetch_graph_conversation_messages_live,
    fetch_raw_memory_graph_live, fetch_recent_runs_live, fetch_recorded_projects_live,
    fetch_recorder_report_live, fetch_registry_projects_live, fetch_solved_calls_live,
    fetch_topic_merges_full_live, fetch_topic_view_live, fetch_topics_full_live,
    filter_graph_model, find_shortest_path, graph_edge_key, move_graph_conversation_live,
    parse_raw_memory_graph, parse_recorder_report, parse_topics_full, pretty_space,
    // Export adaptive tool-record gain, filter, and raw-blob APIs for `watchman-ui`.
    WatchmanGainSummary, WatchmanToolGainRow, fetch_watchman_filters_live,
    fetch_watchman_gain_live, fetch_watchman_raw_blob_live, optimize_watchman_tool_output_live,
    proven_by_tool, rename_topic_full_live, saved_tokens_by_tool, search_graph_nodes, space_graph,
    time_ago_ms,
    topic_store_label, undo_topic_merge_full_live, DnaFieldItem, fetch_dna_fields, save_dna_field, AutomationsSnapshot, BackgroundJobItem, GithubConnectionStatus,
    InsiReportSummary, disconnect_github_account, fetch_automations_snapshot,
    poll_github_device_login, run_background_job_now, set_auditor_enabled,
    set_background_job_enabled, start_github_device_login,
    AUDIT_CADENCES, AUDIT_GUIDELINES, AUDIT_PAIRING_POLICIES, AuditFindingFull, AuditResolved,
    AuditSettingsFull, AuditStateFull, EngineGuidelineSpec, FeedPost, FindingRound,
    ForwardAllProject, INSI_ERRORS_ORIGIN, InsiCheckItem, InsiErrorFrame, InsiErrorIssue,
    InsiErrorsReply, InsiReportFull, InsiResearchEntry, InsiTaskItem, JOBS_TRIGGER,
    JobsSettingsFull, JobsStateFull, JobsStatusFull, MAX_JOBS_CALLS_PER_HOUR, OwnerCard,
    owner_card_authority_level, owner_card_deadline, owner_card_expires_in, owner_card_kind,
    owner_card_past_deadline, owner_card_short_clock, owner_card_time_left_share,
    extract_sse_notice_project, is_shown_engine_sse_notification, parse_engine_sse_notice_json,
    PRD_MAX_CHARS, PROXY_GUIDELINES, ProxyBrief, ProxyConfig, ProxyDecision, ProxyRunsOn,
    ROADMAP_STATUSES, RoadmapItem, audit_on_for, audit_per_folder, audit_trigger_label,
    authority_from_decision, authority_hint, authority_label, authority_to_decision_patch,
    clear_solved_audit_findings_live, decide_owner_card_live, dismiss_audit_finding_live,
    fetch_audit_findings_live, fetch_audit_state_live, fetch_forward_all_live,
    fetch_insi_errors_live, fetch_insi_report_live, fetch_jobs_state_live,
    fetch_pending_owner_cards_live, fetch_project_feed_live, fetch_proxy_config_live,
    finding_tab_of, forward_all_on_for, jobs_is_on, next_roadmap_id, post_to_proxy_live,
    project_short_label, proxy_on_for, proxy_per_project, proxy_trigger_label,
    register_insi_error_project_live, run_insi_now_live, run_jobs_now_live, same_project_ref,
    save_audit_settings_live, save_jobs_settings_live, save_proxy_config_live,
    set_forward_all_live, set_insi_error_status_live, with_folder_audit,
    CRYPTO_CHAINS, CryptoChainSpec, CryptoPaymentRequestRecord, CryptoStateRecord,
    CryptoWalletRecord, DnaRelationshipRecord, MOBILE_WALLET_APPS, PROFILE_PEOPLE_GROUPS,
    PROTECTED_FIELD_CHOICES, PreparedCryptoTxRecord, PrivacyAiViewRecord,
    RELATIONSHIP_OPTIONS, RelationshipCategory, RelationshipOptionSpec, TokenizeResultRecord,
    UserProfileRecord, UserProfileResponse, UserProfileStatus, VAULT_CATEGORIES,
    VaultCatalogItemRecord, VaultCategorySpec, crypto_chain_spec, detokenize_local_typed,
    detokenize_streaming_local, fetch_crypto_state, fetch_dna_relationships,
    fetch_privacy_ai_view, fetch_user_profile_typed, format_relation_label, is_assigned_relation,
    normalize_relation_value, parse_interests_csv, prepare_crypto_payment,
    read_relationship_aliases, relation_category, remove_crypto_wallet,
    remove_privacy_vault_item, save_crypto_wallet, save_privacy_vault_item,
    save_user_profile_typed, short_hex_address, summarize_about_you_note,
    sync_people_contacts_live, tier_for_relation, tokenize_for_cloud_typed,
    update_crypto_config, update_crypto_request_status, update_dna_relationship_identity,
    update_dna_relationship_relation, update_privacy_policy, validate_user_profile,
    vault_category_spec, write_relationship_aliases,
    AiDnaExemplarRecord, AiDnaPackRecord, AiKbHitRecord, AiKbStatusRecord, COUNTRY_DIAL_CODES,
    DnaAccessGrantRecord, DnaAuditEntryRecord, DnaEpisodicRecord, DnaFieldTemplate,
    DnaGroupTemplate, DnaHoldingRecord, DnaIdentityRecord, DnaLearningRecord,
    DnaPlatformVoiceRecord, DnaSnapshotRecord, DnaSourceRefRecord, DnaWatchRulesRecord,
    fetch_recent_user_chat_questions, record_uma_learning_entry,
    GRANTABLE_DNA_TABLES, OutreachAttachmentRecord, OutreachConfigRecord,
    OutreachDnaSnapshotRecord, OutreachProspectRecord, OutreachStatsRecord, PermanentSoulRecord,
    QUICK_DNA_GRANTEES, SoulEmotionRecord, USER_DNA_GROUPS, WhatsAppPhoneAudit,
    delete_dna_entry_typed, draft_outreach_lead, enrich_outreach_lead, fetch_ai_dna_pack,
    fetch_ai_kb_status_full, fetch_ai_soul_full, fetch_dna_audit_list, fetch_dna_grants_list,
    fetch_dna_snapshot_full, fetch_outreach_dna_full, fix_all_missing_whatsapp_codes,
    infer_country_dial_code, inspect_whatsapp_contact_phone, make_dna_slug_id,
    normalize_whatsapp_e164, parse_csv_tokens, patch_dna_entry_typed, put_dna_entry_typed,
    query_ai_kb_full, read_media_sharing_policy, refine_ai_dna_rule, revoke_dna_grant_typed,
    run_outreach_prospect_query, save_ai_soul_full, save_contact_whatsapp_number,
    save_dna_grant_typed, save_dna_identity_entry, save_chat_dna_identity_field,
    set_dna_contact_tone_notes, set_dna_entry_locked, add_dna_holding_entry,
    add_dna_learning_entry, strip_structured_relationship_notes, suppress_outreach_lead,
    trigger_outreach_heartbeat, update_outreach_dna_config, upsert_chat_dna_interest,
    // Re-export universal owner DNA observer helpers at the crate root.
    DetectedChatRelationshipSignal, OwnerObserveOutcome, OwnerObserveRequest,
    derive_owner_input_topic, detect_chat_relationship_and_media,
    link_owner_input_to_personal_graph, observe_owner_input_live, query_ai_dna_guidance_block,
    sanitize_owner_coding_input, spawn_owner_input_observe_bg,
    sync_chat_detected_relationship_and_media,
    upsert_chat_dna_relationship, write_media_sharing_policy,
    AgentEngineStatus, AgentPrefs, ApprovedEditRecord, AuditFindingRecord, ChatPrefs, DesignPrefs,
    GuardCheckRecord, GuardsFullSnapshot, LocalModelSlotRecord, LocalModelsSnapshot,
    PluginAuthRecord, RESEARCH_KEY_PROVIDERS, RESEARCH_NEWS_CATEGORIES, RESEARCH_SOURCES,
    RESEARCH_WEB_PROVIDERS, RESEARCH_WINDOW_CHOICES, RULE_ACTIONS, ResearchEngineSettingsSnapshot,
    ResearchKeyStatus, ResearchPrefs, ResearchProviderUsage, ResearchWebProviderSpec,
    RuleFullRecord, SkillFullRecord, StudioModelRecord, VoicePrefs,
    add_approved_edit_typed, delete_rule_full, edit_rule_full, fetch_agent_engine_status,
    fetch_guards_full, fetch_local_models_snapshot, fetch_plugin_auth_list,
    fetch_research_keys_typed, fetch_research_settings_from_engine, fetch_rules_full,
    fetch_skills_full, fetch_studio_models_typed,
    load_agent_prefs, load_chat_prefs, load_design_prefs, load_local_speech_choice,
    load_research_prefs, load_voice_prefs, parse_rule_tags, research_settings_engine_payload,
    research_web_provider_spec, research_web_window_note, revoke_approved_edit_typed,
    rule_body_text, rule_heading_parts, save_local_speech_choice,
    save_agent_prefs, save_chat_prefs, save_design_prefs, save_heartbeat_timeout_typed,
    save_research_key, save_research_prefs, save_rule_full, save_subagent_limit_typed,
    save_voice_prefs, set_all_guard_checks_typed, set_guard_check_typed,
    set_owner_approval_off_typed, arm_guard_once_typed, set_guard_escalation_limits_typed,
    sign_out_plugin_auth, sync_research_connectors_to_engine, sync_research_settings_to_engine,
    test_local_llm_prompt,
    test_rules_query, fetch_mcp_sources_list, wag_issue_typed, with_rule_tags,
    AgentsFullPrefs, CHAT_REPLY_TOKEN_STOPS, CLI_FOLD_PERCENT_STOPS, CONTEXT_WINDOW_STOPS,
    EngineAgentModels, HEARTBEAT_EXTEND_CHOICES, HEARTBEAT_IDLE_CHOICES, HEARTBEAT_MIN_CHOICES,
    HEARTBEAT_RETRY_CHOICES, HeartbeatTimeoutConfig, IncodeTokenLimits, KEEP_TOOL_TURNS_STOPS,
    MAX_STEPS_STOPS, ModelEffortPair, OrchModelBars, OrchModelRow, OrchModelSource,
    OrchModelTable, OrchRoleChoice, ProviderSubagentPref, REPLY_TOKEN_STOPS, SubagentLimitConfig,
    WagAuditRecord, WagFullSnapshot, WagGrantRecord, WagProviderRecord, correct_orch_model_row,
    delete_wag_provider_typed, detect_windows_sandbox_status, decode_jwt_preview,
    run_windows_sandbox_setup_action_engine, fetch_engine_agent_models,
    fetch_heartbeat_timeout_typed, fetch_orch_model_table, fetch_subagent_limit_typed,
    fetch_wag_full_snapshot, format_cli_fold_stop, format_keep_turns_stop, format_steps_stop,
    format_token_stop, load_agents_full_prefs, load_incode_token_limits,
    mint_and_exchange_wag_typed, refresh_orch_model_table, revoke_wag_jti_typed,
    save_agents_full_prefs, save_engine_agent_models, save_heartbeat_timeout_exact,
    save_incode_token_limits, save_subagent_limit_exact, upsert_wag_provider_typed,
    CodeVersionRecord, InviteBundle, MergeCandidateRecord, MergeProposalRecord,
    MergeStateSnapshot, OwnerKeySnapshot, P2pBindingRecord, P2pBindingsSnapshot, SelfNodeRecord,
    TeamGrantsRecord, TeamInviteCode, TeamJoinedRecord, TeamMemberRecord, TeamPeerRecord,
    TeamPeersSnapshot, TeamRecord, add_team_member_live, approve_p2p_merge_live,
    bind_p2p_folder_live, create_team_invite_live, create_team_live, delete_team_live,
    fetch_owner_channel_live, fetch_owner_key_live, fetch_p2p_bindings_live,
    fetch_p2p_code_versions_live, fetch_p2p_merge_candidates_live, fetch_p2p_merge_state_live,
    fetch_p2p_peers_live, fetch_team_members_live, fetch_teams_typed, join_team_with_code_live,
    looks_like_node_key, looks_like_team_key, make_invite_bundle, propose_p2p_merge_live,
    read_invite_bundle, remove_team_member_live, reveal_p2p_team_key_live,
    rotate_p2p_team_key_live, set_owner_channel_live, set_owner_key_live, set_p2p_grants_live,
    set_team_member_role_live, set_team_merge_policy_live, set_team_sync_paused_live,
    unbind_p2p_folder_live,
    NetworkVitals, PlacedCountry, PlacedMachine, addr_host, country_ll, network_vitals,
    p2p_disabled, peer_live, place_by_country, reach_label, short_node, world_rings,
};
pub use projects::{
    CheckpointFileStatus, DirEntryInfo, ExternalEditorInfo, FilePreview, GitBranchInfo,
    GitChangesSnapshot, GitCommitEntry, GitDetailedFile, GitRefInfo, PROJECT_COLOR_HSL,
    ProjectAppearance, ProjectGroupRecord, ProjectPrefsStore, WorktreeInfo, checkpoint_file_diff,
    checkpoint_keep_all, checkpoint_mark_edited, checkpoint_prepare_file, checkpoint_status,
    checkpoint_undo_all, checkpoint_undo_file,
    create_fs_entry, create_git_worktree, default_project_color_index, delete_fs_entry,
    detect_external_editors, git_blame_file, git_cherry_pick, git_commit, git_commit_diff,
    git_discard_all, git_discard_file, git_file_diff, git_file_status_map, git_head_message,
    git_pull, git_push, git_stage_all, git_stage_file, git_stash_pop, git_stash_push, git_sync,
    git_unstage_all, git_unstage_file, inspect_git_changes_detailed,
    list_dir_entries, list_git_branches, list_git_worktrees, load_project_prefs,
    merge_git_worktree, normalize_hex_color, normalize_project_key, open_in_external_editor,
    open_in_terminal, pick_project_background_dialog, pick_project_logo_dialog, read_file_text,
    remove_git_worktree, remove_project_background_file, remove_project_logo_file,
    rename_fs_entry, save_project_background_file, save_project_logo_file, save_project_prefs,
    // Re-export GitHub/Git clone URL parser, recency file picker, and benchmark score logger.
    BenchScoreEntry, RecentProjectFile, append_bench_score_jsonl, collect_recent_project_files,
    search_project_files, watchman_data_dir, DetectedProjectSite, ParsedGitCloneUrl,
    ProjectCreateProposal, ProjectFolderKind, ProjectSiteConfig, RefusedPlace, SoftwareProbeItem,
    clone_project_from_git, create_project_folder, default_projects_place,
    ensure_default_projects_place, extract_project_create_proposal,
    new_project_session_instructions, parse_github_clone_url, project_folder_kind,
    refused_project_place, resolve_project_subfolder, strip_project_create_directives,
    suggest_project_folder_name, valid_project_name,
    // Re-export serialized worktree merge lock and local Cargo build coordinator helpers.
    backup_and_clean_watchman_project_bundle, coordinated_cargo_env, coordinated_cargo_jobs,
    copy_worktree_includes, detect_project_site_info, download_https_to_file,
    link_worktree_dependencies, load_project_sites, probe_installed_software,
    project_site_lan_url, read_worktree_include_list, render_daemon_supervisor_config,
    restore_watchman_project_bundle, save_project_sites, shared_worktree_cargo_target_dir,
    sync_dirty_main_files_to_worktree, with_repo_merge_lock,
    SiteTunnelHandle, slugify_site_name, start_site_tunnel, EnvFileSummary, EnvImportResult, EnvScanResult, ProjectPlace,
    ProjectProfile, ProjectSecretMeta, ProjectSecretRecord, ProjectServerConfig, QuickGitPopup,
    RepoRemoteInfo, active_keychain_backend, capture_quick_screenshot, delete_project_secret,
    delete_project_secret_env, delete_project_server, deliver_quick_note,
    discover_recent_project_places, env_file_scope, get_project_secret, import_project_env_files,
    inspect_project_remote, list_project_secrets, list_project_secrets_full, load_project_profile,
    load_project_secret_env_for_terminal, normalize_secret_env, normalize_secret_name,
    parse_git_remote_url, quick_git_summary, redact_project_secret_values,
    request_project_secret_key, save_project_profile_links, save_project_server,
    scan_project_env_files, scoped_secret_key, secret_kind_of, set_project_secret,
    set_project_secret_env,
};
pub use providers::{
    API_POOL_PROVIDERS, AccountIdentity, AddApiPoolKeyRequest, ApiModelModality, ApiPoolKeyStatus,
    ApiPoolModel, ApiPoolProvider, ApiPoolSnapshot, ClaudeDeliveryChange, ClaudeModProfile,
    ClaudeModStatus, CliBinaryStatus, CustomApiService, GoogleVoiceServiceStatus, HARNESS_DEFS,
    HarnessDef, InstallStep, LegacyKeyStatus, PROVIDER_ACCOUNT_PROVIDERS, ProjectProviderOverride,
    ProviderAccountRecord, ProviderAccountsFile, ProviderHooksChange, ProviderHooksItem,
    ProvidersPrefs, ProvidersSnapshot, add_api_pool_key, add_incode_api_service,
    api_pool_provider_hint, api_pool_provider_label, fetch_account_models, fetch_account_usage,
    fetch_api_pool, fetch_claude_mod, fetch_grok_cli_models, fetch_provider_hooks,
    harness_sort_rank, harness_title, inspect_cli_binary, load_incode_api_fallback,
    load_legacy_cli_keys, load_provider_accounts, load_providers_prefs,
    login_provider_account_api_key, login_provider_account_subscription, normalize_provider_id,
    parse_grok_models_output, poll_all_account_models, poll_all_account_usages,
    poll_providers_snapshot, prepare_antigravity_login, probe_all_account_identities,
    register_account_folder_with_inmem, remove_api_pool_key, remove_legacy_cli_key,
    remove_provider_account_credentials, reset_api_pool_key_cooldown, save_incode_api_fallback,
    save_legacy_cli_key, save_provider_accounts, save_providers_prefs, set_claude_delivery,
    set_provider_hooks, update_api_pool_config, HarnessVersionStatus, check_harness_versions,
    check_harness_versions_with_remote, parse_semver_triple, run_harness_update,
    InstalledClaudePlugin, OFFICIAL_CLAUDE_MARKETPLACE, OfficialClaudePlugin,
    check_claude_plugin_integrity, disable_claude_plugin, disable_claude_plugin_scoped,
    enable_claude_plugin, enable_claude_plugin_scoped, install_claude_plugin,
    list_installed_claude_plugins, list_official_claude_marketplace_plugins,
    repair_claude_plugin_scoped, sha256_hex, start_plugin_oauth, uninstall_claude_plugin,
    uninstall_claude_plugin_scoped, update_claude_plugin, update_claude_plugin_scoped,
    verify_file_sha256, verify_plugin_manifest_sha256, CursorSubagentRun, CursorSubagentStep, CursorToolCall,
    binary_matches_harness, copilot_available_in, copilot_available_models, cursor_subagent_runs,
    cursor_tool_calls, find_binary_in_npm_package, newest_copilot_available,
    resolve_antigravity_acp_and_cli,
};
pub use documents::{
    DiagramEdge, DiagramIr, DiagramLayout, DiagramNode, DocumentSection, EXPLAINER_PAGE_TEMPLATE,
    ExplainerDoc, ExplainerPanel, ExplainerStyle, ImportedDocument, NoteRevision,
    PositionedDiagramNode, apply_surgical_section_edit, build_standalone_explainer_html,
    build_surgical_escalation_prompt, csv_to_markdown_table, diagram_reach, diagram_route,
    extract_diagram_blocks, fnv1a_hash, haru_surgical_edit_live, import_document_bytes,
    import_document_path, layout_diagram_ir, load_note_revisions, parse_explainer_from_note,
    pick_document_file_dialog, record_note_revision, render_diagram_svg, slice_document_sections,
};
pub use resources::{SystemResources, format_bytes, sample_system_resources};
pub use live::{
    DEFAULT_LIVE_ORIGIN, DecodedMeetingReport, GestureEvent, GestureTrackerHandle,
    LiveCameraDevice, LiveCameraHandle, LiveFrameRgba, LiveMeetingSession, LiveMeetingUtterance,
    LiveMoqJoinGrant, LiveRoomAudioMode, LiveRoomPolicySnapshot, LiveRoomTransportHandle,
    LiveScreenSource, LiveSpeakRequest, LiveTransportEvent, LiveTransportOutbound,
    MOQ_LITE_ALPN, MOQ_LITE_DRAFT_VERSION, MoqBroadcastCatalog, MoqControlFrame, MoqQuicTarget,
    MoqTrackSpec, ScreenTarget, TranscriptSegment, UmaMeetingVoiceMode, WatchmanLiveMode,
    build_decoded_meeting_report, build_live_recording_filename, build_moq_quic_client_config,
    build_moq_webtransport_url,
    capture_live_screen_rgba, cleanup_live_vision_temp_frames, compute_motion_centroid,
    decode_moq_frame, decode_pcm16k_meeting_for_uma, decode_quic_varint, encode_moq_frame,
    encode_quic_varint, ensure_live_recordings_dir,
    extract_main_meeting_points, fetch_live_room_policy, format_live_screen_source_label,
    format_live_timestamp, format_meeting_note_markdown, format_recent_meeting_context,
    format_recording_duration, generate_live_secret, get_watchman_live_origin,
    ingest_meeting_report_into_inmem, is_addressed_to_uma, is_excluded_live_app,
    list_live_cameras, list_live_screen_sources, normalize_ws_relay_url, parse_inbound_live_json,
    parse_live_share_url, parse_moq_quic_endpoint, parse_screen_source_id, record_uma_live_visual_observation,
    recordings_dir_from_home, request_live_room_join, resolve_moq_room_name,
    sanitize_live_room_slug, sanitize_recording_filename, save_live_meeting_note,
    save_live_recording_wav, save_live_vision_temp_frame, send_live_speak_decision,
    set_watchman_live_origin, team_live_room_id, team_live_share_url, uma_live_room_id,
    uma_live_share_url, update_live_room_security,
};
pub use whiteboard::{
    WhiteboardRunResult, WhiteboardToolCall, WhiteboardVisualCard, board_voice_target,
    call_whiteboard_http, extract_whiteboard_calls, is_board_link, normalize_whiteboard_args,
    post_board_voice, run_whiteboard_calls, should_auto_whiteboard, visual_card_from_call,
    whiteboard_api_protocol_hint, whiteboard_mode_instructions, with_board_look,
};
pub use runtime::{
    DEFAULT_PHONE_PORT, DeviceAccess, DevicesStore, LocalRpcServer, MAX_PHONE_PORT,
    MIN_PHONE_PORT, PHONE_APP_PAIR_HOST, PairedDevice, PhoneAccessPrefs, PhonePairInfo,
    RelayLinkStatus, RelayPairing, RelayPhoneRecord, RpcMethodSpec, RuntimeEvent,
    RuntimeServiceEntry, WsFrame, add_paired_device, build_lan_pairing_info, call_local_rpc,
    compute_ws_accept, discover_local_rpc_port, discover_runtime_services, dispatch_local_rpc, encode_ws_text_frame,
    fetch_relay_link_status, fetch_relay_phones, generate_device_token, load_devices,
    load_phone_access_prefs, phone_link_sign_in, phone_link_sign_out, publish_runtime_event,
    read_ws_frame, remove_relay_phone, revoke_paired_device, rpc_method_catalog, save_devices,
    save_phone_access_prefs, start_relay_pairing, subscribe_runtime_events,
    unsubscribe_runtime_events, verify_paired_device_token,
};
pub use sessions::{
    AttachmentInfo, BatchMessage, CACHE_TTL_MS, CHAT_ID_PREFIX, COLD_SESSION_MS, COMPACT_BEFORE_MS,
    CacheExpirySetting, ExpiryActionKind, HaruIntakeResult, HaruVoiceVerdict, INTAKE_JSON_END,
    INTAKE_JSON_MARKER, LARGE_CONTEXT_TOKENS, MAX_INLINE_INTAKE_BYTES, NormalizedTurnEvent,
    PrewarmedChatTurn, REPLY_TOPIC_RULE, RunEvent, SESSION_ID_PREFIX, SESSION_PACKET_TOKENS,
    SavedSessionRecord, SavedSessionTurn, SessionLogEvent, SessionMemoryPacket, TOPIC_NAME_CHARS,
    USER_CHAT_HOME, WatchmanCaptureEvent, cache_status_label, capture_watchman_events,
    check_session_saved_state, classify_busy_followup_local, classify_voice_with_haru_llm,
    consume_prewarmed_chat_turn, delete_local_session, delete_project_local_sessions,
    // Re-export prompt-cache prefix stability monitor, prewarm, and idle hibernation helpers.
    CachePrefixStatus, IDLE_HIBERNATION_TTL_MS, PrefixStabilityState, documented_cache_ttl_ms,
    enqueue_capture_event, evaluate_expiry_action, evaluate_prefix_stability, fetch_capture_state,
    fetch_capture_stuck, fnv1a_prefix_hash, prewarm_provider_endpoints_async,
    should_hibernate_idle_session,
    fetch_chat_request_block, fetch_project_roadmap, fetch_project_roadmap_turn_end,
    fetch_prompt_read, fetch_session_memory, fetch_session_memory_with_context,
    notify_project_roadmap_owner_message, observe_project_setup, format_direct_answer_message, format_intake_envelope,
    inmem_run_begin, inmem_run_close, is_compact_command, is_filler_message, is_full_log_agent,
    is_local_passthrough_prompt, is_meta_message, load_local_sessions, memory_handoff_prompt,
    parse_acp_event, parse_haru_voice_json, parse_opencode_event, parse_pi_event,
    prewarm_chat_turn_bg, read_attachment_info, recall_chat_topic_memory, reply_topic,
    request_haru_busy_route, request_haru_intake, save_chat_turn_to_memory, save_local_session,
    save_memory_handoff, save_session_messages_batch, session_topic_id, sniff_mime_type,
    strip_topic_lines_for_speech, topic_id_for, topic_name, topic_rule_line,
    update_haru_compact_state, watchman_chat_workspace_dir, without_reply_topic,
    worth_saving_message, wrap_with_session_memory, wsession_conv_id, SessionSearchHit,
    build_transfer_packet, search_saved_sessions, BUNDLE_SCHEMA_VERSION, SessionBundle,
    export_session_bundle, import_session_bundle, SESSION_STORE_SCHEMA, SessionIndexEntry,
    SessionStoreIndex, index_session_record, link_session_orch_run, load_session_index,
    query_session_index, save_session_index, set_session_archived,
};
pub use task_board::{
    // Re-export rich worker subtask struct and orch-aware loader for zero-404 Task Board rendering.
    RealTestResult, RealTestSpec, RepoMapResult, SCRATCHPAD_KINDS, TaskBoardListResult,
    TaskBoardSnapshot, TaskBoardState, TaskBoardSummary, TaskBoardWorkerItem, TaskChecklistItem,
    TaskGateResult, TaskHandoff, TaskReview, TaskScratchpadEntry, TaskTraceEvent,
    active_task_id_for_project, append_task_board_scratchpad, build_active_task_blackboard_prompt,
    format_project_board_agent_guide, format_task_blackboard_block, get_task_board,
    get_task_board_with_hint, is_task_list_tool_name, list_task_boards, log_task_board_trace,
    open_task_board, parse_legacy_task_list_from_text, parse_task_snapshot, parse_task_state,
    project_board_id, record_task_board_test_result, refresh_task_board_repo_map,
    run_task_board_gate, send_agent_board_message_live, set_active_task_id_for_project,
    submit_task_board_review, task_list_progress_label, update_task_board_state,
    write_task_board_handoff,
};
pub use usage::{
    // Re-export real per-message date+time and elapsed duration formatters.
    ApiCreditItem, FooterUsageSnapshot, ProviderUsageItem, UsageGroup, UsageWindow,
    current_unix_ms, format_elapsed_duration, format_local_datetime_from_unix,
    format_local_datetime_now, format_reset_countdown_ms, format_reset_duration_ms,
    parse_reset_timestamp_ms, poll_footer_usage,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    #[test]
    fn dynamic_api_version_urls_have_no_hardcoded_local_v1_paths() {
        let ver = api_version();
        assert!(!ver.is_empty());
        assert_eq!(
            inmem_api_url("/memory/agents"),
            format!("{}/{}/memory/agents", inmem_base_url(), ver)
        );
        assert_eq!(
            inagent_api_url("personal/email/messages"),
            format!("{}/{}/personal/email/messages", inagent_base_url(), ver)
        );
        assert_eq!(
            inbrowse_api_url("browser/snapshot"),
            format!("{}/{}/browser/snapshot", inbrowse_base_url(), ver)
        );
        assert_eq!(
            incu_api_url("action"),
            format!("{}/{}/action", incu_base_url(), ver)
        );

        fn scan(dir: &Path, hits: &mut Vec<String>) {
            let Ok(rd) = fs::read_dir(dir) else { return };
            for entry in rd.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    scan(&p, hits);
                } else if p.extension().and_then(|e| e.to_str()) == Some("rs") {
                    let Ok(src) = fs::read_to_string(&p) else {
                        continue;
                    };
                    let body = if p.ends_with(Path::new("src/lib.rs"))
                        || p.ends_with(Path::new("src\\lib.rs"))
                    {
                        src.split("fn dynamic_api_version_urls_have_no_hardcoded_local_v1_paths")
                            .next()
                            .unwrap_or("")
                    } else {
                        src.as_str()
                    };
                    for (i, line) in body.lines().enumerate() {
                        let t = line.trim();
                        if t.starts_with("//") {
                            continue;
                        }
                        if t.contains("/v1/memory/")
                            || t.contains("/v1/owner/")
                            || t.contains("/v1/personal/")
                            || t.contains("/v1/browser/")
                            || t.contains("/v1/orch/")
                        {
                            hits.push(format!("{}:{}: {}", p.display(), i + 1, t));
                        }
                    }
                }
            }
        }
        let mut hits = Vec::new();
        scan(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut hits);
        assert!(
            hits.is_empty(),
            "Hardcoded local /v1/ API paths found:\n{}",
            hits.join("\n")
        );
    }

    #[test]
    fn parses_real_grok_models_output() {
        let sample = "You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n";
        let (auth, models) = parse_grok_models_output(sample);
        assert!(!auth);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0], ("grok-4.6".into(), "Grok 4.6".into()));
        assert_eq!(models[1], ("grok-4.5".into(), "Grok 4.5".into()));
    }
}
