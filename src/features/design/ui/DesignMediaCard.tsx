// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { ArrowDownCircle, Maximize2, MessageSquarePlus, Pencil, Play, Sparkles } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import type { StudioAsset } from "../model/designTypes";
import { Model3DViewer } from "./Model3DViewer";

function crossOriginFor(url: string): "anonymous" | undefined {
  return url.startsWith("http://") || url.startsWith("https://") ? "anonymous" : undefined;
}

export function BeforeAfterSlider({ beforeUrl, afterUrl, alt }: { beforeUrl: string; afterUrl: string; alt: string }) {
  const [split, setSplit] = useState(50);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);

  const updateFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = boxRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100));
    setSplit(Math.round(pct));
  };

  return (
    <div
      ref={boxRef}
      onPointerDown={(e) => {
        dragging.current = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        updateFromPointer(e);
      }}
      onPointerMove={(e) => {
        if (dragging.current) updateFromPointer(e);
      }}
      onPointerUp={() => {
        dragging.current = false;
      }}
      tabIndex={0}
      role="slider"
      aria-label="Before and after comparison"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={split}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") setSplit((s) => Math.max(0, s - 5));
        if (e.key === "ArrowRight") setSplit((s) => Math.min(100, s + 5));
      }}
      className="relative max-h-80 select-none overflow-hidden rounded-xl border border-content/10 bg-content/4"
    >
      <img src={beforeUrl} crossOrigin={crossOriginFor(beforeUrl)} alt={`${alt} (before)`} className="max-h-80 w-full object-contain" />
      <img
        src={afterUrl}
        crossOrigin={crossOriginFor(afterUrl)}
        alt={`${alt} (after)`}
        style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
        className="absolute inset-0 max-h-80 w-full object-contain"
      />
      <div style={{ left: `${split}%` }} className="pointer-events-none absolute inset-y-0 w-0.5 bg-white/90 shadow" />
      <span className="pointer-events-none absolute left-2.5 top-2.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white">
        After
      </span>
      <span className="pointer-events-none absolute right-2.5 top-2.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white">
        Before
      </span>
    </div>
  );
}

function captureVideoLastFrame(videoEl: HTMLVideoElement | null): string | null {
  if (!videoEl || videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

function MediaCardViewport({
  asset,
  isImageLike,
  videoRef,
  onZoom,
}: {
  asset: StudioAsset;
  isImageLike: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  onZoom: () => void;
}) {
  if (isImageLike && asset.beforeUrl) {
    return <BeforeAfterSlider beforeUrl={asset.beforeUrl} afterUrl={asset.url} alt={asset.prompt || "Studio creation"} />;
  }
  if (isImageLike) {
    return (
      <div className="group relative overflow-hidden rounded-xl border border-content/10 bg-content/4">
        <img
          src={asset.url}
          crossOrigin={crossOriginFor(asset.url)}
          alt={asset.prompt || "Generated design"}
          className="max-h-80 w-full object-contain"
        />
        <button
          type="button"
          aria-label="Inspect full size"
          onClick={onZoom}
          className="absolute right-2.5 top-2.5 grid size-7 place-items-center rounded-md border border-content/15 bg-background-base/85 text-content/75 opacity-0 transition-opacity group-hover:opacity-100 hover:text-content"
        >
          <Maximize2 className="size-3.5" />
        </button>
      </div>
    );
  }
  if (asset.kind === "video") {
    return (
      <video
        ref={videoRef}
        src={asset.url}
        crossOrigin={crossOriginFor(asset.url)}
        controls
        playsInline
        className="max-h-80 w-full rounded-xl border border-content/10 bg-black/80 object-contain"
      />
    );
  }
  if (asset.kind === "3d") {
    return <Model3DViewer url={asset.url} label={asset.prompt} />;
  }
  if (asset.kind === "audio") {
    return (
      <div className="space-y-2 rounded-xl border border-content/10 bg-content/4 p-3">
        {asset.url ? <audio src={asset.url} crossOrigin={crossOriginFor(asset.url)} controls className="w-full" /> : null}
        {asset.transcript ? (
          <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-content/75">{asset.transcript}</p>
        ) : null}
      </div>
    );
  }
  return null;
}

function MediaCardActions({
  asset,
  isImageLike,
  videoRef,
  onUseAsFirstFrame,
  onEditImage,
  onAskAgent,
}: {
  asset: StudioAsset;
  isImageLike: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  onUseAsFirstFrame: (dataOrUrl: string, prompt: string) => void;
  onEditImage: (dataOrUrl: string, prompt: string) => void;
  onAskAgent: (asset: StudioAsset) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {isImageLike ? (
        <>
          <button
            type="button"
            onClick={() => onUseAsFirstFrame(asset.url, asset.prompt)}
            className="flex h-7 items-center gap-1 rounded-md border border-content/10 px-2 text-[11.5px] text-content/75 transition-colors hover:bg-content/8 hover:text-content"
          >
            <Play className="size-3" />
            <span>Animate</span>
          </button>
          <button
            type="button"
            onClick={() => onEditImage(asset.url, asset.prompt)}
            className="flex h-7 items-center gap-1 rounded-md border border-content/10 px-2 text-[11.5px] text-content/75 transition-colors hover:bg-content/8 hover:text-content"
          >
            <Pencil className="size-3" />
            <span>Edit</span>
          </button>
        </>
      ) : null}

      {asset.kind === "video" ? (
        <button
          type="button"
          onClick={() => {
            const frame = captureVideoLastFrame(videoRef.current) ?? asset.url;
            onUseAsFirstFrame(frame, asset.prompt);
          }}
          className="flex h-7 items-center gap-1 rounded-md border border-content/10 px-2 text-[11.5px] text-content/75 transition-colors hover:bg-content/8 hover:text-content"
        >
          <Sparkles className="size-3" />
          <span>Extend Shot</span>
        </button>
      ) : null}

      <button
        type="button"
        onClick={() => onAskAgent(asset)}
        className="flex h-7 items-center gap-1 rounded-md border border-content/10 px-2 text-[11.5px] text-content/75 transition-colors hover:bg-content/8 hover:text-content"
      >
        <MessageSquarePlus className="size-3" />
        <span>Ask Agent</span>
      </button>

      {asset.url ? (
        <a
          href={asset.url}
          download
          target="_blank"
          rel="noreferrer"
          className="flex h-7 items-center gap-1 rounded-md border border-content/10 px-2 text-[11.5px] text-content/75 transition-colors hover:bg-content/8 hover:text-content"
        >
          <ArrowDownCircle className="size-3.5" />
          <span>Save</span>
        </a>
      ) : null}
    </div>
  );
}

export function DesignMediaCard({
  asset,
  onUseAsFirstFrame,
  onEditImage,
  onAskAgent,
}: {
  asset: StudioAsset;
  onUseAsFirstFrame: (dataOrUrl: string, prompt: string) => void;
  onEditImage: (dataOrUrl: string, prompt: string) => void;
  onAskAgent: (asset: StudioAsset) => void;
}) {
  const [zoomOpen, setZoomOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const isImageLike = asset.kind === "image" || asset.kind === "mascot";

  return (
    <div className="space-y-2.5 rounded-xl border border-content/10 bg-content/3 p-3">
      <MediaCardViewport
        asset={asset}
        isImageLike={isImageLike}
        videoRef={videoRef}
        onZoom={() => setZoomOpen(true)}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12.5px] font-medium text-content">{asset.prompt || "Untitled creation"}</p>
          <div className="flex items-center gap-2 text-[11px] text-content/50">
            <span>{asset.provider}</span>
            <span>·</span>
            <span className="truncate">{asset.model}</span>
          </div>
        </div>

        <MediaCardActions
          asset={asset}
          isImageLike={isImageLike}
          videoRef={videoRef}
          onUseAsFirstFrame={onUseAsFirstFrame}
          onEditImage={onEditImage}
          onAskAgent={onAskAgent}
        />
      </div>

      {zoomOpen && isImageLike ? (
        <Modal title={asset.prompt || "Studio Image"} size="md" fitViewport onClose={() => setZoomOpen(false)}>
          <div className="p-3">
            <img
              src={asset.url}
              crossOrigin={crossOriginFor(asset.url)}
              alt={asset.prompt || "Studio Image"}
              className="max-h-[76vh] w-full rounded-lg object-contain"
            />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
