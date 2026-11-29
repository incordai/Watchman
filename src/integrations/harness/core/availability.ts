// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";
import type { HarnessId } from "../../../features/sessions/model/session";
import { HARNESSES } from "../../../features/sessions/model/session";
import {
  resolveAgyCliBinary,
  resolveAntigravityBinary,
  resolveClaudeBinary,
  resolveCodexBinary,
  resolveCopilotBinary,
  resolveCursorBinary,
  resolveFxBinary,
  resolveGrokBinary,
  resolveHermesBinary,
  resolveIncodeBinary,
  resolveOmpBinary,
  resolveOpenCodeBinary,
  resolvePiBinary,
} from "./child";
import { isLiveHarness } from "./registry";
import { localModelAvailable } from "../providers/local/localText";
import { apiChatAvailable } from "../providers/api/apiAdapter";
import {
  emitHarnessAvailability,
  harnessAvailabilityProbedAt,
  markHarnessAvailabilityProbed,
  setHarnessAvailability,
  type HarnessAvailability,
} from "./availabilityState";

export type { HarnessAvailability } from "./availabilityState";
export {
  getHarnessAvailabilitySnapshot,
  hasProbedHarnessAvailability,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "./availabilityState";

/**
 * We only ever check whether the binary exists, never whether it is
 * authenticated, so the hint must not blame a login.
 */
const CLI: Record<string, { name: string; install_command?: string; install_url?: string }> = watchman.agent_cli;

let inflight: Promise<void> | null = null;

/**
 * A probe stats ~100 paths across the resolvers. The model picker and the
 * providers pane both probe on open, so without a TTL every open pays for it
 * again to learn what it already knows. Installing a CLI mid-session is rare,
 * and `force` covers it.
 */
const PROBE_TTL_MS = 30_000;

export function harnessUnavailableHint(id: HarnessId): string {
  if (id === "local") {
    return "Incord Mini isn't ready: the memory engine on this PC has no local model to run. Start Incord Memory, or update it.";
  }
  if (id === "api") {
    return "No API service has a key saved: add one in Settings › Providers › API keys.";
  }
  const { name = id, install_command: command, install_url: url } = CLI[id] ?? {};
  const how = command ? ` (\`${command}\`)` : url ? ` (${url})` : "";
  return `${name} not found${how}. Install it, or restart Watchman if it is already installed.`;
}

const CLI_RESOLVERS: Partial<Record<HarnessId, () => Promise<unknown>>> = {
  cursor: resolveCursorBinary,
  claude: resolveClaudeBinary,
  codex: resolveCodexBinary,
  incode: resolveIncodeBinary,
  opencode: resolveOpenCodeBinary,
  pi: resolvePiBinary,
  omp: resolveOmpBinary,
  fx: resolveFxBinary,
  grok: resolveGrokBinary,
  hermes: resolveHermesBinary,
  copilot: resolveCopilotBinary,
};

async function probeAntigravityBinary(): Promise<boolean> {
  // The ACP server where it exists, else the `agy` CLI (Windows has only that).
  try {
    await resolveAntigravityBinary();
    return true;
  } catch {
    try {
      await resolveAgyCliBinary();
      return true;
    } catch {
      return false;
    }
  }
}

async function probeCliHarness(
  id: HarnessId,
): Promise<readonly [HarnessId, boolean]> {
  if (!isLiveHarness(id)) return [id, false] as const;
  if (id === "antigravity") {
    return [id, await probeAntigravityBinary()] as const;
  }
  const resolver = CLI_RESOLVERS[id];
  if (!resolver) return [id, false] as const;
  try {
    await resolver();
    return [id, true] as const;
  } catch {
    return [id, false] as const;
  }
}

export function probeHarnessAvailability(
  options?: { force?: boolean },
): Promise<void> {
  if (inflight) return inflight;
  const lastProbe = harnessAvailabilityProbedAt();
  if (!options?.force && lastProbe > 0 && Date.now() - lastProbe < PROBE_TTL_MS) {
    return Promise.resolve();
  }
  const clis = Promise.all(HARNESSES.map(probeCliHarness));
  // Incord Mini is the memory engine's own model, not a CLI on this PATH: the
  // engine says whether it can run it. Asked here so every picker knows — the
  // background jobs offered it, and their picker hid it as "not installed".
  // The API services likewise: the engine says which have a saved key and a model to chat with.
  inflight = Promise.all([clis, localModelAvailable().catch(() => false), apiChatAvailable().catch(() => false)])
    .then(([entries, local, api]) => {
      const next = {} as HarnessAvailability;
      for (const [id, ok] of entries) next[id] = ok;
      next.local = local;
      next.api = api;
      setHarnessAvailability(next);
      emitHarnessAvailability();
    })
    .finally(() => {
      markHarnessAvailabilityProbed();
      inflight = null;
    });
  return inflight;
}
