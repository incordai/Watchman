// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveProviderAccount } from "../../providers/model/providerAccounts";
import { UsageLimitAccountPicker } from "./UsageLimitAccountPicker";
import { UsageLimitNotice } from "./UsageLimitNotice";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderNotice(accountId: string | undefined) {
  const onSelect = vi.fn();
  await act(async () =>
    root.render(
      createElement(UsageLimitNotice, {
        limit: { resetsAt: Date.now() + 3_600_000 },
        accountPicker: createElement(UsageLimitAccountPicker, {
          harness: "codex",
          accountId,
          onSelect,
        }),
      }),
    ),
  );
  return onSelect;
}

const accountButton = () =>
  container.querySelector<HTMLButtonElement>(
    'button[aria-label="Choose another account"]',
  );

describe("usage limit account picker", () => {
  it("offers the provider's other accounts and continues on the one picked", async () => {
    saveProviderAccount({ id: "account-work", provider: "codex", label: "Work" });
    const onSelect = await renderNotice("default");

    await act(async () => accountButton()!.click());
    const options = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ];
    // The limited account itself is not offered.
    expect(options.map((option) => option.textContent)).toEqual(["Work"]);

    await act(async () => options[0].click());
    expect(onSelect).toHaveBeenCalledWith("account-work");
  });

  it("stays out of the notice when the provider has no other account", async () => {
    await renderNotice(undefined);
    expect(container.querySelector("[data-usage-limit]")).not.toBeNull();
    expect(accountButton()).toBeNull();
  });
});
