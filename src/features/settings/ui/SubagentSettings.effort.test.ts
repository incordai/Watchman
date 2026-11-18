// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { AgentModel } from "../../sessions/model/models";
import { subagentEffortOptions } from "./SubagentSettings";

// The owner, 2026-11-03: subagents get an effort (low, medium, high, …) as
// the chosen model offers it.
const model = (id: string, efforts: string[]): AgentModel =>
  ({
    id,
    name: id,
    harness: "claude",
    settings: efforts.length
      ? [{ id: "effort", label: "Effort", kind: "select", value: efforts[0], options: efforts.map((e) => ({ value: e, label: e })) }]
      : [],
  }) as unknown as AgentModel;

describe("subagent effort choices", () => {
  const models = [model("claude:opus", ["low", "medium", "high", "xhigh"]), model("claude:haiku", ["low", "high"])];

  it("offers the chosen model's own levels after the model's default", () => {
    expect(subagentEffortOptions(models, "claude:haiku", "claude:opus", "").map((o) => o.value)).toEqual([
      "default",
      "low",
      "high",
    ]);
  });

  it("uses the provider default model's levels when no model is chosen", () => {
    expect(subagentEffortOptions(models, "", "claude:opus", "").map((o) => o.value)).toEqual([
      "default",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
  });

  it("keeps a saved level the model no longer offers, so it still shows as chosen", () => {
    expect(subagentEffortOptions(models, "claude:haiku", "claude:opus", "xhigh").map((o) => o.value)).toEqual([
      "default",
      "low",
      "high",
      "xhigh",
    ]);
  });

  it("offers only the default for a model with no effort setting", () => {
    expect(subagentEffortOptions([model("claude:x", [])], "claude:x", "claude:x", "").map((o) => o.value)).toEqual(["default"]);
  });
});
