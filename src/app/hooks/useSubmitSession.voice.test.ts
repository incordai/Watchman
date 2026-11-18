// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../features/sessions/model/session";
import type { HarnessEvent } from "../../integrations/harness";

/*
 * THE OWNER'S BUG (localtest85, 2026-10-30): in hands-free voice mode with the
 * microphone muted, a coding agent's reply (an Incode session) was not spoken.
 * Mute is the microphone only: replies are still spoken. Muted, the owner is
 * free to leave the agent's page while it works, and only the session on
 * screen spoke (useSubmitSession.ts), so the reply never reached the voice.
 * Now voice mode's own session speaks wherever the owner is. This drives the real
 * path end to end — the real VoiceButton opened and muted from its panel, the
 * real session send (useSubmitSession.ts) with an agent streaming its reply,
 * the real readAloud.ts and spokenReply.ts — and stops only at the edges: the
 * agent's process (sendHarnessTurn) and the audio (speech.ts `speak`).
 */

const REPLY = "I fixed the login bug in auth.ts and all the tests pass now. Do you want me to open a pull request?";

const said = vi.hoisted(() => [] as string[]);
vi.mock("../../features/voice/model/speech", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../features/voice/model/speech")>();
  return {
    ...real,
    speak: (text: string) => {
      said.push(text);
      return Promise.resolve();
    },
    playPrepared: () => Promise.resolve(),
  };
});
vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    // The agent: streams its reply and ends the turn, as an ACP agent does.
    sendHarnessTurn: async (input: { onEvent: (event: HarnessEvent) => void }) => {
      await Promise.resolve();
      input.onEvent({ type: "message.delta", text: REPLY } as HarnessEvent);
      input.onEvent({ type: "message.completed" } as HarnessEvent);
    },
    isLiveHarness: () => true,
    generateHarnessTitle: () => Promise.resolve(""),
    generateHarnessBranchName: () => Promise.resolve(""),
  };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));
vi.mock("../../features/notifications/model/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/notifications/model/notifications")>()),
  announceSessionFinished: () => Promise.resolve(),
}));
vi.mock("../../features/sessions/model/sessionMemory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/sessions/model/sessionMemory")>()),
  saveSessionTurn: () => Promise.resolve(true),
}));
// The voice engine is up and the microphone is a stand-in.
vi.mock("../../features/voice/model/voiceEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../features/voice/model/voiceEngine")>();
  return {
    ...real,
    fetchVoiceStatus: () => Promise.resolve(real.parseVoiceStatus({ available: true, loaded: true, served_by: "local" })),
  };
});
vi.mock("../../platform/tauri/serving", () => ({
  unlessServing: (start: () => (() => void) | void) => start() ?? (() => undefined),
}));
vi.mock("../../features/voice/model/dictation", () => ({
  Dictation: class {
    start() {}
    stop() {}
    abort() {}
    setCommandsOnly() {}
  },
  spokenSend: (text: string) => ({ text, send: false }),
}));
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => false }));

const { newSession } = await import("../../features/sessions/model/session");
const { applyHarnessEvents } = await import("../../integrations/harness");
const { useSubmitSession } = await import("./useSubmitSession");
const { VoiceButton } = await import("../../features/voice/ui/VoiceButton");
const { resetVoiceStatusForTests } = await import("../../features/voice/ui/useVoiceStatus");
const { readReplyAloud, setVoiceModeOpen } = await import("../../features/voice/model/readAloud");

/** Anything with methods that answers "no" and does nothing: the memory priming, say. */
const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  said.length = 0;
  localStorage.clear();
  resetVoiceStatusForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  setVoiceModeOpen(false);
  resetVoiceStatusForTests();
  vi.unstubAllGlobals();
});

const settle = async (ms = 20) => {
  for (let i = 0; i < 10; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
};

/**
 * The real voice button of `sessionId`'s chat box (none: the Chat page's), its
 * voice mode opened from the waves, and its microphone muted (or not) from the panel.
 */
async function openVoiceMode(muted: boolean, sessionId?: string) {
  await act(async () =>
    root.render(createElement(VoiceButton, { onText: () => undefined, onSend: () => undefined, sessionId })),
  );
  await settle();
  const waves = host.querySelector<HTMLButtonElement>('button[aria-pressed][aria-label^="Hands-free"]')!;
  await act(async () => waves.click());
  await settle();
  const mute = document.querySelector<HTMLButtonElement>('[data-voice-bar] button[aria-label="Mute the microphone"]');
  expect(mute).not.toBeNull();
  if (muted) {
    await act(async () => mute!.click());
    await settle();
    expect(document.querySelector('[data-voice-bar] button[aria-label="Unmute the microphone"]')).not.toBeNull();
  }
}

const agentSession = (harness: Session["harness"]) => ({ ...newSession(harness, "~"), title: "Login bug" }) as Session;

/**
 * The real session send, for one coding-agent session; `onScreen` is the
 * session in front (App.tsx's active session), else the owner is elsewhere.
 */
async function runAgentTurn(session: Session, onScreen: boolean) {
  const sessionsRef: MutableRefObject<Session[]> = { current: [session] };
  const queued = new Map<string, HarnessEvent[]>();
  const input = {
    sessionsRef,
    setSessions: (next: Session[] | ((prev: Session[]) => Session[])) => {
      sessionsRef.current = typeof next === "function" ? next(sessionsRef.current) : next;
    },
    activeSessionIdRef: { current: onScreen ? session.id : "another-session" },
    agentResumes: { current: inert() },
    deadAgentResume: { current: () => undefined },
    turnGen: { current: new Map<string, number>() },
    memoryPrimed: { current: inert() },
    toolsPrimed: { current: inert() },
    handoffWrites: { current: new Map() },
    editedResends: { isActive: () => false, start: () => undefined, finish: () => undefined },
    projectLocationSyncs: { current: new Map() },
    removingSessionIds: { current: new Set<string>() },
    removingWorktreePaths: { current: new Set<string>() },
    switchingWorktrees: { current: new Map() },
    workspacePins: { current: new Map() },
    submitAfterProjectSyncRef: { current: () => false },
    workspaceNavigation: { isSwitching: () => false },
    enqueueHarnessEvent: (id: string, event: HarnessEvent) => {
      const list = queued.get(id) ?? [];
      list.push(event);
      queued.set(id, list);
    },
    flushHarnessEvents: () => {
      if (queued.size === 0) return;
      const batches = new Map(queued);
      queued.clear();
      sessionsRef.current = sessionsRef.current.map((s) => {
        const events = batches.get(s.id);
        return events ? applyHarnessEvents(s, events) : s;
      });
    },
    dismissNoticesForContinuedSession: () => undefined,
    applyProjectLocationChange: () => Promise.resolve(),
  };
  let submit: ReturnType<typeof useSubmitSession> | null = null;
  function Driver() {
    submit = useSubmitSession(input as never);
    return null;
  }
  const driverHost = document.createElement("div");
  document.body.append(driverHost);
  const driverRoot = createRoot(driverHost);
  await act(async () => driverRoot.render(createElement(Driver)));
  await act(async () => {
    expect(submit!(session.id, "Fix the login bug")).toBe(true);
  });
  await settle(30);
  act(() => driverRoot.unmount());
  return sessionsRef.current[0]!;
}

const replied = (session: Session) => session.blocks.some((b) => b.role === "assistant" && b.text.includes("login bug"));

describe("a coding agent's reply in voice mode", () => {
  for (const muted of [false, true]) {
    for (const harness of ["incode", "claude"] as const) {
      const mic = muted ? "muted" : "on";

      it(`${harness}, microphone ${mic}, its session on screen: the reply is spoken`, async () => {
        const session = agentSession(harness);
        await openVoiceMode(muted, session.id);
        const finished = await runAgentTurn(session, true);
        expect(replied(finished)).toBe(true);
        // What the agent said, as it said it (a short reply is not summarized).
        expect(said).toContain(REPLY);
      });

      // The owner's case: voice mode on the agent's session, the microphone
      // muted, off on another page or session while the agent works.
      it(`${harness}, microphone ${mic}, the owner on another page: voice mode's session still speaks`, async () => {
        const session = agentSession(harness);
        await openVoiceMode(muted, session.id);
        const finished = await runAgentTurn(session, false);
        expect(replied(finished)).toBe(true);
        expect(said).toContain(REPLY);
      });
    }

    it(`microphone ${muted ? "muted" : "on"}: another session finishing in the background stays quiet`, async () => {
      await openVoiceMode(muted, "the-voice-session");
      const finished = await runAgentTurn(agentSession("incode"), false);
      expect(replied(finished)).toBe(true);
      expect(said).not.toContain(REPLY);
    });
  }
});

describe("a Chat reply in voice mode", () => {
  for (const muted of [false, true]) {
    it(`microphone ${muted ? "muted" : "on"}: the reply is spoken`, async () => {
      await openVoiceMode(muted);
      // ChatPage.tsx hands its answer over through the same call.
      await readReplyAloud({ reply: REPLY, harness: "claude", cwd: "~" });
      expect(said).toContain(REPLY);
    });
  }
});
