// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseJobs } from "../../../memory/model/backgroundAgents";
import { loadErrorNotices, resetErrorNoticesForTests } from "../../../notifications/model/errorNotices";

const engine = vi.hoisted(() => ({
  body: {} as unknown,
  saved: [] as unknown[],
  runs: 0,
  /** What a run leaves in the engine's status. */
  ranStatus: null as unknown,
  /** The engine's reason for not running now, when it refuses. */
  refusal: null as string | null,
}));

vi.mock("../../../memory/model/backgroundAgents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../memory/model/backgroundAgents")>();
  const read = async () => actual.parseJobs(engine.body);
  return {
    ...actual,
    fetchJobs: read,
    saveJobs: async (settings: Parameters<typeof actual.saveJobs>[0]) => {
      const body = actual.jobsBody(settings);
      engine.saved.push(body);
      return actual.parseJobs({ settings: body });
    },
    runJobsNow: async () => {
      if (engine.refusal) return { started: false as const, reason: engine.refusal };
      engine.runs += 1;
      engine.body = { ...(engine.body as object), status: engine.ranStatus };
      return { started: true as const };
    },
    // The real wait, reading the engine above, without the clock.
    awaitJobsRun: (stillWanted: () => boolean) => actual.awaitJobsRun(stillWanted, read, async () => undefined),
  };
});

const { BackgroundJobsPanel } = await import("./BackgroundJobsPanel");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  engine.saved = [];
  engine.runs = 0;
  engine.ranStatus = null;
  engine.refusal = null;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const settings = {
  mode: "local",
  agent: "claude",
  local_model: "haiku",
  effort: "",
  service_model: null,
  max_calls: 100,
  interval_secs: 10,
};

async function open(body: unknown) {
  engine.body = body;
  await act(async () => {
    root.render(
      createElement(BackgroundJobsPanel, {
        isNew: false,
        defaults: { project: "", harness: "claude", model: "haiku" },
        onCancel: () => undefined,
      }),
    );
  });
}

const hourly = () => container.querySelector<HTMLInputElement>('input[aria-label="Model calls per hour"]');

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;

// The owner, 2026-11-03: "on reset it should go to the default setup".
it("resets a saved setup to the defaults, and saves them", async () => {
  await open({ settings: { ...settings, max_calls: 7, max_calls_per_hour: 9 } });
  const reset = button("Reset");
  expect(reset, "a saved non-default setup offers Reset").not.toBeNull();
  await act(async () => reset!.click());
  await act(async () => button("Save")!.click());
  const defaults = parseJobs({}).settings;
  const saved = engine.saved.at(-1) as { max_calls: number; max_calls_per_hour?: number };
  expect(saved.max_calls).toBe(defaults.max_calls);
  expect(saved.max_calls_per_hour).toBe(defaults.max_calls_per_hour ?? undefined);
});

it("shows the engine's hourly call cap and saves a change to it", async () => {
  await open({ settings: { ...settings, max_calls_per_hour: 30 }, env_locks: {} });
  const field = hourly();
  expect(field?.value).toBe("30");
  expect(field?.disabled).toBe(false);

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(field, "12");
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const save = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Save")!;
  await act(async () => save.click());

  expect(engine.saved).toHaveLength(1);
  expect(engine.saved[0]).toMatchObject({ max_calls_per_hour: 12, max_calls: 100, interval_secs: 10 });
});

it("shows the cap read-only when an environment variable pins it", async () => {
  await open({ settings: { ...settings, max_calls_per_hour: 30 }, env_locks: { max_calls_per_hour: true } });
  expect(hourly()?.disabled).toBe(true);
});

const runButton = () => Array.from(container.querySelectorAll("button")).find((b) => /^(Run now|Running…)$/.test(b.textContent ?? ""));
const status = (lastRunMs: number, titledTotal: number) => ({
  state: "ok",
  last_run_ms: lastRunMs,
  last_ok_ms: lastRunMs,
  titled_total: titledTotal,
  pending: 2250,
});

it("runs the job now and says what the run did", async () => {
  await open({ settings: { ...settings, max_calls_per_hour: 30 }, env_locks: {}, status: status(1_000, 5_492) });
  engine.ranStatus = status(2_000, 5_522);
  const run = runButton();
  expect(run?.disabled).toBe(false);
  await act(async () => run!.click());

  expect(engine.runs).toBe(1);
  expect(container.textContent).toContain("Ran: 30 titled.");
  expect(container.textContent).toContain("5,522 titled");
  expect(runButton()?.textContent).toBe("Run now");
});

it("says at once why the engine will not run now, and waits on nothing", async () => {
  await open({ settings: { ...settings, max_calls_per_hour: 30 }, env_locks: {}, status: status(1_000, 5_492) });
  engine.refusal = "This hour's 30 model calls are used — it can run again in 42 min, or raise Model calls per hour";
  await act(async () => runButton()!.click());

  expect(engine.runs).toBe(0);
  expect(container.textContent).toContain("it can run again in 42 min");
  expect(runButton()?.textContent).toBe("Run now");
  expect(runButton()?.disabled).toBe(false);
});

it("puts a failure in a popup while the job fails, never in a box on the page", async () => {
  resetErrorNoticesForTests();
  const old = { ...status(5_000, 10), last_fail_ms: 1_000, last_error: "codex was not run" };
  await open({ settings: { ...settings, max_calls_per_hour: 30 }, env_locks: {}, status: old });
  expect(container.textContent).not.toContain("Last failure");
  expect(container.textContent).not.toContain("codex was not run");
  expect(loadErrorNotices()).toHaveLength(0);

  act(() => root.unmount());
  root = createRoot(container);
  const failing = { ...old, state: "failing", last_fail_ms: 6_000, last_run_ms: 6_000, last_error: "the model did not answer" };
  await open({ settings: { ...settings, max_calls_per_hour: 30 }, env_locks: {}, status: failing });
  expect(container.textContent).not.toContain("Last failure");
  expect(loadErrorNotices().map((n) => n.detail)).toEqual(["the model did not answer"]);
  resetErrorNoticesForTests();
});

it("does not run while the job is off", async () => {
  await open({ settings: { ...settings, mode: "off" }, env_locks: {}, status: status(1_000, 0) });
  expect(runButton()?.disabled).toBe(true);
  expect(container.textContent).toContain("Switch the job on first.");
});

it("does not run with unsaved changes: the engine runs what it has saved", async () => {
  await open({ settings: { ...settings, max_calls_per_hour: 30 }, env_locks: {}, status: status(1_000, 0) });
  expect(runButton()?.disabled).toBe(false);
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(hourly(), "12");
    hourly()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(runButton()?.disabled).toBe(true);
  expect(container.textContent).toContain("Save first");
  expect(engine.runs).toBe(0);
});

it("shows no cap for an engine that has none", async () => {
  expect(parseJobs({ settings }).settings.max_calls_per_hour).toBeNull();
  await open({ settings, env_locks: {} });
  expect(container.querySelector('input[aria-label="Titles per cycle"]')).not.toBeNull();
  expect(hourly()).toBeNull();
});
