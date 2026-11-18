// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceStatus } from "../model/voiceEngine";

const engine = { up: false, asked: 0 };
vi.mock("../model/voiceEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../model/voiceEngine")>();
  return {
    ...real,
    fetchVoiceStatus: () => {
      engine.asked += 1;
      return engine.up
        ? Promise.resolve(real.parseVoiceStatus({ available: true, loaded: true, served_by: "local" }))
        : Promise.reject(new TypeError("Failed to fetch"));
    },
  };
});
// The desktop window, not a server's hidden one.
vi.mock("../../../platform/tauri/serving", () => ({
  unlessServing: (start: () => (() => void) | void) => start() ?? (() => undefined),
}));

const { useVoiceStatus, resetVoiceStatusForTests } = await import("./useVoiceStatus");

/** One chat box's view of voice. */
function Box({ seen }: { seen: (status: VoiceStatus | null) => void }) {
  seen(useVoiceStatus());
  return null;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetVoiceStatusForTests();
  engine.up = false;
  engine.asked = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetVoiceStatusForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("voice status", () => {
  it("a chat box opened while the engine was down finds it once it is back", async () => {
    let session: VoiceStatus | null = null;
    let chat: VoiceStatus | null = null;
    await act(async () => {
      root.render([
        createElement(Box, { key: "session", seen: (s) => (session = s) }),
        createElement(Box, { key: "chat", seen: (s) => (chat = s) }),
      ]);
    });
    expect(session!.unreachable).toBe("Failed to fetch");

    // The engine restarts (an update, a swap) and is back.
    engine.up = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(session!.unreachable).toBe("");
    expect(session!.installed).toBe(true);
    expect(chat!.installed).toBe(true);
  });

  it("keeps asking, less often, while the engine stays away, and stops once no box is open", async () => {
    await act(async () => root.render(createElement(Box, { seen: () => undefined })));
    const first = engine.asked;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000);
    });
    expect(engine.asked).toBe(first + 3);

    act(() => root.unmount());
    root = createRoot(container);
    const before = engine.asked;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(engine.asked).toBe(before);
  });
});
