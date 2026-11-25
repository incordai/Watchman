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
  introDone,
  loadIntroMuted,
  markIntroDone,
  showsIntro,
  startsTheChat,
  subscribeIntroDone,
} from "../model/orchestratorIntro";
import { SpokenDeck, type DeckCues, type DeckFile } from "./SpokenDeck";

/*
 * The orchestrator intro on a new session's empty screen (rules: `model/orchestratorIntro.ts`). It plays until
 * the user types into a field, opens hands-free voice, skips it, closes the orchestrator or it ends; then it is gone
 * for that session, and the greeting is left as it always was. An empty session that gets its first message
 * unmounts it with the rest of `EmptySession.tsx`, which places it.
 *
 * A SMALL CARD IN THE BOTTOM CORNER (the owner, 2026-11-25): the games fill the empty session behind the greeting, so
 * the intro never covers them: it floats in the bottom-right corner, just above the message box, small, with an
 * icon-only skip. Everything outside the card is the game's, still visible and playable.
 */
export function OrchestratorIntro({ sessionId }: { sessionId: string | undefined }) {
  const handsFree = useSyncExternalStore(subscribeVoiceMode, isVoiceModeOpen, isVoiceModeOpen);
  // A skip here, the end of the deck, or the orchestrator closed in the composer: each marks the session done.
  const ended = useSyncExternalStore(
    subscribeIntroDone,
    () => (sessionId ? introDone(sessionId) : true),
    () => true,
  );
  const [started, setStarted] = useState(false);
  // The owner's last choice of sound, kept as it was saved (the deck has no mute button: the owner, 2026-11-25).
  const [muted] = useState(loadIntroMuted);
  const shown = !ended && showsIntro(sessionId, { started, handsFree });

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
  const finish = () => {
    if (sessionId) markIntroDone(sessionId);
    setStarted(true);
  };
  return (
    <div
      data-orchestrator-intro
      className="pointer-events-auto absolute bottom-3 right-3 z-20 w-[min(18rem,calc(100%-1.5rem))] overflow-hidden rounded-xl border border-content/10 bg-background-base/80 shadow-[0_12px_40px_rgba(0,0,0,0.45)] backdrop-blur-md"
    >
      <SpokenDeck
        name="watchman-orchestrator"
        // A JSON import types each drawing step as a loose array, not the [kind, ...args] tuple the player reads; the
        // file is the website's own deck, copied as it is, so it is taken as a deck through unknown.
        deck={deck as unknown as DeckFile}
        cues={cues as DeckCues}
        voiceDir={INTRO_VOICE_DIR}
        muted={muted}
        onFinish={finish}
      />
      <button
        type="button"
        aria-label="Skip"
        title="Skip"
        onClick={finish}
        className="absolute right-1.5 top-1.5 z-30 flex size-6 items-center justify-center rounded-full bg-black/30 text-white/70 transition-colors hover:bg-black/50 hover:text-white"
      >
        <svg viewBox="0 0 16 16" aria-hidden className="size-3">
          <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
