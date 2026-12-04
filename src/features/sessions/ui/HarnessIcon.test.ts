// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { apiRouteOf, resolveApiCompanyMark } from "./HarnessIcon";

describe("HarnessIcon / resolveApiCompanyMark", () => {
  it("resolves every built-in and pool API provider to its own dedicated logo asset", () => {
    const cases: Array<[string, string, string]> = [
      ["gemini", "color", "gemini"],
      ["api:gemini::gemini-2.5-flash", "color", "gemini"],
      ["google", "color", "gemini"],
      ["openai", "mono", "openai"],
      ["api:openai::gpt-5", "mono", "openai"],
      ["openrouter", "mono", "openrouter"],
      ["zai", "mono", "zai"],
      ["fal", "mono", "fal"],
      ["api:fal::fal-ai/flux-pro", "mono", "fal"],
      ["runware", "color", "runware"],
      ["atlascloud", "color", "atlascloud"],
      ["deepseek", "color", "deepseek"],
      ["qwen", "color", "qwen"],
      ["alibaba", "color", "alibaba"],
      ["xai", "mono", "xai"],
      ["groq", "color", "groq"],
      ["mistral", "color", "mistral"],
      ["together", "color", "together"],
      ["perplexity", "color", "perplexity"],
      ["nvidia", "color", "nvidia"],
      ["ollama", "mono", "ollama"],
      ["cohere", "color", "cohere"],
      ["fireworks", "color", "fireworks"],
      ["huggingface", "color", "huggingface"],
      ["meta", "color", "meta"],
      ["minimax", "color", "minimax"],
      ["moonshot", "mono", "moonshot"],
    ];

    for (const [input, expectedKind, expectedId] of cases) {
      const resolved = resolveApiCompanyMark(input);
      expect(resolved.kind, input).toBe(expectedKind);
      if (resolved.kind === "color" || resolved.kind === "mono") {
        expect(resolved.id, input).toBe(expectedId);
        expect(resolved.src.length, input).toBeGreaterThan(0);
      }
    }
  });

  it("maps Anthropic/Claude, Codex, Antigravity, Copilot, and Manthan to their native harnesses and renders a distinct monogram for unknown future providers", () => {
    expect(resolveApiCompanyMark("anthropic")).toEqual({ kind: "harness", harness: "claude" });
    expect(resolveApiCompanyMark("codex")).toEqual({ kind: "harness", harness: "codex" });
    expect(resolveApiCompanyMark("antigravity")).toEqual({ kind: "harness", harness: "antigravity" });
    expect(resolveApiCompanyMark("manthan")).toEqual({ kind: "harness", harness: "local" });
    expect(resolveApiCompanyMark("api:novacorp::nova-1")).toEqual({
      kind: "monogram",
      letters: "NO",
      id: "novacorp",
    });
    expect(resolveApiCompanyMark("")).toEqual({ kind: "generic" });
    expect(apiRouteOf("api:gemini::gemini-2.5-flash")).toBe("gemini");
  });
});
