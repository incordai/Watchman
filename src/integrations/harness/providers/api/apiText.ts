// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../../config/engineApi";
import { engineJson } from "../../../../features/memory/model/memoryEngine";
import { apiSourcesSnapshot, shortHeading, type ApiSource } from "../../../../features/settings/model/apiSources";
import type { AgentModel } from "../../../../features/sessions/model/models";
import type { TextPromptInput } from "../../core/registry";

/*
 * THE API SERVICES IN CHAT, WITHOUT INCODE (the owner, 2026-11-27: "Incode is code, not chat; but the API models can chat
 * too: Z.ai, the Anthropic API, OpenRouter, Manthan, all in chat without Incode"). Each service whose key is saved lists
 * its models (the engine's list, `settings/model/apiSources.ts`) under its own short name; a reply is asked through the
 * engine, which holds the keys and calls the service directly (engine `providers/incode/chat.rs`). An API model has no
 * tools of its own: Chat's web reader looks things up for it (`chat/model/chatReply.ts`). Registered by `apiAdapter.ts`.
 */

/** Between a service's agent and its model in a model value: `zai::glm-5.3` (the engine's `AGENT_MODEL_SEPARATOR`). */
const SEPARATOR = "::";

/** The service agent and the model a value names, or null when it names no model. */
export function apiAgentAndModel(value: string): { agent: string; model: string } | null {
  const at = value.indexOf(SEPARATOR);
  if (at <= 0) return null;
  const model = value.slice(at + SEPARATOR.length).trim();
  return model ? { agent: value.slice(0, at).trim(), model } : null;
}

/**
 * Every model of every API service the engine listed, as the Chat page's picker lists them: under the service's short
 * name ("Z.ai", its free models under their own heading), the id `api:<value>`, the value the engine is asked with as
 * its native id. Pure.
 */
export function apiChatModels(sources: readonly ApiSource[]): AgentModel[] {
  const out: AgentModel[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    for (const model of source.models) {
      if (!apiAgentAndModel(model.value) || seen.has(model.value)) continue;
      seen.add(model.value);
      const heading = shortHeading(model.group ?? source.title);
      out.push({
        id: `api:${model.value}`,
        harness: "api",
        name: model.label,
        nativeId: model.value,
        provider: { id: `api-group:${heading.toLowerCase()}`, name: heading },
      });
    }
  }
  return out;
}

/** The engine's answer, read field by field. */
function replyText(value: unknown): string {
  const text = value && typeof value === "object" ? (value as { text?: unknown }).text : undefined;
  if (typeof text !== "string" || !text.trim()) throw new Error("The API service answered with nothing.");
  return text;
}

/**
 * One chat reply from the API service `input.model` names (`<agent>::<model>`; none named: the first model listed). The
 * conversation goes as its plain turns when the page gave them, else as the built prompt in one user turn. The whole
 * reply is shown when it arrives.
 */
export async function runApiTextPrompt(input: TextPromptInput): Promise<string> {
  const value = input.model?.trim() || apiChatModels(apiSourcesSnapshot())[0]?.nativeId || "";
  const named = apiAgentAndModel(value);
  if (!named) throw new Error("No API service with a saved key is listed: add one in Settings › Providers › API keys.");
  const turns = input.messages?.length ? input.messages : [{ role: "user" as const, content: input.prompt }];
  // The system words go in the engine's own field; the service gets only the user's and its own turns.
  const system = turns.filter((t) => t.role === "system").map((t) => t.content).join("\n\n");
  const messages = turns.filter((t) => t.role !== "system").map((t) => ({ role: t.role, content: t.content }));
  const answer = await engineJson(ENGINE_API.settings.apiChat, {
    json: { agent: named.agent, model: named.model, ...(system ? { system } : {}), messages },
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
  });
  const text = replyText(answer);
  input.onEvent?.({ type: "message.delta", text });
  return text;
}
