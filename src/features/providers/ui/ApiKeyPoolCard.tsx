// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState } from "react";
import { PrivateText, SecretInput } from "../../../shared/ui/PrivateText";
import { OfflineBadge } from "../../../shared/ui/OfflineBadge";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { isOfflineError, reportOfflineOnce } from "../../notifications/model/networkStatus";
import { ApiCompanyIcon } from "../../sessions/ui/HarnessIcon";
import { refreshApiSources } from "../../settings/model/apiSources";
import { Segmented, Select, Toggle } from "../../settings/ui/settingsControls";
import { Block, Card, INPUT, PRIMARY_BUTTON, Row, SECONDARY_BUTTON } from "../../team/ui/parts";
import {
  addApiPoolKey,
  fetchApiPool,
  removeApiPoolKey,
  resetApiPoolKeyCooldown,
  updateApiPoolConfig,
  type ApiKeyScope,
  type ApiKeyTier,
  type ApiPoolKeyStatus,
  type ApiPoolModel,
  type ApiPoolProvider,
  type ApiPoolProviderId,
  type ApiPoolSnapshot,
} from "../model/apiKeyPool";

const ERROR_KEY = "providers:api-key-pool";

const SCOPE_LABELS: Record<ApiKeyScope, string> = {
  all: "Global (All)",
  incode: "Incode",
  inagent: "Inagent",
  insi: "Insi",
};

const SCOPE_OPTIONS: { value: ApiKeyScope; label: string }[] = [
  { value: "all", label: "All services (Global — Incode, Inagent, Insi, Chat)" },
  { value: "incode", label: "Incode only (Coding)" },
  { value: "inagent", label: "Inagent only (Personal Assistant & Agents)" },
  { value: "insi", label: "Insi only (Review & Checks)" },
];

const PROVIDER_LABELS: Record<ApiPoolProviderId, string> = {
  gemini: "Google Gemini API",
  openai: "OpenAI / ChatGPT API",
  openrouter: "OpenRouter",
  anthropic: "Anthropic (Claude)",
  zai: "Z.ai",
  fal: "Fal.ai (LLM · Image · Video · Audio)",
  runware: "Runware (LLM · Image · Video · Audio)",
  atlascloud: "Atlas Cloud (LLM · Image · Video · Audio)",
};

const PROVIDER_KEY_HINTS: Record<ApiPoolProviderId, string> = {
  gemini: "AIzaSy… (Google AI Studio key)",
  openai: "sk-proj-… (OpenAI / ChatGPT API key)",
  openrouter: "sk-or-v1-…",
  anthropic: "sk-ant-…",
  zai: "Z.ai API key",
  fal: "fal_… (Fal.ai API key)",
  runware: "Runware API key",
  atlascloud: "Atlas Cloud API key",
};

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

function formatCooldown(secs: number): string {
  if (secs <= 0) return "0s";
  if (secs < 60) return `${secs}s`;
  const mins = Math.ceil(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs}h ${rem}m` : `${hrs}h`;
}

function keyUsageText(entry: ApiPoolKeyStatus): string {
  const rpm = `${entry.rpm_used}/${entry.rpm_limit} RPM`;
  const rpd = entry.rpd_limit != null ? ` · ${entry.rpd_used}/${entry.rpd_limit}/day` : ` · ${entry.rpd_used} today`;
  return `${rpm}${rpd}`;
}

function modelAvailabilityNote(provider: ApiPoolProvider, model: ApiPoolModel): {
  text: string;
  tone: "ready" | "paid" | "missing";
} {
  if (model.available_now) {
    if (model.free_available && provider.has_free_key) {
      return { text: "Ready (Free key)", tone: "ready" };
    }
    return { text: "Ready (Paid key)", tone: "ready" };
  }
  if (!model.free_available && provider.has_free_key && !provider.has_paid_key) {
    return { text: "Needs paid key", tone: "paid" };
  }
  if (provider.has_free_key || provider.has_paid_key) {
    return { text: "Cooling down / limit", tone: "paid" };
  }
  return { text: model.free_available ? "Add free or paid key" : "Add paid key", tone: "missing" };
}

export function ApiKeyPoolCard() {
  const [pool, setPool] = useState<ApiPoolSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [busy, setBusy] = useState(false);

  // Add-key form state
  const [provider, setProvider] = useState<ApiPoolProviderId>("gemini");
  const [tier, setTier] = useState<ApiKeyTier>("free");
  const [scope, setScope] = useState<ApiKeyScope>("all");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [rpmOverride, setRpmOverride] = useState("");
  const [rpdOverride, setRpdOverride] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [keyScopeFilter, setKeyScopeFilter] = useState<"every" | ApiKeyScope>("every");

  // Model catalog filters
  const [catalogFilter, setCatalogFilter] = useState<string>("all");
  const [freeOnlyModels, setFreeOnlyModels] = useState(false);

  const load = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshingModels(true);
    try {
      const snap = await fetchApiPool(forceRefresh);
      setPool(snap);
      if (forceRefresh) {
        void refreshApiSources();
      }
    } finally {
      setLoading(false);
      if (forceRefresh) setRefreshingModels(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const selectedProviderMeta = useMemo(
    () => pool?.providers.find((p) => p.id === provider) ?? null,
    [pool, provider],
  );

  // When any API key or provider catalog reports an internet/network outage,
  // fire the ONE shared offline popup instead of printing error lines on every row.
  useEffect(() => {
    if (!pool) return;
    const offlineKeyErr = pool.keys.find((k) => k.last_error && isOfflineError(k.last_error))?.last_error;
    const offlineCatErr = pool.providers.find(
      (p) => (p.has_free_key || p.has_paid_key) && p.catalog_error && isOfflineError(p.catalog_error),
    )?.catalog_error;
    const firstOffline = offlineKeyErr || offlineCatErr;
    if (firstOffline) reportOfflineOnce(firstOffline);
  }, [pool]);

  // When switching to a provider without a free tier (e.g. OpenAI / Anthropic), default tier to "paid"
  const onProviderChange = (next: ApiPoolProviderId) => {
    setProvider(next);
    const meta = pool?.providers.find((p) => p.id === next);
    if (meta && !meta.has_free_tier) {
      setTier("paid");
    } else if (meta && meta.has_free_tier) {
      setTier("free");
    }
  };

  const toggleConfig = async (patch: {
    serial_fallback?: boolean;
    prefer_free_first?: boolean;
    prefer_gemini_tts?: boolean;
  }) => {
    if (!pool) return;
    setPool({ ...pool, ...patch });
    const next = await updateApiPoolConfig(patch);
    if (next) {
      setPool(next);
      clearError(ERROR_KEY);
    } else {
      reportError(ERROR_KEY, "Couldn't update API pool settings", {
        say: "The memory engine did not accept the API pool update.",
      });
      void load();
    }
  };

  const onAddKey = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed) return;
    setBusy(true);
    setNotice(null);
    try {
      const rpmParsed = rpmOverride.trim() ? Number.parseInt(rpmOverride.trim(), 10) : undefined;
      const rpdParsed = rpdOverride.trim() ? Number.parseInt(rpdOverride.trim(), 10) : undefined;
      const next = await addApiPoolKey({
        provider,
        label: label.trim() || undefined,
        tier,
        scope,
        key: trimmed,
        rpm_limit: Number.isFinite(rpmParsed) && (rpmParsed ?? 0) > 0 ? rpmParsed : undefined,
        rpd_limit: Number.isFinite(rpdParsed) && (rpdParsed ?? 0) > 0 ? rpdParsed : undefined,
      });
      setPool(next);
      setApiKey("");
      setLabel("");
      setRpmOverride("");
      setRpdOverride("");
      setNotice(`Added ${PROVIDER_LABELS[provider]} (${tier} · ${SCOPE_LABELS[scope]}) key to global pool.`);
      clearError(ERROR_KEY);
      void refreshApiSources();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't add API key", {
        say: "Check that the key is valid and the memory engine is running.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const onRemoveKey = async (id: string) => {
    setBusy(true);
    try {
      const next = await removeApiPoolKey(id);
      setPool(next);
      clearError(ERROR_KEY);
      void refreshApiSources();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't remove API key", {
        say: "The key could not be removed from the pool.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const onResetCooldown = async (id: string) => {
    const next = await resetApiPoolKeyCooldown(id);
    if (next) setPool(next);
  };

  const visibleProviders = useMemo(() => {
    if (!pool) return [];
    return pool.providers.filter((p) => catalogFilter === "all" || p.id === catalogFilter);
  }, [pool, catalogFilter]);

  const providerOptions = useMemo(() => {
    const list = pool?.providers ?? [
      { id: "gemini" as const, name: PROVIDER_LABELS.gemini },
      { id: "openai" as const, name: PROVIDER_LABELS.openai },
      { id: "openrouter" as const, name: PROVIDER_LABELS.openrouter },
      { id: "anthropic" as const, name: PROVIDER_LABELS.anthropic },
      { id: "zai" as const, name: PROVIDER_LABELS.zai },
      { id: "fal" as const, name: PROVIDER_LABELS.fal },
      { id: "runware" as const, name: PROVIDER_LABELS.runware },
      { id: "atlascloud" as const, name: PROVIDER_LABELS.atlascloud },
    ];
    return list.map((p) => ({ value: p.id, label: p.name }));
  }, [pool]);

  return (
    <div id="setting-api-key-pool" className="space-y-6">
      <Card
        title="Global API Keys & Serial Fallback (Incode · Inagent · Insi · Chat)"
        description="One global API key pool shared by Incode (coding), Inagent (personal assistant & agents), Insi (checks & review), and Chat — alongside all 4 agent CLIs. Keep keys Global so every service shares them, or assign dedicated keys per service (e.g. Free Gemini keys for Inagent, Paid keys for Incode). Tracks RPM & daily RPD limits and rotates serially on HTTP 429 or any error."
      >
        <Row
          label="Serial fallback on 429 or API error"
          description="Automatically try the next ready key or provider in sequence when a key hits RPM/RPD limits, HTTP 429, 402, or 5xx."
        >
          <Toggle
            label="Serial fallback on 429 or API error"
            on={pool?.serial_fallback ?? true}
            disabled={!pool}
            onChange={(on) => void toggleConfig({ serial_fallback: on })}
          />
        </Row>

        <Row
          label="Prefer Free API keys before Paid"
          description="Try eligible Free-tier keys within their RPM/daily budget first, and only fall back to Paid keys if all Free keys are exhausted or the model is Paid-only."
        >
          <Toggle
            label="Prefer Free API keys before Paid"
            on={pool?.prefer_free_first ?? true}
            disabled={!pool}
            onChange={(on) => void toggleConfig({ prefer_free_first: on })}
          />
        </Row>

        <Row
          label="Fast Gemini Cloud TTS (silent Local TTS fallback)"
          description="Use Google Gemini 2.5 Flash TTS via your Gemini API keys first for faster, studio-quality speech, and automatically fall back to your local on-device Incord-TTS model when Free limits hit, on 429, or offline."
        >
          <Toggle
            label="Fast Gemini Cloud TTS with local fallback"
            on={pool?.prefer_gemini_tts ?? true}
            disabled={!pool}
            onChange={(on) => void toggleConfig({ prefer_gemini_tts: on })}
          />
        </Row>

        <Block>
          <div className="mb-2 text-[12px] font-medium text-content">Add API key</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-content/70">
              <span className="inline-flex items-center gap-1.5">
                <ApiCompanyIcon route={provider} className="size-3.5 shrink-0" />
                <span>Provider</span>
              </span>
              <Select
                label="API Provider"
                value={provider}
                options={providerOptions}
                onChange={(val) => onProviderChange(val as ApiPoolProviderId)}
              />
            </label>

            <div className="flex flex-col gap-1 text-xs text-content/70">
              <span>Key tier</span>
              <div className="flex items-center gap-2">
                <Segmented<ApiKeyTier>
                  label="API key tier"
                  value={tier}
                  options={[
                    { value: "free", label: "Free tier" },
                    { value: "paid", label: "Paid tier" },
                  ]}
                  onChange={setTier}
                />
                {selectedProviderMeta && !selectedProviderMeta.has_free_tier && tier === "free" ? (
                  <span className="text-[11px] text-amber-400/90">Paid models only on this provider</span>
                ) : null}
              </div>
            </div>

            <label className="flex flex-col gap-1 text-xs text-content/70">
              API key
              <SecretInput
                revealLabel="API key"
                autoComplete="off"
                className={INPUT}
                value={apiKey}
                placeholder={PROVIDER_KEY_HINTS[provider]}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </label>

            <label className="flex flex-col gap-1 text-xs text-content/70">
              Label (optional)
              <input
                type="text"
                className={INPUT}
                value={label}
                placeholder={`${PROVIDER_LABELS[provider]} #${(pool?.keys.filter((k) => k.provider === provider).length ?? 0) + 1}`}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>

            <label className="flex flex-col gap-1 text-xs text-content/70 sm:col-span-2">
              Service scope (Global shared or dedicated to one service)
              <Select
                label="Service scope"
                value={scope}
                options={SCOPE_OPTIONS}
                onChange={(val) => setScope(val as ApiKeyScope)}
              />
            </label>

            <label className="flex flex-col gap-1 text-xs text-content/70">
              Custom RPM limit (optional)
              <input
                type="number"
                min={1}
                className={INPUT}
                value={rpmOverride}
                placeholder={tier === "free" ? "Auto (e.g. 10–20 RPM)" : "Auto (provider paid RPM)"}
                onChange={(e) => setRpmOverride(e.target.value)}
              />
            </label>

            <label className="flex flex-col gap-1 text-xs text-content/70">
              Custom Daily RPD limit (optional)
              <input
                type="number"
                min={1}
                className={INPUT}
                value={rpdOverride}
                placeholder={tier === "free" ? "Auto (e.g. 50–250/day)" : "Unlimited"}
                onChange={(e) => setRpdOverride(e.target.value)}
              />
            </label>
          </div>

          <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              className={PRIMARY_BUTTON}
              disabled={busy || !apiKey.trim()}
              onClick={() => void onAddKey()}
            >
              Add key to pool
            </button>
            {notice ? <span className="text-xs text-content/70">{notice}</span> : null}
          </div>
        </Block>

        <Block>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-medium text-content">
                Saved keys ({pool?.keys.length ?? 0})
              </span>
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "every", label: "All" },
                    { id: "all", label: "Global" },
                    { id: "incode", label: "Incode" },
                    { id: "inagent", label: "Inagent" },
                    { id: "insi", label: "Insi" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setKeyScopeFilter(tab.id)}
                    className={`rounded-sm border px-1.5 py-0.5 text-[10px] transition-colors ${
                      keyScopeFilter === tab.id
                        ? "border-content/25 bg-selection text-content"
                        : "border-content/10 text-content/50 hover:text-content"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              className={SECONDARY_BUTTON}
              disabled={refreshingModels}
              onClick={() => void load(true)}
            >
              {refreshingModels ? "Fetching live models…" : "Refresh live models & limits"}
            </button>
          </div>

          {loading ? (
            <div className="text-xs text-content/50">Loading API key pool…</div>
          ) : !pool ? (
            <div className="text-xs text-content/55">
              Memory engine is offline or does not support `/v1/memory/agents/api-pool` yet.
            </div>
          ) : pool.keys.length === 0 ? (
            <div className="rounded-md border border-content/10 px-3 py-2.5 text-xs text-content/55">
              No pooled keys yet. Add one or more Gemini, OpenAI (ChatGPT), OpenRouter, Anthropic (Claude), Z.ai, Fal.ai, Runware, or Atlas Cloud keys above to enable automatic serial fallback and rate-limit protection across LLM, Image, Video, and Audio.
            </div>
          ) : (
            <div className="space-y-1.5">
              {pool.keys
                .filter((entry) => keyScopeFilter === "every" || (entry.scope ?? "all") === keyScopeFilter)
                .map((entry, idx) => {
                  const entryScope: ApiKeyScope = entry.scope ?? "all";
                  return (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-content/10 bg-content/[0.02] px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[11px] text-content/45">#{idx + 1}</span>
                      <ApiCompanyIcon route={entry.provider} className="size-3.5 shrink-0" />
                      <PrivateText
                        value={entry.label}
                        label="key label"
                        showEye
                        className="font-medium text-content"
                      />
                      <span className="rounded-sm border border-content/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-content/75">
                        {PROVIDER_LABELS[entry.provider]}
                      </span>
                      <span
                        className={`rounded-sm px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                          entry.tier === "free"
                            ? "bg-emerald-500/15 text-emerald-400"
                            : "bg-sky-500/15 text-sky-400"
                        }`}
                      >
                        {entry.tier}
                      </span>
                      <span className="rounded-sm border border-content/15 bg-content/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-content/75">
                        {SCOPE_LABELS[entryScope] ?? "Global (All)"}
                      </span>
                      <PrivateText
                        value={entry.masked_key}
                        label="API key"
                        showEye
                        className="font-mono text-[11px] text-content/50"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-content/55">
                      <span>{keyUsageText(entry)}</span>
                      <span>·</span>
                      {entry.ready ? (
                        <span className="text-emerald-400">Ready</span>
                      ) : entry.cooldown_secs > 0 ? (
                        <span className="text-amber-400">
                          Cooldown {formatCooldown(entry.cooldown_secs)}
                          {entry.last_status ? ` (HTTP ${entry.last_status})` : ""}
                        </span>
                      ) : (
                        <span className="text-amber-400">Limit reached</span>
                      )}
                      {entry.last_error ? (
                        isOfflineError(entry.last_error) ? (
                          <OfflineBadge compact />
                        ) : (
                          <button
                            type="button"
                            className="rounded-sm bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-400 hover:bg-amber-500/25"
                            onClick={() =>
                              reportError(`${ERROR_KEY}:key:${entry.id}`, `${entry.label || "API key"} error`, {
                                say: "This key hit an error on its last request.",
                                details: entry.last_error ?? "",
                              })
                            }
                          >
                            Error
                          </button>
                        )
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {!entry.ready || entry.cooldown_secs > 0 ? (
                      <button
                        type="button"
                        className={SECONDARY_BUTTON}
                        onClick={() => void onResetCooldown(entry.id)}
                      >
                        Reset
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      disabled={busy}
                      onClick={() => void onRemoveKey(entry.id)}
                    >
                      Remove
                    </button>
                  </div>
                </div>
                  );
                })}
            </div>
          )}
        </Block>
      </Card>

      {pool?.google_voice_services?.length ? (
        <Card
          title="Google Realtime Voice & Meeting Services (Gemini Live & Cloud TTS)"
          description="Powered by your Gemini API keys above. Uses live-discovered Gemini Live & TTS models from Google's API, consumes Free-tier quotas first (rotating serially across keys), and falls back silently to local on-device Voice/STT/TTS when limits hit or offline."
        >
          <Block>
            <div className="space-y-1.5">
              {pool.google_voice_services.map((svc) => (
                <div
                  key={svc.id}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-content/10 bg-content/[0.02] px-3 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-content">{svc.name}</span>
                      <span className="rounded-sm bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                        Free + Paid
                      </span>
                      <span className="font-mono text-[10px] text-content/45">{svc.model}</span>
                    </div>
                    {svc.use_case ? (
                      <div className="text-[11px] text-content/75">{svc.use_case}</div>
                    ) : null}
                    <div className="text-[11px] text-content/55">
                      Free: {svc.free_limit} · Paid: {svc.paid_limit}
                    </div>
                    <div className="text-[11px] text-content/45">
                      Fallback: {svc.fallback}
                    </div>
                  </div>
                  <div className="shrink-0 text-right text-[11px]">
                    {svc.ready ? (
                      <span className="text-emerald-400">Ready ({svc.active_keys} key{svc.active_keys === 1 ? "" : "s"})</span>
                    ) : (
                      <span className="text-content/45">Add Gemini key</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Block>
        </Card>
      ) : null}

      <Card
        title="Available Models & Free vs Paid API Limits"
        description="Models for every provider with a saved key are fetched live from that provider's official /models API (never guessed). Providers without a key show a verified reference list until you add a key. Free keys respect per-minute (RPM) and daily (RPD) caps and rotate serially on 429."
      >
        <Block>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "all", label: "All providers" },
                { id: "gemini", label: "Gemini" },
                { id: "openai", label: "OpenAI / ChatGPT" },
                { id: "openrouter", label: "OpenRouter" },
                { id: "anthropic", label: "Anthropic" },
                { id: "zai", label: "Z.ai" },
                { id: "fal", label: "Fal.ai" },
                { id: "runware", label: "Runware" },
                { id: "atlascloud", label: "Atlas Cloud" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCatalogFilter(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[11px] transition-colors ${
                    catalogFilter === tab.id
                      ? "border-content/25 bg-selection text-content"
                      : "border-content/10 text-content/55 hover:text-content"
                  }`}
                >
                  {tab.id !== "all" ? <ApiCompanyIcon route={tab.id} className="size-3 shrink-0" /> : null}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className={SECONDARY_BUTTON}
                disabled={refreshingModels || !pool}
                onClick={() => void load(true)}
              >
                {refreshingModels ? "Fetching…" : "Fetch live from API"}
              </button>
              <label className="flex items-center gap-2 text-xs text-content/70">
                <span>Free-eligible only</span>
                <Toggle
                  label="Show free-eligible models only"
                  on={freeOnlyModels}
                  onChange={setFreeOnlyModels}
                />
              </label>
            </div>
          </div>

          {!pool ? (
            <div className="text-xs text-content/55">Connect to the memory engine to inspect live model limits.</div>
          ) : (
            <div className="space-y-4">
              {visibleProviders.map((prov) => {
                const models = prov.models.filter((m) => !freeOnlyModels || m.free_available);
                if (models.length === 0) return null;
                const isLive = prov.catalog_source === "live_api";
                const hasKey = prov.has_free_key || prov.has_paid_key;
                return (
                  <div key={prov.id} className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <ApiCompanyIcon route={prov.id} className="size-4 shrink-0" />
                        <span className="font-medium text-content">{prov.name}</span>
                        <span className="font-mono text-[10px] text-content/45">{prov.env_var}</span>
                        {isLive ? (
                          <span className="rounded-sm bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                            Live from API · {prov.models.length} models
                          </span>
                        ) : hasKey && prov.catalog_error ? (
                          isOfflineError(prov.catalog_error) ? (
                            <OfflineBadge compact label="No net · Reference list" />
                          ) : (
                            <button
                              type="button"
                              className="rounded-sm bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-400 hover:bg-amber-500/25"
                              onClick={() =>
                                reportError(`${ERROR_KEY}:catalog:${prov.id}`, `Couldn't refresh ${prov.name} models`, {
                                  say: "Showing the built-in reference list instead.",
                                  details: prov.catalog_error ?? "",
                                })
                              }
                            >
                              Reference list
                            </button>
                          )
                        ) : (
                          <span className="rounded-sm border border-content/15 px-1.5 py-0.5 text-[10px] text-content/55">
                            Reference list · add key to fetch live
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-content/50">
                        {prov.has_free_key && prov.has_paid_key
                          ? "Free + Paid keys active"
                          : prov.has_free_key
                            ? "Free key active"
                            : prov.has_paid_key
                              ? "Paid key active"
                              : prov.has_free_tier
                                ? "Supports Free & Paid keys"
                                : "Paid API key required"}
                      </span>
                    </div>

                    <div className="overflow-x-auto rounded-md border border-content/10">
                      <table className="w-full border-collapse text-left text-[11px]">
                        <thead>
                          <tr className="border-b border-content/10 bg-content/[0.03] text-content/55">
                            <th className="px-2.5 py-1.5 font-medium">Model</th>
                            <th className="px-2.5 py-1.5 font-medium">Tier &amp; Pricing</th>
                            <th className="px-2.5 py-1.5 font-medium">Free Limit (RPM / Daily)</th>
                            <th className="px-2.5 py-1.5 font-medium">Paid RPM</th>
                            <th className="px-2.5 py-1.5 font-medium">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {models.map((m) => {
                            const status = modelAvailabilityNote(prov, m);
                            return (
                              <tr key={m.id} className="border-b border-content/5 last:border-b-0">
                                <td className="px-2.5 py-1.5">
                                  <div className="font-medium text-content">{m.label}</div>
                                  <div className="font-mono text-[10px] text-content/45">
                                    {m.id} · {formatContext(m.context_window)} ctx
                                  </div>
                                </td>
                                <td className="px-2.5 py-1.5">
                                  <span
                                    className={`inline-block rounded-sm px-1.5 py-0.5 text-[10px] font-medium ${
                                      m.free_available
                                        ? "bg-emerald-500/15 text-emerald-400"
                                        : "bg-content/10 text-content/65"
                                    }`}
                                  >
                                    {m.free_available ? "Free + Paid" : "Paid only"}
                                  </span>
                                  {m.pricing_note ? (
                                    <div className="mt-0.5 text-[10px] text-content/50">{m.pricing_note}</div>
                                  ) : null}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-content/75">
                                  {m.free_available
                                    ? `${m.free_rpm ?? "—"} RPM · ${m.free_rpd ?? "—"}/day`
                                    : "Not on Free API"}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-content/65">
                                  {m.paid_rpm.toLocaleString()} RPM
                                </td>
                                <td className="px-2.5 py-1.5">
                                  <span
                                    className={
                                      status.tone === "ready"
                                        ? "text-emerald-400"
                                        : status.tone === "paid"
                                          ? "text-amber-400"
                                          : "text-content/45"
                                    }
                                  >
                                    {status.text}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Block>
      </Card>
    </div>
  );
}
