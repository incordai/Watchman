// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Who looks things up for a chat reply: the CLI agent with its own tools, or
 * this machine's web reader (`webReader.ts`, `src-tauri/src/web_reader.rs`)
 * searching and pasting what it found into the prompt.
 *
 * Decided once per reply by `ui/ChatPage.tsx` send, from Settings › Chat
 * (`settings.ts` loadChatAgentTools). With the agent's tools, the reply runs
 * with `research` on (`TextPromptInput.research` in `harness/core/registry.ts`):
 * Claude gets WebSearch and WebFetch (`claudeText.ts` textSettings), Codex its
 * web search; agy always runs with its own tools (`antigravityText.ts`).
 * Research mode then plans with CLI workers instead of the local reader
 * (`research.ts`, which falls back to them when given no reader).
 */

import type { McpSource } from "../../plugins/model/mcpSources";
import type { HarnessId } from "../../sessions/model/session";
import { newsSourceTools } from "../../../integrations/harness/providers/claude/claudeText";

/**
 * The harness whose chat reply is given the news sources' MCP servers: Claude
 * alone, whose isolated chat process gets them with its web tools
 * (`claudeText.ts` textSettings). Codex, Gemini and the rest have none; they
 * are handed the articles instead, fetched by Watchman when a message asks for
 * news (`chatNews.ts`), as is Claude, so every model has the source's news.
 */
const NEWS_SOURCE_HARNESS: HarnessId = "claude";

/**
 * The news sources' tools this reply really has (`mcp__<source>__*`), from the
 * same list the Claude chat process is given (`claudeText.ts` newsSourceTools):
 * none for another harness, without the agent's own tools, or for a source
 * switched on with no address. The prompt's news rule (`chatPrompt.ts`
 * NEWS_SOURCE_RULE) goes only with these: told to call search_articles, an
 * agent without it had nothing to call (the reviewer, 2026-10-31).
 */
export function chatNewsTools(input: {
  harness: HarnessId;
  /** `ChatToolPlan.agentTools`: the reply runs with the agent's own tools. */
  agentTools: boolean;
  /** The owner's MCP sources (`mcpSources.ts` loadMcpSources). */
  sources: readonly McpSource[];
}): string[] {
  if (!input.agentTools || input.harness !== NEWS_SOURCE_HARNESS) return [];
  return newsSourceTools(input.sources).allowed;
}

export type ChatToolPlan = {
  /** Watchman's own reader searches and reads: Research's tasks and a plain reply's SEARCH lines. */
  localReader: boolean;
  /** A plain reply may answer with SEARCH lines for the local reader (`webTool.ts`). */
  webTool: boolean;
  /** The answer runs with the CLI agent's own web tools. */
  agentTools: boolean;
};

export function chatToolPlan(input: {
  /** Settings › Chat › Let the agent use its own tools. */
  agentTools: boolean;
  /** The Chat window's Research mode for this reply. */
  research: boolean;
  /** This machine has a working web reader. */
  readerInstalled: boolean;
  /**
   * The answering model has no tools and too small a prompt for search results:
   * Incord Mini on this PC (`harness/providers/local/localText.ts`).
   */
  toolless?: boolean;
}): ChatToolPlan {
  if (input.toolless) return { localReader: false, webTool: false, agentTools: false };
  const localReader = !input.agentTools && input.readerInstalled;
  return {
    localReader,
    webTool: localReader && !input.research,
    agentTools: input.agentTools,
  };
}
