// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const engine = { up: false };
vi.mock("../model/voiceEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../model/voiceEngine")>();
  return {
    ...real,
    fetchVoiceStatus: () =>
      engine.up
        ? Promise.resolve(real.parseVoiceStatus({ available: true, loaded: true, served_by: "local" }))
        : Promise.reject(new TypeError("Failed to fetch")),
  };
});
vi.mock("../../../platform/tauri/serving", () => ({
  unlessServing: (start: () => (() => void) | void) => start() ?? (() => undefined),
}));
const started = vi.fn();
vi.mock("../model/dictation", () => ({
  Dictation: class {
    start = started;
    stop() {}
    abort() {}
  },
  spokenSend: (text: string) => ({ text, send: false }),
}));
const reported = vi.fn();
vi.mock("../../notifications/model/errorNotices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../notifications/model/errorNotices")>()),
  reportError: (...args: unknown[]) => reported(...args),
}));

const { VoiceButton } = await import("./VoiceButton");
const { resetVoiceStatusForTests } = await import("./useVoiceStatus");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetVoiceStatusForTests();
  engine.up = false;
  started.mockClear();
  reported.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetVoiceStatusForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const mic = () => container.querySelector<HTMLButtonElement>("button")!;

describe("the chat box microphone", () => {
  it("dictates on a press once the engine is back, instead of repeating that it couldn't be reached", async () => {
    await act(async () => root.render(createElement(VoiceButton, { onText: () => undefined })));
    expect(mic().getAttribute("aria-label")).toContain("Couldn't reach the Incord engine for voice");

    // The engine came back before the box asked again on its own.
    engine.up = true;
    await act(async () => mic().click());

    expect(started).toHaveBeenCalledTimes(1);
    expect(reported).not.toHaveBeenCalledWith("voice:unavailable", expect.anything(), expect.anything());
    expect(mic().getAttribute("aria-label")).toBe("Dictate (action words, /btw & auto-send — silent, no TTS)");
  });

  it("leaves focus in the chat box when a voice button is pressed, so Space can't end hands-free", async () => {
    engine.up = true;
    await act(async () => root.render(createElement(VoiceButton, { onText: () => undefined })));
    const waves = () => container.querySelector<HTMLButtonElement>('button[aria-pressed][aria-label^="Hands-free"], button[aria-label="End voice mode"]')!;
    await act(async () => waves().click());
    const panel = document.querySelector('[role="region"][aria-label="Voice mode"]');
    expect(panel).not.toBeNull();
    // A browser moves focus to a pressed button unless the press is prevented,
    // and a focused button takes the next Space as a click (the waves' click ends hands-free).
    const pressed = (el: Element) => {
      const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      el.dispatchEvent(press);
      return press.defaultPrevented;
    };
    expect(pressed(mic())).toBe(true);
    expect(pressed(waves())).toBe(true);
    for (const button of panel!.querySelectorAll("button")) expect(pressed(button)).toBe(true);
  });

  it("still says why when the engine is really away", async () => {
    await act(async () => root.render(createElement(VoiceButton, { onText: () => undefined })));
    await act(async () => mic().click());
    expect(started).not.toHaveBeenCalled();
    expect(reported).toHaveBeenCalledWith(
      "voice:unavailable",
      "Voice isn't available",
      expect.objectContaining({ details: "Couldn't reach the Incord engine for voice: Failed to fetch" }),
    );
  });

  it("offers an Explain work live on/off switch inside the chatbox hands-free menu", async () => {
    localStorage.clear();
    engine.up = true;
    await act(async () => root.render(createElement(VoiceButton, { onText: () => undefined })));
    const menuBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Hands-free options"]')!;
    await act(async () => menuBtn.click());
    const toggle = () => document.body.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Explain work live"]')!;
    expect(toggle()).not.toBeNull();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle().click());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem("watchman.voice.liveNarration")).toBe("false");
    localStorage.clear();
  });
});
