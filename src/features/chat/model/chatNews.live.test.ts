// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lookupChatNews, newsPromptBlock } from "./chatNews";
import { NEWS_SOURCE_RULE, buildChatPrompt } from "./chatPrompt";
import { chatNewsTools } from "./chatTools";
import { textSettings } from "../../../integrations/harness/providers/claude/claudeText";
import { buildClaudeSpawnArgs, buildClaudeUserMessage } from "../../../integrations/harness/providers/claude/claudeProtocol";
import { DEFAULT_MCP_SOURCES, type NewsItem } from "../../plugins/model/mcpSources";

/*
 * A real chat turn for news, by hand (the owner, 2026-11-05: asked for any
 * news, a reply said it had no access). The articles are TrendKia's own,
 * fetched by the app's own backend code (`src-tauri/src/mcp_sources.rs`
 * source_latest; run its live test and keep the lines between CHAT-JSON in a
 * file): they go through this code's lookup, news block and prompt, then to
 * the real model CLI exactly as the chat sends them.
 *
 *   WATCHMAN_LIVE_NEWS_JSON=<that file> npx vitest run src/features/chat/model/chatNews.live.test.ts
 *
 * Skipped without the variable.
 */
const json = process.env.WATCHMAN_LIVE_NEWS_JSON;

describe.skipIf(!json)("a real chat turn for news", () => {
  const articles = (): NewsItem[] => JSON.parse(readFileSync(json!, "utf8")) as NewsItem[];

  async function prompt(harness: "claude" | "codex", message: string): Promise<string> {
    const news = await lookupChatNews({ text: message, sources: DEFAULT_MCP_SOURCES, ask: async () => articles() });
    expect(news?.articles.length, "the backend's articles reach the reply").toBeGreaterThan(0);
    return buildChatPrompt({
      history: [],
      message,
      memory: [],
      agentTools: true,
      newsSource: chatNewsTools({ harness, agentTools: true, sources: DEFAULT_MCP_SOURCES }).length > 0,
      newsBlock: newsPromptBlock(news),
    });
  }

  const claimsNoAccess = /(do not|don't|cannot|can't|unable to|no) (have )?(access|ability)|not able to (access|browse)/i;

  function check(answer: string) {
    console.log(`ANSWER\n${answer}`);
    const links = articles().filter((item) => answer.includes(item.url));
    expect(links.length, "the reply links TrendKia's articles").toBeGreaterThan(0);
    expect(answer).not.toMatch(claimsNoAccess);
  }

  it("Claude, with the chat process's real arguments, answers from TrendKia's articles with links", async () => {
    const message = "any news today?";
    const settings = textSettings("claude-haiku-4-5", undefined, "plan", true, false, DEFAULT_MCP_SOURCES);
    const args = buildClaudeSpawnArgs({
      isolated: true,
      model: settings.launchModel,
      settings: settings.settings,
      maxTurns: settings.maxTurns,
      tools: settings.tools,
      allowedTools: settings.allowedTools,
      mcpServers: settings.mcpServers,
    });
    const input = JSON.stringify(buildClaudeUserMessage({ text: await prompt("claude", message) })) + "\n";
    const run = spawnSync("claude", args, { input, encoding: "utf8", timeout: 170_000 });
    const result = run.stdout
      .split("\n")
      .map((line) => {
        try {
          return JSON.parse(line) as { type?: string; result?: string };
        } catch {
          return {};
        }
      })
      .find((line) => line.type === "result");
    check(result?.result ?? `no result: ${run.stderr}`);
  }, 180_000);

  it("Codex, given the same real prompt, answers from TrendKia's articles with links", async () => {
    const run = spawnSync("codex", ["exec", "--skip-git-repo-check", "-s", "read-only", "-"], {
      input: await prompt("codex", "any news today?"),
      encoding: "utf8",
      timeout: 170_000,
      shell: process.platform === "win32",
    });
    check(run.stdout);
  }, 180_000);
});
