// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CONNECTOR_BRAND_META,
  ConnectorBrandIcon,
  type ConnectorBrandId,
} from "../../../shared/ui/ConnectorBrandIcon";
import { PrivateText } from "../../../shared/ui/PrivateText";
import { playCue } from "../model/sounds";
import { Group, InfoTooltip } from "./settingsControls";

export const INAGENT_ORIGIN = "http://127.0.0.1:9186";
export const PERMISSIONS_PATH = "/v1/personal/connectors/permissions";
export const PROMOTE_PATH = "/v1/personal/connectors/permissions/promote";

export const LINKEDIN_REPLY_LOCK_REASON =
  "LinkedIn prohibits automated replies under platform policy — Draft & manual send only.";

export type AssistantConnectorId =
  | "whatsapp"
  | "resend"
  | "gmail"
  | "email"
  | "x"
  | "github"
  | "linkedin"
  | "telegram"
  | "discord"
  | "calendar";

export type PermissionField = "watch" | "draft" | "reply";

export interface ConnectorPermission {
  connector: AssistantConnectorId;
  label: string;
  watch: boolean;
  draft: boolean;
  reply: boolean;
  replyLocked: boolean;
  replyLockReason?: string;
  autoReplyUndoSecs?: number;
  perContactReply: string[];
}

export interface EarnedAutonomyRecommendation {
  id: string;
  connector: AssistantConnectorId;
  contactKey: string;
  contactName: string;
  approvedUnchanged: number;
  totalDrafts: number;
  message: string;
}

export interface InagentHttpResponse {
  status: number;
  ok: boolean;
  body: string;
}

export type InagentTransport = (req: {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: string;
}) => Promise<InagentHttpResponse>;

const CONNECTOR_ORDER: readonly {
  connector: AssistantConnectorId;
  label: string;
  hint: string;
  replyLocked?: boolean;
  replyLockReason?: string;
}[] = [
  { connector: "whatsapp", label: "WhatsApp", hint: "Chats & personal threads" },
  { connector: "resend", label: "Resend", hint: "Inbound, drafts & outbound domain email" },
  { connector: "gmail", label: "Gmail", hint: "Google inbox & threads" },
  { connector: "email", label: "Email", hint: "IMAP & SMTP mailboxes" },
  { connector: "x", label: "X", hint: "Mentions, DMs & trends" },
  { connector: "github", label: "GitHub", hint: "Issues, PRs & repo activity" },
  {
    connector: "linkedin",
    label: "LinkedIn",
    hint: "Draft & manual send only",
    replyLocked: true,
    replyLockReason: LINKEDIN_REPLY_LOCK_REASON,
  },
  { connector: "telegram", label: "Telegram", hint: "Direct chats & channels" },
  { connector: "discord", label: "Discord", hint: "Servers, GitHub updates & voice notes" },
  { connector: "calendar", label: "Calendar", hint: "Apple & Google schedules" },
];

const CONNECTOR_SET = new Set<string>(CONNECTOR_ORDER.map((c) => c.connector));

function defaultPermissions(): ConnectorPermission[] {
  return CONNECTOR_ORDER.map((entry) => ({
    connector: entry.connector,
    label: entry.label,
    watch: false,
    draft: false,
    reply: false,
    replyLocked: Boolean(entry.replyLocked),
    replyLockReason: entry.replyLockReason,
    autoReplyUndoSecs: 30,
    perContactReply: [],
  }));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

function readBool(obj: Record<string, unknown>, ...keys: string[]): boolean | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

function readNumber(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function normalizeConnectorId(raw: string): AssistantConnectorId | null {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (CONNECTOR_SET.has(key)) return key as AssistantConnectorId;
  if (key === "twitter") return "x";
  if (key === "imap" || key === "smtp" || key === "mail") return "email";
  if (key === "apple_calendar" || key === "google_calendar" || key === "gcal") return "calendar";
  return null;
}

function parseErrorText(body: string, fallback: string): string {
  try {
    const parsed = asRecord(JSON.parse(body));
    if (parsed) {
      const error = readString(parsed, "error", "message");
      const guide = readString(parsed, "guide", "next_step", "nextStep");
      if (error && guide && guide !== error) return `${error} ${guide}`;
      if (error) return error;
    }
  } catch {
    // Non-JSON error body; fall through.
  }
  const trimmed = body.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

export function normalizePermissionsPayload(raw: unknown): {
  permissions: ConnectorPermission[];
  recommendations: EarnedAutonomyRecommendation[];
} {
  const baseMap = new Map<AssistantConnectorId, ConnectorPermission>(
    defaultPermissions().map((item) => [item.connector, item]),
  );

  const root = asRecord(raw);
  const rawList = Array.isArray(raw)
    ? raw
    : root && Array.isArray(root.connectors)
      ? root.connectors
      : root && Array.isArray(root.permissions)
        ? root.permissions
        : [];

  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const rawId = readString(rec, "connector", "id", "channel", "name");
    if (!rawId) continue;
    const id = normalizeConnectorId(rawId);
    if (!id) continue;
    const existing = baseMap.get(id)!;
    const replyLockReason =
      readString(rec, "reply_locked_reason", "replyLockReason", "reply_lock_reason") ??
      (id === "linkedin" ? LINKEDIN_REPLY_LOCK_REASON : existing.replyLockReason);
    const replyLocked =
      id === "linkedin" ||
      Boolean(replyLockReason) ||
      (readBool(rec, "replyLocked", "reply_locked") ?? existing.replyLocked);
    const rawContacts = Array.isArray(rec.per_contact_reply)
      ? rec.per_contact_reply
      : Array.isArray(rec.perContactReply)
        ? rec.perContactReply
        : [];
    const perContactReply = replyLocked
      ? []
      : rawContacts.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
    baseMap.set(id, {
      ...existing,
      watch: readBool(rec, "watch") ?? existing.watch,
      draft: readBool(rec, "draft") ?? existing.draft,
      reply: replyLocked ? false : (readBool(rec, "reply", "autoReply", "auto_reply") ?? existing.reply),
      replyLocked,
      replyLockReason,
      autoReplyUndoSecs:
        readNumber(rec, "undo_window_secs", "autoReplyUndoSecs", "auto_reply_undo_secs") ??
        existing.autoReplyUndoSecs,
      perContactReply,
    });
  }

  const rawRecs =
    root && Array.isArray(root.recommendations)
      ? root.recommendations
      : root && Array.isArray(root.earnedAutonomy)
        ? root.earnedAutonomy
        : root && Array.isArray(root.earned_autonomy)
          ? root.earned_autonomy
          : root && Array.isArray(root.suggestions)
            ? root.suggestions
            : [];

  const recommendations: EarnedAutonomyRecommendation[] = [];
  for (let i = 0; i < rawRecs.length; i += 1) {
    const rec = asRecord(rawRecs[i]);
    if (!rec) continue;
    const rawConnector = readString(rec, "connector", "channel");
    if (!rawConnector) continue;
    const connector = normalizeConnectorId(rawConnector);
    if (!connector) continue;
    const contactName =
      readString(rec, "contact_name", "contactName", "contact", "recipient", "peer", "contact_key", "contactKey") ??
      "this contact";
    const contactKey =
      readString(rec, "contact_key", "contactKey") ?? contactName.trim().toLowerCase();
    const approvedUnchanged =
      readNumber(
        rec,
        "consecutive_clean_approvals",
        "consecutiveCleanApprovals",
        "approvedUnchanged",
        "approved_unchanged",
        "approvedCount",
        "approved_count",
      ) ?? 5;
    const totalDrafts =
      readNumber(rec, "totalDrafts", "total_drafts", "totalCount", "total_count") ?? approvedUnchanged;
    const brandLabel = CONNECTOR_BRAND_META[connector as ConnectorBrandId]?.label ?? connector;
    const message =
      readString(rec, "message", "summary", "reason") ??
      `${approvedUnchanged}/${totalDrafts} ${brandLabel} drafts to ${contactName} approved unchanged — Promote to Auto-Reply?`;
    const id = readString(rec, "id") ?? `${connector}:${contactKey}:${i}`;
    recommendations.push({
      id,
      connector,
      contactKey,
      contactName,
      approvedUnchanged,
      totalDrafts,
      message,
    });
  }

  return {
    permissions: CONNECTOR_ORDER.map((entry) => baseMap.get(entry.connector)!),
    recommendations,
  };
}

function hasTauriInternals(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export async function defaultInagentTransport(req: {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: string;
}): Promise<InagentHttpResponse> {
  try {
    const result = await invoke<InagentHttpResponse>("inagent_http", {
      method: req.method,
      path: req.path,
      body: req.body ?? null,
    });
    if (result && typeof result.status === "number") {
      return result;
    }
  } catch (err) {
    if (hasTauriInternals()) {
      throw err;
    }
  }

  const res = await fetch(`${INAGENT_ORIGIN}${req.path}`, {
    method: req.method,
    headers: req.body ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
    body: req.body,
  });
  const body = await res.text();
  return { status: res.status, ok: res.ok, body };
}

function renderRecommendationMessage(rec: EarnedAutonomyRecommendation): ReactNode {
  const target = rec.contactName.trim();
  if (!target || !rec.message.includes(target)) return rec.message;
  const parts = rec.message.split(target);
  return parts.map((part, idx) => (
    <span key={idx}>
      {part}
      {idx < parts.length - 1 ? <PrivateText value={target} label="contact" /> : null}
    </span>
  ));
}

function PermissionSwitch({
  connector,
  field,
  label,
  checked,
  disabled = false,
  tooltip,
  onToggle,
}: {
  connector: AssistantConnectorId;
  field: PermissionField;
  label: string;
  checked: boolean;
  disabled?: boolean;
  tooltip?: string;
  onToggle: () => void;
}) {
  return (
    <span title={tooltip} className="inline-flex items-center justify-center">
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        aria-disabled={disabled || undefined}
        disabled={disabled}
        title={tooltip}
        data-connector={connector}
        data-permission={field}
        onClick={() => {
          if (disabled) return;
          playCue("switch");
          onToggle();
        }}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
          checked ? "bg-accent" : "bg-content/20"
        }`}
      >
        <span
          className={`absolute top-0.5 size-4 rounded-full bg-white transition-[left] ${
            checked ? "left-4.5" : "left-0.5"
          }`}
        />
      </button>
    </span>
  );
}

export interface ConnectorAssistantPermissionsProps {
  transport?: InagentTransport;
}

/**
 * Settings › Connectors: 3-level Assistant Permissions (`Watch` / `Draft` / `Reply`)
 * plus Earned Autonomy promotion recommendations backed by Inagent.
 */
export function ConnectorAssistantPermissions({
  transport = defaultInagentTransport,
}: ConnectorAssistantPermissionsProps) {
  const [permissions, setPermissions] = useState<ConnectorPermission[]>(defaultPermissions);
  const [recommendations, setRecommendations] = useState<EarnedAutonomyRecommendation[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<ReactNode | null>(null);
  const transportRef = useRef(transport);
  transportRef.current = transport;

  const loadPermissions = useCallback(async () => {
    setLoading(true);
    try {
      const res = await transportRef.current({ method: "GET", path: PERMISSIONS_PATH });
      if (!res.ok) {
        setError(parseErrorText(res.body, `Inagent returned HTTP ${res.status}.`));
        return;
      }
      const parsed = res.body.trim() ? JSON.parse(res.body) : {};
      const normalized = normalizePermissionsPayload(parsed);
      setPermissions(normalized.permissions);
      setRecommendations(normalized.recommendations);
      setError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(`Could not reach Inagent (${message}). Showing default permissions.`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPermissions();
  }, [loadPermissions]);

  const handleToggle = async (connector: AssistantConnectorId, field: PermissionField) => {
    const prev = permissions;
    const target = prev.find((item) => item.connector === connector);
    if (!target) return;
    if (field === "reply" && target.replyLocked) return;

    const updatedItem: ConnectorPermission = {
      ...target,
      [field]: !target[field],
    };
    const next = prev.map((item) => (item.connector === connector ? updatedItem : item));

    setPermissions(next);
    setError(null);
    setNotice(null);
    setSavingKey(`${connector}:${field}`);

    try {
      const payload = JSON.stringify({
        connector: updatedItem.connector,
        watch: updatedItem.watch,
        draft: updatedItem.draft,
        reply: updatedItem.replyLocked ? false : updatedItem.reply,
      });
      const res = await transportRef.current({
        method: "PUT",
        path: PERMISSIONS_PATH,
        body: payload,
      });
      if (!res.ok) {
        setPermissions(prev);
        setError(parseErrorText(res.body, `Could not save ${target.label} permissions.`));
        return;
      }
      if (res.body.trim().length > 0) {
        try {
          const serverData = asRecord(JSON.parse(res.body));
          if (serverData && (Array.isArray(serverData.connectors) || Array.isArray(serverData.permissions))) {
            const normalized = normalizePermissionsPayload(serverData);
            setPermissions(normalized.permissions);
            if (
              Array.isArray(serverData.recommendations) ||
              Array.isArray(serverData.earnedAutonomy) ||
              Array.isArray(serverData.earned_autonomy)
            ) {
              setRecommendations(normalized.recommendations);
            }
          }
        } catch {
          // Non-JSON acknowledgement keeps optimistic state.
        }
      }
    } catch (err) {
      setPermissions(prev);
      const message = err instanceof Error ? err.message : String(err);
      setError(`Could not save ${target.label} permissions: ${message}`);
    } finally {
      setSavingKey(null);
    }
  };

  const handleRecommendation = async (
    rec: EarnedAutonomyRecommendation,
    action: "promote" | "keep_draft",
  ) => {
    const prevRecs = recommendations;
    const prevPerms = permissions;
    const accept = action === "promote";

    setRecommendations((curr) => curr.filter((item) => item.id !== rec.id));
    if (accept) {
      setPermissions((curr) =>
        curr.map((item) =>
          item.connector === rec.connector && !item.replyLocked
            ? {
                ...item,
                perContactReply: item.perContactReply.includes(rec.contactKey)
                  ? item.perContactReply
                  : [...item.perContactReply, rec.contactKey],
              }
            : item,
        ),
      );
    }
    setError(null);
    setNotice(null);
    setSavingKey(`rec:${rec.id}`);

    try {
      const res = await transportRef.current({
        method: "POST",
        path: PROMOTE_PATH,
        body: JSON.stringify({
          connector: rec.connector,
          contact_key: rec.contactKey,
          accept,
        }),
      });
      if (!res.ok) {
        setRecommendations(prevRecs);
        setPermissions(prevPerms);
        setError(parseErrorText(res.body, "Could not update Earned Autonomy setting."));
        return;
      }
      if (res.body.trim().length > 0) {
        try {
          const serverData = asRecord(JSON.parse(res.body));
          if (serverData) {
            if (Array.isArray(serverData.connectors) || Array.isArray(serverData.permissions)) {
              const normalized = normalizePermissionsPayload(serverData);
              setPermissions(normalized.permissions);
            } else if (serverData.permission) {
              const single = normalizePermissionsPayload({ connectors: [serverData.permission] });
              const updated = single.permissions.find((p) => p.connector === rec.connector);
              if (updated) {
                setPermissions((curr) =>
                  curr.map((item) => (item.connector === rec.connector ? updated : item)),
                );
              }
            }
            if (
              Array.isArray(serverData.recommendations) ||
              Array.isArray(serverData.earnedAutonomy) ||
              Array.isArray(serverData.earned_autonomy)
            ) {
              const normalized = normalizePermissionsPayload(serverData);
              setRecommendations(normalized.recommendations);
            }
          }
        } catch {
          // Keep optimistic update on plain acknowledgement.
        }
      }
      const brandLabel = CONNECTOR_BRAND_META[rec.connector as ConnectorBrandId]?.label ?? rec.connector;
      setNotice(
        accept ? (
          <span className="inline-flex flex-wrap items-center gap-1">
            <span>Promoted {brandLabel} (</span>
            <PrivateText value={rec.contactName} label="contact" />
            <span>) to Auto-Reply with 30s undo.</span>
          </span>
        ) : (
          <span className="inline-flex flex-wrap items-center gap-1">
            <span>Kept {brandLabel} (</span>
            <PrivateText value={rec.contactName} label="contact" />
            <span>) in Draft approval mode.</span>
          </span>
        ),
      );
    } catch (err) {
      setRecommendations(prevRecs);
      setPermissions(prevPerms);
      const message = err instanceof Error ? err.message : String(err);
      setError(`Could not update Earned Autonomy setting: ${message}`);
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <Group
      id="connector-assistant-permissions"
      title="Assistant permissions"
      description="Control how your Personal Assistant uses each connector: Watch reads activity into User DNA, Draft prepares Approval Cards for Chat + phone, and Reply sends autonomously with a 30-second undo window."
      action={
        <button
          type="button"
          onClick={() => void loadPermissions()}
          disabled={loading}
          className="rounded-md border border-content/10 px-2.5 py-1 text-[12px] text-content/70 transition-colors hover:bg-content/10 hover:text-content disabled:opacity-40"
        >
          {loading ? "Loading…" : "Refresh"}
        </button>
      }
    >
      <div data-connector-permissions-matrix>
        {/* Column legend */}
        <div className="grid grid-cols-[minmax(0,1fr)_88px_88px_88px] items-center gap-2 border-b border-content/10 bg-content/[0.02] px-4 py-2.5 text-[11px] font-medium uppercase tracking-wide text-content/50">
          <span>Connector</span>
          <span className="inline-flex items-center justify-center gap-1">
            Watch
            <InfoTooltip text="Read chats, emails, posts & trends and build User DNA." />
          </span>
          <span className="inline-flex items-center justify-center gap-1">
            Draft
            <InfoTooltip text="Prepare replies & send an Approval Card to Chat and your mobile phone." />
          </span>
          <span className="inline-flex items-center justify-center gap-1">
            Reply
            <InfoTooltip text="Autonomous send under your name with a 30s undo window. Locked on LinkedIn per platform policy." />
          </span>
        </div>

        {/* Connector rows */}
        {permissions.map((item) => {
          const meta = CONNECTOR_ORDER.find((c) => c.connector === item.connector);
          const replyTooltip = item.replyLocked
            ? (item.replyLockReason ?? LINKEDIN_REPLY_LOCK_REASON)
            : `Autonomous send on ${item.label} with ${item.autoReplyUndoSecs ?? 30}s undo`;

          return (
            <div
              key={item.connector}
              data-connector-row={item.connector}
              className="grid grid-cols-[minmax(0,1fr)_88px_88px_88px] items-center gap-2 border-b border-content/5 px-4 py-3 last:border-b-0"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-content/10 bg-content/[0.03]">
                  <ConnectorBrandIcon brand={item.connector} className="size-4 shrink-0" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[13px] font-medium text-content">
                    <span className="truncate">{item.label}</span>
                    {item.replyLocked ? (
                      <span
                        title={replyTooltip}
                        className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-500"
                      >
                        Draft only
                      </span>
                    ) : null}
                  </div>
                  {meta?.hint ? (
                    <div className="truncate text-[11px] text-content/45">{meta.hint}</div>
                  ) : null}
                  {item.perContactReply.length > 0 ? (
                    <div
                      data-per-contact-reply={item.connector}
                      className="mt-0.5 flex flex-wrap items-center gap-x-1 text-[11px] text-accent"
                    >
                      <span>Auto-reply contacts:</span>
                      {item.perContactReply.map((contact, idx) => (
                        <span key={contact} className="inline-flex min-w-0 items-center">
                          <PrivateText value={contact} label="contact" />
                          {idx < item.perContactReply.length - 1 ? <span>,</span> : null}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="flex justify-center">
                <PermissionSwitch
                  connector={item.connector}
                  field="watch"
                  label={`${item.label} Watch`}
                  checked={item.watch}
                  disabled={savingKey === `${item.connector}:watch`}
                  tooltip={`Watch ${item.label} to build User DNA`}
                  onToggle={() => void handleToggle(item.connector, "watch")}
                />
              </div>

              <div className="flex justify-center">
                <PermissionSwitch
                  connector={item.connector}
                  field="draft"
                  label={`${item.label} Draft`}
                  checked={item.draft}
                  disabled={savingKey === `${item.connector}:draft`}
                  tooltip={`Prepare ${item.label} drafts & send Approval Card to Chat + phone`}
                  onToggle={() => void handleToggle(item.connector, "draft")}
                />
              </div>

              <div className="flex justify-center">
                <PermissionSwitch
                  connector={item.connector}
                  field="reply"
                  label={`${item.label} Reply`}
                  checked={item.replyLocked ? false : item.reply}
                  disabled={item.replyLocked || savingKey === `${item.connector}:reply`}
                  tooltip={replyTooltip}
                  onToggle={() => void handleToggle(item.connector, "reply")}
                />
              </div>
            </div>
          );
        })}

        {/* Earned Autonomy recommendations */}
        {recommendations.length > 0 ? (
          <div
            data-earned-autonomy
            className="space-y-2 border-t border-content/10 bg-accent/[0.04] px-4 py-3"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wide text-accent">
              Earned Autonomy recommendations
            </div>
            {recommendations.map((rec) => {
              const row = permissions.find((p) => p.connector === rec.connector);
              const locked = Boolean(row?.replyLocked || rec.connector === "linkedin");
              const busy = savingKey === `rec:${rec.id}`;
              return (
                <div
                  key={rec.id}
                  data-earned-autonomy-item={rec.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-content/10 bg-content/[0.03] px-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <ConnectorBrandIcon brand={rec.connector} className="size-4 shrink-0" />
                    <span className="text-[12px] text-content/85">
                      {renderRecommendationMessage(rec)}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || locked}
                      title={locked ? LINKEDIN_REPLY_LOCK_REASON : "Promote this contact to Auto-Reply (30s undo)"}
                      onClick={() => void handleRecommendation(rec, "promote")}
                      className="rounded-md bg-accent px-2.5 py-1 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Promote
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRecommendation(rec, "keep_draft")}
                      className="rounded-md border border-content/15 px-2.5 py-1 text-[12px] text-content/75 transition-colors hover:bg-content/10 hover:text-content disabled:opacity-40"
                    >
                      Keep Draft
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {notice ? (
          <div
            role="status"
            data-permissions-notice
            className="border-t border-content/10 bg-emerald-500/10 px-4 py-2 text-[12px] text-emerald-500"
          >
            {notice}
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            data-permissions-error
            className="border-t border-content/10 bg-amber-500/10 px-4 py-2 text-[12px] text-amber-500"
          >
            {error}
          </div>
        ) : null}
      </div>
    </Group>
  );
}
