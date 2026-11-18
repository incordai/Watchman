// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import {
  isWebClient,
  markWebClient,
  requestSignIn,
  resetWebMode,
  signInRequest,
} from "./mode";

afterEach(resetWebMode);

describe("web client mode", () => {
  it("is the desktop window until the bridge marks it", () => {
    expect(isWebClient()).toBe(false);
    markWebClient();
    expect(isWebClient()).toBe(true);
  });

  it("holds a sign-in until a token is provided, then lets it go", async () => {
    expect(signInRequest()).toBeNull();
    const token = requestSignIn("That token was refused.");
    const pending = signInRequest();
    expect(pending?.message).toBe("That token was refused.");

    pending?.provide("wmd_abc");
    await expect(token).resolves.toBe("wmd_abc");
    expect(signInRequest()).toBeNull();
  });
});
