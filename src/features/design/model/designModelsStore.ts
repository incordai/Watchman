// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { getSubTypeDef } from "./designCatalog";
import type { DesignCategoryId, DesignSubTypeId, StudioModelInfo } from "./designTypes";

export interface DesignModelsConfig {
  /** Studio model IDs explicitly disabled in the Design picker. */
  disabledModelIds: string[];
  /** Default Studio model per modality (`"auto"` or a specific Studio model id). */
  defaultImageModel: string;
  defaultVideoModel: string;
  default3dModel: string;
  defaultAudioModel: string;
  /** Dedicated LLM model id (`"auto"` or Watchman model id) for Design chat & prompt planning. */
  assistantModel: string;
  /** User-added Studio provider models. */
  customModels: StudioModelInfo[];
}

export const BUILTIN_DESIGN_MODELS: readonly StudioModelInfo[] = [
  {
    id: "fal-ai/flux-pro/v1.1-ultra",
    label: "FLUX 1.1 Pro Ultra",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["image"],
  },
  {
    id: "fal-ai/recraft-v3",
    label: "Recraft V3 Brand & Mascot",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["image"],
  },
  {
    id: "fal-ai/ideogram/v3",
    label: "Ideogram V3 Typography",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["image"],
  },
  {
    id: "fal-ai/flux-general/inpainting",
    label: "FLUX Studio Edit & Inpaint",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["image"],
    subTypes: ["edit-image", "create-image"],
  },
  {
    id: "atlascloud/seedream-3.0",
    label: "Seedream 3.0 Studio",
    provider: "atlas",
    providerLabel: "Atlas Cloud",
    categories: ["image"],
  },
  {
    id: "runware:100@1",
    label: "Runware FLUX Fast",
    provider: "runware",
    providerLabel: "Runware",
    categories: ["image"],
  },
  {
    id: "fal-ai/kling-video/v2/master/text-to-video",
    label: "Kling 2.0 Master",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["video"],
  },
  {
    id: "fal-ai/veo2",
    label: "Veo 2 Cinematic",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["video"],
  },
  {
    id: "fal-ai/minimax/video-01-director",
    label: "Hailuo Camera Director",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["video"],
  },
  {
    id: "atlascloud/wan-2.1-pro",
    label: "Wan 2.1 Pro Video",
    provider: "atlas",
    providerLabel: "Atlas Cloud",
    categories: ["video"],
  },
  {
    id: "fal-ai/trellis",
    label: "Trellis Textured 3D GLB",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["other"],
    subTypes: ["3d"],
  },
  {
    id: "fal-ai/hunyuan3d/v2",
    label: "Hunyuan3D v2 PBR Mesh",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["other"],
    subTypes: ["3d"],
  },
  {
    id: "fal-ai/minimax-music",
    label: "MiniMax Studio Song",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["other"],
    subTypes: ["audio"],
  },
  {
    id: "fal-ai/f5-tts",
    label: "F5 Voiceover & Clone",
    provider: "fal",
    providerLabel: "fal.ai",
    categories: ["other"],
    subTypes: ["audio"],
  },
];

export const DEFAULT_DESIGN_MODELS_CONFIG: DesignModelsConfig = {
  disabledModelIds: [],
  defaultImageModel: "auto",
  defaultVideoModel: "auto",
  default3dModel: "auto",
  defaultAudioModel: "auto",
  assistantModel: "auto",
  customModels: [],
};

const STORAGE_KEY = "watchman.designModels.v1";
const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedConfig: DesignModelsConfig = DEFAULT_DESIGN_MODELS_CONFIG;

function normalizeConfig(raw: Partial<DesignModelsConfig> | null | undefined): DesignModelsConfig {
  if (!raw || typeof raw !== "object") return DEFAULT_DESIGN_MODELS_CONFIG;
  const str = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.trim() : fallback);
  const disabled = Array.isArray(raw.disabledModelIds)
    ? raw.disabledModelIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  const custom = Array.isArray(raw.customModels)
    ? raw.customModels.filter(
        (m): m is StudioModelInfo =>
          Boolean(m && typeof m === "object" && typeof m.id === "string" && typeof m.label === "string"),
      )
    : [];
  return {
    disabledModelIds: [...new Set(disabled)],
    defaultImageModel: str(raw.defaultImageModel, "auto"),
    defaultVideoModel: str(raw.defaultVideoModel, "auto"),
    default3dModel: str(raw.default3dModel, "auto"),
    defaultAudioModel: str(raw.defaultAudioModel, "auto"),
    assistantModel: str(raw.assistantModel, "auto"),
    customModels: custom,
  };
}

export function loadDesignModelsConfig(): DesignModelsConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedConfig;
    cachedRaw = raw;
    cachedConfig = raw ? normalizeConfig(JSON.parse(raw) as Partial<DesignModelsConfig>) : DEFAULT_DESIGN_MODELS_CONFIG;
    return cachedConfig;
  } catch {
    return DEFAULT_DESIGN_MODELS_CONFIG;
  }
}

export function saveDesignModelsConfig(patch: Partial<DesignModelsConfig>): DesignModelsConfig {
  const next = normalizeConfig({ ...loadDesignModelsConfig(), ...patch });
  const raw = JSON.stringify(next);
  cachedRaw = raw;
  cachedConfig = next;
  try {
    localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Ignore storage quota errors.
  }
  for (const fn of listeners) fn();
  return next;
}

export function subscribeDesignModelsConfig(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function mergeDesignCatalogModels(
  liveModels: readonly StudioModelInfo[],
  config: DesignModelsConfig,
): StudioModelInfo[] {
  const byId = new Map<string, StudioModelInfo>();
  for (const item of BUILTIN_DESIGN_MODELS) byId.set(item.id, item);
  for (const item of liveModels) byId.set(item.id, item);
  for (const item of config.customModels) byId.set(item.id, item);
  return [...byId.values()];
}

export function enabledModelsForSubType(
  liveModels: readonly StudioModelInfo[],
  config: DesignModelsConfig,
  subType: DesignSubTypeId,
): StudioModelInfo[] {
  const def = getSubTypeDef(subType);
  const disabled = new Set(config.disabledModelIds);
  return mergeDesignCatalogModels(liveModels, config).filter((m) => {
    if (disabled.has(m.id)) return false;
    return m.subTypes?.length ? m.subTypes.includes(subType) : m.categories.includes(def.category);
  });
}

export function defaultStudioModelForSubType(config: DesignModelsConfig, subType: DesignSubTypeId): string {
  if (subType === "3d") return config.default3dModel;
  if (subType === "audio") return config.defaultAudioModel;
  const cat: DesignCategoryId = getSubTypeDef(subType).category;
  return cat === "video" ? config.defaultVideoModel : config.defaultImageModel;
}

export function toggleDesignModelEnabled(modelId: string, enabled: boolean): DesignModelsConfig {
  const current = loadDesignModelsConfig();
  const nextDisabled = enabled
    ? current.disabledModelIds.filter((id) => id !== modelId)
    : [...new Set([...current.disabledModelIds, modelId])];
  return saveDesignModelsConfig({ disabledModelIds: nextDisabled });
}

export function addCustomDesignModel(input: {
  id: string;
  label: string;
  provider: string;
  modality: "image" | "video" | "3d" | "audio";
}): DesignModelsConfig {
  const id = input.id.trim();
  if (!id) return loadDesignModelsConfig();
  const providerLabel =
    input.provider === "atlas" ? "Atlas Cloud" : input.provider === "runware" ? "Runware" : "fal.ai";
  const entry: StudioModelInfo = {
    id,
    label: input.label.trim() || id,
    provider: input.provider,
    providerLabel,
    categories: [input.modality === "image" ? "image" : input.modality === "video" ? "video" : "other"],
    subTypes: input.modality === "3d" ? ["3d"] : input.modality === "audio" ? ["audio"] : undefined,
  };
  const current = loadDesignModelsConfig();
  const rest = current.customModels.filter((m) => m.id !== id);
  return saveDesignModelsConfig({
    customModels: [...rest, entry],
    disabledModelIds: current.disabledModelIds.filter((d) => d !== id),
  });
}

export function removeCustomDesignModel(modelId: string): DesignModelsConfig {
  const current = loadDesignModelsConfig();
  return saveDesignModelsConfig({
    customModels: current.customModels.filter((m) => m.id !== modelId),
  });
}
