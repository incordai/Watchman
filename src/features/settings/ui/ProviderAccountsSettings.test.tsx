// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const mocks = vi.hoisted(() => ({
  registerAccountFolder: vi.fn(async () => true),
  invoke: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(async () => true) }));
vi.mock("../../providers/model/accountFolders", () => ({
  registerAccountFolder: mocks.registerAccountFolder,
}));
vi.mock("../../providers/model/rateLimitsFetch", () => ({
  fetchClaudeRateLimits: vi.fn(async () => ({
    provider: "claude",
    session: null,
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: 1,
    error: null,
    status: "ok",
  })),
  fetchCodexRateLimits: vi.fn(async () => ({
    provider: "codex",
    session: null,
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: 1,
    error: null,
    status: "ok",
  })),
  fetchAntigravityRateLimits: vi.fn(async () => ({
    provider: "antigravity",
    session: null,
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: 1,
    error: null,
    status: "ok",
  })),
  fetchOpencodeGoRateLimits: vi.fn(async () => ({
    provider: "opencode",
    session: null,
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: 1,
    error: null,
    status: "ok",
  })),
}));

import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  defaultProviderAccountId,
  providerAccounts,
  saveProviderAccount,
} from "../../providers/model/providerAccounts";
import { parseAntigravityQuota } from "../../providers/model/rateLimits";
import {
  clearCachedRateLimits,
  setCachedRateLimits,
} from "../../providers/model/rateLimitsCache";
import { stopAllAntigravityLoginWatchesForTest } from "../../providers/model/antigravityLoginWatch";
import { OPEN_AGENT_TERMINAL_EVENT } from "../../terminal/model/openAgentTerminal";
import type { TerminalAgentChoice } from "../../workspace/model/layout";
import { ProviderAccountsSettings } from "./ProviderAccountsSettings";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  clearCachedRateLimits();
  mocks.registerAccountFolder.mockClear();
  mocks.invoke.mockReset().mockResolvedValue(null);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  stopAllAntigravityLoginWatchesForTest();
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  clearCachedRateLimits();
});

describe("ProviderAccountsSettings", () => {
  it("renders multi-account sections for Claude, Codex, and Antigravity and lets the user switch the default account", async () => {
    saveProviderAccount({
      id: "claude-work",
      provider: "claude",
      label: "Work Claude",
    });

    await act(async () => {
      root.render(<ProviderAccountsSettings />);
    });

    // All three providers render standard multi-account sections; old hardcoded AntigravityAccount is gone.
    expect(
      container.querySelector('[data-provider-accounts-section="claude"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-provider-accounts-section="codex"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-provider-accounts-section="antigravity"]'),
    ).not.toBeNull();
    expect(container.querySelector("[data-antigravity-account]")).toBeNull();

    const defaultRow = container.querySelector(
      '[data-provider-account-row="claude:default"]',
    );
    const workRow = container.querySelector(
      '[data-provider-account-row="claude:claude-work"]',
    );
    expect(defaultRow?.querySelector("[data-default-badge]")).not.toBeNull();
    expect(workRow?.querySelector("[data-default-badge]")).toBeNull();
    // Built-in default profile never shows Remove; named account does.
    expect(
      defaultRow?.querySelector('button[aria-label^="Remove "]'),
    ).toBeNull();
    expect(
      workRow?.querySelector('button[aria-label="Remove Work Claude"]'),
    ).not.toBeNull();

    // Click "Set default" on Work Claude.
    const setWorkDefault = workRow?.querySelector<HTMLButtonElement>(
      'button[aria-label="Set Work Claude as default"]',
    );
    expect(setWorkDefault).not.toBeNull();
    await act(async () => {
      setWorkDefault!.click();
    });

    expect(defaultProviderAccountId("claude")).toBe("claude-work");
    expect(workRow?.querySelector("[data-default-badge]")).not.toBeNull();
    expect(defaultRow?.querySelector("[data-default-badge]")).toBeNull();
    // Can set the built-in profile back as default, while Remove stays hidden on it.
    const restoreDefault = defaultRow?.querySelector<HTMLButtonElement>(
      'button[aria-label="Set Default account as default"]',
    );
    expect(restoreDefault).not.toBeNull();
    expect(
      defaultRow?.querySelector('button[aria-label^="Remove "]'),
    ).toBeNull();
    await act(async () => {
      restoreDefault!.click();
    });
    expect(defaultProviderAccountId("claude")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });

  it("renders Antigravity model-group meters, signs in via terminal, and adds a new Antigravity account without an API key toggle", async () => {
    const openedTerminals: TerminalAgentChoice[] = [];
    const onTerminal = (event: Event) => {
      openedTerminals.push((event as CustomEvent<TerminalAgentChoice>).detail);
    };
    window.addEventListener(OPEN_AGENT_TERMINAL_EVENT, onTerminal);

    setCachedRateLimits(
      "antigravity",
      DEFAULT_PROVIDER_ACCOUNT_ID,
      parseAntigravityQuota(
        [
          "Gemini Models\tFive Hour Limit Remaining\t80%\t2026-10-26T19:20:07Z",
          "Claude and GPT models\tWeekly Limit Remaining\t90%\t2026-11-02T14:20:07Z",
        ].join("\n"),
      ),
    );

    try {
      await act(async () => {
        root.render(<ProviderAccountsSettings />);
      });

      const agySection = container.querySelector(
        '[data-provider-accounts-section="antigravity"]',
      )!;
      const groups = agySection.querySelectorAll("[data-antigravity-usage-group]");
      expect(groups).toHaveLength(2);
      expect(groups[0]?.textContent).toContain("Gemini Models");
      expect(groups[1]?.textContent).toContain("Claude and GPT models");

      // Clicking Sign in on the default Antigravity row opens terminal with accountId "default".
      const signInBtn = agySection.querySelector<HTMLButtonElement>(
        'button[aria-label="Sign in Default account"]',
      );
      expect(signInBtn).not.toBeNull();
      await act(async () => {
        signInBtn!.click();
      });
      expect(openedTerminals[openedTerminals.length - 1]).toEqual({
        id: "antigravity",
        label: "Antigravity (Default account)",
        accountId: "default",
      });

      // Click Add account in Antigravity section.
      const addBtn = [...agySection.querySelectorAll<HTMLButtonElement>("button")].find(
        (btn) => btn.textContent?.includes("Add account"),
      );
      expect(addBtn).not.toBeNull();
      await act(async () => {
        addBtn!.click();
      });

      // No API key radio toggle for Antigravity; shows terminal /login helper & "Add & sign in".
      expect(agySection.querySelector('[role="radiogroup"]')).toBeNull();
      expect(agySection.textContent).toContain("/login");
      const form = agySection.querySelector("form")!;
      expect(form.textContent).toContain("Add & sign in");

      const input = form.querySelector<HTMLInputElement>("input")!;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set;
        setter?.call(input, "Work AGY");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });

      await act(async () => {
        form.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
      });

      const added = providerAccounts("antigravity").find(
        (account) => account.label === "Work AGY",
      );
      expect(added).toBeDefined();
      expect(mocks.registerAccountFolder).toHaveBeenCalledWith(added);
      expect(openedTerminals[openedTerminals.length - 1]).toEqual({
        id: "antigravity",
        label: "Antigravity (Work AGY)",
        accountId: added!.id,
      });
    } finally {
      window.removeEventListener(OPEN_AGENT_TERMINAL_EVENT, onTerminal);
    }
  });

  it("re-reads account identities when clicking the Refresh button", async () => {
    saveProviderAccount({
      id: "marjorie",
      provider: "antigravity",
      label: "Marjorie",
    });
    let signedIn = false;
    mocks.invoke.mockImplementation(async (cmd: unknown, args: unknown) => {
      const payload = args as { provider?: string; accountId?: string } | undefined;
      if (
        cmd === "provider_account_identity" &&
        payload?.provider === "antigravity" &&
        payload?.accountId === "marjorie"
      ) {
        return signedIn ? { email: "marjorie@example.com" } : null;
      }
      return null;
    });

    await act(async () => {
      root.render(<ProviderAccountsSettings />);
    });

    const row = container.querySelector(
      '[data-provider-account-row="antigravity:marjorie"]',
    )!;
    expect(row.textContent).not.toContain("marjorie@example.com");

    // Sign-in finishes on disk, then user clicks the Refresh button.
    signedIn = true;
    const refreshBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Refresh usage limits"]',
    );
    expect(refreshBtn).not.toBeNull();
    await act(async () => {
      refreshBtn!.click();
    });

    expect(row.textContent).toContain("marjorie@example.com");
  });
});
