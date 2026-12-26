//! Full issue-tracker CRUD, comments, PR diff, and CI check-runs across GitHub, Linear, Jira,
//! GitLab, and Azure DevOps (`GAP-P1-06`).
//!
//! 100% live HTTPS REST/GraphQL calls; enforces `https://` on all custom tracker hosts.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::http::b64_encode;
use crate::{client_with_timeout, url_encode};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackerComment {
    pub id: String,
    pub author: String,
    pub body: String,
    pub created_at: String,
    pub url: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrCheckRun {
    pub id: String,
    pub name: String,
    pub status: String,
    pub conclusion: String,
    pub details_url: String,
}

fn require_https(origin: &str) -> Result<String, String> {
    let clean = origin.trim().trim_end_matches('/');
    if !clean.starts_with("https://") {
        return Err("Tracker URL must use https://".into());
    }
    Ok(clean.to_string())
}

fn valid_github_repo(repo: &str) -> Result<(&str, &str), String> {
    let (owner, name) = repo
        .trim()
        .split_once('/')
        .ok_or_else(|| "GitHub repo must be in `owner/name` format.".to_string())?;
    let safe_seg = |s: &str| {
        !s.is_empty()
            && s != "."
            && s != ".."
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    };
    if !safe_seg(owner) || !safe_seg(name) {
        return Err("Invalid GitHub repo identifier.".into());
    }
    Ok((owner, name))
}

fn check_graphql_errors(v: &Value) -> Result<(), String> {
    if let Some(errs) = v.get("errors").and_then(Value::as_array)
        && !errs.is_empty()
    {
        let msg: Vec<&str> = errs
            .iter()
            .filter_map(|e| e.get("message").and_then(Value::as_str))
            .collect();
        return Err(if msg.is_empty() {
            "Linear GraphQL request failed.".into()
        } else {
            format!("Linear GraphQL error: {}", msg.join("; "))
        });
    }
    Ok(())
}

/* ── GitHub PR Diff, Checks, Comments & CRUD ────────────────────────────── */

/// Fetches the raw unified diff of a GitHub PR (`Accept: application/vnd.github.v3.diff`).
pub fn fetch_github_pr_diff(repo: &str, number: i64, token: &str) -> Result<String, String> {
    let (owner, name) = valid_github_repo(repo)?;
    let url = format!("https://api.github.com/repos/{owner}/{name}/pulls/{number}");
    let client = client_with_timeout(15_000);
    let mut req = client
        .get(&url)
        .header("Accept", "application/vnd.github.v3.diff")
        .header("User-Agent", "watchman-rust");
    if !token.trim().is_empty() {
        req = req.header("Authorization", &format!("Bearer {}", token.trim()));
    }
    let mut resp = req.call().map_err(|e| format!("GitHub PR diff failed: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub PR diff HTTP {}", resp.status().as_u16()));
    }
    resp.body_mut().read_to_string().map_err(|e| e.to_string())
}

/// Fetches GitHub Actions / CI check-runs for a commit SHA or branch ref.
pub fn fetch_github_pr_checks(repo: &str, git_ref: &str, token: &str) -> Result<Vec<PrCheckRun>, String> {
    let (owner, name) = valid_github_repo(repo)?;
    let url = format!(
        "https://api.github.com/repos/{owner}/{name}/commits/{}/check-runs?per_page=50",
        url_encode(git_ref.trim())
    );
    let client = client_with_timeout(12_000);
    let mut req = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "watchman-rust");
    if !token.trim().is_empty() {
        req = req.header("Authorization", &format!("Bearer {}", token.trim()));
    }
    let mut resp = req.call().map_err(|e| format!("GitHub checks failed: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub checks HTTP {}", resp.status().as_u16()));
    }
    let v: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    Ok(parse_github_check_runs(&v))
}

pub(crate) fn parse_github_check_runs(v: &Value) -> Vec<PrCheckRun> {
    let mut out = Vec::new();
    if let Some(arr) = v.get("check_runs").and_then(Value::as_array) {
        for r in arr {
            out.push(PrCheckRun {
                id: r
                    .get("id")
                    .and_then(Value::as_u64)
                    .map(|n| n.to_string())
                    .unwrap_or_default(),
                name: r.get("name").and_then(Value::as_str).unwrap_or("").into(),
                status: r.get("status").and_then(Value::as_str).unwrap_or("").into(),
                conclusion: r
                    .get("conclusion")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                details_url: r
                    .get("details_url")
                    .or_else(|| r.get("html_url"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
            });
        }
    }
    out
}

/// Lists comments on a GitHub Issue or Pull Request.
pub fn fetch_github_item_comments(
    repo: &str,
    number: i64,
    token: &str,
) -> Result<Vec<TrackerComment>, String> {
    let (owner, name) = valid_github_repo(repo)?;
    let url = format!(
        "https://api.github.com/repos/{owner}/{name}/issues/{number}/comments?per_page=50"
    );
    let client = client_with_timeout(12_000);
    let mut req = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "watchman-rust");
    if !token.trim().is_empty() {
        req = req.header("Authorization", &format!("Bearer {}", token.trim()));
    }
    let mut resp = req.call().map_err(|e| format!("GitHub comments failed: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub comments HTTP {}", resp.status().as_u16()));
    }
    let v: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    Ok(parse_github_comments(&v))
}

pub(crate) fn parse_github_comments(v: &Value) -> Vec<TrackerComment> {
    let mut out = Vec::new();
    if let Some(arr) = v.as_array() {
        for c in arr {
            out.push(TrackerComment {
                id: c
                    .get("id")
                    .and_then(Value::as_u64)
                    .map(|n| n.to_string())
                    .unwrap_or_default(),
                author: c
                    .pointer("/user/login")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown")
                    .into(),
                body: c.get("body").and_then(Value::as_str).unwrap_or("").into(),
                created_at: c
                    .get("created_at")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                url: c.get("html_url").and_then(Value::as_str).unwrap_or("").into(),
            });
        }
    }
    out
}

/// Posts a new comment on a GitHub Issue or PR.
pub fn post_github_item_comment(
    repo: &str,
    number: i64,
    token: &str,
    body: &str,
) -> Result<TrackerComment, String> {
    let (owner, name) = valid_github_repo(repo)?;
    if token.trim().is_empty() {
        return Err("GitHub token is required to post a comment.".into());
    }
    if body.trim().is_empty() {
        return Err("Comment body cannot be empty.".into());
    }
    let url = format!("https://api.github.com/repos/{owner}/{name}/issues/{number}/comments");
    let client = client_with_timeout(12_000);
    let mut resp = client
        .post(&url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "watchman-rust")
        .header("Authorization", &format!("Bearer {}", token.trim()))
        .send_json(json!({ "body": body }))
        .map_err(|e| format!("GitHub post comment failed: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub post comment HTTP {}", resp.status().as_u16()));
    }
    let c: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    Ok(TrackerComment {
        id: c
            .get("id")
            .and_then(Value::as_u64)
            .map(|n| n.to_string())
            .unwrap_or_default(),
        author: c
            .pointer("/user/login")
            .and_then(Value::as_str)
            .unwrap_or("you")
            .into(),
        body: c.get("body").and_then(Value::as_str).unwrap_or(body).into(),
        created_at: c
            .get("created_at")
            .and_then(Value::as_str)
            .unwrap_or("")
            .into(),
        url: c.get("html_url").and_then(Value::as_str).unwrap_or("").into(),
    })
}

/// Opens or closes a GitHub Issue / PR (`state` = `"open"` or `"closed"`).
pub fn update_github_item_state(
    repo: &str,
    number: i64,
    token: &str,
    state: &str,
) -> Result<(), String> {
    let (owner, name) = valid_github_repo(repo)?;
    if token.trim().is_empty() {
        return Err("GitHub token is required.".into());
    }
    let st = match state.trim().to_ascii_lowercase().as_str() {
        "open" => "open",
        "closed" | "close" => "closed",
        _ => return Err("GitHub state must be `open` or `closed`.".into()),
    };
    let url = format!("https://api.github.com/repos/{owner}/{name}/issues/{number}");
    let client = client_with_timeout(12_000);
    let resp = client
        .patch(&url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "watchman-rust")
        .header("Authorization", &format!("Bearer {}", token.trim()))
        .send_json(json!({ "state": st }))
        .map_err(|e| format!("GitHub update state failed: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub update HTTP {}", resp.status().as_u16()));
    }
    Ok(())
}

/// Creates a new GitHub Issue and returns its HTML URL.
pub fn create_github_issue(
    repo: &str,
    token: &str,
    title: &str,
    body: &str,
) -> Result<String, String> {
    let (owner, name) = valid_github_repo(repo)?;
    if token.trim().is_empty() {
        return Err("GitHub token is required.".into());
    }
    let url = format!("https://api.github.com/repos/{owner}/{name}/issues");
    let client = client_with_timeout(12_000);
    let mut resp = client
        .post(&url)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "watchman-rust")
        .header("Authorization", &format!("Bearer {}", token.trim()))
        .send_json(json!({ "title": title.trim(), "body": body }))
        .map_err(|e| format!("GitHub create issue failed: {e}"))?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub create issue HTTP {}", resp.status().as_u16()));
    }
    let v: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    Ok(v.get("html_url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string())
}

/* ── Linear Comments & CRUD ─────────────────────────────────────────────── */

pub fn fetch_linear_comments(api_key: &str, issue_id: &str) -> Result<Vec<TrackerComment>, String> {
    let tok = api_key.trim();
    if tok.is_empty() {
        return Err("Linear API key is required.".into());
    }
    let client = client_with_timeout(12_000);
    let mut resp = client
        .post("https://api.linear.app/graphql")
        .header("Authorization", tok)
        .send_json(json!({
            "query": "query($id: String!) { issue(id: $id) { comments(first: 40) { nodes { id body createdAt url user { name } } } } }",
            "variables": { "id": issue_id }
        }))
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Linear HTTP {}", resp.status().as_u16()));
    }
    let v: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    check_graphql_errors(&v)?;
    let mut out = Vec::new();
    if let Some(arr) = v
        .pointer("/data/issue/comments/nodes")
        .and_then(Value::as_array)
    {
        for c in arr {
            out.push(TrackerComment {
                id: c.get("id").and_then(Value::as_str).unwrap_or("").into(),
                author: c
                    .pointer("/user/name")
                    .and_then(Value::as_str)
                    .unwrap_or("Linear")
                    .into(),
                body: c.get("body").and_then(Value::as_str).unwrap_or("").into(),
                created_at: c
                    .get("createdAt")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                url: c.get("url").and_then(Value::as_str).unwrap_or("").into(),
            });
        }
    }
    Ok(out)
}

pub fn post_linear_comment(
    api_key: &str,
    issue_id: &str,
    body: &str,
) -> Result<TrackerComment, String> {
    let tok = api_key.trim();
    if tok.is_empty() {
        return Err("Linear API key is required.".into());
    }
    let client = client_with_timeout(12_000);
    let mut resp = client
        .post("https://api.linear.app/graphql")
        .header("Authorization", tok)
        .send_json(json!({
            "query": "mutation($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { id body createdAt url } } }",
            "variables": { "issueId": issue_id, "body": body }
        }))
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Linear HTTP {}", resp.status().as_u16()));
    }
    let v: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    check_graphql_errors(&v)?;
    if v.pointer("/data/commentCreate/success")
        .and_then(Value::as_bool)
        != Some(true)
    {
        return Err("Linear rejected the comment mutation.".into());
    }
    let c = v
        .pointer("/data/commentCreate/comment")
        .ok_or_else(|| "Linear response missing created comment.".to_string())?;
    Ok(TrackerComment {
        id: c.get("id").and_then(Value::as_str).unwrap_or("").into(),
        author: "You".into(),
        body: c.get("body").and_then(Value::as_str).unwrap_or(body).into(),
        created_at: c
            .get("createdAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .into(),
        url: c.get("url").and_then(Value::as_str).unwrap_or("").into(),
    })
}

pub fn create_linear_issue(
    api_key: &str,
    team_id: &str,
    title: &str,
    description: &str,
) -> Result<String, String> {
    let tok = api_key.trim();
    if tok.is_empty() {
        return Err("Linear API key is required.".into());
    }
    let client = client_with_timeout(12_000);
    let mut resp = client
        .post("https://api.linear.app/graphql")
        .header("Authorization", tok)
        .send_json(json!({
            "query": "mutation($teamId: String!, $title: String!, $description: String) { issueCreate(input: { teamId: $teamId, title: $title, description: $description }) { success issue { url identifier } } }",
            "variables": { "teamId": team_id, "title": title.trim(), "description": description }
        }))
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Linear HTTP {}", resp.status().as_u16()));
    }
    let v: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    check_graphql_errors(&v)?;
    if v.pointer("/data/issueCreate/success")
        .and_then(Value::as_bool)
        != Some(true)
    {
        return Err("Linear rejected issue creation.".into());
    }
    Ok(v.pointer("/data/issueCreate/issue/url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string())
}

/* ── Jira Comments & CRUD ───────────────────────────────────────────────── */

pub fn fetch_jira_comments(
    site_url: &str,
    email: &str,
    api_token: &str,
    issue_key: &str,
) -> Result<Vec<TrackerComment>, String> {
    let base = require_https(site_url)?;
    let url = format!(
        "{base}/rest/api/3/issue/{}/comment?maxResults=40",
        url_encode(issue_key.trim())
    );
    let auth = b64_encode(format!("{}:{}", email.trim(), api_token.trim()).as_bytes());
    let client = client_with_timeout(12_000);
    let mut resp = client
        .get(&url)
        .header("Authorization", &format!("Basic {auth}"))
        .header("Accept", "application/json")
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Jira HTTP {}", resp.status().as_u16()));
    }
    let v: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = v.get("comments").and_then(Value::as_array) {
        for c in arr {
            let body = extract_adf_text(c.get("body"));
            out.push(TrackerComment {
                id: c.get("id").and_then(Value::as_str).unwrap_or("").into(),
                author: c
                    .pointer("/author/displayName")
                    .and_then(Value::as_str)
                    .unwrap_or("Jira")
                    .into(),
                body,
                created_at: c.get("created").and_then(Value::as_str).unwrap_or("").into(),
                url: format!("{base}/browse/{}", issue_key.trim()),
            });
        }
    }
    Ok(out)
}

pub fn post_jira_comment(
    site_url: &str,
    email: &str,
    api_token: &str,
    issue_key: &str,
    body: &str,
) -> Result<(), String> {
    let base = require_https(site_url)?;
    let url = format!(
        "{base}/rest/api/3/issue/{}/comment",
        url_encode(issue_key.trim())
    );
    let auth = b64_encode(format!("{}:{}", email.trim(), api_token.trim()).as_bytes());
    let client = client_with_timeout(12_000);
    let resp = client
        .post(&url)
        .header("Authorization", &format!("Basic {auth}"))
        .header("Accept", "application/json")
        .send_json(json!({
            "body": {
                "type": "doc",
                "version": 1,
                "content": [{
                    "type": "paragraph",
                    "content": [{ "type": "text", "text": body }]
                }]
            }
        }))
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Jira post comment HTTP {}", resp.status().as_u16()));
    }
    Ok(())
}

fn extract_adf_text(val: Option<&Value>) -> String {
    let Some(v) = val else {
        return String::new();
    };
    if let Some(s) = v.as_str() {
        return s.to_string();
    }
    let mut parts = Vec::new();
    fn walk(node: &Value, out: &mut Vec<String>) {
        if let Some(t) = node.get("text").and_then(Value::as_str) {
            out.push(t.to_string());
        }
        if let Some(arr) = node.get("content").and_then(Value::as_array) {
            for child in arr {
                walk(child, out);
            }
        }
    }
    walk(v, &mut parts);
    parts.join(" ").trim().to_string()
}

/* ── GitLab Notes & CRUD ────────────────────────────────────────────────── */

pub fn fetch_gitlab_notes(
    host: &str,
    project_id: &str,
    issue_iid: i64,
    private_token: &str,
) -> Result<Vec<TrackerComment>, String> {
    let base = require_https(host)?;
    let url = format!(
        "{base}/api/v4/projects/{}/issues/{issue_iid}/notes?per_page=40",
        url_encode(project_id.trim())
    );
    let client = client_with_timeout(12_000);
    let mut resp = client
        .get(&url)
        .header("PRIVATE-TOKEN", private_token.trim())
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitLab HTTP {}", resp.status().as_u16()));
    }
    let v: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = v.as_array() {
        for n in arr {
            if n.get("system").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            out.push(TrackerComment {
                id: n
                    .get("id")
                    .and_then(Value::as_u64)
                    .map(|x| x.to_string())
                    .unwrap_or_default(),
                author: n
                    .pointer("/author/username")
                    .and_then(Value::as_str)
                    .unwrap_or("GitLab")
                    .into(),
                body: n.get("body").and_then(Value::as_str).unwrap_or("").into(),
                created_at: n
                    .get("created_at")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                url: String::new(),
            });
        }
    }
    Ok(out)
}

pub fn post_gitlab_note(
    host: &str,
    project_id: &str,
    issue_iid: i64,
    private_token: &str,
    body: &str,
) -> Result<(), String> {
    let base = require_https(host)?;
    let url = format!(
        "{base}/api/v4/projects/{}/issues/{issue_iid}/notes",
        url_encode(project_id.trim())
    );
    let client = client_with_timeout(12_000);
    let resp = client
        .post(&url)
        .header("PRIVATE-TOKEN", private_token.trim())
        .send_json(json!({ "body": body }))
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitLab note HTTP {}", resp.status().as_u16()));
    }
    Ok(())
}

/* ── Azure DevOps Comments & CRUD ───────────────────────────────────────── */

pub fn fetch_ado_comments(
    org_url: &str,
    project: &str,
    work_item_id: i64,
    pat: &str,
) -> Result<Vec<TrackerComment>, String> {
    let base = require_https(org_url)?;
    let url = format!(
        "{base}/{}/_apis/wit/workItems/{work_item_id}/comments?api-version=7.1-preview.4",
        url_encode(project.trim())
    );
    let auth = b64_encode(format!(":{}", pat.trim()).as_bytes());
    let client = client_with_timeout(12_000);
    let mut resp = client
        .get(&url)
        .header("Authorization", &format!("Basic {auth}"))
        .header("Accept", "application/json")
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Azure DevOps HTTP {}", resp.status().as_u16()));
    }
    let v: Value = resp.body_mut().read_json().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = v.get("comments").and_then(Value::as_array) {
        for c in arr {
            out.push(TrackerComment {
                id: c
                    .get("id")
                    .and_then(Value::as_u64)
                    .map(|x| x.to_string())
                    .unwrap_or_default(),
                author: c
                    .pointer("/createdBy/displayName")
                    .and_then(Value::as_str)
                    .unwrap_or("ADO")
                    .into(),
                body: c.get("text").and_then(Value::as_str).unwrap_or("").into(),
                created_at: c
                    .get("createdDate")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                url: c.get("url").and_then(Value::as_str).unwrap_or("").into(),
            });
        }
    }
    Ok(out)
}

pub fn post_ado_comment(
    org_url: &str,
    project: &str,
    work_item_id: i64,
    pat: &str,
    text: &str,
) -> Result<(), String> {
    let base = require_https(org_url)?;
    let url = format!(
        "{base}/{}/_apis/wit/workItems/{work_item_id}/comments?api-version=7.1-preview.4",
        url_encode(project.trim())
    );
    let auth = b64_encode(format!(":{}", pat.trim()).as_bytes());
    let client = client_with_timeout(12_000);
    let resp = client
        .post(&url)
        .header("Authorization", &format!("Basic {auth}"))
        .header("Accept", "application/json")
        .send_json(json!({ "text": text }))
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Azure DevOps comment HTTP {}", resp.status().as_u16()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_github_checks_and_comments_and_rejects_bad_inputs() {
        assert!(valid_github_repo("incordai/watchman").is_ok());
        assert!(valid_github_repo("not-a-repo").is_err());
        assert!(valid_github_repo("foo/..").is_err());
        assert!(valid_github_repo("owner/repo?x=1").is_err());
        assert!(check_graphql_errors(&json!({"errors": [{"message": "Unauthorized"}]})).is_err());
        assert!(check_graphql_errors(&json!({"data": {"ok": true}})).is_ok());
        assert!(fetch_jira_comments("http://insecure.local", "a@b.c", "t", "PRJ-1").is_err());
        assert!(post_gitlab_note("http://insecure.local", "1", 2, "tok", "hi").is_err());
        assert!(post_ado_comment("http://dev.azure.com/org", "p", 1, "pat", "hi").is_err());

        let checks = parse_github_check_runs(&json!({
            "check_runs": [
                { "id": 11, "name": "cargo test", "status": "completed", "conclusion": "failure", "html_url": "https://github.com/x/y/runs/11" }
            ]
        }));
        assert_eq!(checks.len(), 1);
        assert_eq!(checks[0].name, "cargo test");
        assert_eq!(checks[0].conclusion, "failure");

        let comments = parse_github_comments(&json!([
            { "id": 99, "user": { "login": "alice" }, "body": "LGTM!", "created_at": "2026-12-24T12:00:00Z", "html_url": "https://github.com/x/y/issues/1#issuecomment-99" }
        ]));
        assert_eq!(comments.len(), 1);
        assert_eq!(comments[0].author, "alice");
        assert_eq!(comments[0].body, "LGTM!");
    }
}
