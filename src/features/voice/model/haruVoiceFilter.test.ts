// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearUserVoiceContext,
  evaluateVoiceInputForAutoSend,
  getRecentUserVoiceContext,
  recordUserVoiceContext,
  seedUserVoiceContext,
  type HaruClassification,
} from "./haruVoiceFilter";

describe("haruVoiceFilter", () => {
  beforeEach(() => {
    clearUserVoiceContext();
  });

  it("keeps a rolling window of the last 4 user commands per scope", () => {
    recordUserVoiceContext("fix the login bug", "chat");
    recordUserVoiceContext("run cargo test", "chat");
    recordUserVoiceContext("check the harbor score", "chat");
    recordUserVoiceContext("wire sonora noise suppression", "chat");
    recordUserVoiceContext("push to github", "chat");
    expect(getRecentUserVoiceContext("chat")).toEqual([
      "run cargo test",
      "check the harbor score",
      "wire sonora noise suppression",
      "push to github",
    ]);
  });

  it("fast-allows direct assistant addresses, voice commands, and computer-use requests with 0 Haru calls", async () => {
    const haru = vi.fn(async (): Promise<HaruClassification | null> => ({
      addressedToAi: false,
      reason: "side_conversation",
    }));

    const direct = await evaluateVoiceInputForAutoSend("Hey Uma, what time is it?", {
      enabled: true,
      classifyWithHaru: haru,
    });
    expect(direct.allow).toBe(true);
    expect(direct.source).toBe("fast_allow");

    const computerUse = await evaluateVoiceInputForAutoSend("open chrome and go to x.com", {
      enabled: true,
      classifyWithHaru: haru,
    });
    expect(computerUse.allow).toBe(true);
    expect(computerUse.reason).toBe("computer_use");

    const voiceCmd = await evaluateVoiceInputForAutoSend("stop listening", {
      enabled: true,
      classifyWithHaru: haru,
    });
    expect(voiceCmd.allow).toBe(true);
    expect(voiceCmd.reason).toBe("voice_command");

    const btwPrefix = await evaluateVoiceInputForAutoSend("by the way tell me what time it is", {
      enabled: true,
      classifyWithHaru: haru,
    });
    expect(btwPrefix.allow).toBe(true);
    expect(btwPrefix.reason).toBe("voice_command");

    expect(haru).not.toHaveBeenCalled();
  });

  it("fast-holds unmistakable phone calls and room side-conversations without disturbing the AI agent", async () => {
    const recent = [
      "check why the harbor test failed",
      "fix the auditor rule in Inmem",
      "rebuild watchman linux binary",
    ];
    const haru = vi.fn(async (): Promise<HaruClassification | null> => ({
      addressedToAi: true,
      reason: "on_topic",
    }));

    const phone = await evaluateVoiceInputForAutoSend("Hello? Yeah bro I'll call you back in ten minutes", {
      enabled: true,
      recentTurns: recent,
      classifyWithHaru: haru,
    });
    expect(phone.allow).toBe(false);
    expect(phone.reason).toBe("phone_call");
    expect(phone.source).toBe("fast_hold");
    expect(phone.label).toContain("phone call");

    const room = await evaluateVoiceInputForAutoSend("Hey honey what's for dinner tonight", {
      enabled: true,
      recentTurns: recent,
      classifyWithHaru: haru,
    });
    expect(room.allow).toBe(false);
    expect(room.reason).toBe("side_conversation");
    expect(room.source).toBe("fast_hold");
    expect(haru).not.toHaveBeenCalled();
  });

  it("fast-allows on-topic follow-ups that overlap with the last 3-4 commands", async () => {
    const recent = [
      "check the sonora noise suppression crate",
      "wire sonora into dictation and rustpotter",
      "verify the audio denoiser attenuates background noise",
    ];
    const haru = vi.fn(async (): Promise<HaruClassification | null> => null);

    const followUp = await evaluateVoiceInputForAutoSend("does sonora noise suppression keep speech clear?", {
      enabled: true,
      recentTurns: recent,
      classifyWithHaru: haru,
    });
    expect(followUp.allow).toBe(true);
    expect(followUp.source).toBe("lexical_overlap");
    expect(haru).not.toHaveBeenCalled();
  });

  it("routes ambiguous off-topic speech to local Haru with the last 3-4 turns and holds when Haru flags side talk", async () => {
    const recent = [
      "check the Rustpotter threshold",
      "deploy Watchman to the Mac",
      "verify the mobile PWA live screen",
    ];
    const haru = vi.fn(async (_draft: string, turns: readonly string[]): Promise<HaruClassification | null> => {
      expect(turns).toEqual(recent);
      return { addressedToAi: false, reason: "side_conversation" };
    });

    const decision = await evaluateVoiceInputForAutoSend(
      "yeah I left the keys near the stairs next to the blue jacket",
      {
        enabled: true,
        recentTurns: recent,
        classifyWithHaru: haru,
      },
    );
    expect(haru).toHaveBeenCalledTimes(1);
    expect(decision.allow).toBe(false);
    expect(decision.source).toBe("haru");
    expect(decision.reason).toBe("side_conversation");
  });

  it("allows legitimate new AI questions when Haru classifies addressedToAi=true", async () => {
    const recent = ["fix the audio denoiser", "run vitest on voice"];
    const haru = vi.fn(async (): Promise<HaruClassification | null> => ({
      addressedToAi: true,
      reason: "new_ai_request",
    }));

    const decision = await evaluateVoiceInputForAutoSend("what is the capital of Norway?", {
      enabled: true,
      recentTurns: recent,
      classifyWithHaru: haru,
    });
    expect(haru).toHaveBeenCalledTimes(1);
    expect(decision.allow).toBe(true);
    expect(decision.reason).toBe("new_ai_request");
  });

  it("allows explicit AI questions when Haru is offline, but holds unrelated phone/room chatter safely", async () => {
    const haru = vi.fn(async (): Promise<HaruClassification | null> => null);
    const question = await evaluateVoiceInputForAutoSend("tell me something interesting about space", {
      enabled: true,
      recentTurns: ["check build logs"],
      classifyWithHaru: haru,
    });
    expect(question.allow).toBe(true);
    expect(question.source).toBe("haru_fallback");

    // Unrelated mobile/room side talk with 0 topic overlap and no AI request cue MUST be held even when Haru is offline!
    const sideTalk = await evaluateVoiceInputForAutoSend(
      "yeah I left the keys near the stairs next to the blue jacket",
      {
        enabled: true,
        recentTurns: ["open Apple TV and search for new movies", "open the old session of inveda project"],
        classifyWithHaru: haru,
      },
    );
    expect(sideTalk.allow).toBe(false);
    expect(sideTalk.source).toBe("haru_fallback");

    // Hinglish / mobile phone talk is fast-held at 0 ms without even waking Haru
    const hinglishPhone = await evaluateVoiceInputForAutoSend("haan bhai abhi aata hoon ek minute", {
      enabled: true,
      recentTurns: ["fix the orchestrator credits"],
      classifyWithHaru: haru,
    });
    expect(hinglishPhone.allow).toBe(false);
    expect(hinglishPhone.source).toBe("fast_hold");
  });

  it("seeds recent turns from existing chat history so Haru has immediate topic grounding", () => {
    seedUserVoiceContext(["open inveda session", "check the trading chart", "deploy mac build"], "chat");
    expect(getRecentUserVoiceContext("chat")).toEqual([
      "open inveda session",
      "check the trading chart",
      "deploy mac build",
    ]);
  });
});
