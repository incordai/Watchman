// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const said = vi.fn(async (_kind: string, _line: string, _key: string) => undefined);
vi.mock("../../voice/model/notificationSpeech", () => ({
  readNotificationAloud: (kind: string, line: string, key: string) => said(kind, line, key),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => Promise.reject(new Error("no banner"))) }));
vi.mock("../../settings/model/sounds", () => ({ playCue: vi.fn(() => true), loadSoundsEnabled: () => true }));
vi.mock("./notificationProjects", () => ({ knownNotificationProject: () => ({ id: "project" }) }));
const allowed = { value: true };
vi.mock("./notificationPreferences", () => ({ allowsProjectNotification: () => allowed.value }));

import { announceSessionFinished, announceSessionInput } from "./notifications";
import { newSession, type Session } from "../../sessions/model/session";

function chat(patch: Partial<Session> = {}): Session {
  const session = newSession("opencode", "/tmp/a");
  session.title = "Fix the sidebar";
  return { ...session, blocks: [{ id: "u1", role: "user", text: "hello" }], ...patch };
}

const approval = (title: string) => ({
  id: "a1",
  role: "tool" as const,
  text: title,
  tool: { name: "bash", title },
  approval: { requestId: 7 },
});

beforeEach(() => {
  said.mockClear();
  allowed.value = true;
});

describe("spoken session notifications", () => {
  it("say that a session in the background is done", async () => {
    const session = chat();
    await announceSessionFinished(session, false);
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0]![0]).toBe("finished");
    expect(said.mock.calls[0]![1]).toMatch(/Fix the sidebar is done$/);
  });

  it("leave the session on screen to its own reply", async () => {
    await announceSessionFinished(chat(), true);
    expect(said).not.toHaveBeenCalled();
  });

  it("say a background approval's main line", async () => {
    const session = chat({ blocks: [approval("Run npm test")] });
    await announceSessionInput(session, { kind: "approval", requestId: 7 }, false);
    expect(said.mock.calls[0]![0]).toBe("approval");
    expect(said.mock.calls[0]![1]).toMatch(/needs approval to: Run npm test$/);
  });

  it("leave an approval the proxy reviews to the proxy's hand-back", async () => {
    const session = { ...chat({ blocks: [approval("Run npm test")] }), harness: "claude" as const, runtimeMode: "auto" as const };
    await announceSessionInput(session, { kind: "approval", requestId: 7 }, false);
    expect(said).not.toHaveBeenCalled();
  });

  it("say the question in the session on screen", async () => {
    const session = chat({
      pendingQuestion: { requestId: 3, title: "Which branch should I use?", questions: [] },
    });
    await announceSessionInput(session, { kind: "question", requestId: 3 }, true);
    expect(said.mock.calls[0]![0]).toBe("question");
    expect(said.mock.calls[0]![1]).toMatch(/asks: Which branch should I use\?$/);
  });

  it("stay quiet for a project whose notifications are off", async () => {
    allowed.value = false;
    await announceSessionFinished(chat(), false);
    expect(said).not.toHaveBeenCalled();
  });
});
