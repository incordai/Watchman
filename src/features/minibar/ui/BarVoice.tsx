// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, type RefObject } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { Mic, MicOff, X } from "../../../shared/ui/icons";
import { voiceColours } from "../../voice/model/voiceMode";
import { useAvatarSize, useVroidCharacter } from "../../voice/ui/avatar/VoiceAvatar";
import { MicStoppedMark } from "../../voice/ui/MicStoppedMark";
import { VoiceStage } from "../../voice/ui/VoiceStage";
import { scaleStage, type StageSize } from "../../voice/model/avatar";
import {
  MINIBAR_VOICE_COMMAND_EVENT,
  MINIBAR_VOICE_LEVEL_EVENT,
  type BarVoice as BarVoiceState,
  type BarVoiceCommand,
} from "../model/minibar";

/**
 * The figure's space standing on the bar, px: a character head to feet, the
 * blob at a matching size (VoiceStage.tsx), at Small; Settings › Voice ›
 * Voice mode › Size scales it (model/avatar.ts `AVATAR_SIZES`; Extra large is
 * 192 x 296). The window grows upward to hold it (MiniBar.tsx `fitBar`, up to
 * the screen's work area, minibar.rs). And how much the blob grows at full voice.
 */
export const BAR_STAGE: StageSize = { width: 96, height: 148, blob: 88 };
const LEVEL_GROWTH = 0.18;

/** The wave beside the blob: bars a side, their tallest height and the flat height at silence, in px. */
const WAVE_BARS = 6;
const WAVE_MAX = 34;
const WAVE_MIN = 4;
/** Each bar's share of the level, centre-out, so the wave peaks next to the blob. */
const WAVE_SHAPE = [1, 0.82, 0.66, 0.5, 0.36, 0.24] as const;
/** The least level drawn as voice; below it the wave lies flat. */
const QUIET = 0.04;

const send = (command: BarVoiceCommand) => void emit(MINIBAR_VOICE_COMMAND_EVENT, command).catch(() => undefined);

/**
 * The wave's bar heights at `level` (0..1) and time `t` (seconds), nearest the
 * blob first: each bar follows the voice, trembling at its own pace so the wave
 * moves like speech rather than as one block. Flat at silence.
 */
export function waveHeights(level: number, t: number, still = false): number[] {
  const voice = level < QUIET ? 0 : Math.min(1, level);
  return WAVE_SHAPE.slice(0, WAVE_BARS).map((share, i) => {
    const tremble = still ? 1 : 0.62 + 0.38 * Math.abs(Math.sin(t * (7 + i * 1.7) + i * 1.3));
    return Math.round(WAVE_MIN + (WAVE_MAX - WAVE_MIN) * voice * share * tremble);
  });
}

/** One side of the wave; `side` mirrors it so both sides peak at the blob. */
function Wave({ side, colour, bars }: { side: "left" | "right"; colour: string; bars: RefObject<(HTMLSpanElement | null)[]> }) {
  const order = Array.from({ length: WAVE_BARS }, (_, i) => i);
  return (
    <div aria-hidden className={`flex items-center gap-[3px] ${side === "left" ? "flex-row-reverse" : ""}`} style={{ height: WAVE_MAX }}>
      {order.map((i) => (
        <span
          key={i}
          ref={(el) => {
            bars.current[(side === "left" ? 0 : WAVE_BARS) + i] = el;
          }}
          className="w-[3px] rounded-full"
          style={{ height: WAVE_MIN, background: colour, opacity: 0 }}
        />
      ))}
    </div>
  );
}

/**
 * Voice mode riding on the floating bar (ui/MiniBar.tsx) while the workspace
 * is minimized. The figure stands ON the bar — on its top edge, as the bar's
 * pet does, in no box of its own: the owner's VRoid character head to feet, or
 * the blob, swelling with whoever is talking, a wave on each side moving with
 * the voice; a tap on it interrupts a reply. Its microphone and
 * end buttons sit inside the bar ([`BarVoiceControls`]). The state and level
 * come from VoiceMode (hooks/useVoiceOnBar.ts), which also carries out the
 * buttons.
 */
export function BarVoiceBlob({ voice }: { voice: BarVoiceState }) {
  const swell = useRef<HTMLDivElement | null>(null);
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  const level = useRef(0);
  const colours = voiceColours(voice.state, voice.muted);
  // The owner's VRoid character (Settings › Voice) moves its mouth to the level instead of swelling.
  const vroid = useVroidCharacter() !== null;
  const figureSize = useAvatarSize();
  const noSwell = useRef(vroid);
  noSwell.current = vroid;

  // Set on the elements, not through React, so a level arriving many times a second costs no render.
  useEffect(() => {
    let live = true;
    let stop: (() => void) | null = null;
    void listen<number>(MINIBAR_VOICE_LEVEL_EVENT, ({ payload }) => {
      level.current = Number.isFinite(payload) ? Math.min(1, Math.max(0, payload)) : 0;
      const grow = noSwell.current ? 0 : level.current * LEVEL_GROWTH;
      if (swell.current) swell.current.style.transform = `scale(${(1 + grow).toFixed(3)})`;
    }).then(
      (unlisten) => (live ? (stop = unlisten) : unlisten()),
      () => undefined,
    );
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let frame = 0;
    let wasFlat = false;
    let lastPaint = 0;
    const draw = (now: number) => {
      if (document.hidden) {
        frame = 0;
        return;
      }
      if (now - lastPaint >= 33) {
        lastPaint = now;
        const curLevel = level.current;
        if (curLevel < QUIET) {
          if (!wasFlat) {
            wasFlat = true;
            bars.current.forEach((bar) => {
              if (!bar) return;
              bar.style.height = `${WAVE_MIN}px`;
              bar.style.opacity = "0";
            });
          }
        } else {
          wasFlat = false;
          const heights = waveHeights(curLevel, now / 1000, still);
          bars.current.forEach((bar, i) => {
            if (!bar) return;
            const height = heights[i % WAVE_BARS]!;
            bar.style.height = `${height}px`;
            bar.style.opacity = height > WAVE_MIN ? "0.9" : "0";
          });
        }
      }
      frame = requestAnimationFrame(draw);
    };
    const onVis = () => {
      if (!document.hidden && !frame) frame = requestAnimationFrame(draw);
    };
    document.addEventListener("visibilitychange", onVis);
    frame = requestAnimationFrame(draw);
    return () => {
      live = false;
      stop?.();
      document.removeEventListener("visibilitychange", onVis);
      cancelAnimationFrame(frame);
    };
  }, []);

  const colour = `rgb(${colours.ac})`;
  // The wave is the blob's voice meter. A VRoid character shows the voice with
  // its own mouth and body, so beside it the wave would only repeat that, and
  // the owner wants the character standing alone on the bar.
  const wave = (side: "left" | "right") =>
    vroid ? null : (
      <div className="pb-[30px]">
        <Wave side={side} colour={colour} bars={bars} />
      </div>
    );
  return (
    <div className="relative z-10 flex items-end gap-2" data-bar-voice-blob="">
      {wave("left")}
      <VoiceStage
        size={scaleStage(BAR_STAGE, figureSize.scale)}
        state={voice.state}
        status={voice.status}
        muted={voice.muted}
        speaking={voice.speaking}
        userSpeaking={voice.userSpeaking}
        asking={voice.asking}
        startled={voice.startled}
        longIdle={voice.longIdle}
        level={() => level.current}
        colours={colours}
        swell={swell}
        said={voice.said}
        side="center"
        figure={!voice.asleep}
        onFigureClick={() => voice.speaking && send("interrupt")}
      />
      <span role="status" className="sr-only">
        {voice.status}
      </span>
      {wave("right")}
    </div>
  );
}

/** Voice mode's microphone and end buttons, inside the bar beside its label. */
export function BarVoiceControls({ voice }: { voice: BarVoiceState }) {
  const stopped = !voice.muted && !!voice.stopped;
  const micLabel = voice.muted
    ? "Unmute the microphone"
    : stopped
      ? "Stopped: listening, nothing is written. Turn the microphone off"
      : "Mute the microphone";
  return (
    <div role="group" aria-label="Voice mode" className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={() => send("toggle-mic")}
        aria-label={micLabel}
        title={micLabel}
        aria-pressed={!voice.muted}
        className={`relative grid size-8 shrink-0 place-items-center rounded-lg transition-colors ${
          voice.muted ? "bg-content/10 text-content/70 hover:bg-content/15" : "primary-action"
        }`}
      >
        {voice.muted ? <MicOff className="size-4" strokeWidth={2} /> : <Mic className="size-4" strokeWidth={2} />}
        {stopped ? <MicStoppedMark /> : null}
      </button>
      <button
        type="button"
        onClick={() => send("end")}
        aria-label="End voice mode"
        title="End voice mode"
        className="grid size-8 shrink-0 place-items-center rounded-lg text-content/55 hover:bg-content/10 hover:text-content"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
