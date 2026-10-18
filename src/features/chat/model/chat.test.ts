import { describe, expect, it } from "vitest";
import { CHAT_ID_PREFIX, saveRequest } from "./chatMemory";
import { dayLabel, groupByDay } from "./chatDays";
import { buildChatPrompt, recentHistory } from "./chatPrompt";
import {
  addWorkspace,
  initialState,
  normalizeState,
  removeWorkspace,
  renameWorkspace,
  startChat,
  titleFrom,
  type ChatMessage,
} from "./chatStore";

const msg = (id: string, role: "user" | "assistant", text: string, at = 1_000): ChatMessage => ({ id, role, text, at });

describe("chat memory requests", () => {
  it("always saves to the local user's own chat — never a project", () => {
    const body = saveRequest("wchat-1", [msg("a", "user", "hi"), msg("b", "assistant", "hello", 5_000)]);
    expect(body).toMatchObject({ user_chat: true, conv_id: "wchat-1" });
    // Nothing that names a project (the engine refuses `user_chat` with any of
    // them), and no user: the engine resolves the local user itself.
    expect(body).not.toHaveProperty("space");
    expect(body).not.toHaveProperty("cwd");
    expect(body).not.toHaveProperty("assign_name");
    expect(body).not.toHaveProperty("user_id");
    expect(body.messages).toEqual([
      { role: "user", content: "hi", client_msg_id: "wchat-1:a", timestamp: 1 },
      { role: "assistant", content: "hello", client_msg_id: "wchat-1:b", timestamp: 5 },
    ]);
  });

  it("skips empty turns and keeps the same id for the same turn, so a retry stores nothing twice", () => {
    const first = saveRequest("wchat-1", [msg("a", "user", "hi"), msg("b", "assistant", "  ")]);
    const again = saveRequest("wchat-1", [msg("a", "user", "hi")]);
    expect(first.messages).toHaveLength(1);
    expect(first.messages[0]!.client_msg_id).toBe(again.messages[0]!.client_msg_id);
  });

  it("saves an agent's or company's chat into its own project, never the user's chat", () => {
    const body = saveRequest("wagent-a-1", [msg("a", "user", "hi")], { space: "p_agent" });
    expect(body).toMatchObject({ space: "p_agent", conv_id: "wagent-a-1" });
    expect(body).not.toHaveProperty("user_chat");
  });
});

describe("chat workspaces and chats", () => {
  it("starts with one workspace and gives every chat an id that marks it as a chat", () => {
    const state = initialState(0);
    expect(state.workspaces).toHaveLength(1);
    const [next, chat] = startChat(state, "How do I bake bread?\nwith details", 10);
    expect(chat.id.startsWith(CHAT_ID_PREFIX)).toBe(true);
    expect(chat.workspaceId).toBe(state.activeWorkspaceId);
    expect(chat.title).toBe("How do I bake bread?");
    expect(next.chats[0]).toBe(chat);
  });

  it("keys workspaces by id, so a rename changes only the label", () => {
    const a = addWorkspace(initialState(0), "Work");
    const id = a.activeWorkspaceId;
    const b = renameWorkspace(a, id, "Work stuff");
    expect(b.workspaces.find((w) => w.id === id)?.name).toBe("Work stuff");
    expect(renameWorkspace(b, id, "   ")).toBe(b);
  });

  it("moves a removed workspace's chats instead of losing them, and keeps the last workspace", () => {
    const base = initialState(0);
    const withWork = addWorkspace(base, "Work");
    const workId = withWork.activeWorkspaceId;
    const [withChat, chat] = startChat(withWork, "hello");
    const after = removeWorkspace(withChat, workId);
    expect(after.workspaces.map((w) => w.id)).toEqual([base.workspaces[0]!.id]);
    expect(after.chats.find((c) => c.id === chat.id)?.workspaceId).toBe(base.workspaces[0]!.id);
    expect(removeWorkspace(after, after.workspaces[0]!.id)).toBe(after);
  });

  it("repairs a damaged store row by row", () => {
    const state = normalizeState({
      workspaces: [{ id: "ws-1", name: "Mine" }, { nope: true }],
      chats: [
        { id: "wchat-1", workspaceId: "ws-gone", title: "t", messages: [] },
        { id: 5 },
      ],
      activeWorkspaceId: "ws-gone",
    });
    expect(state.workspaces.map((w) => w.id)).toEqual(["ws-1"]);
    expect(state.chats).toHaveLength(1);
    expect(state.chats[0]!.workspaceId).toBe("ws-1");
    expect(state.activeWorkspaceId).toBe("ws-1");
    expect(normalizeState("garbage").workspaces).toHaveLength(1);
  });

  it("keeps the chat's CLI, and reads an older store as Claude", () => {
    expect(normalizeState({ harness: "antigravity" }).harness).toBe("antigravity");
    expect(normalizeState({ harness: "codex" }).harness).toBe("codex");
    expect(normalizeState({ model: "claude:sonnet-5" }).harness).toBe("claude");
    expect(normalizeState({ harness: "cursor" }).harness).toBe("claude");
    // A coding-only harness: chat falls back to Claude.
    expect(normalizeState({ harness: "pi" }).harness).toBe("claude");
    // Incode answers chat too, so a chat that picked it keeps it.
    expect(normalizeState({ harness: "incode" }).harness).toBe("incode");
    // Incord Mini on this PC is a chat provider, kept across restarts.
    expect(normalizeState({ harness: "local" }).harness).toBe("local");
  });

  it("titles from the first line, trimmed for the sidebar", () => {
    expect(titleFrom("")).toBe("New chat");
    expect(titleFrom("x".repeat(80)).length).toBeLessThanOrEqual(60);
  });
});

describe("chat history days", () => {
  const now = new Date(2026, 8, 28, 15, 0).getTime();
  const at = (daysAgo: number) => new Date(2026, 8, 28 - daysAgo, 9, 0).getTime();

  it("labels by the local calendar", () => {
    expect(dayLabel(at(0), now)).toBe("Today");
    expect(dayLabel(at(1), now)).toBe("Yesterday");
    expect(dayLabel(at(3), now)).toBe("Previous 7 days");
    expect(dayLabel(at(20), now)).toBe("Previous 30 days");
    expect(dayLabel(new Date(2026, 3, 2).getTime(), now)).toMatch(/April/);
    expect(dayLabel(new Date(2025, 3, 2).getTime(), now)).toMatch(/2025/);
  });

  it("groups newest first", () => {
    const items = [{ t: at(3) }, { t: at(0) }, { t: at(1) }, { t: at(0) - 1000 }];
    const groups = groupByDay(items, (i) => i.t, now);
    expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday", "Previous 7 days"]);
    expect(groups[0]!.items[0]!.t).toBe(at(0));
  });
});

describe("chat prompt", () => {
  it("keeps the newest turns that fit the budget", () => {
    const history = [msg("1", "user", "a".repeat(50)), msg("2", "assistant", "b".repeat(50)), msg("3", "user", "c")];
    // Each turn costs its text plus 16 for the speaker label: the newest two take 17 + 66 = 83.
    expect(recentHistory(history, 90).map((m) => m.id)).toEqual(["2", "3"]);
    expect(recentHistory(history, 80).map((m) => m.id)).toEqual(["3"]);
    expect(recentHistory(history, 10_000)).toHaveLength(3);
  });

  it("puts this chat's topic, memory by topic, the conversation and the new message in order", () => {
    const prompt = buildChatPrompt({
      history: [msg("1", "user", "hi"), msg("2", "assistant", "hello")],
      message: "and now?",
      memory: ["- Topic t-0123456789abcdef01234567:", "  - (user) likes tea"],
      topic: "t-89abcdef0123456789abcdef",
    });
    const topicAt = prompt.indexOf("kept in the user's memory under topic t-89abcdef0123456789abcdef");
    const memoryAt = prompt.indexOf("likes tea");
    const historyAt = prompt.indexOf("Assistant: hello");
    const messageAt = prompt.indexOf("User: and now?");
    expect(topicAt).toBeGreaterThan(0);
    expect(memoryAt).toBeGreaterThan(topicAt);
    expect(prompt).toContain("by memory topic");
    expect(historyAt).toBeGreaterThan(memoryAt);
    expect(messageAt).toBeGreaterThan(historyAt);
  });

  it("swaps the plain-Markdown advice for the interactive pieces' rules when given", () => {
    const plain = buildChatPrompt({ history: [], message: "hi", memory: [] });
    expect(plain).toContain("Use Markdown where it helps");
    const rich = buildChatPrompt({ history: [], message: "hi", memory: [], format: "Write ```openui-lang blocks." });
    expect(rich).toContain("Write ```openui-lang blocks.");
    expect(rich).not.toContain("Use Markdown where it helps");
    expect(rich.indexOf("openui-lang")).toBeLessThan(rich.indexOf("User: hi"));
  });

  it("asks for web pages as full links in every format, so they can be opened and show their icon", () => {
    for (const format of [undefined, "Write ```openui-lang blocks."]) {
      const prompt = buildChatPrompt({ history: [], message: "new movies?", memory: [], format });
      expect(prompt).toContain("Markdown link with its full address");
      expect(prompt).toContain("never as a bare domain");
    }
  });
});
