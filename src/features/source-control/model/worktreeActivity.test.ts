import { describe, expect, it } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import {
  agentFiles,
  agentsByWorktree,
  mainCheckoutInUse,
  worktreeAgentsFromSessions,
  worktreeCommitMessage,
  type WorktreeAgent,
} from "./worktreeActivity";
import { finishedAgentWorktrees, OTHER_TOOL_IDLE_MS, type Worktree } from "./worktrees";

const tree = (path: string, extra: Partial<Worktree> = {}): Worktree => ({
  path,
  branch: "mc/login",
  head: "abc",
  isMain: false,
  locked: false,
  prunable: false,
  missing: false,
  dirty: false,
  unpushed: 0,
  merged: true,
  sessionIds: [],
  unarchivedSessionIds: [],
  ...extra,
});

describe("agentFiles", () => {
  const user = { role: "user" as const };
  const write = (path: string) => ({ role: "tool" as const, tool: { preview: { kind: "write" as const, path } } });
  const read = (path: string) => ({ role: "tool" as const, tool: { preview: { kind: "read" as const, path } } });

  it("lists the files written in the latest turn, once each, newest last", () => {
    const blocks = [user, write("old.js"), user, write("a.js"), read("b.js"), write("c.js"), write("a.js")];
    expect(agentFiles(blocks, false)).toEqual({ files: ["c.js", "a.js"] });
  });

  it("marks the file being written now only while the agent works and its latest step is that write", () => {
    expect(agentFiles([user, write("a.js")], true)).toEqual({ files: ["a.js"], editing: "a.js" });
    expect(agentFiles([user, write("a.js"), read("b.js")], true)).toEqual({ files: ["a.js"] });
    expect(agentFiles([user, write("a.js")], false)).toEqual({ files: ["a.js"] });
  });
});

describe("finishedAgentWorktrees", () => {
  it("picks an agent's worktree that is merged, clean and has no open conversation", () => {
    expect(finishedAgentWorktrees([tree("D:/w/done")], []).map((t) => t.path)).toEqual(["D:/w/done"]);
  });

  it("keeps anything that could lose work or is still in use", () => {
    const keep = [
      tree("D:/w/main", { isMain: true }),
      tree("D:/w/dirty", { dirty: true }),
      tree("D:/w/unknown-status", { dirty: null }),
      tree("D:/w/unmerged", { merged: false }),
      tree("D:/w/merge-unknown", { merged: undefined }),
      tree("D:/w/locked", { locked: true }),
      tree("D:/w/by-hand", { branch: "feature/x" }),
      tree("D:/w/orchestrator", { branch: "mc/orch-abc" }),
      tree("D:/w/detached", { branch: null }),
      tree("D:/w/in-use"),
      // A saved conversation, not open in a tab and not archived, may come back.
      tree("D:/w/saved-chat", { sessionIds: ["s1"], unarchivedSessionIds: ["s1"] }),
      // An older engine that does not say: counted as in use.
      tree("D:/w/not-said", { unarchivedSessionIds: undefined }),
    ];
    const open = { cwd: "D:/repo", worktreeCwd: "D:/w/in-use/src", worktreeRemoved: undefined };
    expect(finishedAgentWorktrees(keep, [open])).toEqual([]);
  });

  it("lets an archived conversation go with its worktree", () => {
    expect(finishedAgentWorktrees([tree("D:/w/done", { sessionIds: ["old"], unarchivedSessionIds: [] })], [])).toHaveLength(1);
  });

  it("does not count a conversation whose worktree was already removed", () => {
    const detached = { cwd: "D:/repo", worktreeCwd: "D:/w/done", worktreeRemoved: true };
    expect(finishedAgentWorktrees([tree("D:/w/done")], [detached])).toHaveLength(1);
  });

  describe("another tool's agent worktree", () => {
    const now = 1_800_000_000_000;
    const main = tree("D:/Projects/Chat", { isMain: true, branch: "main", merged: undefined });
    const theirs = (name: string, idleMs: number | undefined, extra: Partial<Worktree> = {}) =>
      tree(`D:/Projects/Chat/.claude/worktrees/${name}`, {
        branch: `worktree-${name}`,
        lastActive: idleMs === undefined ? undefined : now - idleMs,
        ...extra,
      });

    it("goes once its work is in, nothing is uncommitted and it has sat untouched long enough", () => {
      const done = theirs("agent-done", OTHER_TOOL_IDLE_MS);
      expect(finishedAgentWorktrees([main, done], [], now)).toEqual([done]);
    });

    it("stays while it may still be in use or could lose work", () => {
      const keep = [
        // Just made: clean and level with the main branch, like a finished one.
        theirs("agent-new", 60_000),
        theirs("agent-almost", OTHER_TOOL_IDLE_MS - 1),
        theirs("agent-unknown-age", undefined),
        theirs("agent-dirty", OTHER_TOOL_IDLE_MS, { dirty: true }),
        theirs("agent-unmerged", OTHER_TOOL_IDLE_MS, { merged: false }),
        theirs("agent-detached", OTHER_TOOL_IDLE_MS, { branch: null }),
        theirs("agent-chat", OTHER_TOOL_IDLE_MS, { sessionIds: ["s1"], unarchivedSessionIds: ["s1"] }),
        // Same age and state, but made by hand somewhere else.
        tree("D:/Projects/Chat-review", { branch: "review", lastActive: now - OTHER_TOOL_IDLE_MS }),
      ];
      expect(finishedAgentWorktrees([main, ...keep], [], now)).toEqual([]);
    });

    it("needs the main checkout to know whose folder it is in", () => {
      expect(finishedAgentWorktrees([theirs("agent-done", OTHER_TOOL_IDLE_MS)], [], now)).toEqual([]);
    });
  });
});

const started = (cwd: string, extra: Partial<Session> = {}): Session => ({
  ...newSession("claude", cwd),
  blocks: [{ id: "u1", role: "user", text: "fix the login" } as Session["blocks"][number]],
  ...extra,
});

const agent = (sessionId: string, workCwd: string, state: WorktreeAgent["state"] = "idle"): WorktreeAgent => ({
  sessionId,
  workCwd,
  projectCwd: "D:/repo",
  title: sessionId,
  harness: "claude",
  state,
  files: [],
});

describe("worktreeAgentsFromSessions", () => {
  it("lists started agents with the working copy they edit and what they are doing", () => {
    const inTree = started("D:/repo", { worktreeCwd: "D:/repo-worktrees/a", busy: true });
    const onMain = started("D:/repo");
    const agents = worktreeAgentsFromSessions([inTree, onMain]);
    expect(agents.map((a) => [a.workCwd, a.state])).toEqual([
      ["D:/repo-worktrees/a", "running"],
      ["D:/repo", "idle"],
    ]);
  });

  it("lists only files inside the agent's worktree, not its own scratch files elsewhere", () => {
    const write = (path: string) => ({ id: path, role: "tool", text: "", tool: { preview: { kind: "write", path } } }) as Session["blocks"][number];
    const s = started("D:/repo", { worktreeCwd: "D:/repo-worktrees/a", busy: true });
    s.blocks = [...s.blocks, write("D:\\repo-worktrees\\a\\index.html"), write("C:\\Users\\me\\.agent\\scratch\\check.js")];
    const [agent] = worktreeAgentsFromSessions([s]);
    expect(agent!.files).toEqual(["D:\\repo-worktrees\\a\\index.html"]);
    // Its latest write was outside the project: nothing is shown as being edited.
    expect(agent!.editing).toBeUndefined();
  });

  it("leaves out drafts nobody has sent and sessions whose worktree was deleted", () => {
    const draft = newSession("claude", "D:/repo");
    const orphan = started("D:/repo", { worktreeCwd: "D:/repo-worktrees/gone", worktreeRemoved: true });
    expect(worktreeAgentsFromSessions([draft, orphan])).toEqual([]);
  });
});

describe("mainCheckoutInUse", () => {
  const draft = newSession("claude", "D:/repo");

  it("lets an agent working alone edit the project folder directly", () => {
    expect(mainCheckoutInUse([draft], draft)).toBe(false);
    // Another conversation that is done with its turn is not at work.
    expect(mainCheckoutInUse([draft, started("D:/repo")], draft)).toBe(false);
  });

  it("asks for a worktree while another agent works, or waits on the user, in the project folder", () => {
    expect(mainCheckoutInUse([draft, started("d:/Repo", { busy: true })], draft)).toBe(true);
    const asking = started("D:/repo", {
      pendingQuestion: { id: "q1", questions: [] } as unknown as Session["pendingQuestion"],
    });
    expect(mainCheckoutInUse([draft, asking], draft)).toBe(true);
  });

  it("ignores agents in their own worktree, in another project, or with a deleted worktree", () => {
    const others = [
      started("D:/repo", { busy: true, worktreeCwd: "D:/repo-worktrees/a" }),
      started("D:/repo", { busy: true, worktreePreparing: true }),
      started("D:/other", { busy: true }),
      started("D:/repo", { busy: true, worktreeRemoved: true }),
    ];
    expect(mainCheckoutInUse([draft, ...others], draft)).toBe(false);
  });

  it("does not count the new agent itself", () => {
    const self = { ...draft, busy: true };
    expect(mainCheckoutInUse([self], self)).toBe(false);
  });
});

describe("agentsByWorktree", () => {
  const trees =[{ path: "D:/repo" }, { path: "D:/repo-worktrees/a" }, { path: "D:/repo/.inner" }];

  it("files each agent under the deepest worktree holding its folder, matching paths case-insensitively on Windows", () => {
    const byTree = agentsByWorktree(trees, [
      agent("main", "D:/repo/src"),
      agent("a", "d:/Repo-Worktrees/A"),
      agent("inner", "D:/repo/.inner/pkg"),
      agent("elsewhere", "D:/other"),
    ]);
    expect(byTree.get("d:/repo")?.map((a) => a.sessionId)).toEqual(["main"]);
    expect(byTree.get("d:/repo-worktrees/a")?.map((a) => a.sessionId)).toEqual(["a"]);
    expect(byTree.get("d:/repo/.inner")?.map((a) => a.sessionId)).toEqual(["inner"]);
    expect([...byTree.values()].flat().some((a) => a.sessionId === "elsewhere")).toBe(false);
  });

  it("puts agents waiting on the user first, then working ones", () => {
    const byTree = agentsByWorktree(trees, [
      agent("idle", "D:/repo", "idle"),
      agent("running", "D:/repo", "running"),
      agent("waiting", "D:/repo", "waiting"),
    ]);
    expect(byTree.get("d:/repo")?.map((a) => a.sessionId)).toEqual(["waiting", "running", "idle"]);
  });
});

describe("worktreeCommitMessage", () => {
  it("names the work after the conversations that did it, else the branch", () => {
    expect(worktreeCommitMessage("mc/abc", [{ title: "Fix login", harness: "claude" }])).toBe("Fix login");
    expect(
      worktreeCommitMessage("mc/abc", [
        { title: "Fix login", harness: "claude" },
        { title: "Add tests", harness: "agy" },
        { title: "Fix login", harness: "claude" },
      ]),
    ).toBe("Fix login\n\n- Fix login\n- Add tests");
    expect(worktreeCommitMessage("mc/abc", [])).toBe("Work from mc/abc");
  });
});
