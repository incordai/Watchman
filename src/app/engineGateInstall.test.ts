// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The first install downloads the search model while the engine is down: the screen follows its lines.
import { describe, expect, it } from "vitest";
import { model_packs } from "../../src-tauri/memory-engine.json";
import {
  downloadText,
  installDownload,
  loadingText,
  percentReady,
  terminalLines,
  type EngineProgress,
  type EngineReady,
  type EngineStage,
} from "./engineGate";

const PATHS = ["/v1/memory/health", "/v1/memory/skills", "/v1/memory/user/profile", "/v1/memory/rules", "/v1/memory/catalog", "/v1/owner/pending"];
const down: EngineReady = { ready: false, waiting: PATHS, total: PATHS.length, overdue: false };
const engine = (stage: EngineStage, output: string[]): EngineProgress => ({ stage, message: "", output });
const SEARCH_BYTES = model_packs.find((p) => p.id === "search")!.archive_bytes;
const pct = (n: number) => `The search model is downloading (${n}%); it works when that finishes.`;
const BEGUN = "downloading the search model (0.7 GB) from https://example.invalid/m.tar.gz ...";

describe("the install's search model download", () => {
  it("reads the percent and the bytes from the engine's newest download line", () => {
    const d = installDownload(engine("preparing", [BEGUN, pct(10), pct(37)]));
    expect(d).toEqual({ percent: 37, receivedBytes: Math.round(SEARCH_BYTES * 0.37), totalBytes: SEARCH_BYTES, settingUp: false });
    expect(downloadText(d!)).toBe("Downloading the search model, 256 MB of 692 MB (37%)");
  });

  it("is at the start on the first line, and setting up when the archive is whole", () => {
    expect(installDownload(engine("preparing", ["checking", BEGUN]))).toMatchObject({ percent: 0, receivedBytes: 0 });
    const whole = installDownload(engine("preparing", [BEGUN, pct(99), "The search model has downloaded and is being set up."]));
    expect(whole).toMatchObject({ percent: 100, settingUp: true });
    expect(downloadText(whole!)).toBe("Setting up the search model");
  });

  it("is none when the model was already there, is installed, or the engine is not preparing", () => {
    expect(installDownload(engine("preparing", ["search model already present at /x — skipping"]))).toBeNull();
    expect(installDownload(engine("preparing", [BEGUN, pct(50), "model installed to /x"]))).toBeNull();
    expect(installDownload(engine("starting", [BEGUN, pct(50)]))).toBeNull();
    expect(installDownload(engine("preparing", ["some other line"]))).toBeNull();
    expect(installDownload(null)).toBeNull();
  });

  it("moves the start percent as the bytes arrive, instead of holding the 5 % of the prepare step", () => {
    const at = (n: number) => percentReady(down, engine("preparing", [BEGUN, pct(n)]), null);
    const before = percentReady(down, engine("preparing", []), null);
    expect(at(0)).toBe(before);
    expect(at(25)).toBeGreaterThan(before);
    expect(at(50)).toBeGreaterThan(at(25));
    expect(at(99)).toBeGreaterThan(at(50));
    expect(at(100)).toBeLessThan(100);
  });

  it("says the megabytes and the percent on the start line and in the terminal", () => {
    const e = engine("preparing", [BEGUN, pct(37)]);
    expect(loadingText(down, e)).toMatch(/Downloading the search model, 256 MB of 692 MB \(37%\)$/);
    const line = terminalLines(down, e, null, null).find((l) => l.name === "memory engine");
    expect(line?.detail).toBe("downloading 256 MB / 692 MB · 37%");
  });
});
