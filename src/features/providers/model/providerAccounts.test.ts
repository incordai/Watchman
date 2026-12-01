// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  PROVIDER_ACCOUNT_PROVIDERS,
  defaultProviderAccountId,
  isApiKeyAccount,
  isDefaultProviderAccount,
  mergePersistedProviderAccounts,
  newProviderAccount,
  providerAccountAuth,
  providerAccountLabel,
  providerAccountExists,
  providerAccounts,
  removeProviderAccount,
  renameProviderAccount,
  saveProviderAccount,
  selectedProviderAccountId,
  selectProviderAccount,
  setDefaultProviderAccount,
  subscribeProviderAccounts,
  supportsProviderAccounts,
} from "./providerAccounts";

beforeEach(() => {
  localStorage.clear();
});

describe("provider accounts", () => {
  it("always exposes the provider-owned default account", () => {
    expect(providerAccounts("claude")).toEqual([
      {
        id: DEFAULT_PROVIDER_ACCOUNT_ID,
        provider: "claude",
        label: "Default account",
        isDefault: true,
      },
    ]);
  });

  it("stores named profiles separately per provider", () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000000001",
    );
    const work = newProviderAccount("claude", "  Work   account  ");
    saveProviderAccount(work);

    expect(providerAccounts("claude").map((account) => account.label)).toEqual([
      "Default account",
      "Work account",
    ]);
    expect(providerAccounts("codex")).toHaveLength(1);
    expect(providerAccountLabel("claude", work.id)).toBe("Work account");
  });

  it("falls back to the default account for malformed stored profiles", () => {
    localStorage.setItem(
      "watchman.providerAccounts.v1",
      JSON.stringify({ claude: { id: "not-an-array" } }),
    );

    expect(providerAccounts("claude").map((account) => account.id)).toEqual([
      DEFAULT_PROVIDER_ACCOUNT_ID,
    ]);
  });

  it("falls back when the stored root is not a record", () => {
    for (const malformed of ["null", "[]", "42"]) {
      localStorage.setItem("watchman.providerAccounts.v1", malformed);
      expect(providerAccounts("claude").map((account) => account.id)).toEqual([
        DEFAULT_PROVIDER_ACCOUNT_ID,
      ]);
    }

    localStorage.setItem("watchman.providerAccountSelections.v1", "null");
    expect(selectedProviderAccountId("claude", "/repo")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });

  it("replaces malformed provider storage when saving an account", () => {
    localStorage.setItem(
      "watchman.providerAccounts.v1",
      JSON.stringify({ codex: "not-an-array" }),
    );

    expect(() =>
      saveProviderAccount({
        id: "account-work",
        provider: "codex",
        label: "Work",
      }),
    ).not.toThrow();
    expect(providerAccounts("codex").map((account) => account.label)).toEqual([
      "Default account",
      "Work",
    ]);
  });

  it("discards malformed account entries when saving an account", () => {
    localStorage.setItem(
      "watchman.providerAccounts.v1",
      JSON.stringify({
        codex: [
          null,
          42,
          { id: "account-missing-label", provider: "codex" },
          { id: "account-keep", provider: "codex", label: "Keep" },
        ],
      }),
    );

    expect(() =>
      saveProviderAccount({
        id: "account-work",
        provider: "codex",
        label: "Work",
      }),
    ).not.toThrow();
    expect(providerAccounts("codex").map((account) => account.label)).toEqual([
      "Default account",
      "Keep",
      "Work",
    ]);
  });

  it("remembers a selection per project and ignores unknown ids", () => {
    const work = {
      id: "account-work",
      provider: "codex" as const,
      label: "Work",
    };
    saveProviderAccount(work);
    selectProviderAccount("codex", "/repo/one", work.id);

    expect(selectedProviderAccountId("codex", "/repo/one")).toBe(work.id);
    expect(selectedProviderAccountId("codex", "/repo/two")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
    selectProviderAccount("codex", "/repo/one", "missing");
    expect(selectedProviderAccountId("codex", "/repo/one")).toBe(work.id);
  });

  it("renames a named account without changing its identity or order", () => {
    saveProviderAccount({
      id: "account-work",
      provider: "codex",
      label: "Wrk",
    });
    saveProviderAccount({
      id: "account-personal",
      provider: "codex",
      label: "Personal",
    });

    expect(
      renameProviderAccount("codex", "account-work", "  Work   account  "),
    ).toEqual({
      id: "account-work",
      provider: "codex",
      label: "Work account",
    });
    expect(providerAccounts("codex").map((account) => account.id)).toEqual([
      DEFAULT_PROVIDER_ACCOUNT_ID,
      "account-work",
      "account-personal",
    ]);
  });

  it("removes named account metadata and every project selection", () => {
    const work = {
      id: "account-work",
      provider: "claude" as const,
      label: "Work",
    };
    saveProviderAccount(work);
    selectProviderAccount("claude", "/repo/one", work.id);
    selectProviderAccount("claude", "/repo/two", work.id);

    expect(removeProviderAccount("claude", work.id)).toBe(true);
    expect(providerAccountExists("claude", work.id)).toBe(false);
    expect(selectedProviderAccountId("claude", "/repo/one")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
    expect(selectedProviderAccountId("claude", "/repo/two")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });

  it("renames but does not remove the provider-owned default account", () => {
    expect(renameProviderAccount("codex", "default", "  Personal  ")).toEqual({
      id: DEFAULT_PROVIDER_ACCOUNT_ID,
      provider: "codex",
      label: "Personal",
      isDefault: true,
    });
    expect(removeProviderAccount("codex", "default")).toBe(false);
    expect(providerAccounts("codex")[0]?.label).toBe("Personal");
  });

  it("preserves a custom default name when named profiles change", () => {
    renameProviderAccount("claude", "default", "Primary");
    saveProviderAccount({
      id: "account-work",
      provider: "claude",
      label: "Work",
    });
    removeProviderAccount("claude", "account-work");

    expect(providerAccounts("claude")[0]?.label).toBe("Primary");
  });
});

describe("provider account sign-in kind", () => {
  it("persists an API-key account and keeps its kind through a rename", () => {
    const account = newProviderAccount("codex", "Team", "apiKey");
    expect(account.auth).toBe("apiKey");
    saveProviderAccount(account);

    expect(providerAccounts("codex")[1]).toEqual({
      id: account.id,
      provider: "codex",
      label: "Team",
      auth: "apiKey",
    });
    expect(providerAccountAuth("codex", account.id)).toBe("apiKey");

    renameProviderAccount("codex", account.id, "Team keys");
    expect(providerAccounts("codex")[1]).toMatchObject({
      label: "Team keys",
      auth: "apiKey",
    });
    const stored = JSON.parse(
      localStorage.getItem("watchman.providerAccounts.v1") ?? "{}",
    );
    expect(stored.codex).toEqual([
      { id: account.id, provider: "codex", label: "Team keys", auth: "apiKey" },
    ]);
  });

  it("reads accounts saved without a kind as subscription, unchanged", () => {
    localStorage.setItem(
      "watchman.providerAccounts.v1",
      JSON.stringify({
        claude: [{ id: "account-old", provider: "claude", label: "Old" }],
      }),
    );

    expect(providerAccounts("claude")[1]).toEqual({
      id: "account-old",
      provider: "claude",
      label: "Old",
    });
    expect(providerAccountAuth("claude", "account-old")).toBe("subscription");
    expect(isApiKeyAccount(providerAccounts("claude")[1])).toBe(false);
    expect(newProviderAccount("claude", "New")).not.toHaveProperty("auth");
  });

  it("normalizes unknown kinds to subscription and never marks the default", () => {
    localStorage.setItem(
      "watchman.providerAccounts.v1",
      JSON.stringify({
        claude: [
          { id: "default", label: "Mine", auth: "apiKey" },
          { id: "account-a", label: "A", auth: "password" },
          { id: "account-b", label: "B", auth: 1 },
        ],
      }),
    );

    const accounts = providerAccounts("claude");
    expect(accounts.map((account) => account.auth)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(providerAccountAuth("claude", undefined)).toBe("subscription");
    expect(providerAccountAuth("claude", "account-missing")).toBe(
      "subscription",
    );

    // Saving another account rewrites storage without the bogus kinds.
    saveProviderAccount(newProviderAccount("claude", "C"));
    const stored = JSON.parse(
      localStorage.getItem("watchman.providerAccounts.v1") ?? "{}",
    );
    for (const entry of stored.claude) expect(entry).not.toHaveProperty("auth");
  });
});

describe("antigravity accounts and changeable default account", () => {
  it("supports antigravity as a multi-account provider", () => {
    expect(PROVIDER_ACCOUNT_PROVIDERS).toEqual(["claude", "codex", "antigravity"]);
    expect(supportsProviderAccounts("antigravity")).toBe(true);
    saveProviderAccount({
      id: "account-agy-work",
      provider: "antigravity",
      label: "Work AGY",
    });
    expect(providerAccounts("antigravity").map((a) => a.id)).toEqual([
      DEFAULT_PROVIDER_ACCOUNT_ID,
      "account-agy-work",
    ]);
  });

  it("persists a changeable default account per provider and uses it when a project has no override", () => {
    saveProviderAccount({
      id: "account-work",
      provider: "claude",
      label: "Work",
    });
    saveProviderAccount({
      id: "account-alt",
      provider: "claude",
      label: "Alt",
    });

    expect(defaultProviderAccountId("claude")).toBe(DEFAULT_PROVIDER_ACCOUNT_ID);
    expect(isDefaultProviderAccount("claude", undefined)).toBe(true);
    expect(isDefaultProviderAccount("claude", "account-work")).toBe(false);

    setDefaultProviderAccount("claude", "account-work");
    expect(defaultProviderAccountId("claude")).toBe("account-work");
    expect(isDefaultProviderAccount("claude", "account-work")).toBe(true);
    expect(isDefaultProviderAccount("claude", DEFAULT_PROVIDER_ACCOUNT_ID)).toBe(false);
    // Built-in default profile retains isDefault for remove protection.
    expect(providerAccounts("claude")[0]?.isDefault).toBe(true);
    expect(providerAccounts("claude")[1]?.isDefault).toBeUndefined();

    // Unconfigured project falls back to chosen default; explicit project override wins.
    expect(selectedProviderAccountId("claude", "/repo/fresh")).toBe("account-work");
    selectProviderAccount("claude", "/repo/pinned", "account-alt");
    expect(selectedProviderAccountId("claude", "/repo/pinned")).toBe("account-alt");

    // Ignores unknown ids.
    setDefaultProviderAccount("claude", "account-missing");
    expect(defaultProviderAccountId("claude")).toBe("account-work");

    // Removing the chosen default resets back to built-in default.
    expect(removeProviderAccount("claude", "account-work")).toBe(true);
    expect(defaultProviderAccountId("claude")).toBe(DEFAULT_PROVIDER_ACCOUNT_ID);
    expect(selectedProviderAccountId("claude", "/repo/fresh")).toBe(
      DEFAULT_PROVIDER_ACCOUNT_ID,
    );
  });

  it("clears saved project selections for that provider when setting a new default account", () => {
    saveProviderAccount({
      id: "account-work",
      provider: "claude",
      label: "Work",
    });
    saveProviderAccount({
      id: "account-alt",
      provider: "claude",
      label: "Alt",
    });
    saveProviderAccount({
      id: "codex-work",
      provider: "codex",
      label: "Codex Work",
    });

    selectProviderAccount("claude", "/repo/one", DEFAULT_PROVIDER_ACCOUNT_ID);
    selectProviderAccount("claude", "/repo/two", "account-alt");
    selectProviderAccount("codex", "/repo/one", "codex-work");

    setDefaultProviderAccount("claude", "account-work");

    expect(selectedProviderAccountId("claude", "/repo/one")).toBe("account-work");
    expect(selectedProviderAccountId("claude", "/repo/two")).toBe("account-work");
    expect(selectedProviderAccountId("codex", "/repo/one")).toBe("codex-work");
  });

  it("notifies subscribers when default accounts change across windows", () => {
    const listener = vi.fn();
    const unsub = subscribeProviderAccounts(listener);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "watchman.providerDefaultAccounts.v1",
      }),
    );
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("restores saved antigravity multi-accounts from disk after localStorage is cleared", () => {
    localStorage.clear();
    const res = mergePersistedProviderAccounts({
      accounts: {
        antigravity: [
          { id: "account-4d6c51a6", provider: "antigravity", label: "Work Agy" },
          { id: "account-ec220c39", provider: "antigravity", label: "Personal Agy" },
        ],
      },
      defaults: { antigravity: "account-4d6c51a6" },
    });
    expect(res.changedLocal).toBe(true);
    expect(providerAccounts("antigravity").map((a) => [a.id, a.label])).toEqual([
      [DEFAULT_PROVIDER_ACCOUNT_ID, "Default account"],
      ["account-4d6c51a6", "Work Agy"],
      ["account-ec220c39", "Personal Agy"],
    ]);
    expect(defaultProviderAccountId("antigravity")).toBe("account-4d6c51a6");
  });
});
