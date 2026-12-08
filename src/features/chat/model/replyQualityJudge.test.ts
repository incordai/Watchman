// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { judgeChatReply, SELF_CORRECT_MESSAGE } from "./replyQualityJudge";

describe("judgeChatReply (live quality judge & self-correction)", () => {
  it("passes a strong, grounded, conversational reply with a DNA follow-up question", () => {
    const verdict = judgeChatReply({
      question: "How can I grow Watchman across the globe to get eyes from big companies?",
      reply:
        "Focus on publishing verified public benchmarks against top coding agents and partnering with three enterprise engineering leads for case studies. By the way, what kind of daily routine keeps your energy sharpest during big launch weeks?",
      chatWindow: true,
      whiteboardRequested: false,
      whiteboardCallsExecuted: 0,
      whiteboardFailed: false,
      hasLiveData: true,
      hasMissingDnaTask: true,
    });
    expect(verdict.pass).toBe(true);
    expect(verdict.needsRetry).toBe(false);
    expect(verdict.issues).toEqual([]);
  });

  it("triggers self-correction when live data is falsely denied or unrelated Did-you-know trivia is pasted", () => {
    const denied = judgeChatReply({
      question: "What is Bitcoin price today?",
      reply: "I don't have access to real-time prices. Did you know your cortisol peaks naturally after waking?",
      chatWindow: true,
      whiteboardRequested: false,
      whiteboardCallsExecuted: 0,
      whiteboardFailed: false,
      hasLiveData: true,
      hasMissingDnaTask: false,
    });
    expect(denied.needsRetry).toBe(true);
    expect(denied.issues.map((i) => i.code)).toContain("ignored_live_data");
    expect(denied.issues.map((i) => i.code)).toContain("unrelated_did_you_know");
    expect(denied.retryInstructions).toContain("<watchman_reply_judge_retry>");
    expect(SELF_CORRECT_MESSAGE).toContain("I think I can do better");
  });

  it("triggers self-correction when a Whiteboard chart was requested but no drawing ran", () => {
    const wbMiss = judgeChatReply({
      question: "Create a Bitcoin graph in whiteboard",
      reply: "Sure, Bitcoin rose from 90k to 96k this week.",
      chatWindow: true,
      whiteboardRequested: true,
      whiteboardCallsExecuted: 0,
      whiteboardFailed: false,
      hasLiveData: true,
      hasMissingDnaTask: false,
    });
    expect(wbMiss.needsRetry).toBe(true);
    expect(wbMiss.issues.map((i) => i.code)).toContain("whiteboard_missing_draw");
  });
});
