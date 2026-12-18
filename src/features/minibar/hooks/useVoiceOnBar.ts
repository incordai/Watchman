// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { isWebClient } from "../../../platform/web/mode";
import {
  MINIBAR_HELLO_EVENT,
  MINIBAR_VOICE_COMMAND_EVENT,
  MINIBAR_VOICE_EVENT,
  MINIBAR_VOICE_LEVEL_EVENT,
  type BarVoice,
  type BarVoiceCommand,
} from "../model/minibar";

/** How often the voice level is read for the bar, and the least change worth sending. */
const LEVEL_MS = 50;
const LEVEL_STEP = 0.02;

/**
 * Voice mode (voice/ui/VoiceMode.tsx) shown on the floating bar while the
 * workspace is minimized to it (ui/MiniBar.tsx): its state on every change and
 * when the bar opens (it says hello), the level whenever it moves, and the
 * bar's mic, end and interrupt buttons carried out here. Nothing is sent once
 * voice mode ends but the null that takes the blob off the bar.
 */
export function useVoiceOnBar(
  voice: BarVoice,
  level: () => number,
  commands: Record<BarVoiceCommand, () => void>,
) {
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const levelRef = useRef(level);
  levelRef.current = level;
  const commandsRef = useRef(commands);
  commandsRef.current = commands;

  useEffect(() => {
    if (isWebClient()) return;
    let live = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void) => (live ? stops.push(stop) : stop());
    void listen(MINIBAR_HELLO_EVENT, () => void emit(MINIBAR_VOICE_EVENT, voiceRef.current).catch(() => undefined)).then(
      keep,
      () => undefined,
    );
    void listen<BarVoiceCommand>(MINIBAR_VOICE_COMMAND_EVENT, (event) => {
      const name = event.payload;
      if (name === "toggle-mic" || name === "end" || name === "interrupt") commandsRef.current[name]();
    }).then(keep, () => undefined);
    // Only a level that moved is sent, so a quiet room sends nothing.
    let sent = 0;
    const timer = window.setInterval(() => {
      const next = Math.min(1, Math.max(0, levelRef.current()));
      if (Math.abs(next - sent) < LEVEL_STEP) return;
      sent = next;
      void emit(MINIBAR_VOICE_LEVEL_EVENT, next).catch(() => undefined);
    }, LEVEL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
      for (const stop of stops) stop();
      void emit(MINIBAR_VOICE_EVENT, null).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (isWebClient()) return;
    void emit(MINIBAR_VOICE_EVENT, voice).catch(() => undefined);
  }, [
    voice.state,
    voice.status,
    voice.muted,
    voice.stopped,
    voice.asleep,
    voice.speaking,
    voice.userSpeaking,
    voice.asking,
    voice.startled,
    voice.longIdle,
    voice.said?.id,
  ]);
}
