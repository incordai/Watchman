// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Inline Haru Surgical Section Editor & Patch Verifier UI
 *
 * Lets users edit a single section/panel of any Note or Explainer Page in place:
 *   - Runs local Haru ($0) on ONLY the target section with hard token cap + hash guard
 *   - Escalates complex edits to Chat with ONLY TOC + target section (never full doc)
 *   - Accepts pasted `<section_patch>` or unified diff and splices ONLY that section
 *   - Shows exact `+N / -M · K untouched sections verified` badge with 1-click Accept / Revert
 */

import { useMemo, useState } from "react";
import { Check, MessageSquare, RotateCcw, Sparkles, X } from "../../../shared/ui/icons";
import {
  applySurgicalSectionEdit,
  buildSurgicalEscalationPrompt,
  haruSurgicalEditDocument,
  sliceDocumentSections,
  type SurgicalEditGuardReport,
} from "../model/surgicalDocEdit";

interface PendingSurgicalPatch {
  beforeBody: string;
  guard: SurgicalEditGuardReport;
  note: string;
}

export function SurgicalEditBar({
  title,
  body,
  fixedSectionId,
  fixedSectionLabel,
  onBeforeApply,
  onApplyBody,
  onAskFollowUp,
  onClose,
}: {
  title: string;
  body: string;
  /** When set, locks editing to this specific panel/section id. */
  fixedSectionId?: string;
  fixedSectionLabel?: string;
  /** Called right before splicing a surgical edit so caller can snapshot Revision History. */
  onBeforeApply?: (label: string) => void;
  onApplyBody: (nextBody: string) => void;
  onAskFollowUp?: (prompt: string) => void;
  onClose?: () => void;
}) {
  const sections = useMemo(() => sliceDocumentSections(body), [body]);
  const [selectedId, setSelectedId] = useState<string>(fixedSectionId ?? "__auto__");
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ tone: "info" | "warn" | "error"; text: string } | null>(
    null,
  );
  const [escalationPrompt, setEscalationPrompt] = useState<string | null>(null);
  const [escalationTargetId, setEscalationTargetId] = useState<string | null>(null);
  const [showPastePatch, setShowPastePatch] = useState(false);
  const [patchText, setPatchText] = useState("");
  const [pending, setPending] = useState<PendingSurgicalPatch | null>(null);

  const effectiveTargetId =
    fixedSectionId ?? (selectedId !== "__auto__" ? selectedId : escalationTargetId ?? undefined);

  const runHaruEdit = async (forceLocal = false) => {
    const clean = instruction.trim();
    if (!clean || busy) return;
    setBusy(true);
    setStatus(null);
    setEscalationPrompt(null);
    try {
      const res = await haruSurgicalEditDocument({
        title,
        body,
        instruction: clean,
        explicitSectionId: effectiveTargetId,
        forceLocal,
      });
      if (!res.ok) {
        setStatus({ tone: "error", text: res.reason ?? "Surgical edit failed." });
        return;
      }
      if (res.mode === "haru_local" && res.nextBody && res.guard) {
        const beforeBody = body;
        onBeforeApply?.(`Before Haru edit (${res.targetTitle})`);
        onApplyBody(res.nextBody);
        setPending({
          beforeBody,
          guard: res.guard,
          note: res.reason ?? `Edited "${res.targetTitle}" via Haru`,
        });
        setInstruction("");
        return;
      }
      // Needs escalation to a larger model — ONLY 1 section + TOC included
      setEscalationPrompt(res.escalationPrompt ?? null);
      setEscalationTargetId(res.targetSectionId);
      setStatus({
        tone: "info",
        text: res.reason ?? `Scoped to "${res.targetTitle}" — send only this section to Chat.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const sendScopedToChat = () => {
    if (!onAskFollowUp) return;
    const clean = instruction.trim() || "Improve clarity and accuracy of this section.";
    const targetId = effectiveTargetId ?? sections[0]?.id ?? "sec-0";
    const prompt =
      escalationPrompt ??
      buildSurgicalEscalationPrompt({
        title,
        body,
        targetSectionId: targetId,
        instruction: clean,
      });
    onAskFollowUp(prompt);
    setShowPastePatch(true);
    setStatus({
      tone: "info",
      text: "Sent ONLY this section + outline to Chat. Paste the returned <section_patch> below to splice safely.",
    });
  };

  const applyPastedPatch = () => {
    const targetId = effectiveTargetId ?? sections[0]?.id;
    if (!targetId || !patchText.trim()) return;
    const res = applySurgicalSectionEdit({
      body,
      sectionId: targetId,
      replacement: patchText,
    });
    if (!res.ok) {
      setStatus({ tone: "error", text: res.error ?? res.guard.reason ?? "Patch rejected by guard." });
      return;
    }
    const beforeBody = body;
    onBeforeApply?.(`Before patch (${res.guard.targetTitle})`);
    onApplyBody(res.nextBody);
    setPending({
      beforeBody,
      guard: res.guard,
      note: `Spliced "${res.guard.targetTitle}" cleanly`,
    });
    setPatchText("");
    setShowPastePatch(false);
    setStatus(null);
  };

  const revertPending = () => {
    if (!pending) return;
    onApplyBody(pending.beforeBody);
    setPending(null);
    setStatus({ tone: "info", text: "Reverted surgical edit." });
  };

  const acceptPending = () => {
    setPending(null);
    onClose?.();
  };

  return (
    <div className="mt-2.5 rounded-lg border border-accent/35 bg-accent/[0.04] p-3 text-[11.5px]">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-content/85">
          <Sparkles className="size-3.5 text-accent" />
          <span>
            Surgical edit{fixedSectionLabel ? `: ${fixedSectionLabel}` : " (Haru Guard)"}
          </span>
          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
            Untouched sections locked
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {!fixedSectionId && sections.length > 1 ? (
            <select
              aria-label="Target section"
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="rounded border border-stroke bg-background-base px-2 py-0.5 text-[11px] text-content/80 outline-none"
            >
              <option value="__auto__">Auto-detect via Haru</option>
              {sections.map((s, idx) => (
                <option key={s.id} value={s.id}>
                  {idx + 1}. {s.title}
                </option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            onClick={() => setShowPastePatch((v) => !v)}
            className="rounded border border-stroke px-2 py-0.5 text-[10.5px] text-content/70 hover:text-content"
          >
            {showPastePatch ? "Hide patch box" : "Paste patch"}
          </button>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close surgical edit"
              className="rounded p-0.5 text-content/50 hover:text-content"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {pending ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-2 text-[11px] text-emerald-200">
          <div>
            <span className="font-semibold">Verified surgical edit:</span> {pending.guard.targetTitle}{" "}
            <span className="font-mono text-emerald-300">+{pending.guard.addedLines}</span>/
            <span className="font-mono text-rose-300">-{pending.guard.removedLines}</span> ·{" "}
            {pending.guard.untouchedSections} untouched section(s) locked
            {pending.guard.savedPct > 0 ? ` (~${pending.guard.savedPct}% doc skipped)` : ""}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={acceptPending}
              className="inline-flex items-center gap-1 rounded bg-emerald-500/25 px-2 py-0.5 font-medium text-emerald-100 hover:bg-emerald-500/35"
            >
              <Check className="size-3" />
              Accept
            </button>
            <button
              type="button"
              onClick={revertPending}
              className="inline-flex items-center gap-1 rounded border border-stroke px-2 py-0.5 text-content/80 hover:text-content"
            >
              <RotateCcw className="size-3" />
              Revert
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <input
          type="text"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void runHaruEdit(false);
            }
          }}
          placeholder="Describe what to change in this part only…"
          disabled={busy}
          className="min-w-[200px] flex-1 rounded-md border border-stroke bg-background-base px-2.5 py-1.5 text-[12px] text-content placeholder:text-content/40 outline-none focus:border-accent/60"
        />
        <button
          type="button"
          disabled={busy || !instruction.trim()}
          onClick={() => void runHaruEdit(false)}
          className="inline-flex items-center gap-1 rounded-md bg-accent/20 px-2.5 py-1.5 text-[11px] font-medium text-accent hover:bg-accent/30 disabled:opacity-45"
        >
          <Sparkles className="size-3" />
          {busy ? "Editing…" : "Edit with Haru ($0)"}
        </button>
        {onAskFollowUp ? (
          <button
            type="button"
            disabled={busy}
            onClick={sendScopedToChat}
            className="inline-flex items-center gap-1 rounded-md border border-stroke px-2.5 py-1.5 text-[11px] text-content/75 hover:border-accent/50 hover:text-content disabled:opacity-45"
          >
            <MessageSquare className="size-3" />
            Scoped to Chat
          </button>
        ) : null}
      </div>

      {status ? (
        <div
          className={`mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
            status.tone === "error"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
              : "border-stroke bg-content/[0.03] text-content/75"
          }`}
        >
          <span>{status.text}</span>
          {escalationPrompt ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void runHaruEdit(true)}
                className="rounded border border-stroke px-2 py-0.5 text-[10.5px] text-content/75 hover:text-content"
              >
                Try Haru ($0) anyway
              </button>
              {onAskFollowUp ? (
                <button
                  type="button"
                  onClick={sendScopedToChat}
                  className="rounded bg-accent/20 px-2 py-0.5 text-[10.5px] font-medium text-accent hover:bg-accent/30"
                >
                  Send only this part to Chat
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {showPastePatch ? (
        <div className="mt-2 flex flex-col gap-1.5">
          <textarea
            value={patchText}
            onChange={(e) => setPatchText(e.target.value)}
            rows={4}
            placeholder="Paste <section_patch>...</section_patch>, updated section text, or unified diff (@@ -a,b +c,d @@)…"
            className="w-full rounded-md border border-stroke bg-background-base p-2 font-mono text-[11px] text-content outline-none focus:border-accent/60"
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!patchText.trim()}
              onClick={applyPastedPatch}
              className="rounded-md bg-emerald-500/20 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-45"
            >
              Splice into target section only
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
