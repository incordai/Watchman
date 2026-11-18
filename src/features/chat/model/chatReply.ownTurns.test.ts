// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { withoutOwnTurns } from "./chatReply";

// The owner, 2026-11-05: in Chat a second question got the first answer again.
// A turn saved under another conversation id comes back from recall as an
// "earlier chat", and recall's own-chat check (by id) cannot tell.
describe("memory that only repeats this chat", () => {
  const history = [
    { id: "m1", role: "user" as const, text: "what is rust and why do people like it?", at: 1 },
    { id: "m2", role: "assistant" as const, text: "Rust is a systems programming language focused on safety and speed.", at: 2 },
  ];
  const earlier = "A different chat: Python is a general purpose language used for scripting and data work.";

  it("drops a recalled line that is this chat's own last reply, saved under another id", () => {
    const memory = [
      "Rust is a systems programming language focused on safety and speed.",
      earlier,
      "  - (assistant) Rust is a systems programming language focused on safety and speed!",
    ];
    expect(withoutOwnTurns(memory, history, "and go?")).toEqual([earlier]);
  });

  it("drops the message just asked when recall brings it back, and keeps topic headings and short notes", () => {
    const memory = ["- Topic t-1:", "what is the weather in the city today for the whole week?", "ok thanks", "- From an earlier chat:", earlier];
    expect(withoutOwnTurns(memory, history, "What is the weather in the city today for the whole week?")).toEqual([
      "- Topic t-1:",
      "ok thanks",
      "- From an earlier chat:",
      earlier,
    ]);
  });

  it("keeps everything when nothing repeats the chat", () => {
    expect(withoutOwnTurns([earlier], history, "and go?")).toEqual([earlier]);
    expect(withoutOwnTurns([earlier], [], "hi")).toEqual([earlier]);
  });
});
