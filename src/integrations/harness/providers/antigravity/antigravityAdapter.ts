// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  bindAntigravitySession,
  cancelAntigravityTurn,
  forgetAntigravitySession,
  respondAntigravityApproval,
  sendAntigravityTurn,
  steerAntigravityTurn,
  stopAntigravitySession,
} from "./antigravity";
import {
  bindAgyCliSession,
  cancelAgyCliTurn,
  compactAgyCliContext,
  forgetAgyCliSession,
  sendAgyCliTurn,
  stopAgyCliSession,
} from "./antigravityCli";
import { refreshAntigravityCatalog } from "./antigravityCatalog";
import { agyCliRefusal } from "./antigravityCliProtocol";
import type { RuntimeMode } from "../../../../features/sessions/model/session";
import { runAntigravityTextPrompt, stopAntigravityTextPrompt } from "./antigravityText";
import { resolveAgyCliBinary, resolveAntigravityBinary } from "../../core/child";
import { registerHarness, type HarnessAdapter } from "../../core/registry";
import { sandboxPoolAvailable } from "../../core/sandboxPool";
import type { CompactContextInput, SendTurnInput } from "../../core/types";

type Backend = "acp" | "cli";

/**
 * Each session keeps the backend its first turn chose, so its provider
 * session id always means the same thing: the ACP server when it resolves
 * (macOS/Linux), else the `agy` CLI (Windows, where there is no ACP server).
 */
const backendByThread = new Map<string, Backend>();

async function chooseBackend(): Promise<Backend> {
  try {
    await resolveAntigravityBinary();
    return "acp";
  } catch {
    // Neither: the CLI's "not found" is the one that applies everywhere.
    await resolveAgyCliBinary();
    return "cli";
  }
}

async function sendTurn(input: SendTurnInput): Promise<void> {
  let backend = backendByThread.get(input.sessionId);
  if (!backend) {
    backend = await chooseBackend();
    backendByThread.set(input.sessionId, backend);
  }
  return backend === "acp" ? sendAntigravityTurn(input) : sendAgyCliTurn(input);
}

// Session controls reach both backends: each is a no-op for a session it
// never ran, and a restored session may not have chosen one yet.
async function cancelTurn(sessionId: string): Promise<void> {
  await Promise.all([cancelAntigravityTurn(sessionId), cancelAgyCliTurn(sessionId)]);
}

async function stopSession(sessionId: string): Promise<void> {
  await Promise.all([stopAntigravitySession(sessionId), stopAgyCliSession(sessionId)]);
}

async function forgetSession(sessionId: string): Promise<void> {
  backendByThread.delete(sessionId);
  await Promise.all([forgetAntigravitySession(sessionId), forgetAgyCliSession(sessionId)]);
}

/**
 * Compaction runs through the `agy` CLI (`/compact`, measured on 1.5.4). A session on the ACP
 * server has no compact command Watchman has proven, so it says so instead of pretending.
 */
async function compactContext(input: CompactContextInput): Promise<void> {
  let backend = backendByThread.get(input.sessionId);
  if (!backend) {
    backend = await chooseBackend();
    backendByThread.set(input.sessionId, backend);
  }
  if (backend === "acp") {
    throw new Error("This Antigravity session runs on its ACP server, where Watchman cannot compact it yet.");
  }
  return compactAgyCliContext(input);
}

/**
 * A working turn in `runtimeMode` is refused only on the `agy` CLI, which never asks before an edit (`agyCliRefusal`,
 * not planning); the ACP server raises approvals, so it runs every mode. Read by `registry.ts` `workRefusalOf` for the
 * orchestrator's worker list: in a Supervised session on the CLI, agy leads and plans but edits go to a provider that
 * asks (the owner, 2026-11-25; agy 1.5.16 in accept-edits with --sandbox was measured writing outside its folder),
 * unless this machine has our sandbox's run pool: then a worker's agy edits inside it, confined to its worktree
 * (`antigravityCli.ts` `sendAgyCliTurn`, `core/sandboxPool.ts`).
 */
async function workRefusal(runtimeMode: RuntimeMode): Promise<string | null> {
  const backend = await chooseBackend().catch(() => "cli" as const);
  if (backend !== "cli") return null;
  const refusal = agyCliRefusal(runtimeMode, false);
  return refusal && !(await sandboxPoolAvailable()) ? refusal : null;
}

function bindSession(
  threadId: string,
  providerSessionId: string,
  cwd: string,
  providerAccountId?: string,
): void {
  bindAntigravitySession(threadId, providerSessionId, cwd, providerAccountId);
  bindAgyCliSession(threadId, providerSessionId, providerAccountId);
}

export const antigravityAdapter: HarnessAdapter = {
  id: "antigravity",
  live: true,
  canSteer: false,
  sendTurn,
  steerTurn: steerAntigravityTurn,
  cancelTurn,
  // agy's stream-json mode never raises an approval, so only ACP has one to answer.
  respondApproval: respondAntigravityApproval,
  stopSession,
  forgetSession,
  bindSession,
  compactContext,
  refreshCatalog: refreshAntigravityCatalog,
  // Through the `agy` CLI, which exists on Windows too (the ACP server does not).
  runTextPrompt: runAntigravityTextPrompt,
  stopTextPrompt: stopAntigravityTextPrompt,
  workRefusal,
};

let registered = false;

export function ensureAntigravityRegistered(): void {
  if (registered) return;
  registerHarness(antigravityAdapter);
  registered = true;
}
