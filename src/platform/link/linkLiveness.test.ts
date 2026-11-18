// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LinkLiveness, NOT_ANSWERING, type Liveness, type LivenessRelay } from "./linkLiveness";
import type { Assembled } from "./session";

/** A relay whose computer answers however the test says, or not at all. */
function fakeRelay() {
  let answer: (() => Promise<Assembled>) | null = () => Promise.resolve({ ok: true, result: {} } as Assembled);
  const asked: unknown[] = [];
  const relay = {
    current: { kind: "ready", deviceId: "d", engines: [] },
    openChannel: {
      request: (message: unknown) => {
        asked.push(message);
        return answer ? answer() : new Promise<Assembled>(() => {});
      },
    },
    restart: vi.fn(),
    failPending: vi.fn(),
  } as unknown as LivenessRelay & { restart: ReturnType<typeof vi.fn>; failPending: ReturnType<typeof vi.fn> };
  return {
    relay,
    asked,
    answers: (reply: Assembled) => (answer = () => Promise.resolve(reply)),
    silent: () => (answer = null),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function liveness(relay: LivenessRelay, visible = () => true) {
  const seen: Liveness[] = [];
  const watch = new LinkLiveness({ relay, onChange: (s) => seen.push(s), visible, timeoutMs: 6_000, misses: 2 });
  return { watch, seen };
}

describe("LinkLiveness", () => {
  it("counts the computer up when the desktop answers", async () => {
    const { relay, asked } = fakeRelay();
    const { watch, seen } = liveness(relay);
    await watch.check();
    expect(asked).toEqual([{ k: "req", target: "desktop", method: "runtime.status", params: {} }]);
    expect(seen).toEqual(["up"]);
  });

  it("tells a computer without Watchman running apart from one that is off", async () => {
    const fake = fakeRelay();
    fake.answers({ ok: false, error: { code: "no_desktop", message: "no desktop" } } as Assembled);
    const { watch, seen } = liveness(fake.relay);
    await watch.check();
    expect(seen).toEqual(["watchman-closed"]);
    expect(fake.relay.restart).not.toHaveBeenCalled();
  });

  it("after two unanswered checks fails what was waiting and redials the relay", async () => {
    const fake = fakeRelay();
    const { watch, seen } = liveness(fake.relay);
    await watch.check();
    fake.silent();

    const first = watch.check();
    await vi.advanceTimersByTimeAsync(6_000);
    await first;
    // One miss is not enough: a slow moment is not a computer that is off.
    expect(seen).toEqual(["up"]);
    expect(fake.relay.failPending).not.toHaveBeenCalled();

    const second = watch.check();
    await vi.advanceTimersByTimeAsync(6_000);
    await second;
    expect(seen).toEqual(["up", "unreachable"]);
    expect(fake.relay.failPending).toHaveBeenCalledWith(NOT_ANSWERING);
    expect(fake.relay.restart).toHaveBeenCalledTimes(1);

    // Back: the next answer clears it.
    fake.answers({ ok: true, result: {} } as Assembled);
    await watch.check();
    expect(seen).toEqual(["up", "unreachable", "up"]);
  });

  it("checks on its own every interval, and not while the app is hidden", async () => {
    const fake = fakeRelay();
    let visible = false;
    const { watch } = liveness(fake.relay, () => visible);
    watch.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fake.asked).toHaveLength(0);
    visible = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fake.asked).toHaveLength(1);
    watch.stop();
  });
});
