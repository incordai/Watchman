//! Complete typed HTTP write/mutation wrappers for `engine_api.rs` (`0 MCP`, zero mocks).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::{
    client_with_timeout, delete_json, engine_api, get_json, post_json, put_json, read_owner_token,
};

fn post_inmem(url: &str, body: Value, timeout_ms: u64) -> Result<Value, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    post_json(&client, url, body, tok.as_deref())
}

fn delete_inmem(url: &str, timeout_ms: u64) -> Result<Value, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    delete_json(&client, url, tok.as_deref())
}

// Rules, Audit, Guard, Insi, Roadmap, Heartbeat timeout
pub fn add_rule(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::rules::edit(), body, 5_000)
}
pub fn add_rule_text(title: &str, body: &str) -> Result<Value, String> {
    let t = title.trim();
    let b = body.trim();
    let text = match (t.is_empty(), b.is_empty()) {
        (false, false) => format!("{t}\n{b}"),
        (false, true) => t.to_string(),
        (true, false) => b.to_string(),
        (true, true) => return Err("Rule text cannot be empty.".into()),
    };
    add_rule(json!({ "text": text }))
}
pub fn dismiss_audit_finding(id: &str) -> Result<Value, String> {
    post_inmem(&engine_api::audit::dismiss_finding(id), json!({}), 5_000)
}
pub fn clear_solved_audit_findings(cwd: &str) -> Result<Value, String> {
    post_inmem(&engine_api::audit::clear_solved(), json!({ "cwd": cwd }), 5_000)
}
pub fn save_guard_enforcement(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::guard::enforcement(), body, 5_000)
}
pub fn run_commit_secret_scan(cwd: &str) -> Result<Value, String> {
    post_inmem(&engine_api::guard::commit_scan(), json!({ "cwd": cwd }), 10_000)
}
pub fn adopt_guard_baseline(cwd: &str) -> Result<Value, String> {
    let root = std::path::Path::new(cwd.trim());
    if cwd.trim().is_empty() || !root.is_absolute() {
        return Err("Open a project folder with an absolute path before adopting a guard baseline.".into());
    }
    let (_, _, changes) = crate::inspect_git(cwd.trim());
    let mut items: Vec<Value> = changes
        .into_iter()
        .filter_map(|c| {
            let p = root.join(c.path.trim());
            p.is_absolute().then(|| json!({ "path": p.to_string_lossy(), "staged": false }))
        })
        .collect();
    if items.is_empty() {
        items.push(json!({ "path": root.to_string_lossy(), "staged": false }));
    }
    post_inmem(
        &engine_api::guard::baseline_adopt(),
        json!({ "items": items, "allow_secrets": [] }),
        10_000,
    )
}
pub fn trigger_insi_run(folder: &str) -> Result<Value, String> {
    post_inmem(&engine_api::settings::insi_run(), json!({ "folder": folder }), 10_000)
}
pub fn save_roadmap_continuation(on: bool, cwd: Option<&str>) -> Result<Value, String> {
    let mut body = json!({ "on": on });
    if let Some(c) = cwd {
        body["cwd"] = json!(c);
    }
    post_inmem(&engine_api::settings::roadmap(), body, 5_000)
}
pub fn save_heartbeat_timeout(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::settings::heartbeat_timeout(), body, 5_000)
}

// Topics, Skills, Tasks Blackboard
pub fn undo_topic_merge(project: &str, from: &str) -> Result<Value, String> {
    post_inmem(
        &engine_api::memory::topic_undo_merge(),
        json!({ "project": project, "from": from }),
        5_000,
    )
}
pub fn add_skill(name: &str, description: &str, body: &str) -> Result<Value, String> {
    post_inmem(
        &engine_api::memory::skill_add(),
        json!({ "name": name, "description": description, "body": body }),
        5_000,
    )
}
pub fn set_skill_enabled(path: &str, enabled: bool) -> Result<Value, String> {
    post_inmem(
        &engine_api::memory::skill_enable(),
        json!({ "path": path, "enabled": enabled }),
        5_000,
    )
}
pub fn set_skill_category(name: &str, category: &str) -> Result<Value, String> {
    let clean_cat = category.trim();
    let cat_val = if clean_cat.is_empty() {
        Value::Null
    } else {
        json!(clean_cat)
    };
    post_inmem(
        &engine_api::memory::skill_category(),
        json!({ "name": name.trim(), "category": cat_val }),
        5_000,
    )
}
pub fn set_skill_project(cwd: &str, categories: &[String]) -> Result<Value, String> {
    post_inmem(
        &engine_api::memory::skill_project(),
        json!({ "cwd": cwd.trim(), "categories": categories }),
        5_000,
    )
}
pub fn create_task_blackboard(cwd: &str, title: &str, goal: &str) -> Result<Value, String> {
    post_inmem(
        &engine_api::memory::tasks(""),
        json!({ "cwd": cwd, "title": title, "goal": goal }),
        6_000,
    )
}
pub fn post_task_scratchpad(task_id: &str, body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::memory::task_scratchpad(task_id), body, 5_000)
}
pub fn post_task_handoff(task_id: &str, body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::memory::task_handoff(task_id), body, 5_000)
}
pub fn post_task_review(task_id: &str, body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::memory::task_review(task_id), body, 5_000)
}
pub fn post_task_gate(task_id: &str, body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::memory::task_gate(task_id), body, 5_000)
}
pub fn post_task_state(task_id: &str, body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::memory::task_state(task_id), body, 5_000)
}

// Profile, DNA, Assistant, Teams, P2P, Spaces, Project Groups

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub struct EngineProjectGroupRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub projects: Vec<String>,
}

/// `GET /v1/memory/groups` — lists cross-project memory groups (`Inmem/src/api/groups_api.rs`).
pub fn fetch_memory_groups_live() -> Result<Vec<EngineProjectGroupRecord>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = get_json(&client, &engine_api::memory::groups(), tok.as_deref())?;
    let arr = val
        .get("groups")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() && id.is_empty() {
            continue;
        }
        let projects = item
            .get("projects")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(|p| {
                        p.as_str()
                            .or_else(|| p.get("folder").and_then(Value::as_str))
                            .or_else(|| p.get("path").and_then(Value::as_str))
                            .or_else(|| p.get("name").and_then(Value::as_str))
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.push(EngineProjectGroupRecord {
            id: if id.is_empty() { name.clone() } else { id.clone() },
            name: if name.is_empty() { id } else { name },
            projects,
        });
    }
    Ok(out)
}

/// `POST /v1/memory/groups` — `op` in `"create" | "rename" | "add" | "remove" | "delete"`.
pub fn mutate_memory_group_live(
    op: &str,
    group: Option<&str>,
    name: Option<&str>,
    project: Option<&str>,
) -> Result<Value, String> {
    let mut body = serde_json::Map::new();
    body.insert("op".into(), json!(op.trim()));
    if let Some(g) = group.map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("group".into(), json!(g));
    }
    if let Some(n) = name.map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("name".into(), json!(n));
    }
    if let Some(p) = project.map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("project".into(), json!(p));
    }
    post_inmem(&engine_api::memory::groups(), Value::Object(body), 5_000)
}

pub fn save_user_profile(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::user::profile(), body, 5_000)
}
pub fn save_user_profile_name(name: &str, job: &str) -> Result<Value, String> {
    let mut body = json!({ "name": name.trim() });
    if !job.trim().is_empty() {
        body["job"] = json!(job.trim());
    }
    save_user_profile(body)
}
pub fn save_assistant_settings(body: Value) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    put_json(
        &client,
        &engine_api::dna::assistant_settings(),
        body,
        tok.as_deref(),
    )
}
pub fn trigger_dna_observe() -> Result<Value, String> {
    post_inmem(&engine_api::dna::observe_run(), json!({}), 10_000)
}
pub fn trigger_dna_watch() -> Result<Value, String> {
    post_inmem(&engine_api::dna::watch_run(), json!({}), 10_000)
}
pub fn dna_ai_soul_reflect() -> Result<Value, String> {
    post_inmem(&engine_api::dna::ai_soul_reflect(), json!({}), 15_000)
}
pub fn dna_ai_kb_ingest(title: &str, text: &str) -> Result<Value, String> {
    let clean_title = title.trim();
    let clean_text = text.trim();
    if clean_title.is_empty() || clean_text.is_empty() {
        return Err("Enter both a title/topic and guidance content to ingest.".into());
    }
    let slug: String = clean_title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .take(40)
        .collect();
    let id = format!("owner-{}-{}", slug.trim_matches('-'), crate::current_unix_ms());
    post_inmem(
        &engine_api::dna::ai_kb_ingest(),
        json!({
            "cards": [{
                "id": id,
                "source": "owner_custom",
                "topic": clean_title,
                "situation": clean_title,
                "guidance": clean_text,
                "tags": ["owner", "custom"],
            }],
            "reload_pack": true,
        }),
        12_000,
    )
}
pub fn dna_ai_query(query: &str) -> Result<Value, String> {
    post_inmem(
        &engine_api::dna::ai_query(),
        json!({ "situation": query.trim(), "limit": 6 }),
        8_000,
    )
}
pub fn fetch_crypto_signing_requests() -> Result<Vec<crate::CryptoPaymentRequestRecord>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::privacy::crypto_requests(), tok.as_deref())?;
    let arr = v
        .get("requests")
        .or_else(|| v.get("items"))
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let mut out = Vec::new();
    if let Some(items) = arr {
        for item in items {
            if let Ok(rec) = serde_json::from_value::<crate::CryptoPaymentRequestRecord>(item.clone())
                && !rec.id.trim().is_empty()
            {
                out.push(rec);
            }
        }
    }
    Ok(out)
}
pub fn probe_tts_speak_stream(text: &str, voice: Option<&str>) -> Result<usize, String> {
    let client = client_with_timeout(12_000);
    let tok = read_owner_token();
    let mut body = json!({ "text": text.trim() });
    if let Some(v) = voice.filter(|s| !s.trim().is_empty()) {
        body["voice"] = json!(v.trim());
    }
    let mut req = client.post(&engine_api::voice::tts_speak_stream());
    if let Some(t) = tok.as_deref().filter(|s| !s.is_empty()) {
        req = req.header("Authorization", &format!("Bearer {t}"));
    }
    let mut resp = req
        .send_json(body)
        .map_err(|e| format!("Streaming TTS failed: {e}"))?;
    let status = resp.status().as_u16();
    if status >= 400 {
        return Err(format!("Streaming TTS returned HTTP {status}"));
    }
    let bytes = resp
        .body_mut()
        .read_to_vec()
        .map_err(|e| format!("Streaming TTS read failed: {e}"))?;
    Ok(bytes.len())
}
pub fn create_gemini_live_session() -> Result<Value, String> {
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    get_json(
        &client,
        &engine_api::settings::api_pool_gemini_live_session(),
        tok.as_deref(),
    )
}
pub fn create_registry_space(name: &str, kind: &str, parent: Option<&str>) -> Result<Value, String> {
    let mut body = json!({ "name": name, "kind": kind });
    if let Some(p) = parent {
        body["parent"] = json!(p);
    }
    post_inmem(&engine_api::registry::spaces(), body, 5_000)
}
pub fn create_team(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::teams::list(), body, 6_000)
}
pub fn create_team_named(name: &str) -> Result<(), String> {
    create_team(json!({ "name": name.trim() }))?;
    Ok(())
}
pub fn join_team(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::teams::join(), body, 6_000)
}
pub fn join_team_invite(code: &str) -> Result<(), String> {
    join_team(json!({ "code": code.trim(), "invite": code.trim() }))?;
    Ok(())
}
pub fn bind_p2p_folder(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::p2p::bind(), body, 6_000)
}
pub fn bind_p2p_folder_path(folder: &str) -> Result<(), String> {
    bind_p2p_folder(json!({ "folder": folder.trim(), "cwd": folder.trim() }))?;
    Ok(())
}
pub fn unbind_p2p_folder(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::p2p::unbind(), body, 6_000)
}

// Plugin Auth, GitHub device flow, Studio, Privacy, WAG, Voice, Local LLM, Orch
pub fn save_plugin_auth_key(server: &str, name: &str, value: &str) -> Result<Value, String> {
    post_inmem(
        &engine_api::plugin_auth::key(),
        json!({ "server": server, "name": name, "value": value }),
        5_000,
    )
}
pub fn github_device_start() -> Result<Value, String> {
    post_inmem(&engine_api::github::start(), json!({}), 6_000)
}
pub fn github_device_poll() -> Result<Value, String> {
    post_inmem(&engine_api::github::poll(), json!({}), 6_000)
}
pub fn github_disconnect() -> Result<Value, String> {
    post_inmem(&engine_api::github::disconnect(), json!({}), 5_000)
}
pub fn studio_generate(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::studio::generate(), body, 20_000)
}
pub fn studio_generate_prompt(
    modality: &str,
    model: &str,
    prompt: &str,
    aspect: &str,
    style: &str,
) -> Result<String, String> {
    let v = studio_generate(json!({
        "modality": modality,
        "model": model,
        "prompt": prompt.trim(),
        "aspect": aspect,
        "style": style,
    }))?;
    Ok(v.get("url")
        .or_else(|| v.get("path"))
        .or_else(|| v.get("summary"))
        .or_else(|| v.get("id"))
        .and_then(Value::as_str)
        .map(String::from)
        .unwrap_or_else(|| "Generation queued via inmem studio".into()))
}
pub fn studio_delete_history(id: &str) -> Result<Value, String> {
    delete_inmem(&engine_api::studio::delete_history(id), 5_000)
}
pub fn save_privacy_settings(body: Value) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    put_json(&client, &engine_api::privacy::settings(), body, tok.as_deref())
}
pub fn privacy_tokenize(text: &str) -> Result<Value, String> {
    post_inmem(&engine_api::privacy::tokenize(), json!({ "text": text }), 5_000)
}
pub fn privacy_tokenize_text(text: &str) -> Result<String, String> {
    let v = privacy_tokenize(text)?;
    Ok(v.get("tokenized")
        .or_else(|| v.get("text"))
        .and_then(Value::as_str)
        .map(String::from)
        .unwrap_or_else(|| v.to_string()))
}
pub fn privacy_detokenize(text: &str) -> Result<Value, String> {
    post_inmem(&engine_api::privacy::detokenize(), json!({ "text": text }), 5_000)
}
pub fn privacy_detokenize_text(text: &str) -> Result<String, String> {
    let v = privacy_detokenize(text)?;
    Ok(v.get("text")
        .or_else(|| v.get("detokenized"))
        .and_then(Value::as_str)
        .map(String::from)
        .unwrap_or_else(|| v.to_string()))
}
pub fn wag_issue(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::wag::issue(), body, 5_000)
}
pub fn wag_revoke(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::wag::revoke(), body, 5_000)
}
pub fn wag_rotate_keys() -> Result<Value, String> {
    post_inmem(&engine_api::wag::rotate_keys(), json!({}), 6_000)
}
pub fn voice_models_replan() -> Result<Value, String> {
    post_inmem(&engine_api::voice::models_replan(), json!({}), 6_000)
}
pub fn local_llm_generate(body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::llm::generate(), body, 60_000)
}
pub fn orch_models_refresh() -> Result<Value, String> {
    post_inmem(&engine_api::orch::models_refresh(), json!({}), 15_000)
}
pub fn orch_approve_proposal(id: &str, body: Value) -> Result<Value, String> {
    post_inmem(&engine_api::orch::proposal_approve(id), body, 10_000)
}
pub fn orch_wake_run(id: &str) -> Result<Value, String> {
    post_inmem(&engine_api::orch::run_wake(id), json!({}), 5_000)
}
