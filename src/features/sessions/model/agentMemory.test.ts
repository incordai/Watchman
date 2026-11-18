// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import {
  agentsThatFit,
  ALL_AGENTS,
  createAgentMemorySampler,
  formatMemory,
  HEADROOM_BYTES,
  memoryAdvice,
  memoryTotals,
  readingOf,
  SAMPLE_MS,
  wantedIds,
  type AgentMemoryReading,
  type SamplerDeps,
} from "./agentMemory";

/*
 * `agentMemory.ts`: the figure beside each session, the totals and advice in
 * Settings › Agents, and the sampler that reads only while someone looks.
 */

const MB = 1024 ** 2;
const GB = 1024 ** 3;

const reading = (bytes: number[], freeBytes: number | null): AgentMemoryReading => ({
  sessions: bytes.map((b, i) => ({ sessionId: `s${i}`, bytes: b, processes: 3 })),
  freeBytes,
  totalBytes: 8 * GB,
  at: 0,
});

describe("memory figures", () => {
  it("are megabytes below a gigabyte and gigabytes with one decimal above", () => {
    expect(formatMemory(410 * MB)).toBe("410 MB");
    expect(formatMemory(0.4 * MB)).toBe("1 MB");
    expect(formatMemory(3.14 * GB)).toBe("3.1 GB");
    expect(formatMemory(0)).toBe("0 MB");
    expect(formatMemory(Number.NaN)).toBe("0 MB");
  });

  it("totals only the agents that were measured", () => {
    expect(memoryTotals(reading([400 * MB, 500 * MB, 0], GB))).toEqual({ total: 900 * MB, agents: 2, average: 450 * MB });
    expect(memoryTotals(null)).toEqual({ total: 0, agents: 0, average: null });
  });
});

describe("the advice beside the sub-agent limit", () => {
  // Fails if the advice stops coming from the measured average and the free memory, less the headroom.
  it("counts how many agents of the measured size fit in free memory, keeping a gigabyte back", () => {
    expect(agentsThatFit(450 * MB, 3.1 * GB)).toBe(Math.floor((3.1 * GB - HEADROOM_BYTES) / (450 * MB)));
    expect(agentsThatFit(450 * MB, HEADROOM_BYTES)).toBe(0);
    expect(agentsThatFit(0, 8 * GB)).toBe(0);
    expect(memoryAdvice(reading([400 * MB, 500 * MB], 3.1 * GB))).toBe(
      "Each agent uses about 450 MB here; with 3.1 GB free, 4 at a time are safe.",
    );
    expect(memoryAdvice(reading([1.5 * GB], 2.6 * GB))).toBe("Each agent uses about 1.5 GB here; with 2.6 GB free, 1 at a time is safe.");
  });

  it("says when one more would swap, when the free memory is unknown, and when nothing is measured", () => {
    expect(memoryAdvice(reading([450 * MB], 1.2 * GB))).toMatch(/with 1\.2 GB free, one more would push this machine into swap/);
    expect(memoryAdvice(reading([450 * MB], null))).toBe("Each agent uses about 450 MB here; the free memory could not be read.");
    expect(memoryAdvice(reading([], 4 * GB))).toMatch(/nothing measured/);
    expect(memoryAdvice(null)).toMatch(/nothing measured/);
  });

  // Fails if the advice changes the limit's meaning: it only says when the limit is above what fits.
  it("names the limit only when it is above what fits, and never sets it", () => {
    const tight = reading([450 * MB], 2 * GB);
    expect(memoryAdvice(tight, { value: 3 })).toMatch(/2 at a time are safe\. The limit is 3: lower it if this machine slows\.$/);
    expect(memoryAdvice(tight, { value: 2 })).not.toMatch(/The limit/);
  });
});

/** A sampler over fakes: a manual clock and timer, a window that can be hidden, and the asks it made. */
function harness() {
  const asks: (string[] | null)[] = [];
  let tick: (() => void) | null = null;
  let hidden = false;
  const stopped: unknown[] = [];
  const answers: ((value: Omit<AgentMemoryReading, "at">) => void)[] = [];
  const deps: SamplerDeps = {
    read: (ids) => {
      asks.push(ids);
      return new Promise((resolve) => answers.push(resolve));
    },
    now: () => 42,
    every: vi.fn((run: () => void, ms: number) => {
      expect(ms).toBe(SAMPLE_MS);
      tick = run;
      return "timer";
    }),
    stop: (timer) => {
      stopped.push(timer);
      tick = null;
    },
    visible: () => !hidden,
  };
  const sampler = createAgentMemorySampler(deps);
  return {
    sampler,
    asks,
    stopped,
    deps,
    tick: () => tick?.(),
    running: () => tick != null,
    hide: (value: boolean) => {
      hidden = value;
    },
    answer: async (sessions: AgentMemoryReading["sessions"]) => {
      answers.shift()?.({ sessions, freeBytes: GB, totalBytes: 8 * GB });
      await Promise.resolve();
    },
  };
}

describe("sampling only while someone looks", () => {
  it("joins what every watcher asks for; any watcher of every agent asks for all", () => {
    expect(wantedIds(new Map([["panes", ["a", "b"]], ["other", ["b", "c"]]]))).toEqual(["a", "b", "c"]);
    expect(wantedIds(new Map([["panes", ["a"]], ["settings", ALL_AGENTS]]))).toBeNull();
    expect(wantedIds(new Map())).toEqual([]);
  });

  // Fails if anything is read with no one watching, or the timer keeps running after the last watcher leaves.
  it("reads nothing until watched, every few seconds while watched, and stops when the last watcher leaves", async () => {
    const h = harness();
    expect(h.asks).toEqual([]);
    expect(h.running()).toBe(false);
    const leave = h.sampler.watch("panes", ["s1"]);
    expect(h.asks).toEqual([["s1"]]);
    expect(h.running()).toBe(true);
    await h.answer([{ sessionId: "s1", bytes: 410 * MB, processes: 4 }]);
    expect(h.sampler.current()).toEqual({
      sessions: [{ sessionId: "s1", bytes: 410 * MB, processes: 4 }],
      freeBytes: GB,
      totalBytes: 8 * GB,
      at: 42,
    });
    h.tick();
    expect(h.asks).toHaveLength(2);
    leave();
    expect(h.running()).toBe(false);
    expect(h.stopped).toEqual(["timer"]);
    // The last reading goes with it: no figure from an old reading.
    expect(h.sampler.current()).toBeNull();
    // An answer that arrives after it stopped is dropped.
    await h.answer([{ sessionId: "s1", bytes: 1, processes: 1 }]);
    expect(h.sampler.current()).toBeNull();
  });

  it("reads every running agent while Settings › Agents is open", () => {
    const h = harness();
    const leavePanes = h.sampler.watch("panes", ["s1"]);
    const leaveSettings = h.sampler.watch("settings", ALL_AGENTS);
    expect(h.asks.at(-1)).toBeNull();
    leaveSettings();
    expect(h.asks.at(-1)).toEqual(["s1"]);
    leavePanes();
    expect(h.running()).toBe(false);
  });

  it("does not read while the window is hidden, or for a watcher with no sessions", () => {
    const h = harness();
    h.hide(true);
    h.sampler.watch("panes", ["s1"]);
    h.tick();
    expect(h.asks).toEqual([]);
    h.hide(false);
    h.tick();
    expect(h.asks).toEqual([["s1"]]);
    const empty = harness();
    empty.sampler.watch("panes", []);
    expect(empty.asks).toEqual([]);
    expect(empty.running()).toBe(false);
  });

  // Fails if an answer that is not a reading (a mocked or failed call) can break the session list.
  it("keeps only what is a reading", () => {
    expect(readingOf(undefined)).toEqual({ sessions: [], freeBytes: null, totalBytes: null });
    expect(
      readingOf({ sessions: [{ sessionId: "a", bytes: 5, processes: 1 }, { sessionId: 3 }, null, { sessionId: "b", bytes: -1, processes: 1 }], freeBytes: "x" }),
    ).toEqual({ sessions: [{ sessionId: "a", bytes: 5, processes: 1 }], freeBytes: null, totalBytes: null });
  });

  it("tells subscribers of each new reading", async () => {
    const h = harness();
    const heard = vi.fn();
    h.sampler.subscribe(heard);
    h.sampler.watch("panes", ["s1"]);
    await h.answer([]);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
