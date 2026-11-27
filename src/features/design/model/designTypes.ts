// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

export type DesignCategoryId = "image" | "video" | "other";

export type DesignSubTypeId =
  | "mascot"
  | "create-image"
  | "character"
  | "influencer"
  | "edit-image"
  | "cinematic"
  | "marketing"
  | "viral"
  | "3d"
  | "audio";

export type EditImageOperation = "upscale" | "inpaint" | "character-swap" | "restyle";

export type AudioOperation = "song" | "voiceover" | "voice-clone" | "translate" | "transcribe";

export type MascotStyleId = "3d-vinyl" | "pixel-art" | "flat-vector" | "liquid-glass" | "voxel";

export type CameraMotionId =
  | "static"
  | "push-in"
  | "pull-out"
  | "pan-left"
  | "pan-right"
  | "orbit"
  | "crane-up"
  | "handheld"
  | "fpv";

export type StudioDuration = "5s" | "8s" | "10s" | "15s";

export type StudioResolution = "720p" | "1080p" | "4K";

export type PolyCountTier = "low" | "medium" | "high";

export interface AspectRatioOption {
  id: string;
  label: string;
  w: number;
  h: number;
}

export interface StudioPreset {
  id: string;
  label: string;
  category: string;
  description: string;
  promptHint: string;
  swatch: string;
}

export interface ReferenceSlotDef {
  slot: string;
  label: string;
  hint: string;
}

export interface StudioReferenceItem {
  slot: string;
  label: string;
  dataUrl: string;
  name?: string;
  mimeType?: string;
}

export interface LyricsConfig {
  mode: "auto" | "write";
  text: string;
  instrumental: boolean;
}

export interface SubTypeControlFlags {
  aspectRatio?: boolean;
  presets?: boolean;
  styles?: boolean;
  cameraMotion?: boolean;
  duration?: boolean;
  resolution?: boolean;
  mascotStyle?: boolean;
  editOperation?: boolean;
  audioOperation?: boolean;
  productUrl?: boolean;
  lyrics?: boolean;
  drawCanvas?: boolean;
  references?: boolean;
  polyCount?: boolean;
}

export interface DesignSubTypeDef {
  id: DesignSubTypeId;
  category: DesignCategoryId;
  label: string;
  shortLabel: string;
  description: string;
  placeholder: string;
  defaultAspectRatio: string;
  assetKind: StudioAssetKind;
  controls: SubTypeControlFlags;
  referenceSlots: readonly ReferenceSlotDef[];
}

export interface DesignCategoryDef {
  id: DesignCategoryId;
  label: string;
  subTypes: readonly DesignSubTypeDef[];
}

export interface StudioParamsState {
  provider: string;
  model: string;
  negativePrompt: string;
  aspectRatio: string;
  presetId: string | null;
  styles: string;
  cameraMotion: CameraMotionId;
  duration: StudioDuration;
  resolution: StudioResolution;
  mascotStyle: MascotStyleId;
  editOperation: EditImageOperation;
  audioOperation: AudioOperation;
  productUrl: string;
  lyrics: LyricsConfig;
  polyCount: PolyCountTier;
  pbrTextures: boolean;
}

export type StudioAssetKind = "image" | "video" | "3d" | "audio" | "mascot";

export interface StudioAsset {
  id: string;
  kind: StudioAssetKind;
  url: string;
  path?: string;
  mimeType: string;
  width?: number;
  height?: number;
  durationSecs?: number;
  prompt: string;
  category: DesignCategoryId;
  subType: DesignSubTypeId;
  provider: string;
  model: string;
  createdAt: number;
  /** Optional chat thread id associated with this creation. */
  chatId?: string;
  /** Optional input/before image URL or dataUrl for Before/After comparison slider. */
  beforeUrl?: string;
  /** Optional lyrics or transcript text for audio creations. */
  transcript?: string;
}

export interface StudioGenerateRequest {
  category: DesignCategoryId;
  subType: DesignSubTypeId;
  provider: string;
  model: string;
  prompt: string;
  negativePrompt: string;
  params: Record<string, unknown>;
  references: StudioReferenceItem[];
  workspace: string;
  chatId: string | null;
}

export type StudioJobStatus = "queued" | "running" | "succeeded" | "failed";

export interface StudioJobResponse {
  jobId: string;
  status: StudioJobStatus;
  provider: string;
  model: string;
  outputs?: StudioAsset[];
  error?: string;
  progress?: number;
}

export interface StudioModelInfo {
  id: string;
  label: string;
  provider: string;
  providerLabel: string;
  categories: DesignCategoryId[];
  subTypes?: DesignSubTypeId[];
  available?: boolean;
}

export interface StudioErrorGuidance {
  title: string;
  message: string;
  needsProviderKey: boolean;
  retryable: boolean;
}
