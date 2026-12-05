// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const voice = { interrupts: 0 };
/** Every utterance, in order; each ends at once unless a test holds it. */
const spoken: string[] = [];
vi.mock("./speech", () => ({
  speak: async (text: string) => {
    spoken.push(text);
  },
  isSpeaking: () => false,
  speechInterrupts: () => voice.interrupts,
  stopSpeaking: () => {
    voice.interrupts += 1;
  },
  // What a reply's lead-in sound (clipSounds.ts) plays through; unit tests never reach the
  // engine's voice, so the lead-in fails and is silent, as with no voice at all.
  subscribeSpeaking: () => () => undefined,
  decodeSound: async (bytes: ArrayBuffer) => bytes,
  playEffect: () => ({ done: Promise.resolve(), stop: () => undefined }),
  sayEffect: () => ({ done: Promise.resolve(), stop: () => undefined }),
}));
const summarize = vi.fn(async () => "A summary.");
vi.mock("../../../integrations/harness/core/registry", () => ({ runHarnessTextPrompt: () => summarize() }));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));
vi.mock("./voicePreferences", () => ({
  loadVoicePreferences: () => ({ readAloud: false, speechVoice: "", language: "", voiceSource: "engine", engineVoice: "" }),
}));

const { readApprovalAloud, readReplyAloud, setReplyLeadIn, setVoiceModeOpen } = await import("./readAloud");
const { setWhiteboardSpeechOnly } = await import("./notificationSpeech");
const { replyLeadIn } = await import("./clipSounds");
const { afterClip } = await import("./gestures");
const {
  AGENT_FINISHED_LINE,
  answerApprovalByVoice,
  beginTurnSpeech,
  failAside,
  finishAside,
  finishTurnSpeech,
  isChatMode,
  markVoiceAside,
  observeAsideEvent,
  observeTurnEvent,
  offerApproval,
  resetTurnSpeechForTests,
  setApprovalResponder,
  setChatMode,
} = await import("./turnSpeech");
const { resetAgentActivityForTests } = await import("./agentActivity");

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const delta = (text: string) => ({ type: "message.delta" as const, text });
const words = () => spoken.join(" ");

beforeEach(() => {
  resetTurnSpeechForTests();
  resetAgentActivityForTests();
  spoken.length = 0;
  summarize.mockClear();
  setVoiceModeOpen(true, "s1");
  beginTurnSpeech("s1");
});
afterEach(() => {
  setWhiteboardSpeechOnly(false);
  setVoiceModeOpen(false);
});

describe("speaking while the agent works", () => {
  it("says each whole sentence as soon as it exists, during the turn", async () => {
    observeTurnEvent("s1", delta("I'll start with the par"));
    await settle();
    expect(spoken).toEqual([]);
    observeTurnEvent("s1", delta("ser. Then the "));
    await settle();
    expect(spoken).toEqual(["I'll start with the parser."]);
  });

  it("says prose written between tool calls, and never the tools' output", async () => {
    observeTurnEvent("s1", delta("Let me read the file first"));
    observeTurnEvent("s1", { type: "tool.started", callId: "t1", title: "Read", kind: "read" });
    observeTurnEvent("s1", { type: "tool.updated", callId: "t1", status: "completed", detail: "SECRET FILE OUTPUT." });
    observeTurnEvent("s1", { type: "reasoning.delta", text: "Private thinking." });
    await settle();
    observeTurnEvent("s1", delta("It has a bug. "));
    await settle();
    expect(words()).toContain("Let me read the file first.");
    expect(words()).toContain("It has a bug.");
    expect(words()).not.toContain("SECRET");
    expect(words()).not.toContain("Private");
  });

  it("at the end says only what is left: nothing twice, nothing lost", async () => {
    const reply = "First sentence here. Second sentence here. And the last words";
    observeTurnEvent("s1", delta(reply));
    await settle();
    expect(spoken).toHaveLength(2);
    expect(finishTurnSpeech("s1", reply)).toBe(true);
    await settle();
    expect(spoken).toEqual(["First sentence here.", "Second sentence here.", "And the last words."]);
    expect(summarize).not.toHaveBeenCalled();
  });

  it("does not cut a long reply at its heading", async () => {
    const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} of the plan.`).join(" ");
    const reply = `${long}\n\n## How I'd build it\n\nFirst the model comes. Then the screen comes.`;
    for (let at = 0; at < reply.length; at += 7) observeTurnEvent("s1", delta(reply.slice(at, at + 7)));
    finishTurnSpeech("s1", reply);
    await settle();
    expect(words()).not.toContain("How I'd build it.");
    expect(words()).toContain("First the model comes.");
    expect(words()).toContain("Then the screen comes.");
  });

  it("leaves the reply to readReplyAloud when none of it came this way", async () => {
    expect(finishTurnSpeech("s1", "A reply that came whole.")).toBe(false);
  });

  it("says nothing of another session", async () => {
    observeTurnEvent("s2", delta("Another session talks. "));
    await settle();
    expect(spoken).toEqual([]);
    expect(finishTurnSpeech("s2", "Another session talks.")).toBe(false);
  });

  it("the owner stopping speech silences the rest of the message; the next message is heard", async () => {
    observeTurnEvent("s1", delta("One here. "));
    await settle();
    voice.interrupts += 1;
    observeTurnEvent("s1", delta("Two here. Three here. "));
    await settle();
    expect(spoken).toEqual(["One here."]);
    observeTurnEvent("s1", { type: "message.completed" });
    observeTurnEvent("s1", delta("A new message. "));
    await settle();
    expect(spoken).toEqual(["One here.", "A new message."]);
  });

  it("stops at a new turn: nothing of the last one carries over", async () => {
    observeTurnEvent("s1", delta("Half of a sent"));
    voice.interrupts += 1;
    beginTurnSpeech("s1");
    observeTurnEvent("s1", delta("New turn here. "));
    await settle();
    expect(spoken).toEqual(["New turn here."]);
  });
});

describe("chat mode", () => {
  beforeEach(() => setChatMode(true));

  it("keeps the main agent's sentences out of the side conversation, and says them on work mode, in order", async () => {
    observeTurnEvent("s1", delta("Main one. Main two. "));
    await settle();
    expect(spoken).toEqual([]);
    setChatMode(false);
    await settle();
    expect(words()).toBe("Main one. Main two.");
  });

  it("says briefly that the main agent finished, and nothing of its reply", async () => {
    observeTurnEvent("s1", delta("Main one. And the end"));
    expect(finishTurnSpeech("s1", "Main one. And the end")).toBe(true);
    await settle();
    expect(spoken).toEqual([AGENT_FINISHED_LINE]);
    setChatMode(false);
    await settle();
    expect(words()).toContain("Main one.");
    expect(words()).toContain("And the end.");
  });

  it("answers aloud from the side thread as it is written, in its order", async () => {
    markVoiceAside("t1");
    observeAsideEvent("t1", delta("It is sunny in Delhi. It is "));
    await settle();
    expect(spoken).toEqual(["It is sunny in Delhi."]);
    finishAside("t1", "It is sunny in Delhi. It is hot.");
    await settle();
    expect(spoken).toEqual(["It is sunny in Delhi.", "It is."]);
  });

  it("says the answer whole when none of it came as it was written", async () => {
    markVoiceAside("t1");
    finishAside("t1", "It is sunny. It is hot.");
    await settle();
    expect(words()).toBe("It is sunny. It is hot.");
  });

  it("says nothing of a side thread voice did not ask", async () => {
    observeAsideEvent("typed", delta("A typed question's answer. "));
    finishAside("typed", "A typed question's answer.");
    await settle();
    expect(spoken).toEqual([]);
  });

  it("says plainly when the side thread failed", async () => {
    markVoiceAside("t1");
    failAside("t1");
    await settle();
    expect(words()).toMatch(/couldn't get an answer/i);
  });

  it("the side answer goes before the main agent's words on leaving chat mode", async () => {
    observeTurnEvent("s1", delta("Main one. "));
    markVoiceAside("t1");
    finishAside("t1", "Side answer.");
    setChatMode(false);
    await settle();
    expect(words().indexOf("Side answer.")).toBeLessThan(words().indexOf("Main one."));
    expect(isChatMode()).toBe(false);
  });
});

describe("a laugh the character performs (the owner: it laughed and after that it says hahaha also)", () => {
  afterEach(() => setReplyLeadIn(null));

  it("is not read out after the laugh clip chose by the same words", async () => {
    setReplyLeadIn(replyLeadIn);
    observeTurnEvent("s1", delta("Hahaha, that was a good one. "));
    await settle();
    expect(spoken).toEqual(["that was a good one."]);
  });

  it("says nothing more when the laugh was all of it", async () => {
    setReplyLeadIn(replyLeadIn);
    observeTurnEvent("s1", delta("Hahaha! "));
    await settle();
    expect(spoken).toEqual([]);
  });

  it("is read out when no clip played it: nothing performed it", async () => {
    setReplyLeadIn(null);
    observeTurnEvent("s1", delta("Haha, that was a good one. "));
    await settle();
    expect(spoken).toEqual(["Haha, that was a good one."]);
  });
});

describe("afterClip", () => {
  it.each([
    ["Haha, that's clever.", "laugh_big", "that's clever."],
    ["That's clever, hahaha.", "laugh_big", "That's clever."],
    ["That's clever (lol).", "laugh_big", "That's clever."],
    ["Hehe, that's cute.", "laugh_small", "that's cute."],
    ["ha ha ha, good.", "laugh_big", "good."],
    ["LOL!", "laugh_big", ""],
    ["That joke is funny.", "laugh_big", "That joke is funny."],
    ["The hahaha library failed", "victory", "The hahaha library failed"],
    ["Haha, right.", null, "Haha, right."],
  ])("%j after clip %s says %j", (words, clip, left) => {
    expect(afterClip(words, clip)).toBe(left);
  });
});

describe("approvals by voice", () => {
  it("says the request in voice mode's line, with how to answer it", async () => {
    await readApprovalAloud("claude", { title: "Run `npm publish`" }, false, true);
    await settle();
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatch(/is asking to: Run npm publish\. Say approve or deny\.$/);
  });

  it("answers the one offered, once, the same way the card's buttons do", () => {
    const respond = vi.fn();
    setApprovalResponder(respond);
    expect(answerApprovalByVoice("allow")).toBe(false);
    offerApproval("s1", 7);
    expect(answerApprovalByVoice("deny")).toBe(true);
    expect(respond).toHaveBeenCalledWith("s1", 7, "deny");
    expect(answerApprovalByVoice("allow")).toBe(false);
    expect(respond).toHaveBeenCalledTimes(1);
  });

  it("forgets one the card already answered", () => {
    const respond = vi.fn();
    setApprovalResponder(respond);
    offerApproval("s1", 7);
    observeTurnEvent("s1", { type: "approval.resolved", requestId: 7, decision: "allow" });
    expect(answerApprovalByVoice("allow")).toBe(false);
    expect(respond).not.toHaveBeenCalled();
  });
});

describe("whiteboard speech-only mode", () => {
  it("keeps chat and coding replies silent while active and resumes once cleared", async () => {
    setWhiteboardSpeechOnly(true);
    observeTurnEvent("s1", delta("Coding update one. Coding update two. "));
    expect(finishTurnSpeech("s1", "Coding update one. Coding update two. Done.")).toBe(true);
    await readReplyAloud({ reply: "Whole reply that should stay quiet on the board.", harness: "claude", cwd: "/tmp", sessionId: "s1" });
    await settle();
    expect(spoken).toEqual([]);

    setWhiteboardSpeechOnly(false);
    beginTurnSpeech("s1");
    observeTurnEvent("s1", delta("Back to normal chat. "));
    await settle();
    expect(spoken).toEqual(["Back to normal chat."]);
  });
});
