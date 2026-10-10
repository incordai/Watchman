//! What a device asks about the desktop it reaches: its home folder, which
//! agent programs are installed there, the project's skills, reminders, a
//! saved orchestration run, and whether each integration is connected. Each
//! method calls the code the window's own command calls (`lib.rs` `home_dir`,
//! `harness.rs` `harness_resolve_*`, `skills.rs` `list_skills`,
//! `reminders.rs` `reminder_list`, `control.rs` `control_load`, and the
//! `*_status` commands of `linear.rs`, `jira.rs`, `gitlab.rs` and
//! `azure_devops.rs`), so the web client (`src/platform/web/bridge.ts`
//! ROUTES) gets the window's answers.
//!
//! All of them only read. The integration statuses say whether one is
//! connected and where, never its token, which stays in the credential store
//! (`integration_tokens.rs`). The agent paths the window sets at start are
//! read here, never set: a device's own settings don't steer the desktop.
//!
//! Registered with the others in `runtime/mod.rs` `launch`.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Manager;

use super::actions::app;
use super::code::outside_data_dir;
use super::rpc::{method, ErrorCode, Host, Method, NoParams, RpcError};
use crate::harness::{self, HarnessHost};
use crate::reminders::Reminder;
use crate::skills::DiscoveredSkill;

pub fn all() -> Vec<Method> {
    vec![
        method("desk.homeDir", "The desktop user's home folder.", desk_home_dir),
        method(
            "desk.defaultCwd",
            "The folder a new session starts in when none is picked.",
            desk_default_cwd,
        ),
        method(
            "agents.locate",
            "Where agent {agent} (claude, codex, cursor, ...) is installed on the desktop: {path, args?}.",
            agents_locate,
        ),
        method(
            "agents.binaryPaths",
            "The agent paths the desktop's window chose at start, by agent; empty before it has.",
            agents_binary_paths,
        ),
        method(
            "skills.list",
            "The skills the project at {cwd} can use, without {disabledPaths?}.",
            skills_list,
        ),
        method(
            "reminders.list",
            "Every session reminder, due or fired.",
            reminders_list,
        ),
        method(
            "orchestration.load",
            "The saved orchestration run of lead session {leadId}, as JSON; null for none.",
            orchestration_load,
        ),
        method(
            "linear.status",
            "Whether Linear is connected.",
            linear_status,
        ),
        method(
            "jira.status",
            "Whether Jira is connected, its site and account email.",
            jira_status,
        ),
        method(
            "gitlab.status",
            "Whether GitLab is connected, and its address.",
            gitlab_status,
        ),
        method(
            "azureDevops.status",
            "Whether Azure DevOps is connected, its address and organization.",
            azure_devops_status,
        ),
    ]
}

fn failed(error: String) -> RpcError {
    RpcError::new(ErrorCode::Internal, error)
}

fn desk_home_dir(_: &dyn Host, _: NoParams) -> Result<String, RpcError> {
    Ok(crate::home_dir_path())
}

fn desk_default_cwd(_: &dyn Host, _: NoParams) -> Result<String, RpcError> {
    Ok(crate::default_cwd_path())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Agent {
    agent: String,
}

/// A missing agent is the window's own message ("... not found. Install it
/// ..."), as an error the client shows, not `not_found`, which it would read
/// as an empty answer.
fn agents_locate(_: &dyn Host, params: Agent) -> Result<Value, RpcError> {
    fn found<T: Serialize>(binary: Result<T, String>) -> Result<Value, RpcError> {
        let binary = binary.map_err(failed)?;
        serde_json::to_value(binary).map_err(|e| failed(e.to_string()))
    }
    match params.agent.as_str() {
        "claude" => found(harness::harness_resolve_claude()),
        "codex" => found(harness::harness_resolve_codex()),
        "incode" => found(harness::harness_resolve_incode()),
        "cursor" => found(harness::harness_resolve_cursor()),
        "grok" => found(harness::harness_resolve_grok()),
        "opencode" => found(harness::harness_resolve_opencode()),
        "pi" => found(harness::harness_resolve_pi()),
        "omp" => found(harness::harness_resolve_omp()),
        "fx" => found(harness::harness_resolve_fx()),
        "hermes" => found(harness::harness_resolve_hermes()),
        "antigravity" => found(harness::harness_resolve_antigravity()),
        "agy" => found(harness::harness_resolve_agy()),
        other => Err(RpcError::new(
            ErrorCode::InvalidParams,
            format!("no agent called {other:?}"),
        )),
    }
}

/// Empty where there is no window to have chosen any, as on a server.
fn agents_binary_paths(host: &dyn Host, _: NoParams) -> Result<HashMap<String, String>, RpcError> {
    Ok(host
        .app()
        .and_then(|app| app.try_state::<HarnessHost>())
        .map(|harness| harness.active_binary_paths())
        .unwrap_or_default())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Skills {
    cwd: String,
    disabled_paths: Option<Vec<String>>,
}

fn skills_list(host: &dyn Host, params: Skills) -> Result<Vec<DiscoveredSkill>, RpcError> {
    outside_data_dir(host, &crate::fs::expand_home(&params.cwd))?;
    crate::skills::list_skills(params.cwd, params.disabled_paths).map_err(failed)
}

fn reminders_list(host: &dyn Host, _: NoParams) -> Result<Vec<Reminder>, RpcError> {
    let conn = host.session_store()?.lock_conn().map_err(failed)?;
    crate::reminders::list(&conn).map_err(|e| failed(e.to_string()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Lead {
    lead_id: String,
}

fn orchestration_load(host: &dyn Host, params: Lead) -> Result<Option<String>, RpcError> {
    let conn = host.session_store()?.lock_conn().map_err(failed)?;
    crate::control::load_state(&conn, &params.lead_id).map_err(failed)
}

fn linear_status(host: &dyn Host, _: NoParams) -> Result<crate::linear::LinearStatus, RpcError> {
    crate::linear::linear_status(app(host)?.clone()).map_err(failed)
}

fn jira_status(host: &dyn Host, _: NoParams) -> Result<crate::jira::JiraStatus, RpcError> {
    crate::jira::jira_status(app(host)?.clone()).map_err(failed)
}

fn gitlab_status(host: &dyn Host, _: NoParams) -> Result<crate::gitlab::GitlabStatus, RpcError> {
    crate::gitlab::gitlab_status(app(host)?.clone()).map_err(failed)
}

fn azure_devops_status(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::azure_devops::AzureDevOpsStatus, RpcError> {
    crate::azure_devops::azure_devops_status(app(host)?.clone()).map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::rpc::tests::TestHost;
    use crate::runtime::rpc::Registry;
    use serde_json::json;

    fn call(host: &TestHost, name: &str, params: Value) -> Result<Value, RpcError> {
        Registry::new(all()).unwrap().call(host, name, params)
    }

    #[test]
    fn answers_what_the_window_asks_the_desktop() {
        let host = TestHost::new();
        assert_eq!(
            call(&host, "desk.homeDir", json!({})).unwrap(),
            json!(crate::home_dir_path())
        );
        assert_eq!(
            call(&host, "desk.defaultCwd", json!({})).unwrap(),
            json!(crate::default_cwd_path())
        );
        // No window has chosen agent paths here, and a device can't choose them.
        assert_eq!(call(&host, "agents.binaryPaths", json!({})).unwrap(), json!({}));
        let set = call(&host, "agents.binaryPaths", json!({ "paths": { "codex": "/x" } }));
        assert_eq!(set.unwrap_err().code, ErrorCode::InvalidParams);

        let unknown = call(&host, "agents.locate", json!({ "agent": "nope" }));
        assert_eq!(unknown.unwrap_err().code, ErrorCode::InvalidParams);
        // Installed or not, the answer is the window's own: a path, or its message.
        match call(&host, "agents.locate", json!({ "agent": "claude" })) {
            Ok(binary) => assert!(binary["path"].is_string(), "{binary}"),
            Err(error) => {
                assert_eq!(error.code, ErrorCode::Internal);
                assert!(error.message.contains("not found"), "{}", error.message);
            }
        }

        assert_eq!(
            call(&host, "orchestration.load", json!({ "leadId": "none" })).unwrap(),
            Value::Null
        );
        assert_eq!(call(&host, "reminders.list", json!({})).unwrap(), json!([]));
        // The integrations read the app's settings, which a server has none of.
        let status = call(&host, "linear.status", json!({}));
        assert_eq!(status.unwrap_err().code, ErrorCode::Unavailable);
    }

    #[test]
    fn lists_a_projects_skills_but_not_in_the_runtimes_own_folder() {
        let project = crate::test_dir::TestDir::new("desk-skills");
        let skill = project.path().join(".agents/skills/greet");
        std::fs::create_dir_all(&skill).unwrap();
        std::fs::write(
            skill.join("SKILL.md"),
            "---\nname: greet\ndescription: Say hello\n---\nHello.\n",
        )
        .unwrap();
        let mut host = TestHost::new();
        let cwd = project.path().to_string_lossy().to_string();
        let skills = call(&host, "skills.list", json!({ "cwd": cwd })).unwrap();
        let names: Vec<&str> = skills
            .as_array()
            .unwrap()
            .iter()
            .map(|skill| skill["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&"greet"), "{skills}");

        host.data_dir = project.path().to_path_buf();
        let refused = call(&host, "skills.list", json!({ "cwd": cwd }));
        assert_eq!(refused.unwrap_err().code, ErrorCode::Forbidden);
    }
}
