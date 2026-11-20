// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// One row for a job's model (JobModelRow.tsx): the owner, 2026-11-19, every company with its model and effort.
import { describe, expect, it } from "vitest";
import { setHarnessModels } from "../../sessions/model/models";
import { jobEffortOptions } from "./JobModelRow";

describe("a job's effort choices", () => {
  it("are the model's own efforts after its default, and keep a saved one the model no longer lists", () => {
    const effort = {
      id: "effort",
      label: "Effort",
      kind: "select" as const,
      value: "medium",
      options: [
        { value: "low", label: "Low" },
        { value: "high", label: "High" },
      ],
    };
    setHarnessModels("copilot", [{ id: "copilot:test-model", harness: "copilot", name: "Test", nativeId: "test-model", settings: [effort] }]);
    expect(jobEffortOptions("copilot", "copilot:test-model", "").map((o) => o.value)).toEqual(["default", "low", "high"]);
    expect(jobEffortOptions("copilot", "copilot:test-model", "max").map((o) => o.value)).toEqual(["default", "low", "high", "max"]);
    // A model with no effort of its own, or none chosen: only the model's default.
    expect(jobEffortOptions("copilot", "", "").map((o) => o.value)).toEqual(["default"]);
  });
});
