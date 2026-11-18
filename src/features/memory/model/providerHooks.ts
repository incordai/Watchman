// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { parseInstallSteps, type ClaudeDelivery, type InstallStep } from "./claudeMod";
import { engineJson, list, record } from "./memoryEngine";

/*
 * Whether each agent the engine knows runs Incord's memory, rules and guard
 * (engine `providers` routes, config/engineApi.ts `memory.providers`). The
 * engine names the agents and their order; Watchman lists what it answers and
 * never a list of its own. Turning one off takes only Incord's entries out of
 * that agent's files (backed up first) and setup leaves it alone from then on;
 * for Claude Code it also takes out the Incord mod, and the hooks-or-mod
 * choice (./claudeMod.ts, refused with 409 while Claude Code is off) waits
 * until it is on again. Shown in Settings › Providers
 * (settings/ui/SettingsView.tsx `ClaudeDeliverySetting`).
 */

export interface ProviderHooks {
  id: string;
  label: string;
  /** The agent is on this computer. */
  installed: boolean;
  /** The owner's choice: Incord is wired into it (the engine's default) or kept out. */
  on: boolean;
  /** The files that hold Incord's entries now. */
  wired: string[];
  /** Claude Code only: which of the two runs Incord there. */
  delivery: ClaudeDelivery | null;
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

/** One agent; `null` for an entry without an id, which nothing could switch. */
export function parseProvider(body: unknown): ProviderHooks | null {
  const raw = record(body);
  const id = str(raw.id);
  if (!id) return null;
  return {
    id,
    label: str(raw.label) || id,
    installed: raw.installed === true,
    // Anything but an explicit false is the engine's default: on.
    on: raw.on !== false,
    wired: list(raw.wired).map(str).filter(Boolean),
    delivery: raw.delivery === "mod" ? "mod" : raw.delivery === "hooks" ? "hooks" : null,
  };
}

/** The agents, in the engine's order. */
export function parseProviders(body: unknown): ProviderHooks[] {
  return list(record(body).providers)
    .map(parseProvider)
    .filter((p): p is ProviderHooks => p !== null);
}

export async function fetchProviders(): Promise<ProviderHooks[]> {
  return parseProviders(await engineJson(ENGINE_API.memory.providers));
}

export type ProviderChange = { ok: boolean; provider: ProviderHooks | null; steps: InstallStep[] };

/** Turns Incord on or off for one agent; the engine applies it at once and says what it changed. */
export async function setProviderHooks(id: string, on: boolean): Promise<ProviderChange> {
  const body = await engineJson(ENGINE_API.memory.providerHooks(id), { json: { on } });
  const raw = record(body);
  return { ok: raw.ok === true, provider: parseProvider(raw.provider), steps: parseInstallSteps(body) };
}
