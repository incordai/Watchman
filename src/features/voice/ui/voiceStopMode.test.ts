// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The real chat box's voice button and panel, with only the microphone faked:
 * what is said arrives as the dictation's `onText`, and what comes out is what
 * reaches the chat box, the send path and /btw, and what the panel shows.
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
  spokenSend: (text: string) => (text === "send" ? { text: "", send: true } : { text, send: false }),
}));
vi.mock("../model/speech", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/speech")>()),
  speak: async () => undefined,
}));
vi.mock("../../../integrations/harness/core/registry", () => ({ runHarnessTextPrompt: async () => "" }));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => undefined), emit: () => Promise.resolve() }));

const { VoiceButton } = await import("./VoiceButton");
const { resetVoiceStatusForTests } = await import("./useVoiceStatus");
const { setVoiceModeOpen } = await import("../model/notificationSpeech");
const { isChatMode } = await import("../model/turnSpeech");

let container: HTMLDivElement;
let root: Root;
const box = vi.fn();
const send = vi.fn();
const aside = vi.fn((_text: string) => true);

const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
const say = async (text: string) => {
  await act(async () => mic.events!.onText(text));
  await settle();
};
const micButton = () => document.body.querySelector<HTMLButtonElement>("[data-mic-state]")!;
const where = () => document.body.querySelector("[data-voice-where]")?.getAttribute("data-voice-where") ?? null;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetVoiceStatusForTests();
  localStorage.clear();
  setVoiceModeOpen(false);
  box.mockClear();
  send.mockClear();
  aside.mockClear();
  mic.commandsOnly.length = 0;
  mic.stopped = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(createElement(VoiceButton, { onText: box, onSend: send, onAside: aside, sessionId: "s1" })),
  );
  await settle();
  const waves = container.querySelector<HTMLButtonElement>('button[aria-label^="Hands-free voice"]')!;
  await act(async () => waves.click());
  await settle();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setVoiceModeOpen(false);
  resetVoiceStatusForTests();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("normal: heard, written and sent", () => {
  it("writes what is said, with no red circle", async () => {
    await say("fix the parser");
    expect(box).toHaveBeenCalledWith("fix the parser");
    expect(micButton().getAttribute("data-mic-state")).toBe("normal");
    expect(document.body.querySelector("[data-mic-stopped]")).toBeNull();
  });

  it("takes a command only as the whole utterance", async () => {
    await say("stop the server");
    await say("don't stop");
    expect(box.mock.calls.map((call) => call[0])).toEqual(["stop the server", "don't stop"]);
    expect(micButton().getAttribute("data-mic-state")).toBe("normal");
  });
});

describe("stopped (the owner: listening but not writing)", () => {
  it("shows the red circle on the mic and on the chat box's button, and says so", async () => {
    await say("Stop.");
    expect(micButton().getAttribute("data-mic-state")).toBe("stopped");
    expect(micButton().querySelector("[data-mic-stopped]")).not.toBeNull();
    expect(container.querySelector("[data-mic-stopped]")).not.toBeNull();
    expect(where()).toBe("stopped");
  });

  it("keeps the microphone open, listening for commands only", async () => {
    await say("Stop.");
    expect(mic.stopped).toBe(0);
    expect(mic.commandsOnly.at(-1)).toBe(true);
  });

  it("leaves the chat box, the send path and /btw untouched by what is said", async () => {
    await say("Stop.");
    await say("delete everything");
    await say("send");
    expect(box).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(aside).not.toHaveBeenCalled();
  });

  it("\"start\" then \"hello\" writes hello, and the circle is gone", async () => {
    await say("Stop.");
    await say("this stays private");
    await say("Start.");
    expect(document.body.querySelector("[data-mic-stopped]")).toBeNull();
    expect(mic.commandsOnly.at(-1)).toBe(false);
    await say("hello");
    expect(box.mock.calls.map((call) => call[0])).toEqual(["hello"]);
    expect(micButton().getAttribute("data-mic-state")).toBe("normal");
  });

  it("the button is the real off: the mic closes and the circle goes", async () => {
    await say("Stop.");
    await act(async () => micButton().click());
    await settle();
    expect(micButton().getAttribute("data-mic-state")).toBe("off");
    expect(mic.stopped).toBe(1);
    expect(document.body.querySelector("[data-mic-stopped]")).toBeNull();
  });
});

describe("chat mode", () => {
  it("sends what is said to /btw, never the chat box or the agent, and shows it", async () => {
    await say("Chat mode.");
    expect(where()).toBe("chat");
    expect(isChatMode()).toBe(true);
    await say("what is the weather");
    await say("send");
    expect(aside).toHaveBeenCalledWith("what is the weather");
    expect(box).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("goes back to the chat box on \"back to work\"", async () => {
    await say("Chat mode.");
    await say("Back to work.");
    expect(where()).toBeNull();
    expect(isChatMode()).toBe(false);
    await say("fix the parser");
    expect(box).toHaveBeenCalledWith("fix the parser");
  });

  it("takes \"chat mode\" inside a sentence as ordinary speech", async () => {
    await say("the chat mode button is broken");
    expect(isChatMode()).toBe(false);
    expect(box).toHaveBeenCalledWith("the chat mode button is broken");
  });
});

describe("the character", () => {
  it("leaves on \"sleep\" with a way back, and returns on \"wake\"", async () => {
    await say("Sleep.");
    expect(document.body.querySelector('button[aria-label="Bring the character back"]')).not.toBeNull();
    expect(box).not.toHaveBeenCalled();
    await say("Wake up.");
    expect(document.body.querySelector('button[aria-label="Bring the character back"]')).toBeNull();
  });
});
