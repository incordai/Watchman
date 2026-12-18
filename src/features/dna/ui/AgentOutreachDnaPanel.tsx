// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { Calendar, Check, Link2, Play, RefreshCw, Shield, Trash2 } from "../../../shared/ui/icons";
import {
  draftOutreachProspect,
  fetchOutreachDnaSnapshot,
  suppressOutreachTarget,
  triggerCentralHeartbeat,
  updateOutreachConfig,
  type OutreachAttachment,
  type OutreachDnaSnapshot,
} from "../../chat/model/inagentClient";

function fmtTime(unix?: number | null): string {
  if (!unix || unix <= 0) return "—";
  try {
    return new Date(unix * 1000).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(unix);
  }
}

function statusPillClass(status: string): string {
  switch (status) {
    case "meeting_drafted":
      return "border-violet-500/40 bg-violet-500/15 text-violet-300";
    case "replied":
      return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
    case "sent":
    case "queued_undo":
      return "border-sky-500/40 bg-sky-500/15 text-sky-300";
    case "pending_approval":
    case "assisted_ready":
      return "border-amber-500/40 bg-amber-500/15 text-amber-300";
    case "suppressed":
      return "border-rose-500/40 bg-rose-500/15 text-rose-300";
    default:
      return "border-content/15 bg-content/5 text-content/65";
  }
}

/**
 * Agent Outreach & Reply Intelligence DNA Panel (Settings › DNA › Agent › Outreach & Leads).
 * Displays all outreach prospects, touch history, anti-spam cooldowns, reply detection heartbeat,
 * timezone-aware calendar booking link config, and shared post/video link attachments.
 */
export function AgentOutreachDnaPanel() {
  const [snap, setSnap] = useState<OutreachDnaSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningHeartbeat, setRunningHeartbeat] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const localTz =
    typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";

  const [bookingLink, setBookingLink] = useState("");
  const [ownerTimezone, setOwnerTimezone] = useState(localTz);
  const [cooldownHours, setCooldownHours] = useState(72);
  const [maxTouches, setMaxTouches] = useState(3);
  const [attachKind, setAttachKind] = useState<"video" | "post_link" | "doc">("video");
  const [attachLabel, setAttachLabel] = useState("Watchman Demo");
  const [attachUrl, setAttachUrl] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchOutreachDnaSnapshot();
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSnap(res.data);
    setBookingLink(res.data.config.booking_link ?? "");
    setOwnerTimezone(res.data.config.owner_timezone || localTz);
    setCooldownHours(res.data.config.min_cooldown_hours ?? 72);
    setMaxTouches(res.data.config.max_touches ?? 3);
    const firstAtt = res.data.config.default_attachments?.[0];
    if (firstAtt) {
      setAttachKind(
        firstAtt.kind === "post_link" || firstAtt.kind === "doc" ? firstAtt.kind : "video",
      );
      setAttachLabel(firstAtt.label || "Shared link");
      setAttachUrl(firstAtt.url || "");
    }
  }, [localTz]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRunHeartbeat = async () => {
    setRunningHeartbeat(true);
    setError(null);
    setNotice(null);
    const res = await triggerCentralHeartbeat();
    setRunningHeartbeat(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const sched = res.data.scheduler;
    const replies = Number(sched?.last_outreach_replies ?? 0);
    const meetings = Number(sched?.last_outreach_meeting_drafts ?? 0);
    const emails = Number(sched?.last_important_emails ?? 0);
    setNotice(
      `Central heartbeat complete: ${replies} outreach replies · ${meetings} meeting drafts · ${emails} important emails synced.`,
    );
    await load();
  };

  const handleSaveSettings = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    const attachments: OutreachAttachment[] = attachUrl.trim()
      ? [{ kind: attachKind, label: attachLabel.trim() || "Shared link", url: attachUrl.trim() }]
      : [];
    const res = await updateOutreachConfig({
      booking_link: bookingLink.trim(),
      owner_timezone: ownerTimezone.trim() || localTz,
      min_cooldown_hours: cooldownHours,
      max_touches: maxTouches,
      default_attachments: attachments,
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice("Saved Outreach DNA anti-spam cooldown, booking link, timezone, and default attachment.");
    await load();
  };

  const handleDraftLead = async (leadId: string) => {
    setError(null);
    setNotice(null);
    const res = await draftOutreachProspect({ prospect_id: leadId });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice("Created approval draft — review it in Inbox › Email › Drafts or Daily Chat.");
    await load();
  };

  const handleSuppress = async (target: string) => {
    setError(null);
    const res = await suppressOutreachTarget(target);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice(`Added ${target} to permanent anti-spam suppression list.`);
    await load();
  };

  return (
    <div data-agent-outreach-dna className="flex min-w-0 flex-col gap-4">
      {/* Heartbeat & Anti-Spam Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-content/10 bg-content/[0.02] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <span className="font-medium text-content">Outreach &amp; Reply DNA Heartbeat</span>
          <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] tabular-nums text-accent">
            {snap?.stats.total_leads ?? 0} leads · {snap?.stats.replied_count ?? 0} replies ·{" "}
            {snap?.stats.meetings_drafted ?? 0} meetings
          </span>
          <span className="text-[11px] text-content/50">
            Last reply check: {fmtTime(snap?.last_reply_heartbeat_unix)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={runningHeartbeat}
            data-outreach-heartbeat-btn
            onClick={() => void handleRunHeartbeat()}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <Play className="size-3" />
            <span>{runningHeartbeat ? "Checking replies…" : "Run Heartbeat"}</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-md border border-content/15 bg-content/5 px-2.5 py-1 text-[12px] text-content hover:bg-content/10 disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {notice ? (
        <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-300">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
          {error}
        </div>
      ) : null}

      {/* Email Access & Anti-Spam Guard Settings */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-content/10 bg-content/[0.02] p-3.5 md:grid-cols-2">
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-content">
            <Calendar className="size-3.5 text-accent" />
            <span>Meeting Booking Link &amp; Timezone</span>
          </div>
          <label className="block space-y-1 text-[11px] text-content/65">
            <span>Calendar Booking Link (Cal / Calendly / custom)</span>
            <input
              type="url"
              value={bookingLink}
              onChange={(e) => setBookingLink(e.target.value)}
              placeholder="https://example.com/your-handle/15min"
              className="w-full rounded-md border border-stroke bg-surface px-2.5 py-1.5 text-[12px] text-content"
            />
          </label>
          <label className="block space-y-1 text-[11px] text-content/65">
            <span>Your Timezone (used when proposing available meeting slots)</span>
            <input
              type="text"
              value={ownerTimezone}
              onChange={(e) => setOwnerTimezone(e.target.value)}
              placeholder="America/Chicago"
              className="w-full rounded-md border border-stroke bg-surface px-2.5 py-1.5 text-[12px] text-content"
            />
          </label>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-content">
            <Shield className="size-3.5 text-emerald-400" />
            <span>Anti-Spam Cooldown &amp; Shared Post / Video Attachment</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1 text-[11px] text-content/65">
              <span>Min gap between touches (hrs)</span>
              <input
                type="number"
                min={12}
                max={720}
                value={cooldownHours}
                onChange={(e) => setCooldownHours(Number(e.target.value) || 72)}
                className="w-full rounded-md border border-stroke bg-surface px-2 py-1 text-[12px] text-content"
              />
            </label>
            <label className="block space-y-1 text-[11px] text-content/65">
              <span>Max cold touches / lead</span>
              <input
                type="number"
                min={1}
                max={5}
                value={maxTouches}
                onChange={(e) => setMaxTouches(Number(e.target.value) || 3)}
                className="w-full rounded-md border border-stroke bg-surface px-2 py-1 text-[12px] text-content"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="Attachment type"
              value={attachKind}
              onChange={(e) => setAttachKind(e.target.value as typeof attachKind)}
              className="rounded-md border border-stroke bg-surface px-2 py-1 text-[11.5px] text-content"
            >
              <option value="video">Video link</option>
              <option value="post_link">Post link</option>
              <option value="doc">Doc / Demo</option>
            </select>
            <input
              type="text"
              value={attachLabel}
              onChange={(e) => setAttachLabel(e.target.value)}
              placeholder="Label"
              className="w-28 rounded-md border border-stroke bg-surface px-2 py-1 text-[11.5px] text-content"
            />
            <div className="flex min-w-[160px] flex-1 items-center gap-1 rounded-md border border-stroke bg-surface px-2 py-1">
              <Link2 className="size-3 shrink-0 text-content/45" />
              <input
                type="url"
                value={attachUrl}
                onChange={(e) => setAttachUrl(e.target.value)}
                placeholder="https://example.com/post-or-video"
                className="w-full bg-transparent text-[11.5px] text-content outline-none"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-content/10 pt-2.5 md:col-span-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-content/60">
            <span>Active email route:</span>
            <span className="rounded border border-content/15 bg-content/5 px-1.5 py-0.5 font-medium text-content">
              {snap?.email_access.active_send_route ?? "draft-only"}
            </span>
            {snap?.email_access.account ? <span>({snap.email_access.account})</span> : null}
            <span>
              · Today: {snap?.daily_counts.email_sent ?? 0}/{snap?.config.daily_cap_email ?? 20} email ·{" "}
              {snap?.daily_counts.x_dm_sent ?? 0}/{snap?.config.daily_cap_x_dm ?? 15} X DM ·{" "}
              {snap?.daily_counts.linkedin_dm_sent ?? 0}/{snap?.config.daily_cap_linkedin_dm ?? 10} LinkedIn
            </span>
          </div>
          <button
            type="button"
            disabled={saving}
            data-outreach-dna-save
            onClick={() => void handleSaveSettings()}
            className="inline-flex items-center gap-1 rounded-md bg-accent px-3 py-1 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <Check className="size-3.5" />
            <span>{saving ? "Saving…" : "Save Outreach DNA"}</span>
          </button>
        </div>
      </div>

      {/* Leads, Touch History & Replies Table */}
      <div className="rounded-xl border border-content/10 bg-content/[0.02] p-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <h3 className="text-[12.5px] font-semibold text-content">
            Tracked Leads, Touch Cooldowns &amp; Replies ({snap?.prospects.length ?? 0})
          </h3>
          <span className="text-[11px] text-content/50">
            Suppressed: {snap?.stats.suppressed_count ?? 0}
          </span>
        </div>

        {!snap || snap.prospects.length === 0 ? (
          <p className="py-4 text-[12px] text-content/55">
            No leads recorded yet. Ask Uma to search LinkedIn / X developers or companies (e.g.{" "}
            <em>&ldquo;Find CTOs building AI coding tools and draft free Pro credit invites&rdquo;</em>) and every lead, reply, and meeting slot will be saved here in Agent DNA.
          </p>
        ) : (
          <div className="space-y-2">
            {snap.prospects.slice(0, 40).map((lead) => (
              <div
                key={lead.id}
                className="flex flex-col gap-1.5 rounded-lg border border-content/10 bg-surface/50 p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12.5px] font-medium text-content">{lead.name}</span>
                    {lead.role || lead.company ? (
                      <span className="text-[11px] text-content/55">
                        {[lead.role, lead.company].filter(Boolean).join(" · ")}
                      </span>
                    ) : null}
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusPillClass(lead.status)}`}>
                      {lead.status}
                    </span>
                    <span className="rounded bg-content/8 px-1.5 py-0.5 text-[10px] text-content/65">
                      fit {lead.fit_score}/100 · {lead.preferred_channel}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {lead.status !== "suppressed" ? (
                      <button
                        type="button"
                        onClick={() => void handleDraftLead(lead.id)}
                        className="rounded border border-accent/35 bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent/25"
                      >
                        Draft
                      </button>
                    ) : null}
                    {lead.email || lead.x_handle || lead.linkedin_url ? (
                      <button
                        type="button"
                        title="Opt out / suppress lead permanently"
                        onClick={() =>
                          void handleSuppress(
                            lead.email || lead.x_handle || lead.linkedin_url || lead.name,
                          )
                        }
                        className="rounded p-1 text-content/45 hover:bg-rose-500/15 hover:text-rose-300"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-content/55">
                  {lead.email ? <span>Email: {lead.email}</span> : null}
                  {lead.x_handle ? <span>X: @{lead.x_handle.replace(/^@/, "")}</span> : null}
                  <span>Touches: {lead.touch_count ?? 0}</span>
                  <span>Last sent: {fmtTime(lead.sent_at_unix)}</span>
                  {lead.next_eligible_at_unix ? (
                    <span>Cooldown until: {fmtTime(lead.next_eligible_at_unix)}</span>
                  ) : null}
                </div>
                {lead.last_reply_text ? (
                  <div className="rounded-md border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1.5 text-[11.5px] text-content/85">
                    <span className="font-medium text-emerald-300">Reply received: </span>
                    {lead.last_reply_text}
                  </div>
                ) : null}
                {lead.proposed_slots && lead.proposed_slots.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1 text-[10.5px] text-violet-300">
                    <Calendar className="size-3" />
                    <span>Proposed slots:</span>
                    {lead.proposed_slots.map((slot) => (
                      <span key={slot} className="rounded bg-violet-500/15 px-1.5 py-0.5">
                        {slot}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
