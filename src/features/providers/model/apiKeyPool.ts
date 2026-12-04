// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine } from "../../memory/model/memoryEngine";

export type ApiPoolProviderId =
  | "gemini"
  | "openai"
  | "openrouter"
  | "anthropic"
  | "zai"
  | "fal"
  | "runware"
  | "atlascloud";

export type ApiKeyTier = "free" | "paid";

export type ApiKeyScope = "all" | "incode" | "inagent" | "insi";

export interface ApiPoolModel {
  id: string;
  label: string;
  free_available: boolean;
  free_rpm: number | null;
  free_rpd: number | null;
  paid_rpm: number;
  context_window: number;
  available_now: boolean;
  pricing_note?: string | null;
}

export interface ApiPoolProvider {
  id: ApiPoolProviderId;
  name: string;
  env_var: string;
  has_free_tier: boolean;
  has_free_key: boolean;
  has_paid_key: boolean;
  catalog_source?: "live_api" | "fallback";
  fetched_at_ms?: number | null;
  catalog_error?: string | null;
  models: ApiPoolModel[];
}

export interface ApiPoolKeyStatus {
  id: string;
  provider: ApiPoolProviderId;
  label: string;
  tier: ApiKeyTier;
  scope: ApiKeyScope;
  masked_key: string;
  enabled: boolean;
  rpm_limit: number;
  rpd_limit: number | null;
  rpm_used: number;
  rpd_used: number;
  cooldown_secs: number;
  last_status: number | null;
  last_error: string | null;
  ready: boolean;
}

export type GeminiLiveMode = "live" | "thinking" | "transcribe" | "translate";

export interface GoogleVoiceServiceStatus {
  id: string;
  name: string;
  model: string;
  use_case?: string;
  free_available: boolean;
  free_limit: string;
  paid_limit: string;
  fallback: string;
  ready: boolean;
  active_keys: number;
}

export interface ApiPoolSnapshot {
  ok: boolean;
  serial_fallback: boolean;
  prefer_free_first: boolean;
  prefer_gemini_tts?: boolean;
  keys: ApiPoolKeyStatus[];
  providers: ApiPoolProvider[];
  google_voice_services?: GoogleVoiceServiceStatus[];
}

export async function fetchApiPool(forceRefresh = false): Promise<ApiPoolSnapshot | null> {
  try {
    const url = forceRefresh
      ? `${ENGINE_API.settings.apiPool}?refresh=1`
      : ENGINE_API.settings.apiPool;
    const res = await fetchEngine(url);
    if (!res.ok) return null;
    return (await res.json()) as ApiPoolSnapshot;
  } catch {
    return null;
  }
}

export async function updateApiPoolConfig(patch: {
  serial_fallback?: boolean;
  prefer_free_first?: boolean;
  prefer_gemini_tts?: boolean;
}): Promise<ApiPoolSnapshot | null> {
  const res = await fetchEngine(ENGINE_API.settings.apiPoolConfig, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) return null;
  return (await res.json()) as ApiPoolSnapshot;
}

export async function addApiPoolKey(input: {
  provider: ApiPoolProviderId;
  label?: string;
  tier: ApiKeyTier;
  scope?: ApiKeyScope;
  key: string;
  rpm_limit?: number;
  rpd_limit?: number;
}): Promise<ApiPoolSnapshot> {
  const res = await fetchEngine(ENGINE_API.settings.apiPoolKeys, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as ApiPoolSnapshot & { error?: string };
  if (!res.ok || !body.ok) {
    throw new Error(body.error ?? `memory engine answered ${res.status}`);
  }
  return body;
}

export async function removeApiPoolKey(id: string): Promise<ApiPoolSnapshot> {
  const res = await fetchEngine(ENGINE_API.settings.apiPoolKey(id), {
    method: "DELETE",
  });
  const body = (await res.json().catch(() => ({}))) as ApiPoolSnapshot & { error?: string };
  if (!res.ok || !body.ok) {
    throw new Error(body.error ?? `memory engine answered ${res.status}`);
  }
  return body;
}

export async function resetApiPoolKeyCooldown(id: string): Promise<ApiPoolSnapshot | null> {
  const res = await fetchEngine(ENGINE_API.settings.apiPoolKeyReset(id), {
    method: "POST",
  });
  if (!res.ok) return null;
  return (await res.json()) as ApiPoolSnapshot;
}

export async function liveTranslate(input: {
  text: string;
  source_lang?: string;
  target_lang: string;
  speak?: boolean;
  voice?: string;
}): Promise<{
  ok: boolean;
  translated_text: string;
  target_lang: string;
  audio_wav_base64?: string;
  tts_backend?: string;
}> {
  const res = await fetchEngine(ENGINE_API.settings.apiPoolTranslate, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    translated_text?: string;
    target_lang?: string;
    audio_wav_base64?: string;
    tts_backend?: string;
  };
  if (!res.ok || !body.ok) {
    throw new Error(body.error ?? `memory engine answered ${res.status}`);
  }
  return {
    ok: true,
    translated_text: body.translated_text ?? "",
    target_lang: body.target_lang ?? input.target_lang,
    audio_wav_base64: body.audio_wav_base64,
    tts_backend: body.tts_backend,
  };
}

export async function fetchGeminiLiveSession(mode: GeminiLiveMode = "live"): Promise<{
  ok: boolean;
  ready: boolean;
  mode: GeminiLiveMode;
  model: string;
  ws_endpoint: string;
  available_keys: number;
  fallback: string;
} | null> {
  try {
    const res = await fetchEngine(
      `${ENGINE_API.settings.apiPoolGeminiLiveSession}?mode=${encodeURIComponent(mode)}`,
    );
    if (!res.ok) return null;
    return (await res.json()) as {
      ok: boolean;
      ready: boolean;
      mode: GeminiLiveMode;
      model: string;
      ws_endpoint: string;
      available_keys: number;
      fallback: string;
    };
  } catch {
    return null;
  }
}
