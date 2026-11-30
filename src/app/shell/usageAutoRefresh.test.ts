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
import { USAGE_AUTO_REFRESH_MS, usageTargets, useUsageJobs, type UsageTarget } from "./useUsageLimits";

const TARGETS: UsageTarget[] = [{ provider: "claude", accountId: "default" }];

function Footer() {
  useIncordCredits(true);
  useUsageJobs(TARGETS);
  return null;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  engineJson.mockClear();
  loadRateLimits.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  container.remove();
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
