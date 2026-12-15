// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { WatchmanLiveMode } from "./liveLinks";

/**
 * Watchman Live — Meeting Recording Engine.
 *
 * Captures the spatial live canvas alongside a WebAudio mix of every
 * participant's audio stream (local mic, screen audio, remote peers, and Uma)
 * into a WebM recording with pause/resume, duration tracking, and speaker metadata.
 */

export type RecorderState = "idle" | "recording" | "paused" | "stopping";

export interface RecordingResult {
  blob: Blob;
  mimeType: string;
  durationMs: number;
  startedAt: number;
  endedAt: number;
  roomId: string;
  mode: WatchmanLiveMode;
  filename: string;
  speakers: string[];
}

export interface MeetingRecorderOptions {
  canvas: HTMLCanvasElement;
  roomId: string;
  mode: WatchmanLiveMode;
  fps?: number;
  videoBitsPerSecond?: number;
  audioBitsPerSecond?: number;
  onStateChange?: (state: RecorderState, elapsedMs: number) => void;
}

const MIME_CANDIDATES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=h264,opus",
  "video/webm",
];

/** Picks the best supported MediaRecorder MIME type in the current WebView/browser. */
export function selectRecordingMimeType(): string {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return "video/webm";
  }
  for (const candidate of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return "video/webm";
}

/** Formats milliseconds as `MM:SS` or `HH:MM:SS` for the REC badge. */
export function formatRecordingDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Builds a safe, sortable filename for a recorded meeting. */
export function buildRecordingFilename(roomId: string, mode: WatchmanLiveMode, startedAt: number): string {
  const slug =
    roomId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "room";
  const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `watchman-${mode}-${slug}-${stamp}.webm`;
}

/** Triggers a download of a finished meeting recording. */
export function downloadRecording(result: RecordingResult): void {
  const url = URL.createObjectURL(result.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = result.filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

interface AttachedSource {
  label: string;
  source: MediaStreamAudioSourceNode;
}

export class MeetingRecorder {
  #canvas: HTMLCanvasElement;
  #roomId: string;
  #mode: WatchmanLiveMode;
  #fps: number;
  #videoBitsPerSecond: number;
  #audioBitsPerSecond: number;
  #onStateChange?: (state: RecorderState, elapsedMs: number) => void;

  #audioCtx?: AudioContext;
  #mixDest?: MediaStreamAudioDestinationNode;
  #sources = new Map<string, AttachedSource>();
  #speakers = new Set<string>();

  #recorder?: MediaRecorder;
  #chunks: Blob[] = [];
  #canvasStream?: MediaStream;
  #state: RecorderState = "idle";
  #startedAt = 0;
  #accumulatedMs = 0;
  #resumedAt = 0;
  #tickTimer?: ReturnType<typeof setInterval>;

  constructor(options: MeetingRecorderOptions) {
    this.#canvas = options.canvas;
    this.#roomId = options.roomId;
    this.#mode = options.mode;
    this.#fps = options.fps ?? 30;
    this.#videoBitsPerSecond = options.videoBitsPerSecond ?? 2_500_000;
    this.#audioBitsPerSecond = options.audioBitsPerSecond ?? 128_000;
    this.#onStateChange = options.onStateChange;
  }

  get state(): RecorderState {
    return this.#state;
  }

  get elapsedMs(): number {
    if (this.#state === "recording") {
      return this.#accumulatedMs + Math.max(0, Date.now() - this.#resumedAt);
    }
    return this.#accumulatedMs;
  }

  #ensureAudioMix(): { ctx: AudioContext; dest: MediaStreamAudioDestinationNode } {
    if (!this.#audioCtx || !this.#mixDest) {
      const ctx = new AudioContext();
      const dest = ctx.createMediaStreamDestination();
      this.#audioCtx = ctx;
      this.#mixDest = dest;
    }
    return { ctx: this.#audioCtx, dest: this.#mixDest };
  }

  /** Connects a MediaStream's audio tracks into the meeting recording mix. */
  addAudioStream(id: string, label: string, stream: MediaStream): void {
    if (!stream.getAudioTracks().length) return;
    this.removeAudioSource(id);
    const { ctx, dest } = this.#ensureAudioMix();
    const source = ctx.createMediaStreamSource(stream);
    source.connect(dest);
    this.#sources.set(id, { label, source });
    if (label.trim()) this.#speakers.add(label.trim());
  }

  removeAudioSource(id: string): void {
    const existing = this.#sources.get(id);
    if (!existing) return;
    this.#sources.delete(id);
    try {
      existing.source.disconnect();
    } catch {
      // Ignore teardown disconnect errors.
    }
  }

  /** Starts recording the live spatial canvas + mixed participant audio. */
  start(): void {
    if (this.#state !== "idle") return;
    if (typeof MediaRecorder === "undefined") {
      throw new Error("MediaRecorder is not supported in this browser.");
    }
    if (typeof this.#canvas.captureStream !== "function") {
      throw new Error("Canvas captureStream is not supported in this browser.");
    }

    const canvasStream = this.#canvas.captureStream(this.#fps);
    this.#canvasStream = canvasStream;

    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
    if (this.#mixDest) {
      tracks.push(...this.#mixDest.stream.getAudioTracks());
    }

    const combined = new MediaStream(tracks);
    const mimeType = selectRecordingMimeType();
    const recorder = new MediaRecorder(combined, {
      mimeType,
      videoBitsPerSecond: this.#videoBitsPerSecond,
      audioBitsPerSecond: this.#audioBitsPerSecond,
    });

    this.#chunks = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.#chunks.push(ev.data);
    };

    this.#recorder = recorder;
    this.#startedAt = Date.now();
    this.#resumedAt = this.#startedAt;
    this.#accumulatedMs = 0;
    this.#setState("recording");

    recorder.start(1000);
    this.#tickTimer = setInterval(() => {
      this.#onStateChange?.(this.#state, this.elapsedMs);
    }, 500);
  }

  pause(): void {
    if (this.#state !== "recording" || !this.#recorder) return;
    this.#accumulatedMs += Math.max(0, Date.now() - this.#resumedAt);
    this.#recorder.pause();
    this.#setState("paused");
  }

  resume(): void {
    if (this.#state !== "paused" || !this.#recorder) return;
    this.#resumedAt = Date.now();
    this.#recorder.resume();
    this.#setState("recording");
  }

  async stop(): Promise<RecordingResult | null> {
    const recorder = this.#recorder;
    if (!recorder || this.#state === "idle") return null;

    const finalDuration = this.elapsedMs;
    this.#setState("stopping");
    if (this.#tickTimer) {
      clearInterval(this.#tickTimer);
      this.#tickTimer = undefined;
    }

    const mimeType = recorder.mimeType || selectRecordingMimeType();

    const blob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(this.#chunks, { type: mimeType }));
      if (recorder.state !== "inactive") recorder.stop();
      else resolve(new Blob(this.#chunks, { type: mimeType }));
    });

    for (const track of this.#canvasStream?.getTracks() ?? []) {
      track.stop();
    }
    this.#canvasStream = undefined;
    this.#recorder = undefined;

    const endedAt = Date.now();
    const result: RecordingResult = {
      blob,
      mimeType,
      durationMs: finalDuration,
      startedAt: this.#startedAt,
      endedAt,
      roomId: this.#roomId,
      mode: this.#mode,
      filename: buildRecordingFilename(this.#roomId, this.#mode, this.#startedAt),
      speakers: [...this.#speakers],
    };

    this.#accumulatedMs = 0;
    this.#setState("idle");
    return result;
  }

  close(): void {
    if (this.#tickTimer) {
      clearInterval(this.#tickTimer);
      this.#tickTimer = undefined;
    }
    if (this.#recorder && this.#recorder.state !== "inactive") {
      try {
        this.#recorder.stop();
      } catch {
        // Ignore teardown errors.
      }
    }
    for (const id of [...this.#sources.keys()]) {
      this.removeAudioSource(id);
    }
    for (const track of this.#canvasStream?.getTracks() ?? []) {
      track.stop();
    }
    this.#canvasStream = undefined;
    if (this.#audioCtx && this.#audioCtx.state !== "closed") {
      void this.#audioCtx.close().catch(() => undefined);
    }
    this.#audioCtx = undefined;
    this.#mixDest = undefined;
    this.#setState("idle");
  }

  #setState(next: RecorderState): void {
    this.#state = next;
    this.#onStateChange?.(next, this.elapsedMs);
  }
}
