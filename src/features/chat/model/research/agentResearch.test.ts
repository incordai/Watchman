// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import {
  RESEARCH_SOURCES,
  RESEARCH_TIMEOUT_MS,
  researchRequest,
  runResearch,
  type EngineResearch,
  type ResearchDeps,
} from "./agentResearch";
import { isoDate, row } from "./lookupRow";
import { DEFAULT_RESEARCH_SETTINGS } from "./researchSettings";

/*
 * `watchman app research` (agentResearch.ts). THE ENGINE SERVES RESEARCH (the owner, 2026-11-17): every source is
 * the engine's (`POST /v1/memory/research`, Inmem `agents/research`, whose own tests hold each source's parser
 * against the answers recorded here before, now in its `fixtures/`), x and a paid web search too, with the access
 * Settings › Research saved there. No network: the engine is a fake.
 */

describe("rows", () => {
  // Fails if a row keeps markup, an address that is not http(s), or a date that is not one.
  it("are plain text with an http(s) address and an ISO date or none", () => {
    expect(row({ title: "<b>x</b>", url: "javascript:alert(1)" })).toBeNull();
    expect(row({ title: "", url: "https://a.test/" })).toBeNull();
    expect(row({ title: "<b>Name</b>", url: "https://a.test/", summary: "<i>hi</i>", date: "soon", stars: "1,234" })).toEqual({
      title: "Name",
      url: "https://a.test/",
      summary: "hi",
      date: null,
      stars: 1234,
    });
    for (const date of ["2024", "2026-01", "2026-01-01", "2026-07-18T23:05:13.266456Z"]) expect(isoDate(date)).toBe(date);
    for (const date of ["2024abc", "yesterday", "2026-13-45", 2024]) expect(isoDate(date)).toBeNull();
  });
});

describe("the research action's input", () => {
  // Fails if researchRequest stops agreeing with control_cli.rs check_research.
  it("takes a known source, one line of query and a limit of 1 to 25, 10 by default", () => {
    expect(researchRequest({ source: "npm", query: "  date picker " })).toEqual({ source: "npm", query: "date picker", limit: 10 });
    expect(researchRequest({ source: "arxiv", query: "rag", limit: 25 }).limit).toBe(25);
    expect(() => researchRequest({ source: "paperswithcode", query: "x" })).toThrow(/source must be one of: web, github.*pypi, auto, hf/);
    for (const query of [undefined, "", "   ", "a\nb", "q".repeat(301), 5]) {
      expect(() => researchRequest({ source: "npm", query }), String(query)).toThrow(/query must be one line/);
    }
    for (const limit of [0, 26, 2.5, "5", null]) {
      expect(() => researchRequest({ source: "npm", query: "x", limit }), String(limit)).toThrow(/limit must be/);
    }
  });

  // SPEC CHANGED: the engine serves Reddit comments, YouTube transcripts, Polymarket and all of Hugging Face (the
  // owner, 2026-11-17), and picks for the agent (auto, hf); the list is the engine's own order.
  it("names the same sources as control_cli.rs, in the engine's order", () => {
    expect([...RESEARCH_SOURCES]).toEqual([
      "web",
      "github",
      "hackernews",
      "reddit",
      "reddit-comments",
      "youtube",
      "youtube-transcript",
      "x",
      "polymarket",
      "markets",
      "crypto",
      "edgar",
      "news",
      "docs",
      "github-repos",
      "hf-models",
      "hf-datasets",
      "hf-spaces",
      "hf-papers",
      "hf-paper-search",
      "hf-collections",
      "semantic-scholar",
      "openalex",
      "arxiv",
      "crates",
      "npm",
      "pypi",
      "auto",
      "hf",
    ]);
  });
});

function fakeEngine() {
  return vi.fn<EngineResearch>(async (request) => ({
    source: request.source,
    query: request.query,
    rows: [{ title: "react", url: "https://www.npmjs.com/package/react", summary: "", date: null, version: "19.3.1", licence: "MIT" }],
    note: "from the engine",
  }));
}

function deps(overrides: Partial<ResearchDeps> = {}): ResearchDeps {
  return { settings: { ...DEFAULT_RESEARCH_SETTINGS, windowDays: 14 }, engine: fakeEngine(), ...overrides };
}

describe("a research call", () => {
  // SPEC CHANGED: x and a paid web search were read here, through Watchman's connector and key; the engine reads
  // them now with the access Settings › Research saved there, so every source goes to the engine.
  // Fails if any source is read here instead, or the engine is not asked for the window Settings › Research sets,
  // or its answer does not reach the agent as it is.
  it("asks the engine for every source, for the window Settings sets", async () => {
    for (const source of RESEARCH_SOURCES) {
      const engine = fakeEngine();
      const answer = await runResearch({ source, query: "react", limit: 2 }, deps({ engine }));
      expect(engine.mock.calls[0]?.[0], source).toEqual({ source, query: "react", limit: 2, days: 14 });
      expect(answer).toMatchObject({ source, note: "from the engine", rows: [{ title: "react", version: "19.3.1" }] });
    }
  });

  // Fails if the engine's refusal (a key it needs, a pace used up, no X connector) is lost or reworded.
  it("passes the engine's refusal on as it is", async () => {
    const engine = vi.fn<EngineResearch>(async () => {
      throw new Error("memory engine answered 400: crates allows 1 request every 1 s and that is used up; try again in 1 s");
    });
    await expect(runResearch({ source: "crates", query: "serde", limit: 3 }, deps({ engine }))).rejects.toThrow(/try again in 1 s/);
  });

  // Fails if a call can hang the agent past the window's own wait (control.rs RESEARCH_WORST is 40 s).
  it("gives up on a silent engine within its timeout", async () => {
    vi.useFakeTimers();
    try {
      const engine = vi.fn<EngineResearch>(() => new Promise(() => {}));
      const call = runResearch({ source: "npm", query: "x", limit: 1 }, deps({ engine }));
      const seen = expect(call).rejects.toThrow(/did not answer within 38 s/);
      await vi.advanceTimersByTimeAsync(RESEARCH_TIMEOUT_MS);
      await seen;
    } finally {
      vi.useRealTimers();
    }
  });
});
