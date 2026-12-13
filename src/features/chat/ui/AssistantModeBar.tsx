// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  ChartBreakoutSquare,
  Pause,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Sparkles,
  X,
} from "../../../shared/ui/icons";
import { SocialGrowthPanel } from "./SocialGrowthPanel";
import { fetchAiSoul, type AiDnaExemplar, type DnaApiError } from "../../dna/model/dnaEngine";
import {
  ASSISTANT_CHANNELS,
  ASSISTANT_GENDER_OPTIONS,
  assistantFocusLabel,
  buildAssistantSystemContext,
  classifyAssistantTurn,
  DEFAULT_ASSISTANT_SETTINGS,
  fetchAssistantSettings,
  fetchCodingProjectsContext,
  fetchWatcherAlerts,
  loadAssistantContext,
  runWatcherCheck,
  saveAssistantSettings,
  type AssistantChannel,
  type AssistantSettings,
  type ChatAssistantMode,
  type CodingProjectContext,
  type DnaContextSummary,
  type WatchAlert,
} from "../model/assistantModes";
import {
  classifyTurnLocally,
  fetchDailyFeed,
  fetchLiveSystemContext,
  fetchResearchTemplate,
  fetchSystemCalendarEvents,
  runResearchTemplateNow,
  triggerWatchCollect,
  type ActivityCard,
  type LiveSystemContext,
  type ResearchTemplateState,
  type SystemCalendarEvent,
} from "../model/inagentClient";
import { localDateKey } from "../model/dailyRollover";

/*
 * Autonomous Personal Assistant top bar, collapsible Guard & Persona Controls drawer,
 * and dismissible Proactive Alerts strip.
 *
 * Strictly mounted for standalone personal Chat windows (never Design Studio or
 * agent/company spaces). Modes are auto-routed per turn — no manual mode selector.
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

const WATCHER_ITEMS: readonly { key: "markets" | "plans_weather" | "research_radar"; label: string }[] = [
  { key: "markets", label: "Markets & holdings" },
  { key: "plans_weather", label: "Plans & weather" },
  { key: "research_radar", label: "Research radar" },
];

const RESEARCH_INTERVAL_OPTIONS = [1, 2, 4, 6, 12, 24] as const;

export interface AssistantModeBarProps {
  mode?: ChatAssistantMode;
  /** Detected focus from automatic turn classification (e.g. "learning", "communication", "companion"). */
  activeFocus?: string | null;
  /** Optional backwards-compatible callback; manual mode switching is disabled in favor of auto-routing. */
  onModeChange?: (mode: ChatAssistantMode) => void;
  /** Notified whenever settings are loaded from Inmem or saved by the user. */
  onSettingsChange?: (settings: AssistantSettings) => void;
  /** Called after "Sync Watch & DNA" completes so the chat feed reloads. */
  onSyncComplete?: () => void;
  /** Optional initial settings (primarily for controlled tests or pre-seeded state). */
  initialSettings?: AssistantSettings;
}

/**
 * Manages autonomous personal chat auto-routing, live scoped User DNA + AI DNA context,
 * and compiled system instructions. Completely inert when `enabled === false`.
 */
export function usePersonalAssistant(enabled: boolean) {
  const [mode, setMode] = useState<ChatAssistantMode>("assistant");
  const [focus, setFocus] = useState<string>("general");
  const [connector, setConnector] = useState<string | null>(null);
  const [settings, setSettings] = useState<AssistantSettings>(DEFAULT_ASSISTANT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [dnaSummary, setDnaSummary] = useState<DnaContextSummary | null>(null);
  const [aiExemplars, setAiExemplars] = useState<AiDnaExemplar[]>([]);
  const [dailyFeedCards, setDailyFeedCards] = useState<ActivityCard[]>([]);
  const [liveContext, setLiveContext] = useState<LiveSystemContext | null>(null);
  const [calendarEvents, setCalendarEvents] = useState<SystemCalendarEvent[]>([]);
  const [researchTemplate, setResearchTemplate] = useState<ResearchTemplateState | null>(null);
  const [codingProjects, setCodingProjects] = useState<CodingProjectContext[]>([]);
  const [soulAnchorBlock, setSoulAnchorBlock] = useState<string>("");
  const classifySeq = useRef(0);

  useEffect(() => {
    if (!enabled || mode === "plain") return;
    const controller = new AbortController();
    void loadAssistantContext(mode, controller.signal).then((loaded) => {
      if (controller.signal.aborted) return;
      if (loaded.engineAvailable) {
        setSettings(loaded.settings);
        setSettingsLoaded(true);
      }
      setDnaSummary(loaded.dnaSummary);
      setAiExemplars(loaded.aiExemplars);
    });
    void fetchAiSoul(controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok) return;
      setSoulAnchorBlock(res.data.anchor_block);
    });
    void fetchDailyFeed(localDateKey(), controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok) return;
      setDailyFeedCards(res.data.cards);
    });
    void fetchResearchTemplate(controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok) return;
      setResearchTemplate(res.data);
    });
    void fetchCodingProjectsContext(controller.signal).then((projects) => {
      if (controller.signal.aborted) return;
      setCodingProjects(projects);
    });
    void fetchLiveSystemContext(controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok) return;
      setLiveContext(res.data);
    });
    void fetchSystemCalendarEvents(7).then((events) => {
      if (controller.signal.aborted) return;
      setCalendarEvents(events);
    });
    return () => controller.abort();
  }, [enabled, mode]);

  const systemContext = useMemo(
    () =>
      enabled
        ? buildAssistantSystemContext(
            mode,
            settings,
            dnaSummary,
            aiExemplars,
            dailyFeedCards,
            liveContext,
            calendarEvents,
            soulAnchorBlock,
            undefined,
            researchTemplate,
            codingProjects,
          )
        : "",
    [enabled, mode, settings, dnaSummary, aiExemplars, dailyFeedCards, liveContext, calendarEvents, soulAnchorBlock, researchTemplate, codingProjects],
  );

  /**
   * Classifies a user turn synchronously (deterministic local mirror) so the outgoing
   * turn immediately receives the right scoped system context, then asynchronously
   * refines with Inagent `/v1/personal/classify`.
   */
  const classifyMessage = useCallback(
    (prompt: string, channel?: string, kbRagBlock?: string, soulOverride?: string): string => {
      if (!enabled) return "";
      const local = classifyTurnLocally(prompt, channel);
      setMode(local.mode);
      setFocus(local.focus);
      setConnector(local.connector ?? null);

      const seq = ++classifySeq.current;
      void classifyAssistantTurn(prompt, channel).then((remote) => {
        if (classifySeq.current !== seq) return;
        setMode(remote.mode);
        setFocus(remote.focus);
        setConnector(remote.connector ?? null);
      });

      return buildAssistantSystemContext(
        local.mode,
        settings,
        dnaSummary,
        aiExemplars,
        dailyFeedCards,
        liveContext,
        calendarEvents,
        soulOverride || soulAnchorBlock,
        kbRagBlock,
        researchTemplate,
        codingProjects,
      );
    },
    [enabled, settings, dnaSummary, aiExemplars, dailyFeedCards, liveContext, calendarEvents, soulAnchorBlock, researchTemplate, codingProjects],
  );

  const ownerName = useMemo(
    () =>
      dnaSummary?.identity?.find(
        (e) =>
          e.field_id === "basic.name" ||
          e.field_id === "identity.name" ||
          e.field_id === "name" ||
          e.field_id.endsWith(".name"),
      )?.value?.trim() || null,
    [dnaSummary],
  );

  return {
    mode,
    setMode,
    focus,
    connector,
    settings,
    settingsLoaded,
    ownerName,
    liveContext,
    setSettings,
    setSoulAnchorBlock,
    systemContext,
    classifyMessage,
  };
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
      className="flex max-h-full min-h-0 flex-col border-t border-stroke bg-content/[0.03] text-[12px]"
      role="region"
      aria-label="Proactive alerts"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-stroke/50 px-3 py-2">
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

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2">
        {error ? (
          <p data-assistant-alerts-error className="mb-1.5 rounded border border-stroke bg-content/5 px-2.5 py-1.5 text-[11.5px] text-content/75">
            {error.message}
          </p>
        ) : null}

        {notice ? (
          <p data-assistant-alerts-notice className="mb-1.5 text-[11.5px] text-content/65">
            {notice}
          </p>
        ) : null}

        {alerts.length > 0 ? (
          <ul className="flex flex-col gap-1.5">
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
          <p className="text-[11.5px] text-content/55">
            No active alerts. Click Check Now to evaluate your watched holdings and local weather.
          </p>
        ) : null}
      </div>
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
  onResearchComplete,
}: {
  settings: AssistantSettings;
  saving: boolean;
  saveError: DnaApiError | null;
  onToggleKillAll: () => void;
  onToggleChannel: (channel: AssistantChannel) => void;
  onUpdatePersona: (key: "warmth" | "humor" | "directness", value: number) => void;
  onUpdateField: (
    patch: Partial<
      Pick<
        AssistantSettings,
        | "quiet_hours_start"
        | "quiet_hours_end"
        | "daily_nudge_cap"
        | "assistant_name"
        | "assistant_gender"
        | "research_interval_hours"
        | "morning_briefing_time"
        | "night_wrap_time"
        | "websites"
      >
    >,
  ) => void;
  onToggleWatcher: (key: "markets" | "plans_weather" | "research_radar") => void;
  onResearchComplete?: () => void;
}) {
  const [researchTpl, setResearchTpl] = useState<ResearchTemplateState | null>(null);
  const [runningRadar, setRunningRadar] = useState(false);
  const [radarNote, setRadarNote] = useState<string | null>(null);
  const [websitesDraft, setWebsitesDraft] = useState((settings.websites ?? []).join(", "));

  useEffect(() => {
    setWebsitesDraft((settings.websites ?? []).join(", "));
  }, [settings.websites]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchResearchTemplate(controller.signal).then((res) => {
      if (!controller.signal.aborted && res.ok) setResearchTpl(res.data);
    });
    return () => controller.abort();
  }, []);

  const handleRunRadar = async () => {
    setRunningRadar(true);
    setRadarNote(null);
    const res = await runResearchTemplateNow();
    setRunningRadar(false);
    if (res.ok) {
      setResearchTpl(res.data.template);
      setRadarNote(
        res.data.cards_created > 0
          ? `Found ${res.data.cards_created} new radar update(s).`
          : "Radar checked — no brand-new changes yet.",
      );
      onResearchComplete?.();
    } else {
      setRadarNote("Research radar offline.");
    }
  };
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

      <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-2 rounded-md border border-stroke bg-content/5 p-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-content/55">
            Assistant identity &amp; schedule
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            <div className="flex flex-col gap-0.5 text-content/70">
              <span>Assistant name</span>
              <div
                data-assistant-settings-name
                className="rounded border border-stroke bg-content/5 px-1.5 py-0.5 text-[11.5px] font-medium text-content"
                title="Change assistant name and wake-word pronunciations on the DNA page"
              >
                {settings.assistant_name?.trim() || "Uma"}
              </div>
              <span className="text-[10px] text-content/45">
                Rename &amp; pronunciations in DNA
              </span>
            </div>
            <label className="flex flex-col gap-0.5 text-content/70">
              <span>Gender (AI DNA)</span>
              <select
                data-assistant-settings-gender
                value={settings.assistant_gender ?? "neutral"}
                onChange={(e) => onUpdateField({ assistant_gender: e.target.value })}
                className="rounded border border-stroke bg-content/5 px-1.5 py-0.5 text-[11.5px] text-content"
              >
                {ASSISTANT_GENDER_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5 text-content/70">
              <span>Research &amp; alert interval</span>
              <select
                data-assistant-research-interval
                value={settings.research_interval_hours ?? 4}
                onChange={(e) => onUpdateField({ research_interval_hours: Number(e.target.value) })}
                className="rounded border border-stroke bg-content/5 px-1.5 py-0.5 text-[11.5px] text-content"
              >
                {RESEARCH_INTERVAL_OPTIONS.map((hrs) => (
                  <option key={hrs} value={hrs}>
                    Every {hrs}h{hrs === 4 ? " (Default)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5 text-content/70">
              <span>Morning briefing (auto-learned)</span>
              <input
                type="text"
                data-assistant-morning-time
                value={settings.morning_briefing_time ?? "08:00"}
                onChange={(e) => onUpdateField({ morning_briefing_time: e.target.value })}
                className="rounded border border-stroke bg-content/5 px-1.5 py-0.5 font-mono text-[11.5px] text-content"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-content/70">
              <span>Night wrap-up</span>
              <input
                type="text"
                data-assistant-night-time
                value={settings.night_wrap_time ?? "21:00"}
                onChange={(e) => onUpdateField({ night_wrap_time: e.target.value })}
                className="rounded border border-stroke bg-content/5 px-1.5 py-0.5 font-mono text-[11.5px] text-content"
              />
            </label>
          </div>
          <label className="flex flex-col gap-0.5 text-[11px] text-content/70">
            <span>Websites to watch (SEO &amp; company social suggestions)</span>
            <input
              type="text"
              data-assistant-websites
              placeholder="incord.ai, trendkia.com"
              value={websitesDraft}
              onChange={(e) => setWebsitesDraft(e.target.value)}
              onBlur={() => {
                const parsed = websitesDraft
                  .split(/[,\n]+/)
                  .map((s) => s.trim())
                  .filter(Boolean);
                onUpdateField({ websites: parsed });
              }}
              className="rounded border border-stroke bg-content/5 px-1.5 py-0.5 text-[11.5px] text-content"
            />
          </label>
        </div>

        <div className="space-y-1.5 rounded-md border border-stroke bg-content/5 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-content/55">
              Auto Research Template ({researchTpl?.items.length ?? 0})
            </span>
            <button
              type="button"
              data-assistant-run-radar
              disabled={runningRadar}
              onClick={() => void handleRunRadar()}
              className="inline-flex items-center gap-1 rounded border border-stroke bg-content/5 px-2 py-0.5 text-[10.5px] text-content/75 hover:bg-content/10 hover:text-content disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${runningRadar ? "animate-spin" : ""}`} aria-hidden="true" />
              <span>{runningRadar ? "Checking…" : "Run now"}</span>
            </button>
          </div>
          {researchTpl && researchTpl.items.length > 0 ? (
            <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto pt-0.5">
              {researchTpl.items.slice(0, 12).map((item) => (
                <span
                  key={item.id}
                  title={item.last_finding ?? item.query}
                  className="inline-flex items-center rounded border border-stroke/80 bg-content/[0.04] px-1.5 py-0.5 text-[10.5px] text-content/80"
                >
                  {item.topic}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-content/55">
              Automatically built from your DNA interests, developer stack, websites, and Reddit communities you mention in Chat.
            </p>
          )}
          {radarNote ? <p className="text-[10.5px] text-accent">{radarNote}</p> : null}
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
 * Compact top bar for the standalone personal Chat window:
 * - Autonomous Assistant status pill (`Autonomous · Auto-routing`) + active focus badge
 * - "Sync Watch & DNA" button calling Inagent `/v1/personal/collect/run` + feed refresh
 * - Kill Switch pill badge when `kill_all` is ON
 * - Proactive Alerts pill + dismissible alert strip with "Check Now"
 * - Collapsible inline Guard Controls drawer
 */
export function AssistantModeBar({
  mode = "assistant",
  activeFocus,
  onSettingsChange,
  onSyncComplete,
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

  // Silent background Watch & DNA heartbeat (no manual Sync button needed).
  useEffect(() => {
    const timer = window.setInterval(() => {
      void triggerWatchCollect({ source: "watchman_heartbeat" }).then((res) => {
        if (res.ok && res.data.cards_created > 0) onSyncComplete?.();
      });
    }, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [onSyncComplete]);

  const visibleAlerts = useMemo(
    () => alerts.filter((a) => !dismissedIds.includes(a.id)),
    [alerts, dismissedIds],
  );

  const focusBadge = useMemo(
    () => assistantFocusLabel(mode, activeFocus),
    [mode, activeFocus],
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
    (
      patch: Partial<
        Pick<
          AssistantSettings,
          | "quiet_hours_start"
          | "quiet_hours_end"
          | "daily_nudge_cap"
          | "assistant_name"
          | "assistant_gender"
          | "research_interval_hours"
          | "morning_briefing_time"
          | "night_wrap_time"
          | "websites"
        >
      >,
    ) => {
      void persistSettings({ ...settings, ...patch });
    },
    [persistSettings, settings],
  );

  const handleToggleWatcher = useCallback(
    (key: "markets" | "plans_weather" | "research_radar") => {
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
        <div className="flex flex-wrap items-center gap-1.5">
          <div
            data-assistant-autonomous-pill
            className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-[11.5px] font-medium text-accent"
          >
            <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Autonomous · Auto-routing</span>
          </div>

          {focusBadge ? (
            <span
              data-assistant-focus-badge
              className="inline-flex items-center rounded-full border border-stroke bg-content/5 px-2 py-0.5 text-[11px] font-medium text-content/75"
            >
              {focusBadge}
            </span>
          ) : null}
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

/**
 * Compact Controls & Alerts icon buttons placed inside the Chat input toolbar
 * (right after the upload/`+` icon), paired with a smooth slide-in panel above
 * the composer. Watch & DNA sync runs automatically on background heartbeat with
 * zero manual sync button or top-bar clutter.
 */
export function useAssistantComposerControls({
  enabled,
  onSettingsChange,
  onSyncComplete,
  initialSettings,
}: {
  enabled: boolean;
  onSettingsChange?: (settings: AssistantSettings) => void;
  onSyncComplete?: () => void;
  initialSettings?: AssistantSettings;
}): {
  toolbarIcons: ReactNode;
  slideInPanel: ReactNode;
} {
  const [settings, setSettings] = useState<AssistantSettings>(
    initialSettings ?? DEFAULT_ASSISTANT_SETTINGS,
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<DnaApiError | null>(null);
  const [activePanel, setActivePanel] = useState<"controls" | "alerts" | "growth" | null>(null);
  const [alerts, setAlerts] = useState<WatchAlert[]>([]);
  const [checkingAlerts, setCheckingAlerts] = useState(false);
  const [alertsError, setAlertsError] = useState<DnaApiError | null>(null);
  const [alertsNotice, setAlertsNotice] = useState<string | null>(null);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void fetchAssistantSettings(controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok) return;
      setSettings(res.data);
      onSettingsChange?.(res.data);
    });
    void fetchWatcherAlerts(20, controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok) return;
      setAlerts(res.data.alerts);
    });
    return () => controller.abort();
  }, [enabled, onSettingsChange]);

  // Automatic background heartbeat for Watch & DNA — never asks the user to click Sync manually.
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => {
      void triggerWatchCollect({ source: "watchman_heartbeat" }).then((res) => {
        if (res.ok && res.data.cards_created > 0) onSyncComplete?.();
      });
    }, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [enabled, onSyncComplete]);

  // Close open Alerts/Controls panel cleanly on Escape without disturbing the input box.
  useEffect(() => {
    if (!activePanel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setActivePanel(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activePanel]);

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
    (
      patch: Partial<
        Pick<
          AssistantSettings,
          | "quiet_hours_start"
          | "quiet_hours_end"
          | "daily_nudge_cap"
          | "assistant_name"
          | "assistant_gender"
          | "research_interval_hours"
          | "morning_briefing_time"
          | "night_wrap_time"
          | "websites"
        >
      >,
    ) => {
      void persistSettings({ ...settings, ...patch });
    },
    [persistSettings, settings],
  );

  const handleToggleWatcher = useCallback(
    (key: "markets" | "plans_weather" | "research_radar") => {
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
    setActivePanel("alerts");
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

  if (!enabled) {
    return { toolbarIcons: null, slideInPanel: null };
  }

  const controlsOpen = activePanel === "controls";
  const alertsOpen = activePanel === "alerts";
  const growthOpen = activePanel === "growth";

  const toolbarIcons = (
    <div data-assistant-composer-icons className="inline-flex items-center gap-0.5">
      <button
        type="button"
        data-assistant-settings-toggle
        aria-expanded={controlsOpen}
        aria-label={settings.kill_all ? "Assistant controls (actions paused)" : "Assistant controls"}
        title={settings.kill_all ? "Controls · Actions paused" : "Assistant controls"}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setActivePanel((prev) => (prev === "controls" ? null : "controls"))}
        className={`relative inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
          controlsOpen
            ? "bg-accent/15 text-accent"
            : settings.kill_all
              ? "text-amber-400 hover:bg-content/10"
              : "text-content/55 hover:bg-content/8 hover:text-content"
        }`}
      >
        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        {settings.kill_all ? (
          <span
            data-assistant-kill-badge
            className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-amber-400"
            aria-hidden="true"
          />
        ) : null}
      </button>

      <button
        type="button"
        data-assistant-alerts-toggle
        aria-expanded={alertsOpen}
        aria-label={visibleAlerts.length > 0 ? `Proactive alerts (${visibleAlerts.length})` : "Proactive alerts"}
        title={visibleAlerts.length > 0 ? `Alerts (${visibleAlerts.length})` : "Proactive alerts"}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setActivePanel((prev) => (prev === "alerts" ? null : "alerts"))}
        className={`relative inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
          alertsOpen
            ? "bg-accent/15 text-accent"
            : visibleAlerts.length > 0
              ? "text-accent hover:bg-accent/10"
              : "text-content/55 hover:bg-content/8 hover:text-content"
        }`}
      >
        <Bell className="h-3.5 w-3.5" aria-hidden="true" />
        {visibleAlerts.length > 0 ? (
          <span className="absolute -right-0.5 -top-0.5 inline-flex min-w-[13px] items-center justify-center rounded-full bg-accent px-0.5 text-[9px] font-semibold leading-[13px] text-white tabular-nums">
            {visibleAlerts.length > 9 ? "9+" : visibleAlerts.length}
          </span>
        ) : null}
      </button>

      <button
        type="button"
        data-assistant-growth-toggle
        aria-expanded={growthOpen}
        aria-label="Social growth copilot"
        title="Social Growth · Trends, #hashtags, post deltas & schedule"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setActivePanel((prev) => (prev === "growth" ? null : "growth"))}
        className={`relative inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
          growthOpen
            ? "bg-accent/15 text-accent"
            : "text-content/55 hover:bg-content/8 hover:text-content"
        }`}
      >
        <ChartBreakoutSquare className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );

  const slideInPanel = activePanel ? (
    <div
      data-assistant-slide-panel={activePanel}
      className="flex max-h-full min-h-0 flex-col overflow-hidden rounded-lg border border-stroke bg-surface/95 shadow-xl backdrop-blur-md transition-all duration-200 ease-out"
    >
      {alertsOpen ? (
        <ProactiveAlertsStrip
          alerts={visibleAlerts}
          checking={checkingAlerts}
          notice={alertsNotice}
          error={alertsError}
          onCheckNow={() => void handleCheckNow()}
          onDismiss={handleDismissAlert}
          onClose={() => setActivePanel(null)}
        />
      ) : null}
      {controlsOpen ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between border-b border-stroke/60 px-3 py-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-content/70">
              <SlidersHorizontal className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>Assistant Controls</span>
            </div>
            <button
              type="button"
              aria-label="Close assistant controls"
              onClick={() => setActivePanel(null)}
              className="rounded p-0.5 text-content/45 hover:bg-content/10 hover:text-content"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <AssistantSettingsDrawer
              settings={settings}
              saving={saving}
              saveError={saveError}
              onToggleKillAll={handleToggleKillAll}
              onToggleChannel={handleToggleChannel}
              onUpdatePersona={handleUpdatePersona}
              onUpdateField={handleUpdateField}
              onToggleWatcher={handleToggleWatcher}
              onResearchComplete={onSyncComplete}
            />
          </div>
        </div>
      ) : null}
      {growthOpen ? (
        <SocialGrowthPanel
          onClose={() => setActivePanel(null)}
          onSyncComplete={onSyncComplete}
        />
      ) : null}
    </div>
  ) : null;

  return { toolbarIcons, slideInPanel };
}
