// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../model/session";
import { CacheNotice } from "./CacheNotice";

/*
 * The cache-cold notice above the composer (the owner, 2026-11-15): said for a session idle longer
 * than its cache lives, closed by the owner once per idle gap, never in the way of a send.
 */

const MIN = 60_000;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** A Claude session whose last turn wrote a 5-minute cache, last used at `usedAt`. */
const idleSession = (id: string, usedAt: number, used = 10_000) =>
  ({
    id,
    harness: "claude",
    busy: false,
    context: { used },
    cacheUsedAt: usedAt,
    blocks: [
      { id: "u", role: "user", text: "go", startedAt: 0, durationMs: 1000, turnMetrics: { cacheTtlMs: 5 * MIN } },
      { id: "a", role: "assistant", text: "done" },
    ],
  }) as unknown as Session;

const show = (session: Session) => act(async () => root.render(createElement(CacheNotice, { session, onCompact: () => undefined })));
const notice = () => container.querySelector<HTMLElement>("[data-cache-cold-notice]");

describe("the cache-cold notice", () => {
  it("says the cache went cold and the next message re-reads the conversation, then stays closed for that gap", async () => {
    const usedAt = Date.now() - 12 * MIN;
    await show(idleSession("s1", usedAt));
    expect(notice()?.textContent).toContain("longer than this session's 5-minute prompt cache");
    expect(notice()?.textContent).toContain("re-reads the whole conversation, which is slower and costs more");
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close the cache notice"]')!.click());
    expect(notice()).toBeNull();
    // Drawn again for the same gap (the pane reopened): not said again.
    await act(async () => root.unmount());
    root = createRoot(container);
    await show(idleSession("s1", usedAt));
    expect(notice()).toBeNull();
    // The next gap, after another request, is said.
    await show(idleSession("s1", Date.now() - 7 * MIN));
    expect(notice()).not.toBeNull();
  });

  it("is not said while the cache is still warm, or while the agent works", async () => {
    await show(idleSession("s2", Date.now() - 2 * MIN));
    expect(notice()).toBeNull();
    await show({ ...idleSession("s3", Date.now() - 30 * MIN), busy: true } as Session);
    expect(notice()).toBeNull();
  });
});
