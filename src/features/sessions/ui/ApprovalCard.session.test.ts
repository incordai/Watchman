// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => []),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onFocusChanged: async () => () => {} }),
}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => 0,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: () => true,
  harnessUnavailableHint: () => "",
  probeHarnessAvailability: async () => {},
  subscribeHarnessAvailability: () => () => {},
}));
let phone = false;
vi.mock("../../../app/mobile/phoneLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../app/mobile/phoneLayout")>()),
  isPhoneMode: () => phone,
}));
// The card in the app's one notice stack (`app/shell/NoticeStack.tsx`), here the page's body.
vi.mock("../../../app/shell/noticeLayer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../app/shell/noticeLayer")>()),
  useNoticeLayer: () => document.body,
}));
vi.mock("./ModelPicker", () => ({ ModelPicker: () => null }));
vi.mock("./SessionReview", () => ({ SessionReview: () => null }));

import { applyHarnessEvent } from "../../../integrations/harness/core/apply";
import type { ApprovalDecision } from "../../../integrations/harness";
import { approvalNotices } from "../../notifications/model/approvalToast";
import { newSession, type Session } from "../model/session";
import { ApprovalToasts } from "./ApprovalToasts";
import { SessionPane } from "./SessionPane";

/*
 * A session's permission request, with no proxy answering it, as the app
 * shows it: the session open and focused on screen (`SessionPane.tsx`, real
 * transcript) beside the cards (`ApprovalToasts.tsx`) that `App.tsx` feeds
 * from `approvalNotices`. The handler stands in for `App.tsx` onApproval:
 * the adapter answers and reports `approval.resolved`, applied as the app
 * applies it (`integrations/harness/core/apply.ts`).
 */

const COMMAND = "git push origin main";
const REQUEST = 7;

function askingSession(): Session {
  return {
    ...newSession("codex", "/projects/work", "codex:one", "supervised"),
    id: "s1",
    title: "Ship it",
    busy: true,
    blocks: [
      { id: "u1", role: "user", text: "Push the branch" },
      {
        id: "t1",
        role: "tool",
        text: COMMAND,
        tool: { title: COMMAND, kind: "execute", detail: COMMAND },
        approval: { requestId: REQUEST },
      },
    ],
  };
}

let container: HTMLDivElement;
let root: Root;
let resolveElsewhere: ((decision: ApprovalDecision) => void) | null = null;
const onApproval = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  onApproval.mockReset();
  resolveElsewhere = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function App() {
  const [session, setSession] = useState(askingSession);
  const resolve = (requestId: number, decision: ApprovalDecision) =>
    setSession((current) =>
      applyHarnessEvent(current, {
        type: "approval.resolved",
        requestId,
        decision,
      }),
    );
  resolveElsewhere = (decision) => resolve(REQUEST, decision);
  // The session is focused, with its composer focused.
  const noop = () => {};
  return createElement(
    "div",
    null,
    createElement(SessionPane, {
      session,
      visible: true,
      focused: true,
      inSplit: false,
      composerFocused: true,
      recents: [],
      onFocus: noop,
      onClose: noop,
      onCwdChange: noop,
      onBranchChange: noop,
      onModelChange: noop,
      onModelSettingsChange: noop,
      onRuntimeModeChange: noop,
      autoWorktreeFor: () => false,
      onSubmit: noop,
      onStop: noop,
      onCompactContext: () => false,
      onPlaceSessionInFolder: noop,
      onDeleteQueuedMessage: noop,
      onEditQueuedMessage: noop,
      onQueuedMessageEditingChange: noop,
      onSteerQueuedMessage: noop,
      onResumeQueue: noop,
      onQuestionReply: noop,
      onOpenFile: noop,
      onOpenDiff: noop,
      onOpenPlan: noop,
      onBuildPlan: noop,
      onNewTerminal: noop,
    }),
    createElement(ApprovalToasts, {
      notices: approvalNotices([session]),
      onFocusSession: noop,
      onApproval: (
        sessionId: string,
        requestId: number,
        decision: ApprovalDecision,
      ) => {
        onApproval(sessionId, requestId, decision);
        resolve(requestId, decision);
      },
    }),
  );
}

const card = () => document.querySelector<HTMLElement>(".approval-toast");
const cardButton = (label: string) =>
  [...(card()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent?.trim() === label,
  );
const inlineButton = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === label,
  );

describe("a session's permission request with no proxy answering it", () => {
  it("shows as a card for the session on screen, and the transcript only records it", async () => {
    await act(async () => root.render(createElement(App)));

    expect(card()).not.toBeNull();
    expect(card()!.textContent).toContain(COMMAND);
    expect(cardButton("Allow")).toBeDefined();
    expect(cardButton("Deny")).toBeDefined();

    expect(inlineButton("Allow")).toBeUndefined();
    expect(inlineButton("Deny")).toBeUndefined();
    expect(container.textContent).toContain("Waiting for approval");
    expect(container.textContent).toContain("git push");
  });

  it.each(["allow", "deny"] as const)(
    "answers %s from the card through the approval handler, and the card leaves",
    async (decision) => {
      await act(async () => root.render(createElement(App)));
      const answer = cardButton(decision === "allow" ? "Allow" : "Deny");
      expect(answer).toBeDefined();
      await act(async () => answer!.click());

      expect(onApproval.mock.calls).toEqual([["s1", REQUEST, decision]]);
      expect(card()).toBeNull();
      // The transcript still holds what was asked.
      expect(container.textContent).toContain("git push");
    },
  );

  it("on a phone, asks before Deny and denies only when the owner confirms; Allow is not asked", async () => {
    phone = true;
    try {
      await act(async () => root.render(createElement(App)));
      await act(async () => cardButton("Deny")!.click());
      expect(onApproval).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Deny this request?");

      const named = (label: string) =>
        [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === label);
      await act(async () => named("Cancel")[0]!.click());
      expect(onApproval).not.toHaveBeenCalled();
      expect(card()).not.toBeNull();

      await act(async () => cardButton("Deny")!.click());
      await act(async () => named("Deny").at(-1)!.click());
      expect(onApproval.mock.calls).toEqual([["s1", REQUEST, "deny"]]);
    } finally {
      phone = false;
    }
  });

  it("on a phone, Allow answers at once", async () => {
    phone = true;
    try {
      await act(async () => root.render(createElement(App)));
      await act(async () => cardButton("Allow")!.click());
      expect(onApproval.mock.calls).toEqual([["s1", REQUEST, "allow"]]);
    } finally {
      phone = false;
    }
  });

  it("drops the card when the request is answered elsewhere", async () => {
    await act(async () => root.render(createElement(App)));
    expect(card()).not.toBeNull();

    await act(async () => resolveElsewhere!("allow"));

    expect(card()).toBeNull();
    expect(onApproval).not.toHaveBeenCalled();
  });
});
