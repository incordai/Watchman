// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// A unit test must never reach the owner's running engine. Eleven test files
// did, unmocked (found 2026-10-22): mounting the composer, the approval card,
// the orchestration flow and the settings views fetched skills, speech status,
// the user profile and the owner key from 127.0.0.1:9180. They were refused
// with 401 because the tests carry no key; with one, they would have read the
// owner's real data. Every request to the engine's port through the real
// network fetch is answered HERE, without leaving the process, with the same
// 401 those tests always got — so no test changes behaviour and none can reach
// the engine, now or later. A test that stubs fetch is answered by its stub.
import { afterEach, beforeEach } from "vitest";

const ENGINE_PORT = "9180";
const networkFetch = globalThis.fetch;

/** Whether `input` is a request to the engine on this machine. */
export function targetsLiveEngine(input: unknown): boolean {
  const raw = input instanceof Request ? input.url : String(input);
  try {
    const url = new URL(raw);
    return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.port === ENGINE_PORT;
  } catch {
    return false;
  }
}

/** The answer a test gets from the engine: refused, as an unkeyed caller is. */
export const engineRefusal = () =>
  new Response(JSON.stringify({ error: "unit tests never reach the running engine" }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });

export const guardedFetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
  targetsLiveEngine(input) ? Promise.resolve(engineRefusal()) : networkFetch(input, init)) as typeof fetch;

beforeEach(() => {
  // Only the real network fetch is replaced: a file that stubbed fetch at
  // load already answers its own requests.
  if (typeof networkFetch === "function" && globalThis.fetch === networkFetch) {
    globalThis.fetch = guardedFetch;
  }
});

afterEach(() => {
  if (globalThis.fetch === guardedFetch) globalThis.fetch = networkFetch;
});
