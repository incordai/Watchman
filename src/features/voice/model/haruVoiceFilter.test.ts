// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assessSemanticEndOfTurn,
  clearUserVoiceContext,
  evaluateVoiceInputForAutoSend,
  getRecentUserVoiceContext,
  isInvalidAmbientUtterance,
  recordUserVoiceContext,
  seedUserVoiceContext,
  updateUserGazePresence,
  type HaruClassification,
} from "./haruVoiceFilter";

describe("haruVoiceFilter", () => {
  beforeEach(() => {
    clearUserVoiceContext();
    updateUserGazePresence(null);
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

  it("fails open on legitimate topic switches (e.g. finance -> personal life) when Haru is offline, while still holding phone/room chatter", async () => {
    const haru = vi.fn(async (): Promise<HaruClassification | null> => null);
    const question = await evaluateVoiceInputForAutoSend("tell me something interesting about space", {
      enabled: true,
      recentTurns: ["check build logs"],
      classifyWithHaru: haru,
    });
    expect(question.allow).toBe(true);

    // Contractions ("what's update", "whats update") and fresh empty-chat questions MUST pass when Haru is offline!
    const whatsUpdate = await evaluateVoiceInputForAutoSend("what's update", {
      enabled: true,
      recentTurns: [],
      classifyWithHaru: haru,
    });
    expect(whatsUpdate.allow).toBe(true);
    const freshChat = await evaluateVoiceInputForAutoSend("any new updates today", {
      enabled: true,
      recentTurns: [],
      classifyWithHaru: haru,
    });
    expect(freshChat.allow).toBe(true);

    // SPEC 2026-12-17: Switching topics (e.g. last 3 turns were Finance -> user starts talking about
    // personal life) MUST NEVER be blocked as "unrelated to recent chat"!
    const topicPivot = await evaluateVoiceInputForAutoSend(
      "I have been feeling really stressed about my personal life and sleep lately",
      {
        enabled: true,
        recentTurns: [
          "check my stock portfolio performance",
          "compare index fund expense ratios",
          "review my quarterly tax estimate",
        ],
        classifyWithHaru: haru,
      },
    );
    expect(topicPivot.allow).toBe(true);
    expect(topicPivot.source).toBe("haru_fallback");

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

  it("Doppio Upgrade #4: blocks ambient STT noise ('The.', 'I.', 'I am.', hallucinations) while preserving short commands", async () => {
    expect(isInvalidAmbientUtterance("The.")).toBe(true);
    expect(isInvalidAmbientUtterance("I.")).toBe(true);
    expect(isInvalidAmbientUtterance("I am.")).toBe(true);
    expect(isInvalidAmbientUtterance("Thank you for watching.")).toBe(true);
    expect(isInvalidAmbientUtterance("the the")).toBe(true);
    expect(isInvalidAmbientUtterance("Yes.")).toBe(false);
    expect(isInvalidAmbientUtterance("Stop.")).toBe(false);
    expect(isInvalidAmbientUtterance("Pass.")).toBe(false);
    expect(isInvalidAmbientUtterance("X.")).toBe(false);

    const haru = vi.fn(async (): Promise<HaruClassification | null> => ({
      addressedToAi: true,
      reason: "on_topic",
    }));
    const noise = await evaluateVoiceInputForAutoSend("The.", {
      enabled: true,
      classifyWithHaru: haru,
    });
    expect(noise.allow).toBe(false);
    expect(noise.reason).toBe("invalid_audio");
    expect(noise.source).toBe("invalid_audio_gate");
    expect(haru).not.toHaveBeenCalled();
  });

  it("Doppio Upgrade #4: detects unfinished semantic end-of-turn so dictation waits instead of cutting off mid-thought", () => {
    const midThought = assessSemanticEndOfTurn("Open Chrome and");
    expect(midThought.complete).toBe(false);
    expect(midThought.holdMs).toBeGreaterThanOrEqual(900);

    const openSearch = assessSemanticEndOfTurn("search for");
    expect(openSearch.complete).toBe(false);

    const complete = assessSemanticEndOfTurn("Open Chrome and go to x.com.");
    expect(complete.complete).toBe(true);
    expect(complete.holdMs).toBe(0);
  });

  it("Doppio Upgrade #4: gaze-away guard holds unaddressed speech when turned away, but still allows explicit 'Hey Uma'", async () => {
    const haru = vi.fn(async (): Promise<HaruClassification | null> => ({
      addressedToAi: true,
      reason: "on_topic",
    }));
    updateUserGazePresence({ facePresent: true, yawAbs: 0.58 });

    const sideSpeech = await evaluateVoiceInputForAutoSend("can you send me that number later", {
      enabled: true,
      classifyWithHaru: haru,
    });
    expect(sideSpeech.allow).toBe(false);
    expect(sideSpeech.reason).toBe("gaze_away");
    expect(sideSpeech.source).toBe("gaze_guard");
    expect(haru).not.toHaveBeenCalled();

    // Explicit direct address ("Hey Uma") ALWAYS works even when looking away from screen!
    const addressed = await evaluateVoiceInputForAutoSend("Hey Uma, open Apple TV", {
      enabled: true,
      classifyWithHaru: haru,
    });
    expect(addressed.allow).toBe(true);
    expect(addressed.reason).toBe("direct_address");
  });

  it("never blocks Watchman Operator, Computer Use, or Personal Tool commands (incl. STT variants like coddex/chat chpt/gpt)", async () => {
    const haru = vi.fn(async (): Promise<HaruClassification | null> => ({
      addressedToAi: false,
      reason: "side_conversation",
    }));
    const recent = ["tell me a story about dolphins"];
    const toolPhrases = [
      "change model to codex",
      "change moder to codex",
      "switch model to coddex",
      "change to chat chpt",
      "switch to chatgpt",
      "use gpt",
      "change model to gork",
      "switch to grok",
      "use hermes",
      "switch to incode",
      "use cursor",
      "switch to opencode",
      "open whiteboard",
      "open settings",
      "check my calendar",
      "what's the weather today",
      "check my unread emails",
      "check coding status",
    ];
    for (const phrase of toolPhrases) {
      const res = await evaluateVoiceInputForAutoSend(phrase, {
        enabled: true,
        recentTurns: recent,
        classifyWithHaru: haru,
      });
      expect(res.allow, phrase).toBe(true);
      expect(res.source, phrase).toBe("fast_allow");
    }
    expect(haru).not.toHaveBeenCalled();
  });
});
