// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { isRepeatLastRequest } from "./readAloud";

describe("zero-token repeat-last voice/chat detection", () => {
  it("matches natural repeat requests including common voice STT variations", () => {
    for (const phrase of [
      "come again",
      "Come again?",
      "can you repeat that",
      "can u repet again",
      "repeat again please",
      "say that again",
      "Sorry, what did you say?",
      "pardon?",
      "read that again",
      "I didn't catch that",
      "phir se bolo",
      "dobara bolo",
    ]) {
      expect(isRepeatLastRequest(phrase), phrase).toBe(true);
    }
  });

  it("never intercepts real questions or coding tasks containing the word repeat", () => {
    for (const prompt of [
      "write a function to repeat a string 5 times",
      "why did that error repeat in production?",
      "can you repeat the benchmark with claude instead?",
      "how do I prevent customers from cancelling repeat orders?",
      "",
    ]) {
      expect(isRepeatLastRequest(prompt), prompt).toBe(false);
    }
  });
});
