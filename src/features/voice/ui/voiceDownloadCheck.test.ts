// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { ModelDownload } from "../model/modelDownloads";
import type { VoiceStatus } from "../model/voiceEngine";
import { nextDownloadCheck } from "./useVoiceStatus";

const status = (over: Partial<VoiceStatus> = {}): VoiceStatus => ({
  available: true,
  installed: false,
  loaded: false,
  device: "",
  servedBy: "none",
  unreachable: "",
  ...over,
});
const download = (state: ModelDownload["state"]): ModelDownload => ({
  state,
  receivedBytes: 0,
  totalBytes: 10,
  reason: "",
  retryInSecs: null,
});

describe("asking again while the speech model downloads", () => {
  it("asks again soon while it is coming, so the microphone turns on with no restart", () => {
    expect(nextDownloadCheck(status({ download: download("downloading") }))).toBe(5_000);
    expect(nextDownloadCheck(status({ download: download("queued") }))).toBe(5_000);
  });

  it("asks rarely while the engine waits to try again", () => {
    expect(nextDownloadCheck(status({ download: download("failed") }))).toBe(60_000);
  });

  it("stops asking once the model is installed, or when the engine reports no download", () => {
    expect(nextDownloadCheck(status({ installed: true, download: download("ready") }))).toBeNull();
    expect(nextDownloadCheck(status())).toBeNull();
    expect(nextDownloadCheck(status({ available: false, download: download("downloading") }))).toBeNull();
  });
});
