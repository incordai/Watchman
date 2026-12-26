//! Typed HTTP wrappers for the remaining verified `engineApi.ts` endpoints
//! (`registry`, `research`, `topics`, `guard`, `rules`, `audit`, `owner`, `dna`, `profile`,
//! `llm`, `voice`, `studio`, `privacy`, `wag`, `teams`, `p2p`, `insi`, `orch/models`, `graph`).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

fn get_inmem(url: &str, timeout_ms: u64) -> Result<Value, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    get_json(&client, url, tok.as_deref())
}

fn post_inmem(url: &str, body: Value, timeout_ms: u64) -> Result<Value, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    post_json(&client, url, body, tok.as_deref())
}

// Refused project folders (1:1 port of `refusedFolder.ts` + `projectPlaces.ts`)
const REFUSED_PERSONAL_FOLDERS: &[(&str, &str)] = &[
    ("desktop", "Desktop"),
    ("downloads", "Downloads"),
    ("documents", "Documents"),
    ("pictures", "Pictures"),
    ("music", "Music"),
    ("movies", "Movies"),
    ("videos", "Videos"),
    ("public", "Public"),
    ("library", "Library"),
    ("applications", "Applications"),
    ("appdata", "AppData"),
];

fn split_normalized_path(raw: &str) -> Option<(String, Vec<String>)> {
    let mut text = raw.trim();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        let owned = format!(r"\\{rest}");
        return split_normalized_path(&owned);
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        text = rest;
    }
    let slash = text.replace('\\', "/");
    let (root, rest) = if slash.len() >= 2
        && slash.as_bytes()[0].is_ascii_alphabetic()
        && slash.as_bytes()[1] == b':'
        && (slash.len() == 2 || slash.as_bytes()[2] == b'/')
    {
        (slash[..2].to_ascii_lowercase(), &slash[2..])
    } else if let Some(unc) = slash.strip_prefix("//") {
        let mut parts = unc.splitn(3, '/');
        let host = parts.next().unwrap_or("");
        let share = parts.next().unwrap_or("");
        if host.is_empty() || share.is_empty() {
            return None;
        }
        (
            format!("//{host}/{share}").to_ascii_lowercase(),
            parts.next().unwrap_or(""),
        )
    } else if slash.starts_with('/') {
        ("/".to_string(), slash.as_str())
    } else {
        return None;
    };

    let mut names = Vec::new();
    for seg in rest.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            names.pop();
        } else {
            names.push(seg.to_string());
        }
    }
    Some((root, names))
}

fn refused_within_home(rest: &[String]) -> Option<String> {
    if rest.is_empty() {
        return Some("your home folder".into());
    }
    let first_low = rest[0].to_ascii_lowercase();
    if rest.len() == 1 {
        if let Some((_, display)) = REFUSED_PERSONAL_FOLDERS
            .iter()
            .find(|(k, _)| *k == first_low)
        {
            return Some(format!("your {display} folder"));
        }
        if first_low.starts_with("onedrive") {
            return Some(format!("your {} folder", rest[0]));
        }
        return None;
    }
    if rest.len() == 2 && first_low.starts_with("onedrive") {
        let second_low = rest[1].to_ascii_lowercase();
        if let Some((_, display)) = REFUSED_PERSONAL_FOLDERS
            .iter()
            .find(|(k, _)| *k == second_low)
        {
            return Some(format!("your {} {display} folder", rest[0]));
        }
    }
    None
}

fn refused_place_text(path: &str) -> Option<String> {
    let text = path.trim();
    if text.is_empty() {
        return Some("an empty path".into());
    }
    if text == "~" {
        return Some("your home folder".into());
    }
    if let Some(rest) = text.strip_prefix("~/").or_else(|| text.strip_prefix("~\\")) {
        let names: Vec<String> = rest
            .split(['/', '\\'])
            .filter(|s| !s.is_empty() && *s != ".")
            .map(String::from)
            .collect();
        return refused_within_home(&names);
    }
    let (root, names) = split_normalized_path(text)?;
    if names.is_empty() {
        return Some("the top of a drive".into());
    }
    if names
        .last()
        .is_some_and(|leaf| leaf.eq_ignore_ascii_case("chat-workspace"))
    {
        return Some("Watchman's standalone chat workspace".into());
    }
    let first = names[0].to_ascii_lowercase();
    if root == "/" && matches!(first.as_str(), "volumes" | "mnt") && names.len() <= 2 {
        return Some("the top of a drive".into());
    }
    if matches!(first.as_str(), "users" | "home") {
        if names.len() == 1 {
            return Some("the folder that holds the home folders".into());
        }
        if let Some(place) = refused_within_home(&names[2..]) {
            return Some(place);
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME"))
        && let Some((h_root, h_names)) = split_normalized_path(&home)
        && h_root == root
        && names.len() >= h_names.len()
        && h_names
            .iter()
            .zip(names.iter())
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
    {
        return refused_within_home(&names[h_names.len()..]);
    }
    None
}

/// Returns a plain-language reason why `path` cannot be registered as a Watchman project folder
/// (e.g. `"your Desktop folder"`, `"your home folder"`, `"the top of a drive"`), or `None` if allowed.
/// Checks both the text path and the canonicalized on-disk target (catching symlinks to Desktop/Home).
pub fn is_refused_project_folder(path: &str) -> Option<String> {
    if let Some(reason) = refused_place_text(path) {
        return Some(reason);
    }
    if let Ok(canon) = std::fs::canonicalize(path) {
        let canon_str = canon.to_string_lossy();
        if let Some(reason) = refused_place_text(&canon_str) {
            return Some(reason);
        }
    }
    None
}

// Registry
pub fn fetch_registry_spaces() -> Result<Value, String> {
    get_inmem(&engine_api::registry::spaces(), 4_000)
}
/// Registers an existing project folder with Inmem and restores any prior Watchman backup.
/// Topic: project registry
pub fn register_project_folder(folder: &str, name: Option<&str>) -> Result<Value, String> {
    register_project_folder_opts(folder, name, false)
}

/// Registers a brand-new empty project folder cleanly (`new_project: true`) without auto-reviving
/// stale deleted project backups that happened to share the same path.
/// Topic: project registry
pub fn register_fresh_project_folder(folder: &str, name: Option<&str>) -> Result<Value, String> {
    register_project_folder_opts(folder, name, true)
}

/// Builds the JSON payload for registering a project folder in Inmem.
/// Topic: project registry
fn register_project_payload(folder: &str, name: Option<&str>, fresh_new: bool) -> Value {
    let mut payload = json!({ "folder": folder, "name": name });
    if fresh_new {
        payload["new_project"] = json!(true);
    }
    payload
}

/// Shared implementation for registering existing or brand-new project folders in Inmem.
/// Topic: project registry
fn register_project_folder_opts(
    folder: &str,
    name: Option<&str>,
    fresh_new: bool,
) -> Result<Value, String> {
    if let Some(reason) = is_refused_project_folder(folder) {
        return Err(format!(
            "Cannot add {reason} as a project folder. Pick a dedicated project subfolder instead."
        ));
    }
    let payload = register_project_payload(folder, name, fresh_new);
    let res = post_inmem(&engine_api::registry::projects(), payload, 10_000);
    // Only restore a previously-backed-up Watchman project bundle when re-opening an existing folder,
    // NEVER when the owner explicitly creates a brand-new empty project!
    if !fresh_new
        && let Err(err) = crate::projects::restore_watchman_project_bundle(folder)
    {
        crate::app_log_line(
            "projects.restore.err",
            &format!("path={folder} err={err}"),
        );
    }
    res
}
pub fn remove_registered_project(id: &str, path: &str) -> Result<Value, String> {
    post_inmem(
        &engine_api::registry::remove_project(),
        json!({ "id": id, "path": path }),
        10_000,
    )
}

/// Explicitly strips a project's Proxy brief, forward-all flag, and Auditor folder directly
/// via the Proxy & Audit settings endpoints so automations are ALWAYS removed even if an
/// older `inmem` binary does not strip them inside `/registry/projects/remove`.
fn strip_project_proxy_and_auditor_live(path: &str) {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Ok(fresh) = crate::fetch_proxy_config_live() {
        let mut next = fresh.clone();
        let before = next.briefs.len();
        next.briefs
            .retain(|b| !crate::same_project_ref(&b.project, trimmed));
        if next.briefs.len() < before {
            let _ = crate::save_proxy_config_live(&fresh, &next);
        }
    }
    let _ = crate::set_forward_all_live(false, trimmed);

    if let Ok(state) = crate::fetch_audit_state_live(None) {
        let mut fresh = state.settings;
        let before_folders = fresh.folders.len();
        fresh
            .folders
            .retain(|f| !crate::same_project_ref(f, trimmed));
        let mut paused_changed = false;
        if let Some(ref mut paused) = fresh.paused_folders {
            let before_p = paused.len();
            paused.retain(|f| !crate::same_project_ref(f, trimmed));
            paused_changed = paused.len() < before_p;
        }
        if fresh.folders.len() < before_folders || paused_changed {
            fresh.enabled = !fresh.folders.is_empty() && fresh.enabled;
            let _ = crate::save_audit_settings_live(&fresh);
        }
    }
}

/// Sends a real owner card decision to `inmem` `POST /v1/owner/decide`.
/// Normalizes `"revise"` -> `"change"` (matching `inmem`'s `parse_web_verb`) and logs outcomes.
pub(crate) fn decide_owner_card_live_impl(
    token: &str,
    verb: &str,
    note: &str,
    pin: &str,
) -> Result<(), String> {
    let wire_verb = if verb.trim().eq_ignore_ascii_case("revise") {
        "change"
    } else {
        verb.trim()
    };
    let v = post_inmem(
        &engine_api::owner::decide(),
        json!({ "token": token, "verb": wire_verb, "note": note, "pin": pin }),
        6_000,
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        let reason = v
            .get("result")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let msg = if reason.is_empty() {
            "Engine refused the decision.".into()
        } else {
            reason
        };
        crate::app::app_log::app_log_line(
            "owner.decide.err",
            &format!("verb={wire_verb} err={msg}"),
        );
        return Err(msg);
    }
    crate::app::app_log::app_log_line(
        "owner.decide.ok",
        &format!("verb={wire_verb} note_len={}", note.len()),
    );
    Ok(())
}

/// Dismisses any pending `inmem` OwnerCards (e.g. `commit-integration` / `guard` prompts)
/// belonging to a removed/archived project so it stops nagging the user immediately.
fn dismiss_project_pending_cards_live(path: &str, reason: &str) {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Ok(cards) = crate::fetch_pending_owner_cards_live("") {
        for card in cards {
            if !card.token.is_empty() && crate::same_project_ref(&card.project, trimmed) {
                let _ = crate::decide_owner_card_live(&card.token, "dismiss", reason, "");
            }
        }
    }
}

/// 1:1 port of `engineProjects.ts::removeEngineProjectAutomations`:
/// Strips a project's Proxy brief & Auditor folder in `inmem` without deleting its archived
/// memory DB, and dismisses any lingering pending cards for that project.
pub fn remove_project_automations_live(path: &str) -> Result<Value, String> {
    let res = post_inmem(
        &engine_api::registry::remove_project(),
        json!({ "path": path, "automations_only": true }),
        10_000,
    );
    strip_project_proxy_and_auditor_live(path);
    dismiss_project_pending_cards_live(path, "Project archived in Watchman");
    res
}

/// Fallback for older `inmem` builds without `/registry/projects/remove`:
/// drops the matching project via generation-checked `POST settings/projects`.
fn remove_project_via_settings_fallback(id: &str, path: &str) -> Result<Value, String> {
    let raw = get_inmem(&engine_api::settings::projects(), 6_000)?;
    let generation = raw
        .get("generation")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let projects = raw
        .get("settings")
        .and_then(|s| s.get("projects"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let before = projects.len();
    let id_trim = id.trim();
    let path_trim = path.trim();
    let filtered: Vec<Value> = projects
        .into_iter()
        .filter(|entry| {
            let matches_id = !id_trim.is_empty()
                && entry
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|eid| eid.eq_ignore_ascii_case(id_trim));
            let matches_folder = !path_trim.is_empty()
                && entry
                    .get("folders")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .any(|f| crate::same_project_ref(f, path_trim))
                    })
                    .unwrap_or(false);
            !(matches_id || matches_folder)
        })
        .collect();
    if !generation.is_empty() && filtered.len() < before {
        post_inmem(
            &engine_api::settings::projects(),
            json!({ "projects": filtered, "generation": generation }),
            10_000,
        )
    } else {
        Ok(json!({ "ok": true, "removed": false }))
    }
}

/// 1:1 port of `engineProjects.ts::removeEngineProject`:
/// Permanently retires a project from `inmem`, removes its Proxy & Auditor automations,
/// backs up & removes its engine DB folder (`<data>/backups/removed-projects/<id>-<ts>.tar.zst`),
/// compresses & cleans all Watchman-side project Links, Secrets, Servers, Sites, Appearance,
/// Proxy brief, and Auditor folder into `<data>/backups/removed-projects/watchman-<slug>-<ts>.json.gz`,
/// and dismisses any pending cards for it.
pub fn remove_project_completely_live(id: &str, path: &str) -> Result<Value, String> {
    let id_trim = id.trim();
    let path_trim = path.trim();
    crate::app_log_line(
        "projects.remove.start",
        &format!("id={id_trim} path={path_trim}"),
    );
    if !path_trim.is_empty()
        && let Err(err) = crate::projects::backup_and_clean_watchman_project_bundle(path_trim)
    {
        crate::app_log_line(
            "projects.backup.err",
            &format!("path={path_trim} err={err}"),
        );
    }
    let mut payload = serde_json::Map::new();
    if !id_trim.is_empty() {
        payload.insert("id".into(), Value::String(id_trim.to_string()));
    }
    if !path_trim.is_empty() {
        payload.insert("path".into(), Value::String(path_trim.to_string()));
    }
    if payload.is_empty() {
        return Ok(json!({ "ok": true, "removed": false, "reason": "empty_project_ref" }));
    }
    // Allow generous timeout (120s) for `inmem` to release redb handles, write compressed
    // `.tar.zst` backup in `<data>/backups/removed-projects/`, and remove the project folder.
    let mut res = post_inmem(
        &engine_api::registry::remove_project(),
        Value::Object(payload),
        120_000,
    );
    let needs_fallback = match &res {
        Ok(v) => {
            crate::app_log_line(
                "projects.remove.ok",
                &format!("id={id_trim} path={path_trim} resp={v}"),
            );
            v.get("removed").and_then(Value::as_bool) == Some(false)
        }
        Err(e) => {
            crate::app_log_line(
                "projects.remove.err",
                &format!("id={id_trim} path={path_trim} err={e}"),
            );
            true
        }
    };
    if needs_fallback {
        match remove_project_via_settings_fallback(id_trim, path_trim) {
            Ok(fb) => {
                crate::app_log_line(
                    "projects.remove.fallback_ok",
                    &format!("id={id_trim} path={path_trim} resp={fb}"),
                );
                if res.is_err() {
                    res = Ok(fb);
                }
            }
            Err(fe) => {
                crate::app_log_line(
                    "projects.remove.fallback_err",
                    &format!("id={id_trim} path={path_trim} err={fe}"),
                );
            }
        }
    }
    if !path_trim.is_empty() {
        strip_project_proxy_and_auditor_live(path_trim);
        dismiss_project_pending_cards_live(path_trim, "Project removed from Watchman");
    }
    res
}
pub fn resolve_project_cwd(cwd: &str) -> Result<Value, String> {
    get_inmem(&engine_api::registry::resolve(cwd), 3_000)
}

// Live Research (in-process Inveda + Inbrowse fallback, 0 MCP)
pub fn fetch_research_categories() -> Result<Value, String> {
    get_inmem(&engine_api::research::categories(), 4_000)
}

pub fn fetch_research_categories_list() -> Result<Vec<String>, String> {
    let v = fetch_research_categories()?;
    let arr = v
        .get("news_categories")
        .and_then(Value::as_array)
        .or_else(|| v.get("categories").and_then(Value::as_array))
        .or_else(|| v.get("context_categories").and_then(Value::as_array))
        .or_else(|| v.as_array())
        .cloned()
        .unwrap_or_default();
    let out: Vec<String> = arr
        .into_iter()
        .filter_map(|item| {
            item.as_str()
                .map(String::from)
                .or_else(|| {
                    item.get("id")
                        .or_else(|| item.get("name"))
                        .and_then(Value::as_str)
                        .map(String::from)
                })
        })
        .filter(|s| !s.trim().is_empty())
        .collect();
    Ok(out)
}

/// Calls `POST /memory/research` for one specific source (`web`, `news`, `markets`, `crypto`,
/// `edgar`, `docs`, `reddit`, `hackernews`, `youtube`, `polymarket`, `github`, `x`, or `auto`).
pub fn run_research_source(
    source: &str,
    query: &str,
    limit: usize,
    days: Option<u32>,
    window: Option<&str>,
    news_category: Option<&str>,
) -> Result<Value, String> {
    let mut body = serde_json::Map::new();
    body.insert("source".into(), json!(source.trim()));
    body.insert("query".into(), json!(query.trim()));
    body.insert("limit".into(), json!(limit.clamp(1, 30)));
    if let Some(d) = days {
        body.insert("days".into(), json!(d.max(1)));
    }
    if let Some(w) = window.map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("window".into(), json!(w));
    }
    if let Some(nc) = news_category
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
    {
        body.insert("news_category".into(), json!(nc));
    }
    post_inmem(&engine_api::research::query(), Value::Object(body), 16_000)
}

/// Full `POST /memory/research/context` call supporting all Inveda bundle fields.
#[allow(clippy::too_many_arguments)]
pub fn run_research_context_full(
    query: &str,
    category: Option<&str>,
    symbol: Option<&str>,
    window: &str,
    news_category: Option<&str>,
    ecosystem: Option<&str>,
    limit: Option<usize>,
    budget_ms: Option<u64>,
) -> Result<Value, String> {
    let mut body = serde_json::Map::new();
    body.insert(
        "category".into(),
        json!(
            category
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("auto")
        ),
    );
    body.insert("query".into(), json!(query.trim()));
    let win = if window.trim().is_empty() {
        "24h"
    } else {
        window.trim()
    };
    body.insert("window".into(), json!(win));
    if let Some(sym) = symbol.map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("symbol".into(), json!(sym));
    }
    if let Some(nc) = news_category
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
    {
        body.insert("news_category".into(), json!(nc));
    }
    if let Some(eco) = ecosystem.map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("ecosystem".into(), json!(eco));
    }
    if let Some(lim) = limit {
        body.insert("limit".into(), json!(lim.clamp(1, 30)));
    }
    if let Some(bms) = budget_ms {
        body.insert("budget_ms".into(), json!(bms.clamp(1_000, 30_000)));
    }
    let timeout = budget_ms.unwrap_or(14_000).saturating_add(6_000).clamp(12_000, 35_000);
    post_inmem(&engine_api::research::context(), Value::Object(body), timeout)
}

pub fn run_research_context(
    query: &str,
    category: Option<&str>,
    window: &str,
) -> Result<Value, String> {
    run_research_context_full(query, category, None, window, None, None, None, None)
}

fn format_research_row_md(row: &Value) -> Option<String> {
    let title = row
        .get("title")
        .or_else(|| row.get("headline"))
        .or_else(|| row.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let url = row
        .get("url")
        .or_else(|| row.get("link"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let source = row
        .get("source")
        .or_else(|| row.get("where"))
        .or_else(|| row.get("publisher"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let date = row
        .get("date")
        .or_else(|| row.get("published"))
        .or_else(|| row.get("timestamp"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let snippet = row
        .get("summary")
        .or_else(|| row.get("text"))
        .or_else(|| row.get("snippet"))
        .and_then(Value::as_str)
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_default();

    if title.is_empty() && snippet.is_empty() {
        return None;
    }
    let mut head = String::from("- ");
    if !source.is_empty() {
        head.push_str(&format!("[{source}] "));
    }
    if !title.is_empty() && !url.is_empty() {
        head.push_str(&format!("[{title}]({url})"));
    } else if !title.is_empty() {
        head.push_str(&format!("**{title}**"));
    } else if !url.is_empty() {
        head.push_str(&format!("[Source]({url})"));
    }
    if !date.is_empty() {
        head.push_str(&format!(" ({date})"));
    }
    if !snippet.is_empty() {
        let short: String = snippet.chars().take(280).collect();
        head.push_str(&format!(" — {short}"));
    }
    Some(head)
}

/// Formats an `inmem` `/memory/research/context` or `/memory/research` response as clean
/// human-readable Markdown (extracting `summary`/`context`, `sections`, `rows`, `sources_used`,
/// `warnings`, and `note` — NEVER dumping raw truncated JSON).
pub fn format_research_context_markdown(val: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();

    if let Some(summary) = val
        .get("summary")
        .or_else(|| val.get("context"))
        .or_else(|| val.get("markdown"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(summary.to_string());
    }

    if let Some(sections) = val.get("sections") {
        if let Some(arr) = sections.as_array() {
            for sec in arr {
                let heading = sec
                    .get("title")
                    .or_else(|| sec.get("heading"))
                    .or_else(|| sec.get("name"))
                    .or_else(|| sec.get("kind"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let mut lines = Vec::new();
                if let Some(body) = sec
                    .get("summary")
                    .or_else(|| sec.get("text"))
                    .or_else(|| sec.get("body"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    lines.push(body.to_string());
                }
                if let Some(rows) = sec
                    .get("rows")
                    .or_else(|| sec.get("items"))
                    .and_then(Value::as_array)
                {
                    for r in rows.iter().take(12) {
                        if let Some(line) = format_research_row_md(r) {
                            lines.push(line);
                        }
                    }
                }
                if !lines.is_empty() {
                    if !heading.is_empty() {
                        parts.push(format!("### {heading}\n{}", lines.join("\n")));
                    } else {
                        parts.push(lines.join("\n"));
                    }
                }
            }
        } else if let Some(obj) = sections.as_object() {
            for (k, sec_v) in obj {
                let mut lines = Vec::new();
                if let Some(s) = sec_v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    lines.push(s.to_string());
                } else if let Some(arr) = sec_v.as_array() {
                    for r in arr.iter().take(12) {
                        if let Some(line) = format_research_row_md(r) {
                            lines.push(line);
                        }
                    }
                }
                if !lines.is_empty() {
                    parts.push(format!("### {k}\n{}", lines.join("\n")));
                }
            }
        }
    }

    if let Some(rows) = val
        .get("rows")
        .or_else(|| val.get("items"))
        .or_else(|| val.get("results"))
        .and_then(Value::as_array)
    {
        let formatted: Vec<String> = rows
            .iter()
            .take(18)
            .filter_map(format_research_row_md)
            .collect();
        if !formatted.is_empty() {
            parts.push(formatted.join("\n"));
        }
    }

    if let Some(sources) = val.get("sources_used").and_then(Value::as_array) {
        let names: Vec<&str> = sources
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        if !names.is_empty() {
            parts.push(format!("**Sources used:** {}", names.join(", ")));
        }
    }

    if let Some(warnings) = val.get("warnings").and_then(Value::as_array) {
        let warn_lines: Vec<String> = warnings
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|w| format!("- {w}"))
            .collect();
        if !warn_lines.is_empty() {
            parts.push(format!("**Notes & warnings:**\n{}", warn_lines.join("\n")));
        }
    }

    if let Some(note) = val
        .get("note")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(format!("_{note}_"));
    }

    if parts.is_empty() {
        "No live research findings returned for this query.".to_string()
    } else {
        parts.join("\n\n")
    }
}

// Memory graph, topics, guard, rules, audit
pub fn fetch_graph_export() -> Result<Value, String> {
    post_inmem(&engine_api::graph::export(), json!({ "max_nodes": 300 }), 8_000)
}
pub fn fetch_topics(project: &str, limit: usize) -> Result<Value, String> {
    let q = format!("project={}&limit={limit}", crate::url_encode(project));
    get_inmem(&engine_api::memory::topics(&q), 4_000)
}
pub fn fetch_topic_merges(project: &str) -> Result<Value, String> {
    get_inmem(&engine_api::memory::topic_merges(project), 4_000)
}
pub fn fetch_guard_enforcement() -> Result<Value, String> {
    get_inmem(&engine_api::guard::enforcement(), 4_000)
}
pub fn fetch_rules_list() -> Result<Value, String> {
    get_inmem(&engine_api::rules::list(), 4_000)
}
pub fn fetch_audit_findings(cwd: &str) -> Result<Value, String> {
    get_inmem(&engine_api::audit::findings(cwd), 4_000)
}
pub fn fetch_insi_report(cwd: &str) -> Result<Value, String> {
    get_inmem(&engine_api::settings::insi_report(cwd), 4_000)
}
pub fn fetch_orch_models() -> Result<Value, String> {
    get_inmem(&engine_api::orch::models(), 4_000)
}

// Owner, profile, DNA, assistant
pub fn fetch_owner_feed() -> Result<Value, String> {
    get_inmem(&engine_api::owner::feed(), 4_000)
}
pub fn fetch_owner_history() -> Result<Value, String> {
    get_inmem(&engine_api::owner::history(), 4_000)
}
pub fn post_owner_decision(token: &str, decision: &str) -> Result<Value, String> {
    post_inmem(
        &engine_api::owner::decide(),
        json!({ "token": token, "decision": decision }),
        5_000,
    )
}
pub fn fetch_user_profile() -> Result<Value, String> {
    get_inmem(&engine_api::user::profile(), 4_000)
}
pub fn fetch_dna_snapshot() -> Result<Value, String> {
    get_inmem(&engine_api::dna::snapshot(), 4_000)
}
pub fn fetch_assistant_settings() -> Result<Value, String> {
    get_inmem(&engine_api::dna::assistant_settings(), 4_000)
}

// Local LLM, Voice, Studio, Privacy, WAG, Teams, P2P
pub fn fetch_local_llm_status() -> Result<Value, String> {
    get_inmem(&engine_api::llm::status(), 3_000)
}
pub fn fetch_voice_models_status() -> Result<Value, String> {
    get_inmem(&engine_api::voice::models_status(), 3_000)
}
pub fn fetch_studio_models() -> Result<Value, String> {
    get_inmem(&engine_api::studio::models(), 4_000)
}
pub fn fetch_privacy_settings() -> Result<Value, String> {
    get_inmem(&engine_api::privacy::settings(), 3_000)
}
pub fn fetch_wag_status() -> Result<Value, String> {
    get_inmem(&engine_api::wag::status(), 3_000)
}
pub fn fetch_teams_list() -> Result<Value, String> {
    get_inmem(&engine_api::teams::list(), 4_000)
}
pub fn fetch_p2p_bindings() -> Result<Value, String> {
    get_inmem(&engine_api::p2p::bindings(), 4_000)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HostHttpSummary {
    pub profile_summary: Option<String>,
    pub dna_present: bool,
    pub local_llm_status: Option<String>,
    pub voice_models_count: usize,
    pub studio_models_count: usize,
    pub rules_count: usize,
    pub audit_findings_count: usize,
    pub spaces_count: usize,
    pub teams_count: usize,
    pub p2p_bindings_count: usize,
    pub wag_present: bool,
    pub guard_summary: Option<String>,
}

/// Polls all auxiliary live HTTP status summaries from `inmem` so UI crates never touch raw JSON.
pub fn poll_host_http_summary(cwd: &str) -> HostHttpSummary {
    let profile_summary = fetch_user_profile().ok().and_then(|v| {
        v.get("line")
            .or_else(|| v.pointer("/profile/name"))
            .and_then(Value::as_str)
            .map(String::from)
    });
    let local_llm_status = fetch_local_llm_status().ok().and_then(|v| {
        v.get("status")
            .or_else(|| v.get("model"))
            .and_then(Value::as_str)
            .map(String::from)
    });
    let arr_len = |res: Result<Value, String>, key: &str| {
        res.ok()
            .and_then(|v| v.get(key).and_then(Value::as_array).map(|a| a.len()))
            .unwrap_or(0)
    };
    let guard_summary = fetch_guard_enforcement().ok().map(|v| {
        if v.get("autopilot").and_then(Value::as_bool).unwrap_or(false) {
            "Autopilot enabled".into()
        } else {
            "Standard guard enforcement".into()
        }
    });
    HostHttpSummary {
        profile_summary,
        dna_present: fetch_dna_snapshot().is_ok(),
        local_llm_status,
        voice_models_count: arr_len(fetch_voice_models_status(), "models"),
        studio_models_count: arr_len(fetch_studio_models(), "models"),
        rules_count: arr_len(fetch_rules_list(), "rules"),
        audit_findings_count: arr_len(fetch_audit_findings(cwd), "findings"),
        spaces_count: arr_len(fetch_registry_spaces(), "spaces"),
        teams_count: arr_len(fetch_teams_list(), "teams"),
        p2p_bindings_count: arr_len(fetch_p2p_bindings(), "bindings"),
        wag_present: fetch_wag_status().is_ok(),
        guard_summary,
    }
}

/// Runs `POST /memory/research/context` and returns clean formatted Markdown for UI display.
pub fn run_research_context_text(
    query: &str,
    category: Option<&str>,
    window: &str,
) -> Result<String, String> {
    let v = run_research_context(query, category, window)?;
    Ok(format_research_context_markdown(&v))
}

/// Runs `POST /memory/research/context` with explicit `news_category` and returns formatted Markdown.
pub fn run_research_context_text_with_news(
    query: &str,
    category: Option<&str>,
    window: &str,
    news_category: Option<&str>,
) -> Result<String, String> {
    let v = run_research_context_full(query, category, None, window, news_category, None, None, None)?;
    Ok(format_research_context_markdown(&v))
}

#[cfg(test)]
mod fresh_project_tests {
    use super::*;

    #[test]
    fn register_fresh_project_payload_sets_new_project_flag_only_when_fresh() {
        let fresh = register_project_payload(r"D:\Systum\pool", Some("pool"), true);
        assert_eq!(fresh["new_project"], json!(true));
        let existing = register_project_payload(r"D:\Systum\pool", Some("pool"), false);
        assert!(existing.get("new_project").is_none());
    }
}
