// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";

/*
 * The models the Incord engine keeps (speech, voice, the local language model,
 * text recognition, search) and where each one stands. The engine fetches them
 * itself, in the background, one at a time, and says here what it is doing:
 * downloading with its progress, failed with the reason, or ready. Watchman
 * downloads nothing and writes nothing; it only reads this and says it plainly.
 */

export type DownloadState =
  | "ready"
  | "queued"
  | "downloading"
  | "installing"
  | "failed"
  | "low_disk"
  | "blocked"
  | "none";

const STATES: readonly DownloadState[] = [
  "ready",
  "queued",
  "downloading",
  "installing",
  "failed",
  "low_disk",
  "blocked",
  "none",
];

export interface ModelDownload {
  state: DownloadState;
  receivedBytes: number;
  totalBytes: number;
  /** Why it is not here, in words a person can act on; "" when there is no problem. */
  reason: string;
  /** Seconds until the engine tries again, when it is waiting to. */
  retryInSecs: number | null;
}

export interface EngineModel {
  /** "search", "text", "speech", "voice" or "language". */
  id: string;
  label: string;
  download: ModelDownload;
  /**
   * What the engine runs on for this model ("fast", "small" or "both" for the speech ids; the
   * engine's newer status says it). Absent from an engine too old to; `engineGate.ts` `counted`
   * reads it to tell a speech model nobody chose from one that is coming.
   */
  choice?: string;
  /**
   * Whether it has answered a real call since the engine started (`models/warm.rs`): the loading screen waits on it. Absent
   * from an engine too old to say, which is then not waited on (`engineGate.ts` `warmedUp`).
   */
  warm?: ModelWarm;
}

export type WarmState = "none" | "warming" | "warm" | "failed" | "exempt";

export interface ModelWarm {
  state: WarmState;
  /** Why it could not warm, in words; "" otherwise. */
  reason: string;
}

const WARM_STATES: readonly WarmState[] = ["none", "warming", "warm", "failed", "exempt"];

/** The engine's `warm` object; undefined when the engine did not send a usable one. */
export function parseWarm(body: unknown): ModelWarm | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const w = record(body);
  const state = WARM_STATES.find((s) => s === w.state);
  if (!state) return undefined;
  return { state, reason: typeof w.reason === "string" ? w.reason : "" };
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

/** The engine's `download` object; null when the engine did not send one (an older engine). */
export function parseDownload(body: unknown): ModelDownload | null {
  if (typeof body !== "object" || body === null) return null;
  const d = record(body);
  const state = STATES.find((s) => s === d.state);
  if (!state) return null;
  return {
    state,
    receivedBytes: count(d.received_bytes),
    totalBytes: count(d.total_bytes),
    reason: typeof d.reason === "string" ? d.reason : "",
    retryInSecs: typeof d.retry_in_secs === "number" ? count(d.retry_in_secs) : null,
  };
}

export function parseModels(body: unknown): EngineModel[] {
  const list = record(body).models;
  if (!Array.isArray(list)) return [];
  const models: EngineModel[] = [];
  for (const item of list) {
    const m = record(item);
    const download = parseDownload(m.download);
    if (typeof m.id !== "string" || typeof m.label !== "string" || !download) continue;
    const warm = parseWarm(m.warm);
    models.push({
      id: m.id,
      label: m.label,
      download,
      ...(warm ? { warm } : {}),
      ...(typeof m.choice === "string" && m.choice.trim() ? { choice: m.choice.trim() } : {}),
    });
  }
  return models;
}

/** An engine without the route has no models to report (it also fetches none). */
export async function fetchModels(): Promise<EngineModel[]> {
  try {
    return parseModels(await engineJson(ENGINE_API.voice.models));
  } catch (reason) {
    if (reason instanceof Error && /\b404\b/.test(reason.message)) return [];
    throw reason;
  }
}

/** Whole percent downloaded, or null when the size is not known yet. */
export function percentDone(d: ModelDownload): number | null {
  if (d.totalBytes <= 0) return null;
  return Math.min(100, Math.floor((d.receivedBytes * 100) / d.totalBytes));
}

/** The engine is working on it now or about to: worth asking again soon. */
export function isUnderWay(d: ModelDownload): boolean {
  return d.state === "queued" || d.state === "downloading" || d.state === "installing";
}

/** Not here, and the engine will try again by itself later. */
export function isWaiting(d: ModelDownload): boolean {
  return d.state === "failed" || d.state === "low_disk" || d.state === "blocked";
}

function waitText(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} seconds`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} minutes`;
  return `${Math.round(seconds / 3600)} hours`;
}

/** One plain sentence on where a model stands. `label` is e.g. "The speech model". */
export function downloadSentence(d: ModelDownload, label: string): string {
  switch (d.state) {
    case "ready":
      return `${label} is ready.`;
    case "queued":
      return `${label} will start downloading shortly.`;
    case "downloading": {
      const pct = percentDone(d);
      return pct === null
        ? `${label} is downloading.`
        : `${label} is downloading (${pct}%). It works when that finishes.`;
    }
    case "installing":
      return `${label} has downloaded and is being set up.`;
    case "failed":
    case "low_disk":
    case "blocked": {
      const why = d.reason || "it could not be downloaded.";
      const again =
        d.retryInSecs === null ? "" : ` The engine tries again in ${waitText(d.retryInSecs)}.`;
      return `${label} is not here yet: ${why}${again}`;
    }
    case "none":
      return `${label} is not installed.`;
  }
}

/**
 * Why there is no speech model, for the microphone. The engine downloads it by
 * itself, so this says where that stands; an engine too old to report it is
 * told apart, because only a newer engine fetches anything.
 */
export function speechUnavailableText(download: ModelDownload | undefined): string {
  if (!download) {
    return "This Incord engine has no speech model, and it is too old to download one. Updating Watchman installs an engine that does.";
  }
  return `${downloadSentence(download, "The speech model")} The microphone works once it is ready.`;
}
