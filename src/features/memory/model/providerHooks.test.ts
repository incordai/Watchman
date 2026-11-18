// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: Array<{ path: string; init?: { json?: unknown } }> = [];
let answer: unknown = {};
vi.mock("./memoryEngine", async (actual) => ({
  ...(await actual<typeof import("./memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: { json?: unknown }) => {
    sent.push({ path, init });
    return answer;
  }),
}));

import { switchWorked } from "./claudeMod";
import { fetchProviders, parseProviders, setProviderHooks } from "./providerHooks";

beforeEach(() => {
  sent.length = 0;
  answer = {};
});

describe("the agents that run Incord", () => {
  it("lists the agents the engine names, in its order", async () => {
    answer = {
      providers: [
        { delivery: "hooks", id: "claude", installed: true, label: "Claude Code hooks", on: true, wired: ["C:/h/.claude/settings.json"] },
        { id: "codex", installed: true, label: "Codex hooks", on: false, wired: [] },
        { id: "some-new-agent", installed: false, label: "", wired: [7, "x.json"] },
        { label: "No id" },
      ],
    };
    expect(await fetchProviders()).toEqual([
      { id: "claude", label: "Claude Code hooks", installed: true, on: true, wired: ["C:/h/.claude/settings.json"], delivery: "hooks" },
      { id: "codex", label: "Codex hooks", installed: true, on: false, wired: [], delivery: null },
      { id: "some-new-agent", label: "some-new-agent", installed: false, on: true, wired: ["x.json"], delivery: null },
    ]);
    expect(sent).toEqual([{ path: "/v1/memory/providers", init: undefined }]);
  });

  it("reads nothing out of an answer without a list", () => {
    expect(parseProviders(null)).toEqual([]);
    expect(parseProviders({ providers: "claude" })).toEqual([]);
  });

  it("turns one agent off and shows what the engine changed", async () => {
    answer = {
      ok: true,
      provider: { id: "cursor", installed: true, label: "Cursor hooks", on: false, wired: [] },
      steps: [{ id: "unwire", label: "Hooks removed", status: "ok", detail: "backed up first" }],
    };
    const change = await setProviderHooks("cursor", false);
    expect(sent).toEqual([{ path: "/v1/memory/providers/cursor/hooks", init: { json: { on: false } } }]);
    expect(change.provider?.on).toBe(false);
    expect(switchWorked(change)).toBe(true);
  });

  it("never reads a failed step or a refusal as a switch that worked", async () => {
    answer = { ok: true, provider: null, steps: [{ id: "a", label: "Mod uninstall", status: "failed", detail: "locked" }] };
    expect(switchWorked(await setProviderHooks("claude", false))).toBe(false);
    answer = { ok: false, steps: [] };
    const refused = await setProviderHooks("claude", true);
    expect(refused.provider).toBeNull();
    expect(switchWorked(refused)).toBe(false);
  });

  it("puts an id into the path escaped", async () => {
    answer = { ok: true, steps: [] };
    await setProviderHooks("a/b", true);
    expect(sent[0].path).toBe("/v1/memory/providers/a%2Fb/hooks");
  });
});
