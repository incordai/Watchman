// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { DEFAULT_RESEARCH_SETTINGS, type ResearchSettings } from "./researchSettings";
import { engineChoices, engineUsage, syncResearchToEngine, usedOf, type SyncDeps } from "./researchEngineSync";

/*
 * Settings › Research reaching the memory engine (the owner, 2026-11-17: the engine serves research with Watchman
 * closed). The non-secret choices go from here (`POST /v1/memory/research/settings`); the keys and the connectors'
 * access are copied by Watchman's Rust (`research_engine_sync`), which is asked by connector id only. No network:
 * the engine and the Rust command are stand-ins.
 */

const settings = (over: Partial<ResearchSettings> = {}): ResearchSettings => ({ ...DEFAULT_RESEARCH_SETTINGS, ...over });

function deps(over: Partial<SyncDeps> = {}) {
  const engine = vi.fn(async () => ({}));
  const sync = vi.fn(async () => ({ saved: ["brave"], removed: [], left: [] }));
  return { engine, sync, ...over } as SyncDeps & { engine: typeof engine; sync: typeof sync };
}

describe("the choices the engine keeps", () => {
  // Fails if the engine is told of a paid use the owner did not allow, or of a choice it does not know.
  it("are the web search chosen and the providers allowed past their free quota", () => {
    expect(engineChoices(settings())).toEqual({ web_search: "builtin", allow_paid: [] });
    expect(engineChoices(settings({ webSearch: "brave", allowPaid: { brave: true, exa: false, tavily: true } }))).toEqual({
      web_search: "brave",
      allow_paid: ["brave", "tavily"],
    });
  });
});

describe("a sync", () => {
  // Fails if a key or a secret could pass through this side: only connector ids are handed to the Rust command.
  it("sends the choices to the engine and asks Watchman's Rust for the keys by connector id only", async () => {
    const d = deps();
    const report = await syncResearchToEngine(settings({ webSearch: "exa", connectors: { github: "gh-1", x: "x-1" } }), d);
    expect(d.engine).toHaveBeenCalledWith("/v1/memory/research/settings", { json: { web_search: "exa", allow_paid: [] } });
    expect(d.sync).toHaveBeenCalledWith({ githubConnectorId: "gh-1", xConnectorId: "x-1" });
    expect(report).toEqual({ saved: ["brave"], removed: [], left: [] });
  });

  it("asks with no connector when none is picked", async () => {
    const d = deps();
    await syncResearchToEngine(settings(), d);
    expect(d.sync).toHaveBeenCalledWith({ githubConnectorId: null, xConnectorId: null });
  });

  // Fails if one half failing hides the other, or the failure is not said.
  it("does both halves even when one fails, and says what failed", async () => {
    const d = deps({
      engine: vi.fn(async () => {
        throw new Error("memory engine answered 403: owner only");
      }),
    });
    await expect(syncResearchToEngine(settings(), d)).rejects.toThrow(/research settings: memory engine answered 403/);
    expect(d.sync).toHaveBeenCalled();
  });
});

describe("usage, as the engine counts it", () => {
  it("reads each provider's counts, and the one for its free quota's period", async () => {
    const usage = await engineUsage({
      engine: async () => ({ web_search: "brave", allow_paid: [], usage: { brave: { day_count: 2, month_count: 40, total: 90 }, exa: "junk" } }),
    });
    expect(usage).toEqual({ brave: { day_count: 2, month_count: 40, total: 90 } });
    expect(usedOf(usage.brave, "day")).toBe(2);
    expect(usedOf(usage.brave, "month")).toBe(40);
    expect(usedOf(usage.brave, "once")).toBe(90);
    expect(usedOf(undefined, "month")).toBe(0);
  });
});
