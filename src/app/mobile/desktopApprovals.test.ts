// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoked: { command: string; args: unknown }[] = [];
let heard: ((event: { payload: unknown }) => void) | null = null;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: unknown) => {
    invoked.push({ command, args });
    return Promise.resolve(null);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    if (name === "watchman:approval-answer") heard = handler;
    return Promise.resolve(() => {
      heard = null;
    });
  },
}));

const { holdsTurn, readApprovalAnswer, sendApprovalToDesktop, useDesktopApprovalAnswers } = await import(
  "./desktopApprovals"
);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  invoked.length = 0;
  heard = null;
});
afterEach(() => vi.unstubAllGlobals());

it("answers in the desktop window every turn it shows, and in a web client only the turns it runs", () => {
  expect(holdsTurn({ busy: false }, false)).toBe(true);
  expect(holdsTurn({ busy: true }, false)).toBe(true);
  // The phone's own turn is busy in its own state.
  expect(holdsTurn({ busy: true }, true)).toBe(true);
  // A turn the phone only watches the desktop run is never busy there.
  expect(holdsTurn({ busy: false }, true)).toBe(false);
  expect(holdsTurn({}, true)).toBe(false);
});

it("sends the phone's answer to the desktop by the bridge's route", async () => {
  await sendApprovalToDesktop({ sessionId: "s-1", requestId: 7, decision: "allow" });
  expect(invoked).toEqual([
    { command: "session_answer_approval", args: { sessionId: "s-1", requestId: 7, decision: "allow" } },
  ]);
});

it("reads only a well-formed answer", () => {
  expect(readApprovalAnswer({ sessionId: "s-1", requestId: 7, decision: "deny" })).toEqual({
    sessionId: "s-1",
    requestId: 7,
    decision: "deny",
  });
  for (const bad of [
    null,
    "allow",
    { sessionId: "", requestId: 7, decision: "allow" },
    { sessionId: "s-1", requestId: "7", decision: "allow" },
    { sessionId: "s-1", requestId: 7.5, decision: "allow" },
    { sessionId: "s-1", requestId: 7, decision: "always" },
  ]) {
    expect(readApprovalAnswer(bad)).toBeNull();
  }
});

it("has the window answer what a device sent it, and stops listening when unmounted", async () => {
  const answered: unknown[] = [];
  const container = document.createElement("div");
  const root = createRoot(container);
  const Probe = ({ enabled }: { enabled: boolean }) => {
    useDesktopApprovalAnswers(enabled, (given) => answered.push(given));
    return null;
  };
  await act(async () => root.render(createElement(Probe, { enabled: true })));
  expect(heard).not.toBeNull();
  heard!({ payload: { sessionId: "s-1", requestId: 7, decision: "allow" } });
  heard!({ payload: { sessionId: "s-1", requestId: 7, decision: "maybe" } });
  expect(answered).toEqual([{ sessionId: "s-1", requestId: 7, decision: "allow" }]);
  await act(async () => root.unmount());
  expect(heard).toBeNull();
});

it("leaves a web client deaf to it: only the window holds the turns", async () => {
  const root = createRoot(document.createElement("div"));
  const Probe = () => {
    useDesktopApprovalAnswers(false, () => undefined);
    return null;
  };
  await act(async () => root.render(createElement(Probe)));
  expect(heard).toBeNull();
  await act(async () => root.unmount());
});
