// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight, Clock, Link2, Sparkles, Trash2 } from "../../../shared/ui/icons";
import {
  fetchSocialBestTimes,
  updateScheduledSocialPost,
  type BestTimeSlot,
  type ScheduledSocialPost,
} from "../model/inagentClient";

type CalendarViewMode = "week" | "month" | "queue";

function platformChipStyle(platform: string): string {
  switch (platform.toLowerCase()) {
    case "x":
      return "border-sky-500/40 bg-sky-500/15 text-sky-300";
    case "linkedin":
      return "border-blue-500/40 bg-blue-500/15 text-blue-300";
    case "instagram":
      return "border-pink-500/40 bg-pink-500/15 text-pink-300";
    case "tiktok":
      return "border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300";
    case "reddit":
      return "border-orange-500/40 bg-orange-500/15 text-orange-300";
    case "youtube":
      return "border-rose-500/40 bg-rose-500/15 text-rose-300";
    default:
      return "border-stroke bg-content/8 text-content/75";
  }
}

function toLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toLocalDateTimeInput(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtLocalTime(unixSecs: number, tz: string): string {
  try {
    return new Date(unixSecs * 1000).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: tz,
    });
  } catch {
    return new Date(unixSecs * 1000).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
}

function fmtLocalDateTime(unixSecs: number, tz: string): string {
  try {
    return new Date(unixSecs * 1000).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: tz,
    });
  } catch {
    return new Date(unixSecs * 1000).toLocaleString();
  }
}

export interface SocialScheduleCalendarProps {
  posts: ScheduledSocialPost[];
  onSchedule: (req: {
    platform: string;
    body: string;
    scheduled_at_unix: number;
    target_community?: string;
    media_url?: string;
    timezone?: string;
    slot_reason?: string;
  }) => Promise<boolean>;
  onCancel: (id: string) => Promise<void>;
  onFlushDue: () => Promise<void>;
  onReload: () => Promise<void>;
}

/**
 * Postiz-inspired Multi-View Scheduled Posts Calendar (Week · Month · Queue)
 * with User Timezone awareness, Peak-View / Best-Time slot recommendations,
 * and Video/Post link attachments.
 */
export function SocialScheduleCalendar({
  posts,
  onSchedule,
  onCancel,
  onFlushDue,
  onReload,
}: SocialScheduleCalendarProps) {
  const detectedTz = useMemo(
    () => (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC"),
    [],
  );
  const utcOffsetMinutes = useMemo(() => -new Date().getTimezoneOffset(), []);

  const [viewMode, setViewMode] = useState<CalendarViewMode>("week");
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [timezone, setTimezone] = useState(detectedTz);

  // Composer state
  const [platform, setPlatform] = useState<"x" | "linkedin" | "instagram" | "tiktok" | "reddit" | "youtube">("x");
  const [body, setBody] = useState("");
  const [community, setCommunity] = useState("");
  const [mediaUrl, setMediaUrl] = useState("");
  const [scheduledInput, setScheduledInput] = useState(() =>
    toLocalDateTimeInput(Math.floor(Date.now() / 1000) + 2 * 3600),
  );
  const [slotReason, setSlotReason] = useState<string>("Custom time");
  const [bestSlots, setBestSlots] = useState<BestTimeSlot[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const loadBestSlots = useCallback(async (plat: string) => {
    const res = await fetchSocialBestTimes(plat, utcOffsetMinutes, 7);
    if (res.ok) {
      setBestSlots(res.data);
    }
  }, [utcOffsetMinutes]);

  useEffect(() => {
    void loadBestSlots(platform);
  }, [platform, loadBestSlots]);

  const postsByDay = useMemo(() => {
    const map = new Map<string, ScheduledSocialPost[]>();
    for (const p of posts) {
      const ymd = toLocalYmd(new Date(p.scheduled_at_unix * 1000));
      const list = map.get(ymd) ?? [];
      list.push(p);
      map.set(ymd, list);
    }
    return map;
  }, [posts]);

  const calendarDays = useMemo(() => {
    const days: Date[] = [];
    if (viewMode === "week") {
      const start = new Date(anchorDate);
      start.setHours(0, 0, 0, 0);
      const dayOfWeek = start.getDay(); // 0=Sun
      start.setDate(start.getDate() - dayOfWeek);
      for (let i = 0; i < 7; i++) {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        days.push(d);
      }
    } else {
      const firstOfMonth = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1);
      const start = new Date(firstOfMonth);
      start.setDate(firstOfMonth.getDate() - firstOfMonth.getDay());
      for (let i = 0; i < 35; i++) {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        days.push(d);
      }
    }
    return days;
  }, [anchorDate, viewMode]);

  const shiftRange = (dir: -1 | 1) => {
    setAnchorDate((prev) => {
      const next = new Date(prev);
      if (viewMode === "week") next.setDate(prev.getDate() + dir * 7);
      else next.setMonth(prev.getMonth() + dir);
      return next;
    });
  };

  const applyBestSlot = (slot: BestTimeSlot) => {
    setScheduledInput(toLocalDateTimeInput(slot.scheduled_at_unix));
    setSlotReason(`Peak Views (${slot.score}/100) · ${slot.reason}`);
  };

  const handleSubmit = async () => {
    if (!body.trim()) return;
    const parsedMs = Date.parse(scheduledInput);
    const ts = Number.isFinite(parsedMs)
      ? Math.floor(parsedMs / 1000)
      : Math.floor(Date.now() / 1000) + 2 * 3600;
    setSubmitting(true);
    const ok = await onSchedule({
      platform,
      body: body.trim(),
      scheduled_at_unix: ts,
      ...(platform === "reddit" && community.trim() ? { target_community: community.trim() } : {}),
      ...(mediaUrl.trim() ? { media_url: mediaUrl.trim() } : {}),
      timezone,
      slot_reason: slotReason,
    });
    setSubmitting(false);
    if (ok) {
      setBody("");
      setMediaUrl("");
      setSlotReason("Custom time");
    }
  };

  const handleShiftPostDay = async (post: ScheduledSocialPost, deltaDays: number) => {
    await updateScheduledSocialPost(post.id, {
      scheduled_at_unix: post.scheduled_at_unix + deltaDays * 86_400,
      timezone,
    });
    await onReload();
  };

  const todayYmd = toLocalYmd(new Date());

  return (
    <div data-postiz-schedule-calendar className="space-y-3">
      {/* Header Bar: Timezone + View Switcher (Week / Month / Queue) + Flush */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-stroke/70 bg-content/[0.02] px-2.5 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1 text-[11.5px] font-semibold text-content">
            <Calendar className="size-3.5 text-accent" />
            <span>Post Schedule Calendar</span>
          </span>
          <span className="rounded bg-content/8 px-1.5 py-0.5 text-[10px] text-content/70">
            TZ: {timezone}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded-md border border-stroke bg-surface p-0.5 text-[10.5px]">
            {(["week", "month", "queue"] as const).map((m) => (
              <button
                key={m}
                type="button"
                data-calendar-view={m}
                onClick={() => setViewMode(m)}
                className={`rounded px-2 py-0.5 capitalize transition-colors ${
                  viewMode === m
                    ? "bg-selection font-medium text-content"
                    : "text-content/60 hover:text-content"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void onFlushDue()}
            className="rounded border border-stroke px-2 py-0.5 text-[10px] text-content/70 hover:bg-content/10"
          >
            Flush Due Now
          </button>
        </div>
      </div>

      {/* Composer with Peak-View / Best-Time Slots + Video/Post Link Attachment */}
      <div className="space-y-2 rounded-md border border-stroke/70 bg-content/[0.02] p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Schedule platform"
            value={platform}
            onChange={(e) => setPlatform(e.target.value as typeof platform)}
            className="rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
          >
            <option value="x">X (Twitter)</option>
            <option value="linkedin">LinkedIn (Assisted)</option>
            <option value="instagram">Instagram (Assisted)</option>
            <option value="tiktok">TikTok (Assisted)</option>
            <option value="reddit">Reddit</option>
            <option value="youtube">YouTube (Assisted)</option>
          </select>
          <input
            type="datetime-local"
            aria-label="Scheduled local date and time"
            value={scheduledInput}
            onChange={(e) => {
              setScheduledInput(e.target.value);
              setSlotReason("Custom time");
            }}
            className="rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
          />
          <input
            type="text"
            aria-label="Timezone"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            className="w-36 rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
            title="Display timezone"
          />
          {platform === "reddit" ? (
            <input
              type="text"
              placeholder="r/subreddit"
              value={community}
              onChange={(e) => setCommunity(e.target.value)}
              className="rounded border border-stroke bg-surface px-2 py-1 text-[11px] text-content"
            />
          ) : null}
        </div>

        {/* Peak-View / Best-Time Slots Strip */}
        {bestSlots.length > 0 ? (
          <div data-best-time-slots className="flex flex-wrap items-center gap-1">
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-300">
              <Sparkles className="size-3" />
              <span>Best view times:</span>
            </span>
            {bestSlots.slice(0, 5).map((slot) => (
              <button
                key={`${slot.platform}-${slot.scheduled_at_unix}`}
                type="button"
                title={slot.reason}
                onClick={() => applyBestSlot(slot)}
                className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] text-amber-200 hover:bg-amber-400/20"
              >
                {slot.weekday} {slot.local_time} · {slot.score}%
              </button>
            ))}
          </div>
        ) : null}

        <textarea
          rows={3}
          placeholder="Write a post to schedule (max 280 chars & 2 hashtags on X)…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          className="w-full rounded border border-stroke bg-surface p-2 text-[11px] text-content placeholder:text-content/40"
        />

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-[200px] flex-1 items-center gap-1.5 rounded border border-stroke bg-surface px-2 py-1">
            <Link2 className="size-3 shrink-0 text-content/45" />
            <input
              type="url"
              value={mediaUrl}
              onChange={(e) => setMediaUrl(e.target.value)}
              placeholder="Optional video / post / media link to attach"
              className="w-full bg-transparent text-[11px] text-content outline-none placeholder:text-content/40"
            />
          </div>
          <button
            type="button"
            data-social-schedule-submit
            disabled={submitting || !body.trim()}
            onClick={() => void handleSubmit()}
            className="rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-45"
          >
            {submitting ? "Scheduling…" : "Schedule Post"}
          </button>
        </div>
        <div className="flex items-center justify-between text-[10px] text-content/50">
          <span>
            {body.length} chars · {slotReason}
          </span>
          <span>LinkedIn, Instagram, TikTok &amp; YouTube stay assisted-manual.</span>
        </div>
      </div>

      {/* Visual Week / Month Calendar Grid */}
      {viewMode !== "queue" ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-content/85">
              {anchorDate.toLocaleDateString([], { month: "long", year: "numeric" })}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Previous period"
                onClick={() => shiftRange(-1)}
                className="rounded border border-stroke p-1 text-content/65 hover:bg-content/10"
              >
                <ChevronLeft className="size-3" />
              </button>
              <button
                type="button"
                onClick={() => setAnchorDate(new Date())}
                className="rounded border border-stroke px-2 py-0.5 text-[10px] text-content/70 hover:bg-content/10"
              >
                Today
              </button>
              <button
                type="button"
                aria-label="Next period"
                onClick={() => shiftRange(1)}
                className="rounded border border-stroke p-1 text-content/65 hover:bg-content/10"
              >
                <ChevronRight className="size-3" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-content/50">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
              <div key={d} className="py-0.5">
                {d}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {calendarDays.map((day) => {
              const ymd = toLocalYmd(day);
              const dayPosts = postsByDay.get(ymd) ?? [];
              const isToday = ymd === todayYmd;
              return (
                <div
                  key={ymd}
                  onClick={() => {
                    const target = new Date(day);
                    target.setHours(9, 0, 0, 0);
                    setScheduledInput(toLocalDateTimeInput(Math.floor(target.getTime() / 1000)));
                    setSlotReason(`Selected ${ymd} 09:00`);
                  }}
                  className={`min-h-[72px] cursor-pointer rounded-md border p-1 transition-colors hover:border-accent/40 ${
                    isToday
                      ? "border-accent/55 bg-accent/[0.06]"
                      : "border-stroke/60 bg-content/[0.02]"
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className={isToday ? "font-semibold text-accent" : "text-content/60"}>
                      {day.getDate()}
                    </span>
                    {dayPosts.length > 0 ? (
                      <span className="rounded-full bg-accent/20 px-1 text-[9px] text-accent">
                        {dayPosts.length}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 space-y-1">
                    {dayPosts.slice(0, 3).map((p) => (
                      <div
                        key={p.id}
                        title={`${p.platform.toUpperCase()} · ${fmtLocalTime(p.scheduled_at_unix, timezone)} — ${p.body}`}
                        className={`truncate rounded border px-1 py-0.5 text-[9px] leading-tight ${platformChipStyle(p.platform)}`}
                      >
                        <span className="font-semibold uppercase">{p.platform}</span>{" "}
                        <span>{fmtLocalTime(p.scheduled_at_unix, timezone)}</span>
                      </div>
                    ))}
                    {dayPosts.length > 3 ? (
                      <div className="text-[9px] text-content/50">+{dayPosts.length - 3} more</div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Detailed Scheduled Queue List (shown in Queue view and below Calendar for quick actions) */}
      {posts.length > 0 ? (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1 text-[11px] font-semibold text-content/80">
            <Clock className="size-3 text-accent" />
            <span>Scheduled Queue ({posts.length})</span>
          </div>
          {posts.map((sp) => (
            <div
              key={sp.id}
              className="flex items-start justify-between gap-2 rounded-md border border-stroke/60 bg-content/[0.02] p-2"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${platformChipStyle(sp.platform)}`}
                  >
                    {sp.platform}
                  </span>
                  <span className="text-[10px] text-content/75">
                    {fmtLocalDateTime(sp.scheduled_at_unix, sp.timezone || timezone)}
                  </span>
                  <span className="rounded bg-content/10 px-1.5 py-0.5 text-[9px] text-content/75">
                    {sp.status}
                  </span>
                  {sp.slot_reason ? (
                    <span className="text-[9.5px] text-amber-300/85">{sp.slot_reason}</span>
                  ) : null}
                </div>
                <p className="mt-1 text-[11px] text-content/90">{sp.body}</p>
                {sp.media_url ? (
                  <p className="mt-0.5 truncate text-[10px] text-accent">
                    Attached: {sp.media_url}
                  </p>
                ) : null}
                {sp.note ? <p className="mt-0.5 text-[10px] text-content/50">{sp.note}</p> : null}
              </div>
              {sp.status === "scheduled" ? (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    title="Move +1 day"
                    onClick={() => void handleShiftPostDay(sp, 1)}
                    className="rounded border border-stroke px-1.5 py-0.5 text-[9.5px] text-content/70 hover:bg-content/10"
                  >
                    +1d
                  </button>
                  <button
                    type="button"
                    aria-label={`Cancel scheduled post ${sp.id}`}
                    onClick={() => void onCancel(sp.id)}
                    className="rounded p-1 text-content/50 hover:bg-rose-500/15 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-content/50">
          No posts scheduled yet. Pick a Peak-View slot above or click any day on the calendar to schedule one.
        </p>
      )}
    </div>
  );
}
