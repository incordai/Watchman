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

/*
 * SPEC CHANGED 2026-11-20 by the owner: the model is chosen in Settings › Agents › Job models only; this panel shows
 * no model picker, only each agent's model name and where to change it (`JobModelSummary`). The tests of the picker
 * that was here (Incord Mini offered or not, the default named beside it) went with it.
 */
it("shows no model picker, only where the model is set", async () => {
  engine.local = true;
  await probeHarnessAvailability({ force: true });
  await open(jobs("claude", "sonnet-5"));
  expect(container.querySelector('button[aria-haspopup="menu"]')).toBeNull();
  expect(container.textContent).toContain("Settings › Agents › Background");
  expect(isHarnessAvailable("local"), "the probe asked the engine about its model").toBe(true);
});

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

/*
 * A MACHINE WITHOUT INCORD MINI IS NEVER SHOWN IT (the owner, 2026-11-11: no Mini LLM under 10 GB). A new setup, created
 * as it is, is saved as the engine's own choice, so the engine keeps going from one agent to the next rather than being
 * pinned to Claude.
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
  expect(container.textContent).not.toContain("Incord Mini");
  const create = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Create")!;
  await act(async () => create.click());
  expect(engine.saved).toMatchObject({ agent: "engine", local_model: "", effort: "" });
});
