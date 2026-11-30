// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const engineCalls = vi.hoisted(() => [] as Array<{ path: string; init?: unknown }>);
vi.mock("../../memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: unknown) => {
    engineCalls.push({ path, init });
    if (path.endsWith("/agents/incode/credits")) {
      return {
        sources: [
          { title: "OpenRouter", route: "openrouter", left: 0, limited: true },
          { title: "Z.ai", route: "zai", left: 12.5, limited: true },
        ],
      };
    }
    if (path.endsWith("/settings/llm")) {
      return { has_key: true, balance_usd: 10.0 };
    }
    return {};
  }),
}));

vi.mock("../../../integrations/harness/core/availability", () => ({
  harnessUnavailableHint: (id: string) => `${id} not installed`,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: () => true,
  probeHarnessAvailability: () => Promise.resolve(),
  subscribeHarnessAvailability: () => () => undefined,
  getHarnessAvailabilitySnapshot: () => 1,
}));

vi.mock("../../../integrations/harness/core/registry", () => ({
  refreshHarnessCatalogs: () => Promise.resolve(),
}));

import { clearHarnessStandingForTest, markHarnessOut, modelDisabledReason } from "../../providers/model/cliFallback";
import {
  noteApiRouteError,
  refreshApiCredits,
  resetIncordCreditsForTest,
} from "../../providers/model/incordCredits";
import { errorRateLimits, idleRateLimits, unavailableRateLimits } from "../../providers/model/rateLimits";
import { setCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { setHarnessModels, type AgentModel } from "../model/models";
import { ModelPicker } from "./ModelPicker";

const TEST_MODELS: Record<"claude" | "codex" | "incode", AgentModel[]> = {
  claude: [{ id: "claude-primary", harness: "claude", name: "Claude Primary" }],
  codex: [{ id: "codex-primary", harness: "codex", name: "Codex Primary" }],
  incode: [
    {
      id: "openrouter::vendor/paid-coder",
      nativeId: "openrouter::vendor/paid-coder",
      harness: "incode",
      name: "Router Paid Coder",
      provider: { id: "openrouter", name: "OpenRouter" },
    },
    {
      id: "openrouter::vendor/free-coder:free",
      nativeId: "openrouter::vendor/free-coder:free",
      harness: "incode",
      name: "Router Free Coder",
      provider: { id: "openrouter", name: "OpenRouter" },
    },
    {
      id: "anthropic::vendor-coder",
      nativeId: "anthropic::vendor-coder",
      harness: "incode",
      name: "Direct Vendor Coder",
      provider: { id: "anthropic", name: "Anthropic API" },
    },
    {
      id: "zai::glm-coder",
      nativeId: "zai::glm-coder",
      harness: "incode",
      name: "Z.ai Coder",
      provider: { id: "zai", name: "Z.ai" },
    },
  ],
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;

describe("ModelPicker visible-but-disabled CLI and API models (zero model calls)", () => {
  beforeEach(() => {
    engineCalls.length = 0;
    clearHarnessStandingForTest();
    resetIncordCreditsForTest();
    setCachedRateLimits("claude", "default", idleRateLimits("claude"));
    setCachedRateLimits("codex", "default", idleRateLimits("codex"));
    setHarnessModels("claude", TEST_MODELS.claude);
    setHarnessModels("codex", TEST_MODELS.codex);
    setHarnessModels("incode", TEST_MODELS.incode);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    container?.remove();
    container = null;
    document.body.innerHTML = "";
  });

  it("disables CLI models on 429 or signed-out status while keeping them visible, and allows healthy CLIs", () => {
    setCachedRateLimits("claude", "default", errorRateLimits("claude", "HTTP 429 Too Many Requests"));
    expect(modelDisabledReason(TEST_MODELS.claude[0])?.badge).toBe("429 limit");

    setCachedRateLimits("claude", "default", unavailableRateLimits("claude", "Claude not signed in"));
    expect(modelDisabledReason(TEST_MODELS.claude[0])?.badge).toBe("Signed out");

    // "No Codex usage data" is a missing meter window, NOT a signed-out CLI.
    setCachedRateLimits("codex", "default", unavailableRateLimits("codex", "No Codex usage data"));
    expect(modelDisabledReason(TEST_MODELS.codex[0])).toBeNull();

    markHarnessOut("codex", { reason: "logged_out" }, Date.now());
    expect(modelDisabledReason(TEST_MODELS.codex[0])?.badge).toBe("Signed out");
  });

  it("disables paid API models on $0 balance or passive 400/429 errors while keeping :free models and funded routes clickable, with zero chat calls", async () => {
    await refreshApiCredits();
    noteApiRouteError(
      "anthropic",
      "the service answered 400: Your credit balance is too low to access the Anthropic API.",
    );

    const onChange = vi.fn();
    await act(async () => {
      root!.render(
        <ModelPicker
          harness="incode"
          model="zai::glm-coder"
          values={{}}
          hideSettings
          allowedHarnesses={["claude", "codex", "incode"]}
          onChange={onChange}
          onSettingsChange={() => undefined}
        />,
      );
    });

    const trigger = container!.querySelector("button");
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.click();
    });

    const options = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    const findOption = (label: string) => options.find((el) => el.textContent?.includes(label));

    const paidRouter = findOption("Router Paid Coder");
    const freeRouter = findOption("Router Free Coder");
    const anthropicDirect = findOption("Direct Vendor Coder");
    const zaiFunded = findOption("Z.ai Coder");

    expect(paidRouter?.disabled).toBe(true);
    expect(anthropicDirect?.disabled).toBe(true);
    expect(freeRouter?.disabled).toBe(false);
    expect(zaiFunded?.disabled).toBe(false);

    await act(async () => {
      paidRouter!.click();
      anthropicDirect!.click();
    });
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => {
      freeRouter!.click();
    });
    expect(onChange).toHaveBeenCalledWith("incode", "openrouter::vendor/free-coder:free");

    // Never calls the paid model completion endpoint to check provider health.
    expect(engineCalls.some((call) => call.path.includes("/incode/chat"))).toBe(false);
  });
});
