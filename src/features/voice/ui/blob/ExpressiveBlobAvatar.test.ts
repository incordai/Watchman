// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  isAskingQuestionText,
  resolveExpressiveMood,
} from "./ExpressiveBlobAvatar";
import { EXPRESSIVE_EMOTIONS } from "./expressiveBlobShaders";

describe("ExpressiveBlobAvatar — all 8 built-in emotions", () => {
  it("defines all 8 sculpted shader emotion presets", () => {
    const ids = EXPRESSIVE_EMOTIONS.map((e) => e.id);
    expect(ids).toEqual([
      "calm",
      "warm",
      "listening",
      "curious",
      "startled",
      "angry",
      "deflated",
      "delighted",
    ]);
  });

  it("maps idle to Calm and Warm (with expressive sculpted face morph=0)", () => {
    expect(
      resolveExpressiveMood({ state: "idle", speaking: false, muted: false, idleWarm: false }),
    ).toEqual({ emotionId: "calm", morphTarget: 0 });
    expect(
      resolveExpressiveMood({ state: "idle", speaking: false, muted: false, idleWarm: true }),
    ).toEqual({ emotionId: "warm", morphTarget: 0 });
  });

  it("maps user speech to Listening when mic is active", () => {
    expect(
      resolveExpressiveMood({ state: "idle", speaking: false, muted: false, userSpeaking: true }),
    ).toEqual({ emotionId: "listening", morphTarget: 0 });
    // Muted mic should never show Listening
    expect(
      resolveExpressiveMood({ state: "idle", speaking: false, muted: true, userSpeaking: true }),
    ).toEqual({ emotionId: "calm", morphTarget: 0 });
  });

  it("maps asking a question / waiting for confirmation to Curious", () => {
    expect(
      resolveExpressiveMood({ state: "idle", speaking: false, muted: false, asking: true }),
    ).toEqual({ emotionId: "curious", morphTarget: 0 });
    expect(
      resolveExpressiveMood({ state: "running", speaking: true, muted: false, asking: true }),
    ).toEqual({ emotionId: "curious", morphTarget: 0 });
    expect(isAskingQuestionText("Should I send that, or clear it?")).toBe(true);
    expect(isAskingQuestionText("Which Codex account do you want to use? Option A: Default")).toBe(true);
    expect(isAskingQuestionText("Switched to Memory in Watchman.")).toBe(false);
  });

  it("maps looking up / processing info to Delighted, and slow processing to Angry", () => {
    expect(
      resolveExpressiveMood({ state: "thinking", speaking: false, muted: false }),
    ).toEqual({ emotionId: "delighted", morphTarget: 0 });
    expect(
      resolveExpressiveMood({ state: "writing", speaking: false, muted: false }),
    ).toEqual({ emotionId: "delighted", morphTarget: 0 });
    expect(
      resolveExpressiveMood({ state: "thinking", speaking: false, muted: false, slow: true }),
    ).toEqual({ emotionId: "angry", morphTarget: 0 });
  });

  it("maps interrupt / blocked / abrupt wake to Startled", () => {
    expect(
      resolveExpressiveMood({ state: "blocked", speaking: false, muted: false }),
    ).toEqual({ emotionId: "startled", morphTarget: 0 });
    expect(
      resolveExpressiveMood({ state: "idle", speaking: false, muted: false, startled: true }),
    ).toEqual({ emotionId: "startled", morphTarget: 0 });
  });

  it("maps long idle to Deflated and preserves explicit Air Menu emotion/morph overrides", () => {
    expect(
      resolveExpressiveMood({ state: "idle", speaking: false, muted: false, longIdle: true }),
    ).toEqual({ emotionId: "deflated", morphTarget: 0 });
    expect(
      resolveExpressiveMood({
        state: "idle",
        speaking: false,
        muted: false,
        emotion: "delighted",
        morph: 1.0,
      }),
    ).toEqual({ emotionId: "delighted", morphTarget: 1.0 });
  });
});
