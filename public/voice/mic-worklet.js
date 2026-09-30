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
