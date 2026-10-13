import { describe, expect, it } from "vitest";
import { describeEngineHost, engineHostBusy, parseEngineHostStatus } from "./engineHost";

/** A status as `memory_engine_status` sends it (`host.rs` EngineStatus, camelCase). */
const wire = {
  stage: "ready",
  message: "The memory engine is running at http://127.0.0.1:9180.",
  origin: "http://127.0.0.1:9180",
  engine: "C:\\Users\\ada\\AppData\\Local\\Watchman\\incord-memory-service.exe",
  logFile: "C:\\Users\\ada\\.incord\\engine-service.log",
  supervised: true,
  problems: [],
  output: ["model already present, skipping"],
  steps: [
    { step: "hooks:claude", label: "Claude Code hooks", status: "ok", detail: "" },
    { step: "rules", label: "", status: "failed", detail: "engine not answering" },
  ],
};

describe("parseEngineHostStatus", () => {
  it("reads the desktop's status as sent", () => {
    const status = parseEngineHostStatus(wire);
    expect(status?.stage).toBe("ready");
    expect(status?.supervised).toBe(true);
    expect(status?.engine).toContain("incord-memory-service.exe");
    expect(status?.steps.map((s) => s.status)).toEqual(["ok", "failed"]);
  });

  it("refuses what is not a status: an unknown stage, or nothing", () => {
    expect(parseEngineHostStatus({ ...wire, stage: "launching" })).toBeNull();
    expect(parseEngineHostStatus(null)).toBeNull();
    expect(parseEngineHostStatus("ready")).toBeNull();
  });

  it("drops malformed steps and lines rather than the whole status", () => {
    const status = parseEngineHostStatus({ ...wire, steps: [{ step: 1 }, wire.steps[0]], problems: ["a", 2] });
    expect(status?.steps).toHaveLength(1);
    expect(status?.problems).toEqual(["a"]);
  });
});

describe("describeEngineHost", () => {
  const status = parseEngineHostStatus(wire)!;

  it("says running, and warns when something went wrong on the way", () => {
    expect(describeEngineHost(status)).toEqual({ tone: "ok", label: "Running" });
    expect(describeEngineHost({ ...status, problems: ["rules: engine not answering"] }).tone).toBe("warn");
  });

  it("says not running on an error", () => {
    expect(describeEngineHost({ ...status, stage: "error" })).toEqual({ tone: "bad", label: "Not running" });
  });

  it("counts a pass under way as busy, and a finished one as not", () => {
    for (const stage of ["checking", "replacing", "preparing", "starting", "provisioning"] as const)
      expect(engineHostBusy({ ...status, stage })).toBe(true);
    for (const stage of ["idle", "ready", "external", "error"] as const)
      expect(engineHostBusy({ ...status, stage })).toBe(false);
  });
});
