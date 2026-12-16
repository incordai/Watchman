// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * TypeScript bridge to Watchman's offline Rustpotter wake-word spotter (`src-tauri/src/app/rustpotter_wake.rs`).
 *
 * When the owner has trained a personal `.rpw` wake word (3 quick recordings in Settings › Voice),
 * standby wake-word detection runs purely on local 16 kHz PCM frames in Rust (~1-2% CPU, 0 STT calls).
 * On mobile/web PWA or when no `.rpw` is trained yet, standby cleanly falls back to STT matching.
 */

import { invoke } from "@tauri-apps/api/core";
import { isWebClient } from "../../../platform/web/mode";

export interface RustpotterWakeStatus {
  available: boolean;
  active: boolean;
  loaded_models: string[];
  wakewords_dir: string;
  sample_rate: number;
  samples_per_frame: number;
  threshold: number;
}

export interface RustpotterWakeCheckResult {
  detected: boolean;
  name: string | null;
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
    return res && typeof res.available === "boolean" ? res : INACTIVE_STATUS;
  } catch {
    return INACTIVE_STATUS;
  }
}

export async function enrollRustpotterWakeWord(
  name: string,
  pcmClips: Uint8Array[],
  threshold?: number,
): Promise<RustpotterWakeStatus> {
  if (isWebClient()) {
    throw new Error("Local Rustpotter wake-word training is available on Watchman Desktop.");
  }
  const samplesPcmB64 = pcmClips.map(pcmBytesToBase64);
  return invoke<RustpotterWakeStatus>("wake_rustpotter_enroll", {
    name,
    samplesPcmB64,
    ...(typeof threshold === "number" ? { threshold } : {}),
  });
}

export async function deleteRustpotterWakeWord(name: string): Promise<RustpotterWakeStatus> {
  if (isWebClient()) return INACTIVE_STATUS;
  return invoke<RustpotterWakeStatus>("wake_rustpotter_delete", { name });
}

export async function checkRustpotterWakeWord(
  pcmBytes: Uint8Array,
  threshold?: number,
): Promise<RustpotterWakeCheckResult | null> {
  if (isWebClient()) return null;
  try {
    const res = await invoke<RustpotterWakeCheckResult>("wake_rustpotter_check", {
      pcmI16B64: pcmBytesToBase64(pcmBytes),
      ...(typeof threshold === "number" ? { threshold } : {}),
    });
    return res && typeof res.detected === "boolean" ? res : null;
  } catch {
    return null;
  }
}
