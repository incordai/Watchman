// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { expect, it } from "vitest";
import { guardedFetch, targetsLiveEngine } from "./testLiveEngineGuard";

it("is the fetch every test without its own stub gets", () => {
  expect(globalThis.fetch).toBe(guardedFetch);
});

it("answers a request to the running engine itself, refused, without sending it", async () => {
  // The engine refuses an unkeyed call with 401 too, so the guard's own words
  // are what show the request never left this process.
  const reply = await globalThis.fetch("http://127.0.0.1:9180/v1/owner/key");
  expect(reply.status).toBe(401);
  expect(await reply.json()).toEqual({ error: "unit tests never reach the running engine" });
});

it("knows the engine by its port on this machine, under every local name", () => {
  for (const url of ["http://127.0.0.1:9180/x", "http://localhost:9180/x", "http://[::1]:9180/x"]) {
    expect(targetsLiveEngine(url)).toBe(true);
  }
  expect(targetsLiveEngine(new Request("http://127.0.0.1:9180/v1/memory/health"))).toBe(true);
  for (const url of ["http://127.0.0.1:5173/x", "https://example.com:9180/x", "not a url"]) {
    expect(targetsLiveEngine(url)).toBe(false);
  }
});
