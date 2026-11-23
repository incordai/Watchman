// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  ENGINE_HARNESSES,
  engineAgent,
  engineAuditor,
  findBuiltinSetup,
  forgetBuiltinSetup,
  harnessForAgent,
  JOBS_HARNESSES,
  jobsChoice,
  loadBuiltinSetups,
  mergeEngineSetups,
  proxyWebLine,
  recordBuiltinSetup,
  updateBuiltinKind,
  type BuiltinSetup,
} from "./builtinSetups";
import { parseAudit } from "../../memory/model/backgroundAgents";

const proxy = (project: string): BuiltinSetup => ({
  kind: "proxy",
  project,
  harness: "claude",
  model: "claude:sonnet-5",
  modelSettings: {},
  enabled: true,
  trigger: "Recommends on decisions",
});

describe("builtin setups", () => {
  beforeEach(() => localStorage.clear());

  it("holds nothing until a setup is created", () => {
    expect(loadBuiltinSetups()).toEqual([]);
  });

  it("records one entry per kind and project, replacing an earlier one", () => {
    recordBuiltinSetup(proxy("D:/a"));
    recordBuiltinSetup(proxy("D:/b"));
    recordBuiltinSetup({ ...proxy("D:/a"), model: "claude:opus-5-5" });
    expect(loadBuiltinSetups().map((s) => s.project)).toEqual(["D:/b", "D:/a"]);
    expect(findBuiltinSetup("proxy", "D:/a")?.model).toBe("claude:opus-5-5");
  });

  it("updates every setup of a kind for a setting the engine shares", () => {
    recordBuiltinSetup(proxy("D:/a"));
    recordBuiltinSetup(proxy("D:/b"));
    recordBuiltinSetup({ ...proxy("D:/c"), kind: "auditor" });
    updateBuiltinKind("proxy", { enabled: false });
    expect(loadBuiltinSetups().map((s) => s.enabled)).toEqual([false, false, true]);
  });

  it("forgets a removed setup", () => {
    recordBuiltinSetup(proxy("D:/a"));
    forgetBuiltinSetup("proxy", "D:/a");
    expect(loadBuiltinSetups()).toEqual([]);
  });

  it("ignores unreadable or malformed storage", () => {
    localStorage.setItem("watchman.automations.builtins.v1", "{not json");
    expect(loadBuiltinSetups()).toEqual([]);
    localStorage.setItem("watchman.automations.builtins.v1", JSON.stringify([{ kind: "x" }]));
    expect(loadBuiltinSetups()).toEqual([]);
  });

  it("names the engine's CLI for each harness", () => {
    expect(engineAgent("claude")).toBe("claude");
    expect(engineAgent("codex")).toBe("codex");
    expect(engineAgent("antigravity")).toBe("agy");
  });

  it("reads an engine agent back as the harness that runs it", () => {
    expect(harnessForAgent("agy")).toBe("antigravity");
    expect(harnessForAgent("codex")).toBe("codex");
    expect(harnessForAgent("something-else")).toBe("claude");
  });

  it("offers the engine's own model to the title job only", () => {
    expect(engineAgent("local")).toBe("engine");
    expect(JOBS_HARNESSES).toContain("local");
    expect(ENGINE_HARNESSES).not.toContain("local");
    expect(harnessForAgent("engine", JOBS_HARNESSES)).toBe("local");
    // The proxy and auditor never read an engine agent as the local model.
    expect(harnessForAgent("engine")).toBe("claude");
  });

  it("shows the title job's engine setting when this machine has no record of it", () => {
    expect(jobsChoice("engine", "incord-mini")).toEqual({ harness: "local", model: "local:incord-mini" });
    expect(jobsChoice("engine", "")).toEqual({ harness: "local", model: "local:incord-mini" });
    expect(jobsChoice("agy", "gemini-3.8-flash-high")).toEqual({
      harness: "antigravity",
      model: "antigravity:gemini-3.8-flash-high",
    });
  });
});

describe("the list from the engine", () => {
  const engineProxy = { on: true, trigger: "Recommends on decisions", agent: "codex", model: "gpt-5" };
  const proxyProjects = (...projects: string[]) => ({
    projects: projects.map((project) => ({ ...engineProxy, project })),
  });
  const engineAuditor = { on: false, trigger: "Hourly audit", agent: "claude", model: "opus" };

  // The owner, 2026-11-23: with Codex picked, the proxy reviews on Codex but its web research and fact-checks run on Claude, the
  // only agent that can be kept from reading files. The row says what they run on, as the engine reports it; it says nothing
  // when they run where the reviews do, or when an older engine did not say. Fails if the research's agent is lost, if a row
  // claims a second agent that is not there, or if "no agent can run them" is not said.
  it("says what the proxy's web research runs on when it is not where the reviews run", () => {
    const rows = mergeEngineSetups([], {
      proxy: {
        projects: [
          { ...engineProxy, project: "D:/moved", research: { agent: "claude", model: "claude-model-a" } },
          { ...engineProxy, project: "D:/none", research: null },
          { ...engineProxy, project: "D:/same", research: { agent: "codex", model: "gpt-5" } },
          { ...engineProxy, project: "D:/older" },
        ],
      },
      auditor: null,
      jobs: null,
    });
    expect(rows.map((r) => [r.project, r.web])).toEqual([
      ["D:/moved", { harness: "claude", model: "claude-model-a" }],
      ["D:/none", null],
      ["D:/same", { harness: "codex", model: "gpt-5" }],
      ["D:/older", undefined],
    ]);
    const lines = rows.map((r) => proxyWebLine(r));
    expect(lines[0]).toMatch(/^Web research and fact-checks run on Claude Code/);
    expect(lines[1]).toBe("No installed agent can run the web research and fact-checks: only one that can be kept from reading files may.");
    expect(lines[2]).toBeNull();
    expect(lines[3]).toBeNull();
  });

  it("gives each project's row its own switch, under the engine's master switch", () => {
    const rows = mergeEngineSetups([], {
      proxy: { projects: [{ ...engineProxy, project: "ball-game", on: false }, { ...engineProxy, project: "Chat" }] },
      auditor: { ...engineAuditor, on: true, folders: ["D:/a", "D:/b"], off: ["D:/b"] },
      jobs: null,
    });
    expect(rows.map((r) => `${r.kind}:${r.project}:${r.enabled}`)).toEqual([
      "proxy:ball-game:false",
      "proxy:Chat:true",
      "auditor:D:/a:true",
      "auditor:D:/b:false",
    ]);
  });

  it("shows each proxy project's own mode and model, not one shared by all", () => {
    const rows = mergeEngineSetups([], {
      proxy: {
        projects: [
          { project: "D:/a", on: true, trigger: "Decides up to severity 2", agent: "agy", model: "gemini" },
          { project: "D:/b", on: false, trigger: "Off", agent: "claude", model: "" },
        ],
      },
      auditor: null,
      jobs: null,
    });
    expect(rows.map((r) => [r.project, r.enabled, r.trigger, r.harness, r.model])).toEqual([
      ["D:/a", true, "Decides up to severity 2", "antigravity", "gemini"],
      ["D:/b", false, "Off", "claude", ""],
    ]);
  });

  it("lists every project the engine has a proxy or auditor for, with its switch", () => {
    const rows = mergeEngineSetups([], {
      proxy: proxyProjects("C:\\Projects\\a", "C:\\Projects\\b"),
      auditor: { ...engineAuditor, folders: ["C:\\Projects\\a"], off: [] },
      jobs: null,
    });
    expect(rows.map((r) => `${r.kind}:${r.project}:${r.enabled}`)).toEqual([
      "proxy:C:\\Projects\\a:true",
      "proxy:C:\\Projects\\b:true",
      "auditor:C:\\Projects\\a:false",
    ]);
    expect(rows[0]).toMatchObject({ harness: "codex", model: "gpt-5", trigger: "Recommends on decisions" });
  });

  it("keeps this machine's model for a project it recorded, and drops a local proxy the engine no longer has", () => {
    const rows = mergeEngineSetups([proxy("C:/Projects/a"), proxy("C:/Projects/gone")], {
      proxy: proxyProjects("C:\\Projects\\a"),
      auditor: { ...engineAuditor, folders: [], off: [] },
      jobs: null,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ project: "C:\\Projects\\a", harness: "claude", model: "claude:sonnet-5" });
  });

  it("falls back to this machine's records for a kind the engine could not be asked about", () => {
    const jobs: BuiltinSetup = { ...proxy(""), kind: "jobs" };
    const rows = mergeEngineSetups([proxy("D:/a"), jobs], { proxy: null, auditor: null, jobs: null });
    expect(rows.map((r) => `${r.kind}:${r.project}`)).toEqual(["proxy:D:/a", "jobs:"]);
  });

  const engineJobs = { on: true, trigger: "Between sessions", agent: "codex", model: "gpt-5-mini" };

  it("shows the engine's title job as one install-wide row, active, with its model, though never created here", () => {
    const rows = mergeEngineSetups([], { proxy: null, auditor: null, jobs: engineJobs });
    expect(rows).toEqual([
      {
        kind: "jobs",
        project: "",
        harness: "codex",
        model: "gpt-5-mini",
        modelSettings: {},
        enabled: true,
        trigger: "Between sessions",
      },
    ]);
  });

  it("takes the title job's switch from the engine and the model this machine chose for it", () => {
    const recorded: BuiltinSetup = { ...proxy(""), kind: "jobs", enabled: true, modelSettings: { effort: "low" } };
    const rows = mergeEngineSetups([recorded], { proxy: null, auditor: null, jobs: { ...engineJobs, on: false } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "jobs",
      enabled: false,
      harness: "claude",
      model: "claude:sonnet-5",
      modelSettings: { effort: "low" },
    });
  });
});

/*
 * THE ENGINE'S OWN LISTS ARE THE SOURCE (the owner, 2026-11-17: every project is added to the auditor and the
 * proxy, OFF, and the owner turns each on). The engine adds each registered project as a paused audit folder and a
 * paused proxy brief, and answers which agent and model the auditor runs on (`resolved`), since a blank choice is
 * automatic there. This machine's records add only what an older engine cannot say.
 */
describe("the engine's projects, added off", () => {
  const engineAdded = parseAudit({
    settings: { enabled: true, folders: ["D:/shop"], paused_folders: ["D:/shop"], agent: "", audit_model: "" },
    resolved: { agent: "codex", model: "gpt-6-sol" },
  });

  // Fails if a project the engine added does not show, or shows switched on.
  it("shows an engine-added project with both switches off", () => {
    const rows = mergeEngineSetups([], {
      proxy: { projects: [{ project: "D:/shop", on: false, trigger: "Off", agent: "claude", model: "" }] },
      auditor: engineAuditor(engineAdded),
      jobs: null,
    });
    expect(rows.map((r) => `${r.kind}:${r.project}:${r.enabled}`)).toEqual(["proxy:D:/shop:false", "auditor:D:/shop:false"]);
  });

  // Fails if the auditor row shows a model the engine does not run (a blank read as the first harness's default,
  // or a stale record of this machine) instead of the engine's resolved agent and model.
  it("shows the auditor's resolved agent and model, read-only, over a local record", () => {
    expect(engineAdded.resolved).toEqual({ agent: "codex", model: "gpt-6-sol", checkerModel: "" });
    const stale: BuiltinSetup = { ...proxy("D:/shop"), kind: "auditor", harness: "claude", model: "claude:opus" };
    const [row] = mergeEngineSetups([stale], { proxy: null, auditor: engineAuditor(engineAdded), jobs: null }).filter(
      (r) => r.kind === "auditor",
    );
    expect(row).toMatchObject({ harness: "codex", model: "gpt-6-sol" });
  });

  // Fails if an older engine, which sends no `resolved`, loses the agent and model it stores.
  it("falls back to the stored agent and model from an older engine", () => {
    const older = parseAudit({ settings: { enabled: true, folders: ["D:/a"], agent: "claude", audit_model: "opus" } });
    expect(older.resolved).toBeNull();
    expect(engineAuditor(older)).toMatchObject({ agent: "claude", model: "opus", resolved: false });
  });
});
