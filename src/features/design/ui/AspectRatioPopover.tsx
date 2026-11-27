// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Check } from "../../../shared/ui/icons";
import { Popover, type PopoverAnchor } from "../../../shared/ui/Popover";
import { ASPECT_RATIOS } from "../model/designCatalog";

export function AspectRatioGlyph({ w, h }: { w: number; h: number }) {
  return (
    <span className="inline-flex size-4.5 shrink-0 items-center justify-center">
      <span
        style={{ width: `${Math.round(w * 0.8)}px`, height: `${Math.round(h * 0.8)}px` }}
        className="block rounded-[2px] border-[1.5px] border-current"
      />
    </span>
  );
}

export function AspectRatioPopover({
  anchor,
  selected,
  onSelect,
  onClose,
}: {
  anchor: PopoverAnchor;
  selected: string;
  onSelect: (ratio: string) => void;
  onClose: () => void;
}) {
  return (
    <Popover
      anchor={anchor}
      side="top"
      align="start"
      width={188}
      onDismiss={onClose}
      className="p-1.5"
      aria-label="Aspect ratio"
    >
      <div className="px-2 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-content/45">
        Aspect ratio
      </div>
      <div className="max-h-72 space-y-0.5 overflow-y-auto">
        {ASPECT_RATIOS.map((ratio) => {
          const active = ratio.id === selected;
          return (
            <button
              key={ratio.id}
              type="button"
              onClick={() => {
                onSelect(ratio.id);
                onClose();
              }}
              className={`flex h-7.5 w-full items-center gap-2.5 rounded-md px-2 text-left text-[12px] transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98] motion-reduce:transition-none ${
                active
                  ? "bg-selection font-medium text-content"
                  : "text-content/75 hover:bg-content/8 hover:text-content"
              }`}
            >
              <AspectRatioGlyph w={ratio.w} h={ratio.h} />
              <span className="flex-1">{ratio.label}</span>
              {active ? <Check className="size-3.5 text-accent" /> : null}
            </button>
          );
        })}
      </div>
    </Popover>
  );
}
