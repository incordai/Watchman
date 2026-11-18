// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { persistFingerprint } from "../../features/sessions/data/sessionStore";
import { newSession, type Session } from "../../features/sessions/model/session";
import { desktopCopyToShow } from "./desktopSessions";

// The owner, 2026-11-03: "the phone does not clear approval popups already
// approved on the desktop". The phone kept its copy while it waited on input,
// so the desktop's answer never reached it and the card stayed.
const question = { requestId: "q-1", title: "Which file?", questions: [{ prompt: "Which file?" }] };

function waiting(): Session {
  return { ...newSession("claude", "/work/app"), id: "s-1", pendingQuestion: question } as unknown as Session;
}

describe("a question answered on the desktop", () => {
  it("is cleared on the phone: the phone takes the desktop's copy that waits on nothing", () => {
    const phone = waiting();
    const stored = { ...phone, pendingQuestion: undefined, title: "answered" } as unknown as Session;
    expect(
      desktopCopyToShow({ before: phone, current: phone, stored, savedFingerprint: persistFingerprint(phone), saving: false }),
    ).toBe(stored);
  });

  it("is kept while the desktop's copy still waits on it, so the phone can still answer", () => {
    const phone = waiting();
    const stored = { ...phone, title: "still waiting" } as unknown as Session;
    expect(
      desktopCopyToShow({ before: phone, current: phone, stored, savedFingerprint: persistFingerprint(phone), saving: false }),
    ).toBeNull();
  });

  it("is kept when the phone holds something unsaved or is saving", () => {
    const phone = waiting();
    const stored = { ...phone, pendingQuestion: undefined } as unknown as Session;
    expect(desktopCopyToShow({ before: phone, current: phone, stored, savedFingerprint: "older", saving: false })).toBeNull();
    expect(
      desktopCopyToShow({ before: phone, current: phone, stored, savedFingerprint: persistFingerprint(phone), saving: true }),
    ).toBeNull();
  });
});
