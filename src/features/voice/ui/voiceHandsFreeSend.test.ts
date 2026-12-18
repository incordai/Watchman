// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * HANDS-FREE SENDS ONLY WHEN THE OWNER IS DONE, AND NEVER THE VOICE'S OWN WORDS (the owner,
 * 2026-11-11): "send after a pause" is a switch, off by default; nothing is sent while the
 * owner talks, while a phrase is still being written, or while the voice speaks; what the
 * owner says over the voice is written and goes once the voice is done; the voice heard back
 * is dropped. The real chat box's voice button, with the microphone and the voice faked:
 * what is said arrives as the dictation's events, the voice's speaking is switched by hand.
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
type Events = {
  onText: (text: string) => void;
  onState: (state: "idle" | "listening" | "transcribing") => void;
  onSpeaking?: (now: boolean) => void;
};
const mic = vi.hoisted(() => ({ events: null as null | Events }));
vi.mock("../model/dictation", () => ({
  Dictation: class {
    constructor(events: Events) {
      mic.events = events;
    }
    start() {}
    stop() {}
    abort() {}
    setCommandsOnly() {}
  },
  spokenSend: (text: string) => (["send", "go", "go ahead"].includes(text) ? { text: "", send: true } : { text, send: false }),
}));
const voice = vi.hoisted(() => ({
  listeners: [] as ((speaking: boolean) => void)[],
  said: "",
  now: "",
}));
vi.mock("../model/speech", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/speech")>()),
  speak: async () => undefined,
  subscribeSpeaking: (listener: (speaking: boolean) => void) => {
    voice.listeners.push(listener);
    return () => {
      voice.listeners = voice.listeners.filter((l) => l !== listener);
    };
  },
  saidRecently: () => voice.said,
  wordsBeingSaid: () => voice.now,
  outputDelayMs: () => 0,
}));
vi.mock("../../../integrations/harness/core/registry", () => ({ runHarnessTextPrompt: async () => "" }));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => undefined), emit: () => Promise.resolve() }));

const { VoiceButton } = await import("./VoiceButton");
const { resetVoiceStatusForTests } = await import("./useVoiceStatus");
const { setVoiceModeOpen } = await import("../model/notificationSpeech");
const { saveAutoSend, saveAutoSendMs } = await import("../model/voicePreferences");

let container: HTMLDivElement;
let root: Root;
const box = vi.fn();
const send = vi.fn();

const wait = (ms: number) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
const say = async (text: string) => {
  await act(async () => mic.events!.onText(text));
  await wait(0);
};
/** The voice starts or stops a line. */
const voiceSpeaks = async (now: boolean) => {
  await act(async () => {
    for (const listener of voice.listeners) listener(now);
  });
  await wait(0);
};
const written = () => box.mock.calls.map((call) => call[0]);

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetVoiceStatusForTests();
  localStorage.clear();
  setVoiceModeOpen(false);
  box.mockClear();
  send.mockClear();
  voice.said = "";
  voice.now = "";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(VoiceButton, { onText: box, onSend: send, sessionId: "s1" })));
  await wait(0);
  const waves = container.querySelector<HTMLButtonElement>('button[aria-label^="Hands-free voice"]')!;
  await act(async () => waves.click());
  await wait(0);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setVoiceModeOpen(false);
  resetVoiceStatusForTests();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("send after a pause", () => {
  it("is off by default: a pause never sends, a spoken send does", async () => {
    await say("fix the parser");
    await wait(2300);
    expect(send).not.toHaveBeenCalled();
    await say("send");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends after the chosen pause when switched on", async () => {
    saveAutoSend(true);
    saveAutoSendMs("1000");
    await say("fix the parser");
    await wait(600);
    expect(send).not.toHaveBeenCalled();
    await wait(600);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("never sends while a phrase is still being written: the pause starts once it is", async () => {
    saveAutoSend(true);
    saveAutoSendMs("1000");
    await act(async () => mic.events!.onState("transcribing"));
    await say("fix the parser");
    await wait(1300);
    expect(send).not.toHaveBeenCalled();
    await say("and run the tests");
    await act(async () => mic.events!.onState("listening"));
    await wait(1200);
    expect(written()).toEqual(["fix the parser", "and run the tests"]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

/** The send light on each voice button, mic first: "ready", "wait", "queued"; none when off. */
const lights = () => [...container.querySelectorAll("[data-send-light]")].map((mark) => mark.getAttribute("data-send-light"));
const lightLabel = () => container.querySelector("[data-send-light-label]")?.textContent ?? "";
const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!;

// The owner, 2026-11-17: the mic and the hands-free control show whether a spoken "send"/"go"
// sends right now. Fails if the light does not follow the voice's speaking and the held send
// (`voiceTalking`, `sendWhenDone`), or shows when the microphone is off.
describe("the send light on the voice buttons", () => {
  // SPEC CHANGED 2026-11-18 (the owner: the mic is speech-to-text alone and never shows hands-free's colour): in
  // hands-free only the waves carry the light; the mic is unlit.
  it("is green, red while the voice speaks, queued after a send word, and green again once it went", async () => {
    expect(lights()).toEqual(["ready"]);
    expect(lightLabel()).toBe("");
    await voiceSpeaks(true);
    expect(lights()).toEqual(["wait"]);
    expect(lightLabel()).toBe("AI is speaking — wait to send");
    expect(button("End voice mode").title).toContain("AI is speaking — wait to send");
    await say("send");
    expect(lights()).toEqual(["queued"]);
    expect(lightLabel()).toBe("Will send when the AI stops");
    expect(send).not.toHaveBeenCalled();
    await voiceSpeaks(false);
    await wait(1200);
    expect(send).toHaveBeenCalledTimes(1);
    expect(lights()).toEqual(["ready"]);
    expect(lightLabel()).toBe("");
  });

  // The owner, 2026-11-17: "why did you create a box around the mic; I asked for the colour of the
  // icon". Fails if the light is anything but the icons' own colour: a ring, box or overlay around
  // a button, the waves stopping while red, or a movement that ignores reduced motion.
  it("colours the icons themselves, red with the waves still moving while the voice speaks, and no box", async () => {
    const icon = (b: HTMLButtonElement) => b.querySelector("svg")!.getAttribute("class") ?? "";
    const mic = () => button("Dictate");
    const waves = () => button("End voice mode");
    const noBox = () => {
      for (const b of [mic(), waves()]) {
        expect(b.querySelector('[class*="ring-"], [class*="inset-0"], [class*="outline"]')).toBeNull();
        expect(b.className).not.toMatch(/ring-|outline-|border-(red|emerald)/);
      }
    };
    // The mic is unlit in hands-free (SPEC CHANGED 2026-11-18): only the waves are coloured.
    const unlit = (b: HTMLButtonElement) => expect(icon(b)).not.toMatch(/text-(emerald|red)-600/);
    unlit(mic());
    expect(icon(waves())).toContain("text-emerald-600");
    expect(mic().children).toHaveLength(1);
    expect(waves().children).toHaveLength(1);
    noBox();

    await voiceSpeaks(true);
    unlit(mic());
    expect(icon(waves())).toContain("text-red-600");
    expect(icon(waves())).toContain("dark:text-red-500");
    expect(icon(waves())).toContain("voice-waves-moving");
    expect(mic().children).toHaveLength(1);
    expect(waves().children).toHaveLength(1);
    noBox();

    await say("send");
    unlit(mic());
    expect(mic().querySelector("[data-send-queued]")).toBeNull();
    expect(waves().querySelector("[data-send-queued]")).not.toBeNull();
    noBox();

    await voiceSpeaks(false);
    await wait(1200);
    unlit(mic());
    expect(icon(waves())).toContain("text-emerald-600");
    expect(waves().querySelector("[data-send-queued]")).toBeNull();
  });

  // The owner, 2026-11-17, for the mic too: record while the AI speaks, send only once it stops.
  // Fails if plain dictation sends a send word over the voice, or its light does not say so.
  it("holds the mic's send word while the voice speaks, red and then queued, and sends once it is done", async () => {
    await act(async () => button("End voice mode").click());
    await wait(0);
    await act(async () => button("Dictate").click());
    await act(async () => mic.events!.onState("listening"));
    await wait(0);
    expect(lights()).toEqual(["ready"]);
    await voiceSpeaks(true);
    expect(lights()).toEqual(["wait"]);
    expect(lightLabel()).toBe("AI is speaking — wait to send");
    // SPEC UPDATED 2026-12-15 (the owner: "the text input box do not let me speak when tts is in use,
    // both this can work in same time"): non-echo dictation types into the input while TTS speaks,
    // while a spoken "send" still holds until TTS finishes.
    await say("fix the parser");
    expect(written()).toEqual(["fix the parser"]);
    await say("send");
    expect(send).not.toHaveBeenCalled();
    expect(lights()).toEqual(["queued"]);
    expect(lightLabel()).toBe("Will send when the AI stops");
    await voiceSpeaks(false);
    await wait(1200);
    expect(send).toHaveBeenCalledTimes(1);
    expect(lightLabel()).toBe("");
    // Not speaking: green, and a send word sends at once.
    expect(lights()).toEqual(["ready"]);
    await say("send");
    expect(send).toHaveBeenCalledTimes(2);
  });

  // The mic has no echo control of its own to count on: the voice's own words heard back are
  // dropped there as in hands-free (`isVoiceEcho`), never written and never a send. Fails if the
  // read-aloud "go ahead" heard through the mic is queued, or the owner's own "go" is lost.
  it("drops the voice's own words heard back at the mic, and holds the owner's own send word", async () => {
    await act(async () => button("End voice mode").click());
    await wait(0);
    await act(async () => button("Dictate").click());
    await act(async () => mic.events!.onState("listening"));
    await wait(0);
    voice.now = "Should I go ahead with the fix?";
    voice.said = voice.now;
    await voiceSpeaks(true);
    await say("go ahead");
    expect(written()).toEqual([]);
    expect(lights()).toEqual(["wait"]);
    expect(lightLabel()).toBe("AI is speaking — wait to send");
    voice.now = "Here is the summary of the change.";
    voice.said = `${voice.said} ${voice.now}`;
    await say("go");
    expect(lights()).toEqual(["queued"]);
    expect(send).not.toHaveBeenCalled();
    await voiceSpeaks(false);
    await wait(1200);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("goes off with voice mode, and the mic alone is green while it dictates", async () => {
    await voiceSpeaks(true);
    await act(async () => button("End voice mode").click());
    await wait(0);
    expect(lights()).toEqual([]);
    await act(async () => button("Dictate").click());
    await act(async () => mic.events!.onState("listening"));
    await wait(0);
    // Only the mic: the hands-free control is off, and plain dictation never holds a send.
    expect(lights()).toEqual(["ready"]);
    await act(async () => mic.events!.onState("idle"));
    await wait(0);
    expect(lights()).toEqual([]);
  });
});

describe("the owner talking while the voice speaks", () => {
  // SPEC UPDATED 2026-12-15: non-echo multi-word follow-ups spoken while Uma is speaking
  // pre-warm Haru in the background and queue cleanly to send once the voice finishes,
  // while actual voice echo and short bleed fragments are still dropped.
  it("queues a non-echo follow-up spoken over the voice and sends it once the voice finishes", async () => {
    saveAutoSend(true);
    saveAutoSendMs("1000");
    await voiceSpeaks(true);
    voice.now = "Here is what I changed in the build.";
    voice.said = voice.now;
    await say("also check the docs");
    expect(written()).toEqual(["also check the docs"]);
    expect(send).not.toHaveBeenCalled();
    await voiceSpeaks(false);
    // After the speech tail, the queued Haru-prewarmed follow-up sends automatically.
    await wait(1200);
    expect(send).toHaveBeenCalledTimes(1);
  }, 15_000);

  it("holds a spoken send until the voice is done, with the pause off", async () => {
    await voiceSpeaks(true);
    await say("check the docs");
    await say("send");
    expect(send).not.toHaveBeenCalled();
    await voiceSpeaks(false);
    await wait(1200);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("drops the voice heard back and short fragments, while queuing a genuine multi-word follow-up", async () => {
    await voiceSpeaks(true);
    voice.said = "I fixed the parser and ran all the tests, they pass.";
    voice.now = voice.said;
    await say("fixed the parser and ran all the tests");
    await say("ran");
    expect(written()).toEqual([]);
    await say("great now update the changelog");
    expect(written()).toEqual(["great now update the changelog"]);
  });

  it("barges in immediately when the owner speaks a computer-use command over the voice", async () => {
    await voiceSpeaks(true);
    voice.said = "Here is your morning brief.";
    voice.now = voice.said;
    await say("open YouTube and search inception");
    expect(written()).toEqual(["open YouTube and search inception"]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("allows text-input-box dictation simultaneously while TTS is speaking, while still dropping voice echo", async () => {
    await act(async () => button("End voice mode").click());
    await wait(0);
    await act(async () => button("Dictate").click());
    await wait(0);
    await voiceSpeaks(true);
    voice.said = "Opening your morning summary now.";
    voice.now = voice.said;
    expect(mic.events!.deaf?.()).toBe(false);
    await say("opening your morning summary now");
    expect(written()).toEqual([]);
    await say("also open YouTube for me");
    expect(written()).toEqual(["also open YouTube for me"]);
  });

  it("drops the voice heard back just after it is done, but not later", async () => {
    voice.said = "The build is green on the Mac.";
    await voiceSpeaks(true);
    await voiceSpeaks(false);
    await wait(1100);
    await say("the build is green on the Mac");
    expect(written()).toEqual([]);
    await wait(3100);
    await say("the build is green on the Mac");
    expect(written()).toEqual(["the build is green on the Mac"]);
  });

  it("asks by voice ('Should I send that, or clear it?') when Haru holds a phone call and obeys 'clear' or 'send'", async () => {
    saveAutoSend(true);
    saveAutoSendMs("1000");
    await say("Hello? Yeah bro I'll call you back in ten minutes");
    await wait(1250);
    expect(send).not.toHaveBeenCalled();
    expect(container.querySelector("[data-haru-voice-held]")?.textContent).toContain("Say “send” or “clear”");

    // Saying "clear" wipes the held notice without sending
    await say("clear");
    expect(send).not.toHaveBeenCalled();
    expect(container.querySelector("[data-haru-voice-held]")).toBeNull();

    // Saying "yes" / "send" after a held phrase sends it immediately
    await say("Hey honey what's for dinner tonight");
    await wait(1250);
    expect(send).not.toHaveBeenCalled();
    expect(container.querySelector("[data-haru-voice-held]")).not.toBeNull();
    await say("yes");
    expect(send).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-haru-voice-held]")).toBeNull();
  }, 15_000);
});
