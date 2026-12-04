// @vitest-environment happy-dom
// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  saveProviderAccount,
  selectProviderAccount,
} from "../../providers/model/providerAccounts";
import { setCachedRateLimits } from "../../providers/model/rateLimitsCache";

vi.mock("../../../shared/appLog", () => ({ appLog: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string) => (cmd === "chat_workspace_dir" ? Promise.resolve("/tmp/watchman-chat") : Promise.resolve(null)),
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: () => Promise.resolve(),
  listen: () => Promise.resolve(() => undefined),
}));
vi.mock("../../../integrations/harness/core/registry", () => ({
  runHarnessTextPrompt: vi.fn(),
  canRunHarnessTextPrompt: () => true,
}));
vi.mock("./webReader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./webReader")>();
  return { ...actual, webReaderAvailable: async () => false };
});
vi.mock("../../profile/model/privacyVault", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../profile/model/privacyVault")>();
  return {
    ...actual,
    tokenizeForCloud: async (text: string) => ({ text, tokens_used: [], token_map: {} }),
    detokenizeLocal: async (text: string) => text,
  };
});

const { runHarnessTextPrompt } = await import("../../../integrations/harness/core/registry");
const { resolveChatProviderAccountId, nextChatFallbackAccountId, shouldRetryChatOnSiblingAccount } =
  await import("./chatAccount");
const { newReplyTurn, produceReply } = await import("./chatReply");
const { CHAT_WINDOW_SCOPE } = await import("./chatScope");

beforeEach(() => {
  localStorage.clear();
  vi.mocked(runHarnessTextPrompt).mockReset();
});

describe("resolveChatProviderAccountId", () => {
  it("uses the account selected for home/chat (~) instead of falling back to default", () => {
    saveProviderAccount({ id: "account-shinee", provider: "antigravity", label: "Shinee" });
    selectProviderAccount("antigravity", undefined, "account-shinee");

    expect(resolveChatProviderAccountId("antigravity", "antigravity:gemini-4-hydrogen")).toBe("account-shinee");
  });

  it("auto-falls back to a healthy sibling when the selected account is exhausted", () => {
    const now = Date.now();
    saveProviderAccount({ id: "account-shinee", provider: "antigravity", label: "Shinee" });
    setCachedRateLimits("antigravity", "default", {
      provider: "antigravity",
      status: "ok",
      updatedAt: now,
      session: { label: "Quota", usedPercent: 100, resetsAt: now + 3_600_000 },
    });
    setCachedRateLimits("antigravity", "account-shinee", {
      provider: "antigravity",
      status: "ok",
      updatedAt: now,
      session: { label: "Quota", usedPercent: 5, resetsAt: now + 3_600_000 },
    });

    expect(resolveChatProviderAccountId("antigravity", "antigravity:gemini-4-hydrogen", now)).toBe("account-shinee");
    expect(nextChatFallbackAccountId("antigravity", "default", "antigravity:gemini-4-hydrogen", now)).toBe(
      "account-shinee",
    );
  });

  it("returns undefined for harnesses without multi-account profiles", () => {
    expect(resolveChatProviderAccountId("local", "local:mini")).toBeUndefined();
    expect(resolveChatProviderAccountId("api", "api:openai/gpt-5")).toBeUndefined();
  });
});

describe("produceReply provider account forwarding & quota retry", () => {
  it("passes the selected Shinee account to runHarnessTextPrompt", async () => {
    saveProviderAccount({ id: "account-shinee", provider: "antigravity", label: "Shinee" });
    selectProviderAccount("antigravity", undefined, "account-shinee");
    vi.mocked(runHarnessTextPrompt).mockResolvedValueOnce("Hello from Shinee");

    const turn = newReplyTurn();
    const reply = await produceReply(
      {
        harness: "antigravity",
        model: "antigravity:gemini-4-hydrogen",
        modelSettings: {},
        scope: CHAT_WINDOW_SCOPE,
        chatId: "chat-1",
        text: "Hello",
        asked: "Hello",
        history: [],
        images: [],
        memory: [],
        topic: null,
        withResearch: false,
        signal: new AbortController().signal,
      },
      { onText: vi.fn(), onProgress: vi.fn(), notice: vi.fn(), fail: vi.fn() },
      turn,
    );

    expect(reply).toBe("Hello from Shinee");
    expect(vi.mocked(runHarnessTextPrompt)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runHarnessTextPrompt).mock.calls[0]?.[0]?.providerAccountId).toBe("account-shinee");
  });

  it("cascades across multiple sibling accounts until a healthy account answers", async () => {
    const now = Date.now();
    saveProviderAccount({ id: "account-marjorie", provider: "antigravity", label: "Marjorie" });
    saveProviderAccount({ id: "account-shinee", provider: "antigravity", label: "Shinee" });
    setCachedRateLimits("antigravity", "default", {
      provider: "antigravity",
      status: "ok",
      updatedAt: now,
      session: { label: "Quota", usedPercent: 10, resetsAt: now + 3_600_000 },
    });
    setCachedRateLimits("antigravity", "account-marjorie", {
      provider: "antigravity",
      status: "ok",
      updatedAt: now,
      session: { label: "Quota", usedPercent: 5, resetsAt: now + 3_600_000 },
    });
    setCachedRateLimits("antigravity", "account-shinee", {
      provider: "antigravity",
      status: "ok",
      updatedAt: now,
      session: { label: "Quota", usedPercent: 15, resetsAt: now + 3_600_000 },
    });
    vi.mocked(runHarnessTextPrompt)
      .mockRejectedValueOnce(new Error("Antigravity: Individual quota reached for model gemini-4-hydrogen. Resets in 88h."))
      .mockRejectedValueOnce(new Error("Antigravity: Individual quota reached for model gemini-4-hydrogen. Resets in 4h."))
      .mockResolvedValueOnce("Recovered on Shinee");

    const turn = newReplyTurn();
    const reply = await produceReply(
      {
        harness: "antigravity",
        model: "antigravity:gemini-4-hydrogen",
        modelSettings: {},
        scope: CHAT_WINDOW_SCOPE,
        chatId: "chat-2",
        text: "Hi again",
        asked: "Hi again",
        history: [],
        images: [],
        memory: [],
        topic: null,
        withResearch: false,
        signal: new AbortController().signal,
      },
      { onText: vi.fn(), onProgress: vi.fn(), notice: vi.fn(), fail: vi.fn() },
      turn,
    );

    expect(shouldRetryChatOnSiblingAccount("antigravity", new Error("Individual quota reached"))).toBe(true);
    expect(reply).toBe("Recovered on Shinee");
    expect(vi.mocked(runHarnessTextPrompt)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(runHarnessTextPrompt).mock.calls[0]?.[0]?.providerAccountId).toBe("default");
    expect(vi.mocked(runHarnessTextPrompt).mock.calls[1]?.[0]?.providerAccountId).toBe("account-marjorie");
    expect(vi.mocked(runHarnessTextPrompt).mock.calls[2]?.[0]?.providerAccountId).toBe("account-shinee");
  });
});
