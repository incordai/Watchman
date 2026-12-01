// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { promptBlocks, type PromptContentBlock } from "../../../../features/sessions/model/attachments";
import type { AgentModel, ModelSetting } from "../../../../features/sessions/model/models";
import type { Attachment } from "../../../../features/sessions/model/session";

/*
 * GitHub Copilot CLI over ACP (`copilot --acp`), as measured on Copilot CLI 1.0.114 (2026-11-19): `initialize` names it
 * "Copilot" with `loadSession`; `session/new` returns the session id, three modes (agent, plan, autopilot) and two
 * config options (`mode`, `allow_all`), and no model list. The model and the reasoning effort are given when the CLI
 * starts (`--model`, `--reasoning-effort`), and its models are those its own account can use, as Copilot last said
 * (`src-tauri/src/copilot_models.rs`; the owner's plan has Microsoft's MAI Code, not the Claude models Copilot lists).
 * Read by `copilot.ts` (the live session) and `copilotCatalog.ts` (the model list).
 */

export const COPILOT_AUTH_HELP = "Sign in to GitHub Copilot with `copilot login` in a terminal, then try again.";

/**
 * An explicit sign-in failure Copilot writes to stderr, as the message to show; null for any other line, so its
 * ordinary logging never makes a good turn look broken.
 */
export function copilotStderrAuthError(line: string): string | null {
  const detail = line.trim();
  if (!detail) return null;
  if (!/(?:not (?:logged in|authenticated)|authentication (?:required|failed)|unauthorized|please (?:log|sign) in|copilot login|no copilot (?:access|subscription))/i.test(detail)) {
    return null;
  }
  return `${detail}\n\n${COPILOT_AUTH_HELP}`;
}

/** Copilot takes ACP text, image and resource blocks (`promptCapabilities` image, embeddedContext). */
export function copilotPromptBlocks(text: string, attachments: Attachment[] = []): PromptContentBlock[] {
  return promptBlocks(text, attachments);
}

/**
 * The mode for a turn: plan while planning, else the agent mode. Autopilot (Copilot's experimental one, which turns its
 * own allow-all on) is never chosen: Copilot asks for each tool (`session/request_permission`), and Watchman answers by
 * the owner's access level and its guard (`grokProtocol.ts` pickAutoOption), as for every ACP agent.
 */
export function copilotModeId(planning: boolean, available: readonly string[]): string | null {
  // Copilot names its modes by a URI ending in `#agent` / `#plan` (1.0.114); a plain `agent` / `plan` is taken too.
  const want = planning ? "plan" : "agent";
  return available.find((id) => id === want || id.endsWith(`#${want}`)) ?? null;
}

/** The ids of the modes a `session/new` or `session/load` answer advertises (`modes.availableModes`). */
export function copilotModes(result: unknown): string[] {
  const modes = asRecord(asRecord(result)?.modes)?.availableModes;
  if (!Array.isArray(modes)) return [];
  return modes.map((mode) => String(asRecord(mode)?.id ?? "").trim()).filter(Boolean);
}

export function copilotStartupError(error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  if (/auth|login|sign in|credential|token/i.test(detail)) return new Error(`${detail.trim()}\n\n${COPILOT_AUTH_HELP}`);
  if (/timed out/i.test(detail)) return new Error(`GitHub Copilot did not start. ${COPILOT_AUTH_HELP}`);
  return new Error(`GitHub Copilot did not start. ${detail}`);
}

export function copilotSessionId(result: unknown): string | undefined {
  const rec = asRecord(result);
  const id = rec?.sessionId ?? rec?.session_id ?? rec?.id;
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

/** The model setting id Watchman keeps the picked effort under (`isEffortSettingId`). */
export const COPILOT_EFFORT_SETTING = "effort";

/** Copilot's reasoning efforts, as `copilot --help` lists them for `--reasoning-effort`; which a model takes is its own. */
export const COPILOT_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** The effort select every Copilot model gets in the picker; "medium" is most models' own default (`copilot help config`). */
function effortSetting(): ModelSetting {
  return {
    id: COPILOT_EFFORT_SETTING,
    label: "Effort",
    kind: "select",
    value: "medium",
    options: COPILOT_EFFORTS.map((value) => ({ value, label: value === "xhigh" ? "Extra high" : value[0]!.toUpperCase() + value.slice(1) })),
  };
}

/** The effort to start Copilot with: the one picked when it is one Copilot takes, else none (the model's own). */
export function copilotEffortArg(settings: Record<string, string> | undefined): string | null {
  const picked = settings?.[COPILOT_EFFORT_SETTING]?.trim();
  return picked && (COPILOT_EFFORTS as readonly string[]).includes(picked) ? picked : null;
}

/**
 * The arguments Copilot starts with: ACP, and the model and effort the turn asks for when it names them. An effort goes
 * only with a named model: Copilot refuses one on Auto, and with no model named it runs Auto (measured 2026-11-20,
 * Copilot CLI 1.0.114: `Model "auto" does not support reasoning effort configuration`).
 */
export function copilotArgs(model: string, effort: string | null): string[] {
  const args = ["--acp"];
  const named = Boolean(model) && model !== "default" && model !== "auto";
  if (named) args.push("--model", model);
  if (named && effort) args.push("--reasoning-effort", effort);
  return args;
}

/**
 * The arguments Copilot starts with for isolated one-shot text prompts (Chat replies, titles, research planning).
 * Disables built-in shell/write/MCP tools and custom instructions so a plain Chat turn never invokes coding tools
 * mid-answer and never triggers a second assistant turn that duplicates the reply.
 */
export function copilotTextArgs(model: string, effort: string | null): string[] {
  return [
    ...copilotArgs(model, effort),
    "--available-tools=",
    "--deny-tool=shell",
    "--deny-tool=write",
    "--disable-builtin-mcps",
    "--no-custom-instructions",
    "--no-ask-user",
    "--no-auto-update",
  ];
}

/** A model id as a name: `mai-code-2-flash` → `MAI Code 2 Flash`, `gpt-6.2-sol` → `GPT 6.2 Sol`. */
function displayName(nativeId: string): string {
  const acronyms = /^(gpt|mai)$/i;
  return nativeId
    .split("-")
    .map((part) => (acronyms.test(part) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(" ");
}

/**
 * Copilot's models from the ids its account can use (`copilot_models.rs`), in Copilot's order, each with the effort
 * select; "Auto" (Copilot picks among them, `--model auto`) first. Empty when there are none, so the seed list stands.
 */
export function modelsFromCopilotIds(raw: readonly string[]): AgentModel[] {
  // Every model the account offers is listed; the default is Microsoft's own (memory-engine.json `default_models`).
  const ids = [...new Set(raw.map((id) => id.trim()).filter((id) => /^[\w.:/-]{1,80}$/.test(id) && id !== "auto"))];
  if (ids.length === 0) return [];
  const effort = effortSetting();
  return [
    { id: "copilot:auto", harness: "copilot", name: "Auto", nativeId: "auto" },
    ...ids.map((nativeId) => ({
      id: `copilot:${nativeId}`,
      harness: "copilot" as const,
      name: displayName(nativeId),
      nativeId,
      settings: [effort],
    })),
  ];
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
