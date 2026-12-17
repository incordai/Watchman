// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginDuplexTurn,
  consumeInterruptedCorrection,
  getCurrentDuplexTurnId,
  interruptDuplexTurn,
  isDuplexTurnLive,
  isIncuActivelyDriving,
  markIncuDriving,
  markSyntheticInputWindow,
  onDuplexInterrupt,
  recordEscapePress,
  recordHumanPointerMove,
  recordTurnSpokenSnippet,
  recordTurnTool,
  resetDuplexTurnFenceForTests,
} from "./duplexTurnFence";
import { PhraseSegmenter } from "./voiceSegmenter";
import { IncuTaskQueue } from "../../chat/model/incuTaskQueue";
import { callIncuTool, setIncuTestDriver } from "../../chat/model/incuClient";

function makeVoicedTone(durationMs: number, sampleRate = 16_000, freqHz = 180, amp = 0.25): Float32Array {
  const n = Math.round((sampleRate * durationMs) / 1000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

describe("duplexTurnFence — full-duplex barge-in, turn fencing & physical takeover", () => {
  beforeEach(() => {
    resetDuplexTurnFenceForTests();
  });

  afterEach(() => {
    setIncuTestDriver(null);
    resetDuplexTurnFenceForTests();
  });

  it("allocates strictly monotonic turn IDs and fences stale turns on interrupt", () => {
    const t1 = beginDuplexTurn({ summary: "Draft blog post", source: "voice", targetWindow: "Google Chrome" });
    expect(isDuplexTurnLive(t1.turnId)).toBe(true);
    recordTurnSpokenSnippet("Here is the full draft starting with the title...");
    recordTurnTool("type_text", "Google Chrome");

    const ev = interruptDuplexTurn("barge_in_command", "Wait, keep the title", 10_000);
    expect(ev.previousTurnId).toBe(t1.turnId);
    expect(ev.newTurnId).toBeGreaterThan(t1.turnId);
    expect(isDuplexTurnLive(t1.turnId)).toBe(false);
    expect(isDuplexTurnLive(getCurrentDuplexTurnId())).toBe(true);
    expect(ev.interrupted?.summary).toBe("Draft blog post");
    expect(ev.interrupted?.lastSpokenSnippet).toContain("full draft");
    expect(ev.interrupted?.activeTool).toBe("type_text");
  });

  it("carries interrupted context into a follow-up correction exactly once", () => {
    beginDuplexTurn({ summary: "Rewrite email to Alex", source: "voice", targetWindow: "Gmail" });
    recordTurnSpokenSnippet("Sure, rewriting the entire email including the subject line...");
    interruptDuplexTurn("barge_in_command", "Wait, keep the title", 20_000);

    const merged = consumeInterruptedCorrection("Wait, keep the title. Change only the second paragraph.", 22_000);
    expect(merged.applied).toBe(true);
    expect(merged.prompt).toContain("Rewrite email to Alex");
    expect(merged.prompt).toContain('window="Gmail"');
    expect(merged.prompt).toContain("User correction (check current state before continuing):");
    expect(merged.prompt).toContain("Change only the second paragraph.");

    // Second unrelated utterance must NOT re-consume the old interrupted context.
    const next = consumeInterruptedCorrection("What is the weather?", 23_000);
    expect(next.applied).toBe(false);
    expect(next.prompt).toBe("What is the weather?");
  });

  it("triggers local Double-Escape killswitch within 750ms and ignores spaced presses", () => {
    const events: string[] = [];
    const unsub = onDuplexInterrupt((ev) => events.push(ev.reason));

    expect(recordEscapePress(1_000)).toBe(false);
    expect(recordEscapePress(2_000)).toBe(false); // 1000ms apart -> no trigger
    expect(events).toEqual([]);

    expect(recordEscapePress(2_350)).toBe(true); // 350ms after 2_000 -> instant killswitch!
    expect(events).toEqual(["physical_takeover_esc"]);
    unsub();
  });

  it("triggers physical mouse takeover >=48px only when Incu is driving outside synthetic input window", () => {
    const events: string[] = [];
    const unsub = onDuplexInterrupt((ev) => events.push(ev.reason));

    // Not driving -> moving mouse does nothing
    expect(recordHumanPointerMove(100, 100, 1_000)).toBe(false);
    expect(recordHumanPointerMove(300, 300, 1_050)).toBe(false);
    expect(events).toEqual([]);

    // Driving, inside synthetic input window -> suppressed!
    markIncuDriving(true, "Safari");
    markSyntheticInputWindow(180, 2_000);
    expect(recordHumanPointerMove(100, 100, 2_050)).toBe(false);
    expect(recordHumanPointerMove(260, 260, 2_100)).toBe(false);
    expect(events).toEqual([]);
    expect(isIncuActivelyDriving()).toBe(true);

    // Driving, AFTER synthetic window -> human grabs mouse >= 48px -> instant takeover!
    expect(recordHumanPointerMove(260, 260, 2_250)).toBe(false); // anchor
    expect(recordHumanPointerMove(270, 265, 2_280)).toBe(false); // <48px jitter ignored
    expect(recordHumanPointerMove(320, 270, 2_310)).toBe(true); // >=48px -> takeover!
    expect(events).toEqual(["physical_takeover_mouse"]);
    expect(isIncuActivelyDriving()).toBe(false);
    unsub();
  });

  it("fires PhraseSegmenter 90ms onset callback on voiced speech and stays silent on pure silence", () => {
    const onsets: number[] = [];
    const seg = new PhraseSegmenter({
      onsetFrames: 3,
      onOnset: (ms) => onsets.push(ms),
    });

    // 300ms silence -> no onset
    seg.push(new Float32Array(16_000 * 0.3));
    expect(onsets).toEqual([]);

    // 180ms voiced speech -> fires once at 90ms (3 x 30ms frames)
    seg.push(makeVoicedTone(180));
    expect(onsets).toEqual([90]);
  });

  it("halts queued Incu batch steps immediately when interrupted mid-batch", async () => {
    const queue = new IncuTaskQueue();
    const tasks = queue.enqueueClauses(["open chrome", "post on x.com"]);
    const ran: string[] = [];

    const res = await queue.runBatch({
      chatId: "chat-test",
      tasks,
      runner: async (task) => {
        ran.push(task.rawText);
        // Simulate human Double-Escape right after step 1 finishes
        interruptDuplexTurn("physical_takeover_esc", "test-abort");
        return { ok: true, handled: true, reply: "opened", toolsUsed: ["open_app"] };
      },
    });

    expect(ran).toEqual(["open chrome"]);
    expect(res.completed).toHaveLength(1);
    const snap = queue.snapshot();
    expect(snap.tasks[1]?.status).toBe("cancelled");
  });

  it("fences out queued callIncuTool actions when turn is interrupted before dispatch", async () => {
    const calls: string[] = [];
    let markFirstStarted = () => {};
    const firstStarted = new Promise<void>((r) => {
      markFirstStarted = r;
    });
    let releaseFirst = () => {};
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const stopper = vi.fn(async () => true);

    setIncuTestDriver(
      async (tool) => {
        calls.push(tool);
        if (tool === "open_app") {
          markFirstStarted();
          await firstGate;
        }
        return { ok: true, content: [{ type: "text", text: "ok" }] };
      },
      stopper,
    );

    beginDuplexTurn({ summary: "Open Chrome and click send", source: "voice" });
    const p1 = callIncuTool("open_app", { name: "Google Chrome" });
    const p2 = callIncuTool("click", { x: 400, y: 300 });

    // Wait until p1 is genuinely in flight, then human grabs mouse -> p2 MUST be fenced out!
    await firstStarted;
    interruptDuplexTurn("physical_takeover_mouse", "human grabbed mouse");
    releaseFirst();

    const [, r2] = await Promise.all([p1, p2]);
    expect(r2.ok).toBe(false);
    expect(r2.raw.error).toBe("turn_interrupted");
    expect(calls).toEqual(["open_app"]);
    expect(stopper).toHaveBeenCalledTimes(1);
  });
});
