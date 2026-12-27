//! Full Watchman Operator action catalog, extended UMA tool executor (Outreach, Inbrowse,
//! Coding Bridge, Notes, Worktrees, Folders, Computer Use, Watchman Operator), topic-indexed
//! 3-store UMA learning, proactive topic context injection, explainer auto-save, accent
//! normalization, and option disambiguation.
//!
//! Topic: uma operator and tools

#![deny(unsafe_code)]

use serde_json::{Value, json};

// Import exact engine helpers for extended Uma operator tools and topic-indexed learning.
use crate::{
    AppToolContext, apply_surgical_section_edit, client_with_timeout, create_git_worktree,
    current_unix_ms, dispatch_app_tool_action, draft_outreach_lead, engine_api,
    enrich_outreach_lead, fetch_dna_snapshot_full, fetch_live_agent_peers,
    fetch_live_terminal_agents, fetch_outreach_dna_full, fetch_station_ram_states,
    inbrowse_capabilities, inbrowse_dork, inbrowse_extract, inbrowse_health, inbrowse_snapshot,
    list_git_worktrees, load_note_revisions, load_notes, post_json, put_dna_entry_typed,
    query_ai_kb_full, read_owner_token, record_note_revision, refine_ai_dna_rule,
    resolve_project_subfolder, run_outreach_prospect_query, save_note_full,
    send_agent_peer_message, suppress_outreach_lead, topic_id_for, update_outreach_dna_config,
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
/// Watchman Operator access across every page, panel, tool, and companion service.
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
- Direct tools: outreach_status, outreach_prospect, outreach_enrich, outreach_draft, outreach_config, outreach_suppress, \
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
        "watchman_operator"
            | "outreach_status"
            | "outreach_prospect"
            | "outreach_enrich"
            | "outreach_draft"
            | "outreach_config"
            | "outreach_suppress"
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
        // Map exact `OutreachConfigRecord` and `OutreachProspectRecord` fields for Uma.
        "outreach_status" => {
            let snap = fetch_outreach_dna_full()?;
            let summary = json!({
                "booking_link": snap.config.booking_link,
                "owner_timezone": snap.config.owner_timezone,
                "daily_cap_email": snap.config.daily_cap_email,
                "max_touches": snap.config.max_touches,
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
        "outreach_suppress" => {
            let target = arg_str(args, &["value", "target", "email", "domain"]);
            if target.is_empty() {
                return Err("outreach_suppress requires `target` or `value`".into());
            }
            let v = suppress_outreach_lead(&target)?;
            Ok(format!("### outreach_suppress ({target})\n```json\n{v}\n```"))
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
}
