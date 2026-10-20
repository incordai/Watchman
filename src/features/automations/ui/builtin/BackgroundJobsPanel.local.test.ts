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

const engine = vi.hoisted(() => ({ body: {} as unknown, local: true }));

vi.mock("../../../memory/model/backgroundAgents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../memory/model/backgroundAgents")>();
  return { ...actual, fetchJobs: async () => actual.parseJobs(engine.body) };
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
