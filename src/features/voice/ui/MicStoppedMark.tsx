// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * The red circle on a microphone button while the owner said "stop": it is
 * listening, and what it hears is thrown away (model/voiceRouter.ts). Normal has
 * no mark; off has the crossed-out microphone. Laid over its button, which must
 * be positioned. The same red as the panel's failure line (VoiceMode.tsx).
 */
export function MicStoppedMark() {
  return (
    <span
      aria-hidden
      data-mic-stopped=""
      className="pointer-events-none absolute inset-0 rounded-full border-2 border-red-500"
    >
      <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-red-500" />
    </span>
  );
}
