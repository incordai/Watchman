// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const said: string[] = [];
let endAck: () => void = () => undefined;
const speak = vi.fn(async (text: string, _options?: { source?: string }) => {
  said.push(`speak:${text}`);
});
const playPrepared = vi.fn(
  () =>
    new Promise<void>((resolve) => {
      said.push("play:prepared");
      endAck = resolve;
    }),
);
vi.mock("./speech", () => ({
  speak: (text: string, options?: { source?: string }) => speak(text, options),
  playPrepared: () => playPrepared(),
  prepareSpeech: vi.fn(),
  speechInterrupts: () => 0,
}));
vi.mock("./voicePreferences", () => ({
  loadVoicePreferences: () => ({ readAloud: false, voiceSource: "engine", engineVoice: "", speechVoice: "", language: "" }),
  subscribeVoicePreferences: () => () => undefined,
}));
const ready = { audio: null as AudioBuffer | null };
vi.mock("./acknowledgements", () => ({
  firstName: () => "Ravi",
  nextAcknowledgement: (kind: string, name: string) => `${kind} line for ${name}`,
  pickPreparedAcknowledgement: (kind: string, name: string) => ({
    line: `${kind} line for ${name}`,
    audio: ready.audio,
  }),
  preparedAcknowledgement: () => ready.audio,
  warmAcknowledgements: vi.fn(),
}));
vi.mock("../../profile/model/userProfile", () => ({
  profileSnapshot: () => ({ status: "saved" }),
  loadProfile: () => Promise.resolve({ status: "saved" }),
}));
vi.mock("./spokenReply", () => ({
  spokenReply: async (reply: string) => `summary of ${reply}`,
  spokenApproval: () => "",
  spokenCard: () => "",
}));
vi.mock("../../../integrations/harness/core/registry", () => ({ runHarnessTextPrompt: vi.fn() }));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));

const { acknowledgeSend, readReplyAloud, setVoiceModeOpen } = await import("./readAloud");

beforeEach(() => {
  said.length = 0;
  speak.mockClear();
  playPrepared.mockClear();
  ready.audio = null;
  setVoiceModeOpen(false);
});

describe("acknowledging a hands-free message", () => {
  it("says nothing unless hands-free is open", () => {
    acknowledgeSend("answer");
    expect(said).toEqual([]);
  });

  it("plays the line made ahead, by name, and stays in engine voice (never robotic system voice) when warming", () => {
    setVoiceModeOpen(true);
    acknowledgeSend("answer");
    expect(said).toEqual(["speak:answer line for Ravi"]);
    // Engine voice stays active with systemFallback disabled so robotic OS voice never interrupts Kokoro.
    expect(speak.mock.calls[0]![1]).toMatchObject({ source: "engine", systemFallback: false });
    ready.audio = {} as AudioBuffer;
    acknowledgeSend("agent");
    expect(said.at(-1)).toBe("play:prepared");
  });

  it("lets the line finish before a quick reply is read out", async () => {
    setVoiceModeOpen(true);
    ready.audio = {} as AudioBuffer;
    acknowledgeSend("answer");
    const reading = readReplyAloud({ reply: "the answer", harness: "claude", cwd: "~" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The reply is ready, but the line is still playing.
    expect(said).toEqual(["play:prepared"]);
    endAck();
    await reading;
    expect(said).toEqual(["play:prepared", "speak:summary of the answer"]);
  });
});
