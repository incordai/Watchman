// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchAiDna,
  fetchDnaAudit,
  fetchDnaGrants,
  fetchDnaSnapshot,
  putDnaEntry,
  refineAiDna,
  runDnaObserver,
} from "./dnaEngine";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("dnaEngine", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("parses structured { error, guide, next_step } on 403 / 404 responses without throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(
          {
            code: "locked_by_owner",
            error: "entry 'skills' in 'dna_identity' is locked",
            guide: "Owner-locked DNA entries cannot be overwritten by passive observers.",
            next_step: "Pass owner_override=true or unlock first.",
          },
          403,
        ),
      ),
    );

    const res = await putDnaEntry("dna_identity", "skills", { value: "Rust" }, false);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.status).toBe(403);
      expect(res.error.code).toBe("locked_by_owner");
      expect(res.error.error).toMatch(/locked/);
      expect(res.error.guide).toMatch(/Owner-locked/);
      expect(res.error.next_step).toMatch(/owner_override=true/);
    }
  });

  it("returns a guided error when the engine is offline, returns empty body, or returns 404 on observer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Failed to fetch"); }));
    const offline = await fetchDnaSnapshot();
    expect(offline.ok).toBe(false);
    if (!offline.ok) {
      expect(offline.error.code).toBe("engine_offline");
      expect(offline.error.next_step).toMatch(/Inmem/i);
    }

    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));
    const empty = await fetchAiDna();
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error.code).toBe("empty_response");
    }

    vi.stubGlobal("fetch", vi.fn(async () => new Response("Not Found", { status: 404 })));
    const obs404 = await runDnaObserver();
    expect(obs404.ok).toBe(false);
    if (!obs404.ok) {
      expect(obs404.error.status).toBe(404);
      expect(obs404.error.guide).toMatch(/observer/i);
      expect(obs404.error.next_step).toMatch(/\/v1\/memory\/dna\/observe\/run/);
    }
  });

  it("handles unexpected payload shapes safely and round-trips valid responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ unrelated: true })));
    const badSnap = await fetchDnaSnapshot();
    expect(badSnap.ok).toBe(false);

    vi.stubGlobal("fetch", vi.fn(async () => json({ count: 0, grants: [] })));
    const grants = await fetchDnaGrants();
    expect(grants).toEqual({ ok: true, data: { count: 0, grants: [] } });

    vi.stubGlobal("fetch", vi.fn(async () => json({ count: 0, entries: [] })));
    const audit = await fetchDnaAudit(25);
    expect(audit).toEqual({ ok: true, data: { count: 0, entries: [] } });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          exemplar: {
            id: "ex-1",
            category: "care_family",
            situation: "Rain",
            mood_cue: "",
            relationship_tier: "",
            channel: "",
            persona_role: "",
            do_rules: ["Take umbrella"],
            avoid_rules: [],
            example_responses: [],
            source: "owner_refined",
            version: 2,
            updated_at: "2026-11-30T16:00:00Z",
          },
        }),
      ),
    );
    const refined = await refineAiDna({ id: "ex-1", add_do_rules: ["Take umbrella"] });
    expect(refined.ok).toBe(true);
    if (refined.ok) expect(refined.data.exemplar.version).toBe(2);
  });
});
