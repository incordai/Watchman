// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Each branch of an approval's or question's announcement writes its line to
// Watchman's own log (`announceLog.ts`), so a silent approval names its cause.

const lines = vi.hoisted(() => [] as { event: string; detail: string }[]);
const cues = vi.hoisted(() => [] as string[]);
const state = vi.hoisted(() => ({
  project: true as boolean,
  allowed: true,
  speak: false,
  cue: true,
  proxy: false,
  audio: { state: "running" } as { state: string } | { error: string },
}));

vi.mock("../../../shared/appLog", () => ({
  appLog: (event: string, detail = "") => lines.push({ event, detail }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => (command === "notification_permission" ? "granted" : undefined)),
}));
vi.mock("./notificationProjects", () => ({
  knownNotificationProject: () => (state.project ? { id: "p-1", path: "D:/Projects/watchman" } : undefined),
}));
vi.mock("./notificationPreferences", () => ({
  allowsProjectNotification: () => state.allowed,
}));
vi.mock("../../voice/model/voicePreferences", () => ({
  loadVoicePreferences: () => ({ notifySpeak: state.speak }),
}));
vi.mock("../../voice/model/notificationSpeech", () => ({
  readNotificationAloud: vi.fn(async () => undefined),
  readDecisionAloud: vi.fn(async () => undefined),
  sayProxyHandling: vi.fn(async () => undefined),
  isVoiceModeOpen: () => false,
  voiceModeSessionId: () => null,
}));
vi.mock("../../memory/model/proxyReview", () => ({
  usesProxyReview: () => state.proxy,
}));
vi.mock("../../settings/model/sounds", () => ({
  loadSoundsEnabled: () => true,
  playCue: (cue: string) => {
    cues.push(cue);
    return state.cue;
  },
  cueAudioState: async () => state.audio,
}));

const { invoke } = await import("@tauri-apps/api/core");
const {
  announceApprovalHandedBack,
  announceSessionInput,
  logInputDecision,
  probeNotificationPermission,
  saveNotificationsEnabled,
  setOnFloatingBar,
  setWindowFocused,
} = await import("./notifications");
const { newSession } = await import("../../sessions/model/session");

const session = (patch: Record<string, unknown> = {}) => ({
  ...newSession("claude", "D:/Projects/watchman"),
  id: "s-1",
  title: "Rebrand",
  ...patch,
});
const approval = { kind: "approval" as const, requestId: 7 };

/** The outcomes logged for request 7, in order. */
const outcomes = () =>
  lines.filter((l) => l.event === "notify.input").map((l) => /outcome=(\S+)/.exec(l.detail)![1]);

const cuesPlayed = () => [...cues];
const bannersSent = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "show_notification").length;

beforeEach(() => {
  lines.length = 0;
  cues.length = 0;
  Object.assign(state, { project: true, allowed: true, speak: false, cue: true, proxy: false, audio: { state: "running" } });
  saveNotificationsEnabled(false);
  setOnFloatingBar(false);
  setWindowFocused(true);
});
afterEach(() => vi.clearAllMocks());

describe("an approval's announcement, in the app log", () => {
  it("names the Inbox's own ask", async () => {
    await announceSessionInput(session({ inboxAsk: { id: "ask" } }), approval, false);
    expect(outcomes()).toEqual(["inbox_ask"]);
  });

  it("names a folder that is not a known project", async () => {
    state.project = false;
    await announceSessionInput(session(), approval, false);
    expect(outcomes()).toEqual(["project_unknown"]);
  });

  it("names speech skipped for the session on screen, and the cue played", async () => {
    await announceSessionInput(session(), approval, true);
    expect(outcomes()).toEqual(["speech_on_screen", "cue_played"]);
  });

  it("names speech turned off, and a cue refused", async () => {
    state.cue = false;
    await announceSessionInput(session(), approval, false);
    expect(outcomes()).toEqual(["speech_off", "cue_refused"]);
  });

  it("names a project whose rule mutes it", async () => {
    state.allowed = false;
    state.cue = false;
    await announceSessionInput(session(), approval, false);
    expect(outcomes()).toEqual(["speech_project_muted", "cue_refused"]);
  });

  // Finding 19, changed deliberately: this expected "cue_played" too, which is the
  // defect. An Auto session's tool calls dinged with nothing asked of the owner.
  it("names an approval the proxy reviews first, and stays silent while it decides", async () => {
    state.proxy = true;
    await announceSessionInput(session(), approval, false);
    expect(outcomes()).toEqual(["speech_proxy_review", "proxy_deciding"]);
    expect(cuesPlayed()).toEqual([]);
  });

  it("plays the cue when the proxy hands the approval back, once", async () => {
    state.proxy = true;
    await announceApprovalHandedBack(session(), 71, false);
    await announceApprovalHandedBack(session(), 71, false);
    expect(outcomes()).toEqual(["speech_proxy_hand_back", "cue_played"]);
    expect(cuesPlayed()).toEqual(["inputRequested"]);
  });

  it("sends a banner only once the proxy hands it back", async () => {
    state.proxy = true;
    await probeNotificationPermission();
    saveNotificationsEnabled(true);
    setWindowFocused(false);
    await announceSessionInput(session(), approval, false);
    expect(bannersSent()).toBe(0);
    await announceApprovalHandedBack(session(), 72, false);
    expect(bannersSent()).toBe(1);
  });

  it("still sounds for a question in a session the proxy reviews: only the owner answers those", async () => {
    state.proxy = true;
    await announceSessionInput(session(), { kind: "question", requestId: 7 }, false);
    expect(cuesPlayed()).toEqual(["inputRequested"]);
  });

  it("names speech handed to the speaker", async () => {
    state.speak = true;
    await announceSessionInput(session(), { kind: "question", requestId: 7 }, false);
    expect(outcomes()).toEqual(["spoke", "cue_played"]);
  });

  // The owner, 2026-11-04: approvals made no sound. A banner's sound is the OS's to
  // play, and the cue that was skipped for it was the only one Watchman controls.
  it("plays the cue for a waiting agent even when a banner went out", async () => {
    await probeNotificationPermission();
    saveNotificationsEnabled(true);
    setWindowFocused(false);
    await announceSessionInput(session(), approval, false);
    expect(outcomes()).toEqual(["speech_off", "cue_played"]);
  });

  it("on the floating bar, says whether the hidden window's audio could run", async () => {
    setWindowFocused(false);
    setOnFloatingBar(true);
    state.audio = { error: "NotAllowedError" };
    await announceSessionInput(session(), approval, false);
    expect(outcomes()).toEqual(["speech_off", "cue_played"]);
    expect(lines.find((l) => l.event === "notify.cue_audio")?.detail).toBe("request=7 kind=approval error=NotAllowedError");
  });

  it("records the request, the window and the settings, and no text or path but the project's name", async () => {
    setWindowFocused(false);
    setOnFloatingBar(true);
    await announceSessionInput(session(), approval, false);
    expect(lines[0]!.detail).toBe(
      "request=7 kind=approval outcome=speech_off project=watchman visible=0 focused=0 bar=1 hidden=0 banners=0 sound=1 speak=0",
    );
    expect(lines.map((l) => l.detail).join(" ")).not.toMatch(/Rebrand|D:\//);
  });

  it("names a request queued for its announcement, and one waiting behind another of its session", () => {
    logInputDecision(session(), approval, false, "queued");
    logInputDecision(session(), { kind: "question", requestId: 8 }, false, "coalesced");
    expect(outcomes()).toEqual(["queued", "coalesced"]);
  });
});
