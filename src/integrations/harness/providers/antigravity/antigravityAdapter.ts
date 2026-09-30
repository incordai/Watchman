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
  forgetAgyCliSession,
  sendAgyCliTurn,
  stopAgyCliSession,
} from "./antigravityCli";
import { refreshAntigravityCatalog } from "./antigravityCatalog";
import { runAntigravityTextPrompt, stopAntigravityTextPrompt } from "./antigravityText";
import { resolveAgyCliBinary, resolveAntigravityBinary } from "../../core/child";
import { registerHarness, type HarnessAdapter } from "../../core/registry";
import type { SendTurnInput } from "../../core/types";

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

function bindSession(threadId: string, providerSessionId: string, cwd: string): void {
  bindAntigravitySession(threadId, providerSessionId, cwd);
  bindAgyCliSession(threadId, providerSessionId);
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
  refreshCatalog: refreshAntigravityCatalog,
  // Through the `agy` CLI, which exists on Windows too (the ACP server does not).
  runTextPrompt: runAntigravityTextPrompt,
  stopTextPrompt: stopAntigravityTextPrompt,
};

let registered = false;

export function ensureAntigravityRegistered(): void {
  if (registered) return;
  registerHarness(antigravityAdapter);
  registered = true;
}
