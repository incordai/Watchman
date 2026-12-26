//! Real HTTPS issue-tracker REST/GraphQL clients (Linear, GitLab, Jira, Azure DevOps).
//! Caller supplies live host + token; zero mock issues are ever returned.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::http::b64_encode;
use crate::{client_with_timeout, get_json, url_encode};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackerIssue {
    pub provider: String,
    pub id: String,
    pub key: String,
    pub title: String,
    pub status: String,
    pub url: String,
}

fn require_https(origin: &str) -> Result<String, String> {
    let clean = origin.trim().trim_end_matches('/');
    if !clean.starts_with("https://") {
        return Err("Tracker URL must use https://".into());
    }
    Ok(clean.to_string())
}

/// Fetches recent issues from Linear GraphQL (`https://api.linear.app/graphql`).
pub fn fetch_linear_issues(api_key: &str, limit: usize) -> Result<Vec<TrackerIssue>, String> {
    let tok = api_key.trim();
    if tok.is_empty() {
        return Err("Linear API key is required.".into());
    }
    let client = client_with_timeout(10_000);
    let mut resp = client
        .post("https://api.linear.app/graphql")
        .header("Authorization", tok)
        .send_json(json!({
            "query": format!(
                "query {{ issues(first: {}) {{ nodes {{ id identifier title url state {{ name }} }} }} }}",
                limit.clamp(1, 50)
            )
        }))
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Linear HTTP {}", resp.status().as_u16()));
    }
    let v = resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = v.pointer("/data/issues/nodes").and_then(Value::as_array) {
        for n in arr {
            out.push(TrackerIssue {
                provider: "linear".into(),
                id: n.get("id").and_then(Value::as_str).unwrap_or("").into(),
                key: n.get("identifier").and_then(Value::as_str).unwrap_or("").into(),
                title: n.get("title").and_then(Value::as_str).unwrap_or("").into(),
                status: n.pointer("/state/name").and_then(Value::as_str).unwrap_or("").into(),
                url: n.get("url").and_then(Value::as_str).unwrap_or("").into(),
            });
        }
    }
    Ok(out)
}

/// Fetches project issues from GitLab REST API v4 (`{host}/api/v4/projects/{id}/issues`).
pub fn fetch_gitlab_issues(
    host: &str,
    project_id: &str,
    private_token: &str,
    limit: usize,
) -> Result<Vec<TrackerIssue>, String> {
    let base = require_https(host)?;
    let client = client_with_timeout(10_000);
    let url = format!(
        "{base}/api/v4/projects/{}/issues?per_page={}",
        url_encode(project_id.trim()),
        limit.clamp(1, 50)
    );
    let mut resp = client
        .get(&url)
        .header("PRIVATE-TOKEN", private_token.trim())
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitLab HTTP {}", resp.status().as_u16()));
    }
    let v = resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(arr) = v.as_array() {
        for item in arr {
            let iid = item.get("iid").and_then(Value::as_u64).unwrap_or(0);
            out.push(TrackerIssue {
                provider: "gitlab".into(),
                id: item.get("id").and_then(Value::as_u64).map(|n| n.to_string()).unwrap_or_default(),
                key: format!("#{iid}"),
                title: item.get("title").and_then(Value::as_str).unwrap_or("").into(),
                status: item.get("state").and_then(Value::as_str).unwrap_or("").into(),
                url: item.get("web_url").and_then(Value::as_str).unwrap_or("").into(),
            });
        }
    }
    Ok(out)
}

/// Fetches issues from Jira Cloud/Server REST API v3 (`/rest/api/3/search/jql`).
pub fn fetch_jira_issues(
    site_url: &str,
    bearer_token: &str,
    jql: &str,
    limit: usize,
) -> Result<Vec<TrackerIssue>, String> {
    let base = require_https(site_url)?;
    let client = client_with_timeout(10_000);
    let url = format!(
        "{base}/rest/api/3/search/jql?jql={}&maxResults={}",
        url_encode(jql),
        limit.clamp(1, 50)
    );
    let v = get_json(&client, &url, Some(bearer_token.trim()))?;
    let mut out = Vec::new();
    if let Some(arr) = v.get("issues").and_then(Value::as_array) {
        for item in arr {
            let key = item.get("key").and_then(Value::as_str).unwrap_or("");
            out.push(TrackerIssue {
                provider: "jira".into(),
                id: item.get("id").and_then(Value::as_str).unwrap_or("").into(),
                key: key.into(),
                title: item.pointer("/fields/summary").and_then(Value::as_str).unwrap_or("").into(),
                status: item
                    .pointer("/fields/status/name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                url: format!("{base}/browse/{key}"),
            });
        }
    }
    Ok(out)
}

/// Queries Azure DevOps work items using WIQL (`POST {org_url}/{project}/_apis/wit/wiql`).
pub fn fetch_azure_devops_work_items(
    org_url: &str,
    project: &str,
    pat: &str,
    wiql: &str,
) -> Result<Vec<TrackerIssue>, String> {
    let base = require_https(org_url)?;
    let client = client_with_timeout(10_000);
    let url = if project.trim().is_empty() {
        format!("{base}/_apis/wit/wiql?api-version=7.1")
    } else {
        format!(
            "{base}/{}/_apis/wit/wiql?api-version=7.1",
            url_encode(project.trim())
        )
    };
    let basic = b64_encode(format!(":{}", pat.trim()).as_bytes());
    let mut resp = client
        .post(&url)
        .header("Authorization", &format!("Basic {basic}"))
        .header("Accept", "application/json")
        .send_json(json!({ "query": wiql }))
        .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    if status >= 400 {
        return Err(format!("Azure DevOps HTTP {status}"));
    }
    let v: Value = resp.body_mut().read_json().unwrap_or(Value::Null);
    let mut out = Vec::new();
    if let Some(arr) = v.get("workItems").and_then(Value::as_array) {
        for item in arr.iter().take(50) {
            let id = item.get("id").and_then(Value::as_u64).unwrap_or(0);
            out.push(TrackerIssue {
                provider: "azure_devops".into(),
                id: id.to_string(),
                key: format!("#{id}"),
                title: String::new(),
                status: String::new(),
                url: item.get("url").and_then(Value::as_str).unwrap_or("").into(),
            });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_insecure_tracker_urls() {
        assert!(fetch_gitlab_issues("http://gitlab.example", "1", "tok", 10).is_err());
        assert!(fetch_jira_issues("http://jira.example", "tok", "order by updated", 10).is_err());
        assert!(fetch_azure_devops_work_items("http://dev.azure.com/org", "proj", "tok", "SELECT [System.Id]").is_err());
    }
}
