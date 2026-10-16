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
    expect(mic().getAttribute("aria-label")).toBe("Dictate (say “send” or “go” to send)");
  });

  it("still says why when the engine is really away", async () => {
    await act(async () => root.render(createElement(VoiceButton, { onText: () => undefined })));
    await act(async () => mic().click());
    expect(started).not.toHaveBeenCalled();
    expect(reported).toHaveBeenCalledWith(
      "voice:unavailable",
      "Voice isn't available",
      "Couldn't reach the Incord engine for voice: Failed to fetch",
    );
  });
});
