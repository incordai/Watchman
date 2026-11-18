// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

const mocks = vi.hoisted(() => ({
  killChild: vi.fn(async (_id: string) => {}),
  resolveBinary: vi.fn(async () => ({ path: "/fake/pi" })),
  setHarnessModels: vi.fn(),
  spawnChild: vi.fn(async () => {}),
  unwatchChild: vi.fn(),
  watchChild: vi.fn(),
  writeChild: vi.fn(async (_id: string, _line: string) => {}),
}));

vi.mock("../../core/child", () => ({
  killChild: mocks.killChild,
  resolveOmpBinary: mocks.resolveBinary,
  resolvePiBinary: mocks.resolveBinary,
  spawnChild: mocks.spawnChild,
  unwatchChild: mocks.unwatchChild,
  watchChild: mocks.watchChild,
  writeChild: mocks.writeChild,
}));

vi.mock("../../../../platform/tauri/fs", () => ({
  homeDir: vi.fn(async () => "/home/test"),
}));

vi.mock("../../../../features/sessions/model/models", () => ({
  setHarnessModels: mocks.setHarnessModels,
}));

import { refreshOmpCatalog, refreshPiCatalog } from "./piCatalog";

const PI_PROBE = "watchman-pi-probe";
const builtin = { provider: "base", id: "shared-id", name: "Built-in" };
const extension = {
  provider: "ext",
  id: "shared-id",
  name: "Extension",
  contextWindow: 200_000,
};

/** The probe's stdout: lines pushed here reach the real PiRpc multiplexer. */
function probeOutput(probeId: string): (line: string) => void {
  return mocks.watchChild.mock.calls.find(([id]) => id === probeId)![1];
}

/**
 * Answer a catalog request through the watched child output, so tests
 * exercise PiRpc's request id and command matching rather than mocking it.
 */
function reply(probeId: string, line: string, models: unknown[]) {
  const request = JSON.parse(line);
  if (request.type !== "get_available_models") return;
  probeOutput(probeId)(
    JSON.stringify({
      type: "response",
      id: request.id,
      command: request.type,
      success: true,
      data: { models },
    }),
  );
}

function exitProbe() {
  mocks.watchChild.mock.calls[0]![2]();
}

/** Native ids of the catalog handed to the picker, if one was published. */
function publishedIds(): string[] | undefined {
  const call = mocks.setHarnessModels.mock.calls[0];
  return call?.[1].map((model: { nativeId: string }) => model.nativeId);
}

/**
 * Probe teardown and RPC/poll timer cleanup, checked before afterEach clears
 * timers and could otherwise hide a leak from a successful or failed discovery.
 */
function expectStopped(probeId = PI_PROBE) {
  expect(mocks.unwatchChild).toHaveBeenCalledExactlyOnceWith(probeId);
  expect(mocks.killChild).toHaveBeenCalledExactlyOnceWith(probeId);
  expect(vi.getTimerCount()).toBe(0);
}

describe("Pi model catalog probe", () => {
  let debug: MockInstance<typeof console.debug>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.clearAllMocks();
    debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    mocks.resolveBinary.mockResolvedValue({ path: "/fake/pi" });
    mocks.spawnChild.mockResolvedValue();
    mocks.killChild.mockResolvedValue();
    mocks.writeChild.mockImplementation(async (id, line) => {
      reply(id, line, [builtin]);
    });
  });

  afterEach(() => {
    debug.mockRestore();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  /** The error the refresh swallowed and logged, if discovery failed. */
  function expectFailure(message: string) {
    expect(debug).toHaveBeenCalledWith(
      "[watchman] pi catalog",
      expect.objectContaining({ message }),
    );
    expect(mocks.setHarnessModels).not.toHaveBeenCalled();
  }

  it("loads extensions, so models from extension-registered providers are listed", async () => {
    const run = refreshPiCatalog();
    await vi.runAllTimersAsync();
    await run;
    const args = mocks.spawnChild.mock.calls[0]![2] as string[];
    expect(args).toContain("--no-session");
    expect(args).not.toContain("--no-extensions");
    expect(JSON.parse(mocks.writeChild.mock.calls[0]![1]).type).toBe(
      "get_available_models",
    );
    expectStopped();
  });

  it("loads extensions for omp too, and takes its first snapshot immediately", async () => {
    await refreshOmpCatalog();
    expect(mocks.spawnChild).toHaveBeenCalledWith(
      "watchman-omp-probe",
      "/fake/pi",
      ["--mode", "rpc", "--no-session"],
      "/home/test",
      undefined,
      "omp",
    );
    expect(mocks.setHarnessModels).toHaveBeenCalledWith("omp", [
      expect.objectContaining({ id: "omp:base/shared-id" }),
    ]);
    expect(mocks.writeChild).toHaveBeenCalledTimes(1);
    expect(Date.now()).toBe(0);
    expectStopped("watchman-omp-probe");
  });

  it("denies an extension dialog so it cannot hold the probe until the timeout", async () => {
    const run = refreshPiCatalog();
    await vi.advanceTimersByTimeAsync(100);
    const output = probeOutput(PI_PROBE);
    output(JSON.stringify({ type: "extension_ui_request", id: "ui-1", method: "confirm", title: "Trust?" }));
    // A notification needs no answer and gets none.
    output(JSON.stringify({ type: "extension_ui_request", id: "ui-2", method: "notify", message: "hi" }));

    const answers = mocks.writeChild.mock.calls.filter(
      ([, line]) => JSON.parse(line).type === "extension_ui_response",
    );
    expect(answers).toEqual([
      [PI_PROBE, JSON.stringify({ type: "extension_ui_response", id: "ui-1", cancelled: true })],
    ]);
    await vi.runAllTimersAsync();
    await run;
    expectStopped();
  });

  it("includes models registered three seconds after RPC starts answering", async () => {
    mocks.writeChild.mockImplementation(async (id, line) => {
      reply(id, line, Date.now() < 3_000 ? [builtin] : [builtin, extension]);
    });
    let settled = false;
    const run = refreshPiCatalog().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(settled).toBe(false);
    await vi.runAllTimersAsync();
    await run;
    expect(publishedIds()).toEqual(["base/shared-id", "ext/shared-id"]);
    expectStopped();
  });

  it("keeps polling unchanged early snapshots through the startup window", async () => {
    let settled = false;
    const run = refreshPiCatalog().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);
    expect(mocks.writeChild).toHaveBeenCalledTimes(10);
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(publishedIds()).toEqual(["base/shared-id"]);
    expect(mocks.writeChild).toHaveBeenCalledTimes(11);
    expectStopped();
  });

  it("waits for a quiet period after a late catalog change", async () => {
    mocks.writeChild.mockImplementation(async (id, line) => {
      reply(id, line, Date.now() < 4_500 ? [builtin] : [builtin, extension]);
    });
    let settled = false;
    const run = refreshPiCatalog().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    await run;
    expect(publishedIds()).toHaveLength(2);
    expect(Date.now()).toBe(5_500);
    expectStopped();
  });

  it("merges snapshots by provider/model id and keeps the latest metadata", async () => {
    mocks.writeChild.mockImplementation(async (id, line) => {
      reply(
        id,
        line,
        Date.now() < 500
          ? [builtin, extension]
          : [{ ...extension, contextWindow: 1_000_000 }],
      );
    });
    const run = refreshPiCatalog();
    await vi.runAllTimersAsync();
    await run;
    expect(publishedIds()).toEqual(["base/shared-id", "ext/shared-id"]);
    expect(mocks.setHarnessModels.mock.calls[0]![1][1].contextWindow).toBe(
      1_000_000,
    );
    expectStopped();
  });

  it("discovers extension-only catalogs after initially empty responses", async () => {
    mocks.writeChild.mockImplementation(async (id, line) => {
      reply(id, line, Date.now() < 3_000 ? [] : [extension]);
    });
    const run = refreshPiCatalog();
    await vi.runAllTimersAsync();
    await run;
    expect(publishedIds()).toEqual(["ext/shared-id"]);
    expectStopped();
  });

  it("finishes an empty catalog without replacing existing models", async () => {
    mocks.writeChild.mockImplementation(async (id, line) => reply(id, line, []));
    const run = refreshPiCatalog();
    await vi.runAllTimersAsync();
    await run;
    expect(Date.now()).toBe(5_000);
    expect(mocks.setHarnessModels).not.toHaveBeenCalled();
    expectStopped();
  });

  it("deduplicates concurrent refreshes and publishes the settled catalog", async () => {
    mocks.writeChild.mockImplementation(async (id, line) => {
      reply(id, line, Date.now() < 3_000 ? [builtin] : [builtin, extension]);
    });
    const first = refreshPiCatalog();
    const second = refreshPiCatalog();
    expect(first).toBe(second);
    await vi.runAllTimersAsync();
    await first;
    expect(mocks.spawnChild).toHaveBeenCalledTimes(1);
    expect(mocks.setHarnessModels).toHaveBeenCalledExactlyOnceWith(
      "pi",
      expect.arrayContaining([
        expect.objectContaining({ nativeId: "ext/shared-id" }),
      ]),
    );
    expectStopped();
  });

  it("times out and cleans up a probe that never answers", async () => {
    mocks.writeChild.mockImplementation(async () => {});
    const run = refreshPiCatalog();
    await vi.advanceTimersByTimeAsync(45_000);
    await run;
    expectFailure("Pi model discovery timed out");
    expect(mocks.writeChild).toHaveBeenCalledTimes(1);
    expectStopped();
  });

  it("returns collected models at the deadline if a later request stalls", async () => {
    mocks.writeChild.mockImplementation(async (id, line) => {
      if (Date.now() === 0) reply(id, line, [builtin]);
    });
    const run = refreshPiCatalog();
    await vi.advanceTimersByTimeAsync(45_000);
    await run;
    expect(publishedIds()).toEqual(["base/shared-id"]);
    expect(mocks.writeChild).toHaveBeenCalledTimes(2);
    expectStopped();
    // A reply arriving after cleanup cannot restart discovery or leave RPC timers.
    const [probeId, line] = mocks.writeChild.mock.calls[1]!;
    reply(probeId, line, [builtin, extension]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mocks.writeChild).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps collected models when the clock advances during timer setup", async () => {
    let clock: MockInstance<typeof Date.now> | undefined;
    mocks.writeChild.mockImplementation(async (id, line) => {
      if (mocks.writeChild.mock.calls.length === 1) {
        // Model a millisecond passing between recording startup and installing
        // the deadline timer. A per-RPC remaining-time timer would expire first.
        clock = vi
          .spyOn(Date, "now")
          .mockImplementation(() => vi.getMockedSystemTime()!.getTime() + 1);
        reply(id, line, [builtin]);
      }
    });
    try {
      const run = refreshPiCatalog();
      await vi.advanceTimersByTimeAsync(45_000);
      await run;
      expect(publishedIds()).toEqual(["base/shared-id"]);
      expectStopped();
    } finally {
      clock?.mockRestore();
    }
  });

  it("bounds discovery even when the catalog changes on every response", async () => {
    mocks.writeChild.mockImplementation(async (id, line) => {
      reply(id, line, [{ ...extension, contextWindow: 200_000 + Date.now() }]);
    });
    const run = refreshPiCatalog();
    await vi.runAllTimersAsync();
    await run;
    expect(publishedIds()).toHaveLength(1);
    expect(Date.now()).toBe(45_000);
    expect(mocks.writeChild).toHaveBeenCalledTimes(90);
    expectStopped();
  });

  it("cancels polling immediately when the process exits between requests", async () => {
    const run = refreshPiCatalog();
    await vi.advanceTimersByTimeAsync(250);
    exitProbe();
    await run;
    expectFailure("Pi catalog probe exited");
    expect(Date.now()).toBe(250);
    expectStopped();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(mocks.writeChild).toHaveBeenCalledTimes(1);
  });

  it("cancels an outstanding request when the process exits", async () => {
    mocks.writeChild.mockImplementation(async () => {});
    const run = refreshPiCatalog();
    await vi.advanceTimersByTimeAsync(250);
    exitProbe();
    await run;
    expectFailure("Pi catalog probe exited");
    expectStopped();
  });

  it("handles process exit before spawn resolves", async () => {
    mocks.spawnChild.mockImplementationOnce(async () => {
      exitProbe();
    });
    await refreshPiCatalog();
    expectFailure("Pi catalog probe exited");
    expect(mocks.writeChild).not.toHaveBeenCalled();
    expectStopped();
  });

  it("cleans up when spawning or writing to the process fails", async () => {
    mocks.spawnChild.mockRejectedValueOnce(new Error("spawn failed"));
    await refreshPiCatalog();
    expectFailure("spawn failed");
    expectStopped();
    vi.clearAllMocks();
    mocks.writeChild.mockRejectedValueOnce(new Error("write failed"));
    await refreshPiCatalog();
    expectFailure("write failed");
    expectStopped();
  });
});
