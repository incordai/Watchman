// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../features/sessions/model/session";

/*
 * THE STOP BUTTON HOLDS THE ROADMAP (the owner, 2026-11-13: the agent goes on until the roadmap is done, unless
 * the owner stops it). Every way to stop a chat (the button, "Stop all" in the choice, Escape) is `onStop` in
 * `useTurnControls.ts`; it tells the engine to hold the project's roadmap. A worker stopped on its own and an
 * orchestration's own stop do not. The engine is the one edge stubbed.
 */

const asked = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("../../features/memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/memory/model/memoryEngine")>()),
  engineJson: async (path: string, init?: { json?: Record<string, unknown> }) => {
    if (path.endsWith("/project/roadmap")) asked.push(init?.json ?? {});
    return {};
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));
vi.mock("../../features/minibar/hooks/useMinimizeToBar", () => ({ useMinimizeToBar: () => undefined }));
vi.mock("../mobile/desktopApprovals", () => ({
  holdsTurn: () => true,
  sendApprovalToDesktop: () => Promise.resolve(),
  useDesktopApprovalAnswers: () => undefined,
}));
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => false }));

const { newSession } = await import("../../features/sessions/model/session");
const { useTurnControls } = await import("./useTurnControls");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  asked.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mountControls(sessions: Session[]) {
  const sessionsRef: MutableRefObject<Session[]> = { current: sessions };
  let controls: ReturnType<typeof useTurnControls> | null = null;
  function Driver() {
    controls = useTurnControls({
      sessions,
      sessionsRef,
      setSessions: () => undefined,
      turnGen: { current: new Map() },
      flushHarnessEvents: () => undefined,
      tabsRef: { current: [] },
      activeTabIdRef: { current: "" },
      projectTerminalFocusedRef: { current: false },
      setInspectedWorkerId: () => undefined,
      focusOpenSession: () => false,
      onSelectHistorySession: () => Promise.resolve(),
    } as never);
    return null;
  }
  await act(async () => root.render(createElement(Driver)));
  return controls!;
}

const busyAgent = (patch: Partial<Session> = {}) => ({ ...newSession("cursor", "~"), busy: true, ...patch }) as Session;

describe("stopping a chat", () => {
  // Fails if the owner's Stop (or "Stop all", or Escape: the same call) does not hold the project's roadmap.
  it("tells the engine to hold the project's roadmap", async () => {
    const session = busyAgent();
    const controls = await mountControls([session]);
    await act(async () => controls.onStop(session.id));
    expect(asked).toEqual([{ cwd: "~", ask: "stop" }]);
  });

  // Fails if a worker stopped on its own, or an orchestration's own stop, holds the whole project's roadmap.
  it("does not hold it when a worker is stopped, or when the app stops a managed turn", async () => {
    const worker = busyAgent({ orchestrationLeadId: "lead-1" });
    const lead = busyAgent();
    const controls = await mountControls([worker, lead]);
    await act(async () => controls.onStop(worker.id));
    await act(async () => controls.onStop(lead.id, true));
    expect(asked).toEqual([]);
  });

  // Fails if an Inbox question's chat (not a coding session) holds a project's roadmap.
  it("does not hold it for an Inbox question", async () => {
    const inbox = busyAgent({ inboxAsk: { kind: "question" } as never });
    const controls = await mountControls([inbox]);
    await act(async () => controls.onStop(inbox.id));
    expect(asked).toEqual([]);
  });
});
