// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { openLink } from "../../browser/model/openLink";
import {
  ChartBreakoutSquare,
  Clock,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "../../../shared/ui/icons";
import {
  cancelScheduledSocialPost,
  draftSocialAction,
  fetchSocialGrowthSnapshot,
  flushScheduledSocialPosts,
  refreshSocialGrowthSnapshot,
  scheduleSocialPost,
  updateSocialGrowthConfig,
  type CrossPlatformOwnPost,
  type DailyActivityCell,
  type MultiPlatformDraft,
  type ScheduledSocialPost,
  type SocialGrowthSnapshot,
  type XGrowthConfig,
  type XGrowthSnapshot,
} from "../model/inagentClient";

type GrowthTab = "pulse" | "posts" | "engage" | "schedule";

export interface SocialGrowthPanelProps {
  onClose: () => void;
  onSyncComplete?: () => void;
}

const HEATMAP_COLORS: readonly string[] = [
  "bg-content/10",
  "bg-emerald-500/30",
  "bg-emerald-500/55",
  "bg-emerald-500/80",
  "bg-emerald-400",
];

function platformBadgeClass(platform: string): string {
  switch (platform.toLowerCase()) {
    case "x":
      return "border-sky-500/35 bg-sky-500/10 text-sky-300";
    case "reddit":
      return "border-orange-500/35 bg-orange-500/10 text-orange-300";
    case "linkedin":
      return "border-blue-500/35 bg-blue-500/10 text-blue-300";
    case "youtube":
      return "border-rose-500/35 bg-rose-500/10 text-rose-300";
    case "hackernews":
      return "border-amber-500/35 bg-amber-500/10 text-amber-300";
    default:
      return "border-stroke bg-content/5 text-content/75";
  }
}

function formatScheduledTime(unixSecs: number): string {
  try {
    return new Date(unixSecs * 1000).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(unixSecs);
  }
}

function splitCsv(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Cross-Platform Social Media Growth Copilot panel (X, Reddit, LinkedIn, YouTube, HN).
 * Renders inside ChatPage's bounded `data-chat-assistant-overlay` with sticky header and
 * internal scroll so it never crowds or covers the bottom composer input.
 */
export function SocialGrowthPanel({ onClose, onSyncComplete }: SocialGrowthPanelProps) {
  const [tab, setTab] = useState<GrowthTab>("pulse");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [config, setConfig] = useState<XGrowthConfig | null>(null);
  const [xGrowth, setXGrowth] = useState<XGrowthSnapshot | null>(null);
  const [socialGrowth, setSocialGrowth] = useState<SocialGrowthSnapshot | null>(null);

  // Schedule composer form state
  const [schedPlatform, setSchedPlatform] = useState<"x" | "linkedin" | "reddit" | "youtube">("x");
  const [schedBody, setSchedBody] = useState("");
  const [schedCommunity, setSchedCommunity] = useState("");
  const [schedOffsetHours, setSchedOffsetHours] = useState<number>(2);
  const [scheduling, setScheduling] = useState(false);

  // Watch Rules & Handles form state
  const [nicheInput, setNicheInput] = useState("");
  const [monitoredInput, setMonitoredInput] = useState("");
  const [criteriaInput, setCriteriaInput] = useState("");
  const [redditUserInput, setRedditUserInput] = useState("");
  const [ytChannelInput, setYtChannelInput] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);

  const hydrateConfigInputs = useCallback((cfg: XGrowthConfig | null | undefined) => {
    if (!cfg) return;
    setConfig(cfg);
    setNicheInput((cfg.niche_topics ?? []).join(", "));
    setMonitoredInput((cfg.monitored_accounts ?? []).join(", "));
    setCriteriaInput((cfg.semantic_criteria ?? []).join("\n"));
    setRedditUserInput(cfg.reddit_username ?? "");
    setYtChannelInput(cfg.youtube_channel ?? "");
  }, []);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchSocialGrowthSnapshot();
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    hydrateConfigInputs(res.data.config);
    setXGrowth(res.data.x_growth);
    setSocialGrowth(res.data.social_growth);
  }, [hydrateConfigInputs]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    setNotice(null);
    const res = await refreshSocialGrowthSnapshot();
    setRefreshing(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSocialGrowth(res.data.social_growth);
    setNotice("Refreshed live niche trends, hashtags, and own-post deltas across all platforms.");
    void loadSnapshot();
    onSyncComplete?.();
  }, [loadSnapshot, onSyncComplete]);

  const handleQueueDraft = useCallback(
    async (draft: MultiPlatformDraft) => {
      setError(null);
      setNotice(null);
      const platform =
        draft.platform === "x" ||
        draft.platform === "linkedin" ||
        draft.platform === "reddit" ||
        draft.platform === "github"
          ? draft.platform
          : "x";
      const res = await draftSocialAction({
        platform,
        owner_prompt: `Growth draft (${draft.style}) for ${draft.hook_topic}`,
        draft_text: draft.draft_text,
        is_reply: Boolean(draft.target_url),
        ...(draft.target_community ? { target: draft.target_community } : {}),
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setNotice(`Queued ${draft.platform.toUpperCase()} approval card in your Daily Chat feed.`);
      onSyncComplete?.();
    },
    [onSyncComplete],
  );

  const handleQuickScheduleDraft = useCallback(
    async (draft: MultiPlatformDraft, hoursFromNow = 2) => {
      setError(null);
      setNotice(null);
      const scheduledAt = Math.floor(Date.now() / 1000) + hoursFromNow * 3600;
      const res = await scheduleSocialPost({
        platform: draft.platform,
        body: draft.draft_text,
        scheduled_at_unix: scheduledAt,
        ...(draft.target_community ? { target_community: draft.target_community } : {}),
        approved: true,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setNotice(
        `Scheduled ${draft.platform.toUpperCase()} post for ${formatScheduledTime(res.data.scheduled_at_unix)}${res.data.assisted_submit_required ? " (assisted human submit)" : ""}.`,
      );
      void loadSnapshot();
    },
    [loadSnapshot],
  );

  const handleCreateSchedule = useCallback(async () => {
    const clean = schedBody.trim();
    if (!clean) return;
    setScheduling(true);
    setError(null);
    setNotice(null);
    const scheduledAt = Math.floor(Date.now() / 1000) + Math.max(1, schedOffsetHours) * 3600;
    const res = await scheduleSocialPost({
      platform: schedPlatform,
      body: clean,
      scheduled_at_unix: scheduledAt,
      ...(schedCommunity.trim() ? { target_community: schedCommunity.trim() } : {}),
      approved: true,
    });
    setScheduling(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSchedBody("");
    setSchedCommunity("");
    setNotice(`Scheduled ${res.data.platform.toUpperCase()} post for ${formatScheduledTime(res.data.scheduled_at_unix)}.`);
    void loadSnapshot();
  }, [loadSnapshot, schedBody, schedCommunity, schedOffsetHours, schedPlatform]);

  const handleCancelScheduled = useCallback(
    async (id: string) => {
      setError(null);
      const res = await cancelScheduledSocialPost(id);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setNotice("Cancelled scheduled post.");
      void loadSnapshot();
    },
    [loadSnapshot],
  );

  const handleFlushDue = useCallback(async () => {
    setError(null);
    const res = await flushScheduledSocialPosts();
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice(
      res.data.processed_count > 0
        ? `Flushed ${res.data.processed_count} due scheduled post(s).`
        : "No scheduled posts are due yet.",
    );
    void loadSnapshot();
    onSyncComplete?.();
  }, [loadSnapshot, onSyncComplete]);

  const handleSaveConfig = useCallback(async () => {
    setSavingConfig(true);
    setError(null);
    setNotice(null);
    const res = await updateSocialGrowthConfig({
      niche_topics: splitCsv(nicheInput),
      monitored_accounts: splitCsv(monitoredInput),
      semantic_criteria: criteriaInput
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
      reddit_username: redditUserInput.trim(),
      youtube_channel: ytChannelInput.trim(),
    });
    setSavingConfig(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    hydrateConfigInputs(res.data);
    setNotice("Saved Social Growth niche topics, handles & semantic watch rules.");
  }, [criteriaInput, hydrateConfigInputs, monitoredInput, nicheInput, redditUserInput, ytChannelInput]);

  const heatmap: DailyActivityCell[] = socialGrowth?.activity_heatmap ?? [];
  const ownPosts: CrossPlatformOwnPost[] = socialGrowth?.own_posts ?? [];
  const scheduledPosts: ScheduledSocialPost[] = socialGrowth?.scheduled_posts ?? [];
  const hashtags = xGrowth?.trending_hashtags ?? [];
  const crossTrends = socialGrowth?.cross_platform_trends ?? [];
  const opportunities = socialGrowth?.opportunities ?? [];
  const drafts = socialGrowth?.cross_platform_drafts ?? [];

  return (
    <div data-social-growth-panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Sticky Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-stroke/60 px-3 py-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-content/75">
          <ChartBreakoutSquare className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <span>Social Growth Copilot</span>
          <span className="rounded bg-content/8 px-1.5 py-0.5 text-[9px] font-medium normal-case text-content/60">
            X · Reddit · LinkedIn · YouTube · HN
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-social-growth-refresh
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium text-content/75 transition hover:bg-content/10 hover:text-content disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
          </button>
          <button
            type="button"
            aria-label="Close social growth panel"
            onClick={onClose}
            className="rounded p-0.5 text-content/45 hover:bg-content/10 hover:text-content"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Tab Bar */}
      <div className="flex shrink-0 items-center gap-1 border-b border-stroke/50 px-3 py-1 text-[11px]">
        {(
          [
            ["pulse", "Pulse & Trends"],
            ["posts", `My Posts (${ownPosts.length})`],
            ["engage", `Engage & Drafts (${drafts.length})`],
            ["schedule", `Schedule & Rules (${scheduledPosts.filter((p) => p.status === "scheduled").length})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            data-social-growth-tab={id}
            onClick={() => setTab(id)}
            className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
              tab === id
                ? "bg-accent/15 text-accent"
                : "text-content/60 hover:bg-content/8 hover:text-content"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3 text-xs text-content">
        {error ? (
          <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
            {error}
          </div>
        ) : null}
        {notice ? (
          <div className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-200">
            {notice}
          </div>
        ) : null}

        {loading && !socialGrowth ? (
          <div className="py-6 text-center text-[11px] text-content/55">
            Loading cross-platform social growth signals…
          </div>
        ) : null}

        {tab === "pulse" && socialGrowth ? (
          <div className="space-y-3">
            {/* 28-Day Cross-Platform Posting Streak Heatmap */}
            <div className="rounded-md border border-stroke/70 bg-content/[0.03] p-2.5">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-content/85">
                  28-Day Cross-Platform Posting Streak
                </span>
                <div className="flex items-center gap-2 text-[10px] text-content/65">
                  <span>
                    Current: <strong className="text-emerald-300">{socialGrowth.current_streak_days ?? 0}d</strong>
                  </span>
                  <span>
                    Best: <strong className="text-content/90">{socialGrowth.longest_streak_days ?? 0}d</strong>
                  </span>
                </div>
              </div>
              <div
                data-social-growth-heatmap
                className="grid grid-cols-7 gap-1 sm:grid-cols-14 md:grid-cols-28"
                aria-label="28-day posting streak heatmap"
              >
                {heatmap.map((cell) => (
                  <div
                    key={cell.date}
                    title={`${cell.date}: ${cell.total_posts} post(s), ${cell.total_engagement} engagement`}
                    className={`h-3.5 w-full rounded-[3px] ${HEATMAP_COLORS[Math.min(4, Math.max(0, cell.level))]}`}
                  />
                ))}
              </div>
            </div>

            {/* Trending Niche #Hashtags */}
            {hashtags.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-content/80">Trending Niche #Hashtags</div>
                <div className="flex flex-wrap gap-1.5">
                  {hashtags.slice(0, 10).map((ht) => (
                    <span
                      key={ht.tag}
                      title={ht.sample_topic}
                      className="inline-flex items-center gap-1 rounded-md border border-stroke/80 bg-content/5 px-2 py-0.5 text-[11px]"
                    >
                      <span className="font-medium text-accent">{ht.tag}</span>
                      {ht.is_new ? (
                        <span className="rounded bg-emerald-500/20 px-1 text-[9px] font-semibold text-emerald-300">
                          NEW
                        </span>
                      ) : null}
                      <span className="text-[10px] text-content/50">{ht.mentions}x</span>
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Cross-Platform Converging Trends */}
            {crossTrends.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-content/80">
                  Cross-Platform Converging Waves
                </div>
                <div className="space-y-1">
                  {crossTrends.slice(0, 5).map((tr) => (
                    <div
                      key={tr.topic}
                      className="rounded-md border border-stroke/60 bg-content/[0.02] px-2.5 py-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-content/90">{tr.topic}</span>
                        <div className="flex items-center gap-1">
                          {tr.platforms.map((p) => (
                            <span
                              key={p}
                              className={`rounded border px-1.5 py-0.5 text-[9px] uppercase ${platformBadgeClass(p)}`}
                            >
                              {p}
                            </span>
                          ))}
                        </div>
                      </div>
                      <p className="mt-0.5 text-[11px] text-content/65">{tr.why_trending}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Unified Growth Playbook */}
            {socialGrowth.growth_playbook.length > 0 ? (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-content/80">What More You Need Today</div>
                <ul className="space-y-1 text-[11px] text-content/75">
                  {socialGrowth.growth_playbook.slice(0, 5).map((step, i) => (
                    <li key={i} className="rounded border border-stroke/50 bg-content/[0.02] px-2.5 py-1.5">
                      {step}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === "posts" && socialGrowth ? (
          <div className="space-y-3">
            {(socialGrowth.own_post_changes ?? []).length > 0 ? (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-emerald-300">
                  What Happened to Your Posts Since Last Check
                </div>
                {(socialGrowth.own_post_changes ?? []).slice(0, 6).map((ch, idx) => (
                  <div
                    key={idx}
                    className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-100"
                  >
                    {ch}
                  </div>
                ))}
              </div>
            ) : null}

            {ownPosts.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-content/80">
                  Your Tracked Posts Across Platforms
                </div>
                {ownPosts.map((p) => (
                  <div
                    key={`${p.platform}:${p.id}`}
                    className="rounded-md border border-stroke/65 bg-content/[0.02] p-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${platformBadgeClass(p.platform)}`}
                        >
                          {p.platform}
                        </span>
                        {p.community ? (
                          <span className="text-[10px] text-content/55">{p.community}</span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2 text-[10px] text-content/70 tabular-nums">
                        <span>
                          {p.likes_or_score} likes/score
                          {p.delta_likes_or_score > 0 ? (
                            <strong className="ml-0.5 text-emerald-300">+{p.delta_likes_or_score}</strong>
                          ) : null}
                        </span>
                        <span>
                          {p.comments_or_replies} replies
                          {p.delta_comments_or_replies > 0 ? (
                            <strong className="ml-0.5 text-emerald-300">+{p.delta_comments_or_replies}</strong>
                          ) : null}
                        </span>
                        {p.views != null ? <span>{p.views.toLocaleString()} views</span> : null}
                      </div>
                    </div>
                    <p className="mt-1 text-[11px] text-content/90">{p.title}</p>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-content/60">
                      <span>{p.status_note}</span>
                      {p.url ? (
                        <a
                          href={p.url}
                          onClick={(event) => {
                            event.preventDefault();
                            void openLink(p.url);
                          }}
                          className="text-accent hover:underline"
                        >
                          Open
                        </a>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-md border border-stroke/60 bg-content/[0.02] p-3 text-[11px] text-content/65">
                No tracked own posts yet. Connect X in Settings → Connectors, or add your Reddit username and
                YouTube channel in the <strong>Schedule &amp; Rules</strong> tab to track post deltas automatically.
              </div>
            )}
          </div>
        ) : null}

        {tab === "engage" && socialGrowth ? (
          <div className="space-y-3">
            {/* Multi-Platform Repurposed Drafts */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-content/85">
                <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>Ready-to-Post Visibility Drafts (Policy-Checked · Draft-First)</span>
              </div>
              {drafts.map((d, idx) => (
                <div
                  key={`${d.platform}-${d.style}-${idx}`}
                  className="rounded-md border border-stroke/70 bg-content/[0.02] p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${platformBadgeClass(d.platform)}`}
                      >
                        {d.platform}
                      </span>
                      <span className="text-[10px] font-medium text-content/75">{d.style}</span>
                      <span className="text-[10px] text-content/45">{d.char_count} chars</span>
                      {d.assisted_submit_required ? (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] text-amber-300">
                          Assisted submit
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-social-draft-approve={d.platform}
                        onClick={() => void handleQueueDraft(d)}
                        className="rounded border border-accent/40 bg-accent/15 px-2 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/25"
                      >
                        Queue Approval
                      </button>
                      <button
                        type="button"
                        data-social-draft-schedule={d.platform}
                        onClick={() => void handleQuickScheduleDraft(d, 2)}
                        className="rounded border border-stroke bg-content/5 px-2 py-0.5 text-[10px] text-content/75 hover:bg-content/10"
                      >
                        Schedule +2h
                      </button>
                    </div>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed text-content/90">
                    {d.draft_text}
                  </p>
                  <p className="mt-1 text-[10px] text-content/55">{d.why_it_works}</p>
                </div>
              ))}
            </div>

            {/* Reply Opportunity Queue */}
            {opportunities.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-content/80">
                  High-Leverage Conversations to Reply To
                </div>
                {opportunities.slice(0, 8).map((op) => (
                  <div
                    key={op.url}
                    className="rounded-md border border-stroke/60 bg-content/[0.02] p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${platformBadgeClass(op.platform)}`}
                        >
                          {op.platform}
                        </span>
                        <span className="text-[10px] font-medium text-content/75">
                          {op.community_or_handle}
                        </span>
                        <span className="text-[10px] text-emerald-300/85">
                          rel {op.relevance_score}/100
                        </span>
                      </div>
                      <a
                        href={op.url}
                        onClick={(event) => {
                          event.preventDefault();
                          void openLink(op.url);
                        }}
                        className="text-[10px] text-accent hover:underline"
                      >
                        Open thread
                      </a>
                    </div>
                    <p className="mt-1 text-[11px] text-content/90">{op.title}</p>
                    <p className="mt-0.5 text-[10px] text-content/55">{op.why_engage}</p>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === "schedule" ? (
          <div className="space-y-3">
            {/* Schedule New Post */}
            <div className="space-y-2 rounded-md border border-stroke/70 bg-content/[0.02] p-2.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1 text-[11px] font-semibold text-content/85">
                  <Clock className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  <span>Schedule Post (Policy-Checked · 30s Undo)</span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleFlushDue()}
                  className="rounded border border-stroke px-2 py-0.5 text-[10px] text-content/70 hover:bg-content/10"
                >
                  Flush Due Now
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Schedule platform"
                  value={schedPlatform}
                  onChange={(e) => setSchedPlatform(e.target.value as typeof schedPlatform)}
                  className="rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
                >
                  <option value="x">X (Twitter)</option>
                  <option value="linkedin">LinkedIn (Assisted)</option>
                  <option value="reddit">Reddit</option>
                  <option value="youtube">YouTube (Assisted)</option>
                </select>
                <select
                  aria-label="Schedule delay"
                  value={schedOffsetHours}
                  onChange={(e) => setSchedOffsetHours(Number(e.target.value))}
                  className="rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
                >
                  <option value={1}>In 1 hour</option>
                  <option value={2}>In 2 hours</option>
                  <option value={4}>In 4 hours</option>
                  <option value={8}>In 8 hours</option>
                  <option value={24}>Tomorrow (+24h)</option>
                </select>
                {schedPlatform === "reddit" ? (
                  <input
                    type="text"
                    placeholder="r/subreddit"
                    value={schedCommunity}
                    onChange={(e) => setSchedCommunity(e.target.value)}
                    className="rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
                  />
                ) : null}
              </div>
              <textarea
                rows={3}
                placeholder="Write a post to schedule (max 280 chars & 2 hashtags on X)…"
                value={schedBody}
                onChange={(e) => setSchedBody(e.target.value)}
                className="w-full rounded border border-stroke bg-surface p-2 text-[11px] text-content placeholder:text-content/40"
              />
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-content/50">
                  {schedBody.length} chars · LinkedIn &amp; YouTube always stay assisted-manual.
                </span>
                <button
                  type="button"
                  data-social-schedule-submit
                  disabled={scheduling || !schedBody.trim()}
                  onClick={() => void handleCreateSchedule()}
                  className="rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-45"
                >
                  {scheduling ? "Scheduling…" : "Add to Queue"}
                </button>
              </div>
            </div>

            {/* Queued Posts */}
            {scheduledPosts.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-content/80">Scheduled Queue</div>
                {scheduledPosts.map((sp) => (
                  <div
                    key={sp.id}
                    className="flex items-start justify-between gap-2 rounded-md border border-stroke/60 bg-content/[0.02] p-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${platformBadgeClass(sp.platform)}`}
                        >
                          {sp.platform}
                        </span>
                        <span className="text-[10px] text-content/65">
                          {formatScheduledTime(sp.scheduled_at_unix)}
                        </span>
                        <span className="rounded bg-content/10 px-1.5 py-0.5 text-[9px] text-content/75">
                          {sp.status}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-content/90">{sp.body}</p>
                      {sp.note ? <p className="mt-0.5 text-[10px] text-content/50">{sp.note}</p> : null}
                    </div>
                    {sp.status === "scheduled" ? (
                      <button
                        type="button"
                        aria-label={`Cancel scheduled post ${sp.id}`}
                        onClick={() => void handleCancelScheduled(sp.id)}
                        className="rounded p-1 text-content/50 hover:bg-rose-500/15 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {/* Niche Topics, Handles & OpenMagpie Semantic Watch Rules */}
            <div className="space-y-2 rounded-md border border-stroke/70 bg-content/[0.02] p-2.5">
              <div className="text-[11px] font-semibold text-content/85">
                Watch Rules, Niche Topics &amp; Own Handles
              </div>
              <label className="block space-y-1">
                <span className="text-[10px] text-content/65">Niche Topics (comma-separated)</span>
                <input
                  type="text"
                  value={nicheInput}
                  onChange={(e) => setNicheInput(e.target.value)}
                  placeholder="AI agents, Rust, local-first AI, developer tools"
                  className="w-full rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[10px] text-content/65">Monitored X Accounts (comma-separated)</span>
                <input
                  type="text"
                  value={monitoredInput}
                  onChange={(e) => setMonitoredInput(e.target.value)}
                  placeholder="karpathy, levelsio, swyx"
                  className="w-full rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
                />
              </label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-[10px] text-content/65">Your Reddit Username (own-post tracking)</span>
                  <input
                    type="text"
                    value={redditUserInput}
                    onChange={(e) => setRedditUserInput(e.target.value)}
                    placeholder="u/your_username"
                    className="w-full rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] text-content/65">Your YouTube Channel (own-video tracking)</span>
                  <input
                    type="text"
                    value={ytChannelInput}
                    onChange={(e) => setYtChannelInput(e.target.value)}
                    placeholder="@incordai"
                    className="w-full rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[10px] text-content/65">
                  Semantic Watch Criteria (one plain-English intent per line)
                </span>
                <textarea
                  rows={2}
                  value={criteriaInput}
                  onChange={(e) => setCriteriaInput(e.target.value)}
                  placeholder="developers looking for local-first AI coding memory or multi-agent tools"
                  className="w-full rounded border border-stroke bg-surface p-2 text-[11px] text-content"
                />
              </label>
              <div className="flex justify-end">
                <button
                  type="button"
                  data-social-config-save
                  disabled={savingConfig}
                  onClick={() => void handleSaveConfig()}
                  className="rounded border border-accent/40 bg-accent/15 px-3 py-1 text-[11px] font-medium text-accent hover:bg-accent/25 disabled:opacity-50"
                >
                  {savingConfig ? "Saving…" : "Save Watch Rules"}
                </button>
              </div>
              {config ? (
                <div className="text-[10px] text-content/45">
                  Sweep cadence: every {Math.round((config.interval_secs || 14400) / 3600)}h · Location WOEID:{" "}
                  {config.location_woeid}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
