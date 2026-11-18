// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { STOPPED_STATUS, voiceModeView } from "../model/voiceMode";
import { MicStoppedMark } from "./MicStoppedMark";

describe("the stopped microphone shows", () => {
  it("a red circle, from the app's red, over its button", () => {
    const html = renderToStaticMarkup(createElement(MicStoppedMark));
    expect(html).toContain("data-mic-stopped");
    expect(html).toContain("border-red-500");
    expect(html).toContain("rounded-full");
    expect(html).toContain("pointer-events-none");
  });

  const inputs = { muted: false, dictation: "listening" as const, busy: false, preparing: false, speaking: false, interrupted: false, error: null };

  it("tells apart normal, stopped and off", () => {
    expect(voiceModeView(inputs).status).toBe("Listening");
    expect(voiceModeView({ ...inputs, stopped: true }).status).toBe(STOPPED_STATUS);
    expect(voiceModeView({ ...inputs, muted: true }).status).toBe("Muted");
  });

  it("says where the words go in chat mode", () => {
    expect(voiceModeView({ ...inputs, chat: true }).status).toMatch(/btw/);
    expect(voiceModeView({ ...inputs, chat: true, busy: true }).status).toMatch(/btw/);
  });

  it("still says the character is speaking while stopped", () => {
    expect(voiceModeView({ ...inputs, stopped: true, speaking: true }).status).toMatch(/Speaking/);
  });
});
