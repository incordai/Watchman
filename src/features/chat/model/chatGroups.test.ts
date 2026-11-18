// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every request the engine got, answered as a real engine would for these routes. */
const engine = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; path: string; body: Record<string, unknown> | null }>,
}));

vi.mock("../../memory/model/memoryEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../memory/model/memoryEngine")>();
  return {
    ...real,
    fetchEngine: (path: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      engine.calls.push({ method, path, body: init?.body ? JSON.parse(init.body) : null });
      if (method === "POST" && path.endsWith("/registry/spaces")) {
        return Promise.resolve(
          new Response(JSON.stringify({ space: { id: "chat-ab12cd", name: "Office", kind: "chat" } }), { status: 201 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    },
  };
});

const { CHAT_WINDOW_SCOPE } = await import("./chatScope");
const { USER_CHAT } = await import("./chatMemory");
const { removeWorkspace } = await import("./chatStore");
const groups = await import("./chatGroups");
import type { ChatState, ChatThread } from "./chatStore";

const chat = (id: string, workspaceId: string, saved: boolean): ChatThread => ({
  id,
  workspaceId,
  title: id,
  createdAt: 1,
  updatedAt: 1,
  messages: [{ id: `${id}-m`, role: "user", text: "hi", at: 1, saved }],
});

const state = (over: Partial<ChatState> = {}): ChatState => ({
  workspaces: [
    { id: "ws-personal", name: "Personal", createdAt: 1 },
    { id: "ws-office", name: "Office", createdAt: 2 },
  ],
  chats: [],
  activeWorkspaceId: "ws-personal",
  harness: "claude",
  model: "",
  modelSettings: {},
  ...over,
});

beforeEach(() => {
  engine.calls.length = 0;
});

describe("chat groups, each with a memory of its own (the owner, 2026-11-02)", () => {
  it("keeps Personal on the owner's own chat, and a registered group on its own space", () => {
    expect(groups.withGroupMemory(CHAT_WINDOW_SCOPE, state()).save).toBe(USER_CHAT);
    const office = state({
      activeWorkspaceId: "ws-office",
      workspaces: [state().workspaces[0]!, { id: "ws-office", name: "Office", createdAt: 2, memoryId: "chat-ab12cd" }],
    });
    const scope = groups.withGroupMemory(CHAT_WINDOW_SCOPE, office);
    expect(scope.save).toEqual({ space: "chat-ab12cd" });
    expect(scope.recall).toEqual([{ space: "chat-ab12cd" }]);
  });

  it("saves and recalls nothing for a new group until it has its memory: never Personal's", () => {
    const scope = groups.withGroupMemory(CHAT_WINDOW_SCOPE, state({ activeWorkspaceId: "ws-office" }));
    expect(scope.save).toBeNull();
    expect(scope.recall).toEqual([]);
    expect(groups.groupToRegister(state({ activeWorkspaceId: "ws-office" }))).toEqual({ id: "ws-office", name: "Office" });
    expect(groups.groupToRegister(state())).toBeNull();
  });

  it("leaves an agent's or a company's page on its own memory", () => {
    const agent = { ...CHAT_WINDOW_SCOPE, chatWindow: false, save: { space: "agent-1" }, recall: [{ space: "agent-1" }] };
    expect(groups.withGroupMemory(agent, state({ activeWorkspaceId: "ws-office" }))).toBe(agent);
  });

  it("registers a group as a `chat` space and moves its chats already in Personal's memory into it", async () => {
    const before = state({
      activeWorkspaceId: "ws-office",
      chats: [chat("wchat-saved", "ws-office", true), chat("wchat-unsaved", "ws-office", false), chat("wchat-home", "ws-personal", true)],
    });
    const { memoryId, failed } = await groups.registerGroup(before, { id: "ws-office", name: "Office" });
    expect(memoryId).toBe("chat-ab12cd");
    expect(failed).toEqual([]);

    const register = engine.calls.find((c) => c.method === "POST" && c.path.endsWith("/registry/spaces"))!;
    expect(register.body).toEqual({ name: "Office", kind: "chat" });
    // Only the group's own saved chat moves; Personal's stays where it is.
    const touched = engine.calls.filter((c) => c.path.includes("wchat-")).map((c) => c.path);
    expect(touched.every((p) => p.includes("wchat-saved"))).toBe(true);
    expect(touched.length).toBeGreaterThan(0);

    const after = groups.withGroupMemoryId(before, "ws-office", memoryId);
    expect(after.workspaces[1]!.memoryId).toBe("chat-ab12cd");
    expect(groups.withGroupMemoryId(after, "ws-office", "other")).toBe(after);
  });

  it("moves a chat's memory by saving it there before forgetting it here, and names one that could not move", async () => {
    const order: string[] = [];
    const failed = await groups.moveGroupChatsToPersonal(
      state({
        workspaces: [state().workspaces[0]!, { id: "ws-office", name: "Office", createdAt: 2, memoryId: "chat-ab12cd" }],
        chats: [chat("wchat-a", "ws-office", true), chat("wchat-b", "ws-office", true)],
      }),
      "ws-office",
      {
        move: async (id, from, to) => {
          order.push(`${id}:${JSON.stringify(from)}->${JSON.stringify(to)}`);
          if (id === "wchat-b") throw new Error("engine down");
        },
      },
    );
    expect(order).toEqual([
      'wchat-a:{"space":"chat-ab12cd"}->{"userChat":true}',
      'wchat-b:{"space":"chat-ab12cd"}->{"userChat":true}',
    ]);
    expect(failed).toEqual(["wchat-b"]);
  });

  it("never removes Personal, and renames a group's memory with it (never Personal's)", async () => {
    const s = state({
      workspaces: [state().workspaces[0]!, { id: "ws-office", name: "Office", createdAt: 2, memoryId: "chat-ab12cd" }],
    });
    expect(removeWorkspace(s, "ws-personal")).toBe(s);
    expect(removeWorkspace(s, "ws-office").workspaces.map((w) => w.id)).toEqual(["ws-personal"]);

    const renamed: string[] = [];
    const rename = async (id: string, name: string) => void renamed.push(`${id}=${name}`);
    await groups.renameGroupMemory(s, "ws-office", " Work ", rename);
    await groups.renameGroupMemory(s, "ws-personal", "Me", rename);
    expect(renamed).toEqual(["chat-ab12cd=Work"]);
  });
});
