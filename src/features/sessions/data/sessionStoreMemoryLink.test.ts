// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { linkMemorySession, MEMORY_LINK_SESSIONS, newSession } from "../model/session";
import { MEMORY_LINK_TOPICS, readSession, sanitizeMemoryLink, sanitizeSessionForPersist } from "./sessionStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

const link = {
  project: "proj-w",
  topics: ["t-1", "t-2"],
  sessions: ["0b1c6f2e-claude-session", "wsession-abc"],
  at: 1_700_000_000_000,
};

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

  it("reads a link saved before session ids were kept as linking none", () => {
    expect(sanitizeMemoryLink({ project: "proj-w", topics: ["t-1"], at: 9 })).toEqual({
      project: "proj-w",
      topics: ["t-1"],
      sessions: [],
      at: 9,
    });
  });

  it("remembers whose title the session wears, so an engine title is given once and never over the owner's", () => {
    expect(sanitizeMemoryLink({ ...link, engineTitle: " Relay pacer ", ownerTitle: true })).toEqual({
      ...link,
      engineTitle: "Relay pacer",
      ownerTitle: true,
    });
    expect(sanitizeMemoryLink({ ...link, engineTitle: "  ", ownerTitle: "yes" })).toEqual(link);
  });

  it("keeps only session ids memory could file under, no repeats, the newest up to the limit", () => {
    const sessions = ["s-old", "s-old", "../escape", "", 3, ...Array.from({ length: 10 }, (_, i) => `s-${i}`)];
    const clean = sanitizeMemoryLink({ project: "proj-w", topics: [], sessions, at: 1 });
    expect(clean?.sessions).toEqual(Array.from({ length: MEMORY_LINK_SESSIONS }, (_, i) => `s-${i + 2}`));
  });
});

describe("linking an agent's session id", () => {
  const base = { project: "proj-w", topics: [], sessions: ["a", "b"], at: 1 };

  it("adds it as the newest, moving it there if it was linked before", () => {
    expect(linkMemorySession(base, "c").sessions).toEqual(["a", "b", "c"]);
    expect(linkMemorySession(base, "a").sessions).toEqual(["b", "a"]);
    expect(linkMemorySession(base, "b")).toBe(base);
    expect(linkMemorySession(base, undefined)).toBe(base);
    expect(linkMemorySession(base, "  ")).toBe(base);
  });

  it("drops the oldest past the limit", () => {
    let next = { ...base, sessions: [] as string[] };
    for (let i = 0; i < MEMORY_LINK_SESSIONS + 2; i += 1) next = linkMemorySession(next, `s-${i}`);
    expect(next.sessions).toEqual(Array.from({ length: MEMORY_LINK_SESSIONS }, (_, i) => `s-${i + 2}`));
  });
});
