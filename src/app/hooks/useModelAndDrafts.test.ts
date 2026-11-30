// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  saveProviderAccount,
  selectProviderAccount,
} from "../../features/providers/model/providerAccounts";
import {
  newSession,
  type HarnessId,
  type Session,
} from "../../features/sessions/model/session";
import { pendingComposerSwitch } from "../../features/sessions/model/handoff";
import { useModelAndDrafts } from "./useModelAndDrafts";

describe("useModelAndDrafts cross-provider account pinning and revert", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  function mount(initial: Session) {
    let latest: Session = initial;
    let onModelChange!: (
      sessionId: string,
      harness: HarnessId,
      model: string,
      userPick?: boolean,
    ) => void;

    function Harness() {
      const [sessions, setSessions] = useState<Session[]>([initial]);
      const sessionsRef = useRef(sessions);
      sessionsRef.current = sessions;
      latest = sessions[0]!;
      const compactRef = useRef(() => undefined);
      const handoffAndClearRef = useRef(() => undefined);
      const pendingPersist = useRef(new Map<string, Session>());
      const lastPersisted = useRef(new Map<string, string>());
      const lastPersistedUserBlock = useRef(new Map<string, string>());
      const [, setHistory] = useState<never[]>([]);
      const [, setStoredLinkedSessions] = useState<never[]>([]);

      const hooks = useModelAndDrafts({
        sessionsRef,
        setSessions: (updater) => {
          setSessions((prev) => {
            const next = typeof updater === "function" ? updater(prev) : updater;
            sessionsRef.current = next;
            return next;
          });
        },
        compactRef,
        handoffAndClearRef,
        pendingPersist,
        lastPersisted,
        lastPersistedUserBlock,
        invalidateLoadedSession: () => {},
        setHistory: setHistory as never,
        setStoredLinkedSessions: setStoredLinkedSessions as never,
      });
      onModelChange = hooks.onModelChange;
      return null;
    }

    act(() => root.render(createElement(Harness)));
    return {
      current: () => latest,
      changeModel: (harness: HarnessId, model: string) =>
        act(() => onModelChange(latest.id, harness, model)),
    };
  }

  it("pins providerAccountId from the project's selected account when switching harnesses", () => {
    saveProviderAccount({ id: "codex-work", provider: "codex", label: "Work" });
    selectProviderAccount("codex", "/repo/app", "codex-work");

    const start: Session = {
      ...newSession("claude", "/repo/app"),
      providerSessionId: "ps-claude-1",
      providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      blocks: [{ id: "u1", role: "user", text: "hello" }],
    };
    const harness = mount(start);

    harness.changeModel("codex", "codex:gpt-5.6-sol");

    expect(harness.current().harness).toBe("codex");
    expect(harness.current().providerAccountId).toBe("codex-work");
    expect(harness.current().providerSessionId).toBeUndefined();
    expect(harness.current().pendingSwitch).toMatchObject({
      from: "claude",
      fromProviderSessionId: "ps-claude-1",
      fromProviderAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
    });
  });

  it("keeps pendingSwitch and the newly selected account when reverting to the original harness on a different account", () => {
    saveProviderAccount({ id: "codex-work", provider: "codex", label: "Codex Work" });
    saveProviderAccount({ id: "claude-2", provider: "claude", label: "Claude 2" });
    selectProviderAccount("codex", "/repo/app", "codex-work");

    const start: Session = {
      ...newSession("claude", "/repo/app"),
      providerSessionId: "ps-claude-1",
      providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      blocks: [{ id: "u1", role: "user", text: "hello" }],
    };
    const harness = mount(start);

    // Switch Claude (default) -> Codex (codex-work)
    harness.changeModel("codex", "codex:gpt-5.6-sol");
    expect(harness.current().pendingSwitch?.from).toBe("claude");

    // User switches Claude tab to Account 2, then picks a Claude model
    selectProviderAccount("claude", "/repo/app", "claude-2");
    harness.changeModel("claude", "claude:sonnet");

    expect(harness.current().harness).toBe("claude");
    expect(harness.current().providerAccountId).toBe("claude-2");
    expect(harness.current().providerSessionId).toBeUndefined();
    expect(harness.current().pendingSwitch).toMatchObject({
      from: "claude",
      fromProviderSessionId: "ps-claude-1",
      fromProviderAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
    });
    expect(pendingComposerSwitch(harness.current())).not.toBeNull();
  });

  it("restores providerSessionId and clears pendingSwitch when reverting to the original harness on the same account", () => {
    saveProviderAccount({ id: "codex-work", provider: "codex", label: "Codex Work" });
    selectProviderAccount("codex", "/repo/app", "codex-work");

    const start: Session = {
      ...newSession("claude", "/repo/app"),
      providerSessionId: "ps-claude-1",
      providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      blocks: [{ id: "u1", role: "user", text: "hello" }],
    };
    const harness = mount(start);

    harness.changeModel("codex", "codex:gpt-5.6-sol");
    harness.changeModel("claude", "claude:sonnet");

    expect(harness.current().harness).toBe("claude");
    expect(harness.current().providerAccountId).toBe(DEFAULT_PROVIDER_ACCOUNT_ID);
    expect(harness.current().providerSessionId).toBe("ps-claude-1");
    expect(harness.current().pendingSwitch).toBeUndefined();
  });
});
