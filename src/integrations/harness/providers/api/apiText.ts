// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isTauri } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../../config/engineApi";
import { engineJson } from "../../../../features/memory/model/memoryEngine";
import { clearApiRouteError, noteApiRouteError } from "../../../../features/providers/model/incordCredits";
import { apiSourcesSnapshot, shortHeading, type ApiSource } from "../../../../features/settings/model/apiSources";
import { loadIncodeTokenLimits } from "../../../../features/settings/model/incodeTokenLimits";
import { EXPLAIN_LIMITS, type ExplainMeta } from "../../../../features/explain/model/explainTool";
import type { AgentModel } from "../../../../features/sessions/model/models";
import { appLog } from "../../../../shared/appLog";
import type { TextPromptInput } from "../../core/registry";
import { runIncodeAssistantPrompt } from "../incode/incodeText";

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

const API_EXPLAIN_INSTRUCTION =
  "When explaining a concept, architecture, or how something works, you may include an optional spoken deck block using " +
  "<explain title=\"Short title\">one concise spoken sentence per line (3 to 8 sentences, plain words, no markdown)</explain> " +
  "followed by any short text answer. Skip <explain> for simple greetings or short factual replies.";

const EXPLAIN_TAG_RE = /<explain(?:\s+title="([^"]*)")?\s*>([\s\S]*?)<\/explain>/gi;

/** Extracts `<explain>` blocks emitted by tool-less API models into ExplainMeta cards and clean prose. Pure. */
export function extractApiExplains(raw: string): { text: string; explains: ExplainMeta[] } {
  const explains: ExplainMeta[] = [];
  const stripped = raw.replace(EXPLAIN_TAG_RE, (_match, rawTitle: string | undefined, body: string) => {
    const sentences = body
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-*•\d.)\s]+/, "").trim())
      .filter(Boolean)
      .slice(0, EXPLAIN_LIMITS.sentences)
      .map((line) => (line.length <= EXPLAIN_LIMITS.chars ? line : `${line.slice(0, EXPLAIN_LIMITS.chars - 1).trimEnd()}…`));
    if (sentences.length > 0) {
      const title = rawTitle?.trim();
      explains.push(title ? { title: title.slice(0, EXPLAIN_LIMITS.chars), sentences } : { sentences });
    }
    return "";
  });
  return { text: stripped.trim(), explains };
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

  // When Assistant tools are enabled on desktop, drive the API model through Incode's
  // native tool-calling runtime (`incode --acp -p prompt`) so Z.AI / OpenAI / Anthropic /
  // OpenRouter models get real native tool calls (WebSearch, WebFetch, Read, Memory,
  // PluginTools/PluginCall -> personal.*, whiteboard.*, inbrowse.*, trendkia.*).
  // Falls back transparently to direct `/v1/settings/api-chat` if Incode isn't installed
  // or fails before emitting text.
  if (input.assistantTools && isTauri() && !input.messages?.length) {
    let emittedText = false;
    try {
      const toolReply = await runIncodeAssistantPrompt({
        ...input,
        model: value,
        onEvent: (ev) => {
          if (ev.type === "message.delta" && ev.text.trim()) emittedText = true;
          input.onEvent?.(ev);
        },
      });
      if (toolReply.trim()) {
        clearApiRouteError(named.agent);
        return toolReply;
      }
    } catch (err) {
      if (input.signal?.aborted || emittedText) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      appLog("chat.api_incode_fallback", `${value}: ${msg.slice(0, 200)}`);
    }
  }

  const turns = input.messages?.length ? input.messages : [{ role: "user" as const, content: input.prompt }];
  // The system words go in the engine's own field; the service gets only the user's and its own turns.
  const baseSystem = turns.filter((t) => t.role === "system").map((t) => t.content).join("\n\n");
  const system = input.explain
    ? [baseSystem, API_EXPLAIN_INSTRUCTION].filter(Boolean).join("\n\n")
    : baseSystem;
  const messages = turns.filter((t) => t.role !== "system").map((t) => ({ role: t.role, content: t.content }));
  const { chatMaxTokens } = loadIncodeTokenLimits();
  const maxTokens = chatMaxTokens > 0 ? chatMaxTokens : 128_000;
  let answer: unknown;
  try {
    answer = await engineJson(ENGINE_API.settings.apiChat, {
      json: { agent: named.agent, model: named.model, ...(system ? { system } : {}), messages, max_tokens: maxTokens },
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
    });
    clearApiRouteError(named.agent);
  } catch (error) {
    noteApiRouteError(named.agent, error instanceof Error ? error.message : String(error));
    throw error;
  }
  const raw = replyText(answer);
  if (input.explain) {
    const { text, explains } = extractApiExplains(raw);
    for (let i = 0; i < explains.length; i++) {
      input.onEvent?.({
        type: "tool.updated",
        callId: `api-explain-${Date.now()}-${i}`,
        title: explains[i]!.title || "Explanation",
        status: "completed",
        explain: explains[i]!,
      });
    }
    const finalText = text || explains.map((e) => e.sentences.join(" ")).join("\n\n");
    if (text) input.onEvent?.({ type: "message.delta", text });
    return finalText;
  }
  input.onEvent?.({ type: "message.delta", text: raw });
  return raw;
}
