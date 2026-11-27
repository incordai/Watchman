// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  AspectRatioOption,
  AudioOperation,
  CameraMotionId,
  DesignCategoryDef,
  DesignCategoryId,
  DesignSubTypeDef,
  DesignSubTypeId,
  EditImageOperation,
  MascotStyleId,
  ReferenceSlotDef,
  StudioAsset,
  StudioDuration,
  StudioModelInfo,
  StudioParamsState,
  StudioPreset,
  StudioReferenceItem,
  StudioResolution,
} from "./designTypes";

export const ASPECT_RATIOS: readonly AspectRatioOption[] = [
  { id: "auto", label: "Auto", w: 18, h: 14 },
  { id: "1:1", label: "1:1", w: 14, h: 14 },
  { id: "3:4", label: "3:4", w: 12, h: 16 },
  { id: "4:3", label: "4:3", w: 16, h: 12 },
  { id: "2:3", label: "2:3", w: 11, h: 16 },
  { id: "3:2", label: "3:2", w: 16, h: 11 },
  { id: "9:16", label: "9:16", w: 9, h: 16 },
  { id: "16:9", label: "16:9", w: 18, h: 10 },
  { id: "5:4", label: "5:4", w: 16, h: 13 },
  { id: "4:5", label: "4:5", w: 13, h: 16 },
  { id: "21:9", label: "21:9", w: 20, h: 9 },
];

export const CAMERA_MOTIONS: readonly { id: CameraMotionId; label: string }[] = [
  { id: "static", label: "Static" },
  { id: "push-in", label: "Push In" },
  { id: "pull-out", label: "Pull Out" },
  { id: "pan-left", label: "Pan Left" },
  { id: "pan-right", label: "Pan Right" },
  { id: "orbit", label: "Orbit" },
  { id: "crane-up", label: "Crane Up" },
  { id: "handheld", label: "Handheld" },
  { id: "fpv", label: "FPV" },
];

export const STUDIO_DURATIONS: readonly StudioDuration[] = ["5s", "8s", "10s", "15s"];

export const STUDIO_RESOLUTIONS: readonly StudioResolution[] = ["720p", "1080p", "4K"];

export const MASCOT_STYLES: readonly { id: MascotStyleId; label: string }[] = [
  { id: "3d-vinyl", label: "3D Vinyl" },
  { id: "pixel-art", label: "Pixel Art" },
  { id: "flat-vector", label: "Flat Vector" },
  { id: "liquid-glass", label: "Liquid Glass" },
  { id: "voxel", label: "Voxel" },
];

export const EDIT_IMAGE_OPERATIONS: readonly { id: EditImageOperation; label: string }[] = [
  { id: "upscale", label: "Upscale" },
  { id: "inpaint", label: "Inpaint" },
  { id: "character-swap", label: "Character Swap" },
  { id: "restyle", label: "Restyle" },
];

export const AUDIO_OPERATIONS: readonly { id: AudioOperation; label: string }[] = [
  { id: "song", label: "Song" },
  { id: "voiceover", label: "Voiceover" },
  { id: "voice-clone", label: "Voice Clone" },
  { id: "translate", label: "Translate" },
  { id: "transcribe", label: "Transcribe" },
];

export const STUDIO_PROVIDERS: readonly { id: string; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "fal", label: "fal.ai" },
  { id: "atlas", label: "Atlas Cloud" },
  { id: "runware", label: "Runware" },
];

export const STUDIO_PRESET_CATEGORIES: readonly string[] = [
  "All presets",
  "Cinematic",
  "Editorial",
  "Product Studio",
  "Social & Viral",
  "Stylized 3D",
  "Graphic Art",
];

export const STUDIO_PRESETS: readonly StudioPreset[] = [
  {
    id: "studio-keylight",
    label: "Studio Keylight",
    category: "Product Studio",
    description: "Crisp rim lighting against a matte seamless backdrop",
    promptHint: "studio three-point lighting, clean seamless backdrop, crisp rim light, high micro-contrast",
    swatch: "linear-gradient(135deg, #2b303c 0%, #5b677d 50%, #1b1e26 100%)",
  },
  {
    id: "anamorphic-noir",
    label: "Anamorphic Dusk",
    category: "Cinematic",
    description: "35mm anamorphic lens flare, tungsten practicals, shallow depth",
    promptHint: "35mm anamorphic lens, warm tungsten practicals, cyan twilight shadows, shallow depth of field",
    swatch: "linear-gradient(135deg, #0f2027 0%, #203a43 50%, #d97757 100%)",
  },
  {
    id: "editorial-natural",
    label: "Editorial Daylight",
    category: "Editorial",
    description: "Soft window light, natural skin texture, medium-format film grain",
    promptHint: "medium format editorial portrait, soft diffused window daylight, natural texture, subtle film grain",
    swatch: "linear-gradient(135deg, #c9b79c 0%, #8f7a60 55%, #3d352e 100%)",
  },
  {
    id: "vinyl-collectible",
    label: "Designer Toy",
    category: "Stylized 3D",
    description: "Tactile matte vinyl material, soft global illumination, turntable look",
    promptHint: "tactile matte designer vinyl figure, subsurface scattering, soft studio global illumination",
    swatch: "linear-gradient(135deg, #3a2d4c 0%, #8364a8 55%, #d6a4a4 100%)",
  },
  {
    id: "kinetic-social",
    label: "Kinetic Hook",
    category: "Social & Viral",
    description: "Punchy color separation, dynamic foreground framing, crisp motion",
    promptHint: "high-impact foreground framing, bold color contrast, crisp silhouette, kinetic energy",
    swatch: "linear-gradient(135deg, #1f1c2c 0%, #928dab 55%, #e8c547 100%)",
  },
  {
    id: "risograph-ink",
    label: "Risograph Print",
    category: "Graphic Art",
    description: "Layered spot-color halftone ink on textured paper stock",
    promptHint: "risograph print illustration, spot color ink registration, tactile paper grain, graphic composition",
    swatch: "linear-gradient(135deg, #264653 0%, #2a9d8f 55%, #e76f51 100%)",
  },
  {
    id: "liquid-iridescent",
    label: "Refractive Glass",
    category: "Product Studio",
    description: "Caustic glass reflections, Dispersion highlights, dark obsidian surface",
    promptHint: "refractive optical glass, subtle spectral caustics, dark architectural stone surface",
    swatch: "linear-gradient(135deg, #141e30 0%, #243b55 55%, #8ec5fc 100%)",
  },
  {
    id: "golden-hour-film",
    label: "Golden Hour 16mm",
    category: "Cinematic",
    description: "Backlit atmospheric haze, warm halation, organic handheld framing",
    promptHint: "golden hour backlight, 16mm Kodak film halation, warm atmospheric dust, organic composition",
    swatch: "linear-gradient(135deg, #3c1e16 0%, #9e472a 55%, #f4a261 100%)",
  },
];

export const VISUAL_STYLE_SUGGESTIONS: readonly string[] = [
  "Volumetric Lighting",
  "35mm Film Grain",
  "Subsurface Scattering",
  "Isometric Diorama",
  "Brutalist Minimal",
  "Soft Studio Rim Light",
  "Editorial Macro",
  "Matte Clay Shader",
  "Cel-Shaded Ink",
  "Architectural Daylight",
  " Chiaroscuro Contrast",
  "Tactile Felt & Wood",
];

export const AUDIO_STYLE_SUGGESTIONS: readonly string[] = [
  "Synthwave",
  "Lo-fi Beats",
  "Acoustic Indie",
  "Cinematic Strings",
  "Warm Baritone",
  "Crisp Narrator",
  "Ambient Modular",
  "Funk Groove",
  "Neo-Soul",
  "Bossa Nova",
  "Breakbeat",
  "Chamber Piano",
];

const GENERAL_IMAGE_REFS: readonly ReferenceSlotDef[] = [
  { slot: "character_ref", label: "Character / Style Lock", hint: "Keep identity or visual palette consistent" },
  { slot: "sketch_ref", label: "Composition Sketch", hint: "Guide pose or layout from an image or drawing" },
];

const VIDEO_REFS: readonly ReferenceSlotDef[] = [
  { slot: "first_frame", label: "First Frame", hint: "Opening keyframe image" },
  { slot: "last_frame", label: "Last Frame", hint: "Ending target keyframe image" },
  { slot: "character_ref", label: "Character Lock", hint: "Keep subject identity across the shot" },
];

const EDIT_IMAGE_REFS: readonly ReferenceSlotDef[] = [
  { slot: "source_image", label: "Source Image", hint: "Base image to upscale, edit, or restyle" },
  { slot: "mask_image", label: "Inpaint Mask", hint: "White marks the region to regenerate" },
  { slot: "character_ref", label: "Reference / Swap Target", hint: "Character or style reference" },
];

export const DESIGN_CATEGORIES: readonly DesignCategoryDef[] = [
  {
    id: "image",
    label: "Image",
    subTypes: [
      {
        id: "mascot",
        category: "image",
        label: "Mascot",
        shortLabel: "Mascot",
        description: "Brand mascots, icons, and expressive character figures.",
        placeholder: "Describe your mascot character, expression, pose, and props…",
        defaultAspectRatio: "1:1",
        assetKind: "mascot",
        controls: { aspectRatio: true, mascotStyle: true, presets: true, styles: true, drawCanvas: true, references: true },
        referenceSlots: GENERAL_IMAGE_REFS,
      },
      {
        id: "create-image",
        category: "image",
        label: "Create Image",
        shortLabel: "Image",
        description: "Photorealistic, editorial, illustrative, and product imagery.",
        placeholder: "Describe the scene, subject, lighting, and framing…",
        defaultAspectRatio: "3:4",
        assetKind: "image",
        controls: { aspectRatio: true, presets: true, styles: true, resolution: true, drawCanvas: true, references: true },
        referenceSlots: GENERAL_IMAGE_REFS,
      },
      {
        id: "character",
        category: "image",
        label: "Character",
        shortLabel: "Character",
        description: "Consistent character sheets, turnarounds, and portraits.",
        placeholder: "Describe character traits, wardrobe, expression, and angle…",
        defaultAspectRatio: "3:4",
        assetKind: "image",
        controls: { aspectRatio: true, presets: true, styles: true, drawCanvas: true, references: true },
        referenceSlots: GENERAL_IMAGE_REFS,
      },
      {
        id: "influencer",
        category: "image",
        label: "Influencer",
        shortLabel: "Influencer",
        description: "Virtual persona photography with consistent face and lifestyle sets.",
        placeholder: "Describe persona setting, outfit, camera angle, and mood…",
        defaultAspectRatio: "4:5",
        assetKind: "image",
        controls: { aspectRatio: true, presets: true, styles: true, resolution: true, references: true },
        referenceSlots: GENERAL_IMAGE_REFS,
      },
      {
        id: "edit-image",
        category: "image",
        label: "Edit Image",
        shortLabel: "Edit",
        description: "Upscale, inpaint masked regions, swap characters, or restyle an image.",
        placeholder: "Describe the edit, replacement detail, or target style…",
        defaultAspectRatio: "auto",
        assetKind: "image",
        controls: { editOperation: true, aspectRatio: true, styles: true, resolution: true, drawCanvas: true, references: true },
        referenceSlots: EDIT_IMAGE_REFS,
      },
    ],
  },
  {
    id: "video",
    label: "Video",
    subTypes: [
      {
        id: "cinematic",
        category: "video",
        label: "Cinematic",
        shortLabel: "Cinematic",
        description: "Film-grade shots with directed camera motion and keyframe control.",
        placeholder: "Describe the shot action, camera movement, lighting, and atmosphere…",
        defaultAspectRatio: "16:9",
        assetKind: "video",
        controls: { aspectRatio: true, cameraMotion: true, duration: true, resolution: true, presets: true, styles: true, drawCanvas: true, references: true },
        referenceSlots: VIDEO_REFS,
      },
      {
        id: "marketing",
        category: "video",
        label: "Marketing Ad",
        shortLabel: "Marketing",
        description: "Product showcase spots with URL context, hero motion, and clean framing.",
        placeholder: "Describe the product hook, hero shot, and callout angle…",
        defaultAspectRatio: "9:16",
        assetKind: "video",
        controls: { productUrl: true, aspectRatio: true, cameraMotion: true, duration: true, resolution: true, presets: true, references: true },
        referenceSlots: VIDEO_REFS,
      },
      {
        id: "viral",
        category: "video",
        label: "Viral Short",
        shortLabel: "Viral Short",
        description: "Fast-paced vertical shorts engineered for immediate visual retention.",
        placeholder: "Describe the opening hook, subject motion, and visual twist…",
        defaultAspectRatio: "9:16",
        assetKind: "video",
        controls: { aspectRatio: true, cameraMotion: true, duration: true, resolution: true, presets: true, styles: true, references: true },
        referenceSlots: VIDEO_REFS,
      },
    ],
  },
  {
    id: "other",
    label: "Other",
    subTypes: [
      {
        id: "3d",
        category: "other",
        label: "3D Model",
        shortLabel: "3D Model",
        description: "Interactive textured .glb meshes ready for web, games, and scenes.",
        placeholder: "Describe the 3D object, silhouette, surface materials, and topology…",
        defaultAspectRatio: "1:1",
        assetKind: "3d",
        controls: { polyCount: true, styles: true, drawCanvas: true, references: true },
        referenceSlots: GENERAL_IMAGE_REFS,
      },
      {
        id: "audio",
        category: "other",
        label: "Audio",
        shortLabel: "Audio",
        description: "Original songs, natural voiceovers, voice cloning, translation, and transcription.",
        placeholder: "Describe the track mood, instrumentation, or voiceover script…",
        defaultAspectRatio: "1:1",
        assetKind: "audio",
        controls: { audioOperation: true, duration: true, styles: true, lyrics: true },
        referenceSlots: [],
      },
    ],
  },
];

export const ALL_DESIGN_SUBTYPES: readonly DesignSubTypeDef[] = DESIGN_CATEGORIES.flatMap((c) => c.subTypes);

export function getSubTypeDef(id: DesignSubTypeId): DesignSubTypeDef {
  return ALL_DESIGN_SUBTYPES.find((item) => item.id === id) ?? ALL_DESIGN_SUBTYPES[0]!;
}

export function getCategoryDef(id: DesignCategoryId): DesignCategoryDef {
  return DESIGN_CATEGORIES.find((item) => item.id === id) ?? DESIGN_CATEGORIES[0]!;
}

export function defaultStudioParams(subType: DesignSubTypeId = "create-image"): StudioParamsState {
  const def = getSubTypeDef(subType);
  return {
    provider: "auto",
    model: "auto",
    negativePrompt: "",
    aspectRatio: def.defaultAspectRatio,
    presetId: null,
    styles: "",
    cameraMotion: "static",
    duration: "5s",
    resolution: "1080p",
    mascotStyle: "3d-vinyl",
    editOperation: "upscale",
    audioOperation: "song",
    productUrl: "",
    lyrics: { mode: "auto", text: "", instrumental: false },
    polyCount: "medium",
    pbrTextures: true,
  };
}

export function pickStyleSuggestions(subType: DesignSubTypeId, count = 6, seedOffset = 0): string[] {
  const pool = subType === "audio" ? AUDIO_STYLE_SUGGESTIONS : VISUAL_STYLE_SUGGESTIONS;
  const trimmed = pool.map((s) => s.trim());
  const start = ((seedOffset % trimmed.length) + trimmed.length) % trimmed.length;
  const picked: string[] = [];
  for (let i = 0; i < Math.min(count, trimmed.length); i += 1) {
    picked.push(trimmed[(start + i) % trimmed.length]!);
  }
  return picked;
}

export function filterModelsForSubType(
  models: readonly StudioModelInfo[],
  subType: DesignSubTypeId,
  provider: string,
): StudioModelInfo[] {
  const def = getSubTypeDef(subType);
  return models.filter((m) => {
    const providerOk = provider === "auto" || m.provider === provider;
    const subOk = m.subTypes?.length ? m.subTypes.includes(subType) : m.categories.includes(def.category);
    return providerOk && subOk;
  });
}

export function buildStudioParamsPayload(
  subType: DesignSubTypeId,
  state: StudioParamsState,
): Record<string, unknown> {
  const def = getSubTypeDef(subType);
  const c = def.controls;
  const payload: Record<string, unknown> = {};
  if (c.aspectRatio) payload.aspectRatio = state.aspectRatio;
  if (c.presets && state.presetId) payload.preset = state.presetId;
  if (c.styles && state.styles.trim()) payload.styles = state.styles.trim();
  if (c.cameraMotion) payload.cameraMotion = state.cameraMotion;
  if (c.duration) payload.duration = state.duration;
  if (c.resolution) payload.resolution = state.resolution;
  if (c.mascotStyle) payload.mascotStyle = state.mascotStyle;
  if (c.editOperation) payload.editOperation = state.editOperation;
  if (c.audioOperation) payload.audioOperation = state.audioOperation;
  if (c.productUrl && state.productUrl.trim()) payload.productUrl = state.productUrl.trim();
  if (c.lyrics && state.audioOperation === "song") payload.lyrics = state.lyrics;
  if (c.polyCount) {
    payload.polyCount = state.polyCount;
    payload.pbrTextures = state.pbrTextures;
  }
  return payload;
}

export function formatStudioAgentContext({
  subType,
  params,
  references,
  assets,
}: {
  subType: DesignSubTypeId;
  params: StudioParamsState;
  references: readonly StudioReferenceItem[];
  assets: readonly StudioAsset[];
}): string {
  const def = getSubTypeDef(subType);
  const payload = buildStudioParamsPayload(subType, params);
  const paramPairs = Object.entries(payload)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  const lines = [
    `Active Design Studio mode: ${def.category.toUpperCase()} › ${def.label} (subType: ${def.id})`,
    `Provider/Model: ${params.provider} / ${params.model}`,
  ];
  if (paramPairs.length) lines.push(`Selected parameters: ${paramPairs.join(", ")}`);
  if (references.length) {
    lines.push(`Attached reference slots: ${references.map((r) => `${r.label} (${r.slot})`).join(", ")}`);
  }
  if (assets.length) {
    const recent = assets.slice(0, 5).map(
      (a) => `- [${a.kind}] "${a.prompt}" (${a.provider}/${a.model})${a.path ? ` path=${a.path}` : ` url=${a.url}`}`,
    );
    lines.push(`Creations in this session:\n${recent.join("\n")}`);
  }
  return lines.join("\n");
}
