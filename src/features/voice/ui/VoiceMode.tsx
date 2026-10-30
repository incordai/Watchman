import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Maximize2, Mic, MicOff, Minus, X } from "../../../shared/ui/icons";
import { LAYER } from "../../../shared/lib/layers";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";
import type { DictationState } from "../model/dictation";
import { subscribePreparing } from "../model/readAloud";
import { isSpeaking, speechLevel, stopSpeaking, subscribeSpeaking } from "../model/speech";
import { voiceColours, voiceModeView } from "../model/voiceMode";
import { useVoiceOnBar } from "../../minibar/hooks/useVoiceOnBar";
import { GlassBackdrop } from "../../../app/shell/GlassBackdrop";
import { WorkBlob } from "./blob/WorkBlob";
import { useVroidCharacter, VoiceAvatar } from "./avatar/VoiceAvatar";

/**
 * A mouse press on a voice button leaves focus where it was (the chat box), as
 * Composer.tsx's own buttons do: a button that kept focus after a click took
 * the next Space as another click, and hands-free ended mid-conversation.
 * Reaching a button with Tab still focuses it, so Space and Enter work there.
 * Used by this panel and by VoiceButton.tsx's microphone and waves.
 */
export const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/** How long "Stopped" shows after the owner cuts a reply off. */
const INTERRUPTED_MS = 1200;
/** How much the blob grows at full voice, and how quickly it follows the level. */
const LEVEL_GROWTH = 0.22;
const LEVEL_EASE = 0.25;
/** The blob's size in the open panel and in the minimised pill. */
const PANEL_BLOB = 154;
const PILL_BLOB = 48;
/** A phone's screen is small: a smaller blob in a smaller panel. */
const PHONE_PANEL_BLOB = 112;

/**
 * The voice conversation, in a floating panel that leaves the app usable
 * beside it (the owner's call: not a full-screen takeover). The agent is a
 * blob that listens (and swells with the owner's voice), thinks, and speaks
 * (pulsing with its own voice), with a microphone, minimise and close — and no
 * words on it (the owner's call): what was said is in the conversation.
 * Minimised, it is a small pill with the blob, the microphone, open and close.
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
  dictation,
  muted,
  busy,
  error,
  micLevel,
  onToggleMic,
  onEnd,
}: {
  dictation: DictationState;
  muted: boolean;
  busy: boolean;
  error: string | null;
  /** The microphone's level, 0 to 1, read every frame. */
  micLevel: () => number;
  onToggleMic: () => void;
  onEnd: () => void;
}) {
  const [speaking, setSpeaking] = useState(isSpeaking);
  const [preparing, setPreparing] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const [minimised, setMinimised] = useState(false);

  useEffect(() => subscribeSpeaking(setSpeaking), []);
  useEffect(() => subscribePreparing(setPreparing), []);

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

  const view = voiceModeView({ muted, dictation, busy, preparing, speaking, interrupted, error });
  const interrupt = () => {
    if (!isSpeaking()) return;
    stopSpeaking();
    setInterrupted(true);
  };
  // While Watchman is minimized to its floating bar, the blob rides on the bar.
  useVoiceOnBar(
    { state: view.state, status: view.status, muted, speaking },
    () => (live.current.speaking ? speechLevel() : live.current.muted ? 0 : live.current.micLevel()),
    { "toggle-mic": onToggleMic, end: onEnd, interrupt },
  );
  const micLabel = muted ? "Unmute the microphone" : "Mute the microphone";
  const phone = isPhoneMode();
  // The blob alone, in chat and in code sessions alike (the owner's call): no
  // words or marks under it. Its colour says the state (voiceColours) and its
  // head shows thinking (the dots); a screen reader hears the state from the
  // panel's own status line. Or the owner's VRoid character (VoiceAvatar.tsx),
  // moving to the same states, its mouth to the reply's voice.
  const blob = (size: number, inPanel: boolean) => (
    <VoiceAvatar
      state={view.state}
      muted={muted}
      speaking={speaking}
      level={speechLevel}
      framing={inPanel ? "body" : "bust"}
      blob={
        <WorkBlob
          state={view.state}
          status={view.status}
          size={size}
          readout={false}
          clip={!inPanel}
          colours={voiceColours(view.state, muted)}
          steady
          calm={!inPanel}
        />
      }
    />
  );
  const micButton = (big: boolean) => (
    <button
      type="button"
      onClick={onToggleMic}
      aria-label={micLabel}
      title={micLabel}
      aria-pressed={!muted}
      // The app's glass button (`.btn`, styles/index.css), round: brighter while it listens.
      className={`btn ${muted ? "" : "btn-primary"} rounded-full p-0 ${big ? "size-14" : "size-9"}`}
    >
      {muted ? (
        <MicOff className={big ? "size-5" : "size-4"} strokeWidth={2} />
      ) : (
        <Mic className={big ? "size-5" : "size-4"} strokeWidth={2} />
      )}
    </button>
  );
  const iconButton = "btn btn-ghost btn-sm btn-icon";

  return createPortal(
    <div
      role="region"
      aria-label="Voice mode"
      // A click in the panel leaves focus in the chat box (`keepFocus`): a
      // focused panel button would take the next Space as a press.
      onMouseDown={keepFocus}
      style={{ zIndex: LAYER.popover }}
      // Glass, as the app's other popups: what is behind shows through, blurred (GlassBackdrop).
      className={`fixed isolate overflow-hidden rounded-2xl border border-content/10 text-content shadow-2xl ${
        minimised ? "" : phone ? "w-[min(260px,calc(100vw-2rem))]" : "w-[min(312px,calc(100vw-2rem))]"
      } ${
        // A phone's screen is small: the panel sits in its middle, the pill
        // at the top centre; on a computer both keep to the top-right corner.
        phone
          ? minimised
            ? "top-3 left-1/2 -translate-x-1/2"
            : "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
          : "top-12 right-4"
      }`}
    >
      <GlassBackdrop />
      <div className="relative z-[1]">
      {minimised ? (
        <div className="flex items-center gap-2 p-2">
          <div
            role="button"
            tabIndex={-1}
            aria-label={speaking ? "Interrupt the reply" : view.status}
            onClick={interrupt}
            className="relative shrink-0"
            style={{ width: PILL_BLOB + 8, height: PILL_BLOB + 8, cursor: speaking ? "pointer" : "default" }}
          >
            <div ref={swell} className="h-full w-full will-change-transform">
              {blob(PILL_BLOB, false)}
            </div>
          </div>
          <span role="status" className="sr-only">
            {view.status}
          </span>
          {micButton(false)}
          <button type="button" onClick={() => setMinimised(false)} aria-label="Open the voice panel" title="Open" className={iconButton}>
            <Maximize2 className="size-3.5" />
          </button>
          <button type="button" onClick={onEnd} aria-label="End voice mode" title="End voice mode" className={iconButton}>
            <X className="size-4" />
          </button>
        </div>
      ) : (
        <>
          {/* Above the blob's glow, which spreads to the panel's edges. */}
          <div className="relative z-40 flex items-center gap-1 px-3 pt-2">
            <span className="flex-1 text-[12px] font-medium text-content/55">Voice</span>
            <button type="button" onClick={() => setMinimised(true)} aria-label="Minimise the voice panel" title="Minimise" className={iconButton}>
              <Minus className="size-4" />
            </button>
            <button type="button" onClick={onEnd} aria-label="End voice mode" title="End voice mode" className={iconButton}>
              <X className="size-4" />
            </button>
          </div>

          <div
            role="button"
            tabIndex={-1}
            aria-label={speaking ? "Interrupt the reply" : view.status}
            title={speaking ? "Tap to interrupt" : undefined}
            onClick={interrupt}
            className={`relative mx-auto w-full ${phone ? "h-[176px]" : "h-[228px]"}`}
            style={{ cursor: speaking ? "pointer" : "default" }}
          >
            <div ref={swell} className="h-full w-full will-change-transform">
              {blob(phone ? PHONE_PANEL_BLOB : PANEL_BLOB, true)}
            </div>
          </div>

          <span role="status" className="sr-only">
            {view.status}
          </span>
          {/* Only a failure is put into words: the panel has nothing else to say. */}
          {error ? <p className="relative z-40 px-4 text-center text-[12px] text-red-400">{error}</p> : null}

          <div className="relative z-40 flex justify-center px-4 pt-2 pb-4">{micButton(true)}</div>
        </>
      )}
      </div>
    </div>,
    document.body,
  );
}
