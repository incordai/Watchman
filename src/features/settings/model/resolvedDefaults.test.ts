// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AgentModel } from "../../sessions/model/models";
import { jobEffortOptions } from "../ui/JobModelRow";
import { subagentEffortOptions } from "../ui/SubagentSettings";
import { resolvedEffortLabel, resolvedModelName } from "./resolvedDefaults";

/*
 * NO PICKER SHOWS THE WORD "DEFAULT" FOR A MODEL OR AN EFFORT (the owner, 2026-11-21, binding): each shows what the default
 * is, by name. Each test names what fails it.
 */

const effort = {
  id: "effort",
  kind: "select",
  label: "Effort",
  value: "high",
  options: [
    { value: "low", label: "Low" },
    { value: "high", label: "High" },
  ],
};
const opus = { id: "claude-opus", nativeId: "opus", name: "Opus", harness: "claude", settings: [effort] } as unknown as AgentModel;
const sonnet = { id: "claude-sonnet", nativeId: "sonnet", name: "Sonnet", harness: "claude" } as unknown as AgentModel;

describe("what a default resolves to", () => {
  // Fails if the model a role or job runs on by default is shown as anything but its name.
  it("names the model: the preferred one, else the first of the list, else the words given", () => {
    expect(resolvedModelName([sonnet, opus], "opus", "x")).toBe("Opus");
    expect(resolvedModelName([sonnet, opus], "claude-opus", "x")).toBe("Opus");
    expect(resolvedModelName([sonnet, opus], "", "x")).toBe("Sonnet");
    // SPEC CHANGED 2026-11-27 by the owner: a named default the list does not hold is said by its own name, never as
    // another model of the list (Z.ai picked, the planner showed Opus); words only when nothing is named or listed.
    expect(resolvedModelName([], "opus", "Auto")).toBe("opus");
    expect(resolvedModelName([sonnet], "zai::glm-5.3", "Auto")).toBe("glm-5.3");
    expect(resolvedModelName([], "", "Auto")).toBe("Auto");
  });

  // Fails if the effort the model runs at by default is shown as "Model default" or blank.
  it("names the effort: the model's current level, else its first, else the words given", () => {
    expect(resolvedEffortLabel(opus)).toBe("High");
    expect(resolvedEffortLabel(sonnet)).toBe("Standard");
    expect(resolvedEffortLabel(undefined)).toBe("Standard");
  });

  // Fails if either effort picker's first option still says "default".
  it("is what the effort pickers list first, never the word default", () => {
    const [named] = subagentEffortOptions([opus], "opus", "", "");
    expect(named).toEqual({ value: "default", label: "High" });
    const [unnamed] = subagentEffortOptions([sonnet], "sonnet", "", "");
    expect(unnamed?.label).toBe("Standard");
    // A model the catalog has not loaded yet: still not the word default.
    expect(jobEffortOptions("claude", "not-listed", "")[0]?.label).toBe("Standard");
  });
});

describe("no picker's source spells the word Default as a model or effort", () => {
  // Fails if a model or effort picker of Settings gets its "Default ..." option label back.
  it.each([
    "../ui/AgentModelsSettings.tsx",
    "../ui/OrchestratorRolesSettings.tsx",
    "../ui/SubagentSettings.tsx",
    "../ui/JobModelRow.tsx",
    "../ui/BtwSettings.tsx",
    "../ui/ResearchSettings.tsx",
    "../../../integrations/harness/providers/pi/piSeed.ts",
    "../../../integrations/harness/providers/omp/ompSeed.ts",
  ])("%s", (file) => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const labels = [...source.matchAll(/(?:label|name):\s*["'`]([^"'`]*)["'`]/g)].map((match) => match[1] ?? "");
    expect(labels.filter((label) => /default/i.test(label))).toEqual([]);
  });
});
