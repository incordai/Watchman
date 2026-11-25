// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: vi.fn((id: string) => id === "codex" || id === "claude"),
  probeHarnessAvailability: vi.fn(async () => {}),
}));
vi.mock("../../../integrations/harness/core/registry", () => ({
  refreshHarnessCatalogs: vi.fn(async () => {}),
  workRefusalOf: vi.fn(async () => null),
}));
vi.mock("../../settings/model/subagentLimit", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../settings/model/subagentLimit")>();
  return { ...real, fetchSubagentLimit: vi.fn(async () => real.SUBAGENT_LIMIT_DEFAULT) };
});
vi.mock("./sandboxSetup", () => ({ offerSandboxSetup: vi.fn(async () => false) }));
import { fetchSubagentLimit } from "../../settings/model/subagentLimit";
import { discoverOrchestrationSettings, markNearLimit } from "./orchestrationCatalog";
import { offerSandboxSetup } from "./sandboxSetup";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs, workRefusalOf } from "../../../integrations/harness/core/registry";
import { resetHarnessModelOverlays, setHarnessModels } from "../../sessions/model/models";

// The owner, 2026-11-25: in a Supervised session agy (on its CLI) only leads and plans; its editing tasks go to a
// provider that can ask. Any provider whose adapter refuses a working turn in the mode is left out of the workers.
describe("workers only on providers that run a working turn in the session's mode", () => {
  it("leaves a provider that refuses this mode out of the workers, and keeps it in a mode it runs", async () => {
    vi.mocked(isHarnessAvailable).mockImplementation((id) => id === "codex" || id === "antigravity");
    setHarnessModels("antigravity", [{ id: "antigravity:neon", harness: "antigravity", name: "Neon" }]);
    setHarnessModels("codex", [{ id: "codex:sol", harness: "codex", name: "Sol" }]);
    vi.mocked(workRefusalOf).mockImplementation(async (h, mode) =>
      h === "antigravity" && mode === "supervised" ? "cannot ask before it edits" : null,
    );
    const supervised = await discoverOrchestrationSettings("antigravity", "supervised");
    expect(supervised.choices.map((c) => c.harness)).toEqual(["codex"]);
    const full = await discoverOrchestrationSettings("antigravity", "full-access");
    expect(full.choices.map((c) => c.harness).sort()).toEqual(["antigravity", "codex"]);
    vi.mocked(workRefusalOf).mockImplementation(async () => null);
  });

  // The owner, 2026-11-25: the first time agy is left out for want of the sandbox, Watchman offers to set it up; set
  // up, agy works confined to its worktree; declined, it stays out of the workers.
  it("offers the sandbox when agy is refused, and keeps agy as a worker once the sandbox is ready", async () => {
    vi.mocked(isHarnessAvailable).mockImplementation((id) => id === "codex" || id === "antigravity");
    setHarnessModels("antigravity", [{ id: "antigravity:neon", harness: "antigravity", name: "Neon" }]);
    setHarnessModels("codex", [{ id: "codex:sol", harness: "codex", name: "Sol" }]);
    let poolReady = false;
    vi.mocked(workRefusalOf).mockImplementation(async (h, mode) =>
      h === "antigravity" && mode === "supervised" && !poolReady ? "cannot ask before it edits" : null,
    );
    vi.mocked(offerSandboxSetup).mockImplementationOnce(async () => {
      poolReady = true;
      return true;
    });
    const ready = await discoverOrchestrationSettings("antigravity", "supervised");
    expect(offerSandboxSetup).toHaveBeenCalledTimes(1);
    expect(ready.choices.map((c) => c.harness).sort()).toEqual(["antigravity", "codex"]);
    vi.mocked(workRefusalOf).mockImplementation(async () => null);
  });

  it("leaves agy out when the sandbox setup is declined, and never offers it when agy is not refused", async () => {
    vi.mocked(isHarnessAvailable).mockImplementation((id) => id === "codex" || id === "antigravity");
    setHarnessModels("antigravity", [{ id: "antigravity:neon", harness: "antigravity", name: "Neon" }]);
    setHarnessModels("codex", [{ id: "codex:sol", harness: "codex", name: "Sol" }]);
    vi.mocked(offerSandboxSetup).mockClear();
    vi.mocked(workRefusalOf).mockImplementation(async (h, mode) =>
      h === "antigravity" && mode === "supervised" ? "cannot ask before it edits" : null,
    );
    const declined = await discoverOrchestrationSettings("antigravity", "supervised");
    expect(declined.choices.map((c) => c.harness)).toEqual(["codex"]);
    expect(offerSandboxSetup).toHaveBeenCalledTimes(1);
    await discoverOrchestrationSettings("antigravity", "full-access");
    expect(offerSandboxSetup).toHaveBeenCalledTimes(1);
    vi.mocked(workRefusalOf).mockImplementation(async () => null);
  });
});

afterEach(() => {
  resetHarnessModelOverlays();
  vi.clearAllMocks();
  vi.mocked(isHarnessAvailable).mockImplementation(
    (id) => id === "codex" || id === "claude",
  );
});

// Gap 6 of orchestration-check.md: one worker cap, the owner's `subagents.max_running`.
describe("the card's workers follow the owner's sub-agent limit", () => {
  it("starts the card at the owner's limit, and offers no more than it", async () => {
    vi.mocked(fetchSubagentLimit).mockResolvedValueOnce({ value: 3, min: 1, max: 3, fallback: 2 });
    const settings = await discoverOrchestrationSettings();
    expect(settings.maxWorkers).toBe(3);
    expect(settings.workerLimit).toBe(3);
  });

  it("uses the default of 2 when the engine cannot say", async () => {
    vi.mocked(fetchSubagentLimit).mockRejectedValueOnce(new Error("engine away"));
    const settings = await discoverOrchestrationSettings();
    expect(settings.maxWorkers).toBe(2);
    expect(settings.workerLimit).toBe(2);
  });
});

describe("automatic orchestration catalog", () => {
  it("discovers every installed harness and reads its refreshed models without a user-selected pool", async () => {
    vi.mocked(refreshHarnessCatalogs).mockImplementationOnce(async () => {
      setHarnessModels("codex", [
        { id: "codex:live", harness: "codex", name: "Live Codex" },
      ]);
    });
    const settings = await discoverOrchestrationSettings();
    expect(probeHarnessAvailability).toHaveBeenCalledOnce();
    expect(refreshHarnessCatalogs).toHaveBeenCalledWith(["claude", "codex"]);
    expect(settings.choices).toContainEqual({
      harness: "codex",
      model: "codex:live",
      name: "Live Codex",
    });
    expect(settings.choices.some((choice) => choice.harness === "claude")).toBe(
      true,
    );
    expect(settings.choices.some((choice) => choice.harness === "cursor")).toBe(
      false,
    );
    expect(settings.maxWorkers).toBe(2);
  });
  it("does not truncate catalogs at the former manual-selection limit", async () => {
    setHarnessModels(
      "codex",
      Array.from({ length: 80 }, (_, i) => ({
        id: `codex:${i}`,
        harness: "codex",
        name: `Model ${i}`,
      })),
    );
    const settings = await discoverOrchestrationSettings();
    expect(
      settings.choices.filter((choice) => choice.harness === "codex"),
    ).toHaveLength(80);
  });
  it("fails planning clearly when no harness is available", async () => {
    vi.mocked(isHarnessAvailable).mockReturnValue(false);
    await expect(discoverOrchestrationSettings()).rejects.toThrow(
      "No worker models are available",
    );
  });
});

// The owner, 2026-11-19: the card carries the roles of the lead's own setup, each with its effort, so a worker runs on
// the model and at the effort chosen for its role, on whichever company's agent.
describe("the card carries the lead's own roles with their effort", () => {
  it("a Codex lead's reader on Claude goes on the card with its effort; a Claude lead's setup is its own", async () => {
    localStorage.clear();
    // Each model's effort as its CLI names it: Claude's `effort`, Codex's `reasoningEffort`.
    const effort = (id: string, levels: string[]) => [
      { id, kind: "select" as const, label: "Effort", value: levels[0], options: levels.map((value) => ({ value, label: value })) },
    ];
    setHarnessModels("claude", [
      { id: "claude-haiku-cat", nativeId: "haiku", name: "Haiku", settings: effort("effort", ["low", "medium", "high"]) },
      { id: "claude-sonnet-cat", nativeId: "sonnet", name: "Sonnet", settings: effort("effort", ["low", "high", "max"]) },
    ]);
    setHarnessModels("codex", [
      { id: "codex-sol-cat", nativeId: "sol-x", name: "Sol", settings: effort("reasoningEffort", ["low", "high", "xhigh"]) },
    ]);
    const { saveRoleChoice } = await import("./orchestratorRoles");
    saveRoleChoice("codex", "reader", { harness: "claude", model: "haiku", effort: "medium" });
    saveRoleChoice("codex", "builder", { harness: "codex", model: "sol-x", effort: "xhigh" });
    const codexLed = await discoverOrchestrationSettings("codex");
    // A Codex lead reads on Claude, at the effort chosen, under Claude's own setting.
    expect(codexLed.roles?.reader).toEqual({
      harness: "claude",
      model: "claude-haiku-cat",
      name: "Haiku",
      effort: "medium",
      modelSettings: { effort: "medium" },
    });
    expect(codexLed.roles?.builder).toEqual({
      harness: "codex",
      model: "codex-sol-cat",
      name: "Sol",
      effort: "xhigh",
      modelSettings: { reasoningEffort: "xhigh" },
    });
    const claudeLed = await discoverOrchestrationSettings("claude");
    expect(claudeLed.roles?.builder).toEqual({
      harness: "claude",
      model: "claude-sonnet-cat",
      name: "Sonnet",
      effort: "high",
      modelSettings: { effort: "high" },
    });
    expect(claudeLed.roles?.reader?.modelSettings).toEqual({ effort: "low" });
    localStorage.clear();
  });
});

// The owner, 2026-11-23: never a provider near its usage limit. Fails if a model at the limit's edge is not marked (the
// lead could give it a task), or one with room, or with no usage data, is marked and so never planned with.
describe("a model near its usage limit is marked for the engine", () => {
  it("marks a model with 1% or less left, and none with room or no reading", () => {
    const left: Record<string, number | null> = { "codex:mid": 0.5, "claude:grand": 40, "antigravity:hydro": null, "codex:edge": 1 };
    const marked = markNearLimit(
      [
        { harness: "codex" as const, model: "codex:mid", name: "Mid" },
        { harness: "claude" as const, model: "claude:grand", name: "Grand" },
        { harness: "antigravity" as const, model: "antigravity:hydro", name: "Hydro" },
        { harness: "codex" as const, model: "codex:edge", name: "Edge" },
      ],
      (_harness, model) => left[model] ?? null,
    );
    expect(marked.map((c) => c.nearLimit === true)).toEqual([true, false, false, true]);
    expect(marked[1]).toEqual({ harness: "claude", model: "claude:grand", name: "Grand" });
  });
});
