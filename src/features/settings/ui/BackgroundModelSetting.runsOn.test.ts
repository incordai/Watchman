// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setHarnessAvailability, type HarnessAvailability } from "../../../integrations/harness/core/availabilityState";
import { resetHarnessModelOverlays, setHarnessModels } from "../../sessions/model/models";

/*
 * Settings › Providers › Background model says what the ENGINE runs titles on (the owner's 8 GB Mac,
 * 2026-11-12: it said "Titles: Incord Mini" as if hardcoded, while the engine's log said "the engine has
 * no local model to run, so this title uses claude on haiku"). The name comes from the live model list,
 * and Mini is named only where the engine says it runs it.
 */

const engine = vi.hoisted(() => ({ runsOn: null as unknown, fails: false }));

vi.mock("../../memory/model/backgroundAgents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../memory/model/backgroundAgents")>();
  return {
    ...actual,
    fetchJobs: async () => {
      if (engine.fails) throw new Error("the engine did not answer");
      return actual.parseJobs({ settings: { mode: "local", agent: "engine" }, runs_on: engine.runsOn });
    },
  };
});

const { BackgroundModelSetting, titlesSentence } = await import("./BackgroundModelSetting");
const { parseJobs } = await import("../../memory/model/backgroundAgents");

const NO_LOCAL: HarnessAvailability = {
  claude: true, codex: true, incode: false, cursor: false, grok: false, opencode: false,
  pi: false, omp: false, fx: false, hermes: false, antigravity: true, local: false,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  engine.fails = false;
  setHarnessAvailability(NO_LOCAL);
  setHarnessModels("claude", [
    { id: "claude:haiku-5-5", harness: "claude", name: "Haiku 5.5", nativeId: "claude-haiku-5-5" },
    { id: "claude:haiku-4-5", harness: "claude", name: "Haiku 4.5", nativeId: "claude-haiku-4-5" },
  ]);
  setHarnessModels("codex", [{ id: "codex:gpt-6-luna", harness: "codex", name: "GPT-6 Luna", nativeId: "gpt-6-luna" }]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetHarnessModelOverlays();
  vi.unstubAllGlobals();
});

async function open() {
  await act(async () => root.render(createElement(BackgroundModelSetting)));
}

const onAgents = {
  kind: "agents",
  agents: [
    { agent: "claude", model: "haiku", effort: "low" },
    { agent: "codex", model: "newest:luna", effort: "low" },
  ],
};

it("names the agents the engine writes titles on, by the live model list, and never Mini, on a machine without it", async () => {
  engine.runsOn = onAgents;
  await open();
  const text = host.textContent ?? "";
  expect(text).toContain("Titles: your agents, each on its cheapest model: Haiku 5.5 at low effort, then");
  expect(text).toContain("GPT-6 Luna");
  expect(text).not.toContain("Incord Mini");
  expect(text).not.toContain("not ready yet");
});

it("names no model when the engine says nothing or cannot be asked, and Mini is not available here", async () => {
  engine.fails = true;
  await open();
  expect(host.textContent).not.toContain("Incord Mini");
  expect(host.textContent).toContain("Titles: written on the model the engine picks for this machine");
});

it("names Mini only where the engine says it runs it", async () => {
  engine.runsOn = { kind: "engine", agents: [] };
  await open();
  expect(host.textContent).toContain("Titles: Incord Mini, on this machine, and a title it cannot write is written by the session's agent on its cheapest model");
});

it("says the sentence for every kind of answer the engine gives", () => {
  const sentence = (runsOn: unknown, ready = false) => titlesSentence(parseJobs({ runs_on: runsOn }).runsOn, "Incord Mini, on this machine", ready);
  expect(sentence(onAgents)).toContain("your agents, each on its cheapest model: Haiku");
  expect(sentence({ kind: "engine_then_agents", agents: onAgents.agents })).toMatch(/^Titles: Incord Mini, on this machine, then your agents/);
  expect(sentence({ kind: "skip" })).toContain("Titles: no model: the title job is off");
  expect(sentence({ kind: "as_saved" })).toContain("written on the model the engine picks");
  expect(sentence(undefined)).not.toContain("Incord Mini");
  expect(sentence(undefined, true)).toContain("Titles: Incord Mini, on this machine, and a title it cannot write");
});
