// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API, ENGINE_ORIGIN } from "../../../config/engineApi";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import { getSubTypeDef } from "./designCatalog";
import type {
  DesignCategoryId,
  DesignSubTypeId,
  StudioAsset,
  StudioAssetKind,
  StudioErrorGuidance,
  StudioGenerateRequest,
  StudioJobResponse,
  StudioJobStatus,
  StudioModelInfo,
  StudioReferenceItem,
} from "./designTypes";

export const STUDIO_HISTORY_STORAGE_KEY = "watchman:design:history:v1";
export const STUDIO_THREADS_STORAGE_KEY = "watchman:design:threads:v1";

const MAX_LOCAL_HISTORY = 200;

export class StudioUserError extends Error {
  constructor(readonly guidance: StudioErrorGuidance) {
    super(guidance.message);
    this.name = "StudioUserError";
  }
}

/** Resolve relative `/v1/memory/studio/files/...` paths to the local engine origin. */
export function resolveStudioUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("/")) return `${ENGINE_ORIGIN}${trimmed}`;
  return trimmed;
}

function isMissingKeyError(lower: string): boolean {
  return (
    lower.includes("api key") ||
    lower.includes("no key") ||
    lower.includes("no media api key") ||
    lower.includes("missing key") ||
    lower.includes("answered 412") ||
    lower.includes("answered 401") ||
    lower.includes("answered 403") ||
    lower.includes("unauthorized") ||
    lower.includes("not configured")
  );
}

/** Converts any HTTP, missing-key, 404, or network failure into clear, actionable guidance. */
export function describeStudioError(reason: unknown): StudioErrorGuidance {
  if (reason instanceof StudioUserError) return reason.guidance;
  const raw = reason instanceof Error ? reason.message : String(reason ?? "");
  const lower = raw.toLowerCase();

  if (isMissingKeyError(lower)) {
    return {
      title: "Studio provider key needed",
      message:
        "Add a fal.ai (FAL_KEY), Atlas Cloud (ATLASCLOUD_API_KEY), or Runware (RUNWARE_API_KEY) key under Settings › Providers to run Studio generations.",
      needsProviderKey: true,
      retryable: true,
    };
  }
  if (lower.includes("answered 404") || lower.includes("not found")) {
    return {
      title: "Studio endpoint isn't ready yet",
      message:
        "The local Incord engine did not expose the Studio route (404). Restart or update the engine, or check Settings › Providers.",
      needsProviderKey: true,
      retryable: true,
    };
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("didn't answer") ||
    lower.includes("unreachable")
  ) {
    return {
      title: "Couldn't reach the local Incord engine",
      message: "Check that the Incord memory engine is running on this computer, then try again.",
      needsProviderKey: false,
      retryable: true,
    };
  }
  return {
    title: "Studio request couldn't complete",
    message:
      raw.trim() ||
      "The studio service returned an unexpected response. Check your provider keys under Settings › Providers and try again.",
    needsProviderKey: false,
    retryable: true,
  };
}

function parseAssetKind(value: unknown, fallback: StudioAssetKind = "image"): StudioAssetKind {
  if (value === "image" || value === "video" || value === "3d" || value === "audio" || value === "mascot") {
    return value;
  }
  return fallback;
}

interface JobDefaults {
  idPrefix?: string;
  prompt?: string;
  category?: DesignCategoryId;
  subType?: DesignSubTypeId;
  provider?: string;
  model?: string;
  createdAt?: number;
  chatId?: string;
  beforeUrl?: string;
}

const nonEmptyStr = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;

const numField = (value: unknown): number | undefined =>
  typeof value === "number" ? value : undefined;

const boolField = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;

function resolveAssetMetadata(r: Record<string, unknown>, defaults: JobDefaults) {
  const subType = (nonEmptyStr(r.subType) ?? defaults.subType ?? "create-image") as DesignSubTypeId;
  const def = getSubTypeDef(subType);
  return {
    def,
    prompt: nonEmptyStr(r.prompt) ?? defaults.prompt ?? "",
    category: (nonEmptyStr(r.category) ?? defaults.category ?? def.category) as DesignCategoryId,
    provider: nonEmptyStr(r.provider) ?? defaults.provider ?? "auto",
    model: nonEmptyStr(r.model) ?? defaults.model ?? "auto",
    createdAt: numField(r.createdAt) ?? defaults.createdAt ?? Date.now(),
    chatId: nonEmptyStr(r.chatId) ?? defaults.chatId,
    beforeUrl: nonEmptyStr(r.beforeUrl) ?? defaults.beforeUrl,
  };
}

function parseAsset(raw: unknown, defaults: JobDefaults = {}): StudioAsset | null {
  const r = record(raw);
  const textTranscript = nonEmptyStr(r.text);
  const path = nonEmptyStr(r.path);
  const url = resolveStudioUrl(nonEmptyStr(r.url) ?? path ?? "");
  if (!url && !textTranscript) return null;
  const meta = resolveAssetMetadata(r, defaults);
  const fallbackId = `${defaults.idPrefix ?? "asset"}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id: nonEmptyStr(r.id) ?? fallbackId,
    kind: parseAssetKind(r.kind, meta.def.assetKind),
    url,
    path,
    mimeType: nonEmptyStr(r.mimeType) ?? "application/octet-stream",
    width: numField(r.width),
    height: numField(r.height),
    durationSecs: numField(r.durationSecs),
    prompt: meta.prompt,
    category: meta.category,
    subType: meta.def.id,
    provider: meta.provider,
    model: meta.model,
    createdAt: meta.createdAt,
    chatId: meta.chatId,
    beforeUrl: meta.beforeUrl,
    transcript: nonEmptyStr(r.transcript) ?? textTranscript,
  };
}

function normalizeJobStatus(statusRaw: unknown): StudioJobStatus {
  if (statusRaw === "queued") return "queued";
  if (statusRaw === "running" || statusRaw === "processing") return "running";
  if (statusRaw === "failed") return "failed";
  return "succeeded";
}

function parseJobResponse(
  body: unknown,
  fallbackSubType: DesignSubTypeId = "create-image",
  beforeUrl?: string,
): StudioJobResponse {
  const r = record(body);
  const jobId = typeof r.jobId === "string" && r.jobId ? r.jobId : `job-${Date.now().toString(36)}`;
  const status = normalizeJobStatus(r.status);
  const subType = (typeof r.subType === "string" ? r.subType : fallbackSubType) as DesignSubTypeId;
  const def = getSubTypeDef(subType);
  const defaults: JobDefaults = {
    idPrefix: jobId,
    prompt: typeof r.prompt === "string" ? r.prompt : "",
    category: (typeof r.category === "string" ? r.category : def.category) as DesignCategoryId,
    subType: def.id,
    provider: typeof r.provider === "string" ? r.provider : "auto",
    model: typeof r.model === "string" ? r.model : "auto",
    createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now(),
    chatId: typeof r.chatId === "string" ? r.chatId : undefined,
    beforeUrl,
  };
  const outputs = list(r.outputs)
    .map((item, idx) => {
      const parsed = parseAsset(item, { ...defaults, idPrefix: `${jobId}-${idx}` });
      return parsed ? { ...parsed, id: `${jobId}-${idx}` } : null;
    })
    .filter((item): item is StudioAsset => item !== null);
  return {
    jobId,
    status,
    provider: defaults.provider ?? "auto",
    model: defaults.model ?? "auto",
    outputs: outputs.length ? outputs : undefined,
    error: typeof r.error === "string" && r.error ? r.error : undefined,
    progress: typeof r.progress === "number" ? r.progress : undefined,
  };
}

function mapCapabilityToSubTypes(cap: string): { categories: DesignCategoryId[]; subTypes?: DesignSubTypeId[] } {
  switch (cap) {
    case "mascot":
      return { categories: ["image"], subTypes: ["mascot", "create-image", "character"] };
    case "edit-image":
      return { categories: ["image"], subTypes: ["edit-image"] };
    case "image":
      return { categories: ["image"], subTypes: ["create-image", "character", "influencer", "mascot"] };
    case "video":
      return { categories: ["video"], subTypes: ["cinematic", "marketing", "viral"] };
    case "3d":
      return { categories: ["other"], subTypes: ["3d"] };
    case "audio":
      return { categories: ["other"], subTypes: ["audio"] };
    default:
      return { categories: ["image", "video", "other"] };
  }
}

function parseStudioModelItem(item: unknown): StudioModelInfo | null {
  const m = record(item);
  const id = nonEmptyStr(m.id);
  if (!id) return null;
  const providerRaw = nonEmptyStr(m.provider) ?? "fal";
  const provider = providerRaw === "atlascloud" ? "atlas" : providerRaw;
  const mapped = mapCapabilityToSubTypes(nonEmptyStr(m.capability) ?? "");
  const explicitCats = list(m.categories).filter(
    (c): c is DesignCategoryId => c === "image" || c === "video" || c === "other",
  );
  const explicitSubs = list(m.subTypes).filter((s): s is DesignSubTypeId => typeof s === "string");
  return {
    id,
    label: nonEmptyStr(m.label) ?? id,
    provider,
    providerLabel: nonEmptyStr(m.providerLabel) ?? providerRaw,
    categories: explicitCats.length ? explicitCats : mapped.categories,
    subTypes: explicitSubs.length ? explicitSubs : mapped.subTypes,
    available: boolField(m.hasKey) ?? boolField(m.available) ?? true,
  };
}

export async function fetchStudioModels(
  signal?: AbortSignal,
): Promise<{ models: StudioModelInfo[]; guidance?: StudioErrorGuidance }> {
  try {
    const body = record(await engineJson(ENGINE_API.studio.models, { signal }));
    const providers = list(body.providers).map((p) => record(p));
    const anyKey = providers.length === 0 || providers.some((p) => p.hasKey === true);
    const parsed = list(body.models)
      .map(parseStudioModelItem)
      .filter((m): m is StudioModelInfo => m !== null);
    const guidance = !anyKey
      ? describeStudioError(new Error("No media API key saved"))
      : undefined;
    return { models: parsed, guidance };
  } catch (error) {
    if (signal?.aborted) return { models: [] };
    return { models: [], guidance: describeStudioError(error) };
  }
}

function mapReferenceKind(slot: string): string {
  switch (slot) {
    case "character_ref":
      return "character";
    case "sketch_ref":
      return "sketch";
    case "mask_image":
      return "mask";
    case "source_image":
      return "image";
    default:
      return slot || "image";
  }
}

function serializeWireParams(params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...params };
  if (typeof params.styles === "string" && !out.style) out.style = params.styles;
  if (typeof params.cameraMotion === "string" && !out.camera) out.camera = params.cameraMotion;
  if (typeof params.duration === "string") {
    const secs = Number.parseInt(params.duration, 10);
    if (Number.isFinite(secs) && secs > 0) out.duration = secs;
  }
  if (typeof params.pbrTextures === "boolean") out.enablePbr = params.pbrTextures;
  if (typeof params.editOperation === "string") out.editMode = params.editOperation;
  if (typeof params.audioOperation === "string") out.audioMode = params.audioOperation;
  return out;
}

function mapWireReferences(refs: readonly StudioReferenceItem[]): Array<{ kind: string; url: string; label?: string }> {
  return refs
    .filter((r) => r.dataUrl.trim().length > 0)
    .map((r) => ({
      kind: mapReferenceKind(r.slot),
      url: r.dataUrl.trim(),
      label: r.label,
    }));
}

export async function submitStudioGenerate(
  request: StudioGenerateRequest,
  signal?: AbortSignal,
): Promise<StudioJobResponse> {
  const beforeUrl = request.references.find((r) => r.slot === "source_image" || r.slot === "first_frame")?.dataUrl;
  const wireBody = {
    category: request.category,
    subType: request.subType,
    provider: request.provider === "atlas" ? "atlascloud" : request.provider,
    model: request.model,
    prompt: request.prompt,
    negativePrompt: request.negativePrompt || undefined,
    params: serializeWireParams(request.params),
    references: mapWireReferences(request.references),
    workspace: request.workspace || undefined,
    chatId: request.chatId ?? undefined,
  };
  try {
    const raw = await engineJson(ENGINE_API.studio.generate, {
      json: wireBody,
      signal,
      timeoutMs: 60_000,
    });
    const parsed = parseJobResponse(raw, request.subType, beforeUrl);
    if (parsed.status === "failed") {
      throw new StudioUserError(describeStudioError(new Error(parsed.error ?? "Generation failed")));
    }
    if (parsed.status === "succeeded" && (!parsed.outputs || parsed.outputs.length === 0)) {
      throw new StudioUserError({
        title: "No studio output returned",
        message:
          "The provider completed without returning media. Check your API key quota under Settings › Providers or try another model.",
        needsProviderKey: true,
        retryable: true,
      });
    }
    return parsed;
  } catch (error) {
    throw new StudioUserError(describeStudioError(error));
  }
}

export async function fetchStudioJob(
  jobId: string,
  subType: DesignSubTypeId = "create-image",
  signal?: AbortSignal,
  beforeUrl?: string,
): Promise<StudioJobResponse> {
  try {
    const raw = await engineJson(ENGINE_API.studio.job(jobId), { signal });
    return parseJobResponse(raw, subType, beforeUrl);
  } catch (error) {
    throw new StudioUserError(describeStudioError(error));
  }
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function pollStudioJob(
  jobId: string,
  options: {
    subType?: DesignSubTypeId;
    beforeUrl?: string;
    intervalMs?: number;
    maxAttempts?: number;
    signal?: AbortSignal;
    onUpdate?: (job: StudioJobResponse) => void;
  } = {},
): Promise<StudioJobResponse> {
  const { subType = "create-image", beforeUrl, intervalMs = 1500, maxAttempts = 120, signal, onUpdate } = options;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const job = await fetchStudioJob(jobId, subType, signal, beforeUrl);
    onUpdate?.(job);
    if (job.status === "succeeded") return job;
    if (job.status === "failed") {
      throw new StudioUserError(describeStudioError(new Error(job.error ?? "Studio job failed")));
    }
    await waitWithSignal(intervalMs, signal);
  }
  throw new StudioUserError({
    title: "Generation timed out",
    message: "The studio job is still running after waiting. Check provider status or try again.",
    needsProviderKey: false,
    retryable: true,
  });
}

export async function planStudioPrompt(
  input: {
    category: DesignCategoryId;
    subType: DesignSubTypeId;
    prompt: string;
    params?: Record<string, unknown>;
  },
  signal?: AbortSignal,
): Promise<{ prompt: string; negativePrompt?: string; notes?: string }> {
  const productUrl = typeof input.params?.productUrl === "string" ? input.params.productUrl.trim() : undefined;
  const durationStr = typeof input.params?.duration === "string" ? input.params.duration : undefined;
  const duration = durationStr ? Number.parseInt(durationStr, 10) : undefined;
  try {
    const body = record(
      await engineJson(ENGINE_API.studio.plan, {
        json: {
          category: input.category,
          subType: input.subType,
          prompt: input.prompt,
          productUrl: productUrl || undefined,
          aspectRatio: typeof input.params?.aspectRatio === "string" ? input.params.aspectRatio : undefined,
          duration: Number.isFinite(duration) ? duration : undefined,
          camera: typeof input.params?.cameraMotion === "string" ? input.params.cameraMotion : undefined,
          style: typeof input.params?.styles === "string" ? input.params.styles : undefined,
        },
        signal,
        timeoutMs: 30_000,
      }),
    );
    const enhanced = typeof body.enhancedPrompt === "string" ? body.enhancedPrompt.trim() : "";
    const fallbackPrompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    const planned = enhanced || fallbackPrompt;
    if (!planned) {
      throw new StudioUserError({
        title: "Couldn't auto-direct prompt",
        message: "Enter a short idea or product URL first, or ask your Design assistant in chat.",
        needsProviderKey: false,
        retryable: true,
      });
    }
    const shots = list(body.shots).map((s) => record(s));
    const shotNotes = shots.length
      ? shots.map((s, i) => `Shot ${i + 1} (${String(s.duration ?? 5)}s): ${String(s.prompt ?? "")}`).join("\n")
      : undefined;
    return {
      prompt: planned,
      negativePrompt: typeof body.negativePrompt === "string" ? body.negativePrompt : undefined,
      notes: shotNotes ?? (typeof body.notes === "string" ? body.notes : undefined),
    };
  } catch (error) {
    throw new StudioUserError(describeStudioError(error));
  }
}

export function loadLocalStudioHistory(): StudioAsset[] {
  try {
    const raw = localStorage.getItem(STUDIO_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return list(parsed)
      .map((item) => parseAsset(item))
      .filter((item): item is StudioAsset => item !== null)
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export function saveLocalStudioAssets(incoming: readonly StudioAsset[]): StudioAsset[] {
  const existing = loadLocalStudioHistory();
  const byId = new Map<string, StudioAsset>();
  for (const item of incoming) byId.set(item.id, item);
  for (const item of existing) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  const merged = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_LOCAL_HISTORY);
  try {
    localStorage.setItem(STUDIO_HISTORY_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Storage quota full: keep in-memory return value intact.
  }
  return merged;
}

export function removeLocalStudioAsset(id: string): StudioAsset[] {
  const next = loadLocalStudioHistory().filter((item) => item.id !== id);
  try {
    localStorage.setItem(STUDIO_HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage write error on removal.
  }
  return next;
}

function unpackHistoryEntry(item: unknown): StudioAsset[] {
  const r = record(item);
  if (Array.isArray(r.outputs) && r.outputs.length > 0) {
    const parsedJob = parseJobResponse(r);
    return parsedJob.outputs ?? [];
  }
  const single = parseAsset(item);
  return single ? [single] : [];
}

export async function fetchMergedStudioHistory(
  signal?: AbortSignal,
): Promise<{ items: StudioAsset[]; guidance?: StudioErrorGuidance }> {
  const local = loadLocalStudioHistory();
  try {
    const body = record(await engineJson(ENGINE_API.studio.history, { signal }));
    const remote = list(body.items ?? body.history).flatMap(unpackHistoryEntry);
    return { items: saveLocalStudioAssets(remote) };
  } catch (error) {
    if (signal?.aborted) return { items: local };
    return { items: local, guidance: describeStudioError(error) };
  }
}

export async function deleteStudioHistoryItem(id: string, signal?: AbortSignal): Promise<StudioAsset[]> {
  const remaining = removeLocalStudioAsset(id);
  const jobId = id.replace(/-\d+$/, "");
  try {
    await engineJson(ENGINE_API.studio.deleteHistory(jobId), { method: "DELETE", signal });
  } catch {
    // Remote history may not hold a locally cached item or engine may be offline.
  }
  return remaining;
}

export function loadThreadSubTypes(): Record<string, DesignSubTypeId> {
  try {
    const raw = localStorage.getItem(STUDIO_THREADS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = record(JSON.parse(raw));
    const result: Record<string, DesignSubTypeId> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") result[k] = getSubTypeDef(v as DesignSubTypeId).id;
    }
    return result;
  } catch {
    return {};
  }
}

export function recordThreadSubType(chatId: string, subType: DesignSubTypeId): Record<string, DesignSubTypeId> {
  const current = loadThreadSubTypes();
  if (current[chatId] === subType) return current;
  const next = { ...current, [chatId]: subType };
  try {
    localStorage.setItem(STUDIO_THREADS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore localStorage quota failure.
  }
  return next;
}
