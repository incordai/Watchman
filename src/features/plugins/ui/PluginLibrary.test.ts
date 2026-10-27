// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filterPlugins, updateSummary, type OfficialPlugin, type PluginUpdate } from "../model/pluginLibrary";
import { PluginLibrary } from "./PluginLibrary";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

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

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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

  it("filters by words and category", () => {
    const all = [plugin("a", { category: "design" }), plugin("b", { description: "security review" })];
    expect(filterPlugins(all, "SECURITY", "").map((p) => p.name)).toEqual(["b"]);
    expect(filterPlugins(all, "", "design").map((p) => p.name)).toEqual(["a"]);
  });
});
