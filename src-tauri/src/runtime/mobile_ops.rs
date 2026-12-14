// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Mobile-to-desktop orchestration control, inbox trackers (Linear, Jira,
//! GitLab, Azure DevOps), and Agent Mail / Agent Email RPC methods.
//!
//! Every write method (orchestration lifecycle/control/tokens/WAG grants,
//! tracker comments, and agent email inbox creation/drafting/deletion) requires
//! `full` device access (`write_method`). Read methods never expose saved
//! tokens, passwords, or run secrets.

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, Window};

use super::actions::app;
use super::rpc::{method, write_method, ErrorCode, Host, Method, NoParams, RpcError};
use crate::agent_email::AgentEmail;
use crate::control::ControlHost;
use crate::session_store::SessionStore;

pub fn all() -> Vec<Method> {
    vec![
        // Orchestration Control
        write_method(
            "orchestration.enable",
            "Enable orchestration control for a lead session: {sessionId, cwd, replaceSessionId?}.",
            orchestration_enable,
        ),
        write_method(
            "orchestration.disable",
            "Disable orchestration control for a lead session: {sessionId}.",
            orchestration_disable,
        ),
        write_method(
            "orchestration.save",
            "Save orchestration run state JSON for a lead session: {leadId, state}.",
            orchestration_save,
        ),
        method(
            "orchestration.unfinished",
            "List lead session ids with unfinished orchestration runs.",
            orchestration_unfinished,
        ),
        write_method(
            "orchestration.reply",
            "Reply to a pending Watchman control request: {id, response}.",
            orchestration_reply,
        ),
        write_method(
            "orchestration.attachWorker",
            "Attach a worker session to a lead orchestration and create its scratch dir: {leadId, sessionId}.",
            orchestration_attach_worker,
        ),
        write_method(
            "orchestration.authorizeTurn",
            "Authorize an active agent turn in a checkout: {sessionId, cwd, appAccess}.",
            orchestration_authorize_turn,
        ),
        write_method(
            "orchestration.turnFinished",
            "Mark a session's active agent turn as finished: {sessionId}.",
            orchestration_turn_finished,
        ),
        write_method(
            "orchestration.runAction",
            "Send an authenticated orchestration run action to the engine: {runId, body}.",
            orchestration_run_action,
        ),
        write_method(
            "orchestration.tokenSave",
            "Save an orchestration run token in the desktop credential store: {runId, token}. Write-only.",
            orchestration_token_save,
        ),
        write_method(
            "orchestration.tokenForget",
            "Forget a saved orchestration run token: {runId}.",
            orchestration_token_forget,
        ),
        write_method(
            "orchestration.wagSet",
            "Bind a Workload Authorization Grant to a session's child env: {sessionId, token, issuer, jwksUrl, tokenEndpoint}.",
            orchestration_wag_set,
        ),
        write_method(
            "orchestration.wagClear",
            "Clear a session's Workload Authorization Grant env: {sessionId}.",
            orchestration_wag_clear,
        ),
        // Linear Inbox
        method(
            "linear.listTeams",
            "List Linear teams available to the connected account.",
            linear_list_teams,
        ),
        method(
            "linear.listIssues",
            "List Linear issues: {assignedToMe, state, teamIds?, limit?}.",
            linear_list_issues,
        ),
        method(
            "linear.issueDetails",
            "Fetch details for a Linear issue: {id}.",
            linear_issue_details,
        ),
        method(
            "linear.issueThread",
            "Fetch comments thread for a Linear issue: {id}.",
            linear_issue_thread,
        ),
        write_method(
            "linear.issueComment",
            "Post a comment on a Linear issue: {id, body, parentId?}.",
            linear_issue_comment,
        ),
        // Jira Inbox
        method(
            "jira.listProjects",
            "List Jira projects available to the connected account.",
            jira_list_projects,
        ),
        method(
            "jira.listIssues",
            "List Jira issues: {assignedToMe, state, projectIds?, limit?}.",
            jira_list_issues,
        ),
        method(
            "jira.issueDetails",
            "Fetch details for a Jira issue: {key}.",
            jira_issue_details,
        ),
        method(
            "jira.issueThread",
            "Fetch comments thread for a Jira issue: {key}.",
            jira_issue_thread,
        ),
        write_method(
            "jira.issueComment",
            "Post a comment on a Jira issue: {key, body}.",
            jira_issue_comment,
        ),
        // GitLab Inbox
        method(
            "gitlab.repo",
            "Resolve the GitLab repository path for a local checkout: {cwd}.",
            gitlab_repo,
        ),
        method(
            "gitlab.listWorkItems",
            "List GitLab issues or merge requests for a checkout: {cwd, kind, assignedToMe, state, limit?}.",
            gitlab_list_work_items,
        ),
        method(
            "gitlab.listTodos",
            "List pending GitLab to-dos: {kind, limit?}.",
            gitlab_list_todos,
        ),
        method(
            "gitlab.workItemDetails",
            "Fetch details for a GitLab issue or merge request: {repo, kind, number}.",
            gitlab_work_item_details,
        ),
        method(
            "gitlab.workItemThread",
            "Fetch comments thread for a GitLab issue or merge request: {repo, kind, number}.",
            gitlab_work_item_thread,
        ),
        write_method(
            "gitlab.workItemComment",
            "Post a comment on a GitLab issue or merge request: {repo, kind, number, body}.",
            gitlab_work_item_comment,
        ),
        method(
            "gitlab.mrDiff",
            "Fetch diff for a GitLab merge request: {repo, number}.",
            gitlab_mr_diff,
        ),
        // Azure DevOps Inbox
        method(
            "azureDevops.repo",
            "Resolve the Azure DevOps project/repo for a local checkout: {cwd}.",
            azure_devops_repo,
        ),
        method(
            "azureDevops.listWorkItems",
            "List Azure DevOps work items or pull requests for a checkout: {cwd, kind, assignedToMe, state, limit?}.",
            azure_devops_list_work_items,
        ),
        method(
            "azureDevops.listTodos",
            "List Azure DevOps assigned work items or PR reviews: {kind, limit?}.",
            azure_devops_list_todos,
        ),
        method(
            "azureDevops.workItemDetails",
            "Fetch details for an Azure DevOps work item or pull request: {repo, kind, number}.",
            azure_devops_work_item_details,
        ),
        method(
            "azureDevops.workItemThread",
            "Fetch comments thread for an Azure DevOps work item or pull request: {repo, kind, number}.",
            azure_devops_work_item_thread,
        ),
        write_method(
            "azureDevops.workItemComment",
            "Post a comment on an Azure DevOps work item or pull request: {repo, kind, number, body}.",
            azure_devops_work_item_comment,
        ),
        method(
            "azureDevops.mrDiff",
            "Fetch diff for an Azure DevOps pull request: {repo, number}.",
            azure_devops_mr_diff,
        ),
        // Agent Mail & Agent Email
        method(
            "agentMail.inbox",
            "List owner agent-mail addresses and their messages.",
            agent_mail_inbox,
        ),
        method(
            "agentMail.open",
            "Open a message on an owner agent-mail connector as plain text: {connector, id}.",
            agent_mail_open,
        ),
        method(
            "agentEmail.inboxes",
            "List active temporary agent email inboxes and their messages.",
            agent_email_inboxes,
        ),
        method(
            "agentEmail.open",
            "Open a message in an active agent email inbox as plain text: {id, message}.",
            agent_email_open,
        ),
        write_method(
            "agentEmail.new",
            "Create a temporary agent email inbox for a session: {sessionId, via}.",
            agent_email_new,
        ),
        method(
            "agentEmail.read",
            "List or read messages of an owner email address open to a role: {role, address, id?}.",
            agent_email_read,
        ),
        write_method(
            "agentEmail.draft",
            "Save an agent email reply draft for owner approval: {sessionId, role, draft}.",
            agent_email_draft,
        ),
        write_method(
            "agentEmail.delete",
            "Delete a session's temporary agent email inbox: {sessionId, id}.",
            agent_email_delete,
        ),
        method(
            "agentEmail.wait",
            "Wait for a matching message in a session's agent email inbox: {sessionId, id, from?, subject?, wait}.",
            agent_email_wait,
        ),
        write_method(
            "agentEmail.end",
            "Remove every temporary agent email inbox created by a session: {sessionId}.",
            agent_email_end,
        ),
    ]
}

fn failed(error: impl ToString) -> RpcError {
    RpcError::new(ErrorCode::Internal, error.to_string())
}

fn control_window(app: &AppHandle) -> Result<Window, RpcError> {
    crate::window::app_window(app, crate::window::MAIN_LABEL)
        .or_else(|| crate::window::workspace_windows(app).into_iter().next())
        .ok_or_else(|| {
            RpcError::new(
                ErrorCode::Unavailable,
                "no desktop workspace window is open",
            )
        })
}

fn control_host<'a>(app: &'a AppHandle) -> Result<tauri::State<'a, ControlHost>, RpcError> {
    app.try_state::<ControlHost>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "control host is not ready"))
}

fn agent_email<'a>(app: &'a AppHandle) -> Result<tauri::State<'a, AgentEmail>, RpcError> {
    app.try_state::<AgentEmail>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "agent mail is not ready"))
}

// ── Orchestration Control ────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ControlEnableParams {
    session_id: String,
    cwd: String,
    #[serde(default)]
    replace_session_id: Option<String>,
}

fn orchestration_enable(
    host: &dyn Host,
    params: ControlEnableParams,
) -> Result<String, RpcError> {
    let app = app(host)?;
    let window = control_window(app)?;
    let state = control_host(app)?;
    crate::control::control_enable(
        window,
        state,
        params.session_id,
        params.cwd,
        params.replace_session_id,
    )
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SessionIdParams {
    session_id: String,
}

fn orchestration_disable(host: &dyn Host, params: SessionIdParams) -> Result<(), RpcError> {
    let app = app(host)?;
    let window = control_window(app)?;
    let state = control_host(app)?;
    crate::control::control_disable(window, state, params.session_id).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ControlSaveParams {
    lead_id: String,
    state: String,
}

fn orchestration_save(host: &dyn Host, params: ControlSaveParams) -> Result<(), RpcError> {
    let app = app(host)?;
    let store = app
        .try_state::<SessionStore>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "session store is not ready"))?;
    crate::control::control_save(store, params.lead_id, params.state).map_err(failed)
}

fn orchestration_unfinished(host: &dyn Host, _: NoParams) -> Result<Vec<String>, RpcError> {
    let app = app(host)?;
    let store = app
        .try_state::<SessionStore>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "session store is not ready"))?;
    crate::control::control_unfinished(store).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ControlReplyParams {
    id: String,
    response: Value,
}

fn orchestration_reply(host: &dyn Host, params: ControlReplyParams) -> Result<(), RpcError> {
    let app = app(host)?;
    let window = control_window(app)?;
    let state = control_host(app)?;
    crate::control::control_reply(window, state, params.id, params.response).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ControlAttachWorkerParams {
    lead_id: String,
    session_id: String,
}

fn orchestration_attach_worker(
    host: &dyn Host,
    params: ControlAttachWorkerParams,
) -> Result<String, RpcError> {
    let app = app(host)?;
    let window = control_window(app)?;
    let state = control_host(app)?;
    crate::control::control_attach_worker(window, state, params.lead_id, params.session_id)
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ControlAuthorizeTurnParams {
    session_id: String,
    cwd: String,
    app_access: bool,
}

fn orchestration_authorize_turn(
    host: &dyn Host,
    params: ControlAuthorizeTurnParams,
) -> Result<(), RpcError> {
    let app = app(host)?;
    let window = control_window(app)?;
    let state = control_host(app)?;
    crate::control::control_authorize_turn(
        window,
        state,
        params.session_id,
        params.cwd,
        params.app_access,
    )
    .map_err(failed)
}

fn orchestration_turn_finished(host: &dyn Host, params: SessionIdParams) -> Result<(), RpcError> {
    let app = app(host)?;
    let state = control_host(app)?;
    crate::control::control_turn_finished(state, params.session_id);
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct OrchRunActionParams {
    run_id: String,
    body: Value,
}

fn orchestration_run_action(
    _: &dyn Host,
    params: OrchRunActionParams,
) -> Result<Value, RpcError> {
    tauri::async_runtime::block_on(crate::orch_runs::orch_run_action(
        params.run_id,
        params.body,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct OrchRunTokenSaveParams {
    run_id: String,
    token: String,
}

fn orchestration_token_save(
    _: &dyn Host,
    params: OrchRunTokenSaveParams,
) -> Result<(), RpcError> {
    crate::orch_runs::orch_run_token_save(params.run_id, params.token).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RunIdParams {
    run_id: String,
}

fn orchestration_token_forget(_: &dyn Host, params: RunIdParams) -> Result<(), RpcError> {
    crate::orch_runs::orch_run_token_forget(params.run_id).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ControlWagSetParams {
    session_id: String,
    token: String,
    issuer: String,
    jwks_url: String,
    token_endpoint: String,
}

fn orchestration_wag_set(host: &dyn Host, params: ControlWagSetParams) -> Result<(), RpcError> {
    let app = app(host)?;
    let state = control_host(app)?;
    crate::control::control_wag_set(
        state,
        params.session_id,
        params.token,
        params.issuer,
        params.jwks_url,
        params.token_endpoint,
    )
    .map_err(failed)
}

fn orchestration_wag_clear(host: &dyn Host, params: SessionIdParams) -> Result<(), RpcError> {
    let app = app(host)?;
    let state = control_host(app)?;
    crate::control::control_wag_clear(state, params.session_id).map_err(failed)
}

// ── Linear Inbox ─────────────────────────────────────────────────────────────

fn linear_list_teams(
    host: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::linear::LinearTeam>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::linear::linear_list_teams(app)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct LinearListIssuesParams {
    assigned_to_me: bool,
    state: String,
    #[serde(default)]
    team_ids: Vec<String>,
    #[serde(default)]
    limit: Option<u32>,
}

fn linear_list_issues(
    host: &dyn Host,
    params: LinearListIssuesParams,
) -> Result<Vec<crate::linear::LinearIssue>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::linear::linear_list_issues(
        app,
        params.assigned_to_me,
        params.state,
        params.team_ids,
        params.limit,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct IdParams {
    id: String,
}

fn linear_issue_details(
    host: &dyn Host,
    params: IdParams,
) -> Result<crate::linear::LinearIssueDetails, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::linear::linear_issue_details(app, params.id))
        .map_err(failed)
}

fn linear_issue_thread(
    host: &dyn Host,
    params: IdParams,
) -> Result<crate::linear::LinearIssueThread, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::linear::linear_issue_thread(app, params.id))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct LinearIssueCommentParams {
    id: String,
    body: String,
    #[serde(default)]
    parent_id: Option<String>,
}

fn linear_issue_comment(
    host: &dyn Host,
    params: LinearIssueCommentParams,
) -> Result<String, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::linear::linear_issue_comment(
        app,
        params.id,
        params.body,
        params.parent_id.unwrap_or_default(),
    ))
    .map_err(failed)
}

// ── Jira Inbox ───────────────────────────────────────────────────────────────

fn jira_list_projects(
    host: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::jira::JiraProject>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::jira::jira_list_projects(app)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct JiraListIssuesParams {
    assigned_to_me: bool,
    state: String,
    #[serde(default)]
    project_ids: Vec<String>,
    #[serde(default)]
    limit: Option<u32>,
}

fn jira_list_issues(
    host: &dyn Host,
    params: JiraListIssuesParams,
) -> Result<Vec<crate::jira::JiraIssue>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::jira::jira_list_issues(
        app,
        params.assigned_to_me,
        params.state,
        params.project_ids,
        params.limit,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct KeyParams {
    key: String,
}

fn jira_issue_details(
    host: &dyn Host,
    params: KeyParams,
) -> Result<crate::jira::JiraIssueDetails, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::jira::jira_issue_details(app, params.key)).map_err(failed)
}

fn jira_issue_thread(
    host: &dyn Host,
    params: KeyParams,
) -> Result<crate::jira::JiraIssueThread, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::jira::jira_issue_thread(app, params.key)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct JiraIssueCommentParams {
    key: String,
    body: String,
}

fn jira_issue_comment(
    host: &dyn Host,
    params: JiraIssueCommentParams,
) -> Result<String, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::jira::jira_issue_comment(
        app,
        params.key,
        params.body,
    ))
    .map_err(failed)
}

// ── Shared Repo Tracker Params (GitLab & Azure DevOps) ───────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CwdParams {
    cwd: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RepoWorkItemsParams {
    cwd: String,
    kind: String,
    assigned_to_me: bool,
    state: String,
    #[serde(default)]
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TodosParams {
    kind: String,
    #[serde(default)]
    limit: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WorkItemRefParams {
    repo: String,
    kind: String,
    number: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WorkItemCommentParams {
    repo: String,
    kind: String,
    number: i64,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct MrDiffParams {
    repo: String,
    number: i64,
}

// ── GitLab Inbox ─────────────────────────────────────────────────────────────

fn gitlab_repo(host: &dyn Host, params: CwdParams) -> Result<String, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::gitlab::gitlab_repo(app, params.cwd)).map_err(failed)
}

fn gitlab_list_work_items(
    host: &dyn Host,
    params: RepoWorkItemsParams,
) -> Result<Vec<crate::gitlab::GitlabWorkItem>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::gitlab::gitlab_list_work_items(
        app,
        params.cwd,
        params.kind,
        params.assigned_to_me,
        params.state,
        params.limit,
    ))
    .map_err(failed)
}

fn gitlab_list_todos(
    host: &dyn Host,
    params: TodosParams,
) -> Result<Vec<crate::gitlab::GitlabWorkItem>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::gitlab::gitlab_list_todos(
        app,
        params.kind,
        params.limit,
    ))
    .map_err(failed)
}

fn gitlab_work_item_details(
    host: &dyn Host,
    params: WorkItemRefParams,
) -> Result<crate::gitlab::GitlabWorkItemDetails, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::gitlab::gitlab_work_item_details(
        app,
        params.repo,
        params.kind,
        params.number,
    ))
    .map_err(failed)
}

fn gitlab_work_item_thread(
    host: &dyn Host,
    params: WorkItemRefParams,
) -> Result<crate::gitlab::GitlabWorkItemThread, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::gitlab::gitlab_work_item_thread(
        app,
        params.repo,
        params.kind,
        params.number,
    ))
    .map_err(failed)
}

fn gitlab_work_item_comment(
    host: &dyn Host,
    params: WorkItemCommentParams,
) -> Result<String, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::gitlab::gitlab_work_item_comment(
        app,
        params.repo,
        params.kind,
        params.number,
        params.body,
    ))
    .map_err(failed)
}

fn gitlab_mr_diff(
    host: &dyn Host,
    params: MrDiffParams,
) -> Result<crate::gitlab::GitlabMrDiff, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::gitlab::gitlab_mr_diff(
        app,
        params.repo,
        params.number,
    ))
    .map_err(failed)
}

// ── Azure DevOps Inbox ───────────────────────────────────────────────────────

fn azure_devops_repo(host: &dyn Host, params: CwdParams) -> Result<String, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::azure_devops::azure_devops_repo(app, params.cwd))
        .map_err(failed)
}

fn azure_devops_list_work_items(
    host: &dyn Host,
    params: RepoWorkItemsParams,
) -> Result<Vec<crate::azure_devops::AzureDevOpsWorkItem>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::azure_devops::azure_devops_list_work_items(
        app,
        params.cwd,
        params.kind,
        params.assigned_to_me,
        params.state,
        params.limit,
    ))
    .map_err(failed)
}

fn azure_devops_list_todos(
    host: &dyn Host,
    params: TodosParams,
) -> Result<Vec<crate::azure_devops::AzureDevOpsWorkItem>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::azure_devops::azure_devops_list_todos(
        app,
        params.kind,
        params.limit,
    ))
    .map_err(failed)
}

fn azure_devops_work_item_details(
    host: &dyn Host,
    params: WorkItemRefParams,
) -> Result<crate::azure_devops::AzureDevOpsWorkItemDetails, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::azure_devops::azure_devops_work_item_details(
        app,
        params.repo,
        params.kind,
        params.number,
    ))
    .map_err(failed)
}

fn azure_devops_work_item_thread(
    host: &dyn Host,
    params: WorkItemRefParams,
) -> Result<crate::azure_devops::AzureDevOpsWorkItemThread, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::azure_devops::azure_devops_work_item_thread(
        app,
        params.repo,
        params.kind,
        params.number,
    ))
    .map_err(failed)
}

fn azure_devops_work_item_comment(
    host: &dyn Host,
    params: WorkItemCommentParams,
) -> Result<String, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::azure_devops::azure_devops_work_item_comment(
        app,
        params.repo,
        params.kind,
        params.number,
        params.body,
    ))
    .map_err(failed)
}

fn azure_devops_mr_diff(
    host: &dyn Host,
    params: MrDiffParams,
) -> Result<crate::azure_devops::AzureDevOpsMrDiff, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::azure_devops::azure_devops_mr_diff(
        app,
        params.repo,
        params.number,
    ))
    .map_err(failed)
}

// ── Agent Mail & Agent Email ─────────────────────────────────────────────────

fn agent_mail_inbox(
    host: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::agent_email::provider::AddressView>, RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::provider::agent_mail_inbox(
        app.clone(),
        state,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AgentMailOpenParams {
    connector: String,
    id: String,
}

fn agent_mail_open(
    host: &dyn Host,
    params: AgentMailOpenParams,
) -> Result<crate::agent_email::Opened, RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::provider::agent_mail_open(
        app.clone(),
        state,
        params.connector,
        params.id,
    ))
    .map_err(failed)
}

fn agent_email_inboxes(
    host: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::agent_email::InboxView>, RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::agent_email_inboxes(state)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AgentEmailOpenParams {
    id: String,
    message: String,
}

fn agent_email_open(
    host: &dyn Host,
    params: AgentEmailOpenParams,
) -> Result<crate::agent_email::Opened, RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::agent_email_open(
        state,
        params.id,
        params.message,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AgentEmailNewParams {
    session_id: String,
    via: String,
}

fn agent_email_new(
    host: &dyn Host,
    params: AgentEmailNewParams,
) -> Result<Value, RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::agent_email_new(
        app.clone(),
        state,
        params.session_id,
        params.via,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AgentEmailReadParams {
    role: String,
    address: String,
    #[serde(default)]
    id: Option<String>,
}

fn agent_email_read(
    host: &dyn Host,
    params: AgentEmailReadParams,
) -> Result<Value, RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::provider::agent_email_read(
        app.clone(),
        state,
        params.role,
        params.address,
        params.id,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AgentEmailDraftParams {
    session_id: String,
    role: String,
    draft: crate::agent_email::provider::DraftInput,
}

fn agent_email_draft(
    host: &dyn Host,
    params: AgentEmailDraftParams,
) -> Result<Value, RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::provider::agent_email_draft(
        app.clone(),
        state,
        params.session_id,
        params.role,
        params.draft,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AgentEmailDeleteParams {
    session_id: String,
    id: String,
}

fn agent_email_delete(
    host: &dyn Host,
    params: AgentEmailDeleteParams,
) -> Result<(), RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::agent_email_delete(
        state,
        params.session_id,
        params.id,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AgentEmailWaitParams {
    session_id: String,
    id: String,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    subject: Option<String>,
    wait: u64,
}

fn agent_email_wait(
    host: &dyn Host,
    params: AgentEmailWaitParams,
) -> Result<Value, RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::agent_email_wait(
        state,
        params.session_id,
        params.id,
        params.from,
        params.subject,
        params.wait,
    ))
    .map_err(failed)
}

fn agent_email_end(host: &dyn Host, params: SessionIdParams) -> Result<usize, RpcError> {
    let app = app(host)?;
    let state = agent_email(app)?;
    tauri::async_runtime::block_on(crate::agent_email::agent_email_end(state, params.session_id))
        .map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::rpc::Registry;
    use serde_json::json;

    #[test]
    fn enforces_read_and_write_access_on_mobile_ops_methods() {
        let registry = Registry::new(all()).unwrap();
        let reads = [
            "orchestration.unfinished",
            "linear.listTeams",
            "linear.listIssues",
            "linear.issueDetails",
            "linear.issueThread",
            "jira.listProjects",
            "jira.listIssues",
            "jira.issueDetails",
            "jira.issueThread",
            "gitlab.repo",
            "gitlab.listWorkItems",
            "gitlab.listTodos",
            "gitlab.workItemDetails",
            "gitlab.workItemThread",
            "gitlab.mrDiff",
            "azureDevops.repo",
            "azureDevops.listWorkItems",
            "azureDevops.listTodos",
            "azureDevops.workItemDetails",
            "azureDevops.workItemThread",
            "azureDevops.mrDiff",
            "agentMail.inbox",
            "agentMail.open",
            "agentEmail.inboxes",
            "agentEmail.open",
            "agentEmail.read",
            "agentEmail.wait",
        ];
        for method in all() {
            let expected_write = !reads.contains(&method.name);
            assert_eq!(
                registry.writes(method.name, &json!({})),
                expected_write,
                "{}",
                method.name
            );
        }
    }
}
