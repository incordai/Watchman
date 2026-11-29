// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetHarnessModelOverlays, setHarnessModels } from "../../sessions/model/models";
import { modelsFromCopilotIds } from "../../../integrations/harness/providers/copilot/copilotProtocol";
import {
  defaultRoleChoice,
  leadAgents,
  leadDefault,
  leadSwitch,
  plannerPick,
  roleAgents,
  roleChoice,
  roleChoices,
  roleDefaultFor,
  saveRoleChoice,
  saveShownLead,
  shownLead,
} from "./orchestratorRoles";

// The orchestrator's roles (the owner, 2026-11-17, docs/Watchman Orchestrator design, question 1): a default model per
// role from the agents the owner has, from `memory-engine.json` `watchman.orchestrator_roles`, and the owner's own
// choice always wins. One setup per lead (the owner, 2026-11-19): each agent that can lead keeps its own.

beforeEach(() => {
  localStorage.clear();
});

describe("orchestrator roles", () => {
  it("Claude only: Opus plans and checks, Sonnet builds, Haiku reads code at low effort (the family aliases the CLI resolves)", () => {
    const roles = roleChoices(["claude"]);
    expect(roles.planner).toEqual({ harness: "claude", model: "opus", effort: "high" });
    expect(roles.builder).toEqual({ harness: "claude", model: "sonnet", effort: "high" });
    expect(roles.reader).toEqual({ harness: "claude", model: "haiku", effort: "low" });
  });

  it("Codex only and agy only: every role on that agent; planning and building at high effort, reading at low", () => {
    for (const harness of ["codex", "antigravity"] as const) {
      const roles = roleChoices([harness]);
      for (const role of ["planner", "builder", "reader"] as const) {
        expect(roles[role]?.harness, `${harness} ${role}`).toBe(harness);
        expect(roles[role]?.effort, `${harness} ${role}`).toBe(role === "reader" ? "low" : "high");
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
    saveRoleChoice(null, "builder", { harness: "codex", model: "gpt-x", effort: "medium" });
    expect(roleChoice("builder", ["claude", "codex"])).toEqual({ harness: "codex", model: "gpt-x", effort: "medium" });
    // Its agent removed: the default for what is installed.
    expect(roleChoice("builder", ["claude"])?.harness).toBe("claude");
    saveRoleChoice(null, "builder", null);
    expect(roleChoice("builder", ["claude", "codex"])?.harness).toBe("claude");
  });

  it("each role can run on the agents the config names for it, and has a default on each", () => {
    // SPEC CHANGED 2026-11-19 by the owner: GitHub Copilot everywhere Claude is, last, so today's defaults stand.
    // SPEC CHANGED 2026-11-20 by the owner: Incode, our own CLI, in every model setting, on its own default model.
    expect(roleAgents("planner")).toEqual(["claude", "codex", "antigravity", "copilot", "incode"]);
    // SPEC CHANGED 2026-11-27 by the owner (the model table): with no service picked and no CLI to follow, Incode's own row,
    // whose efforts are the table's (the builder high).
    expect(roleDefaultFor("builder", "incode")).toEqual({ harness: "incode", model: "", effort: "high" });
    expect(roleDefaultFor("reader", "claude")).toEqual({ harness: "claude", model: "haiku", effort: "low" });
    // SPEC CHANGED 2026-11-20 by the owner: Copilot's default is Auto, with no effort (Copilot refuses one on Auto; MAI by
    // name is refused on an account that reaches it only through Auto).
    expect(roleDefaultFor("reader", "copilot")).toEqual({ harness: "copilot", model: "auto", effort: "" });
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
    localStorage.setItem("watchman.orchestratorRoles", JSON.stringify({ byLead: { claude: { builder: { harness: 7 } } } }));
    expect(roleChoice("builder", ["claude"], "claude")?.model).toBe("sonnet");
  });
});

describe("one setup per lead (the owner, 2026-11-19)", () => {
  const all = ["claude", "codex", "antigravity"] as const;

  it("the agents that can lead are those installed that can plan", () => {
    expect(leadAgents([...all])).toEqual(["claude", "codex", "antigravity"]);
    expect(leadAgents(["codex", "cursor"])).toEqual(["codex"]);
  });

  it("with nothing chosen, each lead's roles start on its own agent, whatever the preferred order says", () => {
    for (const lead of all) {
      const roles = roleChoices([...all], lead);
      for (const role of ["planner", "builder", "reader"] as const) {
        expect(roles[role]?.harness, `${lead} ${role}`).toBe(lead);
        expect(roles[role], `${lead} ${role}`).toEqual(roleDefaultFor(role, lead));
      }
    }
  });

  it("each lead keeps its own choices: setting one leaves the others as they were", () => {
    saveRoleChoice("claude", "reader", { harness: "codex", model: "luna-x", effort: "minimal" });
    saveRoleChoice("codex", "builder", { harness: "antigravity", model: "flash-x", effort: "medium" });
    // A Claude lead hands its reading to Codex, at the effort chosen.
    expect(roleChoice("reader", [...all], "claude")).toEqual({ harness: "codex", model: "luna-x", effort: "minimal" });
    expect(roleChoice("builder", [...all], "claude")).toEqual(roleDefaultFor("builder", "claude"));
    // A Codex lead builds on agy; its reader is still its own default.
    expect(roleChoice("builder", [...all], "codex")).toEqual({ harness: "antigravity", model: "flash-x", effort: "medium" });
    expect(roleChoice("reader", [...all], "codex")).toEqual(roleDefaultFor("reader", "codex"));
    // An agy lead has chosen nothing.
    expect(roleChoices([...all], "antigravity").builder).toEqual(roleDefaultFor("builder", "antigravity"));
    // Reset one lead's role: only it goes back.
    saveRoleChoice("claude", "reader", null);
    expect(roleChoice("reader", [...all], "claude")).toEqual(roleDefaultFor("reader", "claude"));
    expect(roleChoice("builder", [...all], "codex")?.harness).toBe("antigravity");
  });

  it("a cross-company role whose agent is removed falls back to the lead's own default", () => {
    saveRoleChoice("claude", "builder", { harness: "codex", model: "sol-x", effort: "high" });
    expect(roleChoice("builder", ["claude"], "claude")).toEqual(roleDefaultFor("builder", "claude"));
  });

  it("the planner is the lead: it runs on the lead's agent, never another company's", () => {
    saveRoleChoice("claude", "planner", { harness: "claude", model: "opus-x", effort: "max" });
    expect(roleChoice("planner", [...all], "claude")).toEqual({ harness: "claude", model: "opus-x", effort: "max" });
    // The single setup kept before named Codex as the planner: a Claude lead does not take it.
    localStorage.setItem(
      "watchman.orchestratorRoles",
      JSON.stringify({ planner: { harness: "codex", model: "sol-x", effort: "high" } }),
    );
    expect(roleChoice("planner", [...all], "claude")).toEqual(roleDefaultFor("planner", "claude"));
    // With the lead installed, its planner default is always on the lead's own agent.
    for (const lead of all) expect(leadDefault("planner", [...all], lead)?.harness).toBe(lead);
  });

  it("the single setup kept before stands for a lead with none of its own", () => {
    localStorage.setItem("watchman.orchestratorRoles", JSON.stringify({ builder: { harness: "codex", model: "sol-x", effort: "high" } }));
    expect(roleChoice("builder", [...all], "claude")).toEqual({ harness: "codex", model: "sol-x", effort: "high" });
    saveRoleChoice("claude", "builder", { harness: "claude", model: "sonnet-x", effort: "low" });
    expect(roleChoice("builder", [...all], "claude")?.model).toBe("sonnet-x");
    expect(roleChoice("builder", [...all], "antigravity")?.model).toBe("sol-x");
  });

  // The live test, 2026-11-18: the orchestrator turned on in a conversation begun on Sonnet left the project led on
  // Sonnet. A begun conversation keeps its agent but takes the planner's model; a new one takes both.
  it("turning the orchestrator on: the planner's model, keeping a begun conversation's agent", () => {
    const opus = { harness: "claude" as const, model: "opus-cat" };
    expect(leadSwitch(opus, { harness: "claude", model: "sonnet-cat" }, false)).toEqual({ harness: "claude", model: "opus-cat" });
    expect(leadSwitch(opus, { harness: "claude", model: "opus-cat" }, false)).toBeNull();
    expect(leadSwitch(opus, { harness: "codex", model: "sol" }, false)).toBeNull();
    expect(leadSwitch(opus, { harness: "codex", model: "sol" }, true)).toEqual(opus);
    expect(leadSwitch(null, { harness: "claude", model: "sonnet-cat" }, true)).toBeNull();
  });

  it("the planner pick follows the lead the composer has", () => {
    const catalog = (harness: string) =>
      harness === "codex" ? [{ id: "codex-sol", nativeId: "sol-x" }] : harness === "claude" ? [{ id: "claude-opus", nativeId: "opus" }] : [];
    saveRoleChoice("codex", "planner", { harness: "codex", model: "sol-x", effort: "high" });
    expect(plannerPick([...all], catalog as never, "codex")).toEqual({ harness: "codex", model: "codex-sol" });
    expect(plannerPick([...all], catalog as never, "claude")).toEqual({ harness: "claude", model: "claude-opus" });
  });

  // The owner, 2026-11-19: "the orchestrator settings don't save, they go back to the default". The roles were kept
  // (his Mac's store held all three leads' setups); the page opened on Claude's setup every time, so the Codex and
  // Antigravity ones he had set looked lost. The lead picked is kept now, beside the roles.
  it("keeps the lead picked in Settings, and opens on it while it can still lead", () => {
    const leads = ["claude", "codex", "antigravity"] as const;
    expect(shownLead([...leads])).toBe("claude");
    saveShownLead("codex");
    expect(shownLead([...leads])).toBe("codex");
    // Saving a role keeps the lead, and the lead keeps the roles.
    saveRoleChoice("codex", "builder", { harness: "codex", model: "sol-x", effort: "high" });
    expect(shownLead([...leads])).toBe("codex");
    saveShownLead("antigravity");
    expect(roleChoice("builder", [...leads], "codex")).toEqual({ harness: "codex", model: "sol-x", effort: "high" });
    // A lead no longer installed: the first that can lead.
    expect(shownLead(["claude", "codex"])).toBe("claude");
    expect(shownLead([])).toBeNull();
  });
});

// THE ACTIVE CLI LEADS WHEN NONE IS GIVEN (the owner, 2026-11-22): the last CLI picked in any composer is the one every
// background job uses; an orchestration with no lead named starts its roles from that CLI's own row of the config, not from
// the first agent of each role's `prefer` list.
describe("the active CLI as the default lead", () => {
  const all = ["claude", "codex", "antigravity"] as const;

  // Fails if the roles ignore the CLI the owner last picked and start from the first agent of the `prefer` list (Claude).
  it("starts every role from the active CLI's own row when no lead is named", () => {
    localStorage.setItem("watchman.activeCli", "codex");
    expect(leadDefault("planner", [...all])).toEqual(roleDefaultFor("planner", "codex"));
    expect(leadDefault("builder", [...all])).toEqual(roleDefaultFor("builder", "codex"));
    expect(roleChoices([...all]).reader).toEqual(roleDefaultFor("reader", "codex"));
    expect(roleChoices([...all]).planner?.harness).toBe("codex");
  });

  // Fails if a named lead is overridden by the active CLI, or none picked changes what it was.
  it("never overrides a lead that is named, and changes nothing with none picked", () => {
    localStorage.setItem("watchman.activeCli", "codex");
    expect(leadDefault("planner", [...all], "claude")?.harness).toBe("claude");
    localStorage.removeItem("watchman.activeCli");
    expect(leadDefault("planner", [...all])).toEqual(defaultRoleChoice("planner", [...all]));
    // An active CLI that is not installed is not taken.
    localStorage.setItem("watchman.activeCli", "antigravity");
    expect(leadDefault("planner", ["claude", "codex"])).toEqual(defaultRoleChoice("planner", ["claude", "codex"]));
  });
});

// The owner, 2026-11-23: Copilot's Auto is the default only because the owner's account is free; a paid account lists Copilot's
// own models by name, the stronger for the planner and the lighter for the builder and reader, and Auto is used only when the
// account lists none. Fails if a paid account's named model is passed over for Auto, the lighter is given to the planner, or a
// free account (which refuses a named model) is given one.
describe("Copilot's own named models first, its Auto only when the account lists none", () => {
  afterEach(() => resetHarnessModelOverlays());

  it("a list with the named models picks them per role", () => {
    setHarnessModels("copilot", modelsFromCopilotIds(["mai-code-2-flash", "gpt-6.2-sol", "mai-code-2", "mai-code-1"]));
    expect(roleDefaultFor("planner", "copilot")).toEqual({ harness: "copilot", model: "mai-code-2", effort: "high" });
    expect(roleDefaultFor("builder", "copilot")).toEqual({ harness: "copilot", model: "mai-code-2-flash", effort: "high" });
    expect(roleDefaultFor("reader", "copilot")).toEqual({ harness: "copilot", model: "mai-code-2-flash", effort: "low" });
  });

  it("a list with only Auto picks Auto, with no effort", () => {
    setHarnessModels("copilot", modelsFromCopilotIds(["auto"]));
    for (const role of ["planner", "builder", "reader"] as const)
      expect(roleDefaultFor(role, "copilot")).toEqual({ harness: "copilot", model: "auto", effort: "" });
  });

  it("an Incode session on an API route keeps its own API route across all roles even when activeCli is unset", () => {
    setHarnessModels("incode", [
      { id: "incode:claude-code::opus", harness: "incode", name: "Opus", nativeId: "claude-code::opus" },
      { id: "incode:zai::glm-5.3", harness: "incode", name: "GLM-5.3", nativeId: "zai::glm-5.3" },
      { id: "incode:zai::glm-5.3-flash", harness: "incode", name: "GLM-5.3 Flash", nativeId: "zai::glm-5.3-flash" },
    ]);
    const roles = roleChoices(["claude", "incode"], "incode", "incode:zai::glm-5.3");
    expect(roles.planner?.model).toBe("zai::glm-5.3");
    expect(roles.builder?.model).toBe("zai::glm-5.3");
    expect(roles.reader?.model).toBe("zai::glm-5.3-flash");
  });
});
