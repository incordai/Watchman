// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { parseOAuthLoopbackQuery } from "./wave8Auth";

describe("parseOAuthLoopbackQuery", () => {
  it("accepts a matching oauth=success callback", () => {
    expect(parseOAuthLoopbackQuery("oauth=success&provider=gmail", "gmail")).toEqual({ ok: true });
    expect(parseOAuthLoopbackQuery("oauth=success&provider=github", "github")).toEqual({ ok: true });
    expect(parseOAuthLoopbackQuery("oauth=success&provider=calendar", "calendar")).toEqual({ ok: true });
  });

  it("rejects provider mismatch, provider errors, and empty queries", () => {
    const mismatch = parseOAuthLoopbackQuery("oauth=success&provider=github", "gmail");
    expect(mismatch.ok).toBe(false);

    const err = parseOAuthLoopbackQuery("oauth=error&provider=gmail&reason=access_denied", "gmail");
    expect(err).toEqual({ ok: false, error: "access_denied" });

    const bad = parseOAuthLoopbackQuery("foo=bar", "calendar");
    expect(bad.ok).toBe(false);
  });
});
