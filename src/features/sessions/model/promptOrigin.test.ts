// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { promptParts, submitOrigin, UNMARKED_ORIGIN } from "./promptOrigin";
import { withSessionMemory } from "./sessionMemory";

describe("who wrote a submission", () => {
  it("is the owner only when the sender says so", () => {
    expect(submitOrigin({ origin: "owner" })).toBe("owner");
    expect(submitOrigin({ origin: "automated:auto_continue" })).toBe(
      "automated:auto_continue",
    );
  });

  /**
   * A sender that does not say is never taken for the owner.
   * FAILS if an unmarked submission, an orchestration's or a CI repair's, is the owner's.
   */
  it("is automated when the sender does not say", () => {
    expect(submitOrigin()).toBe(UNMARKED_ORIGIN);
    expect(submitOrigin({})).toBe("automated:unmarked");
    expect(submitOrigin({ managed: true })).toBe("automated:orchestration");
    expect(submitOrigin({ ciRepair: {} })).toBe("automated:ci_repair");
  });

  it("is Watchman's when the agent is given other text than the owner typed", () => {
    expect(submitOrigin({ origin: "owner", agentPrompt: "Commit the changes" })).toBe(
      "automated:ui_action",
    );
  });
});

describe("the parts of a turn Watchman sends", () => {
  /**
   * A model switch: the new agent starts with the memory packet and the hand-off in front of
   * the owner's words, and Watchman's instructions and research behind them. One write, and
   * the owner's words are one part of it.
   * FAILS if anything but the owner's own words is marked as the owner's, the owner's words
   * are lost or repeated, or the parts do not join into the text sent.
   */
  it("marks only the owner's words as the owner's", () => {
    const words = "now move it to the new model";
    const packet = withSessionMemory(words, "the session record and its hand-off");
    const headLength = packet.length - words.length;
    const tail = "\n\nWatchman's terminal is available.";
    const research = "\n\nWhat the web says.";
    const text = `${packet}${tail}${research}`;
    const parts = promptParts({
      text,
      origin: "owner",
      words,
      headLength,
      head: "automated:handoff",
      tails: [
        { start: packet.length, origin: "automated:watchman_instructions" },
        { start: packet.length + tail.length, origin: "automated:research" },
      ],
    });
    expect(parts.map((part) => part.origin)).toEqual([
      "automated:handoff",
      "owner",
      "automated:watchman_instructions",
      "automated:research",
    ]);
    expect(parts.map((part) => part.text).join("")).toBe(text);
    expect(parts.filter((part) => part.origin === "owner")).toEqual([
      { origin: "owner", text: words },
    ]);
  });

  it("keeps a template around the owner's words apart from them", () => {
    const words = "add a login page";
    const text = `Plan only. Do not edit files.\n\n${words}\n\nAnswer in steps.`;
    const parts = promptParts({
      text,
      origin: "owner",
      words,
      headLength: 0,
      head: "automated:memory_packet",
      tails: [],
    });
    expect(parts.map((part) => part.origin)).toEqual([
      "automated:prompt_template",
      "owner",
      "automated:prompt_template",
    ]);
    expect(parts[1].text).toBe(words);
  });

  /**
   * FAILS if words the text no longer holds are claimed for the owner anyway.
   */
  it("does not claim words it cannot find", () => {
    const parts = promptParts({
      text: "something else entirely",
      origin: "owner",
      words: "what the owner typed",
      headLength: 0,
      head: "automated:memory_packet",
      tails: [],
    });
    expect(parts).toEqual([{ origin: "automated:unmarked" }]);
  });

  it("is one part, without its text, when one hand wrote it all", () => {
    expect(
      promptParts({
        text: "continue",
        origin: "automated:auto_continue",
        words: "continue",
        headLength: 0,
        head: "automated:memory_packet",
        tails: [],
      }),
    ).toEqual([{ origin: "automated:auto_continue" }]);
    expect(
      promptParts({
        text: "fix the build",
        origin: "owner",
        words: "fix the build",
        headLength: 0,
        head: "automated:memory_packet",
        tails: [],
      }),
    ).toEqual([{ origin: "owner" }]);
  });
});
