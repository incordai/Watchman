// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHarnessModelOverlays, setHarnessModels, type ModelSetting } from "../../sessions/model/models";
import { HARNESSES } from "../../sessions/model/session";
import { modelsFromCopilotIds } from "../../../integrations/harness/providers/copilot/copilotProtocol";
import { setHarnessAvailability, type HarnessAvailability } from "../../../integrations/harness/core/availabilityState";

type EngineModels = Record<string, Record<string, { model: string; effort: string }>>;

const engine = vi.hoisted(() => ({
  state: { titles: {}, auditor: {}, proxy: {} } as Record<string, Record<string, { model: string; effort: string }>>,
  posts: [] as Record<string, Record<string, { model: string; effort: string }>>[],
}));
vi.mock("../../memory/model/memoryEngine", () => ({
  engineJson: vi.fn(async (_path: string, init?: { json?: EngineModels }) => {
    if (init?.json) {
      engine.state = init.json;
      engine.posts.push(init.json);
    }
    return engine.state;
  }),
}));

const { AgentModelsSettings } = await import("./AgentModelsSettings");

/*
 * SPEC CHANGED (owner 2026-11-20: EVERY model setting is the orchestrator's: a tab per source, and on each tab BOTH a
 * model picker AND an effort picker; a background job defaults to the LOWEST effort). The job models page has the same
 * tabs and an effort on each, for the background jobs and the engine's three; a CLI not installed says not available.
 */

const select = (id: string, values: string[]): ModelSetting => ({
  id,
  label: "Effort",
  kind: "select",
  value: values[values.length - 1]!,
  options: values.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) })),
});

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(createElement(AgentModelsSettings));
  });
  await act(async () => {});
}

const triggers = () => [...container.querySelectorAll<HTMLButtonElement>("button[aria-label*=' effort on ']")].map((b) => b.getAttribute("aria-label")!);
const tabs = () => [...container.querySelectorAll<HTMLButtonElement>("[role=tab]")].map((tab) => tab.textContent);
const clickTab = async (name: string) => {
  const tab = [...container.querySelectorAll<HTMLButtonElement>("[role=tab]")].find((entry) => entry.textContent?.startsWith(name))!;
  await act(async () => tab.click());
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  engine.state = { titles: {}, auditor: {}, proxy: {} };
  engine.posts.length = 0;
  setHarnessAvailability({ ...Object.fromEntries(HARNESSES.map((id) => [id, false])), local: false, claude: true } as HarnessAvailability);
  setHarnessModels("claude", [
    { id: "claude:haiku", nativeId: "haiku", name: "Haiku", harness: "claude", settings: [select("effort", ["low", "medium", "high"])] },
  ]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  resetHarnessModelOverlays();
});

describe("Settings › Agents › Job models", () => {
  it("has the orchestrator's tabs, a CLI not installed marked not available via aria-label", async () => {
    await render();
    expect(tabs()).toEqual([
      "Claude",
      "Codex",
      "Antigravity",
      "Copilot",
      "Incode",
      "Local",
      "Manthan",
    ]);
    const ariaLabels = [...container.querySelectorAll('[role=tab]')].map((el) => el.getAttribute("aria-label"));
    expect(ariaLabels).toEqual([
      "Claude",
      "Codex (not available)",
      "Antigravity (not available)",
      "Copilot (not available)",
      "Incode (not available)",
      "Local (not available)",
      "Manthan",
    ]);
  });

  it("has a model AND an effort picker for each job on every tab, installed or not", async () => {
    await render();
    for (const title of ["Claude", "Codex", "Antigravity", "Copilot", "Incode", "Local"]) {
      await clickTab(title);
      const efforts = triggers().filter((label) => label.includes(`effort on ${title}:`));
      // The background jobs and the engine's titles, auditor and proxy: four jobs, each with its effort.
      expect(efforts.map((label) => label.split(" effort on ")[0])).toEqual([
        "Background jobs",
        "Titles and prompt reader",
        "Auditor and Insi",
        "Proxy",
      ]);
    }
  });

  it("shows LOW by default on an installed CLI, and writes it to the engine for each job", async () => {
    await render();
    expect(triggers()).toContain("Background jobs effort on Claude: Low");
    expect(triggers()).toContain("Titles and prompt reader effort on Claude: Low");
    // The engine runs the model's own default when none is kept, so low is written once.
    expect(engine.state).toEqual({
      titles: { claude: { model: "", effort: "low" } },
      auditor: { claude: { model: "", effort: "low" } },
      proxy: { claude: { model: "", effort: "low" } },
    });
  });

  it("keeps an effort the engine already holds, and saves a new one for the background jobs and the engine's", async () => {
    engine.state = { titles: { claude: { model: "haiku", effort: "high" } }, auditor: {}, proxy: {} };
    await render();
    expect(triggers()).toContain("Titles and prompt reader effort on Claude: High");
    expect(engine.state.titles.claude).toEqual({ model: "haiku", effort: "high" });

    const pick = async (trigger: string, option: string) => {
      const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label")?.startsWith(trigger))!;
      await act(async () => button.click());
      const choice = [...document.querySelectorAll<HTMLButtonElement>("[role=option]")].find((o) => o.textContent === option)!;
      await act(async () => choice.click());
    };
    await pick("Background jobs effort on Claude", "Medium");
    expect(JSON.parse(localStorage.getItem("watchman.backgroundEfforts") ?? "{}")).toEqual({ claude: "medium" });
    await pick("Proxy effort on Claude", "High");
    expect(engine.state.proxy.claude).toEqual({ model: "", effort: "high" });
  });

  it("offers Local its three levels, low by default, and Copilot's Auto none", async () => {
    setHarnessAvailability({ ...Object.fromEntries(HARNESSES.map((id) => [id, false])), local: true, claude: true, copilot: true } as HarnessAvailability);
    setHarnessModels("local", [{ id: "local:incord-mini", nativeId: "incord-mini", name: "Incord Mini", harness: "local" }]);
    setHarnessModels("copilot", modelsFromCopilotIds(["gpt-6.2-sol"]));
    await render();
    await clickTab("Local");
    expect(triggers()).toContain("Background jobs effort on Local: Low (no thinking)");
    const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label")?.startsWith("Background jobs effort on Local"))!;
    await act(async () => button.click());
    expect([...document.querySelectorAll("[role=option]")].map((o) => o.textContent)).toEqual([
      "High (more thinking)",
      "Medium (a little thinking)",
      "Low (no thinking)",
    ]);
    await clickTab("Copilot");
    // Auto (no model chosen) takes no effort; a named Copilot model is picked below and takes its levels.
    expect(triggers()).toContain("Background jobs effort on Copilot: No effort (Auto takes none)");
  });
});

describe("a job row with no model pinned names the model it runs, at the job's own level", () => {
  // The owner's table, 2026-11-27: each job follows the service in use at its own level (titles background, proxy coder,
  // auditor auditor), and the row shows the model's name alone (Inmem `job_model_in` is the same rule). Fails if a row
  // names another model than the one that runs, or says anything but the name.
  it("names the service's level model on Incode, and the job's own default on a CLI", async () => {
    const { followLabel } = await import("./AgentModelsSettings");
    setHarnessAvailability({ ...Object.fromEntries(HARNESSES.map((id) => [id, false])), local: false, claude: true, incode: true } as HarnessAvailability);
    setHarnessModels("claude", [
      { id: "claude:claude-opus-5-5", nativeId: "claude-opus-5-5", name: "Opus 5.5", harness: "claude" },
      { id: "claude:claude-sonnet-5-5", nativeId: "claude-sonnet-5-5", name: "Sonnet 5.5", harness: "claude" },
      { id: "claude:claude-haiku-5-5", nativeId: "claude-haiku-5-5", name: "Haiku 5.5", harness: "claude" },
    ]);
    setHarnessModels(
      "incode",
      ["glm-5.3", "glm-5.3-prime", "glm-5.3-flash", "glm-5.3-flashx"].map((id) => ({
        id: `incode:zai::${id}`,
        nativeId: `zai::${id}`,
        name: id.toUpperCase(),
        harness: "incode" as const,
      })),
    );
    const none = { titles: {}, auditor: {}, proxy: {} };
    expect(followLabel("incode", "proxy", none, "incode", "zai::glm-5.3")).toBe("GLM-5.3");
    expect(followLabel("incode", "titles", none, "incode", "zai::glm-5.3")).toBe("GLM-5.3-FLASH");
    expect(followLabel("incode", "auditor", none, "incode", "zai::glm-5.3")).toBe("GLM-5.3-PRIME");
    expect(followLabel("claude", "proxy", none, "claude", "claude-opus-5-5"), "the job's own level, not the model picked").toBe("Sonnet 5.5");
    expect(followLabel("claude", "titles", none, "claude", "claude-opus-5-5")).toBe("Haiku 5.5");
    expect(followLabel("incode", "proxy", none, "claude", "claude-opus-5-5"), "Incode on Claude: Claude's proxy model").toBe("Sonnet 5.5");
    const pinnedOnClaude = { ...none, proxy: { claude: { model: "claude-opus-5-5", effort: "" } } };
    expect(followLabel("incode", "proxy", pinnedOnClaude, "claude", "claude-opus-5-5"), "the CLI's pin").toBe("Opus 5.5");
  });
});

describe("every API service's job row has its high/low", () => {
  // The owner, 2026-11-27: every place an agent runs has its high/low. An API service runs at Incode's levels (Incode passes
  // the level on as --effort); a job runs at the lowest unless one is picked. Fails if an API service's job gets no effort
  // written, Incode's "the model's own" entry is taken for a level, or a saved level is overwritten.
  it("writes the lowest of Incode's levels for each service with none, and keeps one that is saved", async () => {
    const { withLowEfforts } = await import("./AgentModelsSettings");
    setHarnessModels("incode", [
      { id: "incode:zai::glm-5.3", nativeId: "zai::glm-5.3", name: "GLM-5.3", harness: "incode", settings: [select("effort", ["default", "low", "medium", "high"])] },
    ]);
    const saved = { titles: {}, auditor: {}, proxy: { "api:z-ai": { model: "", effort: "high" } } };
    const filled = withLowEfforts(saved, [], ["api:z-ai", "api:openrouter"]);
    expect(filled.titles["api:z-ai"]).toEqual({ model: "", effort: "low" });
    expect(filled.auditor["api:openrouter"]).toEqual({ model: "", effort: "low" });
    expect(filled.proxy["api:z-ai"], "a saved level is kept").toEqual({ model: "", effort: "high" });
    expect(withLowEfforts(filled, [], ["api:z-ai", "api:openrouter"]), "nothing missing: unchanged").toBe(filled);
  });
});
