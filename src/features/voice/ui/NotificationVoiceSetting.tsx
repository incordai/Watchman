// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { DEFAULT_ENGINE_VOICE } from "../model/engineSpeech";
import { speak, speechAvailable } from "../model/speech";
import { logSpeech } from "../model/speechLog";
import {
  loadVoicePreferences,
  saveNotifyEngineVoice,
  saveNotifySource,
  saveNotifySpeechVoice,
  subscribeVoicePreferences,
} from "../model/voicePreferences";
import { useEngineVoices, useSpeechVoices } from "./VoicePage";

const preferencesSnapshot = () => JSON.stringify(loadVoicePreferences());

/** The spoken notifications' preferences, live; read by SettingsView.tsx's Alerts rows. */
export function useNotificationVoice() {
  return JSON.parse(
    useSyncExternalStore(subscribeVoicePreferences, preferencesSnapshot, preferencesSnapshot),
  ) as ReturnType<typeof loadVoicePreferences>;
}

/**
 * The speaker and voice that say notifications (readAloud.ts
 * `speakNotification`), apart from the one that reads replies (VoicePage.tsx),
 * and a button to hear it. Shown in Settings › General › Alerts.
 */
export function NotificationVoiceSetting() {
  const prefs = useNotificationVoice();
  const engineVoices = useEngineVoices();
  const voices = useSpeechVoices();
  return (
    <>
      <SearchableSelect
        variant="pill"
        align="end"
        label="Who says notifications"
        value={prefs.notifySource}
        options={[
          { value: "engine", label: "Incord voice" },
          { value: "system", label: "This computer's voices" },
        ]}
        onChange={(value) => saveNotifySource(value === "system" ? "system" : "engine")}
      />
      {prefs.notifySource === "engine" ? (
        <SearchableSelect
          variant="pill"
          align="end"
          label="Notification voice"
          value={prefs.notifyEngineVoice}
          options={[
            { value: "", label: `Default (${DEFAULT_ENGINE_VOICE})` },
            ...engineVoices.map((name) => ({ value: name, label: name })),
          ]}
          onChange={saveNotifyEngineVoice}
        />
      ) : (
        <SearchableSelect
          variant="pill"
          align="end"
          label="Notification voice"
          value={prefs.notifySpeechVoice}
          options={[
            { value: "", label: "System voice" },
            ...voices.map((name) => ({ value: name, label: name })),
          ]}
          onChange={saveNotifySpeechVoice}
        />
      )}
      <button
        type="button"
        disabled={prefs.notifySource === "system" && !speechAvailable()}
        onClick={() => {
          logSpeech("try", { what: "notification-voice", allowedBy: "settings-try" });
          void speak("You have a decision notification.", {
            voiceName: prefs.notifySpeechVoice || undefined,
            lang: prefs.language || undefined,
            source: prefs.notifySource,
            engineVoice: prefs.notifyEngineVoice,
          });
        }}
        className="h-7 rounded-md border border-content/15 px-3 text-[12px] text-content/80 hover:border-content/30 hover:bg-content/10 hover:text-content disabled:opacity-40"
      >
        Try
      </button>
    </>
  );
}
