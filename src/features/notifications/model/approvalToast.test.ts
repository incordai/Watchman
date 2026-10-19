import { describe, expect, it } from "vitest";
import { newTab, splitPane } from "../../workspace/model/layout";
import {
  approvalNotices,
  isSessionConversationFocused,
  pendingApprovalForSession,
} from "./approvalToast";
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
    const leadTab = newTab("lead");
    const otherTab = newTab("unrelated");
    const tabs = [leadTab, otherTab];
    for (const active of [leadTab, otherTab])
      expect(approvalNotices([worker], active.id, tabs, true)).toEqual([]);
    // The same approval on an ordinary session still reaches the user.
    const solo = { ...worker, orchestrationLeadId: undefined };
    expect(
      approvalNotices([solo], otherTab.id, tabs, true)[0].sessionId,
    ).toBe("worker");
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

describe("isSessionConversationFocused", () => {
  it("is true only when the session pane is focused on the active tab", () => {
    const session = newSession();
    const tab = newTab(session.id);
    expect(isSessionConversationFocused(session.id, tab.id, [tab], true)).toBe(
      true,
    );
    expect(isSessionConversationFocused(session.id, tab.id, [tab], false)).toBe(
      false,
    );
    expect(isSessionConversationFocused("other", tab.id, [tab], true)).toBe(
      false,
    );
  });
});

describe("approvalNotices", () => {
  it("shows a card for the approval in the focused conversation too", () => {
    const visible = newSession();
    visible.blocks = [block("tool", { requestId: 1 })];
    const hidden = newSession();
    hidden.blocks = [block("tool", { requestId: 2 })];

    const visibleTab = newTab(visible.id);
    const hiddenTab = newTab(hidden.id);

    expect(
      approvalNotices(
        [visible, hidden],
        visibleTab.id,
        [visibleTab, hiddenTab],
        true,
      ).map((notice) => notice.sessionId),
    ).toEqual([visible.id, hidden.id]);
  });

  it("leaves a question in the focused conversation to its form", () => {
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
    const visibleTab = newTab(visible.id);
    const hiddenTab = newTab(hidden.id);

    expect(
      approvalNotices(
        [visible, hidden],
        visibleTab.id,
        [visibleTab, hiddenTab],
        true,
      ).map((notice) => notice.sessionId),
    ).toEqual([hidden.id]);
  });

  it("cards an approval waiting behind a parked question", () => {
    const session = newSession();
    session.blocks = [block("tool", { requestId: 2 })];
    session.pendingQuestion = {
      requestId: 9,
      title: "Which file?",
      questions: [],
    };
    const tab = newTab(session.id);
    expect(
      approvalNotices([session], tab.id, [tab], true).map((n) => [
        n.kind,
        n.requestId,
      ]),
    ).toEqual([["approval", 2]]);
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
      approvalNotices([inbox, removed], "other", [], false).map(
        (n) => n.sessionId,
      ),
    ).toEqual([inbox.id]);
  });

  it("shows approvals in another pane on the same tab", () => {
    const left = newSession();
    left.blocks = [block("tool", { requestId: 1 })];
    const right = newSession();
    const tab = {
      ...newTab(left.id),
      layout: splitPane(newTab(left.id).layout, left.id, "right", right.id),
      focusedId: right.id,
    };

    expect(
      approvalNotices([left, right], tab.id, [tab], true).map(
        (notice) => notice.sessionId,
      ),
    ).toEqual([left.id]);
  });
});
