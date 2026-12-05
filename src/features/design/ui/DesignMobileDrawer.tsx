// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createPortal } from "react-dom";
import { ImagePlus, Palette, PenLine, Settings, SlidersHorizontal, X } from "../../../shared/ui/icons";
import { Select, Toggle } from "../../settings/ui/settingsControls";
import {
  ASPECT_RATIOS,
  AUDIO_OPERATIONS,
  CAMERA_MOTIONS,
  EDIT_IMAGE_OPERATIONS,
  getSubTypeDef,
  MASCOT_STYLES,
  STUDIO_DURATIONS,
  STUDIO_PRESETS,
  STUDIO_RESOLUTIONS,
} from "../model/designCatalog";
import type {
  AudioOperation,
  CameraMotionId,
  DesignSubTypeId,
  EditImageOperation,
  MascotStyleId,
  PolyCountTier,
  StudioDuration,
  StudioParamsState,
  StudioResolution,
} from "../model/designTypes";
import type { StudioDropdownOption } from "./DesignComposerControls";

export type StudioModalId = "presets" | "styles" | "refs" | "draw" | "lyrics";

interface DrawerRowProps {
  label: string;
  children: React.ReactNode;
}

function DrawerRow({ label, children }: DrawerRowProps) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-stroke py-2.5 last:border-b-0">
      <span className="text-[12.5px] font-medium text-content/85">{label}</span>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function DesignMobileDrawer({
  open,
  subType,
  params,
  modelOptions,
  referencesCount,
  onClose,
  onChangeParams,
  onOpenModal,
  onOpenDesignSettings,
}: {
  open: boolean;
  subType: DesignSubTypeId;
  params: StudioParamsState;
  modelOptions: readonly StudioDropdownOption[];
  referencesCount: number;
  onClose: () => void;
  onChangeParams: (patch: Partial<StudioParamsState>) => void;
  onOpenModal: (id: StudioModalId) => void;
  onOpenDesignSettings?: () => void;
}) {
  if (!open) return null;
  const def = getSubTypeDef(subType);
  const c = def.controls;
  const activePreset = STUDIO_PRESETS.find((p) => p.id === params.presetId);

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Studio options"
    >
      <button
        type="button"
        aria-label="Close Studio options"
        onClick={onClose}
        className="phone-drawer-scrim !z-0"
      />
      <aside
        data-studio-options-drawer
        className="phone-panel relative z-10 flex w-80 max-w-[calc(100vw-20px)] flex-col overflow-hidden bg-background-base/95 text-content backdrop-blur-2xl"
        style={{
          marginTop: "calc(env(safe-area-inset-top) + 10px)",
          marginBottom: "calc(env(safe-area-inset-bottom) + 10px)",
          marginRight: "calc(env(safe-area-inset-right) + 10px)",
        }}
      >
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-stroke px-4">
          <span className="text-[13px] font-semibold">{def.label} options</span>
          <button
            type="button"
            aria-label="Close Studio options drawer"
            onClick={onClose}
            className="grid size-7 place-items-center rounded-md text-content/60 hover:bg-content/8 hover:text-content"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
          <DrawerRow label="Design model">
            <Select
              label="Design model"
              value={params.model}
              options={modelOptions.map((o) => ({ value: o.value, label: o.label }))}
              onChange={(model) => onChangeParams({ model })}
            />
          </DrawerRow>

          {c.aspectRatio ? (
            <DrawerRow label="Aspect ratio">
              <Select
                label="Aspect ratio"
                value={params.aspectRatio}
                options={ASPECT_RATIOS.map((r) => ({ value: r.id, label: r.label }))}
                onChange={(aspectRatio) => onChangeParams({ aspectRatio })}
              />
            </DrawerRow>
          ) : null}

          {c.mascotStyle ? (
            <DrawerRow label="Mascot style">
              <Select
                label="Mascot style"
                value={params.mascotStyle}
                options={MASCOT_STYLES.map((m) => ({ value: m.id, label: m.label }))}
                onChange={(v) => onChangeParams({ mascotStyle: v as MascotStyleId })}
              />
            </DrawerRow>
          ) : null}

          {c.editOperation ? (
            <DrawerRow label="Edit operation">
              <Select
                label="Edit operation"
                value={params.editOperation}
                options={EDIT_IMAGE_OPERATIONS.map((o) => ({ value: o.id, label: o.label }))}
                onChange={(v) => onChangeParams({ editOperation: v as EditImageOperation })}
              />
            </DrawerRow>
          ) : null}

          {c.audioOperation ? (
            <DrawerRow label="Audio mode">
              <Select
                label="Audio mode"
                value={params.audioOperation}
                options={AUDIO_OPERATIONS.map((o) => ({ value: o.id, label: o.label }))}
                onChange={(v) => onChangeParams({ audioOperation: v as AudioOperation })}
              />
            </DrawerRow>
          ) : null}

          {c.cameraMotion ? (
            <DrawerRow label="Camera motion">
              <Select
                label="Camera motion"
                value={params.cameraMotion}
                options={CAMERA_MOTIONS.map((m) => ({ value: m.id, label: m.label }))}
                onChange={(v) => onChangeParams({ cameraMotion: v as CameraMotionId })}
              />
            </DrawerRow>
          ) : null}

          {c.duration ? (
            <DrawerRow label="Duration">
              <Select
                label="Duration"
                value={params.duration}
                options={STUDIO_DURATIONS.map((d) => ({ value: d, label: d }))}
                onChange={(v) => onChangeParams({ duration: v as StudioDuration })}
              />
            </DrawerRow>
          ) : null}

          {c.resolution ? (
            <DrawerRow label="Resolution">
              <Select
                label="Resolution"
                value={params.resolution}
                options={STUDIO_RESOLUTIONS.map((r) => ({ value: r, label: r }))}
                onChange={(v) => onChangeParams({ resolution: v as StudioResolution })}
              />
            </DrawerRow>
          ) : null}

          {c.polyCount ? (
            <>
              <DrawerRow label="Polygon density">
                <Select
                  label="Polygon density"
                  value={params.polyCount}
                  options={[
                    { value: "low", label: "Low Poly" },
                    { value: "medium", label: "Medium Poly" },
                    { value: "high", label: "High Poly" },
                  ]}
                  onChange={(v) => onChangeParams({ polyCount: v as PolyCountTier })}
                />
              </DrawerRow>
              <DrawerRow label="PBR textures">
                <Toggle
                  label="PBR textures"
                  on={params.pbrTextures}
                  onChange={(pbrTextures) => onChangeParams({ pbrTextures })}
                />
              </DrawerRow>
            </>
          ) : null}

          <div className="mt-3 grid grid-cols-2 gap-2">
            {c.presets ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenModal("presets");
                }}
                className="flex h-8.5 items-center justify-center gap-1.5 rounded-lg border border-content/12 bg-content/5 px-2.5 text-[12px] font-medium text-content/85 hover:bg-content/8"
              >
                <SlidersHorizontal className="size-3.5" />
                <span className="truncate">{activePreset ? activePreset.label : "Presets"}</span>
              </button>
            ) : null}
            {c.styles ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenModal("styles");
                }}
                className="flex h-8.5 items-center justify-center gap-1.5 rounded-lg border border-content/12 bg-content/5 px-2.5 text-[12px] font-medium text-content/85 hover:bg-content/8"
              >
                <Palette className="size-3.5" />
                <span>Styles</span>
              </button>
            ) : null}
            {c.references && def.referenceSlots.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenModal("refs");
                }}
                className="flex h-8.5 items-center justify-center gap-1.5 rounded-lg border border-content/12 bg-content/5 px-2.5 text-[12px] font-medium text-content/85 hover:bg-content/8"
              >
                <ImagePlus className="size-3.5" />
                <span>Refs{referencesCount ? ` (${referencesCount})` : ""}</span>
              </button>
            ) : null}
            {c.drawCanvas ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenModal("draw");
                }}
                className="flex h-8.5 items-center justify-center gap-1.5 rounded-lg border border-content/12 bg-content/5 px-2.5 text-[12px] font-medium text-content/85 hover:bg-content/8"
              >
                <PenLine className="size-3.5" />
                <span>Sketch</span>
              </button>
            ) : null}
          </div>
        </div>

        {onOpenDesignSettings ? (
          <div className="border-t border-stroke p-3">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenDesignSettings();
              }}
              className="flex h-8.5 w-full items-center justify-center gap-1.5 rounded-lg border border-content/12 bg-content/5 text-[12px] font-medium text-content/80 hover:bg-content/8 hover:text-content"
            >
              <Settings className="size-3.5" />
              <span>Manage Design models…</span>
            </button>
          </div>
        ) : null}
      </aside>
    </div>,
    document.body,
  );
}
