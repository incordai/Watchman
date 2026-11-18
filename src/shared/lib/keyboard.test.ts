// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { isImeComposition } from "./keyboard";

function keyEvent(
  overrides: Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">> = {},
): Pick<KeyboardEvent, "isComposing" | "keyCode"> {
  return {
    isComposing: false,
    keyCode: 13,
    ...overrides,
  };
}

describe("isImeComposition", () => {
  it("detects an active IME composition", () => {
    expect(isImeComposition(keyEvent({ isComposing: true }))).toBe(true);
  });

  it("detects the legacy IME key code used by WebKit", () => {
    expect(isImeComposition(keyEvent({ keyCode: 229 }))).toBe(true);
  });

  it("leaves ordinary keyboard events alone", () => {
    expect(isImeComposition(keyEvent())).toBe(false);
  });
});
