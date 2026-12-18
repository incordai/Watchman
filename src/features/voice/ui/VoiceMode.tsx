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
import { VoiceDivertOverlay } from "./VoiceDivertOverlay";
import { scaleStage, stageFits, type StageSize } from "../model/avatar";
import { subscribeWorkMoments } from "../model/agentActivity";
import { createSaidLine, WALK_BACK_CLIP, WALK_OFF_CLIP, WALK_OFF_MS, type Said } from "../model/gestures";
import {
  createWorkGestures,
  isUrgentWorkMoment,
  PAUSE_GESTURE_DELAY_MS,
  spokenClipAllowed,
} from "../model/workGestures";
import { activeVoiceSurface } from "../model/voiceSurface";
import { BLOB_CURIOUS_HOLD_MS, isAskingQuestionText } from "./blob/ExpressiveBlobAvatar";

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

/** `anchorAbove` the chat box around `inside`, plus optional inline `[data-composer-voice-controls]` slot. */
function useAnchor(
  inside: RefObject<Element | null> | undefined,
  watching: boolean,
): { anchor: Anchor | null; controlsSlot: HTMLElement | null } {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [controlsSlot, setControlsSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!watching || !inside) {
      setControlsSlot(null);
      return;
    }
    const read = () => {
      const boxEl = inside.current?.closest("[data-composer-box]") ?? null;
      const box = boxEl?.getBoundingClientRect();
      const next = box && box.width > 0 ? anchorAbove(box, { width: window.innerWidth, height: window.innerHeight }) : null;
      setAnchor((prev) =>
        prev && next && prev.right === next.right && prev.bottom === next.bottom && prev.room === next.room ? prev : next,
      );
      const slot = boxEl?.querySelector<HTMLElement>("[data-composer-voice-controls]") ?? null;
      setControlsSlot((prev) => (prev === slot ? prev : slot));
    };
    read();
    const timer = window.setInterval(read, ANCHOR_MS);
    window.addEventListener("resize", read);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", read);
    };
  }, [watching, inside]);
  return { anchor, controlsSlot };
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
function useVoiceSpeechAndGestures(busy: boolean) {
  const [speaking, setSpeaking] = useState(isSpeaking);
  const [preparing, setPreparing] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [asking, setAsking] = useState(false);
  useEffect(() => subscribeSpeaking(setSpeaking), []);
  useEffect(() => subscribePreparing(setPreparing), []);

  const [said, setSaid] = useState<Said | null>(null);
  const [saidLine] = useState(() => createSaidLine(setSaid));
  const speechStateRef = useRef({ speaking, busy, preparing });
  speechStateRef.current = { speaking, busy, preparing };
  const pendingPauseClip = useRef<string | null>(null);
  const askingTimerRef = useRef<number | null>(null);

  useEffect(() => saidLine.shown(said?.id), [said?.id, saidLine]);
  useEffect(
    () =>
      subscribeSpokenReply((text, clip) => {
        if (askingTimerRef.current !== null) {
          window.clearTimeout(askingTimerRef.current);
          askingTimerRef.current = null;
        }
        if (isAskingQuestionText(text)) {
          setAsking(true);
        } else {
          setAsking(false);
        }
        const codeMode = activeVoiceSurface()?.startsWith("station") ?? false;
        if (spokenClipAllowed(clip, speechStateRef.current.busy, codeMode)) {
          saidLine.push(text, clip);
        }
      }),
    [saidLine],
  );
  // Once Uma finishes speaking a question, hold Curious while awaiting the user's answer
  // (or clear immediately when a new busy turn starts).
  useEffect(() => {
    if (busy) {
      setAsking(false);
      if (askingTimerRef.current !== null) {
        window.clearTimeout(askingTimerRef.current);
        askingTimerRef.current = null;
      }
      return;
    }
    if (!asking || speaking) return;
    askingTimerRef.current = window.setTimeout(() => {
      askingTimerRef.current = null;
      setAsking(false);
    }, BLOB_CURIOUS_HOLD_MS);
    return () => {
      if (askingTimerRef.current !== null) {
        window.clearTimeout(askingTimerRef.current);
        askingTimerRef.current = null;
      }
    };
  }, [asking, speaking, busy]);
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

  return { speaking, preparing, interrupted, setInterrupted, asking, said, saidLine };
}

function useBlobSwellAndWalk(
  speaking: boolean,
  muted: boolean,
  micLevel: () => number,
  asleep: boolean,
  saidLine: ReturnType<typeof createSaidLine>,
) {
  const swell = useRef<HTMLDivElement | null>(null);
  const vroid = useVroidCharacter() !== null;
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
    let lastScale = "";
    let lastPaint = 0;
    let frame = 0;
    const loop = (t: number) => {
      if (document.hidden) {
        frame = 0;
        return;
      }
      if (t - lastPaint >= 33) {
        lastPaint = t;
        const now = live.current;
        const level = now.vroid ? 0 : now.speaking ? speechLevel() : now.muted ? 0 : now.micLevel();
        shown += (level - shown) * LEVEL_EASE;
        if (shown < 0.002 && level === 0) shown = 0;
        const nextScale = `scale(${(1 + shown * LEVEL_GROWTH).toFixed(3)})`;
        if (swell.current && nextScale !== lastScale) {
          lastScale = nextScale;
          swell.current.style.transform = nextScale;
        }
      }
      frame = requestAnimationFrame(loop);
    };
    const onVis = () => {
      if (!document.hidden && !frame) frame = requestAnimationFrame(loop);
    };
    document.addEventListener("visibilitychange", onVis);
    frame = requestAnimationFrame(loop);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      cancelAnimationFrame(frame);
    };
  }, []);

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

  return { swell, figureSize, live, gone };
}

function useVoiceCompanion(
  busy: boolean,
  speaking: boolean,
  preparing: boolean,
  asleep: boolean,
  onSleep?: () => void,
) {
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
}

function VoiceModeControls({
  muted,
  stopped,
  asleep,
  minimised,
  compact = false,
  onToggleMic,
  onWake,
  onSetMinimised,
  onEnd,
}: {
  muted: boolean;
  stopped: boolean;
  asleep: boolean;
  minimised: boolean;
  compact?: boolean;
  onToggleMic: () => void;
  onWake?: () => void;
  onSetMinimised: (next: boolean) => void;
  onEnd: () => void;
}) {
  const micLabel = muted
    ? "Unmute the microphone"
    : stopped
      ? "Stopped: listening, nothing is written. Turn the microphone off"
      : "Mute the microphone";
  const iconButton = compact
    ? "grid size-5.5 place-items-center rounded-full text-content/70 transition-colors hover:bg-content/10 hover:text-content"
    : "btn btn-ghost btn-sm btn-icon";
  const micBtnClass = compact
    ? `btn ${muted ? "" : "btn-primary"} relative size-5.5 rounded-full p-0`
    : `btn ${muted ? "" : "btn-primary"} relative size-8 rounded-full p-0`;
  const micIconClass = compact ? "size-3" : "size-4";
  const actIconClass = compact ? "size-3" : "size-4";
  return (
    <>
      <button
        type="button"
        onClick={onToggleMic}
        aria-label={micLabel}
        title={micLabel}
        aria-pressed={!muted}
        data-mic-state={micState(muted, stopped)}
        className={micBtnClass}
      >
        {muted ? <MicOff className={micIconClass} strokeWidth={2} /> : <Mic className={micIconClass} strokeWidth={2} />}
        {stopped && !muted ? <MicStoppedMark /> : null}
      </button>
      {asleep && onWake ? (
        <button type="button" onClick={onWake} aria-label="Bring the character back" title="Bring the character back" className={iconButton}>
          <Maximize2 className={compact ? "size-3" : "size-3.5"} />
        </button>
      ) : null}
      {minimised ? (
        <button type="button" onClick={() => onSetMinimised(false)} aria-label="Open the voice panel" title="Open" className={iconButton}>
          <Maximize2 className={compact ? "size-3" : "size-3.5"} />
        </button>
      ) : (
        <button type="button" onClick={() => onSetMinimised(true)} aria-label="Minimise the voice panel" title="Minimise" className={iconButton}>
          <Minus className={actIconClass} />
        </button>
      )}
      <button type="button" onClick={onEnd} aria-label="End voice mode" title="End voice mode" className={iconButton}>
        <X className={actIconClass} />
      </button>
    </>
  );
}

function VoiceModeNotice({
  error,
  muted,
  stopped,
  dancing,
  chat,
  minimised,
}: {
  error: string | null;
  muted: boolean;
  stopped: boolean;
  dancing: boolean;
  chat: boolean;
  minimised: boolean;
}) {
  if (error) {
    return !minimised ? <p className="mt-1.5 max-w-[240px] text-center text-[12px] text-red-400">{error}</p> : null;
  }
  if (muted) return null;
  if (stopped) {
    return (
      <p data-voice-where="stopped" className="mt-1.5 max-w-[240px] text-center text-[12px] text-red-400">
        {STOPPED_STATUS}
      </p>
    );
  }
  if (dancing) {
    return (
      <p data-voice-where="dance" className="mt-1.5 max-w-[240px] text-center text-[12px] text-accent">
        {DANCE_STATUS}
      </p>
    );
  }
  if (chat) {
    return (
      <p data-voice-where="chat" className="mt-1.5 max-w-[240px] text-center text-[12px] text-accent">
        {CHAT_STATUS}
      </p>
    );
  }
  return null;
}

type VoiceModeProps = {
  shown?: boolean;
  anchor?: RefObject<Element | null>;
  dictation: DictationState;
  muted: boolean;
  busy: boolean;
  error: string | null;
  micLevel: () => number;
  onToggleMic: () => void;
  onEnd: () => void;
  stopped?: boolean;
  chat?: boolean;
  dancing?: boolean;
  asleep?: boolean;
  onSleep?: () => void;
  onWake?: () => void;
};

function voiceModePlacementClass(phone: boolean, minimised: boolean, standsOnBox: boolean): string {
  if (phone) {
    return minimised
      ? "top-3 left-1/2 -translate-x-1/2"
      : "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2";
  }
  return standsOnBox ? "" : "top-12 right-4";
}

export function VoiceMode(props: VoiceModeProps) {
  const {
    shown = true, anchor: anchorRef, dictation, muted, busy, error,
    micLevel, onToggleMic, onEnd, stopped = false, chat = false,
    dancing = false, asleep = false, onSleep, onWake,
  } = props;
  const [minimised, setMinimised] = useState(false);
  const { speaking, preparing, interrupted, setInterrupted, asking, said, saidLine } = useVoiceSpeechAndGestures(busy);
  const { swell, figureSize, live, gone } = useBlobSwellAndWalk(speaking, muted, micLevel, asleep, saidLine);
  useVoiceCompanion(busy, speaking, preparing, asleep, onSleep);

  const view = voiceModeView({ muted, stopped, chat, dancing, dictation, busy, preparing, speaking, interrupted, error });
  const blobAsking = asking || agentWaitsOnOwner();
  const blobUserSpeaking = dictation === "transcribing";
  const blobStartled = interrupted || Boolean(error);
  const blobLevel = () => (live.current.speaking ? speechLevel() : live.current.muted ? 0 : live.current.micLevel());
  const interrupt = () => {
    if (!isSpeaking()) return;
    stopSpeaking();
    setInterrupted(true);
  };
  useVoiceOnBar(
    {
      state: view.state,
      status: view.status,
      muted,
      stopped,
      asleep: gone,
      speaking,
      userSpeaking: blobUserSpeaking,
      asking: blobAsking,
      startled: blobStartled,
      longIdle: asleep,
      said,
    },
    blobLevel,
    { "toggle-mic": onToggleMic, end: onEnd, interrupt },
  );
  const phone = isPhoneMode();
  const { anchor, controlsSlot } = useAnchor(anchorRef, shown && !phone);
  if (!shown) return null;
  const standsOnBox = !phone && anchor !== null;
  // When docked inline inside ComposerTopBar's `[data-composer-voice-controls]` slot (Chat & Station),
  // remove the floating bar beneath the figure so the half-man / 3D blob sits FLUSH right on the
  // composer box's top edge (zero gap!) and controls live cleanly inside the text input bar.
  const dockedInComposer = standsOnBox && controlsSlot !== null;
  const room = anchor ? (dockedInComposer ? anchor.room + BAR_PX + ANCHOR_GAP : anchor.room) : windowRoom(window.innerHeight);
  const size = minimised ? PILL_STAGE : phone ? PHONE_STAGE : panelStage(figureSize.scale, room);
  const figureFits = (minimised || phone || stageFits(PANEL_STAGE, room)) && !gone;
  const placementClass = voiceModePlacementClass(phone, minimised, standsOnBox);
  const dockedBottom = anchor ? Math.max(0, anchor.bottom - ANCHOR_GAP) : 0;

  const controls = (
    <VoiceModeControls
      muted={muted}
      stopped={stopped}
      asleep={asleep}
      minimised={minimised}
      compact={dockedInComposer}
      onToggleMic={onToggleMic}
      onWake={onWake}
      onSetMinimised={setMinimised}
      onEnd={onEnd}
    />
  );

  return (
    <>
      {dockedInComposer && controlsSlot
        ? createPortal(
            <div
              role="toolbar"
              aria-label="Voice mode"
              data-voice-bar=""
              data-voice-bar-docked=""
              onMouseDown={keepFocus}
              className="flex h-7 items-center gap-0.5 rounded-full border border-content/12 bg-content/[0.04] px-1 text-content"
            >
              {controls}
            </div>,
            controlsSlot,
          )
        : null}
      {createPortal(
        <div
          role="region"
          aria-label="Voice mode"
          onMouseDown={keepFocus}
          style={{
            zIndex: LAYER.popover,
            ...(standsOnBox && anchor
              ? { right: anchor.right, bottom: dockedInComposer ? dockedBottom : anchor.bottom }
              : {}),
          }}
          data-stands-on-box={standsOnBox ? "" : undefined}
          className={`fixed isolate flex flex-col items-center text-content ${dockedInComposer ? "pointer-events-none" : ""} ${placementClass}`}
        >
          <div className={dockedInComposer ? "pointer-events-auto" : undefined}>
            <VoiceStage
              size={size}
              state={view.state}
              status={view.status}
              muted={muted}
              speaking={speaking}
              userSpeaking={blobUserSpeaking}
              asking={blobAsking}
              startled={blobStartled}
              longIdle={asleep}
              dancing={dancing}
              level={blobLevel}
              colours={voiceColours(view.state, muted)}
              swell={swell}
              onFigureClick={interrupt}
              said={said}
              side={phone ? "center" : "right"}
              sounds
              figure={figureFits}
              bar={dockedInComposer ? null : controls}
            />
          </div>
          <span role="status" className="sr-only">
            {view.status}
          </span>
          <VoiceModeNotice
            error={error}
            muted={muted}
            stopped={stopped}
            dancing={dancing}
            chat={chat}
            minimised={minimised}
          />
          <VoiceDivertOverlay />
        </div>,
        document.body,
      )}
    </>
  );
}
