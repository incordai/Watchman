// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ calls: [] as Array<[string, unknown]>, answer: { text: "Hello" } as unknown }));
vi.mock("../../../../features/memory/model/memoryEngine", () => ({
  engineJson: vi.fn(async (path: string, init?: { json?: unknown }) => {
    engine.calls.push([path, init?.json]);
    if (path.endsWith("/agents")) return { agents: [] };
    return engine.answer;
  }),
}));

import { shortHeading, type ApiSource } from "../../../../features/settings/model/apiSources";
import { apiAgentAndModel, apiChatModels, runApiTextPrompt } from "./apiText";

/*
 * The API services in Chat without Incode (the owner, 2026-11-27): each service's models under its short name, a reply
 * asked through the engine's direct call with the service and model the value names.
 */

const sources: ApiSource[] = [
  {
    key: "api:zai",
    title: "Z.ai",
    models: [
      { value: "zai::glm-5.3", label: "GLM-5.3" },
      { value: "zai::glm-5.3-flash", label: "GLM-5.3 Flash" },
    ],
  },
  {
    key: "api:openrouter",
    title: "OpenRouter",
    models: [
      { value: "openrouter::v/big", label: "Big" },
      { value: "openrouter::w/free:free", label: "Free (free)", group: "OpenRouter free models" },
      { value: "zai::glm-5.3", label: "GLM-5.3 again" },
      { value: "no-separator", label: "Broken" },
    ],
  },
];

beforeEach(() => {
  engine.calls.length = 0;
  engine.answer = { text: "Hello" };
});

describe("the API services in Chat", () => {
  // Fails if a service's models are not listed under its short name, a duplicate is listed twice, or a value that names
  // no model is offered.
  it("lists each service's models under its own short name, once each", () => {
    const models = apiChatModels(sources);
    expect(models.map((m) => [m.id, m.name, m.provider?.name])).toEqual([
      ["api:zai::glm-5.3", "GLM-5.3", "Z.ai"],
      ["api:zai::glm-5.3-flash", "GLM-5.3 Flash", "Z.ai"],
      ["api:openrouter::v/big", "Big", "OpenRouter"],
      ["api:openrouter::w/free:free", "Free (free)", "OpenRouter free models"],
    ]);
    expect(models.every((m) => m.harness === "api" && m.nativeId === m.id.slice(4))).toBe(true);
    expect(apiAgentAndModel("openrouter::w/free:free")).toEqual({ agent: "openrouter", model: "w/free:free" });
    expect(apiAgentAndModel("zai::")).toBeNull();
  });

  // Fails if a heading keeps "API" or "CLI", or a heading that is only that word is emptied.
  it("names a heading by its main name only", () => {
    expect(shortHeading("Z.ai API")).toBe("Z.ai");
    expect(shortHeading("Codex CLI")).toBe("Codex");
    expect(shortHeading("Manthan")).toBe("Manthan");
    expect(shortHeading("API")).toBe("API");
  });

  // Fails if the reply is not asked of the service and model picked, the system words are sent as a turn, or the
  // reply is not shown.
  it("asks the engine for the picked service and model, the system words apart, and shows the reply", async () => {
    const deltas: string[] = [];
    const text = await runApiTextPrompt({
      cwd: "/chat",
      model: "zai::glm-5.3",
      prompt: "ignored when turns are given",
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi" },
      ],
      onEvent: (event) => {
        if (event.type === "message.delta") deltas.push(event.text);
      },
    });
    expect(text).toBe("Hello");
    expect(deltas).toEqual(["Hello"]);
    expect(engine.calls.at(-1)).toEqual([
      "/v1/memory/agents/incode/chat",
      { agent: "zai", model: "glm-5.3", system: "Be brief.", messages: [{ role: "user", content: "Hi" }], max_tokens: 30_000 },
    ]);
  });

  // Fails if a built prompt is not sent as the one user turn, or an empty answer is shown as a reply.
  it("sends a built prompt as one user turn, and an empty answer is an error", async () => {
    await runApiTextPrompt({ cwd: "/chat", model: "openrouter::v/big", prompt: "Built prompt" });
    expect(engine.calls.at(-1)?.[1]).toEqual({ agent: "openrouter", model: "v/big", messages: [{ role: "user", content: "Built prompt" }], max_tokens: 30_000 });
    engine.answer = { text: "  " };
    await expect(runApiTextPrompt({ cwd: "/chat", model: "openrouter::v/big", prompt: "x" })).rejects.toThrow("answered with nothing");
  });

  // Fails if a pick that names no service is sent anyway.
  it("says to add a key when no service is listed", async () => {
    await expect(runApiTextPrompt({ cwd: "/chat", prompt: "x" })).rejects.toThrow("Settings › Providers › API keys");
  });
});
