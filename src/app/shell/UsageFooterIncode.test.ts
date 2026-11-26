// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// Keep this as .ts because the project test glob intentionally excludes .test.tsx.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  parseAntigravityQuota,
  type ProviderRateLimits,
} from "../../features/providers/model/rateLimits";
import {
  clearCachedRateLimits,
  setCachedRateLimits,
} from "../../features/providers/model/rateLimitsCache";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  saveProviderAccount,
  selectProviderAccount,
} from "../../features/providers/model/providerAccounts";
import { usageProvidersFor } from "../../features/providers/model/usageProviders";
import type { HarnessId } from "../../features/sessions/model/session";
import { UsageFooter } from "./UsageFooter";
import { refreshIncordCredits, resetIncordCreditsForTest } from "../../features/providers/model/incordCredits";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const PROJECT = "/repo/a";
const WORK = "account-work";

function claudeAt(usedPercent: number): ProviderRateLimits {
  return {
    provider: "claude",
    session: { usedPercent, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 },
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: Date.now(),
    error: null,
    status: "ok",
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(invoke).mockReset().mockResolvedValue(null);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  clearCachedRateLimits();
  resetIncordCreditsForTest();
  vi.unstubAllGlobals();
});

/** The footer as App renders it (`App.tsx` usageProviders → usageProvidersFor), with Claude installed. */
async function renderFooter(harness: HarnessId, model: string) {
  await act(async () =>
    root.render(
      createElement(UsageFooter, {
        providers: usageProvidersFor(harness, model, (cli) => cli === "claude"),
        project: PROJECT,
        session: { id: "s1", harness, model },
      }),
    ),
  );
}

function chip(label: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(found, label).not.toBeNull();
  return found!;
}

it("an Incord Code session on Claude shows the default account's Claude usage", async () => {
  // The project picked Work, but incode starts Claude with no account folder,
  // so the usage it spends is the default sign-in's.
  saveProviderAccount({ id: WORK, provider: "claude", label: "Work" });
  selectProviderAccount("claude", PROJECT, WORK);
  setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, claudeAt(12));
  setCachedRateLimits("claude", WORK, claudeAt(77));

  await renderFooter("incode", "incode:claude-code");
  const button = chip("Claude Code usage details");
  expect(button.textContent).toContain("12%");
  expect(button.textContent).not.toContain("77%");

  await act(async () => button.click());
  expect(document.body.textContent).toContain("Used by this Incord Code session");
});

// The owner, 2026-11-27: Incode's footer shows every CLI's limits together and the Incord API credits beside them.
it("an Incord Code session shows the Incord credit balance beside the CLI limits", async () => {
  setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, claudeAt(12));
  await refreshIncordCredits(async () => ({ has_key: true, balance_usd: 7.5 }));

  await renderFooter("incode", "incode:openrouter::free/m:free");
  const credits = container.querySelector("[data-incord-credits]");
  expect(credits?.textContent).toContain("$7.50");
  expect(chip("Claude Code usage details").textContent).toContain("12%");

  await renderFooter("claude", "claude:opus");
  expect(container.querySelector("[data-incord-credits]"), "only in an Incode session").toBeNull();
});

it("an Antigravity session shows its model's group, and the details list every group", async () => {
  setCachedRateLimits(
    "antigravity",
    DEFAULT_PROVIDER_ACCOUNT_ID,
    parseAntigravityQuota(
      [
        "Gemini Models\tWeekly Limit Remaining\t98%\t2026-11-02T14:20:07Z",
        "Gemini Models\tFive Hour Limit Remaining\t94%\t2026-10-26T19:20:07Z",
        "Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-10-28T23:14:25Z",
        "Claude and GPT models\tFive Hour Limit Remaining\t60%\t2026-10-26T20:33:16Z",
      ].join("\n"),
    ),
  );

  await renderFooter("antigravity", "antigravity:gemini-3.8-flash");
  const button = chip("Antigravity usage details");
  expect(button.textContent).toContain("6%");
  expect(button.textContent).not.toContain("40%");

  await act(async () => button.click());
  expect(document.body.textContent).toContain("Gemini Models");
  const groups = document.querySelectorAll("[data-usage-groups] > section");
  expect([...groups].map((g) => g.getAttribute("aria-label"))).toEqual([
    "Gemini Models usage",
    "Claude and GPT models usage",
  ]);
});
