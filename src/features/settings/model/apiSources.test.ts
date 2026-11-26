// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../memory/model/memoryEngine", () => ({ engineJson: vi.fn(async () => ({ agents: [] })) }));
import { apiSourcesSnapshot, apiSourceTitle, isApiSource, readApiSources, refreshApiSources, resetApiSources } from "./apiSources";
import { withApiTabs } from "../ui/CliTabs";

const ENGINE_AGENTS = {
  agents: [
    { name: "claude", label: "Claude", installed: true, models: [{ value: "opus", label: "Opus" }] },
    {
      name: "api:z-ai-api",
      label: "Z.ai API",
      installed: true,
      api: true,
      models: [
        { value: "zai::glm-5.3", label: "zai · glm-5.3" },
        { value: "zai::glm-5.3-flash", label: "zai · glm-5.3-flash" },
      ],
    },
    { name: "api:manthan", label: "Manthan", installed: true, api: true, models: [{ value: "incord::smart", label: "incord · smart" }] },
    { name: "not-api", label: "x", api: true, models: [] },
  ],
};

afterEach(() => resetApiSources());

// The owner, 2026-11-26: Z.ai, OpenRouter, the Anthropic API and Manthan get their own tabs for every job, run through Incode.
describe("the API sources beside the CLIs", () => {
  it("reads only the engine's API sources, with their headings and models", () => {
    const sources = readApiSources(ENGINE_AGENTS);
    expect(sources.map((s) => [s.key, s.title, s.models.length])).toEqual([
      ["api:z-ai-api", "Z.ai API", 2],
      ["api:manthan", "Manthan", 1],
    ]);
    expect(readApiSources(null)).toEqual([]);
    expect(isApiSource("api:x")).toBe(true);
    expect(isApiSource("claude")).toBe(false);
  });

  // The owner, 2026-11-27: every model a source offers, the router's free ones under their own heading.
  it("keeps the heading the engine lists a model under", () => {
    const [router] = readApiSources({
      agents: [
        {
          name: "api:openrouter-api",
          label: "OpenRouter API",
          api: true,
          models: [
            { value: "openrouter::v/big", label: "Big" },
            { value: "openrouter::v/small:free", label: "Small (free)", group: "OpenRouter free models" },
          ],
        },
      ],
    });
    expect(router.models).toEqual([
      { value: "openrouter::v/big", label: "Big" },
      { value: "openrouter::v/small:free", label: "Small (free)", group: "OpenRouter free models" },
    ]);
  });

  it("titles a tab by its heading once the engine has listed it", async () => {
    await refreshApiSources(async () => ENGINE_AGENTS);
    expect(apiSourcesSnapshot()).toHaveLength(2);
    expect(apiSourceTitle("api:z-ai-api")).toBe("Z.ai API");
    expect(apiSourceTitle("api:unknown")).toBe("unknown");
  });

  it("keeps what was listed when the engine does not answer", async () => {
    await refreshApiSources(async () => ENGINE_AGENTS);
    await refreshApiSources(async () => {
      throw new Error("engine away");
    });
    expect(apiSourcesSnapshot()).toHaveLength(2);
  });

  it("puts the API tabs after the agents, the Manthan source in Manthan's place, else the waiting Manthan tab", () => {
    const sources = readApiSources(ENGINE_AGENTS);
    expect(withApiTabs(["claude", "codex", "local"], sources)).toEqual(["claude", "codex", "local", "api:z-ai-api", "api:manthan"]);
    expect(withApiTabs(["claude", "local"], [])).toEqual(["claude", "local", "manthan"]);
  });
});
