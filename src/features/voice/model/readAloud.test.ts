import { afterEach, describe, expect, it, vi } from "vitest";

const speak = vi.fn(async (_text: string, _options?: unknown) => undefined);
vi.mock("./speech", () => ({ speak: (text: string, options?: unknown) => speak(text, options) }));
const summarize = vi.fn(async (_input: { prompt: string }) => "I fixed the bug. Shall I deploy it?");
vi.mock("../../../integrations/harness/core/registry", () => ({
  runHarnessTextPrompt: (input: { prompt: string }) => summarize(input),
}));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));
const prefs = { readAloud: false, speechVoice: "", language: "", voiceSource: "engine", engineVoice: "" };
vi.mock("./voicePreferences", () => ({ loadVoicePreferences: () => prefs }));

import { readReplyAloud, setVoiceModeOpen, subscribePreparing } from "./readAloud";

const LONG_REPLY = Array.from({ length: 40 }, (_, i) => `Step ${i} of the change went through cleanly.`).join(" ");

afterEach(() => {
  setVoiceModeOpen(false);
  speak.mockClear();
  summarize.mockClear();
});

describe("readReplyAloud", () => {
  it("stays quiet when reading aloud is off and the voice mode is closed", async () => {
    await readReplyAloud({ reply: "Done.", harness: "claude", cwd: "/tmp" });
    expect(speak).not.toHaveBeenCalled();
  });

  it("speaks a long reply's summary, not the reply, while the voice mode is open", async () => {
    setVoiceModeOpen(true);
    const seen: boolean[] = [];
    const off = subscribePreparing((now) => seen.push(now));
    await readReplyAloud({ reply: LONG_REPLY, harness: "claude", cwd: "/tmp" });
    off();
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith("I fixed the bug. Shall I deploy it?", expect.anything());
    // The voice mode is told while the summary is being made, and when it is done.
    expect(seen).toEqual([true, false]);
  });

  it("is told the summary is done even when making it fails", async () => {
    setVoiceModeOpen(true);
    summarize.mockRejectedValueOnce(new Error("no model"));
    const seen: boolean[] = [];
    const off = subscribePreparing((now) => seen.push(now));
    await readReplyAloud({ reply: LONG_REPLY, harness: "claude", cwd: "/tmp" });
    off();
    expect(seen).toEqual([true, false]);
    // The reply's own opening is spoken instead.
    expect(speak.mock.calls[0]![0]).toMatch(/^Step 0 of the change/);
  });
});
