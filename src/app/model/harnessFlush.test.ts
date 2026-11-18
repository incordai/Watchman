// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../integrations/harness/core/types";
import {
  BACKGROUND_FLUSH_MS,
  cancelScheduledFlush,
  deliversImmediately,
  scheduleHarnessFlush,
} from "./harnessFlush";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("batches background-only work while allowing it to progress", () => {
  const flush = vi.fn();
  const handle = scheduleHarnessFlush(flush, false);
  expect(handle.kind).toBe("timeout");
  vi.advanceTimersByTime(BACKGROUND_FLUSH_MS - 1);
  expect(flush).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(flush).toHaveBeenCalledTimes(1);
});

it("applies background output at most four times a second", () => {
  const flush = vi.fn();
  scheduleHarnessFlush(flush, false);
  vi.advanceTimersByTime(200);
  expect(flush).not.toHaveBeenCalled();
});

it("promotes newly visible output to the next frame without a duplicate flush", () => {
  const frame = vi.spyOn(window, "requestAnimationFrame");
  const flush = vi.fn();
  const background = scheduleHarnessFlush(flush, false);
  cancelScheduledFlush(background);
  const foreground = scheduleHarnessFlush(flush, true);
  expect(foreground.kind).toBe("raf");
  expect(frame).toHaveBeenCalledTimes(1);
  cancelScheduledFlush(foreground);
  vi.advanceTimersByTime(BACKGROUND_FLUSH_MS * 2);
  expect(flush).not.toHaveBeenCalled();
});

it("does not depend on animation frames while the window is hidden", () => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const flush = vi.fn();
  expect(scheduleHarnessFlush(flush, true).kind).toBe("timeout");
  vi.advanceTimersByTime(BACKGROUND_FLUSH_MS);
  expect(flush).toHaveBeenCalledTimes(1);
});

it.each<HarnessEvent>([
  { type: "approval.requested", callId: "tool", requestId: 1, title: "Run" },
  { type: "approval.resolved", requestId: 1, decision: "allow" },
  { type: "question.asked", requestId: 2, questions: [] },
  { type: "question.resolved", requestId: 2, decision: "answered" },
  { type: "question.updated", requestId: 2, autoResolveAt: 1000 },
  { type: "session.ended", code: 0 },
  { type: "session.error", message: "Failed" },
  { type: "usage.limited" },
])(
  "delivers $type without waiting for the background cadence",
  (event) => {
    expect(deliversImmediately(event)).toBe(true);
  },
);

it("keeps streamed output on the batching timer", () => {
  expect(deliversImmediately({ type: "message.delta", text: "Hi" })).toBe(
    false,
  );
});
