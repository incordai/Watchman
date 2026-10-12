import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newSession } from "../model/session";
import { MEMORY_LINK_TOPICS, readSession, sanitizeMemoryLink, sanitizeSessionForPersist } from "./sessionStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

const link = { project: "proj-w", topics: ["t-1", "t-2"], at: 1_700_000_000_000 };

describe("a session's memory link", () => {
  it("is saved with the session and read back with it", async () => {
    const session = newSession("codex", "/tmp/project");
    session.blocks = [{ id: "u1", role: "user", text: "fix the search" }];
    session.memoryLink = link;
    const saved = sanitizeSessionForPersist(session);
    expect(saved.memoryLink).toEqual(link);

    vi.mocked(invoke).mockResolvedValueOnce({
      id: session.id,
      cwd: "/tmp/project",
      harness: "codex",
      model: session.model,
      modelSettings: {},
      runtimeMode: "supervised",
      title: "Search",
      blocks: saved.blocks,
      memoryLink: saved.memoryLink,
      createdAt: 1,
      updatedAt: 2,
    });
    const restored = await readSession(session.id);
    expect(invoke).toHaveBeenCalledWith("session_get", { sessionId: session.id });
    expect(restored?.memoryLink).toEqual(link);
  });

  it("is left off a session without one", () => {
    const session = newSession("codex", "/tmp/project");
    session.blocks = [{ id: "u1", role: "user", text: "hello" }];
    expect("memoryLink" in sanitizeSessionForPersist(session)).toBe(false);
  });

  it("keeps only engine ids, no repeats, at most the topic limit", () => {
    const topics = ["t-1", "t-1", "../escape", "", 7, ...Array.from({ length: 12 }, (_, i) => `t-${i + 2}`)];
    const clean = sanitizeMemoryLink({ project: "proj-w", topics, at: 5.7 });
    expect(clean?.topics[0]).toBe("t-1");
    expect(clean?.topics).not.toContain("../escape");
    expect(new Set(clean?.topics).size).toBe(clean?.topics.length);
    expect(clean?.topics.length).toBe(MEMORY_LINK_TOPICS);
    expect(clean?.at).toBe(5);
    expect(sanitizeMemoryLink({ project: "../../etc", topics: [] })).toBeUndefined();
    expect(sanitizeMemoryLink(null)).toBeUndefined();
  });
});
