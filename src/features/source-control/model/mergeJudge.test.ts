// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { judgeMerge, mergeCardDetail, mergeSummary, type MergeJudgeDeps } from "./mergeJudge";
import type { MergeReview } from "./worktrees";
import type { OwnerCard } from "../../memory/model/ownerConsole";
import { parseProxyConfig, type ProxyConfig } from "../../memory/model/proxy";

// The engine's proxy setup, for the one test that leaves `watches` to read it.
const engineConfig = vi.hoisted(() => vi.fn<() => Promise<ProxyConfig>>());
vi.mock("../../memory/model/proxy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/proxy")>()),
  fetchProxyConfig: engineConfig,
}));

const review = (over: Partial<MergeReview> = {}): MergeReview => ({
  branch: "mc/score",
  target: "main",
  head: "abc123",
  conflicts: [],
  changed: ["game.js", "index.html"],
  overlaps: [{ path: "D:/game-worktrees/mc-b", branch: "mc/colors", files: ["game.js"] }],
  stat: " game.js | 4 ++--\n 2 files changed",
  diff: "diff --git a/game.js b/game.js\n+score += 1;",
  diffTruncated: false,
  ...over,
});

const card = (over: Partial<OwnerCard>): OwnerCard => ({
  token: "t1",
  title: "",
  detail: "",
  severity: 3,
  source: "forward",
  project: "D:/game",
  createdAt: 0,
  pinRequired: false,
  proxyReviewed: false,
  proxyNote: "",
  round: 0,
  ...over,
});

const deps = (over: Partial<MergeJudgeDeps> = {}): Required<MergeJudgeDeps> => ({
  raise: vi.fn(async () => ({ token: "t1" })),
  wait: vi.fn(async () => ({ verb: "approve", note: "", reason: "", by: "proxy" })),
  settle: vi.fn(async () => ({})),
  pending: vi.fn(async () => []),
  watches: vi.fn(async () => true),
  watch: vi.fn(),
  ...over,
});

describe("mergeCardDetail", () => {
  it("gives the proxy the question and the evidence, the diff last", () => {
    const detail = mergeCardDetail({ review: review(), project: "D:/game", asked: ["Add a score counter"] });
    expect(detail).toContain("Merge the agent branch mc/score into main in D:/game");
    expect(detail).toContain("- Add a score counter");
    expect(detail).toContain("Dry-run merge: clean");
    expect(detail).toContain("Changed files (2): game.js, index.html");
    expect(detail).toContain("- mc/colors: game.js");
    expect(detail).toContain("Tests: not run by Watchman.");
    expect(detail.indexOf("Diff:")).toBeGreaterThan(detail.indexOf("Diff stat:"));
    expect(detail).toContain("+score += 1;");
  });

  it("keeps the card within its limit by cutting the diff, and says so", () => {
    const detail = mergeCardDetail({
      review: review({ diff: "+x\n".repeat(5000) }),
      project: "D:/game",
      asked: [],
    });
    expect(detail.length).toBeLessThanOrEqual(4000);
    expect(detail).toContain("Changed files (2)");
    expect(detail.endsWith("… (diff truncated)")).toBe(true);
  });

  it("sums the evidence up for the owner", () => {
    expect(mergeSummary(review())).toBe(
      "It changes 2 files and merges cleanly into main. mc/colors is also changing game.js.",
    );
  });
});

describe("judgeMerge", () => {
  const input = (onStatus = vi.fn(), signal?: AbortSignal) => ({
    review: review(),
    project: "D:/game",
    asked: ["Add a score counter"],
    onStatus,
    signal,
  });

  it("raises a card the owner can see and merges on the proxy's approval", async () => {
    const d = deps();
    const onStatus = vi.fn();
    await expect(judgeMerge(input(onStatus), d)).resolves.toEqual({ kind: "approved", by: "proxy" });
    expect(d.raise).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Merge mc/score into main (game)", project: "D:/game", own: false }),
    );
    expect(onStatus).toHaveBeenCalledWith({ kind: "reviewing" });
  });

  it("returns the reason when the proxy says no", async () => {
    const d = deps({
      wait: vi.fn(async () => ({ verb: "dismiss", note: "", reason: "Tests were not run.", by: "proxy" })),
    });
    await expect(judgeMerge(input(), d)).resolves.toEqual({
      kind: "declined",
      by: "proxy",
      reason: "Tests were not run.",
    });
  });

  it("says when the proxy passed it to the owner, then takes the owner's answer", async () => {
    const wait = vi
      .fn<MergeJudgeDeps["wait"] & {}>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ verb: "approve", note: "", reason: "", by: "ravik" });
    const pending = vi.fn(async () => [card({ proxyReviewed: true, proxyNote: "Two agents changed game.js." })]);
    const onStatus = vi.fn();
    await expect(judgeMerge(input(onStatus), deps({ wait, pending }))).resolves.toEqual({
      kind: "approved",
      by: "ravik",
    });
    // Said once, not on every poll.
    expect(onStatus.mock.calls.filter(([s]) => s.kind === "waiting")).toEqual([
      [{ kind: "waiting", note: "Two agents changed game.js." }],
    ]);
  });

  it("asks the owner straight away when the proxy is off in this project, raising no card", async () => {
    const d = deps({ watches: vi.fn(async () => false) });
    await expect(judgeMerge(input(), d)).resolves.toEqual({
      kind: "unavailable",
      why: "the proxy is off for this project (Automations › Proxy)",
    });
    expect(d.watches).toHaveBeenCalledWith("D:/game");
    expect(d.raise).not.toHaveBeenCalled();
  });

  it("goes by the merge's own project's mode, not another project's", async () => {
    engineConfig.mockResolvedValue(
      parseProxyConfig({
        briefs: [
          { project: "D:/game", paused: false, decision: { mode: "recommend" } },
          { project: "D:/other", paused: false, decision: { mode: "off" } },
        ],
      }),
    );
    const engineDeps = { ...deps(), watches: undefined };
    await expect(judgeMerge(input(), engineDeps)).resolves.toEqual({ kind: "approved", by: "proxy" });
    for (const project of ["D:/other", "D:/unbriefed"]) {
      await expect(judgeMerge({ ...input(), project }, engineDeps)).resolves.toEqual({
        kind: "unavailable",
        why: "the proxy is off for this project (Automations › Proxy)",
      });
    }
    expect(engineDeps.raise).toHaveBeenCalledTimes(1);
  });

  it("leaves the decision to the owner in the app when no proxy can answer, saying why", async () => {
    await expect(
      judgeMerge(input(), deps({ raise: vi.fn(async () => ({ declined: "no_console" })) })),
    ).resolves.toEqual({ kind: "unavailable", why: "the memory engine declined the card: no_console" });
    await expect(
      judgeMerge(input(), deps({ raise: vi.fn(async () => { throw new Error("engine down"); }) })),
    ).resolves.toEqual({ kind: "unavailable", why: "the memory engine could not be reached (engine down)" });
    await expect(
      judgeMerge(input(), deps({ wait: vi.fn(async () => ({ verb: "escalate", note: "", reason: "", by: "proxy" })) })),
    ).resolves.toMatchObject({ kind: "unavailable", why: expect.stringContaining('"escalate"') });
  });

  it("withdraws the card when the owner cancels", async () => {
    const controller = new AbortController();
    const d = deps({
      wait: vi.fn(async () => {
        controller.abort();
        return null;
      }),
    });
    await expect(judgeMerge(input(vi.fn(), controller.signal), d)).rejects.toMatchObject({ name: "AbortError" });
    expect(d.settle).toHaveBeenCalledWith("t1", "deny");
  });
});
