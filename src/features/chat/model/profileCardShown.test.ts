// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The name card on the Chat page (profileCardShown.ts): on a new chat only, gone once chatting starts.
import { describe, expect, it } from "vitest";

import { profileCardShown } from "./profileCardShown";

describe("profileCardShown", () => {
  it("shows on a new chat when no name is saved", () => {
    expect(profileCardShown("none", false, 0)).toBe(true);
  });

  it("goes away as soon as the owner has started chatting", () => {
    expect(profileCardShown("none", false, 1)).toBe(false);
    expect(profileCardShown("none", false, 12)).toBe(false);
  });

  it("stays away once closed, or once a profile is saved", () => {
    expect(profileCardShown("none", true, 0)).toBe(false);
    expect(profileCardShown("saved", false, 0)).toBe(false);
  });

  it("never shows on Design or non-chat scopes", () => {
    expect(profileCardShown("none", false, 0, "design")).toBe(false);
    expect(profileCardShown("none", false, 0, "agent:1")).toBe(false);
  });
});
