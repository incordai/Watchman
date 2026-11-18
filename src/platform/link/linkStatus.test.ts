// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Liveness } from "./linkLiveness";
import { LINK_WAIT_MS, LinkStatusWatch, type LinkStatus } from "./linkStatus";
import { OPEN_TIMEOUT_MS } from "./relayClient";
import { setupRelay } from "./testing/fakeRelay";

const PC = { id: "pc", kind: "desktop", name: "Home PC" };

/** The real relay client over a fake relay socket, watched as the loading screen watches it. */
async function watched() {
  const relay = await setupRelay();
  let live: Liveness = "unknown";
  const watch = new LinkStatusWatch({ relay: relay.client, engine: "pc", liveness: () => live });
  const seen: LinkStatus[] = [];
  watch.subscribe((status) => seen.push(status));
  // As installLink does: the open is kept wanted, its failures only reported.
  const open = () => void relay.client.open("pc", relay.key).catch(() => undefined);
  return {
    ...relay,
    watch,
    seen,
    open,
    setLiveness: (next: Liveness) => {
      live = next;
      watch.livenessChanged();
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the phone's link status", () => {
  it("says the desktop can't be reached once the wait runs out with nothing answering, instead of loading forever", async () => {
    const { watch, sockets, open } = await watched();
    open();
    sockets[0]!.accept();
    // The relay still lists the desktop as online (it learns otherwise only after 90 s) and never answers the open.
    sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: true }] });
    expect(sockets[0]!.sent.at(-1)).toEqual({ t: "open", engine: "pc" });
    expect(watch.current).toEqual({ phase: "connecting", cause: null });
    vi.advanceTimersByTime(LINK_WAIT_MS - 1);
    expect(watch.current.phase).toBe("connecting");
    vi.advanceTimersByTime(1);
    expect(watch.current).toEqual({ phase: "unreachable", cause: "desktop" });
  });

  it("says so at once when the relay reports the desktop offline", async () => {
    const { watch, sockets, open } = await watched();
    open();
    sockets[0]!.accept();
    sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: false }] });
    expect(watch.current).toEqual({ phase: "unreachable", cause: "desktop" });
  });

  it("connects by itself when the desktop comes back, and the offline status goes", async () => {
    const { watch, sockets, open, seen } = await watched();
    open();
    sockets[0]!.accept();
    sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: false }] });
    sockets[0]!.frame({ t: "error", code: "engine_offline", engine: "pc" });
    vi.advanceTimersByTime(60_000);
    expect(watch.current.phase).toBe("unreachable");
    sockets[0]!.frame({ t: "engine", id: "pc", online: true });
    expect(sockets[0]!.sent.at(-1)).toEqual({ t: "open", engine: "pc" });
    sockets[0]!.frame({ t: "opened", sid: "s1", engine: "pc" });
    expect(watch.current).toEqual({ phase: "connected", cause: null });
    expect(seen.map((s) => s.phase)).toEqual(["unreachable", "connected"]);
  });

  it("gives up an open nobody answers, redials with backoff, and connects once the desktop answers", async () => {
    const { watch, sockets, open } = await watched();
    open();
    sockets[0]!.accept();
    sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: true }] });
    vi.advanceTimersByTime(OPEN_TIMEOUT_MS);
    expect(sockets[0]!.closedWith).toEqual({ code: 4000, reason: "your computer didn't answer" });
    sockets[0]!.drop("your computer didn't answer", 4000);
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);
    sockets[1]!.accept();
    sockets[1]!.frame({ t: "ready", engines: [{ ...PC, online: true }] });
    expect(sockets[1]!.sent.at(-1)).toEqual({ t: "open", engine: "pc" });
    // Unanswered again: the next redial waits longer (2 s, not 1 s).
    vi.advanceTimersByTime(OPEN_TIMEOUT_MS);
    sockets[1]!.drop("your computer didn't answer", 4000);
    vi.advanceTimersByTime(1_999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
    sockets[2]!.accept();
    sockets[2]!.frame({ t: "ready", engines: [{ ...PC, online: true }] });
    sockets[2]!.frame({ t: "opened", sid: "s2", engine: "pc" });
    expect(watch.current).toEqual({ phase: "connected", cause: null });
  });

  it("retries at once when asked: redials an open socket, and dials now when waiting out a backoff", async () => {
    const { watch, sockets, open } = await watched();
    open();
    sockets[0]!.accept();
    sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: false }] });
    expect(watch.current.phase).toBe("unreachable");
    watch.retry();
    expect(watch.current).toEqual({ phase: "connecting", cause: null });
    expect(sockets[0]!.closedWith).toEqual({ code: 4000, reason: "retrying" });
    sockets[0]!.drop("retrying", 4000);
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(2);
    // The relay can't be reached at all: the client backs off, and the wait runs out.
    for (let i = 0; i < 4; i += 1) {
      sockets.at(-1)!.drop();
      vi.advanceTimersByTime(30_000);
    }
    const dialled = sockets.length;
    sockets.at(-1)!.drop();
    expect(watch.current).toEqual({ phase: "unreachable", cause: "relay" });
    watch.retry();
    expect(sockets).toHaveLength(dialled + 1);
    expect(watch.current.phase).toBe("connecting");
  });

  it("says reconnecting when a link that was up drops, and unreachable when the desktop stops answering", async () => {
    const { watch, sockets, open, setLiveness } = await watched();
    open();
    sockets[0]!.accept();
    sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: true }] });
    sockets[0]!.frame({ t: "opened", sid: "s1", engine: "pc" });
    setLiveness("up");
    expect(watch.current.phase).toBe("connected");
    sockets[0]!.drop();
    expect(watch.current).toEqual({ phase: "reconnecting", cause: null });
    vi.advanceTimersByTime(1_000);
    sockets[1]!.accept();
    sockets[1]!.frame({ t: "ready", engines: [{ ...PC, online: true }] });
    sockets[1]!.frame({ t: "opened", sid: "s2", engine: "pc" });
    expect(watch.current.phase).toBe("connected");
    setLiveness("unreachable");
    expect(watch.current).toEqual({ phase: "unreachable", cause: "desktop" });
    setLiveness("watchman-closed");
    expect(watch.current).toEqual({ phase: "unreachable", cause: "watchman" });
  });
});
