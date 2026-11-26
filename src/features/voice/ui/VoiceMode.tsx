// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Maximize2, Mic, MicOff, Minus, X } from "../../../shared/ui/icons";
import { LAYER } from "../../../shared/lib/layers";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";
import type { DictationState } from "../model/dictation";
import { isPreparingReply, setReplyLeadIn, subscribePreparing, subscribeSpokenReply } from "../model/readAloud";
import { replyLeadIn, setReplyPending } from "../model/clipSounds";
import { isSpeaking, speechLevel, stopSpeaking, subscribeSpeaking } from "../model/speech";
import { CHAT_STATUS, DANCE_STATUS, STOPPED_STATUS, voiceColours, voiceModeView } from "../model/voiceMode";
import { agentBusyFor, agentPhase, agentWaitsOnOwner, setAgentBusy } from "../model/agentActivity";
import { COMPANION_TICK_MS, createCompanion } from "../model/companion";
import { firstName } from "../model/acknowledgements";
import { SPEECH_RANK, isOwnerTalking, speechQueue } from "../model/speechQueue";
import { isAnsweringAside } from "../model/turnSpeech";
import { profileSnapshot } from "../../profile/model/userProfile";
import { MicStoppedMark } from "./MicStoppedMark";
import { useVoiceOnBar } from "../../minibar/hooks/useVoiceOnBar";
import { useAvatarSize, useVroidCharacter } from "./avatar/VoiceAvatar";
import { VoiceStage } from "./VoiceStage";
import { scaleStage, stageFits, type StageSize } from "../model/avatar";
import { subscribeWorkMoments } from "../model/agentActivity";
import { createSaidLine, WALK_BACK_CLIP, WALK_OFF_CLIP, WALK_OFF_MS, type Said } from "../model/gestures";
import {
  createWorkGestures,
  isUrgentWorkMoment,
  PAUSE_GESTURE_DELAY_MS,
  spokenClipAllowed,
} from "../model/workGestures";

/**
 * A mouse press on a voice button leaves focus where it was (the chat box), as
 * Composer.tsx's own buttons do: a button that kept focus after a click took
 * the next Space as another click, and hands-free ended mid-conversation.
 * Reaching a button with Tab still focuses it, so Space and Enter work there.
 * Used by this panel and by VoiceButton.tsx's microphone and waves.
 */
export const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/** The microphone's three states: normal, stopped (red circle, listening, thrown away), off. */
export const micState = (muted: boolean, stopped: boolean) => (muted ? "off" : stopped ? "stopped" : "normal");

/** How long "Stopped" shows after the owner cuts a reply off. */
const INTERRUPTED_MS = 1200;
/** How much the blob grows at full voice, and how quickly it follows the level. */
const LEVEL_GROWTH = 0.22;
const LEVEL_EASE = 0.25;
/**
 * The figure's space (VoiceStage.tsx), px: tall enough for a character head to
 * feet, the blob as wide as the character stands. A phone's screen is small:
 * a smaller one; minimised, a small one.
 */
export const PANEL_STAGE: StageSize = { width: 210, height: 300, blob: 168 };
const PHONE_STAGE: StageSize = { width: 170, height: 240, blob: 136 };
const PILL_STAGE: StageSize = { width: 72, height: 104, blob: 60 };
/**
 * Settings › Voice › Voice mode › Size scales the panel's figure
 * (model/avatar.ts `AVATAR_SIZES`), no taller than `room`: the space above
 * its chat box (`anchorAbove`), or without one the window less this. The
 * minimised pill and the phone keep their own size: small on purpose.
 */
const PANEL_CHROME = 120;
export const windowRoom = (windowHeight: number) => windowHeight - PANEL_CHROME;
export const panelStage = (scale: number, room: number) => scaleStage(PANEL_STAGE, scale, room);

/** Between the bar and the chat box's top edge, px. */
const ANCHOR_GAP = 6;
/** From the chat box's right edge, px: clear of the transcript's scrollbar, which runs down to it. */
const SCROLLBAR_INSET = 28;
/** Kept free above the figure (the title bar), and the bar's own height, px. */
const ANCHOR_TOP = 56;
const BAR_PX = 44;

/** Where the figure stands, px from the window's right and bottom, and how tall it may be. */
export type Anchor = { right: number; bottom: number; room: number };

/**
 * On a computer the figure stands on its chat box's top edge, at its right
 * (the owner, 2026-10-30): the bar just above the box, never over it, and
 * the figure in the transcript's empty right-hand side, clear of its
 * scrollbar. Its height is what is left above the box.
 */
export function anchorAbove(box: { top: number; right: number }, window: { width: number; height: number }): Anchor {
  return {
    right: Math.max(8, window.width - box.right + SCROLLBAR_INSET),
    bottom: window.height - box.top + ANCHOR_GAP,
    room: box.top - ANCHOR_GAP - BAR_PX - ANCHOR_TOP,
  };
}

/** How often the chat box's place is read again, ms: a sidebar or a split moves it without resizing it. */
const ANCHOR_MS = 250;

/** `anchorAbove` the chat box around `inside`, kept current; null with no box laid out. */
function useAnchor(inside: RefObject<Element | null> | undefined, watching: boolean): Anchor | null {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  useEffect(() => {
    if (!watching || !inside) return;
    const read = () => {
      const box = inside.current?.closest("[data-composer-box]")?.getBoundingClientRect();
      const next = box && box.width > 0 ? anchorAbove(box, { width: window.innerWidth, height: window.innerHeight }) : null;
      setAnchor((prev) =>
        prev && next && prev.right === next.right && prev.bottom === next.bottom && prev.room === next.room ? prev : next,
      );
    };
    read();
    const timer = window.setInterval(read, ANCHOR_MS);
    window.addEventListener("resize", read);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", read);
    };
  }, [watching, inside]);
  return anchor;
}

/**
 * The voice conversation, floating over the app and leaving it usable beside
 * it (the owner's call: not a full-screen takeover). The agent is a blob that
 * listens (and swells with the owner's voice), thinks, and speaks (pulsing
 * with its own voice), or the owner's VRoid character, standing head to feet
 * with no frame on a see-through bar that holds the microphone, minimise and
 * close (VoiceStage.tsx) — and no words on it (the owner's call): what was
 * said is in the conversation. Minimised, the same, small, with open in place
 * of minimise.
 *
 * On a computer it sits top-right: IncordCardToasts.tsx holds the bottom-right
 * corner and ErrorToasts.tsx the bottom-left, and the chat box is along the
 * bottom. On a phone (phoneLayout.ts `isPhoneMode`) it sits in the middle.
 *
 * Opened and owned by VoiceButton.tsx, which runs the hands-free loop it shows
 * (dictation.ts → the composer's send → readAloud.ts speaks the reply's
 * summary through speech.ts). The written reply stays in the conversation.
 */
export function VoiceMode({
  shown = true,
  anchor: anchorRef,
  dictation,
  muted,
  busy,
  error,
  micLevel,
  onToggleMic,
  onEnd,
  stopped = false,
  chat = false,
  dancing = false,
  asleep = false,
  onSleep,
  onWake,
}: {
  /**
   * Its chat box's page is the one showing (VoiceButton.tsx `useOnShownPage`).
   * When not, nothing is drawn (the character's WebGL is freed too), but voice
   * mode runs on: listening, speaking, and the floating bar's figure.
   */
  shown?: boolean;
  /** An element inside its chat box (VoiceButton.tsx's own): the figure stands on that box. */
  anchor?: RefObject<Element | null>;
  dictation: DictationState;
  muted: boolean;
  busy: boolean;
  error: string | null;
  /** The microphone's level, 0 to 1, read every frame. */
  micLevel: () => number;
  onToggleMic: () => void;
  onEnd: () => void;
  /** Said "stop": listening, what is heard is thrown away; the red circle (MicStoppedMark.tsx). */
  stopped?: boolean;
  /** Said "chat mode": what is said goes to /btw. */
  chat?: boolean;
  /** Said "dance entertainment": character dances to bundled music until stopped. */
  dancing?: boolean;
  /** The character has left: only its bar stands, and WebGL is freed. */
  asleep?: boolean;
  /** It leaves on its own, or the owner brings it back. */
  onSleep?: () => void;
  onWake?: () => void;
}) {
  const [speaking, setSpeaking] = useState(isSpeaking);
  const [preparing, setPreparing] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [minimised, setMinimised] = useState(false);

  useEffect(() => subscribeSpeaking(setSpeaking), []);
  useEffect(() => subscribePreparing(setPreparing), []);
  // Each reply as it starts to be said: the character gestures by its words
  // (model/gestures.ts), here and on the floating bar. During talking, non-talking
  // task/explanation tone clips are suppressed so the talking animations stay in charge.
  const [said, setSaid] = useState<Said | null>(null);
  const [saidLine] = useState(() => createSaidLine(setSaid));
  const speechStateRef = useRef({ speaking, busy, preparing });
  speechStateRef.current = { speaking, busy, preparing };
  const pendingPauseClip = useRef<string | null>(null);

  useEffect(() => saidLine.shown(said?.id), [said?.id, saidLine]);
  useEffect(
    () =>
      subscribeSpokenReply((text, clip) => {
        if (spokenClipAllowed(clip, speechStateRef.current.busy)) {
          saidLine.push(text, clip);
        }
      }),
    [saidLine],
  );
  // What the agent's work comes to: urgent moments play immediately; ordinary work gestures
  // mix in only during quiet pauses rather than cutting off active talking animations.
  useEffect(() => {
    const gestureFor = createWorkGestures();
    return subscribeWorkMoments((moment) => {
      const clip = gestureFor(moment);
      if (!clip) return;
      if (isUrgentWorkMoment(moment) || (!speechStateRef.current.speaking && !speechStateRef.current.preparing)) {
        pendingPauseClip.current = null;
        saidLine.push("", clip);
        return;
      }
      pendingPauseClip.current = clip;
    });
  }, [saidLine]);

  // Flush a deferred work gesture once speech settles into a real pause.
  useEffect(() => {
    if (speaking || preparing || !pendingPauseClip.current) return;
    const timer = window.setTimeout(() => {
      const clip = pendingPauseClip.current;
      if (!clip || speechStateRef.current.speaking || speechStateRef.current.preparing) return;
      pendingPauseClip.current = null;
      saidLine.push("", clip);
    }, PAUSE_GESTURE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [speaking, preparing, saidLine]);

  useEffect(() => {
    if (!interrupted) return;
    const timer = window.setTimeout(() => setInterrupted(false), INTERRUPTED_MS);
    return () => window.clearTimeout(timer);
  }, [interrupted]);

  // The blob swells with whoever is talking: the reply while it is spoken,
  // otherwise the owner's microphone. Set on the element, not through React,
  // so a level change every frame costs no render. It runs with motion reduced
  // too: it is not decoration but the panel's answer to "is it hearing me?".
  // A VRoid character (Settings › Voice) does not swell: its mouth and body move instead.
  const swell = useRef<HTMLDivElement | null>(null);
  const vroid = useVroidCharacter() !== null;
  // While a character stands, a reply's gesture sound comes just before the
  // reply (readAloud.ts lead-in, model/clipSounds.ts), and no sound of its own
  // starts while a reply is being made ready.
  useEffect(() => {
    if (!vroid) return;
    setReplyLeadIn(replyLeadIn);
    setReplyPending(isPreparingReply);
    return () => setReplyLeadIn(null);
  }, [vroid]);
  const figureSize = useAvatarSize();
  const live = useRef({ speaking, muted, micLevel, vroid });
  live.current = { speaking, muted, micLevel, vroid };
  useEffect(() => {
    let shown = 0;
    let frame = 0;
    const loop = () => {
      const now = live.current;
      const level = now.vroid ? 0 : now.speaking ? speechLevel() : now.muted ? 0 : now.micLevel();
      shown += (level - shown) * LEVEL_EASE;
      if (swell.current) swell.current.style.transform = `scale(${(1 + shown * LEVEL_GROWTH).toFixed(3)})`;
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, []);

  // The character leaving: it walks off (gestures.ts `WALK_OFF_CLIP`, the owner,
  // 2026-11-04), then the figure goes and its WebGL with it. Back in a moment it
  // walks in again: a new stage does when it had gone (VrmAvatar.tsx), and the one
  // still there is told to (`WALK_BACK_CLIP`) when it was woken mid-walk.
  const [gone, setGone] = useState(asleep);
  const walking = useRef(false);
  useEffect(() => {
    if (!asleep) {
      setGone(false);
      if (walking.current) saidLine.push("", WALK_BACK_CLIP);
      walking.current = false;
      return;
    }
    walking.current = true;
    saidLine.push("", WALK_OFF_CLIP);
    const timer = window.setTimeout(() => {
      walking.current = false;
      setGone(true);
    }, WALK_OFF_MS);
    return () => window.clearTimeout(timer);
  }, [asleep, saidLine]);

  // The turn's state for what follows the agent's work, and the character's own
  // lines by the clock (model/companion.ts).
  useEffect(() => {
    setAgentBusy(busy);
    return () => setAgentBusy(false);
  }, [busy]);
  const companionInputs = useRef({ busy, speaking, preparing, asleep, onSleep });
  companionInputs.current = { busy, speaking, preparing, asleep, onSleep };
  useEffect(() => {
    const companion = createCompanion({
      say: (line) => void speechQueue.say(SPEECH_RANK.progress, line),
      leave: () => companionInputs.current.onSleep?.(),
    });
    const tick = () => {
      const now = Date.now();
      const live = companionInputs.current;
      speechQueue.pump();
      companion.tick({
        now,
        busy: live.busy,
        busyFor: agentBusyFor(now),
        phase: agentPhase(),
        waitingOnOwner: agentWaitsOnOwner(),
        answeringAside: isAnsweringAside(),
        speaking: live.speaking,
        ownerTalking: isOwnerTalking(),
        speechPending: live.preparing || speechQueue.busy(),
        asleep: live.asleep,
        name: firstName(profileSnapshot()),
      });
    };
    tick();
    const timer = window.setInterval(tick, COMPANION_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const view = voiceModeView({ muted, stopped, chat, dancing, dictation, busy, preparing, speaking, interrupted, error });
  const interrupt = () => {
    if (!isSpeaking()) return;
    stopSpeaking();
    setInterrupted(true);
  };
  // While Watchman is minimized to its floating bar, the blob rides on the bar.
  useVoiceOnBar(
    { state: view.state, status: view.status, muted, stopped, asleep: gone, speaking, said },
    () => (live.current.speaking ? speechLevel() : live.current.muted ? 0 : live.current.micLevel()),
    { "toggle-mic": onToggleMic, end: onEnd, interrupt },
  );
  const micLabel = muted
    ? "Unmute the microphone"
    : stopped
      ? "Stopped: listening, nothing is written. Turn the microphone off"
      : "Mute the microphone";
  const phone = isPhoneMode();
  const iconButton = "btn btn-ghost btn-sm btn-icon";
  const anchor = useAnchor(anchorRef, shown && !phone);
  if (!shown) return null;
  const room = anchor ? anchor.room : windowRoom(window.innerHeight);
  const size = minimised ? PILL_STAGE : phone ? PHONE_STAGE : panelStage(figureSize.scale, room);
  // Too little room above the chat box for even a half-size figure: the bar alone stands there.
  const figureFits = (minimised || phone || stageFits(PANEL_STAGE, room)) && !gone;
  const standsOnBox = !phone && anchor !== null;

  return createPortal(
    <div
      role="region"
      aria-label="Voice mode"
      // A click in the panel leaves focus in the chat box (`keepFocus`): a
      // focused panel button would take the next Space as a press.
      onMouseDown={keepFocus}
      style={{ zIndex: LAYER.popover, ...(standsOnBox && anchor ? { right: anchor.right, bottom: anchor.bottom } : {}) }}
      // No frame and no backdrop (the owner, 2026-10-30): the figure stands
      // over the app on its see-through bar (VoiceStage.tsx). On a computer it
      // stands on its chat box's top edge, at the right (`anchorAbove`); a
      // phone's screen is small: the panel sits in its middle, the pill at the
      // top centre. With no chat box laid out, the top-right corner.
      data-stands-on-box={standsOnBox ? "" : undefined}
      className={`fixed isolate flex flex-col items-center text-content ${
        phone
          ? minimised
            ? "top-3 left-1/2 -translate-x-1/2"
            : "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
          : standsOnBox
            ? ""
            : "top-12 right-4"
      }`}
    >
      {/* The figure alone, in chat and in code sessions alike (the owner's
          call): no words or marks on it. The blob's colour says the state
          (voiceColours) and its head shows thinking; the VRoid character
          (VoiceAvatar.tsx) moves to the same states, its mouth to the reply's
          voice. A screen reader hears the state from the status line. */}
      <VoiceStage
        size={size}
        state={view.state}
        status={view.status}
        muted={muted}
        speaking={speaking}
        dancing={dancing}
        level={speechLevel}
        colours={voiceColours(view.state, muted)}
        swell={swell}
        onFigureClick={interrupt}
        said={said}
        side={phone ? "center" : "right"}
        sounds
        figure={figureFits}
        bar={
          <>
            <button
              type="button"
              onClick={onToggleMic}
              aria-label={micLabel}
              title={micLabel}
              aria-pressed={!muted}
              data-mic-state={micState(muted, stopped)}
              // The app's glass button (`.btn`, styles/index.css), round: brighter while it listens.
              className={`btn ${muted ? "" : "btn-primary"} relative size-8 rounded-full p-0`}
            >
              {muted ? <MicOff className="size-4" strokeWidth={2} /> : <Mic className="size-4" strokeWidth={2} />}
              {stopped && !muted ? <MicStoppedMark /> : null}
            </button>
            {asleep && onWake ? (
              <button type="button" onClick={onWake} aria-label="Bring the character back" title="Bring the character back" className={iconButton}>
                <Maximize2 className="size-3.5" />
              </button>
            ) : null}
            {minimised ? (
              <button type="button" onClick={() => setMinimised(false)} aria-label="Open the voice panel" title="Open" className={iconButton}>
                <Maximize2 className="size-3.5" />
              </button>
            ) : (
              <button type="button" onClick={() => setMinimised(true)} aria-label="Minimise the voice panel" title="Minimise" className={iconButton}>
                <Minus className="size-4" />
              </button>
            )}
            <button type="button" onClick={onEnd} aria-label="End voice mode" title="End voice mode" className={iconButton}>
              <X className="size-4" />
            </button>
          </>
        }
      />
      <span role="status" className="sr-only">
        {view.status}
      </span>
      {/* A failure is put into words, and where the owner's words are going
          when that is not the usual place: they must never have to wonder. */}
      {error && !minimised ? <p className="mt-1.5 max-w-[240px] text-center text-[12px] text-red-400">{error}</p> : null}
      {!error && !muted && stopped ? (
        <p data-voice-where="stopped" className="mt-1.5 max-w-[240px] text-center text-[12px] text-red-400">
          {STOPPED_STATUS}
        </p>
      ) : !error && !muted && dancing ? (
        <p data-voice-where="dance" className="mt-1.5 max-w-[240px] text-center text-[12px] text-accent">
          {DANCE_STATUS}
        </p>
      ) : !error && !muted && chat ? (
        <p data-voice-where="chat" className="mt-1.5 max-w-[240px] text-center text-[12px] text-accent">
          {CHAT_STATUS}
        </p>
      ) : null}
    </div>,
    document.body,
  );
}
