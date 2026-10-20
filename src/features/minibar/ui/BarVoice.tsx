import { useEffect, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { Mic, MicOff, X } from "../../../shared/ui/icons";
import { voiceColours } from "../../voice/model/voiceMode";
import { WorkBlob } from "../../voice/ui/blob/WorkBlob";
import {
  MINIBAR_VOICE_COMMAND_EVENT,
  MINIBAR_VOICE_LEVEL_EVENT,
  type BarVoice as BarVoiceState,
  type BarVoiceCommand,
} from "../model/minibar";

/** The blob's size on the bar, and how much it grows at full voice (as VoiceMode.tsx's pill). */
const BLOB = 40;
const LEVEL_GROWTH = 0.22;

const send = (command: BarVoiceCommand) => void emit(MINIBAR_VOICE_COMMAND_EVENT, command).catch(() => undefined);

/**
 * Voice mode riding on the floating bar (ui/MiniBar.tsx) while the workspace
 * is minimized: the blob, swelling with whoever is talking, with the
 * microphone and end buttons, as voice/ui/VoiceMode.tsx's minimised pill
 * draws it. The state and level come from VoiceMode (hooks/useVoiceOnBar.ts),
 * which also carries out the buttons; a tap on the blob interrupts a reply.
 */
export function BarVoice({ voice }: { voice: BarVoiceState }) {
  const swell = useRef<HTMLDivElement | null>(null);

  // Set on the element, not through React, so a level arriving many times a second costs no render.
  useEffect(() => {
    let live = true;
    let stop: (() => void) | null = null;
    void listen<number>(MINIBAR_VOICE_LEVEL_EVENT, ({ payload }) => {
      const level = Number.isFinite(payload) ? Math.min(1, Math.max(0, payload)) : 0;
      if (swell.current) swell.current.style.transform = `scale(${(1 + level * LEVEL_GROWTH).toFixed(3)})`;
    }).then(
      (unlisten) => (live ? (stop = unlisten) : unlisten()),
      () => undefined,
    );
    return () => {
      live = false;
      stop?.();
    };
  }, []);

  const micLabel = voice.muted ? "Unmute the microphone" : "Mute the microphone";
  return (
    <div
      role="region"
      aria-label="Voice mode"
      className="flex items-center gap-1.5 rounded-full border border-stroke bg-background-base/95 p-1 pr-2 text-content shadow-md"
    >
      <div
        role="button"
        tabIndex={-1}
        aria-label={voice.speaking ? "Interrupt the reply" : voice.status}
        title={voice.speaking ? "Tap to interrupt" : undefined}
        onClick={() => voice.speaking && send("interrupt")}
        className="relative shrink-0"
        style={{ width: BLOB + 4, height: BLOB + 4, cursor: voice.speaking ? "pointer" : "default" }}
      >
        <div ref={swell} className="h-full w-full transition-transform duration-75 will-change-transform">
          <WorkBlob
            state={voice.state}
            status={voice.status}
            size={BLOB}
            readout={false}
            colours={voiceColours(voice.state, voice.muted)}
            steady
            calm
          />
        </div>
      </div>
      <span role="status" className="sr-only">
        {voice.status}
      </span>
      <button
        type="button"
        onClick={() => send("toggle-mic")}
        aria-label={micLabel}
        title={micLabel}
        aria-pressed={!voice.muted}
        className={`grid size-8 shrink-0 place-items-center rounded-full transition-colors ${
          voice.muted ? "bg-content/10 text-content/70 hover:bg-content/15" : "primary-action"
        }`}
      >
        {voice.muted ? <MicOff className="size-4" strokeWidth={2} /> : <Mic className="size-4" strokeWidth={2} />}
      </button>
      <button
        type="button"
        onClick={() => send("end")}
        aria-label="End voice mode"
        title="End voice mode"
        className="grid size-7 shrink-0 place-items-center rounded-md text-content/55 hover:bg-content/10 hover:text-content"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
