// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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
 * IN THE PAGE, BETWEEN THE GAMES' SLIDER AND THE MESSAGE BOX (the owner, 2026-11-26, replacing the corner card of
 * 2026-11-25: "below that slider and till the top of the text input box, so no scroll needed", "not one more box"):
 * `EmptySession.tsx` places it under the greeting in a column that starts below the slider, so the slider stays
 * playable while it plays. It takes the rest of that column, with no frame, background or shadow of its own, and is as
 * wide as that space's height allows (the deck's shape and its controls row), so it never needs a scroll. The skip
 * stays an icon on the video.
 */

/** The deck's width to its height (`SpokenDeck.tsx` figure). */
const DECK_RATIO = 1.4545;
/** The controls row under the deck: the pause button and the gap above it (`SpokenDeck.tsx`). */
const CONTROLS_PX = 48;

/** The widest the deck may be in a space `width` by `height` so it fits whole, controls and all. Pure. */
export function deckWidthFor(width: number, height: number): number {
  return Math.max(0, Math.min(width, (height - CONTROLS_PX) * DECK_RATIO));
}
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
  // The space it has below the slider, measured as the window and the pane resize, so the deck always fits whole.
  const space = useRef<HTMLDivElement>(null);
  const [deckWidth, setDeckWidth] = useState(0);
  useEffect(() => {
    const el = space.current;
    if (!shown || !el || typeof ResizeObserver === "undefined") return;
    const measure = () => setDeckWidth(deckWidthFor(el.clientWidth, el.clientHeight));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown]);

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
    // The rest of the column under the greeting; only the video itself takes clicks.
    <div ref={space} data-orchestrator-intro-space className="pointer-events-none flex min-h-0 w-full flex-1 items-center justify-center">
      <div
        data-orchestrator-intro
        className="pointer-events-auto relative"
        style={{ width: deckWidth > 0 ? `${deckWidth}px` : "100%" }}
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
    </div>
  );
}
