// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { approvalNotices } from "./approvalToast";
import { newSession } from "../../sessions/model/session";

/*
 * "Agent questions as popup cards" (Settings › Agents, the owner 2026-11-15): turned off, a question is
 * answered in its chat only; a tool approval is still always a card. Each case names what breaks it.
 */

const question = {
  requestId: 9,
  title: "Which file?",
  questions: [{ id: "q1", prompt: "Which file?", multiSelect: false, allowCustom: true, options: [{ id: "a.ts", label: "a.ts" }] }],
};

describe("question popups", () => {
  // Fails if the switch is ignored, or turning it off takes the approval cards with it.
  it("leave a question to its chat when off, and keep every approval a card", () => {
    const asking = { ...newSession(), pendingQuestion: question };
    const approving = {
      ...newSession(),
      blocks: [{ id: "t1", role: "tool" as const, text: "Run", tool: { title: "Run", kind: "execute" }, approval: { requestId: 3 } }],
    };
    expect(approvalNotices([asking, approving]).map((notice) => notice.kind)).toEqual(["question", "approval"]);
    expect(approvalNotices([asking, approving], { questionPopups: true }).map((notice) => notice.kind)).toEqual(["question", "approval"]);
    expect(approvalNotices([asking, approving], { questionPopups: false }).map((notice) => notice.kind)).toEqual(["approval"]);
  });
});
