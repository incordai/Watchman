// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setVoiceModeOpen } from "./notificationSpeech";
import { saveLiveWorkNarration } from "./voicePreferences";
import {
  buildWorkNarrationPrompt,
  createWorkNarrator,
  fallbackNarrationLine,
  liveNarrationTurnBlock,
  NARRATION_MILESTONE_MS,
  NARRATION_MIN_GAP_MS,
  NARRATION_QUIET_MS,
} from "./workNarration";

describe("live mid-task work narration (Option A + Option B)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    setVoiceModeOpen(false);
  });

  afterEach(() => {
    setVoiceModeOpen(false);
    localStorage.clear();
    vi.useRealTimers();
  });

  it("adds the Option A turn instruction only when voice mode and liveWorkNarration are on", () => {
    expect(liveNarrationTurnBlock("s1")).toBe("");
    setVoiceModeOpen(true, "s1");
    expect(liveNarrationTurnBlock("s1")).toContain("<voice_live_narration>");
    expect(liveNarrationTurnBlock("s2")).toBe("");
    expect(liveNarrationTurnBlock("s1", { rawCommand: true })).toBe("");
    expect(liveNarrationTurnBlock("s1", { whiteboardActive: true })).toBe("");

    saveLiveWorkNarration(false);
    expect(liveNarrationTurnBlock("s1")).toBe("");
  });

  it("summarizes buffered tool and reasoning events when no prose streamed recently", async () => {
    let clock = 1000;
    const said: string[] = [];
    const summarize = vi.fn(async () => "Updating VrmAvatar so touch reactions connect to facial expressions.");
    const narrator = createWorkNarrator({
      now: () => clock,
      say: (line) => said.push(line),
      summarize,
      isAllowed: () => true,
      isBusySpeaking: () => false,
    });

    narrator.beginTurn("s1", { harness: "claude", cwd: "/repo" });
    narrator.observeEvent("s1", {
      type: "tool.started",
      callId: "c1",
      title: "Edit file",
      kind: "edit",
      paths: ["src/features/voice/ui/avatar/VrmAvatar.tsx"],
    });
    narrator.observeEvent("s1", { type: "reasoning.delta", text: "Connecting touch zones to expressions." });

    // Nothing fires synchronously.
    expect(said).toEqual([]);

    clock += NARRATION_QUIET_MS + 100;
    await vi.advanceTimersByTimeAsync(NARRATION_QUIET_MS + 100);
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(summarize.mock.calls[0]![0]).toContain("VrmAvatar.tsx");
    expect(summarize.mock.calls[0]![0]).toContain("Connecting touch zones");
    expect(said).toEqual(["Updating VrmAvatar so touch reactions connect to facial expressions."]);
  });

  it("suppresses Option B when message.delta prose streamed, and enforces cooldown", async () => {
    let clock = 5000;
    const said: string[] = [];
    const summarize = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("Running the voice tests now.")
      .mockResolvedValueOnce("Updating the avatar wiring now.");
    const narrator = createWorkNarrator({
      now: () => clock,
      say: (line) => said.push(line),
      summarize,
      isAllowed: () => true,
      isBusySpeaking: () => false,
    });

    narrator.beginTurn("s1");
    narrator.observeEvent("s1", { type: "tool.started", callId: "c1", title: "Read", kind: "read" });
    // Option A prose arrives before the timer fires: Option B yields cleanly.
    narrator.observeEvent("s1", { type: "message.delta", text: "I'm reading the touch model now." });
    clock += NARRATION_QUIET_MS + 100;
    await vi.advanceTimersByTimeAsync(NARRATION_QUIET_MS + 100);
    expect(said).toEqual([]);
    expect(summarize).not.toHaveBeenCalled();

    // Later, a test tool finishes with no prose: milestone timer fires faster.
    narrator.observeEvent("s1", {
      type: "tool.started",
      callId: "c2",
      title: "npx vitest run",
      kind: "shell",
      paths: ["src/features/voice/model/touchReactions.test.ts"],
    });
    narrator.observeEvent("s1", { type: "tool.updated", callId: "c2", status: "completed" });
    clock += NARRATION_MILESTONE_MS + 50;
    await vi.advanceTimersByTimeAsync(NARRATION_MILESTONE_MS + 50);
    expect(said).toEqual(["Running the voice tests now."]);

    // A second tool right away respects NARRATION_MIN_GAP_MS.
    narrator.observeEvent("s1", { type: "tool.started", callId: "c3", title: "Edit", kind: "edit" });
    clock += 4000;
    await vi.advanceTimersByTimeAsync(4000);
    expect(said).toHaveLength(1);

    clock += NARRATION_MIN_GAP_MS;
    await vi.advanceTimersByTimeAsync(NARRATION_MIN_GAP_MS);
    expect(said).toHaveLength(2);
  });

  it("falls back to clean deterministic phase/outcome lines when summarizer is unavailable", () => {
    expect(
      fallbackNarrationLine({
        tools: [{ callId: "1", phase: "testing", title: "vitest", target: "touchReactions.test.ts", status: "completed" }],
        reasoning: "",
        milestone: "tests_passed",
        phase: "testing",
      }),
    ).toBe("The tests for touchReactions.test.ts passed, and I'm continuing with the next step.");

    expect(
      fallbackNarrationLine({
        tools: [{ callId: "2", phase: "editing", title: "Edit", target: "VoiceButton.tsx" }],
        reasoning: "",
        milestone: null,
        phase: "editing",
      }),
    ).toBe("I'm updating VoiceButton.tsx right now to wire in this change.");

    const tscLine = fallbackNarrationLine({
      tools: [{ callId: "3", phase: "running", title: "Shell", target: "", detail: "npx tsc --noEmit" }],
      reasoning: "",
      milestone: null,
      phase: "running",
    });
    expect(tscLine).toContain("TypeScript type checking");
    expect(tscLine).toContain("mismatched types");

    const workerLine = fallbackNarrationLine({
      tools: [
        {
          callId: "4",
          phase: "testing",
          title: "Shell",
          target: "",
          detail: "cargo test --bin inmem",
          worker: "Auth Worker",
        },
      ],
      reasoning: "",
      milestone: null,
      phase: "testing",
    });
    expect(workerLine).toContain("Auth Worker is running Cargo test");
    expect(workerLine).toContain("without breaking existing behavior");

    const prompt = buildWorkNarrationPrompt({
      tools: [
        {
          callId: "5",
          phase: "editing",
          title: "Edit",
          target: "authGuard.ts",
          detail: "Add CSRF token verification — prevents cross-site request forgery",
          worker: "Security Worker",
        },
      ],
      reasoning: "Checking how events reach SpeechQueue.",
      milestone: null,
      phase: "editing",
    });
    expect(prompt).toContain("friendly senior engineer guiding an attentive student");
    expect(prompt).toContain("[Security Worker]");
    expect(prompt).toContain("authGuard.ts");
    expect(prompt).toContain("Add CSRF token verification");
  });

  it("narrates Orchestrator worker tool and prose events on the lead voice line", async () => {
    let clock = 2000;
    const said: string[] = [];
    const summarize = vi.fn(
      async () =>
        "Security Worker is adding verifyCsrfToken in authGuard.ts to block forged cross-site requests before they reach the handler.",
    );
    const narrator = createWorkNarrator({
      now: () => clock,
      say: (line) => said.push(line),
      summarize,
      isAllowed: (sid) => sid === "lead-1",
      isBusySpeaking: () => false,
    });

    // Even when beginTurn was never called on the lead (lead is waiting on workers),
    // worker events still narrate on the lead's voice line.
    narrator.observeWorkerEvent(
      "lead-1",
      "Security Worker",
      {
        type: "tool.started",
        callId: "w-c1",
        title: "Edit",
        kind: "edit",
        paths: ["src/security/authGuard.ts"],
        preview: { command: "verifyCsrfToken" },
      },
      { harness: "claude", cwd: "/repo" },
    );
    narrator.observeWorkerEvent("lead-1", "Security Worker", {
      type: "message.delta",
      text: "Adding strict CSRF token validation to prevent security breaches.",
    });

    clock += NARRATION_QUIET_MS + 100;
    await vi.advanceTimersByTimeAsync(NARRATION_QUIET_MS + 100);
    expect(summarize).toHaveBeenCalledTimes(1);
    const promptSent = summarize.mock.calls[0]![0];
    expect(promptSent).toContain("[Security Worker]");
    expect(promptSent).toContain("authGuard.ts");
    expect(promptSent).toContain("CSRF token validation");
    expect(said).toEqual([
      "Security Worker is adding verifyCsrfToken in authGuard.ts to block forged cross-site requests before they reach the handler.",
    ]);
  });

  it("instructs student-friendly WHAT and WHY narration in liveNarrationTurnBlock", () => {
    setVoiceModeOpen(true, "s1");
    const block = liveNarrationTurnBlock("s1");
    expect(block).toContain("friendly senior engineer guiding an attentive student");
    expect(block).toContain("WHAT it does");
    expect(block).toContain("WHY it matters");
    expect(block).toContain("Never say vague filler");
  });
});
