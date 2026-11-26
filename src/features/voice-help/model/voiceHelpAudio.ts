// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { speak, speechLevel, stopSpeaking } from "../../voice/model/speech";
import { loadVoicePreferences } from "../../voice/model/voicePreferences";
import { VOICE_HELP_SPEAKING_EVENT, VOICE_HELP_VOICE, sentenceAt } from "./voiceHelp";

const CLIP_BASE = "/voice-help";

type ClipMeta = { file: string; seconds: number; hash: string };
type ClipIndex = { voice: string; speed: number; clips: Record<string, ClipMeta> };

let clipIndexPromise: Promise<ClipIndex | null> | null = null;

/** Fetches `public/voice-help/index.json` once; returns null cleanly if clips are not pre-generated. */
export function loadVoiceHelpClipIndex(): Promise<ClipIndex | null> {
  if (!clipIndexPromise) {
    clipIndexPromise =
      typeof fetch === "function"
        ? fetch(`${CLIP_BASE}/index.json`)
            .then((res) => (res.ok ? (res.json() as Promise<ClipIndex>) : null))
            .catch(() => null)
        : Promise.resolve(null);
  }
  return clipIndexPromise;
}

/** Resets cached index (used by unit tests). */
export function resetVoiceHelpClipIndexCache(): void {
  clipIndexPromise = null;
}

/** Every other unmuted audio/video element currently playing on the page. */
export function othersSounding(own: HTMLMediaElement | null): HTMLMediaElement[] {
  if (typeof document === "undefined") return [];
  return [...document.querySelectorAll<HTMLMediaElement>("audio, video")].filter(
    (m) => m !== own && !m.paused && !m.muted,
  );
}

export type VoiceHelpPlaybackCallbacks = {
  instanceId: string;
  onLine: (line: string) => void;
  onLevel: (level: number) => void;
  onEnded: () => void;
};

/**
 * Plays a voice-help script via pre-recorded MP3 when available, falling back
 * seamlessly to Watchman's local TTS engine (`speech.ts`), while driving live
 * audio level (`0..1`) and synced sentence captions.
 */
export class VoiceHelpPlayer {
  private audio: HTMLAudioElement | null = null;
  private meter: { ctx: AudioContext; analyser: AnalyserNode } | null = null;
  private raf = 0;
  private mode: "idle" | "mp3" | "tts" = "idle";
  private paused = false;
  private activeSay = "";
  private activeRun = 0;
  private callbacks: VoiceHelpPlaybackCallbacks;

  constructor(callbacks: VoiceHelpPlaybackCallbacks) {
    this.callbacks = callbacks;
  }

  attachAudioElement(el: HTMLAudioElement | null): void {
    this.audio = el;
  }

  isPaused(): boolean {
    return this.paused;
  }

  isPlaying(): boolean {
    return this.mode !== "idle" && !this.paused;
  }

  async play(id: string, say: string, gesture: boolean): Promise<void> {
    this.stopInternal(false);
    const runId = ++this.activeRun;
    this.activeSay = say;
    this.paused = false;

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(VOICE_HELP_SPEAKING_EVENT, {
          detail: { instance: this.callbacks.instanceId, id },
        }),
      );
    }
    for (const m of othersSounding(this.audio)) m.pause();
    this.callbacks.onLine(sentenceAt(say, 0));

    const index = await loadVoiceHelpClipIndex();
    if (runId !== this.activeRun) return;

    const clip = index?.clips?.[id];
    const audioEl = this.audio;
    if (clip && audioEl) {
      stopSpeaking();
      const started = await this.playMp3(audioEl, `${CLIP_BASE}/${clip.file}`, runId, gesture);
      if (started || runId !== this.activeRun) return;
    }

    await this.playLiveTts(say, runId);
  }

  private async playMp3(
    a: HTMLAudioElement,
    src: string,
    runId: number,
    gesture: boolean,
  ): Promise<boolean> {
    if (gesture && !this.meter && typeof AudioContext !== "undefined") {
      try {
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        ctx.createMediaElementSource(a).connect(analyser);
        analyser.connect(ctx.destination);
        this.meter = { ctx, analyser };
      } catch {
        // No analyser available; CSS morph/bob continues cleanly.
      }
    }
    if (this.meter?.ctx.state === "suspended") {
      void this.meter.ctx.resume().catch(() => undefined);
    }

    this.mode = "mp3";
    a.src = src;
    try {
      await a.play();
    } catch {
      if (runId === this.activeRun) {
        this.mode = "idle";
      }
      return false;
    }
    if (runId !== this.activeRun) {
      a.pause();
      return true;
    }
    this.startLevelLoop();
    return true;
  }

  private async playLiveTts(say: string, runId: number): Promise<void> {
    this.mode = "tts";
    this.startLevelLoop();
    const prefs = loadVoicePreferences();
    await speak(say, {
      source: prefs.voiceSource,
      engineVoice: prefs.engineVoice || VOICE_HELP_VOICE.voice,
      voiceName: prefs.speechVoice,
      lang: prefs.language || undefined,
      systemFallback: true,
      what: "voice-help",
      onPart: (part) => {
        if (runId === this.activeRun) this.callbacks.onLine(part);
      },
    });
    if (runId === this.activeRun && !this.paused) {
      this.stopLevelLoop();
      this.mode = "idle";
      this.callbacks.onLevel(0);
      this.callbacks.onEnded();
    }
  }

  pause(): void {
    if (this.mode === "idle" || this.paused) return;
    this.paused = true;
    this.stopLevelLoop();
    this.callbacks.onLevel(0);
    if (this.mode === "mp3" && this.audio) {
      this.audio.pause();
    } else if (this.mode === "tts") {
      stopSpeaking();
    }
  }

  resume(): void {
    if (this.mode === "idle" || !this.paused) return;
    this.paused = false;
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(VOICE_HELP_SPEAKING_EVENT, {
          detail: { instance: this.callbacks.instanceId },
        }),
      );
    }
    for (const m of othersSounding(this.audio)) m.pause();
    if (this.mode === "mp3" && this.audio) {
      if (this.meter?.ctx.state === "suspended") {
        void this.meter.ctx.resume().catch(() => undefined);
      }
      this.startLevelLoop();
      void this.audio.play().catch(() => this.stop());
    } else if (this.mode === "tts") {
      const runId = ++this.activeRun;
      void this.playLiveTts(this.activeSay, runId);
    }
  }

  onAudioTimeUpdate(currentTime: number, duration: number): void {
    if (this.mode !== "mp3" || !duration || !this.activeSay) return;
    this.callbacks.onLine(sentenceAt(this.activeSay, currentTime / duration));
  }

  onAudioEnded(): void {
    if (this.mode !== "mp3") return;
    this.stopLevelLoop();
    this.mode = "idle";
    this.paused = false;
    this.callbacks.onLevel(0);
    this.callbacks.onEnded();
  }

  stop(): void {
    this.stopInternal(true);
  }

  private stopInternal(notifyEnded: boolean): void {
    this.activeRun += 1;
    this.stopLevelLoop();
    const wasMode = this.mode;
    this.mode = "idle";
    this.paused = false;
    if (wasMode === "mp3" && this.audio) {
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
    } else if (wasMode === "tts") {
      stopSpeaking();
    }
    this.callbacks.onLevel(0);
    if (notifyEnded) this.callbacks.onEnded();
  }

  private startLevelLoop(): void {
    this.stopLevelLoop();
    if (typeof requestAnimationFrame === "undefined") return;
    const data = new Uint8Array(128);
    const tick = () => {
      if (this.mode === "mp3" && this.meter) {
        this.meter.analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
        this.callbacks.onLevel(peak / 128);
      } else if (this.mode === "tts") {
        this.callbacks.onLevel(speechLevel());
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stopLevelLoop(): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  dispose(): void {
    this.stopInternal(false);
    if (this.meter) {
      void this.meter.ctx.close().catch(() => undefined);
      this.meter = null;
    }
  }
}
