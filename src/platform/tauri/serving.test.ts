// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string) => Promise<unknown>>(),
  webClient: false,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: host.invoke }));
vi.mock("../web/mode", () => ({ isWebClient: () => host.webClient }));

/** A fresh launch: the answer is asked once per launch. */
async function launch() {
  vi.resetModules();
  return import("./serving");
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  host.invoke.mockReset();
  host.webClient = false;
});

describe("a server's hidden window", () => {
  it("starts nothing when the runtime says it is serving", async () => {
    host.invoke.mockResolvedValue(true);
    const { unlessServing } = await launch();
    const start = vi.fn();
    unlessServing(start);
    await settle();
    expect(host.invoke).toHaveBeenCalledWith("runtime_serving");
    expect(start).not.toHaveBeenCalled();
  });

  it("starts on a desktop, and stops what it started", async () => {
    host.invoke.mockResolvedValue(false);
    const { unlessServing } = await launch();
    const stopped = vi.fn();
    const stop = unlessServing(() => stopped);
    await settle();
    expect(stopped).not.toHaveBeenCalled();
    stop();
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it("never starts what was stopped before the answer came", async () => {
    host.invoke.mockResolvedValue(false);
    const { unlessServing } = await launch();
    const start = vi.fn();
    unlessServing(start)();
    await settle();
    expect(start).not.toHaveBeenCalled();
  });

  it("keeps a desktop's watchers when the question can't be asked", async () => {
    host.invoke.mockRejectedValue(new Error("not running in Tauri"));
    const { unlessServing } = await launch();
    const start = vi.fn();
    unlessServing(start);
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("asks once per launch, and never from a browser on the bridge", async () => {
    host.invoke.mockResolvedValue(false);
    const desktop = await launch();
    await Promise.all([desktop.windowIsServing(), desktop.windowIsServing()]);
    expect(host.invoke).toHaveBeenCalledTimes(1);

    host.invoke.mockClear();
    host.webClient = true;
    const browser = await launch();
    expect(await browser.windowIsServing()).toBe(false);
    expect(host.invoke).not.toHaveBeenCalled();
  });
});
