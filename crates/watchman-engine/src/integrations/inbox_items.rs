//! Live Unified Inbox items loader (`githubTasks.ts` + `src-tauri/src/projects/fs.rs` 1:1 port):
//! - Fetches live GitHub PRs & Issues using connected GitHub credentials (Engine / Connectors /
//!   Vault PAT / `gh` CLI) across open local Git repos (and `@me` fallback).
//! - Fetches live issues from any connected tracker configured in Settings › Inbox (Linear,
//!   Jira, GitLab, Azure DevOps) using stored Vault credentials.
//!
//! Zero mocks; zero fabricated forms.

#![deny(unsafe_code)]

use std::collections::HashSet;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::http::{b64_encode, client_with_timeout};
use crate::integrations::connectors::load_connectors;
use crate::integrations::inbox_settings::{
    ado_settings_status, fetch_inbox_github_status_live, gitlab_settings_status,
    jira_settings_status, linear_settings_connected,
};
use crate::integrations::trackers::{
    fetch_azure_devops_work_items, fetch_gitlab_issues, fetch_jira_issues, fetch_linear_issues,
};
use crate::integrations::vault::vault_get;
use crate::projects::inspect_project_remote;

const INBOX_VAULT_SCOPE: &str = "inbox_trackers";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InboxWorkItem {
    /// `"github" | "linear" | "jira" | "gitlab" | "azuredevops"`
    pub provider: String,
    /// `"pr" | "issue"`
    pub kind: String,
    pub id: String,
    pub number: i64,
    pub identifier: String,
    pub title: String,
    pub state: String,
    pub draft: bool,
    pub repo: String,
    pub project_path: String,
    pub url: String,
    pub author: String,
    pub updated_at: String,
    pub body: String,
    pub labels: Vec<String>,
    pub base_ref: String,
    pub head_ref: String,
    pub review_decision: String,
}

#[derive(Clone, Debug, Default)]
pub struct InboxLiveSnapshot {
    pub github_connected: bool,
    pub github_login: Option<String>,
    pub linear_connected: bool,
    pub jira_connected: bool,
    pub gitlab_connected: bool,
    pub ado_connected: bool,
    pub items: Vec<InboxWorkItem>,
    pub errors: Vec<(String, String)>,
}

fn find_github_token() -> Option<String> {
    // 1. Canonical Connectors Vault scope (`connector_ops.rs` saves under `"connectors"`!)
    let connectors = load_connectors();
    for c in &connectors.connectors {
        if c.enabled && c.kind.eq_ignore_ascii_case("github") {
            for field in ["GITHUB_TOKEN", "token", "access_token", "api_key"] {
                if let Ok(Some(v)) = vault_get("connectors", &format!("{}:{field}", c.id))
                    && !v.trim().is_empty()
                {
                    return Some(v.trim().to_string());
                }
                if let Ok(Some(v)) = vault_get(&format!("connector:{}", c.id), field)
                    && !v.trim().is_empty()
                {
                    return Some(v.trim().to_string());
                }
            }
            if let Ok(Some(v)) = vault_get("connectors", &c.id)
                && !v.trim().is_empty()
            {
                return Some(v.trim().to_string());
            }
        }
    }
    if let Ok(Some(tok)) = vault_get("connectors", "github:token")
        .or_else(|_| vault_get("connector:github", "token"))
        && !tok.trim().is_empty()
    {
        return Some(tok.trim().to_string());
    }
    if let Ok(tok) = std::env::var("GITHUB_TOKEN")
        && !tok.trim().is_empty()
    {
        return Some(tok.trim().to_string());
    }
    if let Ok(tok) = std::env::var("GH_TOKEN")
        && !tok.trim().is_empty()
    {
        return Some(tok.trim().to_string());
    }
    // 2. Fallback to live `gh auth token` when GitHub CLI is signed in
    let mut cmd = Command::new("gh");
    cmd.args(["auth", "token"]).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    if let Ok(out) = cmd.output()
        && out.status.success()
    {
        let tok = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !tok.is_empty() {
            return Some(tok);
        }
    }
    None
}

fn github_repos_from_projects(project_paths: &[String]) -> Vec<(String, String)> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for path in project_paths {
        if path.trim().is_empty() {
            continue;
        }
        if let Some(remote) = inspect_project_remote(path)
            && remote.host.to_ascii_lowercase().contains("github")
            && !remote.owner.is_empty()
            && !remote.repo.is_empty()
        {
            let slug = format!("{}/{}", remote.owner, remote.repo);
            let key = slug.to_ascii_lowercase();
            if seen.insert(key) {
                out.push((slug, path.clone()));
            }
        }
    }
    out
}

fn fetch_github_repo_via_api(
    token: &str,
    repo: &str,
    project_path: &str,
) -> Result<Vec<InboxWorkItem>, String> {
    let client = client_with_timeout(8_000);
    let url = format!(
        "https://api.github.com/repos/{repo}/issues?state=all&per_page=30&sort=updated&direction=desc"
    );
    let mut resp = client
        .get(&url)
        .header("Authorization", &format!("Bearer {token}"))
        .header("User-Agent", "Incord-Watchman")
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub HTTP {}", resp.status().as_u16()));
    }
    let val = resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = val.as_array() {
        for row in arr {
            let number = row.get("number").and_then(Value::as_i64).unwrap_or(0);
            if number <= 0 {
                continue;
            }
            let is_pr = row.get("pull_request").is_some();
            let kind = if is_pr { "pr" } else { "issue" };
            let state_raw = row.get("state").and_then(Value::as_str).unwrap_or("open");
            let merged = row
                .pointer("/pull_request/merged_at")
                .and_then(Value::as_str)
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            let state = if merged {
                "MERGED".to_string()
            } else {
                state_raw.to_ascii_uppercase()
            };
            let labels = row
                .get("labels")
                .and_then(Value::as_array)
                .map(|la| {
                    la.iter()
                        .filter_map(|l| l.get("name").and_then(Value::as_str).map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            out.push(InboxWorkItem {
                provider: "github".into(),
                kind: kind.into(),
                id: format!("github:{repo}:{kind}:{number}"),
                number,
                identifier: format!("#{number}"),
                title: row.get("title").and_then(Value::as_str).unwrap_or("").into(),
                state,
                draft: row.get("draft").and_then(Value::as_bool).unwrap_or(false),
                repo: repo.to_string(),
                project_path: project_path.to_string(),
                url: row.get("html_url").and_then(Value::as_str).unwrap_or("").into(),
                author: row
                    .pointer("/user/login")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                updated_at: row
                    .get("updated_at")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                body: row.get("body").and_then(Value::as_str).unwrap_or("").into(),
                labels,
                base_ref: String::new(),
                head_ref: String::new(),
                review_decision: String::new(),
            });
        }
    }
    Ok(out)
}

fn run_gh_json(args: &[&str]) -> Result<Value, String> {
    let mut cmd = Command::new("gh");
    cmd.args(args).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "gh command failed".into()
        } else {
            err
        });
    }
    serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())
}

fn fetch_github_repo_via_gh(repo: &str, project_path: &str) -> Result<Vec<InboxWorkItem>, String> {
    let mut out = Vec::new();
    for (kind, fields) in [
        (
            "pr",
            "number,title,url,state,updatedAt,labels,isDraft,author,body,baseRefName,headRefName,reviewDecision",
        ),
        ("issue", "number,title,url,state,updatedAt,labels,author,body"),
    ] {
        let Ok(val) = run_gh_json(&[
            kind,
            "list",
            "--state",
            "all",
            "--limit",
            "25",
            "--repo",
            repo,
            "--json",
            fields,
        ]) else {
            continue;
        };
        if let Some(arr) = val.as_array() {
            for row in arr {
                let number = row.get("number").and_then(Value::as_i64).unwrap_or(0);
                if number <= 0 {
                    continue;
                }
                let labels = row
                    .get("labels")
                    .and_then(Value::as_array)
                    .map(|la| {
                        la.iter()
                            .filter_map(|l| l.get("name").and_then(Value::as_str).map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                out.push(InboxWorkItem {
                    provider: "github".into(),
                    kind: kind.into(),
                    id: format!("github:{repo}:{kind}:{number}"),
                    number,
                    identifier: format!("#{number}"),
                    title: row.get("title").and_then(Value::as_str).unwrap_or("").into(),
                    state: row.get("state").and_then(Value::as_str).unwrap_or("OPEN").into(),
                    draft: row.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
                    repo: repo.to_string(),
                    project_path: project_path.to_string(),
                    url: row.get("url").and_then(Value::as_str).unwrap_or("").into(),
                    author: row
                        .pointer("/author/login")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    updated_at: row
                        .get("updatedAt")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    body: row.get("body").and_then(Value::as_str).unwrap_or("").into(),
                    labels,
                    base_ref: row
                        .get("baseRefName")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    head_ref: row
                        .get("headRefName")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                    review_decision: row
                        .get("reviewDecision")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .into(),
                });
            }
        }
    }
    Ok(out)
}

fn fetch_github_notifications_via_api(token: &str) -> Result<Vec<InboxWorkItem>, String> {
    let client = client_with_timeout(8_000);
    let url = "https://api.github.com/notifications?all=true&per_page=30";
    let mut resp = client
        .get(url)
        .header("Authorization", &format!("Bearer {token}"))
        .header("User-Agent", "Incord-Watchman")
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub Notifications HTTP {}", resp.status().as_u16()));
    }
    let val = resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = val.as_array() {
        for row in arr {
            let nid = row.get("id").and_then(Value::as_str).unwrap_or("");
            let title = row
                .pointer("/subject/title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if nid.is_empty() || title.is_empty() {
                continue;
            }
            let stype = row
                .pointer("/subject/type")
                .and_then(Value::as_str)
                .unwrap_or("Issue");
            let kind = if stype.eq_ignore_ascii_case("PullRequest") {
                "pr"
            } else {
                "issue"
            };
            let repo = row
                .pointer("/repository/full_name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let api_subject_url = row
                .pointer("/subject/url")
                .and_then(Value::as_str)
                .unwrap_or("");
            let number = api_subject_url
                .rsplit('/')
                .next()
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(0);
            let html_url = if !repo.is_empty() && number > 0 {
                let seg = if kind == "pr" { "pull" } else { "issues" };
                format!("https://github.com/{repo}/{seg}/{number}")
            } else {
                row.pointer("/repository/html_url")
                    .and_then(Value::as_str)
                    .unwrap_or("https://github.com/notifications")
                    .to_string()
            };
            let reason = row.get("reason").and_then(Value::as_str).unwrap_or("subscribed");
            let unread = row.get("unread").and_then(Value::as_bool).unwrap_or(false);
            out.push(InboxWorkItem {
                provider: "github".into(),
                kind: kind.into(),
                id: format!("github:notif:{nid}"),
                number,
                identifier: if number > 0 { format!("#{number}") } else { stype.to_string() },
                title: title.to_string(),
                state: if unread { "UNREAD" } else { "OPEN" }.into(),
                draft: false,
                repo,
                project_path: String::new(),
                url: html_url,
                author: reason.to_string(),
                updated_at: row
                    .get("updated_at")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                body: format!("GitHub notification ({stype} · {reason})"),
                labels: vec![reason.to_string()],
                base_ref: String::new(),
                head_ref: String::new(),
                review_decision: String::new(),
            });
        }
    }
    Ok(out)
}

fn fetch_github_user_repos_issues_via_api(token: &str) -> Result<Vec<InboxWorkItem>, String> {
    let client = client_with_timeout(8_000);
    let mut resp = client
        .get("https://api.github.com/user/repos?sort=updated&per_page=6&affiliation=owner,collaborator")
        .header("Authorization", &format!("Bearer {token}"))
        .header("User-Agent", "Incord-Watchman")
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub Repos HTTP {}", resp.status().as_u16()));
    }
    let val = resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = val.as_array() {
        for r in arr.iter().take(5) {
            if let Some(full) = r.get("full_name").and_then(Value::as_str)
                && let Ok(mut items) = fetch_github_repo_via_api(token, full, "")
            {
                out.append(&mut items);
            }
        }
    }
    Ok(out)
}

fn fetch_github_involved_via_api(token: &str, login: &str) -> Result<Vec<InboxWorkItem>, String> {
    let client = client_with_timeout(8_000);
    let q = if login.is_empty() {
        "is:open".to_string()
    } else {
        format!("involves:{login}+is:open")
    };
    let url = format!("https://api.github.com/search/issues?q={q}&sort=updated&per_page=25");
    let mut resp = client
        .get(&url)
        .header("Authorization", &format!("Bearer {token}"))
        .header("User-Agent", "Incord-Watchman")
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub Search HTTP {}", resp.status().as_u16()));
    }
    let val = resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = val.get("items").and_then(Value::as_array) {
        for row in arr {
            let number = row.get("number").and_then(Value::as_i64).unwrap_or(0);
            if number <= 0 {
                continue;
            }
            let is_pr = row.get("pull_request").is_some();
            let kind = if is_pr { "pr" } else { "issue" };
            let repo = row
                .get("repository_url")
                .and_then(Value::as_str)
                .and_then(|u| u.split("/repos/").nth(1))
                .unwrap_or("")
                .to_string();
            out.push(InboxWorkItem {
                provider: "github".into(),
                kind: kind.into(),
                id: format!("github:{repo}:{kind}:{number}"),
                number,
                identifier: format!("#{number}"),
                title: row.get("title").and_then(Value::as_str).unwrap_or("").into(),
                state: row
                    .get("state")
                    .and_then(Value::as_str)
                    .unwrap_or("open")
                    .to_ascii_uppercase(),
                draft: row.get("draft").and_then(Value::as_bool).unwrap_or(false),
                repo,
                project_path: String::new(),
                url: row.get("html_url").and_then(Value::as_str).unwrap_or("").into(),
                author: row
                    .pointer("/user/login")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                updated_at: row
                    .get("updated_at")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                body: row.get("body").and_then(Value::as_str).unwrap_or("").into(),
                labels: Vec::new(),
                base_ref: String::new(),
                head_ref: String::new(),
                review_decision: String::new(),
            });
        }
    }
    Ok(out)
}

/// Fetches live connection states + real work items for GitHub and every connected tracker
/// configured in Settings › Inbox (Linear, Jira, GitLab, Azure DevOps).
pub fn fetch_inbox_live_snapshot(project_paths: &[String]) -> InboxLiveSnapshot {
    let gh = fetch_inbox_github_status_live();
    let linear_on = linear_settings_connected();
    let jira = jira_settings_status();
    let gitlab = gitlab_settings_status();
    let ado = ado_settings_status();

    let mut snap = InboxLiveSnapshot {
        github_connected: gh.connected,
        github_login: gh.login.clone(),
        linear_connected: linear_on,
        jira_connected: jira.connected,
        gitlab_connected: gitlab.connected,
        ado_connected: ado.connected,
        items: Vec::new(),
        errors: Vec::new(),
    };

    // 1. GitHub PRs, Issues & Notifications (local repos + notifications + @me involved + user repos)
    if gh.connected {
        let token = find_github_token();
        let repos = github_repos_from_projects(project_paths);
        let mut gh_items = Vec::new();
        for (repo, path) in &repos {
            let res = if let Some(ref tok) = token {
                fetch_github_repo_via_api(tok, repo, path)
                    .or_else(|_| fetch_github_repo_via_gh(repo, path))
            } else {
                fetch_github_repo_via_gh(repo, path)
            };
            match res {
                Ok(mut rows) => gh_items.append(&mut rows),
                Err(e) => snap.errors.push(("github".into(), e)),
            }
        }
        if let Some(ref tok) = token {
            if let Ok(notifs) = fetch_github_notifications_via_api(tok) {
                for n in notifs {
                    if !gh_items.iter().any(|x| x.id == n.id || (!x.url.is_empty() && x.url == n.url)) {
                        gh_items.push(n);
                    }
                }
            }
            if gh_items.is_empty()
                && let Ok(mut rows) =
                    fetch_github_involved_via_api(tok, gh.login.as_deref().unwrap_or(""))
            {
                gh_items.append(&mut rows);
            }
            if gh_items.is_empty()
                && let Ok(mut rows) = fetch_github_user_repos_issues_via_api(tok)
            {
                gh_items.append(&mut rows);
            }
        }
        gh_items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        snap.items.extend(gh_items);
    }

    let inbox_secret = |upper: &str, lower: &str| -> Option<String> {
        vault_get(INBOX_VAULT_SCOPE, upper)
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                vault_get(INBOX_VAULT_SCOPE, lower)
                    .ok()
                    .flatten()
                    .filter(|s| !s.trim().is_empty())
            })
    };

    // 2. Linear (if connected in Settings › Inbox)
    if linear_on
        && let Some(tok) = inbox_secret("LINEAR_TOKEN", "linear_token")
    {
        match fetch_linear_issues(&tok, 30) {
            Ok(issues) => {
                for it in issues {
                    snap.items.push(InboxWorkItem {
                        provider: "linear".into(),
                        kind: "issue".into(),
                        id: format!("linear:{}", it.id),
                        number: 0,
                        identifier: it.key,
                        title: it.title,
                        state: it.status,
                        draft: false,
                        repo: "Linear".into(),
                        project_path: String::new(),
                        url: it.url,
                        author: String::new(),
                        updated_at: String::new(),
                        body: String::new(),
                        labels: Vec::new(),
                        base_ref: String::new(),
                        head_ref: String::new(),
                        review_decision: String::new(),
                    });
                }
            }
            Err(e) => snap.errors.push(("linear".into(), e)),
        }
    }

    // 3. Jira (if connected in Settings › Inbox)
    if jira.connected
        && let Some(tok) = inbox_secret("JIRA_TOKEN", "jira_token")
    {
        let jira_base = if jira.site.starts_with("http://") || jira.site.starts_with("https://") {
            jira.site.trim_end_matches('/').to_string()
        } else {
            format!("https://{}", jira.site.trim().trim_end_matches('/'))
        };
        let auth_hdr = if !jira.email.is_empty() {
            // Jira Cloud uses Basic email:token, while fetch_jira_issues uses Bearer; try Basic direct
            let basic = b64_encode(format!("{}:{}", jira.email, tok.trim()).as_bytes());
            let client = client_with_timeout(8_000);
            let url = format!(
                "{jira_base}/rest/api/3/search/jql?jql=ORDER%20BY%20updated%20DESC&maxResults=25&fields=summary,status,description,updated"
            );
            match client
                .get(&url)
                .header("Authorization", &format!("Basic {basic}"))
                .header("Accept", "application/json")
                .call()
            {
                Ok(mut r) if r.status().as_u16() < 400 => {
                    if let Ok(v) = r.body_mut().read_json::<Value>()
                        && let Some(arr) = v.get("issues").and_then(Value::as_array)
                    {
                        for row in arr {
                            let key = row.get("key").and_then(Value::as_str).unwrap_or("");
                            snap.items.push(InboxWorkItem {
                                provider: "jira".into(),
                                kind: "issue".into(),
                                id: format!("jira:{key}"),
                                number: 0,
                                identifier: key.into(),
                                title: row
                                    .pointer("/fields/summary")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .into(),
                                state: row
                                    .pointer("/fields/status/name")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .into(),
                                draft: false,
                                repo: jira.site.clone(),
                                project_path: String::new(),
                                url: format!("{jira_base}/browse/{key}"),
                                author: String::new(),
                                updated_at: row
                                    .pointer("/fields/updated")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .into(),
                                body: String::new(),
                                labels: Vec::new(),
                                base_ref: String::new(),
                                head_ref: String::new(),
                                review_decision: String::new(),
                            });
                        }
                    }
                    true
                }
                _ => false,
            }
        } else {
            false
        };
        if !auth_hdr
            && let Ok(issues) =
                fetch_jira_issues(&jira_base, &tok, "ORDER BY updated DESC", 25)
        {
            for it in issues {
                snap.items.push(InboxWorkItem {
                    provider: "jira".into(),
                    kind: "issue".into(),
                    id: format!("jira:{}", it.key),
                    number: 0,
                    identifier: it.key,
                    title: it.title,
                    state: it.status,
                    draft: false,
                    repo: jira.site.clone(),
                    project_path: String::new(),
                    url: it.url,
                    author: String::new(),
                    updated_at: String::new(),
                    body: String::new(),
                    labels: Vec::new(),
                    base_ref: String::new(),
                    head_ref: String::new(),
                    review_decision: String::new(),
                });
            }
        }
    }

    // 4. GitLab (if connected in Settings › Inbox)
    if gitlab.connected
        && let Some(tok) = inbox_secret("GITLAB_TOKEN", "gitlab_token")
    {
        for path in project_paths {
            if let Some(rem) = inspect_project_remote(path)
                && rem.host.to_ascii_lowercase().contains("gitlab")
                && let Ok(issues) = fetch_gitlab_issues(
                    &gitlab.url,
                    &format!("{}/{}", rem.owner, rem.repo),
                    &tok,
                    25,
                )
            {
                for it in issues {
                    snap.items.push(InboxWorkItem {
                        provider: "gitlab".into(),
                        kind: "issue".into(),
                        id: format!("gitlab:{}", it.id),
                        number: 0,
                        identifier: it.key,
                        title: it.title,
                        state: it.status,
                        draft: false,
                        repo: format!("{}/{}", rem.owner, rem.repo),
                        project_path: path.clone(),
                        url: it.url,
                        author: String::new(),
                        updated_at: String::new(),
                        body: String::new(),
                        labels: Vec::new(),
                        base_ref: String::new(),
                        head_ref: String::new(),
                        review_decision: String::new(),
                    });
                }
            }
        }
    }

    // 5. Azure DevOps (if connected in Settings › Inbox)
    if ado.connected
        && let Some(tok) = inbox_secret("ADO_TOKEN", "ado_token")
        && let Ok(issues) = fetch_azure_devops_work_items(
            &ado.url,
            "",
            &tok,
            "SELECT [System.Id] FROM WorkItems ORDER BY [System.ChangedDate] DESC",
        )
    {
        for it in issues {
            snap.items.push(InboxWorkItem {
                provider: "azuredevops".into(),
                kind: "issue".into(),
                id: format!("ado:{}", it.id),
                number: 0,
                identifier: it.key,
                title: it.title,
                state: it.status,
                draft: false,
                repo: ado.url.clone(),
                project_path: String::new(),
                url: it.url,
                author: String::new(),
                updated_at: String::new(),
                body: String::new(),
                labels: Vec::new(),
                base_ref: String::new(),
                head_ref: String::new(),
                review_decision: String::new(),
            });
        }
    }

    snap
}
