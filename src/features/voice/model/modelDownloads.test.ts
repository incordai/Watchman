// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  downloadSentence,
  fetchModels,
  isUnderWay,
  isWaiting,
  parseDownload,
  parseModels,
  percentDone,
  speechUnavailableText,
  type ModelDownload,
} from "./modelDownloads";
import { parseVoiceStatus } from "./voiceEngine";

const reply = (status: number, body: unknown) =>
  vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

const download = (over: Partial<ModelDownload> = {}): ModelDownload => ({
  state: "downloading",
  receivedBytes: 50,
  totalBytes: 200,
  reason: "",
  retryInSecs: null,
  ...over,
});

describe("model downloads, as the engine reports them", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the engine's download object", () => {
    expect(
      parseDownload({ state: "failed", received_bytes: 1, total_bytes: 2, reason: "No.", retry_in_secs: 90 }),
    ).toEqual({ state: "failed", receivedBytes: 1, totalBytes: 2, reason: "No.", retryInSecs: 90 });
    expect(parseDownload({ state: "ready", received_bytes: 5, total_bytes: 5 })).toEqual({
      state: "ready",
      receivedBytes: 5,
      totalBytes: 5,
      reason: "",
      retryInSecs: null,
    });
  });

  it("does not guess a state the engine did not send", () => {
    expect(parseDownload({ state: "teleporting" })).toBeNull();
    expect(parseDownload(null)).toBeNull();
    expect(parseDownload("ready")).toBeNull();
  });

  it("lists the models with a readable download, and skips a malformed one", () => {
    const models = parseModels({
      models: [
        { id: "speech", label: "The speech model", download: { state: "downloading", received_bytes: 10, total_bytes: 100 } },
        { id: "voice", label: "The voice model" },
        { label: "No id", download: { state: "ready" } },
      ],
    });
    expect(models.map((m) => m.id)).toEqual(["speech"]);
    expect(parseModels({})).toEqual([]);
  });

  it("keeps the choice the engine says for a model, and none for an engine that does not", () => {
    const models = parseModels({
      models: [
        { id: "speech", label: "Fast", download: { state: "ready" }, choice: " small " },
        { id: "voice", label: "Voice", download: { state: "ready" }, choice: null },
        { id: "text", label: "Text", download: { state: "ready" } },
      ],
    });
    expect(models.map((m) => m.choice)).toEqual(["small", undefined, undefined]);
    expect("choice" in models[1]).toBe(false);
  });

  it("asks the models route, and an engine without it has no models to report", async () => {
    const ok = reply(200, { models: [{ id: "speech", label: "S", download: { state: "ready" } }] });
    vi.stubGlobal("fetch", ok);
    await expect(fetchModels()).resolves.toHaveLength(1);
    expect(String((ok.mock.calls[0] as unknown as [string])[0])).toMatch(/\/v1\/memory\/models\/status$/);
    vi.stubGlobal("fetch", reply(404, { error: "not found" }));
    await expect(fetchModels()).resolves.toEqual([]);
  });

  it("computes whole percent and says nothing before the size is known", () => {
    expect(percentDone(download())).toBe(25);
    expect(percentDone(download({ receivedBytes: 999, totalBytes: 200 }))).toBe(100);
    expect(percentDone(download({ totalBytes: 0 }))).toBeNull();
  });

  it("says in plain words where a model stands", () => {
    expect(downloadSentence(download(), "The speech model")).toBe(
      "The speech model is downloading (25%). It works when that finishes.",
    );
    expect(downloadSentence(download({ state: "ready" }), "The speech model")).toBe("The speech model is ready.");
    expect(
      downloadSentence(
        download({ state: "failed", reason: "It is not on the download server yet.", retryInSecs: 1800 }),
        "The voice model",
      ),
    ).toBe("The voice model is not here yet: It is not on the download server yet. The engine tries again in 30 minutes.");
    expect(
      downloadSentence(download({ state: "low_disk", reason: "Not enough free disk space: 2.0 GB are needed and 1.0 GB are free." }), "The local language model"),
    ).toContain("Not enough free disk space");
  });

  it("tells a model coming from one waiting to be tried again", () => {
    expect(isUnderWay(download())).toBe(true);
    expect(isUnderWay(download({ state: "queued" }))).toBe(true);
    expect(isUnderWay(download({ state: "failed" }))).toBe(false);
    expect(isWaiting(download({ state: "failed" }))).toBe(true);
    expect(isWaiting(download({ state: "low_disk" }))).toBe(true);
    expect(isWaiting(download({ state: "ready" }))).toBe(false);
  });

  it("never tells the owner that updating Watchman brings a model the engine is fetching", () => {
    expect(speechUnavailableText(download())).not.toMatch(/updating watchman/i);
    expect(speechUnavailableText(download())).toContain("downloading (25%)");
    // Only an engine too old to report downloads is told apart.
    expect(speechUnavailableText(undefined)).toMatch(/too old/);
  });

  it("carries the speech model's download in the microphone's status", () => {
    const s = parseVoiceStatus({
      available: false,
      served_by: "none",
      download: { state: "downloading", received_bytes: 1, total_bytes: 4 },
    });
    expect(s.installed).toBe(false);
    expect(s.download?.state).toBe("downloading");
  });
});
