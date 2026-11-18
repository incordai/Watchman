// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { miniNoteChars } from "./aboutYouModels";

describe("how much of a note Incord Mini reads at once", () => {
  it("fits the prompt limit, for the worst text, and never below a few sentences", () => {
    // 4,096 tokens on the GPU, less the instructions, at 1.3 characters a token.
    expect(miniNoteChars(4_096)).toBe(Math.floor((4_096 - 450) * 1.3));
    expect(miniNoteChars(1_024)).toBe(Math.floor((1_024 - 450) * 1.3));
    expect(miniNoteChars(300)).toBe(400);
    expect(miniNoteChars(4_096)).toBeGreaterThan(miniNoteChars(1_024));
  });
});
