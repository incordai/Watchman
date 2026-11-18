// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "./memoryEngine";

/*
 * How Claude Code runs the engine's memory, rules and guard (engine
 * `claude_mod_api.rs`, route config/engineApi.ts `memory.claudeMod`): its
 * settings hooks, or the Incord mod. Only one runs: while the settings hooks
 * are in place the mod stands down, and switching to the mod takes them out.
 * The engine applies a switch at once and answers with the fresh status plus
 * one line per thing it changed. Shown in Settings › Providers
 * (settings/ui/SettingsView.tsx `ClaudeDeliverySetting`); defaulted to the mod
 * by the engine's setup on every launch (see below). Claude Code is the
 * only provider with a choice: every other one reaches the engine through
 * hooks its setup wires. Whether an agent runs Incord at all is
 * ./providerHooks.ts; while Claude Code is off there, a switch here is refused.
 */

/** `hooks`: Claude Code's settings.json runs the engine (the default). `mod`: the Incord mod does. */
export type ClaudeDelivery = "hooks" | "mod";

export interface ClaudeModStatus {
  delivery: ClaudeDelivery;
  /** Where the mod's files live, and whether they are the ones this engine ships. */
  files: { dir: string; version: string | null; current: boolean };
  /** One per Claude profile: is the mod installed there, and is it this engine's version. */
  profiles: { profile: string; dir: string; installed: boolean; version: string | null; current: boolean }[];
}

export interface InstallStep {
  id: string;
  label: string;
  status: "ok" | "skipped" | "failed";
  detail: string;
}

const str = (value: unknown) => (typeof value === "string" ? value : "");
const version = (value: unknown) => (typeof value === "string" && value ? value : null);

/** The status; a delivery the engine does not name is read as the default, the settings hooks. */
export function parseClaudeMod(body: unknown): ClaudeModStatus {
  const raw = record(body);
  const files = record(raw.files);
  return {
    delivery: raw.delivery === "mod" ? "mod" : "hooks",
    files: { dir: str(files.dir), version: version(files.version), current: files.current === true },
    profiles: list(raw.profiles)
      .map(record)
      .filter((p) => str(p.dir))
      .map((p) => ({
        profile: str(p.profile) || str(p.dir),
        dir: str(p.dir),
        installed: p.installed === true,
        version: version(p.version),
        current: p.current === true,
      })),
  };
}

/** What a switch changed, line by line; a status the engine does not name is a failure, never a success. */
export function parseInstallSteps(body: unknown): InstallStep[] {
  return list(record(body).steps)
    .map(record)
    .map((s, index) => ({
      id: str(s.id) || `step-${index}`,
      label: str(s.label) || str(s.id),
      status: s.status === "ok" || s.status === "skipped" ? s.status : "failed",
      detail: str(s.detail),
    }));
}

export async function fetchClaudeMod(): Promise<ClaudeModStatus> {
  return parseClaudeMod(await engineJson(ENGINE_API.memory.claudeMod));
}

export type DeliveryChange = { ok: boolean; status: ClaudeModStatus; steps: InstallStep[] };

/** A switch worked only when the engine says so and no step failed (this one, or ./providerHooks.ts on/off). */
export function switchWorked(change: { ok: boolean; steps: InstallStep[] }): boolean {
  return change.ok && change.steps.every((step) => step.status !== "failed");
}

/**
 * Switches which one delivers; the engine's status after the change, and what
 * it did. The owner's choice is final: the engine stores it, and the default
 * below never overwrites it.
 */
export async function setClaudeDelivery(delivery: ClaudeDelivery): Promise<DeliveryChange> {
  const body = await engineJson(ENGINE_API.memory.claudeMod, { json: { delivery } });
  return { ok: record(body).ok === true, status: parseClaudeMod(body), steps: parseInstallSteps(body) };
}

/*
 * The mod is Watchman's default for Claude Code: it hands memory to the model
 * whole, where a settings hook's large answer reaches it only as a preview.
 * The engine keeps the hooks as its own default (a managed Claude Code does not
 * run a user's mod), so Watchman asks for the mod in the engine's `setup`,
 * which it runs on every launch (src-tauri/memory-engine.json `commands.setup`,
 * `--claude-default mod`): stored only while the owner has never chosen, so a
 * fresh install, an update and a reset config all land on the mod. The engine
 * takes Claude Code's settings hooks out of a profile only once the mod is
 * installed there, so a failed install leaves the hooks running.
 */
