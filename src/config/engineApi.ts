// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Every route Watchman calls on the local Incord memory engine, in one place.
 *
 * Nothing outside this file spells an engine path or address: a call site
 * takes its route from `ENGINE_API` and its origin from `ENGINE_ORIGIN`, so a
 * route the engine moves is changed here once. Routes that take an id or a
 * query are functions, which also do the encoding.
 */

import { hosts } from "../../src-tauri/memory-engine.json";

const enc = encodeURIComponent;

/** The engine's address. Set `VITE_ENGINE_ORIGIN` to point Watchman at another one. */
export const ENGINE_ORIGIN: string = import.meta.env.VITE_ENGINE_ORIGIN || "http://127.0.0.1:9180";

/**
 * What a data source belongs to: a company (or one of its departments) or an
 * agent — each kept apart by its id. Connectors themselves are kept by
 * Watchman, not the engine (src-tauri/src/connectors.rs).
 */
export type ConnectorOwnerKind = "company" | "agent";

export const ENGINE_API = {
  /*
   * Companies, departments and agents: each a project of its own, with an id
   * the engine mints and its own store (engine `api/projects_api.rs`).
   *   GET  → { spaces: [{ id, name, kind, parent_id?, created_at_ms, retired_at_ms? }] }  (live ones)
   *   POST ← { name, kind: "company" | "department" | "agent", parent?: id } → 201 { space: { id, … } }
   *        A department's parent is its company; an agent's is a company, a department or none.
   *        Names are unique among live siblings.
   */
  registry: {
    spaces: "/v1/memory/registry/spaces",
    /*
     * Code projects (engine `api/projects_api.rs`, `layout/resolve.rs` register):
     *   POST ← { folder (absolute), name?, attach_to?, new_project? } → one of
     *        { outcome: "created", project: { id, name, … }, root, checkout_id, note? }
     *        { outcome: "attached", project_id, root, checkout_id }   (a checkout of a project its git marker names)
     *        { outcome: "same_root_commit", candidates: [id], root }  (not registered: the owner chooses)
     *        400 when the folder is missing, relative, the engine's own, or already a root.
     */
    projects: "/v1/memory/registry/projects",
    /** POST ← { id?, path?, cwd? }: retires project, releases DB locks, saves compressed backup, removes data folder. */
    removeProject: "/v1/memory/registry/projects/remove",
    /** → { binding: { project_id, project_name, checkout_root, … } }, or 404 not_in_project. */
    resolve: (cwd: string) => `/v1/memory/registry/resolve?cwd=${enc(cwd)}`,
  },

  /*
   * Research from live sources, served by the engine for every caller (engine `agents/research/tool.rs`; the
   * memory MCP tool `research` answers the same):
   *   POST ← { source, query, limit, days } → { source, query, rows: [{ title, url, summary, date, stars?,
   *        downloads?, version?, licence?, source?, engagement?, where?, text? }], note }, or 400 with the reason.
   *        `watchman app research` (`features/chat/model/research/agentResearch.ts`) and Chat research's sources
   *        (`research/sources/engine.ts`) ask it.
   */
  research: "/v1/memory/research",
  /*
   * Category-based one-call live context (in-process Inveda, pure HTTP, 0 MCP):
   *   POST ← { category?, query, symbol?, window?: "4h"|"12h"|"24h"|"7d"|"30d", news_category?, limit?, budget_ms? }
   *        → { ok, category, window, news_category?, sections, rows, sources_used, warnings, elapsed_ms, cached }
   */
  researchContext: "/v1/memory/research/context",
  /** GET → { default_window, windows, context_categories, news_categories }. */
  researchCategories: "/v1/memory/research/categories",
  /*
   * Research's keys and access (engine `agents/research/keys.rs`), owner only: GET → { <name>: saved? }; POST
   * { <name>: value | null } saves or removes. Only Watchman's Rust sends values (`src-tauri/src/research_engine.rs`):
   * a key never passes through this side.
   */
  researchKeys: "/v1/memory/research/keys",
  /*
   * Research's choices (not secret), owner only: GET → { web_search, allow_paid: [id], usage: { <id>: { day_count,
   * month_count, total } } }; POST { web_search?, allow_paid? } saves them (Settings › Research › Web search).
   */
  researchSettings: "/v1/memory/research/settings",

  /*
   * The engine's own embedder, OpenAI-shaped (engine `api/think_chat.rs` openai_embeddings):
   *   POST ← { input: [text] } → { data: [{ embedding: [number], index }] }, 503 with no embedder loaded.
   * Picks an explanation's dot-art scenes by meaning (`features/explain/model/sceneMatch.ts`).
   */
  embeddings: "/v1/memory/embeddings",

  /* Memory: recall, saving turns, and re-filing a conversation. */
  memory: {
    search: "/v1/memory/search",
    messagesBatch: "/v1/memory/messages/batch",
    /**
     * ← { cwd | project, prompt } → { topic, request, related[{id,label}] } or { skipped } — the request reader: the
     * prompt read for its topic, spelling fixed, by the title job's model (engine `api/prompt_read_api.rs`).
     */
    promptRead: "/v1/memory/prompt/read",
    /** ← { conv_id, cwd } → { marked } — a turn's start: the project's state, for what changes in it (engine `api/run_api.rs`). */
    runBegin: "/v1/memory/run/begin",
    /** ← { conv_id, events } → { turns, shadow } — a turn's end: what was said and run, filtered by the one rule (`sessionRunLog.ts`). */
    runClose: "/v1/memory/run/close",
    /**
     * ← { item_ids?, sessions?, to_project } → { to_project, moved: [{ from, items, sessions }], not_found, failed }
     * — moves memory items by id and captured sessions (whole conversations) by session id into
     * `to_project` (an id, a name or a folder inside it), from the caller's other projects
     * (engine `api/refile_api.rs` refile_memory). It replaced `/v1/memory/restamp` (the owner,
     * 2026-10-24: "where the memory engine has an API, Watchman uses it").
     */
    refile: "/v1/memory/projects/refile",
    /**
     * ← { kind: issue|finding|decision|convention|fact|preference|todo, record: {…the kind's fields},
     *     agent_id?, session_id?, task_id? (≤128 chars each: who wrote it), cwd? | project? (id or name) }
     * → { stored, project, … } — one memory item, attributed to the agent or sub-agent that wrote it
     * (engine `project_stores/tools.rs` `lesson_write`).
     */
    lessonWrite: "/v1/memory/lesson_write",
    /** → { handoff: { at, text } | null } — the project's last saved session, as Incord recorded it. */
    handoff: (cwd: string) => `/v1/memory/handoff?cwd=${enc(cwd)}`,
    /**
     * ← { cwd | project, text, session_id? } → { ok, project, kept } — stores the project's newest
     * handoff (engine `api/handoff_api.rs` post_handoff); `kept` is false when a newer one is held.
     */
    handoffSave: "/v1/memory/handoff",
    /** A text's topics in the project `cwd` belongs to. */
    topicsFor: (cwd: string, text: string) =>
      `/v1/memory/topics_for?cwd=${enc(cwd)}&text=${enc(text)}`,
    /** Everything linked to one topic, across memory, beliefs, sessions, watchman and code. */
    topic: (id: string, cwd: string, limit: number) =>
      `/v1/memory/topics/${enc(id)}?cwd=${enc(cwd)}&limit=${limit}`,
    /** The same, in a project named by its id (an agent's, company's or department's space). */
    topicInProject: (id: string, project: string, limit: number) =>
      `/v1/memory/topics/${enc(id)}?project=${enc(project)}&limit=${limit}`,
    /** → { project, facts: [{ kind, line, … }] } — how to build, run, test and deploy the project. */
    projectFacts: (cwd: string) => `/v1/memory/project/facts?cwd=${enc(cwd)}`,
    /**
     * POST { cwd, ask: "turn_end" | "status" | "stop" | "resume", session?, last_words? } → for turn_end
     * { action: "continue" | "allow" | "ask", reason, milestone }; for the others the roadmap's view
     * { registered, setup_done, milestones: [{ id, title, status, body }], next, finished, stopped }
     * (engine `roadmap-flow`; Watchman's side: `features/projects/model/roadmapFlow.ts`).
     */
    projectRoadmap: "/v1/memory/project/roadmap",
    /**
     * → { session: { agent_session, project, title, entries: [{ category, line, … }] } | null }:
     * one agent session's record (engine `api/session_api.rs` get_session), by
     * the agent's own session id. Categories: Pending, State, Decision,
     * Finding, Done, Touched.
     */
    session: (sessionId: string) => `/v1/memory/session?session_id=${enc(sessionId)}`,
    /**
     * THE ENGINE ROUTE FOR THE X (not built yet; Watchman is written against this contract):
     * POST ← { sessions: [{ id (Watchman's), engine_ids, transcript_ids }] } (no user_id)
     * → { sessions: [{ id, saved, reason (plain words), messages, tool_records,
     *     claude_file: "present" | "cleaned" | "missing" }] }. Read by `savedState.ts`.
     */
    sessionSavedState: "/v1/memory/session/saved-state",
    /**
     * → { packet, session_id, project, tokens, record, handoff, warnings }: ONE
     * session's memory, rendered as the engine's session-start packet renders
     * it — its record (open items first), its handoff and their topics, capped
     * and cut to `budget_tokens` (engine `api/session_api.rs`
     * get_session_packet). By `sessionId`, that session's record and only the
     * handoff it wrote; without one, the folder's newest, as the session-start
     * hook reads it. Read by `sessionPacket.ts` readSessionPacket.
     */
    sessionPacket: (by: { sessionId?: string; cwd: string }, budgetTokens: number) =>
      `/v1/memory/session/packet?${by.sessionId ? `session_id=${enc(by.sessionId)}&` : ""}cwd=${enc(by.cwd)}&budget_tokens=${budgetTokens}`,
    /**
     * → { project, sessions: [{ agent_session, workspace, project, title, touched (s), children, entries }] }:
     * the project's session records, newest first, of every agent the engine captured, including
     * those Watchman did not open (engine `api/session_api.rs` list_sessions). `project` (id or name)
     * wins over `cwd`; `limit` defaults to 5 and is capped at 50 by the engine.
     */
    sessions: (by: { project: string } | { cwd: string }, limit: number) =>
      `/v1/memory/sessions?${"project" in by ? `project=${enc(by.project)}` : `cwd=${enc(by.cwd)}`}&limit=${limit}`,
    /*
     * A project's topics, for the Memory › Topics page (engine `topics_api.rs`):
     *   GET   topics     ?project&kind=subject|session|all&for&limit&dormant=0
     *                     → { project, topics: [{ id, label, summary, items, session, dormant, … }] }, in the engine's order
     *   PATCH topic      ← { project, label } → { topic } — the owner's name; the engine never renames it after
     *   GET   merges     → { merges: [{ seq, from, into, from_label, into_label, score, reason, at_ms,
     *                        decided_by, moved, undone_at_ms? }], count }, newest first — the engine merges
     *                        topics automatically (engine `topic_tidy.rs` auto_merge)
     *   POST  undo       ← { project, from } → { restored, topic, merged_into }; the pair is never merged
     *                        automatically again; 404 nothing to undo, 409 the topic it went into was
     *                        merged away since (undo that one first)
     * One topic's linked items: `topicInProject` above.
     */
    topics: (query: string) => `/v1/memory/topics?${query}`,
    topicRename: (id: string) => `/v1/memory/topics/${enc(id)}`,
    topicMerges: (project: string) => `/v1/memory/topics/merges?project=${enc(project)}`,
    topicUndoMerge: "/v1/memory/topics/merges/undo",
    /*
     * How Claude Code runs the engine: its settings hooks or the Incord mod (engine `claude_mod_api.rs`):
     *   GET  → { delivery: "hooks"|"mod", files: { dir, version, current }, profiles: [{ profile, dir, installed, version, current }] }
     *   POST ← { delivery } → the same, plus { ok, steps: [{ id, label, status: ok|skipped|failed, detail }] }
     */
    claudeMod: "/v1/memory/claude-mod",
    /*
     * Whether each agent runs Incord (engine providers routes), in the engine's order:
     *   GET  providers         → { providers: [{ id, label, installed, on, wired: [path], delivery? (claude only) }] }
     *   POST providers/{id}/hooks ← { on } → { provider, ok, steps: [{ id, label, status, detail }] }; 404 unknown id
     * Off backs up and removes only Incord's entries; off for Claude Code also removes the mod,
     * and `claudeMod` answers 409 until it is on again.
     */
    providers: "/v1/memory/providers",
    providerHooks: (id: string) => `/v1/memory/providers/${enc(id)}/hooks`,
    /** ← { dir } → { ok, added, steps }: record an account's config folder and install Incord into it (engine `agent_profiles`). */
    providerProfiles: (id: string) => `/v1/memory/providers/${enc(id)}/profiles`,
    /*
     * Skills: the ONE store, as rules have theirs (engine `skills_api.rs`, `skills/catalog.rs`):
     *   GET    skills?cwd   → { managed: [{ slug, name, description, body, enabled, surfaces }],
     *                          catalog: [{ name, description, path, scope: project|user|builtin, source, enabled, body? }] }
     *                          (catalog: what an agent loads for cwd, hidden ones last with enabled false)
     *   POST   skillAdd     ← { name, description, body } → { ok, slug } — adds or replaces one managed
     *                          skill and writes it to every agent
     *   POST   skillEnable  ← { path, enabled } → { ok, changed } — hides or shows one catalog skill;
     *                          nothing on disk moves
     *   DELETE skills      ← { slug } — removes a managed skill
     *   POST   skillCategory ← { name, category | null } → { ok, changed } — files a skill under a kind of work
     *   POST   skillProject  ← { cwd, categories } → { ok, categories, name_only, settings } — the kinds of work a
     *                          project does; its Claude Code sessions list every other skill by name only
     * The GET also answers { categories: [...], project_categories: [...] }, and each catalog entry its
     * { category, category_from: owner | skill | guess }.
     */
    skills: (cwd: string) => (cwd ? `/v1/memory/skills?cwd=${enc(cwd)}` : "/v1/memory/skills"),
    skillAdd: "/v1/memory/skills/add",
    skillEnable: "/v1/memory/skills/enable",
    skillCategory: "/v1/memory/skills/category",
    skillProject: "/v1/memory/skills/project",
    /*
     * Multi-agent task blackboard (`.incord/tasks/<task_id>/`, engine tasks API):
     *   GET  tasks(cwd)          → { tasks, count, root, next_step }
     *   POST tasks()             ← { cwd, task_id?, title, goal, acceptance?, max_iterations?, max_cost_usd?, nodes?, active_agent?, active_account? }
     *   POST taskRepoMap         ← { cwd } → { path, content, lines, next_step }
     *   GET  task(id, cwd)       → { state, plan, scratchpad_tail, handoffs, latest_handoff, reviews, latest_review, recent_trace, gates, repo_map_exists, next_step }
     *   POST taskScratchpad(id)  ← { cwd, agent, account?, kind, body, refs?, mark_implementer? }
     *   POST taskHandoff(id)     ← { cwd, from_agent, from_account?, to_agent, to_account?, status?, facts?, evidence?, files_touched?, uncertainties?, requested_next_action }
     *   POST taskReview(id)      ← { cwd, reviewer_agent, reviewer_account?, verdict, score, blocking_issues?, non_blocking_issues?, evidence_checked?, recommended_next_step?, allow_same_agent?, auto_complete? }
     *   POST taskGate(id)        ← { cwd, agent?, account?, diff_text?, observed_test_count?, checks_passed, summary? }
     *   POST taskTrace(id)       ← { cwd, run_id?, trace_id?, event, agent?, account?, model?, latency_ms?, tokens?, cost_usd?, detail? }
     *   POST taskState(id)       ← { cwd, stage?, status?, action?, cost_delta_usd?, active_agent?, active_account?, node_id?, node_status? }
     */
    tasks: (cwd?: string) => (cwd ? `/v1/memory/tasks?cwd=${enc(cwd)}` : "/v1/memory/tasks"),
    taskRepoMap: "/v1/memory/tasks/repo-map",
    task: (id: string, cwd?: string) =>
      cwd ? `/v1/memory/tasks/${enc(id)}?cwd=${enc(cwd)}` : `/v1/memory/tasks/${enc(id)}`,
    taskScratchpad: (id: string) => `/v1/memory/tasks/${enc(id)}/scratchpad`,
    taskHandoff: (id: string) => `/v1/memory/tasks/${enc(id)}/handoff`,
    taskReview: (id: string) => `/v1/memory/tasks/${enc(id)}/review`,
    taskGate: (id: string) => `/v1/memory/tasks/${enc(id)}/gate`,
    taskTests: (id: string) => `/v1/memory/tasks/${enc(id)}/tests`,
    taskTrace: (id: string) => `/v1/memory/tasks/${enc(id)}/trace`,
    taskState: (id: string) => `/v1/memory/tasks/${enc(id)}/state`,
  },

  /*
   * The local user's own chat with the AI, kept apart from every project
   * (engine `api/user_chat_api.rs`). Turns are written with `messages/batch`
   * and `user_chat: true`.
   *   GET    list           → { chat_id, conversations: [{ session_id, turns, last_idx, last_at_ms }] }, latest first
   *   GET    search         → { chat_id, hits: [{ conv_id, idx, kind, text, score, similarity, at_ms }] }
   *   GET    conversation   → { chat_id, conv_id, turns: [{ idx, role, text, at_ms, … }] }, after `after`
   *   DELETE conversation   → { chat_id, conv_id, forgotten }
   */
  userChat: {
    list: (limit: number) => `/v1/memory/user_chat?limit=${limit}`,
    search: (query: string, limit: number, live = false) =>
      `/v1/memory/user_chat/search?q=${enc(query)}&limit=${limit}${live ? "&live=1" : ""}`,
    conversation: (convId: string, limit?: number, after?: number) => {
      const query = [
        ...(limit === undefined ? [] : [`limit=${limit}`]),
        ...(after === undefined ? [] : [`after=${after}`]),
      ].join("&");
      return `/v1/memory/user_chat/conversations/${enc(convId)}${query ? `?${query}` : ""}`;
    },
  },

  /* Stored conversations, by their conversation id (without the graph's `conv-` prefix). */
  conversations: {
    list: "/v1/memory/conversations",
    /** Every turn up to `limit`, in one answer. */
    messages: (convId: string, limit: number) =>
      `/v1/memory/conversations/${enc(convId)}/messages?limit=${limit}`,
    /** One page of turns from `offset`, for the local user. */
    messagesPage: (convId: string, offset: number) =>
      `/v1/memory/conversations/${enc(convId)}/messages?user_id=&offset=${offset}`,
    remove: (convId: string) => `/v1/memory/conversations/${enc(convId)}`,
  },

  /* The memory graph. */
  graph: {
    export: "/v1/memory/graph/export",
  },

  /* Engine settings pages: GET reads, POST saves. */
  settings: {
    projects: "/v1/memory/settings/projects",
    jobs: "/v1/memory/settings/jobs",
    /** POST: run the title job now instead of at the end of its wait. */
    jobsRun: "/v1/memory/settings/jobs/run",
    /**
     * Each agent CLI's model and effort for the engine's jobs (engine `settings::AgentModels`): GET/POST
     * `{ auditor, proxy, titles: { <claude|codex|agy|copilot>: { model, effort } } }`. Set in Settings › Agents
     * (`settings/ui/AgentModelsSettings.tsx`); the job runs on the CLI the user works with and takes that CLI's.
     */
    agentModels: "/v1/memory/settings/agent-models",
    /**
     * GET → `{ agents: [{ name, label, installed, api?, models: [{ value, label }] }] }`: the agent CLIs and, run through
     * Incode, each API source with a key (`api:<heading>`: Z.ai, OpenRouter, the Anthropic API, Manthan), with its models
     * (engine `settings_api.rs` `get_agents`). Read by `settings/model/apiSources.ts` for the job models' tabs.
     */
    agents: "/v1/memory/agents",
    /** GET → `{cli}`; POST `{cli}`: the CLI every background job follows, the last the owner picked in a composer (engine `settings_api.rs`). */
    activeCli: "/v1/memory/settings/active-cli",
    /**
     * GET → `{ url, has_key, balance_usd, selectable, source }`: the Incord service the linked account reaches and its
     * prepaid balance in USD (`null` when it could not be read; the key itself is never returned). Engine `settings_api.rs`
     * `get_llm_settings`. Read by `providers/model/incordCredits.ts` for the footer.
     */
    llm: "/v1/memory/settings/llm",
    /**
     * GET → `{ sources: [{ title, left, limited, error? }] }`: what each API service's key has left, for the services
     * whose Incode entry names a balance (`balance_url`, `balance_field`); `limited` false when the key has no cap
     * (engine `providers/incode/credits.rs`). Read by `providers/model/incordCredits.ts` for the footer.
     */
    apiCredits: "/v1/memory/agents/incode/credits",
    /** POST `{ route, error }`: passive runtime auth/credit/429 error observed on an API session (zero model calls). */
    apiCreditsFailure: "/v1/memory/agents/incode/credits/failure",
    /**
     * POST `{agent, model, system?, messages: [{role, content}], max_tokens?}` → `{ text, model, usage: { input, output } }`:
     * one chat reply from an API service, asked directly by the engine with the key it holds, without Incode (engine
     * `providers/incode/chat.rs`). Called by `harness/providers/api/apiText.ts` for the Chat page.
     */
    apiChat: "/v1/memory/agents/incode/chat",
    /** Multi-key API pool (Gemini, OpenAI/ChatGPT, OpenRouter, Anthropic, Z.ai) with Free/Paid RPM & RPD tracking and serial fallback. */
    apiPool: "/v1/memory/agents/api-pool",
    apiPoolConfig: "/v1/memory/agents/api-pool/config",
    apiPoolKeys: "/v1/memory/agents/api-pool/keys",
    apiPoolKey: (id: string) => `/v1/memory/agents/api-pool/keys/${enc(id)}`,
    apiPoolKeyReset: (id: string) => `/v1/memory/agents/api-pool/keys/${enc(id)}/reset`,
    apiPoolChat: "/v1/memory/agents/api-pool/chat",
    apiPoolTranslate: "/v1/memory/agents/api-pool/translate",
    apiPoolGeminiLiveSession: "/v1/memory/agents/api-pool/gemini-live/session",
    audit: "/v1/memory/settings/audit",
    /** POST {folder}: run Insi on one project now (engine `guard/insi_runner.rs`). */
    insiRun: "/v1/memory/insi/run",
    /**
     * GET: Insi's report for one project (engine `insi_runner::report`): the LATEST run's checks (pass or fail),
     * issues, CI and research, Insi's tasks with their status, its pause and the last run's outcome.
     */
    insiReport: (cwd: string) => `/v1/memory/insi/report?cwd=${enc(cwd)}`,
    embed: "/v1/memory/settings/embed",
    /**
     * How many sub-agents one task may run at once (engine `agents/subagent_limit.rs`,
     * `subagents.max_running`): GET → `{settings: {max_running}, name, default, min, max, why}`;
     * POST `{max_running}` → the same, 400 `{error}` outside 1 to 3.
     */
    subagents: "/v1/memory/settings/subagents",
    /**
     * The owner's switch for the roadmap's continuation (engine `cli/roadmap.rs` `Continuation`), on by
     * default: GET `?cwd=` → `{on, off_projects, on_here?}`; POST `{on, cwd?}` → the same, for every
     * project without `cwd`. While it is off the engine's end-of-turn answer is "allow".
     */
    roadmap: "/v1/memory/settings/roadmap",
    /**
     * Activity-aware stall heartbeat defaults (`inmem timeout --idle`, engine `app/settings.rs`
     * `HeartbeatTimeoutSettings`): GET/POST `{ idle_timeout_secs, extend_secs, retries, fallback_model }`.
     */
    heartbeatTimeout: "/v1/memory/settings/heartbeat-timeout",
  },

  /*
   * Signing in to the plugin tool servers agents reach through the engine's
   * index (engine `api/plugin_auth_api.rs`), local owner only. No key's value
   * is ever answered, only whether it is set:
   *   GET  list     → { servers: [{ server, plugin, category, transport: "http"|"program",
   *                     keys: [{ name, set, from: "engine"|"environment"|null }],
   *                     oauth: { possible, signed_in, needed, expires_at_ms, waiting, error },
   *                     sign_in: "needs sign-in: …" | null }] }
   *   POST key      ← { server, name, value } (empty value removes it) → { ok, server }
   *   POST oauth    ← { server } → { url } to open in the browser
   *   POST signOut  ← { server } → { ok, server }
   */
  pluginAuth: {
    list: "/v1/memory/plugins/auth",
    key: "/v1/memory/plugins/auth/key",
    oauth: "/v1/memory/plugins/auth/oauth",
    signOut: "/v1/memory/plugins/auth/sign-out",
  },

  /*
   * Connecting GitHub with GitHub's device flow (engine `api/github_api.rs`, `guard/github_signin.rs`), local owner
   * only. The sign-in is kept in the engine on this machine and no route answers a token:
   *   GET  status     → { client_id_set, connected, login, install_url,
   *                     signin: { user_code, verification_uri, expires_in, interval } | null, error }
   *   POST start      → { user_code, verification_uri, expires_in, interval }  (400 + reason when no client id is set)
   *   POST poll       → { status: "pending", interval, slow_down } | { status: "connected", login }
   *                     | { status: "expired" } | { status: "denied" } | { status: "failed", reason }
   *   POST disconnect → { ok }
   */
  github: {
    status: "/v1/memory/github",
    start: "/v1/memory/github/device/start",
    poll: "/v1/memory/github/device/poll",
    token: "/v1/memory/github/token",
    disconnect: "/v1/memory/github/disconnect",
  },

  /* The guard's per-check enforcement, autopilot and approve-everything flags. */
  guard: {
    enforcement: "/v1/memory/enforcement",
    /** GET/POST/DELETE remembered project-scoped file/function edit approvals. */
    approvals: (cwd?: string) =>
      cwd ? `/v1/memory/enforcement/approvals?cwd=${enc(cwd)}` : "/v1/memory/enforcement/approvals",
    /** POST {cwd}: the secret scan of what is staged there → `{files: [..]}`; Watchman's first commit of a project asks it (engine `api/commit_scan_api.rs`). */
    commitScan: "/v1/memory/guard/commit-scan",
    /**
     * POST {items: [{path, from?}]} (absolute paths), header `x-incord-owner-key` (the owner app's key, `engine_owner_key`):
     * files Watchman brought into a project for the owner join the repository's starting point, so they never hold an
     * agent's commit → `{files}`; 403 without the key (engine `api/baseline_api.rs`). Asked by
     * `features/files/model/ownerImport.ts`.
     */
    baselineAdopt: "/v1/memory/guard/baseline/adopt",
  },

  /* The working rules delivered to every agent. */
  rules: {
    /** The rules with their ids, for managing them. */
    list: "/v1/memory/rules/manage",
    /** POST adds, PATCH edits, DELETE removes. */
    edit: "/v1/memory/rules",
    /** Which rules would fire for a task or an action. */
    select: (topK: number, action: string, query: string) =>
      `/v1/memory/rules/for?top_k=${topK}&action=${enc(action)}&query=${enc(query)}`,
  },

  /* The code auditor's findings. */
  audit: {
    findings: (cwd: string) => `/v1/memory/audit/findings?cwd=${enc(cwd)}`,
    /** The owner withdraws a finding. There is no apply: the project's coding agent and Insi fix findings. */
    dismissFinding: (id: string) => `/v1/memory/audit/findings/${enc(id)}/dismiss`,
    /** ← { cwd } → { cleared } — deletes only the resolved and withdrawn findings under `cwd`. */
    clearSolved: "/v1/memory/audit/findings/clear_solved",
  },

  /* The owner console: feed, decision cards, the live stream, the proxy, and the owner's key. */
  owner: {
    feed: "/v1/owner/feed",
    post: "/v1/owner/post",
    /**
     * The proxy as the ONE research agent (engine `guard/proxy_research.rs`): POST `{project, question}` → `{ok, markdown,
     * report, filed}`. It reads real pages, compares the quality of its sources, keeps each with its address and the
     * sentence quoted from it, and files them in the project's memory. Watchman's Research pill, Chat Research and
     * agents' `runResearch` all reach it (`features/memory/model/proxyResearch.ts`).
     */
    research: "/v1/owner/research",
    pending: "/v1/owner/pending",
    enqueue: "/v1/owner/enqueue",
    decide: "/v1/owner/decide",
    /** Cards already decided, newest first: `{decided: [card]}` (`api/owner.rs` get_owner_history). */
    history: "/v1/owner/history",
    /**
     * Claims a late approval's single delivery before Watchman resumes its agent
     * (`api/owner.rs` post_owner_delivered): POST `{token, by}`.
     */
    delivered: "/v1/owner/delivered",
    /** Long-poll for a card's verdict. */
    wait: (token: string, timeoutSecs: number) =>
      `/v1/owner/wait?token=${enc(token)}&timeout_secs=${timeoutSecs}`,
    /** Server-sent events; an open stream counts as a watching console. */
    stream: "/v1/owner/stream",
    /**
     * Agents running in a terminal on this machine, live (engine `agent_live.rs`):
     * GET → `{sessions: [{session, cwd, last_ms, items: [{at_ms, session, cwd,
     * kind: "prompt"|"tool"|"reply", text}]}]}`, the most recently active first.
     * Each new item is the stream's `agent_live` event.
     */
    terminalAgents: "/v1/agents/live",
    proxy: "/v1/owner/proxy",
    /** Unified 0..=3 project authority (0 = Proxy Off / Ask me, 1..3 = Proxy levels). */
    proxyAuthority: "/v1/owner/proxy/authority",
    proxyAuthorityFor: (project: string) => `/v1/owner/proxy/authority?project=${enc(project)}`,
    /**
     * The team's chat ("crew" in the engine, owner_feed.rs get/post_owner_team):
     * GET → `{messages: [{id, at (s), by, node, text}]}`, oldest first, the last
     * 200; POST `{text}` (≤ 2000 chars) says it to every teammate over P2P. A
     * new message is the stream's `team` event.
     */
    team: "/v1/owner/team",
    /** Saving the proxy config, naming each brief (or "rules") deliberately removed. */
    proxySave: (removing: readonly string[]) =>
      removing.length
        ? `/v1/owner/proxy?${removing.map((p) => `removing=${enc(p)}`).join("&")}`
        : "/v1/owner/proxy",
    key: "/v1/owner/key",
    channel: "/v1/owner/channel",
    /** The console's settings, with the engine's Web Push key (`vapid_public`). */
    meta: "/v1/owner/meta",
    /** Records a device's push subscription (`PushSubscription.toJSON()`), so decisions buzz it. */
    subscribe: "/v1/owner/subscribe",
    /**
     * Server-sent events of the engine's notification bus (`notify.rs`), event
     * `notification`: guard_pending, proxy_reply, job_failure, model_failover,
     * crew_message, each `{id, ts, kind, severity, title, body, count, action, seen}`.
     */
    notifications: "/v1/memory/notifications/sse",
  },

  /*
   * The person's own profile, who the AI is talking to (engine
   * user_profile_api.rs): GET → `{profile, line}`, 404 `{error}` before one is
   * saved; POST saves it whole (`name` required) → 201 `{profile, line}`.
   */
  user: {
    profile: "/v1/memory/user/profile",
  },
  /*
   * Personal Assistant User DNA (`dna.redb`), behavioral AI DNA (`ai_dna.redb`),
   * Data Protection grants, audit log, passive observer, and proactive watchers (engine `api/dna_api.rs`).
   */
  dna: {
    snapshot: "/v1/memory/dna/snapshot",
    query: "/v1/memory/dna/query",
    entry: (table: string, id: string, ownerOverride = false) =>
      `/v1/memory/dna/entry/${enc(table)}/${enc(id)}${ownerOverride ? "?owner_override=true" : ""}`,
    grants: "/v1/memory/dna/grants",
    audit: (limit = 50) => `/v1/memory/dna/audit?limit=${limit}`,
    ai: (category?: string) => (category ? `/v1/memory/dna/ai?category=${enc(category)}` : "/v1/memory/dna/ai"),
    aiQuery: "/v1/memory/dna/ai/query",
    aiRefine: "/v1/memory/dna/ai/refine",
    aiSoul: "/v1/memory/dna/ai/soul",
    aiSoulReflect: "/v1/memory/dna/ai/soul/reflect",
    aiKbStatus: "/v1/memory/dna/ai/kb/status",
    aiKbQuery: "/v1/memory/dna/ai/kb/query",
    aiKbIngest: "/v1/memory/dna/ai/kb/ingest",
    aiKbJoke: (seed?: string) =>
      seed ? `/v1/memory/dna/ai/kb/joke?seed=${enc(seed)}` : "/v1/memory/dna/ai/kb/joke",
    observeRun: "/v1/memory/dna/observe/run",
    watchRun: "/v1/memory/dna/watch/run",
    watchAlerts: (limit = 10) => `/v1/memory/dna/watch/alerts?limit=${limit}`,
  },
  /*
   * Personal Assistant settings: modes, persona blend, global & per-channel kill switches,
   * quiet hours, daily nudge cap, and proactive watcher toggles (engine `api/dna_api.rs`).
   */
  assistant: {
    settings: "/v1/memory/assistant/settings",
  },
  /* Teams and their members: the Incord cloud, forwarded by the engine. */
  teams: {
    /** GET lists, POST creates. */
    list: "/v1/memory/teams",
    join: "/v1/memory/teams/join",
    team: (id: string) => `/v1/memory/teams/${enc(id)}`,
    members: (id: string) => `/v1/memory/teams/${enc(id)}/members`,
    member: (id: string, userId: string) => `/v1/memory/teams/${enc(id)}/members/${enc(userId)}`,
    memberRole: (id: string, userId: string) =>
      `/v1/memory/teams/${enc(id)}/members/${enc(userId)}/role`,
    mergePolicy: (id: string) => `/v1/memory/teams/${enc(id)}/merge-policy`,
    invites: (id: string) => `/v1/memory/teams/${enc(id)}/invites`,
    ownerInvites: (id: string) => `/v1/memory/teams/${enc(id)}/owner-invites`,
    syncPause: (id: string) => `/v1/memory/teams/${enc(id)}/sync-pause`,
  },

  /* Peer-to-peer team sync, answered by this machine's engine. */
  p2p: {
    bindings: "/v1/memory/p2p/bindings",
    bind: "/v1/memory/p2p/bind",
    unbind: "/v1/memory/p2p/unbind",
    teamKey: (teamId: string) => `/v1/memory/p2p/bindings/${enc(teamId)}/key`,
    rotateKey: (teamId: string) => `/v1/memory/p2p/bindings/${enc(teamId)}/rotate`,
    grants: (teamId: string) => `/v1/memory/p2p/bindings/${enc(teamId)}/grants`,
    /** "" lists the drives. */
    browse: (path: string) => `/v1/memory/p2p/browse?path=${enc(path)}`,
    peers: (teamId: string) => `/v1/memory/p2p/teams/${enc(teamId)}/peers`,
    candidates: (teamId: string) => `/v1/memory/p2p/teams/${enc(teamId)}/candidates`,
    versions: (teamId: string, convId: string) =>
      `/v1/memory/p2p/teams/${enc(teamId)}/versions?conv_id=${enc(convId)}`,
    merges: (teamId: string) => `/v1/memory/p2p/teams/${enc(teamId)}/merges`,
    proposeMerge: (teamId: string) => `/v1/memory/p2p/teams/${enc(teamId)}/merge/propose`,
    approveMerge: (teamId: string) => `/v1/memory/p2p/teams/${enc(teamId)}/merge/approve`,
  },

  /* Local Haru / Mini-LLM endpoints on the engine (engine `models/local_model.rs`). */
  llm: {
    status: "/v1/memory/llm/status",
    chatCompletions: "/v1/memory/llm/chat/completions",
    generate: "/v1/memory/llm/generate",
  },

  /* Speech to text; see features/voice/model/voiceEngine.ts. */
  voice: {
    status: "/v1/memory/stt/status",
    /** `prompt`: words the model should expect (engine 865f138e+; older engines ignore it). */
    /**
     * `cwd`, the open project's folder: the engine puts that project's own words before `prompt` on
     * Incord-STT-Small (engine `models/stt_words.rs`); the default model reads no prompt.
     * `keepWords`, the command words the caller listens for: a phrase that is wholly one of them is
     * written even below the default model's noise threshold, as is a last sentence that is one
     * (engine `stt.rs` `fast_text`; at most 160 of at most 40 characters, voiceEngine.ts
     * `engineKeepWords`; an older engine ignores it).
     */
    transcribe: (language: string, prompt = "", cwd = "", keepWords: readonly string[] = []) =>
      `/v1/memory/stt/transcribe?language=${enc(language)}${prompt ? `&prompt=${enc(prompt)}` : ""}${cwd ? `&cwd=${enc(cwd)}` : ""}${
        keepWords.length ? `&keep_words=${enc(keepWords.join(","))}` : ""
      }`,
    /* Text to speech (engine cddf386b+); see features/voice/model/engineSpeech.ts. */
    speak: "/v1/memory/tts/speak",
    /** The same words as raw 16-bit PCM pieces sent as they are made (`speech.ts` streamWithEngine). */
    speakStream: "/v1/memory/tts/speak/stream",
    voices: "/v1/memory/tts/voices",
    speechStatus: "/v1/memory/tts/status",
    /**
     * → { models: [{ id: "search"|"text"|"speech"|"voice"|"language", label,
     *     download: { state: ready|queued|downloading|installing|failed|low_disk|blocked|none,
     *       received_bytes, total_bytes, reason?, retry_in_secs? } }] }: every model the engine keeps
     * and where each one stands (engine `voice_models.rs`). The engine fetches them itself, in the
     * background, one at a time. 404 on an engine without it.
     */
    models: "/v1/memory/models/status",
    /**
     * Each model of `models` also carries (an older engine lacks them; "speech" and "speech-small"
     * are the Fast and Small speech models): `choice` ("fast"|"small"|"both" for the speech ids,
     * null otherwise; the embedder and reranker and the Mini LLM ship at q4 only), `installed` (the
     * version in place: the archive name, "custom" for the owner's own model; null when absent),
     * `offered` ([{ archive, archive_bytes, unpacked_bytes }]),
     * `restart_needed` (bool) and `switching` (null, or { download } for a replacement being fetched
     * while the model in place still reads ready). A speech model nobody chose is listed with
     * download state `none`.
     *
     * POST, no body: the engine reads its settings again (what Settings › Local models just saved) and
     * restarts its downloader; answers with the same body as `models`. 404 on an engine without it.
     */
    modelsReplan: "/v1/memory/models/replan",
  },

  /* The Watchman recorder: how past tool calls ran, per project (`task`). */
  watchman: {
    tasks: "/v1/memory/watchman/tasks",
    report: (task: string, limit: number) => `/v1/memory/watchman/report?task=${enc(task)}&limit=${limit}`,
    recent: (task: string, limit: number) => `/v1/memory/watchman/recent?task=${enc(task)}&limit=${limit}`,
    handoff: (task: string, limit: number) => `/v1/memory/watchman/handoff?task=${enc(task)}&limit=${limit}`,
  },

  /*
   * The Orchestrator, run by the engine (features/orchestration/engine). The
   * engine plans, schedules and decides; Watchman executes its intents (start
   * a worker, submit a turn, integrate, clean up) and reports facts back.
   * Every call names its project by `cwd` (a body field, or `?cwd=` on GET and
   * DELETE). `actions` takes the run's token; every other route the owner's.
   */
  orch: {
    /** POST ← { cwd, request } → { project, text, problems, sources }: what the planner reads. */
    planContext: "/v1/orch/plan/context",
    proposals: "/v1/orch/proposals",
    proposal: (id: string) => `/v1/orch/proposals/${enc(id)}`,
    response: (id: string) => `/v1/orch/proposals/${enc(id)}/response`,
    approve: (id: string) => `/v1/orch/proposals/${enc(id)}/approve`,
    runs: (cwd: string) => `/v1/orch/runs?cwd=${enc(cwd)}`,
    run: (id: string, cwd: string) => `/v1/orch/runs/${enc(id)}?cwd=${enc(cwd)}`,
    wait: (id: string, cwd: string, rev: number, timeoutS: number) =>
      `/v1/orch/runs/${enc(id)}/wait?cwd=${enc(cwd)}&rev=${rev}&timeout_s=${timeoutS}`,
    /** Wake a lead blocked in `control wait` so it can immediately answer an owner message without disturbing workers. */
    wake: (id: string) => `/v1/orch/runs/${enc(id)}/wake`,
    actions: (id: string) => `/v1/orch/runs/${enc(id)}/actions`,
    pause: (id: string) => `/v1/orch/runs/${enc(id)}/pause`,
    resume: (id: string) => `/v1/orch/runs/${enc(id)}/resume`,
    stop: (id: string) => `/v1/orch/runs/${enc(id)}/stop`,
    intents: (id: string, cwd: string, hostId: string, after: number, timeoutS: number) =>
      `/v1/orch/runs/${enc(id)}/intents?cwd=${enc(cwd)}&host_id=${enc(hostId)}&after=${after}&timeout_s=${timeoutS}`,
    done: (intentId: string) => `/v1/orch/intents/${enc(intentId)}/done`,
    facts: (id: string) => `/v1/orch/runs/${enc(id)}/facts`,
    /**
     * The live model table the planner prices tasks from (engine `orchestration/model_table_job.rs`): GET → the bars,
     * every row with its sources and dates, the latest changes, the last reading and whether the benchmark's key is
     * saved; POST ← one row's correction (owner only); `modelsRefresh` POST reads the benchmark now (owner only).
     */
    models: "/v1/orch/models",
    modelsRefresh: "/v1/orch/models/refresh",
  },

  /*
   * The phone link's own sign-in (loopback only; the engine refuses it with an
   * Origin header, so the shell posts it: `cloud_session.rs` cloud_link_engine).
   *   POST account ← { access_token, gateway_url } → { linked, account, email }
   *        links the phone link only: no memory sync, live, no restart.
   * Signing out (DELETE) is `link_local.rs` phone_link_sign_out.
   */
  link: {
    account: "/v1/link/account",
  },

  /*
   * Design Studio (`features/design/model/studioApi.ts`): live models, job
   * submission and status polling, persisted creation history, and prompt
   * auto-direction across fal.ai, Atlas Cloud and Runware.
   */
  studio: {
    models: "/v1/memory/studio/models",
    generate: "/v1/memory/studio/generate",
    job: (id: string) => `/v1/memory/studio/jobs/${enc(id)}`,
    history: "/v1/memory/studio/history",
    deleteHistory: (id: string) => `/v1/memory/studio/history/${enc(id)}`,
    plan: "/v1/memory/studio/plan",
    mcp: "/v1/memory/studio/mcp",
  },

  /* Local-Only Privacy Vault, "What AI Sees" inspector, and Approval-Gated Profile API (engine `api/privacy_api.rs`). */
  privacy: {
    settings: "/v1/memory/privacy/settings",
    aiView: "/v1/memory/privacy/ai-view",
    profile: "/v1/memory/privacy/profile",
    vault: "/v1/memory/privacy/vault",
    vaultItem: (id: string) => `/v1/memory/privacy/vault/${enc(id)}`,
    tokenize: "/v1/memory/privacy/tokenize",
    detokenize: "/v1/memory/privacy/detokenize",
    resolve: "/v1/memory/privacy/resolve",
    /** Non-custodial Web3 wallets (BNB/ETH/Polygon/Base) & AI-prepared payments pushed to mobile wallets. */
    crypto: "/v1/memory/privacy/crypto",
    cryptoConfig: "/v1/memory/privacy/crypto/config",
    cryptoWallets: "/v1/memory/privacy/crypto/wallets",
    cryptoWallet: (id: string) => `/v1/memory/privacy/crypto/wallets/${encodeURIComponent(id)}`,
    cryptoPrepare: "/v1/memory/privacy/crypto/prepare",
    cryptoRequests: "/v1/memory/privacy/crypto/requests",
    cryptoRequestStatus: (id: string) => `/v1/memory/privacy/crypto/requests/${encodeURIComponent(id)}/status`,
  },

  /* This machine's engine and its link to an Incord account. */
  account: {
    health: "/v1/memory/health",
    syncStatus: "/v1/memory/sync-status",
    unlink: "/v1/memory/unlink-account",
    /**
     * POST ← { access_token, gateway_url } → { linked, account, email, note } or
     * { error } (answered 200): the engine reads the account with the cloud
     * sign-in and starts syncing this machine's memory under it.
     */
    link: "/v1/memory/link-account",
    /** The MCP endpoint other apps add as a connector (joined to `ENGINE_ORIGIN`). */
    mcp: "/v1/memory/mcp",
  },

  /*
   * Open-standard Workload Authorization Grants (WAG) + Ed25519 JWKS + RFC 8693
   * / RFC 7523 token exchange (free, built directly into the local engine).
   */
  wag: {
    jwks: "/.well-known/jwks.json",
    openidConfiguration: "/.well-known/openid-configuration",
    oauthToken: "/oauth/token",
    status: "/v1/memory/wag/status",
    rotateKeys: "/v1/memory/wag/keys/rotate",
    issue: "/v1/memory/wag/issue",
    verify: "/v1/memory/wag/verify",
    revoke: "/v1/memory/wag/revoke",
    grants: "/v1/memory/wag/grants",
    audit: "/v1/memory/wag/audit",
    providers: "/v1/memory/wag/providers",
    provider: (id: string) => `/v1/memory/wag/providers/${enc(id)}`,
    exchange: "/v1/memory/wag/exchange",
  },
} as const;

/** The Incord cloud gateway: the account, its plan and its API keys. Set `VITE_CLOUD_ORIGIN` to use another. */
export const CLOUD_ORIGIN: string = (import.meta.env.VITE_CLOUD_ORIGIN || hosts.cloud).replace(/\/$/, "");

/**
 * The phone link's relay (`server/src/link/` in the gateway): pairing, and the
 * phone's sealed socket to its engines (`platform/link`). The gateway's own
 * origin unless `VITE_LINK_RELAY_ORIGIN` names another (a relay on its own host).
 */
export const LINK_RELAY_ORIGIN: string = (import.meta.env.VITE_LINK_RELAY_ORIGIN || CLOUD_ORIGIN).replace(/\/$/, "");

/** The Incord website, where the browser lands after signing in. Set `VITE_CLOUD_WEB_ORIGIN` to use another. */
export const CLOUD_WEB_ORIGIN: string = (import.meta.env.VITE_CLOUD_WEB_ORIGIN || hosts.site).replace(/\/$/, "");

/** Pages on the website (joined to its origin, `memoryServer.ts`). */
export const CLOUD_WEB = {
  /** Where the browser lands after a sign-in. */
  dashboard: "/dashboard/",
  /** Where a memory plan is chosen. */
  pricing: "/pricing/",
} as const;

/**
 * The account's subscription that cloud memory needs (`server/src/memory_route.rs`
 * refuses sync without it: 402 "cloud memory needs an active memory plan"). The
 * gateway counts a plan only with this status and a tier
 * (`server/src/billing/subscribe.rs` `ensure_current`).
 */
export const CLOUD_MEMORY_PLAN = { service: "memory", activeStatus: "active" } as const;

/*
 * Every route Watchman calls on the cloud gateway (joined to `CLOUD_ORIGIN`).
 * Signed-in calls carry the OAuth access token as `Authorization: Bearer`.
 */
export const CLOUD_API = {
  /* Signing in: OAuth 2.1 with PKCE, a public client registered on the fly. */
  oauth: {
    /** → { authorization_endpoint, registration_endpoint?, resource? } */
    metadata: "/.well-known/oauth-authorization-server",
    /** POST ← { redirect_uris, client_name } → { client_id }; used when the metadata names none. */
    register: "/oauth/register",
    /** POST (form) grant_type=authorization_code | refresh_token → { access_token, refresh_token?, expires_in? } */
    token: "/oauth/token",
    /** The resource the token is for, when the metadata names none. */
    resource: "/mcp",
  },

  /*
   * Report an issue (Watchman's footer form, `features/feedback`). Open, no
   * sign-in: POST ← { name, email, message } → { ok }. The gateway mails it to
   * the team through its own mail provider and acknowledges the sender; it is
   * rate limited per address and caps each field
   * (`server/src/http/handlers/contact.rs`).
   */
  contact: "/v1/contact",

  /* The signed-in account. */
  me: {
    /** → { user: { id, email, tier }, limits, subscriptions: [{ service, tier, status }], keys_by_service, usage_30d } */
    overview: "/v1/me/overview",
    /** POST → { id, raw_key, name, service: "embed", free: true, endpoint, model, limits } (idempotent, ungated). */
    manthanKey: "/v1/me/manthan-key",
  },

  /*
   * The account's cloud box (`server/src/cloud_box.rs`), signed-in sessions
   * only (an API key gets 403 session_required):
   *   GET  box   → { state: "none"|"creating"|"ready"|"failed", detail, updated_at (s) | null }
   *   POST box   → 202 { state: "creating" }; while one runs, starts nothing new.
   *              402 no memory plan, 502 box_error.
   *   POST pair  → { url, account, code, engine_id, engine_name, expires_at (s) },
   *              the desktop engine's pairing shape. 409 not_ready, 502/504.
   *   404 not_enabled on a server with cloud boxes off.
   *   GET    devices      → { devices: [{ device_id, name, created_at, last_seen, access: "full"|"read"|null }] }
   *                         (the box's paired phones; null is not let in yet)
   *   POST   allow(id)    ← { access: "full"|"read" } → { device_id, access }
   *   DELETE device(id)   → { device_id, forgotten: true } (also revoked at the relay)
   */
  cloudBox: {
    box: "/v1/me/cloud-box",
    pair: "/v1/me/cloud-box/pair",
    devices: "/v1/me/cloud-box/devices",
    allow: (id: string) => `/v1/me/cloud-box/devices/${enc(id)}/allow`,
    device: (id: string) => `/v1/me/cloud-box/devices/${enc(id)}`,
  },

  /*
   * The account's API keys:
   *   GET    list        → { data: [{ id, name, created_at (s), last_used_at, is_active }], tier,
   *                           key_count_active, key_count_max }
   *   POST   create      ← { name (≤ 80), service? } → { id, raw_key (shown once), name, created_at, service }
   *   DELETE revoke(id)  → { id, revoked }
   */
  keys: {
    list: "/v1/keys",
    create: "/v1/keys",
    revoke: (id: string) => `/v1/keys/${enc(id)}`,
  },
} as const;
