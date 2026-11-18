// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { approvalNotices, pendingApprovalForSession } from "./approvalToast";
import { newSession, type Block } from "../../sessions/model/session";

function block(role: Block["role"], approval?: Block["approval"]): Block {
  return {
    id: crypto.randomUUID(),
    role,
    text: role === "tool" ? "Run command" : "Approve?",
    ...(role === "tool"
      ? { tool: { title: "Run command", kind: "execute" } }
      : {}),
    ...(approval ? { approval } : {}),
  };
}

describe("pendingApprovalForSession", () => {
  it("never toasts a worker approval, which its lead answers instead", () => {
    const worker = {
      ...newSession(),
      id: "worker",
      orchestrationLeadId: "lead",
      blocks: [block("tool", { requestId: 42 })],
    };
    expect(approvalNotices([worker])).toEqual([]);
    // The same approval on an ordinary session still reaches the user.
    const solo = { ...worker, orchestrationLeadId: undefined };
    expect(approvalNotices([solo])[0].sessionId).toBe("worker");
  });
  it("returns the latest undecided approval", () => {
    const session = newSession();
    session.blocks = [
      block("tool", { requestId: 1, decided: "allow" }),
      block("tool", { requestId: 2 }),
    ];
    const pending = pendingApprovalForSession(session);
    expect(pending?.requestId).toBe(2);
    expect(pending?.label).toBe("Shell");
    expect(pending?.kind).toBe("approval");
  });

  it("prefers a parked clarifying question over a tool approval", () => {
    const session = newSession();
    session.blocks = [block("tool", { requestId: 2 })];
    session.pendingQuestion = {
      requestId: 9,
      title: "Which file?",
      questions: [
        {
          id: "q1",
          prompt: "Which file?",
          multiSelect: false,
          allowCustom: true,
          options: [{ id: "a.ts", label: "a.ts" }],
        },
      ],
    };
    const pending = pendingApprovalForSession(session);
    expect(pending?.requestId).toBe(9);
    expect(pending?.kind).toBe("question");
    expect(pending?.label).toBe("Which file?");
  });
});

describe("approvalNotices", () => {
  it("shows a card for the approval in the focused conversation too", () => {
    const visible = newSession();
    visible.blocks = [block("tool", { requestId: 1 })];
    const hidden = newSession();
    hidden.blocks = [block("tool", { requestId: 2 })];

    expect(
      approvalNotices([visible, hidden]).map((notice) => notice.sessionId),
    ).toEqual([visible.id, hidden.id]);
  });

  // SPEC CHANGED 2026-11-14 by the owner ("every question the agent asks should be in a popup
  // notification with multiple choice"): this was "leaves a question in the focused conversation to
  // its form", a question's card shown only while its conversation was not the one being typed in.
  // Now a question is carded wherever the owner is; both forms read the session's one parked
  // question, so answering either closes the other.
  it("cards a question in the focused conversation too, as in any other", () => {
    const question = {
      requestId: 9,
      title: "Which file?",
      questions: [
        {
          id: "q1",
          prompt: "Which file?",
          multiSelect: false,
          allowCustom: true,
          options: [{ id: "a.ts", label: "a.ts" }],
        },
      ],
    };
    const visible = { ...newSession(), pendingQuestion: question };
    const hidden = { ...newSession(), pendingQuestion: question };

    expect(
      approvalNotices([visible, hidden]).map((notice) => [notice.sessionId, notice.kind]),
    ).toEqual([
      [visible.id, "question"],
      [hidden.id, "question"],
    ]);
  });

  it("takes a question's card away when its parked question is answered, wherever it was", () => {
    const asking = {
      ...newSession(),
      pendingQuestion: {
        requestId: 9,
        title: "Which file?",
        questions: [
          { id: "q1", prompt: "Which file?", multiSelect: false, allowCustom: true, options: [{ id: "a.ts", label: "a.ts" }] },
        ],
      },
    };
    expect(approvalNotices([asking]).map((notice) => notice.requestId)).toEqual([9]);
    // The transcript's form and the card both read this field, and either answer clears it.
    expect(approvalNotices([{ ...asking, pendingQuestion: undefined }])).toEqual([]);
  });

  it("cards an approval waiting behind a parked question", () => {
    const session = newSession();
    session.blocks = [block("tool", { requestId: 2 })];
    session.pendingQuestion = {
      requestId: 9,
      title: "Which file?",
      questions: [],
    };
    // SPEC CHANGED 2026-11-14 (see above): this expected only the approval, the question's card being
    // left to its form while its conversation was focused. The parked question is a card too, first.
    expect(
      approvalNotices([session]).map((n) => [n.kind, n.requestId]),
    ).toEqual([
      ["question", 9],
      ["approval", 2],
    ]);
  });

  it("cards an inbox session's approval but not one whose worktree is gone", () => {
    const inbox = {
      ...newSession(),
      inboxAsk: {
        key: "github:1",
        title: "Flaky check",
        url: "https://example.test/1",
        provider: "github" as const,
      },
      blocks: [block("tool", { requestId: 3 })],
    };
    const removed = {
      ...newSession(),
      worktreeRemoved: true,
      blocks: [block("tool", { requestId: 4 })],
    };
    expect(
      approvalNotices([inbox, removed]).map((n) => n.sessionId),
    ).toEqual([inbox.id]);
  });

  it("cards only the session that asks, not the others beside it", () => {
    const left = newSession();
    left.blocks = [block("tool", { requestId: 1 })];
    const right = newSession();

    expect(
      approvalNotices([left, right]).map((notice) => notice.sessionId),
    ).toEqual([left.id]);
  });
});
