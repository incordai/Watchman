// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The web client's stand-in for the Tauri IPC. `@tauri-apps/api` sends every
// command and event listener through `window.__TAURI_INTERNALS__`; in a browser
// that object is this bridge, which carries each command to the runtime API
// over the WebSocket of the `watchman serve` that served the page.
//
// Commands with an API method are mapped (ROUTES). A few are answered here
// because a browser tab is not a desktop window (LOCAL), and one is turned
// down quietly because its caller already does the browser's version
// (DECLINED). Any other fails with a clear "not available in the web client"
// error and is reported, never answered with empty data.

/** What the bridge needs of a WebSocket: the browser's, or a test's. */
export type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

type Args = Record<string, unknown>;

/** A Tauri command carried by an API method. */
type Route = {
  /** Or chosen from the arguments, where one command does two things. */
  method: string | ((args: Args) => string);
  params?: (args: Args) => unknown;
  /** Tauri answers `null` where the API says `not_found`. */
  missingIsNull?: boolean;
  /** The command's answer, from the method's when they differ. */
  result?: (value: unknown) => unknown;
  /**
   * The method an older desktop serves instead, asked when it answers that it
   * has no `method` (`runtime/rpc.rs` dispatch: "no method <name>"), with
   * `fallbackParams` (its own, stricter, params). The hosted phone app meets
   * desktops of every version.
   */
  fallback?: string;
  fallbackParams?: (args: Args) => unknown;
};

/**
 * A session comes to the phone in pieces of at most this much, newest first:
 * a whole answer must fit one frame of the engine's desktop socket (768 KiB,
 * `link/local.rs` MAX_LOCAL_FRAME), and a small first piece shows at once.
 */
const SESSION_PAGE_BYTES = 256 * 1024;

export class WebUnsupported extends Error {}

const unsupported = (what: string) =>
  new WebUnsupported(`${what} isn't available in the web client yet.`);

/** `{base64}` from the desktop as the ArrayBuffer a window's command returns. */
const bytesOf = (value: unknown) => {
  const text = atob(String((value as { base64?: unknown } | null)?.base64 ?? ""));
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes.buffer;
};

/** A `cloud_call` that only reads: a GET, which is what no method and no body is. */
const isCloudRead = (args: Args) =>
  args.body == null && (args.method == null || String(args.method).toUpperCase() === "GET");

const managedOnTheDesktop = () => {
  throw "Phones and devices are managed on the computer Watchman runs on.";
};

/** The agents the window locates one command each (`harness_resolve_*`). */
const AGENTS = [
  "claude",
  "codex",
  "copilot",
  "incode",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
  "agy",
];

const pick =
  (...keys: string[]) =>
  (args: Args) =>
    Object.fromEntries(keys.map((key) => [key, args[key]]));

/** The agent a window's `harness_spawn` / `harness_exec` is for; a program with none isn't carried. */
const agentOf = (args: Args) => {
  if (typeof args.binaryProvider !== "string" || !args.binaryProvider) {
    throw unsupported("Starting a program that isn't an agent");
  }
  return args.binaryProvider;
};

export const ROUTES: Record<string, Route> = {
  notes_list: { method: "notes.list" },
  notes_get: { method: "notes.get", params: pick("id"), missingIsNull: true },
  notes_upsert: { method: "notes.upsert", params: (args) => args.note },
  notes_delete: { method: "notes.delete", params: pick("id") },
  // The window has no such command: its projects are its own recents. The
  // phone app's project picker (`app/mobile`) asks the server instead.
  session_list_projects: { method: "projects.list" },
  session_list_by_project: { method: "sessions.list", params: pick("cwd") },
  // The newest part of a session, never the whole: a large one cannot cross
  // the link (`runtime/session_pages.rs`). Older parts: session_get_older.
  session_get: {
    method: "sessions.getTail",
    params: (args) => ({ sessionId: args.sessionId, maxBytes: SESSION_PAGE_BYTES }),
    missingIsNull: true,
    fallback: "sessions.get",
    fallbackParams: pick("sessionId"),
  },
  session_get_older: {
    method: "sessions.getOlder",
    params: (args) => ({ sessionId: args.sessionId, before: args.before, maxBytes: SESSION_PAGE_BYTES }),
  },
  pty_spawn: {
    method: "terminals.open",
    params: (args) => {
      if (args.agent) throw unsupported("Starting an agent in a terminal tab");
      return pick("id", "cwd", "cols", "rows")(args);
    },
  },
  pty_write: { method: "terminals.write", params: pick("id", "data") },
  pty_resize: { method: "terminals.resize", params: pick("id", "cols", "rows") },
  pty_kill: { method: "terminals.close", params: pick("id") },
  git_worktrees: { method: "worktrees.list", params: pick("cwd") },
  git_worktree_create: {
    method: "worktrees.create",
    params: pick("cwd", "branch", "base", "existing"),
  },
  git_worktree_remove: {
    method: "worktrees.remove",
    params: (args) => ({
      cwd: args.cwd,
      path: args.path,
      force: args.force,
      keepSessions: args.keepSessions ?? null,
    }),
  },
  git_worktrees_stamp: { method: "worktrees.stamp", params: pick("cwd") },
  git_worktree_merge_review: { method: "worktrees.mergeReview", params: pick("cwd", "path") },
  git_worktree_merge: {
    method: "worktrees.merge",
    params: (args) => ({ cwd: args.cwd, path: args.path, expectedHead: args.expectedHead ?? null }),
  },
  // A project's files and git state, as Explorer and Changes read them
  // (`src-tauri/src/runtime/code.rs`).
  list_dir: { method: "files.list", params: pick("path") },
  list_project_files: { method: "files.projectFiles", params: pick("cwd") },
  resolve_project_location: {
    method: "files.locateProject",
    params: (args) => ({ path: args.path, identity: args.identity ?? null }),
  },
  read_text_file: { method: "files.read", params: pick("path") },
  read_file_preview: { method: "files.preview", params: pick("path", "maxLines", "startLine") },
  // The window gets the bytes as an ArrayBuffer; over JSON they come as base64.
  read_binary_file: { method: "files.readBinary", params: pick("path"), result: bytesOf },
  stat_files: { method: "files.stat", params: pick("paths") },
  git_diff_stats: { method: "git.diffStats", params: pick("cwd") },
  git_diff_index: { method: "git.diffIndex", params: pick("cwd") },
  git_diff_files: { method: "git.diffFiles", params: pick("cwd") },
  git_file_diff: { method: "git.fileDiff", params: pick("cwd", "relative", "staged") },
  git_history: { method: "git.history", params: pick("cwd", "limit") },
  git_commit_files: { method: "git.commitFiles", params: pick("cwd", "sha") },
  git_commit_file_diff: { method: "git.commitFileDiff", params: pick("cwd", "sha", "relative") },
  git_branches: { method: "git.branches", params: pick("cwd") },
  git_head_message: { method: "git.headMessage", params: pick("cwd") },
  git_pr_status: { method: "git.prStatus", params: pick("cwd") },
  git_github_repositories: { method: "git.githubRepositories", params: pick("cwd") },
  // What the window asks about the desktop it runs on
  // (`src-tauri/src/runtime/desk.rs`).
  home_dir: { method: "desk.homeDir" },
  // The phone's own log lines (`shared/appLog.ts`), kept in the desktop's
  // watchman.log as `device.<event>` (`runtime/desk.rs` app.log): a sound the
  // phone did not play names its reason there.
  app_log: { method: "app.log", params: pick("event", "detail") },
  default_cwd: { method: "desk.defaultCwd" },
  ...Object.fromEntries(
    AGENTS.map((agent) => [
      `harness_resolve_${agent}`,
      { method: "agents.locate", params: () => ({ agent }) },
    ]),
  ),
  // The window hands in its own paths and gets the ones in use; a tab only
  // reads the desktop's, so a phone's settings never steer the desktop.
  harness_runtime_binary_paths: { method: "agents.binaryPaths", params: () => ({}) },
  // A configured path is the desktop's own (`agents.binaryPaths` above), so
  // where the agent is, is the desktop's answer too.
  harness_resolve_configured: {
    method: "agents.locate",
    params: (args) => ({ agent: args.provider }),
  },
  // The phone's turn runs its agent on the desktop (`runtime/agents.rs`).
  // The tab names the agent and never the program: the path the window
  // passes (`command`, `binaryPath`) stays behind, and the desktop picks the
  // program it would run itself.
  harness_spawn: {
    method: "agents.spawn",
    params: (args) => ({
      sessionId: args.sessionId,
      agent: agentOf(args),
      args: args.args,
      cwd: args.cwd,
      account: args.account ?? null,
      // Subagents off for agy (`subagentPrefs.ts`); sent only when set.
      ...(args.subagentsOff === true ? { subagentsOff: true } : {}),
      // A chat's stream is logged on the desktop, where its row is saved
      // (`session_events.rs`); sent only when the tab asks for it.
      ...(args.eventLog ? { eventLog: args.eventLog } : {}),
      // An orchestration worker's agy inside the sandbox run pool (harness.rs `agent_command`): carried, never
      // dropped, so the desktop wraps it or refuses it and never starts it unconfined.
      ...(args.sandboxed === true ? { sandboxed: true } : {}),
    }),
  },
  harness_write: { method: "agents.write", params: (args) => ({ sessionId: args.sessionId, line: args.line, ...(args.origin ? { origin: args.origin } : {}) }) },
  harness_kill: { method: "agents.kill", params: pick("sessionId") },
  // OpenCode's server on the desktop's loopback: the desktop lets a device
  // reach only the port of a server it started there (`runtime/agents.rs`).
  harness_free_port: { method: "agents.freePort", params: () => ({}) },
  harness_http: {
    method: "agents.http",
    // `log` marks a chat's request for the session event log (`session_events.rs`).
    params: pick("url", "method", "headers", "body", "timeoutMs", "log"),
  },
  harness_sse_open: {
    method: "agents.sseOpen",
    params: pick("sessionId", "url", "headers", "eventLog"),
  },
  harness_sse_close: { method: "agents.sseClose", params: pick("sessionId") },
  // The phone's Chat runs its agents where the window's does: a folder of
  // its own on the desktop, never a project (`chat_workspace.rs`).
  chat_workspace_dir: { method: "chat.workspaceDir", params: () => ({}) },
  harness_exec: {
    method: "agents.exec",
    params: (args) => ({ agent: agentOf(args), args: args.args, cwd: args.cwd ?? null }),
  },
  // The session a phone's turn is in, kept on the desktop with the window's
  // (`runtime/session_writes.rs`), and the snapshots its Keep and Undo use.
  // A tab never names files to delete: only the session's own images go.
  session_upsert: { method: "sessions.upsert", params: (args) => args.session },
  session_set_archived: { method: "sessions.setArchived", params: pick("sessionId", "archived") },
  session_set_pinned: { method: "sessions.setPinned", params: pick("sessionId", "pinned") },
  session_delete: { method: "sessions.delete", params: pick("sessionId") },
  // Allow or Deny on a tool call that a turn running in the desktop window
  // waits on (`runtime/turn_answers.rs`; sent by `app/hooks/useTurnControls.ts`
  // for a session whose turn this tab does not hold). The session id is the
  // window's own, as the streamed turn carried it, so it is not mapped.
  session_answer_approval: {
    method: "sessions.answerApproval",
    params: pick("sessionId", "requestId", "decision"),
  },
  // A Chat conversation the phone runs, live on the desktop and other phones
  // (`runtime/chats.rs`, `features/chat/model/chatStream.ts`).
  chat_stream_push: { method: "chats.push", params: pick("chat", "origin") },
  session_checkpoint_ensure: { method: "checkpoints.ensure", params: pick("sessionId", "cwd") },
  session_checkpoint_prepare: {
    method: "checkpoints.prepare",
    params: pick("sessionId", "cwd", "paths"),
  },
  session_checkpoint_capture: {
    method: "checkpoints.capture",
    params: pick("sessionId", "cwd", "paths"),
  },
  session_checkpoint_status: { method: "checkpoints.status", params: pick("sessionId", "cwd") },
  session_checkpoint_file_diff: {
    method: "checkpoints.fileDiff",
    params: pick("sessionId", "cwd", "relative"),
  },
  session_checkpoint_keep: {
    method: "checkpoints.keep",
    params: (args) => ({ sessionId: args.sessionId, cwd: args.cwd, relative: args.relative ?? null }),
  },
  session_checkpoint_undo: {
    method: "checkpoints.undo",
    params: (args) => ({ sessionId: args.sessionId, cwd: args.cwd, relative: args.relative ?? null }),
  },
  session_checkpoint_forget: { method: "checkpoints.forget", params: pick("sessionId") },
  session_checkpoint_cleanup_safe: {
    method: "checkpoints.cleanupSafe",
    params: pick("sessionId", "cwd"),
  },
  session_checkpoint_apply: {
    method: "checkpoints.apply",
    params: pick("sessionId", "fromCwd", "toCwd"),
  },
  reminder_list: { method: "reminders.list" },
  control_load: { method: "orchestration.load", params: pick("leadId") },
  linear_status: { method: "linear.status" },
  jira_status: { method: "jira.status" },
  gitlab_status: { method: "gitlab.status" },
  azure_devops_status: { method: "azureDevops.status" },
  git_github_status: { method: "github.status" },
  git_github_work_items: {
    method: "github.workItems",
    params: pick("cwd", "repo", "kind", "assignedToMe", "state", "search", "limit"),
  },
  session_list_linked: { method: "sessions.listLinked" },
  // The window has no such command: it knows its own running turns. The phone
  // asks which sessions the desktop is running (`app/mobile/liveSessions.ts`).
  sessions_live: { method: "sessions.live" },
  // Each running turn's newest blocks as last streamed, for a phone that
  // rejoins in a quiet stretch (`app/mobile/desktopSessions.ts` refreshStreams).
  session_stream_tails: { method: "sessions.streamTails" },
  provider_keys_status: { method: "providers.keysStatus", params: pick("provider") },
  provider_account_identity: {
    method: "providers.accountIdentity",
    params: pick("provider", "accountId"),
  },
  fetch_claude_usage: { method: "providers.claudeUsage", params: pick("accountId") },
  cloud_session_status: { method: "cloud.sessionStatus", params: pick("base") },
  git_github_work_item_details: {
    method: "github.workItemDetails",
    params: pick("cwd", "repo", "kind", "number"),
  },
  git_github_work_item_thread: {
    method: "github.workItemThread",
    params: pick("cwd", "repo", "kind", "number"),
  },
  git_github_pr_checks: { method: "github.prChecks", params: pick("cwd", "repo", "number") },
  fetch_inbox_media: { method: "github.media", params: pick("url"), result: bytesOf },
  // Reading the cloud account is looking; anything else changes it and needs
  // full access (`runtime/desk.rs` cloud.get / cloud.call).
  cloud_call: {
    method: (args) => (isCloudRead(args) ? "cloud.get" : "cloud.call"),
    params: (args) =>
      isCloudRead(args)
        ? { base: args.base, path: args.path }
        : { base: args.base, path: args.path, method: args.method ?? null, body: args.body ?? null },
  },
  // The app's version is the desktop's, whose page this is.
  "plugin:app|version": {
    method: "runtime.status",
    result: (status) => (status as { version?: unknown } | null)?.version ?? null,
  },
  // Personal Assistant (`inagent`) bridged from desktop (`runtime/mobile_settings.rs`).
  inagent_http: {
    method: "inagent.http",
    params: (args) => ({
      method: args.method,
      path: args.path,
      body: args.body ?? null,
    }),
  },
  inagent_status: { method: "inagent.status" },
  inagent_ensure: { method: "inagent.ensure" },
  // Provider API keys, multi-account profiles & Incode settings.
  provider_key_set: { method: "providers.keySet", params: pick("provider", "name", "value") },
  provider_key_delete: { method: "providers.keyDelete", params: pick("provider", "name") },
  incode_keys_engine_sync: { method: "providers.incodeKeysSync" },
  provider_accounts_load: { method: "providers.accountsLoad" },
  provider_accounts_save: { method: "providers.accountsSave", params: pick("state") },
  provider_account_remove: { method: "providers.accountRemove", params: pick("provider", "accountId") },
  provider_account_key_status: { method: "providers.accountKeyStatus", params: pick("provider", "accountId") },
  provider_account_key_set: { method: "providers.accountKeySet", params: pick("provider", "accountId", "key") },
  provider_account_key_delete: { method: "providers.accountKeyDelete", params: pick("provider", "accountId") },
  provider_account_codex_api_login: { method: "providers.codexApiLogin", params: pick("accountId", "key") },
  provider_account_folder: { method: "providers.accountFolder", params: pick("provider", "accountId") },
  fetch_pi_usage: { method: "providers.piUsage", params: pick("provider") },
  fetch_opencode_go_usage: { method: "providers.opencodeGoUsage" },
  incode_api_fallback: { method: "providers.incodeApiFallback" },
  incode_api_fallback_set: { method: "providers.incodeApiFallbackSet", params: pick("entries") },
  incode_api_service_add: { method: "providers.incodeApiServiceAdd", params: pick("service") },
  incode_sub_models: { method: "providers.incodeSubModels" },
  incode_sub_model_set: { method: "providers.incodeSubModelSet", params: pick("route", "model") },
  incode_token_limits: { method: "providers.incodeTokenLimits" },
  incode_token_limits_set: { method: "providers.incodeTokenLimitsSet", params: pick("limits") },
  // Project secrets (write-only values, never returned to mobile).
  project_secrets_list: { method: "secrets.list", params: pick("cwd") },
  project_secret_set: { method: "secrets.set", params: pick("cwd", "name", "value", "env") },
  project_secret_delete: { method: "secrets.delete", params: pick("cwd", "name", "env") },
  // Connectors & agent mail.
  connectors_list: { method: "connectors.list" },
  connector_create: {
    method: "connectors.create",
    params: (args) => ({
      kind: args.kind,
      auth: args.auth,
      label: args.label,
      config: args.config ?? {},
      secrets: args.secrets ?? {},
      profile: args.profile ?? "",
    }),
  },
  connector_remove: { method: "connectors.remove", params: pick("id") },
  connector_test: { method: "connectors.test", params: pick("id") },
  connector_uses_list: { method: "connectors.usesList", params: pick("ownerKind", "ownerId") },
  connector_use_add: {
    method: "connectors.useAdd",
    params: (args) => ({
      connectorId: args.connectorId,
      ownerKind: args.ownerKind,
      ownerId: args.ownerId,
      departmentId: args.departmentId ?? null,
      useKind: args.useKind,
      mode: args.mode,
    }),
  },
  connector_use_remove: { method: "connectors.useRemove", params: pick("id") },
  connector_use_sync: { method: "connectors.useSync", params: pick("id") },
  social_login_browsers: { method: "connectors.socialLoginBrowsers" },
  social_login_status: { method: "connectors.socialLoginStatus", params: pick("site", "profile") },
  agent_mail_chosen: { method: "agentMail.chosen" },
  agent_mail_choose: { method: "agentMail.choose", params: pick("id") },
  agent_mail_update: { method: "agentMail.update", params: pick("id", "addresses") },
  agent_mail_test: { method: "agentMail.test", params: pick("id") },
  agent_mail_drafts: { method: "agentMail.drafts" },
  agent_mail_decide: {
    method: "agentMail.decide",
    params: (args) => ({ id: args.id, decision: args.decision, edit: args.edit ?? null }),
  },
  // Inbox integration credentials.
  linear_set_token: { method: "linear.setToken", params: pick("token") },
  jira_set_config: { method: "jira.setConfig", params: pick("site", "email", "token") },
  gitlab_set_config: { method: "gitlab.setConfig", params: pick("url", "token") },
  azure_devops_set_config: { method: "azureDevops.setConfig", params: pick("url", "token") },
  // Local models.
  local_models_choices: { method: "localModels.choices" },
  local_models_choose: { method: "localModels.choose", params: pick("model", "value") },
  local_models_restart_engine: { method: "localModels.restartEngine" },
  // Services, resources, permissions, calendar, session capture & research sync.
  software_status: { method: "services.softwareStatus" },
  web_reader_status: { method: "services.webReaderStatus" },
  insi_errors_status: { method: "services.insiErrorsStatus" },
  system_resources: { method: "desk.systemResources" },
  agent_memory: {
    method: "desk.agentMemory",
    params: (args) => ({ sessionIds: args.sessionIds ?? null }),
  },
  permissions_status: { method: "desk.permissionsStatus" },
  calendar_list_events: {
    method: "calendar.listEvents",
    params: (args) => ({ date: args.date ?? null, days: args.days ?? null }),
  },
  calendar_create_event: {
    method: "calendar.createEvent",
    params: (args) => ({
      title: args.title,
      startIso: args.startIso,
      endIso: args.endIso,
      calendarName: args.calendarName ?? null,
      location: args.location ?? null,
      notes: args.notes ?? null,
    }),
  },
  incu_status: { method: "incu.status" },
  incu_ensure: { method: "incu.ensure" },
  incu_call: {
    method: "incu.call",
    params: (args) => ({
      tool: args.tool,
      arguments: args.arguments ?? {},
    }),
  },
  incu_stop: { method: "incu.stop" },
  session_capture_settings_get: { method: "sessionCapture.get" },
  session_capture_settings_set: { method: "sessionCapture.set", params: pick("settings") },
  research_engine_sync: {
    method: "research.sync",
    params: (args) => ({
      githubConnectorId: args.githubConnectorId ?? null,
      xConnectorId: args.xConnectorId ?? null,
    }),
  },
  // Synced desktop <-> mobile preferences.
  synced_prefs_get_all: { method: "prefs.getAll" },
  synced_prefs_set: { method: "prefs.set", params: pick("entries", "origin") },
  // ── Full mobile / headless Watchman parity (runtime/mobile_extras.rs) ──────
  mcp_source_tools: { method: "mcp.sourceTools", params: pick("url") },
  mcp_source_news: {
    method: "mcp.sourceNews",
    params: (args) => ({ url: args.url, topics: args.topics, categories: args.categories ?? null }),
  },
  mcp_source_latest: {
    method: "mcp.sourceLatest",
    params: (args) => ({ url: args.url, topic: args.topic ?? null, limit: args.limit ?? null }),
  },
  mcp_source_categories: { method: "mcp.sourceCategories", params: pick("url") },
  web_search: { method: "web.search", params: pick("query") },
  web_page_text: { method: "web.pageText", params: pick("url") },
  inmetric_snapshot: { method: "inmetric.snapshot" },
  inmetric_privacy_get: { method: "inmetric.privacyGet" },
  inmetric_privacy_set: { method: "inmetric.privacySet", params: pick("config") },
  inmetric_record_event: { method: "inmetric.recordEvent", params: pick("input") },
  inmetric_prune: { method: "inmetric.prune" },
  inmetric_export_manifest: { method: "inmetric.exportManifest", params: pick("previewOnly") },
  reminder_set: { method: "reminders.set", params: pick("sessionIds", "dueAt") },
  reminder_clear: {
    method: "reminders.clear",
    params: (args) => ({ sessionIds: args.sessionIds, expectedDueAt: args.expectedDueAt ?? null }),
  },
  voice_characters: { method: "voice.characters" },
  voice_character_install: { method: "voice.characterInstall", params: pick("id") },
  voice_character_remove: { method: "voice.characterRemove", params: pick("id") },
  claude_plugins_list: { method: "plugins.list" },
  claude_plugins_health: { method: "plugins.health" },
  claude_plugin_action: { method: "plugins.action", params: pick("name", "action") },
  claude_plugins_update: { method: "plugins.update" },
  claude_plugins_auto_update: { method: "plugins.autoUpdate" },
  memory_engine_repair: { method: "maintenance.repairEngine" },
  insi_errors_ensure: { method: "maintenance.insiErrorsEnsure" },
  harness_latest_version: { method: "maintenance.harnessLatestVersion", params: pick("provider") },
  harness_update: {
    method: "maintenance.harnessUpdate",
    params: (args) => ({
      command: args.command,
      binaryProvider: args.binaryProvider,
      binaryPath: args.binaryPath ?? null,
    }),
  },
  copilot_available_models: { method: "maintenance.copilotModels" },
  inbrowse_status: { method: "maintenance.inbrowseStatus" },
  inbrowse_ensure: { method: "maintenance.inbrowseEnsure" },
  fetch_link_preview: { method: "maintenance.linkPreview", params: pick("url") },
  inagent_push_approval_card: {
    method: "maintenance.inagentPushApproval",
    params: pick("title", "body", "connector", "cardId"),
  },
  project_site_publish: {
    method: "projectSites.publish",
    params: (args) => ({
      folder: args.folder,
      slug: args.slug,
      localPort: args.localPort,
      projectName: args.projectName ?? null,
      customDomain: args.customDomain ?? null,
      gatewayBase: args.gatewayBase ?? null,
    }),
  },
  project_site_unpublish: { method: "projectSites.unpublish", params: pick("folder") },
  project_site_tunnel_status: { method: "projectSites.tunnelStatus", params: pick("folder") },
  session_search: { method: "sessions.search", params: pick("options") },
  cancel_session_search: { method: "sessions.cancelSearch", params: pick("searchOwner") },
  session_set_linked_work_item: {
    method: "sessions.setLinkedWorkItem",
    params: (args) => ({ sessionId: args.sessionId, linkedWorkItem: args.linkedWorkItem ?? null }),
  },
  session_rebase_project: { method: "sessions.rebaseProject", params: pick("fromCwd", "toCwd") },
  session_attachment_write: { method: "sessions.attachmentWrite", params: pick("sessionId", "name", "data") },
  session_attachment_adopt: { method: "sessions.attachmentAdopt", params: pick("sessionId", "path") },
  read_file_base64: { method: "sessions.readFileBase64", params: pick("path") },
  // ── Projects, profiles, file writes, search & git writes (runtime/mobile_workspace.rs) ──
  default_projects_place: { method: "projects.defaultPlace" },
  project_folder_kind: { method: "projects.folderKind", params: pick("path") },
  refused_project_place: { method: "projects.refusedPlace", params: pick("path") },
  resolve_project_subfolder: { method: "projects.resolveSubfolder", params: pick("start", "folder") },
  create_project_folder: { method: "projects.createFolder", params: pick("place", "name") },
  clone_repo: { method: "projects.cloneRepo", params: pick("url", "parent") },
  project_profile_get: { method: "projects.profileGet", params: pick("cwd") },
  project_profile_save_links: {
    method: "projects.profileSaveLinks",
    params: (args) => ({
      cwd: args.cwd,
      githubUrl: args.githubUrl ?? "",
      liveUrl: args.liveUrl ?? "",
      stagingUrl: args.stagingUrl ?? "",
      devUrl: args.devUrl ?? "",
      buildCmd: args.buildCmd ?? "",
      testCmd: args.testCmd ?? "",
      deployCmd: args.deployCmd ?? "",
    }),
  },
  project_server_save: {
    method: "projects.serverSave",
    params: (args) => ({
      cwd: args.cwd,
      env: args.env ?? null,
      label: args.label ?? "",
      host: args.host,
      user: args.user ?? "",
      port: args.port ?? null,
      auth: args.auth ?? "",
      remotePath: args.remotePath ?? "",
      credential: args.credential ?? null,
    }),
  },
  project_server_delete: {
    method: "projects.serverDelete",
    params: (args) => ({ cwd: args.cwd, env: args.env ?? null }),
  },
  project_secrets_scan_env: { method: "secrets.scanEnv", params: pick("cwd") },
  project_secrets_import_env: {
    method: "secrets.importEnv",
    params: (args) => ({
      cwd: args.cwd,
      stripFiles: args.stripFiles ?? null,
      includeProduction: args.includeProduction ?? null,
    }),
  },
  write_text_file: { method: "files.write", params: pick("path", "content") },
  create_path: { method: "files.create", params: pick("parent", "name", "isDir") },
  rename_path: { method: "files.rename", params: pick("path", "name") },
  delete_path: { method: "files.delete", params: pick("path") },
  move_path: { method: "files.move", params: pick("from", "destParent") },
  copy_path: { method: "files.copy", params: pick("from", "destParent") },
  search_project: { method: "files.search", params: (args) => args.options ?? args },
  cancel_project_search: { method: "files.cancelSearch", params: pick("cwd", "searchId") },
  git_stage_file: { method: "git.stageFile", params: pick("cwd", "relative") },
  git_stage_all: { method: "git.stageAll", params: pick("cwd") },
  git_stage_contents: { method: "git.stageContents", params: pick("cwd", "relative", "contents") },
  git_unstage_file: { method: "git.unstageFile", params: pick("cwd", "relative") },
  git_unstage_all: { method: "git.unstageAll", params: pick("cwd") },
  git_commit: {
    method: "git.commit",
    params: (args) => ({ cwd: args.cwd, message: args.message, amend: args.amend ?? false }),
  },
  git_push: { method: "git.push", params: pick("cwd") },
  git_pull: { method: "git.pull", params: pick("cwd") },
  git_sync: { method: "git.sync", params: pick("cwd") },
  git_checkout: {
    method: "git.checkout",
    params: (args) => ({ cwd: args.cwd, name: args.name, remote: args.remote ?? null }),
  },
  git_create_branch: { method: "git.createBranch", params: pick("cwd", "name") },
  git_stash: {
    method: "git.stash",
    params: (args) => ({ cwd: args.cwd, message: args.message ?? null }),
  },
  git_discard_file: { method: "git.discardFile", params: pick("cwd", "relative") },
  git_discard_all: { method: "git.discardAll", params: pick("cwd") },
  git_pr_create: { method: "git.prCreate", params: pick("cwd", "title", "body", "base", "head") },
  git_worktree_rename_branch: {
    method: "git.worktreeRenameBranch",
    params: pick("cwd", "path", "expected", "branch"),
  },
  git_worktree_check_remove: {
    method: "git.worktreeCheckRemove",
    params: (args) => ({ cwd: args.cwd, path: args.path, force: args.force ?? false }),
  },
  git_orchestration_worktree_create: {
    method: "git.orchestrationWorktreeCreate",
    params: pick("cwd", "branch"),
  },
  git_orchestration_branch_remove: {
    method: "git.orchestrationBranchRemove",
    params: pick("cwd", "branch"),
  },
  git_github_repo: { method: "github.repo", params: pick("cwd") },
  git_github_work_item: { method: "github.workItem", params: pick("cwd", "repo", "kind", "number") },
  git_github_work_item_comment: {
    method: "github.workItemComment",
    params: (args) => ({
      cwd: args.cwd,
      repo: args.repo,
      kind: args.kind,
      number: args.number,
      body: args.body,
      inReplyTo: args.inReplyTo ?? "",
    }),
  },
  git_github_pr_diff: {
    method: "github.prDiff",
    params: (args) => ({
      cwd: args.cwd,
      repo: args.repo,
      number: args.number,
      fullContext: args.fullContext ?? null,
    }),
  },
  git_github_pr_action: {
    method: "github.prAction",
    params: pick("cwd", "repo", "number", "action"),
  },
  git_github_check_details: { method: "github.checkDetails", params: pick("cwd", "repo", "jobId") },
  // ── Orchestration control & full Inbox readers (runtime/mobile_ops.rs) ─────
  control_enable: {
    method: "orchestration.enable",
    params: (args) => ({
      sessionId: args.sessionId,
      cwd: args.cwd,
      replaceSessionId: args.replaceSessionId ?? null,
    }),
  },
  control_disable: { method: "orchestration.disable", params: pick("sessionId") },
  control_save: { method: "orchestration.save", params: pick("leadId", "state") },
  control_unfinished: { method: "orchestration.unfinished" },
  control_reply: { method: "orchestration.reply", params: pick("id", "response") },
  control_attach_worker: { method: "orchestration.attachWorker", params: pick("leadId", "sessionId") },
  control_authorize_turn: {
    method: "orchestration.authorizeTurn",
    params: pick("sessionId", "cwd", "appAccess"),
  },
  control_turn_finished: { method: "orchestration.turnFinished", params: pick("sessionId") },
  orch_run_action: { method: "orchestration.runAction", params: pick("runId", "body") },
  orch_run_token_save: { method: "orchestration.tokenSave", params: pick("runId", "token") },
  orch_run_token_forget: { method: "orchestration.tokenForget", params: pick("runId") },
  control_wag_set: {
    method: "orchestration.wagSet",
    params: pick("sessionId", "token", "issuer", "jwksUrl", "tokenEndpoint"),
  },
  control_wag_clear: { method: "orchestration.wagClear", params: pick("sessionId") },
  linear_list_teams: { method: "linear.listTeams" },
  linear_list_issues: {
    method: "linear.listIssues",
    params: (args) => ({
      assignedToMe: args.assignedToMe,
      state: args.state,
      teamIds: args.teamIds ?? [],
      limit: args.limit ?? null,
    }),
  },
  linear_issue_details: { method: "linear.issueDetails", params: pick("id") },
  linear_issue_thread: { method: "linear.issueThread", params: pick("id") },
  linear_issue_comment: {
    method: "linear.issueComment",
    params: (args) => ({ id: args.id, body: args.body, parentId: args.parentId ?? null }),
  },
  jira_list_projects: { method: "jira.listProjects" },
  jira_list_issues: {
    method: "jira.listIssues",
    params: (args) => ({
      assignedToMe: args.assignedToMe,
      state: args.state,
      projectIds: args.projectIds ?? [],
      limit: args.limit ?? null,
    }),
  },
  jira_issue_details: { method: "jira.issueDetails", params: pick("key") },
  jira_issue_thread: { method: "jira.issueThread", params: pick("key") },
  jira_issue_comment: { method: "jira.issueComment", params: pick("key", "body") },
  gitlab_repo: { method: "gitlab.repo", params: pick("cwd") },
  gitlab_list_work_items: {
    method: "gitlab.listWorkItems",
    params: (args) => ({
      cwd: args.cwd,
      kind: args.kind,
      assignedToMe: args.assignedToMe,
      state: args.state,
      limit: args.limit ?? null,
    }),
  },
  gitlab_list_todos: {
    method: "gitlab.listTodos",
    params: (args) => ({ kind: args.kind, limit: args.limit ?? null }),
  },
  gitlab_work_item_details: { method: "gitlab.workItemDetails", params: pick("repo", "kind", "number") },
  gitlab_work_item_thread: { method: "gitlab.workItemThread", params: pick("repo", "kind", "number") },
  gitlab_work_item_comment: {
    method: "gitlab.workItemComment",
    params: pick("repo", "kind", "number", "body"),
  },
  gitlab_mr_diff: { method: "gitlab.mrDiff", params: pick("repo", "number") },
  azure_devops_repo: { method: "azureDevops.repo", params: pick("cwd") },
  azure_devops_list_work_items: {
    method: "azureDevops.listWorkItems",
    params: (args) => ({
      cwd: args.cwd,
      kind: args.kind,
      assignedToMe: args.assignedToMe,
      state: args.state,
      limit: args.limit ?? null,
    }),
  },
  azure_devops_list_todos: {
    method: "azureDevops.listTodos",
    params: (args) => ({ kind: args.kind, limit: args.limit ?? null }),
  },
  azure_devops_work_item_details: {
    method: "azureDevops.workItemDetails",
    params: pick("repo", "kind", "number"),
  },
  azure_devops_work_item_thread: {
    method: "azureDevops.workItemThread",
    params: pick("repo", "kind", "number"),
  },
  azure_devops_work_item_comment: {
    method: "azureDevops.workItemComment",
    params: pick("repo", "kind", "number", "body"),
  },
  azure_devops_mr_diff: { method: "azureDevops.mrDiff", params: pick("repo", "number") },
  agent_mail_inbox: { method: "agentMail.inbox" },
  agent_mail_open: { method: "agentMail.open", params: pick("connector", "id") },
  agent_email_inboxes: { method: "agentEmail.inboxes" },
  agent_email_open: { method: "agentEmail.open", params: pick("id", "message") },
  agent_email_new: { method: "agentEmail.new", params: pick("sessionId", "via") },
  agent_email_read: {
    method: "agentEmail.read",
    params: (args) => ({ role: args.role, address: args.address, id: args.id ?? null }),
  },
  agent_email_draft: { method: "agentEmail.draft", params: pick("sessionId", "role", "draft") },
  agent_email_delete: { method: "agentEmail.delete", params: pick("sessionId", "id") },
  agent_email_wait: {
    method: "agentEmail.wait",
    params: (args) => ({
      sessionId: args.sessionId,
      id: args.id,
      from: args.from ?? null,
      subject: args.subject ?? null,
      wait: args.wait,
    }),
  },
  agent_email_end: { method: "agentEmail.end", params: pick("sessionId") },
};

/**
 * What a browser tab answers itself: the desktop window's own chrome and
 * cross-window bookkeeping, which has no counterpart on the desktop for a
 * phone to reach, so the tab's own answer is the true one.
 */
export const LOCAL: Record<string, (args: Args) => unknown> = {
  // Window glass and the macOS traffic lights: a tab has neither.
  set_window_background_blur: () => null,
  set_window_glass_enabled: () => null,
  set_traffic_lights_visible: () => null,
  browser_tooltip: () => null,
  runtime_serving: () => false,
  install_stamp: () => null,
  crash_log_unseen: () => null,
  insi_errors_report_frontend: () => null,
  session_events_note: () => null,
  session_stream_push: () => null,
  sessions_live_set: () => null,
  session_take_in_flight: () => null,
  // The tab's title is its window title.
  "plugin:window|set_title": (args) => {
    if (typeof document !== "undefined") document.title = String(args.value ?? "");
    return null;
  },
  "plugin:window|is_maximized": () => false,
  // The dock badge: an installed web app's own badge, where the browser has one.
  set_dock_badge: (args) => {
    const badge = typeof navigator === "undefined"
      ? undefined
      : (navigator as Navigator & {
          setAppBadge?: (count: number) => Promise<void>;
          clearAppBadge?: () => Promise<void>;
        });
    const count = Number(args.count) || 0;
    void (count > 0 ? badge?.setAppBadge?.(count) : badge?.clearAppBadge?.())?.catch(() => undefined);
    return null;
  },
  // A tab is never handed another window's tabs, nor one of its reminders.
  take_window_transfer: () => null,
  reminder_register_window: () => null,
  reminder_take_open: () => null,
  // One desktop window checks the agent CLIs for updates; a tab never claims it.
  harness_update_check_claim: () => false,
  // The desktop window's own layout and quit-time state: a tab keeps neither.
  workspace_get_snapshot: () => null,
  workspace_set_snapshot: () => null,
  session_list_in_flight: () => [],
  session_set_in_flight: () => null,
  // Setting up the memory engine is the desktop window's own pass; a tab has
  // none, which `engineHost.ts` reads as "nothing to wait for".
  memory_engine_status: () => null,
  // Editors and the GitHub CLI are on the desktop's screen, not the phone's:
  // nothing to open from here, and no star prompt ("unavailable" hides it).
  list_external_editors: () => [],
  github_watchman_star_status: () => "unavailable",
  // The tab is the desktop's own page, so it is always the desktop's version:
  // it has no update of its own (`null` is "up to date" to `updater.ts`).
  "plugin:updater|check": () => null,
  // How the desktop pops up a due reminder is the desktop's setting; a tab's
  // own preferences don't change it.
  reminder_configure: () => null,
  // Letting phones in is the owner's, at the computer (devices.* are owner
  // only, `runtime/rpc.rs`): the page says so instead of a missing command.
  phone_access_status: managedOnTheDesktop,
  phone_access_set: managedOnTheDesktop,
  phone_devices_list: managedOnTheDesktop,
  phone_devices_add: managedOnTheDesktop,
  phone_devices_revoke: managedOnTheDesktop,
};

/**
 * Turned down without being reported, where the caller already carries on
 * without: `uiScale.ts` falls back to CSS zoom.
 */
const DECLINED = new Set(["plugin:webview|set_webview_zoom"]);

/** Which runtime topic carries a Tauri event, as `events.rs` groups them. */
export const EVENT_TOPICS: Record<string, string> = {
  "pty-data": "terminal",
  "pty-exit": "terminal",
  "watchman:reminders-changed": "reminders",
  // The desktop window saved or changed a session (`session_store.rs`
  // CHANGED): the phone reads its list and open sessions again
  // (`app/mobile/desktopSessions.ts`).
  "watchman:sessions-changed": "sessions",
  // Which sessions have a turn running on the desktop (`sessions_live.rs`),
  // shown live on the phone (`app/mobile/liveSessions.ts`).
  "watchman:sessions-live": "sessions",
  // A running turn's newest blocks, live (`app/mobile/sessionStream.ts`).
  "watchman:session-stream": "sessions",
  // A Chat conversation as it changes, its reply live, from whichever device
  // runs it (`features/chat/model/chatStream.ts`).
  "watchman:chat-stream": "chats",
  // Synced desktop <-> mobile preferences (`runtime/mobile_settings.rs`).
  "watchman:prefs-changed": "prefs",
  // The memory engine's owner console stream and notification bus
  // (`engine.ts` PipedStream).
  "engine-owner-stream": "owner",
  "engine-notifications": "notifications",
  // The agent a phone's turn runs on the desktop (`runtime/agents.rs`).
  "harness-stdout": "agents",
  "harness-stderr": "agents",
  "harness-exit": "agents",
  "harness-sse": "agents",
  "harness-sse-end": "agents",
};

/**
 * The window runs its helper agents (titles, model probes, sign-in) under
 * fixed ids such as `watchman-claude-text` (`integrations/harness/providers`).
 * On the desktop a second agent under an id that is running replaces it, so a
 * tab gives each fixed id a suffix of its own on the way there and takes it
 * off what comes back: the phone's helper and the window's never stop each
 * other, and neither sees the other's output. Real sessions have unique ids
 * and keep them.
 */
const FIXED_ID = "watchman-";
/** The commands that name the session an agent runs under. */
const SESSION_COMMANDS = new Set([
  "harness_spawn",
  "harness_write",
  "harness_kill",
  "harness_sse_open",
  "harness_sse_close",
]);
const AGENT_EVENTS = new Set(
  Object.entries(EVENT_TOPICS)
    .filter(([, topic]) => topic === "agents")
    .map(([event]) => event),
);

type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  missingIsNull: boolean;
};

export type BridgeOptions = {
  connect: () => SocketLike;
  /** The device token; the socket opens once it is known. */
  token: string | Promise<string>;
  /** A command the web client can't carry was called. */
  onUnsupported?: (command: string) => void;
  /** The token was refused: forget it and ask again. */
  onUnauthorized?: () => void;
  /** The connection closed; its subscriptions are gone. */
  onClosed?: (reason: string) => void;
};

const OPEN = 1;

function handleBridgeIncomingMessage(
  rawData: unknown,
  listeners: Map<string, Set<number>>,
  callbacks: Map<number, (data: unknown) => void>,
  pending: Map<string, Pending>,
  fromDesktop: (sessionId: string) => string | null,
  onUnauthorized?: () => void,
) {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(String(rawData));
  } catch {
    return;
  }
  if (typeof message.subscription === "string" && "event" in message) {
    const name = String(message.event);
    let payload = message.payload;
    if (AGENT_EVENTS.has(name)) {
      const raw = (payload as { sessionId?: unknown } | null)?.sessionId;
      const sessionId = typeof raw === "string" ? fromDesktop(raw) : null;
      if (sessionId === null) return;
      payload = { ...(payload as object), sessionId };
    }
    for (const id of listeners.get(name) ?? []) {
      callbacks.get(id)?.({ event: name, id, payload });
    }
    return;
  }
  const call = pending.get(String(message.id));
  if (!call) return;
  pending.delete(String(message.id));
  if (message.ok) {
    call.resolve(message.result ?? null);
    return;
  }
  const error = (message.error ?? {}) as { code?: string; message?: string };
  if (error.code === "not_found" && call.missingIsNull) {
    call.resolve(null);
    return;
  }
  if (error.code === "unauthorized") onUnauthorized?.();
  call.reject(error.message ?? error.code ?? "request failed");
}

function invokeBuiltInBridgeCommand(
  command: string,
  args: Args,
  listen: (args: Args) => Promise<number>,
  listeners: Map<string, Set<number>>,
  callbacks: Map<number, (data: unknown) => void>,
  startedAgents: Set<string>,
  call: (method: string, params: unknown, missingIsNull?: boolean) => Promise<unknown>,
): { handled: true; result: Promise<unknown> } | { handled: false } {
  switch (command) {
    case "plugin:event|listen":
      return { handled: true, result: listen(args) };
    case "plugin:event|unlisten":
      listeners.get(String(args.event))?.delete(Number(args.eventId));
      return { handled: true, result: Promise.resolve(null) };
    case "plugin:event|emit":
    case "plugin:event|emit_to": {
      const name = String(args.event);
      for (const id of listeners.get(name) ?? []) {
        callbacks.get(id)?.({ event: name, id, payload: args.payload });
      }
      return { handled: true, result: Promise.resolve(null) };
    }
    case "harness_kill_all": {
      const sessions = [...startedAgents];
      startedAgents.clear();
      return {
        handled: true,
        result: Promise.allSettled(sessions.map((sessionId) => call("agents.kill", { sessionId }))).then(() => null),
      };
    }
    default:
      return { handled: false };
  }
}

async function invokeRoutedBridgeCommand(
  command: string,
  args: Args,
  options: BridgeOptions,
  startedAgents: Set<string>,
  call: (method: string, params: unknown, missingIsNull?: boolean) => Promise<unknown>,
): Promise<unknown> {
  const local = LOCAL[command];
  if (local) return local(args);
  if (DECLINED.has(command)) throw unsupported(`"${command}"`).message;
  const route = ROUTES[command];
  if (!route) {
    options.onUnsupported?.(command);
    throw unsupported(`"${command}"`).message;
  }
  let params: unknown;
  try {
    params = route.params ? route.params(args) : {};
  } catch (error) {
    options.onUnsupported?.(command);
    throw error instanceof Error ? error.message : error;
  }
  const method = typeof route.method === "function" ? route.method(args) : route.method;
  if (command === "harness_kill") startedAgents.delete(String(args.sessionId));
  const answer = await call(method, params, route.missingIsNull).catch((error: unknown) => {
    if (route.fallback && error === `no method ${method}`) {
      const older = route.fallbackParams ? route.fallbackParams(args) : params;
      return call(route.fallback, older, route.missingIsNull);
    }
    throw error;
  });
  if (command === "harness_spawn") startedAgents.add(String(args.sessionId));
  return route.result ? route.result(answer) : answer;
}

function createBridgeInternals(
  invoke: (command: string, given?: Args) => Promise<unknown>,
  callbacks: Map<number, (data: unknown) => void>,
  listeners: Map<string, Set<number>>,
) {
  let nextCallback = 1;
  const internals = {
    invoke,
    transformCallback(callback?: (data: unknown) => void, once = false) {
      const id = nextCallback++;
      callbacks.set(id, (data) => {
        if (once) callbacks.delete(id);
        callback?.(data);
      });
      return id;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    runCallback(id: number, data: unknown) {
      callbacks.get(id)?.(data);
    },
    convertFileSrc(path: string) {
      return path;
    },
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
  };
  const eventInternals = {
    unregisterListener(event: string, id: number) {
      listeners.get(event)?.delete(id);
      callbacks.delete(id);
    },
  };
  return { internals, eventInternals };
}

function createTabSessionAdapters() {
  const tabSuffix = `-tab${Math.random().toString(36).slice(2, 10)}`;
  return {
    toDesktop: (sessionId: unknown) => {
      const id = String(sessionId);
      return id.startsWith(FIXED_ID) ? `${id}${tabSuffix}` : id;
    },
    fromDesktop: (sessionId: string): string | null => {
      if (!sessionId.startsWith(FIXED_ID)) return sessionId;
      return sessionId.endsWith(tabSuffix) ? sessionId.slice(0, -tabSuffix.length) : null;
    },
  };
}

export function createBridge(options: BridgeOptions) {
  let socket: SocketLike | null = null;
  let token = "";
  const queued: { id: string; method: string; params: unknown }[] = [];
  const pending = new Map<string, Pending>();
  const callbacks = new Map<number, (data: unknown) => void>();
  const listeners = new Map<string, Set<number>>();
  const subscribedTopics = new Set<string>();
  let nextRequest = 0;
  let closed: string | null = null;
  const startedAgents = new Set<string>();
  const { toDesktop, fromDesktop } = createTabSessionAdapters();

  const wire = (request: { id: string; method: string; params: unknown }) =>
    JSON.stringify({ ...request, token });

  const send = (request: { id: string; method: string; params: unknown }) => {
    if (socket?.readyState === OPEN) socket.send(wire(request));
    else queued.push(request);
  };

  const onClose = (event: { code: number; reason: string }) => {
    closed = event.reason || `connection closed (${event.code})`;
    for (const call of pending.values()) call.reject(closed);
    pending.clear();
    options.onClosed?.(closed);
  };

  const onMessage = (event: { data: unknown }) =>
    handleBridgeIncomingMessage(event.data, listeners, callbacks, pending, fromDesktop, options.onUnauthorized);

  void Promise.resolve(options.token).then(
    (known) => {
      token = known;
      const opened = options.connect();
      socket = opened;
      opened.onopen = () => {
        for (const request of queued.splice(0)) opened.send(wire(request));
      };
      opened.onmessage = onMessage;
      opened.onclose = onClose;
      opened.onerror = () => {};
    },
    () => onClose({ code: 0, reason: "no device token" }),
  );

  const call = (method: string, params: unknown, missingIsNull = false) =>
    new Promise<unknown>((resolve, reject) => {
      if (closed) return reject(closed);
      const id = `w${++nextRequest}`;
      pending.set(id, { resolve, reject, missingIsNull });
      send({ id, method, params: params ?? {} });
    });

  const subscribe = async (topic: string) => {
    if (subscribedTopics.has(topic)) return;
    subscribedTopics.add(topic);
    try {
      await call("events.subscribe", { topics: [topic] });
    } catch (error) {
      subscribedTopics.delete(topic);
      throw error;
    }
  };

  const listen = async (args: Args) => {
    const event = String(args.event);
    const handler = Number(args.handler);
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event)!.add(handler);
    const topic = EVENT_TOPICS[event];
    if (topic) await subscribe(topic);
    return handler;
  };

  const invoke = (command: string, given: Args = {}): Promise<unknown> => {
    const args = SESSION_COMMANDS.has(command)
      ? { ...given, sessionId: toDesktop(given.sessionId) }
      : given;
    const builtIn = invokeBuiltInBridgeCommand(
      command, args, listen, listeners, callbacks, startedAgents, call,
    );
    if (builtIn.handled) return builtIn.result;
    return invokeRoutedBridgeCommand(command, args, options, startedAgents, call);
  };

  const { internals, eventInternals } = createBridgeInternals(invoke, callbacks, listeners);
  return { internals, eventInternals, call, close: () => socket?.close() };
}
