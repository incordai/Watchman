// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  runtimeProviderBinaryPath,
  type ConfigurableBinaryProvider,
} from "../../../features/providers/model/providerBinaryPaths";
import type { ProviderAccountProvider } from "../../../features/providers/model/providerAccounts";
import type { PromptPart } from "./types";

/**
 * What `harness_spawn`/`harness_exec` may launch: a provider's configured
 * binary, or the `agy` CLI (Antigravity's chat print mode, `harness.rs`
 * `resolve_agy_cli`), which has no path override of its own.
 */
type SpawnBinaryProvider = ConfigurableBinaryProvider | "agy";

const binaryPathFor = (provider: SpawnBinaryProvider) =>
  provider === "agy" ? undefined : runtimeProviderBinaryPath(provider);

/** What `codex mcp list --json` says Codex has switched on, and whether its `whiteboard` is this install's board. */
export type CodexChatServers = { servers: string[]; board: boolean };

/**
 * Codex's own MCP servers for a Chat page reply, read by Codex itself for this account and folder (`harness.rs`
 * chat_codex_servers), so the reply can switch off all but the chat's set (`codexChat.ts`).
 */
export function chatCodexServers(
  command: string,
  cwd: string,
  account: { provider: "codex"; id: string },
): Promise<CodexChatServers> {
  return invoke<CodexChatServers>("chat_codex_servers", { command, binaryPath: binaryPathFor("codex"), cwd, account });
}

type LinePayload = { sessionId: string; line: string };
type ExitPayload = { sessionId: string; code: number | null; pid?: number };
type SsePayload = { sessionId: string; data: string };
type SseEndPayload = { sessionId: string; error?: string | null };

type LineHandler = (line: string) => void;
type ExitHandler = (code: number | null) => void;
type SseHandler = (data: string) => void;
type SseEndHandler = (error?: string) => void;

const lineHandlers = new Map<string, LineHandler>();
const exitHandlers = new Map<string, ExitHandler>();
const lineBuffer = new Map<string, string[]>();
const stderrHandlers = new Map<string, LineHandler>();
const sseHandlers = new Map<string, SseHandler>();
const sseEndHandlers = new Map<string, SseEndHandler>();
const sseBuffer = new Map<string, string[]>();
// Output is broadcast to every window. Only ids this window spawned or opened
// may buffer while unwatched; anything else would be held until the bridge
// is torn down, since nothing here ever watches or unwatches it.
const ownedChildren = new Set<string>();
const ownedSse = new Set<string>();
const livePid = new Map<string, number>();
const pendingExit = new Map<
  string,
  Array<{ code: number | null; pid: number }>
>();

/** True when this exit belongs to the child we currently have spawned. */
export function isCurrentChildExit(
  expectedPid: number | undefined,
  exitedPid: number | undefined,
): boolean {
  if (expectedPid == null || expectedPid <= 0) return false;
  if (exitedPid == null || exitedPid <= 0) return false;
  return exitedPid === expectedPid;
}

const MAX_BUFFERED = 1000;
let bridge: Promise<UnlistenFn[]> | null = null;
let bridgeAttempt: symbol | null = null;
let users = 0;
let teardownTimer: ReturnType<typeof setTimeout> | undefined;

function pushBounded(
  map: Map<string, string[]>,
  sessionId: string,
  item: string,
) {
  const queued = map.get(sessionId) ?? [];
  queued.push(item);
  if (queued.length > MAX_BUFFERED) {
    queued.splice(0, queued.length - MAX_BUFFERED);
  }
  map.set(sessionId, queued);
}

function ensureBridge() {
  if (bridge) return;
  let failed = false;
  const installed: UnlistenFn[] = [];
  const register = (pending: Promise<UnlistenFn>) =>
    pending.then((unlisten) => {
      if (failed) {
        unlisten();
        return () => undefined;
      }
      installed.push(unlisten);
      return unlisten;
    });
  const attempt = Symbol("bridge-installation");
  bridgeAttempt = attempt;
  const installation = Promise.all([
    register(
      listen<LinePayload>("harness-stdout", (event) => {
        const { sessionId, line } = event.payload;
        const handler = lineHandlers.get(sessionId);
        if (handler) {
          handler(line);
          return;
        }
        if (ownedChildren.has(sessionId)) {
          pushBounded(lineBuffer, sessionId, line);
        }
      }),
    ),
    register(
      listen<LinePayload>("harness-stderr", (event) => {
        const { sessionId, line } = event.payload;
        const handler = stderrHandlers.get(sessionId);
        if (handler) {
          handler(line);
          return;
        }
        // A child that dies on startup explains itself on stderr and nowhere
        // else; without this the only trace left is the generic
        // "Harness process is not running" from the next write.
        console.debug(`[watchman] stderr ${sessionId}`, line);
      }),
    ),
    register(
      listen<ExitPayload>("harness-exit", (event) => {
        const { sessionId, code, pid } = event.payload;
        const handler = exitHandlers.get(sessionId);
        if (!handler || pid == null || pid <= 0) return;
        const currentPid = livePid.get(sessionId);
        if (isCurrentChildExit(currentPid, pid)) {
          livePid.delete(sessionId);
          handler(code);
          return;
        }
        if (currentPid != null) return;
        const exits = pendingExit.get(sessionId) ?? [];
        exits.push({ code, pid });
        if (exits.length > 8) exits.splice(0, exits.length - 8);
        pendingExit.set(sessionId, exits);
      }),
    ),
    register(
      listen<SsePayload>("harness-sse", (event) => {
        const { sessionId, data } = event.payload;
        const handler = sseHandlers.get(sessionId);
        if (handler) {
          handler(data);
          return;
        }
        if (ownedSse.has(sessionId)) pushBounded(sseBuffer, sessionId, data);
      }),
    ),
    register(
      listen<SseEndPayload>("harness-sse-end", (event) => {
        const { sessionId, error } = event.payload;
        sseEndHandlers.get(sessionId)?.(error ?? undefined);
      }),
    ),
  ]).catch((error: unknown) => {
    failed = true;
    installed.splice(0).forEach((unlisten) => unlisten());
    if (bridgeAttempt === attempt) {
      bridge = null;
      bridgeAttempt = null;
    }
    throw error;
  });
  void installation.catch(() => undefined);
  bridge = installation;
}

function teardownBridge() {
  const pending = bridge;
  bridge = null;
  bridgeAttempt = null;
  lineHandlers.clear();
  exitHandlers.clear();
  lineBuffer.clear();
  stderrHandlers.clear();
  sseHandlers.clear();
  sseEndHandlers.clear();
  sseBuffer.clear();
  ownedChildren.clear();
  ownedSse.clear();
  livePid.clear();
  pendingExit.clear();
  void pending?.then((fns) => fns.forEach((fn) => fn())).catch(() => undefined);
}

export function startHarnessBridge(): () => void {
  users += 1;
  if (teardownTimer) {
    clearTimeout(teardownTimer);
    teardownTimer = undefined;
  }
  ensureBridge();
  return () => {
    users -= 1;
    if (users > 0) return;
    users = 0;
    teardownTimer = setTimeout(() => {
      teardownTimer = undefined;
      if (users === 0) teardownBridge();
    }, 0);
  };
}

export async function acquireHarnessBridge(): Promise<() => void> {
  const release = startHarnessBridge();
  const installation = bridge;
  try {
    await installation;
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    users = 0;
    if (teardownTimer) {
      clearTimeout(teardownTimer);
      teardownTimer = undefined;
    }
    teardownBridge();
  });
}

export function watchChild(
  sessionId: string,
  onLine: LineHandler,
  onExit: ExitHandler,
  onStderr?: LineHandler,
) {
  const queued = lineBuffer.get(sessionId);
  lineBuffer.delete(sessionId);
  lineHandlers.set(sessionId, onLine);
  exitHandlers.set(sessionId, onExit);
  if (onStderr) stderrHandlers.set(sessionId, onStderr);
  if (queued) queued.forEach(onLine);
}

export function unwatchChild(sessionId: string) {
  lineHandlers.delete(sessionId);
  exitHandlers.delete(sessionId);
  lineBuffer.delete(sessionId);
  ownedChildren.delete(sessionId);
  stderrHandlers.delete(sessionId);
  pendingExit.delete(sessionId);
}

export function watchSse(
  sessionId: string,
  onData: SseHandler,
  onEnd?: SseEndHandler,
) {
  const queued = sseBuffer.get(sessionId);
  sseBuffer.delete(sessionId);
  sseHandlers.set(sessionId, onData);
  if (onEnd) sseEndHandlers.set(sessionId, onEnd);
  if (queued) queued.forEach(onData);
}

export function unwatchSse(sessionId: string) {
  sseHandlers.delete(sessionId);
  sseEndHandlers.delete(sessionId);
  sseBuffer.delete(sessionId);
  ownedSse.delete(sessionId);
}

/**
 * Whether a spawn failed because the session was stopped while it forked.
 *
 * The text comes from `SPAWN_CANCELLED` in `src-tauri/src/harness.rs`, which
 * refuses to register a child whose session was torn down mid-fork. It is a
 * stop doing its job, so a caller must not report it as a failure — kept here
 * because this module is the spawn boundary, and matching the string in two
 * places would let them drift apart.
 */
export function spawnWasCancelled(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes("Harness start was cancelled");
}

/**
 * Asks the desktop to log everything this agent says in a chat, and what Watchman sends it,
 * to the session event log (`src-tauri/src/session_events.rs`), read where its output is read
 * so no line depends on this window. Only a chat's agent asks; a helper spawn (title, model
 * probe) does not. `agent` names the classifier the log has for it; one it lacks is not logged.
 */
export type SpawnEventLog = {
  agent: string;
  /** The agent's own session id at the start, when known; lines that carry one replace it. */
  providerSessionId?: string;
  /**
   * The Watchman session the events belong to, when the id the child is started under is not it
   * (Antigravity starts a process under `<session>#<n>` so a replaced one never feeds the next).
   */
  sessionId?: string;
};

export async function spawnChild(
  sessionId: string,
  command: string,
  args: string[],
  cwd: string,
  account?: { provider: ProviderAccountProvider; id: string },
  binaryProvider?: SpawnBinaryProvider,
  /**
   * Subagents off for an agent with no switch of its own (agy; `subagentPrefs.ts`). `chatHome`: a Chat page agy
   * reply runs in its own home, whose MCP config holds the chat's set alone (`chatServers.ts`, harness.rs).
   * `sandboxed`: an orchestration worker's agy runs inside our sandbox's run pool; the program, folders and sign-in
   * are decided by the Rust side (harness.rs `agent_command`), which refuses rather than start it unconfined.
   */
  options?: { subagentsOff?: boolean; eventLog?: SpawnEventLog; chatHome?: boolean; sandboxed?: boolean },
): Promise<void> {
  livePid.delete(sessionId);
  pendingExit.delete(sessionId);
  ownedChildren.add(sessionId);
  const binaryPath = binaryProvider ? binaryPathFor(binaryProvider) : undefined;
  const pid = await invoke<number>("harness_spawn", {
    sessionId,
    command,
    args,
    cwd,
    account,
    binaryProvider,
    binaryPath,
    ...(options?.subagentsOff ? { subagentsOff: true } : {}),
    ...(options?.chatHome ? { chatHome: true } : {}),
    ...(options?.sandboxed ? { sandboxed: true } : {}),
    ...(options?.eventLog ? { eventLog: options.eventLog } : {}),
  });
  if (typeof pid !== "number" || pid <= 0) return;
  livePid.set(sessionId, pid);
  const exits = pendingExit.get(sessionId);
  pendingExit.delete(sessionId);
  const exited = exits?.find((event) => event.pid === pid);
  if (!exited) return;
  livePid.delete(sessionId);
  exitHandlers.get(sessionId)?.(exited.code);
}

/**
 * `origin` says who wrote each part of a prompt line (`PromptPart` in `types.ts`), for the
 * session event log; the agent never sees it. A line sent without it is logged as automated.
 */
export function writeChild(
  sessionId: string,
  line: string,
  origin?: PromptPart[],
): Promise<void> {
  return invoke("harness_write", {
    sessionId,
    line,
    ...(origin ? { origin } : {}),
  });
}

/** Copy a native conversation into another account's home, so that account
 * resumes the same provider session id. Backed by
 * src-tauri/src/provider_session_transfer.rs; called by
 * `transferHarnessSessionAccount` in ./registry.ts. */
export function transferProviderSession(
  provider: "claude" | "codex",
  fromAccountId: string | undefined,
  toAccountId: string | undefined,
  providerSessionId: string,
): Promise<void> {
  return invoke("provider_session_transfer", {
    provider,
    fromAccountId,
    toAccountId,
    providerSessionId,
  });
}

export function killChild(sessionId: string): Promise<void> {
  livePid.delete(sessionId);
  pendingExit.delete(sessionId);
  unwatchChild(sessionId);
  return invoke("harness_kill", { sessionId });
}

export function killAllChildren(): Promise<void> {
  lineHandlers.clear();
  exitHandlers.clear();
  lineBuffer.clear();
  stderrHandlers.clear();
  sseHandlers.clear();
  sseEndHandlers.clear();
  sseBuffer.clear();
  ownedChildren.clear();
  ownedSse.clear();
  livePid.clear();
  pendingExit.clear();
  return invoke("harness_kill_all");
}

type ResolvedHarnessBinary = { path: string; args?: string[] };

async function resolveHarnessBinary(
  provider: ConfigurableBinaryProvider,
  binaryPath?: string | null,
): Promise<ResolvedHarnessBinary> {
  const configuredPath =
    binaryPath === undefined
      ? runtimeProviderBinaryPath(provider)
      : binaryPath?.trim();
  if (provider === "local") {
    // The memory engine runs the local model; there is no CLI to find (providers/local/localText.ts).
    throw new Error("Incord Mini runs inside the memory engine and has no binary");
  }
  if (provider === "api") {
    // The memory engine asks the API services itself; there is no CLI to find (providers/api/apiText.ts).
    throw new Error("The API services are asked by the memory engine and have no binary");
  }
  if (configuredPath) {
    return invoke("harness_resolve_configured", {
      provider,
      binaryPath: configuredPath,
    });
  }
  const command: Record<Exclude<ConfigurableBinaryProvider, "local" | "api">, string> = {
    claude: "harness_resolve_claude",
    codex: "harness_resolve_codex",
    incode: "harness_resolve_incode",
    cursor: "harness_resolve_cursor",
    grok: "harness_resolve_grok",
    opencode: "harness_resolve_opencode",
    pi: "harness_resolve_pi",
    omp: "harness_resolve_omp",
    fx: "harness_resolve_fx",
    hermes: "harness_resolve_hermes",
    copilot: "harness_resolve_copilot",
    antigravity: "harness_resolve_antigravity",
  };
  return invoke(command[provider]);
}

export function resolveCursorBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("cursor", binaryPath);
}

export function resolveCodexBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("codex", binaryPath);
}

export function resolveOpenCodeBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("opencode", binaryPath);
}

export function resolveClaudeBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("claude", binaryPath);
}

export function resolvePiBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("pi", binaryPath);
}

export function resolveOmpBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("omp", binaryPath);
}

export function resolveFxBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("fx", binaryPath);
}

export function resolveGrokBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("grok", binaryPath);
}

/** GitHub Copilot CLI (`copilot`): the native program, not npm's wrapper (`harness.rs` resolve_copilot). */
export function resolveCopilotBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("copilot", binaryPath);
}

export function resolveHermesBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("hermes", binaryPath);
}

export function resolveIncodeBinary(
  binaryPath?: string | null,
): Promise<{ path: string }> {
  return resolveHarnessBinary("incode", binaryPath);
}

export function resolveAntigravityBinary(
  binaryPath?: string | null,
): Promise<{ path: string; args: string[] }> {
  return resolveHarnessBinary("antigravity", binaryPath) as Promise<{
    path: string;
    args: string[];
  }>;
}

/** The `agy` CLI, for one-shot chat replies; see `harness_resolve_agy`. */
export function resolveAgyCliBinary(): Promise<{ path: string }> {
  return invoke("harness_resolve_agy");
}

export function freeHarnessPort(): Promise<number> {
  return invoke("harness_free_port");
}

export function harnessHttp(input: {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /**
   * Marks a chat's request for the session event log (`src-tauri/src/session_events.rs`): the
   * Watchman session it is for and, for a prompt, who wrote each part of it. The desktop
   * records the method, path and body, never a header. A request without it is not logged.
   */
  log?: { sessionId: string; origin?: PromptPart[] };
}): Promise<{ status: number; body: string }> {
  return invoke("harness_http", input);
}

/**
 * Opens OpenCode's event stream. `eventLog` asks the desktop to log what the stream says in a
 * chat, where it reads it, whatever this window does with the events.
 */
export function openHarnessSse(
  sessionId: string,
  url: string,
  headers?: Record<string, string>,
  eventLog?: SpawnEventLog,
): Promise<void> {
  ownedSse.add(sessionId);
  return invoke("harness_sse_open", {
    sessionId,
    url,
    headers,
    ...(eventLog ? { eventLog } : {}),
  });
}

export function closeHarnessSse(sessionId: string): Promise<void> {
  unwatchSse(sessionId);
  return invoke("harness_sse_close", { sessionId });
}

export type HarnessBinaryInspection = {
  path: string;
  version?: string;
  error?: string;
};

export function inspectHarnessBinary(
  provider: ConfigurableBinaryProvider,
  binaryPath?: string | null,
): Promise<HarnessBinaryInspection> {
  const configured =
    binaryPath === undefined ? runtimeProviderBinaryPath(provider) : binaryPath?.trim();
  if (provider === "antigravity" && !configured) {
    // Without the ACP server (always so on Windows) sessions run on the `agy`
    // CLI, so that is the binary to show.
    return resolveHarnessBinary(provider, binaryPath).then(
      (resolved) => ({ path: resolved.path, version: "ACP server" }),
      (acpError: unknown) =>
        resolveAgyCliBinary().then(
          async ({ path }) => {
            const version = (await execChild(path, ["--version"], undefined, "agy")).trim();
            return { path, version: `agy CLI ${version}` };
          },
          () => Promise.reject(acpError),
        ),
    );
  }
  return resolveHarnessBinary(provider, binaryPath).then(async (resolved) => {
    if (provider === "antigravity") {
      return { path: resolved.path, version: "ACP server" };
    }
    try {
      const version = (
        await execChild(
          resolved.path,
          ["--version"],
          undefined,
          provider,
          binaryPath,
        )
      ).trim();
      return /\d+\.\d+\.\d+/.test(version)
        ? { path: resolved.path, version }
        : { path: resolved.path, error: "CLI returned no valid version." };
    } catch (error) {
      return {
        path: resolved.path,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

/** Runs the CLI's own self-update against the binary Watchman uses. */
export async function updateHarnessCli(
  provider: ConfigurableBinaryProvider,
): Promise<void> {
  const resolved = await resolveHarnessBinary(provider);
  await invoke("harness_update", {
    command: resolved.path,
    binaryProvider: provider,
    binaryPath: runtimeProviderBinaryPath(provider),
  });
}

export function execChild(
  command: string,
  args: string[],
  cwd?: string,
  binaryProvider?: SpawnBinaryProvider,
  binaryPathOverride?: string | null,
  account?: { provider: ProviderAccountProvider; id: string },
): Promise<string> {
  const binaryPath =
    binaryPathOverride === undefined && binaryProvider
      ? binaryPathFor(binaryProvider)
      : binaryPathOverride;
  return invoke("harness_exec", {
    command,
    args,
    cwd,
    binaryProvider,
    binaryPath,
    ...(account ? { account } : {}),
  });
}
