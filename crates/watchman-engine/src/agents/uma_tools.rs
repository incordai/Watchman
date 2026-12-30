//! Full Watchman Operator action catalog, extended UMA tool executor (Outreach, Inbrowse,
//! Coding Bridge, Notes, Worktrees, Folders, Computer Use, Watchman Operator), topic-indexed
//! 3-store UMA learning, proactive topic context injection, explainer auto-save, accent
//! normalization, and option disambiguation.
//!
//! Topic: uma operator and tools

#![deny(unsafe_code)]

use serde_json::{Value, json};

// Import exact engine helpers for extended Uma operator tools, project memory access, and learning.
use crate::{
    // Import Prospect Intelligence Graph (`prospect_graph.redb`) separated Investor/User query & campaign helpers.
    AppToolContext, BiCampaignQueueOptions, BiQueryFilter, BiSegment, OUTREACH_AUDIENCE_OPTIONS,
    OutreachProjectTargeting, apply_surgical_section_edit, bi_graph_stats, client_with_timeout,
    create_git_worktree, current_unix_ms, dispatch_app_tool_action, draft_outreach_lead,
    engine_api, enrich_outreach_lead, fetch_chat_request_block, fetch_dna_snapshot_full,
    // Import live company email accounts, separated templates, and platform formatting policy APIs.
    fetch_live_agent_peers, fetch_live_terminal_agents, fetch_outreach_dna_full,
    fetch_outreach_templates_live, fetch_platform_rules_live, fetch_station_ram_states,
    fetch_uma_email_accounts_live, get_json, inbrowse_capabilities, inbrowse_dork,
    inbrowse_extract, inbrowse_health, inbrowse_snapshot, list_git_worktrees,
    list_outreach_playbooks,
    load_note_revisions, load_notes, load_outreach_project_targeting, post_json,
    process_outreach_reply, put_dna_entry_typed, query_ai_kb_full, queue_bi_campaign_to_inagent,
    read_owner_token, record_note_revision, record_outreach_outcome, refine_ai_dna_rule,
    resolve_project_subfolder, run_bi_delta_refresh, run_outreach_followups,
    run_outreach_prospect_query, save_note_full, search_bi_investors, search_bi_opportunities,
    search_bi_organizations, send_agent_peer_message, suppress_outreach_lead,
    sync_bi_to_inmem_graph, topic_id_for, update_outreach_dna_config, upsert_outreach_playbook,
};
use crate::memory_engine::{derive_owner_input_topic, query_ai_dna_guidance_block};

/// Complete Watchman Operator action catalog — all 27 legacy `watchmanOperatorBridge.ts`
/// actions plus every new Watchman-RUST surface (`board.*`, `roadmap.*`, `proxy.*`,
/// `auditor.*`, `insi.*`, `jobs.*`, `notices.*`, `secrets.*`, `dna.*`, `profile.*`,
/// `outreach.*`, `tabs.*`, `minibar.toggle`, `voice.toggle_hands_free`, `live.open`).
///
/// Topic: uma operator and tools
pub const OPERATOR_ACTIONS: &[&str] = &[
    "app.state",
    "app.navigate",
    "models.list",
    "chat.switch_model",
    "chat.list_accounts",
    "sessions.list",
    "sessions.read",
    "sessions.send",
    "sessions.draft",
    "sessions.start",
    "sessions.open",
    "worktrees.list",
    "worktrees.create",
    "folders.list",
    "folders.move",
    "notes.list",
    "notes.read",
    "notes.write",
    "notes.open",
    "notes.create_explainer",
    "notes.surgical_edit",
    "notes.revisions",
    "notes.restore_revision",
    "errors.list",
    "errors.clear",
    "graph.open",
    "whiteboard.open",
    "board.open",
    "board.list",
    "board.post",
    "board.clear_completed",
    "roadmap.list",
    "roadmap.add",
    "roadmap.set_status",
    "roadmap.complete_milestone",
    "proxy.get",
    "proxy.set_level",
    "proxy.toggle",
    "auditor.status",
    "auditor.toggle",
    "auditor.findings",
    "insi.run",
    "jobs.status",
    "jobs.run",
    "notices.list",
    "notices.minimize",
    "notices.clear",
    "secrets.list_keys",
    "secrets.set",
    "dna.snapshot",
    "dna.save_field",
    "dna.set_relationship",
    "dna.track_interest",
    "profile.get",
    "profile.update",
    "outreach.status",
    "outreach.prospect",
    "outreach.enrich",
    "outreach.draft",
    "outreach.config",
    "outreach.suppress",
    "tabs.list",
    "tabs.open",
    "tabs.close",
    "tabs.group",
    "minibar.toggle",
    "voice.toggle_hands_free",
    "live.open",
];

/// Prompt instruction block injected into Uma Chat telling her she has unrestricted
/// Watchman Operator access across every page, panel, tool, and companion service,
/// including strictly separated Investor vs. User/Company Prospect Graph queries.
///
/// Topic: uma operator and tools
pub const UMA_OPERATOR_TOOLS_PROMPT: &str = "\
You have FULL Watchman Operator access across the entire Watchman desktop app (not limited to Chat). \
Emit a fenced ```watchman_tool JSON line whenever the owner asks you to inspect or operate Watchman:\n\
- Full app operator: {\"tool\":\"watchman_operator\",\"args\":{\"action\":\"<action>\",\"params\":{...}}}\n\
  Supported actions: app.state, app.navigate, models.list, chat.switch_model, chat.list_accounts, \
sessions.list/read/send/draft/start/open, worktrees.list/create, folders.list/move, \
notes.list/read/write/open/create_explainer/surgical_edit/revisions/restore_revision, \
errors.list/clear, graph.open, whiteboard.open, board.open/list/post/clear_completed, \
roadmap.list/add/set_status/complete_milestone, proxy.get/set_level/toggle, \
auditor.status/toggle/findings, insi.run, jobs.status/run, notices.list/minimize/clear, \
secrets.list_keys/set (key-only; never expose values), dna.snapshot/save_field/set_relationship/track_interest, \
profile.get/update, outreach.status/prospect/enrich/draft/config/suppress, \
tabs.list/open/close/group, minibar.toggle, voice.toggle_hands_free, live.open, \
plus terminal.*, browser.*, project.create/open, orchestration.propose/delegate.\n\
- Direct tools: project_list, project_memory_context, project_facts, project_roadmap, \
bi_stats, bi_search_investors (INVESTORS/VCs ONLY — never mix with users), \
bi_search_users (USER/CUSTOMER COMPANIES ONLY — never mix with investors), \
bi_search_opportunities, bi_refresh, bi_sync_graph, bi_queue_campaign (push separated Investor OR User batch into Inagent), \
social_growth_status, social_growth_refresh, social_growth_config, social_growth_draft, \
outreach_status, outreach_prospect, outreach_enrich, outreach_draft, outreach_config, outreach_suppress, \
outreach_playbooks, outreach_templates, outreach_reply_process, outreach_run_followups, outreach_record_outcome, \
email_accounts, platform_rules, \
inbrowse_health, inbrowse_capabilities, inbrowse_snapshot, inbrowse_extract, inbrowse_dork, \
coding_ram_state, coding_live_sessions, coding_peers, coding_message, \
notes_list, notes_read, notes_write, notes_create_explainer, notes_surgical_edit, notes_revisions, notes_restore_revision, \
worktrees_list, worktrees_create, folders_list, folders_move, computer_use.";

/// Returns true when `action` is a recognized Watchman Operator action.
///
/// Topic: uma operator and tools
pub fn is_operator_action(action: &str) -> bool {
    OPERATOR_ACTIONS.contains(&action)
}

/// Returns true when `tool_name` is an extended Uma Chat tool handled by [`execute_uma_extra_tool`].
///
/// Topic: uma operator and tools
pub fn is_uma_extra_tool(tool_name: &str) -> bool {
    matches!(
        tool_name,
        // Register project-memory, social-growth, and outreach direct tools.
        "watchman_operator"
            | "project_list"
            | "project_memory_context"
            | "project_facts"
            | "project_roadmap"
            // Register separated Investor vs. User Prospect Intelligence Graph tools for Uma.
            | "bi_stats"
            | "bi_search_investors"
            | "bi_search_users"
            | "bi_search_opportunities"
            | "bi_refresh"
            | "bi_sync_graph"
            // Direct campaign queue, playbook, reply-on-reply, follow-up, and outcome tools.
            | "bi_queue_campaign"
            | "social_growth_status"
            | "social_growth_refresh"
            | "social_growth_config"
            | "social_growth_draft"
            | "outreach_status"
            | "outreach_prospect"
            | "outreach_enrich"
            | "outreach_draft"
            | "outreach_config"
            | "outreach_suppress"
            | "outreach_playbooks"
            // Direct company email access, separated email templates, and platform formatting rules tools.
            | "outreach_templates"
            | "outreach_reply_process"
            | "outreach_run_followups"
            | "outreach_record_outcome"
            | "email_accounts"
            | "platform_rules"
            | "inbrowse_health"
            | "inbrowse_capabilities"
            | "inbrowse_snapshot"
            | "inbrowse_extract"
            | "inbrowse_dork"
            | "coding_ram_state"
            | "coding_live_sessions"
            | "coding_peers"
            | "coding_message"
            | "notes_list"
            | "notes_read"
            | "notes_write"
            | "notes_create_explainer"
            | "notes_surgical_edit"
            | "notes_revisions"
            | "notes_restore_revision"
            | "worktrees_list"
            | "worktrees_create"
            | "folders_list"
            | "folders_move"
            | "computer_use"
    )
}

/// Helper reading the first non-empty string field matching any key in `keys`.
///
/// Topic: uma operator and tools
fn arg_str(args: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = args.get(*k).and_then(Value::as_str) {
            let t = s.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
    }
    String::new()
}

/// Executes one extended Uma Chat tool (`watchman_operator`, `outreach_*`, `inbrowse_*`,
/// `coding_*`, `notes_*`, `worktrees_*`, `folders_*`, `computer_use`) and returns a
/// compact Markdown section string suitable for `<watchman_tool_results>`.
///
/// Topic: uma operator and tools
pub fn execute_uma_extra_tool(tool: &str, query: &str, args: &Value) -> Result<String, String> {
    match tool {
        "watchman_operator" => {
            let action = arg_str(args, &["action", "op", "command"]);
            if action.is_empty() {
                return Err("watchman_operator requires `action`".into());
            }
            let params = args
                .get("params")
                .or_else(|| args.get("input"))
                .cloned()
                .unwrap_or_else(|| args.clone());
            let cwd = arg_str(args, &["cwd", "project", "path"]);
            let ctx = AppToolContext {
                session_id: "uma-chat".into(),
                cwd,
            };
            let val = dispatch_app_tool_action(&ctx, &action, params)?;
            Ok(format!("### watchman_operator ({action})\n```json\n{val}\n```"))
        }
        // Direct project-memory tools giving Uma the same live project knowledge as the Proxy.
        "project_list" => {
            let agent = client_with_timeout(4_000);
            let tok = read_owner_token();
            let v = get_json(&agent, &engine_api::registry::projects(), tok.as_deref())?;
            Ok(format!("### project_list\n```json\n{v}\n```"))
        }
        "project_memory_context" => {
            let cwd = arg_str(args, &["cwd", "project", "path"]);
            if cwd.is_empty() {
                return Err("project_memory_context requires `cwd` (project folder path)".into());
            }
            let q = {
                let s = arg_str(args, &["query", "q", "topic"]);
                if s.is_empty() {
                    query.to_string()
                } else {
                    s
                }
            };
            let ctx = fetch_chat_request_block(&cwd, &q).unwrap_or_default();
            let agent = client_with_timeout(4_000);
            let tok = read_owner_token();
            let pkt = get_json(
                &agent,
                &engine_api::memory::session_packet(None, &cwd, 900),
                tok.as_deref(),
            )
            .ok()
            .and_then(|v| {
                v.get("packet")
                    .or_else(|| v.get("text"))
                    .and_then(Value::as_str)
                    .map(String::from)
            })
            .unwrap_or_default();
            let combined = [ctx.trim(), pkt.trim()]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n\n");
            Ok(format!(
                "### project_memory_context ({cwd})\n{}",
                if combined.is_empty() {
                    "No stored memory entries yet for this project.".to_string()
                } else {
                    combined.chars().take(3_200).collect()
                }
            ))
        }
        "project_facts" => {
            let cwd = arg_str(args, &["cwd", "project", "path"]);
            if cwd.is_empty() {
                return Err("project_facts requires `cwd` (project folder path)".into());
            }
            let agent = client_with_timeout(4_000);
            let tok = read_owner_token();
            let v = get_json(
                &agent,
                &engine_api::memory::project_facts(&cwd),
                tok.as_deref(),
            )?;
            Ok(format!("### project_facts ({cwd})\n```json\n{v}\n```"))
        }
        "project_roadmap" => {
            let cwd = arg_str(args, &["cwd", "project", "path"]);
            if cwd.is_empty() {
                return Err("project_roadmap requires `cwd` (project folder path)".into());
            }
            let agent = client_with_timeout(4_000);
            let tok = read_owner_token();
            let v = post_json(
                &agent,
                &engine_api::memory::project_roadmap(),
                json!({ "cwd": cwd }),
                tok.as_deref(),
            )?;
            Ok(format!("### project_roadmap ({cwd})\n```json\n{v}\n```"))
        }
        // Prospect Intelligence Graph (`prospect_graph.redb`) tools with strict Investor vs. User separation.
        "bi_stats" => {
            let st = bi_graph_stats(None)?;
            Ok(format!(
                "### bi_stats (prospect_graph.redb — Investors & Users strictly separated)\n```json\n{}\n```",
                serde_json::to_string_pretty(&st).unwrap_or_default()
            ))
        }
        "bi_search_investors" => {
            // Query ONLY `bi_investors` (VCs/funds) — never mixed with customer companies.
            let q = {
                let s = arg_str(args, &["query", "q", "sector", "stage", "geo"]);
                if s.is_empty() { query.to_string() } else { s }
            };
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(15) as usize;
            let min_score = args.get("min_score").and_then(Value::as_u64).unwrap_or(0) as u32;
            let hits = search_bi_investors(
                None,
                &BiQueryFilter {
                    query: q.clone(),
                    segment: Some(BiSegment::Funding),
                    hiring_only: false,
                    ai_only: false,
                    min_score,
                    limit,
                },
            )?;
            let body = json!({
                "pool": "investors",
                "count": hits.len(),
                "investors": hits,
            });
            Ok(format!(
                "### bi_search_investors (POOL: INVESTORS ONLY | q={q})\n```json\n{}\n```",
                serde_json::to_string_pretty(&body).unwrap_or_default()
            ))
        }
        "bi_search_users" => {
            // Query ONLY `bi_organizations` (users/customer companies) — never mixed with investors.
            let q = {
                let s = arg_str(args, &["query", "q", "industry", "tag", "geo"]);
                if s.is_empty() { query.to_string() } else { s }
            };
            let seg = if arg_str(args, &["segment"]).eq_ignore_ascii_case("partnerships") {
                Some(BiSegment::Partnerships)
            } else {
                Some(BiSegment::Sales)
            };
            let hiring_only = args.get("hiring_only").and_then(Value::as_bool).unwrap_or(false);
            let ai_only = args.get("ai_only").and_then(Value::as_bool).unwrap_or(false);
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(15) as usize;
            let min_score = args.get("min_score").and_then(Value::as_u64).unwrap_or(0) as u32;
            let hits = search_bi_organizations(
                None,
                &BiQueryFilter {
                    query: q.clone(),
                    segment: seg,
                    hiring_only,
                    ai_only,
                    min_score,
                    limit,
                },
            )?;
            let body = json!({
                "pool": "users_customers",
                "count": hits.len(),
                "organizations": hits,
            });
            Ok(format!(
                "### bi_search_users (POOL: USERS / CUSTOMER COMPANIES ONLY | q={q})\n```json\n{}\n```",
                serde_json::to_string_pretty(&body).unwrap_or_default()
            ))
        }
        "bi_search_opportunities" => {
            // Search live hiring/funding/AI-adoption signals across `bi_opportunities`.
            let q = {
                let s = arg_str(args, &["query", "q", "event_type"]);
                if s.is_empty() { query.to_string() } else { s }
            };
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(15) as usize;
            let min_score = args.get("min_score").and_then(Value::as_u64).unwrap_or(0) as u32;
            let hits = search_bi_opportunities(
                None,
                &BiQueryFilter {
                    query: q.clone(),
                    segment: None,
                    hiring_only: false,
                    ai_only: false,
                    min_score,
                    limit,
                },
            )?;
            Ok(format!(
                "### bi_search_opportunities (q={q})\n```json\n{}\n```",
                serde_json::to_string_pretty(&hits).unwrap_or_default()
            ))
        }
        "bi_refresh" => {
            // Trigger an incremental delta refresh from YC, Dealroom, HN, and ATS boards.
            let rep = run_bi_delta_refresh(None)?;
            Ok(format!(
                "### bi_refresh (incremental delta)\n```json\n{}\n```",
                serde_json::to_string_pretty(&rep).unwrap_or_default()
            ))
        }
        "bi_sync_graph" => {
            // Sync top Investors and Users/Companies separately into Inmem Knowledge Graph.
            let scope = {
                let s = arg_str(args, &["scope"]);
                if s.is_empty() { "personal".to_string() } else { s }
            };
            let max_inv = args.get("investors").and_then(Value::as_u64).unwrap_or(50) as usize;
            let max_users = args.get("users").and_then(Value::as_u64).unwrap_or(50) as usize;
            let max_opps = args.get("opps").and_then(Value::as_u64).unwrap_or(40) as usize;
            let rep = sync_bi_to_inmem_graph(None, &scope, max_inv, max_users, max_opps)?;
            Ok(format!(
                "### bi_sync_graph (Inmem Knowledge Graph sync — pools kept separate)\n```json\n{}\n```",
                serde_json::to_string_pretty(&rep).unwrap_or_default()
            ))
        }
        "bi_queue_campaign" => {
            // Push a strictly pool-separated batch (`investors` OR `users_customers`) from
            // `prospect_graph.redb` directly into `inagent`'s campaign pipeline.
            let pool = arg_str(args, &["pool"]);
            if pool.is_empty() {
                return Err("bi_queue_campaign requires `pool` (`investors` or `users_customers`)".into());
            }
            let opts = BiCampaignQueueOptions {
                pool,
                project_name: arg_str(args, &["project", "project_name", "campaign_project"]),
                project_cwd: {
                    let s = arg_str(args, &["cwd", "project_cwd"]);
                    (!s.is_empty()).then_some(s)
                },
                playbook_id: {
                    let s = arg_str(args, &["playbook_id"]);
                    (!s.is_empty()).then_some(s)
                },
                query: arg_str(args, &["query", "q"]),
                limit: args.get("limit").and_then(Value::as_u64).unwrap_or(10) as usize,
                min_score: args.get("min_score").and_then(Value::as_u64).unwrap_or(0) as u32,
                hiring_only: args.get("hiring_only").and_then(Value::as_bool).unwrap_or(false),
                ai_only: args.get("ai_only").and_then(Value::as_bool).unwrap_or(false),
                auto_enrich: args.get("auto_enrich").and_then(Value::as_bool).unwrap_or(false),
                auto_draft: args.get("auto_draft").and_then(Value::as_bool).unwrap_or(false),
            };
            let v = queue_bi_campaign_to_inagent(None, &opts)?;
            Ok(format!(
                "### bi_queue_campaign ({})\n```json\n{}\n```",
                opts.pool,
                serde_json::to_string_pretty(&v).unwrap_or_default()
            ))
        }
        "outreach_playbooks" => {
            // List or upsert strictly pool-separated per-project Investor/User playbooks in Inagent.
            let v = if args.get("project_name").is_some() && args.get("pool").is_some() {
                upsert_outreach_playbook(args.clone())?
            } else {
                list_outreach_playbooks()?
            };
            Ok(format!(
                "### outreach_playbooks\n```json\n{}\n```",
                serde_json::to_string_pretty(&v).unwrap_or_default()
            ))
        }
        "outreach_reply_process" => {
            // Route an inbound reply from any channel through the 5-layer Reply-on-Reply state machine.
            let v = process_outreach_reply(args.clone())?;
            Ok(format!(
                "### outreach_reply_process\n```json\n{}\n```",
                serde_json::to_string_pretty(&v).unwrap_or_default()
            ))
        }
        "outreach_run_followups" => {
            // Run bounded value-add follow-up drafts (strictly skipping replied/snoozed/suppressed leads).
            let pool = arg_str(args, &["pool"]);
            let max_drafts = args.get("max_drafts").and_then(Value::as_u64).unwrap_or(5) as usize;
            let v = run_outreach_followups((!pool.is_empty()).then_some(pool.as_str()), max_drafts)?;
            Ok(format!(
                "### outreach_run_followups\n```json\n{}\n```",
                serde_json::to_string_pretty(&v).unwrap_or_default()
            ))
        }
        "outreach_record_outcome" => {
            // Record conversion outcome (`positive_reply`, `meeting_booked`, `won`, `declined`) into closed-loop telemetry.
            let id = arg_str(args, &["prospect_id", "id"]);
            let outcome = arg_str(args, &["outcome"]);
            if id.is_empty() || outcome.is_empty() {
                return Err("outreach_record_outcome requires `prospect_id` and `outcome`".into());
            }
            let note = arg_str(args, &["note"]);
            let v = record_outreach_outcome(&id, &outcome, (!note.is_empty()).then_some(note.as_str()))?;
            Ok(format!(
                "### outreach_record_outcome ({id} -> {outcome})\n```json\n{}\n```",
                serde_json::to_string_pretty(&v).unwrap_or_default()
            ))
        }
        // Map exact `OutreachConfigRecord`, project targeting, and `OutreachProspectRecord` fields for Uma.
        "outreach_status" => {
            let snap = fetch_outreach_dna_full()?;
            let targeting = load_outreach_project_targeting();
            let summary = json!({
                "booking_link": snap.config.booking_link,
                "owner_timezone": snap.config.owner_timezone,
                "daily_cap_email": snap.config.daily_cap_email,
                "max_touches": snap.config.max_touches,
                "target_projects": targeting.target_projects,
                "target_audiences": targeting.target_audiences,
                "pitch_brief": targeting.pitch_brief,
                "stats": snap.stats,
                "prospect_count": snap.prospects.len(),
                "top_prospects": snap.prospects.iter().take(10).map(|p| json!({
                    "id": p.id, "name": p.name, "company": p.company, "status": p.status, "fit_score": p.fit_score
                })).collect::<Vec<_>>(),
            });
            Ok(format!("### outreach_status\n```json\n{summary}\n```"))
        }
        "outreach_prospect" => {
            let q = {
                let s = arg_str(args, &["query", "q", "topic"]);
                if s.is_empty() { query.to_string() } else { s }
            };
            let v = run_outreach_prospect_query(&q)?;
            Ok(format!("### outreach_prospect ({q})\n```json\n{v}\n```"))
        }
        "outreach_enrich" => {
            let id = arg_str(args, &["prospect_id", "id"]);
            if id.is_empty() {
                return Err("outreach_enrich requires `prospect_id`".into());
            }
            let site = arg_str(args, &["website_url", "url"]);
            let v = enrich_outreach_lead(&id, (!site.is_empty()).then_some(site.as_str()))?;
            Ok(format!("### outreach_enrich ({id})\n```json\n{v}\n```"))
        }
        "outreach_draft" => {
            let id = arg_str(args, &["prospect_id", "id"]);
            if id.is_empty() {
                return Err("outreach_draft requires `prospect_id`".into());
            }
            let v = draft_outreach_lead(&id)?;
            Ok(format!("### outreach_draft ({id})\n```json\n{v}\n```"))
        }
        // Apply updated outreach campaign config using the 7-argument engine helper.
        "outreach_config" => {
            let snap = fetch_outreach_dna_full()?;
            let booking = args
                .get("booking_link")
                .and_then(Value::as_str)
                .unwrap_or(&snap.config.booking_link);
            let tz = args
                .get("owner_timezone")
                .and_then(Value::as_str)
                .unwrap_or(&snap.config.owner_timezone);
            let cooldown = args
                .get("min_cooldown_hours")
                .and_then(Value::as_u64)
                .map(|v| v as u32)
                .unwrap_or(snap.config.min_cooldown_hours);
            let max_t = args
                .get("max_touches")
                .and_then(Value::as_u64)
                .map(|v| v as u32)
                .unwrap_or(snap.config.max_touches);
            let att_kind = args.get("attach_kind").and_then(Value::as_str).unwrap_or("");
            let att_label = args.get("attach_label").and_then(Value::as_str).unwrap_or("");
            let att_url = args.get("attach_url").and_then(Value::as_str).unwrap_or("");
            update_outreach_dna_config(booking, tz, cooldown, max_t, att_kind, att_label, att_url)?;
            Ok(format!(
                "### outreach_config\nUpdated outreach config: tz={tz}, cooldown={cooldown}h, max_touches={max_t}"
            ))
        }
        // Live Social Growth Copilot direct tools (niche trends, auto-researched drafts, config).
        "social_growth_status" => {
            let snap = crate::fetch_personal_social_growth()?;
            Ok(format!(
                "### social_growth_status\n```json\n{}\n```",
                serde_json::to_string_pretty(&snap).unwrap_or_default()
            ))
        }
        "social_growth_refresh" => {
            let snap = crate::refresh_personal_social_growth()?;
            Ok(format!(
                "### social_growth_refresh\nRefreshed niche trends ({} topics) and {} ready draft(s).\n```json\n{}\n```",
                snap.topics.len(),
                snap.drafts.len(),
                serde_json::to_string_pretty(&snap).unwrap_or_default()
            ))
        }
        "social_growth_config" => {
            let cur = crate::fetch_personal_social_growth().unwrap_or_default();
            let list_arg = |k: &str, fallback: Vec<String>| -> Vec<String> {
                args.get(k)
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                            .collect()
                    })
                    .unwrap_or(fallback)
            };
            let patch = crate::SocialGrowthConfigPatch {
                niche_topics: list_arg("niche_topics", cur.niche_topics),
                monitored_accounts: list_arg("monitored_accounts", cur.monitored_accounts),
                semantic_criteria: list_arg("semantic_criteria", cur.semantic_criteria),
                reddit_username: {
                    let s = arg_str(args, &["reddit_username"]);
                    if s.is_empty() { cur.reddit_username } else { s }
                },
                youtube_channel: {
                    let s = arg_str(args, &["youtube_channel"]);
                    if s.is_empty() { cur.youtube_channel } else { s }
                },
                linkedin_handle: {
                    let s = arg_str(args, &["linkedin_handle"]);
                    if s.is_empty() { cur.linkedin_handle } else { s }
                },
            };
            crate::save_personal_social_growth_niche_config(&patch)?;
            Ok(format!(
                "### social_growth_config\nSaved niche_topics={:?}, monitored_accounts={:?}",
                patch.niche_topics, patch.monitored_accounts
            ))
        }
        "social_growth_draft" => {
            let platform = {
                let p = arg_str(args, &["platform"]);
                if p.is_empty() { "x".to_string() } else { p }
            };
            let prompt = {
                let s = arg_str(args, &["owner_prompt", "topic", "prompt"]);
                if s.is_empty() { query.to_string() } else { s }
            };
            let draft_text = arg_str(args, &["draft_text", "text"]);
            let target = arg_str(args, &["target", "target_community"]);
            let is_reply = args.get("is_reply").and_then(Value::as_bool).unwrap_or(false);
            let txt = crate::queue_personal_social_draft_card(
                &platform,
                &prompt,
                (!draft_text.is_empty()).then_some(draft_text.as_str()),
                is_reply,
                (!target.is_empty()).then_some(target.as_str()),
            )?;
            Ok(format!("### social_growth_draft ({platform})\n{txt}"))
        }
        "outreach_suppress" => {
            let target = arg_str(args, &["value", "target", "email", "domain"]);
            if target.is_empty() {
                return Err("outreach_suppress requires `target` or `value`".into());
            }
            let v = suppress_outreach_lead(&target)?;
            Ok(format!("### outreach_suppress ({target})\n```json\n{v}\n```"))
        }
        // Inspect live configured company email accounts and per-pool sender settings.
        "email_accounts" => {
            let snap = fetch_uma_email_accounts_live()?;
            Ok(format!(
                "### email_accounts\n```json\n{}\n```",
                serde_json::to_string_pretty(&snap).unwrap_or_default()
            ))
        }
        // Inspect strictly separated Investor vs. User email templates.
        "outreach_templates" => {
            let pool = arg_str(args, &["pool"]);
            let tpls =
                fetch_outreach_templates_live((!pool.is_empty()).then_some(pool.as_str()))?;
            Ok(format!(
                "### outreach_templates\n```json\n{}\n```",
                serde_json::to_string_pretty(&tpls).unwrap_or_default()
            ))
        }
        // Inspect native platform formatting, Markdown, length, and hashtag policies.
        "platform_rules" => {
            let rules = fetch_platform_rules_live()?;
            let filter = arg_str(args, &["platform"]);
            let filtered: Vec<_> = if filter.is_empty() {
                rules
            } else {
                rules
                    .into_iter()
                    .filter(|r| r.platform.eq_ignore_ascii_case(&filter))
                    .collect()
            };
            Ok(format!(
                "### platform_rules\n```json\n{}\n```",
                serde_json::to_string_pretty(&filtered).unwrap_or_default()
            ))
        }
        "inbrowse_health" => Ok(format!("### inbrowse_health\nonline={}", inbrowse_health())),
        "inbrowse_capabilities" => {
            let v = inbrowse_capabilities()?;
            Ok(format!("### inbrowse_capabilities\n```json\n{v}\n```"))
        }
        // Return compact Inbrowse snapshot title, URL, and text excerpt.
        "inbrowse_snapshot" => {
            let url = arg_str(args, &["url", "target"]);
            if url.is_empty() {
                return Err("inbrowse_snapshot requires `url`".into());
            }
            let snap = inbrowse_snapshot(&url)?;
            Ok(format!(
                "### inbrowse_snapshot ({})\nTitle: {}\n\n{}",
                snap.url,
                snap.title,
                snap.text.chars().take(1_600).collect::<String>()
            ))
        }
        "inbrowse_extract" => {
            let kind = {
                let k = arg_str(args, &["kind", "mode"]);
                if k.is_empty() { "article".to_string() } else { k }
            };
            let target = arg_str(args, &["url", "target", "query"]);
            if target.is_empty() {
                return Err("inbrowse_extract requires `url` or `target`".into());
            }
            let v = inbrowse_extract(&kind, &target)?;
            Ok(format!("### inbrowse_extract ({kind})\n```json\n{v}\n```"))
        }
        "inbrowse_dork" => {
            let q = {
                let s = arg_str(args, &["query", "q"]);
                if s.is_empty() { query.to_string() } else { s }
            };
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(8) as usize;
            let v = inbrowse_dork(&q, limit.clamp(1, 20))?;
            Ok(format!("### inbrowse_dork ({q})\n```json\n{v}\n```"))
        }
        // Bridge live station RAM, terminal agents, and inter-agent peer messaging.
        "coding_ram_state" => {
            let states = fetch_station_ram_states(None, None);
            Ok(format!(
                "### coding_ram_state\n```json\n{}\n```",
                serde_json::to_string_pretty(&states).unwrap_or_else(|_| "[]".into())
            ))
        }
        "coding_live_sessions" => {
            let sessions = fetch_live_terminal_agents();
            Ok(format!(
                "### coding_live_sessions\n```json\n{}\n```",
                serde_json::to_string_pretty(&sessions).unwrap_or_else(|_| "[]".into())
            ))
        }
        "coding_peers" => {
            let cwd = arg_str(args, &["cwd", "project"]);
            let peers = fetch_live_agent_peers(&cwd);
            Ok(format!(
                "### coding_peers\n```json\n{}\n```",
                serde_json::to_string_pretty(&peers).unwrap_or_else(|_| "[]".into())
            ))
        }
        "coding_message" => {
            let to = arg_str(args, &["to", "peer", "session"]);
            let body = arg_str(args, &["text", "message", "body"]);
            let cwd = arg_str(args, &["cwd", "project"]);
            if to.is_empty() || body.is_empty() {
                return Err("coding_message requires `to` and `text`".into());
            }
            let msg = send_agent_peer_message(&to, &body, &cwd, "Uma")?;
            Ok(format!("### coding_message\n{msg}"))
        }
        "notes_list" => {
            let notes = load_notes();
            let list: Vec<Value> = notes
                .iter()
                .take(40)
                .map(|n| json!({ "id": n.id, "title": n.title, "project": n.project, "tags": n.tags, "updated_at_ms": n.updated_at_ms }))
                .collect();
            Ok(format!("### notes_list\n```json\n{}\n```", Value::Array(list)))
        }
        "notes_read" => {
            let needle = arg_str(args, &["id", "title", "query"]);
            let notes = load_notes();
            let found = notes.iter().find(|n| {
                n.id == needle || n.title.eq_ignore_ascii_case(&needle)
            });
            match found {
                Some(n) => Ok(format!("### notes_read ({})\n{}\n\n{}", n.id, n.title, n.body)),
                None => Err(format!("Note `{needle}` not found.")),
            }
        }
        "notes_write" | "notes_create_explainer" => {
            let id = arg_str(args, &["id"]);
            let title = {
                let t = arg_str(args, &["title"]);
                if t.is_empty() { "Untitled Note".into() } else { t }
            };
            let body = arg_str(args, &["body", "content", "markdown"]);
            let place = {
                let p = arg_str(args, &["place", "group"]);
                if p.is_empty() { "personal".into() } else { p }
            };
            let (_, tid) = derive_owner_input_topic(&format!("{title} {body}"), Some(&title));
            let mut tags = vec![format!("topic:{tid}")];
            if tool == "notes_create_explainer" {
                tags.push("explainer".into());
            }
            let saved = save_note_full(
                (!id.is_empty()).then_some(id.as_str()),
                &title,
                &body,
                false,
                &place,
                &tags,
                false,
            )?;
            let _ = record_note_revision(&saved.id, &saved.title, &saved.body, "Uma edit");
            Ok(format!(
                "### {tool}\nSaved note `{}` (id: `{}`, topic_id: `{tid}`).",
                saved.title, saved.id
            ))
        }
        "notes_surgical_edit" => {
            let id = arg_str(args, &["id", "note_id"]);
            let sec_id = arg_str(args, &["section_id"]);
            let replacement = arg_str(args, &["replacement", "body", "content"]);
            let notes = load_notes();
            let Some(existing) = notes.into_iter().find(|n| n.id == id) else {
                return Err(format!("Note `{id}` not found."));
            };
            // Unpack the surgical edit tuple `(updated_body, guard_report)` and preserve `NoteRecord.project`.
            let (updated_body, _report) =
                apply_surgical_section_edit(&existing.body, &sec_id, &replacement)?;
            let saved = save_note_full(
                Some(&existing.id),
                &existing.title,
                &updated_body,
                existing.pinned,
                &existing.project,
                &existing.tags,
                existing.archived,
            )?;
            let _ = record_note_revision(&saved.id, &saved.title, &saved.body, "Surgical edit");
            Ok(format!("### notes_surgical_edit\nUpdated section `{sec_id}` in `{}`.", saved.title))
        }
        "notes_revisions" => {
            let id = arg_str(args, &["id", "note_id"]);
            let revs = load_note_revisions(&id);
            Ok(format!(
                "### notes_revisions ({id})\n```json\n{}\n```",
                serde_json::to_string_pretty(&revs).unwrap_or_else(|_| "[]".into())
            ))
        }
        "notes_restore_revision" => {
            let id = arg_str(args, &["id", "note_id"]);
            let rev_id = arg_str(args, &["revision_id", "rev_id"]);
            let revs = load_note_revisions(&id);
            let Some(rev) = revs.into_iter().find(|r| r.id == rev_id) else {
                return Err(format!("Revision `{rev_id}` not found for note `{id}`."));
            };
            let saved = save_note_full(Some(&id), &rev.title, &rev.body, false, "personal", &[], false)?;
            let _ = record_note_revision(&saved.id, &saved.title, &saved.body, "Restored revision");
            Ok(format!("### notes_restore_revision\nRestored `{}` to revision `{rev_id}`.", saved.title))
        }
        "worktrees_list" => {
            let cwd = arg_str(args, &["cwd", "project", "path"]);
            let wts = list_git_worktrees(&cwd);
            Ok(format!(
                "### worktrees_list\n```json\n{}\n```",
                serde_json::to_string_pretty(&wts).unwrap_or_else(|_| "[]".into())
            ))
        }
        "worktrees_create" => {
            let cwd = arg_str(args, &["cwd", "project", "path"]);
            let branch = arg_str(args, &["branch", "name"]);
            let base = arg_str(args, &["base"]);
            if cwd.is_empty() || branch.is_empty() {
                return Err("worktrees_create requires `cwd` and `branch`".into());
            }
            // Pass exact 4-arg signature to `create_git_worktree`.
            let created = create_git_worktree(&cwd, &branch, &base, false)?;
            Ok(format!("### worktrees_create\nCreated worktree `{}` on branch `{}`.", created.path, created.branch))
        }
        "folders_list" => {
            let cwd = arg_str(args, &["cwd", "path"]);
            let base = if cwd.is_empty() { "." } else { cwd.as_str() };
            let mut dirs = Vec::new();
            if let Ok(rd) = std::fs::read_dir(base) {
                for ent in rd.flatten().take(80) {
                    if ent.path().is_dir()
                        && let Some(name) = ent.file_name().to_str()
                    {
                        dirs.push(name.to_string());
                    }
                }
            }
            dirs.sort();
            Ok(format!("### folders_list ({base})\n{}", dirs.join(", ")))
        }
        "folders_move" => {
            let start = arg_str(args, &["cwd", "start", "from"]);
            let folder = arg_str(args, &["folder", "target", "to"]);
            let resolved = resolve_project_subfolder(&start, &folder)?;
            Ok(format!("### folders_move\nResolved folder: `{resolved}`"))
        }
        "computer_use" => {
            let prompt = {
                let p = arg_str(args, &["prompt", "command", "task"]);
                if p.is_empty() { query.to_string() } else { p }
            };
            let safety = crate::evaluate_computer_use_safety(&prompt);
            if safety.hard_denied {
                return Err(format!("Computer Use denied by safety gate: {}", safety.reason));
            }
            if safety.needs_confirm {
                return Err(format!(
                    "Computer Use action requires explicit owner confirmation: {}",
                    safety.reason
                ));
            }
            // Execute safe Computer Use steps with a unique run ID and summarize step outputs.
            let run_id = format!("uma-cu-{}", current_unix_ms());
            let steps =
                crate::agents::computer_use::execute_computer_use_prompt_with_run(&run_id, &prompt);
            // Format each Computer Use step using its `output` field.
            let summary: Vec<String> = steps
                .into_iter()
                .map(|s| format!("- {}: {}", s.tool, s.output))
                .collect();
            Ok(format!("### computer_use\n{}", summary.join("\n")))
        }
        other => Err(format!("Unknown Uma extra tool `{other}`")),
    }
}

/// Deterministically saves a structured Explainer reply into Watchman Notes ONLY when
/// the owner explicitly asks to save it as a note/explainer, stamped with a canonical
/// `topic:<t-24hex>` tag so Notes, DNA, and Knowledge Graph stay linked without spamming Notes.
///
/// Topic: uma operator and tools
pub fn maybe_autosave_explainer_note(user_prompt: &str, reply_md: &str) -> Option<String> {
    let pl = user_prompt.to_ascii_lowercase();
    let asks_note = pl.contains("save to notes")
        || pl.contains("save as a note")
        || pl.contains("create an explainer note")
        || pl.contains("save this note");
    if !asks_note || reply_md.len() < 200 {
        return None;
    }
    let heading_count = reply_md
        .lines()
        .filter(|l| l.trim_start().starts_with("## ") || l.trim_start().starts_with("# "))
        .count();
    if heading_count < 2 {
        return None;
    }
    let title = reply_md
        .lines()
        .find_map(|l| l.trim().strip_prefix("# ").map(str::trim))
        .filter(|t| !t.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            user_prompt
                .split_whitespace()
                .take(8)
                .collect::<Vec<_>>()
                .join(" ")
        });
    let (_, tid) = derive_owner_input_topic(&title, Some(&title));
    let tags = vec!["explainer".to_string(), format!("topic:{tid}")];
    let saved = save_note_full(None, &title, reply_md, false, "personal", &tags, false).ok()?;
    let _ = record_note_revision(&saved.id, &saved.title, &saved.body, "Auto-saved explainer");
    Some(saved.id)
}

/// Persists one topic-indexed Uma learning entry across all 3 stores:
/// 1) `POST /v1/memory/dna/ai/refine` (behavioral AI DNA rule),
/// 2) `POST /v1/memory/dna/ai/kb/ingest` (searchable AI KB card), and
/// 3) `PUT /v1/memory/dna/entry/dna_identity/uma.learning.<topic_id>` (owner DNA mirror).
///
/// Every record is stamped with the canonical `t-<24hex>` `topic_id`.
///
/// Topic: uma operator and tools
pub fn record_uma_topic_learning(
    kind: &str,
    topic_label: &str,
    lesson: &str,
    do_rule: Option<&str>,
) -> Result<String, String> {
    let tid = topic_id_for(topic_label);
    // Pass 5-argument `refine_ai_dna_rule` signature with explicit do-rule slice.
    let do_rules = vec![do_rule.unwrap_or(lesson).to_string()];
    let _ = refine_ai_dna_rule(
        None,
        kind,
        &format!("[{tid}] {topic_label}: {lesson}"),
        &do_rules,
        &[],
    );
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let _ = post_json(
        &client,
        &engine_api::dna::ai_kb_ingest(),
        json!({
            "items": [{
                "id": format!("uma-learn-{tid}-{}", current_unix_ms()),
                "category": kind,
                "title": format!("{topic_label} ({tid})"),
                "content": format!("{lesson}\nRule: {}", do_rule.unwrap_or(lesson)),
                "tags": [tid, topic_label, kind, "uma_learning"],
            }]
        }),
        tok.as_deref(),
    );
    if let Some(map) = json!({
        "group": "uma_learning",
        "value": format!("[{topic_label} · {tid}] {lesson}"),
        "confidence": 0.92,
        "locked_by_owner": false,
        "sources": [{ "kind": "uma_learning", "ref": format!("topic:{tid}"), "at": current_unix_ms().to_string() }],
    })
    .as_object()
    .cloned()
    {
        let _ = put_dna_entry_typed("dna_identity", &format!("uma.learning.{tid}"), map, false);
    }
    Ok(tid)
}

/// Builds a proactive pre-turn `<uma_topic_context>` block by deriving the canonical
/// `t-<24hex>` topic ID for `user_text` and pulling matching AI KB hits, AI DNA rules,
/// and owner DNA entries linked to that topic.
///
/// Topic: uma operator and tools
pub fn build_proactive_uma_topic_context(user_text: &str, topic_hint: Option<&str>) -> Option<String> {
    let (label, tid) = derive_owner_input_topic(user_text, topic_hint);
    let mut lines: Vec<String> = Vec::new();
    if let Some(guidance) = query_ai_dna_guidance_block(&format!("{label} {user_text}"), 4) {
        lines.push(guidance);
    }
    // Read `AiKbHitRecord.snippet` for compact pre-turn topic context.
    if let Ok(hits) = query_ai_kb_full(&format!("{tid} {label} {user_text}")) {
        for h in hits.into_iter().take(3) {
            let txt: String = h.snippet.chars().take(220).collect();
            if !txt.trim().is_empty() {
                lines.push(format!("- [KB · {}] {}", h.title, txt));
            }
        }
    }
    if let Ok(snap) = fetch_dna_snapshot_full() {
        for ev in snap
            .dna_events_episodic
            .iter()
            .filter(|e| e.topic_id.as_deref() == Some(tid.as_str()))
            .take(3)
        {
            lines.push(format!("- [Prior owner signal · {}] {}", ev.platform, ev.distilled_signal));
        }
    }
    if lines.is_empty() {
        return None;
    }
    Some(format!(
        "<uma_topic_context topic=\"{label}\" topic_id=\"{tid}\">\n{}\n</uma_topic_context>",
        lines.join("\n")
    ))
}

/// Normalizes common speech/ASR accent homophones and Watchman brand spellings before
/// routing Uma Chat prompts (`accentNormalizer.ts` 1:1).
///
/// Topic: uma operator and tools
pub fn normalize_spoken_uma_prompt(raw: &str) -> String {
    let replacements: &[(&str, &str)] = &[
        ("wachman", "Watchman"),
        ("watch men", "Watchman"),
        ("in mem", "Inmem"),
        ("in agent", "Inagent"),
        ("in browse", "Inbrowse"),
        ("proxi", "Proxy"),
        ("rodmap", "roadmap"),
        ("audiotr", "auditor"),
        ("auditore", "auditor"),
        ("out reach", "outreach"),
    ];
    let mut out = raw.to_string();
    for (from, to) in replacements {
        let lc = out.to_ascii_lowercase();
        if lc.contains(from) {
            let mut rebuilt = String::with_capacity(out.len());
            let mut idx = 0;
            while let Some(pos) = out[idx..].to_ascii_lowercase().find(from) {
                rebuilt.push_str(&out[idx..idx + pos]);
                rebuilt.push_str(to);
                idx += pos + from.len();
            }
            rebuilt.push_str(&out[idx..]);
            out = rebuilt;
        }
    }
    out
}

/// Resolves terse owner replies like `"option A"`, `"go with 2"`, or `"pick the second one"`
/// against labeled options in the immediately preceding assistant reply (`optionDisambiguation.ts`).
///
/// Topic: uma operator and tools
pub fn resolve_option_disambiguation(user_reply: &str, prev_assistant: &str) -> Option<String> {
    let lc = user_reply.trim().to_ascii_lowercase();
    if lc.len() > 48 {
        return None;
    }
    let idx: usize = if lc == "a" || lc == "option a" || lc == "1" || lc == "option 1" || lc.contains("first one") {
        0
    } else if lc == "b" || lc == "option b" || lc == "2" || lc == "option 2" || lc.contains("second one") {
        1
    } else if lc == "c" || lc == "option c" || lc == "3" || lc == "option 3" || lc.contains("third one") {
        2
    } else {
        return None;
    };

    let options: Vec<String> = prev_assistant
        .lines()
        .filter_map(|line| {
            let t = line.trim();
            let stripped = t
                .strip_prefix("1.")
                .or_else(|| t.strip_prefix("2."))
                .or_else(|| t.strip_prefix("3."))
                .or_else(|| t.strip_prefix("A)"))
                .or_else(|| t.strip_prefix("B)"))
                .or_else(|| t.strip_prefix("C)"))
                .or_else(|| t.strip_prefix("**Option A"))
                .or_else(|| t.strip_prefix("**Option B"))
                .or_else(|| t.strip_prefix("**Option C"))
                .or_else(|| t.strip_prefix("- Option A"))
                .or_else(|| t.strip_prefix("- Option B"))
                .or_else(|| t.strip_prefix("- Option C"))?;
            let clean = stripped.trim().trim_start_matches([':', '-', '*', ' ']).trim();
            (!clean.is_empty()).then(|| clean.to_string())
        })
        .collect();
    options.get(idx).cloned()
}

/// Maps an outreach audience key (e.g. `"investors_vc"`) to its human-readable label.
/// Topic: outreach targeting
pub fn outreach_audience_label(key: &str) -> &'static str {
    OUTREACH_AUDIENCE_OPTIONS
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, label)| *label)
        .unwrap_or("Prospects")
}

/// Returns a concise bullet summary of a project's live facts and roadmap stored in `inmem`.
/// Topic: uma project memory
fn fetch_compact_project_memory_digest(cwd: &str, query: &str) -> Option<String> {
    let agent = client_with_timeout(2_500);
    let tok = read_owner_token();
    let mut lines: Vec<String> = Vec::new();
    if let Ok(v) = get_json(
        &agent,
        &engine_api::memory::project_facts(cwd),
        tok.as_deref(),
    ) && let Some(facts) = v.get("facts").and_then(Value::as_array)
    {
        for f in facts.iter().take(5) {
            let line = f
                .get("line")
                .or_else(|| f.get("value"))
                .or_else(|| f.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if !line.is_empty() {
                let kind = f.get("kind").and_then(Value::as_str).unwrap_or("fact");
                lines.push(format!("  - [{kind}] {}", line.chars().take(160).collect::<String>()));
            }
        }
    }
    if let Ok(v) = post_json(
        &agent,
        &engine_api::memory::project_roadmap(),
        json!({ "cwd": cwd }),
        tok.as_deref(),
    ) && let Some(items) = v
        .get("milestones")
        .or_else(|| v.get("items"))
        .and_then(Value::as_array)
    {
        for m in items.iter().take(4) {
            let title = m
                .get("title")
                .or_else(|| m.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let status = m.get("status").and_then(Value::as_str).unwrap_or("open");
            if !title.is_empty() {
                lines.push(format!("  - [roadmap:{status}] {}", title.chars().take(140).collect::<String>()));
            }
        }
    }
    if let Some(ctx) = fetch_chat_request_block(cwd, query) {
        let excerpt: String = ctx.trim().chars().take(520).collect();
        if !excerpt.is_empty() {
            lines.push(format!("  - [memory] {}", excerpt.replace('\n', " ")));
        }
    }
    if lines.is_empty() {
        None
    } else {
        Some(lines.join("\n"))
    }
}

/// Builds a concise pitch/goal summary pulled straight from `inmem` project memory for the
/// selected project(s) so Settings › DNA › Outreach can pre-fill Uma's pitch in one click.
/// Topic: outreach targeting
pub fn build_project_memory_pitch_brief(projects: &[(String, String)]) -> String {
    let mut parts: Vec<String> = Vec::new();
    for (name, path) in projects.iter().take(3) {
        if let Some(digest) = fetch_compact_project_memory_digest(
            path,
            "product overview architecture roadmap pitch users value proposition",
        ) {
            let first = digest
                .lines()
                .take(2)
                .map(|l| l.trim().trim_start_matches('-').trim())
                .collect::<Vec<_>>()
                .join("; ");
            parts.push(format!("{name}: {first}"));
        } else {
            parts.push(name.clone());
        }
    }
    parts.join(" | ").chars().take(500).collect()
}

/// Generates real LinkedIn dork queries (`site:linkedin.com/in/ ...`) and X search queries
/// (`(...) -is:retweet`) tailored to the owner's selected projects and target audiences so
/// `inagent`'s live background prospector scans LinkedIn and X for the exact right people.
/// Topic: outreach targeting
pub fn build_outreach_platform_queries(
    targeting: &OutreachProjectTargeting,
    projects: &[(String, String)],
) -> (Vec<String>, Vec<String>) {
    let proj_names: Vec<String> = if targeting.target_projects.is_empty() {
        projects.iter().take(3).map(|(n, _)| n.clone()).collect()
    } else {
        targeting
            .target_projects
            .iter()
            .map(|sel| {
                projects
                    .iter()
                    .find(|(n, p)| p.eq_ignore_ascii_case(sel) || n.eq_ignore_ascii_case(sel))
                    .map(|(n, _)| n.clone())
                    .unwrap_or_else(|| {
                        std::path::Path::new(sel)
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or(sel)
                            .to_string()
                    })
            })
            .collect()
    };
    let topic_hint = if !targeting.pitch_brief.trim().is_empty() {
        targeting
            .pitch_brief
            .split(|c: char| !c.is_alphanumeric() && c != ' ' && c != '-')
            .map(str::trim)
            .find(|s| s.len() >= 4)
            .unwrap_or("AI developer tools")
            .chars()
            .take(36)
            .collect::<String>()
    } else if let Some(first) = proj_names.first() {
        first.clone()
    } else {
        "AI developer tools".to_string()
    };

    let audiences: Vec<&str> = if targeting.target_audiences.is_empty() {
        vec!["developers", "investors_vc", "users"]
    } else {
        targeting.target_audiences.iter().map(String::as_str).collect()
    };

    let mut li: Vec<String> = Vec::new();
    let mut xq: Vec<String> = Vec::new();
    for aud in audiences {
        match aud {
            "investors_vc" => {
                li.push(format!(
                    "site:linkedin.com/in/ \"Venture Partner\" OR \"Seed Investor\" \"{topic_hint}\""
                ));
                xq.push(format!(
                    "(\"investing in\" OR \"seed stage\" OR \"developer tools vc\") \"{topic_hint}\" -is:retweet"
                ));
            }
            "developers" => {
                li.push(format!(
                    "site:linkedin.com/in/ \"Staff Engineer\" OR \"CTO\" \"{topic_hint}\""
                ));
                xq.push(format!(
                    "(\"{topic_hint}\" OR \"coding agent\" OR \"rust\") developer -is:retweet"
                ));
            }
            "users" => {
                li.push(format!(
                    "site:linkedin.com/in/ \"Founder\" OR \"Engineering Manager\" \"{topic_hint}\""
                ));
                xq.push(format!(
                    "(\"looking for\" OR \"recommend\") \"{topic_hint}\" -is:retweet"
                ));
            }
            "design_partners" => {
                li.push(format!(
                    "site:linkedin.com/in/ \"VP Engineering\" OR \"Head of AI\" \"{topic_hint}\""
                ));
            }
            "community" => {
                xq.push(format!(
                    "(\"{topic_hint}\" OR \"devrel\" OR \"open source\") builder -is:retweet"
                ));
            }
            _ => {}
        }
    }
    (li, xq)
}

/// Builds a compact Mermaid `flowchart LR` source graph visualizing the live outreach network:
/// `Projects -> Sources (LinkedIn / X / GitHub / Reddit / HN) -> Top Discovered Leads`
/// for direct pure-Rust GPU rendering inside Settings › DNA › Agent › Outreach.
/// Topic: outreach targeting
pub fn build_outreach_leads_mermaid_graph(
    projects: &[String],
    prospects: &[crate::OutreachProspectRecord],
) -> String {
    let clean = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '/'))
            .take(26)
            .collect::<String>()
            .trim()
            .to_string()
    };
    let mut lines = vec!["flowchart LR".to_string()];
    let root_lbl = if projects.is_empty() {
        "Active Projects".to_string()
    } else {
        clean(&projects.iter().take(2).cloned().collect::<Vec<_>>().join(" + "))
    };
    lines.push(format!("  P[\"{root_lbl}\"]"));

    let mut by_src: std::collections::BTreeMap<String, Vec<&crate::OutreachProspectRecord>> =
        std::collections::BTreeMap::new();
    for p in prospects.iter().take(12) {
        let src = if p.source.trim().is_empty() {
            if p.linkedin_url.is_some() {
                "LinkedIn".to_string()
            } else if p.x_handle.is_some() {
                "X".to_string()
            } else if p.github_url.is_some() {
                "GitHub".to_string()
            } else {
                "Web".to_string()
            }
        } else if p.source.to_ascii_lowercase().contains("linkedin") {
            "LinkedIn".to_string()
        } else if p.source.to_ascii_lowercase().contains('x')
            || p.source.to_ascii_lowercase().contains("twitter")
        {
            "X".to_string()
        } else if p.source.to_ascii_lowercase().contains("github") {
            "GitHub".to_string()
        } else {
            clean(&p.source)
        };
        by_src.entry(src).or_default().push(p);
    }

    for (si, (src, leads)) in by_src.into_iter().enumerate() {
        let sid = format!("S{si}");
        lines.push(format!("  {sid}[\"{src} ({})\"]", leads.len()));
        lines.push(format!("  P --> {sid}"));
        for (li, lead) in leads.into_iter().take(4).enumerate() {
            let lid = format!("L{si}_{li}");
            let nm = clean(&lead.name);
            let label = if nm.is_empty() { "Lead".to_string() } else { nm };
            lines.push(format!("  {lid}[\"{label} ({})\"]", lead.fit_score));
            lines.push(format!("  {sid} --> {lid}"));
        }
    }
    lines.join("\n")
}

/// Synthesizes a targeted Inagent lead-discovery search query from selected projects, audience
/// roles (Users, Developers, Investors/VCs, Design Partners), and optional pitch brief.
/// Topic: outreach targeting
pub fn synthesize_outreach_prospect_query(
    targeting: &OutreachProjectTargeting,
    projects: &[(String, String)],
) -> String {
    let proj_names: Vec<String> = if targeting.target_projects.is_empty() {
        projects.iter().take(3).map(|(n, _)| n.clone()).collect()
    } else {
        targeting
            .target_projects
            .iter()
            .map(|sel| {
                projects
                    .iter()
                    .find(|(n, p)| p.eq_ignore_ascii_case(sel) || n.eq_ignore_ascii_case(sel))
                    .map(|(n, _)| n.clone())
                    .unwrap_or_else(|| sel.clone())
            })
            .collect()
    };
    let aud_labels: Vec<&str> = if targeting.target_audiences.is_empty() {
        vec!["Developers / Builders", "Investors / VCs", "Users / Early Adopters"]
    } else {
        targeting
            .target_audiences
            .iter()
            .map(|a| outreach_audience_label(a))
            .collect()
    };
    let mut query = format!("{} interested in", aud_labels.join(", "));
    if !proj_names.is_empty() {
        query.push(' ');
        query.push_str(&proj_names.join(", "));
    } else {
        query.push_str(" AI developer tools");
    }
    let pitch = targeting.pitch_brief.trim();
    if !pitch.is_empty() {
        query.push_str(" — ");
        query.push_str(&pitch.chars().take(160).collect::<String>());
    }
    query
}

/// Builds the live `OWNER PROJECTS & OUTREACH TARGETING` prompt block injected into Uma Chat
/// so Uma always knows every project the owner is building, which projects she is promoting in
/// outreach (for Users, Developers, Investors/VCs, Design Partners), and live project memory
/// from `inmem` whenever a project or outreach topic is discussed.
/// Topic: uma project memory
pub fn build_uma_projects_and_outreach_context(
    projects: &[(String, String)],
    prompt: &str,
) -> Option<String> {
    let targeting = load_outreach_project_targeting();
    build_uma_projects_and_outreach_context_with(projects, prompt, &targeting, true)
}

/// Deterministic core of [`build_uma_projects_and_outreach_context`] allowing unit tests to
/// exercise project matching and outreach target formatting without loopback HTTP calls.
/// Topic: uma project memory
pub fn build_uma_projects_and_outreach_context_with(
    projects: &[(String, String)],
    prompt: &str,
    targeting: &OutreachProjectTargeting,
    fetch_live_memory: bool,
) -> Option<String> {
    if projects.is_empty()
        && targeting.target_projects.is_empty()
        && targeting.target_audiences.is_empty()
        && targeting.pitch_brief.trim().is_empty()
    {
        return None;
    }

    let mut lines: Vec<String> = Vec::new();
    lines.push(
        "OWNER ACTIVE PROJECTS & OUTREACH LEAD CONTEXT (live workspace registry + project memory access):"
            .into(),
    );
    if !projects.is_empty() {
        let proj_list: Vec<String> = projects
            .iter()
            .take(12)
            .map(|(n, p)| format!("{n} (`{p}`)"))
            .collect();
        lines.push(format!("- Active projects: {}", proj_list.join(", ")));
    }

    let promoted: Vec<String> = if targeting.target_projects.is_empty() {
        projects.iter().take(6).map(|(n, _)| n.clone()).collect()
    } else {
        targeting
            .target_projects
            .iter()
            .map(|sel| {
                projects
                    .iter()
                    .find(|(n, p)| p.eq_ignore_ascii_case(sel) || n.eq_ignore_ascii_case(sel))
                    .map(|(n, _)| n.clone())
                    .unwrap_or_else(|| sel.clone())
            })
            .collect()
    };
    let audiences: Vec<&str> = targeting
        .target_audiences
        .iter()
        .map(|k| outreach_audience_label(k))
        .collect();
    if !promoted.is_empty() || !audiences.is_empty() || !targeting.pitch_brief.trim().is_empty() {
        lines.push(format!(
            "- Outreach Lead focus: promoting [{}] | looking for: [{}]{}",
            if promoted.is_empty() {
                "all active projects".to_string()
            } else {
                promoted.join(", ")
            },
            if audiences.is_empty() {
                "Users, Developers, Investors / VCs".to_string()
            } else {
                audiences.join(", ")
            },
            if targeting.pitch_brief.trim().is_empty() {
                String::new()
            } else {
                format!(" | Pitch/Goal: {}", targeting.pitch_brief.trim())
            }
        ));
    }
    lines.push(
        "- You have direct project-memory tools (`project_list`, `project_memory_context`, `project_facts`, `project_roadmap`) to inspect any of these projects' live memory, architecture, facts, or roadmap on demand."
            .into(),
    );

    if fetch_live_memory && !projects.is_empty() {
        let low = prompt.to_ascii_lowercase();
        let outreach_or_project_intent = [
            "project", "projects", "outreach", "prospect", "lead", "leads", "investor", "vc",
            "vcs", "developer", "developers", "users", "pitch", "promote", "roadmap", "status",
            "working on", "building",
        ]
        .iter()
        .any(|kw| low.contains(kw));

        let mut matched: Vec<&(String, String)> = projects
            .iter()
            .filter(|(name, path)| {
                let n = name.to_ascii_lowercase();
                let folder = std::path::Path::new(path)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                (!n.is_empty() && low.contains(&n)) || (!folder.is_empty() && low.contains(&folder))
            })
            .collect();

        if matched.is_empty() && outreach_or_project_intent {
            if !targeting.target_projects.is_empty() {
                matched = projects
                    .iter()
                    .filter(|(n, p)| {
                        targeting
                            .target_projects
                            .iter()
                            .any(|t| t.eq_ignore_ascii_case(p) || t.eq_ignore_ascii_case(n))
                    })
                    .collect();
            }
            if matched.is_empty() {
                matched = projects.iter().take(2).collect();
            }
        }

        for (name, path) in matched.into_iter().take(2) {
            if let Some(digest) = fetch_compact_project_memory_digest(path, prompt) {
                lines.push(format!("- Live memory for {name} (`{path}`):\n{digest}"));
            }
        }
    }

    Some(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies that the Watchman Operator catalog exposes all legacy and Watchman-RUST surfaces.
    ///
    /// Topic: tests
    #[test]
    fn operator_catalog_includes_legacy_and_rust_surfaces() {
        for required in [
            "app.state",
            "app.navigate",
            "models.list",
            "chat.switch_model",
            "sessions.list",
            "notes.create_explainer",
            "board.post",
            "roadmap.complete_milestone",
            "proxy.set_level",
            "auditor.findings",
            "insi.run",
            "secrets.list_keys",
            "dna.snapshot",
            "profile.update",
            "outreach.status",
            "tabs.list",
            "minibar.toggle",
            "voice.toggle_hands_free",
            "live.open",
        ] {
            assert!(
                is_operator_action(required),
                "missing required operator action: {required}"
            );
        }
        assert!(is_uma_extra_tool("watchman_operator"));
        assert!(is_uma_extra_tool("outreach_prospect"));
        assert!(is_uma_extra_tool("inbrowse_snapshot"));
        assert!(is_uma_extra_tool("coding_ram_state"));
        assert!(is_uma_extra_tool("notes_surgical_edit"));
    }

    /// Verifies spoken accent normalization and option A/B/C disambiguation.
    ///
    /// Topic: tests
    #[test]
    fn normalizes_accent_and_disambiguates_options() {
        assert_eq!(
            normalize_spoken_uma_prompt("check wachman proxi and rodmap"),
            "check Watchman Proxy and roadmap"
        );
        let prev = "Choose one:\nA) Run full release build\nB) Deploy inmem only\nC) Skip tests";
        assert_eq!(
            resolve_option_disambiguation("option B", prev).as_deref(),
            Some("Deploy inmem only")
        );
        assert_eq!(
            resolve_option_disambiguation("pick the first one", prev).as_deref(),
            Some("Run full release build")
        );
    }

    /// Verifies Uma's new direct project-memory tools (`project_list`, `project_memory_context`,
    /// `project_facts`, `project_roadmap`), active-projects + outreach-targeting prompt block,
    /// and smart prospect-query synthesis.
    ///
    /// Topic: tests
    #[test]
    fn builds_uma_projects_outreach_context_and_synthesizes_prospect_query() {
        for tool in [
            "project_list",
            "project_memory_context",
            "project_facts",
            "project_roadmap",
            // Verify company email access, separated templates, and platform rules tools.
            "email_accounts",
            "outreach_templates",
            "platform_rules",
        ] {
            assert!(is_uma_extra_tool(tool), "missing Uma tool: {tool}");
            assert!(
                UMA_OPERATOR_TOOLS_PROMPT.contains(tool),
                "tool missing from Uma prompt: {tool}"
            );
        }

        let projects = vec![
            ("Watchman-RUST".to_string(), "D:/Projects/Watchman-RUST".to_string()),
            ("niyam".to_string(), "D:/Projects/niyam".to_string()),
        ];
        // Populate targeting including research sources and verify Mermaid lead-network graph generation.
        let targeting = OutreachProjectTargeting {
            target_projects: vec!["D:/Projects/Watchman-RUST".into()],
            target_audiences: vec!["developers".into(), "investors_vc".into()],
            target_sources: vec!["linkedin".into(), "x".into(), "github".into()],
            pitch_brief: "Native Rust GPU AI engineering workspace with adaptive memory".into(),
            linkedin_queries: Vec::new(),
            x_queries: Vec::new(),
        };

        let ctx = build_uma_projects_and_outreach_context_with(
            &projects,
            "Find VCs for Watchman-RUST",
            &targeting,
            false,
        )
        .expect("context block");
        assert!(ctx.contains("Watchman-RUST"));
        assert!(ctx.contains("niyam"));
        assert!(ctx.contains("Developers / Builders"));
        assert!(ctx.contains("Investors / VCs"));
        assert!(ctx.contains("Native Rust GPU AI engineering workspace"));
        assert!(ctx.contains("project_memory_context"));

        let q = synthesize_outreach_prospect_query(&targeting, &projects);
        assert!(q.contains("Developers / Builders"));
        assert!(q.contains("Investors / VCs"));
        assert!(q.contains("Watchman-RUST"));

        // Verify live Lead Network Mermaid graph groups discovered leads by source platform.
        let sample_leads = vec![crate::OutreachProspectRecord {
            id: "lead-1".into(),
            name: "Ada Lovelace".into(),
            source: "linkedin_dork".into(),
            fit_score: 91,
            dna_synced: true,
            graph_node_id: Some("n-1".into()),
            ..Default::default()
        }];
        let mm = build_outreach_leads_mermaid_graph(&["Watchman-RUST".into()], &sample_leads);
        assert!(mm.contains("flowchart LR"));
        assert!(mm.contains("LinkedIn (1)"));
        assert!(mm.contains("Ada Lovelace (91)"));
    }
}
