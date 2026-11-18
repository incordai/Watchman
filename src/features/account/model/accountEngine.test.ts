// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_EMBED_PACE,
  parseEmbedSettings,
  parsePace,
  parseStopSync,
  parseSyncStatus,
  saveEmbedPace,
  stopCloudSync,
  stopSyncSummary,
  stopSyncWarning,
} from "./accountEngine";

describe("cloud sync status", () => {
  it("reads what `sync_status_handler` writes, health included", () => {
    expect(
      parseSyncStatus({
        linked: true,
        account: "acct-1",
        health: { state: "failing", fails_in_a_row: 3, last_error: "401", last_ok_ms: null, last_fail_ms: 9 },
      }),
    ).toEqual({
      linked: true,
      account: "acct-1",
      health: { state: "failing", failsInARow: 3, lastError: "401", lastOkMs: null, lastFailMs: 9 },
    });
  });

  it("claims nothing about health when an older engine sends none", () => {
    expect(parseSyncStatus({ linked: false })).toEqual({ linked: false, account: "", health: null });
  });

  it("reads an unknown health state as unknown, never as ok", () => {
    expect(parseSyncStatus({ linked: true, health: { state: "weird" } }).health?.state).toBe("unknown");
  });
});

describe("stopping cloud sync", () => {
  it("treats a 200 carrying `error` as NOT stopped", () => {
    const result = parseStopSync({ error: "Couldn't stop cloud sync: disk full" });
    expect(result.stopped).toBe(false);
    expect(stopSyncSummary(result)).toEqual({
      ok: false,
      text: "Cloud sync could not be stopped — this device may still be syncing. (Couldn't stop cloud sync: disk full)",
    });
  });

  it("keeps a failed revocation (null) apart from nothing to revoke (0)", () => {
    const failed = stopSyncSummary(parseStopSync({ linked: false, tokens_revoked: null, recovery_copy: null }));
    expect(failed.ok).toBe(false);
    expect(failed.text).toContain("could NOT be revoked");

    const clean = stopSyncSummary(parseStopSync({ linked: false, tokens_revoked: 0, recovery_copy: null }));
    expect(clean).toEqual({ ok: true, text: "Cloud sync stopped." });
  });

  it("says where the team keys went and how many tokens were revoked", () => {
    const summary = stopSyncSummary(
      parseStopSync({ linked: false, teams_unbound: ["t1"], tokens_revoked: 2, recovery_copy: "C:\\keys.json" }),
    );
    expect(summary.ok).toBe(true);
    expect(summary.text).toContain("copied to C:\\keys.json");
    expect(summary.text).toContain("2 access tokens revoked");
  });

  it("warns with the real team count, without a count when unknown, and not at all for none", () => {
    expect(stopSyncWarning(0)).toBeNull();
    expect(stopSyncWarning(1)).toMatch(/^This will stop syncing 1 team and remove its key/);
    expect(stopSyncWarning(3)).toMatch(/^This will stop syncing 3 teams and remove their keys/);
    expect(stopSyncWarning(null)).toMatch(/^This device's team keys may be removed/);
  });
});

describe("embedding settings", () => {
  it("reads what `get_embed_settings` writes", () => {
    expect(
      parseEmbedSettings({
        api_available: false,
        env_locks: { mode: true, reranker: false },
        local_available: true,
        scope: "global",
        settings: { backfill_rows_per_min: 60, mode: "local", reranker: "fast" },
      }),
    ).toEqual({ mode: "local", modeLocked: true, localAvailable: true, apiAvailable: false, pace: 60 });
  });

  it("hides the pace from an engine without the setting", () => {
    expect(parseEmbedSettings({ settings: { mode: "api" } }).pace).toBeNull();
  });

  it("accepts only whole numbers from 0 to the engine's ceiling", () => {
    expect(parsePace("0")).toBe(0);
    expect(parsePace(" 60 ")).toBe(60);
    expect(parsePace(String(MAX_EMBED_PACE))).toBe(MAX_EMBED_PACE);
    expect(parsePace(String(MAX_EMBED_PACE + 1))).toBeNull();
    for (const bad of ["", "-1", "1.5", "abc", "1e3"]) expect(parsePace(bad)).toBeNull();
  });
});

describe("wire", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stubFetch = (status: number, body: unknown) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  it("stops sync with a POST to the engine's unlink route", async () => {
    const fetch = stubFetch(200, { linked: false, tokens_revoked: 1, recovery_copy: null, teams_unbound: [] });
    const result = await stopCloudSync();
    expect(fetch).toHaveBeenCalledWith(
      "http://127.0.0.1:9180/v1/memory/unlink-account",
      expect.objectContaining({ method: "POST", body: "{}" }),
    );
    expect(result).toMatchObject({ stopped: true, tokensRevoked: 1 });
  });

  it("surfaces the engine's own sentence when it refuses a pace", async () => {
    stubFetch(400, { error: "backfill_rows_per_min must be a whole number from 0 (no limit) to 100000" });
    await expect(saveEmbedPace(5)).rejects.toThrow("backfill_rows_per_min must be a whole number");
  });
});
