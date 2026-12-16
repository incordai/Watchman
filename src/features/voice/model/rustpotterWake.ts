// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * TypeScript bridge to Watchman's offline Rustpotter acoustic spotter (`src-tauri/src/app/rustpotter_wake.rs`).
 *
 * Supports three strictly isolated categories in one pure-Rust detector (<5 ms, 0 STT calls):
 * - `"wake"` — standby & sleep wake word (e.g. "Hey Uma")
 * - `"voice_cmd"` — Watchman's 12 voice activity commands + spoken send ("stop", "quiet", "sleep", "wake up", "approve", "deny", "send it", ...)
 * - `"incu_shortcut"` — fixed repeatable desktop/web shortcuts ("open chrome", "close chrome", "open x.com", "scroll down", "undo", ...)
 */

import { invoke } from "@tauri-apps/api/core";
import { isWebClient } from "../../../platform/web/mode";

export type RustpotterCategory = "wake" | "voice_cmd" | "incu_shortcut";

export interface RustpotterModelMeta {
  slug: string;
  label: string;
  phrase: string;
  category: RustpotterCategory;
  threshold: number;
}

export interface RustpotterWakeStatus {
  available: boolean;
  active: boolean;
  loaded_models: string[];
  models: RustpotterModelMeta[];
  wakewords_dir: string;
  sample_rate: number;
  samples_per_frame: number;
  threshold: number;
}

export interface RustpotterWakeCheckResult {
  detected: boolean;
  slug: string | null;
  name: string | null;
  phrase: string | null;
  category: RustpotterCategory | null;
  score: number;
  avg_score: number;
  matched_at_ms: number;
  clip_ms: number;
  loaded_models: number;
}

const INACTIVE_STATUS: RustpotterWakeStatus = {
  available: false,
  active: false,
  loaded_models: [],
  models: [],
  wakewords_dir: "",
  sample_rate: 16_000,
  samples_per_frame: 480,
  threshold: 0.5,
};

/** Encodes a `Uint8Array` (raw 16 kHz mono signed-16 LE PCM) into base64 without stack overflow. */
export function pcmBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(binary);
}

export async function getRustpotterWakeStatus(): Promise<RustpotterWakeStatus> {
  if (isWebClient()) return INACTIVE_STATUS;
  try {
    const res = await invoke<RustpotterWakeStatus>("wake_rustpotter_status");
    return res && typeof res.available === "boolean"
      ? { ...res, models: Array.isArray(res.models) ? res.models : [] }
      : INACTIVE_STATUS;
  } catch {
    return INACTIVE_STATUS;
  }
}

export async function enrollRustpotterWakeWord(
  name: string,
  pcmClips: Uint8Array[],
  options?: {
    threshold?: number;
    category?: RustpotterCategory;
    phrase?: string;
  },
): Promise<RustpotterWakeStatus> {
  if (isWebClient()) {
    throw new Error("Local Rustpotter acoustic training is available on Watchman Desktop.");
  }
  const samplesPcmB64 = pcmClips.map(pcmBytesToBase64);
  return invoke<RustpotterWakeStatus>("wake_rustpotter_enroll", {
    name,
    samplesPcmB64,
    ...(typeof options?.threshold === "number" ? { threshold: options.threshold } : {}),
    ...(options?.category ? { category: options.category } : {}),
    ...(options?.phrase ? { phrase: options.phrase } : {}),
  });
}

export async function deleteRustpotterWakeWord(name: string): Promise<RustpotterWakeStatus> {
  if (isWebClient()) return INACTIVE_STATUS;
  return invoke<RustpotterWakeStatus>("wake_rustpotter_delete", { name });
}

export async function checkRustpotterWakeWord(
  pcmBytes: Uint8Array,
  options?: {
    threshold?: number;
    categories?: RustpotterCategory[];
    skipDenoise?: boolean;
  },
): Promise<RustpotterWakeCheckResult | null> {
  if (isWebClient()) return null;
  try {
    const res = await invoke<RustpotterWakeCheckResult>("wake_rustpotter_check", {
      pcmI16B64: pcmBytesToBase64(pcmBytes),
      ...(typeof options?.threshold === "number" ? { threshold: options.threshold } : {}),
      ...(options?.categories?.length ? { categories: options.categories } : {}),
      ...(typeof options?.skipDenoise === "boolean" ? { skipDenoise: options.skipDenoise } : {}),
    });
    return res && typeof res.detected === "boolean" ? res : null;
  } catch {
    return null;
  }
}
