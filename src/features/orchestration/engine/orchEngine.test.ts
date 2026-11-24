// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ calls: [] as { path: string; init?: RequestInit }[] }));
vi.mock("../../memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/memoryEngine")>()),
  fetchEngine: vi.fn(async (path: string, init?: RequestInit) => {
    sent.calls.push({ path, init });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    if (command === "engine_owner_key") return "k".repeat(64);
    throw new Error(`Unexpected command: ${command}`);
  }),
}));

import { orchEngine } from "./orchEngine";

/**
 * ONLY WATCHMAN REPORTS WHAT IT DID FOR A RUN (the lead's fifth review of the commit gate, 2026-11-24): the engine takes an
 * intent's outcome, such as the commit a worker's worktree was made from, only with the owner app's key, so an agent's own
 * report is refused (engine `api/orch_api.rs` post_intent_done). Fails if Watchman's report goes out without the key.
 */
describe("reporting an intent done", () => {
  it("carries the owner app's key", async () => {
    await orchEngine.done("intent-1", "/repo", { ok: true, detail: { workspace: { base: "abc" } } });
    const call = sent.calls.find((c) => c.path.includes("/v1/orch/intents/intent-1/done"));
    const headers = call?.init?.headers as Record<string, string> | undefined;
    expect(headers?.["x-incord-owner-key"]).toBe("k".repeat(64));
    expect(JSON.parse(String(call?.init?.body))).toEqual({ cwd: "/repo", ok: true, detail: { workspace: { base: "abc" } } });
  });
});

/** THE OWNER'S GO CARRIES THE OWNER APP'S KEY (engine `api/orch_api.rs` post_approve). Fails if it goes out without it. */
describe("approving a plan", () => {
  it("carries the owner app's key", async () => {
    sent.calls = [];
    await orchEngine.approve("card-1", { cwd: "/repo" } as Parameters<typeof orchEngine.approve>[1]).catch(() => undefined);
    const call = sent.calls.find((c) => c.path.includes("/v1/orch/proposals/card-1/approve"));
    expect((call?.init?.headers as Record<string, string> | undefined)?.["x-incord-owner-key"]).toBe("k".repeat(64));
  });
});
