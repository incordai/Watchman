// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Whose word sends the character away and brings it back (the owner, 2026-11-04):
 * findings 10 to 13. The real chat box's voice button and panel with the
 * microphone, the voice and the stage faked, as voiceGoodbye.test.ts has them;
 * the stage only records what the character is told. A few wait out the real walk.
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
  stopped: 0,
  said: [] as string[],
  clips: [] as string[],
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
    setCommandsOnly() {}
  },
  spokenSend: (text: string) => ({ text, send: false }),
}));
vi.mock("../model/speech", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/speech")>()),
  speak: async (words: string) => {
    mic.said.push(words);
  },
}));
vi.mock("./VoiceStage", async () => {
  const { useEffect } = await import("react");
  return {
    VoiceStage: ({ said, bar }: { said?: { id: number; clip?: string | null } | null; bar?: ReactNode }) => {
      useEffect(() => {
        if (said?.clip) mic.clips.push(said.clip);
      }, [said?.id]);
      return bar;
    },
  };
});
vi.mock("../../../integrations/harness/core/registry", () => ({ runHarnessTextPrompt: async () => "" }));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => undefined), emit: () => Promise.resolve() }));

const { VoiceButton } = await import("./VoiceButton");
const { resetVoiceStatusForTests } = await import("./useVoiceStatus");
const { setVoiceModeOpen } = await import("../model/notificationSpeech");
const { WALK_BACK_CLIP, WALK_OFF_CLIP, WALK_OFF_MS, createSaidLine } = await import("../model/gestures");
const { beginTurnSpeech, sayWorkDone, WORK_DONE_LINE, WORK_DONE_MIN_MS } = await import("../model/turnSpeech");
const { announceWorkMoment } = await import("../model/agentActivity");

let container: HTMLDivElement;
let root: Root;

const wait = (ms: number) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
const render = (busy: boolean) =>
  act(async () => root.render(createElement(VoiceButton, { onText: vi.fn(), onSend: () => undefined, sessionId: "s1", busy })));
const say = async (text: string) => {
  await act(async () => mic.events!.onText(text));
  await wait(0);
};
const wakeButton = () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Bring the character back"]');
const isAway = () => wakeButton() !== null;

/** A long turn ends: its reply, then the closing line said through. */
async function finishLongTurn() {
  beginTurnSpeech("s1");
  sayWorkDone("s1", true, "All of it is in place.", Date.now() + WORK_DONE_MIN_MS + 1000);
  await wait(5);
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetVoiceStatusForTests();
  localStorage.clear();
  setVoiceModeOpen(false);
  mic.stopped = 0;
  mic.said.length = 0;
  mic.clips.length = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await render(false);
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

describe("the character after real work", () => {
  it("walks off once the closing line is said, and a new turn brings it back", async () => {
    await finishLongTurn();
    expect(mic.said).toContain(WORK_DONE_LINE);
    expect(isAway()).toBe(true);
    await render(true);
    expect(isAway()).toBe(false);
  });

  // Finding 13: a turn that didn't come through the composer: the line ends while
  // it runs, and nothing would bring the character back until it was over.
  it("stays while a turn is running", async () => {
    await render(true);
    await finishLongTurn();
    expect(isAway()).toBe(false);
  });
});

describe("the owner's own word", () => {
  // Finding 11, sequence A.
  it("after \"sleep\", a new turn doesn't bring it back", async () => {
    await say("sleep");
    expect(isAway()).toBe(true);
    await finishLongTurn();
    await render(true);
    expect(isAway()).toBe(true);
  });

  // Finding 11, sequence B.
  it("after \"bye\", no closing line says to use a command the closed mic can't hear, and no turn brings it back", async () => {
    await say("bye");
    await finishLongTurn();
    expect(mic.said).not.toContain(WORK_DONE_LINE);
    await render(true);
    expect(isAway()).toBe(true);
  });

  it("the figure's wake button brings it back as \"wake\" does, for the next closing line to send away", async () => {
    await say("hide");
    await act(async () => wakeButton()!.click());
    expect(isAway()).toBe(false);
    await finishLongTurn();
    expect(isAway()).toBe(true);
    await render(true);
    expect(isAway()).toBe(false);
  });

  // Finding 12: the wake button set the figure back and left the goodbye to close
  // the mic a moment later.
  it("the figure's wake button calls off a goodbye under way: the mic stays open", async () => {
    await say("bye");
    expect(isAway()).toBe(true);
    await act(async () => wakeButton()!.click());
    expect(isAway()).toBe(false);
    await wait(WALK_OFF_MS + 100);
    expect(mic.stopped).toBe(0);
    await finishLongTurn();
    expect(mic.said).toContain(WORK_DONE_LINE);
  });

  it("\"wake\" lets the next closing line send it away again", async () => {
    await say("sleep");
    await say("wake");
    await finishLongTurn();
    expect(isAway()).toBe(true);
    await render(true);
    expect(isAway()).toBe(false);
  });
});

describe("what the character is told", () => {
  // Finding 10: React batched the two into one `said`, and only the bow played.
  it("gets both the joy and the bow, in order, from one tick", async () => {
    await act(async () => {
      announceWorkMoment("long_work_done");
      announceWorkMoment("signing_off");
    });
    await wait(0);
    expect(mic.clips).toEqual(["cheer_jump", "bow"]);
  });

  it("is told to walk back in when woken mid-walk", async () => {
    await say("sleep");
    expect(mic.clips).toEqual([WALK_OFF_CLIP]);
    await say("wake");
    expect(mic.clips).toEqual([WALK_OFF_CLIP, WALK_BACK_CLIP]);
  });

  it("isn't told to when it had gone: a new stage walks in by itself", async () => {
    await say("sleep");
    await wait(WALK_OFF_MS + 100);
    await say("wake");
    expect(mic.clips).toEqual([WALK_OFF_CLIP]);
  });
});

describe("createSaidLine", () => {
  it("shows one at a time, in order, each with its own id", () => {
    const shown: { id: number; clip?: string | null }[] = [];
    const line = createSaidLine((said) => shown.push(said));
    line.push("", "cheer_jump");
    line.push("", "bow");
    expect(shown.map((said) => said.clip)).toEqual(["cheer_jump"]);
    line.shown(shown[0]!.id);
    expect(shown.map((said) => said.clip)).toEqual(["cheer_jump", "bow"]);
    expect(shown[1]!.id).not.toBe(shown[0]!.id);
    line.shown(shown[1]!.id);
    line.push("", "wave");
    expect(shown.map((said) => said.clip)).toEqual(["cheer_jump", "bow", "wave"]);
  });

  it("isn't moved on by a commit of something older", () => {
    const shown: { id: number }[] = [];
    const line = createSaidLine((said) => shown.push(said));
    line.push("", "a");
    line.push("", "b");
    line.shown(undefined);
    line.shown(999);
    expect(shown).toHaveLength(1);
  });
});
