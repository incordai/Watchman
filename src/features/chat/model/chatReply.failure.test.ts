// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * A CHAT FAILURE IS LOGGED AND SAID IN PLAIN WORDS (the owner, 2026-11-20): `chat.<cli> error=…` in watchman.log,
 * and a card that names the CLI, the reason and what to check. Each case names what breaks it.
 */
const logged = vi.hoisted(() => [] as { event: string; detail: string }[]);
vi.mock("../../../shared/appLog", () => ({
  appLog: (event: string, detail = "") => {
    logged.push({ event, detail });
  },
}));
vi.mock("../../../integrations/harness/core/registry", () => ({ runHarnessTextPrompt: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));

const { chatFailure, logChatFailure } = await import("./chatReply");

beforeEach(() => {
  logged.length = 0;
});

describe("chatFailure", () => {
  // Fails if a missing CLI is not said as such, with where to get it.
  it("says a CLI that is not installed and what to do", () => {
    const failure = chatFailure("codex", new Error("Codex not found. Install it with `npm i -g @openai/codex`, then retry."));
    expect(failure.title).toBe("Codex couldn't answer");
    expect(failure.detail).toContain("Codex not found");
    expect(failure.detail).toContain("Install Codex (Settings › Providers shows where)");
  });

  // Fails if a reply that never came is blamed on installation instead of the wait.
  it("says a reply that timed out", () => {
    const failure = chatFailure("antigravity", new Error("Antigravity text generation timed out"));
    expect(failure.title).toBe("Antigravity couldn't answer");
    expect(failure.detail).toContain("did not answer in time");
  });

  // Fails if any other reason is left without a next step.
  it("gives every other reason a next step", () => {
    const failure = chatFailure("copilot", new Error("GitHub Copilot exited (2) before it answered: boom"));
    expect(failure.title).toBe("GitHub Copilot couldn't answer");
    expect(failure.detail).toContain("exited (2) before it answered: boom");
    expect(failure.detail).toContain("Check that GitHub Copilot is installed and signed in");
  });

  // Fails if an empty reason leaves a blank card.
  it("names a missing reason", () => {
    expect(chatFailure("claude", "").detail).toContain("no reason was given");
  });
});

describe("logChatFailure", () => {
  // Fails if a chat failure writes no `chat.<cli> error=…` line, or one with line breaks in it.
  it("writes one chat.<cli> error line", () => {
    logChatFailure("codex", new Error("Codex exited (2)\nbefore it answered"));
    expect(logged).toEqual([{ event: "chat.codex", detail: "error=Codex exited (2) before it answered" }]);
    logChatFailure("antigravity", "Antigravity CLI (agy) not found.");
    expect(logged[1]).toEqual({ event: "chat.antigravity", detail: "error=Antigravity CLI (agy) not found." });
  });
});
