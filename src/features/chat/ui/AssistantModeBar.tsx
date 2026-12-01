// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  Pause,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  X,
} from "../../../shared/ui/icons";
import type { AiDnaExemplar, DnaApiError } from "../../dna/model/dnaEngine";
import {
  ASSISTANT_CHANNELS,
  buildAssistantSystemContext,
  CHAT_ASSISTANT_MODES,
  DEFAULT_ASSISTANT_SETTINGS,
  fetchAssistantSettings,
  fetchWatcherAlerts,
  loadAssistantContext,
  runWatcherCheck,
  saveAssistantSettings,
  type AssistantChannel,
  type AssistantSettings,
  type ChatAssistantMode,
  type DnaContextSummary,
  type WatchAlert,
} from "../model/assistantModes";

/*
 * Personal Assistant Orchestrator top bar, collapsible Guard & Persona Controls drawer,
 * and dismissible Proactive Alerts strip (Doc 22 Phase 5).
 *
 * Strictly mounted for personal Chat windows (`scope.chatWindow === true`).
 */

const CHANNEL_LABELS: Record<AssistantChannel, string> = {
  whatsapp: "WhatsApp",
  x: "X",
  linkedin: "LinkedIn",
  reddit: "Reddit",
  telegram: "Telegram",
  email: "Email",
  calendar: "Calendar",
};

const WATCHER_ITEMS: readonly { key: "markets" | "plans_weather"; label: string }[] = [
  { key: "markets", label: "Markets & holdings" },
  { key: "plans_weather", label: "Plans & weather" },
];

export interface AssistantModeBarProps {
  mode: ChatAssistantMode;
  onModeChange: (mode: ChatAssistantMode) => void;
  /** Notified whenever settings are loaded from Inmem or saved by the user. */
  onSettingsChange?: (settings: AssistantSettings) => void;
  /** Optional initial settings (primarily for controlled tests or pre-seeded state). */
  initialSettings?: AssistantSettings;
}

/**
 * Manages personal chat assistant mode, live scoped User DNA + AI DNA context,
 * and compiled system instructions. Completely inert when `enabled === false`.
 */
export function usePersonalAssistant(enabled: boolean) {
  const [mode, setMode] = useState<ChatAssistantMode>("plain");
  const [settings, setSettings] = useState<AssistantSettings>(DEFAULT_ASSISTANT_SETTINGS);
  const [dnaSummary, setDnaSummary] = useState<DnaContextSummary | null>(null);
  const [aiExemplars, setAiExemplars] = useState<AiDnaExemplar[]>([]);

  useEffect(() => {
    if (!enabled || mode === "plain") return;
    const controller = new AbortController();
    void loadAssistantContext(mode, controller.signal).then((loaded) => {
      if (controller.signal.aborted) return;
      if (loaded.engineAvailable) setSettings(loaded.settings);
      setDnaSummary(loaded.dnaSummary);
      setAiExemplars(loaded.aiExemplars);
    });
    return () => controller.abort();
  }, [enabled, mode]);

  const systemContext = useMemo(
    () => (enabled ? buildAssistantSystemContext(mode, settings, dnaSummary, aiExemplars) : ""),
    [enabled, mode, settings, dnaSummary, aiExemplars],
  );

  return { mode, setMode, settings, setSettings, systemContext };
}

function mergeAlerts(incoming: readonly WatchAlert[], existing: readonly WatchAlert[]): WatchAlert[] {
  const seen = new Set<string>();
  const merged: WatchAlert[] = [];
  for (const alert of [...incoming, ...existing]) {
    if (seen.has(alert.id)) continue;
    seen.add(alert.id);
    merged.push(alert);
  }
  return merged.slice(0, 10);
}

function severityLabel(severity: string): string {
  if (severity === "urgent") return "Urgent";
  if (severity === "warning") return "Warning";
  return "Notice";
}

function ProactiveAlertsStrip({
  alerts,
  checking,
  notice,
  error,
  onCheckNow,
  onDismiss,
  onClose,
}: {
  alerts: readonly WatchAlert[];
  checking: boolean;
  notice: string | null;
  error: DnaApiError | null;
  onCheckNow: () => void;
  onDismiss: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <div
      data-assistant-alerts
      className="border-t border-stroke bg-content/[0.03] px-3 py-2 text-[12px]"
      role="region"
      aria-label="Proactive alerts"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-content/80">
          <Bell className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <span>Proactive Alerts</span>
          {alerts.length > 0 ? (
            <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[10.5px] font-medium text-accent">
              {alerts.length}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-assistant-check-now
            disabled={checking}
            onClick={onCheckNow}
            className="inline-flex items-center gap-1 rounded-md border border-stroke bg-content/5 px-2 py-0.5 text-[11px] font-medium text-content/80 hover:bg-content/10 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${checking ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>{checking ? "Checking…" : "Check Now"}</span>
          </button>
          <button
            type="button"
            aria-label="Hide proactive alerts"
            onClick={onClose}
            className="rounded p-0.5 text-content/50 hover:bg-content/10 hover:text-content"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {error ? (
        <p data-assistant-alerts-error className="mt-1.5 rounded border border-stroke bg-content/5 px-2.5 py-1.5 text-[11.5px] text-content/75">
          {error.message}
        </p>
      ) : null}

      {notice ? (
        <p data-assistant-alerts-notice className="mt-1.5 text-[11.5px] text-content/65">
          {notice}
        </p>
      ) : null}

      {alerts.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1.5">
          {alerts.map((alert) => (
            <li
              key={alert.id}
              data-assistant-alert={alert.id}
              className="flex items-start justify-between gap-2 rounded-md border border-stroke bg-content/5 px-2.5 py-1.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      alert.severity === "urgent"
                        ? "bg-accent text-white"
                        : alert.severity === "warning"
                          ? "border border-accent/40 bg-accent/15 text-accent"
                          : "bg-content/10 text-content/75"
                    }`}
                  >
                    {severityLabel(alert.severity)}
                  </span>
                  {alert.symbol ? (
                    <span className="rounded bg-content/10 px-1.5 py-0.5 font-mono text-[10.5px] text-content/80">
                      {alert.symbol}
                    </span>
                  ) : null}
                  <span className="font-medium text-content">{alert.title}</span>
                </div>
                {alert.body ? <p className="mt-0.5 text-[11.5px] leading-snug text-content/70">{alert.body}</p> : null}
              </div>
              <button
                type="button"
                data-assistant-alert-dismiss={alert.id}
                aria-label={`Dismiss alert: ${alert.title}`}
                onClick={() => onDismiss(alert.id)}
                className="shrink-0 rounded p-1 text-content/50 hover:bg-content/10 hover:text-content"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : !error && !notice ? (
        <p className="mt-1.5 text-[11.5px] text-content/55">
          No active alerts. Click Check Now to evaluate your watched holdings and local weather.
        </p>
      ) : null}
    </div>
  );
}

function AssistantSettingsDrawer({
  settings,
  saving,
  saveError,
  onToggleKillAll,
  onToggleChannel,
  onUpdatePersona,
  onUpdateField,
  onToggleWatcher,
}: {
  settings: AssistantSettings;
  saving: boolean;
  saveError: DnaApiError | null;
  onToggleKillAll: () => void;
  onToggleChannel: (channel: AssistantChannel) => void;
  onUpdatePersona: (key: "warmth" | "humor" | "directness", value: number) => void;
  onUpdateField: (patch: Partial<Pick<AssistantSettings, "quiet_hours_start" | "quiet_hours_end" | "daily_nudge_cap">>) => void;
  onToggleWatcher: (key: "markets" | "plans_weather") => void;
}) {
  return (
    <div
      data-assistant-settings-drawer
      className="border-t border-stroke bg-content/[0.03] px-3 py-2.5 text-[12px]"
      role="region"
      aria-label="Assistant controls and guard settings"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-stroke bg-content/5 px-2.5 py-2">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-accent" aria-hidden="true" />
          <div>
            <div className="font-medium text-content">Global Kill Switch</div>
            <div className="text-[11px] text-content/60">Pause all outbound actions immediately</div>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={settings.kill_all}
          data-assistant-kill-all
          disabled={saving}
          onClick={onToggleKillAll}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
            settings.kill_all
              ? "border-accent bg-accent text-white"
              : "border-stroke bg-content/5 text-content hover:bg-content/10"
          }`}
        >
          <Pause className="h-3 w-3" aria-hidden="true" />
          <span>{settings.kill_all ? "Paused (Resume)" : "Pause all outbound"}</span>
        </button>
      </div>

      <div className="mt-2.5">
        <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-content/55">
          Per-channel kill switches
        </div>
        <div className="flex flex-wrap gap-1.5">
          {ASSISTANT_CHANNELS.map((channel) => {
            const killed = settings.killed_channels.includes(channel);
            return (
              <button
                key={channel}
                type="button"
                data-assistant-channel-kill={channel}
                aria-pressed={killed}
                disabled={saving}
                onClick={() => onToggleChannel(channel)}
                className={`rounded-md border px-2 py-0.5 text-[11.5px] transition-colors ${
                  killed
                    ? "border-accent bg-accent/15 font-medium text-accent"
                    : "border-stroke bg-content/5 text-content/75 hover:bg-content/10 hover:text-content"
                }`}
              >
                {CHANNEL_LABELS[channel]}
                {killed ? " · Paused" : ""}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5 rounded-md border border-stroke bg-content/5 p-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-content/55">Persona blend</div>
          {(
            [
              { key: "warmth", label: "Warmth" },
              { key: "humor", label: "Humor" },
              { key: "directness", label: "Directness" },
            ] as const
          ).map(({ key, label }) => (
            <label key={key} className="flex items-center justify-between gap-2 text-[11.5px] text-content/80">
              <span className="w-20 shrink-0">{label}</span>
              <input
                type="range"
                min={0}
                max={10}
                step={1}
                data-assistant-persona={key}
                value={settings.persona_blend[key]}
                onChange={(e) => onUpdatePersona(key, Number(e.target.value))}
                className="flex-1 accent-accent"
              />
              <span className="w-7 text-right font-mono text-[11px] text-content/70">
                {settings.persona_blend[key]}/10
              </span>
            </label>
          ))}
        </div>

        <div className="space-y-2 rounded-md border border-stroke bg-content/5 p-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-content/55">Guards & watchers</div>
          <div className="grid grid-cols-3 gap-1.5 text-[11px]">
            <label className="flex flex-col gap-0.5 text-content/70">
              <span>Quiet start</span>
              <input
                type="text"
                data-assistant-quiet-start
                value={settings.quiet_hours_start}
                onChange={(e) => onUpdateField({ quiet_hours_start: e.target.value })}
                className="rounded border border-stroke bg-content/5 px-1.5 py-0.5 font-mono text-[11.5px] text-content"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-content/70">
              <span>Quiet end</span>
              <input
                type="text"
                data-assistant-quiet-end
                value={settings.quiet_hours_end}
                onChange={(e) => onUpdateField({ quiet_hours_end: e.target.value })}
                className="rounded border border-stroke bg-content/5 px-1.5 py-0.5 font-mono text-[11.5px] text-content"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-content/70">
              <span>Nudge cap</span>
              <input
                type="number"
                min={0}
                max={50}
                data-assistant-nudge-cap
                value={settings.daily_nudge_cap}
                onChange={(e) => onUpdateField({ daily_nudge_cap: Number(e.target.value) })}
                className="rounded border border-stroke bg-content/5 px-1.5 py-0.5 font-mono text-[11.5px] text-content"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {WATCHER_ITEMS.map(({ key, label }) => {
              const enabled = settings.watchers_enabled[key] ?? true;
              return (
                <button
                  key={key}
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  data-assistant-watcher={key}
                  onClick={() => onToggleWatcher(key)}
                  className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                    enabled
                      ? "border-accent bg-accent/15 font-medium text-accent"
                      : "border-stroke bg-content/5 text-content/60 hover:text-content"
                  }`}
                >
                  {label}: {enabled ? "On" : "Off"}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {saveError ? (
        <p data-assistant-save-error className="mt-2 text-[11px] text-content/70">
          {saveError.message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Compact top bar for the personal Chat window:
 * - Segmented mode switcher (`Plain | Assistant | Guide | Friend`)
 * - Kill Switch pill badge when `kill_all` is ON
 * - Proactive Alerts pill + dismissible alert strip with "Check Now"
 * - Collapsible inline Assistant Controls & Kill Switches drawer
 */
export function AssistantModeBar({
  mode,
  onModeChange,
  onSettingsChange,
  initialSettings,
}: AssistantModeBarProps) {
  const [settings, setSettings] = useState<AssistantSettings>(
    initialSettings ?? DEFAULT_ASSISTANT_SETTINGS,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [alerts, setAlerts] = useState<WatchAlert[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [checkingAlerts, setCheckingAlerts] = useState(false);
  const [alertsNotice, setAlertsNotice] = useState<string | null>(null);
  const [alertsError, setAlertsError] = useState<DnaApiError | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<DnaApiError | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchAssistantSettings(controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok) return;
      setSettings(res.data);
      onSettingsChange?.(res.data);
    });
    void fetchWatcherAlerts(5, controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok) return;
      setAlerts(res.data.alerts);
      if (res.data.alerts.length > 0) setAlertsOpen(true);
    });
    return () => controller.abort();
  }, [onSettingsChange]);

  const visibleAlerts = useMemo(
    () => alerts.filter((a) => !dismissedIds.includes(a.id)),
    [alerts, dismissedIds],
  );

  const persistSettings = useCallback(
    async (next: AssistantSettings) => {
      setSettings(next);
      onSettingsChange?.(next);
      setSaving(true);
      setSaveError(null);
      const res = await saveAssistantSettings(next);
      setSaving(false);
      if (res.ok) {
        setSettings(res.data);
        onSettingsChange?.(res.data);
      } else {
        setSaveError(res.error);
      }
    },
    [onSettingsChange],
  );

  const handleToggleKillAll = useCallback(() => {
    void persistSettings({ ...settings, kill_all: !settings.kill_all });
  }, [persistSettings, settings]);

  const handleToggleChannel = useCallback(
    (channel: AssistantChannel) => {
      const exists = settings.killed_channels.includes(channel);
      const killed_channels = exists
        ? settings.killed_channels.filter((c) => c !== channel)
        : [...settings.killed_channels, channel];
      void persistSettings({ ...settings, killed_channels });
    },
    [persistSettings, settings],
  );

  const handleUpdatePersona = useCallback(
    (key: "warmth" | "humor" | "directness", value: number) => {
      void persistSettings({
        ...settings,
        persona_blend: { ...settings.persona_blend, [key]: value },
      });
    },
    [persistSettings, settings],
  );

  const handleUpdateField = useCallback(
    (patch: Partial<Pick<AssistantSettings, "quiet_hours_start" | "quiet_hours_end" | "daily_nudge_cap">>) => {
      void persistSettings({ ...settings, ...patch });
    },
    [persistSettings, settings],
  );

  const handleToggleWatcher = useCallback(
    (key: "markets" | "plans_weather") => {
      const current = settings.watchers_enabled[key] ?? true;
      void persistSettings({
        ...settings,
        watchers_enabled: { ...settings.watchers_enabled, [key]: !current },
      });
    },
    [persistSettings, settings],
  );

  const handleCheckNow = useCallback(async () => {
    setCheckingAlerts(true);
    setAlertsError(null);
    setAlertsNotice(null);
    setAlertsOpen(true);
    const res = await runWatcherCheck({ live_fetch: true });
    setCheckingAlerts(false);
    if (!res.ok) {
      setAlertsError(res.error);
      return;
    }
    if (res.data.alerts.length > 0) {
      setAlerts((prev) => mergeAlerts(res.data.alerts, prev));
      setDismissedIds((prev) => prev.filter((id) => !res.data.alerts.some((a) => a.id === id)));
      setAlertsNotice(
        `Check complete: ${res.data.alerts_fired} new ${res.data.alerts_fired === 1 ? "alert" : "alerts"}.`,
      );
    } else {
      setAlertsNotice("Checked now — no new alerts triggered.");
    }
  }, []);

  const handleDismissAlert = useCallback((id: string) => {
    setDismissedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  return (
    <div data-assistant-mode-bar className="shrink-0 border-b border-stroke bg-content/[0.02]">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
        <div
          role="radiogroup"
          aria-label="Personal assistant mode"
          className="inline-flex items-center rounded-lg border border-stroke bg-content/5 p-0.5"
        >
          {CHAT_ASSISTANT_MODES.map((item) => {
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                title={item.description}
                data-assistant-mode={item.id}
                onClick={() => onModeChange(item.id)}
                className={`rounded-md px-2.5 py-1 text-[11.5px] transition-colors ${
                  active
                    ? "bg-accent font-medium text-white"
                    : "text-content/65 hover:bg-content/5 hover:text-content"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          {settings.kill_all ? (
            <button
              type="button"
              data-assistant-kill-badge
              onClick={() => setDrawerOpen(true)}
              className="inline-flex items-center gap-1 rounded-full border border-accent bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/20"
            >
              <Pause className="h-3 w-3" aria-hidden="true" />
              <span>Actions paused</span>
            </button>
          ) : null}

          <button
            type="button"
            data-assistant-alerts-toggle
            aria-expanded={alertsOpen}
            onClick={() => setAlertsOpen((open) => !open)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] transition-colors ${
              visibleAlerts.length > 0
                ? "border-accent/40 bg-accent/10 font-medium text-accent"
                : "border-stroke bg-content/5 text-content/70 hover:bg-content/10 hover:text-content"
            }`}
          >
            <Bell className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{visibleAlerts.length > 0 ? `Alerts (${visibleAlerts.length})` : "Alerts"}</span>
          </button>

          <button
            type="button"
            data-assistant-settings-toggle
            aria-expanded={drawerOpen}
            aria-label="Assistant controls"
            onClick={() => setDrawerOpen((open) => !open)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] transition-colors ${
              drawerOpen
                ? "border-accent bg-accent/15 font-medium text-accent"
                : "border-stroke bg-content/5 text-content/70 hover:bg-content/10 hover:text-content"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Controls</span>
          </button>
        </div>
      </div>

      {alertsOpen ? (
        <ProactiveAlertsStrip
          alerts={visibleAlerts}
          checking={checkingAlerts}
          notice={alertsNotice}
          error={alertsError}
          onCheckNow={() => void handleCheckNow()}
          onDismiss={handleDismissAlert}
          onClose={() => setAlertsOpen(false)}
        />
      ) : null}

      {drawerOpen ? (
        <AssistantSettingsDrawer
          settings={settings}
          saving={saving}
          saveError={saveError}
          onToggleKillAll={handleToggleKillAll}
          onToggleChannel={handleToggleChannel}
          onUpdatePersona={handleUpdatePersona}
          onUpdateField={handleUpdateField}
          onToggleWatcher={handleToggleWatcher}
        />
      ) : null}
    </div>
  );
}
