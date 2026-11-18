// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { promptBlocks, type PromptContentBlock } from "../../../../features/sessions/model/attachments";
import type { AgentModel, ModelSetting } from "../../../../features/sessions/model/models";
import type { Attachment, RuntimeMode } from "../../../../features/sessions/model/session";
import { upstreamProviderName } from "../../core/providerNames";

export type HermesBackgroundDispatch = {
  callId: string;
  delegationId: string;
  transcripts: string[];
};

export const HERMES_AUTH_HELP =
  "Configure Hermes with `hermes model`, then verify it with `hermes acp --check`.";

/**
 * Hermes writes ordinary provider-health warnings to stderr. Only promote
 * explicit authentication failures into the conversation; a broad match on
 * words such as `credential` also catches logger names like
 * `agent.credential_pool` and makes successful turns look broken.
 */
export function hermesStderrAuthError(line: string): string | null {
  const detail = line.trim();
  if (!detail || /\[(?:debug|info|warning)\]/i.test(detail)) return null;

  const message = detail.replace(
    /^\d{4}-\d{2}-\d{2}[^[]*\[(?:error|critical)\]\s*(?:[\w.]+:\s*)?/i,
    "",
  );
  if (
    !/(?:not authenticated|authentication (?:required|failed)|unauthorized|(?:missing|invalid|expired|revoked) (?:api key|credential|token)|no (?:llm )?provider (?:is )?configured|provider.+(?:not configured|requires authentication))/i.test(
      message,
    )
  ) {
    return null;
  }
  return `${message}\n\n${HERMES_AUTH_HELP}`;
}

/** Hermes accepts the standard ACP text, image, and resource-link blocks. */
export function hermesPromptBlocks(
  text: string,
  attachments: Attachment[] = [],
): PromptContentBlock[] {
  return promptBlocks(text, attachments);
}

/** Map Watchman access levels to Hermes' edit-approval modes. */
export function hermesModeId(
  runtimeMode: RuntimeMode,
  planning = false,
): "default" | "accept_edits" | "dont_ask" {
  if (planning || runtimeMode === "supervised") return "default";
  if (runtimeMode === "auto-accept-edits") return "accept_edits";
  return "dont_ask";
}

export function hermesStartupError(error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  if (/auth|credential|api key|provider|configure|setup/i.test(detail)) {
    return new Error(`${detail.trim()}\n\n${HERMES_AUTH_HELP}`);
  }
  if (/timed out/i.test(detail)) {
    return new Error(`Hermes Agent did not start. ${HERMES_AUTH_HELP}`);
  }
  return new Error(`Hermes Agent did not start. ${detail}`);
}

export function hermesSessionId(result: unknown): string | undefined {
  const rec = asRecord(result);
  const id = rec?.sessionId ?? rec?.session_id ?? rec?.id;
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

export function hermesCurrentModelId(result: unknown): string | undefined {
  const rec = asRecord(result);
  const models = asRecord(rec?.models);
  const value = models?.currentModelId ?? models?.current_model_id;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Hermes' ACP adapter completes `delegate_task` as soon as detached children
 * are dispatched. The JSON handle is wrapped in the tool call's text content,
 * so recover it before the shared ACP parser caps the detail for display.
 */
export function hermesBackgroundDispatch(
  params: unknown,
): HermesBackgroundDispatch | null {
  const envelope = asRecord(params);
  const update = asRecord(envelope?.update) ?? envelope;
  if (!update) return null;
  const tool =
    asRecord(update.toolCall) ?? asRecord(update.tool_call) ?? update;
  const callId = String(
    tool.toolCallId ??
      tool.tool_call_id ??
      update.toolCallId ??
      update.tool_call_id ??
      "",
  ).trim();
  if (!callId) return null;

  const candidates: unknown[] = [
    update.rawOutput,
    update.raw_output,
    tool.rawOutput,
    tool.raw_output,
  ];
  collectContent(update.content, candidates);
  if (tool !== update) collectContent(tool.content, candidates);

  for (const candidate of candidates) {
    const dispatch = dispatchRecord(candidate);
    if (!dispatch) continue;
    const delegationId = String(
      dispatch.delegation_id ?? dispatch.delegationId ?? callId,
    ).trim();
    const rawTranscripts =
      dispatch.live_transcripts ?? dispatch.liveTranscripts;
    const transcripts = Array.isArray(rawTranscripts)
      ? rawTranscripts.filter(
          (value): value is string =>
            typeof value === "string" && value.trim().length > 0,
        )
      : [];
    if (!delegationId || transcripts.length === 0) continue;
    return { callId, delegationId, transcripts };
  }
  return null;
}

/**
 * The reasoning effort a Hermes session offers: the ACP config option it
 * advertises for it (`reasoning_effort`, category `thought_level`), with its
 * current value and the values it takes. Null when Hermes advertises none
 * (older Hermes, or a provider without effort levels).
 */
export type HermesEffortOption = {
  configId: string;
  currentValue: string;
  options: { value: string; label: string }[];
};

/** The model setting id Watchman keeps the picked effort under (`isEffortSettingId`). */
export const HERMES_EFFORT_SETTING = "effort";

export function hermesEffortOption(result: unknown): HermesEffortOption | null {
  const raw = asRecord(result)?.configOptions;
  if (!Array.isArray(raw)) return null;
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const configId = String(rec.id ?? rec.configId ?? "").trim();
    const category = String(rec.category ?? "").trim().toLowerCase();
    const effortLike =
      configId === "reasoning_effort" ||
      configId === "effort" ||
      (category === "thought_level" && configId !== "thinking");
    if (!configId || !effortLike || !Array.isArray(rec.options)) continue;
    // ACP select options may come in groups ({ group, name, options }).
    const flatten = (list: unknown[]): { value: string; label: string }[] =>
      list.flatMap((option) => {
        const o = asRecord(option);
        if (Array.isArray(o?.options)) return flatten(o.options);
        const value = String(o?.value ?? "").trim();
        if (!value) return [];
        const label = String(o?.name ?? o?.label ?? value).trim() || value;
        return [{ value, label }];
      });
    const options = flatten(rec.options);
    if (options.length === 0) continue;
    const currentValue = String(rec.currentValue ?? rec.current_value ?? "").trim();
    return { configId, currentValue, options };
  }
  return null;
}

/** The effort select for Hermes models in the picker, from what the session advertises. */
export function hermesEffortSetting(result: unknown): ModelSetting | undefined {
  const option = hermesEffortOption(result);
  if (!option) return undefined;
  const known = option.options.some((o) => o.value === option.currentValue);
  return {
    id: HERMES_EFFORT_SETTING,
    label: "Effort",
    kind: "select",
    value: known ? option.currentValue : option.options[0]!.value,
    options: option.options,
  };
}

/**
 * The effort to send Hermes before a turn: the one picked for the session
 * when Hermes advertises it and it is not already set; null otherwise. An
 * effort Hermes does not offer is never sent, as upstream skips an
 * unadvertised ACP option.
 */
export function hermesEffortToSend(
  option: HermesEffortOption | null,
  settings: Record<string, string> | undefined,
): string | null {
  const picked = settings?.[HERMES_EFFORT_SETTING]?.trim();
  if (!option || !picked || picked === option.currentValue) return null;
  return option.options.some((o) => o.value === picked) ? picked : null;
}

/** Read the standard ACP SessionModelState returned by Hermes session/new. */
export function modelsFromHermesSession(result: unknown): AgentModel[] {
  const rec = asRecord(result);
  const state = asRecord(rec?.models);
  const raw = state?.availableModels ?? state?.available_models;
  if (!Array.isArray(raw)) return [];

  const current = hermesCurrentModelId(result);
  const effort = hermesEffortSetting(result);
  const seen = new Set<string>();
  const models: AgentModel[] = [];
  for (const item of raw) {
    const model = asRecord(item);
    if (!model) continue;
    const nativeId = String(
      model.modelId ?? model.model_id ?? model.value ?? model.id ?? "",
    ).trim();
    if (!nativeId || seen.has(nativeId)) continue;
    seen.add(nativeId);
    const rawName = String(model.name ?? model.title ?? nativeId).trim();
    const provider = hermesModelProvider(nativeId, rawName, model.description);
    const name = provider ? stripProviderPrefix(rawName, provider.name) : rawName;
    models.push({
      id: `hermes:${nativeId}`,
      harness: "hermes",
      name: name || displayName(nativeId),
      nativeId,
      ...(provider ? { provider } : {}),
      ...(effort ? { settings: [effort] } : {}),
    });
  }

  // The model active in Hermes is the right default for a newly selected
  // provider. setHarnessModels chooses the first model for generic catalogs.
  if (current) {
    const index = models.findIndex((model) => model.nativeId === current);
    if (index > 0) models.unshift(...models.splice(index, 1));
  }
  return models;
}

/**
 * Hermes encodes picker ids as `provider:model` (`custom:<key>:model` for
 * user-defined endpoints) and labels rows `Provider: <name>` in their
 * description, with the inventory rows also named `<name> · <model>`.
 */
function hermesModelProvider(
  nativeId: string,
  name: string,
  description: unknown,
): AgentModel["provider"] {
  const parts = nativeId.split(":");
  if (parts.length < 2) return undefined;
  const id = parts[0] === "custom" && parts.length > 2
    ? `${parts[0]}:${parts[1]}`
    : parts[0];
  const described =
    typeof description === "string"
      ? /^Provider:\s*([^•]+)/.exec(description)?.[1]?.trim()
      : undefined;
  const prefixed = name.includes(" · ")
    ? name.slice(0, name.indexOf(" · ")).trim()
    : undefined;
  return {
    id,
    name: described || prefixed || upstreamProviderName(id.replace(/^custom:/, "")),
  };
}

/** Remove a matching provider label now shown by the picker's group heading. */
function stripProviderPrefix(name: string, provider: string): string {
  const prefix = `${provider} · `;
  return name.startsWith(prefix) ? name.slice(prefix.length).trim() : name;
}

function displayName(nativeId: string): string {
  const slug = nativeId.includes(":")
    ? nativeId.slice(nativeId.lastIndexOf(":") + 1)
    : nativeId;
  return slug
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function collectContent(value: unknown, output: unknown[]): void {
  if (typeof value === "string") {
    output.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectContent(item, output);
    return;
  }
  const rec = asRecord(value);
  if (!rec) return;
  if (rec.text != null) collectContent(rec.text, output);
  if (rec.content != null) collectContent(rec.content, output);
}

function dispatchRecord(value: unknown): Record<string, unknown> | null {
  let rec = asRecord(value);
  if (!rec && typeof value === "string") {
    try {
      rec = asRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (!rec) return null;
  return rec.status === "dispatched" && rec.mode === "background" ? rec : null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
