// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { AlertCircle, Key, LoaderCircle, X } from "../../../shared/ui/icons";
import { getSubTypeDef } from "../model/designCatalog";
import type {
  DesignSubTypeId,
  StudioAsset,
  StudioErrorGuidance,
  StudioJobStatus,
} from "../model/designTypes";
import { DesignComingSoon } from "./DesignComingSoon";
import { DesignMediaCard } from "./DesignMediaCard";
import { WatchmanEmptyStage } from "../../../shared/ui/WatchmanEmptyStage";

export interface ActiveStudioRun {
  jobId?: string;
  prompt: string;
  status: StudioJobStatus;
  progress?: number;
}

function StudioGuidanceBanner({
  guidance,
  onDismiss,
  onOpenProvidersSettings,
}: {
  guidance: StudioErrorGuidance;
  onDismiss: () => void;
  onOpenProvidersSettings?: () => void;
}) {
  return (
    <div
      role="alert"
      data-studio-guidance
      className="relative flex flex-col gap-2.5 rounded-xl border border-content/15 bg-content/5 px-3.5 py-3 pr-10 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:pr-3.5"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <AlertCircle className="mt-0.5 size-4 shrink-0 text-accent" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="text-[12.5px] font-semibold leading-snug text-content">{guidance.title}</div>
          <div className="break-words text-[11.5px] leading-relaxed text-content/70">{guidance.message}</div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 pl-6.5 sm:pl-0">
        {guidance.needsProviderKey && onOpenProvidersSettings ? (
          <button
            type="button"
            onClick={onOpenProvidersSettings}
            className="flex h-7.5 items-center gap-1.5 rounded-md bg-selection px-2.5 text-[11.5px] font-medium text-content hover:bg-selection-hover"
          >
            <Key className="size-3.5 shrink-0" />
            <span>Settings › Providers</span>
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Dismiss studio notice"
          onClick={onDismiss}
          className="absolute top-2 right-2 grid size-7 place-items-center rounded-md text-content/55 hover:bg-content/8 hover:text-content sm:static"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

function StudioActiveRunBanner({
  activeRun,
  onCancelRun,
}: {
  activeRun: ActiveStudioRun;
  onCancelRun: () => void;
}) {
  const statusText = activeRun.status === "queued" ? "Queued in Studio…" : "Generating creation…";
  const pct = typeof activeRun.progress === "number" ? ` (${activeRun.progress}%)` : "";
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-accent/35 bg-content/4 px-3.5 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <LoaderCircle className="size-4 shrink-0 animate-spin text-accent" />
        <div className="min-w-0">
          <div className="text-[12.5px] font-medium text-content">
            {statusText}
            {pct}
          </div>
          <div className="truncate text-[11.5px] text-content/55">{activeRun.prompt}</div>
        </div>
      </div>
      <button
        type="button"
        onClick={onCancelRun}
        className="h-7 shrink-0 rounded-md border border-content/10 px-2.5 text-[11.5px] text-content/70 hover:bg-content/8 hover:text-content"
      >
        Cancel
      </button>
    </div>
  );
}

export function DesignStage({
  subType,
  assets,
  selectedAsset,
  activeRun,
  guidance,
  comingSoonRun = 0,
  modelId,
  provider,
  onSelectAsset,
  onDismissGuidance,
  onDismissComingSoon,
  onOpenProvidersSettings,
  onCancelRun,
  onUseAsFirstFrame,
  onEditImage,
  onAskAgent,
}: {
  subType: DesignSubTypeId;
  assets: readonly StudioAsset[];
  selectedAsset: StudioAsset | null;
  activeRun: ActiveStudioRun | null;
  guidance: StudioErrorGuidance | null;
  /** Non-zero counter when Generate was clicked while Design Studio is in Coming Soon preview. */
  comingSoonRun?: number;
  modelId?: string | null;
  provider?: string | null;
  onSelectAsset: (asset: StudioAsset) => void;
  onDismissGuidance: () => void;
  onDismissComingSoon?: () => void;
  onOpenProvidersSettings?: () => void;
  onCancelRun: () => void;
  onUseAsFirstFrame: (dataOrUrl: string, prompt: string) => void;
  onEditImage: (dataOrUrl: string, prompt: string) => void;
  onAskAgent: (asset: StudioAsset) => void;
}) {
  const def = getSubTypeDef(subType);
  const subAssets = assets.filter((a) => a.subType === subType);
  const featured = selectedAsset && selectedAsset.subType === subType ? selectedAsset : subAssets[0] ?? null;

  // Screen-reader title (the visible studio title + description tooltip live in DesignView's top bar).
  const srTitle = <h2 className="sr-only">{def.label} Studio</h2>;

  if (comingSoonRun > 0) {
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col overflow-hidden">
        {srTitle}
        <DesignComingSoon
          key={comingSoonRun}
          studioLabel={def.label}
          onDismiss={() => onDismissComingSoon?.()}
        />
      </div>
    );
  }

  if (!featured && !activeRun && !guidance) {
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col items-center justify-center overflow-hidden px-3 py-2 sm:px-4">
        {srTitle}
        <WatchmanEmptyStage model={modelId} provider={provider} />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-4xl space-y-2.5 px-3 py-2.5 sm:px-4 sm:py-3">
      {srTitle}
      {guidance ? (
        <StudioGuidanceBanner
          guidance={guidance}
          onDismiss={onDismissGuidance}
          onOpenProvidersSettings={onOpenProvidersSettings}
        />
      ) : null}

      {activeRun ? <StudioActiveRunBanner activeRun={activeRun} onCancelRun={onCancelRun} /> : null}

      {featured ? (
        <DesignMediaCard
          asset={featured}
          onUseAsFirstFrame={onUseAsFirstFrame}
          onEditImage={onEditImage}
          onAskAgent={onAskAgent}
        />
      ) : null}

      {subAssets.length > 1 ? (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {subAssets.slice(0, 12).map((item) => {
            const active = featured?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectAsset(item)}
                className={`h-8 max-w-44 shrink-0 truncate rounded-lg border px-2.5 text-[11.5px] transition-colors ${
                  active
                    ? "border-accent bg-selection font-medium text-content"
                    : "border-content/10 bg-content/3 text-content/65 hover:text-content"
                }`}
              >
                {item.prompt || def.shortLabel}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
