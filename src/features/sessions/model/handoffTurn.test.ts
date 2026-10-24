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

import { buildOutgoingHandoffPrompt } from "./handoff";
import { requestOutgoingHandoff } from "./handoffTurn";

afterEach(() => {
  sent.texts = [];
});

const base = { harness: "claude" as const, sessionId: "s", cwd: "/repo", model: "m", userRequest: "fix the bug" };

describe("asking the agent for its handoff", () => {
  it("sends the switch recap prompt by default, and returns what the agent wrote", async () => {
    await expect(requestOutgoingHandoff(base)).resolves.toBe("the recap");
    expect(sent.texts).toEqual([buildOutgoingHandoffPrompt("fix the bug")]);
  });

  it("sends the caller's own prompt instead, such as the memory handoff before a clear", async () => {
    await expect(requestOutgoingHandoff({ ...base, prompt: "write the memory handoff" })).resolves.toBe("the recap");
    expect(sent.texts).toEqual(["write the memory handoff"]);
  });
});
