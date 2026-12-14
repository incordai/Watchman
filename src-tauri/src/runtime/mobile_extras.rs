// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Mobile-to-desktop RPC methods for MCP news sources, web reader, Inmetric
//! insights, reminders, voice characters, Claude Code plugins, maintenance
//! helpers, Project Sites tunnels, and session search/attachment helpers.
//!
//! Every mutating or process-spawning method uses `write_method` (`full`
//! device access). `sessions.readFileBase64` enforces `outside_data_dir` so
//! `runtime.json` and Watchman's own files can never be read from a device.

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use super::actions::app;
use super::code::outside_data_dir;
use super::rpc::{method, write_method, ErrorCode, Host, Method, NoParams, RpcError};
use crate::session_store::SessionStore;

pub fn all() -> Vec<Method> {
    vec![
        // MCP News / Sources
        method(
            "mcp.sourceTools",
            "List tools offered by an MCP source: {url}.",
            mcp_source_tools,
        ),
        method(
            "mcp.sourceNews",
            "Fetch interest headlines from an MCP news source: {url, topics, categories?}.",
            mcp_source_news,
        ),
        method(
            "mcp.sourceLatest",
            "Fetch latest news headlines from an MCP source: {url, topic?, limit?}.",
            mcp_source_latest,
        ),
        method(
            "mcp.sourceCategories",
            "List categories offered by an MCP news source: {url}.",
            mcp_source_categories,
        ),
        // Web Reader
        method(
            "web.search",
            "Search the web with the desktop headless web reader: {query}.",
            web_search,
        ),
        method(
            "web.pageText",
            "Read a public page's text with the desktop headless web reader: {url}.",
            web_page_text,
        ),
        // Inmetric Insights
        method(
            "inmetric.snapshot",
            "Read the live Watchman Insights snapshot from embedded Inmetric.",
            inmetric_snapshot,
        ),
        method(
            "inmetric.privacyGet",
            "Read Inmetric local monitoring and sharing privacy configuration.",
            inmetric_privacy_get,
        ),
        write_method(
            "inmetric.privacySet",
            "Update Inmetric privacy configuration: {config}.",
            inmetric_privacy_set,
        ),
        write_method(
            "inmetric.recordEvent",
            "Record a production metric event in embedded Inmetric: {input}.",
            inmetric_record_event,
        ),
        write_method(
            "inmetric.prune",
            "Prune expired metric events from Inmetric's local SQLite store.",
            inmetric_prune,
        ),
        method(
            "inmetric.exportManifest",
            "Build a signed anonymous benchmark manifest: {previewOnly}.",
            inmetric_export_manifest,
        ),
        // Reminders
        write_method(
            "reminders.set",
            "Schedule a reminder for one or more sessions: {sessionIds, dueAt}.",
            reminders_set,
        ),
        write_method(
            "reminders.clear",
            "Clear reminders for one or more sessions: {sessionIds, expectedDueAt?}.",
            reminders_clear,
        ),
        // Voice Characters
        method(
            "voice.characters",
            "List gallery and downloaded VRoid voice characters on the desktop.",
            voice_characters,
        ),
        write_method(
            "voice.characterInstall",
            "Download and verify a VRoid voice character from the gallery: {id}.",
            voice_character_install,
        ),
        write_method(
            "voice.characterRemove",
            "Remove a downloaded VRoid voice character from the desktop: {id}.",
            voice_character_remove,
        ),
        // Claude Plugins
        method(
            "plugins.list",
            "List official Claude Code marketplace plugins and install state.",
            plugins_list,
        ),
        method(
            "plugins.health",
            "Read the last Claude Code plugin integrity check results.",
            plugins_health,
        ),
        write_method(
            "plugins.action",
            "Install, uninstall, enable, or disable an official Claude Code plugin: {name, action}.",
            plugins_action,
        ),
        write_method(
            "plugins.update",
            "Update installed official Claude Code plugins and run integrity repair.",
            plugins_update,
        ),
        write_method(
            "plugins.autoUpdate",
            "Run scheduled Claude Code plugin update and integrity check when due.",
            plugins_auto_update,
        ),
        // Maintenance / Helpers
        write_method(
            "maintenance.repairEngine",
            "Trigger a fresh memory engine install/repair/wiring pass on the desktop.",
            maintenance_repair_engine,
        ),
        write_method(
            "maintenance.insiErrorsEnsure",
            "Ensure the desktop's local Insi error server is running.",
            maintenance_insi_errors_ensure,
        ),
        method(
            "maintenance.harnessLatestVersion",
            "Query the latest published version of a harness CLI: {provider}.",
            maintenance_harness_latest_version,
        ),
        write_method(
            "maintenance.harnessUpdate",
            "Update a resolved harness CLI on the desktop: {command, binaryProvider, binaryPath?}.",
            maintenance_harness_update,
        ),
        method(
            "maintenance.copilotModels",
            "Read the Copilot account's available models from desktop session logs.",
            maintenance_copilot_models,
        ),
        method(
            "maintenance.inbrowseStatus",
            "Check whether the desktop's local Inbrowse HTTP service is running.",
            maintenance_inbrowse_status,
        ),
        write_method(
            "maintenance.inbrowseEnsure",
            "Ensure the desktop's local Inbrowse HTTP service is running.",
            maintenance_inbrowse_ensure,
        ),
        method(
            "maintenance.linkPreview",
            "Fetch public link title and favicon metadata on the desktop: {url}.",
            maintenance_link_preview,
        ),
        write_method(
            "maintenance.inagentPushApproval",
            "Enqueue an Inagent approval card for desktop and mobile push: {title, body, connector, cardId}.",
            maintenance_inagent_push_approval,
        ),
        // Project Sites
        write_method(
            "projectSites.publish",
            "Claim a Project Site slug and open a live cloud tunnel: {folder, slug, localPort, projectName?, customDomain?, gatewayBase?}.",
            project_sites_publish,
        ),
        write_method(
            "projectSites.unpublish",
            "Stop the live Project Site tunnel for a folder: {folder}.",
            project_sites_unpublish,
        ),
        method(
            "projectSites.tunnelStatus",
            "Read live Project Site tunnel status for a folder: {folder}.",
            project_sites_tunnel_status,
        ),
        // Sessions & Attachments
        method(
            "sessions.search",
            "Search stored desktop sessions: {options}.",
            sessions_search,
        ),
        method(
            "sessions.cancelSearch",
            "Cancel an in-flight session search: {searchOwner}.",
            sessions_cancel_search,
        ),
        write_method(
            "sessions.setLinkedWorkItem",
            "Link or unlink a work item on a session: {sessionId, linkedWorkItem?}.",
            sessions_set_linked_work_item,
        ),
        write_method(
            "sessions.rebaseProject",
            "Rebase stored sessions from one project path to another: {fromCwd, toCwd}.",
            sessions_rebase_project,
        ),
        write_method(
            "sessions.attachmentWrite",
            "Write a base64 attachment into a session's folder: {sessionId, name, data}.",
            sessions_attachment_write,
        ),
        write_method(
            "sessions.attachmentAdopt",
            "Adopt a staged attachment into a session's folder: {sessionId, path}.",
            sessions_attachment_adopt,
        ),
        method(
            "sessions.readFileBase64",
            "Read a file outside Watchman's data directory as base64: {path}.",
            sessions_read_file_base64,
        ),
    ]
}

fn failed(error: impl ToString) -> RpcError {
    RpcError::new(ErrorCode::Internal, error.to_string())
}

fn session_store_state(app: &AppHandle) -> Result<State<'_, SessionStore>, RpcError> {
    app.try_state::<SessionStore>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "the session store is not open"))
}

// ── MCP News / Sources ───────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct UrlParams {
    url: String,
}

fn mcp_source_tools(_: &dyn Host, params: UrlParams) -> Result<Vec<String>, RpcError> {
    tauri::async_runtime::block_on(crate::mcp_sources::mcp_source_tools(params.url)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct McpSourceNewsParams {
    url: String,
    topics: Vec<String>,
    #[serde(default)]
    categories: Option<Vec<String>>,
}

fn mcp_source_news(
    _: &dyn Host,
    params: McpSourceNewsParams,
) -> Result<Vec<crate::mcp_sources::NewsItem>, RpcError> {
    tauri::async_runtime::block_on(crate::mcp_sources::mcp_source_news(
        params.url,
        params.topics,
        params.categories,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct McpSourceLatestParams {
    url: String,
    #[serde(default)]
    topic: Option<String>,
    #[serde(default)]
    limit: Option<u32>,
}

fn mcp_source_latest(
    _: &dyn Host,
    params: McpSourceLatestParams,
) -> Result<Vec<crate::mcp_sources::NewsItem>, RpcError> {
    tauri::async_runtime::block_on(crate::mcp_sources::mcp_source_latest(
        params.url,
        params.topic,
        params.limit,
    ))
    .map_err(failed)
}

fn mcp_source_categories(_: &dyn Host, params: UrlParams) -> Result<Vec<String>, RpcError> {
    tauri::async_runtime::block_on(crate::mcp_sources::mcp_source_categories(params.url))
        .map_err(failed)
}

// ── Web Reader ───────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WebSearchParams {
    query: String,
}

fn web_search(
    host: &dyn Host,
    params: WebSearchParams,
) -> Result<crate::web_reader::SearchOutcome, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::web_reader::web_search(app, params.query)).map_err(failed)
}

fn web_page_text(host: &dyn Host, params: UrlParams) -> Result<String, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::web_reader::web_page_text(app, params.url))
        .map_err(failed)
}

// ── Inmetric Insights ────────────────────────────────────────────────────────

fn inmetric_snapshot(
    _: &dyn Host,
    _: NoParams,
) -> Result<inmetric::api::InsightsSnapshot, RpcError> {
    crate::inmetric_service::inmetric_snapshot().map_err(failed)
}

fn inmetric_privacy_get(
    _: &dyn Host,
    _: NoParams,
) -> Result<inmetric::privacy::PrivacyConfig, RpcError> {
    crate::inmetric_service::inmetric_privacy_get().map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InmetricPrivacySetParams {
    config: inmetric::privacy::PrivacyConfig,
}

fn inmetric_privacy_set(
    _: &dyn Host,
    params: InmetricPrivacySetParams,
) -> Result<inmetric::privacy::PrivacyConfig, RpcError> {
    crate::inmetric_service::inmetric_privacy_set(params.config).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InmetricRecordEventParams {
    input: crate::inmetric_service::FrontendMetricInput,
}

fn inmetric_record_event(
    _: &dyn Host,
    params: InmetricRecordEventParams,
) -> Result<bool, RpcError> {
    crate::inmetric_service::inmetric_record_event(params.input).map_err(failed)
}

fn inmetric_prune(_: &dyn Host, _: NoParams) -> Result<usize, RpcError> {
    tauri::async_runtime::block_on(crate::inmetric_service::inmetric_prune()).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InmetricExportManifestParams {
    preview_only: bool,
}

fn inmetric_export_manifest(
    _: &dyn Host,
    params: InmetricExportManifestParams,
) -> Result<inmetric::exporter::SignedBenchmarkManifest, RpcError> {
    crate::inmetric_service::inmetric_export_manifest(params.preview_only).map_err(failed)
}

// ── Reminders ────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReminderSetParams {
    session_ids: Vec<String>,
    due_at: i64,
}

fn reminders_set(host: &dyn Host, params: ReminderSetParams) -> Result<(), RpcError> {
    let app = app(host)?;
    let store = session_store_state(app)?;
    crate::reminders::reminder_set(app.clone(), store, params.session_ids, params.due_at)
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReminderClearParams {
    session_ids: Vec<String>,
    #[serde(default)]
    expected_due_at: Option<i64>,
}

fn reminders_clear(host: &dyn Host, params: ReminderClearParams) -> Result<(), RpcError> {
    let app = app(host)?;
    let store = session_store_state(app)?;
    crate::reminders::reminder_clear(
        app.clone(),
        store,
        params.session_ids,
        params.expected_due_at,
    )
    .map_err(failed)
}

// ── Voice Characters ─────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct IdParams {
    id: String,
}

fn voice_characters(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::voice_characters::VoiceCharacters, RpcError> {
    crate::voice_characters::voice_characters(app(host)?.clone()).map_err(failed)
}

fn voice_character_install(host: &dyn Host, params: IdParams) -> Result<String, RpcError> {
    crate::voice_characters::voice_character_install(app(host)?.clone(), params.id).map_err(failed)
}

fn voice_character_remove(host: &dyn Host, params: IdParams) -> Result<(), RpcError> {
    crate::voice_characters::voice_character_remove(app(host)?.clone(), params.id).map_err(failed)
}

// ── Claude Plugins ───────────────────────────────────────────────────────────

fn plugins_list(
    _: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::claude_plugins::OfficialPlugin>, RpcError> {
    crate::claude_plugins::claude_plugins_list().map_err(failed)
}

fn plugins_health(
    _: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::claude_plugins::PluginHealth>, RpcError> {
    Ok(crate::claude_plugins::claude_plugins_health())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PluginActionParams {
    name: String,
    action: String,
}

fn plugins_action(_: &dyn Host, params: PluginActionParams) -> Result<(), RpcError> {
    crate::claude_plugins::claude_plugin_action(params.name, params.action).map_err(failed)
}

fn plugins_update(
    host: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::claude_plugins::PluginUpdate>, RpcError> {
    crate::claude_plugins::claude_plugins_update(app(host)?.clone()).map_err(failed)
}

fn plugins_auto_update(
    host: &dyn Host,
    _: NoParams,
) -> Result<Option<crate::claude_plugins::AutoMaintenance>, RpcError> {
    Ok(crate::claude_plugins::claude_plugins_auto_update(
        app(host)?.clone(),
    ))
}

// ── Maintenance / Helpers ────────────────────────────────────────────────────

fn maintenance_repair_engine(host: &dyn Host, _: NoParams) -> Result<(), RpcError> {
    crate::memory_engine::memory_engine_repair(app(host)?.clone()).map_err(failed)
}

fn maintenance_insi_errors_ensure(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::insi_errors::InsiErrorsStatus, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::insi_errors::insi_errors_ensure(app)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct HarnessLatestVersionParams {
    provider: String,
}

fn maintenance_harness_latest_version(
    _: &dyn Host,
    params: HarnessLatestVersionParams,
) -> Result<String, RpcError> {
    tauri::async_runtime::block_on(crate::harness_updates::harness_latest_version(
        params.provider,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct HarnessUpdateParams {
    command: String,
    binary_provider: String,
    #[serde(default)]
    binary_path: Option<String>,
}

fn maintenance_harness_update(
    _: &dyn Host,
    params: HarnessUpdateParams,
) -> Result<(), RpcError> {
    tauri::async_runtime::block_on(crate::harness_updates::harness_update(
        params.command,
        params.binary_provider,
        params.binary_path,
    ))
    .map_err(failed)
}

fn maintenance_copilot_models(_: &dyn Host, _: NoParams) -> Result<Vec<String>, RpcError> {
    Ok(crate::copilot_models::copilot_available_models())
}

fn maintenance_inbrowse_status(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::inbrowse_service::InbrowseStatus, RpcError> {
    Ok(crate::inbrowse_service::inbrowse_status(app(host)?.clone()))
}

fn maintenance_inbrowse_ensure(
    host: &dyn Host,
    _: NoParams,
) -> Result<crate::inbrowse_service::InbrowseStatus, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::inbrowse_service::inbrowse_ensure(app)).map_err(failed)
}

fn maintenance_link_preview(
    _: &dyn Host,
    params: UrlParams,
) -> Result<crate::link_preview::LinkPreviewMetadata, RpcError> {
    tauri::async_runtime::block_on(crate::link_preview::fetch_link_preview(params.url))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InagentPushApprovalParams {
    title: String,
    body: String,
    connector: String,
    card_id: u64,
}

fn maintenance_inagent_push_approval(
    _: &dyn Host,
    params: InagentPushApprovalParams,
) -> Result<crate::inagent_service::InagentHttpResponse, RpcError> {
    tauri::async_runtime::block_on(crate::inagent_service::inagent_push_approval_card(
        params.title,
        params.body,
        params.connector,
        params.card_id,
    ))
    .map_err(failed)
}

// ── Project Sites ────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ProjectSitePublishParams {
    folder: String,
    slug: String,
    local_port: u16,
    #[serde(default)]
    project_name: Option<String>,
    #[serde(default)]
    custom_domain: Option<String>,
    #[serde(default)]
    gateway_base: Option<String>,
}

fn project_sites_publish(
    host: &dyn Host,
    params: ProjectSitePublishParams,
) -> Result<crate::project_sites::PublishedSiteStatus, RpcError> {
    crate::project_sites::project_site_publish(
        app(host)?.clone(),
        params.folder,
        params.slug,
        params.local_port,
        params.project_name,
        params.custom_domain,
        params.gateway_base,
    )
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct FolderParams {
    folder: String,
}

fn project_sites_unpublish(_: &dyn Host, params: FolderParams) -> Result<(), RpcError> {
    crate::project_sites::project_site_unpublish(params.folder).map_err(failed)
}

fn project_sites_tunnel_status(
    _: &dyn Host,
    params: FolderParams,
) -> Result<Option<crate::project_sites::PublishedSiteStatus>, RpcError> {
    crate::project_sites::project_site_tunnel_status(params.folder).map_err(failed)
}

// ── Sessions & Attachments ───────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SessionSearchParams {
    options: crate::session_store::SessionSearchOptions,
}

fn sessions_search(
    host: &dyn Host,
    params: SessionSearchParams,
) -> Result<crate::session_store::SessionSearchResult, RpcError> {
    let app = app(host)?;
    let store = session_store_state(app)?;
    crate::session_store::session_search(store, params.options).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CancelSessionSearchParams {
    search_owner: String,
}

fn sessions_cancel_search(_: &dyn Host, params: CancelSessionSearchParams) -> Result<(), RpcError> {
    crate::session_store::cancel_session_search(params.search_owner);
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SetLinkedWorkItemParams {
    session_id: String,
    #[serde(default)]
    linked_work_item: Option<Value>,
}

fn sessions_set_linked_work_item(
    host: &dyn Host,
    params: SetLinkedWorkItemParams,
) -> Result<(), RpcError> {
    let app = app(host)?;
    let store = session_store_state(app)?;
    crate::session_store::session_set_linked_work_item(
        app.clone(),
        store,
        params.session_id,
        params.linked_work_item,
    )
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RebaseProjectParams {
    from_cwd: String,
    to_cwd: String,
}

fn sessions_rebase_project(
    host: &dyn Host,
    params: RebaseProjectParams,
) -> Result<(), RpcError> {
    let app = app(host)?;
    let store = session_store_state(app)?;
    crate::session_store::session_rebase_project(
        app.clone(),
        store,
        params.from_cwd,
        params.to_cwd,
    )
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SessionAttachmentWriteParams {
    session_id: String,
    name: String,
    data: String,
}

fn sessions_attachment_write(
    host: &dyn Host,
    params: SessionAttachmentWriteParams,
) -> Result<String, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::session_files::session_attachment_write(
        app,
        params.session_id,
        params.name,
        params.data,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SessionAttachmentAdoptParams {
    session_id: String,
    path: String,
}

fn sessions_attachment_adopt(
    host: &dyn Host,
    params: SessionAttachmentAdoptParams,
) -> Result<String, RpcError> {
    let app = app(host)?.clone();
    tauri::async_runtime::block_on(crate::session_files::session_attachment_adopt(
        app,
        params.session_id,
        params.path,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReadFileBase64Params {
    path: String,
}

fn sessions_read_file_base64(
    host: &dyn Host,
    params: ReadFileBase64Params,
) -> Result<String, RpcError> {
    outside_data_dir(host, &crate::fs::expand_home(&params.path))?;
    tauri::async_runtime::block_on(crate::fs::read_file_base64(params.path)).map_err(failed)
}
