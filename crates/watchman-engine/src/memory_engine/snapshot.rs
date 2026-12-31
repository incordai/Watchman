//! Live snapshot polling and command helpers against `inmem :9180`, `inagent :9186`,
//! and real local Git/FS state. Zero mock data is ever fabricated.

#![deny(unsafe_code)]

use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};

use super::host::{probe_inagent, probe_inmem};
use crate::providers::{fetch_grok_cli_models, normalize_provider_id};
use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ServiceStatus {
    pub name: &'static str,
    pub port: u16,
    pub online: bool,
    pub version: String,
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectItem {
    pub id: String,
    pub name: String,
    pub path: String,
    pub branch: String,
    pub branches: Vec<String>,
    pub pinned: bool,
    pub additions: u32,
    pub deletions: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AgentModelInfo {
    pub value: String,
    pub label: String,
    /// When a CLI lists per-effort variants (e.g. `Gemini Neon (Low|Medium|High|XHigh)`),
    /// they collapse into one clean base model row and store `(level, raw_variant_value)` here.
    pub effort_variants: Vec<(String, String)>,
    /// Explicit supported reasoning effort levels reported by the backend (`settings` / `efforts`).
    pub supported_efforts: Vec<String>,
    /// True when the backend explicitly advertises a `fast` setting for this model.
    pub supports_fast: bool,
}

impl AgentModelInfo {
    /// Resolves the concrete CLI model id for a requested effort level (`low|medium|high|xhigh|max`).
    pub fn resolve_for_effort(&self, effort_key: &str) -> String {
        if self.effort_variants.is_empty() {
            return self.value.clone();
        }
        let wanted = effort_key.trim().to_ascii_lowercase();
        if let Some((_, raw)) = self.effort_variants.iter().find(|(lvl, _)| lvl == &wanted) {
            return raw.clone();
        }
        for fb in ["high", "medium", "xhigh", "low", "max"] {
            if let Some((_, raw)) = self.effort_variants.iter().find(|(lvl, _)| lvl == fb) {
                return raw.clone();
            }
        }
        self.effort_variants
            .first()
            .map(|(_, raw)| raw.clone())
            .unwrap_or_else(|| self.value.clone())
    }
}

/// Parses explicit backend reasoning-effort options and `fast` capability from a `/memory/agents`
/// model entry (supports both `settings: [{ id, options }]` and direct `efforts: [...]`).
fn parse_model_effort_settings(m: &Value) -> (Vec<String>, bool) {
    let mut efforts = Vec::new();
    let mut supports_fast = m.get("supportsFast").and_then(Value::as_bool).unwrap_or(false)
        || m.get("supports_fast").and_then(Value::as_bool).unwrap_or(false);

    if let Some(arr) = m
        .get("efforts")
        .or_else(|| m.get("supportedEfforts"))
        .or_else(|| m.get("supported_efforts"))
        .and_then(Value::as_array)
    {
        for item in arr {
            if let Some(s) = item.as_str() {
                efforts.push(s.trim().to_ascii_lowercase());
            }
        }
    }

    if let Some(settings) = m.get("settings").and_then(Value::as_array) {
        for setting in settings {
            let sid = setting
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            if matches!(sid.as_str(), "fast" | "fastmode" | "fast_mode" | "speed") {
                supports_fast = true;
            }
            if matches!(sid.as_str(), "effort" | "reasoningeffort" | "reasoning_effort")
                && let Some(opts) = setting.get("options").and_then(Value::as_array)
            {
                for opt in opts {
                    let val = opt
                        .get("value")
                        .or_else(|| opt.get("id"))
                        .and_then(Value::as_str)
                        .or_else(|| opt.as_str());
                    if let Some(v) = val {
                        let k = v.trim().to_ascii_lowercase();
                        if !k.is_empty() && !efforts.contains(&k) {
                            efforts.push(k);
                        }
                    }
                }
            }
        }
    }
    (efforts, supports_fast)
}

fn strip_effort_suffix_from_label(label: &str) -> Option<(String, String)> {
    let trimmed = label.trim();
    let stripped = trimmed.strip_suffix(')')?;
    let open = stripped.rfind('(')?;
    let level = stripped[open + 1..].trim().to_ascii_lowercase();
    if matches!(level.as_str(), "low" | "medium" | "high" | "xhigh" | "max") {
        let base = stripped[..open].trim();
        if !base.is_empty() {
            return Some((base.to_string(), level));
        }
    }
    None
}

fn strip_effort_suffix_from_value(value: &str) -> Option<(String, String)> {
    let trimmed = value.trim();
    if let Some((base, lvl)) = strip_effort_suffix_from_label(trimmed) {
        return Some((base, lvl));
    }
    for lvl in ["xhigh", "medium", "high", "low", "max"] {
        let suffix = format!("-{lvl}");
        if trimmed.len() > suffix.len()
            && trimmed[trimmed.len() - suffix.len()..].eq_ignore_ascii_case(&suffix)
        {
            let base = trimmed[..trimmed.len() - suffix.len()].trim();
            if !base.is_empty() {
                return Some((base.to_string(), lvl.to_string()));
            }
        }
    }
    None
}

/// Exact 1:1 port of Watchman's `parseAgyModels` grouping (`antigravityText.ts`):
/// collapses per-effort duplicate entries (`Gemini Neon (High)`, `(XHigh)`, `(Medium)`, `(Low)`)
/// into ONE clean model row (`Gemini Neon`) with `effort_variants` preserved for execution.
pub fn collapse_effort_model_variants(models: Vec<AgentModelInfo>) -> Vec<AgentModelInfo> {
    use std::collections::{BTreeMap, BTreeSet};

    let mut groups: BTreeMap<String, (String, Vec<(String, String)>)> = BTreeMap::new();
    for m in &models {
        let parsed = strip_effort_suffix_from_value(&m.value)
            .and_then(|(base_val, v_lvl)| {
                let (base_lbl, l_lvl) = strip_effort_suffix_from_label(&m.label)
                    .unwrap_or_else(|| (m.label.trim().to_string(), v_lvl.clone()));
                if v_lvl == l_lvl {
                    Some((base_val, base_lbl, v_lvl))
                } else {
                    None
                }
            })
            .or_else(|| {
                strip_effort_suffix_from_label(&m.label)
                    .map(|(base_lbl, l_lvl)| (base_lbl.clone(), base_lbl, l_lvl))
            });

        if let Some((base_val, base_lbl, lvl)) = parsed {
            let entry = groups
                .entry(base_val)
                .or_insert_with(|| (base_lbl, Vec::new()));
            if !entry.1.iter().any(|(l, _)| l == &lvl) {
                entry.1.push((lvl, m.value.clone()));
            }
        }
    }
    groups.retain(|_, (_, levels)| levels.len() >= 2);
    if groups.is_empty() {
        return models;
    }

    let mut out = Vec::with_capacity(models.len());
    let mut emitted = BTreeSet::new();
    for m in models {
        let base_key = strip_effort_suffix_from_value(&m.value)
            .map(|(b, _)| b)
            .or_else(|| strip_effort_suffix_from_label(&m.label).map(|(b, _)| b));
        if let Some(ref base) = base_key
            && let Some((base_label, variants)) = groups.get(base)
        {
            if emitted.insert(base.clone()) {
                out.push(AgentModelInfo {
                    value: base.clone(),
                    label: base_label.clone(),
                    effort_variants: variants.clone(),
                    supported_efforts: variants.iter().map(|(l, _)| l.clone()).collect(),
                    supports_fast: m.supports_fast,
                });
            }
            continue;
        }
        out.push(m);
    }
    out
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentProviderInfo {
    pub name: String,
    pub label: String,
    pub installed: bool,
    pub is_api: bool,
    pub models: Vec<AgentModelInfo>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LiveSessionEntry {
    pub category: String,
    pub line: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LiveSessionInfo {
    pub id: String,
    pub project: String,
    pub workspace: String,
    pub title: String,
    pub touched_secs: i64,
    pub entries: Vec<LiveSessionEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LiveChatMessage {
    pub role: String,
    pub text: String,
    pub at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LiveConversation {
    pub id: String,
    pub title: String,
    pub turns: usize,
    pub last_at_ms: i64,
    pub messages: Vec<LiveChatMessage>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitFileChange {
    pub path: String,
    pub status: String,
    pub additions: u32,
    pub deletions: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectFileEntry {
    pub rel_path: String,
    pub name: String,
    pub is_dir: bool,
    pub ext: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EmailAccountInfo {
    pub provider: String,
    pub address: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EmailSummary {
    pub id: String,
    pub folder: String,
    pub provider: String,
    pub account: String,
    pub from: String,
    pub to: String,
    pub subject: String,
    pub preview: String,
    pub body_html: String,
    pub body_text: String,
    pub timestamp: String,
    pub unread: bool,
    pub status: String,
    pub card_id: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LeadSummary {
    pub id: String,
    pub name: String,
    pub role: String,
    pub company: String,
    pub email: String,
    pub website: String,
    pub status: String,
    pub graph_synced: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingApproval {
    pub token: String,
    pub title: String,
    pub detail: String,
    pub project: String,
}

#[derive(Clone, Debug, Default)]
pub struct EngineSnapshot {
    pub inmem: ServiceStatus,
    pub inagent: ServiceStatus,
    pub projects: Vec<ProjectItem>,
    pub agents: Vec<AgentProviderInfo>,
    pub active_cli: Option<String>,
    pub active_cli_model: String,
    pub proxy_level: Option<u8>,
    pub sessions: Vec<LiveSessionInfo>,
    pub user_chats: Vec<LiveConversation>,
    pub project_files: Vec<ProjectFileEntry>,
    pub git_changes: Vec<GitFileChange>,
    pub pending_approvals: Vec<PendingApproval>,
    pub emails: Vec<EmailSummary>,
    pub email_accounts: Vec<EmailAccountInfo>,
    pub leads: Vec<LeadSummary>,
    pub memory_count: usize,
    pub graph_nodes: usize,
}

#[derive(Clone, Debug)]
pub struct ChatReply {
    pub text: String,
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

fn run_git(cwd: &str, args: &[&str]) -> Option<String> {
    if cwd.is_empty() || !Path::new(cwd).exists() {
        return None;
    }
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Real Git branch, local branch list, and modified file diff stats for `cwd`.
pub fn inspect_git(cwd: &str) -> (String, Vec<String>, Vec<GitFileChange>) {
    let branch = run_git(cwd, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "no-git".into());

    let branches: Vec<String> = run_git(cwd, &["branch", "--format=%(refname:short)"])
        .map(|s| {
            s.lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();

    let mut numstat: std::collections::HashMap<String, (u32, u32)> =
        std::collections::HashMap::new();
    if let Some(raw) = run_git(cwd, &["diff", "--numstat", "HEAD"]) {
        for line in raw.lines() {
            let mut parts = line.split('\t');
            let add = parts.next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
            let del = parts.next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
            if let Some(path) = parts.next() {
                numstat.insert(path.trim().to_string(), (add, del));
            }
        }
    }

    let mut changes = Vec::new();
    if let Some(raw) = run_git(cwd, &["status", "--porcelain"]) {
        for line in raw.lines().take(120) {
            if line.len() < 4 {
                continue;
            }
            let status = line[..2].trim().to_string();
            let path = line[3..].trim().trim_matches('"').to_string();
            let (add, del) = numstat.get(&path).copied().unwrap_or((0, 0));
            changes.push(GitFileChange {
                path,
                status: if status.is_empty() { "M".into() } else { status },
                additions: add,
                deletions: del,
            });
        }
    }

    (branch, branches, changes)
}

/// Real filesystem listing of top-level + 1-level nested source files in `cwd`.
pub fn list_project_files(cwd: &str) -> Vec<ProjectFileEntry> {
    let root = Path::new(cwd);
    if cwd.is_empty() || !root.is_dir() {
        return Vec::new();
    }
    let skip = [".git", "target", "node_modules", ".next", "dist", "build", ".venv"];
    let mut out = Vec::new();
    collect_files(root, root, 0, 2, &skip, &mut out);
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.rel_path.cmp(&b.rel_path)));
    out.truncate(160);
    out
}

fn collect_files(
    root: &Path,
    dir: &Path,
    depth: usize,
    max_depth: usize,
    skip: &[&str],
    out: &mut Vec<ProjectFileEntry>,
) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if skip.contains(&name.as_str()) {
            continue;
        }
        let path = entry.path();
        let is_dir = path.is_dir();
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_string())
            .unwrap_or_default();
        out.push(ProjectFileEntry {
            rel_path: rel,
            name,
            is_dir,
            ext,
        });
        if is_dir && depth < max_depth && out.len() < 160 {
            collect_files(root, &path, depth + 1, max_depth, skip, out);
        }
    }
}

/// Poll ALL real live data from `inmem :9180`, `inagent :9186`, and real local Git/FS
/// for `active_cwd` (or first registered project). Zero mock data is ever fabricated.
pub fn poll_snapshot(active_cwd: Option<&str>) -> EngineSnapshot {
    let client = client_with_timeout(2_500);
    let inagent_client = client_with_timeout(600);
    let agents_client = client_with_timeout(15_000);
    let tok = read_owner_token();
    let tok_ref = tok.as_deref();

    let inmem = probe_inmem(&client, tok_ref);
    let inagent = probe_inagent(&inagent_client, tok_ref);

    let mut projects = Vec::new();
    let mut agents = Vec::new();
    let mut active_cli = None;
    let mut active_cli_model = String::new();
    let mut proxy_level = None;
    let mut sessions = Vec::new();
    let mut user_chats = Vec::new();
    let mut pending_approvals = Vec::new();
    let mut memory_count = 0usize;
    let mut graph_nodes = 0usize;

    if inmem.online {
        let proj_val = get_json(&client, &engine_api::settings::registry_projects(), tok_ref)
            .or_else(|_| get_json(&client, &engine_api::settings::projects(), tok_ref));
        if let Ok(v) = proj_val {
            let list = v
                .get("projects")
                .and_then(Value::as_array)
                .or_else(|| v.as_array());
            if let Some(arr) = list {
                for item in arr {
                    if projects.len() >= 64 {
                        break;
                    }
                    if item.get("retired").and_then(Value::as_bool) == Some(true) {
                        continue;
                    }
                    let id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let path = item
                        .get("root")
                        .or_else(|| item.get("path"))
                        .or_else(|| item.get("root_path"))
                        .or_else(|| item.get("folder"))
                        .or_else(|| item.get("cwd"))
                        .or_else(|| item.get("dir"))
                        .and_then(Value::as_str)
                        .or_else(|| {
                            item.get("roots")
                                .and_then(Value::as_array)
                                .and_then(|r| r.first())
                                .and_then(Value::as_str)
                        })
                        .or_else(|| {
                            item.get("folders")
                                .and_then(Value::as_array)
                                .and_then(|f| f.first())
                                .and_then(Value::as_str)
                        })
                        .or_else(|| {
                            item.get("checkouts")
                                .and_then(Value::as_array)
                                .and_then(|c| c.first())
                                .and_then(|c| c.get("root").or_else(|| c.get("path")))
                                .and_then(Value::as_str)
                        })
                        .unwrap_or("")
                        .to_string();
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .or_else(|| {
                            path.rsplit(['\\', '/'])
                                .next()
                                .filter(|s| !s.is_empty())
                                .map(String::from)
                        })
                        .unwrap_or_else(|| id.clone());
                    if !name.is_empty() && !path.is_empty() {
                        let (branch, branches, changes) = inspect_git(&path);
                        let additions: u32 = changes.iter().map(|c| c.additions).sum();
                        let deletions: u32 = changes.iter().map(|c| c.deletions).sum();
                        projects.push(ProjectItem {
                            id: if id.is_empty() { name.clone() } else { id },
                            name,
                            path,
                            branch,
                            branches,
                            pinned: item.get("pinned").and_then(Value::as_bool).unwrap_or(false),
                            additions,
                            deletions,
                        });
                    }
                }
            }
        }

        if let Ok(v) = get_json(&agents_client, &engine_api::settings::agents(), tok_ref)
            && let Some(arr) = v.get("agents").and_then(Value::as_array)
        {
            for item in arr {
                let name = item.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                if name.is_empty() {
                    continue;
                }
                let label = item
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or(&name)
                    .to_string();
                let installed = item.get("installed").and_then(Value::as_bool).unwrap_or(false);
                let is_api = item.get("api").and_then(Value::as_bool).unwrap_or(false)
                    || name.starts_with("api:");
                let mut models = Vec::new();
                if let Some(m_arr) = item.get("models").and_then(Value::as_array) {
                    for m in m_arr {
                        let value = m
                            .get("value")
                            .or_else(|| m.get("id"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let mlabel = m
                            .get("label")
                            .and_then(Value::as_str)
                            .unwrap_or(&value)
                            .to_string();
                        if !value.is_empty() {
                            let (supported_efforts, supports_fast) = parse_model_effort_settings(m);
                            models.push(AgentModelInfo {
                                value,
                                label: mlabel,
                                effort_variants: Vec::new(),
                                supported_efforts,
                                supports_fast,
                            });
                        }
                    }
                }
                let models = collapse_effort_model_variants(models);
                agents.push(AgentProviderInfo {
                    name,
                    label,
                    installed,
                    is_api,
                    models,
                });
            }
        }

        if !agents.iter().any(|a| normalize_provider_id(&a.name) == "grok")
            && let Some((_, grok_models)) = fetch_grok_cli_models()
        {
            agents.push(AgentProviderInfo {
                name: "grok".into(),
                label: "Grok Build".into(),
                installed: true,
                is_api: false,
                models: collapse_effort_model_variants(
                    grok_models
                        .into_iter()
                        .map(|(value, label)| AgentModelInfo {
                            value,
                            label,
                            effort_variants: Vec::new(),
                            supported_efforts: Vec::new(),
                            supports_fast: false,
                        })
                        .collect(),
                ),
            });
        }

        if let Ok(v) = get_json(&client, &engine_api::settings::active_cli(), tok_ref) {
            active_cli = v
                .get("cli")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            active_cli_model = v
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_string();
        }

        let target_cwd = active_cwd
            .filter(|s| !s.is_empty())
            .map(String::from)
            .or_else(|| projects.first().map(|p| p.path.clone()).filter(|p| !p.is_empty()));

        if let Some(ref cwd) = target_cwd {
            let url = engine_api::owner::proxy_authority_get(cwd);
            if let Ok(v) = get_json(&client, &url, tok_ref) {
                proxy_level = v
                    .get("level")
                    .or_else(|| v.get("effective_level"))
                    .and_then(Value::as_u64)
                    .map(|n| (n as u8).min(3));
            }

            let sess_url = engine_api::memory::sessions(cwd, 25);
            if let Ok(v) = get_json(&client, &sess_url, tok_ref)
                && let Some(arr) = v.get("sessions").and_then(Value::as_array)
            {
                for item in arr {
                    let id = item
                        .get("agent_session")
                        .or_else(|| item.get("id"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let title = item
                        .get("title")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&id)
                        .to_string();
                    let entries = item
                        .get("entries")
                        .and_then(Value::as_array)
                        .map(|ea| {
                            ea.iter()
                                .filter_map(|e| {
                                    Some(LiveSessionEntry {
                                        category: e
                                            .get("category")
                                            .and_then(Value::as_str)
                                            .unwrap_or("State")
                                            .to_string(),
                                        line: e.get("line").and_then(Value::as_str)?.to_string(),
                                    })
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    if !id.is_empty() {
                        sessions.push(LiveSessionInfo {
                            id,
                            project: item
                                .get("project")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            workspace: item
                                .get("workspace")
                                .and_then(Value::as_str)
                                .unwrap_or(cwd)
                                .to_string(),
                            title,
                            touched_secs: item.get("touched").and_then(Value::as_i64).unwrap_or(0),
                            entries,
                        });
                    }
                }
            }
        }

        if let Ok(v) = get_json(&client, &engine_api::user_chat::list(20), tok_ref)
            && let Some(arr) = v.get("conversations").and_then(Value::as_array)
        {
            for item in arr.iter().take(15) {
                let id = item
                    .get("session_id")
                    .or_else(|| item.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if id.is_empty() {
                    continue;
                }
                user_chats.push(LiveConversation {
                    id: id.clone(),
                    title: item
                        .get("title")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&id)
                        .to_string(),
                    turns: item.get("turns").and_then(Value::as_u64).unwrap_or(0) as usize,
                    last_at_ms: item.get("last_at_ms").and_then(Value::as_i64).unwrap_or(0),
                    messages: Vec::new(),
                });
            }
        }

        if let Ok(v) = get_json(&client, &engine_api::owner::pending(), tok_ref)
            && let Some(arr) = v
                .get("pending")
                .or_else(|| v.get("cards"))
                .and_then(Value::as_array)
        {
            for item in arr.iter().take(10) {
                if let Some(token) = item.get("token").and_then(Value::as_str) {
                    pending_approvals.push(PendingApproval {
                        token: token.to_string(),
                        title: item
                            .get("title")
                            .or_else(|| item.get("tool"))
                            .and_then(Value::as_str)
                            .unwrap_or("Approval required")
                            .to_string(),
                        detail: item
                            .get("summary")
                            .or_else(|| item.get("command"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        project: item
                            .get("project")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                    });
                }
            }
        }

        // Derive memory/graph counts from real existing endpoints (`health` + polled items)
        // without hitting the non-existent `/v1/memory/stats` route.
        if let Ok(v) = get_json(&client, &engine_api::memory::health(), tok_ref) {
            memory_count = v
                .get("total_memories")
                .or_else(|| v.get("memories"))
                .or_else(|| v.get("messages"))
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            graph_nodes = v
                .get("graph_nodes")
                .or_else(|| v.get("nodes"))
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
        }
        if memory_count == 0 {
            let sess_entries: usize = sessions.iter().map(|s| s.entries.len().max(1)).sum();
            let chat_turns: usize = user_chats.iter().map(|c| c.turns.max(1)).sum();
            memory_count = sess_entries + chat_turns;
        }
        if graph_nodes == 0 {
            graph_nodes = projects.len() + sessions.len() + user_chats.len();
        }
    }

    // Never invent a fake project from `std::env::current_dir()` when `inmem` is online
    // and the owner intentionally removed all projects (0 projects must stay 0!).
    let inspect_path = active_cwd
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| projects.first().map(|p| p.path.clone()))
        .unwrap_or_default();

    let (_, _, git_changes) = inspect_git(&inspect_path);
    let project_files = list_project_files(&inspect_path);

    let mut emails = Vec::new();
    let mut email_accounts = Vec::new();
    let mut leads = Vec::new();

    if inagent.online {
        if let Ok((all_emails, accounts)) = crate::agent_email::fetch_email_mailbox_live() {
            emails = all_emails;
            email_accounts = accounts;
        }
        if let Ok(v) = get_json(
            &client,
            &engine_api::inagent::outreach_dna(),
            tok_ref,
        ) && let Some(arr) = v
            .get("leads")
            .or_else(|| v.get("prospects"))
            .and_then(Value::as_array)
        {
            for item in arr.iter().take(30) {
                leads.push(LeadSummary {
                    id: item.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
                    name: item.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                    role: item.get("role").and_then(Value::as_str).unwrap_or("").to_string(),
                    company: item.get("company").and_then(Value::as_str).unwrap_or("").to_string(),
                    email: item.get("email").and_then(Value::as_str).unwrap_or("").to_string(),
                    website: item.get("website").and_then(Value::as_str).unwrap_or("").to_string(),
                    status: item.get("status").and_then(Value::as_str).unwrap_or("").to_string(),
                    graph_synced: item.get("graph_node_id").and_then(Value::as_str).is_some(),
                });
            }
        }
    }

    EngineSnapshot {
        inmem,
        inagent,
        projects,
        agents,
        active_cli,
        active_cli_model,
        proxy_level,
        sessions,
        user_chats,
        project_files,
        git_changes,
        pending_approvals,
        emails,
        email_accounts,
        leads,
        memory_count,
        graph_nodes,
    }
}

/// Persist Proxy Authority level (0..=3) directly to `inmem`.
pub fn set_proxy_authority(project: &str, level: u8) -> Result<u8, String> {
    let client = client_with_timeout(2000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::owner::proxy_authority_set(),
        json!({ "project": project, "level": level.min(3) }),
        tok.as_deref(),
    )?;
    Ok(v.get("level")
        .and_then(Value::as_u64)
        .map(|n| (n as u8).min(3))
        .unwrap_or(level.min(3)))
}

/// Persist Active CLI (and optional active model for Incode/API route resolution) directly to `inmem`.
pub fn set_active_cli_with_model(cli: &str, model: Option<&str>) -> Result<(), String> {
    let client = client_with_timeout(2000);
    let tok = read_owner_token();
    let clean_model = model.map(str::trim).filter(|m| !m.is_empty());
    let body = match clean_model {
        Some(m) => json!({ "cli": cli, "model": m }),
        None => json!({ "cli": cli, "model": Value::Null }),
    };
    post_json(
        &client,
        &engine_api::settings::active_cli(),
        body,
        tok.as_deref(),
    )?;
    Ok(())
}

/// Persist Active CLI directly to `inmem` (backward-compatible wrapper).
pub fn set_active_cli(cli: &str) -> Result<(), String> {
    set_active_cli_with_model(cli, None)
}

/// Topic: api chat routing
/// Unwraps Watchman's routed API model syntax (`incode:<route>::<model>` / `api:<route>::<model>`)
/// into the concrete `(provider_route, model_id)` pair expected by `inmem`'s `/v1/memory/agents/incode/chat`
/// so Multi-Key API Pool providers (`gemini`, `zai`, `openrouter`, etc.) execute instead of 404ing on `"incode"`.
pub fn unwrap_api_chat_target(agent: &str, model: &str) -> (String, String) {
    let ag = agent.trim();
    let raw_model = model.trim();
    let stripped = raw_model
        .strip_prefix("incode:")
        .or_else(|| raw_model.strip_prefix("api:"))
        .unwrap_or(raw_model);
    let has_prefix = stripped.len() != raw_model.len();
    let is_wrapper = ag.is_empty()
        || ag.eq_ignore_ascii_case("incode")
        || ag.eq_ignore_ascii_case("api");
    if (has_prefix || is_wrapper)
        && let Some((route, tail)) = stripped.split_once("::")
    {
        let r = route.trim();
        let m = tail.trim();
        if !r.is_empty() && !m.is_empty() {
            return (r.to_string(), m.to_string());
        }
    }
    if let Some(stripped_ag) = ag.strip_prefix("api:") {
        let r = stripped_ag.trim();
        if !r.is_empty() {
            return (r.to_string(), stripped.to_string());
        }
    }
    (ag.to_string(), raw_model.to_string())
}

/// Topic: api chat routing
/// Send a real chat/session message via `inmem`'s incode chat endpoint, unwrapping routed
/// `incode:<route>::<model>` targets so Multi-Key API Pool keys execute cleanly.
pub fn send_engine_chat(
    agent: &str,
    model: &str,
    messages: &[(String, String)],
) -> Result<ChatReply, String> {
    let started = std::time::Instant::now();
    let (resolved_agent, resolved_model) = unwrap_api_chat_target(agent, model);
    let agent = resolved_agent.as_str();
    let model = resolved_model.as_str();
    let client = client_with_timeout(60_000);
    let tok = read_owner_token();
    let last_user_prompt = messages
        .iter()
        .rev()
        .find(|(r, _)| r == "user")
        .map(|(_, c)| c.as_str())
        .unwrap_or("");
    let msgs: Vec<Value> = messages
        .iter()
        .map(|(role, content)| json!({ "role": role, "content": content }))
        .collect();
    let res = post_json(
        &client,
        &engine_api::settings::api_chat(),
        json!({
            "agent": agent,
            "model": model,
            "messages": msgs,
        }),
        tok.as_deref(),
    );
    let latency_us = started.elapsed().as_micros().min(u64::MAX as u128) as u64;
    let v = match res {
        Ok(v) => v,
        Err(err) => {
            crate::agents::record_auto_task_benchmark(
                "chat",
                agent,
                model,
                last_user_prompt,
                "fail",
                latency_us / 1_000,
                0,
                0,
                0,
                0.0,
            );
            return Err(err);
        }
    };
    let text = v
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let reply_model = v
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or(model)
        .to_string();
    let input_tokens = v
        .get("usage")
        .and_then(|u| u.get("input"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output_tokens = v
        .get("usage")
        .and_then(|u| u.get("output"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    crate::agents::record_metric_sample(crate::agents::MetricSample {
        at_ms: crate::current_unix_ms(),
        kind: "chat_turn".into(),
        name: format!("{agent}/{reply_model}"),
        latency_us,
        input_tokens,
        output_tokens,
        ok: true,
    });
    crate::agents::record_auto_task_benchmark(
        "chat",
        agent,
        &reply_model,
        last_user_prompt,
        "pass",
        latency_us / 1_000,
        input_tokens,
        0,
        output_tokens,
        0.0,
    );
    Ok(ChatReply {
        text,
        model: reply_model,
        input_tokens,
        output_tokens,
    })
}

#[cfg(test)]
mod tests {
    use super::unwrap_api_chat_target;

    /// Topic: tests
    /// Verifies `send_engine_chat` unwraps `incode:<route>::<model>` into concrete pool targets.
    #[test]
    fn unwraps_incode_api_pool_chat_targets() {
        assert_eq!(
            unwrap_api_chat_target("incode", "incode:zai::glm-5.3-flash"),
            ("zai".into(), "glm-5.3-flash".into())
        );
        assert_eq!(
            unwrap_api_chat_target("incode", "incode:gemini::gemini-2.5-flash"),
            ("gemini".into(), "gemini-2.5-flash".into())
        );
        assert_eq!(
            unwrap_api_chat_target("api:openrouter", "deepseek/r1:free"),
            ("openrouter".into(), "deepseek/r1:free".into())
        );
        assert_eq!(
            unwrap_api_chat_target("claude", "claude-sonnet-4-6"),
            ("claude".into(), "claude-sonnet-4-6".into())
        );
    }
}
