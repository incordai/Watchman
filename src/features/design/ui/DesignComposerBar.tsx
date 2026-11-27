// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import {
  Camera,
  Globe,
  ImagePlus,
  LoaderCircle,
  Palette,
  PenLine,
  SlidersHorizontal,
  Sparkles,
  WandSparkles,
  X,
} from "../../../shared/ui/icons";
import type { PopoverAnchor } from "../../../shared/ui/Popover";
import {
  ASPECT_RATIOS,
  AUDIO_OPERATIONS,
  CAMERA_MOTIONS,
  EDIT_IMAGE_OPERATIONS,
  filterModelsForSubType,
  getSubTypeDef,
  MASCOT_STYLES,
  STUDIO_DURATIONS,
  STUDIO_PRESETS,
  STUDIO_PROVIDERS,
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
  StudioModelInfo,
  StudioParamsState,
  StudioReferenceItem,
  StudioResolution,
} from "../model/designTypes";
import { AspectRatioGlyph, AspectRatioPopover } from "./AspectRatioPopover";
import { DrawCanvasModal } from "./DrawCanvasModal";
import { ReferencesModal } from "./ReferencesModal";
import { LyricsModal, PresetsModal, StylesModal } from "./StylesPresetsModals";

const PILL =
  "inline-flex h-7 items-center gap-1.5 rounded-lg border border-content/10 bg-content/3 px-2 text-[11.5px] text-content/80 transition-[background-color,border-color,color,transform] duration-150 ease-out hover:border-content/20 hover:bg-content/7 hover:text-content active:scale-[0.98]";
const SELECT_PILL =
  "h-7 rounded-lg border border-content/10 bg-content/3 px-2 text-[11.5px] text-content/85 focus:border-accent/60 focus:outline-none";

type StudioModalId = "presets" | "styles" | "refs" | "draw" | "lyrics";

function CreativeModeSelects({
  subType,
  params,
  onChange,
  onOpenLyrics,
}: {
  subType: DesignSubTypeId;
  params: StudioParamsState;
  onChange: (patch: Partial<StudioParamsState>) => void;
  onOpenLyrics: () => void;
}) {
  const c = getSubTypeDef(subType).controls;
  const lyricsLabel = params.lyrics.instrumental
    ? "Instrumental"
    : params.lyrics.mode === "write"
      ? "Custom Lyrics"
      : "Auto Lyrics";
  return (
    <>
      {c.mascotStyle ? (
        <select
          aria-label="Mascot style"
          value={params.mascotStyle}
          onChange={(e) => onChange({ mascotStyle: e.target.value as MascotStyleId })}
          className={SELECT_PILL}
        >
          {MASCOT_STYLES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      ) : null}

      {c.editOperation ? (
        <select
          aria-label="Edit operation"
          value={params.editOperation}
          onChange={(e) => onChange({ editOperation: e.target.value as EditImageOperation })}
          className={SELECT_PILL}
        >
          {EDIT_IMAGE_OPERATIONS.map((op) => (
            <option key={op.id} value={op.id}>
              {op.label}
            </option>
          ))}
        </select>
      ) : null}

      {c.audioOperation ? (
        <select
          aria-label="Audio mode"
          value={params.audioOperation}
          onChange={(e) => onChange({ audioOperation: e.target.value as AudioOperation })}
          className={SELECT_PILL}
        >
          {AUDIO_OPERATIONS.map((op) => (
            <option key={op.id} value={op.id}>
              {op.label}
            </option>
          ))}
        </select>
      ) : null}

      {c.lyrics && params.audioOperation === "song" ? (
        <button type="button" onClick={onOpenLyrics} className={PILL}>
          <span>{lyricsLabel}</span>
        </button>
      ) : null}
    </>
  );
}

function MotionAndMeshSelects({
  subType,
  params,
  onChange,
}: {
  subType: DesignSubTypeId;
  params: StudioParamsState;
  onChange: (patch: Partial<StudioParamsState>) => void;
}) {
  const c = getSubTypeDef(subType).controls;
  return (
    <>
      {c.cameraMotion ? (
        <label className="inline-flex items-center gap-1">
          <Camera className="size-3.5 text-content/50" />
          <select
            aria-label="Camera motion"
            value={params.cameraMotion}
            onChange={(e) => onChange({ cameraMotion: e.target.value as CameraMotionId })}
            className={SELECT_PILL}
          >
            {CAMERA_MOTIONS.map((cam) => (
              <option key={cam.id} value={cam.id}>
                {cam.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {c.duration ? (
        <select
          aria-label="Duration"
          value={params.duration}
          onChange={(e) => onChange({ duration: e.target.value as StudioDuration })}
          className={SELECT_PILL}
        >
          {STUDIO_DURATIONS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      ) : null}

      {c.resolution ? (
        <select
          aria-label="Resolution"
          value={params.resolution}
          onChange={(e) => onChange({ resolution: e.target.value as StudioResolution })}
          className={SELECT_PILL}
        >
          {STUDIO_RESOLUTIONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      ) : null}

      {c.polyCount ? (
        <>
          <select
            aria-label="Polygon density"
            value={params.polyCount}
            onChange={(e) => onChange({ polyCount: e.target.value as PolyCountTier })}
            className={SELECT_PILL}
          >
            <option value="low">Low Poly</option>
            <option value="medium">Medium Poly</option>
            <option value="high">High Poly</option>
          </select>
          <button
            type="button"
            onClick={() => onChange({ pbrTextures: !params.pbrTextures })}
            className={`${PILL} ${params.pbrTextures ? "border-accent/50 bg-selection text-content" : ""}`}
          >
            <span>PBR</span>
          </button>
        </>
      ) : null}
    </>
  );
}

function ComposerModalButtons({
  subType,
  params,
  referencesCount,
  onOpenModal,
}: {
  subType: DesignSubTypeId;
  params: StudioParamsState;
  referencesCount: number;
  onOpenModal: (id: StudioModalId) => void;
}) {
  const def = getSubTypeDef(subType);
  const c = def.controls;
  const activePreset = STUDIO_PRESETS.find((p) => p.id === params.presetId);
  return (
    <>
      {c.presets ? (
        <button
          type="button"
          onClick={() => onOpenModal("presets")}
          className={`${PILL} ${activePreset ? "border-accent/50 bg-selection text-content" : ""}`}
        >
          <SlidersHorizontal className="size-3.5" />
          <span>{activePreset ? activePreset.label : "Presets"}</span>
        </button>
      ) : null}

      {c.styles ? (
        <button
          type="button"
          onClick={() => onOpenModal("styles")}
          className={`${PILL} ${params.styles.trim() ? "border-accent/50 bg-selection text-content" : ""}`}
        >
          <Palette className="size-3.5" />
          <span>Styles</span>
        </button>
      ) : null}

      {c.references && def.referenceSlots.length > 0 ? (
        <button
          type="button"
          onClick={() => onOpenModal("refs")}
          className={`${PILL} ${referencesCount > 0 ? "border-accent/50 bg-selection text-content" : ""}`}
        >
          <ImagePlus className="size-3.5" />
          <span>Refs{referencesCount ? ` (${referencesCount})` : ""}</span>
        </button>
      ) : null}

      {c.drawCanvas ? (
        <button type="button" onClick={() => onOpenModal("draw")} className={PILL}>
          <PenLine className="size-3.5" />
          <span>Sketch</span>
        </button>
      ) : null}
    </>
  );
}

function ComposerModalsHost({
  subType,
  params,
  references,
  ratioAnchor,
  modal,
  onCloseRatio,
  onCloseModal,
  onChangeParams,
  onChangeReferences,
}: {
  subType: DesignSubTypeId;
  params: StudioParamsState;
  references: readonly StudioReferenceItem[];
  ratioAnchor: PopoverAnchor | null;
  modal: StudioModalId | null;
  onCloseRatio: () => void;
  onCloseModal: () => void;
  onChangeParams: (patch: Partial<StudioParamsState>) => void;
  onChangeReferences: (next: StudioReferenceItem[]) => void;
}) {
  const def = getSubTypeDef(subType);
  const defaultSketchSlot =
    subType === "edit-image" ? "mask_image" : def.category === "video" ? "first_frame" : "sketch_ref";
  return (
    <>
      {ratioAnchor ? (
        <AspectRatioPopover
          anchor={ratioAnchor}
          selected={params.aspectRatio}
          onSelect={(aspectRatio) => onChangeParams({ aspectRatio })}
          onClose={onCloseRatio}
        />
      ) : null}
      {modal === "presets" ? (
        <PresetsModal
          selected={params.presetId}
          onSelect={(presetId) => onChangeParams({ presetId })}
          onClose={onCloseModal}
        />
      ) : null}
      {modal === "styles" ? (
        <StylesModal
          subType={subType}
          value={params.styles}
          onChange={(styles) => onChangeParams({ styles })}
          onClose={onCloseModal}
        />
      ) : null}
      {modal === "refs" ? (
        <ReferencesModal
          subType={subType}
          references={references}
          onChange={onChangeReferences}
          onClose={onCloseModal}
        />
      ) : null}
      {modal === "draw" ? (
        <DrawCanvasModal
          defaultSlot={defaultSketchSlot}
          onAttach={({ slot, label, dataUrl }) => {
            const rest = references.filter((r) => r.slot !== slot);
            onChangeReferences([...rest, { slot, label, dataUrl, name: "Canvas sketch", mimeType: "image/png" }]);
            onCloseModal();
          }}
          onClose={onCloseModal}
        />
      ) : null}
      {modal === "lyrics" ? (
        <LyricsModal
          value={params.lyrics}
          onChange={(lyrics) => onChangeParams({ lyrics })}
          onClose={onCloseModal}
        />
      ) : null}
    </>
  );
}

function ReferenceChipsRow({
  references,
  onChangeReferences,
}: {
  references: readonly StudioReferenceItem[];
  onChangeReferences: (next: StudioReferenceItem[]) => void;
}) {
  if (references.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {references.map((ref) => (
        <span
          key={ref.slot}
          className="inline-flex h-6.5 items-center gap-1.5 rounded-md border border-content/12 bg-selection/60 pl-1.5 pr-1 text-[11px] text-content"
        >
          <span className="truncate font-medium">{ref.label}</span>
          <button
            type="button"
            aria-label={`Remove ${ref.label}`}
            onClick={() => onChangeReferences(references.filter((r) => r.slot !== ref.slot))}
            className="grid size-4.5 place-items-center rounded text-content/60 hover:bg-content/10 hover:text-content"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

interface DesignComposerBarProps {
  subType: DesignSubTypeId;
  params: StudioParamsState;
  models: readonly StudioModelInfo[];
  references: readonly StudioReferenceItem[];
  generating: boolean;
  planning: boolean;
  canGenerate: boolean;
  onChangeParams: (patch: Partial<StudioParamsState>) => void;
  onChangeReferences: (next: StudioReferenceItem[]) => void;
  onAutoDirect: () => void;
  onGenerate: () => void;
}

function ComposerSubmitButtons({
  planning,
  generating,
  canGenerate,
  onAutoDirect,
  onGenerate,
}: {
  planning: boolean;
  generating: boolean;
  canGenerate: boolean;
  onAutoDirect: () => void;
  onGenerate: () => void;
}) {
  return (
    <div className="ml-auto flex items-center gap-1.5">
      <button
        type="button"
        disabled={planning || generating}
        onClick={onAutoDirect}
        title="Expand brief or Product URL into a camera-directed Studio prompt"
        className={`${PILL} disabled:opacity-45`}
      >
        {planning ? <LoaderCircle className="size-3.5 animate-spin" /> : <WandSparkles className="size-3.5" />}
        <span>Auto-Direct</span>
      </button>

      <button
        type="button"
        disabled={!canGenerate || generating}
        onClick={onGenerate}
        className="inline-flex h-7.5 items-center gap-1.5 rounded-full border border-white/25 bg-accent px-3.5 text-[12px] font-semibold text-accent-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.32),0_2px_8px_rgba(0,0,0,0.18)] transition-[transform,opacity,filter] duration-150 ease-out hover:brightness-105 active:scale-[0.97] disabled:opacity-45"
      >
        {generating ? <LoaderCircle className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
        <span>{generating ? "Generating…" : "Generate"}</span>
      </button>
    </div>
  );
}

function ProviderModelSelects({
  shortLabel,
  provider,
  model,
  visibleModels,
  showAspectRatio,
  activeRatio,
  onToggleRatio,
  onChangeParams,
}: {
  shortLabel: string;
  provider: string;
  model: string;
  visibleModels: readonly StudioModelInfo[];
  showAspectRatio: boolean;
  activeRatio: { w: number; h: number; label: string };
  onToggleRatio: (el: HTMLButtonElement) => void;
  onChangeParams: (patch: Partial<StudioParamsState>) => void;
}) {
  return (
    <>
      <span className="inline-flex h-7 items-center rounded-md bg-selection px-2 text-[11px] font-semibold text-content">
        {shortLabel}
      </span>

      <select
        aria-label="Studio provider"
        value={provider}
        onChange={(e) => onChangeParams({ provider: e.target.value, model: "auto" })}
        className={SELECT_PILL}
      >
        {STUDIO_PROVIDERS.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>

      <select
        aria-label="Studio model"
        value={model}
        onChange={(e) => onChangeParams({ model: e.target.value })}
        className={`${SELECT_PILL} max-w-44 truncate`}
      >
        <option value="auto">Auto model</option>
        {visibleModels.map((m) => (
          <option key={`${m.provider}:${m.id}`} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>

      {showAspectRatio ? (
        <button
          type="button"
          aria-label="Aspect ratio"
          onClick={(e) => onToggleRatio(e.currentTarget)}
          className={PILL}
        >
          <AspectRatioGlyph w={activeRatio.w} h={activeRatio.h} />
          <span>{activeRatio.label}</span>
        </button>
      ) : null}
    </>
  );
}

export function DesignComposerBar({
  subType,
  params,
  models,
  references,
  generating,
  planning,
  canGenerate,
  onChangeParams,
  onChangeReferences,
  onAutoDirect,
  onGenerate,
}: DesignComposerBarProps) {
  const def = getSubTypeDef(subType);
  const c = def.controls;
  const [ratioAnchor, setRatioAnchor] = useState<PopoverAnchor | null>(null);
  const [modal, setModal] = useState<StudioModalId | null>(null);

  const visibleModels = filterModelsForSubType(models, subType, params.provider);
  const activeRatio = ASPECT_RATIOS.find((r) => r.id === params.aspectRatio) ?? ASPECT_RATIOS[0]!;

  return (
    <div data-design-composer-bar className="mb-1.5 space-y-1.5 rounded-xl border border-stroke bg-content/2 px-2.5 py-2">
      {c.productUrl ? (
        <label className="flex h-7.5 items-center gap-2 rounded-lg border border-content/10 bg-content/3 px-2.5 focus-within:border-accent/60">
          <Globe className="size-3.5 shrink-0 text-content/45" />
          <input
            value={params.productUrl}
            onChange={(e) => onChangeParams({ productUrl: e.target.value })}
            placeholder="Paste product https:// URL for Marketing Ad context…"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-content placeholder:text-content/35 focus:outline-none"
          />
        </label>
      ) : null}

      <ReferenceChipsRow references={references} onChangeReferences={onChangeReferences} />

      <div className="flex flex-wrap items-center gap-1.5">
        <ProviderModelSelects
          shortLabel={def.shortLabel}
          provider={params.provider}
          model={params.model}
          visibleModels={visibleModels}
          showAspectRatio={Boolean(c.aspectRatio)}
          activeRatio={activeRatio}
          onToggleRatio={(el) => setRatioAnchor(ratioAnchor ? null : el)}
          onChangeParams={onChangeParams}
        />
        <CreativeModeSelects
          subType={subType}
          params={params}
          onChange={onChangeParams}
          onOpenLyrics={() => setModal("lyrics")}
        />
        <MotionAndMeshSelects subType={subType} params={params} onChange={onChangeParams} />
        <ComposerModalButtons
          subType={subType}
          params={params}
          referencesCount={references.length}
          onOpenModal={setModal}
        />
        <ComposerSubmitButtons
          planning={planning}
          generating={generating}
          canGenerate={canGenerate}
          onAutoDirect={onAutoDirect}
          onGenerate={onGenerate}
        />
      </div>

      <ComposerModalsHost
        subType={subType}
        params={params}
        references={references}
        ratioAnchor={ratioAnchor}
        modal={modal}
        onCloseRatio={() => setRatioAnchor(null)}
        onCloseModal={() => setModal(null)}
        onChangeParams={onChangeParams}
        onChangeReferences={onChangeReferences}
      />
    </div>
  );
}
