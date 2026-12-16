// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef, useState } from "react";
import { isWebClient } from "../../../platform/web/mode";
import { openMicrophone, type Capture } from "../model/dictation";
import {
  getWatchmanActivityPresets,
  INCU_SHORTCUT_PRESETS,
  type RustpotterPreset,
} from "../model/rustpotterCatalog";
import {
  deleteRustpotterWakeWord,
  enrollRustpotterWakeWord,
  getRustpotterWakeStatus,
  type RustpotterCategory,
  type RustpotterModelMeta,
  type RustpotterWakeStatus,
} from "../model/rustpotterWake";
import { DEFAULTS, PhraseSegmenter, toPcm16 } from "../model/voiceSegmenter";
import { DEFAULT_ASSISTANT_NAME, loadWakeIdentity } from "../model/wakeWord";

const TARGET_SAMPLES = 3;

type TrainerTab = "wake" | "voice_cmd" | "incu_shortcut";

function slugOf(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "uma";
}

export function WakeWordTrainerCard() {
  const [status, setStatus] = useState<RustpotterWakeStatus | null>(null);
  const [tab, setTab] = useState<TrainerTab>("wake");
  const [activeTarget, setActiveTarget] = useState<RustpotterPreset | null>(null);
  const [capturedCount, setCapturedCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const captureRef = useRef<Capture | null>(null);
  const clipsRef = useRef<Uint8Array[]>([]);

  const web = isWebClient();
  const wakeName = loadWakeIdentity().name || DEFAULT_ASSISTANT_NAME;
  const wakePhrase = `Hey ${wakeName}`;

  const wakePreset: RustpotterPreset = useMemo(
    () => ({
      id: "wake-primary",
      label: wakePhrase,
      phrase: wakePhrase,
      category: "wake",
      hint: "Wakes Watchman from standby with 0% idle STT",
    }),
    [wakePhrase],
  );
  const activityPresets = useMemo(() => getWatchmanActivityPresets(), []);

  const stopRecording = () => {
    if (captureRef.current) {
      try {
        captureRef.current.stop();
      } catch {
        // Ignore teardown error.
      }
      captureRef.current = null;
    }
    setActiveTarget(null);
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

  const trainedBySlug = new Map<string, RustpotterModelMeta>();
  for (const m of status?.models ?? []) {
    trainedBySlug.set(m.slug, m);
  }
  const countByCat = (cat: RustpotterCategory) =>
    (status?.models ?? []).filter((m) => m.category === cat).length;

  const startTraining = async (preset: RustpotterPreset) => {
    stopRecording();
    setError(null);
    setMessage(null);
    clipsRef.current = [];
    setCapturedCount(0);
    setActiveTarget(preset);

    const segmenter = new PhraseSegmenter({
      ...DEFAULTS,
      minLevel: 0.004,
      aboveFloor: 2.0,
      voicing: 0.34,
      minVoicedMs: 110,
      minCommandMs: 90,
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
            void enrollRustpotterWakeWord(preset.label, clipsRef.current, {
              category: preset.category,
              phrase: preset.phrase,
              threshold: preset.threshold,
            })
              .then((nextStatus) => {
                setStatus(nextStatus);
                setMessage(
                  `Saved offline acoustic model “${preset.label}” → “${preset.phrase}” (${TARGET_SAMPLES} samples).`,
                );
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

  const removeModel = async (slug: string, label?: string) => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const nextStatus = await deleteRustpotterWakeWord(slug);
      setStatus(nextStatus);
      setMessage(`Removed “${label || slug}”.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const activePresets: readonly RustpotterPreset[] =
    tab === "wake" ? [wakePreset] : tab === "voice_cmd" ? activityPresets : INCU_SHORTCUT_PRESETS;

  const totalTrained = status?.models?.length ?? 0;

  return (
    <div className="space-y-3 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
            <span>Offline acoustic triggers (Rustpotter)</span>
            {totalTrained > 0 ? (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-500">
                {totalTrained} trained · 0-STT fast path
              </span>
            ) : (
              <span className="rounded-full bg-surface-subtle px-2 py-0.5 text-[11px] text-ink-soft">
                Not trained yet
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-ink-soft">
            Record any wake word, Watchman activity word, or fixed Incu desktop/web shortcut {TARGET_SAMPLES} times. Watchman matches your exact voice offline in Rust (&lt;5 ms, 0 STT calls).
          </p>
        </div>
      </div>

      {/* Category tabs */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ["wake", `Wake word (${countByCat("wake")})`],
            ["voice_cmd", `Activity words (${countByCat("voice_cmd")})`],
            ["incu_shortcut", `Incu shortcuts (${countByCat("incu_shortcut")})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={
              tab === id
                ? "rounded-full bg-accent/15 px-2.5 py-1 text-xs font-medium text-accent"
                : "rounded-full bg-surface-subtle px-2.5 py-1 text-xs text-ink-soft hover:text-ink"
            }
          >
            {label}
          </button>
        ))}
      </div>

      {activeTarget ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-ink">
          <span>
            Listening — say <span className="font-semibold">“{activeTarget.label}”</span> naturally, pause a beat, then repeat ({capturedCount}/{TARGET_SAMPLES} captured).
          </span>
          <button type="button" onClick={stopRecording} className="btn btn-sm">
            Cancel
          </button>
        </div>
      ) : null}

      {/* Preset list for selected category */}
      <div className="max-h-64 divide-y divide-border/50 overflow-y-auto rounded-lg border border-border/60">
        {activePresets.map((preset) => {
          const slug = slugOf(preset.label);
          const trained = trainedBySlug.get(slug);
          const isRec = activeTarget?.id === preset.id;
          return (
            <div key={preset.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs font-medium text-ink">
                  <span className="truncate">“{preset.label}”</span>
                  {trained ? (
                    <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-500">
                      Trained
                    </span>
                  ) : null}
                </div>
                <p className="truncate text-[11px] text-ink-soft">{preset.hint}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {trained ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void removeModel(trained.slug, preset.label)}
                    className="btn btn-sm"
                    title={`Remove ${preset.label}`}
                  >
                    Remove
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => (isRec ? stopRecording() : void startTraining(preset))}
                  className="btn btn-sm"
                >
                  {isRec ? `Recording ${capturedCount}/${TARGET_SAMPLES}` : trained ? "Retrain" : `Train (${TARGET_SAMPLES}×)`}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {message ? <p className="text-xs text-emerald-500">{message}</p> : null}
      {error ? <p className="text-xs text-rose-500">{error}</p> : null}
    </div>
  );
}
