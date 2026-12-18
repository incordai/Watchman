// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Saying goodbye (the owner, 2026-11-04): the character walks off, then the
 * microphone closes. The real chat box's voice button and panel with only the
 * microphone and the voice faked, as voiceStopMode.test.ts has them. These wait
 * out the real walk, so each runs a little over `WALK_OFF_MS`.
 */

vi.mock("../model/voiceEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../model/voiceEngine")>();
  return {
    ...real,
    fetchVoiceStatus: async () => real.parseVoiceStatus({ available: true, loaded: true, served_by: "local" }),
  };
});
vi.mock("../../../platform/tauri/serving", () => ({
  unlessServing: (start: () => (() => void) | void) => start() ?? (() => undefined),
}));
const mic = vi.hoisted(() => ({
  events: null as null | { onText: (text: string) => void },
  commandsOnly: [] as boolean[],
  stopped: 0,
  said: [] as string[],
}));
vi.mock("../model/dictation", () => ({
  Dictation: class {
    constructor(events: { onText: (text: string) => void }) {
      mic.events = events;
    }
    start() {}
    stop() {
      mic.stopped += 1;
    }
    abort() {}
    setCommandsOnly(on: boolean) {
      mic.commandsOnly.push(on);
    }
  },
  spokenSend: (text: string) => ({ text, send: false }),
}));
vi.mock("../model/speech", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/speech")>()),
  speak: async (words: string) => {
    mic.said.push(words);
  },
}));
vi.mock("../../../integrations/harness/core/registry", () => ({ runHarnessTextPrompt: async () => "" }));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => undefined), emit: () => Promise.resolve() }));

const { VoiceButton } = await import("./VoiceButton");
const { resetVoiceStatusForTests } = await import("./useVoiceStatus");
const { setVoiceModeOpen } = await import("../model/notificationSpeech");
const { WALK_OFF_MS } = await import("../model/gestures");

let container: HTMLDivElement;
let root: Root;
const box = vi.fn();

const wait = (ms: number) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
const say = async (text: string) => {
  await act(async () => mic.events!.onText(text));
  await wait(0);
};
const micState = () => document.body.querySelector("[data-mic-state]")?.getAttribute("data-mic-state");

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetVoiceStatusForTests();
  localStorage.clear();
  setVoiceModeOpen(false);
  box.mockClear();
  mic.commandsOnly.length = 0;
  mic.stopped = 0;
  mic.said.length = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(VoiceButton, { onText: box, onSend: () => undefined, sessionId: "s1" })));
  await wait(0);
  const waves = container.querySelector<HTMLButtonElement>('button[aria-label^="Hands-free voice"]')!;
  await act(async () => waves.click());
  await wait(0);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setVoiceModeOpen(false);
  vi.unstubAllGlobals();
});

describe("the hands-free popup", () => {
  it("lists what can be said and what each does", async () => {
    const options = container.querySelector<HTMLButtonElement>('button[aria-label="Hands-free options"]')!;
    await act(async () => options.click());
    const guide = document.body.querySelector("[data-voice-command-guide]")!;
    expect(guide).not.toBeNull();
    for (const words of ["“stop”", "“start”", "“wake”", "“by the way”", "“approve”", "“bye”", "“end voice mode”"]) {
      expect(guide.textContent).toContain(words);
    }
    expect(guide.textContent).toContain("Tap the mic to come back");
  });
});

describe("saying goodbye", () => {
  it("says so, and closes the microphone only once the walk is over", { timeout: 15_000 }, async () => {
    expect(micState()).toBe("normal");
    await say("Goodbye.");
    await wait(50);
    expect(mic.said).toContain("Bye, take care.");
    // Walking off: still open, and it isn't written as the owner's words.
    expect(mic.stopped).toBe(0);
    expect(box).not.toHaveBeenCalled();
    expect(micState()).toBe("normal");

    await wait(WALK_OFF_MS + 100);
    expect(mic.stopped).toBe(1);
    expect(micState()).toBe("off");
  });

  it("throws away what is heard during the walk", { timeout: 15_000 }, async () => {
    await say("bye");
    await say("one more thing");
    expect(box).not.toHaveBeenCalled();
  });

  it("stays when \"wake up\" comes during the walk, and listens as before", { timeout: 15_000 }, async () => {
    await say("bye");
    await say("wake up");
    await wait(WALK_OFF_MS + 100);
    expect(mic.stopped).toBe(0);
    expect(micState()).toBe("normal");
    await say("one more thing");
    expect(box).toHaveBeenCalledWith("one more thing");
  });

  it("takes goodbye inside a sentence as words for the agent", async () => {
    await say("say goodbye to the old api");
    expect(box).toHaveBeenCalledWith("say goodbye to the old api");
    expect(mic.commandsOnly).not.toContain(true);
  });
});
