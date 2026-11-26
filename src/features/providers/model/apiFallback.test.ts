// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined as unknown);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args), isTauri: () => true }));
import { addApiService, moved, saveApiFallback, withEntry } from "./apiFallback";

// The owner, 2026-11-27: when an API fails, Incode tries the chosen API models first, in order; more free API services
// can be added as the last fallback.
describe("the API fallback list", () => {
  it("adds an entry once, at the end", () => {
    expect(withEntry(["a::x"], "b::y:free")).toEqual(["a::x", "b::y:free"]);
    expect(withEntry(["a::x"], " a::x ")).toEqual(["a::x"]);
    expect(withEntry(["a::x"], "  ")).toEqual(["a::x"]);
  });

  it("moves an entry up or down, never past either end", () => {
    expect(moved(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moved(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moved(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(moved(["a", "b"], 1, 1)).toEqual(["a", "b"]);
  });

  it("saves the order and adds a service through Watchman's native side, never with a key", async () => {
    await saveApiFallback(["router::free/m:free"]);
    expect(invoke).toHaveBeenCalledWith("incode_api_fallback_set", { entries: ["router::free/m:free"] });
    const service = { name: "free-nim", group: "Free NIM", format: "openai" as const, url: "https://x.invalid/v1", key_env: "FREE_NIM_KEY", model: "m" };
    await addApiService(service);
    expect(invoke).toHaveBeenCalledWith("incode_api_service_add", { service });
    expect(JSON.stringify(invoke.mock.calls)).not.toMatch(/sk-|Bearer/);
  });
});
