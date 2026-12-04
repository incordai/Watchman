// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { incodeAssistantPermission, incodeSpawnArgs, incodeSupportsAgent } from "./incodeProtocol";
import { apiChatModels } from "../api/apiText";
import { readApiSources } from "../../../../features/settings/model/apiSources";

const OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

function ask(title: string, rawInput: Record<string, unknown> = {}) {
  return incodeAssistantPermission({
    toolCall: { title, rawInput },
    options: OPTIONS,
  });
}

describe("incodeAssistantPermission", () => {
  it("supports prompt mode in incodeSpawnArgs", () => {
    expect(incodeSpawnArgs("prompt")).toEqual(["--acp", "-p", "prompt"]);
  });

  it("allows safe read, web, memory, and pooled personal/whiteboard/inbrowse/trendkia plugin tools", () => {
    expect(ask("PluginTools personal — list tools", { server: "personal" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(ask("PluginCall — run personal tool", { tool: "personal.check_email" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(ask("PluginCall — draw math", { tool: "whiteboard.draw_math" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(ask("PluginCall — browse", { tool: "inbrowse.navigate" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(ask("PluginCall — news", { tool: "trendkia.search_articles" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(ask("PluginCall — studio media", { tool: "studio.studio_generate" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(ask("WebSearch — search web", { query: "rust" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(ask("remember — save note", { content: "likes Rust" })).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
  });

  it("strictly denies destructive shell, file-edit, git, subagent, and unapproved plugin calls", () => {
    expect(ask("Bash rm -rf / — run shell", { command: "rm -rf /" })).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(ask("Write foo.ts — write file", { file_path: "foo.ts" })).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(ask("Edit foo.ts — edit file", { file_path: "foo.ts" })).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(ask("ApplyPatch — patch", {})).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(ask("Agent — spawn subagent", {})).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(ask("PluginCall — computer use click", { tool: "computer_use.click" })).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
    expect(ask("PluginCall — unknown server", { tool: "evil.exec" })).toEqual({
      outcome: { outcome: "selected", optionId: "reject" },
    });
  });

  it("verifies Incode advertises the requested API provider before running, and auto-discovers Gemini, Fal, and future API providers", () => {
    const advertised = [
      {
        id: "agent",
        currentValue: "zai",
        values: [
          { value: "zai", label: "Z.ai" },
          { value: "openrouter", label: "OpenRouter" },
        ],
      },
    ];
    expect(incodeSupportsAgent(advertised, "zai")).toBe(true);
    expect(incodeSupportsAgent(advertised, "gemini")).toBe(false);
    expect(incodeSupportsAgent(advertised, "fal")).toBe(false);
    expect(incodeSupportsAgent(advertised, "future-custom-provider")).toBe(false);

    // Every provider returned with `api: true` by Inmem is automatically available in Chat with zero hardcoding.
    const parsedSources = readApiSources({
      agents: [
        {
          name: "api:gemini",
          label: "Google Gemini API",
          api: true,
          models: [{ value: "gemini::gemini-2.5-flash", label: "Gemini 2.5 Flash" }],
        },
        {
          name: "api:fal",
          label: "Fal.ai",
          api: true,
          models: [{ value: "fal::google/gemini-2.5-flash", label: "Gemini 2.5 Flash (Fal Router)" }],
        },
        {
          name: "api:future_llm",
          label: "Future Provider API",
          api: true,
          models: [{ value: "future_llm::v1", label: "Future v1" }],
        },
      ],
    });
    const chatModels = apiChatModels(parsedSources);
    expect(chatModels.map((m) => [m.id, m.harness, m.provider?.name])).toEqual([
      ["api:gemini::gemini-2.5-flash", "api", "Google Gemini"],
      ["api:fal::google/gemini-2.5-flash", "api", "Fal.ai"],
      ["api:future_llm::v1", "api", "Future Provider"],
    ]);
  });
});
