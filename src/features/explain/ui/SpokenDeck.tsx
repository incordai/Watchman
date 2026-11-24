// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { labelBox, runDrawing } from "../art/deckDraw";
import { createField, FULL_VIEW, type FieldScene } from "./dotField";

/*
 * A SPOKEN DECK WITH ITS OWN RECORDED VOICE: the website's deck player (incord-website
 * src/components/deck/voice-deck.tsx with json-deck.tsx's scene builder), brought into Watchman for the
 * orchestrator intro (the owner, 2026-11-23: copy what the site has). Each slide is a dot figure with its
 * sentence, and its voice is a recorded file, <voiceDir>/<slide id>.mp3: no speech model runs at all.
 *
 * The voice is the clock: a figure changes when the recording reaches the words it belongs to (the cues), the
 * slide moves on only when its voice has finished, and a muted deck still follows the recording, silently, with
 * the sentence shown as a caption. When the system refuses sound before the user has touched the window, the
 * deck waits on its first figure with a play button. It draws on whatever is behind it: no panel, no fill
 * (the owner: keep Watchman's own background).
 *
 * Used by `OrchestratorIntro.tsx`. Siblings: `ExplainDeck.tsx` (an agent's explain card, spoken by the engine's
 * voice) and `dotField.ts`, the dot figure both draw with.
 */

/** Dots take about this long to settle, so they start moving just before the words. */
const LEAD_S = 0.25;
/** The breath between one slide's voice ending and the next one's starting. */
const NEXT_SLIDE_GAP_MS = 900;

type LabelStyle = boolean | "accent";
type SceneFile = {
  draw: [string, ...unknown[]][];
  /** [text, x, y, style?], placed in the figure's own 640 by 440 space. */
  labels?: [string, number, number, LabelStyle?][];
  pulses?: [number, number, number, number][];
};
type Part = { frame: string; text: string; title?: string };
export type DeckSlide = { id: string; eyebrow: string; title: string; parts: Part[]; scenes: Record<string, SceneFile> };
export type DeckFile = { slides: DeckSlide[] };
export type DeckCues = Record<string, { starts: number[]; duration: number }>;

type Label = { text: string; x: number; y: number; big: boolean; accent: boolean };
type Scene = { field: FieldScene; labels: Label[] };

/** `waiting`: the system wants a click before it plays sound. */
type Status = "waiting" | "playing" | "paused" | "ended";

/** Each slide's scenes as dot figures, the labels cut out of the dots so their words read clearly. */
function toScenes(deck: DeckFile, name: string): Record<string, Record<string, Scene>> {
  const scenes: Record<string, Record<string, Scene>> = {};
  for (const slide of deck.slides) {
    scenes[slide.id] = {};
    for (const [key, file] of Object.entries(slide.scenes)) {
      const labels = (file.labels ?? []).map(([text, x, y, style]) => ({
        text,
        x,
        y,
        big: style === true,
        accent: style === true || style === "accent",
      }));
      scenes[slide.id][key] = {
        labels,
        field: {
          id: `decks/${name}/${slide.id}/${key}`,
          pulses: file.pulses,
          paint: (c) => {
            file.draw.forEach((entry) => runDrawing(c, entry));
            for (const l of labels) {
              const { w, h } = labelBox(l.text, l.big);
              c.clearRect(l.x - w / 2, l.y - h / 2, w, h);
            }
          },
        },
      };
    }
  }
  return scenes;
}

function Figure({ scene }: { scene: FieldScene }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<ReturnType<typeof createField> | null>(null);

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
    field.current?.show(scene);
  }, [scene]);

  return (
    <div ref={host} className="relative w-full" style={{ aspectRatio: `${FULL_VIEW.w} / ${FULL_VIEW.h}` }}>
      <canvas ref={canvas} aria-hidden className="pointer-events-none absolute left-0 top-0 h-full w-full" />
    </div>
  );
}

const control =
  "rounded-full px-3 py-1 font-mono text-[11px] uppercase tracking-[0.08em] text-content/60 transition-colors hover:bg-content/10 hover:text-content disabled:opacity-30 disabled:hover:bg-transparent";

export function SpokenDeck({
  name,
  deck,
  cues,
  voiceDir,
  muted,
  onMute,
  onFinish,
}: {
  /** Keys the figures' dot samples. */
  name: string;
  deck: DeckFile;
  cues: DeckCues;
  /** The folder in Watchman's public/ holding <slide id>.mp3. */
  voiceDir: string;
  muted: boolean;
  onMute: (muted: boolean) => void;
  /** The deck was skipped or reached its end. */
  onFinish: () => void;
}) {
  const slides = deck.slides;
  const scenes = useMemo(() => toScenes(deck, name), [deck, name]);
  const [index, setIndex] = useState(0);
  const [stage, setStage] = useState(0);
  const [status, setStatus] = useState<Status>("waiting");
  const audio = useRef<HTMLAudioElement>(null);
  const gap = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Set when the slide being moved to should speak as soon as the audio points at it. */
  const speakNext = useRef(false);
  /** The voice was stopped only because the window went out of sight. */
  const heldByTab = useRef(false);

  const LAST = slides.length - 1;
  const slide = slides[index];
  const { starts } = cues[slide.id];
  const part = slide.parts[stage];
  const scene = scenes[slide.id][part.frame];
  // The latest part so far that names a heading (ES2020 has no findLast).
  const heading = slide.parts.slice(0, stage + 1).reduce<string | undefined>((last, p) => p.title || last, undefined) ?? slide.title;

  const startVoice = useCallback(() => {
    const a = audio.current;
    if (!a) return;
    if (document.hidden) {
      heldByTab.current = true;
      setStatus("paused");
      return;
    }
    a.play().then(
      () => setStatus("playing"),
      (error: DOMException) => {
        // Sound refused until the window is touched: wait on the first figure with a play button.
        if (error.name === "NotAllowedError") setStatus("waiting");
        else setStatus("paused");
      },
    );
  }, []);

  useEffect(() => {
    if (audio.current) audio.current.muted = muted;
  }, [muted]);

  // The deck opens speaking, if the system allows it.
  useEffect(() => {
    startVoice();
  }, [startVoice]);

  // A slide just moved to speaks. React has already pointed the audio at it.
  useEffect(() => {
    if (!speakNext.current) return;
    speakNext.current = false;
    startVoice();
  }, [index, startVoice]);

  // While the voice plays, its own clock picks the figure.
  useEffect(() => {
    if (status !== "playing") return;
    let raf = 0;
    const follow = () => {
      const now = (audio.current?.currentTime ?? 0) + LEAD_S;
      let next = 0;
      starts.forEach((start, i) => {
        if (now >= start) next = i;
      });
      setStage(next);
      raf = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(raf);
  }, [status, starts]);

  // Out of sight, it holds, and goes on from there when it comes back.
  useEffect(() => {
    const onVisibility = () => {
      const a = audio.current;
      if (!a) return;
      if (document.hidden && !a.paused) {
        heldByTab.current = true;
        a.pause();
        setStatus("paused");
      } else if (!document.hidden && heldByTab.current) {
        heldByTab.current = false;
        startVoice();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [startVoice]);

  useEffect(() => () => clearTimeout(gap.current), []);

  const goTo = (wanted: number) => {
    const next = Math.max(0, Math.min(LAST, wanted));
    if (next === index) return;
    clearTimeout(gap.current);
    audio.current?.pause();
    speakNext.current = true;
    setStage(0);
    setStatus("playing");
    setIndex(next);
  };

  const toggle = () => {
    clearTimeout(gap.current);
    heldByTab.current = false;
    const a = audio.current;
    if (!a) return;
    if (status === "playing") {
      a.pause();
      setStatus("paused");
      return;
    }
    startVoice();
  };

  const onEnded = () => {
    setStage(slide.parts.length - 1);
    setStatus("ended");
    if (index === LAST) {
      onFinish();
      return;
    }
    // Hold here, so the next slide only comes once this one has been said.
    gap.current = setTimeout(() => {
      speakNext.current = true;
      setStage(0);
      setStatus("playing");
      setIndex(index + 1);
    }, NEXT_SLIDE_GAP_MS);
  };

  const waiting = status === "waiting";

  return (
    <div data-spoken-deck={name} className="pointer-events-auto mx-auto flex w-full max-w-3xl flex-col items-center gap-3 text-center">
      <nav aria-label="Slides" className="flex w-full max-w-md gap-1">
        {slides.map((s, i) => (
          <button
            key={s.id}
            type="button"
            onClick={() => goTo(i)}
            aria-label={`Slide ${i + 1}: ${s.eyebrow}`}
            aria-current={i === index ? "true" : undefined}
            className="group flex h-4 min-w-0 flex-1 items-center"
          >
            <span className={`block h-1 w-full rounded-full transition-colors ${i === index ? "bg-accent" : i < index ? "bg-accent/40" : "bg-content/15 group-hover:bg-content/30"}`} />
          </button>
        ))}
      </nav>
      <h2 className="m-0 text-lg font-semibold text-content">{heading}</h2>
      <figure data-slide={slide.id} data-stage={part.frame} className="relative m-0 w-full" style={{ maxWidth: "calc((100vh - 22rem) * 1.4545)", minWidth: "min(100%, 300px)" }}>
        <Figure scene={scene.field} />
        {scene.labels.map((l, i) => (
          <span
            key={`${slide.id}/${part.frame}/${i}`}
            className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap text-center font-mono ${l.big ? "text-sm font-medium text-accent sm:text-xl" : l.accent ? "text-[8px] font-medium text-accent sm:text-[11px]" : "text-[8px] text-content/80 sm:text-[10px]"}`}
            style={{ left: `${(l.x / FULL_VIEW.w) * 100}%`, top: `${(l.y / FULL_VIEW.h) * 100}%` }}
          >
            {l.text}
          </span>
        ))}
        {waiting ? (
          <button
            type="button"
            aria-label="Play the introduction"
            onClick={startVoice}
            className="liquid-glass absolute left-1/2 top-1/2 grid size-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full text-accent transition-transform hover:scale-105"
          >
            ▶
          </button>
        ) : null}
      </figure>
      <p aria-live="polite" className="m-0 min-h-[2.5em] max-w-xl text-[13px] leading-snug text-content/80">
        {part.text}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-1">
        {waiting ? null : (
          <button type="button" onClick={toggle} className={control}>
            {status === "playing" ? "Pause" : "Play"}
          </button>
        )}
        <button type="button" onClick={() => onMute(!muted)} aria-pressed={muted} className={control}>
          {muted ? "Sound on" : "Mute"}
        </button>
        <button type="button" onClick={() => goTo(index + 1)} disabled={index === LAST} aria-label="Next slide" className={control}>
          Next
        </button>
        <button type="button" onClick={onFinish} className={control}>
          Skip
        </button>
      </div>
      <audio ref={audio} src={`${voiceDir}/${slide.id}.mp3`} preload="auto" onEnded={onEnded} />
    </div>
  );
}
