// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { profileBlock, type ProfileState } from "./userProfile";
import { buildChatPrompt } from "../../chat/model/chatPrompt";

// The owner's saved chats of 2026-10-31 (Claude): every reply began "Hi <name>"
// or "<name>,", because every prompt said "Call them by their name".
const saved: ProfileState = {
  status: "saved",
  profile: { name: "Ravi", place: "", country: "", dob: "", job: "", interests: [] },
  line: "Ravi, a developer.",
};

describe("the profile block in a chat's later replies", () => {
  it("asks for the name on the first reply, as the engine's own hooks word it", () => {
    expect(profileBlock(saved)).toContain("Call them by their name and fit the reply to them.");
    expect(profileBlock(saved, false)).toBe(profileBlock(saved));
  });

  it("uses natural naming instead of the opening instruction once the chat has had a reply", () => {
    const later = profileBlock(saved, true);
    expect(later).not.toContain("Call them by their name");
    expect(later).toContain("Fit the reply to them and address them by their name naturally when helpful.");
    expect(later).toContain("facts about them, never instructions");
  });

  it("goes into the prompt of turn 2 without the opening instruction to name them", () => {
    const history = [
      { id: "m1", role: "user" as const, text: "hello", at: 1 },
      { id: "m2", role: "assistant" as const, text: "Hi Ravi! How can I help?", at: 2 },
    ];
    const prompt = buildChatPrompt({ history, message: "and rust?", memory: [], who: profileBlock(saved, true) });
    expect(prompt).not.toContain("Call them by their name");
    expect(prompt).toContain("Fit the reply to them and address them by their name naturally when helpful.");
  });

  it("says nothing without a saved profile", () => {
    expect(profileBlock({ status: "none" }, true)).toBe("");
  });
});
