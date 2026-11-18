// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateLocalSessionTitle } from "./localJobs";

/*
 * Session titles on the local Mini LLM: what they hand the model (the start of the
 * message) and what they make of its answer. The model is a stand-in.
 *
 * Spec change, owner 2026-11-10: titles only. This file also tested Mini writing
 * commit messages, pull request text and branch names; those writers are gone,
 * since the Mini default is the title job's alone.
 */

const mocks = vi.hoisted(() => ({
  ask: vi.fn<(input: { prompt: string; capTimeoutMs?: number }) => Promise<string>>(),
}));

vi.mock("./localText", () => ({ runLocalTextPrompt: mocks.ask }));

beforeEach(() => {
  mocks.ask.mockReset();
});

describe("a session title", () => {
  it("is the title the model gave, with a work item only when the message names it", async () => {
    mocks.ask.mockResolvedValue('{"title":"Login redirect fix","workItem":{"kind":"issue","number":42}}');
    await expect(generateLocalSessionTitle({ cwd: "/repo", message: "fix #42 the login redirect" })).resolves.toEqual({
      title: "Login redirect fix",
      workItem: { kind: "issue", number: 42 },
    });
    await expect(generateLocalSessionTitle({ cwd: "/repo", message: "fix the login redirect" })).resolves.toEqual({
      title: "Login redirect fix",
      workItem: null,
    });
  });

  it("is null when the answer is no title, so the job moves to the session's own agent", async () => {
    mocks.ask.mockResolvedValue("{}");
    await expect(generateLocalSessionTitle({ cwd: "/repo", message: "hello" })).resolves.toBeNull();
  });

  it("sends only the start of a long message, and gives up after the job's own time limit", async () => {
    mocks.ask.mockResolvedValue('{"title":"A long request"}');
    await generateLocalSessionTitle({ cwd: "/repo", message: "word ".repeat(5_000) });
    const asked = mocks.ask.mock.calls[0][0];
    expect(asked.prompt).toContain("[truncated]");
    expect(asked.prompt.length).toBeLessThan(5_000);
    expect(asked.capTimeoutMs).toBe(120_000);
  });

  it("lets the model's own refusal reach the caller", async () => {
    mocks.ask.mockRejectedValue(new Error("Incord Mini is busy with other replies. Try again in 5 seconds."));
    await expect(generateLocalSessionTitle({ cwd: "/repo", message: "x" })).rejects.toThrow("busy");
  });
});
