// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const limit = vi.hoisted(() => ({
  fetch: vi.fn(async () => ({ value: 2, min: 1, max: 3, fallback: 2 })),
  save: vi.fn(async (value: number) => ({ value, min: 1, max: 3, fallback: 2 })),
}));
vi.mock("../model/subagentLimit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/subagentLimit")>()),
  fetchSubagentLimit: limit.fetch,
  saveSubagentLimit: limit.save,
}));
// SPEC CHANGED (2026-11-15, the owner: the roadmap's continuation is the engine's switch): the toggle reads
// it from the engine and saves it there, so the page's engine calls are stood in for here.
const continuation = vi.hoisted(() => ({
  fetch: vi.fn(async () => true),
  save: vi.fn(async (on: boolean) => on),
}));
vi.mock("../model/roadmapContinuation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/roadmapContinuation")>()),
  fetchRoadmapContinuation: continuation.fetch,
  saveRoadmapContinuationOnEngine: continuation.save,
}));
const heartbeatTimeout = vi.hoisted(() => ({
  fetch: vi.fn(async () => ({ idleTimeoutSecs: 300, extendSecs: 300, retries: 1, fallbackModel: "" })),
  save: vi.fn(async (patch: Record<string, unknown>) => ({
    idleTimeoutSecs: 300,
    extendSecs: 300,
    retries: 1,
    fallbackModel: "",
    ...patch,
  })),
}));
vi.mock("../model/heartbeatTimeout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/heartbeatTimeout")>()),
  fetchHeartbeatTimeout: heartbeatTimeout.fetch,
  saveHeartbeatTimeout: heartbeatTimeout.save,
}));

const core = vi.hoisted(() => ({
  invoke: vi.fn(async (command: string, args?: { sessionIds?: string[] | null }) => {
    if (command !== "agent_memory") throw new Error(`unexpected ${command}`);
    return {
      sessions: [
        { sessionId: "a", bytes: 400 * 1024 ** 2, processes: 5 },
        { sessionId: "b", bytes: 500 * 1024 ** 2, processes: 3 },
      ],
      freeBytes: 2 * 1024 ** 3,
      totalBytes: 8 * 1024 ** 3,
      asked: args?.sessionIds,
    };
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: core.invoke }));

const { AgentsPage } = await import("./AgentsSettings");
const { loadCacheExpiryAction } = await import("../model/settings");
const { loadHeartbeatMinutes, loadQuestionPopups, loadRoadmapContinuation } = await import("../model/agentSettings");
const { loadIncodeTokenLimits } = await import("../model/incodeTokenLimits");
const { SETTINGS_INDEX } = await import("../model/settings");

/*
 * Settings › Agents (the owner, 2026-11-15): every agent setting on its own page, each with its one line,
 * the sub-agent limit read from and saved to the engine. Each case names what breaks it.
 */

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  limit.fetch.mockClear();
  limit.save.mockClear();
  continuation.fetch.mockClear();
  continuation.save.mockClear();
  heartbeatTimeout.fetch.mockClear();
  heartbeatTimeout.save.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(AgentsPage)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
});

const row = (id: string) => container.querySelector<HTMLElement>(`[data-setting-id="${id}"]`)!;
const toggle = (label: string) => container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!;

async function clickTab(label: string) {
  const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (node) => node.textContent?.trim() === label,
  );
  expect(tab, `tab "${label}"`).toBeDefined();
  await act(async () => tab!.click());
  await act(async () => undefined);
}

const tooltipOf = (node: HTMLElement) => node.querySelector<HTMLElement>("[title]")?.getAttribute("title") ?? "";

async function pick(id: string, label: string) {
  await act(async () => row(id).querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) => node.textContent?.trim() === label);
  await act(async () => option!.click());
}

describe("the Agents page", () => {
  // Fails if a setting indexed for the page is missing, or a row has no one-line explanation.
  it("holds every agent setting, each with its explanation", async () => {
    const ids = SETTINGS_INDEX.filter((entry) => entry.section === "agents").map((entry) => entry.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "agent-heartbeat",
        "agent-memory",
        "machine-memory",
        "subagent-limit",
        "cache-expiry",
        "roadmap-continuation",
        "question-popups",
        "auto-worktree",
        "coverage-tools",
        "coverage-memory",
        "coverage-cache",
      ]),
    );
    const seen = new Set<string>();
    const tabLabels = [...container.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')].map(
      (node) => node.textContent?.trim() ?? "",
    );
    for (const label of tabLabels) {
      await clickTab(label);
      for (const el of container.querySelectorAll<HTMLElement>("[data-setting-id]")) {
        const id = el.dataset.settingId!;
        seen.add(id);
        expect(tooltipOf(el).length, id).toBeGreaterThan(10);
      }
    }
    for (const id of ids) {
      expect(seen.has(id), id).toBe(true);
    }
    await clickTab("Helpers");
    expect(tooltipOf(row("subagent-limit"))).toContain(
      "Each agent builds the same code in its own worktree, so more only makes everything slower.",
    );
  });

  // Fails if the heartbeat's interval is not shown as ten minutes or a pick is not kept.
  it("sets the heartbeat's interval", async () => {
    expect(row("agent-heartbeat").textContent).toContain("10 minutes");
    await pick("agent-heartbeat", "30 minutes");
    expect(loadHeartbeatMinutes()).toBe(30);
  });

  // Fails if the activity stall timeout settings are not read from and saved to the engine.
  it("reads and saves activity heartbeat timeout settings on the engine", async () => {
    expect(heartbeatTimeout.fetch).toHaveBeenCalledTimes(1);
    expect(row("heartbeat-idle-timeout").textContent).toContain("5 minutes");
    await pick("heartbeat-idle-timeout", "10 minutes");
    expect(heartbeatTimeout.save).toHaveBeenCalledWith({ idleTimeoutSecs: 600 });
    await pick("heartbeat-stall-retries", "2 (3 attempts)");
    expect(heartbeatTimeout.save).toHaveBeenCalledWith({ retries: 2 });
  });

  // Fails if the limit is not the engine's, or a pick is not saved there.
  it("reads the sub-agent limit from the engine and saves a pick there", async () => {
    await clickTab("Helpers");
    expect(limit.fetch).toHaveBeenCalledTimes(1);
    expect(row("subagent-limit").textContent).toContain("Sub-agents at once2");
    expect(row("subagent-limit").textContent).not.toContain("(default)");
    await pick("subagent-limit", "3");
    expect(limit.save).toHaveBeenCalledWith(3);
  });

  // Fails if the page reads less than every running agent, or the totals and advice are not the measured ones.
  it("shows what the running agents use, the free memory, and advice beside the limit", async () => {
    await act(async () => undefined);
    expect(core.invoke).toHaveBeenCalledWith("agent_memory", { sessionIds: null });
    expect(row("agent-memory").textContent).toContain("2 agents use 900 MB in all");
    expect(row("machine-memory").textContent).toContain("2.0 GB of 8.0 GB");
    await clickTab("Helpers");
    expect(tooltipOf(row("subagent-limit"))).toContain("Each agent uses about 450 MB here; with 2.0 GB free, 2 at a time are safe.");
  });

  // The owner, 2026-11-15: every item works for every agent, and a provider that cannot be covered is
  // named. Fails if a gap is not said or a provider is left out of the cache list.
  it("names every provider a feature does not cover", async () => {
    await clickTab("Coverage");
    expect(tooltipOf(row("coverage-tools"))).toContain("OpenCode 2");
    expect(tooltipOf(row("coverage-memory"))).toContain("OpenCode 2");
    expect(tooltipOf(row("coverage-memory"))).toContain("terminal tab");
    const cache = tooltipOf(row("coverage-cache"));
    expect(cache).toContain("Claude: it reports the cache's lifetime each turn");
    expect(cache).toContain("Codex: 5 minutes, as its provider documents");
    for (const name of ["Cursor", "OpenCode", "Antigravity", "Grok", "Pi", "Hermes"]) expect(cache, name).toContain(name);
  });

  // Fails if the cache guard's setting is not on this page, or a pick is not kept.
  it("holds the cache guard's setting", async () => {
    expect(tooltipOf(row("cache-expiry"))).toContain("prompt cache runs out");
    await act(async () => [...row("cache-expiry").querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent === "Compact")!.click());
    expect(loadCacheExpiryAction()).toBe("compact");
  });

  // Fails if either switch does not save.
  it("turns roadmap continuation and question popups off", async () => {
    await act(async () => toggle("Roadmap continuation").click());
    await act(async () => toggle("Agent questions as popup cards").click());
    expect([loadRoadmapContinuation(), loadQuestionPopups()]).toEqual([false, false]);
  });

  // Fails if the roadmap's switch is not read from the engine, a change is not saved there, or a refusal
  // leaves the page showing what the engine did not take.
  it("reads the roadmap's switch from the engine and saves a change there", async () => {
    expect(continuation.fetch).toHaveBeenCalledTimes(1);
    expect(tooltipOf(row("roadmap-continuation"))).toContain("The memory engine keeps this switch");
    await act(async () => toggle("Roadmap continuation").click());
    expect(continuation.save).toHaveBeenCalledWith(false);
    continuation.save.mockRejectedValueOnce(new Error("the memory engine did not answer"));
    await act(async () => toggle("Roadmap continuation").click());
    expect(continuation.save).toHaveBeenLastCalledWith(true);
    expect(loadRoadmapContinuation()).toBe(false);
    expect(row("roadmap-continuation").textContent).toContain("the memory engine did not answer");
  });

  it("lets the user drag AI reply token and turn sliders from 30K up to Max", async () => {
    await clickTab("Limits");
    expect(row("incode-max-tokens").textContent).toContain("30K · 50K · 100K · Max");
    const slider = row("incode-max-tokens").querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(slider).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(slider, "1");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(loadIncodeTokenLimits().maxTokens).toBe(50_000);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(slider, "3");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(loadIncodeTokenLimits().maxTokens).toBe(0);
    expect(row("incode-max-tokens").textContent).toContain("Max");
  });
});
