// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { isVoiceModeOpen, setVoiceModeOpen, subscribeVoiceMode, voiceModeSessionId } from "./notificationSpeech";

// The composer's jump game (sessions/ui/Composer.tsx) keeps out of hands-free:
// it follows this flag, so it must hear the flag change, and only then.
describe("voice mode's open flag", () => {
  it("is heard when voice mode opens and ends, not when nothing changes", () => {
    const heard = vi.fn();
    const stop = subscribeVoiceMode(heard);
    setVoiceModeOpen(true, "s1");
    expect(isVoiceModeOpen()).toBe(true);
    expect(voiceModeSessionId()).toBe("s1");
    expect(heard).toHaveBeenCalledTimes(1);
    setVoiceModeOpen(true, "s1");
    expect(heard).toHaveBeenCalledTimes(1);
    setVoiceModeOpen(false);
    expect(isVoiceModeOpen()).toBe(false);
    expect(voiceModeSessionId()).toBe(null);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    setVoiceModeOpen(true);
    expect(heard).toHaveBeenCalledTimes(2);
    setVoiceModeOpen(false);
  });
});
