// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const secretsMock = vi.hoisted(() => ({
  byFolder: new Map<string, { name: string; kind: string; file: string; line: number; env?: string; has_value?: boolean }[]>(),
  envByFolder: new Map<string, { files: { file: string; env: string; keys: string[]; production: boolean }[]; production_files: string[] }>(),
  profileByFolder: new Map<string, {
    github_url: string;
    live_url: string;
    staging_url: string;
    dev_url: string;
    build_cmd: string;
    test_cmd: string;
    deploy_cmd: string;
    servers: { env?: string; label: string; host: string; user: string; port: number; auth: string; remote_path: string; has_credential?: boolean }[];
  }>(),
  setCalls: [] as { folder: string; name: string; value: string; env?: string }[],
  removeCalls: [] as { folder: string; name: string; env?: string }[],
  importCalls: [] as { folder: string; stripFiles: boolean; includeProduction: boolean }[],
  serverSaveCalls: [] as Record<string, unknown>[],
  linksSaveCalls: [] as Record<string, unknown>[],
}));

vi.mock("../model/projectSecrets", () => ({
  projectSecrets: vi.fn(async (folder: string) => secretsMock.byFolder.get(folder) ?? []),
  projectProfile: vi.fn(
    async (folder: string) =>
      secretsMock.profileByFolder.get(folder) ?? {
        github_url: "",
        live_url: "",
        staging_url: "",
        dev_url: "",
        build_cmd: "",
        test_cmd: "",
        deploy_cmd: "",
        servers: [],
      },
  ),
  saveProjectProfileLinks: vi.fn(async (folder: string, links: Record<string, string>) => {
    secretsMock.linksSaveCalls.push({ folder, ...links });
  }),
  saveProjectServer: vi.fn(async (folder: string, server: Record<string, unknown>) => {
    secretsMock.serverSaveCalls.push({ folder, ...server });
  }),
  removeProjectServer: vi.fn(async () => undefined),
  scanProjectEnvFiles: vi.fn(
    async (folder: string) =>
      secretsMock.envByFolder.get(folder) ?? { files: [], production_files: [] },
  ),
  importProjectEnvFiles: vi.fn(
    async (folder: string, opts?: { stripFiles?: boolean; includeProduction?: boolean }) => {
      const stripFiles = opts?.stripFiles ?? false;
      const includeProduction = opts?.includeProduction ?? false;
      secretsMock.importCalls.push({ folder, stripFiles, includeProduction });
      return {
        files: [".env.development", ".env.production"],
        production_files: [".env.production"],
        imported: ["DEV_API_KEY (development)", "PROD_KEY (production)"],
        already_in_vault: [],
        stripped_files: stripFiles ? [".env.development", ".env.production"] : [],
      };
    },
  ),
  setProjectSecret: vi.fn(async (folder: string, name: string, value: string, env?: string) => {
    secretsMock.setCalls.push(env ? { folder, name, value, env } : { folder, name, value });
    const list = secretsMock.byFolder.get(folder) ?? [];
    const targetEnv = env ?? "default";
    const existing = list.find((s) => s.name === name && (s.env ?? "default") === targetEnv);
    if (existing) {
      secretsMock.byFolder.set(
        folder,
        list.map((s) =>
          s.name === name && (s.env ?? "default") === targetEnv ? { ...s, has_value: true } : s,
        ),
      );
    } else {
      secretsMock.byFolder.set(folder, [
        ...list,
        { name, kind: "api_key", file: "", line: 0, ...(env ? { env } : {}), has_value: true },
      ]);
    }
  }),
  removeProjectSecret: vi.fn(async (folder: string, name: string, env?: string) => {
    secretsMock.removeCalls.push(env ? { folder, name, env } : { folder, name });
    const list = secretsMock.byFolder.get(folder) ?? [];
    const targetEnv = env ?? "default";
    secretsMock.byFolder.set(
      folder,
      list.filter((s) => !(s.name === name && (s.env ?? "default") === targetEnv)),
    );
  }),
  secretDescription: (s: { kind: string; file: string; line: number; has_value?: boolean }) =>
    s.has_value === false ? `${s.kind} — missing` : s.file ? `${s.kind} in ${s.file}:${s.line}` : s.kind,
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
    secretsMock.envByFolder.clear();
    secretsMock.profileByFolder.clear();
    secretsMock.setCalls = [];
    secretsMock.removeCalls = [];
    secretsMock.importCalls = [];
    secretsMock.serverSaveCalls = [];
    secretsMock.linksSaveCalls = [];
    secretsMock.byFolder.set("/work/alpha", [{ name: "STRIPE_KEY", kind: "api_key", file: "", line: 0, has_value: true }]);
    secretsMock.byFolder.set("/work/beta", [{ name: "DB_PASSWORD", kind: "password", file: "", line: 0, has_value: true }]);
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

  it("pre-selects the active cwd project, highlights missing agent-requested secrets, and supports .env sync", async () => {
    const recents = [
      { path: "/work/alpha", lastOpened: 2 },
      { path: "/work/beta", lastOpened: 1 },
    ];
    secretsMock.byFolder.set("/work/beta", [
      { name: "DB_PASSWORD", kind: "password", file: "", line: 0, env: "default", has_value: true },
      { name: "MISSING_TOKEN", kind: "token", file: "", line: 0, env: "default", has_value: false },
      { name: "DB_PASSWORD", kind: "password", file: ".env.production", line: 1, env: "production", has_value: true },
    ]);
    secretsMock.envByFolder.set("/work/beta", {
      files: [
        { file: ".env.development", env: "development", keys: ["DEV_API_KEY"], production: false },
        { file: ".env.production", env: "production", keys: ["PROD_KEY"], production: true },
      ],
      production_files: [".env.production"],
    });

    await act(async () => {
      root.render(
        createElement(
          SettingsHeaderSlot.Provider,
          { value: headerSlot },
          createElement(ProjectSecretsPage, { cwd: "/work/beta", recents }),
        ),
      );
    });
    await flush();

    // Defaults directly to active cwd (/work/beta) instead of projects[0] (/work/alpha).
    const picker = headerSlot.querySelector<HTMLButtonElement>("[data-secrets-project-picker]")!;
    expect(picker.textContent).toContain("beta");
    expect(container.querySelector('[data-secret-missing="MISSING_TOKEN"]')).not.toBeNull();
    expect(container.querySelector('[data-secret-replace-btn="MISSING_TOKEN"]')?.textContent).toContain("Set value");
    expect(container.querySelector("[data-secrets-missing-count]")?.textContent).toContain("1 missing");

    // Shows detected env pills (Default, Development, Production) and switches to Production cleanly.
    const prodPill = container.querySelector<HTMLButtonElement>('[data-secrets-env-pill="production"]')!;
    expect(prodPill).not.toBeNull();
    await act(async () => prodPill.click());
    await flush();
    expect(container.querySelector("[data-secrets-prod-note]")).not.toBeNull();
    expect(container.querySelector('[data-secret-row="DB_PASSWORD"]')?.getAttribute("data-secret-env")).toBe("production");
    expect(container.querySelector('[data-secret-row="MISSING_TOKEN"]')).toBeNull();

    // Adding a secret while on Production passes env: "production".
    const nameInput = container.querySelector<HTMLInputElement>("[data-secrets-name-input]")!;
    const valInput = container.querySelector<HTMLInputElement>("[data-secrets-value-input]")!;
    await act(async () => {
      setInput(nameInput, "PROD_STRIPE_KEY");
      setInput(valInput, "sk_live_999999");
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-secrets-add-submit]")!.click();
    });
    await flush();
    expect(secretsMock.setCalls).toEqual([
      { folder: "/work/beta", name: "PROD_STRIPE_KEY", value: "sk_live_999999", env: "production" },
    ]);

    // Shows detected .env banner and invokes non-destructive multi-env sync.
    const syncBtn = container.querySelector<HTMLButtonElement>("[data-secrets-env-sync-btn]")!;
    expect(syncBtn).not.toBeNull();
    await act(async () => syncBtn.click());
    await flush();
    expect(secretsMock.importCalls).toEqual([
      { folder: "/work/beta", stripFiles: false, includeProduction: true },
    ]);
    expect(container.querySelector("[data-secrets-env-notice]")?.textContent).toContain("DEV_API_KEY");

    // Save a Production Server / SSH with auth dropdown = password
    const editServerBtn = container.querySelector<HTMLButtonElement>("[data-secrets-server-edit-btn]")!;
    await act(async () => editServerBtn.click());
    await flush();
    const hostInput = container.querySelector<HTMLInputElement>("[data-secrets-server-host]")!;
    const userInput = container.querySelector<HTMLInputElement>("[data-secrets-server-user]")!;
    const credInput = container.querySelector<HTMLInputElement>("[data-secrets-server-credential]")!;
    await act(async () => {
      setInput(hostInput, "62.171.168.196");
      setInput(userInput, "root");
      setInput(credInput, "super_secret_vps_pass");
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-secrets-server-save-btn]")!.click();
    });
    await flush();
    expect(secretsMock.serverSaveCalls).toEqual([
      {
        folder: "/work/beta",
        env: "production",
        label: "",
        host: "62.171.168.196",
        user: "root",
        port: 22,
        auth: "password",
        remote_path: "",
        credential: "super_secret_vps_pass",
      },
    ]);
  });
});
