// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  HEARTBEAT_TIMEOUT_DEFAULT,
  parseHeartbeatTimeout,
  retriesLabel,
  secondsLabel,
} from "./heartbeatTimeout";

describe("heartbeatTimeout", () => {
  it("parses valid engine payload and trims fallback model", () => {
    expect(
      parseHeartbeatTimeout({
        settings: {
          idle_timeout_secs: 240,
          extend_secs: 180,
          retries: 2,
          fallback_model: "  gemini-4-carbon  ",
        },
      }),
    ).toEqual({
      idleTimeoutSecs: 240,
      extendSecs: 180,
      retries: 2,
      fallbackModel: "gemini-4-carbon",
    });
  });

  it("falls back to safe defaults and clamps out-of-range values", () => {
    expect(parseHeartbeatTimeout({})).toEqual(HEARTBEAT_TIMEOUT_DEFAULT);
    expect(
      parseHeartbeatTimeout({
        settings: { idle_timeout_secs: 5, extend_secs: 99999, retries: 99, fallback_model: "" },
      }),
    ).toEqual({
      idleTimeoutSecs: 30,
      extendSecs: 1800,
      retries: 5,
      fallbackModel: "",
    });
  });

  it("formats human-readable labels", () => {
    expect(secondsLabel(45)).toBe("45s");
    expect(secondsLabel(60)).toBe("1 minute");
    expect(secondsLabel(300)).toBe("5 minutes");
    expect(retriesLabel(0)).toBe("0 (no retry)");
    expect(retriesLabel(1)).toBe("1 (2 attempts)");
  });
});
