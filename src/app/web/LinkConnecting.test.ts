// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK_WAIT_MS, LinkStatusWatch } from "../../platform/link/linkStatus";
import { setupRelay } from "../../platform/link/testing/fakeRelay";
import { LinkConnecting } from "./LinkConnecting";

const PC = { id: "pc", kind: "desktop", name: "Home PC" };
/** Long enough for any status's lines to finish typing. */
const TYPED = 5_000;

let container: HTMLDivElement;
let root: Root;

function reducedMotion(on: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: on && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

/** The loading screen over the real relay client and a fake relay socket. */
async function screen() {
  const relay = await setupRelay();
  const watch = new LinkStatusWatch({ relay: relay.client, engine: "pc", liveness: () => "unknown" });
  void relay.client.open("pc", relay.key).catch(() => undefined);
  act(() => root.render(createElement(LinkConnecting, { watch })));
  return { ...relay, watch };
}

/** Time passes in small steps, each in its own act, so every typed character renders before the next is due. */
function advance(ms: number) {
  for (let passed = 0; passed < ms; passed += 11) {
    act(() => void vi.advanceTimersByTime(Math.min(11, ms - passed)));
  }
}
const retryButton = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("retry"));
const shown = () => Array.from(container.querySelectorAll("[data-link-line]")).map((li) => li.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  reducedMotion(false);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the phone's loading screen", () => {
  it("says the desktop isn't reachable after the bounded wait when it never answers, instead of loading forever", async () => {
    const { sockets } = await screen();
    sockets[0]!.accept();
    // Listed online by the relay, but nothing ever answers the open.
    act(() => sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: true }] }));
    advance(TYPED);
    expect(shown()).toEqual(["> connecting to your desktop…"]);
    expect(retryButton()).toBeUndefined();
    advance(LINK_WAIT_MS - TYPED);
    advance(TYPED);
    expect(shown().slice(-2)).toEqual(["> desktop not reachable: it may be off or asleep", "> retrying in the background…"]);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "desktop not reachable: it may be off or asleep. retrying in the background…",
    );
    expect(retryButton()).toBeDefined();
  });

  it("types the lines out one character at a time", async () => {
    await screen();
    const line = () => shown()[0] ?? "";
    expect(line()).toBe("> ");
    advance(22 * 5);
    expect(line()).toBe("> conne");
  });

  it("connects when the desktop comes back, and the offline message goes", async () => {
    const { sockets } = await screen();
    sockets[0]!.accept();
    act(() => sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: false }] }));
    act(() => sockets[0]!.frame({ t: "error", code: "engine_offline", engine: "pc" }));
    advance(TYPED);
    expect(container.textContent).toContain("desktop not reachable: it may be off or asleep");
    act(() => sockets[0]!.frame({ t: "engine", id: "pc", online: true }));
    act(() => sockets[0]!.frame({ t: "opened", sid: "s1", engine: "pc" }));
    advance(TYPED);
    expect(shown()).toEqual(["> connected", "> loading your workspace…"]);
    expect(container.textContent).not.toContain("not reachable");
    expect(retryButton()).toBeUndefined();
  });

  it("retry starts a new attempt and says it is connecting again", async () => {
    const { sockets } = await screen();
    sockets[0]!.accept();
    act(() => sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: false }] }));
    advance(TYPED);
    act(() => retryButton()!.click());
    expect(sockets[0]!.closedWith).toEqual({ code: 4000, reason: "retrying" });
    act(() => sockets[0]!.drop("retrying", 4000));
    advance(TYPED);
    expect(sockets).toHaveLength(2);
    expect(shown().at(-1)).toBe("> connecting to your desktop…");
    expect(retryButton()).toBeUndefined();
  });

  it("shows the whole text at once with reduced motion, without typing", async () => {
    reducedMotion(true);
    const { sockets } = await screen();
    expect(shown()).toEqual(["> connecting to your desktop…"]);
    sockets[0]!.accept();
    act(() => sockets[0]!.frame({ t: "ready", engines: [{ ...PC, online: false }] }));
    expect(shown().slice(-2)).toEqual(["> desktop not reachable: it may be off or asleep", "> retrying in the background…"]);
  });
});
