// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The mirror of hands-free's voice to the board: each sentence while it speaks, the stop a moment after, and nothing
// at all unless voice mode is open for a chat in Whiteboard mode with a board shown.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startBoardVoice, type BoardVoiceDeps } from "./voiceOnBoard";

const BOARD = "http://127.0.0.1:47830/#t=SECRETtoken1234567&wm=1";

function fakeDeps(overrides: Partial<BoardVoiceDeps> = {}) {
  let speakingListener: (speaking: boolean) => void = () => {};
  let words = "";
  const posted: Record<string, unknown>[] = [];
  const deps: BoardVoiceDeps = {
    subscribeSpeaking: (listener) => {
      speakingListener = listener;
      return () => {
        speakingListener = () => {};
      };
    },
    wordsBeingSaid: () => words,
    voiceOpen: () => true,
    whiteboardOn: () => true,
    boardLink: () => BOARD,
    character: async () => ({ name: "Rin", picture: "data:image/webp;base64,AAAA", files: { character: "/app/voice/rin.vrm", clips: ["/app/voice/clips/bow.vrma"] } }),
    fetch: vi.fn(async (_url: string, init: RequestInit) => {
      posted.push(JSON.parse(String(init.body)));
      return new Response("{}", { status: 200 });
    }),
    ...overrides,
  };
  return {
    deps,
    posted,
    speak: (on: boolean) => speakingListener(on),
    say: (text: string) => {
      words = text;
    },
  };
}

describe("hands-free's voice on the board", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends each sentence as it is said, and the stop once the voice has been quiet a moment", async () => {
    const fake = fakeDeps();
    const stop = startBoardVoice(fake.deps);
    fake.say("The roots are two and three.");
    fake.speak(true);
    await vi.advanceTimersByTimeAsync(10);
    fake.say("Check them on the board.");
    await vi.advanceTimersByTimeAsync(400);
    fake.speak(false);
    await vi.advanceTimersByTimeAsync(100);
    // Between two sentences: quiet for less than the wait, so no stop is sent.
    fake.speak(true);
    await vi.advanceTimersByTimeAsync(10);
    fake.speak(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.posted.map((body) => [body.speaking, body.text])).toEqual([
      [true, "The roots are two and three."],
      [true, "Check them on the board."],
      [false, ""],
    ]);
    expect(fake.posted[0]!.picture).toBe("data:image/webp;base64,AAAA");
    // The same 3-D character as voice mode: its files are named with the first sentence only.
    expect(fake.posted.map((body) => body.character)).toEqual(["/app/voice/rin.vrm", undefined, undefined]);
    expect(fake.posted[0]!.clips).toEqual(["/app/voice/clips/bow.vrma"]);
    stop();
  });

  it("sends nothing outside Whiteboard mode, with voice mode closed, or with no board shown", async () => {
    for (const overrides of [{ whiteboardOn: () => false }, { voiceOpen: () => false }, { boardLink: () => null }]) {
      const fake = fakeDeps(overrides);
      const stop = startBoardVoice(fake.deps);
      fake.say("Hello.");
      fake.speak(true);
      await vi.advanceTimersByTimeAsync(800);
      fake.speak(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(fake.posted).toEqual([]);
      stop();
    }
  });

  it("stops listening when stopped", async () => {
    const fake = fakeDeps();
    const stop = startBoardVoice(fake.deps);
    stop();
    fake.say("Hello.");
    fake.speak(true);
    await vi.advanceTimersByTimeAsync(800);
    expect(fake.posted).toEqual([]);
  });

  it("keeps the character present on a visible board, silences chat speech, and speaks written board items", async () => {
    let contextChange = () => {};
    let open = false;
    let visible = false;
    let wbOn = false;
    const speechOnlyCalls: boolean[] = [];
    const boardSpoken: string[] = [];
    const posted: Record<string, unknown>[] = [];
    const fake = fakeDeps({
      voiceOpen: () => open,
      whiteboardOn: () => wbOn,
      boardVisible: () => visible,
      readAloud: () => true,
      subscribeContext: (listener) => {
        contextChange = listener;
        return () => {
          contextChange = () => {};
        };
      },
      setSpeechOnly: (on) => speechOnlyCalls.push(on),
      speakBoardText: (text) => boardSpoken.push(text),
      fetch: vi.fn(async (url: string, init: RequestInit) => {
        if ((init.method ?? "GET").toUpperCase() === "POST") {
          posted.push(JSON.parse(String(init.body)));
          return new Response("{}", { status: 200 });
        }
        if (!url.includes("since=")) {
          return new Response(JSON.stringify({ seq: 0, items: [] }), { status: 200 });
        }
        if (url.includes("since=0")) {
          return new Response(JSON.stringify({ seq: 1, items: [{ seq: 1, text: "Pythagorean theorem" }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ seq: 1, items: [] }), { status: 200 });
      }),
    });

    const stop = startBoardVoice(fake.deps);
    open = true;
    visible = true;
    wbOn = true;
    contextChange();
    await vi.advanceTimersByTimeAsync(400);

    expect(speechOnlyCalls.at(-1)).toBe(true);
    expect(posted.some((body) => body.speaking === false && body.present === true)).toBe(true);
    expect(boardSpoken).toEqual(["Pythagorean theorem"]);

    open = false;
    visible = false;
    wbOn = false;
    contextChange();
    await vi.advanceTimersByTimeAsync(50);
    expect(speechOnlyCalls.at(-1)).toBe(false);
    // The board's speech is no longer asked for once the board is left: no read of /speech after that.
    const speechReads = () =>
      vi.mocked(fake.deps.fetch).mock.calls.filter(([url, init]) => String(url).includes("/speech") && (init?.method ?? "GET") === "GET").length;
    const readsWhenLeft = speechReads();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(speechReads()).toBe(readsWhenLeft);
    stop();
  });
});
