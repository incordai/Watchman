// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadErrorNotices, resetErrorNoticesForTests } from "../../notifications/model/errorNotices";
import {
  filterPlugins,
  healthBadge,
  maintainPluginsWhenDue,
  reportPluginHealth,
  updateSummary,
  type OfficialPlugin,
  type PluginHealth,
  type PluginUpdate,
} from "../model/pluginLibrary";
import { PluginLibrary } from "./PluginLibrary";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  healthListeners: [] as ((event: { payload: unknown }) => void)[],
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
    if (event === "claude-plugins-health") mocks.healthListeners.push(handler);
    return () => undefined;
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

function healthOf(
  id: string,
  status: PluginHealth["status"],
  patch: Partial<PluginHealth> = {},
): PluginHealth {
  return { id, scope: "user", projectPath: null, status, missing: [], reason: null, ...patch };
}

/** The backend's HEALTH_EVENT, as each step of a check or repair sends it. */
const sendHealth = (health: PluginHealth[]) =>
  act(async () => mocks.healthListeners.forEach((handler) => handler({ payload: health })));

const notices = () => loadErrorNotices().map((n) => `${n.title}: ${n.detail}`);

function plugin(name: string, patch: Partial<OfficialPlugin> = {}): OfficialPlugin {
  return {
    name,
    description: `${name} does things`,
    version: "1.0",
    installCount: 10,
    author: "Anthropic",
    category: "development",
    homepage: null,
    partnerRepo: null,
    installed: false,
    enabled: false,
    ...patch,
  };
}

function update(name: string, outcome: PluginUpdate["outcome"], patch: Partial<PluginUpdate> = {}): PluginUpdate {
  return { name, outcome, oldVersion: "1.0", newVersion: "1.0", message: "", ...patch };
}

let root: Root;
let host: HTMLDivElement;
let plugins: OfficialPlugin[];
let health: PluginHealth[];
let autoRun: unknown;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.healthListeners.length = 0;
  reportPluginHealth([]);
  resetErrorNoticesForTests();
  health = [];
  autoRun = null;
  plugins = [
    plugin("code-review", { installed: true, enabled: true }),
    plugin("agentforce-adlc", {
      author: "Salesforce",
      partnerRepo: "https://github.com/SalesforceAIResearch/agentforce-adlc.git",
      installCount: 1536,
    }),
  ];
  mocks.invoke.mockReset().mockImplementation(async (command: string, args?: { name: string; action: string }) => {
    if (command === "claude_plugins_list") return structuredClone(plugins);
    if (command === "claude_plugin_action" && args) {
      plugins = plugins.map((p) =>
        p.name === args.name ? { ...p, installed: args.action !== "uninstall", enabled: args.action === "install" } : p,
      );
      return undefined;
    }
    if (command === "claude_plugins_update") return [update("code-review", "upToDate")];
    if (command === "claude_plugins_health") return structuredClone(health);
    if (command === "claude_plugins_auto_update") return structuredClone(autoRun);
    throw new Error(`unexpected ${command}`);
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const rows = () => [...host.querySelectorAll("li")];
const row = (name: string) => rows().find((li) => li.textContent?.includes(name))!;
const button = (li: Element, label: string) =>
  [...li.querySelectorAll("button")].find((b) => b.textContent === label)!;

describe("Settings › Plugins", () => {
  it("lists the official plugins, installed first, partners marked", async () => {
    await act(async () => root.render(createElement(PluginLibrary)));
    expect(rows().map((li) => li.querySelector(".font-medium")?.textContent)).toEqual([
      "code-review",
      "agentforce-adlc",
    ]);
    expect(row("agentforce-adlc").textContent).toContain("Partner");
    expect(row("code-review").textContent).toContain("Installed");
    expect(row("code-review").textContent).not.toContain("Partner");
  });

  it("installs a plugin through Claude Code by name, then shows it installed", async () => {
    await act(async () => root.render(createElement(PluginLibrary)));
    await act(async () => button(row("agentforce-adlc"), "Install").click());
    expect(mocks.invoke).toHaveBeenCalledWith("claude_plugin_action", { name: "agentforce-adlc", action: "install" });
    expect(row("agentforce-adlc").textContent).toContain("Installed");
  });

  it("offers no Update on a plugin; one check reports what it found", async () => {
    await act(async () => root.render(createElement(PluginLibrary)));
    expect(button(row("code-review"), "Update")).toBeUndefined();
    const check = [...host.querySelectorAll("button")].find((b) => b.textContent === "Check for updates")!;
    await act(async () => check.click());
    expect(mocks.invoke).toHaveBeenCalledWith("claude_plugins_update");
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      "The installed plugin is at the latest version.",
    );
  });

  it("sums up an update check", () => {
    expect(
      updateSummary([
        update("greptile", "updated", { oldVersion: "1.2.3", newVersion: "1.2.4" }),
        update("code-review", "upToDate"),
        update("gone", "failed", { message: "Plugin not found" }),
      ]),
    ).toEqual([
      "Updated greptile (1.2.3 → 1.2.4).",
      "1 already at the latest version.",
      "Couldn't update gone: Plugin not found",
      "Start a new Claude session to use the updates.",
    ]);
    expect(updateSummary([])).toEqual(["No official plugins are installed."]);
  });

  it("shows a broken plugin's repair in place of Installed, step by step", async () => {
    health = [healthOf("code-review@claude-plugins-official", "repairing", { missing: ["hooks/run.sh"] })];
    await act(async () => root.render(createElement(PluginLibrary)));
    expect(row("code-review").textContent).toContain("Broken — repairing");
    expect(row("code-review").textContent).not.toContain("Installed");

    await sendHealth([healthOf("code-review@claude-plugins-official", "repaired")]);
    expect(row("code-review").textContent).toContain("Repaired");
    expect(row("code-review").textContent).not.toContain("Broken");

    await sendHealth([
      healthOf("code-review@claude-plugins-official", "repairFailed", { reason: "Plugin not found in marketplace" }),
    ]);
    expect(row("code-review").textContent).toContain("Broken — repair failed: Plugin not found in marketplace");

    await sendHealth([healthOf("code-review@claude-plugins-official", "ok")]);
    expect(row("code-review").textContent).toContain("Installed");
    expect(row("code-review").textContent).not.toContain("Broken");
  });

  it("the manual check raises a card for a repair that failed", async () => {
    await act(async () => root.render(createElement(PluginLibrary)));
    health = [
      healthOf("code-review@claude-plugins-official", "repairFailed", {
        missing: ["hooks/sg-python.sh"],
        reason: "Still missing after reinstalling: hooks/sg-python.sh",
      }),
    ];
    const check = [...host.querySelectorAll("button")].find((b) => b.textContent === "Check for updates")!;
    await act(async () => check.click());
    expect(notices()).toEqual([
      "Couldn't repair the code-review@claude-plugins-official plugin: Still missing after reinstalling: hooks/sg-python.sh",
    ]);
    expect(row("code-review").textContent).toContain("Broken — repair failed: Still missing after reinstalling");
  });

  it("the background run reports only when it ran, and a mended plugin clears its card", async () => {
    await maintainPluginsWhenDue();
    expect(mocks.invoke).toHaveBeenCalledWith("claude_plugins_auto_update");
    expect(notices()).toEqual([]);

    autoRun = {
      updates: [],
      updateError: null,
      health: [
        healthOf("incord-memory@incord", "repairFailed", { missing: ["hooks/x.sh"] }),
        healthOf("code-review@claude-plugins-official", "repaired"),
      ],
    };
    await maintainPluginsWhenDue();
    expect(notices()).toEqual(["Couldn't repair the incord-memory@incord plugin: missing hooks/x.sh"]);

    autoRun = { updates: [], updateError: null, health: [healthOf("incord-memory@incord", "ok")] };
    await maintainPluginsWhenDue();
    expect(notices()).toEqual([]);

    mocks.invoke.mockRejectedValueOnce(new Error("no backend"));
    await expect(maintainPluginsWhenDue()).resolves.toBeUndefined();
  });

  it("badges the worst install of an official plugin only", () => {
    const found = [
      healthOf("security-guidance@claude-plugins-official", "repaired"),
      healthOf("security-guidance@claude-plugins-official", "repairFailed", {
        scope: "project",
        reason: "The project it is installed in is gone: /p",
      }),
      healthOf("security-guidance@other-market", "repairing"),
    ];
    expect(healthBadge(found, "security-guidance")).toBe(
      "Broken — repair failed: The project it is installed in is gone: /p",
    );
    expect(healthBadge(found, "code-review")).toBeNull();
    expect(healthBadge([healthOf("x@claude-plugins-official", "ok")], "x")).toBeNull();
  });

  it("filters by words and category", () => {
    const all = [plugin("a", { category: "design" }), plugin("b", { description: "security review" })];
    expect(filterPlugins(all, "SECURITY", "").map((p) => p.name)).toEqual(["b"]);
    expect(filterPlugins(all, "", "design").map((p) => p.name)).toEqual(["a"]);
  });
});
