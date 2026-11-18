// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock("../../../integrations/harness/core/registry", () => ({
  cancelHarnessTurn: vi.fn(),
  respondHarnessApproval: vi.fn(),
  respondHarnessQuestion: vi.fn(),
  sendHarnessTurn: vi.fn(async (input: { text: string; onEvent: (event: { type: string; text?: string }) => void }) => {
    sent.texts.push(input.text);
    input.onEvent({ type: "message.delta", text: "the recap" });
  }),
}));

import { memoryHandoffPrompt } from "./memoryHandoff";
import { requestOutgoingHandoff } from "./handoffTurn";

afterEach(() => {
  sent.texts = [];
});

const base = { harness: "claude" as const, sessionId: "s", cwd: "/repo", model: "m" };

describe("asking the agent for its handoff", () => {
  it("sends the memory handoff prompt it is given, and returns what the agent wrote", async () => {
    // The one handoff (the owner, 2026-10-24): no switch recap of Watchman's own.
    await expect(requestOutgoingHandoff({ ...base, prompt: memoryHandoffPrompt("/repo") })).resolves.toBe("the recap");
    expect(sent.texts).toEqual([memoryHandoffPrompt("/repo")]);
  });
});
