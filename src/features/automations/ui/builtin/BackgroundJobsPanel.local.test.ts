// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/*
 * THE BACKGROUND JOBS OFFER INCORD MINI, AND THE PICKER SHOWS IT.
 *
 * The job could already run on the engine's own model (`builtinSetups.ts`
 * JOBS_HARNESSES), and its picker still hid it: the picker lists only providers
 * the availability probe found, and the probe asked about CLIs alone, so after
 * the app's first probe Incord Mini counted as "not installed". These run the
 * real probe, the real panel and the real picker; only the engine and the CLI
 * lookups are stood in.
 */

const engine = vi.hoisted(() => ({ body: {} as unknown, local: true, saved: null as Record<string, unknown> | null }));

vi.mock("../../../memory/model/backgroundAgents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../memory/model/backgroundAgents")>();
  return {
    ...actual,
    fetchJobs: async () => actual.parseJobs(engine.body),
    saveJobs: async (settings: Parameters<typeof actual.jobsBody>[0]) => {
      engine.saved = actual.jobsBody(settings);
      return actual.parseJobs({ ...(engine.body as object), settings: engine.saved });
    },
  };
});

// What the engine answers at /v1/memory/llm/status.
vi.mock("../../../../integrations/harness/providers/local/localText", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../integrations/harness/providers/local/localText")>();
  return { ...actual, localModelAvailable: async () => engine.local };
});

// Claude is installed; no other CLI is.
vi.mock("../../../../integrations/harness/core/child", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../integrations/harness/core/child")>();
  const missing = async () => {
    throw new Error("not installed");
  };
  const stubbed: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(actual)) {
    stubbed[name] = name.startsWith("resolve") && name.endsWith("Binary") ? missing : value;
  }
  return { ...stubbed, resolveClaudeBinary: async () => "claude" };
});

vi.mock("../../../../integrations/harness/core/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../integrations/harness/core/registry")>();
  return { ...actual, isLiveHarness: () => true, refreshHarnessCatalogs: () => Promise.resolve() };
});

vi.mock("../../../../shared/ui/Popover", () => ({
  Popover: ({ children, role, ...props }: { children: ReactNode; role?: string; "aria-label"?: string }) =>
    createElement("div", { role, "aria-label": props["aria-label"] }, children),
}));

const { probeHarnessAvailability, isHarnessAvailable } = await import("../../../../integrations/harness/core/availability");
const { BackgroundJobsPanel } = await import("./BackgroundJobsPanel");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const jobs = (agent: string, model: string) => ({
  settings: { mode: "local", agent, local_model: model, effort: "", service_model: null, max_calls: 100, interval_secs: 10 },
  env_locks: {},
});

async function open(body: unknown) {
  engine.body = body;
  await act(async () => {
    root.render(
      createElement(BackgroundJobsPanel, {
        isNew: false,
        defaults: { project: "", harness: "claude", model: "claude:sonnet-5" },
        onCancel: () => undefined,
      }),
    );
  });
}

/** The models the open picker lists, every provider tab visited. */
async function offered(): Promise<string[]> {
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  await act(async () => trigger.click());
  const modelRow = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("Model"));
  if (modelRow) await act(async () => modelRow.click());
  const names = new Set<string>();
  const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  for (const tab of tabs) {
    await act(async () => tab.click());
    for (const o of container.querySelectorAll('[role="option"]')) names.add(o.textContent ?? "");
  }
  return [...names];
}

it("lists Incord Mini in the background jobs' model picker once the engine says it can run it", async () => {
  engine.local = true;
  await probeHarnessAvailability({ force: true });

  await open(jobs("claude", "sonnet-5"));
  const models = await offered();
  expect(models.some((m) => m.includes("Incord Mini 2B")), `offered: ${models.join(", ")}`).toBe(true);
  expect(models.some((m) => m.includes("Sonnet")), "the CLIs stay offered").toBe(true);
  expect(isHarnessAvailable("local"), "the probe asked the engine about its model").toBe(true);
});

it("shows a job set to the engine's model as Incord Mini", async () => {
  engine.local = true;
  await probeHarnessAvailability({ force: true });
  await open(jobs("engine", "incord-mini"));
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  expect(trigger.textContent).toContain("Incord Mini 2B");
});

it("does not offer Incord Mini when the engine has no model to run", async () => {
  engine.local = false;
  await probeHarnessAvailability({ force: true });
  expect(isHarnessAvailable("local")).toBeFalsy();
  await open(jobs("claude", "sonnet-5"));
  const models = await offered();
  expect(models.some((m) => m.includes("Incord Mini")), `offered: ${models.join(", ")}`).toBe(false);
});

/*
 * THE TITLE JOB'S DEFAULT IS THE LOCAL MINI LLM (spec change, owner 2026-11-10:
 * titles only; memory-engine.json `watchman.title_model_default`): this panel is the
 * title job's alone, and a new setup of it starts on Mini whatever model a new
 * automation would start on, and Reset puts it back. What the engine says it is set
 * to is shown as it is.
 */
async function openNew() {
  engine.body = {};
  await act(async () => {
    root.render(
      createElement(BackgroundJobsPanel, {
        isNew: true,
        defaults: { project: "", harness: "claude", model: "claude:sonnet-5" },
        onCancel: () => undefined,
      }),
    );
  });
}

it("starts a new setup on the default, the local Mini LLM, and says so", async () => {
  engine.local = true;
  await probeHarnessAvailability({ force: true });
  await openNew();
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  expect(trigger.textContent).toContain("Incord Mini 2B");
  expect(container.textContent).toContain("This is the default: Incord Mini, on this machine.");
});

/*
 * A MACHINE WITHOUT INCORD MINI IS NEVER SHOWN IT (the owner, 2026-11-11: no Mini LLM under
 * 10 GB; "the new installation still shows Mini in the background job"): the engine says it
 * writes titles on the agent CLIs (`runs_on`), and the panel shows those, the newest Haiku
 * first, at low effort, for a new setup and for one set to the engine's own choice. Created as
 * it is, it is saved as the engine's own choice, so the engine keeps going from one agent to
 * the next rather than being pinned to Claude.
 */
const onAgents = (agent = "engine") => ({
  ...jobs(agent, ""),
  runs_on: {
    kind: "agents",
    agents: [
      { agent: "claude", model: "haiku", effort: "low" },
      { agent: "codex", model: "newest:luna", effort: "low" },
    ],
  },
});

it("shows the agent CLIs the engine writes titles on, never Incord Mini, on a machine without it", async () => {
  engine.local = false;
  await probeHarnessAvailability({ force: true });
  await open(onAgents());
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  expect(trigger.textContent).not.toContain("Incord Mini");
  // The picker names a model without its agent ("Haiku 5.5"); the note below gives the full name.
  expect(trigger.textContent).toContain("Haiku 5.5");
  expect(trigger.textContent).not.toContain("Haiku 4.5");
  expect(container.textContent).toContain("This is the default: your agents, each on its cheapest model: Claude Haiku 5.5 at low effort, then");
  // SPEC CHANGED 2026-11-12 (the owner's Mac): where the engine says it has no local model, no screen names
  // Mini at all, not even to say it is missing.
  expect(container.textContent).toContain("(the engine has no local model on this machine)");
  expect(container.textContent).not.toContain("Incord Mini");
});

it("names no Mini before the engine has answered, or when it says nothing, on a machine without it", async () => {
  engine.local = false;
  await probeHarnessAvailability({ force: true });
  await openNew();
  expect(container.textContent).not.toContain("Incord Mini");
  expect(container.textContent).not.toContain("This is the default");
});

it("starts a new setup on the agent CLIs there, and creates it as the engine's own choice", async () => {
  engine.local = false;
  engine.saved = null;
  await probeHarnessAvailability({ force: true });
  engine.body = onAgents();
  await act(async () => {
    root.render(
      createElement(BackgroundJobsPanel, {
        isNew: true,
        defaults: { project: "", harness: "claude", model: "claude:sonnet-5" },
        onCancel: () => undefined,
      }),
    );
  });
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  expect(trigger.textContent).toContain("Haiku 5.5");
  expect(trigger.textContent).not.toContain("Incord Mini");
  const create = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Create")!;
  await act(async () => create.click());
  expect(engine.saved).toMatchObject({ agent: "engine", local_model: "", effort: "" });
});

it("shows what the engine is set to, and names the default beside it", async () => {
  engine.local = true;
  await probeHarnessAvailability({ force: true });
  await open(jobs("claude", "sonnet-5"));
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  expect(trigger.textContent).not.toContain("Incord Mini");
  expect(container.textContent).toContain("The default is Incord Mini, on this machine; Reset puts it back.");
});
