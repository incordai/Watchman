// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: { current: "main", detached: false, branches: [] },
    settled: true,
  }),
}));

import { Composer } from "./Composer";
import { IS_MAC } from "../../../platform/tauri/platform";
import { saveFollowUpBehavior } from "../../settings/model/settings";
import type { Attachment, ComposerTurnOptions } from "../model/session";

/*
 * The composer's side of steering mid-turn (`followUpSend.ts`): while the
 * agent works, the send button says whether a message steers or queues, and
 * Ctrl+Enter (Cmd+Enter on macOS) or a modified click sends it the other way.
 */

/** The platform's command modifier: Cmd on macOS, Ctrl elsewhere. */
const command = { metaKey: IS_MAC, ctrlKey: !IS_MAC };

let container: HTMLDivElement;
let root: Root;
let sent: { text: string; options?: ComposerTurnOptions }[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  sent = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderBusy(draft: string, steerable = true) {
  await act(async () =>
    root.render(
      createElement(Composer, {
        steerable,
        busy: true,
        focused: true,
        harness: "claude",
        model: "claude-sonnet",
        runtimeMode: "supervised",
        executionCwd: "/repo",
        initialDraft: draft,
        hideProjectPicker: true,
        hideBranchPicker: true,
        onFocus: () => {},
        onCwdChange: () => {},
        onModelChange: () => {},
        onRuntimeModeChange: () => {},
        onSubmit: (text: string, _files: Attachment[], options?: ComposerTurnOptions) => {
          sent.push({ text, options });
        },
      }),
    ),
  );
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

const sendButton = () => container.querySelector<HTMLButtonElement>("button.composer-send")!;

async function pressEnter(modifiers: Partial<KeyboardEventInit> = {}) {
  const textarea = container.querySelector("textarea")!;
  await act(async () => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true, ...modifiers }),
    );
  });
  await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("sending while the agent works", () => {
  it("labels the send button with what Enter does: Steer, or Queue", async () => {
    saveFollowUpBehavior("steer");
    await renderBusy("use the other API");
    expect(sendButton().getAttribute("aria-label")).toBe("Steer");
    expect(sendButton().dataset.followUp).toBe("steer");

    act(() => root.unmount());
    root = createRoot(container);
    saveFollowUpBehavior("queue");
    await renderBusy("then run the tests");
    expect(sendButton().getAttribute("aria-label")).toBe("Queue");
  });

  it("flips the label while the command modifier is held", async () => {
    saveFollowUpBehavior("steer");
    await renderBusy("after this, write the docs");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: IS_MAC ? "Meta" : "Control", ...command }));
    });
    expect(sendButton().getAttribute("aria-label")).toBe("Queue");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: IS_MAC ? "Meta" : "Control" }));
    });
    expect(sendButton().getAttribute("aria-label")).toBe("Steer");
  });

  // SPEC CHANGED (the owner, 2026-11-26): a mid-turn message to an agent that cannot steer (agy) is queued and sent as
  // its turn ends, instead of being refused, so the button says Queue even when Settings says steer.
  it("an agent that cannot steer shows Queue when Settings says steer", async () => {
    saveFollowUpBehavior("steer");
    await renderBusy("hello", false);
    expect(sendButton().getAttribute("aria-label")).toBe("Queue");
  });

  it("Enter sends as Settings says; Ctrl/Cmd+Enter marks the alternate send", async () => {
    await renderBusy("use the other API");
    await pressEnter();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toBe("use the other API");
    expect(sent[0]!.options?.alternateFollowUp).toBeUndefined();

    act(() => root.unmount());
    root = createRoot(container);
    await renderBusy("after this, write the docs");
    await pressEnter(command);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toBe("after this, write the docs");
    expect(sent[1]!.options?.alternateFollowUp).toBe(true);
  });

  it("a modified click on the send button is the alternate send", async () => {
    await renderBusy("change course");
    await act(async () => {
      sendButton().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...command }));
    });
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.options?.alternateFollowUp).toBe(true);
  });
});
