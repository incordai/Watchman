// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import deck from "../decks/orchestrator.deck.json";
import cues from "../decks/orchestrator.cues.json";
import { isVoiceModeOpen, subscribeVoiceMode } from "../../voice/model/notificationSpeech";
import {
  INTRO_VOICE_DIR,
  loadIntroMuted,
  markIntroDone,
  saveIntroMuted,
  showsIntro,
  startsTheChat,
} from "../model/orchestratorIntro";
import { SpokenDeck, type DeckCues, type DeckFile } from "./SpokenDeck";

/*
 * The orchestrator intro on a new session's empty screen (rules: `model/orchestratorIntro.ts`). It plays until
 * the user types into a field, opens hands-free voice, skips it or it ends; then it is gone for that session,
 * and the greeting is left as it always was. An empty session that gets its first message unmounts it with
 * the rest of `EmptySession.tsx`, which places it.
 */
export function OrchestratorIntro({ sessionId }: { sessionId: string | undefined }) {
  const handsFree = useSyncExternalStore(subscribeVoiceMode, isVoiceModeOpen, isVoiceModeOpen);
  const [started, setStarted] = useState(false);
  const [muted, setMuted] = useState(loadIntroMuted);
  const shown = showsIntro(sessionId, { started, handsFree });

  // Typing in the message box (or any field) starts the chat: the intro steps aside.
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (startsTheChat(event.target)) setStarted(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shown]);

  // Once it has stepped aside it never comes back in this session.
  useEffect(() => {
    if (sessionId && (started || handsFree)) markIntroDone(sessionId);
  }, [sessionId, started, handsFree]);

  if (!shown) return null;
  return (
    <SpokenDeck
      name="watchman-orchestrator"
      // A JSON import types each drawing step as a loose array, not the [kind, ...args] tuple the player reads; the
      // file is the website's own deck, copied as it is, so it is taken as a deck through unknown.
      deck={deck as unknown as DeckFile}
      cues={cues as DeckCues}
      voiceDir={INTRO_VOICE_DIR}
      muted={muted}
      onMute={(next) => {
        setMuted(next);
        saveIntroMuted(next);
      }}
      onFinish={() => {
        if (sessionId) markIntroDone(sessionId);
        setStarted(true);
      }}
    />
  );
}
