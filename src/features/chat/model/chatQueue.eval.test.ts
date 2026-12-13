// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  createQueuedChatMessage,
  enqueueChatMessage,
  PENDING_CHAT_QUEUE_KEY,
  popNextQueuedMessage,
  queuedForChat,
  removeQueuedChatMessage,
  updateQueuedChatMessage,
  type QueuedChatMessage,
} from "./chatQueue";

describe("chatQueue FIFO & edge-case evals", () => {
  it("preserves strict FIFO order per chat thread without cross-thread leakage", () => {
    let q: QueuedChatMessage[] = [];
    q = enqueueChatMessage(q, createQueuedChatMessage("chat-1", "first on chat 1", [], 100));
    q = enqueueChatMessage(q, createQueuedChatMessage("chat-2", "first on chat 2", [], 101));
    q = enqueueChatMessage(q, createQueuedChatMessage("chat-1", "second on chat 1", [], 102));
    q = enqueueChatMessage(q, createQueuedChatMessage("chat-1", "third on chat 1", [], 103));

    expect(queuedForChat(q, "chat-1").map((m) => m.text)).toEqual([
      "first on chat 1",
      "second on chat 1",
      "third on chat 1",
    ]);
    expect(queuedForChat(q, "chat-2").map((m) => m.text)).toEqual(["first on chat 2"]);

    const step1 = popNextQueuedMessage(q, "chat-1");
    expect(step1.head?.text).toBe("first on chat 1");
    const step2 = popNextQueuedMessage(step1.rest, "chat-1");
    expect(step2.head?.text).toBe("second on chat 1");
    const step3 = popNextQueuedMessage(step2.rest, "chat-2");
    expect(step3.head?.text).toBe("first on chat 2");
    const step4 = popNextQueuedMessage(step3.rest, "chat-1");
    expect(step4.head?.text).toBe("third on chat 1");
    expect(step4.rest).toEqual([]);
  });

  it("holds auto-dispatch while the head item is being edited and resumes after save", () => {
    const first = createQueuedChatMessage("chat-1", "original draft", [], 100);
    const second = createQueuedChatMessage("chat-1", "follow-up", [], 101);
    let q = enqueueChatMessage(enqueueChatMessage([], first), second);

    const held = popNextQueuedMessage(q, "chat-1", first.id);
    expect(held.head).toBeNull();
    expect(held.rest).toHaveLength(2);

    q = updateQueuedChatMessage(q, first.id, "refined draft");
    const popped = popNextQueuedMessage(q, "chat-1", null);
    expect(popped.head?.text).toBe("refined draft");
    expect(popped.rest.map((m) => m.text)).toEqual(["follow-up"]);
  });

  it("removes items on cancel or blank edit and drains pending-chat items on first chat settle", () => {
    const pending = createQueuedChatMessage(null, "queued during initial chat creation", [], 100);
    expect(pending.chatId).toBe(PENDING_CHAT_QUEUE_KEY);
    let q = enqueueChatMessage([], pending);

    const popped = popNextQueuedMessage(q, "chat-created-123");
    expect(popped.head?.text).toBe("queued during initial chat creation");
    expect(popped.rest).toEqual([]);

    const extra = createQueuedChatMessage("chat-1", "cancel me", [], 105);
    q = enqueueChatMessage([], extra);
    expect(removeQueuedChatMessage(q, extra.id)).toEqual([]);
    expect(updateQueuedChatMessage(q, extra.id, "   ")).toEqual([]);
  });
});
