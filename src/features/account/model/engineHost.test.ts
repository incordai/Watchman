// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

/** The desktop's answer to `memory_engine_status`, and the status listener it would call. */
const desktop = vi.hoisted(() => ({
  status: null as unknown,
  fails: false,
  listener: null as ((event: { payload: unknown }) => void) | null,
  unlistened: 0,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    if (command !== "memory_engine_status") throw new Error(`unexpected ${command}`);
    if (desktop.fails) throw new Error("no such command");
    return desktop.status;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_event: string, handler: (event: { payload: unknown }) => void) => {
    desktop.listener = handler;
    return () => {
      desktop.unlistened += 1;
    };
  }),
}));

import { describeEngineHost, engineHostBusy, onceEngineSettled, parseEngineHostStatus } from "./engineHost";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A status as `memory_engine_status` sends it (`host.rs` EngineStatus, camelCase). */
const wire = {
  stage: "ready",
  message: "The memory engine is running at http://127.0.0.1:9180.",
  origin: "http://127.0.0.1:9180",
  engine: "C:\\Users\\ada\\AppData\\Local\\Watchman\\inmem.exe",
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
    expect(status?.engine).toContain("inmem.exe");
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

describe("onceEngineSettled", () => {
  beforeEach(() => {
    desktop.status = null;
    desktop.fails = false;
    desktop.listener = null;
    desktop.unlistened = 0;
  });

  it("runs at once when the engine check has already settled", async () => {
    desktop.status = wire;
    const task = vi.fn();
    onceEngineSettled(task);
    await flush();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("waits while the engine is being started, then runs exactly once", async () => {
    desktop.status = { ...wire, stage: "starting" };
    const task = vi.fn();
    onceEngineSettled(task);
    await flush();
    expect(task).not.toHaveBeenCalled();
    desktop.listener?.({ payload: { ...wire, stage: "provisioning" } });
    expect(task).not.toHaveBeenCalled();
    desktop.listener?.({ payload: wire });
    desktop.listener?.({ payload: wire });
    expect(task).toHaveBeenCalledTimes(1);
    expect(desktop.unlistened).toBe(1);
  });

  it("runs on a failed check too: the engine is as up as it will get", async () => {
    desktop.status = { ...wire, stage: "checking" };
    const task = vi.fn();
    onceEngineSettled(task);
    await flush();
    desktop.listener?.({ payload: { ...wire, stage: "error" } });
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("runs at once where there is no engine check (a phone)", async () => {
    desktop.fails = true;
    const task = vi.fn();
    onceEngineSettled(task);
    await flush();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("never runs a task cancelled before the check settled", async () => {
    desktop.status = { ...wire, stage: "starting" };
    const task = vi.fn();
    const cancel = onceEngineSettled(task);
    await flush();
    cancel();
    desktop.listener?.({ payload: wire });
    expect(task).not.toHaveBeenCalled();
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
