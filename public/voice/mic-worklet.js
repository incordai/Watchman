// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Posts the microphone's samples out of the audio thread as they arrive.
// Served from the app itself because the content security policy allows
// scripts only from 'self', so the worklet cannot be a blob: URL.
registerProcessor(
  "watchman-mic",
  class extends AudioWorkletProcessor {
    process(inputs) {
      const channel = inputs[0] && inputs[0][0];
      if (channel) this.port.postMessage(channel.slice(0));
      return true;
    }
  },
);
