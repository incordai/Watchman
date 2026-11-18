// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * 16-bit little-endian PCM bytes as samples, for the engine's streamed voice
 * (`engineSpeech.ts` synthesizeStream). A network chunk can end in the middle of a sample: its
 * first byte comes back as `rest` and goes in front of the next chunk.
 */
export function pcm16Samples(bytes: Uint8Array, carried: Uint8Array | null): { samples: Float32Array; rest: Uint8Array | null } {
  const all = carried && carried.length ? concatBytes(carried, bytes) : bytes;
  const whole = all.length - (all.length % 2);
  const view = new DataView(all.buffer, all.byteOffset, whole);
  const samples = new Float32Array(whole / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  return { samples, rest: whole < all.length ? all.slice(whole) : null };
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
