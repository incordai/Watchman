// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setHarnessAvailability, type HarnessAvailability } from "../../../integrations/harness/core/availabilityState";
import { resetHarnessModelOverlays, setHarnessModels } from "../../sessions/model/models";
import { parseJobs, type JobsRunsOn } from "../../memory/model/backgroundAgents";
import {
  engineJobs as toEngineJobs,
  jobsAutomaticChoice,
  jobsDefaultChoice,
  mergeEngineSetups,
  titlesRunOn,
  type BuiltinSetup,
  type EngineBuiltins,
} from "./builtinSetups";

/*
 * The Automations list row and the background-jobs panel name what the ENGINE runs titles on (the owner's 8 GB
 * Mac, 2026-11-12, no local model ever): never the local model where the engine says it has none, and the name
 * comes from the live model list.
 */

const availability = (local: boolean): HarnessAvailability => ({
  claude: true, codex: true, incode: false, cursor: false, grok: false, opencode: false,
  pi: false, omp: false, fx: false, hermes: false, antigravity: false, local,
});

beforeEach(() => {
  setHarnessAvailability(availability(false));
  setHarnessModels("claude", [
    { id: "claude:haiku-5-5", harness: "claude", name: "Haiku 5.5", nativeId: "claude-haiku-5-5" },
    { id: "claude:haiku-4-5", harness: "claude", name: "Haiku 4.5", nativeId: "claude-haiku-4-5" },
  ]);
});

afterEach(() => resetHarnessModelOverlays());

const agents = parseJobs({ runs_on: { kind: "agents", agents: [{ agent: "claude", model: "haiku", effort: "low" }] } }).runsOn!;
const mini = (kind: string) => parseJobs({ runs_on: { kind, agents: [{ agent: "claude", model: "haiku", effort: "low" }] } }).runsOn!;

const recorded: BuiltinSetup = {
  kind: "jobs",
  project: "",
  harness: "local",
  model: "local:incord-mini",
  modelSettings: {},
  enabled: true,
  trigger: "Between sessions",
};

const engineJobs = (runsOn: JobsRunsOn | null, agent = "engine"): EngineBuiltins => ({
  proxy: null,
  auditor: null,
  jobs: { on: true, trigger: "Between sessions", agent, model: "", runsOn },
});

describe("the Automations list row of the background jobs", () => {
  it("names the agent and model the engine uses, not the local model an earlier save recorded", () => {
    const [row] = mergeEngineSetups([recorded], engineJobs(agents));
    expect(row!.harness).toBe("claude");
    expect(row!.model).toBe("claude:haiku-5-5");
  });

  it("keeps this machine's record where the engine runs its own model, or says nothing", () => {
    for (const runsOn of [mini("engine"), mini("engine_then_agents"), null]) {
      const [row] = mergeEngineSetups([recorded], engineJobs(runsOn));
      expect(row!.harness, String(runsOn?.kind)).toBe("local");
    }
  });

  it("leaves a job the owner pinned to one agent as it is", () => {
    const [row] = mergeEngineSetups([], engineJobs(agents, "codex"));
    expect(row!.harness).toBe("codex");
  });

  it("uses the engine's resolved background-job tier over a stale local record", () => {
    const staleOpus: BuiltinSetup = {
      kind: "jobs",
      project: "",
      harness: "incode",
      model: "incode:anthropic::claude-opus-5-5",
      modelSettings: {},
      enabled: true,
      trigger: "Between sessions",
    };
    const state = parseJobs({
      settings: { mode: "local", agent: "incode", local_model: "" },
      runs_on: { kind: "as_saved", agents: [] },
      resolved: { agent: "incode", model: "anthropic::claude-haiku-5-5" },
    });
    const [row] = mergeEngineSetups([staleOpus], {
      proxy: null,
      auditor: null,
      jobs: toEngineJobs(state, "Between sessions"),
    });
    expect(row!.harness).toBe("incode");
    expect(row!.model).toBe("anthropic::claude-haiku-5-5");
  });
});

describe("the default the panel names", () => {
  it("is not the local model on a machine that cannot run it, before the engine answers or when it says nothing", () => {
    expect(jobsDefaultChoice()).toBeNull();
    expect(jobsAutomaticChoice(null)).toBeNull();
    expect(jobsAutomaticChoice(mini("unknown"))).toBeNull();
  });

  it("names the local model where it can run, or where the engine says it runs it", () => {
    expect(jobsAutomaticChoice(mini("engine"))?.label).toContain("Incord Mini");
    setHarnessAvailability(availability(true));
    expect(jobsDefaultChoice()?.label).toContain("Incord Mini");
    expect(jobsAutomaticChoice(null)?.automatic).toBe(false);
  });

  it("names the agents by the live list, and not the local model, when the engine runs them", () => {
    const choice = jobsAutomaticChoice(agents)!;
    expect(choice.automatic).toBe(true);
    expect(choice.label).toContain("Haiku 5.5 at low effort");
    expect(choice.label).not.toContain("Mini");
  });
});

describe("what a screen says titles run on", () => {
  it("says nothing of a model the engine did not name", () => {
    expect(titlesRunOn(null)).toBeNull();
    expect(titlesRunOn(mini("as_saved"))).toBeNull();
    expect(titlesRunOn(mini("unknown"))).toBeNull();
    expect(titlesRunOn(agents)).toContain("Haiku 5.5");
    expect(titlesRunOn(agents)).not.toContain("Mini");
    expect(titlesRunOn(mini("engine"))).toContain("Incord Mini");
    expect(titlesRunOn(mini("skip"))).toContain("off");
  });
});
