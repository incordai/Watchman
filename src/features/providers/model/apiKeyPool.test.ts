// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { ENGINE_API } from "../../../config/engineApi";
import {
  addApiPoolKey,
  fetchApiPool,
  removeApiPoolKey,
  resetApiPoolKeyCooldown,
  updateApiPoolConfig,
  type ApiPoolSnapshot,
} from "./apiKeyPool";

const fetchEngineMock = vi.fn();

vi.mock("../../memory/model/memoryEngine", () => ({
  fetchEngine: (...args: unknown[]) => fetchEngineMock(...args),
}));

const SAMPLE_POOL: ApiPoolSnapshot = {
  ok: true,
  serial_fallback: true,
  prefer_free_first: true,
  keys: [
    {
      id: "key-1",
      provider: "gemini",
      label: "Gemini Free #1",
      tier: "free",
      scope: "inagent",
      masked_key: "••••1234",
      enabled: true,
      rpm_limit: 10,
      rpd_limit: 250,
      rpm_used: 1,
      rpd_used: 12,
      cooldown_secs: 0,
      last_status: 200,
      last_error: null,
      ready: true,
    },
  ],
  providers: [
    {
      id: "gemini",
      name: "Google Gemini API",
      env_var: "GEMINI_API_KEY",
      has_free_tier: true,
      has_free_key: true,
      has_paid_key: false,
      models: [
        {
          id: "gemini-2.5-flash",
          label: "Gemini 2.5 Flash",
          free_available: true,
          free_rpm: 10,
          free_rpd: 250,
          paid_rpm: 1000,
          context_window: 1_048_576,
          available_now: true,
        },
      ],
    },
    {
      id: "openai",
      name: "OpenAI / ChatGPT API",
      env_var: "OPENAI_API_KEY",
      has_free_tier: false,
      has_free_key: false,
      has_paid_key: false,
      models: [
        {
          id: "gpt-4.1",
          label: "GPT-4.1",
          free_available: false,
          free_rpm: null,
          free_rpd: null,
          paid_rpm: 500,
          context_window: 1_047_576,
          available_now: false,
        },
      ],
    },
  ],
};

describe("apiKeyPool client", () => {
  afterEach(() => {
    fetchEngineMock.mockReset();
  });

  it("loads the multi-key pool snapshot from the memory engine", async () => {
    fetchEngineMock.mockResolvedValueOnce(
      new Response(JSON.stringify(SAMPLE_POOL), { status: 200 }),
    );
    const snap = await fetchApiPool();
    expect(fetchEngineMock).toHaveBeenCalledWith(ENGINE_API.settings.apiPool);
    expect(snap?.providers.map((p) => p.id)).toEqual(["gemini", "openai"]);
    expect(snap?.keys[0]?.masked_key).toBe("••••1234");
  });

  it("updates serial_fallback and prefer_free_first flags", async () => {
    fetchEngineMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ...SAMPLE_POOL, prefer_free_first: false }), { status: 200 }),
    );
    const next = await updateApiPoolConfig({ prefer_free_first: false });
    expect(fetchEngineMock).toHaveBeenCalledWith(
      ENGINE_API.settings.apiPoolConfig,
      expect.objectContaining({ method: "PUT" }),
    );
    expect(next?.prefer_free_first).toBe(false);
  });

  it("adds, resets, and removes pooled API keys cleanly", async () => {
    fetchEngineMock
      .mockResolvedValueOnce(new Response(JSON.stringify(SAMPLE_POOL), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(SAMPLE_POOL), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...SAMPLE_POOL, keys: [] }), { status: 200 }));

    await addApiPoolKey({
      provider: "gemini",
      label: "Gemini Free #1",
      tier: "free",
      scope: "inagent",
      key: "AIza-fake-test-value-1234",
      rpm_limit: 10,
      rpd_limit: 250,
    });
    expect(fetchEngineMock).toHaveBeenNthCalledWith(
      1,
      ENGINE_API.settings.apiPoolKeys,
      expect.objectContaining({ method: "POST" }),
    );

    await resetApiPoolKeyCooldown("key-1");
    expect(fetchEngineMock).toHaveBeenNthCalledWith(
      2,
      ENGINE_API.settings.apiPoolKeyReset("key-1"),
      expect.objectContaining({ method: "POST" }),
    );

    const removed = await removeApiPoolKey("key-1");
    expect(fetchEngineMock).toHaveBeenNthCalledWith(
      3,
      ENGINE_API.settings.apiPoolKey("key-1"),
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(removed.keys).toEqual([]);
  });
});
