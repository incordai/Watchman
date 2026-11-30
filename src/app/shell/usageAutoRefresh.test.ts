// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// THE FOOTER UPDATES BY ITSELF (the owner, 2026-11-27: "it never updates by itself, read it every 10 minutes"): the
// usage of every shown CLI and the Incord and API balances are read again every 10 minutes while the footer is up,
// and no longer once it is gone. Run by scripts/checks/usage-auto-refresh.mjs (GLOBAL RULE 22).
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const engineJson = vi.hoisted(() => vi.fn(async () => ({})));
const loadRateLimits = vi.hoisted(() => vi.fn(async () => ({ status: "ok" })));

vi.mock("../../features/memory/model/memoryEngine", () => ({ engineJson }));
vi.mock("../../features/providers/model/rateLimitsCache", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadRateLimits,
}));

import { CREDITS_REFRESH_MS, resetIncordCreditsForTest, useIncordCredits } from "../../features/providers/model/incordCredits";
import {
  saveProviderAccount,
} from "../../features/providers/model/providerAccounts";
import { subscribeProviderAccountIdentities } from "../../features/providers/model/providerAccountIdentity";
import {
  emitHarnessAvailability,
  setHarnessAvailability,
} from "../../integrations/harness/core/availabilityState";
import {
  USAGE_AUTO_REFRESH_MS,
  usageTargets,
  useProviderUsage,
  useUsageJobs,
  useUsageTargets,
  type UsageTarget,
} from "./useUsageLimits";

const TARGETS: UsageTarget[] = [{ provider: "claude", accountId: "default" }];

function Footer() {
  useIncordCredits(true);
  useUsageJobs(TARGETS);
  return null;
}

let container: HTMLDivElement;
let root: Root;

function resetAvailability(patch: Partial<Record<string, boolean>> = {}) {
  setHarnessAvailability({
    claude: false,
    codex: false,
    incode: false,
    cursor: false,
    grok: false,
    opencode: false,
    pi: false,
    omp: false,
    fx: false,
    hermes: false,
    antigravity: false,
    copilot: false,
    local: false,
    api: false,
    ...patch,
  });
  emitHarnessAvailability();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetAvailability();
  engineJson.mockClear();
  loadRateLimits.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  container.remove();
  localStorage.clear();
  resetAvailability();
  resetIncordCreditsForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reads the usage and the balances again every 10 minutes, and stops when the footer is gone", async () => {
  expect(USAGE_AUTO_REFRESH_MS).toBe(10 * 60_000);
  expect(CREDITS_REFRESH_MS).toBe(10 * 60_000);
  await act(async () => root.render(createElement(Footer)));
  const balancesAtStart = engineJson.mock.calls.length;
  const usageAtStart = loadRateLimits.mock.calls.length;
  expect(balancesAtStart).toBeGreaterThan(0);
  expect(usageAtStart).toBeGreaterThan(0);

  await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
  expect(engineJson.mock.calls.length).toBeGreaterThan(balancesAtStart);
  expect(loadRateLimits.mock.calls.length).toBeGreaterThan(usageAtStart);
  // A forced read: the auto-refresh reads past the cache, as the refresh button does.
  expect(loadRateLimits.mock.calls.at(-1)).toEqual(["claude", "default", true]);

  await act(async () => root.unmount());
  const balancesAfter = engineJson.mock.calls.length;
  const usageAfter = loadRateLimits.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(30 * 60_000));
  expect(engineJson.mock.calls.length).toBe(balancesAfter);
  expect(loadRateLimits.mock.calls.length).toBe(usageAfter);
});

it("warms usage targets for all configured accounts of active multi-account providers", () => {
  const targets = usageTargets(
    { claude: true, codex: false, opencode: false, antigravity: true },
    {
      accountId: "account-b",
      available: true,
      accounts: [{ id: "default" }, { id: "account-b" }, { id: "account-c" }],
    },
    {
      accountId: "default",
      available: true,
      accounts: [{ id: "default" }, { id: "codex-b" }],
    },
    {
      accountId: "agy-work",
      available: true,
      accounts: [{ id: "default" }, { id: "agy-work" }, { id: "agy-alt" }],
    },
  );
  expect(targets).toEqual([
    { provider: "claude", accountId: "account-b" },
    { provider: "claude", accountId: "default" },
    { provider: "claude", accountId: "account-c" },
    { provider: "antigravity", accountId: "agy-work" },
    { provider: "antigravity", accountId: "default" },
    { provider: "antigravity", accountId: "agy-alt" },
  ]);
});

it("refreshes every account of every installed provider on the 10-minute heartbeat even when only one provider is in the footer", async () => {
  saveProviderAccount({ id: "claude-b", provider: "claude", label: "Claude B" });
  saveProviderAccount({ id: "codex-b", provider: "codex", label: "Codex B" });
  saveProviderAccount({ id: "marjorie", provider: "antigravity", label: "Marjorie" });

  function SingleProviderFooter() {
    const claude = useProviderUsage("claude", undefined, "/repo");
    const codex = useProviderUsage("codex", undefined, "/repo");
    const antigravity = useProviderUsage("antigravity", undefined, "/repo");
    // Only Codex is shown in the footer (e.g. active Codex session).
    const targets = useUsageTargets(["codex"], claude, codex, antigravity);
    useUsageJobs(targets);
    return null;
  }

  const identityNotified = vi.fn();
  const unsub = subscribeProviderAccountIdentities(identityNotified);

  try {
    await act(async () => root.render(createElement(SingleProviderFooter)));

    // Startup availability resolves with Claude, Codex, and Antigravity installed.
    await act(async () => {
      resetAvailability({ claude: true, codex: true, antigravity: true });
    });

    loadRateLimits.mockClear();
    identityNotified.mockClear();

    // Advance 10 minutes: EVERY configured account across all 3 installed providers is force-refreshed,
    // and identity subscribers are notified!
    await act(async () => vi.advanceTimersByTimeAsync(USAGE_AUTO_REFRESH_MS));

    expect(identityNotified).toHaveBeenCalledTimes(1);
    expect(loadRateLimits.mock.calls).toEqual(
      expect.arrayContaining([
        ["claude", "default", true],
        ["claude", "claude-b", true],
        ["codex", "default", true],
        ["codex", "codex-b", true],
        ["antigravity", "default", true],
        ["antigravity", "marjorie", true],
      ]),
    );
    expect(loadRateLimits.mock.calls).toHaveLength(6);

    await act(async () => root.unmount());
  } finally {
    unsub();
  }
});
