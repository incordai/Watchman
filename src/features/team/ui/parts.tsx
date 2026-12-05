// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useContext, useState, type ReactNode } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { Check, Copy, LoaderCircle } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { PrivateText } from "../../../shared/ui/PrivateText";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { InfoTooltip, InsideSettingsTab } from "../../settings/ui/settingsControls";

/* Settings › Team's small building blocks, in the Settings pages' visual family. */

export const INPUT =
  "h-8 w-full min-w-0 rounded-md border border-content/10 bg-transparent px-2.5 text-[12.5px] text-content placeholder:text-content/35 focus:border-accent/60 focus:outline-none";

/** The team pages' actions: the app's buttons (`.btn`, styles/index.css). */
export const SECONDARY_BUTTON = "btn btn-sm";
export const PRIMARY_BUTTON = "btn btn-primary btn-sm";
export const DANGER_BUTTON = "btn btn-danger btn-sm";

/** A titled group: a heading with tooltip explanation, then its rows in one bordered card. */
export function Card({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const insideTab = useContext(InsideSettingsTab);
  const tooltip = typeof description === "string" ? description : undefined;
  return (
    <section>
      {!insideTab || action ? (
        <div className="flex items-center justify-between gap-3 pb-2.5">
          {!insideTab ? (
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <h2 className="text-[13px] font-semibold text-content">{title}</h2>
              {tooltip ? <InfoTooltip text={tooltip} /> : null}
            </div>
          ) : (
            <div className="flex min-w-0 items-center">
              {tooltip ? <InfoTooltip text={tooltip} /> : null}
            </div>
          )}
          {action}
        </div>
      ) : null}
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">{children}</div>
    </section>
  );
}

/** One row: what it is on the left (explanation in tooltip when string), its control on the right. */
export function Row({
  label,
  description,
  status,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  status?: ReactNode;
  children?: ReactNode;
}) {
  const tooltip = typeof description === "string" ? description : undefined;
  const fallbackStatus = !status && description && typeof description !== "string" ? description : undefined;
  const shownStatus = status ?? fallbackStatus;
  return (
    <div className="flex items-start gap-6 border-b border-content/5 px-4 py-3.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[13px] font-medium text-content">
          <span className="min-w-0">{label}</span>
          {tooltip ? <InfoTooltip text={tooltip} /> : null}
        </div>
        {shownStatus ? (
          <div className="mt-1 text-[12px] leading-relaxed text-content/45">{shownStatus}</div>
        ) : null}
      </div>
      {children ? <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{children}</div> : null}
    </div>
  );
}

/** A block inside a card, for content that is not a label/control pair. */
export function Block({ children }: { children: ReactNode }) {
  return <div className="border-b border-content/5 px-4 py-3.5 last:border-b-0">{children}</div>;
}

export function Notice({ tone = "neutral", children }: { tone?: "neutral" | "warn" | "danger" | "ok"; children: ReactNode }) {
  const colors = {
    neutral: "border-content/10 bg-content/3 text-content/65",
    warn: "border-amber-500/25 bg-amber-500/8 text-amber-400",
    danger: "border-red-400/25 bg-red-400/8 text-red-400",
    ok: "border-emerald-500/25 bg-emerald-500/8 text-emerald-400",
  }[tone];
  return <div className={`rounded-lg border px-3 py-2 text-[12px] leading-relaxed ${colors}`}>{children}</div>;
}

/** A secret or code masked by default with a View/Hide toggle and a copy button. */
export function SecretBox({ label, value, warning }: { label?: string; value: string; warning?: string }) {
  const [copied, setCopied] = useState<"yes" | null>(null);
  const copy = () =>
    copyText(value).then(
      () => {
        clearError("team:copy");
        setCopied("yes");
        window.setTimeout(() => setCopied(null), 1600);
      },
      () => reportError("team:copy", "Couldn't copy", { say: "The text was not copied. Select it and copy it by hand." }),
    );
  return (
    <div className="space-y-1.5">
      {label ? <div className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-content/45">{label}</div> : null}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 rounded-md border border-content/10 bg-background-base/60 px-2.5 py-1.5 font-mono text-[11.5px] text-content/90">
          <PrivateText
            value={value}
            label={label ?? "secret"}
            mode="dots"
            showEye
            alwaysMask
            className="w-full justify-between"
          />
        </div>
        <button type="button" className={SECONDARY_BUTTON} onClick={() => void copy()}>
          {copied === "yes" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied === "yes" ? "Copied" : "Copy"}
        </button>
      </div>
      {warning ? <div className="text-[11.5px] text-amber-400">{warning}</div> : null}
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 px-4 py-3.5 text-[12px] text-content/50">
      <LoaderCircle className="size-3.5 animate-spin" />
      {label}
    </div>
  );
}

/**
 * Asks before a step that cannot be taken back. With `requireText`, the button
 * stays off until that exact text is typed — for deleting a whole team.
 */
export function ConfirmDialog({
  title,
  body,
  detail,
  confirmLabel,
  cancelLabel = "Cancel",
  danger = false,
  requireText,
  onConfirm,
  onCancel,
  children,
}: {
  title: string;
  body: string;
  /**
   * Structured content under the body: the admin card's labelled quote,
   * folder, warning, SHA-256 and command (`App.tsx`, `agentTools.ts`
   * adminCard; security review, 2026-10-24), which one string cannot keep
   * apart from Watchman's own words.
   */
  children?: ReactNode;
  /**
   * Exact text shown verbatim under the body, such as the command an agent
   * asks to run as administrator (`App.tsx`, `agentTools.ts` terminal.run_admin).
   */
  detail?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  requireText?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  const ready = !requireText || typed.trim() === requireText;
  return (
    <Modal title={title} size="sm" onClose={onCancel}>
      <div className="space-y-3 px-5 pb-5">
        <p className="text-[12.5px] leading-relaxed text-content/65">{body}</p>
        {children}
        {detail ? (
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md bg-content/5 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-content/85">
            {detail}
          </pre>
        ) : null}
        {requireText ? (
          <label className="block space-y-1.5">
            <span className="text-[11.5px] text-content/50">
              Type <span className="font-medium text-content">{requireText}</span> to confirm
            </span>
            <input className={INPUT} autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className={SECONDARY_BUTTON} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={danger ? DANGER_BUTTON : PRIMARY_BUTTON}
            disabled={!ready}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export interface PendingConfirm {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  requireText?: string;
  run: () => void;
}
