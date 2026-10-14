//! What a device asks about the desktop it reaches: its home folder, which
//! agent programs are installed there, the project's skills, reminders, a
//! saved orchestration run, whether each integration and provider account is
//! connected, and GitHub's issues. Each method calls the code the window's
//! own command calls (`lib.rs` `home_dir`, `harness.rs` `harness_resolve_*`,
//! `skills.rs` `list_skills`, `reminders.rs` `reminder_list`, `control.rs`
//! `control_load`, the `*_status` commands of `linear.rs`, `jira.rs`,
//! `gitlab.rs` and `azure_devops.rs`, `fs.rs` `git_github_*`,
//! `provider_keys.rs`, `account_identity.rs`, `rate_limits.rs`
//! `fetch_claude_usage` and `cloud_session.rs`), so the web client
//! (`src/platform/web/bridge.ts` ROUTES) gets the window's answers.
//!
//! All of them only read, but `cloud.call`, which sends a change to the
//! desktop's cloud account and needs full access. The statuses say whether something is connected
//! and where, never a token or key: those stay in the credential store
//! (`integration_tokens.rs`, `provider_keys.rs`), and Claude's usage is
//! fetched by the desktop with its own token. The agent paths the window sets
//! at start are read here, never set: a device's own settings don't steer the
//! desktop. Starting an agent is `agents.rs`, where a device names the agent
//! and the desktop picks the program: the window names the program to run,
//! which a device must not.
//!
//! Registered with the others in `runtime/mod.rs` `launch`.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Manager;

use super::actions::app;
use super::code::outside_data_dir;
use super::rpc::{method, write_method, ErrorCode, Host, Method, NoParams, RpcError};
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
        method(
            "github.status",
            "Whether the desktop's GitHub CLI is installed and signed in.",
            github_status,
        ),
        method(
            "github.workItems",
            "Issues or pull requests ({kind}) of GitHub {repo}, from the checkout at {cwd}: {assignedToMe, state, search, limit?}.",
            github_work_items,
        ),
        method(
            "providers.keysStatus",
            "Which of {provider}'s key variables have a saved key; never the keys.",
            providers_keys_status,
        ),
        method(
            "providers.accountIdentity",
            "Who is signed in to {provider}'s CLI for account {accountId?}, as it cached it; null when nobody.",
            providers_account_identity,
        ),
        method(
            "providers.claudeUsage",
            "The 5-hour and weekly usage of Claude account {accountId?}; the token stays on the desktop.",
            providers_claude_usage,
        ),
        method(
            "cloud.sessionStatus",
            "Whether the desktop is signed in to the gateway at {base}; never the token.",
            cloud_session_status,
        ),
        method(
            "github.workItemDetails",
            "The body of issue or pull request ({kind}) {number} of GitHub {repo}, from the checkout at {cwd}.",
            github_work_item_details,
        ),
        method(
            "github.workItemThread",
            "The comments, reviews and review threads of {kind} {number} of GitHub {repo}, from {cwd}.",
            github_work_item_thread,
        ),
        method(
            "github.prChecks",
            "The CI checks of pull request {number} of GitHub {repo}, from {cwd}.",
            github_pr_checks,
        ),
        method(
            "github.media",
            "An image or video of an issue or pull request at {url}, from GitHub's own hosts only: {base64}.",
            github_media,
        ),
        method(
            "cloud.get",
            "Read {path} from the gateway at {base} as the desktop's signed-in account; the token stays on the desktop.",
            cloud_get,
        ),
        write_method(
            "cloud.call",
            "Send {method?} {body?} to {path} on the gateway at {base} as the desktop's signed-in account.",
            cloud_send,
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

// The window's commands below are async; a connection runs on its own thread
// (`ws.rs`), so each waits for its answer there, as `actions.rs` does.

fn github_status(_: &dyn Host, _: NoParams) -> Result<crate::fs::GitHubStatus, RpcError> {
    tauri::async_runtime::block_on(crate::fs::git_github_status()).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WorkItems {
    cwd: String,
    repo: String,
    kind: String,
    assigned_to_me: bool,
    state: String,
    search: String,
    limit: Option<u32>,
}

fn github_work_items(
    _: &dyn Host,
    params: WorkItems,
) -> Result<Vec<crate::fs::GitHubWorkItem>, RpcError> {
    tauri::async_runtime::block_on(crate::fs::git_github_work_items(
        params.cwd,
        params.repo,
        params.kind,
        params.assigned_to_me,
        params.state,
        params.search,
        params.limit,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Provider {
    provider: String,
}

fn providers_keys_status(
    _: &dyn Host,
    params: Provider,
) -> Result<Vec<crate::provider_keys::ProviderKeyStatus>, RpcError> {
    crate::provider_keys::provider_keys_status(params.provider).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ProviderAccount {
    provider: String,
    account_id: Option<String>,
}

fn providers_account_identity(
    host: &dyn Host,
    params: ProviderAccount,
) -> Result<Option<crate::account_identity::ProviderAccountIdentity>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::account_identity::provider_account_identity(
        app,
        params.provider,
        params.account_id,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Account {
    account_id: Option<String>,
}

fn providers_claude_usage(
    host: &dyn Host,
    params: Account,
) -> Result<crate::rate_limits::ClaudeUsageFetch, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::rate_limits::fetch_claude_usage(app, params.account_id))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Gateway {
    base: String,
}

fn cloud_session_status(
    _: &dyn Host,
    params: Gateway,
) -> Result<crate::cloud_session::CloudStatus, RpcError> {
    crate::cloud_session::cloud_session_status(params.base).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkItem {
    cwd: String,
    repo: String,
    kind: String,
    number: i64,
}

fn github_work_item_details(
    _: &dyn Host,
    params: WorkItem,
) -> Result<crate::fs::GitHubWorkItemDetails, RpcError> {
    tauri::async_runtime::block_on(crate::fs::git_github_work_item_details(
        params.cwd,
        params.repo,
        params.kind,
        params.number,
    ))
    .map_err(failed)
}

fn github_work_item_thread(
    _: &dyn Host,
    params: WorkItem,
) -> Result<crate::fs::GitHubWorkItemThread, RpcError> {
    tauri::async_runtime::block_on(crate::fs::git_github_work_item_thread(
        params.cwd,
        params.repo,
        params.kind,
        params.number,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PullRequest {
    cwd: String,
    repo: String,
    number: i64,
}

fn github_pr_checks(
    _: &dyn Host,
    params: PullRequest,
) -> Result<crate::fs::GitHubPrChecks, RpcError> {
    tauri::async_runtime::block_on(crate::fs::git_github_pr_checks(
        params.cwd,
        params.repo,
        params.number,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MediaUrl {
    url: String,
}

#[derive(Serialize)]
struct Media {
    base64: String,
}

fn github_media(_: &dyn Host, params: MediaUrl) -> Result<Media, RpcError> {
    use base64::Engine as _;
    let bytes = crate::inbox_media::fetch_inbox_media_sync(&params.url).map_err(failed)?;
    Ok(Media {
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

// The window's one `cloud_call` is split by what it does: reading the
// account is looking, as reading a session is; sending a change to it needs
// full access (`rpc.rs` `dispatch`). Either way the token goes only to the
// gateway that issued it (`cloud_session.rs` `valid_session`).

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CloudGet {
    base: String,
    path: String,
}

fn cloud_get(
    host: &dyn Host,
    params: CloudGet,
) -> Result<crate::cloud_session::CloudReply, RpcError> {
    let app = app(host)?.clone();
    crate::cloud_session::cloud_call(app, params.base, params.path, Some("GET".into()), None)
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CloudSend {
    base: String,
    path: String,
    method: Option<String>,
    body: Option<Value>,
}

fn cloud_send(
    host: &dyn Host,
    params: CloudSend,
) -> Result<crate::cloud_session::CloudReply, RpcError> {
    let app = app(host)?.clone();
    crate::cloud_session::cloud_call(app, params.base, params.path, params.method, params.body)
        .map_err(failed)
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
        for (name, params) in [
            ("providers.accountIdentity", json!({ "provider": "claude", "accountId": "default" })),
            ("providers.claudeUsage", json!({ "accountId": "default" })),
        ] {
            let error = call(&host, name, params).unwrap_err();
            assert_eq!(error.code, ErrorCode::Unavailable, "{name}");
        }
        // Only a gateway address is checked; anything else is refused.
        let gateway = call(&host, "cloud.sessionStatus", json!({ "base": "not an address" }));
        assert_eq!(gateway.unwrap_err().code, ErrorCode::Internal);
        let unknown = call(&host, "providers.keysStatus", json!({ "provider": "nope" }));
        assert_eq!(unknown.unwrap_err().code, ErrorCode::Internal);
        let extra = call(&host, "github.status", json!({ "token": "x" }));
        assert_eq!(extra.unwrap_err().code, ErrorCode::InvalidParams);

        // Reading the cloud account is looking; changing it needs full access,
        // and a read is only ever a GET.
        let writes = |name: &str| all().into_iter().find(|m| m.name == name).unwrap().writes;
        assert!(!writes("cloud.get"));
        assert!(writes("cloud.call"));
        let get = json!({ "base": "https://gateway.example", "path": "/v1/teams", "method": "DELETE" });
        assert_eq!(call(&host, "cloud.get", get).unwrap_err().code, ErrorCode::InvalidParams);

        // Media comes only from GitHub's hosts: anything else is refused before
        // a request is made, the desktop's own network included.
        for url in ["http://127.0.0.1:9180/v1/memory", "https://example.com/a.png", "file:///etc/hosts"] {
            let error = call(&host, "github.media", json!({ "url": url })).unwrap_err();
            assert_eq!(error.code, ErrorCode::Internal, "{url}");
        }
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
