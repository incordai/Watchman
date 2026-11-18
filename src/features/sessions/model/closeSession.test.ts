// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import type { MergeReview, Worktree } from "../../source-control/model/worktrees";
import {
  closeSession,
  COLD_SESSION_MS,
  isCold,
  removalCounts,
  type CloseConfirmation,
  type CloseDeps,
  type CloseTarget,
  type Inspection,
} from "./closeSession";

afterEach(() => {
  vi.unstubAllGlobals();
});

const PROJECT = "/work/app";
const TREE = "/work/app-trees/feature";

const target = (over: Partial<CloseTarget> = {}): CloseTarget => ({ id: "s1", title: "Fix the login", cwd: PROJECT, ...over });

/** An agent-made worktree (an `mc/` branch), used by this chat only. */
const worktree = (over: Partial<Worktree> = {}): Worktree => ({
  path: TREE,
  branch: "mc/feature",
  head: "abc123",
  isMain: false,
  locked: false,
  prunable: false,
  missing: false,
  dirty: false,
  unpushed: 0,
  sessionIds: ["s1"],
  ...over,
});
const mainTree = (over: Partial<Worktree> = {}): Worktree =>
  worktree({ path: PROJECT, branch: "main", isMain: true, sessionIds: [], ...over });

const review = (over: Partial<MergeReview> = {}): MergeReview => ({
  branch: "mc/feature",
  target: "main",
  head: "abc123",
  conflicts: [],
  changed: ["src/a.ts", "src/b.ts"],
  overlaps: [],
  stat: "",
  diff: "",
  diffTruncated: false,
  ...over,
});

const READY: Inspection = {
  kind: "ready",
  saved: { saved: true, messages: 24, toolRecords: 310, claudeFile: "present" },
  removal: { messages: 24, toolResults: 310, pastedFiles: 2, generatedImages: 1 },
  target: { cwd: PROJECT, worktreeCwd: undefined, worktreeRemoved: undefined },
};
const WITH_TREE: Inspection = { ...READY, target: { cwd: PROJECT, worktreeCwd: TREE } } as Inspection;
const NOT_SAVED: Inspection = { kind: "blocked", reason: "Memory has not saved this chat yet." };

/** Deps recording every call in order; `over` replaces any of them. */
function deps(over: Partial<CloseDeps> = {}, trees: Worktree[] = [mainTree(), worktree()], inspections: Inspection[] = [READY]) {
  const calls: string[] = [];
  let looks = 0;
  const note = <T>(name: string, value: T) => async (...args: unknown[]): Promise<T> => {
    calls.push(args.length ? `${name}(${args.join(", ")})` : name);
    return value;
  };
  const asked: CloseConfirmation[] = [];
  const all: CloseDeps = {
    openSessions: () => [],
    inspect: async () => {
      calls.push("inspect");
      return inspections[Math.min(looks++, inspections.length - 1)];
    },
    confirm: async (confirmation) => {
      calls.push("confirm");
      asked.push(confirmation);
      return true;
    },
    stage: (stage) => calls.push(`stage:${stage}`),
    worktrees: {
      list: note("list", { worktrees: trees }),
      review: note("review", review()),
      merge: note("merge", undefined),
      checkRemoval: note("checkRemoval", undefined),
      remove: note("remove", undefined),
    },
    removeSession: note("removeSession", true),
    ...over,
  };
  return { deps: all, calls, asked };
}

const touchedTree = (calls: string[]) => calls.some((call) => /^(list|review|merge|remove\(|checkRemoval)/.test(call));
const reasonOf = (outcome: Awaited<ReturnType<typeof closeSession>>) => (outcome.kind === "blocked" ? outcome.reason : "");

describe("isCold: when a chat may show its X", () => {
  const base = { busy: false, needsApproval: false, queued: false, updatedAt: 1_000_000, now: 1_000_000 + COLD_SESSION_MS };
  it("is cold after an hour of quiet with nothing running, waiting or queued", () => {
    expect(isCold(base)).toBe(true);
  });
  it("is not cold a millisecond short of the hour", () => {
    expect(isCold({ ...base, now: base.now - 1 })).toBe(false);
  });
  it("is not cold while a turn runs, an approval waits, or messages are queued", () => {
    expect(isCold({ ...base, busy: true })).toBe(false);
    expect(isCold({ ...base, needsApproval: true })).toBe(false);
    expect(isCold({ ...base, queued: true })).toBe(false);
  });
  it("is not cold when its last activity is unknown", () => {
    expect(isCold({ ...base, updatedAt: undefined })).toBe(false);
  });
  it("COLD_SESSION_MS is one hour", () => {
    expect(COLD_SESSION_MS).toBe(3_600_000);
  });
});

describe("removalCounts: what leaves Watchman, counted from the chat", () => {
  it("counts messages, tool results, pasted files and generated images", () => {
    const attachment = { id: "a" } as never;
    expect(
      removalCounts({
        blocks: [
          { id: "1", role: "user", text: "hi", attachments: [attachment, attachment] },
          { id: "2", role: "assistant", text: "yo" },
          { id: "3", role: "tool", text: "ls" },
          { id: "4", role: "tool", text: "cat" },
          { id: "5", role: "reasoning", text: "…" },
          { id: "6", role: "image", text: "" },
        ],
      }),
    ).toEqual({ messages: 2, toolResults: 2, pastedFiles: 2, generatedImages: 1 });
  });
});

describe("closeSession: the popup and the order", () => {
  it("asks, always, with the real numbers from the chat and from memory", async () => {
    const { deps: d, asked } = deps();
    await closeSession(target(), d);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      title: "Fix the login",
      removal: { messages: 24, toolResults: 310, pastedFiles: 2, generatedImages: 1 },
      stays: { messages: 24, toolRecords: 310, claudeFile: "present" },
      worktree: { kind: "none" },
    });
  });

  it("looks, asks, looks again, merges, clears, looks once more, then removes: in that order", async () => {
    const { deps: d, calls } = deps({}, [mainTree(), worktree()], [WITH_TREE]);
    expect(await closeSession(target({ worktreeCwd: TREE }), d)).toEqual({ kind: "closed" });
    expect(calls).toEqual([
      "inspect",
      `list(${PROJECT})`,
      `checkRemoval(${PROJECT}, ${TREE})`,
      `review(${PROJECT}, ${TREE})`,
      "confirm",
      "stage:closing",
      "inspect",
      `list(${PROJECT})`,
      `checkRemoval(${PROJECT}, ${TREE})`,
      `review(${PROJECT}, ${TREE})`,
      `merge(${PROJECT}, ${TREE}, abc123)`,
      `list(${PROJECT})`,
      `remove(${PROJECT}, ${TREE})`,
      "inspect",
      "removeSession(s1)",
    ]);
  });

  it("names the real target branch of the main checkout and the changed files in the popup", async () => {
    const { deps: d, asked } = deps({}, [mainTree({ branch: "release" }), worktree()], [WITH_TREE]);
    d.worktrees.review = async () => review({ target: "release", changed: ["a", "b", "c"] });
    await closeSession(target({ worktreeCwd: TREE }), d);
    expect(asked[0].worktree).toMatchObject({ kind: "clear", branch: "mc/feature", target: "release", changed: 3 });
  });

  it("Keep changes nothing: no second look, no merge, no removal", async () => {
    const { deps: d, calls } = deps({ confirm: async () => false }, [mainTree(), worktree()], [WITH_TREE]);
    expect(await closeSession(target({ worktreeCwd: TREE }), d)).toEqual({ kind: "kept" });
    expect(calls.filter((call) => call === "inspect")).toHaveLength(1);
    expect(calls.some((call) => /^(merge|remove|stage)/.test(call))).toBe(false);
  });

  it("is blocked, with no popup, when the chat is not cold or memory has not saved it", async () => {
    const { deps: d, calls } = deps({}, undefined, [NOT_SAVED]);
    const outcome = await closeSession(target(), d);
    expect(reasonOf(outcome)).toContain("Memory has not saved this chat yet.");
    expect(calls).toEqual(["inspect"]);
  });

  it("removes nothing when something changed between the popup and the click", async () => {
    const woke: Inspection = { kind: "blocked", reason: "This chat is not cold: it was active within the last hour." };
    const { deps: d, calls } = deps({}, [mainTree(), worktree()], [WITH_TREE, woke]);
    const outcome = await closeSession(target({ worktreeCwd: TREE }), d);
    expect(reasonOf(outcome)).toContain("not cold");
    expect(reasonOf(outcome)).toContain("Nothing was removed");
    expect(calls.some((call) => /^(merge|remove|removeSession)/.test(call))).toBe(false);
  });

  it("removes nothing when memory stops saying saved after the popup", async () => {
    const { deps: d, calls } = deps({}, undefined, [READY, NOT_SAVED]);
    expect((await closeSession(target(), d)).kind).toBe("blocked");
    expect(calls).not.toContain("removeSession(s1)");
  });

  it("refuses, before merging, when the main checkout moved to another branch since the popup named one", async () => {
    let moved = false;
    const { deps: d, calls } = deps({}, [mainTree(), worktree()], [WITH_TREE]);
    d.confirm = async () => {
      moved = true;
      return true;
    };
    d.worktrees.review = async () => review({ target: moved ? "feature-x" : "main" });
    const outcome = await closeSession(target({ worktreeCwd: TREE }), d);
    expect(reasonOf(outcome)).toContain("moved from main to feature-x");
    expect(calls.some((call) => /^(merge|remove\(|removeSession)/.test(call))).toBe(false);
  });

  it("refuses when a prompt sent during the merge changed the chat: it stays, and the owner is told the worktree went", async () => {
    const { deps: d, calls } = deps({}, [mainTree(), worktree()], [WITH_TREE, WITH_TREE, NOT_SAVED]);
    const outcome = await closeSession(target({ worktreeCwd: TREE }), d);
    expect(reasonOf(outcome)).toContain("The worktree was merged and cleared");
    expect(reasonOf(outcome)).toContain("kept");
    expect(calls).not.toContain("removeSession(s1)");
  });

  it("tells the owner when the worktree went but the removal declined", async () => {
    const { deps: d } = deps({ removeSession: async () => false }, [mainTree(), worktree()], [WITH_TREE]);
    const outcome = await closeSession(target({ worktreeCwd: TREE }), d);
    expect(reasonOf(outcome)).toContain("merged and cleared, but the chat could not be removed");
  });

  it("is kept, with nothing to say, when the removal declines and no worktree was touched", async () => {
    const { deps: d } = deps({ removeSession: async () => false });
    expect(await closeSession(target(), d)).toEqual({ kind: "kept" });
  });

  it("makes no call that could delete from memory or from Claude: nothing leaves closeSession but the injected steps", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    const { deps: d } = deps({}, [mainTree(), worktree()], [WITH_TREE]);
    await closeSession(target({ worktreeCwd: TREE }), d);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("closeSession: the worktree", () => {
  const withTree = () => target({ worktreeCwd: TREE });
  const live = (trees: Worktree[] = [mainTree(), worktree()]) => deps({}, trees, [WITH_TREE]);

  it("clears the worktree without a merge when it has nothing to bring in", async () => {
    const { deps: d, calls } = live();
    d.worktrees.review = async () => review({ changed: [] });
    await closeSession(withTree(), d);
    expect(calls.some((call) => call.startsWith("merge"))).toBe(false);
    expect(calls).toContain(`remove(${PROJECT}, ${TREE})`);
  });

  it("never forces the removal", async () => {
    const remove = vi.fn(async () => undefined);
    const { deps: d } = live();
    d.worktrees.remove = remove;
    await closeSession(withTree(), d);
    expect(remove.mock.calls[0]).toEqual([PROJECT, TREE]);
  });

  it("shows conflicts in the popup, with no way to remove, and removes nothing", async () => {
    const { deps: d, asked, calls } = live();
    d.worktrees.review = async () => review({ conflicts: ["src/a.ts"] });
    d.confirm = async (confirmation) => {
      asked.push(confirmation);
      return true;
    };
    const outcome = await closeSession(withTree(), d);
    expect(asked[0].worktree).toMatchObject({ kind: "blocked" });
    expect(reasonOf(outcome)).toContain("src/a.ts");
    expect(calls.some((call) => /^(merge|remove|removeSession)/.test(call))).toBe(false);
  });

  it("shows uncommitted changes as a refusal and never reviews or merges", async () => {
    const { deps: d, asked, calls } = deps({}, [mainTree(), worktree({ dirty: true })], [WITH_TREE]);
    const outcome = await closeSession(withTree(), d);
    expect(asked[0].worktree).toMatchObject({ kind: "blocked" });
    expect(reasonOf(outcome)).toContain("uncommitted changes");
    expect(calls.some((call) => /^(review|merge|remove|checkRemoval)/.test(call))).toBe(false);
  });

  it("refuses a locked worktree and a main checkout with no branch to merge into", async () => {
    for (const trees of [
      [mainTree(), worktree({ locked: true })],
      [mainTree({ branch: null }), worktree()],
    ]) {
      const { deps: d, calls } = deps({}, trees, [WITH_TREE]);
      expect((await closeSession(withTree(), d)).kind).toBe("blocked");
      expect(calls.some((call) => /^(merge|remove|removeSession)/.test(call))).toBe(false);
    }
  });

  it("merges nothing when the removal preflight fails (open files, terminals)", async () => {
    const { deps: d, calls } = live();
    d.worktrees.checkRemoval = async () => {
      throw new Error("Close the terminals using this worktree first.");
    };
    expect(reasonOf(await closeSession(withTree(), d))).toContain("Close the terminals");
    expect(calls.some((call) => /^(merge|remove|removeSession)/.test(call))).toBe(false);
  });

  it("keeps both when the merge fails", async () => {
    const { deps: d, calls } = live();
    d.worktrees.merge = async () => {
      throw new Error("Could not merge: dirty tree");
    };
    expect(reasonOf(await closeSession(withTree(), d))).toContain("could not be merged");
    expect(calls.some((call) => /^(remove\(|removeSession)/.test(call))).toBe(false);
  });

  it("keeps the chat, saying the work is merged, when the removal fails after the merge", async () => {
    const { deps: d, calls } = live();
    d.worktrees.remove = async () => {
      throw new Error("worktree is busy");
    };
    const reason = reasonOf(await closeSession(withTree(), d));
    expect(reason).toContain("was merged into main");
    expect(reason).toContain("worktree is busy");
    expect(calls).not.toContain("removeSession(s1)");
  });

  it("leaves the worktree, saying so, when another chat uses it, and removes only the chat", async () => {
    const { deps: d, asked, calls } = deps({ openSessions: () => [{ id: "s2", cwd: PROJECT, worktreeCwd: TREE }] }, undefined, [WITH_TREE]);
    expect(await closeSession(withTree(), d)).toEqual({ kind: "closed" });
    expect(asked[0].worktree).toEqual({ kind: "leave", why: "shared" });
    expect(calls.some((call) => /^(review|merge|remove\(|checkRemoval)/.test(call))).toBe(false);
  });

  it("leaves a worktree an agent did not make, saying so, and removes only the chat", async () => {
    const { deps: d, asked, calls } = deps({}, [mainTree(), worktree({ branch: "my-long-lived-branch" })], [WITH_TREE]);
    expect(await closeSession(withTree(), d)).toEqual({ kind: "closed" });
    expect(asked[0].worktree).toEqual({ kind: "leave", why: "hand-made" });
    expect(calls.some((call) => /^(review|merge|remove\(|checkRemoval)/.test(call))).toBe(false);
  });

  it("does not remove a worktree that another chat opened into during the merge", async () => {
    let listed = 0;
    const { deps: d, calls } = live();
    d.worktrees.list = async () => {
      listed += 1;
      // The fourth look (after the merge) finds a second chat in the worktree.
      return { worktrees: [mainTree(), worktree({ sessionIds: listed >= 3 ? ["s1", "s2"] : ["s1"] })] };
    };
    const outcome = await closeSession(withTree(), d);
    expect(reasonOf(outcome)).toContain("another chat started using this worktree");
    expect(calls.some((call) => /^remove\(/.test(call))).toBe(false);
    expect(calls).not.toContain("removeSession(s1)");
  });

  it("skips the worktree when it is already gone, or the chat already left it", async () => {
    const gone = deps({}, [mainTree()], [WITH_TREE]);
    expect(await closeSession(withTree(), gone.deps)).toEqual({ kind: "closed" });
    expect(gone.calls.some((call) => /^(review|merge|remove\()/.test(call))).toBe(false);
    const left = deps({}, undefined, [READY]);
    await closeSession(target({ worktreeRemoved: true, worktreeCwd: TREE }), left.deps);
    expect(touchedTree(left.calls)).toBe(false);
  });

  it("plans from the chat's live worktree, not the one captured at the click", async () => {
    const moved: Inspection = { ...READY, target: { cwd: PROJECT, worktreeCwd: "/work/app-trees/other" } };
    const { deps: d, calls, asked } = deps({}, [mainTree(), worktree({ path: "/work/app-trees/other", sessionIds: ["s1"] })], [moved]);
    await closeSession(target({ worktreeCwd: TREE }), d);
    // What the owner is shown, and what is acted on, is the live worktree.
    expect(asked[0].worktree).toMatchObject({ kind: "clear", path: "/work/app-trees/other" });
    expect(calls).toContain(`checkRemoval(${PROJECT}, /work/app-trees/other)`);
    expect(calls).not.toContain(`checkRemoval(${PROJECT}, ${TREE})`);
  });
});
