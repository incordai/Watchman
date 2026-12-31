//! Unit tests verifying `watchman.incord.ai` PWA wire shapes, access guards, and pagination.

use serde_json::{Value, json};

use super::methods::dispatch_local_rpc_with_access;
use super::pwa_agents_git::rpc_agents_exec;
use super::pwa_git::rpc_git_compat;
use super::pwa_compat::*;

/// Verifies live session tracking, pagination clipping, and turns↔blocks conversion match PWA shapes.
/// Topic: tests
#[test]
fn pwa_live_sessions_and_block_pagination_match_bridge_contract() {
    set_live_desktop_sessions(vec!["s-2".into(), "s-1".into(), "s-1".into()]);
    assert_eq!(live_desktop_sessions(), vec!["s-1", "s-2"]);

    let live = dispatch_local_rpc_with_access("sessions.live", &json!({}), false, false).unwrap();
    assert!(live.is_array(), "sessions.live must return string[] for watchman.incord.ai");

    let home = dispatch_local_rpc_with_access("desk.homeDir", &json!({}), false, false).unwrap();
    assert!(home.is_string(), "desk.homeDir must return plain string for watchman.incord.ai");

    let projects = dispatch_local_rpc_with_access("projects.list", &json!({}), false, false).unwrap();
    assert!(projects.is_array(), "projects.list must return ProjectSummary[] for watchman.incord.ai");

    let blocks: Vec<Value> = (0..6)
        .map(|i| json!({ "id": format!("b{i}"), "kind": "assistant", "text": "x".repeat(20_000) }))
        .collect();
    let (start, page) = paginate_blocks(&blocks, usize::MAX, 64 * 1024);
    assert!(start > 0 && !page.is_empty());
    assert_eq!(page.last().unwrap()["id"], "b5");

    let turns = pwa_blocks_to_turns(
        &[
            json!({ "kind": "user", "text": "Hello phone" }),
            json!({ "kind": "assistant", "text": "Hello desktop" }),
        ],
        "claude",
        "sonnet",
    );
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].user_prompt, "Hello phone");
    assert_eq!(turns[0].assistant_markdown, "Hello desktop");
}

/// Verifies `agents.exec` refuses non-probe arguments and `git.commit`/`link.phones.*` enforce access tiers.
/// Topic: tests
#[test]
fn enforces_pwa_access_tiers_for_agents_git_and_link_phones() {
    let err = rpc_agents_exec(&json!({ "agent": "claude", "args": ["-p", "rm -rf /"] })).unwrap_err();
    assert_eq!(err.0, "forbidden");
    let git_err = rpc_git_compat("git.commit", &json!({ "cwd": ".", "message": "x" }), false).unwrap_err();
    assert_eq!(git_err.0, "unauthorized");
    let phone_err = dispatch_local_rpc_with_access("link.phones.list", &json!({}), false, true).unwrap_err();
    assert_eq!(phone_err.0, "unauthorized");
}
