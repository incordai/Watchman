import { describe, expect, it } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import { agentsByWorktree, worktreeAgentsFromSessions, type WorktreeAgent } from "./worktreeActivity";

const started = (cwd: string, extra: Partial<Session> = {}): Session => ({
  ...newSession("claude", cwd),
  blocks: [{ id: "u1", role: "user", text: "fix the login" } as Session["blocks"][number]],
  ...extra,
});

const agent = (sessionId: string, workCwd: string, state: WorktreeAgent["state"] = "idle"): WorktreeAgent => ({
  sessionId,
  workCwd,
  title: sessionId,
  harness: "claude",
  state,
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

  it("leaves out drafts nobody has sent and sessions whose worktree was deleted", () => {
    const draft = newSession("claude", "D:/repo");
    const orphan = started("D:/repo", { worktreeCwd: "D:/repo-worktrees/gone", worktreeRemoved: true });
    expect(worktreeAgentsFromSessions([draft, orphan])).toEqual([]);
  });
});

describe("agentsByWorktree", () => {
  const trees = [{ path: "D:/repo" }, { path: "D:/repo-worktrees/a" }, { path: "D:/repo/.inner" }];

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
