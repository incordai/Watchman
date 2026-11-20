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
 * starts (`--model`, `--reasoning-effort`), and its models are the list `copilot help config` prints under `model`.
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

/** The arguments Copilot starts with: ACP, and the model and effort the turn asks for when it names them. */
export function copilotArgs(model: string, effort: string | null): string[] {
  const args = ["--acp"];
  if (model && model !== "default" && model !== "auto") args.push("--model", model);
  if (effort) args.push("--reasoning-effort", effort);
  return args;
}

/** The company behind a Copilot model id, for the picker's groups; undefined for one it does not know. */
function providerOf(nativeId: string): AgentModel["provider"] {
  const head = nativeId.split("-")[0]!.toLowerCase();
  const names: Record<string, string> = { claude: "Anthropic", gpt: "OpenAI", gemini: "Google", grok: "xAI", kimi: "Moonshot" };
  return names[head] ? { id: head, name: names[head] } : undefined;
}

/** A model id as a name: `claude-sonnet-5.5` → `Claude Sonnet 5.5`, `gpt-6.2-sol` → `GPT 6.2 Sol`. */
function displayName(nativeId: string): string {
  return nativeId
    .split("-")
    .map((part) => (/^gpt$/i.test(part) ? "GPT" : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(" ");
}

/**
 * Copilot's models, from the text `copilot help config` prints: the quoted ids listed under its `model` key, in its
 * order, each with the effort select. "Auto" (Copilot picks) comes first, as the CLI offers it (`--model auto`). Empty
 * when the text names none, so the seed list stands.
 */
export function modelsFromCopilotConfigHelp(text: string): AgentModel[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*`model`\s*:/.test(line));
  if (start < 0) return [];
  const ids: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^\s*-\s*"([^"]+)"\s*$/.exec(line);
    if (!item) {
      if (ids.length > 0 || /^\s*`/.test(line)) break;
      continue;
    }
    const id = item[1]!.trim();
    if (/^[\w.:/-]{1,80}$/.test(id) && !ids.includes(id)) ids.push(id);
  }
  if (ids.length === 0) return [];
  const effort = effortSetting();
  return [
    { id: "copilot:auto", harness: "copilot", name: "Auto", nativeId: "auto" },
    ...ids.map((nativeId) => {
      const provider = providerOf(nativeId);
      return {
        id: `copilot:${nativeId}`,
        harness: "copilot" as const,
        name: displayName(nativeId),
        nativeId,
        ...(provider ? { provider } : {}),
        settings: [effort],
      };
    }),
  ];
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
