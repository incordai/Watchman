// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { insertSpoken, notePhrase } from "./noteDictation";

describe("speaking into a note (the owner, 2026-11-02)", () => {
  it("types what was said, but nothing for a lone send word: a note has nothing to send", () => {
    expect(notePhrase(" Buy milk on Monday. ")).toBe("Buy milk on Monday.");
    expect(notePhrase("Send.")).toBe("");
    expect(notePhrase("Go.")).toBe("");
    // A sentence ending in a send word is a sentence: typed whole.
    expect(notePhrase("Remember to send the invoice.")).toBe("Remember to send the invoice.");
  });

  it("types at the cursor, with a space between it and a word next to it, the cursor after it", () => {
    expect(insertSpoken("", 0, 0, "Hello.")).toEqual({ value: "Hello.", cursor: 6 });
    expect(insertSpoken("First.", 6, 6, "Second.")).toEqual({ value: "First. Second.", cursor: 14 });
    expect(insertSpoken("First. ", 7, 7, "Second.")).toEqual({ value: "First. Second.", cursor: 14 });
    expect(insertSpoken("ab", 1, 1, "X")).toEqual({ value: "a X b", cursor: 3 });
    // A selection is replaced by what was said.
    expect(insertSpoken("keep OLD keep", 5, 8, "new")).toEqual({ value: "keep new keep", cursor: 8 });
  });
});
