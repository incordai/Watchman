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
import { useAvatarSize, useVroidCharacter } from "./avatar/VoiceAvatar";
import { VoiceStage } from "./VoiceStage";
import { scaleStage, type StageSize } from "../model/avatar";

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
 * (model/avatar.ts `AVATAR_SIZES`), no taller than the window less this
 * (the space above the panel, its bar and a margin), so it never runs off.
 * The minimised pill and the phone keep their own size: small on purpose.
 */
const PANEL_CHROME = 120;
export const panelStage = (scale: number, windowHeight: number) =>
  scaleStage(PANEL_STAGE, scale, windowHeight - PANEL_CHROME);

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
  dictation,
  muted,
  busy,
  error,
  micLevel,
  onToggleMic,
  onEnd,
}: {
  /**
   * Its chat box's page is the one showing (VoiceButton.tsx `useOnShownPage`).
   * When not, nothing is drawn (the character's WebGL is freed too), but voice
   * mode runs on: listening, speaking, and the floating bar's figure.
   */
  shown?: boolean;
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
  const iconButton = "btn btn-ghost btn-sm btn-icon";
  if (!shown) return null;
  const size = minimised ? PILL_STAGE : phone ? PHONE_STAGE : panelStage(figureSize.scale, window.innerHeight);

  return createPortal(
    <div
      role="region"
      aria-label="Voice mode"
      // A click in the panel leaves focus in the chat box (`keepFocus`): a
      // focused panel button would take the next Space as a press.
      onMouseDown={keepFocus}
      style={{ zIndex: LAYER.popover }}
      // No frame and no backdrop (the owner, 2026-10-30): the figure stands
      // over the app on its see-through bar (VoiceStage.tsx). A phone's screen
      // is small: the panel sits in its middle, the pill at the top centre; on
      // a computer both keep to the top-right corner.
      className={`fixed isolate flex flex-col items-center text-content ${
        phone
          ? minimised
            ? "top-3 left-1/2 -translate-x-1/2"
            : "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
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
        level={speechLevel}
        colours={voiceColours(view.state, muted)}
        swell={swell}
        onFigureClick={interrupt}
        bar={
          <>
            <button
              type="button"
              onClick={onToggleMic}
              aria-label={micLabel}
              title={micLabel}
              aria-pressed={!muted}
              // The app's glass button (`.btn`, styles/index.css), round: brighter while it listens.
              className={`btn ${muted ? "" : "btn-primary"} size-8 rounded-full p-0`}
            >
              {muted ? <MicOff className="size-4" strokeWidth={2} /> : <Mic className="size-4" strokeWidth={2} />}
            </button>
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
      {/* Only a failure is put into words: the panel has nothing else to say. */}
      {error && !minimised ? <p className="mt-1.5 max-w-[240px] text-center text-[12px] text-red-400">{error}</p> : null}
    </div>,
    document.body,
  );
}
