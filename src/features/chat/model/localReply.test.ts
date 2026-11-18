// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { NO_TOOLS_NOTE, cleanLocalReply, localCannot } from "./localReply";
import { GREETING, plainChatTurns } from "./chatPrompt";

// The owner's real chat with Incord Mini, 2026-11-05.
const FIRST =
  "Hello, Ravi! I'm Q, and I'm a tool designed to help you with anything from answering questions to assisting with daily tasks. How can I make this useful for you today?";
const SECOND = `${FIRST} Regarding today's news, I can help you check the latest updates from TrendKia, their primary news source, or provide general information if you have specific topics in mind. Would I be helpful in that way?`;

describe("a reply that begins with an earlier reply", () => {
  it("loses the copied start and keeps what is new, though it is not a copy as a whole", () => {
    const cleaned = cleanLocalReply(SECOND, [FIRST]);
    expect(cleaned.copied).toBe(3);
    expect(cleaned.text.startsWith("Regarding today's news")).toBe(true);
    expect(cleaned.text).not.toContain("I'm Q");
    expect(cleaned.text).not.toContain("Hello, Ravi");
  });

  it("leaves nothing when the reply is the earlier one again, so the caller can ask again", () => {
    expect(cleanLocalReply(FIRST, [FIRST]).text).toBe("");
    expect(cleanLocalReply(`${FIRST}\n\n${FIRST}`, [FIRST]).text).toBe("");
  });

  it("cuts a long sentence an earlier reply held, wherever it stands, but not a short one said again", () => {
    const earlier = "Rust is a systems programming language focused on safety and speed. It has no garbage collector.";
    expect(cleanLocalReply("Yes. Rust is a systems programming language focused on safety and speed. Anything else?", [earlier]).text).toBe(
      "Yes.\n\nAnything else?",
    );
    expect(cleanLocalReply("Yes.", ["Yes. Rust is nice and quick and safe."]).text).toBe("Yes.");
  });

  it("is not the reply as written only when something was cut: lists and code keep their lines", () => {
    const list = "Steps:\n1. Install it\n2. Run it\n```\nrust --version\n```";
    expect(cleanLocalReply(list, [FIRST]).text).toBe(list);
  });

  it("changes nothing for a chat's first reply", () => {
    expect(cleanLocalReply(FIRST, []).text).toBe(FIRST);
  });
});

describe("a reply that claims an action Incord Mini cannot take", () => {
  it.each([
    "I searched the web for shoes.",
    "I've saved this to your memory.",
    "I have added it to your list.",
    "I'm searching for that now.",
    "I'll look it up for you.",
    "Let me check the latest.",
    "Saved to memory.",
    "I found some shows for you.",
  ])("cuts %s and says what is true", (claim) => {
    const cleaned = cleanLocalReply(`Here is a thought. ${claim} Hope it helps.`, []);
    expect(cleaned.claims).toBe(1);
    expect(cleaned.text).toBe(`Here is a thought.\n\nHope it helps.\n\n${NO_TOOLS_NOTE}`);
  });

  it("leaves a reply that only talks about searching or saving", () => {
    for (const fine of ["Binary search halves the list each time.", "You can save a file with Ctrl+S.", "I can answer questions in this chat."]) {
      expect(cleanLocalReply(fine, []).text, fine).toBe(fine);
    }
  });

  it("says only what is true when the whole reply was a claim", () => {
    expect(cleanLocalReply("I saved it to memory.", []).text).toBe(NO_TOOLS_NOTE);
  });
});

describe("a request to search or save", () => {
  it("is answered in code, saying what Incord Mini cannot do and what can", () => {
    expect(localCannot("Search for shoes")).toBe(
      "I'm Incord Mini and I only answer in this chat, so I can't search the web. Pick Claude, Codex or agy in the model list to search the web.",
    );
    expect(localCannot("can you please save this")).toContain("can't save or remember things");
    expect(localCannot("Remind me to call mom")).toContain("can't save or remember things");
    expect(localCannot("Search for shoes and save them")).toContain("can't search or save");
  });

  it("is not a mention of either", () => {
    for (const other of ["What is binary search?", "How do I save a file in vim?", "Tell me about shoes", "any news?"]) {
      expect(localCannot(other), other).toBeNull();
    }
  });
});

describe("a greeting is not sent back to the model", () => {
  it("is recognised whole and not as the start of a question", () => {
    for (const hi of ["Hi. How are you?", "hello", "Hey!!", "good morning", "hi hi", "kya haal hai"]) expect(GREETING.test(hi), hi).toBe(true);
    for (const not of ["Hi, what is rust?", "how are you going to fix this bug", "hello world program in rust"]) expect(GREETING.test(not), not).toBe(false);
  });

  it("leaves the greeting exchange out of the second request, and keeps a real one", () => {
    const greet = [
      { id: "m1", role: "user" as const, text: "Hi. How are you?", at: 1 },
      { id: "m2", role: "assistant" as const, text: FIRST, at: 2 },
    ];
    expect(plainChatTurns(greet, "What is rust?").map((t) => t.role)).toEqual(["system", "user"]);
    const real = [
      { id: "m1", role: "user" as const, text: "What is rust?", at: 1 },
      { id: "m2", role: "assistant" as const, text: "A systems language.", at: 2 },
    ];
    expect(plainChatTurns(real, "and go?").map((t) => t.role)).toEqual(["system", "user", "assistant", "user"]);
  });
});
