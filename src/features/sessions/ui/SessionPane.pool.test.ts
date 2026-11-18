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
// The real transcript is not under test: record what the pool hands it.
vi.mock("./AgentTranscript", () => ({
  AgentTranscript: ({
    visible,
    parked,
  }: {
    visible?: boolean;
    parked?: boolean;
  }) =>
    createElement("div", {
      "data-transcript": "",
      "data-visible": String(visible),
      "data-parked": String(!!parked),
    }),
}));

import { newSession } from "../model/session";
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

const session = {
  ...newSession("codex", "/repo"),
  id: "s",
  blocks: [{ id: "u", role: "user" as const, text: "x".repeat(4000) }],
};

async function render(pool: TranscriptPool, open: boolean) {
  const noop = () => {};
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        open
          ? createElement(SessionPane, {
              session,
              visible: true,
              focused: true,
              inSplit: false,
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
            })
          : null,
        createElement(TranscriptPoolOutlet, { pool }),
      ),
    ),
  );
}

it("tells a closed pane's transcript that it is parked and hidden", async () => {
  const pool = new TranscriptPool();
  await render(pool, true);
  // A parked transcript lives in the pool's detached container.
  const transcript = () =>
    pool
      .getSnapshot()[0]
      .container.querySelector<HTMLElement>("[data-transcript]")!;
  expect(transcript().dataset.parked).toBe("false");
  await render(pool, false);
  expect(transcript().dataset.parked).toBe("true");
  expect(transcript().dataset.visible).toBe("false");
});

it("sizes a closed pane's transcript by its conversation", async () => {
  const pool = new TranscriptPool();
  await render(pool, true);
  await render(pool, false);
  expect(pool.getSnapshot()[0].retainedBytes).toBeGreaterThan(8000);
});
