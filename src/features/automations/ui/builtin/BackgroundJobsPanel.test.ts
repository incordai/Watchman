// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseJobs } from "../../../memory/model/backgroundAgents";

const engine = vi.hoisted(() => ({ body: {} as unknown, saved: [] as unknown[] }));

vi.mock("../../../memory/model/backgroundAgents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../memory/model/backgroundAgents")>();
  return {
    ...actual,
    fetchJobs: async () => actual.parseJobs(engine.body),
    saveJobs: async (settings: Parameters<typeof actual.saveJobs>[0]) => {
      const body = actual.jobsBody(settings);
      engine.saved.push(body);
      return actual.parseJobs({ settings: body });
    },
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

it("shows no cap for an engine that has none", async () => {
  expect(parseJobs({ settings }).settings.max_calls_per_hour).toBeNull();
  await open({ settings, env_locks: {} });
  expect(container.querySelector('input[aria-label="Titles per cycle"]')).not.toBeNull();
  expect(hourly()).toBeNull();
});
