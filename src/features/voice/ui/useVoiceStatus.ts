import { useEffect, useState } from "react";
import { fetchVoiceStatus, NO_VOICE, type VoiceStatus } from "../model/voiceEngine";

const VOICE_STATUS_EVENT = "watchman:voice-status";

/** Tells every chat box to re-read voice status, after a download or a removal. */
export const announceVoiceStatus = () => window.dispatchEvent(new Event(VOICE_STATUS_EVENT));

/** Whether the engine can take dictation; null while it is being asked. */
export function useVoiceStatus(): VoiceStatus | null {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetchVoiceStatus()
        .then((next) => alive && setStatus(next))
        .catch(() => alive && setStatus(NO_VOICE));
    load();
    window.addEventListener(VOICE_STATUS_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(VOICE_STATUS_EVENT, load);
    };
  }, []);
  return status;
}
