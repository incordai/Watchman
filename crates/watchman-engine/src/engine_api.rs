//! SINGLE canonical endpoint config for ALL local Incord services (`inmem`, `inagent`, `inbrowse`, `incu`)
//! and Incord Cloud (`CLOUD_API`).
//!
//! Direct 1:1 Rust counterpart to:
//! - `D:\Projects\watchman\src\config\engineApi.ts`
//! - `D:\Projects\watchman\src\features\chat\model\inagentClient.ts`
//! - `D:\Projects\watchman\src-tauri\src\agents\incu_service.rs`
//!
//! - EVERY API path lives here — zero scattered string literals across feature modules.
//! - ZERO hardcoded `/v1/` prefixes — every URL is assembled dynamically through
//!   `inmem_api_url` / `inagent_api_url` / `inbrowse_api_url` / `incu_api_url` using `api_version()`.
//! - A unit test (`no_scattered_inmem_api_url_literals_outside_engine_api`) enforces that
//!   no other file in `watchman-engine/src` bypasses this config.

#![deny(unsafe_code)]

use crate::{
    custom_service_api_url, inagent_api_url, inbrowse_base_url, incu_api_url, inmem_api_url,
    inmem_base_url, insi_errors_api_url, insi_http_api_url, inveda_api_url, url_encode,
};

pub mod registry {
    use super::*;

    pub fn spaces() -> String {
        inmem_api_url("memory/registry/spaces")
    }
    pub fn projects() -> String {
        inmem_api_url("memory/registry/projects")
    }
    pub fn remove_project() -> String {
        inmem_api_url("memory/registry/projects/remove")
    }
    pub fn resolve(cwd: &str) -> String {
        inmem_api_url(&format!("memory/registry/resolve?cwd={}", url_encode(cwd)))
    }
}

pub mod research {
    use super::*;

    pub fn query() -> String {
        inmem_api_url("memory/research")
    }
    pub fn context() -> String {
        inmem_api_url("memory/research/context")
    }
    pub fn categories() -> String {
        inmem_api_url("memory/research/categories")
    }
    pub fn keys() -> String {
        inmem_api_url("memory/research/keys")
    }
    pub fn settings() -> String {
        inmem_api_url("memory/research/settings")
    }
}

pub mod memory {
    use super::*;

    pub fn health() -> String {
        inmem_api_url("memory/health")
    }
    pub fn groups() -> String {
        inmem_api_url("memory/groups")
    }
    pub fn mcp() -> String {
        inmem_api_url("memory/mcp")
    }
    pub fn embeddings() -> String {
        inmem_api_url("memory/embeddings")
    }
    pub fn sessions_for_project(project: &str, limit: usize) -> String {
        inmem_api_url(&format!(
            "memory/sessions?project={}&limit={limit}",
            url_encode(project)
        ))
    }
    pub fn sync_status() -> String {
        inmem_api_url("memory/sync-status")
    }
    pub fn link_account() -> String {
        inmem_api_url("memory/link-account")
    }
    pub fn unlink_account() -> String {
        inmem_api_url("memory/unlink-account")
    }
    pub fn search() -> String {
        inmem_api_url("memory/search")
    }
    /// Canonical Inmem Knowledge Graph node upsert/list endpoint (`POST/GET /v1/memory/graph/nodes`).
    /// Topic: prospect intelligence graph
    pub fn graph_nodes() -> String {
        inmem_api_url("memory/graph/nodes")
    }
    pub fn session_temp() -> String {
        inmem_api_url("memory/session/temp")
    }
    pub fn messages_batch() -> String {
        inmem_api_url("memory/messages/batch")
    }
    pub fn prompt_read() -> String {
        inmem_api_url("memory/prompt/read")
    }
    pub fn intake_pack() -> String {
        inmem_api_url("memory/intake/pack")
    }
    pub fn intake_state() -> String {
        inmem_api_url("memory/intake/state")
    }
    pub fn intake_state_query(session_id: Option<&str>, cwd: Option<&str>) -> String {
        let mut qs = Vec::new();
        if let Some(s) = session_id.map(str::trim).filter(|s| !s.is_empty()) {
            qs.push(format!("session_id={}", url_encode(s)));
        }
        if let Some(c) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
            qs.push(format!("cwd={}", url_encode(c)));
        }
        if qs.is_empty() {
            intake_state()
        } else {
            inmem_api_url(&format!("memory/intake/state?{}", qs.join("&")))
        }
    }
    /// Returns the Inmem HTTP memory index discovery endpoint URL.
    /// Topic: engine api
    pub fn index() -> String {
        inmem_api_url("memory/index")
    }
    /// Returns the Inmem HTTP memory tool-list discovery endpoint URL.
    /// Topic: engine api
    pub fn tools_list() -> String {
        inmem_api_url("memory/tools")
    }
    pub fn tool(name: &str) -> String {
        inmem_api_url(&format!("memory/tools/{}", url_encode(name)))
    }
    pub fn intake_busy_route() -> String {
        inmem_api_url("memory/intake/busy_route")
    }
    pub fn user_chat_search(query: &str) -> String {
        inmem_api_url(&format!("memory/user_chat/search?{query}"))
    }
    pub fn run_begin() -> String {
        inmem_api_url("memory/run/begin")
    }
    pub fn run_close() -> String {
        inmem_api_url("memory/run/close")
    }
    pub fn refile() -> String {
        inmem_api_url("memory/projects/refile")
    }
    pub fn lesson_write() -> String {
        inmem_api_url("memory/lesson_write")
    }
    pub fn handoff(cwd: &str) -> String {
        inmem_api_url(&format!("memory/handoff?cwd={}", url_encode(cwd)))
    }
    pub fn handoff_save() -> String {
        inmem_api_url("memory/handoff")
    }
    pub fn topics_for(cwd: &str, text: &str) -> String {
        inmem_api_url(&format!(
            "memory/topics_for?cwd={}&text={}",
            url_encode(cwd),
            url_encode(text)
        ))
    }
    pub fn topics(query: &str) -> String {
        inmem_api_url(&format!("memory/topics?{query}"))
    }
    pub fn topic(id: &str, cwd: &str, limit: usize) -> String {
        inmem_api_url(&format!(
            "memory/topics/{}?cwd={}&limit={limit}",
            url_encode(id),
            url_encode(cwd)
        ))
    }
    pub fn topic_in_project(id: &str, project: &str, limit: usize) -> String {
        inmem_api_url(&format!(
            "memory/topics/{}?project={}&limit={limit}",
            url_encode(id),
            url_encode(project)
        ))
    }
    pub fn topic_rename(id: &str) -> String {
        inmem_api_url(&format!("memory/topics/{}", url_encode(id)))
    }
    pub fn topic_merges(project: &str) -> String {
        inmem_api_url(&format!(
            "memory/topics/merges?project={}",
            url_encode(project)
        ))
    }
    pub fn topic_undo_merge() -> String {
        inmem_api_url("memory/topics/merges/undo")
    }
    pub fn project_facts(cwd: &str) -> String {
        inmem_api_url(&format!("memory/project/facts?cwd={}", url_encode(cwd)))
    }
    pub fn project_roadmap() -> String {
        inmem_api_url("memory/project/roadmap")
    }
    pub fn project_setup() -> String {
        inmem_api_url("memory/project/setup")
    }
    pub fn session(session_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/session?session_id={}",
            url_encode(session_id)
        ))
    }
    pub fn session_saved_state() -> String {
        inmem_api_url("memory/session/saved-state")
    }
    pub fn session_packet(session_id: Option<&str>, cwd: &str, budget_tokens: usize) -> String {
        match session_id.filter(|s| !s.is_empty()) {
            Some(sid) => inmem_api_url(&format!(
                "memory/session/packet?session_id={}&cwd={}&budget_tokens={budget_tokens}",
                url_encode(sid),
                url_encode(cwd)
            )),
            None => inmem_api_url(&format!(
                "memory/session/packet?cwd={}&budget_tokens={budget_tokens}",
                url_encode(cwd)
            )),
        }
    }
    pub fn sessions(cwd: &str, limit: usize) -> String {
        inmem_api_url(&format!(
            "memory/sessions?cwd={}&limit={limit}",
            url_encode(cwd)
        ))
    }
    pub fn capture_watchman() -> String {
        inmem_api_url("memory/capture/watchman")
    }
    pub fn tools_incord_call() -> String {
        inmem_api_url("memory/tools/incord_call")
    }
    pub fn llm_chat_completions() -> String {
        inmem_api_url("memory/llm/chat/completions")
    }
    pub fn capture_watchman_state(watchman_session_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/capture/watchman/state?watchman_session_id={}",
            url_encode(watchman_session_id)
        ))
    }
    pub fn capture_watchman_stuck() -> String {
        inmem_api_url("memory/capture/watchman/stuck")
    }
    pub fn claude_mod() -> String {
        inmem_api_url("memory/claude-mod")
    }
    pub fn providers() -> String {
        inmem_api_url("memory/providers")
    }
    pub fn provider_hooks(id: &str) -> String {
        inmem_api_url(&format!("memory/providers/{}/hooks", url_encode(id)))
    }
    pub fn provider_profiles(id: &str) -> String {
        inmem_api_url(&format!("memory/providers/{}/profiles", url_encode(id)))
    }
    pub fn skills(cwd: &str) -> String {
        if cwd.is_empty() {
            inmem_api_url("memory/skills")
        } else {
            inmem_api_url(&format!("memory/skills?cwd={}", url_encode(cwd)))
        }
    }
    pub fn skill_add() -> String {
        inmem_api_url("memory/skills/add")
    }
    pub fn skill_enable() -> String {
        inmem_api_url("memory/skills/enable")
    }
    pub fn skill_category() -> String {
        inmem_api_url("memory/skills/category")
    }
    pub fn skill_project() -> String {
        inmem_api_url("memory/skills/project")
    }
    pub fn tasks(cwd: &str) -> String {
        if cwd.is_empty() {
            inmem_api_url("memory/tasks")
        } else {
            inmem_api_url(&format!("memory/tasks?cwd={}", url_encode(cwd)))
        }
    }
    pub fn task_repo_map() -> String {
        inmem_api_url("memory/tasks/repo-map")
    }
    pub fn task(id: &str, cwd: &str) -> String {
        inmem_api_url(&format!(
            "memory/tasks/{}?cwd={}",
            url_encode(id),
            url_encode(cwd)
        ))
    }
    pub fn task_scratchpad(id: &str) -> String {
        inmem_api_url(&format!("memory/tasks/{}/scratchpad", url_encode(id)))
    }
    pub fn task_handoff(id: &str) -> String {
        inmem_api_url(&format!("memory/tasks/{}/handoff", url_encode(id)))
    }
    pub fn task_review(id: &str) -> String {
        inmem_api_url(&format!("memory/tasks/{}/review", url_encode(id)))
    }
    pub fn task_gate(id: &str) -> String {
        inmem_api_url(&format!("memory/tasks/{}/gate", url_encode(id)))
    }
    pub fn task_tests(id: &str) -> String {
        inmem_api_url(&format!("memory/tasks/{}/tests", url_encode(id)))
    }
    pub fn task_trace(id: &str) -> String {
        inmem_api_url(&format!("memory/tasks/{}/trace", url_encode(id)))
    }
    pub fn task_state(id: &str) -> String {
        inmem_api_url(&format!("memory/tasks/{}/state", url_encode(id)))
    }
}

pub mod user_chat {
    use super::*;

    pub fn list(limit: usize) -> String {
        inmem_api_url(&format!("memory/user_chat?limit={limit}"))
    }
    pub fn search(query: &str, limit: usize, live: bool) -> String {
        inmem_api_url(&format!(
            "memory/user_chat/search?q={}&limit={limit}{}",
            url_encode(query),
            if live { "&live=1" } else { "" }
        ))
    }
    pub fn conversation(conv_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/user_chat/conversations/{}",
            url_encode(conv_id)
        ))
    }
    pub fn conversation_page(conv_id: &str, limit: Option<usize>, after: Option<&str>) -> String {
        let mut qs = Vec::new();
        if let Some(lim) = limit {
            qs.push(format!("limit={lim}"));
        }
        if let Some(a) = after
            && !a.trim().is_empty()
        {
            qs.push(format!("after={}", url_encode(a.trim())));
        }
        if qs.is_empty() {
            conversation(conv_id)
        } else {
            inmem_api_url(&format!(
                "memory/user_chat/conversations/{}?{}",
                url_encode(conv_id),
                qs.join("&")
            ))
        }
    }
}

pub mod conversations {
    use super::*;

    pub fn list() -> String {
        inmem_api_url("memory/conversations")
    }
    pub fn messages(conv_id: &str, limit: usize) -> String {
        inmem_api_url(&format!(
            "memory/conversations/{}/messages?limit={limit}",
            url_encode(conv_id)
        ))
    }
    pub fn messages_page(conv_id: &str, offset: usize) -> String {
        inmem_api_url(&format!(
            "memory/conversations/{}/messages?user_id=&offset={offset}",
            url_encode(conv_id)
        ))
    }
    pub fn remove(conv_id: &str) -> String {
        inmem_api_url(&format!("memory/conversations/{}", url_encode(conv_id)))
    }
}

pub mod graph {
    use super::*;

    /// Topic: knowledge graph API
    pub fn export() -> String {
        inmem_api_url("memory/graph/export")
    }
    /// Topic: knowledge graph API
    pub fn nodes() -> String {
        inmem_api_url("memory/graph/nodes")
    }
    /// Topic: knowledge graph API
    pub fn query() -> String {
        inmem_api_url("memory/graph/query")
    }
}

pub mod settings {
    use super::*;

    pub fn projects() -> String {
        inmem_api_url("memory/settings/projects")
    }
    pub fn registry_projects() -> String {
        inmem_api_url("memory/registry/projects")
    }
    pub fn jobs() -> String {
        inmem_api_url("memory/settings/jobs")
    }
    pub fn jobs_run() -> String {
        inmem_api_url("memory/settings/jobs/run")
    }
    pub fn agent_models() -> String {
        inmem_api_url("memory/settings/agent-models")
    }
    pub fn agents() -> String {
        inmem_api_url("memory/agents")
    }
    pub fn active_cli() -> String {
        inmem_api_url("memory/settings/active-cli")
    }
    pub fn llm() -> String {
        inmem_api_url("memory/settings/llm")
    }
    pub fn api_credits() -> String {
        inmem_api_url("memory/agents/incode/credits")
    }
    pub fn api_credits_failure() -> String {
        inmem_api_url("memory/agents/incode/credits/failure")
    }
    pub fn api_chat() -> String {
        inmem_api_url("memory/agents/incode/chat")
    }
    pub fn incode_keys() -> String {
        inmem_api_url("memory/agents/incode/keys")
    }
    pub fn api_pool(refresh: bool) -> String {
        if refresh {
            inmem_api_url("memory/agents/api-pool?refresh=1")
        } else {
            inmem_api_url("memory/agents/api-pool")
        }
    }
    pub fn api_pool_config() -> String {
        inmem_api_url("memory/agents/api-pool/config")
    }
    pub fn api_pool_keys() -> String {
        inmem_api_url("memory/agents/api-pool/keys")
    }
    pub fn api_pool_key(id: &str) -> String {
        inmem_api_url(&format!("memory/agents/api-pool/keys/{}", url_encode(id)))
    }
    pub fn api_pool_key_reset(id: &str) -> String {
        inmem_api_url(&format!(
            "memory/agents/api-pool/keys/{}/reset",
            url_encode(id)
        ))
    }
    pub fn api_pool_chat() -> String {
        inmem_api_url("memory/agents/api-pool/chat")
    }
    pub fn api_pool_translate() -> String {
        inmem_api_url("memory/agents/api-pool/translate")
    }
    pub fn api_pool_gemini_live_session() -> String {
        inmem_api_url("memory/agents/api-pool/gemini-live/session")
    }
    pub fn embed() -> String {
        inmem_api_url("memory/settings/embed")
    }
    pub fn subagents() -> String {
        inmem_api_url("memory/settings/subagents")
    }
    pub fn roadmap() -> String {
        inmem_api_url("memory/settings/roadmap")
    }
    pub fn heartbeat_timeout() -> String {
        inmem_api_url("memory/settings/heartbeat-timeout")
    }
    pub fn audit() -> String {
        inmem_api_url("memory/settings/audit")
    }
    pub fn audit_for(cwd: &str) -> String {
        if cwd.trim().is_empty() {
            audit()
        } else {
            inmem_api_url(&format!("memory/settings/audit?cwd={}", url_encode(cwd)))
        }
    }
    pub fn insi_run() -> String {
        inmem_api_url("memory/insi/run")
    }
    pub fn insi_report(cwd: &str) -> String {
        inmem_api_url(&format!("memory/insi/report?cwd={}", url_encode(cwd)))
    }
    /// On-call pre-commit Auditor + Insi worktree/milestone verification route.
    /// Topic: engine api
    pub fn verify_worktree() -> String {
        inmem_api_url("memory/verify/worktree")
    }
}

pub mod plugin_auth {
    use super::*;

    pub fn list() -> String {
        inmem_api_url("memory/plugins/auth")
    }
    pub fn key() -> String {
        inmem_api_url("memory/plugins/auth/key")
    }
    pub fn oauth() -> String {
        inmem_api_url("memory/plugins/auth/oauth")
    }
    pub fn sign_out() -> String {
        inmem_api_url("memory/plugins/auth/sign-out")
    }
}

pub mod github {
    use super::*;

    pub fn status() -> String {
        inmem_api_url("memory/github")
    }
    pub fn start() -> String {
        inmem_api_url("memory/github/device/start")
    }
    pub fn poll() -> String {
        inmem_api_url("memory/github/device/poll")
    }
    pub fn token() -> String {
        inmem_api_url("memory/github/token")
    }
    pub fn disconnect() -> String {
        inmem_api_url("memory/github/disconnect")
    }
}

pub mod guard {
    use super::*;

    pub fn enforcement() -> String {
        inmem_api_url("memory/enforcement")
    }
    pub fn approvals(cwd: &str) -> String {
        if cwd.is_empty() {
            inmem_api_url("memory/enforcement/approvals")
        } else {
            inmem_api_url(&format!(
                "memory/enforcement/approvals?cwd={}",
                url_encode(cwd)
            ))
        }
    }
    pub fn commit_scan() -> String {
        inmem_api_url("memory/guard/commit-scan")
    }
    pub fn baseline_adopt() -> String {
        inmem_api_url("memory/guard/baseline/adopt")
    }
}

pub mod rules {
    use super::*;

    pub fn list() -> String {
        inmem_api_url("memory/rules/manage")
    }
    pub fn edit() -> String {
        inmem_api_url("memory/rules")
    }
    pub fn select(top_k: usize, action: &str, query: &str) -> String {
        inmem_api_url(&format!(
            "memory/rules/for?top_k={top_k}&action={}&query={}",
            url_encode(action),
            url_encode(query)
        ))
    }
}

pub mod audit {
    use super::*;

    pub fn findings(cwd: &str) -> String {
        inmem_api_url(&format!("memory/audit/findings?cwd={}", url_encode(cwd)))
    }
    pub fn dismiss_finding(id: &str) -> String {
        inmem_api_url(&format!("memory/audit/findings/{}/dismiss", url_encode(id)))
    }
    pub fn clear_solved() -> String {
        inmem_api_url("memory/audit/findings/clear_solved")
    }
}

pub mod owner {
    use super::*;

    pub fn feed() -> String {
        inmem_api_url("owner/feed")
    }
    pub fn post() -> String {
        inmem_api_url("owner/post")
    }
    pub fn research() -> String {
        inmem_api_url("owner/research")
    }
    pub fn pending() -> String {
        inmem_api_url("owner/pending")
    }
    pub fn enqueue() -> String {
        inmem_api_url("owner/enqueue")
    }
    pub fn decide() -> String {
        inmem_api_url("owner/decide")
    }
    pub fn history() -> String {
        inmem_api_url("owner/history")
    }
    pub fn delivered() -> String {
        inmem_api_url("owner/delivered")
    }
    pub fn wait(token: &str, timeout_secs: u64) -> String {
        inmem_api_url(&format!(
            "owner/wait?token={}&timeout_secs={timeout_secs}",
            url_encode(token)
        ))
    }
    pub fn stream() -> String {
        inmem_api_url("owner/stream")
    }
    pub fn proxy() -> String {
        inmem_api_url("owner/proxy")
    }
    pub fn proxy_save(removals: &[String]) -> String {
        if removals.is_empty() {
            return proxy();
        }
        let qs = removals
            .iter()
            .map(|r| format!("removing={}", url_encode(r)))
            .collect::<Vec<_>>()
            .join("&");
        inmem_api_url(&format!("owner/proxy?{qs}"))
    }
    pub fn proxy_authority_get(project: &str) -> String {
        inmem_api_url(&format!(
            "owner/proxy/authority?project={}",
            url_encode(project)
        ))
    }
    pub fn proxy_authority_set() -> String {
        inmem_api_url("owner/proxy/authority")
    }
    pub fn team() -> String {
        inmem_api_url("owner/team")
    }
    pub fn key() -> String {
        inmem_api_url("owner/key")
    }
    pub fn channel() -> String {
        inmem_api_url("owner/channel")
    }
    pub fn meta() -> String {
        inmem_api_url("owner/meta")
    }
    pub fn subscribe() -> String {
        inmem_api_url("owner/subscribe")
    }
    pub fn notifications() -> String {
        inmem_api_url("memory/notifications/sse")
    }
    pub fn proxy_active(project: &str) -> String {
        inmem_api_url(&format!("owner/proxy/active?project={}", url_encode(project)))
    }
    pub fn status() -> String {
        inmem_api_url("owner/status")
    }
}

/// Verified `inmem` Design Kit & Studio file routes (`designBackgrounds.ts`, `designPalette.ts`, `DesignPage`).
pub mod design_kit {
    use super::*;

    pub fn backgrounds() -> String {
        inmem_api_url("design/backgrounds")
    }
    pub fn palette(seed: &str) -> String {
        if seed.trim().is_empty() {
            inmem_api_url("design/palette")
        } else {
            inmem_api_url(&format!("design/palette?seed={}", url_encode(seed.trim())))
        }
    }
    pub fn kit() -> String {
        inmem_api_url("design/kit")
    }
    /// Builds the versioned URL for a Studio file without hardcoding `/v1/` or allowing path traversal.
    /// Topic: engine api
    pub fn studio_file(name: &str) -> String {
        let clean = name.trim().trim_start_matches('/');
        // Use `crate::api_version()` so the version segment stays dynamic instead of hardcoding `v1/`.
        let ver_prefix = format!("{}/", crate::api_version());
        // Strip optional version (`/{api_version()}/`) and `memory/studio/files/` prefixes so every
        // caller routes through `inmem_api_url` with proper segment encoding and traversal rejection.
        let stripped = clean
            .strip_prefix(&ver_prefix)
            .or_else(|| clean.strip_prefix("v1/"))
            .unwrap_or(clean);
        let file_part = stripped
            .strip_prefix("memory/studio/files/")
            .or_else(|| stripped.strip_prefix("studio/files/"))
            .unwrap_or(stripped);
        // Use `rfind` directly (satisfies clippy::filter_next) to pick the final safe path segment.
        let safe_name = file_part
            .split(['/', '\\'])
            .rfind(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
            .unwrap_or("");
        inmem_api_url(&format!("memory/studio/files/{}", url_encode(safe_name)))
    }
}

/// Verified `inmem` OCR, Secrets Values, Tool Schema, Project Docs, Audit & Topic Proposal routes.
pub mod extended {
    use super::*;

    pub fn ocr() -> String {
        inmem_api_url("ocr")
    }
    pub fn secrets_values() -> String {
        inmem_api_url("memory/secrets/values")
    }
    pub fn tool_schema(name: &str) -> String {
        inmem_api_url(&format!("memory/tools/{}/schema", url_encode(name)))
    }
    pub fn audit_finding_resolve(id: &str) -> String {
        inmem_api_url(&format!(
            "memory/audit/findings/{}/resolve",
            url_encode(id)
        ))
    }
    pub fn audit_findings_clear() -> String {
        inmem_api_url("memory/audit/findings/clear")
    }
    pub fn project_docs() -> String {
        inmem_api_url("memory/project/docs")
    }
    pub fn project_docs_search() -> String {
        inmem_api_url("memory/project/docs/search")
    }
    pub fn project_docs_section() -> String {
        inmem_api_url("memory/project/docs/section")
    }
    pub fn project_status() -> String {
        inmem_api_url("memory/project/status")
    }
    pub fn registry_project_revive(id: &str) -> String {
        inmem_api_url(&format!(
            "memory/registry/projects/{}/revive",
            url_encode(id)
        ))
    }
    pub fn topics_proposals(cwd: &str) -> String {
        inmem_api_url(&format!("memory/topics/proposals?cwd={}", url_encode(cwd)))
    }
    pub fn topics_proposals_decide() -> String {
        inmem_api_url("memory/topics/proposals/decide")
    }
    pub fn topics_merge() -> String {
        inmem_api_url("memory/topics/merge")
    }
    pub fn topics_unmerge() -> String {
        inmem_api_url("memory/topics/unmerge")
    }
    pub fn orch_models_check() -> String {
        inmem_api_url("orch/models/check")
    }
}

pub mod user {
    use super::*;

    pub fn profile() -> String {
        inmem_api_url("memory/user/profile")
    }
}

pub mod dna {
    use super::*;

    pub fn snapshot() -> String {
        inmem_api_url("memory/dna/snapshot")
    }
    pub fn ai_kb_joke(seed: Option<&str>) -> String {
        match seed.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => inmem_api_url(&format!("memory/dna/ai/kb/joke?seed={}", url_encode(s))),
            None => inmem_api_url("memory/dna/ai/kb/joke"),
        }
    }
    pub fn query() -> String {
        inmem_api_url("memory/dna/query")
    }
    pub fn entry(table: &str, id: &str, owner_override: bool) -> String {
        inmem_api_url(&format!(
            "memory/dna/entry/{}/{}{}",
            url_encode(table),
            url_encode(id),
            if owner_override {
                "?owner_override=true"
            } else {
                ""
            }
        ))
    }
    pub fn grants() -> String {
        inmem_api_url("memory/dna/grants")
    }
    pub fn audit(limit: usize) -> String {
        inmem_api_url(&format!("memory/dna/audit?limit={limit}"))
    }
    pub fn ai(category: &str) -> String {
        if category.is_empty() {
            inmem_api_url("memory/dna/ai")
        } else {
            inmem_api_url(&format!("memory/dna/ai?category={}", url_encode(category)))
        }
    }
    pub fn ai_query() -> String {
        inmem_api_url("memory/dna/ai/query")
    }
    pub fn ai_refine() -> String {
        inmem_api_url("memory/dna/ai/refine")
    }
    pub fn ai_soul() -> String {
        inmem_api_url("memory/dna/ai/soul")
    }
    pub fn ai_soul_reflect() -> String {
        inmem_api_url("memory/dna/ai/soul/reflect")
    }
    pub fn ai_kb_status() -> String {
        inmem_api_url("memory/dna/ai/kb/status")
    }
    pub fn ai_kb_query() -> String {
        inmem_api_url("memory/dna/ai/kb/query")
    }
    pub fn ai_kb_ingest() -> String {
        inmem_api_url("memory/dna/ai/kb/ingest")
    }
    pub fn observe_run() -> String {
        inmem_api_url("memory/dna/observe/run")
    }
    pub fn watch_run() -> String {
        inmem_api_url("memory/dna/watch/run")
    }
    pub fn watch_alerts(limit: usize) -> String {
        inmem_api_url(&format!("memory/dna/watch/alerts?limit={limit}"))
    }
    pub fn assistant_settings() -> String {
        inmem_api_url("memory/assistant/settings")
    }
}

pub mod teams {
    use super::*;

    pub fn list() -> String {
        inmem_api_url("memory/teams")
    }
    pub fn join() -> String {
        inmem_api_url("memory/teams/join")
    }
    pub fn team(id: &str) -> String {
        inmem_api_url(&format!("memory/teams/{}", url_encode(id)))
    }
    pub fn members(id: &str) -> String {
        inmem_api_url(&format!("memory/teams/{}/members", url_encode(id)))
    }
    pub fn member(id: &str, user_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/teams/{}/members/{}",
            url_encode(id),
            url_encode(user_id)
        ))
    }
    pub fn member_role(id: &str, user_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/teams/{}/members/{}/role",
            url_encode(id),
            url_encode(user_id)
        ))
    }
    pub fn merge_policy(id: &str) -> String {
        inmem_api_url(&format!("memory/teams/{}/merge-policy", url_encode(id)))
    }
    pub fn invites(id: &str) -> String {
        inmem_api_url(&format!("memory/teams/{}/invites", url_encode(id)))
    }
    pub fn owner_invites(id: &str) -> String {
        inmem_api_url(&format!("memory/teams/{}/owner-invites", url_encode(id)))
    }
    pub fn sync_pause(id: &str) -> String {
        inmem_api_url(&format!("memory/teams/{}/sync-pause", url_encode(id)))
    }
    pub fn chat(id: &str) -> String {
        inmem_api_url(&format!("memory/teams/{}/chat", url_encode(id)))
    }
}

pub mod p2p {
    use super::*;

    pub fn bindings() -> String {
        inmem_api_url("memory/p2p/bindings")
    }
    pub fn bind() -> String {
        inmem_api_url("memory/p2p/bind")
    }
    pub fn unbind() -> String {
        inmem_api_url("memory/p2p/unbind")
    }
    pub fn team_key(team_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/p2p/bindings/{}/key",
            url_encode(team_id)
        ))
    }
    pub fn rotate_key(team_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/p2p/bindings/{}/rotate",
            url_encode(team_id)
        ))
    }
    pub fn grants(team_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/p2p/bindings/{}/grants",
            url_encode(team_id)
        ))
    }
    pub fn browse(path: &str) -> String {
        inmem_api_url(&format!("memory/p2p/browse?path={}", url_encode(path)))
    }
    pub fn peers(team_id: &str) -> String {
        inmem_api_url(&format!("memory/p2p/teams/{}/peers", url_encode(team_id)))
    }
    pub fn candidates(team_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/p2p/teams/{}/candidates",
            url_encode(team_id)
        ))
    }
    pub fn versions(team_id: &str, conv_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/p2p/teams/{}/versions?conv_id={}",
            url_encode(team_id),
            url_encode(conv_id)
        ))
    }
    pub fn merges(team_id: &str) -> String {
        inmem_api_url(&format!("memory/p2p/teams/{}/merges", url_encode(team_id)))
    }
    pub fn propose_merge(team_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/p2p/teams/{}/merge/propose",
            url_encode(team_id)
        ))
    }
    pub fn approve_merge(team_id: &str) -> String {
        inmem_api_url(&format!(
            "memory/p2p/teams/{}/merge/approve",
            url_encode(team_id)
        ))
    }
}

pub mod llm {
    use super::*;

    pub fn status() -> String {
        inmem_api_url("memory/llm/status")
    }
    pub fn chat_completions() -> String {
        inmem_api_url("memory/llm/chat/completions")
    }
    pub fn generate() -> String {
        inmem_api_url("memory/llm/generate")
    }
}

pub mod voice {
    use super::*;

    pub fn stt_status() -> String {
        inmem_api_url("memory/stt/status")
    }
    pub fn stt_transcribe(
        language: &str,
        prompt: &str,
        cwd: &str,
        keep_words: &[&str],
    ) -> String {
        let mut q = format!("language={}", url_encode(language));
        if !prompt.is_empty() {
            q.push_str(&format!("&prompt={}", url_encode(prompt)));
        }
        if !cwd.is_empty() {
            q.push_str(&format!("&cwd={}", url_encode(cwd)));
        }
        if !keep_words.is_empty() {
            let mut kept: Vec<String> = Vec::new();
            for raw in keep_words {
                let plain = raw.trim().to_ascii_lowercase();
                if plain.is_empty()
                    || plain.len() > 40
                    || plain.contains(',')
                    || plain.chars().any(|c| c.is_control())
                {
                    continue;
                }
                if !kept.contains(&plain) {
                    kept.push(plain);
                    if kept.len() == 160 {
                        break;
                    }
                }
            }
            if !kept.is_empty() {
                q.push_str(&format!("&keep_words={}", url_encode(&kept.join(","))));
            }
        }
        inmem_api_url(&format!("memory/stt/transcribe?{q}"))
    }
    pub fn tts_speak() -> String {
        inmem_api_url("memory/tts/speak")
    }
    pub fn tts_speak_stream() -> String {
        inmem_api_url("memory/tts/speak/stream")
    }
    pub fn tts_voices() -> String {
        inmem_api_url("memory/tts/voices")
    }
    pub fn tts_status() -> String {
        inmem_api_url("memory/tts/status")
    }
    pub fn models_status() -> String {
        inmem_api_url("memory/models/status")
    }
    pub fn models_replan() -> String {
        inmem_api_url("memory/models/replan")
    }
}

pub mod watchman_recorder {
    use super::*;

    pub fn tasks() -> String {
        inmem_api_url("memory/watchman/tasks")
    }
    pub fn report(task: &str, limit: usize) -> String {
        inmem_api_url(&format!(
            "memory/watchman/report?task={}&limit={limit}",
            url_encode(task)
        ))
    }
    pub fn recent(task: &str, limit: usize) -> String {
        inmem_api_url(&format!(
            "memory/watchman/recent?task={}&limit={limit}",
            url_encode(task)
        ))
    }
    pub fn handoff(task: &str, limit: usize) -> String {
        inmem_api_url(&format!(
            "memory/watchman/handoff?task={}&limit={limit}",
            url_encode(task)
        ))
    }

    /// URL for live adaptive tool-output optimization (`POST /v1/memory/watchman/optimize`).
    /// Topic: watchman adaptive
    pub fn optimize() -> String {
        inmem_api_url("memory/watchman/optimize")
    }

    /// URL for retrieving lossless redacted raw tool output (`GET /v1/memory/watchman/blob/{sha}`).
    /// Topic: watchman adaptive
    pub fn raw_blob(sha: &str) -> String {
        inmem_api_url(&format!("memory/watchman/blob/{}", url_encode(sha)))
    }

    /// URL for listing discovered tools and adaptive filters (`GET /v1/memory/watchman/filters`).
    /// Topic: watchman adaptive
    pub fn filters(task: &str) -> String {
        if task.trim().is_empty() {
            inmem_api_url("memory/watchman/filters")
        } else {
            inmem_api_url(&format!("memory/watchman/filters?task={}", url_encode(task)))
        }
    }

    /// URL for historical replay validation of adaptive filters (`POST /v1/memory/watchman/filters/replay`).
    /// Topic: watchman adaptive
    pub fn replay_filters() -> String {
        inmem_api_url("memory/watchman/filters/replay")
    }

    /// URL for per-tool token savings and latency telemetry (`GET /v1/memory/watchman/gain`).
    /// Topic: watchman adaptive
    pub fn gain(task: &str, days: u64) -> String {
        if task.trim().is_empty() {
            inmem_api_url(&format!("memory/watchman/gain?days={days}"))
        } else {
            inmem_api_url(&format!(
                "memory/watchman/gain?task={}&days={days}",
                url_encode(task)
            ))
        }
    }
}

pub mod orch {
    use super::*;

    pub fn plan_context() -> String {
        inmem_api_url("orch/plan/context")
    }
    pub fn proposals() -> String {
        inmem_api_url("orch/proposals")
    }
    pub fn proposal(id: &str) -> String {
        inmem_api_url(&format!("orch/proposals/{}", url_encode(id)))
    }
    pub fn proposal_response(id: &str) -> String {
        inmem_api_url(&format!("orch/proposals/{}/response", url_encode(id)))
    }
    pub fn proposal_approve(id: &str) -> String {
        inmem_api_url(&format!("orch/proposals/{}/approve", url_encode(id)))
    }
    pub fn runs(cwd: &str) -> String {
        inmem_api_url(&format!("orch/runs?cwd={}", url_encode(cwd)))
    }
    pub fn run(id: &str, cwd: &str) -> String {
        inmem_api_url(&format!(
            "orch/runs/{}?cwd={}",
            url_encode(id),
            url_encode(cwd)
        ))
    }
    /// Lightweight summary polling URL (`?summary=1`) avoiding multi-KB task result serialization.
    /// Topic: orchestrator summary polling
    pub fn run_summary(id: &str, cwd: &str) -> String {
        inmem_api_url(&format!(
            "orch/runs/{}?cwd={}&summary=1",
            url_encode(id),
            url_encode(cwd)
        ))
    }
    pub fn run_wait(id: &str, cwd: &str, rev: u64, timeout_s: u64) -> String {
        inmem_api_url(&format!(
            "orch/runs/{}/wait?cwd={}&rev={rev}&timeout_s={timeout_s}",
            url_encode(id),
            url_encode(cwd)
        ))
    }
    pub fn run_wake(id: &str) -> String {
        inmem_api_url(&format!("orch/runs/{}/wake", url_encode(id)))
    }
    pub fn run_actions(id: &str) -> String {
        inmem_api_url(&format!("orch/runs/{}/actions", url_encode(id)))
    }
    pub fn run_pause(id: &str) -> String {
        inmem_api_url(&format!("orch/runs/{}/pause", url_encode(id)))
    }
    pub fn run_resume(id: &str) -> String {
        inmem_api_url(&format!("orch/runs/{}/resume", url_encode(id)))
    }
    pub fn run_stop(id: &str) -> String {
        inmem_api_url(&format!("orch/runs/{}/stop", url_encode(id)))
    }
    pub fn run_facts(id: &str) -> String {
        inmem_api_url(&format!("orch/runs/{}/facts", url_encode(id)))
    }
    pub fn run_intents(
        id: &str,
        cwd: &str,
        host_id: &str,
        after: u64,
        timeout_s: u64,
    ) -> String {
        inmem_api_url(&format!(
            "orch/runs/{}/intents?cwd={}&host_id={}&after={after}&timeout_s={timeout_s}",
            url_encode(id),
            url_encode(cwd),
            url_encode(host_id)
        ))
    }
    pub fn intent_done(intent_id: &str) -> String {
        inmem_api_url(&format!("orch/intents/{}/done", url_encode(intent_id)))
    }
    pub fn models() -> String {
        inmem_api_url("orch/models")
    }
    pub fn models_refresh() -> String {
        inmem_api_url("orch/models/refresh")
    }
}

pub mod link {
    use super::*;

    pub fn account() -> String {
        inmem_api_url("link/account")
    }
    pub fn status() -> String {
        inmem_api_url("link/status")
    }
    pub fn pair_start() -> String {
        inmem_api_url("link/pair/start")
    }
    pub fn devices() -> String {
        inmem_api_url("link/devices")
    }
    pub fn local_ws() -> String {
        let base = inmem_base_url();
        let ws = if let Some(rest) = base.strip_prefix("https://") {
            format!("wss://{rest}")
        } else if let Some(rest) = base.strip_prefix("http://") {
            format!("ws://{rest}")
        } else {
            base
        };
        format!("{ws}/{}/link/local", crate::api_version())
    }
    pub fn device(id: &str) -> String {
        inmem_api_url(&format!("link/devices/{}", url_encode(id)))
    }
}

pub mod studio {
    use super::*;

    pub fn models() -> String {
        inmem_api_url("memory/studio/models")
    }
    pub fn generate() -> String {
        inmem_api_url("memory/studio/generate")
    }
    pub fn job(id: &str) -> String {
        inmem_api_url(&format!("memory/studio/jobs/{}", url_encode(id)))
    }
    pub fn history() -> String {
        inmem_api_url("memory/studio/history")
    }
    pub fn mcp() -> String {
        inmem_api_url("memory/studio/mcp")
    }
    pub fn delete_history(id: &str) -> String {
        inmem_api_url(&format!("memory/studio/history/{}", url_encode(id)))
    }
    pub fn plan() -> String {
        inmem_api_url("memory/studio/plan")
    }
}

pub mod privacy {
    use super::*;

    pub fn settings() -> String {
        inmem_api_url("memory/privacy/settings")
    }
    pub fn ai_view() -> String {
        inmem_api_url("memory/privacy/ai-view")
    }
    pub fn profile() -> String {
        inmem_api_url("memory/privacy/profile")
    }
    pub fn vault() -> String {
        inmem_api_url("memory/privacy/vault")
    }
    pub fn vault_item(id: &str) -> String {
        inmem_api_url(&format!("memory/privacy/vault/{}", url_encode(id)))
    }
    pub fn tokenize() -> String {
        inmem_api_url("memory/privacy/tokenize")
    }
    pub fn detokenize() -> String {
        inmem_api_url("memory/privacy/detokenize")
    }
    pub fn resolve() -> String {
        inmem_api_url("memory/privacy/resolve")
    }
    pub fn crypto() -> String {
        inmem_api_url("memory/privacy/crypto")
    }
    pub fn crypto_config() -> String {
        inmem_api_url("memory/privacy/crypto/config")
    }
    pub fn crypto_wallets() -> String {
        inmem_api_url("memory/privacy/crypto/wallets")
    }
    pub fn crypto_wallet(id: &str) -> String {
        inmem_api_url(&format!("memory/privacy/crypto/wallets/{}", url_encode(id)))
    }
    pub fn crypto_prepare() -> String {
        inmem_api_url("memory/privacy/crypto/prepare")
    }
    pub fn crypto_requests() -> String {
        inmem_api_url("memory/privacy/crypto/requests")
    }
    pub fn crypto_request_status(id: &str) -> String {
        inmem_api_url(&format!(
            "memory/privacy/crypto/requests/{}/status",
            url_encode(id)
        ))
    }
}

pub mod wag {
    use super::*;

    pub fn jwks() -> String {
        format!("{}/.well-known/jwks.json", inmem_base_url())
    }
    pub fn openid_configuration() -> String {
        format!("{}/.well-known/openid-configuration", inmem_base_url())
    }
    pub fn oauth_token() -> String {
        format!("{}/oauth/token", inmem_base_url())
    }
    pub fn status() -> String {
        inmem_api_url("memory/wag/status")
    }
    pub fn rotate_keys() -> String {
        inmem_api_url("memory/wag/keys/rotate")
    }
    pub fn issue() -> String {
        inmem_api_url("memory/wag/issue")
    }
    pub fn verify() -> String {
        inmem_api_url("memory/wag/verify")
    }
    pub fn revoke() -> String {
        inmem_api_url("memory/wag/revoke")
    }
    pub fn grants() -> String {
        inmem_api_url("memory/wag/grants")
    }
    pub fn audit() -> String {
        inmem_api_url("memory/wag/audit")
    }
    pub fn providers() -> String {
        inmem_api_url("memory/wag/providers")
    }
    pub fn provider(id: &str) -> String {
        inmem_api_url(&format!("memory/wag/providers/{}", url_encode(id)))
    }
    pub fn exchange() -> String {
        inmem_api_url("memory/wag/exchange")
    }
}

pub mod agents {
    use super::*;

    pub fn live() -> String {
        inmem_api_url("agents/live")
    }
    pub fn peers(cwd: &str) -> String {
        if cwd.trim().is_empty() {
            inmem_api_url("agents/peers")
        } else {
            inmem_api_url(&format!("agents/peers?cwd={}", url_encode(cwd.trim())))
        }
    }
    pub fn message() -> String {
        inmem_api_url("agents/message")
    }
    pub fn heal() -> String {
        inmem_api_url("memory/agents/heal")
    }
}

/// Verified `inagent :9186` routes from `D:\Projects\watchman\src\features\chat\model\inagentClient.ts`.
pub mod inagent {
    use super::*;

    pub fn classify() -> String {
        inagent_api_url("personal/classify")
    }
    pub fn feed(date: &str) -> String {
        inagent_api_url(&format!("personal/feed?date={}", url_encode(date)))
    }
    pub fn approval_decide(card_id: i64) -> String {
        inagent_api_url(&format!("personal/approvals/{card_id}/decide"))
    }
    pub fn action_undo(action_id: &str) -> String {
        inagent_api_url(&format!("personal/actions/{}/undo", url_encode(action_id)))
    }
    pub fn context_live(location: &str) -> String {
        if location.trim().is_empty() {
            inagent_api_url("personal/context/live")
        } else {
            inagent_api_url(&format!(
                "personal/context/live?location={}",
                url_encode(location.trim())
            ))
        }
    }
    pub fn collect_run() -> String {
        inagent_api_url("personal/collect/run")
    }
    pub fn briefing_daily() -> String {
        inagent_api_url("personal/briefing/daily")
    }
    pub fn scheduler_trigger() -> String {
        inagent_api_url("personal/scheduler/trigger")
    }
    pub fn connectors_permissions() -> String {
        inagent_api_url("personal/connectors/permissions")
    }
    pub fn connectors_promote() -> String {
        inagent_api_url("personal/connectors/permissions/promote")
    }
    pub fn connectors_context() -> String {
        inagent_api_url("personal/connectors/context")
    }
    pub fn connectors_live_status() -> String {
        inagent_api_url("personal/connectors/live/status")
    }
    pub fn oauth_status() -> String {
        inagent_api_url("personal/oauth/status")
    }
    pub fn oauth_token() -> String {
        inagent_api_url("personal/oauth/token")
    }
    pub fn oauth_token_delete(provider: &str) -> String {
        inagent_api_url(&format!("personal/oauth/token/{}", url_encode(provider)))
    }
    pub fn whatsapp_status() -> String {
        inagent_api_url("personal/whatsapp/status")
    }
    pub fn whatsapp_connect() -> String {
        inagent_api_url("personal/whatsapp/connect")
    }
    pub fn whatsapp_pair_code() -> String {
        inagent_api_url("personal/whatsapp/pair-code")
    }
    pub fn whatsapp_disconnect() -> String {
        inagent_api_url("personal/whatsapp/disconnect")
    }
    pub fn email_access() -> String {
        inagent_api_url("personal/email/access")
    }
    pub fn email_mailbox(folder: &str, account: Option<&str>) -> String {
        let mut q = format!("folder={}", url_encode(folder));
        if let Some(acc) = account.filter(|s| !s.is_empty()) {
            q.push_str(&format!("&account={}", url_encode(acc)));
        }
        inagent_api_url(&format!("personal/email/mailbox?{q}"))
    }
    pub fn email_message(id: &str, folder: &str) -> String {
        inagent_api_url(&format!(
            "personal/email/message?id={}&folder={}",
            url_encode(id),
            url_encode(folder)
        ))
    }
    pub fn email_draft() -> String {
        inagent_api_url("personal/email/draft")
    }
    /// Company email accounts & per-pool sender readiness endpoint.
    /// Topic: uma email access
    pub fn email_accounts() -> String {
        inagent_api_url("personal/email/accounts")
    }
    /// Platform-native formatting, Markdown & hashtag rules endpoint.
    /// Topic: platform posting rules
    pub fn platform_rules() -> String {
        inagent_api_url("personal/platform/rules")
    }
    /// Separated Investor vs. User email templates collection endpoint.
    /// Topic: uma email templates
    pub fn outreach_templates(pool: Option<&str>) -> String {
        match pool.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => inagent_api_url(&format!("personal/outreach/templates?pool={}", url_encode(p))),
            None => inagent_api_url("personal/outreach/templates"),
        }
    }
    /// Single email template delete/reset endpoint by id.
    /// Topic: uma email templates
    pub fn outreach_template(id: &str) -> String {
        inagent_api_url(&format!("personal/outreach/templates/{}", url_encode(id)))
    }
    pub fn draft_social() -> String {
        inagent_api_url("personal/draft/social")
    }
    pub fn social_growth() -> String {
        inagent_api_url("personal/social/growth")
    }
    pub fn social_growth_refresh() -> String {
        inagent_api_url("personal/social/growth/refresh")
    }
    pub fn social_growth_config() -> String {
        inagent_api_url("personal/social/growth/config")
    }
    pub fn social_schedule() -> String {
        inagent_api_url("personal/social/schedule")
    }
    pub fn social_schedule_item(id: &str) -> String {
        inagent_api_url(&format!("personal/social/schedule/{}", url_encode(id)))
    }
    pub fn social_schedule_flush() -> String {
        inagent_api_url("personal/social/schedule/flush")
    }
    pub fn social_best_times() -> String {
        inagent_api_url("personal/social/best-times")
    }
    pub fn x_growth() -> String {
        inagent_api_url("personal/x/growth")
    }
    pub fn research_template() -> String {
        inagent_api_url("personal/research/template")
    }
    pub fn research_template_run() -> String {
        inagent_api_url("personal/research/template/run")
    }
    pub fn research_template_signals() -> String {
        inagent_api_url("personal/research/template/signals")
    }
    pub fn inbrowse_capabilities() -> String {
        inagent_api_url("personal/inbrowse/capabilities")
    }
    pub fn inbrowse_fetch() -> String {
        inagent_api_url("personal/inbrowse/fetch")
    }
    pub fn inbrowse_extract() -> String {
        inagent_api_url("personal/inbrowse/extract")
    }
    pub fn inbrowse_dork() -> String {
        inagent_api_url("personal/inbrowse/dork")
    }
    pub fn inbrowse_scrape_emails() -> String {
        inagent_api_url("personal/inbrowse/scrape-emails")
    }
    pub fn inbrowse_tool() -> String {
        inagent_api_url("personal/inbrowse/tool")
    }
    pub fn outreach_status() -> String {
        inagent_api_url("personal/outreach/status")
    }
    pub fn outreach_config() -> String {
        inagent_api_url("personal/outreach/config")
    }
    pub fn outreach_prospect() -> String {
        inagent_api_url("personal/outreach/prospect")
    }
    pub fn outreach_enrich() -> String {
        inagent_api_url("personal/outreach/enrich")
    }
    pub fn outreach_draft() -> String {
        inagent_api_url("personal/outreach/draft")
    }
    pub fn outreach_suppress() -> String {
        inagent_api_url("personal/outreach/suppress")
    }
    pub fn outreach_dna() -> String {
        inagent_api_url("personal/outreach/dna")
    }
    /// Strictly pool-separated batch import from `prospect_graph.redb` into `inagent`.
    /// Topic: uma outreach architecture
    pub fn outreach_import_bi() -> String {
        inagent_api_url("personal/outreach/import_bi")
    }
    /// Per-project Investor vs. User/Customer outreach playbooks endpoint.
    /// Topic: uma outreach architecture
    pub fn outreach_playbooks() -> String {
        inagent_api_url("personal/outreach/playbooks")
    }
    /// Multi-turn Reply-on-Reply inbound processor (intent, project memory, objection, referral, snooze, calendar).
    /// Topic: uma outreach architecture
    pub fn outreach_reply() -> String {
        inagent_api_url("personal/outreach/reply")
    }
    /// Follow-up cadence sweep endpoint (auto-skips replied, snoozed, booked, and suppressed leads).
    /// Topic: uma outreach architecture
    pub fn outreach_followups_run() -> String {
        inagent_api_url("personal/outreach/followups/run")
    }
    /// Closed-loop conversion outcome telemetry endpoint feeding per-pool stats and AI DNA.
    /// Topic: uma outreach architecture
    pub fn outreach_outcome() -> String {
        inagent_api_url("personal/outreach/outcome")
    }
    pub fn email_cleanup() -> String {
        inagent_api_url("personal/email/cleanup")
    }
    pub fn judge_record() -> String {
        inagent_api_url("personal/judge/record")
    }
    pub fn judge_status() -> String {
        inagent_api_url("personal/judge/status")
    }
    pub fn judge_run() -> String {
        inagent_api_url("personal/judge/run")
    }
    pub fn x_growth_refresh() -> String {
        inagent_api_url("personal/x/growth/refresh")
    }
    pub fn x_growth_config() -> String {
        inagent_api_url("personal/x/growth/config")
    }
    pub fn calendar_providers() -> String {
        inagent_api_url("personal/calendar/providers")
    }
    pub fn calendar_free_busy() -> String {
        inagent_api_url("personal/calendar/free-busy")
    }
    pub fn calendar_book() -> String {
        inagent_api_url("personal/calendar/book")
    }
    pub fn outbound_queue() -> String {
        inagent_api_url("personal/outbound/queue")
    }
    pub fn scheduler_status() -> String {
        inagent_api_url("personal/scheduler/status")
    }
    pub fn connectors_dispatch() -> String {
        inagent_api_url("personal/connectors/dispatch")
    }
    pub fn lesson_plan() -> String {
        inagent_api_url("personal/lesson/plan")
    }
    pub fn watch_evaluate() -> String {
        inagent_api_url("personal/watch/evaluate")
    }
}

/// Verified `inveda :9090` direct stateless research API (`D:\Projects\inveda\src\router.rs`).
pub mod inveda {
    use super::*;

    pub fn health() -> String {
        inveda_api_url("search/health")
    }
    pub fn categories() -> String {
        inveda_api_url("categories")
    }
    pub fn context() -> String {
        inveda_api_url("search/context")
    }
    pub fn fetch() -> String {
        inveda_api_url("fetch")
    }
    pub fn markets() -> String {
        inveda_api_url("search/markets")
    }
    pub fn crypto() -> String {
        inveda_api_url("search/crypto")
    }
    pub fn edgar() -> String {
        inveda_api_url("search/edgar")
    }
    pub fn news() -> String {
        inveda_api_url("search/news")
    }
    pub fn docs() -> String {
        inveda_api_url("search/docs")
    }
    pub fn extract() -> String {
        inveda_api_url("search/extract")
    }
}

/// Verified `insi http` (`:9184`) loopback REST API (`D:\Projects\insi\crates\insi\src\http.rs`).
pub mod insi_http {
    use super::*;

    pub fn health() -> String {
        insi_http_api_url("health")
    }
    pub fn doctor() -> String {
        insi_http_api_url("doctor")
    }
    pub fn check() -> String {
        insi_http_api_url("check")
    }
    pub fn briefing() -> String {
        insi_http_api_url("briefing")
    }
    pub fn lessons_match() -> String {
        insi_http_api_url("lessons/match")
    }
    pub fn context() -> String {
        insi_http_api_url("context")
    }
    pub fn tools() -> String {
        insi_http_api_url("tools")
    }
    pub fn call() -> String {
        insi_http_api_url("call")
    }
    pub fn stop() -> String {
        insi_http_api_url("stop")
    }
}

/// Verified `incord-code` local run server (`.incode/serve.json`, `D:\Projects\incord-code\src\serve\http.rs`).
pub mod incode_serve {
    use super::*;

    pub fn run_state(base: &str) -> String {
        custom_service_api_url(base, "run/state")
    }
    pub fn project_gate(base: &str) -> String {
        custom_service_api_url(base, "project/gate")
    }
    pub fn tasks(base: &str) -> String {
        custom_service_api_url(base, "tasks")
    }
    pub fn team(base: &str) -> String {
        custom_service_api_url(base, "team")
    }
    pub fn team_answer(base: &str) -> String {
        custom_service_api_url(base, "team/answer")
    }
    pub fn run_stream(base: &str) -> String {
        custom_service_api_url(base, "run/stream")
    }
    pub fn run_stop(base: &str) -> String {
        custom_service_api_url(base, "run/stop")
    }
}

/// Verified `inbrowse` health probe (`agents/inbrowse_service.rs`).
/// Page fetches/extracts/dorks route over verified `engine_api::inagent::inbrowse_*` HTTP endpoints.
pub mod inbrowse {
    use super::*;

    pub fn health() -> String {
        format!("{}/health", inbrowse_base_url())
    }
}

/// Verified `inagent` root health probe.
pub mod inagent_health {
    pub fn health() -> String {
        format!("{}/health", crate::inagent_base_url())
    }
}

/// Verified `insi errors serve` health & API origin (`insiErrors.ts`).
pub mod insi_errors {
    use super::*;

    pub fn health() -> String {
        format!("{}/health", crate::insi_errors_base_url())
    }
    pub fn projects() -> String {
        insi_errors_api_url("projects")
    }
    pub fn errors(cwd: &str, status: &str) -> String {
        insi_errors_api_url(&format!(
            "errors?cwd={}&status={}",
            url_encode(cwd),
            url_encode(status)
        ))
    }
    pub fn ingest() -> String {
        insi_errors_api_url("errors/ingest")
    }
    pub fn action(issue_id: &str, action: &str) -> String {
        insi_errors_api_url(&format!(
            "errors/{}/{}",
            url_encode(issue_id),
            url_encode(action)
        ))
    }
}

/// Verified local `mailpit` HTTP API routes.
pub mod mailpit {
    pub fn info() -> String {
        format!("{}/api/v1/info", crate::mailpit_base_url_cfg())
    }
}

/// Verified `incu :9189` routes (`D:\Projects\watchman\src-tauri\src\agents\incu_service.rs`).
pub mod incu {
    use super::*;

    pub fn health() -> String {
        incu_api_url("health")
    }
    pub fn call() -> String {
        incu_api_url("call")
    }
    pub fn stop() -> String {
        incu_api_url("stop")
    }
    pub fn doctor() -> String {
        incu_api_url("doctor")
    }
    pub fn mode() -> String {
        incu_api_url("mode")
    }
    pub fn telemetry() -> String {
        incu_api_url("telemetry")
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    /// Scans all `watchman-engine/src` files for scattered `*_api_url(` calls outside the canonical
    /// config/endpoint modules using paths relative to `src/`. Topic: tests
    fn scan_dir(src_root: &Path, dir: &Path, offenders: &mut Vec<String>) {
        let entries = fs::read_dir(dir).expect("read watchman-engine/src directory");
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                scan_dir(src_root, &p, offenders);
                continue;
            }
            if p.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let rel = p
                .strip_prefix(src_root)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            if matches!(rel.as_str(), "engine_api.rs" | "lib.rs" | "memory_engine/config.rs") {
                continue;
            }
            let text = fs::read_to_string(&p).expect("read watchman-engine source file");
            for (i, line) in text.lines().enumerate() {
                if line.contains("inmem_api_url(")
                    || line.contains("inagent_api_url(")
                    || line.contains("inbrowse_api_url(")
                    || line.contains("incu_api_url(")
                    || line.contains("inveda_api_url(")
                    || line.contains("insi_http_api_url(")
                    || line.contains("insi_errors_api_url(")
                    || line.contains("custom_service_api_url(")
                {
                    offenders.push(format!("{}:{}: {}", p.display(), i + 1, line.trim()));
                }
            }
        }
    }

    #[test]
    fn no_scattered_inmem_api_url_literals_outside_engine_api() {
        let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = Vec::new();
        scan_dir(&src_dir, &src_dir, &mut offenders);
        assert!(
            offenders.is_empty(),
            "Found scattered *_api_url() calls outside engine_api.rs:\n{}",
            offenders.join("\n")
        );
    }

    /// Scans production code (tracking `#[cfg(test)]` item/brace scope without latching to EOF)
    /// for forbidden hardcoded loopback addresses and header literals. Topic: tests
    fn scan_hardcoded_addresses(src_root: &Path, dir: &Path, offenders: &mut Vec<String>) {
        const FORBIDDEN: &[&str] = &[
            "127.0.0.1:9090",
            "127.0.0.1:9180",
            "127.0.0.1:9184",
            "127.0.0.1:9185",
            "127.0.0.1:9186",
            "127.0.0.1:9187",
            "127.0.0.1:9189",
            "127.0.0.1:8025",
            "127.0.0.1:1025",
            "\"x-incord-owner-key\"",
            "\"x-incord-timeout-ms\"",
            "\"https://api.incord.ai\"",
            "\"https://live.incord.ai\"",
            "\"watchman.incord.ai\"",
        ];
        let entries = fs::read_dir(dir).expect("read watchman-engine/src directory");
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                scan_hardcoded_addresses(src_root, &p, offenders);
                continue;
            }
            if p.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let rel = p
                .strip_prefix(src_root)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            if matches!(rel.as_str(), "engine_api.rs" | "memory_engine/config.rs") {
                continue;
            }
            let text = fs::read_to_string(&p).expect("read watchman-engine source file");
            let mut awaiting_test_item = false;
            let mut test_brace_depth: usize = 0;
            for (i, line) in text.lines().enumerate() {
                let trim = line.trim();
                if trim.starts_with("#[cfg(test)]") {
                    awaiting_test_item = true;
                    continue;
                }
                if awaiting_test_item {
                    let opens = trim.chars().filter(|&c| c == '{').count();
                    let closes = trim.chars().filter(|&c| c == '}').count();
                    if opens > 0 {
                        test_brace_depth = opens.saturating_sub(closes);
                        awaiting_test_item = false;
                    } else if trim.ends_with(';') {
                        awaiting_test_item = false;
                    }
                    continue;
                }
                if test_brace_depth > 0 {
                    let opens = trim.chars().filter(|&c| c == '{').count();
                    let closes = trim.chars().filter(|&c| c == '}').count();
                    test_brace_depth = test_brace_depth.saturating_add(opens).saturating_sub(closes);
                    continue;
                }
                if trim.starts_with("//") || trim.starts_with('*') {
                    continue;
                }
                for pat in FORBIDDEN {
                    if line.contains(pat) {
                        offenders.push(format!("{}:{} contains {pat}: {trim}", p.display(), i + 1));
                    }
                }
            }
        }
    }

    #[test]
    fn no_hardcoded_service_addresses_or_headers_outside_config() {
        let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = Vec::new();
        scan_hardcoded_addresses(&src_dir, &src_dir, &mut offenders);
        assert!(
            offenders.is_empty(),
            "Found hardcoded service addresses/ports/headers outside memory_engine/config.rs & engine_api.rs:\n{}",
            offenders.join("\n")
        );
    }

    #[test]
    fn builds_dynamic_versioned_urls() {
        let ver = crate::api_version();
        assert!(super::memory::session_packet(Some("conv-1"), "D:/repo", 1500)
            .contains(&format!("/{ver}/memory/session/packet?session_id=conv-1")));
        assert!(super::inagent::email_mailbox("incoming", None)
            .ends_with(&format!("/{ver}/personal/email/mailbox?folder=incoming")));
        assert!(super::inagent::inbrowse_fetch()
            .ends_with(&format!("/{ver}/personal/inbrowse/fetch")));
        assert!(super::incu::health().ends_with(&format!("/{ver}/health")));
        assert!(super::incu::call().ends_with(&format!("/{ver}/call")));
        assert!(super::research::context().ends_with(&format!("/{ver}/memory/research/context")));
        assert!(super::design_kit::backgrounds().ends_with(&format!("/{ver}/design/backgrounds")));
        assert!(super::design_kit::palette("#1d4ed8").contains(&format!("/{ver}/design/palette?seed=")));
        // Verify `studio_file` strips prefixes dynamically, rejects `..` traversal, and URL-encodes.
        assert!(super::design_kit::studio_file("v1/memory/studio/files/hero banner.png")
            .ends_with(&format!("/{ver}/memory/studio/files/hero%20banner.png")));
        assert!(super::design_kit::studio_file("../../etc/passwd")
            .ends_with(&format!("/{ver}/memory/studio/files/passwd")));
        // Verify adaptive tool-recorder and worktree-verification URLs carry dynamic API versions and query args.
        assert!(super::watchman_recorder::optimize()
            .ends_with(&format!("/{ver}/memory/watchman/optimize")));
        assert!(super::watchman_recorder::gain("demo", 7)
            .contains(&format!("/{ver}/memory/watchman/gain?task=demo&days=7")));
        assert!(super::watchman_recorder::filters("demo")
            .contains(&format!("/{ver}/memory/watchman/filters?task=demo")));
        assert!(super::watchman_recorder::raw_blob("abc12345")
            .ends_with(&format!("/{ver}/memory/watchman/blob/abc12345")));
        assert!(super::settings::verify_worktree()
            .ends_with(&format!("/{ver}/memory/verify/worktree")));
        assert!(super::extended::ocr().ends_with(&format!("/{ver}/ocr")));
        assert!(super::extended::secrets_values().ends_with(&format!("/{ver}/memory/secrets/values")));
        assert!(super::inagent::email_cleanup().ends_with(&format!("/{ver}/personal/email/cleanup")));
        assert!(super::inagent::judge_record().ends_with(&format!("/{ver}/personal/judge/record")));
        assert!(super::inveda::markets().ends_with(&format!("/{ver}/search/markets")));
        assert!(super::insi_http::doctor().ends_with(&format!("/{ver}/doctor")));
        assert!(super::incode_serve::run_state("http://127.0.0.1:4242")
            .ends_with(&format!("/{ver}/run/state")));
    }
}
