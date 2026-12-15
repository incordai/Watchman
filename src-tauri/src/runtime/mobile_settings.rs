// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Mobile-to-desktop settings, credentials, services, and Personal Assistant
//! (`inagent`) RPC methods, plus the synced desktop ↔ mobile preferences store.
//!
//! Every write method (saving API keys, project secrets, connectors, inbox
//! tokens, local model choices, or synced preferences) requires `full` device
//! access (`write_method` / `method_writing_when`). Secret values are strictly
//! write-only — no read method here ever returns a raw API key, password, or
//! token.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::actions::app;
use super::rpc::{
    method, method_writing_when, write_method, ErrorCode, Host, Method, NoParams, RpcError,
};
use crate::agent_email::AgentEmail;
use crate::harness::HarnessHost;

/// Tauri event emitted whenever desktop or mobile updates a synced preference.
pub const PREFS_CHANGED_EVENT: &str = "watchman:prefs-changed";

const PREFS_FILE: &str = "synced-prefs.json";
const MAX_PREF_KEY_LEN: usize = 80;
const MAX_PREF_VALUE_BYTES: usize = 256 * 1024;
const MAX_PREF_ENTRIES: usize = 200;

static PREFS_LOCK: Mutex<()> = Mutex::new(());

pub fn all() -> Vec<Method> {
    vec![
        // Personal Assistant (`inagent`)
        method_writing_when(
            "inagent.http",
            "Call the desktop's local inagent HTTP service: {method, path, body?}.",
            inagent_http_writes,
            inagent_http,
        ),
        method(
            "inagent.status",
            "Whether the desktop's local inagent Personal Assistant service is running.",
            inagent_status,
        ),
        write_method(
            "inagent.ensure",
            "Ensure the desktop's local inagent Personal Assistant service is running.",
            inagent_ensure,
        ),
        // Provider API keys & accounts
        write_method(
            "providers.keySet",
            "Save an API key in the desktop credential store: {provider, name, value}. Write-only.",
            providers_key_set,
        ),
        write_method(
            "providers.keyDelete",
            "Remove a saved API key from the desktop credential store: {provider, name}.",
            providers_key_delete,
        ),
        write_method(
            "providers.incodeKeysSync",
            "Sync saved Incode API keys from the desktop credential store into the memory engine.",
            providers_incode_keys_sync,
        ),
        method(
            "providers.accountsLoad",
            "Load saved multi-account provider profiles from the desktop.",
            providers_accounts_load,
        ),
        write_method(
            "providers.accountsSave",
            "Save multi-account provider profiles on the desktop: {state}.",
            providers_accounts_save,
        ),
        write_method(
            "providers.accountRemove",
            "Remove a provider account profile on the desktop: {provider, accountId}.",
            providers_account_remove,
        ),
        method(
            "providers.accountKeyStatus",
            "Whether a provider account has a saved API key: {provider, accountId}. Never the key.",
            providers_account_key_status,
        ),
        write_method(
            "providers.accountKeySet",
            "Save a provider account API key on the desktop: {provider, accountId, key}. Write-only.",
            providers_account_key_set,
        ),
        write_method(
            "providers.accountKeyDelete",
            "Delete a provider account API key on the desktop: {provider, accountId}.",
            providers_account_key_delete,
        ),
        write_method(
            "providers.codexApiLogin",
            "Sign a Codex account in with an API key on the desktop: {accountId, key}.",
            providers_codex_api_login,
        ),
        method(
            "providers.accountFolder",
            "Profile folder path for a provider account: {provider, accountId}.",
            providers_account_folder,
        ),
        method(
            "providers.piUsage",
            "Fetch Pi provider usage from the desktop: {provider}.",
            providers_pi_usage,
        ),
        method(
            "providers.opencodeGoUsage",
            "Fetch OpenCode Go usage from the desktop.",
            providers_opencode_go_usage,
        ),
        // Incode API settings & token limits
        method(
            "providers.incodeApiFallback",
            "Read Incode API fallback chain from ~/.incode/admin.json.",
            incode_api_fallback,
        ),
        write_method(
            "providers.incodeApiFallbackSet",
            "Save Incode API fallback chain: {entries}.",
            incode_api_fallback_set,
        ),
        write_method(
            "providers.incodeApiServiceAdd",
            "Add an Incode API service entry: {service}.",
            incode_api_service_add,
        ),
        method(
            "providers.incodeSubModels",
            "Read Incode per-route sub-agent models.",
            incode_sub_models,
        ),
        write_method(
            "providers.incodeSubModelSet",
            "Set an Incode route's sub-agent model: {route, model}.",
            incode_sub_model_set,
        ),
        method(
            "providers.incodeTokenLimits",
            "Read Incode AI token, context and step limits.",
            incode_token_limits,
        ),
        write_method(
            "providers.incodeTokenLimitsSet",
            "Save Incode AI token, context and step limits: {limits}.",
            incode_token_limits_set,
        ),
        // Project secrets (write-only values)
        method(
            "secrets.list",
            "List a project's secret names and metadata (never values): {cwd}.",
            secrets_list,
        ),
        write_method(
            "secrets.set",
            "Save a project secret value in the desktop credential store: {cwd, name, value}.",
            secrets_set,
        ),
        write_method(
            "secrets.delete",
            "Delete a project secret from the desktop credential store: {cwd, name}.",
            secrets_delete,
        ),
        // Connectors & agent mail
        method(
            "connectors.list",
            "List configured connectors on the desktop (never secrets).",
            connectors_list,
        ),
        write_method(
            "connectors.create",
            "Create a connector on the desktop: {kind, auth, label, config, secrets, profile}.",
            connectors_create,
        ),
        write_method(
            "connectors.remove",
            "Remove a connector on the desktop: {id}.",
            connectors_remove,
        ),
        method(
            "connectors.test",
            "Test a saved connector on the desktop: {id}.",
            connectors_test,
        ),
        method(
            "connectors.usesList",
            "List connector uses for a company or agent: {ownerKind, ownerId}.",
            connectors_uses_list,
        ),
        write_method(
            "connectors.useAdd",
            "Attach a connector to a company or agent: {connectorId, ownerKind, ownerId, departmentId?, useKind, mode}.",
            connectors_use_add,
        ),
        write_method(
            "connectors.useRemove",
            "Detach a connector use: {id}.",
            connectors_use_remove,
        ),
        write_method(
            "connectors.useSync",
            "Trigger a connector sync: {id}.",
            connectors_use_sync,
        ),
        method(
            "connectors.socialLoginBrowsers",
            "List browsers installed on the desktop for social sign-in.",
            social_login_browsers,
        ),
        method(
            "connectors.socialLoginStatus",
            "Check whether a desktop social login session exists: {site, profile}.",
            social_login_status,
        ),
        method(
            "agentMail.chosen",
            "Read the chosen agent mail connector id.",
            agent_mail_chosen,
        ),
        write_method(
            "agentMail.choose",
            "Choose the agent mail connector: {id}.",
            agent_mail_choose,
        ),
        write_method(
            "agentMail.update",
            "Update an agent mail connector's addresses: {id, addresses}.",
            agent_mail_update,
        ),
        method(
            "agentMail.test",
            "Test an agent mail backend: {id}.",
            agent_mail_test,
        ),
        method(
            "agentMail.drafts",
            "List waiting agent mail drafts.",
            agent_mail_drafts,
        ),
        write_method(
            "agentMail.decide",
            "Approve or discard an agent mail draft: {id, decision, edit?}.",
            agent_mail_decide,
        ),
        // Inbox integration credentials
        write_method(
            "linear.setToken",
            "Save or clear Linear API token on the desktop: {token}.",
            linear_set_token,
        ),
        write_method(
            "jira.setConfig",
            "Save or clear Jira credentials on the desktop: {site, email, token}.",
            jira_set_config,
        ),
        write_method(
            "gitlab.setConfig",
            "Save or clear GitLab credentials on the desktop: {url, token}.",
            gitlab_set_config,
        ),
        write_method(
            "azureDevops.setConfig",
            "Save or clear Azure DevOps credentials on the desktop: {url, token}.",
            azure_devops_set_config,
        ),
        // Local models
        method(
            "localModels.choices",
            "Read local speech model selection from desktop config.",
            local_models_choices,
        ),
        write_method(
            "localModels.choose",
            "Save local model choice on the desktop: {model, value}.",
            local_models_choose,
        ),
        write_method(
            "localModels.restartEngine",
            "Restart the desktop memory engine to load newly fetched models.",
            local_models_restart_engine,
        ),
        // Services, resources, permissions, calendar, session capture & research sync
        method(
            "services.softwareStatus",
            "Check desktop software and AI CLI versions.",
            services_software_status,
        ),
        method(
            "services.webReaderStatus",
            "Check whether the desktop headless web reader is available.",
            services_web_reader_status,
        ),
        method(
            "services.insiErrorsStatus",
            "Check whether the desktop Insi error server is running.",
            services_insi_errors_status,
        ),
        method(
            "desk.systemResources",
            "Read desktop CPU, GPU, and RAM utilization.",
            desk_system_resources,
        ),
        method(
            "desk.agentMemory",
            "Read resident memory of running desktop agents: {sessionIds?}.",
            desk_agent_memory,
        ),
        method(
            "desk.permissionsStatus",
            "Read desktop OS permission states.",
            desk_permissions_status,
        ),
        method(
            "calendar.listEvents",
            "List desktop native calendar events: {date?, days?}.",
            calendar_list_events,
        ),
        write_method(
            "calendar.createEvent",
            "Create a desktop native calendar event: {title, startIso, endIso, calendarName?, location?, notes?}.",
            calendar_create_event,
        ),
        method(
            "incu.status",
            "Read Incu desktop computer-use service status.",
            incu_status_rpc,
        ),
        write_method(
            "incu.ensure",
            "Ensure the Incu computer-use service is running.",
            incu_ensure_rpc,
        ),
        write_method(
            "incu.call",
            "Invoke an Incu computer-use tool on the Watchman host: {tool, arguments?}.",
            incu_call_rpc,
        ),
        write_method(
            "incu.stop",
            "Stop any running Incu computer-use action immediately.",
            incu_stop_rpc,
        ),
        method(
            "sessionCapture.get",
            "Read session capture settings from desktop store.",
            session_capture_get,
        ),
        write_method(
            "sessionCapture.set",
            "Save session capture settings on desktop store: {settings}.",
            session_capture_set,
        ),
        write_method(
            "research.sync",
            "Sync research keys and connector access into the desktop memory engine: {githubConnectorId?, xConnectorId?}.",
            research_sync,
        ),
        // Synced desktop <-> mobile preferences KV store
        method(
            "prefs.getAll",
            "Read all synced desktop preferences (never tokens or secrets).",
            prefs_get_all,
        ),
        write_method(
            "prefs.set",
            "Update synced desktop preferences and broadcast to desktop + phones: {entries, origin}.",
            prefs_set,
        ),
    ]
}

fn failed(error: impl ToString) -> RpcError {
    RpcError::new(ErrorCode::Internal, error.to_string())
}

// ── Incu Computer Use (`incu_service`) — works in Desktop AND Headless server ──

fn incu_status_rpc(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::incu_service::IncuStatus, RpcError> {
    if let Ok(app_handle) = app(host) {
        return Ok(crate::incu_service::incu_status(app_handle.clone()));
    }
    Ok(crate::incu_service::IncuStatus {
        running: crate::incu_service::health_ok(),
        origin: crate::incu_service::DEFAULT_ORIGIN.to_string(),
        managed: false,
        incu_found: crate::incu_service::health_ok(),
        error: None,
    })
}

fn incu_ensure_rpc(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::incu_service::IncuStatus, RpcError> {
    if let Ok(app_handle) = app(host) {
        return crate::incu_service::ensure_running(app_handle).map_err(failed);
    }
    let running = crate::incu_service::health_ok();
    Ok(crate::incu_service::IncuStatus {
        running,
        origin: crate::incu_service::DEFAULT_ORIGIN.to_string(),
        managed: false,
        incu_found: running,
        error: if running {
            None
        } else {
            Some("Incu HTTP service is not running on this headless host.".to_string())
        },
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IncuCallParams {
    tool: String,
    #[serde(default)]
    arguments: Option<Value>,
}

fn incu_call_rpc(host: &dyn Host, params: IncuCallParams) -> Result<Value, RpcError> {
    if let Ok(app_handle) = app(host) {
        let status = crate::incu_service::ensure_running(app_handle).map_err(failed)?;
        if !status.running {
            return Err(failed(status.error.unwrap_or_else(|| {
                "Incu computer-use service is not running.".to_string()
            })));
        }
    } else if !crate::incu_service::health_ok() {
        return Err(failed(
            "Incu computer-use service is not running on this headless host.",
        ));
    }
    crate::incu_service::call_incu_http(
        params.tool.trim(),
        params.arguments.unwrap_or_else(|| json!({})),
    )
    .map_err(failed)
}

fn incu_stop_rpc(host: &dyn Host, _: NoParams) -> Result<bool, RpcError> {
    crate::incu_service::stop_incu_http();
    if let Ok(app_handle) = app(host) {
        if let Some(incu_host) = app_handle.try_state::<crate::incu_service::IncuHost>() {
            incu_host.stop();
        }
    }
    Ok(true)
}

// ── Personal Assistant (`inagent`) ───────────────────────────────────────────

fn inagent_http_writes(params: &Value) -> bool {
    !params
        .get("method")
        .and_then(Value::as_str)
        .is_some_and(|m| m.trim().eq_ignore_ascii_case("GET"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InagentHttpParams {
    method: String,
    path: String,
    #[serde(default)]
    body: Option<String>,
}

fn inagent_http(
    _: &dyn Host,
    params: InagentHttpParams,
) -> Result<crate::inagent_service::InagentHttpResponse, RpcError> {
    crate::inagent_service::inagent_http_sync(
        crate::inagent_service::DEFAULT_ORIGIN,
        &params.method,
        &params.path,
        params.body.as_deref(),
    )
    .map_err(failed)
}

fn inagent_status(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::inagent_service::InagentStatus, RpcError> {
    Ok(crate::inagent_service::inagent_status(app(host)?.clone()))
}

fn inagent_ensure(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::inagent_service::InagentStatus, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::inagent_service::inagent_ensure(app)).map_err(failed)
}

// ── Providers & API Keys ─────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProviderKeySetParams {
    provider: String,
    name: String,
    value: String,
}

fn providers_key_set(_: &dyn Host, params: ProviderKeySetParams) -> Result<(), RpcError> {
    crate::provider_keys::provider_key_set(params.provider, params.name, params.value)
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProviderKeyDeleteParams {
    provider: String,
    name: String,
}

fn providers_key_delete(_: &dyn Host, params: ProviderKeyDeleteParams) -> Result<(), RpcError> {
    crate::provider_keys::provider_key_delete(params.provider, params.name).map_err(failed)
}

fn providers_incode_keys_sync(_: &dyn Host, _: NoParams) -> Result<(), RpcError> {
    crate::provider_keys::incode_keys_engine_sync().map_err(failed)
}

fn providers_accounts_load(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::harness::accounts::ProviderAccountsFile, RpcError> {
    crate::harness::accounts::provider_accounts_load(app(host)?.clone()).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProviderAccountsSaveParams {
    state: crate::harness::accounts::ProviderAccountsFile,
}

fn providers_accounts_save(
    host: &dyn Host,
    params: ProviderAccountsSaveParams,
) -> Result<(), RpcError> {
    crate::harness::accounts::provider_accounts_save(app(host)?.clone(), params.state)
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ProviderAccountIdParams {
    provider: String,
    account_id: String,
}

fn providers_account_remove(
    host: &dyn Host,
    params: ProviderAccountIdParams,
) -> Result<(), RpcError> {
    let app = app(host)?.clone();
    let harness_host = app
        .try_state::<HarnessHost>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "harness host is not ready"))?;
    crate::harness::accounts::provider_account_remove(
        app.clone(),
        harness_host,
        params.provider,
        params.account_id,
    )
    .map_err(failed)
}

fn providers_account_key_status(
    _: &dyn Host,
    params: ProviderAccountIdParams,
) -> Result<bool, RpcError> {
    crate::provider_keys::provider_account_key_status(params.provider, params.account_id)
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ProviderAccountKeySetParams {
    provider: String,
    account_id: String,
    key: String,
}

fn providers_account_key_set(
    _: &dyn Host,
    params: ProviderAccountKeySetParams,
) -> Result<(), RpcError> {
    crate::provider_keys::provider_account_key_set(params.provider, params.account_id, params.key)
        .map_err(failed)
}

fn providers_account_key_delete(
    _: &dyn Host,
    params: ProviderAccountIdParams,
) -> Result<(), RpcError> {
    crate::provider_keys::provider_account_key_delete(params.provider, params.account_id)
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CodexApiLoginParams {
    account_id: String,
    key: String,
}

fn providers_codex_api_login(host: &dyn Host, params: CodexApiLoginParams) -> Result<(), RpcError> {
    crate::codex_api_login::provider_account_codex_api_login(
        app(host)?.clone(),
        params.account_id,
        params.key,
    )
    .map_err(failed)
}

fn providers_account_folder(
    host: &dyn Host,
    params: ProviderAccountIdParams,
) -> Result<Option<String>, RpcError> {
    crate::harness::account_id::provider_account_folder(
        app(host)?.clone(),
        params.provider,
        params.account_id,
    )
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PiUsageParams {
    provider: crate::pi_usage::PiUsageProvider,
}

fn providers_pi_usage(
    _: &dyn Host,
    params: PiUsageParams,
) -> Result<crate::pi_usage::PiUsageResult, RpcError> {
    Ok(tauri::async_runtime::block_on(
        crate::pi_usage::fetch_pi_usage(params.provider),
    ))
}

fn providers_opencode_go_usage(
    _: &dyn Host,
    _: NoParams,
) -> Result<crate::rate_limits::OpencodeGoUsageFetch, RpcError> {
    tauri::async_runtime::block_on(crate::rate_limits::fetch_opencode_go_usage()).map_err(failed)
}

// ── Incode settings ──────────────────────────────────────────────────────────

fn incode_api_fallback(_: &dyn Host, _: NoParams) -> Result<Vec<String>, RpcError> {
    crate::incode_settings::incode_api_fallback().map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IncodeFallbackSetParams {
    entries: Vec<String>,
}

fn incode_api_fallback_set(_: &dyn Host, params: IncodeFallbackSetParams) -> Result<(), RpcError> {
    crate::incode_settings::incode_api_fallback_set(params.entries).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IncodeServiceAddParams {
    service: Value,
}

fn incode_api_service_add(_: &dyn Host, params: IncodeServiceAddParams) -> Result<(), RpcError> {
    crate::incode_settings::incode_api_service_add(params.service).map_err(failed)
}

fn incode_sub_models(_: &dyn Host, _: NoParams) -> Result<Map<String, Value>, RpcError> {
    crate::incode_settings::incode_sub_models().map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IncodeSubModelSetParams {
    route: String,
    model: String,
}

fn incode_sub_model_set(_: &dyn Host, params: IncodeSubModelSetParams) -> Result<(), RpcError> {
    crate::incode_settings::incode_sub_model_set(params.route, params.model).map_err(failed)
}

fn incode_token_limits(
    _: &dyn Host,
    _: NoParams,
) -> Result<crate::incode_settings::IncodeTokenLimits, RpcError> {
    crate::incode_settings::incode_token_limits().map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IncodeTokenLimitsSetParams {
    limits: crate::incode_settings::IncodeTokenLimits,
}

fn incode_token_limits_set(
    _: &dyn Host,
    params: IncodeTokenLimitsSetParams,
) -> Result<crate::incode_settings::IncodeTokenLimits, RpcError> {
    crate::incode_settings::incode_token_limits_set(params.limits).map_err(failed)
}

// ── Project Secrets ──────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CwdParams {
    cwd: String,
}

fn secrets_list(
    _: &dyn Host,
    params: CwdParams,
) -> Result<Vec<crate::project_secrets::Secret>, RpcError> {
    tauri::async_runtime::block_on(crate::project_secrets::project_secrets_list(params.cwd))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecretSetParams {
    cwd: String,
    name: String,
    value: String,
    #[serde(default)]
    env: Option<String>,
}

fn secrets_set(_: &dyn Host, params: SecretSetParams) -> Result<(), RpcError> {
    tauri::async_runtime::block_on(crate::project_secrets::project_secret_set(
        params.cwd,
        params.name,
        params.value,
        params.env,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SecretDeleteParams {
    cwd: String,
    name: String,
    #[serde(default)]
    env: Option<String>,
}

fn secrets_delete(_: &dyn Host, params: SecretDeleteParams) -> Result<(), RpcError> {
    tauri::async_runtime::block_on(crate::project_secrets::project_secret_delete(
        params.cwd,
        params.name,
        params.env,
    ))
    .map_err(failed)
}

// ── Connectors & Agent Mail ──────────────────────────────────────────────────

fn connectors_list(
    host: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::connectors::ConnectorView>, RpcError> {
    crate::connectors::connectors_list(app(host)?.clone()).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConnectorCreateParams {
    kind: String,
    auth: String,
    label: String,
    #[serde(default)]
    config: Map<String, Value>,
    #[serde(default)]
    secrets: Map<String, Value>,
    #[serde(default)]
    profile: String,
}

fn connectors_create(host: &dyn Host, params: ConnectorCreateParams) -> Result<String, RpcError> {
    crate::connectors::connector_create(
        app(host)?.clone(),
        params.kind,
        params.auth,
        params.label,
        params.config,
        params.secrets,
        params.profile,
    )
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IdParam {
    id: String,
}

fn connectors_remove(host: &dyn Host, params: IdParam) -> Result<(), RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::connectors::connector_remove(app, params.id))
        .map_err(failed)
}

fn connectors_test(
    host: &dyn Host,
    params: IdParam,
) -> Result<crate::connectors::TestResult, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::connectors::connector_test(app, params.id))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ConnectorUsesListParams {
    owner_kind: String,
    owner_id: String,
}

fn connectors_uses_list(
    host: &dyn Host,
    params: ConnectorUsesListParams,
) -> Result<Vec<crate::connectors::UseView>, RpcError> {
    crate::connectors::connector_uses_list(app(host)?.clone(), params.owner_kind, params.owner_id)
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ConnectorUseAddParams {
    connector_id: String,
    owner_kind: String,
    owner_id: String,
    #[serde(default)]
    department_id: Option<String>,
    use_kind: String,
    mode: String,
}

fn connectors_use_add(host: &dyn Host, params: ConnectorUseAddParams) -> Result<String, RpcError> {
    crate::connectors::connector_use_add(
        app(host)?.clone(),
        params.connector_id,
        params.owner_kind,
        params.owner_id,
        params.department_id,
        params.use_kind,
        params.mode,
    )
    .map_err(failed)
}

fn connectors_use_remove(host: &dyn Host, params: IdParam) -> Result<(), RpcError> {
    crate::connectors::connector_use_remove(app(host)?.clone(), params.id).map_err(failed)
}

fn connectors_use_sync(_: &dyn Host, params: IdParam) -> Result<u64, RpcError> {
    crate::connectors::connector_use_sync(params.id).map_err(failed)
}

fn social_login_browsers(
    _: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::social_login::LoginBrowserOption>, RpcError> {
    Ok(crate::social_login::social_login_browsers())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SocialLoginStatusParams {
    site: String,
    profile: String,
}

fn social_login_status(host: &dyn Host, params: SocialLoginStatusParams) -> Result<bool, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::social_login::social_login_status(
        app,
        params.site,
        params.profile,
    ))
    .map_err(failed)
}

fn agent_mail_chosen(host: &dyn Host, _: NoParams) -> Result<String, RpcError> {
    crate::agent_email::provider::agent_mail_chosen(app(host)?.clone()).map_err(failed)
}

fn agent_mail_choose(host: &dyn Host, params: IdParam) -> Result<(), RpcError> {
    crate::agent_email::provider::agent_mail_choose(app(host)?.clone(), params.id).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentMailUpdateParams {
    id: String,
    addresses: Value,
}

fn agent_mail_update(host: &dyn Host, params: AgentMailUpdateParams) -> Result<(), RpcError> {
    crate::agent_email::provider::agent_mail_update(app(host)?.clone(), params.id, params.addresses)
        .map_err(failed)
}

fn agent_mail_test(
    host: &dyn Host,
    params: IdParam,
) -> Result<crate::connectors::TestResult, RpcError> {
    let app = app(host)?;
    let state = app
        .try_state::<AgentEmail>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "agent mail is not ready"))?;
    tauri::async_runtime::block_on(crate::agent_email::provider::agent_mail_test(
        state, params.id,
    ))
    .map_err(failed)
}

fn agent_mail_drafts(
    host: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::agent_email::provider::Draft>, RpcError> {
    let app = app(host)?;
    let state = app
        .try_state::<AgentEmail>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "agent mail is not ready"))?;
    tauri::async_runtime::block_on(crate::agent_email::provider::agent_mail_drafts(state))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentMailDecideParams {
    id: String,
    decision: String,
    #[serde(default)]
    edit: Option<crate::agent_email::provider::DraftEdit>,
}

fn agent_mail_decide(host: &dyn Host, params: AgentMailDecideParams) -> Result<(), RpcError> {
    let app = app(host)?;
    let state = app
        .try_state::<AgentEmail>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "agent mail is not ready"))?;
    tauri::async_runtime::block_on(crate::agent_email::provider::agent_mail_decide(
        app.clone(),
        state,
        params.id,
        params.decision,
        params.edit,
    ))
    .map_err(failed)
}

// ── Inbox Integrations ───────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LinearTokenParams {
    token: String,
}

fn linear_set_token(
    host: &dyn Host,
    params: LinearTokenParams,
) -> Result<crate::linear::LinearStatus, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::linear::linear_set_token(app, params.token))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JiraConfigParams {
    site: String,
    email: String,
    token: String,
}

fn jira_set_config(
    host: &dyn Host,
    params: JiraConfigParams,
) -> Result<crate::jira::JiraStatus, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::jira::jira_set_config(
        app,
        params.site,
        params.email,
        params.token,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UrlTokenParams {
    url: String,
    token: String,
}

fn gitlab_set_config(
    host: &dyn Host,
    params: UrlTokenParams,
) -> Result<crate::gitlab::GitlabStatus, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::gitlab::gitlab_set_config(
        app,
        params.url,
        params.token,
    ))
    .map_err(failed)
}

fn azure_devops_set_config(
    host: &dyn Host,
    params: UrlTokenParams,
) -> Result<crate::azure_devops::AzureDevOpsStatus, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::azure_devops::azure_devops_set_config(
        app,
        params.url,
        params.token,
    ))
    .map_err(failed)
}

// ── Local Models ─────────────────────────────────────────────────────────────

fn local_models_choices(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::memory_engine::local_models::Choices, RpcError> {
    crate::memory_engine::local_models::local_models_choices(app(host)?.clone()).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LocalModelChooseParams {
    model: String,
    value: String,
}

fn local_models_choose(
    host: &dyn Host,
    params: LocalModelChooseParams,
) -> Result<crate::memory_engine::local_models::Choices, RpcError> {
    crate::memory_engine::local_models::local_models_choose(
        app(host)?.clone(),
        params.model,
        params.value,
    )
    .map_err(failed)
}

fn local_models_restart_engine(host: &dyn Host, _: NoParams) -> Result<(), RpcError> {
    crate::memory_engine::local_models::local_models_restart_engine(app(host)?.clone())
        .map_err(failed)
}

// ── Services, Resources, Permissions, Calendar, Capture, Research ────────────

fn services_software_status(
    _: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::software::SoftwareStatus>, RpcError> {
    Ok(crate::software::software_status())
}

fn services_web_reader_status(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::web_reader::WebReaderStatus, RpcError> {
    Ok(crate::web_reader::web_reader_status(app(host)?.clone()))
}

fn services_insi_errors_status(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::insi_errors::InsiErrorsStatus, RpcError> {
    Ok(crate::insi_errors::insi_errors_status(app(host)?.clone()))
}

fn desk_system_resources(
    _: &dyn Host,
    _: NoParams,
) -> Result<crate::agent_memory::SystemResources, RpcError> {
    Ok(crate::agent_memory::system_resources())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AgentMemoryParams {
    #[serde(default)]
    session_ids: Option<Vec<String>>,
}

fn desk_agent_memory(
    host: &dyn Host,
    params: AgentMemoryParams,
) -> Result<crate::agent_memory::AgentMemory, RpcError> {
    let app = app(host)?;
    let harness_host = app
        .try_state::<HarnessHost>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "harness host is not ready"))?;
    Ok(crate::agent_memory::agent_memory(
        harness_host,
        params.session_ids,
    ))
}

fn desk_permissions_status(
    host: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::permissions::Entry>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::permissions::permissions_status(app)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CalendarListParams {
    #[serde(default)]
    date: Option<String>,
    #[serde(default)]
    days: Option<u32>,
}

fn calendar_list_events(
    host: &dyn Host,
    params: CalendarListParams,
) -> Result<Vec<crate::calendar::CalendarEvent>, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::calendar::calendar_list_events(
        app,
        params.date,
        params.days,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CalendarCreateParams {
    title: String,
    start_iso: String,
    end_iso: String,
    #[serde(default)]
    calendar_name: Option<String>,
    #[serde(default)]
    location: Option<String>,
    #[serde(default)]
    notes: Option<String>,
}

fn calendar_create_event(
    host: &dyn Host,
    params: CalendarCreateParams,
) -> Result<crate::calendar::CalendarEvent, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::calendar::calendar_create_event(
        app,
        params.title,
        params.start_iso,
        params.end_iso,
        params.calendar_name,
        params.location,
        params.notes,
    ))
    .map_err(failed)
}

fn session_capture_get(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::session_capture::CaptureSettings, RpcError> {
    let conn = host.session_store()?.lock_conn().map_err(failed)?;
    Ok(crate::session_capture::load_settings(&conn))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionCaptureSetParams {
    settings: crate::session_capture::CaptureSettings,
}

fn session_capture_set(
    host: &dyn Host,
    params: SessionCaptureSetParams,
) -> Result<crate::session_capture::CaptureSettings, RpcError> {
    let conn = host.session_store()?.lock_conn().map_err(failed)?;
    crate::session_capture::save_settings(&conn, params.settings).map_err(failed)?;
    let saved = crate::session_capture::load_settings(&conn);
    drop(conn);
    if saved.send {
        crate::session_capture::nudge_all();
    }
    Ok(saved)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ResearchSyncParams {
    #[serde(default)]
    github_connector_id: Option<String>,
    #[serde(default)]
    x_connector_id: Option<String>,
}

fn research_sync(
    host: &dyn Host,
    params: ResearchSyncParams,
) -> Result<crate::research_engine::SyncReport, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::research_engine::research_engine_sync(
        app,
        params.github_connector_id,
        params.x_connector_id,
    ))
    .map_err(failed)
}

// ── Synced Desktop <-> Mobile Preferences Store ──────────────────────────────

/// Keys that stay strictly local to a device or hold auth/window state.
const DISALLOWED_PREF_PREFIXES: &[&str] = &[
    "watchman.web.",
    "watchman.link.",
    "watchman.phone",
    "watchman.window",
    "watchman.orchestrationHostId",
    "watchman.settingsSection",
];

pub(crate) fn validate_pref_key(key: &str) -> Result<(), String> {
    if !key.starts_with("watchman.") || key.len() > MAX_PREF_KEY_LEN {
        return Err(format!("preference key {key:?} is not syncable"));
    }
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(format!(
            "preference key {key:?} contains invalid characters"
        ));
    }
    if DISALLOWED_PREF_PREFIXES
        .iter()
        .any(|prefix| key.starts_with(prefix))
    {
        return Err(format!("preference key {key:?} is device-local"));
    }
    Ok(())
}

fn prefs_path(data_dir: &Path) -> PathBuf {
    data_dir.join(PREFS_FILE)
}

pub(crate) fn read_prefs_file(data_dir: &Path) -> Result<BTreeMap<String, String>, String> {
    let path = prefs_path(data_dir);
    match std::fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str::<BTreeMap<String, String>>(&raw)
            .map_err(|e| format!("couldn't read {}: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("couldn't read {}: {e}", path.display())),
    }
}

pub(crate) fn update_prefs_file(
    data_dir: &Path,
    entries: &BTreeMap<String, Option<String>>,
) -> Result<BTreeMap<String, String>, String> {
    for (key, value) in entries {
        validate_pref_key(key)?;
        if let Some(val) = value {
            if val.len() > MAX_PREF_VALUE_BYTES {
                return Err(format!("preference {key:?} exceeds maximum synced size"));
            }
        }
    }
    let _guard = PREFS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut map = read_prefs_file(data_dir)?;
    for (key, value) in entries {
        match value {
            Some(val) => {
                if !map.contains_key(key) && map.len() >= MAX_PREF_ENTRIES {
                    return Err("synced preferences limit reached".into());
                }
                map.insert(key.clone(), val.clone());
            }
            None => {
                map.remove(key);
            }
        }
    }
    std::fs::create_dir_all(data_dir)
        .map_err(|e| format!("couldn't create {}: {e}", data_dir.display()))?;
    let path = prefs_path(data_dir);
    let temp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&map).map_err(|e| e.to_string())?;
    std::fs::write(&temp, format!("{text}\n"))
        .map_err(|e| format!("couldn't write {}: {e}", temp.display()))?;
    std::fs::rename(&temp, &path).or_else(|_| {
        let res = std::fs::write(&path, format!("{text}\n"));
        let _ = std::fs::remove_file(&temp);
        res.map_err(|e| format!("couldn't save {}: {e}", path.display()))
    })?;
    Ok(map)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PrefsSetParams {
    entries: BTreeMap<String, Option<String>>,
    origin: String,
}

fn prefs_get_all(host: &dyn Host, _: NoParams) -> Result<BTreeMap<String, String>, RpcError> {
    let _guard = PREFS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_prefs_file(host.data_dir()).map_err(failed)
}

fn prefs_set(
    host: &dyn Host,
    params: PrefsSetParams,
) -> Result<BTreeMap<String, String>, RpcError> {
    if params.origin.trim().is_empty() || params.origin.len() > 128 {
        return Err(RpcError::new(
            ErrorCode::InvalidParams,
            "origin is required",
        ));
    }
    let updated = update_prefs_file(host.data_dir(), &params.entries)
        .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
    if let Some(app_handle) = host.app() {
        let _ = app_handle.emit(
            PREFS_CHANGED_EVENT,
            json!({
                "entries": params.entries,
                "origin": params.origin,
            }),
        );
    }
    Ok(updated)
}

/// Desktop Tauri command: read all synced preferences.
#[tauri::command(async)]
pub fn synced_prefs_get_all(app: AppHandle) -> Result<BTreeMap<String, String>, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let _guard = PREFS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_prefs_file(&dir)
}

/// Desktop Tauri command: save synced preferences and broadcast to connected phones.
#[tauri::command(async)]
pub fn synced_prefs_set(
    app: AppHandle,
    entries: BTreeMap<String, Option<String>>,
    origin: String,
) -> Result<BTreeMap<String, String>, String> {
    if origin.trim().is_empty() || origin.len() > 128 {
        return Err("origin is required".into());
    }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let updated = update_prefs_file(&dir, &entries)?;
    let _ = app.emit(
        PREFS_CHANGED_EVENT,
        json!({
            "entries": entries,
            "origin": origin,
        }),
    );
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::rpc::tests::TestHost;
    use crate::runtime::rpc::Registry;
    use crate::test_dir::TestDir;

    fn call(host: &TestHost, name: &str, params: Value) -> Result<Value, RpcError> {
        Registry::new(all()).unwrap().call(host, name, params)
    }

    #[test]
    fn enforces_read_and_write_access_on_mobile_settings_methods() {
        let registry = Registry::new(all()).unwrap();
        assert!(!registry.writes(
            "inagent.http",
            &json!({ "method": "GET", "path": "/health" })
        ));
        assert!(registry.writes(
            "inagent.http",
            &json!({ "method": "POST", "path": "/v1/personal/feed" })
        ));
        assert!(registry.writes(
            "inagent.http",
            &json!({ "method": "DELETE", "path": "/v1/personal/x" })
        ));
        assert!(registry.writes("providers.keySet", &json!({})));
        assert!(registry.writes("providers.keyDelete", &json!({})));
        assert!(registry.writes("secrets.set", &json!({})));
        assert!(registry.writes("secrets.delete", &json!({})));
        assert!(!registry.writes("secrets.list", &json!({})));
        assert!(!registry.writes("connectors.list", &json!({})));
        assert!(registry.writes("connectors.create", &json!({})));
        assert!(!registry.writes("prefs.getAll", &json!({})));
        assert!(registry.writes("prefs.set", &json!({})));
        assert!(!registry.writes("sessionCapture.get", &json!({})));
        assert!(registry.writes("sessionCapture.set", &json!({})));
    }

    #[test]
    fn synced_prefs_round_trips_and_rejects_device_local_keys() {
        let dir = TestDir::new("mobile-prefs");
        let mut host = TestHost::new();
        host.data_dir = dir.path().to_path_buf();

        assert_eq!(call(&host, "prefs.getAll", json!({})).unwrap(), json!({}));

        let saved = call(
            &host,
            "prefs.set",
            json!({
                "entries": {
                    "watchman.heartbeatMinutes": "15",
                    "watchman.maskPrivate": "1"
                },
                "origin": "phone-1"
            }),
        )
        .unwrap();
        assert_eq!(saved["watchman.heartbeatMinutes"], "15");
        assert_eq!(saved["watchman.maskPrivate"], "1");

        let read = call(&host, "prefs.getAll", json!({})).unwrap();
        assert_eq!(read, saved);

        // Null removes a key cleanly.
        let after_delete = call(
            &host,
            "prefs.set",
            json!({
                "entries": { "watchman.maskPrivate": null },
                "origin": "desk-1"
            }),
        )
        .unwrap();
        assert!(after_delete.get("watchman.maskPrivate").is_none());
        assert_eq!(after_delete["watchman.heartbeatMinutes"], "15");

        // Rejects non-watchman keys and device-local token keys.
        for bad_key in [
            "other.key",
            "watchman.web.token",
            "watchman.link.secret",
            "watchman.phoneDevice",
            "watchman.orchestrationHostId",
            "watchman.bad key!",
        ] {
            let err = call(
                &host,
                "prefs.set",
                json!({ "entries": { bad_key: "x" }, "origin": "phone-1" }),
            )
            .unwrap_err();
            assert_eq!(err.code, ErrorCode::InvalidParams, "{bad_key}");
        }
    }

    #[test]
    fn session_capture_settings_round_trip_through_rpc() {
        let host = TestHost::new();
        let initial = call(&host, "sessionCapture.get", json!({})).unwrap();
        assert_eq!(initial["send"], true);
        assert_eq!(initial["keepDays"], 7);

        let updated = call(
            &host,
            "sessionCapture.set",
            json!({ "settings": { "send": false, "keepDays": 14 } }),
        )
        .unwrap();
        assert_eq!(updated["send"], false);
        assert_eq!(updated["keepDays"], 14);

        let reread = call(&host, "sessionCapture.get", json!({})).unwrap();
        assert_eq!(reread, updated);
    }
}
