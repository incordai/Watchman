// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  CHAT_REPLY_TOKEN_STOPS,
  DEFAULT_INCODE_TOKEN_LIMITS,
  formatCliFoldStop,
  formatKeepTurnsStop,
  formatStepsStop,
  formatTokenStop,
  REPLY_TOKEN_STOPS,
  stopIndexFor,
} from "./incodeTokenLimits";

describe("incodeTokenLimits", () => {
  it("defaults coding replies to Max (0) and Chat replies to 30K", () => {
    expect(DEFAULT_INCODE_TOKEN_LIMITS.maxTokens).toBe(0);
    expect(DEFAULT_INCODE_TOKEN_LIMITS.subMaxTokens).toBe(0);
    expect(DEFAULT_INCODE_TOKEN_LIMITS.chatMaxTokens).toBe(30_000);
    expect(stopIndexFor(REPLY_TOKEN_STOPS, DEFAULT_INCODE_TOKEN_LIMITS.maxTokens)).toBe(REPLY_TOKEN_STOPS.length - 1);
    expect(CHAT_REPLY_TOKEN_STOPS[stopIndexFor(CHAT_REPLY_TOKEN_STOPS, DEFAULT_INCODE_TOKEN_LIMITS.chatMaxTokens)]).toBe(30_000);
  });

  it("formats zero stops concisely as Max so slider labels never overflow", () => {
    expect(formatTokenStop(0)).toBe("Max");
    expect(formatTokenStop(30_000)).toBe("30K");
    expect(formatTokenStop(1_000_000)).toBe("1M");
    expect(formatStepsStop(0)).toBe("Max");
    expect(formatKeepTurnsStop(0)).toBe("Max");
    expect(formatCliFoldStop(0)).toBe("Max");
  });
});
