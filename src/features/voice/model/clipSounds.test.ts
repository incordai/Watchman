// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

/** What the sounds reach: speech (Web Audio, the system voice), the engine's voice, the files, the switches. */
const h = vi.hoisted(() => ({
  speaking: false,
  voiceMode: true,
  prefs: { clipSounds: true, voiceSource: "engine", engineVoice: "af_bella", speechVoice: "Zira", language: "" },
  onSpeaking: [] as Array<(now: boolean) => void>,
  effects: [] as Array<{ stop: ReturnType<typeof vi.fn>; end: () => void }>,
  said: [] as string[],
  read: [] as string[],
}));

vi.mock("./speech", () => ({
  isSpeaking: () => h.speaking,
  subscribeSpeaking: (listener: (now: boolean) => void) => {
    h.onSpeaking.push(listener);
    return () => undefined;
  },
  decodeSound: async (bytes: ArrayBuffer) => ({ decoded: bytes }),
  playEffect: () => {
    let end!: () => void;
    const done = new Promise<void>((resolve) => (end = resolve));
    const effect = { stop: vi.fn(() => end()), end };
    h.effects.push(effect);
    return { done, stop: effect.stop };
  },
  sayEffect: (text: string) => {
    h.said.push(text);
    return { done: Promise.resolve(), stop: () => undefined };
  },
}));
const synthesize = vi.fn(async (_text: string, _voice: string) => new ArrayBuffer(8));
vi.mock("./engineSpeech", () => ({ synthesize: (text: string, voice: string) => synthesize(text, voice) }));
vi.mock("../../../platform/tauri/fs", () => ({
  readBinaryFile: async (path: string) => {
    h.read.push(path);
    return new Uint8Array(4);
  },
}));
vi.mock("./notificationSpeech", () => ({ isVoiceModeOpen: () => h.voiceMode }));
vi.mock("./voicePreferences", () => ({ loadVoicePreferences: () => h.prefs }));

const {
  CLIP_SOUNDS,
  FILLER_MIN_GAP_MS,
  fillerAllowed,
  playClipSound: playAtItsTime,
  playTouchSound,
  replyLeadIn,
  resetClipSoundTurns,
  setReplyPending,
} = await import("./clipSounds");
const { GESTURE_CLIPS } = await import("./gestures");
const { noteAgentEvent, resetAgentActivityForTests, setAgentBusy } = await import("./agentActivity");
const { setOwnerTalking } = await import("./speechQueue");

/** The tests of how a sound is made: with the agent at work and no sound just before, so its timing doesn't come into it. */
const playClipSound = (clip: string) => {
  resetClipSoundTurns();
  return playAtItsTime(clip);
};
const agentAtWork = () => {
  setAgentBusy(true);
  noteAgentEvent({ type: "tool.started", callId: "t1", title: "Run", kind: "command" });
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  h.speaking = false;
  h.voiceMode = true;
  h.prefs = { clipSounds: true, voiceSource: "engine", engineVoice: "af_bella", speechVoice: "Zira", language: "" };
  for (const effect of h.effects) effect.end();
  h.effects.length = 0;
  h.said.length = 0;
  h.read.length = 0;
  synthesize.mockClear();
  setReplyPending(() => false);
  resetAgentActivityForTests();
  setOwnerTalking(false);
  resetClipSoundTurns();
  agentAtWork();
});

describe("when a filler sound plays (the owner: not just random)", () => {
  const FILLERS = ["idle_relaxed", "bored", "thinking", "thinking_left_hand", "waiting"];

  it("is silent while nothing is running, whichever clip the character moves to", async () => {
    resetAgentActivityForTests();
    for (const clip of FILLERS) await playAtItsTime(clip);
    expect(h.effects).toHaveLength(0);
    expect(synthesize).not.toHaveBeenCalled();
  });

  it("is silent while a turn runs with no sign of work, as a Chat page answer has none", async () => {
    resetAgentActivityForTests();
    setAgentBusy(true);
    await playAtItsTime("thinking");
    expect(h.effects).toHaveLength(0);
  });

  it("plays while a tool is really running, and not once the agent waits on an approval", async () => {
    const playing = playAtItsTime("thinking");
    await settle();
    expect(h.effects).toHaveLength(1);
    h.effects[0]!.end();
    await playing;
    noteAgentEvent({ type: "approval.requested", requestId: 1, title: "Edit a file" });
    await playClipSound("thinking");
    expect(h.effects).toHaveLength(1);
  });

  it("keeps a gap: a second filler right after the first stays silent", async () => {
    const playing = playAtItsTime("thinking");
    await settle();
    expect(h.effects).toHaveLength(1);
    h.effects[0]!.end();
    await playing;
    await playAtItsTime("waiting");
    expect(h.effects).toHaveLength(1);
  });

  it("is silent while the owner is talking", async () => {
    setOwnerTalking(true);
    await playAtItsTime("thinking");
    expect(h.effects).toHaveLength(0);
    setOwnerTalking(false);
  });

  it("is decided by work, gap, owner and waiting speech together", () => {
    const yes = { working: true, ownerTalking: false, speechWaiting: false, sinceLastMs: FILLER_MIN_GAP_MS };
    expect(fillerAllowed(yes)).toBe(true);
    expect(fillerAllowed({ ...yes, working: false })).toBe(false);
    expect(fillerAllowed({ ...yes, ownerTalking: true })).toBe(false);
    expect(fillerAllowed({ ...yes, speechWaiting: true })).toBe(false);
    expect(fillerAllowed({ ...yes, sinceLastMs: FILLER_MIN_GAP_MS - 1 })).toBe(false);
  });

  it("says hello once each time voice mode opens, not each time the character walks in again", async () => {
    resetAgentActivityForTests();
    const first = playAtItsTime("wave_hello");
    await settle();
    expect(h.effects).toHaveLength(1);
    h.effects[0]!.end();
    await first;
    await playAtItsTime("walk_in_from_right");
    expect(h.effects).toHaveLength(1);
  });
});

describe("the clip → sound table", () => {
  it("gives every clip in the gesture table a sound, and only those", () => {
    expect(Object.keys(CLIP_SOUNDS).sort()).toEqual([...GESTURE_CLIPS].sort());
    // SPEC CHANGED 2026-11-19 by the owner (his new pack, no furniture): desk_sleepy gave way to
    // floor_hug_knees, and wave and cheer joined the greeting and the success, 25 → 27. The talking
    // gestures and the laptop's one-shots are silent (gestures.ts `SILENT_GESTURES`): no sentence.
    // SPEC CHANGED 2026-11-20 by the owner: his second pack's 22 gesture clips joined the table (27 → 49).
    expect(Object.keys(CLIP_SOUNDS)).toHaveLength(46);
    // The owner, 2026-11-07: plain sentences, never a drawn-out sound or a laugh the speech model can't say.
    for (const [clip, sound] of Object.entries(CLIP_SOUNDS)) {
      expect(sound.say.trim(), clip).not.toBe("");
      expect(sound.say, clip).toMatch(/^[A-Z][^]*[.!?]$/);
      expect(sound.say, clip).not.toMatch(/(.)\1\1|\bh[ae]h[ae]\b/i);
    }
    expect(CLIP_SOUNDS.cheer_jump).toEqual({ say: "That worked!" });
    expect(CLIP_SOUNDS.bored).toEqual({ say: "I'm here when you need me." });
    expect(CLIP_SOUNDS.laugh_big).toEqual({ say: "That's really funny." });
  });
});

describe("a clip's sound", () => {
  it("is made in the reply voice the owner chose, once per voice: a repeat costs nothing", async () => {
    for (const clip of ["C:/clips/cheer_jump.vrma", "cheer_jump"]) {
      const playing = playClipSound(clip);
      await settle();
      h.effects.at(-1)!.end();
      await playing;
    }
    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(synthesize).toHaveBeenCalledWith("That worked!", "af_bella");
    expect(h.effects).toHaveLength(2);
    h.prefs.engineVoice = "bm_george";
    void playClipSound("cheer_jump");
    await settle();
    expect(synthesize).toHaveBeenLastCalledWith("That worked!", "bm_george");
  });

  it("is said in this computer's voice when the owner chose it", async () => {
    h.prefs.voiceSource = "system";
    await playClipSound("bored");
    expect(h.said).toEqual(["I'm here when you need me."]);
    expect(synthesize).not.toHaveBeenCalled();
  });

  it("never plays while a reply is being said or made ready", async () => {
    h.speaking = true;
    await playClipSound("cheer_jump");
    h.speaking = false;
    setReplyPending(() => true);
    await playClipSound("cheer_jump");
    expect(synthesize).not.toHaveBeenCalled();
    expect(h.effects).toHaveLength(0);
  });

  it("is cut when a reply starts", async () => {
    const playing = playClipSound("victory");
    await settle();
    const effect = h.effects.at(-1)!;
    expect(effect.stop).not.toHaveBeenCalled();
    for (const listener of h.onSpeaking) listener(true);
    expect(effect.stop).toHaveBeenCalledTimes(1);
    await playing;
  });

  it("is off with Settings › Voice › Sounds with animations off, and outside voice mode", async () => {
    h.prefs.clipSounds = false;
    await playClipSound("cheer_jump");
    h.prefs.clipSounds = true;
    h.voiceMode = false;
    await playClipSound("cheer_jump");
    expect(synthesize).not.toHaveBeenCalled();
    expect(h.effects).toHaveLength(0);
  });
});

describe("the laughs", () => {
  // The owner, 2026-11-07: a laugh clip says a sentence, as every clip does; no recorded file is read.
  it("are said in words in the reply voice, never a recorded file", async () => {
    const playing = playClipSound("laugh_big");
    await settle();
    expect(h.effects).toHaveLength(1);
    h.effects[0]!.end();
    await playing;
    expect(synthesize).toHaveBeenCalledWith("That's really funny.", "af_bella");
    h.prefs.voiceSource = "system";
    await playClipSound("laugh_small");
    expect(h.said).toEqual(["That's a good one."]);
    expect(h.read).toEqual([]);
  });
});

describe("a reply's gesture sound (the lead-in readAloud.ts waits for)", () => {
  it("picks the clip the reply's words call for, and plays its sound before the reply", async () => {
    const lead = replyLeadIn("Haha, that's hilarious.");
    expect(lead?.clip).toBe("laugh_big");
    await settle();
    expect(h.effects).toHaveLength(1);
    h.effects[0]!.end();
    await lead!.done;
    expect(replyLeadIn("Hehe, cute.")?.clip).toBe("laugh_small");
  });

  it("takes the moment's clips in turn, each with its own sound", async () => {
    // A voice not used above, so nothing comes from the cache.
    h.prefs.engineVoice = "af_turns";
    const clips = [replyLeadIn("Done, all set.")!.clip, replyLeadIn("Done, all set.")!.clip];
    expect(clips[0]).not.toBe(clips[1]);
    await settle();
    expect(synthesize.mock.calls.map(([text]) => text)).toEqual(clips.map((clip) => (CLIP_SOUNDS[clip] as { say: string }).say));
  });

  it("has no clip for words that call for none, and is silent (but still gestures) with sounds off", async () => {
    expect(replyLeadIn("Here is how the parser reads a line.")).toBeNull();
    h.prefs.clipSounds = false;
    const lead = replyLeadIn("Yes, I can do that.");
    expect(lead?.clip).toBe("nod_yes");
    await lead!.done;
    expect(synthesize).not.toHaveBeenCalled();
  });
});

describe("touch reaction sounds", () => {
  it("speaks a touch reaction when quiet and sounds are on, and stays silent when blocked", async () => {
    resetAgentActivityForTests();
    const playing = playTouchSound("Hey, that feels nice.");
    await settle();
    expect(h.effects).toHaveLength(1);
    expect(synthesize).toHaveBeenCalledWith("Hey, that feels nice.", "af_bella");
    h.effects[0]!.end();
    await playing;

    h.prefs.clipSounds = false;
    await playTouchSound("Careful with my hair!");
    expect(h.effects).toHaveLength(1);

    h.prefs.clipSounds = true;
    h.speaking = true;
    await playTouchSound("Careful with my hair!");
    expect(h.effects).toHaveLength(1);

    h.speaking = false;
    setOwnerTalking(true);
    await playTouchSound("Careful with my hair!");
    expect(h.effects).toHaveLength(1);
  });
});
