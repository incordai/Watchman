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

const logged = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock("../../../shared/appLog", () => ({ appLog: (event: string, detail = "") => void logged.push([event, detail]) }));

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
const statement = () => container.querySelector<HTMLElement>("[data-cache-guard-statement]");

/*
 * THE GUARD'S WORD IS A STATEMENT, NOT A QUESTION (the owner, 2026-11-21: "it should say it is compacted, as it saves you
 * money"). An expired cache on a large context used to offer "Compact first" and wait; now the guard compacts under the
 * owner's setting and says so.
 */
describe("the cache guard's statement above the composer", () => {
  const compact = vi.fn();
  const showWith = (session: Session, setting: "handoff" | "compact" | "off", canCompact = true) =>
    act(async () => root.render(createElement(CacheNotice, { session, onCompact: compact, setting, canCompact })));
  beforeEach(() => {
    compact.mockClear();
    logged.length = 0;
  });

  // Fails if the expired large context still asks (a button, a question), or does not compact by itself.
  it("compacts an expired large context by itself and says so, with nothing to answer", async () => {
    await showWith(idleSession("big-1", Date.now() - 90 * MIN, 120_000), "handoff");
    expect(statement()?.getAttribute("data-cache-guard-statement")).toBe("compacting");
    // SPEC CHANGED 2026-11-27 (the owner: "simple: the context was cold, so it was compacted to save your tokens").
    expect(statement()?.textContent).toContain("the context is being compacted to save tokens on your next message.");
    expect(container.querySelector("button")).toBeNull();
    expect(statement()?.textContent).not.toContain("?");
    expect(compact).toHaveBeenCalledTimes(1);
    // The numbers are in the details, not the sentence.
    expect(statement()?.querySelector("details")?.textContent).toContain("120K tokens");
  });

  // Fails if the action is not in the log, or is repeated by every redraw.
  it("logs the action once", async () => {
    const usedAt = Date.now() - 90 * MIN;
    await showWith(idleSession("big-2", usedAt, 120_000), "compact");
    await showWith(idleSession("big-2", usedAt, 120_000), "compact");
    expect(logged).toHaveLength(1);
    expect(logged[0]![0]).toBe("session.cache");
    expect(logged[0]![1]).toMatch(/^action=compact session=big-2 tokens=120000 reason=idle \d+ minutes past the cache with a large context$/);
    expect(compact).toHaveBeenCalledTimes(1);
  });

  // Fails if "off" compacts, logs an action, or still offers anything.
  it("does nothing when the setting is off, and only says the cache is cold", async () => {
    await showWith(idleSession("big-3", Date.now() - 90 * MIN, 120_000), "off");
    expect(compact).not.toHaveBeenCalled();
    expect(logged).toEqual([]);
    expect(statement()?.getAttribute("data-cache-guard-statement")).toBe("off");
    expect(container.querySelector("button")).toBeNull();
    expect(statement()?.textContent).toContain("Automatic compaction is off");
  });

  // Fails if an agent that cannot compact is told it was, or is asked to.
  it("does not claim a compaction for an agent that cannot compact", async () => {
    await showWith(idleSession("big-4", Date.now() - 90 * MIN, 120_000), "handoff", false);
    expect(compact).not.toHaveBeenCalled();
    expect(statement()?.getAttribute("data-cache-guard-statement")).toBe("fresh");
    expect(statement()?.textContent).not.toContain("Compacting");
  });

  // Fails if a small context is spoken to the owner as the guard's work.
  it("says nothing guard-like for a context too small to be worth it", async () => {
    await showWith(idleSession("small-1", Date.now() - 90 * MIN, 10_000), "handoff");
    expect(compact).not.toHaveBeenCalled();
    expect(statement()).toBeNull();
  });
});

describe("the cache-cold notice", () => {
  // SPEC CHANGED 2026-11-27 (the owner: a statement of what was done, never a warning).
  it("says simply that the cache went cold and the small context was kept, then stays closed for that gap", async () => {
    const usedAt = Date.now() - 12 * MIN;
    await show(idleSession("s1", usedAt));
    expect(notice()?.textContent).toContain("Idle more than 5 minutes, so the cache went cold.");
    expect(notice()?.textContent).toContain("so it was kept as it is");
    expect(notice()?.textContent).not.toMatch(/costs more|slower/);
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
