// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { isWebClient } from "../../../platform/web/mode";
import { openMicrophone, type Capture } from "../model/dictation";
import {
  deleteRustpotterWakeWord,
  enrollRustpotterWakeWord,
  getRustpotterWakeStatus,
  type RustpotterWakeStatus,
} from "../model/rustpotterWake";
import { DEFAULTS, PhraseSegmenter, toPcm16 } from "../model/voiceSegmenter";
import { DEFAULT_ASSISTANT_NAME, loadWakeIdentity } from "../model/wakeWord";

const TARGET_SAMPLES = 3;

export function WakeWordTrainerCard() {
  const [status, setStatus] = useState<RustpotterWakeStatus | null>(null);
  const [recording, setRecording] = useState(false);
  const [capturedCount, setCapturedCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const captureRef = useRef<Capture | null>(null);
  const clipsRef = useRef<Uint8Array[]>([]);

  const web = isWebClient();
  const wakeName = loadWakeIdentity().name || DEFAULT_ASSISTANT_NAME;
  const wakePhrase = `Hey ${wakeName}`;

  const stopRecording = () => {
    if (captureRef.current) {
      try {
        captureRef.current.stop();
      } catch {
        // Ignore teardown error.
      }
      captureRef.current = null;
    }
    setRecording(false);
  };

  useEffect(() => {
    if (web) return;
    let alive = true;
    void getRustpotterWakeStatus().then((st) => {
      if (alive) setStatus(st);
    });
    return () => {
      alive = false;
      stopRecording();
    };
  }, [web]);

  if (web) return null;

  const startTraining = async () => {
    setError(null);
    setMessage(null);
    clipsRef.current = [];
    setCapturedCount(0);
    setRecording(true);

    const segmenter = new PhraseSegmenter({
      ...DEFAULTS,
      minLevel: 0.004,
      aboveFloor: 2.0,
      voicing: 0.34,
      minVoicedMs: 120,
      minCommandMs: 100,
      preRollMs: 300,
      silenceMs: 420,
      maxMs: 2_600,
    });

    try {
      const cap = await openMicrophone((samples) => {
        for (const phrase of segmenter.push(samples)) {
          if (clipsRef.current.length >= TARGET_SAMPLES) return;
          const pcm = toPcm16(phrase.samples);
          if (pcm.length < 3_200) continue;
          clipsRef.current = [...clipsRef.current, pcm];
          const count = clipsRef.current.length;
          setCapturedCount(count);
          if (count >= TARGET_SAMPLES) {
            stopRecording();
            setBusy(true);
            void enrollRustpotterWakeWord(wakePhrase, clipsRef.current)
              .then((nextStatus) => {
                setStatus(nextStatus);
                setMessage(`Saved offline wake word “${wakePhrase}” (${TARGET_SAMPLES} samples). Standby now uses 0% idle STT.`);
              })
              .catch((err) => {
                setError(err instanceof Error ? err.message : String(err));
              })
              .finally(() => {
                setBusy(false);
              });
          }
        }
      });
      captureRef.current = cap;
    } catch (err) {
      stopRecording();
      setError(err instanceof Error ? err.message : "Could not open microphone.");
    }
  };

  const removeWakeWord = async (modelSlug: string) => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const nextStatus = await deleteRustpotterWakeWord(modelSlug);
      setStatus(nextStatus);
      setMessage(`Removed “${modelSlug}”. Standby will use default STT matching until you train again.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const models = status?.loaded_models ?? [];
  const trained = Boolean(status?.active && models.length > 0);

  return (
    <div className="space-y-2.5 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-medium text-ink">
            <span>Offline wake word (Rustpotter)</span>
            {trained ? (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500">
                Active · 0% idle STT
              </span>
            ) : (
              <span className="rounded-full bg-surface-subtle px-2 py-0.5 text-[11px] text-ink-soft">
                Not trained yet
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-ink-soft">
            Record yourself saying “{wakePhrase}” {TARGET_SAMPLES} times. Watchman builds a local Rust MFCC/DTW wake word tuned to your voice and accent, keeping CPU and RAM idle until you call it.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {recording ? (
            <button type="button" onClick={stopRecording} className="btn btn-sm">
              Cancel ({capturedCount}/{TARGET_SAMPLES})
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void startTraining()}
              className="btn btn-sm"
            >
              {busy ? "Saving…" : trained ? `Retrain “${wakePhrase}”` : `Train “${wakePhrase}” (${TARGET_SAMPLES}×)`}
            </button>
          )}
        </div>
      </div>

      {recording ? (
        <div className="rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-ink">
          Listening — say <span className="font-semibold">“{wakePhrase}”</span> naturally, pause a beat, then repeat ({capturedCount} of {TARGET_SAMPLES} captured).
        </div>
      ) : null}

      {models.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {models.map((m) => (
            <span
              key={m}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-xs text-ink"
            >
              <span>{m}.rpw</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void removeWakeWord(m)}
                className="text-ink-soft hover:text-rose-500"
                title={`Remove ${m}`}
                aria-label={`Remove ${m}`}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {message ? <p className="text-xs text-emerald-500">{message}</p> : null}
      {error ? <p className="text-xs text-rose-500">{error}</p> : null}
    </div>
  );
}
