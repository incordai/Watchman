// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Attachment, Session } from "../../features/sessions/model/session";
import type { HarnessEvent } from "../../integrations/harness";

/*
 * A turn with a pasted image, through the real send path
 * (useSubmitSession.ts): the image is kept in the conversation's own folder
 * before the agent gets it, and the transcript points at it there, so the
 * saved conversation keeps it. The agent's process and the Tauri commands
 * are stand-ins that record what they were asked.
 */

const sent = vi.hoisted(() => [] as Attachment[][]);
const calls = vi.hoisted(() => [] as { cmd: string; args: Record<string, unknown> }[]);
vi.mock("../../integrations/harness", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../integrations/harness")>();
  return {
    ...real,
    sendHarnessTurn: async (input: { attachments?: Attachment[]; onEvent: (event: HarnessEvent) => void }) => {
      sent.push(input.attachments ?? []);
      await Promise.resolve();
      input.onEvent({ type: "message.completed" } as HarnessEvent);
    },
    isLiveHarness: () => true,
    generateHarnessTitle: () => Promise.resolve(null),
    generateHarnessBranchName: () => Promise.resolve(null),
  };
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    if (cmd === "session_attachment_write")
      return Promise.resolve(`/data/session-files/${String(args.sessionId)}/attachments/1-${String(args.name)}`);
    return Promise.resolve(null);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));
vi.mock("../../features/notifications/model/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/notifications/model/notifications")>()),
  announceSessionFinished: () => Promise.resolve(),
}));
vi.mock("../../features/sessions/model/sessionMemory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/sessions/model/sessionMemory")>()),
  saveSessionTurn: () => Promise.resolve(true),
}));
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => false }));

const { newSession } = await import("../../features/sessions/model/session");
const { applyHarnessEvents } = await import("../../integrations/harness");
const { useSubmitSession } = await import("./useSubmitSession");

const inert = () =>
  new Proxy({}, { get: (_t, key) => (key === "needs" ? () => false : () => undefined) }) as never;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sent.length = 0;
  calls.length = 0;
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("keeps a pasted image in the conversation's folder before the agent gets it", async () => {
  const session = { ...newSession("claude", "~"), title: "Screenshot" } as Session;
  const sessionsRef: MutableRefObject<Session[]> = { current: [session] };
  const queued = new Map<string, HarnessEvent[]>();
  const input = {
    sessionsRef,
    setSessions: (next: Session[] | ((prev: Session[]) => Session[])) => {
      sessionsRef.current = typeof next === "function" ? next(sessionsRef.current) : next;
    },
    activeSessionIdRef: { current: session.id },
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
  await act(async () => root.render(createElement(Driver)));
  const image: Attachment = {
    id: "img",
    name: "image.png",
    mimeType: "image/png",
    kind: "image",
    size: 3,
    data: "cG5n",
  };
  await act(async () => {
    expect(submit!(session.id, "What is wrong here?", [image])).toBe(true);
  });
  for (let i = 0; i < 10; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));

  const keptPath = `/data/session-files/${session.id}/attachments/1-image.png`;
  expect(calls).toContainEqual({
    cmd: "session_attachment_write",
    args: { sessionId: session.id, name: "image.png", data: "cG5n" },
  });
  expect(sent).toHaveLength(1);
  expect(sent[0]![0]).toMatchObject({ id: "img", path: keptPath, data: "cG5n" });
  const user = sessionsRef.current[0]!.blocks.find((block) => block.role === "user");
  expect(user?.attachments?.[0]).toMatchObject({ id: "img", path: keptPath });
});
