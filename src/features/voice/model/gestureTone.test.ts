// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const synthesize = vi.hoisted(() => vi.fn(async () => new ArrayBuffer(8)));
// Spec change (2026-11-10): speech streams first; this engine has no streaming route (404), so
// these tests run the whole-sentence path, as before.
vi.mock("./engineSpeech", async (original) => {
  const real = await original<typeof import("./engineSpeech")>();
  return {
    ...real,
    synthesize,
    async *synthesizeStream(): AsyncGenerator<Float32Array> {
      throw new real.EngineSpeakError("no streaming route", 404);
    },
  };
});

import { resetSentenceGestures, sentenceGesture } from "./clipSounds";
import { GESTURE_CLIPS, MOMENT_CLIPS } from "./gestures";
import { TONE_CLIPS, callFor, graveTone, type Call } from "./gestureTone";
import { subscribeSpokenReply } from "./readAloud";
import { speak } from "./speech";
import { tellSpokenPart } from "./speechQueue";

/*
 * The character reads the sentence being said and fits its tone (the owner,
 * 2026-11-05: one idle pose through a whole chat and through the news, and a
 * market crash like anything else). Real headlines, the 24 real clips.
 */

const CLIP_DIR = join(process.cwd(), "src-tauri", "resources", "voice", "clips");
/** The clips Watchman ships, from the folder itself. */
const SHIPPED = readdirSync(CLIP_DIR)
  .filter((file) => file.endsWith(".vrma"))
  .map((file) => file.replace(/\.vrma$/, ""))
  .sort();

const describeCall = (call: Call | null) => (call === null ? null : call.kind === "tone" ? call.tone : call.moment);

beforeEach(() => resetSentenceGestures());

describe("the clips the tones play are the ones that really ship", () => {
  // SPEC CHANGED 2026-11-11 by the owner: his pack added 11 clips (24 → 35); its sitting and
  // listening loops ship but are not gestures, so every gesture clip ships, not every clip is one.
  // SPEC CHANGED 2026-11-19 by the owner: his new pack (no furniture, talking, the laptop held), 35 → 50.
  // SPEC CHANGED 2026-11-20 by the owner: his second pack, 31 more clips mixed in (50 → 81).
  it("are 84 (without floor_crosslegged), every gesture clip is one of them, and every tone's clip too", () => {
    expect(SHIPPED).toHaveLength(84);
    for (const clip of GESTURE_CLIPS) expect(SHIPPED, clip).toContain(clip);
    for (const [tone, clips] of Object.entries(TONE_CLIPS)) {
      expect(clips.length, tone).toBeGreaterThan(0);
      for (const clip of clips) expect(SHIPPED, `${tone}: ${clip}`).toContain(clip);
    }
    expect(TONE_CLIPS.party).toEqual(MOMENT_CLIPS.celebrate);
  });
});

describe("a headline is read for its tone", () => {
  it.each([
    ["Stock market crash wipes out billions as Sensex plunges", "serious"],
    ["Market crash: what it means for your savings", "serious"],
    ["Sensex crashes 1,200 points in a single session", "serious"],
    ["A market crash is not simple, and it will take time.", "serious"],
    ["Bitcoin tumbles as the crypto sell-off deepens", "serious"],
    ["Floods hit Assam, thousands leave their homes", "serious"],
    ["Famous actor dies at 71", "grief"],
    ["The prime minister's death was announced this morning", "grief"],
    ["Funeral held for the victims of the accident", "grief"],
    ["A wedding in Jaipur drew five thousand guests", "party"],
    ["Happy birthday to the whole team", "party"],
    ["India win the World Cup final", "good"],
    ["Sensex hits a record high as markets rally", "good"],
    ["Wow, that is unexpected", "surprised"],
    ["Let me think about that for a second", "ponder"],
    ["Here's how it works: the request goes to the engine", "explain"],
    ["The cache is rebuilt because the file changed", "explain"],
  ])("%j reads as %s", (headline, tone) => {
    expect(describeCall(callFor(headline))).toBe(tone);
  });

  it("keeps a chat's own moments for a chat", () => {
    expect(describeCall(callFor("I fixed the login bug and the tests pass."))).toBe("success");
    expect(describeCall(callFor("Hello Ravi, what are we building today?"))).toBe("greet");
    expect(describeCall(callFor("That's hilarious."))).toBe("laugh");
    expect(describeCall(callFor("Bye for now."))).toBe("goodbye");
  });

  it("gives a plain sentence nothing: the character stays in its automatic animations", () => {
    expect(callFor("The meeting is at three o'clock.")).toBeNull();
    expect(callFor("Here are today's top stories from India:")).toBeNull();
  });

  it("does not take a fixed crash, or a process that died, for bad news", () => {
    expect(graveTone("Fixed the crash on startup.")).toBeNull();
    expect(graveTone("The new guard prevents the crash.")).toBeNull();
    expect(graveTone("The worker process died and was restarted.")).toBeNull();
    expect(graveTone("Dead code was removed from the build.")).toBeNull();
  });

  it("puts grief and bad news before everything: never met with a nod or a wave", () => {
    expect(describeCall(callFor("Yes, sadly the market crashed today."))).toBe("serious");
    expect(describeCall(callFor("Hello, I am sorry to say he died."))).toBe("grief");
  });
});

describe("a sentence's gesture", () => {
  const isOneOf = (clip: string | null, clips: readonly string[]) => expect(clips).toContain(clip);

  it("fits the news: a crash shakes the head, a death bows, a win cheers, a wedding dances", () => {
    isOneOf(sentenceGesture("Stock market crash wipes out billions."), TONE_CLIPS.serious);
    isOneOf(sentenceGesture("Famous actor dies at 71."), TONE_CLIPS.grief);
    isOneOf(sentenceGesture("India win the World Cup final."), TONE_CLIPS.good);
    isOneOf(sentenceGesture("A wedding in Jaipur drew five thousand guests."), TONE_CLIPS.party);
  });

  it("moves through a news list: never the same clip twice running, and not one pose", () => {
    const news = [
      "Stock market crash wipes out billions as Sensex plunges.",
      "Famous actor dies at 71.",
      "India win the World Cup final.",
      "A wedding in Jaipur drew five thousand guests.",
      "Floods hit Assam and thousands leave their homes.",
      "Wow, the rupee recovered unexpectedly.",
      "Heavy rain is forecast for Mumbai because of a low pressure area.",
      "Another market crash is feared by analysts.",
      "Sensex hits a record high.",
      "Bitcoin tumbles as the sell-off deepens.",
    ];
    const clips: string[] = [];
    for (const sentence of news) {
      const clip = sentenceGesture(sentence);
      if (clip) clips.push(clip);
    }
    expect(clips.length).toBeGreaterThanOrEqual(8);
    clips.slice(1).forEach((clip, i) => expect(clip, `after ${clips[i]}`).not.toBe(clips[i]));
    expect(new Set(clips).size).toBeGreaterThanOrEqual(6);
  });

  it("takes a tone's clips in turn, and skips a clip that would repeat", () => {
    const sad = ["Another market crash today.", "Yet another plunge in the market."];
    const first = sentenceGesture(sad[0]!);
    const second = sentenceGesture(sad[1]!);
    expect(first).not.toBe(second);
    expect(new Set([first, second])).toEqual(new Set(TONE_CLIPS.serious));
    // A tone with one clip left to choose from is skipped rather than repeated.
    resetSentenceGestures();
    expect(sentenceGesture("Famous actor dies.")).toBe("bow");
    expect(sentenceGesture("Another famous actor dies.")).toBe("waiting");
  });

  it("never repeats across tones either: a tone's turn that lands on the clip just played goes to its next", () => {
    expect(sentenceGesture("Let me think about that.")).toBe("thinking");
    expect(sentenceGesture("The market crashed.")).toBe("shake_no");
    expect(sentenceGesture("Another market crash.")).toBe("thinking_left_hand");
    // Ponder's turn is thinking_left_hand, which was just played: it takes waiting instead.
    expect(sentenceGesture("Let me think again.")).toBe("waiting");
  });

  it("is none for a sentence that calls for nothing, and for a written laugh the words already carry", () => {
    expect(sentenceGesture("The meeting is at three o'clock.")).toBeNull();
    expect(sentenceGesture("Hahaha, that one got me.")).toBeNull();
    expect(sentenceGesture("That is hilarious.")).toBe("laugh_big");
  });
});

describe("what is said, sentence by sentence, gestures as it is said", () => {
  const heard: { words: string; clip: string | null }[] = [];
  let off: () => void;
  beforeEach(() => {
    heard.length = 0;
    off = subscribeSpokenReply((words, clip) => heard.push({ words, clip }));
  });
  afterEach(() => off());

  it("tells the character the clip for each sentence as it starts", () => {
    tellSpokenPart("Stock market crash wipes out billions.");
    tellSpokenPart("The meeting is at three.");
    tellSpokenPart("India win the World Cup final.");
    expect(heard.map((h) => h.words)).toEqual(["Stock market crash wipes out billions.", "India win the World Cup final."]);
    expect(TONE_CLIPS.serious).toContain(heard[0]!.clip);
    expect(TONE_CLIPS.good).toContain(heard[1]!.clip);
  });

  it("calls the voice's parts one by one as each starts, with the engine's voice", async () => {
    const played: { end: () => void }[] = [];
    class FakeContext {
      state = "running";
      destination = {};
      createAnalyser() {
        return { fftSize: 512, connect: () => {}, getByteTimeDomainData: () => {} };
      }
      async decodeAudioData() {
        return {};
      }
      createBufferSource() {
        const source = {
          buffer: null,
          onended: null as (() => void) | null,
          connect: () => {},
          start: () => played.push({ end: () => source.onended?.() }),
          stop: () => source.onended?.(),
        };
        return source;
      }
      async resume() {}
    }
    vi.stubGlobal("AudioContext", FakeContext);
    const parts: [string, number][] = [];
    const done = speak("Market crash today. India win the final. The end.", {
      source: "engine",
      onPart: (part, index) => parts.push([part, index]),
    });
    for (let turn = 0; turn < 10 && parts.length < 3; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      played[parts.length - 1]?.end();
    }
    played.forEach((sound) => sound.end());
    await done;
    vi.unstubAllGlobals();
    expect(parts).toEqual([
      ["Market crash today.", 0],
      ["India win the final.", 1],
      ["The end.", 2],
    ]);
  });
});
