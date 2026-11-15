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

const { AgentsPage } = await import("./AgentsSettings");
const { loadHeartbeatMinutes, loadQuestionPopups, loadRoadmapContinuation } = await import("../model/agentSettings");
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

async function pick(id: string, label: string) {
  await act(async () => row(id).querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) => node.textContent?.trim() === label);
  await act(async () => option!.click());
}

describe("the Agents page", () => {
  // Fails if a setting indexed for the page is missing, or a row has no one-line explanation.
  it("holds every agent setting, each with its explanation", () => {
    const ids = SETTINGS_INDEX.filter((entry) => entry.section === "agents").map((entry) => entry.id);
    expect(ids).toEqual(
      expect.arrayContaining(["agent-heartbeat", "subagent-limit", "roadmap-continuation", "question-popups", "orchestration-engine", "auto-worktree"]),
    );
    for (const id of ids) {
      expect(row(id), id).not.toBeNull();
      expect(row(id).querySelector("p")?.textContent?.length ?? 0, id).toBeGreaterThan(20);
    }
    expect(row("subagent-limit").textContent).toContain(
      "Each agent builds the same code in its own worktree, so more only makes everything slower.",
    );
  });

  // Fails if the heartbeat's interval is not shown as ten minutes or a pick is not kept.
  it("sets the heartbeat's interval", async () => {
    expect(row("agent-heartbeat").textContent).toContain("10 minutes");
    await pick("agent-heartbeat", "30 minutes");
    expect(loadHeartbeatMinutes()).toBe(30);
  });

  // Fails if the limit is not the engine's, or a pick is not saved there.
  it("reads the sub-agent limit from the engine and saves a pick there", async () => {
    expect(limit.fetch).toHaveBeenCalledTimes(1);
    expect(row("subagent-limit").textContent).toContain("2 (default)");
    await pick("subagent-limit", "3");
    expect(limit.save).toHaveBeenCalledWith(3);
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
    expect(row("roadmap-continuation").textContent).toContain("The memory engine keeps this switch");
    await act(async () => toggle("Roadmap continuation").click());
    expect(continuation.save).toHaveBeenCalledWith(false);
    continuation.save.mockRejectedValueOnce(new Error("the memory engine did not answer"));
    await act(async () => toggle("Roadmap continuation").click());
    expect(continuation.save).toHaveBeenLastCalledWith(true);
    expect(loadRoadmapContinuation()).toBe(false);
    expect(row("roadmap-continuation").textContent).toContain("the memory engine did not answer");
  });
});
