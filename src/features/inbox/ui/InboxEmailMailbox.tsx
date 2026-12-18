// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { Calendar, Check, Inbox, Link2, LoaderCircle, Mail, PenLine, Plus, RefreshCw, Send, Trash2, X } from "../../../shared/ui/icons";
import { PrivateText } from "../../../shared/ui/PrivateText";
import {
  createEmailDraft,
  decideApprovalCard,
  fetchEmailMailbox,
  type EmailMailboxResponse,
  type UnifiedEmailItem,
} from "../../chat/model/inagentClient";

export type EmailMailboxFolder = "incoming" | "drafts" | "sent";

function formatUnix(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return "";
  try {
    return new Date(ts * 1000).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function providerChipClass(provider: string): string {
  switch (provider.toLowerCase()) {
    case "resend":
      return "border-emerald-500/35 bg-emerald-500/10 text-emerald-300";
    case "gmail":
      return "border-rose-500/35 bg-rose-500/10 text-rose-300";
    default:
      return "border-content/15 bg-content/5 text-content/70";
  }
}

export function useEmailMailbox(active: boolean) {
  const [data, setData] = useState<EmailMailboxResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    const res = await fetchEmailMailbox("all");
    setLoading(false);
    if (res.ok) {
      setData(res.data);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void refresh();
  }, [active, refresh]);

  return { mailbox: data, loading, refresh };
}

export function EmailFolderTabs({
  folder,
  onChange,
  incomingCount,
  draftsCount,
  sentCount,
  accounts,
  selectedAccount,
  onSelectAccount,
  onRefresh,
  refreshing,
  onOpenCompose,
}: {
  folder: EmailMailboxFolder;
  onChange: (next: EmailMailboxFolder) => void;
  incomingCount: number;
  draftsCount: number;
  sentCount: number;
  accounts: { provider: string; address: string; can_send: boolean }[];
  selectedAccount: string | null;
  onSelectAccount: (acc: string | null) => void;
  onRefresh: () => void;
  refreshing: boolean;
  onOpenCompose: () => void;
}) {
  const tabs: {
    id: EmailMailboxFolder;
    label: string;
    count: number;
    Icon: typeof Inbox;
  }[] = [
    { id: "incoming", label: "Incoming emails", count: incomingCount, Icon: Inbox },
    { id: "drafts", label: "Drafts", count: draftsCount, Icon: PenLine },
    { id: "sent", label: "Sent emails", count: sentCount, Icon: Send },
  ];

  return (
    <div data-email-mailbox-bar className="flex min-w-0 flex-col gap-1 border-b border-stroke/60 px-2 py-1.5 overflow-hidden">
      <div className="flex min-w-0 items-center justify-between gap-1">
        <div role="tablist" aria-label="Email folders" className="flex min-w-0 items-center gap-0.5">
          {tabs.map(({ id, label, count, Icon }) => {
            const active = folder === id;
            const tooltip = count > 0 ? `${label} (${count})` : label;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={tooltip}
                title={tooltip}
                data-email-folder-tab={id}
                onClick={() => onChange(id)}
                className={`relative inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 transition-colors ${
                  active
                    ? "bg-selection text-content"
                    : "text-content/55 hover:bg-content/8 hover:text-content"
                }`}
              >
                <Icon className="size-3.5 shrink-0" strokeWidth={1.75} />
                {count > 0 ? (
                  <span className="rounded-full bg-content/12 px-1 text-[9.5px] leading-tight tabular-nums text-content/80">
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title="Compose or draft email"
            aria-label="Compose or draft email"
            data-email-compose-btn
            onClick={onOpenCompose}
            className="grid size-6 shrink-0 place-items-center rounded-md border border-accent/35 bg-accent/15 text-accent transition-colors hover:bg-accent/25"
          >
            <Plus className="size-3.5" strokeWidth={2} />
          </button>
          <button
            type="button"
            title="Refresh mailbox"
            aria-label="Refresh mailbox"
            onClick={onRefresh}
            disabled={refreshing}
            className="grid size-6 shrink-0 place-items-center rounded-md text-content/55 transition-colors hover:bg-content/8 hover:text-content disabled:opacity-40"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} strokeWidth={1.75} />
          </button>
        </div>
      </div>
      {accounts.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <button
            type="button"
            title="All connected email accounts"
            aria-label="All connected email accounts"
            onClick={() => onSelectAccount(null)}
            className={`grid size-5 shrink-0 place-items-center rounded transition-colors ${
              selectedAccount === null
                ? "bg-content/15 text-content"
                : "text-content/50 hover:bg-content/8 hover:text-content"
            }`}
          >
            <Mail className="size-3" strokeWidth={1.75} />
          </button>
          {accounts.map((acc) => {
            const filterKey = `${acc.provider}:${acc.address}`;
            const active = selectedAccount === filterKey;
            const accTitle = `${acc.provider.toUpperCase()} · ${acc.address}`;
            return (
              <button
                key={filterKey}
                type="button"
                title={accTitle}
                aria-label={accTitle}
                onClick={() => onSelectAccount(active ? null : filterKey)}
                className={`inline-flex max-w-[96px] shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase transition-colors ${
                  active
                    ? "border-accent/50 bg-accent/15 text-content"
                    : "border-content/10 bg-content/[0.03] text-content/65 hover:bg-content/8"
                }`}
              >
                <span className="truncate">{acc.provider}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function EmailDraftsOrSentList({
  folder,
  items,
  selectedId,
  onSelect,
  loading,
}: {
  folder: EmailMailboxFolder;
  items: UnifiedEmailItem[];
  selectedId: string | null;
  onSelect: (item: UnifiedEmailItem) => void;
  loading: boolean;
}) {
  if (loading && items.length === 0) {
    return (
      <div className="flex justify-center py-8 text-content/40">
        <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <p className="px-3 py-4 text-[12px] text-content/50">
        {folder === "incoming"
          ? "No incoming emails yet for your connected Resend, Gmail, or SMTP accounts."
          : folder === "drafts"
            ? "No pending email drafts. Ask Uma to draft a reply or click + above."
            : "No sent emails recorded yet for your connected Resend, Gmail, or SMTP accounts."}
      </p>
    );
  }
  return (
    <ul data-email-folder-list={folder} className="flex flex-col gap-0.5 p-1.5">
      {items.map((item) => {
        const active = selectedId === item.id;
        return (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onSelect(item)}
              className={`flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors ${
                active ? "bg-selection text-content" : "text-content/80 hover:bg-content/5"
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className={`rounded border px-1 py-0.5 text-[9px] font-semibold uppercase ${providerChipClass(item.provider)}`}>
                  {item.provider}
                </span>
                <span className="truncate text-[10.5px] text-content/50">
                  {formatUnix(item.timestamp_unix)}
                </span>
              </div>
              <div className="truncate text-[12.5px] font-medium text-content">
                {item.subject || "(no subject)"}
              </div>
              <div className="flex items-center justify-between gap-1 text-[11px] text-content/55">
                <span className="truncate">
                  {folder === "incoming" ? "From: " : "To: "}
                  <PrivateText
                    value={folder === "incoming" ? item.from || item.account : item.to}
                    label={folder === "incoming" ? "sender" : "recipient"}
                  />
                </span>
                {item.status ? (
                  <span className="shrink-0 rounded bg-content/8 px-1 py-0.5 text-[9.5px] text-content/65">
                    {item.status}
                  </span>
                ) : null}
              </div>
              {item.snippet && item.snippet !== item.subject ? (
                <p className="line-clamp-2 text-[11px] text-content/50">{item.snippet}</p>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function UnifiedEmailDetailPane({
  item,
  onMutated,
  onDraftReply,
}: {
  item: UnifiedEmailItem;
  onMutated: () => void;
  onDraftReply?: (draft: { to: string; subject: string; body: string }) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleDecision = async (decision: "approve" | "reject") => {
    if (!item.card_id) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await decideApprovalCard(item.card_id, decision);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice(decision === "approve" ? "Approved and queued for send." : "Draft dismissed.");
    onMutated();
  };

  return (
    <div data-unified-email-detail className="flex h-full min-h-0 flex-col overflow-y-auto px-5 py-4 text-content">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <Mail className="mt-0.5 size-4 shrink-0 text-content/45" strokeWidth={1.75} />
          <div className="min-w-0">
            <h2 className="text-[14px] font-semibold break-words">{item.subject || "(no subject)"}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-content/60">
              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${providerChipClass(item.provider)}`}>
                {item.provider}
              </span>
              <span>From</span>
              <PrivateText value={item.from || item.account} label="sender" />
              <span>→ To</span>
              <PrivateText value={item.to} label="recipient" />
              {item.timestamp_unix ? <span>· {formatUnix(item.timestamp_unix)}</span> : null}
            </p>
          </div>
        </div>
        {item.folder === "draft" && item.card_id ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={busy}
              title="Approve and send email"
              aria-label="Approve and send email"
              onClick={() => void handleDecision("approve")}
              className="grid size-7 shrink-0 place-items-center rounded-md bg-accent text-white hover:opacity-90 disabled:opacity-45"
            >
              <Check className="size-3.5" strokeWidth={2} />
            </button>
            <button
              type="button"
              disabled={busy}
              title="Discard draft"
              aria-label="Discard draft"
              onClick={() => void handleDecision("reject")}
              className="grid size-7 shrink-0 place-items-center rounded-md border border-content/15 text-content/70 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-45"
            >
              <Trash2 className="size-3.5" strokeWidth={1.75} />
            </button>
          </div>
        ) : item.folder === "incoming" && onDraftReply && item.from ? (
          <button
            type="button"
            title="Draft reply"
            aria-label="Draft reply"
            onClick={() => {
              const subj = item.subject || "";
              onDraftReply({
                to: item.from,
                subject: /^re:/i.test(subj) ? subj : `Re: ${subj}`,
                body: "",
              });
            }}
            className="grid size-7 shrink-0 place-items-center rounded-md border border-accent/35 bg-accent/15 text-accent transition-colors hover:bg-accent/25"
          >
            <PenLine className="size-3.5" strokeWidth={1.75} />
          </button>
        ) : null}
      </div>

      {notice ? (
        <p className="mt-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[12px] text-emerald-300">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[12px] text-rose-300">
          {error}
        </p>
      ) : null}

      <pre className="mt-4 whitespace-pre-wrap break-words rounded-lg border border-stroke/60 bg-content/[0.02] p-3.5 font-sans text-[12.5px] leading-relaxed text-content/85">
        {item.body || item.snippet || "(empty body)"}
      </pre>
    </div>
  );
}

export function EmailComposePane({
  initialTo = "",
  initialSubject = "",
  initialBody = "",
  onClose,
  onCreated,
}: {
  initialTo?: string;
  initialSubject?: string;
  initialBody?: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [to, setTo] = useState(initialTo);
  const [subject, setSubject] = useState(initialSubject);
  const [body, setBody] = useState(initialBody);
  const [provider, setProvider] = useState<"resend" | "gmail" | "email">("resend");
  const [attachmentUrl, setAttachmentUrl] = useState("");
  const [includeBooking, setIncludeBooking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = async (sendNow: boolean) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await createEmailDraft({
      to: to.trim(),
      subject: subject.trim(),
      body: body.trim(),
      provider,
      attachments: attachmentUrl.trim() ? [attachmentUrl.trim()] : [],
      include_booking_link: includeBooking,
      send_now: sendNow,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setNotice(sendNow ? "Email sent and logged under Sent." : "Saved to Drafts (ready for approval).");
    onCreated();
  };

  return (
    <div data-email-compose-pane className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4 text-content">
      <div className="flex items-center justify-between">
        <h2 className="text-[14px] font-semibold">Compose / Draft Email</h2>
        <button
          type="button"
          title="Close composer"
          aria-label="Close composer"
          onClick={onClose}
          className="grid size-6 shrink-0 place-items-center rounded-md text-content/55 hover:bg-content/10 hover:text-content"
        >
          <X className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className="sm:col-span-2 flex flex-col gap-1 text-[11px] text-content/65">
          <span>To</span>
          <input
            type="email"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="founder@example.com"
            className="rounded-md border border-stroke bg-surface px-2.5 py-1.5 text-[12px] text-content"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-content/65">
          <span>Account / Provider</span>
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as typeof provider)}
            className="rounded-md border border-stroke bg-surface px-2.5 py-1.5 text-[12px] text-content"
          >
            <option value="resend">Resend (Primary)</option>
            <option value="gmail">Gmail</option>
            <option value="email">IMAP / SMTP</option>
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1 text-[11px] text-content/65">
        <span>Subject</span>
        <input
          type="text"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder="Free Pro credits to try Watchman"
          className="rounded-md border border-stroke bg-surface px-2.5 py-1.5 text-[12px] text-content"
        />
      </label>
      <label className="flex flex-col gap-1 text-[11px] text-content/65">
        <span>Message</span>
        <textarea
          rows={7}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Write your email or reply…"
          className="rounded-md border border-stroke bg-surface p-2.5 text-[12px] text-content"
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex flex-1 min-w-[200px] items-center gap-1.5 rounded-md border border-stroke bg-surface px-2 py-1 text-[11.5px] text-content/75">
          <Link2 className="size-3.5 shrink-0 text-content/45" />
          <input
            type="url"
            value={attachmentUrl}
            onChange={(e) => setAttachmentUrl(e.target.value)}
            placeholder="Attach post link, demo video URL, or doc link (optional)"
            className="w-full bg-transparent text-[11.5px] text-content outline-none placeholder:text-content/40"
          />
        </label>
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-content/75">
          <input
            type="checkbox"
            checked={includeBooking}
            onChange={(e) => setIncludeBooking(e.target.checked)}
          />
          <Calendar className="size-3.5 text-accent" />
          <span>Attach free slots &amp; booking link</span>
        </label>
      </div>
      {notice ? (
        <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[12px] text-emerald-300">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[12px] text-rose-300">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={busy || !to.trim() || !body.trim()}
          onClick={() => void submit(false)}
          className="rounded-md border border-stroke bg-content/5 px-3 py-1.5 text-[12px] font-medium text-content hover:bg-content/10 disabled:opacity-45"
        >
          Save as Draft
        </button>
        <button
          type="button"
          disabled={busy || !to.trim() || !body.trim()}
          onClick={() => void submit(true)}
          className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-45"
        >
          <Send className="size-3.5" />
          <span>Send Now</span>
        </button>
      </div>
    </div>
  );
}
