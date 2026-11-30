// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, StrictMode, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  newSession,
  type Session,
} from "../../features/sessions/model/session";
import type { HarnessEvent } from "../../integrations/harness/core/types";
import { applyHarnessBatches, chooseSessionAccount } from "./sessionState";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/**
 * The same state shape as the workspace in app/App.tsx: React state plus a
 * ref that is only caught up on render, which the harness callbacks read.
 */
function mountSessions(strict = false) {
  const blank: Session = {
    ...newSession("claude", "/repo"),
    id: "blank",
    providerAccountId: "default",
  };
  const streaming: Session = {
    ...newSession("claude", "/repo"),
    id: "streaming",
    busy: true,
  };
  let snapshot!: {
    sessions: Session[];
    chooseAccount: (accountId: string) => void;
    apply: (sessionId: string, events: HarnessEvent[]) => void;
    setSessions: (change: (sessions: Session[]) => Session[]) => void;
    current: () => Session[];
  };

  function Workspace() {
    const [sessions, setSessions] = useState([blank, streaming]);
    const sessionsRef = useRef(sessions);
    sessionsRef.current = sessions;
    snapshot = {
      sessions,
      chooseAccount: (accountId) =>
        chooseSessionAccount(sessionsRef, setSessions, "blank", accountId),
      apply: (sessionId, events) => {
        applyHarnessBatches(
          sessionsRef,
          setSessions,
          new Map([[sessionId, events]]),
        );
      },
      setSessions: (change) => setSessions(change),
      current: () => sessionsRef.current,
    };
    return null;
  }

  act(() =>
    root.render(
      strict
        ? createElement(StrictMode, null, createElement(Workspace))
        : createElement(Workspace),
    ),
  );
  return () => snapshot;
}

const delta: HarnessEvent = { type: "message.delta", text: "Still working" };

it("keeps an account choice when a streaming session flushes before the next render", () => {
  const state = mountSessions();
  act(() => {
    state().chooseAccount("account-work");
    state().apply("streaming", [delta]);
  });

  expect(state().sessions[0].providerAccountId).toBe("account-work");
  expect(state().sessions[1].blocks[0].text).toBe("Still working");
});

it("lets the next harness callback read the account choice before React renders", () => {
  const state = mountSessions();
  act(() => {
    state().chooseAccount("account-work");
    expect(state().current()[0].providerAccountId).toBe("account-work");
  });
});

it("keeps an account choice when another session hits its usage limit right after it", () => {
  const state = mountSessions();
  act(() => {
    state().apply("streaming", [delta]);
    state().chooseAccount("account-work");
    // Delivered at once, outside the batch (`deliversImmediately`).
    state().apply("streaming", [{ type: "usage.limited", resetsAt: 1_000 }]);
  });

  expect(state().sessions[0].providerAccountId).toBe("account-work");
  expect(state().sessions[1].usageLimit).toEqual({ resetsAt: 1_000 });
  expect(state().sessions[1].blocks[0].text).toBe("Still working");
});

it("keeps other queued UI changes, such as a new tab's session, during a flush", () => {
  const state = mountSessions();
  const opened: Session = {
    ...newSession("claude", "/repo"),
    providerAccountId: "account-work",
  };
  act(() => {
    state().setSessions((current) =>
      current.map((session) =>
        session.id === "blank" ? { ...session, title: "Draft title" } : session,
      ),
    );
    state().setSessions((current) => [...current, opened]);
    state().apply("streaming", [delta]);
  });

  expect(state().sessions).toHaveLength(3);
  expect(state().sessions[0].title).toBe("Draft title");
  expect(state().sessions[2]).toBe(opened);
  expect(state().sessions[1].blocks[0].text).toBe("Still working");
});

it("keeps the account and a single copy of streamed output in Strict Mode", () => {
  const state = mountSessions(true);
  act(() => {
    state().chooseAccount("account-work");
    state().apply("streaming", [delta]);
  });

  expect(state().sessions[0].providerAccountId).toBe("account-work");
  expect(state().sessions[1].blocks).toHaveLength(1);
  expect(state().sessions[1].blocks[0].text).toBe("Still working");
});

it("arms pendingSwitch when switching accounts on a session with turns and reverts cleanly if switched back", () => {
  const active: Session = {
    ...newSession("antigravity", "/repo", "antigravity:gemini-3.8-flash"),
    id: "agy-live",
    providerAccountId: "default",
    providerSessionId: "conv-123",
  };
  let sessions = [active];
  const sessionsRef = { current: sessions };
  const setSessions = (next: Session[] | ((prev: Session[]) => Session[])) => {
    sessions = typeof next === "function" ? next(sessions) : next;
    sessionsRef.current = sessions;
  };

  chooseSessionAccount(sessionsRef, setSessions, "agy-live", "account-work");
  expect(sessions[0].providerAccountId).toBe("account-work");
  expect(sessions[0].providerSessionId).toBeUndefined();
  expect(sessions[0].pendingSwitch).toMatchObject({
    from: "antigravity",
    fromProviderSessionId: "conv-123",
    fromProviderAccountId: "default",
  });

  // Switching back before sending restores the thread cleanly.
  chooseSessionAccount(sessionsRef, setSessions, "agy-live", "default");
  expect(sessions[0].providerAccountId).toBe("default");
  expect(sessions[0].providerSessionId).toBe("conv-123");
  expect(sessions[0].pendingSwitch).toBeUndefined();
});
