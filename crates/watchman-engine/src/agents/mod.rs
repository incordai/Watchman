//! Agents domain: live orchestration runs, control loop, sandbox pool, continuous benchmarking
//! (`inmetric`), per-agent memory, Codex live sessions, companion services, skills/tasks.

#![deny(unsafe_code)]

pub mod agent_memory;
pub mod agent_tools;
pub mod card_extractors;
pub mod coding_bridge;
pub mod computer_use;
pub mod control;
// Extracted Lead control CLI action handlers (`owner_ask`, `research`, `roadmap`, `resume`, `jobs`).
pub mod control_actions;
pub mod design_visuals;
pub mod heartbeat_runtime;
pub mod inmetric;
pub mod live;
pub mod live_codex;
// Export orchestrator efficiency module (auto-trim, checkpoint handoff, host capability manifest, pre-review gate, adaptive tiering).
pub mod orch_efficiency;
#[cfg(test)]
mod orch_efficiency_tests;
pub mod orch_parity;
pub mod orch_plan_helpers;
pub mod orchestrator;
pub mod os_sandbox;
pub mod personal_chat;
pub mod proxy_review;
pub mod reply_judge;
pub mod research_pipeline;
pub mod sandbox_pool;
pub mod service_bridges;
pub mod services;
pub mod skills_tasks;
// Export extended Uma operator tools, topic-indexed learning, and disambiguation helpers.
pub mod social_growth;
pub mod uma_tools;
pub mod wag_runtime;

pub use agent_memory::*;
pub use agent_tools::*;
pub use coding_bridge::*;
pub use computer_use::{is_protected_watchman_app, match_watchman_browser_intent};
pub use control::*;
pub use design_visuals::*;
pub use heartbeat_runtime::*;
pub use inmetric::*;
pub use live::*;
pub use live_codex::*;
pub use orch_efficiency::*;
pub use orch_parity::*;
pub use orch_plan_helpers::*;
pub use orchestrator::*;
pub use os_sandbox::*;
pub use personal_chat::*;
pub use proxy_review::*;
pub use reply_judge::*;
pub use research_pipeline::*;
pub use sandbox_pool::*;
pub use service_bridges::*;
pub use services::*;
pub use skills_tasks::*;
// Re-export Uma operator catalog & tools at the crate root.
pub use social_growth::*;
pub use uma_tools::*;
pub use wag_runtime::*;
