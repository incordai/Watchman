// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Camera,
  Clock,
  Globe,
  ImagePlus,
  LoaderCircle,
  Maximize2,
  MessageSquarePlus,
  Mic,
  Palette,
  PenLine,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  WandSparkles,
  X,
} from "../../../shared/ui/icons";
import type { PopoverAnchor } from "../../../shared/ui/Popover";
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
import {
  enabledModelsForSubType,
  loadDesignModelsConfig,
  subscribeDesignModelsConfig,
} from "../model/designModelsStore";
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
import {
  HoverRevealButton,
  HoverRevealMenu,
  WatchmanStudioSelect,
  type StudioDropdownOption,
} from "./DesignComposerControls";
import { DesignMobileDrawer, type StudioModalId } from "./DesignMobileDrawer";
import { DrawCanvasModal } from "./DrawCanvasModal";
import { ReferencesModal } from "./ReferencesModal";
import { LyricsModal, PresetsModal, StylesModal } from "./StylesPresetsModals";

function InlineReferenceStrip({
  subType,
  references,
  onChangeReferences,
}: {
  subType: DesignSubTypeId;
  references: readonly StudioReferenceItem[];
  onChangeReferences: (next: StudioReferenceItem[]) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const def = getSubTypeDef(subType);
  if (!def.controls.references || def.referenceSlots.length === 0) return null;

  const firstEmptySlot =
    def.referenceSlots.find((s) => !references.some((r) => r.slot === s.slot)) ?? def.referenceSlots[0]!;

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      const rest = references.filter((r) => r.slot !== firstEmptySlot.slot);
      onChangeReferences([
        ...rest,
        {
          slot: firstEmptySlot.slot,
          label: firstEmptySlot.label,
          dataUrl,
          name: file.name,
          mimeType: file.type,
        },
      ]);
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5">
      {references.map((ref) => (
        <div
          key={ref.slot}
          title={`${ref.label}${ref.name ? `: ${ref.name}` : ""}`}
          className="group relative size-11 shrink-0 overflow-hidden rounded-lg border border-content/15 bg-content/6"
        >
          <img src={ref.dataUrl} alt={ref.label} className="size-full object-cover" />
          <button
            type="button"
            aria-label={`Remove ${ref.label}`}
            onClick={() => onChangeReferences(references.filter((r) => r.slot !== ref.slot))}
            className="absolute top-0.5 right-0.5 grid size-4 place-items-center rounded-full bg-black/70 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
          >
            <X className="size-2.5" />
          </button>
        </div>
      ))}
      <button
        type="button"
        title={`Add ${firstEmptySlot.label}`}
        aria-label={`Upload ${firstEmptySlot.label}`}
        onClick={() => fileRef.current?.click()}
        className="grid size-11 shrink-0 place-items-center rounded-lg border border-dashed border-content/18 bg-content/[0.02] text-content/50 transition-colors hover:border-content/35 hover:bg-content/6 hover:text-content"
      >
        <Plus className="size-4" />
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          handleFile(e.target.files?.[0]);
          e.currentTarget.value = "";
        }}
      />
    </div>
  );
}

function DesktopHoverControlsRow({
  subType,
  params,
  referencesCount,
  onChangeParams,
  onOpenRatio,
  onOpenModal,
}: {
  subType: DesignSubTypeId;
  params: StudioParamsState;
  referencesCount: number;
  onChangeParams: (patch: Partial<StudioParamsState>) => void;
  onOpenRatio: (anchor: HTMLButtonElement) => void;
  onOpenModal: (id: StudioModalId) => void;
}) {
  const def = getSubTypeDef(subType);
  const c = def.controls;
  const activeRatio = ASPECT_RATIOS.find((r) => r.id === params.aspectRatio) ?? ASPECT_RATIOS[0]!;
  const activePreset = STUDIO_PRESETS.find((p) => p.id === params.presetId);

  return (
    <div className="hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto sm:flex">
      {c.aspectRatio ? (
        <HoverRevealButton
          icon={<AspectRatioGlyph w={activeRatio.w} h={activeRatio.h} />}
          label={activeRatio.label}
          ariaLabel={`Aspect ratio: ${activeRatio.label}`}
          onClick={onOpenRatio}
        />
      ) : null}

      {c.mascotStyle ? (
        <HoverRevealMenu
          icon={<Sparkles className="size-3.5" />}
          label="Mascot style"
          value={params.mascotStyle}
          options={MASCOT_STYLES.map((m) => ({ value: m.id, label: m.label }))}
          onChange={(v) => onChangeParams({ mascotStyle: v as MascotStyleId })}
        />
      ) : null}

      {c.editOperation ? (
        <HoverRevealMenu
          icon={<WandSparkles className="size-3.5" />}
          label="Edit operation"
          value={params.editOperation}
          options={EDIT_IMAGE_OPERATIONS.map((o) => ({ value: o.id, label: o.label }))}
          onChange={(v) => onChangeParams({ editOperation: v as EditImageOperation })}
        />
      ) : null}

      {c.audioOperation ? (
        <HoverRevealMenu
          icon={<Mic className="size-3.5" />}
          label="Audio mode"
          value={params.audioOperation}
          options={AUDIO_OPERATIONS.map((o) => ({ value: o.id, label: o.label }))}
          onChange={(v) => onChangeParams({ audioOperation: v as AudioOperation })}
        />
      ) : null}

      {c.lyrics && params.audioOperation === "song" ? (
        <HoverRevealButton
          icon={<PenLine className="size-3.5" />}
          label={params.lyrics.instrumental ? "Instrumental" : params.lyrics.mode === "write" ? "Custom Lyrics" : "Auto Lyrics"}
          onClick={() => onOpenModal("lyrics")}
        />
      ) : null}

      {c.cameraMotion ? (
        <HoverRevealMenu
          icon={<Camera className="size-3.5" />}
          label="Camera motion"
          value={params.cameraMotion}
          options={CAMERA_MOTIONS.map((m) => ({ value: m.id, label: m.label }))}
          onChange={(v) => onChangeParams({ cameraMotion: v as CameraMotionId })}
        />
      ) : null}

      {c.duration ? (
        <HoverRevealMenu
          icon={<Clock className="size-3.5" />}
          label="Duration"
          value={params.duration}
          options={STUDIO_DURATIONS.map((d) => ({ value: d, label: d }))}
          onChange={(v) => onChangeParams({ duration: v as StudioDuration })}
        />
      ) : null}

      {c.resolution ? (
        <HoverRevealMenu
          icon={<Maximize2 className="size-3.5" />}
          label="Resolution"
          value={params.resolution}
          options={STUDIO_RESOLUTIONS.map((r) => ({ value: r, label: r }))}
          onChange={(v) => onChangeParams({ resolution: v as StudioResolution })}
        />
      ) : null}

      {c.polyCount ? (
        <>
          <HoverRevealMenu
            icon={<Square className="size-3.5" />}
            label="Polygon density"
            value={params.polyCount}
            options={[
              { value: "low", label: "Low Poly" },
              { value: "medium", label: "Medium Poly" },
              { value: "high", label: "High Poly" },
            ]}
            onChange={(v) => onChangeParams({ polyCount: v as PolyCountTier })}
          />
          <HoverRevealButton
            icon={<Sparkles className="size-3.5" />}
            label="PBR"
            active={params.pbrTextures}
            onClick={() => onChangeParams({ pbrTextures: !params.pbrTextures })}
          />
        </>
      ) : null}

      {c.presets ? (
        <HoverRevealButton
          icon={<SlidersHorizontal className="size-3.5" />}
          label={activePreset ? activePreset.label : "Presets"}
          active={Boolean(activePreset)}
          onClick={() => onOpenModal("presets")}
        />
      ) : null}

      {c.styles ? (
        <HoverRevealButton
          icon={<Palette className="size-3.5" />}
          label="Styles"
          active={Boolean(params.styles.trim())}
          onClick={() => onOpenModal("styles")}
        />
      ) : null}

      {c.references && def.referenceSlots.length > 0 ? (
        <HoverRevealButton
          icon={<ImagePlus className="size-3.5" />}
          label={referencesCount ? `Refs (${referencesCount})` : "Refs"}
          active={referencesCount > 0}
          onClick={() => onOpenModal("refs")}
        />
      ) : null}

      {c.drawCanvas ? (
        <HoverRevealButton
          icon={<PenLine className="size-3.5" />}
          label="Sketch"
          onClick={() => onOpenModal("draw")}
        />
      ) : null}
    </div>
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

export interface DesignComposerBarProps {
  subType: DesignSubTypeId;
  params: StudioParamsState;
  models: readonly StudioModelInfo[];
  references: readonly StudioReferenceItem[];
  draft?: string;
  placeholder?: string;
  generating: boolean;
  planning: boolean;
  chatBusy?: boolean;
  canGenerate: boolean;
  onChangeDraft?: (next: string) => void;
  onChangeParams: (patch: Partial<StudioParamsState>) => void;
  onChangeReferences: (next: StudioReferenceItem[]) => void;
  onAutoDirect: () => void;
  onGenerate: () => void;
  onAskAgentChat?: (text: string) => void;
  onOpenDesignSettings?: () => void;
}

export function DesignComposerBar({
  subType,
  params,
  models,
  references,
  draft = "",
  placeholder,
  generating,
  planning,
  chatBusy = false,
  canGenerate,
  onChangeDraft,
  onChangeParams,
  onChangeReferences,
  onAutoDirect,
  onGenerate,
  onAskAgentChat,
  onOpenDesignSettings,
}: DesignComposerBarProps) {
  const [ratioAnchor, setRatioAnchor] = useState<PopoverAnchor | null>(null);
  const [modal, setModal] = useState<StudioModalId | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const designConfig = useSyncExternalStore(subscribeDesignModelsConfig, loadDesignModelsConfig);
  const def = getSubTypeDef(subType);

  const modelOptions: StudioDropdownOption[] = useMemo(() => {
    const enabled = enabledModelsForSubType(models, designConfig, subType);
    return [
      { value: "auto", label: "Auto model" },
      ...enabled.map((m) => ({ value: m.id, label: m.label, hint: m.providerLabel })),
    ];
  }, [models, designConfig, subType]);

  const handleModelPick = (modelId: string) => {
    if (modelId === "auto") {
      onChangeParams({ model: "auto", provider: "auto" });
      return;
    }
    const found = enabledModelsForSubType(models, designConfig, subType).find((m) => m.id === modelId);
    onChangeParams({ model: modelId, provider: found?.provider ?? params.provider });
  };

  return (
    <div
      data-design-unified-composer
      className="mb-1.5 rounded-xl border border-content/10 bg-content/[0.04] px-3 py-2.5 transition-[border-color,background-color] duration-150 has-[textarea:focus]:border-content/22"
    >
      {def.controls.productUrl ? (
        <div className="mb-2 flex items-center gap-2 border-b border-content/8 pb-2">
          <Globe className="size-3.5 shrink-0 text-content/45" />
          <input
            type="url"
            value={params.productUrl}
            onChange={(e) => onChangeParams({ productUrl: e.target.value })}
            placeholder="Paste product https:// URL for automated ad hook & context…"
            aria-label="Product URL"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-content placeholder:text-content/35 focus:outline-none"
          />
        </div>
      ) : null}

      <InlineReferenceStrip
        subType={subType}
        references={references}
        onChangeReferences={onChangeReferences}
      />

      <textarea
        rows={3}
        value={draft}
        onChange={(e) => onChangeDraft?.(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (canGenerate && !generating) onGenerate();
          }
        }}
        placeholder={placeholder ?? def.placeholder}
        aria-label={def.placeholder.replace(/…$/, "")}
        className="max-h-48 min-h-[76px] w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-content placeholder:text-content/35 focus:outline-none"
      />

      <div className="mt-2 flex items-center gap-1 border-t border-content/8 pt-2">
        <WatchmanStudioSelect
          label="Design model"
          value={params.model}
          options={modelOptions}
          onChange={handleModelPick}
          footerLabel={onOpenDesignSettings ? "Manage Design models…" : undefined}
          onFooterAction={onOpenDesignSettings}
          compact
        />

        <DesktopHoverControlsRow
          subType={subType}
          params={params}
          referencesCount={references.length}
          onChangeParams={onChangeParams}
          onOpenRatio={(el) => setRatioAnchor(el)}
          onOpenModal={setModal}
        />

        <div className="flex items-center gap-1 sm:hidden">
          <button
            type="button"
            aria-label="Studio options"
            title="Studio options"
            onClick={() => setDrawerOpen(true)}
            className="grid size-7 place-items-center rounded-md border border-content/10 bg-content/5 text-content/80 hover:border-content/20 hover:bg-content/8 hover:text-content"
          >
            <SlidersHorizontal className="size-3.5" />
          </button>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <HoverRevealButton
            icon={planning ? <LoaderCircle className="size-3.5 animate-spin" /> : <WandSparkles className="size-3.5" />}
            label="Auto-Direct"
            disabled={planning || generating}
            onClick={() => onAutoDirect()}
          />

          {onAskAgentChat ? (
            <HoverRevealButton
              icon={chatBusy ? <LoaderCircle className="size-3.5 animate-spin" /> : <MessageSquarePlus className="size-3.5" />}
              label="Ask Agent"
              disabled={chatBusy || !draft.trim()}
              onClick={() => {
                const text = draft.trim();
                if (!text) return;
                onAskAgentChat(text);
                onChangeDraft?.("");
              }}
            />
          ) : null}

          <button
            type="button"
            disabled={!canGenerate || generating}
            onClick={onGenerate}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[12px] font-medium text-white shadow-xs transition-[opacity,transform] duration-150 ease-out hover:opacity-90 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 sm:px-3"
          >
            {generating ? <LoaderCircle className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
            <span>{generating ? "Generating…" : "Generate"}</span>
          </button>
        </div>
      </div>

      <DesignMobileDrawer
        open={drawerOpen}
        subType={subType}
        params={params}
        modelOptions={modelOptions}
        referencesCount={references.length}
        onClose={() => setDrawerOpen(false)}
        onChangeParams={onChangeParams}
        onOpenModal={setModal}
        onOpenDesignSettings={onOpenDesignSettings}
      />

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
