// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Watchman Live — MoQ / hang.live Audio Pipeline & Opus Decoder Bus.
 *
 * Mirrors `moq-dev/hang.live`'s audio graph (`@moq/publish` Opus AudioEncoder ->
 * MoQ packet frames -> `@moq/watch` Opus AudioDecoder -> decoded PCM AudioNode).
 *
 * When Live is active, this single engine owns the microphone capture and any
 * remote MoQ peer `AudioNode`s (`WatchBroadcast.audio.root`), feeding:
 *   1. The spatial canvas audio ripple & Uma mouth level (`AnalyserNode`),
 *   2. The Zoom-style `MeetingRecorder` (`mixNode`, zero duplicate mic opens),
 *   3. Uma's live voice recognizer (`subscribeDecodedPcm` -> 16 kHz mono PCM
 *      from the MoQ/hang.live decoder instead of opening a separate raw STT mic).
 */

import { resampleTo16k, type Capture } from "../../voice/model/dictation";

export type LiveMoqAudioMode = "moq-opus-webcodecs" | "hang-audio-root";

export interface MoqEncodedAudioPacket {
  data: Uint8Array;
  timestampUs: number;
  durationUs: number;
  codec: "opus";
  sampleRate: number;
  channels: number;
}

export interface LiveMoqAudioOptions {
  /** Optional hook receiving encoded Opus packets ready for MoQ QUIC transport. */
  onEncodedMoqPacket?: (packet: MoqEncodedAudioPacket) => void;
  /** Optional callback when the active decoder mode changes. */
  onModeChange?: (mode: LiveMoqAudioMode) => void;
}

const WORKLET_URL = `${import.meta.env.BASE_URL}voice/mic-worklet.js`;
const OPUS_FRAME_MS = 20;

function hasWebCodecsAudio(): boolean {
  return (
    typeof AudioEncoder === "function" &&
    typeof AudioDecoder === "function" &&
    typeof EncodedAudioChunk === "function" &&
    typeof AudioData === "function"
  );
}

/**
 * Concatenates queued float32 blocks into fixed `frameSamples` slices (20 ms for Opus).
 */
export class FrameChunker {
  private buffer: Float32Array;
  private filled = 0;

  constructor(readonly frameSamples: number) {
    this.buffer = new Float32Array(Math.max(1, frameSamples));
  }

  push(samples: Float32Array, onFrame: (frame: Float32Array) => void): void {
    let offset = 0;
    while (offset < samples.length) {
      const need = this.frameSamples - this.filled;
      const take = Math.min(need, samples.length - offset);
      this.buffer.set(samples.subarray(offset, offset + take), this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === this.frameSamples) {
        onFrame(this.buffer.slice(0));
        this.filled = 0;
      }
    }
  }

  reset(): void {
    this.filled = 0;
  }
}

export class LiveMoqAudioEngine {
  private ctx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micGain: GainNode | null = null;
  private mixRoot: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserBuf: Uint8Array | null = null;
  private worklet: AudioWorkletNode | null = null;
  private remoteBridges = new Map<string, { node: AudioNode; bridge?: MediaStreamAudioSourceNode }>();

  private encoder: AudioEncoder | null = null;
  private decoder: AudioDecoder | null = null;
  private chunker: FrameChunker | null = null;
  private timestampUs = 0;
  private codecSampleRate = 48_000;
  private codecActive = false;
  private currentMode: LiveMoqAudioMode = "hang-audio-root";

  private muted = false;
  private started = false;
  private startPromise: Promise<void> | null = null;
  private subscribers = new Set<(samples16k: Float32Array) => void>();

  constructor(private readonly options: LiveMoqAudioOptions = {}) {}

  get mode(): LiveMoqAudioMode {
    return this.currentMode;
  }

  get active(): boolean {
    return this.started;
  }

  /** Shared WebAudio bus carrying local mic + attached remote MoQ peer audio. */
  get mixNode(): AudioNode | null {
    return this.mixRoot;
  }

  /** Underlying live microphone MediaStream (so MoQ room publishing reuses it without reopening the mic). */
  get mediaStream(): MediaStream | null {
    return this.micStream;
  }

  get audioContext(): AudioContext | null {
    return this.ctx;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.micGain && this.ctx) {
      this.micGain.gain.setValueAtTime(muted ? 0 : 1, this.ctx.currentTime);
    }
  }

  /** Current live RMS audio level (`0..1`) from the decoded Live audio bus. */
  readLevel(): number {
    if (!this.analyser || !this.analyserBuf || this.muted) return 0;
    this.analyser.getByteTimeDomainData(this.analyserBuf);
    let sum = 0;
    for (let i = 0; i < this.analyserBuf.length; i++) {
      const d = (this.analyserBuf[i] - 128) / 128;
      sum += d * d;
    }
    return Math.min(1, Math.sqrt(sum / this.analyserBuf.length) * 4.5);
  }

  /** Starts the single Live microphone capture + MoQ Opus codec/decoder pipeline. */
  async start(): Promise<void> {
    if (this.started) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async startInternal(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw Object.assign(new Error("No microphone API on this page"), { name: "InsecureContext" });
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });

    let ctx: AudioContext | null = null;
    try {
      try {
        ctx = new AudioContext({ sampleRate: 48_000 });
      } catch {
        ctx = new AudioContext();
      }
      if (ctx.state === "suspended") await ctx.resume();

      const micSource = ctx.createMediaStreamSource(stream);
      const micGain = ctx.createGain();
      micGain.gain.setValueAtTime(this.muted ? 0 : 1, ctx.currentTime);
      const mixRoot = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;

      micSource.connect(micGain);
      micGain.connect(mixRoot);
      mixRoot.connect(analyser);

      await ctx.audioWorklet.addModule(WORKLET_URL);
      const worklet = new AudioWorkletNode(ctx, "watchman-mic");
      mixRoot.connect(worklet);

      this.ctx = ctx;
      this.micStream = stream;
      this.micSource = micSource;
      this.micGain = micGain;
      this.mixRoot = mixRoot;
      this.analyser = analyser;
      this.analyserBuf = new Uint8Array(analyser.frequencyBinCount);
      this.worklet = worklet;
      this.codecSampleRate = ctx.sampleRate;
      this.timestampUs = 0;

      await this.tryInitMoqOpusCodecs(ctx.sampleRate);

      worklet.port.onmessage = (ev: MessageEvent) => {
        const samples = ev.data as Float32Array;
        if (!samples || !samples.length || this.muted) return;
        this.ingestBusPcm(samples, ctx!.sampleRate);
      };

      this.started = true;
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      await ctx?.close().catch(() => undefined);
      this.resetRefs();
      throw err;
    }
  }

  private async tryInitMoqOpusCodecs(sampleRate: number): Promise<void> {
    this.teardownCodecs();
    if (!hasWebCodecsAudio()) {
      this.setMode("hang-audio-root");
      return;
    }

    // Opus natively supports 48000, 24000, 16000, 12000, 8000 Hz.
    const supportedRates = [48_000, 24_000, 16_000];
    const targetRate = supportedRates.includes(sampleRate) ? sampleRate : 48_000;
    const encCfg: AudioEncoderConfig = {
      codec: "opus",
      sampleRate: targetRate,
      numberOfChannels: 1,
      bitrate: 48_000,
    };
    const decCfg: AudioDecoderConfig = {
      codec: "opus",
      sampleRate: targetRate,
      numberOfChannels: 1,
    };

    try {
      const [encSup, decSup] = await Promise.all([
        AudioEncoder.isConfigSupported(encCfg),
        AudioDecoder.isConfigSupported(decCfg),
      ]);
      if (!encSup.supported || !decSup.supported) {
        this.setMode("hang-audio-root");
        return;
      }

      const decoder = new AudioDecoder({
        output: (audioData: AudioData) => {
          try {
            const pcm = new Float32Array(audioData.numberOfFrames);
            audioData.copyTo(pcm, { planeIndex: 0, format: "f32-planar" });
            const pcm16k = audioData.sampleRate === 16_000 ? pcm : resampleTo16k(pcm, audioData.sampleRate);
            this.emitDecoded16k(pcm16k);
          } catch {
            // Ignore single malformed decoded frame.
          } finally {
            audioData.close();
          }
        },
        error: () => {
          this.fallbackToAudioRoot();
        },
      });
      decoder.configure(decCfg);

      const encoder = new AudioEncoder({
        output: (chunk: EncodedAudioChunk) => {
          try {
            const bytes = new Uint8Array(chunk.byteLength);
            chunk.copyTo(bytes);
            this.options.onEncodedMoqPacket?.({
              data: bytes,
              timestampUs: chunk.timestamp,
              durationUs: chunk.duration ?? OPUS_FRAME_MS * 1000,
              codec: "opus",
              sampleRate: targetRate,
              channels: 1,
            });
            if (decoder.state === "configured") {
              decoder.decode(
                new EncodedAudioChunk({
                  type: chunk.type,
                  timestamp: chunk.timestamp,
                  duration: chunk.duration ?? undefined,
                  data: bytes,
                }),
              );
            }
          } catch {
            this.fallbackToAudioRoot();
          }
        },
        error: () => {
          this.fallbackToAudioRoot();
        },
      });
      encoder.configure(encCfg);

      this.encoder = encoder;
      this.decoder = decoder;
      this.codecSampleRate = targetRate;
      this.chunker = new FrameChunker(Math.round((targetRate * OPUS_FRAME_MS) / 1000));
      this.codecActive = true;
      this.setMode("moq-opus-webcodecs");
    } catch {
      this.fallbackToAudioRoot();
    }
  }

  private fallbackToAudioRoot(): void {
    this.teardownCodecs();
    this.setMode("hang-audio-root");
  }

  private setMode(mode: LiveMoqAudioMode): void {
    if (this.currentMode === mode) return;
    this.currentMode = mode;
    this.options.onModeChange?.(mode);
  }

  private ingestBusPcm(samples: Float32Array, inputRate: number): void {
    if (this.codecActive && this.encoder && this.encoder.state === "configured" && this.chunker) {
      const forCodec =
        inputRate === this.codecSampleRate
          ? samples
          : resampleLinear(samples, inputRate, this.codecSampleRate);
      this.chunker.push(forCodec, (frame) => {
        if (!this.encoder || this.encoder.state !== "configured") return;
        try {
          const audioData = new AudioData({
            format: "f32-planar",
            sampleRate: this.codecSampleRate,
            numberOfFrames: frame.length,
            numberOfChannels: 1,
            timestamp: this.timestampUs,
            data: frame,
          });
          this.timestampUs += Math.round((frame.length / this.codecSampleRate) * 1_000_000);
          this.encoder.encode(audioData);
          audioData.close();
        } catch {
          this.fallbackToAudioRoot();
          this.emitDecoded16k(inputRate === 16_000 ? frame : resampleTo16k(frame, inputRate));
        }
      });
      return;
    }

    const pcm16k = inputRate === 16_000 ? samples : resampleTo16k(samples, inputRate);
    this.emitDecoded16k(pcm16k);
  }

  /**
   * Feeds a remote MoQ Opus packet directly into the Live `AudioDecoder` so
   * remote teammates' speech decodes through the exact same MoQ decoder path.
   */
  decodeRemoteMoqPacket(packet: MoqEncodedAudioPacket): void {
    if (!this.decoder || this.decoder.state !== "configured") return;
    try {
      this.decoder.decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: packet.timestampUs,
          duration: packet.durationUs,
          data: packet.data,
        }),
      );
    } catch {
      // Ignore corrupt remote packet without disrupting local pipeline.
    }
  }

  /**
   * Attaches a remote `@moq/watch` `WatchBroadcast.audio.root` AudioNode into
   * the Live mix bus so remote teammates' decoded MoQ audio flows into both the
   * MeetingRecorder and Uma's live decoded PCM tap.
   */
  attachRemoteMoqAudioNode(id: string, node: AudioNode): void {
    if (!this.ctx || !this.mixRoot) return;
    this.detachRemoteMoqAudioNode(id);
    if (node.context === this.ctx) {
      node.connect(this.mixRoot);
      this.remoteBridges.set(id, { node });
    } else if (node.context instanceof AudioContext) {
      const dest = node.context.createMediaStreamDestination();
      node.connect(dest);
      const bridge = this.ctx.createMediaStreamSource(dest.stream);
      bridge.connect(this.mixRoot);
      this.remoteBridges.set(id, { node: dest, bridge });
    }
  }

  detachRemoteMoqAudioNode(id: string): void {
    const existing = this.remoteBridges.get(id);
    if (!existing) return;
    this.remoteBridges.delete(id);
    try {
      existing.bridge?.disconnect();
    } catch {
      // Already disconnected.
    }
    try {
      if (this.mixRoot && !existing.bridge) existing.node.disconnect(this.mixRoot);
    } catch {
      // Already disconnected.
    }
  }

  /**
   * `Dictation` `OpenCapture`-compatible subscriber: delivers decoded 16 kHz mono
   * PCM samples from this Live MoQ audio pipeline without opening a second mic.
   */
  openDecodedCapture = async (onSamples: (samples: Float32Array) => void): Promise<Capture> => {
    await this.start();
    this.subscribers.add(onSamples);
    return {
      stop: () => {
        this.subscribers.delete(onSamples);
      },
    };
  };

  private emitDecoded16k(samples16k: Float32Array): void {
    if (!samples16k.length || this.subscribers.size === 0) return;
    for (const sub of this.subscribers) {
      try {
        sub(samples16k);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  private teardownCodecs(): void {
    this.codecActive = false;
    this.chunker?.reset();
    this.chunker = null;
    try {
      if (this.encoder && this.encoder.state !== "closed") this.encoder.close();
    } catch {
      // Ignore teardown errors.
    }
    try {
      if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    } catch {
      // Ignore teardown errors.
    }
    this.encoder = null;
    this.decoder = null;
  }

  private resetRefs(): void {
    this.ctx = null;
    this.micStream = null;
    this.micSource = null;
    this.micGain = null;
    this.mixRoot = null;
    this.analyser = null;
    this.analyserBuf = null;
    this.worklet = null;
  }

  close(): void {
    this.started = false;
    this.subscribers.clear();
    this.teardownCodecs();
    for (const id of [...this.remoteBridges.keys()]) {
      this.detachRemoteMoqAudioNode(id);
    }
    try {
      this.worklet?.disconnect();
      this.micSource?.disconnect();
      this.micGain?.disconnect();
      this.mixRoot?.disconnect();
    } catch {
      // Ignore already disconnected nodes.
    }
    this.micStream?.getTracks().forEach((t) => t.stop());
    if (this.ctx && this.ctx.state !== "closed") {
      void this.ctx.close().catch(() => undefined);
    }
    this.resetRefs();
  }
}

function resampleLinear(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (!samples.length || fromRate <= 0 || fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    out[i] = samples[i0] + (samples[i1] - samples[i0]) * (pos - i0);
  }
  return out;
}
