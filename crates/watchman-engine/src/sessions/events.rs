//! Structured session event log records (exact counterpart to `sessions/session_events.rs`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

/// Event kinds accepted by `inmem`'s `POST /v1/memory/capture/watchman` ledger.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionLogEvent {
    pub watchman_session_id: String,
    pub agent: String,
    pub provider_session_id: String,
    pub cwd: String,
    pub project: Option<String>,
    pub seq: u64,
    pub at_ms: i64,
    pub kind: String,
    pub origin: Option<String>,
    pub text: Option<String>,
    pub model: Option<String>,
    pub payload: String,
    pub is_final: bool,
}

/// Checks `inmem`'s `FULL_LOG_AGENTS` parity (`fullLog.ts`).
pub fn is_full_log_agent(norm_agent: &str) -> bool {
    matches!(
        norm_agent,
        "claude"
            | "codex"
            | "copilot"
            | "cursor"
            | "grok"
            | "opencode"
            | "pi"
            | "omp"
            | "fx"
            | "hermes"
            | "incode"
            | "antigravity"
    )
}
