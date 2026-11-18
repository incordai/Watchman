// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useContext, useEffect, useMemo, useRef, useState, createContext } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, CircleHelp, Maximize2, Minimize2, Pause, Play, RotateCcw } from "../../../shared/ui/icons";
import { EXPLAIN_SCENES, paintScene, sceneById } from "../art/scenes";
import { engineEmbed, pickScenes } from "../model/sceneMatch";
import { voiceSentences, type SpokenSentence } from "../model/explainVoice";
import { cuesFromDurations, SENTENCE_GAP_S, type ExplainCues } from "../model/explainCues";
import type { ExplainMeta } from "../model/explainTool";
import { loadVoicePreferences } from "../../voice/model/voicePreferences";
import { playEffect } from "../../voice/model/speech";
import { createField, FULL_VIEW } from "./dotField";

/*
 * THE EXPLANATION CARD (the owner, 2026-11-17): an agent's `explain` call plays here, in its reply, as a spoken
 * dot-art deck. One scene per sentence, picked by meaning from Watchman's own library (`model/sceneMatch.ts`,
 * `art/scenes.ts`), each sentence said by the engine's speech model (`model/explainVoice.ts`) and timed to its
 * scene by the clips' lengths (`model/explainCues.ts`). Play, pause, step, replay, and expand to the full window;
 * a click on the scene (or "Ask about this") quotes that sentence in the message box for a question about it,
 * through the transcript's own add-to-chat (`ExplainAsk`). The sentences are in the turn's tool call, so the card stays in
 * the chat history; the same card shows the same scenes each time (seeded by its call).
 *
 * The ONE card for every chat: drawn by `sessions/ui/AgentTranscript.tsx` for the tool call's block, which both a
 * project's chats (`SessionPane.tsx`) and the Chat page (`chat/ui/ChatPage.tsx`) render, on the desktop and on
 * the phone. One card speaks at a time: playing one pauses any other.
 */

/** What the card is doing. `idle`: not played yet, its first scene and a play button over it. */
type Status = "idle" | "loading" | "playing" | "paused" | "ended";

/** A sound or a wait the card can stop. */
type Handle = { done: Promise<void>; stop: () => void };

/** What the card uses from the app; swapped in tests. */
export interface ExplainDeckDeps {
  pick: (sentences: readonly string[], seed: string) => Promise<string[]>;
  voice: (sentences: readonly string[]) => Promise<SpokenSentence[]>;
  play: (audio: AudioBuffer) => Handle;
  wait: (ms: number) => Handle;
}

function waitFor(ms: number): Handle {
  let finish: () => void = () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
    timer = setTimeout(resolve, ms);
  });
  return {
    done,
    stop: () => {
      clearTimeout(timer);
      finish();
    },
  };
}

const DEFAULT_DEPS: ExplainDeckDeps = {
  pick: (sentences, seed) => pickScenes(sentences, EXPLAIN_SCENES, engineEmbed, seed),
  voice: (sentences) => voiceSentences(sentences, loadVoicePreferences().engineVoice),
  play: playEffect,
  wait: waitFor,
};

/**
 * How a card asks the agent about one of its sentences: the transcript's add-to-chat (as the selection's "Add to
 * chat" does), which quotes the sentence in the message box for the owner's question; given by
 * `AgentTranscript.tsx`, none where the transcript has no message box.
 */
export const ExplainAsk = createContext<((text: string) => void) | undefined>(undefined);

/** The one card speaking now: playing another pauses it. */
let speaking: (() => void) | null = null;

/** One scene of the card, as dots that re-form when the scene changes. */
function Figure({ sceneId, onAsk, label }: { sceneId: string; onAsk?: () => void; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<ReturnType<typeof createField>>(null);

  useEffect(() => {
    if (!canvas.current || !host.current) return;
    const made = createField(canvas.current, host.current);
    field.current = made;
    return () => {
      made?.destroy();
      field.current = null;
    };
  }, []);

  useEffect(() => {
    if (!sceneId) return;
    const scene = sceneById(sceneId);
    field.current?.show({ id: scene.id, paint: (c) => paintScene(scene, c), pulses: scene.pulses });
  }, [sceneId]);

  return (
    <div
      ref={host}
      data-explain-scene={sceneId}
      className="relative w-full"
      style={{ aspectRatio: `${FULL_VIEW.w} / ${FULL_VIEW.h}` }}
    >
      <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />
      {onAsk ? (
        <button
          type="button"
          aria-label={`Ask about: ${label}`}
          title="Ask the agent about this"
          onClick={onAsk}
          className="absolute inset-0 cursor-help rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        />
      ) : null}
    </div>
  );
}

const iconButton =
  "grid size-7 shrink-0 place-items-center rounded-full text-content/60 transition-colors hover:bg-content/10 hover:text-content disabled:opacity-30 disabled:hover:bg-transparent";

export function ExplainDeck({ explain, seed, deps }: { explain: ExplainMeta; seed: string; deps?: Partial<ExplainDeckDeps> }) {
  const use = useMemo(() => ({ ...DEFAULT_DEPS, ...deps }), [deps]);
  const ask = useContext(ExplainAsk);
  // The same words keep the same list, so a re-render with a new array of them picks and speaks nothing new.
  const key = JSON.stringify(explain.sentences);
  const sentences = useMemo(() => JSON.parse(key) as string[], [key]);
  const last = sentences.length - 1;
  const [scenes, setScenes] = useState<string[]>([]);
  const [stage, setStage] = useState(0);
  const [status, setStatus] = useState<Status>("idle");
  const [cues, setCues] = useState<ExplainCues | null>(null);
  const [expanded, setExpanded] = useState(false);
  const spoken = useRef<SpokenSentence[] | null>(null);
  const run = useRef(0);
  const current = useRef<Handle | null>(null);

  // The scenes are picked as the card appears, so its first scene shows before it is played.
  useEffect(() => {
    let live = true;
    void use.pick(sentences, seed).then(
      (picked) => live && setScenes(picked),
      () => live && setScenes(sentences.map(() => EXPLAIN_SCENES[0].id)),
    );
    return () => {
      live = false;
    };
  }, [sentences, seed, use]);

  const stopSound = useCallback(() => {
    current.current?.stop();
    current.current = null;
  }, []);

  const pause = useCallback(() => {
    run.current += 1;
    stopSound();
    setStatus((s) => (s === "playing" || s === "loading" ? "paused" : s));
  }, [stopSound]);

  const playFrom = useCallback(
    async (from: number) => {
      const mine = ++run.current;
      stopSound();
      if (speaking && speaking !== pause) speaking();
      speaking = pause;
      setStage(from);
      if (!spoken.current) {
        setStatus("loading");
        const made = await use.voice(sentences);
        if (run.current !== mine) return;
        spoken.current = made;
      }
      const timing = cuesFromDurations(spoken.current.map((s) => s.duration), SENTENCE_GAP_S, sentences);
      setCues(timing);
      setStatus("playing");
      for (let i = from; i <= last; i += 1) {
        if (run.current !== mine) return;
        setStage(i);
        const clip = spoken.current[i]?.audio;
        current.current = clip ? use.play(clip) : use.wait(timing.durations[i] * 1000);
        await current.current.done;
        if (run.current !== mine) return;
        if (i < last) {
          current.current = use.wait(SENTENCE_GAP_S * 1000);
          await current.current.done;
        }
      }
      if (run.current !== mine) return;
      current.current = null;
      if (speaking === pause) speaking = null;
      setStatus("ended");
    },
    [sentences, last, pause, stopSound, use],
  );

  // A card scrolled out of the chat, or closed, stops speaking.
  useEffect(
    () => () => {
      run.current += 1;
      current.current?.stop();
      if (speaking === pause) speaking = null;
    },
    [pause],
  );

  // Escape leaves the full window.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const playing = status === "playing" || status === "loading";
  const go = (to: number) => {
    const next = Math.max(0, Math.min(last, to));
    if (playing) void playFrom(next);
    else setStage(next);
  };
  const toggle = () => {
    if (playing) pause();
    else void playFrom(status === "ended" ? 0 : stage);
  };
  const sentence = sentences[stage] ?? "";
  const askThis = ask ? () => ask(sentence) : undefined;

  const body = (
    <div
      data-explain-deck
      data-status={status}
      className={`liquid-glass flex min-w-0 flex-col gap-2 rounded-xl p-2.5 font-sans text-content ${expanded ? "h-full w-full max-w-5xl" : "w-full max-w-xl"}`}
    >
      {explain.title ? <div className="truncate px-1 text-[12px] font-semibold text-content/80">{explain.title}</div> : null}
      <div className="relative mx-auto w-full" style={expanded ? { maxWidth: "calc((100vh - 14rem) * 1.4545)" } : undefined}>
        <Figure sceneId={scenes[stage] ?? ""} onAsk={askThis} label={sentence} />
        {status === "idle" ? (
          <button
            type="button"
            aria-label="Play the explanation"
            onClick={() => void playFrom(stage)}
            className="liquid-glass absolute left-1/2 top-1/2 grid size-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full text-accent transition-transform hover:scale-105"
          >
            <Play className="ml-0.5 size-6" strokeWidth={2} fill="currentColor" />
          </button>
        ) : null}
      </div>
      <p aria-live="polite" className={`min-h-[2.5em] px-1 text-center leading-snug text-content ${expanded ? "text-[17px]" : "text-[13px]"}`}>
        {sentence}
      </p>
      <div role="group" aria-label="Scenes" className="flex gap-1 px-1">
        {sentences.map((s, i) => (
          <button
            key={i}
            type="button"
            aria-label={`Scene ${i + 1}: ${s}`}
            aria-current={i === stage ? "step" : undefined}
            onClick={() => go(i)}
            className="group flex h-4 min-w-0 items-center"
            style={{ flexGrow: cues ? Math.max(0.3, cues.durations[i]) : 1, flexBasis: 0 }}
          >
            <span className={`block h-1 w-full rounded-full transition-colors ${i === stage ? "bg-accent" : i < stage ? "bg-accent/40" : "bg-content/15 group-hover:bg-content/30"}`} />
          </button>
        ))}
      </div>
      <div className="flex items-center gap-0.5">
        <button type="button" aria-label={playing ? "Pause" : status === "ended" ? "Play again" : "Play"} onClick={toggle} className={iconButton}>
          {playing ? <Pause className="size-4" /> : status === "ended" ? <RotateCcw className="size-4" /> : <Play className="size-4" />}
        </button>
        <button type="button" aria-label="Previous scene" disabled={stage === 0} onClick={() => go(stage - 1)} className={iconButton}>
          <ChevronLeft className="size-3.5" />
        </button>
        <button type="button" aria-label="Next scene" disabled={stage === last} onClick={() => go(stage + 1)} className={iconButton}>
          <ChevronRight className="size-3.5" />
        </button>
        <button type="button" aria-label="Replay" onClick={() => void playFrom(0)} className={iconButton}>
          <RotateCcw className="size-3.5" />
        </button>
        <span className="ml-1 min-w-0 truncate text-[11px] text-content/45">
          {status === "loading" ? "Preparing the voice…" : `${stage + 1} / ${sentences.length}`}
        </span>
        <span className="flex-1" />
        {askThis ? (
          <button type="button" aria-label="Ask about this" title="Ask the agent about this scene" onClick={askThis} className={iconButton}>
            <CircleHelp className="size-3.5" />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={expanded ? "Leave full window" : "Full window"}
          onClick={() => setExpanded((v) => !v)}
          className={iconButton}
        >
          {expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </button>
      </div>
    </div>
  );

  if (!expanded) return body;
  return (
    <>
      <div className="w-full max-w-xl rounded-xl border border-dashed border-stroke p-3 text-[12px] text-content/45">
        Playing in the full window.
      </div>
      {createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={explain.title ? `Explanation: ${explain.title}` : "Explanation"}
          className="fixed inset-0 z-50 grid place-items-center bg-background-base/70 p-4 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setExpanded(false);
          }}
        >
          {body}
        </div>,
        document.body,
      )}
    </>
  );
}
