// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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
  // The empty session's arcade asks whether the game has its own window.
  Window: { getByLabel: async () => null },
}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => 0,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: () => true,
  harnessUnavailableHint: () => "",
  probeHarnessAvailability: async () => {},
  subscribeHarnessAvailability: () => () => {},
}));
vi.mock("./ModelPicker", () => ({ ModelPicker: () => null }));
vi.mock("./SessionReview", () => ({ SessionReview: () => null }));
vi.mock("./AgentTranscript", () => ({
  AgentTranscript: () => createElement("div", { "data-transcript": "" }),
}));

import { newSession, type Session } from "../model/session";
import { SessionPane } from "./SessionPane";
import { TranscriptPool, TranscriptPoolOutlet } from "./TranscriptPool";

let container: HTMLDivElement;
let root: Root;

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

const pool = new TranscriptPool();

async function render(session: Session, inSplit = false) {
  const noop = () => {};
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        createElement(SessionPane, {
          session,
          visible: true,
          focused: true,
          inSplit,
          composerFocused: false,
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
          transcriptPool: pool,
        }),
        createElement(TranscriptPoolOutlet, { pool }),
      ),
    ),
  );
}

const input = () =>
  container.querySelector<HTMLTextAreaElement>(
    "[data-session-composer] textarea.composer-field",
  );

it("docks an empty session's input at the bottom, below the greeting, and keeps it there after the first message", async () => {
  const empty = { ...newSession("codex", "/repo"), id: "s" };
  await render(empty);

  const before = input();
  expect(before).not.toBeNull();
  const greeting = container.querySelector("[data-empty-session-greeting]");
  expect(greeting?.textContent).toContain("What should we work on");
  // Not placed inside the empty area (where it used to be centred), but in the
  // dock after it: the greeting comes first in the document, then the input.
  const dock = before!.closest("[data-session-composer]")!;
  expect(dock.contains(greeting)).toBe(false);
  expect(
    greeting!.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(dock.previousElementSibling?.contains(greeting)).toBe(true);
  // The game strip, even playing (inset-0 of the empty area), is laid out in
  // the space above the dock, so it never covers the input.
  const canvas = container.querySelector("canvas");
  expect(canvas).not.toBeNull();
  expect(dock.contains(canvas)).toBe(false);
  expect(dock.previousElementSibling?.contains(canvas)).toBe(true);

  // The first message: the same input element, in the same dock, so nothing
  // is remounted or moved.
  await render({
    ...empty,
    blocks: [{ id: "u", role: "user" as const, text: "hello" }],
  });
  expect(container.querySelector("[data-empty-session-greeting]")).toBeNull();
  expect(input()).toBe(before);
  expect(before!.closest("[data-session-composer]")).toBe(dock);
});
