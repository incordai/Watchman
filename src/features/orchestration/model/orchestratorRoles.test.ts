// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { defaultRoleChoice, plannerPick, roleAgents, roleChoice, roleChoices, roleDefaultFor, saveRoleChoice } from "./orchestratorRoles";

// The orchestrator's roles (the owner, 2026-11-17, docs/Watchman Orchestrator design, question 1): a default model per
// role from the agents the owner has, from `memory-engine.json` `watchman.orchestrator_roles`, and the owner's own
// choice always wins.

beforeEach(() => {
  localStorage.clear();
});

describe("orchestrator roles", () => {
  it("Claude only: Opus plans and checks, Sonnet builds, Haiku reads code (the family aliases the CLI resolves)", () => {
    const roles = roleChoices(["claude"]);
    expect(roles.planner).toEqual({ harness: "claude", model: "opus", effort: "high" });
    expect(roles.builder).toEqual({ harness: "claude", model: "sonnet", effort: "high" });
    expect(roles.reader).toEqual({ harness: "claude", model: "haiku", effort: "high" });
  });

  it("Codex only and agy only: every role on that agent, at high effort", () => {
    for (const harness of ["codex", "antigravity"] as const) {
      const roles = roleChoices([harness]);
      for (const role of ["planner", "builder", "reader"] as const) {
        expect(roles[role]?.harness, `${harness} ${role}`).toBe(harness);
        expect(roles[role]?.effort, `${harness} ${role}`).toBe("high");
      }
    }
  });

  it("several agents: each role takes the first of its preferred agents the owner has", () => {
    expect(defaultRoleChoice("planner", ["antigravity", "codex"])?.harness).toBe("codex");
    expect(defaultRoleChoice("builder", ["codex", "claude", "antigravity"])?.harness).toBe("claude");
  });

  it("no agent that can take a role: no role", () => {
    expect(defaultRoleChoice("planner", [])).toBeNull();
    expect(defaultRoleChoice("reader", ["cursor"])).toBeNull();
  });

  it("the owner's choice wins while its agent is installed, and a reset goes back to the default", () => {
    saveRoleChoice("builder", { harness: "codex", model: "gpt-x", effort: "medium" });
    expect(roleChoice("builder", ["claude", "codex"])).toEqual({ harness: "codex", model: "gpt-x", effort: "medium" });
    // Its agent removed: the default for what is installed.
    expect(roleChoice("builder", ["claude"])?.harness).toBe("claude");
    saveRoleChoice("builder", null);
    expect(roleChoice("builder", ["claude", "codex"])?.harness).toBe("claude");
  });

  it("each role can run on the agents the config names for it, and has a default on each", () => {
    expect(roleAgents("planner")).toEqual(["claude", "codex", "antigravity"]);
    expect(roleDefaultFor("reader", "claude")).toEqual({ harness: "claude", model: "haiku", effort: "high" });
    expect(roleDefaultFor("builder", "cursor")).toBeNull();
  });

  // The lead of a new orchestration is the planner role (the owner's design, question 1).
  it("the planner as the lead: its agent and the catalog's id for its model, or nothing the catalog lacks", () => {
    const catalog = (harness: string) =>
      harness === "claude" ? [{ id: "claude-opus-catalog", nativeId: "opus" }, { id: "sonnet" }] : [];
    expect(plannerPick(["claude"], catalog as never)).toEqual({ harness: "claude", model: "claude-opus-catalog" });
    expect(plannerPick(["claude"], (() => []) as never)).toBeNull();
    expect(plannerPick([], catalog as never)).toBeNull();
  });

  it("a stored value it cannot read leaves the defaults standing", () => {
    localStorage.setItem("watchman.orchestratorRoles", "{not json");
    expect(roleChoice("planner", ["claude"])?.model).toBe("opus");
    localStorage.setItem("watchman.orchestratorRoles", JSON.stringify({ planner: { harness: 7 } }));
    expect(roleChoice("planner", ["claude"])?.model).toBe("opus");
  });
});
