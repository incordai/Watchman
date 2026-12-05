// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, expect, it, vi } from "vitest";
import { deleteRule, editRule, fetchRules } from "./guardRules";
import { ENGINE_TIMEOUT_HEADER, ENGINE_TIMEOUT_MS, engineJson, fetchEngine, moveConversation } from "./memoryEngine";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A fetch answering `body` with `status`, recording what it was asked. */
function engineAnswering(status: number, body: unknown) {
  const asked: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push({ url, init });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    }),
  );
  return asked;
}

it("reads the engine's rules by their id, as it sends them now", async () => {
  // The shape `GET /v1/memory/rules/manage` answers today.
  engineAnswering(200, {
    rules: [
      { id: "r-verify", order: 1, title: "Verify first", text: "GLOBAL RULE 1 — Verify first", updated_at_ms: 1 },
      { id: "r-backup", order: 2, title: "Back up", text: "GLOBAL RULE 2 — Back up", updated_at_ms: 2 },
    ],
  });
  expect(await fetchRules()).toEqual([
    { id: "r-verify", text: "GLOBAL RULE 1 — Verify first" },
    { id: "r-backup", text: "GLOBAL RULE 2 — Back up" },
  ]);
});

it("names a rule by its id to change or remove it", async () => {
  const asked = engineAnswering(200, {});
  await editRule("r-verify", "GLOBAL RULE 1 — Verify, always");
  await deleteRule("r-backup");
  expect(asked.map(({ init }) => [init?.method, JSON.parse(String(init?.body))])).toEqual([
    ["PATCH", { id: "r-verify", text: "GLOBAL RULE 1 — Verify, always" }],
    ["DELETE", { id: "r-backup" }],
  ]);
});

it("moves a conversation through the engine's refile route, by its session id", async () => {
  // The engine's `/v1/memory/restamp` is gone (the owner, 2026-10-24); the
  // re-file is `POST /v1/memory/projects/refile` (engine `api/refile_api.rs`).
  const asked = engineAnswering(200, {
    to_project: "watchman",
    moved: [{ from: "chat", items: [], sessions: [{ session: "abc-1", turns: 4 }] }],
    not_found: [],
    failed: [],
  });
  await moveConversation("conv-abc-1", "watchman");
  expect(asked).toHaveLength(1);
  expect(asked[0].url.endsWith("/v1/memory/projects/refile")).toBe(true);
  expect(asked[0].init?.method).toBe("POST");
  expect(JSON.parse(String(asked[0].init?.body))).toEqual({ sessions: ["abc-1"], to_project: "watchman" });
});

it("says a conversation the engine did not move was not moved", async () => {
  engineAnswering(200, { to_project: "watchman", moved: [], not_found: ["abc-1"], failed: [] });
  await expect(moveConversation("conv-abc-1", "watchman")).rejects.toThrow("no conversation with this id");
  engineAnswering(200, {
    to_project: "watchman",
    moved: [],
    not_found: [],
    failed: [{ session: "abc-1", from: "chat", error: "store locked" }],
  });
  await expect(moveConversation("conv-abc-1", "watchman")).rejects.toThrow("store locked");
});

it("keeps the engine's own reason when it refuses", async () => {
  engineAnswering(400, { error: 'unknown scope "D:/x" — known scopes: personal (Personal)' });
  await expect(engineJson("/v1/memory/topics_for?cwd=D%3A%2Fx&text=a")).rejects.toThrow(
    'memory engine answered 400: unknown scope "D:/x"',
  );
});

it("appends actionable guide / next_step from 400/404/409 error bodies", async () => {
  engineAnswering(404, {
    error: "task not found",
    guide: "Call GET /v1/memory/tasks to list active tasks or POST /v1/memory/tasks to create one.",
  });
  await expect(engineJson("/v1/memory/tasks/missing")).rejects.toThrow(
    "memory engine answered 404: task not found — Next step: Call GET /v1/memory/tasks to list active tasks or POST /v1/memory/tasks to create one.",
  );

  engineAnswering(409, {
    error: "cannot approve before real functional tests pass",
    next_step: "Run pending real test rt-2 and POST its result to /v1/memory/tasks/t1/tests.",
  });
  let caught: (Error & { status?: number; guide?: string }) | undefined;
  try {
    await engineJson("/v1/memory/tasks/t1/state", { json: { action: "approve" } });
  } catch (err) {
    caught = err as Error & { status?: number; guide?: string };
  }
  expect(caught?.status).toBe(409);
  expect(caught?.guide).toBe(
    "Run pending real test rt-2 and POST its result to /v1/memory/tasks/t1/tests.",
  );
  expect(caught?.message).toContain(
    "cannot approve before real functional tests pass — Next step: Run pending real test rt-2 and POST its result to /v1/memory/tasks/t1/tests.",
  );
});

it("stops waiting for an engine that doesn't answer", async () => {
  vi.useFakeTimers();
  // An engine that takes the request and never answers, as a stuck one does.
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
        ),
    ),
  );
  const call = fetchEngine("/v1/memory/health", { timeoutMs: 5_000 });
  const settled = expect(call).rejects.toThrow("the memory engine didn't answer within 5 s");
  await vi.advanceTimersByTimeAsync(5_000);
  await settled;
});

it("lets the caller's own cancel through as itself, before the time limit", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
        ),
    ),
  );
  const controller = new AbortController();
  const call = fetchEngine("/v1/memory/graph/export", { signal: controller.signal });
  controller.abort(new Error("left the page"));
  await expect(call).rejects.toThrow("left the page");
});

it("forwards the single ENGINE_TIMEOUT_MS setting via x-incord-timeout-ms header", async () => {
  const asked = engineAnswering(200, { ok: true });
  await fetchEngine("/v1/orch/plan/context");
  const defaultHeaders = new Headers(asked[0].init?.headers);
  expect(defaultHeaders.get(ENGINE_TIMEOUT_HEADER)).toBe(String(ENGINE_TIMEOUT_MS));

  await fetchEngine("/v1/orch/plan/context", {
    headers: { [ENGINE_TIMEOUT_HEADER]: "12000" },
    timeoutMs: 14_000,
  });
  const explicitHeaders = new Headers(asked[1].init?.headers);
  expect(explicitHeaders.get(ENGINE_TIMEOUT_HEADER)).toBe("12000");
});
