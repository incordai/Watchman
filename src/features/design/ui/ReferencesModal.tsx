// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type ChangeEvent } from "react";
import { ImagePlus, Trash2 } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { getSubTypeDef } from "../model/designCatalog";
import type { DesignSubTypeId, ReferenceSlotDef, StudioReferenceItem } from "../model/designTypes";

function SlotCard({
  slotDef,
  item,
  onSet,
  onRemove,
}: {
  slotDef: ReferenceSlotDef;
  item?: StudioReferenceItem;
  onSet: (next: StudioReferenceItem) => void;
  onRemove: () => void;
}) {
  const [urlInput, setUrlInput] = useState("");

  const handleFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        onSet({
          slot: slotDef.slot,
          label: slotDef.label,
          dataUrl: reader.result,
          name: file.name,
          mimeType: file.type || "image/png",
        });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-content/10 bg-content/3 p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[12.5px] font-semibold text-content">{slotDef.label}</div>
          <div className="text-[11px] text-content/50">{slotDef.hint}</div>
        </div>
        {item ? (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${slotDef.label}`}
            className="grid size-6.5 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content"
          >
            <Trash2 className="size-3.5" />
          </button>
        ) : null}
      </div>

      {item ? (
        <div className="flex items-center gap-3">
          <img
            src={item.dataUrl}
            alt={slotDef.label}
            className="size-16 shrink-0 rounded-lg border border-content/10 object-cover"
          />
          <div className="min-w-0 flex-1 text-[11.5px] text-content/65">
            <div className="truncate font-medium text-content">{item.name ?? "Attached reference"}</div>
            <div className="truncate text-content/45">{slotDef.slot}</div>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-content/10 px-2.5 text-[12px] text-content/80 transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/8 hover:text-content active:scale-[0.97]">
            <ImagePlus className="size-3.5" />
            <span>Upload image</span>
            <input type="file" accept="image/*" onChange={handleFile} className="hidden" />
          </label>
          <div className="flex min-w-44 flex-1 items-center gap-1.5">
            <input
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Or paste image URL…"
              className="h-8 min-w-0 flex-1 rounded-md border border-content/10 bg-transparent px-2.5 text-[12px] text-content placeholder:text-content/35 focus:border-accent/60 focus:outline-none"
            />
            {urlInput.trim() ? (
              <button
                type="button"
                onClick={() => {
                  onSet({
                    slot: slotDef.slot,
                    label: slotDef.label,
                    dataUrl: urlInput.trim(),
                    name: "URL reference",
                  });
                  setUrlInput("");
                }}
                className="h-8 rounded-md bg-selection px-2.5 text-[11.5px] font-medium text-content hover:bg-selection-hover"
              >
                Attach
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

export function ReferencesModal({
  subType,
  references,
  onChange,
  onClose,
}: {
  subType: DesignSubTypeId;
  references: readonly StudioReferenceItem[];
  onChange: (next: StudioReferenceItem[]) => void;
  onClose: () => void;
}) {
  const def = getSubTypeDef(subType);
  const upsert = (nextItem: StudioReferenceItem) => {
    const rest = references.filter((r) => r.slot !== nextItem.slot);
    onChange([...rest, nextItem]);
  };
  const remove = (slot: string) => {
    onChange(references.filter((r) => r.slot !== slot));
  };

  return (
    <Modal
      title="Reference & Keyframe Lock"
      description={`Attach reference images for ${def.label}`}
      size="md"
      fitViewport
      onClose={onClose}
    >
      <div className="space-y-3 px-4 pb-4 pt-3">
        {def.referenceSlots.map((slotDef) => (
          <SlotCard
            key={slotDef.slot}
            slotDef={slotDef}
            item={references.find((r) => r.slot === slotDef.slot)}
            onSet={upsert}
            onRemove={() => remove(slotDef.slot)}
          />
        ))}
        <div className="flex justify-end pt-1">
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
