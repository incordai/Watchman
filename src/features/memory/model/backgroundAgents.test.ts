// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  auditBody,
  auditOnFor,
  auditPerFolder,
  awaitJobsRun,
  insiRunBody,
  jobsBody,
  jobsModel,
  jobsOn,
  parseAudit,
  parseJobs,
  withFolderAudit,
} from "./backgroundAgents";

// The shape an engine before C14 sent, rollup fields included: they are no
// longer modelled and must still round-trip untouched.
const jobsResponse = {
  env_locks: { agent: false, interval_secs: false, max_calls: false, mode: true },
  scope: "global",
  settings: {
    agent: "claude",
    effort: "low",
    interval_secs: 0,
    local_model: "haiku",
    max_calls: 5,
    mode: "local",
    rollup_line_chars: 300,
    rollup_max_chars: 30000,
    rollup_max_turns: 100,
    service_model: null,
    service_url: null,
  },
};

const auditResponse = {
  settings: {
    agent: "claude",
    audit_model: "opus",
    budget: 10,
    cadence: "hourly",
    coder_model: "opus",
    effort: "medium",
    enabled: false,
    folders: ["D:\\Projects\\Chat\\incord-memory-service"],
    llm_enabled: false,
    max_rounds: 6,
    service_url: "",
    settle_minutes: 2,
    source: "cli",
  },
};

describe("background jobs settings", () => {
  it("reads the engine's settings and which fields an env var pins", () => {
    const { settings, locks } = parseJobs(jobsResponse);
    expect(settings.mode).toBe("local");
    expect(settings.local_model).toBe("haiku");
    expect(settings.service_model).toBe("");
    expect(locks).toEqual({ agent: false, interval_secs: false, max_calls: false, mode: true });
  });

  it("saves back exactly what it read, unknown fields included", () => {
    const { settings } = parseJobs(jobsResponse);
    expect(jobsBody(settings)).toEqual(jobsResponse.settings);
  });

  it("carries an edit without disturbing the rest", () => {
    const { settings } = parseJobs(jobsResponse);
    const body = jobsBody({ ...settings, max_calls: 9 });
    expect(body).toEqual({ ...jobsResponse.settings, max_calls: 9 });
  });

  it("reads and saves the hourly call cap, and sends none to an engine without it", () => {
    expect(parseJobs(jobsResponse).settings.max_calls_per_hour).toBeNull();
    expect(jobsBody(parseJobs(jobsResponse).settings)).not.toHaveProperty("max_calls_per_hour");

    const capped = {
      env_locks: { ...jobsResponse.env_locks, max_calls_per_hour: true },
      settings: { ...jobsResponse.settings, max_calls_per_hour: 30 },
    };
    const { settings, locks } = parseJobs(capped);
    expect(settings.max_calls_per_hour).toBe(30);
    expect(settings.extra).not.toHaveProperty("max_calls_per_hour");
    expect(locks.max_calls_per_hour).toBe(true);
    expect(jobsBody({ ...settings, max_calls_per_hour: 12 })).toEqual({
      ...capped.settings,
      max_calls_per_hour: 12,
    });
  });

  it("reads how the title job has been doing, and claims nothing when the engine does not say", () => {
    expect(parseJobs(jobsResponse).status).toBeNull();
    const { status } = parseJobs({
      ...jobsResponse,
      status: {
        state: "failing",
        last_run_ms: 3000,
        last_ok_ms: 1000,
        last_fail_ms: 3000,
        last_error: "claude exited 1",
        titled_total: 42,
        pending: 7,
      },
    });
    expect(status).toEqual({
      state: "failing",
      lastRunMs: 3000,
      lastOkMs: 1000,
      lastFailMs: 3000,
      lastError: "claude exited 1",
      titledTotal: 42,
      pending: 7,
      running: false,
    });
    expect(parseJobs({ ...jobsResponse, status: { state: "dreaming" } }).status?.state).toBe("unknown");
  });

  it("is on in any mode but off, and runs on the model of its mode", () => {
    const { settings } = parseJobs(jobsResponse);
    expect(jobsOn(settings)).toBe(true);
    expect(jobsOn({ mode: "off" })).toBe(false);
    expect(jobsModel(settings)).toBe("haiku");
    expect(jobsModel({ ...settings, mode: "service", service_model: "incord-small" })).toBe("incord-small");
  });
});

describe("auditor settings", () => {
  it("keeps fields this app does not model, such as service_url", () => {
    const { settings } = parseAudit(auditResponse);
    expect(settings.extra).toEqual({ service_url: "" });
    expect(auditBody(settings)).toEqual(auditResponse.settings);
  });

  it("reads whether the model reviews the code, and saves the switch", () => {
    const { settings } = parseAudit(auditResponse);
    expect(settings.llm_enabled).toBe(false);
    expect(auditBody({ ...settings, llm_enabled: true })).toEqual({ ...auditResponse.settings, llm_enabled: true });
  });

  it("reads the models the engine resolved, the checker's included, and claims none it did not name", () => {
    expect(parseAudit(auditResponse).resolved).toBeNull();
    const resolved = { agent: "codex", model: "gpt-top", checker_model: "gpt-top" };
    expect(parseAudit({ ...auditResponse, resolved }).resolved).toEqual({
      agent: "codex",
      model: "gpt-top",
      checkerModel: "gpt-top",
    });
    const older = { agent: "codex", model: "gpt-top" };
    expect(parseAudit({ ...auditResponse, resolved: older }).resolved?.checkerModel).toBe("");
  });

  // Insi's daily limit in agent minutes (the owner, 2026-11-17; engine `insi_daily_minutes`, default 60, 0 = off).
  it("reads and saves Insi's daily minutes, and sends none to an engine without them", () => {
    expect(parseAudit(auditResponse).settings.insi_daily_minutes).toBeNull();
    expect(auditBody(parseAudit(auditResponse).settings)).not.toHaveProperty("insi_daily_minutes");

    const withInsi = { ...auditResponse, settings: { ...auditResponse.settings, insi_daily_minutes: 60 } };
    const { settings } = parseAudit(withInsi);
    expect(settings.insi_daily_minutes).toBe(60);
    expect(settings.extra).not.toHaveProperty("insi_daily_minutes");
    expect(auditBody({ ...settings, insi_daily_minutes: 0 })).toEqual({ ...withInsi.settings, insi_daily_minutes: 0 });
  });
});

describe("running Insi now", () => {
  it("asks the engine to run Insi on one project", () => {
    expect(insiRunBody("D:\\Projects\\game")).toEqual({ folder: "D:\\Projects\\game" });
  });
});

describe("switching the auditor for one project", () => {
  const A = "D:\\Projects\\a";
  const B = "D:\\Projects\\b";
  // An engine with the per-folder switch always sends `paused_folders`.
  const perFolder = parseAudit({
    ...auditResponse,
    settings: { ...auditResponse.settings, enabled: true, folders: [A, B], paused_folders: [] },
  }).settings;

  it("knows whether the engine can switch per folder, and keeps the list on save", () => {
    expect(auditPerFolder(parseAudit(auditResponse).settings)).toBe(false);
    expect(auditPerFolder(perFolder)).toBe(true);
    expect(auditBody(perFolder).paused_folders).toEqual([]);
    expect("paused_folders" in auditBody(parseAudit(auditResponse).settings)).toBe(false);
  });

  it("turns off ONE folder and leaves the other audited", () => {
    const next = withFolderAudit(perFolder, A, false)!;
    expect(next.enabled).toBe(true);
    expect(auditOnFor(next, A)).toBe(false);
    expect(auditOnFor(next, B)).toBe(true);
  });

  it("turns one folder on from off everywhere without waking the others", () => {
    const next = withFolderAudit({ ...perFolder, enabled: false }, B, true)!;
    expect(next.enabled).toBe(true);
    expect(auditOnFor(next, B)).toBe(true);
    expect(auditOnFor(next, A)).toBe(false);
  });

  it("refuses rather than switch every folder on an engine without the switch", () => {
    expect(withFolderAudit(parseAudit(auditResponse).settings, auditResponse.settings.folders[0]!, false)).toBeNull();
    expect(withFolderAudit(perFolder, "D:\\Projects\\elsewhere", false)).toBeNull();
  });
});

describe("waiting for a run asked for now", () => {
  const job = (lastRunMs: number, running: boolean) =>
    parseJobs({ ...jobsResponse, status: { state: "ok", last_run_ms: lastRunMs, running } });
  const instant = async () => undefined;
  const always = () => true;

  it("waits as long as the engine says the run is going, past a read that failed", async () => {
    const reads = [job(1_000, true), Promise.reject(new Error("engine restarting")), job(1_000, true), job(2_000, false)];
    let n = 0;
    const read = () => Promise.resolve(reads[n++]!);
    const status = await awaitJobsRun(always, read, instant);
    expect(status?.lastRunMs).toBe(2_000);
    expect(status?.running).toBe(false);
    expect(n).toBe(4);
  });

  it("has no time limit of its own: it stops only when the panel no longer wants it", async () => {
    let n = 0;
    const read = async () => {
      n += 1;
      return job(1_000, true);
    };
    let open = true;
    const waiting = awaitJobsRun(() => open, read, async () => {
      if (n === 50) open = false;
    });
    expect(await waiting).toBeNull();
    expect(n).toBe(50);
  });

  it("reads running from the engine, and an engine that does not say as not running", () => {
    expect(job(1, true).status?.running).toBe(true);
    expect(parseJobs({ ...jobsResponse, status: { state: "ok" } }).status?.running).toBe(false);
  });
});
