// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { isFillerOnly, isVoiceEcho } from "./voiceEcho";

/*
 * What hands-free drops instead of typing (the owner, 2026-11-11): the voice's own words
 * heard back, and a noise the speech model wrote a filler word for.
 */

describe("the voice heard back", () => {
  const said = "I fixed the parser and ran all the tests. They pass on the Mac.";

  it("is a phrase most of whose words the voice said lately", () => {
    expect(isVoiceEcho("fixed the parser and ran all the tests", said, "")).toBe(true);
    expect(isVoiceEcho("They pass on the Mac!", said, "")).toBe(true);
  });

  it("is not the owner's own sentence that shares a few words", () => {
    expect(isVoiceEcho("now update the changelog for the release", said, "")).toBe(false);
    expect(isVoiceEcho("great, now push it", said, "")).toBe(false);
  });

  it("judges one word by the line being said now, not by what was said before", () => {
    expect(isVoiceEcho("parser", said, "the parser is fixed")).toBe(true);
    expect(isVoiceEcho("parser", said, "")).toBe(false);
    expect(isVoiceEcho("yes", said, "the parser is fixed")).toBe(false);
  });

  it("is nothing when the voice said nothing", () => {
    expect(isVoiceEcho("fixed the parser", "", "")).toBe(false);
    expect(isVoiceEcho("", said, said)).toBe(false);
  });
});

describe("a noise written as a word", () => {
  it("is one or two filler words alone", () => {
    for (const noise of ["yeah", "Yeah.", "ha ha", "hmm", "uh", "Mm-hmm", "oh yeah"]) {
      expect(isFillerOnly(noise), noise).toBe(true);
    }
  });

  it("is never an answer or a sentence", () => {
    for (const kept of ["yes", "no", "yeah go ahead and fix it", "okay", "fix it", "yeah yeah yeah"]) {
      expect(isFillerOnly(kept), kept).toBe(false);
    }
  });
});
