//! Typed HTTP client for `inmem`'s dynamic per-milestone + per-part roadmap endpoint
//! (`POST /v1/memory/project/roadmap` via `engine_api::memory::project_roadmap()`).
//!
//! Keeps Watchman UI, `docs/ROADMAP.md`, and Proxy's `ProjectBrief.roadmap` synchronized
//! in real time — supporting dynamic milestone additions (`add`), per-milestone sub-part
//! additions (`add_part`), granular sub-part completion (`part_done` -> pings `@proxy`),
//! and Proxy-verified completion (`proxy_done`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, post_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectRoadmapPart {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub owns: String,
    #[serde(default)]
    pub test: String,
    /// `todo`, `doing`, or `done`.
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub at: i64,
}

impl ProjectRoadmapPart {
    pub fn is_done(&self) -> bool {
        self.status.eq_ignore_ascii_case("done")
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectRoadmapMilestone {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    /// `pending`, `in progress`, `done`, or `committed`.
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub parts: Vec<ProjectRoadmapPart>,
}

impl ProjectRoadmapMilestone {
    pub fn is_done(&self) -> bool {
        matches!(self.status.as_str(), "done" | "committed")
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectRoadmapView {
    #[serde(default)]
    pub registered: bool,
    #[serde(default)]
    pub setup_done: bool,
    #[serde(default)]
    pub milestones: Vec<ProjectRoadmapMilestone>,
    #[serde(default)]
    pub next: Option<String>,
    #[serde(default)]
    pub finished: bool,
    #[serde(default)]
    pub stopped: bool,
}

impl ProjectRoadmapView {
    /// Counts `(done_milestones, total_milestones, done_parts, total_parts)`.
    pub fn counts(&self) -> (usize, usize, usize, usize) {
        let total_m = self.milestones.len();
        let done_m = self.milestones.iter().filter(|m| m.is_done()).count();
        let mut total_p = 0usize;
        let mut done_p = 0usize;
        for m in &self.milestones {
            total_p += m.parts.len();
            done_p += m.parts.iter().filter(|p| p.is_done()).count();
        }
        (done_m, total_m, done_p, total_p)
    }
}

fn post_roadmap_ask(payload: Value, timeout_ms: u64) -> Result<ProjectRoadmapView, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::memory::project_roadmap(),
        payload,
        tok.as_deref(),
    )?;
    serde_json::from_value(v).map_err(|e| format!("invalid roadmap response: {e}"))
}

/// Fetches the live per-milestone + per-part roadmap for `cwd` (and triggers Proxy sync).
pub fn fetch_project_roadmap_live(cwd: &str) -> Result<ProjectRoadmapView, String> {
    if cwd.trim().is_empty() {
        return Ok(ProjectRoadmapView::default());
    }
    post_roadmap_ask(json!({ "cwd": cwd.trim(), "ask": "status" }), 6_000)
}

/// Dynamically appends a new milestone (`mN+1`) to `docs/ROADMAP.md` and syncs to Proxy.
pub fn add_roadmap_milestone_live(
    cwd: &str,
    title: &str,
    body: &str,
    parts: &[String],
) -> Result<ProjectRoadmapView, String> {
    if cwd.trim().is_empty() || title.trim().is_empty() {
        return Err("project path and milestone title are required".into());
    }
    post_roadmap_ask(
        json!({
            "cwd": cwd.trim(),
            "ask": "add",
            "title": title.trim(),
            "body": body.trim(),
            "parts": parts,
        }),
        8_000,
    )
}

/// Dynamically appends a new sub-part inside milestone `milestone_id` and syncs to Proxy.
pub fn add_roadmap_part_live(
    cwd: &str,
    milestone_id: &str,
    title: &str,
    owns: &str,
    test: &str,
) -> Result<ProjectRoadmapView, String> {
    if cwd.trim().is_empty() || milestone_id.trim().is_empty() || title.trim().is_empty() {
        return Err("project path, milestone id, and part title are required".into());
    }
    post_roadmap_ask(
        json!({
            "cwd": cwd.trim(),
            "ask": "add_part",
            "id": milestone_id.trim(),
            "title": title.trim(),
            "owns": owns.trim(),
            "test": test.trim(),
        }),
        8_000,
    )
}

/// Marks a specific per-milestone sub-part done, syncs to Proxy, and pings `@proxy` on the Board.
pub fn mark_roadmap_part_done_live(
    cwd: &str,
    milestone_id: &str,
    part_id: &str,
) -> Result<ProjectRoadmapView, String> {
    if cwd.trim().is_empty() || milestone_id.trim().is_empty() || part_id.trim().is_empty() {
        return Err("project path, milestone id, and part id are required".into());
    }
    post_roadmap_ask(
        json!({
            "cwd": cwd.trim(),
            "ask": "part_done",
            "id": milestone_id.trim(),
            "part_id": part_id.trim(),
        }),
        8_000,
    )
}

/// Requests Proxy-confirmed completion of a milestone (`mN`) or sub-part (`mN-...`) directly.
pub fn mark_roadmap_proxy_done_live(cwd: &str, id: &str) -> Result<ProjectRoadmapView, String> {
    if cwd.trim().is_empty() || id.trim().is_empty() {
        return Err("project path and milestone/part id are required".into());
    }
    post_roadmap_ask(
        json!({
            "cwd": cwd.trim(),
            "ask": "proxy_done",
            "id": id.trim(),
        }),
        8_000,
    )
}

/// Losslessly parses a `ProjectBrief.roadmap` entry from `/v1/owner/proxy` JSON,
/// preserving `milestone_id`, `body`, and all per-milestone `parts` across round-trip saves.
pub(crate) fn parse_proxy_roadmap_item(r: &Value) -> super::automations_full::RoadmapItem {
    let str_f = |k: &str| {
        r.get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let status = {
        let s = str_f("status");
        if s.is_empty() { "todo".into() } else { s }
    };
    let parts = r
        .get("parts")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|p| serde_json::from_value::<ProjectRoadmapPart>(p.clone()).ok())
                .collect()
        })
        .unwrap_or_default();
    super::automations_full::RoadmapItem {
        id: str_f("id"),
        title: str_f("title"),
        status,
        note: str_f("note"),
        at: r.get("at").and_then(Value::as_i64).unwrap_or(0),
        milestone_id: str_f("milestone_id"),
        body: str_f("body"),
        parts,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_per_milestone_and_per_part_roadmap_view_and_counts() {
        let sample = json!({
            "registered": true,
            "setup_done": true,
            "next": "m2",
            "finished": false,
            "stopped": false,
            "milestones": [
                {
                    "id": "m1",
                    "title": "Foundation",
                    "status": "committed",
                    "body": "Docs & layout",
                    "parts": [
                        {"id": "m1-docs", "title": "Docs", "owns": "docs/**", "test": "check.ps1", "status": "done"},
                        {"id": "m1-layout", "title": "Layout", "owns": ".incord/**", "test": "layout status", "status": "done"}
                    ]
                },
                {
                    "id": "m2",
                    "title": "Core Parity",
                    "status": "in progress",
                    "body": "APIs & terminal",
                    "parts": [
                        {"id": "m2-apis", "title": "API Bridges", "owns": "engine_api.rs", "test": "cargo test", "status": "done"},
                        {"id": "m2-term", "title": "Terminal", "owns": "watchman-term/**", "test": "cargo test -p watchman-term", "status": "doing"}
                    ]
                }
            ]
        });
        let view: ProjectRoadmapView = serde_json::from_value(sample).expect("parse view");
        assert_eq!(view.counts(), (1, 2, 3, 4));
        assert!(view.milestones[0].is_done());
        assert!(!view.milestones[1].is_done());
        assert!(view.milestones[1].parts[0].is_done());
        assert!(!view.milestones[1].parts[1].is_done());
        assert!(add_roadmap_milestone_live("", "Test", "", &[]).is_err());
        assert!(add_roadmap_part_live("D:/P", "", "Part", "", "").is_err());

        // Regression test (Audit Finding #1): ProxyConfig parse -> proxy_config_to_json preserves
        // `milestone_id`, `body`, and every per-milestone `part` losslessly across saves.
        let proxy_json = json!({
            "briefs": [{
                "project": "D:/Projects/Watchman-RUST",
                "watch_agent": true,
                "handoff": true,
                "roadmap": [{
                    "id": "m1",
                    "milestone_id": "m1",
                    "title": "Foundation",
                    "status": "doing",
                    "body": "Docs & layout",
                    "note": "in flight",
                    "at": 1700000000,
                    "parts": [
                        {"id": "m1-docs", "title": "Docs", "owns": "docs/**", "test": "check.ps1", "status": "done", "note": "ok", "at": 1700000001}
                    ]
                }]
            }]
        });
        let parsed_cfg = crate::memory_engine::parse_proxy_config(&proxy_json);
        let serialized = crate::memory_engine::proxy_config_to_json(&parsed_cfg);
        let rm0 = &serialized["briefs"][0]["roadmap"][0];
        assert_eq!(rm0["milestone_id"], "m1");
        assert_eq!(rm0["body"], "Docs & layout");
        assert_eq!(rm0["parts"][0]["id"], "m1-docs");
        assert_eq!(rm0["parts"][0]["owns"], "docs/**");
        assert_eq!(rm0["parts"][0]["status"], "done");
        assert_eq!(rm0["parts"][0]["note"], "ok");
    }
}
