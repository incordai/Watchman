// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Mic } from "../../../shared/ui/icons";
import { Dictation, type DictationState } from "../../voice/model/dictation";
import { languageCode } from "../../voice/model/voiceEngine";
import { dictationLanguage } from "../../voice/model/voicePreferences";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { notePhrase } from "../noteDictation";

const ERROR_KEY = "notes:dictation";

/**
 * The note editor's microphone (NotesView.tsx NoteEditor): tap to speak into
 * the note, tap again to stop; each phrase is typed as it is heard
 * (`onText`, placed at the cursor by the editor). The same speech engine and
 * language as the chat box (`voice/ui/VoiceButton.tsx`), without its
 * hands-free sending. One microphone: starting here stops dictation in any
 * other box (`Dictation.start`).
 */
export function NoteDictateButton({ onStart, onText }: { onStart: () => void; onText: (text: string) => void }) {
  const [state, setState] = useState<DictationState>("idle");
  const handlers = useRef({ onText });
  handlers.current = { onText };
  const dictation = useRef<Dictation | null>(null);
  if (!dictation.current) {
    dictation.current = new Dictation(
      {
        onText: (heard) => {
          clearError(ERROR_KEY);
          const text = notePhrase(heard);
          if (text) handlers.current.onText(text);
        },
        onState: setState,
        onError: (message) =>
          reportError(ERROR_KEY, "Dictation stopped", {
            say: "Dictation stopped, so your last words may not be written. Press the microphone to start again.",
            details: message,
          }),
      },
      () => languageCode(dictationLanguage()),
    );
  }
  // Leaving the note stops listening; nothing half-heard is typed into another note.
  useEffect(() => () => dictation.current?.abort(), []);

  const listening = state !== "idle" && dictation.current.listening;
  const label = listening ? "Stop dictating" : state === "transcribing" ? "Writing down what you said" : "Dictate";
  return (
    <button
      type="button"
      aria-pressed={listening}
      aria-label={label}
      title={label}
      onClick={() => {
        const voice = dictation.current!;
        if (voice.listening) {
          voice.stop();
          return;
        }
        onStart();
        voice.start();
      }}
      className={`btn btn-ghost btn-sm shrink-0 whitespace-nowrap !px-3.5 ${
        listening ? "text-red-400" : "text-content/75 hover:text-content"
      }`}
    >
      {state === "transcribing" ? (
        <LoaderCircle className="size-3.5 shrink-0 animate-spin" strokeWidth={1.75} />
      ) : (
        <Mic className="size-3.5 shrink-0" strokeWidth={1.75} />
      )}
      <span>{listening ? "Stop" : "Dictate"}</span>
    </button>
  );
}
