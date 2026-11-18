// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: vi.fn((id: string) => id === "codex" || id === "claude"),
  probeHarnessAvailability: vi.fn(async () => {}),
}));
vi.mock("../../../integrations/harness/core/registry", () => ({
  refreshHarnessCatalogs: vi.fn(async () => {}),
}));
vi.mock("../../settings/model/subagentLimit", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../settings/model/subagentLimit")>();
  return { ...real, fetchSubagentLimit: vi.fn(async () => real.SUBAGENT_LIMIT_DEFAULT) };
});
import { fetchSubagentLimit } from "../../settings/model/subagentLimit";
import { discoverOrchestrationSettings } from "./orchestrationCatalog";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { resetHarnessModelOverlays, setHarnessModels } from "../../sessions/model/models";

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
