// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * PARITY ROW 6 (2026-11-17): a reply read aloud is summarised by an installed agent that writes text, through
 * the real `pickTextHarness` (row 5): on an agy-only machine, by Antigravity; with no such agent installed, the
 * reply's own opening is said and no agent is asked. Speech and the text runner are stand-ins.
 */

const speak = vi.fn(async (_text: string, _options?: unknown) => undefined);
vi.mock("./speech", () => ({ speak: (text: string, options?: unknown) => speak(text, options), isSpeaking: () => false, speechInterrupts: () => 0 }));
const summarize = vi.fn(async (_input: { harness: string; prompt: string }) => "I fixed the bug. Shall I deploy it?");
vi.mock("../../../integrations/harness/core/registry", () => ({
  runHarnessTextPrompt: (input: { harness: string; prompt: string }) => summarize(input),
  generateHarnessCommitMessage: vi.fn(),
  generateHarnessPrContent: vi.fn(),
  warmupHarnessText: vi.fn(),
}));
vi.mock("./voicePreferences", () => ({
  loadVoicePreferences: () => ({ readAloud: true, speechVoice: "", language: "", voiceSource: "engine", engineVoice: "af_heart" }),
}));

const { readReplyAloud, setVoiceModeOpen } = await import("./readAloud");
const { markHarnessAvailabilityProbed, setHarnessAvailability } = await import("../../../integrations/harness/core/availabilityState");

const NONE = { claude: false, codex: false, incode: false, cursor: false, grok: false, opencode: false, pi: false, omp: false, fx: false, hermes: false, antigravity: false, local: false };
const LONG_REPLY = Array.from({ length: 40 }, (_, i) => `Step ${i} of the change went through cleanly.`).join(" ");

afterEach(() => {
  setVoiceModeOpen(false);
  speak.mockClear();
  summarize.mockClear();
});

describe("a reply read aloud on an agy-only machine", () => {
  // Fails if the summary is not asked of Antigravity when it is the only agent installed.
  it("is summarised by Antigravity", async () => {
    markHarnessAvailabilityProbed();
    setHarnessAvailability({ ...NONE, antigravity: true });
    setVoiceModeOpen(true);
    await readReplyAloud({ reply: LONG_REPLY, harness: "antigravity", cwd: "/w/p" });
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(summarize.mock.calls[0]![0].harness).toBe("antigravity");
    expect(speak.mock.calls[0]![0]).toBe("I fixed the bug. Shall I deploy it?");
  });

  // Fails if an agent that is not installed is asked: the reply's own opening is said instead.
  it("says the reply's opening when no agent that writes text is installed", async () => {
    markHarnessAvailabilityProbed();
    setHarnessAvailability(NONE);
    setVoiceModeOpen(true);
    await readReplyAloud({ reply: LONG_REPLY, harness: "antigravity", cwd: "/w/p" });
    expect(summarize).not.toHaveBeenCalled();
    expect(speak.mock.calls[0]![0]).toMatch(/^Step 0 of the change/);
  });
});
