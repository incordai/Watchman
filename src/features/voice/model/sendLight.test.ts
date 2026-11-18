// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { SEND_LIGHT_LABEL, sendLight } from "./sendLight";

/*
 * WHETHER A SPOKEN "SEND"/"GO" SENDS RIGHT NOW (the owner, 2026-11-17): green while the AI is
 * not speaking, red while its voice plays (the send is held until it stops), red and queued once
 * a send word was heard meanwhile, and the normal look when the microphone is off.
 */
describe("the send light", () => {
  const on = { on: true, voiceTalking: false, sendQueued: false };

  it("is green while listening and the AI is not speaking: a send word sends now", () => {
    expect(sendLight(on)).toBe("ready");
  });

  it("is red while the AI speaks: a send word waits for it to stop", () => {
    expect(sendLight({ ...on, voiceTalking: true })).toBe("wait");
    expect(SEND_LIGHT_LABEL.wait).toBe("AI is speaking — wait to send");
  });

  it("says a send word heard while the AI spoke is queued, until it goes", () => {
    expect(sendLight({ ...on, voiceTalking: true, sendQueued: true })).toBe("queued");
    expect(SEND_LIGHT_LABEL.queued).toBe("Will send when the AI stops");
  });

  it("is off when not listening, or stopped (nothing is written then, so nothing sends)", () => {
    expect(sendLight({ ...on, on: false })).toBe("off");
    expect(sendLight({ ...on, on: false, voiceTalking: true, sendQueued: true })).toBe("off");
    expect(sendLight({ ...on, stopped: true, voiceTalking: true })).toBe("off");
  });
});
