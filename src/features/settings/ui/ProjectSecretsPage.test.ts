// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const secretsMock = vi.hoisted(() => ({
  byFolder: new Map<string, { name: string; kind: string; file: string; line: number }[]>(),
  setCalls: [] as { folder: string; name: string; value: string }[],
  removeCalls: [] as { folder: string; name: string }[],
}));

vi.mock("../model/projectSecrets", () => ({
  projectSecrets: vi.fn(async (folder: string) => secretsMock.byFolder.get(folder) ?? []),
  setProjectSecret: vi.fn(async (folder: string, name: string, value: string) => {
    secretsMock.setCalls.push({ folder, name, value });
    const list = secretsMock.byFolder.get(folder) ?? [];
    if (!list.some((s) => s.name === name)) {
      secretsMock.byFolder.set(folder, [...list, { name, kind: "api_key", file: "", line: 0 }]);
    }
  }),
  removeProjectSecret: vi.fn(async (folder: string, name: string) => {
    secretsMock.removeCalls.push({ folder, name });
    const list = secretsMock.byFolder.get(folder) ?? [];
    secretsMock.byFolder.set(folder, list.filter((s) => s.name !== name));
  }),
  secretDescription: (s: { kind: string; file: string; line: number }) =>
    s.file ? `${s.kind} in ${s.file}:${s.line}` : s.kind,
}));

import { ProjectSecretsPage } from "./ProjectSecretsPage";
import { SettingsHeaderSlot } from "./settingsHeaderSlot";

function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("ProjectSecretsPage", () => {
  let container: HTMLDivElement;
  let headerSlot: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ projects: [] }), { status: 200 })),
    );
    secretsMock.byFolder.clear();
    secretsMock.setCalls = [];
    secretsMock.removeCalls = [];
    secretsMock.byFolder.set("/work/alpha", [{ name: "STRIPE_KEY", kind: "api_key", file: "", line: 0 }]);
    secretsMock.byFolder.set("/work/beta", [{ name: "DB_PASSWORD", kind: "password", file: "", line: 0 }]);
    headerSlot = document.createElement("div");
    headerSlot.dataset.settingsHeaderSlot = "";
    container = document.createElement("div");
    document.body.appendChild(headerSlot);
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    headerSlot.remove();
    vi.unstubAllGlobals();
  });

  async function flush(ticks = 4) {
    for (let i = 0; i < ticks; i++) {
      await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    }
  }

  it("renders a project dropdown in the Settings header bar (no tabs in the page) and switches full-page secrets cleanly", async () => {
    const recents = [
      { path: "/work/alpha", lastOpened: 2 },
      { path: "/work/beta", lastOpened: 1 },
    ];
    await act(async () => {
      root.render(
        createElement(
          SettingsHeaderSlot.Provider,
          { value: headerSlot },
          createElement(ProjectSecretsPage, { recents }),
        ),
      );
    });
    await flush();

    // No tabs inside the page body; dropdown lives in the Settings top header slot!
    expect(container.querySelector("[role=tablist]")).toBeNull();
    expect(container.querySelector("[data-secrets-project-picker]")).toBeNull();
    const picker = headerSlot.querySelector<HTMLButtonElement>("[data-secrets-project-picker]")!;
    expect(picker).not.toBeNull();
    expect(picker.textContent).toContain("alpha");
    expect(container.querySelector('[data-secret-row="STRIPE_KEY"]')).not.toBeNull();
    expect(container.querySelector('[data-secret-row="DB_PASSWORD"]')).toBeNull();

    // Open dropdown in header bar and switch to beta
    await act(async () => picker.click());
    await flush();
    const betaOption = document.querySelector<HTMLButtonElement>('[data-secrets-project-option="/work/beta"]')!;
    expect(betaOption).not.toBeNull();
    await act(async () => betaOption.click());
    await flush();
    expect(picker.textContent).toContain("beta");
    expect(container.querySelector('[data-secret-row="DB_PASSWORD"]')).not.toBeNull();
    expect(container.querySelector('[data-secret-row="STRIPE_KEY"]')).toBeNull();

    // Add a new secret with Name + Value
    const nameInput = container.querySelector<HTMLInputElement>("[data-secrets-name-input]")!;
    const valInput = container.querySelector<HTMLInputElement>("[data-secrets-value-input]")!;
    await act(async () => {
      setInput(nameInput, "OPENAI_KEY");
      setInput(valInput, "sk-test-123456");
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-secrets-add-submit]")!.click();
    });
    await flush();

    expect(secretsMock.setCalls).toEqual([
      { folder: "/work/beta", name: "OPENAI_KEY", value: "sk-test-123456" },
    ]);
    expect(container.querySelector('[data-secret-row="OPENAI_KEY"]')).not.toBeNull();
  });
});
