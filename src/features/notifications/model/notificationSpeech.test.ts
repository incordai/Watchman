// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const said = vi.fn(async (_kind: string, _line: string, _key: string) => undefined);
const decided = vi.fn(
  async (_kind: string, _line: string, _key: string, _offer: { key: string; answer: (decision: "allow" | "deny") => boolean } | null) =>
    undefined,
);
const proxyLine = vi.fn(async (_key: string) => undefined);
const voiceMode = { open: false, session: null as string | null };
vi.mock("../../voice/model/notificationSpeech", () => ({
  readNotificationAloud: (kind: string, line: string, key: string) => said(kind, line, key),
  readDecisionAloud: (kind: string, line: string, key: string, offer: Parameters<typeof decided>[3]) => decided(kind, line, key, offer),
  sayProxyHandling: (key: string) => proxyLine(key),
  isVoiceModeOpen: () => voiceMode.open,
  voiceModeSessionId: () => voiceMode.session,
}));
const answered = vi.fn();
vi.mock("../../voice/model/voiceDecisions", () => ({
  approvalDecision: (sessionId: string, requestId: number) => ({
    key: `approval:${sessionId}:${requestId}`,
    answer: (decision: string) => {
      answered(sessionId, requestId, decision);
      return true;
    },
  }),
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
  decided.mockClear();
  proxyLine.mockClear();
  answered.mockClear();
  allowed.value = true;
  voiceMode.open = false;
  voiceMode.session = null;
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

  // SPEC CHANGED, 2026-11-23: an approval goes through `readDecisionAloud` with the offer a spoken "approve" answers;
  // outside voice mode that is the same notice `readNotificationAloud` says (voice/model/voiceModeNotices.test.ts).
  it("say a background approval's main line", async () => {
    const session = chat({ blocks: [approval("Run npm test")] });
    await announceSessionInput(session, { kind: "approval", requestId: 7 }, false);
    expect(decided.mock.calls[0]![0]).toBe("approval");
    expect(decided.mock.calls[0]![1]).toMatch(/needs approval to: Run npm test$/);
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

/*
 * HANDS-FREE VOICE HEARS THE RUN (the owner's Mac, 2026-11-23): during an orchestration run with voice mode open, workers'
 * approvals were logged `outcome=speech_off` and nothing was said.
 */
describe("spoken session notifications in hands-free voice mode", () => {
  // Fails if a worker's approval in voice mode is not read with an offer the owner can answer by voice.
  it("read a worker's approval as a decision the owner can answer by voice", async () => {
    voiceMode.open = true;
    voiceMode.session = "lead";
    const session = chat({ blocks: [approval("Run npm test")] });
    await announceSessionInput(session, { kind: "approval", requestId: 7 }, false);
    expect(said).not.toHaveBeenCalled();
    expect(decided).toHaveBeenCalledTimes(1);
    const [kind, line, key, offer] = decided.mock.calls[0]!;
    expect(kind).toBe("approval");
    expect(line).toMatch(/needs approval to: Run npm test$/);
    expect(offer?.key).toBe(key);
    offer!.answer("deny");
    expect(answered).toHaveBeenCalledWith(session.id, 7, "deny");
  });

  it("give an approval the proxy reviews the proxy's one short line", async () => {
    voiceMode.open = true;
    voiceMode.session = "lead";
    const session = { ...chat({ blocks: [approval("Run npm test")] }), harness: "claude" as const, runtimeMode: "auto" as const };
    await announceSessionInput(session, { kind: "approval", requestId: 7 }, false);
    expect(proxyLine).toHaveBeenCalledTimes(1);
    expect(decided).not.toHaveBeenCalled();
    expect(said).not.toHaveBeenCalled();
  });

  it("leave voice mode's own session to its own line, so nothing is said twice", async () => {
    const session = chat({ blocks: [approval("Run npm test")] });
    voiceMode.open = true;
    voiceMode.session = session.id;
    await announceSessionInput(session, { kind: "approval", requestId: 7 }, false);
    await announceSessionFinished(session, false);
    expect(said).not.toHaveBeenCalled();
    expect(decided).not.toHaveBeenCalled();
  });
});
