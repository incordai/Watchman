// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import {
  claimInlineSession,
  claimInlineTokens,
  isSessionClaimedInline,
  isTokenClaimedInline,
  releaseInlineSession,
  releaseInlineTokens,
  resetInlineClaimsForTests,
} from "./inlineCardClaims";

afterEach(() => {
  resetInlineClaimsForTests();
});

describe("inlineCardClaims", () => {
  it("tracks inline token claims per owner and releases cleanly on unmount", () => {
    expect(isTokenClaimedInline("tok-1")).toBe(false);
    claimInlineTokens("proxy:proj", ["tok-1", "tok-2"]);
    expect(isTokenClaimedInline("tok-1")).toBe(true);
    expect(isTokenClaimedInline("tok-2")).toBe(true);
    expect(isTokenClaimedInline("tok-3")).toBe(false);

    claimInlineTokens("proxy:proj", ["tok-2"]);
    expect(isTokenClaimedInline("tok-1")).toBe(false);
    expect(isTokenClaimedInline("tok-2")).toBe(true);

    releaseInlineTokens("proxy:proj");
    expect(isTokenClaimedInline("tok-2")).toBe(false);
  });

  it("tracks open desktop session claims so floating popups do not duplicate inline terminal cards", () => {
    expect(isSessionClaimedInline("s1")).toBe(false);
    claimInlineSession("pane:s1", "s1");
    expect(isSessionClaimedInline("s1")).toBe(true);
    expect(isSessionClaimedInline("s2")).toBe(false);

    releaseInlineSession("pane:s1");
    expect(isSessionClaimedInline("s1")).toBe(false);
  });
});
