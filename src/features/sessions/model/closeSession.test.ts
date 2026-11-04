import { afterEach, describe, expect, it, vi } from "vitest";
import type { MergeReview, Worktree } from "../../source-control/model/worktrees";
import {
  closeConfirmation,
  closeSession,
  type CloseDeps,
  type CloseStage,
  type CloseTarget,
  type MemorySaved,
} from "./closeSession";

afterEach(() => {
  vi.unstubAllGlobals();
});

const PROJECT = "/work/app";
const TREE = "/work/app-trees/feature";

const target = (over: Partial<CloseTarget> = {}): CloseTarget => ({
  id: "s1",
  title: "Fix the login",
  cwd: PROJECT,
  busy: false,
  ...over,
});

const worktree = (over: Partial<Worktree> = {}): Worktree => ({
  path: TREE,
  branch: "feature",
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

const mainTree = (): Worktree => worktree({ path: PROJECT, branch: "main", isMain: true, sessionIds: [] });

const review = (over: Partial<MergeReview> = {}): MergeReview => ({
  branch: "feature",
  target: "main",
  head: "abc123",
  conflicts: [],
  changed: ["src/a.ts"],
  overlaps: [],
  stat: "",
  diff: "",
  diffTruncated: false,
  ...over,
});

const NOT_SAVED: MemorySaved = { saved: false, reason: "Memory is still saving this chat." };

/** Deps that record every call in order; `over` replaces any of them. */
function deps(over: Partial<CloseDeps> = {}, trees: Worktree[] = [mainTree(), worktree()]) {
  const calls: string[] = [];
  const note = <T>(name: string, value: T) => async (...args: unknown[]): Promise<T> => {
    calls.push(args.length ? `${name}(${args.join(", ")})` : name);
    return value;
  };
  const all: CloseDeps = {
    openSessions: () => [],
    confirm: async () => {
      calls.push("confirm");
      return true;
    },
    stopAgent: note("stop", undefined),
    saved: note<MemorySaved>("saved", { saved: true }),
    stage: (stage: CloseStage) => calls.push(`stage:${stage}`),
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
  return { deps: all, calls };
}

const touchedTree = (calls: string[]) => calls.some((call) => /^(list|review|merge|remove\(|checkRemoval)/.test(call));

describe("closeConfirmation: when the X asks first", () => {
  it("does not ask when the agent is idle", () => {
    expect(closeConfirmation({ title: "t", agentWorking: false })).toBeNull();
  });

  it("asks, saying the agent is working, when it is", () => {
    expect(closeConfirmation({ title: "t", agentWorking: true })).toEqual({ title: "t", agentWorking: true });
  });
});

describe("closeSession: the fixed order", () => {
  it("stops the agent, confirms memory saved, merges and clears the worktree, then removes the chat", async () => {
    const { deps: d, calls } = deps();
    expect(await closeSession(target({ busy: true, worktreeCwd: TREE }), d)).toEqual({ kind: "closed" });
    expect(calls).toEqual([
      "confirm",
      "stop(s1)",
      "stage:saving",
      "saved(s1)",
      "stage:closing",
      `list(${PROJECT})`,
      `checkRemoval(${PROJECT}, ${TREE})`,
      `review(${PROJECT}, ${TREE})`,
      `merge(${PROJECT}, ${TREE}, abc123)`,
      `remove(${PROJECT}, ${TREE})`,
      "removeSession(s1)",
    ]);
  });

  it("an idle chat with no worktree: no popup, no stop, memory asked, then removed", async () => {
    const { deps: d, calls } = deps();
    const confirm = vi.fn(async () => true);
    expect(await closeSession(target(), { ...d, confirm })).toEqual({ kind: "closed" });
    expect(confirm).not.toHaveBeenCalled();
    expect(calls).toEqual(["stage:saving", "saved(s1)", "stage:closing", "removeSession(s1)"]);
  });

  it("asks first when the agent is working, naming the title", async () => {
    const { deps: d } = deps();
    const confirm = vi.fn(async () => true);
    await closeSession(target({ busy: true }), { ...d, confirm });
    expect(confirm).toHaveBeenCalledWith({ title: "Fix the login", agentWorking: true });
  });

  it("changes nothing when the owner keeps the chat: no stop, no memory question, no removal", async () => {
    const { deps: d, calls } = deps({ confirm: async () => false });
    expect(await closeSession(target({ busy: true, worktreeCwd: TREE }), d)).toEqual({ kind: "kept" });
    expect(calls).toEqual([]);
  });

  it("is kept, not closed, when the removal itself declines", async () => {
    const { deps: d } = deps({ removeSession: async () => false });
    expect(await closeSession(target(), d)).toEqual({ kind: "kept" });
  });
});

describe("closeSession: the memory gate", () => {
  it("removes nothing and never touches the worktree when memory says not saved", async () => {
    const { deps: d, calls } = deps({ saved: async () => NOT_SAVED });
    const outcome = await closeSession(target({ worktreeCwd: TREE }), d);
    expect(outcome.kind).toBe("blocked");
    expect(outcome.kind === "blocked" && outcome.reason).toContain("Memory is still saving this chat.");
    expect(outcome.kind === "blocked" && outcome.reason).toContain("Press X again to retry");
    expect(touchedTree(calls)).toBe(false);
    expect(calls).not.toContain("removeSession(s1)");
    expect(calls).not.toContain("stage:closing");
  });

  it("counts a memory check that throws as not saved", async () => {
    const { deps: d, calls } = deps({
      saved: async () => {
        throw new Error("engine unreachable");
      },
    });
    const outcome = await closeSession(target({ worktreeCwd: TREE }), d);
    expect(outcome.kind === "blocked" && outcome.reason).toContain("engine unreachable");
    expect(touchedTree(calls)).toBe(false);
    expect(calls).not.toContain("removeSession(s1)");
  });

  it("stops a working agent before memory is asked, so it cannot save more turns after the check", async () => {
    const { deps: d, calls } = deps({ saved: async () => NOT_SAVED });
    await closeSession(target({ busy: true }), d);
    expect(calls.indexOf("stop(s1)")).toBeGreaterThan(-1);
    expect(calls.indexOf("stop(s1)")).toBeLessThan(calls.indexOf("stage:saving"));
  });

  it("can be retried: the same close succeeds once memory says saved", async () => {
    let saved: MemorySaved = NOT_SAVED;
    const { deps: d, calls } = deps({ saved: async () => saved });
    expect((await closeSession(target(), d)).kind).toBe("blocked");
    saved = { saved: true };
    expect(await closeSession(target(), d)).toEqual({ kind: "closed" });
    expect(calls.filter((call) => call === "removeSession(s1)")).toHaveLength(1);
  });

  it("has no override: every refusal is final for that press and offers only a retry", async () => {
    const { deps: d, calls } = deps({ saved: async () => NOT_SAVED });
    const confirm = vi.fn(async () => true);
    const outcome = await closeSession(target(), { ...d, confirm });
    expect(outcome.kind).toBe("blocked");
    expect(confirm).not.toHaveBeenCalled();
    expect(outcome.kind === "blocked" && outcome.reason.toLowerCase()).not.toContain("anyway");
    expect(calls).not.toContain("removeSession(s1)");
  });

  it("never touches memory itself: no request of any kind leaves closeSession", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    const { deps: d } = deps();
    await closeSession(target({ busy: true, worktreeCwd: TREE }), d);
    await closeSession(target(), d);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("closeSession: a chat with a worktree", () => {
  const withTree = (over: Partial<CloseTarget> = {}) => target({ worktreeCwd: TREE, ...over });

  it("clears the worktree without a merge when it has nothing to bring in", async () => {
    const { deps: d, calls } = deps();
    d.worktrees.review = async () => review({ changed: [] });
    await closeSession(withTree(), d);
    expect(calls.some((call) => call.startsWith("merge"))).toBe(false);
    expect(calls).toContain(`remove(${PROJECT}, ${TREE})`);
  });

  it("never forces the removal", async () => {
    const remove = vi.fn(async () => undefined);
    const { deps: d } = deps();
    d.worktrees.remove = remove;
    await closeSession(withTree(), d);
    expect(remove).toHaveBeenCalledWith(PROJECT, TREE);
    expect(remove.mock.calls[0]).toHaveLength(2);
  });

  it("keeps the chat and the worktree when the review reports conflicts", async () => {
    const { deps: d, calls } = deps();
    d.worktrees.review = async () => review({ conflicts: ["src/a.ts", "src/b.ts"] });
    const outcome = await closeSession(withTree(), d);
    expect(outcome.kind).toBe("blocked");
    expect(outcome.kind === "blocked" && outcome.reason).toContain("src/a.ts, src/b.ts");
    expect(outcome.kind === "blocked" && outcome.reason).toContain("kept");
    expect(calls.some((call) => call.startsWith("merge") || call.startsWith("remove"))).toBe(false);
  });

  it("keeps both when the worktree has uncommitted changes, and never reviews or merges it", async () => {
    const { deps: d, calls } = deps({}, [mainTree(), worktree({ dirty: true })]);
    const outcome = await closeSession(withTree(), d);
    expect(outcome.kind === "blocked" && outcome.reason).toContain("uncommitted changes");
    expect(calls.some((call) => /^(review|merge|remove|checkRemoval)/.test(call))).toBe(false);
  });

  it("keeps both when the worktree is locked or has no branch", async () => {
    for (const over of [{ locked: true }, { branch: null }]) {
      const { deps: d, calls } = deps({}, [mainTree(), worktree(over)]);
      const outcome = await closeSession(withTree(), d);
      expect(outcome.kind).toBe("blocked");
      expect(calls.some((call) => /^(review|merge|remove)/.test(call))).toBe(false);
    }
  });

  it("merges nothing when the removal preflight fails (open files, terminals)", async () => {
    const { deps: d, calls } = deps();
    d.worktrees.checkRemoval = async () => {
      throw new Error("Close the terminals using this worktree first.");
    };
    const outcome = await closeSession(withTree(), d);
    expect(outcome.kind === "blocked" && outcome.reason).toContain("Close the terminals");
    expect(calls.some((call) => /^(review|merge|remove)/.test(call))).toBe(false);
  });

  it("keeps both and says so when the merge fails", async () => {
    const { deps: d, calls } = deps();
    d.worktrees.merge = async () => {
      throw new Error("Could not merge feature into main: dirty tree");
    };
    const outcome = await closeSession(withTree(), d);
    expect(outcome.kind === "blocked" && outcome.reason).toContain("could not be merged");
    expect(calls.some((call) => /^(remove)/.test(call))).toBe(false);
  });

  it("keeps the chat, and says the work is already merged, when the removal fails after the merge", async () => {
    const { deps: d, calls } = deps();
    d.worktrees.remove = async () => {
      throw new Error("worktree is busy");
    };
    const outcome = await closeSession(withTree(), d);
    expect(outcome.kind === "blocked" && outcome.reason).toContain("was merged into main");
    expect(outcome.kind === "blocked" && outcome.reason).toContain("worktree is busy");
    expect(calls).not.toContain("removeSession(s1)");
  });

  it("removes only the chat and leaves the worktree when another chat uses it", async () => {
    const { deps: d, calls } = deps({ openSessions: () => [{ id: "s2", cwd: PROJECT, worktreeCwd: TREE }] });
    expect(await closeSession(withTree(), d)).toEqual({ kind: "closed" });
    expect(calls.some((call) => /^(review|merge|remove\(|checkRemoval)/.test(call))).toBe(false);
    expect(calls).toContain("removeSession(s1)");
  });

  it("leaves the worktree when a saved chat of the worktree is not open", async () => {
    const { deps: d, calls } = deps({}, [mainTree(), worktree({ sessionIds: ["s1", "saved-2"] })]);
    expect(await closeSession(withTree(), d)).toEqual({ kind: "closed" });
    expect(calls.some((call) => /^(review|merge|remove\()/.test(call))).toBe(false);
  });

  it("skips the worktree when it is already gone", async () => {
    const { deps: d, calls } = deps({}, [mainTree()]);
    expect(await closeSession(withTree(), d)).toEqual({ kind: "closed" });
    expect(calls.some((call) => /^(review|merge|remove\()/.test(call))).toBe(false);
  });

  it("does not touch a worktree the chat already left", async () => {
    const { deps: d, calls } = deps();
    await closeSession(withTree({ worktreeRemoved: true }), d);
    expect(touchedTree(calls)).toBe(false);
  });

  it("keeps both when the agent cannot be stopped, and asks memory nothing", async () => {
    const { deps: d, calls } = deps({
      stopAgent: async () => {
        throw new Error("stuck");
      },
    });
    const outcome = await closeSession(withTree({ busy: true }), d);
    expect(outcome.kind === "blocked" && outcome.reason).toContain("could not be stopped");
    expect(calls).not.toContain("removeSession(s1)");
    expect(calls).not.toContain("saved(s1)");
  });
});
