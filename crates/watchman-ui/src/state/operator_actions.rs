//! Full Watchman Operator desktop UI action dispatcher (`#![forbid(unsafe_code)]`).
//!
//! Covers ALL 27 legacy `watchmanOperatorBridge.ts` actions plus every Watchman-RUST
//! surface (`board.*`, `roadmap.*`, `proxy.*`, `auditor.*`, `insi.*`, `jobs.*`,
//! `notices.*`, `secrets.*` key-only, `dna.*`, `profile.*`, `outreach.*`, `tabs.*`,
//! `minibar.toggle`, `voice.toggle_hands_free`, `live.open`), callable by both Uma
//! (`watchman_operator`) and `watchman-cli app <action>`.
//!
//! Topic: uma operator and tools

#![forbid(unsafe_code)]

use std::sync::mpsc;

use serde_json::{Value, json};
use watchman_engine::{
    AppToolContext, UserProfileRecord, add_roadmap_milestone_live, apply_surgical_section_edit,
    create_git_worktree, draft_outreach_lead, enrich_outreach_lead, fetch_dna_snapshot_full,
    fetch_outreach_dna_full, fetch_project_roadmap_live, fetch_user_profile_typed,
    list_git_worktrees, load_note_revisions, load_notes, mark_roadmap_part_done_live,
    mark_roadmap_proxy_done_live, record_note_revision, resolve_project_subfolder,
    run_outreach_prospect_query, save_chat_dna_identity_field, save_note_full,
    save_user_profile_typed, suppress_outreach_lead, topic_id_for, update_outreach_dna_config,
    upsert_chat_dna_interest, upsert_chat_dna_relationship, vault_list_meta,
};

use super::{Page, WatchmanState};

/// Parses a target page name into a Watchman [`Page`] variant.
///
/// Topic: uma operator and tools
pub(crate) fn parse_operator_page(raw: &str) -> Option<Page> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "workspace" | "session" | "sessions" | "code" => Some(Page::Workspace),
        "chat" | "uma" | "assistant" => Some(Page::Chat),
        "inbox" | "notifications" | "notices" => Some(Page::Inbox),
        "memory" | "graph" | "topics" => Some(Page::Memory),
        "notes" | "docs" | "documents" => Some(Page::Notes),
        "automations" | "proxy" | "auditor" | "jobs" => Some(Page::Automations),
        "network" | "mesh" => Some(Page::Network),
        "design" | "whiteboard" | "studio" => Some(Page::Design),
        "agents" | "providers" | "models" => Some(Page::Agents),
        "company" | "companies" | "board" => Some(Page::Company),
        _ => None,
    }
}

/// Reads the first non-empty string field from `input` among `keys`.
///
/// Topic: uma operator and tools
fn in_str(input: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = input.get(*k).and_then(Value::as_str) {
            let t = s.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
    }
    String::new()
}

/// Dispatches a Watchman Operator action directly against the live [`WatchmanState`] or
/// engine HTTP APIs. Returns `Ok(true)` when the action was recognized and sent a reply
/// on `tx`, or `Ok(false)` when the action is unknown.
///
/// Topic: uma operator and tools
pub(crate) fn dispatch_operator_action_on_ui(
    h: &rune::AppHandle<WatchmanState>,
    ctx: &AppToolContext,
    action: &str,
    input: Value,
    tx: mpsc::Sender<Result<Value, String>>,
) -> bool {
    let act = action.trim().to_string();
    let cwd_hint = ctx.cwd.clone();

    // Engine-native / non-UI actions execute directly without blocking the UI thread.
    match act.as_str() {
        "secrets.list_keys" => {
            // Strictly key names and scopes ONLY — NEVER return secret values!
            let scope = {
                let s = in_str(&input, &["scope", "project"]);
                if s.is_empty() { "global".to_string() } else { s }
            };
            // Strictly key names and scopes ONLY — NEVER return secret values!
            let res = vault_list_meta(&scope).map(|rows| {
                json!({
                    "scope": scope,
                    "keys": rows.into_iter().map(|r| json!({
                        "key": r.key,
                        "scope": r.scope,
                        "present": r.present,
                        "updated_at_ms": r.updated_at_ms,
                    })).collect::<Vec<_>>()
                })
            });
            let _ = tx.send(res);
            return true;
        }
        "secrets.set" => {
            let key = in_str(&input, &["key", "name"]);
            let scope = {
                let s = in_str(&input, &["scope", "project"]);
                if s.is_empty() { "global".to_string() } else { s }
            };
            if key.is_empty() {
                let _ = tx.send(Err("secrets.set requires `key`.".into()));
                return true;
            }
            let value = in_str(&input, &["value"]);
            if value.is_empty() {
                let _ = tx.send(Ok(json!({
                    "queued": true,
                    "key": key,
                    "scope": scope,
                    "what": "Open Settings -> Secrets to enter the secret value securely."
                })));
                return true;
            }
            // Persist secret via `vault_set` without echoing the secret value back.
            let res = watchman_engine::vault_set(&scope, &key, &value)
                .map(|_| json!({ "saved": true, "key": key, "scope": scope }));
            let _ = tx.send(res);
            return true;
        }
        "dna.snapshot" => {
            let res = fetch_dna_snapshot_full().map(|snap| {
                json!({
                    "completion_pct": snap.completion_pct,
                    "identity_count": snap.dna_identity.len(),
                    "relationships_count": snap.dna_relationships.len(),
                    "holdings_count": snap.dna_interests_holdings.len(),
                    "episodic_count": snap.dna_events_episodic.len(),
                    "identity": snap.dna_identity.iter().take(25).map(|i| json!({
                        "field_id": i.field_id, "group": i.group, "value": i.value
                    })).collect::<Vec<_>>(),
                    "relationships": snap.dna_relationships.iter().take(20).map(|r| json!({
                        "display_name": r.display_name, "relation": r.relation, "tier": r.tier
                    })).collect::<Vec<_>>(),
                })
            });
            let _ = tx.send(res);
            return true;
        }
        "dna.save_field" => {
            let field_id = in_str(&input, &["field_id", "field", "key"]);
            let value = in_str(&input, &["value"]);
            if field_id.is_empty() || value.is_empty() {
                let _ = tx.send(Err("dna.save_field requires `field_id` and `value`.".into()));
                return true;
            }
            let group = field_id.split('.').next().unwrap_or("basic");
            // Call 3-argument `save_chat_dna_identity_field`.
            let res = save_chat_dna_identity_field(&field_id, group, &value)
                .map(|_| json!({ "saved": true, "field_id": field_id }));
            let _ = tx.send(res);
            return true;
        }
        "dna.set_relationship" => {
            let name = in_str(&input, &["display_name", "name"]);
            let rel = in_str(&input, &["relation"]);
            let media = in_str(&input, &["media_sharing"]);
            let notes = in_str(&input, &["notes"]);
            let res = upsert_chat_dna_relationship(
                &name,
                (!rel.is_empty()).then_some(rel.as_str()),
                Some("chat"),
                Some(&name),
                &[],
                (!media.is_empty()).then_some(media.as_str()),
                (!notes.is_empty()).then_some(notes.as_str()),
            )
            .map(|cid| json!({ "saved": true, "contact_id": cid }));
            let _ = tx.send(res);
            return true;
        }
        "dna.track_interest" => {
            let name = in_str(&input, &["name", "topic"]);
            let kind = in_str(&input, &["kind"]);
            let symbol = in_str(&input, &["symbol"]);
            let res = upsert_chat_dna_interest(
                None,
                &name,
                (!kind.is_empty()).then_some(kind.as_str()),
                (!symbol.is_empty()).then_some(symbol.as_str()),
                Some("watching"),
                true,
            )
            .map(|id| json!({ "tracked": true, "id": id }));
            let _ = tx.send(res);
            return true;
        }
        "profile.get" => {
            let res = fetch_user_profile_typed()
                .map(|r| serde_json::to_value(&r.profile).unwrap_or(Value::Null));
            let _ = tx.send(res);
            return true;
        }
        "profile.update" => {
            let mut prof: UserProfileRecord = fetch_user_profile_typed()
                .map(|r| r.profile)
                .unwrap_or_default();
            let mut changed = false;
            if let Some(v) = input.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                prof.name = v.to_string();
                changed = true;
            }
            if let Some(v) = input.get("place").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                prof.place = v.to_string();
                changed = true;
            }
            if let Some(v) = input.get("country").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                prof.country = v.to_string();
                changed = true;
            }
            if let Some(v) = input.get("job").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                prof.job = v.to_string();
                changed = true;
            }
            if let Some(v) = input.get("dob").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                prof.dob = v.to_string();
                changed = true;
            }
            if let Some(arr) = input.get("interests").and_then(Value::as_array) {
                for item in arr.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                    if !prof.interests.iter().any(|e| e.eq_ignore_ascii_case(item)) {
                        prof.interests.push(item.to_string());
                        changed = true;
                    }
                }
            }
            let res = if changed {
                save_user_profile_typed(&prof)
                    .map(|r| serde_json::to_value(&r.profile).unwrap_or(Value::Null))
            } else {
                Ok(serde_json::to_value(&prof).unwrap_or(Value::Null))
            };
            let _ = tx.send(res);
            return true;
        }
        // Return exact OutreachConfigRecord fields for UI operator dispatch.
        "outreach.status" => {
            let res = fetch_outreach_dna_full().map(|snap| {
                json!({
                    "booking_link": snap.config.booking_link,
                    "owner_timezone": snap.config.owner_timezone,
                    "daily_cap_email": snap.config.daily_cap_email,
                    "max_touches": snap.config.max_touches,
                    "stats": snap.stats,
                    "prospect_count": snap.prospects.len(),
                })
            });
            let _ = tx.send(res);
            return true;
        }
        "outreach.prospect" => {
            let q = in_str(&input, &["query", "q"]);
            let _ = tx.send(run_outreach_prospect_query(&q));
            return true;
        }
        "outreach.enrich" => {
            let id = in_str(&input, &["prospect_id", "id"]);
            let url = in_str(&input, &["website_url", "url"]);
            let _ = tx.send(enrich_outreach_lead(
                &id,
                (!url.is_empty()).then_some(url.as_str()),
            ));
            return true;
        }
        "outreach.draft" => {
            let id = in_str(&input, &["prospect_id", "id"]);
            let _ = tx.send(draft_outreach_lead(&id));
            return true;
        }
        // Update outreach config using the 7-argument engine API.
        "outreach.config" => {
            let res = fetch_outreach_dna_full().and_then(|snap| {
                let booking = input
                    .get("booking_link")
                    .and_then(Value::as_str)
                    .unwrap_or(&snap.config.booking_link);
                let tz = input
                    .get("owner_timezone")
                    .and_then(Value::as_str)
                    .unwrap_or(&snap.config.owner_timezone);
                let cooldown = input
                    .get("min_cooldown_hours")
                    .and_then(Value::as_u64)
                    .map(|v| v as u32)
                    .unwrap_or(snap.config.min_cooldown_hours);
                let max_t = input
                    .get("max_touches")
                    .and_then(Value::as_u64)
                    .map(|v| v as u32)
                    .unwrap_or(snap.config.max_touches);
                update_outreach_dna_config(booking, tz, cooldown, max_t, "", "", "")
                    .map(|_| json!({ "updated": true, "owner_timezone": tz, "max_touches": max_t }))
            });
            let _ = tx.send(res);
            return true;
        }
        "outreach.suppress" => {
            let target = in_str(&input, &["target", "value", "email"]);
            let _ = tx.send(suppress_outreach_lead(&target));
            return true;
        }
        "worktrees.list" => {
            let cwd = {
                let c = in_str(&input, &["cwd", "path"]);
                if c.is_empty() { cwd_hint } else { c }
            };
            let wts = list_git_worktrees(&cwd);
            let _ = tx.send(Ok(serde_json::to_value(&wts).unwrap_or(json!([]))));
            return true;
        }
        "worktrees.create" => {
            let cwd = {
                let c = in_str(&input, &["cwd", "path"]);
                if c.is_empty() { cwd_hint } else { c }
            };
            let branch = in_str(&input, &["branch", "name"]);
            let base = in_str(&input, &["base"]);
            // Use 4-argument `create_git_worktree` signature.
            let res = create_git_worktree(&cwd, &branch, &base, false)
                .map(|wt| json!({ "path": wt.path, "branch": wt.branch }));
            let _ = tx.send(res);
            return true;
        }
        "folders.list" => {
            let base = {
                let c = in_str(&input, &["cwd", "path"]);
                if c.is_empty() { cwd_hint } else { c }
            };
            let mut dirs = Vec::new();
            if let Ok(rd) = std::fs::read_dir(&base) {
                for ent in rd.flatten().take(100) {
                    if ent.path().is_dir()
                        && let Some(n) = ent.file_name().to_str()
                    {
                        dirs.push(n.to_string());
                    }
                }
            }
            dirs.sort();
            let _ = tx.send(Ok(json!({ "cwd": base, "folders": dirs })));
            return true;
        }
        "folders.move" => {
            let start = {
                let c = in_str(&input, &["cwd", "start", "from"]);
                if c.is_empty() { cwd_hint } else { c }
            };
            let folder = in_str(&input, &["folder", "target", "to"]);
            let res = resolve_project_subfolder(&start, &folder).map(|p| json!({ "path": p }));
            let _ = tx.send(res);
            return true;
        }
        // Map `NoteRecord.project` and unpack the surgical edit tuple.
        "notes.list" => {
            let notes = load_notes();
            let items: Vec<Value> = notes
                .into_iter()
                .take(60)
                .map(|n| json!({ "id": n.id, "title": n.title, "project": n.project, "tags": n.tags, "updated_at_ms": n.updated_at_ms }))
                .collect();
            let _ = tx.send(Ok(json!({ "notes": items })));
            return true;
        }
        "notes.read" => {
            let needle = in_str(&input, &["id", "title"]);
            let found = load_notes()
                .into_iter()
                .find(|n| n.id == needle || n.title.eq_ignore_ascii_case(&needle));
            let res = match found {
                Some(n) => Ok(json!({ "id": n.id, "title": n.title, "body": n.body, "project": n.project, "tags": n.tags })),
                None => Err(format!("Note `{needle}` not found.")),
            };
            let _ = tx.send(res);
            return true;
        }
        "notes.write" | "notes.create_explainer" => {
            let id = in_str(&input, &["id"]);
            let title = {
                let t = in_str(&input, &["title"]);
                if t.is_empty() { "Untitled Note".into() } else { t }
            };
            let body = in_str(&input, &["body", "content", "markdown"]);
            let place = {
                let p = in_str(&input, &["place", "group"]);
                if p.is_empty() { "personal".into() } else { p }
            };
            let tid = topic_id_for(&title);
            let mut tags = vec![format!("topic:{tid}")];
            if act == "notes.create_explainer" {
                tags.push("explainer".into());
            }
            let res = save_note_full(
                (!id.is_empty()).then_some(id.as_str()),
                &title,
                &body,
                false,
                &place,
                &tags,
                false,
            )
            .map(|saved| {
                let _ = record_note_revision(&saved.id, &saved.title, &saved.body, "Operator write");
                json!({ "id": saved.id, "title": saved.title, "topic_id": tid })
            });
            let _ = tx.send(res);
            return true;
        }
        "notes.surgical_edit" => {
            let id = in_str(&input, &["id", "note_id"]);
            let sec = in_str(&input, &["section_id"]);
            let rep = in_str(&input, &["replacement", "body", "content"]);
            let res = load_notes()
                .into_iter()
                .find(|n| n.id == id)
                .ok_or_else(|| format!("Note `{id}` not found."))
                .and_then(|ex| {
                    // Unpack surgical edit result tuple and keep existing note project.
                    let (body, _rep) = apply_surgical_section_edit(&ex.body, &sec, &rep)?;
                    let saved = save_note_full(
                        Some(&ex.id),
                        &ex.title,
                        &body,
                        ex.pinned,
                        &ex.project,
                        &ex.tags,
                        ex.archived,
                    )?;
                    let _ = record_note_revision(&saved.id, &saved.title, &saved.body, "Surgical edit");
                    Ok(json!({ "id": saved.id, "title": saved.title, "section_id": sec }))
                });
            let _ = tx.send(res);
            return true;
        }
        "notes.revisions" => {
            let id = in_str(&input, &["id", "note_id"]);
            let revs = load_note_revisions(&id);
            let _ = tx.send(Ok(serde_json::to_value(&revs).unwrap_or(json!([]))));
            return true;
        }
        "notes.restore_revision" => {
            let id = in_str(&input, &["id", "note_id"]);
            let rev_id = in_str(&input, &["revision_id", "rev_id"]);
            let res = load_note_revisions(&id)
                .into_iter()
                .find(|r| r.id == rev_id)
                .ok_or_else(|| format!("Revision `{rev_id}` not found."))
                .and_then(|rev| {
                    let saved = save_note_full(Some(&id), &rev.title, &rev.body, false, "personal", &[], false)?;
                    let _ = record_note_revision(&saved.id, &saved.title, &saved.body, "Restored");
                    Ok(json!({ "id": saved.id, "restored_revision": rev_id }))
                });
            let _ = tx.send(res);
            return true;
        }
        "roadmap.list" => {
            let cwd = {
                let c = in_str(&input, &["cwd", "project"]);
                if c.is_empty() { cwd_hint } else { c }
            };
            let res = fetch_project_roadmap_live(&cwd)
                .map(|r| serde_json::to_value(&r).unwrap_or(Value::Null));
            let _ = tx.send(res);
            return true;
        }
        "roadmap.add" => {
            let cwd = {
                let c = in_str(&input, &["cwd", "project"]);
                if c.is_empty() { cwd_hint } else { c }
            };
            let title = in_str(&input, &["title", "milestone"]);
            let parts: Vec<String> = input
                .get("parts")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default();
            // Pass 4-arg `add_roadmap_milestone_live` with optional notes field.
            let notes = in_str(&input, &["notes", "summary"]);
            let res = add_roadmap_milestone_live(&cwd, &title, &notes, &parts)
                .map(|r| serde_json::to_value(&r).unwrap_or(Value::Null));
            let _ = tx.send(res);
            return true;
        }
        "roadmap.set_status" | "roadmap.complete_milestone" => {
            let cwd = {
                let c = in_str(&input, &["cwd", "project"]);
                if c.is_empty() { cwd_hint } else { c }
            };
            let mid = in_str(&input, &["milestone_id", "id"]);
            let part_id = in_str(&input, &["part_id"]);
            // Call 3-arg `mark_roadmap_part_done_live`.
            let res = if !part_id.is_empty() {
                mark_roadmap_part_done_live(&cwd, &mid, &part_id)
            } else {
                mark_roadmap_proxy_done_live(&cwd, &mid)
            }
            .map(|r| serde_json::to_value(&r).unwrap_or(Value::Null));
            let _ = tx.send(res);
            return true;
        }
        _ => {}
    }

    // Live UI state actions run safely on Watchman's main UI thread via `AppHandle::update_if`.
    let known_ui = matches!(
        act.as_str(),
        "app.state"
            | "app.navigate"
            | "models.list"
            | "chat.switch_model"
            | "chat.list_accounts"
            | "sessions.list"
            | "sessions.read"
            | "sessions.send"
            | "sessions.draft"
            | "sessions.start"
            | "sessions.open"
            | "notes.open"
            | "errors.list"
            | "errors.clear"
            | "graph.open"
            | "whiteboard.open"
            | "board.open"
            | "board.list"
            | "board.post"
            | "board.clear_completed"
            | "proxy.get"
            | "proxy.set_level"
            | "proxy.toggle"
            | "auditor.status"
            | "auditor.toggle"
            | "auditor.findings"
            | "insi.run"
            | "jobs.status"
            | "jobs.run"
            | "notices.list"
            | "notices.minimize"
            | "notices.clear"
            | "tabs.list"
            | "tabs.open"
            | "tabs.close"
            | "tabs.group"
            | "minibar.toggle"
            | "voice.toggle_hands_free"
            | "live.open"
    );
    if !known_ui {
        return false;
    }

    h.update_if(move |s, _| {
        let res: Result<Value, String> = match act.as_str() {
            // Read exact live fields from `WatchmanState` (`engine.projects`, `notices`, `minimize_to_bar`, `voice`).
            "app.state" => Ok(json!({
                "page": s.page.title(),
                "active_project": s.engine.projects.get(s.active_project).map(|p| json!({ "name": p.name, "path": p.path })),
                "selected_agent": s.selected_agent,
                "selected_model": s.selected_model,
                "session_count": s.sessions.len(),
                "chat_threads": s.chat_threads.len(),
                "open_notices": s.notices.len(),
                "minibar_active": s.minimize_to_bar,
                "hands_free": s.voice.hands_free,
            })),
            "app.navigate" => {
                let target = in_str(&input, &["page", "target", "route"]);
                if let Some(p) = parse_operator_page(&target) {
                    s.navigate(p);
                    Ok(json!({ "navigated": true, "page": p.title() }))
                } else {
                    Err(format!("Unknown Watchman page `{target}`."))
                }
            }
            "models.list" => Ok(json!({
                "selected_agent": s.selected_agent,
                "selected_model": s.selected_model,
                "agents": s.engine.agents.iter().map(|a| json!({
                    "name": a.name, "installed": a.installed
                })).collect::<Vec<_>>(),
            })),
            "chat.switch_model" => {
                let agent = in_str(&input, &["agent", "provider"]);
                let model = in_str(&input, &["model"]);
                if !agent.is_empty() {
                    s.uma.chat_agent = agent.clone();
                }
                if !model.is_empty() {
                    s.uma.chat_model = model.clone();
                }
                Ok(json!({ "switched": true, "agent": s.uma.chat_agent, "model": s.uma.chat_model }))
            }
            // List selected provider accounts from `s.providers.snapshot.accounts.selections`.
            "chat.list_accounts" => Ok(json!({
                "selections": s.providers.snapshot.accounts.selections.iter().map(|(p, acc)| json!({
                    "provider": p,
                    "selected": acc,
                })).collect::<Vec<_>>()
            })),
            "sessions.list" => Ok(json!({
                "active_index": s.active_session,
                "sessions": s.sessions.iter().map(|sess| json!({
                    "id": sess.id,
                    "title": sess.title,
                    "project_path": sess.project_path,
                    "busy": sess.busy,
                    "turn_count": sess.turns.len(),
                })).collect::<Vec<_>>()
            })),
            "sessions.read" => {
                let id = in_str(&input, &["session_id", "id"]);
                let sess = if id.is_empty() {
                    s.sessions.get(s.active_session)
                } else {
                    s.sessions.iter().find(|x| x.id == id)
                };
                match sess {
                    Some(x) => Ok(json!({
                        "id": x.id,
                        "title": x.title,
                        "project_path": x.project_path,
                        "turns": x.turns.iter().rev().take(8).rev().map(|t| json!({
                            "user": t.user_prompt,
                            "assistant": t.assistant_markdown.chars().take(600).collect::<String>()
                        })).collect::<Vec<_>>()
                    })),
                    None => Err("Session not found.".into()),
                }
            }
            "sessions.send" => {
                let sid = in_str(&input, &["session_id", "id"]);
                let prompt = in_str(&input, &["prompt", "text", "message"]);
                if prompt.is_empty() {
                    Err("sessions.send requires `prompt`.".into())
                } else {
                    let target_sid = if sid.is_empty() {
                        s.sessions
                            .get(s.active_session)
                            .map(|x| x.id.clone())
                            .unwrap_or_default()
                    } else {
                        sid
                    };
                    if target_sid.is_empty() {
                        Err("No active session to send to.".into())
                    } else {
                        s.submit_automated_session_prompt(&target_sid, prompt);
                        Ok(json!({ "sent": true, "session_id": target_sid }))
                    }
                }
            }
            "sessions.draft" => {
                let text = in_str(&input, &["text", "prompt"]);
                s.session_input = rune::TextEdit::new(&text);
                Ok(json!({ "drafted": true, "chars": text.len() }))
            }
            "sessions.start" => {
                s.new_session();
                let id = s
                    .sessions
                    .get(s.active_session)
                    .map(|x| x.id.clone())
                    .unwrap_or_default();
                Ok(json!({ "started": true, "session_id": id }))
            }
            "sessions.open" => {
                let sid = in_str(&input, &["session_id", "id"]);
                if let Some(i) = s.sessions.iter().position(|x| x.id == sid) {
                    s.active_session = i;
                    s.navigate(Page::Workspace);
                    Ok(json!({ "opened": true, "session_id": sid }))
                } else {
                    Err(format!("Session `{sid}` not found."))
                }
            }
            "notes.open" => {
                let needle = in_str(&input, &["id", "title"]);
                s.open_notes_page();
                if !needle.is_empty()
                    && let Some(n) = s
                        .host
                        .notes
                        .iter()
                        .find(|n| n.id == needle || n.title.eq_ignore_ascii_case(&needle))
                        .cloned()
                {
                    s.load_note_into_editor(&n);
                }
                Ok(json!({ "opened": true, "page": "Notes" }))
            }
            // Read and clear `s.notices` (`Vec<NoticeItem>`).
            "errors.list" => Ok(json!({
                "notices": s.notices.iter().take(20).map(|n| json!({
                    "title": n.title, "detail": n.detail
                })).collect::<Vec<_>>()
            })),
            "errors.clear" => {
                s.notices.clear();
                Ok(json!({ "cleared": true }))
            }
            "graph.open" => {
                s.navigate(Page::Memory);
                s.select_memory_tab(super::MemoryTab::Graph);
                Ok(json!({ "opened": true, "tab": "Graph" }))
            }
            "whiteboard.open" => {
                s.navigate(Page::Design);
                Ok(json!({ "opened": true, "page": "Design" }))
            }
            "board.open" => {
                let proj = in_str(&input, &["project", "cwd"]);
                if proj.is_empty() {
                    s.open_project_board();
                } else {
                    s.open_project_board_for(&proj);
                }
                Ok(json!({ "opened": true }))
            }
            // Read live board feed using exact 1-arg `fetch_project_feed_live` and `FeedPost.by`.
            "board.list" => {
                s.refresh_project_board_live();
                let proj = s.project_board.last_loaded_project.clone();
                let posts = watchman_engine::fetch_project_feed_live(&proj).unwrap_or_default();
                Ok(json!({
                    "project": proj,
                    "post_count": posts.len(),
                    "posts": posts.iter().take(25).map(|p| json!({
                        "id": p.id, "by": p.by, "text": p.text
                    })).collect::<Vec<_>>()
                }))
            }
            "board.post" => {
                let body = in_str(&input, &["body", "text", "message"]);
                if body.is_empty() {
                    Err("board.post requires `body`.".into())
                } else {
                    s.project_board.input = rune::TextEdit::new(&body);
                    s.send_project_board_message();
                    Ok(json!({ "posted": true }))
                }
            }
            "board.clear_completed" => {
                let proj = s.project_board.last_loaded_project.clone();
                let ids: Vec<String> = input
                    .get("ids")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
                    .unwrap_or_default();
                let count = ids.len();
                s.clear_completed_board_entries(&proj, ids);
                Ok(json!({ "cleared": count }))
            }
            "proxy.get" => {
                let proj = in_str(&input, &["project", "cwd"]);
                let active_path = if proj.is_empty() {
                    s.engine.projects.get(s.active_project).map(|p| p.path.clone()).unwrap_or_default()
                } else {
                    proj
                };
                // Report exact `ProxyDraftState.mode` field.
                Ok(json!({
                    "project": active_path,
                    "enabled": s.is_proxy_on_for(&active_path),
                    "mode": s.auto.proxy_draft.mode,
                }))
            }
            "proxy.set_level" => {
                let lvl = input.get("level").and_then(Value::as_u64).unwrap_or(2).clamp(1, 3) as u8;
                s.set_proxy_draft_authority(lvl);
                s.save_proxy_draft_action();
                Ok(json!({ "level": lvl }))
            }
            "proxy.toggle" => {
                let proj = in_str(&input, &["project", "cwd"]);
                let active_path = if proj.is_empty() {
                    s.engine.projects.get(s.active_project).map(|p| p.path.clone()).unwrap_or_default()
                } else {
                    proj
                };
                let en = input
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(!s.is_proxy_on_for(&active_path));
                s.toggle_proxy_card_action(active_path.clone(), en);
                Ok(json!({ "project": active_path, "enabled": en }))
            }
            // Report exact `AuditorDraftState.project`, `AuditFindingFull`, and `BackgroundJobItem` fields.
            "auditor.status" => Ok(json!({
                "finding_count": s.auto.findings.len(),
                "project": s.auto.auditor_draft.project,
            })),
            "auditor.toggle" => {
                let folder = {
                    let f = in_str(&input, &["folder", "cwd", "project"]);
                    if f.is_empty() {
                        s.engine.projects.get(s.active_project).map(|p| p.path.clone()).unwrap_or_default()
                    } else {
                        f
                    }
                };
                let en = input.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                s.toggle_auditor_card_action(folder.clone(), en);
                Ok(json!({ "folder": folder, "enabled": en }))
            }
            "auditor.findings" => Ok(json!({
                "findings": s.auto.findings.iter().take(25).map(|f| json!({
                    "id": f.id, "file": f.file, "symbol": f.symbol, "category": f.category, "severity": f.severity
                })).collect::<Vec<_>>()
            })),
            "insi.run" => {
                s.run_insi_now_action();
                Ok(json!({ "triggered": true }))
            }
            "jobs.status" => Ok(json!({
                "jobs_count": s.auto.snapshot.jobs.len(),
                "jobs": s.auto.snapshot.jobs.iter().map(|j| json!({
                    "id": j.id, "name": j.name, "enabled": j.enabled, "schedule": j.schedule
                })).collect::<Vec<_>>()
            })),
            "jobs.run" => {
                s.run_jobs_now_action();
                Ok(json!({ "triggered": true }))
            }
            "notices.list" => Ok(json!({
                "count": s.notices.len(),
                "items": s.notices.iter().take(25).map(|n| json!({
                    "title": n.title, "detail": n.detail
                })).collect::<Vec<_>>()
            })),
            "notices.minimize" => {
                s.notices_ui.stack_expanded = !input
                    .get("minimized")
                    .and_then(Value::as_bool)
                    .unwrap_or(s.notices_ui.stack_expanded);
                Ok(json!({ "minimized": !s.notices_ui.stack_expanded }))
            }
            "notices.clear" => {
                s.notices.clear();
                Ok(json!({ "cleared": true }))
            }
            "tabs.list" => Ok(json!({
                "active_session": s.active_session,
                "tabs": s.sessions.iter().enumerate().map(|(i, x)| json!({
                    "index": i, "id": x.id, "title": x.title
                })).collect::<Vec<_>>()
            })),
            "tabs.open" => {
                s.new_session();
                Ok(json!({ "opened": true, "index": s.active_session }))
            }
            "tabs.close" => {
                let idx = input
                    .get("index")
                    .and_then(Value::as_u64)
                    .map(|v| v as usize)
                    .unwrap_or(s.active_session);
                if idx < s.sessions.len() && s.sessions.len() > 1 {
                    s.sessions.remove(idx);
                    if s.active_session >= s.sessions.len() {
                        s.active_session = s.sessions.len().saturating_sub(1);
                    }
                    Ok(json!({ "closed": true }))
                } else {
                    Ok(json!({ "closed": false, "reason": "Cannot close last session tab." }))
                }
            }
            // Report workspace tab count from `s.ws_tabs.tabs`.
            "tabs.group" => Ok(json!({
                "tabs": s.ws_tabs.tabs.len(),
            })),
            "minibar.toggle" => {
                s.minimize_to_bar = !s.minimize_to_bar;
                Ok(json!({ "minibar_active": s.minimize_to_bar }))
            }
            "voice.toggle_hands_free" => {
                s.voice.hands_free = !s.voice.hands_free;
                Ok(json!({ "hands_free": s.voice.hands_free }))
            }
            "live.open" => {
                s.live.open = true;
                Ok(json!({ "live_open": true }))
            }
            _ => Err(format!("Unhandled UI operator action `{act}`.")),
        };
        let _ = tx.send(res);
        true
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies that every legacy and Watchman-RUST page alias maps to the right Page variant.
    ///
    /// Topic: tests
    #[test]
    fn operator_page_parser_covers_all_watchman_surfaces() {
        assert_eq!(parse_operator_page("workspace"), Some(Page::Workspace));
        assert_eq!(parse_operator_page("uma"), Some(Page::Chat));
        assert_eq!(parse_operator_page("notifications"), Some(Page::Inbox));
        assert_eq!(parse_operator_page("graph"), Some(Page::Memory));
        assert_eq!(parse_operator_page("notes"), Some(Page::Notes));
        assert_eq!(parse_operator_page("proxy"), Some(Page::Automations));
        assert_eq!(parse_operator_page("mesh"), Some(Page::Network));
        assert_eq!(parse_operator_page("whiteboard"), Some(Page::Design));
        assert_eq!(parse_operator_page("models"), Some(Page::Agents));
        assert_eq!(parse_operator_page("board"), Some(Page::Company));
        assert_eq!(parse_operator_page("nonexistent-page"), None);
    }
}
