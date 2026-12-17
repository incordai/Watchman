// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: vi.fn((id: string) => id === "codex" || id === "claude"),
  probeHarnessAvailability: vi.fn(async () => {}),
  harnessUnavailableHint: vi.fn((id: string) => `${id} is not installed`),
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
vi.mock("../../providers/model/rateLimitsCache", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../providers/model/rateLimitsCache")>();
  return {
    ...real,
    loadRateLimits: vi.fn(async (provider: Parameters<typeof real.getCachedRateLimits>[0], accountId?: string) =>
      real.getCachedRateLimits(provider, accountId),
    ),
  };
});
vi.mock("../../providers/model/incordCredits", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../providers/model/incordCredits")>();
  return {
    ...real,
    refreshApiCredits: vi.fn(async () => {}),
    refreshIncordCredits: vi.fn(async () => {}),
  };
});
import { fetchSubagentLimit } from "../../settings/model/subagentLimit";
import { discoverOrchestrationSettings, filterSelectableOrchestrationModels, markNearLimit } from "./orchestrationCatalog";
import { offerSandboxSetup } from "./sandboxSetup";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs, workRefusalOf } from "../../../integrations/harness/core/registry";
import { resetHarnessModelOverlays, setHarnessModels } from "../../sessions/model/models";
import { unavailableRateLimits } from "../../providers/model/rateLimits";
import { clearCachedRateLimits, setCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { clearHarnessStandingForTest, markHarnessOut } from "../../providers/model/cliFallback";
import { saveProviderAccount } from "../../providers/model/providerAccounts";
import {
  clearOrchRunAccountSlots,
  clearSlotProviderAccountId,
  explicitSlotProviderAccountId,
  orchRoleAccountSlotKey,
  orchTaskAccountSlotKey,
  setSlotProviderAccountId,
} from "../../providers/model/slotAccounts";
import { bestAccountIdForHarness } from "../../../app/hooks/useCliFallback";
import { noteApiRouteError, refreshApiCredits, resetIncordCreditsForTest } from "../../providers/model/incordCredits";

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
  clearCachedRateLimits();
  clearHarnessStandingForTest();
  resetIncordCreditsForTest();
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

// The owner, 2026-12-01: never add logged-out, unavailable, credit-depleted, or limit-reached models to the orchestrator.
describe("logged-out, depleted, and limit-reached models are excluded from orchestration", () => {
  it("drops logged-out Claude CLI, Incode-driven Claude CLI, and $0-credit API routes from choices and roles", async () => {
    localStorage.clear();
    vi.mocked(isHarnessAvailable).mockImplementation((id) => id === "claude" || id === "codex" || id === "incode");
    setHarnessModels("claude", [
      { id: "claude:haiku", nativeId: "haiku", harness: "claude", name: "Haiku 5.5" },
      { id: "claude:sonnet", nativeId: "sonnet", harness: "claude", name: "Sonnet 5.5" },
    ]);
    setHarnessModels("codex", [
      { id: "codex:gpt-6.2-sol", nativeId: "gpt-6.2-sol", harness: "codex", name: "GPT-6.2-Sol" },
    ]);
    setHarnessModels("incode", [
      { id: "incode:claude-code::haiku", nativeId: "claude-code::haiku", harness: "incode", name: "Haiku 5.5" },
      { id: "incode:anthropic::claude-haiku-5-5", nativeId: "anthropic::claude-haiku-5-5", harness: "incode", name: "Haiku 5.5" },
      { id: "incode:openrouter::anthropic/claude-haiku-5.5", nativeId: "openrouter::anthropic/claude-haiku-5.5", harness: "incode", name: "Haiku 5.5" },
      { id: "incode:codex::gpt-6.2-sol", nativeId: "codex::gpt-6.2-sol", harness: "incode", name: "GPT-6.2-Sol" },
    ]);

    // Claude CLI is logged out; Anthropic & OpenRouter APIs have no credits.
    setCachedRateLimits("claude", "default", unavailableRateLimits("claude", "Claude not signed in"));
    noteApiRouteError("anthropic", "400: Your credit balance is too low to access the Anthropic API.");
    noteApiRouteError("openrouter", "402: Insufficient credits.");

    const { saveRoleChoice } = await import("./orchestratorRoles");
    saveRoleChoice("codex", "reader", { harness: "claude", model: "haiku", effort: "high" });
    saveRoleChoice("codex", "builder", { harness: "codex", model: "gpt-6.2-sol", effort: "high" });

    const settings = await discoverOrchestrationSettings("codex");
    const ids = settings.choices.map((c) => c.model);
    expect(ids).toContain("codex:gpt-6.2-sol");
    // Leading with a native CLI (Codex, not Incode) must NOT expose duplicate Incode CLI wrappers.
    expect(ids).not.toContain("incode:codex::gpt-6.2-sol");
    expect(ids).not.toContain("claude:haiku");
    expect(ids).not.toContain("claude:sonnet");
    expect(ids).not.toContain("incode:claude-code::haiku");
    expect(ids).not.toContain("incode:anthropic::claude-haiku-5-5");
    expect(ids).not.toContain("incode:openrouter::anthropic/claude-haiku-5.5");
    // Logged-out reader role is cleared instead of handed to the lead.
    expect(settings.roles?.reader).toBeUndefined();
    expect(settings.roles?.builder?.model).toBe("codex:gpt-6.2-sol");

    // Leading with Incode DOES include usable Incode CLI wrappers (while still excluding logged-out Claude).
    const incodeLed = await discoverOrchestrationSettings("incode");
    const incodeIds = incodeLed.choices.map((c) => c.model);
    expect(incodeIds).toContain("incode:codex::gpt-6.2-sol");
    expect(incodeIds).not.toContain("incode:claude-code::haiku");
    localStorage.clear();
  });

  it("never leaks incode:antigravity wrappers when antigravity is refused by runtimeMode or lead is antigravity CLI", async () => {
    vi.mocked(isHarnessAvailable).mockImplementation(
      (id) => id === "codex" || id === "antigravity" || id === "incode",
    );
    setHarnessModels("antigravity", [
      { id: "antigravity:gemini-4-argon", nativeId: "gemini-4-argon", harness: "antigravity", name: "Gemini 4 Argon" },
    ]);
    setHarnessModels("incode", [
      { id: "incode:antigravity::gemini-4-argon", nativeId: "antigravity::gemini-4-argon", harness: "incode", name: "Gemini 4 Argon" },
      { id: "incode:zai::glm-5", nativeId: "zai::glm-5", harness: "incode", name: "GLM-5" },
    ]);
    vi.mocked(workRefusalOf).mockImplementation(async (h, mode) =>
      h === "antigravity" && mode === "supervised" ? "cannot ask before it edits" : null,
    );

    // Supervised mode refuses antigravity -> neither native antigravity nor incode:antigravity leaks, even when lead is incode.
    const supIncode = await discoverOrchestrationSettings("incode", "supervised");
    expect(supIncode.choices.map((c) => c.model)).not.toContain("antigravity:gemini-4-argon");
    expect(supIncode.choices.map((c) => c.model)).not.toContain("incode:antigravity::gemini-4-argon");
    expect(supIncode.choices.map((c) => c.model)).toContain("incode:zai::glm-5");

    // Full access with Antigravity CLI lead -> native antigravity Gemini IS shown, duplicate incode:antigravity is NOT shown, API models stay.
    const fullAgy = await discoverOrchestrationSettings("antigravity", "full-access");
    expect(fullAgy.choices.map((c) => c.model)).toContain("antigravity:gemini-4-argon");
    expect(fullAgy.choices.map((c) => c.model)).not.toContain("incode:antigravity::gemini-4-argon");
    expect(fullAgy.choices.map((c) => c.model)).toContain("incode:zai::glm-5");
  });

  it("drops models at or below 1% usage headroom and harnesses with an active standing hold", () => {
    markHarnessOut("claude", { reason: "logged_out" }, Date.now());
    const kept = filterSelectableOrchestrationModels(
      [
        { id: "claude:opus", harness: "claude" as const },
        { id: "codex:mid", harness: "codex" as const },
        { id: "antigravity:neon", harness: "antigravity" as const },
      ],
      () => true,
      (_h, m) => (m === "codex:mid" ? 1 : 50),
    );
    expect(kept.map((m) => m.id)).toEqual(["antigravity:neon"]);
  });

  it("keeps provider models selectable in Orchestrator when default account expires/depletes but a secondary account is healthy", async () => {
    localStorage.clear();
    vi.mocked(isHarnessAvailable).mockImplementation(
      (id) => id === "antigravity" || id === "codex",
    );
    setHarnessModels("antigravity", [
      { id: "antigravity:gemini-3-pro", harness: "antigravity", name: "Gemini 3 Pro" },
    ]);
    setHarnessModels("codex", [
      { id: "codex:gpt-6", harness: "codex", name: "GPT-6" },
    ]);
    saveProviderAccount({
      id: "account-backup-agy",
      provider: "antigravity",
      label: "Backup Agy",
    });
    // Default Antigravity account is expired / 100% depleted, while Backup Agy has 85% left.
    setCachedRateLimits(
      "antigravity",
      "default",
      unavailableRateLimits("antigravity", "Antigravity token has expired"),
    );
    setCachedRateLimits("antigravity", "account-backup-agy", {
      provider: "antigravity",
      status: "ok",
      session: { usedPercent: 15, resetsAt: Date.now() + 3_600_000 },
      fetchedAt: Date.now(),
    });

    const settings = await discoverOrchestrationSettings("antigravity", "full-access");
    const agyChoice = settings.choices.find((c) => c.model === "antigravity:gemini-3-pro");
    expect(agyChoice).toBeDefined();
    expect(agyChoice?.nearLimit).toBeUndefined();

    // When ALL Antigravity accounts are expired, its models ARE dropped.
    setCachedRateLimits(
      "antigravity",
      "account-backup-agy",
      unavailableRateLimits("antigravity", "Antigravity token has expired"),
    );
    const allOut = await discoverOrchestrationSettings("codex", "full-access");
    expect(allOut.choices.some((c) => c.harness === "antigravity")).toBe(false);
    localStorage.clear();
  });

  it("persists and resolves per-task and per-role multi-account overrides for Orchestrator", () => {
    localStorage.clear();
    saveProviderAccount({
      id: "account-ext-test",
      provider: "antigravity",
      label: "External Test Agy",
    });
    const taskKey = orchTaskAccountSlotKey("run-1", "External E2E Test");
    setSlotProviderAccountId(taskKey, "antigravity", "account-ext-test");
    expect(explicitSlotProviderAccountId(taskKey, "antigravity")).toBe("account-ext-test");

    const roleKey = orchRoleAccountSlotKey("antigravity", "builder");
    setSlotProviderAccountId(roleKey, "antigravity", "account-ext-test");
    expect(explicitSlotProviderAccountId(roleKey, "antigravity")).toBe("account-ext-test");

    clearSlotProviderAccountId(roleKey, "antigravity");
    expect(explicitSlotProviderAccountId(roleKey, "antigravity")).toBeUndefined();

    // Run-level cleanup removes only that run's task slots without touching role settings.
    setSlotProviderAccountId(roleKey, "antigravity", "account-ext-test");
    clearOrchRunAccountSlots("run-1");
    expect(explicitSlotProviderAccountId(taskKey, "antigravity")).toBeUndefined();
    expect(explicitSlotProviderAccountId(roleKey, "antigravity")).toBe("account-ext-test");

    // External localStorage clear invalidates slotAccounts cache immediately.
    localStorage.clear();
    expect(explicitSlotProviderAccountId(roleKey, "antigravity")).toBeUndefined();
  });

  it("bestAccountIdForHarness picks a ready unmetered sibling when default is expired/unavailable", () => {
    localStorage.clear();
    clearCachedRateLimits();
    saveProviderAccount({
      id: "account-fresh-sibling",
      provider: "antigravity",
      label: "Fresh Sibling",
    });
    setCachedRateLimits(
      "antigravity",
      "default",
      unavailableRateLimits("antigravity", "Antigravity token has expired"),
    );
    // Sibling has no loaded windows yet (`idle`, headroom === null), so it is ready and must win over expired default.
    expect(bestAccountIdForHarness("antigravity", Date.now(), "antigravity:gemini-3-pro")).toBe(
      "account-fresh-sibling",
    );
    localStorage.clear();
  });

  it("excludes paid API models without verified credits while keeping verified-credit and free-tier API models", async () => {
    localStorage.clear();
    vi.mocked(isHarnessAvailable).mockImplementation((id) => id === "codex" || id === "incode");
    setHarnessModels("codex", [
      { id: "codex:gpt-6.2-sol", nativeId: "gpt-6.2-sol", harness: "codex", name: "GPT-6.2-Sol" },
    ]);
    setHarnessModels("incode", [
      { id: "incode:openrouter::openai/gpt-6.2", nativeId: "openrouter::openai/gpt-6.2", harness: "incode", name: "GPT-6.2" },
      { id: "incode:openrouter::google/gemini-free:free", nativeId: "openrouter::google/gemini-free:free", harness: "incode", name: "Gemini Free" },
      { id: "incode:atlascloud::deepseek-r1", nativeId: "atlascloud::deepseek-r1", harness: "incode", name: "DeepSeek R1" },
      { id: "incode:openai::gpt-6.2-sol", nativeId: "openai::gpt-6.2-sol", harness: "incode", name: "OpenAI GPT-6.2" },
      { id: "incode:gemini::gemini-3-flash", nativeId: "gemini::gemini-3-flash", harness: "incode", name: "Gemini 3 Flash" },
    ]);

    // Populate live credit readings directly via the real `refreshApiCredits` parser.
    const realCredits = await vi.importActual<typeof import("../../providers/model/incordCredits")>(
      "../../providers/model/incordCredits",
    );
    vi.mocked(refreshApiCredits).mockImplementationOnce(async () => {
      await realCredits.refreshApiCredits(async () => ({
        sources: [
          { title: "OpenRouter API", route: "openrouter", left: 0, limited: true },
          { title: "Atlas Cloud API", route: "atlascloud", left: 12.5, limited: true },
          { title: "OpenAI API", route: "openai", left: null, limited: false, connected: true },
          { title: "Google Gemini API", route: "gemini", left: null, limited: false, connected: true, free_tier: true },
        ],
      }));
    });

    const settings = await discoverOrchestrationSettings("codex", "full-access");
    const ids = settings.choices.map((c) => c.model);
    expect(ids).toContain("codex:gpt-6.2-sol");
    // OpenRouter has $0 balance: paid model blocked, :free model allowed.
    expect(ids).not.toContain("incode:openrouter::openai/gpt-6.2");
    expect(ids).toContain("incode:openrouter::google/gemini-free:free");
    // Atlas Cloud has verified $12.50 balance -> allowed.
    expect(ids).toContain("incode:atlascloud::deepseek-r1");
    // OpenAI paid API has unverified balance (left: null, free_tier: false) -> excluded when CLI leads.
    expect(ids).not.toContain("incode:openai::gpt-6.2-sol");
    // Gemini has active free_tier quota -> allowed.
    expect(ids).toContain("incode:gemini::gemini-3-flash");
    localStorage.clear();
  });
});
