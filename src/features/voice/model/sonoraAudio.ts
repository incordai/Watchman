// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * TypeScript bridge to Watchman's pure-Rust WebRTC audio denoiser (`src-tauri/src/app/sonora_audio.rs`).
 *
 * Cleans 16 kHz mono PCM16 LE voice phrases (High-Pass Filter + WebRTC Noise Suppression + AGC2)
 * once per captured utterance before both `rustpotter` acoustic triggers and STT transcription.
 */

import { invoke } from "@tauri-apps/api/core";
import { isWebClient } from "../../../platform/web/mode";
import { pcmBytesToBase64 } from "./rustpotterWake";
import { loadVoicePreferences } from "./voicePreferences";

export interface DenoisedVoicePcm {
  pcm: Uint8Array;
  denoised: boolean;
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Denoises a 16 kHz mono signed-16 LE PCM clip through Rust `sonora` WebRTC APM.
 * Safely passes through raw PCM on web clients, when disabled in preferences, or on error.
 */
export async function denoiseVoicePcm(pcm: Uint8Array): Promise<DenoisedVoicePcm> {
  if (pcm.byteLength < 320 || isWebClient() || !loadVoicePreferences().noiseSuppression) {
    return { pcm, denoised: false };
  }
  try {
    const cleanedB64 = await invoke<string>("voice_sonora_denoise", {
      pcmI16B64: pcmBytesToBase64(pcm),
    });
    if (typeof cleanedB64 === "string" && cleanedB64.length > 0) {
      const cleaned = base64ToBytes(cleanedB64);
      if (cleaned.byteLength > 0) {
        return { pcm: cleaned, denoised: true };
      }
    }
  } catch {
    // Never block voice transcription if the local denoiser fails or is unavailable.
  }
  return { pcm, denoised: false };
}
