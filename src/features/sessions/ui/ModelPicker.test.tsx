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
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  saveProviderAccount,
  selectedProviderAccountId,
} from "../../providers/model/providerAccounts";
import {
  apiKeyRateLimits,
  errorRateLimits,
  idleRateLimits,
  parseAntigravityQuota,
  unavailableRateLimits,
  type ProviderRateLimits,
} from "../../providers/model/rateLimits";
import { clearCachedRateLimits, setCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { setHarnessModels, type AgentModel } from "../model/models";
import { ModelPicker } from "./ModelPicker";

const TEST_MODELS: Record<"claude" | "codex" | "antigravity" | "incode", AgentModel[]> = {
  claude: [{ id: "claude-primary", harness: "claude", name: "Claude Primary" }],
  codex: [{ id: "codex-primary", harness: "codex", name: "Codex Primary" }],
  antigravity: [
    { id: "antigravity:gemini-3.8-flash", harness: "antigravity", name: "Gemini 3.8 Flash" },
  ],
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

function subLimits(
  provider: "claude" | "codex",
  sessionUsed: number | null,
  weeklyUsed: number | null,
): ProviderRateLimits {
  const resetsAt = Date.now() + 3_600_000;
  return {
    provider,
    session: sessionUsed == null ? null : { usedPercent: sessionUsed, windowMinutes: 300, resetsAt },
    weekly: weeklyUsed == null ? null : { usedPercent: weeklyUsed, windowMinutes: 10_080, resetsAt },
    monthly: null,
    resetCredits: null,
    updatedAt: Date.now(),
    error: null,
    status: "ok",
  };
}

describe("ModelPicker per-task account switcher and conditional usage bars", () => {
  beforeEach(() => {
    localStorage.clear();
    clearCachedRateLimits();
    clearHarnessStandingForTest();
    setHarnessModels("claude", TEST_MODELS.claude);
    setHarnessModels("codex", TEST_MODELS.codex);
    setHarnessModels("antigravity", TEST_MODELS.antigravity);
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
    localStorage.clear();
    clearCachedRateLimits();
    document.body.innerHTML = "";
  });

  it("renders conditional 5h/7d bars (hiding 5h when weekly-only), API-key pill, and unlocks models when switching accounts", async () => {
    saveProviderAccount({ id: "acct-work", provider: "claude", label: "Work" });
    saveProviderAccount({ id: "acct-api", provider: "claude", label: "API Key", auth: "apiKey" });
    // Default account exhausted (100% weekly, no 5h window); Work has both 5h and 7d; API Key has apiKey billing.
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, subLimits("claude", null, 100));
    setCachedRateLimits("claude", "acct-work", subLimits("claude", 25, 40));
    setCachedRateLimits("claude", "acct-api", apiKeyRateLimits("claude"));

    let activeAccountId = DEFAULT_PROVIDER_ACCOUNT_ID;
    const onChange = vi.fn();
    const onAccountChange = vi.fn((_provider, nextId: string) => {
      activeAccountId = nextId;
    });

    const render = async () => {
      await act(async () => {
        root!.render(
          <ModelPicker
            harness="claude"
            model="claude-primary"
            values={{}}
            project="/repo/test"
            providerAccountId={activeAccountId}
            onProviderAccountChange={onAccountChange}
            hideSettings
            allowedHarnesses={["claude", "codex", "antigravity", "incode"]}
            onChange={onChange}
            onSettingsChange={() => undefined}
          />,
        );
      });
    };

    await render();
    // Trigger shows account pill when > 1 accounts exist.
    expect(container!.querySelector("[data-model-trigger-account]")?.textContent).toBe(
      "Default account",
    );

    const trigger = container!.querySelector<HTMLButtonElement>("button");
    await act(async () => {
      trigger!.click();
    });

    const bar = document.body.querySelector('[data-model-account-bar="claude"]');
    expect(bar).not.toBeNull();

    // Default account has weekly ONLY -> renders 7d bar, NO 5h bar!
    const defaultRow = bar!.querySelector<HTMLButtonElement>('[data-account-id="default"]');
    expect(defaultRow?.querySelector('[data-usage-window="5h"]')).toBeNull();
    expect(defaultRow?.querySelector('[data-usage-window="7d"]')).not.toBeNull();

    // Work account has both 5h and 7d bars.
    const workRow = bar!.querySelector<HTMLButtonElement>('[data-account-id="acct-work"]');
    expect(workRow?.querySelector('[data-usage-window="5h"]')).not.toBeNull();
    expect(workRow?.querySelector('[data-usage-window="7d"]')).not.toBeNull();

    // API key account shows API key pill.
    const apiRow = bar!.querySelector<HTMLButtonElement>('[data-account-id="acct-api"]');
    expect(apiRow?.querySelector("[data-account-api-key]")?.textContent).toBe("API key");

    // On exhausted default account, Claude Primary is disabled.
    const modelOpt = () =>
      document.body.querySelector<HTMLButtonElement>('[role="option"]');
    expect(modelOpt()?.disabled).toBe(true);

    // Clicking Work switches account and unlocks Claude Primary immediately!
    await act(async () => {
      workRow!.click();
    });
    expect(onAccountChange).toHaveBeenCalledWith("claude", "acct-work");
    await render();
    expect(modelOpt()?.disabled).toBe(false);
    expect(container!.querySelector("[data-model-trigger-account]")?.textContent).toBe("Work");

    await act(async () => {
      modelOpt()!.click();
    });
    expect(onChange).toHaveBeenCalledWith("claude", "claude-primary");
  });

  it("shows Antigravity account bar with active model group bars and updates project selection when uncontrolled", async () => {
    saveProviderAccount({ id: "agy-work", provider: "antigravity", label: "AGY Work" });
    setCachedRateLimits(
      "antigravity",
      DEFAULT_PROVIDER_ACCOUNT_ID,
      parseAntigravityQuota(
        [
          "Gemini Models\tFive Hour Limit Remaining\t80%\t2026-10-26T19:20:07Z",
          "Gemini Models\tWeekly Limit Remaining\t90%\t2026-11-02T14:20:07Z",
        ].join("\n"),
      ),
    );
    setCachedRateLimits(
      "antigravity",
      "agy-work",
      parseAntigravityQuota(
        "Gemini Models\tWeekly Limit Remaining\t65%\t2026-11-02T14:20:07Z",
      ),
    );

    await act(async () => {
      root!.render(
        <ModelPicker
          harness="antigravity"
          model="antigravity:gemini-3.8-flash"
          values={{}}
          project="/repo/agy"
          hideSettings
          allowedHarnesses={["claude", "codex", "antigravity", "incode"]}
          onChange={() => undefined}
          onSettingsChange={() => undefined}
        />,
      );
    });

    await act(async () => {
      container!.querySelector<HTMLButtonElement>("button")!.click();
    });

    const agyBar = document.body.querySelector('[data-model-account-bar="antigravity"]');
    expect(agyBar).not.toBeNull();
    const defaultRow = agyBar!.querySelector<HTMLButtonElement>('[data-account-id="default"]');
    const workRow = agyBar!.querySelector<HTMLButtonElement>('[data-account-id="agy-work"]');
    expect(defaultRow?.querySelector('[data-usage-window="5h"]')).not.toBeNull();
    expect(defaultRow?.querySelector('[data-usage-window="7d"]')).not.toBeNull();
    expect(workRow?.querySelector('[data-usage-window="5h"]')).toBeNull();
    expect(workRow?.querySelector('[data-usage-window="7d"]')).not.toBeNull();

    // Uncontrolled click updates project account selection directly.
    await act(async () => {
      workRow!.click();
    });
    expect(selectedProviderAccountId("antigravity", "/repo/agy")).toBe("agy-work");
  });
});
