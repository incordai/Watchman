// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { ChatThread } from "./chatStore";
import { CHAT_STREAM_MAX_BYTES, mergeChat, readStreamedChat, streamableChat } from "./chatStream";

const chat = (messages: ChatThread["messages"], extra: Partial<ChatThread> = {}): ChatThread => ({
  id: "wchat-1",
  workspaceId: "ws-a",
  title: "Hello",
  createdAt: 1,
  updatedAt: 10,
  messages,
  ...extra,
});

describe("chat stream", () => {
  it("pushes the reply as it streams, each message marked saved", () => {
    const pushed = streamableChat(
      chat([
        { id: "u1", role: "user", text: "hi", at: 1 },
        { id: "r1", role: "assistant", text: "", at: 2 },
      ]),
      { id: "r1", text: "Hel" },
    );
    expect(pushed.messages.map((m) => m.text)).toEqual(["hi", "Hel"]);
    // Only the device that ran the chat saves it to memory.
    expect(pushed.messages.every((m) => m.saved)).toBe(true);
  });

  it("keeps a pushed chat under the size limit by dropping the oldest messages", () => {
    const big = "x".repeat(30_000);
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, role: "user" as const, text: big, at: i }));
    const pushed = streamableChat(chat(many), null);
    expect(JSON.stringify(pushed).length).toBeLessThanOrEqual(CHAT_STREAM_MAX_BYTES);
    expect(pushed.messages.at(-1)?.id).toBe("m29");
  });

  it("reads an announcement, with the chat list it belongs to", () => {
    const read = readStreamedChat({
      origin: "page-x",
      chat: { ...chat([{ id: "u1", role: "user", text: "hi", at: 1 }, { bogus: true }]), store: "watchman.chat.v1" },
    });
    expect(read?.origin).toBe("page-x");
    expect(read?.store).toBe("watchman.chat.v1");
    expect(read?.chat.messages.map((m) => m.id)).toEqual(["u1"]);
    expect("store" in (read?.chat ?? {})).toBe(false);
    expect(read?.deleted).toBe(false);
    const gone = readStreamedChat({ origin: "page-x", chat: { id: "wchat-1", messages: [], deleted: true, store: "s" } });
    expect(gone?.deleted).toBe(true);
    expect("deleted" in (gone?.chat ?? {})).toBe(false);
    expect(readStreamedChat({ origin: "page-x" })).toBeNull();
    expect(readStreamedChat(null)).toBeNull();
  });

  it("merges a pushed chat: a message held is replaced, a new one added in time order", () => {
    const local = chat([
      { id: "u1", role: "user", text: "hi", at: 1, saved: true },
      { id: "r1", role: "assistant", text: "Hel", at: 2 },
    ]);
    const incoming = chat(
      [
        { id: "r1", role: "assistant", text: "Hello there", at: 2, saved: true },
        { id: "u2", role: "user", text: "again", at: 3, saved: true },
      ],
      { workspaceId: "ws-other", updatedAt: 20, title: "Hello renamed" },
    );
    const merged = mergeChat(local, incoming, "ws-home");
    expect(merged.messages.map((m) => [m.id, m.text])).toEqual([
      ["u1", "hi"],
      ["r1", "Hello there"],
      ["u2", "again"],
    ]);
    expect(merged.workspaceId).toBe("ws-a");
    expect(merged.updatedAt).toBe(20);
    expect(merged.title).toBe("Hello renamed");
  });

  it("adds a chat this device does not have to its first workspace", () => {
    const incoming = chat([{ id: "u1", role: "user", text: "from the phone", at: 1, saved: true }], {
      workspaceId: "ws-phone",
    });
    expect(mergeChat(undefined, incoming, "ws-home")).toEqual({ ...incoming, workspaceId: "ws-home" });
  });
});
