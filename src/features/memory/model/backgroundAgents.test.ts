import { describe, expect, it } from "vitest";
import { auditBody, jobsBody, jobsModel, jobsOn, parseAudit, parseJobs } from "./backgroundAgents";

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
    auto_apply: false,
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
    test_command: "cargo test",
    test_cwd: "D:\\Projects\\Chat\\incord-memory-service",
  },
  suggested_test_command: null,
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
  it("keeps fields this app does not model, such as test_cwd", () => {
    const { settings } = parseAudit(auditResponse);
    expect(settings.extra).toEqual({
      llm_enabled: false,
      service_url: "",
      test_cwd: "D:\\Projects\\Chat\\incord-memory-service",
    });
    expect(auditBody(settings)).toEqual(auditResponse.settings);
  });

  it("reads a missing suggestion as null", () => {
    expect(parseAudit(auditResponse).suggestedTestCommand).toBeNull();
  });
});
