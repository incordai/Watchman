//! Exact 1:1 Rust backend for Settings › Inbox (`InboxSettings.tsx`, `GithubConnect.tsx`,
//! `JiraSettings.tsx`, `LinearSettings.tsx`, `ProjectNotificationSettings.tsx`),
//! plus Connectors ↔ Inbox GitHub account synchronization.
//! Zero mocks; all engine URLs come from `engine_api::github`.

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::engine_api;
use crate::http::{b64_encode, client_with_timeout, get_json, post_json, read_owner_token};
use crate::integrations::connector_ops::{dedupe_connectors, fetch_oauth_statuses};
use crate::integrations::connectors::load_connectors;
use crate::integrations::vault::{vault_delete, vault_get, vault_set};
use crate::projects::prefs::watchman_data_dir;

const INBOX_VAULT_SCOPE: &str = "inbox_trackers";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GithubDeviceCode {
    pub user_code: String,
    pub verification_uri: String,
    pub interval: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InboxGithubAccountStatus {
    pub connected: bool,
    pub login: Option<String>,
    /// `"engine"` | `"connector"` | `"gh_cli"` | `"env"` | `""`
    pub source: String,
    pub client_id_set: bool,
    pub install_url: Option<String>,
    pub signin: Option<GithubDeviceCode>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GithubCliStatus {
    pub installed: bool,
    pub connected: bool,
    pub login: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenTrackerStatus {
    pub connected: bool,
    pub url: String,
    pub account_hint: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct JiraAccountStatus {
    pub connected: bool,
    pub site: String,
    pub email: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct JiraProjectItem {
    pub id: String,
    pub key: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinearTeamItem {
    pub id: String,
    pub key: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InboxTrackerHiddenPrefs {
    pub hidden_jira_project_ids: Vec<String>,
    pub hidden_linear_team_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectNotificationRule {
    pub muted: bool,
    pub disabled_categories: Vec<String>,
}

pub const NOTIFICATION_CATEGORY_SPECS: &[(&str, &str)] = &[
    ("sessionComplete", "Session completed"),
    ("waitingForInput", "Waiting for input"),
    ("agentErrors", "Agent errors"),
    ("pullRequests", "Pull requests"),
    ("issues", "Issues"),
    ("ciChecks", "CI checks"),
];

fn data_root() -> PathBuf {
    watchman_data_dir().unwrap_or_else(|| std::env::temp_dir().join("watchman"))
}

fn tracker_prefs_path() -> PathBuf {
    data_root().join("inbox-tracker-prefs.json")
}

fn project_notifs_path() -> PathBuf {
    data_root().join("project-notifications.json")
}

pub fn load_inbox_tracker_hidden_prefs() -> InboxTrackerHiddenPrefs {
    fs::read_to_string(tracker_prefs_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_inbox_tracker_hidden_prefs(prefs: &InboxTrackerHiddenPrefs) -> Result<(), String> {
    let p = tracker_prefs_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
    fs::write(&p, body).map_err(|e| e.to_string())
}

pub fn load_project_notification_rules() -> BTreeMap<String, ProjectNotificationRule> {
    fs::read_to_string(project_notifs_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_project_notification_rules(
    rules: &BTreeMap<String, ProjectNotificationRule>,
) -> Result<(), String> {
    let p = project_notifs_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(rules).map_err(|e| e.to_string())?;
    fs::write(&p, body).map_err(|e| e.to_string())
}

fn fetch_github_login_from_token(token: &str) -> Option<String> {
    let tok = token.trim();
    if tok.is_empty() {
        return None;
    }
    let client = client_with_timeout(5_000);
    let mut resp = client
        .get("https://api.github.com/user")
        .header("Authorization", &format!("Bearer {tok}"))
        .header("User-Agent", "Incord-Watchman")
        .header("Accept", "application/vnd.github+json")
        .call()
        .ok()?;
    if resp.status().as_u16() >= 400 {
        return None;
    }
    let v = resp.body_mut().read_json::<Value>().ok()?;
    v.get("login")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Probes local `gh` CLI installation & authentication status (`GithubSettings` in `InboxSettings.tsx`).
pub fn probe_github_cli_live() -> GithubCliStatus {
    let run_gh = |args: &[&str]| -> Option<std::process::Output> {
        let mut cmd = Command::new("gh");
        cmd.args(args).stdin(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        cmd.output().ok()
    };

    let Some(ver) = run_gh(&["--version"]) else {
        return GithubCliStatus {
            installed: false,
            connected: false,
            login: None,
            error: None,
        };
    };
    if !ver.status.success() {
        return GithubCliStatus {
            installed: false,
            connected: false,
            login: None,
            error: None,
        };
    }

    let Some(auth) = run_gh(&["auth", "status"]) else {
        return GithubCliStatus {
            installed: true,
            connected: false,
            login: None,
            error: Some("Could not run gh auth status.".into()),
        };
    };
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&auth.stdout),
        String::from_utf8_lossy(&auth.stderr)
    );
    let login = combined
        .lines()
        .find_map(|line| {
            let low = line.to_ascii_lowercase();
            if let Some(idx) = low.find("account ") {
                let after = &line[idx + "account ".len()..];
                after
                    .split_whitespace()
                    .next()
                    .map(|s| s.trim_matches(|c| c == '(' || c == ')' || c == ',').to_string())
            } else {
                None
            }
        });
    GithubCliStatus {
        installed: true,
        connected: auth.status.success(),
        login,
        error: None,
    }
}

/// Unified GitHub status for Settings › Inbox › GitHub (`GithubConnect.tsx` 1:1):
/// Checks:
/// 1. Local Incord engine (`GET engine_api::github::status()`)
/// 2. Watchman Connectors (One-Click GitHub OAuth + saved GitHub PAT connector in Vault)
/// 3. Local `gh` CLI fallback
///
/// So if GitHub is connected in Connectors, Inbox › GitHub displays that EXACT same account!
pub fn fetch_inbox_github_status_live() -> InboxGithubAccountStatus {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let mut out = InboxGithubAccountStatus::default();

    if let Ok(v) = get_json(&client, &engine_api::github::status(), tok.as_deref()) {
        out.connected = v.get("connected").and_then(Value::as_bool).unwrap_or(false);
        out.login = v
            .get("login")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(String::from);
        out.source = v
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        out.client_id_set = v
            .get("client_id_set")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        out.install_url = v
            .get("install_url")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(String::from);
        out.error = v
            .get("error")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(String::from);
        if let Some(si) = v.get("signin").and_then(Value::as_object) {
            let uc = si
                .get("user_code")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if !uc.is_empty() {
                out.signin = Some(GithubDeviceCode {
                    user_code: uc,
                    verification_uri: si
                        .get("verification_uri")
                        .and_then(Value::as_str)
                        .unwrap_or("https://github.com/login/device")
                        .to_string(),
                    interval: si.get("interval").and_then(Value::as_u64).unwrap_or(5),
                });
            }
        }
    }

    if out.connected {
        return out;
    }

    // 2. Check Connectors One-Click GitHub OAuth
    let oauths = fetch_oauth_statuses();
    if let Some(oauth) = oauths
        .into_iter()
        .find(|o| o.provider.eq_ignore_ascii_case("github") && o.connected)
    {
        out.connected = true;
        out.login = oauth.account_label.filter(|s| !s.is_empty());
        out.source = "connector".into();
        return out;
    }

    // 3. Check Connectors saved GitHub PAT connector or Vault `GITHUB_TOKEN`
    let conns = dedupe_connectors(load_connectors().connectors);
    if let Some(gh_conn) = conns
        .into_iter()
        .find(|c| c.kind.eq_ignore_ascii_case("github"))
    {
        let token = vault_get(&gh_conn.id, "GITHUB_TOKEN")
            .ok()
            .flatten()
            .or_else(|| vault_get(INBOX_VAULT_SCOPE, "GITHUB_TOKEN").ok().flatten());
        let login = token
            .as_deref()
            .and_then(fetch_github_login_from_token)
            .or_else(|| {
                gh_conn
                    .settings
                    .get("account")
                    .or_else(|| gh_conn.settings.get("login"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
            })
            .or_else(|| Some(gh_conn.label.clone()));
        out.connected = true;
        out.login = login;
        out.source = "connector".into();
        return out;
    }

    if let Ok(Some(tok_val)) = vault_get(INBOX_VAULT_SCOPE, "GITHUB_TOKEN")
        && !tok_val.trim().is_empty() {
            out.connected = true;
            out.login = fetch_github_login_from_token(&tok_val);
            out.source = "connector".into();
            return out;
        }

    // 4. Fallback to authenticated `gh` CLI
    let cli = probe_github_cli_live();
    if cli.connected {
        out.connected = true;
        out.login = cli.login;
        out.source = "gh_cli".into();
    }

    out
}

pub fn start_github_device_signin_live() -> Result<GithubDeviceCode, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let v = post_json(&client, &engine_api::github::start(), json!({}), tok.as_deref())?;
    let user_code = v
        .get("user_code")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if user_code.is_empty() {
        return Err("Engine did not return a GitHub device code.".into());
    }
    Ok(GithubDeviceCode {
        user_code,
        verification_uri: v
            .get("verification_uri")
            .and_then(Value::as_str)
            .unwrap_or("https://github.com/login/device")
            .to_string(),
        interval: v.get("interval").and_then(Value::as_u64).unwrap_or(5),
    })
}

pub fn poll_github_device_signin_live() -> Result<String, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let v = post_json(&client, &engine_api::github::poll(), json!({}), tok.as_deref())?;
    Ok(v.get("status")
        .and_then(Value::as_str)
        .unwrap_or("pending")
        .to_string())
}

pub fn save_inbox_github_token_live(token: &str) -> Result<String, String> {
    let clean = token.trim();
    if clean.is_empty() {
        return Err("Enter a GitHub personal access token.".into());
    }
    // Verify against GitHub API live before storing
    let login = fetch_github_login_from_token(clean)
        .ok_or_else(|| "GitHub rejected that token. Check scopes and try again.".to_string())?;
    // Push to local engine if online, and always save in local Vault
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let _ = post_json(
        &client,
        &engine_api::github::token(),
        json!({ "token": clean }),
        tok.as_deref(),
    );
    vault_set(INBOX_VAULT_SCOPE, "GITHUB_TOKEN", clean)?;
    Ok(login)
}

pub fn disconnect_inbox_github_live() -> Result<(), String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let _ = post_json(
        &client,
        &engine_api::github::disconnect(),
        json!({}),
        tok.as_deref(),
    );
    let _ = vault_delete(INBOX_VAULT_SCOPE, "GITHUB_TOKEN");
    Ok(())
}

/* ── GitLab (Vault + Live REST v4 verification) ───────────────────────────── */

pub fn gitlab_settings_status() -> TokenTrackerStatus {
    let url = vault_get(INBOX_VAULT_SCOPE, "GITLAB_URL")
        .ok()
        .flatten()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "https://gitlab.com".into());
    let has_tok = vault_get(INBOX_VAULT_SCOPE, "GITLAB_TOKEN")
        .ok()
        .flatten()
        .is_some_and(|s| !s.trim().is_empty());
    let hint = vault_get(INBOX_VAULT_SCOPE, "GITLAB_USER").ok().flatten();
    TokenTrackerStatus {
        connected: has_tok,
        url,
        account_hint: hint,
    }
}

pub fn save_gitlab_settings_live(url: &str, token: &str) -> Result<TokenTrackerStatus, String> {
    let base = url.trim().trim_end_matches('/');
    let tok = token.trim();
    if !base.starts_with("https://") {
        return Err("GitLab URL must start with https://".into());
    }
    if tok.is_empty() {
        return Err("GitLab access token is required.".into());
    }
    let client = client_with_timeout(8_000);
    let mut resp = client
        .get(&format!("{base}/api/v4/user"))
        .header("PRIVATE-TOKEN", tok)
        .call()
        .map_err(|e| format!("Could not reach GitLab: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitLab rejected token (HTTP {}).", resp.status().as_u16()));
    }
    let v = resp.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    let user = v
        .get("username")
        .and_then(Value::as_str)
        .map(|u| format!("@{u}"));
    vault_set(INBOX_VAULT_SCOPE, "GITLAB_URL", base)?;
    vault_set(INBOX_VAULT_SCOPE, "GITLAB_TOKEN", tok)?;
    if let Some(ref u) = user {
        let _ = vault_set(INBOX_VAULT_SCOPE, "GITLAB_USER", u);
    }
    Ok(TokenTrackerStatus {
        connected: true,
        url: base.to_string(),
        account_hint: user,
    })
}

pub fn disconnect_gitlab_settings() -> TokenTrackerStatus {
    let _ = vault_delete(INBOX_VAULT_SCOPE, "GITLAB_TOKEN");
    let _ = vault_delete(INBOX_VAULT_SCOPE, "GITLAB_USER");
    gitlab_settings_status()
}

/* ── Azure DevOps / ADO (Vault + Live REST v7.1 verification) ─────────────── */

pub fn ado_settings_status() -> TokenTrackerStatus {
    let url = vault_get(INBOX_VAULT_SCOPE, "ADO_URL")
        .ok()
        .flatten()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "https://dev.azure.com/myorg".into());
    let has_tok = vault_get(INBOX_VAULT_SCOPE, "ADO_TOKEN")
        .ok()
        .flatten()
        .is_some_and(|s| !s.trim().is_empty());
    TokenTrackerStatus {
        connected: has_tok,
        url,
        account_hint: None,
    }
}

pub fn save_ado_settings_live(url: &str, token: &str) -> Result<TokenTrackerStatus, String> {
    let base = url.trim().trim_end_matches('/');
    let tok = token.trim();
    if !base.starts_with("https://") {
        return Err("Azure DevOps organization URL must start with https://".into());
    }
    if tok.is_empty() {
        return Err("Azure DevOps personal access token is required.".into());
    }
    let basic = b64_encode(format!(":{tok}").as_bytes());
    let client = client_with_timeout(8_000);
    let resp = client
        .get(&format!("{base}/_apis/projects?api-version=7.1"))
        .header("Authorization", &format!("Basic {basic}"))
        .call()
        .map_err(|e| format!("Could not reach Azure DevOps: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Azure DevOps rejected PAT (HTTP {}).", resp.status().as_u16()));
    }
    vault_set(INBOX_VAULT_SCOPE, "ADO_URL", base)?;
    vault_set(INBOX_VAULT_SCOPE, "ADO_TOKEN", tok)?;
    Ok(TokenTrackerStatus {
        connected: true,
        url: base.to_string(),
        account_hint: None,
    })
}

pub fn disconnect_ado_settings() -> TokenTrackerStatus {
    let _ = vault_delete(INBOX_VAULT_SCOPE, "ADO_TOKEN");
    ado_settings_status()
}

/* ── Jira Cloud (Vault + Live REST v3 verification & projects) ────────────── */

fn normalize_jira_site(site: &str) -> String {
    let s = site
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/');
    s.to_string()
}

pub fn jira_settings_status() -> JiraAccountStatus {
    let site = vault_get(INBOX_VAULT_SCOPE, "JIRA_SITE")
        .ok()
        .flatten()
        .unwrap_or_default();
    let email = vault_get(INBOX_VAULT_SCOPE, "JIRA_EMAIL")
        .ok()
        .flatten()
        .unwrap_or_default();
    let has_tok = vault_get(INBOX_VAULT_SCOPE, "JIRA_TOKEN")
        .ok()
        .flatten()
        .is_some_and(|s| !s.trim().is_empty());
    JiraAccountStatus {
        connected: has_tok && !site.is_empty() && !email.is_empty(),
        site,
        email,
    }
}

pub fn save_jira_settings_live(
    site: &str,
    email: &str,
    token: &str,
) -> Result<JiraAccountStatus, String> {
    let clean_site = normalize_jira_site(site);
    let clean_email = email.trim();
    let clean_tok = token.trim();
    if clean_site.is_empty() || clean_email.is_empty() || clean_tok.is_empty() {
        return Err("Jira site, Atlassian email, and API token are all required.".into());
    }
    let basic = b64_encode(format!("{clean_email}:{clean_tok}").as_bytes());
    let client = client_with_timeout(8_000);
    let resp = client
        .get(&format!("https://{clean_site}/rest/api/3/myself"))
        .header("Authorization", &format!("Basic {basic}"))
        .header("Accept", "application/json")
        .call()
        .map_err(|e| format!("Could not reach Jira Cloud: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Jira rejected credentials (HTTP {}).", resp.status().as_u16()));
    }
    vault_set(INBOX_VAULT_SCOPE, "JIRA_SITE", &clean_site)?;
    vault_set(INBOX_VAULT_SCOPE, "JIRA_EMAIL", clean_email)?;
    vault_set(INBOX_VAULT_SCOPE, "JIRA_TOKEN", clean_tok)?;
    Ok(JiraAccountStatus {
        connected: true,
        site: clean_site,
        email: clean_email.to_string(),
    })
}

pub fn list_jira_projects_live() -> Result<Vec<JiraProjectItem>, String> {
    let st = jira_settings_status();
    let tok = vault_get(INBOX_VAULT_SCOPE, "JIRA_TOKEN")?
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Jira is not connected.".to_string())?;
    let basic = b64_encode(format!("{}:{tok}", st.email).as_bytes());
    let client = client_with_timeout(8_000);
    let mut resp = client
        .get(&format!("https://{}/rest/api/3/project/search?maxResults=50", st.site))
        .header("Authorization", &format!("Basic {basic}"))
        .header("Accept", "application/json")
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Jira projects HTTP {}", resp.status().as_u16()));
    }
    let v = resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())?;
    Ok(v.get("values")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|p| JiraProjectItem {
                    id: p.get("id").and_then(Value::as_str).unwrap_or("").into(),
                    key: p.get("key").and_then(Value::as_str).unwrap_or("").into(),
                    name: p.get("name").and_then(Value::as_str).unwrap_or("").into(),
                })
                .filter(|p| !p.id.is_empty())
                .collect()
        })
        .unwrap_or_default())
}

pub fn disconnect_jira_settings() -> JiraAccountStatus {
    let _ = vault_delete(INBOX_VAULT_SCOPE, "JIRA_TOKEN");
    let _ = vault_delete(INBOX_VAULT_SCOPE, "JIRA_SITE");
    let _ = vault_delete(INBOX_VAULT_SCOPE, "JIRA_EMAIL");
    jira_settings_status()
}

/* ── Linear (Vault + Live GraphQL verification & teams) ───────────────────── */

pub fn linear_settings_connected() -> bool {
    vault_get(INBOX_VAULT_SCOPE, "LINEAR_TOKEN")
        .ok()
        .flatten()
        .is_some_and(|s| !s.trim().is_empty())
}

pub fn list_linear_teams_live() -> Result<Vec<LinearTeamItem>, String> {
    let tok = vault_get(INBOX_VAULT_SCOPE, "LINEAR_TOKEN")?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Linear is not connected.".to_string())?;
    fetch_linear_teams_with_token(&tok)
}

fn fetch_linear_teams_with_token(token: &str) -> Result<Vec<LinearTeamItem>, String> {
    let client = client_with_timeout(8_000);
    let mut resp = client
        .post("https://api.linear.app/graphql")
        .header("Authorization", token.trim())
        .send_json(json!({ "query": "query { teams { nodes { id name key } } }" }))
        .map_err(|e| format!("Could not reach Linear: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Linear rejected API key (HTTP {}).", resp.status().as_u16()));
    }
    let v = resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())?;
    if let Some(errs) = v.get("errors").and_then(Value::as_array).filter(|e| !e.is_empty()) {
        let msg = errs[0]
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("Linear API error");
        return Err(msg.to_string());
    }
    Ok(v.pointer("/data/teams/nodes")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|t| LinearTeamItem {
                    id: t.get("id").and_then(Value::as_str).unwrap_or("").into(),
                    key: t.get("key").and_then(Value::as_str).unwrap_or("").into(),
                    name: t.get("name").and_then(Value::as_str).unwrap_or("").into(),
                })
                .filter(|t| !t.id.is_empty())
                .collect()
        })
        .unwrap_or_default())
}

pub fn save_linear_settings_live(token: &str) -> Result<Vec<LinearTeamItem>, String> {
    let clean = token.trim();
    if clean.is_empty() {
        return Err("Linear API key is required.".into());
    }
    let teams = fetch_linear_teams_with_token(clean)?;
    vault_set(INBOX_VAULT_SCOPE, "LINEAR_TOKEN", clean)?;
    Ok(teams)
}

pub fn disconnect_linear_settings() {
    let _ = vault_delete(INBOX_VAULT_SCOPE, "LINEAR_TOKEN");
}

/* ── Archived Projects & Worktrees Cleanup Preferences ────────────────────── */

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArchivedProjectRecord {
    pub path: String,
    pub label: String,
    pub archived_at: u64,
}

fn archived_projects_path() -> PathBuf {
    data_root().join("archived-projects.json")
}

fn worktree_prefs_path() -> PathBuf {
    data_root().join("worktree-settings.json")
}

pub fn load_archived_projects() -> Vec<ArchivedProjectRecord> {
    fs::read_to_string(archived_projects_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_archived_projects(items: &[ArchivedProjectRecord]) -> Result<(), String> {
    let p = archived_projects_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    fs::write(&p, body).map_err(|e| e.to_string())
}

pub fn load_clean_finished_worktrees() -> bool {
    fs::read_to_string(worktree_prefs_path())
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("clean_finished_worktrees").and_then(Value::as_bool))
        .unwrap_or(true)
}

pub fn save_clean_finished_worktrees(enabled: bool) -> Result<(), String> {
    let p = worktree_prefs_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(&json!({ "clean_finished_worktrees": enabled }))
        .map_err(|e| e.to_string())?;
    fs::write(&p, body).map_err(|e| e.to_string())
}

/// Lists local & remote branches for `CreateWorktreeDialog` (`git branch -a`).
pub fn list_git_branches_for_worktree(cwd: &str) -> Vec<String> {
    if cwd.trim().is_empty() {
        return Vec::new();
    }
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .args(["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(out) = cmd.output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.ends_with("/HEAD"))
        .map(String::from)
        .collect()
}

/// Default folder where Watchman creates new worktrees for `cwd` (`<cwd>/.incord/worktrees`).
pub fn default_worktrees_root(cwd: &str) -> String {
    std::path::Path::new(cwd)
        .join(".incord")
        .join("worktrees")
        .to_string_lossy()
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_jira_sites_and_computes_worktree_root() {
        assert_eq!(
            normalize_jira_site("https://acme.atlassian.net/"),
            "acme.atlassian.net"
        );
        let root = default_worktrees_root("D:\\Projects\\Watchman-RUST");
        assert!(root.ends_with("worktrees") && root.contains(".incord"));
    }
}
