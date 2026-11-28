// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { AgentModel } from "../../sessions/model/models";
import { apiLevelModel, companyOf, incodeRunsOn, levelEffort, modelForSpec } from "./apiServiceTiers";

/*
 * The owner's model table (2026-11-27): every company's model at four levels, read for any API service by the company it
 * runs. Fails if a service is read as the wrong company, a level names another model than the plainest newest of its
 * words, a router's level comes from another company, or a level's reasoning is not the table's.
 */

const incode = (ids: string[]): AgentModel[] =>
  ids.map((value) => ({ id: `incode:${value}`, nativeId: value, name: value, harness: "incode" }));

describe("the owner's model table", () => {
  it("reads each service as its company, a router by the company its model names", () => {
    expect(companyOf("anthropic")).toBe("anthropic");
    expect(companyOf("zai-api")).toBe("zai");
    expect(companyOf("openrouter", "openrouter::z-ai/glm-5.3")).toBe("zai");
    expect(companyOf("openrouter", "openrouter::anthropic/claude-sonnet-5.5")).toBe("anthropic");
    expect(companyOf("openrouter", "openrouter::unknown/model")).toBeNull();
    // Runware names the company before a colon.
    expect(companyOf("runware", "runware::zai:glm@5.3")).toBe("zai");
    expect(companyOf("atlascloud", "atlascloud::anthropic/claude-sonnet-5.5")).toBe("anthropic");
    expect(companyOf("deepseek")).toBe("deepseek");
    expect(companyOf("dashscope")).toBe("alibaba");
    expect(companyOf("kimi-api")).toBe("moonshot");
    expect(companyOf("together", "together::deepseek-ai/deepseek-pro")).toBe("deepseek");
    expect(companyOf("custom-gateway", "custom-gateway::deepseek/deepseek-chat")).toBe("deepseek");
    expect(companyOf("nowhere")).toBeNull();
  });

  it("keeps every tier on DeepSeek, Z.ai, Qwen, or Kimi when that company is selected", () => {
    const deepseekDirect = incode(["deepseek::deepseek-reasoner", "deepseek::deepseek-chat", "anthropic::claude-opus-5-5"]);
    expect(apiLevelModel("deepseek", "auditor", "deepseek::deepseek-chat", deepseekDirect)).toBe("deepseek::deepseek-reasoner");
    expect(apiLevelModel("deepseek", "coder", "deepseek::deepseek-reasoner", deepseekDirect)).toBe("deepseek::deepseek-chat");
    expect(apiLevelModel("deepseek", "reader", "deepseek::deepseek-reasoner", deepseekDirect)).toBe("deepseek::deepseek-chat");
    expect(apiLevelModel("deepseek", "background", "deepseek::deepseek-reasoner", deepseekDirect)).toBe("deepseek::deepseek-chat");
  });

  it("names the plainest newest model of a level's words", () => {
    const models = incode(["zai::glm-5.1", "zai::glm-5.3", "zai::glm-5.3-prime", "zai::glm-5.3-flash", "zai::glm-5.3-flashx"]);
    expect(modelForSpec("newest:glm", models)?.nativeId).toBe("zai::glm-5.3");
    expect(modelForSpec("newest:glm prime", models)?.nativeId).toBe("zai::glm-5.3-prime");
    expect(modelForSpec("newest:glm flash", models)?.nativeId).toBe("zai::glm-5.3-flash");
    expect(modelForSpec("newest:glm flashx", models)?.nativeId).toBe("zai::glm-5.3-flashx");
    expect(modelForSpec("glm-5.1", models)?.nativeId).toBe("zai::glm-5.1");
    expect(modelForSpec("newest:opus", models)).toBeNull();
  });

  it("gives each level of a service its model, on a router only of the company picked there", () => {
    const anthropic = incode(["anthropic::claude-opus-5-5", "anthropic::claude-sonnet-5-5", "anthropic::claude-haiku-5-5"]);
    expect(apiLevelModel("anthropic", "auditor", "", anthropic)).toBe("anthropic::claude-opus-5-5");
    expect(apiLevelModel("anthropic", "coder", "", anthropic)).toBe("anthropic::claude-sonnet-5-5");
    expect(apiLevelModel("anthropic", "reader", "", anthropic)).toBe("anthropic::claude-haiku-5-5");
    expect(apiLevelModel("anthropic", "background", "", anthropic)).toBe("anthropic::claude-haiku-5-5");
    const router = incode(["openrouter::anthropic/claude-sonnet-5.5", "openrouter::other/sonnet-9", "openrouter::anthropic/claude-opus-5.5"]);
    expect(apiLevelModel("openrouter", "coder", "openrouter::anthropic/claude-opus-5.5", router)).toBe(
      "openrouter::anthropic/claude-sonnet-5.5",
    );
  });

  // The owner, 2026-11-27: Z.ai picked, the planner said Opus. Fails if a level the service lacks takes another company.
  it("steps to another level of the same service, never to another company, when a level is not listed", () => {
    const zai = incode(["zai::glm-5.3", "zai::glm-5.3-flash", "anthropic::claude-opus-5-5"]);
    expect(apiLevelModel("zai", "auditor", "zai::glm-5.3", zai), "no Prime listed: the coder model").toBe("zai::glm-5.3");
    expect(apiLevelModel("zai", "background", "zai::glm-5.3", zai)).toBe("zai::glm-5.3-flash");
    expect(apiLevelModel("zai", "auditor", "zai::glm-5.3", incode(["anthropic::claude-opus-5-5"])), "nothing of Z.ai listed: the pick").toBe(
      "zai::glm-5.3",
    );
  });

  it("runs each level at the table's reasoning", () => {
    const offered = ["low", "medium", "high", "max"];
    expect(levelEffort("auditor", offered)).toBe("max");
    expect(levelEffort("coder", offered)).toBe("high");
    expect(levelEffort("reader", offered)).toBe("low");
    expect(levelEffort("background", offered)).toBe("low");
    expect(levelEffort("coder", [])).toBe("");
  });

  it("knows where Incode runs: the API service picked, else the CLI it follows", () => {
    expect(incodeRunsOn("incode", "zai::glm-5.3", () => true)).toEqual({ route: "zai", cli: null, picked: "zai::glm-5.3" });
    expect(incodeRunsOn("incode", "claude-code::opus", () => true)).toMatchObject({ route: "claude-code", cli: "claude" });
    expect(incodeRunsOn("codex", null, () => true)).toMatchObject({ route: "codex", cli: "codex" });
    expect(incodeRunsOn("incode", null, () => false, () => "")).toBeNull();
  });

  // The owner, 2026-11-27: "a user with only Z.ai, use Z.ai". Fails if an owner with no CLI and one key runs on nothing,
  // or the key's service overrides a CLI Incode follows.
  it("runs on the first service with a key when there is no CLI and no pick", () => {
    expect(incodeRunsOn(null, null, () => false, () => "zai::glm-5.3")).toEqual({ route: "zai", cli: null, picked: "zai::glm-5.3" });
    expect(incodeRunsOn("codex", null, () => true, () => "zai::glm-5.3")).toMatchObject({ cli: "codex" });
  });
});
