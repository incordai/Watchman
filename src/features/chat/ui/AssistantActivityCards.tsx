// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CONNECTOR_BRAND_META,
  ConnectorBrandIcon,
  normalizeConnectorBrand,
} from "../../../shared/ui/ConnectorBrandIcon";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  PenLine,
  Sparkles,
  Undo2,
  X,
} from "../../../shared/ui/icons";
import {
  decideApprovalCard,
  fetchDailyFeed,
  promoteEarnedAutonomy,
  undoActionCard,
  type ActivityCard,
  type EarnedAutonomySuggestion,
} from "../model/inagentClient";

/*
 * Daily Autonomous Personal Assistant feed cards rendered inside the standalone
 * Personal Chat window (`GET /v1/personal/feed?date=YYYY-MM-DD`).
 *
 * Renders brand-icon Receipt, Draft Approval, Watch/Trend/Calendar cards, and
 * Earned Autonomy promotion banners. Returns `null` when empty or offline.
 */

export interface AssistantActivityCardsProps {
  /** Local `"YYYY-MM-DD"` date of the currently selected Personal Chat thread. */
  date: string;
  /** Incrementing token to trigger a fresh feed load (e.g. after send or "Sync Watch & DNA"). */
  refreshToken?: number;
  /** Populates the Chat composer with a 1-tap draft prompt from Watch/Trend/Calendar cards. */
  onAskToDraft?: (prompt: string) => void;
  /** Optional clock override for deterministic unit tests (epoch seconds). */
  nowUnix?: () => number;
}

function defaultNowUnix(): number {
  return Math.floor(Date.now() / 1000);
}

function formatCardTimestamp(card: ActivityCard): string {
  if (card.timestamp) {
    const parsed = Date.parse(card.timestamp);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    return card.timestamp;
  }
  if (card.created_at_unix && card.created_at_unix > 0) {
    return new Date(card.created_at_unix * 1000).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return "";
}

function formatCountdown(secondsLeft: number): string {
  const s = Math.max(0, Math.ceil(secondsLeft));
  if (s >= 60) {
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${mins}m ${String(rem).padStart(2, "0")}s`;
  }
  return `${s}s`;
}

function buildAskToDraftPrompt(card: ActivityCard): string {
  const brand = CONNECTOR_BRAND_META[normalizeConnectorBrand(card.connector)].label;
  if (card.kind === "calendar") {
    return `Draft a ${brand} reply or agenda note for "${card.title}"${card.body ? `: ${card.body}` : ""}.`;
  }
  if (card.kind === "trend") {
    return `Draft a short post or commentary in my voice about this ${brand} trend — "${card.title}"${card.body ? `: ${card.body}` : ""}.`;
  }
  return `Draft a ${brand} reply to "${card.title}"${card.body ? ` (${card.body})` : ""}.`;
}

function ConnectorPill({ connector }: { connector: string }) {
  const brandId = normalizeConnectorBrand(connector);
  const meta = CONNECTOR_BRAND_META[brandId];
  return (
    <span
      data-connector-pill={brandId}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${meta.badgeBgClass} ${meta.accentClass}`}
    >
      <ConnectorBrandIcon brand={connector} className="size-3.5 shrink-0" />
      <span>{meta.label}</span>
    </span>
  );
}

function ReceiptCardRow({
  card,
  nowSec,
  busy,
  error,
  onUndo,
}: {
  card: ActivityCard;
  nowSec: number;
  busy: boolean;
  error?: string;
  onUndo: (card: ActivityCard) => void;
}) {
  const undoUntil = card.undo_until_unix ?? 0;
  const remaining = undoUntil > nowSec ? undoUntil - nowSec : 0;
  const canUndo = card.status === "scheduled_undo" && remaining > 0 && Boolean(card.action_id || card.id);
  const timeText = formatCardTimestamp(card);

  const statusBadge =
    card.status === "undone"
      ? { label: "Undone", cls: "bg-content/10 text-content/65" }
      : canUndo
        ? { label: `Sending in ${formatCountdown(remaining)}`, cls: "border border-amber-500/35 bg-amber-500/15 text-amber-600 dark:text-amber-400" }
        : { label: "Sent", cls: "border border-emerald-500/35 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" };

  return (
    <article
      data-activity-card={card.id}
      data-activity-kind="receipt"
      data-activity-status={card.status}
      className="rounded-lg border border-stroke bg-content/[0.03] px-3 py-2 text-[12px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <ConnectorPill connector={card.connector} />
          <span className="font-medium text-content truncate">{card.title}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            data-receipt-status={card.id}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${statusBadge.cls}`}
          >
            {canUndo ? <Clock className="h-3 w-3" aria-hidden="true" /> : null}
            <span>{statusBadge.label}</span>
          </span>
          {timeText ? <span className="text-[10.5px] text-content/45">{timeText}</span> : null}
        </div>
      </div>

      {card.body ? (
        <p className="mt-1.5 whitespace-pre-wrap rounded-md bg-content/[0.04] px-2.5 py-1.5 text-[11.5px] leading-snug text-content/85">
          {card.body}
        </p>
      ) : null}

      {canUndo ? (
        <div className="mt-2 flex items-center justify-end gap-2">
          <button
            type="button"
            data-card-undo={card.id}
            disabled={busy}
            onClick={() => onUndo(card)}
            className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300"
          >
            <Undo2 className="h-3 w-3" aria-hidden="true" />
            <span>{busy ? "Undoing…" : `Undo (${formatCountdown(remaining)})`}</span>
          </button>
        </div>
      ) : null}

      {error ? (
        <p data-card-error={card.id} className="mt-1.5 text-[11px] text-red-500">
          {error}
        </p>
      ) : null}
    </article>
  );
}

function DraftApprovalCardRow({
  card,
  busy,
  error,
  onDecide,
}: {
  card: ActivityCard;
  busy: boolean;
  error?: string;
  onDecide: (card: ActivityCard, decision: "approve" | "reject", editedBody?: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(card.body);

  useEffect(() => {
    setDraftText(card.body);
  }, [card.body]);

  const isPending = card.status === "pending_approval";
  const timeText = formatCardTimestamp(card);

  return (
    <article
      data-activity-card={card.id}
      data-activity-kind="draft"
      data-activity-status={card.status}
      className="rounded-lg border border-accent/35 bg-accent/[0.04] px-3 py-2 text-[12px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <ConnectorPill connector={card.connector} />
          <span className="font-medium text-content truncate">{card.title}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            data-draft-status={card.id}
            className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
              isPending
                ? "border border-accent/40 bg-accent/15 text-accent"
                : card.status === "rejected"
                  ? "bg-content/10 text-content/60"
                  : "border border-emerald-500/35 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
            }`}
          >
            {isPending
              ? "Pending approval"
              : card.status === "rejected"
                ? "Rejected"
                : card.status === "sent"
                  ? "Sent"
                  : "Approved"}
          </span>
          {timeText ? <span className="text-[10.5px] text-content/45">{timeText}</span> : null}
        </div>
      </div>

      {editing && isPending ? (
        <textarea
          data-card-edit-input={card.id}
          aria-label={`Edit draft for ${card.title}`}
          value={draftText}
          onChange={(e) => setDraftText(e.target.value)}
          rows={3}
          className="mt-1.5 w-full rounded-md border border-stroke bg-surface px-2.5 py-1.5 text-[12px] text-content focus:border-accent focus:outline-none"
        />
      ) : card.body ? (
        <p className="mt-1.5 whitespace-pre-wrap rounded-md bg-content/[0.04] px-2.5 py-1.5 text-[11.5px] leading-snug text-content/85">
          {draftText}
        </p>
      ) : null}

      {isPending ? (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            data-card-edit-toggle={card.id}
            disabled={busy}
            onClick={() => setEditing((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-stroke bg-content/5 px-2 py-1 text-[11px] font-medium text-content/75 hover:bg-content/10 hover:text-content disabled:opacity-50"
          >
            <PenLine className="h-3 w-3" aria-hidden="true" />
            <span>{editing ? "Done editing" : "Edit"}</span>
          </button>
          <button
            type="button"
            data-card-reject={card.id}
            disabled={busy}
            onClick={() => onDecide(card, "reject")}
            className="inline-flex items-center gap-1 rounded-md border border-stroke bg-content/5 px-2.5 py-1 text-[11px] font-medium text-content/75 hover:bg-content/10 hover:text-content disabled:opacity-50"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            <span>Reject</span>
          </button>
          <button
            type="button"
            data-card-approve={card.id}
            disabled={busy}
            onClick={() => {
              const trimmed = draftText.trim();
              const editedBody = trimmed !== card.body.trim() ? trimmed : undefined;
              onDecide(card, "approve", editedBody);
            }}
            className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <Check className="h-3 w-3" aria-hidden="true" />
            <span>{busy ? "Sending…" : "Approve & Send"}</span>
          </button>
        </div>
      ) : null}

      {error ? (
        <p data-card-error={card.id} className="mt-1.5 text-[11px] text-red-500">
          {error}
        </p>
      ) : null}
    </article>
  );
}

function WatchTrendCalendarCardRow({
  card,
  onAskToDraft,
  onDismiss,
}: {
  card: ActivityCard;
  onAskToDraft?: (prompt: string) => void;
  onDismiss: (id: string) => void;
}) {
  const kindLabel =
    card.kind === "trend" ? "Trend" : card.kind === "calendar" ? "Calendar" : "Watch";
  const timeText = formatCardTimestamp(card);

  return (
    <article
      data-activity-card={card.id}
      data-activity-kind={card.kind}
      data-activity-status={card.status}
      className="rounded-lg border border-stroke bg-content/[0.03] px-3 py-2 text-[12px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <ConnectorPill connector={card.connector} />
          <span className="rounded bg-content/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-content/70">
            {kindLabel}
          </span>
          <span className="font-medium text-content truncate">{card.title}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {timeText ? <span className="text-[10.5px] text-content/45">{timeText}</span> : null}
          <button
            type="button"
            data-card-dismiss={card.id}
            aria-label={`Dismiss ${card.title}`}
            onClick={() => onDismiss(card.id)}
            className="rounded p-0.5 text-content/45 hover:bg-content/10 hover:text-content"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {card.body ? (
        <p className="mt-1 text-[11.5px] leading-snug text-content/75">{card.body}</p>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
        <button
          type="button"
          data-card-ask-draft={card.id}
          onClick={() => onAskToDraft?.(buildAskToDraftPrompt(card))}
          className="inline-flex items-center gap-1 rounded-md border border-accent/35 bg-accent/10 px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-accent/20"
        >
          <Sparkles className="h-3 w-3" aria-hidden="true" />
          <span>Ask assistant to draft</span>
        </button>
      </div>
    </article>
  );
}

function EarnedAutonomyBanner({
  suggestion,
  busy,
  onDecide,
}: {
  suggestion: EarnedAutonomySuggestion;
  busy: boolean;
  onDecide: (suggestion: EarnedAutonomySuggestion, accept: boolean) => void;
}) {
  return (
    <div
      data-earned-autonomy={suggestion.id}
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent/[0.06] px-3 py-2 text-[12px]"
      role="region"
      aria-label={`Earned autonomy suggestion for ${suggestion.contact_name}`}
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <ConnectorPill connector={suggestion.connector} />
        <div className="min-w-0">
          <div className="font-medium text-content">
            {suggestion.contact_name} — {suggestion.clean_approvals}/{suggestion.required_approvals} clean approvals
          </div>
          <div className="text-[11px] text-content/65">
            {suggestion.reason || "Promote to auto-reply with an undo countdown window, or keep requiring draft approval."}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          data-autonomy-keep-draft={suggestion.id}
          disabled={busy}
          onClick={() => onDecide(suggestion, false)}
          className="rounded-md border border-stroke bg-content/5 px-2 py-1 text-[11px] font-medium text-content/75 hover:bg-content/10 hover:text-content disabled:opacity-50"
        >
          Keep Draft
        </button>
        <button
          type="button"
          data-autonomy-promote={suggestion.id}
          disabled={busy}
          onClick={() => onDecide(suggestion, true)}
          className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          Promote to Auto-Reply
        </button>
      </div>
    </div>
  );
}

export function AssistantActivityCards({
  date,
  refreshToken = 0,
  onAskToDraft,
  nowUnix = defaultNowUnix,
}: AssistantActivityCardsProps) {
  const [cards, setCards] = useState<ActivityCard[]>([]);
  const [earnedAutonomy, setEarnedAutonomy] = useState<EarnedAutonomySuggestion[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [collapsed, setCollapsed] = useState(false);
  const [nowSec, setNowSec] = useState<number>(() => nowUnix());

  const loadFeed = useCallback(
    async (signal?: AbortSignal) => {
      const res = await fetchDailyFeed(date, signal);
      if (signal?.aborted || !res.ok) return;
      setCards(res.data.cards);
      setEarnedAutonomy(res.data.earned_autonomy);
    },
    [date],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadFeed(controller.signal);
    return () => controller.abort();
  }, [loadFeed, refreshToken]);

  useEffect(() => {
    const handleFocus = () => {
      void loadFeed();
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [loadFeed]);

  const visibleCards = useMemo(
    () => cards.filter((c) => !dismissedIds.includes(c.id)),
    [cards, dismissedIds],
  );

  const hasActiveCountdown = useMemo(
    () =>
      visibleCards.some(
        (c) =>
          c.kind === "receipt" &&
          c.status === "scheduled_undo" &&
          (c.undo_until_unix ?? 0) > nowSec,
      ),
    [visibleCards, nowSec],
  );

  useEffect(() => {
    if (!hasActiveCountdown) return;
    const timer = window.setInterval(() => {
      setNowSec(nowUnix());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveCountdown, nowUnix]);

  const pendingApprovalsCount = useMemo(
    () => visibleCards.filter((c) => c.kind === "draft" && c.status === "pending_approval").length,
    [visibleCards],
  );

  const handleDecideApproval = useCallback(
    async (card: ActivityCard, decision: "approve" | "reject", editedBody?: string) => {
      const numericId = card.card_id ?? Number(card.id);
      if (!Number.isFinite(numericId)) return;

      setBusyIds((prev) => ({ ...prev, [card.id]: true }));
      setCardErrors((prev) => {
        const next = { ...prev };
        delete next[card.id];
        return next;
      });

      const res = await decideApprovalCard(
        numericId,
        decision,
        card.payload_sha256 ?? undefined,
        editedBody,
      );

      setBusyIds((prev) => ({ ...prev, [card.id]: false }));
      if (!res.ok) {
        setCardErrors((prev) => ({ ...prev, [card.id]: res.error }));
        return;
      }

      if (
        decision === "approve" &&
        res.data.dispatch_result &&
        !res.data.dispatch_result.dispatched &&
        res.data.dispatch_result.note
      ) {
        setCardErrors((prev) => ({
          ...prev,
          [card.id]: res.data.dispatch_result?.note ?? "",
        }));
      }

      setCards((prev) =>
        prev.map((c) => {
          if (c.id !== card.id) return c;
          const nextStatus = res.data.status;
          const updatedBody = editedBody !== undefined ? editedBody : c.body;
          if (decision === "approve" && nextStatus === "scheduled_undo" && res.data.undo_until_unix) {
            return {
              ...c,
              kind: "receipt",
              status: "scheduled_undo",
              body: updatedBody,
              action_id: res.data.action_id ?? c.action_id,
              undo_until_unix: res.data.undo_until_unix,
            };
          }
          return {
            ...c,
            status: nextStatus,
            body: updatedBody,
          };
        }),
      );
      setNowSec(nowUnix());
    },
    [nowUnix],
  );

  const handleUndoAction = useCallback(async (card: ActivityCard) => {
    const actionId = card.action_id || card.id;
    setBusyIds((prev) => ({ ...prev, [card.id]: true }));
    setCardErrors((prev) => {
      const next = { ...prev };
      delete next[card.id];
      return next;
    });

    const res = await undoActionCard(actionId);
    setBusyIds((prev) => ({ ...prev, [card.id]: false }));
    if (!res.ok) {
      setCardErrors((prev) => ({ ...prev, [card.id]: res.error }));
      return;
    }

    setCards((prev) =>
      prev.map((c) =>
        c.id === card.id
          ? { ...c, status: res.data.status || "undone", undo_until_unix: null }
          : c,
      ),
    );
  }, []);

  const handlePromoteAutonomy = useCallback(
    async (suggestion: EarnedAutonomySuggestion, accept: boolean) => {
      setBusyIds((prev) => ({ ...prev, [suggestion.id]: true }));
      const res = await promoteEarnedAutonomy(suggestion.connector, suggestion.contact_key, accept);
      setBusyIds((prev) => ({ ...prev, [suggestion.id]: false }));
      if (res.ok) {
        setEarnedAutonomy((prev) => prev.filter((item) => item.id !== suggestion.id));
      }
    },
    [],
  );

  const handleDismissCard = useCallback((id: string) => {
    setDismissedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  const totalCount = visibleCards.length + earnedAutonomy.length;
  if (totalCount === 0) return null;

  return (
    <section
      data-assistant-activity-cards
      aria-label="Daily assistant activity"
      className="max-h-[44%] shrink-0 overflow-y-auto border-b border-stroke bg-content/[0.015] px-3 py-2"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          data-activity-cards-toggle
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
          className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-content/75 hover:text-content"
        >
          <span>Activity · {date}</span>
          <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] font-semibold text-content/75">
            {totalCount}
          </span>
          {pendingApprovalsCount > 0 ? (
            <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
              {pendingApprovalsCount} pending
            </span>
          ) : null}
          {collapsed ? (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      {!collapsed ? (
        <div className="mt-2 flex flex-col gap-2">
          {earnedAutonomy.map((suggestion) => (
            <EarnedAutonomyBanner
              key={suggestion.id}
              suggestion={suggestion}
              busy={Boolean(busyIds[suggestion.id])}
              onDecide={(s, accept) => void handlePromoteAutonomy(s, accept)}
            />
          ))}

          {visibleCards.map((card) => {
            if (card.kind === "receipt") {
              return (
                <ReceiptCardRow
                  key={card.id}
                  card={card}
                  nowSec={nowSec}
                  busy={Boolean(busyIds[card.id])}
                  error={cardErrors[card.id]}
                  onUndo={(c) => void handleUndoAction(c)}
                />
              );
            }
            if (card.kind === "draft") {
              return (
                <DraftApprovalCardRow
                  key={card.id}
                  card={card}
                  busy={Boolean(busyIds[card.id])}
                  error={cardErrors[card.id]}
                  onDecide={(c, decision, editedBody) =>
                    void handleDecideApproval(c, decision, editedBody)
                  }
                />
              );
            }
            return (
              <WatchTrendCalendarCardRow
                key={card.id}
                card={card}
                onAskToDraft={onAskToDraft}
                onDismiss={handleDismissCard}
              />
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
