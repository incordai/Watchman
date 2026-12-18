// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { watchman as watchmanConfig } from "../../../../src-tauri/memory-engine.json";
import {
  Calendar,
  Check,
  ChevronRight,
  ExternalLink,
  Github,
  Globe,
  Link2,
  Linkedin,
  Mail,
  Play,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
  X,
  XLogo,
} from "../../../shared/ui/icons";
import {
  draftOutreachProspect,
  enrichOutreachProspect,
  fetchOutreachDnaSnapshot,
  suppressOutreachTarget,
  triggerCentralHeartbeat,
  updateOutreachConfig,
  type OutreachAttachment,
  type OutreachDnaSnapshot,
  type OutreachProspectItem,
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

const X_PROFILE_ORIGIN = (() => {
  try {
    return new URL(watchmanConfig.links.x).origin;
  } catch {
    return "";
  }
})();

function xProfileUrl(handle: string): string {
  const clean = handle.replace(/^@/, "").trim();
  return clean && X_PROFILE_ORIGIN ? `${X_PROFILE_ORIGIN}/${encodeURIComponent(clean)}` : "";
}

function shortUrlPath(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/^\/+|\/+$/g, "");
    return path || u.host.replace(/^www\./i, "");
  } catch {
    return raw.replace(/^https?:\/\/(www\.)?/i, "");
  }
}

function shortUrlDisplay(raw: string): string {
  try {
    const u = new URL(raw);
    const host = u.host.replace(/^www\./i, "");
    const path = u.pathname.replace(/\/+$/g, "");
    return path && path !== "/" ? `${host}${path}` : host;
  } catch {
    return raw.replace(/^https?:\/\/(www\.)?/i, "");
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
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [enrichSiteInput, setEnrichSiteInput] = useState("");
  const [enrichingLeadId, setEnrichingLeadId] = useState<string | null>(null);

  const selectedLead: OutreachProspectItem | null =
    snap?.prospects.find((p) => p.id === selectedLeadId) ?? null;

  useEffect(() => {
    if (!selectedLeadId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedLeadId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedLeadId]);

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

  const handleEnrichLead = async (leadId: string, customWebsite?: string) => {
    setEnrichingLeadId(leadId);
    setError(null);
    setNotice(null);
    const res = await enrichOutreachProspect(leadId, customWebsite?.trim() || undefined);
    setEnrichingLeadId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setEnrichSiteInput("");
    setNotice("Lead enriched with latest email, company, and social profile details.");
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
            {snap.prospects.slice(0, 50).map((lead) => {
              const isSelected = selectedLeadId === lead.id;
              const xHandle = lead.x_handle?.replace(/^@/, "").trim() || "";
              const companyLabel = [lead.role, lead.company || lead.company_domain]
                .filter(Boolean)
                .join(" · ");
              const fitTitle =
                "Fit score (0–100): base 35 + AI coding/devtools keywords (+12 each) + founder/CTO role (+15) + verified email (+12) + X/LinkedIn (+6 each)";
              return (
                <div
                  key={lead.id}
                  data-outreach-lead-card={lead.id}
                  onClick={() => {
                    setSelectedLeadId(lead.id);
                    setEnrichSiteInput(lead.website_url ?? "");
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedLeadId(lead.id);
                      setEnrichSiteInput(lead.website_url ?? "");
                    }
                  }}
                  className={`flex cursor-pointer flex-col gap-1.5 rounded-lg border p-2.5 transition-colors ${
                    isSelected
                      ? "border-accent/60 bg-accent/10"
                      : "border-content/10 bg-surface/50 hover:border-content/25 hover:bg-content/[0.04]"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="text-[12.5px] font-semibold text-content">{lead.name}</span>
                      {companyLabel ? (
                        <span className="truncate text-[11px] text-content/60">{companyLabel}</span>
                      ) : null}
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusPillClass(lead.status)}`}>
                        {lead.status}
                      </span>
                      <span
                        title={fitTitle}
                        className="rounded bg-content/8 px-1.5 py-0.5 text-[10px] text-content/70"
                      >
                        fit {lead.fit_score}/100 · {lead.preferred_channel}
                      </span>
                    </div>
                    <div
                      className="flex shrink-0 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {lead.status !== "suppressed" ? (
                        <button
                          type="button"
                          title="Draft personalized outreach"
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
                          aria-label="Opt out / suppress lead permanently"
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
                      <ChevronRight className="size-3.5 text-content/40" />
                    </div>
                  </div>

                  {/* Always-visible Contact Accounts Row: Email, LinkedIn, X, GitHub, Website */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span
                      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${
                        lead.email
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                          : "border-content/10 bg-content/[0.03] text-content/45"
                      }`}
                    >
                      <Mail className="size-3 shrink-0" />
                      <span>{lead.email || "No email yet"}</span>
                    </span>
                    {lead.linkedin_url ? (
                      <a
                        href={lead.linkedin_url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title={lead.linkedin_url}
                        className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-sky-300 hover:bg-sky-500/20"
                      >
                        <Linkedin className="size-3 shrink-0" />
                        <span className="max-w-[140px] truncate">
                          {shortUrlPath(lead.linkedin_url)}
                        </span>
                      </a>
                    ) : null}
                    {xHandle ? (
                      <a
                        href={xProfileUrl(xHandle)}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title={`X: @${xHandle}`}
                        className="inline-flex items-center gap-1 rounded border border-content/15 bg-content/5 px-1.5 py-0.5 text-content/80 hover:bg-content/10"
                      >
                        <XLogo className="size-3 shrink-0" />
                        <span>@{xHandle}</span>
                      </a>
                    ) : null}
                    {lead.github_url ? (
                      <a
                        href={lead.github_url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title={lead.github_url}
                        className="inline-flex items-center gap-1 rounded border border-content/15 bg-content/5 px-1.5 py-0.5 text-content/75 hover:bg-content/10"
                      >
                        <Github className="size-3 shrink-0" />
                        <span className="max-w-[120px] truncate">
                          {shortUrlPath(lead.github_url)}
                        </span>
                      </a>
                    ) : null}
                    {lead.website_url ? (
                      <a
                        href={lead.website_url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title={lead.website_url}
                        className="inline-flex items-center gap-1 rounded border border-content/10 bg-content/[0.03] px-1.5 py-0.5 text-content/60 hover:bg-content/10 hover:text-content"
                      >
                        <Globe className="size-3 shrink-0" />
                        <span className="max-w-[150px] truncate">
                          {shortUrlDisplay(lead.website_url)}
                        </span>
                      </a>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-[10.5px] text-content/50">
                    <span>Source: {lead.source}</span>
                    <span>
                      Touches: {lead.touch_count ?? 0}/{snap.config.max_touches ?? 3}
                    </span>
                    <span>Last sent: {fmtTime(lead.sent_at_unix)}</span>
                    {lead.next_eligible_at_unix ? (
                      <span>Cooldown until: {fmtTime(lead.next_eligible_at_unix)}</span>
                    ) : null}
                    <span className="ml-auto text-accent/80">Click to inspect →</span>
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
              );
            })}
          </div>
        )}
      </div>

      {/* Slide-Open Lead Record Inspector Drawer */}
      {selectedLead ? (
        <div
          data-outreach-lead-drawer
          className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
          onClick={() => setSelectedLeadId(null)}
        >
          <aside
            aria-label={`Lead details for ${selectedLead.name}`}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-[460px] flex-col border-l border-stroke bg-surface shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2 border-b border-stroke px-4 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h4 className="truncate text-[14px] font-semibold text-content">
                    {selectedLead.name}
                  </h4>
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusPillClass(selectedLead.status)}`}>
                    {selectedLead.status}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[11.5px] text-content/60">
                  {[selectedLead.role, selectedLead.company, selectedLead.company_domain]
                    .filter(Boolean)
                    .join(" · ") || "Lead record"}
                </p>
              </div>
              <button
                type="button"
                title="Close lead inspector"
                aria-label="Close lead inspector"
                onClick={() => setSelectedLeadId(null)}
                className="grid size-7 shrink-0 place-items-center rounded-md text-content/55 hover:bg-content/10 hover:text-content"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5 text-[12px]">
              {/* Contact & Accounts */}
              <section className="space-y-1.5">
                <h5 className="text-[11px] font-semibold uppercase tracking-wide text-content/50">
                  Contact &amp; Accounts
                </h5>
                <div className="divide-y divide-content/8 rounded-lg border border-content/10 bg-content/[0.02]">
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-content/60">
                      <Mail className="size-3.5" /> Email
                    </span>
                    <span className="truncate font-medium text-content">
                      {selectedLead.email || "Not found yet"}
                      {selectedLead.email_confidence ? (
                        <span className="ml-1.5 rounded bg-emerald-500/15 px-1 py-0.5 text-[10px] text-emerald-300">
                          {selectedLead.email_confidence}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-content/60">
                      <Linkedin className="size-3.5" /> LinkedIn
                    </span>
                    {selectedLead.linkedin_url ? (
                      <a
                        href={selectedLead.linkedin_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex max-w-[260px] items-center gap-1 truncate text-sky-300 hover:underline"
                      >
                        <span className="truncate">{selectedLead.linkedin_url}</span>
                        <ExternalLink className="size-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="text-content/40">—</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-content/60">
                      <XLogo className="size-3.5" /> X / Twitter
                    </span>
                    {selectedLead.x_handle ? (
                      <a
                        href={xProfileUrl(selectedLead.x_handle)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-content hover:underline"
                      >
                        <span>@{selectedLead.x_handle.replace(/^@/, "")}</span>
                        <ExternalLink className="size-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="text-content/40">—</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-content/60">
                      <Github className="size-3.5" /> GitHub
                    </span>
                    {selectedLead.github_url ? (
                      <a
                        href={selectedLead.github_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex max-w-[260px] items-center gap-1 truncate text-content hover:underline"
                      >
                        <span className="truncate">{selectedLead.github_url}</span>
                        <ExternalLink className="size-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="text-content/40">—</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-content/60">
                      <Globe className="size-3.5" /> Website
                    </span>
                    {selectedLead.website_url ? (
                      <a
                        href={selectedLead.website_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex max-w-[260px] items-center gap-1 truncate text-content/85 hover:underline"
                      >
                        <span className="truncate">{selectedLead.website_url}</span>
                        <ExternalLink className="size-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="text-content/40">—</span>
                    )}
                  </div>
                </div>
              </section>

              {/* Signal & Fit Score */}
              <section className="space-y-1.5">
                <h5 className="text-[11px] font-semibold uppercase tracking-wide text-content/50">
                  Match Signal &amp; Fit Score
                </h5>
                <div className="space-y-1.5 rounded-lg border border-content/10 bg-content/[0.02] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-content">
                      Fit Score: {selectedLead.fit_score}/100
                    </span>
                    <span className="text-[11px] text-content/55">
                      Channel: {selectedLead.preferred_channel} · Source: {selectedLead.source}
                    </span>
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-content/75">
                    {selectedLead.signal_reason || "No match signal recorded."}
                  </p>
                </div>
              </section>

              {/* Anti-Spam & Touch History */}
              <section className="space-y-1.5">
                <h5 className="text-[11px] font-semibold uppercase tracking-wide text-content/50">
                  Anti-Spam &amp; Touch Ledger
                </h5>
                <div className="grid grid-cols-2 gap-2 rounded-lg border border-content/10 bg-content/[0.02] p-3 text-[11.5px]">
                  <div>
                    <div className="text-content/50">Touches sent</div>
                    <div className="font-medium text-content">
                      {selectedLead.touch_count ?? 0} / {snap?.config.max_touches ?? 3}
                    </div>
                  </div>
                  <div>
                    <div className="text-content/50">DNA Synced</div>
                    <div className="font-medium text-content">
                      {selectedLead.dna_synced ? "Yes" : "Pending reply"}
                    </div>
                  </div>
                  <div>
                    <div className="text-content/50">Discovered</div>
                    <div className="text-content/85">{fmtTime(selectedLead.created_at_unix)}</div>
                  </div>
                  <div>
                    <div className="text-content/50">Last sent</div>
                    <div className="text-content/85">{fmtTime(selectedLead.sent_at_unix)}</div>
                  </div>
                  <div>
                    <div className="text-content/50">Cooldown until</div>
                    <div className="text-content/85">
                      {fmtTime(selectedLead.next_eligible_at_unix)}
                    </div>
                  </div>
                  <div>
                    <div className="text-content/50">Lead timezone</div>
                    <div className="text-content/85">{selectedLead.timezone || "Not detected"}</div>
                  </div>
                </div>
              </section>

              {/* Enrich Company Website / Email */}
              <section className="space-y-1.5">
                <h5 className="text-[11px] font-semibold uppercase tracking-wide text-content/50">
                  Enrich Email &amp; Socials via Inbrowse
                </h5>
                <div className="flex items-center gap-1.5">
                  <input
                    type="url"
                    value={enrichSiteInput}
                    onChange={(e) => setEnrichSiteInput(e.target.value)}
                    placeholder="Company website URL (optional)"
                    className="min-w-0 flex-1 rounded-md border border-stroke bg-surface px-2.5 py-1.5 text-[11.5px] text-content"
                  />
                  <button
                    type="button"
                    disabled={enrichingLeadId === selectedLead.id}
                    onClick={() => void handleEnrichLead(selectedLead.id, enrichSiteInput)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-content/15 bg-content/5 px-2.5 py-1.5 text-[11.5px] font-medium text-content hover:bg-content/10 disabled:opacity-45"
                  >
                    <Sparkles className="size-3.5 text-accent" />
                    <span>{enrichingLeadId === selectedLead.id ? "Enriching…" : "Enrich"}</span>
                  </button>
                </div>
              </section>

              {/* Contact Thread Tree (Inmem redb Knowledge Graph + DNA) */}
              <section className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h5 className="text-[11px] font-semibold uppercase tracking-wide text-content/50">
                    Contact Thread Tree ({selectedLead.interactions?.length ?? 0})
                  </h5>
                  {selectedLead.graph_node_id ? (
                    <span
                      title={`Inmem redb Knowledge Graph node: ${selectedLead.graph_node_id}`}
                      className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-300"
                    >
                      Graph synced
                    </span>
                  ) : null}
                </div>
                {selectedLead.interactions && selectedLead.interactions.length > 0 ? (
                  <ol className="space-y-2 border-l-2 border-content/15 pl-3">
                    {selectedLead.interactions.map((msg, i) => {
                      const isInbound = msg.direction === "inbound";
                      return (
                        <li
                          key={msg.id}
                          className={`rounded-lg border p-2.5 ${
                            isInbound
                              ? "border-emerald-500/30 bg-emerald-500/5"
                              : "border-content/10 bg-content/[0.02]"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1 text-[10.5px]">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 font-semibold uppercase ${
                                  isInbound
                                    ? "bg-emerald-500/20 text-emerald-300"
                                    : "bg-sky-500/20 text-sky-300"
                                }`}
                              >
                                {isInbound ? "Reply" : `Touch #${i + 1}`} · {msg.channel}
                              </span>
                              <span className="text-content/50">{msg.outcome}</span>
                            </div>
                            <span className="text-content/45">{fmtTime(msg.timestamp_unix)}</span>
                          </div>
                          {msg.subject ? (
                            <div className="mt-1 text-[11.5px] font-medium text-content">
                              {msg.subject}
                            </div>
                          ) : null}
                          <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-[11px] leading-relaxed text-content/75">
                            {msg.body}
                          </pre>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="rounded-lg border border-content/10 bg-content/[0.02] px-3 py-2 text-[11.5px] text-content/50">
                    No messages sent or replies received yet. Every outbound touch and inbound reply across Email, LinkedIn, and X will chain here and sync into Inmem&apos;s redb Knowledge Graph.
                  </p>
                )}
              </section>

              {/* Draft Preview */}
              {selectedLead.draft_subject || selectedLead.draft_body ? (
                <section className="space-y-1.5">
                  <h5 className="text-[11px] font-semibold uppercase tracking-wide text-content/50">
                    Prepared Draft
                  </h5>
                  <div className="space-y-1 rounded-lg border border-content/10 bg-content/[0.02] p-3">
                    {selectedLead.draft_subject ? (
                      <div className="font-medium text-content">{selectedLead.draft_subject}</div>
                    ) : null}
                    {selectedLead.draft_body ? (
                      <pre className="whitespace-pre-wrap break-words font-sans text-[11.5px] leading-relaxed text-content/80">
                        {selectedLead.draft_body}
                      </pre>
                    ) : null}
                  </div>
                </section>
              ) : null}

              {/* Reply & Meeting Slots */}
              {selectedLead.last_reply_text ? (
                <section className="space-y-1.5">
                  <h5 className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300/80">
                    Reply Received ({selectedLead.last_reply_channel || "email"} ·{" "}
                    {fmtTime(selectedLead.last_reply_at_unix)})
                  </h5>
                  <pre className="whitespace-pre-wrap break-words rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3 font-sans text-[11.5px] text-content/85">
                    {selectedLead.last_reply_text}
                  </pre>
                </section>
              ) : null}

              {selectedLead.proposed_slots && selectedLead.proposed_slots.length > 0 ? (
                <section className="space-y-1.5">
                  <h5 className="text-[11px] font-semibold uppercase tracking-wide text-violet-300/80">
                    Proposed Meeting Slots
                  </h5>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedLead.proposed_slots.map((slot) => (
                      <span
                        key={slot}
                        className="rounded-md border border-violet-500/30 bg-violet-500/15 px-2 py-1 text-[11px] text-violet-200"
                      >
                        {slot}
                      </span>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-stroke px-4 py-2.5">
              {selectedLead.status !== "suppressed" ? (
                <button
                  type="button"
                  onClick={() => void handleDraftLead(selectedLead.id)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90"
                >
                  <Mail className="size-3.5" />
                  <span>Draft Outreach</span>
                </button>
              ) : (
                <span className="text-[11.5px] text-rose-300">Permanently suppressed</span>
              )}
              {selectedLead.email || selectedLead.x_handle || selectedLead.linkedin_url ? (
                <button
                  type="button"
                  onClick={() =>
                    void handleSuppress(
                      selectedLead.email ||
                        selectedLead.x_handle ||
                        selectedLead.linkedin_url ||
                        selectedLead.name,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 px-2.5 py-1.5 text-[11.5px] text-rose-300 hover:bg-rose-500/15"
                >
                  <Trash2 className="size-3.5" />
                  <span>Opt Out</span>
                </button>
              ) : null}
            </div>
          </aside>
        </div>
      ) : null}
    </div>
  );
}
