// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../features/sessions/model/session";
import { applyHarnessEvent } from "../../integrations/harness/core/apply";
import { replyToQuestion } from "./questionReply";

/*
 * A reply to a session's question card, from the owner (`useTurnControls.ts` onQuestionReply) or
 * an orchestration lead for its worker (`useOrchestrationHost.ts` answerQuestion). Each case
 * names what breaks it.
 */

const questions = [
  {
    id: "q1",
    prompt: "What kind of pool game would you like?",
    multiSelect: false,
    allowCustom: true,
    options: [{ id: "Local two-player 8-ball", label: "Local two-player 8-ball" }],
  },
  {
    id: "q2",
    prompt: "How should it look and feel?",
    multiSelect: false,
    allowCustom: true,
    options: [{ id: "Classic green felt", label: "Classic green felt" }],
  },
];

function asked(answerAsMessage: boolean): Session {
  return applyHarnessEvent(newSession("codex", "/pool"), {
    type: "question.asked",
    requestId: 7,
    questions,
    ...(answerAsMessage ? { answerAsMessage: true } : {}),
  });
}

function harness(session: Session) {
  let sessions = [session];
  const io = {
    setSessions: (next: Session[] | ((prev: Session[]) => Session[])) => {
      sessions = typeof next === "function" ? next(sessions) : next;
    },
    send: vi.fn(),
    respond: vi.fn(),
  };
  return { io, current: () => sessions[0]! };
}

describe("a reply to a card answered by message", () => {
  // Fails if the answer is not one next turn with the readable text, or the card stays open.
  it("closes the card and sends the answer as the session's next turn", () => {
    const { io, current } = harness(asked(true));
    replyToQuestion(current(), 7, {
      kind: "answered",
      answers: { q1: ["Local two-player 8-ball"], q2: ["Classic green felt"] },
    }, io);
    expect(io.send.mock.calls).toEqual([
      ["What kind of pool game would you like? Local two-player 8-ball\nHow should it look and feel? Classic green felt"],
    ]);
    expect(io.respond).not.toHaveBeenCalled();
    expect(current().pendingQuestion).toBeUndefined();
    expect(current().blocks.at(-1)?.askedQuestion?.closed).toBe("answered");
  });

  // Fails if a skip sends anything, or leaves the card open.
  it("closes the card on a skip and sends nothing", () => {
    const { io, current } = harness(asked(true));
    replyToQuestion(current(), 7, { kind: "skipped" }, io);
    expect(io.send).not.toHaveBeenCalled();
    expect(io.respond).not.toHaveBeenCalled();
    expect(current().pendingQuestion).toBeUndefined();
    expect(current().blocks.at(-1)?.askedQuestion?.closed).toBe("skipped");
  });
});

describe("a reply to a card the agent waits on", () => {
  // Fails if the old requestUserInput path stops going to the harness.
  it("goes to the harness and touches nothing else", () => {
    const { io, current } = harness(asked(false));
    const before = current();
    replyToQuestion(before, 7, { kind: "answered", answers: { q1: ["Local two-player 8-ball"] } }, io);
    expect(io.respond).toHaveBeenCalledOnce();
    expect(io.send).not.toHaveBeenCalled();
    expect(current()).toBe(before);
  });

  // Fails if clicking Send after a restart or ended turn leaves the card stuck and drops the answer.
  it("closes the orphaned card and sends the answer as the next message when no live turn handles it", () => {
    const { io, current } = harness(asked(false));
    io.respond.mockReturnValue(false);
    replyToQuestion(current(), 7, {
      kind: "answered",
      answers: { q1: ["Local two-player 8-ball"] },
    }, io);
    expect(io.respond).toHaveBeenCalledOnce();
    expect(current().pendingQuestion).toBeUndefined();
    expect(io.send.mock.calls).toEqual([
      ["What kind of pool game would you like? Local two-player 8-ball"],
    ]);
  });

  // Fails if Skip on an orphaned question card leaves it open or sends a message.
  it("closes an orphaned card cleanly on Skip without sending a message", () => {
    const { io, current } = harness(asked(false));
    io.respond.mockReturnValue(false);
    replyToQuestion(current(), 7, { kind: "skipped" }, io);
    expect(io.respond).toHaveBeenCalledOnce();
    expect(current().pendingQuestion).toBeUndefined();
    expect(io.send).not.toHaveBeenCalled();
  });

  // Fails if a persisted card with NaN/null requestId fails to match and stays stuck on Send.
  it("matches NaN and persisted null requestIds when closing and sending an orphaned card", () => {
    const base = applyHarnessEvent(newSession("incode", "/inveda"), {
      type: "question.asked",
      requestId: Number.NaN,
      questions,
    });
    const { io, current } = harness(base);
    io.respond.mockReturnValue(false);
    replyToQuestion(current(), Number.NaN, {
      kind: "answered",
      answers: { q1: ["Local two-player 8-ball"] },
    }, io);
    expect(current().pendingQuestion).toBeUndefined();
    expect(io.send).toHaveBeenCalledWith(
      "What kind of pool game would you like? Local two-player 8-ball",
    );
  });
});
