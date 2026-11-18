// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ComponentProps } from "react";
import { Check } from "../../../shared/ui/icons";
import { safeBackground, type OptionVisual } from "../model/questionVisuals";
import { usePaletteSwatches } from "./usePaletteSwatches";
import { usePreviewUrl } from "./usePreviewUrl";

/** An option's button props, with the mark of the option the keys move to. */
export type OptionButtonProps = ComponentProps<"button"> & { "data-highlighted"?: "true" };

/** What a tile draws: an option's name, its words and its picture (`model/questionVisuals.ts`). */
export type TileOption = { label: string; description?: string } & OptionVisual;

/**
 * One drawn option as a card in a grid: its picture (a CSS background, an image the agent made,
 * or a row of colour chips, light over dark), its name with a small tag, and its description. The
 * card is the option's button; a preview image has its own button to open it larger when the
 * caller can show it. Shared by the session's question form (`QuestionForm.tsx`) and the engine's
 * owner cards (`notifications/ui/DecisionCard.tsx`).
 */
export function OptionTile({
  option,
  active,
  multiSelect,
  buttonProps,
  onEnlarge,
}: {
  option: TileOption;
  active: boolean;
  multiSelect: boolean;
  buttonProps: OptionButtonProps;
  onEnlarge?: (src: string) => void;
}) {
  const src = usePreviewUrl(option.preview);
  const background = safeBackground(option.css);
  // A palette option shows the engine's set: the colours DESIGN.md will hold (`designPalette.ts`).
  const fromEngine = usePaletteSwatches(option.palette);
  const swatches = fromEngine?.swatches ?? option.swatches;
  const darkSwatches = fromEngine?.darkSwatches ?? option.darkSwatches;
  return (
    <div className="relative">
      <button
        {...buttonProps}
        data-option-card
        className={`flex h-full w-full flex-col overflow-hidden rounded-lg border text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-40 ${
          active ? "border-accent ring-2 ring-accent/60" : "border-content/15 hover:border-content/35"
        }`}
      >
        <span className="relative block h-20 w-full shrink-0 overflow-hidden bg-content/5">
          {background ? (
            <span className="block size-full" style={{ background }} data-option-css />
          ) : src ? (
            <img src={src} alt="" className="size-full object-cover" />
          ) : swatches?.length || darkSwatches?.length ? (
            <span className="flex size-full flex-col" data-option-swatches>
              {[swatches, darkSwatches].map((row, index) =>
                row?.length ? (
                  <span key={index} className="flex flex-1" title={index === 0 ? "Light" : "Dark"}>
                    {row.map((colour, chip) => (
                      <span key={`${colour}-${chip}`} className="flex-1" style={{ background: colour }} title={colour} />
                    ))}
                  </span>
                ) : null,
              )}
            </span>
          ) : null}
          {active ? (
            <span
              aria-hidden
              className={`absolute top-1.5 left-1.5 grid size-4 place-items-center bg-accent text-background-base ${
                multiSelect ? "rounded-[3px]" : "rounded-full"
              }`}
            >
              <Check className="size-3" strokeWidth={2.5} />
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5 p-2">
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-content" title={option.label}>
              {option.label}
            </span>
            {option.tag ? (
              <span className="shrink-0 rounded bg-content/10 px-1 text-[10px] text-content/60">{option.tag}</span>
            ) : null}
          </span>
          {option.description ? (
            <span className="line-clamp-2 text-[11px] leading-snug text-content/55" title={option.description}>
              {option.description}
            </span>
          ) : null}
        </span>
      </button>
      {src && onEnlarge ? (
        <button
          type="button"
          aria-label={`Enlarge the preview of ${option.label}`}
          className="absolute top-1.5 right-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white hover:bg-black/75"
          onClick={() => onEnlarge(src)}
        >
          Enlarge
        </button>
      ) : null}
    </div>
  );
}
