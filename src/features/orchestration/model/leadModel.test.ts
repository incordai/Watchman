// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { leadModelFor, leadSwitchFor } from "./orchestrationCatalog";
import { saveRoleChoice } from "./orchestratorRoles";

/*
 * THE LEAD RUNS ON THE PLANNER ROLE'S MODEL (the owner, 2026-11-21: the orchestrator ran on Sonnet). The Orchestrator is
 * every session's default now, so it is never turned on and the composer's own switch never ran: the lead took the
 * model the composer held. `leadSwitchFor` is what `useSubmitSession.ts` and the session pane ask. Each test names what
 * fails it.
 */

const effort = { id: "effort", kind: "select", label: "Effort", value: "medium", options: [{ value: "high", label: "High" }, { value: "medium", label: "Medium" }] };
const catalog = (harness: string) =>
  harness === "claude"
    ? [
        { id: "claude-opus-4", nativeId: "opus", name: "Opus 4", settings: [effort] },
        { id: "claude-sonnet-4", nativeId: "sonnet", name: "Sonnet 4", settings: [effort] },
      ]
    : harness === "codex"
      ? [{ id: "gpt-sol", nativeId: "sol", name: "Sol" }]
      : [];

beforeEach(() => {
  localStorage.clear();
});

describe("the lead's model", () => {
  // Fails if a Claude session that holds Sonnet leads on Sonnet: the shipped planner default is Opus at high effort.
  it("is the planner role's model, Opus at high effort for Claude, whatever the session holds", () => {
    const lead = leadSwitchFor({ harness: "claude", model: "claude-sonnet-4", modelSettings: { effort: "medium" } }, ["claude"], catalog as never);
    expect(lead).toEqual({ model: "claude-opus-4", name: "Opus 4", modelSettings: { effort: "high" } });
  });

  // Fails if a session already on the planner's model and effort is switched again, or told to.
  it("is no switch when the session already runs on it", () => {
    expect(leadSwitchFor({ harness: "claude", model: "claude-opus-4", modelSettings: { effort: "high" } }, ["claude"], catalog as never)).toBeNull();
  });

  // Fails if the owner's own planner choice in Settings does not win over the shipped default.
  it("is the owner's choice in Settings when there is one", () => {
    saveRoleChoice("claude", "planner", { harness: "claude", model: "sonnet", effort: "medium" });
    const lead = leadSwitchFor({ harness: "claude", model: "claude-opus-4", modelSettings: { effort: "high" } }, ["claude"], catalog as never);
    expect(lead?.model).toBe("claude-sonnet-4");
    expect(lead?.modelSettings).toEqual({ effort: "medium" });
  });

  // Fails if a lead on one agent is moved to another agent's model (that would hand its conversation over), or if each
  // agent that can lead does not take its own planner row.
  it("keeps the lead's own agent, each with its own planner row", () => {
    expect(leadModelFor("claude", ["claude", "codex"], catalog as never)?.harness).toBe("claude");
    // The owner's planner for Claude kept on another agent is not taken: the planner IS the lead.
    saveRoleChoice("claude", "planner", { harness: "codex", model: "sol", effort: "" });
    expect(leadModelFor("claude", ["claude", "codex"], catalog as never)?.harness).toBe("claude");
    // Codex's planner is the newest Sol of ITS live list: with none loaded there is none to switch to, never Claude's.
    expect(leadModelFor("codex", ["claude", "codex"], catalog as never)).toBeNull();
  });

  // Fails if a lead whose agent's catalog lacks the planner's model (not yet loaded, not installed) is given an unknown id.
  it("is nothing where the catalog lists no such model, or the agent is not installed", () => {
    expect(leadSwitchFor({ harness: "claude", model: "x" }, ["claude"], (() => []) as never)).toBeNull();
    expect(leadSwitchFor({ harness: "claude", model: "x" }, [], catalog as never)).toBeNull();
    expect(leadSwitchFor({ harness: "cursor", model: "x" }, ["cursor"], catalog as never)).toBeNull();
  });
});
