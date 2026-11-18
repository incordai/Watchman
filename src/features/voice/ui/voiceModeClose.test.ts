// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Replies spoken with voice mode closed and "Read replies aloud" off (the
 * owner, localtest87, 2026-10-31). Voice mode's flag (notificationSpeech.ts
 * `setVoiceModeOpen`) is what lets a reply be said with the switch off, so
 * every way voice mode ends must clear it, and nothing may set it once the
 * chat box that opened it is gone. Each case then finishes a reply through
 * the real readAloud.ts `readReplyAloud` and checks nothing was said.
 */

const engine = { up: true, gate: null as Promise<void> | null };
vi.mock("../model/voiceEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../model/voiceEngine")>();
  return {
    ...real,
    fetchVoiceStatus: async () => {
      if (engine.gate) await engine.gate;
      if (!engine.up) throw new TypeError("Failed to fetch");
      return real.parseVoiceStatus({ available: true, loaded: true, served_by: "local" });
    },
  };
});
vi.mock("../../../platform/tauri/serving", () => ({
  unlessServing: (start: () => (() => void) | void) => start() ?? (() => undefined),
}));
vi.mock("../model/dictation", () => ({
  Dictation: class {
    start() {}
    stop() {}
    abort() {}
    setCommandsOnly() {}
  },
  spokenSend: (text: string) => ({ text, send: false }),
}));
const spoken = vi.fn(async (_text: string, _options?: unknown) => undefined);
vi.mock("../model/speech", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/speech")>()),
  speak: (text: string, options?: unknown) => spoken(text, options),
}));
vi.mock("../../../integrations/harness/core/registry", () => ({
  runHarnessTextPrompt: async () => "All done.",
}));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));
/** The floating bar's commands reach voice mode as a Tauri event (minibar/hooks/useVoiceOnBar.ts). */
const barHandlers = new Map<string, (event: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    barHandlers.set(name, handler);
    return Promise.resolve(() => barHandlers.delete(name));
  },
  emit: () => Promise.resolve(),
}));

const { VoiceButton } = await import("./VoiceButton");
const { resetVoiceStatusForTests } = await import("./useVoiceStatus");
const { readReplyAloud, speaksSessionReply } = await import("../model/readAloud");
const { isVoiceModeOpen, setVoiceModeOpen } = await import("../model/notificationSpeech");
const { saveReadAloud } = await import("../model/voicePreferences");
const { MINIBAR_VOICE_COMMAND_EVENT } = await import("../../minibar/model/minibar");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetVoiceStatusForTests();
  localStorage.clear();
  engine.up = true;
  engine.gate = null;
  spoken.mockClear();
  setVoiceModeOpen(false);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setVoiceModeOpen(false);
  resetVoiceStatusForTests();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));

/** A chat box for session `id`, or two of them. */
async function show(...ids: string[]) {
  await act(async () =>
    root.render(
      createElement(
        Fragment,
        null,
        ...ids.map((id) => createElement("div", { key: id, "data-box": id }, createElement(VoiceButton, { onText: () => undefined, sessionId: id }))),
      ),
    ),
  );
  await settle();
}

/** The box's hands-free (waves) button: the second pressable one, after the microphone. */
const waves = (id: string) => container.querySelectorAll<HTMLButtonElement>(`[data-box="${id}"] button[aria-pressed]`)[1]!;

async function open(id: string) {
  await act(async () => waves(id).click());
  await settle();
  expect(isVoiceModeOpen()).toBe(true);
}

/** A reply finishes in session `id`, off screen and on screen, as useSubmitSession.ts finishes one. */
async function finishReply(id: string) {
  for (const visible of [false, true]) {
    if (speaksSessionReply(id, visible)) {
      await readReplyAloud({ reply: "I fixed the bug and the tests pass.", harness: "claude", cwd: "/p", sessionId: id });
    }
  }
}

async function expectSilentAfterClose(id: string) {
  expect(isVoiceModeOpen()).toBe(false);
  expect(speaksSessionReply(id, false)).toBe(false);
  await finishReply(id);
  expect(spoken).not.toHaveBeenCalled();
}

describe("after voice mode ends, with read-aloud off, a finished reply is not spoken", () => {
  it("ended by the chat box's own waves button", async () => {
    await show("s1");
    await open("s1");
    await act(async () => waves("s1").click());
    await expectSilentAfterClose("s1");
  });

  it("ended by the voice panel's close button", async () => {
    await show("s1");
    await open("s1");
    const close = document.querySelector<HTMLButtonElement>('[role="region"][aria-label="Voice mode"] button[aria-label="End voice mode"]')!;
    expect(close).not.toBeNull();
    await act(async () => close.click());
    await expectSilentAfterClose("s1");
  });

  it("ended from the floating bar's close button", async () => {
    await show("s1");
    await open("s1");
    const bar = barHandlers.get(MINIBAR_VOICE_COMMAND_EVENT);
    expect(bar).toBeDefined();
    await act(async () => bar!({ payload: "end" }));
    await expectSilentAfterClose("s1");
  });

  it("taken over by another chat box, which then ends it", async () => {
    await show("s1", "s2");
    await open("s1");
    await open("s2");
    // The first box's voice mode ended; the second's replies are voice mode's now.
    expect(waves("s1").getAttribute("aria-label")).not.toBe("End voice mode");
    expect(speaksSessionReply("s1", false)).toBe(false);
    await act(async () => waves("s2").click());
    await expectSilentAfterClose("s1");
    await expectSilentAfterClose("s2");
  });

  it("the chat box that opened it goes away (its page or session is closed)", async () => {
    await show("s1");
    await open("s1");
    await act(async () => root.render(createElement("div")));
    await expectSilentAfterClose("s1");
  });

  it("the chat box went away while voice was still getting ready: it never opens", async () => {
    // The engine is away at first, so the press asks it again (VoiceButton.tsx `whenReady`)…
    engine.up = false;
    await show("s1");
    let answer!: () => void;
    engine.gate = new Promise((resolve) => (answer = resolve));
    engine.up = true;
    await act(async () => waves("s1").click());
    // …and the box is gone before it answers.
    await act(async () => root.render(createElement("div")));
    answer();
    await settle();
    await expectSilentAfterClose("s1");
  });
});

describe("with read-aloud off and voice mode never opened", () => {
  it("says nothing, on screen or off, in a session or in Chat", async () => {
    await show("s1");
    await finishReply("s1");
    await readReplyAloud({ from: "chat", reply: "Here is the answer.", harness: "claude", cwd: "/p" });
    expect(spoken).not.toHaveBeenCalled();
  });

  it("says nothing when read-aloud is turned off while the reply is summarized", async () => {
    saveReadAloud(true);
    const said = readReplyAloud({ reply: "I fixed the bug and the tests pass.", harness: "claude", cwd: "/p", sessionId: "s1" });
    saveReadAloud(false);
    await said;
    expect(spoken).not.toHaveBeenCalled();
  });
});

describe("control: voice mode open", () => {
  it("still speaks voice mode's own session, on screen or not", async () => {
    await show("s1");
    await open("s1");
    expect(speaksSessionReply("s1", false)).toBe(true);
    expect(speaksSessionReply("other", false)).toBe(false);
    await readReplyAloud({ reply: "I fixed the bug and the tests pass.", harness: "claude", cwd: "/p", sessionId: "s1" });
    expect(spoken).toHaveBeenCalledTimes(1);
  });

  it("and read-aloud on speaks the session on screen", async () => {
    saveReadAloud(true);
    await finishReply("s1");
    expect(spoken).toHaveBeenCalledTimes(1);
  });
});
