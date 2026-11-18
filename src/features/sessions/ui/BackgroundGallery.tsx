// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Check } from "../../../shared/ui/icons";
import { styleOf, type BackgroundMode, type BackgroundPicks, type PageBackground } from "../model/designBackgrounds";
import { useDesignBackgrounds } from "./useDesignBackgrounds";

const MODES: { mode: BackgroundMode; label: string }[] = [
  { mode: "light", label: "Light theme" },
  { mode: "dark", label: "Dark theme" },
];

/**
 * A question option that is a gallery of page backgrounds (`gallery: backgrounds`, `model/questionVisuals.ts`): every
 * one of the engine's backgrounds, light and dark each in its own row that scrolls sideways (the owner, 2026-11-18:
 * "add them all in scroll so the user can see and scroll"), each drawn behind a small page so it reads as a page and
 * not a swatch. The owner picks one of each; `onPick` gets both, and `QuestionForm.tsx` sends them as the option's
 * answer (`userQuestion.ts` `galleryKey`).
 */
export function BackgroundGallery({
  label,
  description,
  picks,
  onPick,
}: {
  label: string;
  description?: string;
  picks: BackgroundPicks;
  onPick: (picks: BackgroundPicks) => void;
}) {
  const backgrounds = useDesignBackgrounds();
  return (
    <div className="mt-1.5 flex min-w-0 flex-col gap-2" data-background-gallery>
      <div className="min-w-0">
        <span className="block text-[12px] font-medium text-content">{label}</span>
        {description ? <span className="mt-0.5 block text-[11px] leading-snug text-content/50">{description}</span> : null}
      </div>
      {backgrounds === null ? (
        <p className="text-[11px] text-content/45">Loading the backgrounds…</p>
      ) : backgrounds.length === 0 ? (
        <p className="text-[11px] text-content/55">The memory engine did not give its backgrounds; type your choice instead.</p>
      ) : (
        MODES.map(({ mode, label: rowLabel }) => {
          const row = backgrounds.filter((background) => background.mode === mode);
          return (
            <div key={mode} role="group" aria-label={rowLabel} className="min-w-0">
              <p className="text-[11px] text-content/45">
                {rowLabel} · {row.length}
                {picks[mode] ? ` · ${row.find((background) => background.id === picks[mode])?.name ?? picks[mode]}` : ""}
              </p>
              <div className="mt-1 flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1.5" data-background-row={mode}>
                {row.map((background) => (
                  <BackgroundTile
                    key={background.id}
                    background={background}
                    active={picks[mode] === background.id}
                    onClick={() => onPick({ ...picks, [mode]: background.id })}
                  />
                ))}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

function BackgroundTile({ background, active, onClick }: { background: PageBackground; active: boolean; onClick: () => void }) {
  // The little page's words in the theme's own ink, as the project's page would have them.
  const ink = background.mode === "dark" ? "#f8fafc" : "#0f172a";
  return (
    <button
      type="button"
      aria-pressed={active}
      title={background.name}
      onClick={onClick}
      className={`flex w-36 shrink-0 snap-start flex-col overflow-hidden rounded-lg border text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
        active ? "border-accent ring-2 ring-accent/60" : "border-content/15 hover:border-content/35"
      }`}
    >
      <span className="relative isolate block h-20 w-full overflow-hidden" style={{ backgroundColor: background.base }}>
        <span aria-hidden className="absolute inset-0 -z-10" style={styleOf(background)} data-background-layer />
        <span aria-hidden className="flex h-full flex-col gap-1 p-2" style={{ color: ink }}>
          <span className="flex items-center gap-1">
            <span className="size-1.5 rounded-full" style={{ background: ink, opacity: 0.8 }} />
            <span className="h-1 w-8 rounded-full" style={{ background: ink, opacity: 0.5 }} />
          </span>
          <span className="mt-auto h-1.5 w-16 rounded-full" style={{ background: ink, opacity: 0.85 }} />
          <span className="h-1 w-20 rounded-full" style={{ background: ink, opacity: 0.45 }} />
        </span>
        {active ? (
          <span aria-hidden className="absolute top-1.5 right-1.5 grid size-4 place-items-center rounded-full bg-accent text-background-base">
            <Check className="size-3" strokeWidth={2.5} />
          </span>
        ) : null}
      </span>
      <span className="truncate px-2 py-1 text-[11px] text-content">{background.name}</span>
    </button>
  );
}
